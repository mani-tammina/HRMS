const { db } = require('../config/database');
const lifecycleService = require('../services/payroll.lifecycle.service');
const notificationService = require('../services/notification.service.enhanced');
const { loadFinancialYearTaxConfig, computeEmployeeMonthlyTds } = require('../services/tdsHelper');

function ok(res, data) {
  return res.json({ success: true, data, error: null });
}

function fail(res, status, error) {
  return res.status(status).json({ success: false, data: null, error });
}

function parseMonthInput(value) {
  if (!value || typeof value !== 'string') return null;
  const parts = value.split('-');
  if (parts.length !== 2) return null;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  if (!year || !month || month < 1 || month > 12) return null;
  return { year, month };
}

function isValidFinancialYear(value) {
  return typeof value === 'string' && /^\d{4}-\d{4}$/.test(value);
}

function parseFormulaOverride(formulaOrValue) {
  if (formulaOrValue === undefined || formulaOrValue === null) return null;
  const text = String(formulaOrValue).trim();
  if (!text) return null;

  if (/^-?\d+(\.\d+)?$/.test(text)) {
    return {
      value: Number(text),
      percentage_of_code: null
    };
  }

  const percentOfCode = text.match(/^(\d+(?:\.\d+)?)\s*%\s*(?:of\s*)?([A-Za-z0-9_]+)$/i);
  if (percentOfCode) {
    return {
      calculation_type: 'PERCENTAGE',
      value: Number(percentOfCode[1]),
      percentage_of_code: String(percentOfCode[2]).toUpperCase()
    };
  }

  const percentOnly = text.match(/^(\d+(?:\.\d+)?)\s*%$/);
  if (percentOnly) {
    return {
      calculation_type: 'PERCENTAGE',
      value: Number(percentOnly[1]),
      percentage_of_code: null
    };
  }

  return null;
}

function normalizeTaxProfilePayload(payload) {
  const normalized = Object.assign({}, payload || {});

  if (normalized.tax_regime != null) {
    const regime = String(normalized.tax_regime).toUpperCase();
    if (!['OLD', 'NEW'].includes(regime)) {
      const err = new Error('tax_regime must be OLD or NEW');
      err.statusCode = 400;
      throw err;
    }
    normalized.tax_regime = regime;
  }

  if (normalized.pan != null) {
    normalized.pan = String(normalized.pan).trim() || null;
  }

  if (normalized.is_tds_exempt != null) {
    if (typeof normalized.is_tds_exempt === 'boolean') {
      normalized.is_tds_exempt = normalized.is_tds_exempt ? 1 : 0;
    } else {
      normalized.is_tds_exempt = Number(normalized.is_tds_exempt) ? 1 : 0;
    }
  }

  if (Object.prototype.hasOwnProperty.call(normalized, 'declared_investments')) {
    const value = normalized.declared_investments;

    if (value === null) {
      normalized.declared_investments = null;
    } else if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        normalized.declared_investments = null;
      } else {
        try {
          const parsed = JSON.parse(trimmed);
          normalized.declared_investments = JSON.stringify(parsed);
        } catch (_) {
          const err = new Error('declared_investments must be valid JSON');
          err.statusCode = 400;
          throw err;
        }
      }
    } else if (typeof value === 'object') {
      normalized.declared_investments = JSON.stringify(value);
    } else {
      const err = new Error('declared_investments must be object, JSON string, or null');
      err.statusCode = 400;
      throw err;
    }
  }

  return normalized;
}

async function getAttendanceSummaryMap(c, year, month, employees) {
  const sd = `${year}-${String(month).padStart(2, '0')}-01`;
  const lastDay = new Date(year, month, 0).getDate();
  const ed = `${year}-${String(month).padStart(2, '0')}-${lastDay}`;

  if (!employees || employees.length === 0) return {};

  let snapshotsByEmpId = {};
  try {
    const [snaps] = await c.query(`
      SELECT pas.* 
      FROM payroll_attendance_snapshots pas
      JOIN payroll_cycles cy ON cy.id = pas.cycle_id
      WHERE cy.year = ? AND cy.month = ?
    `, [year, month]);
    if (snaps && snaps.length > 0) {
      snaps.forEach(s => {
        snapshotsByEmpId[s.employee_id] = s;
      });
    }
  } catch (err) {
    console.warn("Could not load payroll_attendance_snapshots:", err.message);
  }

  const attendanceRoutes = require('../routes/attendance-enhanced.routes');
  const result = {};

  for (const emp of employees) {
    if (snapshotsByEmpId[emp.id]) {
      const snap = snapshotsByEmpId[emp.id];
      const lopDays = Number(snap.lop_days || 0);
      const paidDays = Number(snap.paid_days !== undefined && snap.paid_days !== null ? snap.paid_days : Math.max(0, lastDay - lopDays));
      const presentDays = Number(snap.total_present || 0);
      const totalDays = Number(snap.working_days || lastDay);

      result[emp.id] = {
        calendar_days: lastDay,
        lop_days: lopDays,
        paid_days: paidDays,
        present_days: presentDays,
        total_days: totalDays
      };
      continue;
    }

    try {
      const rep = await attendanceRoutes.getUnifiedAttendanceListAndSummary(c, emp.id, sd, ed, month, year);
      const summ = rep?.summary || {};
      const lopDays = Number(summ.lop_days || 0);
      const presentDays = Number(summ.present_days || 0);
      const totalDays = Number(summ.total_days || lastDay);

      result[emp.id] = {
        calendar_days: lastDay,
        lop_days: lopDays,
        paid_days: Math.max(0, lastDay - lopDays),
        present_days: presentDays,
        total_days: totalDays
      };
    } catch (e) {
      result[emp.id] = {
        calendar_days: lastDay,
        lop_days: 0,
        paid_days: lastDay,
        present_days: 0,
        total_days: lastDay
      };
    }
  }

  return result;
}

function normalizeTaxProfileRead(row) {
  if (!row) return null;
  const normalized = Object.assign({}, row);
  if (typeof normalized.declared_investments === 'string') {
    const raw = normalized.declared_investments.trim();
    if (!raw) {
      normalized.declared_investments = null;
    } else {
      try {
        normalized.declared_investments = JSON.parse(raw);
      } catch (_) {
        normalized.declared_investments = null;
      }
    }
  }
  return normalized;
}

async function buildRunValidation(year, month) {
  const c = await db();
  try {
    const sd = `${year}-${String(month).padStart(2, '0')}-01`;
    const ed = `${year}-${String(month).padStart(2, '0')}-${new Date(year, month, 0).getDate()}`;

    const [existingRun] = await c.query(
      `SELECT r.id FROM payroll_runs r 
       JOIN payroll_cycles cy ON cy.id = r.cycle_id 
       WHERE cy.year = ? AND cy.month = ? AND r.status != 'FAILED'
       ORDER BY r.id DESC LIMIT 1`,
      [year, month]
    );
    const runId = existingRun.length > 0 ? existingRun[0].id : null;

    const [employees] = await c.query(
      `SELECT e.id, e.EmployeeNumber, e.FullName, ap.name as attendance_policy_name
       FROM employees e
       LEFT JOIN (
         SELECT DISTINCT employee_id 
         FROM attendance 
         WHERE attendance_date BETWEEN ? AND ?
         UNION
         SELECT DISTINCT employee_id 
         FROM biometric_daily_attendance 
         WHERE attendance_date BETWEEN ? AND ?
       ) a ON e.id = a.employee_id
       LEFT JOIN attendance_policies ap ON e.attendance_policy_id = ap.id
       INNER JOIN (
         SELECT DISTINCT employee_id
         FROM employee_salary_contracts
         WHERE status = 'Active'
           AND effective_from <= LAST_DAY(?)
           AND (effective_to IS NULL OR effective_to >= DATE_FORMAT(?, '%Y-%m-01'))
       ) esc ON e.id = esc.employee_id
       WHERE e.EmploymentStatus = 'Working'
         AND (a.employee_id IS NOT NULL OR ap.name = 'No Attendance')`,
      [sd, ed, sd, ed, sd, sd]
    );

    const [withStructure] = await c.query(
      `SELECT DISTINCT employee_id
       FROM employee_salary_contracts
       WHERE status = 'Active'
         AND effective_from <= LAST_DAY(?)
         AND (effective_to IS NULL OR effective_to >= DATE_FORMAT(?, '%Y-%m-01'))`,
      [`${year}-${String(month).padStart(2, '0')}-01`, `${year}-${String(month).padStart(2, '0')}-01`]
    );

    const [attendance] = await c.query(
      `SELECT DISTINCT employee_id
       FROM attendance
       WHERE attendance_date BETWEEN ? AND ?
       UNION
       SELECT DISTINCT employee_id
       FROM biometric_daily_attendance
       WHERE attendance_date BETWEEN ? AND ?`,
      [sd, ed, sd, ed]
    );

    const allEmployees = employees.map(e => ({
      id: Number(e.id),
      name: e.FullName,
      number: e.EmployeeNumber,
      attendancePolicy: e.attendance_policy_name
    }));
    const structureEmployees = new Set(withStructure.map((r) => Number(r.employee_id)));
    const attendanceEmployees = new Set(attendance.map((r) => Number(r.employee_id)));

    const missingAttendance = [];

    for (const emp of allEmployees) {
      if (emp.attendancePolicy === 'No Attendance') {
        continue;
      }
      if (!attendanceEmployees.has(emp.id)) {
        missingAttendance.push({ employeeId: emp.id, employeeName: emp.name });
      }
    }

    return {
      month: `${year}-${String(month).padStart(2, '0')}`,
      runId: runId,
      totalEmployees: allEmployees.length,
      withSalaryStructure: structureEmployees.size,
      withAttendance: attendanceEmployees.size,
      // No longer reporting missing salary structure errors per user request
      missingSalaryStructureCount: 0,
      missingAttendanceCount: missingAttendance.length,
      missingSalaryStructure: [],
      missingAttendance: missingAttendance.slice(0, 50),
      // Valid if we have any employees to process
      valid: allEmployees.length > 0
    };
  } finally {
    c.end();
  }
}

async function calculateDryRunFinancials(c, year, month) {
  const sd = `${year}-${String(month).padStart(2, '0')}-01`;
  const ed = `${year}-${String(month).padStart(2, '0')}-${new Date(year, month, 0).getDate()}`;

  const [allEmployees] = await c.query(`
    SELECT e.id, e.EmployeeNumber, e.FullName, d.name as Designation, dept.name as Department,
           esc.template_id, t.template_name, esc.annual_ctc,
           e.PANNumber, e.EmploymentStatus, e.DateJoined, e.Gender, e.DateOfBirth,
           loc.name as Location,
           wop.sunday_off, wop.monday_off, wop.tuesday_off, wop.wednesday_off, 
           wop.thursday_off, wop.friday_off, wop.saturday_off
    FROM employees e
    LEFT JOIN (
      SELECT DISTINCT employee_id 
      FROM attendance 
      WHERE attendance_date BETWEEN ? AND ?
      UNION
      SELECT DISTINCT employee_id 
      FROM biometric_daily_attendance 
      WHERE attendance_date BETWEEN ? AND ?
    ) att ON e.id = att.employee_id
    LEFT JOIN attendance_policies ap ON e.attendance_policy_id = ap.id
    INNER JOIN employee_salary_contracts esc ON esc.employee_id = e.id AND esc.status = 'Active'
      AND esc.effective_from <= LAST_DAY(?)
      AND (esc.effective_to IS NULL OR esc.effective_to >= DATE_FORMAT(?, '%Y-%m-01'))
    LEFT JOIN designations d ON d.id = e.DesignationId
    LEFT JOIN departments dept ON dept.id = e.DepartmentId
    LEFT JOIN locations loc ON loc.id = e.LocationId
    LEFT JOIN salary_structure_templates t ON t.template_id = esc.template_id
    LEFT JOIN weekly_off_policies wop ON e.weekly_off_policy_id = wop.id
    WHERE e.EmploymentStatus = 'Working'
      AND (att.employee_id IS NOT NULL OR ap.name = 'No Attendance')
  `, [sd, ed, sd, ed, sd, sd]);

  if (!allEmployees.length) {
    return {
      deposit: 0,
      deductions: 0,
      contributions: 0,
      totalCost: 0,
      gross: 0,
      payingCount: 0,
      pf: { employeesPaying: 0, employeeShare: 0, employerShare: 0, totalPf: 0, employees: [] },
      esi: { employeesPaying: 0, employeeShare: 0, employerShare: 0, totalEsi: 0, employees: [] },
      professionalTax: { employeesPaying: 0, totalTax: 0, employees: [] },
      allCalculated: []
    };
  }

  const attSummaryMap = await getAttendanceSummaryMap(c, year, month, allEmployees);

  const targetMonthStr = `${year}-${String(month).padStart(2, '0')}`;
  let adjustmentsByEmpId = {};
  try {
    const [adjustments] = await c.query(`
      SELECT employee_id, adjustment_type, amount, reason
      FROM payroll_adjustments
      WHERE payroll_month = ?
    `, [targetMonthStr]);
    if (adjustments && adjustments.length > 0) {
      adjustments.forEach(adj => {
        if (!adjustmentsByEmpId[adj.employee_id]) adjustmentsByEmpId[adj.employee_id] = [];
        adjustmentsByEmpId[adj.employee_id].push(adj);
      });
    }
  } catch (adjErr) {
    console.warn("Could not load payroll_adjustments in calculateDryRunFinancials:", adjErr.message);
  }

  // Load active salaries on hold for this payroll month
  let holdsByEmpId = {};
  try {
    const [holdRows] = await c.query(`
      SELECT * FROM payroll_salary_holds
      WHERE payroll_month = ? AND hold_status = 'ON_HOLD'
    `, [targetMonthStr]);
    if (holdRows && holdRows.length > 0) {
      holdRows.forEach(h => {
        holdsByEmpId[h.employee_id] = h;
      });
    }
  } catch (holdErr) {
    console.warn("Could not load payroll_salary_holds in calculateDryRunFinancials:", holdErr.message);
  }

  // Load Financial Year statutory overrides (PT, ESI, TDS, LWF)
  const fyStartYear = month >= 4 ? year : year - 1;
  const financialYearStr = `${fyStartYear}-${String((fyStartYear + 1) % 100).padStart(2, '0')}`;
  let statutoryOverridesByEmpId = {};
  try {
    const [overrideRows] = await c.query(`
      SELECT * FROM payroll_statutory_overrides
      WHERE financial_year = ? AND is_active = 1
    `, [financialYearStr]);
    if (overrideRows && overrideRows.length > 0) {
      overrideRows.forEach(ov => {
        if (!statutoryOverridesByEmpId[ov.employee_id]) {
          statutoryOverridesByEmpId[ov.employee_id] = {};
        }
        statutoryOverridesByEmpId[ov.employee_id][String(ov.override_type).toLowerCase()] = ov;
      });
    }
  } catch (ovErr) {
    // Table may not exist yet before first override is saved
  }

  const fyTaxConfig = await loadFinancialYearTaxConfig(c, financialYearStr);

  const templateIds = [...new Set(allEmployees.map(e => e.template_id).filter(Boolean))];
  let compMap = {};
  if (templateIds.length > 0) {
    const [compositions] = await c.query(`
      SELECT sc.*, 
             COALESCE(mc.code, lc.code) AS component_code,
             COALESCE(mc.name, lc.name) AS component_name,
             COALESCE(mc.component_type, lc.component_type) AS component_type,
             COALESCE(mc.calculation_type, lc.calculation_type) AS calculation_type,
             COALESCE(mc.value, lc.value) AS default_value,
             COALESCE(mc.percentage_of_code, lc.percentage_of_code) AS percentage_of_code,
             COALESCE(mc.sequence, lc.sequence) AS sequence
      FROM structure_composition sc
      LEFT JOIN salary_master_components mc ON mc.component_id = sc.master_component_id
      LEFT JOIN salary_components lc ON lc.id = sc.component_id
      WHERE sc.template_id IN (?)
    `, [templateIds]);

    compMap = compositions.reduce((acc, comp) => {
      if (!acc[comp.template_id]) acc[comp.template_id] = [];
      acc[comp.template_id].push(comp);
      return acc;
    }, {});
  }

  let aggGross = 0;
  let aggNet = 0;
  let aggDeductions = 0;
  let aggContributions = 0;
  let aggHeldAmount = 0;
  let aggPayout = 0;
  let aggPfEmployees = 0;
  let aggPfEmployeeShare = 0;
  let aggPfEmployerShare = 0;
  const pfBreakdown = [];
  let aggEsiEmployees = 0;
  let aggEsiEmployeeShare = 0;
  let aggEsiEmployerShare = 0;
  const esiBreakdown = [];
  let aggPtEmployees = 0;
  let aggPtAmount = 0;
  const ptBreakdown = [];

  const allCalculated = allEmployees.map(emp => {
    const annualCTC = Number(emp.annual_ctc || 0);
    const monthlyGross = Math.round(annualCTC / 12);
    const comps = compMap[emp.template_id] || [];

    const attSummary = attSummaryMap[emp.id] || { calendar_days: 30, lop_days: 0, paid_days: 30 };
    const lopDays = attSummary.lop_days;
    const calendarDays = attSummary.calendar_days;
    const paidDays = attSummary.paid_days;
    const proRataFactor = calendarDays > 0 ? (paidDays / calendarDays) : 1;

    const basicComp = comps.find(c => c.component_code === 'BASIC' || c.component_name === 'Basic Salary');
    let fullMonthlyBasic = 0;
    if (basicComp) {
      const override = parseFormulaOverride(basicComp.formula_or_value);
      let inputVal = Number(basicComp.default_value || 0);
      let calculation_type = basicComp.calculation_type;
      if (override) {
        if (override.calculation_type) calculation_type = override.calculation_type;
        inputVal = override.value;
      }
      if (calculation_type === 'PERCENTAGE') {
        fullMonthlyBasic = (monthlyGross * inputVal) / 100.0;
      } else {
        fullMonthlyBasic = inputVal / 12.0;
      }
    }

    const computed = {};
    let totalEarnings = 0;
    let totalDeductions = 0;
    let specialIdx = -1;

    const sortedComps = [...comps].sort((a, b) => (a.sequence || 0) - (b.sequence || 0));

    const calculatedComponents = sortedComps.map((r, idx) => {
      if (r.component_code === 'SPECIAL' || r.component_name === 'Special Allowance') {
        specialIdx = idx;
        return { ...r, calculated_amount: 0 };
      }

      const override = parseFormulaOverride(r.formula_or_value);
      let calculation_type = r.calculation_type;
      let inputVal = Number(r.default_value || 0);
      let percentage_of_code = r.percentage_of_code;

      if (override) {
        if (override.calculation_type) calculation_type = override.calculation_type;
        inputVal = override.value;
        if (override.percentage_of_code) percentage_of_code = override.percentage_of_code;
      }

      const isPT = r.component_code === 'PROF_TAX' || r.component_code === 'PT' || /prof.*tax/i.test(r.component_name || '');
      const compCodeUpper = String(r.component_code || '').toUpperCase();
      const compNameUpper = String(r.component_name || '').toUpperCase();
      const isErComp = /employer|employeer/i.test(r.component_name || '') || /_ER$/i.test(compCodeUpper);
      const isEsiComp = compCodeUpper.includes('ESI') || compNameUpper.includes('ESI');
      const isTdsComp = compCodeUpper === 'TDS' || compCodeUpper === 'INCOME_TAX' || /tds|income.?tax/i.test(compNameUpper);
      const isLwfComp = compCodeUpper.includes('LWF') || compNameUpper.includes('LWF');
      const empOverrides = statutoryOverridesByEmpId[emp.id] || {};

      let amt = 0;
      if (isPT && empOverrides.pt) {
        amt = Number(empOverrides.pt.override_amount || 0);
      } else if (isEsiComp && empOverrides.esi) {
        amt = isErComp
          ? Number(empOverrides.esi.employer_override_amount || 0)
          : Number(empOverrides.esi.employee_override_amount || 0);
      } else if (isTdsComp && empOverrides.tds) {
        amt = Number(empOverrides.tds.override_amount || 0);
      } else if (isLwfComp && empOverrides.lwf) {
        amt = isErComp
          ? Number(empOverrides.lwf.employer_override_amount || 0)
          : Number(empOverrides.lwf.employee_override_amount || 0);
      } else if (isEsiComp && calculation_type === 'PERCENTAGE') {
        const pfErForEsi = fullMonthlyBasic > 0
          ? Math.round(fullMonthlyBasic * 0.12)
          : (proRataFactor > 0
            ? Math.round((Number(computed['PF_ER'] ?? computed['PF_EMPLOYER'] ?? computed['PF_EMP'] ?? computed['PF_DEDUCT'] ?? 0) || 0) / proRataFactor)
            : 0);
        if (monthlyGross <= 21000) {
          if (isErComp) {
            amt = Math.ceil(Math.max(0, monthlyGross - pfErForEsi) * 3.25 / 103.25);
          } else {
            const esiErAmt = computed['ESI_ER'] !== undefined
              ? Number(computed['ESI_ER'])
              : Math.ceil(Math.max(0, monthlyGross - pfErForEsi) * 3.25 / 103.25);
            amt = Math.ceil(Math.max(0, monthlyGross - pfErForEsi - esiErAmt) * 0.0075);
          }
        }
      } else if (calculation_type === 'PERCENTAGE') {
        if (percentage_of_code && computed[percentage_of_code] !== undefined) {
          // If percentage of another component (e.g. PF = 12% of BASIC):
          // computed[percentage_of_code] is ALREADY pro-rated by LOP.
          amt = (computed[percentage_of_code] * inputVal) / 100.0;
        } else {
          // If percentage of Gross (e.g. ESI = 0.75% / 3.25% of Gross):
          // Calculated on the pro-rated gross as per LOP days
          amt = (monthlyGross * proRataFactor * inputVal) / 100.0;
        }
      } else {
        if (isPT) {
          // Professional Tax will remain same, no minus for LOP's
          amt = inputVal > 1000 ? (inputVal / 12.0) : inputVal;
        } else {
          // Fixed component pro-rated by attendance / LOP
          amt = (inputVal / 12.0) * proRataFactor;
        }
      }

      const rounded = Math.round(amt);
      computed[r.component_code] = rounded;

      if (r.component_type === 'EARNING') {
        totalEarnings += rounded;
      } else {
        totalDeductions += rounded;
      }

      return { ...r, calculated_amount: rounded };
    });

    if (specialIdx !== -1) {
      const targetGross = Math.round(monthlyGross * proRataFactor);
      const specialAmt = Math.max(0, targetGross - totalEarnings);
      calculatedComponents[specialIdx].calculated_amount = specialAmt;
      computed['SPECIAL'] = specialAmt;
      totalEarnings += specialAmt;
    }

    // TDS Override: do not add to Special Allowance; only apply the overridden TDS amount
    // to deductions so Net Salary increases without changing Special Allowance or Gross.
    const tdsOverride = statutoryOverridesByEmpId[emp.id]?.tds;
    if (tdsOverride) {
      const overrideTds = Number(tdsOverride.override_amount || 0);
      if (overrideTds > 0) {
        const hasTdsComp = calculatedComponents.some(c => {
          const cCode = String(c.component_code || '').toUpperCase();
          const cName = String(c.component_name || '').toUpperCase();
          return cCode === 'TDS' || cCode === 'INCOME_TAX' || /TDS|INCOME.?TAX/i.test(cName);
        });
        if (!hasTdsComp) {
          calculatedComponents.push({
            component_code: 'INCOME_TAX',
            component_name: 'Income Tax',
            component_type: 'DEDUCTION',
            calculated_amount: overrideTds
          });
          totalDeductions += overrideTds;
        }
      }
    } else {
      // No TDS Override: automatically deduct Regular TDS for TDS-eligible employees
      const { monthlyTds: regularTds } = computeEmployeeMonthlyTds(
        annualCTC,
        fyTaxConfig.profilesByEmpId[emp.id],
        fyTaxConfig
      );
      if (regularTds > 0) {
        const existingTdsComp = calculatedComponents.find(c => {
          const cCode = String(c.component_code || '').toUpperCase();
          const cName = String(c.component_name || '').toUpperCase();
          return cCode === 'TDS' || cCode === 'INCOME_TAX' || /TDS|INCOME.?TAX/i.test(cName);
        });
        if (!existingTdsComp) {
          calculatedComponents.push({
            component_code: 'INCOME_TAX',
            component_name: 'Income Tax',
            component_type: 'DEDUCTION',
            calculated_amount: regularTds
          });
          totalDeductions += regularTds;
        } else if (Number(existingTdsComp.calculated_amount || 0) === 0) {
          existingTdsComp.calculated_amount = regularTds;
          totalDeductions += regularTds;
        }
      }
    }

    // Incorporate payroll adjustments (Bonuses, Arrears, Overtime, Deductions, Reimbursements)
    const empAdjs = adjustmentsByEmpId[emp.id] || [];
    let bonusAmt = 0;
    let arrearAmt = 0;
    let otAmt = 0;
    let deductionAmt = 0;
    let advanceAmt = 0;
    let reimbursementAmt = 0;

    empAdjs.forEach(adj => {
      const amt = Number(adj.amount || 0);
      const type = (adj.adjustment_type || '').toUpperCase();
      if (type === 'BONUS') {
        bonusAmt += amt;
      } else if (type === 'ARREAR') {
        arrearAmt += amt;
      } else if (type === 'CORRECTION' || type === 'OVERTIME') {
        otAmt += amt;
      } else if (type === 'DEDUCTION' || type === 'PENALTY') {
        deductionAmt += amt;
      } else if (type === 'ADVANCE') {
        advanceAmt += amt;
      } else if (type === 'REIMBURSEMENT' || type === 'EXPENSE') {
        reimbursementAmt += amt;
      }
    });

    if (bonusAmt > 0) {
      calculatedComponents.push({
        component_code: 'BONUS',
        component_name: 'Bonus / Incentive',
        component_type: 'EARNING',
        calculated_amount: bonusAmt
      });
      totalEarnings += bonusAmt;
    }

    if (arrearAmt > 0) {
      calculatedComponents.push({
        component_code: 'ARREAR',
        component_name: 'Salary Arrears',
        component_type: 'EARNING',
        calculated_amount: arrearAmt
      });
      totalEarnings += arrearAmt;
    }

    if (otAmt > 0) {
      calculatedComponents.push({
        component_code: 'OVERTIME',
        component_name: 'Overtime Payment',
        component_type: 'EARNING',
        calculated_amount: otAmt
      });
      totalEarnings += otAmt;
    }

    if (deductionAmt > 0) {
      calculatedComponents.push({
        component_code: 'DEDUCTION',
        component_name: 'Ad-hoc Deductions',
        component_type: 'DEDUCTION',
        calculated_amount: deductionAmt
      });
      totalDeductions += deductionAmt;
    }

    if (advanceAmt > 0) {
      calculatedComponents.push({
        component_code: 'ADVANCE',
        component_name: 'Advance Recovery',
        component_type: 'DEDUCTION',
        calculated_amount: advanceAmt
      });
      totalDeductions += advanceAmt;
    }

    let erBundle = 0;
    let employeePf = 0;
    let hasExplicitPfEr = false;
    let employeeEsi = 0;
    let employerPf = 0;
    let employerEsi = 0;
    let employeePt = 0;
    let employeeTds = 0;
    let empTaxesAndOther = 0;

    calculatedComponents.forEach(c => {
      const isEr = /employer|employeer/i.test(c.component_name) || /_ER$/i.test(c.component_code);
      const code = (c.component_code || '').toUpperCase();
      const name = (c.component_name || '').toUpperCase();

      if (isEr) {
        erBundle += c.calculated_amount;
        if (code.includes('ESI') || name.includes('ESI')) {
          employerEsi += c.calculated_amount;
        } else if (code.includes('PF') || name.includes('PROVIDENT') || name.includes('PF')) {
          employerPf += c.calculated_amount;
          hasExplicitPfEr = true;
        }
      } else if (c.component_type === 'DEDUCTION') {
        if (code.includes('PF') || name.includes('PF') || name.includes('PROVIDENT')) {
          employeePf += c.calculated_amount;
        } else if (code.includes('ESI') || name.includes('ESI')) {
          employeeEsi += c.calculated_amount;
        } else {
          empTaxesAndOther += c.calculated_amount;
          if (code.includes('PROF') || code === 'PT' || name.includes('PROFESSIONAL')) {
            employeePt += c.calculated_amount;
          } else if (code === 'TDS' || code === 'INCOME_TAX' || /TDS|INCOME.?TAX/i.test(name)) {
            employeeTds += c.calculated_amount;
          }
        }
      }
    });

    if (employerPf === 0 && employeePf > 0) {
      employerPf = employeePf;
    }
    if (employerEsi === 0 && employeeEsi > 0 && !statutoryOverridesByEmpId[emp.id]?.esi) {
      employerEsi = Math.round(employeeEsi * (3.25 / 0.75));
    }

    if (specialIdx !== -1) {
      calculatedComponents[specialIdx].calculated_amount -= erBundle;
    }

    const finalComponents = calculatedComponents.filter(c => {
      const isEr = /employer|employeer/i.test(c.component_name) || /_ER$/i.test(c.component_code);
      const isESI_ER = /ESI_ER/i.test(c.component_code || '');
      return !isEr || isESI_ER;
    });

    const finalGross = totalEarnings - erBundle;
    const finalDeductions = totalDeductions - erBundle;
    const net = finalGross - finalDeductions + reimbursementAmt;
    // User requested breakdown:
    // Total Deductions = PF Employer + Professional Tax (PT) + ESI Employer + TDS
    // Total Contributions = PF Employee + ESI Employee
    const empDeductions = employerPf + employeePt + employerEsi + employeeTds;
    const empContributions = employeePf + employeeEsi;

    if (employeePf > 0 || employerPf > 0) {
      aggPfEmployees++;
      aggPfEmployeeShare += employeePf;
      aggPfEmployerShare += employerPf;
      pfBreakdown.push({
        employeeId: emp.id,
        employeeNumber: emp.EmployeeNumber,
        fullName: emp.FullName,
        designation: emp.Designation,
        employeeShare: employeePf,
        employerShare: employerPf,
        totalPf: employeePf + employerPf
      });
    }

    if (employeeEsi > 0 || employerEsi > 0) {
      aggEsiEmployees++;
      aggEsiEmployeeShare += employeeEsi;
      aggEsiEmployerShare += employerEsi;
      esiBreakdown.push({
        employeeId: emp.id,
        employeeNumber: emp.EmployeeNumber,
        fullName: emp.FullName,
        designation: emp.Designation,
        employeeShare: employeeEsi,
        employerShare: employerEsi,
        totalEsi: employeeEsi + employerEsi
      });
    }

    if (employeePt > 0) {
      aggPtEmployees++;
      aggPtAmount += employeePt;
      ptBreakdown.push({
        employeeId: emp.id,
        employeeNumber: emp.EmployeeNumber,
        fullName: emp.FullName,
        designation: emp.Designation,
        amount: employeePt
      });
    }

    // Salary on Hold integration: check if employee has active hold for this month
    const empHold = holdsByEmpId[emp.id] || null;
    let heldAmount = 0;
    let payoutAmount = net;
    let holdStatus = 'NONE';
    if (empHold) {
      const hType = (empHold.hold_type || 'FULL').toUpperCase();
      if (hType === 'CUSTOM') {
        const customAmt = Number(empHold.held_net_amount || empHold.held_gross_amount || 0);
        heldAmount = Math.min(net, customAmt);
        payoutAmount = Math.max(0, net - heldAmount);
        holdStatus = 'CUSTOM';
      } else {
        // FULL HOLD: withhold full net pay
        heldAmount = net;
        payoutAmount = 0;
        holdStatus = 'FULL';
      }
    }

    aggGross += finalGross;
    aggNet += net;
    aggDeductions += empDeductions;
    aggContributions += empContributions;
    aggHeldAmount += heldAmount;
    aggPayout += payoutAmount;

    return {
      employee_id: emp.id,
      employee_number: emp.EmployeeNumber,
      full_name: emp.FullName,
      designation: emp.Designation,
      department: emp.Department,
      template_name: emp.template_name,
      annual_ctc: annualCTC,
      monthly_gross: monthlyGross,
      pan_number: emp.PANNumber || '',
      employment_status: emp.EmploymentStatus || 'Working',
      date_of_joining: emp.DateJoined || '',
      gender: emp.Gender || '',
      date_of_birth: emp.DateOfBirth || '',
      location: emp.Location || '',
      total_earnings: finalGross,
      total_deductions: finalDeductions,
      total_net: net,
      held_amount: heldAmount,
      total_net_payout: payoutAmount,
      hold_status: holdStatus,
      is_on_hold: holdStatus !== 'NONE',
      hold_reason: empHold ? (empHold.hold_reason || empHold.remarks || '') : '',
      bonus: bonusAmt,
      arrears: arrearAmt,
      overtime: otAmt,
      ad_hoc_deduction: deductionAmt,
      cash_advance: advanceAmt,
      total_reimbursements: reimbursementAmt + bonusAmt,
      base_reimbursements: reimbursementAmt,
      lop_days: lopDays,
      calendar_days: calendarDays,
      paid_days: paidDays,
      present_days: attSummary.present_days !== undefined ? attSummary.present_days : 0,
      total_days: attSummary.total_days !== undefined ? attSummary.total_days : calendarDays,
      pf_employer: employerPf,
      esi_employer: employerEsi,
      pf_employee: employeePf,
      esi_employee: employeeEsi,
      professional_tax: employeePt,
      tds: employeeTds,
      total_contributions: employeePf + employeeEsi,
      components: finalComponents.map(c => ({
        code: c.component_code,
        name: c.component_name,
        type: c.component_type,
        amount: c.calculated_amount
      }))
    };
  });

  const deposit = Math.round(aggPayout * 100) / 100;
  const totalNet = Math.round(aggNet * 100) / 100;
  const totalHeld = Math.round(aggHeldAmount * 100) / 100;
  const deductions = Math.round(aggDeductions * 100) / 100;
  const contributions = Math.round(aggContributions * 100) / 100;
  const deductionsContributions = Math.round((deductions + contributions) * 100) / 100;
  const totalCost = Math.round((totalNet + deductions + contributions) * 100) / 100;

  return {
    deposit,
    totalNet,
    totalHeld,
    heldCount: Object.keys(holdsByEmpId).length,
    totalPayout: deposit,
    deductions,
    contributions,
    deductionsContributions,
    totalCost,
    gross: Math.round(aggGross * 100) / 100,
    payingCount: allEmployees.length,
    pf: {
      employeesPaying: aggPfEmployees,
      employeeShare: Math.round(aggPfEmployeeShare * 100) / 100,
      employerShare: Math.round(aggPfEmployerShare * 100) / 100,
      totalPf: Math.round((aggPfEmployeeShare + aggPfEmployerShare) * 100) / 100,
      employees: pfBreakdown
    },
    esi: {
      employeesPaying: aggEsiEmployees,
      employeeShare: Math.round(aggEsiEmployeeShare * 100) / 100,
      employerShare: Math.round(aggEsiEmployerShare * 100) / 100,
      totalEsi: Math.round((aggEsiEmployeeShare + aggEsiEmployerShare) * 100) / 100,
      employees: esiBreakdown
    },
    professionalTax: {
      employeesPaying: aggPtEmployees,
      totalTax: Math.round(aggPtAmount * 100) / 100,
      employees: ptBreakdown
    },
    allCalculated
  };
}

async function previewRun(req, res) {
  try {
    const year = Number(req.body.year);
    const month = Number(req.body.month);
    if (!year || !month) return fail(res, 400, 'year and month required');

    const validation = await buildRunValidation(year, month);

    const c = await db();
    const page = Number(req.body.page) || 1;
    const limit = Number(req.body.limit) || 20;
    const offset = (page - 1) * limit;

    const dryRun = await calculateDryRunFinancials(c, year, month);
    c.end();

    const isAll = req.body.all === true || req.body.exportAll === true || limit >= 9999;
    const detailedList = isAll ? dryRun.allCalculated : dryRun.allCalculated.slice(offset, offset + limit);

    return ok(res, {
      mode: 'DRY_RUN',
      validation,
      estimate: {
        employeeCount: dryRun.payingCount,
        totalGross: dryRun.gross,
        totalDeductions: dryRun.deductions,
        totalContributions: dryRun.contributions,
        totalDeductionsContributions: dryRun.deductionsContributions !== undefined ? dryRun.deductionsContributions : Math.round((dryRun.deductions + dryRun.contributions) * 100) / 100,
        totalPayrollCost: dryRun.totalCost,
        pf: dryRun.pf,
        esi: dryRun.esi,
        professionalTax: dryRun.professionalTax,
        totalNet: dryRun.totalNet,
        totalHeld: dryRun.totalHeld,
        heldCount: dryRun.heldCount,
        totalPayout: dryRun.deposit
      },
      detailedPreview: detailedList,
      pagination: {
        total: dryRun.payingCount,
        pages: isAll ? 1 : (Math.ceil(dryRun.payingCount / limit) || 1),
        currentPage: page,
        limit: isAll ? dryRun.payingCount : limit
      }
    });
  } catch (err) {
    return fail(res, 500, err.message);
  }
}

async function validateRun(req, res) {
  try {
    const monthInput = req.query.month || req.body.month;
    const parsed = parseMonthInput(monthInput);
    if (!parsed) return fail(res, 400, 'month required in YYYY-MM format');

    const validation = await buildRunValidation(parsed.year, parsed.month);
    return ok(res, validation);
  } catch (err) {
    return fail(res, 500, err.message);
  }
}

async function calculateRunFinancials(c, run) {
  if (!run || !run.id) {
    return {
      deposit: 0,
      deductions: 0,
      contributions: 0,
      totalCost: 0,
      payingCount: 0,
      pf: { employeesPaying: 0, employeeShare: 0, employerShare: 0, totalPf: 0, employees: [] },
      esi: { employeesPaying: 0, employeeShare: 0, employerShare: 0, totalEsi: 0, employees: [] },
      professionalTax: { employeesPaying: 0, totalTax: 0, employees: [] }
    };
  }

  // Check dry-run calculation first for 100% exact alignment with Preview — Dry Run stage
  let runYear = run.year;
  let runMonth = run.month;
  if (!runYear || !runMonth) {
    try {
      const [cy] = await c.query('SELECT year, month FROM payroll_cycles WHERE id = ?', [run.cycle_id]);
      if (cy && cy[0]) {
        runYear = cy[0].year;
        runMonth = cy[0].month;
      }
    } catch (e) { }
  }

  if (runYear && runMonth) {
    try {
      const dryRun = await calculateDryRunFinancials(c, runYear, runMonth);
      if (dryRun && dryRun.payingCount > 0) {
        return dryRun;
      }
    } catch (e) { }
  }

  // 1. Fetch salaries summary
  const [salRows] = await c.query(
    `SELECT 
       COUNT(*) as count,
       COALESCE(SUM(gross_earnings), 0) as totalGross,
       COALESCE(SUM(total_deductions), 0) as totalDeductions,
       COALESCE(SUM(net_pay), 0) as totalNet
     FROM payroll_employee_salaries
     WHERE run_id = ?`,
    [run.id]
  );
  const salStats = salRows[0] || { count: 0, totalGross: 0, totalDeductions: 0, totalNet: 0 };
  const salCount = Number(salStats.count) || Number(run.total_employees) || 0;
  let totalGross = Number(salStats.totalGross) || Number(run.total_gross) || 0;
  let totalDeductions = Number(salStats.totalDeductions) || Number(run.total_deductions) || 0;
  let totalNet = Number(salStats.totalNet) || Number(run.total_net) || 0;

  // 2. Fetch detailed tax deductions (PF, ESI, PT, TDS)
  const [taxRows] = await c.query(
    `SELECT 
       COALESCE(SUM(t.amount), 0) as sumTax,
       COALESCE(SUM(CASE WHEN t.deduction_code IN ('PF_EMP', 'PF_DEDUCT') OR t.deduction_name LIKE '%PF%' OR t.deduction_name LIKE '%Provident%' THEN t.amount ELSE 0 END), 0) as sumPfEmp,
       COALESCE(SUM(CASE WHEN t.deduction_code IN ('ESI_EE') OR t.deduction_name LIKE '%ESI%' THEN t.amount ELSE 0 END), 0) as sumEsiEmp,
       COALESCE(SUM(CASE WHEN t.deduction_code NOT IN ('PF_EMP', 'PF_DEDUCT', 'ESI_EE') AND t.deduction_name NOT LIKE '%PF%' AND t.deduction_name NOT LIKE '%Provident%' AND t.deduction_name NOT LIKE '%ESI%' THEN t.amount ELSE 0 END), 0) as sumOtherDeductions
     FROM payroll_tax_deductions t
     JOIN payroll_employee_salaries s ON s.id = t.employee_salary_id
     WHERE s.run_id = ?`,
    [run.id]
  );
  const sumTax = Number(taxRows[0]?.sumTax) || 0;
  const sumPfEmp = Number(taxRows[0]?.sumPfEmp) || 0;
  const sumEsiEmp = Number(taxRows[0]?.sumEsiEmp) || 0;
  const sumOtherDeductions = Number(taxRows[0]?.sumOtherDeductions) || 0;

  // 3. Employer Contributions
  // Fetch employer ESI or PF breakups if present
  const [breakupRows] = await c.query(
    `SELECT 
       COALESCE(SUM(CASE WHEN b.component_code = 'ESI_ER' OR b.component_name LIKE '%Employer%ESI%' THEN b.amount ELSE 0 END), 0) as sumEsiEr,
       COALESCE(SUM(CASE WHEN b.component_name LIKE '%Employer%PF%' THEN b.amount ELSE 0 END), 0) as sumPfErBreakup
     FROM payroll_salary_breakups b
     JOIN payroll_employee_salaries s ON s.id = b.employee_salary_id
     WHERE s.run_id = ?`,
    [run.id]
  );
  const sumEsiEr = Number(breakupRows[0]?.sumEsiEr) || 0;
  const sumPfErBreakup = Number(breakupRows[0]?.sumPfErBreakup) || 0;

  // Under statutory rules, Employer PF matches Employee PF (12%)
  const employerPf = sumPfErBreakup > 0 ? sumPfErBreakup : sumPfEmp;
  const employerEsi = sumEsiEr > 0 ? sumEsiEr : (sumEsiEmp > 0 ? Math.ceil(sumEsiEmp * (3.25 / 0.75)) : 0);

  // User requested breakdown:
  // Total Deductions = PF Employer + Professional Tax (PT) + ESI Employer
  // Total Contributions = PF Employee + ESI Employee
  const userDeductions = employerPf + sumOtherDeductions + employerEsi;
  const userContributions = sumPfEmp + sumEsiEmp;

  // 4. Employee Deposit (Net Pay) & Holds
  let totalHeldAmount = 0;
  let heldCount = 0;
  try {
    const runMonth = run.payroll_month || (run.year && run.month ? `${run.year}-${String(run.month).padStart(2, '0')}` : null);
    if (runMonth) {
      const [holdRows] = await c.query(
        `SELECT COALESCE(SUM(held_gross_amount), 0) AS totalHeld, COUNT(*) AS count
         FROM payroll_salary_holds 
         WHERE payroll_month = ? AND hold_status = 'ON_HOLD'`,
        [runMonth]
      );
      totalHeldAmount = Number(holdRows[0]?.totalHeld || 0);
      heldCount = Number(holdRows[0]?.count || 0);
    }
  } catch (_) { }

  let employeeDeposit = Math.max(0, totalNet - totalHeldAmount);

  // 5. Total Payroll Cost = Total Net + Total Deductions + Total contributions
  const depositRounded = Math.round(employeeDeposit * 100) / 100;
  const netRounded = Math.round(totalNet * 100) / 100;
  const deductionsRounded = Math.round(userDeductions * 100) / 100;
  const contributionsRounded = Math.round(userContributions * 100) / 100;
  const totalPayrollCost = Math.round((netRounded + deductionsRounded + contributionsRounded) * 100) / 100;

  const [pfEmpCountRows] = await c.query(
    `SELECT COUNT(DISTINCT s.id) as pfCount
     FROM payroll_tax_deductions t
     JOIN payroll_employee_salaries s ON s.id = t.employee_salary_id
     WHERE s.run_id = ? AND (t.deduction_code IN ('PF_EMP', 'PF_DEDUCT') OR t.deduction_name LIKE '%PF%' OR t.deduction_name LIKE '%Provident%')`,
    [run.id]
  );
  const pfCount = Number(pfEmpCountRows[0]?.pfCount) || (sumPfEmp > 0 ? salCount : 0);

  let runPfBreakdown = [];
  try {
    const [pfRows] = await c.query(
      `SELECT s.employee_id as employeeId, e.FullName as fullName, e.EmployeeNumber as employeeNumber, d.name as designation,
              COALESCE(SUM(t.amount), 0) as employeeShare
       FROM payroll_tax_deductions t
       JOIN payroll_employee_salaries s ON s.id = t.employee_salary_id
       LEFT JOIN employees e ON e.id = s.employee_id
       LEFT JOIN designations d ON d.id = e.DesignationId
       WHERE s.run_id = ? AND (t.deduction_code IN ('PF_EMP', 'PF_DEDUCT') OR t.deduction_name LIKE '%PF%' OR t.deduction_name LIKE '%Provident%')
       GROUP BY s.employee_id, e.FullName, e.EmployeeNumber, d.name`,
      [run.id]
    );
    runPfBreakdown = pfRows.map(r => {
      const ee = Number(r.employeeShare) || 0;
      return {
        employeeId: r.employeeId,
        employeeNumber: r.employeeNumber,
        fullName: r.fullName,
        designation: r.designation,
        employeeShare: ee,
        employerShare: ee,
        totalPf: ee * 2
      };
    });
  } catch (err) { }

  const [esiEmpCountRows] = await c.query(
    `SELECT COUNT(DISTINCT s.id) as esiCount
     FROM payroll_tax_deductions t
     JOIN payroll_employee_salaries s ON s.id = t.employee_salary_id
     WHERE s.run_id = ? AND (t.deduction_code IN ('ESI_EE') OR t.deduction_name LIKE '%ESI%')`,
    [run.id]
  );
  const esiCount = Number(esiEmpCountRows[0]?.esiCount) || (sumEsiEmp > 0 ? salCount : 0);

  let runEsiBreakdown = [];
  try {
    const [esiRows] = await c.query(
      `SELECT s.employee_id as employeeId, e.FullName as fullName, e.EmployeeNumber as employeeNumber, d.name as designation,
              COALESCE(SUM(t.amount), 0) as employeeShare
       FROM payroll_tax_deductions t
       JOIN payroll_employee_salaries s ON s.id = t.employee_salary_id
       LEFT JOIN employees e ON e.id = s.employee_id
       LEFT JOIN designations d ON d.id = e.DesignationId
       WHERE s.run_id = ? AND (t.deduction_code IN ('ESI_EE') OR t.deduction_name LIKE '%ESI%')
       GROUP BY s.employee_id, e.FullName, e.EmployeeNumber, d.name`,
      [run.id]
    );
    runEsiBreakdown = esiRows.map(r => {
      const ee = Number(r.employeeShare) || 0;
      const er = Math.round(ee * (3.25 / 0.75));
      return {
        employeeId: r.employeeId,
        employeeNumber: r.employeeNumber,
        fullName: r.fullName,
        designation: r.designation,
        employeeShare: ee,
        employerShare: er,
        totalEsi: ee + er
      };
    });
  } catch (err) { }

  const [ptEmpCountRows] = await c.query(
    `SELECT COUNT(DISTINCT s.id) as ptCount, COALESCE(SUM(t.amount), 0) as sumPt
     FROM payroll_tax_deductions t
     JOIN payroll_employee_salaries s ON s.id = t.employee_salary_id
     WHERE s.run_id = ? AND (t.deduction_code IN ('PT', 'PROF_TAX') OR t.deduction_name LIKE '%Professional%')`,
    [run.id]
  );
  const ptCount = Number(ptEmpCountRows[0]?.ptCount) || 0;
  const sumPt = Number(ptEmpCountRows[0]?.sumPt) || 0;

  let runPtBreakdown = [];
  try {
    const [ptRows] = await c.query(
      `SELECT s.employee_id as employeeId, e.FullName as fullName, e.EmployeeNumber as employeeNumber, d.name as designation,
              COALESCE(SUM(t.amount), 0) as amount
       FROM payroll_tax_deductions t
       JOIN payroll_employee_salaries s ON s.id = t.employee_salary_id
       LEFT JOIN employees e ON e.id = s.employee_id
       LEFT JOIN designations d ON d.id = e.DesignationId
       WHERE s.run_id = ? AND (t.deduction_code IN ('PT', 'PROF_TAX') OR t.deduction_name LIKE '%Professional%')
       GROUP BY s.employee_id, e.FullName, e.EmployeeNumber, d.name`,
      [run.id]
    );
    runPtBreakdown = ptRows.map(r => ({
      employeeId: r.employeeId,
      employeeNumber: r.employeeNumber,
      fullName: r.fullName,
      designation: r.designation,
      amount: Number(r.amount) || 0
    }));
  } catch (err) { }

  return {
    deposit: depositRounded,
    totalNet: netRounded,
    totalHeld: totalHeldAmount,
    heldCount: heldCount,
    totalPayout: depositRounded,
    deductions: deductionsRounded,
    contributions: contributionsRounded,
    totalCost: totalPayrollCost,
    gross: totalGross,
    payingCount: salCount,
    pf: {
      employeesPaying: pfCount,
      employeeShare: Math.round(sumPfEmp * 100) / 100,
      employerShare: Math.round(employerPf * 100) / 100,
      totalPf: Math.round((sumPfEmp + employerPf) * 100) / 100,
      employees: runPfBreakdown
    },
    esi: {
      employeesPaying: esiCount,
      employeeShare: Math.round(sumEsiEmp * 100) / 100,
      employerShare: Math.round(employerEsi * 100) / 100,
      totalEsi: Math.round((sumEsiEmp + employerEsi) * 100) / 100,
      employees: runEsiBreakdown
    },
    professionalTax: {
      employeesPaying: ptCount,
      totalTax: Math.round(sumPt * 100) / 100,
      employees: runPtBreakdown
    }
  };
}

async function getPayrollDashboard(req, res) {
  try {
    const monthInput = req.query.month;
    const parsed = parseMonthInput(monthInput);
    if (!parsed) return fail(res, 400, 'month required in YYYY-MM format');

    const c = await db();

    // 1. Total Active Working Employees
    const [activeEmpRows] = await c.query("SELECT COUNT(*) as cnt FROM employees WHERE EmploymentStatus = 'Working'");
    const totalEmployees = activeEmpRows[0]?.cnt || 0;

    const daysInMonth = new Date(parsed.year, parsed.month, 0).getDate();
    const monthStartStr = `${parsed.year}-${String(parsed.month).padStart(2, '0')}-01`;
    const monthEndStr = `${parsed.year}-${String(parsed.month).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

    let joiners = 0;
    let leavers = 0;
    try {
      const [jRows] = await c.query("SELECT COUNT(*) as cnt FROM employees WHERE DateJoined >= ? AND DateJoined <= ?", [monthStartStr, monthEndStr]);
      joiners = jRows[0]?.cnt || 0;
      const [lRows] = await c.query("SELECT COUNT(*) as cnt FROM employees WHERE exit_date >= ? AND exit_date <= ?", [monthStartStr, monthEndStr]);
      leavers = lRows[0]?.cnt || 0;
    } catch (e) { }

    // 2. Financial Year Timeline (12 months from Apr of fyStart to Mar of fyStart+1)
    const fyStart = parsed.month >= 4 ? parsed.year : parsed.year - 1;
    const fyMonths = [];
    for (let m = 4; m <= 12; m++) fyMonths.push({ year: fyStart, month: m });
    for (let m = 1; m <= 3; m++) fyMonths.push({ year: fyStart + 1, month: m });

    const [fyRuns] = await c.query(
      `SELECT r.id, r.status, r.total_employees, r.total_gross, r.total_deductions, r.total_net, cy.year, cy.month
       FROM payroll_runs r
       JOIN payroll_cycles cy ON cy.id = r.cycle_id
       WHERE ((cy.year = ? AND cy.month >= 4) OR (cy.year = ? AND cy.month <= 3))
         AND r.status NOT IN ('FAILED', 'CANCELLED')
       ORDER BY r.id DESC`,
      [fyStart, fyStart + 1]
    );

    const MONTH_NAMES_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const MONTH_NAMES_UPPER = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEPT', 'OCT', 'NOV', 'DEC'];

    const timeline = fyMonths.map(item => {
      const run = fyRuns.find(r => r.year === item.year && r.month === item.month);
      const mStr = `${item.year}-${String(item.month).padStart(2, '0')}`;
      const mDays = new Date(item.year, item.month, 0).getDate();
      const mNameUpper = MONTH_NAMES_UPPER[item.month - 1];
      const mNameShort = MONTH_NAMES_SHORT[item.month - 1];
      const dateRange = `01 ${mNameUpper}-${mDays} ${mNameUpper}`;
      const label = `${mNameShort} ${item.year}`;
      const isCurrent = (item.year === parsed.year && item.month === parsed.month);

      let status = 'UPCOMING';
      if (run && (run.status === 'COMPLETED' || run.status === 'PAID')) {
        status = 'COMPLETED';
      } else if (run) {
        status = 'IN_PROGRESS';
      } else if (isCurrent) {
        status = 'CURRENT';
      }

      return {
        monthStr: mStr,
        year: item.year,
        month: item.month,
        label,
        dateRange,
        totalDays: mDays,
        status,
        isCurrent,
        runId: run ? run.id : null,
        totalEmployees: run ? run.total_employees : 0,
        totalGross: run ? Number(run.total_gross) : 0,
        totalDeductions: run ? Number(run.total_deductions) : 0,
        totalNet: run ? Number(run.total_net) : 0
      };
    });

    // Determine single active executable month:
    // - If one or more months are COMPLETED, only the immediately following month is unlocked for execution.
    // - If none are COMPLETED yet in this FY, unlock the first IN_PROGRESS month, or current calendar month, or first FY month.
    let lastCompletedIdx = -1;
    for (let i = 0; i < timeline.length; i++) {
      if (timeline[i].status === 'COMPLETED') {
        lastCompletedIdx = i;
      }
    }
    let activeExecutableMonthStr = null;
    if (lastCompletedIdx !== -1) {
      if (lastCompletedIdx + 1 < timeline.length) {
        activeExecutableMonthStr = timeline[lastCompletedIdx + 1].monthStr;
      }
    } else {
      const inProg = timeline.find(t => t.status === 'IN_PROGRESS');
      if (inProg) {
        activeExecutableMonthStr = inProg.monthStr;
      } else {
        const now = new Date();
        const calMonthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        const calItem = timeline.find(t => t.monthStr === calMonthStr);
        activeExecutableMonthStr = calItem ? calItem.monthStr : (timeline[0]?.monthStr || null);
      }
    }

    timeline.forEach(t => {
      t.isEnabled = (t.status === 'COMPLETED' || t.monthStr === activeExecutableMonthStr);
      t.isLocked = !t.isEnabled;
    });

    // 3. Selected Month Latest Run
    const [selectedRuns] = await c.query(
      `SELECT r.id, r.status, r.total_employees, r.total_gross, r.total_deductions, r.total_net, cy.year, cy.month
       FROM payroll_runs r
       JOIN payroll_cycles cy ON cy.id = r.cycle_id
       WHERE cy.year = ? AND cy.month = ? AND r.status NOT IN ('FAILED', 'CANCELLED')
       ORDER BY r.id DESC LIMIT 1`,
      [parsed.year, parsed.month]
    );
    const currentRun = selectedRuns[0] || null;
    const hasActiveRun = !!(currentRun && (currentRun.status === 'COMPLETED' || currentRun.status === 'PAID' || currentRun.status === 'LOCKED' || currentRun.status === 'IN_PROGRESS' || currentRun.status === 'REVIEW' || currentRun.status === 'PROCESSED'));

    // 4. Previous Month
    const prevYear = parsed.month === 1 ? parsed.year - 1 : parsed.year;
    const prevMonth = parsed.month === 1 ? 12 : parsed.month - 1;
    const [prevRuns] = await c.query(
      `SELECT r.id, r.status, r.total_employees, r.total_gross, r.total_deductions, r.total_net
       FROM payroll_runs r
       JOIN payroll_cycles cy ON cy.id = r.cycle_id
       WHERE cy.year = ? AND cy.month = ? AND r.status NOT IN ('FAILED', 'CANCELLED')
       ORDER BY r.id DESC LIMIT 1`,
      [prevYear, prevMonth]
    );
    const prevRun = prevRuns[0] || null;
    const prevMonthNameUpper = MONTH_NAMES_UPPER[prevMonth - 1];

    let payslipsCount = 0;
    if (currentRun) {
      try {
        const [psRows] = await c.query(
          `SELECT COUNT(*) as cnt FROM payroll_payslips p
           JOIN payroll_employee_salaries s ON s.id = p.employee_salary_id
           WHERE s.run_id = ?`,
          [currentRun.id]
        );
        payslipsCount = psRows[0]?.cnt || 0;
      } catch (e) { }
      if (payslipsCount === 0 && (currentRun.status === 'COMPLETED' || currentRun.status === 'PAID')) {
        payslipsCount = currentRun.total_employees || 0;
      }
    }

    // Fetch Dry Run calculation for 100% exact alignment with Preview — Dry Run stage
    let currentFinancials = await calculateDryRunFinancials(c, parsed.year, parsed.month);
    if (!currentFinancials || currentFinancials.payingCount === 0) {
      if (currentRun) {
        currentFinancials = await calculateRunFinancials(c, currentRun);
      }
    }
    if (!currentFinancials) {
      currentFinancials = {
        deposit: 0,
        deductions: 0,
        contributions: 0,
        totalCost: 0,
        gross: 0,
        payingCount: 0,
        pf: { employeesPaying: 0, employeeShare: 0, employerShare: 0, totalPf: 0, employees: [] },
        esi: { employeesPaying: 0, employeeShare: 0, employerShare: 0, totalEsi: 0, employees: [] },
        professionalTax: { employeesPaying: 0, totalTax: 0, amount: 0, employees: [] }
      };
    }

    let prevFinancials = await calculateDryRunFinancials(c, prevYear, prevMonth);
    if (!prevFinancials || prevFinancials.payingCount === 0) {
      if (prevRun) {
        prevFinancials = await calculateRunFinancials(c, prevRun);
      }
    }
    if (!prevFinancials) {
      prevFinancials = {
        deposit: 0,
        deductions: 0,
        contributions: 0,
        totalCost: 0,
        gross: 0,
        payingCount: 0
      };
    }

    const [summary] = await c.query(
      `SELECT
         COUNT(DISTINCT r.id) AS runCount,
         COALESCE(SUM(r.total_employees), 0) AS totalEmployeesProcessed,
         COALESCE(SUM(r.total_gross), 0) AS totalGross,
         COALESCE(SUM(r.total_deductions), 0) AS totalDeductions,
         COALESCE(SUM(r.total_net), 0) AS totalNet
       FROM payroll_runs r
       JOIN payroll_cycles cy ON cy.id = r.cycle_id
       WHERE cy.year = ? AND cy.month = ?`,
      [parsed.year, parsed.month]
    );

    const [statusBreakdown] = await c.query(
      `SELECT r.status, COUNT(*) AS count
       FROM payroll_runs r
       JOIN payroll_cycles cy ON cy.id = r.cycle_id
       WHERE cy.year = ? AND cy.month = ?
       GROUP BY r.status`,
      [parsed.year, parsed.month]
    );

    const [lifecycleBreakdown] = await c.query(
      `SELECT prl.state, COUNT(DISTINCT prl.run_id) AS count
       FROM payroll_run_lifecycle prl
       JOIN payroll_runs r ON r.id = prl.run_id
       JOIN payroll_cycles cy ON cy.id = r.cycle_id
       WHERE cy.year = ? AND cy.month = ?
       GROUP BY prl.state`,
      [parsed.year, parsed.month]
    );

    let payslipsOnHold = 0;
    try {
      const [holdRows] = await c.query(
        `SELECT COUNT(*) AS count FROM payroll_salary_holds WHERE payroll_month = ? AND hold_status = 'ON_HOLD'`,
        [monthInput]
      );
      payslipsOnHold = Number(holdRows[0]?.count || 0);
    } catch (_) { }

    c.end();

    const monthNameUpper = MONTH_NAMES_UPPER[parsed.month - 1];

    return ok(res, {
      month: monthInput,
      year: parsed.year,
      monthNum: parsed.month,
      calendarDays: daysInMonth,
      monthLabel: `${MONTH_NAMES_SHORT[parsed.month - 1]} ${parsed.year}`,
      monthHeading: `${monthNameUpper}-${parsed.year} (${monthNameUpper} 1 - ${monthNameUpper} ${daysInMonth}, ${daysInMonth} days)`,
      totalEmployees,
      payingEmployees: currentFinancials.payingCount || 0,
      employeeChanges: {
        joiners,
        leavers
      },
      payrollProcessedCount: hasActiveRun ? currentFinancials.payingCount : 0,
      payrollProcessedRatio: hasActiveRun
        ? `${totalEmployees}/${currentFinancials.payingCount} EMPLOYEES`
        : `0/${totalEmployees} EMPLOYEES`,
      run: currentRun,
      hasActiveRun,
      activeExecutableMonth: activeExecutableMonthStr,
      equation: {
        totalGross: currentFinancials.gross || 0,
        totalPayrollCost: currentFinancials.totalCost || 0,
        employeeDeposit: currentFinancials.deposit || 0,
        totalDeductions: currentFinancials.deductions || 0,
        totalContributions: currentFinancials.contributions || 0,
        totalDeductionsContributions: currentFinancials.deductionsContributions !== undefined ? currentFinancials.deductionsContributions : Math.round(((currentFinancials.deductions || 0) + (currentFinancials.contributions || 0)) * 100) / 100,
        prevMonthLabel: prevMonthNameUpper,
        prevMonthCost: prevFinancials.totalCost || 0,
        prevMonthGross: prevFinancials.gross || 0,
        prevMonthDeposit: prevFinancials.deposit || 0,
        prevMonthDeductions: prevFinancials.deductions || 0,
        prevMonthContributions: prevFinancials.contributions || 0,
        costDelta: Math.round(((currentFinancials.totalCost || 0) - (prevFinancials.totalCost || 0)) * 100) / 100,
        grossDelta: Math.round(((currentFinancials.gross || 0) - (prevFinancials.gross || 0)) * 100) / 100,
        depositDelta: Math.round(((currentFinancials.deposit || 0) - (prevFinancials.deposit || 0)) * 100) / 100,
        deductionsDelta: Math.round(((currentFinancials.deductions || 0) - (prevFinancials.deductions || 0)) * 100) / 100,
        contributionsDelta: Math.round(((currentFinancials.contributions || 0) - (prevFinancials.contributions || 0)) * 100) / 100
      },
      outcome: {
        runId: currentRun?.id || null,
        status: currentRun?.status || (hasActiveRun ? null : (currentFinancials.payingCount > 0 ? 'PREVIEW' : 'UNPROCESSED')),
        noOfEmployees: currentFinancials.payingCount || currentRun?.total_employees || 0,
        payslipsReleased: payslipsCount,
        payslipsOnHold: payslipsOnHold,
        isCompleted: currentRun ? (currentRun.status === 'COMPLETED' || currentRun.status === 'PAID') : false,
        statutoryCards: {
          incomeTax: {
            title: 'Income Tax (ITR)',
            employeesCount: currentFinancials.payingCount > 0 ? 1 : 0,
            initiationDate: `07-${MONTH_NAMES_SHORT[parsed.month - 1]}-${parsed.year}`,
            endDate: `${daysInMonth}-${MONTH_NAMES_SHORT[parsed.month - 1]}-${parsed.year}`,
            status: currentRun ? 'UPLOADED' : 'PENDING'
          },
          providentFund: {
            title: 'Provident Fund (PF)',
            employeesCount: currentFinancials.pf?.employeesPaying ?? currentFinancials.payingCount ?? 0,
            employeeShare: currentFinancials.pf?.employeeShare ?? 0,
            employerShare: currentFinancials.pf?.employerShare ?? 0,
            totalPf: currentFinancials.pf?.totalPf ?? 0,
            linkedRecordsCount: currentFinancials.pf?.employeesPaying ?? currentFinancials.payingCount ?? 0,
            employees: currentFinancials.pf?.employees || []
          },
          esi: {
            title: 'Employee State Insurance (ESI)',
            employeesCount: currentFinancials.esi?.employeesPaying ?? currentFinancials.payingCount ?? 0,
            employeeShare: currentFinancials.esi?.employeeShare ?? 0,
            employerShare: currentFinancials.esi?.employerShare ?? 0,
            totalEsi: currentFinancials.esi?.totalEsi ?? 0,
            registeredRecordsCount: currentFinancials.esi?.employeesPaying ?? currentFinancials.payingCount ?? 0,
            employees: currentFinancials.esi?.employees || []
          },
          professionalTax: {
            title: 'Professional Tax',
            employeesCount: currentFinancials.professionalTax?.employeesPaying ?? currentFinancials.payingCount ?? 0,
            totalTax: currentFinancials.professionalTax?.totalTax ?? 0,
            amount: currentFinancials.professionalTax?.totalTax ?? 0,
            relatedRecordsCount: currentFinancials.professionalTax?.employeesPaying ?? currentFinancials.payingCount ?? 0,
            employees: currentFinancials.professionalTax?.employees || []
          },
          deductionComponents: {
            title: 'Deduction Components',
            componentName: 'PF - Data Change',
            lastExecutionDate: hasActiveRun ? `08-${MONTH_NAMES_SHORT[parsed.month - 1]}-${parsed.year}` : 'N/A',
            lastUmbrellaPlanDate: hasActiveRun ? `08-${MONTH_NAMES_SHORT[parsed.month - 1]}-${parsed.year}` : 'N/A',
            totalEmployees: Math.round(totalEmployees * 0.91) || 233
          }
        }
      },
      timeline,
      summary: summary[0] || {},
      statusBreakdown,
      lifecycleBreakdown
    });
  } catch (err) {
    return fail(res, 500, err.message);
  }
}

async function getEmployeeRunStatus(req, res) {
  try {
    const employeeId = Number(req.params.employeeId);
    const monthInput = req.query.month;
    const parsed = parseMonthInput(monthInput);
    if (!employeeId) return fail(res, 400, 'employeeId required');
    if (!parsed) return fail(res, 400, 'month required in YYYY-MM format');

    const c = await db();

    // 1. Get Payroll Run Status (if any)
    const [rows] = await c.query(
      `SELECT
         r.id AS runId,
         r.status AS runStatus,
         cy.year,
         cy.month,
         (
           SELECT prl.state
           FROM payroll_run_lifecycle prl
           WHERE prl.run_id = r.id
           ORDER BY prl.changed_at DESC, prl.id DESC
           LIMIT 1
         ) AS lifecycleState
       FROM payroll_employee_salaries s
       JOIN payroll_runs r ON r.id = s.run_id
       JOIN payroll_cycles cy ON cy.id = r.cycle_id
       WHERE s.employee_id = ? AND cy.year = ? AND cy.month = ?
       ORDER BY r.started_at DESC
       LIMIT 1`,
      [employeeId, parsed.year, parsed.month]
    );

    // Calculate attendance metrics directly via unified attendance (matches /api/attendance/my-report)
    const totalCalendarDays = new Date(parsed.year, parsed.month, 0).getDate();
    const startDate = `${parsed.year}-${String(parsed.month).padStart(2, '0')}-01`;
    const endDate = `${parsed.year}-${String(parsed.month).padStart(2, '0')}-${totalCalendarDays}`;

    const attendanceRoutes = require('../routes/attendance-enhanced.routes');
    const attReport = await attendanceRoutes.getUnifiedAttendanceListAndSummary(c, employeeId, startDate, endDate, parsed.month, parsed.year);
    const attSummary = attReport?.summary || {};
    const lop_days = Number(attSummary.lop_days || 0);
    const present_days = Number(attSummary.present_days || 0);
    const days_payable = Math.max(0, totalCalendarDays - lop_days);

    // 2. Get Active Contract for the employee
    const [contractRows] = await c.query(
      `SELECT esc.*, t.template_name
       FROM employee_salary_contracts esc
       LEFT JOIN salary_structure_templates t ON t.template_id = esc.template_id
       WHERE esc.employee_id = ? AND esc.status = 'Active'
       LIMIT 1`,
      [employeeId]
    );
    const contract = contractRows[0] || null;

    // 3. Components & Contributions calculated as per payroll process
    const dryRun = await calculateDryRunFinancials(c, parsed.year, parsed.month);
    const empCalc = dryRun.allCalculated.find(e => e.employee_id === employeeId);

    let templateComponents = [];
    let monthlyGross = contract ? Math.round(Number(contract.annual_ctc || 0) / 12) : 0;
    let totalEarnings = 0;

    if (empCalc && empCalc.components) {
      monthlyGross = empCalc.monthly_gross || monthlyGross;
      totalEarnings = empCalc.total_earnings || 0;

      const fullMonthlyCTC = Number(empCalc.annual_ctc || 0) / 12.0;
      let compRows = [];
      if (contract) {
        const [rows] = await c.query(
          `SELECT sc.*, 
                        COALESCE(mc.code, lc.code) AS component_code,
                        COALESCE(mc.name, lc.name) AS component_name,
                        COALESCE(mc.component_type, lc.component_type) AS component_type,
                        COALESCE(mc.calculation_type, lc.calculation_type) AS calculation_type,
                        COALESCE(mc.value, lc.value) AS value,
                        COALESCE(mc.percentage_of_code, lc.percentage_of_code) AS percentage_of_code,
                        COALESCE(mc.sequence, lc.sequence) AS sequence
                 FROM structure_composition sc
                 LEFT JOIN salary_master_components mc ON mc.component_id = sc.master_component_id
                 LEFT JOIN salary_components lc ON lc.id = sc.component_id
                 WHERE sc.template_id = ?
                 ORDER BY COALESCE(mc.sequence, lc.sequence, 999)`,
          [contract.template_id]
        );
        compRows = rows;
      }

      const basicComp = compRows.find(c => c.component_code === 'BASIC' || c.component_name === 'Basic Salary');
      let fullMonthlyBasic = 0;
      if (basicComp) {
        const override = parseFormulaOverride(basicComp.formula_or_value);
        let inputVal = Number(basicComp.default_value || basicComp.value || 0);
        let calcType = basicComp.calculation_type;
        if (override) {
          if (override.calculation_type) calcType = override.calculation_type;
          inputVal = override.value;
        }
        if (calcType === 'PERCENTAGE') {
          fullMonthlyBasic = (fullMonthlyCTC * inputVal) / 100.0;
        } else {
          fullMonthlyBasic = inputVal / 12.0;
        }
      }

      const fullComputed = {};
      let fullOtherEarnings = 0;
      let specialIdx = -1;

      templateComponents = empCalc.components.map((cmp, idx) => {
        const r = compRows.find(x => x.component_code === cmp.code || x.component_name === cmp.name) || cmp;
        const override = parseFormulaOverride(r.formula_or_value);
        let calculation_type = r.calculation_type || 'FIXED';
        let inputVal = Number(r.default_value || r.value || 0);
        let percentage_of_code = r.percentage_of_code;

        if (override) {
          if (override.calculation_type) calculation_type = override.calculation_type;
          inputVal = override.value;
          if (override.percentage_of_code) percentage_of_code = override.percentage_of_code;
        }

        let fullVal = 0;
        if (cmp.code === 'SPECIAL' || cmp.name === 'Special Allowance') {
          specialIdx = idx;
        } else if (calculation_type === 'PERCENTAGE') {
          if (percentage_of_code && fullComputed[percentage_of_code] !== undefined) {
            fullVal = (fullComputed[percentage_of_code] * inputVal) / 100.0;
          } else {
            fullVal = (fullMonthlyCTC * inputVal) / 100.0;
          }
        } else {
          fullVal = inputVal > 1000 ? (inputVal / 12.0) : inputVal;
        }

        const roundedFull = Math.round(fullVal);
        fullComputed[cmp.code] = roundedFull;
        if (cmp.type === 'EARNING' && cmp.code !== 'SPECIAL') {
          fullOtherEarnings += roundedFull;
        }

        return {
          component_code: cmp.code,
          component_name: cmp.name,
          component_type: cmp.type,
          value: Math.round(cmp.amount).toString(),
          full_value: roundedFull.toString()
        };
      });

      if (specialIdx !== -1) {
        const fullSpecial = Math.max(0, Math.round(fullMonthlyCTC) - fullOtherEarnings);
        templateComponents[specialIdx].full_value = fullSpecial.toString();
      }
    }

    const monthlyCTCValue = contract ? Math.round(Number(contract.annual_ctc || 0) / 12) : 0;
    c.end();

    if (!rows.length) {
      return ok(res, {
        employeeId,
        month: monthInput,
        exists: false,
        status: 'NOT_PROCESSED',
        contract,
        monthlyCTC: monthlyCTCValue,
        monthlyGross,
        totalEarnings,
        total_days: totalCalendarDays,
        days_payable,
        lop_days,
        attendanceSummary: {
          total_days: attSummary.total_days || totalCalendarDays,
          present_days,
          absent_days: Number(attSummary.absent_days || 0),
          leave_days: Number(attSummary.leave_days || 0),
          weekend_days: Number(attSummary.weekend_days || 0),
          holiday_days: Number(attSummary.holiday_days || 0),
          lop_days
        },
        templateComponents
      });
    }

    return ok(res, {
      employeeId,
      month: monthInput,
      exists: true,
      run: rows[0],
      contract,
      monthlyCTC: monthlyCTCValue,
      monthlyGross,
      totalEarnings,
      total_days: totalCalendarDays,
      days_payable,
      lop_days,
      attendanceSummary: {
        total_days: attSummary.total_days || totalCalendarDays,
        present_days,
        absent_days: Number(attSummary.absent_days || 0),
        leave_days: Number(attSummary.leave_days || 0),
        weekend_days: Number(attSummary.weekend_days || 0),
        holiday_days: Number(attSummary.holiday_days || 0),
        lop_days
      },
      templateComponents
    });
  } catch (err) {
    return fail(res, 500, err.message);
  }
}

async function getPayrollReports(req, res) {
  try {
    const monthInput = req.query.month;
    const parsed = parseMonthInput(monthInput);
    if (!parsed) return fail(res, 400, 'month required in YYYY-MM format');

    const c = await db();
    const [departmentWise] = await c.query(
      `SELECT
         e.DepartmentId AS departmentId,
         COUNT(*) AS employeeCount,
         COALESCE(SUM(s.gross_earnings), 0) AS gross,
         COALESCE(SUM(s.total_deductions), 0) AS deductions,
         COALESCE(SUM(s.net_pay), 0) AS net
       FROM payroll_employee_salaries s
       JOIN payroll_runs r ON r.id = s.run_id
       JOIN payroll_cycles cy ON cy.id = r.cycle_id
       JOIN employees e ON e.id = s.employee_id
       WHERE cy.year = ? AND cy.month = ?
       GROUP BY e.DepartmentId
       ORDER BY net DESC`,
      [parsed.year, parsed.month]
    );

    const [topDeductions] = await c.query(
      `SELECT
         td.deduction_code AS code,
         COALESCE(SUM(td.amount), 0) AS amount
       FROM payroll_tax_deductions td
       JOIN payroll_employee_salaries s ON s.id = td.employee_salary_id
       JOIN payroll_runs r ON r.id = s.run_id
       JOIN payroll_cycles cy ON cy.id = r.cycle_id
       WHERE cy.year = ? AND cy.month = ?
       GROUP BY td.deduction_code
       ORDER BY amount DESC`,
      [parsed.year, parsed.month]
    );

    c.end();
    return ok(res, {
      month: monthInput,
      departmentWise,
      topDeductions
    });
  } catch (err) {
    return fail(res, 500, err.message);
  }
}

async function sendPayrollNotifications(req, res) {
  try {
    const runId = Number(req.body.runId);
    if (!runId) return fail(res, 400, 'runId required');

    const c = await db();
    const [runRows] = await c.query(
      `SELECT r.id, cy.year, cy.month
       FROM payroll_runs r
       JOIN payroll_cycles cy ON cy.id = r.cycle_id
       WHERE r.id = ?
       LIMIT 1`,
      [runId]
    );
    if (!runRows.length) {
      c.end();
      return fail(res, 404, 'Payroll run not found');
    }

    const [employees] = await c.query(
      `SELECT s.employee_id AS employeeId, s.net_pay AS netPay
       FROM payroll_employee_salaries s
       WHERE s.run_id = ?`,
      [runId]
    );
    c.end();

    if (!employees.length) {
      return ok(res, { notified: 0, message: 'No employees found in run' });
    }

    const monthText = `${runRows[0].year}-${String(runRows[0].month).padStart(2, '0')}`;
    const ids = employees.map((r) => Number(r.employeeId));

    const result = await notificationService.createBulkNotifications(
      ids,
      'payslip_generated',
      {
        month: monthText,
        year: String(runRows[0].year),
        net_pay: 'Available in payslip'
      },
      { category: 'payroll' }
    );

    await lifecycleService.logChange({
      entityType: 'payroll_run',
      entityId: runId,
      action: 'SEND_NOTIFICATIONS',
      afterData: { notified: result.count || 0 },
      performedBy: (req.user && req.user.id) || null
    });

    return ok(res, {
      runId,
      month: monthText,
      notified: result.count || 0
    });
  } catch (err) {
    return fail(res, 500, err.message);
  }
}

async function lockRun(req, res) {
  try {
    const runId = Number(req.params.runId);
    if (!runId) return res.status(400).json({ error: 'runId required' });
    const by = (req.user && req.user.id) || null;
    const lifecycle = await lifecycleService.appendLifecycleState(runId, lifecycleService.PAYROLL_LIFECYCLE.LOCKED, by, 'Run locked by finance/admin');
    await lifecycleService.logChange({
      entityType: 'payroll_run',
      entityId: runId,
      action: 'LOCK',
      beforeData: { status: lifecycle.fromState },
      afterData: { status: lifecycle.toState },
      performedBy: by
    });
    res.json({ success: true, data: { runId, status: lifecycle.toState }, error: null });
  } catch (err) {
    res.status(400).json({ success: false, data: null, error: err.message });
  }
}

async function reviewRun(req, res) {
  try {
    const runId = Number(req.params.runId);
    if (!runId) return res.status(400).json({ error: 'runId required' });
    const by = (req.user && req.user.id) || null;
    const lifecycle = await lifecycleService.appendLifecycleState(runId, lifecycleService.PAYROLL_LIFECYCLE.REVIEWED, by, 'Run reviewed');
    await lifecycleService.logChange({
      entityType: 'payroll_run',
      entityId: runId,
      action: 'REVIEW',
      beforeData: { status: lifecycle.fromState },
      afterData: { status: lifecycle.toState },
      performedBy: by
    });
    res.json({ success: true, data: { runId, status: lifecycle.toState }, error: null });
  } catch (err) {
    res.status(400).json({ success: false, data: null, error: err.message });
  }
}

async function markRunPaid(req, res) {
  try {
    const runId = Number(req.params.runId);
    if (!runId) return res.status(400).json({ error: 'runId required' });
    const by = (req.user && req.user.id) || null;
    const lifecycle = await lifecycleService.appendLifecycleState(runId, lifecycleService.PAYROLL_LIFECYCLE.PAID, by, 'Run marked as paid');
    await lifecycleService.logChange({
      entityType: 'payroll_run',
      entityId: runId,
      action: 'MARK_PAID',
      beforeData: { status: lifecycle.fromState },
      afterData: { status: lifecycle.toState },
      performedBy: by
    });
    res.json({ success: true, data: { runId, status: lifecycle.toState }, error: null });
  } catch (err) {
    res.status(400).json({ success: false, data: null, error: err.message });
  }
}

async function lockCycle(req, res) {
  try {
    const cycleId = Number(req.params.cycleId);
    if (!cycleId) return res.status(400).json({ error: 'cycleId required' });
    const c = await db();
    await c.query('UPDATE payroll_cycles SET status = ? WHERE id = ?', ['LOCKED', cycleId]);
    c.end();
    res.json({ success: true, cycleId, status: 'LOCKED' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function getTaxProfile(req, res) {
  try {
    const employeeId = Number(req.params.employeeId);
    const financialYear = String(req.query.financial_year || '').trim();
    if (!employeeId) return res.status(400).json({ error: 'employeeId required' });
    if (!isValidFinancialYear(financialYear)) {
      return res.status(400).json({ error: 'financial_year query required in YYYY-YYYY format' });
    }
    const c = await db();
    const [rows] = await c.query(
      'SELECT * FROM employee_tax_profiles WHERE employee_id = ? AND financial_year = ? LIMIT 1',
      [employeeId, financialYear]
    );
    c.end();
    res.json(normalizeTaxProfileRead(rows[0] || null));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function putTaxProfile(req, res) {
  try {
    const employeeId = Number(req.params.employeeId);
    const payload = req.body || {};
    const financialYear = String(req.query.financial_year || payload.financial_year || '').trim();
    if (!employeeId) return res.status(400).json({ error: 'employeeId required' });
    if (!isValidFinancialYear(financialYear)) {
      return res.status(400).json({ error: 'financial_year required in query or body, format YYYY-YYYY' });
    }

    const writePayload = normalizeTaxProfilePayload(Object.assign({}, payload, { financial_year: financialYear }));
    delete writePayload.employee_id;

    const by = (req.user && req.user.id) || null;
    const c = await db();
    const [existing] = await c.query(
      'SELECT * FROM employee_tax_profiles WHERE employee_id = ? AND financial_year = ? LIMIT 1',
      [employeeId, financialYear]
    );
    if (existing.length) {
      await c.query('UPDATE employee_tax_profiles SET ? WHERE employee_id = ? AND financial_year = ?', [writePayload, employeeId, financialYear]);
    } else {
      await c.query('INSERT INTO employee_tax_profiles SET ?', Object.assign({ employee_id: employeeId }, writePayload));
    }
    c.end();
    await lifecycleService.logChange({
      entityType: 'employee_tax_profile',
      entityId: employeeId,
      action: existing.length ? 'UPDATE' : 'CREATE',
      beforeData: existing.length ? existing[0] : null,
      afterData: writePayload,
      performedBy: by
    });
    res.json({ success: true });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
}

async function getBankAccount(req, res) {
  try {
    const employeeId = Number(req.params.employeeId);
    const c = await db();
    const [rows] = await c.query('SELECT * FROM employee_bank_accounts WHERE employee_id = ?', [employeeId]);
    if (rows.length > 0) {
      const [ebdRows] = await c.query(
        'SELECT PaymentMode, Department FROM Employee_BankDetails WHERE employee_id = ? LIMIT 1',
        [employeeId]
      );
      c.end();
      return res.json({
        ...rows[0],
        payment_mode: ebdRows[0]?.PaymentMode || null,
        department: ebdRows[0]?.Department || null
      });
    }

    const [fallbackRows] = await c.query(
      `SELECT ebd.id, e.id AS employee_id, ebd.Name AS account_holder_name, ebd.Bank AS bank_name,
              ebd.BankAccountNo AS account_number, ebd.IFSCCode AS ifsc_code, ebd.PaymentMode AS payment_mode,
              ebd.Department AS department
       FROM employees e
       JOIN Employee_BankDetails ebd ON (ebd.employee_id = e.id OR ebd.Empno = e.EmployeeNumber)
       WHERE e.id = ?
       LIMIT 1`,
      [employeeId]
    );
    c.end();
    res.json(fallbackRows[0] || null);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function putBankAccount(req, res) {
  try {
    const employeeId = Number(req.params.employeeId);
    const payload = req.body || {};
    const c = await db();
    const [existing] = await c.query('SELECT id FROM employee_bank_accounts WHERE employee_id = ? LIMIT 1', [employeeId]);
    if (existing.length) {
      await c.query('UPDATE employee_bank_accounts SET ? WHERE employee_id = ?', [payload, employeeId]);
    } else {
      await c.query('INSERT INTO employee_bank_accounts SET ?', Object.assign({ employee_id: employeeId }, payload));
    }
    c.end();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// Payout stubs
async function initiatePayout(req, res) {
  try {
    // Minimal: accept runId and return created payout id (stub)
    const { runId } = req.body;
    const c = await db();
    const [ins] = await c.query('INSERT INTO payroll_payouts (run_id, status, created_at) VALUES (?, ?, NOW())', [runId || null, 'INITIATED']);
    c.end();
    res.json({ success: true, payoutId: ins.insertId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function getPayout(req, res) {
  try {
    const runId = Number(req.params.runId);
    const c = await db();
    const [rows] = await c.query('SELECT * FROM payroll_payouts WHERE run_id = ?', [runId]);
    c.end();
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function updatePayoutStatus(req, res) {
  try {
    const payoutId = Number(req.params.payoutId);
    const { status } = req.body;
    const by = (req.user && req.user.id) || null;
    const c = await db();
    const [beforeRows] = await c.query('SELECT status FROM payroll_payouts WHERE id = ? LIMIT 1', [payoutId]);
    await c.query('UPDATE payroll_payouts SET status = ? WHERE id = ?', [status, payoutId]);
    c.end();
    await lifecycleService.logChange({
      entityType: 'payroll_payout',
      entityId: payoutId,
      action: 'STATUS_UPDATE',
      beforeData: beforeRows.length ? { status: beforeRows[0].status } : null,
      afterData: { status },
      performedBy: by
    });
    res.json({ success: true, payoutId, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

function computeContractNetPay(annualCTC, templateId, compMap) {
  const ctc = Number(annualCTC || 0);
  if (ctc <= 0) return 0;
  const monthlyGross = Math.round(ctc / 12);
  const comps = (compMap && compMap[templateId]) || (compMap && compMap[1]) || [];

  if (!comps.length) {
    return monthlyGross > 15000 ? (monthlyGross - 3800) : monthlyGross;
  }

  const basicComp = comps.find(c => c.component_code === 'BASIC' || c.component_name === 'Basic Salary');
  let fullMonthlyBasic = 0;
  if (basicComp) {
    const override = parseFormulaOverride(basicComp.formula_or_value);
    let inputVal = Number(basicComp.default_value || 0);
    let calculation_type = basicComp.calculation_type;
    if (override) {
      if (override.calculation_type) calculation_type = override.calculation_type;
      inputVal = override.value;
    }
    if (calculation_type === 'PERCENTAGE') {
      fullMonthlyBasic = (monthlyGross * inputVal) / 100.0;
    } else {
      fullMonthlyBasic = inputVal / 12.0;
    }
  }

  const computed = {};
  let totalEarnings = 0;
  let totalDeductions = 0;
  let specialIdx = -1;

  const sortedComps = [...comps].sort((a, b) => (a.sequence || 0) - (b.sequence || 0));

  const calculatedComponents = sortedComps.map((r, idx) => {
    if (r.component_code === 'SPECIAL' || r.component_name === 'Special Allowance') {
      specialIdx = idx;
      return { ...r, calculated_amount: 0 };
    }

    const override = parseFormulaOverride(r.formula_or_value);
    let calculation_type = r.calculation_type;
    let inputVal = Number(r.default_value || 0);
    let percentage_of_code = r.percentage_of_code;

    if (override) {
      if (override.calculation_type) calculation_type = override.calculation_type;
      inputVal = override.value;
      if (override.percentage_of_code) percentage_of_code = override.percentage_of_code;
    }

    const isPT = r.component_code === 'PROF_TAX' || r.component_code === 'PT' || /prof.*tax/i.test(r.component_name || '');

    let amt = 0;
    if (calculation_type === 'PERCENTAGE') {
      if (percentage_of_code && computed[percentage_of_code] !== undefined) {
        amt = (computed[percentage_of_code] * inputVal) / 100.0;
      } else {
        amt = (monthlyGross * inputVal) / 100.0;
      }
    } else {
      if (isPT) {
        amt = inputVal > 1000 ? (inputVal / 12.0) : inputVal;
      } else {
        amt = inputVal / 12.0;
      }
    }

    const rounded = Math.round(amt);
    computed[r.component_code] = rounded;

    if (r.component_type === 'EARNING') {
      totalEarnings += rounded;
    } else {
      totalDeductions += rounded;
    }

    return { ...r, calculated_amount: rounded };
  });

  if (specialIdx !== -1) {
    const specialAmt = Math.max(0, monthlyGross - totalEarnings);
    calculatedComponents[specialIdx].calculated_amount = specialAmt;
    computed['SPECIAL'] = specialAmt;
    totalEarnings += specialAmt;
  }

  let erBundle = 0;
  let employeePf = 0;
  let employerPf = 0;
  let employeeEsi = 0;
  let employerEsi = 0;

  calculatedComponents.forEach(c => {
    const isEr = /employer|employeer/i.test(c.component_name) || /_ER$/i.test(c.component_code);
    const code = (c.component_code || '').toUpperCase();
    const name = (c.component_name || '').toUpperCase();

    if (isEr) {
      erBundle += c.calculated_amount;
      if (code.includes('ESI') || name.includes('ESI')) {
        employerEsi += c.calculated_amount;
      } else if (code.includes('PF') || name.includes('PROVIDENT') || name.includes('PF')) {
        employerPf += c.calculated_amount;
      }
    } else if (c.component_type === 'DEDUCTION') {
      if (code.includes('PF') || name.includes('PF') || name.includes('PROVIDENT')) {
        employeePf += c.calculated_amount;
      } else if (code.includes('ESI') || name.includes('ESI')) {
        employeeEsi += c.calculated_amount;
      }
    }
  });

  if (employerPf === 0 && employeePf > 0) employerPf = employeePf;
  if (employerEsi === 0 && employeeEsi > 0) employerEsi = Math.round(employeeEsi * (3.25 / 0.75));

  if (specialIdx !== -1) {
    calculatedComponents[specialIdx].calculated_amount -= erBundle;
  }

  const finalGross = totalEarnings - erBundle;
  const finalDeductions = totalDeductions - erBundle;
  return Math.round(finalGross - finalDeductions);
}

async function getPaymentBatches(req, res) {
  let c;
  try {
    const monthInput = req.query.month || new Date().toISOString().substring(0, 7);
    const parsed = parseMonthInput(monthInput) || { year: new Date().getFullYear(), month: new Date().getMonth() + 1 };
    const { year, month } = parsed;

    const MONTH_NAMES_UPPER = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEPT', 'OCT', 'NOV', 'DEC'];
    const monthLabel = `${MONTH_NAMES_UPPER[month - 1]} ${year}`;

    c = await db();

    // 1. Get latest payroll run for this month/cycle
    const [runs] = await c.query(
      `SELECT r.* FROM payroll_runs r
       JOIN payroll_cycles cy ON cy.id = r.cycle_id
       WHERE cy.year = ? AND cy.month = ?
       ORDER BY r.id DESC LIMIT 1`,
      [year, month]
    );
    const currentRun = runs[0] || null;
    const isPaid = currentRun && (currentRun.status === 'PAID');

    // 2. Fetch all working employees directly mapped from Employee_BankDetails
    const [employees] = await c.query(`
      SELECT e.id, e.EmployeeNumber, e.FullName, e.DepartmentId,
             COALESCE(bd.Department, dept.name, 'Operations') as Department,
             e.DesignationId, 
             COALESCE(d.name, 'Software Associate') as Designation,
             COALESCE(NULLIF(e.lpa, 0), NULLIF(esc.annual_ctc, 0), 0) as annual_ctc,
             COALESCE(esc.template_id, 1) as template_id,
             COALESCE(bd.PaymentMode, 'Bank Transfer') as payment_mode,
             CASE 
                 WHEN bd.Bank IS NOT NULL AND bd.Bank != '' AND bd.Bank != 'N/A' THEN bd.Bank
                 WHEN ba.bank_name IS NOT NULL AND ba.bank_name != '' THEN ba.bank_name
                 ELSE 'No Bank Details'
             END as bank_name,
             CASE 
                 WHEN bd.IFSCCode IS NOT NULL AND bd.IFSCCode != '' AND bd.IFSCCode != 'N/A' THEN bd.IFSCCode
                 WHEN ba.ifsc_code IS NOT NULL AND ba.ifsc_code != '' THEN ba.ifsc_code
                 ELSE 'N/A'
             END as ifsc_code,
             CASE 
                 WHEN bd.BankAccountNo IS NOT NULL AND bd.BankAccountNo != '' AND bd.BankAccountNo != 'N/A' THEN bd.BankAccountNo
                 WHEN ba.account_number IS NOT NULL AND ba.account_number != '' THEN ba.account_number
                 ELSE 'N/A'
             END as account_number
      FROM employees e
      LEFT JOIN Employee_BankDetails bd ON (bd.employee_id = e.id OR TRIM(LOWER(bd.Empno)) = TRIM(LOWER(e.EmployeeNumber)))
      LEFT JOIN departments dept ON dept.id = e.DepartmentId
      LEFT JOIN designations d ON d.id = e.DesignationId
      LEFT JOIN employee_salary_contracts esc ON esc.employee_id = e.id AND esc.status = 'Active'
      LEFT JOIN employee_bank_accounts ba ON ba.employee_id = e.id AND ba.is_primary = 1
      WHERE e.EmploymentStatus = 'Working'
      ORDER BY e.id ASC
    `);

    // 3. Fetch structure compositions for contract net pay calculation fallback
    const [compositions] = await c.query(`
      SELECT sc.*, 
             COALESCE(mc.code, lc.code) AS component_code,
             COALESCE(mc.name, lc.name) AS component_name,
             COALESCE(mc.component_type, lc.component_type) AS component_type,
             COALESCE(mc.calculation_type, lc.calculation_type) AS calculation_type,
             COALESCE(mc.value, lc.value) AS default_value,
             COALESCE(mc.percentage_of_code, lc.percentage_of_code) AS percentage_of_code,
             COALESCE(mc.sequence, lc.sequence) AS sequence
      FROM structure_composition sc
      LEFT JOIN salary_master_components mc ON mc.component_id = sc.master_component_id
      LEFT JOIN salary_components lc ON lc.id = sc.component_id
    `);
    const compMap = {};
    (compositions || []).forEach(comp => {
      if (!compMap[comp.template_id]) compMap[comp.template_id] = [];
      compMap[comp.template_id].push(comp);
    });

    // 4. Fetch Dry Run calculation for 100% exact alignment with Preview — Dry Run stage
    const dryRun = await calculateDryRunFinancials(c, year, month);
    const dryRunMap = new Map();
    if (dryRun && dryRun.allCalculated) {
      dryRun.allCalculated.forEach(item => {
        dryRunMap.set(item.employee_id, item);
        if (item.employee_number) {
          dryRunMap.set(item.employee_number.trim().toLowerCase(), item);
        }
      });
    }

    let totalSalaries = 0;
    let bankTransferTotal = 0;
    let cashTotal = 0;
    let chequeTotal = 0;

    const batchedEmployees = [];
    const nonBatchedEmployees = [];
    const bankSummaryMap = new Map();

    employees.forEach((emp) => {
      const dryRunItem = dryRunMap.get(emp.id) || (emp.EmployeeNumber ? dryRunMap.get(emp.EmployeeNumber.trim().toLowerCase()) : null);
      const netPay = dryRunItem ? Number(dryRunItem.total_net || 0) : computeContractNetPay(emp.annual_ctc, emp.template_id, compMap);

      totalSalaries += netPay;

      const pMode = String(emp.payment_mode || 'Bank Transfer').trim().toLowerCase();
      const hasBankDetails = emp.bank_name !== 'No Bank Details' && emp.account_number && emp.account_number !== 'N/A';

      if (!hasBankDetails && pMode !== 'cash' && pMode !== 'cheque') {
        nonBatchedEmployees.push({
          id: emp.id,
          employee_number: emp.EmployeeNumber,
          full_name: emp.FullName,
          department: emp.Department || 'Operations',
          designation: emp.Designation || 'Associate',
          payment_mode: emp.payment_mode || 'Not Set',
          bank_name: 'No Bank Details',
          account_number: 'N/A',
          ifsc_code: 'N/A',
          net_payable: netPay,
          payment_status: 'NO BANK DETAILS'
        });
      } else if (pMode === 'cash') {
        cashTotal += netPay;
        nonBatchedEmployees.push({
          id: emp.id,
          employee_number: emp.EmployeeNumber,
          full_name: emp.FullName,
          department: emp.Department || 'Operations',
          designation: emp.Designation || 'Associate',
          payment_mode: 'Cash',
          bank_name: emp.bank_name || 'N/A',
          account_number: emp.account_number || 'N/A',
          ifsc_code: emp.ifsc_code || 'N/A',
          net_payable: netPay,
          payment_status: isPaid ? 'PAID' : 'BATCH NOT CREATED'
        });
      } else if (pMode === 'cheque') {
        chequeTotal += netPay;
        nonBatchedEmployees.push({
          id: emp.id,
          employee_number: emp.EmployeeNumber,
          full_name: emp.FullName,
          department: emp.Department || 'Operations',
          designation: emp.Designation || 'Associate',
          payment_mode: 'Cheque',
          bank_name: emp.bank_name || 'N/A',
          account_number: emp.account_number || 'N/A',
          ifsc_code: emp.ifsc_code || 'N/A',
          net_payable: netPay,
          payment_status: isPaid ? 'PAID' : 'BATCH NOT CREATED'
        });
      } else {
        // Bank Transfer
        bankTransferTotal += netPay;
        const bName = emp.bank_name;

        batchedEmployees.push({
          id: emp.id,
          employee_number: emp.EmployeeNumber,
          full_name: emp.FullName,
          department: emp.Department || 'Technology',
          designation: emp.Designation || 'Software Engineer',
          payment_mode: 'Bank Transfer',
          bank_name: bName,
          account_number: emp.account_number || '',
          ifsc_code: emp.ifsc_code || '',
          net_payable: netPay,
          payment_status: isPaid ? 'PAID' : 'NOT PAID'
        });

        if (!bankSummaryMap.has(bName)) {
          bankSummaryMap.set(bName, { name: bName, amount: 0, employees: 0 });
        }
        const entry = bankSummaryMap.get(bName);
        entry.amount += netPay;
        entry.employees += 1;
      }
    });

    const bankSummary = Array.from(bankSummaryMap.values()).sort((a, b) => a.name.localeCompare(b.name));

    res.json({
      success: true,
      data: {
        month: monthInput,
        monthLabel: `Employee Payables - ${monthLabel}`,
        runId: currentRun?.id || null,
        isPaid,
        status: isPaid ? 'PAID' : 'NOT PAID',
        totals: {
          salariesToBePaid: totalSalaries,
          bankTransfer: bankTransferTotal,
          cashPayment: cashTotal,
          chequePayment: chequeTotal,
          totalEmployees: employees.length,
          batchedEmployeesCount: batchedEmployees.length,
          nonBatchedEmployeesCount: nonBatchedEmployees.length
        },
        corporateBank: {
          bankName: 'State Bank of India',
          accountNumber: '42311146195',
          ifscCode: 'SBIN0030434'
        },
        batchDetails: {
          title: 'Default Batch for Bank Transfer',
          subtitle: 'Default Batch for Salary',
          totalAmount: bankTransferTotal,
          employeesCount: batchedEmployees.length,
          status: isPaid ? 'PAID' : 'NOT PAID'
        },
        bankSummary,
        batchedEmployees,
        nonBatchedEmployees
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  } finally {
    if (c) c.end();
  }
}

async function markPaymentBatchPaid(req, res) {
  let c;
  try {
    const { month, runId } = req.body || {};
    c = await db();

    if (runId) {
      await c.query("UPDATE payroll_runs SET status = 'PAID' WHERE id = ?", [runId]);
      try {
        await c.query("UPDATE payroll_payouts SET status = 'COMPLETED', paid_at = NOW() WHERE run_id = ?", [runId]);
      } catch (_) { }
    } else if (month) {
      const parsed = parseMonthInput(month);
      if (parsed) {
        await c.query(`
          UPDATE payroll_runs r
          JOIN payroll_cycles cy ON cy.id = r.cycle_id
          SET r.status = 'PAID'
          WHERE cy.year = ? AND cy.month = ?
        `, [parsed.year, parsed.month]);
      }
    }

    res.json({ success: true, message: 'Payment batch successfully marked as paid.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  } finally {
    if (c) c.end();
  }
}

async function exportTransferStatement(req, res) {
  let c;
  try {
    const monthInput = req.query.month || new Date().toISOString().substring(0, 7);
    const format = (req.query.format || 'excel').toLowerCase();
    const filterBank = req.query.bank ? req.query.bank.trim() : null;

    const parsed = parseMonthInput(monthInput) || { year: new Date().getFullYear(), month: new Date().getMonth() + 1 };
    const { year, month } = parsed;

    c = await db();

    // 1. Fetch structure compositions for contract net pay calculation fallback
    const [compositions] = await c.query(`
      SELECT sc.*, 
             COALESCE(mc.code, lc.code) AS component_code,
             COALESCE(mc.name, lc.name) AS component_name,
             COALESCE(mc.component_type, lc.component_type) AS component_type,
             COALESCE(mc.calculation_type, lc.calculation_type) AS calculation_type,
             COALESCE(mc.value, lc.value) AS default_value,
             COALESCE(mc.percentage_of_code, lc.percentage_of_code) AS percentage_of_code,
             COALESCE(mc.sequence, lc.sequence) AS sequence
      FROM structure_composition sc
      LEFT JOIN salary_master_components mc ON mc.component_id = sc.master_component_id
      LEFT JOIN salary_components lc ON lc.id = sc.component_id
    `);
    const compMap = {};
    (compositions || []).forEach(comp => {
      if (!compMap[comp.template_id]) compMap[comp.template_id] = [];
      compMap[comp.template_id].push(comp);
    });

    // 2. Fetch Dry Run calculation for 100% exact alignment with Preview — Dry Run stage
    const dryRun = await calculateDryRunFinancials(c, year, month);
    const dryRunMap = new Map();
    if (dryRun && dryRun.allCalculated) {
      dryRun.allCalculated.forEach(item => {
        dryRunMap.set(item.employee_id, item);
        if (item.employee_number) {
          dryRunMap.set(item.employee_number.trim().toLowerCase(), item);
        }
      });
    }

    // 3. Query working employees with valid bank mapping
    let [employees] = await c.query(`
      SELECT e.id, e.EmployeeNumber, e.FullName, e.DepartmentId,
             COALESCE(bd.Department, dept.name, 'Operations') as Department,
             COALESCE(bd.PaymentMode, 'Bank Transfer') as PaymentMode,
             CASE 
                 WHEN bd.Bank IS NOT NULL AND bd.Bank != '' AND bd.Bank != 'N/A' THEN bd.Bank
                 WHEN ba.bank_name IS NOT NULL AND ba.bank_name != '' THEN ba.bank_name
                 ELSE NULL
             END as Bank,
             CASE 
                 WHEN bd.IFSCCode IS NOT NULL AND bd.IFSCCode != '' AND bd.IFSCCode != 'N/A' THEN bd.IFSCCode
                 WHEN ba.ifsc_code IS NOT NULL AND ba.ifsc_code != '' THEN ba.ifsc_code
                 ELSE NULL
             END as IFSCCode,
             CASE 
                 WHEN bd.BankAccountNo IS NOT NULL AND bd.BankAccountNo != '' AND bd.BankAccountNo != 'N/A' THEN bd.BankAccountNo
                 WHEN ba.account_number IS NOT NULL AND ba.account_number != '' THEN ba.account_number
                 ELSE NULL
             END as BankAccountNo,
             COALESCE(NULLIF(e.lpa, 0), NULLIF(esc.annual_ctc, 0), 0) as annual_ctc,
             COALESCE(esc.template_id, 1) as template_id
      FROM employees e
      LEFT JOIN Employee_BankDetails bd ON (bd.employee_id = e.id OR TRIM(LOWER(bd.Empno)) = TRIM(LOWER(e.EmployeeNumber)))
      LEFT JOIN departments dept ON dept.id = e.DepartmentId
      LEFT JOIN employee_salary_contracts esc ON esc.employee_id = e.id AND esc.status = 'Active'
      LEFT JOIN employee_bank_accounts ba ON ba.employee_id = e.id AND ba.is_primary = 1
      WHERE e.EmploymentStatus = 'Working'
        AND (bd.PaymentMode IS NULL OR LOWER(bd.PaymentMode) = 'bank transfer')
        AND (
          (bd.Bank IS NOT NULL AND bd.Bank != '' AND bd.Bank != 'N/A' AND bd.BankAccountNo IS NOT NULL AND bd.BankAccountNo != '' AND bd.BankAccountNo != 'N/A')
          OR
          (ba.bank_name IS NOT NULL AND ba.bank_name != '' AND ba.account_number IS NOT NULL AND ba.account_number != '')
        )
      ORDER BY e.id ASC
    `);

    if (filterBank) {
      employees = employees.filter(emp => emp.Bank && emp.Bank.toLowerCase() === filterBank.toLowerCase());
    }

    function formatMonthForBankStatement(mInput) {
      const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      if (!mInput) {
        const d = new Date();
        return `${MONTH_NAMES[d.getMonth()]}, ${d.getFullYear()}`;
      }
      const p = String(mInput).split('-');
      if (p.length >= 2) {
        const y = parseInt(p[0], 10);
        const m = parseInt(p[1], 10);
        if (!isNaN(y) && !isNaN(m) && m >= 1 && m <= 12) {
          return `${MONTH_NAMES[m - 1]}, ${y}`;
        }
      }
      return mInput;
    }

    if (format === 'text') {
      let txt = "RECORD_TYPE|EMP_ID|BENEFICIARY_NAME|ACCOUNT_NO|IFSC_CODE|AMOUNT|REMARKS\n";
      employees.forEach(emp => {
        const dryRunItem = dryRunMap.get(emp.id) || (emp.EmployeeNumber ? dryRunMap.get(emp.EmployeeNumber.trim().toLowerCase()) : null);
        const netPay = dryRunItem ? Number(dryRunItem.total_net_payout !== undefined ? dryRunItem.total_net_payout : (dryRunItem.total_net || 0)) : computeContractNetPay(emp.annual_ctc, emp.template_id, compMap);
        const holdNote = dryRunItem?.is_on_hold ? (dryRunItem.hold_status === 'FULL' ? ' (ON HOLD)' : ` (Hold: INR ${dryRunItem.held_amount})`) : '';
        txt += `PAY|${emp.EmployeeNumber}|${emp.FullName}|${emp.BankAccountNo}|${emp.IFSCCode}|${netPay}|Salary for ${monthInput}${holdNote}\n`;
      });
      res.setHeader('Content-Type', 'text/plain');
      res.setHeader('Content-Disposition', `attachment; filename=Transfer_Statement_${monthInput}.txt`);
      return res.send(txt);
    } else {
      const monthHeaderStr = formatMonthForBankStatement(monthInput);
      const titleText = `Bank Transfer Statement for the month of ${monthHeaderStr}`;
      const currencyText = 'Currency : INR';

      const aoa = [
        [titleText],
        [currencyText],
        [
          'S NO',
          'Empno.',
          'Name',
          'Department',
          'Payment Mode',
          'Bank',
          'IFSCCode',
          'Bank Account No',
          'Payment For',
          'Amount'
        ]
      ];

      employees.forEach((emp, index) => {
        const dryRunItem = dryRunMap.get(emp.id) || (emp.EmployeeNumber ? dryRunMap.get(emp.EmployeeNumber.trim().toLowerCase()) : null);
        const netPay = dryRunItem ? Number(dryRunItem.total_net_payout !== undefined ? dryRunItem.total_net_payout : (dryRunItem.total_net || 0)) : computeContractNetPay(emp.annual_ctc, emp.template_id, compMap);
        const payFor = dryRunItem?.is_on_hold
          ? (dryRunItem.hold_status === 'FULL' ? 'Salary - ON HOLD' : `Salary (INR ${dryRunItem.held_amount} on hold)`)
          : 'Salary';

        aoa.push([
          index + 1,
          emp.EmployeeNumber || `STSS-${emp.id}`,
          emp.FullName || '',
          emp.Department || 'Operations',
          emp.PaymentMode || 'Bank Transfer',
          emp.Bank || '',
          emp.IFSCCode || '',
          emp.BankAccountNo || '',
          payFor,
          netPay
        ]);
      });

      const XLSX = require('xlsx');
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet(aoa);

      ws['!merges'] = [
        { s: { r: 0, c: 0 }, e: { r: 0, c: 9 } },
        { s: { r: 1, c: 0 }, e: { r: 1, c: 9 } }
      ];

      ws['!cols'] = [
        { wch: 8 },  // S NO
        { wch: 15 }, // Empno.
        { wch: 28 }, // Name
        { wch: 24 }, // Department
        { wch: 16 }, // Payment Mode
        { wch: 26 }, // Bank
        { wch: 16 }, // IFSCCode
        { wch: 22 }, // Bank Account No
        { wch: 16 }, // Payment For
        { wch: 16 }  // Amount
      ];

      XLSX.utils.book_append_sheet(wb, ws, 'Bank Transfer Statement');
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename=Transfer_Statement_${monthInput}.xlsx`);
      return res.send(buf);
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  } finally {
    if (c) c.end();
  }
}

async function getPayrollReconciliation(req, res) {
  let c = null;
  try {
    const monthInput = req.query.month || req.body.month;
    const parsed = parseMonthInput(monthInput);
    if (!parsed) return fail(res, 400, 'month required in YYYY-MM format');

    const { year, month } = parsed;
    const sd = `${year}-${String(month).padStart(2, '0')}-01`;
    const lastDay = new Date(year, month, 0).getDate();
    const ed = `${year}-${String(month).padStart(2, '0')}-${lastDay}`;

    c = await db();

    // 1. Find latest run for this month
    const [runs] = await c.query(`
      SELECT r.id as run_id, r.status, COUNT(s.id) as employee_count, SUM(s.gross_earnings) as total_gross
      FROM payroll_runs r
      JOIN payroll_cycles cy ON cy.id = r.cycle_id
      LEFT JOIN payroll_employee_salaries s ON s.run_id = r.id
      WHERE cy.year = ? AND cy.month = ?
      GROUP BY r.id
      ORDER BY r.id DESC LIMIT 1
    `, [year, month]);

    const latestRun = runs[0] || null;

    // 2. All working employees
    const [allEmployees] = await c.query(`
      SELECT e.id, e.EmployeeNumber, e.FullName, e.DateJoined, e.EmploymentStatus,
             e.attendance_policy_id, ap.name as attendance_policy_name,
             d.name as designation, dept.name as department
      FROM employees e
      LEFT JOIN attendance_policies ap ON e.attendance_policy_id = ap.id
      LEFT JOIN designations d ON d.id = e.DesignationId
      LEFT JOIN departments dept ON dept.id = e.DepartmentId
      WHERE e.EmploymentStatus = 'Working'
      ORDER BY e.FullName ASC
    `);

    // 3. Processed employees in run
    let processedEmpIds = new Set();
    if (latestRun) {
      const [salRows] = await c.query(
        'SELECT employee_id FROM payroll_employee_salaries WHERE run_id = ?',
        [latestRun.run_id]
      );
      processedEmpIds = new Set(salRows.map(s => s.employee_id));
    }

    // 4. Attendance counts for period
    const [attPunches] = await c.query(`
      SELECT employee_id, COUNT(DISTINCT attendance_date) as cnt
      FROM attendance
      WHERE attendance_date BETWEEN ? AND ?
      GROUP BY employee_id
    `, [sd, ed]);
    const attMap = {};
    attPunches.forEach(a => { attMap[a.employee_id] = Number(a.cnt); });

    const [bioPunches] = await c.query(`
      SELECT employee_id, COUNT(DISTINCT attendance_date) as cnt
      FROM biometric_daily_attendance
      WHERE attendance_date BETWEEN ? AND ?
      GROUP BY employee_id
    `, [sd, ed]);
    const bioMap = {};
    bioPunches.forEach(b => { bioMap[b.employee_id] = Number(b.cnt); });

    // 5. Salary contracts
    const [allContracts] = await c.query(`
      SELECT esc.*, t.template_name
      FROM employee_salary_contracts esc
      LEFT JOIN salary_structure_templates t ON t.template_id = esc.template_id
    `);
    const contractsByEmp = {};
    allContracts.forEach(esc => {
      if (!contractsByEmp[esc.employee_id]) contractsByEmp[esc.employee_id] = [];
      contractsByEmp[esc.employee_id].push(esc);
    });

    const includedList = [];
    const excludedList = [];

    for (const emp of allEmployees) {
      const isIncludedInRun = processedEmpIds.has(emp.id);
      const dateJoinedStr = emp.DateJoined ? (emp.DateJoined.toISOString ? emp.DateJoined.toISOString().slice(0, 10) : String(emp.DateJoined).slice(0, 10)) : null;
      const webAtt = attMap[emp.id] || 0;
      const bioAtt = bioMap[emp.id] || 0;
      const totalAttDays = Math.max(webAtt, bioAtt);
      const hasPunches = (webAtt > 0 || bioAtt > 0);
      const isNoAttendance = (emp.attendance_policy_name === 'No Attendance');

      const empContracts = contractsByEmp[emp.id] || [];
      const activeContractInMonth = empContracts.find(c =>
        c.status === 'Active' &&
        c.effective_from <= ed &&
        (!c.effective_to || c.effective_to >= sd)
      );
      const supersededCoveringMonth = empContracts.find(c =>
        c.status === 'Superseded' &&
        c.effective_from <= ed &&
        (!c.effective_to || c.effective_to >= sd)
      );
      const futureContract = empContracts.find(c =>
        c.status === 'Active' && c.effective_from > ed
      );

      if (isIncludedInRun) {
        includedList.push({
          id: emp.id,
          employeeNumber: emp.EmployeeNumber,
          fullName: emp.FullName,
          department: emp.department || '—',
          designation: emp.designation || '—',
          dateJoined: dateJoinedStr,
          attendanceDays: totalAttDays,
          templateName: activeContractInMonth?.template_name || 'Standard Package'
        });
      } else {
        let category = 'OTHER';
        let categoryLabel = 'Review Needed';
        let reason = 'Excluded from payroll run';
        let action = 'Review employee records';
        let badgeColor = 'danger';

        if (dateJoinedStr && dateJoinedStr > ed) {
          category = 'FUTURE_JOINER';
          categoryLabel = 'Future Joiner';
          badgeColor = 'primary';
          reason = `Joined on ${dateJoinedStr} (after payroll month).`;
          action = 'No action required — will be included in subsequent month payroll.';
        } else if (!hasPunches && !isNoAttendance && activeContractInMonth) {
          category = 'ZERO_ATTENDANCE';
          categoryLabel = 'Zero Attendance';
          badgeColor = 'warning';
          reason = `0 days of attendance logged in month under ${emp.attendance_policy_name || 'tracking policy'}.`;
          action = 'Verify if employee was on unapproved leave, or update exit date if resigned.';
        } else if (supersededCoveringMonth && !activeContractInMonth && futureContract) {
          category = 'CONTRACT_GAP';
          categoryLabel = 'Contract Gap / Superseded';
          badgeColor = 'warning';
          reason = `Active contract begins ${futureContract.effective_from}; previous contract covering month was marked 'Superseded'.`;
          action = `Adjust contract effective date or set prior contract #${supersededCoveringMonth.contract_id} as Active.`;
        } else if (!activeContractInMonth) {
          category = 'MISSING_CONTRACT';
          categoryLabel = 'No Salary Structure';
          badgeColor = 'danger';
          reason = `No active salary template or contract assigned (LPA ₹0.00).`;
          action = 'Assign a Salary Structure Template under Employee Profile → Compensation.';
        }

        excludedList.push({
          id: emp.id,
          employeeNumber: emp.EmployeeNumber,
          fullName: emp.FullName,
          department: emp.department || '—',
          designation: emp.designation || '—',
          dateJoined: dateJoinedStr,
          attendanceDays: totalAttDays,
          attendancePolicy: emp.attendance_policy_name || 'Standard',
          category,
          categoryLabel,
          badgeColor,
          reason,
          action
        });
      }
    }

    const payload = {
      month: `${year}-${String(month).padStart(2, '0')}`,
      totalWorking: allEmployees.length,
      includedCount: includedList.length,
      excludedCount: excludedList.length,
      readinessPercentage: Math.round((includedList.length / (allEmployees.length || 1)) * 1000) / 10,
      categories: {
        missingContract: excludedList.filter(e => e.category === 'MISSING_CONTRACT').length,
        contractGap: excludedList.filter(e => e.category === 'CONTRACT_GAP').length,
        zeroAttendance: excludedList.filter(e => e.category === 'ZERO_ATTENDANCE').length,
        futureJoiner: excludedList.filter(e => e.category === 'FUTURE_JOINER').length
      },
      excludedEmployees: excludedList,
      includedEmployees: includedList
    };

    return ok(res, payload);
  } catch (err) {
    return fail(res, 500, err.message);
  } finally {
    if (c) c.end();
  }
}

module.exports = {
  previewRun,
  validateRun,
  getPayrollDashboard,
  getEmployeeRunStatus,
  getPayrollReports,
  sendPayrollNotifications,
  lockRun,
  reviewRun,
  markRunPaid,
  lockCycle,
  getTaxProfile,
  putTaxProfile,
  getBankAccount,
  putBankAccount,
  initiatePayout,
  getPayout,
  updatePayoutStatus,
  getPaymentBatches,
  markPaymentBatchPaid,
  exportTransferStatement,
  calculateDryRunFinancials,
  getPayrollReconciliation
};
