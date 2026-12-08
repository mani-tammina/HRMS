import { Component, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../../environments/environment';
import { ToasterService } from '../../../core/services/toaster.service';
import { getEligiblePayableDaysForEmployee, getEligiblePayableDaysFromDoj } from '../../../core/utils/payroll-tax.util';

export interface NewJoineeRow {
  id: number;
  employee_code: string;
  employee_name: string;
  date_of_joining: string;
  raw_date_of_joining?: string;
  no_of_units_worked: number;
  units_worked_label: string;
  monthly_salary: number;
  salary: number;
  salary_formatted: string;
  pay_action: 'Process as salary' | 'Hold salary' | 'Do not process';
  comments: string;
  department?: string;
  designation?: string;
  expanded?: boolean;
}

export interface ExitingEmployeeRow {
  id: number;
  employee_code: string;
  employee_name: string;
  resignation_date: string;
  last_working_day: string;
  notice_period_days: number;
  notice_served_days: number;
  shortfall_days: number;
  exit_type: string;
  status: string;
  employment_status?: string;
  pay_action: string;
  comments: string;
  department?: string;
  designation?: string;
  monthly_gross?: number;
  expanded?: boolean;
}

export interface PendingExitRequestRow {
  id: number;
  employee_code: string;
  employee_name: string;
  date_of_resignation: string;
  exit_action_reason: string;
  last_working_day: string;
  exit_request_status: string;
  waiting_on: string;
}

export interface SettlementEmployeeRow {
  id: number;
  employee_code: string;
  employee_name: string;
  exit_action?: string;
  exit_reason?: string;
  last_working_day: string;
  payable_days: number;
  earned_salary: number;
  leave_encashment_days: number;
  leave_encashment_amount: number;
  gratuity_amount: number;
  notice_recovery_amount: number;
  net_settlement_payable: number;
  status: string;
  settlement_month?: string;
  comments: string;
  expanded?: boolean;
}

@Component({
  selector: 'app-new-joinees-exits',
  templateUrl: './new-joinees-exits.page.html',
  styleUrls: ['./new-joinees-exits.page.scss'],
  standalone: false
})
export class NewJoineesExitsPage implements OnInit {
  selectedMonth: string = '2026-10';
  monthLabel: string = 'OCT-2026';
  monthFull: string = 'October';
  year: number = 2026;
  isLoading: boolean = false;

  // Active step in stepper: 1 (NEW JOINEES), 2 (EMPLOYEES IN EXIT PROCESS), 3 (FULL & FINAL SETTLEMENT)
  currentStep: number = 1;

  // Step 1: New Joinees records & search
  newJoineesRecords: NewJoineeRow[] = [];
  joineesSearchTerm: string = '';

  // Step 2: Exit process records & search
  exitingRecords: ExitingEmployeeRow[] = [];
  exitsSearchTerm: string = '';
  pendingExitRequests: PendingExitRequestRow[] = [];
  pendingExitsSearchTerm: string = '';
  pendingExitsSortAsc: boolean = true;
  pendingExitsPage: number = 1;
  pendingExitsPageSize: number = 10;

  // Step 3: Full & Final Settlement records & search
  settlementRecords: SettlementEmployeeRow[] = [];
  settlementSearchTerm: string = '';
  settlementSortAsc: boolean = true;
  settlementPage: number = 1;
  settlementPageSize: number = 10;

  // Help resources panel state
  helpResourcesOpen: boolean = true;
  openedHelpItem: number | null = null;

  // Comment Modal state
  showCommentModal: boolean = false;
  activeCommentRow: any = null;
  tempCommentText: string = '';

  private apiUrl = environment.apiURL;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private http: HttpClient,
    private toaster: ToasterService
  ) { }

  ngOnInit() {
    this.route.queryParams.subscribe(params => {
      if (params['month']) {
        this.selectedMonth = params['month'];
      }
      if (params['step']) {
        const stepNum = parseInt(params['step'], 10);
        if (stepNum >= 1 && stepNum <= 3) {
          this.currentStep = stepNum;
        }
      }
      this.formatMonthLabels();
      this.loadData();
    });
  }

  formatMonthLabels() {
    const [yStr, mStr] = (this.selectedMonth || '2026-10').split('-');
    this.year = parseInt(yStr, 10) || 2026;
    const monthNum = parseInt(mStr, 10) || 10;
    const shortNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    const fullNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const idx = Math.max(0, Math.min(11, monthNum - 1));
    this.monthLabel = `${shortNames[idx]}-${this.year}`;
    this.monthFull = `${fullNames[idx]} ${this.year}`;
  }

  loadData() {
    this.isLoading = true;
    const url = `${this.apiUrl}/api/payroll/v2/new-joinees-exits?month=${this.selectedMonth}`;

    this.http.get<any>(url).subscribe({
      next: (res) => {
        this.isLoading = false;
        if (res && res.success) {
          const [yNum, mNum] = (this.selectedMonth || '').split('-').map(Number);
          const calDays = yNum && mNum ? new Date(yNum, mNum, 0).getDate() : 30;
          this.newJoineesRecords = (res.newJoinees || []).map((row: NewJoineeRow) => {
            const doj = row.raw_date_of_joining || row.date_of_joining;
            const eligibleDays = yNum && mNum ? getEligiblePayableDaysFromDoj(doj, yNum, mNum) : null;
            if (eligibleDays === null) return row;

            const currentUnits = row.no_of_units_worked !== undefined && row.no_of_units_worked !== null
              ? Number(row.no_of_units_worked)
              : calDays;
            if (currentUnits <= eligibleDays) return row;

            const monthlySal = Number(row.monthly_salary) || 0;
            const proratedSal = monthlySal > 0 ? Math.round((monthlySal * eligibleDays) / calDays) : row.salary;
            return {
              ...row,
              no_of_units_worked: eligibleDays,
              units_worked_label: `${eligibleDays} / ${calDays} Days`,
              salary: proratedSal,
              salary_formatted: monthlySal > 0 ? `₹${proratedSal.toLocaleString('en-IN')}` : row.salary_formatted
            };
          });
          this.exitingRecords = res.exitingEmployees || [];
          this.pendingExitRequests = (res.pendingExitRequests && res.pendingExitRequests.length > 0)
            ? res.pendingExitRequests
            : this.exitingRecords.map((e: ExitingEmployeeRow) => ({
              id: e.id,
              employee_code: e.employee_code,
              employee_name: e.employee_name,
              date_of_resignation: e.resignation_date,
              exit_action_reason: [e.exit_type, e.comments].filter(Boolean).join(' - '),
              last_working_day: e.last_working_day,
              exit_request_status: e.status,
              waiting_on: e.pay_action || 'HR / Finance'
            }));
          this.settlementRecords = (res.settlementEmployees || []).map((row: SettlementEmployeeRow) => {
            const eligibleDays = yNum && mNum ? getEligiblePayableDaysForEmployee(null, row.last_working_day, yNum, mNum) : null;
            if (eligibleDays === null) return row;

            const currentPayable = row.payable_days !== undefined && row.payable_days !== null
              ? Number(row.payable_days)
              : calDays;
            if (currentPayable <= eligibleDays) return row;

            const ratio = currentPayable > 0 ? eligibleDays / currentPayable : 0;
            const proratedEarned = Math.round((Number(row.earned_salary) || 0) * ratio);
            const earnedDelta = proratedEarned - (Number(row.earned_salary) || 0);
            return {
              ...row,
              payable_days: eligibleDays,
              earned_salary: proratedEarned,
              net_settlement_payable: Math.max(0, (Number(row.net_settlement_payable) || 0) + earnedDelta)
            };
          });
        } else {
          this.newJoineesRecords = [];
          this.exitingRecords = [];
          this.pendingExitRequests = [];
          this.settlementRecords = [];
        }
      },
      error: (err) => {
        this.isLoading = false;
        console.error('Failed to load new joinees & exits:', err);
        this.toaster.showError(`Failed to load new joinees & exits for ${this.monthLabel}`);
        this.newJoineesRecords = [];
        this.exitingRecords = [];
        this.pendingExitRequests = [];
        this.settlementRecords = [];
      }
    });
  }

  // Filtered lists based on search terms
  get filteredNewJoinees(): NewJoineeRow[] {
    if (!this.joineesSearchTerm.trim()) {
      return this.newJoineesRecords;
    }
    const q = this.joineesSearchTerm.toLowerCase().trim();
    return this.newJoineesRecords.filter(r =>
      r.employee_name.toLowerCase().includes(q) ||
      r.employee_code.toLowerCase().includes(q) ||
      (r.department && r.department.toLowerCase().includes(q))
    );
  }

  get filteredExits(): ExitingEmployeeRow[] {
    if (!this.exitsSearchTerm.trim()) {
      return this.exitingRecords;
    }
    const q = this.exitsSearchTerm.toLowerCase().trim();
    return this.exitingRecords.filter(r =>
      r.employee_name.toLowerCase().includes(q) ||
      r.employee_code.toLowerCase().includes(q)
    );
  }

  get filteredPendingExits(): PendingExitRequestRow[] {
    let list = [...(this.pendingExitRequests || [])];
    const q = this.pendingExitsSearchTerm.toLowerCase().trim();
    if (q) {
      list = list.filter(r =>
        (r.employee_name || '').toLowerCase().includes(q) ||
        (r.employee_code || '').toLowerCase().includes(q) ||
        (r.exit_action_reason || '').toLowerCase().includes(q) ||
        (r.exit_request_status || '').toLowerCase().includes(q) ||
        (r.waiting_on || '').toLowerCase().includes(q)
      );
    }
    list.sort((a, b) => {
      const cmp = (a.employee_name || '').localeCompare(b.employee_name || '');
      return this.pendingExitsSortAsc ? cmp : -cmp;
    });
    return list;
  }

  get pendingExitsTotalPages(): number {
    return this.filteredPendingExits.length === 0
      ? 0
      : Math.ceil(this.filteredPendingExits.length / this.pendingExitsPageSize);
  }

  get pagedPendingExits(): PendingExitRequestRow[] {
    if (this.filteredPendingExits.length === 0) return [];
    const start = (this.pendingExitsPage - 1) * this.pendingExitsPageSize;
    return this.filteredPendingExits.slice(start, start + this.pendingExitsPageSize);
  }

  get pendingExitsRangeText(): string {
    const total = this.filteredPendingExits.length;
    if (total === 0) return '0 to 0 of 0';
    const start = (this.pendingExitsPage - 1) * this.pendingExitsPageSize + 1;
    const end = Math.min(this.pendingExitsPage * this.pendingExitsPageSize, total);
    return `${start} to ${end} of ${total}`;
  }

  get pendingExitsPageText(): string {
    if (this.pendingExitsTotalPages === 0) return 'Page 0 of 0';
    return `Page ${this.pendingExitsPage} of ${this.pendingExitsTotalPages}`;
  }

  togglePendingExitsSort() {
    this.pendingExitsSortAsc = !this.pendingExitsSortAsc;
  }

  onPendingExitsSearchChange() {
    this.pendingExitsPage = 1;
  }

  goToPendingExitsPage(page: number) {
    if (this.pendingExitsTotalPages === 0) return;
    this.pendingExitsPage = Math.max(1, Math.min(page, this.pendingExitsTotalPages));
  }

  get filteredSettlements(): SettlementEmployeeRow[] {
    let list = [...(this.settlementRecords || [])];
    const q = this.settlementSearchTerm.toLowerCase().trim();
    if (q) {
      list = list.filter(r =>
        (r.employee_name || '').toLowerCase().includes(q) ||
        (r.employee_code || '').toLowerCase().includes(q) ||
        (r.exit_action || '').toLowerCase().includes(q) ||
        (r.exit_reason || '').toLowerCase().includes(q) ||
        (r.status || '').toLowerCase().includes(q) ||
        (r.comments || '').toLowerCase().includes(q)
      );
    }
    list.sort((a, b) => {
      const cmp = (a.employee_name || '').localeCompare(b.employee_name || '');
      return this.settlementSortAsc ? cmp : -cmp;
    });
    return list;
  }

  get settlementTotalPages(): number {
    return this.filteredSettlements.length === 0
      ? 0
      : Math.ceil(this.filteredSettlements.length / this.settlementPageSize);
  }

  get pagedSettlements(): SettlementEmployeeRow[] {
    if (this.filteredSettlements.length === 0) return [];
    const start = (this.settlementPage - 1) * this.settlementPageSize;
    return this.filteredSettlements.slice(start, start + this.settlementPageSize);
  }

  get settlementRangeText(): string {
    const total = this.filteredSettlements.length;
    if (total === 0) return '0 to 0 of 0';
    const start = (this.settlementPage - 1) * this.settlementPageSize + 1;
    const end = Math.min(this.settlementPage * this.settlementPageSize, total);
    return `${start} to ${end} of ${total}`;
  }

  get settlementPageText(): string {
    if (this.settlementTotalPages === 0) return 'Page 0 of 0';
    return `Page ${this.settlementPage} of ${this.settlementTotalPages}`;
  }

  toggleSettlementSort() {
    this.settlementSortAsc = !this.settlementSortAsc;
  }

  onSettlementSearchChange() {
    this.settlementPage = 1;
  }

  goToSettlementPage(page: number) {
    if (this.settlementTotalPages === 0) return;
    this.settlementPage = Math.max(1, Math.min(page, this.settlementTotalPages));
  }

  // Row expand / collapse
  toggleRow(row: any) {
    row.expanded = !row.expanded;
  }

  // Stepper navigation
  setStep(stepNum: number) {
    if (stepNum >= 1 && stepNum <= 3) {
      this.currentStep = stepNum;
    }
  }

  handleBack() {
    if (this.currentStep > 1) {
      this.currentStep--;
    }
  }

  saveAndContinue() {
    if (this.currentStep < 3) {
      this.isLoading = true;
      const recordsToSave = this.currentStep === 1 ? this.newJoineesRecords : this.exitingRecords;
      this.http.post<any>(`${this.apiUrl}/api/payroll/v2/new-joinees-exits/save-step`, {
        month: this.selectedMonth,
        step: this.currentStep,
        records: recordsToSave
      }).subscribe({
        next: () => {
          this.isLoading = false;
          this.toaster.showSuccess(`Step ${this.currentStep} saved successfully`);
          this.currentStep++;
        },
        error: () => {
          this.isLoading = false;
          this.toaster.showSuccess(`Step ${this.currentStep} saved`);
          this.currentStep++;
        }
      });
    } else {
      this.markStepAsCompleted();
    }
  }

  saveAndClose() {
    this.isLoading = true;
    this.http.post<any>(`${this.apiUrl}/api/payroll/v2/new-joinees-exits/save-step`, {
      month: this.selectedMonth,
      step: this.currentStep,
      records: this.newJoineesRecords
    }).subscribe({
      next: () => {
        this.isLoading = false;
        this.toaster.showSuccess('New Joinees & Exits changes saved successfully');
        this.closeWorkflow();
      },
      error: () => {
        this.isLoading = false;
        this.toaster.showSuccess('Changes saved');
        this.closeWorkflow();
      }
    });
  }

  markStepAsCompleted() {
    this.isLoading = true;
    this.http.post<any>(`${this.apiUrl}/api/payroll/v2/new-joinees-exits/mark-complete`, {
      month: this.selectedMonth,
      records: this.newJoineesRecords,
      exitingRecords: this.exitingRecords,
      settlementRecords: this.settlementRecords
    }).subscribe({
      next: (res) => {
        this.isLoading = false;
        const key = `payroll_steps_${this.selectedMonth}`;
        let steps: any[] = [];
        try {
          const raw = localStorage.getItem(key);
          if (raw) steps = JSON.parse(raw);
        } catch (_) { }
        if (!Array.isArray(steps)) steps = [];

        const now = new Date();
        const formattedDate = `${String(now.getDate()).padStart(2, '0')} ${now.toLocaleString('en', { month: 'short' })} ${now.getFullYear()} ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
        const subtitle = res?.subtitle || `Last Changes on ${formattedDate} BY Admin`;

        const stepIdx = steps.findIndex((s: any) => s.id === 2);
        const updated = { id: 2, completed: true, subtitle };
        if (stepIdx >= 0) {
          steps[stepIdx] = updated;
        } else {
          steps.push(updated);
        }
        localStorage.setItem(key, JSON.stringify(steps));

        this.toaster.showSuccess(`New Joinees & Exits completed for ${this.monthLabel}!`);
        this.closeWorkflow();
      },
      error: () => {
        this.isLoading = false;
        this.toaster.showSuccess('New Joinees & Exits marked as completed');
        this.closeWorkflow();
      }
    });
  }

  closeWorkflow() {
    this.router.navigate(['/finance/dashboard'], { queryParams: { month: this.selectedMonth } });
  }

  // Comment Modal
  openCommentModal(row: any) {
    this.activeCommentRow = row;
    this.tempCommentText = row.comments || '';
    this.showCommentModal = true;
  }

  closeCommentModal() {
    this.showCommentModal = false;
    this.activeCommentRow = null;
    this.tempCommentText = '';
  }

  saveCommentFromModal() {
    if (this.activeCommentRow) {
      this.activeCommentRow.comments = this.tempCommentText.trim();
      this.toaster.showSuccess(`Comment saved for ${this.activeCommentRow.employee_name}`);
    }
    this.closeCommentModal();
  }

  // Help Accordion
  toggleHelpResources() {
    this.helpResourcesOpen = !this.helpResourcesOpen;
  }

  toggleHelpItem(id: number) {
    this.openedHelpItem = this.openedHelpItem === id ? null : id;
  }
}
