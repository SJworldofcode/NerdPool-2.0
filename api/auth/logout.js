const { endSession } = require("../../lib/session");
const { api } = require("../../lib/http");

// Clears the session cookie. The client reloads and lands on the sign-in screen.
module.exports = api("POST", async (req, res) => {
  endSession(res);
  res.status(200).json({ ok: true });
});
