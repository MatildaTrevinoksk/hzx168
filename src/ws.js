const { WebSocketServer } = require('ws');
const jwt = require('jsonwebtoken');
const { pool } = require('./db/pool');
const { serializeMessage } = require('./lib/cs');

const rooms = new Map();
const agentSockets = new Map();
const teamSockets = new Map();
const visitorSockets = new Map();
const teamStaffSockets = new Map();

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

function roomAdd(conversationId, socket) {
  setAdd(rooms, Number(conversationId), socket);
}

function roomRemove(socket) {
  if (!socket.conversationId) return;
  setRemove(rooms, Number(socket.conversationId), socket);
  socket.conversationId = undefined;
}

function isAgentOnline(agentId) {
  return setHas(agentSockets, Number(agentId));
}

function isTeamOnline(teamId) {
  return setHas(teamSockets, Number(teamId));
}

function isVisitorOnline(conversationId) {
  return setHas(visitorSockets, Number(conversationId));
}

function send(socket, payload) {
  if (socket.readyState === 1) {
    socket.send(JSON.stringify(payload));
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
    return { actorType: 'agent', agentId: agent.id, teamId: agent.team_id };
  }
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [payload.sub]);
  const user = rows[0];
  if (!user || user.status !== 'enabled') throw new Error('invalid');
  if (user.role === 'user') return { actorType: 'team', teamId: user.id };
  if (user.role === 'super_admin') return { actorType: 'super_admin' };
  throw new Error('invalid');
}

function canJoin(auth, conversation) {
  if (auth.actorType === 'visitor') return conversation.id === auth.conversationId;
  if (auth.actorType === 'team') return conversation.team_id === auth.teamId;
  if (auth.actorType === 'agent') {
    return conversation.owner_type === 'agent' && conversation.owner_id === auth.agentId;
  }
  return false;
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
      if (payload.event !== 'join' || !payload.conversationId) return;
      try {
        const { rows } = await pool.query('SELECT * FROM conversations WHERE id = $1', [Number(payload.conversationId)]);
        const conversation = rows[0];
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
    });

    socket.on('close', () => {
      roomRemove(socket);
      detachPresence(socket);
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
