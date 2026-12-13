import React, { useMemo, useState } from 'react';
import {
  FileSpreadsheet,
  Library,
  CheckCircle2,
  AlertCircle,
  MinusCircle,
  Users,
  Inbox,
  Clock,
  BadgeCheck,
  RotateCcw,
  ArrowRight,
  SlidersHorizontal,
  BookOpen,
  Settings as SettingsIcon,
  UserCheck,
  FileCheck2,
  X,
} from 'lucide-react';
import { computeSubjectAvailability, getSessionalLabel } from '../rules/pci2026';
import { academicYearMatches, resolveAcademicYearValueList } from '../services/academicYearRegistry';
import type {
  AcademicYearRecord,
  CurriculumBatch,
  InstitutionalSettings,
  QuestionRecord,
  Subject,
  SubjectAllocation,
  SubmittedPaper,
} from '../types/exam';
import type { AdminRoute } from './PortalShell';
import type { SubmissionStatusFilter } from './SubmissionsView';

export interface AdminDashboardDataset {
  academicYears?: AcademicYearRecord[];
  batches: CurriculumBatch[];
  subjects: Subject[];
  allocations: SubjectAllocation[];
  questions: QuestionRecord[];
  submissions: SubmittedPaper[];
  settings: InstitutionalSettings;
}

export interface AcademicContextFilter {
  programme: string; // 'ALL' or exact programme string
  regulation: string; // 'ALL' or exact regulation string
  academicYear: string; // 'ALL' or exact academicYear string
}

export interface AcademicContextOptions {
  programmes: string[];
  regulations: string[];
  academicYears: string[];
  effectiveProgramme: string;
  effectiveRegulation: string;
  effectiveAcademicYear: string;
  hasAnyContext: boolean;
}

export interface AdminDashboardMetrics {
  loadedCurriculumCount: number;
  configuredCurriculumLabels: string[];
  draftSubjectsCount: number;
  publishedTheoryCount: number;
  activeQuestionCount: number;
  qbPopulatedCount: number;
  qbPartialCount: number;
  qbEmptyCount: number;
  qbReadinessPercent: number | null;
  qbPartialPercent: number;
  activeFacultyCount: number | null; // null when no allocations are configured in this context
  allocationRecordsCount: number;
  papersSubmittedCount: number;
  pendingReviewCount: number;
  approvedCount: number;
  requiresCorrectionCount: number;
  totalVersionRecordsCount: number;
}

export type AdminActivityKind =
  | 'curriculum'
  | 'subject'
  | 'allocation'
  | 'submission'
  | 'reopen'
  | 'settings';

export interface AdminRecentActivityItem {
  id: string;
  kind: AdminActivityKind;
  title: string;
  detail: string;
  timestamp: string;
  epochMs: number;
  targetRoute: AdminRoute;
}

interface AdminDashboardProps extends AdminDashboardDataset {
  onNavigate: (route: AdminRoute) => void;
  onOpenSubjects: (mode: 'theory' | 'allocations') => void;
  onOpenSubmissions: (statusFilter: SubmissionStatusFilter, academicYear?: string) => void;
}

function getSubmissionContextKey(sub: SubmittedPaper): string {
  return (
    sub.examContextId ||
    `${sub.subjectId}::${sub.batch || 'regular'}::${sub.sessional}::${
      sub.ownerUid || sub.facultyUsername
    }`
  );
}

function formatAcademicYearBadge(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/^ay\b/i.test(trimmed)) return trimmed;
  const match = trimmed.match(/^(\d{4})\s*[-–]\s*(\d{4})$/);
  if (match) {
    return `AY ${match[1]}–${match[2].slice(-2)}`;
  }
  return `AY ${trimmed}`;
}

function formatActivityTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms) || ms <= 0) return '';
  return new Date(ms).toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function extractAcademicContextOptions(
  data: Pick<
    AdminDashboardDataset,
    'academicYears' | 'batches' | 'subjects' | 'allocations' | 'submissions'
  >,
  filter: AcademicContextFilter
): AcademicContextOptions {
  const subjectById = new Map<string, Subject>();
  for (const s of data.subjects) {
    subjectById.set(s.id, s);
  }

  const programmeSet = new Set<string>();
  for (const b of data.batches) {
    if (b.programme?.trim()) programmeSet.add(b.programme.trim());
  }
  for (const s of data.subjects) {
    if (s.programme?.trim()) programmeSet.add(s.programme.trim());
  }
  for (const sub of data.submissions) {
    if (sub.programme?.trim()) programmeSet.add(sub.programme.trim());
  }
  const programmes = Array.from(programmeSet).sort((a, b) => a.localeCompare(b));
  const effectiveProgramme =
    filter.programme !== 'ALL' && programmes.includes(filter.programme) ? filter.programme : 'ALL';

  const regulationSet = new Set<string>();
  for (const b of data.batches) {
    if (effectiveProgramme !== 'ALL' && b.programme !== effectiveProgramme) continue;
    if (b.regulation?.trim()) regulationSet.add(b.regulation.trim());
  }
  for (const s of data.subjects) {
    if (effectiveProgramme !== 'ALL' && s.programme !== effectiveProgramme) continue;
    if (s.regulation?.trim()) regulationSet.add(s.regulation.trim());
  }
  for (const sub of data.submissions) {
    if (effectiveProgramme !== 'ALL' && sub.programme !== effectiveProgramme) continue;
    if (sub.regulation?.trim()) regulationSet.add(sub.regulation.trim());
  }
  const regulations = Array.from(regulationSet).sort((a, b) => a.localeCompare(b));
  const effectiveRegulation =
    filter.regulation !== 'ALL' && regulations.includes(filter.regulation)
      ? filter.regulation
      : 'ALL';

  const legacyAcademicYears: string[] = [];
  for (const b of data.batches) {
    if (effectiveProgramme !== 'ALL' && b.programme !== effectiveProgramme) continue;
    if (effectiveRegulation !== 'ALL' && b.regulation !== effectiveRegulation) continue;
    if (b.academicYear?.trim()) legacyAcademicYears.push(b.academicYear.trim());
  }
  for (const s of data.subjects) {
    if (effectiveProgramme !== 'ALL' && s.programme !== effectiveProgramme) continue;
    if (effectiveRegulation !== 'ALL' && s.regulation !== effectiveRegulation) continue;
    if (s.academicYear?.trim()) legacyAcademicYears.push(s.academicYear.trim());
  }
  for (const sub of data.submissions) {
    if (effectiveProgramme !== 'ALL' && sub.programme !== effectiveProgramme) continue;
    if (effectiveRegulation !== 'ALL' && sub.regulation !== effectiveRegulation) continue;
    if (sub.academicYear?.trim()) legacyAcademicYears.push(sub.academicYear.trim());
  }
  for (const alloc of data.allocations) {
    const linkedSub = subjectById.get(alloc.subjectId);
    if (effectiveProgramme !== 'ALL' && linkedSub?.programme !== effectiveProgramme) continue;
    if (effectiveRegulation !== 'ALL' && linkedSub?.regulation !== effectiveRegulation) continue;
    const ay = alloc.academicYear?.trim() || linkedSub?.academicYear?.trim();
    if (ay) legacyAcademicYears.push(ay);
  }
  const academicYears = resolveAcademicYearValueList({
    registry: data.academicYears ?? [],
    extraValues: legacyAcademicYears,
    includeInactive: true,
  });
  const matchedAcademicYear =
    filter.academicYear !== 'ALL'
      ? academicYears.find((ay) => academicYearMatches(ay, filter.academicYear))
      : undefined;
  const effectiveAcademicYear = matchedAcademicYear ?? 'ALL';

  const hasAnyContext =
    programmes.length > 0 || regulations.length > 0 || academicYears.length > 0;

  return {
    programmes,
    regulations,
    academicYears,
    effectiveProgramme,
    effectiveRegulation,
    effectiveAcademicYear,
    hasAnyContext,
  };
}

function matchesAcademicContext(
  record: { programme?: string; regulation?: string; academicYear?: string },
  ctx: Pick<
    AcademicContextOptions,
    'effectiveProgramme' | 'effectiveRegulation' | 'effectiveAcademicYear'
  >
): boolean {
  if (ctx.effectiveProgramme !== 'ALL' && record.programme !== ctx.effectiveProgramme) {
    return false;
  }
  if (ctx.effectiveRegulation !== 'ALL' && record.regulation !== ctx.effectiveRegulation) {
    return false;
  }
  if (
    ctx.effectiveAcademicYear !== 'ALL' &&
    !academicYearMatches(record.academicYear, ctx.effectiveAcademicYear)
  ) {
    return false;
  }
  return true;
}

export function computeAdminDashboardMetrics(
  data: Pick<
    AdminDashboardDataset,
    'academicYears' | 'batches' | 'subjects' | 'allocations' | 'questions' | 'submissions'
  >,
  filter: AcademicContextFilter
): AdminDashboardMetrics {
  const ctx = extractAcademicContextOptions(data, filter);
  const subjectById = new Map<string, Subject>();
  for (const s of data.subjects) {
    subjectById.set(s.id, s);
  }

  const scopedBatches = data.batches.filter((b) => matchesAcademicContext(b, ctx));
  const scopedSubjects = data.subjects.filter((s) => matchesAcademicContext(s, ctx));
  const publishedTheorySubjects = scopedSubjects.filter(
    (s) => s.published && s.classification === 'Theory'
  );
  const draftSubjectsCount = scopedSubjects.filter((s) => !s.published).length;

  const curriculumLabelSet = new Set<string>();
  for (const b of scopedBatches) {
    const label = [b.programme, b.regulation].filter(Boolean).join(' · ');
    if (label) curriculumLabelSet.add(label);
  }
  for (const s of scopedSubjects) {
    const label = [s.programme, s.regulation].filter(Boolean).join(' · ');
    if (label) curriculumLabelSet.add(label);
  }

  // Strictly exclude archived questions and evaluate completeness across all configured units I–V
  const activeQuestions = data.questions.filter((q) => !q.archived);
  const publishedTheoryIds = new Set(publishedTheorySubjects.map((s) => s.id));
  const scopedActiveQuestionCount = activeQuestions.filter((q) =>
    publishedTheoryIds.has(q.subjectId)
  ).length;

  let qbPopulatedCount = 0;
  let qbPartialCount = 0;
  let qbEmptyCount = 0;
  for (const sub of publishedTheorySubjects) {
    const availability = computeSubjectAvailability(sub, activeQuestions, 'ALL');
    if (availability.status === 'Available') qbPopulatedCount++;
    else if (availability.status === 'Partially Available') qbPartialCount++;
    else qbEmptyCount++;
  }

  const publishedTheoryCount = publishedTheorySubjects.length;
  const qbReadinessPercent =
    publishedTheoryCount > 0 ? Math.round((qbPopulatedCount / publishedTheoryCount) * 100) : null;
  const qbPartialPercent =
    publishedTheoryCount > 0 ? Math.round((qbPartialCount / publishedTheoryCount) * 100) : 0;

  // Scope published active allocations to the selected academic context and deduplicate active faculty
  const scopedAllocations = data.allocations.filter((alloc) => {
    if (!alloc.approved || (alloc.allocationStatus && alloc.allocationStatus !== 'published')) {
      return false;
    }
    const linked = subjectById.get(alloc.subjectId);
    if (ctx.effectiveProgramme !== 'ALL' && linked?.programme !== ctx.effectiveProgramme) {
      return false;
    }
    if (ctx.effectiveRegulation !== 'ALL' && linked?.regulation !== ctx.effectiveRegulation) {
      return false;
    }
    if (ctx.effectiveAcademicYear !== 'ALL') {
      const allocYear = alloc.academicYear || linked?.academicYear || '';
      if (!academicYearMatches(allocYear, ctx.effectiveAcademicYear)) return false;
    }
    return true;
  });

  const activeFacultyIds = new Set<string>();
  for (const alloc of scopedAllocations) {
    const identity = (alloc.facultyUid || alloc.facultyEmail || alloc.facultyUsername || '')
      .trim()
      .toLowerCase();
    if (identity) activeFacultyIds.add(identity);
  }

  const activeFacultyCount = scopedAllocations.length > 0 ? activeFacultyIds.size : null;

  // Scope submissions and take the latest active version per examination context (matches SubmissionsView)
  const scopedSubmissions = data.submissions.filter((sub) => matchesAcademicContext(sub, ctx));
  const latestByContext = new Map<string, SubmittedPaper>();
  for (const sub of scopedSubmissions) {
    const key = getSubmissionContextKey(sub);
    const existing = latestByContext.get(key);
    if (!existing || sub.version > existing.version) {
      latestByContext.set(key, sub);
    }
  }

  let pendingReviewCount = 0;
  let approvedCount = 0;
  let requiresCorrectionCount = 0;

  for (const latest of latestByContext.values()) {
    const status = latest.status ?? 'submitted';
    if (status === 'submitted' || status === 'resubmitted' || status === 'under_review') {
      pendingReviewCount++;
    } else if (status === 'approved') {
      approvedCount++;
    } else if (status === 'reopened') {
      requiresCorrectionCount++;
    }
  }

  return {
    loadedCurriculumCount: scopedBatches.length,
    configuredCurriculumLabels: Array.from(curriculumLabelSet),
    draftSubjectsCount,
    publishedTheoryCount,
    activeQuestionCount: scopedActiveQuestionCount,
    qbPopulatedCount,
    qbPartialCount,
    qbEmptyCount,
    qbReadinessPercent,
    qbPartialPercent,
    activeFacultyCount,
    allocationRecordsCount: scopedAllocations.length,
    papersSubmittedCount: latestByContext.size,
    pendingReviewCount,
    approvedCount,
    requiresCorrectionCount,
    totalVersionRecordsCount: scopedSubmissions.length,
  };
}

export function buildAdminRecentActivity(
  data: AdminDashboardDataset,
  filter: AcademicContextFilter,
  limit = 8
): AdminRecentActivityItem[] {
  const ctx = extractAcademicContextOptions(data, filter);
  const events: AdminRecentActivityItem[] = [];

  const subjectById = new Map<string, Subject>();
  for (const s of data.subjects) {
    subjectById.set(s.id, s);
  }

  const batchTimestamps = new Map<string, { uploadedMs: number; publishedMs: number }>();

  const pushEvent = (item: Omit<AdminRecentActivityItem, 'epochMs'>) => {
    const epochMs = Date.parse(item.timestamp);
    if (Number.isNaN(epochMs) || epochMs <= 0) return;
    events.push({ ...item, epochMs });
  };

  // 1. Curriculum batch uploads and publications
  for (const batch of data.batches) {
    if (!matchesAcademicContext(batch, ctx)) continue;
    const uploadedMs = Date.parse(batch.uploadedAt);
    const publishedMs = batch.publishedAt ? Date.parse(batch.publishedAt) : 0;
    batchTimestamps.set(batch.id, {
      uploadedMs: Number.isNaN(uploadedMs) ? 0 : uploadedMs,
      publishedMs: Number.isNaN(publishedMs) ? 0 : publishedMs,
    });

    const contextLabel = [batch.programme, batch.regulation, batch.academicYear]
      .filter(Boolean)
      .join(' · ');

    pushEvent({
      id: `batch-upload-${batch.id}`,
      kind: 'curriculum',
      title: 'Curriculum uploaded',
      detail: `${contextLabel}${batch.fileName ? ` · ${batch.fileName}` : ''}`,
      timestamp: batch.uploadedAt,
      targetRoute: 'curriculum',
    });

    if (batch.publishedAt) {
      pushEvent({
        id: `batch-publish-${batch.id}`,
        kind: 'curriculum',
        title: 'Curriculum published',
        detail: `${contextLabel} · ${batch.theoryCount} theory ${
          batch.theoryCount === 1 ? 'subject' : 'subjects'
        }`,
        timestamp: batch.publishedAt,
        targetRoute: 'curriculum',
      });
    }
  }

  // 2. Individual subject updates / publications outside bulk batch timestamps
  const BULK_WINDOW_MS = 5000;
  for (const sub of data.subjects) {
    if (!matchesAcademicContext(sub, ctx)) continue;
    const timestamp = sub.updatedAt || sub.createdAt;
    const ms = Date.parse(timestamp);
    if (Number.isNaN(ms) || ms <= 0) continue;

    if (sub.curriculumBatchId) {
      const batchRef = batchTimestamps.get(sub.curriculumBatchId);
      if (
        batchRef &&
        (Math.abs(ms - batchRef.uploadedMs) <= BULK_WINDOW_MS ||
          (batchRef.publishedMs > 0 && Math.abs(ms - batchRef.publishedMs) <= BULK_WINDOW_MS))
      ) {
        continue;
      }
    }

    const wasEdited = Boolean(sub.createdAt && sub.updatedAt && sub.updatedAt !== sub.createdAt);
    const title = wasEdited
      ? sub.published
        ? 'Subject updated'
        : 'Draft subject updated'
      : sub.published
      ? 'Subject published'
      : 'Subject added';

    pushEvent({
      id: `subject-${sub.id}-${timestamp}`,
      kind: 'subject',
      title,
      detail: `${sub.code} – ${sub.name}`,
      timestamp,
      targetRoute: 'subjects',
    });
  }

  // 3. Faculty allocation changes
  for (const alloc of data.allocations) {
    const linked = subjectById.get(alloc.subjectId);
    if (ctx.effectiveProgramme !== 'ALL' && linked?.programme !== ctx.effectiveProgramme) continue;
    if (ctx.effectiveRegulation !== 'ALL' && linked?.regulation !== ctx.effectiveRegulation) {
      continue;
    }
    if (ctx.effectiveAcademicYear !== 'ALL') {
      const allocYear = alloc.academicYear || linked?.academicYear || '';
      if (!academicYearMatches(allocYear, ctx.effectiveAcademicYear)) continue;
    }

    const facultyLabel = alloc.facultyUsername
      ? `@${alloc.facultyUsername}`
      : alloc.facultyEmail || 'Faculty';
    const subjectLabel = linked ? `${linked.code} – ${linked.name}` : alloc.subjectCode;

    pushEvent({
      id: `alloc-${alloc.id}-${alloc.updatedAt}`,
      kind: 'allocation',
      title: alloc.approved ? 'Faculty allocated' : 'Faculty allocation updated',
      detail: `${facultyLabel} · ${subjectLabel}${alloc.batch ? ` (${alloc.batch})` : ''}`,
      timestamp: alloc.updatedAt,
      targetRoute: 'subjects',
    });
  }

  // 4. Question paper submissions & returns for correction
  for (const sub of data.submissions) {
    if (!matchesAcademicContext(sub, ctx)) continue;
    const facultyLabel = sub.facultyDisplayName || `@${sub.facultyUsername}`;
    const paperMeta = `${sub.subjectCode} – ${sub.subjectName} · ${getSessionalLabel(
      sub.sessional
    )} · v${sub.version}`;

    pushEvent({
      id: `sub-${sub.id}`,
      kind: 'submission',
      title: sub.version > 1 ? 'Revised question paper submitted' : 'Question paper submitted',
      detail: `${paperMeta} · ${facultyLabel}`,
      timestamp: sub.submittedAt,
      targetRoute: 'submissions',
    });

    if (sub.approvedAt) {
      pushEvent({
        id: `approve-${sub.id}-${sub.approvedAt}`,
        kind: 'submission',
        title: 'Question paper approved',
        detail: `${paperMeta}${sub.approvedBy ? ` · Approved by ${sub.approvedBy}` : ''}`,
        timestamp: sub.approvedAt,
        targetRoute: 'submissions',
      });
    }

    if (sub.reopenedAt) {
      pushEvent({
        id: `reopen-${sub.id}-${sub.reopenedAt}`,
        kind: 'reopen',
        title: 'Paper returned for correction',
        detail: `${paperMeta}${sub.reopenNote ? ` · ${sub.reopenNote}` : ''}`,
        timestamp: sub.reopenedAt,
        targetRoute: 'submissions',
      });
    }
  }

  // 5. Examination configuration updates (strictly ignore epoch-0 default timestamp)
  const settingsMs = Date.parse(data.settings.updatedAt);
  if (!Number.isNaN(settingsMs) && settingsMs > 0) {
    pushEvent({
      id: `settings-${data.settings.updatedAt}`,
      kind: 'settings',
      title: 'Examination configuration updated',
      detail: `Assessment tolerance ±${data.settings.levelDeviationTolerancePercent}%`,
      timestamp: data.settings.updatedAt,
      targetRoute: 'exam-pattern',
    });
  }

  return events.sort((a, b) => b.epochMs - a.epochMs).slice(0, limit);
}

const ACTIVITY_ICON_MAP: Record<
  AdminActivityKind,
  { icon: React.ComponentType<{ className?: string }>; tone: string }
> = {
  curriculum: { icon: FileSpreadsheet, tone: 'icon-glass-cyan' },
  subject: { icon: BookOpen, tone: 'icon-glass-violet' },
  allocation: { icon: UserCheck, tone: 'icon-glass-blue' },
  submission: { icon: FileCheck2, tone: 'icon-glass-blue' },
  reopen: { icon: RotateCcw, tone: 'icon-glass-peach' },
  settings: { icon: SettingsIcon, tone: 'icon-glass-violet' },
};

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  academicYears = [],
  batches,
  subjects,
  allocations,
  questions,
  submissions,
  settings,
  onNavigate,
  onOpenSubjects,
  onOpenSubmissions,
}) => {
  const [selectedProgramme, setSelectedProgramme] = useState<string>('ALL');
  const [selectedRegulation, setSelectedRegulation] = useState<string>('ALL');
  const [selectedAcademicYear, setSelectedAcademicYear] = useState<string>('ALL');

  const filter: AcademicContextFilter = useMemo(
    () => ({
      programme: selectedProgramme,
      regulation: selectedRegulation,
      academicYear: selectedAcademicYear,
    }),
    [selectedProgramme, selectedRegulation, selectedAcademicYear]
  );

  const contextOptions = useMemo(
    () =>
      extractAcademicContextOptions(
        { academicYears, batches, subjects, allocations, submissions },
        filter
      ),
    [academicYears, batches, subjects, allocations, submissions, filter]
  );

  const metrics = useMemo(
    () =>
      computeAdminDashboardMetrics(
        { academicYears, batches, subjects, allocations, questions, submissions },
        filter
      ),
    [academicYears, batches, subjects, allocations, questions, submissions, filter]
  );

  const recentActivity = useMemo(
    () =>
      buildAdminRecentActivity(
        { academicYears, batches, subjects, allocations, questions, submissions, settings },
        filter,
        8
      ),
    [academicYears, batches, subjects, allocations, questions, submissions, settings, filter]
  );

  const hasCustomFilter =
    contextOptions.effectiveProgramme !== 'ALL' ||
    contextOptions.effectiveRegulation !== 'ALL' ||
    contextOptions.effectiveAcademicYear !== 'ALL';

  const activeContextSegments = useMemo(() => {
    const segments: string[] = [];
    if (contextOptions.effectiveProgramme !== 'ALL') {
      segments.push(contextOptions.effectiveProgramme);
    } else if (contextOptions.programmes.length === 1) {
      segments.push(contextOptions.programmes[0]);
    } else if (contextOptions.programmes.length > 1) {
      segments.push(`All Programmes (${contextOptions.programmes.length})`);
    }

    if (contextOptions.effectiveRegulation !== 'ALL') {
      segments.push(contextOptions.effectiveRegulation);
    } else if (contextOptions.regulations.length === 1) {
      segments.push(contextOptions.regulations[0]);
    } else if (contextOptions.regulations.length > 1) {
      segments.push(`All Regulations (${contextOptions.regulations.length})`);
    }

    if (contextOptions.effectiveAcademicYear !== 'ALL') {
      segments.push(formatAcademicYearBadge(contextOptions.effectiveAcademicYear));
    } else if (contextOptions.academicYears.length === 1) {
      segments.push(formatAcademicYearBadge(contextOptions.academicYears[0]));
    } else if (contextOptions.academicYears.length > 1) {
      segments.push(`All Academic Years (${contextOptions.academicYears.length})`);
    }
    return segments;
  }, [contextOptions]);

  const handleResetFilters = () => {
    setSelectedProgramme('ALL');
    setSelectedRegulation('ALL');
    setSelectedAcademicYear('ALL');
  };

  return (
    <div className="space-y-5">
      {/* Compact Active Academic Context Strip */}
      <section
        aria-label="Active Academic Context"
        className="glass-panel rounded-2xl px-4 py-3 sm:px-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
            <SlidersHorizontal className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-[#64748B]">Active Academic Context</p>
            {contextOptions.hasAnyContext ? (
              <p className="text-sm font-semibold text-[#172554] truncate tabular-nums">
                {activeContextSegments.join('  |  ')}
              </p>
            ) : (
              <p className="text-sm font-medium text-[#64748B]">
                No academic curriculum configured yet
              </p>
            )}
          </div>
        </div>

        {contextOptions.hasAnyContext ? (
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="admin-ctx-programme">
              Programme
            </label>
            <select
              id="admin-ctx-programme"
              value={contextOptions.effectiveProgramme}
              onChange={(e) => {
                setSelectedProgramme(e.target.value);
                setSelectedRegulation('ALL');
                setSelectedAcademicYear('ALL');
              }}
              className="glass-input rounded-xl px-3 py-1.5 text-xs font-medium text-[#172554] min-w-[132px] cursor-pointer"
            >
              <option value="ALL">
                {contextOptions.programmes.length === 1
                  ? contextOptions.programmes[0]
                  : 'All Programmes'}
              </option>
              {contextOptions.programmes.length > 1 &&
                contextOptions.programmes.map((prog) => (
                  <option key={prog} value={prog}>
                    {prog}
                  </option>
                ))}
            </select>

            <label className="sr-only" htmlFor="admin-ctx-regulation">
              Regulation
            </label>
            <select
              id="admin-ctx-regulation"
              value={contextOptions.effectiveRegulation}
              onChange={(e) => {
                setSelectedRegulation(e.target.value);
                setSelectedAcademicYear('ALL');
              }}
              className="glass-input rounded-xl px-3 py-1.5 text-xs font-medium text-[#172554] min-w-[132px] cursor-pointer"
            >
              <option value="ALL">
                {contextOptions.regulations.length === 1
                  ? contextOptions.regulations[0]
                  : 'All Regulations'}
              </option>
              {contextOptions.regulations.length > 1 &&
                contextOptions.regulations.map((reg) => (
                  <option key={reg} value={reg}>
                    {reg}
                  </option>
                ))}
            </select>

            <label className="sr-only" htmlFor="admin-ctx-ay">
              Academic Year
            </label>
            <select
              id="admin-ctx-ay"
              value={contextOptions.effectiveAcademicYear}
              onChange={(e) => setSelectedAcademicYear(e.target.value)}
              className="glass-input rounded-xl px-3 py-1.5 text-xs font-medium text-[#172554] min-w-[144px] cursor-pointer tabular-nums"
            >
              <option value="ALL">
                {contextOptions.academicYears.length === 1
                  ? formatAcademicYearBadge(contextOptions.academicYears[0])
                  : 'All Academic Years'}
              </option>
              {contextOptions.academicYears.length > 1 &&
                contextOptions.academicYears.map((ay) => (
                  <option key={ay} value={ay}>
                    {formatAcademicYearBadge(ay)}
                  </option>
                ))}
            </select>

            {hasCustomFilter && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="glass-btn rounded-xl px-2.5 py-1.5 text-xs font-medium text-[#64748B] hover:text-[#172554] inline-flex items-center gap-1 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onNavigate('curriculum')}
            className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 self-start lg:self-auto whitespace-nowrap cursor-pointer"
          >
            <span>Load Curriculum</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </section>

      {/* Section 1 – Academic Summary */}
      <section aria-label="Academic Summary" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Card 1: Loaded Curriculum */}
        <button
          type="button"
          onClick={() => onNavigate('curriculum')}
          className="glass-panel rounded-3xl p-5 text-left hover:bg-white/80 transition-all flex items-start gap-4 group cursor-pointer h-full"
        >
          <span className="w-12 h-12 rounded-2xl icon-glass-cyan flex items-center justify-center shrink-0">
            <FileSpreadsheet className="w-5 h-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-[#64748B]">Loaded Curriculum</p>
            <p className="font-display font-mono-num text-3xl font-bold text-[#172554] leading-tight mt-1">
              {metrics.loadedCurriculumCount}
            </p>
            <p className="text-xs text-[#64748B] truncate mt-1.5">
              {metrics.configuredCurriculumLabels.length > 0
                ? metrics.configuredCurriculumLabels.join(' · ')
                : 'No curriculum loaded yet'}
            </p>
            {metrics.draftSubjectsCount > 0 && (
              <p className="text-[11px] font-medium text-amber-700 mt-0.5 tabular-nums">
                {metrics.draftSubjectsCount} draft{' '}
                {metrics.draftSubjectsCount === 1 ? 'subject' : 'subjects'} pending publish
              </p>
            )}
          </div>
        </button>

        {/* Card 2: Published Subjects */}
        <button
          type="button"
          onClick={() => onOpenSubjects('theory')}
          className="glass-panel rounded-3xl p-5 text-left hover:bg-white/80 transition-all flex items-start gap-4 group cursor-pointer h-full"
        >
          <span className="w-12 h-12 rounded-2xl icon-glass-violet flex items-center justify-center shrink-0">
            <Library className="w-5 h-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-[#64748B]">Published Subjects</p>
            <p className="font-display font-mono-num text-3xl font-bold text-[#172554] leading-tight mt-1">
              {metrics.publishedTheoryCount}
            </p>
            <p className="text-xs text-[#64748B] mt-1.5">Available for Faculty</p>
          </div>
        </button>

        {/* Card 3: Question Bank Readiness */}
        <button
          type="button"
          onClick={() => onNavigate('question-bank')}
          className="glass-panel rounded-3xl p-5 text-left hover:bg-white/80 transition-all flex items-start gap-4 group cursor-pointer h-full"
        >
          <span className="w-12 h-12 rounded-2xl icon-glass-blue flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-5 h-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-[#64748B]">Question Bank Readiness</p>
            <p className="font-display font-mono-num text-3xl font-bold text-[#172554] leading-tight mt-1">
              {metrics.qbPopulatedCount}
            </p>
            <p className="text-xs text-[#64748B] mt-1.5 tabular-nums truncate">
              {metrics.publishedTheoryCount > 0
                ? `${metrics.qbPopulatedCount} populated · ${metrics.qbPartialCount} partial · ${metrics.qbEmptyCount} empty`
                : 'No published subjects yet'}
            </p>
          </div>
        </button>

        {/* Card 4: Faculty */}
        <button
          type="button"
          onClick={() => onOpenSubjects('allocations')}
          className="glass-panel rounded-3xl p-5 text-left hover:bg-white/80 transition-all flex items-start gap-4 group cursor-pointer h-full"
        >
          <span className="w-12 h-12 rounded-2xl icon-glass-peach flex items-center justify-center shrink-0">
            <Users className="w-5 h-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-[#64748B]">Faculty</p>
            <p className="font-display font-mono-num text-3xl font-bold text-[#172554] leading-tight mt-1">
              {metrics.activeFacultyCount !== null ? metrics.activeFacultyCount : '—'}
            </p>
            <p className="text-xs text-[#64748B] mt-1.5">
              {metrics.activeFacultyCount !== null ? 'Active Faculty' : 'Not configured yet'}
            </p>
          </div>
        </button>
      </section>

      {/* Section 2 – Question Bank Status */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#172554]">
              Question Bank Status
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Overview of question bank preparation across published subjects.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('question-bank')}
              className="text-xs font-semibold text-[#3975E8] hover:underline inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
            >
              <span>Department Question Bank</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* 3 Clickable Readiness Status Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          {/* Card 1: Subjects with Questions (Available) */}
          <button
            type="button"
            onClick={() => onNavigate('question-bank')}
            className="glass-subsurface rounded-2xl p-4 text-left hover:bg-white/75 transition-all group cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-700">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Subjects with Questions</span>
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-[#94A3B8] group-hover:text-emerald-700 group-hover:translate-x-0.5 transition-all" />
            </div>
            <p className="font-display font-mono-num text-2xl sm:text-3xl font-bold text-[#172554] mt-2.5 leading-none">
              {metrics.qbPopulatedCount}
            </p>
            <p className="text-xs text-[#64748B] mt-2 tabular-nums">
              {metrics.publishedTheoryCount > 0
                ? `${metrics.qbPopulatedCount} of ${metrics.publishedTheoryCount} published · All syllabus units covered`
                : 'Active questions across all configured units'}
            </p>
          </button>

          {/* Card 2: Partially Populated (Partially Available) */}
          <button
            type="button"
            onClick={() => onNavigate('question-bank')}
            className="glass-subsurface rounded-2xl p-4 text-left hover:bg-white/75 transition-all group cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-amber-700">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>Partially Populated</span>
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-[#94A3B8] group-hover:text-amber-700 group-hover:translate-x-0.5 transition-all" />
            </div>
            <p className="font-display font-mono-num text-2xl sm:text-3xl font-bold text-[#172554] mt-2.5 leading-none">
              {metrics.qbPartialCount}
            </p>
            <p className="text-xs text-[#64748B] mt-2">
              Some units have questions; remaining units pending
            </p>
          </button>

          {/* Card 3: Yet to be Populated (Not Available) */}
          <button
            type="button"
            onClick={() => onNavigate('question-bank')}
            className="glass-subsurface rounded-2xl p-4 text-left hover:bg-white/75 transition-all group cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600">
                <MinusCircle className="w-4 h-4 shrink-0" />
                <span>Yet to be Populated</span>
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-[#94A3B8] group-hover:text-[#172554] group-hover:translate-x-0.5 transition-all" />
            </div>
            <p className="font-display font-mono-num text-2xl sm:text-3xl font-bold text-[#172554] mt-2.5 leading-none">
              {metrics.qbEmptyCount}
            </p>
            <p className="text-xs text-[#64748B] mt-2">
              No active questions added yet
            </p>
          </button>
        </div>

        {/* Overall Question Bank Readiness Progress Bar */}
        <div className="pt-1 space-y-2">
          {metrics.publishedTheoryCount > 0 && metrics.qbReadinessPercent !== null ? (
            <>
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                <span className="font-semibold text-[#172554]">
                  Overall Question Bank Readiness
                </span>
                <span className="font-mono-num text-[#64748B]">
                  <strong className="text-[#172554] font-semibold">
                    {metrics.qbReadinessPercent}%
                  </strong>{' '}
                  · {metrics.qbPopulatedCount} of {metrics.publishedTheoryCount} subjects fully
                  populated
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Overall Question Bank Readiness"
                aria-valuenow={metrics.qbReadinessPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-2.5 w-full rounded-full bg-[#172554]/[0.07] overflow-hidden flex"
              >
                {metrics.qbReadinessPercent > 0 && (
                  <div
                    className="h-full bg-gradient-to-r from-[#3975E8] to-[#7657E8] transition-all duration-300"
                    style={{ width: `${metrics.qbReadinessPercent}%` }}
                  />
                )}
                {metrics.qbPartialPercent > 0 && (
                  <div
                    className="h-full bg-amber-400/75 transition-all duration-300"
                    style={{
                      width: `${Math.min(
                        100 - metrics.qbReadinessPercent,
                        metrics.qbPartialPercent
                      )}%`,
                    }}
                  />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#64748B] tabular-nums">
                <span>
                  Active questions in bank:{' '}
                  <strong className="font-semibold text-[#172554]">
                    {metrics.activeQuestionCount}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>Fully populated requires active questions across all configured units</span>
              </div>
            </>
          ) : (
            <div className="glass-subsurface rounded-2xl px-4 py-3 text-xs text-[#64748B] flex flex-wrap items-center justify-between gap-2">
              <span>
                Publish theory subjects to begin tracking question bank readiness across Units I–V.
              </span>
              <button
                type="button"
                onClick={() => onNavigate('curriculum')}
                className="font-semibold text-[#3975E8] hover:underline whitespace-nowrap cursor-pointer"
              >
                Open Academic Curriculum
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Section 3 – Examination Activity */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#172554]">
              Examination Activity
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Track faculty question paper submissions and administrative review progress.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              onOpenSubmissions('ALL', contextOptions.effectiveAcademicYear)
            }
            className="text-xs font-semibold text-[#3975E8] hover:underline inline-flex items-center gap-1 whitespace-nowrap self-start cursor-pointer"
          >
            <span>Question Paper Submissions</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
          {/* Papers Submitted */}
          <button
            type="button"
            onClick={() =>
              onOpenSubmissions('ALL', contextOptions.effectiveAcademicYear)
            }
            className="glass-subsurface rounded-2xl p-4 text-left hover:bg-white/75 transition-all flex items-center gap-3.5 group cursor-pointer"
          >
            <span className="w-11 h-11 rounded-2xl icon-glass-blue flex items-center justify-center shrink-0">
              <Inbox className="w-5 h-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-[#64748B]">Papers Submitted</p>
              <p className="font-display font-mono-num text-2xl font-bold text-[#172554] leading-tight mt-0.5">
                {metrics.papersSubmittedCount}
              </p>
              <p className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                Active examination papers
              </p>
            </div>
          </button>

          {/* Pending Review */}
          <button
            type="button"
            onClick={() =>
              onOpenSubmissions('pending_review', contextOptions.effectiveAcademicYear)
            }
            className="glass-subsurface rounded-2xl p-4 text-left hover:bg-white/75 transition-all flex items-center gap-3.5 group cursor-pointer"
          >
            <span className="w-11 h-11 rounded-2xl icon-glass-violet flex items-center justify-center shrink-0">
              <Clock className="w-5 h-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-[#64748B]">Pending Review</p>
              <p className="font-display font-mono-num text-2xl font-bold text-[#172554] leading-tight mt-0.5">
                {metrics.pendingReviewCount}
              </p>
              <p className="text-[11px] text-[#64748B] mt-0.5">
                Awaiting committee review
              </p>
            </div>
          </button>

          {/* Approved */}
          <button
            type="button"
            onClick={() =>
              onOpenSubmissions('approved', contextOptions.effectiveAcademicYear)
            }
            className="glass-subsurface rounded-2xl p-4 text-left hover:bg-white/75 transition-all flex items-center gap-3.5 group cursor-pointer"
          >
            <span className="w-11 h-11 rounded-2xl icon-glass-cyan flex items-center justify-center shrink-0">
              <BadgeCheck className="w-5 h-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-[#64748B]">Approved</p>
              <p className="font-display font-mono-num text-2xl font-bold text-[#172554] leading-tight mt-0.5">
                {metrics.approvedCount}
              </p>
              <p className="text-[11px] text-[#64748B] mt-0.5">
                Cleared for examination
              </p>
            </div>
          </button>

          {/* Requires Correction */}
          <button
            type="button"
            onClick={() =>
              onOpenSubmissions('requires_correction', contextOptions.effectiveAcademicYear)
            }
            className="glass-subsurface rounded-2xl p-4 text-left hover:bg-white/75 transition-all flex items-center gap-3.5 group cursor-pointer"
          >
            <span className="w-11 h-11 rounded-2xl icon-glass-peach flex items-center justify-center shrink-0">
              <RotateCcw className="w-5 h-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-[#64748B]">Requires Correction</p>
              <p className="font-display font-mono-num text-2xl font-bold text-[#172554] leading-tight mt-0.5">
                {metrics.requiresCorrectionCount}
              </p>
              <p className="text-[11px] text-[#64748B] mt-0.5">
                Reopened for revision
              </p>
            </div>
          </button>
        </div>

        {metrics.papersSubmittedCount === 0 && (
          <div className="glass-subsurface rounded-2xl px-4 py-3 text-xs text-[#64748B]">
            No question papers have been submitted in the selected academic context yet. Faculty
            submissions will appear here automatically for committee review and PDF download.
          </div>
        )}
      </section>

      {/* Section 4 – Recent Activity */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="font-display text-base font-semibold text-[#172554]">Recent Activity</h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            Latest academic and examination administration updates.
          </p>
        </div>

        {recentActivity.length === 0 ? (
          <div className="glass-subsurface rounded-2xl py-9 px-6 text-center">
            <p className="text-sm font-semibold text-[#172554]">
              No recent administrative activity.
            </p>
            <p className="text-xs text-[#64748B] mt-1 max-w-md mx-auto">
              Curriculum uploads, subject updates, faculty allocations, and question paper
              submissions will appear here chronologically.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-[#172554]/[0.07]">
            {recentActivity.map((item) => {
              const visual = ACTIVITY_ICON_MAP[item.kind];
              const Icon = visual.icon;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onNavigate(item.targetRoute)}
                    className="w-full py-3 px-2 -mx-2 rounded-2xl hover:bg-white/55 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-left cursor-pointer"
                  >
                    <div className="flex items-start sm:items-center gap-3 min-w-0">
                      <span
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${visual.tone}`}
                      >
                        <Icon className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs sm:text-[13px] font-semibold text-[#172554] truncate">
                          {item.title}
                        </p>
                        <p className="text-xs text-[#64748B] truncate mt-0.5">{item.detail}</p>
                      </div>
                    </div>
                    <span className="text-[11px] font-mono-num text-[#64748B] shrink-0 sm:pl-4 pl-12">
                      {formatActivityTimestamp(item.timestamp)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
};
