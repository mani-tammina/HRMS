import { Component, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { environment } from 'src/environments/environment';
import { ToasterService } from '../../../core/services/toaster.service';
import { PayrollApiService } from '../../../core/services/payroll-api.service';

export type OverrideStepKey = 'pt' | 'esi' | 'tds' | 'lwf';

export interface WorkingEmployee {
  id: number;
  employee_code: string;
  employee_name: string;
  department: string;
  designation: string;
  monthly_salary: number;
  annual_ctc: number;
  regular_pt?: number;
  regular_esi_employee?: number;
  regular_esi_employer?: number;
  regular_tds?: number;
  tax_regime?: string;
  annual_tax_payable?: number;
  regular_lwf_employee?: number;
  regular_lwf_employer?: number;
}

export interface OverrideStepConfig {
  stepNumber: number;
  key: OverrideStepKey;
  stepperLabel: string;
  sectionTitle: string;
  infoBanner: string;
}

export interface StatutoryOverrideRecord {
  id: string;
  employeeId?: number;
  type: OverrideStepKey;
  financialYear?: string;
  employeeNumber: string;
  employeeName: string;
  grossSalary: number;
  // Single-amount overrides (PT & TDS)
  regularAmount: number;
  overrideAmount: number;
  // Dual-amount overrides (ESI & LWF)
  employeeRegularAmount: number;
  employeeOverrideAmount: number;
  employerRegularAmount: number;
  employerOverrideAmount: number;
  overrideMonth: string;
  comment: string;
}

export interface OverrideFormState {
  id: string | null;
  employeeNumber: string;
  employeeName: string;
  grossSalary: number | null;
  regularAmount: number | null;
  overrideAmount: number | null;
  employeeRegularAmount: number | null;
  employeeOverrideAmount: number | null;
  employerRegularAmount: number | null;
  employerOverrideAmount: number | null;
  comment: string;
}

export const OVERRIDE_STEPS: OverrideStepConfig[] = [
  {
    stepNumber: 1,
    key: 'pt',
    stepperLabel: 'PT OVERRIDE',
    sectionTitle: 'PT Overrides',
    infoBanner: 'All Professional Tax overrides that were added for this month will be shown here. New overrides can be added as well from here'
  },
  {
    stepNumber: 2,
    key: 'esi',
    stepperLabel: 'ESI OVERRIDE',
    sectionTitle: 'ESI Overrides',
    infoBanner: 'All ESI overrides that were added for this month will be shown here. New overrides can be added as well from here'
  },
  {
    stepNumber: 3,
    key: 'tds',
    stepperLabel: 'TDS OVERRIDE',
    sectionTitle: 'TDS Overrides',
    infoBanner: 'The TDS overrides that were added for this month will be shown here. New overrides can be added as well from here'
  },
  {
    stepNumber: 4,
    key: 'lwf',
    stepperLabel: 'LWF OVERRIDE',
    sectionTitle: 'LWF Overrides',
    infoBanner: 'All LWF overrides that were added for this month will be shown here. New overrides can be added as well from here'
  }
];

@Component({
  selector: 'app-override-pt-esi-tds-lwf',
  templateUrl: './override-pt-esi-tds-lwf.page.html',
  styleUrls: ['./override-pt-esi-tds-lwf.page.scss'],
  standalone: false
})
export class OverridePtEsiTdsLwfPage implements OnInit {
  readonly steps = OVERRIDE_STEPS;

  selectedMonth: string = '2026-11';
  monthLabel: string = 'NOV-2026';
  financialYear: string = '2026-27';
  currentStep: number = 1;
  searchTerm: string = '';

  // Pagination state per step
  pageSize: number = 10;
  currentPage: number = 1;

  // All override records keyed by step type
  recordsByType: Record<OverrideStepKey, StatutoryOverrideRecord[]> = {
    pt: [],
    esi: [],
    tds: [],
    lwf: []
  };

  // Add / Edit Employee Override Modal
  showAddModal: boolean = false;
  showHelpModal: boolean = false;
  formState: OverrideFormState = this.createEmptyForm();

  // Searchable employee dropdown state
  private apiUrl = environment.apiURL;
  workingEmployees: WorkingEmployee[] = [];
  tdsEligibleEmployees: WorkingEmployee[] = [];
  isLoadingEmployees: boolean = false;
  empDropdownOpen: boolean = false;
  empSearch: string = '';
  selectedEmployee: WorkingEmployee | null = null;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private http: HttpClient,
    private toaster: ToasterService,
    private payrollApi: PayrollApiService
  ) {
    this.selectedMonth = this.payrollApi.getCurrentYearMonth();
    this.monthLabel = this.formatMonthLabel(this.selectedMonth);
  }

  ngOnInit() {
    this.route.queryParams.subscribe(params => {
      if (params['month']) {
        this.selectedMonth = params['month'];
        this.monthLabel = this.formatMonthLabel(this.selectedMonth);
      }
      this.financialYear = this.computeFinancialYear(this.selectedMonth);
      if (params['step']) {
        const stepNum = parseInt(params['step'], 10);
        if (stepNum >= 1 && stepNum <= 4) {
          this.currentStep = stepNum;
        }
      }
      this.loadOverrides();
      this.loadWorkingEmployees();
      this.loadTdsEligibleEmployees();
    });
  }

  get activeStepConfig(): OverrideStepConfig {
    return this.steps.find(s => s.stepNumber === this.currentStep) || this.steps[0];
  }

  get isDualOverrideStep(): boolean {
    return this.activeStepConfig.key === 'esi' || this.activeStepConfig.key === 'lwf';
  }

  get activeRecords(): StatutoryOverrideRecord[] {
    const list = this.recordsByType[this.activeStepConfig.key] || [];
    const query = this.searchTerm.trim().toLowerCase();
    if (!query) {
      return list;
    }
    return list.filter(item =>
      (item.employeeNumber || '').toLowerCase().includes(query) ||
      (item.employeeName || '').toLowerCase().includes(query) ||
      (item.comment || '').toLowerCase().includes(query)
    );
  }

  get totalRecords(): number {
    return this.activeRecords.length;
  }

  get totalPages(): number {
    return this.totalRecords === 0 ? 0 : Math.ceil(this.totalRecords / this.pageSize);
  }

  get pagedRecords(): StatutoryOverrideRecord[] {
    if (this.totalRecords === 0) {
      return [];
    }
    const start = (this.currentPage - 1) * this.pageSize;
    return this.activeRecords.slice(start, start + this.pageSize);
  }

  get paginationRangeText(): string {
    if (this.totalRecords === 0) {
      return '0 to 0 of 0';
    }
    const start = (this.currentPage - 1) * this.pageSize + 1;
    const end = Math.min(this.currentPage * this.pageSize, this.totalRecords);
    return `${start} to ${end} of ${this.totalRecords}`;
  }

  get pageIndicatorText(): string {
    if (this.totalPages === 0) {
      return 'Page 0 of 0';
    }
    return `Page ${this.currentPage} of ${this.totalPages}`;
  }

  setStep(stepNumber: number) {
    if (stepNumber < 1 || stepNumber > 4) {
      return;
    }
    this.currentStep = stepNumber;
    this.searchTerm = '';
    this.currentPage = 1;
  }

  onSearchChange() {
    this.currentPage = 1;
  }

  goToPage(page: number) {
    if (this.totalPages === 0) {
      return;
    }
    this.currentPage = Math.max(1, Math.min(page, this.totalPages));
  }

  handleBack() {
    if (this.currentStep > 1) {
      this.setStep(this.currentStep - 1);
    } else {
      this.closeWorkflow();
    }
  }

  saveAndContinue() {
    this.persistOverridesToStorage();
    this.toaster.showSuccess(`${this.activeStepConfig.sectionTitle} saved`);
    if (this.currentStep < 4) {
      this.setStep(this.currentStep + 1);
    }
  }

  saveAndClose() {
    this.persistOverridesToStorage();
    this.toaster.showSuccess('Statutory overrides saved successfully');
    this.closeWorkflow();
  }

  markAsComplete() {
    this.persistOverridesToStorage();
    this.http
      .post<any>(`${this.apiUrl}/api/payroll/v2/statutory-overrides/mark-complete`, {
        month: this.selectedMonth,
        financialYear: this.financialYear
      })
      .subscribe({
        next: () => {
          this.updateStepCompletedInLocalStorage();
          this.toaster.showSuccess('Step 6: Override (PT, ESI, TDS, LWF) marked as complete!');
          this.closeWorkflow();
        },
        error: () => {
          this.updateStepCompletedInLocalStorage();
          this.toaster.showSuccess('Step 6: Override (PT, ESI, TDS, LWF) marked as complete!');
          this.closeWorkflow();
        }
      });
  }

  closeWorkflow() {
    this.router.navigate(['/finance/dashboard'], {
      queryParams: { month: this.selectedMonth }
    });
  }

  // ─── ADD / EDIT MODAL ─────────────────────────────────────────────────────

  get filteredEmployees(): WorkingEmployee[] {
    const source = this.activeStepConfig.key === 'tds'
      ? this.tdsEligibleEmployees
      : this.workingEmployees;
    const q = (this.empSearch || '').trim().toLowerCase();
    if (!q) {
      return source;
    }
    return source.filter(emp =>
      (emp.employee_name || '').toLowerCase().includes(q) ||
      (emp.employee_code || '').toLowerCase().includes(q) ||
      (emp.department || '').toLowerCase().includes(q) ||
      (emp.designation || '').toLowerCase().includes(q)
    );
  }

  get selectedEmployeeLabel(): string {
    if (!this.selectedEmployee) {
      return this.isLoadingEmployees ? 'Loading employees...' : 'Select an employee...';
    }
    return `${this.selectedEmployee.employee_code} - ${this.selectedEmployee.employee_name}`;
  }

  selectEmployee(emp: WorkingEmployee) {
    this.selectedEmployee = emp;
    this.formState.employeeNumber = emp.employee_code;
    this.formState.employeeName = emp.employee_name;
    this.formState.grossSalary = emp.monthly_salary || 0;

    const key = this.activeStepConfig.key;
    if (key === 'pt') {
      this.formState.regularAmount = emp.regular_pt ?? 0;
      this.formState.overrideAmount = 0;
    } else if (key === 'tds') {
      this.formState.regularAmount = emp.regular_tds ?? 0;
      this.formState.overrideAmount = 0;
    } else if (key === 'esi') {
      this.formState.employeeRegularAmount = emp.regular_esi_employee ?? 0;
      this.formState.employerRegularAmount = emp.regular_esi_employer ?? 0;
      this.formState.employeeOverrideAmount = 0;
      this.formState.employerOverrideAmount = 0;
    } else if (key === 'lwf') {
      this.formState.employeeRegularAmount = emp.regular_lwf_employee ?? 0;
      this.formState.employerRegularAmount = emp.regular_lwf_employer ?? 0;
      this.formState.employeeOverrideAmount = 0;
      this.formState.employerOverrideAmount = 0;
    }

    this.empDropdownOpen = false;
    this.empSearch = '';
  }

  openAddModal() {
    this.formState = this.createEmptyForm();
    this.selectedEmployee = null;
    this.empSearch = '';
    this.empDropdownOpen = false;
    this.showAddModal = true;
    if (this.workingEmployees.length === 0 && !this.isLoadingEmployees) {
      this.loadWorkingEmployees();
    }
  }

  openEditModal(record: StatutoryOverrideRecord) {
    this.formState = {
      id: record.id,
      employeeNumber: record.employeeNumber,
      employeeName: record.employeeName,
      grossSalary: record.grossSalary,
      regularAmount: record.regularAmount,
      overrideAmount: record.overrideAmount,
      employeeRegularAmount: record.employeeRegularAmount,
      employeeOverrideAmount: record.employeeOverrideAmount,
      employerRegularAmount: record.employerRegularAmount,
      employerOverrideAmount: record.employerOverrideAmount,
      comment: record.comment
    };
    this.selectedEmployee =
      this.workingEmployees.find(e => e.employee_code === record.employeeNumber) || null;
    this.empSearch = '';
    this.empDropdownOpen = false;
    this.showAddModal = true;
  }

  closeAddModal() {
    this.showAddModal = false;
    this.empDropdownOpen = false;
    this.empSearch = '';
    this.selectedEmployee = null;
    this.formState = this.createEmptyForm();
  }

  saveOverrideRecord() {
    const empNo = this.formState.employeeNumber.trim();
    const empName = this.formState.employeeName.trim();
    if (!empNo || !empName) {
      this.toaster.showWarning('Please select an employee from the dropdown');
      return;
    }

    const type = this.activeStepConfig.key;
    const payload = {
      employee_id: this.selectedEmployee?.id || 0,
      employee_code: empNo,
      employee_name: empName,
      override_type: type,
      month: this.selectedMonth,
      override_month: this.monthLabel,
      gross_salary: Number(this.formState.grossSalary || 0),
      regular_amount: Number(this.formState.regularAmount || 0),
      override_amount: Number(this.formState.overrideAmount || 0),
      employee_regular_amount: Number(this.formState.employeeRegularAmount || 0),
      employee_override_amount: Number(this.formState.employeeOverrideAmount || 0),
      employer_regular_amount: Number(this.formState.employerRegularAmount || 0),
      employer_override_amount: Number(this.formState.employerOverrideAmount || 0),
      comment: (this.formState.comment || '').trim()
    };

    const isNumericId = this.formState.id && /^\d+$/.test(String(this.formState.id));
    const req$ = isNumericId
      ? this.http.put<any>(`${this.apiUrl}/api/payroll/v2/statutory-overrides/${this.formState.id}`, payload)
      : this.http.post<any>(`${this.apiUrl}/api/payroll/v2/statutory-overrides`, payload);

    req$.subscribe({
      next: res => {
        if (res?.success && res.record) {
          const saved = this.mapApiRecord(res.record);
          const list = this.recordsByType[type];
          const idx = list.findIndex(r => String(r.id) === String(saved.id) || r.employeeNumber === saved.employeeNumber);
          if (idx >= 0) {
            list[idx] = saved;
          } else {
            this.recordsByType[type] = [saved, ...list];
          }
          this.persistOverridesToStorage();
          this.toaster.showSuccess(
            `${isNumericId ? 'Updated' : 'Saved'} ${type.toUpperCase()} override for FY ${this.financialYear}`
          );
          this.closeAddModal();
        } else {
          this.toaster.showError(res?.error || 'Failed to save override');
        }
      },
      error: err => {
        console.error('Error saving statutory override:', err);
        this.toaster.showError(err?.error?.error || 'Failed to save statutory override');
      }
    });
  }

  deleteOverrideRecord(record: StatutoryOverrideRecord) {
    const type = this.activeStepConfig.key;
    const isNumericId = record.id && /^\d+$/.test(String(record.id));
    const removeLocally = () => {
      this.recordsByType[type] = this.recordsByType[type].filter(r => r.id !== record.id);
      if (this.currentPage > this.totalPages && this.totalPages > 0) {
        this.currentPage = this.totalPages;
      }
      this.persistOverridesToStorage();
      this.toaster.showSuccess('Override removed');
    };

    if (!isNumericId) {
      removeLocally();
      return;
    }

    this.http.delete<any>(`${this.apiUrl}/api/payroll/v2/statutory-overrides/${record.id}`).subscribe({
      next: () => removeLocally(),
      error: err => {
        console.error('Error deleting statutory override:', err);
        this.toaster.showError('Failed to delete statutory override');
      }
    });
  }

  formatAmount(value: number): string {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 2
    }).format(value || 0);
  }

  // ─── HELPERS ──────────────────────────────────────────────────────────────

  private createEmptyForm(): OverrideFormState {
    return {
      id: null,
      employeeNumber: '',
      employeeName: '',
      grossSalary: null,
      regularAmount: null,
      overrideAmount: null,
      employeeRegularAmount: null,
      employeeOverrideAmount: null,
      employerRegularAmount: null,
      employerOverrideAmount: null,
      comment: ''
    };
  }

  private formatMonthLabel(yearMonth: string): string {
    const [yStr, mStr] = (yearMonth || '2026-11').split('-');
    const monthNum = parseInt(mStr, 10);
    const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    return `${months[monthNum - 1] || 'NOV'}-${yStr || '2026'}`;
  }

  private loadTdsEligibleEmployees() {
    this.http
      .get<any>(`${this.apiUrl}/api/payroll/v2/statutory-overrides/tds-eligible?month=${this.selectedMonth}`)
      .subscribe({
        next: res => {
          if (res?.success && Array.isArray(res.employees)) {
            this.tdsEligibleEmployees = res.employees;
          }
        },
        error: err => {
          console.warn('Could not load TDS-eligible employees:', err);
        }
      });
  }

  private loadWorkingEmployees() {
    this.isLoadingEmployees = true;
    this.http
      .get<any>(`${this.apiUrl}/api/payroll/v2/salaries-on-hold-arrears?month=${this.selectedMonth}`)
      .subscribe({
        next: res => {
          const list = res?.employees || res?.data?.employees || (Array.isArray(res?.data) ? res.data : []);
          if (Array.isArray(list) && list.length > 0) {
            this.isLoadingEmployees = false;
            this.workingEmployees = list;
            this.enrichEmployeesWithStatutoryData();
          } else {
            this.loadEmployeesFromPayrollPreview();
          }
        },
        error: err => {
          console.warn('Could not load employees from salaries-on-hold-arrears, falling back to payroll preview:', err);
          this.loadEmployeesFromPayrollPreview();
        }
      });
  }

  private loadEmployeesFromPayrollPreview() {
    const [yStr, mStr] = (this.selectedMonth || '2026-11').split('-');
    const previewYear = parseInt(yStr, 10) || 2026;
    const previewMonth = parseInt(mStr, 10) || 11;

    this.payrollApi.previewPayroll({ year: previewYear, month: previewMonth, limit: 500 }).subscribe({
      next: res => {
        this.isLoadingEmployees = false;
        const previewList = res?.data?.detailedPreview;
        if (Array.isArray(previewList) && previewList.length > 0) {
          this.workingEmployees = previewList.map((p: any) => {
            const firstLast = `${p.FirstName || p.first_name || ''} ${p.LastName || p.last_name || ''}`.trim();
            const empName =
              p.employee_name ||
              p.full_name ||
              p.FullName ||
              p.name ||
              firstLast ||
              p.employee_number ||
              p.employee_code ||
              '';
            return {
              id: p.employee_id || p.id || 0,
              employee_code: p.employee_number || p.employee_code || '',
              employee_name: empName,
              department: p.department || p.department_name || '',
              designation: p.designation || p.designation_name || '',
              monthly_salary: Number(p.total_earnings ?? p.monthly_gross ?? 0) || 0,
              annual_ctc: Number(p.annual_ctc ?? 0) || 0,
              regular_pt: Number(p.professional_tax ?? 0) || 0,
              regular_tds: Number(p.tds ?? 0) || 0,
              regular_esi_employee: Number(p.esi_employee ?? 0) || 0,
              regular_esi_employer: Number(p.esi_employer ?? 0) || 0,
              regular_lwf_employee: Number(p.lwf_employee ?? 0) || 0,
              regular_lwf_employer: Number(p.lwf_employer ?? 0) || 0
            };
          });
          this.enrichEmployeesWithStatutoryData();
        }
      },
      error: err => {
        this.isLoadingEmployees = false;
        console.warn('Could not load employees from payroll preview:', err);
      }
    });
  }

  private enrichEmployeesWithStatutoryData() {
    this.payrollApi.getPayrollDashboard(this.selectedMonth).subscribe({
      next: res => {
        const cards = res?.data?.outcome?.statutoryCards;
        if (!cards) return;

        const ptMap = this.buildEmpAmountMap(cards.professionalTax?.employees, 'amount');
        const tdsMap = this.buildEmpAmountMap(cards.incomeTax?.employees, 'amount');
        const esiEmpMap = this.buildEmpAmountMap(cards.esi?.employees, 'employeeShare');
        const esiEmprMap = this.buildEmpAmountMap(cards.esi?.employees, 'employerShare');

        this.workingEmployees = this.workingEmployees.map(emp => {
          const idKey = String(emp.id);
          const codeKey = String(emp.employee_code || '').trim().toUpperCase();
          return {
            ...emp,
            regular_pt: ptMap.get(idKey) ?? ptMap.get(codeKey) ?? emp.regular_pt ?? 0,
            regular_tds: tdsMap.get(idKey) ?? tdsMap.get(codeKey) ?? emp.regular_tds ?? 0,
            regular_esi_employee: esiEmpMap.get(idKey) ?? esiEmpMap.get(codeKey) ?? emp.regular_esi_employee ?? 0,
            regular_esi_employer: esiEmprMap.get(idKey) ?? esiEmprMap.get(codeKey) ?? emp.regular_esi_employer ?? 0
          };
        });
      },
      error: err => {
        console.warn('Could not load statutory card breakdown:', err);
      }
    });

    const [yStr, mStr] = (this.selectedMonth || '2026-11').split('-');
    const previewYear = parseInt(yStr, 10) || 2026;
    const previewMonth = parseInt(mStr, 10) || 11;

    this.payrollApi.previewPayroll({ year: previewYear, month: previewMonth, limit: 500 }).subscribe({
      next: res => {
        const previewList = res?.data?.detailedPreview;
        if (!Array.isArray(previewList) || previewList.length === 0) return;

        const previewMap = new Map<string, any>();
        previewList.forEach((p: any) => {
          if (p.employee_id) previewMap.set(String(p.employee_id), p);
          if (p.employee_number) previewMap.set(String(p.employee_number).trim().toUpperCase(), p);
        });

        this.workingEmployees = this.workingEmployees.map(emp => {
          const p = previewMap.get(String(emp.id)) || previewMap.get(String(emp.employee_code || '').trim().toUpperCase());
          if (!p) return emp;

          const getComp = (...aliases: string[]): number => {
            if (!Array.isArray(p.components)) return 0;
            for (const alias of aliases) {
              const found = p.components.find((c: any) =>
                (c.name && c.name.toLowerCase() === alias.toLowerCase()) ||
                (c.code && c.code.toLowerCase() === alias.toLowerCase())
              );
              if (found) return Number(found.amount) || 0;
            }
            return 0;
          };

          const ptVal = Number(p.professional_tax ?? getComp('Professional Tax', 'PROF_TAX', 'PT'));
          const tdsVal = Number(p.tds ?? getComp('TDS', 'Income Tax', 'INCOME_TAX'));
          const esiEmpVal = Number(p.esi_employee ?? getComp('ESI Employee', 'ESI_EMP'));
          const esiEmprVal = Number(p.esi_employer ?? getComp('ESI Employer', 'ESI_EMPR'));
          const lwfEmpVal = Number(p.lwf_employee ?? getComp('LWF Employee', 'LWF_EMP'));
          const lwfEmprVal = Number(p.lwf_employer ?? getComp('LWF Employer', 'LWF_EMPR'));

          return {
            ...emp,
            monthly_salary: Number(p.total_earnings ?? p.monthly_gross ?? emp.monthly_salary) || emp.monthly_salary,
            regular_pt: ptVal || emp.regular_pt || 0,
            regular_tds: tdsVal || emp.regular_tds || 0,
            regular_esi_employee: esiEmpVal || emp.regular_esi_employee || 0,
            regular_esi_employer: esiEmprVal || emp.regular_esi_employer || 0,
            regular_lwf_employee: lwfEmpVal || emp.regular_lwf_employee || 0,
            regular_lwf_employer: lwfEmprVal || emp.regular_lwf_employer || 0
          };
        });
      },
      error: err => {
        console.warn('Could not load payroll preview statutory breakdown:', err);
      }
    });
  }

  private buildEmpAmountMap(list: any[] | undefined, field: string): Map<string, number> {
    const map = new Map<string, number>();
    if (!Array.isArray(list)) return map;
    list.forEach(item => {
      const val = Number(item?.[field]) || 0;
      if (item?.employeeId) map.set(String(item.employeeId), val);
      if (item?.employeeNumber) map.set(String(item.employeeNumber).trim().toUpperCase(), val);
    });
    return map;
  }

  private computeFinancialYear(yearMonth: string): string {
    const [yStr, mStr] = (yearMonth || '2026-11').split('-');
    const year = parseInt(yStr, 10) || 2026;
    const monthNum = parseInt(mStr, 10) || 11;
    const startYear = monthNum >= 4 ? year : year - 1;
    return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
  }

  private mapApiRecord(row: any): StatutoryOverrideRecord {
    return {
      id: String(row.id),
      employeeId: row.employee_id,
      type: String(row.override_type || 'pt').toLowerCase() as OverrideStepKey,
      financialYear: row.financial_year,
      employeeNumber: row.employee_code || '',
      employeeName: row.employee_name || '',
      grossSalary: Number(row.gross_salary || 0),
      regularAmount: Number(row.regular_amount || 0),
      overrideAmount: Number(row.override_amount || 0),
      employeeRegularAmount: Number(row.employee_regular_amount || 0),
      employeeOverrideAmount: Number(row.employee_override_amount || 0),
      employerRegularAmount: Number(row.employer_regular_amount || 0),
      employerOverrideAmount: Number(row.employer_override_amount || 0),
      overrideMonth: row.override_month || this.monthLabel,
      comment: row.comment || ''
    };
  }

  private loadOverrides() {
    this.http
      .get<any>(`${this.apiUrl}/api/payroll/v2/statutory-overrides?month=${this.selectedMonth}`)
      .subscribe({
        next: res => {
          if (res?.success) {
            if (res.financialYear) this.financialYear = res.financialYear;
            const grouped: Record<OverrideStepKey, StatutoryOverrideRecord[]> = {
              pt: [],
              esi: [],
              tds: [],
              lwf: []
            };
            (res.records || []).forEach((row: any) => {
              const mapped = this.mapApiRecord(row);
              if (grouped[mapped.type]) {
                grouped[mapped.type].push(mapped);
              }
            });
            this.recordsByType = grouped;
            this.persistOverridesToStorage();
          } else {
            this.loadOverridesFromStorage();
          }
        },
        error: () => {
          this.loadOverridesFromStorage();
        }
      });
  }

  private get storageKey(): string {
    return `payroll_statutory_overrides_fy_${this.financialYear}`;
  }

  private loadOverridesFromStorage() {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        this.recordsByType = {
          pt: Array.isArray(parsed?.pt) ? parsed.pt : [],
          esi: Array.isArray(parsed?.esi) ? parsed.esi : [],
          tds: Array.isArray(parsed?.tds) ? parsed.tds : [],
          lwf: Array.isArray(parsed?.lwf) ? parsed.lwf : []
        };
      }
    } catch (e) {
      console.warn('Could not load statutory overrides from localStorage:', e);
    }
  }

  private persistOverridesToStorage() {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.recordsByType));
    } catch (e) {
      console.warn('Could not save statutory overrides to localStorage:', e);
    }
  }

  private updateStepCompletedInLocalStorage() {
    try {
      const key = `payroll_steps_${this.selectedMonth}`;
      const saved = localStorage.getItem(key);
      const steps: any[] = saved ? JSON.parse(saved) : [];
      const nowStr = new Date().toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      });
      const step6 = steps.find(s => s.id === 6);
      if (step6) {
        step6.completed = true;
        step6.subtitle = `Confirmed on ${nowStr}`;
      } else {
        steps.push({ id: 6, completed: true, subtitle: `Confirmed on ${nowStr}` });
      }
      localStorage.setItem(key, JSON.stringify(steps));
    } catch (e) {
      console.warn('Could not update localStorage step state:', e);
    }
  }
}
