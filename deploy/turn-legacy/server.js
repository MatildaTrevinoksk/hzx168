'use strict';
const Turn = require('node-turn');
const user = process.env.TURN_USER || 'hzxturn';
const pass = process.env.TURN_PASS || '';
const listeningPort = Number(process.env.TURN_PORT || 3478);
if (!pass) {
  console.error('TURN_PASS required');
  process.exit(1);
}
const server = new Turn({
  listeningPort,
  listeningIps: ['0.0.0.0'],
  relayIps: ['102.204.223.86'],
  externalIps: { '102.204.223.86': '102.204.223.86' },
  authMech: 'long-term',
  credentials: { [user]: pass },
  realm: 'hzx188.cc',
  debugLevel: 'INFO',
});
server.start();
console.log('[hzx-turn] listening', listeningPort, 'user', user);
