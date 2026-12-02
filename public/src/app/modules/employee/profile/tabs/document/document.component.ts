import { Component, Input, OnInit, OnChanges, SimpleChanges, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { IonicModule } from '@ionic/angular';
import { forkJoin, of } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { EmployeeDocumentsService, EmployeeDocument, DocumentType } from 'src/app/core/services/employee-documents.service';
import { DocumentOcrService } from 'src/app/core/services/document-ocr.service';
import { RouteGuardService } from 'src/app/core/services/route-guard.service';
import { ToasterService } from 'src/app/core/services/toaster.service';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';

export interface DocumentDetailField {
  key: string;
  label: string;
  type: 'text' | 'date' | 'select';
  placeholder?: string;
  options?: string[];
}

export interface ParsedDocDetail {
  label: string;
  value: string;
}

const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB

@Component({
  selector: 'app-document-tab',
  templateUrl: './document.component.html',
  styleUrls: ['./document.component.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule, IonicModule]
})
export class DocumentTabComponent implements OnInit, OnChanges {
  @Input() currentEmployee: any;
  @Input() isOwnProfile: boolean = true;

  isLoading = false;
  activeCategory = 'All';
  categories = ['All', 'Identity', 'Payroll', 'Employment', 'Other'];

  groupedDocuments: Record<string, EmployeeDocument[]> = {
    Identity: [],
    Payroll: [],
    Employment: [],
    Other: []
  };

  allDocuments: EmployeeDocument[] = [];
  documentTypes: DocumentType[] = [];
  financialYears: string[] = [];

  // Left-side Upload Drawer state
  showUploadModal = false;
  isSubmittingUpload = false;
  isDocTypeLocked = false;
  selectedUploadDocType: DocumentType | null = null;
  activeDetailFields: DocumentDetailField[] = [];
  uploadDetails: Record<string, string> = {};
  uploadModel = {
    document_type_id: '',
    financial_year: '',
    document_name: '',
    file: null as File | null
  };
  uploadFileName = '';
  uploadFileSize = 0;
  isOcrScanning = false;
  ocrStatusMessage = '';
  ocrStatusType: 'info' | 'success' | 'warning' = 'info';
  private ocrRunId = 0;

  // Replace Modal state
  showReplaceModal = false;
  isSubmittingReplace = false;
  replaceModel = {
    id: 0,
    document_name: '',
    financial_year: '',
    remarks: '',
    file: null as File | null
  };
  replaceFileName = '';
  replaceFileSize = 0;

  // Preview Modal state
  showPreviewModal = false;
  previewTitle = '';
  previewUrl: SafeResourceUrl | null = null;
  isPreviewImage = false;
  createdObjectUrl: string | null = null;

  constructor(
    private docService: EmployeeDocumentsService,
    private ocrService: DocumentOcrService,
    private routeGuardService: RouteGuardService,
    private toaster: ToasterService,
    private sanitizer: DomSanitizer,
    private cdr: ChangeDetectorRef
  ) {
    this.generateFinancialYears();
  }

  get canUploadDocuments(): boolean {
    if (this.isOwnProfile) return true;
    const myId = this.routeGuardService.employeeID;
    if (myId && this.currentEmployee?.id && Number(myId) === Number(this.currentEmployee.id)) {
      return true;
    }
    const role = (this.routeGuardService.userRole || '').toLowerCase();
    return role === 'hr' || role === 'admin';
  }

  ngOnInit() {
    if (this.currentEmployee && this.currentEmployee.id) {
      this.loadEmployeeDocuments();
    }
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['currentEmployee'] && this.currentEmployee && this.currentEmployee.id) {
      this.loadEmployeeDocuments();
    }
  }

  private generateFinancialYears() {
    const currentYear = new Date().getFullYear();
    const years: string[] = [];
    for (let y = currentYear + 1; y >= currentYear - 5; y--) {
      years.push(`${y - 1}-${y}`);
    }
    this.financialYears = years;
  }

  loadEmployeeDocuments() {
    if (!this.currentEmployee || !this.currentEmployee.id) return;
    this.isLoading = true;

    forkJoin({
      docsRes: this.docService.getEmployeeDocuments(this.currentEmployee.id).pipe(
        catchError((err) => {
          console.error('Error fetching documents:', err);
          this.toaster.showError('Failed to load employee documents');
          return of(null);
        })
      ),
      typesRes: this.docService.getDocumentTypes().pipe(
        catchError((err) => {
          console.error('Error fetching document types:', err);
          return of(null);
        })
      )
    }).subscribe({
      next: ({ docsRes, typesRes }) => {
        this.isLoading = false;
        if (docsRes && docsRes.success) {
          this.groupedDocuments = docsRes.grouped || {
            Identity: [],
            Payroll: [],
            Employment: [],
            Other: []
          };
          this.allDocuments = docsRes.documents || [];
        }
        if (typesRes && typesRes.success) {
          this.documentTypes = (typesRes.data || []).filter(t => t.is_active !== 0);
        }
        this.cdr.detectChanges();
      },
      error: () => {
        this.isLoading = false;
      }
    });
  }

  selectCategory(cat: string) {
    this.activeCategory = cat;
  }

  getCategoryCount(cat: string): number {
    if (!this.groupedDocuments || !cat) return 0;
    return this.groupedDocuments[cat] ? this.groupedDocuments[cat].length : 0;
  }

  getFilteredDocuments(): EmployeeDocument[] {
    if (this.activeCategory === 'All') {
      return this.allDocuments;
    }
    return this.groupedDocuments[this.activeCategory] || [];
  }

  getPendingDocumentTypes(): DocumentType[] {
    if (!this.documentTypes || this.documentTypes.length === 0) return [];

    const uploadedTypeIds = new Set(
      this.allDocuments.map(d => Number(d.document_type_id))
    );

    return this.documentTypes
      .filter(t => !uploadedTypeIds.has(Number(t.id)))
      .filter(t => this.activeCategory === 'All' || (t.category || 'Other') === this.activeCategory)
      .sort((a, b) => {
        const reqDiff = (b.is_required ? 1 : 0) - (a.is_required ? 1 : 0);
        if (reqDiff !== 0) return reqDiff;
        return (a.name || '').localeCompare(b.name || '');
      });
  }

  private getFieldsForDocType(docType: DocumentType | null): DocumentDetailField[] {
    const key = `${docType?.code || ''} ${docType?.name || ''}`.toLowerCase();

    if (key.includes('voter')) {
      return [
        { key: 'VOTER ID Number', label: 'VOTER ID Number', type: 'text', placeholder: 'VOTER ID' },
        { key: 'Name', label: 'Name', type: 'text', placeholder: 'Full Name' },
        { key: "Parent's / Spouse's Name", label: "Parent's / Spouse's Name", type: 'text', placeholder: "Enter Parent's / Spouse's Name" },
        { key: 'Gender', label: 'Gender', type: 'select', options: ['Male', 'Female', 'Other'] },
        { key: 'Date of Birth', label: 'Date of Birth', type: 'date', placeholder: 'Date of Birth' },
        { key: 'Address', label: 'Address', type: 'text', placeholder: 'Your complete residential address' },
        { key: 'Issued On', label: 'Issued On', type: 'date', placeholder: 'Issued Date' }
      ];
    }

    if (key.includes('driving') || key.includes('license') || key === 'dl') {
      return [
        { key: 'Driving License Number', label: 'Driving License Number', type: 'text', placeholder: 'DL Number' },
        { key: 'Name', label: 'Name', type: 'text', placeholder: 'Full Name' },
        { key: "Parent's / Spouse's Name", label: "Parent's / Spouse's Name", type: 'text', placeholder: "Enter Parent's / Spouse's Name" },
        { key: 'Date of Birth', label: 'Date of Birth', type: 'date' },
        { key: 'Issued On', label: 'Issued On', type: 'date' },
        { key: 'Valid Till', label: 'Valid Till', type: 'date' },
        { key: 'Address', label: 'Address', type: 'text', placeholder: 'Your complete residential address' }
      ];
    }

    if (key.includes('passport')) {
      return [
        { key: 'Passport Number', label: 'Passport Number', type: 'text', placeholder: 'Passport Number' },
        { key: 'Name', label: 'Name', type: 'text', placeholder: 'Full Name' },
        { key: 'Gender', label: 'Gender', type: 'select', options: ['Male', 'Female', 'Other'] },
        { key: 'Date of Birth', label: 'Date of Birth', type: 'date' },
        { key: 'Issued On', label: 'Issued On', type: 'date' },
        { key: 'Expiry Date', label: 'Expiry Date', type: 'date' },
        { key: 'Place of Issue', label: 'Place of Issue', type: 'text', placeholder: 'City / Country' },
        { key: 'Address', label: 'Address', type: 'text', placeholder: 'Your complete residential address' }
      ];
    }

    if (key.includes('pan')) {
      return [
        { key: 'PAN Number', label: 'PAN Number', type: 'text', placeholder: 'ABCDE1234F' },
        { key: 'Name', label: 'Name', type: 'text', placeholder: 'Full Name' },
        { key: "Father's Name", label: "Father's Name", type: 'text', placeholder: "Enter Father's Name" },
        { key: 'Date of Birth', label: 'Date of Birth', type: 'date' }
      ];
    }

    if (key.includes('aadhar') || key.includes('aadhaar')) {
      return [
        { key: 'Aadhaar Number', label: 'Aadhaar Number', type: 'text', placeholder: 'XXXX XXXX XXXX' },
        { key: 'Name', label: 'Name', type: 'text', placeholder: 'Full Name' },
        { key: 'Gender', label: 'Gender', type: 'select', options: ['Male', 'Female', 'Other'] },
        { key: 'Date of Birth', label: 'Date of Birth', type: 'date' },
        { key: 'Address', label: 'Address', type: 'text', placeholder: 'Your complete residential address' }
      ];
    }

    if (key.includes('degree') || key.includes('certificate') || key.includes('education')) {
      return [
        { key: 'Degree / Certificate', label: 'Degree / Certificate', type: 'text', placeholder: 'e.g. B.Tech Computer Science' },
        { key: 'Institution / University', label: 'Institution / University', type: 'text', placeholder: 'University or Board Name' },
        { key: 'Registration Number', label: 'Registration / Roll Number', type: 'text', placeholder: 'Roll / Registration No.' },
        { key: 'Issued On', label: 'Date of Passing', type: 'date' },
        { key: 'Grade / Percentage', label: 'Grade / Percentage', type: 'text', placeholder: 'e.g. 8.5 CGPA / 82%' }
      ];
    }

    return [
      { key: 'Document Number', label: 'Document / Reference Number', type: 'text', placeholder: 'Enter reference number' },
      { key: 'Name', label: 'Name on Document', type: 'text', placeholder: 'Full Name' },
      { key: 'Issued On', label: 'Issued On', type: 'date' },
      { key: 'Remarks', label: 'Remarks / Notes', type: 'text', placeholder: 'Additional details' }
    ];
  }

  // --- LEFT DRAWER UPLOAD ---
  openUploadModal(docType?: DocumentType) {
    if (!this.canUploadDocuments) return;

    this.selectedUploadDocType = docType || null;
    this.isDocTypeLocked = !!docType;
    this.activeDetailFields = this.getFieldsForDocType(this.selectedUploadDocType);
    this.uploadDetails = {};
    this.uploadModel = {
      document_type_id: docType ? String(docType.id) : '',
      financial_year: '',
      document_name: docType ? docType.name : '',
      file: null
    };
    this.uploadFileName = '';
    this.uploadFileSize = 0;
    this.isOcrScanning = false;
    this.ocrStatusMessage = '';
    this.ocrRunId++;
    this.showUploadModal = true;
  }

  closeUploadModal() {
    this.showUploadModal = false;
    this.selectedUploadDocType = null;
    this.isDocTypeLocked = false;
    this.isOcrScanning = false;
    this.ocrStatusMessage = '';
    this.ocrRunId++;
  }

  onDocTypeChange(typeId: string) {
    const matched = this.documentTypes.find(t => String(t.id) === String(typeId)) || null;
    this.selectedUploadDocType = matched;
    this.activeDetailFields = this.getFieldsForDocType(matched);
    this.uploadDetails = {};
    if (matched) {
      this.uploadModel.document_name = matched.name;
    }
    if (this.uploadModel.file) {
      this.runOcrExtraction(this.uploadModel.file);
    }
  }

  onUploadFileSelected(event: any) {
    const file: File | undefined = event?.target?.files?.[0];
    if (event?.target) {
      event.target.value = '';
    }
    if (!file) return;

    if (file.size > MAX_FILE_SIZE_BYTES) {
      this.toaster.showError('File size exceeds the 20 MB limit');
      return;
    }

    this.uploadModel.file = file;
    this.uploadFileName = file.name;
    this.uploadFileSize = file.size;
    this.cdr.detectChanges();
    this.runOcrExtraction(file);
  }

  async runOcrExtraction(file: File) {
    const currentRun = ++this.ocrRunId;
    this.isOcrScanning = true;
    this.ocrStatusType = 'info';
    this.ocrStatusMessage = 'Scanning document with OCR to auto-fill details...';
    this.cdr.detectChanges();

    try {
      const res = await this.ocrService.extractDocumentDetails(file, this.selectedUploadDocType);
      if (currentRun !== this.ocrRunId) return;

      this.isOcrScanning = false;

      if (!res.supported) {
        this.ocrStatusType = 'warning';
        this.ocrStatusMessage = 'OCR auto-fill supports image (.png, .jpg, .jpeg) and PDF (.pdf) files. Please enter details manually.';
        this.cdr.detectChanges();
        return;
      }

      let filledCount = 0;
      const updatedDetails = { ...this.uploadDetails };
      for (const field of this.activeDetailFields) {
        const extractedVal = res.fields[field.key];
        if (extractedVal) {
          updatedDetails[field.key] = extractedVal;
          filledCount++;
        }
      }
      this.uploadDetails = updatedDetails;

      if (filledCount > 0) {
        this.ocrStatusType = 'success';
        this.ocrStatusMessage = `OCR auto-filled ${filledCount} ${filledCount === 1 ? 'field' : 'fields'}. Please review and edit if needed.`;
      } else {
        this.ocrStatusType = 'warning';
        this.ocrStatusMessage = 'No fields could be auto-detected from this image. Please fill in the details manually.';
      }
      this.cdr.detectChanges();
    } catch (err) {
      if (currentRun !== this.ocrRunId) return;
      this.isOcrScanning = false;
      this.ocrStatusType = 'warning';
      this.ocrStatusMessage = 'OCR scan failed. Please enter document details manually.';
      this.cdr.detectChanges();
      console.error('OCR extraction failed:', err);
    }
  }

  submitUpload() {
    if (!this.currentEmployee?.id) return;
    if (!this.uploadModel.document_type_id || !this.uploadModel.file) {
      this.toaster.showError('Please select a document type and upload a file');
      return;
    }

    const filledDetails: Record<string, string> = {};
    for (const field of this.activeDetailFields) {
      const val = (this.uploadDetails[field.key] || '').trim();
      if (val) {
        filledDetails[field.key] = val;
      }
    }

    const formData = new FormData();
    formData.append('employee_id', String(this.currentEmployee.id));
    formData.append('document_type_id', String(this.uploadModel.document_type_id));
    if (this.uploadModel.financial_year) {
      formData.append('financial_year', this.uploadModel.financial_year);
    }
    const title = this.uploadModel.document_name?.trim() || this.selectedUploadDocType?.name || '';
    if (title) {
      formData.append('document_name', title);
    }
    if (Object.keys(filledDetails).length > 0) {
      formData.append('remarks', JSON.stringify(filledDetails));
    }
    formData.append('file', this.uploadModel.file);

    this.isSubmittingUpload = true;
    this.docService.uploadDocument(formData).subscribe({
      next: (res) => {
        this.isSubmittingUpload = false;
        if (res && res.success) {
          this.toaster.showSuccess('Document uploaded successfully');
          this.closeUploadModal();
          this.loadEmployeeDocuments();
        } else {
          this.toaster.showError(res?.message || 'Failed to upload document');
        }
      },
      error: (err) => {
        this.isSubmittingUpload = false;
        console.error('Document upload failed:', err);
        const errMsg = err.error?.error || err.error?.message || 'Failed to upload document';
        this.toaster.showError(errMsg);
      }
    });
  }

  /**
   * Parses structured document details stored in remarks JSON, or returns empty array for plain text notes.
   */
  getParsedDocDetails(doc: EmployeeDocument): ParsedDocDetail[] {
    if (!doc?.remarks) return [];
    const trimmed = doc.remarks.trim();
    if (!trimmed.startsWith('{')) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return Object.entries(parsed)
          .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
          .map(([label, value]) => ({ label, value: String(value) }));
      }
    } catch {
      return [];
    }
    return [];
  }

  getPlainRemarks(doc: EmployeeDocument): string {
    if (!doc?.remarks) return '';
    return doc.remarks.trim().startsWith('{') ? '' : doc.remarks;
  }

  // --- REPLACE / RE-UPLOAD MODAL ---
  openReplaceModal(doc: EmployeeDocument) {
    if (!this.canUploadDocuments) return;
    this.replaceModel = {
      id: doc.id,
      document_name: doc.document_name || '',
      financial_year: doc.financial_year || '',
      remarks: doc.remarks || '',
      file: null
    };
    this.replaceFileName = '';
    this.replaceFileSize = 0;
    this.showReplaceModal = true;
  }

  closeReplaceModal() {
    this.showReplaceModal = false;
  }

  onReplaceFileSelected(event: any) {
    const file: File | undefined = event?.target?.files?.[0];
    if (!file) return;

    if (file.size > MAX_FILE_SIZE_BYTES) {
      this.toaster.showError('File size exceeds the 20 MB limit');
      return;
    }

    this.replaceModel.file = file;
    this.replaceFileName = file.name;
    this.replaceFileSize = file.size;
  }

  submitReplace() {
    if (!this.replaceModel.file && !this.replaceModel.document_name?.trim()) {
      this.toaster.showError('Please select a new file or update document details');
      return;
    }

    const formData = new FormData();
    if (this.replaceModel.document_name?.trim()) {
      formData.append('document_name', this.replaceModel.document_name.trim());
    }
    if (this.replaceModel.financial_year) {
      formData.append('financial_year', this.replaceModel.financial_year);
    }
    if (this.replaceModel.remarks?.trim()) {
      formData.append('remarks', this.replaceModel.remarks.trim());
    }
    if (this.replaceModel.file) {
      formData.append('file', this.replaceModel.file);
    }

    this.isSubmittingReplace = true;
    this.docService.updateDocument(this.replaceModel.id, formData).subscribe({
      next: (res) => {
        this.isSubmittingReplace = false;
        if (res && res.success) {
          this.toaster.showSuccess('Document updated successfully');
          this.closeReplaceModal();
          this.loadEmployeeDocuments();
        } else {
          this.toaster.showError(res?.message || 'Failed to update document');
        }
      },
      error: (err) => {
        this.isSubmittingReplace = false;
        console.error('Document update failed:', err);
        const errMsg = err.error?.error || err.error?.message || 'Failed to update document';
        this.toaster.showError(errMsg);
      }
    });
  }

  formatFileSize(bytes: number): string {
    if (!bytes || isNaN(bytes)) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }

  previewDocument(doc: EmployeeDocument) {
    this.previewTitle = doc.document_name || doc.original_file_name;
    this.isPreviewImage = doc.mime_type ? doc.mime_type.startsWith('image/') : false;

    this.docService.previewDocumentBlob(doc.id).subscribe({
      next: (blob: Blob) => {
        if (this.createdObjectUrl) {
          URL.revokeObjectURL(this.createdObjectUrl);
        }
        this.createdObjectUrl = URL.createObjectURL(blob);
        this.previewUrl = this.sanitizer.bypassSecurityTrustResourceUrl(this.createdObjectUrl);
        this.showPreviewModal = true;
      },
      error: (err) => {
        console.warn('Blob preview failed, falling back to URL:', err);
        const rawUrl = this.docService.getPreviewUrl(doc.id);
        this.previewUrl = this.sanitizer.bypassSecurityTrustResourceUrl(rawUrl);
        this.showPreviewModal = true;
      }
    });
  }

  closePreviewModal() {
    this.showPreviewModal = false;
    this.previewUrl = null;
    if (this.createdObjectUrl) {
      URL.revokeObjectURL(this.createdObjectUrl);
      this.createdObjectUrl = null;
    }
  }

  downloadDocument(doc: EmployeeDocument) {
    this.docService.downloadDocumentBlob(doc.id).subscribe({
      next: (blob: Blob) => {
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = doc.original_file_name || doc.document_name || 'document.pdf';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      },
      error: (err) => {
        console.warn('Blob download failed, falling back to direct URL:', err);
        const downloadUrl = this.docService.getDownloadUrl(doc.id);
        window.open(downloadUrl, '_blank');
      }
    });
  }

  getCategoryIcon(cat?: string): string {
    switch (cat) {
      case 'Identity': return 'card-outline';
      case 'Payroll': return 'cash-outline';
      case 'Employment': return 'briefcase-outline';
      default: return 'folder-open-outline';
    }
  }

  getFileIcon(mimeType?: string): string {
    if (!mimeType) return 'document-text-outline';
    if (mimeType.includes('pdf')) return 'document-attach-outline';
    if (mimeType.includes('image')) return 'image-outline';
    return 'document-text-outline';
  }
}
