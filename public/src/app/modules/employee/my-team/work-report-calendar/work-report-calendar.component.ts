import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { IonicModule, ModalController, NavController } from '@ionic/angular';
import { TimesheetService } from '../../../../core/services/timesheet.service';
import { TimesheetPreviewComponent } from '../../../attendance/work-track/timesheet-preview.component';
import { environment } from 'src/environments/environment';

interface WorkCalendarDay {
  day: number | '';
  date?: Date;
  dateKey?: string;
  isOff: boolean;
  timesheets: any[];
  totalHours: number;
  primaryStatus: string;
}

@Component({
  selector: 'app-work-report-calendar',
  standalone: true,
  imports: [CommonModule, IonicModule],
  templateUrl: './work-report-calendar.component.html',
  styleUrls: ['./work-report-calendar.component.scss']
})
export class WorkReportCalendarComponent implements OnInit {
  employeeId!: number;
  employeeName = '';
  employeeNumber = '';
  employeeProfileImage = '';

  currentMonth: Date = new Date();
  today: Date = new Date();
  weekDays = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
  calendarDays: WorkCalendarDay[] = [];

  timesheetsByDate: { [key: string]: any[] } = {};
  selectedDay: WorkCalendarDay | null = null;
  isLoading = false;
  errorMessage = '';

  monthStats = {
    totalHours: 0,
    daysLogged: 0,
    approved: 0,
    pending: 0,
    rejected: 0
  };

  constructor(
    private route: ActivatedRoute,
    private navCtrl: NavController,
    private modalCtrl: ModalController,
    private timesheetService: TimesheetService
  ) {}

  ngOnInit() {
    const idParam = this.route.snapshot.paramMap.get('employeeId');
    this.employeeId = Number(idParam);

    const state = history.state || {};
    this.employeeName = state.employeeName || '';
    this.employeeNumber = state.employeeNumber || '';
    this.employeeProfileImage = this.resolveProfileImage(state.profileImage);

    this.generateCalendar(this.currentMonth);
    if (this.employeeId) {
      this.loadMonthTimesheets();
    }
  }

  goBack() {
    this.navCtrl.back();
  }

  prevMonth() {
    this.currentMonth = new Date(this.currentMonth.getFullYear(), this.currentMonth.getMonth() - 1, 1);
    this.selectedDay = null;
    this.generateCalendar(this.currentMonth);
    this.loadMonthTimesheets();
  }

  nextMonth() {
    this.currentMonth = new Date(this.currentMonth.getFullYear(), this.currentMonth.getMonth() + 1, 1);
    this.selectedDay = null;
    this.generateCalendar(this.currentMonth);
    this.loadMonthTimesheets();
  }

  goToToday() {
    this.currentMonth = new Date(this.today.getFullYear(), this.today.getMonth(), 1);
    this.selectedDay = null;
    this.generateCalendar(this.currentMonth);
    this.loadMonthTimesheets();
  }

  isCurrentMonth(): boolean {
    return (
      this.currentMonth.getFullYear() === this.today.getFullYear() &&
      this.currentMonth.getMonth() === this.today.getMonth()
    );
  }

  getEmployeeInitials(): string {
    const parts = (this.employeeName || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    if (parts.length === 1) {
      return parts[0].slice(0, 2).toUpperCase();
    }
    return 'EMP';
  }

  onProfileImageError(): void {
    this.employeeProfileImage = '';
  }

  private resolveProfileImage(image?: string): string {
    if (!image || typeof image !== 'string') {
      return '';
    }
    const trimmed = image.trim();
    if (!trimmed) {
      return '';
    }
    if (trimmed.startsWith('http')) {
      return trimmed;
    }
    const baseUrl = environment.apiURL.endsWith('/') ? environment.apiURL.slice(0, -1) : environment.apiURL;
    const imagePath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    return `${baseUrl}${imagePath}`;
  }

  loadMonthTimesheets() {
    this.isLoading = true;
    this.errorMessage = '';
    const month = this.currentMonth.getMonth() + 1;
    const year = this.currentMonth.getFullYear();

    this.timesheetService.getTeamMemberTimesheets(this.employeeId, { month, year }).subscribe({
      next: (res: any) => {
        const list = Array.isArray(res) ? res : (res?.data || []);
        this.groupTimesheetsByDate(list);
        this.generateCalendar(this.currentMonth);
        this.isLoading = false;
      },
      error: (err: any) => {
        console.error('Failed to load employee timesheets:', err);
        this.errorMessage = err?.error?.error || 'Failed to load work reports.';
        this.timesheetsByDate = {};
        this.generateCalendar(this.currentMonth);
        this.isLoading = false;
      }
    });
  }

  private groupTimesheetsByDate(list: any[]) {
    const grouped: { [key: string]: any[] } = {};
    let totalHours = 0;
    let approved = 0;
    let pending = 0;
    let rejected = 0;

    for (const item of list) {
      const key = this.extractDateKey(item.date);
      if (!key) continue;
      if (!grouped[key]) grouped[key] = [];
      grouped[key].push(item);

      totalHours += Number(item.total_hours || 0);
      const s = String(item.status || '').toLowerCase();
      if (s === 'approved' || s === 'verified') approved++;
      else if (s === 'rejected') rejected++;
      else pending++;
    }

    this.timesheetsByDate = grouped;
    this.monthStats = {
      totalHours: Math.round(totalHours * 100) / 100,
      daysLogged: Object.keys(grouped).length,
      approved,
      pending,
      rejected
    };
  }

  private extractDateKey(rawDate: any): string {
    if (!rawDate) return '';
    const str = String(rawDate);
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
      return str.slice(0, 10);
    }
    const d = new Date(rawDate);
    if (isNaN(d.getTime())) return '';
    return this.formatDateKey(d);
  }

  private formatDateKey(d: Date): string {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  generateCalendar(date: Date) {
    this.calendarDays = [];
    const year = date.getFullYear();
    const month = date.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const lastDate = new Date(year, month + 1, 0).getDate();

    for (let i = 0; i < (firstDay === 0 ? 6 : firstDay - 1); i++) {
      this.calendarDays.push({ day: '', isOff: false, timesheets: [], totalHours: 0, primaryStatus: '' });
    }

    for (let day = 1; day <= lastDate; day++) {
      const d = new Date(year, month, day);
      const dayOfWeek = d.getDay();
      const isOff = dayOfWeek === 0 || dayOfWeek === 6;
      const dateKey = this.formatDateKey(d);
      const timesheets = this.timesheetsByDate[dateKey] || [];
      const totalHours = timesheets.reduce((sum, t) => sum + Number(t.total_hours || 0), 0);
      const primaryStatus = this.resolvePrimaryStatus(timesheets);

      this.calendarDays.push({
        day,
        date: d,
        dateKey,
        isOff,
        timesheets,
        totalHours,
        primaryStatus
      });
    }
  }

  private resolvePrimaryStatus(timesheets: any[]): string {
    if (!timesheets.length) return '';
    const statuses = timesheets.map(t => String(t.status || '').toLowerCase());
    if (statuses.some(s => s === 'rejected')) return 'rejected';
    if (statuses.some(s => s === 'submitted' || s === 'pending')) return 'pending';
    if (statuses.some(s => s === 'approved' || s === 'verified')) return 'approved';
    return statuses[0] || 'pending';
  }

  isTodayDay(cd: WorkCalendarDay): boolean {
    if (!cd.date) return false;
    return (
      cd.date.getDate() === this.today.getDate() &&
      cd.date.getMonth() === this.today.getMonth() &&
      cd.date.getFullYear() === this.today.getFullYear()
    );
  }

  onSelectDate(cd: WorkCalendarDay) {
    if (!cd.date) return;
    this.selectedDay = cd;
    if (cd.timesheets.length === 1) {
      this.openTimesheetPreview(cd.timesheets[0]);
    }
  }

  async openTimesheetPreview(row: any) {
    const payload = { ...row };
    if (typeof payload.hours_breakdown === 'string') {
      try {
        payload.hours_breakdown = JSON.parse(payload.hours_breakdown);
      } catch (_) {}
    }
    const modal = await this.modalCtrl.create({
      component: TimesheetPreviewComponent,
      cssClass: 'side-custom-popup view-work-log',
      componentProps: { data: payload }
    });
    await modal.present();
  }

  getStatusLabel(status: string): string {
    const s = String(status || '').toLowerCase();
    if (s === 'verified' || s === 'approved') return 'Approved';
    if (s === 'rejected') return 'Rejected';
    if (s === 'submitted' || s === 'pending') return 'Pending';
    return status || 'Pending';
  }

  getStatusClass(status: string): string {
    const s = String(status || '').toLowerCase();
    if (s === 'verified' || s === 'approved') return 'status-approved';
    if (s === 'rejected') return 'status-rejected';
    return 'status-pending';
  }
}
