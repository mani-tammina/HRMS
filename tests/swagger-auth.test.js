require("dotenv").config();
const assert = require("assert");
const http = require("http");
const { spawn } = require("child_process");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const { db } = require("../config/database");
const { JWT_SECRET, getJwtSignOptions } = require("../config/constants");

const TEST_PORT = 4399;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

function request(path, { method = "GET", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${BASE_URL}${path}`,
      { method, headers },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-JSON response
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text,
            json,
          });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function waitForServer(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await request("/api/health");
      if (res.status === 200) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Server failed to start within timeout");
}

async function runUnitTestForDeveloperRole() {
  const { swaggerAuth } = require("../middleware/swagger-auth");
  const { verifyAccessToken } = require("../middleware/auth");

  // Verify verifyAccessToken accepts a valid developer JWT
  const devToken = jwt.sign(
    { id: 999999, role: "developer", type: "access" },
    JWT_SECRET,
    getJwtSignOptions("1h")
  );
  const decoded = verifyAccessToken(devToken);
  assert.strictEqual(decoded.role, "developer");

  // Test swaggerAuth middleware directly with mocked DB module
  const dbModulePath = require.resolve("../config/database");
  const swaggerAuthPath = require.resolve("../middleware/swagger-auth");
  const originalDbExports = require.cache[dbModulePath].exports;

  try {
    require.cache[dbModulePath].exports = {
      ...originalDbExports,
      db: async () => ({
        query: async () => [[{ id: 999999, username: "dev_user", role: "developer" }]],
        end: async () => { },
      }),
    };
    delete require.cache[swaggerAuthPath];
    const { swaggerAuth: mockedSwaggerAuth } = require("../middleware/swagger-auth");

    let nextCalled = false;
    const req = {
      method: "GET",
      originalUrl: "/api-docs/",
      path: "/",
      ip: "127.0.0.1",
      headers: { authorization: `Bearer ${devToken}`, accept: "text/html" },
      query: {},
    };
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
      type() { return this; },
      send(payload) { this.body = payload; return this; },
      clearCookie() { },
    };

    await mockedSwaggerAuth(req, res, () => {
      nextCalled = true;
    });
    assert.strictEqual(nextCalled, true, "Developer role must be allowed by swaggerAuth");
    assert.strictEqual(req.user.role, "developer");
  } finally {
    require.cache[dbModulePath].exports = originalDbExports;
    delete require.cache[swaggerAuthPath];
  }
  console.log("PASS: Unit test - Developer role allowed (200)");
}

async function main() {
  await runUnitTestForDeveloperRole();

  let conn = await db();
  const testUsers = [];
  const tempPassword = "TestUser@12345";
  const passwordHash = await bcrypt.hash(tempPassword, 10);

  async function createTempUser(username, role) {
    const [result] = await conn.query(
      "INSERT INTO users (username, password_hash, role, full_name) VALUES (?, ?, ?, ?)",
      [username, passwordHash, role, `Test ${role}`]
    );
    testUsers.push(result.insertId);
    return { id: result.insertId, username, role };
  }

  const ts = Date.now();
  const adminUser = await createTempUser(`__test_admin_${ts}`, "admin");
  const empUser = await createTempUser(`__test_emp_${ts}`, "employee");
  const hrUser = await createTempUser(`__test_hr_${ts}`, "hr");
  await conn.end();
  conn = null;

  const serverProc = spawn("node", ["server.js"], {
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      NODE_ENV: "production",
      ENABLE_BIOMETRIC_SYNC: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForServer();

    // Helper to login via existing HRMS /api/auth/login
    async function hrmsLogin(username, password) {
      const res = await request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      assert.strictEqual(res.status, 200, `HRMS login failed for ${username}: ${res.text}`);
      assert.ok(res.json && res.json.token, "HRMS login must return JWT token");
      return res.json.token;
    }

    const adminToken = await hrmsLogin(adminUser.username, tempPassword);
    const empToken = await hrmsLogin(empUser.username, tempPassword);
    const hrToken = await hrmsLogin(hrUser.username, tempPassword);
    const expiredToken = jwt.sign(
      { id: adminUser.id, role: "admin", type: "access" },
      JWT_SECRET,
      { expiresIn: -10 }
    );

    // 1. Open Swagger without login (API client -> 401; Browser HTML -> 302 redirect to /api-docs/login)
    const noAuthApi = await request("/api-docs/");
    assert.strictEqual(noAuthApi.status, 401);
    assert.strictEqual(noAuthApi.headers["x-content-type-options"], "nosniff");
    assert.strictEqual(noAuthApi.headers["x-frame-options"], "DENY");
    console.log("PASS: Open Swagger without login (API client) -> 401 + security headers");

    const noAuthBrowser = await request("/api-docs/", {
      headers: { Accept: "text/html" },
    });
    assert.strictEqual(noAuthBrowser.status, 302);
    assert.strictEqual(noAuthBrowser.headers.location, "/api-docs/login");
    console.log("PASS: Open Swagger without login (Browser) -> 302 redirect to /api-docs/login");

    // 2. Open Swagger with invalid token -> 401
    const invalidTokRes = await request("/api-docs/", {
      headers: { Authorization: "Bearer invalid.jwt.token" },
    });
    assert.strictEqual(invalidTokRes.status, 401);
    console.log("PASS: Open Swagger with invalid token -> 401");

    // 3. Open Swagger with expired token -> 401
    const expiredTokRes = await request("/api-docs/", {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    assert.strictEqual(expiredTokRes.status, 401);
    console.log("PASS: Open Swagger with expired token -> 401");

    // 4. Open Swagger as Employee -> 403
    const empRes = await request("/api-docs/", {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    assert.strictEqual(empRes.status, 403);
    console.log("PASS: Open Swagger as Employee -> 403");

    // 5. Open Swagger as unauthorized user (HR) -> 403
    const hrRes = await request("/api-docs/", {
      headers: { Authorization: `Bearer ${hrToken}` },
    });
    assert.strictEqual(hrRes.status, 403);
    console.log("PASS: Open Swagger as unauthorized user (HR) -> 403");

    // 6. Open Swagger as Admin -> 200
    const adminRes = await request("/api-docs/", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(adminRes.status, 200);
    assert.ok(adminRes.text.includes("swagger-ui"), "Swagger UI HTML should render for Admin");
    console.log("PASS: Open Swagger as Admin -> 200");

    // 7. Access Swagger static asset without auth -> 401, with Admin -> 200
    const assetNoAuth = await request("/api-docs/swagger-ui-init.js");
    assert.strictEqual(assetNoAuth.status, 401);
    const assetAdmin = await request("/api-docs/swagger-ui-init.js", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(assetAdmin.status, 200);
    console.log("PASS: Swagger static asset (/api-docs/*) protected -> 401 without auth, 200 for Admin");

    // 8. Access Swagger JSON without auth -> 401
    const jsonNoAuth = await request("/api-docs.json");
    assert.strictEqual(jsonNoAuth.status, 401);
    assert.strictEqual(jsonNoAuth.headers["access-control-allow-origin"], undefined);
    console.log("PASS: Access Swagger JSON without auth -> 401");

    // 9. Access Swagger JSON as Employee -> 403
    const jsonEmp = await request("/api-docs.json", {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    assert.strictEqual(jsonEmp.status, 403);
    console.log("PASS: Access Swagger JSON as Employee -> 403");

    // 10. Access Swagger JSON as Admin -> 200
    const jsonAdmin = await request("/api-docs.json", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(jsonAdmin.status, 200);
    assert.strictEqual(jsonAdmin.json.openapi, "3.0.0");
    console.log("PASS: Access Swagger JSON as Admin -> 200");

    // 11. Alternative doc routes protected
    const yamlNoAuth = await request("/api-docs.yaml");
    assert.strictEqual(yamlNoAuth.status, 401);
    console.log("PASS: Alternative doc route (/api-docs.yaml) without auth -> 401");

    // 12. Browser cookie login flow on /api-docs/login
    const formLoginAdmin = await request("/api-docs/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "text/html",
      },
      body: new URLSearchParams({ username: adminUser.username, password: tempPassword }).toString(),
    });
    assert.strictEqual(formLoginAdmin.status, 302);
    assert.strictEqual(formLoginAdmin.headers.location, "/api-docs/");
    const setCookie = formLoginAdmin.headers["set-cookie"]?.[0] || "";
    assert.ok(setCookie.includes("HttpOnly"), "Swagger cookie must be HttpOnly");
    const cookiePair = setCookie.split(";")[0];

    const docsWithCookie = await request("/api-docs/", {
      headers: { Cookie: cookiePair, Accept: "text/html" },
    });
    assert.strictEqual(docsWithCookie.status, 200);
    assert.ok(docsWithCookie.text.includes("/api-docs/swagger-logout.js"), "Swagger UI should include logout script");
    console.log("PASS: Swagger login form sets HttpOnly cookie and grants Admin access -> 200");

    const logoutJsNoAuth = await request("/api-docs/swagger-logout.js");
    assert.strictEqual(logoutJsNoAuth.status, 401);
    const logoutJsAdmin = await request("/api-docs/swagger-logout.js", {
      headers: { Cookie: cookiePair },
    });
    assert.strictEqual(logoutJsAdmin.status, 200);
    assert.ok(logoutJsAdmin.text.includes("/api-docs/logout"));

    const logoutRes = await request("/api-docs/logout", {
      headers: { Cookie: cookiePair, Accept: "text/html" },
    });
    assert.strictEqual(logoutRes.status, 302);
    assert.strictEqual(logoutRes.headers.location, "/api-docs/login");
    const clearedCookie = logoutRes.headers["set-cookie"]?.[0] || "";
    assert.ok(clearedCookie.includes("hrms_swagger_token=;"), "Logout must clear hrms_swagger_token cookie");
    console.log("PASS: Swagger logout script & /api-docs/logout clear cookie and redirect to login");

    // Employee login on /api-docs/login -> 403 and no cookie
    const formLoginEmp = await request("/api-docs/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "text/html",
      },
      body: new URLSearchParams({ username: empUser.username, password: tempPassword }).toString(),
    });
    assert.strictEqual(formLoginEmp.status, 403);
    assert.strictEqual(formLoginEmp.headers["set-cookie"], undefined);
    console.log("PASS: Employee login on /api-docs/login -> 403 without cookie");

    // 13. Rate limiting on failed /api-docs/login attempts -> 429
    for (let i = 0; i < 5; i++) {
      const failRes = await request("/api-docs/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: adminUser.username, password: "wrong-password" }),
      });
      assert.strictEqual(failRes.status, 401);
    }
    const rateLimitedRes = await request("/api-docs/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: adminUser.username, password: "wrong-password" }),
    });
    assert.strictEqual(rateLimitedRes.status, 429);
    console.log("PASS: Login rate limiting blocks brute-force after 5 failed attempts -> 429");

    // 14. Existing HRMS APIs still work
    const accessMatrixRes = await request("/api/access-matrix", {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    assert.strictEqual(accessMatrixRes.status, 200);
    console.log("PASS: Existing HRMS authenticated API (/api/access-matrix) works -> 200");

    console.log("\nALL SWAGGER AUTHENTICATION & AUTHORIZATION TESTS PASSED!");
  } finally {
    serverProc.kill("SIGTERM");
    if (testUsers.length) {
      const cleanupConn = await db();
      await cleanupConn.query("DELETE FROM user_auth_tokens WHERE user_id IN (?)", [testUsers]);
      await cleanupConn.query("DELETE FROM users WHERE id IN (?)", [testUsers]);
      await cleanupConn.end();
    }
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
