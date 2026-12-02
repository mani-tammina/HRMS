import { Injectable } from '@angular/core';
import { createWorker } from 'tesseract.js';
import * as pdfjsLib from 'pdfjs-dist';
import { DocumentType } from './employee-documents.service';

pdfjsLib.GlobalWorkerOptions.workerSrc = 'assets/pdf.worker.min.mjs';

export interface OcrExtractionResult {
  supported: boolean;
  rawText: string;
  fields: Record<string, string>;
  extractedCount: number;
}

@Injectable({
  providedIn: 'root'
})
export class DocumentOcrService {
  private readonly imageExtensions = ['.png', '.jpg', '.jpeg', '.webp', '.bmp'];

  isImageFile(file: File): boolean {
    if (file.type && file.type.startsWith('image/')) return true;
    const lower = (file.name || '').toLowerCase();
    return this.imageExtensions.some(ext => lower.endsWith(ext));
  }

  isPdfFile(file: File): boolean {
    if (file.type === 'application/pdf') return true;
    return (file.name || '').toLowerCase().endsWith('.pdf');
  }

  async extractDocumentDetails(file: File, docType: DocumentType | null): Promise<OcrExtractionResult> {
    if (this.isImageFile(file)) {
      const rawText = await this.ocrImageSource(file);
      const fields = this.parseTextByDocType(rawText, docType);
      return {
        supported: true,
        rawText,
        fields,
        extractedCount: Object.keys(fields).length
      };
    }

    if (this.isPdfFile(file)) {
      const rawText = await this.extractTextFromPdf(file);
      const fields = this.parseTextByDocType(rawText, docType);
      return {
        supported: true,
        rawText,
        fields,
        extractedCount: Object.keys(fields).length
      };
    }

    return { supported: false, rawText: '', fields: {}, extractedCount: 0 };
  }

  private async ocrImageSource(source: File | HTMLCanvasElement): Promise<string> {
    const worker = await createWorker('eng');
    try {
      const { data } = await worker.recognize(source);
      return data?.text || '';
    } finally {
      await worker.terminate();
    }
  }

  private async extractTextFromPdf(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
    const maxTextPages = Math.min(pdf.numPages, 3);

    // 1. Try extracting embedded digital text first
    let textContent = '';
    for (let pageNum = 1; pageNum <= maxTextPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const content = await page.getTextContent();
      const pageStrings = content.items
        .map((item: any) => ('str' in item ? item.str : ''))
        .filter(Boolean);
      textContent += pageStrings.join(' ') + '\n';
    }

    if (textContent.replace(/\s+/g, '').length >= 30) {
      return textContent;
    }

    // 2. Scanned PDF fallback: render pages 1-2 to canvas and run Tesseract OCR
    const maxOcrPages = Math.min(pdf.numPages, 2);
    let ocrText = '';
    for (let pageNum = 1; pageNum <= maxOcrPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      if (!context) continue;

      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: context, viewport, canvas }).promise;
      ocrText += (await this.ocrImageSource(canvas)) + '\n';
    }

    return ocrText;
  }

  private parseTextByDocType(rawText: string, docType: DocumentType | null): Record<string, string> {
    const lines = rawText
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean);

    const fullText = lines.join('\n');
    const key = `${docType?.code || ''} ${docType?.name || ''}`.toLowerCase();
    const result: Record<string, string> = {};

    const assign = (fieldKey: string, value?: string | null) => {
      const cleaned = (value || '').trim();
      if (cleaned) {
        result[fieldKey] = cleaned;
      }
    };

    if (key.includes('voter')) {
      assign('VOTER ID Number', this.matchFirst(fullText, /\b([A-Z]{3}\s?\d{7})\b/));
      assign('Name', this.extractLabelValue(lines, /(?:elector'?s?\s*name|name)\s*[:\-]?\s*(.*)/i));
      assign("Parent's / Spouse's Name", this.extractLabelValue(lines, /(?:father'?s?|husband'?s?|mother'?s?|spouse|parent)(?:'?s)?\s*(?:name)?\s*[:\-]?\s*(.*)/i));
      assign('Gender', this.extractGender(fullText));
      assign('Date of Birth', this.extractLabeledDate(fullText, /(?:dob|date\s*of\s*birth|birth)\s*[:\-]?\s*([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4})/i) || this.findFirstDate(fullText));
      assign('Address', this.extractAddress(lines));
      assign('Issued On', this.extractLabeledDate(fullText, /(?:issued?\s*(?:on|date)?|date\s*of\s*issue)\s*[:\-]?\s*([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4})/i));
      return result;
    }

    if (key.includes('pan')) {
      assign('PAN Number', this.matchFirst(fullText, /\b([A-Z]{5}\d{4}[A-Z])\b/));
      assign('Name', this.extractLabelValue(lines, /(?:^|\b)name\s*[:\-]?\s*(.*)/i));
      assign("Father's Name", this.extractLabelValue(lines, /father'?s?\s*name\s*[:\-]?\s*(.*)/i));
      assign('Date of Birth', this.extractLabeledDate(fullText, /(?:dob|date\s*of\s*birth)\s*[:\-]?\s*([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4})/i) || this.findFirstDate(fullText));
      return result;
    }

    if (key.includes('aadhar') || key.includes('aadhaar')) {
      assign('Aadhaar Number', this.matchFirst(fullText, /\b(\d{4}\s?\d{4}\s?\d{4})\b/));
      assign('Name', this.extractAadhaarName(lines, fullText));
      assign('Gender', this.extractGender(fullText));
      assign('Date of Birth', this.extractLabeledDate(fullText, /(?:dob|date\s*of\s*birth|yob)\s*[:\-]?\s*([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4})/i) || this.findFirstDate(fullText));
      assign('Address', this.extractAadhaarAddress(lines, fullText));
      return result;
    }

    if (key.includes('driving') || key.includes('license') || key === 'dl') {
      assign('Driving License Number', this.matchFirst(fullText, /\b([A-Z]{2}[-\s]?\d{2}[-\s]?\d{4,11})\b/));
      assign('Name', this.extractLabelValue(lines, /^name\s*[:\-]?\s*(.*)/i));
      assign("Parent's / Spouse's Name", this.extractLabelValue(lines, /(?:s\/w\/d|s\/o|d\/o|w\/o|father|spouse)\s*[:\-]?\s*(.*)/i));
      assign('Date of Birth', this.extractLabeledDate(fullText, /(?:dob|date\s*of\s*birth)\s*[:\-]?\s*([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4})/i));
      assign('Issued On', this.extractLabeledDate(fullText, /(?:issue\s*date|issued\s*on|doi)\s*[:\-]?\s*([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4})/i));
      assign('Valid Till', this.extractLabeledDate(fullText, /(?:valid\s*(?:till|upto|to)|expiry)\s*[:\-]?\s*([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4})/i));
      assign('Address', this.extractAddress(lines));
      return result;
    }

    if (key.includes('passport')) {
      assign('Passport Number', this.matchFirst(fullText, /\b([A-Z]\d{7})\b/));
      assign('Name', this.extractLabelValue(lines, /(?:given\s*name|name|surname)\s*[:\-]?\s*(.*)/i));
      assign('Gender', this.extractGender(fullText));
      assign('Date of Birth', this.extractLabeledDate(fullText, /(?:dob|date\s*of\s*birth)\s*[:\-]?\s*([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4})/i));
      assign('Issued On', this.extractLabeledDate(fullText, /(?:date\s*of\s*issue|issued\s*on)\s*[:\-]?\s*([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4})/i));
      assign('Expiry Date', this.extractLabeledDate(fullText, /(?:date\s*of\s*expiry|expiry)\s*[:\-]?\s*([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{2,4})/i));
      assign('Place of Issue', this.extractLabelValue(lines, /place\s*of\s*issue\s*[:\-]?\s*(.*)/i));
      assign('Address', this.extractAddress(lines));
      return result;
    }

    if (key.includes('degree') || key.includes('certificate') || key.includes('education')) {
      assign('Registration Number', this.extractLabelValue(lines, /(?:reg(?:istration)?|roll|enroll(?:ment)?)\s*(?:no|number|#)?\s*[:\-]?\s*([A-Z0-9\-\/]+)/i));
      assign('Institution / University', this.extractLabelValue(lines, /(?:university|institute|college|board)\s*[:\-]?\s*(.+)/i));
      assign('Issued On', this.findFirstDate(fullText));
      assign('Grade / Percentage', this.matchFirst(fullText, /\b(\d{1,2}(?:\.\d{1,2})?\s*(?:%|cgpa|gpa))\b/i));
      return result;
    }

    assign('Document Number', this.matchFirst(fullText, /(?:no|number|id|ref)\s*[:\-#]?\s*([A-Z0-9\-\/]{5,20})/i));
    assign('Name', this.extractLabelValue(lines, /^name\s*[:\-]?\s*(.+)/i));
    assign('Issued On', this.findFirstDate(fullText));
    return result;
  }

  private extractAadhaarName(lines: string[], fullText: string): string | null {
    const labeled = this.extractLabelValue(lines, /^name\s*[:\-]?\s*(.+)/i);
    if (labeled) return labeled;

    // On e-Aadhaar PDFs, name often appears right before S/O, D/O, W/O, C/O or DOB
    const relMatch = fullText.match(/([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+){1,3})\s+(?:S\/O|D\/O|W\/O|C\/O|DOB|Date of Birth)/);
    if (relMatch?.[1]) return relMatch[1].trim();

    for (let i = 0; i < lines.length; i++) {
      if (/(?:dob|date\s*of\s*birth)/i.test(lines[i]) && i > 0) {
        const candidate = lines[i - 1].replace(/[^a-zA-Z\s\.]/g, '').trim();
        if (candidate.length >= 3 && !/government|india|aadhaar|unique|authority/i.test(candidate)) {
          return candidate;
        }
      }
    }
    return null;
  }

  private extractAadhaarAddress(lines: string[], fullText: string): string | null {
    const labeled = this.extractAddress(lines);
    if (labeled) return labeled;

    const addrMatch = fullText.match(/(?:S\/O|D\/O|W\/O|C\/O)[:\s]+(.{10,180}?\b\d{6}\b)/i);
    return addrMatch?.[1] ? addrMatch[1].replace(/\s+/g, ' ').trim() : null;
  }

  private matchFirst(text: string, regex: RegExp): string | null {
    const match = text.match(regex);
    return match?.[1] ? match[1].trim() : null;
  }

  private extractLabelValue(lines: string[], regex: RegExp): string | null {
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(regex);
      if (match) {
        const val = (match[1] || '').replace(/^[:\-\s]+/, '').trim();
        if (val.length >= 2) return val;
        if (i + 1 < lines.length) return lines[i + 1].trim();
      }
    }
    return null;
  }

  private extractGender(text: string): string | null {
    if (/\bfemale\b/i.test(text)) return 'Female';
    if (/\bmale\b/i.test(text)) return 'Male';
    if (/\b(?:transgender|other)\b/i.test(text)) return 'Other';
    return null;
  }

  private extractAddress(lines: string[]): string | null {
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(/address\s*[:\-]?\s*(.*)/i);
      if (match) {
        const parts = [match[1]?.trim()].filter(Boolean);
        for (let j = i + 1; j < Math.min(i + 3, lines.length); j++) {
          if (/^(?:date|issued|dob|gender|signature)/i.test(lines[j])) break;
          parts.push(lines[j]);
        }
        const joined = parts.join(', ').trim();
        if (joined.length >= 5) return joined;
      }
    }
    return null;
  }

  private extractLabeledDate(text: string, regex: RegExp): string | null {
    const match = text.match(regex);
    return match?.[1] ? this.normalizeDateToISO(match[1]) : null;
  }

  private findFirstDate(text: string): string | null {
    const match = text.match(/\b([0-9]{1,2}[\/\-\.][0-9]{1,2}[\/\-\.][0-9]{4})\b/);
    return match?.[1] ? this.normalizeDateToISO(match[1]) : null;
  }

  private normalizeDateToISO(raw: string): string | null {
    const parts = raw.trim().split(/[\/\-\.]/);
    if (parts.length !== 3) return null;
    const day = parts[0].padStart(2, '0');
    const month = parts[1].padStart(2, '0');
    let year = parts[2];
    if (year.length === 2) {
      year = Number(year) > 30 ? `19${year}` : `20${year}`;
    }
    const d = Number(day);
    const m = Number(month);
    const y = Number(year);
    if (isNaN(d) || isNaN(m) || isNaN(y) || m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) {
      return null;
    }
    return `${year}-${month}-${day}`;
  }
}
