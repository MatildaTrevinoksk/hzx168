const { WebSocketServer } = require('ws');
const jwt = require('jsonwebtoken');
const { isTeamOrAgentTokenRevoked } = require('./middleware/auth');
const { pool } = require('./db/pool');
const { serializeMessage } = require('./lib/cs');
const crypto = require('crypto');

const rooms = new Map();
const agentSockets = new Map();
const teamSockets = new Map();
const visitorSockets = new Map();
const teamStaffSockets = new Map();

/** @type {Map<string, object>} */
const callsById = new Map();
/** @type {Map<number, string>} conversationId -> callId */
const callByConversation = new Map();

const CALL_RING_TIMEOUT_MS = 60 * 1000;

function setAdd(map, key, socket) {
  if (key === undefined || key === null) return;
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(socket);
}

function setRemove(map, key, socket) {
  if (key === undefined || key === null) return;
  const set = map.get(key);
  if (!set) return;
  set.delete(socket);
  if (set.size === 0) map.delete(key);
}

function setHas(map, key) {
  const set = map.get(key);
  return !!(set && set.size > 0);
}

function isSocketOpen(socket) {
  return !!socket && socket.readyState === 1;
}

// Count only sockets that are actually OPEN (readyState === 1).
// Half-dead sockets (closing/closed but not yet removed from the set) are not counted.
function countOpen(set) {
  if (!set) return 0;
  let n = 0;
  for (const socket of set) {
    if (isSocketOpen(socket)) n += 1;
  }
  return n;
}

function setHasOpen(map, key) {
  return countOpen(map.get(key)) > 0;
}

function roomAdd(conversationId, socket) {
  setAdd(rooms, Number(conversationId), socket);
}

function roomRemove(socket) {
  if (!socket.conversationId) return;
  setRemove(rooms, Number(socket.conversationId), socket);
  socket.conversationId = undefined;
}

function isAgentOnline(agentId) {
  return setHasOpen(agentSockets, Number(agentId));
}

function isTeamOnline(teamId) {
  return setHasOpen(teamSockets, Number(teamId));
}

function isVisitorOnline(conversationId) {
  if (setHasOpen(visitorSockets, Number(conversationId))) return true;
  // socketsForParty(visitor) also delivers via the conversation room, so keep online check consistent
  const room = rooms.get(Number(conversationId));
  if (!room) return false;
  for (const socket of room) {
    if (socket.actorType === 'visitor' && isSocketOpen(socket)) return true;
  }
  return false;
}

function send(socket, payload) {
  if (!socket || socket.readyState !== 1) return false;
  try {
    socket.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function broadcastToTeamStaff(teamId, payload) {
  const set = teamStaffSockets.get(Number(teamId));
  if (!set) return;
  for (const socket of set) send(socket, payload);
}

function collectBroadcastTargets(conversation) {
  const id = Number(typeof conversation === 'object' ? conversation.id : conversation);
  const teamId = typeof conversation === 'object'
    ? Number(conversation.team_id || conversation.teamId)
    : 0;
  const ownerType = typeof conversation === 'object'
    ? (conversation.owner_type || conversation.ownerType || '')
    : '';
  const ownerId = typeof conversation === 'object'
    ? Number(conversation.owner_id || conversation.ownerId)
    : 0;
  const targets = new Set();
  for (const set of [rooms.get(id), visitorSockets.get(id)]) {
    if (set) for (const socket of set) targets.add(socket);
  }
  const staff = teamId ? teamStaffSockets.get(teamId) : null;
  if (staff) {
    for (const socket of staff) {
      const auth = socket.auth || {};
      if (auth.actorType === 'team') targets.add(socket);
      if (auth.actorType === 'agent' && ownerType === 'agent' && Number(auth.agentId) === ownerId) {
        targets.add(socket);
      }
    }
  }
  return targets;
}

function broadcast(conversation, payload) {
  const targets = collectBroadcastTargets(conversation);
  if (!targets.size) return;
  for (const socket of targets) {
    if (payload.event === 'message' && socket.actorType === 'visitor') {
      const data = serializeMessage(
        {
          id: payload.data.id,
          conversation_id: payload.data.conversationId,
          sender_type: payload.data.senderType,
          sender_id: payload.data.senderId,
          msg_type: payload.data.type,
          content: payload.data.content,
          recalled: false,
          recalled_at: null,
          visitor_read_at: null,
          created_at: payload.data.createdAt,
        },
        { forVisitor: true }
      );
      send(socket, { event: 'message', data });
    } else if (payload.event === 'messageRecalled' && socket.actorType === 'visitor') {
      send(socket, { event: 'messageRemoved', data: payload.data });
    } else if (payload.event === 'read' && socket.actorType === 'visitor') {
      continue;
    } else {
      send(socket, payload);
    }
  }
}

function partyFromAuth(auth) {
  if (!auth) return null;
  if (auth.actorType === 'visitor') {
    return { actorType: 'visitor', id: Number(auth.conversationId) };
  }
  if (auth.actorType === 'agent') {
    return { actorType: 'agent', id: Number(auth.agentId) };
  }
  if (auth.actorType === 'team') {
    return { actorType: 'team', id: Number(auth.teamId) };
  }
  return null;
}

function partyKey(party) {
  if (!party) return '';
  return `${party.actorType}:${Number(party.id)}`;
}

function sameParty(a, b) {
  return partyKey(a) === partyKey(b);
}

function peerPartyForConversation(conversation, fromParty) {
  const visitorParty = { actorType: 'visitor', id: Number(conversation.id) };
  if (fromParty.actorType === 'visitor') {
    if (conversation.owner_type === 'agent') {
      return { actorType: 'agent', id: Number(conversation.owner_id) };
    }
    return { actorType: 'team', id: Number(conversation.team_id) };
  }
  return visitorParty;
}

function isPartyOnline(party) {
  if (!party) return false;
  if (party.actorType === 'visitor') return isVisitorOnline(party.id);
  if (party.actorType === 'agent') return isAgentOnline(party.id);
  if (party.actorType === 'team') {
    return isTeamOnline(party.id) || setHasOpen(teamStaffSockets, Number(party.id));
  }
  return false;
}

function socketsForParty(party, conversation) {
  const out = new Set();
  if (!party) return out;
  if (party.actorType === 'visitor') {
    const set = visitorSockets.get(Number(party.id));
    if (set) for (const s of set) out.add(s);
    const room = rooms.get(Number(conversation.id));
    if (room) {
      for (const s of room) {
        if (s.actorType === 'visitor') out.add(s);
      }
    }
    return out;
  }
  if (party.actorType === 'agent') {
    const set = agentSockets.get(Number(party.id));
    if (set) for (const s of set) out.add(s);
    return out;
  }
  if (party.actorType === 'team') {
    const staff = teamStaffSockets.get(Number(party.id));
    if (staff) {
      for (const s of staff) {
        if (s.auth && s.auth.actorType === 'team') out.add(s);
      }
    }
    const team = teamSockets.get(Number(party.id));
    if (team) for (const s of team) out.add(s);
    return out;
  }
  return out;
}

// Returns number of sockets the payload was actually written to.
function sendToParty(party, conversation, payload) {
  let delivered = 0;
  for (const socket of socketsForParty(party, conversation)) {
    if (!isSocketOpen(socket)) continue;
    if (send(socket, payload)) delivered += 1;
  }
  return delivered;
}

function callConversation(call) {
  return { id: call.conversationId, team_id: call.teamId, owner_type: call.ownerType, owner_id: call.ownerId };
}

// Open-socket count for a call party (same target set used for delivery).
function partyLabel(party) {
  if (!party) return '-';
  return `${party.actorType}:${Number(party.id)}`;
}

function addPartyCount(counts, party, n) {
  if (!party) return;
  if (party.actorType === 'visitor') counts.visitor += n;
  else if (party.actorType === 'agent') counts.agent += n;
  else if (party.actorType === 'team') counts.team += n;
}

// One log line per call.* delivery. No tokens / SDP / ICE contents are logged.
function logCallDelivery(payload, call, counts, extra) {
  const event = payload && payload.event ? String(payload.event) : '';
  if (!event.startsWith('call.')) return;
  const data = payload && payload.data && typeof payload.data === 'object' ? payload.data : {};
  const callId = (call && call.id) || data.callId || '-';
  const conversationId = (call && call.conversationId) || data.conversationId || '-';
  const parts = [
    '[call-delivery]',
    `event=${event}`,
    `callId=${callId}`,
    `conversationId=${conversationId}`,
    `from=${partyLabel(call && call.from)}`,
    `to=${partyLabel(call && call.to)}`,
    `deliveredAgentCount=${counts.agent}`,
    `deliveredVisitorCount=${counts.visitor}`,
    `deliveredTeamCount=${counts.team}`,
  ];
  if (data.reason) parts.push(`reason=${String(data.reason)}`);
  if (extra) parts.push(extra);
  console.log(parts.join(' '));
}

// Returns { agent, visitor, team } delivered socket counts.
function sendToCallParties(call, payload, exceptParty) {
  const conversation = callConversation(call);
  const counts = { agent: 0, visitor: 0, team: 0 };
  for (const party of [call.from, call.to]) {
    if (exceptParty && sameParty(party, exceptParty)) continue;
    addPartyCount(counts, party, sendToParty(party, conversation, payload));
  }
  logCallDelivery(payload, call, counts);
  return counts;
}

function deliveredCountForPartyKind(counts, party) {
  if (!party || !counts) return 0;
  if (party.actorType === 'visitor') return counts.visitor;
  if (party.actorType === 'agent') return counts.agent;
  if (party.actorType === 'team') return counts.team;
  return 0;
}

function clearCallTimer(call) {
  if (call && call.timer) {
    clearTimeout(call.timer);
    call.timer = null;
  }
}

function removeCall(call, reason) {
  if (!call || call.status === 'ended') return;
  clearCallTimer(call);
  call.status = 'ended';
  callsById.delete(call.id);
  const current = callByConversation.get(Number(call.conversationId));
  if (current === call.id) callByConversation.delete(Number(call.conversationId));
  sendToCallParties(call, {
    event: 'call.ended',
    data: { callId: call.id, reason: reason || 'ended' },
  });
}

function failCallInvite(socket, conversationId, reason, callId) {
  const payload = {
    event: 'call.failed',
    data: {
      callId: callId || undefined,
      conversationId: Number(conversationId) || undefined,
      reason,
    },
  };
  const ok = send(socket, payload);
  const counts = { agent: 0, visitor: 0, team: 0 };
  addPartyCount(counts, partyFromAuth(socket && socket.auth), ok ? 1 : 0);
  const call = callId ? callsById.get(String(callId)) : null;
  logCallDelivery(payload, call || null, counts, `target=${partyLabel(partyFromAuth(socket && socket.auth))}`);
}

async function loadConversation(conversationId) {
  const { rows } = await pool.query('SELECT * FROM conversations WHERE id = $1', [Number(conversationId)]);
  return rows[0] || null;
}

function canJoin(auth, conversation) {
  if (auth.actorType === 'visitor') return conversation.id === auth.conversationId;
  if (auth.actorType === 'team') return conversation.team_id === auth.teamId;
  if (auth.actorType === 'agent') {
    return conversation.owner_type === 'agent' && conversation.owner_id === auth.agentId;
  }
  return false;
}

function getCallForSocket(socket, callId) {
  const call = callsById.get(String(callId || ''));
  if (!call || call.status === 'ended') return null;
  const me = partyFromAuth(socket.auth);
  if (!me) return null;
  if (!sameParty(me, call.from) && !sameParty(me, call.to)) return null;
  return call;
}

async function handleCallInvite(socket, payload) {
  const conversationId = Number(payload.conversationId || socket.conversationId);
  if (!conversationId) {
    failCallInvite(socket, conversationId, 'error');
    return;
  }
  const conversation = await loadConversation(conversationId);
  if (!conversation || !canJoin(socket.auth, conversation)) {
    failCallInvite(socket, conversationId, 'denied');
    return;
  }
  if (callByConversation.has(conversationId)) {
    failCallInvite(socket, conversationId, 'busy');
    return;
  }
  const from = partyFromAuth(socket.auth);
  if (!from) {
    failCallInvite(socket, conversationId, 'denied');
    return;
  }
  const to = peerPartyForConversation(conversation, from);
  if (!isPartyOnline(to)) {
    failCallInvite(socket, conversationId, 'offline');
    return;
  }
  const callId = crypto.randomUUID();
  const call = {
    id: callId,
    conversationId,
    teamId: Number(conversation.team_id),
    ownerType: conversation.owner_type || '',
    ownerId: Number(conversation.owner_id || 0),
    from,
    to,
    status: 'ringing',
    timer: null,
  };
  call.timer = setTimeout(() => {
    const current = callsById.get(callId);
    if (current && current.status === 'ringing') removeCall(current, 'timeout');
  }, CALL_RING_TIMEOUT_MS);
  callsById.set(callId, call);
  callByConversation.set(conversationId, callId);
  socket.conversationId = conversationId;
  roomAdd(conversationId, socket);
  const ringing = {
    event: 'call.ringing',
    data: {
      callId,
      conversationId,
      from,
      to,
    },
  };
  const delivered = sendToCallParties(call, ringing);
  // Callee had no OPEN socket that actually received call.ringing (half-dead socket counted as online,
  // or socket dropped between the online check and the send): end right away instead of ringing 60s.
  if (deliveredCountForPartyKind(delivered, call.to) === 0) {
    removeCall(call, 'offline');
  }
}

function handleCallAccept(socket, payload) {
  const call = getCallForSocket(socket, payload.callId);
  if (!call) {
    failCallInvite(socket, socket.conversationId, 'error', payload.callId);
    return;
  }
  const me = partyFromAuth(socket.auth);
  if (!sameParty(me, call.to) || call.status !== 'ringing') {
    failCallInvite(socket, call.conversationId, 'busy', call.id);
    return;
  }
  clearCallTimer(call);
  call.status = 'active';
  sendToCallParties(call, { event: 'call.accepted', data: { callId: call.id } });
}

function handleCallReject(socket, payload) {
  const call = getCallForSocket(socket, payload.callId);
  if (!call) return;
  const me = partyFromAuth(socket.auth);
  if (!sameParty(me, call.to) || call.status !== 'ringing') return;
  clearCallTimer(call);
  call.status = 'ended';
  callsById.delete(call.id);
  callByConversation.delete(Number(call.conversationId));
  sendToCallParties(call, { event: 'call.rejected', data: { callId: call.id } });
}

function handleCallCancel(socket, payload) {
  const call = getCallForSocket(socket, payload.callId);
  if (!call) return;
  const me = partyFromAuth(socket.auth);
  if (!sameParty(me, call.from) || call.status !== 'ringing') return;
  clearCallTimer(call);
  call.status = 'ended';
  callsById.delete(call.id);
  callByConversation.delete(Number(call.conversationId));
  sendToCallParties(call, { event: 'call.canceled', data: { callId: call.id } });
}

function handleCallHangup(socket, payload) {
  const call = getCallForSocket(socket, payload.callId);
  if (!call) return;
  removeCall(call, 'hangup');
}

function handleCallSignal(socket, payload, eventName) {
  const call = getCallForSocket(socket, payload.callId);
  if (!call || call.status === 'ended') return;
  if (eventName !== 'call.ice' && call.status !== 'active' && call.status !== 'ringing') return;
  const me = partyFromAuth(socket.auth);
  const peer = sameParty(me, call.from) ? call.to : call.from;
  const conversation = {
    id: call.conversationId,
    team_id: call.teamId,
    owner_type: call.ownerType,
    owner_id: call.ownerId,
  };
  const data = { callId: call.id };
  if (eventName === 'call.offer' || eventName === 'call.answer') {
    if (!payload.sdp) return;
    data.sdp = payload.sdp;
  } else if (eventName === 'call.ice') {
    if (payload.candidate === undefined) return;
    data.candidate = payload.candidate;
  } else {
    return;
  }
  const n = sendToParty(peer, conversation, { event: eventName, data });
  const counts = { agent: 0, visitor: 0, team: 0 };
  addPartyCount(counts, peer, n);
  logCallDelivery({ event: eventName, data: { callId: call.id } }, call, counts);
}

function endCallsForSocket(socket) {
  const me = partyFromAuth(socket.auth);
  if (!me) return;
  for (const call of [...callsById.values()]) {
    if (!sameParty(me, call.from) && !sameParty(me, call.to)) continue;
    // only end if this party has no remaining sockets
    const conversation = {
      id: call.conversationId,
      team_id: call.teamId,
      owner_type: call.ownerType,
      owner_id: call.ownerId,
    };
    if (socketsForParty(me, conversation).size > 0) continue;
    removeCall(call, 'offline');
  }
}

function attachPresence(socket) {
  const auth = socket.auth || {};
  socket.presence = {};
  if (auth.actorType === 'agent') {
    const agentId = Number(auth.agentId);
    const teamId = Number(auth.teamId);
    const wasOnline = isAgentOnline(agentId);
    socket.presence.agentId = agentId;
    socket.presence.teamId = teamId;
    setAdd(agentSockets, agentId, socket);
    setAdd(teamStaffSockets, teamId, socket);
    if (!wasOnline) {
      broadcastToTeamStaff(teamId, {
        event: 'presence',
        data: { type: 'agent', id: agentId, loggedIn: true },
      });
    }
  } else if (auth.actorType === 'team') {
    const teamId = Number(auth.teamId);
    socket.presence.teamId = teamId;
    setAdd(teamSockets, teamId, socket);
    setAdd(teamStaffSockets, teamId, socket);
  } else if (auth.actorType === 'visitor') {
    const conversationId = Number(auth.conversationId);
    const teamId = Number(auth.teamId);
    const wasOnline = isVisitorOnline(conversationId);
    socket.presence.conversationId = conversationId;
    socket.presence.teamId = teamId;
    setAdd(visitorSockets, conversationId, socket);
    if (!wasOnline) {
      broadcastToTeamStaff(teamId, {
        event: 'presence',
        data: { type: 'visitor', conversationId, visitorOnline: true },
      });
    }
  }
}

function detachPresence(socket) {
  const presence = socket.presence || {};
  if (presence.agentId) {
    setRemove(agentSockets, presence.agentId, socket);
    setRemove(teamStaffSockets, presence.teamId, socket);
    if (!isAgentOnline(presence.agentId)) {
      broadcastToTeamStaff(presence.teamId, {
        event: 'presence',
        data: { type: 'agent', id: presence.agentId, loggedIn: false },
      });
    }
  } else if (socket.auth && socket.auth.actorType === 'team') {
    setRemove(teamSockets, presence.teamId, socket);
    setRemove(teamStaffSockets, presence.teamId, socket);
  } else if (presence.conversationId) {
    setRemove(visitorSockets, presence.conversationId, socket);
    if (!isVisitorOnline(presence.conversationId)) {
      broadcastToTeamStaff(presence.teamId, {
        event: 'presence',
        data: { type: 'visitor', conversationId: presence.conversationId, visitorOnline: false },
      });
    }
  }
  socket.presence = {};
}

function closeAgentSockets(agentId) {
  const set = agentSockets.get(Number(agentId));
  if (!set) return;
  for (const socket of [...set]) {
    socket.close(4403, 'disabled');
  }
}

async function authorize(token) {
  const payload = jwt.verify(token, process.env.JWT_SECRET);
  if (payload.typ === 'visitor') {
    const conv = await pool.query('SELECT * FROM conversations WHERE id = $1 AND visitor_id = $2', [
      payload.conversationId,
      payload.sub,
    ]);
    if (!conv.rows[0]) throw new Error('invalid');
    return { actorType: 'visitor', conversationId: conv.rows[0].id, teamId: conv.rows[0].team_id };
  }
  if (payload.typ === 'agent') {
    const { rows } = await pool.query(
      `SELECT a.*, u.status AS team_status
         FROM agents a
         JOIN users u ON u.id = a.team_id
        WHERE a.id = $1`,
      [payload.sub]
    );
    const agent = rows[0];
    if (!agent || agent.status !== 'enabled' || agent.team_status !== 'enabled') throw new Error('invalid');
    if (isTeamOrAgentTokenRevoked(payload)) throw new Error('revoked');
    return { actorType: 'agent', agentId: agent.id, teamId: agent.team_id };
  }
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [payload.sub]);
  const user = rows[0];
  if (!user || user.status !== 'enabled') throw new Error('invalid');
  if (user.role === 'user') {
    if (isTeamOrAgentTokenRevoked(payload, user.role)) throw new Error('revoked');
    return { actorType: 'team', teamId: user.id };
  }
  if (user.role === 'super_admin') return { actorType: 'super_admin' };
  throw new Error('invalid');
}

function unwrapCallPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const data = payload.data && typeof payload.data === 'object' ? payload.data : null;
  if (!data) return payload;
  return {
    ...data,
    ...payload,
    conversationId: payload.conversationId ?? data.conversationId,
    callId: payload.callId ?? data.callId,
    sdp: payload.sdp ?? data.sdp,
    candidate: payload.candidate !== undefined ? payload.candidate : data.candidate,
  };
}

async function handleSocketMessage(socket, payload) {
  const event = payload && payload.event;
  if (!event) return;
  if (String(event).startsWith('call.')) payload = unwrapCallPayload(payload);

  if (event === 'join') {
    if (!payload.conversationId) return;
    try {
      const conversation = await loadConversation(payload.conversationId);
      if (!conversation || !canJoin(socket.auth, conversation)) {
        send(socket, { event: 'error', message: '没有权限' });
        return;
      }
      roomRemove(socket);
      socket.conversationId = conversation.id;
      roomAdd(conversation.id, socket);
      send(socket, { event: 'joined', data: { conversationId: conversation.id } });
    } catch (err) {
      console.error(err);
    }
    return;
  }

  if (event === 'call.invite') {
    await handleCallInvite(socket, payload);
    return;
  }
  if (event === 'call.accept') {
    handleCallAccept(socket, payload);
    return;
  }
  if (event === 'call.reject') {
    handleCallReject(socket, payload);
    return;
  }
  if (event === 'call.cancel') {
    handleCallCancel(socket, payload);
    return;
  }
  if (event === 'call.hangup') {
    handleCallHangup(socket, payload);
    return;
  }
  if (event === 'call.offer' || event === 'call.answer' || event === 'call.ice') {
    handleCallSignal(socket, payload, event);
  }
}

function attachWs(server) {
  const wss = new WebSocketServer({ server, path: '/ws/cs' });
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (socket.isAlive === false) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }, 30000);
  wss.on('close', () => clearInterval(heartbeat));
  wss.on('connection', async (socket, req) => {
    socket.isAlive = true;
    socket.on('pong', () => {
      socket.isAlive = true;
    });
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const token = url.searchParams.get('token') || '';
      if (!token) throw new Error('no token');
      socket.auth = await authorize(token);
      socket.actorType = socket.auth.actorType;
      send(socket, { event: 'ready' });
      attachPresence(socket);
    } catch {
      socket.close(4401, 'unauthorized');
      return;
    }

    socket.on('message', async (raw) => {
      let payload;
      try {
        payload = JSON.parse(raw.toString());
      } catch {
        return;
      }
      try {
        await handleSocketMessage(socket, payload);
      } catch (err) {
        console.error('[ws] call/message handler failed', err);
        send(socket, {
          event: 'call.failed',
          data: { reason: 'error', conversationId: socket.conversationId },
        });
      }
    });

    socket.on('close', () => {
      roomRemove(socket);
      detachPresence(socket);
      endCallsForSocket(socket);
    });
  });
  return wss;
}

module.exports = {
  attachWs,
  broadcast,
  isAgentOnline,
  isTeamOnline,
  isVisitorOnline,
  closeAgentSockets,
};
