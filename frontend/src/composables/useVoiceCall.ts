import { computed, onUnmounted, ref, toValue, type MaybeRefOrGetter } from 'vue'
import { ElMessage } from 'element-plus'
import type { CsCallEvent, CsCallPayload } from '@/composables/useChatSocket'

export type VoiceCallPhase =
  | 'idle'
  | 'calling'
  | 'ringing'
  | 'connecting'
  | 'connected'

type EndContext = 'outgoing' | 'incoming' | 'active'

function failReasonText(reason: string | undefined, context: EndContext) {
  switch (reason) {
    case 'offline':
      return context === 'active' ? '对方已离线，通话已结束' : '对方不在线，无法接通'
    case 'busy':
      return '对方忙线中'
    case 'denied':
      return '没有通话权限'
    case 'timeout':
      if (context === 'outgoing') return '对方未接听'
      if (context === 'incoming') return '未接听，来电已结束'
      return '通话已结束'
    case 'hangup':
      return '通话已结束'
    case 'failed':
    case 'error':
      return '通话失败，请稍后重试'
    default:
      return '通话已结束'
  }
}

export function useVoiceCall(options: {
  sendEvent: (event: string, data?: Record<string, unknown>) => boolean
  conversationId: MaybeRefOrGetter<number | null>
  fetchIceServers: () => Promise<RTCIceServer[]>
  onIncoming?: () => void
}) {
  const phase = ref<VoiceCallPhase>('idle')
  const callId = ref<string | null>(null)
  const callConversationId = ref<number | null>(null)
  const muted = ref(false)
  const durationSec = ref(0)
  const outgoing = ref(false)
  const statusText = ref('')
  const visible = computed(() => phase.value !== 'idle')

  let pc: RTCPeerConnection | null = null
  let localStream: MediaStream | null = null
  let remoteAudio: HTMLAudioElement | null = null
  let durationTimer: number | null = null
  let peerPromise: Promise<RTCPeerConnection> | null = null
  // 主叫在拿到 callId 前就取消了：等 call.ringing 带回 callId 再补发 call.cancel
  let pendingCancel = false
  let pendingCancelConversationId: number | null = null
  let pendingCancelTimer: number | null = null
  let inviteWatchdog: number | null = null
  const pendingCandidates: RTCIceCandidateInit[] = []
  // 本端 ICE 候选在拿到 callId 之前先排队，拿到后补发
  const pendingOutboundIce: RTCIceCandidateInit[] = []
  const closedCallIds = new Set<string>()
  let remoteStream: MediaStream | null = null
  let playWarningShown = false
  let gestureRetryArmed = false
  let statsLogged = false

  function currentConversationId() {
    return toValue(options.conversationId)
  }

  function ensureRemoteAudio() {
    if (remoteAudio) return remoteAudio
    const audio = document.createElement('audio')
    audio.autoplay = true
    audio.setAttribute('playsinline', 'true')
    audio.setAttribute('webkit-playsinline', 'true')
    // 不用 display:none，部分移动浏览器会因此不播放
    audio.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;top:0;'
    document.body.appendChild(audio)
    remoteAudio = audio
    return audio
  }

  function onUserGestureRetry() {
    disarmGestureRetry()
    if (phase.value === 'idle') return
    void playRemoteAudio()
  }

  function armGestureRetry() {
    if (gestureRetryArmed) return
    gestureRetryArmed = true
    document.addEventListener('click', onUserGestureRetry, true)
    document.addEventListener('touchend', onUserGestureRetry, true)
    document.addEventListener('keydown', onUserGestureRetry, true)
  }

  function disarmGestureRetry() {
    if (!gestureRetryArmed) return
    gestureRetryArmed = false
    document.removeEventListener('click', onUserGestureRetry, true)
    document.removeEventListener('touchend', onUserGestureRetry, true)
    document.removeEventListener('keydown', onUserGestureRetry, true)
  }

  // 播放对方声音：音量拉满、不静音（静音按钮只关本端麦克风）
  async function playRemoteAudio() {
    if (!remoteStream || phase.value === 'idle') return
    const audio = ensureRemoteAudio()
    if (audio.getAttribute('src')) audio.removeAttribute('src')
    if (audio.srcObject !== remoteStream) audio.srcObject = remoteStream
    audio.volume = 1
    audio.muted = false
    try {
      await audio.play()
      disarmGestureRetry()
    } catch {
      armGestureRetry()
      if (!playWarningShown) {
        playWarningShown = true
        ElMessage.warning('无法播放对方声音，请检查系统音量或点一下页面后重试')
      }
    }
  }

  // 在用户点击（拨打/接听）时先“解锁”音频元素，之后 ontrack 再 play 不容易被浏览器拦截
  const SILENT_WAV =
    'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA='
  function unlockRemoteAudio() {
    const audio = ensureRemoteAudio()
    if (remoteStream) {
      void playRemoteAudio()
      return
    }
    if (!audio.getAttribute('src')) audio.src = SILENT_WAV
    // 不调用 pause：静音片段很快结束，而异步 pause 可能误停随后接上的对方声音
    void audio.play().catch(() => {
      // 解锁失败不影响后续流程，ontrack 时会再试
    })
  }

  const iceOut = { generated: 0, sent: 0, queued: 0, failed: 0 }
  let iceServerErrors: Array<{ server: string; errorCode: number; errorText: string }> = []
  let iceIn = 0

  function vlog(message: string, extra?: Record<string, unknown>) {
    if (extra) console.info(`[voice] ${message}`, extra)
    else console.info(`[voice] ${message}`)
  }

  let connectingWatchdog: number | null = null
  let connectingWarned = false

  function clearConnectingWatchdog() {
    if (connectingWatchdog != null) {
      window.clearTimeout(connectingWatchdog)
      connectingWatchdog = null
    }
  }

  function startConnectingWatchdog() {
    if (connectingWatchdog != null || connectingWarned) return
    connectingWatchdog = window.setTimeout(() => {
      connectingWatchdog = null
      if (phase.value !== 'connecting') return
      connectingWarned = true
      const conn = pc
      void (conn ? localCandidateSummary(conn) : Promise.resolve(undefined)).then((statsLocal) => {
        if (pc !== conn) return
        vlog('still connecting after 20s', {
          iceOut,
          iceIn,
          statsLocalCandidates: statsLocal?.total,
          statsLocalByType: statsLocal?.byType,
          iceServerErrors,
          connectionState: pc?.connectionState,
          iceConnectionState: pc?.iceConnectionState,
          gathering: pc?.iceGatheringState,
          signaling: pc?.signalingState,
        })
      })
      ElMessage.warning('接通时间较长，请检查网络；若一直无法接通请挂断后重试')
    }, 20000)
  }


  // 诊断用：只描述 ICE 服务器的协议/端口/传输方式，不输出主机（IP/域名）、用户名或凭据
  function describeIceServers(list: RTCIceServer[]) {
    const out: string[] = []
    for (const server of list) {
      const urls = Array.isArray(server.urls) ? server.urls : [server.urls]
      for (const url of urls) {
        const text = String(url || '')
        const scheme = (text.match(/^(stuns?|turns?):/i)?.[1] || 'unknown').toLowerCase()
        const transport = text.match(/[?&]transport=(udp|tcp)/i)?.[1]?.toLowerCase()
        const port = text.match(/^(?:stuns?|turns?):(?:\[[^\]]+\]|[^:?\s]+):(\d{1,5})/i)?.[1]
        const cred = server.username || server.credential ? '+cred' : ''
        out.push(`${scheme}${port ? ':' + port : ''}${transport ? '/' + transport : ''}${cred}`)
      }
    }
    return out
  }

  // 诊断用：从 getStats 统计本端候选（按类型/协议），不输出地址。
  // 注意：部分受限浏览器环境（如禁用非代理 UDP）里 getStats 能看到 tcp host 候选，但 SDP / onicecandidate 不带出
  async function localCandidateSummary(conn: RTCPeerConnection) {
    const byType: Record<string, number> = {}
    let total = 0
    try {
      const stats = await conn.getStats()
      stats.forEach((report) => {
        const r = report as { type?: string; candidateType?: string; protocol?: string }
        if (r.type !== 'local-candidate') return
        total += 1
        const key = `${r.candidateType || 'unknown'}/${r.protocol || 'unknown'}`
        byType[key] = (byType[key] || 0) + 1
      })
    } catch {
      return { total: -1, byType }
    }
    return { total, byType }
  }

  function sendIce(candidate: RTCIceCandidateInit) {
    if (!callId.value) {
      pendingOutboundIce.push(candidate)
      iceOut.queued += 1
      vlog('ice out queued (no callId yet)', { queued: pendingOutboundIce.length })
      return
    }
    let ok = false
    try {
      ok = options.sendEvent('call.ice', { callId: callId.value, candidate })
    } catch {
      ok = false
    }
    if (ok) iceOut.sent += 1
    else iceOut.failed += 1
    vlog('ice out', { hasCallId: true, ok })
  }

  // setLocalDescription 之后等 ICE 收集完成（最多 timeoutMs），让 SDP 里带上 a=candidate 作为兜底
  function waitForIceGathering(conn: RTCPeerConnection, timeoutMs = 2500) {
    if (conn.iceGatheringState === 'complete') return Promise.resolve()
    return new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        conn.removeEventListener('icegatheringstatechange', check)
        window.clearTimeout(timer)
        resolve()
      }
      const check = () => {
        if (conn.iceGatheringState === 'complete') finish()
      }
      const timer = window.setTimeout(finish, timeoutMs)
      conn.addEventListener('icegatheringstatechange', check)
    })
  }

  function countSdpCandidates(sdp?: string | null) {
    if (!sdp) return 0
    return (sdp.match(/^a=candidate:/gm) || []).length
  }

  async function localDescriptionAfterGathering(conn: RTCPeerConnection, fallback: RTCSessionDescriptionInit) {
    await waitForIceGathering(conn, 2500)
    if (pc !== conn) return null
    const local = conn.localDescription
    const sdp = local?.sdp || fallback.sdp
    const inSdp = countSdpCandidates(sdp)
    const statsLocal = await localCandidateSummary(conn)
    if (pc !== conn) return null
    vlog('local description ready', {
      type: local?.type || fallback.type,
      gathering: conn.iceGatheringState,
      candidatesInSdp: inSdp,
      trickleGenerated: iceOut.generated,
      statsLocalCandidates: statsLocal.total,
      statsLocalByType: statsLocal.byType,
      iceServerErrors: iceServerErrors.length,
    })
    if (inSdp === 0 && iceOut.generated === 0) {
      // 仅控制台提示：受限浏览器（如禁用非代理 UDP 的自动化环境）也会走到这里，不再弹窗打扰用户
      vlog('no candidates in SDP or trickle; check statsLocalCandidates / iceServerErrors')
    }
    return { type: local?.type || fallback.type, sdp }
  }

  function setCallId(id: string | null | undefined) {
    if (!id) return
    callId.value = id
    let flushed = 0
    while (pendingOutboundIce.length) {
      const item = pendingOutboundIce.shift()
      if (!item) continue
      let ok = false
      try {
        ok = options.sendEvent('call.ice', { callId: id, candidate: item })
      } catch {
        ok = false
      }
      if (ok) {
        iceOut.sent += 1
        flushed += 1
      } else {
        iceOut.failed += 1
      }
    }
    if (flushed) vlog('ice out flushed queued', { flushed })
  }

  // 连通后读取一次选中的候选类型，仅控制台调试；不输出地址和凭据
  async function logSelectedCandidate(conn: RTCPeerConnection) {
    if (statsLogged) return
    statsLogged = true
    try {
      const stats = await conn.getStats()
      let pair: RTCIceCandidatePairStats | undefined
      stats.forEach((report) => {
        const r = report as RTCIceCandidatePairStats & { selected?: boolean }
        if (r.type === 'candidate-pair' && (r.selected || (r.nominated && r.state === 'succeeded'))) pair = r
      })
      if (!pair) {
        console.debug('[voice] connected, no selected candidate pair in stats')
        return
      }
      const local = pair.localCandidateId ? (stats.get(pair.localCandidateId) as { candidateType?: string; protocol?: string } | undefined) : undefined
      const remote = pair.remoteCandidateId ? (stats.get(pair.remoteCandidateId) as { candidateType?: string } | undefined) : undefined
      console.debug('[voice] selected candidate', {
        local: local?.candidateType,
        remote: remote?.candidateType,
        protocol: local?.protocol,
      })
    } catch {
      // stats are best-effort
    }
  }

  function markConnected(conn: RTCPeerConnection) {
    if (pc !== conn || phase.value === 'idle') return
    clearConnectingWatchdog()
    if (phase.value !== 'connected') {
      phase.value = 'connected'
      statusText.value = '通话中'
      startDuration()
    }
    void playRemoteAudio()
    void logSelectedCandidate(conn)
  }

  function failConnection(conn: RTCPeerConnection) {
    if (pc !== conn || phase.value === 'idle') return
    const id = callId.value
    if (id) options.sendEvent('call.hangup', { callId: id })
    ElMessage.warning('通话连接失败，请检查网络后重试')
    resetState()
  }

  function clearDuration() {
    if (durationTimer != null) {
      window.clearInterval(durationTimer)
      durationTimer = null
    }
  }

  function startDuration() {
    clearDuration()
    durationSec.value = 0
    durationTimer = window.setInterval(() => {
      durationSec.value += 1
    }, 1000)
  }

  function stopMedia() {
    clearDuration()
    if (localStream) {
      for (const track of localStream.getTracks()) track.stop()
      localStream = null
    }
    if (pc) {
      try {
        pc.close()
      } catch {
        // ignore
      }
      pc = null
    }
    if (remoteAudio) {
      remoteAudio.srcObject = null
      remoteAudio.remove()
      remoteAudio = null
    }
    remoteStream = null
    disarmGestureRetry()
    pendingCandidates.length = 0
    pendingOutboundIce.length = 0
    iceOut.generated = 0
    iceOut.sent = 0
    iceOut.queued = 0
    iceOut.failed = 0
    iceIn = 0
    iceServerErrors = []
    muted.value = false
  }

  function clearInviteWatchdog() {
    if (inviteWatchdog != null) {
      window.clearTimeout(inviteWatchdog)
      inviteWatchdog = null
    }
  }

  function rememberClosed(id: string | null) {
    if (!id) return
    closedCallIds.add(id)
    if (closedCallIds.size > 20) {
      const first = closedCallIds.values().next().value
      if (first) closedCallIds.delete(first)
    }
  }

  function clearPendingCancel() {
    pendingCancel = false
    pendingCancelConversationId = null
    if (pendingCancelTimer != null) {
      window.clearTimeout(pendingCancelTimer)
      pendingCancelTimer = null
    }
  }

  function resetState() {
    stopMedia()
    clearInviteWatchdog()
    clearConnectingWatchdog()
    connectingWarned = false
    rememberClosed(callId.value)
    phase.value = 'idle'
    callId.value = null
    callConversationId.value = null
    outgoing.value = false
    statusText.value = ''
    durationSec.value = 0
    peerPromise = null
    playWarningShown = false
    statsLogged = false
  }

  function endContext(): EndContext {
    if (phase.value === 'connected') return 'active'
    return outgoing.value ? 'outgoing' : 'incoming'
  }

  async function flushCandidates() {
    if (!pc || !pc.remoteDescription) return
    while (pendingCandidates.length) {
      const item = pendingCandidates.shift()
      if (!item) continue
      try {
        await pc.addIceCandidate(item)
      } catch {
        // ignore bad candidates
      }
    }
  }

  async function ensurePeer(): Promise<RTCPeerConnection> {
    if (pc) return pc
    if (!peerPromise) {
      peerPromise = createPeer().catch((error) => {
        peerPromise = null
        throw error
      })
    }
    return peerPromise
  }

  async function createPeer() {
    let iceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }]
    try {
      const list = await options.fetchIceServers()
      if (list?.length) iceServers = list
    } catch {
      // fall back to public STUN
    }
    vlog('peer created', {
      iceServers: iceServers.length,
      turn: iceServers.filter((s) => String(s.urls).includes('turn')).length,
      withCredential: iceServers.filter((s) => Boolean(s.username && s.credential)).length,
      servers: describeIceServers(iceServers),
    })
    pc = new RTCPeerConnection({ iceServers })
    const conn = pc
    conn.onicecandidateerror = (event) => {
      if (pc !== conn) return
      const e = event as RTCPeerConnectionIceErrorEvent
      const url = String(e.url || '')
      iceServerErrors.push({
        server: describeIceServers([{ urls: url }])[0] || 'unknown',
        errorCode: e.errorCode,
        // 错误文本里可能带服务器地址，去掉 IPv4/IPv6
        errorText: String(e.errorText || '')
          .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<ip>')
          .replace(/(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/gi, '<ip6>'),
      })
      vlog('icecandidateerror', iceServerErrors[iceServerErrors.length - 1])
    }
    conn.onicecandidate = (event) => {
      if (pc !== conn) return
      const hasCandidate = Boolean(event.candidate && event.candidate.candidate)
      vlog('onicecandidate', {
        hasCandidate,
        type: event.candidate?.type || undefined,
        protocol: event.candidate?.protocol || undefined,
        hasCallId: Boolean(callId.value),
        gathering: conn.iceGatheringState,
      })
      if (!hasCandidate || !event.candidate) return
      iceOut.generated += 1
      try {
        sendIce(event.candidate.toJSON())
      } catch {
        iceOut.failed += 1
        vlog('ice out error')
      }
    }
    conn.onicegatheringstatechange = () => {
      if (pc !== conn) return
      vlog('iceGatheringState', { state: conn.iceGatheringState })
    }
    conn.onsignalingstatechange = () => {
      if (pc !== conn) return
      vlog('signalingState', { state: conn.signalingState })
    }
    conn.ontrack = (event) => {
      if (pc !== conn) return
      if (event.track && event.track.kind !== 'audio') return
      remoteStream = event.streams[0] || new MediaStream([event.track])
      const audio = ensureRemoteAudio()
      audio.srcObject = remoteStream
      void playRemoteAudio()
    }
    conn.onconnectionstatechange = () => {
      if (pc !== conn) return
      vlog('connectionState', { state: conn.connectionState })
      if (conn.connectionState === 'connected') markConnected(conn)
      if (conn.connectionState === 'failed') failConnection(conn)
    }
    conn.oniceconnectionstatechange = () => {
      if (pc !== conn) return
      const state = conn.iceConnectionState
      vlog('iceConnectionState', { state })
      if (state === 'connected' || state === 'completed') {
        markConnected(conn)
        return
      }
      if (state === 'failed') {
        failConnection(conn)
        return
      }
    }

    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
    } catch {
      ElMessage.error('无法使用麦克风，请检查浏览器权限')
      try {
        conn.close()
      } catch {
        // ignore
      }
      if (pc === conn) pc = null
      throw new Error('mic_denied')
    }
    for (const track of localStream.getTracks()) {
      conn.addTrack(track, localStream)
    }
    return conn
  }

  function withSdpType(sdp: RTCSessionDescriptionInit, type: RTCSdpType): RTCSessionDescriptionInit {
    return sdp.type ? sdp : { type, sdp: sdp.sdp }
  }

  async function createOffer() {
    const conn = await ensurePeer()
    const offer = await conn.createOffer({ offerToReceiveAudio: true })
    await conn.setLocalDescription(offer)
    const desc = await localDescriptionAfterGathering(conn, offer)
    if (!desc) return
    if (!callId.value) {
      vlog('offer not sent: no callId')
      return
    }
    const ok = options.sendEvent('call.offer', { callId: callId.value, sdp: desc })
    vlog('offer sent', { ok })
    startConnectingWatchdog()
  }

  async function handleRemoteOffer(raw: RTCSessionDescriptionInit) {
    const conn = await ensurePeer()
    await conn.setRemoteDescription(withSdpType(raw, 'offer'))
    await flushCandidates()
    const answer = await conn.createAnswer()
    await conn.setLocalDescription(answer)
    const desc = await localDescriptionAfterGathering(conn, answer)
    if (!desc) return
    if (!callId.value) {
      vlog('answer not sent: no callId')
      return
    }
    const ok = options.sendEvent('call.answer', { callId: callId.value, sdp: desc })
    vlog('answer sent', { ok })
    startConnectingWatchdog()
    phase.value = 'connecting'
    statusText.value = '正在接通…'
  }

  async function handleRemoteAnswer(raw: RTCSessionDescriptionInit) {
    if (!pc) return
    await pc.setRemoteDescription(withSdpType(raw, 'answer'))
    await flushCandidates()
    phase.value = 'connecting'
    statusText.value = '正在接通…'
  }

  async function handleRemoteIce(candidate?: RTCIceCandidateInit | null) {
    if (!candidate) return
    iceIn += 1
    vlog('ice in', { count: iceIn, queuedUntilRemoteSdp: !pc || !pc.remoteDescription })
    if (!pc || !pc.remoteDescription) {
      pendingCandidates.push(candidate)
      return
    }
    try {
      await pc.addIceCandidate(candidate)
    } catch {
      // ignore
    }
  }

  function invite() {
    const conversationId = currentConversationId()
    if (!conversationId) {
      ElMessage.warning('请先选择会话')
      return
    }
    if (phase.value !== 'idle') {
      ElMessage.warning('当前已有通话')
      return
    }
    const ok = options.sendEvent('call.invite', { conversationId })
    if (!ok) {
      ElMessage.error('连接未就绪，请稍后重试')
      return
    }
    unlockRemoteAudio()
    outgoing.value = true
    clearPendingCancel()
    callConversationId.value = conversationId
    phase.value = 'calling'
    statusText.value = '呼叫中…'
    // 服务端 60s 未接会发 call.ended；这里只兜底防止服务端没回任何事件时界面卡住
    clearInviteWatchdog()
    inviteWatchdog = window.setTimeout(() => {
      if (phase.value !== 'calling') return
      const id = callId.value
      if (id) options.sendEvent('call.cancel', { callId: id })
      ElMessage.info('对方未接听')
      resetState()
    }, 75000)
  }

  function accept() {
    if (phase.value !== 'ringing') return
    if (!callId.value) {
      ElMessage.warning('来电信息不完整，请让对方重新拨打')
      return
    }
    // 先在点击当下发 call.accept（连接未就绪时由 socket 排队补发），再改界面，再申请麦克风
    options.sendEvent('call.accept', { callId: callId.value })
    phase.value = 'connecting'
    statusText.value = '正在接通…'
    unlockRemoteAudio()
    void ensurePeer()
      .then(() => {
        void playRemoteAudio()
      })
      .catch(() => {
        if (phase.value === 'idle') return
        if (callId.value) options.sendEvent('call.hangup', { callId: callId.value })
        resetState()
      })
  }

  function reject() {
    if (!callId.value) {
      resetState()
      return
    }
    options.sendEvent('call.reject', { callId: callId.value })
    resetState()
  }

  function hangup() {
    if (phase.value === 'idle') return
    const id = callId.value
    if (id) {
      if (phase.value === 'calling' && outgoing.value) options.sendEvent('call.cancel', { callId: id })
      else if (phase.value === 'ringing') options.sendEvent('call.reject', { callId: id })
      else options.sendEvent('call.hangup', { callId: id })
    } else if (phase.value === 'calling' && outgoing.value) {
      // 还没收到 call.ringing（里面才有 callId），记下会话，等 ringing 回来补发取消
      pendingCancel = true
      pendingCancelConversationId = callConversationId.value
      if (pendingCancelTimer != null) window.clearTimeout(pendingCancelTimer)
      pendingCancelTimer = window.setTimeout(clearPendingCancel, 15000)
    }
    resetState()
  }

  function toggleMute() {
    muted.value = !muted.value
    if (!localStream) return
    for (const track of localStream.getAudioTracks()) {
      track.enabled = !muted.value
    }
  }

  function endFromServer(message: string, warn = false) {
    if (phase.value === 'idle') return
    if (warn) ElMessage.warning(message)
    else ElMessage.info(message)
    resetState()
  }

  async function onEvent(event: CsCallEvent, data: CsCallPayload) {
    const incomingId = data.callId || null
    const activeId = callId.value

    if (event === 'call.ringing') {
      // 主叫在拿到 callId 之前就点了取消：补发 call.cancel
      if (pendingCancel && phase.value === 'idle' && incomingId) {
        const sameConversation =
          pendingCancelConversationId == null ||
          data.conversationId == null ||
          data.conversationId === pendingCancelConversationId
        if (sameConversation) {
          clearPendingCancel()
          options.sendEvent('call.cancel', { callId: incomingId })
          rememberClosed(incomingId)
          return
        }
      }
      if (incomingId && closedCallIds.has(incomingId)) return
      if (phase.value !== 'idle') {
        // 已经在通话/呼叫中：同一路只更新 callId；另一路来电忽略（服务端同一会话只允许一路）
        if (incomingId && !activeId && outgoing.value) setCallId(incomingId)
        if (outgoing.value && phase.value === 'calling') statusText.value = '对方振铃…'
        return
      }
      if (outgoing.value) return
      // 来电
      if (!incomingId) return
      setCallId(incomingId)
      callConversationId.value = data.conversationId ?? currentConversationId()
      phase.value = 'ringing'
      statusText.value = '邀请你语音通话…'
      options.onIncoming?.()
      return
    }

    // 其它事件必须对应当前这一路
    if (incomingId && activeId && incomingId !== activeId) return
    if (incomingId && !activeId) {
      if (closedCallIds.has(incomingId)) return
      if (phase.value === 'idle') return
      setCallId(incomingId)
    }
    if (phase.value === 'idle') return

    if (event === 'call.accepted') {
      if (phase.value === 'connected') return
      phase.value = 'connecting'
      statusText.value = '正在接通…'
      clearInviteWatchdog()
      if (outgoing.value) {
        try {
          await createOffer()
        } catch {
          hangup()
        }
      }
      return
    }

    if (event === 'call.offer') {
      if (!data.sdp) return
      try {
        await handleRemoteOffer(data.sdp)
      } catch {
        hangup()
      }
      return
    }

    if (event === 'call.answer') {
      if (!data.sdp) return
      try {
        await handleRemoteAnswer(data.sdp)
      } catch {
        hangup()
      }
      return
    }

    if (event === 'call.ice') {
      await handleRemoteIce(data.candidate)
      return
    }

    if (event === 'call.rejected') {
      endFromServer(outgoing.value ? '对方已拒绝' : '已拒绝')
      return
    }

    if (event === 'call.canceled') {
      endFromServer(outgoing.value ? '已取消' : '对方已取消')
      return
    }

    if (event === 'call.ended') {
      endFromServer(failReasonText(data.reason, endContext()))
      return
    }

    if (event === 'call.failed') {
      endFromServer(failReasonText(data.reason || 'failed', endContext()), true)
    }
  }

  const durationLabel = computed(() => {
    const total = durationSec.value
    const mm = String(Math.floor(total / 60)).padStart(2, '0')
    const ss = String(total % 60).padStart(2, '0')
    return `${mm}:${ss}`
  })

  onUnmounted(() => {
    if (phase.value !== 'idle') hangup()
    clearPendingCancel()
    resetState()
  })

  return {
    phase,
    callId,
    callConversationId,
    muted,
    durationSec,
    durationLabel,
    outgoing,
    statusText,
    visible,
    invite,
    accept,
    reject,
    hangup,
    toggleMute,
    onEvent,
  }
}
