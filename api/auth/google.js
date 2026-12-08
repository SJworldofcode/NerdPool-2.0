const { authUrl, newState } = require("../../lib/google");
const { cookieString, setCookies, OAUTH_COOKIE } = require("../../lib/session");
const { api } = require("../../lib/http");

// Starts sign-in: sets a short-lived state cookie (CSRF guard) and redirects to Google.
module.exports = api("GET", async (req, res) => {
  const state = newState();
  setCookies(res, [cookieString(OAUTH_COOKIE, state, 600)]);
  res.setHeader("Location", authUrl(req, state));
  res.status(302).end();
});
