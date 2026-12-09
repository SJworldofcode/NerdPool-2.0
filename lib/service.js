const { query, getPool } = require("./db");
const { VALID_ROLES, normalizeDateStr, computeDaySummaryPure } = require("./engine");

// Replaces the Apps Script functions in Code.js (getInitialState, fetchDayContext,
// commitDayRoles, fetchPoolHistory). All dates are plain "YYYY-MM-DD" strings.

const TZ = process.env.NERDPOOL_TZ || "America/Los_Angeles";

function todayStr() {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Signed-in email -> active member and the active carpools they belong to.
async function resolveUser(email) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const m = await query(
    `SELECT id, display_name, member_key FROM members
     WHERE lower(email) = $1 AND active LIMIT 1`,
    [cleanEmail]
  );
  if (!m.rows.length) {
    return {
      authorized: false,
      email: cleanEmail,
      message: `Your Google account (${cleanEmail}) is not listed as an active member of NerdPool.`
    };
  }
  const row = m.rows[0];
  const pools = await query(
    `SELECT c.id, c.name FROM carpools c
     JOIN carpool_memberships cm ON cm.carpool_id = c.id
     WHERE cm.member_id = $1 AND cm.active AND c.active
     ORDER BY c.name`,
    [row.id]
  );
  return {
    authorized: true,
    email: cleanEmail,
    member: { id: row.id, name: row.display_name || cleanEmail, key: row.member_key || "" },
    pools: pools.rows
  };
}

function requirePool(user, poolId) {
  const id = String(poolId || "").trim();
  const pool = user.pools.find(p => p.id === id);
  if (!pool) throw new HttpError(403, "You do not have access to this carpool.", "no_pool_access");
  return pool;
}

async function getPoolMembers(poolId) {
  const r = await query(
    `SELECT cm.member_id AS id,
            COALESCE(NULLIF(cm.display_name, ''), m.display_name) AS name,
            COALESCE(NULLIF(cm.member_key, ''), m.member_key, '') AS key
     FROM carpool_memberships cm
     JOIN members m ON m.id = cm.member_id
     WHERE cm.carpool_id = $1 AND cm.active`,
    [poolId]
  );
  return r.rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

async function getPoolEntries(poolId) {
  const r = await query(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, member_id, role
     FROM np_data WHERE carpool_id = $1`,
    [poolId]
  );
  return r.rows
    .map(row => ({ day: row.day, memberId: String(row.member_id).trim(), role: String(row.role).trim().toUpperCase() }))
    .filter(e => VALID_ROLES[e.role]);
}

async function buildDayContext(user, poolId, targetDate) {
  const pool = requirePool(user, poolId);
  const today = todayStr();
  const selected = normalizeDateStr(targetDate) || today;
  const members = await getPoolMembers(pool.id);
  const entries = await getPoolEntries(pool.id);
  const summary = computeDaySummaryPure(members, entries, selected, today);
  return {
    poolId: pool.id,
    poolName: pool.name,
    selectedDate: selected,
    today,
    members,
    roles: summary.roles,
    credits: summary.credits,
    suggestion: summary.suggestion,
    canEdit: true
  };
}

async function fetchHistory(user, poolId) {
  const pool = requirePool(user, poolId);
  const members = await getPoolMembers(pool.id);
  const entries = await getPoolEntries(pool.id);
  const byDay = {};
  entries.forEach(e => {
    if (!byDay[e.day]) byDay[e.day] = {};
    byDay[e.day][e.memberId] = e.role;
  });
  const days = Object.keys(byDay)
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)) // newest first
    .map(d => ({ day: d, roles: byDay[d] }));
  return { poolId: pool.id, poolName: pool.name, today: todayStr(), members, days };
}

// Writes the roles submitted for one day in a single transaction. Members not in the
// payload keep their existing row, matching the Apps Script behaviour.
async function commitRoles(user, poolId, dateStr, payload) {
  const pool = requirePool(user, poolId);
  const date = normalizeDateStr(dateStr);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "Invalid date format. Expected YYYY-MM-DD.", "bad_date");

  const members = await getPoolMembers(pool.id);
  const validIds = new Set(members.map(m => m.id));

  const clean = {};
  let drivers = 0;
  Object.keys(payload || {}).forEach(rawId => {
    const id = String(rawId).trim();
    if (!validIds.has(id)) return;
    const role = String(payload[rawId] || "").trim().toUpperCase();
    if (!VALID_ROLES[role]) throw new HttpError(400, `Invalid role value: ${role}`, "bad_role");
    if (role === "D") drivers++;
    clean[id] = role;
  });
  if (drivers > 1) throw new HttpError(400, "Only one Driver (D) can be recorded per day.", "two_drivers");

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    for (const [memberId, role] of Object.entries(clean)) {
      await client.query(
        `INSERT INTO np_data (day, carpool_id, member_id, role, update_user, update_ts)
         VALUES ($1, $2, $3, $4, $5, localtimestamp)
         ON CONFLICT (carpool_id, day, member_id) DO UPDATE
           SET role = EXCLUDED.role, update_user = EXCLUDED.update_user, update_ts = EXCLUDED.update_ts
           WHERE np_data.role IS DISTINCT FROM EXCLUDED.role`,
        [date, pool.id, memberId, role, user.member.name || user.email]
      );
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  return buildDayContext(user, pool.id, date);
}

module.exports = {
  HttpError,
  todayStr,
  resolveUser,
  requirePool,
  buildDayContext,
  fetchHistory,
  commitRoles
};
