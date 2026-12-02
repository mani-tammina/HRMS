import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';
import { AuthGuard } from './core/guards/auth.guard';
import { RoleGuard } from './core/guards/role.guard';

const routes: Routes = [
  {
    path: '',
    redirectTo: 'login',
    pathMatch: 'full'
  },
  {
    path: 'login',
    loadChildren: () => import('./modules/auth/login/login.module').then(m => m.LoginPageModule)
  },
  {
    path: 'Home',
    loadChildren: () => import('./modules/dashboard/home/home.module').then(m => m.HomePageModule),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['employee', 'manager', 'hr', 'finance', 'networking'] }
  },
  {
    path: 'administration',
    loadChildren: () => import('./modules/administration/administration.module').then(m => m.AdministrationModule),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['admin', 'hr', 'manager'] }
  },
  {
    path: 'biometric',
    loadChildren: () => import('./modules/biometric/biometric.module').then(m => m.BiometricModule),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['admin', 'hr', 'networking'] }
  },
  {
    path: 'admin/master-setup',
    loadChildren: () => import('./modules/administration/master-setup/master-setup.module').then(m => m.MasterSetupPageModule),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['admin', 'hr'] }
  },
  {
    path: 'onboarding',
    loadChildren: () => import('./modules/onboarding/onboarding.module').then(m => m.OnboardingModule),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['admin', 'hr'] }
  },
  {
    // Public candidate verification page (with or without id param)
    path: 'candidate-portal/login/:id',
    loadComponent: () => import('./modules/onboarding/candiate-login/candiate-login.component').then(m => m.CandiateLoginComponent)
  },
  {
    path: 'candidate-portal/login',
    loadComponent: () => import('./modules/onboarding/candiate-login/candiate-login.component').then(m => m.CandiateLoginComponent)
  },
  {
    path: 'candidate-login/:id',
    loadComponent: () => import('./modules/onboarding/candiate-login/candiate-login.component').then(m => m.CandiateLoginComponent)
  },
  {
    path: 'candidate-login',
    loadComponent: () => import('./modules/onboarding/candiate-login/candiate-login.component').then(m => m.CandiateLoginComponent)
  },
  {
    // Public candidate portal
    path: 'candidate-portal/:id',
    loadComponent: () => import('./modules/onboarding/candiate-portal/candiate-portal.component').then(m => m.CandiatePortalComponent)
  },
  {
    path: 'leaves',
    loadChildren: () => import('./modules/attendance/leaves/leaves.module').then(m => m.LeavesPageModule),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['employee', 'manager', 'hr', 'finance', 'networking'] }
  },
  {
    path: 'MyTeam',
    loadChildren: () => import('./modules/employee/my-team/my-team.module').then(m => m.MyTeamPageModule),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['manager', 'hr', 'employee', 'finance', 'networking'] }
  },
  {
    path: 'org-tree',
    loadChildren: () => import('./modules/org-tree/org-tree.module').then(m => m.OrgTreePageModule),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['manager', 'hr', 'employee', 'finance', 'networking'] }
  },
  {
    path: 'workTrack',
    loadChildren: () => import('./modules/attendance/work-track/work-track.module').then(m => m.WorkTrackPageModule),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['employee', 'hr', 'finance', 'networking'] }
  },
  {
    path: 'profile',
    loadChildren: () => import('./modules/employee/profile/profile.module').then(m => m.ProfilePageModule),
    canActivate: [AuthGuard]
  },
  {
    path: 'inbox',
    loadComponent: () => import('./modules/inbox/pages/inbox/inbox.page').then(m => m.InboxPage),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['employee', 'manager', 'hr', 'admin', 'networking'] }
  },
  {
    path: 'Me',
    loadComponent: () => import('./modules/attendance/me/me.page').then(m => m.MePage),
    canActivate: [AuthGuard],
  },
  {
    path: 'Attendance/employee/:id',
    loadComponent: () => import('./modules/attendance/me/me.page').then(m => m.MePage),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['manager', 'hr', 'admin'] }
  },
  {
    path: 'MyPay',
    loadChildren: () => import('./modules/payroll/payslips/payslips.module').then(m => m.PayslipsPageModule),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['employee', 'manager', 'hr', 'finance', 'networking'] }
  },
  {
    path: 'MyTax',
    loadChildren: () => import('./modules/payroll/my-tax/my-tax.module').then(m => m.MyTaxPageModule),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['employee', 'manager', 'hr', 'finance', 'networking'] }
  },
  {
    path: 'finance',
    loadChildren: () => import('./modules/finance/finance.module').then(m => m.FinanceModule),
    canActivate: [AuthGuard, RoleGuard],
    data: { role: ['admin', 'hr', 'finance'] }
  },
  {
    path: '502',
    loadComponent: () => import('./modules/auth/server-error/server-error.page').then(m => m.ServerErrorPage)
  },
  {
    path: 'server-error',
    loadComponent: () => import('./modules/auth/server-error/server-error.page').then(m => m.ServerErrorPage)
  },
  {
    path: '**',
    redirectTo: 'login'
  }
];

@NgModule({
  imports: [
    RouterModule.forRoot(routes)
  ],
  exports: [RouterModule]
})
export class AppRoutingModule { }
