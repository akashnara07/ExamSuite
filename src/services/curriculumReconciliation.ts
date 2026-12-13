import { computeIncompleteSubjectFields } from '../rules/pci2026';
import type {
  CurriculumBatch,
  CurriculumSubjectMapping,
  DraftPaper,
  QuestionRecord,
  Subject,
  SubjectAllocation,
  SubmittedPaper,
} from '../types/exam';
import { stripUndefined } from './firebase';

export type CurriculumReconciliationMode =
  | 'skip_existing'
  | 'merge_missing'
  | 'update_preserving_manual';

export interface ReconciledSubjectPlanItem {
  extracted: Subject;
  existingMatch: Subject | null;
  action: 'create' | 'update' | 'skip';
  finalSubject: Subject;
  reason: string;
}

export interface CurriculumReconciliationPlan {
  items: ReconciledSubjectPlanItem[];
  toWrite: Subject[];
  newCount: number;
  matchedCount: number;
  updateCount: number;
  skipCount: number;
  rejectedPracticalCount: number;
  duplicateInExtractCount: number;
}

export interface PracticalCurriculumAuditItem {
  subject: Subject;
  reason: string;
  dependentAllocationIds: string[];
  dependentQuestionCount: number;
  dependentDraftCount: number;
  dependentSubmissionCount: number;
  dependentMappingIds: string[];
  safeToDelete: boolean;
  blockingNote: string | null;
}

export interface PracticalCurriculumAuditReport {
  scannedTotal: number;
  theoryCount: number;
  practicalItems: PracticalCurriculumAuditItem[];
  safeToDeleteCount: number;
  blockedByHistoryCount: number;
  generatedAt: string;
}

export function normalizeCodeKey(raw: string | null | undefined): string {
  return (raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function normalizeContextText(raw: string | null | undefined): string {
  return (raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Deterministic academic identity key matching existing curriculum records by
 * subject code + programme + regulation (never relying on transient batch IDs).
 */
export function buildCurriculumSubjectKey(
  code: string,
  programme: string,
  regulation: string
): string {
  return `${normalizeCodeKey(code)}::${normalizeContextText(programme)}::${normalizeContextText(regulation)}`;
}

/**
 * Conservative Practical / non-Theory detector for Academic Curriculum governance.
 * Never classifies a valid Theory subject as Practical based on ambiguous wording.
 */
export function detectPracticalOrNonTheorySubject(subject: Subject): {
  isPractical: boolean;
  isNonTheory: boolean;
  reason: string | null;
} {
  if (subject.classification === 'Practical') {
    return {
      isPractical: true,
      isNonTheory: true,
      reason: 'Explicit classification is Practical.',
    };
  }
  if (
    subject.classification === 'Internship' ||
    subject.classification === 'Project'
  ) {
    return {
      isPractical: false,
      isNonTheory: true,
      reason: `Explicit classification is ${subject.classification}.`,
    };
  }

  const code = (subject.code || '').trim().toUpperCase();
  const name = (subject.name || '').trim();
  const isExplicitPracticalCode = /^(?:26)?[A-Z]{2,4}\d{3}P(?:[A-Z0-9]*)?$/i.test(code);
  const isExplicitPracticalTitle = /\(\s*practical\s*\)|\bpractical\s*\)$/i.test(name);
  const ltpcPracticalOnly =
    typeof subject.courseInfo?.lectureHours === 'number' &&
    subject.courseInfo.lectureHours === 0 &&
    typeof subject.courseInfo?.practicalHours === 'number' &&
    subject.courseInfo.practicalHours > 0;

  if (isExplicitPracticalCode || isExplicitPracticalTitle || ltpcPracticalOnly) {
    return {
      isPractical: true,
      isNonTheory: true,
      reason: isExplicitPracticalCode
        ? `Course code ${code} designates a Practical course.`
        : isExplicitPracticalTitle
        ? `Course title explicitly designates a Practical course.`
        : `L/T/P/C hours indicate a Practical-only course (L=0, P=${subject.courseInfo?.practicalHours}).`,
    };
  }

  return { isPractical: false, isNonTheory: false, reason: null };
}

/**
 * Checks whether adding/editing a subject would create a duplicate subject code within
 * the same Programme + Regulation.
 */
export function findDuplicateSubjectInContext(
  candidate: Pick<Subject, 'id' | 'code' | 'programme' | 'regulation'>,
  existingSubjects: Subject[]
): Subject | null {
  const key = buildCurriculumSubjectKey(
    candidate.code,
    candidate.programme,
    candidate.regulation
  );
  if (!normalizeCodeKey(candidate.code)) return null;
  return (
    existingSubjects.find(
      (s) =>
        s.id !== candidate.id &&
        buildCurriculumSubjectKey(s.code, s.programme, s.regulation) === key
    ) ?? null
  );
}

function hasPopulatedUnits(units: Subject['units'] | undefined): boolean {
  return Boolean(
    units &&
      units.length >= 5 &&
      units.some((u) => (u.topics && u.topics.length > 0) || Boolean(u.title?.trim()))
  );
}

function hasPopulatedAssessment(dist: Subject['assessmentDistribution'] | undefined): boolean {
  if (!dist) return false;
  return (
    dist.cla1.L1 !== null ||
    dist.cla1.L2 !== null ||
    dist.cla1.L3 !== null ||
    dist.cla2.L1 !== null ||
    dist.cla2.L2 !== null ||
    dist.cla2.L3 !== null
  );
}

/**
 * Reconciles consolidated extracted Theory subjects against existing Firestore subjects
 * without losing existing document IDs, references, or manually maintained fields.
 */
export function buildCurriculumReconciliationPlan(
  extractedSubjects: Subject[],
  existingSubjects: Subject[],
  mode: CurriculumReconciliationMode,
  publishOnSave = true
): CurriculumReconciliationPlan {
  const now = new Date().toISOString();
  const existingByKey = new Map<string, Subject>();
  for (const ex of existingSubjects) {
    const key = buildCurriculumSubjectKey(ex.code, ex.programme, ex.regulation);
    if (!existingByKey.has(key)) {
      existingByKey.set(key, ex);
    }
  }

  const seenExtractKeys = new Set<string>();
  const items: ReconciledSubjectPlanItem[] = [];
  let newCount = 0;
  let matchedCount = 0;
  let updateCount = 0;
  let skipCount = 0;
  let rejectedPracticalCount = 0;
  let duplicateInExtractCount = 0;

  for (const raw of extractedSubjects) {
    const check = detectPracticalOrNonTheorySubject(raw);
    if (check.isPractical || check.isNonTheory) {
      rejectedPracticalCount++;
      continue;
    }

    const key = buildCurriculumSubjectKey(raw.code, raw.programme, raw.regulation);
    if (!normalizeCodeKey(raw.code) || seenExtractKeys.has(key)) {
      duplicateInExtractCount++;
      continue;
    }
    seenExtractKeys.add(key);

    const existing = existingByKey.get(key) ?? null;

    if (!existing) {
      const created: Subject = {
        ...raw,
        classification: 'Theory',
        published: publishOnSave,
        updatedAt: now,
      };
      created.incompleteFields = computeIncompleteSubjectFields(created);
      newCount++;
      items.push({
        extracted: raw,
        existingMatch: null,
        action: 'create',
        finalSubject: created,
        reason: 'New Theory subject — will be created in Academic Curriculum.',
      });
      continue;
    }

    matchedCount++;

    if (mode === 'skip_existing') {
      skipCount++;
      items.push({
        extracted: raw,
        existingMatch: existing,
        action: 'skip',
        finalSubject: existing,
        reason: `Matched existing record (${existing.code}) — preserved untouched.`,
      });
      continue;
    }

    if (mode === 'merge_missing') {
      // Preserve existing document ID, published state, and every manually curated field;
      // only backfill fields that are currently absent/empty on the existing record.
      const merged: Subject = {
        ...existing,
        classification: 'Theory',
        academicYear: existing.academicYear || raw.academicYear,
        category: existing.category || raw.category,
        courseInfo: existing.courseInfo
          ? {
              ...raw.courseInfo,
              ...existing.courseInfo,
              rationale:
                existing.courseInfo.rationale && existing.courseInfo.rationale.length > 0
                  ? existing.courseInfo.rationale
                  : raw.courseInfo?.rationale,
            }
          : raw.courseInfo,
        scope: existing.scope?.trim() ? existing.scope : raw.scope,
        objectives:
          existing.objectives && existing.objectives.length > 0
            ? existing.objectives
            : raw.objectives,
        recommendedBooks:
          existing.recommendedBooks && existing.recommendedBooks.length > 0
            ? existing.recommendedBooks
            : raw.recommendedBooks,
        sourcePdfName: existing.sourcePdfName || raw.sourcePdfName,
        units: hasPopulatedUnits(existing.units) ? existing.units : raw.units,
        clos: existing.clos && existing.clos.length > 0 ? existing.clos : raw.clos,
        assessmentDistribution: hasPopulatedAssessment(existing.assessmentDistribution)
          ? {
              ...existing.assessmentDistribution,
              finalExam:
                existing.assessmentDistribution.finalExam ?? raw.assessmentDistribution.finalExam,
              note: existing.assessmentDistribution.note || raw.assessmentDistribution.note,
            }
          : raw.assessmentDistribution,
        published: existing.published || publishOnSave,
        curriculumBatchId: existing.curriculumBatchId || raw.curriculumBatchId,
        createdAt: existing.createdAt || raw.createdAt || now,
        updatedAt: now,
      };
      merged.incompleteFields = computeIncompleteSubjectFields(merged);
      updateCount++;
      items.push({
        extracted: raw,
        existingMatch: existing,
        action: 'update',
        finalSubject: merged,
        reason: `Matched existing ID (${existing.id}) — backfilling missing LOCF fields while preserving curated values.`,
      });
      continue;
    }

    // mode === 'update_preserving_manual'
    const updated: Subject = {
      ...raw,
      id: existing.id, // ALWAYS preserve existing Firestore document ID & downstream references
      classification: 'Theory',
      courseInfo: {
        ...existing.courseInfo,
        ...raw.courseInfo,
        rationale:
          raw.courseInfo?.rationale && raw.courseInfo.rationale.length > 0
            ? raw.courseInfo.rationale
            : existing.courseInfo?.rationale,
      },
      scope: raw.scope?.trim() ? raw.scope : existing.scope,
      objectives:
        raw.objectives && raw.objectives.length > 0 ? raw.objectives : existing.objectives,
      recommendedBooks:
        raw.recommendedBooks && raw.recommendedBooks.length > 0
          ? raw.recommendedBooks
          : existing.recommendedBooks,
      units: hasPopulatedUnits(raw.units) ? raw.units : existing.units,
      clos: raw.clos && raw.clos.length > 0 ? raw.clos : existing.clos,
      assessmentDistribution: hasPopulatedAssessment(raw.assessmentDistribution)
        ? raw.assessmentDistribution
        : existing.assessmentDistribution,
      published: existing.published || publishOnSave,
      createdAt: existing.createdAt || raw.createdAt || now,
      updatedAt: now,
    };
    updated.incompleteFields = computeIncompleteSubjectFields(updated);
    updateCount++;
    items.push({
      extracted: raw,
      existingMatch: existing,
      action: 'update',
      finalSubject: updated,
      reason: `Matched existing ID (${existing.id}) — updating from LOCF while retaining manual fields when LOCF is blank.`,
    });
  }

  return {
    items,
    toWrite: items.filter((i) => i.action !== 'skip').map((i) => i.finalSubject),
    newCount,
    matchedCount,
    updateCount,
    skipCount,
    rejectedPracticalCount,
    duplicateInExtractCount,
  };
}

/**
 * Strictly sanitizes a `Subject` payload so it is guaranteed to comply with `firestore.rules`
 * (`isValidSubject`) while preserving every valid LOCF field.
 */
export function sanitizeSubjectForFirestore(subject: Subject): Subject {
  const now = new Date().toISOString();
  const safeId =
    subject.id && /^[A-Za-z0-9_.-]{1,128}$/.test(subject.id.trim())
      ? subject.id.trim()
      : `sub_${normalizeCodeKey(subject.code || 'item').slice(0, 32)}_${Date.now()}`;

  const safeSemester =
    typeof subject.semester === 'number' && subject.semester >= 1 && subject.semester <= 8
      ? (Math.round(subject.semester) as Subject['semester'])
      : 1;
  const safeYear =
    typeof subject.year === 'number' && subject.year >= 1 && subject.year <= 4
      ? (Math.round(subject.year) as Subject['year'])
      : (Math.ceil(safeSemester / 2) as Subject['year']);
  const safeCredits =
    typeof subject.credits === 'number' && Number.isFinite(subject.credits)
      ? Math.max(0, Math.min(12, subject.credits))
      : 3;

  const cleanUnits = Array.isArray(subject.units) ? subject.units.slice(0, 10) : [];
  const cleanClos = Array.isArray(subject.clos) ? subject.clos.slice(0, 20) : [];
  const cleanObjectives = Array.isArray(subject.objectives)
    ? subject.objectives
        .map((o) => String(o).trim())
        .filter(Boolean)
        .slice(0, 30)
    : undefined;
  const cleanBooks = Array.isArray(subject.recommendedBooks)
    ? subject.recommendedBooks
        .map((b) => String(b).trim())
        .filter(Boolean)
        .slice(0, 50)
    : undefined;
  const cleanScope =
    typeof subject.scope === 'string' && subject.scope.trim().length > 0
      ? subject.scope.trim().slice(0, 12000)
      : undefined;
  const cleanSourcePdf =
    typeof subject.sourcePdfName === 'string' && subject.sourcePdfName.trim().length > 0
      ? subject.sourcePdfName.trim().slice(0, 260)
      : undefined;

  const sanitized: Subject = {
    id: safeId,
    programme: (subject.programme || 'B.Pharm').trim().slice(0, 120),
    regulation: (subject.regulation || 'PCI 2026').trim().slice(0, 120),
    academicYear: (subject.academicYear || '2026-2027').trim().slice(0, 40),
    year: safeYear,
    semester: safeSemester,
    code: (subject.code || '').trim().slice(0, 40),
    name: (subject.name || '').trim().slice(0, 260),
    credits: safeCredits,
    category: (subject.category || 'Discipline Core Courses').trim().slice(0, 120),
    classification: subject.classification || 'Theory',
    courseInfo: subject.courseInfo ? stripUndefined(subject.courseInfo) : undefined,
    scope: cleanScope,
    objectives: cleanObjectives && cleanObjectives.length > 0 ? cleanObjectives : undefined,
    recommendedBooks: cleanBooks && cleanBooks.length > 0 ? cleanBooks : undefined,
    sourcePdfName: cleanSourcePdf,
    units: cleanUnits,
    clos: cleanClos,
    assessmentDistribution: subject.assessmentDistribution || {
      cla1: { L1: null, L2: null, L3: null },
      cla2: { L1: null, L2: null, L3: null },
    },
    published: Boolean(subject.published),
    curriculumBatchId: subject.curriculumBatchId
      ? subject.curriculumBatchId.trim().slice(0, 128)
      : undefined,
    incompleteFields: computeIncompleteSubjectFields(subject),
    createdAt: (subject.createdAt || now).slice(0, 64),
    updatedAt: (subject.updatedAt || now).slice(0, 64),
  };

  return stripUndefined(sanitized);
}

/**
 * Strictly sanitizes a `CurriculumBatch` document against `firestore.rules`
 * (`isValidCurriculumBatch`, including `rawTextExcerpt <= 40000`).
 */
export function sanitizeCurriculumBatchForFirestore(batch: CurriculumBatch): CurriculumBatch {
  const now = new Date().toISOString();
  const sanitized: CurriculumBatch = {
    id: batch.id.trim().slice(0, 128),
    fileName: (batch.fileName || 'LOCF_Import.pdf').trim().slice(0, 260),
    fileSize: typeof batch.fileSize === 'number' && Number.isFinite(batch.fileSize) ? batch.fileSize : 0,
    programme: (batch.programme || 'B.Pharm').trim().slice(0, 120),
    regulation: (batch.regulation || 'PCI 2026').trim().slice(0, 120),
    academicYear: (batch.academicYear || '2026-2027').trim().slice(0, 40),
    uploadedBy: (batch.uploadedBy || 'Admin').trim().slice(0, 160),
    uploadedAt: (batch.uploadedAt || now).slice(0, 64),
    publishedAt: batch.publishedAt ? batch.publishedAt.slice(0, 64) : null,
    status: batch.status === 'published' ? 'published' : 'draft',
    totalPages: typeof batch.totalPages === 'number' ? batch.totalPages : 0,
    totalExtracted: typeof batch.totalExtracted === 'number' ? batch.totalExtracted : 0,
    theoryCount: typeof batch.theoryCount === 'number' ? batch.theoryCount : 0,
    nonTheoryCount: typeof batch.nonTheoryCount === 'number' ? batch.nonTheoryCount : 0,
    rawTextExcerpt: (batch.rawTextExcerpt || '').slice(0, 35000),
    extractionNotes: Array.isArray(batch.extractionNotes) ? batch.extractionNotes.slice(0, 30) : [],
  };
  return stripUndefined(sanitized);
}

/**
 * Inspects existing Academic Curriculum records for any Practical / non-Theory records and
 * audits their downstream dependencies across allocations, questions, drafts, submissions, and mappings.
 * Never destroys historical exam/submission records or shared faculty data.
 */
export function auditPracticalCurriculumSubjects(params: {
  subjects: Subject[];
  allocations: SubjectAllocation[];
  questions: QuestionRecord[];
  drafts: DraftPaper[];
  submissions: SubmittedPaper[];
  subjectMappings: CurriculumSubjectMapping[];
}): PracticalCurriculumAuditReport {
  const { subjects, allocations, questions, drafts, submissions, subjectMappings } = params;
  const practicalItems: PracticalCurriculumAuditItem[] = [];
  let theoryCount = 0;

  for (const sub of subjects) {
    const check = detectPracticalOrNonTheorySubject(sub);
    if (!check.isPractical && !check.isNonTheory) {
      theoryCount++;
      continue;
    }

    const codeKey = normalizeCodeKey(sub.code);
    const depAllocIds = allocations
      .filter((a) => a.subjectId === sub.id || (codeKey && normalizeCodeKey(a.subjectCode) === codeKey))
      .map((a) => a.id);
    const depQuestions = questions.filter((q) => q.subjectId === sub.id).length;
    const depDrafts = drafts.filter((d) => d.subjectId === sub.id).length;
    const depSubmissions = submissions.filter((s) => s.subjectId === sub.id).length;
    const depMappingIds = subjectMappings
      .filter((m) => m.subjectId === sub.id)
      .map((m) => m.id);

    const hasHistoricalExamData = depQuestions > 0 || depDrafts > 0 || depSubmissions > 0;
    const blockingParts: string[] = [];
    if (depQuestions > 0) blockingParts.push(`${depQuestions} question(s)`);
    if (depDrafts > 0) blockingParts.push(`${depDrafts} draft paper(s)`);
    if (depSubmissions > 0) blockingParts.push(`${depSubmissions} historical submission(s)`);

    practicalItems.push({
      subject: sub,
      reason: check.reason || `Non-theory subject (${sub.classification}).`,
      dependentAllocationIds: depAllocIds,
      dependentQuestionCount: depQuestions,
      dependentDraftCount: depDrafts,
      dependentSubmissionCount: depSubmissions,
      dependentMappingIds: depMappingIds,
      safeToDelete: !hasHistoricalExamData,
      blockingNote: hasHistoricalExamData
        ? `Preserved — linked to ${blockingParts.join(', ')}. Requires separate migration before removal.`
        : null,
    });
  }

  return {
    scannedTotal: subjects.length,
    theoryCount,
    practicalItems,
    safeToDeleteCount: practicalItems.filter((i) => i.safeToDelete).length,
    blockedByHistoryCount: practicalItems.filter((i) => !i.safeToDelete).length,
    generatedAt: new Date().toISOString(),
  };
}
