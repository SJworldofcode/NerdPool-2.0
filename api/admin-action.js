const { api, requireUser } = require("../lib/http");
const { setMemberFlags, addMemberToPool, renameCarpool, setCarpoolActive, createCarpool, HttpError } = require("../lib/service");

// Admin changes. Body: { pool, action, ... }.
//   setMember:        { memberId, isAdmin?, active? }   (pool = carpool)
//   addMember:        { email, name, key? }             (pool = carpool)
//   renameCarpool:    { name }                          (pool = carpool)
//   setCarpoolActive: { carpool, active }
//   createCarpool:    { name }                          -> { id }
module.exports = api("POST", async (req, res) => {
  const user = await requireUser(req);
  const b = req.body || {};
  switch (b.action) {
    case "setMember":
      await setMemberFlags(user, b.pool, b.memberId, { isAdmin: b.isAdmin, active: b.active });
      return res.status(200).json({ ok: true });
    case "addMember":
      await addMemberToPool(user, b.pool, b);
      return res.status(200).json({ ok: true });
    case "renameCarpool":
      await renameCarpool(user, b.pool, b.name);
      return res.status(200).json({ ok: true });
    case "setCarpoolActive":
      await setCarpoolActive(user, b.carpool, b.active);
      return res.status(200).json({ ok: true });
    case "createCarpool":
      return res.status(200).json({ ok: true, ...(await createCarpool(user, b.name)) });
    default:
      throw new HttpError(400, "Unknown admin action.", "bad_action");
  }
});
