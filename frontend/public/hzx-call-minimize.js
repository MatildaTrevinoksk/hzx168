/* 188 客服端与访客端：语音通话弹窗「收起 / 展开」悬浮条 + 「扬声器」按钮
 * 纯 DOM 增强：只隐藏/显示通话弹窗（display:none），不触碰 RTCPeerConnection、
 * <audio> 元素与通话信令；挂断/静音/接听均通过点击原弹窗里的按钮完成。 */
(function () {
  'use strict';
  if (window.__hzxCallMinimize) return;
  window.__hzxCallMinimize = true;

  var HTML = document.documentElement;
  var MIN_CLASS = 'hzx-call-min';
  var minimized = false;
  var currentRoot = null;
  var pill = null;
  var refs = {};
  var pollTimer = null;
  var speakerOn = false;
  var toastEl = null;
  var toastTimer = null;

  function root() {
    return document.querySelector('.voice-root');
  }

  function mk(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  var ICON_MIN = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 12h14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
  var ICON_EXPAND = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M8 14l4-4 4 4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var ICON_MIC = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  var ICON_MUTED = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M4 4l16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  var ICON_HANG = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M3.5 14.5c4.8-4.6 12.2-4.6 17 0l-2.2 2.3-3.1-1.3v-2.2a9.6 9.6 0 0 0-6.4 0v2.2l-3.1 1.3z" fill="currentColor"/></svg>';
  var ICON_ACCEPT = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6.6 3.5h2.2l1.6 4-1.8 1.3a11 11 0 0 0 6.6 6.6l1.3-1.8 4 1.6v2.2a2 2 0 0 1-2.1 2A16.5 16.5 0 0 1 4.6 5.6a2 2 0 0 1 2-2.1z" fill="currentColor"/></svg>';
  var ICON_SPEAKER_OFF = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4V5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M15.5 9.5a4 4 0 0 1 0 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  var ICON_SPEAKER_ON = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4V5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M15.5 9.5a4 4 0 0 1 0 5M18.5 7a7.5 7.5 0 0 1 0 10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

  function stop(ev) {
    ev.preventDefault();
    ev.stopPropagation();
  }

  function showToast(msg) {
    if (!toastEl) {
      toastEl = mk('div', 'hzx-call-toast');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (toastEl) toastEl.classList.remove('show');
    }, 2600);
  }

  function getCallAudios() {
    var all = Array.prototype.slice.call(document.querySelectorAll('audio'));
    var streamAudios = all.filter(function (a) { return !!a.srcObject; });
    return streamAudios.length ? streamAudios : all;
  }

  function updateSpeakerButton(btn) {
    if (!btn) return;
    btn.classList.toggle('on', speakerOn);
    btn.setAttribute('aria-pressed', speakerOn ? 'true' : 'false');
    var iconEl = btn.querySelector('.el-icon');
    if (iconEl) iconEl.innerHTML = speakerOn ? ICON_SPEAKER_ON : ICON_SPEAKER_OFF;
    var labelEl = btn.querySelector('span:last-child');
    if (labelEl) labelEl.textContent = speakerOn ? '扬声器已开' : '扬声器';
  }

  function toggleSpeaker(btn) {
    speakerOn = !speakerOn;
    updateSpeakerButton(btn);
    var audios = getCallAudios();
    audios.forEach(function (a) {
      try {
        a.muted = false;
        a.volume = 1.0;
        var pr = a.play && a.play();
        if (pr && pr.catch) pr.catch(function () {});
      } catch (e) {}
    });

    var sample = audios[0];
    var canSetSink = !!(sample && typeof sample.setSinkId === 'function' && navigator.mediaDevices && navigator.mediaDevices.enumerateDevices);
    if (!canSetSink) {
      showToast(speakerOn
        ? '已开启扬声器（如为 iPhone 网页，需在系统控制中心切换听筒/外放）'
        : '已切回默认听筒/音量（iPhone 网页可在控制中心切换）');
      return;
    }

    navigator.mediaDevices.enumerateDevices().then(function (devices) {
      var outs = devices.filter(function (d) { return d.kind === 'audiooutput'; });
      if (outs.length <= 1) {
        showToast(speakerOn ? '已开启扬声器（当前设备仅检测到单一音频输出）' : '已切回默认输出');
        return;
      }
      var target = null;
      if (speakerOn) {
        target = outs.find(function (d) { return /speaker|扬声器|外放/i.test(d.label || ''); }) ||
          outs.find(function (d) { return d.deviceId === 'default'; }) || outs[0];
      } else {
        target = outs.find(function (d) { return /earpiece|听筒|communications|headset|handset/i.test(d.label || ''); }) ||
          outs.find(function (d) { return d.deviceId !== 'default'; }) || outs[0];
      }
      if (!target) return;
      Promise.all(audios.map(function (a) {
        return typeof a.setSinkId === 'function' ? a.setSinkId(target.deviceId).catch(function () {}) : Promise.resolve();
      })).then(function () {
        showToast(speakerOn ? '已切换到扬声器外放' : '已切换音频输出');
      });
    }).catch(function () {
      showToast(speakerOn ? '已开启扬声器' : '已切回默认输出');
    });
  }

  function makeSpeakerButton() {
    var b = mk('button', 'action hzx-speaker-btn');
    b.type = 'button';
    b.setAttribute('aria-label', '扬声器');
    b.title = '切换扬声器';
    var ic = mk('i', 'el-icon');
    var lb = mk('span', '', '扬声器');
    b.appendChild(ic);
    b.appendChild(lb);
    updateSpeakerButton(b);
    b.addEventListener('click', function (ev) {
      stop(ev);
      toggleSpeaker(b);
    });
    return b;
  }

  // ---------- 收起按钮（插入到通话弹窗里） ----------
  function makeMinButton(kind) {
    var b = mk('button', 'hzx-call-min-btn hzx-call-min-btn--' + kind);
    b.type = 'button';
    b.setAttribute('aria-label', '收起通话窗口');
    b.title = '收起通话窗口，返回聊天发消息';
    b.innerHTML = ICON_MIN + '<span>收起</span>';
    b.addEventListener('click', function (ev) { stop(ev); minimize(); });
    b.addEventListener('touchend', function (ev) { ev.stopPropagation(); }, { passive: true });
    return b;
  }

  function ensureButtons(r) {
    var sheet = r.querySelector('.sheet');
    if (sheet && !sheet.querySelector('.hzx-call-min-btn')) {
      sheet.appendChild(makeMinButton('sheet'));
    }
    var page = r.querySelector('.connected-page');
    if (page && !page.querySelector('.hzx-call-min-btn')) {
      page.appendChild(makeMinButton('connected'));
    }
    var actions = r.querySelector('.connected-actions');
    if (actions && !actions.querySelector('.hzx-speaker-btn')) {
      actions.appendChild(makeSpeakerButton());
    }
  }

  // ---------- 悬浮条 ----------
  function buildPill() {
    if (pill) return pill;
    pill = mk('div', 'hzx-call-pill');
    pill.id = 'hzx-call-pill';
    pill.setAttribute('role', 'status');
    pill.hidden = true;

    var main = mk('button', 'hzx-call-pill__main');
    main.type = 'button';
    main.title = '展开通话窗口';
    main.setAttribute('aria-label', '展开通话窗口');
    refs.dot = mk('span', 'hzx-call-pill__dot');
    var txt = mk('span', 'hzx-call-pill__txt');
    refs.name = mk('span', 'hzx-call-pill__name', '语音通话');
    refs.status = mk('span', 'hzx-call-pill__status', '');
    txt.appendChild(refs.name);
    txt.appendChild(refs.status);
    main.appendChild(refs.dot);
    main.appendChild(txt);
    main.addEventListener('click', function (ev) { stop(ev); expand(); });

    refs.accept = mk('button', 'hzx-call-pill__btn hzx-call-pill__accept');
    refs.accept.type = 'button';
    refs.accept.title = '接听';
    refs.accept.setAttribute('aria-label', '接听');
    refs.accept.innerHTML = ICON_ACCEPT;
    refs.accept.hidden = true;
    refs.accept.addEventListener('click', function (ev) {
      stop(ev);
      var r = root();
      var b = r && r.querySelector('button.round-item.accept');
      if (b) b.click();
    });

    refs.mute = mk('button', 'hzx-call-pill__btn hzx-call-pill__mute');
    refs.mute.type = 'button';
    refs.mute.title = '静音';
    refs.mute.setAttribute('aria-label', '静音');
    refs.mute.innerHTML = ICON_MIC;
    refs.mute.hidden = true;
    refs.mute.addEventListener('click', function (ev) {
      stop(ev);
      var r = root();
      var b = r && r.querySelector('button.action.mute');
      if (b) { b.click(); setTimeout(sync, 40); }
    });

    refs.hang = mk('button', 'hzx-call-pill__btn hzx-call-pill__hang');
    refs.hang.type = 'button';
    refs.hang.title = '挂断';
    refs.hang.setAttribute('aria-label', '挂断');
    refs.hang.innerHTML = ICON_HANG;
    refs.hang.addEventListener('click', function (ev) {
      stop(ev);
      var r = root();
      if (!r) return;
      var b = r.querySelector('button.action.hangup') ||
        r.querySelector('button.round-item.reject[aria-label="挂断"]') ||
        r.querySelector('button.round-item.reject');
      if (b) b.click();
    });

    refs.expand = mk('button', 'hzx-call-pill__btn hzx-call-pill__expand');
    refs.expand.type = 'button';
    refs.expand.title = '展开';
    refs.expand.setAttribute('aria-label', '展开通话窗口');
    refs.expand.innerHTML = ICON_EXPAND;
    refs.expand.addEventListener('click', function (ev) { stop(ev); expand(); });

    pill.appendChild(main);
    pill.appendChild(refs.accept);
    pill.appendChild(refs.mute);
    pill.appendChild(refs.hang);
    pill.appendChild(refs.expand);
    document.body.appendChild(pill);
    enableDrag(pill, main);
    return pill;
  }

  function text(el) {
    return el ? (el.textContent || '').trim() : '';
  }

  function sync() {
    var r = root();
    if (!r) return;
    buildPill();
    var connected = r.classList.contains('connected') || !!r.querySelector('.connected-page');
    var name = connected ? text(r.querySelector('.peer-name')) : text(r.querySelector('.sheet-name'));
    var status;
    if (connected) {
      status = '通话中 ' + (text(r.querySelector('.duration')) || '00:00');
    } else {
      status = text(r.querySelector('.sheet-status')) || '语音通话';
      if (r.querySelector('.mic-blocked')) status = '麦克风未打开';
    }
    if (refs.name.textContent !== (name || '语音通话')) refs.name.textContent = name || '语音通话';
    if (refs.status.textContent !== status) refs.status.textContent = status;
    pill.classList.toggle('is-connected', connected);

    var incoming = !connected && !!r.querySelector('button.round-item.accept');
    refs.accept.hidden = !incoming;

    var muteBtn = r.querySelector('button.action.mute');
    refs.mute.hidden = !muteBtn;
    if (muteBtn) {
      var isMuted = muteBtn.classList.contains('on');
      refs.mute.classList.toggle('on', isMuted);
      refs.mute.innerHTML = isMuted ? ICON_MUTED : ICON_MIC;
      refs.mute.title = isMuted ? '取消静音' : '静音';
      refs.mute.setAttribute('aria-label', isMuted ? '取消静音' : '静音');
    }
  }

  function minimize() {
    var r = root();
    if (!r) return;
    buildPill();
    minimized = true;
    HTML.classList.add(MIN_CLASS);
    pill.hidden = false;
    sync();
    if (!pollTimer) pollTimer = setInterval(sync, 500);
  }

  function expand() {
    minimized = false;
    HTML.classList.remove(MIN_CLASS);
    if (pill) pill.hidden = true;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  function onRootGone() {
    currentRoot = null;
    speakerOn = false;
    expand();
  }

  function scan() {
    var r = root();
    if (!r) {
      if (currentRoot || minimized) onRootGone();
      return;
    }
    if (r !== currentRoot) {
      // 新的一通电话：默认展开，重置扬声器状态
      currentRoot = r;
      speakerOn = false;
      if (minimized) expand();
    }
    ensureButtons(r);
    if (minimized) sync();
  }

  // ---------- 拖动悬浮条 ----------
  function enableDrag(box, handle) {
    var sx = 0, sy = 0, ox = 0, oy = 0, dragging = false, moved = false, pid = null;
    handle.addEventListener('pointerdown', function (ev) {
      if (ev.button != null && ev.button !== 0) return;
      dragging = true; moved = false; pid = ev.pointerId;
      var rect = box.getBoundingClientRect();
      sx = ev.clientX; sy = ev.clientY; ox = rect.left; oy = rect.top;
    });
    window.addEventListener('pointermove', function (ev) {
      if (!dragging || ev.pointerId !== pid) return;
      var dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 6) return;
      if (!moved) {
        moved = true;
        try { handle.setPointerCapture(pid); } catch (e) {}
      }
      box.style.right = 'auto';
      box.style.bottom = 'auto';
      box.style.transform = 'none';
      var w = box.offsetWidth, h = box.offsetHeight;
      var left = Math.max(4, Math.min(window.innerWidth - w - 4, ox + dx));
      var top = Math.max(4, Math.min(window.innerHeight - h - 4, oy + dy));
      box.style.left = left + 'px';
      box.style.top = top + 'px';
    });
    function end(ev) {
      if (!dragging || (ev && ev.pointerId != null && ev.pointerId !== pid)) return;
      dragging = false;
      pid = null;
      if (moved) {
        var swallow = function (e) { e.stopPropagation(); e.preventDefault(); handle.removeEventListener('click', swallow, true); };
        handle.addEventListener('click', swallow, true);
        setTimeout(function () { handle.removeEventListener('click', swallow, true); }, 300);
      }
    }
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('resize', function () {
      if (!box.style.left) return;
      var left = Math.max(4, Math.min(window.innerWidth - box.offsetWidth - 4, parseFloat(box.style.left) || 4));
      var top = Math.max(4, Math.min(window.innerHeight - box.offsetHeight - 4, parseFloat(box.style.top) || 4));
      box.style.left = left + 'px';
      box.style.top = top + 'px';
    });
  }

  function start() {
    var mo = new MutationObserver(function () { scan(); });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
    window.addEventListener('popstate', scan);
    scan();
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);
})();
