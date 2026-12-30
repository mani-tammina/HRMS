import { Component, OnInit, OnDestroy } from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { LoadingController } from '@ionic/angular';
import { EmployeeService } from '../../../core/services/employee.service';
import { PayrollService } from '../../../core/services/payroll.service';
import { PayrollApiService } from '../../../core/services/payroll-api.service';
import { AttendanceApiService } from '../../../core/services/attendance-api.service';
import {
  getAnnualProfTaxFromCtc,
  getMonthlyEsiEmployee,
  getMonthlyEsiEmployer,
  getMonthlyProfTaxFromCtc,
  getMonthlyProfTaxFromRemuneration,
  isEmployerPfCodeOrName,
  isEsiEmployeeCodeOrName,
  isEsiEmployerCodeOrName,
  isProfTaxCodeOrName
} from '../../../core/utils/payroll-tax.util';
import html2pdf from 'html2pdf.js';

@Component({
  selector: 'app-payslips',
  templateUrl: './payslips.page.html',
  styleUrls: ['./payslips.page.scss'],
  standalone: false,
})
export class PayslipsPage implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  private cancelPayslipFetch$ = new Subject<void>();
  private activePayslipRequestId = 0;

  currentTab: string = 'payslips';
  currentEmployee: any;
  loading = true;




  actualPayableDays: number = 0;
  totalWorkingDays: number = 0;
  lopDays: number = 0;
  daysPayable: number = 0;
  payableDays: number = 0; // Keeping for compatibility if used elsewhere
  activeContract: any;
  salaryTemplates: any[] = [];
  selectedTemplateId: any;

  // Month selection
  availableMonths: any[] = [];
  selectedMonthStr: string = '';
  selectedYear: number = new Date().getFullYear();
  availableYears: number[] = [];
  isPayslipGenerated: boolean = false;

  // Taxation data
  financialYear: string;
  professionalTaxAmount: number = 0;
  employerPfAmount: number = 0;

  // Salary data
  monthlySalary: number | null = null;
  earnings: any[] = [];
  contributions: any[] = [];
  taxes: any[] = [];

  totalEarnings: number = 0;
  totalActualEarnings: number = 0;
  totalContributions: number = 0;
  totalActualContributions: number = 0;
  totalTaxes: number = 0;
  totalActualTaxes: number = 0;
  totalDeductions: number = 0;
  totalActualDeductions: number = 0;
  netSalary: number = 0;
  netSalaryInWords: string = '';

  ones: string[] = [
    "", "One", "Two", "Three", "Four", "Five", "Six",
    "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve",
    "Thirteen", "Fourteen", "Fifteen", "Sixteen",
    "Seventeen", "Eighteen", "Nineteen"
  ];
  tens: string[] = [
    "", "", "Twenty", "Thirty", "Forty", "Fifty",
    "Sixty", "Seventy", "Eighty", "Ninety"
  ];

  // Contracts & Modal
  employeeContracts: any[] = [];
  get activeContractItem() {
    return this.employeeContracts.find(c => c.status?.toLowerCase() === 'active') || this.employeeContracts[0];
  }
  get revisionHistoryItems() {
    const active = this.activeContractItem;
    if (!active) return [];
    return this.employeeContracts.filter(c => c !== active);
  }
  isBreakupModalOpen = false;
  selectedContractDetails: any = null;

  get formattedDOJ(): string {
    const val = this.currentEmployee?.DateJoined;
    if (!val) return '-';
    const str = String(val).trim();
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const ymd = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (ymd) {
      const mIdx = parseInt(ymd[2], 10) - 1;
      return `${ymd[3].padStart(2, '0')} ${months[mIdx] || ymd[2]} ${ymd[1]}`;
    }
    const dmy = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmy) {
      const mIdx = parseInt(dmy[2], 10) - 1;
      return `${dmy[1].padStart(2, '0')} ${months[mIdx] || dmy[2]} ${dmy[3]}`;
    }
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(d);
    }
    return str || '-';
  }
  selectedContractBreakup: any = null;
  isLoadingBreakup = false;

  constructor(
    private employeeService: EmployeeService,
    private payrollService: PayrollService,
    private payrollApi: PayrollApiService,
    private attendanceApi: AttendanceApiService,
    private loadingController: LoadingController
  ) {
    this.financialYear = this.payrollApi.getCurrentFinancialYear();
  }

  ngOnInit() {
    this.loadData();
  }

  setTab(event: any) {
    const tab = event.detail.value;
    if (!tab) return;
    this.currentTab = tab;
  }

  async loadData() {
    this.loading = true;
    const loader = await this.loadingController.create({ message: 'Fetching details...' });
    await loader.present();

    this.employeeService.getMyProfile().pipe(takeUntil(this.destroy$)).subscribe({
      next: (emp) => {
        this.currentEmployee = emp;
        if (!emp?.id) {
          loader.dismiss();
          this.loading = false;
          return;
        }

        // 1. Generate Month List dynamically
        this.availableYears = [2026, 2025, 2024]; // Standard years, could be dynamic too
        this.generateMonthList();

        // Select the most recent month (previous month)
        const now = new Date();
        now.setMonth(now.getMonth() - 1); // Go to previous month
        const prevMonth = now.getMonth() + 1;
        const prevYear = now.getFullYear();
        this.selectedMonthStr = `${prevYear}-${String(prevMonth).padStart(2, '0')}`;
        this.fetchPayslipData(emp.id, this.selectedMonthStr);

        // 2. Fetch all contracts for the 'My Salary' tab
        this.payrollService.listContracts({ employee_id: emp.id }).pipe(takeUntil(this.destroy$)).subscribe({
          next: (contracts: any[]) => {
            this.employeeContracts = (Array.isArray(contracts) ? contracts : []).sort((a: any, b: any) => {
              // 1. Sort by status: 'Active' first
              const aActive = a.status?.toLowerCase() === 'active';
              const bActive = b.status?.toLowerCase() === 'active';
              if (aActive && !bActive) return -1;
              if (!aActive && bActive) return 1;

              // 2. Sort by effective_from date: Most recent first
              const aDate = new Date(a.effective_from || 0).getTime();
              const bDate = new Date(b.effective_from || 0).getTime();
              return bDate - aDate;
            });
            loader.dismiss();
            this.loading = false;
          },
          error: () => { loader.dismiss(); this.loading = false; }
        });
      },
      error: () => { loader.dismiss(); this.loading = false; }
    });
  }

  generateMonthList() {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;

    const months = [];
    const limit = (this.selectedYear === currentYear) ? currentMonth - 1 : 12;

    for (let i = limit; i >= 1; i--) {
      months.push({
        month: i,
        year: this.selectedYear
      });
    }
    this.availableMonths = months;
  }

  onYearChange() {
    this.generateMonthList();
    // Auto-select the first month of the new year list
    if (this.availableMonths.length > 0) {
      this.selectMonth(this.availableMonths[0]);
    }
  }

  fetchPayslipData(employeeId: number, monthStr: string) {
    // Cancel any in-flight payslip/attendance requests from a previous month selection
    this.cancelPayslipFetch$.next();
    const requestId = ++this.activePayslipRequestId;
    this.loading = true;

    const [yearStr, monthStrPart] = monthStr.split('-');
    const year = parseInt(yearStr, 10);
    const month = parseInt(monthStrPart, 10);
    const totalDaysInMonth = new Date(year, month, 0).getDate();
    const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
    const endDate = `${year}-${String(month).padStart(2, '0')}-${String(totalDaysInMonth).padStart(2, '0')}`;

    this.totalWorkingDays = totalDaysInMonth;

    // Direct attendance report call to /api/attendance/my-report
    const reportObservable = (this.currentEmployee?.id === employeeId)
      ? this.attendanceApi.getMonthlyReport({ startDate, endDate, month, year })
      : this.attendanceApi.getEmployeeReport(employeeId, { startDate, endDate, month, year });

    reportObservable.pipe(takeUntil(this.cancelPayslipFetch$), takeUntil(this.destroy$)).subscribe({
      next: (attRes: any) => {
        if (requestId !== this.activePayslipRequestId) return;
        if (attRes?.summary) {
          this.lopDays = Number(attRes.summary.lop_days ?? 0);
          this.actualPayableDays = Number(attRes.summary.present_days ?? 0);
          this.daysPayable = Math.max(0, this.totalWorkingDays - this.lopDays);
          this.payableDays = this.daysPayable;
        }
      },
      error: (err: any) => {
        console.warn('Could not fetch attendance report:', err);
      }
    });

    this.payrollApi.getEmployeeRunStatus(employeeId, monthStr).pipe(
      takeUntil(this.cancelPayslipFetch$),
      takeUntil(this.destroy$)
    ).subscribe({
      next: (res: any) => {
        if (requestId !== this.activePayslipRequestId) return;
        if (res.success && res.data) {
          const data = res.data;

          if (data.total_days) {
            this.totalWorkingDays = data.total_days;
          }
          if (this.lopDays === undefined || this.lopDays === null) {
            this.lopDays = data.lop_days ?? 0;
            this.actualPayableDays = data.attendanceSummary?.present_days ?? data.present_days ?? 0;
          }
          this.daysPayable = Math.max(0, this.totalWorkingDays - this.lopDays);
          this.payableDays = this.daysPayable;

          // Only show payslip if runStatus is COMPLETED
          if (data.run && data.run.runStatus === 'COMPLETED') {
            this.isPayslipGenerated = true;
            this.activeContract = data.contract;
            this.mapComponentsToUI(data.contract, data.templateComponents || [], data.monthlyGross || 0);
          } else {
            this.isPayslipGenerated = false;
          }
        } else {
          this.isPayslipGenerated = false;
        }
        this.loading = false;
      },
      error: () => {
        if (requestId !== this.activePayslipRequestId) return;
        this.isPayslipGenerated = false;
        this.loading = false;
      }
    });
  }

  selectMonth(month: any) {
    const monthStr = `${month.year}-${String(month.month).padStart(2, '0')}`;
    this.selectedMonthStr = monthStr;
    if (this.currentEmployee?.id) {
      this.fetchPayslipData(this.currentEmployee.id, monthStr);
    }
  }

  getMonthName(monthNum: number): string {
    const date = new Date();
    date.setMonth(monthNum - 1);
    return date.toLocaleString('default', { month: 'long' });
  }

  downloadPayslip() {
    const element = document.querySelector('.payslip-card') as HTMLElement | null;
    if (!element) return;

    const opt = {
      margin: [10, 10] as [number, number],
      filename: `Payslip_${this.selectedMonthStr}.pdf`,
      image: { type: 'jpeg' as const, quality: 0.98 },
      html2canvas: { scale: 2, useCORS: true, logging: false },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' as const }
    };

    html2pdf().from(element).set(opt).save();
  }

  private mapComponentsToUI(contract: any, components: any[], monthlyGross: number) {
    this.monthlySalary = monthlyGross;

    this.earnings = [];
    this.contributions = [];
    this.taxes = [];
    this.totalEarnings = 0;
    this.totalActualEarnings = 0;
    this.totalContributions = 0;
    this.totalActualContributions = 0;
    this.totalTaxes = 0;
    this.totalActualTaxes = 0;

    // 1. First find total Employer amount, PF, ESI, and PT amounts if they exist
    let totalEmployerPaid = 0;
    let totalEmployerActual = 0;
    let ptPaid = 0;
    let ptActual = 0;
    let prevPfErPaid = 0;
    let prevPfErActual = 0;
    let prevEsiErPaid = 0;
    let prevEsiErActual = 0;
    let prevEsiEePaid = 0;
    let prevEsiEeActual = 0;
    let hasEsiField = false;

    let prevPfEePaid = 0;
    let prevPfEeActual = 0;

    components.forEach(c => {
      const code = (c.component_code || '').toUpperCase();
      const name = (c.component_name || '').toUpperCase();
      const isER = code.includes('EMPLOYER') || code.includes('EMPLOYEER') || code.includes('_ER') || name.includes('EMPLOYER');

      if (isER) {
        totalEmployerPaid += Number(c.value || 0);
        totalEmployerActual += Number(c.full_value || 0);
        if (code.includes('PF') || code.includes('PROVIDENT') || name.includes('PF') || name.includes('PROVIDENT')) {
          this.employerPfAmount = Number(c.full_value || 0) * 12;
        }
      }
      if (isEmployerPfCodeOrName(code, name) || (isER && (code.includes('PF') || code.includes('PROVIDENT') || name.includes('PF') || name.includes('PROVIDENT')))) {
        prevPfErPaid = Number(c.value || 0);
        prevPfErActual = Number(c.full_value || 0);
      } else if (!isER && (code.includes('PF') || code.includes('PROVIDENT') || name.includes('PF') || name.includes('PROVIDENT'))) {
        prevPfEePaid = Number(c.value || 0);
        prevPfEeActual = Number(c.full_value || 0);
      }
      if (isEsiEmployerCodeOrName(code, name) || (isER && (code.includes('ESI') || name.includes('ESI')))) {
        hasEsiField = true;
        prevEsiErPaid = Number(c.value || 0);
        prevEsiErActual = Number(c.full_value || 0);
      }
      if (isEsiEmployeeCodeOrName(code, name) || (!isER && (code.includes('ESI') || name.includes('ESI') || name.includes('EMPLOYEE STATE INSURANCE')))) {
        hasEsiField = true;
        prevEsiEePaid = Number(c.value || 0);
        prevEsiEeActual = Number(c.full_value || 0);
      }
      if (code.includes('PROF_TAX') || code === 'PT' || name.includes('PROFESSIONAL TAX')) {
        ptPaid = Number(c.value || 0);
        ptActual = Number(c.full_value || 0);
      }
    });

    const annualCtc = Number(contract?.annual_ctc || 0);
    const fullMonthlyCtc = annualCtc > 0 ? annualCtc / 12 : Number(monthlyGross || 0);
    const fullMonthlyGross = Number(monthlyGross || 0) || (annualCtc > 0 ? annualCtc / 12 : 0);
    const prorationFactor =
      this.totalWorkingDays > 0 && this.daysPayable < this.totalWorkingDays
        ? Math.max(0, this.daysPayable) / this.totalWorkingDays
        : 1;

    let nextEsiErPaid = prevEsiErPaid;
    let nextEsiErActual = prevEsiErActual;
    let nextEsiEePaid = prevEsiEePaid;
    let nextEsiEeActual = prevEsiEeActual;
    let saDeltaPaid = 0;

    if (hasEsiField && fullMonthlyCtc > 0 && (prevEsiErActual > 0 || prevEsiEeActual > 0 || prevEsiErPaid > 0 || prevEsiEePaid > 0 || fullMonthlyCtc <= 22000)) {
      if (prorationFactor <= 0) {
        nextEsiErPaid = 0;
        nextEsiEePaid = 0;
      } else {
        const rawPfEr = prevPfErActual > 0 ? prevPfErActual : (prevPfErPaid > 0 ? prevPfErPaid : (prevPfEeActual > 0 ? prevPfEeActual : prevPfEePaid));
        const fullPfEr = prorationFactor < 1 && prevPfErActual <= 0 && prevPfEeActual <= 0 && rawPfEr > 0
          ? Math.round(rawPfEr / prorationFactor)
          : rawPfEr;
        const fullMonthlyEsiEr = getMonthlyEsiEmployer(fullMonthlyCtc, fullPfEr);
        const fullMonthlyEsiEe = getMonthlyEsiEmployee(fullMonthlyCtc, fullPfEr, fullMonthlyEsiEr);

        nextEsiErActual = fullMonthlyEsiEr;
        nextEsiEeActual = fullMonthlyEsiEe;
        nextEsiErPaid = prorationFactor < 1 ? Math.ceil(fullMonthlyEsiEr * prorationFactor) : fullMonthlyEsiEr;
        nextEsiEePaid = prorationFactor < 1 ? Math.ceil(fullMonthlyEsiEe * prorationFactor) : fullMonthlyEsiEe;

        const effectivePrevEsiErPaid =
          prorationFactor < 1 && Math.abs(prevEsiErPaid - fullMonthlyEsiEr) <= Math.abs(prevEsiErPaid - nextEsiErPaid)
            ? Math.ceil(prevEsiErPaid * prorationFactor)
            : prevEsiErPaid;
        saDeltaPaid = Math.round(effectivePrevEsiErPaid - nextEsiErPaid);
      }
    }

    const baseEmployerActual =
      totalEmployerActual > 0
        ? totalEmployerActual
        : totalEmployerPaid > 0 && prorationFactor > 0
          ? Math.round(totalEmployerPaid / prorationFactor)
          : prevPfEeActual > 0
            ? prevPfEeActual
            : prevPfEePaid > 0 && prorationFactor > 0
              ? Math.round(prevPfEePaid / prorationFactor)
              : 0;
    const effectiveEmployerActual = Math.round(
      baseEmployerActual - prevEsiErActual + nextEsiErActual
    );
    const rawTotalActualEarnings = components.reduce((sum, c) => {
      const code = (c.component_code || '').toUpperCase();
      const cname = (c.component_name || '').toUpperCase();
      const type = (c.component_type || '').toUpperCase();
      const isER = code.includes('EMPLOYER') || code.includes('EMPLOYEER') || code.includes('_ER') || cname.includes('EMPLOYER');
      if (isER || type !== 'EARNING') return sum;
      return sum + Math.round(Number(c.full_value || 0));
    }, 0);
    const specialIncludesEmployer =
      effectiveEmployerActual > 0 &&
      fullMonthlyCtc > 0 &&
      rawTotalActualEarnings + effectiveEmployerActual > Math.round(fullMonthlyCtc) + 5;

    // 2. First pass for Earnings so we know exact paid & actual remuneration
    components.forEach(c => {
      const code = (c.component_code || '').toUpperCase();
      const name = c.component_name;
      const type = (c.component_type || '').toUpperCase();
      const isER = code.includes('EMPLOYER') || code.includes('EMPLOYEER') || code.includes('_ER') || (name || '').toUpperCase().includes('EMPLOYER');
      if (isER || type !== 'EARNING') return;

      let paidAmt = Math.round(Number(c.value || 0));
      let actualAmt = Math.round(Number(c.full_value || 0));
      const isSpecial = code === 'SPECIAL' || code === 'SA' || code === 'SPECIAL_ALLOWANCE' || (name || '').toUpperCase().includes('SPECIAL ALLOWANCE');
      if (isSpecial) {
        if (saDeltaPaid !== 0) {
          paidAmt = Math.max(0, paidAmt + saDeltaPaid);
        }
        if (specialIncludesEmployer) {
          actualAmt = Math.max(0, actualAmt - effectiveEmployerActual);
        }
      }

      this.earnings.push({ name, actual: actualAmt, paid: paidAmt, isER });
      this.totalEarnings += paidAmt;
      this.totalActualEarnings += actualAmt;
    });

    const proratedRemuneration = fullMonthlyGross * prorationFactor;

    const effectivePaidRemuneration = this.totalEarnings > 0 ? this.totalEarnings : proratedRemuneration;
    const effectiveActualRemuneration = this.totalActualEarnings > 0 ? this.totalActualEarnings : fullMonthlyGross;

    const slabActualPt = effectiveActualRemuneration > 0
      ? getMonthlyProfTaxFromRemuneration(effectiveActualRemuneration)
      : getMonthlyProfTaxFromCtc(annualCtc);
    const slabPaidPt = this.daysPayable <= 0 && this.totalEarnings <= 0
      ? 0
      : effectivePaidRemuneration > 0
        ? getMonthlyProfTaxFromRemuneration(effectivePaidRemuneration)
        : getMonthlyProfTaxFromCtc(annualCtc);

    // 3. Map Deductions & Taxes
    components.forEach(c => {
      const code = (c.component_code || '').toUpperCase();
      const name = c.component_name;
      const type = (c.component_type || '').toUpperCase();
      const isER = code.includes('EMPLOYER') || code.includes('EMPLOYEER') || code.includes('_ER') || (name || '').toUpperCase().includes('EMPLOYER');
      if (isER || type === 'EARNING') return;

      let paidAmt = Math.round(Number(c.value || 0));
      let actualAmt = Math.round(Number(c.full_value || 0));
      const isPt = isProfTaxCodeOrName(code, name);
      const isEsiEe = isEsiEmployeeCodeOrName(code, name) || (!isER && (code.includes('ESI') || (name || '').toUpperCase().includes('ESI') || (name || '').toUpperCase().includes('EMPLOYEE STATE INSURANCE')));

      if (isEsiEe && hasEsiField && fullMonthlyCtc > 0) {
        paidAmt = Math.round(nextEsiEePaid);
        actualAmt = Math.round(nextEsiEeActual);
      }

      if (isPt) {
        if (actualAmt === 0 && slabActualPt > 0) {
          actualAmt = slabActualPt;
        }
        if (paidAmt === 0 && slabPaidPt > 0) {
          paidAmt = slabPaidPt;
        }
      }

      const compObj = { name, actual: actualAmt, paid: paidAmt, isER };

      if (type === 'DEDUCTION' || type === 'TAX' || type === 'STATUTORY' || isPt) {
        if (isPt || code.includes('TAX') || code.includes('TDS') || (name || '').toUpperCase().includes('TAX')) {
          this.taxes.push(compObj);
          this.totalTaxes += paidAmt;
          this.totalActualTaxes += actualAmt;
          if (isPt) this.professionalTaxAmount = actualAmt * 12;
        } else if (type === 'DEDUCTION') {
          this.contributions.push(compObj);
          this.totalContributions += paidAmt;
          this.totalActualContributions += actualAmt;
        }
      }
    });

    this.totalEarnings = Math.round(this.totalEarnings);
    this.totalActualEarnings = Math.round(this.totalActualEarnings);
    this.totalContributions = Math.round(this.totalContributions);
    this.totalActualContributions = Math.round(this.totalActualContributions);
    this.totalTaxes = Math.round(this.totalTaxes);
    this.totalActualTaxes = Math.round(this.totalActualTaxes);

    this.totalDeductions = this.totalContributions + this.totalTaxes;
    this.totalActualDeductions = this.totalActualContributions + this.totalActualTaxes;

    this.netSalary = Math.round(this.totalEarnings - this.totalDeductions);
    this.netSalaryInWords = this.toWords(this.netSalary);
  }

  // calculateSalary logic is now replaced by mapComponentsToUI which uses backend pre-calculated values

  async openBreakupModal(contract: any) {
    this.selectedContractDetails = contract;
    this.isBreakupModalOpen = true;
    this.isLoadingBreakup = true;
    this.selectedContractBreakup = null;

    this.payrollService.getPayrollComponents().pipe(takeUntil(this.destroy$)).subscribe({
      next: (masterCompsRes: any) => {
        const masterComps = Array.isArray(masterCompsRes) ? masterCompsRes : (masterCompsRes.data || []);
        this.payrollService.getTemplateComposition(contract.template_id).pipe(takeUntil(this.destroy$)).subscribe({
          next: (comps: any[]) => {
            const components = (comps || []).map((c: any) => {
              const masterComp = masterComps.find((mc: any) => mc.component_id === (c.master_component_id || c.component_id));
              return {
                component_code: c.component_code || masterComp?.code || masterComp?.component_code,
                component_name: c.component_name || masterComp?.name || masterComp?.component_name,
                formula_or_value: c.formula_or_value,
                calculation_type: c.calculation_type || masterComp?.calculation_type,
                percentage_of_code: c.percentage_of_code || masterComp?.percentage_of_code || masterComp?.base_code || null,
                component_type: c.component_type || masterComp?.type || masterComp?.component_type,
                sequence: c.sequence || masterComp?.sequence
              };
            });
            this.selectedContractBreakup = this.calculateBreakupForModal(contract.annual_ctc, components);
            this.isLoadingBreakup = false;
          },
          error: () => { this.isLoadingBreakup = false; }
        });
      },
      error: () => { this.isLoadingBreakup = false; }
    });
  }

  closeBreakupModal() {
    this.isBreakupModalOpen = false;
    this.selectedContractDetails = null;
    this.selectedContractBreakup = null;
  }

  private calculateBreakupForModal(ctcAmount: number, components: any[]) {
    const ctc = Number(ctcAmount) || 0;
    const targetMonthly = Math.round(ctc / 12);
    const calculatedAmts: any = { 'CTC': ctc };
    const sortedComps = [...components].sort((a, b) => (a.sequence || 0) - (b.sequence || 0));

    const getValue = (c: any, visited: string[] = []): number => {
      if (isProfTaxCodeOrName(c.component_code || c.code, c.component_name || c.name)) {
        return getAnnualProfTaxFromCtc(ctc);
      }
      const code = (c.component_code || c.code || '').toUpperCase();
      if (code && visited.includes(code)) return 0;
      const newVisited = code ? [...visited, code] : visited;
      const rawVal = c.formula_or_value || c.value || '0';
      const calcType = c.calculation_type || 'FIXED';

      if (calcType === 'FIXED') return Number(rawVal) || 0;
      if (calcType === 'PERCENTAGE') {
        const pct = parseFloat(String(rawVal).replace(/[^0-9.]/g, ''));
        if (isNaN(pct)) return 0;
        let pctOfCode = (c.percentage_of_code || '').toUpperCase();
        if (!pctOfCode || pctOfCode === 'CTC' || pctOfCode === 'GROSS' || pctOfCode === '-') return (pct / 100) * ctc;
        const baseComp = components.find(bc => (bc.component_code || bc.code || '').toUpperCase() === pctOfCode);
        if (baseComp) return (pct / 100) * getValue(baseComp, newVisited);
        return (pct / 100) * ctc;
      }
      return Number(rawVal) || 0;
    };

    sortedComps.forEach(c => { calculatedAmts[(c.component_code || c.code)] = getValue(c); });

    const isSA = (code: string, name: string) => {
      const c = code.toUpperCase();
      const n = (name || '').toUpperCase();
      return c === 'SPECIAL_ALLOWANCE' || c === 'SA' || c === 'SPECIAL' || n.includes('SPECIAL ALLOWANCE');
    };
    const saComp = sortedComps.find(c => isSA(c.component_code || c.code || '', c.component_name || c.name || ''));

    if (saComp) {
      let sumOfOthers = 0;
      sortedComps.forEach(c => {
        if (c !== saComp) {
          const code = (c.component_code || c.code || '').toUpperCase();
          const type = (c.component_type || c.type || '').toUpperCase();
          const isER = code.includes('EMPLOYER') || code.includes('EMPLOYEER') || code.includes('_ER');
          // Important: We round each monthly component before balancing to match backend
          if (type === 'EARNING' || isER) sumOfOthers += Math.round((calculatedAmts[c.component_code || c.code] || 0) / 12);
        }
      });
      calculatedAmts[saComp.component_code || saComp.code] = Math.max(0, targetMonthly - sumOfOthers) * 12; // Store as "annual" so division by 12 works below
    }

    const brk = { earnings: [] as any[], contributions: [] as any[], taxes: [] as any[], totalEarnings: 0, totalContributions: 0, totalTaxes: 0, totalDeductions: 0, netSalary: 0 };

    // Find total Employer Contribution and PT for merging into SA in UI
    let totalEmployerMonthly = 0;
    let ptMonthly = 0;
    sortedComps.forEach(c => {
      const code = (c.component_code || c.code || '').toUpperCase();
      const name = (c.component_name || c.name || '').toUpperCase();
      const isER = code.includes('EMPLOYER') || code.includes('EMPLOYEER') || code.includes('_ER') || name.includes('EMPLOYER');

      if (isER) totalEmployerMonthly += Math.round((calculatedAmts[c.component_code || c.code] || 0) / 12);
      if (code.includes('PROF_TAX') || code === 'PT' || name.includes('PROFESSIONAL TAX')) ptMonthly = Math.round((calculatedAmts[c.component_code || c.code] || 0) / 12);
    });

    sortedComps.forEach(c => {
      const code = (c.component_code || c.code || '').toUpperCase();
      const name = c.component_name || c.name;
      const type = (c.component_type || c.type || '').toUpperCase();
      const isER = code.includes('EMPLOYER') || code.includes('EMPLOYEER') || code.includes('_ER') || (name || '').toUpperCase().includes('EMPLOYER');

      const annualAmt = calculatedAmts[c.component_code || c.code] || 0;
      let monthlyAmt = Math.round(annualAmt / 12);

      // Merge total Employer contribution and PT into Special Allowance if this is SA
      if (isSA(code, name)) {
        monthlyAmt += totalEmployerMonthly + ptMonthly;
      }

      const compObj = { name, actual: monthlyAmt, paid: monthlyAmt, isER };

      // Do NOT push Employer Contributions to the Breakup Modal UI arrays
      if (isER) return;

      if (type === 'EARNING') {
        brk.earnings.push(compObj);
        brk.totalEarnings += monthlyAmt;
      } else if (type === 'DEDUCTION') {
        if (code.includes('TAX') || code.includes('TDS') || name.toUpperCase().includes('TAX')) {
          brk.taxes.push(compObj);
          brk.totalTaxes += monthlyAmt;
        } else {
          brk.contributions.push(compObj);
          brk.totalContributions += monthlyAmt;
        }
      }
    });

    brk.totalDeductions = brk.totalContributions + brk.totalTaxes;
    brk.netSalary = Math.round(brk.totalEarnings - brk.totalDeductions);
    return brk;
  }

  convertLessThanThousand(num: number): string {
    let str: string = "";
    if (num >= 100) {
      str += this.ones[Math.floor(num / 100)] + " Hundred ";
      num %= 100;
    }
    if (num >= 20) {
      str += this.tens[Math.floor(num / 10)] + " ";
      num %= 10;
    }
    if (num > 0) {
      str += this.ones[num] + " ";
    }
    return str.trim();
  }

  convert(num: number): string {
    let result: string = "";
    if (num >= 10000000) {
      result += this.convert(Math.floor(num / 10000000)) + " Crore ";
      num %= 10000000;
    }
    if (num >= 100000) {
      result += this.convert(Math.floor(num / 100000)) + " Lakh ";
      num %= 100000;
    }
    if (num >= 1000) {
      result += this.convert(Math.floor(num / 1000)) + " Thousand ";
      num %= 1000;
    }
    if (num > 0) {
      result += this.convertLessThanThousand(num);
    }
    return result.trim();
  }

  toWords(amount: number): string {
    if (amount === 0) return "Zero Rupees Only";
    const rupees: number = Math.floor(amount);
    const paise: number = Math.round((amount - rupees) * 100);
    let words: string = this.convert(rupees) + " Rupees";
    if (paise > 0) {
      words += " and " + this.convert(paise) + " Paise";
    }
    return words + " Only";
  }

  formatCurrency(val: number): string {
    return (val || 0).toLocaleString('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 0
    });
  }

  formatAnnualCTC(val: number): { integer: string; decimal: string } {
    const formatted = (val || 0).toLocaleString('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    const parts = formatted.split('.');
    return {
      integer: parts[0],
      decimal: parts[1] ? '.' + parts[1] : '.00'
    };
  }

  ngOnDestroy() {
    this.cancelPayslipFetch$.next();
    this.cancelPayslipFetch$.complete();
    this.destroy$.next();
    this.destroy$.complete();
  }
}
