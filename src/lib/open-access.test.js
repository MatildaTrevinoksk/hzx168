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
  assert.equal(isOpenPlatform({ code: 'example', status: 'enabled' }), true);
  assert.equal(isOpenPlatform({ code: 'other', status: 'enabled' }), true);
  assert.equal(isOpenPlatform({ code: 'example', status: 'disabled' }), false);
  assert.equal(isOpenPlatform({ code: '', status: 'enabled' }), false);
  assert.equal(isOpenPlatform(null), false);
  assert.equal(isOpenPlatform(undefined), false);
});

