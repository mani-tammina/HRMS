/**
 * Shared Professional Tax (Andhra Pradesh) slab helpers based strictly on Annual Gross CTC.
 */

export function isProfTaxCodeOrName(code?: string, name?: string): boolean {
  const c = (code || '').toUpperCase();
  const n = (name || '').toUpperCase();
  return (
    c === 'PROF_TAX' ||
    c === 'PT' ||
    c === 'PROFESSIONAL_TAX' ||
    n.includes('PROFESSIONAL TAX')
  );
}

/** Returns Annual Professional Tax (₹0 / ₹1,800 / ₹2,400) based on Annual Gross CTC. */
export function getAnnualProfTaxFromCtc(annualCtc: number): number {
  const ctc = Number(annualCtc) || 0;
  if (ctc <= 180000) return 0;
  if (ctc <= 240000) return 1800; // ₹150/month
  return 2400; // ₹200/month
}

/** Returns Monthly Professional Tax (₹0 / ₹150 / ₹200) based on Annual Gross CTC. */
export function getMonthlyProfTaxFromCtc(annualCtc: number): number {
  return Math.round(getAnnualProfTaxFromCtc(annualCtc) / 12);
}

/** Returns Monthly Professional Tax (₹0 / ₹150 / ₹200) based on Monthly Remuneration Amount. */
export function getMonthlyProfTaxFromRemuneration(monthlyRemuneration: number): number {
  const amount = Number(monthlyRemuneration) || 0;
  if (amount <= 15000) return 0;
  if (amount <= 20000) return 150;
  return 200;
}

export function isEmployerPfCodeOrName(code?: string, name?: string): boolean {
  const c = (code || '').toUpperCase();
  const n = (name || '').toUpperCase();
  return c === 'PF_ER' || (c.includes('PF') && (c.includes('EMPLOYER') || c.includes('_ER') || n.includes('EMPLOYER')));
}

export function isEsiEmployerCodeOrName(code?: string, name?: string): boolean {
  const c = (code || '').toUpperCase();
  const n = (name || '').toUpperCase();
  return c === 'ESI_ER' || (c.includes('ESI') && (c.includes('EMPLOYER') || c.includes('_ER') || n.includes('EMPLOYER')));
}

export function isEsiEmployeeCodeOrName(code?: string, name?: string): boolean {
  const c = (code || '').toUpperCase();
  return c === 'ESI_EE' || (c.includes('ESI') && !isEsiEmployerCodeOrName(code, name));
}

/** Returns Monthly Employer ESI (rounded up) from monthly CTC and monthly Employer PF. */
export function getMonthlyEsiEmployer(monthlyCtc: number, monthlyPfEmployer: number): number {
  const derivedGross = Math.max(0, monthlyCtc - monthlyPfEmployer) / 1.0325;
  return Math.ceil((derivedGross * 3.25) / 100);
}

/** Returns Monthly Employee ESI (rounded up) from monthly CTC, monthly Employer PF, and monthly Employer ESI. */
export function getMonthlyEsiEmployee(
  monthlyCtc: number,
  monthlyPfEmployer: number,
  monthlyEsiEmployer: number
): number {
  const esiBase = Math.max(0, monthlyCtc - monthlyPfEmployer - monthlyEsiEmployer);
  return Math.ceil((esiBase * 0.75) / 100);
}

/**
 * Overrides each preview employee's Professional Tax (from prorated Monthly Remuneration Amount),
 * ESI_ER, and ESI_EE (from Annual CTC) and adjusts total_deductions / total_net / total_net_payout accordingly.
 */
export function applyAnnualCtcProfTaxToPreview(employees: any[]): any[] {
  if (!Array.isArray(employees)) return [];
  return employees.map(emp => {
    const annualCtc = Number(emp.annual_ctc || 0);
    const hasMonthlyGross = emp.monthly_gross !== undefined && emp.monthly_gross !== null;
    const monthlyRemuneration = getProratedRemunerationAmount(emp);
    if (!annualCtc && !hasMonthlyGross) return emp;

    const monthlyCtc = annualCtc / 12;
    const monthlyPt = hasMonthlyGross
      ? getMonthlyProfTaxFromRemuneration(monthlyRemuneration)
      : getMonthlyProfTaxFromCtc(annualCtc);
    const comps = Array.isArray(emp.components) ? [...emp.components] : [];

    // 1. Professional Tax
    const ptIndex = comps.findIndex((c: any) => isProfTaxCodeOrName(c.code, c.name));
    const prevPt = Number(
      emp.professional_tax !== undefined
        ? emp.professional_tax
        : ptIndex >= 0
          ? comps[ptIndex].amount
          : 0
    ) || 0;

    if (ptIndex >= 0) {
      comps[ptIndex] = { ...comps[ptIndex], amount: monthlyPt };
    }

    // 2. ESI Employer & Employee
    const esiErIndex = comps.findIndex((c: any) => isEsiEmployerCodeOrName(c.code, c.name));
    const esiEeIndex = comps.findIndex((c: any) => isEsiEmployeeCodeOrName(c.code, c.name));
    const prevEsiEr = Number(
      emp.esi_employer !== undefined && emp.esi_employer !== null
        ? emp.esi_employer
        : esiErIndex >= 0
          ? comps[esiErIndex].amount
          : 0
    ) || 0;
    const prevEsiEe = Number(
      emp.esi_employee !== undefined && emp.esi_employee !== null
        ? emp.esi_employee
        : esiEeIndex >= 0
          ? comps[esiEeIndex].amount
          : 0
    ) || 0;

    const calDays = Number(emp.calendar_days) || 0;
    const paidDays =
      emp.paid_days !== undefined && emp.paid_days !== null
        ? Number(emp.paid_days)
        : emp.lop_days !== undefined && emp.lop_days !== null && calDays > 0
          ? Math.max(0, calDays - Number(emp.lop_days))
          : calDays;
    const prorationFactor = calDays > 0 && paidDays < calDays ? Math.max(0, paidDays) / calDays : 1;

    let nextEsiEr = prevEsiEr;
    let nextEsiEe = prevEsiEe;
    let fullMonthlyEsiEr = prevEsiEr;
    const hasEsiField =
      esiErIndex >= 0 ||
      esiEeIndex >= 0 ||
      emp.esi_employer !== undefined ||
      emp.esi_employee !== undefined;

    if (hasEsiField && (prevEsiEr > 0 || prevEsiEe > 0 || monthlyCtc <= 22000)) {
      if (prorationFactor <= 0) {
        nextEsiEr = 0;
        nextEsiEe = 0;
        fullMonthlyEsiEr = 0;
      } else {
        const pfErComp = comps.find((c: any) => isEmployerPfCodeOrName(c.code, c.name));

        const monthlyPfEr = Number(
          emp.pf_employer !== undefined && emp.pf_employer !== null && emp.pf_employer !== 0
            ? emp.pf_employer
            : pfErComp
              ? pfErComp.amount
              : (emp.pf_employee || 0)
        ) || 0;

        const fullMonthlyPfEr = prorationFactor < 1
          ? Math.round(monthlyPfEr / prorationFactor)
          : monthlyPfEr;
        fullMonthlyEsiEr = getMonthlyEsiEmployer(monthlyCtc, fullMonthlyPfEr);
        const fullMonthlyEsiEe = getMonthlyEsiEmployee(monthlyCtc, fullMonthlyPfEr, fullMonthlyEsiEr);

        nextEsiEr = prorationFactor < 1
          ? Math.ceil(fullMonthlyEsiEr * prorationFactor)
          : fullMonthlyEsiEr;
        nextEsiEe = prorationFactor < 1
          ? Math.ceil(fullMonthlyEsiEe * prorationFactor)
          : fullMonthlyEsiEe;
      }

      if (esiErIndex >= 0) {
        comps[esiErIndex] = { ...comps[esiErIndex], amount: nextEsiEr };
      }
      if (esiEeIndex >= 0) {
        comps[esiEeIndex] = { ...comps[esiEeIndex], amount: nextEsiEe };
      }
    }

    const isSpecialAllowance = (code?: string, name?: string) => {
      const c = (code || '').toUpperCase();
      const n = (name || '').toUpperCase();
      return c === 'SPECIAL' || c === 'SA' || c === 'SPECIAL_ALLOWANCE' || n.includes('SPECIAL ALLOWANCE');
    };

    const saIndex = comps.findIndex((c: any) => isSpecialAllowance(c.code, c.name));
    let saDelta = 0;
    if (saIndex >= 0 && prorationFactor > 0) {
      // Do not add LOP/proration reductions on Employer ESI back into Special Allowance
      const effectivePrevEsiEr =
        prorationFactor < 1 && Math.abs(prevEsiEr - fullMonthlyEsiEr) <= Math.abs(prevEsiEr - nextEsiEr)
          ? Math.ceil(prevEsiEr * prorationFactor)
          : prevEsiEr;
      saDelta = Math.round(effectivePrevEsiEr - nextEsiEr);
    }

    if (saIndex >= 0 && saDelta !== 0) {
      comps[saIndex] = { ...comps[saIndex], amount: Math.max(0, (Number(comps[saIndex].amount) || 0) + saDelta) };
    }

    const deductionDelta = (monthlyPt - prevPt) + (nextEsiEe - prevEsiEe);
    const updatedEarnings = (Number(emp.total_earnings) || 0) + saDelta;
    const updatedDeductions = Math.max(0, (Number(emp.total_deductions) || 0) + deductionDelta);
    const updatedNet = (Number(emp.total_net) || 0) + saDelta - deductionDelta;
    const updatedPayout =
      emp.total_net_payout !== undefined
        ? (Number(emp.total_net_payout) || 0) + saDelta - deductionDelta
        : undefined;

    return {
      ...emp,
      professional_tax: monthlyPt,
      ...(emp.esi_employer !== undefined ? { esi_employer: nextEsiEr } : {}),
      ...(emp.esi_employee !== undefined ? { esi_employee: nextEsiEe } : {}),
      components: comps,
      total_earnings: updatedEarnings,
      total_deductions: updatedDeductions,
      total_net: updatedNet,
      ...(updatedPayout !== undefined ? { total_net_payout: updatedPayout } : {})
    };
  });
}

/**
 * Parses a Date of Joining value in YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, or ISO format.
 */
export function parseDateOfJoining(doj: any): { year: number; month: number; day: number } | null {
  if (!doj) return null;
  const raw = String(doj).trim();
  if (!raw) return null;

  const isoMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    return {
      year: parseInt(isoMatch[1], 10),
      month: parseInt(isoMatch[2], 10),
      day: parseInt(isoMatch[3], 10)
    };
  }

  const dmyMatch = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmyMatch) {
    return {
      day: parseInt(dmyMatch[1], 10),
      month: parseInt(dmyMatch[2], 10),
      year: parseInt(dmyMatch[3], 10)
    };
  }

  const parsed = new Date(raw);
  if (!isNaN(parsed.getTime())) {
    return {
      year: parsed.getFullYear(),
      month: parsed.getMonth() + 1,
      day: parsed.getDate()
    };
  }
  return null;
}

/**
 * Returns eligible payable calendar days for a given (year, month) considering both
 * Date of Joining (inclusive) and Exit / Last Working Day (inclusive).
 * - DOJ 23/10/2026 in Oct 2026 (31 days) -> (31 - 23) + 1 = 9 days.
 * - Exit 23/10/2026 in Oct 2026 (31 days) -> (23 - 1) + 1 = 23 days.
 */
export function getEligiblePayableDaysForEmployee(
  doj: any,
  exitDate: any,
  year: number,
  month: number
): number | null {
  if (!year || !month) return null;
  const parsedDoj = parseDateOfJoining(doj);
  const parsedExit = parseDateOfJoining(exitDate);
  if (!parsedDoj && !parsedExit) return null;

  const calendarDays = new Date(year, month, 0).getDate();
  let startDay = 1;
  let endDay = calendarDays;

  if (parsedDoj) {
    if (parsedDoj.year > year || (parsedDoj.year === year && parsedDoj.month > month)) {
      return 0;
    }
    if (parsedDoj.year === year && parsedDoj.month === month) {
      startDay = Math.max(1, parsedDoj.day);
    }
  }

  if (parsedExit) {
    if (parsedExit.year < year || (parsedExit.year === year && parsedExit.month < month)) {
      return 0;
    }
    if (parsedExit.year === year && parsedExit.month === month) {
      endDay = Math.min(calendarDays, parsedExit.day);
    }
  }

  return Math.max(0, endDay - startDay + 1);
}

/**
 * Returns the full (unprorated) Monthly CTC (`annual_ctc / 12`), falling back to `monthly_gross`.
 */
export function getMonthlyCtcAmount(emp: any): number {
  const annualCtc = Number(emp?.annual_ctc || 0);
  if (annualCtc > 0) {
    return Math.round((annualCtc / 12) * 100) / 100;
  }
  const baseMonthlyGross = Number(emp?.monthly_gross || 0);
  return baseMonthlyGross > 0 ? Math.round(baseMonthlyGross * 100) / 100 : 0;
}

/**
 * Calculates the month's Remuneration Amount prorated by Days Payable (`paid_days / calendar_days`).
 */
export function getProratedRemunerationAmount(emp: any): number {
  const baseMonthlyGross = Number(emp?.monthly_gross || 0);
  const calDays = Number(emp?.calendar_days || 30);
  const paidDays =
    emp?.paid_days !== undefined && emp?.paid_days !== null
      ? Number(emp.paid_days)
      : calDays;

  if (calDays <= 0 || paidDays <= 0 || baseMonthlyGross <= 0) {
    return 0;
  }

  return Math.round(baseMonthlyGross * (paidDays / calDays) * 100) / 100;
}

/**
 * Returns working days for a preview employee, falling back to calendar days.
 */
export function getWorkingDays(emp: any): number {
  if (emp?.working_days !== undefined && emp?.working_days !== null) {
    return Number(emp.working_days) || 0;
  }
  return Number(emp?.calendar_days || 0);
}

/**
 * Returns eligible payable calendar days for a given (year, month) from Date of Joining onwards (inclusive).
 * Example: DOJ 23/10/2026 in Oct 2026 (31 days) -> (31 - 23) + 1 = 9 days.
 */
export function getEligiblePayableDaysFromDoj(doj: any, year: number, month: number): number | null {
  return getEligiblePayableDaysForEmployee(doj, null, year, month);
}

/**
 * Caps paid_days and prorates earnings for employees who joined or exited mid-month
 * (DOJ onwards and/or up to Last Working Day inclusive) when the backend preview
 * has not already capped paid_days to eligible days.
 */
export function applyDojProrationToPreview(employees: any[], year: number, month: number): any[] {
  if (!Array.isArray(employees) || !year || !month) return Array.isArray(employees) ? employees : [];

  const fallbackCalDays = new Date(year, month, 0).getDate();

  return employees.map(emp => {
    const doj = emp.date_of_joining || emp.DateJoined || emp.joining_date || emp.raw_date_of_joining;
    const exitDate =
      emp.last_working_day || emp.LastWorkingDay || emp.exit_date || emp.relieving_date || emp.date_of_exit;
    const eligibleDays = getEligiblePayableDaysForEmployee(doj, exitDate, year, month);
    if (eligibleDays === null) return emp;

    const calDays = Number(emp.calendar_days) || fallbackCalDays;
    const currentPaidDays =
      emp.paid_days !== undefined && emp.paid_days !== null ? Number(emp.paid_days) : calDays;

    if (currentPaidDays <= eligibleDays) {
      const cappedLop = Math.max(0, eligibleDays - currentPaidDays);
      return Number(emp.lop_days || 0) !== cappedLop ? { ...emp, lop_days: cappedLop } : emp;
    }

    const newPaidDays = eligibleDays === 0 ? 0 : Math.min(currentPaidDays, eligibleDays);
    const ratio = currentPaidDays > 0 ? newPaidDays / currentPaidDays : 0;

    const isPfComponent = (c: any) => {
      const label = `${c?.code || ''} ${c?.name || ''}`;
      return /\b(pf|provident)\b/i.test(label) || /_PF\b|\bPF_/i.test(c?.code || '');
    };

    const isNonEarning = (c: any) => {
      const t = (c?.type || '').toLowerCase();
      const label = `${c?.code || ''} ${c?.name || ''}`;
      return (
        t === 'deduction' ||
        t === 'contribution' ||
        isProfTaxCodeOrName(c?.code, c?.name) ||
        /\b(esi|tds|income tax|lwf)\b/i.test(label)
      );
    };

    const comps = Array.isArray(emp.components)
      ? emp.components.map((c: any) => {
        if (newPaidDays === 0) {
          return { ...c, amount: 0 };
        }
        if (isPfComponent(c)) {
          return { ...c, amount: Math.round((Number(c.amount) || 0) * ratio) };
        }
        if (isNonEarning(c)) {
          return c;
        }
        return { ...c, amount: Math.round((Number(c.amount) || 0) * ratio) };
      })
      : emp.components;

    const prevEarnings = Number(emp.total_earnings) || 0;
    const updatedEarnings = newPaidDays === 0 ? 0 : Math.round(prevEarnings * ratio);
    const earningsDelta = updatedEarnings - prevEarnings;

    const prevPfEmp = Number(emp.pf_employee) || 0;
    const nextPfEmp = newPaidDays === 0 ? 0 : Math.round(prevPfEmp * ratio);
    const prevPfEr = Number(emp.pf_employer) || 0;
    const nextPfEr = newPaidDays === 0 ? 0 : Math.round(prevPfEr * ratio);
    const pfEmpDelta = nextPfEmp - prevPfEmp;

    const updatedDeductions =
      newPaidDays === 0 ? 0 : Math.max(0, (Number(emp.total_deductions) || 0) + pfEmpDelta);
    const updatedNet =
      newPaidDays === 0 ? 0 : Math.max(0, (Number(emp.total_net) || 0) + earningsDelta - pfEmpDelta);
    const updatedPayout =
      emp.total_net_payout !== undefined
        ? newPaidDays === 0
          ? 0
          : Math.max(0, (Number(emp.total_net_payout) || 0) + earningsDelta - pfEmpDelta)
        : undefined;

    return {
      ...emp,
      paid_days: newPaidDays,
      ...(emp.present_days !== undefined && Number(emp.present_days) > newPaidDays
        ? { present_days: newPaidDays }
        : {}),
      lop_days: Math.max(0, eligibleDays - newPaidDays),
      components: comps,
      total_earnings: updatedEarnings,
      total_deductions: updatedDeductions,
      ...(emp.pf_employee !== undefined ? { pf_employee: nextPfEmp } : {}),
      ...(emp.pf_employer !== undefined ? { pf_employer: nextPfEr } : {}),
      ...(newPaidDays === 0
        ? {
          esi_employee: 0,
          esi_employer: 0,
          professional_tax: 0,
          tds: 0
        }
        : {}),
      total_net: updatedNet,
      ...(updatedPayout !== undefined ? { total_net_payout: updatedPayout } : {})
    };
  });
}

/**
 * Enriches preview employee records with Date of Joining and Exit / Last Working Day
 * from `/api/payroll/v2/new-joinees-exits` when omitted from `detailedPreview`.
 */
export function enrichPreviewWithExitDates(employees: any[], exitsRes: any): any[] {
  if (!Array.isArray(employees) || !exitsRes) return Array.isArray(employees) ? employees : [];

  const exitDateByCode = new Map<string, string>();
  const dojByCode = new Map<string, string>();

  const registerExit = (list: any[]) => {
    if (!Array.isArray(list)) return;
    list.forEach((item: any) => {
      const code = String(item?.employee_code || item?.employee_number || '').trim().toUpperCase();
      const lwd = item?.last_working_day || item?.LastWorkingDay || item?.exit_date || item?.relieving_date;
      if (code && lwd && !exitDateByCode.has(code)) {
        exitDateByCode.set(code, lwd);
      }
    });
  };

  registerExit(exitsRes.exitingEmployees);
  registerExit(exitsRes.pendingExitRequests);
  registerExit(exitsRes.settlementEmployees);

  if (Array.isArray(exitsRes.newJoinees)) {
    exitsRes.newJoinees.forEach((item: any) => {
      const code = String(item?.employee_code || item?.employee_number || '').trim().toUpperCase();
      const doj = item?.raw_date_of_joining || item?.date_of_joining;
      if (code && doj && !dojByCode.has(code)) {
        dojByCode.set(code, doj);
      }
    });
  }

  return employees.map(emp => {
    const code = String(emp?.employee_number || emp?.employee_code || '').trim().toUpperCase();
    if (!code) return emp;

    const hasExit =
      emp.last_working_day || emp.LastWorkingDay || emp.exit_date || emp.relieving_date || emp.date_of_exit;
    const hasDoj = emp.date_of_joining || emp.DateJoined || emp.joining_date || emp.raw_date_of_joining;

    const nextExit = !hasExit ? exitDateByCode.get(code) : undefined;
    const nextDoj = !hasDoj ? dojByCode.get(code) : undefined;

    if (!nextExit && !nextDoj) return emp;

    return {
      ...emp,
      ...(nextExit ? { last_working_day: nextExit } : {}),
      ...(nextDoj ? { date_of_joining: nextDoj } : {})
    };
  });
}

/**
 * Extracts a normalized employee code/ID string from common payroll/employee object shapes.
 */
export function extractEmployeeCode(item: any): string {
  const raw =
    item?.employee_number ??
    item?.employeeNumber ??
    item?.EmployeeNumber ??
    item?.employee_code ??
    item?.EmployeeCode ??
    item?.emp_code ??
    item?.empCode ??
    item?.code ??
    '';
  return String(raw).trim();
}

/**
 * Natural numeric-aware comparator for Employee IDs (e.g. STSS-001, STSS-002, ..., STSS-010).
 * Empty values are placed at the end.
 */
export function compareEmployeeIds(aId: string, bId: string): number {
  const a = String(aId || '').trim();
  const b = String(bId || '').trim();
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Returns a new array sorted ascending by Employee ID (STSS-001, STSS-002, ...).
 */
export function sortEmployeesById<T>(list: T[]): T[] {
  if (!Array.isArray(list) || list.length <= 1) {
    return Array.isArray(list) ? [...list] : [];
  }
  return [...list].sort((a, b) => compareEmployeeIds(extractEmployeeCode(a), extractEmployeeCode(b)));
}
