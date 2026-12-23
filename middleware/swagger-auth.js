const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { db } = require("../config/database");
const {
    JWT_SECRET,
    JWT_EXPIRES_IN,
    getJwtSignOptions,
} = require("../config/constants");
const { verifyAccessToken } = require("./auth");

const SWAGGER_ALLOWED_ROLES = ["admin", "developer"];
const SWAGGER_COOKIE_NAME = "hrms_swagger_token";

/**
 * Parse Cookie header into a key/value map.
 * @param {string|undefined} cookieHeader
 * @returns {Object<string, string>}
 */
function parseCookies(cookieHeader) {
    const cookies = {};
    if (!cookieHeader || typeof cookieHeader !== "string") {
        return cookies;
    }

    const pairs = cookieHeader.split(";");
    for (const pair of pairs) {
        const idx = pair.indexOf("=");
        if (idx === -1) continue;
        const key = pair.slice(0, idx).trim();
        const rawVal = pair.slice(idx + 1).trim();
        if (!key) continue;
        try {
            cookies[key] = decodeURIComponent(rawVal);
        } catch {
            cookies[key] = rawVal;
        }
    }
    return cookies;
}

/**
 * Extract JWT from Authorization Bearer header, HttpOnly Swagger cookie, or query parameter.
 * @param {Object} req
 * @returns {{ token: string|null, source: string|null }}
 */
function extractSwaggerToken(req) {
    const authHeader = req.headers.authorization;
    if (authHeader && typeof authHeader === "string") {
        const parts = authHeader.split(" ");
        if (parts.length === 2 && parts[0] === "Bearer" && parts[1].trim()) {
            return { token: parts[1].trim(), source: "header" };
        }
    }

    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SWAGGER_COOKIE_NAME] && cookies[SWAGGER_COOKIE_NAME].trim()) {
        return { token: cookies[SWAGGER_COOKIE_NAME].trim(), source: "cookie" };
    }

    if (req.query && (req.query.token || req.query.t)) {
        const qToken = String(req.query.token || req.query.t).trim();
        if (qToken) {
            return { token: qToken, source: "query" };
        }
    }

    return { token: null, source: null };
}

/**
 * Determine whether the request is a browser HTML page navigation.
 * API clients (curl, fetch, Postman) typically send Accept: star/star or application/json.
 * @param {Object} req
 * @returns {boolean}
 */
function isHtmlNavigation(req) {
    const accept = req.headers.accept || "";
    const path = (req.path || "").toLowerCase();
    return (
        accept.includes("text/html") &&
        !path.endsWith(".json") &&
        !path.endsWith(".yaml") &&
        !path.endsWith(".yml") &&
        !path.endsWith(".js") &&
        !path.endsWith(".css")
    );
}

/**
 * Check if request arrived over HTTPS (directly or via reverse proxy) or in production.
 * @param {Object} req
 * @returns {boolean}
 */
function shouldUseSecureCookie(req) {
    return Boolean(
        req.secure ||
        req.headers["x-forwarded-proto"] === "https" ||
        process.env.NODE_ENV === "production"
    );
}

function setSwaggerCookie(req, res, token) {
    res.cookie(SWAGGER_COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: "lax",
        secure: shouldUseSecureCookie(req),
        path: "/",
        maxAge: 8 * 60 * 60 * 1000,
    });
}

function clearSwaggerCookie(req, res) {
    res.clearCookie(SWAGGER_COOKIE_NAME, {
        httpOnly: true,
        sameSite: "lax",
        secure: shouldUseSecureCookie(req),
        path: "/",
    });
}

function escapeHtml(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function renderLoginHtml(errorMessage = "") {
    const errorBlock = errorMessage
        ? `<div class="error" role="alert">${escapeHtml(errorMessage)}</div>`
        : "";
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>HRMS API Documentation - Sign In</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f3f6fb;
      color: #1e293b;
      padding: 16px;
    }
    .card {
      width: 100%;
      max-width: 400px;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 28px;
      box-shadow: 0 10px 25px rgba(15, 23, 42, 0.08);
    }
    h1 { margin: 0 0 6px; font-size: 20px; font-weight: 600; color: #0f172a; }
    p.sub { margin: 0 0 20px; font-size: 13px; color: #64748b; }
    label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 6px; color: #334155; }
    input {
      width: 100%;
      padding: 10px 12px;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 14px;
      margin-bottom: 16px;
    }
    input:focus { outline: none; border-color: #1976d2; box-shadow: 0 0 0 3px rgba(25, 118, 210, 0.15); }
    button {
      width: 100%;
      padding: 11px 16px;
      background: #1976d2;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    button:hover { background: #1565c0; }
    .error {
      background: #fef2f2;
      border: 1px solid #fecaca;
      color: #b91c1c;
      padding: 10px 12px;
      border-radius: 8px;
      font-size: 13px;
      margin-bottom: 16px;
    }
  </style>
</head>
<body>
  <main class="card">
    <h1>HRMS API Documentation</h1>
    <p class="sub">Sign in with your HRMS Admin or Developer account to access Swagger UI.</p>
    ${errorBlock}
    <form method="POST" action="/api-docs/login" autocomplete="on">
      <label for="username">Username</label>
      <input id="username" name="username" type="text" required autocomplete="username" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required autocomplete="current-password" />
      <button type="submit">Sign In</button>
    </form>
  </main>
</body>
</html>`;
}

function renderForbiddenHtml(username, role) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>403 Forbidden - HRMS API Documentation</title>
  <style>
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f3f6fb; color: #1e293b; padding: 16px;
    }
    .card {
      max-width: 440px; width: 100%; background: #fff; border: 1px solid #e2e8f0;
      border-radius: 12px; padding: 28px; box-shadow: 0 10px 25px rgba(15, 23, 42, 0.08);
    }
    h1 { margin: 0 0 8px; font-size: 20px; color: #b91c1c; }
    p { margin: 0 0 18px; font-size: 14px; color: #475569; line-height: 1.5; }
    a {
      display: inline-block; padding: 9px 14px; background: #1976d2; color: #fff;
      text-decoration: none; border-radius: 8px; font-size: 13px; font-weight: 600;
    }
  </style>
</head>
<body>
  <main class="card">
    <h1>403 - Access Denied</h1>
    <p>Signed in as <strong>${escapeHtml(username)}</strong> (role: <strong>${escapeHtml(role)}</strong>). Only <strong>Admin</strong> or <strong>Developer</strong> accounts are authorized to view API documentation.</p>
    <a href="/api-docs/logout">Sign in with another account</a>
  </main>
</body>
</html>`;
}

/**
 * Security headers applied to all Swagger documentation and login routes.
 */
function swaggerSecurityHeaders(req, res, next) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("X-XSS-Protection", "0");

    if (req.path === "/api-docs/login") {
        res.setHeader(
            "Content-Security-Policy",
            "default-src 'self'; style-src 'self' 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"
        );
    }
    next();
}

/**
 * Look up the current user and role from the database so revoked/demoted users
 * cannot continue accessing Swagger with an existing token.
 * @param {number|string} userId
 * @returns {Promise<Object|null>}
 */
async function fetchUserById(userId) {
    let conn = null;
    try {
        conn = await db();
        const [rows] = await conn.query(
            "SELECT id, username, role FROM users WHERE id = ? LIMIT 1",
            [userId]
        );
        return rows.length ? rows[0] : null;
    } finally {
        if (conn) await conn.end();
    }
}

/**
 * Authentication and authorization middleware for all Swagger endpoints.
 * Never disabled by NODE_ENV or other environment variables.
 */
async function swaggerAuth(req, res, next) {
    const { token, source } = extractSwaggerToken(req);

    if (!token) {
        console.warn(`[SWAGGER-AUTH] Unauthenticated access attempt: ${req.method} ${req.originalUrl} from ${req.ip}`);
        if (isHtmlNavigation(req) && req.method === "GET") {
            return res.redirect(302, "/api-docs/login");
        }
        return res.status(401).json({ error: "Authentication required" });
    }

    let decoded;
    try {
        decoded = verifyAccessToken(token);
    } catch (error) {
        if (source === "cookie") {
            clearSwaggerCookie(req, res);
        }
        console.warn(`[SWAGGER-AUTH] Rejected token (${error.name}) on ${req.method} ${req.originalUrl} from ${req.ip}`);
        if (error.name === "TokenExpiredError") {
            return res.status(401).json({ error: "Token expired", expiredAt: error.expiredAt });
        }
        return res.status(401).json({ error: "Invalid token" });
    }

    try {
        const dbUser = await fetchUserById(decoded.id);
        if (!dbUser || !dbUser.role) {
            if (source === "cookie") {
                clearSwaggerCookie(req, res);
            }
            console.warn(`[SWAGGER-AUTH] Unknown user id ${decoded.id} on ${req.method} ${req.originalUrl} from ${req.ip}`);
            return res.status(401).json({ error: "Invalid token" });
        }

        const normalizedRole = String(dbUser.role).toLowerCase().trim();
        if (!SWAGGER_ALLOWED_ROLES.includes(normalizedRole)) {
            console.warn(
                `[SWAGGER-AUTH] Forbidden access attempt by user ${dbUser.id} (role: ${dbUser.role}) on ${req.method} ${req.originalUrl} from ${req.ip}`
            );
            if (isHtmlNavigation(req)) {
                return res.status(403).type("html").send(renderForbiddenHtml(dbUser.username, dbUser.role));
            }
            return res.status(403).json({
                error: "Access denied. Admin or Developer role required.",
            });
        }

        req.user = {
            id: dbUser.id,
            username: dbUser.username,
            role: dbUser.role,
        };
        return next();
    } catch (error) {
        console.error("[SWAGGER-AUTH] Authorization check failed:", error.message);
        return res.status(500).json({ error: "Authorization check failed" });
    }
}

/**
 * GET /api-docs/login
 */
async function renderSwaggerLogin(req, res) {
    const { token } = extractSwaggerToken(req);
    if (token) {
        try {
            const decoded = verifyAccessToken(token);
            const dbUser = await fetchUserById(decoded.id);
            if (dbUser && SWAGGER_ALLOWED_ROLES.includes(String(dbUser.role || "").toLowerCase().trim())) {
                return res.redirect(302, "/api-docs/");
            }
        } catch {
            clearSwaggerCookie(req, res);
        }
    }
    return res.status(200).type("html").send(renderLoginHtml());
}

/**
 * POST /api-docs/login
 * Authenticates against the existing HRMS users table and issues an HttpOnly JWT cookie.
 */
async function handleSwaggerLogin(req, res) {
    const wantsJson = Boolean(req.is("application/json") || (req.headers.accept && req.headers.accept.includes("application/json") && !req.headers.accept.includes("text/html")));
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!username || !password) {
        if (wantsJson) {
            return res.status(400).json({ error: "Username and password are required" });
        }
        return res.status(400).type("html").send(renderLoginHtml("Username and password are required."));
    }

    let conn = null;
    try {
        conn = await db();
        const [rows] = await conn.query(
            "SELECT id, username, password_hash, role FROM users WHERE username = ? LIMIT 1",
            [username]
        );

        if (!rows.length) {
            if (req.rateLimit) req.rateLimit.recordFailure();
            console.warn(`[SWAGGER-AUTH] Failed Swagger login attempt for unknown username "${username}" from ${req.ip}`);
            if (wantsJson) {
                return res.status(401).json({ error: "Invalid credentials" });
            }
            return res.status(401).type("html").send(renderLoginHtml("Invalid username or password."));
        }

        const user = rows[0];
        const passwordMatch = await bcrypt.compare(password, user.password_hash);
        if (!passwordMatch) {
            if (req.rateLimit) req.rateLimit.recordFailure();
            console.warn(`[SWAGGER-AUTH] Failed Swagger login attempt (bad password) for user ${user.id} from ${req.ip}`);
            if (wantsJson) {
                return res.status(401).json({ error: "Invalid credentials" });
            }
            return res.status(401).type("html").send(renderLoginHtml("Invalid username or password."));
        }

        const normalizedRole = String(user.role || "").toLowerCase().trim();
        if (!SWAGGER_ALLOWED_ROLES.includes(normalizedRole)) {
            console.warn(
                `[SWAGGER-AUTH] Unauthorized Swagger login attempt by user ${user.id} (role: ${user.role}) from ${req.ip}`
            );
            if (wantsJson) {
                return res.status(403).json({ error: "Access denied. Admin or Developer role required." });
            }
            return res.status(403).type("html").send(renderForbiddenHtml(user.username, user.role));
        }

        if (req.rateLimit) req.rateLimit.reset();

        const token = jwt.sign(
            { id: user.id, role: user.role, type: "access" },
            JWT_SECRET,
            getJwtSignOptions(JWT_EXPIRES_IN)
        );
        setSwaggerCookie(req, res, token);

        if (wantsJson) {
            return res.status(200).json({
                message: "Authenticated",
                user: { id: user.id, username: user.username, role: user.role },
            });
        }
        return res.redirect(302, "/api-docs/");
    } catch (error) {
        console.error("[SWAGGER-AUTH] Swagger login error:", error.message);
        if (wantsJson) {
            return res.status(500).json({ error: "Authentication failed" });
        }
        return res.status(500).type("html").send(renderLoginHtml("An error occurred while signing in. Please try again."));
    } finally {
        if (conn) await conn.end();
    }
}

/**
 * GET/POST /api-docs/logout
 */
function handleSwaggerLogout(req, res) {
    clearSwaggerCookie(req, res);
    if (req.headers.accept && req.headers.accept.includes("application/json") && !req.headers.accept.includes("text/html")) {
        return res.status(200).json({ message: "Logged out" });
    }
    return res.redirect(302, "/api-docs/login");
}

module.exports = {
    SWAGGER_ALLOWED_ROLES,
    SWAGGER_COOKIE_NAME,
    swaggerSecurityHeaders,
    swaggerAuth,
    renderSwaggerLogin,
    handleSwaggerLogin,
    handleSwaggerLogout,
    renderLoginHtml,
};
