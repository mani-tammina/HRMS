/**
 * UPLOAD ROUTES
 * Handles bulk uploads for employees, payroll, and holidays
 */

const express = require("express");
const router = express.Router();
const multer = require("multer");
const fs = require("fs");
const XLSX = require("xlsx");
const { db } = require("../config/database");
const { auth, admin, hr, roleAuth } = require("../middleware/auth");
const { getOrCreateMaster, findEmployeeByUserId } = require("../utils/helpers");
const { excel } = require("../utils/excelReader");

const upload = multer({ dest: "uploads/" });

/**
 * Detect report footer/summary rows (e.g. "Generated on 17 Jul 2026")
 * so they are never imported as employee records.
 */
function isFooterOrInvalidEmpNo(empNo) {
    if (!empNo) return true;
    const normalized = String(empNo).trim().toLowerCase();
    if (!normalized) return true;
    return (
        normalized.startsWith("generated on") ||
        normalized.startsWith("report generated") ||
        normalized.startsWith("exported on") ||
        normalized.startsWith("total")
    );
}

/* ============ BULK EMPLOYEE UPLOAD ============ */

router.post("/employees", auth, roleAuth(["admin", "hr"]), upload.single("file"), async (req, res) => {
    const rows = excel(req.file.path);
    const c = await db();

    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let errors = [];

    // Pre-load lookup caches for this upload to avoid ~20+ repeated queries per Excel row
    const masterCache = new Map();
    const getMasterCached = async (table, col, val, extra = null) => {
        if (!val) return null;
        const key = `${table}\0${col}\0${String(val).trim().toLowerCase()}`;
        if (masterCache.has(key)) return masterCache.get(key);
        const id = extra
            ? await getOrCreateMaster(c, table, col, val, extra)
            : await getOrCreateMaster(c, table, col, val);
        if (id) masterCache.set(key, id);
        return id;
    };

    const locationCache = new Map();
    const subDeptCache = new Map();

    let noAttendancePolicyId = null;
    try {
        const [noAtt] = await c.query("SELECT id FROM attendance_policies WHERE name = 'No Attendance' LIMIT 1");
        if (noAtt.length > 0) noAttendancePolicyId = noAtt[0].id;
    } catch (_) {}

    const empIdByNumber = new Map();
    try {
        const [allEmps] = await c.query("SELECT id, EmployeeNumber FROM employees WHERE EmployeeNumber IS NOT NULL");
        for (const e of allEmps) {
            empIdByNumber.set(String(e.EmployeeNumber).trim(), e.id);
        }
    } catch (_) {}

    for (const r of rows) {
        try {
            const empNo = r.EmployeeNumber || r['Employee Number'] || r.employee_number || r['Employee Code'] || r.employee_code || r.EmployeeCode || r['Emp No'] || r['Emp Number'] || r.emp_no || r.EmployeeID || r['Employee ID'] || null;
            const hasNameOrEmail = Boolean(
                r.FullName || r.Name || r.FirstName || r['First Name'] ||
                r.WorkEmail || r['Work Email'] || r.Email || r.email
            );
            if (isFooterOrInvalidEmpNo(empNo) || !hasNameOrEmail) {
                skipped++;
                errors.push(!empNo ? "Missing EmployeeNumber" : `Skipped invalid/footer row (${empNo})`);
                continue;
            }

            // ---- Master Data Lookups ----
            const locationName = r.Location || r.LocationName || null;
            const locationCountry = r.LocationCountry || r['Location Country'] || null;
            const departmentName = r.Department || null;
            const subDepartmentName = r.SubDepartment || r['Sub Department'] || null;
            const designationName = r.Designation || r.JobTitle || null;
            const secondaryDesignationName = r.SecondaryDesignation || r.SecondaryJobTitle || r['Secondary Designation'] || null;
            const buName = r.BusinessUnit || null;
            const legalName = r.LegalEntity || null;
            const costCenterCode = r.CostCenter || r.CostCenterCode || null;
            const bandName = r.Band || null;
            const payGradeName = r.PayGrade || r['Pay Grade'] || null;

            // Policy lookups - matching exact Excel column names
            const leavePlanName = r.LeavePlan || r['Leave Plan'] || null;
            const shiftPolicyName = r.ShiftPolicyName || r.ShiftPolicy || r['Shift Policy'] || null;
            const weeklyOffPolicyName = r.WeeklyOffPolicyName || r.WeeklyOffPolicy || r['Weekly Off Policy'] || null;
            const attendancePolicyName = r.AttendanceTimeTrackingPolicy || r.AttendancePolicy || r['Attendance Policy'] || null;
            const attendanceCaptureSchemeName = r.AttendanceCaptureScheme || r['Attendance Capture Scheme'] || null;
            const holidayListName = r.HolidayListName || r.HolidayList || r['Holiday List'] || null;
            const expensePolicyName = r.ExpensePolicyName || r.ExpensePolicy || r['Expense Policy'] || null;

            // ---- Ensure master data exists and get IDs (only if value provided) ----
            console.log(`\n📋 Processing Employee: ${empNo} - ${r.FullName || r.Name || ''}`);
            console.log(`   Master Data: Location="${locationName}", Dept="${departmentName}", Desig="${designationName}"`);

            // Create/update location with country (cached per upload)
            let locationId = null;
            if (locationName) {
                const locKey = `${String(locationName).trim().toLowerCase()}\0${locationCountry || ''}`;
                if (locationCache.has(locKey)) {
                    locationId = locationCache.get(locKey);
                } else {
                    const [existingLoc] = await c.query('SELECT id FROM locations WHERE name = ?', [locationName]);
                    if (existingLoc.length) {
                        locationId = existingLoc[0].id;
                        if (locationCountry) {
                            await c.query('UPDATE locations SET country = ? WHERE id = ?', [locationCountry, locationId]);
                        }
                    } else {
                        const [newLoc] = await c.query('INSERT INTO locations (name, country) VALUES (?, ?)', [locationName, locationCountry]);
                        locationId = newLoc.insertId;
                    }
                    locationCache.set(locKey, locationId);
                }
            }
            const locId = locationId;
            const deptId = departmentName ? await getMasterCached('departments', 'name', departmentName) : null;

            // Sub-department needs parent department_id (cached per upload)
            let subDeptId = null;
            if (subDepartmentName && deptId) {
                const subKey = `${deptId}\0${String(subDepartmentName).trim().toLowerCase()}`;
                if (subDeptCache.has(subKey)) {
                    subDeptId = subDeptCache.get(subKey);
                } else {
                    const [existingSubDept] = await c.query(
                        'SELECT id FROM sub_departments WHERE name = ? AND department_id = ?',
                        [subDepartmentName, deptId]
                    );
                    if (existingSubDept.length) {
                        subDeptId = existingSubDept[0].id;
                    } else {
                        const [newSubDept] = await c.query(
                            'INSERT INTO sub_departments (name, department_id) VALUES (?, ?)',
                            [subDepartmentName, deptId]
                        );
                        subDeptId = newSubDept.insertId;
                        console.log(`✓ Created new sub_departments: ${subDepartmentName} (ID: ${subDeptId})`);
                    }
                    subDeptCache.set(subKey, subDeptId);
                }
            }

            const desgId = designationName ? await getMasterCached('designations', 'name', designationName) : null;
            const secondaryDesgId = secondaryDesignationName ? await getMasterCached('designations', 'name', secondaryDesignationName) : null;
            const buId = buName ? await getMasterCached('business_units', 'name', buName) : null;
            const legalId = legalName ? await getMasterCached('legal_entities', 'name', legalName) : null;
            const costId = costCenterCode ? await getMasterCached('cost_centers', 'code', costCenterCode) : null;
            const bandId = bandName ? await getMasterCached('bands', 'name', bandName) : null;
            const payGradeId = payGradeName ? await getMasterCached('pay_grades', 'name', payGradeName) : null;

            // Policy IDs
            const leavePlanId = leavePlanName ? await getMasterCached('leave_plans', 'name', leavePlanName) : null;
            const shiftPolicyId = shiftPolicyName ? await getMasterCached('shift_policies', 'name', shiftPolicyName) : null;
            const weeklyOffPolicyId = await getMasterCached(
                'weekly_off_policies',
                'name',
                weeklyOffPolicyName,
                {
                    location_id: locId,
                    department_id: deptId,
                    shift_policy_id: shiftPolicyId
                }
            );
            let attendancePolicyId = attendancePolicyName ? await getMasterCached('attendance_policies', 'name', attendancePolicyName) : null;
            if (!attendancePolicyId) {
                attendancePolicyId = noAttendancePolicyId;
            }
            const attendanceCaptureSchemeId = attendanceCaptureSchemeName ? await getMasterCached('attendance_capture_schemes', 'name', attendanceCaptureSchemeName) : null;
            const holidayListId = holidayListName ? await getMasterCached('holiday_lists', 'name', holidayListName) : null;
            const expensePolicyId = expensePolicyName ? await getMasterCached('expense_policies', 'name', expensePolicyName) : null;

            console.log(`   IDs: Loc=${locationId}, Dept=${deptId}, Desig=${desgId}, Band=${bandId}`);

            // Reporting Manager lookup (cached by EmployeeNumber)
            let reportingManagerId = null;
            const mgrKey = r.ReportingManager || r['Reporting Manager'] || r.ReportingManagerEmployeeNumber;
            if (mgrKey) {
                reportingManagerId = empIdByNumber.get(String(mgrKey).trim()) || null;
            }

            // Dotted Line Manager lookup (cached by EmployeeNumber)
            let dottedLineManagerId = null;
            if (r.DottedLineManager || r['Dotted Line Manager']) {
                const dottedMgrNum = String(r.DottedLineManager || r['Dotted Line Manager']).trim();
                if (dottedMgrNum && dottedMgrNum !== 'Not Applicable' && dottedMgrNum !== 'N/A') {
                    dottedLineManagerId = empIdByNumber.get(dottedMgrNum) || null;
                }
            }

            // ---- Check employee exists ----
            const existingEmpId = empIdByNumber.get(String(empNo).trim());
            const existing = existingEmpId ? [{ id: existingEmpId }] : [];

            if (existing.length > 0) {
                // ---------- UPDATE ----------
                // Convert PhysicallyHandicapped to 0/1
                const physicallyHandicapped = (['Yes', 'YES', 'yes', 'Y', 'y', '1', 1, true].includes(r.PhysicallyHandicapped)) ? 1 : 0;

                // Parse notice_period - extract number from text like "3months" or "Default Notice period - 3months"
                let noticePeriod = null;
                if (r.notice_period || r.NoticePeriod) {
                    const noticeText = String(r.notice_period || r.NoticePeriod);
                    const match = noticeText.match(/(\d+)/); // Extract first number
                    if (match) {
                        noticePeriod = parseInt(match[1]);
                    }
                }

                await c.query(
                    `UPDATE employees SET
                        attendance_number = ?,
                        FirstName = ?,
                        MiddleName = ?,
                        LastName = ?,
                        FullName = ?,
                        WorkEmail = ?,
                        PersonalEmail = ?,
                        mobile_number = ?,
                        residence_number = ?,
                        PhoneNumber = ?,
                        Gender = ?,
                        MaritalStatus = ?,
                        BloodGroup = ?,
                        PhysicallyHandicapped = ?,
                        Nationality = ?,
                        DateOfBirth = ?,
                        current_address_line1 = ?,
                        current_address_line2 = ?,
                        current_city = ?,
                        current_state = ?,
                        current_zip = ?,
                        current_country = ?,
                        permanent_address_line1 = ?,
                        permanent_address_line2 = ?,
                        permanent_city = ?,
                        permanent_state = ?,
                        permanent_zip = ?,
                        permanent_country = ?,
                        father_name = ?,
                        mother_name = ?,
                        spouse_name = ?,
                        children_names = ?,
                        DateJoined = ?,
                        time_type = ?,
                        worker_type = ?,
                        EmploymentStatus = ?,
                        LocationId = ?,
                        DepartmentId = ?,
                        SubDepartmentId = ?,
                        DesignationId = ?,
                        SecondaryDesignationId = ?,
                        BusinessUnitId = ?,
                        LegalEntityId = ?,
                        BandId = ?,
                        PayGradeId = ?,
                        CostCenterId = ?,
                        reporting_manager_id = ?,
                        dotted_line_manager_id = ?,
                        leave_plan_id = ?,
                        shift_policy_id = ?,
                        weekly_off_policy_id = ?,
                        attendance_policy_id = ?,
                        attendance_capture_scheme_id = ?,
                        holiday_list_id = ?,
                        expense_policy_id = ?,
                        PANNumber = ?,
                        AadhaarNumber = ?,
                        pf_number = ?,
                        uan_number = ?,
                        lpa = ?,
                        basic_pct = ?,
                        hra_pct = ?,
                        medical_allowance = ?,
                        transport_allowance = ?,
                        special_allowance = ?,
                        paid_basic_monthly = ?,
                        working_days = ?,
                        loss_of_days = ?,
                        exit_date = ?,
                        exit_status = ?,
                        termination_type = ?,
                        termination_reason = ?,
                        resignation_note = ?,
                        comments = ?
                     WHERE EmployeeNumber = ?`,
                    [
                        r.attendance_number || r.AttendanceNumber || null,
                        r.FirstName || null,
                        r.MiddleName || null,
                        r.LastName || null,
                        r.FullName || r.DisplayName || r.Name || null,
                        r.WorkEmail || null,
                        r.PersonalEmail || r['Personal Email'] || null,
                        r.mobile_number || r.MobileNumber || r['Mobile Number'] || r.MobilePhone || r['Mobile Phone'] || r.mobile_phone || r.PhoneNumber || r['Phone Number'] || r.phone_number || null,
                        r.residence_number || r.ResidenceNumber || r['Residence Number'] || r.residence_phone || r['Residence Phone'] || null,
                        r.mobile_number || r.MobileNumber || r['Mobile Number'] || r.MobilePhone || r['Mobile Phone'] || r.mobile_phone || r.PhoneNumber || r['Phone Number'] || r.phone_number || null,
                        r.Gender || null,
                        r.MaritalStatus || null,
                        r.BloodGroup || null,
                        physicallyHandicapped,
                        r.Nationality || null,
                        r.DateOfBirth || r.DateofBirth || r.date_of_birth || r.DOB || r.dob || null,
                        r.current_address_line1 || r.CurrentAddressLine1 || null,
                        r.current_address_line2 || r.CurrentAddressLine2 || null,
                        r.current_city || r.CurrentCity || r.CurrentAddressCity || null,
                        r.current_state || r.CurrentState || r.CurrentAddressState || null,
                        r.current_zip || r.CurrentZip || r.CurrentAddressZip || null,
                        r.current_country || r.CurrentCountry || r.CurrentAddressCountry || null,
                        r.permanent_address_line1 || r.PermanentAddressLine1 || null,
                        r.permanent_address_line2 || r.PermanentAddressLine2 || null,
                        r.permanent_city || r.PermanentCity || r.PermanentAddressCity || null,
                        r.permanent_state || r.PermanentState || r.PermanentAddressState || null,
                        r.permanent_zip || r.PermanentZip || r.PermanentAddressZip || null,
                        r.permanent_country || r.PermanentCountry || r.PermanentAddressCountry || null,
                        r.father_name || r.FatherName || null,
                        r.mother_name || r.MotherName || null,
                        r.spouse_name || r.SpouseName || null,
                        r.children_names || r.ChildrenNames || null,
                        r.DateJoined || r.DateOfJoining || null,
                        r.time_type || r.TimeType || null,
                        r.worker_type || r.WorkerType || null,
                        r.EmploymentStatus || r.Status || null,
                        // r.notice_period || r.NoticePeriod || null,
                        locId,
                        deptId,
                        subDeptId,
                        desgId,
                        secondaryDesgId,
                        buId,
                        legalId,
                        bandId,
                        payGradeId,
                        costId,
                        reportingManagerId,
                        dottedLineManagerId,
                        leavePlanId,
                        shiftPolicyId,
                        weeklyOffPolicyId,
                        attendancePolicyId,
                        attendanceCaptureSchemeId,
                        holidayListId,
                        expensePolicyId,
                        r.PANNumber || null,
                        r.AadhaarNumber || null,
                        r.pf_number || r.PFNumber || null,
                        r.uan_number || r.UANNumber || null,
                        r.lpa || r.LPA || null,
                        r.basic_pct || r.BasicPct || null,
                        r.hra_pct || r.HRAPct || null,
                        r.medical_allowance || r.MedicalAllowance || null,
                        r.transport_allowance || r.TransportAllowance || null,
                        r.special_allowance || r.SpecialAllowance || null,
                        r.paid_basic_monthly || r.PaidBasicMonthly || null,
                        r.working_days || r.WorkingDays || null,
                        r.loss_of_days || r.LossOfDays || null,
                        r.exit_date || r.ExitDate || null,
                        r.exit_status || r.ExitStatus || null,
                        r.termination_type || r.TerminationType || null,
                        r.termination_reason || r.TerminationReason || null,
                        r.resignation_note || r.ResignationNote || null,
                        r.comments || r.Comments || null,
                        empNo
                    ]
                );
                updated++;
            } else {
                // ---------- INSERT ----------
                // Convert PhysicallyHandicapped to 0/1
                const physicallyHandicapped = (['Yes', 'YES', 'yes', 'Y', 'y', '1', 1, true].includes(r.PhysicallyHandicapped)) ? 1 : 0;

                // Parse notice_period - extract number from text like "3months" or "Default Notice period - 3months"
                let noticePeriod = null;
                if (r.notice_period || r.NoticePeriod) {
                    const noticeText = String(r.notice_period || r.NoticePeriod);
                    const match = noticeText.match(/(\d+)/); // Extract first number
                    if (match) {
                        noticePeriod = parseInt(match[1]);
                    }
                }

                const [insEmpRes] = await c.query(
                    `INSERT INTO employees
                     (EmployeeNumber, attendance_number, FirstName, MiddleName, LastName, FullName, 
                      WorkEmail, PersonalEmail, mobile_number, residence_number, PhoneNumber,
                      Gender, MaritalStatus, BloodGroup, PhysicallyHandicapped, 
                      Nationality, DateOfBirth,
                      current_address_line1, current_address_line2, current_city, current_state, current_zip, current_country,
                      permanent_address_line1, permanent_address_line2, permanent_city, permanent_state, permanent_zip, permanent_country,
                      father_name, mother_name, spouse_name, children_names,
                      DateJoined, time_type, worker_type, EmploymentStatus, notice_period,
                      LocationId, DepartmentId, SubDepartmentId, DesignationId, SecondaryDesignationId,
                      BusinessUnitId, LegalEntityId, BandId, PayGradeId, CostCenterId, reporting_manager_id, dotted_line_manager_id,
                      leave_plan_id, shift_policy_id, weekly_off_policy_id, attendance_policy_id, 
                      attendance_capture_scheme_id, holiday_list_id, expense_policy_id,
                      PANNumber, AadhaarNumber, pf_number, uan_number,
                      lpa, basic_pct, hra_pct, medical_allowance, transport_allowance, special_allowance,
                      paid_basic_monthly, working_days, loss_of_days,
                      exit_date, exit_status, termination_type, termination_reason, resignation_note, comments)
                     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                    [
                        empNo,
                        r.attendance_number || r.AttendanceNumber || null,
                        r.FirstName || null,
                        r.MiddleName || null,
                        r.LastName || null,
                        r.FullName || r.DisplayName || r.Name || null,
                        r.WorkEmail || null,
                        r.PersonalEmail || r['Personal Email'] || null,
                        r.mobile_number || r.MobileNumber || r['Mobile Number'] || r.MobilePhone || r['Mobile Phone'] || r.mobile_phone || r.PhoneNumber || r['Phone Number'] || r.phone_number || null,
                        r.residence_number || r.ResidenceNumber || r['Residence Number'] || r.residence_phone || r['Residence Phone'] || null,
                        r.mobile_number || r.MobileNumber || r['Mobile Number'] || r.MobilePhone || r['Mobile Phone'] || r.mobile_phone || r.PhoneNumber || r['Phone Number'] || r.phone_number || null,
                        r.Gender || null,
                        r.MaritalStatus || null,
                        r.BloodGroup || null,
                        physicallyHandicapped,
                        r.Nationality || null,
                        r.DateOfBirth || r.DateofBirth || r.date_of_birth || r.DOB || r.dob || null,
                        r.current_address_line1 || r.CurrentAddressLine1 || null,
                        r.current_address_line2 || r.CurrentAddressLine2 || null,
                        r.current_city || r.CurrentCity || r.CurrentAddressCity || null,
                        r.current_state || r.CurrentState || r.CurrentAddressState || null,
                        r.current_zip || r.CurrentZip || r.CurrentAddressZip || null,
                        r.current_country || r.CurrentCountry || r.CurrentAddressCountry || null,
                        r.permanent_address_line1 || r.PermanentAddressLine1 || null,
                        r.permanent_address_line2 || r.PermanentAddressLine2 || null,
                        r.permanent_city || r.PermanentCity || r.PermanentAddressCity || null,
                        r.permanent_state || r.PermanentState || r.PermanentAddressState || null,
                        r.permanent_zip || r.PermanentZip || r.PermanentAddressZip || null,
                        r.permanent_country || r.PermanentCountry || r.PermanentAddressCountry || null,
                        r.father_name || r.FatherName || null,
                        r.mother_name || r.MotherName || null,
                        r.spouse_name || r.SpouseName || null,
                        r.children_names || r.ChildrenNames || null,
                        r.DateJoined || r.DateOfJoining || null,
                        r.time_type || r.TimeType || null,
                        r.worker_type || r.WorkerType || null,
                        r.EmploymentStatus || r.Status || null,
                        noticePeriod,
                        locationId,
                        deptId,
                        subDeptId,
                        desgId,
                        secondaryDesgId,
                        buId,
                        legalId,
                        bandId,
                        payGradeId,
                        costId,
                        reportingManagerId,
                        dottedLineManagerId,
                        leavePlanId,
                        shiftPolicyId,
                        weeklyOffPolicyId,
                        attendancePolicyId,
                        attendanceCaptureSchemeId,
                        holidayListId,
                        expensePolicyId,
                        r.PANNumber || null,
                        r.AadhaarNumber || null,
                        r.pf_number || r.PFNumber || null,
                        r.uan_number || r.UANNumber || null,
                        r.lpa || r.LPA || null,
                        r.basic_pct || r.BasicPct || null,
                        r.hra_pct || r.HRAPct || null,
                        r.medical_allowance || r.MedicalAllowance || null,
                        r.transport_allowance || r.TransportAllowance || null,
                        r.special_allowance || r.SpecialAllowance || null,
                        r.paid_basic_monthly || r.PaidBasicMonthly || null,
                        r.working_days || r.WorkingDays || null,
                        r.loss_of_days || r.LossOfDays || null,
                        r.exit_date || r.ExitDate || null,
                        r.exit_status || r.ExitStatus || null,
                        r.termination_type || r.TerminationType || null,
                        r.termination_reason || r.TerminationReason || null,
                        r.resignation_note || r.ResignationNote || null,
                        r.comments || r.Comments || null
                    ]
                );
                empIdByNumber.set(String(empNo).trim(), insEmpRes.insertId);
                inserted++;
            }

        } catch (err) {
            skipped++;
            const errorMsg = `Row ${inserted + updated + skipped} (Employee: ${r.EmployeeNumber || 'Unknown'}): ${err.message}`;
            errors.push(errorMsg);
            console.error('❌ Employee upload error:', errorMsg);
            if (err.stack) console.error('Stack:', err.stack.split('\n').slice(0, 3).join('\n'));
        }
    }

    // Get master data counts after upload
    let masterCounts = [];
    try {
        const [counts] = await c.query(`
            SELECT 
                'locations' as table_name, COUNT(*) as count FROM locations
            UNION ALL SELECT 'departments', COUNT(*) FROM departments
            UNION ALL SELECT 'sub_departments', COUNT(*) FROM sub_departments
            UNION ALL SELECT 'designations', COUNT(*) FROM designations
            UNION ALL SELECT 'business_units', COUNT(*) FROM business_units
            UNION ALL SELECT 'legal_entities', COUNT(*) FROM legal_entities
            UNION ALL SELECT 'cost_centers', COUNT(*) FROM cost_centers
            UNION ALL SELECT 'bands', COUNT(*) FROM bands
            UNION ALL SELECT 'pay_grades', COUNT(*) FROM pay_grades
            UNION ALL SELECT 'leave_plans', COUNT(*) FROM leave_plans
            UNION ALL SELECT 'shift_policies', COUNT(*) FROM shift_policies
            UNION ALL SELECT 'weekly_off_policies', COUNT(*) FROM weekly_off_policies
            UNION ALL SELECT 'attendance_policies', COUNT(*) FROM attendance_policies
            UNION ALL SELECT 'attendance_capture_schemes', COUNT(*) FROM attendance_capture_schemes
            UNION ALL SELECT 'holiday_lists', COUNT(*) FROM holiday_lists
            UNION ALL SELECT 'expense_policies', COUNT(*) FROM expense_policies
        `);
        masterCounts = counts;
    } catch (countErr) {
        console.error('❌ Error fetching master counts:', countErr.message);
        masterCounts = [];
    }

    c.end();

    console.log('\n📊 Master Data Summary After Upload:');
    masterCounts.forEach(row => {
        console.log(`   ${row.table_name}: ${row.count} records`);
    });

    res.json({
        message: 'Employee upload completed',
        processed: rows.length,
        inserted,
        updated,
        skipped,
        errors: errors.slice(0, 20),
        summary: `✅ Inserted: ${inserted}, ✅ Updated: ${updated}, ⚠️ Skipped: ${skipped}`,
        masterDataCounts: masterCounts.reduce((acc, row) => {
            acc[row.table_name] = row.count;
            return acc;
        }, {})
    });
});

/* ============ BULK HOLIDAY UPLOAD ============ */

router.post("/holidays", auth, roleAuth(["admin", "hr"]), upload.single("file"), async (req, res) => {
    const rows = excel(req.file.path);
    const c = await db();

    let inserted = 0;
    let updated = 0;
    let skipped = 0;

    for (const r of rows) {
        try {
            const holidayDate = r.holiday_date || r.HolidayDate || r.date || r.Date || null;
            const holidayName = r.holiday_name || r.HolidayName || r.name || r.Name || null;
            const holidayType = r.holiday_type || r.HolidayType || r.type || r.Type || 'public';
            const applicableStates = r.applicable_states || r.ApplicableStates || r.states || null;
            const description = r.description || r.Description || null;

            if (!holidayDate || !holidayName) {
                skipped++;
                continue;
            }

            // Check if holiday exists
            const [existing] = await c.query(
                "SELECT id FROM holidays WHERE holiday_date = ? AND holiday_name = ?",
                [holidayDate, holidayName]
            );

            if (existing.length > 0) {
                // Update
                await c.query(
                    "UPDATE holidays SET holiday_type = ?, applicable_states = ?, description = ? WHERE id = ?",
                    [holidayType, applicableStates, description, existing[0].id]
                );
                updated++;
            } else {
                // Insert
                await c.query(
                    "INSERT INTO holidays (holiday_date, holiday_name, holiday_type, applicable_states, description) VALUES (?, ?, ?, ?, ?)",
                    [holidayDate, holidayName, holidayType, applicableStates, description]
                );
                inserted++;
            }

        } catch (err) {
            skipped++;
        }
    }

    c.end();
    res.json({ processed: rows.length, inserted, updated, skipped });
});

/* ============ TEST/DIAGNOSTIC ENDPOINT ============ */

router.get("/test-master-creation", auth, admin, async (req, res) => {
    const c = await db();

    try {
        // Test creating entries in all master tables
        const testData = {
            location: "Test Location " + Date.now(),
            department: "Test Department " + Date.now(),
            designation: "Test Designation " + Date.now(),
            businessUnit: "Test BU " + Date.now(),
            legalEntity: "Test Legal " + Date.now(),
            costCenter: "TEST" + Date.now(),
            band: "Test Band " + Date.now(),
            payGrade: "Test Grade " + Date.now(),
            leavePlan: "Test Leave Plan " + Date.now(),
            shiftPolicy: "Test Shift " + Date.now()
        };

        const { getOrCreateMaster } = require("../utils/helpers");

        const results = {};
        results.locationId = await getOrCreateMaster(c, 'locations', 'name', testData.location);
        results.departmentId = await getOrCreateMaster(c, 'departments', 'name', testData.department);
        results.designationId = await getOrCreateMaster(c, 'designations', 'name', testData.designation);
        results.businessUnitId = await getOrCreateMaster(c, 'business_units', 'name', testData.businessUnit);
        results.legalEntityId = await getOrCreateMaster(c, 'legal_entities', 'name', testData.legalEntity);
        results.costCenterId = await getOrCreateMaster(c, 'cost_centers', 'code', testData.costCenter);
        results.bandId = await getOrCreateMaster(c, 'bands', 'name', testData.band);
        results.payGradeId = await getOrCreateMaster(c, 'pay_grades', 'name', testData.payGrade);
        results.leavePlanId = await getOrCreateMaster(c, 'leave_plans', 'name', testData.leavePlan);
        results.shiftPolicyId = await getOrCreateMaster(c, 'shift_policies', 'name', testData.shiftPolicy);

        c.end();

        res.json({
            message: "Master data creation test successful",
            testData,
            results,
            allCreated: Object.values(results).every(id => id !== null && id > 0)
        });
    } catch (error) {
        c.end();
        res.status(500).json({ error: error.message, stack: error.stack });
    }
});

/* ============ BULK PAYROLL UPLOAD ============ */

router.post("/payroll", auth, roleAuth(["admin", "hr"]), upload.single("file"), async (req, res) => {
    const rows = excel(req.file.path);
    const c = await db();

    try {
        // Create payroll run
        const runMonth = req.body.month || new Date().getMonth() + 1;
        const runYear = req.body.year || new Date().getFullYear();
        const payrollType = req.body.payroll_type || rows[0]?.payroll_type || 'regular';

        const [runResult] = await c.query(
            "INSERT INTO payroll_runs (payroll_month, payroll_type) VALUES (?, ?)",
            [`${runYear}-${String(runMonth).padStart(2, '0')}`, payrollType]
        );
        const runId = runResult.insertId;

        let inserted = 0;
        let skipped = 0;
        let errors = [];

        // Log first row keys for debugging
        if (rows.length > 0) {
            console.log('📋 Excel columns found:', Object.keys(rows[0]));
        }

        for (const r of rows) {
            try {
                // Try multiple column name variations
                const empNo = r.EmployeeNumber || r['Employee Number'] || r.employee_number ||
                    r['Employee Code'] || r.employee_code || r.EmployeeCode ||
                    r['Emp No'] || r['Emp Number'] || r.emp_no || null;

                if (isFooterOrInvalidEmpNo(empNo)) {
                    skipped++;
                    if (errors.length < 10) { // Limit error messages
                        errors.push(!empNo
                            ? `Missing EmployeeNumber (Available columns: ${Object.keys(r).slice(0, 5).join(', ')}...)`
                            : `Skipped invalid/footer row (${empNo})`
                        );
                    }
                    continue;
                }

                // Find employee
                const [emp] = await c.query("SELECT id FROM employees WHERE EmployeeNumber = ?", [empNo]);
                if (emp.length === 0) {
                    skipped++;
                    errors.push(`Employee ${empNo} not found`);
                    continue;
                }

                const empId = emp[0].id;

                // Parse all payroll components from Excel
                const parseNum = (val) => parseFloat(val || 0) || 0;
                const parseInt2 = (val) => parseInt(val || 0) || 0;

                // Basic info
                const payrollMonth = r.payroll_month || `${runYear}-${String(runMonth).padStart(2, '0')}`;
                const employmentStatus = r.employment_status || r.EmploymentStatus || null;
                const dateOfJoining = r.date_of_joining || r.DateOfJoining || null;
                const dateOfBirth = r.date_of_birth || r.DateOfBirth || null;
                const locationName = r.location || r.Location || null;
                const departmentName = r.department || r.Department || null;
                const jobTitle = r.job_title || r.JobTitle || null;
                const payrollStatus = r.status || r.Status || 'processed';
                const statusDescription = r.status_description || r.StatusDescription || null;
                const warnings = r.warnings || r.Warnings || null;

                // Days calculation
                const actualPayableDays = parseNum(r.actual_payable_days);
                const workingDays = parseNum(r.working_days);
                const lossOfPayDays = parseNum(r.loss_of_pay_days);
                const daysPayable = parseNum(r.days_payable);
                const payableUnits = parseNum(r.payable_units);
                const remunerationAmount = parseNum(r.remuneration_amount);

                // Earnings
                const basic = parseNum(r.basic);
                const hra = parseNum(r.hra);
                const medicalAllowance = parseNum(r.medical_allowance);
                const transportAllowance = parseNum(r.transport_allowance);
                const specialAllowance = parseNum(r.special_allowance);
                const mealCoupons = parseNum(r.meal_coupons);
                const mobileInternetAllowance = parseNum(r.mobile_internet_allowance);
                const newspaperJournalAllowance = parseNum(r.newspaper_journal_allowance);
                const childEducationAllowance = parseNum(r.child_education_allowance);
                const incentives = parseNum(r.incentives);
                const otherReimbursement = parseNum(r.other_reimbursement);
                const relocationBonus = parseNum(r.relocation_bonus);
                const grossAmount = parseNum(r.gross_a);

                // Employer contributions
                const pfEmployer = parseNum(r.pf_employer);
                const esiEmployer = parseNum(r.esi_employer);
                const totalEmployerContributions = parseNum(r.total || (pfEmployer + esiEmployer));

                // Employee deductions
                const pfEmployee = parseNum(r.pf_employee);
                const esiEmployee = parseNum(r.esi_employee);
                const totalContributions = parseNum(r.total_contributions_b);
                const professionalTax = parseNum(r.professional_tax);
                const totalIncomeTax = parseNum(r.total_income_tax);
                const loanDeduction = parseNum(r.loan_deduction);
                const mealCouponServiceCharge = parseNum(r.meal_coupon_service_charge);
                const otherDeduction = parseNum(r.other_deduction);
                const mealCouponDeduction = parseNum(r.meal_coupon);
                const totalDeductions = parseNum(r.total_deductions_c);

                // Net pay
                const netPay = parseNum(r.net_pay);
                const cashAdvance = parseNum(r.cash_advance_d);
                const settlementAgainstAdvance = parseNum(r.settlement_against_advance_e);
                const socialMediaLoginInvoice = parseNum(r.socialmedia_login_invoice);
                const totalReimbursements = parseNum(r.total_reimbursements_f);
                const totalNetPay = parseNum(r.total_net_pay);

                // Insert payslip with all 53 columns
                await c.query(
                    `INSERT INTO payroll_slips 
                     (payroll_run_id, employee_id, employment_status, date_of_joining, date_of_birth,
                      location_name, department_name, job_title, payroll_status, status_description, warnings,
                      actual_payable_days, working_days, loss_of_pay_days, days_payable, payable_units, remuneration_amount,
                      basic, hra, medical_allowance, transport_allowance, special_allowance,
                      meal_coupons, mobile_internet_allowance, newspaper_journal_allowance, child_education_allowance,
                      incentives, other_reimbursement, relocation_bonus, gross_amount,
                      pf_employer, esi_employer, total_employer_contributions,
                      pf_employee, esi_employee, total_contributions,
                      professional_tax, total_income_tax, loan_deduction, meal_coupon_service_charge,
                      other_deduction, meal_coupon_deduction, total_deductions,
                      net_pay, cash_advance, settlement_against_advance, social_media_login_invoice,
                      total_reimbursements, total_net_pay) 
                     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                    [runId, empId, employmentStatus, dateOfJoining, dateOfBirth,
                        locationName, departmentName, jobTitle, payrollStatus, statusDescription, warnings,
                        actualPayableDays, workingDays, lossOfPayDays, daysPayable, payableUnits, remunerationAmount,
                        basic, hra, medicalAllowance, transportAllowance, specialAllowance,
                        mealCoupons, mobileInternetAllowance, newspaperJournalAllowance, childEducationAllowance,
                        incentives, otherReimbursement, relocationBonus, grossAmount,
                        pfEmployer, esiEmployer, totalEmployerContributions,
                        pfEmployee, esiEmployee, totalContributions,
                        professionalTax, totalIncomeTax, loanDeduction, mealCouponServiceCharge,
                        otherDeduction, mealCouponDeduction, totalDeductions,
                        netPay, cashAdvance, settlementAgainstAdvance, socialMediaLoginInvoice,
                        totalReimbursements, totalNetPay]
                );

                inserted++;

            } catch (err) {
                skipped++;
                errors.push(err.message);
            }
        }

        c.end();
        res.json({
            run_id: runId,
            processed: rows.length,
            inserted,
            skipped,
            errors: errors.slice(0, 10)
        });

    } catch (error) {
        c.end();
        res.status(500).json({ error: error.message });
    }
});


/* ============ BULK MONTHLY ATTENDANCE UPLOAD ============ */
// Access: HR and Manager only (not admin)

router.post("/monthly-attendance", auth, roleAuth(["hr", "manager"]), upload.single("file"), async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ success: false, message: "No file uploaded" });
    }

    const rows = excel(req.file.path);
    if (!rows || rows.length === 0) {
        return res.status(400).json({ success: false, message: "No rows found in Excel sheet" });
    }

    const c = await db();
    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let errors = [];

    try {
        // 1. Extract column keys from the first row
        const firstRow = rows[0];
        const allKeys = Object.keys(firstRow);

        // 2. Infer attendance_month from date column names like "01-Jun-2026"
        let attendanceMonth = null;
        let tableYear = null;
        let tableMonthNum = null;
        const MONTH_MAP = {
            Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
            Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12'
        };

        for (const key of allKeys) {
            const match = key.match(/^(\d{2})-([A-Za-z]{3})-(\d{4})$/);
            if (match) {
                const monthStr = match[2];
                const year = match[3];
                const mNum = MONTH_MAP[monthStr];
                if (mNum) {
                    attendanceMonth = `${year}-${mNum}`;
                    tableYear = year;
                    tableMonthNum = mNum;
                    break;
                }
            }
        }

        if (!attendanceMonth) {
            const now = new Date();
            tableYear = String(now.getFullYear());
            tableMonthNum = String(now.getMonth() + 1).padStart(2, '0');
            attendanceMonth = `${tableYear}-${tableMonthNum}`;
        }

        // 3. Per-month isolated table name: monthly_attendance_YYYY_MM
        //    e.g. monthly_attendance_2026_07
        const perMonthTable = `monthly_attendance_${tableYear}_${tableMonthNum}`;
        console.log(`[MONTHLY ATTENDANCE] Using table: ${perMonthTable} for month: ${attendanceMonth}`);

        // 4. Create per-month table if it does not exist (base columns only)
        await c.query(`
            CREATE TABLE IF NOT EXISTS \`${perMonthTable}\` (
                id INT AUTO_INCREMENT PRIMARY KEY,
                EmployeeNumber VARCHAR(50) NOT NULL,
                EmployeeName VARCHAR(150),
                JobTitle VARCHAR(100),
                BusinessUnit VARCHAR(100),
                Department VARCHAR(100),
                SubDepartment VARCHAR(100),
                Location VARCHAR(100),
                CostCenter VARCHAR(100),
                ReportingManager VARCHAR(100),
                attendance_month VARCHAR(7) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                UNIQUE KEY uq_emp (EmployeeNumber)
            )
        `);

        // 5. Get existing columns in this per-month table
        const [existingCols] = await c.query(`DESCRIBE \`${perMonthTable}\``);
        const existingColNames = existingCols.map(col => col.Field);

        // 6. Dynamically add any columns from the file that don't exist yet
        for (const key of allKeys) {
            if (['id', 'created_at', 'updated_at', 'attendance_month'].includes(key)) continue;
            if (existingColNames.includes(key)) continue;

            let colType = 'VARCHAR(100) NULL';
            if (key.match(/^\d{2}-[A-Za-z]{3}-\d{4}$/)) {
                // Day columns: e.g. 01-Jul-2026
                colType = 'VARCHAR(20) NULL';
            } else {
                const sampleVal = firstRow[key];
                if (typeof sampleVal === 'number') {
                    colType = 'DECIMAL(10, 2) NULL';
                }
            }

            await c.query(`ALTER TABLE \`${perMonthTable}\` ADD COLUMN ` + c.escapeId(key) + ` ` + colType);
            console.log(`[DB] Added column to ${perMonthTable}: ${key} (${colType})`);
        }

        // 7. Upsert rows into the per-month table
        for (const r of rows) {
            try {
                const empNo = r.EmployeeNumber || r.employee_number || null;
                if (isFooterOrInvalidEmpNo(empNo)) {
                    skipped++;
                    errors.push(!empNo ? "Missing EmployeeNumber in row" : `Skipped invalid/footer row (${empNo})`);
                    continue;
                }

                // Build insert column list — all keys from the row except internal ones
                const keysToInsert = Object.keys(r).filter(k => !['id', 'created_at', 'updated_at'].includes(k));
                if (!keysToInsert.includes('attendance_month')) {
                    keysToInsert.push('attendance_month');
                }

                const insertColumns = keysToInsert.map(k => c.escapeId(k)).join(', ');
                const insertPlaceholders = keysToInsert.map(() => '?').join(', ');
                const updateClause = keysToInsert
                    .filter(k => k !== 'EmployeeNumber' && k !== 'attendance_month')
                    .map(k => `${c.escapeId(k)} = VALUES(${c.escapeId(k)})`)
                    .join(', ');

                const values = keysToInsert.map(k => {
                    if (k === 'attendance_month') return attendanceMonth;
                    return r[k] !== undefined ? r[k] : null;
                });

                const sql = `
                    INSERT INTO \`${perMonthTable}\` (${insertColumns})
                    VALUES (${insertPlaceholders})
                    ON DUPLICATE KEY UPDATE ${updateClause}
                `;

                const [result] = await c.query(sql, values);
                if (result.affectedRows === 1) {
                    inserted++;
                } else {
                    updated++;
                }

                // --- Also inject into standard attendance table for real-time tracking ---
                const [emp] = await c.query("SELECT id FROM employees WHERE EmployeeNumber = ?", [empNo]);
                const [dbLeaveTypes] = await c.query("SELECT type_code, type_name FROM leave_types");
                const leaveCodeToName = new Map();
                const leaveNameToCode = new Map();

                // Standard default fallbacks
                leaveCodeToName.set('SL', 'Sick Leave');
                leaveCodeToName.set('CL', 'Casual Leave');
                leaveCodeToName.set('ML', 'Maternity Leave');
                leaveCodeToName.set('MRL', 'Marriage Leave');
                leaveCodeToName.set('MARRIAGE', 'Marriage Leave');
                leaveCodeToName.set('PL', 'Privilege Leave');
                leaveCodeToName.set('EL', 'Earned Leave');
                leaveCodeToName.set('UL', 'Loss of Pay');
                leaveCodeToName.set('LOP', 'Loss of Pay');

                dbLeaveTypes.forEach(lt => {
                    if (lt.type_code && lt.type_name) {
                        const codeUpper = String(lt.type_code).toUpperCase().trim();
                        const nameClean = String(lt.type_name).trim();
                        leaveCodeToName.set(codeUpper, nameClean);
                        leaveNameToCode.set(nameClean.toUpperCase(), codeUpper);
                    }
                });

                const getLeaveName = (code) => {
                    const cStr = String(code || '').toUpperCase().trim();
                    if (leaveCodeToName.has(cStr)) return leaveCodeToName.get(cStr);
                    return code;
                };

                const getLeaveCode = (valStr) => {
                    const upper = String(valStr || '').toUpperCase().trim();
                    if (leaveCodeToName.has(upper)) return upper;
                    for (const [nameUpper, code] of leaveNameToCode.entries()) {
                        if (upper.includes(nameUpper)) return code;
                    }
                    for (const [code] of leaveCodeToName.entries()) {
                        if (upper.includes(code)) return code;
                    }
                    return null;
                };

                if (emp.length > 0) {
                    const employeeId = emp[0].id;

                    for (const key of Object.keys(r)) {
                        const dateMatch = key.match(/^(\d{2})-([A-Za-z]{3})-(\d{4})$/);
                        if (dateMatch) {
                            const dayStr = dateMatch[1];
                            const monthStr = dateMatch[2];
                            const yearStr = dateMatch[3];
                            const mNum = MONTH_MAP[monthStr];
                            if (mNum) {
                                const formattedDate = `${yearStr}-${mNum}-${dayStr}`;
                                const val = String(r[key] || '').trim();
                                if (val) {
                                    let status = null;
                                    let workMode = 'Office';
                                    let notes = null;
                                    let totalWorkHours = 0.00;
                                    let grossHours = 0.00;

                                    const valUpper = val.toUpperCase().replace(/\s+/g, '');
                                    const isPresentCode = (codeStr) => {
                                        const s = String(codeStr || '').toUpperCase().trim();
                                        return s === 'P' || s.startsWith('P(') || s === 'WFH' || s === 'OD' || s.startsWith('A(');
                                    };

                                    if (valUpper.includes(':')) {
                                        const parts = valUpper.split(':');
                                        if (parts.length === 2) {
                                            const firstPart = parts[0].trim();
                                            const secondPart = parts[1].trim();

                                            if (isPresentCode(secondPart)) {
                                                status = 'half-day';
                                                totalWorkHours = 4.00;
                                                grossHours = 4.00;
                                                const leaveName = getLeaveName(firstPart);
                                                notes = (firstPart === 'UL' || firstPart === 'LOP')
                                                    ? 'Half Day Loss of Pay'
                                                    : `First Half ${leaveName}`;
                                            } else if (isPresentCode(firstPart)) {
                                                status = 'half-day';
                                                totalWorkHours = 4.00;
                                                grossHours = 4.00;
                                                const leaveName = getLeaveName(secondPart);
                                                notes = (secondPart === 'UL' || secondPart === 'LOP')
                                                    ? 'Half Day Loss of Pay'
                                                    : `Second Half ${leaveName}`;
                                            }
                                        }
                                    }

                                    if (!status) {
                                        if (['P', 'P(MS)', 'WFH', 'A(R)'].includes(valUpper) || valUpper.startsWith('P(')) {
                                            status = 'present';
                                            totalWorkHours = 8.00;
                                            grossHours = 8.00;
                                            if (valUpper === 'WFH') workMode = 'WFH';
                                        } else if (valUpper === 'A') {
                                            status = 'absent';
                                        } else if (valUpper === 'UL' || valUpper === 'LOP') {
                                            status = 'absent';
                                            notes = 'Loss of Pay';
                                        } else if (
                                            valUpper.includes('HD') ||
                                            valUpper.includes('/2') ||
                                            valUpper.includes('0.5') ||
                                            valUpper.includes('HALF')
                                        ) {
                                            status = 'half-day';
                                            totalWorkHours = 4.00;
                                            grossHours = 4.00;
                                            if (valUpper.includes('UL') || valUpper.includes('LOP')) {
                                                notes = 'Half Day Loss of Pay';
                                            } else {
                                                const leaveCode = getLeaveCode(valUpper) || 'Leave';
                                                notes = `Half Day ${getLeaveName(leaveCode)}`;
                                            }
                                        } else {
                                            const detectedCode = getLeaveCode(valUpper);
                                            if (detectedCode || valUpper.includes('LEAVE')) {
                                                status = 'on-leave';
                                                notes = detectedCode ? getLeaveName(detectedCode) : 'Leave';
                                            }
                                        }
                                    }

                                    if (status) {
                                        await c.query(`
                                            INSERT INTO attendance (employee_id, attendance_date, punch_date, work_mode, status, notes, total_work_hours, gross_hours)
                                            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                                            ON DUPLICATE KEY UPDATE
                                                work_mode = VALUES(work_mode),
                                                status = VALUES(status),
                                                notes = VALUES(notes),
                                                total_work_hours = VALUES(total_work_hours),
                                                gross_hours = VALUES(gross_hours)
                                        `, [employeeId, formattedDate, formattedDate, workMode, status, notes, totalWorkHours, grossHours]);
                                    }
                                }
                            }
                        }
                    }
                }
            } catch (rowErr) {
                skipped++;
                errors.push(`Employee ${r.EmployeeNumber || 'Unknown'}: ${rowErr.message}`);
                console.error("❌ Error upserting monthly attendance row:", rowErr);
            }
        }

        res.json({
            success: true,
            message: `Monthly attendance for ${attendanceMonth} saved to table '${perMonthTable}'`,
            processed: rows.length,
            inserted,
            updated,
            skipped,
            attendanceMonth,
            table: perMonthTable,
            errors: errors.slice(0, 20)
        });

    } catch (error) {
        console.error("❌ Monthly attendance upload failed:", error);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        c.end();
    }
});


/* ============ EXPORT ATTENDANCE (DATE RANGE OR MONTHLY) ============ */
// Access: Admin, HR and Manager
router.get("/monthly-attendance/export", auth, roleAuth(["admin", "hr", "manager"]), async (req, res) => {
    let c = null;
    try {
        c = await db();
        let month = req.query.month;
        let year = req.query.year;
        let startDateStr = req.query.startDate;
        let endDateStr = req.query.endDate;

        // Resolve startDateStr and endDateStr
        if (!startDateStr || !endDateStr) {
            if (month && year) {
                const paddedMonth = month.toString().padStart(2, '0');
                const lastDay = new Date(parseInt(year, 10), parseInt(month, 10), 0).getDate();
                startDateStr = `${year}-${paddedMonth}-01`;
                endDateStr = `${year}-${paddedMonth}-${String(lastDay).padStart(2, '0')}`;
            } else if (month && month.toString().includes('-')) {
                const [mY, mM] = month.toString().split('-');
                const lastDay = new Date(parseInt(mY, 10), parseInt(mM, 10), 0).getDate();
                startDateStr = `${mY}-${mM.padStart(2, '0')}-01`;
                endDateStr = `${mY}-${mM.padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
            } else {
                const today = new Date();
                const curYear = today.getFullYear();
                const curMonth = String(today.getMonth() + 1).padStart(2, '0');
                startDateStr = `${curYear}-${curMonth}-01`;
                endDateStr = today.toISOString().split('T')[0];
            }
        }

        // Validate date format and ordering
        if (startDateStr > endDateStr) {
            const temp = startDateStr;
            startDateStr = endDateStr;
            endDateStr = temp;
        }

        const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        const dates = [];
        const dateHeaders = [];

        const [sY, sM, sD] = startDateStr.split('-').map(Number);
        const [eY, eM, eD] = endDateStr.split('-').map(Number);
        const curr = new Date(sY, sM - 1, sD);
        const end = new Date(eY, eM - 1, eD);

        while (curr <= end) {
            const yNum = curr.getFullYear();
            const mNum = curr.getMonth() + 1;
            const dNum = curr.getDate();
            const dayStr = String(dNum).padStart(2, '0');
            const monthStr = String(mNum).padStart(2, '0');
            const monthName = monthNames[mNum - 1];

            dates.push(`${yNum}-${monthStr}-${dayStr}`);
            dateHeaders.push(`${dayStr}-${monthName}-${yNum}`);

            curr.setDate(curr.getDate() + 1);
        }

        // Role-based scoping: Manager exports reporting team + self; Admin/HR exports all active employees
        const userRole = (req.user.role || '').toLowerCase().trim();
        let empWhere = "WHERE (e.exit_status IS NULL OR e.exit_status <> 'separated')";
        const empParams = [];

        if (userRole === "manager") {
            const currentEmp = await findEmployeeByUserId(req.user.id);
            if (currentEmp) {
                empWhere += " AND (e.reporting_manager_id = ? OR e.id = ?)";
                empParams.push(currentEmp.id, currentEmp.id);
            }
        }

        const [employees] = await c.query(`
            SELECT 
                e.id,
                e.EmployeeNumber,
                CONCAT(e.FirstName, ' ', IFNULL(e.MiddleName, ''), ' ', e.LastName) AS EmployeeName,
                ds.name AS JobTitle,
                bu.name AS BusinessUnit,
                dept.name AS Department,
                sdept.name AS SubDepartment,
                loc.name AS Location,
                cc.code AS CostCenter,
                CONCAT(m.FirstName, ' ', m.LastName) AS ReportingManager,
                e.weekly_off_policy_id,
                e.leave_plan_id
            FROM employees e
            LEFT JOIN designations ds ON e.DesignationId = ds.id
            LEFT JOIN departments dept ON e.DepartmentId = dept.id
            LEFT JOIN sub_departments sdept ON e.SubDepartmentId = sdept.id
            LEFT JOIN locations loc ON e.LocationId = loc.id
            LEFT JOIN business_units bu ON e.BusinessUnitId = bu.id
            LEFT JOIN cost_centers cc ON e.CostCenterId = cc.id
            LEFT JOIN employees m ON e.reporting_manager_id = m.id
            ${empWhere}
            ORDER BY e.EmployeeNumber ASC
        `, empParams);

        employees.forEach(emp => {
            if (emp.EmployeeName) {
                emp.EmployeeName = emp.EmployeeName.replace(/\s+/g, ' ').trim();
            }
        });

        // Check if any uploaded monthly attendance tables exist for the months in range
        const uniqueMonths = [...new Set(dates.map(d => d.substring(0, 7)))];
        const uploadedDataMap = new Map();

        for (const ym of uniqueMonths) {
            const [amYear, amMonth] = ym.split('-');
            const perMonthTable = `monthly_attendance_${amYear}_${amMonth}`;
            let tableRows = [];

            try {
                const [tableCheck] = await c.query(
                    `SELECT TABLE_NAME FROM information_schema.TABLES
                     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
                    [perMonthTable]
                );

                if (tableCheck.length > 0) {
                    const [rList] = await c.query(`SELECT * FROM \`${perMonthTable}\``);
                    if (rList.length > 0 && Object.keys(rList[0]).some(k => /^\d{2}-[A-Za-z]{3}-\d{4}$/.test(k))) {
                        tableRows = rList;
                    }
                }

                if (tableRows.length === 0) {
                    const [legacyRows] = await c.query(
                        "SELECT * FROM monthly_attendance WHERE attendance_month = ?",
                        [ym]
                    );
                    if (legacyRows.length > 0 && Object.keys(legacyRows[0]).some(k => /^\d{2}-[A-Za-z]{3}-\d{4}$/.test(k))) {
                        tableRows = legacyRows;
                    }
                }
            } catch (tblErr) {
                console.warn(`[EXPORT] Failed checking uploaded table for ${ym}:`, tblErr.message);
            }

            for (const r of tableRows) {
                const empNum = String(r.EmployeeNumber || '').trim().toUpperCase();
                if (!empNum) continue;
                if (!uploadedDataMap.has(empNum)) {
                    uploadedDataMap.set(empNum, new Map());
                }
                const empDates = uploadedDataMap.get(empNum);
                for (const k of Object.keys(r)) {
                    if (/^\d{2}-[A-Za-z]{3}-\d{4}$/.test(k)) {
                        let cellVal = String(r[k] || '').trim().toUpperCase();
                        if (cellVal === 'UL') cellVal = 'LOP';
                        if (cellVal === 'UL:P') cellVal = 'LOP:P';
                        if (cellVal === 'P:UL') cellVal = 'P:LOP';
                        if (cellVal === 'BA:P' || cellVal === 'P:BA' || cellVal === 'BA' || cellVal === 'OD' || cellVal === 'WFH') cellVal = 'P';
                        empDates.set(k, cellVal);
                    }
                }
            }
        }

        // Fetch Weekly Off policies
        const [weekOffs] = await c.query("SELECT * FROM weekly_off_policies");
        const weekOffMap = new Map(weekOffs.map(w => [w.id, w]));

        // Fetch Public Holidays
        let holidayDates = new Set();
        try {
            const [hList] = await c.query(
                "SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS h_date FROM holidays WHERE holiday_date BETWEEN ? AND ?",
                [startDateStr, endDateStr]
            );
            hList.forEach(h => {
                if (h.h_date) holidayDates.add(h.h_date);
            });
        } catch (hErr) {
            console.warn("[EXPORT] No holidays table found or query failed:", hErr.message);
        }

        // Fetch Approved Leaves
        const [leavesList] = await c.query(`
            SELECT l.employee_id, 
                   DATE_FORMAT(l.start_date, '%Y-%m-%d') AS start_date, 
                   DATE_FORMAT(l.end_date, '%Y-%m-%d') AS end_date, 
                   l.leave_type, l.is_half_day, l.half_day_session, lt.type_code
            FROM leaves l
            LEFT JOIN leave_types lt ON l.leave_type_id = lt.id
            WHERE l.status = 'approved' AND NOT (l.end_date < ? OR l.start_date > ?)
        `, [startDateStr, endDateStr]);

        const leaveMap = new Map();
        leavesList.forEach(l => {
            if (!l.start_date || !l.end_date) return;
            const [fsY, fsM, fsD] = l.start_date.split('-').map(Number);
            const [feY, feM, feD] = l.end_date.split('-').map(Number);
            let d = new Date(fsY, fsM - 1, fsD);
            const endD = new Date(feY, feM - 1, feD);

            let lCode = (l.type_code || l.leave_type || 'CL').toUpperCase();
            const lType = String(l.leave_type || '').toUpperCase();
            if (lType.includes('WFH') || lType.includes('REMOTE') || lType.includes('WORK FROM HOME')) lCode = 'P';
            if (lType.includes('SICK') || lType === 'SL') lCode = 'SL';
            else if (lType.includes('CASUAL') || lType === 'CL') lCode = 'CL';
            else if (lType.includes('MATERNITY') || lType === 'ML') lCode = 'ML';
            else if (lType.includes('MARRIAGE') || lType === 'MRL') lCode = 'MRL';
            else if (lType.includes('PRIVILEGE') || lType === 'PL') lCode = 'PL';
            else if (lType.includes('EARNED') || lType === 'EL') lCode = 'EL';
            else if (lType.includes('UNPAID') || lType.includes('LOSS OF PAY') || lType === 'LOP') lCode = 'LOP';
            else if (lType.includes('BEREAVEMENT') || lType === 'BL' || lType === 'BA') lCode = 'BL';
            if (lCode === 'BA') lCode = 'BL';

            const isHalf = Number(l.is_half_day) === 1 || String(l.is_half_day) === 'true';
            const sess = String(l.half_day_session || '').toLowerCase();

            let finalCode = lCode;
            if (isHalf) {
                if (sess.includes('first') || sess.includes('1st')) {
                    finalCode = `${lCode}:P`;
                } else {
                    finalCode = `P:${lCode}`;
                }
            }
            if (finalCode === 'BA:P' || finalCode === 'P:BA' || finalCode === 'BA' || finalCode === 'OD' || finalCode === 'WFH') {
                finalCode = 'P';
            }

            while (d <= endD) {
                const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                leaveMap.set(`${l.employee_id}_${dateStr}`, finalCode);
                d.setDate(d.getDate() + 1);
            }
        });

        // Fetch Live Attendance Logs
        const [attendanceList] = await c.query(`
            SELECT employee_id, DATE_FORMAT(attendance_date, '%Y-%m-%d') AS att_date, status, work_mode, notes
            FROM attendance
            WHERE attendance_date BETWEEN ? AND ?
        `, [startDateStr, endDateStr]);

        const attMap = new Map();
        attendanceList.forEach(a => {
            if (a.att_date) {
                attMap.set(`${a.employee_id}_${a.att_date}`, { status: a.status, work_mode: a.work_mode, notes: a.notes });
            }
        });

        // Also merge biometric daily records & punches so biometric users are recognized
        try {
            const [bdaList] = await c.query(`
                SELECT employee_id, DATE_FORMAT(attendance_date, '%Y-%m-%d') AS att_date, status, 'Biometric' AS work_mode, 'Biometric Attendance' AS notes
                FROM biometric_daily_attendance
                WHERE attendance_date BETWEEN ? AND ?
            `, [startDateStr, endDateStr]);
            (bdaList || []).forEach(b => {
                const k = `${b.employee_id}_${b.att_date}`;
                if (!attMap.has(k)) {
                    attMap.set(k, { status: (b.status === 'half_day' || b.status === 'half-day') ? 'present' : (b.status || 'present'), work_mode: 'Biometric', notes: 'Biometric Attendance' });
                }
            });
        } catch (_) { }

        try {
            const [bpList] = await c.query(`
                SELECT employee_id, DATE_FORMAT(punch_date, '%Y-%m-%d') AS att_date, 'present' AS status, 'Biometric' AS work_mode, 'Biometric Punch' AS notes
                FROM biometric_punches
                WHERE punch_date BETWEEN ? AND ?
                GROUP BY employee_id, punch_date
            `, [startDateStr, endDateStr]);
            (bpList || []).forEach(bp => {
                const k = `${bp.employee_id}_${bp.att_date}`;
                if (!attMap.has(k)) {
                    attMap.set(k, { status: 'present', work_mode: 'Biometric', notes: 'Biometric Punch' });
                }
            });
        } catch (_) { }

        const rowsToExport = employees.map(e => {
            const row = {
                EmployeeNumber: e.EmployeeNumber || '',
                EmployeeName: e.EmployeeName || '',
                JobTitle: e.JobTitle || '',
                BusinessUnit: e.BusinessUnit || '',
                Department: e.Department || '',
                SubDepartment: e.SubDepartment || '',
                Location: e.Location || '',
                CostCenter: e.CostCenter || '',
                ReportingManager: e.ReportingManager || ''
            };

            const wop = weekOffMap.get(e.weekly_off_policy_id);
            const weekOffDays = [];
            if (wop) {
                if (Number(wop.sunday_off) === 1) weekOffDays.push(0);
                if (Number(wop.monday_off) === 1) weekOffDays.push(1);
                if (Number(wop.tuesday_off) === 1) weekOffDays.push(2);
                if (Number(wop.wednesday_off) === 1) weekOffDays.push(3);
                if (Number(wop.thursday_off) === 1) weekOffDays.push(4);
                if (Number(wop.friday_off) === 1) weekOffDays.push(5);
                if (Number(wop.saturday_off) === 1) weekOffDays.push(6);
            } else {
                weekOffDays.push(0, 6);
            }

            let presentCount = 0;
            let absentCount = 0;
            let woCount = 0;
            let holidayCount = 0;
            let wfhCount = 0;
            let onDutyCount = 0;
            let wowCount = 0;
            let wohCount = 0;
            let missingSwipeCount = 0;
            let lateArrivalCount = 0;
            let paidLeaveCount = 0;
            let unpaidLeaveCount = 0;

            const empNumKey = String(e.EmployeeNumber || '').trim().toUpperCase();
            const uploadedDates = uploadedDataMap.get(empNumKey);

            for (let i = 0; i < dates.length; i++) {
                const dateStr = dates[i];
                const header = dateHeaders[i];
                let code = '';

                // 1. Check if uploaded data has this date
                if (uploadedDates && uploadedDates.has(header)) {
                    code = uploadedDates.get(header);
                }

                // 2. Dynamic generation if not found in uploaded table
                if (!code) {
                    const key = `${e.id}_${dateStr}`;
                    const att = attMap.get(key);
                    const leaveCode = leaveMap.get(key);
                    const [dy, dm, dd] = dateStr.split('-').map(Number);
                    const dayOfWeek = new Date(dy, dm - 1, dd).getDay();
                    const isWeekOff = weekOffDays.includes(dayOfWeek);
                    const isHoliday = holidayDates.has(dateStr);

                    if (att) {
                        if (att.notes === 'LOP' || att.notes === 'Loss of Pay') {
                            code = 'LOP';
                        } else if (att.status === 'present') {
                            code = 'P';
                        } else if (att.status === 'half-day') {
                            let halfCode = leaveCode;
                            if (!halfCode || (!halfCode.includes(':P') && !halfCode.includes('P:'))) {
                                if (att.notes && (att.notes.includes(':P') || att.notes.includes('P:'))) {
                                    halfCode = att.notes.trim();
                                } else if (att.notes && (att.notes.toLowerCase().includes('loss of pay') || att.notes.toLowerCase().includes('lop') || att.notes.toLowerCase().includes('ul'))) {
                                    if (att.notes.toLowerCase().includes('second') || att.notes.toLowerCase().includes('2nd')) {
                                        halfCode = 'P:LOP';
                                    } else {
                                        halfCode = 'LOP:P';
                                    }
                                } else if (att.notes && (att.notes.toLowerCase().includes('first') || att.notes.toLowerCase().includes('1st'))) {
                                    let codePrefix = leaveCode;
                                    if (!codePrefix || codePrefix === 'P') {
                                        const nLower = att.notes.toLowerCase();
                                        if (nLower.includes('sick')) codePrefix = 'SL';
                                        else if (nLower.includes('casual')) codePrefix = 'CL';
                                        else if (nLower.includes('maternity')) codePrefix = 'ML';
                                        else if (nLower.includes('marriage') || nLower.includes('mrl')) codePrefix = 'MRL';
                                        else if (nLower.includes('privilege')) codePrefix = 'PL';
                                        else if (nLower.includes('earned')) codePrefix = 'EL';
                                        else codePrefix = 'CL';
                                    }
                                    halfCode = `${codePrefix}:P`;
                                } else if (att.notes && (att.notes.toLowerCase().includes('second') || att.notes.toLowerCase().includes('2nd'))) {
                                    let codePrefix = leaveCode;
                                    if (!codePrefix || codePrefix === 'P') {
                                        const nLower = att.notes.toLowerCase();
                                        if (nLower.includes('sick')) codePrefix = 'SL';
                                        else if (nLower.includes('casual')) codePrefix = 'CL';
                                        else if (nLower.includes('maternity')) codePrefix = 'ML';
                                        else if (nLower.includes('marriage') || nLower.includes('mrl')) codePrefix = 'MRL';
                                        else if (nLower.includes('privilege')) codePrefix = 'PL';
                                        else if (nLower.includes('earned')) codePrefix = 'EL';
                                        else codePrefix = 'CL';
                                    }
                                    halfCode = `P:${codePrefix}`;
                                } else {
                                    halfCode = (leaveCode && leaveCode !== 'P') ? `${leaveCode}:P` : 'P';
                                }
                            }
                            code = halfCode;
                        } else if (att.status === 'on-leave') {
                            code = leaveCode || 'CL';
                        } else if (att.status === 'absent') {
                            code = isHoliday ? 'H' : (isWeekOff ? 'WO' : 'A');
                        } else {
                            code = 'P';
                        }
                    } else if (leaveCode) {
                        code = leaveCode;
                    } else if (isHoliday) {
                        code = 'H';
                    } else if (isWeekOff) {
                        code = 'WO';
                    } else {
                        const dDate = new Date(dy, dm - 1, dd);
                        const todayNoon = new Date();
                        todayNoon.setHours(12, 0, 0, 0);
                        if (dDate > todayNoon) {
                            code = '-';
                        } else {
                            code = 'A';
                        }
                    }
                }

                if (code === 'BA:P' || code === 'P:BA' || code === 'BA' || code === 'OD' || code === 'WFH') {
                    code = 'P';
                }

                // Update summary counters
                const codeUpper = (code || '').toUpperCase();
                const [cdy, cdm, cdd] = dateStr.split('-').map(Number);
                const dayOfWeek = new Date(cdy, cdm - 1, cdd).getDay();
                const isWeekOff = weekOffDays.includes(dayOfWeek);
                const isHoliday = holidayDates.has(dateStr);

                if (codeUpper === 'P') {
                    if (isWeekOff) {
                        wowCount++;
                    } else if (isHoliday) {
                        wohCount++;
                    } else {
                        presentCount++;
                    }
                } else if (codeUpper === 'WFH') {
                    wfhCount++;
                    if (isWeekOff) {
                        wowCount++;
                    } else if (isHoliday) {
                        wohCount++;
                    } else {
                        presentCount++;
                    }
                } else if (codeUpper === 'OD') {
                    onDutyCount++;
                    if (isWeekOff) {
                        wowCount++;
                    } else if (isHoliday) {
                        wohCount++;
                    } else {
                        presentCount++;
                    }
                } else if (codeUpper === 'A') {
                    absentCount++;
                } else if (codeUpper === 'WO') {
                    woCount++;
                } else if (codeUpper === 'H') {
                    holidayCount++;
                } else if (codeUpper === 'LOP') {
                    unpaidLeaveCount++;
                } else if (codeUpper === 'P:LOP' || codeUpper === 'LOP:P') {
                    if (isWeekOff) {
                        wowCount += 0.5;
                    } else if (isHoliday) {
                        wohCount += 0.5;
                    } else {
                        presentCount += 0.5;
                    }
                    unpaidLeaveCount += 0.5;
                } else if (codeUpper.includes(':P') || codeUpper.includes('P:')) {
                    if (isWeekOff) {
                        wowCount += 0.5;
                    } else if (isHoliday) {
                        wohCount += 0.5;
                    } else {
                        presentCount += 0.5;
                    }
                    paidLeaveCount += 0.5;
                } else if (['CL', 'SL', 'PL', 'EL', 'ML', 'MRL', 'BL'].includes(codeUpper)) {
                    paidLeaveCount++;
                }

                row[header] = code;
            }

            // Summary columns matching format
            row['Total Days'] = dates.length;
            row['Present'] = presentCount;
            row['Absent'] = absentCount;
            row['WO'] = woCount;
            row['Holidays'] = holidayCount;
            row['WFH'] = wfhCount;
            row['On Duty'] = onDutyCount;
            row['WOW'] = wowCount;
            row['WOH'] = wohCount;
            row['Missing Swipe'] = missingSwipeCount;
            row['Late Arrivals'] = lateArrivalCount;
            row['Paid Leaves'] = paidLeaveCount;
            row['Unpaid Leaves'] = unpaidLeaveCount;

            return row;
        });

        const XLSX = require('xlsx');
        const workbook = XLSX.utils.book_new();
        const worksheet = XLSX.utils.json_to_sheet(rowsToExport);
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Attendance Report');

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        const downloadFileName = startDateStr === endDateStr
            ? `Attendance_Report_${startDateStr}.xlsx`
            : `Attendance_Report_${startDateStr}_to_${endDateStr}.xlsx`;

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${downloadFileName}"`);
        res.send(buffer);
    } catch (error) {
        console.error("❌ Export attendance failed:", error);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        if (c) c.end();
    }
});


/* ============ BULK PAYROLL CONTRACT UPLOAD ============ */

router.post("/payroll-contracts", auth, roleAuth(["admin", "hr"]), upload.single("file"), async (req, res) => {
    const rows = excel(req.file.path);
    const c = await db();
    const bodyTemplateId = req.body.template_id;

    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let errors = [];

    try {
        await c.beginTransaction();

        for (const r of rows) {
            try {
                const empNo = r.EmployeeNumber || r['Employee Number'] || r.employee_number || r.EmployeeCode || r.EmployeeID || r['Employee ID'];
                // Universal amount resolution for ALL employees:
                // Accepts Monthly Salary or Annual CTC under any standard column name
                const monthlyInput = parseFloat(
                    r.monthly_salary || r['Monthly Salary'] || r.MonthlySalary || r.monthly || r.Monthly ||
                    r.monthly_gross || r['Monthly Gross'] || r.monthly_ctc || r['Monthly CTC'] || 0
                );
                const annualInput = parseFloat(
                    r.annual_ctc || r.AnnualCTC || r['Annual CTC'] || r.ctc || r.CTC || r.lpa || r.LPA || 0
                );
                const generalAmount = parseFloat(
                    r.remuneration_amount || r['Remuneration Amount'] || r.remuneration || r.Salary || r.salary || r.Gross || r.gross || r.amount || r.Amount || 0
                );

                // Helper to normalize annual CTC for ALL employees (removes erroneous +1800 if present)
                const normalizeAnnual = (val) => {
                    let cleaned = Number(val);
                    const monthlyEquivalent = cleaned / 12;
                    // Detect if the erroneous +1800 formula was added in spreadsheet (e.g. ends in 1800 or monthly inflated by 150)
                    const hasPlus1800Artifact = (cleaned % 10000 === 1800) || (cleaned > 200000 && monthlyEquivalent % 100 === 40 && (cleaned - 1800) % 12 === 0);
                    if (hasPlus1800Artifact) {
                        cleaned -= 1800;
                    }
                    return Math.round(cleaned);
                };

                let annualCTC = 0;
                if (monthlyInput > 0) {
                    // Universal for ALL employees: Pure monthly * 12 strictly without adding 1800 or any other value
                    annualCTC = Math.round(monthlyInput * 12);
                } else if (annualInput > 0) {
                    // Universal for ALL employees: Normalize annual CTC
                    annualCTC = normalizeAnnual(annualInput);
                } else if (generalAmount > 0) {
                    // Universal for ALL employees:
                    // If under 200,000, it is a monthly figure (min annual package in company is > 300,000)
                    // Pure monthly * 12 without adding 1800
                    if (generalAmount < 200000) {
                        annualCTC = Math.round(generalAmount * 12);
                    } else {
                        annualCTC = normalizeAnnual(generalAmount);
                    }
                }
                const templateNameFromRow = r.template_name || r.TemplateName || r['Template Name'] || r.Template || r.salary_template || r.SalaryTemplate;

                if (!empNo) {
                    skipped++;
                    errors.push("Missing Employee Number in row");
                    continue;
                }

                let finalTemplateId = bodyTemplateId;

                // Lookup template ID by name if provided in row
                if (templateNameFromRow) {
                    const [templateRows] = await c.query(
                        "SELECT template_id FROM salary_structure_templates WHERE template_name = ? OR description = ? LIMIT 1",
                        [templateNameFromRow, templateNameFromRow]
                    );
                    if (templateRows.length > 0) {
                        finalTemplateId = templateRows[0].template_id;
                    } else {
                        skipped++;
                        errors.push(`Template '${templateNameFromRow}' not found for employee ${empNo}`);
                        continue;
                    }
                }

                if (!finalTemplateId) {
                    skipped++;
                    errors.push(`No template specified for employee ${empNo}`);
                    continue;
                }

                // Find employee and their join date
                const [empRows] = await c.query("SELECT id, DateJoined FROM employees WHERE EmployeeNumber = ?", [empNo]);
                if (empRows.length === 0) {
                    skipped++;
                    errors.push(`Employee ${empNo} not found`);
                    continue;
                }

                const employeeId = empRows[0].id;
                const rawEffective = r.effective_from ?? r.effective_date ?? r.EffectiveDate ?? r['Effective Date'] ?? r['Effective From'] ?? r.effectiveFrom ?? r.EffectiveFrom;

                let effectiveFrom = null;
                if (rawEffective !== undefined && rawEffective !== null && String(rawEffective).trim() !== '') {
                    const str = String(rawEffective).trim();
                    if (rawEffective instanceof Date && !isNaN(rawEffective.getTime())) {
                        effectiveFrom = rawEffective.toISOString().split('T')[0];
                    } else if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(str)) {
                        const [y, m, d] = str.split('T')[0].split(/[-/]/).map(Number);
                        const dt = new Date(Date.UTC(y, m - 1, d));
                        if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
                            effectiveFrom = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
                        }
                    } else if (/^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(str)) {
                        const [d, m, y] = str.split(/[-/]/).map(Number);
                        const dt = new Date(Date.UTC(y, m - 1, d));
                        if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
                            effectiveFrom = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
                        }
                    } else if (/^\d+(\.\d+)?$/.test(str) && Number(str) > 20000 && Number(str) < 100000) {
                        // Excel serial date
                        const dt = new Date(Math.round((Number(str) - 25569) * 86400 * 1000));
                        if (!isNaN(dt.getTime())) {
                            effectiveFrom = dt.toISOString().split('T')[0];
                        }
                    } else {
                        const dt = new Date(str);
                        if (!isNaN(dt.getTime())) {
                            effectiveFrom = dt.toISOString().split('T')[0];
                        }
                    }

                    if (!effectiveFrom) {
                        skipped++;
                        errors.push(`Invalid effective_from '${str}' for employee ${empNo} (use YYYY-MM-DD)`);
                        continue;
                    }
                } else {
                    const joined = empRows[0].DateJoined;
                    effectiveFrom = joined instanceof Date
                        ? joined.toISOString().split('T')[0]
                        : (joined ? String(joined).split('T')[0] : new Date().toISOString().split('T')[0]);
                }

                // 1. Supersede existing active contracts
                await c.query(
                    `UPDATE employee_salary_contracts
                     SET status = 'Superseded', effective_to = DATE_SUB(?, INTERVAL 1 DAY), updated_at = NOW()
                     WHERE employee_id = ? AND status = 'Active' AND effective_from <= ?`,
                    [effectiveFrom, employeeId, effectiveFrom]
                );

                // 2. Insert new contract
                await c.query(
                    `INSERT INTO employee_salary_contracts (employee_id, template_id, annual_ctc, effective_from, status, created_by)
                     VALUES (?, ?, ?, ?, 'Active', ?)`,
                    [employeeId, finalTemplateId, annualCTC, effectiveFrom, req.user.id]
                );

                // 3. Sync with employees table lpa column
                await c.query(
                    `UPDATE employees SET lpa = ? WHERE id = ?`,
                    [annualCTC, employeeId]
                );

                inserted++;
            } catch (err) {
                skipped++;
                errors.push(`Error for employee ${r.EmployeeNumber || 'Unknown'}: ${err.message}`);
            }
        }

        await c.commit();
        res.json({
            success: true,
            message: 'Payroll contracts upload completed',
            processed: rows.length,
            inserted,
            skipped,
            errors: errors.slice(0, 20)
        });

    } catch (error) {
        if (c) await c.rollback();
        res.status(500).json({ success: false, message: error.message });
    } finally {
        if (c) c.end();
    }
});

/* ============ EMPLOYEE BANK DETAILS (LIST, TEMPLATE, BULK EXCEL UPLOAD) ============ */

function normalizeBankHeaderKey(key) {
    return String(key || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function parseBankDetailsSheet(filePath) {
    const wb = XLSX.readFile(filePath, { cellDates: false });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rawRows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null, raw: false });

    let headerRowIndex = 0;
    for (let i = 0; i < Math.min(20, rawRows.length); i++) {
        const nonEmpty = (rawRows[i] || []).filter(cell => cell !== null && cell !== undefined && String(cell).trim() !== '').length;
        if (nonEmpty >= 3) {
            headerRowIndex = i;
            break;
        }
    }

    const rows = XLSX.utils.sheet_to_json(sheet, { range: headerRowIndex, defval: null, raw: false });
    return rows.filter(row => Object.values(row).some(v => v !== null && v !== undefined && String(v).trim() !== ''));
}

function pickBankField(normalizedRow, aliases) {
    for (const alias of aliases) {
        const val = normalizedRow[alias];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
            return String(val).trim();
        }
    }
    return null;
}

async function ensureEmployeeBankDetailsTable(conn) {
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
}

router.get("/employee-bank-details", auth, roleAuth(["admin", "hr", "finance"]), async (req, res) => {
    let c = null;
    try {
        c = await db();
        await ensureEmployeeBankDetailsTable(c);
        const search = String(req.query.q || '').trim();

        let sql = `
            SELECT 
                COALESCE(bd.id, e.id) as id,
                e.id as employee_id,
                e.EmployeeNumber as Empno,
                e.FullName as Name,
                COALESCE(bd.Department, d.name, 'Unassigned') as Department,
                COALESCE(bd.PaymentMode, 'Not Set') as PaymentMode,
                CASE 
                    WHEN bd.Bank IS NOT NULL AND bd.Bank != '' AND bd.Bank != 'N/A' THEN bd.Bank
                    WHEN ba.bank_name IS NOT NULL AND ba.bank_name != '' THEN ba.bank_name
                    ELSE 'No Bank Details'
                END as Bank,
                CASE 
                    WHEN bd.IFSCCode IS NOT NULL AND bd.IFSCCode != '' AND bd.IFSCCode != 'N/A' THEN bd.IFSCCode
                    WHEN ba.ifsc_code IS NOT NULL AND ba.ifsc_code != '' THEN ba.ifsc_code
                    ELSE 'N/A'
                END as IFSCCode,
                CASE 
                    WHEN bd.BankAccountNo IS NOT NULL AND bd.BankAccountNo != '' AND bd.BankAccountNo != 'N/A' THEN bd.BankAccountNo
                    WHEN ba.account_number IS NOT NULL AND ba.account_number != '' THEN ba.account_number
                    ELSE 'N/A'
                END as BankAccountNo,
                CASE
                    WHEN (bd.Bank IS NOT NULL AND bd.Bank != '' AND bd.Bank != 'N/A' AND bd.BankAccountNo IS NOT NULL AND bd.BankAccountNo != '' AND bd.BankAccountNo != 'N/A')
                      OR (ba.bank_name IS NOT NULL AND ba.bank_name != '' AND ba.account_number IS NOT NULL AND ba.account_number != '') THEN 'AVAILABLE'
                    ELSE 'MISSING'
                END as bank_status,
                COALESCE(bd.updated_at, bd.created_at, e.created_at) as updated_at
            FROM employees e
            LEFT JOIN departments d ON e.DepartmentId = d.id
            LEFT JOIN Employee_BankDetails bd ON (bd.employee_id = e.id OR TRIM(LOWER(bd.Empno)) = TRIM(LOWER(e.EmployeeNumber)))
            LEFT JOIN employee_bank_accounts ba ON ba.employee_id = e.id AND ba.is_primary = 1
            WHERE e.EmploymentStatus = 'Working'
        `;
        const params = [];
        if (search) {
            sql += ` AND (
                e.EmployeeNumber LIKE ? 
                OR e.FullName LIKE ? 
                OR d.name LIKE ? 
                OR bd.Department LIKE ? 
                OR bd.Bank LIKE ? 
                OR ba.bank_name LIKE ? 
                OR bd.IFSCCode LIKE ? 
                OR ba.ifsc_code LIKE ? 
                OR bd.BankAccountNo LIKE ? 
                OR ba.account_number LIKE ?
            )`;
            const like = `%${search}%`;
            params.push(like, like, like, like, like, like, like, like, like, like);
        }
        sql += ` ORDER BY e.id ASC`;
        const [rows] = await c.query(sql, params);

        const availableCount = rows.filter(r => r.bank_status === 'AVAILABLE').length;
        const missingCount = rows.filter(r => r.bank_status === 'MISSING').length;

        res.json({
            success: true,
            count: rows.length,
            stats: {
                total: rows.length,
                available: availableCount,
                missing: missingCount
            },
            data: rows
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    } finally {
        if (c) await c.end();
    }
});

router.get("/employee-bank-details/template", auth, roleAuth(["admin", "hr", "finance"]), async (req, res) => {
    try {
        const sheetData = [
            ['Empno', 'Name', 'Department', 'Payment Mode', 'Bank', 'IFSCCode', 'Bank Account No'],
            ['EMP001', 'John Doe', 'Engineering', 'Bank Transfer', 'State Bank of India', 'SBIN0001234', '123456789012']
        ];
        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.aoa_to_sheet(sheetData);
        ws['!cols'] = [
            { wch: 15 },
            { wch: 24 },
            { wch: 20 },
            { wch: 18 },
            { wch: 24 },
            { wch: 16 },
            { wch: 22 }
        ];
        XLSX.utils.book_append_sheet(wb, ws, "Employee_BankDetails");
        const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
        res.setHeader("Content-Disposition", 'attachment; filename="Employee_BankDetails_Template.xlsx"');
        res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        res.send(buffer);
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

router.post("/employee-bank-details", auth, roleAuth(["admin", "hr", "finance"]), upload.single("file"), async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ success: false, message: "No Excel or CSV file uploaded." });
    }

    let c = null;
    try {
        const rows = parseBankDetailsSheet(req.file.path);
        if (!rows || rows.length === 0) {
            return res.status(400).json({ success: false, message: "Uploaded file is empty or formatted incorrectly." });
        }

        c = await db();
        await ensureEmployeeBankDetailsTable(c);
        await c.beginTransaction();

        let inserted = 0;
        let updated = 0;
        let skipped = 0;
        const errors = [];

        for (let idx = 0; idx < rows.length; idx++) {
            const rawRow = rows[idx];
            const rowNum = idx + 2;
            const norm = {};
            for (const key of Object.keys(rawRow)) {
                norm[normalizeBankHeaderKey(key)] = rawRow[key];
            }

            const empNo = pickBankField(norm, ['empno', 'employeenumber', 'empcode', 'employeecode', 'empid', 'employeeid']);
            if (!empNo) {
                skipped++;
                errors.push(`Row ${rowNum}: Missing Empno`);
                continue;
            }

            try {
                const [empRows] = await c.query(
                    `SELECT e.id, e.FullName, d.name AS dept_name
                     FROM employees e
                     LEFT JOIN departments d ON e.DepartmentId = d.id
                     WHERE TRIM(LOWER(e.EmployeeNumber)) = TRIM(LOWER(?))
                     LIMIT 1`,
                    [empNo]
                );

                const employeeId = empRows.length > 0 ? empRows[0].id : null;
                const name = pickBankField(norm, ['name', 'employeename', 'fullname', 'accountholdername', 'nameontheaccount'])
                    || (empRows[0]?.FullName || null);
                const department = pickBankField(norm, ['department', 'dept', 'departmentname'])
                    || (empRows[0]?.dept_name || null);
                const paymentMode = pickBankField(norm, ['paymentmode', 'modeofpayment', 'mode']);
                const bank = pickBankField(norm, ['bank', 'bankname']);
                const ifscRaw = pickBankField(norm, ['ifsccode', 'ifsc']);
                const ifscCode = ifscRaw ? ifscRaw.toUpperCase() : null;
                const bankAccountNo = pickBankField(norm, ['bankaccountno', 'bankaccountnumber', 'accountno', 'accountnumber', 'accno']);

                if (!bank && !bankAccountNo && !ifscCode && !paymentMode) {
                    skipped++;
                    errors.push(`Row ${rowNum} (${empNo}): No bank or payment details found`);
                    continue;
                }

                const [existing] = await c.query(
                    'SELECT id FROM Employee_BankDetails WHERE TRIM(LOWER(Empno)) = TRIM(LOWER(?)) LIMIT 1',
                    [empNo]
                );

                if (existing.length > 0) {
                    await c.query(
                        `UPDATE Employee_BankDetails
                         SET employee_id = ?, Name = ?, Department = ?, PaymentMode = ?, Bank = ?, IFSCCode = ?, BankAccountNo = ?, updated_at = CURRENT_TIMESTAMP
                         WHERE id = ?`,
                        [employeeId, name, department, paymentMode, bank, ifscCode, bankAccountNo, existing[0].id]
                    );
                    updated++;
                } else {
                    await c.query(
                        `INSERT INTO Employee_BankDetails (employee_id, Empno, Name, Department, PaymentMode, Bank, IFSCCode, BankAccountNo)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                        [employeeId, empNo, name, department, paymentMode, bank, ifscCode, bankAccountNo]
                    );
                    inserted++;
                }

                // Keep employee_bank_accounts synced when employee exists and bank + account number are present
                if (employeeId && bank && bankAccountNo) {
                    await c.query(
                        `INSERT INTO employee_bank_accounts (employee_id, account_holder_name, bank_name, account_number, ifsc_code, is_primary)
                         VALUES (?, ?, ?, ?, ?, 1)
                         ON DUPLICATE KEY UPDATE
                           account_holder_name = VALUES(account_holder_name),
                           bank_name = VALUES(bank_name),
                           ifsc_code = VALUES(ifsc_code),
                           is_primary = 1,
                           updated_at = NOW()`,
                        [employeeId, name || empNo, bank, bankAccountNo, ifscCode]
                    );
                }
            } catch (rowErr) {
                skipped++;
                errors.push(`Row ${rowNum} (${empNo}): ${rowErr.message}`);
            }
        }

        await c.commit();
        res.json({
            success: true,
            message: 'Employee bank details uploaded successfully',
            processed: rows.length,
            inserted,
            updated,
            skipped,
            errors: errors.slice(0, 25)
        });
    } catch (error) {
        if (c) await c.rollback();
        res.status(500).json({ success: false, message: error.message });
    } finally {
        if (req.file?.path && fs.existsSync(req.file.path)) {
            try { fs.unlinkSync(req.file.path); } catch (_) { }
        }
        if (c) await c.end();
    }
});

module.exports = router;
