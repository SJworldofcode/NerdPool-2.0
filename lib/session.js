const crypto = require("crypto");

// Stateless signed cookie: base64url(JSON payload) + "." + HMAC-SHA256 signature.
// The payload only holds the verified Google email and an expiry. Membership is
// re-checked against the database on every request, so removing a member takes effect at once.

const COOKIE = "np_session";
const OAUTH_COOKIE = "np_oauth";
const SESSION_TTL_SEC = 60 * 60 * 24 * 30; // 30 days

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set (32+ random characters).");
  return s;
}

const b64url = buf => Buffer.from(buf).toString("base64url");
const hmac = body => crypto.createHmac("sha256", secret()).update(body).digest("base64url");

function signToken(payload, ttlSec) {
  const body = b64url(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSec }));
  return `${body}.${hmac(body)}`;
}

function verifyToken(token) {
  if (typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot < 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = hmac(body);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch (e) {
    return null;
  }
  if (!payload || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || "")
    .split(";")
    .forEach(part => {
      const i = part.indexOf("=");
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    });
  return out;
}

function cookieString(name, value, maxAgeSec) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

function setCookies(res, cookies) {
  res.setHeader("Set-Cookie", cookies);
}

// Returns the Set-Cookie strings instead of writing them, so callers can send several cookies in one header.
function sessionCookie(email) {
  return cookieString(COOKIE, signToken({ email }, SESSION_TTL_SEC), SESSION_TTL_SEC);
}

function endSession(res) {
  setCookies(res, [cookieString(COOKIE, "", 0), cookieString(OAUTH_COOKIE, "", 0)]);
}

// Returns { email } for a valid session, or null.
function currentSession(req) {
  const token = parseCookies(req)[COOKIE];
  const payload = verifyToken(token);
  return payload && payload.email ? { email: String(payload.email) } : null;
}

module.exports = {
  OAUTH_COOKIE,
  signToken,
  verifyToken,
  parseCookies,
  cookieString,
  setCookies,
  sessionCookie,
  endSession,
  currentSession
};
