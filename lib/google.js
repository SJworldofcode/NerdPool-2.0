const crypto = require("crypto");

// Google sign-in via the OpenID Connect authorization-code flow (no SDK needed).
// Required env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET. Optional: PUBLIC_BASE_URL (e.g. https://nerdpool.vercel.app).

function baseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/$/, "");
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `https://${host}`;
}

function redirectUri(req) {
  return `${baseUrl(req)}/api/auth/callback`;
}

function clientId() {
  const id = process.env.GOOGLE_CLIENT_ID;
  if (!id) throw new Error("GOOGLE_CLIENT_ID is not set.");
  return id;
}

function authUrl(req, state) {
  const params = new URLSearchParams({
    client_id: clientId(),
    redirect_uri: redirectUri(req),
    response_type: "code",
    scope: "openid email",
    state,
    prompt: "select_account", // lets people with several Google accounts pick the right one
    access_type: "online"
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

function newState() {
  return crypto.randomBytes(24).toString("base64url");
}

// Exchanges the code and returns the verified email from the id_token.
// The id_token comes straight from Google's token endpoint over TLS, so its claims are read
// without a separate signature check (OIDC Core 3.1.3.7).
async function exchangeCodeForEmail(req, code) {
  const body = new URLSearchParams({
    code,
    client_id: clientId(),
    client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
    redirect_uri: redirectUri(req),
    grant_type: "authorization_code"
  });
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  const tokens = await r.json();
  if (!r.ok || !tokens.id_token) throw new Error("Google token exchange failed.");

  const claims = JSON.parse(Buffer.from(tokens.id_token.split(".")[1], "base64url").toString("utf8"));
  const issuerOk = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
  if (!issuerOk || claims.aud !== clientId() || claims.exp * 1000 < Date.now()) {
    throw new Error("Google id_token failed validation.");
  }
  if (claims.email_verified !== true && claims.email_verified !== "true") {
    throw new Error("That Google account's email is not verified.");
  }
  return String(claims.email).trim().toLowerCase();
}

module.exports = { redirectUri, authUrl, newState, exchangeCodeForEmail };
