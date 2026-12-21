import { Component, OnInit, OnDestroy, ChangeDetectorRef, HostListener } from '@angular/core';
import { Router, NavigationEnd } from '@angular/router';
import { Subject, takeUntil } from 'rxjs';
import { RouteGuardService } from './core/services/route-guard.service';
import { EmployeeService } from './core/services/employee.service';
import { AuthService } from './core/services/auth.service';
import { CustomIconService } from './core/services/custom-icon.service';
import { MenuController, Platform } from '@ionic/angular';
import { InboxService } from './modules/inbox/services/inbox.service';
import { ProjectService } from './core/services/project.service';
import { SidebarService } from './core/services/sidebar.service';
import { BrandingService } from './core/services/branding.service';
import './core/icons';

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html',
  styleUrls: ['app.component.scss'],
  standalone: false,
})
export class AppComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  showIntro = false;
  fadeOutIntro = false;
  showMenu = false;
  isSidebarOpen = true;
  companyLogoUrl: string = 'assets/tt_blue_logo.png';
  companyName: string = 'Tech Tammina';
  isLoginPage = true;
  isServerErrorPage = false;
  userRole: string | null = null;
  isAdmin = false;
  userDesignation: string | null = null;
  userDepartmentId: number | null = null;
  workTrackDepartmentIds: number[] = [];
  private workTrackConfigLoaded = false;
  currentUrl: string = '';

  public appPages = [
    { title: 'Home', url: '/Home', icon: 'home', roles: ['employee', 'manager', 'hr', 'finance', 'networking'] },
    {
      title: 'Job', icon: 'job', roles: ['employee', 'manager', 'hr', 'finance', 'networking'], isExpanded: false, children: [
        { title: 'Attendance', url: '/Me', icon: 'attendance', roles: ['employee', 'manager', 'hr', 'finance', 'networking'] },
        { title: 'Onboarding', url: '/onboarding', icon: 'onboarding', roles: ['hr'] },
        { title: 'Work Track', url: '/workTrack', icon: 'worktrack', roles: ['employee', 'hr', 'finance', 'networking'] },
        { title: 'Leave', url: '/leaves', icon: 'leave', roles: ['employee', 'manager', 'hr', 'finance', 'networking'] },
        { title: 'Org Tree', url: '/org-tree', icon: 'team', roles: ['employee', 'manager', 'hr', 'finance', 'networking'] }
      ]
    },
    { title: 'Inbox', url: '/inbox', icon: 'inbox-outline', roles: ['manager', 'hr', 'employee', 'networking'] },
    { title: 'My Team', url: '/MyTeam', icon: 'team', roles: ['employee', 'manager', 'hr', 'finance', 'networking'] },
    { title: 'Time Tracking', url: '/administration/time-tracking', icon: 'time-tracking', roles: ['manager', 'hr'] },
    { title: 'Exit Management', url: '/administration/separation', icon: 'leave', roles: ['admin', 'hr', 'manager'] },
    {
      title: 'My Finance', icon: 'finance', roles: ['admin', 'hr', 'employee', 'manager', 'finance', 'networking'], isExpanded: false, children: [
        { title: 'My Pay', url: '/MyPay', icon: 'payslip', roles: ['hr', 'employee', 'manager', 'finance', 'networking'] },
        { title: 'Financial Admin', url: '/finance/admin', icon: 'admin', roles: ['admin', 'finance'] }
      ]
    },
    { title: 'Admin', url: '/administration', icon: 'admin', roles: ['admin', 'hr'], exactMatch: true },
    {
      title: 'Bio-Metric', icon: 'biometric', roles: ['admin', 'hr', 'networking'], isExpanded: false, children: [
        { title: 'Overview', url: '/biometric', icon: 'biometric', roles: ['admin', 'hr', 'networking'] },
        { title: 'Devices', url: '/biometric/devices', icon: 'time-tracking', roles: ['admin', 'hr', 'networking'] },
        { title: 'Employee Mappings', url: '/biometric/mappings', icon: 'team', roles: ['admin', 'hr', 'networking'] },
        { title: 'Raw Punch Logs', url: '/biometric/raw-logs', icon: 'worktrack', roles: ['admin', 'hr', 'networking'] },
        { title: 'Daily Attendance', url: '/biometric/daily-records', icon: 'attendance', roles: ['admin', 'hr', 'networking'] }
      ]
    },

  ];

  unreadInboxCount = 0;

  toggleSidebar(): void {
    this.sidebarService.toggle();
  }

  constructor(
    private router: Router,
    private routeGuardService: RouteGuardService,
    private employeeService: EmployeeService,
    private authService: AuthService,
    private cdr: ChangeDetectorRef,
    private customIconService: CustomIconService,
    private menuController: MenuController,
    private platform: Platform,
    private inboxService: InboxService,
    private projectService: ProjectService,
    private sidebarService: SidebarService,
    private brandingService: BrandingService
  ) {
    this.sidebarService.isOpen$
      .pipe(takeUntil(this.destroy$))
      .subscribe((open) => {
        this.isSidebarOpen = open;
        this.cdr.detectChanges();
      });

    this.brandingService.logoUrl$
      .pipe(takeUntil(this.destroy$))
      .subscribe((url) => {
        if (url) {
          this.companyLogoUrl = url;
          this.cdr.detectChanges();
        }
      });

    this.brandingService.companyName$
      .pipe(takeUntil(this.destroy$))
      .subscribe((name) => {
        if (name) {
          this.companyName = name;
          this.cdr.detectChanges();
        }
      });
    this.projectService.workTrackDepartments$
      .pipe(takeUntil(this.destroy$))
      .subscribe((ids) => {
        if (ids !== null) {
          this.workTrackDepartmentIds = ids;
          this.cdr.detectChanges();
        }
      });

    this.router.events.pipe(takeUntil(this.destroy$)).subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.currentUrl = event.urlAfterRedirects;
        this.isLoginPage = this.currentUrl.includes('/login');
        this.isServerErrorPage = this.currentUrl.startsWith('/502') || this.currentUrl.startsWith('/server-error');
        this.showMenu = !this.isLoginPage && !this.isServerErrorPage;
        this.userRole = this.routeGuardService.userRole;
        this.isAdmin = (this.userRole === 'admin' || this.userRole === 'hr');
        this.fetchProfileInfoIfNeeded();
        this.fetchWorkTrackDepartmentsIfNeeded();
        this.fetchUnreadInboxCount();
        this.cdr.detectChanges();
      }
    });

    this.inboxService.refreshCount$.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.fetchUnreadInboxCount();
    });
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent) {
    if (this.isLoginPage || !this.showMenu) return;

    const target = event.target as HTMLElement;
    this.menuController.isOpen().then((isOpen) => {
      if (isOpen) {
        const menuElement = document.querySelector('ion-menu');
        const menuButtonElement = document.querySelector('ion-menu-button');
        if (
          menuElement &&
          !menuElement.contains(target) &&
          (!menuButtonElement || !menuButtonElement.contains(target))
        ) {
          this.menuController.close();
        }
      }
    });
  }

  ngOnInit(): void {
    // Initial visibility fixes
    document.documentElement.style.opacity = '1';
    document.body.style.opacity = '1';

    // Only show animated intro screen if running in a native mobile application (Capacitor/Cordova)
    if (this.platform.is('hybrid')) {
      this.showIntro = true;

      // Start intro screen timer
      setTimeout(() => {
        this.fadeOutIntro = true;
        setTimeout(() => {
          this.showIntro = false;
          this.cdr.detectChanges();
        }, 600); // match transition duration
        this.cdr.detectChanges();
      }, 2500);
    }
  }

  private fetchProfileInfoIfNeeded() {
    if (!this.isLoginPage && this.routeGuardService.isLoggedIn && !this.userDesignation) {
      this.employeeService.getMyProfile().pipe(takeUntil(this.destroy$)).subscribe({
        next: (emp) => {
          if (emp) {
            this.userDesignation = (emp.designation_name || emp.designation || 'N/A').toLowerCase();
            const deptId = emp.DepartmentId ?? emp.department_id ?? null;
            this.userDepartmentId = deptId !== null ? Number(deptId) : null;
            this.cdr.detectChanges();
          }
        },
        error: (err) => {
          if (err.status === 401) {
            this.logout();
          }
        }
      });
    }
  }

  private fetchWorkTrackDepartmentsIfNeeded() {
    if (!this.isLoginPage && this.routeGuardService.isLoggedIn && !this.workTrackConfigLoaded) {
      this.workTrackConfigLoaded = true;
      this.projectService.getWorkTrackDepartments().pipe(takeUntil(this.destroy$)).subscribe();
    } else if (this.isLoginPage || !this.routeGuardService.isLoggedIn) {
      this.workTrackConfigLoaded = false;
      this.userDesignation = null;
      this.userDepartmentId = null;
    }
  }

  private fetchUnreadInboxCount() {
    if (!this.isLoginPage && this.routeGuardService.isLoggedIn && !this.currentUrl.includes('/inbox')) {
      this.inboxService.getNotifications({ page: 1, limit: 1 }).subscribe({
        next: (res) => {
          if (res && res.success) {
            const role = (this.userRole || '').toLowerCase();
            if (role === 'employee') {
              this.unreadInboxCount = res.stats?.rejected || 0;
            } else {
              this.unreadInboxCount = res.stats?.pending || 0;
            }
            this.cdr.detectChanges();
          }
        },
        error: (err) => {
          console.warn('Could not fetch inbox count:', err);
        }
      });
    } else if (this.isLoginPage || !this.routeGuardService.isLoggedIn) {
      this.unreadInboxCount = 0;
    }
  }

  shouldShowPage(page: any): boolean {
    if (!page.roles) return true;
    const role = this.userRole?.toLowerCase() || '';

    // If page is a parent menu with children, check if any child is visible for current user
    if (page.children && page.children.length > 0) {
      return page.children.some((child: any) => this.shouldShowPage(child));
    }

    // Custom logic for CEO if needed (preserving existing app logic)
    if (['Leave', 'Leaves'].includes(page.title) && this.userDesignation?.includes('ceo')) {
      return false;
    }

    if (page.title === 'Work Track') {
      if (this.userDesignation?.includes('management')) {
        return false;
      }
      if (!this.userDepartmentId || !this.workTrackDepartmentIds.includes(Number(this.userDepartmentId))) {
        return false;
      }
    }

    if (role === 'admin' && ['Onboarding', 'Org Tree', 'Inbox'].includes(page.title)) {
      return false;
    }

    return page.roles.includes(role);
  }

  isSubmenuActive(page: any): boolean {
    if (!page.children) return false;
    return page.children.some((child: any) => {
      if (!child.url) return false;
      return this.currentUrl.toLowerCase().includes(child.url.toLowerCase());
    });
  }

  /**
   * Get custom SVG icon path for a menu item
   */
  getCustomIconPath(iconName: string): string {
    return this.customIconService.getIconPath(iconName);
  }

  toggleSubmenu(page: any) {
    if (page.children) {
      if (!this.isSidebarOpen) {
        this.sidebarService.setOpen(true);
        page.isExpanded = true;
      } else {
        page.isExpanded = !page.isExpanded;
      }
    }
  }

  onSidebarLogoError(event: any) {
    event.target.src = 'assets/tt_blue_logo.png';
  }

  logout() {
    this.authService.logout().subscribe({
      next: () => {
        sessionStorage.clear();
      },
      error: (err) => console.error('Logout failed', err)
    });
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
