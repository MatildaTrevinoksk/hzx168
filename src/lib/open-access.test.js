'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isOpenPlatform, portalOpenToAllTeams } = require('./platform-access');

test('portal deployment is open for every team without a grant', async () => {
  assert.equal(portalOpenToAllTeams(), true);
  const portal = require('./portal');
  assert.equal(await portal.hasGrant(1), true);
  assert.equal(await portal.hasGrant(999999), true);
});

test('an enabled deploy interface is open to every team', () => {
  assert.equal(isOpenPlatform({ code: 'custom', status: 'enabled' }), true);
  assert.equal(isOpenPlatform({ code: 'custom', status: 'disabled' }), false);
  assert.equal(isOpenPlatform({ code: '', status: 'enabled' }), false);
  assert.equal(isOpenPlatform(null), false);
  assert.equal(isOpenPlatform(undefined), false);
});

test('removed deploy platforms stay closed even if a leftover row is enabled', () => {
  assert.equal(isOpenPlatform({ code: 'qwen', status: 'enabled' }), false);
  assert.equal(isOpenPlatform({ code: 'netlify', status: 'enabled' }), false);
  assert.equal(isOpenPlatform({ code: 'doubao', status: 'enabled' }), false);
});
