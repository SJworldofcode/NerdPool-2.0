const { api, requireUser } = require("../lib/http");
const { buildDayContext, todayStr, HttpError } = require("../lib/service");

// Bootstrap: signed-in member, their carpools, and the first day's schedule.
// 401 = signed out, 403 = signed in but not an active member (or no carpools).
module.exports = api("GET", async (req, res) => {
  const user = await requireUser(req);
  if (!user.pools.length) throw new HttpError(403, "You are not an active member of any carpool.", "no_pools");

  const pref = String((req.query && req.query.pool) || "").trim();
  const chosen = user.pools.find(p => p.id === pref) || user.pools[0];
  const today = todayStr();
  const date = String((req.query && req.query.date) || today);
  const dayContext = await buildDayContext(user, chosen.id, date);

  res.status(200).json({
    authorized: true,
    email: user.email,
    member: user.member,
    pools: user.pools,
    selectedPoolId: chosen.id,
    today,
    dayContext
  });
});
