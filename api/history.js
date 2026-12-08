const { api, requireUser } = require("../lib/http");
const { fetchHistory } = require("../lib/service");

// Day-by-day roles for a carpool (feeds the History tab and the week-strip dots).
module.exports = api("GET", async (req, res) => {
  const user = await requireUser(req);
  res.status(200).json(await fetchHistory(user, (req.query || {}).pool));
});
