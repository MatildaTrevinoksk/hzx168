'use strict';

/**
 * 部署接口、入口部署的开放规则。
 * team_platform_grants / team_portal_grants 仍保留历史数据，访问控制不再读取。
 */

/** 入口部署对所有一级团队开放，不再按团队授权。 */
function portalOpenToAllTeams() {
  return true;
}

/**
 * 部署接口是否对所有团队开放。
 * 只看接口记录自身是否启用，不看该团队有没有授权行。
 */
function isOpenPlatform(row) {
  return Boolean(row && row.code && row.status === 'enabled');
}

module.exports = {
  portalOpenToAllTeams,
  isOpenPlatform,
};

