import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  Eye,
  EyeOff,
  FileSpreadsheet,
  History,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { toRomanNumeral } from '../rules/pci2026';
import {
  buildDeterministicFacultyUid,
  buildFacultyWiseAllocationSummaries,
  buildWorkingAllocationEntriesWithExisting,
  computeCarryForwardSuggestions,
  detectFacultyIdIssues,
  formatContextLabel,
  getContextLifecycleStatus,
  getPublishedAllocationsForContext,
  getSubjectsForAllocationContext,
  normalizeFacultyId,
  resolveSubjectAllocationBoardState,
  resolveSubjectFirstContextOptions,
  validateAllocationForPublish,
  type FacultyWiseSummaryRow,
  type ResolvedAllocationContext,
  type SubjectAllocationRowView,
  type SubjectFirstFilterSelection,
  type SubjectRowAllocationStatus,
} from '../services/allocationLogic';
import {
  academicYearMatches,
  getSemesterPeriodInfo,
  resolveAcademicYearValueList,
} from '../services/academicYearRegistry';
import type {
  AcademicYearRecord,
  AllocationDraft,
  AllocationDraftEntry,
  AllocationHistoryRecord,
  AuthUser,
  CurriculumBatch,
  CurriculumSubjectMapping,
  FacultyProfile,
  Subject,
  SubjectActivation,
  SubjectAllocation,
} from '../types/exam';
import { AdminDataImportView } from './AdminDataImportView';
import { AdminFacultyMasterView } from './AdminFacultyMasterView';
import { AllocationReviewPublishModal } from './AllocationReviewPublishModal';
import { FacultyAssignedSubjectsModal } from './FacultyAssignedSubjectsModal';
import { FirestoreDiagnosticsTool } from './FirestoreDiagnosticsTool';
import { ImportedAllotmentsPanel } from './ImportedAllotmentsPanel';
import { SubjectAssignmentModal } from './SubjectAssignmentModal';
import { SubjectDetailInspectorModal } from './SubjectDetailInspectorModal';

interface AdminFacultyAllocationViewProps {
  user: AuthUser;
  academicYears?: AcademicYearRecord[];
  batches: CurriculumBatch[];
  subjects: Subject[];
  subjectActivations?: SubjectActivation[];
  facultyProfiles: FacultyProfile[];
  allocations: SubjectAllocation[];
  allocationDrafts: AllocationDraft[];
  allocationHistory: AllocationHistoryRecord[];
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
  onReloadAllocations?: (reloaded: SubjectAllocation[]) => void;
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
  onSaveAllocationDraft: (draft: AllocationDraft) => Promise<void>;
  onDeleteAllocationDraft: (contextKey: string) => Promise<void>;
  onPublishAllocationContext: (params: {
    context: ResolvedAllocationContext;
    contextSubjects: Subject[];
    entries: AllocationDraftEntry[];
    notes?: string;
  }) => Promise<{
    publishedAllocations: SubjectAllocation[];
    historyRecord: AllocationHistoryRecord;
  }>;
  onOpenFacultyMaster: () => void;
  onOpenCurriculum: () => void;
  cloudSyncEnabled?: boolean;
  onSaveFacultyProfile?: (profile: FacultyProfile) => Promise<void>;
  onImportFacultyProfiles?: (profiles: FacultyProfile[]) => Promise<void>;
  onSyncRegisteredFaculty?: () => Promise<{ imported: number; linked: number }>;
  onOpenAccountProvisioning?: () => void;
  initialPrimaryTab?: PrimarySectionTab;
  initialAdvancedTool?: AdvancedAdminTool | null;
  onPrimaryTabChange?: (tab: PrimarySectionTab) => void;
}

export type PrimarySectionTab = 'subjects' | 'faculty' | 'faculty-master';
export type AdvancedAdminTool =
  | 'faculty-import'
  | 'allocation-import'
  | 'imported-allotments'
  | 'diagnostics'
  | 'history';

const ROW_STATUS_META: Record<SubjectRowAllocationStatus, { label: string; className: string }> = {
  published: { label: 'Published', className: 'text-emerald-700' },
  allocated: { label: 'Allocated', className: 'text-sky-700' },
  draft: { label: 'Draft', className: 'text-amber-700' },
  not_allocated: { label: 'Not Allocated', className: 'text-slate-500' },
};

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const AdminFacultyAllocationView: React.FC<AdminFacultyAllocationViewProps> = ({
  user,
  academicYears = [],
  batches,
  subjects,
  subjectActivations = [],
  facultyProfiles,
  allocations,
  allocationDrafts,
  allocationHistory,
  subjectMappings,
  onSaveAllocation,
  onSaveSubjectMapping,
  onCleanupAllocations,
  onPersistImportedAllocations,
  onReloadAllocations,
  onPublishImportedAllocations,
  onReassignFacultyAllocation,
  onUnpublishAllocations,
  onSaveAllocationDraft,
  onDeleteAllocationDraft,
  onPublishAllocationContext,
  onOpenFacultyMaster,
  onOpenCurriculum,
  cloudSyncEnabled = false,
  onSaveFacultyProfile,
  onImportFacultyProfiles,
  onSyncRegisteredFaculty,
  onOpenAccountProvisioning,
  initialPrimaryTab = 'subjects',
  initialAdvancedTool = null,
  onPrimaryTabChange,
}) => {
  // Primary section defaults to Subject-wise Allocation
  const [activeTab, setActiveTab] = useState<PrimarySectionTab>(initialPrimaryTab);

  // Visually secondary collapsible Advanced Administration section (collapsed by default)
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(Boolean(initialAdvancedTool));
  const [activeAdvancedTool, setActiveAdvancedTool] = useState<AdvancedAdminTool>(
    initialAdvancedTool || 'faculty-import'
  );
  const advancedSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setActiveTab(initialPrimaryTab);
  }, [initialPrimaryTab]);

  useEffect(() => {
    if (initialAdvancedTool) {
      setAdvancedOpen(true);
      setActiveAdvancedTool(initialAdvancedTool);
    } else {
      setAdvancedOpen(false);
    }
  }, [initialAdvancedTool]);

  const handleSelectPrimaryTab = (tab: PrimarySectionTab) => {
    setActiveTab(tab);
    onPrimaryTabChange?.(tab);
  };

  const handleOpenAdvancedTool = (tool: AdvancedAdminTool) => {
    setAdvancedOpen(true);
    setActiveAdvancedTool(tool);
    window.setTimeout(() => {
      advancedSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  // Subject-first 4-filter selection (Programme -> Regulation -> Academic Year -> Semester + optional Batch)
  const [selection, setSelection] = useState<SubjectFirstFilterSelection>({
    programme: '',
    regulation: '',
    academicYear: '',
    semester: '',
    batch: '',
  });
  const [addingCustomBatch, setAddingCustomBatch] = useState(false);
  const [customBatchInput, setCustomBatchInput] = useState('');
  const [subjectSearch, setSubjectSearch] = useState('');

  // Working draft entries for the active context
  const [workingEntries, setWorkingEntries] = useState<AllocationDraftEntry[]>([]);
  const [carriedFromMeta, setCarriedFromMeta] = useState<{
    contextKey: string;
    label: string;
  } | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [unpublishing, setUnpublishing] = useState(false);
  const [showUnpublishConfirm, setShowUnpublishConfirm] = useState(false);

  // Modals
  const [assigningSubjectId, setAssigningSubjectId] = useState<string | null>(null);
  const [showReviewPublishModal, setShowReviewPublishModal] = useState(false);
  const [inspectingCurriculumSubject, setInspectingCurriculumSubject] = useState<Subject | null>(
    null
  );
  const [inspectingFaculty, setInspectingFaculty] = useState<FacultyWiseSummaryRow | null>(null);

  // Faculty-wise tab filters
  const [facProgrammeFilter, setFacProgrammeFilter] = useState('ALL');
  const [facRegulationFilter, setFacRegulationFilter] = useState('ALL');
  const [facAcademicYearFilter, setFacAcademicYearFilter] = useState('ALL');
  const [facSemesterFilter, setFacSemesterFilter] = useState('ALL');
  const [facDepartmentFilter, setFacDepartmentFilter] = useState('ALL');
  const [facSearchQuery, setFacSearchQuery] = useState('');

  // History tab expand state
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);

  // Action feedback banner
  const [statusBanner, setStatusBanner] = useState<{
    tone: 'success' | 'warning' | 'error';
    title: string;
    detail: string;
  } | null>(null);

  // Faculty ID integrity audit (non-blocking notice when duplicates/missing IDs exist)
  const facultyIdAudit = useMemo(
    () => detectFacultyIdIssues(facultyProfiles),
    [facultyProfiles]
  );

  // Resolve dynamic 4-filter options strictly from live Firestore records + Central Academic Year Registry
  const contextOptions = useMemo(
    () =>
      resolveSubjectFirstContextOptions(
        {
          academicYears,
          batches,
          subjects,
          subjectActivations,
          allocations,
          allocationDrafts,
          allocationHistory,
        },
        selection
      ),
    [
      academicYears,
      batches,
      subjects,
      subjectActivations,
      allocations,
      allocationDrafts,
      allocationHistory,
      selection,
    ]
  );

  // Smoothly auto-select Programme -> Regulation -> Academic Year -> Semester when empty & available
  useEffect(() => {
    setSelection((prev) => {
      let nextProg = prev.programme;
      let nextReg = prev.regulation;
      let nextAY = prev.academicYear;
      let nextSem = prev.semester;
      let changed = false;

      if ((!nextProg || !contextOptions.programmes.includes(nextProg)) && contextOptions.programmes.length > 0) {
        nextProg = contextOptions.programmes[0];
        nextReg = '';
        nextAY = '';
        nextSem = '';
        changed = true;
      } else if (
        nextProg &&
        (!nextReg || !contextOptions.regulations.includes(nextReg)) &&
        contextOptions.regulations.length > 0
      ) {
        nextReg = contextOptions.regulations[0];
        nextAY = '';
        nextSem = '';
        changed = true;
      } else if (
        nextProg &&
        nextReg &&
        (!nextAY || !contextOptions.academicYears.includes(nextAY)) &&
        contextOptions.academicYears.length > 0
      ) {
        nextAY = contextOptions.academicYears[0];
        nextSem = '';
        changed = true;
      } else if (
        nextProg &&
        nextReg &&
        nextAY &&
        (!nextSem || !contextOptions.semesters.includes(Number(nextSem))) &&
        contextOptions.semesters.length > 0
      ) {
        nextSem = String(contextOptions.semesters[0]);
        changed = true;
      }

      if (!changed) return prev;
      return {
        ...prev,
        programme: nextProg,
        regulation: nextReg,
        academicYear: nextAY,
        semester: nextSem,
      };
    });
  }, [
    contextOptions.programmes,
    contextOptions.regulations,
    contextOptions.academicYears,
    contextOptions.semesters,
  ]);

  const resolvedContext = contextOptions.resolved;

  // Eligible Active published Theory subjects for the resolved context
  const contextSubjects = useMemo(() => {
    if (!resolvedContext) return [];
    return getSubjectsForAllocationContext(subjects, resolvedContext, subjectActivations);
  }, [subjects, resolvedContext, subjectActivations]);

  // Existing saved AllocationDraft for this context
  const activeDraft = useMemo(() => {
    if (!resolvedContext) return null;
    return allocationDrafts.find((d) => d.id === resolvedContext.contextKey) ?? null;
  }, [allocationDrafts, resolvedContext]);

  // All non-revoked allocations matching this context (published + verified imported)
  const contextMatchingAllocations = useMemo(() => {
    if (!resolvedContext) return [];
    const subMap = new Map(subjects.map((s) => [s.id, s]));
    return allocations.filter((a) => {
      if (a.allocationStatus === 'revoked') return false;
      if (a.contextKey && a.contextKey === resolvedContext.contextKey) return true;
      const sub = subMap.get(a.subjectId);
      const prog = (a.programme || sub?.programme || '').trim();
      const reg = (a.regulation || sub?.regulation || '').trim();
      const sem = a.semester ?? sub?.semester;
      if (prog && prog !== resolvedContext.programme) return false;
      if (reg && reg !== resolvedContext.regulation) return false;
      if (a.academicYear && !academicYearMatches(a.academicYear, resolvedContext.academicYear)) {
        return false;
      }
      if (sem !== undefined && sem !== resolvedContext.semester) return false;
      const aBatch = (a.batch || 'Regular').trim().toLowerCase();
      const cBatch = (resolvedContext.batch || 'Regular').trim().toLowerCase();
      return aBatch === cBatch;
    });
  }, [allocations, subjects, resolvedContext]);

  const publishedForContext = useMemo(() => {
    if (!resolvedContext) return [];
    return getPublishedAllocationsForContext(allocations, subjects, resolvedContext);
  }, [allocations, subjects, resolvedContext]);

  const historyForContext = useMemo(() => {
    if (!resolvedContext) return [];
    return allocationHistory.filter((h) => h.contextKey === resolvedContext.contextKey);
  }, [allocationHistory, resolvedContext]);

  const contextLifecycle = useMemo(
    () => getContextLifecycleStatus(activeDraft, publishedForContext, historyForContext),
    [activeDraft, publishedForContext, historyForContext]
  );

  // Hydrate workingEntries whenever resolved context or underlying persisted records change
  useEffect(() => {
    if (!resolvedContext) {
      setWorkingEntries([]);
      setCarriedFromMeta(null);
      return;
    }
    const hydrated = buildWorkingAllocationEntriesWithExisting(
      contextSubjects,
      activeDraft,
      contextMatchingAllocations,
      facultyProfiles
    );
    setWorkingEntries(hydrated);
    setCarriedFromMeta(
      activeDraft?.carriedFromContextKey
        ? {
            contextKey: activeDraft.carriedFromContextKey,
            label: activeDraft.carriedFromLabel || activeDraft.carriedFromContextKey,
          }
        : null
    );
  }, [resolvedContext, contextSubjects, activeDraft, contextMatchingAllocations, facultyProfiles]);

  // Subject-first board view model (Active eligible rows + preserved inactive rows + summary)
  const boardState = useMemo(() => {
    if (!resolvedContext) {
      return {
        eligibleRows: [],
        preservedInactiveRows: [],
        summary: {
          totalEligible: 0,
          publishedCount: 0,
          allocatedCount: 0,
          draftCount: 0,
          unallocatedCount: 0,
          assignedCount: 0,
          preservedInactiveCount: 0,
        },
      };
    }
    return resolveSubjectAllocationBoardState({
      context: resolvedContext,
      subjects,
      subjectActivations,
      allocations,
      allocationDraft: activeDraft,
      workingEntries,
      facultyProfiles,
    });
  }, [
    resolvedContext,
    subjects,
    subjectActivations,
    allocations,
    activeDraft,
    workingEntries,
    facultyProfiles,
  ]);

  // Client search filter on Subject Code and Subject Name
  const visibleSubjectRows = useMemo(() => {
    const q = subjectSearch.trim().toLowerCase();
    if (!q) return boardState.eligibleRows;
    return boardState.eligibleRows.filter((row) => {
      const hay = `${row.subject.code} ${row.subject.name} ${row.assignedDisplayName} ${row.assignedFacultyCode}`.toLowerCase();
      return hay.includes(q);
    });
  }, [boardState.eligibleRows, subjectSearch]);

  const hasUnsavedChanges = useMemo(
    () => boardState.eligibleRows.some((r) => r.hasUnsavedChange),
    [boardState.eligibleRows]
  );

  // Pre-publish validation (used by Review & Publish modal)
  const publishValidation = useMemo(() => {
    if (!resolvedContext) return { valid: false, issues: [] };
    return validateAllocationForPublish(
      resolvedContext,
      contextSubjects,
      workingEntries,
      facultyProfiles,
      allocations,
      subjectActivations
    );
  }, [
    resolvedContext,
    contextSubjects,
    workingEntries,
    facultyProfiles,
    allocations,
    subjectActivations,
  ]);

  const assigningRow: SubjectAllocationRowView | null = useMemo(() => {
    if (!assigningSubjectId) return null;
    return boardState.eligibleRows.find((r) => r.subject.id === assigningSubjectId) ?? null;
  }, [assigningSubjectId, boardState.eligibleRows]);

  // Build AllocationDraft object from entries
  const buildDraftDocument = (entriesToSave: AllocationDraftEntry[]): AllocationDraft | null => {
    if (!resolvedContext) return null;
    const now = new Date().toISOString();
    const actor = user.displayName || user.email || user.username;
    return {
      id: resolvedContext.contextKey,
      programme: resolvedContext.programme,
      regulation: resolvedContext.regulation,
      academicYear: resolvedContext.academicYear,
      batch: resolvedContext.batch,
      year: resolvedContext.year,
      semester: resolvedContext.semester,
      status: 'draft',
      entries: entriesToSave,
      carriedFromContextKey: carriedFromMeta?.contextKey ?? null,
      carriedFromLabel: carriedFromMeta?.label ?? null,
      basePublishedVersion: contextLifecycle.latestPublishedVersion,
      createdBy: activeDraft?.createdBy || actor,
      createdAt: activeDraft?.createdAt || now,
      updatedBy: actor,
      updatedAt: now,
    };
  };

  // Persist single subject assignment from Dedicated Subject Allocation Modal directly to draft
  const handleSaveSingleSubjectAssignment = async (
    subjectId: string,
    faculty: FacultyProfile | null
  ) => {
    if (!resolvedContext) return;
    const nextEntries = workingEntries.map((entry) => {
      if (entry.subjectId !== subjectId) return entry;
      if (!faculty) {
        return {
          ...entry,
          facultyProfileId: null,
          facultyCode: '',
          facultyUid: '',
          facultyEmail: '',
          facultyUsername: '',
          facultyDisplayName: '',
          source: 'manual' as const,
          inactiveFacultyFlag: false,
          inactiveFacultyLabel: null,
        };
      }
      const canonicalCode = normalizeFacultyId(faculty.facultyCode);
      return {
        ...entry,
        facultyProfileId: faculty.id,
        facultyCode: canonicalCode,
        facultyUid: buildDeterministicFacultyUid(canonicalCode || faculty.username, faculty.authUid),
        facultyEmail: faculty.email,
        facultyUsername: canonicalCode || faculty.username,
        facultyDisplayName: faculty.fullName,
        source: 'manual' as const,
        inactiveFacultyFlag: false,
        inactiveFacultyLabel: null,
      };
    });

    const draftDoc = buildDraftDocument(nextEntries);
    if (!draftDoc) return;

    await onSaveAllocationDraft(draftDoc);
    setWorkingEntries(nextEntries);

    const targetSub = contextSubjects.find((s) => s.id === subjectId);
    setStatusBanner({
      tone: 'success',
      title: faculty ? 'Draft Assignment Saved' : 'Assignment Cleared in Draft',
      detail: faculty
        ? `${targetSub?.code || 'Subject'} assigned to ${faculty.fullName} (${normalizeFacultyId(
            faculty.facultyCode
          )}) in draft. Use Review & Publish when ready to make it live for Faculty Portal.`
        : `${targetSub?.code || 'Subject'} assignment cleared in draft.`,
    });
  };

  // Direct replacement of an already-published allocation (preserves immutable history version)
  const handleReplacePublishedDirectly = async (
    allocationId: string,
    newFaculty: FacultyProfile
  ) => {
    const targetAlloc = allocations.find((a) => a.id === allocationId);
    if (!targetAlloc) {
      throw new Error('Published allocation record could not be located.');
    }
    const result = await onReassignFacultyAllocation({
      allocation: targetAlloc,
      newFaculty,
      reason: 'Reassigned from Subject-First Allocation modal',
    });
    setStatusBanner({
      tone: 'success',
      title: 'Published Faculty Reassigned',
      detail: `${targetAlloc.subjectCode || 'Subject'} reassigned from ${
        result.previousFacultyLabel
      } to ${result.newFacultyLabel}. Faculty Portal access updated immediately.`,
    });
  };

  // Explicit Save Draft button for the full context
  const handleSaveFullDraft = async () => {
    const draftDoc = buildDraftDocument(workingEntries);
    if (!draftDoc) return;
    setSavingDraft(true);
    setStatusBanner(null);
    try {
      await onSaveAllocationDraft(draftDoc);
      setStatusBanner({
        tone: 'success',
        title: 'Allocation Draft Saved',
        detail: `Saved ${boardState.summary.assignedCount} of ${boardState.summary.totalEligible} subject assignment(s) for ${formatContextLabel(
          resolvedContext!
        )}. Drafts remain Admin-only until published.`,
      });
    } catch (err) {
      setStatusBanner({
        tone: 'error',
        title: 'Draft Save Failed',
        detail: err instanceof Error ? err.message : 'Unable to save allocation draft.',
      });
    } finally {
      setSavingDraft(false);
    }
  };

  // Discard saved draft and revert to published/imported baseline
  const handleDiscardDraft = async () => {
    if (!resolvedContext || !activeDraft) return;
    setSavingDraft(true);
    setStatusBanner(null);
    try {
      await onDeleteAllocationDraft(resolvedContext.contextKey);
      setStatusBanner({
        tone: 'success',
        title: 'Draft Discarded',
        detail: `Reverted ${formatContextLabel(resolvedContext)} to the last saved allocation baseline.`,
      });
    } catch (err) {
      setStatusBanner({
        tone: 'error',
        title: 'Discard Draft Failed',
        detail: err instanceof Error ? err.message : 'Unable to discard allocation draft.',
      });
    } finally {
      setSavingDraft(false);
    }
  };

  // Carry forward previous allocation into editable working draft
  const handleCarryForward = () => {
    if (!resolvedContext) return;
    const suggestion = computeCarryForwardSuggestions(
      resolvedContext,
      contextSubjects,
      facultyProfiles,
      allocations,
      allocationHistory,
      subjects
    );
    if (!suggestion.found) {
      setStatusBanner({
        tone: 'warning',
        title: 'No Previous Allocation Found to Carry Forward',
        detail: `No prior published allocations were found for ${resolvedContext.programme} (${resolvedContext.regulation}).`,
      });
      return;
    }
    setWorkingEntries(suggestion.entries);
    setCarriedFromMeta(
      suggestion.sourceContextKey
        ? {
            contextKey: suggestion.sourceContextKey,
            label: suggestion.sourceLabel || suggestion.sourceContextKey,
          }
        : null
    );
    setStatusBanner({
      tone: 'success',
      title: `Carried Forward ${suggestion.matchedActiveCount} Subject(s) into Draft`,
      detail: `Populated from ${suggestion.sourceLabel}. ${
        suggestion.inactiveFlaggedCount > 0
          ? `${suggestion.inactiveFlaggedCount} inactive faculty flagged for replacement. `
          : ''
      }${
        suggestion.unmatchedNewCount > 0
          ? `${suggestion.unmatchedNewCount} new subject(s) require assignment. `
          : ''
      }Click Save Draft or Review & Publish when ready.`,
    });
  };

  // Confirm publish from Consolidated Review Modal
  const handleConfirmPublish = async (notes: string) => {
    if (!resolvedContext) return;
    const result = await onPublishAllocationContext({
      context: resolvedContext,
      contextSubjects,
      entries: workingEntries,
      notes: notes || undefined,
    });
    setStatusBanner({
      tone: 'success',
      title: `Published ${result.publishedAllocations.length} Subject Allocation(s) (v${result.historyRecord.publishedVersion})`,
      detail: `${formatContextLabel(
        resolvedContext
      )} confirmed on Firestore server readback and live for Faculty Portal.`,
    });
  };

  // Unpublish currently published context (reversible, preserves history)
  const handleConfirmUnpublishContext = async () => {
    if (!resolvedContext || publishedForContext.length === 0) return;
    setUnpublishing(true);
    setStatusBanner(null);
    try {
      const res = await onUnpublishAllocations({
        targetAllocations: publishedForContext,
        notes: `Unpublished ${formatContextLabel(resolvedContext)} from Subject-First view`,
      });
      setShowUnpublishConfirm(false);
      setStatusBanner({
        tone: 'success',
        title: `Unpublished ${res.unpublishedCount} Allocation(s)`,
        detail: `${formatContextLabel(
          resolvedContext
        )} moved back to draft/unpublished status. Faculty Portal access was revoked and Allocation History was preserved.`,
      });
    } catch (err) {
      setStatusBanner({
        tone: 'error',
        title: 'Unpublish Failed',
        detail: err instanceof Error ? err.message : 'Unable to unpublish allocations.',
      });
    } finally {
      setUnpublishing(false);
    }
  };

  // Apply custom batch name
  const handleApplyCustomBatch = () => {
    const trimmed = customBatchInput.trim();
    if (!trimmed) return;
    setSelection((prev) => ({ ...prev, batch: trimmed }));
    setCustomBatchInput('');
    setAddingCustomBatch(false);
  };

  // --- Faculty-wise View Data (Read-Only Projection from existing records) ---
  const facultyWiseFilterOptions = useMemo(() => {
    const progs = new Set<string>();
    const regs = new Set<string>();
    const ays = new Set<string>();
    const sems = new Set<number>();
    const depts = new Set<string>();
    const subMap = new Map(subjects.map((s) => [s.id, s]));

    for (const a of allocations) {
      if (a.allocationStatus === 'revoked' || a.allocationStatus === 'not_allocated') continue;
      const sub = subMap.get(a.subjectId);
      const p = (a.programme || sub?.programme || '').trim();
      const r = (a.regulation || sub?.regulation || '').trim();
      const ay = (a.academicYear || sub?.academicYear || '').trim();
      const sem = a.semester ?? sub?.semester;
      if (p) progs.add(p);
      if (r) regs.add(r);
      if (ay) ays.add(ay);
      if (sem) sems.add(sem);
    }
    for (const d of allocationDrafts) {
      if (d.programme) progs.add(d.programme);
      if (d.regulation) regs.add(d.regulation);
      if (d.academicYear) ays.add(d.academicYear);
      if (d.semester) sems.add(d.semester);
    }
    for (const f of facultyProfiles) {
      if (f.department?.trim()) depts.add(f.department.trim());
    }

    return {
      programmes: Array.from(progs).sort(),
      regulations: Array.from(regs).sort((a, b) => b.localeCompare(a)),
      academicYears: resolveAcademicYearValueList({
        registry: academicYears,
        extraValues: Array.from(ays),
        includeInactive: true,
      }),
      semesters: Array.from(sems).sort((a, b) => a - b),
      departments: Array.from(depts).sort(),
    };
  }, [academicYears, allocations, allocationDrafts, subjects, facultyProfiles]);

  const facultyWiseRows = useMemo(
    () =>
      buildFacultyWiseAllocationSummaries({
        facultyProfiles,
        allocations,
        allocationDrafts,
        subjects,
        subjectActivations,
        filters: {
          programme: facProgrammeFilter,
          regulation: facRegulationFilter,
          academicYear: facAcademicYearFilter,
          semester: facSemesterFilter,
          department: facDepartmentFilter,
          searchQuery: facSearchQuery,
        },
      }),
    [
      facultyProfiles,
      allocations,
      allocationDrafts,
      subjects,
      subjectActivations,
      facProgrammeFilter,
      facRegulationFilter,
      facAcademicYearFilter,
      facSemesterFilter,
      facDepartmentFilter,
      facSearchQuery,
    ]
  );

  // Sorted immutable allocation history
  const sortedHistory = useMemo(
    () =>
      [...allocationHistory].sort(
        (a, b) =>
          b.publishedAt.localeCompare(a.publishedAt) ||
          b.publishedVersion - a.publishedVersion
      ),
    [allocationHistory]
  );

  return (
    <div className="space-y-5 pb-10">
      {/* Header & Navigation Tabs */}
      <div className="glass-panel rounded-3xl p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-semibold text-sky-700 uppercase tracking-wider">
              <UserCheck className="w-4 h-4" />
              <span>Subject-First Faculty Allocation</span>
            </div>
            <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold text-[#172554] tracking-tight">
              Faculty Subject Allotment
            </h1>
            <p className="mt-1 text-sm text-slate-600 max-w-2xl">
              Select an academic context to view Active Theory subjects from Academic Curriculum,
              assign primary faculty from Faculty Master, review all assignments together, and
              publish to the Faculty Portal.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenCurriculum}
              className="glass-btn px-3.5 py-2 rounded-2xl text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5 text-sky-600" />
              <span>Academic Curriculum</span>
            </button>
          </div>
        </div>

        {/* Clean Primary Segmented View Switcher (3 routine sections; Subject-wise Allocation default) */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-white/60">
          {(
            [
              { id: 'subjects', label: 'Subject-wise Allocation', icon: BookOpen },
              {
                id: 'faculty',
                label: `Faculty-wise View (${facultyWiseRows.length})`,
                icon: UserCheck,
              },
              {
                id: 'faculty-master',
                label: `Faculty Master (${facultyProfiles.length})`,
                icon: Users,
              },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectPrimaryTab(tab.id)}
                className={`px-4 py-2 rounded-2xl text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer tabular-nums ${
                  isActive
                    ? 'bg-[#172554] text-white shadow-sm'
                    : 'text-slate-600 hover:bg-white/70 hover:text-[#172554]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Faculty Master ID Integrity Warning (only if real issues exist) */}
      {facultyIdAudit.hasIssues && (
        <div className="rounded-2xl px-5 py-3.5 bg-amber-50/90 border border-amber-200/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-amber-950">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Faculty ID Integrity Notice</p>
              <p className="mt-0.5">
                {facultyIdAudit.missing.length > 0
                  ? `${facultyIdAudit.missing.length} faculty profile(s) missing a Faculty ID. `
                  : ''}
                {facultyIdAudit.duplicates.length > 0
                  ? `${facultyIdAudit.duplicates.length} duplicate Faculty ID(s) detected. `
                  : ''}
                Resolve Faculty Master IDs before publishing affected subjects.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => handleSelectPrimaryTab('faculty-master')}
            className="glass-btn px-3.5 py-1.5 rounded-xl text-xs font-semibold text-amber-950 shrink-0 cursor-pointer"
          >
            Open Faculty Master
          </button>
        </div>
      )}

      {/* Dismissible Status Feedback Banner */}
      {statusBanner && (
        <div
          className={`rounded-2xl px-5 py-3.5 border flex items-start justify-between gap-3 text-sm ${
            statusBanner.tone === 'success'
              ? 'bg-emerald-50/90 border-emerald-200/80 text-emerald-950'
              : statusBanner.tone === 'warning'
              ? 'bg-amber-50/90 border-amber-200/80 text-amber-950'
              : 'bg-rose-50/90 border-rose-200/80 text-rose-950'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {statusBanner.tone === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  statusBanner.tone === 'warning' ? 'text-amber-600' : 'text-rose-600'
                }`}
              />
            )}
            <div>
              <p className="font-semibold text-xs sm:text-sm">{statusBanner.title}</p>
              <p className="text-xs opacity-90 mt-0.5 break-words">{statusBanner.detail}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="p-1 rounded-lg hover:bg-black/5 text-current cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 1 (PRIMARY): SUBJECT-WISE ALLOCATION                              */}
      {/* ===================================================================== */}
      {activeTab === 'subjects' && (
        <div className="space-y-5">
          {/* Context Filter Bar (Programme -> Regulation -> Academic Year -> Semester) */}
          <div className="glass-panel rounded-3xl p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="alloc-programme"
                  className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                >
                  Programme
                </label>
                <select
                  id="alloc-programme"
                  value={selection.programme}
                  onChange={(e) =>
                    setSelection({
                      programme: e.target.value,
                      regulation: '',
                      academicYear: '',
                      semester: '',
                      batch: '',
                    })
                  }
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs font-semibold text-[#172554]"
                >
                  <option value="">Select Programme</option>
                  {contextOptions.programmes.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="alloc-regulation"
                  className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                >
                  Regulation
                </label>
                <select
                  id="alloc-regulation"
                  value={selection.regulation}
                  disabled={!selection.programme}
                  onChange={(e) =>
                    setSelection((prev) => ({
                      ...prev,
                      regulation: e.target.value,
                      academicYear: '',
                      semester: '',
                      batch: '',
                    }))
                  }
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs font-semibold text-[#172554] disabled:opacity-50"
                >
                  <option value="">Select Regulation</option>
                  {contextOptions.regulations.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="alloc-ay"
                  className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                >
                  Academic Year
                </label>
                <select
                  id="alloc-ay"
                  value={selection.academicYear}
                  disabled={!selection.regulation}
                  onChange={(e) =>
                    setSelection((prev) => ({
                      ...prev,
                      academicYear: e.target.value,
                      semester: '',
                      batch: '',
                    }))
                  }
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs font-semibold text-[#172554] font-mono-num disabled:opacity-50"
                >
                  <option value="">Select Academic Year</option>
                  {contextOptions.academicYears.map((ay) => (
                    <option key={ay} value={ay}>
                      {ay}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="alloc-semester"
                  className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                >
                  Semester
                </label>
                <select
                  id="alloc-semester"
                  value={selection.semester}
                  disabled={!selection.academicYear}
                  onChange={(e) =>
                    setSelection((prev) => ({
                      ...prev,
                      semester: e.target.value,
                    }))
                  }
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs font-semibold text-[#172554] tabular-nums disabled:opacity-50"
                >
                  <option value="">Select Semester</option>
                  {contextOptions.semesters.map((sem) => (
                    <option key={sem} value={String(sem)}>
                      Semester {toRomanNumeral(sem)} ({sem}) — {getSemesterPeriodInfo(sem).periodLabel}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Search + Optional Batch Control */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              <div className="relative flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={subjectSearch}
                  onChange={(e) => setSubjectSearch(e.target.value)}
                  placeholder="Search subjects by code or name…"
                  className="glass-input w-full rounded-xl pl-8 pr-3 py-2 text-xs"
                />
              </div>

              {selection.academicYear && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-slate-500 font-medium">Batch:</span>
                  <select
                    value={contextOptions.effectiveBatch}
                    onChange={(e) =>
                      setSelection((prev) => ({ ...prev, batch: e.target.value }))
                    }
                    aria-label="Select Batch"
                    className="glass-input rounded-xl px-2.5 py-1.5 text-xs font-semibold text-slate-700"
                  >
                    {contextOptions.batches.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                  {!addingCustomBatch ? (
                    <button
                      type="button"
                      onClick={() => setAddingCustomBatch(true)}
                      className="text-xs font-semibold text-sky-700 hover:text-sky-900 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Batch</span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        value={customBatchInput}
                        onChange={(e) => setCustomBatchInput(e.target.value)}
                        placeholder="e.g. Batch A"
                        className="glass-input rounded-xl px-2.5 py-1 text-xs w-28"
                      />
                      <button
                        type="button"
                        onClick={handleApplyCustomBatch}
                        className="glass-btn-primary px-2.5 py-1 rounded-xl text-xs font-semibold cursor-pointer"
                      >
                        Use
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAddingCustomBatch(false);
                          setCustomBatchInput('');
                        }}
                        className="p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                        aria-label="Cancel custom batch"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Main Subject-First Table Panel */}
          <div className="glass-panel rounded-3xl overflow-hidden">
            {!resolvedContext ? (
              <div className="p-14 text-center space-y-2">
                <BookOpen className="w-9 h-9 text-slate-300 mx-auto" />
                <h2 className="text-sm font-bold text-slate-800">
                  Select Programme, Regulation, Academic Year, and Semester
                </h2>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Choose an academic context above to load eligible Active Theory subjects from
                  Academic Curriculum and manage faculty assignments.
                </p>
              </div>
            ) : (
              <>
                {/* Context Action Bar & Summary Strip */}
                <div className="px-6 py-4 border-b border-white/60 bg-white/45 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
                  <div className="space-y-1">
                    <h2 className="text-sm sm:text-base font-bold text-[#172554]">
                      {resolvedContext.programme} · {resolvedContext.regulation} · AY{' '}
                      {resolvedContext.academicYear} · Batch {resolvedContext.batch} · Semester{' '}
                      {toRomanNumeral(resolvedContext.semester)} ({resolvedContext.semester}) —{' '}
                      {getSemesterPeriodInfo(resolvedContext.semester).periodLabel}
                    </h2>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 tabular-nums">
                      <span>
                        Eligible Theory:{' '}
                        <strong className="text-[#172554]">
                          {boardState.summary.totalEligible}
                        </strong>
                      </span>
                      <span>
                        Published:{' '}
                        <strong className="text-emerald-700">
                          {boardState.summary.publishedCount}
                        </strong>
                      </span>
                      {boardState.summary.allocatedCount > 0 && (
                        <span>
                          Allocated:{' '}
                          <strong className="text-sky-700">
                            {boardState.summary.allocatedCount}
                          </strong>
                        </span>
                      )}
                      {boardState.summary.draftCount > 0 && (
                        <span>
                          Draft:{' '}
                          <strong className="text-amber-700">
                            {boardState.summary.draftCount}
                          </strong>
                        </span>
                      )}
                      <span>
                        Unallocated:{' '}
                        <strong
                          className={
                            boardState.summary.unallocatedCount > 0
                              ? 'text-rose-700'
                              : 'text-slate-700'
                          }
                        >
                          {boardState.summary.unallocatedCount}
                        </strong>
                      </span>
                      {contextLifecycle.lastPublishedAt && (
                        <span className="text-slate-500">
                          Last published {formatTimestamp(contextLifecycle.lastPublishedAt)} (v
                          {contextLifecycle.latestPublishedVersion})
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleCarryForward}
                      disabled={savingDraft || boardState.summary.totalEligible === 0}
                      className="glass-btn px-3 py-2 rounded-xl text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      title="Populate draft from the most recent prior published allocation for this programme & regulation"
                    >
                      <Copy className="w-3.5 h-3.5 text-sky-600" />
                      <span>Carry Forward</span>
                    </button>

                    {activeDraft && (
                      <button
                        type="button"
                        onClick={() => void handleDiscardDraft()}
                        disabled={savingDraft}
                        className="glass-btn px-3 py-2 rounded-xl text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        title="Discard saved draft and revert to published allocations"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Discard Draft</span>
                      </button>
                    )}

                    {publishedForContext.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowUnpublishConfirm(true)}
                        disabled={savingDraft || unpublishing}
                        className="glass-btn px-3 py-2 rounded-xl text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <EyeOff className="w-3.5 h-3.5" />
                        <span>Unpublish</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleSaveFullDraft()}
                      disabled={savingDraft || boardState.summary.totalEligible === 0}
                      className="glass-btn px-3.5 py-2 rounded-xl text-xs font-semibold text-[#172554] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {savingDraft ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5 text-sky-600" />
                      )}
                      <span>
                        {savingDraft
                          ? 'Saving…'
                          : hasUnsavedChanges
                          ? 'Save Draft *'
                          : 'Save Draft'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowReviewPublishModal(true)}
                      disabled={boardState.summary.totalEligible === 0}
                      className="glass-btn-primary px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Review &amp; Publish</span>
                    </button>
                  </div>
                </div>

                {/* Subject-wise Allocation Table */}
                {boardState.eligibleRows.length === 0 ? (
                  <div className="p-14 text-center space-y-2">
                    <BookOpen className="w-9 h-9 text-slate-300 mx-auto" />
                    <h3 className="text-sm font-bold text-slate-800">
                      No Active Theory Subjects for This Context
                    </h3>
                    <p className="text-xs text-slate-500 max-w-md mx-auto">
                      Practical, Internship, Project, and Inactive subjects are excluded from new
                      faculty allocations. Activate eligible Theory subjects in Subject Management
                      or verify Academic Curriculum for this semester.
                    </p>
                  </div>
                ) : visibleSubjectRows.length === 0 ? (
                  <div className="p-12 text-center text-xs text-slate-500">
                    No subjects match &ldquo;{subjectSearch}&rdquo; in Semester{' '}
                    {resolvedContext.semester}.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200/70 bg-white/55 text-slate-500 uppercase tracking-wider">
                          <th className="py-3 px-4 font-semibold">Subject Code</th>
                          <th className="py-3 px-4 font-semibold">Subject Name</th>
                          <th className="py-3 px-3 font-semibold text-center">Year</th>
                          <th className="py-3 px-3 font-semibold text-center">Semester</th>
                          <th className="py-3 px-3 font-semibold text-center">Credits</th>
                          <th className="py-3 px-4 font-semibold">Assigned Faculty</th>
                          <th className="py-3 px-4 font-semibold">Allocation Status</th>
                          <th className="py-3 px-4 font-semibold text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200/50">
                        {visibleSubjectRows.map((row) => {
                          const statusMeta = ROW_STATUS_META[row.status];
                          return (
                            <tr
                              key={row.subject.id}
                              onClick={() => setAssigningSubjectId(row.subject.id)}
                              className="hover:bg-white/75 transition-colors cursor-pointer"
                            >
                              <td className="py-3.5 px-4 font-mono font-bold text-[#1e3a8a] whitespace-nowrap">
                                {row.subject.code}
                              </td>
                              <td className="py-3.5 px-4">
                                <p className="font-semibold text-slate-900 leading-snug">
                                  {row.subject.name}
                                </p>
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  {row.subject.category || 'Theory Course'}
                                </p>
                              </td>
                              <td className="py-3.5 px-3 text-center tabular-nums text-slate-700 whitespace-nowrap">
                                Year {row.subject.year}
                              </td>
                              <td className="py-3.5 px-3 text-center tabular-nums text-slate-700 whitespace-nowrap">
                                Sem {row.subject.semester}
                              </td>
                              <td className="py-3.5 px-3 text-center tabular-nums font-semibold text-slate-900">
                                {row.subject.credits}
                              </td>
                              <td className="py-3.5 px-4">
                                {row.assignedDisplayName ? (
                                  <div>
                                    <p className="font-semibold text-slate-900">
                                      {row.assignedDisplayName}
                                      {row.assignedFacultyCode && (
                                        <span className="ml-1.5 font-mono text-[11px] font-medium text-slate-500">
                                          {row.assignedFacultyCode}
                                        </span>
                                      )}
                                    </p>
                                    {row.assignedDepartment && (
                                      <p className="text-[11px] text-slate-500">
                                        {row.assignedDepartment}
                                      </p>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-slate-400 italic">Not assigned</span>
                                )}
                                {row.hasInactiveFacultyWarning && (
                                  <p className="text-[11px] font-semibold text-amber-700 mt-0.5 inline-flex items-center gap-1">
                                    <AlertTriangle className="w-3 h-3 shrink-0" />
                                    <span>
                                      Previous faculty inactive ({row.inactiveFacultyLabel})
                                    </span>
                                  </p>
                                )}
                              </td>
                              <td className="py-3.5 px-4 whitespace-nowrap">
                                <span className={`font-semibold ${statusMeta.className}`}>
                                  {statusMeta.label}
                                </span>
                                {row.hasUnsavedChange && (
                                  <span className="ml-1.5 text-[11px] text-amber-700">
                                    (Unsaved)
                                  </span>
                                )}
                              </td>
                              <td
                                className="py-3.5 px-4 text-right whitespace-nowrap"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() => setAssigningSubjectId(row.subject.id)}
                                  className={`px-3 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer ${
                                    row.status === 'not_allocated'
                                      ? 'glass-btn-primary'
                                      : 'glass-btn text-[#172554]'
                                  }`}
                                >
                                  {row.status === 'not_allocated'
                                    ? 'Assign Faculty'
                                    : 'Edit Assignment'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Preserved Allocations for Inactive Subjects (shown only if present — never deleted) */}
          {resolvedContext && boardState.preservedInactiveRows.length > 0 && (
            <div className="glass-panel rounded-3xl p-5 border border-slate-200/80 space-y-3">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                    Preserved Allocations for Inactive Subjects (
                    {boardState.preservedInactiveRows.length})
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    These existing allocation records are preserved for audit continuity while their
                    subject is marked Inactive in Subject Management for AY{' '}
                    {resolvedContext.academicYear}. Reactivating a subject restores normal status
                    automatically without duplicating records.
                  </p>
                </div>
              </div>
              <div className="rounded-2xl bg-white/65 border border-slate-200/70 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200/70 text-slate-500 uppercase tracking-wider bg-slate-50/70">
                      <th className="py-2 px-3.5 font-semibold">Subject Code</th>
                      <th className="py-2 px-3.5 font-semibold">Subject Name</th>
                      <th className="py-2 px-3.5 font-semibold">Preserved Faculty</th>
                      <th className="py-2 px-3.5 font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/50 text-slate-600">
                    {boardState.preservedInactiveRows.map((row) => (
                      <tr key={row.allocation.id}>
                        <td className="py-2 px-3.5 font-mono font-bold text-slate-700 whitespace-nowrap">
                          {row.subjectCode}
                        </td>
                        <td className="py-2 px-3.5">{row.subjectName}</td>
                        <td className="py-2 px-3.5">
                          <span className="font-semibold text-slate-800">
                            {row.facultyDisplayName}
                          </span>
                          {row.facultyCode && (
                            <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                              {row.facultyCode}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3.5 whitespace-nowrap font-semibold text-slate-500">
                          Preserved · Subject Inactive
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 2 (SECONDARY): FACULTY-WISE VIEW (READ-ORIENTED PROJECTION)       */}
      {/* ===================================================================== */}
      {activeTab === 'faculty' && (
        <div className="glass-panel rounded-3xl overflow-hidden">
          <div className="p-5 border-b border-white/60 bg-white/45 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-[#172554]">
                  Faculty-wise Subject Allotment Summary
                </h2>
                <p className="text-xs text-slate-600">
                  Derived directly from existing allocation records without creating duplicate
                  entries. Click any faculty member to inspect their complete assigned subjects.
                </p>
              </div>
              <span className="text-xs font-semibold text-slate-600 tabular-nums shrink-0">
                {facultyWiseRows.length} faculty member{facultyWiseRows.length === 1 ? '' : 's'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <div className="relative lg:col-span-2">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={facSearchQuery}
                  onChange={(e) => setFacSearchQuery(e.target.value)}
                  placeholder="Search faculty name, ID, department, or subject…"
                  className="glass-input w-full rounded-xl pl-8 pr-3 py-2 text-xs"
                />
              </div>

              <select
                value={facProgrammeFilter}
                onChange={(e) => setFacProgrammeFilter(e.target.value)}
                aria-label="Filter Faculty View by Programme"
                className="glass-input rounded-xl px-3 py-2 text-xs"
              >
                <option value="ALL">All Programmes</option>
                {facultyWiseFilterOptions.programmes.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>

              <select
                value={facRegulationFilter}
                onChange={(e) => setFacRegulationFilter(e.target.value)}
                aria-label="Filter Faculty View by Regulation"
                className="glass-input rounded-xl px-3 py-2 text-xs"
              >
                <option value="ALL">All Regulations</option>
                {facultyWiseFilterOptions.regulations.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>

              <select
                value={facAcademicYearFilter}
                onChange={(e) => setFacAcademicYearFilter(e.target.value)}
                aria-label="Filter Faculty View by Academic Year"
                className="glass-input rounded-xl px-3 py-2 text-xs font-mono-num"
              >
                <option value="ALL">All Academic Years</option>
                {facultyWiseFilterOptions.academicYears.map((ay) => (
                  <option key={ay} value={ay}>
                    {ay}
                  </option>
                ))}
              </select>

              <div className="grid grid-cols-2 gap-2">
                <select
                  value={facSemesterFilter}
                  onChange={(e) => setFacSemesterFilter(e.target.value)}
                  aria-label="Filter Faculty View by Semester"
                  className="glass-input rounded-xl px-2 py-2 text-xs tabular-nums"
                >
                  <option value="ALL">All Sems</option>
                  {facultyWiseFilterOptions.semesters.map((s) => (
                    <option key={s} value={String(s)}>
                      Sem {s}
                    </option>
                  ))}
                </select>
                <select
                  value={facDepartmentFilter}
                  onChange={(e) => setFacDepartmentFilter(e.target.value)}
                  aria-label="Filter Faculty View by Department"
                  className="glass-input rounded-xl px-2 py-2 text-xs"
                >
                  <option value="ALL">All Depts</option>
                  {facultyWiseFilterOptions.departments.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {facultyWiseRows.length === 0 ? (
            <div className="p-14 text-center text-xs text-slate-500">
              No faculty subject allocations match the current filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200/70 bg-white/55 text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4 font-semibold">Faculty Name</th>
                    <th className="py-3 px-4 font-semibold">Department</th>
                    <th className="py-3 px-3 font-semibold text-center">Assigned</th>
                    <th className="py-3 px-4 font-semibold">Assigned Subjects</th>
                    <th className="py-3 px-4 font-semibold">Status Summary</th>
                    <th className="py-3 px-4 font-semibold text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/50">
                  {facultyWiseRows.map((row) => (
                    <tr
                      key={row.facultyKey}
                      onClick={() => setInspectingFaculty(row)}
                      className="hover:bg-white/75 transition-colors cursor-pointer"
                    >
                      <td className="py-3.5 px-4">
                        <p className="font-semibold text-slate-900">
                          {row.facultyName}
                          {row.facultyCode && (
                            <span className="ml-1.5 font-mono text-[11px] font-medium text-[#1e3a8a]">
                              {row.facultyCode}
                            </span>
                          )}
                        </p>
                        {row.designation && (
                          <p className="text-[11px] text-slate-500">{row.designation}</p>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-slate-700">{row.department}</td>
                      <td className="py-3.5 px-3 text-center font-bold text-[#172554] tabular-nums">
                        {row.totalCount}
                      </td>
                      <td className="py-3.5 px-4 max-w-md">
                        <div className="space-y-0.5">
                          {row.assignedSubjects.slice(0, 3).map((sub, i) => (
                            <p key={`${sub.subjectId}-${i}`} className="truncate text-slate-700">
                              <span className="font-mono font-bold text-[#1e3a8a] mr-1.5">
                                {sub.subjectCode}
                              </span>
                              <span>{sub.subjectName}</span>
                              <span className="text-slate-400 ml-1.5 tabular-nums">
                                ({sub.programme} · {sub.regulation} · Sem {sub.semester})
                              </span>
                            </p>
                          ))}
                          {row.assignedSubjects.length > 3 && (
                            <p className="text-[11px] font-semibold text-sky-700">
                              +{row.assignedSubjects.length - 3} more subject(s)
                            </p>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap tabular-nums">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-semibold">
                          {row.publishedCount > 0 && (
                            <span className="text-emerald-700">
                              {row.publishedCount} Published
                            </span>
                          )}
                          {row.allocatedCount > 0 && (
                            <span className="text-sky-700">{row.allocatedCount} Allocated</span>
                          )}
                          {row.draftCount > 0 && (
                            <span className="text-amber-700">{row.draftCount} Draft</span>
                          )}
                          {row.inactiveSubjectCount > 0 && (
                            <span className="text-slate-500">
                              {row.inactiveSubjectCount} Inactive Subject
                            </span>
                          )}
                        </div>
                      </td>
                      <td
                        className="py-3.5 px-4 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => setInspectingFaculty(row)}
                          className="glass-btn px-3 py-1.5 rounded-xl text-[11px] font-semibold text-[#172554] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5 text-sky-600" />
                          <span>View Subjects</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 3 (PRIMARY): FACULTY MASTER                                       */}
      {/* ===================================================================== */}
      {activeTab === 'faculty-master' &&
        onSaveFacultyProfile &&
        onImportFacultyProfiles &&
        onSyncRegisteredFaculty && (
          <AdminFacultyMasterView
            user={user}
            facultyProfiles={facultyProfiles}
            allocations={allocations}
            cloudSyncEnabled={cloudSyncEnabled}
            onSaveFacultyProfile={onSaveFacultyProfile}
            onImportFacultyProfiles={onImportFacultyProfiles}
            onSyncRegisteredFaculty={onSyncRegisteredFaculty}
            onOpenFacultyAllocation={() => handleSelectPrimaryTab('subjects')}
            onOpenAccountProvisioning={onOpenAccountProvisioning}
            embedded
            onOpenFacultyExcelImport={() => handleOpenAdvancedTool('faculty-import')}
          />
        )}

      {/* ===================================================================== */}
      {/* ADVANCED ADMINISTRATION (COLLAPSIBLE, VISUALLY SECONDARY)             */}
      {/* ===================================================================== */}
      <section
        ref={advancedSectionRef}
        aria-label="Advanced Administration"
        className="rounded-3xl border border-slate-200/80 bg-white/45 backdrop-blur-md overflow-hidden transition-colors"
      >
        <button
          type="button"
          onClick={() => setAdvancedOpen((prev) => !prev)}
          aria-expanded={advancedOpen}
          className="w-full px-5 py-3.5 flex items-center justify-between gap-4 text-left hover:bg-white/55 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-slate-100/90 border border-slate-200/80 flex items-center justify-center shrink-0">
              <SlidersHorizontal className="w-4 h-4 text-slate-600" />
            </div>
            <div className="min-w-0">
              <h2 className="text-xs sm:text-sm font-semibold text-slate-700">
                Advanced Administration
              </h2>
              <p className="text-[11px] text-slate-500 truncate">
                Faculty Excel Import · Allocation Excel Import · Imported Allotments · Firestore
                Diagnostics · Allocation History
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 shrink-0 whitespace-nowrap">
            <span>{advancedOpen ? 'Collapse' : 'Expand'}</span>
            {advancedOpen ? (
              <ChevronUp className="w-4 h-4 text-slate-500" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-500" />
            )}
          </span>
        </button>

        {advancedOpen && (
          <div className="border-t border-slate-200/75 p-4 sm:p-5 space-y-4 bg-slate-50/35">
            {/* Compact 5-Tool Selector */}
            <div
              role="tablist"
              aria-label="Advanced Administration Tools"
              className="flex flex-wrap items-center gap-1.5 border-b border-slate-200/75 pb-3"
            >
              {(
                [
                  {
                    id: 'faculty-import',
                    label: 'Faculty Excel Import',
                    icon: FileSpreadsheet,
                  },
                  {
                    id: 'allocation-import',
                    label: 'Allocation Excel Import',
                    icon: Database,
                  },
                  {
                    id: 'imported-allotments',
                    label: `Imported Allotments (${allocations.length})`,
                    icon: UserCheck,
                  },
                  {
                    id: 'diagnostics',
                    label: 'Firestore Diagnostics',
                    icon: ShieldCheck,
                  },
                  {
                    id: 'history',
                    label: `Allocation History (${sortedHistory.length})`,
                    icon: History,
                  },
                ] as const
              ).map((tool) => {
                const Icon = tool.icon;
                const isSelected = activeAdvancedTool === tool.id;
                return (
                  <button
                    key={tool.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setActiveAdvancedTool(tool.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer tabular-nums whitespace-nowrap ${
                      isSelected
                        ? 'bg-slate-800 text-white shadow-xs'
                        : 'text-slate-600 hover:bg-white/80 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{tool.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Tool 1: Faculty Excel Import */}
            {activeAdvancedTool === 'faculty-import' && onImportFacultyProfiles && (
              <AdminDataImportView
                user={user}
                academicYears={academicYears}
                batches={batches}
                subjects={subjects}
                subjectActivations={subjectActivations}
                facultyProfiles={facultyProfiles}
                allocations={allocations}
                allocationDrafts={allocationDrafts}
                allocationHistory={allocationHistory}
                subjectMappings={subjectMappings}
                mode="faculty-import"
                onSaveSubjectMapping={onSaveSubjectMapping}
                onCleanupAllocations={onCleanupAllocations}
                onImportFacultyProfiles={onImportFacultyProfiles}
                onPersistImportedAllocations={onPersistImportedAllocations}
                onReloadAllocations={onReloadAllocations}
                onSaveAllocationDraft={onSaveAllocationDraft}
                onOpenFacultyMaster={() => handleSelectPrimaryTab('faculty-master')}
                onOpenFacultyAllocation={() => handleSelectPrimaryTab('subjects')}
                onOpenCurriculum={onOpenCurriculum}
              />
            )}

            {/* Tool 2: Allocation Excel Import */}
            {activeAdvancedTool === 'allocation-import' && onImportFacultyProfiles && (
              <AdminDataImportView
                user={user}
                academicYears={academicYears}
                batches={batches}
                subjects={subjects}
                subjectActivations={subjectActivations}
                facultyProfiles={facultyProfiles}
                allocations={allocations}
                allocationDrafts={allocationDrafts}
                allocationHistory={allocationHistory}
                subjectMappings={subjectMappings}
                mode="allocation-import"
                onSaveSubjectMapping={onSaveSubjectMapping}
                onCleanupAllocations={onCleanupAllocations}
                onImportFacultyProfiles={onImportFacultyProfiles}
                onPersistImportedAllocations={onPersistImportedAllocations}
                onReloadAllocations={onReloadAllocations}
                onSaveAllocationDraft={onSaveAllocationDraft}
                onOpenFacultyMaster={() => handleSelectPrimaryTab('faculty-master')}
                onOpenFacultyAllocation={() => handleSelectPrimaryTab('subjects')}
                onOpenCurriculum={onOpenCurriculum}
              />
            )}

            {/* Tool 3: Imported Allotments */}
            {activeAdvancedTool === 'imported-allotments' && (
              <ImportedAllotmentsPanel
                user={user}
                academicYears={academicYears}
                batches={batches}
                allocations={allocations}
                allocationDrafts={allocationDrafts}
                subjects={subjects}
                facultyProfiles={facultyProfiles}
                subjectMappings={subjectMappings}
                onSaveAllocation={onSaveAllocation}
                onSaveSubjectMapping={onSaveSubjectMapping}
                onCleanupAllocations={onCleanupAllocations}
                onPersistImportedAllocations={onPersistImportedAllocations}
                onReloadAllocations={onReloadAllocations}
                onPublishImportedAllocations={onPublishImportedAllocations}
                onReassignFacultyAllocation={onReassignFacultyAllocation}
                onUnpublishAllocations={onUnpublishAllocations}
                onOpenFacultyMaster={() => handleSelectPrimaryTab('faculty-master')}
                onOpenCurriculum={onOpenCurriculum}
              />
            )}

            {/* Tool 4: Firestore Diagnostics */}
            {activeAdvancedTool === 'diagnostics' && <FirestoreDiagnosticsTool user={user} />}

            {/* Tool 5: Allocation History */}
            {activeAdvancedTool === 'history' && (
              <div className="glass-panel rounded-3xl overflow-hidden">
                <div className="p-5 border-b border-white/60 bg-white/45">
                  <h3 className="text-sm font-bold text-[#172554]">
                    Allocation Publication &amp; Reassignment History
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Immutable audit snapshots recorded whenever faculty allocations are published,
                    reassigned, or unpublished.
                  </p>
                </div>
                {sortedHistory.length === 0 ? (
                  <div className="p-12 text-center text-xs text-slate-500">
                    No allocation history snapshots have been recorded yet.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200/60">
                    {sortedHistory.map((h) => {
                      const isExpanded = expandedHistoryId === h.id;
                      return (
                        <div key={h.id} className="p-4 sm:px-6 space-y-3">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div>
                              <p className="text-xs font-bold text-[#172554]">
                                {h.programme} · {h.regulation} · AY {h.academicYear} · {h.batch} ·
                                Sem {h.semester} — Version {h.publishedVersion}
                              </p>
                              <p className="text-[11px] text-slate-500 mt-0.5">
                                By {h.publishedBy} on {formatTimestamp(h.publishedAt)} ·{' '}
                                <span className="tabular-nums">{h.entries.length}</span> subject(s)
                                {h.notes ? ` · "${h.notes}"` : ''}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => setExpandedHistoryId(isExpanded ? null : h.id)}
                              className="glass-btn px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-700 inline-flex items-center gap-1 self-start sm:self-auto cursor-pointer"
                            >
                              {isExpanded ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                              <span>{isExpanded ? 'Hide Entries' : 'View Entries'}</span>
                            </button>
                          </div>

                          {isExpanded && (
                            <div className="rounded-2xl border border-slate-200/70 bg-white/75 overflow-x-auto">
                              <table className="w-full text-left text-xs">
                                <thead>
                                  <tr className="border-b border-slate-200/70 bg-slate-50/75 text-slate-500 uppercase tracking-wider">
                                    <th className="py-2 px-3 font-semibold">Subject Code</th>
                                    <th className="py-2 px-3 font-semibold">Subject Name</th>
                                    <th className="py-2 px-3 font-semibold">Assigned Faculty</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200/50">
                                  {h.entries.map((entry, idx) => (
                                    <tr key={`${entry.subjectId}-${idx}`}>
                                      <td className="py-2 px-3 font-mono font-bold text-[#1e3a8a] whitespace-nowrap">
                                        {entry.subjectCode}
                                      </td>
                                      <td className="py-2 px-3 text-slate-800">
                                        {entry.subjectName}
                                      </td>
                                      <td className="py-2 px-3 text-slate-800">
                                        <span className="font-semibold">
                                          {entry.facultyDisplayName}
                                        </span>
                                        {entry.facultyCode && (
                                          <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                                            ({entry.facultyCode})
                                          </span>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* ===================================================================== */}
      {/* MODALS                                                                */}
      {/* ===================================================================== */}
      {assigningRow && resolvedContext && (
        <SubjectAssignmentModal
          context={resolvedContext}
          row={assigningRow}
          facultyProfiles={facultyProfiles}
          onSaveDraftAssignment={handleSaveSingleSubjectAssignment}
          onReplacePublishedDirectly={handleReplacePublishedDirectly}
          onInspectCurriculum={(sub) => setInspectingCurriculumSubject(sub)}
          onClose={() => setAssigningSubjectId(null)}
        />
      )}

      {showReviewPublishModal && resolvedContext && (
        <AllocationReviewPublishModal
          context={resolvedContext}
          boardState={boardState}
          validation={publishValidation}
          onConfirmPublish={handleConfirmPublish}
          onSelectSubjectForFix={(subjectId) => setAssigningSubjectId(subjectId)}
          onClose={() => setShowReviewPublishModal(false)}
        />
      )}

      {inspectingFaculty && (
        <FacultyAssignedSubjectsModal
          faculty={inspectingFaculty}
          onClose={() => setInspectingFaculty(null)}
        />
      )}

      {inspectingCurriculumSubject && (
        <SubjectDetailInspectorModal
          subject={inspectingCurriculumSubject}
          onClose={() => setInspectingCurriculumSubject(null)}
        />
      )}

      {showUnpublishConfirm && resolvedContext && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm Unpublish Allocations"
        >
          <div className="glass-panel-strong rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-white/80">
            <h2 className="text-base font-bold text-[#172554]">
              Unpublish {publishedForContext.length} Subject Allocation(s)?
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Unpublishing removes active Faculty Portal access for{' '}
              <strong>{formatContextLabel(resolvedContext)}</strong> without deleting historical
              submissions or Allocation History. You can re-publish at any time.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200/70">
              <button
                type="button"
                disabled={unpublishing}
                onClick={() => setShowUnpublishConfirm(false)}
                className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={unpublishing}
                onClick={() => void handleConfirmUnpublishContext()}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-800 hover:bg-slate-900 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {unpublishing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{unpublishing ? 'Unpublishing…' : 'Confirm Unpublish'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
