const { exchangeCodeForEmail } = require("../../lib/google");
const { parseCookies, sessionCookie, setCookies, cookieString, OAUTH_COOKIE } = require("../../lib/session");

// Google redirects here after sign-in. Verifies state, creates the session cookie, returns to the app.
module.exports = async (req, res) => {
  const fail = (msg) => {
    setCookies(res, [cookieString(OAUTH_COOKIE, "", 0)]);
    res.status(400).setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><meta charset="utf-8"><title>NerdPool</title>
      <body style="font-family:system-ui;background:#0b0c10;color:#eef1f6;padding:24px">
      <p>${msg.replace(/[<>&]/g, "")}</p><p><a style="color:#6ea8ff" href="/api/auth/google">Try again</a></p>`);
  };

  if (req.method !== "GET") return res.status(405).end();
  const { code, state, error } = req.query || {};
  if (error) return fail("Google sign-in was cancelled.");

  const expected = parseCookies(req)[OAUTH_COOKIE];
  if (!code || !state || !expected || state !== expected) return fail("Sign-in expired. Please try again.");

  try {
    const email = await exchangeCodeForEmail(req, String(code));
    // One Set-Cookie header carrying both cookies: a second setHeader call would replace the first.
    setCookies(res, [sessionCookie(email), cookieString(OAUTH_COOKIE, "", 0)]);
    res.setHeader("Location", "/");
    res.status(302).end();
  } catch (e) {
    console.error(e);
    fail("Could not complete Google sign-in.");
  }
};
