const { currentSession } = require("./session");
const { HttpError, resolveUser } = require("./service");

// Wraps a Vercel handler: enforces the HTTP method, maps HttpError to JSON, hides other errors.
function api(method, fn) {
  return async (req, res) => {
    if (req.method !== method) {
      res.setHeader("Allow", method);
      return res.status(405).json({ error: "method_not_allowed" });
    }
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof HttpError) return res.status(e.status).json({ error: e.code || "error", message: e.message });
      console.error(e);
      return res.status(500).json({ error: "server_error", message: "Something went wrong on the server. Try again." });
    }
  };
}

// Requires a valid session AND an active membership. Throws 401 (signed out) or 403 (not a member).
async function requireUser(req) {
  const session = currentSession(req);
  if (!session) throw new HttpError(401, "Please sign in.", "signed_out");
  const user = await resolveUser(session.email);
  if (!user.authorized) throw new HttpError(403, user.message, "not_member");
  return user;
}

module.exports = { api, requireUser };
