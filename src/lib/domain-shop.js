'use strict';

/**
 * 域名商城：超管录入域名 + 定价，用户下单购买。
 *
 * 状态流转：
 *   domain_products.status   on_sale（在售）→ reserved（已被下单锁定）→ sold（已售）
 *                            offline（下架）
 *   domain_orders.status     pending（待付款）→ paid（已付款）→ delivered（已交付）
 *                            cancelled（已取消）
 */

const crypto = require('crypto');
const { pool } = require('../db/pool');
const balanceLib = require('./balance');
const siteLib = require('./site');
const dns = require('dns').promises;

const PRODUCT_STATUS = ['draft', 'on_sale', 'reserved', 'sold', 'offline'];
const ORDER_STATUS = ['pending', 'paid', 'delivered', 'cancelled'];

function normalizeDomain(input) {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^www\./, '');
}

function genOrderNo() {
  const ts = new Date();
  const y = ts.getFullYear();
  const m = String(ts.getMonth() + 1).padStart(2, '0');
  const d = String(ts.getDate()).padStart(2, '0');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `D${y}${m}${d}${rand}`;
}

/** 商品列表（超管：全部；用户：只在售） */
async function listProducts(opts = {}) {
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(opts.pageSize) || 20));
  const offset = (page - 1) * pageSize;
  const params = [];
  const conds = [];

  if (opts.status && PRODUCT_STATUS.includes(opts.status)) {
    params.push(opts.status);
    conds.push(`status = $${params.length}`);
  }
  if (opts.onlyOnSale) conds.push("status = 'on_sale'");
  if (opts.q) {
    params.push(`%${String(opts.q).trim()}%`);
    conds.push(`(domain ILIKE $${params.length} OR title ILIKE $${params.length} OR tags ILIKE $${params.length})`);
  }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';

  const totalRes = await pool.query(`SELECT COUNT(*)::int AS total FROM domain_products ${where}`, params);
  const listRes = await pool.query(
    `SELECT * FROM domain_products ${where}
      ORDER BY sort_weight DESC, id DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset]
  );

  return { items: listRes.rows, total: totalRes.rows[0].total, page, pageSize };
}

async function getProduct(id) {
  const r = await pool.query('SELECT * FROM domain_products WHERE id = $1', [id]);
  return r.rows[0] || null;
}

async function createProduct(data) {
  const domain = normalizeDomain(data.domain);
  if (!domain) throw new Error('域名不能为空');
  const price = Number(data.price);
  if (!Number.isFinite(price) || price < 0) throw new Error('价格不合法');

  const r = await pool.query(
    `INSERT INTO domain_products (domain, price, currency, title, intro, tags, status, sort_weight)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      domain,
      price,
      String(data.currency || 'CNY').slice(0, 8),
      String(data.title || '').slice(0, 190),
      String(data.intro || '').slice(0, 5000),
      String(data.tags || '').slice(0, 190),
      PRODUCT_STATUS.includes(data.status) ? data.status : 'on_sale',
      Number(data.sortWeight) || 0,
    ]
  );
  return r.rows[0];
}

async function updateProduct(id, data) {
  const cur = await getProduct(id);
  if (!cur) throw new Error('域名不存在');

  const sets = [];
  const params = [];
  const push = (col, val) => {
    params.push(val);
    sets.push(`${col} = $${params.length}`);
  };

  if (data.domain !== undefined) {
    const d = normalizeDomain(data.domain);
    if (!d) throw new Error('域名不能为空');
    push('domain', d);
  }
  if (data.price !== undefined) {
    const p = Number(data.price);
    if (!Number.isFinite(p) || p < 0) throw new Error('价格不合法');
    push('price', p);
  }
  if (data.currency !== undefined) push('currency', String(data.currency).slice(0, 8));
  if (data.title !== undefined) push('title', String(data.title).slice(0, 190));
  if (data.intro !== undefined) push('intro', String(data.intro).slice(0, 5000));
  if (data.tags !== undefined) push('tags', String(data.tags).slice(0, 190));
  if (data.status !== undefined) {
    if (!PRODUCT_STATUS.includes(data.status)) throw new Error('状态不合法');
    push('status', data.status);
  }
  if (data.sortWeight !== undefined) push('sort_weight', Number(data.sortWeight) || 0);

  if (!sets.length) return cur;
  params.push(id);
  const r = await pool.query(
    `UPDATE domain_products SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length} RETURNING *`,
    params
  );
  return r.rows[0];
}

async function deleteProduct(id) {
  const used = await pool.query(
    "SELECT COUNT(*)::int AS n FROM domain_orders WHERE product_id = $1 AND status <> 'cancelled'",
    [id]
  );
  if (used.rows[0].n > 0) throw new Error('该域名已有订单，不能删除（请改为下架）');
  await pool.query('DELETE FROM domain_products WHERE id = $1', [id]);
}

/** 批量删除：有订单的跳过，其余删除 */
async function batchDelete(ids = []) {
  if (!Array.isArray(ids) || !ids.length) throw new Error('请先勾选域名');
  const nums = ids.map((x) => Number(x)).filter((x) => Number.isFinite(x));
  if (!nums.length) throw new Error('域名 ID 不合法');

  const result = { deleted: 0, skipped: 0, details: [] };

  for (const id of nums) {
    const row = await pool.query('SELECT id, domain FROM domain_products WHERE id = $1', [id]);
    const product = row.rows[0];
    if (!product) {
      result.skipped += 1;
      result.details.push({ id, reason: '不存在' });
      continue;
    }
    const used = await pool.query(
      "SELECT COUNT(*)::int AS n FROM domain_orders WHERE product_id = $1 AND status <> 'cancelled'",
      [id]
    );
    if (used.rows[0].n > 0) {
      result.skipped += 1;
      result.details.push({ id, domain: product.domain, reason: '已有订单，不能删除（请改为下架）' });
      continue;
    }
    await pool.query('DELETE FROM domain_products WHERE id = $1', [id]);
    result.deleted += 1;
  }
  return result;
}

/** 查域名是否解析到目标 IP */
async function resolveOne(domain, expectIp) {
  try {
    const ips = await dns.resolve4(domain);
    return { ok: ips.includes(expectIp), ips };
  } catch (e) {
    return { ok: false, ips: [], error: e.code || e.message };
  }
}

/**
 * 批量导入域名。
 *
 * 每行支持三种写法：
 *   8888bw.com                纯域名 → 记为 draft（未定价），不展示给用户
 *   8888bw.com,199            带价格 → 直接 on_sale
 *   8888bw.com,199,好记短域名  带价格和标题
 *
 * opts.checkDns = true 时校验解析是否指向 server_ip，未解析的跳过
 */
async function importProducts(text, opts = {}) {
  const lines = String(text || '')
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);
  const result = { inserted: 0, updated: 0, skipped: 0, unresolved: 0, errors: [] };

  let expectIp = '';
  if (opts.checkDns) {
    const r = await pool.query("SELECT value FROM app_settings WHERE key = 'server_ip'");
    expectIp = r.rows[0] ? r.rows[0].value : '';
  }

  for (const line of lines) {
    const parts = line.split(/[,\t]/).map((x) => x.trim());
    const domainRaw = parts[0] || '';
    const domain = normalizeDomain(domainRaw);

    // 价格可省；给了就必须是数字
    let price = 0;
    let hasPrice = false;
    if (parts[1] !== undefined && parts[1] !== '') {
      const p = Number(parts[1]);
      if (!Number.isFinite(p) || p < 0) {
        result.skipped += 1;
        result.errors.push({ line, reason: '价格不是合法数字' });
        continue;
      }
      price = p;
      hasPrice = true;
    }
    const title = parts.slice(2).join(' ').slice(0, 190);

    if (!domain) {
      result.skipped += 1;
      result.errors.push({ line, reason: '域名不合法' });
      continue;
    }

    let resolvedIp = '';
    let resolvedAt = null;
    if (opts.checkDns && expectIp) {
      const chk = await resolveOne(domain, expectIp);
      if (!chk.ok) {
        result.unresolved += 1;
        result.skipped += 1;
        result.errors.push({
          line,
          reason: `未解析到 ${expectIp}（当前：${chk.ips.join(',') || chk.error || '无 A 记录'}）`,
        });
        continue;
      }
      resolvedIp = chk.ips.find((x) => x === expectIp) || chk.ips[0] || '';
      resolvedAt = new Date();
    }

    const status = hasPrice && price > 0 ? 'on_sale' : 'draft';

    try {
      const r = await pool.query(
        `INSERT INTO domain_products (domain, price, title, status, resolved_ip, resolved_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (domain) DO UPDATE
           SET price = CASE WHEN $7 THEN EXCLUDED.price ELSE domain_products.price END,
               title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE domain_products.title END,
               status = CASE
                          WHEN $7 AND domain_products.status IN ('draft','offline') THEN 'on_sale'
                          ELSE domain_products.status
                        END,
               resolved_ip = COALESCE(EXCLUDED.resolved_ip, domain_products.resolved_ip),
               resolved_at = COALESCE(EXCLUDED.resolved_at, domain_products.resolved_at),
               updated_at = now()
         RETURNING (xmax = 0) AS is_new`,
        [domain, price, title, status, resolvedIp, resolvedAt, hasPrice && price > 0]
      );
      if (r.rows[0] && r.rows[0].is_new) result.inserted += 1;
      else result.updated += 1;
    } catch (e) {
      result.skipped += 1;
      result.errors.push({ line, reason: e.message });
    }
  }
  return result;
}

/** 批量改价：设了价格就自动上架（draft/offline → on_sale） */
async function batchSetPrice({ ids = [], price, percent }) {
  if (!Array.isArray(ids) || !ids.length) throw new Error('请先勾选域名');
  const nums = ids.map((x) => Number(x)).filter((x) => Number.isFinite(x));
  if (!nums.length) throw new Error('域名 ID 不合法');

  if (price !== undefined && price !== null && price !== '') {
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) throw new Error('价格必须大于 0');
    let listed = 0;
    for (const id of nums) {
      await pool.query('UPDATE domain_products SET price = $1, updated_at = now() WHERE id = $2', [p, id]);
      const r = await pool.query(
        "UPDATE domain_products SET status = 'on_sale', updated_at = now() WHERE id = $1 AND status IN ('draft','offline') RETURNING id",
        [id]
      );
      if (r.rowCount > 0) listed += 1;
    }
    return { updated: nums.length, mode: 'fixed', price: p, listed };
  }

  if (percent !== undefined && percent !== null && percent !== '') {
    const pct = Number(percent);
    if (!Number.isFinite(pct) || pct <= -100) throw new Error('比例不合法');
    let listed = 0;
    for (const id of nums) {
      await pool.query(
        'UPDATE domain_products SET price = ROUND(price * (1 + $1::numeric / 100), 2), updated_at = now() WHERE id = $2',
        [pct, id]
      );
      const r = await pool.query(
        "UPDATE domain_products SET status = 'on_sale', updated_at = now() WHERE id = $1 AND price > 0 AND status IN ('draft','offline') RETURNING id",
        [id]
      );
      if (r.rowCount > 0) listed += 1;
    }
    return { updated: nums.length, mode: 'percent', percent: pct, listed };
  }

  throw new Error('请提供固定价格或调整比例');
}

/** 批量改价 */

/** 重新校验解析状态 */
async function refreshResolve(ids = []) {
  const r = await pool.query("SELECT value FROM app_settings WHERE key = 'server_ip'");
  const expectIp = r.rows[0] ? r.rows[0].value : '';
  if (!expectIp) throw new Error('未配置服务器 IP');

  const rows = ids.length
    ? await pool.query('SELECT id, domain FROM domain_products WHERE id = ANY($1::int[])', [ids.map(Number)])
    : await pool.query('SELECT id, domain FROM domain_products LIMIT 500');

  const out = { total: rows.rows.length, resolved: 0, unresolved: 0, details: [] };
  for (const row of rows.rows) {
    const chk = await resolveOne(row.domain, expectIp);
    if (chk.ok) {
      out.resolved += 1;
      await pool.query(
        "UPDATE domain_products SET resolved_ip = $1, resolved_at = now() WHERE id = $2",
        [expectIp, row.id]
      );
    } else {
      out.unresolved += 1;
      out.details.push({ domain: row.domain, ips: chk.ips, error: chk.error });
    }
  }
  return out;
}

/** 订单列表 */
async function listOrders(opts = {}) {
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(opts.pageSize) || 20));
  const offset = (page - 1) * pageSize;
  const params = [];
  const conds = [];

  if (opts.status && ORDER_STATUS.includes(opts.status)) {
    params.push(opts.status);
    conds.push(`status = $${params.length}`);
  }
  if (opts.buyerId) {
    params.push(Number(opts.buyerId));
    conds.push(`buyer_id = $${params.length}`);
  }
  if (opts.q) {
    params.push(`%${String(opts.q).trim()}%`);
    conds.push(`(domain ILIKE $${params.length} OR order_no ILIKE $${params.length} OR buyer_username ILIKE $${params.length})`);
  }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';

  const totalRes = await pool.query(`SELECT COUNT(*)::int AS total FROM domain_orders ${where}`, params);
  const listRes = await pool.query(
    `SELECT * FROM domain_orders ${where} ORDER BY created_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset]
  );
  return { items: listRes.rows, total: totalRes.rows[0].total, page, pageSize };
}

/**
 * 下单购买：
 *   1. 锁商品 → 校验状态
 *   2. 扣余额（USDT）→ 不够直接拒绝
 *   3. 建订单（paid）
 *   4. 建站点记录（creating）→ 异步 provision（Nginx + HTTPS）
 */
async function createOrder({ buyerId, buyerUsername, productId, contact, remark, payMethod = 'balance', embedUrl, siteMode, agentId }) {
  const client = await pool.connect();
  let order = null;
  let product = null;
  let payInfo = null;

  try {
    await client.query('BEGIN');

    const p = await client.query('SELECT * FROM domain_products WHERE id = $1 FOR UPDATE', [productId]);
    product = p.rows[0];
    if (!product) throw new Error('域名不存在');
    if (product.status !== 'on_sale') throw new Error('该域名已售出或已下架');

    let finalSlug = '';
    let finalUrl = String(embedUrl || '');
    if (agentId) {
      const ag = await client.query(
        "SELECT chat_slug FROM agents WHERE id = $1 AND team_id = $2 AND status = 'enabled'",
        [Number(agentId), buyerId]
      );
      if (!ag.rows[0]) throw new Error('所选客服不存在或已停用');
      finalSlug = ag.rows[0].chat_slug;
      finalUrl = `https://hzx168.cc/c/${finalSlug}`;
    }
    const mode = 'standalone';

    // 扣余额（USDT）
    if (payMethod === 'balance') {
      const price = Number(product.price);
      const cur = await client.query('SELECT balance_usdt FROM users WHERE id = $1 FOR UPDATE', [buyerId]);
      if (!cur.rows[0]) throw new Error('用户不存在');
      const bal = Number(cur.rows[0].balance_usdt);
      if (bal < price) {
        throw new Error(`余额不足：需要 ${price.toFixed(2)} USDT，当前 ${bal.toFixed(2)} USDT，请先充值`);
      }
      const after = Number((bal - price).toFixed(6));
      await client.query('UPDATE users SET balance_usdt = $1, updated_at = now() WHERE id = $2', [after, buyerId]);
      await client.query(
        `INSERT INTO balance_logs (user_id, kind, currency, amount, balance_after, ref_type, remark)
         VALUES ($1, 'purchase', 'USDT', $2, $3, 'domain_order', $4)`,
        [buyerId, -price, after, `购买 ${product.domain}`]
      );
      payInfo = { currency: 'USDT', amount: price, balanceAfter: after };
    }

    const orderNo = genOrderNo();
    const ins = await client.query(
      `INSERT INTO domain_orders
         (order_no, product_id, domain, price, buyer_id, buyer_username, contact, remark,
          status, pay_method, site_mode, embed_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'paid',$9,$10,$11)
       RETURNING *`,
      [
        orderNo, product.id, product.domain, product.price, buyerId,
        String(buyerUsername || '').slice(0, 120),
        String(contact || '').slice(0, 190),
        String(remark || '').slice(0, 2000),
        payMethod, mode, String(embedUrl || '').slice(0, 2000),
      ]
    );
    order = ins.rows[0];

    await client.query(
      "UPDATE domain_products SET status = 'sold', updated_at = now() WHERE id = $1",
      [product.id]
    );

    // 建站点记录
    const st = await client.query(
      `INSERT INTO user_sites (user_id, domain, product_id, order_id, mode, embed_url, chat_slug, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'creating') RETURNING *`,
      [buyerId, product.domain, product.id, order.id, mode, finalUrl, finalSlug]
    );
    await client.query('UPDATE domain_orders SET site_id = $1 WHERE id = $2', [st.rows[0].id, order.id]);

    await client.query('COMMIT');

    // 异步建站（不阻塞响应）
    const siteId = st.rows[0].id;
    setImmediate(() => {
      siteLib.provision(siteId).catch((e) => {
        console.error('[site] provision failed', siteId, e.message);
      });
    });

    return { order, product, site: st.rows[0], pay: payInfo };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** 改订单状态（超管） */
async function updateOrderStatus(id, status) {
  if (!ORDER_STATUS.includes(status)) throw new Error('状态不合法');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cur = await client.query('SELECT * FROM domain_orders WHERE id = $1 FOR UPDATE', [id]);
    const order = cur.rows[0];
    if (!order) throw new Error('订单不存在');

    const sets = ['status = $1'];
    const params = [status];

    if (status === 'paid') {
      sets.push('paid_at = now()');
    } else if (status === 'delivered') {
      sets.push('paid_at = COALESCE(paid_at, now())', 'delivered_at = now()');
    }
    params.push(id);
    const upd = await client.query(
      `UPDATE domain_orders SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`,
      params
    );

    // 同步商品状态
    if (order.product_id) {
      if (status === 'delivered') {
        await client.query("UPDATE domain_products SET status = 'sold', updated_at = now() WHERE id = $1", [order.product_id]);
      } else if (status === 'cancelled') {
        await client.query("UPDATE domain_products SET status = 'on_sale', updated_at = now() WHERE id = $1", [order.product_id]);
      }
    }

    await client.query('COMMIT');
    return upd.rows[0];
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** 商城概览（用户端顶部） */
async function shopOverview() {
  const r = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'on_sale')::int AS on_sale,
       COUNT(*) FILTER (WHERE status = 'sold')::int AS sold,
       COUNT(*)::int AS total,
       MIN(price) FILTER (WHERE status = 'on_sale') AS min_price,
       MAX(price) FILTER (WHERE status = 'on_sale') AS max_price
     FROM domain_products`
  );
  return r.rows[0];
}

/**
 * 批量下单：一次买多个域名，合并扣一次余额。
 * 任何一个域名不可买（已售/下架/不存在）→ 整单失败，不做部分成交。
 */
/** 团队的客服列表（购买时选择） */
async function listTeamAgents(teamId) {
  const r = await pool.query(
    `SELECT id, name, chat_slug, status
       FROM agents
      WHERE team_id = $1 AND status = 'enabled' AND chat_slug <> ''
      ORDER BY id`,
    [teamId]
  );
  return r.rows.map((x) => ({
    id: x.id,
    name: x.name || x.chat_slug,
    chatSlug: x.chat_slug,
    chatUrl: `https://hzx168.cc/c/${x.chat_slug}`,
  }));
}

async function createOrderBatch({ buyerId, buyerUsername, items = [], contact, remark, siteMode, agentId }) {
  if (!Array.isArray(items) || !items.length) throw new Error('请先选择域名');
  const ids = items.map((x) => Number(x && x.productId !== undefined ? x.productId : x)).filter((x) => Number.isFinite(x));
  if (!ids.length) throw new Error('域名不合法');
  if (ids.length > 50) throw new Error('一次最多购买 50 个');

  const uniq = [...new Set(ids)];
  const client = await pool.connect();
  const created = [];

  try {
    await client.query('BEGIN');

    // 锁商品
    const prodRes = await client.query(
      'SELECT * FROM domain_products WHERE id = ANY($1::int[]) FOR UPDATE',
      [uniq]
    );
    const products = prodRes.rows;
    if (products.length !== uniq.length) throw new Error('部分域名不存在，请刷新后重试');

    const bad = products.filter((p) => p.status !== 'on_sale');
    if (bad.length) {
      throw new Error('以下域名已售出或已下架：' + bad.map((p) => p.domain).join('、'));
    }

    const total = products.reduce((sum, p) => sum + Number(p.price), 0);

    let finalSlug = '';
    let finalUrl = '';
    if (agentId) {
      const ag = await client.query(
        "SELECT chat_slug FROM agents WHERE id = $1 AND team_id = $2 AND status = 'enabled'",
        [Number(agentId), buyerId]
      );
      if (!ag.rows[0]) throw new Error('所选客服不存在或已停用');
      finalSlug = ag.rows[0].chat_slug;
      finalUrl = `https://hzx168.cc/c/${finalSlug}`;
    }
    const mode = 'standalone';

    // 扣余额（一次）
    const cur = await client.query('SELECT balance_usdt FROM users WHERE id = $1 FOR UPDATE', [buyerId]);
    if (!cur.rows[0]) throw new Error('用户不存在');
    const bal = Number(cur.rows[0].balance_usdt);
    if (bal < total) {
      throw new Error(
        `余额不足：需要 ${total.toFixed(2)} USDT，当前 ${bal.toFixed(2)} USDT，还差 ${(total - bal).toFixed(2)}`
      );
    }
    const after = Number((bal - total).toFixed(6));
    await client.query('UPDATE users SET balance_usdt = $1, updated_at = now() WHERE id = $2', [after, buyerId]);
    await client.query(
      `INSERT INTO balance_logs (user_id, kind, currency, amount, balance_after, ref_type, remark)
       VALUES ($1, 'purchase', 'USDT', $2, $3, 'domain_order', $4)`,
      [buyerId, -total, after, `批量购买 ${products.length} 个域名`]
    );

    // 逐个建订单 + 站点
    for (const product of products) {
      const orderNo = genOrderNo() + String(created.length + 1);
      const ins = await client.query(
        `INSERT INTO domain_orders
           (order_no, product_id, domain, price, buyer_id, buyer_username, contact, remark,
            status, pay_method, site_mode, embed_url)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'paid','balance',$9,$10)
         RETURNING *`,
        [
          orderNo, product.id, product.domain, product.price, buyerId,
          String(buyerUsername || '').slice(0, 120),
          String(contact || '').slice(0, 190),
          String(remark || '').slice(0, 2000),
          mode, String(items.find((x) => Number(x.productId || x) === product.id && x.embedUrl)?.embedUrl || '').slice(0, 2000),
        ]
      );

      await client.query(
        "UPDATE domain_products SET status = 'sold', updated_at = now() WHERE id = $1",
        [product.id]
      );

      const st = await client.query(
        `INSERT INTO user_sites (user_id, domain, product_id, order_id, mode, embed_url, chat_slug, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'creating') RETURNING *`,
        [buyerId, product.domain, product.id, ins.rows[0].id, mode, finalUrl, finalSlug]
      );
      await client.query('UPDATE domain_orders SET site_id = $1 WHERE id = $2', [st.rows[0].id, ins.rows[0].id]);

      created.push({ order: ins.rows[0], site: st.rows[0] });
    }

    await client.query('COMMIT');

    // 异步建站
    for (const c of created) {
      const siteId = c.site.id;
      setImmediate(() => {
        siteLib.provision(siteId).catch((e) => {
          console.error('[site] provision failed', siteId, e.message);
        });
      });
    }

    return {
      count: created.length,
      total,
      balanceAfter: after,
      orders: created.map((c) => ({ orderNo: c.order.order_no, domain: c.order.domain, price: c.order.price, siteId: c.site.id })),
    };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

module.exports = {
  PRODUCT_STATUS,
  ORDER_STATUS,
  normalizeDomain,
  listProducts,
  getProduct,
  createProduct,
  updateProduct,
  deleteProduct,
  batchDelete,
  importProducts,
  batchSetPrice,
  refreshResolve,
  resolveOne,
  listOrders,
  createOrder,
  createOrderBatch,
  listTeamAgents,
  updateOrderStatus,
  shopOverview,
};
