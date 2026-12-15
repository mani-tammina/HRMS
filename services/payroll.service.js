const { db } = require('../config/database');

// Simplified payroll engine - Phase-1
// Assumptions (documented in code):
// - Attendance table exists with columns: employee_id, attendance_date, status ('present','absent','leave'), working_hours, work_mode
// - Primary source of truth is employee_salary_contracts + salary_structure_templates + structure_composition
// - salary_structures/salary_components are retained as runtime snapshots and migration fallback
// - Basic statutory rules (PF, TDS) are simplified placeholders and should be replaced with real rules later

function parseFormulaOverride(formulaOrValue) {
  if (formulaOrValue === undefined || formulaOrValue === null) return null;
  const text = String(formulaOrValue).trim();
  if (!text) return null;

  if (/^-?\d+(\.\d+)?$/.test(text)) {
    return {
      // Do not force 'FIXED' here; let it fall back to the base component's calculation_type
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

/**
 * Batch-resolves runtime payroll structures and components for all employees in a run
 * to avoid N+1 queries (INFORMATION_SCHEMA, contracts, templates, snapshots).
 */
async function resolvePayrollStructuresBatch(conn, employeeIds, sd, ed, runBy) {
  const resolvedMap = new Map();
  if (!employeeIds || employeeIds.length === 0) return resolvedMap;

  // 1. Fetch active contracts for all employees in one query (ordered latest first)
  const [contractRows] = await conn.query(
    `SELECT esc.*, t.template_name
     FROM employee_salary_contracts esc
     JOIN salary_structure_templates t ON t.template_id = esc.template_id
     WHERE esc.employee_id IN (?)
       AND esc.effective_from <= ?
       AND (esc.effective_to IS NULL OR esc.effective_to >= ?)
       AND esc.status = 'Active'
     ORDER BY esc.employee_id ASC, esc.effective_from DESC, esc.contract_id DESC`,
    [employeeIds, ed, sd]
  );

  const contractByEmp = new Map();
  const templateIds = new Set();
  for (const row of contractRows) {
    if (!contractByEmp.has(row.employee_id)) {
      contractByEmp.set(row.employee_id, row);
      templateIds.add(row.template_id);
    }
  }
  if (contractByEmp.size === 0) return resolvedMap;

  // 2. Check schema column once and load each distinct template once
  const supportsMasterComponents = await hasMasterCompositionColumn(conn);
  const templateComponentsMap = new Map();
  for (const templateId of templateIds) {
    const compRows = await loadTemplateComponents(conn, templateId, supportsMasterComponents);
    if (compRows.length > 0) {
      templateComponentsMap.set(templateId, compRows.map((row) => {
        const override = parseFormulaOverride(row.formula_or_value);
        return {
          id: row.component_ref_id,
          code: row.code,
          name: row.name,
          component_type: row.component_type,
          calculation_type: (override && override.calculation_type) ? override.calculation_type : row.calculation_type,
          value: override ? override.value : Number(row.value || 0),
          percentage_of_code: (override && override.percentage_of_code) ? override.percentage_of_code : row.percentage_of_code,
          taxable: Number(row.taxable || 0) === 1,
          prorated: Number(row.prorated || 0) === 1,
          sequence: row.sequence,
          formula_or_value: row.formula_or_value
        };
      }));
    }
  }

  // 3. Pre-fetch existing runtime snapshots for all employees with valid templates
  const empIdsWithTemplates = [];
  for (const [empId, contract] of contractByEmp.entries()) {
    if (templateComponentsMap.has(contract.template_id)) {
      empIdsWithTemplates.push(empId);
    }
  }
  if (empIdsWithTemplates.length === 0) return resolvedMap;

  const [existingStructRows] = await conn.query(
    `SELECT * FROM salary_structures
     WHERE employee_id IN (?) AND notes LIKE 'AUTO_TEMPLATE_CONTRACT:%'
     ORDER BY version DESC, id DESC`,
    [empIdsWithTemplates]
  );

  const existingByEmpAndKey = new Map();
  const existingStructIds = [];
  for (const st of existingStructRows) {
    const mapKey = `${st.employee_id}:${st.notes}`;
    if (!existingByEmpAndKey.has(mapKey)) {
      existingByEmpAndKey.set(mapKey, st);
      existingStructIds.push(st.id);
    }
  }

  // 4. Bulk-fetch components for all existing runtime snapshots
  const existingCompsByStructId = new Map();
  if (existingStructIds.length > 0) {
    const [existingCompRows] = await conn.query(
      'SELECT * FROM salary_components WHERE structure_id IN (?) ORDER BY sequence ASC',
      [existingStructIds]
    );
    for (const comp of existingCompRows) {
      if (!existingCompsByStructId.has(comp.structure_id)) {
        existingCompsByStructId.set(comp.structure_id, []);
      }
      existingCompsByStructId.get(comp.structure_id).push(comp);
    }
  }

  // 5. Identify employees needing a new runtime snapshot and fetch their max versions in one query
  const missingEmpIds = [];
  for (const empId of empIdsWithTemplates) {
    const contract = contractByEmp.get(empId);
    const snapshotKey = `AUTO_TEMPLATE_CONTRACT:${contract.contract_id}`;
    const existingStruct = existingByEmpAndKey.get(`${empId}:${snapshotKey}`);
    if (existingStruct) {
      resolvedMap.set(empId, {
        structure: existingStruct,
        components: existingCompsByStructId.get(existingStruct.id) || []
      });
    } else {
      missingEmpIds.push(empId);
    }
  }

  if (missingEmpIds.length > 0) {
    const [verRows] = await conn.query(
      `SELECT employee_id, COALESCE(MAX(version), 0) AS max_version
       FROM salary_structures
       WHERE employee_id IN (?)
       GROUP BY employee_id`,
      [missingEmpIds]
    );
    const maxVerByEmp = new Map();
    for (const vr of verRows) {
      maxVerByEmp.set(vr.employee_id, Number(vr.max_version || 0));
    }

    const newCompInsertRows = [];
    for (const empId of missingEmpIds) {
      const contract = contractByEmp.get(empId);
      const templateComponents = templateComponentsMap.get(contract.template_id);
      const snapshotKey = `AUTO_TEMPLATE_CONTRACT:${contract.contract_id}`;
      const nextVersion = (maxVerByEmp.get(empId) || 0) + 1;
      const structureName = `${contract.template_name || 'Template'} Runtime Snapshot`;
      const ctcAmount = Number(contract.annual_ctc || 0);

      const [ins] = await conn.query(
        `INSERT INTO salary_structures
          (employee_id, structure_name, ctc_amount, effective_from, effective_to, is_active, version, created_by, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [empId, structureName, ctcAmount, contract.effective_from, null, 1, nextVersion, runBy || null, snapshotKey]
      );
      const structureId = ins.insertId;
      const snapshotNotes = `Snapshot from template_id=${contract.template_id}, contract_id=${contract.contract_id}`;

      const builtComponents = [];
      for (const comp of templateComponents) {
        const compRow = {
          structure_id: structureId,
          code: comp.code,
          name: comp.name,
          component_type: comp.component_type,
          calculation_type: comp.calculation_type,
          value: Number(comp.value || 0),
          percentage_of_code: comp.percentage_of_code || null,
          taxable: comp.taxable ? 1 : 0,
          prorated: comp.prorated ? 1 : 0,
          sequence: comp.sequence || 10,
          notes: snapshotNotes
        };
        builtComponents.push(compRow);
        newCompInsertRows.push([
          compRow.structure_id,
          compRow.code,
          compRow.name,
          compRow.component_type,
          compRow.calculation_type,
          compRow.value,
          compRow.percentage_of_code,
          compRow.taxable,
          compRow.prorated,
          compRow.sequence,
          compRow.notes
        ]);
      }

      resolvedMap.set(empId, {
        structure: {
          id: structureId,
          employee_id: empId,
          structure_name: structureName,
          ctc_amount: ctcAmount,
          effective_from: contract.effective_from,
          effective_to: null,
          is_active: 1,
          version: nextVersion,
          created_by: runBy || null,
          notes: snapshotKey
        },
        components: builtComponents
      });
    }

    await bulkInsert(
      conn,
      `INSERT INTO salary_components
        (structure_id, code, name, component_type, calculation_type, value, percentage_of_code, taxable, prorated, sequence, notes)
       VALUES ?`,
      newCompInsertRows
    );
  }

  return resolvedMap;
}

async function ensureRuntimeStructureSnapshot(conn, employeeId, contract, templateName, components, runBy) {
  const snapshotKey = `AUTO_TEMPLATE_CONTRACT:${contract.contract_id}`;
  const [existing] = await conn.query(
    'SELECT * FROM salary_structures WHERE employee_id = ? AND notes = ? ORDER BY version DESC LIMIT 1',
    [employeeId, snapshotKey]
  );

  if (existing.length > 0) {
    const [existingComponents] = await conn.query(
      'SELECT * FROM salary_components WHERE structure_id = ? ORDER BY sequence ASC',
      [existing[0].id]
    );
    return { structure: existing[0], components: existingComponents };
  }

  const [versionRows] = await conn.query(
    'SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM salary_structures WHERE employee_id = ?',
    [employeeId]
  );
  const nextVersion = Number(versionRows[0].next_version || 1);

  const [ins] = await conn.query(
    `INSERT INTO salary_structures
      (employee_id, structure_name, ctc_amount, effective_from, effective_to, is_active, version, created_by, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      employeeId,
      `${templateName || 'Template'} Runtime Snapshot`,
      Number(contract.annual_ctc || 0),
      contract.effective_from,
      null,
      1,
      nextVersion,
      runBy || null,
      snapshotKey
    ]
  );
  const structureId = ins.insertId;

  for (const comp of components) {
    await conn.query(
      `INSERT INTO salary_components
        (structure_id, code, name, component_type, calculation_type, value, percentage_of_code, taxable, prorated, sequence, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        structureId,
        comp.code,
        comp.name,
        comp.component_type,
        comp.calculation_type,
        Number(comp.value || 0),
        comp.percentage_of_code || null,
        comp.taxable ? 1 : 0,
        comp.prorated ? 1 : 0,
        comp.sequence || 10,
        `Snapshot from template_id=${contract.template_id}, contract_id=${contract.contract_id}`
      ]
    );
  }

  const [snapshotRows] = await conn.query('SELECT * FROM salary_structures WHERE id = ?', [structureId]);
  const [snapshotComponents] = await conn.query(
    'SELECT * FROM salary_components WHERE structure_id = ? ORDER BY sequence ASC',
    [structureId]
  );

  return { structure: snapshotRows[0], components: snapshotComponents };
}

async function bulkInsert(conn, sqlPrefix, rows, chunkSize = 500) {
  if (!rows || rows.length === 0) return;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    await conn.query(sqlPrefix, [chunk]);
  }
}

async function hasMasterCompositionColumn(conn) {
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS count
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'structure_composition'
       AND COLUMN_NAME = 'master_component_id'`
  );
  return Number(rows[0].count || 0) > 0;
}

async function loadTemplateComponents(conn, templateId, supportsMasterComponents) {
  const hasMaster = supportsMasterComponents !== undefined
    ? supportsMasterComponents
    : await hasMasterCompositionColumn(conn);

  if (hasMaster) {
    const [rows] = await conn.query(
      `SELECT sc.composition_id, sc.formula_or_value,
              COALESCE(mc.component_id, c.id) AS component_ref_id,
              COALESCE(mc.code, c.code) AS code,
              COALESCE(mc.name, c.name) AS name,
              COALESCE(mc.component_type, c.component_type) AS component_type,
              COALESCE(mc.calculation_type, c.calculation_type) AS calculation_type,
              COALESCE(mc.value, c.value) AS value,
              COALESCE(mc.percentage_of_code, c.percentage_of_code) AS percentage_of_code,
              COALESCE(mc.taxable, c.taxable) AS taxable,
              COALESCE(mc.prorated, c.prorated) AS prorated,
              COALESCE(mc.sequence, c.sequence) AS sequence
       FROM structure_composition sc
       LEFT JOIN salary_master_components mc ON mc.component_id = sc.master_component_id
       LEFT JOIN salary_components c ON c.id = sc.component_id
       WHERE sc.template_id = ?
       ORDER BY COALESCE(mc.sequence, c.sequence, 999) ASC, sc.composition_id ASC`,
      [templateId]
    );
    return rows;
  }

  const [legacyRows] = await conn.query(
    `SELECT sc.composition_id, sc.formula_or_value,
            c.id AS component_ref_id, c.code, c.name, c.component_type, c.calculation_type, c.value, c.percentage_of_code, c.taxable, c.prorated, c.sequence
     FROM structure_composition sc
     JOIN salary_components c ON c.id = sc.component_id
     WHERE sc.template_id = ?
     ORDER BY c.sequence ASC, sc.composition_id ASC`,
    [templateId]
  );
  return legacyRows;
}

async function resolvePayrollStructure(conn, employeeId, sd, ed, runBy, options = {}) {
  const shouldCreateSnapshot = options.createSnapshot !== false;

  const [contracts] = await conn.query(
    `SELECT esc.*, t.template_name
     FROM employee_salary_contracts esc
     JOIN salary_structure_templates t ON t.template_id = esc.template_id
     WHERE esc.employee_id = ?
       AND esc.effective_from <= ?
       AND (esc.effective_to IS NULL OR esc.effective_to >= ?)
       AND esc.status = 'Active'
     ORDER BY esc.effective_from DESC, esc.contract_id DESC
     LIMIT 1`,
    [employeeId, ed, sd]
  );

  if (contracts.length > 0) {
    const contract = contracts[0];
    const compRows = await loadTemplateComponents(conn, contract.template_id);

    if (compRows.length > 0) {
      const templateComponents = compRows.map((row) => {
        const override = parseFormulaOverride(row.formula_or_value);
        return {
          id: row.component_ref_id,
          code: row.code,
          name: row.name,
          component_type: row.component_type,
          calculation_type: (override && override.calculation_type) ? override.calculation_type : row.calculation_type,
          value: override ? override.value : Number(row.value || 0),
          percentage_of_code: (override && override.percentage_of_code) ? override.percentage_of_code : row.percentage_of_code,
          taxable: Number(row.taxable || 0) === 1,
          prorated: Number(row.prorated || 0) === 1,
          sequence: row.sequence,
          formula_or_value: row.formula_or_value
        };
      });

      if (shouldCreateSnapshot) {
        return ensureRuntimeStructureSnapshot(
          conn,
          employeeId,
          contract,
          contract.template_name,
          templateComponents,
          runBy
        );
      }

      return {
        structure: {
          id: null,
          employee_id: employeeId,
          structure_name: `${contract.template_name} (Contract View)`,
          ctc_amount: Number(contract.annual_ctc || 0),
          effective_from: contract.effective_from,
          effective_to: null,
          template_id: contract.template_id,
          contract_id: contract.contract_id,
          source: 'template_contract'
        },
        components: templateComponents
      };
    }
  }

  return null;
}

/**
 * Batch-resolves runtime payroll structures and components for all employees in a run
 * to avoid N+1 queries (INFORMATION_SCHEMA, contracts, templates, snapshots).
 */
async function resolvePayrollStructuresBatch(conn, employeeIds, sd, ed, runBy) {
  const resolvedMap = new Map();
  if (!employeeIds || employeeIds.length === 0) return resolvedMap;

  // 1. Fetch active contracts for all employees in one query (ordered latest first)
  const [contractRows] = await conn.query(
    `SELECT esc.*, t.template_name
     FROM employee_salary_contracts esc
     JOIN salary_structure_templates t ON t.template_id = esc.template_id
     WHERE esc.employee_id IN (?)
       AND esc.effective_from <= ?
       AND (esc.effective_to IS NULL OR esc.effective_to >= ?)
       AND esc.status = 'Active'
     ORDER BY esc.employee_id ASC, esc.effective_from DESC, esc.contract_id DESC`,
    [employeeIds, ed, sd]
  );

  const contractByEmp = new Map();
  const templateIds = new Set();
  for (const row of contractRows) {
    if (!contractByEmp.has(row.employee_id)) {
      contractByEmp.set(row.employee_id, row);
      templateIds.add(row.template_id);
    }
  }
  if (contractByEmp.size === 0) return resolvedMap;

  // 2. Check schema column once and load each distinct template once
  const supportsMasterComponents = await hasMasterCompositionColumn(conn);
  const templateComponentsMap = new Map();
  for (const templateId of templateIds) {
    const compRows = await loadTemplateComponents(conn, templateId, supportsMasterComponents);
    if (compRows.length > 0) {
      templateComponentsMap.set(templateId, compRows.map((row) => {
        const override = parseFormulaOverride(row.formula_or_value);
        return {
          id: row.component_ref_id,
          code: row.code,
          name: row.name,
          component_type: row.component_type,
          calculation_type: (override && override.calculation_type) ? override.calculation_type : row.calculation_type,
          value: override ? override.value : Number(row.value || 0),
          percentage_of_code: (override && override.percentage_of_code) ? override.percentage_of_code : row.percentage_of_code,
          taxable: Number(row.taxable || 0) === 1,
          prorated: Number(row.prorated || 0) === 1,
          sequence: row.sequence,
          formula_or_value: row.formula_or_value
        };
      }));
    }
  }

  // 3. Pre-fetch existing runtime snapshots for all employees with valid templates
  const empIdsWithTemplates = [];
  for (const [empId, contract] of contractByEmp.entries()) {
    if (templateComponentsMap.has(contract.template_id)) {
      empIdsWithTemplates.push(empId);
    }
  }
  if (empIdsWithTemplates.length === 0) return resolvedMap;

  const [existingStructRows] = await conn.query(
    `SELECT * FROM salary_structures
     WHERE employee_id IN (?) AND notes LIKE 'AUTO_TEMPLATE_CONTRACT:%'
     ORDER BY version DESC, id DESC`,
    [empIdsWithTemplates]
  );

  const existingByEmpAndKey = new Map();
  const existingStructIds = [];
  for (const st of existingStructRows) {
    const mapKey = `${st.employee_id}:${st.notes}`;
    if (!existingByEmpAndKey.has(mapKey)) {
      existingByEmpAndKey.set(mapKey, st);
      existingStructIds.push(st.id);
    }
  }

  // 4. Bulk-fetch components for all existing runtime snapshots
  const existingCompsByStructId = new Map();
  if (existingStructIds.length > 0) {
    const [existingCompRows] = await conn.query(
      'SELECT * FROM salary_components WHERE structure_id IN (?) ORDER BY sequence ASC',
      [existingStructIds]
    );
    for (const comp of existingCompRows) {
      if (!existingCompsByStructId.has(comp.structure_id)) {
        existingCompsByStructId.set(comp.structure_id, []);
      }
      existingCompsByStructId.get(comp.structure_id).push(comp);
    }
  }

  // 5. Identify employees needing a new runtime snapshot and fetch their max versions in one query
  const missingEmpIds = [];
  for (const empId of empIdsWithTemplates) {
    const contract = contractByEmp.get(empId);
    const snapshotKey = `AUTO_TEMPLATE_CONTRACT:${contract.contract_id}`;
    const existingStruct = existingByEmpAndKey.get(`${empId}:${snapshotKey}`);
    if (existingStruct) {
      resolvedMap.set(empId, {
        structure: existingStruct,
        components: existingCompsByStructId.get(existingStruct.id) || []
      });
    } else {
      missingEmpIds.push(empId);
    }
  }

  if (missingEmpIds.length > 0) {
    const [verRows] = await conn.query(
      `SELECT employee_id, COALESCE(MAX(version), 0) AS max_version
       FROM salary_structures
       WHERE employee_id IN (?)
       GROUP BY employee_id`,
      [missingEmpIds]
    );
    const maxVerByEmp = new Map();
    for (const vr of verRows) {
      maxVerByEmp.set(vr.employee_id, Number(vr.max_version || 0));
    }

    const newCompInsertRows = [];
    for (const empId of missingEmpIds) {
      const contract = contractByEmp.get(empId);
      const templateComponents = templateComponentsMap.get(contract.template_id);
      const snapshotKey = `AUTO_TEMPLATE_CONTRACT:${contract.contract_id}`;
      const nextVersion = (maxVerByEmp.get(empId) || 0) + 1;
      const structureName = `${contract.template_name || 'Template'} Runtime Snapshot`;
      const ctcAmount = Number(contract.annual_ctc || 0);

      const [ins] = await conn.query(
        `INSERT INTO salary_structures
          (employee_id, structure_name, ctc_amount, effective_from, effective_to, is_active, version, created_by, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [empId, structureName, ctcAmount, contract.effective_from, null, 1, nextVersion, runBy || null, snapshotKey]
      );
      const structureId = ins.insertId;
      const snapshotNotes = `Snapshot from template_id=${contract.template_id}, contract_id=${contract.contract_id}`;

      const builtComponents = [];
      for (const comp of templateComponents) {
        const compRow = {
          structure_id: structureId,
          code: comp.code,
          name: comp.name,
          component_type: comp.component_type,
          calculation_type: comp.calculation_type,
          value: Number(comp.value || 0),
          percentage_of_code: comp.percentage_of_code || null,
          taxable: comp.taxable ? 1 : 0,
          prorated: comp.prorated ? 1 : 0,
          sequence: comp.sequence || 10,
          notes: snapshotNotes
        };
        builtComponents.push(compRow);
        newCompInsertRows.push([
          compRow.structure_id,
          compRow.code,
          compRow.name,
          compRow.component_type,
          compRow.calculation_type,
          compRow.value,
          compRow.percentage_of_code,
          compRow.taxable,
          compRow.prorated,
          compRow.sequence,
          compRow.notes
        ]);
      }

      resolvedMap.set(empId, {
        structure: {
          id: structureId,
          employee_id: empId,
          structure_name: structureName,
          ctc_amount: ctcAmount,
          effective_from: contract.effective_from,
          effective_to: null,
          is_active: 1,
          version: nextVersion,
          created_by: runBy || null,
          notes: snapshotKey
        },
        components: builtComponents
      });
    }

    await bulkInsert(
      conn,
      `INSERT INTO salary_components
        (structure_id, code, name, component_type, calculation_type, value, percentage_of_code, taxable, prorated, sequence, notes)
       VALUES ?`,
      newCompInsertRows
    );
  }

  return resolvedMap;
}

async function runPayroll(year, month, runBy = null) {
  const conn = await db.getConnection();
  await conn.beginTransaction();
  try {
    const sd = `${year}-${String(month).padStart(2, '0')}-01`;
    const lastDay = new Date(year, month, 0).getDate();
    const ed = `${year}-${String(month).padStart(2, '0')}-${lastDay}`;

    // Create or get payroll cycle
    const [existing] = await conn.query(
      'SELECT * FROM payroll_cycles WHERE year = ? AND month = ? LIMIT 1',
      [year, month]
    );
    let cycleId;
    if (existing.length === 0) {
      const [ins] = await conn.query(
        'INSERT INTO payroll_cycles (year, month, start_date, end_date, status) VALUES (?, ?, ?, ?, ?)',
        [year, month, sd, ed, 'OPEN']
      );
      cycleId = ins.insertId;
    } else {
      cycleId = existing[0].id;
      if (existing[0].status === 'LOCKED' || existing[0].status === 'PROCESSED') {
        throw new Error('Payroll cycle is locked or already processed');
      }
    }

    // Create payroll run (processing)
    const [runRes] = await conn.query(
      'INSERT INTO payroll_runs (cycle_id, run_by, status, started_at) VALUES (?, ?, ?, NOW())',
      [cycleId, runBy, 'PROCESSING']
    );
    const runId = runRes.insertId;

    // 1. Fetch only employees who have clocked in during the period (web or biometric)
    const [employees] = await conn.query(`
      SELECT e.id, e.leave_plan_id, e.FirstName, e.LastName, e.LocationId, e.attendance_policy_id, ap.name as attendance_policy_name,
             e.DateJoined, e.exit_date,
             wop.sunday_off, wop.monday_off, wop.tuesday_off, wop.wednesday_off, 
             wop.thursday_off, wop.friday_off, wop.saturday_off,
             sp.start_time, mlt.threshold_hours as missing_log_threshold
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
      LEFT JOIN weekly_off_policies wop ON e.weekly_off_policy_id = wop.id
      LEFT JOIN shift_policies sp ON e.shift_policy_id = sp.id
      LEFT JOIN missing_log_times mlt ON e.leave_plan_id = mlt.leave_plan_id
      LEFT JOIN attendance_policies ap ON e.attendance_policy_id = ap.id
      WHERE e.EmploymentStatus = 'Working'
        AND (a.employee_id IS NOT NULL OR ap.name = 'No Attendance')
    `, [sd, ed, sd, ed]);

    // 1b. Fetch active holds for this cycle
    const targetYm = `${year}-${String(month).padStart(2, '0')}`;
    let holdsMap = {};
    try {
      const [holds] = await conn.query(
        `SELECT * FROM payroll_salary_holds WHERE payroll_month = ? AND hold_status = 'ON_HOLD'`,
        [targetYm]
      );
      if (holds && holds.length > 0) {
        holds.forEach(h => { holdsMap[h.employee_id] = h; });
      }
    } catch (_) {}

    // 2. Fetch all attendance for the period (both web and biometric)
    const [attendance] = await conn.query(`
      SELECT employee_id, attendance_date, status FROM attendance 
      WHERE attendance_date BETWEEN ? AND ?
      `, [sd, ed]);

    let bioAttendance = [];
    try {
      const [bda] = await conn.query(`
        SELECT employee_id, attendance_date, status FROM biometric_daily_attendance
        WHERE attendance_date BETWEEN ? AND ?
      `, [sd, ed]);
      bioAttendance = bda || [];
    } catch (_) { }

    const attMap = {};
    attendance.forEach(a => {
      if (!attMap[a.employee_id]) attMap[a.employee_id] = {};
      attMap[a.employee_id][new Date(a.attendance_date).toDateString()] = a;
    });

    bioAttendance.forEach(b => {
      if (!attMap[b.employee_id]) attMap[b.employee_id] = {};
      const dStr = new Date(b.attendance_date).toDateString();
      if (!attMap[b.employee_id][dStr]) {
        attMap[b.employee_id][dStr] = {
          employee_id: b.employee_id,
          attendance_date: b.attendance_date,
          status: (b.status === 'half_day' || b.status === 'half-day') ? 'present' : (b.status || 'present')
        };
      }
    });

    // 3. Fetch all approved leaves for the period
    const [allLeaves] = await conn.query(`
      SELECT l.employee_id, l.start_date, l.end_date, lt.type_code, lt.is_paid, l.is_half_day
      FROM leaves l
      INNER JOIN leave_types lt ON l.leave_type_id = lt.id
      WHERE l.status = 'approved' AND(l.start_date <= ? AND l.end_date >= ?)
      `, [ed, sd]);

    const leavesByEmp = {};
    allLeaves.forEach(l => {
      if (!leavesByEmp[l.employee_id]) leavesByEmp[l.employee_id] = [];
      const lStart = new Date(l.start_date);
      lStart.setHours(0, 0, 0, 0);
      const lEnd = new Date(l.end_date);
      lEnd.setHours(0, 0, 0, 0);
      leavesByEmp[l.employee_id].push({
        type_code: l.type_code,
        is_paid: l.is_paid,
        is_half_day: l.is_half_day,
        startMs: lStart.getTime(),
        endMs: lEnd.getTime()
      });
    });

    // 4. Fetch all active holidays for the period
    const [holidaysList] = await conn.query(`
      SELECT holiday_date, holiday_name, location_id, applicable_locations
      FROM holidays
      WHERE is_active = 1 AND holiday_date BETWEEN ? AND ?
      `, [sd, ed]);

    // Pre-parse holidays by date string once instead of parsing JSON inside employee x day loop
    const holidaysByDate = new Map();
    for (const h of (holidaysList || [])) {
      const hDateStr = new Date(h.holiday_date).toDateString();
      let parsedLocs = null;
      const hasAppLocs = h.applicable_locations && h.applicable_locations !== '' && h.applicable_locations !== 'null' && h.applicable_locations !== '[]';
      if (hasAppLocs) {
        try {
          const locs = typeof h.applicable_locations === 'string' ? JSON.parse(h.applicable_locations) : h.applicable_locations;
          if (Array.isArray(locs)) parsedLocs = locs.map(Number);
        } catch (e) {}
      }
      if (!holidaysByDate.has(hDateStr)) holidaysByDate.set(hDateStr, []);
      holidaysByDate.get(hDateStr).push({
        location_id: h.location_id ? Number(h.location_id) : null,
        isGlobal: !h.location_id && !hasAppLocs,
        parsedLocs
      });
    }

    const now = new Date();
    const todayStr = now.toDateString();
    let leavePlanPenaltyMap = new Map();
    try {
      const [spList] = await conn.query('SELECT leave_plan_id, penalty_value FROM leave_plan_penalties');
      (spList || []).forEach(sp => leavePlanPenaltyMap.set(sp.leave_plan_id, Number(sp.penalty_value)));
    } catch (_) { }

    // Pre-compute calendar days for the month once
    const WEEKDAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const daysInMonth = [];
    {
      const curr = new Date(sd);
      const end = new Date(ed);
      while (curr <= end) {
        const dStr = curr.toDateString();
        const check = new Date(curr);
        check.setHours(0, 0, 0, 0);
        daysInMonth.push({
          dStr,
          isToday: dStr === todayStr,
          isFuture: curr > now && dStr !== todayStr,
          weekday: WEEKDAY_NAMES[curr.getDay()],
          dayMs: check.getTime(),
          dayHolidays: holidaysByDate.get(dStr) || null
        });
        curr.setDate(curr.getDate() + 1);
      }
    }

    const workingDaysCount = new Date(year, month, 0).getDate();
    const snapshots = [];

    for (const emp of employees) {
      const penaltyRate = leavePlanPenaltyMap.has(emp.leave_plan_id) ? leavePlanPenaltyMap.get(emp.leave_plan_id) : 1.0;
      let penalty_lop = 0;
      let present_days = 0;
      let penalty_absent_days = 0;
      let regular_absent_days = 0;
      let leave_days = 0;
      let holiday_days = 0;
      let weekend_days = 0;
      let lop_from_leaves = 0;

      const weekOffSet = new Set();
      if (emp.sunday_off) weekOffSet.add('sunday');
      if (emp.monday_off) weekOffSet.add('monday');
      if (emp.tuesday_off) weekOffSet.add('tuesday');
      if (emp.wednesday_off) weekOffSet.add('wednesday');
      if (emp.thursday_off) weekOffSet.add('thursday');
      if (emp.friday_off) weekOffSet.add('friday');
      if (emp.saturday_off) weekOffSet.add('saturday');

      const empAtt = attMap[emp.id] || {};
      const empLeaves = leavesByEmp[emp.id] || [];
      const empLoc = emp.LocationId || emp.location_id ? Number(emp.LocationId || emp.location_id) : null;
      const isNoAttendance = emp.attendance_policy_name === 'No Attendance';

      const toLocalMidnightMs = (val) => {
        if (!val) return null;
        if (val instanceof Date && !isNaN(val.getTime())) {
          return new Date(val.getFullYear(), val.getMonth(), val.getDate()).getTime();
        }
        const m = String(val).match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
        const d = new Date(val);
        return isNaN(d.getTime()) ? null : new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      };
      const dojMs = toLocalMidnightMs(emp.DateJoined);
      const exitMs = toLocalMidnightMs(emp.exit_date);

      for (const day of daysInMonth) {
        // Only check attendance/LOP within the employee's active employment window [DateJoined, exit_date]
        if (dojMs !== null && day.dayMs < dojMs) continue;
        if (exitMs !== null && day.dayMs > exitMs) continue;
        let matchingHoliday = false;
        if (day.dayHolidays) {
          for (const h of day.dayHolidays) {
            if (h.isGlobal || (empLoc && (h.location_id === empLoc || (h.parsedLocs && h.parsedLocs.includes(empLoc))))) {
              matchingHoliday = true;
              break;
            }
          }
        }

        // Leave Check
        let hasTodaysLeave = false;
        for (const l of empLeaves) {
          if (day.dayMs >= l.startMs && day.dayMs <= l.endMs) {
            hasTodaysLeave = true;
            const weight = l.is_half_day ? 0.5 : 1.0;
            leave_days += weight;
            // Treat as LOP if: explicit LOP/UL type code OR the leave type is marked as unpaid (is_paid = 0)
            const isUnpaid = l.type_code === 'LOP' || l.type_code === 'UL' || !l.is_paid;
            if (isUnpaid) lop_from_leaves += weight;
          }
        }

        if (hasTodaysLeave) {
          // Already tallied above
        } else if (matchingHoliday) {
          // Holiday is NOT absent or penalty or regular working day
          holiday_days++;
        } else if (weekOffSet.has(day.weekday)) {
          weekend_days++;
        } else if (empAtt[day.dStr]) {
          const record = empAtt[day.dStr];
          if (record.status === 'present') present_days++;
          else if (record.status === 'half-day') present_days += 0.5;
          else if (record.status === 'penalty') {
            if (!isNoAttendance) {
              penalty_absent_days++;
              penalty_lop += penaltyRate;
            } else {
              present_days++;
            }
          }
          else if (record.status === 'absent') {
            if (!isNoAttendance) regular_absent_days++;
            else present_days++;
          }
        } else if (!day.isFuture && !day.isToday) {
          if (!isNoAttendance) {
            // No log penalty rule
            penalty_absent_days++;
            penalty_lop += penaltyRate;
          } else {
            present_days++;
          }
        }
      }

      const lop_days = (regular_absent_days * 1.0) + penalty_lop + lop_from_leaves;
      const total_absent = regular_absent_days + penalty_absent_days;
      const paid_days = workingDaysCount - lop_days;

      snapshots.push({
        cycle_id: cycleId,
        employee_id: emp.id,
        working_days: workingDaysCount,
        paid_days: paid_days,
        lop_days: lop_days,
        total_present: present_days,
        total_absent: total_absent,
        total_leave: leave_days
      });
    }

    // Clean up existing snapshots for this cycle to ensure a fresh run
    await conn.query('DELETE FROM payroll_attendance_snapshots WHERE cycle_id = ?', [cycleId]);

    // Bulk-insert snapshots (avoids N individual INSERTs + redundant SELECT *)
    const snapshotInsertRows = snapshots.map(s => [
      cycleId, s.employee_id, s.working_days, s.paid_days, s.lop_days, s.total_present, s.total_absent, s.total_leave, now
    ]);
    await bulkInsert(
      conn,
      `INSERT INTO payroll_attendance_snapshots(cycle_id, employee_id, working_days, paid_days, lop_days, total_present, total_absent, total_leave, snapshot_ts) VALUES ?`,
      snapshotInsertRows
    );

    // Batch-resolve salary structures and templates for all employees in the run
    const resolvedStructuresMap = await resolvePayrollStructuresBatch(
      conn,
      snapshots.map(s => s.employee_id),
      sd,
      ed,
      runBy
    );

    let totalEmployeesCount = 0;
    let totalGross = 0.0;
    let totalDeductions = 0.0;
    let totalNet = 0.0;

    const allBreakupInsertRows = [];
    const allTaxInsertRows = [];
    const allPayslipInsertRows = [];

    for (const s of snapshots) {
      const employeeId = s.employee_id;

      // Resolve pay structure from pre-fetched batch map
      const resolved = resolvedStructuresMap.get(employeeId);
      if (!resolved) {
        // No structure - skip payroll for this employee (auditable by logging)
        continue;
      }
      const structure = resolved.structure;
      const components = resolved.components;

      // Helper to find component amount by code (already computed)
      const computed = {};

      // Rule: If Full Month Basic >= 15000, Deductions are NOT pro-rated for LOP
      const basicComp = resolved.components.find(c => c.code === 'BASIC');
      const monthlyCtc = Number(structure.ctc_amount || 0) / 12.0;
      let fullMonthlyBasic = 0;
      if (basicComp) {
         if (basicComp.calculation_type === 'FIXED') fullMonthlyBasic = Number(basicComp.value) / 12.0;
         else fullMonthlyBasic = (monthlyCtc * Number(basicComp.value)) / 100.0;
      }
      const skipDeductionProRata = (Number(s.lop_days) > 0) && fullMonthlyBasic >= 15000;

      // First pass: compute FIXED components and PERCENTAGE-of-CTC placeholders
      let gross = 0.0;
      for (const comp of components) {
        let amount = 0.0;

        if (comp.calculation_type === 'FIXED') {
          // If it's a monthly run, we assume FIXED values in the structure are annual and need to be divided by 12
          // unless they are very small (like PT which is usually monthly). 
          // However, standard HRMS practice for template structures is annual values.
          amount = Number(comp.value) / 12.0;
        } else {
          // PERCENTAGE: if percentage_of_code available and already computed, use that, else percentage of monthly CTC
          const pct = Number(comp.value);
          const isEarning = comp.component_type === 'EARNING';
          if (comp.percentage_of_code) {
            let baseAmt = Number(computed[comp.percentage_of_code] || 0);
            // If it's a Deduction and we skip pro-rata, we need the FULL base value
            if (!isEarning && skipDeductionProRata) {
               // Back-calculate or use a full_computed map if available.
               // For now, if basic exists in the structure, we can calculate its full value.
               // But simpler is to use the pro-rata factor if we know the base was pro-rated.
               const working = Number(s.working_days || 0);
               const paid = Number(s.paid_days || 0);
               if (paid > 0) baseAmt = (baseAmt * working) / paid;
            }
            amount = (baseAmt * pct) / 100.0;
          } else {
            // Apply current factor if no percentage_of_code
            const currentFactor = (isEarning || !skipDeductionProRata) ? (Number(s.paid_days || 0) / Number(s.working_days || 1)) : 1.0;
            amount = (monthlyCtc * currentFactor * pct) / 100.0;
          }
        }

        // Prorate if flagged
        if (comp.prorated) {
          const isEarning = comp.component_type === 'EARNING';
          if (isEarning || !skipDeductionProRata) {
            const working = Number(s.working_days || 0);
            const paid = Number(s.paid_days || 0);
            if (working > 0) amount = (amount * paid) / working;
          }
        }

        computed[comp.code] = amount;
        if (comp.component_type === 'EARNING') gross += amount;
      }

      // Statutory Deductions (Rules provided by USER)
      // 1. PF Calculation
      const fixedPfEmpComp = components.find(c => (c.code.includes('PF') || c.name.includes('PF')) && !c.code.includes('EMPLOYER') && !c.name.includes('Employer') && c.calculation_type === 'FIXED');
      let pfAmountEmp = 0.0;
      if (fixedPfEmpComp && computed[fixedPfEmpComp.code] !== undefined) {
        pfAmountEmp = Number(computed[fixedPfEmpComp.code]);
      } else if (computed['BASIC']) {
        // Rule: If skipDeductionProRata, calculate on FULL basic
        const pfBase = skipDeductionProRata ? fullMonthlyBasic : Number(computed['BASIC']);
        pfAmountEmp = Math.round(pfBase * 0.12);
      }

      const fixedPfErComp = components.find(c => (c.code.includes('EMPLOYER') || c.name.includes('Employer')) && (c.code.includes('PF') || c.name.includes('PF')) && c.calculation_type === 'FIXED');
      let pfAmountEr = pfAmountEmp; // Employer matches
      if (fixedPfErComp && computed[fixedPfErComp.code] !== undefined) {
        pfAmountEr = Number(computed[fixedPfErComp.code]);
      }

      // 2. ESI Calculation (Back-calculated from CTC-basis Gross)
      let esiAmountEmp = 0.0;
      let esiAmountEr = 0.0;
      const ESI_THRESHOLD = 21000;

      // Use full monthly CTC & full-month PF Employer for ESI calculation when LOP applies
      const payableRatio = Number(s.working_days || 0) > 0
        ? Math.max(0, Number(s.paid_days || 0)) / Number(s.working_days)
        : 1;
      const fullPfErForEsi = (Number(s.lop_days) > 0 && payableRatio > 0)
        ? Math.round(pfAmountEr / payableRatio)
        : pfAmountEr;
      const esiGrossBase = (Number(s.lop_days) > 0) ? (monthlyCtc) : gross;

      if (esiGrossBase <= ESI_THRESHOLD) {
        esiAmountEr = Math.ceil((esiGrossBase - fullPfErForEsi) * 3.25 / 103.25);
        esiAmountEmp = Math.ceil((esiGrossBase - fullPfErForEsi - esiAmountEr) * 0.0075);
      }

      // Update computed results to ensure they are picked up in breakups and correctly subtracted
      computed['PF_DEDUCT'] = pfAmountEmp;
      computed['ESI_EE'] = esiAmountEmp;
      computed['ESI_ER'] = esiAmountEr;

      // Sum deductions (ensuring we don't double count if they are already in components)
      let deductions = 0.0;
      for (const comp of components) {
        if (comp.component_type === 'DEDUCTION') {
          // If the component code is one we specifically calculated above, use that value
          if (computed[comp.code] !== undefined) {
            deductions += Number(computed[comp.code]);
          } else {
            deductions += Number(computed[comp.code] || 0);
          }
        }
      }

      // Professional Tax - slab logic
      let ptAmount = 0;
      if (esiGrossBase > 15000) ptAmount = 200;
      computed['PT'] = ptAmount;
      if (!components.find(c => c.code === 'PT' || c.code === 'PROF_TAX' || /prof.*tax/i.test(c.name || ''))) deductions += ptAmount;

      // TDS - only if explicitly configured in components or adjustments
      const tdsComp = components.find(c => c.code === 'TDS');
      const tds = tdsComp ? Number(computed['TDS'] || 0) : 0;
      computed['TDS'] = tds;
      if (tdsComp && !components.find(c => c.code === 'TDS')) deductions += tds;

      const net = gross - deductions;

      // Insert payroll_employee_salaries
      const monthlyGross = Number(structure.ctc_amount || 0) / 12;
      const empNet = Math.max(0, monthlyGross - deductions);
      const [salaryRes] = await conn.query(
        `INSERT INTO payroll_employee_salaries(run_id, cycle_id, employee_id, structure_id, gross_earnings, total_deductions, net_pay, created_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, NOW())`,
        [runId, cycleId, employeeId, structure.id, monthlyGross.toFixed(2), deductions.toFixed(2), empNet.toFixed(2)]
      );
      const employeeSalaryId = salaryRes.insertId;

      // Collect component breakups in memory for bulk insert & payslip JSON
      const breakupsRows = [];
      for (const comp of components) {
        const amt = Number(computed[comp.code] || 0).toFixed(2);
        const taxableFlag = comp.taxable ? 1 : 0;
        const proratedFlag = comp.prorated ? 1 : 0;
        allBreakupInsertRows.push([
          employeeSalaryId, comp.code, comp.name, comp.component_type, amt, taxableFlag, proratedFlag, null
        ]);
        breakupsRows.push({
          component_code: comp.code,
          component_name: comp.name,
          component_type: comp.component_type,
          amount: amt,
          taxable: taxableFlag,
          prorated: proratedFlag
        });
      }

      // Collect PF, ESI, TDS, and PT as payroll_tax_deductions lines in memory for bulk insert & payslip JSON
      const taxLinesRows = [];
      if (pfAmountEmp > 0) {
        const pfStr = pfAmountEmp.toFixed(2);
        allTaxInsertRows.push([employeeSalaryId, 'PF_EMP', 'Employee PF', pfStr, null]);
        taxLinesRows.push({ deduction_code: 'PF_EMP', deduction_name: 'Employee PF', amount: pfStr });
      }
      if (esiAmountEmp > 0) {
        const esiStr = esiAmountEmp.toFixed(2);
        allTaxInsertRows.push([employeeSalaryId, 'ESI_EE', 'Employee ESI', esiStr, null]);
        taxLinesRows.push({ deduction_code: 'ESI_EE', deduction_name: 'Employee ESI', amount: esiStr });
      }
      if (ptAmount > 0) {
        const ptStr = ptAmount.toFixed(2);
        allTaxInsertRows.push([employeeSalaryId, 'PT', 'Professional Tax', ptStr, null]);
        taxLinesRows.push({ deduction_code: 'PT', deduction_name: 'Professional Tax', amount: ptStr });
      }
      if (tds > 0) {
        const tdsStr = tds.toFixed(2);
        allTaxInsertRows.push([employeeSalaryId, 'TDS', 'Income Tax (TDS)', tdsStr, null]);
        taxLinesRows.push({ deduction_code: 'TDS', deduction_name: 'Income Tax (TDS)', amount: tdsStr });
      }

      // User requested to hide Employer components and bundle them into Special Allowance
      let erBundle = 0;
      const finalEarnings = [];
      const finalDeductions = [];
      const finalStatutory = [];

      for (const b of breakupsRows) {
        const isEr = /employer|employeer/i.test(b.component_name) || /_ER$/i.test(b.component_code);
        const isESI_ER = /ESI_ER/i.test(b.component_code || '');
        
        if (isEr) {
          erBundle += Number(b.amount || 0);
          // If it's ESI_ER, we still want to show it as a line item per user request
          if (isESI_ER) {
            if (b.component_type === 'EARNING') finalEarnings.push(b);
            else finalDeductions.push(b);
          }
        } else if (b.component_type === 'EARNING') {
          finalEarnings.push(b);
        } else {
          finalDeductions.push(b);
        }
      }

      for (const t of taxLinesRows) {
        const isEr = /employer|employeer/i.test(t.deduction_name) || /_ER$/i.test(t.deduction_code);
        const isESI_ER = /ESI_ER/i.test(t.deduction_code || '');
        
        if (isEr) {
          erBundle += Number(t.amount || 0);
          if (isESI_ER) finalStatutory.push(t);
        } else {
          finalStatutory.push(t);
        }
      }

      // Add bundle to Special Allowance (subtracting because it's a hidden deduction in this setup)
      let saFound = false;
      for (const e of finalEarnings) {
        if (e.component_code === 'SPECIAL' || /special/i.test(e.component_name)) {
          e.amount = (Number(e.amount) - erBundle).toFixed(2);
          saFound = true;
          break;
        }
      }
      if (!saFound && erBundle > 0) {
        // This case is unlikely if SPECIAL exists, but for safety:
        finalEarnings.push({ component_code: 'SPECIAL', component_name: 'Special Allowance', component_type: 'EARNING', amount: (-erBundle).toFixed(2), taxable: 1, prorated: 1 });
      }

      // Check hold status for employee
      const empHold = holdsMap[employeeId] || null;
      let heldAmount = 0;
      let payoutAmount = Number(net.toFixed(2));
      let isHold = false;
      let holdType = 'NONE';
      if (empHold) {
        isHold = true;
        holdType = (empHold.hold_type || 'FULL').toUpperCase();
        if (holdType === 'CUSTOM') {
          heldAmount = Math.min(payoutAmount, Number(empHold.held_net_amount || empHold.held_gross_amount || 0));
          payoutAmount = Math.max(0, payoutAmount - heldAmount);
        } else {
          heldAmount = payoutAmount;
          payoutAmount = 0;
        }
      }

      const payslip = {
        employee_id: employeeId,
        cycle: { year, month, start: sd, end: ed },
        structure: { id: structure.id, name: structure.structure_name, ctc: Number(structure.ctc_amount) },
        attendance_snapshot: s,
        earnings: finalEarnings,
        component_deductions: finalDeductions,
        statutory_deductions: finalStatutory,
        totals: {
          gross: (Number(gross) - erBundle).toFixed(2),
          deductions: (Number(deductions) - erBundle).toFixed(2),
          net: Number(net.toFixed(2)),
          held_amount: heldAmount,
          payout_amount: payoutAmount
        },
        hold: {
          is_on_hold: isHold,
          hold_type: holdType,
          held_amount: heldAmount,
          payout_amount: payoutAmount,
          reason: empHold ? (empHold.hold_reason || empHold.remarks || '') : null
        }
      };

      allPayslipInsertRows.push([employeeSalaryId, JSON.stringify(payslip), now]);

      totalEmployeesCount += 1;
      const empGross = Number(resolved.structure.ctc_amount || 0) / 12;
      totalGross += empGross;
      totalDeductions += deductions;
      totalNet += (empGross - deductions);
    }

    // Bulk-insert all breakups, tax deductions, and payslips
    await bulkInsert(
      conn,
      `INSERT INTO payroll_salary_breakups(employee_salary_id, component_code, component_name, component_type, amount, taxable, prorated, metadata) VALUES ?`,
      allBreakupInsertRows
    );
    await bulkInsert(
      conn,
      `INSERT INTO payroll_tax_deductions(employee_salary_id, deduction_code, deduction_name, amount, metadata) VALUES ?`,
      allTaxInsertRows
    );
    await bulkInsert(
      conn,
      `INSERT INTO payroll_payslips(employee_salary_id, payslip_json, generated_at) VALUES ?`,
      allPayslipInsertRows
    );

    // Update run totals and mark completed
    await conn.query(
      `UPDATE payroll_runs SET status = ?, total_employees = ?, total_gross = ?, total_deductions = ?, total_net = ?, completed_at = NOW() WHERE id = ? `,
      ['COMPLETED', totalEmployeesCount, totalGross.toFixed(2), totalDeductions.toFixed(2), totalNet.toFixed(2), runId]
    );

    await conn.commit();
    await conn.end();

    return { runId, cycleId, totalEmployees: totalEmployeesCount, totalGross };
  } catch (err) {
    try {
      await conn.rollback();
      await conn.end();
    } catch (e) { }
    throw err;
  }
}

async function getPayslipsForEmployee(employeeId, limit = 20) {
  const c = await db();
  const [rows] = await c.query(
    `SELECT p.id as payslip_id, p.employee_salary_id, p.generated_at, r.cycle_id, r.started_at, r.completed_at
     FROM payroll_payslips p
     JOIN payroll_employee_salaries s ON s.id = p.employee_salary_id
     JOIN payroll_runs r ON r.id = s.run_id
     WHERE s.employee_id = ?
      ORDER BY p.generated_at DESC
    LIMIT ? `,
    [employeeId, limit]
  );
  c.end();
  return rows;
}

async function getPayslipDetail(employeeId, year, month) {
  const c = await db();
  const [rows] = await c.query(
    `SELECT p.payslip_json
     FROM payroll_payslips p
     JOIN payroll_employee_salaries s ON s.id = p.employee_salary_id
     JOIN payroll_runs r ON r.id = s.run_id
     JOIN payroll_cycles c ON c.id = r.cycle_id
     WHERE s.employee_id = ? AND c.year = ? AND c.month = ?
      ORDER BY p.generated_at DESC
     LIMIT 1`,
    [employeeId, year, month]
  );
  c.end();
  if (rows.length === 0) return null;
  return rows[0].payslip_json;
}

async function getSalaryStructureForEmployee(employeeId, options = {}) {
  const c = await db();
  const refDate = options.date || new Date().toLocaleDateString('en-CA'); // en-CA gives YYYY-MM-DD
  const resolved = await resolvePayrollStructure(c, employeeId, refDate, refDate, null, { createSnapshot: false });
  if (!resolved) {
    c.end();
    return null;
  }
  c.end();

  const { structure, components } = resolved;
  const isMonthly = options.monthly === true;
  const divisor = isMonthly ? 12.0 : 1.0;
  const ctc = Number(structure.ctc_amount || 0) / divisor;
  const computed = {};

  // Sort by sequence to handle percentages of other components correctly
  const sorted = [...components].sort((a, b) => (a.sequence || 0) - (b.sequence || 0));

  const processedComponents = sorted.map(comp => {
    let amount = Number(comp.value || 0) / divisor;
    if (comp.calculation_type === 'PERCENTAGE') {
      const pct = Number(comp.value || 0);
      if (comp.percentage_of_code) {
        const baseAmt = Number(computed[comp.percentage_of_code] || 0);
        amount = (baseAmt * pct) / 100.0;
      } else {
        amount = (ctc * pct) / 100.0;
      }
    }
    // Round to 2 decimal places for clean response
    amount = Math.round(amount * 100) / 100;
    computed[comp.code] = amount;
    return { ...comp, value: amount };
  });

  return { structure, components: processedComponents };
}

async function getPayrollAttendanceImpact(year, month, employeeId) {
  const startDate = `${ year } -${ String(month).padStart(2, '0') }-01`;
  const lastDay = new Date(year, month, 0).getDate();
  const endDate = `${ year } -${ String(month).padStart(2, '0') } -${ lastDay } `;
  const c = await db();
  const [rows] = await c.query(
    `SELECT employee_id, COUNT(*) as working_days,
      SUM(CASE WHEN status = 'present' OR status = 'late' THEN 1 WHEN status = 'half-day' OR status = 'half_day' THEN 0.5 ELSE 0 END) as present_days,
      SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) as absent_days,
      SUM(CASE WHEN status = 'on-leave' OR status = 'leave' THEN 1 ELSE 0 END) as leave_days
      FROM(
        SELECT employee_id, attendance_date, status FROM attendance WHERE attendance_date BETWEEN ? AND ? AND employee_id = ?
          UNION
       SELECT employee_id, attendance_date, status FROM biometric_daily_attendance WHERE attendance_date BETWEEN ? AND ? AND employee_id = ?
     ) combined_att
     GROUP BY employee_id`,
    [startDate, endDate, employeeId, startDate, endDate, employeeId]
  );
  c.end();
  return rows[0] || { employee_id: employeeId, working_days: 0, present_days: 0, absent_days: 0, leave_days: 0 };
}

async function exportPayrollRun(runId) {
  const XLSX = require('xlsx');
  const c = await db();
  try {
    const [rows] = await c.query(
      `SELECT e.EmployeeNumber, e.FullName, d.name as Designation, dept.name as Department,
      p.payslip_json
       FROM payroll_employee_salaries s
       JOIN employees e ON e.id = s.employee_id
       LEFT JOIN designations d ON d.id = e.DesignationId
       LEFT JOIN departments dept ON dept.id = e.DepartmentId
       JOIN payroll_payslips p ON p.employee_salary_id = s.id
       WHERE s.run_id = ? `,
      [runId]
    );

    const data = rows.map(r => {
      const ps = typeof r.payslip_json === 'string' ? JSON.parse(r.payslip_json) : r.payslip_json;
      const annualCtc = ps.structure?.ctc || 0;
      return {
        'Employee Number': r.EmployeeNumber,
        'Full Name': r.FullName,
        'Designation': r.Designation,
        'Department': r.Department,
        'Salary Template': ps.structure?.name || 'N/A',
        'Annual CTC': annualCtc,
        'Monthly Gross': (annualCtc / 12).toFixed(2)
      };
    });

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.json_to_sheet(data);
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Payroll Export');
    const buf = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    return buf;
  } finally {
    c.end();
  }
}

module.exports = {
  runPayroll,
  getPayslipsForEmployee,
  getPayslipDetail,
  getSalaryStructureForEmployee,
  getPayrollAttendanceImpact,
  exportPayrollRun
};
