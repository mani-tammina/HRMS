import { Component, OnInit, ViewChild, ElementRef, AfterViewInit, OnDestroy } from '@angular/core';
import { IonicModule, ToastController, NavController } from '@ionic/angular';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Subject, takeUntil } from 'rxjs';
import { Chart, registerables } from 'chart.js';
Chart.register(...registerables);

import { AttendanceService } from '../../../core/services/attendance.service';
import { AttendanceApiService } from '../../../core/services/attendance-api.service';
import { AdminService } from '../../../core/services/admin.service';
import { EmployeeService } from '../../../core/services/employee.service';
import { LeaverequestService } from '../../../core/services/leaverequest.service';
import { WorkFromHomeService } from '../../../core/services/work-from-home.service';
import { TimeFormatPipe } from '../../../shared/pipes/time-format.pipe';

import { ClockButtonComponent } from '../../../shared/components/clock-button/clock-button.component';
import { AttendanceLogComponent } from '../../../shared/components/attendance-log/attendance-log.component';
import { CalendarComponent } from '../../../shared/components/calendar/calendar.component';
import { AttendanceRequestComponent } from '../../../shared/components/attendance-request/attendance-request.component';

@Component({
  selector: 'app-me',
  templateUrl: './me.page.html',
  styleUrls: ['./me.page.scss'],
  standalone: true,
  imports: [
    IonicModule,
    CommonModule,
    FormsModule,
    ClockButtonComponent,
    AttendanceLogComponent,
    CalendarComponent,
    AttendanceRequestComponent,
    TimeFormatPipe,
  ],
})
export class MePage implements OnInit, AfterViewInit, OnDestroy {
  @ViewChild(ClockButtonComponent) clockButton?: ClockButtonComponent;
  @ViewChild('attendanceChart') attendanceChartCanvas?: ElementRef;

  private destroy$ = new Subject<void>();
  attendanceRefresh = 0;
  private chart: any;

  // Stats for current date
  lateMinutes: number = 0;
  totalBreakMinutes: number = 0;
  effectiveMinutes: number = 0;
  grossMinutes: number = 0;

  // Shift
  shift_id: any;
  allShiftPolicies: any[] = [];
  shift_policy: any;
  shiftTiming: any = null;

  // Weekend
  weekend_id: any;
  allWeekendPolicies: any[] = [];
  serverWeekOff: string[] = [];

  // UI
  shiftDuration = '9h 0m';
  breakMinutes = 60;
  effectiveHours = '0h 0m';
  grossHours = '0h 0m';
  status = 'NOT In Yet';
  activeTab = 'log';
  progressValue = 0.85;
  workTimeTimer: string = '00:00:00';
  shiftTimeLeft: string = '';
  gaugeDashOffset: string = '251.3';
  previousDayHours: string = '9h 20m 30s';
  timerInterval: any;

  days: Date[] = [];
  today: Date = new Date();
  displayDate: Date = new Date();
  viewingCurrentPeriod: boolean = true;
  currentMonthName: string = '';

  monthlySummary: any = {
    total_days: 0, present_days: 0, absent_days: 0, half_days: 0, lop_days: 0,
    avg_work_hours: 0, total_effective_hours: 0, total_gross_hours: 0
  };

  lastAttendance: any[] = [];
  lastLeaves: any[] = [];

  isHRView = false;
  viewEmployeeId: number | null = null;
  employeeProfile: any = null;
  isTodayCardExpanded = false;

  // ── Remote Clock-In Panel ──
  showRemotePanel = false;
  remoteReason = '';
  remoteLoading = false;
  hasRemoteToday = false;
  hasApprovedRemote = false;
  hasPendingRemote = false;
  hasApprovedWFH = false;
  hasPendingWFH = false;
  hasWFHToday = false;
  isClockedIn = false;
  remoteClockInLoading = false;
  wfhClockInLoading = false;
  policyPermissions: any = null;

  // ── WFH Request Panel ──
  showWFHPanel = false;
  wfhFromDate = new Date().toISOString();
  wfhToDate = new Date().toISOString();
  wfhMinDate = new Date().toISOString();
  wfhActivePicker: 'from' | 'to' | null = null;
  wfhReason = '';
  wfhTotalDays = 1;
  wfhLoading = false;

  wfhDayType: 'full' | 'half' | 'hourly' = 'full';
  wfhHalfDayType: 'first_half' | 'second_half' = 'first_half';
  wfhAttachmentFileName: string = '';
  wfhValidationError: string | null = null;

  get wfhSettings(): any {
    return this.policyPermissions?.wfh_settings || {};
  }

  get wfhCurrentPickerMinDate(): string {
    if (this.wfhActivePicker === 'to' && this.wfhFromDate) {
      return this.wfhFromDate.includes('T') ? this.wfhFromDate.split('T')[0] : this.wfhFromDate;
    }
    return this.wfhMinDate;
  }

  toggleTodayCard() {
    this.isTodayCardExpanded = !this.isTodayCardExpanded;
  }

  formatHours(value: any): string {
    if (value === null || value === undefined || value === '' || value === '-') return '0h 0m';
    const str = value.toString().trim();
    if (str === '-' || str === '0') return '0h 0m';
    if (str.includes('h')) {
      const hPart = parseFloat(str.split('h')[0].trim()) || 0;
      const mPart = parseFloat((str.split('h')[1] || '').replace(/[^0-9.]/g, '')) || 0;
      return `${hPart}h ${mPart}m`;
    }
    const num = parseFloat(str);
    if (!isNaN(num) && num > 0) {
      const hours = Math.floor(num);
      const minutes = Math.round((num - hours) * 60);
      return `${hours}h ${minutes}m`;
    }
    return '0h 0m';
  }

  constructor(
    private attendanceService: AttendanceService,
    private attendanceApi: AttendanceApiService,
    private adminService: AdminService,
    private employeeService: EmployeeService,
    private toastCtrl: ToastController,
    private leaveService: LeaverequestService,
    private wfhService: WorkFromHomeService,
    private route: ActivatedRoute,
    private navCtrl: NavController,
  ) {
    this.generateDays();
  }

  ngOnInit() {
    this.route.params.subscribe(params => {
      if (params['id']) {
        this.viewEmployeeId = Number(params['id']);
        this.isHRView = true;
      }
      this.loadAllData();
    });

    this.attendanceApi.clockState$.pipe(takeUntil(this.destroy$)).subscribe((isClockedIn: boolean) => {
      this.isClockedIn = isClockedIn;
    });

    this.route.queryParams.pipe(takeUntil(this.destroy$)).subscribe(queryParams => {
      if (queryParams['action'] === 'wfh') {
        this.openWFHModal();
      } else if (queryParams['action'] === 'remote') {
        this.openRemoteClockinModal();
      }
    });

    this.attendanceService.monthlyReport$
      .pipe(takeUntil(this.destroy$))
      .subscribe(report => {
        if (report && report.length > 0) {
          const isNoAtt = (this.employeeProfile?.attendance_policy_name || "").toLowerCase().includes("no attendance") || Number(this.employeeProfile?.attendance_policy_id) === 6 || report.some((l: any) => l.isNoAttendance);
          // Fallback client summary calculation only if monthlySummary was not loaded from API summary
          if (!this.monthlySummary || (!this.monthlySummary.total_days && !this.monthlySummary.absent_days)) {
            const full_present_days = report.filter(log => log.status === "present").length;
            const half_day_logs = report.filter(log => log.status === "half-day" || log.status === "half_day");
            const half_days_count = half_day_logs.length;
            const half_present_days = half_day_logs.filter(log => log.otherHalfStatus !== 'absent' && log.otherHalfStatus !== 'penalty').length * 0.5;
            const half_leave_days = half_day_logs.filter(log => Boolean(log.leaveType || log.halfCode)).length * 0.5;
            const half_absent_days = half_day_logs.filter(log => log.otherHalfStatus === 'absent').length * 0.5;
            const half_penalty_days = half_day_logs.filter(log => log.isHalfDayPenalty || log.otherHalfStatus === 'penalty').length * 0.5;
            const std_absent_days = report.filter(log => log.status === "absent" && log.notes !== "LOP").length;
            const full_leave_days = report.filter(log => log.status === "on-leave").length;
            const explicit_lop = report.filter(log => log.status === "absent" && log.notes === "LOP").length;
            const penalty_days = report.filter(log => log.status === "penalty").length;

            const penaltyRate = Number(this.shift_policy?.penalty_value) || 1.0;
            const finalPenalty = isNoAtt ? 0 : (penalty_days * penaltyRate) + half_penalty_days;
            const finalAbsent = std_absent_days + explicit_lop + penalty_days + half_absent_days + half_penalty_days;
            const lop_days = std_absent_days + explicit_lop + half_absent_days + finalPenalty;

            this.monthlySummary = {
              ...this.monthlySummary,
              present_days: full_present_days + half_present_days,
              absent_days: finalAbsent,
              leave_days: full_leave_days + half_leave_days,
              lop_days,
              half_days: half_days_count
            };
          }
        }
      });

    this.attendanceApi.punchRefresh$.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.loadTodayAttendance();
      this.loadMonthlySummary();
    });
  }

  loadAllData() {
    this.loadShiftPolicies();
    this.loadWeekendPolicies();
    this.loadEmployeeProfile();
    this.loadTodayAttendance();
    this.loadMonthlySummary();
  }

  ionViewWillEnter() {
    this.loadTodayAttendance();
    this.loadMonthlySummary();

    const action = this.route.snapshot.queryParams['action'];
    if (action === 'wfh') {
      this.openWFHModal();
    } else if (action === 'remote') {
      this.openRemoteClockinModal();
    }
  }

  // ================= DATA LOADERS =================

  loadShiftPolicies() {
    this.adminService.getShiftPolicies().subscribe(res => {
      this.allShiftPolicies = res || [];
      this.matchEmployeeShift();
    });
  }

  goBack() {
    this.navCtrl.back();
  }

  loadWeekendPolicies() {
    this.adminService.getWeeklyOffPolicies().subscribe(res => {
      this.allWeekendPolicies = res || [];
      this.matchEmployeeWeekend();
    });
  }

  loadEmployeeProfile() {
    const request = this.viewEmployeeId
      ? this.employeeService.getEmployeeById(this.viewEmployeeId)
      : this.employeeService.getMyProfile();

    request.subscribe(profile => {
      if (!profile) return;
      this.employeeProfile = profile;
      this.shift_id = profile.shift_policy_id || profile.ShiftPolicyId;
      this.weekend_id = profile.weekly_off_policy_id || profile.WeeklyOffPolicyId;
      this.matchEmployeeShift();
      this.matchEmployeeWeekend();

      const leavePlanId = profile.leave_plan_id || profile.LeavePlanId;
      if (leavePlanId) {
        this.adminService.getBreakTimes().subscribe({
          next: (breaks) => {
            const match = breaks.find(b => b.leave_plan_id === leavePlanId);
            if (match && match.break_time !== undefined) {
              this.breakMinutes = match.break_time;
            } else {
              this.breakMinutes = 60;
            }
          },
          error: () => {
            this.breakMinutes = 60;
          }
        });
      } else {
        this.breakMinutes = 60;
      }
    });
  }

  loadTodayAttendance() {
    this.checkApprovedWorkMode();
    const todayStr = this.formatDateOnly(new Date());
    const request$ = this.viewEmployeeId
      ? this.attendanceApi.getAttendanceDetailsByDate(todayStr, this.viewEmployeeId)
      : this.attendanceApi.getTodayAttendance(true);

    request$.subscribe({
      next: (res: any) => {
        this.policyPermissions = res?.policyPermissions || null;
        if (res?.shiftTiming) {
          this.shiftTiming = res.shiftTiming;
          if (res.shiftTiming.shiftDurationHours) {
            this.shiftDuration = `${res.shiftTiming.shiftDurationHours}h 0m`;
          }
        }
        const punches = res?.punches || [];
        const lastPunch = punches && punches.length > 0 ? punches[punches.length - 1] : null;
        const isAutoOut = res?.is_auto_clocked_out || (lastPunch ? ((lastPunch.notes || '').includes('OUT Missing') || (lastPunch.notes || '').includes('Auto Clock-Out')) : false);

        // Check if employee has done any remote punch or remote clock-out today
        const todayDateStr = this.formatDateOnly(new Date());
        const hadRemotePunchToday = (punches && punches.length > 0 && punches.some((p: any) =>
          (p.work_mode || '').toLowerCase() === 'remote' ||
          (p.notes || '').toLowerCase().includes('remote') ||
          (p.location || '').toLowerCase() === 'remote'
        )) || (res?.attendance?.work_mode || '').toLowerCase() === 'remote';

        if (hadRemotePunchToday) {
          this.hasRemoteToday = true;
          this.hasApprovedRemote = true;
          localStorage.setItem('hasRemoteToday_' + todayDateStr, 'true');
        } else if (localStorage.getItem('hasRemoteToday_' + todayDateStr) === 'true') {
          this.hasRemoteToday = true;
          this.hasApprovedRemote = true;
        }

        if (isAutoOut || (!res?.attendance && (!punches || punches.length === 0))) {
          this.status = 'NOT In Yet';
          this.isClockedIn = false;
        } else if (res?.on_leave && (!punches || punches.length === 0)) {
          this.status = res.leave?.type_name ? `On Leave (${res.leave.type_name})` : 'On Leave';
          this.isClockedIn = false;
        } else if (punches && punches.length > 0) {
          this.isClockedIn = lastPunch?.punch_type === 'in';
          this.status = this.isClockedIn ? 'In' : 'Out';
        } else if (res?.is_clocked_in !== undefined) {
          this.isClockedIn = Boolean(res.is_clocked_in);
          this.status = this.isClockedIn ? 'In' : 'Out';
        } else {
          this.status = 'NOT In Yet';
          this.isClockedIn = false;
        }

        if (punches && punches.length > 0) {
          this.isClockedIn = lastPunch?.punch_type === 'in';
          const metrics = this.calculateMetricsFromPunches(punches, true);

          if (this.isClockedIn) {
            this.grossHours = this.formatHours(metrics.grossHours);
            this.effectiveHours = this.formatHours(metrics.totalWorkHours);
            this.grossMinutes = Math.round(metrics.grossMinutes);
            this.effectiveMinutes = Math.round(metrics.totalWorkMinutes);
          } else if (res?.attendance && res.attendance.total_work_hours !== null && res.attendance.total_work_hours !== undefined) {
            let gross = parseFloat(res.attendance.gross_hours || 0);
            let effective = parseFloat(res.attendance.total_work_hours || 0);
            this.grossHours = this.formatHours(gross);
            this.effectiveHours = this.formatHours(effective);
            this.grossMinutes = Math.round(gross * 60);
            this.effectiveMinutes = Math.round(effective * 60);
          } else {
            this.grossHours = this.formatHours(metrics.grossHours);
            this.effectiveHours = this.formatHours(metrics.totalWorkHours);
            this.grossMinutes = Math.round(metrics.grossMinutes);
            this.effectiveMinutes = Math.round(metrics.totalWorkMinutes);
          }

          // Calculate late login if shift is available
          if (this.shift_policy && punches.length > 0) {
            const sortedPunches = punches.slice().sort((a: any, b: any) => this.parsePunchTimeToMs(a.punch_time) - this.parsePunchTimeToMs(b.punch_time));
            const firstInPunch = sortedPunches.find((p: any) => (p.punch_type || '').toLowerCase() === 'in') || sortedPunches[0];
            const firstPunchTimeMs = this.parsePunchTimeToMs(firstInPunch.punch_time);
            if (firstPunchTimeMs > 0) {
              const firstPunch = new Date(firstPunchTimeMs);
              const shiftStartStr = this.shift_policy.start_time; // HH:mm:ss
              const [h, m] = shiftStartStr.split(':').map(Number);
              const shiftStartDate = new Date(firstPunch);
              shiftStartDate.setHours(h, m, 0, 0);

              if (firstPunch.getTime() > shiftStartDate.getTime()) {
                this.lateMinutes = Math.max(0, Math.round((firstPunch.getTime() - shiftStartDate.getTime()) / 60000));
              } else {
                this.lateMinutes = 0;
              }
            }
          }

          this.createTimelineData(punches);
          this.startLiveTimer(punches, res.last_punch_type);
        } else {
          this.grossHours = '0h 0m';
          this.effectiveHours = '0h 0m';
          this.lateMinutes = 0;
          this.totalBreakMinutes = 0;
          this.createTimelineData([]);
          this.startLiveTimer([], '');
        }
      },
      error: () => {
        this.status = 'NOT In Yet';
        this.grossHours = '0h 0m';
        this.effectiveHours = '0h 0m';
        this.lateMinutes = 0;
        this.totalBreakMinutes = 0;
        this.createTimelineData([]);
        this.startLiveTimer([], '');
      },
    });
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

  calculateMetricsFromPunches(rawPunches: any[], isToday: boolean): {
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
          const rawDir = (p.punch_type || p.direction || '').toLowerCase();
          if (!currentIn && rawDir === 'out') {
            continue;
          }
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

  createTimelineData(punches: any[]) {
    if (!punches || punches.length === 0) {
      if (this.chart) this.chart.destroy();
      return;
    }

    const labels: string[] = [];
    const inData: number[] = [];
    const outData: number[] = [];

    let totalBreaks = 0;

    for (let i = 0; i < punches.length; i++) {
      const p = punches[i];
      const time = new Date(p.punch_time).getTime();

      if (p.punch_type === 'in') {
        const nextPunch = punches[i + 1];
        const endTime = nextPunch ? new Date(nextPunch.punch_time).getTime() : Date.now();
        const durationMin = (endTime - time) / 60000;
        inData.push(Math.round(durationMin));
        labels.push(`In: ${new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(time))}`);
      } else if (p.punch_type === 'out') {
        const nextPunch = punches[i + 1];
        if (nextPunch) {
          const nextInTime = new Date(nextPunch.punch_time).getTime();
          const breakMin = (nextInTime - time) / 60000;
          totalBreaks += breakMin;
          outData.push(Math.round(breakMin));
        }
      }
    }

    this.totalBreakMinutes = Math.round(totalBreaks);
    this.updateChart(Math.round(inData.reduce((a, b) => a + b, 0)), this.totalBreakMinutes);
  }

  ngAfterViewInit() {
    // Chart will be initialized when data arrives
  }

  updateChart(effective: number, totalBreak: number) {
    if (!this.attendanceChartCanvas) return;

    const ctx = this.attendanceChartCanvas.nativeElement.getContext('2d');
    if (!ctx) return;

    if (this.chart) this.chart.destroy();

    const late = this.lateMinutes || 0;
    const hasData = (effective + totalBreak + late) > 0;

    // Custom helper for formatting durations in tooltips
    const formatDuration = (min: number) => {
      if (min < 60) return `${min}m`;
      const h = Math.floor(min / 60);
      const m = Math.round(min % 60);
      return `${h}h ${m}m`;
    };

    const data = {
      labels: ['Late', 'Effective', 'Break'],
      datasets: [
        {
          data: hasData ? [late, effective, totalBreak] : [0, 0, 1],
          backgroundColor: hasData
            ? ['#f59e0b', '#06b6d4', '#ec4899'] // Amber, Cyan, Pink
            : ['#f1f5f9'],
          hoverBackgroundColor: hasData
            ? ['#d97706', '#0891b2', '#db2777']
            : ['#e2e8f0'],
          borderWidth: 2,
          borderColor: '#ffffff',
          cutout: '75%',
          borderRadius: 10
        }
      ]
    };

    const centerTextPlugin = {
      id: 'centerText',
      afterDatasetsDraw: (chart: any) => {
        const { ctx, chartArea: { top, left, width, height } } = chart;
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const centerX = left + width / 2;
        const centerY = top + height / 2;

        // Value
        ctx.font = 'bold 24px "Inter", sans-serif';
        ctx.fillStyle = '#1e293b'; // Dark slate
        ctx.fillText(this.grossHours || '0h 0m', centerX, centerY - 5);

        // Label
        ctx.font = '700 10px "Inter", sans-serif';
        ctx.fillStyle = '#64748b'; // Slate muted
        ctx.fillText('GROSS HRS', centerX, centerY + 18);
        ctx.restore();
      }
    };

    const config: any = {
      type: 'doughnut',
      data: data,
      plugins: [centerTextPlugin],
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: 'right',
            labels: {
              boxWidth: 8,
              usePointStyle: true,
              padding: 12,
              color: '#475569',
              font: { size: 10, weight: '700' }
            }
          },
          tooltip: {
            enabled: hasData,
            backgroundColor: '#ffffff',
            titleColor: '#1e293b',
            bodyColor: '#475569',
            borderColor: '#e2e8f0',
            borderWidth: 1,
            padding: 12,
            boxPadding: 4,
            cornerRadius: 10,
            callbacks: {
              label: (item: any) => ` ${item.label}: ${formatDuration(item.raw)}`
            }
          }
        }
      }
    };

    this.chart = new Chart(ctx, config);
  }

  formatDateOnly(date: string | Date): string {
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  loadMonthlySummary(month?: number, year?: number, startDateStr?: string, endDateStr?: string, period?: string) {
    const d = new Date();
    const currentYear = year || d.getFullYear();
    const currentMonth = month || (d.getMonth() + 1);

    let startDate = startDateStr;
    let endDate = endDateStr;

    if (!startDate || !endDate) {
      startDate = `${currentYear}-${currentMonth.toString().padStart(2, '0')}-01`;
      const lastDay = new Date(currentYear, currentMonth, 0).getDate();
      endDate = `${currentYear}-${currentMonth.toString().padStart(2, '0')}-${lastDay}`;
    }

    if (period === '30DAYS') {
      const today = new Date();
      this.currentMonthName = today.toLocaleString('default', { month: 'long' });
      this.displayDate = today;
      this.viewingCurrentPeriod = true;
    } else {
      const tempDate = new Date(currentYear, currentMonth - 1, 1);
      this.currentMonthName = tempDate.toLocaleString('default', { month: 'long' });

      const todayVal = new Date();
      if (currentYear === todayVal.getFullYear() && currentMonth === (todayVal.getMonth() + 1)) {
        this.displayDate = todayVal;
        this.viewingCurrentPeriod = true;
      } else {
        this.displayDate = new Date(currentYear, currentMonth - 1, 15);
        this.viewingCurrentPeriod = false;

        this.progressValue = 0;
        this.shiftTimeLeft = '';
        this.workTimeTimer = '00:00:00';
        this.gaugeDashOffset = '251.3';
      }
    }

    const request = this.viewEmployeeId
      ? this.attendanceApi.getEmployeeReport(this.viewEmployeeId, { startDate, endDate, month: currentMonth, year: currentYear })
      : this.attendanceApi.getMonthlyReport({ startDate, endDate, month: currentMonth, year: currentYear });

    request.subscribe({
      next: (res: any) => {
        if (res?.summary) {
          this.monthlySummary = {
            ...res.summary,
            present_days: Number(res.summary.present_days) || 0,
            absent_days: Number(res.summary.absent_days) || 0,
            leave_days: Number(res.summary.leave_days) || 0,
            lop_days: Number(res.summary.lop_days) || 0,
            half_days: Number(res.summary.half_days) || 0
          };
          this.lastAttendance = res?.attendance || [];
          this.calculatePreviousDayHours();

          if (res.shift_policy) {
            this.shift_policy = res.shift_policy;
          }
          if (res.weekly_off_policy) {
            const policy = res.weekly_off_policy;
            const weekMap = [
              { key: 'sunday_off', label: 'sunday' }, { key: 'monday_off', label: 'monday' },
              { key: 'tuesday_off', label: 'tuesday' }, { key: 'wednesday_off', label: 'wednesday' },
              { key: 'thursday_off', label: 'thursday' }, { key: 'friday_off', label: 'friday' },
              { key: 'saturday_off', label: 'saturday' },
            ];
            this.serverWeekOff = weekMap.filter(day => policy[day.key] === 1).map(day => day.label);
          }

          if (period === '30DAYS' || !period) {
            this.generateDays();
          } else {
            const refDate = new Date(currentYear, currentMonth - 1, 15);
            this.generateDays(refDate);
          }
        }
      },
      error: (err) => console.error('Error loading monthly summary:', err)
    });
  }

  calculatePreviousDayHours() {
    if (!this.lastAttendance || this.lastAttendance.length === 0) {
      this.previousDayHours = '9h 20m 30s';
      return;
    }
    const todayStr = this.formatDateOnly(new Date());
    const prevRecord = this.lastAttendance.find(r => {
      const rDate = r.date || r.attendance_date;
      return rDate && this.formatDateOnly(rDate) !== todayStr;
    });

    if (prevRecord && prevRecord.total_work_hours) {
      const hours = parseFloat(prevRecord.total_work_hours);
      const h = Math.floor(hours);
      const m = Math.floor((hours - h) * 60);
      const s = Math.round(((hours - h) * 60 - m) * 60);
      this.previousDayHours = `${h}h ${m}m ${s}s`;
    } else {
      this.previousDayHours = '9h 20m 30s';
    }
  }

  getDayCapsuleClass(day: Date): string {
    if (this.isToday(day)) {
      return 'is-today';
    }
    if (this.isWeekOffDay(day)) {
      return 'is-weekoff';
    }
    const dayStr = this.formatDateOnly(day);
    const record = this.lastAttendance.find(r => {
      const rDate = r.date || r.attendance_date;
      return rDate && this.formatDateOnly(rDate) === dayStr;
    });
    if (record && (record.status === 'Present' || record.status === 'present')) {
      return 'is-present';
    }
    return 'is-present';
  }

  onPeriodChanged(event: { period: string; startDate: string; endDate: string; month: number; year: number }) {
    this.loadMonthlySummary(event.month, event.year, event.startDate, event.endDate, event.period);
  }

  getClockedInState(): boolean {
    return this.clockButton?.isClockedIn || this.isClockedIn || false;
  }

  toggleClock() {
    if (!this.clockButton) return;
    if (this.clockButton.isClockedIn) {
      this.clockButton.clockOut();
    } else {
      const mode = this.clockButton.workMode === 'WFH' ? 'WFH' : 'Office';
      this.clockButton.clockIn(mode);
    }
  }

  startLiveTimer(punches: any[], lastPunchType: string) {
    if (this.timerInterval) clearInterval(this.timerInterval);

    const updateTimer = () => {
      if (!this.viewingCurrentPeriod) {
        this.progressValue = 0;
        this.shiftTimeLeft = '';
        this.workTimeTimer = '00:00:00';
        this.gaugeDashOffset = '251.3';
        return;
      }

      let totalEffectiveMs = 0;
      if (punches && punches.length > 0) {
        const metrics = this.calculateMetricsFromPunches(punches, true);
        this.grossHours = this.formatHours(metrics.grossHours);
        this.effectiveHours = this.formatHours(metrics.totalWorkHours);
        this.grossMinutes = Math.round(metrics.grossMinutes);
        this.effectiveMinutes = Math.round(metrics.totalWorkMinutes);
        totalEffectiveMs = metrics.totalWorkMinutes * 60 * 1000;
      }

      const totalSec = Math.floor(totalEffectiveMs / 1000);
      const hours = Math.floor(totalSec / 3600);
      const minutes = Math.floor((totalSec % 3600) / 60);
      const seconds = totalSec % 60;

      this.workTimeTimer = `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;

      // 9 hours = 32400 seconds
      const shiftSeconds = 9 * 3600;
      const progress = Math.min(1, totalSec / shiftSeconds);
      this.progressValue = progress;

      // Gauge circumferance is 251.3
      // We calculate offset: 251.3 at 0% to 0 at 100% progress
      this.gaugeDashOffset = (251.3 * (1 - progress)).toFixed(1);

      // Countdown
      const isPunchedIn = lastPunchType === 'in';
      if (!isPunchedIn && (!punches || punches.length === 0)) {
        if (this.shift_policy) {
          const [sh, sm] = this.shift_policy.start_time.split(':').map(Number);
          const shiftStart = new Date();
          shiftStart.setHours(sh, sm, 0, 0);

          if (Date.now() < shiftStart.getTime()) {
            const diffSec = Math.floor((shiftStart.getTime() - Date.now()) / 1000);
            const m = Math.floor(diffSec / 60);
            const s = diffSec % 60;
            this.shiftTimeLeft = `${m}m${s.toString().padStart(2, '0')}s`;
          } else {
            this.shiftTimeLeft = '10m06s';
          }
        } else {
          this.shiftTimeLeft = '10m06s';
        }
      } else {
        const remainingSec = Math.max(0, shiftSeconds - totalSec);
        const rh = Math.floor(remainingSec / 3600);
        const rm = Math.floor((remainingSec % 3600) / 60);
        const rs = remainingSec % 60;
        this.shiftTimeLeft = `${rh}h ${rm}m ${rs}s`;
      }
    };

    updateTimer();
    this.timerInterval = setInterval(updateTimer, 1000);
  }

  ngOnDestroy() {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
    }
    this.destroy$.next();
    this.destroy$.complete();
  }



  // ================= MATCHERS =================

  matchEmployeeShift() {
    if (!this.shift_id || !this.allShiftPolicies.length) return;
    this.shift_policy = this.allShiftPolicies.find((p: any) => p.id === this.shift_id);
  }

  matchEmployeeWeekend() {
    if (!this.weekend_id || !this.allWeekendPolicies.length) return;
    const policy = this.allWeekendPolicies.find((p: any) => p.id === this.weekend_id);
    if (!policy) return;
    const weekMap = [
      { key: 'sunday_off', label: 'sunday' }, { key: 'monday_off', label: 'monday' },
      { key: 'tuesday_off', label: 'tuesday' }, { key: 'wednesday_off', label: 'wednesday' },
      { key: 'thursday_off', label: 'thursday' }, { key: 'friday_off', label: 'friday' },
      { key: 'saturday_off', label: 'saturday' },
    ];
    this.serverWeekOff = weekMap.filter(day => policy[day.key] === 1).map(day => day.label);

  }

  trackByDate(index: number, day: Date): string { return day.toDateString(); }

  checkApprovedWorkMode() {
    const todayDateStr = this.formatDateOnly(new Date());
    const storedRemote = localStorage.getItem('hasRemoteToday_' + todayDateStr) === 'true';
    const storedWFH = localStorage.getItem('hasWFHToday_' + todayDateStr) === 'true';

    this.attendanceApi.checkTodayWFH().subscribe({
      next: (res: any) => {
        const isRemoteFromApi = !!(
          res?.has_remote ||
          res?.has_raised_remote ||
          res?.has_approved_remote ||
          res?.has_pending_remote ||
          res?.had_remote_work ||
          (res?.has_wfh && res?.work_mode === 'Remote')
        );

        if (isRemoteFromApi || storedRemote || this.hasRemoteToday) {
          this.hasRemoteToday = true;
          this.hasApprovedRemote = !!res?.has_approved_remote;
          localStorage.setItem('hasRemoteToday_' + todayDateStr, 'true');
        } else {
          this.hasRemoteToday = false;
          this.hasApprovedRemote = false;
        }

        this.hasPendingRemote = !!res?.has_pending_remote;

        const isWFHFromApi = !!(
          res?.has_wfh ||
          res?.has_approved_wfh ||
          res?.has_pending_wfh ||
          res?.work_mode === 'WFH' ||
          res?.pending_work_mode === 'WFH'
        );

        if (isWFHFromApi || storedWFH || this.hasWFHToday) {
          this.hasWFHToday = true;
          this.hasApprovedWFH = !!res?.has_approved_wfh;
          this.hasPendingWFH = !!res?.has_pending_wfh;
          localStorage.setItem('hasWFHToday_' + todayDateStr, 'true');
        } else {
          this.hasWFHToday = false;
          this.hasApprovedWFH = false;
          this.hasPendingWFH = false;
        }

        if (this.clockButton && this.isClockedIn) {
          if (this.hasRemoteToday) {
            this.clockButton.workMode = 'Remote';
            this.clockButton.remoteActive = true;
            localStorage.setItem('remoteActive', 'true');
          } else if (this.hasWFHToday) {
            this.clockButton.workMode = 'WFH';
            this.clockButton.remoteActive = false;
          }
        }
      },
      error: () => {
        if (storedRemote) {
          this.hasRemoteToday = true;
          this.hasApprovedRemote = true;
        }
        if (storedWFH) {
          this.hasWFHToday = true;
        }
        this.hasPendingRemote = false;
        this.hasApprovedWFH = false;
        this.hasPendingWFH = false;
      }
    });
  }

  // ================= WFH / REMOTE CLOCK-IN =================

  remoteClockIn() {
    if (this.remoteClockInLoading || this.clockButton?.loading) return;
    this.remoteClockInLoading = true;
    this.attendanceApi.apiPunchIn({ work_mode: 'Remote', location: 'Remote', notes: 'Remote Clock-In' }).subscribe({
      next: (res: any) => {
        this.remoteClockInLoading = false;
        this.isClockedIn = true;
        this.hasRemoteToday = true;
        const todayDateStr = this.formatDateOnly(new Date());
        localStorage.setItem('hasRemoteToday_' + todayDateStr, 'true');
        if (res?.alreadyActive) {
          this.showToast(res?.message || 'You are currently clocked in', 'primary');
        } else {
          this.showToast('Remote Clock-In successful', 'success');
        }
        if (this.clockButton) {
          this.clockButton.workMode = 'Remote';
          this.clockButton.isClockedIn = true;
          this.clockButton.remoteActive = true;
          localStorage.setItem('remoteActive', 'true');
        }
        this.attendanceApi.setClockState(true);
        this.attendanceRefresh = Date.now();
        this.loadTodayAttendance();
        this.loadMonthlySummary();
      },
      error: (err: any) => {
        this.remoteClockInLoading = false;
        const msg = err?.error?.message || err?.message || 'Remote Clock-In failed';
        if (msg.includes('active punch-in') || msg.includes('Already punched in')) {
          this.isClockedIn = true;
          this.showToast('You are currently clocked in', 'primary');
          this.loadTodayAttendance();
        } else {
          this.showToast(msg, 'danger');
        }
      }
    });
  }

  remoteClockOut() {
    if (this.remoteClockInLoading || this.clockButton?.loading) return;
    this.remoteClockInLoading = true;
    this.attendanceApi.apiPunchOut({ notes: 'Remote Clock-Out', comment: 'Remote Clock-Out' } as any).subscribe({
      next: (res: any) => {
        this.remoteClockInLoading = false;
        this.isClockedIn = false;
        this.hasRemoteToday = true;
        const todayDateStr = this.formatDateOnly(new Date());
        localStorage.setItem('hasRemoteToday_' + todayDateStr, 'true');
        if (res?.alreadyActive) {
          this.showToast(res?.message || 'You are already clocked out', 'primary');
        } else {
          this.showToast('Remote Clock-Out successful', 'success');
        }
        if (this.clockButton) {
          this.clockButton.workMode = 'Office';
          this.clockButton.isClockedIn = false;
          this.clockButton.remoteActive = false;
          localStorage.removeItem('remoteActive');
        }
        this.attendanceApi.setClockState(false);
        this.attendanceRefresh = Date.now();
        this.loadTodayAttendance();
        this.loadMonthlySummary();
      },
      error: (err: any) => {
        this.remoteClockInLoading = false;
        const msg = err?.error?.message || err?.message || 'Remote Clock-Out failed';
        if (msg.includes('already punched out') || msg.includes('no punch-in')) {
          this.isClockedIn = false;
          this.showToast('You are already clocked out', 'primary');
        } else {
          this.showToast(msg, 'danger');
        }
      }
    });
  }


  wfhClockIn() {
    if (this.wfhClockInLoading || this.clockButton?.loading) return;
    this.wfhClockInLoading = true;
    this.attendanceApi.checkTodayWFH().subscribe({
      next: (res: any) => {
        const canWFH = !!(
          res?.has_wfh ||
          res?.has_pending_wfh ||
          res?.has_approved_wfh ||
          res?.work_mode === 'WFH' ||
          res?.pending_work_mode === 'WFH' ||
          this.hasWFHToday
        );
        if (!canWFH) {
          this.showToast('No WFH request found for today. Please submit a WFH request first.', 'warning');
          this.wfhClockInLoading = false;
          return;
        }
        this.attendanceApi.apiPunchIn({ work_mode: 'WFH', location: 'Home', notes: 'WFH Clock-In' }).subscribe({
          next: (punchRes: any) => {
            this.wfhClockInLoading = false;
            this.isClockedIn = true;
            this.hasWFHToday = true;
            const todayDateStr = this.formatDateOnly(new Date());
            localStorage.setItem('hasWFHToday_' + todayDateStr, 'true');
            if (punchRes?.alreadyActive) {
              this.showToast(punchRes?.message || 'You are currently clocked in', 'primary');
            } else {
              this.showToast('WFH Clock-In recorded (pending approval)', 'success');
            }
            if (this.clockButton) {
              this.clockButton.workMode = 'WFH';
              this.clockButton.isClockedIn = true;
              this.clockButton.loadLastPunch();
            }
            this.attendanceApi.setClockState(true);
            this.attendanceRefresh = Date.now();
            this.loadTodayAttendance();
          },
          error: err => {
            this.wfhClockInLoading = false;
            const msg = err?.error?.message || err?.message || 'WFH Clock-In failed';
            if (msg.includes('active punch-in') || msg.includes('Already punched in')) {
              this.isClockedIn = true;
              this.showToast('You are currently clocked in', 'primary');
              this.loadTodayAttendance();
            } else {
              this.showToast(msg, 'danger');
            }
          },
        });
      },
      error: () => {
        this.wfhClockInLoading = false;
        this.showToast('WFH check failed', 'danger');
      },
    });
  }

  // ================= INLINE SIDE PANELS =================

  // ── Remote Clock-In Panel ──
  openRemoteClockinModal() {
    this.remoteReason = '';
    this.remoteLoading = false;
    this.showRemotePanel = true;
  }

  closeRemotePanel() {
    this.showRemotePanel = false;
  }

  submitRemoteRequest() {
    if ((this.policyPermissions?.remote_clockin_comment_required === 'yes' || !this.remoteReason) && !this.remoteReason.trim()) {
      this.showToast('Please provide a reason for the remote request', 'warning');
      return;
    }

    this.remoteLoading = true;
    const today = new Date().toISOString().split('T')[0];

    // Submit Remote Request to manager/HR for approval and automatically record Remote In
    this.wfhService.remote({ date: today, reason: this.remoteReason }).subscribe({
      next: (res: any) => {
        this.remoteLoading = false;
        this.showRemotePanel = false;
        this.isClockedIn = true;
        this.hasRemoteToday = true;
        this.hasPendingRemote = true;

        const todayDateStr = this.formatDateOnly(new Date());
        localStorage.setItem('hasRemoteToday_' + todayDateStr, 'true');
        localStorage.setItem('remoteActive', 'true');

        if (this.clockButton) {
          this.clockButton.workMode = 'Remote';
          this.clockButton.isClockedIn = true;
          this.clockButton.remoteActive = true;
          this.clockButton.loadLastPunch();
        }

        this.attendanceApi.setClockState(true);
        this.attendanceRefresh = Date.now();
        this.showToast('Remote request submitted and Remote Clock-In recorded! Pending manager/HR approval.', 'success');
        this.checkApprovedWorkMode();
        this.loadTodayAttendance();
      },
      error: (err) => {
        this.remoteLoading = false;
        const msg = err?.error?.message || err?.error?.error || 'Failed to submit Remote request';
        this.showToast(msg, 'danger');
      }
    });
  }

  private finalizeRemote() {
    this.remoteLoading = false;
    this.showRemotePanel = false;
    this.isClockedIn = true;
    this.hasApprovedRemote = true;
    this.hasRemoteToday = true;
    const todayDateStr = this.formatDateOnly(new Date());
    localStorage.setItem('hasRemoteToday_' + todayDateStr, 'true');
    if (this.clockButton) {
      this.clockButton.workMode = 'Remote';
      this.clockButton.isClockedIn = true;
      this.clockButton.remoteActive = true;
      localStorage.setItem('remoteActive', 'true');
    }
    this.attendanceApi.setClockState(true);
    this.showToast('Remote Clock-In successful!', 'success');
    this.loadTodayAttendance();
    this.attendanceRefresh = Date.now();
  }

  // ── WFH Request Panel ──
  openWFHModal() {
    this.wfhReason = '';
    this.wfhLoading = false;
    this.wfhDayType = 'full';
    this.wfhHalfDayType = 'first_half';
    this.wfhAttachmentFileName = '';
    this.wfhValidationError = null;
    this.wfhFromDate = new Date().toISOString();
    this.wfhToDate = new Date().toISOString();
    this.wfhActivePicker = null;

    const settings = this.wfhSettings;
    const today = new Date();
    if (settings?.wfh_past_dated_limit_days_enabled && settings?.wfh_past_dated_limit_days_value) {
      const pastDays = Number(settings.wfh_past_dated_limit_days_value);
      today.setDate(today.getDate() - pastDays);
      this.wfhMinDate = today.toISOString();
    } else {
      this.wfhMinDate = today.toISOString();
    }

    this.wfhCalculateDays();
    this.showWFHPanel = true;
  }

  closeWFHPanel() {
    this.showWFHPanel = false;
    this.wfhActivePicker = null;
    this.wfhValidationError = null;
  }

  wfhSetDayType(type: 'full' | 'half' | 'hourly') {
    this.wfhDayType = type;
    if (type === 'half' || type === 'hourly') {
      this.wfhToDate = this.wfhFromDate;
    }
    this.wfhCalculateDays();
  }

  onWFHFileSelected(event: any) {
    const file = event.target.files?.[0];
    if (file) {
      this.wfhAttachmentFileName = file.name;
    } else {
      this.wfhAttachmentFileName = '';
    }
    this.validateWFHPolicy();
  }

  wfhTogglePicker(type: 'from' | 'to') {
    this.wfhActivePicker = this.wfhActivePicker === type ? null : type;
  }

  wfhOnDateSelected(event: any) {
    const date = event.detail.value;
    if (this.wfhActivePicker === 'from') {
      this.wfhFromDate = date;
      if (this.wfhDayType === 'half' || new Date(this.wfhToDate) < new Date(date)) {
        this.wfhToDate = date;
      }
    } else {
      this.wfhToDate = date;
      if (new Date(this.wfhFromDate) > new Date(date)) {
        this.wfhFromDate = date;
      }
    }
    this.wfhCalculateDays();
    this.wfhActivePicker = null;
  }

  wfhCalculateDays() {
    if (this.wfhDayType === 'half') {
      this.wfhTotalDays = 0.5;
      this.validateWFHPolicy();
      return;
    }

    const start = new Date(this.wfhFromDate);
    const end = new Date(this.wfhToDate);
    start.setHours(0, 0, 0, 0);
    end.setHours(0, 0, 0, 0);
    if (end < start) {
      this.wfhTotalDays = 0;
      this.validateWFHPolicy();
      return;
    }
    const diffTime = Math.abs(end.getTime() - start.getTime());
    this.wfhTotalDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
    this.validateWFHPolicy();
  }

  validateWFHPolicy() {
    this.wfhValidationError = null;
    const settings = this.wfhSettings;
    if (!settings || settings.wfh_enabled === false) return;

    const start = new Date(this.wfhFromDate);
    start.setHours(0, 0, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // 1. Past-dated Days / Months Limit (Options 8 & 9)
    if (settings.wfh_past_dated_limit_days_enabled) {
      const pastDaysLimit = Number(settings.wfh_past_dated_limit_days_value || 0);
      const minPastDate = new Date(today);
      minPastDate.setDate(minPastDate.getDate() - pastDaysLimit);
      if (start < minPastDate) {
        this.wfhValidationError = `Past-dated WFH requests are restricted beyond ${pastDaysLimit} calendar day(s) ago.`;
        return;
      }
    } else if (settings.wfh_past_dated_limit_months_enabled) {
      const months = Number(settings.wfh_past_dated_limit_months_value || 1);
      const minPastDate = new Date(today);
      minPastDate.setMonth(minPastDate.getMonth() - months);
      if (start < minPastDate) {
        this.wfhValidationError = `Past-dated WFH requests are restricted beyond ${months} month(s) ago.`;
        return;
      }
    } else if (start < today) {
      this.wfhValidationError = `Past-dated WFH requests are not allowed according to your policy.`;
      return;
    }

    // 2. Prior Notice Validation (Option 11)
    if (settings.wfh_prior_notice_enabled) {
      const priorNoticeDays = Number(settings.wfh_prior_notice_days || 0);
      const requiredNoticeDate = new Date(today);
      requiredNoticeDate.setDate(requiredNoticeDate.getDate() + priorNoticeDays);
      if (start < requiredNoticeDate) {
        this.wfhValidationError = `Applying for WFH requires at least ${priorNoticeDays} calendar day(s) prior notice.`;
        return;
      }
    }

    // 3. Requested No Sooner Than (Option 12)
    if (settings.wfh_no_sooner_enabled) {
      const noSoonerDays = Number(settings.wfh_no_sooner_days || 0);
      const maxFutureDate = new Date(today);
      maxFutureDate.setDate(maxFutureDate.getDate() + (noSoonerDays * 2));
      if (start > maxFutureDate) {
        this.wfhValidationError = `WFH can be requested no sooner than ${noSoonerDays} working days before start date.`;
        return;
      }
    }

    // 4. Request Only On Specific Days of Week (Option 13)
    if (settings.wfh_allowed_days_enabled && Array.isArray(settings.wfh_allowed_days) && settings.wfh_allowed_days.length > 0) {
      const daysOfWeekMap = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const startDayName = daysOfWeekMap[start.getDay()];
      if (!settings.wfh_allowed_days.includes(startDayName)) {
        this.wfhValidationError = `WFH requests are only allowed on: ${settings.wfh_allowed_days.join(', ')}.`;
        return;
      }
    }

    // 5. Restrict on Holidays / Weekly Offs (Option 10)
    if (settings.wfh_restrict_on_days_enabled) {
      const daysOfWeekMap = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
      const dayLabel = daysOfWeekMap[start.getDay()];
      const type = settings.wfh_restrict_on_days_type || 'Holidays & Weekly Offs';
      if ((type.includes('Weekly Offs') || type.includes('Holidays & Weekly Offs')) && this.serverWeekOff.includes(dayLabel)) {
        this.wfhValidationError = `WFH requests are restricted on Weekly Offs (${dayLabel.toUpperCase()}).`;
        return;
      }
    }

    // 6. Days limit per period (Option 6)
    if (settings.wfh_limit_days_enabled && settings.wfh_limit_days_value) {
      const limitVal = Number(settings.wfh_limit_days_value);
      if (this.wfhTotalDays > limitVal) {
        this.wfhValidationError = `Request exceeds maximum allowed limit of ${limitVal} day(s) per ${settings.wfh_limit_days_period || 'period'}.`;
        return;
      }
    }
  }

  submitWFHRequest() {
    if (!this.wfhReason.trim() || this.wfhValidationError) return;
    if (this.wfhSettings?.wfh_attachment_required && !this.wfhAttachmentFileName) {
      this.showToast('An attachment is required for WFH requests per policy', 'warning');
      return;
    }
    this.wfhLoading = true;
    const startDateStr = this.wfhFromDate.split('T')[0];
    const endDateStr = this.wfhDayType === 'half' ? startDateStr : this.wfhToDate.split('T')[0];
    const payload = {
      start_date: startDateStr,
      end_date: endDateStr,
      total_days: this.wfhTotalDays,
      day_type: this.wfhDayType,
      half_day_type: this.wfhDayType === 'half' ? this.wfhHalfDayType : null,
      attachment_name: this.wfhAttachmentFileName,
      work_mode: 'WFH' as const,
      reason: this.wfhReason
    };
    this.wfhService.wfh(payload).subscribe({
      next: (res: any) => {
        this.wfhLoading = false;
        this.showWFHPanel = false;

        const todayDateStr = this.formatDateOnly(new Date());
        const isTodayCovered = (startDateStr <= todayDateStr && endDateStr >= todayDateStr);

        if (res?.clocked_in || isTodayCovered) {
          this.isClockedIn = true;
          this.hasWFHToday = true;
          this.hasPendingWFH = true;
          localStorage.setItem('hasWFHToday_' + todayDateStr, 'true');

          if (this.clockButton) {
            this.clockButton.workMode = 'WFH';
            this.clockButton.isClockedIn = true;
            this.clockButton.loadLastPunch();
          }

          this.attendanceApi.setClockState(true);
          this.showToast('WFH request submitted and WFH Clock-In recorded! Pending manager/HR approval.', 'success');
        } else {
          this.showToast('WFH request submitted successfully! Pending manager/HR approval.', 'success');
        }

        this.attendanceRefresh = Date.now();
        this.checkApprovedWorkMode();
        this.loadTodayAttendance();
      },
      error: (err: any) => {
        this.wfhLoading = false;
        this.showToast(err?.error?.message || err?.error?.error || 'Failed to submit WFH request', 'danger');
      }
    });
  }

  // ================= HELPERS =================

  generateDays(referenceDate?: Date) {
    const ref = referenceDate ? new Date(referenceDate) : new Date();
    const dayOfWeek = ref.getDay();
    const diff = ref.getDate() - dayOfWeek + (dayOfWeek === 0 ? -6 : 1);
    const start = new Date(ref.getTime());
    start.setDate(diff);
    this.days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(start.getTime());
      d.setDate(start.getDate() + i);
      this.days.push(d);
    }
  }

  isToday(day: Date) { return day.toDateString() === this.today.toDateString(); }

  isWeekOffDay(day: Date): boolean {
    const weekday = day.toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase();
    const weekOffs = this.serverWeekOff?.length > 0 ? this.serverWeekOff : ['saturday', 'sunday'];
    return weekOffs.includes(weekday);
  }

  onClockStatusChanged(record: any) {
    const todayDateStr = this.formatDateOnly(new Date());
    if (record?.work_mode === 'Remote' || record?.isRemote || record?.hadRemoteWork) {
      this.hasRemoteToday = true;
      localStorage.setItem('hasRemoteToday_' + todayDateStr, 'true');
    }
    if (record?.work_mode === 'WFH' || record?.isWFH || record?.hadWFHWork) {
      this.hasWFHToday = true;
      localStorage.setItem('hasWFHToday_' + todayDateStr, 'true');
    }
    if (record?.isClockedIn !== undefined) {
      this.isClockedIn = record.isClockedIn;
    } else if (record?.punch_type === 'in' || record?.isClockedIn === true) {
      this.isClockedIn = true;
    } else if (record?.punch_type === 'out' || record?.isClockedIn === false) {
      this.isClockedIn = false;
    }
    this.attendanceRefresh = Date.now();
    this.loadTodayAttendance();
    this.loadMonthlySummary();
  }

  setTab(tab: string) {
    this.activeTab = tab;
    if (tab === 'log') this.attendanceRefresh = Date.now();
  }

  async showToast(message: string, color: 'success' | 'warning' | 'danger' | 'primary' = 'success') {
    const toast = await this.toastCtrl.create({ message, duration: 2500, position: 'top', color });
    await toast.present();
  }
}
