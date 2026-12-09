const { api, requireUser } = require("../lib/http");
const { setMemberFlags, addMemberToPool, renameCarpool, HttpError } = require("../lib/service");

// Admin changes. Body: { pool, action, ... }.
//   setMember:      { memberId, isAdmin?, active? }
//   addMember:      { email, name, key? }
//   renameCarpool:  { name }
module.exports = api("POST", async (req, res) => {
  const user = await requireUser(req);
  const b = req.body || {};
  switch (b.action) {
    case "setMember":
      await setMemberFlags(user, b.pool, b.memberId, { isAdmin: b.isAdmin, active: b.active });
      break;
    case "addMember":
      await addMemberToPool(user, b.pool, b);
      break;
    case "renameCarpool":
      await renameCarpool(user, b.pool, b.name);
      break;
    default:
      throw new HttpError(400, "Unknown admin action.", "bad_action");
  }
  res.status(200).json({ ok: true });
});
