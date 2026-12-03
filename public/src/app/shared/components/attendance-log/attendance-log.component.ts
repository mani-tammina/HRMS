import { Component, OnInit, OnDestroy, Input, SimpleChanges, OnChanges, Output, EventEmitter } from '@angular/core';
import { Subject, forkJoin, of } from 'rxjs';
import { CommonModule } from '@angular/common';
import { IonicModule } from '@ionic/angular';
import { takeUntil, catchError } from 'rxjs/operators';

import { AttendanceApiService } from '../../../core/services/attendance-api.service';
import { AttendanceService } from '../../../core/services/attendance.service';
import { LeaverequestService, MyLeave } from '../../../core/services/leaverequest.service';
import { EmployeeService } from '../../../core/services/employee.service';
import { AdminService } from '../../../core/services/admin.service';
import { HolidayService, Holiday } from '../../../core/services/holiday.service';
import { AlertController, ToastController } from '@ionic/angular';
import { TimeFormatPipe } from '../../pipes/time-format.pipe';
import { FormsModule } from '@angular/forms';

interface WeeklyOffPolicy {
  id: number;
  sunday_off?: number;
  monday_off?: number;
  tuesday_off?: number;
  wednesday_off?: number;
  thursday_off?: number;
  friday_off?: number;
  saturday_off?: number;
}

@Component({
  selector: 'app-attendance-log',
  standalone: true,
  imports: [IonicModule, CommonModule, FormsModule],
  templateUrl: './attendance-log.component.html',
  styleUrls: ['./attendance-log.component.scss'],
})
export class AttendanceLogComponent implements OnInit, OnDestroy, OnChanges {
  @Input() refreshTrigger: any;
  @Input() employeeId: number | null = null;
  @Input() isHRView: boolean = false;
  @Output() periodChanged = new EventEmitter<{
    period: string;
    startDate: string;
    endDate: string;
    month: number;
    year: number;
  }>();

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['employeeId'] && changes['employeeId'].currentValue !== changes['employeeId'].previousValue) {
      this.reloadInProgress = false;
      this.reloadAttendance();
    } else if (changes['refreshTrigger'] && !changes['refreshTrigger'].firstChange) {
      this.reloadAttendance();
    }
  }

  monthButtons: string[] = [];
  showSlider = false;
  selectedLog: any = null;
  selectedFloorFilter: string = 'ALL';

  currentYear = new Date().getFullYear();
  currentMonth = new Date().getMonth() + 1;
  currentMonthreport: any[] = [];
  startDate = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`;
  endDate = this.formatDateOnly(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0));
  selectedPeriod: string = '30DAYS';

  shiftPolicy: any = null;
  todayPunches: any[] = [];
  todayResponse: any = null;

  private destroy$ = new Subject<void>();
  private reloadInProgress = false;
  leaveDaysMap: Map<string, string> = new Map();
  holidaysMap: Map<string, { id?: number; name: string; type: string }> = new Map();
  employeeProfile: any = null;

  get isNoAttendanceEmployee(): boolean {
    const policyName = (
      this.employeeProfile?.attendance_policy_name ||
      this.employeeProfile?.attendancePolicyName ||
      ''
    ).trim().toLowerCase();
    const policyId = Number(
      this.employeeProfile?.attendance_policy_id ||
      this.employeeProfile?.AttendancePolicyId
    );
    if (policyName === 'no attendance' || policyName.includes('no attendance') || policyId === 6) {
      return true;
    }
    return this.currentMonthreport?.some(log => log?.isNoAttendance) || false;
  }
  weeklyOffPolicy: WeeklyOffPolicy | null = null;
  missingLogConfigs: any[] = [];
  deviceNamesMap: Map<string, string> = new Map();

  constructor(
    private attendanceService: AttendanceService,
    private attendanceApi: AttendanceApiService,
    private leaveService: LeaverequestService,
    private employeeService: EmployeeService,
    private adminService: AdminService,
    private holidayService: HolidayService,
    private alertCtrl: AlertController,
    private toastCtrl: ToastController,
  ) {
    this.initializeMonthButtons();
  }

  private initializeMonthButtons(): void {
    const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    const now = new Date();
    const currentMonthIndex = now.getMonth();
    this.monthButtons = [];
    for (let i = 1; i <= 6; i++) {
      let mIdx = currentMonthIndex - i;
      if (mIdx < 0) mIdx += 12;
      this.monthButtons.push(months[mIdx]);
    }
  }

  private resetState(): void {
    this.currentMonthreport = [];
    this.todayPunches = [];
    this.selectedLog = null;
    this.showSlider = false;
    this.selectedFloorFilter = 'ALL';
    if (!this.startDate || !this.endDate) {
      const now = new Date();
      this.currentMonth = now.getMonth() + 1;
      this.currentYear = now.getFullYear();
      this.startDate = `${this.currentYear}-${String(this.currentMonth).padStart(2, '0')}-01`;
      this.endDate = this.formatDateOnly(new Date(this.currentYear, this.currentMonth, 0));
    }
  }

  ngOnInit(): void { this.reloadAttendance(); }
  ngOnDestroy(): void { this.destroy$.next(); this.destroy$.complete(); }

  private shouldHideNextDay(attendanceMap?: Map<string, any>): boolean {
    // Keep today visible at all times so current punches and logs are always accessible
    return false;
  }

  private getAllDatesBetween(start: string, end: string, attendanceMap?: Map<string, any>): string[] {
    const dates: string[] = [];
    const [sy, sm, sd] = start.split('-').map(Number);
    const startDate = new Date(sy, sm - 1, sd);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const [ey, em, ed] = end.split('-').map(Number);
    const endDate = new Date(ey, em - 1, ed);
    let finalEndDate = endDate > today ? today : endDate;

    // Until the auto clock-out triggers, hide the next day (today) in attendance log
    if (this.shouldHideNextDay(attendanceMap)) {
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      if (finalEndDate >= today) {
        finalEndDate = yesterday;
      }
    }

    for (let d = new Date(startDate); d <= finalEndDate; d.setDate(d.getDate() + 1)) {
      dates.push(this.formatDateOnly(new Date(d)));
    }
    return dates;
  }

  private formatDateOnly(date: string | Date): string {
    if (!date) return '';
    const d = new Date(date);
    if (isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
  }

  private reloadAttendance(): void {
    if (this.reloadInProgress) return;
    this.reloadInProgress = true;
    this.resetState();

    const profile$ = this.employeeId
      ? this.employeeService.getEmployeeById(this.employeeId).pipe(catchError(() => of(null)))
      : this.employeeService.getMyProfile().pipe(catchError(() => of(null)));

    const shiftPolicies$ = this.adminService.getShiftPolicies().pipe(catchError(() => of([])));
    const weekOffPolicies$ = this.adminService.getWeeklyOffPolicies().pipe(catchError(() => of([])));

    const leaves$ = this.employeeId
      ? this.leaveService.getEmployeeLeaves(this.employeeId, this.currentYear).pipe(catchError(() => of([])))
      : this.leaveService.getMyLeaves(this.currentYear).pipe(catchError(() => of([])));

    const todayPunches$ = this.employeeId
      ? this.attendanceApi.getAttendanceDetailsByDate(this.formatDateOnly(new Date()), this.employeeId).pipe(catchError(() => of({ punches: [] })))
      : this.attendanceApi.getTodayAttendance().pipe(catchError(() => of({ punches: [] })));

    const missingLogTimes$ = this.adminService.getMissingLogTimes().pipe(catchError(() => of([])));
    const holidays$ = this.holidayService.getHolidays({ year: this.currentYear }).pipe(catchError(() => of([])));
    const devices$ = this.attendanceApi.getBiometricDevices().pipe(catchError(() => of({ devices: [] })));

    forkJoin({
      profile: profile$,
      shiftPolicies: shiftPolicies$,
      weekOffPolicies: weekOffPolicies$,
      leaves: leaves$,
      today: todayPunches$,
      missingLogs: missingLogTimes$,
      holidays: holidays$
    })
      .pipe(takeUntil(this.destroy$)).subscribe({
        next: (res: any) => {
          this.employeeProfile = res.profile;
          const woId = res.profile?.weekly_off_policy_id || res.profile?.WeeklyOffPolicyId;
          const sId = res.profile?.shift_policy_id || res.profile?.ShiftPolicyId;
          const locId = res.profile?.location_id || res.profile?.LocationId || res.profile?.Location_id;

          const weekOffPolicies = Array.isArray(res.weekOffPolicies) ? res.weekOffPolicies : (res.weekOffPolicies?.data || []);
          this.weeklyOffPolicy = (weekOffPolicies || []).find((p: any) => p.id === woId) || null;

          const shiftPolicies = Array.isArray(res.shiftPolicies) ? res.shiftPolicies : (res.shiftPolicies?.data || []);
          this.shiftPolicy = (shiftPolicies || []).find((p: any) => p.id === sId) || null;

          if (res.devices?.devices && Array.isArray(res.devices.devices)) {
            for (const d of res.devices.devices) {
              if (d.device_id && d.name) {
                this.deviceNamesMap.set(String(d.device_id).trim(), String(d.name).trim());
              }
            }
          }
          this.todayResponse = res.today;
          this.todayPunches = res.today?.punches || [];
          this.missingLogConfigs = res.missingLogs || [];
          const leaves = Array.isArray(res.leaves) ? res.leaves : (res.leaves.data || res.leaves.leaves || []);
          this.processLeavesIntoMap(leaves);
          const holidays = Array.isArray(res.holidays) ? res.holidays : (res.holidays?.data || []);
          this.processHolidaysIntoMap(holidays, locId);
          this.loadMonthlyReport();
          this.reloadInProgress = false;
        },
        error: () => { this.loadMonthlyReport(); this.reloadInProgress = false; }
      });
  }

  private processHolidaysIntoMap(holidays: Holiday[], locationId?: number | null) {
    this.holidaysMap = new Map();
    if (!Array.isArray(holidays)) return;
    const empLocId = locationId ? Number(locationId) : null;
    holidays.forEach(h => {
      if (h.is_active !== undefined && (h.is_active === 0 || h.is_active === false)) return;

      let isApplicable = false;
      const hLocId = h.location_id ? Number(h.location_id) : null;

      let appLocs: number[] = [];
      if (h.applicable_locations) {
        try {
          appLocs = typeof h.applicable_locations === 'string' ? JSON.parse(h.applicable_locations) : h.applicable_locations;
        } catch (e) {
          appLocs = [];
        }
      }

      if (!hLocId && (!appLocs || appLocs.length === 0)) {
        isApplicable = true;
      } else if (empLocId) {
        if (hLocId === empLocId) {
          isApplicable = true;
        } else if (Array.isArray(appLocs) && appLocs.map(Number).includes(empLocId)) {
          isApplicable = true;
        }
      } else {
        if (!hLocId && (!appLocs || appLocs.length === 0)) {
          isApplicable = true;
        }
      }

      if (isApplicable && h.holiday_date) {
        const dStr = this.formatDateOnly(h.holiday_date);
        this.holidaysMap.set(dStr, {
          id: h.id,
          name: h.holiday_name,
          type: h.holiday_type || 'public'
        });
      }
    });
  }

  private leaveDetailsMap: Map<string, {
    leaveType: string;
    isHalfDay: boolean;
    halfDaySession: string;
    typeCode: string;
    halfCode: string;
    status: string;
    isPending: boolean;
  }> = new Map();

  private processLeavesIntoMap(leaves: MyLeave[]) {
    this.leaveDaysMap = new Map();
    this.leaveDetailsMap = new Map();
    if (!Array.isArray(leaves)) return;

    // Filter valid leaves: include both APPROVED and PENDING, exclude REJECTED and CANCELLED
    const validLeaves = leaves.filter(l => {
      const s = (l.status || '').toUpperCase();
      const rawType = (l as any).type_code || (l as any).type_name || l.leave_type || '';
      const upper = String(rawType).toUpperCase();
      if (upper === 'WFH' || upper === 'REMOTE') return false;
      return s === 'APPROVED' || s === 'PENDING';
    });

    // Sort: PENDING first, APPROVED last so that APPROVED takes precedence if both coincide
    validLeaves.sort((a, b) => {
      const sA = (a.status || '').toUpperCase();
      const sB = (b.status || '').toUpperCase();
      if (sA === 'PENDING' && sB === 'APPROVED') return -1;
      if (sA === 'APPROVED' && sB === 'PENDING') return 1;
      return 0;
    });

    validLeaves.forEach(leave => {
      let rawType = (leave as any).type_code || (leave as any).type_name || leave.leave_type || 'Leave';
      let code = String(rawType).trim().toUpperCase();
      if (code.includes('SICK') || code === 'SL') code = 'SL';
      else if (code.includes('CASUAL') || code === 'CL') code = 'CL';
      else if (code.includes('MATERNITY') || code === 'ML') code = 'ML';
      else if (code.includes('MARRIAGE') || code === 'MRL') code = 'MRL';
      else if (code.includes('PRIVILEGE') || code === 'PL') code = 'PL';
      else if (code.includes('EARNED') || code === 'EL') code = 'EL';
      else if (code.includes('UNPAID') || code.includes('LOSS OF PAY') || code === 'LOP' || code === 'UL') code = 'LOP';
      else if (code.includes('BEREAVEMENT') || code === 'BL' || code === 'BA') code = 'BL';
      else if (code.length > 5) {
        code = 'LEAVE';
      }

      if (code === 'BA') code = 'BL';

      const leaveType = (leave as any).type_name || leave.leave_type || code;
      const isHalfDay = !!(leave.is_half_day || (leave as any).is_half_day);
      const halfDaySession = leave.half_day_session || (leave as any).half_day_session || '';
      const leaveStatus = (leave.status || '').toUpperCase();
      const isPending = leaveStatus === 'PENDING';

      const fromRaw = leave.start_date || leave.from_date;
      const toRaw = leave.end_date || leave.to_date || fromRaw;
      if (!fromRaw) return;
      const from = new Date(fromRaw);
      const to = new Date(toRaw || fromRaw);
      let d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
      const end = new Date(to.getFullYear(), to.getMonth(), to.getDate());
      while (d <= end) {
        const dStr = this.formatDateOnly(d);
        let halfCode = code;
        if (isHalfDay) {
          const sess = String(halfDaySession).toLowerCase();
          if (sess.includes('first') || sess.includes('1st')) {
            halfCode = `${code}:P`;
          } else {
            halfCode = `P:${code}`;
          }
        }
        if (halfCode === 'BA:P' || halfCode === 'P:BA' || halfCode === 'BA') {
          halfCode = 'HD';
        }
        this.leaveDaysMap.set(dStr, leaveType);
        this.leaveDetailsMap.set(dStr, {
          leaveType,
          isHalfDay,
          halfDaySession,
          typeCode: code,
          halfCode,
          status: leaveStatus,
          isPending
        });
        d.setDate(d.getDate() + 1);
      }
    });
  }

  private isPastPenaltyThreshold(date: string): boolean {
    const now = new Date();
    const logD = new Date(date);
    const shiftStartStr = this.shiftPolicy?.start_time || '09:00:00';
    const [sh, sm, ss] = shiftStartStr.split(':').map(Number);
    const shiftStart = new Date(logD);
    shiftStart.setHours(sh || 9, sm || 0, ss || 0, 0);

    const userLeavePlanId = this.employeeProfile?.leave_plan_id || this.employeeProfile?.LeavePlanId;
    const config = this.missingLogConfigs.find(c => c.leave_plan_id === userLeavePlanId);
    const thresholdHours = config ? config.threshold_hours : 24;

    const penaltyThreshold = new Date(shiftStart);
    penaltyThreshold.setHours(penaltyThreshold.getHours() + thresholdHours);
    return now > penaltyThreshold;
  }

  getHalfDayNotation(log: any): string {
    if (!log) return 'HD';
    if (log.halfCode) {
      if (log.halfCode === 'BA:P' || log.halfCode === 'P:BA' || log.halfCode === 'BA') return 'HD';
      return log.halfCode;
    }
    const dateStr = this.formatDateOnly(log.attendance_date);
    const leaveDetail = this.leaveDetailsMap.get(dateStr);
    if (leaveDetail && leaveDetail.halfCode) {
      if (leaveDetail.halfCode === 'BA:P' || leaveDetail.halfCode === 'P:BA' || leaveDetail.halfCode === 'BA') return 'HD';
      return leaveDetail.halfCode;
    }
    if (log.notes && (log.notes.includes(':P') || log.notes.includes('P:'))) {
      const trimmed = log.notes.trim();
      if (trimmed === 'BA:P' || trimmed === 'P:BA' || trimmed === 'BA') return 'HD';
      return trimmed;
    }
    const notesStr = String(log.notes || '').trim();
    const notesLower = notesStr.toLowerCase();
    let leaveCode = '';
    if (notesLower.includes('loss of pay') || notesLower.includes('lop') || notesLower.includes('ul') || notesLower.includes('unpaid')) {
      leaveCode = 'LOP';
    } else if (notesLower.includes('sick') || notesLower.includes('sl')) {
      leaveCode = 'SL';
    } else if (notesLower.includes('casual') || notesLower.includes('cl')) {
      leaveCode = 'CL';
    } else if (notesLower.includes('maternity') || notesLower.includes('ml')) {
      leaveCode = 'ML';
    } else if (notesLower.includes('marriage') || notesLower.includes('mrl')) {
      leaveCode = 'MRL';
    } else if (notesLower.includes('earned') || notesLower.includes('el')) {
      leaveCode = 'EL';
    } else if (notesLower.includes('privilege') || notesLower.includes('pl')) {
      leaveCode = 'PL';
    } else if (notesLower.includes('bereavement') || notesLower.includes('bl')) {
      leaveCode = 'BL';
    }

    if (leaveCode) {
      if (notesLower.includes('second') || notesLower.includes('2nd')) {
        return `P:${leaveCode}`;
      }
      return `${leaveCode}:P`;
    }

    return 'HD';
  }

  getLeaveBadgeText(log: any): string {
    if (!log) return 'LEAVE';
    if (log.leaveCode) {
      if (log.leaveCode === 'BA') return 'LEAVE';
      return log.leaveCode;
    }
    const dateStr = this.formatDateOnly(log.attendance_date);
    const leaveDetail = this.leaveDetailsMap.get(dateStr);
    if (leaveDetail && leaveDetail.typeCode) {
      if (leaveDetail.typeCode === 'BA') return 'LEAVE';
      return leaveDetail.typeCode;
    }
    const notesStr = String(log.notes || log.leaveType || '').trim();
    const notesLower = notesStr.toLowerCase();
    if (notesLower.includes('sick') || notesLower.includes('sl')) return 'SL';
    if (notesLower.includes('casual') || notesLower.includes('cl')) return 'CL';
    if (notesLower.includes('maternity') || notesLower.includes('ml')) return 'ML';
    if (notesLower.includes('marriage') || notesLower.includes('mrl')) return 'MRL';
    if (notesLower.includes('privilege') || notesLower.includes('pl')) return 'PL';
    if (notesLower.includes('earned') || notesLower.includes('el')) return 'EL';
    if (notesLower.includes('loss of pay') || notesLower.includes('lop') || notesLower.includes('ul')) return 'LOP';
    if (notesLower.includes('bereavement') || notesLower.includes('bl')) return 'BL';

    return 'LEAVE';
  }

  loadMonthlyReport(): void {
    const request = this.employeeId
      ? this.attendanceApi.getEmployeeReport(this.employeeId, {
        startDate: this.startDate,
        endDate: this.endDate,
        month: this.currentMonth,
        year: this.currentYear,
      })
      : this.attendanceApi.getMonthlyReport({
        startDate: this.startDate,
        endDate: this.endDate,
        month: this.currentMonth,
        year: this.currentYear,
      });

    request.subscribe({
      next: res => {
        if (res?.employee) {
          if (!this.employeeProfile) {
            this.employeeProfile = {};
          }
          if (res.employee.attendance_policy_name) {
            this.employeeProfile.attendance_policy_name = res.employee.attendance_policy_name;
          }
          if (res.employee.attendance_policy_id) {
            this.employeeProfile.attendance_policy_id = res.employee.attendance_policy_id;
          }
        }
        const apiAttendance = res?.attendance || [];
        const attendanceMap = new Map<string, any>();
        apiAttendance.forEach((item: any) => {
          attendanceMap.set(this.formatDateOnly(item.attendance_date), item);
        });
        const allDates = this.getAllDatesBetween(this.startDate, this.endDate, attendanceMap);

        const weekOffDays: number[] = [];
        const effectiveWop = res?.weekly_off_policy || this.weeklyOffPolicy;
        if (effectiveWop) {
          if (Number(effectiveWop.sunday_off) === 1) weekOffDays.push(0);
          if (Number(effectiveWop.monday_off) === 1) weekOffDays.push(1);
          if (Number(effectiveWop.tuesday_off) === 1) weekOffDays.push(2);
          if (Number(effectiveWop.wednesday_off) === 1) weekOffDays.push(3);
          if (Number(effectiveWop.thursday_off) === 1) weekOffDays.push(4);
          if (Number(effectiveWop.friday_off) === 1) weekOffDays.push(5);
          if (Number(effectiveWop.saturday_off) === 1) weekOffDays.push(6);
        } else {
          weekOffDays.push(0, 6);
        }

        const policyName = (
          res?.employee?.attendance_policy_name ||
          this.employeeProfile?.attendance_policy_name ||
          this.employeeProfile?.attendancePolicyName ||
          ''
        ).trim().toLowerCase();
        const policyId = Number(
          res?.employee?.attendance_policy_id ||
          this.employeeProfile?.attendance_policy_id ||
          this.employeeProfile?.AttendancePolicyId
        );
        const isNoAttendance = policyName === 'no attendance' || policyName.includes('no attendance') || policyId === 6;

        this.currentMonthreport = allDates.map(date => {
          const existing = attendanceMap.get(date);
          const day = new Date(date).getDay();
          const leaveType = this.leaveDaysMap.get(date);
          const leaveDetail = this.leaveDetailsMap.get(date);
          const isWeekOff = weekOffDays.includes(day);
          const holiday = this.holidaysMap.get(date);

          const hasRealLogs = existing && (
            (existing.punches && existing.punches.length > 0) ||
            existing.first_check_in ||
            (existing.total_work_hours && parseFloat(existing.total_work_hours) > 0) ||
            (existing.gross_hours && parseFloat(existing.gross_hours) > 0)
          );

          if (leaveDetail && leaveDetail.isHalfDay) {
            const isToday = this.islogToday(date);
            let halfCode = leaveDetail.halfCode;
            let isHalfDayPenalty = false;
            let otherHalfStatus: 'present' | 'absent' | 'penalty' = hasRealLogs ? 'present' : 'absent';

            if (!hasRealLogs && !isToday && !isNoAttendance && !isWeekOff && !holiday) {
              const isPenalty = (existing?.other_half_status === 'penalty') || (existing?.status === 'penalty') || this.isPastPenaltyThreshold(date);
              const sess = String(leaveDetail.halfDaySession || '').toLowerCase();
              const marker = isPenalty ? 'PEN' : 'A';
              halfCode = (sess.includes('first') || sess.includes('1st'))
                ? `${leaveDetail.typeCode}:${marker}`
                : `${marker}:${leaveDetail.typeCode}`;
              isHalfDayPenalty = isPenalty;
              otherHalfStatus = isPenalty ? 'penalty' : 'absent';
            }

            return {
              ...(existing || {}),
              attendance_date: date,
              status: 'half-day',
              leaveType: leaveDetail.leaveType,
              halfCode,
              leaveStatus: leaveDetail.status,
              isLeavePending: leaveDetail.isPending,
              isHalfDayPenalty,
              otherHalfStatus,
              noLogs: !hasRealLogs
            };
          }

          if (leaveType) {
            return {
              ...(existing || {}),
              attendance_date: date,
              status: 'on-leave',
              leaveType,
              leaveStatus: leaveDetail?.status,
              isLeavePending: leaveDetail?.isPending,
              noLogs: !hasRealLogs
            };
          }

          if (holiday) {
            const isToday = this.islogToday(date);
            let updatedExisting = existing ? { ...existing } : null;
            if (isToday && this.todayPunches && this.todayPunches.length > 0) {
              const inPunches = this.todayPunches.filter(p => (p.punch_type || '').toLowerCase() === 'in');
              if (inPunches.length > 0) {
                if (!updatedExisting) {
                  updatedExisting = { attendance_date: date, total_work_hours: '0.00', gross_hours: '0.00' };
                }
                const sortedInPunches = inPunches.slice().sort((a, b) => this.parsePunchTimeToMs(a.punch_time) - this.parsePunchTimeToMs(b.punch_time));
                updatedExisting.first_check_in = sortedInPunches[0].punch_time;
              }
            }

            const hasPunches = updatedExisting && (
              (updatedExisting.punches && updatedExisting.punches.length > 0) ||
              updatedExisting.first_check_in ||
              (updatedExisting.total_work_hours && parseFloat(updatedExisting.total_work_hours) > 0) ||
              (updatedExisting.gross_hours && parseFloat(updatedExisting.gross_hours) > 0) ||
              (updatedExisting.status && updatedExisting.status !== 'absent' && updatedExisting.status !== 'penalty' && updatedExisting.status !== 'on-leave' && updatedExisting.status !== 'holiday')
            );

            if (hasPunches) {
              return {
                ...updatedExisting,
                attendance_date: date,
                status: 'holiday',
                isHoliday: true,
                holidayName: holiday.name,
                leaveType: holiday.name,
                noLogs: false
              };
            }
            return {
              ...(existing || {}),
              attendance_date: date,
              status: 'holiday',
              isHoliday: true,
              holidayName: holiday.name,
              leaveType: holiday.name,
              total_work_hours: null,
              gross_hours: null,
              noLogs: true
            };
          }

          if (isWeekOff) {
            const hasShiftPunches = existing && parseFloat(existing.effective_hours || existing.total_work_hours || '0') >= 4.0;
            return { ...(existing || {}), attendance_date: date, status: 'weekend', leaveType: 'Full day week off', noLogs: !hasShiftPunches };
          }
          if (existing) {
            let updatedExisting = { ...existing, noLogs: false };
            if (isNoAttendance) {
              updatedExisting.isNoAttendance = true;
              if (updatedExisting.status === "penalty" || updatedExisting.status === "absent") {
                updatedExisting.status = "present";
              }
            }
            if (updatedExisting.status === 'half-day' || updatedExisting.status === 'half_day') {
              updatedExisting.status = 'half-day';
            }
            if (existing.status === 'on-leave') {
              updatedExisting.noLogs = true;
              updatedExisting.leaveType = existing.notes || 'Leave';
            }
            const isToday = this.islogToday(date);
            const isOngoing = isToday || this.isOngoingOvernight(date);
            if (isOngoing && this.todayPunches && this.todayPunches.length > 0) {
              const inPunches = this.todayPunches.filter(p => (p.punch_type || '').toLowerCase() === 'in');
              if (inPunches.length > 0 && !updatedExisting.first_check_in) {
                const sortedInPunches = inPunches.slice().sort((a, b) => this.parsePunchTimeToMs(a.punch_time) - this.parsePunchTimeToMs(b.punch_time));
                updatedExisting.first_check_in = sortedInPunches[0].punch_time;
              }
              const metrics = this.calculateMetricsFromPunches(this.todayPunches, true);
              if (metrics.grossMinutes > 0 || parseFloat(metrics.totalWorkHours) > 0) {
                updatedExisting.total_work_hours = metrics.totalWorkHours;
                updatedExisting.gross_hours = metrics.grossHours;
                updatedExisting.effective_hours = metrics.totalWorkHours;
              }
            }
            return updatedExisting;
          }

          if (isNoAttendance) {
            return {
              attendance_date: date,
              total_work_hours: null,
              gross_hours: null,
              status: 'present',
              records: [],
              noLogs: true,
              isNoAttendance: true
            };
          }

          let defaultStatus = 'absent';
          if (this.isPastPenaltyThreshold(date)) {
            defaultStatus = 'penalty';
          } else {
            // If it's today, handle 'not-in-yet' or present from today punches
            const isToday = this.islogToday(date);
            if (isToday) {
              const targetDate = this.todayResponse?.attendance?.attendance_date
                ? this.formatDateOnly(this.todayResponse.attendance.attendance_date)
                : (this.todayPunches && this.todayPunches.length > 0 ? this.formatDateOnly(this.todayPunches[0].punch_date || this.todayPunches[0].punch_time) : '');
              const isDateMatch = !targetDate || targetDate === date;
              if (isDateMatch && this.todayPunches && this.todayPunches.length > 0) {
                const inPunches = this.todayPunches.filter(p => (p.punch_type || '').toLowerCase() === 'in');
                if (inPunches.length > 0) {
                  const sortedInPunches = inPunches.slice().sort((a, b) => this.parsePunchTimeToMs(a.punch_time) - this.parsePunchTimeToMs(b.punch_time));
                  const firstInPunch = sortedInPunches[0];
                  const metrics = this.calculateMetricsFromPunches(this.todayPunches, true);
                  return {
                    attendance_date: date,
                    first_check_in: firstInPunch ? firstInPunch.punch_time : null,
                    total_work_hours: metrics.totalWorkHours || '0.00',
                    gross_hours: metrics.grossHours || '0.00',
                    effective_hours: metrics.totalWorkHours || '0.00',
                    status: 'present',
                    records: [],
                    noLogs: false
                  };
                }
              }
              defaultStatus = 'not-in-yet';
            }
          }
          return { attendance_date: date, total_work_hours: null, gross_hours: null, status: defaultStatus, records: [], noLogs: true };
        });

        if (this.shouldHideNextDay(attendanceMap)) {
          const todayStr = this.formatDateOnly(new Date());
          this.currentMonthreport = this.currentMonthreport.filter(r => this.formatDateOnly(r.attendance_date) !== todayStr);
        }
        this.currentMonthreport.reverse();
        this.attendanceService.setMonthlyReport(this.currentMonthreport);
      },
      error: () => { this.currentMonthreport = []; }
    });
  }

  filterByPeriod(period: string): void {
    this.selectedPeriod = period;
    const now = new Date();
    const prevYear = this.currentYear;
    if (period === '30DAYS') {
      this.currentMonth = now.getMonth() + 1;
      this.currentYear = now.getFullYear();
      this.startDate = `${this.currentYear}-${String(this.currentMonth).padStart(2, '0')}-01`;
      this.endDate = this.formatDateOnly(new Date(this.currentYear, this.currentMonth, 0));
    } else {
      const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
      const monthIndex = months.indexOf(period);
      if (monthIndex !== -1) {
        let year = now.getFullYear();
        if (monthIndex > now.getMonth()) year -= 1;
        this.startDate = `${year}-${String(monthIndex + 1).padStart(2, '0')}-01`;
        this.endDate = this.formatDateOnly(new Date(year, monthIndex + 1, 0));
        this.currentMonth = monthIndex + 1;
        this.currentYear = year;
      }
    }

    if (this.currentYear !== prevYear) {
      const locId = this.employeeProfile?.location_id || this.employeeProfile?.LocationId || this.employeeProfile?.Location_id;
      this.holidayService.getHolidays({ year: this.currentYear }).pipe(catchError(() => of([]))).subscribe(holidays => {
        const holidayList = Array.isArray(holidays) ? holidays : ((holidays as any)?.data || []);
        this.processHolidaysIntoMap(holidayList, locId);
        this.loadMonthlyReport();
      });
    } else {
      this.loadMonthlyReport();
    }

    this.periodChanged.emit({
      period: this.selectedPeriod,
      startDate: this.startDate,
      endDate: this.endDate,
      month: this.currentMonth,
      year: this.currentYear
    });
  }

  getSelectedPeriodLabel(): string {
    if (this.selectedPeriod === '30DAYS') {
      const months: { [key: number]: string } = {
        1: 'January', 2: 'February', 3: 'March', 4: 'April',
        5: 'May', 6: 'June', 7: 'July', 8: 'August',
        9: 'September', 10: 'October', 11: 'November', 12: 'December'
      };
      return `${months[this.currentMonth] || 'Last 30 Days'} ${this.currentYear}`;
    }
    const months: { [key: string]: string } = {
      JAN: 'January', FEB: 'February', MAR: 'March', APR: 'April',
      MAY: 'May', JUN: 'June', JUL: 'July', AUG: 'August',
      SEP: 'September', OCT: 'October', NOV: 'November', DEC: 'December'
    };
    return `${months[this.selectedPeriod] || this.selectedPeriod} ${this.currentYear}`;
  }

  openLogDetails(log: any): void {
    this.selectedFloorFilter = 'ALL';
    const today = new Date().toDateString();
    const logDate = new Date(log.attendance_date).toDateString();
    if (today === logDate && this.todayPunches.length) {
      this.selectedLog = {
        ...log,
        prepared: false
      };
      this.processSelectedLog(this.todayPunches);
    } else {
      this.selectedLog = { ...log, prepared: false };
      this.loadLogDetails(log);
    }
    this.showSlider = true;
  }

  closeSlider(): void { this.showSlider = false; this.selectedLog = null; this.selectedFloorFilter = 'ALL'; }

  getFormattedShiftTiming(): string {
    const formatTimePart = (timeStr?: string): string => {
      if (!timeStr) return '';
      const parts = timeStr.trim().split(':');
      if (parts.length >= 2) {
        let hour = parseInt(parts[0], 10);
        let min = parts[1].padStart(2, '0');
        return `${isNaN(hour) ? parts[0] : hour}:${min}`;
      }
      return timeStr;
    };
    const start = formatTimePart(this.shiftPolicy?.start_time) || '10:00';
    const end = formatTimePart(this.shiftPolicy?.end_time) || '19:00';
    return `${start} - ${end}`;
  }

  private loadLogDetails(log: any): void {
    if (!log?.attendance_date) return;
    const formattedDate = this.formatDateOnly(log.attendance_date);
    this.attendanceApi.getAttendanceDetailsByDate(formattedDate, this.employeeId || undefined).subscribe({
      next: (res) => {
        this.selectedLog = {
          ...log,
          prepared: false
        };
        this.processSelectedLog(res?.punches || []);
      },
      error: () => {
        this.selectedLog = { ...log, prepared: true, timeline: [], total_work_hours: '0.00', gross_hours: '0.00' };
      }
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

  private processSelectedLog(punches: any[]): void {
    if (!this.selectedLog) return;

    const sourcePunches = Array.isArray(punches) ? punches : [];

    const isUserAgent = (dev: string) => {
      const lower = dev.toLowerCase();
      return (
        lower.includes('mozilla') ||
        lower.includes('applewebkit') ||
        lower.includes('chrome') ||
        lower.includes('safari') ||
        lower.includes('windows nt') ||
        dev.length > 20
      );
    };

    const isBiometric = (p: any): boolean => {
      if (!p) return false;
      const source = (p.source || '').toLowerCase();
      const workMode = (p.work_mode || '').toLowerCase();
      const notes = (p.notes || '').toLowerCase();
      const dev = String(p.device_info != null ? p.device_info : (p.device_id != null ? p.device_id : '')).trim();

      if (source === 'biometric' || workMode === 'biometric' || notes.includes('biometric')) {
        return true;
      }
      if (!isUserAgent(dev)) {
        if (dev && (/^\d+$/.test(dev) || this.deviceNamesMap.has(dev))) {
          return true;
        }
      }
      return false;
    };

    const hasBioPunches = sourcePunches.some(p => isBiometric(p));
    const bioPunchSecs = new Set(
      sourcePunches
        .filter(p => isBiometric(p))
        .map(p => Math.floor(this.parsePunchTimeToMs(p.punch_time) / 1000))
    );

    const isToday = this.islogToday(this.selectedLog.attendance_date);
    const isOngoing = isToday || this.isOngoingOvernight(this.selectedLog.attendance_date);

    const cleanList: any[] = [];
    for (let i = 0; i < sourcePunches.length; i++) {
      const p = sourcePunches[i];
      if ((p.notes || '').includes('Biometric Check-In')) {
        continue;
      }
      const isAutoOut = (p.notes || '').includes('OUT Missing') || (p.notes || '').includes('Auto Clock-Out');
      if (isAutoOut) {
        const hasLaterPunches = sourcePunches.slice(i + 1).some(laterP => !(laterP.notes || '').includes('OUT Missing'));
        if (hasLaterPunches || isOngoing || hasBioPunches) {
          continue; // Obsolete, premature, or redundant auto-out: drop so session continues seamlessly!
        }
      }
      const isWeb = p.source === 'web' || !p.source;
      if (isWeb) {
        const pSec = Math.floor(this.parsePunchTimeToMs(p.punch_time) / 1000);
        if (bioPunchSecs.has(pSec)) {
          continue;
        }
        // If employee has real biometric punches on this day, drop orphan web OUT punches that have no corresponding web IN
        if (hasBioPunches) {
          const pType = (p.punch_type || p.direction || '').toLowerCase();
          if (pType === 'out') {
            const hasWebIn = sourcePunches.some(wp => (wp.source === 'web' || !wp.source) && (wp.punch_type === 'in' || wp.direction === 'in'));
            if (!hasWebIn) {
              continue;
            }
          }
        }
      }
      cleanList.push(p);
    }

    const getFormattedTime = (dateVal: any): string => {
      if (!dateVal) return '';
      const ms = this.parsePunchTimeToMs(dateVal);
      if (ms > 0) {
        const d = new Date(ms);
        const formatted = new Intl.DateTimeFormat('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false
        }).format(d);
        return formatted.replace(/^0(\d:)/, '$1');
      }
      if (typeof dateVal === 'string' && dateVal.includes(':')) {
        const parts = dateVal.split(' ');
        const t = parts.length > 1 ? parts[1] : parts[0];
        const clean = t.split('.')[0];
        return clean.replace(/^0(\d:)/, '$1');
      }
      return String(dateVal);
    };

    const getBiometricLocationTitle = (p: any): string => {
      const dev = String(p.device_info != null ? p.device_info : (p.device_id != null ? p.device_id : (p.deviceId != null ? p.deviceId : ''))).trim();
      const loc = String(p.device_name || p.location || '').trim();

      // 1. Dynamic device lookup from database (loaded via getBiometricDevices)
      if (dev && this.deviceNamesMap.has(dev)) {
        return this.deviceNamesMap.get(dev)!;
      }

      // 2. If the backend returned a device name / location directly from biometric_devices, use it
      if (loc && !loc.toLowerCase().includes('mozilla') && !loc.toLowerCase().includes('applewebkit')) {
        return loc;
      }

      // 3. Fallback to Device #ID if only numeric ID is available
      if (dev && /^\d+$/.test(dev)) {
        return `Device #${dev}`;
      }

      return loc || 'Biometric Punch';
    };

    const getSoftwarePunchMode = (p: any): string => {
      const loc = (p.location || '').toLowerCase();
      const notes = (p.notes || '').toLowerCase();
      const mode = (p.work_mode || '').toLowerCase();

      if (notes.includes('remote') || loc.includes('remote')) {
        return 'Remote Clock In';
      }
      if (notes.includes('wfh') || loc.includes('home') || mode === 'wfh') {
        return 'Work From Home';
      }
      if (mode === 'remote' && !loc.includes('office') && !notes.includes('office')) {
        return 'Remote Clock In';
      }
      return 'Web Clock In';
    };

    // Group each punch mode individually (Web Clock In, Remote Clock In, Work From Home, Biometric Device / Floor)
    const getPunchGroupName = (p: any): string => {
      if (isBiometric(p)) {
        return getBiometricLocationTitle(p);
      }
      return getSoftwarePunchMode(p);
    };

    const rawPunchesSorted = cleanList.sort((a, b) => this.parsePunchTimeToMs(a.punch_time) - this.parsePunchTimeToMs(b.punch_time));
    const rawPunches: any[] = [];
    for (const p of rawPunchesSorted) {
      const pMs = this.parsePunchTimeToMs(p.punch_time);
      const lastP = rawPunches.length > 0 ? rawPunches[rawPunches.length - 1] : null;
      if (lastP) {
        const lastMs = this.parsePunchTimeToMs(lastP.punch_time);
        const groupP = getPunchGroupName(p);
        const groupLast = getPunchGroupName(lastP);
        const sameDevice = groupP && groupLast && groupP === groupLast;

        // Only skip exact duplicate timestamps on the same device (e.g. multi-sync of exact same event)
        if (sameDevice && pMs > 0 && lastMs > 0 && pMs === lastMs) {
          continue;
        }
      }
      rawPunches.push(p);
    }

    const getGroupIcon = (name: string): string => {
      const lower = name.toLowerCase();
      if (lower.includes('floor') || lower.includes('door') || lower.includes('svs') || lower.includes('biometric')) return 'finger-print-outline';
      if (lower.includes('remote')) return 'cloud-outline';
      if (lower.includes('home') || lower.includes('wfh')) return 'home-outline';
      return 'desktop-outline';
    };

    const groupsMap = new Map<string, { locationName: string; icon: string; sessions: any[] }>();

    const addSessionToGroup = (groupName: string, session: any) => {
      if (!groupsMap.has(groupName)) {
        groupsMap.set(groupName, {
          locationName: groupName,
          icon: getGroupIcon(groupName),
          sessions: []
        });
      }
      groupsMap.get(groupName)!.sessions.push(session);
    };



    const modePunchesMap = new Map<string, any[]>();
    for (const p of rawPunches) {
      const modeName = getPunchGroupName(p);
      if (!modePunchesMap.has(modeName)) {
        modePunchesMap.set(modeName, []);
      }
      modePunchesMap.get(modeName)!.push(p);
    }

    // Process each mode individually into punch session rows
    modePunchesMap.forEach((streamPunches, modeName) => {
      streamPunches.sort((a, b) => this.parsePunchTimeToMs(a.punch_time) - this.parsePunchTimeToMs(b.punch_time));
      const isBioStream = streamPunches.some(p => isBiometric(p));
      let currentIn: any = null;

      for (let i = 0; i < streamPunches.length; i++) {
        const p = streamPunches[i];
        const isAutoOut = (p.notes || '').includes('OUT Missing') || (p.notes || '').includes('Auto Clock-Out');
        
        let punchType = (p.punch_type || p.direction || '').toLowerCase();
        if (punchType === 'auto' || !punchType || (isBioStream && punchType !== 'in' && punchType !== 'out')) {
          punchType = currentIn ? 'out' : 'in';
        }

        if (punchType === 'in') {
          if (currentIn) {
            // If already punched in and another in is received, close previous session gracefully
            addSessionToGroup(modeName, {
              rawTime: this.parsePunchTimeToMs(currentIn.punch_time),
              inTime: getFormattedTime(currentIn.punch_time),
              outTime: getFormattedTime(p.punch_time),
              isMissingOut: false,
              isAutoOut: false,
              notes: currentIn.notes
            });
          }
          currentIn = p;
        } else if (punchType === 'out') {
          if (currentIn) {
            addSessionToGroup(modeName, {
              rawTime: this.parsePunchTimeToMs(currentIn.punch_time),
              inTime: getFormattedTime(currentIn.punch_time),
              outTime: isAutoOut ? 'MISSING' : getFormattedTime(p.punch_time),
              isMissingOut: isAutoOut,
              isAutoOut: isAutoOut,
              notes: p.notes
            });
            currentIn = null;
          }
          // Skip leading OUT punch (no open IN) and wait for the first IN punch
        }
      }

      if (currentIn) {
        addSessionToGroup(modeName, {
          rawTime: this.parsePunchTimeToMs(currentIn.punch_time),
          inTime: getFormattedTime(currentIn.punch_time),
          outTime: isOngoing ? 'In Progress' : 'MISSING',
          isMissingOut: !isOngoing,
          isAutoOut: false,
          notes: currentIn.notes
        });
      }
    });

    const metrics = this.calculateMetricsFromPunches(rawPunches, isOngoing);
    if (metrics.grossMinutes > 0 || metrics.totalWorkMinutes > 0 || isOngoing) {
      this.selectedLog.total_work_hours = metrics.totalWorkHours;
      this.selectedLog.gross_hours = metrics.grossHours;
      this.selectedLog.effective_hours = metrics.totalWorkHours;
    } else {
      this.selectedLog.effective_hours = this.selectedLog.total_work_hours || '0.00';
    }

    // Sort location groups chronologically by earliest punch
    const sortedGroups = Array.from(groupsMap.values()).sort((a, b) => {
      const timeA = a.sessions?.[0]?.rawTime || 0;
      const timeB = b.sessions?.[0]?.rawTime || 0;
      if (timeA && timeB && timeA !== timeB) {
        return timeA - timeB;
      }
      return a.locationName.localeCompare(b.locationName);
    });

    this.selectedLog.locationGroups = sortedGroups;
    this.selectedLog.prepared = true;
  }

  setFloorFilter(filterKey: string): void {
    this.selectedFloorFilter = filterKey;
  }

  getFloorFilterOptions(): { key: string; label: string; count: number }[] {
    if (!this.selectedLog?.locationGroups || this.selectedLog.locationGroups.length <= 1) {
      return [];
    }
    const totalSessions = this.selectedLog.locationGroups.reduce(
      (acc: number, g: any) => acc + (g.sessions?.length || 0),
      0
    );
    const options: { key: string; label: string; count: number }[] = [
      { key: 'ALL', label: 'All Floors', count: totalSessions }
    ];
    for (const g of this.selectedLog.locationGroups) {
      options.push({
        key: g.locationName,
        label: g.locationName,
        count: g.sessions?.length || 0
      });
    }
    return options;
  }

  getFilteredLocationGroups(): any[] {
    if (!this.selectedLog?.locationGroups) return [];
    if (!this.selectedFloorFilter || this.selectedFloorFilter === 'ALL') {
      return this.selectedLog.locationGroups;
    }
    return this.selectedLog.locationGroups.filter((g: any) => g.locationName === this.selectedFloorFilter);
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
      if (!isUserAgent(dev) && (dev && (/^\d+$/.test(dev) || dev.toLowerCase().includes('device') || dev.toLowerCase().includes('floor') || dev.toLowerCase().includes('svs') || this.deviceNamesMap?.has(dev)))) {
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
      // Web / Remote only (no biometric punches)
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

  getOfficeRecords(records: any[]): any[] {
    return records.filter(r => {
      const loc = r.location?.toLowerCase() || '';
      return r.work_mode === 'Office' || loc.includes('office') || loc.includes('mumbai');
    });
  }

  getWFHRecords(records: any[]): any[] {
    return records.filter(r => r.work_mode === 'WFH' || r.location?.toLowerCase().includes('home'));
  }

  getRemoteRecords(records: any[]): any[] {
    return records.filter(r => r.work_mode === 'Remote').map(r => ({ ...r, pendingApproval: r.approved !== true }));
  }

  getArrivalStatus(log: any): string {
    if (!log?.status) return 'Unknown';

    if (log.isNoAttendance || this.isNoAttendanceEmployee) {
      if (log.status === 'on-leave') {
        return log.isLeavePending ? 'On Leave (Pending)' : 'On Leave';
      }
      if (log.status === 'half-day') {
        return log.isLeavePending ? 'Half Day (Pending)' : 'Half Day';
      }
      if (log.status === 'holiday') return 'Holiday';
      if (log.status === 'weekend') return 'Week Off';
      return 'Present';
    }

    // Check if regularized via notes
    if (log.notes && log.notes.includes('[REGULARIZED')) {
      return 'regularlise';
    }

    if (log.notes && (log.notes.includes('Half') || log.notes.includes('Leave') || log.notes.includes('Loss of Pay'))) {
      return log.notes;
    }

    const statusMap: { [key: string]: string } = {
      present: 'On Time', absent: 'Absent',
      'half-day': log.isHalfDayPenalty ? 'Half Day Penalty' : (log.isLeavePending ? 'Half Day (Pending)' : 'Half Day'),
      late: 'Late Arrival',
      'on-leave': log.isLeavePending ? 'On Leave (Pending)' : 'On Leave',
      'not-in-yet': 'NOT-IN-YET',
      penalty: 'Penalty', holiday: 'Holiday', weekend: 'Week Off'
    };
    if (log.status === 'present' && log.first_check_in && this.shiftPolicy?.start_time) {
      try {
        const checkIn = new Date(log.first_check_in);
        const [shiftH, shiftM, shiftS] = this.shiftPolicy.start_time.split(':').map(Number);
        const grace = new Date(checkIn);
        grace.setHours(shiftH, shiftM + 15, shiftS || 0, 0);
        if (checkIn > grace) return 'Late Arrival';
      } catch { }
    }
    return statusMap[log.status] || 'Unknown';
  }

  formatHours(hDecimal: any, logDate?: string): string {
    if (hDecimal === null || hDecimal === undefined || hDecimal === '-') return '-';
    const totalHours = parseFloat(hDecimal);
    if (isNaN(totalHours)) return '-';
    const h = Math.floor(totalHours);
    const m = Math.round((totalHours - h) * 60);
    const suffix = logDate && this.islogToday(logDate) ? ' +' : '';
    return `${h}h ${m}m${suffix}`;
  }

  /**
   * Returns an array of segments for the attendance visual bar.
   * Each segment: { type: 'work' | 'break', widthPct: number }
   *
   * Strategy (monthly report does NOT include individual punches):
   *   - Use first_check_in → last_check_out as the total window (gross span).
   *   - Effective work = total_work_hours (blue).
   *   - Break = gross_hours - total_work_hours (gray gap in middle).
   *   - Reference window = max(gross span, 8 h) so bars stay proportional.
   *   - Segment order: [work block][break block][work block] split evenly.
   *     If no break, just one solid work block.
   *   - If no punch data, fall back to a single proportional work bar.
   */
  getAttendanceSegments(log: any): { type: 'work' | 'break'; widthPct: number }[] {
    const workH = parseFloat(log?.total_work_hours !== undefined && log?.total_work_hours !== null ? log?.total_work_hours : log?.effective_hours);
    const grossH = parseFloat(log?.gross_hours);

    // Nothing to show
    if (!log?.first_check_in || isNaN(workH) || workH <= 0) {
      return [];
    }

    // Reference window in hours (cap at 12 h to prevent tiny-looking bars)
    const refH = Math.max(isNaN(grossH) ? workH : grossH, 8);

    const workPct = Math.min((workH / refH) * 100, 100);
    const grossPct = isNaN(grossH) ? workPct : Math.min((grossH / refH) * 100, 100);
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

  /** Returns break hours = gross - effective */
  getBreakHours(log: any): string {
    const gross = parseFloat(log?.gross_hours);
    const work = parseFloat(log?.total_work_hours !== undefined && log?.total_work_hours !== null ? log?.total_work_hours : log?.effective_hours);
    if (isNaN(gross) || isNaN(work) || gross <= work) return '';
    const breakH = gross - work;
    const h = Math.floor(breakH);
    const m = Math.round((breakH - h) * 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }

  isOngoingOvernight(attDate: any): boolean {
    if (!attDate) return false;
    // ONLY consider overnight if shiftPolicy is actually configured as overnight!
    const isOvernightPolicy = !!(this.shiftPolicy?.is_overnight ||
      (this.shiftPolicy?.start_time && this.shiftPolicy?.end_time && this.shiftPolicy.end_time < this.shiftPolicy.start_time));
    if (!isOvernightPolicy) {
      return false; // Day shift cannot be ongoing on the next day!
    }
    const logDateStr = this.formatDateOnly(attDate);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const yesterdayStr = this.formatDateOnly(yesterday);
    if (logDateStr === yesterdayStr) {
      const curHour = new Date().getHours() + new Date().getMinutes() / 60;
      const cutoff = Number(this.shiftPolicy?.cutoff_hour) || 12.0;
      return curHour < cutoff;
    }
    return false;
  }

  islogToday(date: string): boolean {
    if (!date) return false;
    const today = this.formatDateOnly(new Date());
    const logDate = this.formatDateOnly(date);
    return today === logDate;
  }

  getLateDuration(log: any): string {
    if (!log || (log.status !== 'present' && log.status !== 'late') || !log.first_check_in || !this.shiftPolicy?.start_time) return '';

    // Check if regularized via notes
    if (log.notes && log.notes.includes('[REGULARIZED')) {
      return '';
    }

    try {
      const checkIn = new Date(log.first_check_in);
      const [shiftH, shiftM, shiftS] = this.shiftPolicy.start_time.split(':').map(Number);
      const shiftStart = new Date(checkIn);
      shiftStart.setHours(shiftH, shiftM, shiftS || 0, 0);
      const diffMs = checkIn.getTime() - shiftStart.getTime();
      if (diffMs > 15 * 60 * 1000) {
        const s = Math.floor(diffMs / 1000);
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const sec = s % 60;
        const hStr = h > 0 ? `${h}:` : '';
        return `${hStr}${String(m).padStart(h > 0 ? 2 : 1, '0')}:${String(sec).padStart(2, '0')} late`;
      }
    } catch { }
    return '';
  }

  // ================= REGULARIZATION =================

  async openRegularizeModal(log: any) {
    const alert = await this.alertCtrl.create({
      header: 'Regularize Attendance',
      subHeader: `Date: ${log.attendance_date}`,
      cssClass: 'regularization-alert',
      inputs: [
        { name: 'first_in', type: 'time', value: '09:15', placeholder: 'Punch In' },
        { name: 'last_out', type: 'time', value: '18:20', placeholder: 'Punch Out' },
        { name: 'reason', type: 'textarea', placeholder: 'Reason for regularization' }
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Regularize',
          handler: (data) => {
            this.regularizePenalty(log, data);
          }
        }
      ]
    });
    await alert.present();
  }

  regularizePenalty(log: any, data: any) {
    const payload = {
      employee_id: this.employeeId || this.employeeProfile?.id,
      attendance_date: log.attendance_date,
      status: 'present',
      first_check_in: data.first_in,
      last_check_out: data.last_out,
      work_mode: 'Office',
      location: this.employeeProfile?.location_name || 'Mumbai Office',
      reason: data.reason || 'Regularized'
    };

    this.attendanceApi.backdateRegularization(payload).subscribe({
      next: async (res: any) => {
        const toast = await this.toastCtrl.create({
          message: 'Attendance regularized successfully',
          duration: 2000,
          color: 'success',
          position: 'top'
        });
        toast.present();
        this.loadMonthlyReport();
        if (this.selectedLog && this.selectedLog.attendance_date === log.attendance_date) {
          this.closeSlider();
        }
      },
      error: async (err) => {
        const toast = await this.toastCtrl.create({
          message: err?.error?.error || 'Failed to regularize attendance',
          duration: 3000,
          color: 'danger',
          position: 'top'
        });
        toast.present();
      }
    });
  }
}
