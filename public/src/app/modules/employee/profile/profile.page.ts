import { Component, OnInit, OnDestroy, ChangeDetectorRef, ViewChild, ElementRef } from '@angular/core';
import { Subject, forkJoin } from 'rxjs';
import { ActivatedRoute } from '@angular/router';
import { takeUntil, map } from 'rxjs/operators';
import { IonContent, PopoverController, ToastController, LoadingController, ModalController } from '@ionic/angular';
import { EmployeeService } from '../../../core/services/employee.service';
import { environment } from '../../../../environments/environment';
import { SeparationService } from '../../../core/services/separation.service';
import { ResignationFormComponent } from './components/resignation-form/resignation-form.component';
import { ResignationTrackingComponent } from './components/resignation-tracking/resignation-tracking.component';
import { IdCardModalComponent } from './components/id-card-modal/id-card-modal.component';
import { LeaveBalanceModalComponent } from './components/leave-balance-modal/leave-balance-modal.component';
import { RouteGuardService } from '../../../core/services/route-guard.service';

@Component({
  selector: 'app-profile',
  templateUrl: './profile.page.html',
  styleUrls: ['./profile.page.scss'],
  standalone: false,
})
export class ProfilePage implements OnInit, OnDestroy {
  @ViewChild(IonContent, { static: false }) ionContent!: IonContent;
  @ViewChild('tabContentRef', { static: false }) tabContentRef!: ElementRef;
  private destroy$ = new Subject<void>();

  currentEmployee: any;
  selectedSegment = 'about';
  env: string = '';
  myResignation: any = null;
  resSettings: any = null;
  isOwnProfile: boolean = true;

  // Image Upload States
  selectedFile: File | null = null;
  uploadedImageUrl: string | null = null;
  previewImageUrl: string | null = null;
  isUploading: boolean = false;

  /** The logged-in user's own employee ID (not user ID) — used for manager check */
  private myEmployeeId: number | null = null;

  /**
   * Returns true if the current logged-in user can see the restricted tabs
   * (PROFILE, JOB, DOCUMENTS, ASSETS).
   * Allowed when:
   *   1. Viewing own profile
   *   2. Logged-in user is the direct reporting manager of the viewed employee
   *   3. Logged-in user has the 'hr' or 'admin' role
   */
  get canViewPrivateTabs(): boolean {
    if (this.isOwnProfile) return true;

    const userRole = this.routeGuardService.userRole?.toLowerCase() || '';
    if (userRole === 'hr' || userRole === 'admin') return true;

    // Manager check: only allow if this user is the direct reporting manager of the viewed employee
    const reportingManagerId = this.currentEmployee?.reporting_manager_id;
    if (this.myEmployeeId && reportingManagerId &&
      Number(this.myEmployeeId) === Number(reportingManagerId)) {
      return true;
    }

    return false;
  }

  /**
   * Returns true if the current logged-in user can see the Finance tab.
   * Allowed when viewing own profile or when user has hr, admin, or finance role.
   */
  get canViewFinanceTab(): boolean {
    if (this.isOwnProfile) return true;
    const userRole = this.routeGuardService.userRole?.toLowerCase() || '';
    return userRole === 'hr' || userRole === 'admin' || userRole === 'finance';
  }

  /**
   * Returns true only if the viewer has the HR/Admin role OR is the direct reporting manager of the viewed employee.
   */
  get canViewLeaves(): boolean {
    const userRole = this.routeGuardService.userRole?.toLowerCase() || '';
    if (userRole === 'hr' || userRole === 'admin') return true;

    // Manager check: only allow if logged-in user is the direct reporting manager of the viewed employee
    const reportingManagerId = this.currentEmployee?.reporting_manager_id;
    if (this.myEmployeeId && reportingManagerId &&
      Number(this.myEmployeeId) === Number(reportingManagerId)) {
      return true;
    }

    return false;
  }

  /**
   * Returns true only if the viewer is viewing their own profile OR has the HR role.
   */
  get canViewTopActions(): boolean {
    if (this.isOwnProfile) return true;
    const userRole = this.routeGuardService.userRole?.toLowerCase() || '';
    return userRole === 'hr';
  }

  constructor(
    private route: ActivatedRoute,
    private employeeService: EmployeeService,
    private popoverController: PopoverController,
    private toastController: ToastController,
    private loadingController: LoadingController,
    private cdr: ChangeDetectorRef,
    private separationService: SeparationService,
    private modalController: ModalController,
    private routeGuardService: RouteGuardService
  ) { }

  ngOnInit() {
    this.env = environment.apiURL.startsWith('http') ? environment.apiURL : `${environment.apiURL}`;

    this.route.queryParams.pipe(takeUntil(this.destroy$)).subscribe(params => {
      this.loadProfile(params['id']);
    });

    this.loadMyResignation();
    this.loadResSettings();

    // Listen for profile image updates from the service
    this.employeeService.profileImageUpdate$
      .pipe(takeUntil(this.destroy$))
      .subscribe((imagePath) => {
        if (imagePath && this.currentEmployee) {
          this.currentEmployee.profile_image = imagePath;
          this.cdr.detectChanges();
        }
      });
  }

  loadMyResignation() {
    this.separationService.getMyResignation().pipe(takeUntil(this.destroy$)).subscribe({
      next: (res) => {
        this.myResignation = res;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error fetching resignation status:', err);
      }
    });
  }

  loadResSettings() {
    this.separationService.getResignationSettings().subscribe({
      next: (settings) => {
        this.resSettings = settings;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error fetching resignation settings:', err);
      }
    });
  }

  async loadProfile(empId?: string, forceRefresh = false) {
    const loading = await this.loadingController.create({
      message: 'Loading profile...',
      spinner: 'crescent'
    });
    await loading.present();

    const targetId = empId || this.route.snapshot.queryParams['id'];

    this.employeeService.getMyProfile(forceRefresh).subscribe({
      next: (myProfile: any) => {
        const myId = myProfile?.id || myProfile?.data?.id || (Array.isArray(myProfile?.data) ? myProfile?.data[0]?.id : null);
        this.myEmployeeId = myId ? Number(myId) : null;
        this.isOwnProfile = !targetId || Number(targetId) === Number(myId);

        const profileObservable = this.isOwnProfile
          ? this.employeeService.getMyProfile(forceRefresh)
          : forkJoin({
            basic: this.employeeService.getEmployeeById(+targetId),
            details: this.employeeService.getEmployeeDetails(+targetId)
          }).pipe(
            map(({ basic, details }) => {
              const employeeDetails = details?.employee || details;
              return {
                ...basic,
                ...employeeDetails,
                attendance_status: basic?.attendance_status || employeeDetails?.attendance_status || 'Not In Yet',
                AttendanceStatus: basic?.AttendanceStatus || employeeDetails?.AttendanceStatus
              };
            })
          );

        profileObservable.pipe(takeUntil(this.destroy$)).subscribe({
          next: (res: any) => {
            const employeeData = res?.employee || res;
            // Unwrap data if it's wrapped in { data: [...] } or { data: {...} }
            if (employeeData?.data) {
              this.currentEmployee = Array.isArray(employeeData.data) ? employeeData.data[0] : employeeData.data;
            } else {
              this.currentEmployee = employeeData;
            }
            loading.dismiss();
            // If the current segment is a private tab and user has no access, reset to 'about'
            if (!this.canViewPrivateTabs && ['profile', 'job', 'documents', 'assets'].includes(this.selectedSegment)) {
              this.selectedSegment = 'about';
            }
            if (!this.canViewLeaves && this.selectedSegment === 'leaves') {
              this.selectedSegment = 'about';
            }
            if (!this.canViewFinanceTab && this.selectedSegment === 'finance') {
              this.selectedSegment = 'about';
            }
            this.cdr.detectChanges();
          },
          error: () => {
            loading.dismiss();
            this.showToast('Failed to load profile', 'danger');
          }
        });
      },
      error: () => {
        this.isOwnProfile = !targetId;
        const profileObservable = targetId
          ? forkJoin({
            basic: this.employeeService.getEmployeeById(+targetId),
            details: this.employeeService.getEmployeeDetails(+targetId)
          }).pipe(
            map(({ basic, details }) => {
              const employeeDetails = details?.employee || details;
              return {
                ...basic,
                ...employeeDetails,
                attendance_status: basic?.attendance_status || employeeDetails?.attendance_status || 'Not In Yet',
                AttendanceStatus: basic?.AttendanceStatus || employeeDetails?.AttendanceStatus
              };
            })
          )
          : this.employeeService.getMyProfile();

        profileObservable.pipe(takeUntil(this.destroy$)).subscribe({
          next: (res: any) => {
            const employeeData = res?.employee || res;
            if (employeeData?.data) {
              this.currentEmployee = Array.isArray(employeeData.data) ? employeeData.data[0] : employeeData.data;
            } else {
              this.currentEmployee = employeeData;
            }
            loading.dismiss();
            // If the current segment is a private tab and user has no access, reset to 'about'
            if (!this.canViewPrivateTabs && ['profile', 'job', 'documents', 'assets'].includes(this.selectedSegment)) {
              this.selectedSegment = 'about';
            }
            if (!this.canViewLeaves && this.selectedSegment === 'leaves') {
              this.selectedSegment = 'about';
            }
            if (!this.canViewFinanceTab && this.selectedSegment === 'finance') {
              this.selectedSegment = 'about';
            }
            this.cdr.detectChanges();
          },
          error: () => {
            loading.dismiss();
            this.showToast('Failed to load profile', 'danger');
          }
        });
      }
    });
  }

  previousSegment: string = 'about';

  onLeavesSegmentClick(event?: Event) {
    if (event) {
      event.stopPropagation();
      event.preventDefault();
    }
    this.openLeaveBalanceModal();
    // Keep the active segment indicator on the previous non-leaves segment
    setTimeout(() => {
      this.selectedSegment = this.previousSegment || 'about';
      this.cdr.detectChanges();
    }, 50);
  }

  segmentChanged(ev: any) {
    if (ev.detail.value === 'leaves') {
      this.onLeavesSegmentClick();
      return;
    }
    this.selectedSegment = ev.detail.value;
    this.previousSegment = ev.detail.value;
    this.cdr.detectChanges();

    // Scroll to tab content and animate cards
    setTimeout(() => {
      if (this.tabContentRef?.nativeElement) {
        const el = this.tabContentRef.nativeElement as HTMLElement;
        const offsetTop = el.offsetTop;

        if (this.ionContent) {
          this.ionContent.scrollToPoint(0, Math.max(0, offsetTop - 16), 450);
        }

        // Trigger staggered card animation
        const cards = el.querySelectorAll<HTMLElement>('.details-card, .ion-card, ion-card, .content-detail-block');
        cards.forEach((card, i) => {
          card.style.opacity = '0';
          card.style.transform = 'translateY(24px)';
          card.style.transition = 'none';
          requestAnimationFrame(() => {
            setTimeout(() => {
              card.style.transition = `opacity 0.45s ease ${i * 80}ms, transform 0.45s cubic-bezier(0.34,1.56,0.64,1) ${i * 80}ms`;
              card.style.opacity = '1';
              card.style.transform = 'translateY(0)';
            }, 30);
          });
        });
      }
    }, 60);
  }

  onFileSelected(event: any) {
    const file = event.target.files && event.target.files[0];
    if (file) {
      this.selectedFile = file;
      const reader = new FileReader();
      reader.onload = (e) => {
        this.previewImageUrl = e.target?.result as string;
        this.cdr.detectChanges();
      };
      reader.readAsDataURL(file);
    }
  }

  async uploadProfilePic() {
    if (!this.selectedFile) {
      this.showToast('Please select an image first', 'warning');
      return;
    }

    this.isUploading = true;
    this.employeeService.uploadProfileImage(this.selectedFile)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: async (res: any) => {
          this.isUploading = false;
          this.previewImageUrl = null;
          this.selectedFile = null;

          // Close popover if triggered from one
          await this.popoverController.dismiss();
          this.showToast('Profile picture updated successfully', 'success');
          this.cdr.detectChanges();
        },
        error: async (err) => {
          this.isUploading = false;
          await this.popoverController.dismiss();
          this.showToast('Failed to upload profile picture', 'danger');
          console.error('Upload error:', err);
        }
      });
  }

  async showToast(message: string, color: 'success' | 'danger' | 'warning' = 'success') {
    const toast = await this.toastController.create({
      message,
      duration: 2000,
      position: 'bottom',
      color,
      icon: color === 'success' ? 'checkmark-circle' : 'alert-circle'
    });
    await toast.present();
  }

  async onInitiateExit() {
    try {
      await this.popoverController.dismiss();
    } catch (e) { }

    if (this.myResignation && this.myResignation.status !== 'Rejected' && this.myResignation.status !== 'Relieved') {
      this.openTrackingModal();
    } else {
      this.openResignationModal();
    }
  }

  async onMenuAction(actionKey: string) {
    try {
      await this.popoverController.dismiss();
    } catch (e) { }

    if (actionKey === 'id_card') {
      this.openIdCardModal();
      return;
    }

    if (actionKey === 'leaves') {
      this.openLeaveBalanceModal();
      return;
    }

    const actionNames: { [key: string]: string } = {
      'write_note': 'Write Internal Note',
      'request_feedback': 'Request Feedback',
      'disable_login': 'Disable Login',
      'disable_mobile_login': 'Disable Mobile App Login',
      'reset_password': 'Reset Password',
      'pip': 'Add Employee to PIP',
      'badges': 'Rewards & Badges'
    };

    const label = actionNames[actionKey] || actionKey;
    this.showToast(`${label} - Work in progress`, 'warning');
  }

  async openLeaveBalanceModal() {
    if (!this.currentEmployee) return;

    const modal = await this.modalController.create({
      component: LeaveBalanceModalComponent,
      componentProps: {
        currentEmployee: this.currentEmployee
      },
      cssClass: 'leave-balance-modal'
    });

    await modal.present();
  }

  async openIdCardModal() {
    if (!this.currentEmployee) return;

    const modal = await this.modalController.create({
      component: IdCardModalComponent,
      componentProps: {
        currentEmployee: this.currentEmployee
      },
      cssClass: 'id-card-modal'
    });

    await modal.present();
  }

  async openResignationModal() {
    if (!this.currentEmployee) return;

    const modal = await this.modalController.create({
      component: ResignationFormComponent,
      componentProps: {
        currentEmployee: this.currentEmployee
      }
    });

    await modal.present();

    const { data } = await modal.onDidDismiss();
    if (data && data.submitted) {
      this.loadProfile(); // Reload profile to update EmploymentStatus
      this.loadMyResignation(); // Reload resignation request status
    }
  }

  async openTrackingModal() {
    if (!this.myResignation) return;

    const modal = await this.modalController.create({
      component: ResignationTrackingComponent,
      componentProps: {
        resignation: this.myResignation
      }
    });

    await modal.present();

    const { data } = await modal.onDidDismiss();
    if (data && (data.cancelled || data.submitted)) {
      this.loadProfile(); // Reload profile to update EmploymentStatus
      this.loadMyResignation(); // Reload resignation request status
    }
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
