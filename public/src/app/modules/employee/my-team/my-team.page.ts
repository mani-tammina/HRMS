import { Component, OnInit, OnDestroy, ViewChild } from '@angular/core';
import { Subscription } from 'rxjs';
import { NavController, ModalController, IonContent } from '@ionic/angular';
import { Router, ActivatedRoute } from '@angular/router';
import { EmployeeService } from '../../../core/services/employee.service';
import { AttendanceApiService } from '../../../core/services/attendance-api.service';
import { environment } from 'src/environments/environment';
import { ManagerLeaveApprovalsComponent } from './manager-leave-approvals/manager-leave-approvals.component';
import { ManagerTimesheetApprovalsComponent } from './manager-timesheet-approvals/manager-timesheet-approvals.component';
import { ManagerWfhApprovalsComponent } from './manager-wfh-approvals/manager-wfh-approvals.component';
import { TeamReportComponent } from './team-report/team-report.component';
import { TeamWorkReportComponent } from './team-work-report/team-work-report.component';

@Component({
  selector: 'app-my-team',
  templateUrl: './my-team.page.html',
  styleUrls: ['./my-team.page.scss'],
  standalone: false
})
export class MyTeamPage implements OnInit, OnDestroy {
  @ViewChild(IonContent) content?: IonContent;
  teamMembers: any[] = [];
  filteredTeam: any[] = [];
  isLoading = false;

  attendanceStatuses: { [key: number]: any } = {};
  pollingInterval: any;

  searchTerm: string = '';
  isManager = false;
  userRole: string | null = null;
  teamAttendanceSummary: any = null;
  currentUserId: number | null = null; // ID of the logged-in employee
  teamStack: Array<{ id: number; name: string; employeeNumber?: string }> = [];
  private teamSub?: Subscription;
  private skipNextEnterRefresh = false;

  // HR Search
  isHR = false;
  globalSearchQuery = '';
  originalTeam: any[] = [];
  env = environment.apiURL.startsWith('http') ? environment.apiURL : `${environment.apiURL}/`;

  selectedDate: string = new Date().toISOString();
  maxDate: string = new Date().toISOString();
  currentFilter: string = 'all';
  viewMode: 'grid' | 'list' = 'grid';
  openMenuMemberId: number | null = null;
  imageLoadFailed: { [key: number]: boolean } = {};
  animateSequence = true;
  animateMembers = true;
  counts = {
    total: 0,
    present: 0,
    absent: 0,
    onLeave: 0,
    notPunched: 0
  };

  constructor(
    private employeeService: EmployeeService,
    private attendanceService: AttendanceApiService,
    private navCtrl: NavController,
    private modalCtrl: ModalController,
    private router: Router,
    private route: ActivatedRoute
  ) { }

  ngOnInit() {
    this.skipNextEnterRefresh = true;
    this.updateRole();
    this.loadTeamMembers();
  }

  /* ===================== ROLE ===================== */
  private updateRole() {
    this.userRole = (localStorage.getItem('role') || '').toLowerCase();
    this.isManager = (this.userRole === 'manager' || this.userRole === 'hr' || this.userRole === 'admin');
    this.isHR = (this.userRole === 'hr' || this.userRole === 'admin');
  }

  setFilter(status: string) {
    this.currentFilter = status;
    this.animateMembers = false;
    this.applyFilters();
    setTimeout(() => {
      this.animateMembers = true;
    }, 25);
  }

  setViewMode(mode: 'grid' | 'list') {
    this.viewMode = mode;
    this.openMenuMemberId = null;
  }

  toggleMemberMenu(event: Event, memberId: number) {
    event.stopPropagation();
    this.openMenuMemberId = this.openMenuMemberId === memberId ? null : memberId;
  }

  closeMemberMenu() {
    this.openMenuMemberId = null;
  }

  hasCustomProfileImage(member: any): boolean {
    const id = member?.id || member?.employee_id;
    if (id && this.imageLoadFailed[id]) return false;
    return Boolean(member?.profile_image || member?.ProfileImage);
  }

  onAvatarError(member: any) {
    const id = member?.id || member?.employee_id;
    if (id) {
      this.imageLoadFailed[id] = true;
    }
  }

  getFirstInitial(member: any): string {
    const first = (member?.FirstName || '').trim();
    const last = (member?.LastName || '').trim();
    return (first.charAt(0) || last.charAt(0) || 'U').toUpperCase();
  }

  getInitialBgColor(id: number): string {
    const colors = ['#9b7ede', '#3b82f6', '#8b5cf6', '#22b8cf', '#6366f1', '#1d4ed8'];
    return colors[Math.abs(Number(id) || 0) % colors.length];
  }

  getCardAnimationDelay(index: number): string {
    const row = Math.floor(index / 4);
    const col = index % 4;
    const delayMs = Math.min(row, 12) * 220 + col * 45;
    return `${delayMs}ms`;
  }

  getListAnimationDelay(index: number): string {
    const delayMs = Math.min(index, 18) * 100;
    return `${delayMs}ms`;
  }

  triggerEnterAnimation() {
    this.animateSequence = false;
    this.animateMembers = false;
    setTimeout(() => {
      this.animateSequence = true;
      this.animateMembers = true;
    }, 25);
  }

  applyFilters() {
    let filtered = [...this.teamMembers];

    // Status Filter
    if (this.currentFilter !== 'all') {
      filtered = filtered.filter(m => {
        const stats = this.getRealTimeStatus(m.id);
        const status = (stats.status || '').toLowerCase();
        if (this.currentFilter === 'on_leave') return status.includes('leave') || status === 'on_leave';
        if (this.currentFilter === 'absent') return status === 'absent';
        if (this.currentFilter === 'not_punched') return status === 'not_punched' || status === 'not_checked_in' || !status;
        if (this.currentFilter === 'present') return status === 'present' || status === 'in' || status === 'wfh' || (status !== 'absent' && status !== 'not_punched' && status !== 'not_checked_in' && !status.includes('leave'));
        return true;
      });
    }

    // Search Filter
    if (this.searchTerm) {
      const term = this.searchTerm.toLowerCase().trim();
      filtered = filtered.filter(member => {
        const fullName = `${member.FirstName || ''} ${member.LastName || ''}`.toLowerCase();
        return (
          fullName.includes(term) ||
          member.FirstName?.toLowerCase().includes(term) ||
          member.LastName?.toLowerCase().includes(term) ||
          member.EmployeeNumber?.toLowerCase().includes(term) ||
          member.WorkEmail?.toLowerCase().includes(term) ||
          member.DesignationCode?.toLowerCase().includes(term)
        );
      });
    }

    this.filteredTeam = filtered;
  }

  ionViewWillEnter() {
    this.startAttendancePolling();
    if (this.skipNextEnterRefresh) {
      this.skipNextEnterRefresh = false;
      return;
    }
    this.triggerEnterAnimation();
    // Silent refresh when returning to a cached My Team view
    this.updateRole();
    this.loadTeamMembers(this.teamMembers.length === 0);
  }

  ionViewWillLeave() {
    this.stopAttendancePolling();
  }

  ngOnDestroy() {
    this.stopAttendancePolling();
    this.teamSub?.unsubscribe();
  }

  get activeManagerId(): number | undefined {
    return this.teamStack.length > 0 ? this.teamStack[this.teamStack.length - 1].id : undefined;
  }

  loadTeamMembers(showSpinner = true) {
    this.teamSub?.unsubscribe();
    this.isLoading = showSpinner;
    const selectedDate = this.selectedDate.split('T')[0];
    const managerId = this.activeManagerId;

    this.teamSub = this.employeeService.getTeamAttendanceReport(selectedDate, managerId).subscribe({
      next: (res: any) => {
        // Capture the logged-in user's employee id for highlighting
        if (res?.current_user_id) {
          this.currentUserId = res.current_user_id;
        }
        if (res?.team_members) {
          this.teamMembers = res.team_members;
        } else if (!managerId) {
          if (this.teamMembers.length === 0) {
            this.fetchBaseTeamList(selectedDate);
            return;
          }
        } else {
          this.teamMembers = [];
        }
        this.processAttendanceData(res);
      },
      error: (error: any) => {
        console.error('Error fetching team report:', error);
        if (!managerId && this.teamMembers.length === 0) {
          this.fetchBaseTeamList(selectedDate);
        } else {
          this.isLoading = false;
        }
      }
    });
  }

  fetchBaseTeamList(date: string) {
    this.employeeService.getMyTeamList().subscribe({
      next: (res: any) => {
        this.teamMembers = res?.team || (Array.isArray(res) ? res : []);
        this.employeeService.getTeamAttendanceReport(date).subscribe({
          next: (reportRes) => this.processAttendanceData(reportRes),
          error: () => this.processAttendanceData({})
        });
      },
      error: (err) => {
        console.error('Failed to load team list:', err);
        this.isLoading = false;
      }
    });
  }

  processAttendanceData(res: any) {
    const attendanceList = res.attendance || [];
    const leaveList = res.on_leave || [];
    const wfhRemoteList = res.wfh_remote || [];
    const newStatuses: any = {};
    const isToday = this.isTodaySelected();

    const isWfhOrRemote = (type: string) => {
      if (!type) return false;
      const lower = String(type).toLowerCase();
      return lower.includes('wfh') || lower.includes('remote') || lower.includes('work from home');
    };

    // 1. Initialize all team members as not_punched (today) or absent (past date)
    this.teamMembers.forEach(m => {
      newStatuses[m.id] = {
        status: isToday ? 'not_punched' : 'absent',
        work_mode: null
      };
    });

    // 2. Attach WFH / Remote scheduled requests (they are NOT on leave!)
    wfhRemoteList.forEach((wr: any) => {
      const empId = wr.employee_id;
      if (newStatuses[empId]) {
        newStatuses[empId].work_mode = wr.leave_type;
      }
    });

    // 3. Process actual leaves (defensively filter out any WFH or Remote)
    leaveList.forEach((leave: any) => {
      if (!isWfhOrRemote(leave.leave_type)) {
        newStatuses[leave.employee_id] = {
          status: 'on_leave',
          leave_type: leave.leave_type || 'Leave'
        };
      } else {
        if (newStatuses[leave.employee_id]) {
          newStatuses[leave.employee_id].work_mode = leave.leave_type;
        }
      }
    });

    // 4. Process Attendance records (PUNCHED IN).
    // PUNCH-IN ALWAYS OVERRIDES LEAVE!
    // Any employee with attendance / punch is PRESENT (Office, WFH, Remote, Biometric)
    attendanceList.forEach((att: any) => {
      const attStatus = (att.status || '').toLowerCase();
      const isAttLeave = attStatus === 'on-leave' || attStatus === 'on_leave';
      if (!isAttLeave) {
        const isClockedIn = att.is_clocked_in !== undefined
          ? Boolean(att.is_clocked_in)
          : (!att.last_out || att.last_out === att.first_in || att.last_check_out === null);
        newStatuses[att.employee_id] = {
          status: isToday ? (isClockedIn ? 'in' : 'out') : 'present',
          is_clocked_in: isClockedIn,
          first_in: att.first_in || att.first_check_in,
          last_out: att.last_out || att.last_check_out,
          total_hours: att.total_hours || att.total_work_hours,
          work_mode: att.work_mode || newStatuses[att.employee_id]?.work_mode || 'Office'
        };
      }
    });

    this.attendanceStatuses = newStatuses;
    if (this.originalTeam.length === 0 && !this.activeManagerId) {
      this.originalTeam = [...this.teamMembers];
    }
    this.applyFilters();

    if (res.summary && !isToday) {
      this.counts = {
        total: res.summary.total_team || this.teamMembers.length,
        present: res.summary.present || 0,
        absent: res.summary.absent || 0,
        onLeave: res.summary.on_leave || 0,
        notPunched: 0
      };
    } else {
      this.calculateCounts();
    }

    this.applyFilters();
    this.isLoading = false;
  }

  calculateCounts() {
    const isToday = this.isTodaySelected();
    this.counts = {
      total: this.teamMembers.length,
      present: 0,
      absent: 0,
      onLeave: 0,
      notPunched: 0
    };

    this.teamMembers.forEach(m => {
      const stats = this.getRealTimeStatus(m.id);
      const status = (stats.status || '').toLowerCase();

      if (status.includes('leave') || status === 'on_leave') {
        this.counts.onLeave++;
      } else if (status === 'absent') {
        this.counts.absent++;
      } else if (status === 'not_punched' || status === 'not_checked_in') {
        if (!isToday) {
          this.counts.absent++;
        } else {
          this.counts.notPunched++;
        }
      } else {
        // Any attendance marked (web clock-in, remote, wfh, biometric) is counted as Present
        this.counts.present++;
      }
    });
  }

  getProfileImage(member: any): string {
    const image = member?.profile_image || member?.ProfileImage;
    if (image) {
      if (image.startsWith('http')) return image;
      const baseUrl = environment.apiURL.endsWith('/') ? environment.apiURL.slice(0, -1) : environment.apiURL;
      const imagePath = image.startsWith('/') ? image : `/${image}`;
      return `${baseUrl}${imagePath}`;
    }
    return 'assets/Profile_Picture.png';
  }

  handleRefresh(event: any) {
    this.loadTeamMembers();
    setTimeout(() => {
      event.target.complete();
    }, 1500);
  }

  filterTeam(event: any) {
    this.searchTerm = event.target.value || '';
    this.applyFilters();
  }

  getInitials(firstName: string, lastName: string): string {
    return `${firstName?.charAt(0) || ''}${lastName?.charAt(0) || ''}`.toUpperCase();
  }

  getAvatarColor(id: number): string {
    const colors = ['#1F74BB', '#BB2C1F', '#00983D'];
    return colors[id % colors.length];
  }

  /** Returns card-accent color based on attendance status */
  getAccentColor(employeeId: number): string {
    const stats = this.getRealTimeStatus(employeeId);
    const status = (stats.status || '').toLowerCase();
    if (status.includes('leave') || status === 'on_leave') {
      return 'rgb(31, 116, 187)';    // On Leave — Blue
    }
    if (status === 'absent') {
      return 'rgb(187, 44, 31)';     // Absent — Red
    }
    if (status === 'not_punched' || status === 'not_checked_in' || status === 'not in yet') {
      return '#8099b0';              // Not Punched / Not In Yet — Slate/Gray
    }
    if (!this.isTodaySelected()) {
      if (status === 'present' || status === 'in' || status === 'out') {
        return 'rgb(0, 152, 61)';    // Past date Present — Green
      }
    }
    if (status === 'in' || stats.is_clocked_in) {
      return 'rgb(0, 152, 61)';      // In — Green
    }
    if (status === 'out') {
      return '#bb2c1f';              // Out — Red
    }
    return 'rgb(0, 152, 61)';        // In — Green
  }

  async navigateToLeaveApprovals() {
    const modal = await this.modalCtrl.create({
      component: ManagerLeaveApprovalsComponent,
      cssClass: 'side-custom-popup team-popup',
      backdropDismiss: false,
    });
    await modal.present();
  }

  async navigateToTimesheetApprovals() {
    const modal = await this.modalCtrl.create({
      component: ManagerTimesheetApprovalsComponent,
      cssClass: 'side-custom-popup timesheet-popup',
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

  async navigateToTeamReports() {
    const modal = await this.modalCtrl.create({
      component: TeamReportComponent,
      cssClass: 'side-custom-popup team-report-popup',
      backdropDismiss: false,
    });
    await modal.present();
  }

  async navigateToTeamWorkReports() {
    const modal = await this.modalCtrl.create({
      component: TeamWorkReportComponent,
      cssClass: 'side-custom-popup team-report-popup',
      backdropDismiss: false,
    });
    await modal.present();
  }

  navigateToMyTeam() {
    this.teamStack = [];
    this.currentFilter = 'all';
    this.resetToToday();
  }

  hasReportingTeam(member: any): boolean {
    return Number(member?.reports_count) > 0 && !this.isCurrentUser(member);
  }

  canViewWorkReport(member: any): boolean {
    if (this.isCurrentUser(member)) return false;
    const hasTeam = sessionStorage.getItem('hasTeam') === 'true';
    return (
      Number(member?.can_view_work_report) === 1 ||
      this.isManager ||
      this.isHR ||
      hasTeam
    );
  }

  viewWorkReport(event: Event, member: any) {
    event.stopPropagation();
    if (!this.canViewWorkReport(member)) {
      return;
    }
    const id = member.id || member.employee_id || member.EmployeeId;
    if (!id) return;

    const fullName = `${member.FirstName || ''} ${member.LastName || ''}`.trim();
    this.router.navigate(['work-report', id], {
      relativeTo: this.route,
      state: {
        employeeName: fullName || member.EmployeeNumber,
        employeeNumber: member.EmployeeNumber,
        profileImage: member?.profile_image || member?.ProfileImage || ''
      }
    });
  }

  viewReportingTeam(event: Event, member: any) {
    event.stopPropagation();
    if (!this.hasReportingTeam(member)) {
      return;
    }
    const id = member.id || member.employee_id || member.EmployeeId;
    if (!id) return;

    const fullName = `${member.FirstName || ''} ${member.LastName || ''}`.trim();
    this.teamStack = [
      ...this.teamStack,
      {
        id,
        name: fullName || member.EmployeeNumber || `Employee #${id}`,
        employeeNumber: member.EmployeeNumber
      }
    ];
    this.searchTerm = '';
    this.currentFilter = 'all';
    this.loadTeamMembers();
    this.content?.scrollToTop(250);
  }

  navigateBackTeam() {
    if (this.teamStack.length === 0) return;
    this.teamStack = this.teamStack.slice(0, -1);
    this.searchTerm = '';
    this.currentFilter = 'all';
    this.loadTeamMembers();
    this.content?.scrollToTop(250);
  }

  navigateToBreadcrumb(index: number) {
    if (index < 0) {
      if (this.teamStack.length === 0) return;
      this.teamStack = [];
    } else {
      if (index >= this.teamStack.length - 1) return;
      this.teamStack = this.teamStack.slice(0, index + 1);
    }
    this.searchTerm = '';
    this.currentFilter = 'all';
    this.loadTeamMembers();
    this.content?.scrollToTop(250);
  }

  onDateChange(event: any) {
    if (event.detail.value) {
      this.selectedDate = event.detail.value;
      this.loadTeamMembers();
    }
  }

  resetToToday() {
    this.selectedDate = new Date().toISOString();
    this.loadTeamMembers();
  }

  isTodaySelected(): boolean {
    const today = new Date().toISOString().split('T')[0];
    const selected = this.selectedDate.split('T')[0];
    return today === selected;
  }

  startAttendancePolling() {
    this.stopAttendancePolling();
    this.pollingInterval = setInterval(() => {
      if (this.isTodaySelected()) {
        this.loadTeamMembers(false);
      }
    }, 180000);
  }

  stopAttendancePolling() {
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
    }
  }

  getRealTimeStatus(employeeId: number): any {
    return this.attendanceStatuses[employeeId] || { status: this.isTodaySelected() ? 'not_punched' : 'absent' };
  }

  getDisplayStatusText(employeeId: number): string {
    const stats = this.getRealTimeStatus(employeeId);
    const status = (stats.status || '').toLowerCase();
    const workMode = (stats.work_mode || '').toUpperCase();

    if (status.includes('leave') || status === 'on_leave') return 'ON LEAVE';
    if (status === 'absent') return 'ABSENT';
    if (status === 'not_punched' || status === 'not_checked_in' || status === 'not in yet') {
      if (workMode.includes('WFH') || workMode.includes('HOME')) return 'NOT IN YET (WFH)';
      if (workMode.includes('REMOTE')) return 'NOT IN YET (REMOTE)';
      return 'NOT IN YET';
    }
    if (!this.isTodaySelected()) {
      if (status === 'present' || status === 'in' || status === 'out') {
        if (workMode.includes('WFH') || workMode.includes('HOME')) return 'PRESENT (WFH)';
        if (workMode.includes('REMOTE')) return 'PRESENT (REMOTE)';
        return 'PRESENT';
      }
    }
    if (status === 'in' || stats.is_clocked_in) {
      if (workMode.includes('WFH') || workMode.includes('HOME')) return 'IN (WFH)';
      if (workMode.includes('REMOTE')) return 'IN (REMOTE)';
      return 'IN';
    }
    if (status === 'out') {
      return 'OUT';
    }
    if (workMode.includes('WFH') || workMode.includes('HOME')) return 'IN (WFH)';
    if (workMode.includes('REMOTE')) return 'IN (REMOTE)';
    return 'IN';
  }

  getDisplayStatusClass(employeeId: number): string {
    const stats = this.getRealTimeStatus(employeeId);
    const status = (stats.status || '').toLowerCase();
    if (status.includes('leave') || status === 'on_leave') return 'leave-status';
    if (status === 'absent') return 'absent';
    if (status === 'not_punched' || status === 'not_checked_in' || status === 'not in yet') return 'not-punched-status';
    if (!this.isTodaySelected()) {
      if (status === 'present' || status === 'in' || status === 'out') return 'status-in';
    }
    if (status === 'in' || stats.is_clocked_in) return 'status-in';
    if (status === 'out') return 'status-out';
    return 'status-in';
  }

  getWorkModeText(member: any): string {
    const stats = this.getRealTimeStatus(member.id);
    const mode = (stats.work_mode || '').toUpperCase();
    if (mode.includes('WFH') || mode.includes('HOME')) return 'Work From Home';
    if (mode.includes('REMOTE')) return 'Remote Login';
    return member.LocationName || 'Site 1 - TSN';
  }

  getWorkModeIcon(member: any): string {
    const stats = this.getRealTimeStatus(member.id);
    const mode = (stats.work_mode || '').toUpperCase();
    if (mode.includes('WFH') || mode.includes('HOME')) return 'home-outline';
    if (mode.includes('REMOTE')) return 'globe-outline';
    return 'location-outline';
  }

  // ================= HR ACTIONS =================

  onGlobalSearch() {
    const query = this.globalSearchQuery.trim();
    if (query.length > 2) {
      this.isLoading = true;
      this.employeeService.searchEmployees(query, 1, 50).subscribe({
        next: (res: any) => {
          this.teamMembers = res.data || [];
          this.applyFilters();
          this.isLoading = false;
        },
        error: () => this.isLoading = false
      });
    } else if (query.length === 0) {
      this.resetGlobalSearch();
    }
  }

  resetGlobalSearch() {
    this.globalSearchQuery = '';
    this.teamMembers = [...this.originalTeam];
    this.applyFilters();
  }

  viewEmployeeAttendance(member: any) {
    if (!this.isManager) {
      return;
    }
    const id = member.id || member.employee_id || member.EmployeeId;
    if (id) {
      this.navCtrl.navigateForward([`/Attendance/employee/${id}`]);
    }
  }

  /** Returns true if the given team member is the logged-in user */
  isCurrentUser(member: any): boolean {
    const id = member.id || member.employee_id;
    return this.currentUserId !== null && id === this.currentUserId;
  }

}
