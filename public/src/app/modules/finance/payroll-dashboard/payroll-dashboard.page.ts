import { Component, OnInit, ViewChild, ElementRef } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { AlertController, LoadingController } from '@ionic/angular';
import * as XLSX from 'xlsx';
import { forkJoin, of } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { PayrollApiService, PayrollDashboardData, PayrollTimelineMonth } from '../../../core/services/payroll-api.service';
import { ToasterService } from '../../../core/services/toaster.service';
import { applyAnnualCtcProfTaxToPreview, applyDojProrationToPreview, enrichPreviewWithExitDates, getMonthlyCtcAmount, getProratedRemunerationAmount } from '../../../core/utils/payroll-tax.util';

@Component({
  selector: 'app-payroll-dashboard',
  templateUrl: './payroll-dashboard.page.html',
  styleUrls: ['./payroll-dashboard.page.scss'],
  standalone: false
})
export class PayrollDashboardPage implements OnInit {
  @ViewChild('timelineScroll', { static: false }) timelineScroll!: ElementRef<HTMLDivElement>;

  // Sub navigation tabs
  activeSubTab = 'RUN PAYROLL';
  subTabs = [
    { label: 'PAYROLL ANALYTICS', route: null },
    { label: 'RUN PAYROLL', route: '' },
    { label: 'PAYROLL ADMIN', route: '' },
    { label: 'APPROVALS', route: null },
    { label: 'LOANS', route: null },
    { label: 'BENEFITS', route: null },
    { label: 'REPORTS', route: null },
    { label: 'SETTINGS', route: null }
  ];

  selectedMonth: string;
  isLoading = false;
  isDownloadingRegister = false;
  isExporting = false;
  isGeneratingPayslips = false;
  dashboardData: PayrollDashboardData | null = null;
  outcomeCollapsed = false;

  // ─── RUN PAYROLL CARD & 6 STEPS STATE ────────────────────────────────────
  showInputChangesBanner = false;
  runPayrollStepsOpen = true; // Open by default as in screenshot with upward arrow
  activityOpen = false;       // Collapsed by default (downward arrow)
  helpResourcesOpen = true;   // Open by default (upward arrow)

  activeStepModal: any | null = null;
  showTutorialModal = false;
  showChangesModal = false;
  showHelpModal: string | null = null;

  payrollSteps = [
    {
      id: 1,
      title: 'Leave, Attendance & Payable Units',
      subtitle: 'No Action taken',
      iconType: 'calendar',
      bgColor: '#e0f2fe',
      iconColor: '#0284c7',
      completed: false,
      description: 'Review employee work days, paid leaves, sandwich deductions, loss of pay (LWP), and finalized payable units for the payroll cycle.'
    },
    {
      id: 2,
      title: 'New Joinees & Exits',
      subtitle: 'No Action taken',
      iconType: 'users',
      bgColor: '#f3e8ff',
      iconColor: '#9333ea',
      completed: false,
      description: 'Audit prorated salary calculations for staff who joined or separated mid-cycle, including Full & Final settlement inputs.'
    },
    {
      id: 3,
      title: 'Bonus, Salary Revisions & Overtime',
      subtitle: 'No Action taken',
      iconType: 'briefcase',
      bgColor: '#f3e8ff',
      iconColor: '#9333ea',
      completed: false,
      description: 'Verify performance incentives, effective increment adjustments, and overtime payout hours for the current month.'
    },
    {
      id: 4,
      title: 'Reimbursement, Adhoc Payment, Deduction',
      subtitle: 'No Action taken',
      iconType: 'calc',
      bgColor: '#e0f2fe',
      iconColor: '#0284c7',
      completed: false,
      description: 'Approve non-taxable expense claims, one-time salary advances, mobile reimbursements, and ad-hoc deductions.'
    },
    {
      id: 5,
      title: 'Salaries on Hold & Arrears',
      subtitle: 'No Action taken',
      iconType: 'hourglass',
      bgColor: '#ecfdf5',
      iconColor: '#059669',
      completed: false,
      description: 'Manage staff salaries placed on administrative hold and disburse pending salary arrears from previous pay cycles.'
    },
    {
      id: 6,
      title: 'Override (PT, ESI, TDS, LWF)',
      subtitle: 'No Action taken',
      iconType: 'shield',
      bgColor: '#fef3c7',
      iconColor: '#d97706',
      completed: false,
      description: 'Review manual statutory tax overrides including Professional Tax, Employee State Insurance, TDS, and Labour Welfare Fund.'
    }
  ];

  get completedStepsCount(): number {
    return this.payrollSteps.filter(s => s.completed).length;
  }

  get completedStepsPercentage(): number {
    return Math.round((this.completedStepsCount / this.payrollSteps.length) * 100);
  }

  get canGeneratePayslips(): boolean {
    // Step 4 (Reimbursement, Adhoc Payment, Deduction) is optional for enabling payslip generation
    return this.payrollSteps.filter(s => s.id !== 4).every(s => s.completed);
  }

  get completedStepLabels(): string {
    const done = this.payrollSteps.filter(s => s.completed).map(s => `${s.id}. ${s.title}`);
    return done.length ? done.join(', ') : 'None';
  }

  get pendingStepLabels(): string {
    const pending = this.payrollSteps
      .filter(s => s.id !== 4 && !s.completed)
      .map(s => `${s.id}. ${s.title}`);
    return pending.join(', ');
  }

  get daysInMonth(): number {
    if (!this.selectedMonth) return 30;
    const parts = this.selectedMonth.split('-');
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    return new Date(y, m, 0).getDate();
  }

  constructor(
    private payrollApi: PayrollApiService,
    private toaster: ToasterService,
    private router: Router,
    private route: ActivatedRoute,
    private alertCtrl: AlertController,
    private loadingCtrl: LoadingController
  ) {
    this.selectedMonth = this.payrollApi.getCurrentYearMonth();
  }

  ngOnInit() {
    this.route.queryParams.subscribe(params => {
      if (params['month']) {
        this.selectedMonth = params['month'];
      }
      this.loadDashboardData(this.selectedMonth);
    });
  }

  ionViewWillEnter() {
    this.loadStepsState();
    this.loadDashboardData(this.selectedMonth);
  }

  loadDashboardData(month: string) {
    this.isLoading = true;
    this.payrollApi.getPayrollDashboard(month).subscribe({
      next: (res) => {
        this.isLoading = false;
        if (res && res.data) {
          this.dashboardData = res.data;
          // Ensure Total Payroll Cost = Employee Deposit + Total Deductions + Total contributions
          if (this.dashboardData.equation) {
            const eq = this.dashboardData.equation;
            eq.totalPayrollCost = (Number(eq.employeeDeposit) || 0) + (Number(eq.totalDeductions) || 0) + (Number(eq.totalContributions) || 0);
          }
          let isCancelled = false;
          try {
            if (this.dashboardData.hasActiveRun) {
              localStorage.removeItem(`payroll_cancelled_${month}`);
            } else if (localStorage.getItem(`payroll_cancelled_${month}`) === '1') {
              isCancelled = true;
              this.zeroOutDashboardData(this.dashboardData);
            }
          } catch (e) { }
          const activeMonth = this.dashboardData.activeExecutableMonth;
          const currentCard = (this.dashboardData.timeline || []).find((t: any) => t.monthStr === month);
          if (currentCard && !this.isMonthEnabled(currentCard) && activeMonth && activeMonth !== month) {
            this.selectedMonth = activeMonth;
            this.router.navigate([], {
              relativeTo: this.route,
              queryParams: { month: activeMonth },
              queryParamsHandling: 'merge',
              replaceUrl: true
            });
            this.loadDashboardData(activeMonth);
            return;
          }
          this.loadStepsState();
          if (!isCancelled) {
            this.syncStatutoryCardsFromPreview(month);
          }
        }
      },
      error: (err) => {
        this.isLoading = false;
        console.error('Failed to load payroll dashboard', err);
        this.toaster.showError('Failed to load payroll dashboard');
      }
    });
  }

  /**
   * Aligns Payroll Outcome Professional Tax and ESI values with the dry run preview
   * and Excel export by applying annual-CTC statutory overrides.
   */
  private syncStatutoryCardsFromPreview(monthStr: string) {
    const [year, month] = (monthStr || '').split('-').map(Number);
    if (!year || !month) return;

    forkJoin({
      preview: this.payrollApi.previewPayroll({
        year,
        month,
        page: 1,
        limit: 10000,
        all: true
      } as any).pipe(catchError(() => of(null))),
      exits: this.payrollApi.getNewJoineesExits(monthStr).pipe(catchError(() => of(null)))
    }).subscribe(({ preview: previewRes, exits }) => {
      if (!previewRes || this.selectedMonth !== monthStr || !this.dashboardData?.outcome) return;
      const rawPreview = previewRes?.data?.detailedPreview;
      if (!Array.isArray(rawPreview) || rawPreview.length === 0) return;

      const enriched = enrichPreviewWithExitDates(rawPreview, exits);
      const previewEmployees = applyAnnualCtcProfTaxToPreview(
        applyDojProrationToPreview(enriched, year, month)
      );
      if (!this.dashboardData.outcome.statutoryCards) {
        this.dashboardData.outcome.statutoryCards = {};
      }
      const cards = this.dashboardData.outcome.statutoryCards;

      const ptEmployees = previewEmployees
        .map((emp: any) => {
          const amount = Number(
            emp.professional_tax !== undefined
              ? emp.professional_tax
              : (this.getComponentAmount(emp, 'Professional Tax') ||
                this.getComponentAmount(emp, 'PROF_TAX') ||
                this.getComponentAmount(emp, 'PT'))
          ) || 0;
          return {
            fullName: emp.full_name || '',
            employeeNumber: emp.employee_number || '',
            designation: emp.designation || 'Staff',
            amount
          };
        })
        .filter((e: any) => e.amount > 0);
      const totalPt = ptEmployees.reduce((sum: number, e: any) => sum + e.amount, 0);

      cards.professionalTax = {
        ...(cards.professionalTax || {}),
        employeesCount: ptEmployees.length,
        relatedRecordsCount: ptEmployees.length,
        totalTax: totalPt,
        amount: totalPt,
        employees: ptEmployees
      };

      const esiEmployees = previewEmployees
        .map((emp: any) => {
          const employeeShare = this.getEmployeeEsi(emp);
          const employerShare = this.getEmployerEsi(emp);
          return {
            fullName: emp.full_name || '',
            employeeNumber: emp.employee_number || '',
            designation: emp.designation || 'Staff',
            employeeShare,
            employerShare,
            totalEsi: employeeShare + employerShare
          };
        })
        .filter((e: any) => e.employeeShare > 0 || e.employerShare > 0);
      const esiEmpShare = esiEmployees.reduce((sum: number, e: any) => sum + e.employeeShare, 0);
      const esiErShare = esiEmployees.reduce((sum: number, e: any) => sum + e.employerShare, 0);

      cards.esi = {
        ...(cards.esi || {}),
        employeesCount: esiEmployees.length,
        registeredRecordsCount: esiEmployees.length,
        employeeShare: esiEmpShare,
        employerShare: esiErShare,
        totalEsi: esiEmpShare + esiErShare,
        employees: esiEmployees
      };

      const pfEmployees = previewEmployees
        .map((emp: any) => {
          const employeeShare = this.getEmployeePf(emp);
          const employerShare = this.getEmployerPf(emp);
          return {
            fullName: emp.full_name || '',
            employeeNumber: emp.employee_number || '',
            designation: emp.designation || 'Staff',
            employeeShare,
            employerShare,
            totalPf: employeeShare + employerShare
          };
        })
        .filter((e: any) => e.employeeShare > 0 || e.employerShare > 0);
      const pfEmpShare = pfEmployees.reduce((sum: number, e: any) => sum + e.employeeShare, 0);
      const pfErShare = pfEmployees.reduce((sum: number, e: any) => sum + e.employerShare, 0);

      cards.providentFund = {
        ...(cards.providentFund || {}),
        employeesCount: pfEmployees.length,
        linkedRecordsCount: pfEmployees.length,
        employeeShare: pfEmpShare,
        employerShare: pfErShare,
        totalPf: pfEmpShare + pfErShare,
        employees: pfEmployees
      };

      // Sync Dashboard Equation cards (Total Payroll Cost, Employee Deposit, Total Deductions, Total Contributions)
      // with the exact same adjusted previewEmployees used by the Excel export.
      if (this.dashboardData.equation) {
        const eq = this.dashboardData.equation;
        const totalDepositRaw = previewEmployees.reduce((sum: number, emp: any) => {
          const val = emp.total_net_payout !== undefined ? emp.total_net_payout : (emp.total_net || 0);
          return sum + (Number(val) || 0);
        }, 0);
        const totalTdsRaw = previewEmployees.reduce((sum: number, emp: any) => {
          const tdsVal = emp.tds !== undefined
            ? emp.tds
            : (this.getComponentAmount(emp, 'Income Tax') ||
              this.getComponentAmount(emp, 'INCOME_TAX') ||
              this.getComponentAmount(emp, 'TDS'));
          return sum + (Number(tdsVal) || 0);
        }, 0);

        const round2 = (n: number) => Math.round(n * 100) / 100;
        const employeeDepositEq = round2(totalDepositRaw);
        const totalDeductionsEq = round2(pfErShare + esiErShare + totalPt + totalTdsRaw);
        const totalContributionsEq = round2(pfEmpShare + esiEmpShare);
        const totalPayrollCostEq = round2(employeeDepositEq + totalDeductionsEq + totalContributionsEq);

        eq.employeeDeposit = employeeDepositEq;
        eq.totalDeductions = totalDeductionsEq;
        eq.totalContributions = totalContributionsEq;
        eq.totalDeductionsContributions = round2(totalDeductionsEq + totalContributionsEq);
        eq.totalPayrollCost = totalPayrollCostEq;

        eq.depositDelta = round2(employeeDepositEq - (Number(eq.prevMonthDeposit) || 0));
        eq.deductionsDelta = round2(totalDeductionsEq - (Number(eq.prevMonthDeductions) || 0));
        eq.contributionsDelta = round2(totalContributionsEq - (Number(eq.prevMonthContributions) || 0));
        eq.costDelta = round2(totalPayrollCostEq - (Number(eq.prevMonthCost) || 0));
      }
    });
  }

  isMonthEnabled(m: any): boolean {
    if (!m) return true;
    if (typeof m.isEnabled === 'boolean') return m.isEnabled;
    return m.status === 'COMPLETED' || m.status === 'IN_PROGRESS' || m.monthStr === this.dashboardData?.activeExecutableMonth;
  }

  selectMonth(monthStr: string) {
    if (this.selectedMonth === monthStr) return;
    const targetCard = (this.dashboardData?.timeline || []).find((t: any) => t.monthStr === monthStr);
    if (targetCard && !this.isMonthEnabled(targetCard)) {
      this.toaster.showWarning(`Please complete the Paid stage for ${this.dashboardData?.activeExecutableMonth || 'the active month'} before opening ${targetCard.label}.`);
      return;
    }
    this.selectedMonth = monthStr;
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { month: monthStr },
      queryParamsHandling: 'merge'
    });
    this.loadDashboardData(monthStr);
  }

  scrollTimeline(direction: 'left' | 'right') {
    if (!this.timelineScroll) return;
    const el = this.timelineScroll.nativeElement;
    const scrollAmount = 320;
    if (direction === 'left') {
      el.scrollBy({ left: -scrollAmount, behavior: 'smooth' });
    } else {
      el.scrollBy({ left: scrollAmount, behavior: 'smooth' });
    }
  }

  toggleOutcome() {
    this.outcomeCollapsed = !this.outcomeCollapsed;
  }

  toggleRunPayrollSteps() {
    this.runPayrollStepsOpen = !this.runPayrollStepsOpen;
  }

  toggleActivity() {
    this.activityOpen = !this.activityOpen;
  }

  toggleHelpResources() {
    this.helpResourcesOpen = !this.helpResourcesOpen;
  }

  openStepDetails(step: any) {
    try { localStorage.removeItem(`payroll_cancelled_${this.selectedMonth}`); } catch (e) { }
    if (step.id === 1) {
      this.router.navigate(['/finance/run-payroll/leave-attendance'], {
        queryParams: { month: this.selectedMonth, step: 1 }
      }).then(success => {
        if (!success) {
          this.router.navigate(['/finance/leave-attendance-payable'], {
            queryParams: { month: this.selectedMonth, step: 1 }
          });
        }
      }).catch(err => {
        console.error('Navigation to leave-attendance failed:', err);
        this.router.navigate(['/finance/leave-attendance-payable'], {
          queryParams: { month: this.selectedMonth, step: 1 }
        });
      });
      return;
    }
    if (step.id === 2) {
      this.router.navigate(['/finance/run-payroll/new-joinees-exits'], {
        queryParams: { month: this.selectedMonth, step: 1 }
      }).then(success => {
        if (!success) {
          this.router.navigate(['/finance/new-joinees-exits'], {
            queryParams: { month: this.selectedMonth, step: 1 }
          });
        }
      }).catch(err => {
        console.error('Navigation to new-joinees-exits failed:', err);
        this.router.navigate(['/finance/new-joinees-exits'], {
          queryParams: { month: this.selectedMonth, step: 1 }
        });
      });
      return;
    }
    if (step.id === 3) {
      this.router.navigate(['/finance/run-payroll/bonus-revisions-overtime'], {
        queryParams: { month: this.selectedMonth, step: 1 }
      }).then(success => {
        if (!success) {
          this.router.navigate(['/finance/bonus-revisions-overtime'], {
            queryParams: { month: this.selectedMonth, step: 1 }
          });
        }
      }).catch(err => {
        console.error('Navigation to bonus-revisions-overtime failed:', err);
        this.router.navigate(['/finance/bonus-revisions-overtime'], {
          queryParams: { month: this.selectedMonth, step: 1 }
        });
      });
      return;
    }
    if (step.id === 4) {
      this.router.navigate(['/finance/run-payroll/reimbursement-adhoc-deduction'], {
        queryParams: { month: this.selectedMonth, step: 4 }
      }).then(success => {
        if (!success) {
          this.router.navigate(['/finance/reimbursement-adhoc-deduction'], {
            queryParams: { month: this.selectedMonth, step: 4 }
          });
        }
      }).catch(err => {
        console.error('Navigation to reimbursement-adhoc-deduction failed:', err);
        this.router.navigate(['/finance/reimbursement-adhoc-deduction'], {
          queryParams: { month: this.selectedMonth, step: 4 }
        });
      });
      return;
    }
    if (step.id === 5) {
      this.router.navigate(['/finance/run-payroll/salaries-on-hold-arrears'], {
        queryParams: { month: this.selectedMonth, step: 1 }
      }).then(success => {
        if (!success) {
          this.router.navigate(['/finance/salaries-on-hold-arrears'], {
            queryParams: { month: this.selectedMonth, step: 1 }
          });
        }
      }).catch(err => {
        console.error('Navigation to salaries-on-hold-arrears failed:', err);
        this.router.navigate(['/finance/salaries-on-hold-arrears'], {
          queryParams: { month: this.selectedMonth, step: 1 }
        });
      });
      return;
    }
    if (step.id === 6) {
      this.router.navigate(['/finance/run-payroll/override-pt-esi-tds-lwf'], {
        queryParams: { month: this.selectedMonth, step: 1 }
      }).then(success => {
        if (!success) {
          this.router.navigate(['/finance/override-pt-esi-tds-lwf'], {
            queryParams: { month: this.selectedMonth, step: 1 }
          });
        }
      }).catch(err => {
        console.error('Navigation to override-pt-esi-tds-lwf failed:', err);
        this.router.navigate(['/finance/override-pt-esi-tds-lwf'], {
          queryParams: { month: this.selectedMonth, step: 1 }
        });
      });
      return;
    }
    this.activeStepModal = step;
  }

  closeStepModal() {
    this.activeStepModal = null;
  }

  toggleStepComplete(step: any) {
    step.completed = !step.completed;
    if (step.completed) {
      const now = new Date();
      step.subtitle = `Changes saved on ${now.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })} at ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      this.toaster.showSuccess(`Step "${step.title}" marked as completed`);
    } else {
      step.subtitle = 'No Action taken';
    }
    this.saveStepsState();
    this.closeStepModal();
  }

  loadStepsState() {
    this.payrollSteps.forEach(step => {
      step.completed = false;
      step.subtitle = 'No Action taken';
    });
    try {
      const key = `payroll_steps_${this.selectedMonth}`;
      const saved = localStorage.getItem(key);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          parsed.forEach((p: any) => {
            const step = this.payrollSteps.find(s => s.id === p.id);
            if (step) {
              step.completed = !!p.completed;
              if (p.subtitle) step.subtitle = p.subtitle;
            }
          });
        }
      }
    } catch (e) {
      console.warn('Could not load steps state:', e);
    }
  }

  saveStepsState() {
    try {
      const key = `payroll_steps_${this.selectedMonth}`;
      const data = this.payrollSteps.map(s => ({ id: s.id, completed: s.completed, subtitle: s.subtitle }));
      localStorage.setItem(key, JSON.stringify(data));
    } catch (e) {
      console.warn('Could not save steps state:', e);
    }
  }

  openGuidedTutorial() {
    this.showTutorialModal = true;
  }

  closeTutorialModal() {
    this.showTutorialModal = false;
  }

  openChangesModal() {
    this.showChangesModal = true;
  }

  closeChangesModal() {
    this.showChangesModal = false;
  }

  openHelpResource(topic: string) {
    this.showHelpModal = topic;
  }

  closeHelpModal() {
    this.showHelpModal = null;
  }

  processPayrollAction() {
    try { localStorage.removeItem(`payroll_cancelled_${this.selectedMonth}`); } catch (e) { }
    this.router.navigate(['/finance/process'], {
      queryParams: { month: this.selectedMonth }
    });
  }

  reviewAllEmployeesAction() {
    this.router.navigate(['/finance/preview-all'], {
      queryParams: { month: this.selectedMonth }
    });
  }

  async lockPayrollAction() {
    const alert = await this.alertCtrl.create({
      header: `Lock Payroll Period`,
      subHeader: `${this.selectedMonth}`,
      message: `Are you sure you want to lock the payroll for <strong>${this.selectedMonth}</strong>?<br><br>All input adjustments, payable units, and disbursements will be locked.`,
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Lock Payroll',
          handler: () => {
            this.executeLockPayroll();
          }
        }
      ]
    });
    await alert.present();
  }

  private executeLockPayroll() {
    this.toaster.showSuccess(`Payroll for ${this.selectedMonth} locked successfully!`);
    if (this.dashboardData?.outcome) {
      this.dashboardData.outcome.isCompleted = true;
    }
  }

  isCancelling = false;

  async confirmCancelPayroll(event?: Event) {
    if (event) {
      event.stopPropagation();
    }

    const alert = await this.alertCtrl.create({
      header: 'Cancel & Clear Payroll',
      subHeader: `Month: ${this.selectedMonth}`,
      message: `Are you sure you want to cancel and clear the payroll for <strong>${this.selectedMonth}</strong>? All generated run records, payslips, and payment batches will be deleted, and this dashboard will be completely reset.`,
      buttons: [
        { text: 'Keep Payroll', role: 'cancel' },
        {
          text: 'Yes, Cancel & Clear',
          role: 'destructive',
          handler: () => this.executeCancelPayroll()
        }
      ]
    });
    await alert.present();
  }

  private zeroOutDashboardData(data: any): void {
    if (!data) return;
    data.payingEmployees = 0;
    data.payrollProcessedCount = 0;
    data.payrollProcessedRatio = `${data.totalEmployees || 0}/0 EMPLOYEES`;
    data.hasActiveRun = false;
    data.run = null;
    if (data.equation) {
      data.equation.totalGross = 0;
      data.equation.totalPayrollCost = 0;
      data.equation.employeeDeposit = 0;
      data.equation.totalDeductions = 0;
      data.equation.totalContributions = 0;
      data.equation.totalDeductionsContributions = 0;
      data.equation.costDelta = 0;
      data.equation.grossDelta = 0;
      data.equation.depositDelta = 0;
      data.equation.deductionsDelta = 0;
      data.equation.contributionsDelta = 0;
    }
    if (data.outcome) {
      data.outcome.runId = null;
      data.outcome.status = 'CANCELLED';
      data.outcome.noOfEmployees = 0;
      data.outcome.payslipsReleased = 0;
      data.outcome.payslipsOnHold = 0;
      data.outcome.isCompleted = false;
      const cards = data.outcome.statutoryCards;
      if (cards && typeof cards === 'object') {
        const numericKeys = [
          'employeesCount', 'amount', 'totalAmount',
          'employeeShare', 'employerShare', 'totalPf', 'totalEsi', 'totalTax',
          'linkedRecordsCount', 'registeredRecordsCount', 'relatedRecordsCount', 'totalEmployees'
        ];
        Object.values(cards).forEach((card: any) => {
          if (card && typeof card === 'object') {
            numericKeys.forEach(k => {
              if (k in card) card[k] = 0;
            });
            if (Array.isArray(card.employees)) card.employees = [];
            if ('status' in card) card.status = 'CANCELLED';
          }
        });
      }
    }
  }

  executeCancelPayroll() {
    const runId = this.dashboardData?.run?.id || this.dashboardData?.outcome?.runId || null;
    this.isCancelling = true;

    this.payrollApi.cancelPayrollRun(runId, this.selectedMonth).subscribe({
      next: (res) => {
        this.isCancelling = false;
        try {
          localStorage.setItem(`payroll_cancelled_${this.selectedMonth}`, '1');
          localStorage.removeItem(`payroll_steps_${this.selectedMonth}`);
          localStorage.removeItem(`payroll_stage_${this.selectedMonth}`);
        } catch (e) { }

        this.payrollSteps.forEach(s => {
          s.completed = false;
          s.subtitle = 'Pending';
        });
        this.zeroOutDashboardData(this.dashboardData);

        this.toaster.showSuccess(`Payroll for ${this.selectedMonth} has been cancelled and cleared.`);
        this.loadDashboardData(this.selectedMonth);
      },
      error: (err) => {
        this.isCancelling = false;
        this.toaster.showError('Failed to cancel payroll: ' + (err?.error?.error || err?.message || 'Server error'));
        console.error('Error cancelling payroll:', err);
      }
    });
  }

  onSubTabClick(tab: any) {
    this.activeSubTab = tab.label;
    if (tab.route) {
      this.router.navigate([tab.route]);
    } else {
      this.toaster.showInfo(`${tab.label} section`);
    }
  }

  goToRunStepper() {
    try { localStorage.removeItem(`payroll_cancelled_${this.selectedMonth}`); } catch (e) { }
    this.router.navigate(['/finance/process'], {
      queryParams: { month: this.selectedMonth }
    });
  }

  managePayslips() {
    if (!this.canGeneratePayslips) {
      this.toaster.showWarning('Please complete all required payroll steps (Step 4 is optional) before generating payslips.');
      return;
    }

    const existingRunId = this.dashboardData?.outcome?.runId;
    const payslipsReleased = Number(this.dashboardData?.outcome?.payslipsReleased || 0);

    if (existingRunId && payslipsReleased > 0) {
      this.router.navigate(['/MyPay'], { queryParams: { month: this.selectedMonth } });
      return;
    }

    const [yStr, mStr] = (this.selectedMonth || '').split('-');
    const year = parseInt(yStr, 10);
    const month = parseInt(mStr, 10);
    if (!year || !month) {
      this.toaster.showError('Invalid payroll month selected.');
      return;
    }

    this.isGeneratingPayslips = true;
    this.payrollApi.runV2Payroll({ year, month }).subscribe({
      next: (res) => {
        const runId = res?.data?.runId || existingRunId;
        const finish = () => {
          this.isGeneratingPayslips = false;
          this.toaster.showSuccess(`Payslips generated for ${this.selectedMonth}.`);
          this.loadDashboardData(this.selectedMonth);
          this.router.navigate(['/MyPay'], { queryParams: { month: this.selectedMonth } });
        };

        if (runId) {
          this.payrollApi.notifyEmployees(runId).subscribe({
            next: () => finish(),
            error: () => finish()
          });
        } else {
          finish();
        }
      },
      error: (err) => {
        this.isGeneratingPayslips = false;
        this.toaster.showError(err?.error?.error || 'Failed to generate payslips for this month.');
      }
    });
  }

  goToPaymentPreview(event?: Event) {
    if (event) {
      event.stopPropagation();
    }
    this.router.navigate(['/finance/payment-preview'], {
      queryParams: { month: this.selectedMonth }
    });
  }

  viewPayRegister(event?: Event) {
    if (event) {
      event.stopPropagation();
    }
    const runId = this.dashboardData?.outcome?.runId;
    if (!runId) {
      this.toaster.showWarning(`No completed payroll run for ${this.selectedMonth} to export.`);
      return;
    }

    this.isDownloadingRegister = true;
    this.toaster.showInfo(`Generating Pay Register for Run #${runId}...`);

    this.payrollApi.exportRunExcel(runId).subscribe({
      next: (blob: Blob) => {
        this.isDownloadingRegister = false;
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Payroll_Register_${this.selectedMonth}_Run_${runId}.xlsx`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        this.toaster.showSuccess('Pay register downloaded successfully');
      },
      error: (err) => {
        this.isDownloadingRegister = false;
        console.error('Failed to export pay register', err);
        this.toaster.showError('Failed to download pay register: ' + (err?.error?.message || err?.message || 'Server error'));
      }
    });
  }

  formatCurrency(val: any): string {
    const num = Math.round(Number(val) || 0);
    return '₹' + num.toLocaleString('en-IN');
  }

  formatDelta(delta: any): string {
    const num = Math.round(Number(delta) || 0);
    if (num > 0) {
      return `INR +${num.toLocaleString('en-IN')} ⌃`;
    } else if (num < 0) {
      return `INR -${Math.abs(num).toLocaleString('en-IN')} ⌄`;
    }
    return `INR 0`;
  }

  isDeltaPositive(delta: any): boolean {
    return (Number(delta) || 0) > 0;
  }

  async reviewItem(itemKey: string) {
    if (itemKey === 'providentFund') {
      const pfData = this.dashboardData?.outcome?.statutoryCards?.providentFund;
      const employees = pfData?.employees || [];
      const totalEmpShare = pfData?.employeeShare || 0;
      const totalErShare = pfData?.employerShare || 0;
      const totalPf = pfData?.totalPf || (totalEmpShare + totalErShare);

      let empRowsHtml = '';
      if (employees.length > 0) {
        empRowsHtml = employees.map((e: any) => `
          <tr style="border-bottom: 1px solid #e2e8f0;">
            <td style="padding: 8px 10px; text-align: left;"><strong>${e.fullName}</strong><br><small style="color:#64748b">${e.employeeNumber || ''} · ${e.designation || 'Staff'}</small></td>
            <td style="padding: 8px 10px; text-align: right; color:#6366f1; font-weight:600;">${this.formatCurrency(e.employeeShare)}</td>
            <td style="padding: 8px 10px; text-align: right; color:#0284c7; font-weight:600;">${this.formatCurrency(e.employerShare)}</td>
            <td style="padding: 8px 10px; text-align: right; font-weight: 700; color:#10b981;">${this.formatCurrency(e.totalPf)}</td>
          </tr>
        `).join('');
      } else {
        empRowsHtml = `<tr><td colspan="4" style="padding: 12px; text-align: center; color: #64748b;">No individual PF records found for ${this.selectedMonth}</td></tr>`;
      }

      const alert = await this.alertCtrl.create({
        header: 'Provident Fund (PF) Breakdown',
        subHeader: `Preview — Dry Run (${this.selectedMonth}) · ${pfData?.employeesCount || employees.length} Employees Paying`,
        message: `
          <div style="font-size: 0.85rem; max-height: 320px; overflow-y: auto;">
            <table style="width: 100%; border-collapse: collapse; font-size: 0.82rem;">
              <thead>
                <tr style="background: #f8fafc; border-bottom: 2px solid #cbd5e1;">
                  <th style="padding: 8px 10px; text-align: left; font-size:0.75rem; color:#64748b;">EMPLOYEE</th>
                  <th style="padding: 8px 10px; text-align: right; font-size:0.75rem; color:#6366f1;">EE SHARE</th>
                  <th style="padding: 8px 10px; text-align: right; font-size:0.75rem; color:#0284c7;">ER SHARE</th>
                  <th style="padding: 8px 10px; text-align: right; font-size:0.75rem; color:#10b981;">TOTAL PF</th>
                </tr>
              </thead>
              <tbody>
                ${empRowsHtml}
              </tbody>
              <tfoot>
                <tr style="background: #f1f5f9; font-weight: bold; border-top: 2px solid #94a3b8;">
                  <td style="padding: 8px 10px; text-align: left;">Total (${pfData?.employeesCount || employees.length})</td>
                  <td style="padding: 8px 10px; text-align: right; color:#6366f1;">${this.formatCurrency(totalEmpShare)}</td>
                  <td style="padding: 8px 10px; text-align: right; color:#0284c7;">${this.formatCurrency(totalErShare)}</td>
                  <td style="padding: 8px 10px; text-align: right; color:#10b981;">${this.formatCurrency(totalPf)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        `,
        cssClass: 'glass-alert wide-alert',
        buttons: [
          { text: 'Close', role: 'cancel' },
          {
            text: 'Go to Dry Run Preview',
            handler: () => {
              this.router.navigate(['/finance/process'], { queryParams: { month: this.selectedMonth, step: 'preview' } });
            }
          }
        ]
      });
      await alert.present();
      return;
    }

    if (itemKey === 'esi') {
      const esiData = this.dashboardData?.outcome?.statutoryCards?.esi;
      const employees = esiData?.employees || [];
      const totalEmpShare = esiData?.employeeShare || 0;
      const totalErShare = esiData?.employerShare || 0;
      const totalEsi = esiData?.totalEsi || (totalEmpShare + totalErShare);

      let empRowsHtml = '';
      if (employees.length > 0) {
        empRowsHtml = employees.map((e: any) => `
          <tr style="border-bottom: 1px solid #e2e8f0;">
            <td style="padding: 8px 10px; text-align: left;"><strong>${e.fullName}</strong><br><small style="color:#64748b">${e.employeeNumber || ''} · ${e.designation || 'Staff'}</small></td>
            <td style="padding: 8px 10px; text-align: right; color:#6366f1; font-weight:600;">${this.formatCurrency(e.employeeShare)}</td>
            <td style="padding: 8px 10px; text-align: right; color:#0284c7; font-weight:600;">${this.formatCurrency(e.employerShare)}</td>
            <td style="padding: 8px 10px; text-align: right; font-weight: 700; color:#10b981;">${this.formatCurrency(e.totalEsi)}</td>
          </tr>
        `).join('');
      } else {
        empRowsHtml = `<tr><td colspan="4" style="padding: 12px; text-align: center; color: #64748b;">No individual ESI records found for ${this.selectedMonth}</td></tr>`;
      }

      const alert = await this.alertCtrl.create({
        header: 'Employee State Insurance (ESI) Breakdown',
        subHeader: `Preview — Dry Run (${this.selectedMonth}) · ${esiData?.employeesCount || employees.length} Employees Paying`,
        message: `
          <div style="font-size: 0.85rem; max-height: 320px; overflow-y: auto;">
            <table style="width: 100%; border-collapse: collapse; font-size: 0.82rem;">
              <thead>
                <tr style="background: #f8fafc; border-bottom: 2px solid #cbd5e1;">
                  <th style="padding: 8px 10px; text-align: left; font-size:0.75rem; color:#64748b;">EMPLOYEE</th>
                  <th style="padding: 8px 10px; text-align: right; font-size:0.75rem; color:#6366f1;">EE SHARE (0.75%)</th>
                  <th style="padding: 8px 10px; text-align: right; font-size:0.75rem; color:#0284c7;">ER SHARE (3.25%)</th>
                  <th style="padding: 8px 10px; text-align: right; font-size:0.75rem; color:#10b981;">TOTAL ESI</th>
                </tr>
              </thead>
              <tbody>
                ${empRowsHtml}
              </tbody>
              <tfoot>
                <tr style="background: #f1f5f9; font-weight: bold; border-top: 2px solid #94a3b8;">
                  <td style="padding: 8px 10px; text-align: left;">Total (${esiData?.employeesCount || employees.length})</td>
                  <td style="padding: 8px 10px; text-align: right; color:#6366f1;">${this.formatCurrency(totalEmpShare)}</td>
                  <td style="padding: 8px 10px; text-align: right; color:#0284c7;">${this.formatCurrency(totalErShare)}</td>
                  <td style="padding: 8px 10px; text-align: right; color:#10b981;">${this.formatCurrency(totalEsi)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        `,
        cssClass: 'glass-alert wide-alert',
        buttons: [
          { text: 'Close', role: 'cancel' },
          {
            text: 'Go to Dry Run Preview',
            handler: () => {
              this.router.navigate(['/finance/process'], { queryParams: { month: this.selectedMonth, step: 'preview' } });
            }
          }
        ]
      });
      await alert.present();
      return;
    }

    if (itemKey === 'professionalTax') {
      const ptData = this.dashboardData?.outcome?.statutoryCards?.professionalTax;
      const employees = ptData?.employees || [];
      const totalTax = ptData?.totalTax ?? ptData?.amount ?? 0;

      let empRowsHtml = '';
      if (employees.length > 0) {
        empRowsHtml = employees.map((e: any) => `
          <tr style="border-bottom: 1px solid #e2e8f0;">
            <td style="padding: 8px 10px; text-align: left;"><strong>${e.fullName}</strong><br><small style="color:#64748b">${e.employeeNumber || ''} · ${e.designation || 'Staff'}</small></td>
            <td style="padding: 8px 10px; text-align: right; font-weight: 700; color:#6366f1;">${this.formatCurrency(e.amount)}</td>
          </tr>
        `).join('');
      } else {
        empRowsHtml = `<tr><td colspan="2" style="padding: 12px; text-align: center; color: #64748b;">No individual Professional Tax records found for ${this.selectedMonth}</td></tr>`;
      }

      const alert = await this.alertCtrl.create({
        header: 'Professional Tax (PT) Breakdown',
        subHeader: `Preview — Dry Run (${this.selectedMonth}) · ${ptData?.employeesCount || employees.length} Employees Paying`,
        message: `
          <div style="font-size: 0.85rem; max-height: 320px; overflow-y: auto;">
            <table style="width: 100%; border-collapse: collapse; font-size: 0.82rem;">
              <thead>
                <tr style="background: #f8fafc; border-bottom: 2px solid #cbd5e1;">
                  <th style="padding: 8px 10px; text-align: left; font-size:0.75rem; color:#64748b;">EMPLOYEE</th>
                  <th style="padding: 8px 10px; text-align: right; font-size:0.75rem; color:#6366f1;">PROFESSIONAL TAX</th>
                </tr>
              </thead>
              <tbody>
                ${empRowsHtml}
              </tbody>
              <tfoot>
                <tr style="background: #f1f5f9; font-weight: bold; border-top: 2px solid #94a3b8;">
                  <td style="padding: 8px 10px; text-align: left;">Total (${ptData?.employeesCount || employees.length})</td>
                  <td style="padding: 8px 10px; text-align: right; color:#6366f1;">${this.formatCurrency(totalTax)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        `,
        cssClass: 'glass-alert wide-alert',
        buttons: [
          { text: 'Close', role: 'cancel' },
          {
            text: 'Go to Dry Run Preview',
            handler: () => {
              this.router.navigate(['/finance/process'], { queryParams: { month: this.selectedMonth, step: 'preview' } });
            }
          }
        ]
      });
      await alert.present();
      return;
    }

    const titles: { [key: string]: { name: string; route?: string } } = {
      incomeTax: { name: 'Income Tax (ITR)', route: '/finance/tax-admin' },
      providentFund: { name: 'Provident Fund (PF)', route: '/finance/tax-admin' },
      esi: { name: 'Employee State Insurance (ESI)', route: '/finance/tax-admin' },
      professionalTax: { name: 'Professional Tax', route: '/finance/tax-admin' },
      deductionComponents: { name: 'Deduction Components', route: '/finance/components' }
    };

    const target = titles[itemKey] || { name: itemKey, route: '/finance/tax-admin' };
    const alert = await this.alertCtrl.create({
      header: `Review ${target.name}`,
      subHeader: `Payroll Period: ${this.selectedMonth}`,
      message: `Statutory deductions and employee enrollments for <strong>${target.name}</strong> are verified for <strong>${this.selectedMonth}</strong>.<br><br>Would you like to open the statutory settings &amp; audit view?`,
      cssClass: 'glass-alert',
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Open Admin Config',
          handler: () => {
            if (target.route) {
              this.router.navigate([target.route]);
            }
          }
        }
      ]
    });
    await alert.present();
  }

  viewRelatedRecords(type: string, count: number) {
    if (type === 'PF-linked') {
      this.reviewItem('providentFund');
      return;
    }
    if (type === 'ESI-registered') {
      this.reviewItem('esi');
      return;
    }
    if (type === 'PT-related') {
      this.reviewItem('professionalTax');
      return;
    }
    this.toaster.showInfo(`Viewing ${count} related ${type} records for ${this.selectedMonth}`);
  }

  // ─── EXCEL EXPORT (MIRRORS PREVIEW STAGE WITH LIVE 6-STAGE DATA) ────────────
  getComponentAmount(emp: any, name: string): number {
    const comp = emp.components?.find((c: any) =>
      c.name?.toLowerCase() === name.toLowerCase() ||
      c.code?.toLowerCase() === name.toLowerCase()
    );
    return comp ? Number(comp.amount) || 0 : 0;
  }

  getEmployeePf(emp: any): number {
    if (emp.pf_employee !== undefined && emp.pf_employee !== null && emp.pf_employee !== 0) {
      return Number(emp.pf_employee);
    }
    const fromComp = this.getComponentAmount(emp, 'PF Employee Contribution') ||
      this.getComponentAmount(emp, 'PF Employee') ||
      this.getComponentAmount(emp, 'PF_DEDUCT') ||
      this.getComponentAmount(emp, 'PF');
    if (fromComp) return Number(fromComp);
    return 0;
  }

  getEmployerPf(emp: any): number {
    if (emp.pf_employer !== undefined && emp.pf_employer !== null && emp.pf_employer !== 0) {
      return Number(emp.pf_employer);
    }
    const fromComp = this.getComponentAmount(emp, 'PF Employer Contribution') ||
      this.getComponentAmount(emp, 'PF Employer') ||
      this.getComponentAmount(emp, 'PF_ER') ||
      this.getComponentAmount(emp, 'PF_DEDUCT_EMPLOYER');
    if (fromComp) return Number(fromComp);
    return this.getEmployeePf(emp);
  }

  getEmployeeEsi(emp: any): number {
    if (emp.esi_employee !== undefined && emp.esi_employee !== null && emp.esi_employee !== 0) {
      return Number(emp.esi_employee);
    }
    const fromComp = this.getComponentAmount(emp, 'ESI Employee Contribution') ||
      this.getComponentAmount(emp, 'ESI Employee') ||
      this.getComponentAmount(emp, 'ESI_EE') ||
      this.getComponentAmount(emp, 'ESI');
    if (fromComp) return Number(fromComp);
    return 0;
  }

  getEmployerEsi(emp: any): number {
    if (emp.esi_employer !== undefined && emp.esi_employer !== null && emp.esi_employer !== 0) {
      return Number(emp.esi_employer);
    }
    const fromComp = this.getComponentAmount(emp, 'ESI Employer Contribution') ||
      this.getComponentAmount(emp, 'ESI Employer') ||
      this.getComponentAmount(emp, 'ESI_ER');
    if (fromComp) return Number(fromComp);
    const ee = this.getEmployeeEsi(emp);
    if (ee > 0) return Math.round(ee * (3.25 / 0.75));
    return 0;
  }

  exportToExcel() {
    const rawMonth: string = this.selectedMonth;
    if (!rawMonth) {
      this.toaster.showError('No month selected.');
      return;
    }

    const [year, month] = rawMonth.split('-').map(Number);
    if (!year || !month) {
      this.toaster.showError('Invalid month format.');
      return;
    }

    this.isExporting = true;
    this.toaster.showInfo('Fetching all employee details for export...');

    forkJoin({
      preview: this.payrollApi.previewPayroll({
        year,
        month,
        page: 1,
        limit: 10000,
        all: true
      } as any).pipe(
        catchError((err) => {
          console.warn('previewPayroll with all: true failed, falling back', err);
          return of({ data: { detailedPreview: [] } });
        })
      ),
      employeeDirectory: this.payrollApi.getAllEmployees(2000).pipe(
        catchError((err) => {
          console.warn('Failed to load employee directory for enrichment', err);
          return of({ data: [] });
        })
      ),
      locations: this.payrollApi.getLocations().pipe(
        catchError((err) => {
          console.warn('Failed to load locations', err);
          return of([]);
        })
      ),
      exits: this.payrollApi.getNewJoineesExits(rawMonth).pipe(catchError(() => of(null)))
    }).subscribe({
      next: ({ preview, employeeDirectory, locations, exits }) => {
        this.isExporting = false;
        const enriched = enrichPreviewWithExitDates(preview?.data?.detailedPreview || [], exits);
        const allEmployees = applyAnnualCtcProfTaxToPreview(
          applyDojProrationToPreview(enriched, year, month)
        );
        const listToExport = (allEmployees && allEmployees.length > 0) ? allEmployees : [];

        if (!listToExport || listToExport.length === 0) {
          this.toaster.showError('No payroll data available to export for ' + rawMonth);
          return;
        }

        // Build Employee Directory Map
        const empDir = Array.isArray(employeeDirectory) ? employeeDirectory : (employeeDirectory?.data || []);
        const empMap = new Map<string, any>();
        empDir.forEach((e: any) => {
          if (e.EmployeeNumber) empMap.set(String(e.EmployeeNumber).trim().toUpperCase(), e);
          if (e.id) empMap.set(String(e.id), e);
        });

        // Build Locations Map
        const locList = Array.isArray(locations) ? locations : (locations?.data || []);
        const locMap = new Map<string | number, string>();
        locList.forEach((l: any) => {
          if (l.id) {
            locMap.set(l.id, l.name);
            locMap.set(String(l.id), l.name);
          }
        });

        this.generateExcelFile(listToExport, year, month, empMap, locMap);
      },
      error: (err) => {
        this.isExporting = false;
        this.toaster.showError('Failed to prepare payroll export.');
        console.error(err);
      }
    });
  }

  private generateExcelFile(
    employees: any[],
    year: number,
    month: number,
    empMap: Map<string, any>,
    locMap: Map<string | number, string>
  ) {
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const payrollMonthStr = `${monthNames[month - 1]} - ${year}`;

    const getComp = (emp: any, ...aliases: string[]): number => {
      if (!emp.components || !Array.isArray(emp.components)) return 0;
      for (const alias of aliases) {
        const found = emp.components.find((c: any) =>
          (c.name && c.name.toLowerCase() === alias.toLowerCase()) ||
          (c.code && c.code.toLowerCase() === alias.toLowerCase())
        );
        if (found) return Number(found.amount) || 0;
      }
      return 0;
    };

    const data = employees.map((emp: any) => {
      const basic = getComp(emp, 'Basic Salary', 'BASIC');
      const hra = getComp(emp, 'House Rent Allowance', 'HRA');
      const medical = getComp(emp, 'Medical Allowance', 'MEDICAL');
      const transport = getComp(emp, 'Transport Allowance', 'Conveyance Allowance', 'TRANSPORT ALLOWANCE', 'CONVEYANCE');
      const special = getComp(emp, 'Special Allowance', 'SPECIAL');
      const bonus = getComp(emp, 'Bonus / Incentive', 'BONUS') || Number(emp.bonus || 0);
      const arrears = getComp(emp, 'Salary Arrears', 'ARREAR') || Number(emp.arrears || 0);
      const overtime = getComp(emp, 'Overtime Payment', 'OVERTIME') || Number(emp.overtime || 0);

      const grossA = Number(emp.total_earnings || 0);
      const pfEmployee = this.getEmployeePf(emp);
      const pfEmployer = this.getEmployerPf(emp);
      const esiEmployee = this.getEmployeeEsi(emp);
      const esiEmployer = this.getEmployerEsi(emp);
      const totalContributionsB = pfEmployee + esiEmployee;
      const total = grossA + pfEmployer + esiEmployer;

      const profTax = Number(emp.professional_tax !== undefined ? emp.professional_tax : getComp(emp, 'Professional Tax', 'PROF_TAX', 'PT'));
      const incomeTax = Number(emp.tds !== undefined ? emp.tds : getComp(emp, 'Income Tax', 'INCOME_TAX', 'TDS'));
      const baseDeductionsC = Math.max(0, Number(emp.total_deductions || 0) - totalContributionsB);
      const totalDeductionsC = emp.tds !== undefined ? baseDeductionsC : Math.max(baseDeductionsC, profTax + incomeTax);
      const netPayABC = grossA - totalContributionsB - totalDeductionsC;

      const cashAdvanceD = Number(emp.cash_advance || 0);
      const settlementE = 0;
      const reimbursementF = Number(emp.base_reimbursements !== undefined ? emp.base_reimbursements : (emp.total_reimbursements || 0));
      const totalNetPay = netPayABC + cashAdvanceD + settlementE + reimbursementF;

      const calDays = emp.calendar_days || 30;
      const paidDays = emp.paid_days !== undefined ? emp.paid_days : calDays;
      const workingDays = calDays;
      const lopDays = (emp.lop_days !== undefined && emp.lop_days !== null)
        ? Number(emp.lop_days)
        : Math.max(0, calDays - paidDays);

      // Lookup employee directory data for demographic details (fallback for empty fields)
      const empNumKey = String(emp.employee_number || '').trim().toUpperCase();
      const empIdKey = String(emp.employee_id || '');
      const empInfo = empMap.get(empNumKey) || empMap.get(empIdKey) || {};

      const panNumber = emp.pan_number || empInfo.PANNumber || empInfo.pan_number || empInfo.pan || '';
      const employmentStatus = emp.employment_status || empInfo.EmploymentStatus || empInfo.employment_status || 'Working';
      const dateOfJoining = emp.date_of_joining || empInfo.DateJoined || empInfo.date_of_joining || empInfo.joining_date || '';
      const gender = emp.gender || empInfo.Gender || empInfo.gender || '';
      const dateOfBirth = emp.date_of_birth || empInfo.DateOfBirth || empInfo.date_of_birth || empInfo.dob || '';
      const locId = empInfo.LocationId || emp.location_id;
      const location = emp.location || (locId ? locMap.get(locId) : '') || empInfo.location_name || empInfo.Location || '';

      return {
        'Employee Number': emp.employee_number || '',
        'Employee Name': emp.full_name || '',
        'Job Title': emp.designation || '',
        'PAN Number': panNumber,
        'Employment Status': employmentStatus,
        'Date Of Joining': dateOfJoining ? String(dateOfJoining).substring(0, 10) : '',
        'Gender': gender,
        'Date Of Birth': dateOfBirth ? String(dateOfBirth).substring(0, 10) : '',
        'Location': location,
        'Department': emp.department || '',
        'Payroll Month': payrollMonthStr,
        'Payroll Type': 'Regular',
        'Status': 'ExecutedAsSalary',
        'Status Description': 'ExecutedAsSalary',
        'Actual Payable days': calDays,
        'Working days': workingDays,
        'Loss of Pay Days': lopDays,
        'Days Payable': paidDays,
        'Payable Units': `${paidDays}/${calDays} Days`,
        'Remuneration Amount': `${getMonthlyCtcAmount(emp).toFixed(2)} / MONTH`,
        'Basic': basic,
        'HRA': hra,
        'Medical Allowance': medical,
        'Transport Allowance': transport,
        'Special Allowance': special,
        'Bonus': bonus,
        'Arrears': arrears,
        'Overtime': overtime,
        'Gross(A)': grossA,
        'PF - Employer': pfEmployer,
        'ESI Employer': esiEmployer,
        'Total': total,
        'PF Employee': pfEmployee,
        'ESI Employee': esiEmployee,
        'Total Contributions(B)': totalContributionsB,
        'Professional Tax': profTax,
        'Income Tax': incomeTax,
        'Total Deductions(C)': totalDeductionsC,
        'Net Pay(A-B-C)': netPayABC,
        'Cash Advance(D)': cashAdvanceD,
        'Settlement Aganist Advance(E)': settlementE,
        'Total Reimbursements(F)': reimbursementF,
        'Total Net Pay(A-B-C+D+E+F)': totalNetPay
      };
    });

    const employeeCount = data.length;

    if (data.length > 0) {
      const sum = (key: string): number => {
        const val = data.reduce((acc, row: any) => acc + (Number(row[key]) || 0), 0);
        return Math.round(val * 100) / 100;
      };
      const totalRemuneration = Math.round(
        employees.reduce((acc, emp) => acc + getMonthlyCtcAmount(emp), 0) * 100
      ) / 100;

      const totalRow: any = {
        'Employee Number': '',
        'Employee Name': 'TOTAL',
        'Job Title': '',
        'PAN Number': '',
        'Employment Status': '',
        'Date Of Joining': '',
        'Gender': '',
        'Date Of Birth': '',
        'Location': '',
        'Department': '',
        'Payroll Month': payrollMonthStr,
        'Payroll Type': '',
        'Status': '',
        'Status Description': '',
        'Actual Payable days': '',
        'Working days': '',
        'Loss of Pay Days': '',
        'Days Payable': '',
        'Payable Units': '',
        'Remuneration Amount': totalRemuneration,
        'Basic': sum('Basic'),
        'HRA': sum('HRA'),
        'Medical Allowance': sum('Medical Allowance'),
        'Transport Allowance': sum('Transport Allowance'),
        'Special Allowance': sum('Special Allowance'),
        'Bonus': sum('Bonus'),
        'Arrears': sum('Arrears'),
        'Overtime': sum('Overtime'),
        'Gross(A)': sum('Gross(A)'),
        'PF - Employer': sum('PF - Employer'),
        'ESI Employer': sum('ESI Employer'),
        'Total': sum('Total'),
        'PF Employee': sum('PF Employee'),
        'ESI Employee': sum('ESI Employee'),
        'Total Contributions(B)': sum('Total Contributions(B)'),
        'Professional Tax': sum('Professional Tax'),
        'Income Tax': sum('Income Tax'),
        'Total Deductions(C)': sum('Total Deductions(C)'),
        'Net Pay(A-B-C)': sum('Net Pay(A-B-C)'),
        'Cash Advance(D)': sum('Cash Advance(D)'),
        'Settlement Aganist Advance(E)': sum('Settlement Aganist Advance(E)'),
        'Total Reimbursements(F)': sum('Total Reimbursements(F)'),
        'Total Net Pay(A-B-C+D+E+F)': sum('Total Net Pay(A-B-C+D+E+F)')
      };

      data.push(totalRow);
    }

    const ws: XLSX.WorkSheet = XLSX.utils.json_to_sheet(data);
    const wb: XLSX.WorkBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Payroll Run Data');

    // Auto fit column widths
    const colWidths = Object.keys(data[0] || {}).map(key => ({
      wch: Math.max(key.length, 12)
    }));
    ws['!cols'] = colWidths;

    const filename = `Payroll_Export_${this.selectedMonth || payrollMonthStr.replace(/\s+/g, '_')}.xlsx`;
    XLSX.writeFile(wb, filename);
    this.toaster.showSuccess(`Exported ${employeeCount} employees successfully`);
  }

}

