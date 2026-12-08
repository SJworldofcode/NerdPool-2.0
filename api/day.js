const { api, requireUser } = require("../lib/http");
const { buildDayContext } = require("../lib/service");

// Schedule, credits and driver suggestion for one carpool and date.
module.exports = api("GET", async (req, res) => {
  const user = await requireUser(req);
  const q = req.query || {};
  res.status(200).json(await buildDayContext(user, q.pool, q.date));
});
