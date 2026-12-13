import ExcelJS from 'exceljs';
import { computeIncompleteSubjectFields } from '../rules/pci2026';
import type { Subject, SubjectActivation } from '../types/exam';
import {
  detectPracticalOrNonTheorySubject,
  normalizeCodeKey,
  normalizeContextText,
} from './curriculumReconciliation';
import { stripUndefined } from './firebase';

function sanitizeIdSegment(raw: string, maxLen = 24): string {
  const cleaned = (raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (cleaned || 'na').slice(0, maxLen);
}

function shortHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Deterministic Firestore document ID for a SubjectActivation record scoped strictly to
 * (subjectId + programme + regulation + academicYear + semester).
 * Guarantees repeated status toggles update the exact same document without duplicates.
 */
export function buildSubjectActivationDocId(params: {
  subjectId: string;
  programme: string;
  regulation: string;
  academicYear: string;
  semester: number;
}): string {
  const canonical = [
    params.subjectId.trim(),
    normalizeContextText(params.programme),
    normalizeContextText(params.regulation),
    normalizeContextText(params.academicYear),
    `sem_${params.semester}`,
  ].join('|');

  const subSeg = sanitizeIdSegment(params.subjectId, 28);
  const aySeg = sanitizeIdSegment(params.academicYear, 16);
  const hash = shortHash(canonical);
  return `act_${subSeg}_${aySeg}_s${params.semester}_${hash}`.slice(0, 120);
}

export function sanitizeSubjectActivationForFirestore(
  record: SubjectActivation
): SubjectActivation {
  const cleanYear = Math.min(8, Math.max(1, Math.round(Number(record.year) || 1))) as
    | 1
    | 2
    | 3
    | 4;
  const cleanSemester = Math.min(
    8,
    Math.max(1, Math.round(Number(record.semester) || 1))
  ) as SubjectActivation['semester'];

  const sanitized: SubjectActivation = {
    id: record.id.trim().slice(0, 128),
    subjectId: record.subjectId.trim().slice(0, 128),
    subjectCode: record.subjectCode.trim().toUpperCase().slice(0, 40),
    programme: record.programme.trim().slice(0, 120),
    regulation: record.regulation.trim().slice(0, 120),
    academicYear: record.academicYear.trim().slice(0, 40),
    year: cleanYear,
    semester: cleanSemester,
    active: Boolean(record.active),
    updatedBy: (record.updatedBy || 'Admin').trim().slice(0, 160),
    updatedAt: (record.updatedAt || new Date().toISOString()).trim().slice(0, 64),
    ...(record.notes && record.notes.trim()
      ? { notes: record.notes.trim().slice(0, 500) }
      : {}),
  };

  return stripUndefined(sanitized);
}

/**
 * Builds a validated, context-scoped SubjectActivation document for a Theory curriculum subject.
 * Throws if the subject is Practical, Internship, Project, or non-Theory.
 */
export function buildSubjectActivationRecord(params: {
  subject: Subject;
  academicYear: string;
  active: boolean;
  updatedBy: string;
  notes?: string;
}): SubjectActivation {
  const { subject, academicYear, active, updatedBy, notes } = params;
  const nonTheoryCheck = detectPracticalOrNonTheorySubject(subject);
  if (nonTheoryCheck.isPractical || nonTheoryCheck.isNonTheory) {
    throw new Error(
      `Blocked activation update for ${subject.code}: Practical, Internship, and Project subjects cannot enter the active Theory registry.`
    );
  }

  const effectiveAcademicYear = academicYear.trim() || subject.academicYear.trim() || '2026-2027';
  const id = buildSubjectActivationDocId({
    subjectId: subject.id,
    programme: subject.programme,
    regulation: subject.regulation,
    academicYear: effectiveAcademicYear,
    semester: subject.semester,
  });

  return sanitizeSubjectActivationForFirestore({
    id,
    subjectId: subject.id,
    subjectCode: subject.code,
    programme: subject.programme,
    regulation: subject.regulation,
    academicYear: effectiveAcademicYear,
    year: subject.year,
    semester: subject.semester,
    active,
    updatedBy: updatedBy.trim() || 'Admin',
    updatedAt: new Date().toISOString(),
    notes,
  });
}

export interface ResolvedSubjectActivation {
  active: boolean;
  isExplicit: boolean;
  record: SubjectActivation | null;
}

/**
 * Resolves a Theory subject's examination activation status for a specific Academic Year
 * (and its programme + regulation + semester) without ever bleeding status across
 * different regulations or academic contexts.
 *
 * Backward-compatible default: published Theory subjects from Academic Curriculum remain
 * Active (`isExplicit: false`) until Admin explicitly sets Active/Inactive for that context.
 */
export function resolveSubjectActivationStatus(
  subject: Subject,
  activations: SubjectActivation[],
  targetAcademicYear?: string
): ResolvedSubjectActivation {
  const effectiveAY = normalizeContextText(targetAcademicYear || subject.academicYear);
  const normProg = normalizeContextText(subject.programme);
  const normReg = normalizeContextText(subject.regulation);
  const normCode = normalizeCodeKey(subject.code);

  // 1. Primary lookup by authoritative subjectId + academicYear + semester
  const exactById = activations.find(
    (a) =>
      a.subjectId === subject.id &&
      normalizeContextText(a.academicYear) === effectiveAY &&
      a.semester === subject.semester
  );
  if (exactById) {
    return { active: exactById.active, isExplicit: true, record: exactById };
  }

  // 2. Canonical fallback lookup by (code + programme + regulation + academicYear + semester)
  const exactByCanonical = activations.find(
    (a) =>
      normalizeCodeKey(a.subjectCode) === normCode &&
      normalizeContextText(a.programme) === normProg &&
      normalizeContextText(a.regulation) === normReg &&
      normalizeContextText(a.academicYear) === effectiveAY &&
      a.semester === subject.semester
  );
  if (exactByCanonical) {
    return { active: exactByCanonical.active, isExplicit: true, record: exactByCanonical };
  }

  return { active: true, isExplicit: false, record: null };
}

/**
 * Authoritative predicate checking whether a subject is Active for new examination workflows
 * (Faculty Subject Allotment, new paper planning) in the specified academic context.
 */
export function isSubjectActiveForExamContext(
  subject: Subject | null | undefined,
  activations: SubjectActivation[],
  targetAcademicYear?: string
): boolean {
  if (!subject || !subject.published) return false;
  const check = detectPracticalOrNonTheorySubject(subject);
  if (check.isPractical || check.isNonTheory) return false;
  return resolveSubjectActivationStatus(subject, activations, targetAcademicYear).active;
}

/**
 * Computes Curriculum Mapping completeness summary for a Theory subject from Academic Curriculum.
 */
export function getCurriculumMappingSummary(subject: Subject): {
  status: 'complete' | 'partial' | 'unlinked';
  label: string;
  missingFields: string[];
} {
  const missing = computeIncompleteSubjectFields(subject);
  const populatedUnits = (subject.units || []).filter(
    (u) => (u.topics?.length || 0) > 0 || Boolean(u.title?.trim())
  ).length;
  const cloCount = (subject.clos || []).length;

  if (populatedUnits === 0 && cloCount === 0) {
    return {
      status: 'unlinked',
      label: 'LOCF Pending',
      missingFields: missing,
    };
  }
  if (missing.length > 0) {
    return {
      status: 'partial',
      label: `Linked (${missing.length} incomplete)`,
      missingFields: missing,
    };
  }
  return {
    status: 'complete',
    label: 'Curriculum Linked',
    missingFields: [],
  };
}

export interface SubjectRegistryExportRow {
  programme: string;
  regulation: string;
  academicYear: string;
  code: string;
  name: string;
  year: number;
  semester: number;
  credits: number;
  curriculumStatus: string;
  active: boolean;
}

/**
 * Generates an official formatted Excel (.xlsx) export of the Subject Registry.
 */
export async function buildSubjectRegistryExcelBuffer(
  rows: SubjectRegistryExportRow[],
  contextLabel = 'All'
): Promise<{ buffer: Uint8Array; fileName: string }> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SRMCOP ExamSuite';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Subject Registry', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = [
    { header: 'Programme', key: 'programme', width: 16 },
    { header: 'Regulation', key: 'regulation', width: 16 },
    { header: 'Academic Year', key: 'academicYear', width: 15 },
    { header: 'Subject Code', key: 'code', width: 16 },
    { header: 'Subject Name', key: 'name', width: 46 },
    { header: 'Year', key: 'year', width: 9 },
    { header: 'Semester', key: 'semester', width: 11 },
    { header: 'Credits', key: 'credits', width: 10 },
    { header: 'Curriculum Mapping Status', key: 'curriculumStatus', width: 24 },
    { header: 'Examination Status', key: 'status', width: 18 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF172554' },
  };
  headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
  headerRow.height = 24;

  for (const row of rows) {
    const added = sheet.addRow({
      programme: row.programme,
      regulation: row.regulation,
      academicYear: row.academicYear,
      code: row.code,
      name: row.name,
      year: row.year,
      semester: row.semester,
      credits: row.credits,
      curriculumStatus: row.curriculumStatus,
      status: row.active ? 'Active' : 'Inactive',
    });
    added.getCell('status').font = {
      bold: true,
      color: { argb: row.active ? 'FF047857' : 'FF64748B' },
    };
  }

  const rawBuffer = await workbook.xlsx.writeBuffer();
  const safeCtx = contextLabel
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  const dateStamp = new Date().toISOString().slice(0, 10);
  const fileName = `SRMCOP_Subject_Registry_${safeCtx || 'Export'}_${dateStamp}.xlsx`;

  return {
    buffer: new Uint8Array(rawBuffer as ArrayBuffer),
    fileName,
  };
}

export async function downloadSubjectRegistryExcel(
  rows: SubjectRegistryExportRow[],
  contextLabel = 'All'
): Promise<string> {
  const { buffer, fileName } = await buildSubjectRegistryExcelBuffer(rows, contextLabel);
  const blob = new Blob([new Uint8Array(buffer)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
  return fileName;
}
