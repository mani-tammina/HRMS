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
 * Overrides each preview employee's Professional Tax, ESI_ER, and ESI_EE from their Annual CTC
 * and adjusts total_deductions / total_net / total_net_payout accordingly.
 */
export function applyAnnualCtcProfTaxToPreview(employees: any[]): any[] {
  if (!Array.isArray(employees)) return [];
  return employees.map(emp => {
    const annualCtc = Number(emp.annual_ctc || 0);
    if (!annualCtc) return emp;

    const monthlyCtc = annualCtc / 12;
    const monthlyPt = getMonthlyProfTaxFromCtc(annualCtc);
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

    let nextEsiEr = prevEsiEr;
    let nextEsiEe = prevEsiEe;
    const hasEsiField =
      esiErIndex >= 0 ||
      esiEeIndex >= 0 ||
      emp.esi_employer !== undefined ||
      emp.esi_employee !== undefined;

    if (hasEsiField && (prevEsiEr > 0 || prevEsiEe > 0 || monthlyCtc <= 21000)) {
      const pfErComp = comps.find((c: any) => isEmployerPfCodeOrName(c.code, c.name));
      const monthlyPfEr = Number(
        emp.pf_employer !== undefined && emp.pf_employer !== null && emp.pf_employer !== 0
          ? emp.pf_employer
          : pfErComp
            ? pfErComp.amount
            : (emp.pf_employee || 0)
      ) || 0;

      nextEsiEr = getMonthlyEsiEmployer(monthlyCtc, monthlyPfEr);
      nextEsiEe = getMonthlyEsiEmployee(monthlyCtc, monthlyPfEr, nextEsiEr);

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
    const calDays = Number(emp.calendar_days) || 0;
    const paidDays = emp.paid_days !== undefined ? Number(emp.paid_days) : calDays;
    const prorationFactor = calDays > 0 && paidDays < calDays ? paidDays / calDays : 1;
    const saDelta = saIndex >= 0 ? Math.round((prevEsiEr - nextEsiEr) * prorationFactor) : 0;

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
