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

/**
 * Overrides each preview employee's Professional Tax from their Annual CTC
 * and adjusts total_deductions / total_net / total_net_payout accordingly.
 */
export function applyAnnualCtcProfTaxToPreview(employees: any[]): any[] {
  if (!Array.isArray(employees)) return [];
  return employees.map(emp => {
    const annualCtc = Number(emp.annual_ctc || 0);
    if (!annualCtc) return emp;

    const monthlyPt = getMonthlyProfTaxFromCtc(annualCtc);
    const comps = Array.isArray(emp.components) ? [...emp.components] : [];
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

    const delta = monthlyPt - prevPt;
    const updatedDeductions = Math.max(0, (Number(emp.total_deductions) || 0) + delta);
    const updatedNet = (Number(emp.total_net) || 0) - delta;
    const updatedPayout =
      emp.total_net_payout !== undefined
        ? (Number(emp.total_net_payout) || 0) - delta
        : undefined;

    return {
      ...emp,
      professional_tax: monthlyPt,
      components: comps,
      total_deductions: updatedDeductions,
      total_net: updatedNet,
      ...(updatedPayout !== undefined ? { total_net_payout: updatedPayout } : {})
    };
  });
}
