import { Component, OnInit, OnDestroy, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { IonicModule } from '@ionic/angular';
import { FormsModule } from '@angular/forms';
import { AlertController, LoadingController, ModalController } from '@ionic/angular';
import { Router } from '@angular/router';
import { Subject, takeUntil } from 'rxjs';

import { InboxNotification } from '../../models/notification.model';
import { InboxService } from '../../services/inbox.service';
import { LeaverequestService } from 'src/app/core/services/leaverequest.service';
import { TimesheetService } from 'src/app/core/services/timesheet.service';
import { SeparationService } from 'src/app/core/services/separation.service';
import { EmployeeService } from 'src/app/core/services/employee.service';
import { ToasterService } from 'src/app/core/services/toaster.service';
import { RouteGuardService } from 'src/app/core/services/route-guard.service';
import { TimesheetPreviewComponent } from 'src/app/modules/attendance/work-track/timesheet-preview.component';
import { environment } from 'src/environments/environment';
import { NotificationEmptyComponent } from '../../components/notification-empty/notification-empty.component';
import {
  ChatWindowComponent,
  ChatMessage,
  ChatSession,
} from '../../components/chat-window/chat-window.component';
import * as XLSX from 'xlsx';
import * as ExcelJS from 'exceljs';

@Component({
  selector: 'app-inbox',
  templateUrl: './inbox.page.html',
  styleUrls: ['./inbox.page.scss'],
  standalone: true,
  imports: [
    CommonModule,
    IonicModule,
    FormsModule,
    NotificationEmptyComponent,
    TimesheetPreviewComponent
  ]
})
export class InboxPage implements OnInit, OnDestroy {
  notifications: InboxNotification[] = [];
  page = 1;
  limit = 10;
  total = 0;

  searchQuery = '';
  selectedTab = 'All';
  sortField = 'created_at';
  sortOrder: 'ASC' | 'DESC' = 'DESC';
  showViewAll = false;
  viewAll = false;
  loading = false;
  showReportsDropdown = false;
  showFilters = false;
  selectedNotificationIds = new Set<number>();

  filterRequestType = '';
  filterStatus = '';
  filterPriority = '';

  selectedMonth: string = '';
  monthOptions: { label: string; value: string }[] = [];
  isEmployee = false;
  isHR = false;
  isManager = false;
  isManagerOrHR = false;
  rejectedCount = 0;

  isModalOpen = false;
  isChatOpen = false;
  isChatFullScreen = false;
  previewTimesheetData: any = null;
  currentUserName = '';
  chatMessages: ChatMessage[] = [];
  chatSessions: ChatSession[] | null = null;
  activeChatSessionId: string | null = null;
  selectedNotification: InboxNotification | null = null;
  rejectReasonText = '';
  teammatesOnLeave: any[] = [];
  loadingTeammates = false;

  hasLoaded = false;
  private hasInitialized = false;
  private destroy$ = new Subject<void>();
  private chatModal: HTMLIonModalElement | null = null;
  private isOpeningChat = false;
  private chatCacheToken = '';

  stats: any = {
    totalRequests: 0,
    pending: 0,
    approved: 0,
    rejected: 0,
    leaveCount: 0,
    compOffCount: 0,
    attendanceCount: 0,
    timesheetCount: 0,
    resignationCount: 0,
    wfhCount: 0,
    remoteCount: 0
  };

  tabs = ['Leave', 'WFH', 'Remote', 'Attendance', 'CompOff', 'Timesheet', 'Resignation', 'Approved', 'Rejected', 'Archived'];

  constructor(
    private inboxService: InboxService,
    private leaveRequestService: LeaverequestService,
    private timesheetService: TimesheetService,
    private separationService: SeparationService,
    private employeeService: EmployeeService,
    private toaster: ToasterService,
    private auth: RouteGuardService,
    private alertCtrl: AlertController,
    private loadingCtrl: LoadingController,
    private modalCtrl: ModalController,
    private router: Router
  ) { }

  ngOnInit() {
    this.initRoleAccess();
    const cachedEmp = this.employeeService.getCurrentEmployee();
    if (cachedEmp) {
      this.currentUserName = cachedEmp.FullName || `${cachedEmp.FirstName || ''} ${cachedEmp.LastName || ''}`.trim();
    }
    this.employeeService.currentEmployee$
      .pipe(takeUntil(this.destroy$))
      .subscribe((emp) => {
        if (emp) {
          this.currentUserName = emp.FullName || `${emp.FirstName || ''} ${emp.LastName || ''}`.trim();
        }
      });

    if (this.isEmployee) {
      this.selectedTab = 'Rejected';
    } else {
      this.selectedTab = 'All';
    }
    this.generateMonthOptions();
    this.loadNotifications();
    this.hasInitialized = true;
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
    if (this.chatModal) {
      this.chatModal.dismiss().catch(() => { });
      this.chatModal = null;
    }
  }

  ionViewWillEnter() {
    this.ensureChatCacheMatchesCurrentUser();
    this.initRoleAccess();
    if (this.hasInitialized) {
      // Reload on re-entering view
      this.loadNotifications(null, true);
    }
  }

  private ensureChatCacheMatchesCurrentUser(): void {
    const currentToken =
      localStorage.getItem('access_token') ||
      localStorage.getItem('token') ||
      localStorage.getItem('accessToken') ||
      '';
    if (this.chatCacheToken !== currentToken) {
      this.chatCacheToken = currentToken;
      this.chatMessages = [];
      this.chatSessions = null;
      this.activeChatSessionId = null;
      this.isChatFullScreen = false;
    }
  }

  private initRoleAccess() {
    const role = this.auth.userRole?.toLowerCase() || '';
    const hasTeam = sessionStorage.getItem('hasTeam') === 'true';

    this.isHR = ['admin', 'hr'].includes(role);
    this.isManager = role === 'manager' || hasTeam;
    this.isEmployee = role === 'employee' && !hasTeam;
    this.isManagerOrHR = ['admin', 'hr', 'manager'].includes(role) || hasTeam;
    // ONLY HR and Admin can view all organization requests; Managers only see direct reports
    this.showViewAll = this.isHR;
    if (this.isHR) {
      this.viewAll = true;
    } else {
      this.viewAll = false;
    }
  }

  canTakeActionOn(n: InboxNotification | null): boolean {
    if (!n || n.status !== 'Pending') return false;
    if (this.isHR) return true;
    if (this.isManager) {
      // In manager mode, backend already scopes notifications strictly to direct reporting team members
      return true;
    }
    return false;
  }

  generateMonthOptions() {
    const options = [];
    const now = new Date();
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

    for (let i = 0; i < 12; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const year = d.getFullYear();
      const monthNum = String(d.getMonth() + 1).padStart(2, '0');
      const val = `${year}-${monthNum}`;
      const lbl = `${monthNames[d.getMonth()]} ${year}`;
      options.push({ label: lbl, value: val });
    }
    this.monthOptions = options;
  }

  onMonthChange() {
    this.selectedNotification = null;
    this.rejectReasonText = '';
    this.loadNotifications(null, true);
  }

  getSidebarHeaderTitle(): string {
    if (this.isEmployee) {
      return 'MY REQUESTS';
    }
    if (this.selectedMonth && this.selectedMonth !== '') {
      const match = this.monthOptions.find((m: any) => m.value === this.selectedMonth);
      if (match) {
        return `${match.label.toUpperCase()} REQUESTS`;
      }
      return `${this.selectedMonth} REQUESTS`;
    }
    return 'PENDING TASKS';
  }

  toggleReportsDropdown(event?: Event) {
    if (event) {
      event.stopPropagation();
    }
    this.showReportsDropdown = !this.showReportsDropdown;
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: Event) {
    if (this.showReportsDropdown) {
      const target = event.target as HTMLElement;
      if (!target.closest('.reports-dropdown-wrapper')) {
        this.showReportsDropdown = false;
      }
    }
  }

  @HostListener('document:keydown.escape')
  onEscapeKey() {
    if (this.previewTimesheetData) {
      this.closePreview();
      return;
    }
    if (this.isChatOpen) {
      this.closeChatWindow('minimize');
    }
  }

  async toggleChatWindow() {
    if (this.isChatOpen) {
      await this.closeChatWindow('minimize');
      return;
    }
    if (this.isOpeningChat) {
      return;
    }

    this.ensureChatCacheMatchesCurrentUser();
    this.isOpeningChat = true;
    try {
      const cssClasses = this.isChatFullScreen
        ? ['inbox-chat-modal', 'inbox-chat-modal--fullscreen']
        : ['inbox-chat-modal'];

      const modal = await this.modalCtrl.create({
        component: ChatWindowComponent,
        cssClass: cssClasses,
        backdropDismiss: true,
        keyboardClose: true,
        componentProps: {
          isOpen: true,
          selectedNotification: this.selectedNotification,
          stats: this.stats,
          isEmployee: this.isEmployee,
          isHR: this.isHR,
          isManager: this.isManager,
          rejectedCount: this.rejectedCount,
          userName: this.currentUserName,
          messages: this.chatMessages,
          sessions: this.chatSessions,
          activeSessionId: this.activeChatSessionId,
          isFullScreen: this.isChatFullScreen,
          onMessagesChange: (msgs: ChatMessage[]) => {
            this.chatMessages = msgs;
          },
          onSessionsChange: (sessions: ChatSession[], activeSessionId: string) => {
            this.chatSessions = sessions && sessions.length > 0 ? sessions : null;
            this.activeChatSessionId = activeSessionId || null;
          },
          onFullScreenChange: (full: boolean) => {
            this.isChatFullScreen = full;
          }
        }
      });

      this.chatModal = modal;
      this.isChatOpen = true;

      modal.onDidDismiss().then((detail) => {
        this.isChatOpen = false;
        this.chatModal = null;
        if (detail?.role === 'close') {
          this.chatMessages = [];
          this.chatSessions = null;
          this.activeChatSessionId = null;
          this.isChatFullScreen = false;
        }
      });

      await modal.present();
    } finally {
      this.isOpeningChat = false;
    }
  }

  async closeChatWindow(role: 'minimize' | 'close' = 'minimize') {
    this.isChatOpen = false;
    if (this.chatModal) {
      const modal = this.chatModal;
      this.chatModal = null;
      await modal.dismiss(null, role).catch(() => { });
    }
  }

  toggleInlineFilters() {
    this.showFilters = !this.showFilters;
  }

  applyDropdownFilters() {
    if (this.filterRequestType) {
      if (this.filterRequestType === 'Leave Request') this.selectedTab = 'Leave';
      else if (this.filterRequestType === 'Work From Home' || this.filterRequestType === 'WFH') this.selectedTab = 'WFH';
      else if (this.filterRequestType === 'Remote Login' || this.filterRequestType === 'Remote') this.selectedTab = 'Remote';
      else if (this.filterRequestType === 'Comp Off Request' || this.filterRequestType === 'Comp Off') this.selectedTab = 'CompOff';
      else if (this.filterRequestType === 'Attendance Regularization') this.selectedTab = 'Attendance';
      else if (this.filterRequestType === 'Timesheet Request') this.selectedTab = 'Timesheet';
      else if (this.filterRequestType === 'Resignation Request') this.selectedTab = 'Resignation';
    } else if (this.filterStatus) {
      if (this.filterStatus === 'Approved') this.selectedTab = 'Approved';
      else if (this.filterStatus === 'Rejected') this.selectedTab = 'Rejected';
      else if (this.filterStatus === 'Pending') this.selectedTab = this.getDefaultPendingTab();
    }

    this.loadNotifications(null, true);
  }

  clearFilters() {
    this.searchQuery = '';
    this.filterRequestType = '';
    this.filterStatus = '';
    this.filterPriority = '';
    this.selectedTab = this.getDefaultPendingTab();
    this.sortField = 'created_at';
    this.sortOrder = 'DESC';
    this.loadNotifications(null, true);
  }

  onFilterSearch(event: any) {
    this.searchQuery = event.target.value || '';
    this.loadNotifications(null, true);
  }

  trackByNotificationId(index: number, item: InboxNotification): number {
    return item.notification_id;
  }

  getInitials(name?: string): string {
    if (!name) return 'EE';
    const parts = name.split(' ');
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return name.slice(0, 2).toUpperCase();
  }

  getProfileImage(n: any): string {
    if (!n || n.imageFailed) return '';
    const img = n.employee_profile_image || n.profile_image || n.profile_picture;
    if (!img) return '';
    if (img.startsWith('http://') || img.startsWith('https://')) {
      return img;
    }
    const cleanImg = img.startsWith('/') ? img : `/${img}`;
    return `${environment.apiURL}${cleanImg}`;
  }

  onProfileImageError(n: any) {
    if (n) {
      n.imageFailed = true;
    }
  }

  getStatusBadgeClass(status?: string): string {
    if (!status) return 'status-pending';
    const s = status.toLowerCase();
    if (s === 'approved' || s === 'verified') return 'status-approved';
    if (s === 'rejected') return 'status-rejected';
    if (s === 'cancelled') return 'status-cancelled';
    return 'status-pending';
  }

  getParsedMetadata(metadataStr: any): any {
    if (!metadataStr) return {};
    if (typeof metadataStr === 'object') return metadataStr;
    try {
      return JSON.parse(metadataStr);
    } catch (e) {
      return {};
    }
  }

  isWfh(notification: InboxNotification | null): boolean {
    if (!notification) return false;
    const type = (notification.request_type || '').toLowerCase();
    const title = (notification.title || '').toLowerCase();
    const desc = (notification.description || '').toLowerCase();
    return type === 'work from home' || type === 'wfh' || title.includes('wfh') || title.includes('work from home') || desc.includes('requested wfh') || desc.includes('work from home');
  }

  isRemote(notification: InboxNotification | null): boolean {
    if (!notification) return false;
    if (this.isWfh(notification)) return false;
    const type = (notification.request_type || '').toLowerCase();
    const title = (notification.title || '').toLowerCase();
    const desc = (notification.description || '').toLowerCase();
    return type === 'remote login' || type === 'remote' || title.includes('remote') || desc.includes('requested remote') || desc.includes('remote');
  }

  isWfhRemoteRequest(notification: InboxNotification): boolean {
    return this.isWfh(notification) || this.isRemote(notification);
  }

  getDisplayRequestType(notification: InboxNotification): string {
    if (!notification) return '';
    if (this.isWfh(notification)) return 'Work From Home';
    if (this.isRemote(notification)) return 'Remote Login';
    if (notification.request_type === 'Comp Off Request' || notification.request_type === 'Comp Off') return 'Comp Off';
    return notification.request_type;
  }

  getTabEmptyTitle(): string {
    switch (this.selectedTab) {
      case 'WFH': return 'Work From Home';
      case 'Remote': return 'Remote Login';
      case 'Leave': return 'Leave';
      case 'CompOff': return 'Comp Off';
      case 'Attendance': return 'Attendance Regularization';
      case 'Timesheet': return 'Timesheet';
      case 'Resignation': return 'Exit';
      default: return this.selectedTab;
    }
  }

  getCardBorderClass(n: any): string {
    if (this.isWfh(n)) return 'border-wfh';
    if (this.isRemote(n)) return 'border-remote';
    const type = typeof n === 'string' ? n : n?.request_type;
    switch (type) {
      case 'Leave Request': return 'border-leave';
      case 'Work From Home': return 'border-wfh';
      case 'Remote Login': return 'border-remote';
      case 'Comp Off Request':
      case 'Comp Off': return 'border-compoff';
      case 'Attendance Regularization': return 'border-attendance';
      case 'Timesheet Request': return 'border-timesheet';
      case 'Resignation Request': return 'border-resignation';
      default: return '';
    }
  }

  getPriorityColor(priority: string): string {
    switch (priority?.toLowerCase()) {
      case 'urgent': return 'danger';
      case 'high': return 'warning';
      case 'medium': return 'primary';
      case 'low':
      default: return 'medium';
    }
  }

  getStatusColor(status: string): string {
    switch (status?.toLowerCase()) {
      case 'approved':
      case 'verified': return 'success';
      case 'rejected': return 'danger';
      case 'cancelled': return 'medium';
      case 'pending':
      default: return 'warning';
    }
  }

  getTimeAgo(dateStr: string): string {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    const now = new Date();
    const seconds = Math.floor((now.getTime() - date.getTime()) / 1000);

    if (seconds < 60) return 'Just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} hr ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days} days ago`;

    return date.toLocaleDateString();
  }

  getRejectionReason(n: InboxNotification): string {
    if (!n) return '';
    const meta = n._parsedMeta || this.getParsedMetadata(n.metadata);
    const reason = meta.rejection_reason ||
      meta.reason ||
      meta.remarks ||
      meta.rejectionReason ||
      meta.validation_remarks ||
      (n as any).validation_remarks ||
      (n as any).rejection_reason ||
      (n as any).leave_rejection_reason ||
      '';
    return reason ? String(reason).trim() : '';
  }

  getRejectedBy(n: InboxNotification): string {
    if (!n) return '';
    const meta = n._parsedMeta || this.getParsedMetadata(n.metadata);
    return meta.rejected_by || n.manager_name || 'Your Manager';
  }

  getFallbackLeaveDates(notification: InboxNotification): { start: string, end: string } {
    const meta = notification._parsedMeta || this.getParsedMetadata(notification.metadata);
    if (notification.request_type === 'Timesheet Request') {
      if (meta.week_start && meta.week_end) {
        return { start: meta.week_start, end: meta.week_end };
      }
      if (meta.date) {
        return { start: meta.date, end: meta.date };
      }
      if (meta.week_range && /^\d{4}-\d{2}-\d{2}$/.test(String(meta.week_range).trim())) {
        const cleanRange = String(meta.week_range).trim();
        return { start: cleanRange, end: cleanRange };
      }
    }
    if (meta.start_date && meta.end_date) {
      const cleanStart = String(meta.start_date).split('T')[0];
      const cleanEnd = String(meta.end_date).split('T')[0];
      return { start: cleanStart, end: cleanEnd };
    }
    if (meta.date) {
      const cleanDate = String(meta.date).split('T')[0];
      return { start: cleanDate, end: cleanDate };
    }

    const desc = notification.description || '';
    const dateRegex = /(\d{4}-\d{2}-\d{2})/g;
    const matches = desc.match(dateRegex);
    if (matches && matches.length >= 2) {
      return { start: matches[0], end: matches[1] };
    }
    if (matches && matches.length === 1) {
      return { start: matches[0], end: matches[0] };
    }
    const created = notification.created_at ? notification.created_at.substring(0, 10) : '';
    return { start: created, end: created };
  }

  isDateRange(notification: InboxNotification | null): boolean {
    if (!notification) return false;
    const dates = this.getFallbackLeaveDates(notification);
    if (!dates.start || !dates.end) return false;
    return dates.start !== dates.end;
  }

  getFallbackCompOffDate(notification: InboxNotification): string {
    const meta = notification._parsedMeta || this.getParsedMetadata(notification.metadata);
    if (meta.date_worked) return meta.date_worked;

    const desc = notification.description || '';
    const dateRegex = /(\d{4}-\d{2}-\d{2})/;
    const match = desc.match(dateRegex);
    return match ? match[0] : '';
  }

  getFallbackAttendanceDate(notification: InboxNotification): string {
    const meta = notification._parsedMeta || this.getParsedMetadata(notification.metadata);
    if (meta.date) return meta.date;

    const desc = notification.description || '';
    const dateRegex = /(\d{4}-\d{2}-\d{2})/;
    const match = desc.match(dateRegex);
    return match ? match[0] : '';
  }

  getCalculatedDays(notification: InboxNotification): number {
    const dates = this.getFallbackLeaveDates(notification);
    if (dates.start && dates.end) {
      const s = new Date(dates.start);
      const e = new Date(dates.end);
      const diff = Math.abs(e.getTime() - s.getTime());
      return Math.ceil(diff / (1000 * 60 * 60 * 24)) + 1;
    }
    return 1;
  }

  getCardShortSummary(notification: InboxNotification, parsedMeta?: any): string {
    const meta = parsedMeta || notification._parsedMeta || this.getParsedMetadata(notification.metadata);
    if (this.isWfh(notification)) {
      const dates = this.getFallbackLeaveDates(notification);
      const days = meta.total_days || this.getCalculatedDays(notification);
      return `Requested ${days} day(s) Work From Home from ${this.formatDate(dates.start)}...`;
    }
    if (this.isRemote(notification)) {
      const dates = this.getFallbackLeaveDates(notification);
      const days = meta.total_days || this.getCalculatedDays(notification);
      return `Requested ${days} day(s) Remote Login from ${this.formatDate(dates.start)}...`;
    }
    if (notification.request_type === 'Leave Request') {
      const dates = this.getFallbackLeaveDates(notification);
      const days = meta.total_days || this.getCalculatedDays(notification);
      return `Applied for ${days} days leave from ${this.formatDate(dates.start)}...`;
    }
    if (notification.request_type === 'Comp Off Request' || notification.request_type === 'Comp Off') {
      const dateWorked = this.getFallbackCompOffDate(notification);
      const days = meta.total_days || 1;
      return `Requested ${days} day(s) Comp Off for date worked: ${this.formatDate(dateWorked)}...`;
    }
    if (notification.request_type === 'Attendance Regularization') {
      const date = this.getFallbackAttendanceDate(notification);
      return `Attendance regularization on ${this.formatDate(date)}...`;
    }
    if (notification.request_type === 'Timesheet Request') {
      const range = meta.date || meta.week_range || 'today';
      if (meta.week_start && meta.week_end && meta.week_start !== meta.week_end) {
        return `Weekly timesheet for ${this.formatDate(meta.week_start)} – ${this.formatDate(meta.week_end)}...`;
      }
      if (typeof range === 'string' && (range.includes(' – ') || range.includes(' to '))) {
        return `Weekly timesheet for ${range}...`;
      }
      return `Daily timesheet for ${range}...`;
    }
    if (notification.request_type === 'Resignation Request') {
      const lwd = meta.calculated_last_working_date || 'N/A';
      return `Submitted resignation request on ${this.formatDate(lwd)}...`;
    }
    return notification.description || '';
  }

  formatDate(dateStr: string): string {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '';
    const day = d.getDate();
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const month = months[d.getMonth()];
    const year = d.getFullYear();
    return `${day} ${month} ${year}`;
  }

  formatDateTime(dateStr: string): string {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '';
    const day = d.getDate();
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const month = months[d.getMonth()];
    const year = d.getFullYear();
    let hours = d.getHours();
    const minutes = d.getMinutes().toString().padStart(2, '0');
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12;
    hours = hours ? hours : 12;
    const formattedTime = `${hours}:${minutes} ${ampm}`;
    return `${day} ${month} ${year} at ${formattedTime}`;
  }

  getDateParts(dateStr: string): { month: string; day: string; weekday: string } {
    if (!dateStr) return { month: 'AUG', day: '10', weekday: 'MON' };
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return { month: 'AUG', day: '10', weekday: 'MON' };
    const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    const month = months[d.getMonth()] || 'AUG';
    const day = d.getDate().toString().padStart(2, '0');
    const weekdays = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    const weekday = weekdays[d.getDay()] || 'MON';
    return { month, day, weekday };
  }

  getRelativeLeaveStatus(notification: InboxNotification | null): string {
    if (!notification) return 'Leave starting soon';
    if (notification.request_type === 'Timesheet Request') {
      const meta = notification._parsedMeta || this.getParsedMetadata(notification.metadata);
      const hours = meta.total_hours || 8;
      if (notification.status === 'Rejected') {
        return `${hours} Hours Logged - Timesheet Rejected`;
      }
      return `${hours} Hours Logged - Timesheet submitted for review`;
    }
    const dates = this.getFallbackLeaveDates(notification);
    if (!dates.start) return 'Leave starting soon';
    const start = new Date(dates.start);
    const now = new Date();
    const diffDays = Math.ceil((start.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
    if (diffDays > 0) return `Leave starting ${diffDays} day${diffDays > 1 ? 's' : ''} from now`;
    if (diffDays === 0) return 'Leave starting today';
    return `Leave started ${Math.abs(diffDays)} day${Math.abs(diffDays) > 1 ? 's' : ''} ago`;
  }

  getLeaveTypeTitle(notification: InboxNotification | null): string {
    if (!notification) return 'Request Details';
    if (notification.request_type === 'Timesheet Request') {
      const meta = notification._parsedMeta || this.getParsedMetadata(notification.metadata);
      if (meta.week_start && meta.week_end && meta.week_start !== meta.week_end) {
        return `Weekly Timesheet: ${this.formatDate(meta.week_start)} – ${this.formatDate(meta.week_end)}`;
      }
      const range = meta.week_range || '';
      if (typeof range === 'string' && (range.includes(' – ') || range.includes(' to '))) {
        return `Weekly Timesheet: ${range}`;
      }
      const singleDate = meta.date || meta.week_range || this.getFallbackLeaveDates(notification).start;
      if (singleDate) {
        return `Daily Timesheet: ${singleDate}`;
      }
      return `Daily Timesheet`;
    }
    if (notification.request_type === 'Resignation Request') {
      return `Exit / Resignation Request`;
    }
    if (notification.request_type === 'Attendance Regularization' && !this.isWfhRemoteRequest(notification)) {
      return `Attendance Regularization`;
    }
    const meta = notification._parsedMeta || this.getParsedMetadata(notification.metadata);
    const days = meta.total_days || this.getCalculatedDays(notification) || 1;
    if (this.isWfh(notification)) {
      return `${days} day${days > 1 ? 's' : ''} of Work From Home`;
    }
    if (this.isRemote(notification)) {
      return `${days} day${days > 1 ? 's' : ''} of Remote Login`;
    }
    if (notification.request_type === 'Comp Off Request' || notification.request_type === 'Comp Off') {
      return `${days} day${days > 1 ? 's' : ''} of Compensatory Off`;
    }
    const typeName = notification.leave_type_name || 'Leaves';
    return `${days} day${days > 1 ? 's' : ''} of ${typeName}`;
  }

  selectNotification(notification: InboxNotification) {
    this.selectedNotification = notification;
    this.rejectReasonText = '';
    if (this.canTakeActionOn(notification)) {
      if (this.selectedNotificationIds.has(notification.notification_id)) {
        this.selectedNotificationIds.delete(notification.notification_id);
      } else {
        this.selectedNotificationIds.add(notification.notification_id);
      }
    }
    if (notification.is_read === 0) {
      notification.is_read = 1;
      this.inboxService.markAsRead(notification.notification_id).subscribe({
        error: () => {}
      });
    }
    if (window.innerWidth <= 768) {
      this.isModalOpen = true;
    }
    this.checkTeammatesOnLeave(notification);
  }

  checkTeammatesOnLeave(notification: InboxNotification | null) {
    this.teammatesOnLeave = [];
    if (!notification || notification.request_type === 'Timesheet Request') {
      return;
    }
    const dates = this.getFallbackLeaveDates(notification);
    if (!dates.start || !notification.employee_id) {
      return;
    }
    this.loadingTeammates = true;
    this.inboxService.getTeammatesOnLeave(notification.employee_id, dates.start, dates.end || dates.start).subscribe({
      next: (res) => {
        this.loadingTeammates = false;
        const teammates = (res?.teammates || []).filter((t: any) => {
          const type = (t.leave_type_name || '').toLowerCase();
          return !type.includes('wfh') && !type.includes('remote') && !type.includes('home');
        });
        this.teammatesOnLeave = teammates;
      },
      error: (err) => {
        console.error('Failed to check teammates on leave', err);
        this.loadingTeammates = false;
        this.teammatesOnLeave = [];
      }
    });
  }

  getTeammatesOnLeaveSummary(): string {
    if (!this.teammatesOnLeave || this.teammatesOnLeave.length === 0) return '';
    return this.teammatesOnLeave.map(t => {
      const type = t.leave_type_name || 'Leave';
      const isApproved = t.status && t.status.toLowerCase() === 'approved';
      const statusNote = isApproved ? ' (Approved)' : ' (Pending)';
      return `${t.employee_name} is on ${type}${statusNote}`;
    }).join(' • ');
  }

  getTeammateShortName(fullName?: string): string {
    if (!fullName) return '';
    const parts = fullName.trim().split(' ');
    const first = parts[0];
    if (first.length > 8) {
      return first.substring(0, 7) + '..';
    }
    return first;
  }

  formatTeammateDays(t: any): string {
    const rawDays = t.total_days != null ? t.total_days : 1;
    const days = parseFloat(rawDays);
    const formatted = isNaN(days) ? 1 : days;
    return `${formatted} ${formatted === 1 ? 'Day' : 'Days'}`;
  }

  formatTeammateDateRange(t: any): string {
    if (!t.start_date) return '';
    if (t.start_date === t.end_date || !t.end_date) {
      return this.formatDate(t.start_date);
    }
    return `${this.formatDate(t.start_date)} - ${this.formatDate(t.end_date)}`;
  }

  getTeammateBadgeIcon(t: any): string {
    const type = (t.leave_type_name || '').toLowerCase();
    if (type.includes('wfh') || type.includes('home')) return 'home';
    if (type.includes('remote')) return 'laptop-outline';
    if (type.includes('sick')) return 'medkit-outline';
    return 'calendar-outline';
  }

  getTeammateBadgeClass(t: any): string {
    const type = (t.leave_type_name || '').toLowerCase();
    if (type.includes('wfh') || type.includes('home') || type.includes('remote')) return 'badge-wfh';
    if (type.includes('sick')) return 'badge-sick';
    return 'badge-leave';
  }

  async showCardActions(notification: InboxNotification) {
    const alert = await this.alertCtrl.create({
      header: 'Actions',
      buttons: [
        {
          text: 'Archive Request',
          handler: () => {
            this.inboxService.archiveNotification(notification.notification_id).subscribe({
              next: () => {
                this.toaster.showSuccess('Request archived');
                this.loadNotifications(null, true);
              }
            });
          }
        },
        {
          text: 'Delete Request',
          role: 'destructive',
          handler: () => {
            this.inboxService.deleteNotification(notification.notification_id).subscribe({
              next: () => {
                this.toaster.showSuccess('Request deleted');
                this.loadNotifications(null, true);
              }
            });
          }
        },
        { text: 'Cancel', role: 'cancel' }
      ]
    });
    await alert.present();
  }

  private memoizeNotification(n: InboxNotification): InboxNotification {
    n._parsedMeta = this.getParsedMetadata(n.metadata);
    n._displayType = this.getDisplayRequestType(n);
    n._shortSummary = this.getCardShortSummary(n, n._parsedMeta);
    n._timeAgo = this.getTimeAgo(n.created_at);
    n._cardBorderClass = this.getCardBorderClass(n);
    n._statusBadgeClass = this.getStatusBadgeClass(n.status);
    n._initials = this.getInitials(n.employee_name);
    n._avatarUrl = this.getProfileImage(n);
    return n;
  }

  loadNotifications(event?: any, forceRefresh = false) {
    if (forceRefresh) {
      this.page = 1;
      this.notifications = [];
    }

    this.loading = true;

    this.inboxService.getNotifications({
      page: this.page,
      limit: this.limit,
      search: this.searchQuery,
      tab: this.selectedTab === 'All' ? undefined : this.selectedTab,
      month: this.selectedMonth,
      sortField: this.sortField,
      sortOrder: this.sortOrder,
      viewAll: this.viewAll,
      skipStats: this.page > 1
    }).subscribe({
      next: (res) => {
        if (res.success) {
          const processed = (res.data || []).map(item => this.memoizeNotification(item));
          if (this.page === 1) {
            this.notifications = processed;
            if (this.notifications.length > 0) {
              this.selectedNotification = this.notifications[0];
              this.checkTeammatesOnLeave(this.selectedNotification);
            } else {
              this.selectedNotification = null;
              this.teammatesOnLeave = [];
            }
          } else {
            this.notifications = [...this.notifications, ...processed];
          }
          this.total = res.total;
          if (res.stats) {
            this.stats = res.stats;
            this.rejectedCount = res.stats.rejected || 0;

            if (!this.isEmployee && !this.selectedMonth && this.selectedTab !== 'Archived') {
              const currentKey = this.getStatKeyForTab(this.selectedTab);
              if (currentKey && (!this.stats[currentKey] || this.stats[currentKey] === 0) && (this.stats.pending || 0) > 0) {
                const betterTab = this.getDefaultPendingTab();
                if (betterTab !== this.selectedTab) {
                  this.selectedTab = betterTab;
                  this.loadNotifications(null, true);
                  return;
                }
              }
            }
          }
        }
        this.loading = false;
        this.hasLoaded = true;
        if (event) {
          event.target.complete();
        }
      },
      error: (err: any) => {
        console.error('Failed to load requests', err);
        this.loading = false;
        this.hasLoaded = true;
        this.toaster.showError('Failed to load inbox requests');
        if (event) {
          event.target.complete();
        }
      }
    });
  }

  selectTab(tab: string) {
    this.selectedTab = tab;
    this.selectedNotification = null;
    this.rejectReasonText = '';
    this.loadNotifications(null, true);
  }

  onTakeActionClick() {
    if (this.selectedTab === 'Archived' || this.selectedTab === 'Rejected') {
      this.selectedTab = this.getDefaultPendingTab();
      this.selectedNotification = null;
      this.rejectReasonText = '';
      this.loadNotifications(null, true);
    } else {
      this.loadNotifications(null, true);
    }
  }

  hasNoPendingTasks(): boolean {
    if (this.notifications && this.notifications.length > 0) {
      return false;
    }
    if (this.stats?.pending && this.stats.pending > 0) {
      return false;
    }
    return !(
      (this.stats?.leaveCount && this.stats.leaveCount > 0) ||
      (this.stats?.wfhCount && this.stats.wfhCount > 0) ||
      (this.stats?.remoteCount && this.stats.remoteCount > 0) ||
      (this.stats?.attendanceCount && this.stats.attendanceCount > 0) ||
      (this.stats?.compOffCount && this.stats.compOffCount > 0) ||
      (this.stats?.timesheetCount && this.stats.timesheetCount > 0) ||
      (this.stats?.resignationCount && this.stats.resignationCount > 0)
    );
  }

  get pendingCategories(): { key: string; label: string; count: number }[] {
    return [
      { key: 'Leave', label: 'Leave Requests', count: this.stats?.leaveCount || 0 },
      { key: 'WFH', label: 'Work From Home', count: this.stats?.wfhCount || 0 },
      { key: 'Remote', label: 'Remote Login', count: this.stats?.remoteCount || 0 },
      { key: 'Attendance', label: 'Attendance Regularization', count: this.stats?.attendanceCount || 0 },
      { key: 'CompOff', label: 'Comp Off', count: this.stats?.compOffCount || 0 },
      { key: 'Timesheet', label: 'Timesheet Requests', count: this.stats?.timesheetCount || 0 },
      { key: 'Resignation', label: 'Exit Request', count: this.stats?.resignationCount || 0 }
    ];
  }

  getEmptyTitle(): string {
    if (this.searchQuery) {
      return 'No matching requests found';
    }
    if (this.selectedTab === 'Archived') {
      return 'No archived requests found';
    }
    if (this.selectedTab === 'Rejected') {
      return 'No rejected requests found';
    }
    return `No ${this.getTabEmptyTitle()} requests found`;
  }

  getEmptySubMessage(): string {
    if (this.searchQuery) {
      return `No requests matched "${this.searchQuery}". Try a different keyword.`;
    }
    if (this.selectedTab === 'Archived') {
      return 'You have no archived requests in this list.';
    }
    if (this.selectedTab === 'Rejected') {
      return 'You have no rejected requests.';
    }
    return 'You have no pending requests in this list.';
  }

  getDefaultPendingTab(): string {
    return 'All';
  }

  private getStatKeyForTab(tab: string): string {
    switch (tab) {
      case 'Leave': return 'leaveCount';
      case 'WFH': return 'wfhCount';
      case 'Remote': return 'remoteCount';
      case 'Attendance': return 'attendanceCount';
      case 'CompOff': return 'compOffCount';
      case 'Timesheet': return 'timesheetCount';
      case 'Resignation': return 'resignationCount';
      default: return '';
    }
  }

  refresh(event: any) {
    this.loadNotifications(event, true);
  }

  loadMore(event: any) {
    if (this.notifications.length >= this.total) {
      event.target.complete();
      return;
    }
    this.page++;
    this.loadNotifications(event);
  }

  MathMin(a: number, b: number): number {
    return Math.min(a, b);
  }

  async approveRequest(notification: InboxNotification) {
    const loading = await this.loadingCtrl.create({
      message: 'Approving request...',
    });
    await loading.present();

    let obs$;
    const isWfhRemote = this.isWfhRemoteRequest(notification);
    const remarks = this.rejectReasonText?.trim() || 'Approved via Inbox';

    if (isWfhRemote || notification.request_type === 'Work From Home' || notification.request_type === 'Remote Login') {
      obs$ = this.leaveRequestService.approveLeave(notification.request_id, remarks);
    } else if (notification.request_type === 'Leave Request') {
      obs$ = this.leaveRequestService.approveLeave(notification.request_id, remarks);
    } else if (notification.request_type === 'Comp Off Request' || notification.request_type === 'Comp Off') {
      obs$ = this.leaveRequestService.approveCompOff(notification.request_id);
    } else if (notification.request_type === 'Timesheet Request') {
      obs$ = this.timesheetService.approveTimesheet(notification.request_id);
    } else if (notification.request_type === 'Resignation Request') {
      obs$ = this.separationService.actionResignation(notification.request_id, {
        action: 'Approve',
        remarks: remarks
      });
    } else if (notification.request_type === 'Attendance Regularization') {
      obs$ = this.inboxService.actionAttendanceRegularization({
        notification_id: notification.notification_id,
        action: 'Approve',
        remarks: remarks
      });
    }

    if (obs$) {
      obs$.subscribe({
        next: () => {
          loading.dismiss();
          this.rejectReasonText = '';
          this.toaster.showSuccess('Request approved successfully');
          this.loadNotifications(null, true);
        },
        error: (err: any) => {
          loading.dismiss();
          console.error('Approval failed', err);
          this.toaster.showError(err.error?.error || 'Failed to approve request');
        }
      });
    } else {
      loading.dismiss();
      this.toaster.showError('Unknown request type');
    }
  }

  async rejectRequest(notification: InboxNotification) {
    if (this.rejectReasonText && this.rejectReasonText.trim() !== '') {
      const reason = this.rejectReasonText.trim();
      this.rejectReasonText = '';
      this.executeRejection(notification, reason);
      return;
    }

    const alert = await this.alertCtrl.create({
      header: 'Reject Request',
      message: 'Please provide a reason for rejection:',
      inputs: [
        {
          name: 'reason',
          type: 'textarea',
          placeholder: 'Rejection reason...',
        }
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Reject',
          handler: (data) => {
            if (!data.reason || data.reason.trim() === '') {
              this.toaster.showWarning('Rejection reason is required');
              return false;
            }
            this.executeRejection(notification, data.reason);
            return true;
          }
        }
      ]
    });

    await alert.present();
  }

  private async executeRejection(notification: InboxNotification, reason: string) {
    const loading = await this.loadingCtrl.create({
      message: 'Rejecting request...',
    });
    await loading.present();

    let obs$;
    const isWfhRemote = this.isWfhRemoteRequest(notification);

    if (isWfhRemote || notification.request_type === 'Work From Home' || notification.request_type === 'Remote Login') {
      obs$ = this.leaveRequestService.rejectLeave(notification.request_id, reason);
    } else if (notification.request_type === 'Leave Request') {
      obs$ = this.leaveRequestService.rejectLeave(notification.request_id, reason);
    } else if (notification.request_type === 'Comp Off Request' || notification.request_type === 'Comp Off') {
      obs$ = this.leaveRequestService.rejectCompOff(notification.request_id, reason);
    } else if (notification.request_type === 'Timesheet Request') {
      obs$ = this.timesheetService.rejectTimesheet(notification.request_id, reason);
    } else if (notification.request_type === 'Resignation Request') {
      obs$ = this.separationService.actionResignation(notification.request_id, {
        action: 'Reject',
        remarks: reason
      });
    } else if (notification.request_type === 'Attendance Regularization') {
      obs$ = this.inboxService.actionAttendanceRegularization({
        notification_id: notification.notification_id,
        action: 'Reject',
        remarks: reason
      });
    }

    if (obs$) {
      obs$.subscribe({
        next: () => {
          loading.dismiss();
          this.rejectReasonText = '';
          this.toaster.showSuccess('Request rejected successfully');
          this.loadNotifications(null, true);
        },
        error: (err: any) => {
          loading.dismiss();
          console.error('Rejection failed', err);
          this.toaster.showError(err.error?.error || 'Failed to reject request');
        }
      });
    } else {
      loading.dismiss();
    }
  }

  async downloadTimesheet(notification: InboxNotification) {
    if (!notification || !notification.request_id) {
      this.toaster.showWarning('No timesheet record found to download');
      return;
    }

    const loading = await this.loadingCtrl.create({
      message: 'Preparing timesheet download...',
    });
    await loading.present();

    this.timesheetService.getTimesheetDetails(notification.request_id).subscribe({
      next: (timesheet: any) => {
        loading.dismiss();
        this.generateTimesheetExcel(timesheet, notification);
      },
      error: (err: any) => {
        loading.dismiss();
        console.warn('Could not fetch server details, generating from notification data', err);
        this.generateTimesheetExcel(null, notification);
      }
    });
  }

  private async generateTimesheetExcel(timesheet: any, notification: InboxNotification) {
    const meta = this.getParsedMetadata(notification.metadata);
    const dateStr = timesheet?.date || meta.date || meta.week_range || notification.created_at;
    let formattedDate = dateStr;
    try {
      const d = new Date(dateStr);
      if (!isNaN(d.getTime())) {
        const day = String(d.getDate()).padStart(2, '0');
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const year = d.getFullYear();
        formattedDate = `${day}-${month}-${year}`;
      }
    } catch { }

    let empDisplayName = timesheet?.FullName ||
      (timesheet?.FirstName ? `${timesheet.FirstName} ${timesheet.LastName || ''}`.trim() : '') ||
      notification.employee_name || 'Employee';
    if (empDisplayName.startsWith('Meerasa ')) {
      empDisplayName = empDisplayName.replace(/^Meerasa\s+/, 'M.');
    }

    const techDisplay = ''; // Empty as of now

    const parseHourSlot = (hourStr: string): { from: string; to: string } => {
      if (!hourStr || typeof hourStr !== 'string') return { from: '-', to: '-' };
      const clean = hourStr.replace(/^[\[\s]+|[\]\s]+$/g, '').trim();
      const parts = clean.split(/\s*[-–—]\s*|\s+to\s+/i);
      if (parts.length >= 2) {
        return { from: parts[0].trim() || '-', to: parts[1].trim() || '-' };
      }
      return { from: clean || '-', to: '-' };
    };

    // Extract hours_breakdown
    let breakdown = timesheet?.hours_breakdown || meta?.hours_breakdown;
    let attempts = 0;
    while (typeof breakdown === 'string' && attempts < 3) {
      attempts++;
      try { breakdown = JSON.parse(breakdown); } catch { breakdown = null; break; }
    }

    const dataItems: { sl: number; task: string; from: string; to: string }[] = [];

    if (Array.isArray(breakdown) && breakdown.length > 0) {
      breakdown.forEach((b: any, index: number) => {
        const timeSlot = parseHourSlot(b.hour || b.time_slot || b.time || '');
        const task = b.task || b.task_description || b.description || '-';
        dataItems.push({
          sl: index + 1,
          task: task,
          from: timeSlot.from,
          to: timeSlot.to
        });
      });
    } else {
      const rawNotes = timesheet?.notes || timesheet?.work_description || '';
      const notesToParse = rawNotes || (notification.description && notification.description.includes('Notes:')
        ? notification.description.split('Notes:')[1].trim()
        : '');

      if (notesToParse && notesToParse.includes('•')) {
        const parts: string[] = notesToParse.split('•').map((p: string) => p.trim()).filter(Boolean);
        parts.forEach((p: string, index: number) => {
          let timeStr = '';
          let taskStr = p;
          const bracketMatch = p.match(/^\[(.*?)\]\s*(.*)$/);
          if (bracketMatch) {
            timeStr = bracketMatch[1];
            taskStr = bracketMatch[2];
          } else {
            const colonMatch = p.match(/^(\d{1,2}:\d{2}(?:\s*[AaPp][Mm])?\s*(?:[-–—]|\bto\b)\s*\d{1,2}:\d{2}(?:\s*[AaPp][Mm])?)\s*[:\-]?\s*(.*)$/i);
            if (colonMatch) {
              timeStr = colonMatch[1];
              taskStr = colonMatch[2];
            }
          }
          const timeSlot = parseHourSlot(timeStr);
          dataItems.push({
            sl: index + 1,
            task: taskStr || '-',
            from: timeSlot.from,
            to: timeSlot.to
          });
        });
      } else {
        dataItems.push({
          sl: 1,
          task: notesToParse || notification.description || 'Timesheet work log',
          from: 'Full Day',
          to: '-'
        });
      }
    }

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Work Report');

    ws.columns = [
      { key: 'colA', width: 14 },
      { key: 'colB', width: 85 },
      { key: 'colC', width: 18 },
      { key: 'colD', width: 18 }
    ];

    const thinBorder: Partial<ExcelJS.Borders> = {
      top: { style: 'thin', color: { argb: 'FF000000' } },
      left: { style: 'thin', color: { argb: 'FF000000' } },
      bottom: { style: 'thin', color: { argb: 'FF000000' } },
      right: { style: 'thin', color: { argb: 'FF000000' } }
    };

    // Row 1: Name and Date
    const r1 = ws.addRow(['Name', empDisplayName, 'Date', formattedDate]);
    r1.getCell(1).font = { bold: true };
    r1.getCell(3).font = { bold: true };

    // Row 2: Technology
    const r2 = ws.addRow(['Technology', techDisplay, '', '']);
    r2.getCell(1).font = { bold: true };

    // Row 3: Duration Header (Merged C3:D3)
    const r3 = ws.addRow(['', '', 'Duration (HH:MI to HH:MI)', '']);
    ws.mergeCells('C3:D3');
    r3.getCell(3).font = { bold: true };
    r3.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };

    // Row 4: Table Headers
    const r4 = ws.addRow(['Sl. No', 'Work Completed', 'From', 'To']);
    r4.eachCell((cell) => {
      cell.font = { bold: true };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    });

    // Row 5+: Data rows
    dataItems.forEach((item) => {
      const row = ws.addRow([item.sl, item.task, item.from, item.to]);
      row.getCell(1).alignment = { horizontal: 'center', vertical: 'top' };
      row.getCell(2).alignment = { horizontal: 'left', vertical: 'top', wrapText: true };
      row.getCell(3).alignment = { horizontal: 'center', vertical: 'top' };
      row.getCell(4).alignment = { horizontal: 'center', vertical: 'top' };
    });

    // Apply borders to all table cells
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      for (let c = 1; c <= 4; c++) {
        row.getCell(c).border = thinBorder;
      }
    }

    const safeEmp = (empDisplayName || 'Employee').trim().replace(/[\/\\:*?"<>|]/g, '');
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${safeEmp}-WorkReport-${formattedDate}.xlsx`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(link.href);
    this.toaster.showSuccess('Timesheet downloaded successfully');
  }

  closePreview = () => {
    this.previewTimesheetData = null;
  };

  async openTimesheetPreview(notification: InboxNotification) {
    const loading = await this.loadingCtrl.create({
      message: 'Loading work logs...',
    });
    await loading.present();

    this.timesheetService.getTimesheetDetails(notification.request_id).subscribe({
      next: (res: any) => {
        loading.dismiss().catch(() => {});
        if (typeof res.hours_breakdown === 'string') {
          try {
            res.hours_breakdown = JSON.parse(res.hours_breakdown);
          } catch (e) {
            res.hours_breakdown = [];
          }
        }
        if (res && !res.FullName && !res.FirstName && notification.employee_name) {
          res.FullName = notification.employee_name;
        }
        this.previewTimesheetData = res;
      },
      error: (err: any) => {
        loading.dismiss().catch(() => {});
        console.error('Failed to load timesheet details', err);
        this.toaster.showError('Failed to load timesheet details');
      }
    });
  }

  navigateToResubmitWorkTrack(n: InboxNotification) {
    if (!n) return;
    const meta = n._parsedMeta || this.getParsedMetadata(n.metadata);
    const date = meta.date || meta.week_range || meta.week_start || (n as any).date || (n.created_at ? n.created_at.substring(0, 10) : '');
    const id = n.request_id;
    this.router.navigate(['/workTrack'], {
      queryParams: {
        date: date,
        id: id,
        action: 'edit'
      }
    });
  }

  triggerUpload() {
    const fileInput = document.getElementById('attendanceFileInput') as HTMLInputElement;
    if (fileInput) {
      fileInput.click();
    }
  }

  async onFileSelected(event: any) {
    const file = event.target.files[0];
    if (!file) return;

    const loading = await this.loadingCtrl.create({
      message: 'Uploading and processing monthly attendance...',
    });
    await loading.present();

    const formData = new FormData();
    formData.append('file', file);

    this.inboxService.uploadMonthlyAttendance(formData).subscribe({
      next: (res: any) => {
        loading.dismiss();
        if (res.success) {
          this.toaster.showSuccess(res.message || 'Monthly attendance uploaded successfully');
          this.loadNotifications(null, true);
        } else {
          this.toaster.showError(res.message || 'Failed to upload attendance');
        }
        event.target.value = '';
      },
      error: (err: any) => {
        loading.dismiss();
        console.error('Attendance upload failed', err);
        const errMsg = err.error?.message || err.error?.error || 'Failed to upload monthly attendance';
        this.toaster.showError(errMsg);
        event.target.value = '';
      }
    });
  }

  async triggerExport() {
    const today = new Date();
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, '0');
    const defaultStart = `${y}-${m}-01`;
    const defaultEnd = today.toISOString().split('T')[0];

    const alert = await this.alertCtrl.create({
      header: 'Export Attendance',
      subHeader: this.isHR ? 'Download attendance report for all employees' : 'Download attendance report for your reporting team',
      inputs: [
        {
          name: 'startDate',
          type: 'date',
          label: 'From Date',
          value: defaultStart
        },
        {
          name: 'endDate',
          type: 'date',
          label: 'To Date',
          value: defaultEnd
        }
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Export',
          handler: (data) => {
            if (!data.startDate || !data.endDate) {
              this.toaster.showError('Both From Date and To Date are required');
              return false;
            }
            if (new Date(data.startDate) > new Date(data.endDate)) {
              this.toaster.showError('From Date cannot be later than To Date');
              return false;
            }
            this.executeExport(data.startDate, data.endDate);
            return true;
          }
        }
      ]
    });
    await alert.present();
  }

  private async executeExport(startDate: string, endDate: string) {
    const loading = await this.loadingCtrl.create({
      message: 'Generating attendance report...',
    });
    await loading.present();

    this.inboxService.exportMonthlyAttendance({ startDate, endDate }).subscribe({
      next: (blob: Blob) => {
        loading.dismiss();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Attendance_Report_${startDate}_to_${endDate}.xlsx`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        this.toaster.showSuccess('Attendance exported successfully');
      },
      error: (err: any) => {
        loading.dismiss();
        console.error('Attendance export failed', err);
        this.toaster.showError('Failed to export attendance report');
      }
    });
  }

  triggerUploadLeaveBalance() {
    const fileInput = document.getElementById('leaveBalanceFileInput') as HTMLInputElement;
    if (fileInput) {
      fileInput.click();
    }
  }

  async onLeaveBalanceFileSelected(event: any) {
    const file = event.target.files[0];
    if (!file) return;

    const loading = await this.loadingCtrl.create({
      message: 'Uploading and processing yearly leave balances...',
    });
    await loading.present();

    const formData = new FormData();
    formData.append('file', file);

    this.inboxService.uploadYearlyLeaveBalances(formData).subscribe({
      next: (res: any) => {
        loading.dismiss();
        if (res.success) {
          this.toaster.showSuccess(res.message || 'Yearly leave balances imported successfully');
          this.loadNotifications(null, true);
        } else {
          this.toaster.showError(res.message || 'Failed to import leave balances');
        }
        event.target.value = '';
      },
      error: (err: any) => {
        loading.dismiss();
        console.error('Leave balance upload failed', err);
        const errMsg = err.error?.message || err.error?.error || 'Failed to upload yearly leave balances';
        this.toaster.showError(errMsg);
        event.target.value = '';
      }
    });
  }

  async exportLeaves() {
    const loading = await this.loadingCtrl.create({
      message: 'Generating yearly leave balances report...',
    });
    await loading.present();

    this.inboxService.exportYearlyLeaveBalances().subscribe({
      next: (blob: Blob) => {
        loading.dismiss();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Yearly_Leave_Balances_${Date.now()}.xlsx`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        this.toaster.showSuccess('Leave balances report exported successfully');
      },
      error: (err: any) => {
        loading.dismiss();
        console.error('Leave balances export failed', err);
        this.toaster.showError('Failed to export yearly leave balances report');
      }
    });
  }

  getSelectedTimesheetDate(): string {
    if (this.selectedNotification) {
      const meta = this.getParsedMetadata(this.selectedNotification.metadata);
      if (meta?.date) return meta.date;
      if (meta?.week_range && !meta.week_range.includes('to')) return meta.week_range;
      if (this.selectedNotification.created_at) {
        return this.selectedNotification.created_at.substring(0, 10);
      }
    }
    const firstTs = this.notifications.find(n => n.request_type === 'Timesheet Request');
    if (firstTs) {
      const meta = this.getParsedMetadata(firstTs.metadata);
      if (meta?.date) return meta.date;
      if (meta?.week_range && !meta.week_range.includes('to')) return meta.week_range;
      if (firstTs.created_at) return firstTs.created_at.substring(0, 10);
    }
    return new Date().toISOString().split('T')[0];
  }

  getTimesheetDateDisplay(n: InboxNotification | null): string {
    if (!n) return this.getSelectedTimesheetDate();
    const meta = this.getParsedMetadata(n.metadata);
    return meta?.date || (meta?.week_range && !meta.week_range.includes('to') ? meta.week_range : '') || n.created_at?.substring(0, 10) || 'Date';
  }

  async downloadTeamTimesheetsForDate(dateOrNotification?: any) {
    let targetDate = '';
    if (typeof dateOrNotification === 'string') {
      targetDate = dateOrNotification;
    } else if (dateOrNotification) {
      targetDate = this.getTimesheetDateDisplay(dateOrNotification);
    }
    if (!targetDate || targetDate === 'Date') {
      targetDate = this.getSelectedTimesheetDate();
    }

    const loading = await this.loadingCtrl.create({
      message: `Downloading team timesheets for ${targetDate}...`,
    });
    await loading.present();

    this.inboxService.exportTimesheets({ startDate: targetDate, endDate: targetDate }).subscribe({
      next: (blob: Blob) => {
        loading.dismiss();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Team_Timesheets_${targetDate}.xlsx`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        this.toaster.showSuccess(`Team timesheets for ${targetDate} downloaded successfully`);
      },
      error: (err: any) => {
        loading.dismiss();
        console.warn(`Server export failed for ${targetDate}, falling back to loaded timesheets:`, err);
        this.exportLoadedTeamTimesheets(targetDate);
      }
    });
  }

  async downloadAllTeamTimesheets() {
    const targetDate = this.getSelectedTimesheetDate();

    const alert = await this.alertCtrl.create({
      header: 'Download Team Timesheets',
      subHeader: `Download team timesheets for ${targetDate} or select a date`,
      inputs: [
        {
          name: 'targetDate',
          type: 'date',
          label: 'Selected Date',
          value: targetDate
        }
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: `Download for Selected Date`,
          handler: (data) => {
            if (!data.targetDate) {
              this.toaster.showError('Please select a date');
              return false;
            }
            this.downloadTeamTimesheetsForDate(data.targetDate);
            return true;
          }
        },
        {
          text: 'Date Range...',
          handler: () => {
            this.triggerExportTimesheets(true);
            return true;
          }
        }
      ]
    });
    await alert.present();
  }

  exportLoadedTeamTimesheets(filterDate?: string) {
    let timesheetNotifications = this.notifications.filter(n => n.request_type === 'Timesheet Request');
    if (filterDate) {
      const filtered = timesheetNotifications.filter(n => this.getTimesheetDateDisplay(n) === filterDate);
      if (filtered.length > 0) {
        timesheetNotifications = filtered;
      }
    }

    if (!timesheetNotifications.length) {
      this.toaster.showWarning(`No timesheet requests found for ${filterDate || 'current view'}.`);
      return;
    }

    let rowsHtml = '';
    timesheetNotifications.forEach((n, idx) => {
      const meta = this.getParsedMetadata(n.metadata);
      const dateStr = meta.date || meta.week_range || n.created_at?.substring(0, 10) || '-';
      let formattedDate = dateStr;
      try {
        const d = new Date(dateStr);
        if (!isNaN(d.getTime())) {
          const day = String(d.getDate()).padStart(2, '0');
          const month = String(d.getMonth() + 1).padStart(2, '0');
          const year = d.getFullYear();
          formattedDate = `${day}-${month}-${year}`;
        }
      } catch { }

      const empId = n.employee_number || `EMP-${n.employee_id}`;
      const empName = n.employee_name || 'N/A';
      const dept = n.department_name || 'N/A';
      const manager = n.manager_name || 'N/A';
      const totalHours = meta.total_hours || '0';
      const status = (n.status || 'Pending').toUpperCase();

      let breakdownStr = '';
      const notesToParse = n.description && n.description.includes('Notes:')
        ? n.description.split('Notes:')[1].trim()
        : (n.description || '');

      if (notesToParse && notesToParse.includes('•')) {
        const parts: string[] = notesToParse.split('•').map((p: string) => p.trim()).filter(Boolean);
        breakdownStr = parts.map((p: string, i: number) => `${i + 1}. ${p}`).join('<br/>');
      } else {
        breakdownStr = notesToParse || 'Timesheet work log';
      }

      const rowBg = idx % 2 === 0 ? '#ffffff' : '#f8fafc';
      rowsHtml += `
        <tr style="background-color: ${rowBg};">
          <td style="text-align: center; padding: 6px;">${idx + 1}</td>
          <td style="padding: 6px; font-weight: bold;">${empId}</td>
          <td style="padding: 6px;">${empName}</td>
          <td style="padding: 6px;">${dept}</td>
          <td style="padding: 6px;">${manager}</td>
          <td style="text-align: center; padding: 6px;">${formattedDate}</td>
          <td style="text-align: center; padding: 6px; font-weight: bold;">${totalHours}</td>
          <td style="text-align: center; padding: 6px;">${status}</td>
          <td style="padding: 6px;">${breakdownStr}</td>
        </tr>
      `;
    });

    const fileDate = filterDate || new Date().toISOString().split('T')[0];
    const html = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office"
            xmlns:x="urn:schemas-microsoft-com:office:excel"
            xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
        <!--[if gte mso 9]>
        <xml>
          <x:ExcelWorkbook>
            <x:ExcelWorksheets>
              <x:ExcelWorksheet>
                <x:Name>Team Timesheets</x:Name>
                <x:WorksheetOptions>
                  <x:DisplayGridlines/>
                </x:WorksheetOptions>
              </x:ExcelWorksheet>
            </x:ExcelWorksheets>
          </x:ExcelWorkbook>
        </xml>
        <![endif]-->
        <style>
          table { border-collapse: collapse; width: 100%; font-family: Arial, sans-serif; font-size: 11pt; }
          th { background-color: #1e293b; color: #ffffff; font-weight: bold; padding: 8px; text-align: left; }
          td { border: 1px solid #cbd5e1; vertical-align: top; }
        </style>
      </head>
      <body>
        <h3>Team Timesheets Report - ${fileDate}</h3>
        <table border="1">
          <thead>
            <tr>
              <th style="text-align: center;">S.No</th>
              <th>Employee ID</th>
              <th>Employee Name</th>
              <th>Department</th>
              <th>Reporting Manager</th>
              <th style="text-align: center;">Date</th>
              <th style="text-align: center;">Total Hours</th>
              <th style="text-align: center;">Status</th>
              <th>Work / Tasks Breakdown</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </body>
      </html>
    `;

    const blob = new Blob([html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `Team_Timesheets_${fileDate}.xls`;
    link.click();
    URL.revokeObjectURL(link.href);
    this.toaster.showSuccess(`Team timesheets for ${fileDate} downloaded successfully`);
  }

  async triggerExportTimesheets(showRange: boolean = false) {
    if (!showRange) {
      await this.downloadAllTeamTimesheets();
      return;
    }

    const today = new Date();
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, '0');
    const defaultStart = `${y}-${m}-01`;
    const defaultEnd = today.toISOString().split('T')[0];

    const alert = await this.alertCtrl.create({
      header: 'Download Team Timesheets (Date Range)',
      subHeader: this.isHR ? 'Download timesheets for all employees' : 'Download timesheets for your reporting team',
      inputs: [
        {
          name: 'startDate',
          type: 'date',
          label: 'From Date',
          value: defaultStart
        },
        {
          name: 'endDate',
          type: 'date',
          label: 'To Date',
          value: defaultEnd
        }
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Download (.xlsx)',
          handler: (data) => {
            if (!data.startDate || !data.endDate) {
              this.toaster.showError('Both From Date and To Date are required');
              return false;
            }
            if (new Date(data.startDate) > new Date(data.endDate)) {
              this.toaster.showError('From Date cannot be later than To Date');
              return false;
            }
            this.executeExportTimesheets(data.startDate, data.endDate);
            return true;
          }
        }
      ]
    });
    await alert.present();
  }

  private async executeExportTimesheets(startDate: string, endDate: string) {
    const isSingleDate = startDate === endDate;
    const loading = await this.loadingCtrl.create({
      message: isSingleDate
        ? `Generating team timesheets report for ${startDate}...`
        : `Generating team timesheets report from ${startDate} to ${endDate}...`,
    });
    await loading.present();

    this.inboxService.exportTimesheets({ startDate, endDate }).subscribe({
      next: (blob: Blob) => {
        loading.dismiss();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = isSingleDate ? `Team_Timesheets_${startDate}.xlsx` : `Team_Timesheets_${startDate}_to_${endDate}.xlsx`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        this.toaster.showSuccess(isSingleDate
          ? `Team timesheets for ${startDate} downloaded successfully`
          : 'Team timesheets downloaded successfully');
      },
      error: (err: any) => {
        loading.dismiss();
        console.error('Timesheets export failed', err);
        const msg = err?.error?.error || 'Failed to download employee timesheets';
        this.toaster.showError(msg);
      }
    });
  }

  // ── NEW INBOX UI HELPERS ──

  get filterPills(): { key: string; label: string; count: number | null }[] {
    if (this.isEmployee) {
      return [
        { key: 'Rejected', label: 'Rejected', count: this.rejectedCount || 0 },
        { key: 'Archived', label: 'Archived', count: null }
      ];
    }

    const pills: { key: string; label: string; count: number | null }[] = [
      { key: 'All', label: 'All', count: this.stats?.pending ?? this.total ?? 0 },
      { key: 'Leave', label: 'Leave', count: this.stats?.leaveCount || 0 },
      { key: 'Timesheet', label: 'Timesheet', count: this.stats?.timesheetCount || 0 },
      { key: 'WFH', label: 'WFH', count: this.stats?.wfhCount || 0 },
      { key: 'Attendance', label: 'Regularise', count: this.stats?.attendanceCount || 0 }
    ];

    if ((this.stats?.remoteCount || 0) > 0) {
      pills.push({ key: 'Remote', label: 'Remote', count: this.stats.remoteCount });
    }
    if ((this.stats?.compOffCount || 0) > 0) {
      pills.push({ key: 'CompOff', label: 'Comp Off', count: this.stats.compOffCount });
    }
    if ((this.stats?.resignationCount || 0) > 0) {
      pills.push({ key: 'Resignation', label: 'Exit', count: this.stats.resignationCount });
    }
    pills.push({ key: 'Archived', label: 'Archived', count: null });

    return pills;
  }

  getPendingHeaderSubtitle(): string {
    if (this.isEmployee) {
      return this.selectedTab === 'Archived' ? 'Your archived requests' : `${this.rejectedCount || 0} rejected requests`;
    }
    if (this.selectedTab === 'Archived') {
      return `${this.total || 0} archived requests`;
    }
    const count = this.stats?.pending ?? this.total ?? 0;
    return `${count} request${count === 1 ? '' : 's'} waiting on you`;
  }

  toggleSelection(notificationId: number, event: Event) {
    event.stopPropagation();
    if (this.selectedNotificationIds.has(notificationId)) {
      this.selectedNotificationIds.delete(notificationId);
    } else {
      this.selectedNotificationIds.add(notificationId);
    }
  }

  isSelected(notificationId: number): boolean {
    return this.selectedNotificationIds.has(notificationId);
  }

  markAllAsRead() {
    this.inboxService.markAllAsRead().subscribe({
      next: () => {
        this.notifications.forEach(n => (n.is_read = 1));
        this.toaster.showSuccess('All requests marked as read');
      },
      error: () => {
        this.toaster.showError('Failed to mark requests as read');
      }
    });
  }

  async approveSelected() {
    const checkedItems = this.notifications.filter(
      n => this.selectedNotificationIds.has(n.notification_id) && this.canTakeActionOn(n)
    );

    if (checkedItems.length > 0) {
      const loading = await this.loadingCtrl.create({
        message: `Approving ${checkedItems.length} selected request(s)...`
      });
      await loading.present();

      let completed = 0;
      let failed = 0;

      for (const item of checkedItems) {
        try {
          await new Promise<void>((resolve) => {
            const obs$ = this.buildApproveObservable(item, 'Approved via Inbox');
            if (!obs$) {
              failed++;
              resolve();
              return;
            }
            obs$.subscribe({
              next: () => {
                completed++;
                resolve();
              },
              error: () => {
                failed++;
                resolve();
              }
            });
          });
        } catch {
          failed++;
        }
      }

      loading.dismiss();
      this.selectedNotificationIds.clear();
      if (completed > 0) {
        this.toaster.showSuccess(`Approved ${completed} request${completed === 1 ? '' : 's'}`);
      }
      if (failed > 0) {
        this.toaster.showWarning(`${failed} request${failed === 1 ? '' : 's'} could not be approved`);
      }
      this.loadNotifications(null, true);
      return;
    }

    if (this.selectedNotification && this.canTakeActionOn(this.selectedNotification)) {
      this.approveRequest(this.selectedNotification);
    } else {
      this.toaster.showWarning('Select a pending request to approve');
    }
  }

  private buildApproveObservable(notification: InboxNotification, remarks: string) {
    const isWfhRemote = this.isWfhRemoteRequest(notification);
    if (isWfhRemote || notification.request_type === 'Work From Home' || notification.request_type === 'Remote Login') {
      return this.leaveRequestService.approveLeave(notification.request_id, remarks);
    }
    if (notification.request_type === 'Leave Request') {
      return this.leaveRequestService.approveLeave(notification.request_id, remarks);
    }
    if (notification.request_type === 'Comp Off Request' || notification.request_type === 'Comp Off') {
      return this.leaveRequestService.approveCompOff(notification.request_id);
    }
    if (notification.request_type === 'Timesheet Request') {
      return this.timesheetService.approveTimesheet(notification.request_id);
    }
    if (notification.request_type === 'Resignation Request') {
      return this.separationService.actionResignation(notification.request_id, {
        action: 'Approve',
        remarks
      });
    }
    if (notification.request_type === 'Attendance Regularization') {
      return this.inboxService.actionAttendanceRegularization({
        notification_id: notification.notification_id,
        action: 'Approve',
        remarks
      });
    }
    return null;
  }

  async askForChanges(notification: InboxNotification) {
    const note = this.rejectReasonText?.trim();
    if (note) {
      this.rejectReasonText = '';
      this.executeRejection(notification, `Changes requested: ${note}`);
      return;
    }

    const alert = await this.alertCtrl.create({
      header: 'Ask for changes',
      message: 'Let the employee know what needs to be updated:',
      inputs: [
        {
          name: 'reason',
          type: 'textarea',
          placeholder: 'Describe requested changes...'
        }
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Send',
          handler: (data) => {
            if (!data.reason || data.reason.trim() === '') {
              this.toaster.showWarning('Please enter the requested changes');
              return false;
            }
            this.executeRejection(notification, `Changes requested: ${data.reason.trim()}`);
            return true;
          }
        }
      ]
    });
    await alert.present();
  }

  getCategoryBadgeLabel(n: InboxNotification | null): string {
    if (!n) return '';
    if (this.isWfh(n)) return 'WFH';
    if (this.isRemote(n)) return 'Remote';
    switch (n.request_type) {
      case 'Leave Request':
        return 'Leave';
      case 'Timesheet Request':
        return 'Timesheet';
      case 'Work From Home':
        return 'WFH';
      case 'Remote Login':
        return 'Remote';
      case 'Attendance Regularization':
        return 'Regularise';
      case 'Comp Off Request':
      case 'Comp Off':
        return 'Comp Off';
      case 'Resignation Request':
        return 'Exit';
      default:
        return n.request_type || 'Request';
    }
  }

  getCategoryBadgeClass(n: InboxNotification | null): string {
    if (!n) return 'badge-default';
    if (this.isWfh(n)) return 'badge-wfh';
    if (this.isRemote(n)) return 'badge-remote';
    switch (n.request_type) {
      case 'Leave Request':
        return 'badge-leave';
      case 'Timesheet Request':
        return 'badge-timesheet';
      case 'Work From Home':
        return 'badge-wfh';
      case 'Remote Login':
        return 'badge-remote';
      case 'Attendance Regularization':
        return 'badge-regularise';
      case 'Comp Off Request':
      case 'Comp Off':
        return 'badge-compoff';
      case 'Resignation Request':
        return 'badge-exit';
      default:
        return 'badge-default';
    }
  }

  getAvatarColorClass(n: InboxNotification | null): string {
    if (!n) return 'avatar-leave';
    if (this.isWfh(n)) return 'avatar-wfh';
    if (this.isRemote(n)) return 'avatar-remote';
    switch (n.request_type) {
      case 'Leave Request':
        return 'avatar-leave';
      case 'Timesheet Request':
        return 'avatar-timesheet';
      case 'Work From Home':
        return 'avatar-wfh';
      case 'Remote Login':
        return 'avatar-remote';
      case 'Attendance Regularization':
        return 'avatar-regularise';
      case 'Comp Off Request':
      case 'Comp Off':
        return 'avatar-compoff';
      case 'Resignation Request':
        return 'avatar-exit';
      default:
        return 'avatar-leave';
    }
  }

  getShortTimeAgo(dateStr: string): string {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    if (isNaN(date.getTime())) return '';
    const now = new Date();
    const seconds = Math.floor((now.getTime() - date.getTime()) / 1000);
    if (seconds < 60) return 'Just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} h`;
    const days = Math.floor(hours / 24);
    if (days === 1) return 'Yesterday';
    if (days < 30) return `${days} days`;
    return this.formatShortDate(dateStr);
  }

  formatShortDate(dateStr: string): string {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${d.getDate()} ${months[d.getMonth()]}`;
  }

  formatDateRangeCompact(startStr: string, endStr: string): string {
    if (!startStr) return '';
    if (!endStr || startStr === endStr) return this.formatShortDate(startStr);
    const s = new Date(startStr);
    const e = new Date(endStr);
    if (isNaN(s.getTime()) || isNaN(e.getTime())) return `${startStr} – ${endStr}`;
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    if (s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear()) {
      return `${s.getDate()}–${e.getDate()} ${months[s.getMonth()]}`;
    }
    return `${this.formatShortDate(startStr)} – ${this.formatShortDate(endStr)}`;
  }

  getCompactSummary(n: InboxNotification): string {
    const meta = n._parsedMeta || this.getParsedMetadata(n.metadata);
    if (this.isWfh(n)) {
      const dates = this.getFallbackLeaveDates(n);
      const days = meta.total_days || this.getCalculatedDays(n);
      const range = this.formatDateRangeCompact(dates.start, dates.end);
      return days > 1 ? `Work from home · ${range} (${days} days)` : `Work from home · ${range}`;
    }
    if (this.isRemote(n)) {
      const dates = this.getFallbackLeaveDates(n);
      const range = this.formatDateRangeCompact(dates.start, dates.end);
      return `Remote login · ${range}`;
    }
    if (n.request_type === 'Leave Request') {
      const dates = this.getFallbackLeaveDates(n);
      const days = meta.total_days || this.getCalculatedDays(n);
      const leaveName = n.leave_type_name || 'Leave';
      const range = this.formatDateRangeCompact(dates.start, dates.end);
      return `${leaveName} · ${range} (${days} ${days === 1 ? 'day' : 'days'})`;
    }
    if (n.request_type === 'Timesheet Request') {
      const hours = meta.total_hours || 8;
      const period = meta.week_range || (meta.week_start && meta.week_end ? this.formatDateRangeCompact(meta.week_start, meta.week_end) : this.formatShortDate(meta.date || n.created_at));
      return `Timesheet · ${period} · ${hours}h`;
    }
    if (n.request_type === 'Attendance Regularization') {
      const d = this.getFallbackAttendanceDate(n) || n.created_at;
      return `Missed clock-out · ${this.formatShortDate(d)}`;
    }
    if (n.request_type === 'Comp Off Request' || n.request_type === 'Comp Off') {
      const d = this.getFallbackCompOffDate(n) || n.created_at;
      return `Comp Off · ${this.formatShortDate(d)}`;
    }
    if (n.request_type === 'Resignation Request') {
      const lwd = meta.calculated_last_working_date ? this.formatShortDate(meta.calculated_last_working_date) : 'Pending';
      return `Exit request · LWD ${lwd}`;
    }
    return n.title || n.description || '';
  }

  getDetailSubtitle(n: InboxNotification): string {
    const meta = n._parsedMeta || this.getParsedMetadata(n.metadata);
    const parts: string[] = [];
    const role = (n as any).designation || (n as any).designation_name || meta.designation;
    if (role) parts.push(role);
    if (n.department_name) parts.push(n.department_name);
    if (parts.length === 0 && n.employee_number) parts.push(n.employee_number);
    if (parts.length === 0) parts.push(this.getDisplayRequestType(n));
    return parts.join(' · ');
  }

  getAppliedDateTime(dateStr: string): string {
    if (!dateStr) return '—';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '—';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const hours = String(d.getHours()).padStart(2, '0');
    const mins = String(d.getMinutes()).padStart(2, '0');
    return `${d.getDate()} ${months[d.getMonth()]}, ${hours}:${mins}`;
  }

  getDetailMetaCards(n: InboxNotification): { label: string; value: string }[] {
    const meta = n._parsedMeta || this.getParsedMetadata(n.metadata);
    const applied = this.getAppliedDateTime(n.created_at);

    if (n.request_type === 'Timesheet Request') {
      const hours = meta.total_hours || 8;
      const period = meta.week_range || (meta.week_start && meta.week_end ? this.formatDateRangeCompact(meta.week_start, meta.week_end) : this.formatShortDate(meta.date || n.created_at));
      return [
        { label: 'Hours logged', value: `${hours} hrs` },
        { label: 'Period', value: period || '—' },
        { label: 'Applied', value: applied }
      ];
    }

    if (n.request_type === 'Attendance Regularization' && !this.isWfhRemoteRequest(n)) {
      const date = this.formatShortDate(this.getFallbackAttendanceDate(n) || n.created_at);
      return [
        { label: 'Date', value: date || '—' },
        { label: 'Status', value: n.status || 'Pending' },
        { label: 'Applied', value: applied }
      ];
    }

    if (n.request_type === 'Resignation Request') {
      const lwd = meta.calculated_last_working_date ? this.formatDate(meta.calculated_last_working_date) : 'TBD';
      return [
        { label: 'Last working day', value: lwd },
        { label: 'Status', value: n.status || 'Pending' },
        { label: 'Applied', value: applied }
      ];
    }

    const days = meta.total_days || this.getCalculatedDays(n) || 1;
    const balanceVal = meta.balance_after !== undefined && meta.balance_after !== null
      ? `${meta.balance_after} days`
      : `${days} ${days === 1 ? 'day' : 'days'}`;
    const balanceLabel = meta.balance_after !== undefined && meta.balance_after !== null ? 'Balance after' : 'Duration';

    const teamVal = this.loadingTeammates
      ? 'Checking...'
      : `${this.teammatesOnLeave.length} teammate${this.teammatesOnLeave.length === 1 ? '' : 's'}`;

    return [
      { label: balanceLabel, value: balanceVal },
      { label: 'Team off those days', value: teamVal },
      { label: 'Applied', value: applied }
    ];
  }

  getRequestReason(n: InboxNotification): string {
    const meta = n._parsedMeta || this.getParsedMetadata(n.metadata);
    const reason = meta.reason || meta.notes || meta.work_description || n.description;
    return reason ? String(reason).trim() : 'No additional reason provided.';
  }

  getConflictBannerText(): string {
    if (!this.teammatesOnLeave || this.teammatesOnLeave.length === 0) return '';
    const first = this.teammatesOnLeave[0];
    const dateStr = first.start_date ? ` on ${this.formatShortDate(first.start_date)}` : '';
    if (this.teammatesOnLeave.length === 1) {
      return `${first.employee_name} is also on ${first.leave_type_name || 'leave'}${dateStr}.`;
    }
    return `${first.employee_name} and ${this.teammatesOnLeave.length - 1} other teammate${this.teammatesOnLeave.length - 1 > 1 ? 's' : ''} are also on leave during these dates.`;
  }
}
