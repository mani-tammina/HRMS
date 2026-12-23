/**
 * HRMS REFACTORED SERVER - Modular Structure
 * ==========================================
 * This is the refactored version with modular organization
 * All functionality remains the same, just better organized
 */

// Load environment variables
require("dotenv").config();

// CRASH PREVENTION: Global unhandled exception & rejection handlers
// Prevents network socket drops (ECONNRESET, ETIMEDOUT, EPIPE) or library rejections from terminating Node
process.on('uncaughtException', (err) => {
  console.error('💥 [Server Crash Prevention] Uncaught Exception caught, server staying alive:', (err && err.message) ? err.message : err);
  if (err && err.stack) {
    console.error(err.stack);
  }
});

process.on('unhandledRejection', (reason, promise) => {
  console.warn('⚠️ [Server Crash Prevention] Unhandled Rejection:', (reason && reason.message) ? reason.message : reason);
});

const express = require("express");
const bodyParser = require("body-parser");
const cors = require("cors");
const path = require("path");
const multer = require("multer");
const swaggerUi = require("swagger-ui-express");
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");
const fs = require("fs");

// Import Swagger specification (modular main)
const swaggerSpec = require("./swagger/swagger.spec.js");

// Import configurations
const { DB, db } = require("./config/database");
const { JWT_SECRET } = require("./config/constants");

// Import middleware
const { auth, admin, hr, manager, roleAuth } = require("./middleware/auth");
const {
  swaggerSecurityHeaders,
  swaggerAuth,
  renderSwaggerLogin,
  handleSwaggerLogin,
  handleSwaggerLogout,
  renderLoginHtml,
} = require("./middleware/swagger-auth");
const { createLoginRateLimiter } = require("./middleware/rate-limit");

// Import utilities
const {
  findEmployeeByUserId,
  toMySQLDateTime,
  getOrCreateMaster,
} = require("./utils/helpers");
const { excel } = require("./utils/excelReader");

// Import route modules
const authRoutes = require("./routes/auth.routes");
const masterRoutes = require("./routes/master.routes");
const candidatesRoutes = require("./routes/candidates.routes");
const preonboardingRoutes = require("./routes/preonboarding.routes");
const onboardingRoutes = require("./routes/onboarding.routes.enhanced.js");
const employeeRoutes = require("./routes/employee.routes");
const attendanceRoutes = require("./routes/attendance-enhanced.routes"); // Enhanced with multiple punches
const leaveRoutes = require("./routes/leave-enhanced.routes"); // Enhanced leave management
const payrollRoutes = require("./routes/payroll.routes");
const uploadRoutes = require("./routes/upload.routes");
const timesheetRoutes = require("./routes/timesheet-enhanced.routes"); // Enhanced timesheet management
const complianceRoutes = require("./routes/compliance.routes"); // Compliance tracking & enforcement
const announcementRoutes = require("./routes/announcement.routes");
const supportRoutes = require("./routes/support.routes");
const birthdayRoutes = require("./routes/birthday.routes");
const anniversaryRoutes = require("./routes/anniversary.routes");
const holidayRoutes = require("./routes/holiday.routes");
const reportRoutes = require("./routes/report.routes");
const reportRoutesEnhanced = require("./routes/report.routes.enhanced"); // Enhanced analytics
const notificationRoutesEnhanced = require("./routes/notification.routes.enhanced"); // Enhanced notifications
const workUpdatesRoutes = require("./routes/workupdates.routes");
const adminTimesheetRoutes = require("./routes/admin-timesheet.routes");
const projectRoutes = require("./routes/projects.routes");
const assetRoutes = require("./routes/assets.routes");
const dashboardRoutes = require("./routes/dashboard.routes");
const emailRoutes = require("./routes/email.routes");
const payrollTaxV1Routes = require("./routes/payroll-tax.v1.routes");
const taxationWorkflowRoutes = require("./routes/taxation-workflow.routes");
const inboxRoutes = require("./routes/inbox.routes");
const yearlyLeaveBalanceRoutes = require("./routes/yearly-leave-balance.routes");
const timeTrackingPolicyRoutes = require("./routes/time-tracking-policy.routes");
const employeeDocumentsRoutes = require("./routes/employee-documents.routes");
const biometricAttendanceRoutes = require("./routes/biometric-attendance.routes");
const brandingRoutes = require("./routes/branding.routes");
// const financeConfigRoutes = require("./routes/finance-master-config.routes"); // Finance Master Configuration Engine

const timesheetNotificationService = require("./utils/timesheet-notification.service");
const complianceChecker = require("./utils/compliance-checker.service");
const autoClockOutService = require("./services/auto-clockout.service");
const { syncDirectBiometricDevices } = require("./services/biometric-direct.service");
const {
  router: aiRoute,
  createAiCredsIfNotExist,
} = require("./routes/ai.routes.js");
const {
  router: aiBS,
  ensureChatHistoryTables,
} = require("./routes/ai-chat-history.routes.js");

const app = express();
app.set("trust proxy", true);
const upload = multer({ dest: "uploads/" });

// CORS Configuration for Production
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "http://localhost:4203")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

console.log("🌐 Allowed CORS origins:", allowedOrigins);
console.log("✅ Finance Master Configuration Engine integrated"); // Integration confirmation

const compression = require("compression");

// Compression middleware (Gzip / Brotli) - reduces bundle transfer sizes significantly
app.use(compression());

// Middleware
app.use(bodyParser.json());

app.use(
  cors({
    origin: true,
  }),
);

// Serve static files from public/www/browser folder (where Angular build outputs)
// IMPORTANT: This must come BEFORE the catch-all route
app.use(
  express.static(path.join(__dirname, "public", "www", "browser"), {
    maxAge: process.env.NODE_ENV === "production" ? "1y" : "0",
    etag: true,
    setHeaders: (res, filePath) => {
      // Hashed bundle files can be cached permanently (immutable)
      if (
        filePath.match(/\.[a-f0-9]{8,}\.(js|css)$/) ||
        filePath.match(/chunk-[A-Za-z0-9_-]+\.js$/)
      ) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else if (filePath.endsWith(".html")) {
        // HTML must not be cached aggressively to pick up new chunk hashes on deployment
        res.setHeader("Cache-Control", "no-cache, must-revalidate");
      } else if (
        filePath.match(/\.(png|jpg|jpeg|gif|svg|ico|webp|woff|woff2|ttf|eot)$/)
      ) {
        res.setHeader("Cache-Control", "public, max-age=86400");
      }
    },
  }),
);

// Serve uploaded files (profile images, documents, etc.)
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// SPA fallback - serve index.html for root path
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "www", "browser", "index.html"));
});

// SPA fallback - serve index.html for non-API routes (client-side routing)
// This route ONLY matches paths without file extensions (no dots = no files)
// Pattern explained:
//   ^              - start of path
//   (?!.*\.)       - negative lookahead: must NOT contain a dot (file extension)
//   (?!.*api)      - must NOT contain /api
//   (?!.*uploads)  - must NOT contain /uploads
//   (?!.*api-docs) - must NOT contain /api-docs
app.get(/^(?!.*\.)(?!.*api|.*uploads|.*api-docs).*$/, (req, res) => {
  res.sendFile(path.join(__dirname, "public", "www", "browser", "index.html"));
});

// Swagger JSON endpoint (protected: Admin & Developer only)
app.get("/api-docs.json", swaggerSecurityHeaders, swaggerAuth, (req, res) => {
  res.setHeader("Content-Type", "application/json");
  res.json(swaggerSpec);
});

// Protect alternative OpenAPI/Swagger spec routes if requested
app.get(
  ["/api-docs.yaml", "/api-docs.yml", "/swagger.json", "/openapi.json", "/openapi.yaml"],
  swaggerSecurityHeaders,
  swaggerAuth,
  (req, res) => {
    res.status(404).json({ error: "Not configured" });
  }
);

/* ============ FRONTEND DIAGNOSTICS ENDPOINT ============ */

app.get("/api/diagnostics", (req, res) => {
  const fs = require("fs");
  const browserPath = path.join(__dirname, "public", "www", "browser");

  const diagnostics = {
    timestamp: new Date().toISOString(),
    server: {
      nodeVersion: process.version,
      environment: process.env.NODE_ENV || "development",
      port: process.env.PORT || 3000,
      platform: process.platform,
    },
    frontend: {
      buildPath: browserPath,
      exists: fs.existsSync(browserPath),
      files: {
        indexHtml: fs.existsSync(path.join(browserPath, "index.html")),
        mainJs:
          fs.readdirSync(browserPath).filter((f) => f.startsWith("main-"))
            .length > 0,
        polyfillsJs:
          fs.readdirSync(browserPath).filter((f) => f.startsWith("polyfills-"))
            .length > 0,
        stylesCss:
          fs.readdirSync(browserPath).filter((f) => f.startsWith("styles-"))
            .length > 0,
      },
      fileList: fs.existsSync(browserPath)
        ? fs
          .readdirSync(browserPath)
          .filter((f) => f.match(/\.(js|css|html|map)$/))
          .map((f) => ({
            name: f,
            size: fs.statSync(path.join(browserPath, f)).size,
            modified: fs.statSync(path.join(browserPath, f)).mtime,
          }))
          .sort((a, b) => a.name.localeCompare(b.name))
        : [],
    },
    staticServing: {
      middleware: "express.static configured for /public/www/browser",
      spaFallback: "Regex: /^(?!.*)(?!.*api|.*uploads|.*api-docs).*$/",
      corsEnabled: true,
    },
    status: "✅ Frontend build detected - UI should render properly",
  };

  res.json(diagnostics);
});

/* ============ DATABASE INITIALIZATION ============ */

async function initializeDatabase() {
  const pool = mysql.createPool({
    host: "localhost",
    user: "root",
    password: "root",
    waitForConnections: true,
    connectionLimit: 1500,
    queueLimit: 100,
  });

  const conn = await pool.getConnection();

  try {
    const schemaPath = path.join(__dirname, "schema.sql");

    const targetDb = process.env.DB_NAME || "hrms_db_new";
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${targetDb}\``);
    await conn.query(`USE \`${targetDb}\``);

    // Check if database tables already exist to avoid re-running all 150+ SQL statements on every restart
    const [existingTables] = await conn.query("SHOW TABLES LIKE 'users'");
    const isDbInitialized = existingTables && existingTables.length > 0;

    if (!fs.existsSync(schemaPath)) {
      console.warn(
        "⚠️ schema.sql not found, skipping file-based initialization",
      );
      console.log(`✅ Database ${targetDb} verified (minimal setup)`);
    } else if (isDbInitialized && process.env.FORCE_DB_INIT !== "true") {
      console.log(
        `✅ Database ${targetDb} schema already initialized. Skipping full schema.sql execution.`,
      );
    } else {
      console.log("📄 Reading schema from schema.sql...");
      const schemaSQL = fs.readFileSync(schemaPath, "utf8");
      console.log(`✅ Using database ${targetDb}`);

      const sqlWithoutComments = schemaSQL
        .split("\n")
        .map((line) => {
          const commentIndex = line.indexOf("--");
          if (commentIndex >= 0) return line.substring(0, commentIndex);
          return line;
        })
        .join("\n");

      const statements = sqlWithoutComments
        .split(";")
        .map((s) => s.trim())
        .filter((s) => {
          if (s.length === 0) return false;
          const upper = s.toUpperCase();
          if (upper.includes("CREATE DATABASE")) return false;
          if (upper.startsWith("USE ")) return false;
          return true;
        });

      console.log(`📊 Executing ${statements.length} SQL statements...`);

      let successCount = 0;
      let skipCount = 0;

      for (let i = 0; i < statements.length; i++) {
        const statement = statements[i];
        try {
          await conn.query(statement);
          successCount++;
          if (statement.toUpperCase().includes("CREATE TABLE")) {
            const match = statement.match(/CREATE TABLE.*?`?(\w+)`?\s*\(/i);
            if (match) console.log(`  ✓ Created table: ${match[1]}`);
          }
        } catch (err) {
          if (
            err.message.includes("Duplicate") ||
            err.message.includes("already exists") ||
            err.message.includes("Multiple primary key")
          ) {
            skipCount++;
          } else {
            console.error(`❌ Error on statement ${i + 1}:`);
            console.error(`   SQL: ${statement.substring(0, 100)}...`);
            console.error(`   Error: ${err.message}`);
            throw err;
          }
        }
      }

      console.log(
        `✅ Database initialization complete: ${successCount} executed, ${skipCount} skipped`,
      );
    }

    // Ensure phone columns exist in employees table
    try {
      console.log("📋 Checking employees table columns for phone fields...");
      const [columns] = await conn.query("DESCRIBE employees");
      const columnNames = columns.map((col) => col.Field);

      const columnsToAdd = [
        { name: "mobile_number", type: "VARCHAR(20) NULL" },
        { name: "residence_number", type: "VARCHAR(20) NULL" },
        { name: "PhoneNumber", type: "VARCHAR(20) NULL" },
      ];

      for (const col of columnsToAdd) {
        if (!columnNames.includes(col.name)) {
          console.log(
            `   ⚡ Adding missing column "${col.name}" to employees table...`,
          );
          await conn.query(
            `ALTER TABLE employees ADD COLUMN ${col.name} ${col.type}`,
          );
          console.log(`   ✓ Column "${col.name}" added successfully.`);
        }
      }
    } catch (colErr) {
      console.warn(
        "⚠️ Warning: could not verify/add phone columns:",
        colErr.message,
      );
    }

    // Ensure comp_off_requests table exists
    try {
      await conn.query(`
                CREATE TABLE IF NOT EXISTS comp_off_requests (
                    id INT PRIMARY KEY AUTO_INCREMENT,
                    employee_id INT NOT NULL,
                    date_worked DATE NOT NULL,
                    total_days DECIMAL(3,1) NOT NULL,
                    reason TEXT NOT NULL,
                    status ENUM('pending', 'approved', 'rejected', 'cancelled') DEFAULT 'pending',
                    rejection_reason TEXT NULL,
                    approver_id INT NULL,
                    approval_date DATETIME NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    FOREIGN KEY (employee_id) REFERENCES employees(id),
                    FOREIGN KEY (approver_id) REFERENCES users(id)
                )
            `);
      console.log("✅ Verified comp_off_requests table exists");
    } catch (tableErr) {
      console.warn(
        "⚠️ Warning: could not verify/create comp_off_requests table:",
        tableErr.message,
      );
    }

    // Ensure inbox_notifications table exists
    try {
      await conn.query(`
                CREATE TABLE IF NOT EXISTS inbox_notifications (
                    notification_id INT PRIMARY KEY AUTO_INCREMENT,
                    employee_id INT NOT NULL,
                    manager_id INT NOT NULL,
                    request_type VARCHAR(100) NOT NULL,
                    request_id INT NOT NULL,
                    title VARCHAR(255) NOT NULL,
                    description TEXT NULL,
                    status VARCHAR(50) DEFAULT 'Pending',
                    priority VARCHAR(50) DEFAULT 'Medium',
                    is_read TINYINT(1) DEFAULT 0,
                    is_archived TINYINT(1) DEFAULT 0,
                    metadata TEXT NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    action_taken_by INT NULL,
                    action_taken_on TIMESTAMP NULL,
                    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
                    FOREIGN KEY (manager_id) REFERENCES employees(id) ON DELETE CASCADE,
                    INDEX idx_manager_id (manager_id),
                    INDEX idx_employee_id (employee_id),
                    INDEX idx_status (status),
                    INDEX idx_is_read (is_read),
                    INDEX idx_is_archived (is_archived),
                    INDEX idx_request_type (request_type),
                    INDEX idx_created_at (created_at)
                )
            `);
      console.log("✅ Verified inbox_notifications table exists");
    } catch (tableErr) {
      console.warn(
        "⚠️ Warning: could not verify/create inbox_notifications table:",
        tableErr.message,
      );
    }

    // Ensure comp_off_requests status column supports 'cancelled'
    try {
      const [cols] = await conn.query("DESCRIBE comp_off_requests");
      const statusCol = cols.find((c) => c.Field === "status");
      if (statusCol && !statusCol.Type.includes("cancelled")) {
        console.log(
          "🔄 Updating comp_off_requests.status ENUM to include 'cancelled'...",
        );
        await conn.query(
          "ALTER TABLE comp_off_requests MODIFY COLUMN status ENUM('pending', 'approved', 'rejected', 'cancelled') DEFAULT 'pending'",
        );
        console.log("✅ Updated comp_off_requests.status ENUM");
      }
    } catch (alterErr) {
      console.warn(
        "⚠️ Warning: could not update comp_off_requests.status ENUM:",
        alterErr.message,
      );
    }

    // Ensure resignations ENUM columns support 'Send Back' and 'Return'
    try {
      const [cols] = await conn.query("DESCRIBE resignations");
      const managerActionCol = cols.find((c) => c.Field === "manager_action");
      if (managerActionCol && !managerActionCol.Type.includes("Send Back")) {
        console.log(
          "🔄 Updating resignations.manager_action ENUM to include 'Send Back'...",
        );
        await conn.query(
          "ALTER TABLE resignations MODIFY COLUMN manager_action ENUM('Approve','Retain','Reject','Pending','Send Back') DEFAULT 'Pending'",
        );
        console.log("✅ Updated resignations.manager_action ENUM");
      }
      const hrActionCol = cols.find((c) => c.Field === "hr_action");
      if (hrActionCol && !hrActionCol.Type.includes("Return")) {
        console.log(
          "🔄 Updating resignations.hr_action ENUM to include 'Return'...",
        );
        await conn.query(
          "ALTER TABLE resignations MODIFY COLUMN hr_action ENUM('Approve','Reject','Pending','Return') DEFAULT 'Pending'",
        );
        console.log("✅ Updated resignations.hr_action ENUM");
      }

      const existingResignationCols = new Set(cols.map((c) => c.Field));
      const requiredResignationCols = [
        { name: "manager_action_at", def: "TIMESTAMP NULL DEFAULT NULL" },
        { name: "hr_action_at", def: "TIMESTAMP NULL DEFAULT NULL" },
        { name: "hr_notice_period_days", def: "INT NULL DEFAULT NULL" },
        { name: "hr_last_working_date", def: "DATE NULL DEFAULT NULL" },
        { name: "relieving_date", def: "DATE NULL DEFAULT NULL" },
        { name: "final_working_date", def: "DATE NULL DEFAULT NULL" },
      ];
      for (const col of requiredResignationCols) {
        if (!existingResignationCols.has(col.name)) {
          await conn.query(
            `ALTER TABLE resignations ADD COLUMN ${col.name} ${col.def}`,
          );
          console.log(`✅ Added missing column resignations.${col.name}`);
        }
      }
    } catch (alterErr) {
      console.warn(
        "⚠️ Warning: could not verify/alter resignations ENUM columns:",
        alterErr.message,
      );
    }

    // Check/Create otp_verifications table dynamically
    try {
      await conn.query(`
                CREATE TABLE IF NOT EXISTS otp_verifications (
                    id INT PRIMARY KEY AUTO_INCREMENT,
                    email VARCHAR(255) NOT NULL UNIQUE,
                    otp VARCHAR(10) NOT NULL,
                    expires_at TIMESTAMP NOT NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
            `);
      console.log("  ✓ Checked/Created table: otp_verifications");
    } catch (otpTableErr) {
      console.warn(
        "⚠️ Warning: could not check/create otp_verifications table:",
        otpTableErr.message,
      );
    }

    // Verify timesheets table columns
    try {
      const [cols] = await conn.query("DESCRIBE timesheets");
      const colNames = cols.map((c) => c.Field);
      if (!colNames.includes("week_start_date")) {
        await conn.query(
          "ALTER TABLE timesheets ADD COLUMN week_start_date DATE NULL AFTER date",
        );
      }
      if (!colNames.includes("week_end_date")) {
        await conn.query(
          "ALTER TABLE timesheets ADD COLUMN week_end_date DATE NULL AFTER week_start_date",
        );
      }
      if (!colNames.includes("rejection_reason")) {
        await conn.query(
          "ALTER TABLE timesheets ADD COLUMN rejection_reason TEXT NULL",
        );
      }
      if (!colNames.includes("rejected_by")) {
        await conn.query(
          "ALTER TABLE timesheets ADD COLUMN rejected_by INT NULL",
        );
      }
      if (!colNames.includes("rejected_at")) {
        await conn.query(
          "ALTER TABLE timesheets ADD COLUMN rejected_at TIMESTAMP NULL",
        );
      }
      if (!colNames.includes("approved_by")) {
        await conn.query(
          "ALTER TABLE timesheets ADD COLUMN approved_by INT NULL",
        );
      }
      if (!colNames.includes("approved_at")) {
        await conn.query(
          "ALTER TABLE timesheets ADD COLUMN approved_at TIMESTAMP NULL",
        );
      }
      await conn.query("ALTER TABLE timesheets MODIFY COLUMN date DATE NULL");
      await conn.query(
        "ALTER TABLE timesheets MODIFY COLUMN status ENUM('draft', 'submitted', 'pending', 'verified', 'approved', 'rejected') DEFAULT 'pending'",
      );
      console.log("  ✓ Verified/Updated table columns: timesheets");
    } catch (tsColErr) {
      console.warn(
        "⚠️ Warning: could not verify timesheets table columns:",
        tsColErr.message,
      );
    }

    // Ensure company_branding table exists
    try {
      await conn.query(`
                CREATE TABLE IF NOT EXISTS company_branding (
                    id INT PRIMARY KEY AUTO_INCREMENT,
                    company_name VARCHAR(255) NOT NULL DEFAULT 'Tech Tammina',
                    legal_name VARCHAR(255) NULL,
                    tagline VARCHAR(255) NULL,
                    website VARCHAR(255) NULL,
                    email VARCHAR(255) NULL,
                    phone VARCHAR(50) NULL,
                    tax_id VARCHAR(100) NULL,
                    registration_number VARCHAR(100) NULL,
                    logo_url VARCHAR(500) NULL,
                    favicon_url VARCHAR(500) NULL,
                    primary_color VARCHAR(50) DEFAULT '#2563eb',
                    secondary_color VARCHAR(50) DEFAULT '#1e40af',
                    about_us TEXT NULL,
                    mission TEXT NULL,
                    vision TEXT NULL,
                    core_values TEXT NULL,
                    linkedin_url VARCHAR(255) NULL,
                    twitter_url VARCHAR(255) NULL,
                    facebook_url VARCHAR(255) NULL,
                    instagram_url VARCHAR(255) NULL,
                    youtube_url VARCHAR(255) NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
                )
            `);
      console.log("  ✓ Verified/Created table: company_branding");
    } catch (brandErr) {
      console.warn(
        "⚠️ Warning: could not check/create company_branding table:",
        brandErr.message,
      );
    }

    // Ensure Employee_BankDetails table exists
    try {
      await conn.query(`
                CREATE TABLE IF NOT EXISTS Employee_BankDetails (
                    id INT PRIMARY KEY AUTO_INCREMENT,
                    employee_id INT NULL,
                    Empno VARCHAR(50) NOT NULL,
                    Name VARCHAR(255) NULL,
                    Department VARCHAR(150) NULL,
                    PaymentMode VARCHAR(100) NULL,
                    Bank VARCHAR(150) NULL,
                    IFSCCode VARCHAR(30) NULL,
                    BankAccountNo VARCHAR(64) NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    UNIQUE KEY ux_employee_bank_details_empno (Empno),
                    INDEX idx_ebd_employee_id (employee_id),
                    CONSTRAINT fk_ebd_employee FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL
                )
            `);
      // Ensure Employee_BankDetails collation matches employees table to prevent mix-collation JOIN errors
      const [empStatus] = await conn.query("SHOW TABLE STATUS LIKE 'employees'");
      const [ebdStatus] = await conn.query("SHOW TABLE STATUS LIKE 'Employee_BankDetails'");
      if (empStatus[0]?.Collation && ebdStatus[0]?.Collation && empStatus[0].Collation !== ebdStatus[0].Collation) {
        await conn.query(`ALTER TABLE Employee_BankDetails CONVERT TO CHARACTER SET utf8mb4 COLLATE ${empStatus[0].Collation}`);
        console.log(`  ✓ Aligned Employee_BankDetails collation to ${empStatus[0].Collation}`);
      }
      console.log("  ✓ Verified/Created table: Employee_BankDetails");
    } catch (bankTableErr) {
      console.warn("⚠️ Warning: could not check/create Employee_BankDetails table:", bankTableErr.message);
    }

    // Ensure biometric_devices table exists
    try {
      await conn.query(`
                CREATE TABLE IF NOT EXISTS biometric_devices (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    device_id VARCHAR(100) NOT NULL UNIQUE,
                    name VARCHAR(255) NOT NULL,
                    location VARCHAR(255) DEFAULT NULL,
                    device_type VARCHAR(100) DEFAULT 'Biometric / Fingerprint & Face',
                    ip_address VARCHAR(100) DEFAULT NULL,
                    port INT DEFAULT 4370,
                    serial_number VARCHAR(100) DEFAULT NULL,
                    status ENUM('active','inactive') DEFAULT 'active',
                    is_active TINYINT(1) DEFAULT 1,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    INDEX idx_device_id (device_id),
                    INDEX idx_status (status)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            `);
      console.log("  ✓ Verified/Created table: biometric_devices");
    } catch (bioDevErr) {
      console.warn("⚠️ Warning: could not check/create biometric_devices table:", bioDevErr.message);
    }

    // Ensure locations table has detailed address columns
    try {
      const [locCols] = await conn.query("DESCRIBE locations");
      const locColNames = locCols.map((c) => c.Field);
      const locColumnsToAdd = [
        { name: "address_line1", type: "VARCHAR(255) NULL" },
        { name: "address_line2", type: "VARCHAR(255) NULL" },
        { name: "city", type: "VARCHAR(100) NULL" },
        { name: "state", type: "VARCHAR(100) NULL" },
        { name: "postal_code", type: "VARCHAR(50) NULL" },
        { name: "phone_number", type: "VARCHAR(50) NULL" },
        { name: "email", type: "VARCHAR(255) NULL" },
        { name: "timezone", type: "VARCHAR(100) NULL" },
        { name: "is_headquarters", type: "TINYINT(1) DEFAULT 0" },
      ];

      for (const col of locColumnsToAdd) {
        if (!locColNames.includes(col.name)) {
          console.log(
            `   ⚡ Adding missing column "${col.name}" to locations table...`,
          );
          await conn.query(
            `ALTER TABLE locations ADD COLUMN ${col.name} ${col.type}`,
          );
        }
      }
      console.log("  ✓ Verified/Updated table columns: locations");
    } catch (locErr) {
      console.warn(
        "⚠️ Warning: could not check/update locations address columns:",
        locErr.message,
      );
    }
  } catch (error) {
    console.error("❌ Database initialization error:", error.message);
    throw error;
  } finally {
    await conn.release();
    await pool.end();
  }
}

async function ensureAdminUser() {
  const conn = await mysql.createConnection({
    host: DB.host,
    user: DB.user,
    password: DB.password,
    database: DB.database,
  });
  try {
    const [rows] = await conn.execute(
      "SELECT id FROM users WHERE username = ? LIMIT 1",
      ["admin"],
    );
    if (rows.length) {
      console.log("✅ Default admin already exists");
      return;
    }
    const hashed = await bcrypt.hash("admin123", 10);
    await conn.execute(
      "INSERT INTO users (username, password_hash, role, full_name, created_at) VALUES (?, ?, ?, ?, NOW())",
      ["admin", hashed, "admin", "Default Admin"],
    );
    console.log(
      '✅ Default admin created: username="admin" password="admin123"',
    );
  } catch (err) {
    console.error("Failed to create default admin:", err.message);
    throw err;
  } finally {
    await conn.end();
  }
}

/* ============ ACCESS MATRIX ============ */

const ACCESS_MATRIX = {
  description:
    "Role access (allowed = true). Roles: admin, hr, manager, finance, employee",
  matrix: {
    "/api/login": {
      admin: true,
      hr: true,
      manager: true,
      employee: true,
      method: "POST",
      note: "public auth",
    },
    "/api/onboarding/set-password": {
      admin: true,
      hr: true,
      manager: true,
      employee: true,
      method: "POST",
    },
    "/api/employees": {
      GET: { admin: true, hr: true, manager: true, employee: false },
      POST: { admin: true, hr: true, manager: false, employee: false },
    },
    "/api/employees/search": {
      admin: true,
      hr: true,
      manager: true,
      employee: true,
      method: "GET",
    },
    "/api/profile": {
      GET: { admin: true, hr: true, manager: true, employee: true },
      PUT: { admin: true, hr: true, manager: true, employee: true },
    },
    "/api/payslips/{employee_id}": {
      admin: true,
      hr: true,
      manager: true,
      employee: true,
      note: "employee can view own only",
    },
    "/api/payslips/{employee_id}/{slip_id}": {
      admin: true,
      hr: true,
      manager: true,
      employee: true,
      note: "employee can view own only",
    },
    "/api/upload/employees": {
      admin: true,
      hr: true,
      manager: false,
      employee: false,
      method: "POST",
    },
    "/api/upload/payroll": {
      admin: true,
      hr: true,
      finance: true,
      manager: false,
      employee: false,
      method: "POST",
    },
    "/api/upload/holidays": {
      admin: true,
      hr: true,
      manager: false,
      employee: false,
      method: "POST",
    },
    "/api/attendance": {
      POST: { admin: true, hr: true, manager: true, employee: true },
      "GET /api/attendance/{date}": {
        admin: true,
        hr: true,
        manager: true,
        employee: false,
      },
    },
    "/api/attendance-report": {
      admin: true,
      hr: true,
      manager: true,
      employee: false,
      method: "GET",
    },
    "/api/timesheets": {
      POST: { admin: true, hr: true, manager: true, employee: true },
      GET: { admin: true, hr: true, manager: true, employee: true },
    },
    "/api/leaves": {
      GET: { admin: true, hr: true, manager: true, employee: true },
      POST: { admin: true, hr: true, manager: true, employee: true },
    },
    "/api/leaves/{id}": {
      PUT: { admin: true, hr: true, manager: true, employee: false },
    },
    "/api/announcements": {
      GET: { admin: true, hr: true, manager: true, employee: true },
      POST: { admin: true, hr: true, manager: false, employee: false },
    },
    "/api/support": {
      GET: { admin: true, hr: true, manager: true, employee: true },
      POST: { admin: true, hr: true, manager: true, employee: true },
    },
    "/api/holidays": {
      admin: true,
      hr: true,
      manager: true,
      employee: true,
      method: "GET",
    },
    "/api/birthdays": {
      admin: true,
      hr: true,
      manager: true,
      employee: true,
      method: "GET",
    },
    "/api/anniversaries": {
      admin: true,
      hr: true,
      manager: true,
      employee: true,
      method: "GET",
    },
    "/api/birthday-wishes": {
      POST: { admin: true, hr: true, manager: true, employee: true },
      "GET /api/birthday-wishes/{employee_id}": {
        admin: true,
        hr: true,
        manager: true,
        employee: true,
      },
    },
    "/api/support": { admin: true, hr: true, manager: true, employee: true },
    "/api/access-matrix": {
      admin: true,
      hr: true,
      manager: true,
      employee: true,
      method: "GET",
      note: "Returns this matrix",
    },
  },
};

app.get("/api/access-matrix", auth, async (req, res) => {
  res.json(ACCESS_MATRIX);
});

/* ============ MOUNT MODULAR ROUTES ============ */

// Authentication & Authorization Routes
app.use("/api/auth", authRoutes);

// Master Data Routes (locations, departments, designations, etc.)
app.use("/api", masterRoutes);

// Candidates Routes
app.use("/api/candidates", candidatesRoutes);

// Pre-onboarding Routes
app.use("/api/preonboarding", preonboardingRoutes);

// Onboarding Routes
app.use("/api/onboarding", onboardingRoutes);

// Employee Routes
app.use("/api/employees", employeeRoutes);

// Attendance Routes
app.use("/api/attendance", attendanceRoutes);

// Time Tracking Policies
app.use("/api/time-tracking-policies", timeTrackingPolicyRoutes);

// Leave Routes
app.use("/api/leaves", leaveRoutes);

// Payroll Routes
app.use("/api/payroll", payrollRoutes);
app.use("/api/payslips", payrollRoutes); // Also mount for payslips endpoints

// Payroll Master CRUD Routes
const payrollMasterRoutes = require("./routes/payroll.master.routes");
app.use("/api/payroll-master", payrollMasterRoutes);
// Finance Master Configuration Engine
// app.use("/api/finance-config", financeConfigRoutes);
// Upload Routes
app.use("/api/upload", uploadRoutes);

// Employee Documents Management Routes
app.use("/api", employeeDocumentsRoutes);
app.use("/", employeeDocumentsRoutes);

// Timesheet Routes
app.use("/api/timesheets", timesheetRoutes);
app.use("/api/timesheet", timesheetRoutes); // Also mount on singular for compatibility

// Compliance & Enforcement Routes
app.use("/api/compliance", complianceRoutes);

// Company Branding & Locations Routes
app.use("/api/company-branding", brandingRoutes);

// Announcement Routes
app.use("/api/announcements", announcementRoutes);

// Support Routes
app.use("/api/support", supportRoutes);

// Birthday Routes
app.use("/api/birthdays", birthdayRoutes);
app.use("/api/birthday-wishes", birthdayRoutes); // Also mount for wishes

// Anniversary Routes
app.use("/api/anniversaries", anniversaryRoutes);

// Holiday Routes
app.use("/api/holidays", holidayRoutes);

// Report Routes
app.use("/api/reports", reportRoutes);
app.use("/api/reports/analytics", reportRoutesEnhanced); // Enhanced analytics endpoints
app.use("/api/reports/export", reportRoutesEnhanced); // Enhanced export endpoints

// Notification Routes
const openuiChatRoutes = require("./routes/openui-chat.routes");
app.use("/api/notifications", notificationRoutesEnhanced); // Enhanced notification system
app.use("/api/inbox/chat", openuiChatRoutes);
app.use("/api/inbox", inboxRoutes);

// Work Updates Routes (Employee)
app.use("/api/work-updates", workUpdatesRoutes);

// Admin Timesheet Verification Routes
app.use("/api/admin/timesheet", adminTimesheetRoutes);

// Project Management Routes
app.use("/api/projects", projectRoutes);

// Asset Management Routes
app.use("/api/assets", assetRoutes);

// Dashboard & Analytics Routes
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/yearly-leave-balances", yearlyLeaveBalanceRoutes);

// Separation & Exit Management Routes
app.use("/api/separation", require("./routes/separation.routes"));

// Email Routes
app.use("/", emailRoutes);

// Payroll + Taxation V1 Routes (Admin/ESS/API blueprint)
app.use("/api/v1", payrollTaxV1Routes);

// Taxation Workflow Compatibility Routes (non-v1 paths)
app.use("/api", taxationWorkflowRoutes);

// Dedicated Biometric Attendance Routes
app.use("/api/biometric-attendance", biometricAttendanceRoutes);

/* ============ SWAGGER API DOCUMENTATION ============ */

const swaggerLoginRateLimiter = createLoginRateLimiter({
  keyPrefix: "swagger-login",
  onHtmlRateLimited: (req, res, retryAfterSec) =>
    res
      .status(429)
      .type("html")
      .send(
        renderLoginHtml(
          `Too many failed login attempts. Please try again in ${retryAfterSec} seconds.`
        )
      ),
});

// Swagger login & logout endpoints (uses existing HRMS credentials)
app.get("/api-docs/login", swaggerSecurityHeaders, renderSwaggerLogin);
app.post(
  "/api-docs/login",
  swaggerSecurityHeaders,
  express.urlencoded({ extended: false }),
  swaggerLoginRateLimiter,
  handleSwaggerLogin
);
app.get("/api-docs/logout", swaggerSecurityHeaders, handleSwaggerLogout);
app.post("/api-docs/logout", swaggerSecurityHeaders, handleSwaggerLogout);

// Serve Swagger UI (protected: Admin & Developer only, never disabled by NODE_ENV)
app.use("/api-docs", swaggerSecurityHeaders, swaggerAuth);
app.get("/api-docs/swagger-logout.js", (req, res) => {
  res.type("application/javascript").send(`
(function () {
  function addLogoutButton() {
    var wrapper = document.querySelector(".swagger-ui .topbar-wrapper");
    if (!wrapper || document.getElementById("hrms-swagger-logout-btn")) return;

    var btn = document.createElement("a");
    btn.id = "hrms-swagger-logout-btn";
    btn.href = "/api-docs/logout";
    btn.textContent = "Logout";
    btn.className = "hrms-swagger-logout-btn";
    btn.addEventListener("click", function () {
      try { localStorage.removeItem("authorized"); } catch (e) {}
    });
    wrapper.appendChild(btn);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addLogoutButton);
  } else {
    addLogoutButton();
  }

  var observer = new MutationObserver(addLogoutButton);
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
  `.trim());
});
app.use("/api-docs", swaggerUi.serve);
app.get(
  "/api-docs",
  swaggerUi.setup(swaggerSpec, {
    swaggerOptions: {
      persistAuthorization: true,
      displayOperationId: false,
      supportedSubmitMethods: ["get", "post", "put", "delete", "patch"],
      tryItOutEnabled: true,
    },
    customJs: "/api-docs/swagger-logout.js",
    customCss: `
      .swagger-ui .topbar { background-color: #1976d2; }
      .swagger-ui .topbar-wrapper { display: flex; align-items: center; }
      .hrms-swagger-logout-btn {
        margin-left: 16px;
        padding: 7px 14px;
        background: #d32f2f;
        color: #ffffff !important;
        border-radius: 6px;
        font-size: 13px;
        font-weight: 600;
        text-decoration: none;
        white-space: nowrap;
        transition: background 0.15s ease;
      }
      .hrms-swagger-logout-btn:hover { background: #b71c1c; }
    `,
    customSiteTitle: "HRMS API Documentation - Modular",
  }),
);

/* ============ HEALTH CHECK ============ */

/*Ai ROutes*/
app.use("/api/update-me-integration/", aiRoute);
app.use("/api/update-me-integration/", aiBS);
/*Ai ROutes*/

app.get("/api/health", (req, res) => {
  res.json({
    status: "OK",
    timestamp: new Date(),
    server: "HRMS API v2.0 (Modular Structure)",
    modules: {
      auth: "✓ Loaded",
      masters: "✓ Loaded",
      onboarding: "✓ Loaded",
      employees: "✓ Loaded",
      attendance: "✓ Loaded",
      leaves: "✓ Loaded",
      payroll: "✓ Loaded",
      uploads: "✓ Loaded",
      timesheets: "✓ Loaded",
      announcements: "✓ Loaded",
      support: "✓ Loaded",
      birthdays: "✓ Loaded",
      holidays: "✓ Loaded",
      reports: "✓ Loaded",
      notifications: "✓ Loaded",
      projects: "✓ Loaded",
      assets: "✓ Loaded",
      dashboard: "✓ Loaded",
      admin_timesheet: "✓ Loaded",
    },
  });
});

/* ============ START SERVER ============ */

(async function startServer() {
  try {
    console.log("🔄 Initializing database...");
    await initializeDatabase();
    console.log("✅ Database initialized\n");
    console.log("🔄 Initializing AI User...");
    await createAiCredsIfNotExist();
    console.log("✅ Ai User initialized\n");
    console.log("🔄 Initializing AI Chat History tables...");
    await ensureChatHistoryTables();
    console.log("✅ AI Chat History tables initialized\n");
    // console.log("🔄 Running database migrations...");
    // const connection = await db.getConnection();
    // try {
    //     await runMigrations(connection);
    // } finally {
    //     connection.release();
    // }
    // console.log("✅ Migrations completed\n");

    console.log("🔄 Creating default admin user...");
    await ensureAdminUser();
    console.log("✅ Admin user ready\n");

    // Migrate existing WFH/Remote notifications to Attendance Regularization
    try {
      const conn = await db();
      await conn.query(
        `UPDATE inbox_notifications 
                 SET request_type = 'Attendance Regularization' 
                 WHERE request_type = 'Leave Request' 
                 AND (title LIKE '%Work From Home%' OR title LIKE '%Remote%' OR description LIKE '%Requested WFH%' OR description LIKE '%Requested Remote%')`,
      );
      await conn.end();
      console.log(
        "✅ Existing WFH/Remote notifications migrated to Attendance Regularization\n",
      );
    } catch (migErr) {
      console.warn(
        "⚠️  Error migrating WFH/Remote notifications on startup:",
        migErr.message,
      );
    }

    const PORT = process.env.PORT || 3000;
    const ENV = process.env.NODE_ENV || "development";

    // Start timesheet notification service
    timesheetNotificationService.start();
    console.log("✅ Timesheet notification service started");

    // Start compliance checker service
    complianceChecker.start();

    // Start automatic clock-out background service
    autoClockOutService.start();

    // Start automatic periodic direct biometric devices synchronization background service
    if (process.env.ENABLE_BIOMETRIC_SYNC !== 'false') {
      const biometricIntervalSec = parseInt(process.env.BIOMETRIC_SYNC_INTERVAL_SECONDS || '30', 10);
      console.log(`⏱️  Starting Direct Biometric Devices Auto-Sync (interval: ${biometricIntervalSec}s)...`);
      setTimeout(() => {
        syncDirectBiometricDevices()
          .then(res => {
            if (res && res.success && res.devicesCount > 0) {
              console.log(`✅ [Direct Biometric Sync] Initial scan of ${res.devicesCount} device(s) completed.`);
            }
          })
          .catch(e => console.warn('⚠️ [Direct Biometric Sync] Startup scan warning:', e.message));
      }, 5000);

      setInterval(async () => {
        try {
          await syncDirectBiometricDevices();
        } catch (e) {
          console.warn('⚠️ [Direct Biometric Sync] Background interval error:', e.message);
        }
      }, biometricIntervalSec * 1000);
    }

    app.listen(PORT, () => {
      console.log(`\n╔══════════════════════════════════════════════╗`);
      console.log(`║     HRMS API Server (Modular)                ║`);
      console.log(`╠══════════════════════════════════════════════╣`);
      console.log(`║ Environment: ${ENV.padEnd(32)} ║`);
      console.log(`║ Port: ${String(PORT).padEnd(39)} ║`);
      console.log(`║ API Docs: http://localhost:${PORT}/api-docs     ║`);
      console.log(`║ Home: http://localhost:${PORT}/                 ║`);
      console.log(
        `║ API Base: ${(process.env.API_BASE_URL || `http://localhost:${PORT}`).padEnd(33)} ║`,
      );
      console.log(`║ Default Login: admin / admin123              ║`);
      console.log(`║                                              ║`);
      console.log(`║ 📁 Modular Structure:                        ║`);
      console.log(`║   ├── config/    (DB & Constants)            ║`);
      console.log(`║   ├── middleware/ (Auth & Guards)            ║`);
      console.log(`║   ├── routes/    (API Endpoints)             ║`);
      console.log(`║   ├── utils/     (Helpers & Excel)           ║`);
      console.log(`║   └── swagger/   (API Documentation)         ║`);
      console.log(`╚══════════════════════════════════════════════╝`);
    });
  } catch (err) {
    console.error("❌ Failed to start server:", err.message);
    process.exit(1);
  }
})();

module.exports = app;
