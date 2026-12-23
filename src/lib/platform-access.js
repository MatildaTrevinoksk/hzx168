'use strict';

/**
 * 部署接口、入口部署的开放规则。
 * team_platform_grants / team_portal_grants 仍保留历史数据，访问控制不再读取。
 */

/** 已下线、不可再作为可用部署接口的平台。 */
const REMOVED_DEPLOY_PLATFORMS = new Set(['qwen', 'doubao', 'netlify']);

/** 入口部署对所有一级团队开放，不再按团队授权。 */
function portalOpenToAllTeams() {
  return true;
}

function isRemovedDeployPlatform(code) {
  return REMOVED_DEPLOY_PLATFORMS.has(String(code || '').trim().toLowerCase());
}

/**
 * 部署接口是否对所有团队开放。
 * 只看接口记录自身是否启用，不看该团队有没有授权行。
 * 已下线的平台即使库里仍有记录，也不再视为可用。
 */
function isOpenPlatform(row) {
  return Boolean(
    row &&
    row.code &&
    row.status === 'enabled' &&
    !isRemovedDeployPlatform(row.code)
  );
}

module.exports = {
  portalOpenToAllTeams,
  isOpenPlatform,
  isRemovedDeployPlatform,
};
