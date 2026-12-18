import { Component, OnInit, OnDestroy, ViewChild } from '@angular/core';
import { Subject, takeUntil } from 'rxjs';
import { ToastController, ModalController } from '@ionic/angular';
import { Router } from '@angular/router';
import { environment } from 'src/environments/environment';

import { EmployeeLeavesService } from '../../../core/services/employee-leaves.service';
import { LeaverequestService } from '../../../core/services/leaverequest.service';
import { RouteGuardService } from '../../../core/services/route-guard.service';
import { EmployeeService } from '../../../core/services/employee.service';
import { AttendanceApiService } from '../../../core/services/attendance-api.service';
import { ManagerTimesheetApprovalsComponent } from '../../../shared/components/manager-timesheet-approvals/manager-timesheet-approvals.component';
import { ManagerLeaveApprovalsComponent } from '../../../shared/components/manager-leave-approvals/manager-leave-approvals.component';
import { ManagerWfhApprovalsComponent } from '../../../shared/components/manager-wfh-approvals/manager-wfh-approvals.component';
import { LeaveRequestComponent } from '../../../shared/components/leave-request/leave-request.component';

@Component({
  selector: 'app-leaves',
  templateUrl: './leaves.page.html',
  styleUrls: ['./leaves.page.scss'],
  standalone: false,
})
export class LeavesPage implements OnInit, OnDestroy {
  @ViewChild(LeaveRequestComponent) leaveRequestComp?: LeaveRequestComponent;
  private destroy$ = new Subject<void>();
  currentYear = new Date().getFullYear();

  /** UI STATE */
  IsOpenleavePopup = false;
  IsOpenCompOffPopup = false;
  isPopupOpen = false;
  selectedLeave: any = null;
  currentMonthFirstDateText = '';

  /** DATA */
  leaveCards: any[] = [];
  leaveRequestsDetails: any[] = [];
  teamAttendanceSummary: any = null;
  attendanceLopDays: number = 0; // LOP days from attendance API (absences + LOP-code leaves)
  pendingLeaves: any[] = [];
  historyLeaves: any[] = [];
  combinedLopDays: number = 0;

  /** MANAGER / ROLE */
  isManager = false;
  userRole: string | null = null;
  initializingLeaves = false;
  needsInitialization = false;

  env = '';

  constructor(
    private employeeLeaves: EmployeeLeavesService,
    private leaveRequestService: LeaverequestService,
    private routeGuardService: RouteGuardService,
    private employeeService: EmployeeService,
    private attendanceApi: AttendanceApiService,
    private toastCtrl: ToastController,
    private modalCtrl: ModalController,
    private router: Router,
  ) { }

  availableYears: number[] = [];
  planStartMonth: number = 4;
  hoveredSegment: any = null;
  animateEnter = true;

  getLeaveTypeColor(nameOrCode: string): string {
    const text = (nameOrCode || '').toLowerCase();
    if (text.includes('sick') || text === 'sl') return '#10b981'; // Emerald Green
    if (text.includes('casual') || text === 'cl') return '#8b5cf6'; // Vivid Purple
    if (text.includes('marriage') || text === 'ml') return '#f59e0b'; // Warm Amber/Orange
    if (text.includes('comp') || text === 'comp_off') return '#0284c7'; // Sky Blue
    if (text.includes('unpaid') || text.includes('loss') || text === 'lop') return '#f43f5e'; // Coral Red
    if (text.includes('bereavement') || text === 'bl') return '#6366f1'; // Indigo
    return '#1F74BB';
  }

  getLeaveShortcut(nameOrCode: string): string {
    const text = (nameOrCode || '').toLowerCase();
    if (text.includes('casual') || text === 'cl') return 'CL';
    if (text.includes('sick') || text === 'sl') return 'SL';
    if (text.includes('marriage') || text === 'ml') return 'ML';
    if (text.includes('comp') || text === 'comp_off') return 'COMP';
    if (text.includes('earned') || text === 'el') return 'EL';
    if (text.includes('unpaid') || text.includes('loss') || text === 'lop') return 'LOP';
    if (text.includes('bereavement') || text === 'bl') return 'BL';
    if (text.includes('maternity')) return 'MAT';
    if (text.includes('paternity')) return 'PAT';
    return (nameOrCode || 'LV').substring(0, 3).toUpperCase();
  }

  get consumedLeaveTypesData() {
    const consumedList: any[] = [];

    for (const card of this.leaveCards) {
      const usedVal = card.isLOP ? (Number(this.combinedLopDays) || 0) : (Number(card.used) || 0);
      if (usedVal > 0) {
        const color = this.getLeaveTypeColor(card.title || card.code);
        const shortcut = this.getLeaveShortcut(card.title || card.code);
        consumedList.push({
          title: card.title,
          shortcut: shortcut,
          used: usedVal,
          color: color,
          code: card.code,
        });
      }
    }

    const totalUsed = consumedList.reduce((acc, curr) => acc + curr.used, 0);
    const R = 40;
    const C = 2 * Math.PI * R;

    let accumulatedOffset = 0;
    const segments = consumedList.map((item) => {
      const ratio = totalUsed > 0 ? item.used / totalUsed : 0;
      const strokeDasharray = `${ratio * C} ${C}`;
      const strokeDashoffset = -accumulatedOffset;
      accumulatedOffset += ratio * C;

      return {
        ...item,
        ratio,
        strokeDasharray,
        strokeDashoffset,
      };
    });

    return {
      totalUsed,
      consumedList,
      segments,
      hasData: consumedList.length > 0,
    };
  }

  hoveredMonthlyBar: any = null;
  monthlyStatsData: { [key: string]: number } = {};

  loadMonthlyAttendanceStats() {
    const sMonth = Number(this.planStartMonth) || 4;
    const baseYear = this.currentYear;

    for (let i = 0; i < 12; i++) {
      const monthIdx = (sMonth - 1 + i) % 12;
      const mNum = monthIdx + 1;
      const year = (mNum < sMonth) ? baseYear + 1 : baseYear;

      const startDate = `${year}-${String(mNum).padStart(2, '0')}-01`;
      const lastDay = new Date(year, mNum, 0).getDate();
      const endDate = `${year}-${String(mNum).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

      this.attendanceApi.getMonthlyReport({ startDate, endDate, month: mNum, year }).subscribe({
        next: (res: any) => {
          const summary = res?.summary || res || {};
          const leaveDays = Number(summary.leave_days || 0);
          const lopDays = Number(summary.lop_days || 0);
          const absentDays = Number(summary.absent_days || 0);
          const halfDays = Number(summary.half_days || 0) * 0.5;

          const totalAttLeaves = leaveDays + lopDays;
          const key = `${year}-${mNum}`;
          const currentVal = this.monthlyStatsData[key] || 0;

          if (totalAttLeaves > currentVal) {
            this.monthlyStatsData = {
              ...this.monthlyStatsData,
              [key]: totalAttLeaves,
            };
            this.updateMonthlyLeaveStats();
          }
        },
        error: () => { }
      });
    }
  }

  calculateMonthlyConsumedLeaves() {
    const monthlyMap: { [key: string]: number } = {};

    const leaves = this.leaveRequestsDetails || [];
    for (const req of leaves) {
      const status = (req.status || '').toUpperCase();
      if (status === 'APPROVED' || status === 'RELIEVED' || status === 'SUCCESS') {
        const start = new Date(req.from_date || req.start_date);
        const end = new Date(req.to_date || req.end_date);

        if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
          let curr = new Date(start);
          const last = new Date(end);
          curr.setHours(0, 0, 0, 0);
          last.setHours(0, 0, 0, 0);

          const daysCount = Number(req.days) || 1;
          const totalCalendarDays = Math.max(1, Math.round((last.getTime() - curr.getTime()) / (1000 * 3600 * 24)) + 1);
          const perDayWeight = daysCount / totalCalendarDays;

          while (curr <= last) {
            const key = `${curr.getFullYear()}-${curr.getMonth() + 1}`;
            monthlyMap[key] = (monthlyMap[key] || 0) + perDayWeight;
            curr.setDate(curr.getDate() + 1);
          }
        }
      }
    }

    if (this.combinedLopDays > 0) {
      const today = new Date();
      const key = `${today.getFullYear()}-${today.getMonth() + 1}`;
      if (!monthlyMap[key]) {
        monthlyMap[key] = this.combinedLopDays;
      }
    }

    this.monthlyStatsData = monthlyMap;
    this.updateMonthlyLeaveStats();
    this.loadMonthlyAttendanceStats();
  }

  computedMonthlyStats: { stats: any[], maxDays: number, totalCycleDays: number } = { stats: [], maxDays: 4, totalCycleDays: 0 };

  updateMonthlyLeaveStats() {
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const sMonth = Number(this.planStartMonth) || 4;

    const cycleMonths: any[] = [];
    const baseYear = this.currentYear;

    for (let i = 0; i < 12; i++) {
      const monthIdx = (sMonth - 1 + i) % 12;
      const mNum = monthIdx + 1;
      const year = (mNum < sMonth) ? baseYear + 1 : baseYear;
      const key = `${year}-${mNum}`;

      const daysVal = Math.round(((this.monthlyStatsData && this.monthlyStatsData[key]) || 0) * 10) / 10;

      cycleMonths.push({
        label: monthNames[monthIdx],
        monthNum: mNum,
        year: year,
        days: daysVal,
      });
    }

    const maxDays = Math.max(...cycleMonths.map(m => m.days), 4);

    const stats = cycleMonths.map(m => {
      let barHeight = 4;
      if (m.days > 0) {
        barHeight = Math.min(75, Math.max(14, Math.round((m.days / maxDays) * 65 + 10)));
      }
      return {
        ...m,
        barHeight,
      };
    });

    const totalCycleDays = cycleMonths.reduce((sum, m) => sum + m.days, 0);

    this.computedMonthlyStats = {
      stats,
      maxDays,
      totalCycleDays,
    };
  }

  get monthlyLeaveStats() {
    if (!this.computedMonthlyStats.stats || this.computedMonthlyStats.stats.length === 0) {
      this.updateMonthlyLeaveStats();
    }
    return this.computedMonthlyStats;
  }

  trackByMonthLabel(index: number, item: any): string {
    return item.label;
  }

  getPeakMonthlyDays(): number {
    const stats = this.monthlyLeaveStats?.stats || [];
    return stats.reduce((max, m) => Math.max(max, Number(m.days) || 0), 0);
  }

  ionViewWillEnter() {
    this.animateEnter = false;
    setTimeout(() => {
      this.animateEnter = true;
    }, 25);
  }

  getConsumedPercent(used: number, total: number): string {
    if (!total || total <= 0) return '0.0%';
    return `${((used / total) * 100).toFixed(1)}%`;
  }

  getMonthlyBarHeightPercent(days: number, maxDays: number): number {
    if (!days || days <= 0) return 0;
    const cap = Math.max(maxDays || 10, 10);
    return Math.min(100, Math.max(12, Math.round((days / cap) * 100)));
  }

  getBalanceRingDasharray(): string {
    const c = 2 * Math.PI * 27;
    return `${c.toFixed(2)} ${c.toFixed(2)}`;
  }

  getBalanceRingDashoffset(leave: any): number {
    const c = 2 * Math.PI * 27;
    const pct = leave?.isLOP
      ? (this.combinedLopDays > 0 ? 100 : 0)
      : Math.max(0, Math.min(100, Number(leave?.usedPercent) || 0));
    return c * (1 - pct / 100);
  }

  getBalanceLiquidSheenArray(leave: any): string {
    const c = 2 * Math.PI * 28;
    const pct = leave?.isLOP
      ? (this.combinedLopDays > 0 ? 100 : 0)
      : Math.max(0, Math.min(100, Number(leave?.usedPercent) || 0));
    if (pct <= 0) return `0 ${c.toFixed(2)}`;
    const arcLen = Math.max(14, (c * pct / 100) * 0.35);
    return `${arcLen.toFixed(2)} ${c.toFixed(2)}`;
  }

  getWaterFillTopPercent(leave: any): number {
    if (leave?.isLOP) {
      return this.combinedLopDays > 0 ? 42 : 82;
    }
    const allocated = Number(leave?.allocated_days) || 0;
    const available = Number(leave?.available) || 0;
    const ratio = allocated > 0 ? Math.max(0, Math.min(1, available / allocated)) : 0;
    const fillPct = Math.round(ratio * 58 + 20); // 20% to 78% fill
    return 100 - fillPct;
  }

  ngOnInit() {
    this.env = environment.apiURL.startsWith('http') ? environment.apiURL : `${environment.apiURL}`;
    this.initYears();
    this.updateRole();
    this.loadLeaveBalance();
    this.getAllLeaves();
    this.loadCurrentMonthLOP();
    this.setCurrentMonthFirstDate();
    if (this.isManager) {
      this.loadTeamAttendanceSummary();
    }
  }

  initYears() {
    const todayYear = new Date().getFullYear();
    this.availableYears = [todayYear, todayYear - 1, todayYear - 2];
  }

  getCycleLabelForYear(year: number, startMonth: number = 4): string {
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const sMonth = Number(startMonth) || 4;
    if (sMonth === 1) {
      return `Jan ${year} - Dec ${year}`;
    }
    const startName = monthNames[sMonth - 1] || 'Apr';
    const endMonthIdx = (sMonth - 2 + 12) % 12;
    const endName = monthNames[endMonthIdx] || 'Mar';
    const endYear = sMonth > 1 ? year + 1 : year;
    return `${startName} ${year} - ${endName} ${endYear}`;
  }

  onYearChange(year: number) {
    if (this.currentYear === year) return;
    this.currentYear = year;
    this.loadLeaveBalance();
    this.getAllLeaves();
  }

  /* ===================== ROLE ===================== */
  private updateRole() {
    this.userRole = this.routeGuardService.userRole?.toLowerCase() || null;
    this.isManager = this.userRole === 'manager' || this.userRole === 'hr';
  }

  /* ===================== LEAVE BALANCE ===================== */
  loadLeaveBalance() {
    this.employeeLeaves.getLeaveBalance(this.currentYear).subscribe({
      next: (res: any) => {
        const balances = res.balances || [];
        this.needsInitialization = res.needs_initialization || false;
        if (balances.length > 0 && balances[0].plan_start_month) {
          this.planStartMonth = balances[0].plan_start_month;
        }

        this.leaveCards = balances.map((item: any) => {
          const code = (item.type_code || '').toUpperCase();
          const isLOP = code === 'LOP';
          const isCasual = code === 'CL' || (item.type_name || '').toLowerCase().includes('casual');
          const allocated = Number(item.allocated_days) || 0;
          const used = Number(item.used_days) || 0;
          const available = (Number(item.available_days) || 0) - (Number(item.pending_days) || 0);

          let accruedSoFar = (item.accrued_so_far !== undefined && item.accrued_so_far !== null)
            ? Number(item.accrued_so_far)
            : this.calculateAccruedSoFar(allocated, item.plan_start_month || 1);

          return {
            title: item.type_name,
            code: code,
            allocated_days: isLOP ? '0' : allocated,
            used,
            available: isLOP ? '0' : available,
            isLOP: isLOP,
            isCasual: isCasual,
            accrued_so_far: accruedSoFar,
            usedPercent: isLOP ? 0 : (allocated > 0 ? Math.round((used / allocated) * 100) : 0),
            bg_color: item.bg_color,
            icon_path: item.icon_path,
          };
        });
      },
      error: err => console.error(err),
    });
  }

  calculateAccruedSoFar(allocatedDays: number, planStartMonth: number = 1): number {
    if (!allocatedDays || allocatedDays <= 0) return 0;
    const now = new Date();
    const currentMonth = now.getMonth() + 1; // 1 to 12
    let monthsElapsed = 0;
    if (currentMonth >= planStartMonth) {
      monthsElapsed = currentMonth - planStartMonth + 1;
    } else {
      monthsElapsed = 12 - planStartMonth + currentMonth + 1;
    }
    monthsElapsed = Math.max(1, Math.min(12, monthsElapsed));

    const base = Math.floor(allocatedDays / 12);
    const remainder = allocatedDays - (base * 12);
    let sum = 0;
    for (let i = 0; i < monthsElapsed; i++) {
      sum += base + (i < remainder ? 1 : 0);
    }
    return sum;
  }

  /* ===================== TEAM ATTENDANCE ===================== */
  loadTeamAttendanceSummary() {
    this.employeeService.getTeamAttendanceReport().subscribe({
      next: (res: any) => {
        this.teamAttendanceSummary = res;
      },
      error: (err) => console.error('Error fetching team attendance summary:', err)
    });
  }

  /* ===================== ALL LEAVES ===================== */
  getAllLeaves() {
    this.leaveRequestService.getMyLeaves(this.currentYear).subscribe({
      next: (res: any[]) => {
        const mappedLeaves = res.map((item: any) => ({
          id: item.id,
          leave_type: item.type_name,
          type_code: (item.type_code || '').toUpperCase(),
          from_date: item.start_date,
          to_date: item.end_date,
          days: Number(item.total_days),
          status: item.status.toUpperCase(),
          applied_on: item.applied_at,
          reason: item.reason,
          is_half_day: item.is_half_day,
          half_day_session: item.half_day_session,
          isCompOffGrant: false
        }));

        this.leaveRequestService.getMyCompOffRequests().subscribe({
          next: (compOffs: any[]) => {
            const mappedCompOffs = compOffs.map((item: any) => ({
              id: item.id,
              leave_type: 'Comp Off Grant',
              type_code: 'COMP_OFF_GRANT',
              from_date: item.date_worked,
              to_date: item.date_worked,
              days: Number(item.total_days),
              status: item.status.toUpperCase(),
              applied_on: item.created_at,
              reason: item.reason,
              is_half_day: Number(item.total_days) === 0.5,
              half_day_session: Number(item.total_days) === 0.5 ? 'Half Day' : null,
              isCompOffGrant: true,
              approver_name: item.approver_name,
              rejection_reason: item.rejection_reason
            }));

            this.leaveRequestsDetails = [...mappedLeaves, ...mappedCompOffs];
            this.updateHistoryAndPendingLeaves();
          },
          error: err => {
            console.error('Error fetching comp off details:', err);
            this.leaveRequestsDetails = mappedLeaves;
            this.updateHistoryAndPendingLeaves();
          }
        });
      },
      error: err => console.error('Error fetching leave details:', err),
    });
  }

  /* ===================== CURRENT MONTH LOP ===================== */
  loadCurrentMonthLOP() {
    const today = new Date();
    const year = today.getFullYear();
    const month = today.getMonth() + 1;
    const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
    const lastDay = new Date(year, month, 0).getDate();
    const endDate = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

    this.attendanceApi.getMonthlyReport({ startDate, endDate, month, year }).subscribe({
      next: (res: any) => {
        // summary.lop_days = absences × 0.5 + type_code='LOP' leave days
        this.attendanceLopDays = Number(res?.summary?.lop_days ?? res?.lop_days ?? 0);
        this.updateHistoryAndPendingLeaves();
      },
      error: (err) => console.error('Error fetching LOP data:', err),
    });
  }

  /* ===================== MODALS ===================== */
  openLeaveModal() {
    this.IsOpenleavePopup = true;
    setTimeout(() => {
      this.leaveRequestComp?.refresh();
    }, 100);
  }

  closeleavePopup() { this.IsOpenleavePopup = false; }

  openCompOffModal() { this.IsOpenCompOffPopup = true; }

  closeCompOffPopup() { this.IsOpenCompOffPopup = false; }

  openPopup(leave: any) { this.selectedLeave = leave; this.isPopupOpen = true; }

  closePopup() { this.isPopupOpen = false; this.selectedLeave = null; }

  cancellingLeave = false;
  async cancelLeaveRequest(leave: any) {
    if (!leave || !leave.id || leave.id === -1 || leave.id === 'lop-current') {
      this.presentToast('This type of entry cannot be cancelled', 'warning');
      return;
    }

    if (leave.status === 'CANCELLED') {
      this.presentToast('Leave request is already cancelled', 'warning');
      return;
    }

    if (leave.status === 'REJECTED') {
      this.presentToast('Cannot cancel a rejected leave request', 'warning');
      return;
    }

    this.cancellingLeave = true;
    const request$ = leave.isCompOffGrant
      ? this.leaveRequestService.cancelCompOff(leave.id)
      : this.leaveRequestService.cancelLeave(leave.id);

    request$.subscribe({
      next: (res) => {
        const successMsg = leave.isCompOffGrant
          ? 'Comp Off request cancelled successfully'
          : 'Leave request cancelled successfully';
        this.presentToast(successMsg, 'success');
        this.closePopup();
        this.getAllLeaves();
        this.loadLeaveBalance();
        this.cancellingLeave = false;
      },
      error: (err) => {
        console.error('Cancel request error:', err);
        const fallbackMsg = leave.isCompOffGrant
          ? 'Failed to cancel Comp Off request'
          : 'Failed to cancel leave request';
        const msg = err.error?.error || fallbackMsg;
        this.presentToast(msg, 'danger');
        this.cancellingLeave = false;
      }
    });
  }


  async initializeLeaves() {
    this.initializingLeaves = true;
    const employeeId = Number(this.routeGuardService.employeeID);

    if (!employeeId) {
      this.presentToast('User ID not found', 'danger');
      this.initializingLeaves = false;
      return;
    }

    // 1. Get profile to find the leave_plan_id
    this.employeeService.getMyProfile().subscribe({
      next: (profile: any) => {
        const leavePlanId = profile.leave_plan_id || 1; // Default to 1 if not set

        // 2. Call initialization API
        this.employeeLeaves.initializeBalance(this.currentYear).subscribe({
          next: () => {
            this.presentToast('Leave balances initialized successfully', 'success');
            this.loadLeaveBalance(); // Refresh the numbers
            this.initializingLeaves = false;
          },
          error: (err) => {
            console.error('Initialization error:', err);
            this.presentToast('Initialization failed', 'danger');
            this.initializingLeaves = false;
          }
        });
      },
      error: (err) => {
        console.error('Profile fetch error:', err);
        this.presentToast('Could not find leave plan info', 'danger');
        this.initializingLeaves = false;
      }
    });

  }

  onLeaveSubmitted() {
    this.getAllLeaves();
    this.loadLeaveBalance();
    this.closeleavePopup();
  }

  onCompOffSubmitted() {
    this.getAllLeaves();
    this.loadLeaveBalance();
    this.closeCompOffPopup();
  }

  /* ===================== MANAGER NAVIGATION ===================== */

  async navigateToTimesheetApprovals() {
    const modal = await this.modalCtrl.create({
      component: ManagerTimesheetApprovalsComponent,
      cssClass: 'side-custom-popup timesheet-popup',
      backdropDismiss: false,
    });
    await modal.present();
  }

  async navigateToLeaveApprovals() {
    const modal = await this.modalCtrl.create({
      component: ManagerLeaveApprovalsComponent,
      cssClass: 'side-custom-popup team-popup',
      backdropDismiss: false,
    });
    await modal.present();
  }

  async navigateToAttendanceApprovals() {
    const modal = await this.modalCtrl.create({
      component: ManagerWfhApprovalsComponent,
      cssClass: 'side-custom-popup team-popup',
      backdropDismiss: false,
    });
    await modal.present();
  }

  navigateToMyTeam() {
    this.router.navigate(['/MyTeam']);
  }

  navigateToTeamReports() {
    this.router.navigate(['/attendance/reports/team']);
  }

  /* ===================== HELPERS ===================== */
  setCurrentMonthFirstDate() {
    const today = new Date();
    const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);
    this.currentMonthFirstDateText = firstDay.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  getLeaveTypeClass(leaveType: string): string {
    const type = leaveType?.toLowerCase() || '';
    if (type.includes('sick')) return 'sick';
    if (type.includes('casual')) return 'casual';
    if (type.includes('marriage')) return 'marriage';
    if (type.includes('comp') || type.includes('comp off')) return 'comp-offs';
    if (type.includes('unpaid')) return 'unpaid';
    return 'default';
  }

  updateHistoryAndPendingLeaves() {
    const today = new Date();
    const cm = today.getMonth();
    const cy = today.getFullYear();

    // 1. Filter pending leaves
    this.pendingLeaves = this.leaveRequestsDetails.filter(l => l.status === 'PENDING');

    // 2. Sum current-month approved 'Loss of Pay' named leaves
    const namedLopDays = this.leaveRequestsDetails
      .filter(l => {
        if (l.status !== 'APPROVED') return false;
        const isLop = l.leave_type?.toLowerCase().includes('loss of pay') || l.type_code === 'LOP';
        if (!isLop) return false;
        const d = new Date(l.from_date);
        return d.getMonth() === cm && d.getFullYear() === cy;
      })
      .reduce((sum, l) => sum + l.days, 0);

    this.combinedLopDays = this.attendanceLopDays + namedLopDays;

    // 3. Build a single combined LOP row
    const startDate = `${cy}-${String(cm + 1).padStart(2, '0')}-01`;
    const lastDay = new Date(cy, cm + 1, 0).getDate();
    const endDate = `${cy}-${String(cm + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

    const combinedLopEntry = this.combinedLopDays > 0 ? {
      id: 'lop-current',
      leave_type: 'Loss of Pay',
      from_date: startDate,
      to_date: endDate,
      days: this.combinedLopDays,
      status: null,
      is_lop: true,
    } : null;

    // 4. Regular processed leaves — exclude LOP-related ones
    const processed = this.leaveRequestsDetails.filter(l =>
      (l.status === 'APPROVED' || l.status === 'REJECTED') &&
      !(l.leave_type?.toLowerCase().includes('loss of pay') || l.type_code === 'LOP')
    );

    this.historyLeaves = combinedLopEntry ? [combinedLopEntry, ...processed] : processed;
    this.calculateMonthlyConsumedLeaves();
  }

  async presentToast(message: string, color: 'success' | 'danger' | 'warning' = 'success') {
    const toast = await this.toastCtrl.create({ message, duration: 2000, color, position: 'top' });
    toast.present();
  }

  ngOnDestroy() { this.destroy$.next(); this.destroy$.complete(); }
}
