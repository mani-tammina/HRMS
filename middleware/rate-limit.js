const {
    MAX_LOGIN_ATTEMPTS,
    LOGIN_RATE_LIMIT_WINDOW_MS,
} = require("../config/constants");

/**
 * In-memory failed-login rate limiter.
 * Tracks only failed attempts so legitimate users are never blocked on normal logins.
 *
 * @param {Object} [options]
 * @param {string} [options.keyPrefix='login']
 * @param {number} [options.maxAttempts]
 * @param {number} [options.windowMs]
 * @returns {Function} Express middleware
 */
function createLoginRateLimiter(options = {}) {
    const keyPrefix = options.keyPrefix || "login";
    const maxAttempts = options.maxAttempts || MAX_LOGIN_ATTEMPTS || 5;
    const windowMs = options.windowMs || LOGIN_RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000;
    const attempts = new Map();

    // Periodically purge expired entries to avoid unbounded memory growth
    const cleanupTimer = setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of attempts.entries()) {
            if (now >= entry.resetAt) {
                attempts.delete(key);
            }
        }
    }, Math.min(windowMs, 5 * 60 * 1000));

    if (typeof cleanupTimer.unref === "function") {
        cleanupTimer.unref();
    }

    return (req, res, next) => {
        const ip = req.ip || req.connection?.remoteAddress || "unknown";
        const username =
            req.body && typeof req.body.username === "string"
                ? req.body.username.trim().toLowerCase()
                : "";
        const key = `${keyPrefix}:${ip}:${username}`;
        const now = Date.now();
        const existing = attempts.get(key);

        if (existing && now >= existing.resetAt) {
            attempts.delete(key);
        }

        const current = attempts.get(key);
        if (current && current.count >= maxAttempts && now < current.resetAt) {
            const retryAfterSec = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
            res.setHeader("Retry-After", String(retryAfterSec));
            console.warn(`[RATE-LIMIT] Blocked ${keyPrefix} attempt from ${ip} (retry after ${retryAfterSec}s)`);

            const wantsHtml =
                Boolean(req.headers.accept && req.headers.accept.includes("text/html")) &&
                !req.is("application/json");
            if (wantsHtml && typeof options.onHtmlRateLimited === "function") {
                return options.onHtmlRateLimited(req, res, retryAfterSec);
            }
            return res.status(429).json({
                error: "Too many failed login attempts. Please try again later.",
                retryAfterSeconds: retryAfterSec,
            });
        }

        req.rateLimit = {
            recordFailure: () => {
                const entry = attempts.get(key);
                const t = Date.now();
                if (!entry || t >= entry.resetAt) {
                    attempts.set(key, { count: 1, resetAt: t + windowMs });
                } else {
                    entry.count += 1;
                }
            },
            reset: () => {
                attempts.delete(key);
            },
        };

        next();
    };
}

module.exports = {
    createLoginRateLimiter,
};
