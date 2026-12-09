const { Pool } = require("pg");

// One pooled connection per serverless instance. Vercel Postgres / Neon set POSTGRES_URL.
let pool = null;

function getPool() {
  if (!pool) {
    const url = process.env.POSTGRES_URL || process.env.DATABASE_URL;
    if (!url) throw new Error("POSTGRES_URL is not set.");
    pool = new Pool({ connectionString: url, max: 1 });
  }
  return pool;
}

function query(text, params) {
  return getPool().query(text, params);
}

module.exports = { getPool, query };
