import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  FileSpreadsheet,
  Library,
  Loader2,
  Plus,
  Power,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import { getCreditTier, toRomanNumeral } from '../rules/pci2026';
import { isEligibleTheorySubject } from '../services/allocationLogic';
import {
  auditPracticalCurriculumSubjects,
  buildCurriculumSubjectKey,
  detectPracticalOrNonTheorySubject,
} from '../services/curriculumReconciliation';
import { createBlankSubject } from '../services/locfParser';
import {
  buildSubjectActivationRecord,
  downloadSubjectRegistryExcel,
  getCurriculumMappingSummary,
  resolveSubjectActivationStatus,
  type ResolvedSubjectActivation,
} from '../services/subjectRegistry';
import {
  isCloudSyncEnabled,
  syncEngine,
  type PracticalCurriculumCleanupResult,
} from '../services/syncEngine';
import {
  formatSemesterWithPeriod,
  getSemesterPeriodInfo,
  normalizeBatchKey,
  resolveAcademicYearOptions,
  resolveCurrentAcademicYear,
  resolveInstitutionalBatchOptions,
} from '../services/academicYearRegistry';
import type {
  AcademicYearRecord,
  AllocationDraft,
  AllocationHistoryRecord,
  AuthUser,
  CurriculumBatch,
  CurriculumSubjectMapping,
  DraftPaper,
  InstitutionalSettings,
  QuestionRecord,
  Subject,
  SubjectActivation,
  SubjectAllocation,
  SubmittedPaper,
} from '../types/exam';
import { AcademicYearManagerModal } from './AcademicYearManagerModal';
import { SubjectDetailInspectorModal } from './SubjectDetailInspectorModal';
import { SubjectEditorModal } from './SubjectEditorModal';

interface AdminSubjectsViewProps {
  user: AuthUser;
  settings: InstitutionalSettings;
  academicYears?: AcademicYearRecord[];
  batches?: CurriculumBatch[];
  subjects: Subject[];
  subjectActivations: SubjectActivation[];
  allocations?: SubjectAllocation[];
  allocationDrafts?: AllocationDraft[];
  allocationHistory?: AllocationHistoryRecord[];
  questions?: QuestionRecord[];
  drafts?: DraftPaper[];
  submissions?: SubmittedPaper[];
  subjectMappings?: CurriculumSubjectMapping[];
  onSaveSubject: (subject: Subject) => Promise<void>;
  onSaveAcademicYear?: (
    record: AcademicYearRecord,
    onStage?: (stage: 'saving' | 'verifying') => void
  ) => Promise<{
    saved: AcademicYearRecord;
    academicYears: AcademicYearRecord[];
    serverConfirmed: boolean;
  }>;
  onRegistrySynced?: (subjects: Subject[], activations: SubjectActivation[]) => void;
  onNavigateCurriculum: () => void;
  onOpenFacultyAllocation?: () => void;
}

interface RegistryRow {
  subject: Subject;
  activation: ResolvedSubjectActivation;
  curriculum: ReturnType<typeof getCurriculumMappingSummary>;
  allocationCount: number;
}

interface BulkConfirmState {
  targetActive: boolean;
  rows: RegistryRow[];
}

function compareRegulationsNewestFirst(a: string, b: string): number {
  const yearA = Number((a.match(/(19|20)\d{2}/) || [])[0] || 0);
  const yearB = Number((b.match(/(19|20)\d{2}/) || [])[0] || 0);
  if (yearA !== yearB) return yearB - yearA;
  return a.localeCompare(b);
}

export const AdminSubjectsView: React.FC<AdminSubjectsViewProps> = ({
  user,
  settings,
  academicYears = [],
  batches = [],
  subjects,
  subjectActivations,
  allocations = [],
  allocationDrafts = [],
  allocationHistory = [],
  questions = [],
  drafts = [],
  submissions = [],
  subjectMappings = [],
  onSaveSubject,
  onSaveAcademicYear,
  onRegistrySynced,
  onNavigateCurriculum,
  onOpenFacultyAllocation,
}) => {
  // Authoritative Firestore load & write states (quiet when idle — never masks read errors as empty)
  const [loadPhase, setLoadPhase] = useState<'idle' | 'initial_loading' | 'refreshing'>('idle');
  const [syncError, setSyncError] = useState<string | null>(null);

  // Target Examination Academic Year & Admission Batch (independent dimensions for Active/Inactive status)
  const [selectedAcademicYear, setSelectedAcademicYear] = useState<string>(
    () => resolveCurrentAcademicYear(academicYears, settings.defaultAcademicYear) || '2026-2027'
  );
  const [selectedBatch, setSelectedBatch] = useState<string>('');
  const [customBatches, setCustomBatches] = useState<string[]>([]);
  const [addingCustomBatch, setAddingCustomBatch] = useState(false);
  const [customBatchInput, setCustomBatchInput] = useState('');
  const [ayManagerOpen, setAyManagerOpen] = useState(false);

  // Read-only registry filters (changing filters NEVER mutates subject status or deletes records)
  const [programmeFilter, setProgrammeFilter] = useState<string>('ALL');
  const [regulationFilter, setRegulationFilter] = useState<string>('ALL');
  const [yearFilter, setYearFilter] = useState<string>('ALL');
  const [semesterFilter, setSemesterFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Row selection for semester-based / bulk activation
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Modals & action feedback
  const [viewingSubjectRow, setViewingSubjectRow] = useState<RegistryRow | null>(null);
  const [inspectingCurriculumSubject, setInspectingCurriculumSubject] = useState<Subject | null>(
    null
  );
  const [addingSubjectDraft, setAddingSubjectDraft] = useState<Subject | null>(null);
  const [bulkConfirm, setBulkConfirm] = useState<BulkConfirmState | null>(null);

  // Explicit write progress states: Saving… -> Verifying… -> idle
  const [togglingSubjectId, setTogglingSubjectId] = useState<string | null>(null);
  const [toggleWriteStage, setToggleWriteStage] = useState<'idle' | 'saving' | 'verifying'>('idle');
  const [bulkWriteStage, setBulkWriteStage] = useState<'idle' | 'saving' | 'verifying'>('idle');
  const [bulkProgress, setBulkProgress] = useState<{
    completed: number;
    total: number;
    code: string;
  } | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);

  // Practical exclusion audit & cleanup
  const [showPracticalAuditDetails, setShowPracticalAuditDetails] = useState(false);
  const [cleaningPracticals, setCleaningPracticals] = useState(false);
  const [practicalCleanupResult, setPracticalCleanupResult] =
    useState<PracticalCurriculumCleanupResult | null>(null);

  // Status banner (brief, dismissible — clears automatically into a quiet idle UI)
  const [statusBanner, setStatusBanner] = useState<{
    tone: 'success' | 'warning' | 'error';
    title: string;
    detail: string;
  } | null>(null);

  // Stable refs preventing parent callback re-creation from re-triggering Firestore reads
  const onRegistrySyncedRef = useRef(onRegistrySynced);
  onRegistrySyncedRef.current = onRegistrySynced;
  const userRef = useRef(user);
  userRef.current = user;
  const mountedRef = useRef(true);
  const inFlightLoadRef = useRef(false);
  const initialLoadSessionKeyRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const cloudEnabled = isCloudSyncEnabled(user);
  const loadSessionKey = `${user.id}:${user.authProvider}:${cloudEnabled ? 'cloud' : 'local'}`;

  // Authoritative Firestore refresh (runs strictly once on mount or when explicitly requested by user)
  const refreshRegistryFromFirestore = useCallback(
    async (mode: 'initial' | 'manual') => {
      const activeUser = userRef.current;
      if (!isCloudSyncEnabled(activeUser)) return;
      if (inFlightLoadRef.current) return;
      inFlightLoadRef.current = true;
      setLoadPhase(mode === 'initial' ? 'initial_loading' : 'refreshing');
      setSyncError(null);
      try {
        const result = await syncEngine.loadSubjectRegistryFromServer(activeUser);
        if (!mountedRef.current) return;
        onRegistrySyncedRef.current?.(result.subjects, result.subjectActivations);
        if (mode === 'manual') {
          const theoryTotal = result.subjects.filter((s) => {
            const c = detectPracticalOrNonTheorySubject(s);
            return !c.isPractical && !c.isNonTheory && isEligibleTheorySubject(s);
          }).length;
          setStatusBanner({
            tone: 'success',
            title: 'Subject Registry Updated',
            detail: `Loaded ${theoryTotal} eligible Theory subject(s) and ${result.subjectActivations.length} examination activation record(s).`,
          });
        }
      } catch (err) {
        if (!mountedRef.current) return;
        setSyncError(
          err instanceof Error
            ? err.message
            : 'Unable to read Subject Registry records from Firestore.'
        );
      } finally {
        inFlightLoadRef.current = false;
        if (mountedRef.current) {
          setLoadPhase('idle');
        }
      }
    },
    []
  );

  // Execute initial server load strictly once per authenticated session on mount (no polling / no re-render loop)
  useEffect(() => {
    if (!cloudEnabled) return;
    if (initialLoadSessionKeyRef.current === loadSessionKey) return;
    initialLoadSessionKeyRef.current = loadSessionKey;
    void refreshRegistryFromFirestore('initial');
  }, [cloudEnabled, loadSessionKey, refreshRegistryFromFirestore]);

  const isLoadingRegistry = loadPhase !== 'idle';
  const bulkSaving = bulkWriteStage !== 'idle';

  // Eligible Theory subjects sourced directly from Academic Curriculum (zero duplication)
  const theorySubjects = useMemo(() => {
    return subjects
      .filter((s) => {
        const c = detectPracticalOrNonTheorySubject(s);
        return !c.isPractical && !c.isNonTheory && isEligibleTheorySubject(s);
      })
      .sort((a, b) => {
        const progCmp = (a.programme || '').localeCompare(b.programme || '');
        if (progCmp !== 0) return progCmp;
        const regCmp = compareRegulationsNewestFirst(a.regulation || '', b.regulation || '');
        if (regCmp !== 0) return regCmp;
        if (a.semester !== b.semester) return a.semester - b.semester;
        return (a.code || '').localeCompare(b.code || '');
      });
  }, [subjects]);

  // Practical / non-Theory audit across Firestore curriculum
  const practicalAudit = useMemo(
    () =>
      auditPracticalCurriculumSubjects({
        subjects,
        allocations,
        questions,
        drafts,
        submissions,
        subjectMappings,
      }),
    [subjects, allocations, questions, drafts, submissions, subjectMappings]
  );

  // Dynamic Academic Year options strictly from central Academic Year Registry merged compatibly with existing records
  const academicYearOptions = useMemo(
    () =>
      resolveAcademicYearOptions({
        registry: academicYears,
        extraValues: [
          settings.defaultAcademicYear,
          selectedAcademicYear,
          ...batches.map((b) => b.academicYear),
          ...theorySubjects.map((s) => s.academicYear),
          ...subjectActivations.map((a) => a.academicYear),
          ...allocations.map((alloc) => alloc.academicYear),
        ],
        includeInactive: true,
        preserveValue: selectedAcademicYear,
        fallbackDefault: settings.defaultAcademicYear,
      }),
    [
      academicYears,
      settings.defaultAcademicYear,
      selectedAcademicYear,
      batches,
      theorySubjects,
      subjectActivations,
      allocations,
    ]
  );

  const availableProgrammes = useMemo(
    () => Array.from(new Set(theorySubjects.map((s) => s.programme).filter(Boolean))).sort(),
    [theorySubjects]
  );

  const availableRegulations = useMemo(
    () =>
      Array.from(
        new Set(
          theorySubjects
            .filter((s) => programmeFilter === 'ALL' || s.programme === programmeFilter)
            .map((s) => s.regulation)
            .filter(Boolean)
        )
      ).sort(compareRegulationsNewestFirst),
    [theorySubjects, programmeFilter]
  );

  const availableYears = useMemo(
    () => Array.from(new Set(theorySubjects.map((s) => s.year))).sort((a, b) => a - b),
    [theorySubjects]
  );

  const availableSemesters = useMemo(
    () =>
      Array.from(
        new Set(
          theorySubjects
            .filter((s) => yearFilter === 'ALL' || String(s.year) === yearFilter)
            .map((s) => s.semester)
        )
      ).sort((a, b) => a - b),
    [theorySubjects, yearFilter]
  );

  // Dynamic Admission Batch options populated strictly from live institutional records + Admin-added batches
  const availableBatches = useMemo(
    () =>
      resolveInstitutionalBatchOptions({
        subjectActivations,
        allocations,
        allocationDrafts,
        allocationHistory,
        submissions,
        drafts,
        extraValues: [selectedBatch, ...customBatches],
        programme: programmeFilter !== 'ALL' ? programmeFilter : undefined,
        regulation: regulationFilter !== 'ALL' ? regulationFilter : undefined,
        academicYear: selectedAcademicYear,
      }),
    [
      subjectActivations,
      allocations,
      allocationDrafts,
      allocationHistory,
      submissions,
      drafts,
      selectedBatch,
      customBatches,
      programmeFilter,
      regulationFilter,
      selectedAcademicYear,
    ]
  );

  // Automatically adopt the first existing institutional batch once loaded if none selected yet
  useEffect(() => {
    if (!selectedBatch && availableBatches.length > 0) {
      setSelectedBatch(availableBatches[0]);
    }
  }, [selectedBatch, availableBatches]);

  const handleApplyCustomBatch = () => {
    const trimmed = customBatchInput.trim().slice(0, 80);
    if (!trimmed) return;
    const key = normalizeBatchKey(trimmed);
    const existingMatch = availableBatches.find((b) => normalizeBatchKey(b) === key);
    const chosen = existingMatch || trimmed;
    if (!existingMatch) {
      setCustomBatches((prev) => [...prev, chosen]);
    }
    setSelectedBatch(chosen);
    setCustomBatchInput('');
    setAddingCustomBatch(false);
  };

  // Allocation counts per subjectId (for informational display in Subject Detail modal)
  const allocationCountsBySubject = useMemo(() => {
    const map = new Map<string, number>();
    for (const alloc of allocations) {
      map.set(alloc.subjectId, (map.get(alloc.subjectId) || 0) + 1);
    }
    return map;
  }, [allocations]);

  // Build resolved registry rows for the selected Academic Year + Batch
  const allRegistryRows: RegistryRow[] = useMemo(() => {
    const batchArg = selectedBatch.trim() || undefined;
    return theorySubjects.map((sub) => ({
      subject: sub,
      activation: resolveSubjectActivationStatus(
        sub,
        subjectActivations,
        selectedAcademicYear,
        batchArg
      ),
      curriculum: getCurriculumMappingSummary(sub),
      allocationCount: allocationCountsBySubject.get(sub.id) || 0,
    }));
  }, [
    theorySubjects,
    subjectActivations,
    selectedAcademicYear,
    selectedBatch,
    allocationCountsBySubject,
  ]);

  // Filtered rows (strictly read-only filtering)
  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allRegistryRows.filter((row) => {
      const s = row.subject;
      if (programmeFilter !== 'ALL' && s.programme !== programmeFilter) return false;
      if (regulationFilter !== 'ALL' && s.regulation !== regulationFilter) return false;
      if (yearFilter !== 'ALL' && String(s.year) !== yearFilter) return false;
      if (semesterFilter !== 'ALL' && String(s.semester) !== semesterFilter) return false;
      if (statusFilter === 'ACTIVE' && !row.activation.active) return false;
      if (statusFilter === 'INACTIVE' && row.activation.active) return false;
      if (q) {
        const hay = `${s.code} ${s.name} ${s.category} ${s.programme} ${s.regulation}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    allRegistryRows,
    programmeFilter,
    regulationFilter,
    yearFilter,
    semesterFilter,
    statusFilter,
    searchQuery,
  ]);

  // KPI metrics scoped to current Academic Year
  const totalActiveCount = useMemo(
    () => allRegistryRows.filter((r) => r.activation.active).length,
    [allRegistryRows]
  );
  const totalInactiveCount = allRegistryRows.length - totalActiveCount;
  const totalLinkedCompleteCount = useMemo(
    () => allRegistryRows.filter((r) => r.curriculum.status === 'complete').length,
    [allRegistryRows]
  );

  // Visible selection helpers
  const visibleRowMap = useMemo(
    () => new Map(filteredRows.map((r) => [r.subject.id, r])),
    [filteredRows]
  );
  const selectedVisibleRows = useMemo(
    () => filteredRows.filter((r) => selectedIds.has(r.subject.id)),
    [filteredRows, selectedIds]
  );
  const allVisibleSelected =
    filteredRows.length > 0 && selectedVisibleRows.length === filteredRows.length;

  // Keep selectedIds pruned to existing visible rows when filters change (prevents accidental out-of-view bulk mutations)
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleRowMap.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [visibleRowMap]);

  const toggleRowSelection = (subjectId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(subjectId)) next.delete(subjectId);
      else next.add(subjectId);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredRows.map((r) => r.subject.id)));
    }
  };

  // --- Individual Subject Activate / Deactivate (Strictly Batch-Scoped) ---
  const handleToggleSingleActivation = async (row: RegistryRow, targetActive: boolean) => {
    const effectiveBatch = selectedBatch.trim();
    if (!effectiveBatch) {
      setStatusBanner({
        tone: 'warning',
        title: 'Batch Selection Required',
        detail:
          'Select an existing admission Batch or add a new Batch before activating or deactivating subjects so examination eligibility remains strictly batch-specific.',
      });
      setAddingCustomBatch(true);
      return;
    }

    setTogglingSubjectId(row.subject.id);
    setToggleWriteStage('saving');
    setStatusBanner(null);
    try {
      const record = buildSubjectActivationRecord({
        subject: row.subject,
        academicYear: selectedAcademicYear,
        batch: effectiveBatch,
        active: targetActive,
        updatedBy: user.email || user.displayName || user.username,
      });

      const res = await syncEngine.saveSubjectActivationWithReadback(record, user, (stage) => {
        if (mountedRef.current) setToggleWriteStage(stage);
      });
      if (!mountedRef.current) return;
      const nextActivations = subjectActivations.some((a) => a.id === res.activation.id)
        ? subjectActivations.map((a) => (a.id === res.activation.id ? res.activation : a))
        : [...subjectActivations, res.activation];
      onRegistrySyncedRef.current?.(subjects, nextActivations);

      if (viewingSubjectRow?.subject.id === row.subject.id) {
        setViewingSubjectRow({
          ...row,
          activation: {
            active: res.activation.active,
            isExplicit: true,
            record: res.activation,
            scope: 'batch',
            legacyUnscopedRecord: row.activation.legacyUnscopedRecord,
          },
        });
      }

      const periodInfo = getSemesterPeriodInfo(row.subject.semester);
      setStatusBanner({
        tone: 'success',
        title: targetActive ? 'Subject Activated for Examinations' : 'Subject Deactivated',
        detail: `${row.subject.code} — ${row.subject.name} is now ${
          targetActive ? 'Active' : 'Inactive'
        } for AY ${selectedAcademicYear} · Batch ${effectiveBatch} (Semester ${periodInfo.roman}, ${
          periodInfo.periodLabel
        })${
          res.serverConfirmed ? ' and confirmed on server.' : ' locally.'
        } Other batches, Academic Curriculum, and historical records remain untouched.`,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setStatusBanner({
        tone: 'error',
        title: 'Activation Update Failed',
        detail: err instanceof Error ? err.message : 'Unable to update subject examination status.',
      });
    } finally {
      if (mountedRef.current) {
        setTogglingSubjectId(null);
        setToggleWriteStage('idle');
      }
    }
  };

  // --- Bulk Activation / Deactivation (Executed ONLY after Confirmation Modal) ---
  const handleConfirmBulkActivation = async () => {
    if (!bulkConfirm || bulkConfirm.rows.length === 0) return;
    const effectiveBatch = selectedBatch.trim();
    if (!effectiveBatch) {
      setBulkConfirm(null);
      setStatusBanner({
        tone: 'warning',
        title: 'Batch Selection Required',
        detail: 'Select or enter an admission Batch before applying bulk activation changes.',
      });
      setAddingCustomBatch(true);
      return;
    }

    const { targetActive, rows } = bulkConfirm;
    setBulkWriteStage('saving');
    setBulkProgress({ completed: 0, total: rows.length, code: rows[0]?.subject.code || '' });

    try {
      const records = rows.map((row) =>
        buildSubjectActivationRecord({
          subject: row.subject,
          academicYear: selectedAcademicYear,
          batch: effectiveBatch,
          active: targetActive,
          updatedBy: user.email || user.displayName || user.username,
        })
      );

      const result = await syncEngine.saveSubjectActivationsBulkWithReadback({
        records,
        user,
        onProgress: (completed, total, code) => {
          if (mountedRef.current) setBulkProgress({ completed, total, code });
        },
        onStage: (stage) => {
          if (mountedRef.current) setBulkWriteStage(stage);
        },
      });
      if (!mountedRef.current) return;

      onRegistrySyncedRef.current?.(subjects, result.refreshedActivations);
      setSelectedIds(new Set());
      setBulkConfirm(null);

      if (result.failedWrites.length === 0 && result.serverReadbackMismatchedIds.length === 0) {
        setStatusBanner({
          tone: 'success',
          title: targetActive
            ? `Activated ${result.savedCount} Subject(s) for AY ${selectedAcademicYear} · Batch ${effectiveBatch}`
            : `Deactivated ${result.savedCount} Subject(s) for AY ${selectedAcademicYear} · Batch ${effectiveBatch}`,
          detail: `All ${result.serverReadbackConfirmedCount} batch-scoped activation record(s) confirmed via server readback. Other batches, Academic Curriculum, existing allocations, and historical exam data remain untouched.`,
        });
      } else {
        setStatusBanner({
          tone: 'warning',
          title: 'Bulk Activation Partially Completed',
          detail: `Saved ${result.savedCount} of ${records.length}; ${result.failedWrites.length} failed write(s); ${result.serverReadbackMismatchedIds.length} unconfirmed on server readback.`,
        });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setStatusBanner({
        tone: 'error',
        title: 'Bulk Status Update Failed',
        detail: err instanceof Error ? err.message : 'Unable to save bulk subject activation.',
      });
    } finally {
      if (mountedRef.current) {
        setBulkWriteStage('idle');
        setBulkProgress(null);
      }
    }
  };

  // --- Secondary Action: Add Missing Theory Subject (Guarded against Practical & Duplicates) ---
  const openAddMissingSubjectModal = () => {
    const prog =
      programmeFilter !== 'ALL' ? programmeFilter : availableProgrammes[0] || 'B.Pharm';
    const reg =
      regulationFilter !== 'ALL' ? regulationFilter : availableRegulations[0] || 'PCI 2026';
    const blank = createBlankSubject(selectedAcademicYear, undefined, prog, reg);
    setAddingSubjectDraft({ ...blank, published: true, classification: 'Theory' });
  };

  const handleSaveMissingSubject = async (draft: Subject) => {
    const nonTheory = detectPracticalOrNonTheorySubject(draft);
    if (nonTheory.isPractical || nonTheory.isNonTheory) {
      throw new Error(
        `Blocked: "${draft.code} — ${draft.name}" is classified as Practical / Non-Theory (${nonTheory.reason}). Subject Management accepts eligible Theory subjects only.`
      );
    }

    // Check existing Academic Curriculum for duplicate (code + programme + regulation)
    const candidateKey = buildCurriculumSubjectKey(draft.code, draft.programme, draft.regulation);
    const duplicate = subjects.find(
      (s) => buildCurriculumSubjectKey(s.code, s.programme, s.regulation) === candidateKey
    );
    if (duplicate) {
      throw new Error(
        `Duplicate subject detected: ${duplicate.code} (${duplicate.programme} · ${duplicate.regulation}) already exists in Academic Curriculum. Edit the existing curriculum record instead of creating a duplicate.`
      );
    }

    const readySubject: Subject = {
      ...draft,
      published: true,
      classification: 'Theory',
    };

    if (isCloudSyncEnabled(user)) {
      const res = await syncEngine.saveSingleCurriculumSubjectWithReadback(readySubject, user);
      const nextSubjects = [...subjects, res.subject];
      onRegistrySynced?.(nextSubjects, subjectActivations);
      setStatusBanner({
        tone: 'success',
        title: 'Missing Theory Subject Added to Academic Curriculum',
        detail: `${res.subject.code} — ${res.subject.name} (${res.subject.programme} · ${res.subject.regulation}) saved${
          res.serverConfirmed ? ' and verified on Firestore server readback.' : ' locally.'
        }`,
      });
    } else {
      await onSaveSubject(readySubject);
      setStatusBanner({
        tone: 'success',
        title: 'Missing Theory Subject Added',
        detail: `${readySubject.code} — ${readySubject.name} added to Academic Curriculum and Subject Registry.`,
      });
    }
  };

  // --- Excel Export (.xlsx) ---
  const handleExportExcel = async () => {
    if (filteredRows.length === 0) return;
    setExportingExcel(true);
    try {
      const ctxParts = [
        programmeFilter !== 'ALL' ? programmeFilter : null,
        regulationFilter !== 'ALL' ? regulationFilter : null,
        selectedAcademicYear,
        selectedBatch.trim() ? `Batch_${selectedBatch.trim()}` : null,
        semesterFilter !== 'ALL' ? `Sem${semesterFilter}` : null,
      ].filter(Boolean);
      const fileName = await downloadSubjectRegistryExcel(
        filteredRows.map((row) => ({
          programme: row.subject.programme,
          regulation: row.subject.regulation,
          academicYear: selectedAcademicYear,
          batch: selectedBatch.trim() || undefined,
          code: row.subject.code,
          name: row.subject.name,
          year: row.subject.year,
          semester: row.subject.semester,
          credits: row.subject.credits,
          curriculumStatus: row.curriculum.label,
          active: row.activation.active,
        })),
        ctxParts.join('_') || 'Registry'
      );
      setStatusBanner({
        tone: 'success',
        title: 'Subject Registry Excel Exported',
        detail: `Downloaded ${fileName} with ${filteredRows.length} Theory subject(s) for AY ${selectedAcademicYear}${
          selectedBatch.trim() ? ` · Batch ${selectedBatch.trim()}` : ''
        }.`,
      });
    } catch (err) {
      setStatusBanner({
        tone: 'error',
        title: 'Excel Export Failed',
        detail: err instanceof Error ? err.message : 'Unable to generate Excel workbook.',
      });
    } finally {
      setExportingExcel(false);
    }
  };

  // --- Practical Backup & Safe Cleanup ---
  const handleDownloadPracticalBackup = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      exportedBy: user.email || user.username,
      purpose: 'SRMCOP ExamSuite Subject Registry — Practical Subject Exclusion Backup',
      summary: {
        scannedTotal: practicalAudit.scannedTotal,
        theoryCount: practicalAudit.theoryCount,
        practicalDetectedCount: practicalAudit.practicalItems.length,
        safeToDeleteCount: practicalAudit.safeToDeleteCount,
        blockedByHistoryCount: practicalAudit.blockedByHistoryCount,
      },
      records: practicalAudit.practicalItems,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ExamSuite_Practical_Registry_Backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRunPracticalCleanup = async () => {
    const safeTargets = practicalAudit.practicalItems.filter((i) => i.safeToDelete);
    if (safeTargets.length === 0) return;
    setCleaningPracticals(true);
    setPracticalCleanupResult(null);
    try {
      const result = await syncEngine.cleanupPracticalCurriculumSubjects({
        safeItems: safeTargets,
        user,
      });
      setPracticalCleanupResult(result);
      onRegistrySynced?.(result.refreshedSubjects, subjectActivations);
      setStatusBanner({
        tone: result.failedDeletions.length === 0 ? 'success' : 'warning',
        title: 'Practical Exclusion Cleanup Completed',
        detail: `Removed ${result.deletedSubjectIds.length} Practical record(s) without historical exam dependencies (${result.remainingPracticalOnServer} remaining on server).`,
      });
    } catch (err) {
      setStatusBanner({
        tone: 'error',
        title: 'Practical Cleanup Failed',
        detail: err instanceof Error ? err.message : 'Unable to clean up Practical records.',
      });
    } finally {
      setCleaningPracticals(false);
    }
  };

  const hasActiveFilters =
    programmeFilter !== 'ALL' ||
    regulationFilter !== 'ALL' ||
    yearFilter !== 'ALL' ||
    semesterFilter !== 'ALL' ||
    statusFilter !== 'ALL' ||
    searchQuery.trim() !== '';

  return (
    <div className="space-y-5 pb-10">
      {/* Top Header */}
      <div className="glass-panel rounded-3xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#172554] tracking-tight">
            Subject Management
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {loadPhase === 'initial_loading' && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 px-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600" />
              <span>Loading subjects…</span>
            </span>
          )}
          <button
            type="button"
            onClick={() => void refreshRegistryFromFirestore('manual')}
            disabled={isLoadingRegistry}
            className="glass-btn px-3.5 py-2.5 rounded-2xl text-xs font-semibold text-slate-700 inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
            title="Reload Subject Registry from Firestore"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadPhase === 'refreshing' ? 'animate-spin' : ''}`} />
            <span>{loadPhase === 'refreshing' ? 'Loading subjects…' : 'Refresh'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleExportExcel()}
            disabled={exportingExcel || filteredRows.length === 0}
            className="glass-btn px-3.5 py-2.5 rounded-2xl text-xs font-semibold text-emerald-800 inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {exportingExcel ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
            )}
            <span>Export Excel</span>
          </button>

          {onOpenFacultyAllocation && (
            <button
              type="button"
              onClick={onOpenFacultyAllocation}
              className="glass-btn px-3.5 py-2.5 rounded-2xl text-xs font-semibold text-[#172554] inline-flex items-center gap-2 cursor-pointer"
            >
              <UserCheck className="w-3.5 h-3.5 text-sky-600" />
              <span>Faculty Allotment</span>
            </button>
          )}

          <button
            type="button"
            onClick={openAddMissingSubjectModal}
            className="glass-btn px-3.5 py-2.5 rounded-2xl text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
            title="Secondary action: add a genuinely missing Theory subject not yet in Academic Curriculum"
          >
            <Plus className="w-3.5 h-3.5 text-sky-600" />
            <span>Add Missing Subject</span>
          </button>
        </div>
      </div>

      {/* Status Notice Banner */}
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
              <p className="text-xs opacity-90 mt-0.5">{statusBanner.detail}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="p-1 rounded-lg hover:bg-black/5 text-current"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Genuine Firestore Read Error Banner */}
      {syncError && (
        <div className="rounded-3xl p-5 bg-rose-50/95 border border-rose-200/90 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-bold text-rose-950">
                Unable to Load Subject Registry from Firestore
              </h2>
              <p className="text-xs text-rose-800 mt-1 break-words">{syncError}</p>
              <p className="text-[11px] text-rose-700 mt-1">
                Registry records are not treated as empty while a server read error is active.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void refreshRegistryFromFirestore('manual')}
            disabled={isLoadingRegistry}
            className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-rose-900 border-rose-300 shrink-0 cursor-pointer disabled:opacity-60"
          >
            Retry
          </button>
        </div>
      )}

      {/* Practical Exclusion Audit Banner (Shown only if legacy Practical records exist) */}
      {practicalAudit.practicalItems.length > 0 && (
        <div className="glass-panel rounded-3xl p-5 border border-amber-200/80 bg-amber-50/55 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-bold text-amber-950">
                  {practicalAudit.practicalItems.length} Practical / Non-Theory Record(s) Excluded
                  from Subject Registry
                </h2>
                <p className="text-xs text-amber-900/90 mt-0.5">
                  Practical, Internship, and Project subjects are excluded from Theory examination
                  workflows.{' '}
                  <strong className="tabular-nums">{practicalAudit.safeToDeleteCount}</strong>{' '}
                  record(s) have zero historical dependencies and can be safely cleaned up after
                  backup.{' '}
                  {practicalAudit.blockedByHistoryCount > 0 && (
                    <>
                      <strong className="tabular-nums">
                        {practicalAudit.blockedByHistoryCount}
                      </strong>{' '}
                      record(s) have historical exam dependencies and are preserved automatically.
                    </>
                  )}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowPracticalAuditDetails((v) => !v)}
                className="glass-btn px-3 py-2 rounded-xl text-xs font-semibold text-amber-950 inline-flex items-center gap-1.5 cursor-pointer"
              >
                {showPracticalAuditDetails ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
                <span>{showPracticalAuditDetails ? 'Hide Audit' : 'Inspect Excluded'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadPracticalBackup}
                className="glass-btn px-3 py-2 rounded-xl text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Backup JSON</span>
              </button>
              {practicalAudit.safeToDeleteCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleRunPracticalCleanup()}
                  disabled={cleaningPracticals}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {cleaningPracticals ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {cleaningPracticals
                      ? 'Removing…'
                      : `Remove ${practicalAudit.safeToDeleteCount} Safe Record(s)`}
                  </span>
                </button>
              )}
            </div>
          </div>

          {showPracticalAuditDetails && (
            <div className="glass-subsurface rounded-2xl overflow-x-auto max-h-56">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200/70 text-slate-500 uppercase tracking-wider bg-white/60">
                    <th className="py-2 px-3 font-semibold">Code</th>
                    <th className="py-2 px-3 font-semibold">Title</th>
                    <th className="py-2 px-3 font-semibold">Reason</th>
                    <th className="py-2 px-3 font-semibold">Dependency Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/50">
                  {practicalAudit.practicalItems.map((item) => (
                    <tr key={item.subject.id}>
                      <td className="py-2 px-3 font-mono font-bold text-slate-800">
                        {item.subject.code}
                      </td>
                      <td className="py-2 px-3 text-slate-800">{item.subject.name}</td>
                      <td className="py-2 px-3 text-slate-600">{item.reason}</td>
                      <td className="py-2 px-3">
                        {item.safeToDelete ? (
                          <span className="font-semibold text-amber-800">Safe to remove</span>
                        ) : (
                          <span className="font-semibold text-rose-700">{item.blockingNote}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {practicalCleanupResult && (
            <div className="rounded-2xl p-3 bg-white/75 text-xs text-slate-700">
              Removed <strong>{practicalCleanupResult.deletedSubjectIds.length}</strong> Practical
              record(s). Server readback verified{' '}
              <strong>{practicalCleanupResult.remainingPracticalOnServer}</strong> remaining
              Practical/non-Theory record(s).
            </div>
          )}
        </div>
      )}

      {/* Examination Academic Year & Batch Context Bar + KPI Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
        <div className="lg:col-span-5 glass-panel rounded-2xl p-4 flex flex-col justify-between gap-3">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-sky-700">
              Examination Activation Context
            </p>
            <p className="text-xs text-slate-600 mt-0.5">
              Status is stored independently per Academic Year, Batch, and Semester — changing
              filters never modifies status.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedAcademicYear}
              onChange={(e) => setSelectedAcademicYear(e.target.value)}
              aria-label="Select Academic Year for Subject Activation"
              className="glass-input rounded-xl px-3 py-2 text-xs font-semibold text-[#172554] font-mono-num"
            >
              {academicYearOptions.map((opt) => (
                <option key={opt.canonicalKey} value={opt.value}>
                  Academic Year {opt.value}
                  {opt.isCurrent ? ' (Current Active)' : opt.status === 'inactive' ? ' (Inactive)' : ''}
                </option>
              ))}
            </select>
            {onSaveAcademicYear && (
              <button
                type="button"
                onClick={() => setAyManagerOpen(true)}
                className="glass-btn px-3 py-2 rounded-xl text-xs font-semibold text-[#3975E8] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>Manage Academic Years</span>
              </button>
            )}
          </div>
          <div className="pt-2 border-t border-slate-200/60 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Batch
            </span>
            <select
              value={selectedBatch}
              onChange={(e) => setSelectedBatch(e.target.value)}
              aria-label="Select Admission Batch for Subject Activation"
              className="glass-input rounded-xl px-3 py-1.5 text-xs font-semibold text-[#172554] font-mono-num"
            >
              {availableBatches.length === 0 ? (
                <option value="">No Batch Configured — Add Batch</option>
              ) : (
                availableBatches.map((b) => (
                  <option key={b} value={b}>
                    Batch {b}
                  </option>
                ))
              )}
            </select>
            {!addingCustomBatch ? (
              <button
                type="button"
                onClick={() => setAddingCustomBatch(true)}
                className="glass-btn px-2.5 py-1.5 rounded-xl text-xs font-semibold text-sky-700 hover:text-sky-900 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Batch</span>
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={customBatchInput}
                  onChange={(e) => setCustomBatchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleApplyCustomBatch();
                    }
                  }}
                  placeholder="e.g. 2026–2030"
                  aria-label="Enter new admission Batch"
                  className="glass-input rounded-xl px-2.5 py-1.5 text-xs w-32 font-mono-num"
                />
                <button
                  type="button"
                  onClick={handleApplyCustomBatch}
                  className="glass-btn-primary px-2.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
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
                  aria-label="Cancel add batch"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="glass-panel rounded-2xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Theory Registry
            </p>
            <p className="mt-1.5 text-2xl font-bold text-[#172554] tabular-nums">
              {isLoadingRegistry && theorySubjects.length === 0 ? '—' : theorySubjects.length}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">From Academic Curriculum</p>
          </div>
          <div className="glass-panel rounded-2xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Active (AY {selectedAcademicYear})
            </p>
            <p className="mt-1.5 text-2xl font-bold text-emerald-700 tabular-nums">
              {totalActiveCount}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500 truncate">
              {selectedBatch ? `Batch ${selectedBatch}` : 'Eligible for allotments'}
            </p>
          </div>
          <div className="glass-panel rounded-2xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Inactive
            </p>
            <p className="mt-1.5 text-2xl font-bold text-slate-600 tabular-nums">
              {totalInactiveCount}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">Preserved, paused for batch</p>
          </div>
          <div className="glass-panel rounded-2xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Curriculum Linked
            </p>
            <p className="mt-1.5 text-2xl font-bold text-sky-700 tabular-nums">
              {totalLinkedCompleteCount}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">Complete LOCF records</p>
          </div>
        </div>
      </div>

      {/* Main Subject Registry Panel */}
      <div className="glass-panel rounded-3xl overflow-hidden">
        {/* Filter Bar */}
        <div className="p-5 border-b border-white/60 bg-white/45 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-[#172554]">
                Consolidated Theory Subject Registry — AY {selectedAcademicYear}
                {selectedBatch ? ` · Batch ${selectedBatch}` : ''}
              </h2>
              <p className="text-xs text-slate-600">
                Showing <strong className="tabular-nums">{filteredRows.length}</strong> of{' '}
                <strong className="tabular-nums">{allRegistryRows.length}</strong> eligible Theory
                subject(s) ·{' '}
                {semesterFilter !== 'ALL' ? (
                  <span className="font-semibold text-[#172554]">
                    {formatSemesterWithPeriod(Number(semesterFilter))}
                  </span>
                ) : (
                  <span>
                    Odd Semesters: June to December · Even Semesters: January to May
                  </span>
                )}
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setProgrammeFilter('ALL');
                    setRegulationFilter('ALL');
                    setYearFilter('ALL');
                    setSemesterFilter('ALL');
                    setStatusFilter('ALL');
                    setSearchQuery('');
                  }}
                  className="text-xs font-semibold text-sky-700 hover:text-sky-900 cursor-pointer"
                >
                  Clear Filters
                </button>
              )}
              <button
                type="button"
                onClick={onNavigateCurriculum}
                className="text-xs font-semibold text-[#172554] hover:text-sky-700 inline-flex items-center gap-1 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Manage LOCF in Academic Curriculum</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5">
            <div className="relative lg:col-span-2">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search subject code or name…"
                className="glass-input w-full rounded-xl pl-8 pr-3 py-2 text-xs"
              />
            </div>

            <select
              value={programmeFilter}
              onChange={(e) => {
                setProgrammeFilter(e.target.value);
                setRegulationFilter('ALL');
              }}
              aria-label="Filter by Programme"
              className="glass-input rounded-xl px-3 py-2 text-xs"
            >
              <option value="ALL">All Programmes</option>
              {availableProgrammes.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>

            <select
              value={regulationFilter}
              onChange={(e) => setRegulationFilter(e.target.value)}
              aria-label="Filter by Regulation"
              className="glass-input rounded-xl px-3 py-2 text-xs"
            >
              <option value="ALL">All Regulations</option>
              {availableRegulations.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>

            <select
              value={selectedBatch}
              onChange={(e) => setSelectedBatch(e.target.value)}
              aria-label="Filter and scope by Admission Batch"
              className="glass-input rounded-xl px-3 py-2 text-xs font-semibold text-[#172554] font-mono-num"
            >
              {availableBatches.length === 0 ? (
                <option value="">Select / Add Batch</option>
              ) : (
                availableBatches.map((b) => (
                  <option key={b} value={b}>
                    Batch {b}
                  </option>
                ))
              )}
            </select>

            <div className="grid grid-cols-2 gap-2">
              <select
                value={yearFilter}
                onChange={(e) => {
                  setYearFilter(e.target.value);
                  setSemesterFilter('ALL');
                }}
                aria-label="Filter by Year"
                className="glass-input rounded-xl px-2.5 py-2 text-xs tabular-nums"
              >
                <option value="ALL">All Years</option>
                {availableYears.map((yr) => (
                  <option key={yr} value={String(yr)}>
                    Year {yr}
                  </option>
                ))}
              </select>

              <select
                value={semesterFilter}
                onChange={(e) => setSemesterFilter(e.target.value)}
                aria-label="Filter by Semester"
                className="glass-input rounded-xl px-2.5 py-2 text-xs tabular-nums"
              >
                <option value="ALL">All Sems</option>
                {availableSemesters.map((sem) => {
                  const info = getSemesterPeriodInfo(sem);
                  return (
                    <option key={sem} value={String(sem)}>
                      Sem {info.roman} ({info.shortPeriodLabel})
                    </option>
                  );
                })}
              </select>
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE')}
              aria-label="Filter by Active or Inactive status"
              className="glass-input rounded-xl px-3 py-2 text-xs"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">Active Only</option>
              <option value="INACTIVE">Inactive Only</option>
            </select>
          </div>
        </div>

        {/* Semester-Based Bulk Activation Toolbar */}
        {selectedVisibleRows.length > 0 && (
          <div className="px-5 py-3 bg-sky-50/90 border-b border-sky-200/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="text-xs text-sky-950">
              <strong className="tabular-nums">{selectedVisibleRows.length}</strong> Theory
              subject(s) selected for <strong>AY {selectedAcademicYear}</strong>
              {selectedBatch ? (
                <>
                  {' '}
                  · <strong>Batch {selectedBatch}</strong>
                </>
              ) : null}
              {semesterFilter !== 'ALL'
                ? ` (${formatSemesterWithPeriod(Number(semesterFilter))})`
                : ''}
              . Confirmation is required before applying bulk status changes.
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  setBulkConfirm({ targetActive: true, rows: selectedVisibleRows })
                }
                className="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Activate Selected ({selectedVisibleRows.length})</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setBulkConfirm({ targetActive: false, rows: selectedVisibleRows })
                }
                className="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-slate-700 hover:bg-slate-800 text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Power className="w-3.5 h-3.5" />
                <span>Deactivate Selected ({selectedVisibleRows.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="glass-btn px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Clear
              </button>
            </div>
          </div>
        )}

        {/* Table / Loading / Empty States */}
        {isLoadingRegistry && theorySubjects.length === 0 ? (
          <div className="p-14 flex flex-col items-center justify-center text-center gap-3">
            <Loader2 className="w-7 h-7 text-sky-600 animate-spin" />
            <p className="text-sm font-semibold text-slate-800">Loading subjects…</p>
            <p className="text-xs text-slate-500">
              Reading Theory subjects and examination activation status from Firestore.
            </p>
          </div>
        ) : syncError && theorySubjects.length === 0 ? (
          <div className="p-12 text-center text-xs text-rose-700">
            Firestore read failed. Resolve the error above and click <strong>Retry</strong>.
          </div>
        ) : theorySubjects.length === 0 ? (
          <div className="p-14 flex flex-col items-center justify-center text-center gap-3">
            <Library className="w-9 h-9 text-slate-300" />
            <div>
              <h3 className="text-sm font-bold text-slate-800">
                No Theory Subjects Found in Academic Curriculum
              </h3>
              <p className="text-xs text-slate-500 mt-1 max-w-md">
                Subject Management automatically retrieves eligible Theory subjects from Academic
                Curriculum. Import an official LOCF PDF in Academic Curriculum first, or add a
                missing Theory subject directly.
              </p>
            </div>
            <div className="flex items-center gap-2.5 mt-2">
              <button
                type="button"
                onClick={onNavigateCurriculum}
                className="glass-btn-primary px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Open Academic Curriculum</span>
              </button>
              <button
                type="button"
                onClick={openAddMissingSubjectModal}
                className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Missing Subject</span>
              </button>
            </div>
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">
            No Theory subjects match the active filters for AY {selectedAcademicYear}.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200/70 bg-white/55 text-slate-500 uppercase tracking-wider">
                  <th className="py-3 pl-4 pr-2 w-10">
                    <button
                      type="button"
                      onClick={toggleSelectAllVisible}
                      aria-label={
                        allVisibleSelected ? 'Deselect all visible subjects' : 'Select all visible subjects'
                      }
                      className="text-slate-600 hover:text-[#172554] cursor-pointer flex items-center"
                    >
                      {allVisibleSelected ? (
                        <CheckSquare className="w-4 h-4 text-sky-600" />
                      ) : (
                        <Square className="w-4 h-4" />
                      )}
                    </button>
                  </th>
                  <th className="py-3 px-3 font-semibold">Subject Code</th>
                  <th className="py-3 px-3 font-semibold">Subject Name</th>
                  <th className="py-3 px-3 font-semibold">Programme · Reg</th>
                  <th className="py-3 px-3 font-semibold text-center">Year / Sem</th>
                  <th className="py-3 px-3 font-semibold text-center">Credits</th>
                  <th className="py-3 px-3 font-semibold">Curriculum Mapping</th>
                  <th className="py-3 px-3 font-semibold">Exam Status</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50">
                {filteredRows.map((row) => {
                  const sub = row.subject;
                  const isSelected = selectedIds.has(sub.id);
                  const isToggling = togglingSubjectId === sub.id;
                  const tier = getCreditTier(sub.credits || 3);
                  return (
                    <tr
                      key={sub.id}
                      className={`transition-colors ${
                        isSelected
                          ? 'bg-sky-50/70'
                          : !row.activation.active
                          ? 'bg-slate-50/55 text-slate-500 hover:bg-slate-100/60'
                          : 'hover:bg-white/65'
                      }`}
                    >
                      <td className="py-3 pl-4 pr-2">
                        <button
                          type="button"
                          onClick={() => toggleRowSelection(sub.id)}
                          aria-label={`Select ${sub.code}`}
                          className="text-slate-600 hover:text-[#172554] cursor-pointer flex items-center"
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-sky-600" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      </td>
                      <td className="py-3 px-3 font-mono font-bold text-[#1e3a8a] whitespace-nowrap">
                        {sub.code}
                      </td>
                      <td className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => setViewingSubjectRow(row)}
                          className="text-left group cursor-pointer"
                        >
                          <p
                            className={`font-semibold leading-snug group-hover:text-sky-700 ${
                              row.activation.active ? 'text-slate-900' : 'text-slate-600'
                            }`}
                          >
                            {sub.name}
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                            {sub.category || 'Theory Course'} · {tier} Cr Pattern
                            {row.allocationCount > 0
                              ? ` · ${row.allocationCount} allocation${
                                  row.allocationCount === 1 ? '' : 's'
                                }`
                              : ''}
                          </p>
                        </button>
                      </td>
                      <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                        <span className="font-medium">{sub.programme}</span>
                        <span className="text-slate-400"> · </span>
                        <span>{sub.regulation}</span>
                      </td>
                      <td className="py-3 px-3 text-center tabular-nums text-slate-700 whitespace-nowrap">
                        <div>
                          Yr {sub.year} / Sem {toRomanNumeral(sub.semester)}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {getSemesterPeriodInfo(sub.semester).shortPeriodLabel}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-center tabular-nums font-semibold text-slate-900">
                        {sub.credits}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {row.curriculum.status === 'complete' ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{row.curriculum.label}</span>
                          </span>
                        ) : row.curriculum.status === 'partial' ? (
                          <span
                            className="inline-flex items-center gap-1 font-semibold text-amber-700"
                            title={row.curriculum.missingFields.join(' · ')}
                          >
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>{row.curriculum.label}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-semibold text-slate-500">
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>{row.curriculum.label}</span>
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {row.activation.active ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Active</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-semibold text-slate-500">
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Inactive</span>
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setViewingSubjectRow(row)}
                            className="glass-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                            title="View subject registry details"
                          >
                            <Eye className="w-3 h-3" />
                            <span>View</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setInspectingCurriculumSubject(sub)}
                            className="glass-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold text-[#172554] inline-flex items-center gap-1 cursor-pointer"
                            title="View linked Academic Curriculum (LOCF syllabus, CLOs, units, PO/PSO)"
                          >
                            <BookOpen className="w-3 h-3 text-sky-600" />
                            <span>Curriculum</span>
                          </button>
                          <button
                            type="button"
                            disabled={isToggling}
                            onClick={() =>
                              void handleToggleSingleActivation(row, !row.activation.active)
                            }
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                              row.activation.active
                                ? 'bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200'
                                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                            }`}
                            title={
                              row.activation.active
                                ? `Deactivate ${sub.code} for AY ${selectedAcademicYear}${
                                    selectedBatch ? ` · Batch ${selectedBatch}` : ''
                                  }`
                                : `Activate ${sub.code} for AY ${selectedAcademicYear}${
                                    selectedBatch ? ` · Batch ${selectedBatch}` : ''
                                  }`
                            }
                          >
                            {isToggling ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Power className="w-3 h-3" />
                            )}
                            <span>
                              {isToggling
                                ? toggleWriteStage === 'verifying'
                                  ? 'Verifying…'
                                  : 'Saving…'
                                : row.activation.active
                                ? 'Deactivate'
                                : 'Activate'}
                            </span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* View Subject Registry Detail Modal */}
      {viewingSubjectRow && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Subject Registry Details"
        >
          <div className="glass-panel-strong rounded-3xl max-w-xl w-full p-6 space-y-5 shadow-2xl border border-white/80">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono text-xs font-bold text-sky-700">
                  {viewingSubjectRow.subject.code} · {viewingSubjectRow.subject.programme} ·{' '}
                  {viewingSubjectRow.subject.regulation}
                </p>
                <h2 className="text-lg font-bold text-[#172554] mt-0.5">
                  {viewingSubjectRow.subject.name}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setViewingSubjectRow(null)}
                className="p-1.5 rounded-xl hover:bg-slate-200/60 text-slate-500 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div className="glass-subsurface rounded-2xl p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Year / Semester
                </p>
                <p className="mt-1 font-bold text-slate-900 tabular-nums">
                  Year {viewingSubjectRow.subject.year} · Sem{' '}
                  {toRomanNumeral(viewingSubjectRow.subject.semester)}
                </p>
                <p className="text-[10px] text-slate-500 mt-0.5">
                  {getSemesterPeriodInfo(viewingSubjectRow.subject.semester).periodLabel}
                </p>
              </div>
              <div className="glass-subsurface rounded-2xl p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Credits
                </p>
                <p className="mt-1 font-bold text-slate-900 tabular-nums">
                  {viewingSubjectRow.subject.credits} Cr (
                  {getCreditTier(viewingSubjectRow.subject.credits || 3)} pattern)
                </p>
              </div>
              <div className="glass-subsurface rounded-2xl p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Linked Allocations
                </p>
                <p className="mt-1 font-bold text-slate-900 tabular-nums">
                  {viewingSubjectRow.allocationCount} record(s)
                </p>
              </div>
            </div>

            <div className="glass-subsurface rounded-2xl p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-700">
                  Examination Status (AY {selectedAcademicYear}
                  {selectedBatch ? ` · Batch ${selectedBatch}` : ''})
                </span>
                {viewingSubjectRow.activation.active ? (
                  <span className="font-bold text-emerald-700 inline-flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Active
                  </span>
                ) : (
                  <span className="font-bold text-slate-600 inline-flex items-center gap-1">
                    <XCircle className="w-3.5 h-3.5" /> Inactive
                  </span>
                )}
              </div>
              <p className="text-slate-600">
                {viewingSubjectRow.activation.isExplicit && viewingSubjectRow.activation.record
                  ? `Explicitly set for ${
                      viewingSubjectRow.activation.record.batch
                        ? `Batch ${viewingSubjectRow.activation.record.batch}`
                        : 'legacy unscoped context'
                    } by ${viewingSubjectRow.activation.record.updatedBy} on ${new Date(
                      viewingSubjectRow.activation.record.updatedAt
                    ).toLocaleString()}.`
                  : `Default Active from published Academic Curriculum until explicitly changed for AY ${selectedAcademicYear}${
                      selectedBatch ? ` · Batch ${selectedBatch}` : ''
                    }.`}
              </p>
              {selectedBatch &&
                !viewingSubjectRow.activation.isExplicit &&
                viewingSubjectRow.activation.legacyUnscopedRecord && (
                  <p className="text-[11px] text-amber-800 bg-amber-50/80 border border-amber-200/70 rounded-xl px-3 py-2">
                    A preserved legacy (pre-batch) activation record exists (
                    {viewingSubjectRow.activation.legacyUnscopedRecord.active
                      ? 'Active'
                      : 'Inactive'}
                    ). It is NOT automatically applied across batches — toggle Activate/Deactivate
                    above to store an explicit record for Batch {selectedBatch}.
                  </p>
                )}
              <div className="pt-2 border-t border-slate-200/70 flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-700">Academic Curriculum Link</span>
                <span className="font-semibold text-[#172554]">
                  {viewingSubjectRow.curriculum.label}
                </span>
              </div>
              <p className="text-[11px] text-slate-500">
                Units: {viewingSubjectRow.subject.units?.length || 0} · CLOs:{' '}
                {viewingSubjectRow.subject.clos?.length || 0} · Syllabus records are maintained
                exclusively in Academic Curriculum (single source of truth).
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/70">
              <button
                type="button"
                onClick={() => {
                  const sub = viewingSubjectRow.subject;
                  setViewingSubjectRow(null);
                  setInspectingCurriculumSubject(sub);
                }}
                className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-[#172554] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5 text-sky-600" />
                <span>View Linked Curriculum</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={togglingSubjectId === viewingSubjectRow.subject.id}
                  onClick={() =>
                    void handleToggleSingleActivation(
                      viewingSubjectRow,
                      !viewingSubjectRow.activation.active
                    )
                  }
                  className={`px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                    viewingSubjectRow.activation.active
                      ? 'bg-slate-700 hover:bg-slate-800 text-white'
                      : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  }`}
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>
                    {togglingSubjectId === viewingSubjectRow.subject.id
                      ? toggleWriteStage === 'verifying'
                        ? 'Verifying…'
                        : 'Saving…'
                      : viewingSubjectRow.activation.active
                      ? 'Deactivate'
                      : 'Activate'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewingSubjectRow(null)}
                  className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Mandatory Confirmation Modal for Bulk Semester Activation / Deactivation */}
      {bulkConfirm && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm Bulk Subject Activation"
        >
          <div className="glass-panel-strong rounded-3xl max-w-lg w-full p-6 space-y-4 shadow-2xl border border-white/80">
            <div className="flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
                  bulkConfirm.targetActive
                    ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-amber-100 text-amber-700'
                }`}
              >
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-[#172554]">
                  Confirm Bulk {bulkConfirm.targetActive ? 'Activation' : 'Deactivation'}
                </h2>
                <p className="text-xs text-slate-600 mt-1">
                  You are about to mark{' '}
                  <strong className="tabular-nums">{bulkConfirm.rows.length}</strong> Theory
                  subject(s) as{' '}
                  <strong>{bulkConfirm.targetActive ? 'Active' : 'Inactive'}</strong> for{' '}
                  <strong>Academic Year {selectedAcademicYear}</strong>
                  {selectedBatch ? (
                    <>
                      {' '}
                      · <strong>Batch {selectedBatch}</strong>
                    </>
                  ) : null}
                  .
                </p>
              </div>
            </div>

            <div className="glass-subsurface rounded-2xl p-3 max-h-44 overflow-y-auto space-y-1.5 text-xs">
              {bulkConfirm.rows.map((row) => {
                const periodInfo = getSemesterPeriodInfo(row.subject.semester);
                return (
                  <div
                    key={row.subject.id}
                    className="flex items-center justify-between gap-2 bg-white/75 rounded-xl px-3 py-1.5"
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-mono font-bold text-[#1e3a8a] mr-1.5">
                        {row.subject.code}
                      </span>
                      <span className="text-slate-800">{row.subject.name}</span>
                    </div>
                    <span className="text-[11px] text-slate-500 shrink-0 tabular-nums">
                      {row.subject.regulation} · Sem {periodInfo.roman} ({periodInfo.shortPeriodLabel})
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="rounded-2xl p-3.5 bg-sky-50/85 border border-sky-200/75 text-xs text-sky-950 space-y-1">
              <p className="font-semibold">Batch Isolation & Data Preservation Guarantee</p>
              <p>
                • This update applies strictly to{' '}
                <strong>
                  AY {selectedAcademicYear} · Batch {selectedBatch || 'Selected Batch'}
                </strong>{' '}
                and will NEVER modify activation status for any other batch.
              </p>
              <p>
                • Academic Curriculum LOCF records, existing faculty allocations, question bank
                items, and historical examination papers are NEVER deleted or overwritten.
              </p>
              <p>
                •{' '}
                {bulkConfirm.targetActive
                  ? `Activated subjects become available for new Faculty Subject Allotments and exam workflows in AY ${selectedAcademicYear} (Batch ${selectedBatch}).`
                  : `Deactivated subjects are excluded from new Faculty Subject Allotments in AY ${selectedAcademicYear} (Batch ${selectedBatch}) while existing records remain accessible.`}
              </p>
            </div>

            {bulkSaving && bulkProgress && (
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between text-[#172554] font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600" />
                    {bulkWriteStage === 'verifying'
                      ? 'Verifying changes on server…'
                      : `Saving ${bulkProgress.code} (${bulkProgress.completed}/${bulkProgress.total})…`}
                  </span>
                  <span className="tabular-nums">
                    {Math.round((bulkProgress.completed / Math.max(1, bulkProgress.total)) * 100)}%
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-200 overflow-hidden">
                  <div
                    className="h-full bg-sky-600 transition-all duration-150"
                    style={{
                      width: `${Math.round(
                        (bulkProgress.completed / Math.max(1, bulkProgress.total)) * 100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200/70">
              <button
                type="button"
                disabled={bulkSaving}
                onClick={() => setBulkConfirm(null)}
                className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={bulkSaving}
                onClick={() => void handleConfirmBulkActivation()}
                className={`px-4 py-2 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                  bulkConfirm.targetActive
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-slate-800 hover:bg-slate-900'
                }`}
              >
                {bulkSaving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5" />
                )}
                <span>
                  {bulkWriteStage === 'verifying'
                    ? 'Verifying…'
                    : bulkWriteStage === 'saving'
                    ? 'Saving…'
                    : `Confirm ${bulkConfirm.targetActive ? 'Activate' : 'Deactivate'} (${
                        bulkConfirm.rows.length
                      })`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Linked Academic Curriculum Inspector Modal (Single Source of Truth — No Duplication) */}
      {inspectingCurriculumSubject && (
        <SubjectDetailInspectorModal
          subject={inspectingCurriculumSubject}
          onClose={() => setInspectingCurriculumSubject(null)}
        />
      )}

      {/* Secondary Action: Add Missing Theory Subject Modal */}
      {addingSubjectDraft && (
        <SubjectEditorModal
          subject={addingSubjectDraft}
          onSave={handleSaveMissingSubject}
          onClose={() => setAddingSubjectDraft(null)}
        />
      )}

      {/* Central Academic Year Administration Modal */}
      {onSaveAcademicYear && (
        <AcademicYearManagerModal
          open={ayManagerOpen}
          onClose={() => setAyManagerOpen(false)}
          user={user}
          settings={settings}
          academicYears={academicYears}
          batches={batches}
          subjects={subjects}
          subjectActivations={subjectActivations}
          allocations={allocations}
          allocationDrafts={allocationDrafts}
          drafts={drafts}
          submissions={submissions}
          onSaveAcademicYear={onSaveAcademicYear}
          onSelectAcademicYear={(name) => setSelectedAcademicYear(name)}
        />
      )}
    </div>
  );
};
