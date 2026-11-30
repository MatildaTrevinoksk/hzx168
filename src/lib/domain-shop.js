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

const PRODUCT_STATUS = ['on_sale', 'reserved', 'sold', 'offline'];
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

/** 批量导入：lines = "domain,price,title" 每行一个 */
async function importProducts(text) {
  const lines = String(text || '').split('\n').map((x) => x.trim()).filter(Boolean);
  const result = { inserted: 0, skipped: 0, errors: [] };
  for (const line of lines) {
    const [domainRaw, priceRaw, ...rest] = line.split(/[,\t]/);
    const domain = normalizeDomain(domainRaw);
    const price = Number(priceRaw);
    if (!domain || !Number.isFinite(price)) {
      result.skipped += 1;
      result.errors.push({ line, reason: '域名或价格不合法' });
      continue;
    }
    try {
      await pool.query(
        `INSERT INTO domain_products (domain, price, title, status)
         VALUES ($1, $2, $3, 'on_sale')
         ON CONFLICT (domain) DO UPDATE SET price = EXCLUDED.price, updated_at = now()`,
        [domain, price, String(rest.join(' ') || '').slice(0, 190)]
      );
      result.inserted += 1;
    } catch (e) {
      result.skipped += 1;
      result.errors.push({ line, reason: e.message });
    }
  }
  return result;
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

/** 下单（事务：锁商品 → 建订单 → 标记 reserved） */
async function createOrder({ buyerId, buyerUsername, productId, contact, remark }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const p = await client.query('SELECT * FROM domain_products WHERE id = $1 FOR UPDATE', [productId]);
    const product = p.rows[0];
    if (!product) throw new Error('域名不存在');
    if (product.status !== 'on_sale') throw new Error('该域名已售出或已下架');

    const orderNo = genOrderNo();
    const ins = await client.query(
      `INSERT INTO domain_orders (order_no, product_id, domain, price, buyer_id, buyer_username, contact, remark, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending') RETURNING *`,
      [
        orderNo,
        product.id,
        product.domain,
        product.price,
        buyerId,
        String(buyerUsername || '').slice(0, 120),
        String(contact || '').slice(0, 190),
        String(remark || '').slice(0, 2000),
      ]
    );
    await client.query("UPDATE domain_products SET status = 'reserved', updated_at = now() WHERE id = $1", [product.id]);
    await client.query('COMMIT');
    return { order: ins.rows[0], product };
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

module.exports = {
  PRODUCT_STATUS,
  ORDER_STATUS,
  normalizeDomain,
  listProducts,
  getProduct,
  createProduct,
  updateProduct,
  deleteProduct,
  importProducts,
  listOrders,
  createOrder,
  updateOrderStatus,
  shopOverview,
};
