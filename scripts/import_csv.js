/**
 * Loads the four Google Sheet tabs (exported as CSV) into Postgres.
 *
 * 1. In the Sheet: File -> Download -> Comma-separated values (.csv), once per tab.
 *    Save them as export/carpools.csv, export/members.csv,
 *    export/carpool_memberships.csv and export/np_data.csv (same names as scripts/export_carpool_diem.py).
 * 2. Apply db/schema.sql to the database (see README).
 * 3. Run with POSTGRES_URL set:   node scripts/import_csv.js
 *
 * Safe to re-run: rows are upserted by primary key. np_data duplicates keep the last row.
 */
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");
const { normalizeDateStr, VALID_ROLES } = require("../lib/engine");

const dir = path.join(__dirname, "..", "export");
const url = process.env.POSTGRES_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("Set POSTGRES_URL first.");
  process.exit(1);
}

// Minimal RFC 4180 parser: handles quoted fields, escaped quotes and CRLF.
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", i = 0, quoted = false;
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (c === '"') { quoted = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"') { quoted = true; i++; continue; }
    if (c === ",") { row.push(field); field = ""; i++; continue; }
    if (c === "\r") { i++; continue; }
    if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
    field += c; i++;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(v => String(v).trim() !== ""));
}

function readTab(name) {
  const file = path.join(dir, `${name}.csv`);
  if (!fs.existsSync(file)) throw new Error(`Missing ${file}`);
  const [header, ...rows] = parseCsv(fs.readFileSync(file, "utf8"));
  const keys = header.map(h => String(h).trim().toLowerCase());
  return rows.map(r => Object.fromEntries(keys.map((k, i) => [k, String(r[i] ?? "").trim()])));
}

const flag = v => ["1", "true", "yes", "y"].includes(String(v).trim().toLowerCase());

(async () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  const counts = {};
  try {
    await client.query("BEGIN");

    const carpools = readTab("carpools");
    for (const c of carpools) {
      await client.query(
        `INSERT INTO carpools (id, name, active) VALUES ($1,$2,$3)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, active = EXCLUDED.active`,
        [c.id, c.name, c.active === "" ? true : flag(c.active)]
      );
    }
    counts.carpools = carpools.length;

    const members = readTab("members");
    for (const m of members) {
      await client.query(
        `INSERT INTO members (id, email, display_name, member_key, active) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name,
           member_key = EXCLUDED.member_key, active = EXCLUDED.active`,
        [m.id, m.email.toLowerCase(), m.display_name || m.name || m.email, m.member_key, flag(m.active)]
      );
    }
    counts.members = members.length;

    const memberships = readTab("carpool_memberships");
    for (const cm of memberships) {
      await client.query(
        `INSERT INTO carpool_memberships (carpool_id, member_id, display_name, member_key, active)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (carpool_id, member_id) DO UPDATE SET display_name = EXCLUDED.display_name,
           member_key = EXCLUDED.member_key, active = EXCLUDED.active`,
        [cm.carpool_id, cm.member_id, cm.display_name || null, cm.member_key || null, flag(cm.active)]
      );
    }
    counts.carpool_memberships = memberships.length;

    let skipped = 0;
    const npData = readTab("np_data");
    for (const r of npData) {
      const day = normalizeDateStr(r.day);
      const role = String(r.role).trim().toUpperCase();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !VALID_ROLES[role] || !r.carpool_id || !r.member_id) { skipped++; continue; }
      await client.query(
        `INSERT INTO np_data (carpool_id, day, member_id, role, update_user, update_ts)
         VALUES ($1,$2,$3,$4,$5, COALESCE(NULLIF($6::text, '')::timestamp, localtimestamp))
         ON CONFLICT (carpool_id, day, member_id) DO UPDATE SET role = EXCLUDED.role,
           update_user = EXCLUDED.update_user, update_ts = EXCLUDED.update_ts`,
        [r.carpool_id, day, r.member_id, role, r.update_user || r.update_user_id || null, r.update_ts || r.update_timestamp || ""]
      );
    }
    counts.np_data = npData.length - skipped;
    counts.np_data_skipped = skipped;

    await client.query("COMMIT");
    console.log("Imported:", counts);
  } catch (e) {
    await client.query("ROLLBACK");
    console.error("Import rolled back:", e.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
})();
