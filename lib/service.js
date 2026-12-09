const crypto = require("crypto");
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
    `SELECT c.id, c.name, c.active AS "carpoolActive", cm.is_admin AS "isAdmin" FROM carpools c
     JOIN carpool_memberships cm ON cm.carpool_id = c.id
     WHERE cm.member_id = $1 AND cm.active AND (c.active OR cm.is_admin)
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

// Admin rights are per carpool (carpool_memberships.is_admin). Checked on every admin call.
function requireAdmin(user, poolId) {
  const pool = requirePool(user, poolId);
  if (!pool.isAdmin) throw new HttpError(403, "Admin access is needed for this carpool.", "not_admin");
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

/* ---------- admin ---------- */

// Every membership in the carpool, including removed ones, for the admin screen.
async function fetchAdminOverview(user, poolId) {
  const pool = requireAdmin(user, poolId);
  const r = await query(
    `SELECT m.id, m.email,
            COALESCE(NULLIF(cm.display_name, ''), m.display_name) AS name,
            COALESCE(cm.member_key, '') AS key,
            cm.active, cm.is_admin
     FROM carpool_memberships cm
     JOIN members m ON m.id = cm.member_id
     WHERE cm.carpool_id = $1
     ORDER BY cm.active DESC, lower(COALESCE(NULLIF(cm.display_name, ''), m.display_name))`,
    [pool.id]
  );
  // Carpools this person administers, including inactive ones, so they can be switched back on.
  const cps = await query(
    `SELECT c.id, c.name, c.active FROM carpools c
     JOIN carpool_memberships cm ON cm.carpool_id = c.id
     WHERE cm.member_id = $1 AND cm.active AND cm.is_admin
     ORDER BY c.name`,
    [user.member.id]
  );
  return {
    poolId: pool.id,
    poolName: pool.name,
    poolActive: pool.carpoolActive !== false,
    myId: user.member.id,
    carpools: cps.rows.map(c => ({ id: String(c.id), name: c.name, active: c.active })),
    members: r.rows.map(row => ({
      id: String(row.id),
      email: row.email,
      name: row.name || "",
      key: row.key,
      active: row.active,
      isAdmin: row.is_admin
    }))
  };
}

// Sets admin and/or active flags for one member in this carpool. Admins cannot change their own flags.
async function setMemberFlags(user, poolId, memberId, changes) {
  const pool = requireAdmin(user, poolId);
  const id = String(memberId || "").trim();
  if (id === user.member.id) throw new HttpError(400, "You cannot change your own admin or active status.", "self_change");
  const sets = [];
  const vals = [pool.id, id];
  if (typeof changes.isAdmin === "boolean") { vals.push(changes.isAdmin); sets.push(`is_admin = $${vals.length}`); }
  if (typeof changes.active === "boolean") { vals.push(changes.active); sets.push(`active = $${vals.length}`); }
  if (!sets.length) throw new HttpError(400, "Nothing to change.", "bad_request");
  const r = await query(
    `UPDATE carpool_memberships SET ${sets.join(", ")} WHERE carpool_id = $1 AND member_id = $2`,
    vals
  );
  if (!r.rowCount) throw new HttpError(404, "That person is not in this carpool.", "not_found");
}

// Adds a person to this carpool. Reuses an existing member row when the email is already known.
async function addMemberToPool(user, poolId, input) {
  const pool = requireAdmin(user, poolId);
  const email = String(input.email || "").trim().toLowerCase();
  const name = String(input.name || "").trim();
  const key = String(input.key || "").trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, "Enter a valid email address.", "bad_email");
  if (!name) throw new HttpError(400, "Enter a display name.", "bad_name");

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query(`SELECT id FROM members WHERE lower(email) = $1 LIMIT 1`, [email]);
    let memberId;
    if (existing.rows.length) {
      memberId = existing.rows[0].id;
    } else {
      memberId = crypto.randomUUID();
      await client.query(
        `INSERT INTO members (id, email, display_name, member_key, active) VALUES ($1, $2, $3, $4, true)`,
        [memberId, email, name, key]
      );
    }
    await client.query(
      `INSERT INTO carpool_memberships (carpool_id, member_id, display_name, member_key, active, is_admin)
       VALUES ($1, $2, $3, $4, true, false)
       ON CONFLICT (carpool_id, member_id)
       DO UPDATE SET active = true, display_name = EXCLUDED.display_name, member_key = EXCLUDED.member_key`,
      [pool.id, memberId, name, key]
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

// Turns a carpool on or off. Needs admin of that carpool, even if it is currently inactive.
async function setCarpoolActive(user, carpoolId, active) {
  const id = String(carpoolId || "").trim();
  const r = await query(
    `SELECT 1 FROM carpool_memberships WHERE carpool_id = $1 AND member_id = $2 AND is_admin AND active`,
    [id, user.member.id]
  );
  if (!r.rows.length) throw new HttpError(403, "Admin access is needed for this carpool.", "not_admin");
  await query(`UPDATE carpools SET active = $2 WHERE id = $1`, [id, !!active]);
}

// Creates a carpool with the signed-in person as its first admin and member. Any carpool admin may create one.
async function createCarpool(user, name) {
  if (!user.pools.some(p => p.isAdmin)) throw new HttpError(403, "Admin access is needed to create a carpool.", "not_admin");
  const clean = String(name || "").trim();
  if (!clean) throw new HttpError(400, "Enter a carpool name.", "bad_name");
  const id = crypto.randomUUID();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO carpools (id, name, active) VALUES ($1, $2, true)`, [id, clean]);
    await client.query(
      `INSERT INTO carpool_memberships (carpool_id, member_id, display_name, member_key, active, is_admin)
       VALUES ($1, $2, $3, $4, true, true)`,
      [id, user.member.id, user.member.name, user.member.key]
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  return { id };
}

async function renameCarpool(user, poolId, name) {
  const pool = requireAdmin(user, poolId);
  const clean = String(name || "").trim();
  if (!clean) throw new HttpError(400, "Enter a carpool name.", "bad_name");
  await query(`UPDATE carpools SET name = $2 WHERE id = $1`, [pool.id, clean]);
}

module.exports = {
  HttpError,
  todayStr,
  resolveUser,
  requirePool,
  requireAdmin,
  buildDayContext,
  fetchHistory,
  commitRoles,
  fetchAdminOverview,
  setMemberFlags,
  addMemberToPool,
  renameCarpool,
  setCarpoolActive,
  createCarpool
};
