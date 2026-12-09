const { api, requireUser } = require("../lib/http");
const { fetchAdminOverview } = require("../lib/service");

// Admin screen data for one carpool. 403 unless the signed-in member is an admin of it.
module.exports = api("GET", async (req, res) => {
  const user = await requireUser(req);
  res.status(200).json(await fetchAdminOverview(user, (req.query || {}).pool));
});
