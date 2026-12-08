const { api, requireUser } = require("../lib/http");
const { commitRoles } = require("../lib/service");

// Saves one day's roles. Body: { pool, date, payload: { memberId: "D" | "R" | "O" } }.
module.exports = api("POST", async (req, res) => {
  const user = await requireUser(req);
  const body = req.body || {};
  const ctx = await commitRoles(user, body.pool, body.date, body.payload || {});
  res.status(200).json(ctx);
});
