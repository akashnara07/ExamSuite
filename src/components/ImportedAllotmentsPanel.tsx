import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Calendar,
  CheckCircle2,
  CheckSquare,
  Database,
  Download,
  EyeOff,
  Filter,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Square,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { SearchableFacultySelect } from './SearchableFacultySelect';
import type {
  AllocationDraft,
  AllocationHistoryRecord,
  AuthUser,
  CurriculumBatch,
  CurriculumSubjectMapping,
  FacultyProfile,
  Subject,
  SubjectAllocation,
} from '../types/exam';
import {
  buildAllocationContextKey,
  buildDeterministicFacultyUid,
  classifyAllocationRecordEligibility,
  formatFacultyDisplayWithId,
  isEligibleTheorySubject,
  isPublishedActiveAllocation,
  normalizeFacultyId,
} from '../services/allocationLogic';
import {
  auditPersistedAllocations,
  buildAllocationImportPreview,
  buildAllocationReconciliationReport,
  createCurriculumSubjectMapping,
  EXPECTED_IMPORT_FILES,
  loadStagedImportFilesFromPublic,
  prepareAllInstitutionalAllocationsForPersistence,
  type AllocationReconciliationReport,
  type PreparedAllotmentsBatchPlan,
} from '../services/institutionalImport';
import {
  runAdminAllocationWriteDiagnostic,
  type AdminAllocationDiagnosticReport,
} from '../services/syncEngine';

export interface ImportedAllotmentsPanelProps {
  user: AuthUser;
  batches: CurriculumBatch[];
  subjects: Subject[];
  facultyProfiles: FacultyProfile[];
  allocations: SubjectAllocation[];
  allocationDrafts: AllocationDraft[];
  subjectMappings: CurriculumSubjectMapping[];
  onSaveAllocation: (allocation: SubjectAllocation) => Promise<void>;
  onSaveSubjectMapping: (mapping: CurriculumSubjectMapping) => Promise<void>;
  onCleanupAllocations: () => Promise<{
    deletedCount: number;
    updatedTheoryCount: number;
    cleanedDraftsCount: number;
    cloudVerified: boolean;
  }>;
  onPersistImportedAllocations: (
    recordsToWrite: SubjectAllocation[],
    deleteInvalidIds?: string[]
  ) => Promise<{
    writtenIds: string[];
    removedInvalidCount: number;
    failedWrites: { allocationId: string; courseCode: string; courseName: string; error: string }[];
    verifiedAllocations: SubjectAllocation[];
    cloudVerified: boolean;
  }>;
  onPublishImportedAllocations: (params: {
    targetAllocations: SubjectAllocation[];
    notes?: string;
  }) => Promise<{
    publishedCount: number;
    publishedAllocations: SubjectAllocation[];
    historyRecords: AllocationHistoryRecord[];
    skippedReasons: { courseCode: string; reason: string }[];
  }>;
  onReassignFacultyAllocation: (params: {
    allocation: SubjectAllocation;
    newFaculty: FacultyProfile | null;
    reason?: string;
  }) => Promise<{
    updatedAllocation: SubjectAllocation;
    historyRecord: AllocationHistoryRecord;
    previousFacultyLabel: string;
    newFacultyLabel: string;
  }>;
  onUnpublishAllocations: (params: {
    targetAllocations: SubjectAllocation[];
    notes?: string;
  }) => Promise<{
    unpublishedCount: number;
    unpublishedAllocations: SubjectAllocation[];
    historyRecords: AllocationHistoryRecord[];
    skippedReasons: { courseCode: string; reason: string }[];
  }>;
  onOpenFacultyMaster: () => void;
  onOpenCurriculum: () => void;
}

type StatusFilterKey =
  | 'all'
  | 'ready_to_publish'
  | 'published'
  | 'identity_review'
  | 'curriculum_mapping'
  | 'context_confirmation'
  | 'not_allocated';

interface InlineRowEdit {
  facultyProfileId?: string | null;
  subjectId?: string;
}

function isRowIdentityReviewRequired(a: SubjectAllocation): boolean {
  if (isPublishedActiveAllocation(a)) return false;
  if (a.matchStatus === 'not_allocated' || a.allocationStatus === 'not_allocated') return false;
  return a.matchStatus === 'review_no_exact_email_match' || !a.facultyProfileId;
}

function isRowNotAllocated(a: SubjectAllocation): boolean {
  if (isPublishedActiveAllocation(a)) return false;
  return (
    (a.matchStatus === 'not_allocated' || a.allocationStatus === 'not_allocated') &&
    !a.facultyProfileId
  );
}

function isRowCurriculumMappingRequired(a: SubjectAllocation, subjectIdSet: Set<string>): boolean {
  if (isPublishedActiveAllocation(a)) return false;
  return (
    a.curriculumMappingStatus === 'requires_curriculum_mapping' ||
    !a.subjectId ||
    !subjectIdSet.has(a.subjectId)
  );
}

function isRowContextConfirmationRequired(a: SubjectAllocation): boolean {
  if (isPublishedActiveAllocation(a)) return false;
  const hasComplete = Boolean(
    a.programme?.trim() &&
      a.regulation?.trim() &&
      a.academicYear?.trim() &&
      a.batch?.trim() &&
      a.semester
  );
  return a.academicContextStatus === 'requires_admin_confirmation' || !hasComplete;
}

function isRowReadyToPublish(
  a: SubjectAllocation,
  activeFacultyIdSet: Set<string>,
  subjectIdSet: Set<string>
): boolean {
  if (isPublishedActiveAllocation(a)) return false;
  if (!a.facultyProfileId || !activeFacultyIdSet.has(a.facultyProfileId)) return false;
  if (isRowCurriculumMappingRequired(a, subjectIdSet)) return false;
  if (isRowContextConfirmationRequired(a)) return false;
  return true;
}

function getRowPublishBlockReason(
  a: SubjectAllocation,
  facultyById: Map<string, FacultyProfile>,
  subjectIdSet: Set<string>,
  hasUnsavedEdit: boolean
): string | null {
  if (isPublishedActiveAllocation(a)) {
    return 'Already published';
  }
  if (hasUnsavedEdit) {
    return 'Contains unsaved inline changes — click Save Changes first';
  }
  if (!a.facultyProfileId) {
    return 'No faculty member assigned';
  }
  const prof = facultyById.get(a.facultyProfileId);
  if (!prof) {
    return 'Assigned faculty profile not found in Faculty Master';
  }
  if (!prof.active) {
    return `Assigned faculty (${prof.fullName}) is inactive in Faculty Master`;
  }
  if (!normalizeFacultyId(prof.facultyCode)) {
    return `Assigned faculty (${prof.fullName}) is missing a Faculty ID`;
  }
  if (isRowCurriculumMappingRequired(a, subjectIdSet)) {
    return 'Curriculum subject mapping required';
  }
  if (isRowContextConfirmationRequired(a)) {
    return 'Academic Context confirmation required';
  }
  return null;
}

export const ImportedAllotmentsPanel: React.FC<ImportedAllotmentsPanelProps> = ({
  user,
  batches,
  subjects,
  facultyProfiles,
  allocations,
  allocationDrafts,
  subjectMappings,
  onSaveAllocation,
  onSaveSubjectMapping,
  onCleanupAllocations,
  onPersistImportedAllocations,
  onPublishImportedAllocations,
  onReassignFacultyAllocation,
  onUnpublishAllocations,
  onOpenFacultyMaster,
  onOpenCurriculum,
}) => {
  const [search, setSearch] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [programmeFilter, setProgrammeFilter] = useState('');
  const [regulationFilter, setRegulationFilter] = useState('');
  const [academicYearFilter, setAcademicYearFilter] = useState('');
  const [batchFilter, setBatchFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilterKey>('all');

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [inlineEdits, setInlineEdits] = useState<Record<string, InlineRowEdit>>({});
  const [savingRowId, setSavingRowId] = useState<string | null>(null);
  const [savingAllEdits, setSavingAllEdits] = useState(false);
  const [publishingRowId, setPublishingRowId] = useState<string | null>(null);
  const [bulkPublishing, setBulkPublishing] = useState(false);
  const [bulkUnpublishing, setBulkUnpublishing] = useState(false);
  const [cleaningUp, setCleaningUp] = useState(false);

  // Reassign Faculty confirmation modal (works for BOTH published and unpublished valid Theory allocations)
  const [reassignModalAlloc, setReassignModalAlloc] = useState<SubjectAllocation | null>(null);
  const [reassignSelectedFacultyId, setReassignSelectedFacultyId] = useState('');
  const [reassignReason, setReassignReason] = useState('');
  const [savingReassign, setSavingReassign] = useState(false);

  // Bulk Publish & Bulk Unpublish confirmation modals
  const [bulkPublishModalOpen, setBulkPublishModalOpen] = useState(false);
  const [bulkPublishNote, setBulkPublishNote] = useState('');
  const [bulkUnpublishTargets, setBulkUnpublishTargets] = useState<SubjectAllocation[] | null>(null);
  const [bulkUnpublishNote, setBulkUnpublishNote] = useState('');

  // Institutional import / reconciliation workflow state
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [pendingPlan, setPendingPlan] = useState<{
    plan: PreparedAllotmentsBatchPlan;
    sourceLabel: string;
  } | null>(null);
  const [executingImport, setExecutingImport] = useState(false);
  const [reconciliationReport, setReconciliationReport] =
    useState<AllocationReconciliationReport | null>(null);
  const [lastAttemptedSampleRecord, setLastAttemptedSampleRecord] =
    useState<SubjectAllocation | null>(null);
  const [runningDiagnostic, setRunningDiagnostic] = useState(false);
  const [diagnosticReport, setDiagnosticReport] =
    useState<AdminAllocationDiagnosticReport | null>(null);

  // Context confirmation modal (single row or bulk selected rows)
  const [contextModalRowIds, setContextModalRowIds] = useState<string[] | null>(null);
  const [ctxProgramme, setCtxProgramme] = useState('');
  const [ctxRegulation, setCtxRegulation] = useState('');
  const [ctxAcademicYear, setCtxAcademicYear] = useState('');
  const [ctxBatch, setCtxBatch] = useState('');
  const [ctxNewBatch, setCtxNewBatch] = useState('');
  const [addingCtxBatch, setAddingCtxBatch] = useState(false);
  const [ctxSemester, setCtxSemester] = useState('');
  const [savingContext, setSavingContext] = useState(false);

  const [banner, setBanner] = useState<{
    type: 'success' | 'error' | 'info' | 'warning';
    message: string;
  } | null>(null);

  const activeFacultyProfiles = useMemo(
    () =>
      facultyProfiles
        .filter((f) => f.active)
        .sort((a, b) => a.fullName.localeCompare(b.fullName)),
    [facultyProfiles]
  );

  const activeFacultyIdSet = useMemo(
    () => new Set(activeFacultyProfiles.map((f) => f.id)),
    [activeFacultyProfiles]
  );

  const facultyById = useMemo(
    () => new Map(facultyProfiles.map((f) => [f.id, f])),
    [facultyProfiles]
  );

  const subjectById = useMemo(() => new Map(subjects.map((s) => [s.id, s])), [subjects]);

  // Eligible Theory curriculum subjects ONLY (Practical and Research Project strictly excluded)
  const sortedCurriculumSubjects = useMemo(
    () =>
      subjects
        .filter(isEligibleTheorySubject)
        .sort(
          (a, b) =>
            (b.published ? 1 : 0) - (a.published ? 1 : 0) ||
            a.code.localeCompare(b.code) ||
            a.name.localeCompare(b.name)
        ),
    [subjects]
  );

  const subjectIdSet = useMemo(
    () => new Set(sortedCurriculumSubjects.map((s) => s.id)),
    [sortedCurriculumSubjects]
  );

  // Audit persisted allocations for stale Practical / Research Project entries or auto-linkable Theory rows
  const existingAudit = useMemo(
    () =>
      auditPersistedAllocations({
        allocations,
        allocationDrafts,
        subjects,
        savedMappings: subjectMappings,
        adminUser: user,
      }),
    [allocations, allocationDrafts, subjects, subjectMappings, user]
  );

  // Active non-revoked eligible Theory allocations ordered cleanly by Course Code
  const visibleAllocations = useMemo(
    () =>
      allocations
        .filter(
          (a) =>
            a.allocationStatus !== 'revoked' &&
            classifyAllocationRecordEligibility(a, a.subjectId ? subjectById.get(a.subjectId) ?? null : null)
              .eligible
        )
        .sort((a, b) => (a.subjectCode || '').localeCompare(b.subjectCode || '')),
    [allocations, subjectById]
  );

  // Real summary KPIs computed strictly from persisted records
  const stats = useMemo(() => {
    let published = 0;
    let linkedUnpublished = 0;
    let readyToPublish = 0;
    let identityReview = 0;
    let curriculumMapping = 0;
    let contextConfirmation = 0;
    let notAllocated = 0;

    for (const a of visibleAllocations) {
      if (isPublishedActiveAllocation(a)) {
        published++;
        continue;
      }
      if (a.facultyProfileId) linkedUnpublished++;
      if (isRowReadyToPublish(a, activeFacultyIdSet, subjectIdSet)) readyToPublish++;
      if (isRowIdentityReviewRequired(a)) identityReview++;
      if (isRowCurriculumMappingRequired(a, subjectIdSet)) curriculumMapping++;
      if (isRowContextConfirmationRequired(a)) contextConfirmation++;
      if (isRowNotAllocated(a)) notAllocated++;
    }

    return {
      total: visibleAllocations.length,
      published,
      linkedUnpublished,
      readyToPublish,
      identityReview,
      curriculumMapping,
      contextConfirmation,
      notAllocated,
    };
  }, [visibleAllocations, activeFacultyIdSet, subjectIdSet]);

  // Dynamic filter dropdowns strictly from actual persisted records
  const filterOptions = useMemo(() => {
    const depts = new Set<string>();
    const progs = new Set<string>();
    const regs = new Set<string>();
    const ays = new Set<string>();
    const batchOpts = new Set<string>();
    const sems = new Set<number>();

    for (const a of visibleAllocations) {
      if (a.department?.trim()) depts.add(a.department.trim());
      if (a.programme?.trim()) progs.add(a.programme.trim());
      if (a.regulation?.trim()) regs.add(a.regulation.trim());
      if (a.academicYear?.trim()) ays.add(a.academicYear.trim());
      if (a.batch?.trim()) batchOpts.add(a.batch.trim());
      if (a.semester) sems.add(a.semester);
    }

    return {
      departments: Array.from(depts).sort((a, b) => a.localeCompare(b)),
      programmes: Array.from(progs).sort((a, b) => a.localeCompare(b)),
      regulations: Array.from(regs).sort((a, b) => a.localeCompare(b)),
      academicYears: Array.from(ays).sort((a, b) => b.localeCompare(a)),
      batches: Array.from(batchOpts).sort((a, b) => a.localeCompare(b)),
      semesters: Array.from(sems).sort((a, b) => a - b),
    };
  }, [visibleAllocations]);

  // Context modal real options from existing curriculum batches & subjects (never fabricated)
  const contextModalOptions = useMemo(() => {
    const progSet = new Set<string>();
    const regSet = new Set<string>();
    const aySet = new Set<string>();
    const batchSet = new Set<string>();
    const semSet = new Set<number>();

    for (const s of subjects) {
      if (s.programme?.trim()) progSet.add(s.programme.trim());
      if (!ctxProgramme || s.programme === ctxProgramme) {
        if (s.regulation?.trim()) regSet.add(s.regulation.trim());
      }
      if (
        (!ctxProgramme || s.programme === ctxProgramme) &&
        (!ctxRegulation || s.regulation === ctxRegulation)
      ) {
        if (s.academicYear?.trim()) aySet.add(s.academicYear.trim());
        if (s.semester) semSet.add(s.semester);
      }
    }
    for (const b of batches) {
      if (b.programme?.trim()) progSet.add(b.programme.trim());
      if (!ctxProgramme || b.programme === ctxProgramme) {
        if (b.regulation?.trim()) regSet.add(b.regulation.trim());
      }
      if (
        (!ctxProgramme || b.programme === ctxProgramme) &&
        (!ctxRegulation || b.regulation === ctxRegulation)
      ) {
        if (b.academicYear?.trim()) aySet.add(b.academicYear.trim());
      }
    }
    for (const a of allocations) {
      if (a.batch?.trim()) batchSet.add(a.batch.trim());
    }
    if (ctxBatch.trim()) batchSet.add(ctxBatch.trim());

    return {
      programmes: Array.from(progSet).sort((a, b) => a.localeCompare(b)),
      regulations: Array.from(regSet).sort((a, b) => a.localeCompare(b)),
      academicYears: Array.from(aySet).sort((a, b) => b.localeCompare(a)),
      batches: Array.from(batchSet).sort((a, b) => a.localeCompare(b)),
      semesters:
        semSet.size > 0 ? Array.from(semSet).sort((a, b) => a - b) : [1, 2, 3, 4, 5, 6, 7, 8],
    };
  }, [subjects, batches, allocations, ctxProgramme, ctxRegulation, ctxBatch]);

  const filteredAllocations = useMemo(() => {
    const q = search.trim().toLowerCase();
    return visibleAllocations.filter((a) => {
      if (departmentFilter && (a.department || '').trim() !== departmentFilter) return false;
      if (programmeFilter && (a.programme || '').trim() !== programmeFilter) return false;
      if (regulationFilter && (a.regulation || '').trim() !== regulationFilter) return false;
      if (academicYearFilter && (a.academicYear || '').trim() !== academicYearFilter) return false;
      if (batchFilter && (a.batch || '').trim() !== batchFilter) return false;
      if (semesterFilter && String(a.semester ?? '') !== semesterFilter) return false;

      if (statusFilter === 'published' && !isPublishedActiveAllocation(a)) return false;
      if (
        statusFilter === 'ready_to_publish' &&
        !isRowReadyToPublish(a, activeFacultyIdSet, subjectIdSet)
      ) {
        return false;
      }
      if (statusFilter === 'identity_review' && !isRowIdentityReviewRequired(a)) return false;
      if (
        statusFilter === 'curriculum_mapping' &&
        !isRowCurriculumMappingRequired(a, subjectIdSet)
      ) {
        return false;
      }
      if (statusFilter === 'context_confirmation' && !isRowContextConfirmationRequired(a)) {
        return false;
      }
      if (statusFilter === 'not_allocated' && !isRowNotAllocated(a)) return false;

      if (q) {
        const haystack = [
          a.subjectCode,
          a.subjectName,
          a.department,
          a.sourceSheet,
          a.facultyDisplayName,
          a.facultyCode,
          a.facultyEmail,
          a.sourceFacultyName,
          a.sourceFacultyEmail,
          a.programme,
          a.academicYear,
          a.batch,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [
    visibleAllocations,
    search,
    departmentFilter,
    programmeFilter,
    regulationFilter,
    academicYearFilter,
    batchFilter,
    semesterFilter,
    statusFilter,
    activeFacultyIdSet,
    subjectIdSet,
  ]);

  const hasActiveFilters = Boolean(
    search ||
      departmentFilter ||
      programmeFilter ||
      regulationFilter ||
      academicYearFilter ||
      batchFilter ||
      semesterFilter ||
      statusFilter !== 'all'
  );

  const handleClearFilters = () => {
    setSearch('');
    setDepartmentFilter('');
    setProgrammeFilter('');
    setRegulationFilter('');
    setAcademicYearFilter('');
    setBatchFilter('');
    setSemesterFilter('');
    setStatusFilter('all');
  };

  const handleRunExistingDataCleanup = async () => {
    setCleaningUp(true);
    setBanner(null);
    try {
      const res = await onCleanupAllocations();
      const parts: string[] = [];
      if (res.deletedCount > 0) {
        parts.push(`removed ${res.deletedCount} excluded Practical / Research Project record(s)`);
      }
      if (res.updatedTheoryCount > 0) {
        parts.push(`automatically linked ${res.updatedTheoryCount} Theory subject(s) to Academic Curriculum`);
      }
      if (res.cleanedDraftsCount > 0) {
        parts.push(`cleaned ${res.cleanedDraftsCount} allocation draft(s)`);
      }
      setBanner({
        type: 'success',
        message:
          parts.length > 0
            ? `Existing Faculty Allocation data reconciled: ${parts.join(', ')}. Academic Curriculum, Faculty Master, and valid Theory allocations were preserved intact.`
            : 'All persisted Faculty Allocation records are already clean and matched to Academic Curriculum.',
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message:
          err instanceof Error ? err.message : 'Unable to clean and reconcile allocation records.',
      });
    } finally {
      setCleaningUp(false);
    }
  };

  // Load staged institutional JSON and prepare the Theory-only persistence plan
  const handlePrepareInstitutionalImport = async () => {
    setLoadingPlan(true);
    setBanner(null);
    try {
      const bundle = await loadStagedImportFilesFromPublic();
      const preview = buildAllocationImportPreview(
        bundle.jsonData.faculty_allocations,
        bundle.jsonData.faculty_master,
        facultyProfiles,
        {},
        subjects,
        subjectMappings,
        allocations
      );
      const plan = prepareAllInstitutionalAllocationsForPersistence({
        allocationPreview: preview,
        facultyProfiles,
        subjects,
        existingAllocations: allocations,
        savedMappings: subjectMappings,
        adminUser: user,
        importBatchRef: EXPECTED_IMPORT_FILES.json,
      });
      setPendingPlan({
        plan,
        sourceLabel: `${bundle.loadedFrom}/${EXPECTED_IMPORT_FILES.json}`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to load staged institutional subject allotment files.',
      });
    } finally {
      setLoadingPlan(false);
    }
  };

  const handleConfirmInstitutionalImport = async () => {
    if (!pendingPlan) return;
    setExecutingImport(true);
    setBanner(null);
    setDiagnosticReport(null);
    const firstSample = pendingPlan.plan.recordsToWrite[0] ?? null;
    setLastAttemptedSampleRecord(firstSample);
    try {
      const writeResult = await onPersistImportedAllocations(
        pendingPlan.plan.recordsToWrite,
        pendingPlan.plan.invalidExistingAllocationIdsToDelete
      );
      const report = buildAllocationReconciliationReport({
        plan: pendingPlan.plan,
        persistedAllocations: writeResult.verifiedAllocations,
        failedWrites: writeResult.failedWrites,
        removedInvalidAllocationsCount: writeResult.removedInvalidCount,
        cloudVerified: writeResult.cloudVerified,
        importBatchRef: EXPECTED_IMPORT_FILES.json,
      });
      setReconciliationReport(report);
      setPendingPlan(null);
      const removedNote =
        report.removedInvalidAllocationsCount > 0
          ? ` Cleaned ${report.removedInvalidAllocationsCount} stale non-eligible record(s).`
          : '';
      setBanner({
        type: report.failedWritesCount > 0 ? 'warning' : 'success',
        message:
          report.failedWritesCount > 0
            ? `Reconciled ${report.verifiedPersistedCount} / ${report.eligibleTheoryRowsCount} eligible Theory subject allotments (${report.failedWritesCount} write error(s)).${removedNote}`
            : `Verified ${report.verifiedPersistedCount} / ${report.eligibleTheoryRowsCount} eligible Theory subject allotments (${report.automaticallyMatchedCount} auto-matched to Academic Curriculum, ${report.newAllocationsCreatedCount} new, ${report.existingAllocationsMatchedCount} existing matched).${removedNote} Unpublished records remain hidden from Faculty Portal until confirmed and published.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message:
          err instanceof Error ? err.message : 'Failed to persist institutional allotments.',
      });
    } finally {
      setExecutingImport(false);
    }
  };

  const handleRunLiveWriteDiagnostic = async () => {
    setRunningDiagnostic(true);
    try {
      const result = await runAdminAllocationWriteDiagnostic(user, lastAttemptedSampleRecord);
      setDiagnosticReport(result);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to execute Firestore write diagnostic.',
      });
    } finally {
      setRunningDiagnostic(false);
    }
  };

  // Inline faculty / curriculum subject editing per row
  const handleInlineFacultyChange = (alloc: SubjectAllocation, nextProfileId: string) => {
    setInlineEdits((prev) => ({
      ...prev,
      [alloc.id]: {
        ...prev[alloc.id],
        facultyProfileId: nextProfileId || null,
      },
    }));
  };

  const handleInlineSubjectChange = (alloc: SubjectAllocation, nextSubjectId: string) => {
    setInlineEdits((prev) => ({
      ...prev,
      [alloc.id]: {
        ...prev[alloc.id],
        subjectId: nextSubjectId,
      },
    }));
  };

  const handleSaveInlineRow = async (alloc: SubjectAllocation) => {
    const edit = inlineEdits[alloc.id];
    if (!edit) return;
    setSavingRowId(alloc.id);
    setBanner(null);
    try {
      const now = new Date().toISOString();
      const actor = (user.displayName || user.username || 'Admin').slice(0, 160);

      const nextProfileId =
        edit.facultyProfileId !== undefined
          ? edit.facultyProfileId
          : alloc.facultyProfileId ?? null;
      const profile = nextProfileId ? facultyById.get(nextProfileId) ?? null : null;

      const nextSubjectId =
        edit.subjectId !== undefined ? edit.subjectId : alloc.subjectId || '';
      const rawMappedSub = nextSubjectId ? subjectById.get(nextSubjectId) ?? null : null;
      if (rawMappedSub && !isEligibleTheorySubject(rawMappedSub)) {
        throw new Error(
          `${rawMappedSub.code} (${rawMappedSub.name}) is not an eligible Theory subject and cannot be mapped in Faculty Allocation.`
        );
      }
      const mappedSub = rawMappedSub;

      const canonicalCode = profile ? normalizeFacultyId(profile.facultyCode) : '';
      const nextProgramme = alloc.programme || mappedSub?.programme || undefined;
      const nextRegulation = alloc.regulation || mappedSub?.regulation || undefined;
      const nextAY = alloc.academicYear || mappedSub?.academicYear || '';
      const nextSem = alloc.semester ?? mappedSub?.semester;
      const nextYear = alloc.year ?? mappedSub?.year ?? (nextSem ? Math.ceil(nextSem / 2) : undefined);

      const hasCompleteContext = Boolean(
        nextProgramme && nextRegulation && nextAY && alloc.batch?.trim() && nextSem && mappedSub
      );

      const nextMatchStatus: SubjectAllocation['matchStatus'] = profile
        ? alloc.matchStatus === 'matched_by_exact_email' &&
          alloc.facultyProfileId === profile.id
          ? 'matched_by_exact_email'
          : 'admin_resolved'
        : alloc.matchStatus === 'review_no_exact_email_match'
        ? 'review_no_exact_email_match'
        : 'not_allocated';

      const updated: SubjectAllocation = {
        ...alloc,
        programme: nextProgramme,
        regulation: nextRegulation,
        academicYear: nextAY,
        semester: nextSem,
        year: nextYear,
        subjectId: mappedSub?.id || '',
        subjectCode: mappedSub?.code ? mappedSub.code.slice(0, 40) : alloc.subjectCode,
        subjectName: (mappedSub?.name || alloc.subjectName || alloc.subjectCode).slice(0, 260),
        credits: mappedSub?.credits ?? alloc.credits,
        facultyProfileId: profile?.id || undefined,
        facultyCode: canonicalCode || undefined,
        facultyUid: profile
          ? buildDeterministicFacultyUid(canonicalCode || profile.username, profile.authUid)
          : '',
        facultyEmail: profile ? profile.email.toLowerCase().slice(0, 254) : '',
        facultyUsername: canonicalCode || '',
        facultyDisplayName: profile ? profile.fullName.slice(0, 160) : undefined,
        approved: false,
        allocationStatus: profile ? 'draft' : 'not_allocated',
        matchStatus: nextMatchStatus,
        curriculumMappingStatus: mappedSub ? 'matched' : 'requires_curriculum_mapping',
        academicContextStatus:
          hasCompleteContext && alloc.academicContextStatus === 'verified'
            ? 'verified'
            : 'requires_admin_confirmation',
        updatedBy: actor,
        updatedAt: now,
      };

      const facultyChanged =
        (alloc.facultyProfileId || '') !== (profile?.id || '');

      // If faculty changed without subject mapping changes, route through reassignment audit helper
      if (facultyChanged && edit.subjectId === undefined) {
        await onReassignFacultyAllocation({
          allocation: alloc,
          newFaculty: profile,
        });
      } else {
        await onSaveAllocation(updated);
        if (facultyChanged) {
          await onReassignFacultyAllocation({
            allocation: updated,
            newFaculty: profile,
          });
        }
      }

      // Persist reusable subject mapping so future imports recognize this code automatically
      let savedReusableMapping = false;
      if (edit.subjectId && mappedSub) {
        const sourceCode = (alloc.importRowKey || alloc.subjectCode || '').trim();
        if (sourceCode) {
          const mapping = createCurriculumSubjectMapping({
            sourceCourseCode: sourceCode,
            subject: mappedSub,
            adminUser: user,
            context: {
              programme: nextProgramme,
              regulation: nextRegulation,
              academicYear: nextAY || undefined,
              semester: nextSem ?? null,
            },
            nowIso: now,
          });
          await onSaveSubjectMapping(mapping);
          savedReusableMapping = true;
        }
      }

      setInlineEdits((prev) => {
        const copy = { ...prev };
        delete copy[alloc.id];
        return copy;
      });
      setBanner({
        type: 'info',
        message: savedReusableMapping
          ? `Saved ${updated.subjectCode} and stored its curriculum mapping for automatic reuse in future imports. Record remains unpublished until context is confirmed and published.`
          : `Saved changes for ${updated.subjectCode}. Record remains unpublished until context is confirmed and published.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : `Failed to save ${alloc.subjectCode}.`,
      });
    } finally {
      setSavingRowId(null);
    }
  };

  const pendingEditIds = useMemo(() => Object.keys(inlineEdits), [inlineEdits]);

  const handleSaveAllInlineEdits = async () => {
    const idsToSave = Object.keys(inlineEdits);
    if (idsToSave.length === 0) return;
    setSavingAllEdits(true);
    setBanner(null);
    let savedCount = 0;
    const errors: string[] = [];
    try {
      for (const id of idsToSave) {
        const alloc = visibleAllocations.find((a) => a.id === id);
        if (!alloc) continue;
        try {
          await handleSaveInlineRow(alloc);
          savedCount++;
        } catch (err) {
          errors.push(
            `${alloc.subjectCode}: ${err instanceof Error ? err.message : 'Save failed'}`
          );
        }
      }
      setBanner({
        type: errors.length > 0 ? 'warning' : 'success',
        message:
          errors.length > 0
            ? `Saved ${savedCount} allocation change(s) with ${errors.length} error(s): ${errors[0]}`
            : `Saved ${savedCount} pending allocation change(s).`,
      });
    } finally {
      setSavingAllEdits(false);
    }
  };

  // Explicit Change Faculty reassignment modal (available for EVERY valid Theory allocation: published & unpublished)
  const openReassignModal = (alloc: SubjectAllocation) => {
    setReassignModalAlloc(alloc);
    setReassignSelectedFacultyId(alloc.facultyProfileId || '');
    setReassignReason('');
    setBanner(null);
  };

  const handleConfirmReassign = async () => {
    if (!reassignModalAlloc) return;
    const targetProfile = reassignSelectedFacultyId
      ? facultyById.get(reassignSelectedFacultyId) ?? null
      : null;

    if (isPublishedActiveAllocation(reassignModalAlloc) && !targetProfile) {
      setBanner({
        type: 'error',
        message:
          'A published allocation must remain assigned to an active faculty member. Use Unpublish if you wish to revoke access.',
      });
      return;
    }

    setSavingReassign(true);
    setBanner(null);
    try {
      const res = await onReassignFacultyAllocation({
        allocation: reassignModalAlloc,
        newFaculty: targetProfile,
        reason: reassignReason,
      });
      // Clear any stale inline edit for this row
      setInlineEdits((prev) => {
        if (!prev[reassignModalAlloc.id]) return prev;
        const copy = { ...prev };
        delete copy[reassignModalAlloc.id];
        return copy;
      });
      const wasPublished = isPublishedActiveAllocation(reassignModalAlloc);
      setReassignModalAlloc(null);
      setReassignReason('');
      setBanner({
        type: 'success',
        message: wasPublished
          ? `Reassigned published allocation ${reassignModalAlloc.subjectCode} from ${res.previousFacultyLabel} to ${res.newFacultyLabel}. Faculty Portal access updated immediately and previous assignment recorded in Allocation History.`
          : `Reassigned ${reassignModalAlloc.subjectCode} from ${res.previousFacultyLabel} to ${res.newFacultyLabel}. Previous assignment recorded in Allocation History.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : `Failed to reassign faculty for ${reassignModalAlloc.subjectCode}.`,
      });
    } finally {
      setSavingReassign(false);
    }
  };

  // Context confirmation modal openers
  const openContextModal = (rowIds: string[]) => {
    const first = allocations.find((a) => a.id === rowIds[0]);
    setContextModalRowIds(rowIds);
    setCtxProgramme(first?.programme || '');
    setCtxRegulation(first?.regulation || '');
    setCtxAcademicYear(first?.academicYear || '');
    setCtxBatch(first?.batch || '');
    setCtxSemester(first?.semester ? String(first.semester) : '');
    setAddingCtxBatch(false);
    setCtxNewBatch('');
    setBanner(null);
  };

  const handleSaveContextConfirmation = async () => {
    if (!contextModalRowIds || contextModalRowIds.length === 0) return;
    const prog = ctxProgramme.trim();
    const reg = ctxRegulation.trim();
    const ay = ctxAcademicYear.trim();
    const batch = ctxBatch.trim();
    const sem = Number(ctxSemester);

    if (!prog || !reg || !ay || !batch || !Number.isInteger(sem) || sem < 1 || sem > 16) {
      setBanner({
        type: 'error',
        message:
          'Select Programme, Regulation, Academic Year, Batch, and Semester to confirm Academic Context.',
      });
      return;
    }

    setSavingContext(true);
    setBanner(null);
    try {
      const now = new Date().toISOString();
      const actor = (user.displayName || user.username || 'Admin').slice(0, 160);
      const contextKey = buildAllocationContextKey({
        programme: prog,
        regulation: reg,
        academicYear: ay,
        batch,
        semester: sem,
      });

      const targetRows = allocations.filter(
        (a) => contextModalRowIds.includes(a.id) && !isPublishedActiveAllocation(a)
      );
      const updatedRecords: SubjectAllocation[] = targetRows.map((a) => ({
        ...a,
        contextKey,
        programme: prog,
        regulation: reg,
        academicYear: ay,
        batch,
        semester: sem,
        year: Math.ceil(sem / 2),
        academicContextStatus: 'verified',
        allocationStatus: a.facultyProfileId ? 'draft' : a.allocationStatus || 'not_allocated',
        updatedBy: actor,
        updatedAt: now,
      }));

      const res = await onPersistImportedAllocations(updatedRecords);
      setContextModalRowIds(null);
      setSelectedIds(new Set());
      setBanner({
        type: res.failedWrites.length > 0 ? 'warning' : 'success',
        message:
          res.failedWrites.length > 0
            ? `Confirmed academic context for ${res.writtenIds.length} record(s), with ${res.failedWrites.length} error(s).`
            : `Confirmed Academic Context (${prog} · ${reg} · AY ${ay} · ${batch} · Sem ${sem}) for ${res.writtenIds.length} allotment record(s). Ready rows can now be published.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to save academic context.',
      });
    } finally {
      setSavingContext(false);
    }
  };

  // Explicit single-row publish
  const handlePublishSingleRow = async (alloc: SubjectAllocation) => {
    setPublishingRowId(alloc.id);
    setBanner(null);
    try {
      const result = await onPublishImportedAllocations({
        targetAllocations: [alloc],
      });
      if (result.publishedCount > 0) {
        setBanner({
          type: 'success',
          message: `Published ${alloc.subjectCode} (${alloc.facultyDisplayName} – ${alloc.facultyCode}). Faculty Portal access is now active for this subject.`,
        });
      } else {
        const reason =
          result.skippedReasons[0]?.reason || 'Allotment is missing required verification fields.';
        setBanner({ type: 'error', message: `Cannot publish ${alloc.subjectCode}: ${reason}` });
      }
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : `Failed to publish ${alloc.subjectCode}.`,
      });
    } finally {
      setPublishingRowId(null);
    }
  };

  // Breakdown of currently selected rows for Bulk Publish and Bulk Unpublish confirmation summaries
  const selectedRowsAnalysis = useMemo(() => {
    const selectedRows = visibleAllocations.filter((a) => selectedIds.has(a.id));
    const readyToPublish: SubjectAllocation[] = [];
    const blockedForPublish: { alloc: SubjectAllocation; reason: string }[] = [];
    const publishedRows: SubjectAllocation[] = [];
    const unpublishedRows: SubjectAllocation[] = [];

    for (const row of selectedRows) {
      if (isPublishedActiveAllocation(row)) {
        publishedRows.push(row);
        blockedForPublish.push({ alloc: row, reason: 'Already published' });
      } else {
        unpublishedRows.push(row);
        const blockReason = getRowPublishBlockReason(
          row,
          facultyById,
          subjectIdSet,
          Boolean(inlineEdits[row.id])
        );
        if (blockReason) {
          blockedForPublish.push({ alloc: row, reason: blockReason });
        } else {
          readyToPublish.push(row);
        }
      }
    }

    return {
      selectedRows,
      readyToPublish,
      blockedForPublish,
      publishedRows,
      unpublishedRows,
    };
  }, [visibleAllocations, selectedIds, facultyById, subjectIdSet, inlineEdits]);

  // Explicit bulk publish (confirmed via summary modal)
  const handleConfirmBulkPublish = async () => {
    const eligibleTargets = selectedRowsAnalysis.readyToPublish;
    if (eligibleTargets.length === 0) return;

    setBulkPublishing(true);
    setBanner(null);
    try {
      const result = await onPublishImportedAllocations({
        targetAllocations: eligibleTargets,
        notes: bulkPublishNote.trim() || undefined,
      });
      // Clear processed row IDs from selection while preserving any skipped/unprocessed rows
      const processedIds = new Set(eligibleTargets.map((r) => r.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of processedIds) next.delete(id);
        return next;
      });
      setBulkPublishModalOpen(false);
      setBulkPublishNote('');

      const skippedTotal =
        selectedRowsAnalysis.blockedForPublish.filter(
          (b) => !isPublishedActiveAllocation(b.alloc)
        ).length + result.skippedReasons.length;
      if (result.publishedCount > 0) {
        const skippedNote =
          skippedTotal > 0
            ? ` ${skippedTotal} incomplete/blocked selection(s) were skipped and remain selected for review.`
            : '';
        setBanner({
          type: skippedTotal > 0 ? 'warning' : 'success',
          message: `Published ${result.publishedCount} subject allocation(s) to Faculty Portal.${skippedNote}`,
        });
      } else {
        setBanner({
          type: 'error',
          message: `No selected rows were ready to publish. ${
            result.skippedReasons[0]?.reason ||
            'Ensure Faculty Master link, Curriculum mapping, and Academic Context are confirmed.'
          }`,
        });
      }
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Bulk publish failed.',
      });
    } finally {
      setBulkPublishing(false);
    }
  };

  // Explicit bulk or single unpublish (confirmed via summary modal)
  const handleConfirmBulkUnpublish = async () => {
    if (!bulkUnpublishTargets || bulkUnpublishTargets.length === 0) return;
    const publishedTargets = bulkUnpublishTargets.filter(isPublishedActiveAllocation);
    if (publishedTargets.length === 0) return;

    setBulkUnpublishing(true);
    setBanner(null);
    try {
      const result = await onUnpublishAllocations({
        targetAllocations: publishedTargets,
        notes: bulkUnpublishNote.trim() || undefined,
      });
      const processedIds = new Set(publishedTargets.map((r) => r.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of processedIds) next.delete(id);
        return next;
      });
      setBulkUnpublishTargets(null);
      setBulkUnpublishNote('');
      setBanner({
        type: 'success',
        message: `Unpublished ${result.unpublishedCount} subject allocation(s). Faculty Portal access has been revoked until re-published, and the action has been recorded in Allocation History.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to unpublish selected allocations.',
      });
    } finally {
      setBulkUnpublishing(false);
    }
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // ALL visible eligible Theory rows (published and unpublished) are selectable for bulk actions
  const selectableFilteredIds = useMemo(
    () => filteredAllocations.map((a) => a.id),
    [filteredAllocations]
  );

  const allFilteredSelected =
    selectableFilteredIds.length > 0 &&
    selectableFilteredIds.every((id) => selectedIds.has(id));

  const handleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of selectableFilteredIds) next.add(id);
      return next;
    });
  };

  const handleDeselectAll = () => {
    setSelectedIds(new Set());
  };

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of selectableFilteredIds) next.delete(id);
        return next;
      });
    } else {
      handleSelectAllFiltered();
    }
  };

  return (
    <div className="space-y-4">
      {/* Feedback Banner */}
      {banner && (
        <div
          className={`rounded-2xl px-4 py-3 flex items-center justify-between gap-3 border text-[13px] ${
            banner.type === 'success'
              ? 'bg-emerald-50/90 border-emerald-200 text-emerald-900'
              : banner.type === 'error'
              ? 'bg-rose-50/90 border-rose-200 text-rose-900'
              : banner.type === 'warning'
              ? 'bg-amber-50/90 border-amber-200 text-amber-900'
              : 'bg-blue-50/90 border-blue-200 text-[#172554]'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0">
            {banner.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
            ) : banner.type === 'warning' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
            ) : (
              <CheckCircle2
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  banner.type === 'success' ? 'text-emerald-600' : 'text-[#3975E8]'
                }`}
              />
            )}
            <span className="font-medium leading-snug">{banner.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="p-1 rounded-lg hover:bg-white/60 transition shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Institutional Allotment Import & Sync Header */}
      <div className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-[#3975E8]" />
            <h3 className="text-[14.5px] font-semibold text-[#172554]">
              Institutional Theory Subject Allotments &amp; Review Register
            </h3>
          </div>
          <p className="text-[12.5px] text-[#64748B] leading-relaxed">
            Automatically matches eligible Theory subjects to Academic Curriculum and keeps
            unpublished records hidden from Faculty Portal until published.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handlePrepareInstitutionalImport()}
            disabled={loadingPlan}
            className="glass-btn-primary px-4 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            {loadingPlan ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>
              {loadingPlan
                ? 'Inspecting Institutional Allotments…'
                : stats.total === 0
                ? 'Import Theory Subject Allotments'
                : 'Reconcile Institutional Allotments'}
            </span>
          </button>
        </div>
      </div>

      {/* Existing Persisted Data Audit & Cleanup Banner */}
      {existingAudit.hasIssues && (
        <div className="rounded-2xl bg-amber-50/90 border border-amber-200/90 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[12.5px] text-amber-950">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-semibold">
                Existing Persisted Allocation Cleanup Available
              </p>
              <p className="text-[12px] text-amber-900 leading-relaxed">
                Detected{' '}
                {existingAudit.invalidPracticalAllocations.length > 0 && (
                  <>
                    <strong>{existingAudit.invalidPracticalAllocations.length}</strong> Practical
                    subject record(s)
                    {existingAudit.invalidResearchProjectAllocations.length > 0 ||
                    existingAudit.autoLinkedTheoryUpdates.length > 0
                      ? ', '
                      : ''}
                  </>
                )}
                {existingAudit.invalidResearchProjectAllocations.length > 0 && (
                  <>
                    <strong>{existingAudit.invalidResearchProjectAllocations.length}</strong>{' '}
                    Research Project record(s)
                    {existingAudit.autoLinkedTheoryUpdates.length > 0 ? ', and ' : ''}
                  </>
                )}
                {existingAudit.autoLinkedTheoryUpdates.length > 0 && (
                  <>
                    <strong>{existingAudit.autoLinkedTheoryUpdates.length}</strong> Theory
                    allocation(s) ready for automatic Academic Curriculum linking
                  </>
                )}
                {existingAudit.cleanedDrafts.length > 0 && (
                  <>
                    {' '}
                    (plus <strong>{existingAudit.cleanedDrafts.length}</strong> draft(s) containing
                    non-theory entries)
                  </>
                )}
                . Cleanup removes only invalid Practical / Research Project allocations while
                preserving Academic Curriculum, Faculty Master, and all valid Theory allocations.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleRunExistingDataCleanup()}
            disabled={cleaningUp}
            className="glass-btn-primary px-3.5 py-2 rounded-xl text-[12px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${cleaningUp ? 'animate-spin' : ''}`} />
            <span>{cleaningUp ? 'Cleaning & Reconciling…' : 'Clean & Reconcile Now'}</span>
          </button>
        </div>
      )}

      {/* Verified Database Reconciliation Report (after import execution) */}
      {reconciliationReport && (
        <div className="glass-panel rounded-2xl p-5 border border-emerald-200/80 bg-emerald-50/40 space-y-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
              <div>
                <h4 className="text-[14px] font-semibold text-[#172554]">
                  Database Reconciliation Report — {reconciliationReport.importBatchRef}
                </h4>
                <p className="text-[12px] text-[#475569] mt-0.5">
                  {reconciliationReport.cloudVerified
                    ? 'Verified directly against live Firestore /allocations records.'
                    : 'Verified against persisted local IndexedDB allocation records (queued for cloud sync).'}{' '}
                  Faculty Master and Academic Curriculum records were preserved untouched.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setReconciliationReport(null)}
              className="p-1 rounded-lg hover:bg-white/70 text-[#64748B]"
              aria-label="Close reconciliation report"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
            <div className="glass-subsurface rounded-xl p-3">
              <p className="text-[11px] font-medium text-[#64748B]">Total Rows Processed</p>
              <p className="text-lg font-bold font-mono-num text-[#172554] mt-0.5">
                {reconciliationReport.totalSourceRows}
              </p>
            </div>
            <div className="glass-subsurface rounded-xl p-3">
              <p className="text-[11px] font-medium text-[#64748B]">Auto-Matched Theory</p>
              <p className="text-lg font-bold font-mono-num text-emerald-700 mt-0.5">
                {reconciliationReport.automaticallyMatchedCount} /{' '}
                {reconciliationReport.eligibleTheoryRowsCount}
              </p>
            </div>
            <div className="glass-subsurface rounded-xl p-3">
              <p className="text-[11px] font-medium text-[#64748B]">New / Existing Matched</p>
              <p className="text-lg font-bold font-mono-num text-[#3975E8] mt-0.5">
                {reconciliationReport.newAllocationsCreatedCount} /{' '}
                {reconciliationReport.existingAllocationsMatchedCount}
              </p>
            </div>
            <div className="glass-subsurface rounded-xl p-3">
              <p className="text-[11px] font-medium text-[#64748B]">
                Linked / Review / Unassigned
              </p>
              <p className="text-lg font-bold font-mono-num text-amber-700 mt-0.5">
                {reconciliationReport.successfullyLinkedCount} /{' '}
                {reconciliationReport.facultyIdentityReviewRequiredCount} /{' '}
                {reconciliationReport.notAllocatedCount}
              </p>
            </div>
            <div className="glass-subsurface rounded-xl p-3">
              <p className="text-[11px] font-medium text-[#64748B]">
                Unmatched / Context / Failed
              </p>
              <p className="text-lg font-bold font-mono-num text-[#172554] mt-0.5">
                {reconciliationReport.curriculumMappingRequiredCount} /{' '}
                {reconciliationReport.academicContextConfirmationRequiredCount} /{' '}
                <span
                  className={
                    reconciliationReport.failedWritesCount > 0
                      ? 'text-rose-700'
                      : 'text-emerald-700'
                  }
                >
                  {reconciliationReport.failedWritesCount}
                </span>
              </p>
            </div>
          </div>

          {reconciliationReport.failedWrites.length > 0 && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 space-y-2.5 text-xs text-rose-900">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold">
                  Failed Firestore Writes ({reconciliationReport.failedWrites.length}):
                </p>
                <button
                  type="button"
                  onClick={() => void handleRunLiveWriteDiagnostic()}
                  disabled={runningDiagnostic}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white border border-rose-300 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-60 transition cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${runningDiagnostic ? 'animate-spin' : ''}`} />
                  {runningDiagnostic ? 'Running Live Diagnostic...' : 'Run Live Write Diagnostic'}
                </button>
              </div>
              <ul className="list-disc pl-4 space-y-0.5">
                {reconciliationReport.failedWrites.slice(0, 10).map((fw) => (
                  <li key={fw.allocationId}>
                    <strong>{fw.courseCode}</strong> ({fw.courseName}): {fw.error}
                  </li>
                ))}
              </ul>
              {diagnosticReport && (
                <div className="mt-2 rounded-lg bg-white border border-rose-200 p-2.5 space-y-2 text-[11px] text-[#172554]">
                  <p className="font-semibold text-rose-800">
                    Verdict: {diagnosticReport.verdict}
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 font-mono text-[10.5px] bg-slate-50 rounded p-2 border border-slate-200">
                    <span>uid: {diagnosticReport.identity.uid || 'null'}</span>
                    <span>email: {diagnosticReport.identity.email || 'null'}</span>
                    <span>
                      email_verified claim: {String(diagnosticReport.identity.emailVerifiedClaim)}
                    </span>
                    <span>
                      bootstrap match: {String(diagnosticReport.identity.emailMatchesBootstrap)}
                    </span>
                    <span>project: {diagnosticReport.identity.projectId}</span>
                    <span>database: {diagnosticReport.identity.databaseId}</span>
                    <span>
                      app role/provider: {diagnosticReport.identity.appRole}/
                      {diagnosticReport.identity.appAuthProvider}
                    </span>
                    <span>
                      cleanup: {diagnosticReport.cleanedUp ? 'verified' : 'failed'} (
                      {diagnosticReport.cleanupDetail})
                    </span>
                  </div>
                  <ul className="space-y-1">
                    {diagnosticReport.probes.map((p, idx) => (
                      <li key={idx} className="flex items-start gap-1.5">
                        <span
                          className={`font-semibold ${
                            p.passed ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          [{p.passed ? 'PASS' : 'FAIL'}]
                        </span>
                        <span>
                          <strong>{p.step}</strong> ({p.path}) — <code>{p.code}</code>: {p.detail}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Real Persisted Summary Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
        <button
          type="button"
          onClick={() => setStatusFilter('all')}
          className={`glass-panel rounded-2xl p-3 text-left transition cursor-pointer ${
            statusFilter === 'all' ? 'ring-2 ring-[#3975E8]/45' : 'hover:bg-white/70'
          }`}
        >
          <p className="text-[11px] font-medium text-[#64748B]">Total Allotments</p>
          <p className="text-xl font-bold font-mono-num text-[#172554] mt-0.5">{stats.total}</p>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('published')}
          className={`glass-panel rounded-2xl p-3 text-left transition cursor-pointer ${
            statusFilter === 'published' ? 'ring-2 ring-emerald-500/45' : 'hover:bg-white/70'
          }`}
        >
          <p className="text-[11px] font-medium text-[#64748B]">Published Active</p>
          <p className="text-xl font-bold font-mono-num text-emerald-700 mt-0.5">
            {stats.published}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('ready_to_publish')}
          className={`glass-panel rounded-2xl p-3 text-left transition cursor-pointer ${
            statusFilter === 'ready_to_publish'
              ? 'ring-2 ring-[#3975E8]/45'
              : 'hover:bg-white/70'
          }`}
        >
          <p className="text-[11px] font-medium text-[#64748B]">Ready to Publish</p>
          <p className="text-xl font-bold font-mono-num text-[#3975E8] mt-0.5">
            {stats.readyToPublish}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('identity_review')}
          className={`glass-panel rounded-2xl p-3 text-left transition cursor-pointer ${
            statusFilter === 'identity_review' ? 'ring-2 ring-amber-500/45' : 'hover:bg-white/70'
          }`}
        >
          <p className="text-[11px] font-medium text-[#64748B]">Identity Review</p>
          <p className="text-xl font-bold font-mono-num text-amber-700 mt-0.5">
            {stats.identityReview}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('curriculum_mapping')}
          className={`glass-panel rounded-2xl p-3 text-left transition cursor-pointer ${
            statusFilter === 'curriculum_mapping'
              ? 'ring-2 ring-indigo-500/45'
              : 'hover:bg-white/70'
          }`}
        >
          <p className="text-[11px] font-medium text-[#64748B]">Curriculum Mapping</p>
          <p className="text-xl font-bold font-mono-num text-indigo-700 mt-0.5">
            {stats.curriculumMapping}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('context_confirmation')}
          className={`glass-panel rounded-2xl p-3 text-left transition cursor-pointer ${
            statusFilter === 'context_confirmation'
              ? 'ring-2 ring-violet-500/45'
              : 'hover:bg-white/70'
          }`}
        >
          <p className="text-[11px] font-medium text-[#64748B]">Context Pending</p>
          <p className="text-xl font-bold font-mono-num text-violet-700 mt-0.5">
            {stats.contextConfirmation}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('not_allocated')}
          className={`glass-panel rounded-2xl p-3 text-left transition cursor-pointer ${
            statusFilter === 'not_allocated' ? 'ring-2 ring-slate-400/50' : 'hover:bg-white/70'
          }`}
        >
          <p className="text-[11px] font-medium text-[#64748B]">Not Allocated</p>
          <p className="text-xl font-bold font-mono-num text-[#64748B] mt-0.5">
            {stats.notAllocated}
          </p>
        </button>
      </div>

      {/* Filters & Bulk Actions Bar */}
      <div className="glass-panel rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search course code, subject name, faculty name, ID, email…"
              className="glass-input w-full rounded-xl pl-8 pr-3 py-2 text-[12.5px] text-[#172554]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              className="glass-input px-3 py-2 rounded-xl text-[12px] text-[#172554]"
              aria-label="Filter by Department"
            >
              <option value="">All Departments</option>
              {filterOptions.departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilterKey)}
              className="glass-input px-3 py-2 rounded-xl text-[12px] text-[#172554]"
              aria-label="Filter by Status"
            >
              <option value="all">All Statuses ({stats.total})</option>
              <option value="published">Published Active ({stats.published})</option>
              <option value="ready_to_publish">Ready to Publish ({stats.readyToPublish})</option>
              <option value="identity_review">
                Faculty Identity Review ({stats.identityReview})
              </option>
              <option value="curriculum_mapping">
                Curriculum Mapping Required ({stats.curriculumMapping})
              </option>
              <option value="context_confirmation">
                Academic Context Confirmation ({stats.contextConfirmation})
              </option>
              <option value="not_allocated">Not Allocated ({stats.notAllocated})</option>
            </select>

            {filterOptions.programmes.length > 0 && (
              <select
                value={programmeFilter}
                onChange={(e) => setProgrammeFilter(e.target.value)}
                className="glass-input px-3 py-2 rounded-xl text-[12px] text-[#172554]"
                aria-label="Filter by Programme"
              >
                <option value="">All Programmes</option>
                {filterOptions.programmes.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            )}

            {filterOptions.regulations.length > 0 && (
              <select
                value={regulationFilter}
                onChange={(e) => setRegulationFilter(e.target.value)}
                className="glass-input px-3 py-2 rounded-xl text-[12px] text-[#172554]"
                aria-label="Filter by Regulation"
              >
                <option value="">All Regulations</option>
                {filterOptions.regulations.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            )}

            {filterOptions.academicYears.length > 0 && (
              <select
                value={academicYearFilter}
                onChange={(e) => setAcademicYearFilter(e.target.value)}
                className="glass-input px-3 py-2 rounded-xl text-[12px] text-[#172554]"
                aria-label="Filter by Academic Year"
              >
                <option value="">All Academic Years</option>
                {filterOptions.academicYears.map((ay) => (
                  <option key={ay} value={ay}>
                    AY {ay}
                  </option>
                ))}
              </select>
            )}

            {filterOptions.batches.length > 0 && (
              <select
                value={batchFilter}
                onChange={(e) => setBatchFilter(e.target.value)}
                className="glass-input px-3 py-2 rounded-xl text-[12px] text-[#172554]"
                aria-label="Filter by Batch"
              >
                <option value="">All Batches</option>
                {filterOptions.batches.map((b) => (
                  <option key={b} value={b}>
                    Batch {b}
                  </option>
                ))}
              </select>
            )}

            {filterOptions.semesters.length > 0 && (
              <select
                value={semesterFilter}
                onChange={(e) => setSemesterFilter(e.target.value)}
                className="glass-input px-3 py-2 rounded-xl text-[12px] text-[#172554]"
                aria-label="Filter by Semester"
              >
                <option value="">All Semesters</option>
                {filterOptions.semesters.map((s) => (
                  <option key={s} value={String(s)}>
                    Sem {s}
                  </option>
                ))}
              </select>
            )}

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleClearFilters}
                className="text-[12px] font-semibold text-[#3975E8] hover:underline px-1 cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Empty State or Sticky Bulk Action Bar + Full Allotments Table */}
      {visibleAllocations.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl icon-glass-blue flex items-center justify-center mx-auto">
            <Database className="w-6 h-6 text-[#3975E8]" />
          </div>
          <h3 className="text-[15.5px] font-semibold text-[#172554]">
            No Eligible Theory Subject Allotments Persisted Yet
          </h3>
          <p className="text-[13px] text-[#64748B] max-w-lg mx-auto leading-relaxed">
            Faculty Master currently has{' '}
            <strong className="text-[#172554]">{facultyProfiles.length}</strong> profile(s). Import
            institutional Theory subject allotments from{' '}
            <span className="font-mono text-[12px] text-[#172554]">
              ExamSuite_Faculty_Import_Data.json
            </span>{' '}
            with automatic Academic Curriculum matching.
          </p>
          <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => void handlePrepareInstitutionalImport()}
              disabled={loadingPlan}
              className="glass-btn-primary px-4 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Import Theory Subject Allotments</span>
            </button>
            {facultyProfiles.length === 0 && (
              <button
                type="button"
                onClick={onOpenFacultyMaster}
                className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Users className="w-3.5 h-3.5 text-[#3975E8]" />
                <span>Open Faculty Master</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {/* Sticky Bulk Action Bar — Remains visible while scrolling through allocations */}
          <div className="sticky top-3 z-20 glass-panel-strong rounded-2xl px-4 py-3 border border-white/90 shadow-[0_12px_30px_-10px_rgba(23,37,84,0.18)] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleSelectAllFiltered}
                disabled={selectableFilteredIds.length === 0 || allFilteredSelected}
                className="glass-btn px-3 py-1.5 rounded-xl text-[12px] font-semibold text-[#172554] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <CheckSquare className="w-3.5 h-3.5 text-[#3975E8]" />
                <span>Select All ({selectableFilteredIds.length})</span>
              </button>

              <button
                type="button"
                onClick={handleDeselectAll}
                disabled={selectedIds.size === 0}
                className="glass-btn px-3 py-1.5 rounded-xl text-[12px] font-medium text-[#475569] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                <Square className="w-3.5 h-3.5" />
                <span>Deselect All</span>
              </button>

              <div className="h-5 w-px bg-slate-300/70 hidden sm:block" aria-hidden="true" />

              <div className="text-[12.5px] tabular-nums text-[#172554] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-semibold">
                  {selectedIds.size} selected
                </span>
                {selectedIds.size > 0 && (
                  <span className="text-[11.5px] text-[#64748B]">
                    ({selectedRowsAnalysis.readyToPublish.length} ready to publish
                    {selectedRowsAnalysis.publishedRows.length > 0
                      ? ` · ${selectedRowsAnalysis.publishedRows.length} published`
                      : ''}
                    )
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {pendingEditIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleSaveAllInlineEdits()}
                  disabled={savingAllEdits}
                  className="glass-btn px-3.5 py-1.5 rounded-xl text-[12px] font-semibold text-[#172554] border-[#3975E8]/40 bg-blue-50/75 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5 text-[#3975E8]" />
                  <span>
                    {savingAllEdits
                      ? 'Saving Changes…'
                      : `Save Changes (${pendingEditIds.length})`}
                  </span>
                </button>
              )}

              {selectedRowsAnalysis.unpublishedRows.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    openContextModal(selectedRowsAnalysis.unpublishedRows.map((r) => r.id))
                  }
                  className="glass-btn px-3 py-1.5 rounded-xl text-[12px] font-semibold text-[#172554] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Calendar className="w-3.5 h-3.5 text-[#3975E8]" />
                  <span>Assign Context</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setBulkPublishNote('');
                  setBulkPublishModalOpen(true);
                }}
                disabled={bulkPublishing || selectedRowsAnalysis.unpublishedRows.length === 0}
                className="glass-btn-primary px-3.5 py-1.5 rounded-xl text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                title={
                  selectedRowsAnalysis.unpublishedRows.length === 0
                    ? 'Select one or more unpublished allocations to publish'
                    : 'Review and publish selected eligible allocations'
                }
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {bulkPublishing
                    ? 'Publishing…'
                    : `Publish Selected (${selectedRowsAnalysis.readyToPublish.length})`}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setBulkUnpublishNote('');
                  setBulkUnpublishTargets(selectedRowsAnalysis.selectedRows);
                }}
                disabled={bulkUnpublishing || selectedRowsAnalysis.publishedRows.length === 0}
                className="glass-btn px-3.5 py-1.5 rounded-xl text-[12px] font-semibold text-amber-800 hover:bg-amber-50/80 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                title={
                  selectedRowsAnalysis.publishedRows.length === 0
                    ? 'Select one or more published allocations to unpublish'
                    : 'Unpublish selected published allocations'
                }
              >
                <EyeOff className="w-3.5 h-3.5" />
                <span>
                  {bulkUnpublishing
                    ? 'Unpublishing…'
                    : `Unpublish Selected (${selectedRowsAnalysis.publishedRows.length})`}
                </span>
              </button>
            </div>
          </div>

          <div className="glass-panel rounded-2xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200/70 bg-white/45 flex items-center justify-between text-[12px] text-[#64748B]">
              <span>
                Showing <strong className="text-[#172554]">{filteredAllocations.length}</strong> of{' '}
                <strong className="text-[#172554]">{visibleAllocations.length}</strong> persisted
                Theory subject allotments
              </span>
              <span className="hidden sm:inline">
                Every Theory allocation supports faculty reassignment with audit tracking
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/70 bg-white/60 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                    <th className="py-3 px-3 w-9">
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={toggleSelectAllFiltered}
                        disabled={selectableFilteredIds.length === 0}
                        className="rounded border-slate-300 cursor-pointer"
                        aria-label="Select all visible allotments"
                      />
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">Course Code</th>
                    <th className="py-3 px-3 min-w-[220px]">Subject Name &amp; Curriculum</th>
                    <th className="py-3 px-3 whitespace-nowrap">Department</th>
                    <th className="py-3 px-3 min-w-[265px]">Assigned Faculty &amp; Official Email</th>
                    <th className="py-3 px-3 min-w-[175px]">Academic Context</th>
                    <th className="py-3 px-3 whitespace-nowrap">Allocation &amp; Review Status</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/60 text-[12.5px]">
                  {filteredAllocations.map((alloc) => {
                    const published = isPublishedActiveAllocation(alloc);
                    const edit = inlineEdits[alloc.id];
                    const hasEdit = Boolean(edit);
                    const effectiveFacultyId =
                      edit?.facultyProfileId !== undefined
                        ? edit.facultyProfileId || ''
                        : alloc.facultyProfileId || '';
                    const effectiveSubjectId =
                      edit?.subjectId !== undefined ? edit.subjectId : alloc.subjectId || '';
                    const linkedProfile = effectiveFacultyId
                      ? facultyById.get(effectiveFacultyId) ?? null
                      : null;
                    const linkedSubject = effectiveSubjectId
                      ? subjectById.get(effectiveSubjectId) ?? null
                      : null;

                    const needsIdentityReview = !published && isRowIdentityReviewRequired(alloc);
                    const needsCurriculum =
                      !published && isRowCurriculumMappingRequired(alloc, subjectIdSet);
                    const needsContext = !published && isRowContextConfirmationRequired(alloc);
                    const notAlloc = !published && isRowNotAllocated(alloc);
                    const readyToPub =
                      !published &&
                      !hasEdit &&
                      isRowReadyToPublish(alloc, activeFacultyIdSet, subjectIdSet);

                    const rowBg = published
                      ? 'bg-emerald-50/25 hover:bg-emerald-50/45'
                      : needsIdentityReview
                      ? 'bg-amber-50/35 hover:bg-amber-50/55'
                      : 'hover:bg-white/60';

                    return (
                      <tr key={alloc.id} className={`transition ${rowBg}`}>
                        <td className="py-3 px-3 align-top">
                          <input
                            type="checkbox"
                            checked={selectedIds.has(alloc.id)}
                            onChange={() => toggleSelectRow(alloc.id)}
                            className="rounded border-slate-300 mt-0.5 cursor-pointer"
                            aria-label={`Select ${alloc.subjectCode}`}
                          />
                        </td>

                      {/* Course Code */}
                      <td className="py-3 px-3 align-top whitespace-nowrap">
                        <span className="font-mono-num font-semibold text-[#172554]">
                          {alloc.subjectCode}
                        </span>
                        {alloc.sourceSheet && (
                          <p className="text-[10.5px] text-[#64748B] mt-0.5">
                            Sheet: {alloc.sourceSheet}
                          </p>
                        )}
                      </td>

                      {/* Subject Name & Curriculum Mapping */}
                      <td className="py-3 px-3 align-top">
                        <p className="font-medium text-[#172554] leading-snug">
                          {linkedSubject?.name || alloc.subjectName || alloc.subjectCode}
                        </p>
                        {linkedSubject ? (
                          <p className="text-[11px] text-emerald-700 font-medium mt-0.5">
                            Automatically matched · {linkedSubject.code} · {linkedSubject.programme}{' '}
                            · Sem {linkedSubject.semester} · {linkedSubject.credits} Cr
                          </p>
                        ) : !published ? (
                          <div className="mt-1.5 space-y-1">
                            <p className="text-[11px] font-semibold text-indigo-700">
                              Requires Curriculum Entry or Manual Mapping
                            </p>
                            {sortedCurriculumSubjects.length > 0 ? (
                              <>
                                <select
                                  value={effectiveSubjectId}
                                  onChange={(e) =>
                                    handleInlineSubjectChange(alloc, e.target.value)
                                  }
                                  className="glass-input w-full px-2 py-1 rounded-lg text-[11.5px] text-[#172554]"
                                  aria-label={`Map curriculum subject for ${alloc.subjectCode}`}
                                >
                                  <option value="">
                                    — Map to Existing Theory Curriculum Subject —
                                  </option>
                                  {sortedCurriculumSubjects.map((s) => (
                                    <option key={s.id} value={s.id}>
                                      {s.code} — {s.name} ({s.programme} · {s.regulation} · AY{' '}
                                      {s.academicYear} · Sem {s.semester})
                                    </option>
                                  ))}
                                </select>
                                <p className="text-[10.5px] text-[#64748B]">
                                  Saving a mapping stores it permanently for automatic reuse in
                                  future imports.
                                </p>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={onOpenCurriculum}
                                className="text-[11px] font-semibold text-[#3975E8] hover:underline inline-flex items-center gap-1 cursor-pointer"
                              >
                                <BookOpen className="w-3 h-3" />
                                <span>Add Theory subject in Academic Curriculum first</span>
                              </button>
                            )}
                          </div>
                        ) : null}
                      </td>

                      {/* Department */}
                      <td className="py-3 px-3 align-top text-[#172554]/90 whitespace-nowrap">
                        {alloc.department || alloc.sourceSheet || '—'}
                      </td>

                      {/* Assigned Faculty & Official Email */}
                      <td className="py-3 px-3 align-top">
                        {published ? (
                          <div className="space-y-1">
                            <div>
                              <p className="font-semibold text-[#172554]">
                                {formatFacultyDisplayWithId(
                                  alloc.facultyDisplayName,
                                  alloc.facultyCode,
                                  alloc.facultyUsername
                                )}
                              </p>
                              <p className="text-[11px] text-[#64748B]">
                                {alloc.facultyEmail || '—'}
                              </p>
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <SearchableFacultySelect
                              facultyProfiles={facultyProfiles}
                              value={effectiveFacultyId}
                              onChange={(nextId) => handleInlineFacultyChange(alloc, nextId)}
                              placeholder={
                                needsIdentityReview
                                  ? '— Select Faculty to Resolve —'
                                  : '— Not Allocated —'
                              }
                              clearLabel="— Not Allocated —"
                              allowClear
                              compact
                              ariaLabel={`Assign faculty for ${alloc.subjectCode}`}
                              triggerClassName={
                                needsIdentityReview
                                  ? 'border-amber-300 bg-white/95'
                                  : linkedProfile
                                  ? 'border-emerald-200/80'
                                  : ''
                              }
                            />

                            {linkedProfile ? (
                              <p className="text-[11px] text-[#64748B] truncate">
                                ID:{' '}
                                <span className="font-mono-num font-semibold text-[#172554]">
                                  {linkedProfile.facultyCode}
                                </span>{' '}
                                · {linkedProfile.email}
                              </p>
                            ) : alloc.sourceFacultyName || alloc.sourceFacultyEmail ? (
                              <p className="text-[11px] text-amber-800">
                                Source: {alloc.sourceFacultyName || '—'} (
                                {alloc.sourceFacultyEmail || 'no email'})
                              </p>
                            ) : (
                              <p className="text-[11px] text-[#64748B]">
                                Preserved as Not Allocated
                              </p>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Academic Context */}
                      <td className="py-3 px-3 align-top">
                        {alloc.programme || alloc.academicYear || alloc.batch || alloc.semester ? (
                          <div className="space-y-0.5">
                            <p className="text-[12px] font-medium text-[#172554]">
                              {[alloc.programme, alloc.regulation].filter(Boolean).join(' · ') ||
                                'Programme pending'}
                            </p>
                            <p className="text-[11px] text-[#64748B] tabular-nums">
                              {[
                                alloc.academicYear ? `AY ${alloc.academicYear}` : null,
                                alloc.batch ? `Batch ${alloc.batch}` : null,
                                alloc.semester ? `Sem ${alloc.semester}` : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                            {needsContext && (
                              <button
                                type="button"
                                onClick={() => openContextModal([alloc.id])}
                                className="text-[11px] font-semibold text-violet-700 hover:underline cursor-pointer"
                              >
                                Confirm Context
                              </button>
                            )}
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <p className="text-[11.5px] font-semibold text-violet-700">
                              Requires Admin Confirmation
                            </p>
                            {!published && (
                              <button
                                type="button"
                                onClick={() => openContextModal([alloc.id])}
                                className="glass-btn px-2 py-1 rounded-lg text-[11px] font-semibold text-[#3975E8] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Calendar className="w-3 h-3" />
                                <span>Set Context</span>
                              </button>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Allocation & Review Status */}
                      <td className="py-3 px-3 align-top whitespace-nowrap space-y-1">
                        {published ? (
                          <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-emerald-700">
                            <span className="w-2 h-2 rounded-full bg-emerald-500" />
                            <span>Published</span>
                          </div>
                        ) : notAlloc ? (
                          <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#64748B]">
                            <span className="w-2 h-2 rounded-full bg-slate-400" />
                            <span>Not Allocated</span>
                          </div>
                        ) : readyToPub ? (
                          <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#3975E8]">
                            <span className="w-2 h-2 rounded-full bg-[#3975E8]" />
                            <span>Ready to Publish</span>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-amber-700">
                            <span className="w-2 h-2 rounded-full bg-amber-500" />
                            <span>Imported Draft</span>
                          </div>
                        )}

                        {!published && (
                          <div className="space-y-0.5 text-[11px]">
                            {needsIdentityReview && (
                              <p className="text-amber-800 font-medium">Identity Review Required</p>
                            )}
                            {needsCurriculum && (
                              <p className="text-indigo-700 font-medium">
                                Curriculum Mapping Required
                              </p>
                            )}
                            {needsContext && (
                              <p className="text-violet-700 font-medium">Context Confirmation</p>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="py-3 px-3 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openReassignModal(alloc)}
                            className="glass-btn px-2.5 py-1.5 rounded-lg text-[11.5px] font-semibold text-[#172554] inline-flex items-center gap-1 cursor-pointer hover:border-[#3975E8]/45"
                            title={
                              published
                                ? 'Reassign published subject to another active faculty member'
                                : 'Change or assign faculty member with confirmation'
                            }
                          >
                            <UserCog className="w-3 h-3 text-[#3975E8]" />
                            <span>Change Faculty</span>
                          </button>

                          {published ? (
                            <button
                              type="button"
                              onClick={() => {
                                setBulkUnpublishNote('');
                                setBulkUnpublishTargets([alloc]);
                              }}
                              className="glass-btn px-2.5 py-1.5 rounded-lg text-[11.5px] font-semibold text-amber-800 hover:bg-amber-50/80 inline-flex items-center gap-1 cursor-pointer"
                              title="Unpublish allocation and revoke Faculty Portal access"
                            >
                              <EyeOff className="w-3 h-3" />
                              <span>Unpublish</span>
                            </button>
                          ) : (
                            <>
                              {hasEdit && (
                                <button
                                  type="button"
                                  onClick={() => void handleSaveInlineRow(alloc)}
                                  disabled={savingRowId === alloc.id}
                                  className="glass-btn px-2.5 py-1.5 rounded-lg text-[11.5px] font-semibold text-[#172554] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Save className="w-3 h-3 text-[#3975E8]" />
                                  <span>{savingRowId === alloc.id ? 'Saving…' : 'Save'}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handlePublishSingleRow(alloc)}
                                disabled={!readyToPub || publishingRowId === alloc.id}
                                title={
                                  readyToPub
                                    ? 'Publish allocation and activate Faculty Portal access'
                                    : 'Confirm Faculty, Curriculum Subject, and Academic Context before publishing'
                                }
                                className={`px-2.5 py-1.5 rounded-lg text-[11.5px] font-semibold inline-flex items-center gap-1 transition ${
                                  readyToPub
                                    ? 'glass-btn-primary cursor-pointer'
                                    : 'glass-btn text-[#94A3B8] opacity-60 cursor-not-allowed'
                                }`}
                              >
                                <Send className="w-3 h-3" />
                                <span>
                                  {publishingRowId === alloc.id ? 'Publishing…' : 'Publish'}
                                </span>
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {filteredAllocations.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-[13px] text-[#64748B]">
                      No persisted subject allotments match the current search or filter criteria.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
        </div>
      )}

      {/* Confirmation Modal: Persist All 110 Institutional Subject Allotments */}
      {pendingPlan && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel-strong rounded-3xl w-full max-w-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-white/80 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
                  <Database className="w-4 h-4 text-[#3975E8]" />
                </div>
                <div>
                  <h3 className="text-[15.5px] font-semibold text-[#172554]">
                    Import &amp; Reconcile Institutional Subject Allotments
                  </h3>
                  <p className="text-[12px] text-[#64748B] truncate">{pendingPlan.sourceLabel}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingPlan(null)}
                disabled={executingImport}
                className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="glass-subsurface rounded-2xl p-4 space-y-2 text-[12.5px]">
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Total rows processed</span>
                  <span className="font-mono-num font-bold text-[#172554]">
                    {pendingPlan.plan.totalSourceRows}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Automatically matched theory subjects</span>
                  <span className="font-mono-num font-semibold text-emerald-700">
                    {pendingPlan.plan.automaticallyMatchedCount} /{' '}
                    {pendingPlan.plan.eligibleTheoryRowsCount}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Unmatched theory subjects (requires curriculum entry)</span>
                  <span className="font-mono-num font-semibold text-indigo-700">
                    {pendingPlan.plan.curriculumMappingRequiredCount}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Allocations awaiting confirmation</span>
                  <span className="font-mono-num font-semibold text-violet-700">
                    {pendingPlan.plan.academicContextConfirmationRequiredCount}
                  </span>
                </div>
                <div className="border-t border-slate-200/70 my-1.5 pt-1.5 space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-[#64748B]">New Theory records to create</span>
                    <span className="font-mono-num font-semibold text-[#3975E8]">
                      {pendingPlan.plan.newToCreateCount}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#64748B]">Existing Theory records matched / to update</span>
                    <span className="font-mono-num font-semibold text-[#172554]">
                      {pendingPlan.plan.existingUnchangedCount +
                        pendingPlan.plan.alreadyPublishedMatchedCount}{' '}
                      / {pendingPlan.plan.existingToUpdateCount}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#64748B]">Linked via Faculty ID / Identity Review / Not Allocated</span>
                    <span className="font-mono-num font-semibold text-[#172554]">
                      {pendingPlan.plan.successfullyLinkedCount} /{' '}
                      {pendingPlan.plan.facultyIdentityReviewRequiredCount} /{' '}
                      {pendingPlan.plan.notAllocatedCount}
                    </span>
                  </div>
                  {pendingPlan.plan.invalidExistingAllocationIdsToDelete.length > 0 && (
                    <div className="flex justify-between">
                      <span className="text-amber-800 font-medium">
                        Stale non-eligible records to remove
                      </span>
                      <span className="font-mono-num font-semibold text-amber-800">
                        {pendingPlan.plan.invalidExistingAllocationIdsToDelete.length}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPendingPlan(null)}
                  disabled={executingImport}
                  className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmInstitutionalImport()}
                  disabled={executingImport}
                  className="glass-btn-primary px-5 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>
                    {executingImport
                      ? 'Writing & Verifying in Firestore…'
                      : pendingPlan.plan.recordsToWrite.length > 0 ||
                        pendingPlan.plan.invalidExistingAllocationIdsToDelete.length > 0
                      ? `Persist ${pendingPlan.plan.recordsToWrite.length} Theory Allotment(s)`
                      : 'Reconcile Against Firestore'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Assign & Confirm Academic Context (Single or Bulk) */}
      {contextModalRowIds && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel-strong rounded-3xl w-full max-w-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-white/80 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
                  <Filter className="w-4 h-4 text-[#3975E8]" />
                </div>
                <div>
                  <h3 className="text-[15.5px] font-semibold text-[#172554]">
                    Confirm Academic Context
                  </h3>
                  <p className="text-[12px] text-[#64748B]">
                    Applies to {contextModalRowIds.length} selected allotment record
                    {contextModalRowIds.length === 1 ? '' : 's'} (remains unpublished until
                    published)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setContextModalRowIds(null)}
                disabled={savingContext}
                className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {contextModalOptions.programmes.length === 0 ? (
                <div className="rounded-2xl bg-amber-50/90 border border-amber-200 p-4 text-[12.5px] text-amber-900 space-y-2">
                  <p className="font-semibold">No Published Curriculum Context Found</p>
                  <p>
                    Upload and publish your programme curriculum in Academic Curriculum first so
                    academic context values are sourced strictly from official curriculum records.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setContextModalRowIds(null);
                      onOpenCurriculum();
                    }}
                    className="glass-btn-primary px-3.5 py-1.5 rounded-xl text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Open Academic Curriculum</span>
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">
                      Programme
                    </label>
                    <select
                      value={ctxProgramme}
                      onChange={(e) => {
                        setCtxProgramme(e.target.value);
                        setCtxRegulation('');
                        setCtxAcademicYear('');
                      }}
                      className="glass-input w-full px-3 py-2 rounded-xl text-[12.5px]"
                    >
                      <option value="">Select Programme</option>
                      {contextModalOptions.programmes.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">
                      Regulation
                    </label>
                    <select
                      value={ctxRegulation}
                      onChange={(e) => {
                        setCtxRegulation(e.target.value);
                        setCtxAcademicYear('');
                      }}
                      disabled={!ctxProgramme}
                      className="glass-input w-full px-3 py-2 rounded-xl text-[12.5px] disabled:opacity-55"
                    >
                      <option value="">Select Regulation</option>
                      {contextModalOptions.regulations.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">
                      Academic Year
                    </label>
                    <select
                      value={ctxAcademicYear}
                      onChange={(e) => setCtxAcademicYear(e.target.value)}
                      disabled={!ctxRegulation}
                      className="glass-input w-full px-3 py-2 rounded-xl text-[12.5px] disabled:opacity-55"
                    >
                      <option value="">Select Academic Year</option>
                      {contextModalOptions.academicYears.map((ay) => (
                        <option key={ay} value={ay}>
                          {ay}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11.5px] font-semibold text-[#475569]">Batch</label>
                      {!addingCtxBatch && (
                        <button
                          type="button"
                          onClick={() => setAddingCtxBatch(true)}
                          className="text-[11px] font-semibold text-[#3975E8] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>New Batch</span>
                        </button>
                      )}
                    </div>
                    {addingCtxBatch ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={ctxNewBatch}
                          onChange={(e) => setCtxNewBatch(e.target.value)}
                          placeholder="e.g. 2026-2030"
                          className="glass-input w-full px-2.5 py-2 rounded-xl text-[12px]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (ctxNewBatch.trim()) {
                              setCtxBatch(ctxNewBatch.trim());
                              setAddingCtxBatch(false);
                              setCtxNewBatch('');
                            }
                          }}
                          className="glass-btn-primary px-2.5 py-2 rounded-xl text-[11.5px] font-semibold shrink-0 cursor-pointer"
                        >
                          Set
                        </button>
                      </div>
                    ) : (
                      <select
                        value={ctxBatch}
                        onChange={(e) => {
                          if (e.target.value === '__ADD_NEW__') setAddingCtxBatch(true);
                          else setCtxBatch(e.target.value);
                        }}
                        className="glass-input w-full px-3 py-2 rounded-xl text-[12.5px]"
                      >
                        <option value="">Select Batch</option>
                        {contextModalOptions.batches.map((b) => (
                          <option key={b} value={b}>
                            {b}
                          </option>
                        ))}
                        <option value="__ADD_NEW__">+ Add New Batch…</option>
                      </select>
                    )}
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">
                      Semester
                    </label>
                    <select
                      value={ctxSemester}
                      onChange={(e) => setCtxSemester(e.target.value)}
                      className="glass-input w-full px-3 py-2 rounded-xl text-[12.5px]"
                    >
                      <option value="">Select Semester</option>
                      {contextModalOptions.semesters.map((s) => (
                        <option key={s} value={String(s)}>
                          Semester {s} (Year {Math.ceil(s / 2)})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setContextModalRowIds(null)}
                  disabled={savingContext}
                  className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveContextConfirmation()}
                  disabled={
                    savingContext ||
                    !ctxProgramme ||
                    !ctxRegulation ||
                    !ctxAcademicYear ||
                    !ctxBatch ||
                    !ctxSemester
                  }
                  className="glass-btn-primary px-5 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingContext ? 'Saving Context…' : 'Confirm & Save Context'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Change / Reassign Faculty (Available for Every Published & Unpublished Theory Allocation) */}
      {reassignModalAlloc && (() => {
        const isPub = isPublishedActiveAllocation(reassignModalAlloc);
        const currentFacultyLabel =
          reassignModalAlloc.facultyProfileId ||
          reassignModalAlloc.facultyDisplayName ||
          reassignModalAlloc.facultyCode
            ? formatFacultyDisplayWithId(
                reassignModalAlloc.facultyDisplayName,
                reassignModalAlloc.facultyCode,
                reassignModalAlloc.facultyUsername
              )
            : 'Not Allocated';
        const selectedTarget = reassignSelectedFacultyId
          ? facultyById.get(reassignSelectedFacultyId) ?? null
          : null;
        const targetLabel = selectedTarget
          ? formatFacultyDisplayWithId(
              selectedTarget.fullName,
              selectedTarget.facultyCode,
              selectedTarget.username
            )
          : 'Not Allocated';
        const isUnchanged =
          (reassignModalAlloc.facultyProfileId || '') === (reassignSelectedFacultyId || '');
        const invalidSelection =
          isUnchanged ||
          (isPub && !selectedTarget) ||
          Boolean(selectedTarget && !selectedTarget.active);

        return (
          <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="glass-panel-strong rounded-3xl w-full max-w-lg overflow-hidden">
              <div className="px-6 py-4 border-b border-white/80 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
                    <UserCog className="w-4 h-4 text-[#3975E8]" />
                  </div>
                  <div>
                    <h3 className="text-[15.5px] font-semibold text-[#172554]">
                      Change Assigned Faculty
                    </h3>
                    <p className="text-[12px] text-[#64748B]">
                      {reassignModalAlloc.subjectCode} —{' '}
                      {reassignModalAlloc.subjectName || reassignModalAlloc.subjectCode}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setReassignModalAlloc(null)}
                  disabled={savingReassign}
                  className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-6 space-y-4">
                <div className="glass-subsurface rounded-2xl p-3.5 space-y-1.5 text-[12.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#64748B]">Allocation Status</span>
                    <span
                      className={`font-semibold ${
                        isPub ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {isPub ? 'Published (Active in Faculty Portal)' : 'Unpublished Draft'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#64748B]">Academic Context</span>
                    <span className="font-medium text-[#172554] text-right">
                      {[
                        reassignModalAlloc.programme,
                        reassignModalAlloc.regulation,
                        reassignModalAlloc.academicYear
                          ? `AY ${reassignModalAlloc.academicYear}`
                          : null,
                        reassignModalAlloc.batch ? `Batch ${reassignModalAlloc.batch}` : null,
                        reassignModalAlloc.semester
                          ? `Sem ${reassignModalAlloc.semester}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Context Pending'}
                    </span>
                  </div>
                  <div className="flex items-start justify-between gap-2 pt-1 border-t border-slate-200/70">
                    <span className="text-[#64748B]">Currently Assigned</span>
                    <div className="text-right">
                      <p className="font-semibold text-[#172554]">{currentFacultyLabel}</p>
                      {reassignModalAlloc.facultyEmail && (
                        <p className="text-[11px] text-[#64748B]">
                          {reassignModalAlloc.facultyEmail}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-[12px] font-semibold text-[#172554] mb-1.5">
                    Select Eligible Active Faculty
                  </label>
                  <SearchableFacultySelect
                    facultyProfiles={facultyProfiles}
                    value={reassignSelectedFacultyId}
                    onChange={setReassignSelectedFacultyId}
                    placeholder="— Search & Select Faculty —"
                    allowClear={!isPub}
                    clearLabel="— Not Allocated —"
                    ariaLabel={`Select new faculty for ${reassignModalAlloc.subjectCode}`}
                  />
                  {selectedTarget && (
                    <p className="text-[11.5px] text-[#64748B] mt-1">
                      Official Email:{' '}
                      <span className="font-medium text-[#172554]">{selectedTarget.email}</span>
                    </p>
                  )}
                </div>

                {!isUnchanged && (
                  <div
                    className={`rounded-2xl p-3.5 text-[12px] space-y-1.5 border ${
                      isPub
                        ? 'bg-amber-50/90 border-amber-200 text-amber-950'
                        : 'bg-blue-50/85 border-blue-200 text-[#172554]'
                    }`}
                  >
                    <p className="font-semibold">
                      Reassignment Summary: {currentFacultyLabel} → {targetLabel}
                    </p>
                    <p className="leading-relaxed opacity-90">
                      {isPub
                        ? 'Confirming updates this existing allocation record in-place, immediately activates Faculty Portal access for the new faculty, removes access for the previous faculty for newly assigned work while preserving historical records intact, and logs the previous assignment in Allocation History.'
                        : 'Confirming updates this existing allocation record in-place without creating duplicate records and logs the previous assignment in Allocation History.'}
                    </p>
                  </div>
                )}

                <div>
                  <label className="block text-[12px] font-semibold text-[#172554] mb-1">
                    Reassignment Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={reassignReason}
                    onChange={(e) => setReassignReason(e.target.value)}
                    placeholder="e.g., Workload adjustment or mid-semester handover…"
                    className="glass-input w-full rounded-xl px-3 py-2 text-[12.5px]"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setReassignModalAlloc(null)}
                    disabled={savingReassign}
                    className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleConfirmReassign()}
                    disabled={savingReassign || invalidSelection}
                    className="glass-btn-primary px-5 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>{savingReassign ? 'Saving Reassignment…' : 'Confirm Reassignment'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal: Bulk Publish Confirmation Summary */}
      {bulkPublishModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel-strong rounded-3xl w-full max-w-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-white/80 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
                  <Send className="w-4 h-4 text-[#3975E8]" />
                </div>
                <div>
                  <h3 className="text-[15.5px] font-semibold text-[#172554]">
                    Confirm Bulk Publish Allocations
                  </h3>
                  <p className="text-[12px] text-[#64748B]">
                    Review eligible and blocked records before activating Faculty Portal access
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setBulkPublishModalOpen(false)}
                disabled={bulkPublishing}
                className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="glass-subsurface rounded-xl p-3">
                  <p className="text-[11px] font-medium text-[#64748B]">Total Selected</p>
                  <p className="text-lg font-bold font-mono-num text-[#172554]">
                    {selectedRowsAnalysis.selectedRows.length}
                  </p>
                </div>
                <div className="glass-subsurface rounded-xl p-3">
                  <p className="text-[11px] font-medium text-emerald-700">Ready to Publish</p>
                  <p className="text-lg font-bold font-mono-num text-emerald-700">
                    {selectedRowsAnalysis.readyToPublish.length}
                  </p>
                </div>
                <div className="glass-subsurface rounded-xl p-3">
                  <p className="text-[11px] font-medium text-amber-700">Skipped / Blocked</p>
                  <p className="text-lg font-bold font-mono-num text-amber-700">
                    {selectedRowsAnalysis.blockedForPublish.length}
                  </p>
                </div>
              </div>

              {selectedRowsAnalysis.readyToPublish.length > 0 && (
                <div className="rounded-2xl bg-emerald-50/75 border border-emerald-200/80 p-3.5 space-y-1.5 max-h-40 overflow-y-auto">
                  <p className="text-[12px] font-semibold text-emerald-900">
                    Will Be Published Immediately ({selectedRowsAnalysis.readyToPublish.length}):
                  </p>
                  <ul className="space-y-1 text-[12px] text-emerald-950">
                    {selectedRowsAnalysis.readyToPublish.map((r) => (
                      <li key={r.id} className="flex items-center justify-between gap-2">
                        <span className="font-semibold font-mono-num shrink-0">
                          {r.subjectCode}
                        </span>
                        <span className="truncate flex-1 text-emerald-900">
                          {r.subjectName || r.subjectCode}
                        </span>
                        <span className="text-emerald-800 shrink-0">
                          {formatFacultyDisplayWithId(
                            r.facultyDisplayName,
                            r.facultyCode,
                            r.facultyUsername
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {selectedRowsAnalysis.blockedForPublish.length > 0 && (
                <div className="rounded-2xl bg-amber-50/85 border border-amber-200 p-3.5 space-y-1.5 max-h-40 overflow-y-auto">
                  <p className="text-[12px] font-semibold text-amber-950">
                    Will Be Skipped ({selectedRowsAnalysis.blockedForPublish.length}):
                  </p>
                  <ul className="space-y-1 text-[11.5px] text-amber-900">
                    {selectedRowsAnalysis.blockedForPublish.map(({ alloc, reason }) => (
                      <li key={alloc.id}>
                        <span className="font-semibold font-mono-num">{alloc.subjectCode}</span> —{' '}
                        {reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <label className="block text-[12px] font-semibold text-[#172554] mb-1">
                  Publication Note (Optional)
                </label>
                <input
                  type="text"
                  value={bulkPublishNote}
                  onChange={(e) => setBulkPublishNote(e.target.value)}
                  placeholder="Optional committee reference or batch publication note…"
                  className="glass-input w-full rounded-xl px-3 py-2 text-[12.5px]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setBulkPublishModalOpen(false)}
                  disabled={bulkPublishing}
                  className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmBulkPublish()}
                  disabled={bulkPublishing || selectedRowsAnalysis.readyToPublish.length === 0}
                  className="glass-btn-primary px-5 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {bulkPublishing
                      ? 'Publishing…'
                      : `Confirm & Publish (${selectedRowsAnalysis.readyToPublish.length})`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Bulk / Single Unpublish Confirmation Summary */}
      {bulkUnpublishTargets && (() => {
        const eligiblePublished = bulkUnpublishTargets.filter(isPublishedActiveAllocation);
        const skippedUnpub = bulkUnpublishTargets.filter((r) => !isPublishedActiveAllocation(r));

        return (
          <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="glass-panel-strong rounded-3xl w-full max-w-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-white/80 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-amber-100/80 border border-amber-200 flex items-center justify-center shrink-0">
                    <EyeOff className="w-4 h-4 text-amber-700" />
                  </div>
                  <div>
                    <h3 className="text-[15.5px] font-semibold text-[#172554]">
                      Confirm Unpublish Allocation{eligiblePublished.length === 1 ? '' : 's'}
                    </h3>
                    <p className="text-[12px] text-[#64748B]">
                      Reverts published allocation(s) to draft and pauses Faculty Portal access
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setBulkUnpublishTargets(null)}
                  disabled={bulkUnpublishing}
                  className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-6 space-y-4">
                <div className="rounded-2xl bg-amber-50/90 border border-amber-200 p-3.5 text-[12px] text-amber-950 leading-relaxed">
                  Unpublishing immediately removes active Faculty Portal access for{' '}
                  <strong>{eligiblePublished.length}</strong> published allocation(s) until
                  re-published. Existing allocation details, Question Bank items, and historical
                  submissions remain preserved, and this action is recorded in Allocation History.
                </div>

                {eligiblePublished.length > 0 && (
                  <div className="glass-subsurface rounded-2xl p-3.5 space-y-1.5 max-h-40 overflow-y-auto">
                    <p className="text-[12px] font-semibold text-[#172554]">
                      Published Allocations to Unpublish ({eligiblePublished.length}):
                    </p>
                    <ul className="space-y-1 text-[12px] text-[#172554]">
                      {eligiblePublished.map((r) => (
                        <li key={r.id} className="flex items-center justify-between gap-2">
                          <span className="font-semibold font-mono-num shrink-0">
                            {r.subjectCode}
                          </span>
                          <span className="truncate flex-1 text-[#475569]">
                            {r.subjectName || r.subjectCode}
                          </span>
                          <span className="text-[#172554] shrink-0">
                            {formatFacultyDisplayWithId(
                              r.facultyDisplayName,
                              r.facultyCode,
                              r.facultyUsername
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {skippedUnpub.length > 0 && (
                  <p className="text-[12px] text-[#64748B]">
                    {skippedUnpub.length} selected row(s) are already unpublished and will be
                    skipped.
                  </p>
                )}

                <div>
                  <label className="block text-[12px] font-semibold text-[#172554] mb-1">
                    Reason / Audit Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={bulkUnpublishNote}
                    onChange={(e) => setBulkUnpublishNote(e.target.value)}
                    placeholder="Optional note for unpublishing…"
                    className="glass-input w-full rounded-xl px-3 py-2 text-[12.5px]"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setBulkUnpublishTargets(null)}
                    disabled={bulkUnpublishing}
                    className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleConfirmBulkUnpublish()}
                    disabled={bulkUnpublishing || eligiblePublished.length === 0}
                    className="px-5 py-2 rounded-xl text-[12.5px] font-semibold bg-amber-600 hover:bg-amber-700 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                    <span>
                      {bulkUnpublishing
                        ? 'Unpublishing…'
                        : `Confirm & Unpublish (${eligiblePublished.length})`}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
