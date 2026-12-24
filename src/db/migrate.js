const crypto = require('crypto');
const { pool } = require('./pool');

function slug() {
  return crypto.randomBytes(9).toString('base64url');
}

async function migrate() {
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS seat_quota INTEGER NOT NULL DEFAULT -1;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS cs_nickname VARCHAR(32) NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS cs_avatar TEXT NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS chat_slug VARCHAR(32);

    CREATE TABLE IF NOT EXISTS agents (
      id            SERIAL PRIMARY KEY,
      team_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      username      VARCHAR(50) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name          VARCHAR(32) NOT NULL,
      cs_nickname   VARCHAR(32) NOT NULL DEFAULT '',
      cs_avatar     TEXT NOT NULL DEFAULT '',
      chat_slug     VARCHAR(32) NOT NULL UNIQUE,
      status        VARCHAR(20) NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled')),
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS visitors (
      id         SERIAL PRIMARY KEY,
      public_id  VARCHAR(32) NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS visitor_remarks (
      id              SERIAL PRIMARY KEY,
      visitor_id      INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
      team_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      remark          TEXT NOT NULL DEFAULT '',
      updated_by_type VARCHAR(16) NOT NULL,
      updated_by_id   INTEGER NOT NULL,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (visitor_id, team_id)
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id             SERIAL PRIMARY KEY,
      owner_type     VARCHAR(16) NOT NULL CHECK (owner_type IN ('team', 'agent')),
      owner_id       INTEGER NOT NULL,
      team_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      visitor_id     INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
      last_message_at TIMESTAMPTZ,
      staff_read_at  TIMESTAMPTZ,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (owner_type, owner_id, visitor_id)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id              SERIAL PRIMARY KEY,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender_type     VARCHAR(16) NOT NULL CHECK (sender_type IN ('visitor', 'team', 'agent')),
      sender_id       INTEGER NOT NULL,
      msg_type        VARCHAR(16) NOT NULL CHECK (msg_type IN ('text', 'image', 'video', 'emoji')),
      content         TEXT NOT NULL DEFAULT '',
      recalled        BOOLEAN NOT NULL DEFAULT FALSE,
      recalled_at     TIMESTAMPTZ,
      visitor_read_at TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_agents_team ON agents (team_id);
    CREATE INDEX IF NOT EXISTS idx_conversations_team ON conversations (team_id, last_message_at DESC);
    CREATE INDEX IF NOT EXISTS idx_conversations_owner ON conversations (owner_type, owner_id, last_message_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages (conversation_id, id);

    ALTER TABLE visitors ADD COLUMN IF NOT EXISTS ip VARCHAR(64) NOT NULL DEFAULT '';
    ALTER TABLE visitors ADD COLUMN IF NOT EXISTS province VARCHAR(32) NOT NULL DEFAULT '';
    ALTER TABLE visitors ADD COLUMN IF NOT EXISTS city VARCHAR(32) NOT NULL DEFAULT '';
    ALTER TABLE visitors ADD COLUMN IF NOT EXISTS user_agent VARCHAR(512) NOT NULL DEFAULT '';
    ALTER TABLE visitors ADD COLUMN IF NOT EXISTS device_model VARCHAR(64) NOT NULL DEFAULT '';
    ALTER TABLE visitors ALTER COLUMN device_model TYPE VARCHAR(80);
    ALTER TABLE visitors ADD COLUMN IF NOT EXISTS device_type VARCHAR(16) NOT NULL DEFAULT '';
    ALTER TABLE visitors ADD COLUMN IF NOT EXISTS device_os VARCHAR(64) NOT NULL DEFAULT '';
    ALTER TABLE visitors ADD COLUMN IF NOT EXISTS device_browser VARCHAR(64) NOT NULL DEFAULT '';

    ALTER TABLE agents ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS last_login_ip VARCHAR(64) NOT NULL DEFAULT '';
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS last_login_province VARCHAR(32) NOT NULL DEFAULT '';
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS last_login_city VARCHAR(32) NOT NULL DEFAULT '';

    ALTER TABLE users ADD COLUMN IF NOT EXISTS splash_enabled BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS splash_avatar TEXT NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS splash_watermark VARCHAR(32) NOT NULL DEFAULT '';
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS splash_enabled BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS splash_avatar TEXT NOT NULL DEFAULT '';
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS splash_watermark VARCHAR(32) NOT NULL DEFAULT '';

    ALTER TABLE users ADD COLUMN IF NOT EXISTS service_start VARCHAR(5) NOT NULL DEFAULT '09:00';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS service_end VARCHAR(5) NOT NULL DEFAULT '21:00';
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS service_start VARCHAR(5) NOT NULL DEFAULT '09:00';
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS service_end VARCHAR(5) NOT NULL DEFAULT '21:00';

    ALTER TABLE users ADD COLUMN IF NOT EXISTS welcome_text VARCHAR(1000) NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS welcome_image TEXT NOT NULL DEFAULT '';
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS welcome_text VARCHAR(1000) NOT NULL DEFAULT '';
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS welcome_image TEXT NOT NULL DEFAULT '';

    CREATE TABLE IF NOT EXISTS ip_blacklist (
      id              SERIAL PRIMARY KEY,
      team_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ip              VARCHAR(64) NOT NULL,
      reason          TEXT NOT NULL DEFAULT '',
      created_by_type VARCHAR(16) NOT NULL,
      created_by_id   INTEGER NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (team_id, ip)
    );
    CREATE INDEX IF NOT EXISTS idx_ip_blacklist_team ON ip_blacklist (team_id);
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_users_chat_slug ON users (chat_slug) WHERE chat_slug IS NOT NULL
  `);

  await pool.query(`
    UPDATE users
       SET chat_slug = username
     WHERE role = 'user' AND (chat_slug IS NULL OR chat_slug = '' OR chat_slug <> username)
  `);
  await pool.query(`
    UPDATE agents
       SET chat_slug = username
     WHERE chat_slug IS NULL OR chat_slug = '' OR chat_slug <> username
  `);

  const { rows: oldVisitors } = await pool.query(
    `SELECT id, public_id FROM visitors WHERE public_id !~ '^[0-9A-Z]{5}$'`
  );
  const { genVisitorPublicId } = require('../lib/cs');
  for (const row of oldVisitors) {
    for (let i = 0; i < 8; i += 1) {
      try {
        await pool.query('UPDATE visitors SET public_id = $1 WHERE id = $2', [genVisitorPublicId(), row.id]);
        break;
      } catch (err) {
        if (err.code !== '23505' || i === 7) throw err;
      }
    }
  }

  const { lookupGeo } = require('../lib/geo');
  const { rows: needGeo } = await pool.query(`
    SELECT 'visitor' AS kind, id, ip
      FROM visitors
     WHERE ip <> '' AND (province = '' OR city = '')
     UNION ALL
    SELECT 'agent', id, last_login_ip
      FROM agents
     WHERE last_login_ip <> '' AND (last_login_province = '' OR last_login_city = '')
  `);
  for (const row of needGeo) {
    const geo = await lookupGeo(row.ip);
    if (!geo.province && !geo.city) continue;
    if (row.kind === 'visitor') {
      await pool.query(
        `UPDATE visitors
            SET province = CASE WHEN $1 = '' THEN province ELSE $1 END,
                city = CASE WHEN $2 = '' THEN city ELSE $2 END
          WHERE id = $3`,
        [geo.province, geo.city, row.id]
      );
    } else {
      await pool.query(
        `UPDATE agents
            SET last_login_province = CASE WHEN $1 = '' THEN last_login_province ELSE $1 END,
                last_login_city = CASE WHEN $2 = '' THEN last_login_city ELSE $2 END
          WHERE id = $3`,
        [geo.province, geo.city, row.id]
      );
    }
  }

  const constraints = await pool.query(`
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
     WHERE rel.relname = 'messages'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ILIKE '%msg_type%'
  `);
  for (const row of constraints.rows) {
    await pool.query(`ALTER TABLE messages DROP CONSTRAINT ${row.conname}`);
  }
  await pool.query(`
    ALTER TABLE messages
      ADD CONSTRAINT messages_msg_type_check
      CHECK (msg_type IN ('text', 'image', 'video', 'emoji', 'file', 'image_text'))
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS team_domains (
      id         SERIAL PRIMARY KEY,
      team_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      domain     VARCHAR(255) NOT NULL UNIQUE,
      agent_id   INTEGER REFERENCES agents(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_team_domains_agent
      ON team_domains (agent_id)
      WHERE agent_id IS NOT NULL
  `);
  await pool.query(`
    INSERT INTO team_domains (team_id, domain)
    SELECT u.id, d.domain
      FROM users u
      CROSS JOIN (VALUES
        ('ywbpkj.top'),
        ('xiaoshumeng.top'),
        ('lkmrm.top'),
        ('xingyiyun.top')
      ) AS d(domain)
     WHERE u.username = 'ck56788' AND u.role = 'user'
    ON CONFLICT (domain) DO NOTHING
  `);

  await pool.query(`ALTER TABLE visitor_remarks ADD COLUMN IF NOT EXISTS reserved_name VARCHAR(32) NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE visitor_remarks ADD COLUMN IF NOT EXISTS reserved_phone VARCHAR(20) NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE visitor_remarks ADD COLUMN IF NOT EXISTS reserved_at TIMESTAMPTZ`);

  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS welcome_avatar TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE agents ADD COLUMN IF NOT EXISTS welcome_avatar TEXT NOT NULL DEFAULT ''`);

  await pool.query(`ALTER TABLE conversations ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS conversation_hides (
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      actor_type      VARCHAR(16) NOT NULL CHECK (actor_type IN ('team', 'agent')),
      actor_id        INTEGER NOT NULL,
      hidden_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (conversation_id, actor_type, actor_id)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS deploy_platforms (
      id         SERIAL PRIMARY KEY,
      code       VARCHAR(32) NOT NULL UNIQUE,
      name       VARCHAR(32) NOT NULL,
      status     VARCHAR(20) NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled')),
      app_id     TEXT NOT NULL DEFAULT '',
      app_secret TEXT NOT NULL DEFAULT '',
      extra      JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // 历史按团队授权。部署接口已默认对所有团队开放，表保留但不参与校验。
  await pool.query(`
    CREATE TABLE IF NOT EXISTS team_platform_grants (
      id         SERIAL PRIMARY KEY,
      team_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      platform   VARCHAR(32) NOT NULL REFERENCES deploy_platforms(code),
      granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (team_id, platform)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS hosted_accounts (
      id              SERIAL PRIMARY KEY,
      team_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      platform        VARCHAR(32) NOT NULL REFERENCES deploy_platforms(code),
      display_name    VARCHAR(64) NOT NULL DEFAULT '',
      account_id      VARCHAR(128) NOT NULL DEFAULT '',
      account_name    VARCHAR(128) NOT NULL DEFAULT '',
      status          VARCHAR(20) NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled', 'expired')),
      credentials     TEXT NOT NULL DEFAULT '',
      created_by_type VARCHAR(16) NOT NULL,
      created_by_id   INTEGER NOT NULL,
      last_bound_at   TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_hosted_accounts_team ON hosted_accounts (team_id, platform)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS hosted_account_sessions (
      id              SERIAL PRIMARY KEY,
      team_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      platform        VARCHAR(32) NOT NULL REFERENCES deploy_platforms(code),
      ticket          VARCHAR(64) NOT NULL UNIQUE,
      status          VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scanned', 'confirmed', 'expired', 'cancelled')),
      account_id      INTEGER REFERENCES hosted_accounts(id) ON DELETE SET NULL,
      display_name    VARCHAR(64) NOT NULL DEFAULT '',
      account_name    VARCHAR(128) NOT NULL DEFAULT '',
      created_by_type VARCHAR(16) NOT NULL DEFAULT 'team',
      created_by_id   INTEGER NOT NULL DEFAULT 0,
      expires_at      TIMESTAMPTZ NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_hosted_account_sessions_team ON hosted_account_sessions (team_id, created_at DESC)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS deploy_links (
      id                SERIAL PRIMARY KEY,
      team_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      hosted_account_id INTEGER NOT NULL REFERENCES hosted_accounts(id) ON DELETE CASCADE,
      platform          VARCHAR(32) NOT NULL REFERENCES deploy_platforms(code),
      title             VARCHAR(64) NOT NULL DEFAULT '',
      owner_type        VARCHAR(16) NOT NULL CHECK (owner_type IN ('team', 'agent')),
      owner_id          INTEGER NOT NULL,
      chat_slug         VARCHAR(32) NOT NULL,
      chat_url          TEXT NOT NULL,
      public_id         VARCHAR(32) NOT NULL UNIQUE,
      embed_url         TEXT NOT NULL DEFAULT '',
      status            VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'disabled')),
      created_by_type   VARCHAR(16) NOT NULL,
      created_by_id     INTEGER NOT NULL,
      published_at      TIMESTAMPTZ,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_deploy_links_team ON deploy_links (team_id, created_at DESC)`);

  // ---- 入口部署（portal）----
  // 历史按团队授权。入口部署已默认对所有一级团队开放，表保留但不参与校验。
  await pool.query(`
    CREATE TABLE IF NOT EXISTS team_portal_grants (
      team_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      enabled    BOOLEAN NOT NULL DEFAULT FALSE,
      granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS portal_entries (
      id          SERIAL PRIMARY KEY,
      team_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title       VARCHAR(64) NOT NULL DEFAULT '',
      slug        VARCHAR(32) NOT NULL UNIQUE,
      target_slug VARCHAR(32) NOT NULL,
      status      VARCHAR(16) NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled')),
      note        VARCHAR(200) NOT NULL DEFAULT '',
      jump_url    TEXT NOT NULL DEFAULT '',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_portal_entries_team ON portal_entries (team_id, created_at DESC)`);
  // 入口自定义跳转链接（填了就 302 过去，不填走客服页）
  await pool.query(`ALTER TABLE portal_entries ADD COLUMN IF NOT EXISTS jump_url TEXT NOT NULL DEFAULT ''`);
  // ---- 我的站点 + 微信根域名拦截废弃 ----
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_sites (
      id            SERIAL PRIMARY KEY,
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      domain        VARCHAR(255) NOT NULL,
      product_id    INTEGER,
      order_id      INTEGER,
      mode          VARCHAR(32) NOT NULL DEFAULT 'standalone',
      embed_url     TEXT NOT NULL DEFAULT '',
      chat_slug     VARCHAR(32) NOT NULL DEFAULT '',
      site_dir      TEXT NOT NULL DEFAULT '',
      nginx_conf    TEXT NOT NULL DEFAULT '',
      ssl_status    VARCHAR(20) NOT NULL DEFAULT 'none',
      status        VARCHAR(32) NOT NULL DEFAULT 'pending',
      error         TEXT NOT NULL DEFAULT '',
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_user_sites_domain ON user_sites (domain)
  `);
  await pool.query(`
    ALTER TABLE user_sites ADD COLUMN IF NOT EXISTS wechat_checked_at TIMESTAMPTZ
  `);
  await pool.query(`
    ALTER TABLE user_sites ADD COLUMN IF NOT EXISTS wechat_check_detail TEXT NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE user_sites ADD COLUMN IF NOT EXISTS wechat_check_state VARCHAR(20) NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE user_sites ADD COLUMN IF NOT EXISTS wechat_check_copy TEXT NOT NULL DEFAULT ''
  `);
  // status 使用 VARCHAR，新增取值 wechat_blocked（已拦截已废弃站点），无需改 CHECK
  // 会话首次进入链接（只写一次，旧会话为空）
  await pool.query(`
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS entry_url TEXT NOT NULL DEFAULT ''
  `);
  // 话务页：每个客服一个随机码登录地址 /hw/<operator_code>，与 /login 分开
  await pool.query(`
    ALTER TABLE agents ADD COLUMN IF NOT EXISTS operator_code VARCHAR(32)
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_agents_operator_code ON agents (operator_code)
  `);
  const missing = await pool.query(`SELECT id FROM agents WHERE operator_code IS NULL OR operator_code = ''`);
  for (const row of missing.rows) {
    for (let i = 0; i < 5; i += 1) {
      try {
        await pool.query(`UPDATE agents SET operator_code = $1 WHERE id = $2`, [slug(), row.id]);
        break;
      } catch (err) {
        if (err.code !== '23505' || i === 4) throw err;
      }
    }
  }

  // 域名池：Cloudflare 导入的访客入口。Token 加密后放 system_settings，不回传明文。
  await pool.query(`
    CREATE TABLE IF NOT EXISTS system_settings (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS domain_pool (
      id                SERIAL PRIMARY KEY,
      apex              VARCHAR(255) NOT NULL UNIQUE,
      zone_id           VARCHAR(64) NOT NULL DEFAULT '',
      probe_label       VARCHAR(8) NOT NULL DEFAULT '',
      middle_label      VARCHAR(8) NOT NULL DEFAULT '',
      check_host        VARCHAR(255) NOT NULL DEFAULT '',
      status            VARCHAR(20) NOT NULL DEFAULT 'pending',
      usable            BOOLEAN NOT NULL DEFAULT FALSE,
      wechat_state      VARCHAR(20) NOT NULL DEFAULT '',
      wechat_status     VARCHAR(20) NOT NULL DEFAULT '',
      wechat_detail     TEXT NOT NULL DEFAULT '',
      wechat_copy       TEXT NOT NULL DEFAULT '',
      wechat_checked_at TIMESTAMPTZ,
      attempt_count     INTEGER NOT NULL DEFAULT 0,
      dns_status        VARCHAR(20) NOT NULL DEFAULT '',
      dns_detail        TEXT NOT NULL DEFAULT '',
      dns_target_ip     VARCHAR(64) NOT NULL DEFAULT '',
      dns_record_id     VARCHAR(64) NOT NULL DEFAULT '',
      dns_created       BOOLEAN NOT NULL DEFAULT FALSE,
      dns_prev          JSONB,
      reject_reason     TEXT NOT NULL DEFAULT '',
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_domain_pool_check_host
      ON domain_pool (check_host) WHERE check_host <> ''
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS domain_pool_bindings (
      id         SERIAL PRIMARY KEY,
      pool_id    INTEGER NOT NULL UNIQUE REFERENCES domain_pool(id) ON DELETE CASCADE,
      team_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id   INTEGER REFERENCES agents(id) ON DELETE CASCADE,
      host       VARCHAR(255) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_pool_binding_agent
      ON domain_pool_bindings (agent_id) WHERE agent_id IS NOT NULL
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_pool_binding_team_self
      ON domain_pool_bindings (team_id) WHERE agent_id IS NULL
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS domain_pool_opt_outs (
      id         SERIAL PRIMARY KEY,
      team_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id   INTEGER REFERENCES agents(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_pool_opt_team
      ON domain_pool_opt_outs (team_id) WHERE agent_id IS NULL
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_pool_opt_agent
      ON domain_pool_opt_outs (agent_id) WHERE agent_id IS NOT NULL
  `);
  await pool.query(`
    ALTER TABLE domain_pool ADD COLUMN IF NOT EXISTS admitted_level VARCHAR(16) NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE domain_pool ADD COLUMN IF NOT EXISTS cert_middle VARCHAR(8) NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE domain_pool ADD COLUMN IF NOT EXISTS https_status VARCHAR(20) NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE domain_pool ADD COLUMN IF NOT EXISTS https_ready BOOLEAN NOT NULL DEFAULT FALSE
  `);
  await pool.query(`
    ALTER TABLE domain_pool ADD COLUMN IF NOT EXISTS https_error TEXT NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE domain_pool ADD COLUMN IF NOT EXISTS https_not_after TIMESTAMPTZ
  `);
  await pool.query(`
    ALTER TABLE domain_pool ADD COLUMN IF NOT EXISTS https_checked_at TIMESTAMPTZ
  `);
  await pool.query(`
    ALTER TABLE domain_pool ADD COLUMN IF NOT EXISTS cert_pem TEXT NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE domain_pool ADD COLUMN IF NOT EXISTS key_pem TEXT NOT NULL DEFAULT ''
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS domain_pool_sites (
      id                SERIAL PRIMARY KEY,
      pool_id           INTEGER NOT NULL REFERENCES domain_pool(id) ON DELETE CASCADE,
      team_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id          INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      host              VARCHAR(255) NOT NULL,
      probe_label       VARCHAR(8) NOT NULL DEFAULT '',
      middle_label      VARCHAR(8) NOT NULL DEFAULT '',
      wechat_state      VARCHAR(20) NOT NULL DEFAULT '',
      wechat_status     VARCHAR(20) NOT NULL DEFAULT '',
      wechat_detail     TEXT NOT NULL DEFAULT '',
      wechat_checked_at TIMESTAMPTZ,
      status            VARCHAR(20) NOT NULL DEFAULT 'active',
      dns_record_id     VARCHAR(64) NOT NULL DEFAULT '',
      dns_created       BOOLEAN NOT NULL DEFAULT FALSE,
      dns_prev          JSONB,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    ALTER TABLE domain_pool_sites ADD COLUMN IF NOT EXISTS https_ok BOOLEAN NOT NULL DEFAULT FALSE
  `);
  await pool.query(`
    ALTER TABLE domain_pool_sites ADD COLUMN IF NOT EXISTS site_role VARCHAR(20) NOT NULL DEFAULT ''
  `);
  await pool.query(`DROP INDEX IF EXISTS uniq_domain_pool_sites_host`);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_domain_pool_sites_host_agent
      ON domain_pool_sites (host, agent_id)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_domain_pool_sites_agent
      ON domain_pool_sites (agent_id)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_domain_pool_sites_pool
      ON domain_pool_sites (pool_id)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS jump_deploy_hosts (
      id SERIAL PRIMARY KEY,
      base_url TEXT NOT NULL UNIQUE,
      host VARCHAR(255) NOT NULL DEFAULT '',
      remark VARCHAR(200) NOT NULL DEFAULT '',
      status VARCHAR(20) NOT NULL DEFAULT 'enabled',
      wechat_state VARCHAR(20) NOT NULL DEFAULT 'unknown',
      wechat_status VARCHAR(20) NOT NULL DEFAULT '',
      wechat_detail TEXT NOT NULL DEFAULT '',
      wechat_checked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);


  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_code VARCHAR(32) NOT NULL DEFAULT 'pro'
  `);
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_expires_at TIMESTAMPTZ
  `);
  await pool.query(`
    ALTER TABLE usdt_orders ADD COLUMN IF NOT EXISTS order_type VARCHAR(32) NOT NULL DEFAULT 'recharge'
  `);
  await pool.query(`
    ALTER TABLE usdt_orders ADD COLUMN IF NOT EXISTS plan_code VARCHAR(32) NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE usdt_orders ADD COLUMN IF NOT EXISTS plan_months INTEGER NOT NULL DEFAULT 0
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS telegram_bindings (
      id SERIAL PRIMARY KEY,
      tg_user_id BIGINT NOT NULL UNIQUE,
      tg_username VARCHAR(100) NOT NULL DEFAULT '',
      tg_first_name VARCHAR(100) NOT NULL DEFAULT '',
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      bound_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS telegram_states (
      tg_user_id BIGINT PRIMARY KEY,
      state VARCHAR(50) NOT NULL DEFAULT '',
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

module.exports = { migrate, slug };
