import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Database,
  EyeOff,
  FileCheck2,
  Filter,
  History,
  Plus,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { ImportedAllotmentsPanel } from './ImportedAllotmentsPanel';
import { SearchableFacultySelect } from './SearchableFacultySelect';
import type {
  AllocationDraft,
  AllocationDraftEntry,
  AllocationHistoryRecord,
  AuthUser,
  CurriculumBatch,
  CurriculumSubjectMapping,
  FacultyProfile,
  Subject,
  SubjectAllocation,
} from '../types/exam';
import {
  buildDeterministicFacultyUid,
  buildWorkingAllocationEntries,
  classifyAllocationRecordEligibility,
  computeCarryForwardSuggestions,
  detectFacultyIdIssues,
  formatContextLabel,
  formatFacultyDisplayWithId,
  getContextLifecycleStatus,
  getPublishedAllocationsForContext,
  getSubjectsForAllocationContext,
  normalizeFacultyId,
  resolveAllocationFilterOptions,
  validateAllocationForPublish,
  type AllocationContextSelection,
  type AllocationValidationIssue,
  type CarryForwardSuggestionResult,
  type ResolvedAllocationContext,
} from '../services/allocationLogic';

interface AdminFacultyAllocationViewProps {
  user: AuthUser;
  batches: CurriculumBatch[];
  subjects: Subject[];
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
}

const EMPTY_SELECTION: AllocationContextSelection = {
  programme: '',
  regulation: '',
  academicYear: '',
  batch: '',
  semester: '',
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
  batches,
  subjects,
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
}) => {
  const [activeTab, setActiveTab] = useState<'allotments' | 'manage' | 'history'>('allotments');
  const [selection, setSelection] = useState<AllocationContextSelection>(EMPTY_SELECTION);

  // Inline new batch input (for fresh AY cohorts that don't have a batch record yet)
  const [addingNewBatch, setAddingNewBatch] = useState(false);
  const [newBatchInput, setNewBatchInput] = useState('');

  // Working editable entries for the selected context
  const [workingEntries, setWorkingEntries] = useState<AllocationDraftEntry[]>([]);
  const [hasUnsavedEdits, setHasUnsavedEdits] = useState(false);
  const [carriedMeta, setCarriedMeta] = useState<{
    contextKey: string | null;
    label: string | null;
    summary: CarryForwardSuggestionResult | null;
  }>({ contextKey: null, label: null, summary: null });

  // Validation, publish confirmation, unpublish confirmation, and single-subject reassignment
  const [validationIssues, setValidationIssues] = useState<AllocationValidationIssue[]>([]);
  const [publishModalOpen, setPublishModalOpen] = useState(false);
  const [publishNote, setPublishNote] = useState('');
  const [unpublishContextModalOpen, setUnpublishContextModalOpen] = useState(false);
  const [unpublishContextNote, setUnpublishContextNote] = useState('');
  const [unpublishingContext, setUnpublishingContext] = useState(false);
  const [quickReassignAlloc, setQuickReassignAlloc] = useState<SubjectAllocation | null>(null);
  const [quickReassignFacultyId, setQuickReassignFacultyId] = useState('');
  const [quickReassignReason, setQuickReassignReason] = useState('');
  const [savingQuickReassign, setSavingQuickReassign] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [discardingDraft, setDiscardingDraft] = useState(false);
  const [banner, setBanner] = useState<{
    type: 'success' | 'error' | 'info' | 'warning';
    message: string;
  } | null>(null);

  // History view filters & expanded state
  const [historyFilterProg, setHistoryFilterProg] = useState('');
  const [historyFilterAY, setHistoryFilterAY] = useState('');
  const [historyFilterSem, setHistoryFilterSem] = useState('');
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);

  const subjectById = useMemo(() => new Map(subjects.map((s) => [s.id, s])), [subjects]);
  const facultyById = useMemo(
    () => new Map(facultyProfiles.map((f) => [f.id, f])),
    [facultyProfiles]
  );

  const visibleTheoryAllotmentsCount = useMemo(
    () =>
      allocations.filter(
        (a) =>
          a.allocationStatus !== 'revoked' &&
          classifyAllocationRecordEligibility(
            a,
            a.subjectId ? subjectById.get(a.subjectId) ?? null : null
          ).eligible
      ).length,
    [allocations, subjectById]
  );

  const activeFacultyProfiles = useMemo(
    () =>
      facultyProfiles
        .filter((f) => f.active)
        .sort((a, b) => a.fullName.localeCompare(b.fullName)),
    [facultyProfiles]
  );

  const filterOptions = useMemo(
    () =>
      resolveAllocationFilterOptions(
        { batches, subjects, allocations, allocationDrafts, allocationHistory },
        selection
      ),
    [batches, subjects, allocations, allocationDrafts, allocationHistory, selection]
  );

  const resolvedContext = filterOptions.resolved;

  const contextSubjects = useMemo(() => {
    if (!resolvedContext) return [];
    return getSubjectsForAllocationContext(subjects, resolvedContext);
  }, [subjects, resolvedContext]);

  const savedDraftForContext = useMemo(() => {
    if (!resolvedContext) return null;
    return allocationDrafts.find((d) => d.id === resolvedContext.contextKey) ?? null;
  }, [allocationDrafts, resolvedContext]);

  const publishedForContext = useMemo(() => {
    if (!resolvedContext) return [];
    return getPublishedAllocationsForContext(allocations, subjects, resolvedContext);
  }, [allocations, subjects, resolvedContext]);

  const historyForContext = useMemo(() => {
    if (!resolvedContext) return [];
    return allocationHistory.filter((h) => h.contextKey === resolvedContext.contextKey);
  }, [allocationHistory, resolvedContext]);

  const lifecycle = useMemo(
    () =>
      getContextLifecycleStatus(savedDraftForContext, publishedForContext, historyForContext),
    [savedDraftForContext, publishedForContext, historyForContext]
  );

  // Rebuild working entries whenever the resolved academic context or persisted draft/published state changes
  const contextSyncSignature = resolvedContext
    ? `${resolvedContext.contextKey}::${savedDraftForContext?.updatedAt ?? 'nodraft'}::${
        lifecycle.latestPublishedVersion
      }::${publishedForContext.length}::${contextSubjects.length}`
    : 'none';

  useEffect(() => {
    if (!resolvedContext) {
      setWorkingEntries([]);
      setHasUnsavedEdits(false);
      setValidationIssues([]);
      setCarriedMeta({ contextKey: null, label: null, summary: null });
      return;
    }

    const built = buildWorkingAllocationEntries(
      contextSubjects,
      savedDraftForContext,
      publishedForContext,
      facultyProfiles
    );
    setWorkingEntries(built);
    setHasUnsavedEdits(false);
    setValidationIssues([]);
    setCarriedMeta({
      contextKey: savedDraftForContext?.carriedFromContextKey ?? null,
      label: savedDraftForContext?.carriedFromLabel ?? null,
      summary: null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextSyncSignature]);

  // Selection handlers enforcing strict dependent cascading resets
  const handleSelectProgramme = (programme: string) => {
    setAddingNewBatch(false);
    setNewBatchInput('');
    setSelection({
      programme,
      regulation: '',
      academicYear: '',
      batch: '',
      semester: '',
    });
    setBanner(null);
  };

  const handleSelectRegulation = (regulation: string) => {
    setAddingNewBatch(false);
    setNewBatchInput('');
    setSelection((prev) => ({
      ...prev,
      regulation,
      academicYear: '',
      batch: '',
      semester: '',
    }));
    setBanner(null);
  };

  const handleSelectAcademicYear = (academicYear: string) => {
    setAddingNewBatch(false);
    setNewBatchInput('');
    setSelection((prev) => ({
      ...prev,
      academicYear,
      batch: '',
      semester: '',
    }));
    setBanner(null);
  };

  const handleSelectBatch = (batch: string) => {
    setSelection((prev) => ({ ...prev, batch }));
    setBanner(null);
  };

  const handleApplyNewBatch = () => {
    const trimmed = newBatchInput.trim();
    if (!trimmed) return;
    setSelection((prev) => ({ ...prev, batch: trimmed }));
    setAddingNewBatch(false);
    setNewBatchInput('');
    setBanner(null);
  };

  const handleSelectSemester = (semester: string) => {
    setSelection((prev) => ({ ...prev, semester }));
    setBanner(null);
  };

  const handleResetContext = () => {
    setSelection(EMPTY_SELECTION);
    setAddingNewBatch(false);
    setNewBatchInput('');
    setValidationIssues([]);
    setBanner(null);
  };

  // Update a single subject's primary faculty (strictly one primary faculty per subject)
  const handleAssignFaculty = (subjectId: string, facultyProfileId: string) => {
    const profile = facultyProfileId
      ? activeFacultyProfiles.find((f) => f.id === facultyProfileId) ?? null
      : null;

    setWorkingEntries((prev) =>
      prev.map((entry) => {
        if (entry.subjectId !== subjectId) return entry;
        if (!profile) {
          return {
            ...entry,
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
        }
        const canonicalCode = normalizeFacultyId(profile.facultyCode);
        return {
          ...entry,
          facultyProfileId: profile.id,
          facultyCode: canonicalCode,
          facultyUid: buildDeterministicFacultyUid(canonicalCode || profile.username, profile.authUid),
          facultyEmail: profile.email,
          facultyUsername: canonicalCode || profile.username,
          facultyDisplayName: profile.fullName,
          source: 'manual',
          inactiveFacultyFlag: false,
          inactiveFacultyLabel: null,
          unmatchedNewSubject: false,
        };
      })
    );
    setHasUnsavedEdits(true);
    setValidationIssues((prev) => prev.filter((i) => i.subjectId !== subjectId));
  };

  const buildDraftObject = (entriesToSave: AllocationDraftEntry[]): AllocationDraft | null => {
    if (!resolvedContext) return null;
    const now = new Date().toISOString();
    const actor = user.displayName || user.username;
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
      carriedFromContextKey: carriedMeta.contextKey,
      carriedFromLabel: carriedMeta.label,
      basePublishedVersion: lifecycle.latestPublishedVersion,
      createdBy: savedDraftForContext?.createdBy || actor,
      createdAt: savedDraftForContext?.createdAt || now,
      updatedBy: actor,
      updatedAt: now,
    };
  };

  const handleSaveDraft = async (customEntries?: AllocationDraftEntry[], rowLabel?: string) => {
    if (!resolvedContext) return;
    const targetEntries = customEntries ?? workingEntries;
    const draft = buildDraftObject(targetEntries);
    if (!draft) return;

    setSavingDraft(true);
    setBanner(null);
    try {
      await onSaveAllocationDraft(draft);
      setHasUnsavedEdits(false);
      setBanner({
        type: 'info',
        message: rowLabel
          ? `Saved draft update for ${rowLabel}. Draft changes remain hidden from Faculty Portal until published.`
          : `Saved allocation draft for ${formatContextLabel(
              resolvedContext
            )}. Faculty Portal access is unaffected until you publish.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to save allocation draft.',
      });
    } finally {
      setSavingDraft(false);
    }
  };

  const handleDiscardDraft = async () => {
    if (!resolvedContext || !savedDraftForContext) return;
    setDiscardingDraft(true);
    setBanner(null);
    try {
      await onDeleteAllocationDraft(resolvedContext.contextKey);
      setHasUnsavedEdits(false);
      setValidationIssues([]);
      setCarriedMeta({ contextKey: null, label: null, summary: null });
      setBanner({
        type: 'info',
        message:
          lifecycle.latestPublishedVersion > 0
            ? `Discarded unpublished draft. Restored active published allocation (Version v${lifecycle.latestPublishedVersion}).`
            : 'Discarded draft allocation for this academic context.',
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to discard draft.',
      });
    } finally {
      setDiscardingDraft(false);
    }
  };

  const handleCarryForward = () => {
    if (!resolvedContext || contextSubjects.length === 0) return;
    setBanner(null);
    setValidationIssues([]);

    const result = computeCarryForwardSuggestions(
      resolvedContext,
      contextSubjects,
      facultyProfiles,
      allocations,
      allocationHistory,
      subjects
    );

    if (!result.found) {
      setBanner({
        type: 'warning',
        message: `No prior published allocation was found for ${resolvedContext.programme} (${resolvedContext.regulation}) with matching curriculum subjects.`,
      });
      return;
    }

    setWorkingEntries(result.entries);
    setHasUnsavedEdits(true);
    setCarriedMeta({
      contextKey: result.sourceContextKey,
      label: result.sourceLabel,
      summary: result,
    });
  };

  // Detect subjects whose assigned faculty changed compared to the currently published version
  const pendingReassignments = useMemo(() => {
    if (publishedForContext.length === 0) return [];
    const pubBySub = new Map(publishedForContext.map((a) => [a.subjectId, a]));
    const changes: {
      subjectCode: string;
      subjectName: string;
      previousFaculty: string;
      newFaculty: string;
    }[] = [];
    for (const entry of workingEntries) {
      const prev = pubBySub.get(entry.subjectId);
      if (!prev || !entry.facultyProfileId) continue;
      const sameFaculty =
        (prev.facultyProfileId && prev.facultyProfileId === entry.facultyProfileId) ||
        (prev.facultyEmail &&
          entry.facultyEmail &&
          prev.facultyEmail.toLowerCase() === entry.facultyEmail.toLowerCase());
      if (!sameFaculty) {
        changes.push({
          subjectCode: entry.subjectCode,
          subjectName: entry.subjectName,
          previousFaculty: formatFacultyDisplayWithId(
            prev.facultyDisplayName,
            prev.facultyCode,
            prev.facultyUsername
          ),
          newFaculty: formatFacultyDisplayWithId(
            entry.facultyDisplayName,
            entry.facultyCode,
            entry.facultyUsername
          ),
        });
      }
    }
    return changes;
  }, [publishedForContext, workingEntries]);

  const facultyIdIntegrity = useMemo(
    () => detectFacultyIdIssues(facultyProfiles),
    [facultyProfiles]
  );

  const handleRequestPublish = () => {
    if (!resolvedContext) return;
    setBanner(null);
    const result = validateAllocationForPublish(
      resolvedContext,
      contextSubjects,
      workingEntries,
      facultyProfiles,
      allocations
    );
    if (!result.valid) {
      setValidationIssues(result.issues);
      setBanner({
        type: 'error',
        message: `Allocation cannot be published yet: ${result.issues.length} validation issue${
          result.issues.length === 1 ? '' : 's'
        } require resolution.`,
      });
      return;
    }
    setValidationIssues([]);
    setPublishNote('');
    setPublishModalOpen(true);
  };

  const handleConfirmPublish = async () => {
    if (!resolvedContext) return;
    setPublishing(true);
    setBanner(null);
    try {
      const { historyRecord } = await onPublishAllocationContext({
        context: resolvedContext,
        contextSubjects,
        entries: workingEntries,
        notes: publishNote,
      });
      setPublishModalOpen(false);
      setHasUnsavedEdits(false);
      setValidationIssues([]);
      setCarriedMeta({ contextKey: null, label: null, summary: null });
      setBanner({
        type: 'success',
        message: `Published Faculty Allocation Version v${historyRecord.publishedVersion} for ${formatContextLabel(
          resolvedContext
        )} at ${formatTimestamp(historyRecord.publishedAt)}. Assigned faculty now have immediate access in Faculty Portal.`,
      });
    } catch (err) {
      setPublishModalOpen(false);
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to publish faculty allocation.',
      });
    } finally {
      setPublishing(false);
    }
  };

  // Summary metrics for current working table
  const allocationProgress = useMemo(() => {
    const total = workingEntries.length;
    const allocated = workingEntries.filter(
      (e) => Boolean(e.facultyProfileId) && !e.inactiveFacultyFlag
    ).length;
    const unallocated = total - allocated;
    return { total, allocated, unallocated };
  }, [workingEntries]);

  // History view filtering
  const historyFilterOptions = useMemo(() => {
    const progs = Array.from(new Set(allocationHistory.map((h) => h.programme))).sort();
    const ays = Array.from(new Set(allocationHistory.map((h) => h.academicYear))).sort((a, b) =>
      b.localeCompare(a)
    );
    const sems = Array.from(new Set(allocationHistory.map((h) => h.semester))).sort(
      (a, b) => a - b
    );
    return { progs, ays, sems };
  }, [allocationHistory]);

  const filteredHistory = useMemo(() => {
    return [...allocationHistory]
      .filter((h) => {
        if (historyFilterProg && h.programme !== historyFilterProg) return false;
        if (historyFilterAY && h.academicYear !== historyFilterAY) return false;
        if (historyFilterSem && String(h.semester) !== historyFilterSem) return false;
        return true;
      })
      .sort(
        (a, b) =>
          b.publishedAt.localeCompare(a.publishedAt) ||
          b.publishedVersion - a.publishedVersion
      );
  }, [allocationHistory, historyFilterProg, historyFilterAY, historyFilterSem]);

  const validationBySubjectId = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const issue of validationIssues) {
      const list = map.get(issue.subjectId) ?? [];
      list.push(issue.reason);
      map.set(issue.subjectId, list);
    }
    return map;
  }, [validationIssues]);

  return (
    <div className="space-y-5">
      {/* Top Bar & Mode Tabs */}
      <div className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4.5 h-4.5 text-[#3975E8]" />
          </div>
          <div>
            <h2 className="text-[17px] font-semibold text-[#172554] leading-tight">
              Faculty Subject Allocation
            </h2>
            <p className="text-[12.5px] text-[#64748B] mt-0.5">
              Assign one primary faculty member per published Theory subject, carry forward prior terms, and publish authoritative access.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center bg-white/60 p-1 rounded-xl border border-white/85">
            <button
              type="button"
              onClick={() => setActiveTab('allotments')}
              className={`px-3.5 py-1.5 rounded-lg text-[12.5px] font-semibold transition flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'allotments'
                  ? 'bg-gradient-to-r from-[#3975E8] to-[#7657E8] text-white shadow-sm'
                  : 'text-[#64748B] hover:text-[#172554]'
              }`}
            >
              <Database className="w-3.5 h-3.5" />
              <span>Subject Allotments ({visibleTheoryAllotmentsCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('manage')}
              className={`px-3.5 py-1.5 rounded-lg text-[12.5px] font-semibold transition flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'manage'
                  ? 'bg-gradient-to-r from-[#3975E8] to-[#7657E8] text-white shadow-sm'
                  : 'text-[#64748B] hover:text-[#172554]'
              }`}
            >
              <FileCheck2 className="w-3.5 h-3.5" />
              <span>Manage by Context</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`px-3.5 py-1.5 rounded-lg text-[12.5px] font-semibold transition flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'history'
                  ? 'bg-gradient-to-r from-[#3975E8] to-[#7657E8] text-white shadow-sm'
                  : 'text-[#64748B] hover:text-[#172554]'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>History ({allocationHistory.length})</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenFacultyMaster}
            className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5"
          >
            <Users className="w-3.5 h-3.5 text-[#3975E8]" />
            <span>Faculty Master</span>
          </button>
        </div>
      </div>

      {/* Feedback Notification Banner */}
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
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {activeTab === 'allotments' ? (
        <ImportedAllotmentsPanel
          user={user}
          batches={batches}
          subjects={subjects}
          facultyProfiles={facultyProfiles}
          allocations={allocations}
          allocationDrafts={allocationDrafts}
          subjectMappings={subjectMappings}
          onSaveAllocation={onSaveAllocation}
          onSaveSubjectMapping={onSaveSubjectMapping}
          onCleanupAllocations={onCleanupAllocations}
          onPersistImportedAllocations={onPersistImportedAllocations}
          onReloadAllocations={onReloadAllocations}
          onPublishImportedAllocations={onPublishImportedAllocations}
          onReassignFacultyAllocation={onReassignFacultyAllocation}
          onUnpublishAllocations={onUnpublishAllocations}
          onOpenFacultyMaster={onOpenFacultyMaster}
          onOpenCurriculum={onOpenCurriculum}
        />
      ) : activeTab === 'manage' ? (
        <>
          {/* Compact Dependent Academic Context Filter Panel */}
          <div className="glass-panel rounded-2xl p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-[#3975E8]" />
                <h3 className="text-[13.5px] font-semibold text-[#172554]">
                  Academic Context
                </h3>
                <span className="text-[12px] text-[#64748B]">
                  Select all five filters to load subjects for allocation
                </span>
              </div>
              {(selection.programme ||
                selection.regulation ||
                selection.academicYear ||
                selection.batch ||
                selection.semester) && (
                <button
                  type="button"
                  onClick={handleResetContext}
                  className="text-[12px] font-medium text-[#64748B] hover:text-[#172554] inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {/* 1. Programme */}
              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">
                  Programme
                </label>
                <select
                  value={selection.programme}
                  onChange={(e) => handleSelectProgramme(e.target.value)}
                  className="glass-input w-full px-3 py-2 rounded-xl text-[13px]"
                >
                  <option value="">Select Programme</option>
                  {filterOptions.programmes.map((prog) => (
                    <option key={prog} value={prog}>
                      {prog}
                    </option>
                  ))}
                </select>
              </div>

              {/* 2. Regulation */}
              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">
                  Regulation
                </label>
                <select
                  value={selection.regulation}
                  onChange={(e) => handleSelectRegulation(e.target.value)}
                  disabled={!selection.programme}
                  className="glass-input w-full px-3 py-2 rounded-xl text-[13px] disabled:opacity-55"
                >
                  <option value="">Select Regulation</option>
                  {filterOptions.regulations.map((reg) => (
                    <option key={reg} value={reg}>
                      {reg}
                    </option>
                  ))}
                </select>
              </div>

              {/* 3. Academic Year */}
              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">
                  Academic Year
                </label>
                <select
                  value={selection.academicYear}
                  onChange={(e) => handleSelectAcademicYear(e.target.value)}
                  disabled={!selection.regulation}
                  className="glass-input w-full px-3 py-2 rounded-xl text-[13px] disabled:opacity-55"
                >
                  <option value="">Select Academic Year</option>
                  {filterOptions.academicYears.map((ay) => (
                    <option key={ay} value={ay}>
                      {ay}
                    </option>
                  ))}
                </select>
              </div>

              {/* 4. Batch (Dynamic existing batches + inline New Batch option for fresh cohorts) */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11.5px] font-semibold text-[#475569]">Batch</label>
                  {selection.academicYear && !addingNewBatch && (
                    <button
                      type="button"
                      onClick={() => setAddingNewBatch(true)}
                      className="text-[11px] font-semibold text-[#3975E8] hover:underline inline-flex items-center gap-0.5"
                    >
                      <Plus className="w-3 h-3" />
                      <span>New Batch</span>
                    </button>
                  )}
                </div>
                {addingNewBatch ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newBatchInput}
                      onChange={(e) => setNewBatchInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleApplyNewBatch();
                        }
                      }}
                      placeholder="e.g., 2026-2030"
                      className="glass-input w-full px-2.5 py-2 rounded-xl text-[12.5px]"
                      autoFocus
                    />
                    <button
                      type="button"
                      onClick={handleApplyNewBatch}
                      disabled={!newBatchInput.trim()}
                      className="glass-btn-primary px-2.5 py-2 rounded-xl text-[12px] font-semibold shrink-0"
                    >
                      Set
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingNewBatch(false);
                        setNewBatchInput('');
                      }}
                      className="glass-btn p-2 rounded-xl shrink-0"
                      aria-label="Cancel new batch"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <select
                    value={selection.batch}
                    onChange={(e) => {
                      if (e.target.value === '__ADD_NEW__') {
                        setAddingNewBatch(true);
                      } else {
                        handleSelectBatch(e.target.value);
                      }
                    }}
                    disabled={!selection.academicYear}
                    className="glass-input w-full px-3 py-2 rounded-xl text-[13px] disabled:opacity-55"
                  >
                    <option value="">
                      {selection.academicYear && filterOptions.batches.length === 0
                        ? 'Define a Batch…'
                        : 'Select Batch'}
                    </option>
                    {filterOptions.batches.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                    {selection.academicYear && (
                      <option value="__ADD_NEW__">+ Add New Batch…</option>
                    )}
                  </select>
                )}
              </div>

              {/* 5. Semester */}
              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">
                  Semester
                </label>
                <select
                  value={selection.semester}
                  onChange={(e) => handleSelectSemester(e.target.value)}
                  disabled={!selection.academicYear}
                  className="glass-input w-full px-3 py-2 rounded-xl text-[13px] disabled:opacity-55"
                >
                  <option value="">Select Semester</option>
                  {filterOptions.semesters.map((sem) => (
                    <option key={sem} value={String(sem)}>
                      Semester {sem} (Year {Math.ceil(sem / 2)})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Empty State 1: No Academic Context Selected */}
          {!resolvedContext ? (
            <div className="glass-panel rounded-2xl p-10 text-center">
              <div className="w-12 h-12 rounded-2xl icon-glass-blue flex items-center justify-center mx-auto mb-3">
                <Filter className="w-6 h-6 text-[#3975E8]" />
              </div>
              <h3 className="text-[15.5px] font-semibold text-[#172554]">
                Select an Academic Context to Begin Allocation
              </h3>
              <p className="text-[13px] text-[#64748B] max-w-lg mx-auto mt-1.5 leading-relaxed">
                Choose the Programme, Regulation, Academic Year, Batch, and Semester above to load
                published Theory subjects and assign one primary faculty member to each course.
              </p>
              {filterOptions.programmes.length === 0 && (
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={onOpenCurriculum}
                    className="glass-btn-primary px-4 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Upload & Publish LOCF Curriculum</span>
                  </button>
                </div>
              )}
            </div>
          ) : contextSubjects.length === 0 ? (
            /* Empty State 2: No Subjects Available for Selected Context */
            <div className="glass-panel rounded-2xl p-10 text-center">
              <div className="w-12 h-12 rounded-2xl icon-glass-blue flex items-center justify-center mx-auto mb-3">
                <BookOpen className="w-6 h-6 text-[#3975E8]" />
              </div>
              <h3 className="text-[15.5px] font-semibold text-[#172554]">
                No Published Theory Subjects Available
              </h3>
              <p className="text-[13px] text-[#64748B] max-w-lg mx-auto mt-1.5 leading-relaxed">
                No published Theory subjects were found for{' '}
                <span className="font-semibold text-[#172554]">
                  {formatContextLabel(resolvedContext)}
                </span>
                . Publish the official curriculum subjects first before allocating faculty.
              </p>
              <div className="mt-4">
                <button
                  type="button"
                  onClick={onOpenCurriculum}
                  className="glass-btn-primary px-4 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Open Academic Curriculum</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Data Integrity Warning if Faculty Master has missing/duplicate Faculty IDs */}
              {facultyIdIntegrity.hasIssues && (
                <div className="rounded-2xl bg-amber-50/90 border border-amber-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-[13px] font-semibold text-amber-950">
                        Missing or Duplicate Faculty IDs Detected in Faculty Master
                      </p>
                      <p className="text-[12px] text-amber-800 mt-0.5">
                        Every assigned faculty member must have a unique Faculty ID before
                        allocations can be published.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenFacultyMaster}
                    className="glass-btn px-3.5 py-2 rounded-xl text-[12px] font-semibold shrink-0 inline-flex items-center gap-1.5 text-amber-900"
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>Review Faculty Master</span>
                  </button>
                </div>
              )}

              {/* Empty State 3: No Active Faculty Members Available */}
              {activeFacultyProfiles.length === 0 && (
                <div className="rounded-2xl bg-amber-50/90 border border-amber-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-[13.5px] font-semibold text-amber-950">
                        No Active Faculty Members Available in Faculty Master
                      </p>
                      <p className="text-[12.5px] text-amber-800 mt-0.5">
                        Add or activate faculty profiles in Faculty Master before assigning primary
                        faculty to these subjects.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenFacultyMaster}
                    className="glass-btn-primary px-4 py-2 rounded-xl text-[12.5px] font-semibold shrink-0 inline-flex items-center gap-1.5"
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>Open Faculty Master</span>
                  </button>
                </div>
              )}

              {/* Sticky Context Lifecycle Status & Action Toolbar */}
              <div className="sticky top-3 z-20 glass-panel-strong rounded-2xl p-4 sm:p-5 border border-white/90 shadow-[0_12px_30px_-10px_rgba(23,37,84,0.18)] flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-[14px] font-semibold text-[#172554]">
                      {formatContextLabel(resolvedContext)}
                    </span>
                    {/* Explicit Lifecycle State Indicators: Not Started / Saved as Draft / Published */}
                    {lifecycle.status === 'not_started' && (
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#64748B]">
                        <span className="w-2 h-2 rounded-full bg-slate-400" />
                        Allocation Not Started
                      </span>
                    )}
                    {lifecycle.status === 'draft' && (
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-amber-700">
                        <span className="w-2 h-2 rounded-full bg-amber-500" />
                        Saved as Draft
                        {lifecycle.latestPublishedVersion > 0
                          ? ` (Unpublished changes over v${lifecycle.latestPublishedVersion})`
                          : ''}
                      </span>
                    )}
                    {lifecycle.status === 'published' && (
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-emerald-700">
                        <span className="w-2 h-2 rounded-full bg-emerald-500" />
                        Published · Version v{lifecycle.latestPublishedVersion}
                      </span>
                    )}
                    {hasUnsavedEdits && (
                      <span className="text-[11.5px] font-semibold text-[#3975E8]">
                        • Unsaved edits
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[#64748B] tabular-nums">
                    <span>
                      Assigned:{' '}
                      <strong className="text-[#172554]">
                        {allocationProgress.allocated} / {allocationProgress.total}
                      </strong>{' '}
                      subjects
                    </span>
                    {allocationProgress.unallocated > 0 && (
                      <span className="text-amber-700 font-medium">
                        {allocationProgress.unallocated} awaiting primary faculty
                      </span>
                    )}
                    {lifecycle.lastPublishedAt && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        Last published {formatTimestamp(lifecycle.lastPublishedAt)}
                        {lifecycle.lastPublishedBy ? ` by ${lifecycle.lastPublishedBy}` : ''}
                      </span>
                    )}
                    {savedDraftForContext && (
                      <span>
                        Draft saved {formatTimestamp(savedDraftForContext.updatedAt)} by{' '}
                        {savedDraftForContext.updatedBy}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleCarryForward}
                    className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    title="Load editable faculty suggestions from the most recent matching prior term"
                  >
                    <Copy className="w-3.5 h-3.5 text-[#5A67E8]" />
                    <span>Carry Forward</span>
                  </button>

                  {savedDraftForContext && (
                    <button
                      type="button"
                      onClick={handleDiscardDraft}
                      disabled={discardingDraft}
                      className="glass-btn px-3 py-2 rounded-xl text-[12.5px] font-medium text-rose-700 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{discardingDraft ? 'Discarding…' : 'Discard Draft'}</span>
                    </button>
                  )}

                  {publishedForContext.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setUnpublishContextNote('');
                        setUnpublishContextModalOpen(true);
                      }}
                      disabled={unpublishingContext}
                      className="glass-btn px-3 py-2 rounded-xl text-[12.5px] font-semibold text-amber-800 hover:bg-amber-50/80 inline-flex items-center gap-1.5 cursor-pointer"
                      title="Unpublish all active published allocations in this context"
                    >
                      <EyeOff className="w-3.5 h-3.5" />
                      <span>Unpublish ({publishedForContext.length})</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleSaveDraft()}
                    disabled={savingDraft}
                    className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5 text-[#3975E8]" />
                    <span>{savingDraft ? 'Saving…' : 'Save Draft'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleRequestPublish}
                    disabled={publishing}
                    className="glass-btn-primary px-4 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Publish Allocation</span>
                  </button>
                </div>
              </div>

              {/* Carry Forward Review Banner */}
              {carriedMeta.summary && (
                <div className="rounded-2xl bg-indigo-50/85 border border-indigo-200 p-4 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-[13.5px] font-semibold text-[#172554]">
                        Carry Forward Suggestions Loaded (Editable Draft — Not Published)
                      </p>
                      <p className="text-[12px] text-[#475569] mt-0.5">
                        Source: <span className="font-semibold">{carriedMeta.summary.sourceLabel}</span>{' '}
                        (Version v{carriedMeta.summary.sourceVersion}). Previous records remain untouched.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setCarriedMeta((prev) => ({ ...prev, summary: null }))
                      }
                      className="p-1 rounded-lg hover:bg-white/70 text-[#64748B]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-[12px] tabular-nums pt-0.5">
                    <span className="font-semibold text-emerald-800">
                      {carriedMeta.summary.matchedActiveCount} active faculty matched
                    </span>
                    {carriedMeta.summary.inactiveFlaggedCount > 0 && (
                      <span className="font-semibold text-amber-800">
                        {carriedMeta.summary.inactiveFlaggedCount} inactive faculty flagged &amp; excluded
                      </span>
                    )}
                    {carriedMeta.summary.unmatchedNewCount > 0 && (
                      <span className="font-semibold text-[#3975E8]">
                        {carriedMeta.summary.unmatchedNewCount} new/unmatched subject
                        {carriedMeta.summary.unmatchedNewCount === 1 ? '' : 's'} requiring assignment
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Validation Error Panel (Blocks Publish Until Resolved) */}
              {validationIssues.length > 0 && (
                <div className="rounded-2xl bg-rose-50/90 border border-rose-200 p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 text-rose-900 font-semibold text-[13.5px]">
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                      <span>
                        Publication Blocked — Resolve {validationIssues.length} Issue
                        {validationIssues.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setValidationIssues([])}
                      className="p-1 rounded-lg hover:bg-white/60 text-rose-700"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <ul className="space-y-1.5 text-[12.5px] text-rose-900">
                    {validationIssues.map((issue, idx) => (
                      <li key={`${issue.subjectId}-${idx}`} className="flex items-start gap-2">
                        <span className="font-semibold shrink-0 tabular-nums">
                          {issue.subjectCode}
                        </span>
                        <span className="text-rose-800">
                          ({issue.subjectName}) — {issue.reason}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Primary Subject Allocation Table */}
              <div className="glass-panel rounded-2xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200/70 bg-white/50 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                        <th className="py-3 px-4">Subject Code</th>
                        <th className="py-3 px-4">Subject Name</th>
                        <th className="py-3 px-4">Programme / Regulation</th>
                        <th className="py-3 px-4 whitespace-nowrap">Year / Semester</th>
                        <th className="py-3 px-4 text-center">Credits</th>
                        <th className="py-3 px-4 min-w-[290px]">Assigned Primary Faculty</th>
                        <th className="py-3 px-4 whitespace-nowrap">Allocation Status</th>
                        <th className="py-3 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/60 text-[13px]">
                      {workingEntries.map((entry) => {
                        const isAllocated =
                          Boolean(entry.facultyProfileId) && !entry.inactiveFacultyFlag;
                        const rowErrors = validationBySubjectId.get(entry.subjectId) ?? [];
                        const rowHighlightClass =
                          rowErrors.length > 0
                            ? 'bg-rose-50/55'
                            : !isAllocated
                            ? 'bg-amber-50/35'
                            : 'hover:bg-white/60';

                        return (
                          <tr key={entry.subjectId} className={`transition ${rowHighlightClass}`}>
                            <td className="py-3.5 px-4 font-semibold text-[#172554] tabular-nums whitespace-nowrap align-top">
                              {entry.subjectCode}
                            </td>
                            <td className="py-3.5 px-4 align-top">
                              <div className="font-medium text-[#172554] leading-snug">
                                {entry.subjectName}
                              </div>
                              {entry.unmatchedNewSubject && (
                                <div className="text-[11.5px] font-medium text-[#3975E8] mt-1">
                                  New / unmatched subject — assign a primary faculty member
                                </div>
                              )}
                              {entry.inactiveFacultyFlag && (
                                <div className="text-[11.5px] font-medium text-amber-800 mt-1 flex items-center gap-1">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                                  <span>
                                    Prior faculty ({entry.inactiveFacultyLabel || 'Inactive'}) is
                                    inactive and was not carried forward
                                  </span>
                                </div>
                              )}
                              {rowErrors.length > 0 && (
                                <div className="text-[11.5px] font-medium text-rose-700 mt-1">
                                  {rowErrors.join(' · ')}
                                </div>
                              )}
                            </td>
                            <td className="py-3.5 px-4 align-top whitespace-nowrap">
                              <div className="text-[#172554] font-medium">
                                {resolvedContext.programme}
                              </div>
                              <div className="text-[11.5px] text-[#64748B]">
                                {resolvedContext.regulation}
                              </div>
                            </td>
                            <td className="py-3.5 px-4 align-top whitespace-nowrap tabular-nums text-[#172554]">
                              Year {entry.year} · Sem {entry.semester}
                            </td>
                            <td className="py-3.5 px-4 align-top text-center tabular-nums font-semibold text-[#172554]">
                              {entry.credits}
                            </td>
                            <td className="py-3.5 px-4 align-top">
                              <SearchableFacultySelect
                                facultyProfiles={facultyProfiles}
                                value={
                                  entry.inactiveFacultyFlag ? '' : entry.facultyProfileId || ''
                                }
                                onChange={(nextProfileId) =>
                                  handleAssignFaculty(entry.subjectId, nextProfileId)
                                }
                                placeholder="— Select Primary Faculty —"
                                clearLabel="— Select Primary Faculty —"
                                allowClear
                                disabled={activeFacultyProfiles.length === 0}
                                ariaLabel={`Assign primary faculty for ${entry.subjectCode}`}
                                triggerClassName={
                                  !isAllocated
                                    ? 'border-amber-300/90 bg-white/90'
                                    : 'border-emerald-200/80'
                                }
                              />
                              {isAllocated && entry.facultyEmail && (
                                <div className="text-[11px] text-[#64748B] mt-1 truncate">
                                  {entry.facultyEmail}
                                </div>
                              )}
                              {entry.source === 'carried_forward' && isAllocated && (
                                <div className="text-[11px] text-[#5A67E8] font-medium mt-0.5">
                                  Carried forward from AY {entry.carriedFromAcademicYear} (editable)
                                </div>
                              )}
                            </td>
                            <td className="py-3.5 px-4 align-top whitespace-nowrap">
                              <span
                                className={`inline-flex items-center gap-1.5 text-[12px] font-semibold ${
                                  isAllocated ? 'text-emerald-700' : 'text-amber-700'
                                }`}
                              >
                                <span
                                  className={`w-2 h-2 rounded-full ${
                                    isAllocated ? 'bg-emerald-500' : 'bg-amber-500'
                                  }`}
                                />
                                {isAllocated ? 'Allocated' : 'Not Allocated'}
                              </span>
                            </td>
                            <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                {(() => {
                                  const pubRow = publishedForContext.find(
                                    (p) => p.subjectId === entry.subjectId
                                  );
                                  return pubRow ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setQuickReassignAlloc(pubRow);
                                        setQuickReassignFacultyId(pubRow.facultyProfileId || '');
                                        setQuickReassignReason('');
                                        setBanner(null);
                                      }}
                                      className="glass-btn px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-[#172554] inline-flex items-center gap-1 cursor-pointer"
                                      title="Reassign published subject directly with confirmation"
                                    >
                                      <UserCog className="w-3 h-3 text-[#3975E8]" />
                                      <span>Change Faculty</span>
                                    </button>
                                  ) : null;
                                })()}
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleSaveDraft(workingEntries, entry.subjectCode)
                                  }
                                  disabled={savingDraft}
                                  className="glass-btn px-2.5 py-1.5 rounded-lg text-[12px] font-medium text-[#172554] cursor-pointer"
                                  title="Save current assignment to draft"
                                >
                                  Save
                                </button>
                                {(entry.facultyProfileId || entry.inactiveFacultyFlag) && (
                                  <button
                                    type="button"
                                    onClick={() => handleAssignFaculty(entry.subjectId, '')}
                                    className="glass-btn px-2.5 py-1.5 rounded-lg text-[12px] font-medium text-rose-700 cursor-pointer"
                                    title="Clear assigned faculty for this subject"
                                  >
                                    Clear
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      ) : (
        /* ALLOCATION HISTORY VIEW (STRICTLY READ-ONLY) */
        <div className="space-y-4">
          <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={historyFilterProg}
                onChange={(e) => setHistoryFilterProg(e.target.value)}
                className="glass-input px-3 py-1.5 rounded-xl text-[12.5px]"
              >
                <option value="">All Programmes</option>
                {historyFilterOptions.progs.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <select
                value={historyFilterAY}
                onChange={(e) => setHistoryFilterAY(e.target.value)}
                className="glass-input px-3 py-1.5 rounded-xl text-[12.5px]"
              >
                <option value="">All Academic Years</option>
                {historyFilterOptions.ays.map((ay) => (
                  <option key={ay} value={ay}>
                    AY {ay}
                  </option>
                ))}
              </select>
              <select
                value={historyFilterSem}
                onChange={(e) => setHistoryFilterSem(e.target.value)}
                className="glass-input px-3 py-1.5 rounded-xl text-[12.5px]"
              >
                <option value="">All Semesters</option>
                {historyFilterOptions.sems.map((s) => (
                  <option key={s} value={String(s)}>
                    Semester {s}
                  </option>
                ))}
              </select>
              {(historyFilterProg || historyFilterAY || historyFilterSem) && (
                <button
                  type="button"
                  onClick={() => {
                    setHistoryFilterProg('');
                    setHistoryFilterAY('');
                    setHistoryFilterSem('');
                  }}
                  className="text-[12px] font-medium text-[#3975E8] hover:underline"
                >
                  Clear filters
                </button>
              )}
            </div>
            <span className="text-[12px] text-[#64748B] font-medium">
              Immutable read-only audit records of all published allocations
            </span>
          </div>

          {filteredHistory.length === 0 ? (
            <div className="glass-panel rounded-2xl p-10 text-center">
              <div className="w-12 h-12 rounded-2xl icon-glass-blue flex items-center justify-center mx-auto mb-3">
                <History className="w-6 h-6 text-[#3975E8]" />
              </div>
              <h3 className="text-[15.5px] font-semibold text-[#172554]">
                No Published Allocation History Yet
              </h3>
              <p className="text-[13px] text-[#64748B] max-w-md mx-auto mt-1">
                Every published allocation version is recorded here permanently with its full
                subject-to-faculty assignments and timestamps.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredHistory.map((record) => {
                const isExpanded = expandedHistoryId === record.id;
                return (
                  <div
                    key={record.id}
                    className="glass-panel rounded-2xl overflow-hidden transition"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedHistoryId(isExpanded ? null : record.id)
                      }
                      className="w-full px-5 py-4 text-left flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-white/45 transition"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="text-[14px] font-semibold text-[#172554]">
                            {formatContextLabel({
                              programme: record.programme,
                              regulation: record.regulation,
                              academicYear: record.academicYear,
                              batch: record.batch,
                              semester: record.semester,
                            })}
                          </span>
                          <span
                            className={`text-[12px] font-semibold ${
                              record.contextKey.startsWith('audit_unpub_')
                                ? 'text-amber-700'
                                : record.contextKey.startsWith('audit_reassign_')
                                ? 'text-[#3975E8]'
                                : 'text-emerald-700'
                            }`}
                          >
                            {record.contextKey.startsWith('audit_unpub_')
                              ? `Unpublish Audit · v${record.publishedVersion}`
                              : record.contextKey.startsWith('audit_reassign_')
                              ? `Reassignment Audit · v${record.publishedVersion}`
                              : `Published · Version v${record.publishedVersion}`}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[#64748B] tabular-nums">
                          <span>{record.entries.length} subjects</span>
                          <span>Recorded by {record.publishedBy}</span>
                          <span>{formatTimestamp(record.publishedAt)}</span>
                          <span>Created by {record.createdBy}</span>
                          <span>Modified by {record.modifiedBy}</span>
                        </div>
                        {record.notes && (
                          <p className="text-[12px] text-[#475569] italic pt-0.5">
                            {record.notes}
                          </p>
                        )}
                      </div>

                      <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#3975E8] shrink-0">
                        <span>{isExpanded ? 'Hide Assignments' : 'View Assignments'}</span>
                        {isExpanded ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="border-t border-slate-200/70 bg-white/40">
                        <div className="px-5 py-2.5 border-b border-slate-200/60 flex flex-wrap items-center gap-x-6 gap-y-1 text-[11.5px] text-[#64748B] tabular-nums">
                          <span>Created: {formatTimestamp(record.createdAt)}</span>
                          <span>Updated: {formatTimestamp(record.updatedAt)}</span>
                          <span>Published: {formatTimestamp(record.publishedAt)}</span>
                          <span>Status: Published (Read-Only Snapshot)</span>
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left border-collapse text-[12.5px]">
                            <thead>
                              <tr className="border-b border-slate-200/70 bg-white/55 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                                <th className="py-2.5 px-5">Subject Code</th>
                                <th className="py-2.5 px-4">Subject Name</th>
                                <th className="py-2.5 px-4">Year / Sem</th>
                                <th className="py-2.5 px-4 text-center">Credits</th>
                                <th className="py-2.5 px-4">Primary Faculty</th>
                                <th className="py-2.5 px-5">Faculty ID & Email</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200/55">
                              {record.entries.map((item) => (
                                <tr key={`${record.id}-${item.subjectId}`}>
                                  <td className="py-2.5 px-5 font-semibold text-[#172554] tabular-nums whitespace-nowrap">
                                    {item.subjectCode}
                                  </td>
                                  <td className="py-2.5 px-4 text-[#172554]">{item.subjectName}</td>
                                  <td className="py-2.5 px-4 text-[#475569] tabular-nums whitespace-nowrap">
                                    Year {item.year} · Sem {item.semester}
                                  </td>
                                  <td className="py-2.5 px-4 text-center font-semibold text-[#172554] tabular-nums">
                                    {item.credits}
                                  </td>
                                  <td className="py-2.5 px-4 font-medium text-[#172554]">
                                    {item.facultyDisplayName}
                                  </td>
                                  <td className="py-2.5 px-5 text-[#475569]">
                                    {item.facultyCode} · {item.facultyEmail}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Confirm Publish Allocation Modal */}
      {publishModalOpen && resolvedContext && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel-strong rounded-3xl w-full max-w-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-white/80 flex items-center justify-between">
              <div>
                <h3 className="text-[16px] font-semibold text-[#172554]">
                  Publish Faculty Allocation (Version v{lifecycle.latestPublishedVersion + 1})
                </h3>
                <p className="text-[12px] text-[#64748B] mt-0.5">
                  {formatContextLabel(resolvedContext)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPublishModalOpen(false)}
                className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="glass-subsurface rounded-2xl p-4 space-y-1.5 text-[12.5px]">
                <div className="flex items-center justify-between">
                  <span className="text-[#64748B]">Subjects Validated</span>
                  <span className="font-semibold text-[#172554] tabular-nums">
                    {contextSubjects.length} / {contextSubjects.length} Allocated
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#64748B]">Publication Version</span>
                  <span className="font-semibold text-emerald-700 tabular-nums">
                    Version v{lifecycle.latestPublishedVersion + 1}
                  </span>
                </div>
                <p className="text-[12px] text-[#475569] pt-1 leading-relaxed">
                  Publishing immediately activates Faculty Portal access for each assigned primary
                  faculty member and permanently archives this version in Allocation History.
                </p>
              </div>

              {pendingReassignments.length > 0 && (
                <div className="rounded-2xl bg-amber-50/90 border border-amber-200 p-3.5 space-y-1.5">
                  <p className="text-[12.5px] font-semibold text-amber-950">
                    Reassignment Notice ({pendingReassignments.length} subject
                    {pendingReassignments.length === 1 ? '' : 's'})
                  </p>
                  <p className="text-[12px] text-amber-900">
                    Previously assigned faculty will immediately lose access to create or submit new
                    papers for these subjects, while historical questions and submissions remain
                    preserved under original authorship:
                  </p>
                  <ul className="space-y-1 text-[12px] text-amber-950 pt-1">
                    {pendingReassignments.map((ch) => (
                      <li key={ch.subjectCode}>
                        <span className="font-semibold">{ch.subjectCode}</span>: {ch.previousFaculty}{' '}
                        → <span className="font-semibold">{ch.newFaculty}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <label className="block text-[12px] font-semibold text-[#172554] mb-1">
                  Publication Note (Optional)
                </label>
                <textarea
                  value={publishNote}
                  onChange={(e) => setPublishNote(e.target.value)}
                  rows={2}
                  placeholder="Optional committee reference or revision note…"
                  className="glass-input w-full rounded-xl px-3 py-2 text-[12.5px]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPublishModalOpen(false)}
                  className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmPublish}
                  disabled={publishing}
                  className="glass-btn-primary px-5 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{publishing ? 'Publishing…' : 'Confirm & Publish Allocation'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Quick Single-Subject Published Reassignment (Manage by Context) */}
      {quickReassignAlloc && (() => {
        const currentLabel = formatFacultyDisplayWithId(
          quickReassignAlloc.facultyDisplayName,
          quickReassignAlloc.facultyCode,
          quickReassignAlloc.facultyUsername
        );
        const targetProfile = quickReassignFacultyId
          ? facultyById.get(quickReassignFacultyId) ?? null
          : null;
        const targetLabel = targetProfile
          ? formatFacultyDisplayWithId(
              targetProfile.fullName,
              targetProfile.facultyCode,
              targetProfile.username
            )
          : '—';
        const isInvalid =
          !targetProfile ||
          !targetProfile.active ||
          targetProfile.id === quickReassignAlloc.facultyProfileId;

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
                      {quickReassignAlloc.subjectCode} —{' '}
                      {quickReassignAlloc.subjectName || quickReassignAlloc.subjectCode}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setQuickReassignAlloc(null)}
                  disabled={savingQuickReassign}
                  className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-6 space-y-4">
                <div className="glass-subsurface rounded-2xl p-3.5 text-[12.5px] space-y-1">
                  <div className="flex justify-between gap-2">
                    <span className="text-[#64748B]">Currently Assigned</span>
                    <span className="font-semibold text-[#172554]">{currentLabel}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#64748B]">Status</span>
                    <span className="font-semibold text-emerald-700">Published</span>
                  </div>
                </div>

                <div>
                  <label className="block text-[12px] font-semibold text-[#172554] mb-1.5">
                    Select New Eligible Active Faculty
                  </label>
                  <SearchableFacultySelect
                    facultyProfiles={facultyProfiles}
                    value={quickReassignFacultyId}
                    onChange={setQuickReassignFacultyId}
                    placeholder="— Search & Select Faculty —"
                    allowClear={false}
                    ariaLabel={`Reassign faculty for ${quickReassignAlloc.subjectCode}`}
                  />
                  {targetProfile && (
                    <p className="text-[11.5px] text-[#64748B] mt-1">
                      Official Email:{' '}
                      <span className="font-medium text-[#172554]">{targetProfile.email}</span>
                    </p>
                  )}
                </div>

                {!isInvalid && (
                  <div className="rounded-2xl bg-amber-50/90 border border-amber-200 p-3.5 text-[12px] text-amber-950 space-y-1">
                    <p className="font-semibold">
                      Reassignment: {currentLabel} → {targetLabel}
                    </p>
                    <p className="leading-relaxed">
                      Updates this existing published allocation immediately. The previous faculty
                      loses access for new work while historical records remain intact, and the
                      change is logged in Allocation History.
                    </p>
                  </div>
                )}

                <div>
                  <label className="block text-[12px] font-semibold text-[#172554] mb-1">
                    Reassignment Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={quickReassignReason}
                    onChange={(e) => setQuickReassignReason(e.target.value)}
                    placeholder="Optional note for this reassignment…"
                    className="glass-input w-full rounded-xl px-3 py-2 text-[12.5px]"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setQuickReassignAlloc(null)}
                    disabled={savingQuickReassign}
                    className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={savingQuickReassign || isInvalid}
                    onClick={async () => {
                      if (!targetProfile) return;
                      setSavingQuickReassign(true);
                      setBanner(null);
                      try {
                        const res = await onReassignFacultyAllocation({
                          allocation: quickReassignAlloc,
                          newFaculty: targetProfile,
                          reason: quickReassignReason,
                        });
                        setQuickReassignAlloc(null);
                        setBanner({
                          type: 'success',
                          message: `Reassigned ${quickReassignAlloc.subjectCode} from ${res.previousFacultyLabel} to ${res.newFacultyLabel}. Faculty Portal access updated immediately and logged in Allocation History.`,
                        });
                      } catch (err) {
                        setBanner({
                          type: 'error',
                          message:
                            err instanceof Error ? err.message : 'Failed to reassign faculty.',
                        });
                      } finally {
                        setSavingQuickReassign(false);
                      }
                    }}
                    className="glass-btn-primary px-5 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>
                      {savingQuickReassign ? 'Saving Reassignment…' : 'Confirm Reassignment'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal: Confirm Unpublish Context Allocations */}
      {unpublishContextModalOpen && resolvedContext && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel-strong rounded-3xl w-full max-w-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-white/80 flex items-center justify-between">
              <div>
                <h3 className="text-[15.5px] font-semibold text-[#172554]">
                  Unpublish Context Allocations
                </h3>
                <p className="text-[12px] text-[#64748B] mt-0.5">
                  {formatContextLabel(resolvedContext)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setUnpublishContextModalOpen(false)}
                disabled={unpublishingContext}
                className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div className="rounded-2xl bg-amber-50/90 border border-amber-200 p-3.5 text-[12.5px] text-amber-950 leading-relaxed">
                Unpublishing reverts <strong>{publishedForContext.length}</strong> published
                allocation(s) in this context to Draft and immediately revokes Faculty Portal
                access until re-published. Historical Question Bank items and submissions remain
                preserved, and this action is recorded in Allocation History.
              </div>
              <div>
                <label className="block text-[12px] font-semibold text-[#172554] mb-1">
                  Audit Note (Optional)
                </label>
                <input
                  type="text"
                  value={unpublishContextNote}
                  onChange={(e) => setUnpublishContextNote(e.target.value)}
                  placeholder="Optional reason for unpublishing…"
                  className="glass-input w-full rounded-xl px-3 py-2 text-[12.5px]"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setUnpublishContextModalOpen(false)}
                  disabled={unpublishingContext}
                  className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={unpublishingContext}
                  onClick={async () => {
                    setUnpublishingContext(true);
                    setBanner(null);
                    try {
                      const res = await onUnpublishAllocations({
                        targetAllocations: publishedForContext,
                        notes: unpublishContextNote.trim() || undefined,
                      });
                      setUnpublishContextModalOpen(false);
                      setBanner({
                        type: 'success',
                        message: `Unpublished ${res.unpublishedCount} allocation(s) for ${formatContextLabel(
                          resolvedContext
                        )}. Faculty Portal access revoked until re-published.`,
                      });
                    } catch (err) {
                      setBanner({
                        type: 'error',
                        message:
                          err instanceof Error ? err.message : 'Unable to unpublish allocations.',
                      });
                    } finally {
                      setUnpublishingContext(false);
                    }
                  }}
                  className="px-5 py-2 rounded-xl text-[12.5px] font-semibold bg-amber-600 hover:bg-amber-700 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <EyeOff className="w-3.5 h-3.5" />
                  <span>
                    {unpublishingContext
                      ? 'Unpublishing…'
                      : `Confirm & Unpublish (${publishedForContext.length})`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
