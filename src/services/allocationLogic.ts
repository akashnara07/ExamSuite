import type {
  AcademicYearRecord,
  AllocationDraft,
  AllocationDraftEntry,
  AllocationHistoryRecord,
  AllocationLifecycleStatus,
  AuthUser,
  CurriculumBatch,
  FacultyProfile,
  Subject,
  SubjectActivation,
  SubjectAllocation,
} from '../types/exam';
import {
  academicYearMatches,
  resolveAcademicYearValueList,
} from './academicYearRegistry';
import { isSubjectActiveForExamContext } from './subjectRegistry';

export interface AllocationContextSelection {
  programme: string;
  regulation: string;
  academicYear: string;
  batch: string;
  semester: string; // '' or '1'..'8'
}

export interface ResolvedAllocationContext {
  contextKey: string;
  programme: string;
  regulation: string;
  academicYear: string;
  batch: string;
  semester: number;
  year?: number;
}

export interface AllocationDependentOptions {
  programmes: string[];
  regulations: string[];
  academicYears: string[];
  batches: string[];
  semesters: number[];
  isComplete: boolean;
  resolved: ResolvedAllocationContext | null;
}

export interface AllocationValidationIssue {
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  reason: string;
}

export interface AllocationPublishValidationResult {
  valid: boolean;
  issues: AllocationValidationIssue[];
}

export interface CarryForwardSuggestionResult {
  found: boolean;
  sourceContextKey: string | null;
  sourceLabel: string | null;
  sourceAcademicYear: string | null;
  sourceBatch: string | null;
  sourceVersion: number | null;
  entries: AllocationDraftEntry[];
  matchedActiveCount: number;
  inactiveFlaggedCount: number;
  unmatchedNewCount: number;
}

export interface FacultyPortalAccessResult {
  allocatedSubjects: Subject[];
  activeAllocations: SubjectAllocation[];
  allocationsBySubjectId: Map<string, SubjectAllocation[]>;
}

export interface ParsedFacultyCsvRow {
  rowNumber: number;
  facultyCode: string;
  fullName: string;
  email: string;
  username: string;
  department: string;
  designation: string;
  active: boolean;
  errors: string[];
  existingMatchId: string | null;
}

export interface FacultyIdIntegrityReport {
  missing: FacultyProfile[];
  duplicates: {
    normalizedId: string;
    displayId: string;
    profiles: FacultyProfile[];
  }[];
  duplicateProfileIds: Set<string>;
  hasIssues: boolean;
}

export type AllocationSubjectExclusionCategory =
  | 'practical'
  | 'research_project'
  | 'non_theory';

export interface AllocationSubjectEligibilityResult {
  eligible: boolean;
  exclusionCategory: AllocationSubjectExclusionCategory | null;
  exclusionLabel: string | null;
  reason: string | null;
}

/**
 * Authoritative eligibility gate for Faculty Allocation across SRMCOP ExamSuite.
 *
 * Rules:
 * - Only eligible Theory subjects are permitted in Faculty Allocation.
 * - Practical subjects (e.g., BP208P, BP209P, BP210P, BP211P, SEC/AEC/VAC practicals)
 *   and Research Project courses (e.g., BP710RP, BP810RP) are strictly excluded.
 * - Uses official Academic Curriculum classification whenever available and also
 *   enforces deterministic code/title checks for unlinked imported rows.
 */
export function classifyAllocationSubjectEligibility(input: {
  subject?: Subject | null;
  courseCode?: string | null;
  courseName?: string | null;
  category?: string | null;
}): AllocationSubjectEligibilityResult {
  const sub = input.subject ?? null;
  const rawCode = (sub?.code || input.courseCode || '').trim();
  const compactCode = rawCode.toUpperCase().replace(/[\s\-_/.()]+/g, '');
  const rawName = (sub?.name || input.courseName || '').trim();
  const rawCategory = (sub?.category || input.category || '').trim();

  const isResearchProjectCode =
    /^(?:\d{2})?[A-Z]{2,5}\d{3}(?:RP|PW|PR|PROJ)(?:$|[A-Z0-9])/i.test(compactCode) ||
    /(?:^|\b)R\.?P\.?(?:$|\b)/i.test(rawCode);
  const isResearchProjectName =
    /\bresearch\s+project\b|\bproject\s+work\b|\bproject[\s-]+(?:i|ii|1|2)\b|\bmajor\s+project\b|\bminor\s+project\b|\bcapstone\s+project\b|\bdissertation\b|\bthesis\b/i.test(
      rawName
    );
  const isResearchProjectCategory = /\bresearch\s+project\b|\bproject\b|\bdissertation\b/i.test(
    rawCategory
  );

  const isPracticalCode =
    /^(?:\d{2})?[A-Z]{2,5}\d{3}P(?:$|SEC|AEC|VAC|LAB|RACT|\d)/i.test(compactCode) ||
    /LAB$/i.test(compactCode);
  const isPracticalName =
    /\(\s*practicals?\s*\)|\(\s*prac\.?\s*\)|\bpracticals?\b|\bprac\.\s*$|\blaboratory\b|\blaboratories\b|\blab\b|\blab\s+work\b/i.test(
      rawName
    );
  const isPracticalCategory = /\bpracticals?\b|\bprac\.?\b|\blaboratory\b|\blab\b/i.test(
    rawCategory
  );

  const isInternshipCode = /^(?:\d{2})?[A-Z]{2,5}\d{3}I(?:$|\d)/i.test(compactCode);
  const isInternshipName =
    /\binternship\b|\bpractice\s+school\b|\bindustrial\s+training\b|\bviva\s*-?\s*voce\b/i.test(
      rawName
    );
  const isNonTheoryCategory = /\binternship\b|\bpractice\s+school\b|\bseminar\b|\bnon[\s-]*theory\b/i.test(
    rawCategory
  );

  // 1. Authoritative Academic Curriculum classification takes priority when available
  if (sub) {
    if (
      sub.classification === 'Project' ||
      isResearchProjectCode ||
      isResearchProjectName ||
      isResearchProjectCategory
    ) {
      return {
        eligible: false,
        exclusionCategory: 'research_project',
        exclusionLabel: 'Excluded – Research Project',
        reason: `Research Project (${sub.code}) is excluded from Faculty Allocation; only eligible Theory subjects are allocated.`,
      };
    }
    if (
      sub.classification === 'Practical' ||
      isPracticalCode ||
      isPracticalName ||
      isPracticalCategory
    ) {
      return {
        eligible: false,
        exclusionCategory: 'practical',
        exclusionLabel: 'Excluded – Practical Subject',
        reason: `Practical subject (${sub.code}) is excluded from Faculty Allocation while remaining preserved in Academic Curriculum.`,
      };
    }
    if (
      sub.classification !== 'Theory' ||
      isInternshipCode ||
      isInternshipName ||
      isNonTheoryCategory
    ) {
      return {
        eligible: false,
        exclusionCategory: 'non_theory',
        exclusionLabel: 'Excluded – Non-Theory Subject',
        reason: `${sub.classification} subject (${sub.code}) is not an eligible Theory subject for Faculty Allocation.`,
      };
    }
    return {
      eligible: true,
      exclusionCategory: null,
      exclusionLabel: null,
      reason: null,
    };
  }

  // 2. Deterministic checks when no curriculum record is linked yet
  if (isResearchProjectCode || isResearchProjectName || isResearchProjectCategory) {
    return {
      eligible: false,
      exclusionCategory: 'research_project',
      exclusionLabel: 'Excluded – Research Project',
      reason: `Research Project (${rawCode || rawName}) is excluded from Faculty Allocation.`,
    };
  }

  if (isPracticalCode || isPracticalName || isPracticalCategory) {
    return {
      eligible: false,
      exclusionCategory: 'practical',
      exclusionLabel: 'Excluded – Practical Subject',
      reason: `Practical subject (${rawCode || rawName}) is excluded from Faculty Allocation.`,
    };
  }

  if (isInternshipCode || isInternshipName || isNonTheoryCategory) {
    return {
      eligible: false,
      exclusionCategory: 'non_theory',
      exclusionLabel: 'Excluded – Non-Theory Subject',
      reason: `Non-theory subject (${rawCode || rawName}) is excluded from Faculty Allocation.`,
    };
  }

  return {
    eligible: true,
    exclusionCategory: null,
    exclusionLabel: null,
    reason: null,
  };
}

export function isEligibleTheorySubject(subject: Subject | null | undefined): boolean {
  if (!subject) return false;
  return classifyAllocationSubjectEligibility({ subject }).eligible;
}

export function classifyAllocationRecordEligibility(
  allocation: Pick<SubjectAllocation, 'subjectCode' | 'subjectName' | 'subjectId'>,
  subject?: Subject | null
): AllocationSubjectEligibilityResult {
  return classifyAllocationSubjectEligibility({
    subject: subject ?? null,
    courseCode: allocation.subjectCode,
    courseName: allocation.subjectName,
  });
}

/**
 * Normalizes a Faculty ID string by trimming surrounding whitespace while preserving
 * its institutional formatting (e.g., "SRMCP001", "FAC-102").
 */
export function normalizeFacultyId(raw: string | null | undefined): string {
  return (raw || '').trim().replace(/\s+/g, '');
}

/**
 * Canonical case-insensitive comparison key for Faculty ID uniqueness & lookup.
 */
export function facultyIdKey(raw: string | null | undefined): string {
  return normalizeFacultyId(raw).toUpperCase();
}

/**
 * Validates institutional Faculty ID format (1–40 chars, no whitespace or control characters).
 */
export function isValidFacultyId(raw: string | null | undefined): boolean {
  const cleaned = normalizeFacultyId(raw);
  return cleaned.length >= 1 && cleaned.length <= 40 && /^[A-Za-z0-9._/-]+$/.test(cleaned);
}

/**
 * Deterministic fallback faculty UID derived from Faculty ID when Firebase Auth UID is not yet linked.
 */
export function buildDeterministicFacultyUid(
  facultyCode: string,
  authUid?: string | null
): string {
  if (authUid && authUid.trim()) return authUid.trim();
  const safeSeg = facultyIdKey(facultyCode).replace(/[^A-Z0-9_-]+/g, '_') || 'UNKNOWN';
  return `fac_${safeSeg}`.slice(0, 80);
}

/**
 * Audits Faculty Master profiles for missing or duplicate Faculty IDs so Admin can resolve them safely.
 */
export function detectFacultyIdIssues(
  facultyProfiles: FacultyProfile[]
): FacultyIdIntegrityReport {
  const missing: FacultyProfile[] = [];
  const byKey = new Map<string, FacultyProfile[]>();

  for (const profile of facultyProfiles) {
    const key = facultyIdKey(profile.facultyCode);
    if (!key) {
      missing.push(profile);
      continue;
    }
    const bucket = byKey.get(key) ?? [];
    bucket.push(profile);
    byKey.set(key, bucket);
  }

  const duplicates: FacultyIdIntegrityReport['duplicates'] = [];
  const duplicateProfileIds = new Set<string>();
  for (const [normalizedId, profiles] of byKey.entries()) {
    if (profiles.length > 1) {
      duplicates.push({
        normalizedId,
        displayId: normalizeFacultyId(profiles[0].facultyCode),
        profiles,
      });
      for (const p of profiles) {
        duplicateProfileIds.add(p.id);
      }
    }
  }

  return {
    missing,
    duplicates,
    duplicateProfileIds,
    hasIssues: missing.length > 0 || duplicates.length > 0,
  };
}

/**
 * Aligns a FacultyProfile so `username` matches the authoritative `facultyCode` (Faculty ID)
 * and `normalizedEmail` holds the trimmed lowercase institutional email for secure Firestore
 * equality queries, while strictly preserving the original Faculty Master email value and doc ID.
 */
export function normalizeFacultyProfileRecord(profile: FacultyProfile): FacultyProfile {
  const trimmedCode = normalizeFacultyId(profile.facultyCode);
  const normalizedEmail = (profile.email || '').trim().toLowerCase();
  return {
    ...profile,
    ...(trimmedCode ? { facultyCode: trimmedCode, username: trimmedCode } : {}),
    ...(normalizedEmail ? { normalizedEmail } : {}),
  };
}

function sanitizeSegment(raw: string, maxLen = 20): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (cleaned || 'na').slice(0, maxLen);
}

/**
 * Compact FNV-1a 32-bit hex hash used as collision-proof suffix for deterministic Firestore IDs.
 */
function shortHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Deterministic unique key for an academic allocation context:
 * Programme + Regulation + Academic Year + Batch + Semester
 */
export function buildAllocationContextKey(params: {
  programme: string;
  regulation: string;
  academicYear: string;
  batch: string;
  semester: number;
}): string {
  const canonical = [
    params.programme.trim().toLowerCase(),
    params.regulation.trim().toLowerCase(),
    params.academicYear.trim().toLowerCase(),
    params.batch.trim().toLowerCase(),
    `sem_${params.semester}`,
  ].join('|');

  const readable = [
    sanitizeSegment(params.programme, 14),
    sanitizeSegment(params.regulation, 14),
    sanitizeSegment(params.academicYear, 12),
    sanitizeSegment(params.batch, 14),
    `s${params.semester}`,
  ].join('_');

  return `ctx_${readable}_${shortHash(canonical)}`.slice(0, 96);
}

/**
 * Deterministic Firestore document ID enforcing uniqueness for:
 * Programme + Regulation + Academic Year + Batch + Semester + Subject ID
 */
export function buildAllocationDocId(contextKey: string, subjectId: string): string {
  const subSeg = sanitizeSegment(subjectId, 24);
  const hash = shortHash(`${contextKey}::${subjectId}`);
  return `alloc_${contextKey.slice(0, 60)}_${subSeg}_${hash}`.slice(0, 124);
}

export function buildAllocationHistoryId(contextKey: string, version: number): string {
  return `hist_${contextKey.slice(0, 96)}_v${version}`.slice(0, 124);
}

/**
 * Authoritative predicate determining whether a SubjectAllocation document is PUBLISHED & ACTIVE
 * and therefore permitted to grant Faculty Portal access, active faculty counts, and submission tracking.
 * Strictly excludes unpublished imported, draft, not_allocated, and revoked records.
 */
export function isPublishedActiveAllocation(a: SubjectAllocation | null | undefined): boolean {
  if (!a || !a.approved) return false;
  if (!a.allocationStatus) return true;
  return a.allocationStatus === 'published';
}

export function formatContextLabel(ctx: {
  programme: string;
  regulation: string;
  academicYear: string;
  batch: string;
  semester: number;
}): string {
  return `${ctx.programme} · ${ctx.regulation} · AY ${ctx.academicYear} · ${ctx.batch} · Semester ${ctx.semester}`;
}

/**
 * Standard dropdown display format for Faculty Allocation: "Faculty Name – Faculty ID".
 * Example: "Dr. Faculty Name – SRMCP001"
 */
export function formatFacultyOptionLabel(f: FacultyProfile): string {
  const name = f.fullName.trim();
  const code = normalizeFacultyId(f.facultyCode);
  if (name && code) return `${name} – ${code}`;
  return name || code || f.email;
}

export function formatFacultyDisplayWithId(
  fullName?: string | null,
  facultyCode?: string | null,
  fallbackUsername?: string | null
): string {
  const name = (fullName || '').trim();
  const id = normalizeFacultyId(facultyCode || fallbackUsername || '');
  if (name && id && facultyIdKey(name) !== facultyIdKey(id)) {
    return `${name} – ${id}`;
  }
  return name || id || 'Faculty';
}

/**
 * Dynamically extracts dependent filter dropdown options strictly from real Firestore records.
 * Never invents placeholder programmes, regulations, academic years, or subjects.
 */
export function resolveAllocationFilterOptions(
  dataset: {
    academicYears?: AcademicYearRecord[];
    batches: CurriculumBatch[];
    subjects: Subject[];
    subjectActivations?: SubjectActivation[];
    allocations: SubjectAllocation[];
    allocationDrafts: AllocationDraft[];
    allocationHistory: AllocationHistoryRecord[];
  },
  selected: AllocationContextSelection
): AllocationDependentOptions {
  const publishedTheory = dataset.subjects.filter(
    (s) => s.published && s.classification === 'Theory'
  );
  const subjectById = new Map(dataset.subjects.map((s) => [s.id, s]));

  // 1. Programmes
  const progSet = new Set<string>();
  for (const s of publishedTheory) if (s.programme?.trim()) progSet.add(s.programme.trim());
  for (const b of dataset.batches) if (b.programme?.trim()) progSet.add(b.programme.trim());
  for (const d of dataset.allocationDrafts) if (d.programme?.trim()) progSet.add(d.programme.trim());
  for (const h of dataset.allocationHistory) {
    if (!h.contextKey.startsWith('audit_') && h.programme?.trim()) progSet.add(h.programme.trim());
  }
  const programmes = Array.from(progSet).sort((a, b) => a.localeCompare(b));
  const effProg = selected.programme && programmes.includes(selected.programme) ? selected.programme : '';

  // 2. Regulations (dependent on Programme)
  const regSet = new Set<string>();
  if (effProg) {
    for (const s of publishedTheory) {
      if (s.programme === effProg && s.regulation?.trim()) regSet.add(s.regulation.trim());
    }
    for (const b of dataset.batches) {
      if (b.programme === effProg && b.regulation?.trim()) regSet.add(b.regulation.trim());
    }
    for (const d of dataset.allocationDrafts) {
      if (d.programme === effProg && d.regulation?.trim()) regSet.add(d.regulation.trim());
    }
    for (const h of dataset.allocationHistory) {
      if (!h.contextKey.startsWith('audit_') && h.programme === effProg && h.regulation?.trim()) {
        regSet.add(h.regulation.trim());
      }
    }
  }
  const regulations = Array.from(regSet).sort((a, b) => a.localeCompare(b));
  const effReg = selected.regulation && regulations.includes(selected.regulation) ? selected.regulation : '';

  // 3. Academic Years (central Academic Year Registry merged compatibly with records — independent of Regulation)
  const extraAyValues: Array<string | undefined | null> = [];
  if (effProg && effReg) {
    for (const s of publishedTheory) {
      if (s.programme === effProg && s.regulation === effReg && s.academicYear?.trim()) {
        extraAyValues.push(s.academicYear.trim());
      }
    }
    for (const b of dataset.batches) {
      if (b.programme === effProg && b.regulation === effReg && b.academicYear?.trim()) {
        extraAyValues.push(b.academicYear.trim());
      }
    }
    for (const a of dataset.allocations) {
      const sub = subjectById.get(a.subjectId);
      const p = a.programme || sub?.programme;
      const r = a.regulation || sub?.regulation;
      if (p === effProg && r === effReg && a.academicYear?.trim()) {
        extraAyValues.push(a.academicYear.trim());
      }
    }
    for (const d of dataset.allocationDrafts) {
      if (d.programme === effProg && d.regulation === effReg && d.academicYear?.trim()) {
        extraAyValues.push(d.academicYear.trim());
      }
    }
    for (const h of dataset.allocationHistory) {
      if (!h.contextKey.startsWith('audit_') && h.programme === effProg && h.regulation === effReg && h.academicYear?.trim()) {
        extraAyValues.push(h.academicYear.trim());
      }
    }
  }
  const academicYears =
    effProg && effReg
      ? resolveAcademicYearValueList({
          registry: dataset.academicYears,
          extraValues: extraAyValues,
          includeInactive: true,
          preserveValue: selected.academicYear || null,
        })
      : [];
  const effAY =
    selected.academicYear && academicYears.includes(selected.academicYear)
      ? selected.academicYear
      : '';

  // 4. Batches (dependent on Programme, Regulation, Academic Year — merged across activations, allocations, drafts, history)
  const batchSet = new Set<string>();
  if (effProg && effReg && effAY) {
    for (const act of dataset.subjectActivations ?? []) {
      if (
        act.programme === effProg &&
        act.regulation === effReg &&
        academicYearMatches(act.academicYear, effAY) &&
        act.batch?.trim()
      ) {
        batchSet.add(act.batch.trim());
      }
    }
    for (const a of dataset.allocations) {
      const sub = subjectById.get(a.subjectId);
      const p = a.programme || sub?.programme;
      const r = a.regulation || sub?.regulation;
      if (p === effProg && r === effReg && academicYearMatches(a.academicYear, effAY) && a.batch?.trim()) {
        batchSet.add(a.batch.trim());
      }
    }
    for (const d of dataset.allocationDrafts) {
      if (
        d.programme === effProg &&
        d.regulation === effReg &&
        academicYearMatches(d.academicYear, effAY) &&
        d.batch?.trim()
      ) {
        batchSet.add(d.batch.trim());
      }
    }
    for (const h of dataset.allocationHistory) {
      if (
        !h.contextKey.startsWith('audit_') &&
        h.programme === effProg &&
        h.regulation === effReg &&
        academicYearMatches(h.academicYear, effAY) &&
        h.batch?.trim()
      ) {
        batchSet.add(h.batch.trim());
      }
    }
    // Keep custom selected batch valid when Admin defines a new batch for an AY
    if (selected.batch.trim()) {
      batchSet.add(selected.batch.trim());
    }
  }
  const batches = Array.from(batchSet).sort((a, b) => a.localeCompare(b));
  const effBatch = selected.batch.trim() && batches.includes(selected.batch.trim())
    ? selected.batch.trim()
    : '';

  // 5. Semesters (dependent on Programme, Regulation, Academic Year)
  const semSet = new Set<number>();
  if (effProg && effReg && effAY) {
    for (const s of publishedTheory) {
      if (s.programme === effProg && s.regulation === effReg && s.academicYear === effAY) {
        semSet.add(s.semester);
      }
    }
    // If no subjects tagged directly with this AY, check subjects under the same Programme + Regulation
    if (semSet.size === 0) {
      for (const s of publishedTheory) {
        if (s.programme === effProg && s.regulation === effReg) {
          semSet.add(s.semester);
        }
      }
    }
    for (const d of dataset.allocationDrafts) {
      if (d.programme === effProg && d.regulation === effReg && d.academicYear === effAY) {
        semSet.add(d.semester);
      }
    }
    for (const h of dataset.allocationHistory) {
      if (!h.contextKey.startsWith('audit_') && h.programme === effProg && h.regulation === effReg && h.academicYear === effAY) {
        semSet.add(h.semester);
      }
    }
  }
  const semesters = Array.from(semSet).sort((a, b) => a - b);
  const parsedSem = Number(selected.semester);
  const effSemester =
    selected.semester && Number.isInteger(parsedSem) && semesters.includes(parsedSem)
      ? parsedSem
      : null;

  const isComplete = Boolean(effProg && effReg && effAY && effBatch && effSemester !== null);
  const resolved: ResolvedAllocationContext | null = isComplete
    ? {
        contextKey: buildAllocationContextKey({
          programme: effProg,
          regulation: effReg,
          academicYear: effAY,
          batch: effBatch,
          semester: effSemester!,
        }),
        programme: effProg,
        regulation: effReg,
        academicYear: effAY,
        batch: effBatch,
        semester: effSemester!,
        year: Math.ceil(effSemester! / 2),
      }
    : null;

  return {
    programmes,
    regulations,
    academicYears,
    batches,
    semesters,
    isComplete,
    resolved,
  };
}

/**
 * Returns Active published Theory subjects belonging strictly to the selected academic context
 * (Programme + Regulation + Academic Year + Batch + Semester).
 * Subjects marked Inactive in Subject Management for `(context.academicYear, context.batch)` are
 * excluded from new faculty allocations while their curriculum records and existing historical
 * allocations remain intact.
 */
export function getSubjectsForAllocationContext(
  subjects: Subject[],
  context: ResolvedAllocationContext,
  subjectActivations: SubjectActivation[] = []
): Subject[] {
  const exactYear = subjects.filter(
    (s) =>
      s.published &&
      isEligibleTheorySubject(s) &&
      isSubjectActiveForExamContext(s, subjectActivations, context.academicYear, context.batch) &&
      s.programme === context.programme &&
      s.regulation === context.regulation &&
      s.academicYear === context.academicYear &&
      s.semester === context.semester
  );
  if (exactYear.length > 0) {
    return exactYear.sort((a, b) => a.code.localeCompare(b.code) || a.name.localeCompare(b.name));
  }
  // If curriculum subjects were published under a regulation without duplicating per AY,
  // match strictly by programme + regulation + semester so multi-year allocations work seamlessly.
  const regulationLevel = subjects.filter(
    (s) =>
      s.published &&
      isEligibleTheorySubject(s) &&
      isSubjectActiveForExamContext(s, subjectActivations, context.academicYear, context.batch) &&
      s.programme === context.programme &&
      s.regulation === context.regulation &&
      s.semester === context.semester
  );
  // Deduplicate by subject code preferring the most recent academicYear <= target academicYear
  const byCode = new Map<string, Subject>();
  for (const s of regulationLevel) {
    const codeKey = s.code.trim().toUpperCase();
    const prev = byCode.get(codeKey);
    if (!prev || s.academicYear.localeCompare(prev.academicYear) > 0) {
      byCode.set(codeKey, s);
    }
  }
  return Array.from(byCode.values()).sort(
    (a, b) => a.code.localeCompare(b.code) || a.name.localeCompare(b.name)
  );
}

/**
 * Retrieves active published allocations belonging to a specific resolved context.
 * Strictly excludes any legacy Practical or Research Project allocation records.
 */
export function getPublishedAllocationsForContext(
  allocations: SubjectAllocation[],
  subjects: Subject[],
  context: ResolvedAllocationContext
): SubjectAllocation[] {
  const subjectMap = new Map(subjects.map((s) => [s.id, s]));
  return allocations.filter((a) => {
    if (!isPublishedActiveAllocation(a)) return false;
    const sub = subjectMap.get(a.subjectId);
    if (!classifyAllocationRecordEligibility(a, sub).eligible) return false;
    if (a.contextKey) {
      return a.contextKey === context.contextKey;
    }
    const prog = a.programme || sub?.programme || '';
    const reg = a.regulation || sub?.regulation || '';
    const sem = a.semester ?? sub?.semester;
    return (
      prog === context.programme &&
      reg === context.regulation &&
      a.academicYear === context.academicYear &&
      a.batch.trim().toLowerCase() === context.batch.trim().toLowerCase() &&
      sem === context.semester
    );
  });
}

export function getContextLifecycleStatus(
  draft: AllocationDraft | null,
  publishedForContext: SubjectAllocation[],
  historyForContext: AllocationHistoryRecord[]
): {
  status: AllocationLifecycleStatus;
  latestPublishedVersion: number;
  lastPublishedAt: string | null;
  lastPublishedBy: string | null;
  hasUnpublishedDraftChanges: boolean;
} {
  const sortedHistory = [...historyForContext].sort(
    (a, b) => b.publishedVersion - a.publishedVersion || b.publishedAt.localeCompare(a.publishedAt)
  );
  const latestHistory = sortedHistory[0] ?? null;
  const maxVersionFromAlloc = publishedForContext.reduce(
    (max, a) => Math.max(max, a.publishedVersion ?? 1),
    0
  );
  const latestPublishedVersion = Math.max(
    latestHistory?.publishedVersion ?? 0,
    maxVersionFromAlloc
  );
  const lastPublishedAt =
    latestHistory?.publishedAt ??
    publishedForContext
      .map((a) => a.publishedAt || a.updatedAt)
      .sort((a, b) => b.localeCompare(a))[0] ??
    null;
  const lastPublishedBy =
    latestHistory?.publishedBy ??
    publishedForContext.find((a) => a.publishedBy)?.publishedBy ??
    null;

  if (draft) {
    return {
      status: 'draft',
      latestPublishedVersion,
      lastPublishedAt,
      lastPublishedBy,
      hasUnpublishedDraftChanges: true,
    };
  }
  if (publishedForContext.length > 0) {
    return {
      status: 'published',
      latestPublishedVersion: Math.max(1, latestPublishedVersion),
      lastPublishedAt,
      lastPublishedBy,
      hasUnpublishedDraftChanges: false,
    };
  }
  return {
    status: 'not_started',
    latestPublishedVersion,
    lastPublishedAt,
    lastPublishedBy,
    hasUnpublishedDraftChanges: false,
  };
}

/**
 * Resolves a FacultyProfile from Faculty Master by profile ID, UID, Faculty ID, username, or email.
 * Never resolves by faculty full name alone.
 */
export function findFacultyProfileMatch(
  facultyProfiles: FacultyProfile[],
  ref: {
    facultyProfileId?: string | null;
    facultyUid?: string | null;
    facultyCode?: string | null;
    facultyEmail?: string | null;
    facultyUsername?: string | null;
  }
): FacultyProfile | null {
  if (ref.facultyProfileId) {
    const byId = facultyProfiles.find((f) => f.id === ref.facultyProfileId);
    if (byId) return byId;
  }
  if (ref.facultyUid) {
    const byUid = facultyProfiles.find((f) => f.authUid && f.authUid === ref.facultyUid);
    if (byUid) return byUid;
  }
  if (ref.facultyCode) {
    const codeKey = facultyIdKey(ref.facultyCode);
    if (codeKey) {
      const byCode = facultyProfiles.find((f) => facultyIdKey(f.facultyCode) === codeKey);
      if (byCode) return byCode;
    }
  }
  if (ref.facultyUsername) {
    const unameKey = facultyIdKey(ref.facultyUsername);
    const unameLower = ref.facultyUsername.trim().toLowerCase();
    const byCodeOrUser = facultyProfiles.find(
      (f) =>
        (unameKey && facultyIdKey(f.facultyCode) === unameKey) ||
        f.username.trim().toLowerCase() === unameLower
    );
    if (byCodeOrUser) return byCodeOrUser;
  }
  if (ref.facultyEmail) {
    const emailLower = ref.facultyEmail.trim().toLowerCase();
    const byEmail = facultyProfiles.find((f) => f.email.trim().toLowerCase() === emailLower);
    if (byEmail) return byEmail;
  }
  return null;
}

/**
 * Builds the editable working entries array for the selected academic context from:
 * 1) Existing saved AllocationDraft (if any), else
 * 2) Active published allocations for this context, else
 * 3) Blank unallocated rows for every subject in the context.
 */
export function buildWorkingAllocationEntries(
  contextSubjects: Subject[],
  draft: AllocationDraft | null,
  publishedForContext: SubjectAllocation[],
  facultyProfiles: FacultyProfile[]
): AllocationDraftEntry[] {
  const eligibleContextSubjects = contextSubjects.filter(isEligibleTheorySubject);
  const draftBySubId = new Map((draft?.entries ?? []).map((e) => [e.subjectId, e]));
  const pubBySubId = new Map(publishedForContext.map((a) => [a.subjectId, a]));

  return eligibleContextSubjects.map((sub) => {
    const draftEntry = draftBySubId.get(sub.id);
    if (draftEntry) {
      const matchedFaculty = draftEntry.facultyProfileId
        ? facultyProfiles.find((f) => f.id === draftEntry.facultyProfileId) ?? null
        : null;
      if (draftEntry.facultyProfileId && (!matchedFaculty || !matchedFaculty.active)) {
        return {
          ...draftEntry,
          subjectCode: sub.code,
          subjectName: sub.name,
          year: sub.year,
          semester: sub.semester,
          credits: sub.credits,
          inactiveFacultyFlag: true,
          inactiveFacultyLabel: formatFacultyDisplayWithId(
            matchedFaculty?.fullName || draftEntry.facultyDisplayName,
            matchedFaculty?.facultyCode || draftEntry.facultyCode,
            draftEntry.facultyUsername
          ),
        };
      }
      const canonicalCode = normalizeFacultyId(
        matchedFaculty?.facultyCode ?? draftEntry.facultyCode
      );
      return {
        ...draftEntry,
        subjectCode: sub.code,
        subjectName: sub.name,
        year: sub.year,
        semester: sub.semester,
        credits: sub.credits,
        facultyCode: canonicalCode,
        facultyEmail: matchedFaculty?.email ?? draftEntry.facultyEmail,
        facultyUsername: canonicalCode || matchedFaculty?.username || draftEntry.facultyUsername,
        facultyDisplayName: matchedFaculty?.fullName ?? draftEntry.facultyDisplayName,
        facultyUid: matchedFaculty
          ? buildDeterministicFacultyUid(canonicalCode || matchedFaculty.username, matchedFaculty.authUid)
          : draftEntry.facultyUid,
        inactiveFacultyFlag: Boolean(draftEntry.inactiveFacultyFlag && !draftEntry.facultyProfileId),
      };
    }

    const pub = pubBySubId.get(sub.id);
    if (pub) {
      const matchedFaculty = findFacultyProfileMatch(facultyProfiles, {
        facultyProfileId: pub.facultyProfileId,
        facultyUid: pub.facultyUid,
        facultyCode: pub.facultyCode,
        facultyEmail: pub.facultyEmail,
        facultyUsername: pub.facultyUsername,
      });
      const isInactive = matchedFaculty ? !matchedFaculty.active : false;
      const canonicalCode = normalizeFacultyId(
        matchedFaculty?.facultyCode ?? pub.facultyCode ?? pub.facultyUsername
      );
      return {
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        year: sub.year,
        semester: sub.semester,
        credits: sub.credits,
        facultyProfileId: matchedFaculty?.id ?? pub.facultyProfileId ?? null,
        facultyCode: canonicalCode,
        facultyUid: matchedFaculty
          ? buildDeterministicFacultyUid(canonicalCode || matchedFaculty.username, matchedFaculty.authUid)
          : pub.facultyUid,
        facultyEmail: matchedFaculty?.email ?? pub.facultyEmail,
        facultyUsername: canonicalCode || pub.facultyUsername,
        facultyDisplayName:
          matchedFaculty?.fullName ?? pub.facultyDisplayName ?? canonicalCode,
        source: 'manual',
        inactiveFacultyFlag: isInactive,
        inactiveFacultyLabel: isInactive
          ? formatFacultyDisplayWithId(
              matchedFaculty?.fullName ?? pub.facultyDisplayName,
              matchedFaculty?.facultyCode ?? pub.facultyCode,
              pub.facultyUsername
            )
          : null,
      };
    }

    return {
      subjectId: sub.id,
      subjectCode: sub.code,
      subjectName: sub.name,
      year: sub.year,
      semester: sub.semester,
      credits: sub.credits,
      facultyProfileId: null,
      facultyCode: '',
      facultyUid: '',
      facultyEmail: '',
      facultyUsername: '',
      facultyDisplayName: '',
      source: 'manual',
      inactiveFacultyFlag: false,
      inactiveFacultyLabel: null,
      unmatchedNewSubject: false,
    };
  });
}

/**
 * Validates the complete allocation before publishing (Section 5):
 * 1. Every subject requiring allocation has exactly one primary faculty member.
 * 2. No subject has multiple primary faculty members.
 * 3. Assigned faculty members exist in Faculty Master and are active.
 * 4. All subjects belong to the selected academic context.
 * 5. No duplicate allocation records exist for the same subject and context.
 */
export function validateAllocationForPublish(
  context: ResolvedAllocationContext,
  contextSubjects: Subject[],
  entries: AllocationDraftEntry[],
  facultyProfiles: FacultyProfile[],
  existingAllocations: SubjectAllocation[] = [],
  subjectActivations: SubjectActivation[] = []
): AllocationPublishValidationResult {
  const issues: AllocationValidationIssue[] = [];
  const contextSubjectIds = new Set(contextSubjects.map((s) => s.id));
  const facultyById = new Map(facultyProfiles.map((f) => [f.id, f]));

  if (contextSubjects.length === 0) {
    issues.push({
      subjectId: '',
      subjectCode: '—',
      subjectName: 'Selected Academic Context',
      reason:
        'No Active published Theory subjects are available for the selected academic context. Activate subjects in Subject Management if needed.',
    });
    return { valid: false, issues };
  }

  // Check for duplicate subject entries (prevents multiple primary faculty per subject)
  const seenSubjectIds = new Map<string, number>();
  for (const entry of entries) {
    seenSubjectIds.set(entry.subjectId, (seenSubjectIds.get(entry.subjectId) ?? 0) + 1);
  }
  for (const [subId, count] of seenSubjectIds.entries()) {
    if (count > 1) {
      const sub = contextSubjects.find((s) => s.id === subId);
      issues.push({
        subjectId: subId,
        subjectCode: sub?.code || subId,
        subjectName: sub?.name || 'Subject',
        reason: `Multiple primary faculty entries (${count}) detected for this subject. Only one primary faculty member is permitted.`,
      });
    }
  }

  // Reject any non-Theory / Practical / Research Project or Inactive subjects in context
  for (const sub of contextSubjects) {
    const elig = classifyAllocationSubjectEligibility({ subject: sub });
    if (!elig.eligible) {
      issues.push({
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        reason: elig.reason || 'Only eligible Theory subjects are permitted in Faculty Allocation.',
      });
    } else if (
      !isSubjectActiveForExamContext(sub, subjectActivations, context.academicYear, context.batch)
    ) {
      issues.push({
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        reason: `Subject is currently marked Inactive in Subject Management for AY ${context.academicYear} (Batch ${context.batch}). Activate it for this batch before creating new allocations.`,
      });
    }
  }

  // Verify no stray entries outside the selected academic context or non-theory entries
  for (const entry of entries) {
    const entryElig = classifyAllocationSubjectEligibility({
      courseCode: entry.subjectCode,
      courseName: entry.subjectName,
    });
    if (!entryElig.eligible) {
      issues.push({
        subjectId: entry.subjectId,
        subjectCode: entry.subjectCode,
        subjectName: entry.subjectName,
        reason: entryElig.reason || 'Practical and Research Project subjects are excluded from Faculty Allocation.',
      });
      continue;
    }
    if (!contextSubjectIds.has(entry.subjectId)) {
      issues.push({
        subjectId: entry.subjectId,
        subjectCode: entry.subjectCode,
        subjectName: entry.subjectName,
        reason: `Subject does not belong to ${context.programme} (${context.regulation}) Semester ${context.semester}.`,
      });
    }
  }

  // Verify every subject in the context has exactly one active primary faculty member
  const entryBySubjectId = new Map(entries.map((e) => [e.subjectId, e]));
  for (const sub of contextSubjects) {
    const entry = entryBySubjectId.get(sub.id);
    if (!entry || !entry.facultyProfileId) {
      issues.push({
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        reason: entry?.inactiveFacultyFlag
          ? `Previously assigned faculty (${entry.inactiveFacultyLabel || 'Inactive'}) is inactive. Assign an active primary faculty member.`
          : 'No primary faculty member assigned. Every subject must have one primary faculty before publishing.',
      });
      continue;
    }

    const profile = facultyById.get(entry.facultyProfileId);
    if (!profile) {
      issues.push({
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        reason: 'Assigned faculty profile no longer exists in Faculty Master.',
      });
      continue;
    }

    const canonicalCode = normalizeFacultyId(profile.facultyCode);
    if (!canonicalCode) {
      issues.push({
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        reason: `Assigned faculty (${profile.fullName}) is missing a Faculty ID in Faculty Master. Assign a unique Faculty ID before publishing.`,
      });
      continue;
    }

    const idIntegrity = detectFacultyIdIssues(facultyProfiles);
    if (idIntegrity.duplicateProfileIds.has(profile.id)) {
      issues.push({
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        reason: `Duplicate Faculty ID (${canonicalCode}) detected in Faculty Master for ${profile.fullName}. Resolve duplicate Faculty IDs before publishing.`,
      });
      continue;
    }

    if (!profile.active) {
      issues.push({
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        reason: `Assigned faculty (${profile.fullName} – ${canonicalCode}) is inactive in Faculty Master and cannot be published.`,
      });
    }
  }

  // Check for pre-existing duplicate allocation records for the same subject + context
  const duplicateTracker = new Map<string, string[]>();
  for (const alloc of existingAllocations) {
    if (!isPublishedActiveAllocation(alloc)) continue;
    const allocCtx = alloc.contextKey;
    if (allocCtx !== context.contextKey) continue;
    const list = duplicateTracker.get(alloc.subjectId) ?? [];
    list.push(alloc.id);
    duplicateTracker.set(alloc.subjectId, list);
  }
  for (const [subId, docIds] of duplicateTracker.entries()) {
    if (docIds.length > 1) {
      const sub = contextSubjects.find((s) => s.id === subId);
      issues.push({
        subjectId: subId,
        subjectCode: sub?.code || subId,
        subjectName: sub?.name || 'Subject',
        reason: `Duplicate published allocation records (${docIds.length}) detected for this subject and context.`,
      });
    }
  }

  return { valid: issues.length === 0, issues };
}

interface CarryForwardSourceCandidate {
  contextKey: string;
  programme: string;
  regulation: string;
  academicYear: string;
  batch: string;
  semester: number;
  version: number;
  publishedAt: string;
  assignments: {
    subjectId: string;
    subjectCode: string;
    facultyProfileId?: string | null;
    facultyCode?: string | null;
    facultyUid?: string | null;
    facultyEmail?: string | null;
    facultyUsername?: string | null;
    facultyDisplayName?: string | null;
  }[];
}

/**
 * Carry Forward Previous Allocation (Section 4):
 * - Identifies the most relevant previous academic context with matching programme & regulation.
 * - Matches strictly by stable subjectId first, then verified curriculum equivalence (code + programme + regulation).
 *   Never matches by subject name alone.
 * - Flags inactive faculty and refuses to carry them forward as valid assignments.
 * - Clearly flags new/unmatched subjects as requiring allocation.
 * - Returns editable draft suggestions only (never publishes and never mutates prior records).
 */
export function computeCarryForwardSuggestions(
  targetContext: ResolvedAllocationContext,
  targetSubjects: Subject[],
  facultyProfiles: FacultyProfile[],
  allocations: SubjectAllocation[],
  allocationHistory: AllocationHistoryRecord[],
  allSubjects: Subject[]
): CarryForwardSuggestionResult {
  const eligibleTargetSubjects = targetSubjects.filter(isEligibleTheorySubject);
  const candidatesByCtx = new Map<string, CarryForwardSourceCandidate>();
  const subjectById = new Map(allSubjects.map((s) => [s.id, s]));

  // 1. Collect latest published history version per previous context (eligible Theory entries only)
  const sortedHistory = [...allocationHistory].sort(
    (a, b) => b.publishedVersion - a.publishedVersion || b.publishedAt.localeCompare(a.publishedAt)
  );
  for (const h of sortedHistory) {
    if (h.contextKey === targetContext.contextKey) continue;
    if (h.programme !== targetContext.programme || h.regulation !== targetContext.regulation) continue;
    if (candidatesByCtx.has(h.contextKey)) continue;
    const eligibleHistoryEntries = h.entries.filter((e) =>
      classifyAllocationSubjectEligibility({
        subject: subjectById.get(e.subjectId) ?? null,
        courseCode: e.subjectCode,
        courseName: e.subjectName,
      }).eligible
    );
    if (eligibleHistoryEntries.length === 0) continue;
    candidatesByCtx.set(h.contextKey, {
      contextKey: h.contextKey,
      programme: h.programme,
      regulation: h.regulation,
      academicYear: h.academicYear,
      batch: h.batch,
      semester: h.semester,
      version: h.publishedVersion,
      publishedAt: h.publishedAt,
      assignments: eligibleHistoryEntries.map((e) => ({
        subjectId: e.subjectId,
        subjectCode: e.subjectCode,
        facultyProfileId: e.facultyProfileId,
        facultyCode: e.facultyCode,
        facultyUid: e.facultyUid,
        facultyEmail: e.facultyEmail,
        facultyUsername: e.facultyUsername,
        facultyDisplayName: e.facultyDisplayName,
      })),
    });
  }

  // 2. Also include any published /allocations records whose context is not yet in history (eligible Theory only)
  const groupedAlloc = new Map<string, SubjectAllocation[]>();
  for (const a of allocations) {
    if (!isPublishedActiveAllocation(a)) continue;
    const sub = subjectById.get(a.subjectId);
    if (!classifyAllocationRecordEligibility(a, sub).eligible) continue;
    const prog = a.programme || sub?.programme || '';
    const reg = a.regulation || sub?.regulation || '';
    const sem = a.semester ?? sub?.semester;
    if (prog !== targetContext.programme || reg !== targetContext.regulation || !sem) continue;
    const ctxKey =
      a.contextKey ||
      buildAllocationContextKey({
        programme: prog,
        regulation: reg,
        academicYear: a.academicYear,
        batch: a.batch || 'Regular',
        semester: sem,
      });
    if (ctxKey === targetContext.contextKey || candidatesByCtx.has(ctxKey)) continue;
    const list = groupedAlloc.get(ctxKey) ?? [];
    list.push(a);
    groupedAlloc.set(ctxKey, list);
  }
  for (const [ctxKey, list] of groupedAlloc.entries()) {
    const first = list[0];
    const sub = subjectById.get(first.subjectId);
    candidatesByCtx.set(ctxKey, {
      contextKey: ctxKey,
      programme: first.programme || sub?.programme || targetContext.programme,
      regulation: first.regulation || sub?.regulation || targetContext.regulation,
      academicYear: first.academicYear,
      batch: first.batch || 'Regular',
      semester: first.semester ?? sub?.semester ?? targetContext.semester,
      version: first.publishedVersion ?? 1,
      publishedAt: first.publishedAt || first.updatedAt,
      assignments: list.map((a) => ({
        subjectId: a.subjectId,
        subjectCode: a.subjectCode || subjectById.get(a.subjectId)?.code || '',
        facultyProfileId: a.facultyProfileId,
        facultyCode: a.facultyCode,
        facultyUid: a.facultyUid,
        facultyEmail: a.facultyEmail,
        facultyUsername: a.facultyUsername,
        facultyDisplayName: a.facultyDisplayName,
      })),
    });
  }

  const targetSubjectIdSet = new Set(eligibleTargetSubjects.map((s) => s.id));
  const targetCodeSet = new Set(eligibleTargetSubjects.map((s) => s.code.trim().toUpperCase()));

  // Score and select the most relevant previous context
  const scored = Array.from(candidatesByCtx.values())
    .map((c) => {
      let overlap = 0;
      for (const a of c.assignments) {
        if (
          targetSubjectIdSet.has(a.subjectId) ||
          (a.subjectCode && targetCodeSet.has(a.subjectCode.trim().toUpperCase()))
        ) {
          overlap++;
        }
      }
      const sameSemester = c.semester === targetContext.semester ? 1 : 0;
      const isStrictlyPriorYear =
        c.academicYear.localeCompare(targetContext.academicYear) < 0 ? 1 : 0;
      return { candidate: c, overlap, sameSemester, isStrictlyPriorYear };
    })
    .filter((item) => item.overlap > 0)
    .sort((a, b) => {
      if (b.sameSemester !== a.sameSemester) return b.sameSemester - a.sameSemester;
      if (b.isStrictlyPriorYear !== a.isStrictlyPriorYear) {
        return b.isStrictlyPriorYear - a.isStrictlyPriorYear;
      }
      const ayDiff = b.candidate.academicYear.localeCompare(a.candidate.academicYear);
      if (ayDiff !== 0) return ayDiff;
      if (b.overlap !== a.overlap) return b.overlap - a.overlap;
      return b.candidate.publishedAt.localeCompare(a.candidate.publishedAt);
    });

  if (scored.length === 0) {
    return {
      found: false,
      sourceContextKey: null,
      sourceLabel: null,
      sourceAcademicYear: null,
      sourceBatch: null,
      sourceVersion: null,
      entries: [],
      matchedActiveCount: 0,
      inactiveFlaggedCount: 0,
      unmatchedNewCount: eligibleTargetSubjects.length,
    };
  }

  const best = scored[0].candidate;
  const assignBySubjectId = new Map(best.assignments.map((a) => [a.subjectId, a]));
  const assignBySubjectCode = new Map(
    best.assignments
      .filter((a) => a.subjectCode?.trim())
      .map((a) => [a.subjectCode.trim().toUpperCase(), a])
  );

  let matchedActiveCount = 0;
  let inactiveFlaggedCount = 0;
  let unmatchedNewCount = 0;

  const entries: AllocationDraftEntry[] = eligibleTargetSubjects.map((sub) => {
    // 1) Stable subjectId match first; 2) Verified curriculum equivalence (same programme + regulation + subject code)
    // NEVER match by subject name alone.
    const prev =
      assignBySubjectId.get(sub.id) ??
      assignBySubjectCode.get(sub.code.trim().toUpperCase()) ??
      null;

    if (!prev) {
      unmatchedNewCount++;
      return {
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        year: sub.year,
        semester: sub.semester,
        credits: sub.credits,
        facultyProfileId: null,
        facultyCode: '',
        facultyUid: '',
        facultyEmail: '',
        facultyUsername: '',
        facultyDisplayName: '',
        source: 'manual',
        carriedFromContextKey: null,
        carriedFromAcademicYear: null,
        inactiveFacultyFlag: false,
        inactiveFacultyLabel: null,
        unmatchedNewSubject: true,
      };
    }

    const profile = findFacultyProfileMatch(facultyProfiles, {
      facultyProfileId: prev.facultyProfileId,
      facultyUid: prev.facultyUid,
      facultyCode: prev.facultyCode,
      facultyEmail: prev.facultyEmail,
      facultyUsername: prev.facultyUsername,
    });

    if (!profile || !profile.active) {
      inactiveFlaggedCount++;
      const prevName = formatFacultyDisplayWithId(
        profile?.fullName || prev.facultyDisplayName,
        profile?.facultyCode || prev.facultyCode,
        prev.facultyUsername || prev.facultyEmail || 'Inactive Faculty'
      );
      return {
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        year: sub.year,
        semester: sub.semester,
        credits: sub.credits,
        facultyProfileId: null,
        facultyCode: '',
        facultyUid: '',
        facultyEmail: '',
        facultyUsername: '',
        facultyDisplayName: '',
        source: 'carried_forward',
        carriedFromContextKey: best.contextKey,
        carriedFromAcademicYear: best.academicYear,
        inactiveFacultyFlag: true,
        inactiveFacultyLabel: prevName,
        unmatchedNewSubject: false,
      };
    }

    const canonicalCode = normalizeFacultyId(profile.facultyCode);
    matchedActiveCount++;
    return {
      subjectId: sub.id,
      subjectCode: sub.code,
      subjectName: sub.name,
      year: sub.year,
      semester: sub.semester,
      credits: sub.credits,
      facultyProfileId: profile.id,
      facultyCode: canonicalCode,
      facultyUid: buildDeterministicFacultyUid(canonicalCode || profile.username, profile.authUid),
      facultyEmail: profile.email,
      facultyUsername: canonicalCode || profile.username,
      facultyDisplayName: profile.fullName,
      source: 'carried_forward',
      carriedFromContextKey: best.contextKey,
      carriedFromAcademicYear: best.academicYear,
      inactiveFacultyFlag: false,
      inactiveFacultyLabel: null,
      unmatchedNewSubject: false,
    };
  });

  return {
    found: true,
    sourceContextKey: best.contextKey,
    sourceLabel: formatContextLabel({
      programme: best.programme,
      regulation: best.regulation,
      academicYear: best.academicYear,
      batch: best.batch,
      semester: best.semester,
    }),
    sourceAcademicYear: best.academicYear,
    sourceBatch: best.batch,
    sourceVersion: best.version,
    entries,
    matchedActiveCount,
    inactiveFlaggedCount,
    unmatchedNewCount,
  };
}

/**
 * Resolves the exact subjects visible to a logged-in Faculty user strictly from PUBLISHED allocations.
 * - Unpublished drafts are never in `allocations` and never leak to faculty.
 * - Revoked or reassigned subjects immediately disappear for the previous faculty member.
 * - Admin users retain full department visibility across published Theory subjects.
 */
export function resolveFacultyAllocatedSubjects(
  user: AuthUser,
  subjects: Subject[],
  allocations: SubjectAllocation[],
  subjectActivations: SubjectActivation[] = []
): FacultyPortalAccessResult {
  const publishedTheory = subjects.filter((s) => s.published && isEligibleTheorySubject(s));
  const subjectById = new Map(subjects.map((s) => [s.id, s]));

  if (user.role === 'admin') {
    return {
      allocatedSubjects: publishedTheory,
      activeAllocations: allocations.filter(
        (a) =>
          isPublishedActiveAllocation(a) &&
          classifyAllocationRecordEligibility(a, subjectById.get(a.subjectId)).eligible
      ),
      allocationsBySubjectId: new Map(),
    };
  }

  const userProfileId = user.facultyProfileId || '';
  const userEmailLower = user.email?.trim().toLowerCase() || '';
  const userFacultyKey = facultyIdKey(user.facultyCode || user.username);
  const userNameLower = user.username.trim().toLowerCase();

  const matchesUserAllocation = (a: SubjectAllocation): boolean => {
    if (!isPublishedActiveAllocation(a)) return false;
    const sub = subjectById.get(a.subjectId);
    if (!sub || !isSubjectActiveForExamContext(sub, subjectActivations, a.academicYear, a.batch)) {
      return false;
    }
    if (userProfileId && a.facultyProfileId && a.facultyProfileId === userProfileId) return true;
    if (a.facultyUid && a.facultyUid === user.id) return true;
    if (userFacultyKey) {
      if (a.facultyCode && facultyIdKey(a.facultyCode) === userFacultyKey) return true;
      if (a.facultyUsername && facultyIdKey(a.facultyUsername) === userFacultyKey) return true;
    }
    if (a.facultyUsername && a.facultyUsername.trim().toLowerCase() === userNameLower) return true;
    if (userEmailLower && a.facultyEmail?.trim().toLowerCase() === userEmailLower) return true;
    return false;
  };

  const matchingAllocations = allocations.filter(matchesUserAllocation);

  const allocationsBySubjectId = new Map<string, SubjectAllocation[]>();
  for (const alloc of matchingAllocations) {
    const list = allocationsBySubjectId.get(alloc.subjectId) ?? [];
    list.push(alloc);
    allocationsBySubjectId.set(alloc.subjectId, list);
  }

  const allowedIds = new Set(matchingAllocations.map((a) => a.subjectId));
  const allocatedSubjects = publishedTheory
    .filter((s) => allowedIds.has(s.id))
    .sort((a, b) => a.semester - b.semester || a.code.localeCompare(b.code));

  return {
    allocatedSubjects,
    activeAllocations: matchingAllocations,
    allocationsBySubjectId,
  };
}

/**
 * Checks whether a faculty user currently holds an active published allocation for a given subject.
 */
export function hasActivePublishedAllocationForSubject(
  user: AuthUser,
  subjectId: string,
  allocations: SubjectAllocation[]
): boolean {
  if (user.role === 'admin') return true;
  const userProfileId = user.facultyProfileId || '';
  const userEmailLower = user.email?.trim().toLowerCase() || '';
  const userFacultyKey = facultyIdKey(user.facultyCode || user.username);
  const userNameLower = user.username.trim().toLowerCase();

  return allocations.some(
    (a) =>
      a.subjectId === subjectId &&
      isPublishedActiveAllocation(a) &&
      ((userProfileId && a.facultyProfileId === userProfileId) ||
        a.facultyUid === user.id ||
        (userFacultyKey &&
          (facultyIdKey(a.facultyCode) === userFacultyKey ||
            facultyIdKey(a.facultyUsername) === userFacultyKey)) ||
        a.facultyUsername?.trim().toLowerCase() === userNameLower ||
        (userEmailLower && a.facultyEmail?.trim().toLowerCase() === userEmailLower))
  );
}

/**
 * RFC-4180 CSV parser for Faculty Master bulk import.
 */
function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function parseFacultyCsv(
  csvText: string,
  existingProfiles: FacultyProfile[]
): ParsedFacultyCsvRow[] {
  const lines = csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) return [];

  const headerCells = splitCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const findCol = (aliases: string[]): number =>
    headerCells.findIndex((h) => aliases.some((a) => h === a || h.includes(a)));

  const codeIdx = findCol(['facultycode', 'facultyid', 'employeeid', 'empid', 'code']);
  const nameIdx = findCol(['fullname', 'facultyname', 'name']);
  const emailIdx = findCol(['email', 'institutionalemail', 'mail']);
  const deptIdx = findCol(['department', 'dept']);
  const desigIdx = findCol(['designation', 'title', 'role']);
  const statusIdx = findCol(['status', 'active']);

  const seenEmails = new Set<string>();
  const seenCodes = new Set<string>();
  const rows: ParsedFacultyCsvRow[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    const facultyCode = normalizeFacultyId(codeIdx >= 0 ? cells[codeIdx] : '');
    const fullName = (nameIdx >= 0 ? cells[nameIdx] : '') || '';
    const email = ((emailIdx >= 0 ? cells[emailIdx] : '') || '').toLowerCase();
    // Faculty ID is the single canonical login username (never creates a separate divergent username)
    const username = facultyCode;
    const department = (deptIdx >= 0 ? cells[deptIdx] : '') || '';
    const designation = (desigIdx >= 0 ? cells[desigIdx] : '') || '';
    const statusRaw = ((statusIdx >= 0 ? cells[statusIdx] : '') || 'active').toLowerCase();
    const active = !['inactive', 'disabled', 'false', '0', 'no'].includes(statusRaw);

    const errors: string[] = [];
    if (!facultyCode) {
      errors.push('Missing Faculty ID');
    } else if (!isValidFacultyId(facultyCode)) {
      errors.push('Invalid Faculty ID format');
    }
    if (!fullName) errors.push('Missing Full Name');
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.push('Invalid institutional email');
    }
    if (email && seenEmails.has(email)) errors.push('Duplicate email in CSV');
    if (facultyCode && seenCodes.has(facultyIdKey(facultyCode))) {
      errors.push('Duplicate Faculty ID in CSV');
    }
    if (email) seenEmails.add(email);
    if (facultyCode) seenCodes.add(facultyIdKey(facultyCode));

    const matchByCode = facultyCode
      ? existingProfiles.find((p) => facultyIdKey(p.facultyCode) === facultyIdKey(facultyCode))
      : undefined;
    const matchByEmail = email
      ? existingProfiles.find((p) => p.email.trim().toLowerCase() === email)
      : undefined;

    if (matchByCode && matchByEmail && matchByCode.id !== matchByEmail.id) {
      errors.push(
        `Faculty ID "${facultyCode}" belongs to ${matchByCode.fullName} while email "${email}" belongs to ${matchByEmail.fullName}`
      );
    }

    const existingMatch = matchByCode ?? matchByEmail;

    rows.push({
      rowNumber: i + 1,
      facultyCode,
      fullName,
      email,
      username,
      department,
      designation,
      active,
      errors,
      existingMatchId: existingMatch?.id ?? null,
    });
  }

  return rows;
}

// =============================================================================
// Phase 3 — Subject-First Allocation & Faculty-Wise Read-Only Projection Helpers
// =============================================================================

export type SubjectRowAllocationStatus = 'not_allocated' | 'draft' | 'allocated' | 'published';

export interface SubjectFirstFilterSelection {
  programme: string;
  regulation: string;
  academicYear: string;
  semester: string;
  batch?: string;
}

export interface SubjectFirstContextOptions {
  programmes: string[];
  regulations: string[];
  academicYears: string[];
  semesters: number[];
  batches: string[];
  effectiveBatch: string;
  isComplete: boolean;
  resolved: ResolvedAllocationContext | null;
}

export interface SubjectAllocationRowView {
  subject: Subject;
  entry: AllocationDraftEntry;
  assignedFaculty: FacultyProfile | null;
  assignedDisplayName: string;
  assignedFacultyCode: string;
  assignedDepartment: string;
  status: SubjectRowAllocationStatus;
  publishedAllocation: SubjectAllocation | null;
  existingImportedAllocation: SubjectAllocation | null;
  hasUnsavedChange: boolean;
  hasInactiveFacultyWarning: boolean;
  inactiveFacultyLabel: string | null;
}

export interface PreservedInactiveAllocationRow {
  allocation: SubjectAllocation;
  subject: Subject | null;
  subjectCode: string;
  subjectName: string;
  year: number | null;
  semester: number | null;
  credits: number | null;
  facultyDisplayName: string;
  facultyCode: string;
  facultyDepartment: string;
  allocationStatus: 'published' | 'allocated';
}

export interface SubjectAllocationBoardSummary {
  totalEligible: number;
  publishedCount: number;
  allocatedCount: number;
  draftCount: number;
  unallocatedCount: number;
  assignedCount: number;
  preservedInactiveCount: number;
}

export interface SubjectAllocationBoardState {
  eligibleRows: SubjectAllocationRowView[];
  preservedInactiveRows: PreservedInactiveAllocationRow[];
  summary: SubjectAllocationBoardSummary;
}

export interface FacultyWiseAssignedSubject {
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  programme: string;
  regulation: string;
  academicYear: string;
  semester: number;
  batch: string;
  credits: number | null;
  allocationStatus: 'published' | 'allocated' | 'draft';
  subjectActive: boolean;
  allocationId?: string;
}

export interface FacultyWiseSummaryRow {
  facultyKey: string;
  facultyProfile: FacultyProfile | null;
  facultyName: string;
  facultyCode: string;
  department: string;
  designation: string;
  email: string;
  activeFaculty: boolean;
  assignedSubjects: FacultyWiseAssignedSubject[];
  publishedCount: number;
  allocatedCount: number;
  draftCount: number;
  inactiveSubjectCount: number;
  totalCount: number;
}

function compareRegulationsNewestFirst(a: string, b: string): number {
  const yearA = Number((a.match(/(19|20)\d{2}/) || [])[0] || 0);
  const yearB = Number((b.match(/(19|20)\d{2}/) || [])[0] || 0);
  if (yearA !== yearB) return yearB - yearA;
  return a.localeCompare(b);
}

function normalizeSubjectCodeKey(raw: string | null | undefined): string {
  return (raw || '').trim().replace(/\s+/g, '').toUpperCase();
}

function allocationMatchesAcademicContext(
  a: SubjectAllocation,
  sub: Subject | undefined,
  context: ResolvedAllocationContext
): boolean {
  if (a.contextKey && a.contextKey === context.contextKey) return true;
  const prog = (a.programme || sub?.programme || '').trim();
  const reg = (a.regulation || sub?.regulation || '').trim();
  const sem = a.semester ?? sub?.semester;
  const ay = (a.academicYear || '').trim();
  if (prog && prog !== context.programme) return false;
  if (reg && reg !== context.regulation) return false;
  if (ay && ay !== context.academicYear) return false;
  if (sem !== undefined && sem !== context.semester) return false;
  const aBatch = (a.batch || 'Regular').trim().toLowerCase();
  const cBatch = (context.batch || 'Regular').trim().toLowerCase();
  return aBatch === cBatch;
}

/**
 * Resolves dynamic 4-filter options (Programme -> Regulation -> Academic Year -> Semester)
 * strictly from real Firestore curriculum, activation, and allocation records.
 * Smoothly auto-resolves Batch (preferring existing batch records or 'Regular') so Admin
 * never hits an unnecessary blocking step while preserving full multi-batch compatibility.
 */
export function resolveSubjectFirstContextOptions(
  dataset: {
    academicYears?: AcademicYearRecord[];
    batches: CurriculumBatch[];
    subjects: Subject[];
    subjectActivations?: SubjectActivation[];
    allocations: SubjectAllocation[];
    allocationDrafts: AllocationDraft[];
    allocationHistory: AllocationHistoryRecord[];
  },
  selected: SubjectFirstFilterSelection
): SubjectFirstContextOptions {
  const publishedTheory = dataset.subjects.filter(
    (s) => s.published && isEligibleTheorySubject(s)
  );
  const subjectById = new Map(dataset.subjects.map((s) => [s.id, s]));

  // 1. Programmes
  const progSet = new Set<string>();
  for (const s of publishedTheory) if (s.programme?.trim()) progSet.add(s.programme.trim());
  for (const b of dataset.batches) if (b.programme?.trim()) progSet.add(b.programme.trim());
  for (const a of dataset.allocations) {
    const sub = subjectById.get(a.subjectId);
    const p = (a.programme || sub?.programme || '').trim();
    if (p && classifyAllocationRecordEligibility(a, sub).eligible) progSet.add(p);
  }
  for (const d of dataset.allocationDrafts) if (d.programme?.trim()) progSet.add(d.programme.trim());
  for (const h of dataset.allocationHistory) {
    if (!h.contextKey.startsWith('audit_') && h.programme?.trim()) progSet.add(h.programme.trim());
  }
  const programmes = Array.from(progSet).sort((a, b) => a.localeCompare(b));
  const effProg = selected.programme && programmes.includes(selected.programme) ? selected.programme : '';

  // 2. Regulations (newest first, e.g. PCI 2026 before older PCI regulations)
  const regSet = new Set<string>();
  if (effProg) {
    for (const s of publishedTheory) {
      if (s.programme === effProg && s.regulation?.trim()) regSet.add(s.regulation.trim());
    }
    for (const b of dataset.batches) {
      if (b.programme === effProg && b.regulation?.trim()) regSet.add(b.regulation.trim());
    }
    for (const a of dataset.allocations) {
      const sub = subjectById.get(a.subjectId);
      const p = (a.programme || sub?.programme || '').trim();
      const r = (a.regulation || sub?.regulation || '').trim();
      if (p === effProg && r && classifyAllocationRecordEligibility(a, sub).eligible) {
        regSet.add(r);
      }
    }
    for (const d of dataset.allocationDrafts) {
      if (d.programme === effProg && d.regulation?.trim()) regSet.add(d.regulation.trim());
    }
    for (const h of dataset.allocationHistory) {
      if (!h.contextKey.startsWith('audit_') && h.programme === effProg && h.regulation?.trim()) {
        regSet.add(h.regulation.trim());
      }
    }
  }
  const regulations = Array.from(regSet).sort(compareRegulationsNewestFirst);
  const effReg = selected.regulation && regulations.includes(selected.regulation) ? selected.regulation : '';

  // 3. Academic Years (central Academic Year Registry merged compatibly with records — independent of Regulation)
  const extraSubjectFirstAYs: Array<string | undefined | null> = [];
  if (effProg && effReg) {
    for (const s of publishedTheory) {
      if (s.programme === effProg && s.regulation === effReg && s.academicYear?.trim()) {
        extraSubjectFirstAYs.push(s.academicYear.trim());
      }
    }
    for (const act of dataset.subjectActivations ?? []) {
      if (act.programme === effProg && act.regulation === effReg && act.academicYear?.trim()) {
        extraSubjectFirstAYs.push(act.academicYear.trim());
      }
    }
    for (const b of dataset.batches) {
      if (b.programme === effProg && b.regulation === effReg && b.academicYear?.trim()) {
        extraSubjectFirstAYs.push(b.academicYear.trim());
      }
    }
    for (const a of dataset.allocations) {
      const sub = subjectById.get(a.subjectId);
      const p = (a.programme || sub?.programme || '').trim();
      const r = (a.regulation || sub?.regulation || '').trim();
      if (p === effProg && r === effReg && a.academicYear?.trim()) {
        extraSubjectFirstAYs.push(a.academicYear.trim());
      }
    }
    for (const d of dataset.allocationDrafts) {
      if (d.programme === effProg && d.regulation === effReg && d.academicYear?.trim()) {
        extraSubjectFirstAYs.push(d.academicYear.trim());
      }
    }
    for (const h of dataset.allocationHistory) {
      if (
        !h.contextKey.startsWith('audit_') &&
        h.programme === effProg &&
        h.regulation === effReg &&
        h.academicYear?.trim()
      ) {
        extraSubjectFirstAYs.push(h.academicYear.trim());
      }
    }
  }
  const academicYears =
    effProg && effReg
      ? resolveAcademicYearValueList({
          registry: dataset.academicYears,
          extraValues: extraSubjectFirstAYs,
          includeInactive: true,
          preserveValue: selected.academicYear || null,
        })
      : [];
  const effAY =
    selected.academicYear && academicYears.includes(selected.academicYear)
      ? selected.academicYear
      : '';

  // 4. Semesters
  const semSet = new Set<number>();
  if (effProg && effReg && effAY) {
    for (const s of publishedTheory) {
      if (s.programme === effProg && s.regulation === effReg && s.academicYear === effAY) {
        semSet.add(s.semester);
      }
    }
    if (semSet.size === 0) {
      for (const s of publishedTheory) {
        if (s.programme === effProg && s.regulation === effReg) {
          semSet.add(s.semester);
        }
      }
    }
    for (const d of dataset.allocationDrafts) {
      if (d.programme === effProg && d.regulation === effReg && d.academicYear === effAY) {
        semSet.add(d.semester);
      }
    }
    for (const h of dataset.allocationHistory) {
      if (
        !h.contextKey.startsWith('audit_') &&
        h.programme === effProg &&
        h.regulation === effReg &&
        h.academicYear === effAY
      ) {
        semSet.add(h.semester);
      }
    }
  }
  const semesters = Array.from(semSet).sort((a, b) => a - b);
  const parsedSem = Number(selected.semester);
  const effSemester =
    selected.semester && Number.isInteger(parsedSem) && semesters.includes(parsedSem)
      ? parsedSem
      : null;

  // 5. Batches (discovered dynamically from subjectActivations, allocations, drafts, history; falls back to 'Regular' when no cohort exists yet)
  const batchSet = new Set<string>();
  if (effProg && effReg && effAY) {
    for (const act of dataset.subjectActivations ?? []) {
      if (
        act.programme === effProg &&
        act.regulation === effReg &&
        academicYearMatches(act.academicYear, effAY) &&
        act.batch?.trim()
      ) {
        batchSet.add(act.batch.trim());
      }
    }
    for (const a of dataset.allocations) {
      const sub = subjectById.get(a.subjectId);
      const p = (a.programme || sub?.programme || '').trim();
      const r = (a.regulation || sub?.regulation || '').trim();
      if (p === effProg && r === effReg && academicYearMatches(a.academicYear, effAY) && a.batch?.trim()) {
        batchSet.add(a.batch.trim());
      }
    }
    for (const d of dataset.allocationDrafts) {
      if (
        d.programme === effProg &&
        d.regulation === effReg &&
        academicYearMatches(d.academicYear, effAY) &&
        d.batch?.trim()
      ) {
        batchSet.add(d.batch.trim());
      }
    }
    for (const h of dataset.allocationHistory) {
      if (
        !h.contextKey.startsWith('audit_') &&
        h.programme === effProg &&
        h.regulation === effReg &&
        academicYearMatches(h.academicYear, effAY) &&
        h.batch?.trim()
      ) {
        batchSet.add(h.batch.trim());
      }
    }
    // Also surface existing cohort batches configured in subjectActivations across academic years
    for (const act of dataset.subjectActivations ?? []) {
      if (act.programme === effProg && act.regulation === effReg && act.batch?.trim()) {
        batchSet.add(act.batch.trim());
      }
    }
    if (selected.batch?.trim()) {
      batchSet.add(selected.batch.trim());
    }
    if (batchSet.size === 0) {
      batchSet.add('Regular');
    }
  }
  const batches = Array.from(batchSet).sort((a, b) => a.localeCompare(b));
  const preferredBatch =
    selected.batch?.trim() && batches.includes(selected.batch.trim())
      ? selected.batch.trim()
      : batches.includes('Regular')
      ? 'Regular'
      : batches[0] || 'Regular';

  const isComplete = Boolean(effProg && effReg && effAY && effSemester !== null);
  const resolved: ResolvedAllocationContext | null = isComplete
    ? {
        contextKey: buildAllocationContextKey({
          programme: effProg,
          regulation: effReg,
          academicYear: effAY,
          batch: preferredBatch,
          semester: effSemester!,
        }),
        programme: effProg,
        regulation: effReg,
        academicYear: effAY,
        batch: preferredBatch,
        semester: effSemester!,
        year: Math.ceil(effSemester! / 2),
      }
    : null;

  return {
    programmes,
    regulations,
    academicYears,
    semesters,
    batches,
    effectiveBatch: preferredBatch,
    isComplete,
    resolved,
  };
}

/**
 * Hydrates working allocation entries for the selected context from:
 * 1) Saved AllocationDraft (if present)
 * 2) Published active allocations in this context
 * 3) Existing verified/imported allocations in this context (with assigned faculty)
 * 4) Unallocated blank row
 */
export function buildWorkingAllocationEntriesWithExisting(
  contextSubjects: Subject[],
  draft: AllocationDraft | null,
  contextAllocations: SubjectAllocation[],
  facultyProfiles: FacultyProfile[]
): AllocationDraftEntry[] {
  const publishedForContext = contextAllocations.filter(isPublishedActiveAllocation);
  const baseEntries = buildWorkingAllocationEntries(
    contextSubjects,
    draft,
    publishedForContext,
    facultyProfiles
  );

  // If no draft and no published allocation for a subject, hydrate from verified imported allocation if one exists
  const draftSubjectIds = new Set((draft?.entries ?? []).map((e) => e.subjectId));
  const publishedSubjectIds = new Set(publishedForContext.map((a) => a.subjectId));

  const importedBySubId = new Map<string, SubjectAllocation>();
  const importedByCode = new Map<string, SubjectAllocation>();
  for (const alloc of contextAllocations) {
    if (isPublishedActiveAllocation(alloc)) continue;
    if (alloc.allocationStatus === 'revoked' || alloc.allocationStatus === 'not_allocated') {
      continue;
    }
    const hasAssignedFaculty = Boolean(
      alloc.facultyProfileId || alloc.facultyCode || alloc.facultyEmail || alloc.facultyUsername
    );
    if (!hasAssignedFaculty) continue;
    if (alloc.subjectId && !importedBySubId.has(alloc.subjectId)) {
      importedBySubId.set(alloc.subjectId, alloc);
    }
    const codeKey = normalizeSubjectCodeKey(alloc.subjectCode);
    if (codeKey && !importedByCode.has(codeKey)) {
      importedByCode.set(codeKey, alloc);
    }
  }

  return baseEntries.map((entry) => {
    if (
      draftSubjectIds.has(entry.subjectId) ||
      publishedSubjectIds.has(entry.subjectId) ||
      entry.facultyProfileId
    ) {
      return entry;
    }

    const imp =
      importedBySubId.get(entry.subjectId) ??
      importedByCode.get(normalizeSubjectCodeKey(entry.subjectCode)) ??
      null;
    if (!imp) return entry;

    const matchedFaculty = findFacultyProfileMatch(facultyProfiles, {
      facultyProfileId: imp.facultyProfileId,
      facultyUid: imp.facultyUid,
      facultyCode: imp.facultyCode,
      facultyEmail: imp.facultyEmail,
      facultyUsername: imp.facultyUsername,
    });
    if (!matchedFaculty) return entry;

    const canonicalCode = normalizeFacultyId(matchedFaculty.facultyCode || imp.facultyCode);
    const isInactive = !matchedFaculty.active;

    return {
      ...entry,
      facultyProfileId: isInactive ? null : matchedFaculty.id,
      facultyCode: isInactive ? '' : canonicalCode,
      facultyUid: isInactive
        ? ''
        : buildDeterministicFacultyUid(canonicalCode || matchedFaculty.username, matchedFaculty.authUid),
      facultyEmail: isInactive ? '' : matchedFaculty.email,
      facultyUsername: isInactive ? '' : canonicalCode || matchedFaculty.username,
      facultyDisplayName: isInactive ? '' : matchedFaculty.fullName,
      source: 'manual',
      inactiveFacultyFlag: isInactive,
      inactiveFacultyLabel: isInactive
        ? formatFacultyDisplayWithId(matchedFaculty.fullName, canonicalCode, matchedFaculty.username)
        : null,
    };
  });
}

/**
 * Builds the Subject-First Allocation Board state:
 * - `eligibleRows`: strictly Active published Theory subjects in context with deterministic status
 *   ('not_allocated' | 'draft' | 'allocated' | 'published').
 * - `preservedInactiveRows`: existing allocations in this context whose subject is currently
 *   marked Inactive in Subject Management (preserved read-only, excluded from new allocations).
 */
export function resolveSubjectAllocationBoardState(params: {
  context: ResolvedAllocationContext;
  subjects: Subject[];
  subjectActivations: SubjectActivation[];
  allocations: SubjectAllocation[];
  allocationDraft: AllocationDraft | null;
  workingEntries: AllocationDraftEntry[];
  facultyProfiles: FacultyProfile[];
}): SubjectAllocationBoardState {
  const {
    context,
    subjects,
    subjectActivations,
    allocations,
    allocationDraft,
    workingEntries,
    facultyProfiles,
  } = params;

  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const facultyById = new Map(facultyProfiles.map((f) => [f.id, f]));

  const eligibleSubjects = getSubjectsForAllocationContext(
    subjects,
    context,
    subjectActivations
  );
  const eligibleSubjectIdSet = new Set(eligibleSubjects.map((s) => s.id));

  // All non-revoked eligible Theory allocations matching this context
  const contextAllocs = allocations.filter((a) => {
    if (a.allocationStatus === 'revoked') return false;
    const sub = subjectById.get(a.subjectId);
    if (!classifyAllocationRecordEligibility(a, sub).eligible) return false;
    return allocationMatchesAcademicContext(a, sub, context);
  });

  const publishedBySubId = new Map<string, SubjectAllocation>();
  const importedBySubId = new Map<string, SubjectAllocation>();
  const importedByCode = new Map<string, SubjectAllocation>();
  for (const a of contextAllocs) {
    if (isPublishedActiveAllocation(a)) {
      publishedBySubId.set(a.subjectId, a);
    } else if (a.allocationStatus !== 'not_allocated') {
      if (a.subjectId) importedBySubId.set(a.subjectId, a);
      const ck = normalizeSubjectCodeKey(a.subjectCode);
      if (ck) importedByCode.set(ck, a);
    }
  }

  const draftEntryBySubId = new Map((allocationDraft?.entries ?? []).map((e) => [e.subjectId, e]));
  const workingBySubId = new Map(workingEntries.map((e) => [e.subjectId, e]));

  const eligibleRows: SubjectAllocationRowView[] = eligibleSubjects.map((sub) => {
    const pub = publishedBySubId.get(sub.id) ?? null;
    const imp =
      importedBySubId.get(sub.id) ??
      importedByCode.get(normalizeSubjectCodeKey(sub.code)) ??
      null;
    const savedDraftEntry = draftEntryBySubId.get(sub.id) ?? null;
    const entry: AllocationDraftEntry =
      workingBySubId.get(sub.id) ?? {
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        year: sub.year,
        semester: sub.semester,
        credits: sub.credits,
        facultyProfileId: null,
        facultyCode: '',
        facultyUid: '',
        facultyEmail: '',
        facultyUsername: '',
        facultyDisplayName: '',
        source: 'manual',
        inactiveFacultyFlag: false,
        inactiveFacultyLabel: null,
      };

    const assignedFaculty = entry.facultyProfileId
      ? facultyById.get(entry.facultyProfileId) ??
        findFacultyProfileMatch(facultyProfiles, {
          facultyProfileId: entry.facultyProfileId,
          facultyCode: entry.facultyCode,
          facultyEmail: entry.facultyEmail,
          facultyUsername: entry.facultyUsername,
        })
      : null;

    const hasAssignment = Boolean(entry.facultyProfileId || entry.facultyCode);

    // Compare against saved persisted baseline (saved draft if present, else published, else imported)
    const baselineFacultyId = savedDraftEntry
      ? savedDraftEntry.facultyProfileId ?? null
      : pub
      ? findFacultyProfileMatch(facultyProfiles, {
          facultyProfileId: pub.facultyProfileId,
          facultyCode: pub.facultyCode,
          facultyEmail: pub.facultyEmail,
          facultyUsername: pub.facultyUsername,
        })?.id ?? pub.facultyProfileId ?? null
      : imp
      ? findFacultyProfileMatch(facultyProfiles, {
          facultyProfileId: imp.facultyProfileId,
          facultyCode: imp.facultyCode,
          facultyEmail: imp.facultyEmail,
          facultyUsername: imp.facultyUsername,
        })?.id ?? imp.facultyProfileId ?? null
      : null;
    const hasUnsavedChange = (entry.facultyProfileId ?? null) !== baselineFacultyId;

    const pubFacultyId = pub
      ? findFacultyProfileMatch(facultyProfiles, {
          facultyProfileId: pub.facultyProfileId,
          facultyCode: pub.facultyCode,
          facultyEmail: pub.facultyEmail,
          facultyUsername: pub.facultyUsername,
        })?.id ?? pub.facultyProfileId ?? null
      : null;

    const impFacultyId = imp
      ? findFacultyProfileMatch(facultyProfiles, {
          facultyProfileId: imp.facultyProfileId,
          facultyCode: imp.facultyCode,
          facultyEmail: imp.facultyEmail,
          facultyUsername: imp.facultyUsername,
        })?.id ?? imp.facultyProfileId ?? null
      : null;

    let status: SubjectRowAllocationStatus;
    if (!hasAssignment) {
      status = 'not_allocated';
    } else if (
      pub &&
      !savedDraftEntry &&
      !hasUnsavedChange &&
      (entry.facultyProfileId ?? null) === pubFacultyId
    ) {
      status = 'published';
    } else if (savedDraftEntry || hasUnsavedChange) {
      status = 'draft';
    } else if (imp && (entry.facultyProfileId ?? null) === impFacultyId) {
      status = 'allocated';
    } else {
      status = 'draft';
    }

    return {
      subject: sub,
      entry,
      assignedFaculty,
      assignedDisplayName: assignedFaculty?.fullName || entry.facultyDisplayName || '',
      assignedFacultyCode: normalizeFacultyId(assignedFaculty?.facultyCode || entry.facultyCode),
      assignedDepartment: assignedFaculty?.department || '',
      status,
      publishedAllocation: pub,
      existingImportedAllocation: imp,
      hasUnsavedChange,
      hasInactiveFacultyWarning: Boolean(
        entry.inactiveFacultyFlag || (assignedFaculty && !assignedFaculty.active)
      ),
      inactiveFacultyLabel:
        entry.inactiveFacultyLabel ||
        (assignedFaculty && !assignedFaculty.active
          ? formatFacultyDisplayWithId(
              assignedFaculty.fullName,
              assignedFaculty.facultyCode,
              assignedFaculty.username
            )
          : null),
    };
  });

  // Detect preserved existing allocations in this context whose subject is currently Inactive
  const preservedInactiveRows: PreservedInactiveAllocationRow[] = [];
  const seenPreservedSubIds = new Set<string>();
  for (const a of contextAllocs) {
    if (eligibleSubjectIdSet.has(a.subjectId)) continue;
    const sub = subjectById.get(a.subjectId) ?? null;
    if (!sub) continue;
    if (isSubjectActiveForExamContext(sub, subjectActivations, context.academicYear, context.batch)) continue;
    if (seenPreservedSubIds.has(sub.id)) continue;
    seenPreservedSubIds.add(sub.id);

    const fac = findFacultyProfileMatch(facultyProfiles, {
      facultyProfileId: a.facultyProfileId,
      facultyUid: a.facultyUid,
      facultyCode: a.facultyCode,
      facultyEmail: a.facultyEmail,
      facultyUsername: a.facultyUsername,
    });
    preservedInactiveRows.push({
      allocation: a,
      subject: sub,
      subjectCode: sub.code || a.subjectCode || '—',
      subjectName: sub.name || a.subjectName || 'Subject',
      year: sub.year ?? a.year ?? null,
      semester: sub.semester ?? a.semester ?? null,
      credits: sub.credits ?? a.credits ?? null,
      facultyDisplayName: fac?.fullName || a.facultyDisplayName || a.sourceFacultyName || 'Assigned Faculty',
      facultyCode: normalizeFacultyId(fac?.facultyCode || a.facultyCode || a.facultyUsername),
      facultyDepartment: fac?.department || a.department || '',
      allocationStatus: isPublishedActiveAllocation(a) ? 'published' : 'allocated',
    });
  }
  preservedInactiveRows.sort((a, b) => a.subjectCode.localeCompare(b.subjectCode));

  const publishedCount = eligibleRows.filter((r) => r.status === 'published').length;
  const allocatedCount = eligibleRows.filter((r) => r.status === 'allocated').length;
  const draftCount = eligibleRows.filter((r) => r.status === 'draft').length;
  const unallocatedCount = eligibleRows.filter((r) => r.status === 'not_allocated').length;

  return {
    eligibleRows,
    preservedInactiveRows,
    summary: {
      totalEligible: eligibleRows.length,
      publishedCount,
      allocatedCount,
      draftCount,
      unallocatedCount,
      assignedCount: eligibleRows.length - unallocatedCount,
      preservedInactiveCount: preservedInactiveRows.length,
    },
  };
}

/**
 * Searches Faculty Master profiles by Faculty Name, Faculty ID, Department, Designation, or Email
 * for the dedicated Subject Allocation modal.
 */
export function searchFacultyMasterForAssignment(
  facultyProfiles: FacultyProfile[],
  query: string,
  includeProfileId?: string | null
): FacultyProfile[] {
  const q = query.trim().toLowerCase();
  const eligible = facultyProfiles.filter(
    (f) => f.active || (includeProfileId && f.id === includeProfileId)
  );
  const filtered = q
    ? eligible.filter((f) => {
        const hay = [f.fullName, f.facultyCode, f.username, f.department, f.designation, f.email]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      })
    : eligible;

  return filtered.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (q) {
      const aCode = normalizeFacultyId(a.facultyCode).toLowerCase();
      const bCode = normalizeFacultyId(b.facultyCode).toLowerCase();
      const aExact = aCode === q || a.fullName.toLowerCase().startsWith(q) ? 0 : 1;
      const bExact = bCode === q || b.fullName.toLowerCase().startsWith(q) ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
    }
    return a.fullName.localeCompare(b.fullName);
  });
}

/**
 * Builds a read-oriented Faculty-wise secondary view derived directly from existing
 * `/allocations` and `/allocationDrafts` records without creating duplicate records.
 */
export function buildFacultyWiseAllocationSummaries(params: {
  facultyProfiles: FacultyProfile[];
  allocations: SubjectAllocation[];
  allocationDrafts: AllocationDraft[];
  subjects: Subject[];
  subjectActivations: SubjectActivation[];
  filters?: {
    programme?: string;
    regulation?: string;
    academicYear?: string;
    semester?: string;
    department?: string;
    searchQuery?: string;
  };
}): FacultyWiseSummaryRow[] {
  const {
    facultyProfiles,
    allocations,
    allocationDrafts,
    subjects,
    subjectActivations,
    filters = {},
  } = params;

  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const buckets = new Map<string, FacultyWiseSummaryRow>();

  const ensureBucket = (
    profile: FacultyProfile | null,
    fallback: { name?: string | null; code?: string | null; email?: string | null; dept?: string | null }
  ): FacultyWiseSummaryRow => {
    const code = normalizeFacultyId(profile?.facultyCode || fallback.code || '');
    const key = profile?.id || (code ? `code:${facultyIdKey(code)}` : `name:${(fallback.name || 'unknown').toLowerCase()}`);
    const existing = buckets.get(key);
    if (existing) return existing;
    const created: FacultyWiseSummaryRow = {
      facultyKey: key,
      facultyProfile: profile,
      facultyName: profile?.fullName || (fallback.name || '').trim() || code || 'Unresolved Faculty',
      facultyCode: code,
      department: profile?.department || (fallback.dept || '').trim() || '—',
      designation: profile?.designation || '',
      email: profile?.email || (fallback.email || '').trim() || '',
      activeFaculty: profile ? profile.active : true,
      assignedSubjects: [],
      publishedCount: 0,
      allocatedCount: 0,
      draftCount: 0,
      inactiveSubjectCount: 0,
      totalCount: 0,
    };
    buckets.set(key, created);
    return created;
  };

  // Deduplicate subject assignments per (facultyKey, contextKey/subjectId) preferring Draft override -> Published -> Allocated
  const seenAssignmentKeys = new Set<string>();

  const passesContextFilters = (item: {
    programme: string;
    regulation: string;
    academicYear: string;
    semester: number;
  }): boolean => {
    if (filters.programme && filters.programme !== 'ALL' && item.programme !== filters.programme) {
      return false;
    }
    if (filters.regulation && filters.regulation !== 'ALL' && item.regulation !== filters.regulation) {
      return false;
    }
    if (
      filters.academicYear &&
      filters.academicYear !== 'ALL' &&
      !academicYearMatches(item.academicYear, filters.academicYear)
    ) {
      return false;
    }
    if (
      filters.semester &&
      filters.semester !== 'ALL' &&
      String(item.semester) !== filters.semester
    ) {
      return false;
    }
    return true;
  };

  // 1. Existing /allocations records (published & verified imported — exclude revoked/not_allocated)
  for (const a of allocations) {
    if (a.allocationStatus === 'revoked' || a.allocationStatus === 'not_allocated') continue;
    const sub = subjectById.get(a.subjectId);
    if (!classifyAllocationRecordEligibility(a, sub).eligible) continue;

    const hasAssignedFaculty = Boolean(
      a.facultyProfileId || a.facultyCode || a.facultyEmail || a.facultyUsername || a.facultyDisplayName
    );
    if (!hasAssignedFaculty) continue;

    const programme = (a.programme || sub?.programme || '').trim() || '—';
    const regulation = (a.regulation || sub?.regulation || '').trim() || '—';
    const academicYear = (a.academicYear || sub?.academicYear || '').trim() || '—';
    const semester = a.semester ?? sub?.semester ?? 0;
    const batch = (a.batch || 'Regular').trim();

    if (!passesContextFilters({ programme, regulation, academicYear, semester })) continue;

    const profile = findFacultyProfileMatch(facultyProfiles, {
      facultyProfileId: a.facultyProfileId,
      facultyUid: a.facultyUid,
      facultyCode: a.facultyCode,
      facultyEmail: a.facultyEmail,
      facultyUsername: a.facultyUsername,
    });
    const bucket = ensureBucket(profile, {
      name: a.facultyDisplayName || a.sourceFacultyName,
      code: a.facultyCode || a.facultyUsername,
      email: a.facultyEmail || a.sourceFacultyEmail,
      dept: a.department,
    });

    const dedupeKey = `${bucket.facultyKey}::${programme}::${regulation}::${academicYear}::${batch}::${semester}::${a.subjectId || normalizeSubjectCodeKey(a.subjectCode)}`;
    if (seenAssignmentKeys.has(dedupeKey)) continue;
    seenAssignmentKeys.add(dedupeKey);

    const subjectActive = sub
      ? isSubjectActiveForExamContext(sub, subjectActivations, academicYear, batch)
      : true;
    const status: 'published' | 'allocated' = isPublishedActiveAllocation(a)
      ? 'published'
      : 'allocated';

    bucket.assignedSubjects.push({
      subjectId: a.subjectId,
      subjectCode: sub?.code || a.subjectCode || '—',
      subjectName: sub?.name || a.subjectName || 'Subject',
      programme,
      regulation,
      academicYear,
      semester,
      batch,
      credits: sub?.credits ?? a.credits ?? null,
      allocationStatus: status,
      subjectActive,
      allocationId: a.id,
    });
  }

  // 2. Saved AllocationDraft entries (unpublished drafts — tagged clearly as 'draft')
  for (const draft of allocationDrafts) {
    const programme = draft.programme;
    const regulation = draft.regulation;
    const academicYear = draft.academicYear;
    const semester = draft.semester;
    const batch = draft.batch || 'Regular';
    if (!passesContextFilters({ programme, regulation, academicYear, semester })) continue;

    for (const entry of draft.entries) {
      if (!entry.facultyProfileId && !entry.facultyCode) continue;
      const sub = subjectById.get(entry.subjectId);
      if (sub && !isEligibleTheorySubject(sub)) continue;

      const profile = findFacultyProfileMatch(facultyProfiles, {
        facultyProfileId: entry.facultyProfileId,
        facultyUid: entry.facultyUid,
        facultyCode: entry.facultyCode,
        facultyEmail: entry.facultyEmail,
        facultyUsername: entry.facultyUsername,
      });
      const bucket = ensureBucket(profile, {
        name: entry.facultyDisplayName,
        code: entry.facultyCode || entry.facultyUsername,
        email: entry.facultyEmail,
      });

      const dedupeKey = `${bucket.facultyKey}::${programme}::${regulation}::${academicYear}::${batch}::${semester}::${entry.subjectId}`;
      if (seenAssignmentKeys.has(dedupeKey)) continue;
      seenAssignmentKeys.add(dedupeKey);

      const subjectActive = sub
        ? isSubjectActiveForExamContext(sub, subjectActivations, academicYear, batch)
        : true;

      bucket.assignedSubjects.push({
        subjectId: entry.subjectId,
        subjectCode: sub?.code || entry.subjectCode,
        subjectName: sub?.name || entry.subjectName,
        programme,
        regulation,
        academicYear,
        semester,
        batch,
        credits: sub?.credits ?? entry.credits ?? null,
        allocationStatus: 'draft',
        subjectActive,
      });
    }
  }

  const deptFilter = (filters.department || '').trim();
  const q = (filters.searchQuery || '').trim().toLowerCase();

  const rows: FacultyWiseSummaryRow[] = [];
  for (const row of buckets.values()) {
    if (row.assignedSubjects.length === 0) continue;
    if (deptFilter && deptFilter !== 'ALL' && row.department !== deptFilter) continue;
    if (q) {
      const subjectText = row.assignedSubjects
        .map((s) => `${s.subjectCode} ${s.subjectName}`)
        .join(' ');
      const hay = `${row.facultyName} ${row.facultyCode} ${row.department} ${row.email} ${subjectText}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    row.assignedSubjects.sort(
      (a, b) =>
        b.academicYear.localeCompare(a.academicYear) ||
        a.semester - b.semester ||
        a.subjectCode.localeCompare(b.subjectCode)
    );
    row.publishedCount = row.assignedSubjects.filter((s) => s.allocationStatus === 'published').length;
    row.allocatedCount = row.assignedSubjects.filter((s) => s.allocationStatus === 'allocated').length;
    row.draftCount = row.assignedSubjects.filter((s) => s.allocationStatus === 'draft').length;
    row.inactiveSubjectCount = row.assignedSubjects.filter((s) => !s.subjectActive).length;
    row.totalCount = row.assignedSubjects.length;
    rows.push(row);
  }

  return rows.sort(
    (a, b) => b.totalCount - a.totalCount || a.facultyName.localeCompare(b.facultyName)
  );
}

