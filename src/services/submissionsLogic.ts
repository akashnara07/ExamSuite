import {
  getApplicableSessionalsForProgramme,
  getSessionalLabel,
} from '../rules/pci2026';
import {
  academicYearMatches,
  resolveAcademicYearValueList,
} from './academicYearRegistry';
import type {
  AcademicYearRecord,
  CurriculumBatch,
  SessionalType,
  Subject,
  SubjectAllocation,
  SubmittedPaper,
} from '../types/exam';

export type AdminSubmissionRowStatus =
  | 'pending'
  | 'submitted'
  | 'under_review'
  | 'requires_correction'
  | 'resubmitted'
  | 'approved';

export type AdminSubmissionStatusFilter =
  | 'ALL'
  | 'pending'
  | 'pending_review' // alias used by Dashboard drill-down (matches submitted + resubmitted + under_review)
  | 'submitted'
  | 'under_review'
  | 'approved'
  | 'requires_correction'
  | 'resubmitted'
  | 'unallocated';

export type AdminSubmissionSortField = 'subjectName' | 'submissionDate' | 'status';
export type SortDirection = 'asc' | 'desc';

export interface AdminSubmissionDataset {
  academicYears?: AcademicYearRecord[];
  batches: CurriculumBatch[];
  subjects: Subject[];
  allocations: SubjectAllocation[];
  submissions: SubmittedPaper[];
}

export interface AdminSubmissionFilters {
  academicYear: string; // 'ALL' or exact value
  programme: string; // 'ALL' or exact value
  regulation: string; // 'ALL' or exact value
  batch: string; // 'ALL' or exact value
  year: string; // 'ALL' or '1'..'4'
  semester: string; // 'ALL' or '1'..'8'
  sessional: SessionalType;
  status: AdminSubmissionStatusFilter;
}

export interface DependentFilterOptions {
  academicYears: string[];
  programmes: string[];
  regulations: string[];
  batches: string[];
  years: number[];
  semesters: number[];
  sessionals: SessionalType[];
  effective: AdminSubmissionFilters;
  hasAnyAcademicData: boolean;
}

export interface SubjectSubmissionRow {
  rowKey: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  programme: string;
  regulation: string;
  academicYear: string;
  batch: string;
  year: number;
  semester: number;
  credits: number;
  sessional: SessionalType;
  subject: Subject;
  allocation: SubjectAllocation | null;
  assignedFacultyLabel: string | null;
  assignedFacultyEmail: string | null;
  assignedFacultyUsername: string | null;
  /** Preserves original author if faculty allocation changed later */
  currentAllocationDiffers: boolean;
  isUnallocated: boolean;
  status: AdminSubmissionRowStatus;
  latestSubmission: SubmittedPaper | null;
  versions: SubmittedPaper[]; // sorted newest version first
  submissionDate: string | null;
  lastUpdatedAt: string | null;
  isHistoricalSnapshotOnly: boolean;
}

export interface SessionalProgressSummary {
  sessional: SessionalType;
  totalSubjects: number;
  submittedSubjects: number;
  pendingSubjects: number;
  approvedSubjects: number;
  percent: number;
}

export interface SubmissionSummaryCounts {
  totalSubjects: number;
  pending: number;
  pendingAssigned: number;
  unallocated: number;
  submitted: number; // submitted + resubmitted (awaiting committee review)
  resubmitted: number;
  underReview: number;
  approved: number;
  requiresCorrection: number;
}

export interface VersionSlotDiffItem {
  slotId: string;
  subpartLabel: string;
  section: string;
  changed: boolean;
  changes: string[];
  previousText: string;
  currentText: string;
  previousMeta: string;
  currentMeta: string;
}

const STATUS_SORT_ORDER: Record<AdminSubmissionRowStatus, number> = {
  requires_correction: 1,
  resubmitted: 2,
  submitted: 3,
  under_review: 4,
  pending: 5,
  approved: 6,
};

export function formatAcademicYearShort(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/^ay\b/i.test(trimmed)) return trimmed;
  const match = trimmed.match(/^(\d{4})\s*[-–]\s*(\d{4})$/);
  if (match) {
    return `AY ${match[1]}–${match[2].slice(-2)}`;
  }
  return `AY ${trimmed}`;
}

export function normalizeBatchValue(batch?: string | null): string {
  const trimmed = (batch || '').trim();
  return trimmed || '';
}

export function deriveSubmissionStatus(sub: SubmittedPaper | null): AdminSubmissionRowStatus {
  if (!sub) return 'pending';
  const raw = sub.status ?? 'submitted';
  if (raw === 'approved') return 'approved';
  if (raw === 'under_review') return 'under_review';
  if (raw === 'reopened') return 'requires_correction';
  if (raw === 'resubmitted' || (sub.version > 1 && raw === 'submitted')) return 'resubmitted';
  return 'submitted';
}

export function getSubmissionStatusLabel(status: AdminSubmissionRowStatus): string {
  switch (status) {
    case 'pending':
      return 'Pending';
    case 'submitted':
      return 'Submitted';
    case 'under_review':
      return 'Under Review';
    case 'requires_correction':
      return 'Requires Correction';
    case 'resubmitted':
      return 'Resubmitted';
    case 'approved':
      return 'Approved';
  }
}

export function matchesStatusFilter(
  row: SubjectSubmissionRow,
  filter: AdminSubmissionStatusFilter
): boolean {
  if (filter === 'ALL') return true;
  if (filter === 'pending') return row.status === 'pending';
  if (filter === 'unallocated') return row.isUnallocated;
  if (filter === 'submitted') {
    return row.status === 'submitted' || row.status === 'resubmitted';
  }
  if (filter === 'pending_review') {
    return (
      row.status === 'submitted' ||
      row.status === 'resubmitted' ||
      row.status === 'under_review'
    );
  }
  if (filter === 'under_review') return row.status === 'under_review';
  if (filter === 'approved') return row.status === 'approved';
  if (filter === 'requires_correction') return row.status === 'requires_correction';
  if (filter === 'resubmitted') return row.status === 'resubmitted';
  return true;
}

/**
 * Computes dependent filter dropdown options strictly from real database records.
 * Supports B.Pharm, M.Pharm, Pharm.D, and any configured programme/regulation/academic year.
 */
export function resolveDependentFilterOptions(
  data: AdminSubmissionDataset,
  requested: AdminSubmissionFilters
): DependentFilterOptions {
  const subjectById = new Map<string, Subject>();
  for (const s of data.subjects) subjectById.set(s.id, s);

  const publishedTheory = data.subjects.filter(
    (s) => s.published && s.classification === 'Theory'
  );

  // 1. Academic Years (central Academic Year Registry merged compatibly with existing historical records)
  const academicYears = resolveAcademicYearValueList({
    registry: data.academicYears,
    extraValues: [
      ...data.batches.map((b) => b.academicYear),
      ...publishedTheory.map((s) => s.academicYear),
      ...data.allocations.map((a) => a.academicYear),
      ...data.submissions.map((sub) => sub.academicYear),
    ],
    includeInactive: true,
    preserveValue: requested.academicYear !== 'ALL' ? requested.academicYear : null,
  });
  const effectiveAY =
    requested.academicYear !== 'ALL' && academicYears.includes(requested.academicYear)
      ? requested.academicYear
      : 'ALL';

  // 2. Programmes (filtered by Academic Year if records exist for that year, otherwise independent fallback)
  const progSet = new Set<string>();
  for (const b of data.batches) {
    if (effectiveAY !== 'ALL' && !academicYearMatches(b.academicYear, effectiveAY)) continue;
    if (b.programme?.trim()) progSet.add(b.programme.trim());
  }
  for (const s of publishedTheory) {
    if (effectiveAY !== 'ALL' && !academicYearMatches(s.academicYear, effectiveAY)) continue;
    if (s.programme?.trim()) progSet.add(s.programme.trim());
  }
  for (const sub of data.submissions) {
    if (effectiveAY !== 'ALL' && !academicYearMatches(sub.academicYear, effectiveAY)) continue;
    if (sub.programme?.trim()) progSet.add(sub.programme.trim());
  }
  if (progSet.size === 0 && effectiveAY !== 'ALL') {
    for (const b of data.batches) if (b.programme?.trim()) progSet.add(b.programme.trim());
    for (const s of publishedTheory) if (s.programme?.trim()) progSet.add(s.programme.trim());
  }
  const programmes = Array.from(progSet).sort((a, b) => a.localeCompare(b));
  const effectiveProgramme =
    requested.programme !== 'ALL' && programmes.includes(requested.programme)
      ? requested.programme
      : 'ALL';

  // 3. Regulations (independent dimension from Academic Year; falls back cleanly for newly created years)
  const regSet = new Set<string>();
  for (const b of data.batches) {
    if (effectiveAY !== 'ALL' && !academicYearMatches(b.academicYear, effectiveAY)) continue;
    if (effectiveProgramme !== 'ALL' && b.programme !== effectiveProgramme) continue;
    if (b.regulation?.trim()) regSet.add(b.regulation.trim());
  }
  for (const s of publishedTheory) {
    if (effectiveAY !== 'ALL' && !academicYearMatches(s.academicYear, effectiveAY)) continue;
    if (effectiveProgramme !== 'ALL' && s.programme !== effectiveProgramme) continue;
    if (s.regulation?.trim()) regSet.add(s.regulation.trim());
  }
  for (const sub of data.submissions) {
    if (effectiveAY !== 'ALL' && !academicYearMatches(sub.academicYear, effectiveAY)) continue;
    if (effectiveProgramme !== 'ALL' && sub.programme !== effectiveProgramme) continue;
    if (sub.regulation?.trim()) regSet.add(sub.regulation.trim());
  }
  if (regSet.size === 0 && effectiveAY !== 'ALL') {
    for (const b of data.batches) {
      if (effectiveProgramme !== 'ALL' && b.programme !== effectiveProgramme) continue;
      if (b.regulation?.trim()) regSet.add(b.regulation.trim());
    }
    for (const s of publishedTheory) {
      if (effectiveProgramme !== 'ALL' && s.programme !== effectiveProgramme) continue;
      if (s.regulation?.trim()) regSet.add(s.regulation.trim());
    }
  }
  const regulations = Array.from(regSet).sort((a, b) => a.localeCompare(b));
  const effectiveRegulation =
    requested.regulation !== 'ALL' && regulations.includes(requested.regulation)
      ? requested.regulation
      : 'ALL';

  // 4. Batches (dependent on Academic Year, Programme, Regulation)
  const batchSet = new Set<string>();
  for (const alloc of data.allocations) {
    const linked = subjectById.get(alloc.subjectId);
    const allocAy = alloc.academicYear || linked?.academicYear || '';
    if (effectiveAY !== 'ALL' && !academicYearMatches(allocAy, effectiveAY)) continue;
    if (effectiveProgramme !== 'ALL' && linked?.programme !== effectiveProgramme) continue;
    if (effectiveRegulation !== 'ALL' && linked?.regulation !== effectiveRegulation) continue;
    const bVal = normalizeBatchValue(alloc.batch);
    if (bVal) batchSet.add(bVal);
  }
  for (const sub of data.submissions) {
    if (effectiveAY !== 'ALL' && !academicYearMatches(sub.academicYear, effectiveAY)) continue;
    if (effectiveProgramme !== 'ALL' && sub.programme !== effectiveProgramme) continue;
    if (effectiveRegulation !== 'ALL' && sub.regulation !== effectiveRegulation) continue;
    const bVal = normalizeBatchValue(sub.batch);
    if (bVal) batchSet.add(bVal);
  }
  const batches = Array.from(batchSet).sort((a, b) => a.localeCompare(b));
  const effectiveBatch =
    requested.batch !== 'ALL' && batches.includes(requested.batch) ? requested.batch : 'ALL';

  // 5. Years of Study (dependent on AY, Programme, Regulation)
  const yearSet = new Set<number>();
  for (const s of publishedTheory) {
    if (effectiveAY !== 'ALL' && !academicYearMatches(s.academicYear, effectiveAY)) continue;
    if (effectiveProgramme !== 'ALL' && s.programme !== effectiveProgramme) continue;
    if (effectiveRegulation !== 'ALL' && s.regulation !== effectiveRegulation) continue;
    if (s.year) yearSet.add(s.year);
  }
  for (const sub of data.submissions) {
    if (effectiveAY !== 'ALL' && !academicYearMatches(sub.academicYear, effectiveAY)) continue;
    if (effectiveProgramme !== 'ALL' && sub.programme !== effectiveProgramme) continue;
    if (effectiveRegulation !== 'ALL' && sub.regulation !== effectiveRegulation) continue;
    if (sub.year) yearSet.add(sub.year);
  }
  const years = Array.from(yearSet).sort((a, b) => a - b);
  const effectiveYear =
    requested.year !== 'ALL' && years.includes(Number(requested.year))
      ? requested.year
      : 'ALL';

  // 6. Semesters (dependent on Year of Study, AY, Programme, Regulation)
  const semSet = new Set<number>();
  for (const s of publishedTheory) {
    if (effectiveAY !== 'ALL' && !academicYearMatches(s.academicYear, effectiveAY)) continue;
    if (effectiveProgramme !== 'ALL' && s.programme !== effectiveProgramme) continue;
    if (effectiveRegulation !== 'ALL' && s.regulation !== effectiveRegulation) continue;
    if (effectiveYear !== 'ALL' && String(s.year) !== effectiveYear) continue;
    if (s.semester) semSet.add(s.semester);
  }
  for (const sub of data.submissions) {
    if (effectiveAY !== 'ALL' && !academicYearMatches(sub.academicYear, effectiveAY)) continue;
    if (effectiveProgramme !== 'ALL' && sub.programme !== effectiveProgramme) continue;
    if (effectiveRegulation !== 'ALL' && sub.regulation !== effectiveRegulation) continue;
    if (effectiveYear !== 'ALL' && String(sub.year) !== effectiveYear) continue;
    if (sub.semester) semSet.add(sub.semester);
  }
  const semesters = Array.from(semSet).sort((a, b) => a - b);
  const effectiveSemester =
    requested.semester !== 'ALL' && semesters.includes(Number(requested.semester))
      ? requested.semester
      : 'ALL';

  // 7. Applicable Sessionals (dynamically determined from Programme & Regulation configuration)
  const observedSessionals = Array.from(
    new Set(
      data.submissions
        .filter((sub) => {
          if (effectiveAY !== 'ALL' && !academicYearMatches(sub.academicYear, effectiveAY)) return false;
          if (effectiveProgramme !== 'ALL' && sub.programme !== effectiveProgramme) return false;
          if (effectiveRegulation !== 'ALL' && sub.regulation !== effectiveRegulation) return false;
          return true;
        })
        .map((sub) => sub.sessional)
    )
  );

  const sessionals = getApplicableSessionalsForProgramme(
    effectiveProgramme,
    effectiveRegulation,
    programmes,
    observedSessionals
  );
  const effectiveSessional: SessionalType = sessionals.includes(requested.sessional)
    ? requested.sessional
    : sessionals[0] || 'CLA-1';

  const hasAnyAcademicData =
    publishedTheory.length > 0 || data.batches.length > 0 || data.submissions.length > 0;

  return {
    academicYears,
    programmes,
    regulations,
    batches,
    years,
    semesters,
    sessionals,
    effective: {
      academicYear: effectiveAY,
      programme: effectiveProgramme,
      regulation: effectiveRegulation,
      batch: effectiveBatch,
      year: effectiveYear,
      semester: effectiveSemester,
      sessional: effectiveSessional,
      status: requested.status,
    },
    hasAnyAcademicData,
  };
}

function pickLatestTimestamp(timestamps: (string | null | undefined)[]): string | null {
  let bestIso: string | null = null;
  let bestMs = 0;
  for (const ts of timestamps) {
    if (!ts) continue;
    const ms = Date.parse(ts);
    if (!Number.isNaN(ms) && ms > bestMs) {
      bestMs = ms;
      bestIso = ts;
    }
  }
  return bestIso;
}

/**
 * Builds the subject-wise submission tracking matrix for a specific sessional examination cycle.
 * - Combines all published Theory subjects + historical submissions from prior academic years.
 * - Keeps CLA-1, CLA-2, CLA-3 strictly separate.
 * - Groups all versions (v1, v2, ...) of the same examination context into one row.
 * - Distinguishes faculty-assigned Pending subjects from Faculty Not Allocated records.
 * - Preserves historical submission ownership even if faculty allocation changes in a later year.
 */
export function buildSubjectSubmissionRows(
  data: AdminSubmissionDataset,
  effectiveFilters: AdminSubmissionFilters,
  sessionalOverride?: SessionalType
): SubjectSubmissionRow[] {
  const activeSessional = sessionalOverride ?? effectiveFilters.sessional;

  const matchesContext = (rec: {
    academicYear?: string;
    programme?: string;
    regulation?: string;
    year?: number;
    semester?: number;
  }): boolean => {
    if (
      effectiveFilters.academicYear !== 'ALL' &&
      !academicYearMatches(rec.academicYear, effectiveFilters.academicYear)
    ) {
      return false;
    }
    if (effectiveFilters.programme !== 'ALL' && rec.programme !== effectiveFilters.programme) {
      return false;
    }
    if (effectiveFilters.regulation !== 'ALL' && rec.regulation !== effectiveFilters.regulation) {
      return false;
    }
    if (effectiveFilters.year !== 'ALL' && String(rec.year) !== effectiveFilters.year) {
      return false;
    }
    if (effectiveFilters.semester !== 'ALL' && String(rec.semester) !== effectiveFilters.semester) {
      return false;
    }
    return true;
  };

  // Submissions for this exact sessional and context
  const sessionalSubmissions = data.submissions.filter(
    (sub) => sub.sessional === activeSessional && matchesContext(sub)
  );

  // Published Theory subjects matching the academic context
  const publishedTheory = data.subjects.filter(
    (s) => s.published && s.classification === 'Theory' && matchesContext(s)
  );

  // Build subject + academicYear base catalog (combining active subjects and historical submissions)
  interface SubjectYearEntry {
    subject: Subject;
    academicYear: string;
    isHistoricalSnapshotOnly: boolean;
  }

  const catalogMap = new Map<string, SubjectYearEntry>();

  for (const sub of publishedTheory) {
    const ay = sub.academicYear || '';
    const key = `${sub.id}::${ay}`;
    catalogMap.set(key, {
      subject: sub,
      academicYear: ay,
      isHistoricalSnapshotOnly: false,
    });
  }

  // Ensure historical submissions from previous academic years (or retired subjects) always appear
  for (const submission of sessionalSubmissions) {
    const ay = submission.academicYear || submission.subjectSnapshot.academicYear || '';
    const key = `${submission.subjectId}::${ay}`;
    if (!catalogMap.has(key)) {
      const liveSubject = data.subjects.find((s) => s.id === submission.subjectId);
      const snapshotSubject: Subject = liveSubject
        ? { ...liveSubject, academicYear: ay }
        : { ...submission.subjectSnapshot, academicYear: ay };
      catalogMap.set(key, {
        subject: snapshotSubject,
        academicYear: ay,
        isHistoricalSnapshotOnly: !liveSubject || liveSubject.academicYear !== ay,
      });
    }
  }

  const rows: SubjectSubmissionRow[] = [];

  for (const entry of catalogMap.values()) {
    const { subject, academicYear, isHistoricalSnapshotOnly } = entry;

    // Published active allocations for this subject & academic year
    const matchingAllocs = data.allocations.filter((a) => {
      if (!a.approved || (a.allocationStatus && a.allocationStatus !== 'published')) return false;
      if (a.subjectId !== subject.id) return false;
      if (academicYear && a.academicYear && !academicYearMatches(a.academicYear, academicYear)) {
        return false;
      }
      return true;
    });

    // Submissions for this subject, academicYear, and sessional
    const subjectSubs = sessionalSubmissions.filter(
      (s) =>
        s.subjectId === subject.id &&
        (academicYear ? academicYearMatches(s.academicYear || '', academicYear) : !s.academicYear)
    );

    // Determine distinct batches for this subject-year context
    const batchKeySet = new Set<string>();
    for (const a of matchingAllocs) {
      const b = normalizeBatchValue(a.batch);
      if (b) batchKeySet.add(b);
    }
    for (const s of subjectSubs) {
      const b = normalizeBatchValue(s.batch);
      if (b) batchKeySet.add(b);
    }

    let batchesToRender: string[];
    if (effectiveFilters.batch !== 'ALL') {
      const hasForBatch =
        matchingAllocs.some((a) => normalizeBatchValue(a.batch) === effectiveFilters.batch) ||
        subjectSubs.some((s) => normalizeBatchValue(s.batch) === effectiveFilters.batch);
      const hasAnyBatchAllocation = matchingAllocs.length > 0 || subjectSubs.length > 0;
      if (hasForBatch) {
        batchesToRender = [effectiveFilters.batch];
      } else if (!hasAnyBatchAllocation) {
        // Keep unallocated subjects visible so admin can spot missing faculty allocations
        batchesToRender = [''];
      } else {
        continue;
      }
    } else if (batchKeySet.size > 0) {
      batchesToRender = Array.from(batchKeySet).sort((a, b) => a.localeCompare(b));
    } else {
      batchesToRender = [''];
    }

    for (const batchVal of batchesToRender) {
      const batchAllocs = matchingAllocs.filter((a) =>
        batchVal ? normalizeBatchValue(a.batch) === batchVal : true
      );
      const primaryAllocation = batchAllocs[0] ?? null;

      const batchSubs = subjectSubs.filter((s) => {
        if (!batchVal) return true;
        const subBatch = normalizeBatchValue(s.batch);
        return subBatch === batchVal || (!subBatch && batchesToRender.length === 1);
      });

      // Group versions sorted newest first (highest version, then latest submittedAt)
      const versions = [...batchSubs].sort(
        (a, b) => b.version - a.version || b.submittedAt.localeCompare(a.submittedAt)
      );
      const latestSubmission = versions[0] ?? null;
      const status = deriveSubmissionStatus(latestSubmission);

      // Preserve historical submission author independently of later faculty reassignments
      let assignedFacultyLabel: string | null = null;
      let assignedFacultyEmail: string | null = primaryAllocation?.facultyEmail || null;
      let assignedFacultyUsername: string | null = primaryAllocation?.facultyUsername || null;
      let currentAllocationDiffers = false;

      if (latestSubmission) {
        assignedFacultyLabel =
          latestSubmission.facultyDisplayName && latestSubmission.facultyUsername
            ? `${latestSubmission.facultyDisplayName} – ${latestSubmission.facultyUsername}`
            : latestSubmission.facultyDisplayName || latestSubmission.facultyUsername || null;
        assignedFacultyUsername = latestSubmission.facultyUsername || assignedFacultyUsername;
        if (primaryAllocation) {
          const allocId = (
            primaryAllocation.facultyUid ||
            primaryAllocation.facultyCode ||
            primaryAllocation.facultyUsername ||
            primaryAllocation.facultyEmail
          )
            .trim()
            .toLowerCase();
          const subOwnerId = (
            latestSubmission.ownerUid ||
            latestSubmission.facultyUsername
          )
            .trim()
            .toLowerCase();
          if (allocId && subOwnerId && allocId !== subOwnerId) {
            currentAllocationDiffers = true;
          }
        }
      } else if (primaryAllocation) {
        const facultyId = primaryAllocation.facultyCode || primaryAllocation.facultyUsername;
        assignedFacultyLabel =
          primaryAllocation.facultyDisplayName && facultyId
            ? `${primaryAllocation.facultyDisplayName} – ${facultyId}`
            : primaryAllocation.facultyDisplayName || facultyId || primaryAllocation.facultyEmail || null;
      }

      const isUnallocated = status === 'pending' && !primaryAllocation;

      const lastUpdatedAt = pickLatestTimestamp([
        latestSubmission?.approvedAt,
        latestSubmission?.reopenedAt,
        latestSubmission?.reviewedAt,
        latestSubmission?.updatedAt,
        latestSubmission?.submittedAt,
        primaryAllocation?.updatedAt,
        subject.updatedAt,
      ]);

      rows.push({
        rowKey: `${subject.id}::${academicYear || 'na'}::${batchVal || 'default'}::${activeSessional}`,
        subjectId: subject.id,
        subjectCode: subject.code,
        subjectName: subject.name,
        programme: subject.programme,
        regulation: subject.regulation,
        academicYear,
        batch: batchVal,
        year: subject.year,
        semester: subject.semester,
        credits: subject.credits,
        sessional: activeSessional,
        subject,
        allocation: primaryAllocation,
        assignedFacultyLabel,
        assignedFacultyEmail,
        assignedFacultyUsername,
        currentAllocationDiffers,
        isUnallocated,
        status,
        latestSubmission,
        versions,
        submissionDate: latestSubmission?.submittedAt ?? null,
        lastUpdatedAt,
        isHistoricalSnapshotOnly,
      });
    }
  }

  return rows.sort(
    (a, b) =>
      a.semester - b.semester ||
      a.subjectCode.localeCompare(b.subjectCode) ||
      a.batch.localeCompare(b.batch)
  );
}

export function computeSessionalProgressList(
  data: AdminSubmissionDataset,
  options: DependentFilterOptions
): SessionalProgressSummary[] {
  return options.sessionals.map((sessional) => {
    const rows = buildSubjectSubmissionRows(data, options.effective, sessional);
    const totalSubjects = rows.length;
    const pendingSubjects = rows.filter((r) => r.status === 'pending').length;
    const submittedSubjects = totalSubjects - pendingSubjects;
    const approvedSubjects = rows.filter((r) => r.status === 'approved').length;
    const percent =
      totalSubjects > 0 ? Math.round((submittedSubjects / totalSubjects) * 100) : 0;
    return {
      sessional,
      totalSubjects,
      submittedSubjects,
      pendingSubjects,
      approvedSubjects,
      percent,
    };
  });
}

export function computeSubmissionSummaryCounts(
  rows: SubjectSubmissionRow[]
): SubmissionSummaryCounts {
  let pending = 0;
  let pendingAssigned = 0;
  let unallocated = 0;
  let submitted = 0;
  let resubmitted = 0;
  let underReview = 0;
  let approved = 0;
  let requiresCorrection = 0;

  for (const row of rows) {
    if (row.status === 'pending') {
      pending++;
      if (row.isUnallocated) unallocated++;
      else pendingAssigned++;
    } else if (row.status === 'submitted') {
      submitted++;
    } else if (row.status === 'resubmitted') {
      submitted++;
      resubmitted++;
    } else if (row.status === 'under_review') {
      underReview++;
    } else if (row.status === 'approved') {
      approved++;
    } else if (row.status === 'requires_correction') {
      requiresCorrection++;
    }
  }

  return {
    totalSubjects: rows.length,
    pending,
    pendingAssigned,
    unallocated,
    submitted,
    resubmitted,
    underReview,
    approved,
    requiresCorrection,
  };
}

export function sortSubmissionRows(
  rows: SubjectSubmissionRow[],
  sortField: AdminSubmissionSortField,
  direction: SortDirection
): SubjectSubmissionRow[] {
  const factor = direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (sortField === 'subjectName') {
      return (
        factor *
        (a.subjectName.localeCompare(b.subjectName) ||
          a.subjectCode.localeCompare(b.subjectCode))
      );
    }
    if (sortField === 'submissionDate') {
      const aMs = a.submissionDate ? Date.parse(a.submissionDate) : 0;
      const bMs = b.submissionDate ? Date.parse(b.submissionDate) : 0;
      if (aMs !== bMs) return factor * (aMs - bMs);
      return a.subjectCode.localeCompare(b.subjectCode);
    }
    const diff = STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status];
    if (diff !== 0) return factor * diff;
    return a.subjectCode.localeCompare(b.subjectCode);
  });
}

/**
 * Compares two immutable submitted versions of the same paper slot-by-slot.
 */
export function buildVersionDiff(
  current: SubmittedPaper,
  previous: SubmittedPaper
): VersionSlotDiffItem[] {
  const prevMap = new Map<
    string,
    { text: string; unit: number; topic: string; clo: string; level: string; marks: number }
  >();
  for (const slot of previous.paperSnapshot.slots) {
    for (const sp of slot.subparts) {
      const key = `${slot.slotId}::${sp.subpartLabel || ''}`;
      prevMap.set(key, {
        text: sp.text.trim(),
        unit: sp.unitNumber,
        topic: sp.topicTitle || '',
        clo: sp.cloCode || '',
        level: sp.assessmentLevel,
        marks: sp.marks,
      });
    }
  }

  const items: VersionSlotDiffItem[] = [];
  for (const slot of current.paperSnapshot.slots) {
    for (const sp of slot.subparts) {
      const key = `${slot.slotId}::${sp.subpartLabel || ''}`;
      const prev = prevMap.get(key);
      const curText = sp.text.trim();
      const curMeta = `Unit ${sp.unitNumber} · ${sp.cloCode || '—'} · ${sp.assessmentLevel} · ${sp.marks}M`;
      const prevMeta = prev
        ? `Unit ${prev.unit} · ${prev.clo || '—'} · ${prev.level} · ${prev.marks}M`
        : '—';

      const changes: string[] = [];
      if (!prev) {
        changes.push('Slot added');
      } else {
        if (prev.text !== curText) changes.push('Question text updated');
        if (prev.unit !== sp.unitNumber) changes.push(`Unit ${prev.unit} → Unit ${sp.unitNumber}`);
        if (prev.topic !== (sp.topicTitle || '')) changes.push('Syllabus topic changed');
        if (prev.clo !== (sp.cloCode || '')) changes.push(`CLO ${prev.clo || '—'} → ${sp.cloCode || '—'}`);
        if (prev.level !== sp.assessmentLevel) {
          changes.push(`Level ${prev.level} → ${sp.assessmentLevel}`);
        }
        if (prev.marks !== sp.marks) changes.push(`Marks ${prev.marks} → ${sp.marks}`);
      }

      items.push({
        slotId: slot.slotId,
        subpartLabel: sp.subpartLabel || '',
        section: slot.section,
        changed: changes.length > 0,
        changes,
        previousText: prev?.text || '',
        currentText: curText,
        previousMeta: prevMeta,
        currentMeta: curMeta,
      });
    }
  }
  return items;
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value == null ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function generateSubmissionExportCsv(rows: SubjectSubmissionRow[]): string {
  const headers = [
    'Academic Year',
    'Programme',
    'Regulation',
    'Batch',
    'Sessional',
    'Subject Code',
    'Subject Name',
    'Year',
    'Semester',
    'Assigned Faculty',
    'Allocation Status',
    'Submission Status',
    'Latest Version',
    'Submission Date',
    'Last Updated',
    'Committee Notes',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];

  for (const row of rows) {
    const sub = row.latestSubmission;
    const note =
      sub?.approvalNote || sub?.reopenNote || sub?.reviewNote || '';
    const allocStatus = row.isUnallocated
      ? 'Faculty Not Allocated'
      : row.status === 'pending'
      ? 'Awaiting Submission'
      : 'Allocated';

    lines.push(
      [
        row.academicYear || '—',
        row.programme,
        row.regulation,
        row.batch || 'General',
        getSessionalLabel(row.sessional),
        row.subjectCode,
        row.subjectName,
        `Year ${row.year}`,
        `Semester ${row.semester}`,
        row.assignedFacultyLabel || 'Faculty Not Allocated',
        allocStatus,
        getSubmissionStatusLabel(row.status),
        sub ? `v${sub.version}` : '—',
        row.submissionDate ? new Date(row.submissionDate).toLocaleString() : '—',
        row.lastUpdatedAt ? new Date(row.lastUpdatedAt).toLocaleString() : '—',
        note,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  // UTF-8 BOM ensures Microsoft Excel opens accented characters and dashes cleanly
  return `\uFEFF${lines.join('\r\n')}`;
}

export function triggerSubmissionExcelDownload(
  rows: SubjectSubmissionRow[],
  sessional: SessionalType,
  academicYear?: string
): void {
  const csv = generateSubmissionExportCsv(rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const aySegment = academicYear && academicYear !== 'ALL' ? `_${academicYear}` : '';
  a.href = url;
  a.download = `SRMCOP_QP_Submissions_${sessional}${aySegment}.csv`.replace(/[^A-Za-z0-9_.-]+/g, '_');
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
