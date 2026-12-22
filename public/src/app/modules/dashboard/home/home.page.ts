import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { Subject, takeUntil, interval, fromEvent, forkJoin, of, catchError } from 'rxjs';
import { AlertController, ToastController } from '@ionic/angular';
import { Router } from '@angular/router';

import { environment } from 'src/environments/environment';
import { EmployeeService } from '../../../core/services/employee.service';
import { EmployeeLeavesService } from '../../../core/services/employee-leaves.service';
import { AttendanceService } from '../../../core/services/attendance.service';
import { AttendanceApiService } from '../../../core/services/attendance-api.service';
import { AdminService } from '../../../core/services/admin.service';
import { LeaverequestService } from '../../../core/services/leaverequest.service';
import { LeavePlanService } from '../../../core/services/leave-plans.service';
import { DashboardService } from '../../../core/services/dashboard.service';
import { HolidayService } from '../../../core/services/holiday.service';
import { TimesheetService } from '../../../core/services/timesheet.service';
import { ProjectService } from '../../../core/services/project.service';

@Component({
  selector: 'app-home',
  templateUrl: './home.page.html',
  styleUrls: ['./home.page.scss'],
  standalone: false,
})
export class HomePage implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  private clockInterval: any;
  private lastDashboardFetchTime = 0;

  // Birthday wishes UI state
  activeWishEmployeeId: number | null = null;
  wishMessages: { [employeeId: number]: string } = {};
  birthdayWishes: { [employeeId: number]: any[] } = {};

  // Viewing wishes state
  isViewingWishes = false;
  wishesToView: any[] = [];
  viewingMilestoneName = '';

  // Announcements Carousel
  currentAnnounceIndex = 0;
  private announceTimer: any;

  /* ================= UI DATA ================= */
  greeting: string = '';
  todayDate: string = '';
  currentTime: string = '';
  currentYear = new Date().getFullYear();
  monthlyAttendanceReport: any[] = [];
  attendanceRate = 0;
  leaveCycleLabel: string = 'Jan - Dec';

  /* ================= EMPLOYEE ================= */
  currentEmployee: any = null;

  /* ================= IMAGES ================= */
  env: string = '';
  leaveCards: any[] = [];
  userDesignation: string | null = null;
  userDepartmentId: number | null = null;
  workTrackDepartmentIds: number[] = [];
  leaveCodeIdMap: any = {};
  todayAttendance: any = null;
  weeklyGrossHours: string = '0h 0m';
  todayEffectivePercentage: number = 0;
  weeklyAttendanceRate: number = 0;
  avgStartTime: string = '--:--';

  /* ================= LOP INTEGRATION ================= */
  attendanceLopDays = 0;
  namedLopDays = 0;

  get combinedLopDays(): number {
    return this.attendanceLopDays + this.namedLopDays;
  }

  /* ================= BIRTHDAYS ================= */
  todayBirthdays: any[] = [];
  upcomingBirthdays: any[] = [];
  todayAnniversaries: any[] = [];
  upcomingAnniversaries: any[] = [];
  activeCelebrationTab: 'birthdays' | 'anniversaries' = 'birthdays';

  get nearUpcomingBirthdays(): any[] {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return (this.upcomingBirthdays || []).filter(m => {
      if (!m?.eventDate) return false;
      const d = new Date(m.eventDate);
      d.setHours(0, 0, 0, 0);
      const diffDays = Math.round((d.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
      return diffDays >= 1 && diffDays <= 2;
    });
  }

  get tomorrowAnniversaries(): any[] {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return (this.upcomingAnniversaries || []).filter(m => {
      if (!m?.eventDate) return false;
      const d = new Date(m.eventDate);
      d.setHours(0, 0, 0, 0);
      const diffDays = Math.round((d.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
      return diffDays === 1;
    });
  }

  /* ================= ANNOUNCEMENTS ================= */
  announcements: any[] = [];

  /* ================= TEAM STATUS TODAY ================= */
  onLeaveToday: any[] = [];
  wfhToday: any[] = [];
  remoteToday: any[] = [];
  activeWorkplaceTab: 'leave' | 'wfh' | 'remote' = 'leave';

  /* ================= UPCOMING HOLIDAYS CAROUSEL ================= */
  upcomingHolidays: any[] = [];
  currentHolidayIndex: number = 0;
  employeeLocationName: string = '';
  isHolidaysLoading: boolean = false;

  /* ================= WORK REPORT MONTHLY SUMMARY ================= */
  workReportSummary = {
    totalHours: 0,
    daysLogged: 0,
    approved: 0,
    pending: 0,
    rejected: 0,
    monthLabel: ''
  };
  lastFiveDaysLogs: {
    dateKey: string;
    label: string;
    fullDate: string;
    hours: number;
    barHeight: number;
    status: 'approved' | 'pending' | 'rejected' | 'none';
    statusLabel: string;
  }[] = [];
  hoveredWorkBar: string | null = null;
  workSummaryMode: 'my' | 'team' = 'team';
  hasReportingTeam = false;
  teamMembers: any[] = [];
  teamWorkLoading = false;
  teamWorkLoaded = false;
  teamWorkSummary = {
    totalHours: 0,
    approvedLogs: 0,
    pendingLogs: 0,
    rejectedLogs: 0,
    approvedMembers: 0,
    pendingMembers: 0,
    rejectedMembers: 0,
    missingMembers: 0,
    donutBackground: 'conic-gradient(#e2e8f0 0deg 360deg)'
  };
  teamMemberSummaries: {
    id: number;
    name: string;
    initials: string;
    avatarUrl: string | null;
    imageFailed?: boolean;
    totalHours: number;
    submittedDays: number;
    notSubmittedDays: number;
    approvedCount: number;
    pendingCount: number;
    rejectedCount: number;
    donutBackground: string;
    status: 'approved' | 'pending' | 'rejected' | 'missing';
    statusLabel: string;
    progressPercent: number;
  }[] = [];
  selectedTeamMember: any = null;

  get currentHoliday(): any {
    return this.upcomingHolidays[this.currentHolidayIndex] || null;
  }

  /* ================= DASHBOARD ================= */
  days: { date: string; status: 'Complete' | 'Remaining' }[] = [];
  hasPunchedToday: boolean = false;
  isAutoClockedOut: boolean = false;
  isClockedIn: boolean = false;
  isOverallClockedIn: boolean = false;

  constructor(
    private employeeService: EmployeeService,
    private alertController: AlertController,
    private toastController: ToastController,
    private router: Router,
    private attendanceService: AttendanceService,
    private attendanceApi: AttendanceApiService,
    private employeeLeaves: EmployeeLeavesService,
    private leaveRequestService: LeaverequestService,
    private leavePlanService: LeavePlanService,
    private adminService: AdminService,
    private dashboardService: DashboardService,
    private holidayService: HolidayService,
    private timesheetService: TimesheetService,
    private projectService: ProjectService,
    private cdr: ChangeDetectorRef
  ) { }

  ngOnInit() {
    this.lastDashboardFetchTime = Date.now();
    this.setupEnvironment();
    this.setupGreetingAndDate();
    this.setupClock();
    this.loadEmployeeProfile();
    this.loadLeaveBalance();
    this.loadCurrentMonthLOP();
    this.loadCurrentMonthLeaves();
    this.loadAnnouncements();
    this.refreshAttendanceState();
    this.loadTeamStatusToday();
    this.loadUpcomingHolidays();
    this.loadWorkReportMonthlySummary();
    this.loadReportingTeamForWorkSummary();

    this.projectService.workTrackDepartments$.pipe(takeUntil(this.destroy$)).subscribe(ids => {
      if (ids !== null) {
        this.workTrackDepartmentIds = ids;
        this.cdr.detectChanges();
      }
    });
    this.projectService.getWorkTrackDepartments().pipe(takeUntil(this.destroy$)).subscribe();

    const year = new Date().getFullYear();
    const month = new Date().getMonth() + 1;

    this.attendanceService.loadMonthlyReportOnAppStart(this.attendanceApi, year, month);

    this.attendanceService.monthlyReport$.pipe(takeUntil(this.destroy$)).subscribe(report => {
      this.monthlyAttendanceReport = report;

      const todayStr = new Date().toISOString().split('T')[0];
      const foundToday = report.find(r => {
        const d = r.attendance_date || r.date;
        return d && d.startsWith(todayStr);
      });
      const isFoundTodayAutoOut = foundToday && (foundToday.is_auto_out || (foundToday.notes || '').includes('OUT Missing') || (foundToday.notes || '').includes('Auto Clock-Out') || (foundToday.status || '').toLowerCase() === 'not in yet');
      if (foundToday && !this.isAutoClockedOut && !isFoundTodayAutoOut) {
        const liveWorkHours = this.todayAttendance?.total_work_hours;
        const liveGrossHours = this.todayAttendance?.gross_hours;
        const hasLiveHours = liveWorkHours && liveWorkHours !== '0.00' && liveWorkHours !== '0' && liveWorkHours !== '-';
        this.todayAttendance = {
          ...foundToday,
          ...this.todayAttendance,
          gross_hours: hasLiveHours ? liveGrossHours : (foundToday.gross_hours || this.todayAttendance?.gross_hours),
          total_work_hours: hasLiveHours ? liveWorkHours : (foundToday.total_work_hours || foundToday.effective_hours || this.todayAttendance?.total_work_hours),
          effective_hours: hasLiveHours ? liveWorkHours : (foundToday.effective_hours || foundToday.total_work_hours || this.todayAttendance?.effective_hours)
        };
      } else if (this.isAutoClockedOut || isFoundTodayAutoOut) {
        this.todayAttendance = null;
        this.todayEffectivePercentage = 0;
      }

      if (report.length) {
        const presentDays = report.filter(r => r.status === 'present').length;
        this.attendanceRate = Math.round((presentDays / report.length) * 100);
      }

      // Weekly stats
      const now = new Date();
      const dayOfWeek = now.getDay();
      const weekStart = new Date(now);
      weekStart.setDate(now.getDate() - dayOfWeek);

      const weekRecords = report.filter(r => {
        const d = new Date(r.attendance_date || r.date);
        return d >= weekStart && d <= now;
      });

      let weekTotalMinutes = 0;
      weekRecords.forEach(r => {
        weekTotalMinutes += (parseFloat(r.gross_hours || '0') || 0) * 60;
      });
      const h = Math.floor(weekTotalMinutes / 60);
      const m = Math.round(weekTotalMinutes % 60);
      this.weeklyGrossHours = `${h}h ${m}m`;

      if (weekRecords.length) {
        const presentWeek = weekRecords.filter(r => r.status === 'present' || r.status === 'on-time').length;
        this.weeklyAttendanceRate = Math.round((presentWeek / weekRecords.length) * 100);
      }

      if (this.todayAttendance) {
        const eff = parseFloat(this.todayAttendance.effective_hours) || 0;
        this.todayEffectivePercentage = Math.round((eff / 8) * 100);
      }

      // Calculate average start time
      const validCheckIns = report.filter(r => r.first_check_in);
      if (validCheckIns.length > 0) {
        let totalMinutes = 0;
        let count = 0;
        validCheckIns.forEach(r => {
          const timeStr = r.first_check_in.toString().trim();
          let hours = -1;
          let minutes = -1;

          if (timeStr.includes('-') && (timeStr.includes('T') || timeStr.includes(' '))) {
            const date = new Date(timeStr);
            if (!isNaN(date.getTime())) {
              hours = date.getHours();
              minutes = date.getMinutes();
            }
          } else if (timeStr.includes(':')) {
            const parts = timeStr.split(':');
            hours = parseInt(parts[0], 10);
            minutes = parseInt(parts[1], 10);
          }

          if (hours >= 0 && minutes >= 0 && !isNaN(hours) && !isNaN(minutes)) {
            totalMinutes += hours * 60 + minutes;
            count++;
          }
        });

        if (count > 0) {
          const avgMinutes = Math.round(totalMinutes / count);
          let avgHours = Math.floor(avgMinutes / 60);
          const avgMins = avgMinutes % 60;
          const ampm = avgHours >= 12 ? 'PM' : 'AM';
          avgHours = avgHours % 12;
          avgHours = avgHours ? avgHours : 12;
          const hrStr = avgHours < 10 ? '0' + avgHours : avgHours.toString();
          const minStr = avgMins < 10 ? '0' + avgMins : avgMins.toString();
          this.avgStartTime = `${hrStr}:${minStr} ${ampm}`;
        } else {
          this.avgStartTime = '--:--';
        }
      } else {
        this.avgStartTime = '--:--';
      }

      this.cdr.detectChanges();
    });

    this.attendanceApi.punchRefresh$.pipe(takeUntil(this.destroy$)).subscribe(() => {
      const y = new Date().getFullYear();
      const m = new Date().getMonth() + 1;
      this.attendanceService.loadMonthlyReportOnAppStart(this.attendanceApi, y, m);
      this.refreshAttendanceState();
    });

    this.attendanceApi.clockState$.pipe(takeUntil(this.destroy$)).subscribe(isClocked => {
      this.isClockedIn = Boolean(isClocked);
      this.cdr.detectChanges();
    });

    if (typeof window !== 'undefined') {
      fromEvent(window, 'focus').pipe(takeUntil(this.destroy$)).subscribe(() => {
        this.refreshAttendanceState();
      });
    }

    interval(30000).pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.refreshAttendanceState();
    });

    this.loadBirthdays();

    const showLoginSuccess = localStorage.getItem('showLoginSuccess');
    if (showLoginSuccess === 'true') {
      localStorage.removeItem('showLoginSuccess');
      this.showLoginSuccessAlert();
    }

    this.employeeService.currentEmployee$.pipe(takeUntil(this.destroy$)).subscribe(emp => {
      if (emp) {
        this.currentEmployee = emp;
        this.userDesignation = emp.designation_name || emp.designation || null;
        const deptId = emp.DepartmentId ?? emp.department_id ?? null;
        this.userDepartmentId = deptId !== null ? Number(deptId) : null;
        this.cdr.detectChanges();
      }
    });
  }

  ionViewWillEnter() {
    const now = Date.now();
    // Prevent duplicate API storm if ngOnInit already fetched data within the last 30 seconds
    if (now - this.lastDashboardFetchTime < 30000) {
      return;
    }
    this.lastDashboardFetchTime = now;

    this.loadEmployeeProfile();
    this.loadBirthdays();
    this.loadLeaveBalance();
    this.loadCurrentMonthLOP();
    this.loadCurrentMonthLeaves();
    this.loadTeamStatusToday();
    this.loadUpcomingHolidays();
    this.loadWorkReportMonthlySummary();
    this.loadReportingTeamForWorkSummary();

    this.projectService.workTrackDepartments$.pipe(takeUntil(this.destroy$)).subscribe(ids => {
      if (ids !== null) {
        this.workTrackDepartmentIds = ids;
        this.cdr.detectChanges();
      }
    });
    this.projectService.getWorkTrackDepartments().pipe(takeUntil(this.destroy$)).subscribe();
    this.refreshAttendanceState();
  }

  loadUpcomingHolidays() {
    this.isHolidaysLoading = true;
    this.holidayService.getUpcomingHolidays().pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        this.isHolidaysLoading = false;
        const list = Array.isArray(res) ? res : (res?.holidays || []);
        this.upcomingHolidays = list;

        if (res?.location_name) {
          this.employeeLocationName = res.location_name;
        } else if (this.currentEmployee?.location_name) {
          this.employeeLocationName = this.currentEmployee.location_name;
        }

        // Default carousel slide to the next upcoming holiday
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const nextIdx = list.findIndex((h: any) => {
          const d = new Date(h.holiday_date);
          d.setHours(0, 0, 0, 0);
          return d >= today;
        });

        if (nextIdx !== -1) {
          this.currentHolidayIndex = nextIdx;
        } else if (list.length > 0) {
          this.currentHolidayIndex = list.length - 1;
        } else {
          this.currentHolidayIndex = 0;
        }

        this.cdr.detectChanges();
      },
      error: (err) => {
        this.isHolidaysLoading = false;
        console.warn('Could not load upcoming holidays:', err);
      }
    });
  }

  prevHoliday() {
    if (this.upcomingHolidays.length <= 1) return;
    if (this.currentHolidayIndex > 0) {
      this.currentHolidayIndex--;
    } else {
      this.currentHolidayIndex = this.upcomingHolidays.length - 1;
    }
    this.cdr.detectChanges();
  }

  nextHoliday() {
    if (this.upcomingHolidays.length <= 1) return;
    if (this.currentHolidayIndex < this.upcomingHolidays.length - 1) {
      this.currentHolidayIndex++;
    } else {
      this.currentHolidayIndex = 0;
    }
    this.cdr.detectChanges();
  }

  setHolidayIndex(index: number) {
    if (index >= 0 && index < this.upcomingHolidays.length) {
      this.currentHolidayIndex = index;
      this.cdr.detectChanges();
    }
  }

  isPastHoliday(holiday: any): boolean {
    if (!holiday || !holiday.holiday_date) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const hDate = new Date(holiday.holiday_date);
    hDate.setHours(0, 0, 0, 0);
    return hDate < today;
  }

  getHolidayStatusLabel(holiday: any): string {
    if (!holiday || !holiday.holiday_date) return '';
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const hDate = new Date(holiday.holiday_date);
    hDate.setHours(0, 0, 0, 0);
    const diffTime = hDate.getTime() - today.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Tomorrow';
    if (diffDays > 1 && diffDays <= 7) return `In ${diffDays} days`;
    if (diffDays < 0) return 'Past Holiday';
    return 'Upcoming';
  }

  setWorkplaceTab(tab: 'leave' | 'wfh' | 'remote') {
    this.activeWorkplaceTab = tab;
    this.cdr.detectChanges();
  }

  loadTeamStatusToday() {
    const colors = ['#ff9800', '#2196f3', '#4caf50', '#f44336', '#9c27b0', '#009688', '#3f51b5', '#e91e63'];
    this.dashboardService.getTeamStatusToday().pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        this.onLeaveToday = (res.on_leave || []).map((emp: any) => ({
          ...emp,
          initials: ((emp.FirstName || '').charAt(0) + (emp.LastName || '').charAt(0)).toUpperCase(),
          avatarColor: colors[(emp.employee_id || emp.id || 0) % colors.length],
          fullImageUrl: emp.profile_image ? `${this.env}${emp.profile_image}` : null
        }));
        this.wfhToday = (res.wfh || []).map((emp: any) => ({
          ...emp,
          initials: ((emp.FirstName || '').charAt(0) + (emp.LastName || '').charAt(0)).toUpperCase(),
          avatarColor: colors[(emp.employee_id || emp.id || 0) % colors.length],
          fullImageUrl: emp.profile_image ? `${this.env}${emp.profile_image}` : null
        }));
        this.remoteToday = (res.remote || []).map((emp: any) => ({
          ...emp,
          initials: ((emp.FirstName || '').charAt(0) + (emp.LastName || '').charAt(0)).toUpperCase(),
          avatarColor: colors[(emp.employee_id || emp.id || 0) % colors.length],
          fullImageUrl: emp.profile_image ? `${this.env}${emp.profile_image}` : null
        }));

        // Auto-select tab with active employees
        if (this.onLeaveToday.length > 0) {
          this.activeWorkplaceTab = 'leave';
        } else if (this.wfhToday.length > 0) {
          this.activeWorkplaceTab = 'wfh';
        } else if (this.remoteToday.length > 0) {
          this.activeWorkplaceTab = 'remote';
        }

        this.cdr.detectChanges();
      },
      error: () => {
        this.onLeaveToday = [];
        this.wfhToday = [];
        this.remoteToday = [];
      }
    });
  }

  loadBirthdays() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const colors = ['#ff9800', '#2196f3', '#4caf50', '#f44336', '#9c27b0', '#e91e63'];

    // 1. Fetch upcoming birthdays
    this.employeeService.getBirthdays('upcoming').pipe(takeUntil(this.destroy$)).subscribe({
      next: (data: any[]) => {
        const todayBdays: any[] = [];
        const upcomingBdays: any[] = [];

        data.forEach(emp => {
          const dob = emp.DateOfBirth ? new Date(emp.DateOfBirth) : null;
          const initials = ((emp.FirstName || '').charAt(0) + (emp.LastName || '').charAt(0)).toUpperCase();
          const avatarColor = colors[emp.id % colors.length];

          if (dob) {
            const bday = new Date(dob);
            bday.setFullYear(today.getFullYear());
            if (bday < today) {
              bday.setFullYear(today.getFullYear() + 1);
            }

            const item = {
              ...emp,
              uid: `${emp.id}_Birthday`,
              eventType: 'Birthday',
              eventDate: bday,
              originalDate: dob,
              isToday: bday.toDateString() === today.toDateString(),
              initials,
              avatarColor,
              fullImageUrl: emp.profile_image ? `${this.env}${emp.profile_image}` : null
            };

            if (item.isToday) {
              todayBdays.push(item);
            } else {
              upcomingBdays.push(item);
            }
          }
        });

        this.todayBirthdays = todayBdays;
        this.upcomingBirthdays = upcomingBdays.sort((a, b) => a.eventDate.getTime() - b.eventDate.getTime());
        this.cdr.detectChanges();
      },
      error: () => {
        this.todayBirthdays = [];
        this.upcomingBirthdays = [];
        this.cdr.detectChanges();
      }
    });

    // 2. Fetch upcoming work anniversaries
    this.employeeService.getAnniversaries('upcoming').pipe(takeUntil(this.destroy$)).subscribe({
      next: (data: any[]) => {
        const todayAnnivs: any[] = [];
        const upcomingAnnivs: any[] = [];

        data.forEach(emp => {
          const doj = emp.DateJoined ? new Date(emp.DateJoined) : null;
          const initials = ((emp.FirstName || '').charAt(0) + (emp.LastName || '').charAt(0)).toUpperCase();
          const avatarColor = colors[emp.id % colors.length];

          if (doj) {
            const anniv = new Date(doj);
            anniv.setFullYear(today.getFullYear());
            if (anniv < today) {
              anniv.setFullYear(today.getFullYear() + 1);
            }

            const years = today.getFullYear() - doj.getFullYear();
            if (years > 0) {
              const item = {
                ...emp,
                uid: `${emp.id}_Anniversary`,
                eventType: 'Anniversary',
                eventDate: anniv,
                originalDate: doj,
                years,
                isToday: anniv.toDateString() === today.toDateString(),
                initials,
                avatarColor,
                fullImageUrl: emp.profile_image ? `${this.env}${emp.profile_image}` : null
              };

              if (item.isToday) {
                todayAnnivs.push(item);
              } else {
                upcomingAnnivs.push(item);
              }
            }
          }
        });

        this.todayAnniversaries = todayAnnivs;
        this.upcomingAnniversaries = upcomingAnnivs.sort((a, b) => a.eventDate.getTime() - b.eventDate.getTime());
        this.cdr.detectChanges();
      },
      error: () => {
        this.todayAnniversaries = [];
        this.upcomingAnniversaries = [];
        this.cdr.detectChanges();
      }
    });
  }

  getEventDateLabel(eventDate: Date): string {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);

    if (eventDate.toDateString() === today.toDateString()) {
      return 'Today';
    } else if (eventDate.toDateString() === tomorrow.toDateString()) {
      return 'Tomorrow';
    } else {
      const day = eventDate.getDate();
      const monthNames = [
        'January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December'
      ];
      const month = monthNames[eventDate.getMonth()];
      return `${day} ${month}`;
    }
  }

  showWishInput(employeeId: number) {
    this.activeWishEmployeeId = employeeId;
    if (!this.wishMessages[employeeId]) this.wishMessages[employeeId] = '';
  }

  hideWishInput() { this.activeWishEmployeeId = null; }

  sendWish(employeeId: number) {
    const message = this.wishMessages[employeeId]?.trim();
    if (!message) return;
    this.employeeService.sendBirthdayWish(employeeId, message).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        if (!this.birthdayWishes[employeeId]) this.birthdayWishes[employeeId] = [];
        this.birthdayWishes[employeeId].push({ message, sender_name: 'Me' });
        this.wishMessages[employeeId] = '';
        this.hideWishInput();
      },
      error: () => alert('Failed to send wish')
    });
  }

  viewWishes(milestone: any) {
    this.viewingMilestoneName = `${milestone.FirstName} ${milestone.LastName}`;
    this.employeeService.getBirthdayWishes(milestone.id).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any[]) => {
        this.wishesToView = res;
        this.isViewingWishes = true;
        this.cdr.detectChanges();
      }
    });
  }

  closeWishesModal() {
    this.isViewingWishes = false;
    this.wishesToView = [];
    this.viewingMilestoneName = '';
  }

  private setupEnvironment() {
    this.env = environment.apiURL.startsWith('http') ? environment.apiURL : `${environment.apiURL}`;
  }

  private loadEmployeeProfile() {
    this.currentEmployee = null;
    this.employeeService.getMyProfile().pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        this.currentEmployee = res;
        this.userDesignation = res.designation_name || res.designation || null;
        const deptId = res?.DepartmentId ?? res?.department_id ?? null;
        this.userDepartmentId = deptId !== null ? Number(deptId) : null;
        this.cdr.detectChanges();
      },
      error: () => { this.currentEmployee = null; }
    });
  }

  get profileImageUrl(): string {
    if (!this.currentEmployee?.profile_image) return '../../assets/user.png';
    return `${this.env}${this.currentEmployee.profile_image}`;
  }

  private setupGreetingAndDate() {
    const hour = new Date().getHours();
    if (hour < 12) this.greeting = 'Good Morning';
    else if (hour < 17) this.greeting = 'Good Afternoon';
    else this.greeting = 'Good Evening';

    const d = new Date();
    this.todayDate = d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: '2-digit' });
  }

  private setupClock() {
    if (this.clockInterval) clearInterval(this.clockInterval);
    this.clockInterval = setInterval(() => {
      this.currentTime = new Date().toLocaleTimeString('en-US', { hour12: true });
      if ((this.isOverallClockedIn || this.isClockedIn) && this.currentPunches && this.currentPunches.length > 0 && new Date().getSeconds() % 30 === 0) {
        this.recalculateTodayOverviewMetrics();
      }
    }, 1000);
  }

  async showLoginSuccessAlert() {
    const alert = await this.alertController.create({
      header: 'Information',
      message: 'Login Successful',
      backdropDismiss: false,
      buttons: [{ text: 'OK' }]
    });
    await alert.present();
  }

  attendance() { this.router.navigate(['/Me']); }
  wfhRequest() { this.router.navigate(['/Me'], { queryParams: { action: 'wfh' } }); }
  remoteRequest() { this.router.navigate(['/Me'], { queryParams: { action: 'remote' } }); }
  leaves() { this.router.navigate(['/leaves']); }
  myteam() { this.router.navigate(['/MyTeam']); }
  payslips() { this.router.navigate(['/MyPay']); }
  profile() { this.router.navigate(['/profile']); }
  workTrack() { this.router.navigate(['/workTrack']); }
  viewAllAnnouncements() { this.router.navigate(['/administration/org-setup']); }

  private get isHRRole(): boolean {
    const role = (localStorage.getItem('role') || '').toLowerCase();
    return role === 'hr' || role === 'admin';
  }

  get canViewTeamWorkSummary(): boolean {
    return this.isHRRole || (this.hasReportingTeam && this.teamMembers.length > 0);
  }

  loadReportingTeamForWorkSummary() {
    this.employeeService.getMyReportingTeam().pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        const list = res?.reporting || res?.team || res?.data || res || [];
        const members = Array.isArray(list) ? list : [];
        if (members.length > 0) {
          this.applyReportingTeamMembers(members);
        } else {
          this.fallbackLoadOrgTreeReporting();
        }
      },
      error: () => {
        this.fallbackLoadOrgTreeReporting();
      }
    });
  }

  private fallbackLoadOrgTreeReporting() {
    const empId = this.currentEmployee?.id || this.currentEmployee?.employee_id;
    if (!empId) {
      if (this.isHRRole) {
        this.fallbackLoadHRTeamList();
      } else {
        this.applyReportingTeamMembers([]);
      }
      return;
    }
    this.employeeService.getReportingEmployees(Number(empId)).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        const list = res?.reporting || res?.data || res || [];
        const members = Array.isArray(list) ? list : [];
        if (members.length > 0) {
          this.applyReportingTeamMembers(members);
        } else if (this.isHRRole) {
          this.fallbackLoadHRTeamList();
        } else {
          this.applyReportingTeamMembers([]);
        }
      },
      error: () => {
        if (this.isHRRole) {
          this.fallbackLoadHRTeamList();
        } else {
          this.applyReportingTeamMembers([]);
        }
      }
    });
  }

  private fallbackLoadHRTeamList() {
    this.employeeService.getMyTeamList().pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        const list = res?.team || res?.data || res || [];
        this.applyReportingTeamMembers(Array.isArray(list) ? list : []);
      },
      error: () => {
        this.applyReportingTeamMembers([]);
      }
    });
  }

  private applyReportingTeamMembers(members: any[]) {
    this.teamMembers = members;
    this.hasReportingTeam = this.teamMembers.length > 0;
    if (!this.hasReportingTeam && this.workSummaryMode === 'team') {
      this.workSummaryMode = 'my';
    }
    if (this.hasReportingTeam && this.workSummaryMode === 'team' && !this.teamWorkLoaded) {
      this.loadTeamWorkSummary();
    }
    this.cdr.detectChanges();
  }

  selectTeamMemberSummary(member: any) {
    if (this.selectedTeamMember?.id === member?.id) {
      this.selectedTeamMember = null;
    } else {
      this.selectedTeamMember = member;
    }
    this.cdr.detectChanges();
  }

  clearSelectedTeamMember() {
    this.selectedTeamMember = null;
    this.cdr.detectChanges();
  }

  setWorkSummaryMode(mode: 'my' | 'team') {
    if (this.workSummaryMode === mode) return;
    this.workSummaryMode = mode;
    if (mode === 'team' && !this.teamWorkLoaded) {
      this.loadTeamWorkSummary();
    }
    this.cdr.detectChanges();
  }

  loadTeamWorkSummary() {
    if (!this.teamMembers.length) {
      this.teamWorkLoaded = true;
      return;
    }
    this.teamWorkLoading = true;
    const now = new Date();
    const month = now.getMonth() + 1;
    const year = now.getFullYear();

    const requests = this.teamMembers.map((member: any) => {
      const empId = member.id || member.employee_id;
      if (!empId) return of([]);
      return this.timesheetService.getTeamMemberTimesheets(empId, { month, year }).pipe(
        catchError(() => of([]))
      );
    });

    forkJoin(requests).pipe(takeUntil(this.destroy$)).subscribe({
      next: (responses: any[]) => {
        let teamTotalHours = 0;
        let teamApproved = 0;
        let teamPending = 0;
        let teamRejected = 0;
        let approvedMembers = 0;
        let pendingMembers = 0;
        let rejectedMembers = 0;
        let missingMembers = 0;

        const workingDaysSoFar = this.getWorkingDaysInMonthUpToToday(now);

        const memberRows = this.teamMembers.map((member: any, idx: number) => {
          const raw = responses[idx];
          const logs = Array.isArray(raw) ? raw : (raw?.data || []);
          let hrs = 0;
          let app = 0;
          let pen = 0;
          let rej = 0;

          logs.forEach((entry: any) => {
            hrs += Number(entry.total_hours || 0);
            const st = String(entry.status || '').toLowerCase();
            if (st === 'approved' || st === 'verified') app++;
            else if (st === 'rejected') rej++;
            else pen++;
          });

          hrs = Math.round(hrs * 10) / 10;
          teamTotalHours += hrs;
          teamApproved += app;
          teamPending += pen;
          teamRejected += rej;

          let status: 'approved' | 'pending' | 'rejected' | 'missing' = 'missing';
          let statusLabel = 'No Logs';
          if (logs.length === 0) {
            missingMembers++;
          } else if (pen > 0) {
            status = 'pending';
            statusLabel = `${pen} Pending`;
            pendingMembers++;
          } else if (rej > 0 && app === 0) {
            status = 'rejected';
            statusLabel = 'Rejected';
            rejectedMembers++;
          } else {
            status = 'approved';
            statusLabel = 'Approved';
            approvedMembers++;
          }

          const firstName = member.FirstName || member.first_name || '';
          const lastName = member.LastName || member.last_name || '';
          const fullName = (member.FullName || member.full_name || member.employee_name || `${firstName} ${lastName}`).trim() || 'Team Member';
          const parts = fullName.split(/\s+/);
          const initials = parts.length >= 2
            ? `${parts[0][0]}${parts[1][0]}`.toUpperCase()
            : fullName.slice(0, 2).toUpperCase();

          const rawImg = member.profile_image || member.employee_profile_image || member.profile_picture || '';
          let avatarUrl: string | null = null;
          if (rawImg) {
            if (rawImg.startsWith('http://') || rawImg.startsWith('https://')) {
              avatarUrl = rawImg;
            } else {
              const cleanImg = rawImg.startsWith('/') ? rawImg : `/${rawImg}`;
              avatarUrl = `${this.env}${cleanImg}`;
            }
          }

          const uniqueDays = new Set(
            logs.map((entry: any) => String(entry.date || entry.work_date || entry.created_at || '').split('T')[0]).filter(Boolean)
          ).size || logs.length;
          const notSubmittedDays = Math.max(0, workingDaysSoFar - uniqueDays);

          const memberTotalSegments = app + pen + rej + notSubmittedDays;
          let memberDonutBg = 'conic-gradient(#e2e8f0 0deg 360deg)';
          if (memberTotalSegments > 0) {
            const mAppDeg = (app / memberTotalSegments) * 360;
            const mPenDeg = mAppDeg + (pen / memberTotalSegments) * 360;
            const mRejDeg = mPenDeg + (rej / memberTotalSegments) * 360;
            memberDonutBg = `conic-gradient(#16a34a 0deg ${mAppDeg}deg, #f59e0b ${mAppDeg}deg ${mPenDeg}deg, #ef4444 ${mPenDeg}deg ${mRejDeg}deg, #cbd5e1 ${mRejDeg}deg 360deg)`;
          }

          return {
            id: member.id || member.employee_id || idx,
            name: fullName,
            initials,
            avatarUrl,
            imageFailed: false,
            totalHours: hrs,
            submittedDays: uniqueDays,
            notSubmittedDays,
            approvedCount: app,
            pendingCount: pen,
            rejectedCount: rej,
            donutBackground: memberDonutBg,
            status,
            statusLabel,
            progressPercent: 0
          };
        });

        const maxHrs = Math.max(...memberRows.map(m => m.totalHours), 1);
        memberRows.forEach(m => {
          m.progressPercent = m.totalHours > 0 ? Math.max(8, Math.round((m.totalHours / maxHrs) * 100)) : 0;
        });
        memberRows.sort((a, b) => b.totalHours - a.totalHours);

        const totalSegments = approvedMembers + pendingMembers + rejectedMembers + missingMembers;
        let donutBg = 'conic-gradient(#e2e8f0 0deg 360deg)';
        if (totalSegments > 0) {
          const appDeg = (approvedMembers / totalSegments) * 360;
          const penDeg = appDeg + (pendingMembers / totalSegments) * 360;
          const rejDeg = penDeg + (rejectedMembers / totalSegments) * 360;
          donutBg = `conic-gradient(#16a34a 0deg ${appDeg}deg, #f59e0b ${appDeg}deg ${penDeg}deg, #ef4444 ${penDeg}deg ${rejDeg}deg, #cbd5e1 ${rejDeg}deg 360deg)`;
        }

        this.teamMemberSummaries = memberRows;
        this.teamWorkSummary = {
          totalHours: Math.round(teamTotalHours * 10) / 10,
          approvedLogs: teamApproved,
          pendingLogs: teamPending,
          rejectedLogs: teamRejected,
          approvedMembers,
          pendingMembers,
          rejectedMembers,
          missingMembers,
          donutBackground: donutBg
        };
        this.teamWorkLoading = false;
        this.teamWorkLoaded = true;
        this.cdr.detectChanges();
      },
      error: () => {
        this.teamWorkLoading = false;
        this.teamWorkLoaded = true;
        this.cdr.detectChanges();
      }
    });
  }

  private getWorkingDaysInMonthUpToToday(refDate: Date): number {
    const year = refDate.getFullYear();
    const month = refDate.getMonth();
    const todayDay = refDate.getDate();
    let count = 0;
    for (let d = 1; d <= todayDay; d++) {
      const dow = new Date(year, month, d).getDay();
      if (dow !== 0 && dow !== 6) {
        count++;
      }
    }
    return count;
  }

  loadWorkReportMonthlySummary() {
    const now = new Date();
    const month = now.getMonth() + 1;
    const year = now.getFullYear();
    this.workReportSummary.monthLabel = now.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

    this.timesheetService.getAssignmentStatus().pipe(takeUntil(this.destroy$)).subscribe({
      next: (status) => {
        const req$ = status?.timesheet_type === 'project'
          ? this.timesheetService.getMyProjectTimesheets({ month, year })
          : this.timesheetService.getMyRegularTimesheets({ month, year });

        req$.pipe(takeUntil(this.destroy$)).subscribe({
          next: (res: any) => {
            const list = Array.isArray(res) ? res : (res?.data || []);
            this.computeWorkReportSummary(list);
          },
          error: () => {
            // Keep default 0s on error
          }
        });
      },
      error: () => {
        this.timesheetService.getMyRegularTimesheets({ month, year }).pipe(takeUntil(this.destroy$)).subscribe({
          next: (res: any) => {
            const list = Array.isArray(res) ? res : (res?.data || []);
            this.computeWorkReportSummary(list);
          },
          error: () => { }
        });
      }
    });
  }

  private computeWorkReportSummary(list: any[]) {
    let totalHours = 0;
    let approved = 0;
    let pending = 0;
    let rejected = 0;
    const daysSet = new Set<string>();
    const hoursByDate: Record<string, number> = {};
    const statusesByDate: Record<string, string[]> = {};

    for (const item of list) {
      const hrs = Number(item?.total_hours || 0);
      const s = String(item?.status || '').toLowerCase();
      if (item?.date) {
        const key = String(item.date).slice(0, 10);
        daysSet.add(key);
        hoursByDate[key] = (hoursByDate[key] || 0) + hrs;
        if (!statusesByDate[key]) statusesByDate[key] = [];
        statusesByDate[key].push(s);
      }
      totalHours += hrs;
      if (s === 'approved' || s === 'verified') approved++;
      else if (s === 'rejected') rejected++;
      else pending++;
    }

    // Build last 8 working days (excluding Saturday & Sunday) with Work Track status colors
    const today = new Date();
    const rawDays: {
      dateKey: string;
      label: string;
      fullDate: string;
      hours: number;
      status: 'approved' | 'pending' | 'rejected' | 'none';
      statusLabel: string;
    }[] = [];

    const cursor = new Date(today);
    while (rawDays.length < 8) {
      const dow = cursor.getDay();
      if (dow !== 0 && dow !== 6) {
        const yyyy = cursor.getFullYear();
        const mm = String(cursor.getMonth() + 1).padStart(2, '0');
        const dd = String(cursor.getDate()).padStart(2, '0');
        const dateKey = `${yyyy}-${mm}-${dd}`;
        const label = cursor.toLocaleDateString('en-US', { day: '2-digit', month: 'short' });
        const fullDate = cursor.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
        const hours = Math.round((hoursByDate[dateKey] || 0) * 10) / 10;

        const dayStatuses = statusesByDate[dateKey] || [];
        let status: 'approved' | 'pending' | 'rejected' | 'none' = 'none';
        let statusLabel = '';
        if (dayStatuses.length > 0) {
          if (dayStatuses.some(st => st === 'rejected')) {
            status = 'rejected';
            statusLabel = 'Rejected';
          } else if (dayStatuses.some(st => st === 'submitted' || st === 'pending')) {
            status = 'pending';
            statusLabel = 'Pending';
          } else if (dayStatuses.some(st => st === 'approved' || st === 'verified')) {
            status = 'approved';
            statusLabel = 'Approved';
          } else if (hours > 0) {
            status = 'pending';
            statusLabel = 'Submitted';
          }
        }

        rawDays.unshift({ dateKey, label, fullDate, hours, status, statusLabel });
      }
      cursor.setDate(cursor.getDate() - 1);
    }

    const maxHours = Math.max(8, ...rawDays.map(d => d.hours));
    this.lastFiveDaysLogs = rawDays.map(d => ({
      ...d,
      barHeight: d.hours > 0 ? Math.max(12, Math.round((d.hours / maxHours) * 78)) : 4
    }));

    this.workReportSummary = {
      ...this.workReportSummary,
      totalHours: Math.round(totalHours * 10) / 10,
      daysLogged: daysSet.size,
      approved,
      pending,
      rejected
    };
    this.cdr.detectChanges();
  }

  get workReportDonutGradient(): string {
    const total = this.workReportSummary.approved + this.workReportSummary.pending + this.workReportSummary.rejected;
    if (total === 0) {
      return 'conic-gradient(#22c55e 0deg 360deg)';
    }
    const appDeg = (this.workReportSummary.approved / total) * 360;
    const penDeg = appDeg + (this.workReportSummary.pending / total) * 360;
    return `conic-gradient(#22c55e 0deg ${appDeg}deg, #3b82f6 ${appDeg}deg ${penDeg}deg, #f59e0b ${penDeg}deg 360deg)`;
  }

  async showWorkInProgressToast(featureName?: string) {
    const msg = featureName ? `${featureName} - Work in progress` : 'Work in progress';
    const toast = await this.toastController.create({
      message: msg,
      duration: 1500,
      position: 'top',
      color: 'warning',
      icon: 'alert-circle',
      cssClass: 'wip-custom-toast'
    });
    await toast.present();
  }

  getMonthCycleLabel(startMonthNumber: number = 1): string {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const startIdx = (Number(startMonthNumber) - 1 + 12) % 12;
    const endIdx = (startIdx + 11) % 12;
    return `${months[startIdx]} - ${months[endIdx]}`;
  }

  loadLeaveBalance() {
    // Fetch leave plans to get configured start month of active leave plan
    this.leavePlanService.getLeavePlans().pipe(takeUntil(this.destroy$)).subscribe({
      next: (plans: any[]) => {
        if (plans && plans.length > 0) {
          const activePlan = plans.find((p: any) => p.is_active || p.is_active === 1) || plans[0];
          if (activePlan && activePlan.leave_year_start_month) {
            this.leaveCycleLabel = this.getMonthCycleLabel(activePlan.leave_year_start_month);
          }
        }
      },
      error: () => { }
    });

    this.employeeLeaves.getLeaveBalance(this.currentYear).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        const startMonth = res.leave_year_start_month || res.start_month || res.leave_plan?.leave_year_start_month || res.plan?.leave_year_start_month;
        if (startMonth) {
          this.leaveCycleLabel = this.getMonthCycleLabel(startMonth);
        }
        const balances = res.balances || [];
        this.leaveCodeIdMap = {};
        balances.forEach((item: any) => { this.leaveCodeIdMap[item.type_code] = item.leave_type_id || item.id; });
        this.leaveCards = balances.map((item: any) => {
          const allocated = Number(item.allocated_days) || 0;
          const used = Number(item.used_days) || 0;
          const code = (item.type_code || '').toUpperCase();
          const isLOP = code === 'LOP';
          return {
            title: item.type_name,
            code: code,
            allocated_days: isLOP ? 0 : allocated,
            used: isLOP ? this.combinedLopDays : used,
            available: isLOP ? 0 : (Number(item.available_days) - (Number(item.pending_days) || 0)),
            usedPercent: isLOP ? 0 : (allocated > 0 ? Math.round((used / allocated) * 100) : 0),
            icon: this.getLeaveIcon(item.type_code),
            isLOP: isLOP,
            bg_color: item.bg_color,
            icon_path: item.icon_path
          };
        });
      },
      error: err => console.error(err)
    });
  }

  loadCurrentMonthLOP() {
    const today = new Date();
    const year = today.getFullYear();
    const month = today.getMonth() + 1;
    const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
    const lastDay = new Date(year, month, 0).getDate();
    const endDate = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

    this.attendanceApi.getMonthlyReport({ startDate, endDate, month, year }).subscribe({
      next: (res: any) => {
        this.attendanceLopDays = Number(res?.summary?.lop_days ?? res?.lop_days ?? 0);
        this.recalculateLopCard();
      },
      error: (err) => console.error('Error fetching LOP data:', err),
    });
  }

  loadCurrentMonthLeaves() {
    const today = new Date();
    const cm = today.getMonth();
    const cy = today.getFullYear();

    this.leaveRequestService.getMyLeaves(this.currentYear).subscribe({
      next: (res: any[]) => {
        this.namedLopDays = res
          .filter(l => {
            if (l.status.toUpperCase() !== 'APPROVED') return false;
            const isLop = l.type_name?.toLowerCase().includes('loss of pay') || (l.type_code || '').toUpperCase() === 'LOP';
            if (!isLop) return false;
            const d = new Date(l.start_date || l.from_date);
            return d.getMonth() === cm && d.getFullYear() === cy;
          })
          .reduce((sum, l) => sum + Number(l.total_days || l.days || 0), 0);
        this.recalculateLopCard();
      },
      error: (err) => console.error('Error fetching leaves for LOP:', err),
    });
  }

  recalculateLopCard() {
    this.leaveCards = this.leaveCards.map(card => {
      if (card.isLOP) {
        return {
          ...card,
          used: this.combinedLopDays,
          available: 0,
          usedPercent: 0
        };
      }
      return card;
    });
    this.cdr.detectChanges();
  }

  getLeaveIcon(code: string): string {
    const map: any = { CL: 'CL.svg', SL: 'SL.svg', ML: 'ML.svg', CO: 'CO.svg', PL: 'CL.svg', UL: 'UL.svg' };
    return `assets/leave-icons/${map[code] || 'CL.svg'}`;
  }

  isCEO(): boolean {
    return this.currentEmployee?.designation_name?.toLowerCase() === 'ceo';
  }

  get isWorkTrackEligible(): boolean {
    if (this.isCEO()) return false;
    if (this.userDesignation?.toLowerCase().includes('management')) return false;
    if (!this.userDepartmentId || !this.workTrackDepartmentIds.length) return false;
    return this.workTrackDepartmentIds.includes(Number(this.userDepartmentId));
  }

  trackById(index: number, item: any) {
    return item.uid || item.id || item.employee_id || index;
  }

  loadAnnouncements() {
    this.adminService.getAnnouncements().pipe(takeUntil(this.destroy$)).subscribe({
      next: (data: any[]) => {
        this.announcements = data;
        this.startAnnounceCarousel();
        this.cdr.detectChanges();
      },
      error: () => { }
    });
  }

  startAnnounceCarousel() {
    if (this.announceTimer) clearInterval(this.announceTimer);
    if (this.announcements.length > 1) {
      this.announceTimer = setInterval(() => { this.nextAnnounce(); }, 5000);
    }
  }

  nextAnnounce() {
    this.currentAnnounceIndex = (this.currentAnnounceIndex + 1) % this.announcements.length;
    this.cdr.detectChanges();
  }

  prevAnnounce() {
    this.currentAnnounceIndex = (this.currentAnnounceIndex - 1 + this.announcements.length) % this.announcements.length;
    this.cdr.detectChanges();
  }

  private currentPunches: any[] = [];

  private refreshAttendanceState() {
    this.attendanceApi.getTodayAttendance(true).pipe(takeUntil(this.destroy$)).subscribe(res => {
      const punches = res?.punches || [];
      this.currentPunches = punches;
      const lastPunch = punches && punches.length > 0 ? punches[punches.length - 1] : null;
      this.isAutoClockedOut = res?.is_auto_clocked_out || (lastPunch ? ((lastPunch.notes || '').includes('OUT Missing') || (lastPunch.notes || '').includes('Auto Clock-Out')) : false);

      const isBiometricPunch = (p: any): boolean => {
        if (!p) return false;
        const src = (p.source || '').toLowerCase();
        const mode = (p.work_mode || '').toLowerCase();
        const notes = (p.notes || '').toLowerCase();
        const loc = (p.location || '').toLowerCase();
        const dev = p.device_info != null ? String(p.device_info).trim().toLowerCase() : '';
        if (src === 'biometric' || mode === 'biometric' || notes.includes('biometric')) return true;
        if (dev === '1' || dev === '2' || dev === '3' || (dev && /^\d+$/.test(dev))) return true;
        if (loc.includes('main door') || loc.includes('door') || loc.includes('svs') || (loc.includes('floor') && !loc.includes('office'))) return true;
        return false;
      };

      const webPunches = punches.filter((p: any) => !isBiometricPunch(p));
      const lastWebPunch = webPunches.length > 0 ? webPunches[webPunches.length - 1] : null;
      const isWebClockedIn = res?.is_web_clocked_in !== undefined && res?.is_web_clocked_in !== null
        ? Boolean(res.is_web_clocked_in)
        : (!this.isAutoClockedOut && lastWebPunch ? lastWebPunch.punch_type === 'in' : false);

      const isOverallIn = lastPunch ? lastPunch.punch_type === 'in' : false;
      this.isOverallClockedIn = !this.isAutoClockedOut && (res?.is_clocked_in !== undefined ? Boolean(res.is_clocked_in) : Boolean(isOverallIn));
      this.isClockedIn = isWebClockedIn;
      this.hasPunchedToday = punches.length > 0 && !this.isAutoClockedOut;
      this.attendanceApi.setClockState(isWebClockedIn);

      if (this.isAutoClockedOut) {
        this.todayAttendance = null;
        this.todayEffectivePercentage = 0;
      } else if (this.hasPunchedToday) {
        this.recalculateTodayOverviewMetrics(res);
      }

      this.cdr.detectChanges();
    });
  }

  private recalculateTodayOverviewMetrics(res?: any) {
    if (!this.currentPunches || !this.currentPunches.length || this.isAutoClockedOut) return;

    const metrics = this.calculateMetricsFromPunches(this.currentPunches, true);
    const effHours = metrics.totalWorkHours;
    const grossHours = metrics.grossHours;

    const lastActivePunch = this.currentPunches[this.currentPunches.length - 1];
    const firstActivePunch = this.currentPunches[0];

    const firstCheckIn = res?.attendance?.first_check_in || res?.first_check_in || this.todayAttendance?.first_check_in || firstActivePunch.punch_time;
    const lastCheckOut = lastActivePunch.punch_type === 'out' ? (res?.attendance?.last_check_out || res?.last_check_out || lastActivePunch.punch_time) : null;

    this.todayAttendance = {
      ...this.todayAttendance,
      attendance_date: new Date().toISOString().split('T')[0],
      first_check_in: firstCheckIn,
      last_check_out: lastCheckOut,
      gross_hours: grossHours,
      work_mode: res?.attendance?.work_mode || res?.work_mode || this.todayAttendance?.work_mode || (lastActivePunch ? lastActivePunch.work_mode : firstActivePunch.work_mode),
      effective_hours: effHours,
      total_work_hours: effHours
    };

    const eff = parseFloat(effHours) || 0;
    this.todayEffectivePercentage = Math.round((eff / 8) * 100);
    this.cdr.detectChanges();
  }

  private parsePunchTimeToMs(dateVal: any): number {
    if (!dateVal) return 0;
    if (typeof dateVal === 'number') return dateVal;
    if (dateVal instanceof Date) return dateVal.getTime();
    if (typeof dateVal === 'string') {
      const clean = dateVal.trim();
      if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?(\.\d+)?$/.test(clean)) {
        const isoStr = clean.replace(' ', 'T');
        return new Date(`${isoStr}+05:30`).getTime();
      }
      if (clean.includes('+') || clean.endsWith('Z')) {
        return new Date(clean).getTime();
      }
      const d = new Date(clean);
      if (!isNaN(d.getTime())) return d.getTime();
    }
    return 0;
  }

  private calculateMetricsFromPunches(rawPunches: any[], isToday: boolean): {
    totalWorkHours: string;
    grossHours: string;
    totalWorkMinutes: number;
    grossMinutes: number;
    hasAnyValidOut: boolean;
  } {
    if (!rawPunches || !rawPunches.length) {
      return { totalWorkHours: '0.00', grossHours: '0.00', totalWorkMinutes: 0, grossMinutes: 0, hasAnyValidOut: false };
    }

    const isUserAgent = (dev: string) => {
      const lower = (dev || '').toLowerCase();
      return (
        lower.includes('mozilla') ||
        lower.includes('applewebkit') ||
        lower.includes('chrome') ||
        lower.includes('safari') ||
        lower.includes('windows nt') ||
        dev.length > 20
      );
    };

    const isBio = (p: any): boolean => {
      if (!p) return false;
      const src = (p.source || '').toLowerCase();
      const wm = (p.work_mode || '').toLowerCase();
      const notes = (p.notes || '').toLowerCase();
      const dev = String(p.device_info != null ? p.device_info : (p.device_id != null ? p.device_id : (p.deviceId != null ? p.deviceId : ''))).trim();
      if (src === 'biometric' || wm === 'biometric' || notes.includes('biometric')) return true;
      if (!isUserAgent(dev) && (dev && (/^\d+$/.test(dev) || dev.toLowerCase().includes('device') || dev.toLowerCase().includes('floor') || dev.toLowerCase().includes('svs')))) {
        return true;
      }
      return false;
    };

    // Filter out synthetic 'Biometric Check-In' punches which duplicate real biometric logs
    const cleanPunches = rawPunches.filter(p => !(p.notes || '').includes('Biometric Check-In'));

    const punches = cleanPunches.slice().sort((a, b) => this.parsePunchTimeToMs(a.punch_time) - this.parsePunchTimeToMs(b.punch_time));
    let earliestInMs: number | null = null;
    let latestOutMs: number | null = null;
    let hasAnyValidOut = false;

    for (const p of punches) {
      const isAuto = (p.notes || '').includes('OUT Missing') || (p.notes || '').includes('Auto Clock-Out');
      if (isAuto) continue; // Do not use auto clock-out to determine earliest or latest punch times
      const t = this.parsePunchTimeToMs(p.punch_time);
      if (t > 0) {
        if (earliestInMs === null || t < earliestInMs) earliestInMs = t;
        if (latestOutMs === null || t > latestOutMs) latestOutMs = t;
      }
    }

    const uniquePunches: any[] = [];
    for (const p of punches) {
      const pMs = this.parsePunchTimeToMs(p.punch_time);
      const lastP = uniquePunches.length ? uniquePunches[uniquePunches.length - 1] : null;
      if (lastP) {
        const lastMs = this.parsePunchTimeToMs(lastP.punch_time);
        const sameSource = (p.source || 'web') === (lastP.source || 'web');
        const pDev = String(p.device_id || p.device_info || p.location || '').trim();
        const lastDev = String(lastP.device_id || lastP.device_info || lastP.location || '').trim();
        if (pMs === lastMs && sameSource && pDev === lastDev) {
          continue;
        }
      }
      uniquePunches.push(p);
    }

    const bioPunches = uniquePunches.filter(p => isBio(p));
    const webPunches = uniquePunches.filter(p => !isBio(p));
    const workIntervals: { start: number; end: number }[] = [];

    if (bioPunches.length > 0) {
      // Group bio punches by device/location stream so multi-floor punches alternate cleanly per floor
      const bioStreamMap = new Map<string, any[]>();
      for (const bp of bioPunches) {
        const streamKey = String(bp.device_id || bp.location || 'default').trim();
        if (!bioStreamMap.has(streamKey)) bioStreamMap.set(streamKey, []);
        bioStreamMap.get(streamKey)!.push(bp);
      }

      let firstBioInMs: number | null = null;
      let lastBioOutMs: number | null = null;

      bioStreamMap.forEach((streamPunches) => {
        streamPunches.sort((a, b) => this.parsePunchTimeToMs(a.punch_time) - this.parsePunchTimeToMs(b.punch_time));
        let currentIn: any = null;
        for (const p of streamPunches) {
          const pMs = this.parsePunchTimeToMs(p.punch_time);
          const pt = currentIn ? 'out' : 'in';
          if (pt === 'in') {
            if (firstBioInMs === null || pMs < firstBioInMs) firstBioInMs = pMs;
            currentIn = p;
          } else {
            const inMs = this.parsePunchTimeToMs(currentIn.punch_time);
            if (pMs > inMs) {
              workIntervals.push({ start: inMs, end: pMs });
              hasAnyValidOut = true;
              if (lastBioOutMs === null || pMs > lastBioOutMs) lastBioOutMs = pMs;
            }
            currentIn = null;
          }
        }
        if (currentIn && isToday) {
          const inMs = this.parsePunchTimeToMs(currentIn.punch_time);
          const nowMs = Date.now();
          if (nowMs > inMs) {
            workIntervals.push({ start: inMs, end: nowMs });
            if (latestOutMs === null || nowMs > latestOutMs) latestOutMs = nowMs;
          }
        }
      });

      // Include completed non-overlapping web sessions before first bio punch or after last bio punch
      if (webPunches.length > 0) {
        let webCurrentIn: any = null;
        for (const wp of webPunches) {
          const wpMs = this.parsePunchTimeToMs(wp.punch_time);
          const wpt = (wp.punch_type || wp.direction || '').toLowerCase();
          const isAuto = (wp.notes || '').includes('OUT Missing') || (wp.notes || '').includes('Auto Clock-Out');

          if (wpt === 'in') {
            webCurrentIn = wp;
          } else if (wpt === 'out') {
            // If auto web checkout, do not calculate/add effective hours
            if (webCurrentIn && !isAuto) {
              const winMs = this.parsePunchTimeToMs(webCurrentIn.punch_time);
              if (wpMs > winMs) {
                // Pre-biometric web work
                if (firstBioInMs !== null && winMs < firstBioInMs) {
                  workIntervals.push({ start: winMs, end: Math.min(wpMs, firstBioInMs) });
                  hasAnyValidOut = true;
                }
                // Post-biometric web work (manual checkout only)
                const effectiveBioOut = lastBioOutMs !== null ? lastBioOutMs : firstBioInMs;
                if (effectiveBioOut !== null && wpMs > effectiveBioOut) {
                  const postBioStart = Math.max(winMs, effectiveBioOut);
                  if (wpMs > postBioStart) {
                    workIntervals.push({ start: postBioStart, end: wpMs });
                    hasAnyValidOut = true;
                  }
                }
              }
            }
            webCurrentIn = null;
          }
        }

        if (webCurrentIn && isToday) {
          const winMs = this.parsePunchTimeToMs(webCurrentIn.punch_time);
          const nowMs = Date.now();
          const effectiveBioOut = lastBioOutMs !== null ? lastBioOutMs : firstBioInMs;
          if (effectiveBioOut !== null && nowMs > effectiveBioOut) {
            const postBioStart = Math.max(winMs, effectiveBioOut);
            if (nowMs > postBioStart) {
              workIntervals.push({ start: postBioStart, end: nowMs });
              if (latestOutMs === null || nowMs > latestOutMs) latestOutMs = nowMs;
            }
          }
        }
      }
    } else {
      // Web only
      let webCurrentIn: any = null;
      for (const p of webPunches) {
        const pMs = this.parsePunchTimeToMs(p.punch_time);
        const pt = (p.punch_type || p.direction || '').toLowerCase();
        const isAuto = (p.notes || '').includes('OUT Missing') || (p.notes || '').includes('Auto Clock-Out');

        if (pt === 'in') {
          if (webCurrentIn) {
            const prevMs = this.parsePunchTimeToMs(webCurrentIn.punch_time);
            if (pMs > prevMs) {
              workIntervals.push({ start: prevMs, end: pMs });
              hasAnyValidOut = true;
            }
          }
          webCurrentIn = p;
        } else if (pt === 'out') {
          if (webCurrentIn && !isAuto) {
            const inMs = this.parsePunchTimeToMs(webCurrentIn.punch_time);
            if (pMs > inMs) {
              workIntervals.push({ start: inMs, end: pMs });
              hasAnyValidOut = true;
            }
          }
          webCurrentIn = null;
        }
      }

      if (webCurrentIn && isToday) {
        const inMs = this.parsePunchTimeToMs(webCurrentIn.punch_time);
        const nowMs = Date.now();
        if (nowMs > inMs) {
          workIntervals.push({ start: inMs, end: nowMs });
          if (latestOutMs === null || nowMs > latestOutMs) latestOutMs = nowMs;
        }
      }
    }

    workIntervals.sort((a, b) => a.start - b.start);
    const mergedIntervals: { start: number; end: number }[] = [];
    for (const interval of workIntervals) {
      if (!mergedIntervals.length || mergedIntervals[mergedIntervals.length - 1].end < interval.start) {
        mergedIntervals.push({ ...interval });
      } else {
        mergedIntervals[mergedIntervals.length - 1].end = Math.max(
          mergedIntervals[mergedIntervals.length - 1].end,
          interval.end
        );
      }
    }

    const totalWorkMs = mergedIntervals.reduce((acc, curr) => acc + (curr.end - curr.start), 0);
    const totalWorkMinutes = totalWorkMs / (1000 * 60);

    let grossMinutes = 0;
    if (earliestInMs !== null) {
      const nowMs = Date.now();
      const endMs = isToday && nowMs > (latestOutMs || 0) ? nowMs : (latestOutMs !== null ? latestOutMs : earliestInMs);
      if (endMs > earliestInMs) {
        grossMinutes = (endMs - earliestInMs) / (1000 * 60);
      }
    }

    return {
      totalWorkHours: (totalWorkMinutes / 60).toFixed(2),
      grossHours: (grossMinutes / 60).toFixed(2),
      totalWorkMinutes,
      grossMinutes,
      hasAnyValidOut
    };
  }

  private formatMinutesToHours(val: any): string {
    if (!val) return '0h 0m';
    const totalMinutes = typeof val === 'number' ? val : parseInt(val.toString().replace(/[^0-9]/g, '')) || 0;
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${hours}h ${minutes}m`;
  }

  formatGrossHours(val: any): string {
    if (val === null || val === undefined || val === '') return '0h 0m';
    const str = val.toString().trim();
    if (str === '-' || str === '0') return '0h 0m';
    // Already formatted as "Xh Ym" or "Xh Y m"
    if (str.includes('h')) {
      const hPart = parseFloat(str.split('h')[0].trim()) || 0;
      const mPart = parseFloat((str.split('h')[1] || '').replace(/[^0-9.]/g, '')) || 0;
      return `${hPart}h ${mPart}m`;
    }
    // Numeric decimal hours (e.g. 7.5 from monthly report or "7.50")
    const num = parseFloat(str);
    if (!isNaN(num)) {
      const hours = Math.floor(num);
      const minutes = Math.round((num - hours) * 60);
      return `${hours}h ${minutes}m`;
    }
    return '0h 0m';
  }

  setAnnounce(index: number) {
    this.currentAnnounceIndex = index;
    this.startAnnounceCarousel();
    this.cdr.detectChanges();
  }

  private parseHours(val: any): number {
    if (val === null || val === undefined) return 0;
    if (typeof val === 'number') return val;
    const str = val.toString().trim();
    if (!str) return 0;

    // Check if it's formatted as "Xh Ym" or "Xh Y m"
    if (str.includes('h')) {
      const hPart = str.split('h')[0].trim();
      const mPart = str.split('h')[1]?.replace(/[^0-9]/g, '').trim() || '0';
      const h = parseFloat(hPart) || 0;
      const m = parseFloat(mPart) || 0;
      return h + (m / 60);
    }

    // Fallback: parse as direct float
    const parsed = parseFloat(str);
    return isNaN(parsed) ? 0 : parsed;
  }

  getAttendanceSegments(log: any): { type: 'work' | 'break'; widthPct: number }[] {
    if (!log) return [];

    const workVal = log.total_work_hours !== undefined ? log.total_work_hours : log.effective_hours;
    const workH = this.parseHours(workVal);
    const grossH = this.parseHours(log.gross_hours);

    // Nothing to show
    if (!log.first_check_in || workH <= 0) {
      return [];
    }

    // Reference window in hours (cap at 12 h to prevent tiny-looking bars)
    const refH = Math.max(grossH <= 0 ? workH : grossH, 8);

    const workPct = Math.min((workH / refH) * 100, 100);
    const grossPct = grossH <= 0 ? workPct : Math.min((grossH / refH) * 100, 100);
    const breakPct = Math.max(grossPct - workPct, 0);

    if (breakPct < 0.5) {
      // No meaningful break – single work bar
      return [{ type: 'work', widthPct: workPct }];
    }

    // Split work on both sides of the break (equal halves)
    const halfWorkPct = workPct / 2;
    return [
      { type: 'work', widthPct: halfWorkPct },
      { type: 'break', widthPct: breakPct },
      { type: 'work', widthPct: halfWorkPct },
    ];
  }

  getBreakHours(log: any): string {
    if (!log) return '';
    const gross = this.parseHours(log.gross_hours);
    const workVal = log.total_work_hours !== undefined ? log.total_work_hours : log.effective_hours;
    const work = this.parseHours(workVal);
    if (gross <= 0 || work <= 0 || gross <= work) return '';
    const breakH = gross - work;
    const h = Math.floor(breakH);
    const m = Math.round((breakH - h) * 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }

  getStatusLabel(): string {
    if (this.isOverallClockedIn || this.isClockedIn) return 'In';
    if (!this.hasPunchedToday || this.isAutoClockedOut) return 'Not In Yet';
    return 'Out';
  }

  getStatusClass(): string {
    const label = this.getStatusLabel();
    if (label === 'In') return 'status-in';
    if (label === 'Out') return 'status-out';
    return 'status-pending';
  }

  formatClockTime(timeVal: any): string {
    if (!timeVal) return '--:--';
    const timeStr = timeVal.toString().trim();
    // If it's a full date string or ISO string, parse it using Date
    if (timeStr.includes('-') && (timeStr.includes('T') || timeStr.includes(' '))) {
      const date = new Date(timeStr);
      if (!isNaN(date.getTime())) {
        return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
      }
    }
    // If it's a time-only string e.g. "09:15:00" or "13:30" or "09:15"
    if (timeStr.includes(':')) {
      if (timeStr.toLowerCase().includes('am') || timeStr.toLowerCase().includes('pm')) {
        return timeStr;
      }
      const parts = timeStr.split(':');
      let hours = parseInt(parts[0], 10);
      let minutes = parseInt(parts[1], 10);
      if (!isNaN(hours) && !isNaN(minutes)) {
        const ampm = hours >= 12 ? 'PM' : 'AM';
        hours = hours % 12;
        hours = hours ? hours : 12;
        const minStr = minutes < 10 ? '0' + minutes : minutes.toString();
        const hrStr = hours < 10 ? '0' + hours : hours.toString();
        return `${hrStr}:${minStr} ${ampm}`;
      }
    }
    return timeStr;
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
    if (this.clockInterval) clearInterval(this.clockInterval);
    if (this.announceTimer) clearInterval(this.announceTimer);
  }
}
