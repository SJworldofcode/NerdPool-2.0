/**
 * NerdPool business rules (shared by the Vercel API and tests/verify_engine.js).
 * Copied verbatim from the pure section of Code.js; keep the two in sync until Code.js is retired.
 */

var VALID_ROLES = { D: true, R: true, O: true };

// ============================================================================
// PURE BUSINESS LOGIC (Unit-tested locally against Flask + SQLite np_data.db)
// ============================================================================

/**
 * Normalizes a date value (Date object or string) into "YYYY-MM-DD".
 * In Apps Script, pass a formatter function `formatDateFn(date)` using Utilities.formatDate.
 */
function normalizeDateStr(val, formatDateFn) {
  if (val === null || val === undefined || val === "") return "";

  if (Object.prototype.toString.call(val) === "[object Date]" && !isNaN(val.getTime())) {
    if (typeof formatDateFn === "function") {
      return formatDateFn(val);
    }
    var y = val.getFullYear();
    var m = String(val.getMonth() + 1).padStart(2, "0");
    var d = String(val.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + d;
  }

  var s = String(val).trim();
  if (!s) return "";

  // ISO / slash-year format: YYYY-MM-DD, YYYY/MM/DD, or YYYY-MM-DDTHH:MM:SS...
  var isoMatch = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  if (isoMatch) {
    return (
      isoMatch[1] +
      "-" +
      String(isoMatch[2]).padStart(2, "0") +
      "-" +
      String(isoMatch[3]).padStart(2, "0")
    );
  }

  // US slash format: M/D/YYYY or M/D/YY
  var slashMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (slashMatch) {
    var yr = slashMatch[3].length === 2 ? "20" + slashMatch[3] : slashMatch[3];
    return (
      yr +
      "-" +
      String(slashMatch[1]).padStart(2, "0") +
      "-" +
      String(slashMatch[2]).padStart(2, "0")
    );
  }

  return s.split("T")[0];
}

function isTruthyFlag(val) {
  if (val === true || val === 1) return true;
  var s = String(val === null || val === undefined ? "" : val).trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "y";
}

/**
 * Computes credit balances matching NerdPool Flask's `compute_credits_all` exactly:
 *   - Only days <= todayStr (calendar today) count.
 *   - If cutoffDateStr is provided, only days <= cutoffDateStr count.
 *   - Only days with EXACTLY 1 driver ('D') count.
 *   - Driver earns +1 per rider ('R'); each rider gets -1; Off ('O') gets 0.
 *
 * @param {Array<{day: string, memberId: string, role: string}>} entries
 * @param {string} todayStr        YYYY-MM-DD
 * @param {string|null} cutoffDateStr  YYYY-MM-DD inclusive, or null
 * @returns {Object<string, number>}
 */
function computeCreditsPure(entries, todayStr, cutoffDateStr) {
  var byDay = {};
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    if (!e.day) continue;
    if (!byDay[e.day]) byDay[e.day] = {};
    byDay[e.day][e.memberId] = e.role;
  }

  var days = Object.keys(byDay).sort();
  var credits = {};

  for (var j = 0; j < days.length; j++) {
    var d = days[j];
    if (todayStr && d > todayStr) continue;
    if (cutoffDateStr && d > cutoffDateStr) continue;

    var roles = byDay[d];
    var drivers = [];
    var riders = [];
    var memberIds = Object.keys(roles);
    for (var k = 0; k < memberIds.length; k++) {
      var mId = memberIds[k];
      var r = roles[mId];
      if (r === "D") drivers.push(mId);
      else if (r === "R") riders.push(mId);
    }

    if (drivers.length !== 1) continue;

    var drv = drivers[0];
    credits[drv] = (credits[drv] || 0) + riders.length;
    for (var rIdx = 0; rIdx < riders.length; rIdx++) {
      var rId = riders[rIdx];
      credits[rId] = (credits[rId] || 0) - 1;
    }
  }

  return credits;
}

/**
 * Finds the most recent driver strictly before cutoffDayStr (matching Flask `find_last_driver`).
 *
 * @param {Array<{day: string, memberId: string, role: string}>} entries
 * @param {string} cutoffDayStr  YYYY-MM-DD
 * @returns {string|null}
 */
function findLastDriverPure(entries, cutoffDayStr) {
  var lastDay = null;
  var lastDriver = null;
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    if (!e.day || e.day >= cutoffDayStr) continue;
    if (e.role === "D" && (lastDay === null || e.day > lastDay)) {
      lastDay = e.day;
      lastDriver = e.memberId;
    }
  }
  return lastDriver;
}

// True for a YYYY-MM-DD string that falls on Saturday or Sunday (timezone-independent).
function isWeekendStr(dateStr) {
  var p = String(dateStr).split("-").map(Number);
  var dow = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
  return dow === 0 || dow === 6;
}

/**
 * Computes roles, displayed credits, and driver suggestion for a single pool & date.
 * Matches Flask's `routes_today.py` (`today` + `suggest_driver`) 100%.
 *
 * @param {Array<{id: string, name: string, key: string}>} members  Sorted by display_name
 * @param {Array<{day: string, memberId: string, role: string}>} poolEntries
 * @param {string} selectedDateStr  YYYY-MM-DD
 * @param {string} todayStr         YYYY-MM-DD
 */
function computeDaySummaryPure(members, poolEntries, selectedDateStr, todayStr) {
  var memberById = {};
  var existingForDay = {};

  for (var i = 0; i < members.length; i++) {
    memberById[members[i].id] = members[i];
  }
  for (var j = 0; j < poolEntries.length; j++) {
    var e = poolEntries[j];
    if (e.day === selectedDateStr) {
      existingForDay[e.memberId] = e.role;
    }
  }

  var rolesMap = {};
  for (var k = 0; k < members.length; k++) {
    var mId = members[k].id;
    rolesMap[mId] = VALID_ROLES[existingForDay[mId]] ? existingForDay[mId] : "R";
  }

  // Displayed credits: include selectedDateStr (if <= todayStr) so edits show immediately
  var rawCredits = computeCreditsPure(poolEntries, todayStr, selectedDateStr);
  var creditsMap = {};
  for (var c = 0; c < members.length; c++) {
    var cmId = members[c].id;
    creditsMap[cmId] = rawCredits[cmId] || 0;
  }

  // Active (non-Off) members in display_name order
  var activeIds = [];
  for (var a = 0; a < members.length; a++) {
    if (rolesMap[members[a].id] !== "O") {
      activeIds.push(members[a].id);
    }
  }

  var suggestion = null;
  if (activeIds.length < 2) {
    suggestion = { status: "no_carpool", name: null, memberId: null, isExplicit: false };
  } else {
    var explicitDrivers = activeIds.filter(function (id) {
      return rolesMap[id] === "D";
    });

    if (explicitDrivers.length === 1) {
      var drvId = explicitDrivers[0];
      suggestion = {
        status: "explicit",
        name: memberById[drvId].name,
        memberId: drvId,
        isExplicit: true
      };
    } else if (explicitDrivers.length > 1) {
      suggestion = {
        status: "multiple_drivers",
        name: explicitDrivers
          .map(function (id) {
            return memberById[id].name;
          })
          .join(" & "),
        memberId: null,
        isExplicit: true
      };
    } else if (isWeekendStr(selectedDateStr)) {
      // No rotation suggestion on Saturdays and Sundays.
      suggestion = { status: "no_carpool", name: null, memberId: null, isExplicit: false, reason: "weekend" };
    } else {
      // Auto-rotation suggestion using credits strictly BEFORE selectedDateStr
      var prevEntries = poolEntries.filter(function (row) {
        return row.day && row.day < selectedDateStr;
      });
      var prevCredits = computeCreditsPure(prevEntries, todayStr, null);

      var minScore = Infinity;
      for (var p = 0; p < activeIds.length; p++) {
        var score = prevCredits[activeIds[p]] || 0;
        if (score < minScore) minScore = score;
      }

      var candidates = activeIds.filter(function (id) {
        return (prevCredits[id] || 0) === minScore;
      });

      var pickId = null;
      if (candidates.length === 1) {
        pickId = candidates[0];
      } else if (candidates.length > 1) {
        var lastDrv = findLastDriverPure(poolEntries, selectedDateStr);
        var lastIdx = activeIds.indexOf(lastDrv);
        if (lastIdx !== -1) {
          var start = (lastIdx + 1) % activeIds.length;
          for (var step = 0; step < activeIds.length; step++) {
            var candidateId = activeIds[(start + step) % activeIds.length];
            if (candidates.indexOf(candidateId) !== -1) {
              pickId = candidateId;
              break;
            }
          }
        }
        if (!pickId) {
          for (var ord = 0; ord < activeIds.length; ord++) {
            if (candidates.indexOf(activeIds[ord]) !== -1) {
              pickId = activeIds[ord];
              break;
            }
          }
        }
      }

      if (pickId && memberById[pickId]) {
        suggestion = {
          status: "suggested",
          name: memberById[pickId].name,
          memberId: pickId,
          isExplicit: false
        };
      }
    }
  }

  return {
    roles: rolesMap,
    credits: creditsMap,
    suggestion: suggestion
  };
}

module.exports = {

  VALID_ROLES,

  normalizeDateStr,

  isTruthyFlag,

  computeCreditsPure,

  findLastDriverPure,

  computeDaySummaryPure

};
