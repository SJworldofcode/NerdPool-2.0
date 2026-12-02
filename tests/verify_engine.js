/**
 * Unit + Parity Tests for NerdPool Code.js pure business logic.
 *
 * Usage:
 *   node tests/verify_engine.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const {
  normalizeDateStr,
  isTruthyFlag,
  computeCreditsPure,
  findLastDriverPure,
  computeDaySummaryPure,
  getClientEngineSource_,
  safeJsonForHtml_
} = require("../Code.js");

function testUnitEdgeCases() {
  // 1. Date normalization
  assert.strictEqual(normalizeDateStr("2026-12-01"), "2026-12-01");
  assert.strictEqual(normalizeDateStr("2026-12-01T15:30:00.000Z"), "2026-12-01");
  assert.strictEqual(normalizeDateStr("12/1/2026"), "2026-12-01");
  assert.strictEqual(normalizeDateStr("1/5/2026"), "2026-01-05");
  assert.strictEqual(normalizeDateStr(new Date(2026, 11, 1)), "2026-12-01");

  // 2. Active flag parsing
  assert.strictEqual(isTruthyFlag("1"), true);
  assert.strictEqual(isTruthyFlag(1), true);
  assert.strictEqual(isTruthyFlag(true), true);
  assert.strictEqual(isTruthyFlag("TRUE"), true);
  assert.strictEqual(isTruthyFlag("0"), false);
  assert.strictEqual(isTruthyFlag(""), false);

  const members = [
    { id: "1", name: "Christian", key: "CA" },
    { id: "2", name: "Eric", key: "ER" },
    { id: "3", name: "Karen", key: "KJ" },
    { id: "4", name: "Sean", key: "SJ" }
  ];

  // 3. Credits ignore 0-driver days, 2-driver days, and future days
  const sampleEntries = [
    // Valid day: Christian drives, Eric & Sean ride, Karen off -> CA:+2, ER:-1, SJ:-1, KJ:0
    { day: "2026-05-01", memberId: "1", role: "D" },
    { day: "2026-05-01", memberId: "2", role: "R" },
    { day: "2026-05-01", memberId: "3", role: "O" },
    { day: "2026-05-01", memberId: "4", role: "R" },
    // 0-driver day -> MUST BE IGNORED
    { day: "2026-05-02", memberId: "1", role: "R" },
    { day: "2026-05-02", memberId: "2", role: "R" },
    { day: "2026-05-02", memberId: "3", role: "O" },
    { day: "2026-05-02", memberId: "4", role: "O" },
    // 2-driver day -> MUST BE IGNORED
    { day: "2026-05-03", memberId: "1", role: "D" },
    { day: "2026-05-03", memberId: "2", role: "D" },
    { day: "2026-05-03", memberId: "3", role: "R" },
    { day: "2026-05-03", memberId: "4", role: "R" },
    // Future day (> today 2026-05-04) -> MUST BE IGNORED
    { day: "2026-05-10", memberId: "2", role: "D" },
    { day: "2026-05-10", memberId: "1", role: "R" }
  ];

  const credits = computeCreditsPure(sampleEntries, "2026-05-04", "2026-05-04");
  assert.deepStrictEqual(credits, { "1": 2, "2": -1, "4": -1 });

  // 4. Tie-breaker rotation after last driver
  // On 2026-05-04, Eric (-1) and Sean (-1) are tied for lowest credits.
  // Last driver was on 2026-05-03 (Eric or Christian). Let's test explicit rotation:
  const tieEntries = [
    // Day 1: Eric drives, Sean rides -> ER:+1, SJ:-1
    // Day 2: Sean drives, Eric rides -> ER:0, SJ:0 (last driver = Sean)
    // All 4 tied at 0 -> next after Sean (index 3) in [Christian, Eric, Karen, Sean] is Christian!
    { day: "2026-05-01", memberId: "2", role: "D" },
    { day: "2026-05-01", memberId: "4", role: "R" },
    { day: "2026-05-02", memberId: "4", role: "D" },
    { day: "2026-05-02", memberId: "2", role: "R" }
  ];
  assert.strictEqual(findLastDriverPure(tieEntries, "2026-05-03"), "4");
  const tieSummary = computeDaySummaryPure(members, tieEntries, "2026-05-03", "2026-05-03");
  assert.strictEqual(tieSummary.suggestion.status, "suggested");
  assert.strictEqual(tieSummary.suggestion.name, "Christian");

  // 5. Fewer than 2 non-Off members -> no_carpool
  const soloEntries = [
    { day: "2026-05-05", memberId: "1", role: "O" },
    { day: "2026-05-05", memberId: "2", role: "O" },
    { day: "2026-05-05", memberId: "3", role: "O" },
    { day: "2026-05-05", memberId: "4", role: "R" }
  ];
  const soloSummary = computeDaySummaryPure(members, soloEntries, "2026-05-05", "2026-05-05");
  assert.strictEqual(soloSummary.suggestion.status, "no_carpool");

  // 6. Verify injected client engine evaluates cleanly in isolated sandbox & escapes HTML safely
  assert.ok(!safeJsonForHtml_({ html: "</script>" }).includes("</script>"));
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(getClientEngineSource_(), sandbox);
  const clientTie = sandbox.computeDaySummaryPure(members, tieEntries, "2026-05-03", "2026-05-03");
  assert.strictEqual(clientTie.suggestion.name, "Christian");

  console.log("PASS: Unit edge-case & client-engine hydration tests");
}

function parseCsv(filePath) {
  const text = fs.readFileSync(filePath, "utf8").trim();
  const lines = text.split(/\r?\n/);
  const headers = lines[0].split(",");
  return lines.slice(1).map(line => {
    const cols = line.split(",");
    const obj = {};
    headers.forEach((h, i) => {
      obj[h.trim()] = (cols[i] || "").trim();
    });
    return obj;
  });
}

function testExportedCarpoolDiem() {
  const exportDir = path.resolve(__dirname, "..", "export");
  const membersCsv = path.join(exportDir, "members.csv");
  const dataCsv = path.join(exportDir, "np_data.csv");

  if (!fs.existsSync(membersCsv) || !fs.existsSync(dataCsv)) {
    console.log("SKIP: export/ CSVs not found (run scripts/export_carpool_diem.py first)");
    return;
  }

  const members = parseCsv(membersCsv)
    .map(r => ({ id: r.id, name: r.display_name, key: r.member_key }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const entries = parseCsv(dataCsv).map(r => ({
    day: r.day,
    memberId: r.member_id,
    role: r.role
  }));

  // Verify golden live credits as of 2026-12-01 (from Flask + SQLite np_data.db)
  const summaryToday = computeDaySummaryPure(members, entries, "2026-12-01", "2026-12-01");
  const creditsByKey = {};
  members.forEach(m => {
    creditsByKey[m.key] = summaryToday.credits[m.id];
  });

  assert.deepStrictEqual(creditsByKey, { CA: 1, ER: 0, KJ: -1, SJ: 0 });
  assert.strictEqual(summaryToday.suggestion.status, "explicit");
  assert.strictEqual(summaryToday.suggestion.name, "Karen");

  // Emit per-day JSON if requested for cross-language Flask parity verification
  if (process.argv.includes("--dump-parity")) {
    const uniqueDays = Array.from(new Set(entries.map(e => e.day))).sort();
    const out = {};
    uniqueDays.forEach(day => {
      const s = computeDaySummaryPure(members, entries, day, "2026-12-01");
      const credByKey = {};
      members.forEach(m => { credByKey[m.key] = s.credits[m.id]; });

      // Also test what suggestion would be if no explicit driver were set yet on `day`
      const strippedEntries = entries.map(e =>
        e.day === day && e.role === "D" ? { ...e, role: "R" } : e
      );
      const sAuto = computeDaySummaryPure(members, strippedEntries, day, "2026-12-01");

      out[day] = {
        credits: credByKey,
        suggestionName: s.suggestion ? s.suggestion.name : null,
        suggestionStatus: s.suggestion ? s.suggestion.status : null,
        autoSuggestionName: sAuto.suggestion ? sAuto.suggestion.name : null
      };
    });
    process.stdout.write(JSON.stringify(out));
    return;
  }

  console.log("PASS: Golden Carpool Diem 2026-12-01 check:", creditsByKey, "| Driver:", summaryToday.suggestion.name);
}

testUnitEdgeCases();
testExportedCarpoolDiem();
