import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  classifyCourse,
  createBlankSubject,
  groupTokensIntoRows,
  joinTokens,
  LocfExtractionError,
  parseLocfPages,
  type ExcludedLocfCourse,
  type LocfExtractionErrorCode,
  type LocfExtractionOutput,
  type PageData,
  type PositionedToken,
} from './locfParserCore';

export {
  classifyCourse,
  createBlankSubject,
  LocfExtractionError,
  parseLocfPages,
  type ExcludedLocfCourse,
  type LocfExtractionErrorCode,
  type LocfExtractionOutput,
  type PageData,
  type PositionedToken,
};

export const MAX_LOCF_PDF_BYTES = 50 * 1024 * 1024; // 50 MB client-side guard

let workerInitialized = false;

function ensurePdfWorkerConfigured(): void {
  if (workerInitialized) return;
  if (typeof pdfWorkerUrl === 'string' && pdfWorkerUrl.trim().length > 0) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }
  workerInitialized = true;
}

function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 5) return false;
  // Scan first 1024 bytes for %PDF- header (PDF spec allows leading whitespace/BOM)
  const scanLimit = Math.min(bytes.byteLength - 4, 1024);
  for (let i = 0; i < scanLimit; i++) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

function classifyPdfJsFailure(err: unknown): LocfExtractionError {
  if (err instanceof LocfExtractionError) return err;
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err || 'Unknown PDF processing error');
  const lower = `${name} ${msg}`.toLowerCase();

  if (
    lower.includes('worker') ||
    lower.includes('dynamically imported module') ||
    lower.includes('pdf.worker')
  ) {
    return new LocfExtractionError(
      'worker_load_failed',
      'The browser PDF processing worker failed to initialize. Reload the page and retry, or check that static .mjs assets are accessible.',
      msg
    );
  }
  if (
    lower.includes('password') ||
    lower.includes('encrypted')
  ) {
    return new LocfExtractionError(
      'corrupt_pdf',
      'This PDF is password-protected or encrypted. Upload an unlocked institutional LOCF PDF.',
      msg
    );
  }
  if (
    lower.includes('invalidpdf') ||
    lower.includes('invalid pdf') ||
    lower.includes('format error') ||
    lower.includes('missingpdf') ||
    lower.includes('bad xref') ||
    lower.includes('corrupt')
  ) {
    return new LocfExtractionError(
      'corrupt_pdf',
      'The selected file is corrupted or is not a valid PDF document. Verify the PDF opens normally and upload again.',
      msg
    );
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror')) {
    return new LocfExtractionError(
      'network_fetch_error',
      'A network or asset fetch error interrupted PDF loading. Upload the LOCF PDF directly from your computer instead of fetching a remote URL.',
      msg
    );
  }
  return new LocfExtractionError(
    'text_extraction_failed',
    `PDF text extraction failed: ${msg}`,
    msg
  );
}

/**
 * Core binary PDF extraction entry point accepting an ArrayBuffer read directly from
 * a user-uploaded File (preferred) or verified PDF response.
 */
export async function extractLocfPdfBuffer(
  arrayBuffer: ArrayBuffer,
  fileName: string,
  fileSize: number,
  academicYear: string,
  uploadedBy: string,
  onProgress?: (currentPage: number, totalPages: number) => void,
  programme = 'B.Pharm',
  regulation = 'PCI 2026'
): Promise<LocfExtractionOutput> {
  if (!arrayBuffer || arrayBuffer.byteLength === 0) {
    throw new LocfExtractionError(
      'file_read_error',
      'The selected PDF file appears to be empty (0 bytes). Select a valid LOCF PDF file.'
    );
  }
  if (arrayBuffer.byteLength > MAX_LOCF_PDF_BYTES) {
    throw new LocfExtractionError(
      'file_too_large',
      `PDF exceeds the maximum supported size of ${Math.round(MAX_LOCF_PDF_BYTES / (1024 * 1024))} MB (${(arrayBuffer.byteLength / (1024 * 1024)).toFixed(1)} MB provided).`
    );
  }

  // Copy into a dedicated Uint8Array so pdf.js worker transfer cannot detach caller buffers
  const bytes = new Uint8Array(arrayBuffer.slice(0));
  if (!hasPdfMagicHeader(bytes)) {
    throw new LocfExtractionError(
      'invalid_file_type',
      'The provided file does not contain a valid PDF header (%PDF-). Ensure you selected a genuine .pdf file and not an HTML page or renamed document.'
    );
  }

  ensurePdfWorkerConfigured();

  const loadingTask = pdfjsLib.getDocument({
    data: bytes,
    useWorkerFetch: false,
  });

  let pdf: pdfjsLib.PDFDocumentProxy;
  try {
    pdf = await loadingTask.promise;
  } catch (err) {
    throw classifyPdfJsFailure(err);
  }

  const totalPages = pdf.numPages;
  const pages: PageData[] = [];

  try {
    for (let p = 1; p <= totalPages; p++) {
      onProgress?.(p, totalPages);
      const page = await pdf.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();

      const tokens: PositionedToken[] = [];
      for (const item of textContent.items) {
        if ('str' in item && item.str.trim()) {
          tokens.push({
            x: Math.round(item.transform[4]),
            y: Math.round(item.transform[5]),
            str: item.str.trim(),
          });
        }
      }

      const rows = groupTokensIntoRows(tokens, 4);
      const pageText = rows.map((r) => joinTokens(r)).join('\n');
      pages.push({ pageNumber: p, width: viewport.width, tokens, text: pageText });
    }
  } catch (err) {
    throw classifyPdfJsFailure(err);
  } finally {
    void loadingTask.destroy().catch(() => undefined);
  }

  return parseLocfPages(pages, {
    fileName,
    fileSize,
    academicYear,
    uploadedBy,
    programme,
    regulation,
  });
}

/**
 * Primary browser extraction entry point: reads local File directly via `file.arrayBuffer()`
 * without ever calling `fetch()` on Blob URLs or external endpoints.
 */
export async function extractLocfPdf(
  file: File,
  academicYear: string,
  uploadedBy: string,
  onProgress?: (currentPage: number, totalPages: number) => void,
  programme = 'B.Pharm',
  regulation = 'PCI 2026'
): Promise<LocfExtractionOutput> {
  const lowerName = file.name.toLowerCase();
  const isPdfMime = file.type === 'application/pdf' || file.type === '';
  if (!lowerName.endsWith('.pdf') && !isPdfMime) {
    throw new LocfExtractionError(
      'invalid_file_type',
      `Unsupported file type "${file.type || file.name}". Upload a valid PDF (.pdf) LOCF document.`
    );
  }
  if (file.size === 0) {
    throw new LocfExtractionError(
      'file_read_error',
      'The selected file is 0 bytes. Choose a complete LOCF PDF file.'
    );
  }
  if (file.size > MAX_LOCF_PDF_BYTES) {
    throw new LocfExtractionError(
      'file_too_large',
      `The selected PDF (${(file.size / (1024 * 1024)).toFixed(1)} MB) exceeds the 50 MB limit.`
    );
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch (err) {
    throw new LocfExtractionError(
      'file_read_error',
      'Unable to read the selected PDF file from your device. Please re-select the file and try again.',
      err instanceof Error ? err.message : String(err)
    );
  }

  return extractLocfPdfBuffer(
    buffer,
    file.name,
    file.size,
    academicYear,
    uploadedBy,
    onProgress,
    programme,
    regulation
  );
}

/**
 * Fetches a hosted/staged institutional PDF URL with strict HTTP status and PDF content-type
 * verification so SPA HTML fallbacks or network errors are reported accurately instead of
 * opaque "Failed to fetch" messages.
 */
export async function fetchInstitutionalLocfPdfBuffer(url: string): Promise<{
  buffer: ArrayBuffer;
  size: number;
}> {
  let response: Response;
  try {
    response = await fetch(url, { cache: 'no-store' });
  } catch (err) {
    throw new LocfExtractionError(
      'network_fetch_error',
      'Unable to reach the staged institutional PDF asset over the network. Upload the LOCF PDF directly from your computer using the file drop zone.',
      err instanceof Error ? err.message : String(err)
    );
  }

  if (!response.ok) {
    throw new LocfExtractionError(
      'network_fetch_error',
      `Staged institutional PDF is not available at ${url} (HTTP ${response.status}). Upload the LOCF PDF directly from your computer instead.`,
      `HTTP ${response.status} ${response.statusText}`
    );
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new LocfExtractionError(
      'network_fetch_error',
      'The hosted URL returned an HTML page instead of a PDF file (the static PDF may not be bundled in this deployment). Upload the LOCF PDF directly from your computer.',
      `content-type=${contentType}`
    );
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await response.arrayBuffer();
  } catch (err) {
    throw new LocfExtractionError(
      'network_fetch_error',
      'Download of the staged institutional PDF was interrupted before completion. Upload the LOCF PDF directly from your computer.',
      err instanceof Error ? err.message : String(err)
    );
  }

  return { buffer, size: buffer.byteLength };
}
