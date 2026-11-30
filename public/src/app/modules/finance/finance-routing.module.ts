import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';

const routes: Routes = [
  {
    path: 'admin',
    loadChildren: () => import('./financial-admin/financial-admin.module').then(m => m.FinancialAdminPageModule)
  },
  {
    path: 'components',
    loadChildren: () => import('./payroll-components/payroll-components.module').then(m => m.PayrollComponentsPageModule)
  },
  {
    path: 'templates',
    loadChildren: () => import('./payroll-templates/payroll-templates.module').then(m => m.PayrollTemplatesPageModule)
  },
  {
    path: 'templates/composition/:id',
    loadChildren: () => import('./payroll-templates/template-composition/template-composition.module').then(m => m.TemplateCompositionPageModule)
  },
  {
    path: 'structure',
    loadChildren: () => import('./payroll-structure/payroll-structure.module').then(m => m.PayrollStructurePageModule)
  },
  {
    path: 'structure/composition/:id',
    loadChildren: () => import('./payroll-structure/structure-composition/structure-composition.module').then(m => m.StructureCompositionPageModule)
  },
  {
    path: 'execution',
    loadChildren: () => import('./payroll-execution/payroll-execution.module').then(m => m.PayrollExecutionPageModule)
  },
  {
    path: 'tax-admin',
    loadChildren: () => import('./tax-admin/tax-admin.module').then(m => m.TaxAdminPageModule)
  },
  {
    path: 'assignment',
    loadChildren: () => import('./payroll-assignment/payroll-assignment.module').then(m => m.PayrollAssignmentPageModule)
  },
  {
    path: 'process',
    loadChildren: () => import('./payroll-process/payroll-process.module').then(m => m.PayrollProcessPageModule)
  },
  {
    path: 'run-payroll/leave-attendance',
    loadChildren: () => import('./leave-attendance-payable/leave-attendance-payable.module').then(m => m.LeaveAttendancePayablePageModule)
  },
  {
    path: 'leave-attendance-payable',
    loadChildren: () => import('./leave-attendance-payable/leave-attendance-payable.module').then(m => m.LeaveAttendancePayablePageModule)
  },
  {
    path: 'run-payroll/new-joinees-exits',
    loadChildren: () => import('./new-joinees-exits/new-joinees-exits.module').then(m => m.NewJoineesExitsPageModule)
  },
  {
    path: 'new-joinees-exits',
    loadChildren: () => import('./new-joinees-exits/new-joinees-exits.module').then(m => m.NewJoineesExitsPageModule)
  },
  {
    path: 'run-payroll/bonus-revisions-overtime',
    loadChildren: () => import('./bonus-revisions-overtime/bonus-revisions-overtime.module').then(m => m.BonusRevisionsOvertimePageModule)
  },
  {
    path: 'bonus-revisions-overtime',
    loadChildren: () => import('./bonus-revisions-overtime/bonus-revisions-overtime.module').then(m => m.BonusRevisionsOvertimePageModule)
  },
  {
    path: 'run-payroll/reimbursement-adhoc-deduction',
    loadChildren: () => import('./reimbursement-adhoc-deduction/reimbursement-adhoc-deduction.module').then(m => m.ReimbursementAdhocDeductionPageModule)
  },
  {
    path: 'reimbursement-adhoc-deduction',
    loadChildren: () => import('./reimbursement-adhoc-deduction/reimbursement-adhoc-deduction.module').then(m => m.ReimbursementAdhocDeductionPageModule)
  },
  {
    path: 'run-payroll/salaries-on-hold-arrears',
    loadChildren: () => import('./salaries-on-hold-arrears/salaries-on-hold-arrears.module').then(m => m.SalariesOnHoldArrearsPageModule)
  },
  {
    path: 'salaries-on-hold-arrears',
    loadChildren: () => import('./salaries-on-hold-arrears/salaries-on-hold-arrears.module').then(m => m.SalariesOnHoldArrearsPageModule)
  },
  {
    path: 'run-payroll/override-pt-esi-tds-lwf',
    loadChildren: () => import('./override-pt-esi-tds-lwf/override-pt-esi-tds-lwf.module').then(m => m.OverridePtEsiTdsLwfPageModule)
  },
  {
    path: 'override-pt-esi-tds-lwf',
    loadChildren: () => import('./override-pt-esi-tds-lwf/override-pt-esi-tds-lwf.module').then(m => m.OverridePtEsiTdsLwfPageModule)
  },
  {
    path: 'dashboard',
    loadChildren: () => import('./payroll-dashboard/payroll-dashboard.module').then(m => m.PayrollDashboardPageModule)
  },
  {
    path: 'run-payroll',
    pathMatch: 'full',
    loadChildren: () => import('./payroll-dashboard/payroll-dashboard.module').then(m => m.PayrollDashboardPageModule)
  },
  {
    path: 'preview-all',
    loadChildren: () => import('./payroll-preview-all/payroll-preview-all.module').then(m => m.PayrollPreviewAllPageModule)
  },
  {
    path: 'payment-preview',
    loadChildren: () => import('./payment-preview/payment-preview.module').then(m => m.PaymentPreviewPageModule)
  }
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule]
})
export class FinanceRoutingModule { }
