'use strict';

const { pool } = require('../db/pool');

const PLAN_FREE = 'free';
const PLAN_PRO = 'pro';
const PRO_PRICE_USDT = 2666;
const PRO_DURATION_DAYS = 30;

const PLANS = [
  {
    code: PLAN_FREE,
    name: '免费档',
    priceUsdt: 0,
    periodLabel: '默认档位',
    description: '注册即享，适合先体验微信域名检测服务',
    features: [
      '免费使用微信域名检测',
      '对话功能暂不可用',
      '客服与域名功能暂不可用',
    ],
    availableFeatures: ['微信域名检测'],
    lockedFeatures: ['对话', '客服管理', '固定链接', '防洪域名池', '话务页登录地址'],
  },
  {
    code: PLAN_PRO,
    name: '一级团队套餐',
    priceUsdt: PRO_PRICE_USDT,
    periodLabel: '每月（30天）',
    durationDays: PRO_DURATION_DAYS,
    description: '开通后与正常一级团队一致，解锁全部核心业务能力',
    features: [
      '无限制使用对话',
      '无限制坐席',
      '防洪域名池',
      '三层轮询',
      '独立话务页（支持网页电话互打）',
      '微信域名检测',
    ],
    availableFeatures: [
      '无限制使用对话',
      '无限制坐席',
      '防洪域名池',
      '三层轮询',
      '独立话务页（支持网页电话互打）',
      '微信域名检测',
    ],
    lockedFeatures: [],
  },
];

function isTeamPlanActive(user) {
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  const code = String(user.plan_code || PLAN_PRO).toLowerCase();
  if (code !== PLAN_PRO) return false;
  if (!user.plan_expires_at) return true; // 历史/永久一级团队
  const exp = new Date(user.plan_expires_at).getTime();
  return Number.isFinite(exp) && exp > Date.now();
}

function getPlanSummary(user) {
  const active = isTeamPlanActive(user);
  const rawCode = String((user && user.plan_code) || PLAN_PRO).toLowerCase();
  const isPermanent = active && rawCode === PLAN_PRO && !(user && user.plan_expires_at);
  const expiresAt = user && user.plan_expires_at ? new Date(user.plan_expires_at).toISOString() : null;
  const expired = rawCode === PLAN_PRO && !!expiresAt && !active;
  return {
    planCode: active ? PLAN_PRO : PLAN_FREE,
    rawPlanCode: rawCode,
    planName: active ? '一级团队套餐' : (expired ? '套餐已到期（免费档）' : '免费档'),
    planActive: active,
    planPermanent: isPermanent,
    planExpiresAt: expiresAt,
    expired,
    priceUsdt: PRO_PRICE_USDT,
    durationDays: PRO_DURATION_DAYS,
  };
}

/**
 * 开通或续费一级团队套餐（30天 * months）。
 * 可传入已有事务的 client；不传则自建事务。
 */
async function activateProPlan(userId, months = 1, extClient = null) {
  const m = Math.max(1, Math.min(24, Math.floor(Number(months) || 1)));
  const days = m * PRO_DURATION_DAYS;
  const own = !extClient;
  const client = extClient || (await pool.connect());
  try {
    if (own) await client.query('BEGIN');
    const cur = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const user = cur.rows[0];
    if (!user) throw new Error('用户不存在');

    const now = new Date();
    let newExpiresAt;
    if (user.plan_code === PLAN_PRO && !user.plan_expires_at) {
      // 已是永久套餐，保持永久有效
      newExpiresAt = null;
    } else {
      const baseTime =
        user.plan_code === PLAN_PRO && user.plan_expires_at && new Date(user.plan_expires_at).getTime() > now.getTime()
          ? new Date(user.plan_expires_at)
          : now;
      newExpiresAt = new Date(baseTime.getTime() + days * 24 * 60 * 60 * 1000);
    }

    const updated = await client.query(
      `UPDATE users
          SET plan_code = $1,
              plan_expires_at = $2,
              seat_quota = CASE WHEN seat_quota = -1 THEN 0 ELSE seat_quota END,
              updated_at = NOW()
        WHERE id = $3
        RETURNING *`,
      [PLAN_PRO, newExpiresAt, userId]
    );
    if (own) await client.query('COMMIT');
    return updated.rows[0];
  } catch (err) {
    if (own) await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (own) client.release();
  }
}

function requirePaidPlan(req, res, next) {
  if (req.user && isTeamPlanActive(req.user)) return next();
  return res.status(403).json({
    code: 40301,
    message: '当前为免费档位，对话、客服与域名功能需开通 2666 USDT/月 套餐后使用',
  });
}

module.exports = {
  PLAN_FREE,
  PLAN_PRO,
  PRO_PRICE_USDT,
  PRO_DURATION_DAYS,
  PLANS,
  isTeamPlanActive,
  getPlanSummary,
  activateProPlan,
  requirePaidPlan,
};
