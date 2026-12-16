import { Component, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { AlertController } from '@ionic/angular';
import * as XLSX from 'xlsx';
import { forkJoin, of } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { PayrollApiService } from '../../../core/services/payroll-api.service';
import { ToasterService } from '../../../core/services/toaster.service';
import { applyAnnualCtcProfTaxToPreview, applyDojProrationToPreview, enrichPreviewWithExitDates, sortEmployeesById } from '../../../core/utils/payroll-tax.util';

export interface BankSummaryItem {
  name: string;
  amount: number;
  employees: number;
}

export interface EmployeePayoutItem {
  id: number;
  employee_number: string;
  full_name: string;
  department: string;
  designation: string;
  payment_mode: string;
  bank_name: string;
  account_number: string;
  ifsc_code: string;
  net_payable: number;
  payment_status: string;
}

export interface PaymentBatchesData {
  month: string;
  monthLabel: string;
  runId: number | null;
  isPaid: boolean;
  status: string;
  totals: {
    salariesToBePaid: number;
    bankTransfer: number;
    cashPayment: number;
    chequePayment: number;
    totalEmployees: number;
    batchedEmployeesCount: number;
    nonBatchedEmployeesCount: number;
  };
  corporateBank: {
    bankName: string;
    accountNumber: string;
    ifscCode: string;
  };
  batchDetails: {
    title: string;
    subtitle: string;
    totalAmount: number;
    employeesCount: number;
    status: string;
  };
  bankSummary: BankSummaryItem[];
  batchedEmployees: EmployeePayoutItem[];
  nonBatchedEmployees: EmployeePayoutItem[];
}

@Component({
  selector: 'app-payment-preview',
  templateUrl: './payment-preview.page.html',
  styleUrls: ['./payment-preview.page.scss'],
  standalone: false
})
export class PaymentPreviewPage implements OnInit {
  selectedMonth = '2026-08';
  isLoading = false;
  isMarkingPaid = false;
  isDownloading = false;

  // Active view states
  activeBatchId: 'bank-transfer' | 'non-batched' = 'bank-transfer';
  activeSubTab: 'summary' | 'employees' = 'summary';

  // Search & Filter in employees tab
  searchTerm = '';
  selectedBankFilter = 'ALL';

  // API response data
  batchData: PaymentBatchesData | null = null;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private payrollApi: PayrollApiService,
    private toaster: ToasterService,
    private alertCtrl: AlertController
  ) { }

  ngOnInit(): void {
    this.route.queryParams.subscribe(params => {
      if (params['month']) {
        this.selectedMonth = params['month'];
      } else {
        const now = new Date();
        this.selectedMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      }
      this.loadPaymentBatches();
    });
  }

  loadPaymentBatches(): void {
    this.isLoading = true;
    const [year, month] = (this.selectedMonth || '').split('-').map(Number);
    const preview$ = year && month
      ? this.payrollApi.previewPayroll({
        year,
        month,
        page: 1,
        limit: 10000,
        all: true
      } as any).pipe(catchError(() => of(null)))
      : of(null);

    forkJoin({
      batches: this.payrollApi.getPaymentBatches(this.selectedMonth),
      preview: preview$,
      exits: this.payrollApi.getNewJoineesExits(this.selectedMonth).pipe(catchError(() => of(null)))
    }).subscribe({
      next: ({ batches: res, preview, exits }) => {
        this.isLoading = false;
        if (res && res.success && res.data) {
          this.batchData = this.filterPayingEmployees(res.data, preview, exits);
        } else {
          this.toaster.showError('Unable to load payment batches');
        }
      },
      error: (err) => {
        this.isLoading = false;
        console.error('Error fetching payment batches:', err);
        this.toaster.showError(err?.error?.error || 'Failed to load payment preview');
      }
    });
  }

  private filterPayingEmployees(data: PaymentBatchesData, previewRes: any, exitsRes?: any): PaymentBatchesData {
    const rawPreview = previewRes?.data?.detailedPreview;
    const payingEmpNumbers = new Set<string>();

    if (Array.isArray(rawPreview) && rawPreview.length > 0) {
      const [year, month] = (this.selectedMonth || '').split('-').map(Number);
      const enriched = enrichPreviewWithExitDates(rawPreview, exitsRes);
      const previewEmployees = applyAnnualCtcProfTaxToPreview(
        applyDojProrationToPreview(enriched, year, month)
      );
      previewEmployees.forEach((emp: any) => {
        const net = Number(emp.total_net_payout ?? emp.total_net ?? 0);
        const empNo = String(emp.employee_number || '').trim().toUpperCase();
        if (net > 0 && empNo) {
          payingEmpNumbers.add(empNo);
        }
      });
    }

    const isPayingEmployee = (emp: EmployeePayoutItem): boolean => {
      const net = Number(emp.net_payable) || 0;
      const status = (emp.payment_status || '').toUpperCase();
      if (net <= 0 || status === 'ON_HOLD' || status === 'HOLD' || status === 'CANCELLED') {
        return false;
      }
      if (payingEmpNumbers.size > 0) {
        const empNo = String(emp.employee_number || '').trim().toUpperCase();
        return empNo ? payingEmpNumbers.has(empNo) : false;
      }
      return true;
    };

    const batchedEmployees = (data.batchedEmployees || []).filter(isPayingEmployee);
    const nonBatchedEmployees = (data.nonBatchedEmployees || []).filter(isPayingEmployee);

    const bankTransfer = batchedEmployees.reduce((sum, e) => sum + (Number(e.net_payable) || 0), 0);
    const cashPayment = nonBatchedEmployees
      .filter(e => (e.payment_mode || '').toUpperCase().includes('CASH'))
      .reduce((sum, e) => sum + (Number(e.net_payable) || 0), 0);
    const chequePayment = nonBatchedEmployees
      .filter(e => (e.payment_mode || '').toUpperCase().includes('CHEQUE'))
      .reduce((sum, e) => sum + (Number(e.net_payable) || 0), 0);
    const nonBatchedTotal = nonBatchedEmployees.reduce((sum, e) => sum + (Number(e.net_payable) || 0), 0);

    const bankMap = new Map<string, { amount: number; employees: number }>();
    batchedEmployees.forEach(e => {
      const bankName = e.bank_name || 'Other';
      const existing = bankMap.get(bankName) || { amount: 0, employees: 0 };
      existing.amount += Number(e.net_payable) || 0;
      existing.employees += 1;
      bankMap.set(bankName, existing);
    });
    const bankSummary: BankSummaryItem[] = Array.from(bankMap.entries()).map(([name, info]) => ({
      name,
      amount: info.amount,
      employees: info.employees
    }));

    return {
      ...data,
      batchedEmployees,
      nonBatchedEmployees,
      bankSummary,
      totals: {
        ...data.totals,
        salariesToBePaid: bankTransfer + nonBatchedTotal,
        bankTransfer,
        cashPayment,
        chequePayment,
        totalEmployees: batchedEmployees.length + nonBatchedEmployees.length,
        batchedEmployeesCount: batchedEmployees.length,
        nonBatchedEmployeesCount: nonBatchedEmployees.length
      },
      batchDetails: {
        ...data.batchDetails,
        totalAmount: bankTransfer,
        employeesCount: batchedEmployees.length
      }
    };
  }

  selectBatch(batchId: 'bank-transfer' | 'non-batched'): void {
    this.activeBatchId = batchId;
    this.searchTerm = '';
    this.selectedBankFilter = 'ALL';
    if (batchId === 'non-batched') {
      this.activeSubTab = 'employees';
    } else {
      this.activeSubTab = 'summary';
    }
  }

  selectSubTab(tab: 'summary' | 'employees'): void {
    this.activeSubTab = tab;
  }

  closePage(): void {
    this.router.navigate(['/finance/dashboard'], {
      queryParams: { month: this.selectedMonth }
    });
  }

  formatINR(val: number | null | undefined): string {
    if (val === null || val === undefined || isNaN(val)) return '0';
    return Number(val).toLocaleString('en-IN');
  }

  async markAsPaid(): Promise<void> {
    if (!this.batchData) return;
    if (this.batchData.isPaid || this.batchData.status === 'PAID') {
      this.toaster.showInfo('This batch has already been marked as paid.');
      return;
    }

    const alert = await this.alertCtrl.create({
      header: 'Confirm Payment',
      message: `Are you sure you want to mark the payment batch for ${this.batchData.monthLabel} as PAID? This will update the payroll payout status for ${this.batchData.batchDetails?.employeesCount || 0} employees.`,
      buttons: [
        {
          text: 'Cancel',
          role: 'cancel'
        },
        {
          text: 'Mark as Paid',
          handler: () => {
            this.executeMarkPaid();
          }
        }
      ]
    });
    await alert.present();
  }

  private executeMarkPaid(): void {
    this.isMarkingPaid = true;
    this.payrollApi.markPaymentBatchPaid({
      month: this.selectedMonth,
      runId: this.batchData?.runId || undefined
    }).subscribe({
      next: (res) => {
        this.isMarkingPaid = false;
        if (res && res.success) {
          this.toaster.showSuccess('Payment batch marked as PAID successfully.');
          if (this.batchData) {
            this.batchData.isPaid = true;
            this.batchData.status = 'PAID';
            if (this.batchData.batchDetails) {
              this.batchData.batchDetails.status = 'PAID';
            }
            if (this.batchData.batchedEmployees) {
              this.batchData.batchedEmployees.forEach(e => e.payment_status = 'PAID');
            }
          }
        } else {
          this.toaster.showError(res?.error || 'Failed to mark batch as paid.');
        }
      },
      error: (err) => {
        this.isMarkingPaid = false;
        console.error('Error marking batch paid:', err);
        this.toaster.showError(err?.error?.error || 'Failed to mark as paid');
      }
    });
  }

  downloadTransferStatement(format: 'excel' | 'text' | 'pdf' = 'excel', bank?: string): void {
    const sourceList = (!bank && this.activeBatchId === 'non-batched')
      ? (this.batchData?.nonBatchedEmployees || [])
      : (this.batchData?.batchedEmployees || []);

    const filtered = bank
      ? sourceList.filter(e => (e.bank_name || 'Other') === bank)
      : sourceList;
    const employees = sortEmployeesById(filtered);

    if (!employees.length) {
      this.toaster.showWarning(`No paying employees found for ${bank ? bank + ' in ' : ''}${this.selectedMonth}.`);
      return;
    }

    const bankSuffix = bank ? `_${bank.replace(/\s+/g, '_')}` : '';
    const batchSuffix = (!bank && this.activeBatchId === 'non-batched') ? '_Non_Batched' : '';
    const baseFilename = `Transfer_Statement_${this.selectedMonth}${batchSuffix}${bankSuffix}`;
    const totalAmount = employees.reduce((sum, e) => sum + (Number(e.net_payable) || 0), 0);

    if (format === 'excel') {
      const rows: any[] = employees.map(e => ({
        'Employee Number': e.employee_number || '',
        'Employee Name': e.full_name || '',
        'Department': e.department || '',
        'Designation': e.designation || '',
        'Payment Mode': e.payment_mode || '',
        'Bank Name': e.bank_name || '',
        'Account Number': e.account_number || '',
        'IFSC Code': e.ifsc_code || '',
        'Net Payable': Math.round((Number(e.net_payable) || 0) * 100) / 100,
        'Payment Status': e.payment_status || ''
      }));

      rows.push({
        'Employee Number': '',
        'Employee Name': `TOTAL (${employees.length} Employees)`,
        'Department': '',
        'Designation': '',
        'Payment Mode': '',
        'Bank Name': '',
        'Account Number': '',
        'IFSC Code': '',
        'Net Payable': Math.round(totalAmount * 100) / 100,
        'Payment Status': ''
      });

      const ws: XLSX.WorkSheet = XLSX.utils.json_to_sheet(rows);
      ws['!cols'] = Object.keys(rows[0] || {}).map(k => ({ wch: Math.max(k.length, 16) }));
      const wb: XLSX.WorkBook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Transfer Statement');
      XLSX.writeFile(wb, `${baseFilename}.xlsx`);
      this.toaster.showSuccess(`Transfer statement exported for ${employees.length} paying employees.`);
      return;
    }

    if (format === 'text') {
      const headerLines = [
        `TRANSFER STATEMENT - ${this.batchData?.monthLabel || this.selectedMonth}`,
        bank ? `Bank: ${bank}` : `Batch: ${this.activeBatchId === 'non-batched' ? 'Non-Batched Employees' : 'Bank Transfer'}`,
        `Employees: ${employees.length} | Total Amount: INR ${this.formatINR(totalAmount)}`,
        '------------------------------------------------------------------------------------------------------------',
        'EMP NO\tEMP NAME\tBANK NAME\tACCOUNT NUMBER\tIFSC CODE\tNET PAYABLE\tSTATUS'
      ];
      const bodyLines = employees.map(e =>
        [
          e.employee_number || '',
          e.full_name || '',
          e.bank_name || '--',
          e.account_number || '--',
          e.ifsc_code || '--',
          Number(e.net_payable) || 0,
          e.payment_status || ''
        ].join('\t')
      );
      const content = [...headerLines, ...bodyLines, `TOTAL\t\t\t\t\t${totalAmount}\t`].join('\n');
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${baseFilename}.txt`;
      link.click();
      window.URL.revokeObjectURL(url);
      this.toaster.showSuccess(`Transfer statement downloaded for ${employees.length} paying employees.`);
      return;
    }

    // PDF via printable view
    const win = window.open('', '_blank', 'width=1000,height=700');
    if (!win) {
      this.toaster.showWarning('Please allow popups to generate the PDF transfer statement.');
      return;
    }
    const rowsHtml = employees.map((e, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td>${e.employee_number || ''}</td>
        <td>${e.full_name || ''}</td>
        <td>${e.bank_name || '--'}</td>
        <td>${e.account_number || '--'}</td>
        <td>${e.ifsc_code || '--'}</td>
        <td style="text-align:right;font-weight:600;">INR ${this.formatINR(e.net_payable)}</td>
        <td style="text-align:center;">${e.payment_status || ''}</td>
      </tr>
    `).join('');

    win.document.write(`
      <html>
        <head>
          <title>${baseFilename}</title>
          <style>
            body { font-family: Arial, sans-serif; padding: 24px; color: #1e293b; }
            h2 { margin: 0 0 4px 0; }
            .meta { color: #475569; font-size: 13px; margin-bottom: 16px; }
            table { width: 100%; border-collapse: collapse; font-size: 12px; }
            th, td { border: 1px solid #cbd5e1; padding: 8px; text-align: left; }
            th { background: #f1f5f9; font-weight: 700; }
            tfoot td { background: #f8fafc; font-weight: 700; }
          </style>
        </head>
        <body>
          <h2>Transfer Statement - ${this.batchData?.monthLabel || this.selectedMonth}</h2>
          <div class="meta">${bank ? 'Bank: ' + bank + ' | ' : ''}Paying Employees: ${employees.length} | Total: INR ${this.formatINR(totalAmount)}</div>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Employee No</th>
                <th>Employee Name</th>
                <th>Bank Name</th>
                <th>Account Number</th>
                <th>IFSC Code</th>
                <th style="text-align:right;">Net Payable</th>
                <th style="text-align:center;">Status</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
            <tfoot>
              <tr>
                <td colspan="6">Total (${employees.length} Employees)</td>
                <td style="text-align:right;">INR ${this.formatINR(totalAmount)}</td>
                <td></td>
              </tr>
            </tfoot>
          </table>
          <script>window.onload = function() { window.print(); };</script>
        </body>
      </html>
    `);
    win.document.close();
  }

  getFilteredEmployees(): EmployeePayoutItem[] {
    const list = this.activeBatchId === 'bank-transfer'
      ? (this.batchData?.batchedEmployees || [])
      : (this.batchData?.nonBatchedEmployees || []);

    return list.filter(emp => {
      const matchSearch = !this.searchTerm ||
        emp.full_name.toLowerCase().includes(this.searchTerm.toLowerCase()) ||
        emp.employee_number.toLowerCase().includes(this.searchTerm.toLowerCase()) ||
        (emp.bank_name && emp.bank_name.toLowerCase().includes(this.searchTerm.toLowerCase())) ||
        (emp.account_number && emp.account_number.toLowerCase().includes(this.searchTerm.toLowerCase()));

      const matchBank = this.selectedBankFilter === 'ALL' || emp.bank_name === this.selectedBankFilter;

      return matchSearch && matchBank;
    });
  }

  getUniqueBanks(): string[] {
    if (!this.batchData?.batchedEmployees) return [];
    const banks = new Set<string>();
    this.batchData.batchedEmployees.forEach(e => {
      if (e.bank_name) banks.add(e.bank_name);
    });
    return Array.from(banks).sort();
  }
}

