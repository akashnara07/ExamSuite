import ExcelJS from 'exceljs';
import type {
  AllocationDraft,
  AllocationDraftEntry,
  AuthUser,
  CurriculumSubjectMapping,
  FacultyProfile,
  Subject,
  SubjectActivation,
  SubjectAllocation,
} from '../types/exam';
import {
  buildDeterministicFacultyUid,
  classifyAllocationRecordEligibility,
  classifyAllocationSubjectEligibility,
  facultyIdKey,
  findFacultyProfileMatch,
  isEligibleTheorySubject,
  isValidFacultyId,
  normalizeFacultyId,
  type AllocationSubjectEligibilityResult,
  type ResolvedAllocationContext,
} from './allocationLogic';
import { isSubjectActiveForExamContext } from './subjectRegistry';
import { generateId } from './db';

/**
 * Raw institutional import JSON schema (`ExamSuite_Faculty_Import_Data_CLEANED.json`).
 * Loaded on demand only during Admin import workflows — never used as a runtime data source.
 */
export interface RawFacultyMasterImportRecord {
  faculty_id: string;
  username: string;
  faculty_name: string;
  designation: string;
  official_email: string;
  department: string;
  source_sheet?: string;
}

export interface RawFacultyAllocationImportRecord {
  source_sheet?: string;
  course_code: string;
  course_name: string;
  department: string;
  programme?: string;
  regulation?: string;
  academic_year?: string;
  batch?: string;
  year?: number | string;
  semester?: number | string;
  faculty_name_source: string;
  faculty_email_source: string;
  allocation_status: string;
  matched_faculty_id: string;
  matched_faculty_name: string;
  matched_official_email: string;
  match_status: string;
}

export interface InstitutionalImportJson {
  source_files?: string[];
  notes?: string[];
  faculty_master: RawFacultyMasterImportRecord[];
  faculty_allocations: RawFacultyAllocationImportRecord[];
}

export interface StagedImportBundle {
  loadedFrom: string;
  jsonData: InstitutionalImportJson;
  facultyMasterCsvText: string | null;
  facultyAllocationCsvText: string | null;
  allocationReviewCsvText: string | null;
  loadedFiles: string[];
  missingOptionalFiles: string[];
}

export interface CrossValidationCheckItem {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface ImportCrossValidationReport {
  overallValid: boolean;
  jsonFacultyCount: number;
  csvFacultyCount: number | null;
  jsonAllocationCount: number;
  csvAllocationCount: number | null;
  jsonReviewCount: number;
  csvReviewCount: number | null;
  notAllocatedCount: number;
  matchedAllocationCount: number;
  checks: CrossValidationCheckItem[];
  discrepancies: string[];
}

export type FacultyImportAction = 'new' | 'update' | 'skip_unchanged' | 'error';

export interface FacultyImportPreviewRow {
  rowIndex: number;
  facultyId: string;
  username: string;
  fullName: string;
  email: string;
  rawEmail: string;
  secondaryEmails: string[];
  department: string;
  designation: string;
  sourceSheet: string;
  action: FacultyImportAction;
  existingProfileId: string | null;
  changedFields: string[];
  warnings: string[];
  errors: string[];
}

export interface FacultyMasterImportPreview {
  rows: FacultyImportPreviewRow[];
  totalCount: number;
  newCount: number;
  updateCount: number;
  skippedCount: number;
  errorCount: number;
  warningCount: number;
}

export interface FacultyImportOutcome {
  executedAt: string;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  reviewCount: number;
  writtenProfiles: FacultyProfile[];
}

export type AllocationSourceCategory = 'matched' | 'review_required' | 'not_allocated';

export type AllocationImportCurriculumStatus =
  | 'automatically_matched'
  | 'manually_mapped'
  | 'requires_curriculum_entry'
  | 'ambiguous_context'
  | 'excluded_practical'
  | 'excluded_research_project'
  | 'excluded_non_theory';

export interface AllocationImportPreviewRow {
  rowKey: string;
  rowIndex: number;
  sourceSheet: string;
  courseCode: string;
  normalizedCourseCode: string;
  compactCourseCode: string;
  courseName: string;
  department: string;
  /** Optional academic context columns supplied in Excel/CSV/JSON */
  sourceProgramme: string;
  sourceRegulation: string;
  sourceAcademicYear: string;
  sourceBatch: string;
  sourceYear: number | null;
  sourceSemester: number | null;
  facultyNameSource: string;
  facultyEmailSource: string;
  allocationStatus: string;
  matchStatus: string;
  category: AllocationSourceCategory;
  matchedFacultyId: string;
  matchedFacultyName: string;
  matchedOfficialEmail: string;
  /** Resolved live FacultyProfile in Firestore (or null if not yet imported / unresolved / not allocated) */
  resolvedProfile: FacultyProfile | null;
  /** True when matched_faculty_id exists in JSON faculty_master even before Faculty Master is imported */
  existsInImportFacultyMaster: boolean;
  /** Optional Admin manual resolution selected in the Unresolved Identity Review tab */
  manualOverrideProfileId: string | null;
  reviewReason: string | null;
  /** Authoritative Theory-only eligibility result */
  eligibility: AllocationSubjectEligibilityResult;
  /** Curriculum auto-matching / exclusion classification */
  curriculumStatus: AllocationImportCurriculumStatus;
  curriculumStatusLabel: string;
  matchedSubject: Subject | null;
  curriculumMatchReason: string | null;
  candidateSubjects: Subject[];
  /** True when valid Theory row is eligible and awaiting Admin confirmation/publication */
  awaitingAdminConfirmation: boolean;
}

export interface AllocationImportPreview {
  rows: AllocationImportPreviewRow[];
  totalCount: number;
  totalRowsProcessed: number;
  matchedCount: number;
  reviewRequiredCount: number;
  notAllocatedCount: number;
  eligibleTheoryCount: number;
  automaticallyMatchedTheoryCount: number;
  unmatchedTheoryCount: number;
  excludedPracticalCount: number;
  excludedResearchProjectCount: number;
  excludedNonTheoryCount: number;
  awaitingConfirmationCount: number;
  duplicateCourseCodes: string[];
}

export type ContextDraftRowStatus =
  | 'matched_faculty_id'
  | 'manual_review_resolved'
  | 'preserved_not_allocated'
  | 'review_left_unallocated'
  | 'not_in_import_file'
  | 'faculty_missing_or_inactive';

export interface ContextDraftSubjectRow {
  subject: Subject;
  sourceRow: AllocationImportPreviewRow | null;
  status: ContextDraftRowStatus;
  assignedProfile: FacultyProfile | null;
  existingAssignedProfileId: string | null;
  willChangeFromExisting: boolean;
  note: string;
}

export interface ContextAllocationDraftPreview {
  context: ResolvedAllocationContext;
  subjectRows: ContextDraftSubjectRow[];
  draftEntries: AllocationDraftEntry[];
  matchedFromFileCount: number;
  manualResolvedCount: number;
  preservedNotAllocatedCount: number;
  reviewPendingCount: number;
  facultyMissingOrInactiveCount: number;
  subjectsNotInFileCount: number;
  outOfContextFileRowsCount: number;
  updatedEntriesCount: number;
  unchangedEntriesCount: number;
}

export interface AllocationDraftImportOutcome {
  executedAt: string;
  contextKey: string;
  contextLabel: string;
  draft: AllocationDraft;
  importedAssignedCount: number;
  updatedCount: number;
  skippedUnchangedCount: number;
  preservedNotAllocatedCount: number;
  requiringReviewCount: number;
  outOfContextSkippedCount: number;
}

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function resolveStagedAssetBasePaths(): string[] {
  const rawBase =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env?.BASE_URL === 'string' &&
    import.meta.env.BASE_URL.trim().length > 0
      ? import.meta.env.BASE_URL.trim()
      : '/';
  const normalizedRoot = rawBase.endsWith('/') ? rawBase.slice(0, -1) : rawBase;
  const primary = `${normalizedRoot}/assets/data`;
  const candidates = [primary, '/assets/data', `${normalizedRoot}/data`, '/data'];
  return Array.from(new Set(candidates.map((p) => p.replace(/\/{2,}/g, '/'))));
}

export const EXPECTED_IMPORT_FILES = {
  json: 'ExamSuite_Faculty_Import_Data_CLEANED.json',
  facultyMasterCsv: 'ExamSuite_Faculty_Master_Import.csv',
  facultyAllocationCsv: 'ExamSuite_Faculty_Allocation_Import.csv',
  allocationReviewCsv: 'ExamSuite_Allocation_Review.csv',
} as const;

/**
 * Normalizes a course code for deterministic matching against published curriculum subjects.
 * Trims surrounding whitespace, collapses internal spaces, and uppercases.
 * Never infers matches by course title.
 */
export function normalizeCourseCodeKey(raw: string | null | undefined): string {
  return (raw || '').trim().replace(/\s+/g, ' ').toUpperCase();
}

/**
 * Compact canonical course code removing whitespace and hyphens while preserving ALL
 * qualifiers (e.g., `BP607T AEC1` -> `BP607TAEC1`, `26BP101T` -> `26BP101T`).
 */
export function canonicalCompactCourseCode(raw: string | null | undefined): string {
  return (raw || '').trim().toUpperCase().replace(/[\s\-_]+/g, '');
}

/**
 * Extracts a leading 2-digit regulation year prefix (e.g., `26` in `26BP101T` for PCI 2026)
 * without ever stripping course type or elective suffixes (`T`, `P`, `RP`, `AEC1`, `SEC1`, `VAC1`).
 */
export function extractRegulationPrefixedCode(compactCode: string): {
  regPrefix: string | null;
  baseCode: string;
} {
  const m = compactCode.match(/^(\d{2})([A-Z]{2,5}\d{3}[A-Z0-9]*)$/);
  if (m) {
    return { regPrefix: m[1], baseCode: m[2] };
  }
  return { regPrefix: null, baseCode: compactCode };
}

function extractTwoDigitRegulationYear(regulation: string | null | undefined): string | null {
  const m = (regulation || '').match(/\b(19|20)(\d{2})\b/);
  return m ? m[2] : null;
}

function parseOptionalInt(raw: number | string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const parsed = typeof raw === 'number' ? raw : parseInt(String(raw).replace(/[^0-9]/g, ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Deterministic Firestore-safe document ID for persistent manual subject-to-curriculum mappings.
 */
export function buildSubjectMappingId(
  sourceCourseCode: string,
  context?: {
    programme?: string;
    regulation?: string;
    academicYear?: string;
    semester?: number | null;
  }
): string {
  const compact = canonicalCompactCourseCode(sourceCourseCode);
  const safeCode = compact
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  const ctxKey = [
    (context?.programme || '').trim().toLowerCase(),
    (context?.regulation || '').trim().toLowerCase(),
    (context?.academicYear || '').trim().toLowerCase(),
    context?.semester ? String(context.semester) : '',
  ]
    .filter(Boolean)
    .join('|');
  const raw = ctxKey ? `${compact}::${ctxKey}` : compact;
  return `smap_${safeCode || 'code'}_${shortFnvHash(raw)}`.slice(0, 120);
}

export function createCurriculumSubjectMapping(params: {
  sourceCourseCode: string;
  subject: Subject;
  adminUser: AuthUser;
  context?: {
    programme?: string;
    regulation?: string;
    academicYear?: string;
    semester?: number | null;
  };
  existingMapping?: CurriculumSubjectMapping | null;
  nowIso?: string;
}): CurriculumSubjectMapping {
  const now = params.nowIso || new Date().toISOString();
  const actor = (params.adminUser.displayName || params.adminUser.username || 'Admin').slice(0, 160);
  const compact = canonicalCompactCourseCode(params.sourceCourseCode);
  const id = buildSubjectMappingId(params.sourceCourseCode, params.context);

  return {
    id,
    sourceCourseCode: params.sourceCourseCode.trim().slice(0, 60),
    normalizedSourceCode: compact.slice(0, 60),
    programme: params.context?.programme?.trim() || undefined,
    regulation: params.context?.regulation?.trim() || undefined,
    academicYear: params.context?.academicYear?.trim() || undefined,
    semester: params.context?.semester ?? null,
    subjectId: params.subject.id,
    subjectCode: params.subject.code,
    subjectName: params.subject.name.slice(0, 260),
    createdBy: params.existingMapping?.createdBy || actor,
    createdAt: params.existingMapping?.createdAt || now,
    updatedBy: actor,
    updatedAt: now,
  };
}

/**
 * Extracts a single valid primary institutional email from source fields that may contain
 * whitespace-separated secondary emails (e.g., Dean institutional alias + personal SRM email).
 */
export function extractPrimaryInstitutionalEmail(raw: string | null | undefined): {
  primaryEmail: string;
  secondaryEmails: string[];
  wasNormalized: boolean;
} {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return { primaryEmail: '', secondaryEmails: [], wasNormalized: false };
  }

  const tokens = trimmed
    .split(/[\s,;]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  if (tokens.length <= 1) {
    return {
      primaryEmail: tokens[0] || '',
      secondaryEmails: [],
      wasNormalized: trimmed !== (tokens[0] || ''),
    };
  }

  const validEmails = tokens.filter((t) => SIMPLE_EMAIL_REGEX.test(t));
  if (validEmails.length > 0) {
    return {
      primaryEmail: validEmails[0],
      secondaryEmails: validEmails.slice(1),
      wasNormalized: true,
    };
  }

  return {
    primaryEmail: tokens[0],
    secondaryEmails: tokens.slice(1),
    wasNormalized: true,
  };
}

/**
 * RFC-4180 compliant CSV parser supporting quoted commas, escaped quotes, and multiline quoted values.
 */
export function parseRfc4180Csv(csvText: string): {
  headers: string[];
  rows: Record<string, string>[];
} {
  const cleaned = csvText.replace(/^\uFEFF/, '');
  const rawRows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"' && cleaned[i + 1] === '"') {
        currentCell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentCell);
      currentCell = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') i++;
      currentRow.push(currentCell);
      currentCell = '';
      if (currentRow.some((c) => c.trim().length > 0)) {
        rawRows.push(currentRow);
      }
      currentRow = [];
    } else if (ch === '\n') {
      currentRow.push(currentCell);
      currentCell = '';
      if (currentRow.some((c) => c.trim().length > 0)) {
        rawRows.push(currentRow);
      }
      currentRow = [];
    } else {
      currentCell += ch;
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell);
    if (currentRow.some((c) => c.trim().length > 0)) {
      rawRows.push(currentRow);
    }
  }

  if (rawRows.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = rawRows[0].map((h) => h.trim());
  const rows: Record<string, string>[] = [];

  for (let r = 1; r < rawRows.length; r++) {
    const cells = rawRows[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = (cells[c] ?? '').trim();
    }
    rows.push(obj);
  }

  return { headers, rows };
}

/**
 * Returns true only when a raw imported allocation row represents an eligible Theory subject.
 * Practical subjects, Research Project courses, and other non-Theory entries are silently skipped
 * before validation, preview, reconciliation, and Firestore persistence.
 */
function isEligibleRawAllocationRow(row: {
  course_code?: string;
  course_name?: string;
  category?: string;
  classification?: string;
}): boolean {
  return classifyAllocationSubjectEligibility({
    courseCode: row.course_code,
    courseName: row.course_name,
    category: row.classification || row.category,
  }).eligible;
}

/**
 * Validates parsed JSON structure to ensure required arrays exist and silently removes
 * any Practical, Research Project, or non-Theory entries before downstream processing.
 */
export function parseInstitutionalImportJson(rawText: string): InstitutionalImportJson {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(
      `Invalid JSON file: ${err instanceof Error ? err.message : 'Unable to parse JSON.'}`
    );
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Import JSON must be an object containing faculty_master and faculty_allocations.');
  }
  const obj = parsed as Partial<InstitutionalImportJson>;
  if (!Array.isArray(obj.faculty_master)) {
    throw new Error('Import JSON is missing the "faculty_master" array.');
  }
  if (!Array.isArray(obj.faculty_allocations)) {
    throw new Error('Import JSON is missing the "faculty_allocations" array.');
  }
  const eligibleAllocations = obj.faculty_allocations.filter((row) =>
    isEligibleRawAllocationRow(row as RawFacultyAllocationImportRecord)
  );
  return {
    source_files: Array.isArray(obj.source_files) ? obj.source_files.map(String) : [],
    notes: Array.isArray(obj.notes) ? obj.notes.map(String) : [],
    faculty_master: obj.faculty_master,
    faculty_allocations: eligibleAllocations,
  };
}

function cellToTrimmedString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((r) => r.text || '').join('').trim();
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text.trim();
    }
    if ('result' in value && value.result !== undefined && value.result !== null) {
      return String(value.result).trim();
    }
  }
  return String(value).trim();
}

function normalizeHeaderLookupKey(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Parses an uploaded Excel (.xlsx) Faculty Allocation workbook into canonical
 * `RawFacultyAllocationImportRecord[]` rows while preserving exact course codes,
 * available academic context columns, and faculty identifiers.
 */
export async function parseFacultyAllocationExcelFile(
  file: File,
  existingFacultyProfiles: FacultyProfile[] = []
): Promise<StagedImportBundle> {
  const buffer = await file.arrayBuffer();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  const profileByCode = new Map<string, FacultyProfile>();
  const profileByEmail = new Map<string, FacultyProfile>();
  for (const p of existingFacultyProfiles) {
    const ck = facultyIdKey(p.facultyCode);
    if (ck && !profileByCode.has(ck)) profileByCode.set(ck, p);
    const em = (p.email || '').trim().toLowerCase();
    if (em && !profileByEmail.has(em)) profileByEmail.set(em, p);
  }

  const pickCell = (rowObj: Record<string, string>, aliases: string[]): string => {
    for (const alias of aliases) {
      const val = rowObj[alias];
      if (val !== undefined && val.trim().length > 0) return val.trim();
    }
    return '';
  };

  const allocations: RawFacultyAllocationImportRecord[] = [];

  for (const worksheet of workbook.worksheets) {
    if (!worksheet || worksheet.rowCount < 2) continue;

    // Locate header row (first row within top 5 rows containing a course/subject code column)
    let headerRowIndex = -1;
    let headers: string[] = [];

    for (let r = 1; r <= Math.min(5, worksheet.rowCount); r++) {
      const row = worksheet.getRow(r);
      const candidateHeaders: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        candidateHeaders[colNumber - 1] = normalizeHeaderLookupKey(cellToTrimmedString(cell.value));
      });
      if (
        candidateHeaders.some((h) =>
          ['course_code', 'subject_code', 'code', 'course_id', 'paper_code'].includes(h)
        )
      ) {
        headerRowIndex = r;
        headers = candidateHeaders;
        break;
      }
    }

    if (headerRowIndex === -1) continue;

    for (let r = headerRowIndex + 1; r <= worksheet.rowCount; r++) {
      const row = worksheet.getRow(r);
      const rowObj: Record<string, string> = {};
      let hasAnyValue = false;
      for (let c = 0; c < headers.length; c++) {
        const key = headers[c];
        if (!key) continue;
        const val = cellToTrimmedString(row.getCell(c + 1).value);
        if (val) hasAnyValue = true;
        rowObj[key] = val;
      }
      if (!hasAnyValue) continue;

      const courseCode = pickCell(rowObj, [
        'course_code',
        'subject_code',
        'code',
        'course_id',
        'paper_code',
      ]);
      const courseName = pickCell(rowObj, [
        'course_name',
        'subject_name',
        'course_title',
        'subject_title',
        'title',
        'subject',
        'course',
      ]);
      if (!courseCode && !courseName) continue;

      const rowCategory = pickCell(rowObj, [
        'classification',
        'course_type',
        'subject_type',
        'type',
        'category',
      ]);
      // Silently skip Practical subjects, Research Project, and non-Theory rows before validation & preview
      if (
        !classifyAllocationSubjectEligibility({
          courseCode,
          courseName,
          category: rowCategory,
        }).eligible
      ) {
        continue;
      }

      const department =
        pickCell(rowObj, ['department', 'dept', 'department_name']) || worksheet.name.trim();
      const programme = pickCell(rowObj, ['programme', 'program', 'degree']);
      const regulation = pickCell(rowObj, ['regulation', 'reg', 'curriculum_regulation']);
      const academicYear = pickCell(rowObj, ['academic_year', 'ay', 'academic_session']);
      const batch = pickCell(rowObj, ['batch', 'section_batch', 'cohort']);
      const yearRaw = pickCell(rowObj, ['year', 'study_year']);
      const semesterRaw = pickCell(rowObj, ['semester', 'sem']);

      const facultyIdRaw = normalizeFacultyId(
        pickCell(rowObj, [
          'matched_faculty_id',
          'faculty_id',
          'employee_id',
          'emp_id',
          'faculty_code',
          'username',
        ])
      );
      const facultyNameSource = pickCell(rowObj, [
        'faculty_name_source',
        'faculty_name',
        'faculty',
        'staff_name',
        'instructor',
        'matched_faculty_name',
      ]);
      const facultyEmailRaw = pickCell(rowObj, [
        'faculty_email_source',
        'official_email',
        'faculty_email',
        'email',
        'matched_official_email',
      ]);
      const { primaryEmail } = extractPrimaryInstitutionalEmail(facultyEmailRaw);

      const rawAllocStatus = pickCell(rowObj, ['allocation_status', 'status']);
      const rawMatchStatus = pickCell(rowObj, ['match_status']);

      let matchedProfile: FacultyProfile | null = null;
      if (facultyIdRaw) {
        matchedProfile = profileByCode.get(facultyIdKey(facultyIdRaw)) ?? null;
      }
      if (!matchedProfile && primaryEmail) {
        matchedProfile = profileByEmail.get(primaryEmail) ?? null;
      }

      const explicitNotAllocated =
        /not[\s_-]*allocated|unassigned|vacant|none|nil/i.test(rawAllocStatus) ||
        (!facultyIdRaw && !facultyNameSource && !primaryEmail);

      const resolvedFacultyId =
        facultyIdRaw || (matchedProfile ? normalizeFacultyId(matchedProfile.facultyCode) : '');
      const allocationStatus = explicitNotAllocated
        ? 'not_allocated'
        : resolvedFacultyId
        ? 'allocated'
        : 'review_required';
      const matchStatus = rawMatchStatus
        ? rawMatchStatus
        : explicitNotAllocated
        ? 'not_allocated'
        : resolvedFacultyId
        ? 'matched_by_exact_email'
        : 'review_no_exact_email_match';

      allocations.push({
        source_sheet: worksheet.name.trim(),
        course_code: courseCode,
        course_name: courseName || courseCode,
        department,
        programme: programme || undefined,
        regulation: regulation || undefined,
        academic_year: academicYear || undefined,
        batch: batch || undefined,
        year: yearRaw || undefined,
        semester: semesterRaw || undefined,
        faculty_name_source: facultyNameSource,
        faculty_email_source: primaryEmail || facultyEmailRaw,
        allocation_status: allocationStatus,
        matched_faculty_id: resolvedFacultyId,
        matched_faculty_name: matchedProfile?.fullName || facultyNameSource,
        matched_official_email: matchedProfile?.email || primaryEmail,
        match_status: matchStatus,
      });
    }
  }

  if (allocations.length === 0) {
    throw new Error(
      `No eligible Theory Faculty Allocation rows were found in "${file.name}". Ensure the worksheet includes a "Course Code" (or "Subject Code") column header.`
    );
  }

  return {
    loadedFrom: `Uploaded Excel: ${file.name}`,
    jsonData: {
      source_files: [file.name],
      notes: [`Parsed ${allocations.length} allocation row(s) from Excel workbook ${file.name}.`],
      faculty_master: [],
      faculty_allocations: allocations,
    },
    facultyMasterCsvText: null,
    facultyAllocationCsvText: null,
    allocationReviewCsvText: null,
    loadedFiles: [file.name],
    missingOptionalFiles: [],
  };
}

/**
 * Parses a standalone Faculty Master CSV file into a StagedImportBundle so Admins can preview,
 * detect duplicates, preserve existing Faculty IDs, and confirm additions or updates cleanly.
 */
export function parseFacultyMasterCsvText(
  csvText: string,
  fileName = 'Faculty_Master.csv'
): StagedImportBundle {
  const parsed = parseRfc4180Csv(csvText);
  const pick = (rowObj: Record<string, string>, aliases: string[]): string => {
    for (const alias of aliases) {
      const val = rowObj[alias];
      if (val !== undefined && val.trim().length > 0) return val.trim();
    }
    return '';
  };

  const normalizedRows = parsed.rows.map((raw) => {
    const map: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      map[normalizeHeaderLookupKey(k)] = v;
    }
    return map;
  });

  const facultyRows: RawFacultyMasterImportRecord[] = [];
  for (const rowObj of normalizedRows) {
    const facultyId = normalizeFacultyId(
      pick(rowObj, ['faculty_id', 'employee_id', 'emp_id', 'faculty_code', 'id', 'username'])
    );
    const fullName = pick(rowObj, ['faculty_name', 'full_name', 'name', 'staff_name']);
    const officialEmail = pick(rowObj, [
      'official_email',
      'email',
      'faculty_email',
      'email_id',
      'mail',
    ]);
    const department = pick(rowObj, ['department', 'dept', 'department_name']);
    const designation = pick(rowObj, ['designation', 'title', 'role', 'position']);
    if (!facultyId && !fullName && !officialEmail) continue;

    facultyRows.push({
      faculty_id: facultyId,
      username: facultyId,
      faculty_name: fullName,
      designation: designation || 'Faculty',
      official_email: officialEmail,
      department: department || 'SRM College of Pharmacy',
      source_sheet: fileName,
    });
  }

  if (facultyRows.length === 0) {
    throw new Error(
      `No Faculty Master rows were found in "${fileName}". Ensure the file includes Faculty ID (or Employee ID), Full Name, and Official Email columns.`
    );
  }

  return {
    loadedFrom: `Uploaded CSV: ${fileName}`,
    jsonData: {
      source_files: [fileName],
      notes: [
        `Parsed ${facultyRows.length} faculty master row(s) from ${fileName}. Existing Faculty IDs are preserved and require explicit Admin confirmation before writing.`,
      ],
      faculty_master: facultyRows,
      faculty_allocations: [],
    },
    facultyMasterCsvText: csvText,
    facultyAllocationCsvText: null,
    allocationReviewCsvText: null,
    loadedFiles: [fileName],
    missingOptionalFiles: [],
  };
}

/**
 * Parses an uploaded Excel (.xlsx) Faculty Master workbook into canonical
 * `RawFacultyMasterImportRecord[]` rows for preview, duplicate detection,
 * existing ID preservation, and Admin-confirmed commit.
 */
export async function parseFacultyMasterExcelFile(file: File): Promise<StagedImportBundle> {
  const buffer = await file.arrayBuffer();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  const pickCell = (rowObj: Record<string, string>, aliases: string[]): string => {
    for (const alias of aliases) {
      const val = rowObj[alias];
      if (val !== undefined && val.trim().length > 0) return val.trim();
    }
    return '';
  };

  const facultyRows: RawFacultyMasterImportRecord[] = [];

  for (const worksheet of workbook.worksheets) {
    if (!worksheet || worksheet.rowCount < 2) continue;

    let headerRowIndex = -1;
    let headers: string[] = [];

    for (let r = 1; r <= Math.min(5, worksheet.rowCount); r++) {
      const row = worksheet.getRow(r);
      const candidateHeaders: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        candidateHeaders[colNumber - 1] = normalizeHeaderLookupKey(cellToTrimmedString(cell.value));
      });
      const hasIdOrEmail = candidateHeaders.some((h) =>
        [
          'faculty_id',
          'employee_id',
          'emp_id',
          'faculty_code',
          'official_email',
          'faculty_email',
          'email',
        ].includes(h)
      );
      const hasName = candidateHeaders.some((h) =>
        ['faculty_name', 'full_name', 'name', 'staff_name'].includes(h)
      );
      if (hasIdOrEmail && hasName) {
        headerRowIndex = r;
        headers = candidateHeaders;
        break;
      }
    }

    if (headerRowIndex === -1) continue;

    for (let r = headerRowIndex + 1; r <= worksheet.rowCount; r++) {
      const row = worksheet.getRow(r);
      const rowObj: Record<string, string> = {};
      let hasAnyValue = false;
      for (let c = 0; c < headers.length; c++) {
        const key = headers[c];
        if (!key) continue;
        const val = cellToTrimmedString(row.getCell(c + 1).value);
        if (val) hasAnyValue = true;
        rowObj[key] = val;
      }
      if (!hasAnyValue) continue;

      const facultyId = normalizeFacultyId(
        pickCell(rowObj, ['faculty_id', 'employee_id', 'emp_id', 'faculty_code', 'id', 'username'])
      );
      const fullName = pickCell(rowObj, ['faculty_name', 'full_name', 'name', 'staff_name']);
      const officialEmail = pickCell(rowObj, [
        'official_email',
        'email',
        'faculty_email',
        'email_id',
        'mail',
      ]);
      if (!facultyId && !fullName && !officialEmail) continue;

      const department =
        pickCell(rowObj, ['department', 'dept', 'department_name']) ||
        (worksheet.name.trim().toLowerCase() !== 'sheet1'
          ? worksheet.name.trim()
          : 'SRM College of Pharmacy');
      const designation =
        pickCell(rowObj, ['designation', 'title', 'role', 'position']) || 'Faculty';

      facultyRows.push({
        faculty_id: facultyId,
        username: facultyId,
        faculty_name: fullName,
        designation,
        official_email: officialEmail,
        department,
        source_sheet: worksheet.name.trim(),
      });
    }
  }

  if (facultyRows.length === 0) {
    throw new Error(
      `No Faculty Master rows were found in "${file.name}". Ensure the worksheet includes Employee ID (or Faculty ID), Full Name, and Official Email columns.`
    );
  }

  return {
    loadedFrom: `Uploaded Excel: ${file.name}`,
    jsonData: {
      source_files: [file.name],
      notes: [
        `Parsed ${facultyRows.length} faculty master row(s) from Excel workbook ${file.name}. Existing Faculty IDs are preserved and require explicit Admin confirmation before writing.`,
      ],
      faculty_master: facultyRows,
      faculty_allocations: [],
    },
    facultyMasterCsvText: null,
    facultyAllocationCsvText: null,
    allocationReviewCsvText: null,
    loadedFiles: [file.name],
    missingOptionalFiles: [],
  };
}

/**
 * Loads the staged institutional files from Vite public asset URLs (`/assets/data/...`).
 * Runs purely in the browser via `fetch` (never Node.js filesystem APIs) and works identically
 * in local Vite development and Vercel production deployments.
 */
export async function loadStagedImportFilesFromPublic(): Promise<StagedImportBundle> {
  const basePaths = resolveStagedAssetBasePaths();
  let resolvedBase: string | null = null;
  let jsonText: string | null = null;
  const attemptDiagnostics: string[] = [];

  for (const base of basePaths) {
    const url = `${base}/${EXPECTED_IMPORT_FILES.json}`;
    try {
      const resp = await fetch(url, {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json, text/plain;q=0.9, */*;q=0.1',
        },
      });
      if (!resp.ok) {
        attemptDiagnostics.push(`${url} -> HTTP ${resp.status}`);
        continue;
      }
      const rawText = await resp.text();
      const cleaned = rawText.replace(/^\uFEFF/, '').trim();
      // Guard against SPA HTML fallback responses
      if (cleaned.startsWith('{')) {
        resolvedBase = base;
        jsonText = cleaned;
        break;
      }
      const contentType = resp.headers.get('content-type') || 'unknown';
      attemptDiagnostics.push(`${url} -> HTTP ${resp.status} non-JSON (${contentType})`);
    } catch (err) {
      attemptDiagnostics.push(
        `${url} -> ${err instanceof Error ? err.message : 'network error'}`
      );
    }
  }

  if (!resolvedBase || !jsonText) {
    const detail = attemptDiagnostics.length > 0 ? ` (${attemptDiagnostics.join('; ')})` : '';
    throw new Error(
      `Unable to fetch staged institutional dataset at /assets/data/${EXPECTED_IMPORT_FILES.json}${detail}.`
    );
  }

  const jsonData = parseInstitutionalImportJson(jsonText);
  const loadedFiles: string[] = [`${resolvedBase}/${EXPECTED_IMPORT_FILES.json}`];
  const missingOptionalFiles: string[] = [];

  const fetchOptionalCsv = async (fileName: string): Promise<string | null> => {
    const url = `${resolvedBase}/${fileName}`;
    try {
      const resp = await fetch(url, {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {
          Accept: 'text/csv, text/plain;q=0.9, */*;q=0.1',
        },
      });
      if (!resp.ok) {
        missingOptionalFiles.push(fileName);
        return null;
      }
      const text = await resp.text();
      const trimmedLower = text.replace(/^\uFEFF/, '').trim().toLowerCase();
      if (trimmedLower.startsWith('<!doctype') || trimmedLower.startsWith('<html')) {
        missingOptionalFiles.push(fileName);
        return null;
      }
      loadedFiles.push(url);
      return text;
    } catch {
      missingOptionalFiles.push(fileName);
      return null;
    }
  };

  const [facultyMasterCsvText, facultyAllocationCsvText, allocationReviewCsvText] =
    await Promise.all([
      fetchOptionalCsv(EXPECTED_IMPORT_FILES.facultyMasterCsv),
      fetchOptionalCsv(EXPECTED_IMPORT_FILES.facultyAllocationCsv),
      fetchOptionalCsv(EXPECTED_IMPORT_FILES.allocationReviewCsv),
    ]);

  return {
    loadedFrom: resolvedBase,
    jsonData,
    facultyMasterCsvText,
    facultyAllocationCsvText,
    allocationReviewCsvText,
    loadedFiles,
    missingOptionalFiles,
  };
}

/**
 * Cross-validates the consolidated JSON file against the 3 CSV files
 * (`ExamSuite_Faculty_Master_Import.csv`, `ExamSuite_Faculty_Allocation_Import.csv`, `ExamSuite_Allocation_Review.csv`).
 */
export function validateImportSources(
  bundle: Pick<
    StagedImportBundle,
    'jsonData' | 'facultyMasterCsvText' | 'facultyAllocationCsvText' | 'allocationReviewCsvText'
  >
): ImportCrossValidationReport {
  const { jsonData, facultyMasterCsvText, facultyAllocationCsvText, allocationReviewCsvText } =
    bundle;
  const checks: CrossValidationCheckItem[] = [];
  const discrepancies: string[] = [];

  const eligibleJsonAllocations = jsonData.faculty_allocations.filter((r) =>
    isEligibleRawAllocationRow(r)
  );
  const jsonFacultyIds = new Set(
    jsonData.faculty_master.map((r) => facultyIdKey(r.faculty_id)).filter(Boolean)
  );
  const jsonReviewRows = eligibleJsonAllocations.filter(
    (r) =>
      r.match_status.trim().toLowerCase() === 'review_no_exact_email_match' ||
      (r.allocation_status.trim().toLowerCase() !== 'not_allocated' &&
        !normalizeFacultyId(r.matched_faculty_id))
  );
  const jsonNotAllocatedRows = eligibleJsonAllocations.filter(
    (r) =>
      r.allocation_status.trim().toLowerCase() === 'not_allocated' ||
      r.match_status.trim().toLowerCase() === 'not_allocated'
  );
  const jsonMatchedRows = eligibleJsonAllocations.filter(
    (r) =>
      r.allocation_status.trim().toLowerCase() !== 'not_allocated' &&
      Boolean(normalizeFacultyId(r.matched_faculty_id))
  );

  // 1. Validate Employee ID === username in JSON faculty_master
  const mismatchedUsernameRows = jsonData.faculty_master.filter(
    (r) => facultyIdKey(r.faculty_id) !== facultyIdKey(r.username)
  );
  if (mismatchedUsernameRows.length > 0) {
    discrepancies.push(
      `${mismatchedUsernameRows.length} faculty master row(s) have username differing from faculty_id; Employee ID will be enforced as both.`
    );
  }
  checks.push({
    key: 'employee_id_username',
    label: 'Employee ID as Faculty ID & Username',
    passed: mismatchedUsernameRows.length === 0,
    detail:
      mismatchedUsernameRows.length === 0
        ? `All ${jsonData.faculty_master.length} faculty rows use Employee ID as both Faculty ID and username.`
        : `${mismatchedUsernameRows.length} row(s) normalized to use Employee ID as username.`,
  });

  // 2. Validate matched_faculty_id references in JSON allocations exist in JSON faculty_master
  const orphanMatchedIds = new Set<string>();
  for (const row of jsonMatchedRows) {
    const key = facultyIdKey(row.matched_faculty_id);
    if (key && !jsonFacultyIds.has(key)) {
      orphanMatchedIds.add(normalizeFacultyId(row.matched_faculty_id));
    }
  }
  if (orphanMatchedIds.size > 0) {
    discrepancies.push(
      `Allocation matched_faculty_id value(s) not present in JSON faculty_master: ${Array.from(orphanMatchedIds).join(', ')}.`
    );
  }
  checks.push({
    key: 'matched_id_integrity',
    label: 'Allocation Matched Faculty ID Integrity',
    passed: orphanMatchedIds.size === 0,
    detail:
      orphanMatchedIds.size === 0
        ? `All ${jsonMatchedRows.length} matched allocation records reference a valid Faculty ID in Faculty Master.`
        : `${orphanMatchedIds.size} referenced Faculty ID(s) were not found in JSON faculty_master.`,
  });

  // 3. Cross-check Faculty Master CSV
  let csvFacultyCount: number | null = null;
  if (facultyMasterCsvText) {
    const parsed = parseRfc4180Csv(facultyMasterCsvText);
    csvFacultyCount = parsed.rows.length;
    const csvIds = new Set(parsed.rows.map((r) => facultyIdKey(r.faculty_id)).filter(Boolean));
    const missingInCsv = Array.from(jsonFacultyIds).filter((id) => !csvIds.has(id));
    const extraInCsv = Array.from(csvIds).filter((id) => !jsonFacultyIds.has(id));
    const passed =
      csvFacultyCount === jsonData.faculty_master.length &&
      missingInCsv.length === 0 &&
      extraInCsv.length === 0;
    if (!passed) {
      discrepancies.push(
        `Faculty Master CSV (${csvFacultyCount} rows) differs from JSON (${jsonData.faculty_master.length} rows).`
      );
    }
    checks.push({
      key: 'csv_faculty_master',
      label: 'Faculty Master CSV Cross-Check',
      passed,
      detail: passed
        ? `Exact parity verified: ${csvFacultyCount} faculty records and all Employee IDs match JSON.`
        : `CSV has ${csvFacultyCount} rows vs JSON ${jsonData.faculty_master.length} rows.`,
    });
  } else {
    checks.push({
      key: 'csv_faculty_master',
      label: 'Faculty Master CSV Cross-Check',
      passed: true,
      detail: 'CSV file not supplied; validated directly against consolidated JSON.',
    });
  }

  // 4. Cross-check Faculty Allocation CSV (silently excluding any non-Theory rows before validation)
  let csvAllocationCount: number | null = null;
  if (facultyAllocationCsvText) {
    const parsed = parseRfc4180Csv(facultyAllocationCsvText);
    const eligibleCsvRows = parsed.rows.filter((r) => isEligibleRawAllocationRow(r));
    csvAllocationCount = eligibleCsvRows.length;
    let fieldMismatchCount = 0;
    if (csvAllocationCount === eligibleJsonAllocations.length) {
      for (let i = 0; i < eligibleCsvRows.length; i++) {
        const csvRow = eligibleCsvRows[i];
        const jsonRow = eligibleJsonAllocations[i];
        if (
          normalizeCourseCodeKey(csvRow.course_code) !==
            normalizeCourseCodeKey(jsonRow.course_code) ||
          facultyIdKey(csvRow.matched_faculty_id) !== facultyIdKey(jsonRow.matched_faculty_id) ||
          (csvRow.match_status || '').trim() !== (jsonRow.match_status || '').trim()
        ) {
          fieldMismatchCount++;
        }
      }
    }
    const passed =
      csvAllocationCount === eligibleJsonAllocations.length && fieldMismatchCount === 0;
    if (!passed) {
      discrepancies.push(
        `Faculty Allocation CSV (${csvAllocationCount} rows, ${fieldMismatchCount} mismatches) differs from JSON (${eligibleJsonAllocations.length} rows).`
      );
    }
    checks.push({
      key: 'csv_faculty_allocation',
      label: 'Subject Allocation CSV Cross-Check',
      passed,
      detail: passed
        ? `Exact parity verified: all ${csvAllocationCount} course codes, matched Faculty IDs, and match statuses match JSON.`
        : `Found discrepancy between JSON (${eligibleJsonAllocations.length}) and Allocation CSV (${csvAllocationCount}, ${fieldMismatchCount} row diffs).`,
    });
  } else {
    checks.push({
      key: 'csv_faculty_allocation',
      label: 'Subject Allocation CSV Cross-Check',
      passed: true,
      detail: 'Allocation CSV not supplied; validated directly against consolidated JSON.',
    });
  }

  // 5. Cross-check Allocation Review CSV (silently excluding any non-Theory rows before validation)
  let csvReviewCount: number | null = null;
  if (allocationReviewCsvText) {
    const parsed = parseRfc4180Csv(allocationReviewCsvText);
    const eligibleReviewCsvRows = parsed.rows.filter((r) => isEligibleRawAllocationRow(r));
    csvReviewCount = eligibleReviewCsvRows.length;
    const csvReviewCodes = new Set(
      eligibleReviewCsvRows.map((r) => normalizeCourseCodeKey(r.course_code)).filter(Boolean)
    );
    const jsonReviewCodes = new Set(
      jsonReviewRows.map((r) => normalizeCourseCodeKey(r.course_code)).filter(Boolean)
    );
    const missingCodes = Array.from(jsonReviewCodes).filter((c) => !csvReviewCodes.has(c));
    const extraCodes = Array.from(csvReviewCodes).filter((c) => !jsonReviewCodes.has(c));
    const passed =
      csvReviewCount === jsonReviewRows.length &&
      missingCodes.length === 0 &&
      extraCodes.length === 0;
    if (!passed) {
      discrepancies.push(
        `Allocation Review CSV (${csvReviewCount} rows) differs from JSON unresolved review rows (${jsonReviewRows.length}).`
      );
    }
    checks.push({
      key: 'csv_allocation_review',
      label: 'Unresolved Identity Review CSV Cross-Check',
      passed,
      detail: passed
        ? `Exact parity verified: ${csvReviewCount} unresolved identity records match between Review CSV and JSON.`
        : `Review CSV (${csvReviewCount}) differs from JSON unresolved rows (${jsonReviewRows.length}).`,
    });
  } else {
    checks.push({
      key: 'csv_allocation_review',
      label: 'Unresolved Identity Review CSV Cross-Check',
      passed: true,
      detail: `${jsonReviewRows.length} unresolved review record(s) identified from JSON.`,
    });
  }

  return {
    overallValid: discrepancies.length === 0,
    jsonFacultyCount: jsonData.faculty_master.length,
    csvFacultyCount,
    jsonAllocationCount: eligibleJsonAllocations.length,
    csvAllocationCount,
    jsonReviewCount: jsonReviewRows.length,
    csvReviewCount,
    notAllocatedCount: jsonNotAllocatedRows.length,
    matchedAllocationCount: jsonMatchedRows.length,
    checks,
    discrepancies,
  };
}

/**
 * Classifies every faculty record in the import file against existing Firestore Faculty Master records
 * so duplicates are strictly prevented and Admins can preview New / Updated / Skipped counts before committing.
 */
export function buildFacultyMasterImportPreview(
  rawRows: RawFacultyMasterImportRecord[],
  existingProfiles: FacultyProfile[]
): FacultyMasterImportPreview {
  const existingByCode = new Map<string, FacultyProfile>();
  const existingByEmail = new Map<string, FacultyProfile>();

  for (const p of existingProfiles) {
    const ck = facultyIdKey(p.facultyCode);
    if (ck && !existingByCode.has(ck)) existingByCode.set(ck, p);
    const ek = p.email.trim().toLowerCase();
    if (ek && !existingByEmail.has(ek)) existingByEmail.set(ek, p);
  }

  const seenCodeInBatch = new Set<string>();
  const seenEmailInBatch = new Set<string>();

  const rows: FacultyImportPreviewRow[] = rawRows.map((raw, idx) => {
    const facultyId = normalizeFacultyId(raw.faculty_id);
    const codeKey = facultyIdKey(facultyId);
    // Requirement 5: Use Employee ID as both Faculty ID and username
    const username = facultyId;
    const fullName = (raw.faculty_name || '').trim().replace(/\s+/g, ' ');
    const department = (raw.department || '').trim().replace(/\s+/g, ' ');
    const designation = (raw.designation || '').trim().replace(/\s+/g, ' ');
    const rawEmail = (raw.official_email || '').trim();
    const { primaryEmail, secondaryEmails, wasNormalized } =
      extractPrimaryInstitutionalEmail(rawEmail);

    const errors: string[] = [];
    const warnings: string[] = [];

    if (!facultyId) {
      errors.push('Missing Employee ID (Faculty ID).');
    } else if (!isValidFacultyId(facultyId)) {
      errors.push('Employee ID must be 1–40 valid identifier characters with no spaces.');
    }

    if (!fullName) {
      errors.push('Missing faculty full name.');
    } else if (fullName.length > 160) {
      errors.push('Faculty name exceeds 160 characters.');
    }

    if (!primaryEmail || !SIMPLE_EMAIL_REGEX.test(primaryEmail)) {
      errors.push('Missing or invalid official institutional email.');
    }

    if (secondaryEmails.length > 0) {
      warnings.push(
        `Multiple emails in source cell; using primary "${primaryEmail}" (secondary noted: ${secondaryEmails.join(', ')}).`
      );
    } else if (wasNormalized && rawEmail && rawEmail.toLowerCase() !== primaryEmail) {
      warnings.push(`Normalized email whitespace to "${primaryEmail}".`);
    }

    if (codeKey) {
      if (seenCodeInBatch.has(codeKey)) {
        errors.push(`Duplicate Employee ID "${facultyId}" inside import file.`);
      } else {
        seenCodeInBatch.add(codeKey);
      }
    }

    if (primaryEmail) {
      if (seenEmailInBatch.has(primaryEmail)) {
        errors.push(`Duplicate institutional email "${primaryEmail}" inside import file.`);
      } else {
        seenEmailInBatch.add(primaryEmail);
      }
    }

    const matchByCode = codeKey ? existingByCode.get(codeKey) ?? null : null;
    const matchByEmail = primaryEmail ? existingByEmail.get(primaryEmail) ?? null : null;

    if (matchByCode && matchByEmail && matchByCode.id !== matchByEmail.id) {
      errors.push(
        `Conflict: Employee ID "${facultyId}" matches ${matchByCode.fullName}, while email "${primaryEmail}" belongs to ${matchByEmail.fullName} (${matchByEmail.facultyCode}).`
      );
    }

    const existing = matchByCode ?? matchByEmail;
    const changedFields: string[] = [];

    let action: FacultyImportAction = 'new';
    if (errors.length > 0) {
      action = 'error';
    } else if (existing) {
      if (normalizeFacultyId(existing.facultyCode) !== facultyId) {
        changedFields.push('Faculty ID');
      }
      if (normalizeFacultyId(existing.username) !== username) {
        changedFields.push('Username');
      }
      if (existing.fullName.trim() !== fullName) {
        changedFields.push('Full Name');
      }
      if (existing.email.trim().toLowerCase() !== primaryEmail) {
        changedFields.push('Official Email');
      }
      if ((existing.department || '').trim() !== department) {
        changedFields.push('Department');
      }
      if ((existing.designation || '').trim() !== designation) {
        changedFields.push('Designation');
      }

      action = changedFields.length > 0 ? 'update' : 'skip_unchanged';
    }

    return {
      rowIndex: idx + 1,
      facultyId,
      username,
      fullName,
      email: primaryEmail,
      rawEmail,
      secondaryEmails,
      department: department || 'SRM College of Pharmacy',
      designation: designation || 'Faculty',
      sourceSheet: (raw.source_sheet || '').trim(),
      action,
      existingProfileId: existing?.id ?? null,
      changedFields,
      warnings,
      errors,
    };
  });

  return {
    rows,
    totalCount: rows.length,
    newCount: rows.filter((r) => r.action === 'new').length,
    updateCount: rows.filter((r) => r.action === 'update').length,
    skippedCount: rows.filter((r) => r.action === 'skip_unchanged').length,
    errorCount: rows.filter((r) => r.action === 'error').length,
    warningCount: rows.filter((r) => r.warnings.length > 0).length,
  };
}

/**
 * Builds the exact Firestore-valid `FacultyProfile[]` payload for confirmed import execution
 * (strictly excluding unchanged/skipped rows and errored rows, preventing duplicates).
 */
export function prepareFacultyProfilesForCommit(
  preview: FacultyMasterImportPreview,
  existingProfiles: FacultyProfile[],
  adminUser: AuthUser,
  nowIso = new Date().toISOString()
): {
  profilesToWrite: FacultyProfile[];
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
} {
  const existingById = new Map(existingProfiles.map((p) => [p.id, p]));
  const actor = (adminUser.displayName || adminUser.username || 'Admin').slice(0, 160);

  const profilesToWrite: FacultyProfile[] = [];
  let importedCount = 0;
  let updatedCount = 0;

  for (const row of preview.rows) {
    if (row.action === 'error' || row.action === 'skip_unchanged') continue;

    if (row.action === 'update' && row.existingProfileId) {
      const existing = existingById.get(row.existingProfileId);
      if (existing) {
        profilesToWrite.push({
          id: existing.id,
          facultyCode: row.facultyId,
          fullName: row.fullName.slice(0, 160),
          email: row.email.slice(0, 254),
          username: row.facultyId,
          authUid: existing.authUid ?? null,
          department: row.department.slice(0, 160),
          designation: row.designation.slice(0, 120),
          active: existing.active,
          createdBy: existing.createdBy || actor,
          createdAt: existing.createdAt || nowIso,
          updatedBy: actor,
          updatedAt: nowIso,
        });
        updatedCount++;
        continue;
      }
    }

    if (row.action === 'new') {
      profilesToWrite.push({
        id: generateId('fac'),
        facultyCode: row.facultyId,
        fullName: row.fullName.slice(0, 160),
        email: row.email.slice(0, 254),
        username: row.facultyId,
        authUid: null,
        department: row.department.slice(0, 160),
        designation: row.designation.slice(0, 120),
        active: true,
        createdBy: actor,
        createdAt: nowIso,
        updatedBy: actor,
        updatedAt: nowIso,
      });
      importedCount++;
    }
  }

  return {
    profilesToWrite,
    importedCount,
    updatedCount,
    skippedCount: preview.skippedCount,
    errorCount: preview.errorCount,
  };
}

/**
 * Classifies all imported allocation rows strictly using:
 * 1) Official Academic Curriculum matching (exact course code + canonical regulation prefix + academic context + saved manual mappings — NEVER fuzzy subject-name matching)
 * 2) Authoritative Theory-only eligibility (Practical subjects & Research Project strictly excluded)
 * 3) Supplied `matched_faculty_id` and `allocation_status` / `match_status` (never matching faculty by name)
 */
export function buildAllocationImportPreview(
  rawAllocations: RawFacultyAllocationImportRecord[],
  rawFacultyMaster: RawFacultyMasterImportRecord[],
  existingProfiles: FacultyProfile[],
  manualOverrides: Record<string, string | null> = {},
  subjects: Subject[] = [],
  savedMappings: CurriculumSubjectMapping[] = [],
  existingAllocations: SubjectAllocation[] = []
): AllocationImportPreview {
  const importMasterIdSet = new Set(
    rawFacultyMaster.map((f) => facultyIdKey(f.faculty_id)).filter(Boolean)
  );
  const profileByCode = new Map<string, FacultyProfile>();
  for (const p of existingProfiles) {
    const ck = facultyIdKey(p.facultyCode);
    if (ck && !profileByCode.has(ck)) profileByCode.set(ck, p);
  }
  const profileById = new Map(existingProfiles.map((p) => [p.id, p]));

  // Silently skip Practical, Research Project, and non-Theory rows before preview & validation
  const preFilteredRawAllocations = rawAllocations.filter((raw) =>
    isEligibleRawAllocationRow(raw)
  );

  const allMappedRows: AllocationImportPreviewRow[] = preFilteredRawAllocations.map((raw, idx) => {
    const courseCode = (raw.course_code || '').trim();
    const normalizedCourseCode = normalizeCourseCodeKey(courseCode);
    const compactCourseCode = canonicalCompactCourseCode(courseCode);
    const courseName = (raw.course_name || '').trim();
    const sourceProgramme = (raw.programme || '').trim();
    const sourceRegulation = (raw.regulation || '').trim();
    const sourceAcademicYear = (raw.academic_year || '').trim();
    const sourceBatch = (raw.batch || '').trim();
    const sourceSemester = parseOptionalInt(raw.semester);
    const sourceYear =
      parseOptionalInt(raw.year) ?? (sourceSemester ? Math.ceil(sourceSemester / 2) : null);

    const allocationStatus = (raw.allocation_status || '').trim();
    const matchStatus = (raw.match_status || '').trim();
    const matchedFacultyId = normalizeFacultyId(raw.matched_faculty_id);
    const matchedCodeKey = facultyIdKey(matchedFacultyId);
    const rowKey = `${idx + 1}::${normalizedCourseCode || 'ROW'}`;

    const isNotAllocated =
      allocationStatus.toLowerCase() === 'not_allocated' ||
      matchStatus.toLowerCase() === 'not_allocated';

    const isReviewRequired =
      !isNotAllocated &&
      (matchStatus.toLowerCase() === 'review_no_exact_email_match' || !matchedFacultyId);

    const category: AllocationSourceCategory = isNotAllocated
      ? 'not_allocated'
      : isReviewRequired
      ? 'review_required'
      : 'matched';

    const manualOverrideProfileId =
      category === 'review_required' ? manualOverrides[rowKey] ?? null : null;

    let resolvedProfile: FacultyProfile | null = null;
    if (category === 'matched' && matchedCodeKey) {
      // Requirement 6: Match strictly by supplied matched_faculty_id (never by name)
      resolvedProfile =
        profileByCode.get(matchedCodeKey) ??
        findFacultyProfileMatch(existingProfiles, { facultyCode: matchedFacultyId });
    } else if (category === 'review_required' && manualOverrideProfileId) {
      resolvedProfile = profileById.get(manualOverrideProfileId) ?? null;
    }

    const reviewReason =
      category === 'review_required'
        ? matchStatus === 'review_no_exact_email_match'
          ? 'No exact email match in Faculty Master — requires manual Admin review'
          : 'Missing matched_faculty_id in source allocation file'
        : null;

    // Match against Academic Curriculum + evaluate authoritative Theory-only eligibility
    const curriculumResolution = matchAllocationRowToCurriculumSubject(
      {
        courseCode,
        normalizedCourseCode,
        courseName,
        programme: sourceProgramme || undefined,
        regulation: sourceRegulation || undefined,
        academicYear: sourceAcademicYear || undefined,
        year: sourceYear ?? undefined,
        semester: sourceSemester ?? undefined,
      },
      subjects,
      savedMappings,
      existingAllocations
    );

    const eligibility = curriculumResolution.eligibility;
    const curriculumStatus = curriculumResolution.status;
    const curriculumStatusLabel = curriculumResolution.statusLabel;

    // Valid eligible Theory row awaiting Admin confirmation/publication
    const awaitingAdminConfirmation =
      eligibility.eligible &&
      (curriculumStatus === 'automatically_matched' || curriculumStatus === 'manually_mapped');

    return {
      rowKey,
      rowIndex: idx + 1,
      sourceSheet: (raw.source_sheet || '').trim(),
      courseCode,
      normalizedCourseCode,
      compactCourseCode,
      courseName,
      department: (raw.department || '').trim(),
      sourceProgramme,
      sourceRegulation,
      sourceAcademicYear,
      sourceBatch,
      sourceYear,
      sourceSemester,
      facultyNameSource: (raw.faculty_name_source || '').trim(),
      facultyEmailSource: (raw.faculty_email_source || '').trim(),
      allocationStatus,
      matchStatus,
      category,
      matchedFacultyId,
      matchedFacultyName: (raw.matched_faculty_name || '').trim(),
      matchedOfficialEmail: (raw.matched_official_email || '').trim().toLowerCase(),
      resolvedProfile,
      existsInImportFacultyMaster: Boolean(matchedCodeKey && importMasterIdSet.has(matchedCodeKey)),
      manualOverrideProfileId,
      reviewReason,
      eligibility,
      curriculumStatus,
      curriculumStatusLabel,
      matchedSubject: curriculumResolution.matchedSubject,
      curriculumMatchReason: curriculumResolution.reason,
      candidateSubjects: curriculumResolution.candidateSubjects,
      awaitingAdminConfirmation,
    };
  });

  // Also silently drop any row resolved via Academic Curriculum to Practical / Project / non-Theory
  const eligibleRows = allMappedRows
    .filter((r) => r.eligibility.eligible)
    .map((r, i) => ({
      ...r,
      rowIndex: i + 1,
    }));

  const courseCodeCounts = new Map<string, number>();
  for (const row of eligibleRows) {
    if (row.normalizedCourseCode) {
      courseCodeCounts.set(
        row.normalizedCourseCode,
        (courseCodeCounts.get(row.normalizedCourseCode) ?? 0) + 1
      );
    }
  }
  const duplicateCourseCodes = Array.from(courseCodeCounts.entries())
    .filter(([, count]) => count > 1)
    .map(([code]) => code);

  const automaticallyMatchedTheoryCount = eligibleRows.filter(
    (r) => r.curriculumStatus === 'automatically_matched' || r.curriculumStatus === 'manually_mapped'
  ).length;
  const unmatchedTheoryCount = eligibleRows.filter(
    (r) =>
      r.curriculumStatus === 'requires_curriculum_entry' ||
      r.curriculumStatus === 'ambiguous_context'
  ).length;
  const awaitingConfirmationCount = eligibleRows.filter(
    (r) => r.awaitingAdminConfirmation
  ).length;

  return {
    rows: eligibleRows,
    totalCount: eligibleRows.length,
    totalRowsProcessed: eligibleRows.length,
    matchedCount: eligibleRows.filter((r) => r.category === 'matched').length,
    reviewRequiredCount: eligibleRows.filter((r) => r.category === 'review_required').length,
    notAllocatedCount: eligibleRows.filter((r) => r.category === 'not_allocated').length,
    eligibleTheoryCount: eligibleRows.length,
    automaticallyMatchedTheoryCount,
    unmatchedTheoryCount,
    excludedPracticalCount: 0,
    excludedResearchProjectCount: 0,
    excludedNonTheoryCount: 0,
    awaitingConfirmationCount,
    duplicateCourseCodes,
  };
}

/**
 * Maps imported allocation rows onto published Theory subjects belonging strictly to an
 * Admin-confirmed academic context (`programme`, `regulation`, `academicYear`, `batch`, `semester`).
 *
 * - Strictly excludes Practical and Research Project rows.
 * - Matches subjects strictly by matched `subjectId` or exact/canonical course code (never by course name).
 * - Matches faculty strictly by `matched_faculty_id` (or explicit Admin manual resolution).
 * - Preserves `not_allocated` and unresolved review subjects explicitly as Not Allocated (`facultyProfileId: null`).
 * - Produces unpublished draft entries only (`AllocationDraftEntry[]`).
 */
export function buildContextAllocationDraftPreview(params: {
  context: ResolvedAllocationContext;
  contextSubjects: Subject[];
  allocationPreview: AllocationImportPreview;
  existingDraft: AllocationDraft | null;
  existingPublishedForContext: SubjectAllocation[];
  facultyProfiles: FacultyProfile[];
}): ContextAllocationDraftPreview {
  const {
    context,
    contextSubjects,
    allocationPreview,
    existingDraft,
    existingPublishedForContext,
  } = params;

  const eligibleContextSubjects = contextSubjects.filter(isEligibleTheorySubject);
  const eligibleRows = allocationPreview.rows.filter((r) => r.eligibility.eligible);

  const rowBySubjectId = new Map<string, AllocationImportPreviewRow>();
  const rowByCompactCode = new Map<string, AllocationImportPreviewRow>();
  const rowByBaseCode = new Map<string, AllocationImportPreviewRow>();
  for (const row of eligibleRows) {
    if (row.matchedSubject && !rowBySubjectId.has(row.matchedSubject.id)) {
      rowBySubjectId.set(row.matchedSubject.id, row);
    }
    if (row.compactCourseCode && !rowByCompactCode.has(row.compactCourseCode)) {
      rowByCompactCode.set(row.compactCourseCode, row);
    }
    const { baseCode } = extractRegulationPrefixedCode(row.compactCourseCode);
    if (baseCode && !rowByBaseCode.has(baseCode)) {
      rowByBaseCode.set(baseCode, row);
    }
  }

  const existingDraftBySubId = new Map(
    (existingDraft?.entries ?? []).map((e) => [e.subjectId, e])
  );
  const existingPubBySubId = new Map(
    existingPublishedForContext.map((a) => [a.subjectId, a])
  );

  const matchedRowKeysInContext = new Set<string>();
  const subjectRows: ContextDraftSubjectRow[] = [];
  const draftEntries: AllocationDraftEntry[] = [];

  let matchedFromFileCount = 0;
  let manualResolvedCount = 0;
  let preservedNotAllocatedCount = 0;
  let reviewPendingCount = 0;
  let facultyMissingOrInactiveCount = 0;
  let subjectsNotInFileCount = 0;
  let updatedEntriesCount = 0;
  let unchangedEntriesCount = 0;

  for (const sub of eligibleContextSubjects) {
    const compactCode = canonicalCompactCourseCode(sub.code);
    const { baseCode } = extractRegulationPrefixedCode(compactCode);
    const sourceRow =
      rowBySubjectId.get(sub.id) ??
      rowByCompactCode.get(compactCode) ??
      rowByBaseCode.get(baseCode) ??
      null;
    if (sourceRow) {
      matchedRowKeysInContext.add(sourceRow.rowKey);
    }

    const existingDraftEntry = existingDraftBySubId.get(sub.id) ?? null;
    const existingPub = existingPubBySubId.get(sub.id) ?? null;
    const existingAssignedProfileId =
      existingDraftEntry?.facultyProfileId ?? existingPub?.facultyProfileId ?? null;

    let status: ContextDraftRowStatus;
    let assignedProfile: FacultyProfile | null = null;
    let note = '';

    if (!sourceRow) {
      status = 'not_in_import_file';
      subjectsNotInFileCount++;
      note = 'Course code not present in import file — preserved as Not Allocated.';
    } else if (sourceRow.category === 'not_allocated') {
      status = 'preserved_not_allocated';
      preservedNotAllocatedCount++;
      note = 'Marked Not Allocated in institutional file — preserved as Not Allocated.';
    } else if (sourceRow.category === 'review_required') {
      if (sourceRow.resolvedProfile && sourceRow.resolvedProfile.active) {
        status = 'manual_review_resolved';
        assignedProfile = sourceRow.resolvedProfile;
        manualResolvedCount++;
        note = `Manually assigned by Admin during identity review (${assignedProfile.facultyCode}).`;
      } else {
        status = 'review_left_unallocated';
        reviewPendingCount++;
        note =
          'Unresolved identity record (no exact email match) — kept Not Allocated pending Admin review.';
      }
    } else {
      // category === 'matched'
      if (sourceRow.resolvedProfile && sourceRow.resolvedProfile.active) {
        status = 'matched_faculty_id';
        assignedProfile = sourceRow.resolvedProfile;
        matchedFromFileCount++;
        note = `Matched by supplied Faculty ID ${assignedProfile.facultyCode}.`;
      } else if (sourceRow.resolvedProfile && !sourceRow.resolvedProfile.active) {
        status = 'faculty_missing_or_inactive';
        facultyMissingOrInactiveCount++;
        note = `Matched Faculty ID ${sourceRow.matchedFacultyId} is inactive in Faculty Master — left Not Allocated.`;
      } else {
        status = 'faculty_missing_or_inactive';
        facultyMissingOrInactiveCount++;
        note = `Matched Faculty ID ${sourceRow.matchedFacultyId} not found in Firestore Faculty Master yet — import Faculty Master first.`;
      }
    }

    const nextProfileId = assignedProfile?.id ?? null;
    const willChangeFromExisting = nextProfileId !== existingAssignedProfileId;
    if (willChangeFromExisting) {
      updatedEntriesCount++;
    } else {
      unchangedEntriesCount++;
    }

    const canonicalCode = assignedProfile ? normalizeFacultyId(assignedProfile.facultyCode) : '';
    draftEntries.push({
      subjectId: sub.id,
      subjectCode: sub.code,
      subjectName: sub.name,
      year: sub.year,
      semester: sub.semester,
      credits: sub.credits,
      facultyProfileId: assignedProfile?.id ?? null,
      facultyCode: canonicalCode,
      facultyUid: assignedProfile
        ? buildDeterministicFacultyUid(canonicalCode || assignedProfile.username, assignedProfile.authUid)
        : '',
      facultyEmail: assignedProfile?.email ?? '',
      facultyUsername: canonicalCode || assignedProfile?.username || '',
      facultyDisplayName: assignedProfile?.fullName ?? '',
      source: 'manual',
      carriedFromContextKey: null,
      carriedFromAcademicYear: null,
      inactiveFacultyFlag: false,
      inactiveFacultyLabel: null,
      unmatchedNewSubject: status === 'not_in_import_file',
    });

    subjectRows.push({
      subject: sub,
      sourceRow,
      status,
      assignedProfile,
      existingAssignedProfileId,
      willChangeFromExisting,
      note,
    });
  }

  const outOfContextFileRowsCount = eligibleRows.filter(
    (r) => !matchedRowKeysInContext.has(r.rowKey)
  ).length;

  return {
    context,
    subjectRows,
    draftEntries,
    matchedFromFileCount,
    manualResolvedCount,
    preservedNotAllocatedCount,
    reviewPendingCount,
    facultyMissingOrInactiveCount,
    subjectsNotInFileCount,
    outOfContextFileRowsCount,
    updatedEntriesCount,
    unchangedEntriesCount,
  };
}

/**
 * Builds a Firestore-valid unpublished `AllocationDraft` (`status: 'draft'`) for Admin confirmation.
 * Never writes directly to published `allocations`.
 */
export function buildUnpublishedAllocationDraftDocument(params: {
  draftPreview: ContextAllocationDraftPreview;
  existingDraft: AllocationDraft | null;
  basePublishedVersion: number;
  adminUser: AuthUser;
  nowIso?: string;
}): AllocationDraft {
  const { draftPreview, existingDraft, basePublishedVersion, adminUser } = params;
  const now = params.nowIso || new Date().toISOString();
  const actor = (adminUser.displayName || adminUser.username || 'Admin').slice(0, 160);
  const { context, draftEntries } = draftPreview;

  return {
    id: context.contextKey,
    programme: context.programme,
    regulation: context.regulation,
    academicYear: context.academicYear,
    batch: context.batch,
    year: context.year ?? Math.ceil(context.semester / 2),
    semester: context.semester,
    status: 'draft',
    entries: draftEntries,
    carriedFromContextKey: null,
    carriedFromLabel: null,
    basePublishedVersion: Math.max(0, basePublishedVersion),
    createdBy: existingDraft?.createdBy || actor,
    createdAt: existingDraft?.createdAt || now,
    updatedBy: actor,
    updatedAt: now,
  };
}

// =============================================================================
// COMPLETE 110-ROW PERSISTENT SUBJECT ALLOTMENT IMPORT & RECONCILIATION ENGINE
// =============================================================================

export interface AllocationWriteFailure {
  allocationId: string;
  courseCode: string;
  courseName: string;
  error: string;
}

export interface AllocationReconciliationReport {
  executedAt: string;
  importBatchRef: string;
  cloudVerified: boolean;
  totalSourceRows: number;
  eligibleTheoryRowsCount: number;
  automaticallyMatchedCount: number;
  excludedPracticalCount: number;
  excludedResearchProjectCount: number;
  excludedNonTheoryCount: number;
  removedInvalidAllocationsCount: number;
  successfullyLinkedCount: number;
  existingAllocationsMatchedCount: number;
  newAllocationsCreatedCount: number;
  updatedExistingCount: number;
  notAllocatedCount: number;
  facultyIdentityReviewRequiredCount: number;
  curriculumMappingRequiredCount: number;
  academicContextConfirmationRequiredCount: number;
  publishedAlreadyCount: number;
  failedWritesCount: number;
  failedWrites: AllocationWriteFailure[];
  verifiedPersistedCount: number;
}

export interface PreparedAllotmentRecordItem {
  sourceRow: AllocationImportPreviewRow;
  record: SubjectAllocation;
  action: 'create_new' | 'update_existing' | 'skip_existing_unchanged' | 'skip_already_published';
  existingId: string | null;
  matchedSubject: Subject | null;
}

export interface PreparedAllotmentsBatchPlan {
  items: PreparedAllotmentRecordItem[];
  excludedRows: AllocationImportPreviewRow[];
  recordsToWrite: SubjectAllocation[];
  invalidExistingAllocationIdsToDelete: string[];
  totalSourceRows: number;
  eligibleTheoryRowsCount: number;
  automaticallyMatchedCount: number;
  excludedPracticalCount: number;
  excludedResearchProjectCount: number;
  excludedNonTheoryCount: number;
  excludedInactiveCount?: number;
  newToCreateCount: number;
  existingToUpdateCount: number;
  existingUnchangedCount: number;
  alreadyPublishedMatchedCount: number;
  successfullyLinkedCount: number;
  notAllocatedCount: number;
  facultyIdentityReviewRequiredCount: number;
  curriculumMappingRequiredCount: number;
  academicContextConfirmationRequiredCount: number;
}

export interface CurriculumMatchResolution {
  status: AllocationImportCurriculumStatus;
  statusLabel: string;
  matchedSubject: Subject | null;
  isContextAmbiguous: boolean;
  candidateCount: number;
  candidateSubjects: Subject[];
  eligibility: AllocationSubjectEligibilityResult;
  reason: string | null;
}

export interface PersistedAllocationAuditReport {
  totalInspected: number;
  invalidPracticalAllocations: SubjectAllocation[];
  invalidResearchProjectAllocations: SubjectAllocation[];
  invalidNonTheoryAllocations: SubjectAllocation[];
  invalidAllocationIdsToDelete: string[];
  autoLinkedTheoryUpdates: SubjectAllocation[];
  cleanedDrafts: AllocationDraft[];
  hasIssues: boolean;
}

function shortFnvHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Deterministic Firestore document ID for persisted institutional subject allotments.
 * Preserves the full normalized course code (including AEC/SEC/VAC qualifiers like `BP708T AEC1`)
 * so distinct offerings NEVER collide and re-runs NEVER create duplicate documents.
 */
export function buildImportedAllocationDocId(courseCode: string, sourceSheet?: string): string {
  const normalizedCode = normalizeCourseCodeKey(courseCode);
  const safeCode = normalizedCode
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  const canonical = `${normalizedCode}::${(sourceSheet || '').trim().toLowerCase()}`;
  return `imp_alloc_${safeCode || 'course'}_${shortFnvHash(canonical)}`.slice(0, 120);
}

/**
 * Matches an imported subject allotment row to an existing official Academic Curriculum Subject record.
 *
 * Strict deterministic rules (NEVER uses fuzzy subject-name matching):
 * 1) Reuses persistent Admin manual mappings (`savedMappings`) or previously confirmed `subjectId` mappings.
 * 2) Exact normalized / compact course code match (preserving ALL AEC/SEC/VAC/T/P/RP qualifiers,
 *    e.g., `BP607T AEC1` <-> `BP607TAEC1`).
 * 3) Exact canonical regulation-prefixed course code match (e.g., `26BP101T` <-> `BP101T` for PCI 2026)
 *    while preserving all suffixes verbatim.
 * 4) Filters candidates strictly by any academic context supplied in the imported row
 *    (`programme`, `regulation`, `academicYear`, `year`, `semester`).
 * 5) Enforces Theory-only eligibility: Practical subjects and Research Project courses are
 *    immediately flagged as excluded and never eligible for allocation.
 * 6) Never guesses silently when multiple curriculum contexts remain ambiguous; never invents
 *    incomplete curriculum subjects.
 */
export function matchAllocationRowToCurriculumSubject(
  row: {
    courseCode?: string;
    normalizedCourseCode: string;
    courseName: string;
    programme?: string;
    regulation?: string;
    academicYear?: string;
    year?: number | null;
    semester?: number | null;
  },
  subjects: Subject[],
  savedMappings: CurriculumSubjectMapping[] = [],
  existingAllocations: SubjectAllocation[] = []
): CurriculumMatchResolution {
  const rawCode = (row.courseCode || row.normalizedCourseCode || '').trim();
  const compactRowCode = canonicalCompactCourseCode(rawCode);
  const { regPrefix: rowRegPrefix, baseCode: rowBaseCode } =
    extractRegulationPrefixedCode(compactRowCode);

  const subjectById = new Map(subjects.map((s) => [s.id, s]));

  const buildExcludedResult = (
    elig: AllocationSubjectEligibilityResult,
    matchedSub: Subject | null
  ): CurriculumMatchResolution => {
    const status: AllocationImportCurriculumStatus =
      elig.exclusionCategory === 'research_project'
        ? 'excluded_research_project'
        : elig.exclusionCategory === 'practical'
        ? 'excluded_practical'
        : 'excluded_non_theory';
    const statusLabel =
      elig.exclusionLabel ||
      (status === 'excluded_research_project'
        ? 'Excluded – Research Project'
        : status === 'excluded_practical'
        ? 'Excluded – Practical Subject'
        : 'Excluded – Non-Theory Subject');
    return {
      status,
      statusLabel,
      matchedSubject: matchedSub,
      isContextAmbiguous: false,
      candidateCount: matchedSub ? 1 : 0,
      candidateSubjects: [],
      eligibility: elig,
      reason: elig.reason,
    };
  };

  if (!compactRowCode) {
    const elig = classifyAllocationSubjectEligibility({
      courseCode: rawCode,
      courseName: row.courseName,
    });
    if (!elig.eligible) return buildExcludedResult(elig, null);
    return {
      status: 'requires_curriculum_entry',
      statusLabel: 'Requires Curriculum Entry',
      matchedSubject: null,
      isContextAmbiguous: true,
      candidateCount: 0,
      candidateSubjects: [],
      eligibility: elig,
      reason: 'Missing subject code in imported row — cannot match Academic Curriculum.',
    };
  }

  // 0. Check persistent saved manual mappings (exact compact source code + optional context)
  if (savedMappings.length > 0) {
    const matchingSaved = savedMappings.filter(
      (m) => canonicalCompactCourseCode(m.normalizedSourceCode || m.sourceCourseCode) === compactRowCode
    );
    const contextMatchedSaved = matchingSaved.find((m) => {
      if (row.programme && m.programme && m.programme.toLowerCase() !== row.programme.toLowerCase()) {
        return false;
      }
      if (row.regulation && m.regulation && m.regulation.toLowerCase() !== row.regulation.toLowerCase()) {
        return false;
      }
      if (
        row.academicYear &&
        m.academicYear &&
        m.academicYear.toLowerCase() !== row.academicYear.toLowerCase()
      ) {
        return false;
      }
      if (row.semester && m.semester && m.semester !== row.semester) {
        return false;
      }
      return true;
    });
    const chosenSaved = contextMatchedSaved ?? matchingSaved[0] ?? null;
    if (chosenSaved) {
      const mappedSub = subjectById.get(chosenSaved.subjectId) ?? null;
      if (mappedSub) {
        const elig = classifyAllocationSubjectEligibility({ subject: mappedSub });
        if (!elig.eligible) {
          return buildExcludedResult(elig, mappedSub);
        }
        return {
          status: 'manually_mapped',
          statusLabel: 'Automatically Matched',
          matchedSubject: mappedSub,
          isContextAmbiguous: false,
          candidateCount: 1,
          candidateSubjects: [mappedSub],
          eligibility: elig,
          reason: `Reused saved subject mapping (${rawCode} → ${mappedSub.code} · ${mappedSub.programme} · ${mappedSub.regulation}).`,
        };
      }
    }
  }

  // 1. Exact compact course code match (handles BP101T === BP101T and BP607T AEC1 === BP607TAEC1)
  let codeMatches = subjects.filter(
    (s) => canonicalCompactCourseCode(s.code) === compactRowCode
  );

  // 2. Canonical regulation-prefixed exact code match (e.g., 26BP101T <-> BP101T)
  if (codeMatches.length === 0 && rowBaseCode) {
    const rowRegTwoDigit = extractTwoDigitRegulationYear(row.regulation);
    codeMatches = subjects.filter((s) => {
      const subCompact = canonicalCompactCourseCode(s.code);
      const { regPrefix: subRegPrefix, baseCode: subBaseCode } =
        extractRegulationPrefixedCode(subCompact);
      if (subBaseCode !== rowBaseCode) return false;
      // If both sides carry a 2-digit regulation prefix, they must agree
      if (rowRegPrefix && subRegPrefix && rowRegPrefix !== subRegPrefix) return false;
      // If the imported row explicitly states a regulation year, require prefix compatibility
      if (rowRegTwoDigit && subRegPrefix && subRegPrefix !== rowRegTwoDigit) return false;
      return true;
    });
  }

  // 3. Apply explicit academic context filters when present in the imported row
  const applyContextFilters = (list: Subject[]): Subject[] => {
    let filtered = list;
    if (row.programme?.trim()) {
      const p = row.programme.trim().toLowerCase();
      filtered = filtered.filter((s) => s.programme.trim().toLowerCase() === p);
    }
    if (row.regulation?.trim()) {
      const r = row.regulation.trim().toLowerCase();
      filtered = filtered.filter((s) => s.regulation.trim().toLowerCase() === r);
    }
    if (row.academicYear?.trim()) {
      const ay = row.academicYear.trim().toLowerCase();
      const exactAy = filtered.filter((s) => s.academicYear.trim().toLowerCase() === ay);
      if (exactAy.length > 0) filtered = exactAy;
    }
    if (row.semester) {
      filtered = filtered.filter((s) => s.semester === row.semester);
    } else if (row.year) {
      filtered = filtered.filter((s) => s.year === row.year);
    }
    return filtered;
  };

  const contextFiltered = applyContextFilters(codeMatches);

  // Check if matched curriculum subject(s) are Practical / Research Project / Non-Theory
  if (contextFiltered.length > 0) {
    const eligibleCandidates: Subject[] = [];
    let firstExcluded: { sub: Subject; elig: AllocationSubjectEligibilityResult } | null = null;
    for (const sub of contextFiltered) {
      const elig = classifyAllocationSubjectEligibility({ subject: sub });
      if (elig.eligible) {
        eligibleCandidates.push(sub);
      } else if (!firstExcluded) {
        firstExcluded = { sub, elig };
      }
    }

    if (eligibleCandidates.length === 0 && firstExcluded) {
      return buildExcludedResult(firstExcluded.elig, firstExcluded.sub);
    }

    // Prefer published curriculum subjects when draft and published coexist
    const publishedEligible = eligibleCandidates.filter((s) => s.published);
    const pool = publishedEligible.length > 0 ? publishedEligible : eligibleCandidates;

    if (pool.length === 1) {
      const matched = pool[0];
      return {
        status: 'automatically_matched',
        statusLabel: 'Automatically Matched',
        matchedSubject: matched,
        isContextAmbiguous: false,
        candidateCount: 1,
        candidateSubjects: [matched],
        eligibility: { eligible: true, exclusionCategory: null, exclusionLabel: null, reason: null },
        reason: `Automatically matched to ${matched.code} (${matched.programme} · ${matched.regulation} · Sem ${matched.semester}).`,
      };
    }

    // Multiple eligible curriculum matches: check whether they belong to the same unique academic context
    const uniqueContexts = new Set(
      pool.map(
        (s) =>
          `${s.programme.trim().toLowerCase()}|${s.regulation.trim().toLowerCase()}|${s.academicYear
            .trim()
            .toLowerCase()}|${s.semester}`
      )
    );
    if (uniqueContexts.size === 1) {
      const sorted = [...pool].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
      const matched = sorted[0];
      return {
        status: 'automatically_matched',
        statusLabel: 'Automatically Matched',
        matchedSubject: matched,
        isContextAmbiguous: false,
        candidateCount: 1,
        candidateSubjects: [matched],
        eligibility: { eligible: true, exclusionCategory: null, exclusionLabel: null, reason: null },
        reason: `Automatically matched to ${matched.code} (${matched.programme} · ${matched.regulation} · Sem ${matched.semester}).`,
      };
    }

    // Genuine ambiguity across multiple curriculum contexts — never guess silently
    const contextSummaries = pool
      .slice(0, 4)
      .map((s) => `${s.code} (${s.programme}, ${s.regulation}, ${s.academicYear}, Sem ${s.semester})`)
      .join('; ');
    return {
      status: 'ambiguous_context',
      statusLabel: 'Requires Curriculum Mapping',
      matchedSubject: null,
      isContextAmbiguous: true,
      candidateCount: pool.length,
      candidateSubjects: pool,
      eligibility: { eligible: true, exclusionCategory: null, exclusionLabel: null, reason: null },
      reason: `Multiple Academic Curriculum records match "${rawCode}" across different contexts (${contextSummaries}). Select the exact curriculum subject to save this mapping.`,
    };
  }

  // 4. Check if row is Practical / Research Project / Non-Theory even without a curriculum record
  const rowElig = classifyAllocationSubjectEligibility({
    courseCode: rawCode,
    courseName: row.courseName,
  });
  if (!rowElig.eligible) {
    return buildExcludedResult(rowElig, null);
  }

  // 5. Reuse previously confirmed subjectId mapping from existing allocations if present
  if (existingAllocations.length > 0) {
    const priorLinked = existingAllocations.find(
      (a) =>
        a.subjectId &&
        a.curriculumMappingStatus === 'matched' &&
        (canonicalCompactCourseCode(a.importRowKey || a.subjectCode) === compactRowCode ||
          canonicalCompactCourseCode(a.subjectCode) === compactRowCode)
    );
    if (priorLinked) {
      const mappedSub = subjectById.get(priorLinked.subjectId) ?? null;
      if (mappedSub && isEligibleTheorySubject(mappedSub)) {
        return {
          status: 'manually_mapped',
          statusLabel: 'Automatically Matched',
          matchedSubject: mappedSub,
          isContextAmbiguous: false,
          candidateCount: 1,
          candidateSubjects: [mappedSub],
          eligibility: { eligible: true, exclusionCategory: null, exclusionLabel: null, reason: null },
          reason: `Reused prior verified allocation mapping (${rawCode} → ${mappedSub.code}).`,
        };
      }
    }
  }

  // 6. Unmatched eligible Theory subject — explain exact reason
  const reason =
    codeMatches.length > 0
      ? `Subject code "${rawCode}" exists in Academic Curriculum but does not match the imported academic context (${[
          row.programme,
          row.regulation,
          row.academicYear,
          row.semester ? `Sem ${row.semester}` : '',
        ]
          .filter(Boolean)
          .join(' · ')}).`
      : subjects.length === 0
      ? `Academic Curriculum has no imported subjects yet. Import and publish the official LOCF curriculum first.`
      : `Subject code "${rawCode}" was not found in Academic Curriculum. Add it to the official Academic Curriculum first, or select an existing Theory curriculum subject if the code differs.`;

  return {
    status: 'requires_curriculum_entry',
    statusLabel: 'Requires Curriculum Entry',
    matchedSubject: null,
    isContextAmbiguous: false,
    candidateCount: 0,
    candidateSubjects: [],
    eligibility: rowElig,
    reason,
  };
}

function isAllocationPublishedActive(a: SubjectAllocation): boolean {
  return Boolean(a.approved) && (!a.allocationStatus || a.allocationStatus === 'published');
}

function hasMaterialAllocationDiff(a: SubjectAllocation, b: SubjectAllocation): boolean {
  return (
    (a.subjectId || '') !== (b.subjectId || '') ||
    (a.subjectCode || '') !== (b.subjectCode || '') ||
    (a.subjectName || '') !== (b.subjectName || '') ||
    (a.department || '') !== (b.department || '') ||
    (a.facultyProfileId || '') !== (b.facultyProfileId || '') ||
    (a.facultyCode || '') !== (b.facultyCode || '') ||
    (a.facultyEmail || '') !== (b.facultyEmail || '') ||
    (a.facultyDisplayName || '') !== (b.facultyDisplayName || '') ||
    (a.programme || '') !== (b.programme || '') ||
    (a.regulation || '') !== (b.regulation || '') ||
    (a.academicYear || '') !== (b.academicYear || '') ||
    (a.batch || '') !== (b.batch || '') ||
    (a.semester ?? null) !== (b.semester ?? null) ||
    (a.allocationStatus || '') !== (b.allocationStatus || '') ||
    (a.matchStatus || '') !== (b.matchStatus || '') ||
    (a.curriculumMappingStatus || '') !== (b.curriculumMappingStatus || '') ||
    (a.academicContextStatus || '') !== (b.academicContextStatus || '')
  );
}

/**
 * Audits existing persisted `allocations` and `allocationDrafts`:
 * 1) Identifies ALL Practical and Research Project allocations that must be removed from Faculty Allocation.
 * 2) Automatically links existing valid Theory allocations stuck in `requires_curriculum_mapping`
 *    whenever an exact unambiguous match exists in Academic Curriculum (or saved mappings).
 * 3) Strips any invalid non-Theory entries from unpublished `allocationDrafts`.
 *
 * Strictly preserves: Faculty Master records, faculty credentials, valid theory allocations,
 * official Academic Curriculum subjects, and historical exam/question-bank records.
 */
export function auditPersistedAllocations(params: {
  allocations: SubjectAllocation[];
  allocationDrafts?: AllocationDraft[];
  subjects: Subject[];
  savedMappings?: CurriculumSubjectMapping[];
  adminUser?: AuthUser | null;
  nowIso?: string;
}): PersistedAllocationAuditReport {
  const {
    allocations,
    allocationDrafts = [],
    subjects,
    savedMappings = [],
    adminUser,
    nowIso = new Date().toISOString(),
  } = params;

  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const actor = adminUser
    ? (adminUser.displayName || adminUser.username || 'Admin').slice(0, 160)
    : 'Admin';

  const invalidPracticalAllocations: SubjectAllocation[] = [];
  const invalidResearchProjectAllocations: SubjectAllocation[] = [];
  const invalidNonTheoryAllocations: SubjectAllocation[] = [];
  const autoLinkedTheoryUpdates: SubjectAllocation[] = [];

  // Index curriculum subjects by canonical compact code and regulation-stripped base code
  // so unlinked legacy allocations can be checked precisely against curriculum classification.
  const subjectsByCompactCode = new Map<string, Subject[]>();
  const subjectsByBaseCode = new Map<string, Subject[]>();
  for (const sub of subjects) {
    const compact = canonicalCompactCourseCode(sub.code);
    if (compact) {
      const list = subjectsByCompactCode.get(compact) ?? [];
      list.push(sub);
      subjectsByCompactCode.set(compact, list);
      const { baseCode } = extractRegulationPrefixedCode(compact);
      if (baseCode) {
        const bList = subjectsByBaseCode.get(baseCode) ?? [];
        bList.push(sub);
        subjectsByBaseCode.set(baseCode, bList);
      }
    }
  }

  const resolveCurriculumSubjectByCode = (codeRaw?: string | null): Subject | null => {
    const compact = canonicalCompactCourseCode(codeRaw);
    if (!compact) return null;
    const exactMatches = subjectsByCompactCode.get(compact) ?? [];
    if (exactMatches.length > 0) {
      const nonTheory = exactMatches.find((s) => s.classification !== 'Theory');
      if (nonTheory) return nonTheory;
      if (exactMatches.length === 1) return exactMatches[0];
    }
    const { baseCode } = extractRegulationPrefixedCode(compact);
    if (baseCode) {
      const baseMatches = subjectsByBaseCode.get(baseCode) ?? [];
      if (baseMatches.length > 0 && baseMatches.every((s) => s.classification !== 'Theory')) {
        return baseMatches[0];
      }
    }
    return null;
  };

  for (const alloc of allocations) {
    const directLinkedSub = alloc.subjectId ? subjectById.get(alloc.subjectId) ?? null : null;
    const codeLinkedSub =
      directLinkedSub ??
      resolveCurriculumSubjectByCode(alloc.subjectCode) ??
      resolveCurriculumSubjectByCode(alloc.importRowKey);
    const elig = classifyAllocationRecordEligibility(
      {
        subjectId: alloc.subjectId,
        subjectCode: alloc.subjectCode || alloc.importRowKey || '',
        subjectName: alloc.subjectName,
      },
      codeLinkedSub
    );

    if (!elig.eligible) {
      if (elig.exclusionCategory === 'research_project') {
        invalidResearchProjectAllocations.push(alloc);
      } else if (elig.exclusionCategory === 'practical') {
        invalidPracticalAllocations.push(alloc);
      } else {
        invalidNonTheoryAllocations.push(alloc);
      }
      continue;
    }

    // Check if an existing valid Theory allocation is missing curriculum linkage or official metadata
    const needsLink =
      !alloc.subjectId ||
      !directLinkedSub ||
      alloc.curriculumMappingStatus === 'requires_curriculum_mapping';

    if (needsLink && subjects.length > 0) {
      const resolution = matchAllocationRowToCurriculumSubject(
        {
          courseCode: alloc.importRowKey || alloc.subjectCode,
          normalizedCourseCode: normalizeCourseCodeKey(alloc.importRowKey || alloc.subjectCode),
          courseName: alloc.subjectName || alloc.subjectCode || '',
          programme: alloc.programme,
          regulation: alloc.regulation,
          academicYear: alloc.academicYear,
          year: alloc.year,
          semester: alloc.semester,
        },
        subjects,
        savedMappings,
        allocations
      );

      if (!resolution.eligibility.eligible) {
        if (resolution.eligibility.exclusionCategory === 'research_project') {
          invalidResearchProjectAllocations.push(alloc);
        } else if (resolution.eligibility.exclusionCategory === 'practical') {
          invalidPracticalAllocations.push(alloc);
        } else {
          invalidNonTheoryAllocations.push(alloc);
        }
        continue;
      }

      if (resolution.matchedSubject && !resolution.isContextAmbiguous) {
        const sub = resolution.matchedSubject;
        const updated: SubjectAllocation = {
          ...alloc,
          subjectId: sub.id,
          subjectCode: sub.code.slice(0, 40),
          subjectName: sub.name.slice(0, 260),
          programme: (alloc.programme?.trim() || sub.programme || '').slice(0, 120) || undefined,
          regulation: (alloc.regulation?.trim() || sub.regulation || '').slice(0, 120) || undefined,
          academicYear: (alloc.academicYear?.trim() || sub.academicYear || '').slice(0, 40),
          year: alloc.year ?? sub.year,
          semester: alloc.semester ?? sub.semester,
          credits: sub.credits,
          curriculumMappingStatus: 'matched',
          updatedBy: actor,
          updatedAt: nowIso,
        };
        if (hasMaterialAllocationDiff(alloc, updated)) {
          autoLinkedTheoryUpdates.push(updated);
        }
      }
    }
  }

  // Strip any invalid Practical / Research Project entries from AllocationDrafts
  const cleanedDrafts: AllocationDraft[] = [];
  for (const draft of allocationDrafts) {
    const validEntries = draft.entries.filter((e) => {
      const linked =
        (e.subjectId ? subjectById.get(e.subjectId) : undefined) ??
        resolveCurriculumSubjectByCode(e.subjectCode);
      return classifyAllocationSubjectEligibility({
        subject: linked,
        courseCode: e.subjectCode,
        courseName: e.subjectName,
      }).eligible;
    });
    if (validEntries.length !== draft.entries.length) {
      cleanedDrafts.push({
        ...draft,
        entries: validEntries,
        updatedBy: actor,
        updatedAt: nowIso,
      });
    }
  }

  const invalidAllocationIdsToDelete = [
    ...invalidPracticalAllocations.map((a) => a.id),
    ...invalidResearchProjectAllocations.map((a) => a.id),
    ...invalidNonTheoryAllocations.map((a) => a.id),
  ];

  return {
    totalInspected: allocations.length,
    invalidPracticalAllocations,
    invalidResearchProjectAllocations,
    invalidNonTheoryAllocations,
    invalidAllocationIdsToDelete,
    autoLinkedTheoryUpdates,
    cleanedDrafts,
    hasIssues:
      invalidAllocationIdsToDelete.length > 0 ||
      autoLinkedTheoryUpdates.length > 0 ||
      cleanedDrafts.length > 0,
  };
}

/**
 * Prepares eligible Theory subject allotment rows for persistent storage in the Firestore
 * `allocations` collection as unpublished Admin-managed records (`approved: false`), while:
 * - Strictly EXCLUDING all Practical subjects and Research Project rows (never writing them).
 * - Automatically linking exact Academic Curriculum matches (including canonical regulation prefix
 *   and saved manual mappings) without asking Admin to remap.
 * - Preventing duplicate allocations against already-published or previously-imported records.
 * - Collecting IDs of any stale previously-persisted Practical / Research Project allocations
 *   so they are cleanly deleted during import/reconciliation.
 */
export function prepareAllInstitutionalAllocationsForPersistence(params: {
  allocationPreview: AllocationImportPreview;
  facultyProfiles: FacultyProfile[];
  subjects: Subject[];
  subjectActivations?: SubjectActivation[];
  existingAllocations: SubjectAllocation[];
  savedMappings?: CurriculumSubjectMapping[];
  adminUser: AuthUser;
  importBatchRef?: string;
  nowIso?: string;
}): PreparedAllotmentsBatchPlan {
  const {
    allocationPreview,
    facultyProfiles,
    subjects,
    subjectActivations = [],
    existingAllocations,
    savedMappings = [],
    adminUser,
    importBatchRef = EXPECTED_IMPORT_FILES.json,
  } = params;

  const now = params.nowIso || new Date().toISOString();
  const actor = (adminUser.displayName || adminUser.username || 'Admin').slice(0, 160);

  const profileByCode = new Map<string, FacultyProfile>();
  const profileById = new Map<string, FacultyProfile>();
  const profileByEmail = new Map<string, FacultyProfile>();
  for (const p of facultyProfiles) {
    profileById.set(p.id, p);
    const ck = facultyIdKey(p.facultyCode);
    if (ck && !profileByCode.has(ck)) profileByCode.set(ck, p);
    const em = (p.email || '').trim().toLowerCase();
    if (em && !profileByEmail.has(em)) profileByEmail.set(em, p);
  }

  const subjectById = new Map(subjects.map((s) => [s.id, s]));

  // Audit any pre-existing invalid Practical / Research Project allocations for cleanup
  const preAudit = auditPersistedAllocations({
    allocations: existingAllocations,
    subjects,
    savedMappings,
    adminUser,
    nowIso: now,
  });
  const invalidIdSet = new Set(preAudit.invalidAllocationIdsToDelete);

  // Index existing valid allocations to prevent duplicates and preserve Admin resolutions
  const existingById = new Map<string, SubjectAllocation>();
  const existingImportedByCompactCode = new Map<string, SubjectAllocation>();
  const existingImportedBySubjectId = new Map<string, SubjectAllocation>();
  const existingPublishedByCompactCode = new Map<string, SubjectAllocation[]>();
  const existingPublishedBySubjectId = new Map<string, SubjectAllocation[]>();

  for (const alloc of existingAllocations) {
    if (invalidIdSet.has(alloc.id)) continue;
    existingById.set(alloc.id, alloc);
    const compactCode = canonicalCompactCourseCode(alloc.subjectCode);
    const compactRowKey = canonicalCompactCourseCode(alloc.importRowKey);

    if (isAllocationPublishedActive(alloc)) {
      for (const ck of [compactCode, compactRowKey].filter(Boolean)) {
        const list = existingPublishedByCompactCode.get(ck) ?? [];
        list.push(alloc);
        existingPublishedByCompactCode.set(ck, list);
      }
      if (alloc.subjectId) {
        const list = existingPublishedBySubjectId.get(alloc.subjectId) ?? [];
        list.push(alloc);
        existingPublishedBySubjectId.set(alloc.subjectId, list);
      }
    } else {
      if (compactCode && !existingImportedByCompactCode.has(compactCode)) {
        existingImportedByCompactCode.set(compactCode, alloc);
      }
      if (compactRowKey && !existingImportedByCompactCode.has(compactRowKey)) {
        existingImportedByCompactCode.set(compactRowKey, alloc);
      }
      if (alloc.subjectId && !existingImportedBySubjectId.has(alloc.subjectId)) {
        existingImportedBySubjectId.set(alloc.subjectId, alloc);
      }
    }
  }

  const items: PreparedAllotmentRecordItem[] = [];
  const excludedRows: AllocationImportPreviewRow[] = [];
  const recordsToWrite: SubjectAllocation[] = [];

  let eligibleTheoryRowsCount = 0;
  let automaticallyMatchedCount = 0;
  let excludedPracticalCount = 0;
  let excludedResearchProjectCount = 0;
  let excludedNonTheoryCount = 0;
  let excludedInactiveCount = 0;
  let newToCreateCount = 0;
  let existingToUpdateCount = 0;
  let existingUnchangedCount = 0;
  let alreadyPublishedMatchedCount = 0;
  let successfullyLinkedCount = 0;
  let notAllocatedCount = 0;
  let facultyIdentityReviewRequiredCount = 0;
  let curriculumMappingRequiredCount = 0;
  let academicContextConfirmationRequiredCount = 0;

  for (const row of allocationPreview.rows) {
    // 0. Hard Theory-only enforcement — NEVER create allocation records for Practical or Research Project
    if (!row.eligibility.eligible) {
      excludedRows.push(row);
      if (row.eligibility.exclusionCategory === 'research_project') {
        excludedResearchProjectCount++;
      } else if (row.eligibility.exclusionCategory === 'practical') {
        excludedPracticalCount++;
      } else {
        excludedNonTheoryCount++;
      }
      continue;
    }

    // Re-verify against latest curriculum + saved mappings
    const resolution = matchAllocationRowToCurriculumSubject(
      {
        courseCode: row.courseCode,
        normalizedCourseCode: row.normalizedCourseCode,
        courseName: row.courseName,
        programme: row.sourceProgramme || undefined,
        regulation: row.sourceRegulation || undefined,
        academicYear: row.sourceAcademicYear || undefined,
        year: row.sourceYear ?? undefined,
        semester: row.sourceSemester ?? undefined,
      },
      subjects,
      savedMappings,
      existingAllocations
    );

    if (!resolution.eligibility.eligible) {
      excludedRows.push(row);
      if (resolution.eligibility.exclusionCategory === 'research_project') {
        excludedResearchProjectCount++;
      } else if (resolution.eligibility.exclusionCategory === 'practical') {
        excludedPracticalCount++;
      } else {
        excludedNonTheoryCount++;
      }
      continue;
    }

    eligibleTheoryRowsCount++;

    const docId = buildImportedAllocationDocId(row.courseCode, row.sourceSheet);
    let matchedSubject: Subject | null = resolution.matchedSubject;
    let isContextAmbiguous = resolution.isContextAmbiguous;

    let existingImported: SubjectAllocation | null = existingById.get(docId) ?? null;
    if (!existingImported && matchedSubject) {
      existingImported = existingImportedBySubjectId.get(matchedSubject.id) ?? null;
    }
    if (!existingImported) {
      existingImported = existingImportedByCompactCode.get(row.compactCourseCode) ?? null;
    }

    // Preserve prior explicit Admin manual curriculum mapping if still valid eligible Theory
    if (
      !matchedSubject &&
      existingImported?.subjectId &&
      existingImported.curriculumMappingStatus === 'matched' &&
      subjectById.has(existingImported.subjectId)
    ) {
      const priorSub = subjectById.get(existingImported.subjectId)!;
      if (isEligibleTheorySubject(priorSub)) {
        matchedSubject = priorSub;
        isContextAmbiguous = false;
      }
    }

    if (matchedSubject) {
      // Enforce SubjectActivation for NEW allocations: never create a brand-new allocation for a
      // subject marked Inactive in Subject Management, while strictly preserving existing records.
      const activationYear =
        row.sourceAcademicYear ||
        existingImported?.academicYear ||
        matchedSubject.academicYear ||
        undefined;
      const activationBatch = existingImported?.batch || undefined;
      const isActiveForExam =
        subjectActivations.length === 0 ||
        isSubjectActiveForExamContext(matchedSubject, subjectActivations, activationYear, activationBatch);
      if (!isActiveForExam && !existingImported) {
        eligibleTheoryRowsCount = Math.max(0, eligibleTheoryRowsCount - 1);
        excludedRows.push(row);
        excludedInactiveCount++;
        continue;
      }
      automaticallyMatchedCount++;
    }

    // 2. Check if an active PUBLISHED allocation already exists for this exact subject & faculty
    const publishedCandidates = [
      ...(matchedSubject ? existingPublishedBySubjectId.get(matchedSubject.id) ?? [] : []),
      ...(existingPublishedByCompactCode.get(row.compactCourseCode) ?? []),
      ...(matchedSubject
        ? existingPublishedByCompactCode.get(canonicalCompactCourseCode(matchedSubject.code)) ?? []
        : []),
    ];
    const targetCodeKey = facultyIdKey(row.matchedFacultyId);
    const matchingPublished = publishedCandidates.find((pub) => {
      if (row.category === 'not_allocated') return false;
      if (!targetCodeKey) return false;
      return (
        facultyIdKey(pub.facultyCode) === targetCodeKey ||
        facultyIdKey(pub.facultyUsername) === targetCodeKey
      );
    });

    if (matchingPublished) {
      alreadyPublishedMatchedCount++;
      successfullyLinkedCount++;
      items.push({
        sourceRow: row,
        record: matchingPublished,
        action: 'skip_already_published',
        existingId: matchingPublished.id,
        matchedSubject:
          (matchingPublished.subjectId ? subjectById.get(matchingPublished.subjectId) : null) ??
          matchedSubject,
      });
      continue;
    }

    // 3. Faculty Master resolution (strictly by matched_faculty_id or explicit Admin resolution)
    let resolvedProfile: FacultyProfile | null = null;
    let matchStatus: SubjectAllocation['matchStatus'];

    if (
      existingImported?.matchStatus === 'admin_resolved' &&
      existingImported.facultyProfileId &&
      profileById.has(existingImported.facultyProfileId)
    ) {
      resolvedProfile = profileById.get(existingImported.facultyProfileId)!;
      matchStatus = 'admin_resolved';
    } else if (row.category === 'not_allocated') {
      resolvedProfile = null;
      matchStatus = 'not_allocated';
    } else if (row.category === 'review_required') {
      if (row.resolvedProfile && profileById.has(row.resolvedProfile.id)) {
        resolvedProfile = profileById.get(row.resolvedProfile.id)!;
        matchStatus = 'admin_resolved';
      } else {
        resolvedProfile = null;
        matchStatus = 'review_no_exact_email_match';
      }
    } else {
      // category === 'matched' — strictly match by supplied matched_faculty_id or exact official email (never by name)
      const byId = targetCodeKey ? profileByCode.get(targetCodeKey) ?? null : null;
      const officialEmailKey = (row.matchedOfficialEmail || row.facultyEmailSource || '')
        .trim()
        .toLowerCase();
      const byEmail = !byId && officialEmailKey ? profileByEmail.get(officialEmailKey) ?? null : null;
      const matchedProfile = byId ?? byEmail;
      if (matchedProfile) {
        resolvedProfile = matchedProfile;
        matchStatus = 'matched_by_exact_email';
      } else {
        resolvedProfile = null;
        matchStatus = 'review_no_exact_email_match';
      }
    }

    // 4. Curriculum & Academic Context verification (retrieve official metadata from matched curriculum record)
    const curriculumMappingStatus: SubjectAllocation['curriculumMappingStatus'] = matchedSubject
      ? 'matched'
      : 'requires_curriculum_mapping';

    const resolvedProgramme =
      existingImported?.programme?.trim() ||
      row.sourceProgramme ||
      (!isContextAmbiguous && matchedSubject?.programme ? matchedSubject.programme : '');
    const resolvedRegulation =
      existingImported?.regulation?.trim() ||
      row.sourceRegulation ||
      (!isContextAmbiguous && matchedSubject?.regulation ? matchedSubject.regulation : '');
    const resolvedAcademicYear =
      existingImported?.academicYear?.trim() ||
      row.sourceAcademicYear ||
      (!isContextAmbiguous && matchedSubject?.academicYear ? matchedSubject.academicYear : '');
    const resolvedBatch = existingImported?.batch?.trim() || row.sourceBatch || '';
    const resolvedSemester =
      existingImported?.semester ??
      row.sourceSemester ??
      (!isContextAmbiguous && matchedSubject?.semester ? matchedSubject.semester : undefined);
    const resolvedYear =
      existingImported?.year ??
      row.sourceYear ??
      (!isContextAmbiguous && matchedSubject?.year
        ? matchedSubject.year
        : resolvedSemester
        ? Math.ceil(resolvedSemester / 2)
        : undefined);

    const hasCompleteVerifiedContext = Boolean(
      resolvedProgramme &&
        resolvedRegulation &&
        resolvedAcademicYear &&
        resolvedBatch &&
        resolvedSemester &&
        matchedSubject
    );
    const academicContextStatus: SubjectAllocation['academicContextStatus'] =
      hasCompleteVerifiedContext && existingImported?.academicContextStatus === 'verified'
        ? 'verified'
        : 'requires_admin_confirmation';

    const canonicalCode = resolvedProfile ? normalizeFacultyId(resolvedProfile.facultyCode) : '';
    const allocationStatus: SubjectAllocation['allocationStatus'] =
      matchStatus === 'not_allocated'
        ? 'not_allocated'
        : existingImported?.allocationStatus === 'draft'
        ? 'draft'
        : 'imported';

    const department =
      (row.department || row.sourceSheet || existingImported?.department || 'General')
        .trim()
        .slice(0, 160);

    const rawExistingId = (existingImported?.id || '').trim();
    const safeDocId =
      rawExistingId.length >= 1 &&
      rawExistingId.length <= 128 &&
      /^[A-Za-z0-9_.-]+$/.test(rawExistingId)
        ? rawExistingId
        : docId;
    const safeContextKey = (existingImported?.contextKey || '').trim().slice(0, 128) || undefined;
    const safeProgramme = resolvedProgramme.trim().slice(0, 120) || undefined;
    const safeRegulation = resolvedRegulation.trim().slice(0, 120) || undefined;
    const safeAcademicYear = resolvedAcademicYear.trim().slice(0, 40);
    const safeBatch = resolvedBatch.trim().slice(0, 64);
    const safeYear =
      typeof resolvedYear === 'number' &&
      Number.isInteger(resolvedYear) &&
      resolvedYear >= 1 &&
      resolvedYear <= 8
        ? resolvedYear
        : undefined;
    const safeSemester =
      typeof resolvedSemester === 'number' &&
      Number.isInteger(resolvedSemester) &&
      resolvedSemester >= 1 &&
      resolvedSemester <= 16
        ? resolvedSemester
        : undefined;
    const rawCredits = matchedSubject?.credits;
    const safeCredits =
      typeof rawCredits === 'number' &&
      Number.isFinite(rawCredits) &&
      rawCredits >= 0 &&
      rawCredits <= 12
        ? rawCredits
        : undefined;

    const nextRecord: SubjectAllocation = {
      id: safeDocId,
      contextKey: safeContextKey,
      programme: safeProgramme,
      regulation: safeRegulation,
      year: safeYear,
      semester: safeSemester,
      department,
      sourceSheet:
        (row.sourceSheet || existingImported?.sourceSheet || '').trim().slice(0, 120) || undefined,
      facultyProfileId: resolvedProfile?.id ? resolvedProfile.id.trim().slice(0, 128) : undefined,
      facultyCode: canonicalCode ? canonicalCode.slice(0, 40) : undefined,
      facultyUid: resolvedProfile
        ? buildDeterministicFacultyUid(
            canonicalCode || resolvedProfile.username,
            resolvedProfile.authUid
          ).slice(0, 128)
        : '',
      facultyEmail: resolvedProfile ? resolvedProfile.email.toLowerCase().slice(0, 254) : '',
      facultyUsername: canonicalCode ? canonicalCode.slice(0, 80) : '',
      facultyDisplayName: resolvedProfile ? resolvedProfile.fullName.slice(0, 160) : undefined,
      subjectId: (matchedSubject?.id || '').trim().slice(0, 128),
      subjectCode: (matchedSubject?.code || row.courseCode).trim().slice(0, 40),
      subjectName: (matchedSubject?.name || row.courseName || row.courseCode).trim().slice(0, 260),
      credits: safeCredits,
      batch: safeBatch,
      academicYear: safeAcademicYear,
      // Strictly unpublished until Admin confirms context and explicitly publishes
      approved: false,
      allocationStatus,
      importSource: 'institutional_import',
      importRowKey: row.normalizedCourseCode.slice(0, 128),
      importBatchRef: importBatchRef.slice(0, 128),
      importedAt: (existingImported?.importedAt || now).slice(0, 64),
      matchStatus,
      sourceFacultyName: row.facultyNameSource ? row.facultyNameSource.slice(0, 160) : null,
      sourceFacultyEmail: row.facultyEmailSource ? row.facultyEmailSource.slice(0, 254) : null,
      matchedFacultyIdSource: row.matchedFacultyId ? row.matchedFacultyId.slice(0, 40) : null,
      curriculumMappingStatus,
      academicContextStatus,
      createdBy: (existingImported?.createdBy || actor).slice(0, 160),
      createdAt: (existingImported?.createdAt || now).slice(0, 64),
      updatedBy: actor.slice(0, 160),
      updatedAt: now.slice(0, 64),
    };

    // Update counters
    if (resolvedProfile) {
      successfullyLinkedCount++;
    } else if (matchStatus === 'not_allocated') {
      notAllocatedCount++;
    } else {
      facultyIdentityReviewRequiredCount++;
    }

    if (curriculumMappingStatus === 'requires_curriculum_mapping') {
      curriculumMappingRequiredCount++;
    }
    if (academicContextStatus === 'requires_admin_confirmation') {
      academicContextConfirmationRequiredCount++;
    }

    if (!existingImported) {
      newToCreateCount++;
      recordsToWrite.push(nextRecord);
      items.push({
        sourceRow: row,
        record: nextRecord,
        action: 'create_new',
        existingId: null,
        matchedSubject,
      });
    } else if (existingImported.importSource === 'manual') {
      // Preserve manually maintained allocations without overwriting them during institutional import
      existingUnchangedCount++;
      items.push({
        sourceRow: row,
        record: existingImported,
        action: 'skip_existing_unchanged',
        existingId: existingImported.id,
        matchedSubject,
      });
    } else if (hasMaterialAllocationDiff(existingImported, nextRecord)) {
      existingToUpdateCount++;
      recordsToWrite.push(nextRecord);
      items.push({
        sourceRow: row,
        record: nextRecord,
        action: 'update_existing',
        existingId: existingImported.id,
        matchedSubject,
      });
    } else {
      existingUnchangedCount++;
      items.push({
        sourceRow: row,
        record: existingImported,
        action: 'skip_existing_unchanged',
        existingId: existingImported.id,
        matchedSubject,
      });
    }
  }

  return {
    items,
    excludedRows,
    recordsToWrite,
    invalidExistingAllocationIdsToDelete: preAudit.invalidAllocationIdsToDelete,
    totalSourceRows: allocationPreview.rows.length,
    eligibleTheoryRowsCount,
    automaticallyMatchedCount,
    excludedPracticalCount,
    excludedResearchProjectCount,
    excludedNonTheoryCount,
    excludedInactiveCount,
    newToCreateCount,
    existingToUpdateCount,
    existingUnchangedCount,
    alreadyPublishedMatchedCount,
    successfullyLinkedCount,
    notAllocatedCount,
    facultyIdentityReviewRequiredCount,
    curriculumMappingRequiredCount,
    academicContextConfirmationRequiredCount,
  };
}

/**
 * Reconciles eligible Theory allotment rows against the ACTUAL persisted allocation documents
 * verified in Firestore (or IndexedDB when offline) after the import write completes.
 * Never fabricates counts — every metric is computed directly from verified persisted documents.
 */
export function buildAllocationReconciliationReport(params: {
  plan: PreparedAllotmentsBatchPlan;
  persistedAllocations: SubjectAllocation[];
  failedWrites: AllocationWriteFailure[];
  removedInvalidAllocationsCount?: number;
  cloudVerified: boolean;
  importBatchRef?: string;
  executedAt?: string;
}): AllocationReconciliationReport {
  const {
    plan,
    persistedAllocations,
    failedWrites,
    removedInvalidAllocationsCount = 0,
    cloudVerified,
    importBatchRef = EXPECTED_IMPORT_FILES.json,
    executedAt = new Date().toISOString(),
  } = params;

  const persistedById = new Map(persistedAllocations.map((a) => [a.id, a]));
  const failedIdSet = new Set(failedWrites.map((f) => f.allocationId));

  let successfullyLinkedCount = 0;
  let existingAllocationsMatchedCount = 0;
  let newAllocationsCreatedCount = 0;
  let updatedExistingCount = 0;
  let notAllocatedCount = 0;
  let facultyIdentityReviewRequiredCount = 0;
  let curriculumMappingRequiredCount = 0;
  let academicContextConfirmationRequiredCount = 0;
  let publishedAlreadyCount = 0;
  let verifiedPersistedCount = 0;

  for (const item of plan.items) {
    if (failedIdSet.has(item.record.id)) {
      continue;
    }
    const stored = persistedById.get(item.record.id);
    if (!stored) {
      continue;
    }

    verifiedPersistedCount++;

    if (item.action === 'create_new') {
      newAllocationsCreatedCount++;
    } else if (item.action === 'update_existing') {
      existingAllocationsMatchedCount++;
      updatedExistingCount++;
    } else if (item.action === 'skip_already_published') {
      existingAllocationsMatchedCount++;
      publishedAlreadyCount++;
    } else {
      existingAllocationsMatchedCount++;
    }

    const isLinked = Boolean(stored.facultyProfileId || (isAllocationPublishedActive(stored) && stored.facultyCode));
    if (isLinked) {
      successfullyLinkedCount++;
    } else if (stored.matchStatus === 'not_allocated' || stored.allocationStatus === 'not_allocated') {
      notAllocatedCount++;
    } else {
      facultyIdentityReviewRequiredCount++;
    }

    if (
      stored.curriculumMappingStatus === 'requires_curriculum_mapping' ||
      (!stored.subjectId && !isAllocationPublishedActive(stored))
    ) {
      curriculumMappingRequiredCount++;
    }
    if (
      stored.academicContextStatus === 'requires_admin_confirmation' ||
      (!isAllocationPublishedActive(stored) &&
        (!stored.programme || !stored.regulation || !stored.academicYear || !stored.batch || !stored.semester))
    ) {
      academicContextConfirmationRequiredCount++;
    }
  }

  return {
    executedAt,
    importBatchRef,
    cloudVerified,
    totalSourceRows: plan.totalSourceRows,
    eligibleTheoryRowsCount: plan.eligibleTheoryRowsCount,
    automaticallyMatchedCount: plan.automaticallyMatchedCount,
    excludedPracticalCount: plan.excludedPracticalCount,
    excludedResearchProjectCount: plan.excludedResearchProjectCount,
    excludedNonTheoryCount: plan.excludedNonTheoryCount,
    removedInvalidAllocationsCount,
    successfullyLinkedCount,
    existingAllocationsMatchedCount,
    newAllocationsCreatedCount,
    updatedExistingCount,
    notAllocatedCount,
    facultyIdentityReviewRequiredCount,
    curriculumMappingRequiredCount,
    academicContextConfirmationRequiredCount,
    publishedAlreadyCount,
    failedWritesCount: failedWrites.length,
    failedWrites,
    verifiedPersistedCount,
  };
}

const FIRESTORE_VALID_ID_REGEX = /^[A-Za-z0-9_.-]+$/;
const ALLOCATION_RULE_ALLOWED_KEYS = new Set<string>([
  'id',
  'contextKey',
  'programme',
  'regulation',
  'year',
  'semester',
  'department',
  'sourceSheet',
  'facultyProfileId',
  'facultyCode',
  'facultyUid',
  'facultyEmail',
  'facultyUsername',
  'facultyDisplayName',
  'subjectId',
  'subjectCode',
  'subjectName',
  'credits',
  'batch',
  'academicYear',
  'approved',
  'allocationStatus',
  'publishedVersion',
  'importSource',
  'importRowKey',
  'importBatchRef',
  'importedAt',
  'matchStatus',
  'sourceFacultyName',
  'sourceFacultyEmail',
  'matchedFacultyIdSource',
  'curriculumMappingStatus',
  'academicContextStatus',
  'createdBy',
  'createdAt',
  'updatedBy',
  'updatedAt',
  'publishedBy',
  'publishedAt',
]);

const ALLOCATION_STRING_LIMITS: Record<string, number> = {
  contextKey: 128,
  programme: 120,
  regulation: 120,
  department: 160,
  sourceSheet: 120,
  facultyProfileId: 128,
  facultyCode: 40,
  facultyUid: 128,
  facultyEmail: 254,
  facultyUsername: 120,
  facultyDisplayName: 160,
  subjectId: 128,
  subjectCode: 40,
  subjectName: 260,
  batch: 64,
  academicYear: 40,
  importRowKey: 128,
  importBatchRef: 128,
  importedAt: 64,
  sourceFacultyName: 160,
  sourceFacultyEmail: 254,
  matchedFacultyIdSource: 40,
  createdBy: 160,
  createdAt: 64,
  updatedBy: 160,
  publishedBy: 160,
  publishedAt: 64,
};

const VALID_ALLOCATION_STATUSES = new Set<string>([
  'published',
  'revoked',
  'imported',
  'draft',
  'not_allocated',
]);
const VALID_ALLOCATION_MATCH_STATUSES = new Set<string>([
  'matched_by_exact_email',
  'review_no_exact_email_match',
  'not_allocated',
  'admin_resolved',
]);

/**
 * Mirrors `firestore.rules` `isValidId()` and `isValidAllocation()` locally before any write
 * so invalid payloads are caught and reported without weakening security rules.
 */
export function validateAllocationPayloadAgainstRules(rec: SubjectAllocation): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  const data = rec as unknown as Record<string, unknown>;
  const presentKeys = Object.keys(data).filter((k) => data[k] !== undefined);

  if (
    typeof rec.id !== 'string' ||
    rec.id.length < 1 ||
    rec.id.length > 128 ||
    !FIRESTORE_VALID_ID_REGEX.test(rec.id)
  ) {
    errors.push(`Invalid document id "${String(rec.id)}".`);
  }

  for (const key of presentKeys) {
    if (!ALLOCATION_RULE_ALLOWED_KEYS.has(key)) {
      errors.push(`Disallowed key "${key}".`);
    }
  }

  if (typeof rec.approved !== 'boolean') {
    errors.push('Field "approved" must be a boolean.');
  }
  if (typeof rec.updatedAt !== 'string' || rec.updatedAt.length < 1 || rec.updatedAt.length > 64) {
    errors.push('Field "updatedAt" must be a non-empty string (<= 64 chars).');
  }

  for (const [field, maxLen] of Object.entries(ALLOCATION_STRING_LIMITS)) {
    const val = data[field];
    if (val !== undefined && val !== null) {
      if (typeof val !== 'string' || val.length > maxLen) {
        errors.push(`Field "${field}" must be string <= ${maxLen} chars.`);
      }
    }
  }

  const checkIntRange = (field: string, minVal: number, maxVal: number) => {
    const val = data[field];
    if (val !== undefined && val !== null) {
      if (typeof val !== 'number' || !Number.isInteger(val) || val < minVal || val > maxVal) {
        errors.push(`Field "${field}" must be integer in [${minVal}, ${maxVal}].`);
      }
    }
  };
  checkIntRange('year', 1, 8);
  checkIntRange('semester', 1, 16);
  checkIntRange('publishedVersion', 1, 1000);

  if (data.credits !== undefined && data.credits !== null) {
    if (
      typeof data.credits !== 'number' ||
      !Number.isFinite(data.credits) ||
      data.credits < 0 ||
      data.credits > 12
    ) {
      errors.push('Field "credits" must be finite number in [0, 12].');
    }
  }

  if (
    data.allocationStatus !== undefined &&
    data.allocationStatus !== null &&
    (typeof data.allocationStatus !== 'string' ||
      !VALID_ALLOCATION_STATUSES.has(data.allocationStatus))
  ) {
    errors.push(`Invalid allocationStatus "${String(data.allocationStatus)}".`);
  }

  if (
    data.importSource !== undefined &&
    data.importSource !== null &&
    data.importSource !== 'manual' &&
    data.importSource !== 'institutional_import'
  ) {
    errors.push(`Invalid importSource "${String(data.importSource)}".`);
  }

  if (
    data.matchStatus !== undefined &&
    data.matchStatus !== null &&
    (typeof data.matchStatus !== 'string' || !VALID_ALLOCATION_MATCH_STATUSES.has(data.matchStatus))
  ) {
    errors.push(`Invalid matchStatus "${String(data.matchStatus)}".`);
  }

  if (
    data.curriculumMappingStatus !== undefined &&
    data.curriculumMappingStatus !== null &&
    data.curriculumMappingStatus !== 'matched' &&
    data.curriculumMappingStatus !== 'requires_curriculum_mapping'
  ) {
    errors.push(`Invalid curriculumMappingStatus "${String(data.curriculumMappingStatus)}".`);
  }

  if (
    data.academicContextStatus !== undefined &&
    data.academicContextStatus !== null &&
    data.academicContextStatus !== 'verified' &&
    data.academicContextStatus !== 'requires_admin_confirmation'
  ) {
    errors.push(`Invalid academicContextStatus "${String(data.academicContextStatus)}".`);
  }

  if (rec.approved === true) {
    if (rec.allocationStatus && rec.allocationStatus !== 'published') {
      errors.push('Approved allocation cannot have non-published allocationStatus.');
    }
    if (!rec.subjectId || rec.subjectId.length > 128) {
      errors.push('Approved allocation requires non-empty subjectId.');
    }
    if (!rec.facultyUsername || rec.facultyUsername.length > 120) {
      errors.push('Approved allocation requires non-empty facultyUsername.');
    }
  } else {
    if (!rec.subjectCode || rec.subjectCode.length > 40) {
      errors.push('Unpublished allocation requires non-empty subjectCode (<= 40 chars).');
    }
    if (rec.allocationStatus === 'published') {
      errors.push('Unpublished allocation cannot have allocationStatus === "published".');
    }
  }

  return { valid: errors.length === 0, errors };
}


