const FALLBACK_NEW_SLABS = [
  { min_income: 0, max_income: 400000, rate: 0 },
  { min_income: 400000, max_income: 800000, rate: 5 },
  { min_income: 800000, max_income: 1200000, rate: 10 },
  { min_income: 1200000, max_income: 1600000, rate: 15 },
  { min_income: 1600000, max_income: 2000000, rate: 20 },
  { min_income: 2000000, max_income: 2400000, rate: 25 },
  { min_income: 2400000, max_income: 999999999, rate: 30 }
];

const FALLBACK_OLD_SLABS = [
  { min_income: 0, max_income: 250000, rate: 0 },
  { min_income: 250000, max_income: 500000, rate: 5 },
  { min_income: 500000, max_income: 1000000, rate: 20 },
  { min_income: 1000000, max_income: 999999999, rate: 30 }
];

/**
 * Loads Financial Year tax profiles, slabs, and standard deductions once per batch.
 */
async function loadFinancialYearTaxConfig(c, financialYear) {
  const profilesByEmpId = {};
  try {
    const [profiles] = await c.query(
      `SELECT employee_id, tax_regime, is_tds_exempt, declared_investments
       FROM employee_tax_profiles
       WHERE financial_year = ?`,
      [financialYear]
    );
    (profiles || []).forEach(p => {
      profilesByEmpId[p.employee_id] = p;
    });
  } catch (_) { /* table may not exist */ }

  const slabsByRegime = { OLD: [], NEW: [] };
  try {
    const [slabRows] = await c.query(
      `SELECT regime_type, min_income, max_income, rate
       FROM payroll_tax_slabs
       WHERE financial_year = ? AND is_active = 1
       ORDER BY min_income ASC`,
      [financialYear]
    );
    (slabRows || []).forEach(s => {
      const reg = String(s.regime_type || 'NEW').toUpperCase();
      if (!slabsByRegime[reg]) slabsByRegime[reg] = [];
      slabsByRegime[reg].push(s);
    });
  } catch (_) { /* fallback slabs used */ }

  const stdDedByRegime = { OLD: 50000, NEW: 75000 };
  try {
    const [stdRows] = await c.query(
      `SELECT regime_type, amount
       FROM payroll_standard_deductions
       WHERE financial_year = ? AND is_active = 1`,
      [financialYear]
    );
    (stdRows || []).forEach(r => {
      stdDedByRegime[String(r.regime_type || 'NEW').toUpperCase()] = Number(r.amount || 0);
    });
  } catch (_) { /* fallback std deductions used */ }

  return { profilesByEmpId, slabsByRegime, stdDedByRegime };
}

/**
 * Computes monthly Regular TDS for an employee matching the Taxation tab logic.
 */
function computeEmployeeMonthlyTds(annualCtc, profile, taxConfig) {
  const ctc = Number(annualCtc || 0);
  if (ctc <= 0) return { monthlyTds: 0, annualTaxPayable: 0, regime: 'NEW' };
  if (profile && profile.is_tds_exempt) return { monthlyTds: 0, annualTaxPayable: 0, regime: profile.tax_regime || 'NEW' };

  const regime = String(profile?.tax_regime || 'NEW').toUpperCase();
  let totalDeclared = 0;
  if (profile?.declared_investments) {
    try {
      const inv = typeof profile.declared_investments === 'string'
        ? JSON.parse(profile.declared_investments)
        : profile.declared_investments;
      if (inv && typeof inv === 'object') {
        Object.values(inv).forEach(v => {
          const n = Number(v);
          if (!Number.isNaN(n)) totalDeclared += n;
        });
      }
    } catch (_) { /* ignore malformed json */ }
  }

  const stdDed = taxConfig.stdDedByRegime[regime] ?? (regime === 'NEW' ? 75000 : 50000);
  const taxableIncome = Math.max(0, ctc - stdDed - (regime === 'OLD' ? totalDeclared : 0));

  const slabs = (taxConfig.slabsByRegime[regime] && taxConfig.slabsByRegime[regime].length > 0)
    ? taxConfig.slabsByRegime[regime]
    : (regime === 'NEW' ? FALLBACK_NEW_SLABS : FALLBACK_OLD_SLABS);

  let baseTax = 0;
  for (const s of slabs) {
    const min = Number(s.min_income || 0);
    const max = s.max_income == null ? Infinity : Number(s.max_income);
    if (taxableIncome > min) {
      baseTax += ((Math.min(taxableIncome, max) - min) * Number(s.rate || 0)) / 100;
    }
  }

  const rebateLimit = regime === 'NEW' ? 1200000 : 500000;
  const grossIncomeTax = taxableIncome <= rebateLimit ? 0 : baseTax;
  const cess = Math.round(grossIncomeTax * 0.04);
  const netTaxPayable = Math.round(grossIncomeTax + cess);
  const monthlyTds = Math.round(netTaxPayable / 12);

  return { monthlyTds, annualTaxPayable: netTaxPayable, regime };
}

module.exports = {
  loadFinancialYearTaxConfig,
  computeEmployeeMonthlyTds
};
