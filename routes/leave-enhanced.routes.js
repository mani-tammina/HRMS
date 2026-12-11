/**
 * ENHANCED LEAVE ROUTES
 * Complete leave management with plans, allocations, and balances
 */

const express = require("express");
const router = express.Router();
const { db } = require("../config/database");
const { auth, admin, hr, manager, roleAuth } = require("../middleware/auth");
const { findEmployeeByUserId, toMySQLDate, toMySQLDateTime } = require("../utils/helpers");
const { createInboxNotification, updateNotificationStatus } = require("../utils/inbox-helper");
const multer = require("multer");
const path = require("path");
const fs = require("fs");

// Configure multer for leave type icon upload
const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        const dir = "uploads/leave_types/";
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        cb(null, dir);
    },
    filename: function (req, file, cb) {
        const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
        cb(null, "leave-type-" + uniqueSuffix + path.extname(file.originalname));
    }
});

const uploadLeaveTypeIcon = multer({
    storage: storage,
    limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
    fileFilter: function (req, file, cb) {
        const allowedTypes = /jpeg|jpg|png|gif|webp|svg/;
        const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
        const mimetype = allowedTypes.test(file.mimetype);
        if (mimetype && extname) {
            return cb(null, true);
        } else {
            cb(new Error("Only image/SVG files are allowed!"));
        }
    }
});

// Middleware to conditionally handle uploads (supports both JSON and multipart form-data)
const handleUpload = (req, res, next) => {
    const contentType = req.headers['content-type'] || '';
    if (contentType.includes('multipart/form-data')) {
        uploadLeaveTypeIcon.single('icon')(req, res, (err) => {
            if (err) {
                return res.status(400).json({ error: err.message });
            }
            next();
        });
    } else {
        next();
    }
};

// Helper: compute available CL (monthly allocation) up to a reference date
function computeCLAvailable(
  allocatedDays,
  carryForwardDays,
  usedDays,
  joiningDateStr,
  leaveYear,
  refDate = new Date(),
  planStartMonth = 1,
) {
  // planStartMonth: 1-12 indicating which month the leave-year starts in the plan
  // Distribute allocatedDays across 12 months as evenly as possible (distribute remainder to earlier months)
  const base = Math.floor((allocatedDays || 0) / 12);
  const remainder = (allocatedDays || 0) - base * 12;

  // Build monthly allocations array (index 0 corresponds to planStartMonth)
  const monthly = new Array(12).fill(base);
  for (let i = 0; i < remainder; i++) monthly[i] = monthly[i] + 1;

  // Map months relative to planStartMonth
  const planStartIndex = Math.max(
    0,
    Math.min(11, (Number(planStartMonth) || 1) - 1),
  );

  // Determine effective start month (0-based, Gregorian) using joining date and plan start
  let effectiveStart = planStartIndex;
  if (joiningDateStr) {
    try {
      const jd = new Date(joiningDateStr);
      if (!isNaN(jd) && jd.getFullYear() === Number(leaveYear)) {
        const joinMonth = jd.getMonth();
        // If joined after plan start in the same leave-year, start from joining month
        // else keep plan start
        // Note: leave-year months are considered in calendar months starting at planStartIndex
        if (joinMonth > planStartIndex) effectiveStart = joinMonth;
      }
    } catch (e) {
      /* ignore, keep plan start */
    }
  }

  // Determine number of months that should be considered allocated up to refDate for the given leaveYear
  let monthsAllocated = 0;
  const refYear = refDate.getFullYear();

  if (leaveYear < refYear) {
    monthsAllocated = 12 - (effectiveStart - planStartIndex);
  } else if (leaveYear > refYear) {
    monthsAllocated = 0; // future year -> nothing allocated yet
  } else {
    const refMonth = refDate.getMonth();
    // Count months from effectiveStart up to refMonth inclusive, wrapping if needed
    if (refMonth >= effectiveStart) {
      monthsAllocated = refMonth - effectiveStart + 1;
    } else {
      // refMonth earlier in calendar year than effectiveStart -> zero months
      monthsAllocated = 0;
    }
  }

  // Sum allocations for the allowed months starting from planStartIndex but offset to effectiveStart
  let sum = 0;
  // Build allocation order starting from planStartIndex
  const ordered = [];
  for (let i = 0; i < 12; i++) ordered.push(monthly[i]);

  // Sum months starting at effectiveStart (which is a calendar month index)
  for (let m = 0; m < monthsAllocated; m++) {
    const idx = effectiveStart + m;
    if (idx >= 0 && idx < 12) sum += ordered[idx];
  }

  // Available = allocated till now + carry_forward - used
  const avail = sum + (carryForwardDays || 0) - (usedDays || 0);
  return Math.max(0, avail);
}

function computeCLAccruedSoFar(
  allocatedDays,
  joiningDateStr,
  leaveYear,
  refDate = new Date(),
  planStartMonth = 1,
) {
  const base = Math.floor((allocatedDays || 0) / 12);
  const remainder = (allocatedDays || 0) - base * 12;

  const monthly = new Array(12).fill(base);
  for (let i = 0; i < remainder; i++) monthly[i] = monthly[i] + 1;

  const planStartIndex = Math.max(
    0,
    Math.min(11, (Number(planStartMonth) || 1) - 1),
  );

  let effectiveStart = planStartIndex;
  if (joiningDateStr) {
    try {
      const jd = new Date(joiningDateStr);
      if (!isNaN(jd) && jd.getFullYear() === Number(leaveYear)) {
        const joinMonth = jd.getMonth();
        if (joinMonth > planStartIndex) effectiveStart = joinMonth;
      }
    } catch (e) {}
  }

  let monthsAllocated = 0;
  const refYear = refDate.getFullYear();

  if (leaveYear < refYear) {
    monthsAllocated = 12 - (effectiveStart - planStartIndex);
  } else if (leaveYear > refYear) {
    monthsAllocated = 0;
  } else {
    const refMonth = refDate.getMonth();
    if (refMonth >= effectiveStart) {
      monthsAllocated = refMonth - effectiveStart + 1;
    } else {
      monthsAllocated = 0;
    }
  }

  let sum = 0;
  for (let m = 0; m < monthsAllocated; m++) {
    const idx = effectiveStart + m;
    if (idx >= 0 && idx < 12) sum += monthly[idx];
  }
  return sum;
}

// Create Leave Plan
router.post("/plans", auth, hr, async (req, res) => {
  try {
    const {
      name,
      description,
      leave_year_start_month,
      leave_year_start_day,
      allocations,
    } = req.body;

    const c = await db();
    await c.beginTransaction();

    // Create leave plan
    const [planResult] = await c.query(
      `INSERT INTO leave_plans (name, description, leave_year_start_month, leave_year_start_day, is_active)
             VALUES (?, ?, ?, ?, 1)`,
      [
        name,
        description,
        leave_year_start_month || 1,
        leave_year_start_day || 1,
      ],
    );

    const planId = planResult.insertId;

    // Add allocations if provided
    if (allocations && allocations.length > 0) {
      for (const allocation of allocations) {
        await c.query(
          `INSERT INTO leave_plan_allocations (leave_plan_id, leave_type_id, days_allocated, prorate_on_joining)
                     VALUES (?, ?, ?, ?)`,
          [
            planId,
            allocation.leave_type_id,
            allocation.days_allocated,
            allocation.prorate_on_joining !== false ? 1 : 0,
          ],
        );
      }
    }

    await c.commit();
    c.end();

    res.json({
      success: true,
      planId,
      message: "Leave plan created successfully",
    });
  } catch (error) {
    console.error("Error creating leave plan:", error);
    res.status(500).json({ error: error.message });
  }
});

// Get All Leave Plans
router.get("/plans", auth, async (req, res) => {
  try {
    const c = await db();

    const [plans] = await c.query(`
            SELECT 
                lp.*,
                COUNT(DISTINCT lpa.id) as leave_types_count,
                COUNT(DISTINCT e.id) as employees_count
            FROM leave_plans lp
            LEFT JOIN leave_plan_allocations lpa ON lp.id = lpa.leave_plan_id
            LEFT JOIN employees e ON e.leave_plan_id = lp.id
            GROUP BY lp.id
            ORDER BY lp.is_active DESC, lp.name ASC
        `);

    c.end();
    res.json(plans);
  } catch (error) {
    console.error("Error fetching leave plans:", error);
    res.status(500).json({ error: error.message });
  }
});

// Get Leave Plan Details with Allocations
router.get("/plans/:id", auth, async (req, res) => {
  try {
    const c = await db();

    const [plans] = await c.query(`SELECT * FROM leave_plans WHERE id = ?`, [
      req.params.id,
    ]);

    if (plans.length === 0) {
      c.end();
      return res.status(404).json({ error: "Leave plan not found" });
    }

    const [allocations] = await c.query(
      `
            SELECT 
                lpa.*,
                lt.type_name,
                lt.type_code,
                lt.is_paid,
                lt.can_carry_forward,
                lt.max_carry_forward_days
            FROM leave_plan_allocations lpa
            INNER JOIN leave_types lt ON lpa.leave_type_id = lt.id
            WHERE lpa.leave_plan_id = ?
            ORDER BY lt.type_name
        `,
      [req.params.id],
    );

    c.end();

    res.json({
      ...plans[0],
      allocations,
    });
  } catch (error) {
    console.error("Error fetching leave plan details:", error);
    res.status(500).json({ error: error.message });
  }
});

// Update Leave Plan
router.put("/plans/:id", auth, hr, async (req, res) => {
  try {
    const {
      name,
      description,
      leave_year_start_month,
      leave_year_start_day,
      is_active,
      allocations,
    } = req.body;

    const c = await db();
    await c.beginTransaction();

    // Fetch existing plan to preserve values missing in partial updates (e.g. from simpler allocation UI)
    const [existingPlan] = await c.query(
      "SELECT * FROM leave_plans WHERE id = ?",
      [req.params.id],
    );
    if (existingPlan.length === 0) {
      await c.rollback();
      c.end();
      return res.status(404).json({ error: "Leave plan not found" });
    }

    const plan = existingPlan[0];

    // Update plan - Use provided values or keep existing
    await c.query(
      `UPDATE leave_plans 
             SET name = ?, description = ?, leave_year_start_month = ?, 
                 leave_year_start_day = ?, is_active = ?
             WHERE id = ?`,

      [
        name || plan.name,
        description !== undefined ? description : plan.description,
        leave_year_start_month || plan.leave_year_start_month || 1,
        leave_year_start_day || plan.leave_year_start_day || 1,
        is_active !== undefined ? is_active : plan.is_active,
        req.params.id,
      ],
    );

    // Update allocations if provided
    if (allocations) {
      // Delete existing allocations
      await c.query(
        `DELETE FROM leave_plan_allocations WHERE leave_plan_id = ?`,
        [req.params.id],
      );

      // Bulk-insert new allocations
      if (allocations.length > 0) {
        const allocRows = allocations.map((allocation) => [
          req.params.id,
          allocation.leave_type_id,
          allocation.days_allocated,
          allocation.prorate_on_joining !== false ? 1 : 0,
        ]);
        await c.query(
          `INSERT INTO leave_plan_allocations (leave_plan_id, leave_type_id, days_allocated, prorate_on_joining)
           VALUES ?`,
          [allocRows],
        );
      }

      // AUTOMATIC SYNC: Apply plan changes to all assigned employees immediately
      // Only updates existing balances or deletes removed types.
      // New types require manual "Leave Initialization".
      const currentYear = new Date().getFullYear();
      const yearsToSync = [currentYear, currentYear + 1];

      const [assignedEmployees] = await c.query(
        `SELECT id FROM employees WHERE leave_plan_id = ?`,
        [req.params.id],
      );

      if (assignedEmployees.length > 0) {
        const empIds = assignedEmployees.map((e) => e.id);
        const empIdChunks = [];
        for (let i = 0; i < empIds.length; i += 200) {
          empIdChunks.push(empIds.slice(i, i + 200));
        }

        const activeTypeIds = allocations.map((a) => a.leave_type_id);

        // 1. DELETE balances for leave types removed from the plan
        if (activeTypeIds.length > 0) {
          for (const chunk of empIdChunks) {
            await c.query(
              `DELETE FROM employee_leave_balances 
               WHERE leave_year IN (?) AND employee_id IN (?) AND leave_type_id NOT IN (?)`,
              [yearsToSync, chunk, activeTypeIds],
            );
          }
        } else {
          for (const chunk of empIdChunks) {
            await c.query(
              `DELETE FROM employee_leave_balances 
               WHERE leave_year IN (?) AND employee_id IN (?)`,
              [yearsToSync, chunk],
            );
          }
        }

        // 2. UPDATE existing balances only
        for (const alloc of allocations) {
          const daysAllocated = Number(alloc.days_allocated) || 0;
          const typeId = alloc.leave_type_id;

          for (const chunk of empIdChunks) {
            await c.query(
              `UPDATE employee_leave_balances 
               SET 
                 available_days = ? + COALESCE(carry_forward_days, 0) - COALESCE(used_days, 0),
                 allocated_days = ?
               WHERE leave_year IN (?) AND leave_type_id = ? AND employee_id IN (?)`,
              [daysAllocated, daysAllocated, yearsToSync, typeId, chunk],
            );
          }
        }
        console.log(
          `[LEAVE SYNC] Plan ${req.params.id} auto-synced for ${assignedEmployees.length} employees`,
        );
      }
    }

    await c.commit();
    c.end();

    res.json({ success: true, message: "Leave plan updated successfully" });
  } catch (error) {
    console.error("Error updating leave plan:", error);
    res.status(500).json({ error: error.message });
  }
});

/* ============================================
   LEAVE TYPES MANAGEMENT (HR/Admin Only)
   ============================================ */

// Create Leave Type
router.post("/types", auth, hr, handleUpload, async (req, res) => {
  try {
    const {
      type_name,
      type_code,
      description,
      bg_color,
    } = req.body;

    const isPaid = (req.body.is_paid === true || req.body.is_paid === 'true' || req.body.is_paid === '1' || req.body.is_paid === 1 || req.body.is_paid === undefined) ? 1 : 0;
    const reqApproval = (req.body.requires_approval === true || req.body.requires_approval === 'true' || req.body.requires_approval === '1' || req.body.requires_approval === 1 || req.body.requires_approval === undefined) ? 1 : 0;
    const canCF = (req.body.can_carry_forward === true || req.body.can_carry_forward === 'true' || req.body.can_carry_forward === '1' || req.body.can_carry_forward === 1) ? 1 : 0;
    const maxCF = Number(req.body.max_carry_forward_days) || 0;
    const icon_path = req.file ? `/uploads/leave_types/${req.file.filename}` : null;

    const c = await db();
    const [result] = await c.query(
      `INSERT INTO leave_types 
             (type_name, type_code, description, is_paid, requires_approval, can_carry_forward, max_carry_forward_days, bg_color, icon_path)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        type_name,
        type_code,
        description,
        isPaid,
        reqApproval,
        canCF,
        maxCF,
        bg_color || null,
        icon_path
      ],
    );
    c.end();

    res.json({ success: true, id: result.insertId });
  } catch (error) {
    console.error("Error creating leave type:", error);
    res.status(500).json({ error: error.message });
  }
});

// Get All Leave Types
router.get("/types", auth, async (req, res) => {
  try {
    const c = await db();
    const [types] = await c.query(`
            SELECT * FROM leave_types 
            WHERE is_active = 1 
            ORDER BY type_name
        `);
    c.end();
    res.json(types);
  } catch (error) {
    console.error("Error fetching leave types:", error);
    res.status(500).json({ error: error.message });
  }
});

// Update Leave Type
router.put("/types/:id", auth, hr, handleUpload, async (req, res) => {
  try {
    const c = await db();

    // Sanitize input data
    const updateData = { ...req.body };

    // Convert fields to numeric/proper values for SQL insertion
    if (updateData.is_paid !== undefined) {
      updateData.is_paid = (updateData.is_paid === true || updateData.is_paid === 'true' || updateData.is_paid === '1' || updateData.is_paid === 1) ? 1 : 0;
    }
    if (updateData.requires_approval !== undefined) {
      updateData.requires_approval = (updateData.requires_approval === true || updateData.requires_approval === 'true' || updateData.requires_approval === '1' || updateData.requires_approval === 1) ? 1 : 0;
    }
    if (updateData.can_carry_forward !== undefined) {
      updateData.can_carry_forward = (updateData.can_carry_forward === true || updateData.can_carry_forward === 'true' || updateData.can_carry_forward === '1' || updateData.can_carry_forward === 1) ? 1 : 0;
    }
    if (updateData.max_carry_forward_days !== undefined) {
      updateData.max_carry_forward_days = (updateData.max_carry_forward_days === "" || updateData.max_carry_forward_days === null) ? 0 : Number(updateData.max_carry_forward_days);
    }
    if (updateData.is_active !== undefined) {
      updateData.is_active = (updateData.is_active === true || updateData.is_active === 'true' || updateData.is_active === '1' || updateData.is_active === 1) ? 1 : 0;
    }

    if (req.file) {
      updateData.icon_path = `/uploads/leave_types/${req.file.filename}`;
    } else if (req.body.remove_icon === 'true' || req.body.remove_icon === true) {
      updateData.icon_path = null;
    }

    // Remove non-column/helper fields
    delete updateData.remove_icon;

    await c.query(`UPDATE leave_types SET ? WHERE id = ?`, [
      updateData,
      req.params.id,
    ]);
    c.end();
    res.json({ success: true, message: "Leave type updated successfully" });
  } catch (error) {
    console.error("Error updating leave type:", error);
    res.status(500).json({ error: error.message });
  }
});

/* ============================================
   EMPLOYEE LEAVE BALANCE MANAGEMENT
   ============================================ */

// Initialize Leave Balances for Employee
router.post("/initialize-balance/:employeeId", auth, hr, async (req, res) => {
  try {
    const { employeeId } = req.params;
    const { leave_year } = req.body;

    const c = await db();
    await c.beginTransaction();

    // Get employee's leave plan
    const [employees] = await c.query(
      `SELECT leave_plan_id, DateJoined FROM employees WHERE id = ?`,
      [employeeId],
    );

    if (employees.length === 0) {
      c.end();
      return res.status(404).json({ error: "Employee not found" });
    }

    const employee = employees[0];

    if (!employee.leave_plan_id) {
      c.end();
      return res
        .status(400)
        .json({ error: "Employee has no leave plan assigned" });
    }

    // Get leave plan allocations
    const [allocations] = await c.query(
      `
            SELECT lpa.*, lt.can_carry_forward, lt.max_carry_forward_days, lt.type_code
            FROM leave_plan_allocations lpa
            INNER JOIN leave_types lt ON lpa.leave_type_id = lt.id
            WHERE lpa.leave_plan_id = ?
        `,
      [employee.leave_plan_id],
    );

    const currentYear = leave_year || new Date().getFullYear();

    // Calculate proration if joining mid-year
    const joiningDate = new Date(employee.DateJoined);
    const yearStartDate = new Date(currentYear, 0, 1);
    const yearEndDate = new Date(currentYear, 11, 31);

    // Fetch plan start month once before looping over allocations
    let planStartMonth = 1;
    if (allocations.some((a) => (a.type_code || "").toUpperCase() === "CL")) {
      try {
        const [planRows] = await c.query(
          "SELECT leave_year_start_month FROM leave_plans WHERE id = ?",
          [employee.leave_plan_id],
        );
        if (planRows && planRows[0] && planRows[0].leave_year_start_month) {
          planStartMonth = planRows[0].leave_year_start_month;
        }
      } catch (e) {
        planStartMonth = 1;
      }
    }

    const balanceRows = [];
    for (const allocation of allocations) {
      let allocatedDays = allocation.days_allocated;

      // Prorate if joining mid-year and proration is enabled
      if (allocation.prorate_on_joining && joiningDate > yearStartDate) {
        const daysInYear =
          (yearEndDate - yearStartDate) / (1000 * 60 * 60 * 24);
        const remainingDays =
          (yearEndDate - joiningDate) / (1000 * 60 * 60 * 24);
        allocatedDays = Math.round(
          (allocation.days_allocated * remainingDays) / daysInYear,
        );
      }

      // Compute initial available for CL (monthly allocation) or default full allocation
      let initialAvailable = allocatedDays;
      const typeCode = (allocation.type_code || "").toUpperCase();
      if (typeCode === "CL") {
        initialAvailable = computeCLAvailable(
          allocatedDays,
          0,
          0,
          employee.DateJoined,
          currentYear,
          new Date(),
          planStartMonth,
        );
      }

      balanceRows.push([
        employeeId,
        allocation.leave_type_id,
        currentYear,
        allocatedDays,
        initialAvailable,
      ]);
    }

    if (balanceRows.length > 0) {
      await c.query(
        `INSERT INTO employee_leave_balances 
             (employee_id, leave_type_id, leave_year, allocated_days, used_days, carry_forward_days, available_days)
           VALUES ?
           ON DUPLICATE KEY UPDATE 
             available_days = VALUES(available_days) + COALESCE(carry_forward_days, 0) - COALESCE(used_days, 0),
             allocated_days = VALUES(allocated_days)`,
        [
          balanceRows.map(([empId, typeId, yr, allocDays, avail]) => [
            empId,
            typeId,
            yr,
            allocDays,
            0,
            0,
            avail,
          ]),
        ],
      );
    }

    await c.commit();
    c.end();

    res.json({
      success: true,
      message: "Leave balances initialized successfully",
      year: currentYear,
    });
  } catch (error) {
    console.error("Error initializing leave balances:", error);
    res.status(500).json({ error: error.message });
  }
});

// Self-service: Initialize Leave Balances for Current Employee
router.post("/initialize-my-balance", auth, async (req, res) => {
  try {
    const emp = await findEmployeeByUserId(req.user.id);
    if (!emp) return res.status(404).json({ error: "Employee not found" });

    const { leave_year } = req.body;

    const c = await db();
    await c.beginTransaction();

    // Get employee's leave plan
    const [employees] = await c.query(
      `SELECT leave_plan_id, DateJoined FROM employees WHERE id = ?`,
      [emp.id],
    );

    if (employees.length === 0) {
      c.end();
      return res.status(404).json({ error: "Employee not found" });
    }

    const employee = employees[0];

    if (!employee.leave_plan_id) {
      c.end();
      return res
        .status(400)
        .json({ error: "You have no leave plan assigned. Please contact HR." });
    }

    // Get leave plan allocations (include type_code for CL handling)
    const [allocations] = await c.query(
      `
            SELECT lpa.*, lt.can_carry_forward, lt.max_carry_forward_days, lt.type_code
            FROM leave_plan_allocations lpa
            INNER JOIN leave_types lt ON lpa.leave_type_id = lt.id
            WHERE lpa.leave_plan_id = ?
        `,
      [employee.leave_plan_id],
    );

    const currentYear = leave_year || new Date().getFullYear();

    // Calculate proration if joining mid-year
    const joiningDate = new Date(employee.DateJoined);
    const yearStartDate = new Date(currentYear, 0, 1);
    const yearEndDate = new Date(currentYear, 11, 31);

    for (const allocation of allocations) {
      let allocatedDays = allocation.days_allocated;

      // Prorate if joining mid-year and proration is enabled
      if (allocation.prorate_on_joining && joiningDate > yearStartDate) {
        const daysInYear =
          (yearEndDate - yearStartDate) / (1000 * 60 * 60 * 24);
        const remainingDays =
          (yearEndDate - joiningDate) / (1000 * 60 * 60 * 24);
        allocatedDays = Math.round(
          (allocation.days_allocated * remainingDays) / daysInYear,
        );
      }

      // Check if balance already exists
      const [existing] = await c.query(
        `SELECT id FROM employee_leave_balances 
                 WHERE employee_id = ? AND leave_type_id = ? AND leave_year = ?`,
        [emp.id, allocation.leave_type_id, currentYear],
      );

      if (existing.length === 0) {
        // Compute initial available for CL (monthly allocation) or default full allocation
        const typeCode = (allocation.type_code || "").toUpperCase();
        let initialAvailable = allocatedDays;
        if (typeCode === "CL") {
          let planStartMonth = 1;
          try {
            const [planRows] = await c.query(
              "SELECT leave_year_start_month FROM leave_plans WHERE id = ?",
              [employee.leave_plan_id],
            );
            if (planRows && planRows[0] && planRows[0].leave_year_start_month)
              planStartMonth = planRows[0].leave_year_start_month;
          } catch (e) {
            planStartMonth = 1;
          }

          initialAvailable = computeCLAvailable(
            allocatedDays,
            0,
            0,
            employee.DateJoined,
            currentYear,
            new Date(),
            planStartMonth,
          );
        }

        // Insert new balance
        await c.query(
          `INSERT INTO employee_leave_balances 
                     (employee_id, leave_type_id, leave_year, allocated_days, used_days, carry_forward_days, available_days)
                     VALUES (?, ?, ?, ?, 0, 0, ?)`,
          [
            emp.id,
            allocation.leave_type_id,
            currentYear,
            allocatedDays,
            initialAvailable,
          ],
        );
      }
    }

    await c.commit();
    c.end();

    res.json({
      success: true,
      message: "Your leave balances have been initialized successfully",
      year: currentYear,
    });
  } catch (error) {
    console.error("Error initializing leave balances:", error);
    res.status(500).json({ error: error.message });
  }
});

// Get Employee Leave Balance
router.get("/balance", auth, async (req, res) => {
  try {
    const emp = await findEmployeeByUserId(req.user.id);
    if (!emp) return res.status(404).json({ error: "Employee not found" });

    const { year, leave_year } = req.query;
    const leaveYear = year || leave_year || new Date().getFullYear();

    const c = await db();
    const [dbBalances] = await c.query(
      `
            SELECT 
                elb.*,
                lt.type_name,
                lt.type_code,
                lt.is_paid,
                lt.can_carry_forward,
                lt.max_carry_forward_days,
                lt.bg_color,
                lt.icon_path,
                COALESCE((SELECT SUM(l.total_days) FROM leaves l WHERE l.employee_id = elb.employee_id AND l.leave_type_id = elb.leave_type_id AND LOWER(l.status) = 'pending' AND YEAR(l.start_date) = elb.leave_year), 0) as pending_days
            FROM employee_leave_balances elb
            INNER JOIN leave_types lt ON elb.leave_type_id = lt.id
            WHERE elb.employee_id = ? AND elb.leave_year = ?
            ORDER BY lt.type_name
        `,
      [emp.id, leaveYear],
    );

    // Filter out restricted leave types if the employee is in their notice period
    const [resignationRows] = await c.query(
      "SELECT id FROM resignations WHERE employee_id = ? AND status NOT IN ('Rejected', 'Relieved')",
      [emp.id]
    );

    let balances = dbBalances;
    if (resignationRows.length > 0) {
      const [disallowedRows] = await c.query(
        "SELECT leave_type_id FROM notice_period_allowed_leaves WHERE leave_plan_id = ? AND is_allowed = 0",
        [emp.leave_plan_id]
      );
      const disallowedTypeIds = disallowedRows.map(r => r.leave_type_id);
      if (disallowedTypeIds.length > 0) {
        balances = dbBalances.filter(b => !disallowedTypeIds.includes(b.leave_type_id));
      }
    }

    // Calculate LOP from attendance penalties for the whole year
    // 1. Existing penalties in DB
    const [dbPenalties] = await c.query(
      `
      SELECT COUNT(*) as count FROM attendance 
      WHERE employee_id = ? AND status = 'penalty' AND YEAR(attendance_date) = ?
    `,
      [emp.id, leaveYear],
    );

    let penaltyRate = 1.0;
    try {
      const [spRows] = await c.query("SELECT penalty_value FROM leave_plan_penalties WHERE leave_plan_id = (SELECT leave_plan_id FROM employees WHERE id = ?)", [emp.id]);
      if (spRows.length > 0 && spRows[0].penalty_value !== undefined) {
        penaltyRate = Number(spRows[0].penalty_value);
      }
    } catch (_) { }

    let penaltyLop = (dbPenalties[0].count || 0) * penaltyRate;

    // 2. Active 24h violations (missing logs)
    const [empSettings] = await c.query(
      `
      SELECT e.id, e.attendance_policy_id, ap.name as attendance_policy_name, sp.start_time, mlt.threshold_hours as missing_log_threshold, wop.* 
      FROM employees e
      LEFT JOIN shift_policies sp ON e.shift_policy_id = sp.id
      LEFT JOIN missing_log_times mlt ON e.leave_plan_id = mlt.leave_plan_id
      LEFT JOIN weekly_off_policies wop ON e.weekly_off_policy_id = wop.id
      LEFT JOIN attendance_policies ap ON e.attendance_policy_id = ap.id
      WHERE e.id = ?
    `,
      [emp.id],
    );
    const employee = empSettings[0];
    const isNoAttendance = employee?.attendance_policy_name === 'No Attendance';
    if (isNoAttendance) {
      penaltyLop = 0;
    }

    if (employee && !isNoAttendance) {
      const now = new Date();
      if (leaveYear <= now.getFullYear()) {
        const startOfYear = new Date(leaveYear, 0, 1);
        const endDay =
          leaveYear < now.getFullYear()
            ? new Date(leaveYear, 11, 31)
            : new Date(now);
        endDay.setHours(0, 0, 0, 0);

        const [existingDates] = await c.query(
          `
          SELECT attendance_date FROM attendance 
          WHERE employee_id = ? AND YEAR(attendance_date) = ?
        `,
          [emp.id, leaveYear],
        );
        const attDates = new Set(
          existingDates.map((a) => new Date(a.attendance_date).toDateString()),
        );

        const [yearLeaves] = await c.query(
          `
          SELECT * FROM leaves WHERE employee_id = ? AND status = 'approved' AND YEAR(start_date) = ?
        `,
          [emp.id, leaveYear],
        );

        const weekOffDays = [];
        if (employee.sunday_off) weekOffDays.push("sunday");
        if (employee.monday_off) weekOffDays.push("monday");
        if (employee.tuesday_off) weekOffDays.push("tuesday");
        if (employee.wednesday_off) weekOffDays.push("wednesday");
        if (employee.thursday_off) weekOffDays.push("thursday");
        if (employee.friday_off) weekOffDays.push("friday");
        if (employee.saturday_off) weekOffDays.push("saturday");

        let curr = new Date(startOfYear);
        while (curr < endDay) {
          const dStr = curr.toDateString();
          const weekday = curr
            .toLocaleDateString("en-US", { weekday: "long" })
            .toLowerCase();
          if (!attDates.has(dStr)) {
            const isLeave = yearLeaves.some(
              (l) =>
                curr >= new Date(l.start_date) && curr <= new Date(l.end_date),
            );
            if (!isLeave && !weekOffDays.includes(weekday)) {
              const shiftStartStr = employee.start_time || "09:00:00";
              const [sh, sm] = shiftStartStr.split(":").map(Number);
              const shiftStart = new Date(curr);
              shiftStart.setHours(sh || 9, sm || 0, 0, 0);
              const threshold = new Date(shiftStart);
              const thresholdHours = employee.missing_log_threshold || 48;
              threshold.setHours(threshold.getHours() + thresholdHours);
              if (now > threshold) penaltyLop += penaltyRate;
            }
          }
          curr.setDate(curr.getDate() + 1);
        }
      }
    }

    // Apply penalty LOP to balance record
    const updatedBalances = [];
    for (const b of balances) {
      const tcode = (b.type_code || "").toUpperCase();
      if (tcode === "LOP") {
        const used = Number(b.used_days) || 0;
        const available = Number(b.available_days) || 0;
        updatedBalances.push({
          ...b,
          used_days: used + penaltyLop,
          available_days: available - penaltyLop,
        });
        continue;
      }

      if (tcode === "CL") {
        const allocated = Number(b.allocated_days) || 0;
        const carry = Number(b.carry_forward_days) || 0;
        const used = Number(b.used_days) || 0;
        let planStartMonth = 1;
        try {
          const [planRows] = await c.query(
            "SELECT leave_year_start_month FROM leave_plans WHERE id = ?",
            [emp.leave_plan_id],
          );
          if (planRows && planRows[0] && planRows[0].leave_year_start_month)
            planStartMonth = planRows[0].leave_year_start_month;
        } catch (e) {
          planStartMonth = 1;
        }
        const accruedSoFar = computeCLAccruedSoFar(
          allocated,
          emp.DateJoined,
          Number(b.leave_year) || new Date().getFullYear(),
          new Date(),
          planStartMonth,
        );
        const available = computeCLAvailable(
          allocated,
          carry,
          used,
          emp.DateJoined,
          Number(b.leave_year) || new Date().getFullYear(),
          new Date(),
          planStartMonth,
        );
        updatedBalances.push({
          ...b,
          available_days: available,
          accrued_so_far: accruedSoFar,
          plan_start_month: planStartMonth,
        });
        continue;
      }

      updatedBalances.push(b);
    }

    // Determine if initialization is needed (skip if in notice period)
    let needsInitialization = false;
    if (emp.leave_plan_id && resignationRows.length === 0) {
      const [allocRows] = await c.query(
        `SELECT COUNT(*) as count FROM leave_plan_allocations WHERE leave_plan_id = ?`,
        [emp.leave_plan_id],
      );
      const expectedCount = allocRows[0].count || 0;
      needsInitialization = updatedBalances.length < expectedCount;
    }

    c.end();
    res.json({
      balances: updatedBalances,
      needs_initialization: needsInitialization,
    });
  } catch (error) {
    console.error("Error fetching leave balance:", error);
    res.status(500).json({ error: error.message });
  }
});

// Get Employee Leave Balance by ID (HR/Manager)
router.get("/balance/:employeeId", auth, async (req, res) => {
  try {
    const { year, leave_year } = req.query;
    const leaveYear = year || leave_year || new Date().getFullYear();

    const c = await db();
    const [balances] = await c.query(
      `
            SELECT 
                elb.*,
                lt.type_name,
                lt.type_code,
                lt.is_paid,
                lt.can_carry_forward,
                lt.max_carry_forward_days,
                lt.bg_color,
                lt.icon_path,
                COALESCE((SELECT SUM(l.total_days) FROM leaves l WHERE l.employee_id = elb.employee_id AND l.leave_type_id = elb.leave_type_id AND LOWER(l.status) = 'pending' AND YEAR(l.start_date) = elb.leave_year), 0) as pending_days
            FROM employee_leave_balances elb
            INNER JOIN leave_types lt ON elb.leave_type_id = lt.id
            WHERE elb.employee_id = ? AND elb.leave_year = ?
            ORDER BY lt.type_name
        `,
      [req.params.employeeId, leaveYear],
    );

    // Recompute CL availabilities for accuracy when viewing another employee
    const [empRows] = await c.query(
      `SELECT DateJoined, leave_plan_id FROM employees WHERE id = ? LIMIT 1`,
      [req.params.employeeId],
    );
    const empJoined = empRows && empRows[0] ? empRows[0].DateJoined : null;
    const empLeavePlanId =
      empRows && empRows[0] ? empRows[0].leave_plan_id : null;

    let planStartMonth = 1;
    try {
      if (empLeavePlanId) {
        const [planRows] = await c.query(
          "SELECT leave_year_start_month FROM leave_plans WHERE id = ?",
          [empLeavePlanId],
        );
        if (planRows && planRows[0] && planRows[0].leave_year_start_month)
          planStartMonth = planRows[0].leave_year_start_month;
      }
    } catch (e) {
      planStartMonth = 1;
    }

    const adjusted = [];
    for (const b of balances) {
      if ((b.type_code || "").toUpperCase() === "CL") {
        const allocated = Number(b.allocated_days) || 0;
        const carry = Number(b.carry_forward_days) || 0;
        const used = Number(b.used_days) || 0;
        const accruedSoFar = computeCLAccruedSoFar(
          allocated,
          empJoined,
          Number(b.leave_year) || new Date().getFullYear(),
          new Date(),
          planStartMonth,
        );
        const available = computeCLAvailable(
          allocated,
          carry,
          used,
          empJoined,
          Number(b.leave_year) || new Date().getFullYear(),
          new Date(),
          planStartMonth,
        );
        adjusted.push({ ...b, available_days: available, accrued_so_far: accruedSoFar, plan_start_month: planStartMonth });
      } else {
        adjusted.push({ ...b, plan_start_month: planStartMonth });
      }
    }

    c.end();
    res.json({
      balances: adjusted,
      leave_year_start_month: planStartMonth,
    });
  } catch (error) {
    console.error("Error fetching employee leave balance:", error);
    res.status(500).json({ error: error.message });
  }
});

/* ============================================
   LEAVE APPLICATION
   ============================================ */

// Apply for Leave
router.post("/apply", auth, async (req, res) => {
  try {
    console.log(
      "[LEAVE DEBUG] Incoming /apply request:",
      req.body,
      "User:",
      req.user,
    );
    const emp = await findEmployeeByUserId(req.user.id);
    console.log("[LEAVE DEBUG] Employee lookup result:", emp);
    if (!emp) return res.status(404).json({ error: "Employee not found" });

    let {
      leave_type_id,
      start_date,
      end_date,
      total_days,
      reason,
      is_half_day,
      half_day_session,
    } = req.body;
    console.log("[LEAVE DEBUG] Parsed request data:", {
      leave_type_id,
      start_date,
      end_date,
      total_days,
      reason,
      is_half_day,
      half_day_session,
    });

    // If half day, ensure start and end dates are same and total_days is 0.5
    if (is_half_day) {
      end_date = start_date;
      total_days = 0.5;

      // Normalize half_day_session to match DB ENUM ('first_half', 'second_half')
      // Frontend may send "First Half", "Second Half", "first_half", "second_half", etc.
      if (half_day_session) {
        const normalized = half_day_session.toString().toLowerCase().trim();
        if (normalized === "first half" || normalized === "first_half") {
          half_day_session = "first_half";
        } else if (normalized === "second half" || normalized === "second_half") {
          half_day_session = "second_half";
        } else {
          // Fallback: convert "First Half" style to "first_half" style
          half_day_session = normalized.replace(/\s+/g, "_");
        }
      }
    }

    // Calculate total_days if not provided
    if (!total_days || total_days === null) {
      const startDate = new Date(start_date);
      const endDate = new Date(end_date);
      const timeDiff = endDate.getTime() - startDate.getTime();
      total_days = Math.ceil(timeDiff / (1000 * 3600 * 24)) + 1; // +1 to include both start and end dates
      console.log("[LEAVE DEBUG] Calculated total_days:", total_days);
    }

    const c = await db();
    await c.beginTransaction();

    // Notice Period Leave Restriction check
    const [resignationRows] = await c.query(
      "SELECT id, status FROM resignations WHERE employee_id = ? AND status NOT IN ('Rejected', 'Relieved')",
      [emp.id]
    );

    if (resignationRows.length > 0) {
      // Fetch allowed setting
      const [allowedRows] = await c.query(
        "SELECT is_allowed FROM notice_period_allowed_leaves WHERE leave_plan_id = ? AND leave_type_id = ?",
        [emp.leave_plan_id, leave_type_id]
      );
      
      if (allowedRows.length > 0 && allowedRows[0].is_allowed === 0) {
        const [typeDetails] = await c.query("SELECT type_name FROM leave_types WHERE id = ?", [leave_type_id]);
        const typeName = typeDetails.length > 0 ? typeDetails[0].type_name : "This type of leave";
        await c.rollback();
        c.end();
        console.log(`[LEAVE NOTICE BLOCK] Employee ${emp.id} notice period block for leave type ${leave_type_id}`);
        return res.status(400).json({ error: `${typeName} cannot be applied during the notice period.` });
      }
    }

    // Check leave type code
    const [typeData] = await c.query(
      `SELECT type_code FROM leave_types WHERE id = ?`,
      [leave_type_id],
    );
    const typeCode =
      typeData.length > 0 ? (typeData[0].type_code || "").toUpperCase() : "";
    const isLOP = typeCode === "LOP";

    // Check leave balance including pending requests
    const leaveYear = new Date(start_date).getFullYear();
    const [balanceData] = await c.query(
      `SELECT allocated_days, used_days, carry_forward_days, available_days 
             FROM employee_leave_balances 
             WHERE employee_id = ? AND leave_type_id = ? AND leave_year = ?`,
      [emp.id, leave_type_id, leaveYear],
    );

    if (balanceData.length === 0 && !isLOP) {
      await c.rollback();
      c.end();
      console.log("[LEAVE DEBUG] No leave balance found for this leave type");
      return res
        .status(400)
        .json({ error: "No leave balance found for this leave type" });
    }

    if (balanceData.length > 0) {
      let { available_days, allocated_days, carry_forward_days, used_days } =
        balanceData[0];

      // Get total pending days for this leave type in the same year
      const [pendingData] = await c.query(
        `SELECT SUM(total_days) as pending_days 
               FROM leaves 
               WHERE employee_id = ? AND leave_type_id = ? AND LOWER(status) = 'pending' AND YEAR(start_date) = ?`,
        [emp.id, leave_type_id, leaveYear],
      );
      const pendingDays = pendingData[0].pending_days || 0;

      // If CL, recompute available based on monthly allocations up to today
      if (typeCode === "CL") {
        let planStartMonth = 1;
        try {
          const [planRows] = await c.query(
            "SELECT leave_year_start_month FROM leave_plans WHERE id = ?",
            [emp.leave_plan_id],
          );
          if (planRows && planRows[0] && planRows[0].leave_year_start_month)
            planStartMonth = planRows[0].leave_year_start_month;
        } catch (e) {
          planStartMonth = 1;
        }

        const recalculated = computeCLAvailable(
          Number(allocated_days) || 0,
          Number(carry_forward_days) || 0,
          Number(used_days) || 0,
          emp.DateJoined,
          leaveYear,
          new Date(),
          planStartMonth,
        );
        available_days = recalculated;
      }

      // Truly available days = available_days (allocated + CF - used) - pendingDays
      const remainingDays = available_days - pendingDays;

      if (!isLOP && total_days > remainingDays) {
        await c.rollback();
        c.end();
        console.log(
          "[LEAVE DEBUG] Insufficient leave balance (including pending):",
          {
            available: available_days,
            pending: pendingDays,
            remaining: remainingDays,
            requested: total_days,
          },
        );
        return res.status(400).json({
          error: "Your assigned leaves are applied please check",
          available: remainingDays,
          requested: total_days,
        });
      }
    }

    // Check for duplicate/overlapping leave requests (any status) for every date in the range
    const start = new Date(start_date);
    const end = new Date(end_date);
    let conflict = false;
    let conflictMsg =
      "A leave request already exists for at least one of these dates. Duplicate leave requests are not allowed.";

    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const dStr = d.toISOString().split("T")[0];

      // Get all leaves for this date
      const [rows] = await c.query(
        `SELECT id, start_date, end_date, is_half_day, half_day_session, status 
         FROM leaves 
         WHERE employee_id = ? AND DATE(start_date) <= ? AND DATE(end_date) >= ? AND LOWER(status) NOT IN ('rejected', 'cancelled')`,
        [emp.id, dStr, dStr],
      );

      if (rows.length > 0) {
        // If we are applying for a full day, ANY existing leave on this date is a conflict
        if (!is_half_day) {
          conflict = true;
          break;
        } else {
          // If we are applying for a half day, it only conflicts if:
          // 1. There is an existing full day leave
          // 2. There is an existing half day leave on the SAME session
          for (const row of rows) {
            if (!row.is_half_day) {
              conflict = true;
              conflictMsg = `There is already a full-day leave request for ${dStr}.`;
              break;
            }
            if (row.is_half_day && row.half_day_session === half_day_session) {
              conflict = true;
              conflictMsg = `There is already a half-day leave request for the ${half_day_session} on ${dStr}.`;
              break;
            }
          }
          if (conflict) break;
        }
      }
    }

    if (conflict) {
      await c.rollback();
      c.end();
      console.log("[LEAVE DEBUG] Duplicate/overlap detected:", conflictMsg);
      return res.status(400).json({ error: conflictMsg });
    }

    // Create leave application
    const [result] = await c.query(
      `INSERT INTO leaves 
             (employee_id, leave_type_id, start_date, end_date, total_days, reason, status, applied_at, is_half_day, half_day_session)
             VALUES (?, ?, ?, ?, ?, ?, 'pending', NOW(), ?, ?)`,
      [
        emp.id,
        leave_type_id,
        start_date,
        end_date,
        total_days,
        reason,
        is_half_day ? 1 : 0,
        is_half_day ? half_day_session : null,
      ],
    );
    console.log("[LEAVE DEBUG] Leave application inserted:", result);

    // Create Inbox Notification for reporting manager
    await createInboxNotification(
      c,
      emp.id,
      emp.reporting_manager_id,
      "Leave Request",
      result.insertId,
      `Leave Request - ${emp.FullName || 'Employee'}`,
      `Applied for Leave from ${start_date} to ${end_date}. Reason: ${reason || 'N/A'}`,
      "Medium",
      { start_date, end_date, total_days, reason }
    );

    await c.commit();
    c.end();

    res.json({
      success: true,
      leaveId: result.insertId,
      message: "Leave application submitted successfully",
    });
  } catch (error) {
    console.error("[LEAVE DEBUG] Error applying for leave:", error);
    res.status(500).json({ error: error.message });
  }
});

// Get My Leaves
router.get("/my-leaves", auth, async (req, res) => {
  try {
    const emp = await findEmployeeByUserId(req.user.id);
    if (!emp) return res.status(404).json({ error: "Employee not found" });

    const c = await db();
    const [leaves] = await c.query(
      `
            SELECT 
                l.*,
                lt.type_name,
                lt.type_code,
                u.full_name as approver_name
            FROM leaves l
            INNER JOIN leave_types lt ON l.leave_type_id = lt.id
            LEFT JOIN users u ON l.approver_id = u.id
            WHERE l.employee_id = ?
            ORDER BY l.applied_at DESC
        `,
      [emp.id],
    );

    const { year, leave_year } = req.query;
    const leaveYear = year || leave_year || new Date().getFullYear();

    // Calculate LOP from attendance penalties
    // 1. Existing penalties in DB
    const [dbPenalties] = await c.query(
      `
      SELECT COUNT(*) as count FROM attendance 
      WHERE employee_id = ? AND status = 'penalty' AND YEAR(attendance_date) = ?
    `,
      [emp.id, leaveYear],
    );

    let penaltyRate = 1.0;
    try {
      const [spRows] = await c.query("SELECT penalty_value FROM leave_plan_penalties WHERE leave_plan_id = (SELECT leave_plan_id FROM employees WHERE id = ?)", [emp.id]);
      if (spRows.length > 0 && spRows[0].penalty_value !== undefined) {
        penaltyRate = Number(spRows[0].penalty_value);
      }
    } catch (_) { }

    let penaltyLop = (dbPenalties[0].count || 0) * penaltyRate;

    // 2. Active 24h violations for days with no records
    const [empSettings] = await c.query(
      `
      SELECT e.id, e.attendance_policy_id, ap.name as attendance_policy_name, sp.start_time, mlt.threshold_hours as missing_log_threshold, wop.* 
      FROM employees e
      LEFT JOIN shift_policies sp ON e.shift_policy_id = sp.id
      LEFT JOIN missing_log_times mlt ON e.leave_plan_id = mlt.leave_plan_id
      LEFT JOIN weekly_off_policies wop ON e.weekly_off_policy_id = wop.id
      LEFT JOIN attendance_policies ap ON e.attendance_policy_id = ap.id
      WHERE e.id = ?
    `,
      [emp.id],
    );
    const employee = empSettings[0];
    const isNoAttendance = employee?.attendance_policy_name === 'No Attendance';
    if (isNoAttendance) {
      penaltyLop = 0;
    }

    if (employee && !isNoAttendance) {
      const now = new Date();
      if (leaveYear <= now.getFullYear()) {
        const startOfYear = new Date(leaveYear, 0, 1);
        const endDay =
          leaveYear < now.getFullYear()
            ? new Date(leaveYear, 11, 31)
            : new Date(now);
        endDay.setHours(0, 0, 0, 0);

        // Get existing attendance dates to avoid double counting
        const [existingDates] = await c.query(
          `
          SELECT attendance_date FROM attendance 
          WHERE employee_id = ? AND YEAR(attendance_date) = ?
        `,
          [emp.id, leaveYear],
        );
        const attDates = new Set(
          existingDates.map((a) => new Date(a.attendance_date).toDateString()),
        );

        // Get leaves for the year to avoid counting week-offs as absents if on leave
        const [yearLeaves] = await c.query(
          `
          SELECT * FROM leaves WHERE employee_id = ? AND status = 'approved' AND YEAR(start_date) = ?
        `,
          [emp.id, leaveYear],
        );

        const weekOffDays = [];
        if (employee.sunday_off) weekOffDays.push("sunday");
        if (employee.monday_off) weekOffDays.push("monday");
        if (employee.tuesday_off) weekOffDays.push("tuesday");
        if (employee.wednesday_off) weekOffDays.push("wednesday");
        if (employee.thursday_off) weekOffDays.push("thursday");
        if (employee.friday_off) weekOffDays.push("friday");
        if (employee.saturday_off) weekOffDays.push("saturday");

        let curr = new Date(startOfYear);
        while (curr < endDay) {
          const dStr = curr.toDateString();
          const weekday = curr
            .toLocaleDateString("en-US", { weekday: "long" })
            .toLowerCase();

          if (!attDates.has(dStr)) {
            // Check if leave
            const isLeave = yearLeaves.some(
              (l) =>
                curr >= new Date(l.start_date) && curr <= new Date(l.end_date),
            );
            if (!isLeave && !weekOffDays.includes(weekday)) {
              // Potential penalty
              const shiftStartStr = employee.start_time || "09:00:00";
              const [sh, sm] = shiftStartStr.split(":").map(Number);
              const shiftStart = new Date(curr);
              shiftStart.setHours(sh || 9, sm || 0, 0, 0);

              const threshold = new Date(shiftStart);
              const thresholdHours = employee.missing_log_threshold || 48;
              threshold.setHours(threshold.getHours() + thresholdHours);

              if (now > threshold) {
                penaltyLop += penaltyRate;
              }
            }
          }
          curr.setDate(curr.getDate() + 1);
        }
      }
    }

    if (penaltyLop > 0) {
      leaves.push({
        id: -1,
        employee_id: emp.id,
        leave_type_id: 0,
        start_date: null,
        end_date: null,
        total_days: penaltyLop,
        reason: "Attendance Penalties (Auto-calculated from missing logs)",
        status: "approved",
        applied_at: new Date(),
        type_name: "Loss of Pay (Attendance)",
        type_code: "LOP",
      });
    }

    c.end();
    res.json(leaves);
  } catch (error) {
    console.error("Error fetching my leaves:", error);
    res.status(500).json({ error: error.message });
  }
});

// Approve Leave (HR/Manager)
router.put("/approve/:leaveId", auth, async (req, res) => {
  try {
    const currentEmp = await findEmployeeByUserId(req.user.id);
    if (!currentEmp)
      return res.status(404).json({ error: "Employee not found" });

    const c = await db();
    await c.beginTransaction();

    // Get leave details with employee info
    const [leaves] = await c.query(
      `SELECT l.*, e.reporting_manager_id, lt.type_code
             FROM leaves l
             JOIN employees e ON l.employee_id = e.id
             LEFT JOIN leave_types lt ON l.leave_type_id = lt.id
             WHERE l.id = ?`,
      [req.params.leaveId],
    );

    if (leaves.length === 0) {
      await c.rollback();
      c.end();
      return res.status(404).json({ error: "Leave not found" });
    }

    const leave = leaves[0];

    // Check authorization: HR/Admin can approve any, Manager can only approve their team's leaves
    const isHR = ["admin", "hr"].includes(req.user.role);
    const isReportingManager = leave.reporting_manager_id === currentEmp.id;

    if (!isHR && !isReportingManager) {
      await c.rollback();
      c.end();
      return res
        .status(403)
        .json({ error: "You can only approve leaves for your direct reports" });
    }

    const leaveYear = new Date(leave.start_date).getFullYear();

    // Update leave status
    await c.query(
      `UPDATE leaves SET status = 'approved', approver_id = ?, approval_date = NOW() WHERE id = ?`,
      [req.user.id, req.params.leaveId],
    );

    // If Remote or WFH, update attendance approval_status to 'approved'
    if (["Remote", "WFH"].includes(leave.leave_type)) {
      await c.query(
        `UPDATE attendance
         SET approval_status = 'approved', work_mode = ?
         WHERE employee_id = ?
         AND attendance_date >= DATE(?) AND attendance_date <= DATE(?)`,
        [leave.leave_type, leave.employee_id, leave.start_date, leave.end_date],
      );
    }

    // Update employee leave balance
    const ltcode = (leave.type_code || "").toUpperCase();
    if (ltcode === "CL") {
      // For CL, available_days is derived from monthly allocation; update used_days only
      await c.query(
        `UPDATE employee_leave_balances SET used_days = used_days + ? WHERE employee_id = ? AND leave_type_id = ? AND leave_year = ?`,
        [leave.total_days, leave.employee_id, leave.leave_type_id, leaveYear],
      );
    } else {
      await c.query(
        `UPDATE employee_leave_balances 
             SET used_days = used_days + ?, available_days = available_days - ?
             WHERE employee_id = ? AND leave_type_id = ? AND leave_year = ?`,
        [
          leave.total_days,
          leave.total_days,
          leave.employee_id,
          leave.leave_type_id,
          leaveYear,
        ],
      );
    }

    // Update Inbox Notification
    const approveNotifType = leave.leave_type === "WFH" ? "Work From Home" : (leave.leave_type === "Remote" ? "Remote Login" : "Leave Request");
    await updateNotificationStatus(c, approveNotifType, req.params.leaveId, "Approved", currentEmp.id);

    await c.commit();
    c.end();

    res.json({ success: true, message: "Leave approved successfully" });
  } catch (error) {
    console.error("Error approving leave:", error);
    res.status(500).json({ error: error.message });
  }
});

// Reject Leave (HR/Manager)
router.put("/reject/:leaveId", auth, async (req, res) => {
  try {
    const currentEmp = await findEmployeeByUserId(req.user.id);
    if (!currentEmp)
      return res.status(404).json({ error: "Employee not found" });

    const { rejection_reason } = req.body;

    const c = await db();

    // Get leave details with employee info
    const [leaves] = await c.query(
      `SELECT l.*, e.reporting_manager_id 
             FROM leaves l
             JOIN employees e ON l.employee_id = e.id
             WHERE l.id = ?`,
      [req.params.leaveId],
    );

    if (leaves.length === 0) {
      c.end();
      return res.status(404).json({ error: "Leave not found" });
    }

    const leave = leaves[0];

    // Check authorization: HR/Admin can reject any, Manager can only reject their team's leaves
    const isHR = ["admin", "hr"].includes(req.user.role);
    const isReportingManager = leave.reporting_manager_id === currentEmp.id;

    if (!isHR && !isReportingManager) {
      c.end();
      return res
        .status(403)
        .json({ error: "You can only reject leaves for your direct reports" });
    }

    await c.query(
      `UPDATE leaves 
             SET status = 'rejected', approver_id = ?, approval_date = NOW(), rejection_reason = ?
             WHERE id = ?`,
      [req.user.id, rejection_reason, req.params.leaveId],
    );

    // If Remote or WFH, update attendance approval_status to 'rejected'
    if (["Remote", "WFH"].includes(leave.leave_type)) {
      await c.query(
        `UPDATE attendance
         SET approval_status = 'rejected'
         WHERE employee_id = ?
         AND attendance_date >= DATE(?) AND attendance_date <= DATE(?)`,
        [leave.employee_id, leave.start_date, leave.end_date],
      );
    }

    // Update Inbox Notification
    const rejectNotifType = leave.leave_type === "WFH" ? "Work From Home" : (leave.leave_type === "Remote" ? "Remote Login" : "Leave Request");
    await updateNotificationStatus(c, rejectNotifType, req.params.leaveId, "Rejected", currentEmp.id, reason);

    c.end();

    res.json({ success: true, message: "Leave rejected successfully" });
  } catch (error) {
    console.error("Error rejecting leave:", error);
    res.status(500).json({ error: error.message });
  }
});

// Cancel Leave Request (Employee Self-Service / HR / Manager)
router.put("/cancel/:leaveId", auth, async (req, res) => {
  try {
    const currentEmp = await findEmployeeByUserId(req.user.id);
    if (!currentEmp)
      return res.status(404).json({ error: "Employee not found" });

    const c = await db();
    await c.beginTransaction();

    // Get leave details with employee info
    const [leaves] = await c.query(
      `SELECT l.*, lt.type_code 
       FROM leaves l
       LEFT JOIN leave_types lt ON l.leave_type_id = lt.id
       WHERE l.id = ?`,
      [req.params.leaveId],
    );

    if (leaves.length === 0) {
      await c.rollback();
      c.end();
      return res.status(404).json({ error: "Leave request not found" });
    }

    const leave = leaves[0];

    // Check authorization: Employee can cancel their own, HR/Admin can cancel any
    const isHR = ["admin", "hr"].includes(req.user.role);
    const isOwner = leave.employee_id === currentEmp.id;

    if (!isHR && !isOwner) {
      await c.rollback();
      c.end();
      return res.status(403).json({ error: "You are not authorized to cancel this leave request" });
    }

    if (leave.status === "cancelled") {
      await c.rollback();
      c.end();
      return res.status(400).json({ error: "Leave request is already cancelled" });
    }

    if (leave.status === "rejected") {
      await c.rollback();
      c.end();
      return res.status(400).json({ error: "Cannot cancel a rejected leave request" });
    }

    const leaveYear = new Date(leave.start_date).getFullYear();

    // Update leave status to cancelled
    await c.query(
      `UPDATE leaves SET status = 'cancelled', updated_at = NOW() WHERE id = ?`,
      [req.params.leaveId],
    );

    // If the leave was already approved, revert the balance deduction
    if (leave.status === "approved") {
      const ltcode = (leave.type_code || "").toUpperCase();
      if (ltcode === "CL") {
        // For CL, only revert used_days
        await c.query(
          `UPDATE employee_leave_balances 
           SET used_days = GREATEST(0, used_days - ?) 
           WHERE employee_id = ? AND leave_type_id = ? AND leave_year = ?`,
          [leave.total_days, leave.employee_id, leave.leave_type_id, leaveYear],
        );
      } else {
        await c.query(
          `UPDATE employee_leave_balances 
           SET used_days = GREATEST(0, used_days - ?), available_days = available_days + ?
           WHERE employee_id = ? AND leave_type_id = ? AND leave_year = ?`,
          [
            leave.total_days,
            leave.total_days,
            leave.employee_id,
            leave.leave_type_id,
            leaveYear,
          ],
        );
      }
    }

    // Update Inbox Notification
    const cancelNotifType = leave.leave_type === "WFH" ? "Work From Home" : (leave.leave_type === "Remote" ? "Remote Login" : "Leave Request");
    await updateNotificationStatus(c, cancelNotifType, req.params.leaveId, "Cancelled", currentEmp.id);

    await c.commit();
    c.end();

    res.json({ success: true, message: "Leave request cancelled successfully" });
  } catch (error) {
    console.error("Error cancelling leave:", error);
    res.status(500).json({ error: error.message });
  }
});


// Get Pending Leaves (HR/Manager)
router.get("/pending", auth, async (req, res) => {
  try {
    const currentEmp = await findEmployeeByUserId(req.user.id);
    if (!currentEmp)
      return res.status(404).json({ error: "Employee not found" });

    const c = await db();

    // HR/Admin see all pending leaves, Managers see only their team's pending leaves
    const isHR = ["admin", "hr"].includes(req.user.role);
    let query = `
            SELECT 
                l.*,
                lt.type_name,
                lt.type_code,
                e.EmployeeNumber,
                e.FirstName,
                e.LastName,
                e.WorkEmail
            FROM leaves l
            INNER JOIN leave_types lt ON l.leave_type_id = lt.id
            INNER JOIN employees e ON l.employee_id = e.id
            WHERE l.status = 'pending'`;

    const params = [];
    if (!isHR) {
      query += ` AND e.reporting_manager_id = ?`;
      params.push(currentEmp.id);
    }

    query += ` ORDER BY l.applied_at ASC`;

    const [leaves] = await c.query(query, params);
    c.end();
    res.json(leaves);
  } catch (error) {
    console.error("Error fetching pending leaves:", error);
    res.status(500).json({ error: error.message });
  }
});

// Get Team Leave Report (HR/Manager) - Pending, Approved, Rejected
router.get("/team-report", auth, async (req, res) => {
  try {
    const currentEmp = await findEmployeeByUserId(req.user.id);
    if (!currentEmp)
      return res.status(404).json({ error: "Employee not found" });

    const { startDate, endDate, status } = req.query;
    const c = await db();

    // HR/Admin see all, Managers see only their team
    const isHR = ["admin", "hr"].includes(req.user.role);

    let query = `
            SELECT 
                l.*,
                lt.type_name,
                lt.type_code,
                e.EmployeeNumber,
                e.FirstName,
                e.LastName,
                e.FullName,
                e.WorkEmail,
                e.profile_image,
                u.full_name as approver_name
            FROM leaves l
            INNER JOIN leave_types lt ON l.leave_type_id = lt.id
            INNER JOIN employees e ON l.employee_id = e.id
            LEFT JOIN users u ON l.approver_id = u.id
            WHERE 1=1`;

    const params = [];

    if (!isHR) {
      query += ` AND e.reporting_manager_id = ?`;
      params.push(currentEmp.id);
    }

    if (startDate && endDate) {
      query += ` AND ((l.start_date BETWEEN ? AND ?) OR (l.end_date BETWEEN ? AND ?))`;
      params.push(startDate, endDate, startDate, endDate);
    }

    if (status) {
      query += ` AND l.status = ?`;
      params.push(status.toLowerCase());
    }

    query += ` ORDER BY l.applied_at DESC`;

    const [leaves] = await c.query(query, params);
    c.end();
    res.json(leaves);
  } catch (error) {
    console.error("Error fetching team leave report:", error);
    res.status(500).json({ error: error.message });
  }
});

// Get Employee Leaves (HR/Manager/Admin)
router.get("/employee/:employeeId", auth, roleAuth(["admin", "hr", "manager"]), async (req, res) => {
  try {
    const { employeeId } = req.params;
    const c = await db();
    const [leaves] = await c.query(
      `
            SELECT 
                l.*,
                lt.type_name,
                lt.type_code,
                u.full_name as approver_name
            FROM leaves l
            INNER JOIN leave_types lt ON l.leave_type_id = lt.id
            LEFT JOIN users u ON l.approver_id = u.id
            WHERE l.employee_id = ?
            ORDER BY l.applied_at DESC
        `,
      [employeeId],
    );
    c.end();
    res.json(leaves);
  } catch (error) {
    console.error("Error fetching employee leaves:", error);
    res.status(500).json({ error: error.message });
  }
});

/* ============================================
   WFH/REMOTE WORK REQUEST ENDPOINTS
   ============================================ */

// Get all WFH/Remote requests
router.get("/wfh-requests", auth, async (req, res) => {
  try {
    const { employeeId } = req.query;
    let targetEmpId;

    if (employeeId && ["admin", "hr", "manager"].includes(req.user.role)) {
      targetEmpId = employeeId;
    } else {
      const emp = await findEmployeeByUserId(req.user.id);
      if (!emp) return res.status(404).json({ error: "Employee not found" });
      targetEmpId = emp.id;
    }

    const c = await db();
    const [r] = await c.query(
      `SELECT l.*, e.FirstName, e.LastName, e.EmployeeNumber 
             FROM leaves l 
             LEFT JOIN employees e ON l.employee_id = e.id 
             WHERE l.employee_id = ? AND l.leave_type IN ('WFH', 'Remote') 
             ORDER BY l.applied_at DESC`,
      [targetEmpId],
    );
    c.end();
    res.json(r);
  } catch (error) {
    console.error("Error fetching WFH requests:", error);
    res.status(500).json({ error: error.message });
  }
});

// Get all pending WFH/Remote requests (HR/Manager)
router.get("/wfh-requests/pending", auth, async (req, res) => {
  try {
    // If user is not manager/hr/admin, return empty array
    if (!["admin", "hr", "manager"].includes(req.user.role)) {
      return res.json([]);
    }

    const c = await db();
    const [r] = await c.query(
      `SELECT l.*, e.FirstName, e.LastName, e.EmployeeNumber 
             FROM leaves l 
             LEFT JOIN employees e ON l.employee_id = e.id 
             WHERE l.leave_type IN ('WFH', 'Remote') AND l.status = 'pending' 
             ORDER BY l.applied_at ASC`,
    );
    c.end();

    console.log("[WFH-GET] Fetched pending WFH requests count:", r.length);
    if (r && r.length > 0) {
      console.log("[WFH-GET] First request:", {
        id: r[0].id,
        start_date: r[0].start_date,
        end_date: r[0].end_date,
        total_days: r[0].total_days,
        leave_type: r[0].leave_type,
        FirstName: r[0].FirstName,
        LastName: r[0].LastName,
      });
      console.log("[WFH-GET] All record data:", r[0]);
    }

    res.json(r);
  } catch (error) {
    console.error("[WFH-GET] Error fetching pending WFH requests:", error);
    res.status(500).json({ error: error.message });
  }
});

// Check if today has an approved WFH/Remote request
router.get("/wfh-check-today", auth, async (req, res) => {
  try {
    const emp = await findEmployeeByUserId(req.user.id);
    if (!emp) return res.status(404).json({ error: "Employee not found" });

    console.log("🔍 WFH Check - User ID:", req.user.id);
    console.log("🔍 WFH Check - Employee ID:", emp.id);

    const today = new Date().toISOString().split("T")[0];
    console.log("🔍 WFH Check - Today's date:", today);

    const c = await db();

    // First, let's see what WFH requests exist for this employee
    const [allRequests] = await c.query(
      `SELECT id, leave_type, start_date, end_date, status, DATE(start_date) as start_date_only 
             FROM leaves 
             WHERE employee_id = ? AND leave_type IN ('WFH', 'Remote')
             ORDER BY start_date DESC LIMIT 5`,
      [emp.id],
    );
    console.log("🔍 All WFH/Remote requests for employee:", allRequests);

    const [approved] = await c.query(
      `SELECT leave_type, start_date, end_date, status 
             FROM leaves 
             WHERE employee_id = ? 
             AND DATE(start_date) <= DATE(?) 
             AND DATE(end_date) >= DATE(?)
             AND leave_type IN ('WFH', 'Remote') 
             AND status = 'approved' 
             LIMIT 1`,
      [emp.id, today, today],
    );

    const [pending] = await c.query(
      `SELECT leave_type, start_date, end_date, status 
             FROM leaves 
             WHERE employee_id = ? 
             AND DATE(start_date) <= DATE(?) 
             AND DATE(end_date) >= DATE(?)
             AND leave_type IN ('WFH', 'Remote') 
             AND status = 'pending' 
             LIMIT 1`,
      [emp.id, today, today],
    );

    // Check if employee has attendance or punch records with Remote today
    let hadRemoteWorkToday = false;
    try {
      const [remotePunches] = await c.query(
        `SELECT ap.id 
         FROM attendance_punches ap 
         WHERE ap.employee_id = ? AND (ap.punch_date = ? OR DATE(ap.punch_time) = ?) 
         AND (ap.notes LIKE '%Remote%' OR ap.location = 'Remote')
         LIMIT 1`,
        [emp.id, today, today]
      );
      const [remoteAtt] = await c.query(
        `SELECT id FROM attendance 
         WHERE employee_id = ? AND attendance_date = ? AND work_mode = 'Remote'
         LIMIT 1`,
        [emp.id, today]
      );
      hadRemoteWorkToday = remotePunches.length > 0 || remoteAtt.length > 0;
    } catch (checkErr) {
      console.warn("Could not check remote punches for today:", checkErr.message);
    }

    console.log("🔍 Matching WFH request - Approved:", approved, "Pending:", pending, "hadRemoteWorkToday:", hadRemoteWorkToday);

    const hasApprovedRemote = approved.some((r) => r.leave_type === "Remote") || hadRemoteWorkToday;
    const hasPendingRemote = pending.some((r) => r.leave_type === "Remote");
    const hasApprovedWFH = approved.some((r) => r.leave_type === "WFH");
    const hasPendingWFH = pending.some((r) => r.leave_type === "WFH");
    const hasRemote = hasApprovedRemote || hasPendingRemote;
    const hasWFH = hasApprovedWFH || hasPendingWFH;

    c.end();
    res.json({
      has_wfh: hasWFH,
      has_approved_wfh: hasApprovedWFH,
      has_pending_wfh: hasPendingWFH,
      wfh_status: hasApprovedWFH ? "approved" : (hasPendingWFH ? "pending" : null),
      has_remote: hasRemote,
      has_approved_remote: hasApprovedRemote,
      has_pending_remote: hasPendingRemote,
      remote_status: hasApprovedRemote ? "approved" : (hasPendingRemote ? "pending" : null),
      work_mode: hasRemote ? "Remote" : (hasWFH ? "WFH" : (approved.length > 0 ? approved[0].leave_type : "Office")),
      has_pending: pending.length > 0,
      pending_work_mode: pending.length > 0 ? pending[0].leave_type : null,
      has_raised_remote: hasRemote,
      had_remote_work: hadRemoteWorkToday,
    });
  } catch (error) {
    console.error("Error checking WFH status:", error);
    res.status(500).json({ error: error.message });
  }
});

// Request WFH/Remote work
router.post("/wfh-request", auth, async (req, res) => {
  try {
    console.log(
      "[WFH-DEBUG] Received WFH request:",
      JSON.stringify(req.body, null, 2),
    );

    const emp = await findEmployeeByUserId(req.user.id);
    if (!emp) return res.status(404).json({ error: "Employee not found" });

    const { start_date, end_date, total_days, work_mode, reason, date } =
      req.body;

    console.log(
      "[WFH-DEBUG] Extracted fields - start_date:",
      start_date,
      "end_date:",
      end_date,
      "total_days:",
      total_days,
      "work_mode:",
      work_mode,
    );

    // Support both single date and date range
    const finalStartDate = start_date || date;
    const finalEndDate = end_date || date;
    let finalTotalDays = total_days || 1;

    console.log(
      "[WFH-DEBUG] Final values - start:",
      finalStartDate,
      "end:",
      finalEndDate,
      "days:",
      finalTotalDays,
    );

    if (!finalStartDate || !finalEndDate || !work_mode) {
      console.log("[WFH-DEBUG] Validation failed - Required fields missing");
      return res
        .status(400)
        .json({ error: "Start date, end date and work mode are required" });
    }

    if (!["WFH", "Remote"].includes(work_mode)) {
      console.log(
        "[WFH-DEBUG] Validation failed - Invalid work mode:",
        work_mode,
      );
      return res.status(400).json({ error: "Work mode must be WFH or Remote" });
    }

    // Calculate total_days if not provided or is 0 or less
    if (!total_days || total_days <= 0 || total_days === null) {
      const start = new Date(finalStartDate);
      const end = new Date(finalEndDate);
      const diffTime = Math.abs(end.getTime() - start.getTime());
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
      finalTotalDays = diffDays;
      console.log("[WFH-DEBUG] Calculated total_days:", finalTotalDays);
    }

    const c = await db();
    await c.beginTransaction();

    // CHECK FOR DUPLICATE/OVERLAPPING REQUESTS (pending or approved only)
    console.log(`[WFH-DEBUG] Checking for overlapping ${work_mode} requests...`);
    const [existingWFH] = await c.query(
      `SELECT id, start_date, end_date, status, leave_type 
       FROM leaves 
       WHERE employee_id = ? 
       AND leave_type = ?
       AND (status = 'pending' OR status = 'approved')
       AND DATE(start_date) <= ? 
       AND DATE(end_date) >= ?`,
      [emp.id, work_mode, finalEndDate, finalStartDate],
    );

    console.log(`[WFH-DEBUG] Found existing ${work_mode} requests:`, existingWFH.length);
    if (existingWFH.length > 0) {
      existingWFH.forEach((req) => {
        console.log(
          `[WFH-DEBUG] Conflicting request - ID: ${req.id}, Start: ${req.start_date}, End: ${req.end_date}, Status: ${req.status}`,
        );
      });

      await c.rollback();
      c.end();

      const conflictingReq = existingWFH[0];
      return res.status(400).json({
        error: `You already have a ${conflictingReq.status} ${work_mode} request from ${conflictingReq.start_date} to ${conflictingReq.end_date}. You cannot apply for ${work_mode} on overlapping dates.`,
        conflictingRequest: {
          id: conflictingReq.id,
          start_date: conflictingReq.start_date,
          end_date: conflictingReq.end_date,
          status: conflictingReq.status,
        },
      });
    }

    const [result] = await c.query(
      `INSERT INTO leaves 
             (employee_id, leave_type, start_date, end_date, total_days, reason, status, applied_at)
             VALUES (?, ?, ?, ?, ?, ?, 'pending', NOW())`,
      [
        emp.id,
        work_mode,
        finalStartDate,
        finalEndDate,
        finalTotalDays,
        reason || `${work_mode} request`,
      ],
    );

    // Create Inbox Notification for WFH/Remote
    const notifRequestType = work_mode === "Remote" ? "Remote Login" : "Work From Home";
    await createInboxNotification(
      c,
      emp.id,
      emp.reporting_manager_id,
      notifRequestType,
      result.insertId,
      `${work_mode} Request - ${emp.FullName || 'Employee'}`,
      `Requested ${work_mode} from ${finalStartDate} to ${finalEndDate}. Reason: ${reason || 'N/A'}`,
      "Medium",
      { start_date: finalStartDate, end_date: finalEndDate, total_days: finalTotalDays, reason: reason || `${work_mode} request`, work_mode }
    );

    // Automatic clock-in punch if employee requested Remote or WFH work covering today
    const today = toMySQLDate(new Date()) || new Date().toISOString().split("T")[0];
    const now = toMySQLDateTime(new Date());
    const isTodayCovered = (finalStartDate <= today && finalEndDate >= today);
    let autoClockedIn = false;

    if (["Remote", "WFH"].includes(work_mode) && isTodayCovered) {
      const ip_address =
        req.headers["cf-connecting-ip"] ||
        req.headers["x-real-ip"] ||
        req.headers["x-client-ip"] ||
        req.headers["x-forwarded-for"] ||
        req.ip ||
        req.socket?.remoteAddress;
      const device_info = req.headers["user-agent"];
      const location = work_mode === "Remote" ? "Remote" : "Home";
      const punchNote = reason ? `${work_mode} Clock-In: ${reason}` : `${work_mode} Clock-In`;

      // Check if employee already has an active punch-in right now
      const [lastPunch] = await c.query(
        `SELECT punch_type, punch_time
         FROM attendance_punches
         WHERE employee_id = ?
         ORDER BY punch_time DESC, id DESC
         LIMIT 1`,
        [emp.id]
      );

      // Check or create daily attendance row for today
      let [attRows] = await c.query(
        `SELECT id, first_check_in FROM attendance WHERE employee_id = ? AND attendance_date = ?`,
        [emp.id, today]
      );
      let attendanceId;
      if (attRows.length === 0) {
        const [newAtt] = await c.query(
          `INSERT INTO attendance
           (employee_id, attendance_date, punch_date, first_check_in, work_mode, location, status, approval_status, notes)
           VALUES (?, ?, ?, ?, ?, ?, 'present', 'pending', ?)`,
          [emp.id, today, today, now, work_mode, location, reason || `${work_mode} Request`]
        );
        attendanceId = newAtt.insertId;
      } else {
        attendanceId = attRows[0].id;
        await c.query(
          `UPDATE attendance
           SET work_mode = ?, location = ?, approval_status = 'pending',
               status = 'present',
               first_check_in = COALESCE(first_check_in, ?)
           WHERE id = ?`,
          [work_mode, location, now, attendanceId]
        );
      }

      // If employee is not already punched in, automatically record punch
      if (lastPunch.length === 0 || lastPunch[0].punch_type !== 'in') {
        await c.query(
          `INSERT INTO attendance_punches
           (attendance_id, employee_id, punch_type, punch_time, punch_date, ip_address, device_info, location, notes)
           VALUES (?, ?, 'in', ?, ?, ?, ?, ?, ?)`,
          [
            attendanceId,
            emp.id,
            now,
            today,
            ip_address ? String(ip_address).substring(0, 50) : null,
            device_info ? String(device_info).substring(0, 255) : null,
            location,
            punchNote
          ]
        );
      }
      autoClockedIn = true;
    }

    await c.commit();
    c.end();

    console.log(
      "[WFH-DEBUG] Successfully inserted record with ID:",
      result.insertId,
      "start:",
      finalStartDate,
      "end:",
      finalEndDate,
      "days:",
      finalTotalDays,
      "autoClockedIn:",
      autoClockedIn
    );

    res.json({
      success: true,
      id: result.insertId,
      message: autoClockedIn
        ? `${work_mode} request submitted and ${work_mode} Clock-In recorded successfully. Pending manager/HR approval.`
        : `${work_mode} request submitted successfully. Pending manager/HR approval.`,
      clocked_in: autoClockedIn,
    });
  } catch (error) {
    console.error("[WFH-DEBUG] Error submitting WFH request:", error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// Comp Off Requests
// ============================================

// 1. Submit a Comp Off Request
router.post("/comp-off/request", auth, async (req, res) => {
  try {
    const emp = await findEmployeeByUserId(req.user.id);
    if (!emp) return res.status(404).json({ error: "Employee not found" });

    const { date_worked, total_days, reason } = req.body;
    if (!date_worked || !total_days || !reason) {
      return res.status(400).json({ error: "All fields are required" });
    }

    const workedDate = new Date(date_worked);
    const today = new Date();
    today.setHours(23, 59, 59, 999); // Allow requests for today
    if (workedDate > today) {
      return res.status(400).json({ error: "Cannot request Comp Off for a future date" });
    }

    const c = await db();

    // Check for duplicate pending or approved requests for same date
    const [existing] = await c.query(
      `SELECT id, status FROM comp_off_requests 
       WHERE employee_id = ? AND date_worked = ? AND status IN ('pending', 'approved')`,
      [emp.id, date_worked]
    );

    if (existing.length > 0) {
      c.end();
      return res.status(400).json({ 
        error: `You already have a ${existing[0].status} Comp Off request for this date.` 
      });
    }

    const [result] = await c.query(
      `INSERT INTO comp_off_requests (employee_id, date_worked, total_days, reason, status)
       VALUES (?, ?, ?, ?, 'pending')`,
      [emp.id, date_worked, total_days, reason]
    );

    // Create Inbox Notification for reporting manager
    await createInboxNotification(
      c,
      emp.id,
      emp.reporting_manager_id,
      "Comp Off Request",
      result.insertId,
      `Comp Off Request - ${emp.FullName || 'Employee'}`,
      `Requested ${total_days} day(s) Comp Off for date worked: ${date_worked}. Reason: ${reason || 'N/A'}`,
      "Medium",
      { date_worked, total_days, reason }
    );

    c.end();
    res.json({ success: true, message: "Comp Off request submitted successfully" });
  } catch (error) {
    console.error("Error submitting Comp Off request:", error);
    res.status(500).json({ error: error.message });
  }
});

// 2. Get Employee's Own Comp Off Requests
router.get("/comp-off/my-requests", auth, async (req, res) => {
  try {
    const emp = await findEmployeeByUserId(req.user.id);
    if (!emp) return res.status(404).json({ error: "Employee not found" });

    const c = await db();
    const [requests] = await c.query(
      `SELECT cor.*, u.full_name AS approver_name
       FROM comp_off_requests cor
       LEFT JOIN users u ON cor.approver_id = u.id
       WHERE cor.employee_id = ?
       ORDER BY cor.created_at DESC`,
      [emp.id]
    );
    c.end();
    res.json(requests);
  } catch (error) {
    console.error("Error fetching own Comp Off requests:", error);
    res.status(500).json({ error: error.message });
  }
});

// 3. Get Pending Comp Off Requests (Manager / HR)
router.get("/comp-off/pending", auth, async (req, res) => {
  try {
    const currentEmp = await findEmployeeByUserId(req.user.id);
    if (!currentEmp) return res.status(404).json({ error: "Employee not found" });

    const isHR = ["admin", "hr"].includes(req.user.role);
    const c = await db();

    let query = `
      SELECT cor.*, e.EmployeeNumber, e.FirstName, e.LastName
      FROM comp_off_requests cor
      INNER JOIN employees e ON cor.employee_id = e.id
      WHERE cor.status = 'pending'`;

    const params = [];
    if (!isHR) {
      query += ` AND e.reporting_manager_id = ?`;
      params.push(currentEmp.id);
    }

    query += ` ORDER BY cor.created_at ASC`;

    const [requests] = await c.query(query, params);
    c.end();
    res.json(requests);
  } catch (error) {
    console.error("Error fetching pending Comp Off requests:", error);
    res.status(500).json({ error: error.message });
  }
});

// 4. Approve a Comp Off Request
router.put("/comp-off/approve/:id", auth, async (req, res) => {
  try {
    const currentEmp = await findEmployeeByUserId(req.user.id);
    if (!currentEmp) return res.status(404).json({ error: "Employee not found" });

    const c = await db();
    await c.beginTransaction();

    // Get the request details
    const [requests] = await c.query(
      `SELECT cor.*, e.reporting_manager_id 
       FROM comp_off_requests cor
       JOIN employees e ON cor.employee_id = e.id
       WHERE cor.id = ?`,
      [req.params.id]
    );

    if (requests.length === 0) {
      await c.rollback();
      c.end();
      return res.status(404).json({ error: "Request not found" });
    }

    const request = requests[0];

    if (request.status !== "pending") {
      await c.rollback();
      c.end();
      return res.status(400).json({ error: "Request is already processed" });
    }

    // Check auth: HR/Admin or reporting manager
    const isHR = ["admin", "hr"].includes(req.user.role);
    const isReportingManager = request.reporting_manager_id === currentEmp.id;

    if (!isHR && !isReportingManager) {
      await c.rollback();
      c.end();
      return res.status(403).json({ error: "You can only approve requests for your direct reports" });
    }

    // 1. Update status in comp_off_requests
    await c.query(
      `UPDATE comp_off_requests SET status = 'approved', approver_id = ?, approval_date = NOW() WHERE id = ?`,
      [req.user.id, req.params.id]
    );

    // 2. Find COMP_OFF leave type ID
    const [leaveTypes] = await c.query(
      `SELECT id FROM leave_types WHERE type_code = 'COMP_OFF'`
    );

    if (leaveTypes.length === 0) {
      await c.rollback();
      c.end();
      return res.status(500).json({ error: "COMP_OFF leave type not found in database" });
    }

    const compOffTypeId = leaveTypes[0].id;
    const leaveYear = new Date(request.date_worked).getFullYear();

    // 3. Update or Insert leave balance
    await c.query(
      `INSERT INTO employee_leave_balances 
         (employee_id, leave_type_id, leave_year, allocated_days, used_days, carry_forward_days, available_days)
       VALUES (?, ?, ?, ?, 0, 0, ?)
       ON DUPLICATE KEY UPDATE 
         allocated_days = allocated_days + ?,
         available_days = available_days + ?`,
      [
        request.employee_id,
        compOffTypeId,
        leaveYear,
        request.total_days,
        request.total_days,
        request.total_days,
        request.total_days
      ]
    );

    await c.commit();

    // Update Inbox Notification
    await updateNotificationStatus(c, "Comp Off Request", req.params.id, "Approved");

    c.end();
    res.json({ success: true, message: "Comp Off request approved successfully" });
  } catch (error) {
    console.error("Error approving Comp Off request:", error);
    res.status(500).json({ error: error.message });
  }
});

// 5. Reject a Comp Off Request
router.put("/comp-off/reject/:id", auth, async (req, res) => {
  try {
    const currentEmp = await findEmployeeByUserId(req.user.id);
    if (!currentEmp) return res.status(404).json({ error: "Employee not found" });

    const { rejection_reason } = req.body;
    if (!rejection_reason || !rejection_reason.trim()) {
      return res.status(400).json({ error: "Rejection reason is required" });
    }

    const c = await db();
    await c.beginTransaction();

    const [requests] = await c.query(
      `SELECT cor.*, e.reporting_manager_id 
       FROM comp_off_requests cor
       JOIN employees e ON cor.employee_id = e.id
       WHERE cor.id = ?`,
      [req.params.id]
    );

    if (requests.length === 0) {
      await c.rollback();
      c.end();
      return res.status(404).json({ error: "Request not found" });
    }

    const request = requests[0];

    if (request.status !== "pending") {
      await c.rollback();
      c.end();
      return res.status(400).json({ error: "Request is already processed" });
    }

    const isHR = ["admin", "hr"].includes(req.user.role);
    const isReportingManager = request.reporting_manager_id === currentEmp.id;

    if (!isHR && !isReportingManager) {
      await c.rollback();
      c.end();
      return res.status(403).json({ error: "You can only reject requests for your direct reports" });
    }

    await c.query(
      `UPDATE comp_off_requests 
       SET status = 'rejected', approver_id = ?, approval_date = NOW(), rejection_reason = ? 
       WHERE id = ?`,
      [req.user.id, rejection_reason, req.params.id]
    );

    await c.commit();

    // Update Inbox Notification
    await updateNotificationStatus(c, "Comp Off Request", req.params.id, "Rejected", rejection_reason);

    c.end();
    res.json({ success: true, message: "Comp Off request rejected successfully" });
  } catch (error) {
    console.error("Error rejecting Comp Off request:", error);
    res.status(500).json({ error: error.message });
  }
});

// 6. Cancel a Comp Off Request (Employee Self-Service / HR / Manager)
router.put("/comp-off/cancel/:id", auth, async (req, res) => {
  let c;
  try {
    const currentEmp = await findEmployeeByUserId(req.user.id);
    if (!currentEmp)
      return res.status(404).json({ error: "Employee not found" });

    c = await db();
    await c.beginTransaction();

    // Get the request details
    const [requests] = await c.query(
      `SELECT * FROM comp_off_requests WHERE id = ?`,
      [req.params.id]
    );

    if (requests.length === 0) {
      await c.rollback();
      c.end();
      return res.status(404).json({ error: "Comp Off request not found" });
    }

    const request = requests[0];

    // Authorization: Employee can cancel their own, HR/Admin can cancel any
    const isHR = ["admin", "hr"].includes(req.user.role);
    const isOwner = request.employee_id === currentEmp.id;

    if (!isHR && !isOwner) {
      await c.rollback();
      c.end();
      return res.status(403).json({ error: "You are not authorized to cancel this Comp Off request" });
    }

    if (request.status === "cancelled") {
      await c.rollback();
      c.end();
      return res.status(400).json({ error: "Comp Off request is already cancelled" });
    }

    if (request.status === "rejected") {
      await c.rollback();
      c.end();
      return res.status(400).json({ error: "Cannot cancel a rejected Comp Off request" });
    }

    // Update status to cancelled
    await c.query(
      `UPDATE comp_off_requests SET status = 'cancelled', updated_at = NOW() WHERE id = ?`,
      [req.params.id]
    );

    // If it was approved, we must revert the balance addition!
    if (request.status === "approved") {
      const [leaveTypes] = await c.query(
        `SELECT id FROM leave_types WHERE type_code = 'COMP_OFF'`
      );

      if (leaveTypes.length > 0) {
        const compOffTypeId = leaveTypes[0].id;
        const leaveYear = new Date(request.date_worked).getFullYear();

        // Subtract from allocated and available days
        await c.query(
          `UPDATE employee_leave_balances 
           SET 
             allocated_days = GREATEST(0, allocated_days - ?),
             available_days = GREATEST(0, available_days - ?)
           WHERE employee_id = ? AND leave_type_id = ? AND leave_year = ?`,
          [
            request.total_days,
            request.total_days,
            request.employee_id,
            compOffTypeId,
            leaveYear
          ]
        );
      }
    }

    await c.commit();

    // Update Inbox Notification
    await updateNotificationStatus(c, "Comp Off Request", req.params.id, "Cancelled");

    c.end();

    res.json({ success: true, message: "Comp Off request cancelled successfully" });
  } catch (error) {
    console.error("Error cancelling Comp Off request:", error);
    if (c) {
      try {
        await c.rollback();
      } catch (rollbackErr) {
        console.error("Rollback failed:", rollbackErr);
      }
      try {
        c.end();
      } catch (endErr) {
        console.error("Connection end failed:", endErr);
      }
    }
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
