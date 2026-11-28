require('dotenv').config();
const bcrypt = require('bcryptjs');
const { pool } = require('./pool');

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id            SERIAL PRIMARY KEY,
      username      VARCHAR(50) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role          VARCHAR(20) NOT NULL DEFAULT 'user' CHECK (role IN ('super_admin', 'user')),
      status        VARCHAR(20) NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled')),
      remark        TEXT NOT NULL DEFAULT '',
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS invite_codes (
      id          SERIAL PRIMARY KEY,
      code        VARCHAR(32) NOT NULL UNIQUE,
      created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
      max_uses    INTEGER NOT NULL DEFAULT 1 CHECK (max_uses >= 1),
      used_count  INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
      status      VARCHAR(20) NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled')),
      remark      TEXT NOT NULL DEFAULT '',
      expires_at  TIMESTAMPTZ,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_users_created_at ON users (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_invite_codes_created_at ON invite_codes (created_at DESC);
  `);

  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD;
  if (!password) {
    throw new Error('ADMIN_PASSWORD is required');
  }

  const existing = await pool.query('SELECT id FROM users WHERE username = $1', [username]);
  if (existing.rowCount === 0) {
    const hash = await bcrypt.hash(password, 12);
    await pool.query(
      `INSERT INTO users (username, password_hash, role, status)
       VALUES ($1, $2, 'super_admin', 'enabled')`,
      [username, hash]
    );
    console.log('super admin created:', username);
  } else {
    console.log('super admin already exists:', username);
  }

  await pool.end();
}

init().catch((err) => {
  console.error(err);
  process.exit(1);
});
