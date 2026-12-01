/**
 * EMPLOYEE ROUTES
 * Handles all employee CRUD operations, search, and management
 */

const express = require("express");
const router = express.Router();
const multer = require("multer");
const path = require("path");
const { db } = require("../config/database");
const { auth, admin, hr, manager } = require("../middleware/auth");
const {
  findEmployeeByUserId,
  filterEmployeeUpdateData,
  canViewEmployee,
  maskSensitiveData
} = require("../utils/helpers");
const { getSubordinateEmployeeIds } = require("../utils/org-tree");

// Configure multer for profile image upload
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, "uploads/profile_images/");
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, "profile-" + uniqueSuffix + path.extname(file.originalname));
  },
});

const uploadProfileImage = multer({
  storage: storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: function (req, file, cb) {
    const allowedTypes = /jpeg|jpg|png|gif/;
    const extname = allowedTypes.test(
      path.extname(file.originalname).toLowerCase(),
    );
    const mimetype = allowedTypes.test(file.mimetype);

    if (mimetype && extname) {
      return cb(null, true);
    } else {
      cb(new Error("Only image files are allowed!"));
    }
  },
});

/* ============ DATE FORMATTING HELPER ============ */

/**
 * Convert a Date object or ISO string to a plain YYYY-MM-DD string in IST (Asia/Kolkata).
 * Prevents timezone conversion issues when sending date fields to the frontend.
 */
const formatDateField = function(val) {
  if (!val) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    if (trimmed.includes('T') || trimmed.includes(' ')) {
      const d = new Date(trimmed);
      if (!isNaN(d.getTime())) {
        return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
      }
      return trimmed.split(/[T ]/)[0];
    }
    return trimmed;
  }
  if (val instanceof Date) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(val);
  }
  return null;
};

/**
 * Normalize date fields in an employee record so they are always
 * plain YYYY-MM-DD strings in IST when sent to the client.
 */
const formatEmployeeDates = function(emp) {
  if (!emp) return emp;
  const dateFields = [
    'DateOfBirth',
    'DateJoined',
    'date_of_birth',
    'date_of_joining',
    'joining_date',
    'exit_date',
    'resignation_date',
    'last_working_day',
    'confirmation_date',
    'probation_end_date',
    'created_at',
    'updated_at'
  ];
  const result = { ...emp };
  for (const field of dateFields) {
    if (result[field] !== undefined && result[field] !== null) {
      result[field] = formatDateField(result[field]);
    }
  }
  return result;
};

/* ============ EMPLOYEE MASTER ============ */

// Get all employees with pagination & filters
router.get("/", auth, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(5000, Math.max(1, parseInt(req.query.limit) || 20));
    const offset = (page - 1) * limit;
    const q = (req.query.q || "").trim();
    const status = (req.query.status || "").trim();

    let queryStr = `
      SELECT 
          e.*, 
          d.name as department_name, 
          des.name as designation_name,
          COALESCE(
            (SELECT CASE 
                      WHEN combined.notes LIKE '%OUT Missing%' OR combined.notes LIKE '%Auto Clock-Out%' THEN 'Not In Yet'
                      WHEN combined.punch_type = 'in' THEN 'In'
                      WHEN combined.punch_type = 'out' THEN 'Out'
                      ELSE 'In'
                    END
             FROM (
               SELECT punch_type, punch_time, notes
               FROM attendance_punches
               WHERE employee_id = e.id AND punch_date = CURDATE()
               UNION ALL
               SELECT CASE WHEN direction = 'out' THEN 'out' ELSE 'in' END as punch_type, punch_time, 'Biometric' as notes
               FROM biometric_punches
               WHERE employee_id = e.id AND punch_date = CURDATE()
             ) combined
             ORDER BY combined.punch_time DESC
             LIMIT 1),
            (SELECT 'On Leave'
             FROM leaves lv
             WHERE lv.employee_id = e.id AND lv.status = 'approved' AND CURDATE() BETWEEN lv.start_date AND lv.end_date
               AND (lv.leave_type IS NULL OR (lv.leave_type NOT IN ('WFH', 'Remote', 'Work From Home', 'Remote Login') AND lv.leave_type NOT LIKE '%WFH%' AND lv.leave_type NOT LIKE '%Remote%'))
             LIMIT 1),
            'Not In Yet'
          ) AS attendance_status
      FROM employees e
      LEFT JOIN departments d ON e.DepartmentId = d.id
      LEFT JOIN designations des ON e.DesignationId = des.id
      WHERE 1=1
    `;
    let countQueryStr = `SELECT COUNT(*) as total FROM employees e WHERE 1=1`;
    const params = [];
    const countParams = [];

    if (status) {
      queryStr += " AND e.EmploymentStatus = ?";
      countQueryStr += " AND e.EmploymentStatus = ?";
      params.push(status);
      countParams.push(status);
    }

    if (q) {
      queryStr += " AND (e.FirstName LIKE ? OR e.LastName LIKE ? OR e.WorkEmail LIKE ? OR e.EmployeeNumber LIKE ?)";
      countQueryStr += " AND (e.FirstName LIKE ? OR e.LastName LIKE ? OR e.WorkEmail LIKE ? OR e.EmployeeNumber LIKE ?)";
      const likeParam = `%${q}%`;
      params.push(likeParam, likeParam, likeParam, likeParam);
      countParams.push(likeParam, likeParam, likeParam, likeParam);
    }

    queryStr += " ORDER BY e.id DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const c = await db();
    const [r] = await c.query(queryStr, params);
    const [countResult] = await c.query(countQueryStr, countParams);
    c.end();

    res.json({
      data: r.map(emp => formatEmployeeDates(emp)),
      pagination: {
        page,
        limit,
        total: countResult[0].total,
        pages: Math.ceil(countResult[0].total / limit)
      }
    });
  } catch (error) {
    console.error("Error fetching employees:", error);
    res.status(500).json({ error: error.message || "Failed to fetch employees" });
  }
});

// Get my team (reporting team if manager, co-team if employee)
router.get("/my-team/list", auth, async (req, res) => {
  console.log("=== GET /my-team/list called ===");
  console.log("User ID:", req.user?.id);
  console.log("User Role:", req.user?.role);

  try {
    const emp = await findEmployeeByUserId(req.user.id);
    console.log(
      "Employee found:",
      emp ? `${emp.FirstName} ${emp.LastName} (ID: ${emp.id})` : "NOT FOUND",
    );

    if (!emp) {
      console.log("Employee not found for user ID:", req.user.id);
      return res.status(404).json({ error: "Employee not found" });
    }

    const c = await db();

    // NEW: If user is HR or Admin, return ALL working employees
    const userRole = req.user.role ? req.user.role.toLowerCase() : '';
    if (userRole === 'hr' || userRole === 'admin') {
      console.log(`User role is ${req.user.role}, fetching all working employees`);
      const [allEmployees] = await c.query(
        `SELECT 
                e.*,
                d.name as department_name,
                des.name as designation_name,
                l.name as location_name,
                COALESCE(
                  (SELECT CASE 
                            WHEN combined.notes LIKE '%OUT Missing%' OR combined.notes LIKE '%Auto Clock-Out%' THEN 'Not In Yet'
                            WHEN combined.punch_type = 'in' THEN 'In'
                            WHEN combined.punch_type = 'out' THEN 'Out'
                            ELSE 'In'
                          END
                   FROM (
                     SELECT punch_type, punch_time, notes
                     FROM attendance_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                     UNION ALL
                     SELECT CASE WHEN direction = 'out' THEN 'out' ELSE 'in' END as punch_type, punch_time, 'Biometric' as notes
                     FROM biometric_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                   ) combined
                   ORDER BY combined.punch_time DESC
                   LIMIT 1),
                  (SELECT 'On Leave'
                   FROM leaves lv
                   WHERE lv.employee_id = e.id AND lv.status = 'approved' AND CURDATE() BETWEEN lv.start_date AND lv.end_date
                     AND (lv.leave_type IS NULL OR (lv.leave_type NOT IN ('WFH', 'Remote', 'Work From Home', 'Remote Login') AND lv.leave_type NOT LIKE '%WFH%' AND lv.leave_type NOT LIKE '%Remote%'))
                   LIMIT 1),
                  'Not In Yet'
                ) AS attendance_status
             FROM employees e
             LEFT JOIN departments d ON e.DepartmentId = d.id
             LEFT JOIN designations des ON e.DesignationId = des.id
             LEFT JOIN locations l ON e.LocationId = l.id
             WHERE e.EmploymentStatus = 'Working'
             ORDER BY e.FirstName, e.LastName`
      );

      console.log("Total employees returned for HR/Admin:", allEmployees.length);
      c.end();
      return res.json({
        type: "all_employees",
        team: allEmployees.map(emp => formatEmployeeDates(emp)),
        message: "All Employees (HR/Admin View)",
      });
    }

    // Check if user is a manager (has reporting team members) - only working employees
    console.log("Checking reporting team for employee ID:", emp.id);
    const [reportingTeam] = await c.query(
      `SELECT 
                e.*,
                d.name as department_name,
                des.name as designation_name,
                l.name as location_name,
                COALESCE(
                  (SELECT CASE 
                            WHEN combined.notes LIKE '%OUT Missing%' OR combined.notes LIKE '%Auto Clock-Out%' THEN 'Not In Yet'
                            WHEN combined.punch_type = 'in' THEN 'In'
                            WHEN combined.punch_type = 'out' THEN 'Out'
                            ELSE 'In'
                          END
                   FROM (
                     SELECT punch_type, punch_time, notes
                     FROM attendance_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                     UNION ALL
                     SELECT CASE WHEN direction = 'out' THEN 'out' ELSE 'in' END as punch_type, punch_time, 'Biometric' as notes
                     FROM biometric_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                   ) combined
                   ORDER BY combined.punch_time DESC
                   LIMIT 1),
                  (SELECT 'On Leave'
                   FROM leaves lv
                   WHERE lv.employee_id = e.id AND lv.status = 'approved' AND CURDATE() BETWEEN lv.start_date AND lv.end_date
                     AND (lv.leave_type IS NULL OR (lv.leave_type NOT IN ('WFH', 'Remote', 'Work From Home', 'Remote Login') AND lv.leave_type NOT LIKE '%WFH%' AND lv.leave_type NOT LIKE '%Remote%'))
                   LIMIT 1),
                  'Not In Yet'
                ) AS attendance_status
             FROM employees e
             LEFT JOIN departments d ON e.DepartmentId = d.id
             LEFT JOIN designations des ON e.DesignationId = des.id
             LEFT JOIN locations l ON e.LocationId = l.id
             WHERE e.reporting_manager_id = ? AND e.EmploymentStatus = 'Working'
             ORDER BY e.FirstName, e.LastName`,
      [emp.id],
    );

    console.log("Reporting team count:", reportingTeam.length);

    // If has reporting team, return them
    if (reportingTeam.length > 0) {
      c.end();
      console.log("Returning reporting team:", reportingTeam.length, "members");
      return res.json({
        type: "reporting_team",
        team: reportingTeam.map(emp => formatEmployeeDates(emp)),
        message: "Your reporting team",
      });
    }

    // Otherwise, return co-team members (people with same reporting manager) - only working employees
    console.log("Employee reporting_manager_id:", emp.reporting_manager_id);
    if (emp.reporting_manager_id) {
      const [coTeam] = await c.query(
        `SELECT 
                    e.*,
                    d.name as department_name,
                    des.name as designation_name,
                    l.name as location_name
                 FROM employees e
                 LEFT JOIN departments d ON e.DepartmentId = d.id
                 LEFT JOIN designations des ON e.DesignationId = des.id
                 LEFT JOIN locations l ON e.LocationId = l.id
                 WHERE e.reporting_manager_id = ? AND e.id != ? AND e.EmploymentStatus = 'Working'
                 ORDER BY e.FirstName, e.LastName`,
        [emp.reporting_manager_id, emp.id],
      );

      console.log("Co-team count:", coTeam.length);
      c.end();
      return res.json({
        type: "co_team",
        team: coTeam.map(emp => formatEmployeeDates(emp)),
        message: "Your team members",
      });
    }

    // No team found
    console.log("No team found");
    c.end();
    res.json({
      type: "none",
      team: [],
      message: "No team members found",
    });
  } catch (error) {
    console.error("Error fetching team:", error);
    res.status(500).json({ error: error.message || "Failed to fetch team" });
  }
});

// Create new employee
router.post("/", auth, admin, async (req, res) => {
  try {
    // Validate required fields
    const requiredFields = ['FirstName', 'LastName', 'WorkEmail', 'EmploymentStatus'];
    for (const field of requiredFields) {
      if (!req.body[field]) {
        return res.status(400).json({ error: `Missing required field: ${field}` });
      }
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(req.body.WorkEmail)) {
      return res.status(400).json({ error: "Invalid email format" });
    }

    // Validate DateOfBirth format if provided
    if (req.body.DateOfBirth) {
      const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
      if (!dateRegex.test(req.body.DateOfBirth)) {
        return res.status(400).json({ error: "DateOfBirth must be in YYYY-MM-DD format" });
      }
    }

    const c = await db();
    const data = { ...req.body, created_at: new Date() };
    if (!data.attendance_policy_id) {
      const [noAtt] = await c.query("SELECT id FROM attendance_policies WHERE name = 'No Attendance' LIMIT 1");
      if (noAtt.length > 0) {
        data.attendance_policy_id = noAtt[0].id;
      }
    }
    const [result] = await c.query("INSERT INTO employees SET ?", data);
    c.end();
    res.json({ id: result.insertId, ...data });
  } catch (error) {
    console.error("Error creating employee:", error);
    res.status(500).json({ error: error.message || "Failed to create employee" });
  }
});

// Get single employee
router.get("/:id", auth, async (req, res) => {
  let c = null;
  try {
    const employeeId = parseInt(req.params.id);
    if (isNaN(employeeId)) {
      return res.status(400).json({ error: "Invalid employee ID" });
    }
    c = await db();
    const [r] = await c.query(
      `SELECT e.*,
              d.name  AS department_name,
              des.name AS designation_name,
              l.name  AS location_name,
              l.address_line1 AS location_address_line1,
              l.city AS location_city,
              l.state AS location_state,
              l.postal_code AS location_postal_code,
              l.country AS location_country,
              l.phone_number AS location_phone_number,
              bu.name as business_unit_name,
              mgr.FirstName as manager_first_name,
              mgr.LastName as manager_last_name,
       ap.name as attendance_policy_name,
              COALESCE(
                (SELECT CASE 
                          WHEN combined.notes LIKE '%OUT Missing%' OR combined.notes LIKE '%Auto Clock-Out%' THEN 'Not In Yet'
                          WHEN combined.punch_type = 'in' THEN 'In'
                          WHEN combined.punch_type = 'out' THEN 'Out'
                          ELSE 'In'
                        END
                 FROM (
                   SELECT punch_type, punch_time, notes
                   FROM attendance_punches
                   WHERE employee_id = e.id AND punch_date = CURDATE()
                   UNION ALL
                   SELECT CASE WHEN direction = 'out' THEN 'out' ELSE 'in' END as punch_type, punch_time, 'Biometric' as notes
                   FROM biometric_punches
                   WHERE employee_id = e.id AND punch_date = CURDATE()
                 ) combined
                 ORDER BY combined.punch_time DESC
                 LIMIT 1),
                (SELECT 'On Leave'
                 FROM leaves lv
                 WHERE lv.employee_id = e.id AND lv.status = 'approved' AND CURDATE() BETWEEN lv.start_date AND lv.end_date
                   AND (lv.leave_type IS NULL OR (lv.leave_type NOT IN ('WFH', 'Remote', 'Work From Home', 'Remote Login') AND lv.leave_type NOT LIKE '%WFH%' AND lv.leave_type NOT LIKE '%Remote%'))
                 LIMIT 1),
                'Not In Yet'
              ) AS attendance_status,
              COALESCE(
                (SELECT att.work_mode 
                 FROM attendance att 
                 WHERE att.employee_id = e.id AND att.attendance_date = CURDATE() 
                 LIMIT 1),
                (SELECT 'Biometric'
                 FROM biometric_punches bp
                 WHERE bp.employee_id = e.id AND bp.punch_date = CURDATE()
                 LIMIT 1),
                'N/A'
              ) AS work_mode
       FROM employees e
       LEFT JOIN departments  d   ON e.DepartmentId  = d.id
       LEFT JOIN designations des ON e.DesignationId = des.id
       LEFT JOIN locations    l   ON e.LocationId    = l.id
       LEFT JOIN business_units bu ON e.BusinessUnitId = bu.id
       LEFT JOIN employees mgr ON e.reporting_manager_id = mgr.id
       LEFT JOIN attendance_policies ap ON e.attendance_policy_id = ap.id
       WHERE e.id = ?`,
      [employeeId]
    );
    res.json(r[0] ? formatEmployeeDates(r[0]) : null);
  } catch (error) {
    console.error("Error fetching employee by ID:", error.message);
    res.status(500).json({ error: error.message || "Failed to fetch employee" });
  } finally {
    if (c) await c.end();
  }
});


// Get detailed employee information with all relationships
router.get("/:id/details", auth, async (req, res) => {
  let c = null;

  try {
    // SECURITY: Check if user is authorized to view this employee
    const requestedEmployeeId = parseInt(req.params.id);
    const canView = await canViewEmployee(req.user.id, requestedEmployeeId, req.user.role);

    if (!canView) {
      return res.status(403).json({
        error: "Unauthorized to view this employee's details"
      });
    }

    c = await db();

    // Get employee with all master data
    const [employee] = await c.query(
      `SELECT 
              e.*,
              l.name as location_name,
              d.name as department_name,
              sd.name as sub_department_name,
              des.name as designation_name,
              des2.name as secondary_designation_name,
              bu.name as business_unit_name,
              le.name as legal_entity_name,
              b.name as band_name,
              pg.name as pay_grade_name,
              cc.code as cost_center_code,
              mgr.FirstName as manager_first_name,
              mgr.LastName as manager_last_name,
              mgr.EmployeeNumber as manager_employee_number,
              lp.name as leave_plan_name,
              sp.name as shift_policy_name,
              wop.name as weekly_off_policy_name,
              ap.name as attendance_policy_name,
              acs.name as attendance_capture_scheme_name,
              hl.name as holiday_list_name,
              ep.name as expense_policy_name,
              ebd.PaymentMode as payment_mode,
              ebd.Bank as bank_name,
              ebd.IFSCCode as ifsc_code,
              ebd.BankAccountNo as AccountNumber,
              ebd.Name as account_holder_name,
              ebd.Department as bank_department
           FROM employees e
           LEFT JOIN locations l ON e.LocationId = l.id
           LEFT JOIN departments d ON e.DepartmentId = d.id
           LEFT JOIN sub_departments sd ON e.SubDepartmentId = sd.id
           LEFT JOIN designations des ON e.DesignationId = des.id
           LEFT JOIN designations des2 ON e.SecondaryDesignationId = des2.id
           LEFT JOIN business_units bu ON e.BusinessUnitId = bu.id
           LEFT JOIN legal_entities le ON e.LegalEntityId = le.id
           LEFT JOIN bands b ON e.BandId = b.id
           LEFT JOIN pay_grades pg ON e.PayGradeId = pg.id
           LEFT JOIN cost_centers cc ON e.CostCenterId = cc.id
           LEFT JOIN employees mgr ON e.reporting_manager_id = mgr.id
           LEFT JOIN leave_plans lp ON e.leave_plan_id = lp.id
           LEFT JOIN shift_policies sp ON e.shift_policy_id = sp.id
           LEFT JOIN weekly_off_policies wop ON e.weekly_off_policy_id = wop.id
           LEFT JOIN attendance_policies ap ON e.attendance_policy_id = ap.id
           LEFT JOIN attendance_capture_schemes acs ON e.attendance_capture_scheme_id = acs.id
           LEFT JOIN holiday_lists hl ON e.holiday_list_id = hl.id
           LEFT JOIN expense_policies ep ON e.expense_policy_id = ep.id
           LEFT JOIN Employee_BankDetails ebd ON (ebd.employee_id = e.id OR (ebd.employee_id IS NULL AND ebd.Empno = e.EmployeeNumber))
           WHERE e.id = ?`,
      [requestedEmployeeId],
    );

    if (employee.length === 0) {
      return res.status(404).json({ error: "Employee not found" });
    }

    // Get recent attendance (last 30 days) combining web attendance and biometric attendance
    const [attendance] = await c.query(
      `SELECT attendance_date, first_check_in, last_check_out, total_hours, work_mode, status
       FROM (
         SELECT attendance_date, first_check_in, last_check_out, total_work_hours as total_hours, work_mode, status
         FROM attendance
         WHERE employee_id = ? AND attendance_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
         UNION ALL
         SELECT attendance_date, 
                CONCAT(attendance_date, ' ', COALESCE(first_punch_in, '00:00:00')) as first_check_in,
                CONCAT(attendance_date, ' ', COALESCE(last_punch_out, '00:00:00')) as last_check_out,
                gross_hours as total_hours,
                'Biometric' as work_mode,
                CASE WHEN status = 'half_day' THEN 'present' ELSE COALESCE(status, 'present') END as status
         FROM biometric_daily_attendance
         WHERE employee_id = ? AND attendance_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
           AND attendance_date NOT IN (SELECT attendance_date FROM attendance WHERE employee_id = ?)
       ) combined_att
       ORDER BY attendance_date DESC`,
      [requestedEmployeeId, requestedEmployeeId, requestedEmployeeId],
    );

    // Get leave balance
    const [leaves] = await c.query(
      `SELECT leave_type, COUNT(*) as used 
           FROM leaves 
           WHERE employee_id = ? AND status = 'approved' AND YEAR(start_date) = YEAR(CURDATE())
             AND (leave_type IS NULL OR (leave_type NOT IN ('WFH', 'Remote', 'Work From Home', 'Remote Login') AND leave_type NOT LIKE '%WFH%' AND leave_type NOT LIKE '%Remote%'))
           GROUP BY leave_type`,
      [requestedEmployeeId],
    );

    // Get pending requests
    const [pending] = await c.query(
      `SELECT id, leave_type, start_date, end_date, status, applied_at 
           FROM leaves 
           WHERE employee_id = ? AND status = 'pending'
           ORDER BY applied_at DESC`,
      [requestedEmployeeId],
    );

    // SECURITY: Mask sensitive data based on user role and relationship
    const isSelf = employee[0].id === requestedEmployeeId;
    const maskedEmployee = maskSensitiveData(employee[0], req.user.role, isSelf);

    res.json({
      employee: formatEmployeeDates(maskedEmployee),
      attendance_summary: {
        recent_records: attendance,
        total_present_days: attendance.filter((a) => a.status === "present")
          .length,
        wfh_days: attendance.filter((a) => a.work_mode === "WFH").length,
        remote_days: attendance.filter((a) => a.work_mode === "Remote").length,
      },
      leave_summary: leaves,
      pending_requests: pending,
    });
  } catch (error) {
    console.error("Error fetching employee details:", error);
    res.status(500).json({ error: "Failed to fetch employee details" });
  } finally {
    if (c) await c.end();
  }
});

// Update employee
router.put("/:id", auth, hr, async (req, res) => {
  try {
    const employeeId = parseInt(req.params.id);
    if (isNaN(employeeId)) {
      return res.status(400).json({ error: "Invalid employee ID" });
    }

    // Only allow valid columns to be updated
    const allowedFields = [
       "reporting_manager_id",
       "leave_plan_id",
       "shift_policy_id",
       "attendance_policy_id",
       "attendance_capture_scheme_id",
       "weekly_off_policy_id",
       "PayGradeId",
       "DepartmentId",
       "LocationId",
       "DesignationId",
       "SubDepartmentId",
       "BusinessUnitId",
       "BandId",
       "CostCenterId",
       "EmploymentStatus",
       "lpa",
       "DateOfBirth",
       "FirstName",
       "LastName",
       "FullName",
       "PersonalEmail",
       "WorkEmail",
       "PhoneNumber",
       "mobile_number",
       "Gender",
       "BloodGroup",
       "MaritalStatus",
       "exit_date",
       "exit_status",
    ];
    const updateData = {};
    for (const key of allowedFields) {
      if (req.body[key] !== undefined) {
        updateData[key] = req.body[key];
      }
    }

    // Validate DateOfBirth format if provided
    if (updateData.DateOfBirth) {
      const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
      if (!dateRegex.test(updateData.DateOfBirth)) {
        return res.status(400).json({ error: "DateOfBirth must be in YYYY-MM-DD format" });
      }
    }

    if (updateData.exit_date === '') {
      updateData.exit_date = null;
    }
    if (updateData.exit_status === '') {
      updateData.exit_status = null;
    }

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({ error: "No valid fields to update" });
    }

    const c = await db();
    const [result] = await c.query("UPDATE employees SET ? WHERE id = ?", [
      updateData,
      employeeId,
    ]);
    c.end();
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: "Employee not found" });
    }
    res.json({ success: true, updated: updateData });
  } catch (err) {
    console.error("Error updating employee:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// Delete employee
router.delete("/:id", auth, admin, async (req, res) => {
  try {
    const employeeId = parseInt(req.params.id);
    if (isNaN(employeeId)) {
      return res.status(400).json({ error: "Invalid employee ID" });
    }

    const c = await db();
    // Verify employee exists before deleting
    const [employee] = await c.query("SELECT id FROM employees WHERE id = ?", [employeeId]);
    if (employee.length === 0) {
      c.end();
      return res.status(404).json({ error: "Employee not found" });
    }

    const [result] = await c.query("DELETE FROM employees WHERE id = ?", [employeeId]);
    c.end();
    res.json({ success: true, message: "Employee deleted successfully" });
  } catch (error) {
    console.error("Error deleting employee:", error);
    res.status(500).json({ error: error.message || "Failed to delete employee" });
  }
});

// Deactivate employee
router.put("/:id/deactivate", auth, hr, async (req, res) => {
  const c = await db();
  await c.query("UPDATE employees SET status = 'inactive' WHERE id = ?", [
    req.params.id,
  ]);
  c.end();
  res.json({ success: true });
});

// Get reporting manager's team
router.get("/reporting/:managerId", auth, async (req, res) => {
  try {
    const managerId = parseInt(req.params.managerId);
    if (isNaN(managerId)) {
      return res.status(400).json({ error: "Invalid manager ID" });
    }

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const offset = (page - 1) * limit;

    const c = await db();
    const [r] = await c.query(
      `SELECT e.*, d.name as department_name, des.name as designation_name,
              (SELECT COUNT(*) FROM employees WHERE reporting_manager_id = e.id AND EmploymentStatus = 'Working') as reports_count 
       FROM employees e
       LEFT JOIN departments d ON e.DepartmentId = d.id
       LEFT JOIN designations des ON e.DesignationId = des.id
       WHERE e.reporting_manager_id = ? AND e.EmploymentStatus = 'Working'
       ORDER BY e.FirstName, e.LastName
       LIMIT ? OFFSET ?`,
      [managerId, limit, offset],
    );

    const [countResult] = await c.query(
      "SELECT COUNT(*) as total FROM employees WHERE reporting_manager_id = ? AND EmploymentStatus = 'Working'",
      [managerId]
    );
    c.end();

    // Map counts and apply data masking
    const mappedData = r.map(emp => {
      emp.reports_count = parseInt(emp.reports_count) || 0;
      emp.has_reports = emp.reports_count > 0;
      return maskSensitiveData(emp, req.user.role, false);
    });

    res.json({
      data: mappedData,
      pagination: {
        page,
        limit,
        total: countResult[0].total,
        pages: Math.ceil(countResult[0].total / limit)
      }
    });
  } catch (error) {
    console.error("Error fetching reporting team:", error);
    res.status(500).json({ error: error.message || "Failed to fetch reporting team" });
  }
});

// Employee search
router.get("/search/query", auth, async (req, res) => {
  try {
    const q = (req.query.q || "").trim();
    
    // Validate search query
    if (q.length === 0) {
      return res.status(400).json({ error: "Search query cannot be empty" });
    }
    if (q.length > 100) {
      return res.status(400).json({ error: "Search query too long (max 100 characters)" });
    }

    const limit = Math.min(5000, Math.max(1, parseInt(req.query.limit) || 20));

    const c = await db();
    const [r] = await c.query(
      `SELECT e.*, d.name as department_name, des.name as designation_name,
                COALESCE(
                  (SELECT CASE 
                            WHEN combined.notes LIKE '%OUT Missing%' OR combined.notes LIKE '%Auto Clock-Out%' THEN 'Not In Yet'
                            WHEN combined.punch_type = 'in' THEN 'In'
                            WHEN combined.punch_type = 'out' THEN 'Out'
                            ELSE 'In'
                          END
                   FROM (
                     SELECT punch_type, punch_time, notes
                     FROM attendance_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                     UNION ALL
                     SELECT CASE WHEN direction = 'out' THEN 'out' ELSE 'in' END as punch_type, punch_time, 'Biometric' as notes
                     FROM biometric_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                   ) combined
                   ORDER BY combined.punch_time DESC
                   LIMIT 1),
                  (SELECT 'On Leave'
                   FROM leaves lv
                   WHERE lv.employee_id = e.id AND lv.status = 'approved' AND CURDATE() BETWEEN lv.start_date AND lv.end_date
                     AND (lv.leave_type IS NULL OR (lv.leave_type NOT IN ('WFH', 'Remote', 'Work From Home', 'Remote Login') AND lv.leave_type NOT LIKE '%WFH%' AND lv.leave_type NOT LIKE '%Remote%'))
                   LIMIT 1),
                  'Not In Yet'
                ) AS attendance_status
       FROM employees e
       LEFT JOIN departments d ON e.DepartmentId = d.id
       LEFT JOIN designations des ON e.DesignationId = des.id
       WHERE (e.FirstName LIKE ? OR e.LastName LIKE ? OR e.WorkEmail LIKE ?) AND e.EmploymentStatus = 'Working'
       LIMIT ?`,
      [`%${q}%`, `%${q}%`, `%${q}%`, limit],
    );
    c.end();

    // Apply data masking and date formatting
    const maskedData = r.map(emp => formatEmployeeDates(maskSensitiveData(emp, req.user.role, false)));

    res.json({ data: maskedData, count: maskedData.length });
  } catch (error) {
    console.error("Error searching employees:", error);
    res.status(500).json({ error: error.message || "Failed to search employees" });
  }
});

/* ============ EMPLOYEE PROFILE ============ */

// Get my profile
router.get("/profile/me", auth, async (req, res) => {
  let c = null;
  try {
    const emp = await findEmployeeByUserId(req.user.id);
    if (!emp) return res.status(404).json({ error: "Employee not found" });

    c = await db();
    const [rows] = await c.query(
      `SELECT 
              e.*,
              COALESCE(esc.annual_ctc, e.lpa) as lpa,
              l.name as location_name,
              l.address_line1 as location_address_line1,
              l.city as location_city,
              l.state as location_state,
              l.postal_code as location_postal_code,
              l.country as location_country,
              l.phone_number as location_phone_number,
              d.name as department_name,
              sd.name as sub_department_name,
              des.name as designation_name,
              des2.name as secondary_designation_name,
              bu.name as business_unit_name,
              le.name as legal_entity_name,
              b.name as band_name,
              pg.name as pay_grade_name,
              mgr.FirstName as manager_first_name,
              mgr.LastName as manager_last_name,
              ap.name as attendance_policy_name,
              ebd.PaymentMode as payment_mode,
              ebd.Bank as bank_name,
              ebd.IFSCCode as ifsc_code,
              ebd.BankAccountNo as AccountNumber,
              ebd.Name as account_holder_name,
              ebd.Department as bank_department
           FROM employees e
           LEFT JOIN locations l ON e.LocationId = l.id
           LEFT JOIN departments d ON e.DepartmentId = d.id
           LEFT JOIN sub_departments sd ON e.SubDepartmentId = sd.id
           LEFT JOIN designations des ON e.DesignationId = des.id
           LEFT JOIN designations des2 ON e.SecondaryDesignationId = des2.id
           LEFT JOIN business_units bu ON e.BusinessUnitId = bu.id
           LEFT JOIN legal_entities le ON e.LegalEntityId = le.id
           LEFT JOIN bands b ON e.BandId = b.id
           LEFT JOIN pay_grades pg ON e.PayGradeId = pg.id
           LEFT JOIN employees mgr ON e.reporting_manager_id = mgr.id
           LEFT JOIN attendance_policies ap ON e.attendance_policy_id = ap.id
           LEFT JOIN Employee_BankDetails ebd ON (ebd.employee_id = e.id OR (ebd.employee_id IS NULL AND ebd.Empno = e.EmployeeNumber))
           LEFT JOIN (
              SELECT t1.employee_id, t1.annual_ctc
              FROM employee_salary_contracts t1
              INNER JOIN (
                  SELECT employee_id, MAX(effective_from) as max_from
                  FROM employee_salary_contracts
                  GROUP BY employee_id
              ) t2 ON t1.employee_id = t2.employee_id AND t1.effective_from = t2.max_from
           ) esc ON esc.employee_id = e.id
           WHERE e.id = ?
           LIMIT 1`,
      [emp.id],
    );

    if (rows.length === 0)
      return res.status(404).json({ error: "Profile not found" });

    const profile = formatEmployeeDates(rows[0]);
    const phoneVal = profile.mobile_number || profile.PhoneNumber || null;
    profile.mobile_number = phoneVal;
    profile.PhoneNumber = phoneVal;
    profile['mobile_phone'] = phoneVal;
    profile['Mobile Phone'] = phoneVal;
    profile['MobilePhone'] = phoneVal;

    res.json(profile);
  } catch (error) {
    console.error("Error fetching /profile/me:", error);
    res.status(500).json({ error: "Failed to fetch profile" });
  } finally {
    if (c) await c.end();
  }
});

// Update my profile
router.put("/profile/me", auth, async (req, res) => {
  let c = null;

  try {
    const emp = await findEmployeeByUserId(req.user.id);
    if (!emp) return res.status(404).json({ error: "Employee not found" });

    // Manually define allowed fields for self-update
    const allowedFields = [
      'PersonalEmail', 'PhoneNumber', 'mobile_number', 'residence_number',
      'current_address_line1', 'current_address_line2',
      'current_city', 'current_state', 'current_zip', 'current_country',
      'permanent_address_line1', 'permanent_address_line2',
      'permanent_city', 'permanent_state', 'permanent_zip', 'permanent_country',
      'emergency_contact_name', 'emergency_contact_phone', 'emergency_contact_relation',
      'profile_image', 'spouse_name', 'children_names',
      'DateOfBirth', 'Gender', 'BloodGroup', 'MaritalStatus',
      'father_name', 'mother_name'
    ];

    // Build update object from request body - only include allowed fields
    const updateData = {};
    for (const field of allowedFields) {
      if (req.body.hasOwnProperty(field)) {
        let value = req.body[field];
        // Sanitize string values
        if (typeof value === 'string') {
          value = value.replace(/<[^>]*>/g, '').trim();
          if (value.length > 5000) {
            value = value.substring(0, 5000);
          }
        }
        updateData[field] = value;
      }
    }

    // Keep mobile_number and PhoneNumber in sync
    const mobileVal = req.body.mobile_number || req.body.PhoneNumber || req.body['Mobile Phone'] || req.body.mobile_phone || req.body.MobilePhone;
    if (mobileVal !== undefined) {
      let sanitizedVal = mobileVal;
      if (typeof sanitizedVal === 'string') {
        sanitizedVal = sanitizedVal.replace(/<[^>]*>/g, '').trim();
      }
      updateData.mobile_number = sanitizedVal;
      updateData.PhoneNumber = sanitizedVal;
    }

    // If no valid fields to update, return error
    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({
        error: "No valid fields to update",
        hint: "You can only update: PhoneNumber, PersonalEmail, current_address fields, MaritalStatus, BloodGroup, Gender, DateOfBirth, father_name, mother_name"
      });
    }

    c = await db();
    await c.query("UPDATE employees SET ? WHERE id = ?", [updateData, emp.id]);

    res.json({
      success: true,
      message: "Profile updated successfully",
      updatedFields: Object.keys(updateData)
    });
  } catch (error) {
    console.error("Error updating profile:", error);
    res
      .status(500)
      .json({ error: "Failed to update profile" });
  } finally {
    if (c) await c.end();
  }
});

// Upload profile image
router.post(
  "/profile/image",
  auth,
  uploadProfileImage.single("image"),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No image file uploaded" });
      }

      const emp = await findEmployeeByUserId(req.user.id);
      if (!emp) return res.status(404).json({ error: "Employee not found" });

      // Save the image path (relative to server root)
      const imagePath = `/uploads/profile_images/${req.file.filename}`;

      const c = await db();
      await c.query("UPDATE employees SET profile_image = ? WHERE id = ?", [
        imagePath,
        emp.id,
      ]);
      c.end();

      res.json({
        success: true,
        message: "Profile image uploaded successfully",
        imagePath: imagePath,
      });
    } catch (error) {
      console.error("Error uploading profile image:", error);
      res
        .status(500)
        .json({ error: error.message || "Failed to upload profile image" });
    }
  },
);

// Get profile image
router.get("/profile/image/:employeeId", auth, async (req, res) => {
  try {
    const c = await db();
    const [rows] = await c.query(
      "SELECT profile_image FROM employees WHERE id = ?",
      [req.params.employeeId],
    );
    c.end();

    if (rows.length === 0 || !rows[0].profile_image) {
      return res.status(404).json({ error: "Profile image not found" });
    }

    res.json({ imagePath: rows[0].profile_image });
  } catch (error) {
    console.error("Error fetching profile image:", error);
    res
      .status(500)
      .json({ error: error.message || "Failed to fetch profile image" });
  }
});

// Get reporting team (employees who report to the logged-in user)
router.get("/my-team/reporting", auth, async (req, res) => {
  try {
    const emp = await findEmployeeByUserId(req.user.id);
    if (!emp) return res.status(404).json({ error: "Employee not found" });

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const offset = (page - 1) * limit;

    const c = await db();
    const [reportingTeam] = await c.query(
      `SELECT 
                e.*, d.name as department_name, des.name as designation_name, l.name as location_name,
                COALESCE(
                  (SELECT CASE 
                            WHEN combined.notes LIKE '%OUT Missing%' OR combined.notes LIKE '%Auto Clock-Out%' THEN 'Not In Yet'
                            WHEN combined.punch_type = 'in' THEN 'In'
                            WHEN combined.punch_type = 'out' THEN 'Out'
                            ELSE 'In'
                          END
                   FROM (
                     SELECT punch_type, punch_time, notes
                     FROM attendance_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                     UNION ALL
                     SELECT CASE WHEN direction = 'out' THEN 'out' ELSE 'in' END as punch_type, punch_time, 'Biometric' as notes
                     FROM biometric_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                   ) combined
                   ORDER BY combined.punch_time DESC
                   LIMIT 1),
                  (SELECT 'On Leave'
                   FROM leaves lv
                   WHERE lv.employee_id = e.id AND lv.status = 'approved' AND CURDATE() BETWEEN lv.start_date AND lv.end_date
                     AND (lv.leave_type IS NULL OR (lv.leave_type NOT IN ('WFH', 'Remote', 'Work From Home', 'Remote Login') AND lv.leave_type NOT LIKE '%WFH%' AND lv.leave_type NOT LIKE '%Remote%'))
                   LIMIT 1),
                  'Not In Yet'
                ) AS attendance_status
             FROM employees e
             LEFT JOIN departments d ON e.DepartmentId = d.id
             LEFT JOIN designations des ON e.DesignationId = des.id
             LEFT JOIN locations l ON e.LocationId = l.id
             WHERE e.reporting_manager_id = ? AND e.EmploymentStatus = 'Working'
             ORDER BY e.FirstName, e.LastName
             LIMIT ? OFFSET ?`,
      [emp.id, limit, offset],
    );

    const [countResult] = await c.query(
      "SELECT COUNT(*) as total FROM employees WHERE reporting_manager_id = ? AND EmploymentStatus = 'Working'",
      [emp.id]
    );
    c.end();

    // Apply data masking and date formatting
    const maskedData = reportingTeam.map(e => formatEmployeeDates(maskSensitiveData(e, req.user.role, false)));

    res.json({
      team: maskedData,
      pagination: {
        page,
        limit,
        total: countResult[0].total,
        pages: Math.ceil(countResult[0].total / limit)
      },
      message: "Your reporting team"
    });
  } catch (error) {
    console.error("Error fetching reporting team:", error);
    res
      .status(500)
      .json({ error: error.message || "Failed to fetch reporting team" });
  }
});

// Get co-team (employees who share the same reporting manager as the logged-in user)
router.get("/my-team/co-team", auth, async (req, res) => {
  try {
    const emp = await findEmployeeByUserId(req.user.id);
    if (!emp) return res.status(404).json({ error: "Employee not found" });
    if (!emp.reporting_manager_id)
      return res.json({ team: [], message: "No co-team members found" });

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const offset = (page - 1) * limit;

    const c = await db();
    const [coTeam] = await c.query(
      `SELECT 
                e.*, d.name as department_name, des.name as designation_name, l.name as location_name,
                COALESCE(
                  (SELECT CASE 
                            WHEN combined.notes LIKE '%OUT Missing%' OR combined.notes LIKE '%Auto Clock-Out%' THEN 'Not In Yet'
                            WHEN combined.punch_type = 'in' THEN 'In'
                            WHEN combined.punch_type = 'out' THEN 'Out'
                            ELSE 'In'
                          END
                   FROM (
                     SELECT punch_type, punch_time, notes
                     FROM attendance_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                     UNION ALL
                     SELECT CASE WHEN direction = 'out' THEN 'out' ELSE 'in' END as punch_type, punch_time, 'Biometric' as notes
                     FROM biometric_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                   ) combined
                   ORDER BY combined.punch_time DESC
                   LIMIT 1),
                  (SELECT 'On Leave'
                   FROM leaves lv
                   WHERE lv.employee_id = e.id AND lv.status = 'approved' AND CURDATE() BETWEEN lv.start_date AND lv.end_date
                     AND (lv.leave_type IS NULL OR (lv.leave_type NOT IN ('WFH', 'Remote', 'Work From Home', 'Remote Login') AND lv.leave_type NOT LIKE '%WFH%' AND lv.leave_type NOT LIKE '%Remote%'))
                   LIMIT 1),
                  'Not In Yet'
                ) AS attendance_status
             FROM employees e
             LEFT JOIN departments d ON e.DepartmentId = d.id
             LEFT JOIN designations des ON e.DesignationId = des.id
             LEFT JOIN locations l ON e.LocationId = l.id
             WHERE e.reporting_manager_id = ? AND e.id != ? AND e.EmploymentStatus = 'Working'
             ORDER BY e.FirstName, e.LastName
             LIMIT ? OFFSET ?`,
      [emp.reporting_manager_id, emp.id, limit, offset],
    );

    const [countResult] = await c.query(
      "SELECT COUNT(*) as total FROM employees WHERE reporting_manager_id = ? AND id != ? AND EmploymentStatus = 'Working'",
      [emp.reporting_manager_id, emp.id]
    );
    c.end();

    // Apply data masking and date formatting
    const maskedData = coTeam.map(e => formatEmployeeDates(maskSensitiveData(e, req.user.role, false)));

    res.json({
      team: maskedData,
      pagination: {
        page,
        limit,
        total: countResult[0].total,
        pages: Math.ceil(countResult[0].total / limit)
      },
      message: "Your co-team members"
    });
  } catch (error) {
    console.error("Error fetching co-team:", error);
    res.status(500).json({ error: error.message || "Failed to fetch co-team" });
  }
});

// Get reporting team (employees who report to the given employee ID)
router.get("/my-team/reporting/:employeeId", auth, async (req, res) => {
  try {
    const requestedEmployeeId = parseInt(req.params.employeeId);
    if (isNaN(requestedEmployeeId)) {
      return res.status(400).json({ error: "Invalid employee ID" });
    }

    // SECURITY: Check if user is authorized to view this employee's reporting team
    const canView = await canViewEmployee(req.user.id, requestedEmployeeId, req.user.role);
    if (!canView) {
      return res.status(403).json({
        error: "Unauthorized to view this employee's reporting team"
      });
    }

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const offset = (page - 1) * limit;

    const c = await db();
    const [reportingTeam] = await c.query(
      `SELECT 
                e.*, d.name as department_name, des.name as designation_name, l.name as location_name,
                COALESCE(
                  (SELECT CASE 
                            WHEN combined.notes LIKE '%OUT Missing%' OR combined.notes LIKE '%Auto Clock-Out%' THEN 'Not In Yet'
                            WHEN combined.punch_type = 'in' THEN 'In'
                            WHEN combined.punch_type = 'out' THEN 'Out'
                            ELSE 'In'
                          END
                   FROM (
                     SELECT punch_type, punch_time, notes
                     FROM attendance_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                     UNION ALL
                     SELECT CASE WHEN direction = 'out' THEN 'out' ELSE 'in' END as punch_type, punch_time, 'Biometric' as notes
                     FROM biometric_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                   ) combined
                   ORDER BY combined.punch_time DESC
                   LIMIT 1),
                  (SELECT 'On Leave'
                   FROM leaves lv
                   WHERE lv.employee_id = e.id AND lv.status = 'approved' AND CURDATE() BETWEEN lv.start_date AND lv.end_date
                     AND (lv.leave_type IS NULL OR (lv.leave_type NOT IN ('WFH', 'Remote', 'Work From Home', 'Remote Login') AND lv.leave_type NOT LIKE '%WFH%' AND lv.leave_type NOT LIKE '%Remote%'))
                   LIMIT 1),
                  'Not In Yet'
                ) AS attendance_status
             FROM employees e
             LEFT JOIN departments d ON e.DepartmentId = d.id
             LEFT JOIN designations des ON e.DesignationId = des.id
             LEFT JOIN locations l ON e.LocationId = l.id
             WHERE e.reporting_manager_id = ? AND e.EmploymentStatus = 'Working'
             ORDER BY e.FirstName, e.LastName
             LIMIT ? OFFSET ?`,
      [requestedEmployeeId, limit, offset],
    );

    const [countResult] = await c.query(
      "SELECT COUNT(*) as total FROM employees WHERE reporting_manager_id = ? AND EmploymentStatus = 'Working'",
      [requestedEmployeeId]
    );
    c.end();

    // Apply data masking and date formatting
    const maskedData = reportingTeam.map(e => formatEmployeeDates(maskSensitiveData(e, req.user.role, false)));

    res.json({
      team: maskedData,
      pagination: {
        page,
        limit,
        total: countResult[0].total,
        pages: Math.ceil(countResult[0].total / limit)
      },
      message: "Reporting team for employee " + requestedEmployeeId,
    });
  } catch (error) {
    console.error("Error fetching reporting team by employeeId:", error);
    res
      .status(500)
      .json({ error: error.message || "Failed to fetch reporting team" });
  }
});

// Get co-team (employees who share the same reporting manager as the given employee ID)
router.get("/my-team/co-team/:employeeId", auth, async (req, res) => {
  try {
    const requestedEmployeeId = parseInt(req.params.employeeId);
    if (isNaN(requestedEmployeeId)) {
      return res.status(400).json({ error: "Invalid employee ID" });
    }

    // SECURITY: Check if user is authorized to view this employee's co-team
    const canView = await canViewEmployee(req.user.id, requestedEmployeeId, req.user.role);
    if (!canView) {
      return res.status(403).json({
        error: "Unauthorized to view this employee's co-team"
      });
    }

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const offset = (page - 1) * limit;

    const c = await db();
    // Get the reporting manager id for the given employee
    const [empRows] = await c.query(
      "SELECT reporting_manager_id FROM employees WHERE id = ?",
      [requestedEmployeeId],
    );
    if (!empRows.length || !empRows[0].reporting_manager_id) {
      c.end();
      return res.json({ team: [], message: "No co-team members found" });
    }
    const reportingManagerId = empRows[0].reporting_manager_id;
    const [coTeam] = await c.query(
      `SELECT 
                e.*, d.name as department_name, des.name as designation_name, l.name as location_name,
                COALESCE(
                  (SELECT CASE 
                            WHEN combined.notes LIKE '%OUT Missing%' OR combined.notes LIKE '%Auto Clock-Out%' THEN 'Not In Yet'
                            WHEN combined.punch_type = 'in' THEN 'In'
                            WHEN combined.punch_type = 'out' THEN 'Out'
                            ELSE 'In'
                          END
                   FROM (
                     SELECT punch_type, punch_time, notes
                     FROM attendance_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                     UNION ALL
                     SELECT CASE WHEN direction = 'out' THEN 'out' ELSE 'in' END as punch_type, punch_time, 'Biometric' as notes
                     FROM biometric_punches
                     WHERE employee_id = e.id AND punch_date = CURDATE()
                   ) combined
                   ORDER BY combined.punch_time DESC
                   LIMIT 1),
                  (SELECT 'On Leave'
                   FROM leaves lv
                   WHERE lv.employee_id = e.id AND lv.status = 'approved' AND CURDATE() BETWEEN lv.start_date AND lv.end_date
                     AND (lv.leave_type IS NULL OR (lv.leave_type NOT IN ('WFH', 'Remote', 'Work From Home', 'Remote Login') AND lv.leave_type NOT LIKE '%WFH%' AND lv.leave_type NOT LIKE '%Remote%'))
                   LIMIT 1),
                  'Not In Yet'
                ) AS attendance_status
             FROM employees e
             LEFT JOIN departments d ON e.DepartmentId = d.id
             LEFT JOIN designations des ON e.DesignationId = des.id
             LEFT JOIN locations l ON e.LocationId = l.id
             WHERE e.reporting_manager_id = ? AND e.id != ? AND e.EmploymentStatus = 'Working'
             ORDER BY e.FirstName, e.LastName
             LIMIT ? OFFSET ?`,
      [reportingManagerId, requestedEmployeeId, limit, offset],
    );

    const [countResult] = await c.query(
      "SELECT COUNT(*) as total FROM employees WHERE reporting_manager_id = ? AND id != ? AND EmploymentStatus = 'Working'",
      [reportingManagerId, requestedEmployeeId]
    );
    c.end();

    // Apply data masking and date formatting
    const maskedData = coTeam.map(e => formatEmployeeDates(maskSensitiveData(e, req.user.role, false)));

    res.json({
      team: maskedData,
      pagination: {
        page,
        limit,
        total: countResult[0].total,
        pages: Math.ceil(countResult[0].total / limit)
      },
      message: "Co-team members for employee " + requestedEmployeeId,
    });
  } catch (error) {
    console.error("Error fetching co-team by employeeId:", error);
    res.status(500).json({ error: error.message || "Failed to fetch co-team" });
  }
});

// Shared handler for fetching organizational tree hierarchy
const handleGetOrgTree = async (req, res) => {
  try {
    const requestedEmployeeId = req.params.employeeId ? parseInt(req.params.employeeId) : null;
    let targetEmployeeId;

    if (requestedEmployeeId) {
      if (isNaN(requestedEmployeeId)) {
        return res.status(400).json({ error: "Invalid employee ID" });
      }
      targetEmployeeId = requestedEmployeeId;
    } else {
      const emp = await findEmployeeByUserId(req.user.id);
      if (!emp) return res.status(404).json({ error: "Employee not found" });
      targetEmployeeId = emp.id;
    }

    const c = await db();

    // Helper function to fetch employee detail with joins
    const fetchEmployeeDetail = async (empId) => {
      const [rows] = await c.query(
        `SELECT 
            e.*, d.name as department_name, des.name as designation_name, l.name as location_name,
            (SELECT COUNT(*) FROM employees WHERE reporting_manager_id = e.id AND EmploymentStatus = 'Working') as reports_count
         FROM employees e
         LEFT JOIN departments d ON e.DepartmentId = d.id
         LEFT JOIN designations des ON e.DesignationId = des.id
         LEFT JOIN locations l ON e.LocationId = l.id
         WHERE e.id = ? AND e.EmploymentStatus = 'Working'`,
        [empId]
      );
      if (rows.length === 0) return null;
      if (rows[0]) {
        rows[0].reports_count = parseInt(rows[0].reports_count) || 0;
        rows[0].has_reports = rows[0].reports_count > 0;
      }
      return formatEmployeeDates(maskSensitiveData(rows[0], req.user.role, rows[0].id === targetEmployeeId));
    };

    // Helper function to fetch reports (team) for a manager
    const fetchReports = async (managerId) => {
      const [rows] = await c.query(
        `SELECT 
            e.*, d.name as department_name, des.name as designation_name, l.name as location_name,
            (SELECT COUNT(*) FROM employees WHERE reporting_manager_id = e.id AND EmploymentStatus = 'Working') as reports_count
         FROM employees e
         LEFT JOIN departments d ON e.DepartmentId = d.id
         LEFT JOIN designations des ON e.DesignationId = des.id
         LEFT JOIN locations l ON e.LocationId = l.id
         WHERE e.reporting_manager_id = ? AND e.id != ? AND e.EmploymentStatus = 'Working'
         ORDER BY e.FirstName, e.LastName`,
        [managerId, managerId]
      );
      return rows.map(e => {
        e.reports_count = parseInt(e.reports_count) || 0;
        e.has_reports = e.reports_count > 0;
        return formatEmployeeDates(maskSensitiveData(e, req.user.role, e.id === targetEmployeeId));
      });
    };

    // 1. Trace the reporting line up to the root CEO to build pathIds
    const pathIds = new Set();
    let currentId = targetEmployeeId;
    let rootId = targetEmployeeId;

    while (currentId) {
      if (pathIds.has(currentId)) {
        console.warn("Circular reporting hierarchy detected for employee:", currentId);
        break;
      }
      pathIds.add(currentId);
      rootId = currentId;
      
      const [rows] = await c.query(
        "SELECT reporting_manager_id FROM employees WHERE id = ?",
        [currentId]
      );
      if (rows.length > 0 && rows[0].reporting_manager_id && rows[0].reporting_manager_id !== currentId) {
        currentId = rows[0].reporting_manager_id;
      } else {
        currentId = null;
      }
    }

    // 2. Build the recursive tree starting from rootId (CEO)
    const visitedNodes = new Set();
    const buildSubtree = async (nodeId) => {
      if (visitedNodes.has(nodeId)) {
        return null;
      }
      visitedNodes.add(nodeId);

      const employee = await fetchEmployeeDetail(nodeId);
      if (!employee) return null;

      const isPathNode = pathIds.has(nodeId);
      const isFocusEmployee = (nodeId === targetEmployeeId);

      let directReports = [];
      if (isPathNode || isFocusEmployee) {
        const reports = await fetchReports(nodeId);
        const reportPromises = reports.map(async (report) => {
          if (report.id === nodeId) return null;
          if (pathIds.has(report.id) && !visitedNodes.has(report.id)) {
            return await buildSubtree(report.id);
          } else {
            return {
              employee: report,
              isPathNode: false,
              isFocusEmployee: false,
              directReports: []
            };
          }
        });
        const resolvedReports = await Promise.all(reportPromises);
        directReports = resolvedReports.filter(r => r !== null);
      }

      return {
        employee,
        isPathNode,
        isFocusEmployee,
        directReports
      };
    };

    const root = await buildSubtree(rootId);
    c.end();

    res.json({ root });

  } catch (error) {
    console.error("Error fetching org tree hierarchy:", error);
    res.status(500).json({ error: error.message || "Failed to fetch org tree hierarchy" });
  }
};

router.get("/org-tree/hierarchy", auth, handleGetOrgTree);
router.get("/org-tree/hierarchy/:employeeId", auth, handleGetOrgTree);

module.exports = router;
