/**
 * NerdPool - Google Sheets + Apps Script Backend
 *
 * Tabs expected in the bound Google Sheet:
 *   - carpools:             id | name | active
 *   - members:              id | email | display_name | member_key | active
 *   - carpool_memberships:  carpool_id | member_id | display_name | member_key | active
 *   - np_data:              day | carpool_id | member_id | role | update_user | update_ts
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

// ============================================================================
// GOOGLE SHEETS DATA ACCESS HELPERS
// ============================================================================

function getSpreadsheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error("Could not open the bound Google Sheet. Make sure this script is bound to the NerdPool spreadsheet and shared with your account.");
  }
  return ss;
}

function getTimeZone_(ss) {
  var tz = null;
  try {
    tz = ss && ss.getSpreadsheetTimeZone();
  } catch (e) {}
  if (!tz || typeof tz !== "string" || !tz.trim()) {
    try {
      tz = Session.getScriptTimeZone();
    } catch (e) {}
  }
  return tz && typeof tz === "string" && tz.trim() ? tz.trim() : "America/Los_Angeles";
}

function getTodayStr_(ss) {
  var tz = getTimeZone_(ss);
  return Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
}

/**
 * Reads a sheet tab into an array of objects with lowercased header keys.
 * Uses getDisplayValues() to avoid Google Sheets Date-object timezone shifts.
 */
function readSheetObjects_(ss, sheetName) {
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) return [];

  var data = sheet.getDataRange().getDisplayValues();
  if (data.length <= 1) return [];

  var headers = data[0].map(function (h) {
    return String(h === null || h === undefined ? "" : h).trim().toLowerCase();
  });

  var rows = [];
  for (var i = 1; i < data.length; i++) {
    var rowData = data[i];
    var obj = {};
    var hasAnyValue = false;

    for (var j = 0; j < headers.length; j++) {
      var key = headers[j];
      if (!key) continue;

      var val = String(rowData[j] === null || rowData[j] === undefined ? "" : rowData[j]).trim();
      if (val !== "") {
        hasAnyValue = true;
      }

      if (key === "day") {
        obj[key] = normalizeDateStr(val);
      } else {
        obj[key] = val;
      }
    }

    if (hasAnyValue) {
      rows.push(obj);
    }
  }
  return rows;
}

/**
 * Resolves the signed-in Google user and their authorized active carpools.
 * Requires Web App deployment with executeAs: USER_ACCESSING, access: ANYONE.
 */
function resolveIdentity_(ss) {
  var rawEmail = Session.getActiveUser().getEmail();
  var userEmail = String(rawEmail || "").trim().toLowerCase();

  if (!userEmail) {
    return {
      authorized: false,
      email: "",
      member: null,
      pools: [],
      message:
        "Could not detect your Google account email. Make sure you are signed into Google and the web app is deployed as 'User accessing the web app'."
    };
  }

  var allMembers = readSheetObjects_(ss, "members");
  var allMemberships = readSheetObjects_(ss, "carpool_memberships");
  var allCarpools = readSheetObjects_(ss, "carpools");

  var activeMember = null;
  for (var i = 0; i < allMembers.length; i++) {
    var m = allMembers[i];
    if (String(m.email || "").trim().toLowerCase() === userEmail && isTruthyFlag(m.active)) {
      activeMember = m;
      break;
    }
  }

  if (!activeMember) {
    return {
      authorized: false,
      email: userEmail,
      member: null,
      pools: [],
      message:
        "Your Google account (" +
        userEmail +
        ") is not listed as an active member in the NerdPool Sheet."
    };
  }

  var activeMemberId = String(activeMember.id).trim();
  var allowedPoolIdSet = {};
  for (var j = 0; j < allMemberships.length; j++) {
    var cm = allMemberships[j];
    if (String(cm.member_id).trim() === activeMemberId && isTruthyFlag(cm.active)) {
      allowedPoolIdSet[String(cm.carpool_id).trim()] = true;
    }
  }

  var allowedPools = [];
  for (var k = 0; k < allCarpools.length; k++) {
    var cp = allCarpools[k];
    var cpId = String(cp.id).trim();
    var cpActive = cp.active === undefined || cp.active === "" ? true : isTruthyFlag(cp.active);
    if (cpActive && allowedPoolIdSet[cpId]) {
      allowedPools.push({ id: cpId, name: cp.name });
    }
  }

  allowedPools.sort(function (a, b) {
    return a.name.localeCompare(b.name);
  });

  return {
    authorized: true,
    email: userEmail,
    member: {
      id: activeMemberId,
      name: activeMember.display_name || activeMember.name || userEmail,
      key: activeMember.member_key || ""
    },
    pools: allowedPools,
    allMembers: allMembers,
    allMemberships: allMemberships,
    allCarpools: allCarpools
  };
}

/**
 * Returns active members for a carpool sorted alphabetically by display_name.
 */
function getPoolMembers_(poolId, allMembers, allMemberships) {
  var memberById = {};
  for (var i = 0; i < allMembers.length; i++) {
    memberById[String(allMembers[i].id).trim()] = allMembers[i];
  }

  var members = [];
  for (var j = 0; j < allMemberships.length; j++) {
    var cm = allMemberships[j];
    if (String(cm.carpool_id).trim() !== poolId || !isTruthyFlag(cm.active)) continue;

    var mId = String(cm.member_id).trim();
    var profile = memberById[mId];
    if (!profile) continue;

    var displayName = cm.display_name || profile.display_name || profile.name || "Member " + mId;
    var memberKey = cm.member_key || profile.member_key || "";
    members.push({ id: mId, name: displayName, key: memberKey });
  }

  members.sort(function (a, b) {
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return members;
}

function getPoolEntries_(ss, poolId) {
  var allRows = readSheetObjects_(ss, "np_data");
  var entries = [];
  for (var i = 0; i < allRows.length; i++) {
    var r = allRows[i];
    if (String(r.carpool_id).trim() !== poolId) continue;
    var role = String(r.role || "").trim().toUpperCase();
    if (!VALID_ROLES[role]) continue;
    if (!r.day) continue;

    entries.push({
      day: r.day,
      memberId: String(r.member_id).trim(),
      role: role
    });
  }
  return entries;
}

function buildPoolBundle_(ss, identity, poolId) {
  var cleanPoolId = String(poolId).trim();
  var poolObj = null;
  for (var i = 0; i < identity.pools.length; i++) {
    if (identity.pools[i].id === cleanPoolId) {
      poolObj = identity.pools[i];
      break;
    }
  }
  if (!poolObj) {
    throw new Error("You do not have access to this carpool.");
  }

  var todayStr = getTodayStr_(ss);
  var members = getPoolMembers_(cleanPoolId, identity.allMembers, identity.allMemberships);
  var poolEntries = getPoolEntries_(ss, cleanPoolId);

  // Compact [day, memberId, role] tuples minimize payload size (~18 KB for 900+ rows)
  var compactEntries = poolEntries.map(function (e) {
    return [e.day, e.memberId, e.role];
  });

  return {
    poolId: cleanPoolId,
    poolName: poolObj.name,
    today: todayStr,
    members: members,
    entries: compactEntries
  };
}

function buildDayContext_(ss, identity, poolId, targetDateStr) {
  var bundle = buildPoolBundle_(ss, identity, poolId);
  var targetDateClean = normalizeDateStr(targetDateStr) || bundle.today;
  var expandedEntries = bundle.entries.map(function (e) {
    return { day: e[0], memberId: e[1], role: e[2] };
  });
  var summary = computeDaySummaryPure(bundle.members, expandedEntries, targetDateClean, bundle.today);

  return {
    poolId: bundle.poolId,
    poolName: bundle.poolName,
    selectedDate: targetDateClean,
    today: bundle.today,
    members: bundle.members,
    roles: summary.roles,
    credits: summary.credits,
    suggestion: summary.suggestion,
    canEdit: true
  };
}

function safeJsonForHtml_(obj) {
  return JSON.stringify(obj).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/**
 * Serializes the exact pure business-logic functions for client-side execution
 * so date switching and History filtering happen in 0 ms with zero logic drift.
 */
function getClientEngineSource_() {
  return [
    "var VALID_ROLES = { D: true, R: true, O: true };",
    computeCreditsPure.toString(),
    findLastDriverPure.toString(),
    computeDaySummaryPure.toString()
  ].join("\n");
}

// ============================================================================
// PUBLIC APPS SCRIPT ENDPOINTS (Called from Index.html via google.script.run)
// ============================================================================

/**
 * Web App entry point with server-side initial state hydration.
 * Eliminates the extra post-load google.script.run round-trip on first paint.
 */
function doGet() {
  var template = HtmlService.createTemplateFromFile("Index");
  var initialState;
  try {
    initialState = getInitialState("", "");
  } catch (err) {
    initialState = {
      authorized: false,
      email: "",
      message: "Failed to initialize app: " + (err && err.message ? err.message : String(err)),
      pools: [],
      today: "",
      poolBundle: null
    };
  }

  template.initialStateJson = safeJsonForHtml_(initialState);
  template.clientEngineJs = getClientEngineSource_();

  return template
    .evaluate()
    .setTitle("NerdPool")
    .addMetaTag("viewport", "width=device-width, initial-scale=1")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * Single-round-trip bootstrap: checks Google Sign-In identity AND fetches
 * the selected pool's compact data bundle for instant client-side navigation.
 */
function getInitialState(preferredPoolId, targetDateStr) {
  var ss = getSpreadsheet_();
  var identity = resolveIdentity_(ss);
  var todayStr = getTodayStr_(ss);

  if (!identity.authorized) {
    return {
      authorized: false,
      email: identity.email,
      message: identity.message,
      pools: [],
      today: todayStr,
      poolBundle: null
    };
  }

  if (identity.pools.length === 0) {
    return {
      authorized: true,
      email: identity.email,
      member: identity.member,
      pools: [],
      today: todayStr,
      poolBundle: null
    };
  }

  var chosenPoolId = identity.pools[0].id;
  if (preferredPoolId) {
    var pref = String(preferredPoolId).trim();
    for (var i = 0; i < identity.pools.length; i++) {
      if (identity.pools[i].id === pref) {
        chosenPoolId = pref;
        break;
      }
    }
  }

  var poolBundle = buildPoolBundle_(ss, identity, chosenPoolId);

  return {
    authorized: true,
    email: identity.email,
    member: identity.member,
    pools: identity.pools,
    selectedPoolId: chosenPoolId,
    today: todayStr,
    poolBundle: poolBundle
  };
}

/**
 * Fetches the full compact bundle for a pool (used when switching pools or refreshing).
 */
function fetchPoolBundle(poolId) {
  var ss = getSpreadsheet_();
  var identity = resolveIdentity_(ss);
  if (!identity.authorized) {
    throw new Error(identity.message || "Unauthorized");
  }
  return buildPoolBundle_(ss, identity, poolId);
}

/**
 * Loads schedule + credits + driver suggestion for a specific pool and date.
 */
function fetchDayContext(poolId, targetDateStr) {
  var ss = getSpreadsheet_();
  var identity = resolveIdentity_(ss);
  if (!identity.authorized) {
    throw new Error(identity.message || "Unauthorized");
  }
  return buildDayContext_(ss, identity, poolId, targetDateStr);
}

/**
 * Saves daily roles with LockService protection, in-place updates for changed rows,
 * batch appends for new rows, and plain-text date formatting.
 * Returns the refreshed day context so the UI updates in one round-trip.
 */
function commitDayRoles(poolId, dateStr, payload) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(10000);

  try {
    var ss = getSpreadsheet_();
    var identity = resolveIdentity_(ss);
    if (!identity.authorized) {
      throw new Error(identity.message || "Unauthorized");
    }

    var cleanPoolId = String(poolId).trim();
    var hasPoolAccess = identity.pools.some(function (p) {
      return p.id === cleanPoolId;
    });
    if (!hasPoolAccess) {
      throw new Error("You are not an active member of this carpool.");
    }

    var targetDateClean = normalizeDateStr(dateStr);
    if (!targetDateClean || !/^\d{4}-\d{2}-\d{2}$/.test(targetDateClean)) {
      throw new Error("Invalid date format. Expected YYYY-MM-DD.");
    }

    var members = getPoolMembers_(cleanPoolId, identity.allMembers, identity.allMemberships);
    var validMemberIds = {};
    for (var m = 0; m < members.length; m++) {
      validMemberIds[members[m].id] = true;
    }

    // Validate payload (and enforce at most one Driver per day)
    var cleanPayload = {};
    var driverCount = 0;
    var submittedIds = Object.keys(payload || {});
    for (var s = 0; s < submittedIds.length; s++) {
      var mId = String(submittedIds[s]).trim();
      if (!validMemberIds[mId]) continue;
      var role = String(payload[submittedIds[s]] || "").trim().toUpperCase();
      if (!VALID_ROLES[role]) {
        throw new Error("Invalid role value: " + role);
      }
      if (role === "D") driverCount++;
      cleanPayload[mId] = role;
    }

    if (driverCount > 1) {
      throw new Error("Only one Driver (D) can be recorded per day.");
    }

    var sheet = ss.getSheetByName("np_data");
    if (!sheet) {
      throw new Error("Missing 'np_data' tab in spreadsheet.");
    }

    var tz = getTimeZone_(ss);
    var timestamp = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd HH:mm:ss");
    var auditUser = identity.member.name || identity.email;

    var data = sheet.getDataRange().getDisplayValues();
    var headers = data[0].map(function (h) {
      return String(h === null || h === undefined ? "" : h).trim().toLowerCase();
    });

    var dayCol = headers.indexOf("day");
    var poolCol = headers.indexOf("carpool_id");
    var memberCol = headers.indexOf("member_id");
    var roleCol = headers.indexOf("role");
    var userCol = headers.indexOf("update_user");
    if (userCol === -1) userCol = headers.indexOf("update_user_id");
    var tsCol = headers.indexOf("update_ts");
    if (tsCol === -1) tsCol = headers.indexOf("update_timestamp");

    if (dayCol === -1 || poolCol === -1 || memberCol === -1 || roleCol === -1) {
      throw new Error("np_data header row must include: day, carpool_id, member_id, role");
    }

    // Index existing rows for (targetDateClean, cleanPoolId)
    var existingByMember = {}; // memberId -> { rowNum (1-based), role }
    var duplicateRowNums = [];

    for (var i = 1; i < data.length; i++) {
      var rowPool = String(data[i][poolCol]).trim();
      if (rowPool !== cleanPoolId) continue;

      var rowDay = normalizeDateStr(data[i][dayCol]);
      if (rowDay !== targetDateClean) continue;

      var rowMember = String(data[i][memberCol]).trim();
      var rowRole = String(data[i][roleCol]).trim().toUpperCase();

      if (existingByMember[rowMember]) {
        // Keep the latest row, mark older duplicates for removal
        duplicateRowNums.push(existingByMember[rowMember].rowNum);
      }
      existingByMember[rowMember] = { rowNum: i + 1, role: rowRole };
    }

    // Remove any duplicate rows bottom-up before in-place updates
    if (duplicateRowNums.length > 0) {
      duplicateRowNums.sort(function (a, b) {
        return b - a;
      });
      for (var dIdx = 0; dIdx < duplicateRowNums.length; dIdx++) {
        sheet.deleteRow(duplicateRowNums[dIdx]);
      }
      // Re-index if duplicates were deleted
      data = sheet.getDataRange().getDisplayValues();
      existingByMember = {};
      for (var r = 1; r < data.length; r++) {
        if (String(data[r][poolCol]).trim() !== cleanPoolId) continue;
        if (normalizeDateStr(data[r][dayCol]) !== targetDateClean) continue;
        var rm = String(data[r][memberCol]).trim();
        existingByMember[rm] = {
          rowNum: r + 1,
          role: String(data[r][roleCol]).trim().toUpperCase()
        };
      }
    }

    var buildRow = function (mId, role) {
      var row = new Array(headers.length);
      for (var c = 0; c < headers.length; c++) row[c] = "";
      row[dayCol] = targetDateClean;
      row[poolCol] = cleanPoolId;
      row[memberCol] = mId;
      row[roleCol] = role;
      if (userCol !== -1) row[userCol] = auditUser;
      if (tsCol !== -1) row[tsCol] = timestamp;
      return row;
    };

    var rowsToAppend = [];
    var changedCount = 0;
    var payloadMemberIds = Object.keys(cleanPayload);

    for (var p = 0; p < payloadMemberIds.length; p++) {
      var pmId = payloadMemberIds[p];
      var newRole = cleanPayload[pmId];
      var existing = existingByMember[pmId];

      if (existing) {
        if (existing.role !== newRole) {
          var rowRange = sheet.getRange(existing.rowNum, 1, 1, headers.length);
          sheet.getRange(existing.rowNum, dayCol + 1).setNumberFormat("@");
          rowRange.setValues([buildRow(pmId, newRole)]);
          changedCount++;
        }
      } else {
        rowsToAppend.push(buildRow(pmId, newRole));
        changedCount++;
      }
    }

    if (rowsToAppend.length > 0) {
      var startRow = sheet.getLastRow() + 1;
      sheet.getRange(startRow, dayCol + 1, rowsToAppend.length, 1).setNumberFormat("@");
      sheet.getRange(startRow, 1, rowsToAppend.length, headers.length).setValues(rowsToAppend);
    }

    if (changedCount > 0) {
      SpreadsheetApp.flush();
    }

    var refreshedBundle = buildPoolBundle_(ss, identity, cleanPoolId);
    return {
      changedCount: changedCount,
      poolBundle: refreshedBundle
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Fetches pivoted day-by-day history for the selected carpool.
 */
function fetchPoolHistory(poolId) {
  var ss = getSpreadsheet_();
  var identity = resolveIdentity_(ss);
  if (!identity.authorized) {
    throw new Error(identity.message || "Unauthorized");
  }

  var cleanPoolId = String(poolId).trim();
  var poolObj = null;
  for (var i = 0; i < identity.pools.length; i++) {
    if (identity.pools[i].id === cleanPoolId) {
      poolObj = identity.pools[i];
      break;
    }
  }
  if (!poolObj) {
    throw new Error("You do not have access to this carpool.");
  }

  var members = getPoolMembers_(cleanPoolId, identity.allMembers, identity.allMemberships);
  var poolEntries = getPoolEntries_(ss, cleanPoolId);

  var byDay = {};
  for (var j = 0; j < poolEntries.length; j++) {
    var e = poolEntries[j];
    if (!byDay[e.day]) byDay[e.day] = {};
    byDay[e.day][e.memberId] = e.role;
  }

  var sortedDays = Object.keys(byDay).sort(function (a, b) {
    return a < b ? 1 : a > b ? -1 : 0; // Descending (newest first)
  });

  var days = sortedDays.map(function (d) {
    return { day: d, roles: byDay[d] };
  });

  return {
    poolId: cleanPoolId,
    poolName: poolObj.name,
    today: getTodayStr_(ss),
    members: members,
    days: days
  };
}

// Safe CommonJS export for local Node.js parity tests (ignored by Apps Script V8)
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    normalizeDateStr: normalizeDateStr,
    isTruthyFlag: isTruthyFlag,
    computeCreditsPure: computeCreditsPure,
    findLastDriverPure: findLastDriverPure,
    computeDaySummaryPure: computeDaySummaryPure,
    getClientEngineSource_: getClientEngineSource_,
    safeJsonForHtml_: safeJsonForHtml_
  };
}
