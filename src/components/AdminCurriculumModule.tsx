import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Edit3,
  Eye,
  FileText,
  FileUp,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ATTACHED_LOCF_PDF_FILENAME,
  ATTACHED_LOCF_PDF_PATH,
} from '../constants/assets';
import { computeIncompleteSubjectFields, toRomanNumeral } from '../rules/pci2026';
import {
  auditPracticalCurriculumSubjects,
  buildCurriculumReconciliationPlan,
  detectPracticalOrNonTheorySubject,
  type CurriculumReconciliationMode,
} from '../services/curriculumReconciliation';
import {
  createBlankSubject,
  extractLocfPdf,
  extractLocfPdfBuffer,
  fetchInstitutionalLocfPdfBuffer,
  LocfExtractionError,
  MAX_LOCF_PDF_BYTES,
  type LocfExtractionOutput,
} from '../services/locfParser';
import {
  isCloudSyncEnabled,
  syncEngine,
  type ConsolidatedCurriculumSaveResult,
  type PracticalCurriculumCleanupResult,
} from '../services/syncEngine';
import {
  academicYearMatches,
  resolveAcademicYearOptions,
  resolveAcademicYearValueList,
  resolveCurrentAcademicYear,
} from '../services/academicYearRegistry';
import type {
  AcademicYearRecord,
  AuthUser,
  CurriculumBatch,
  CurriculumSubjectMapping,
  DraftPaper,
  InstitutionalSettings,
  QuestionRecord,
  Subject,
  SubjectAllocation,
  SubmittedPaper,
} from '../types/exam';
import { SubjectDetailInspectorModal } from './SubjectDetailInspectorModal';
import { SubjectEditorModal } from './SubjectEditorModal';

interface AdminCurriculumModuleProps {
  user: AuthUser;
  settings: InstitutionalSettings;
  academicYears?: AcademicYearRecord[];
  batches: CurriculumBatch[];
  subjects: Subject[];
  allocations?: SubjectAllocation[];
  questions?: QuestionRecord[];
  drafts?: DraftPaper[];
  submissions?: SubmittedPaper[];
  subjectMappings?: CurriculumSubjectMapping[];
  onSaveBatchAndSubjects: (batch: CurriculumBatch, subjects: Subject[]) => Promise<void>;
  onSaveSubject: (subject: Subject) => Promise<void>;
  onDeleteSubject: (subjectId: string) => Promise<void>;
  onPublishSubjects: (subjectIds: string[], batchId?: string) => Promise<void>;
  onDeleteBatch: (batchId: string) => Promise<void>;
  onCurriculumSynced?: (subjects: Subject[], batches?: CurriculumBatch[]) => void;
}

const PRESET_PROGRAMMES = ['B.Pharm', 'Pharm.D', 'M.Pharm'];

/** Sort regulation labels so newer year-tagged regulations (e.g. PCI 2026) appear first. */
function compareRegulationsNewestFirst(a: string, b: string): number {
  const yearA = Number((a.match(/(19|20)\d{2}/) || [])[0] || 0);
  const yearB = Number((b.match(/(19|20)\d{2}/) || [])[0] || 0);
  if (yearA !== yearB) return yearB - yearA;
  return a.localeCompare(b);
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getErrorCategoryLabel(code?: string): string {
  switch (code) {
    case 'invalid_file_type':
      return 'Invalid File Type';
    case 'file_too_large':
      return 'File Size Limit Exceeded';
    case 'file_read_error':
      return 'Local File Read Failure';
    case 'corrupt_pdf':
      return 'Corrupt or Protected PDF';
    case 'worker_load_failed':
      return 'PDF Worker Initialization Failure';
    case 'network_fetch_error':
      return 'Network / Hosted Asset Fetch Error';
    case 'scanned_pdf_ocr_required':
      return 'Scanned / Image-Only PDF (OCR Required)';
    case 'text_extraction_failed':
      return 'Text / Syllabus Extraction Failure';
    default:
      return 'PDF Extraction Error';
  }
}

export const AdminCurriculumModule: React.FC<AdminCurriculumModuleProps> = ({
  user,
  settings,
  academicYears = [],
  batches,
  subjects,
  allocations = [],
  questions = [],
  drafts = [],
  submissions = [],
  subjectMappings = [],
  onDeleteSubject,
  onCurriculumSynced,
}) => {
  // Primary mode: 'directory' (saved curriculum main screen) vs 'import' (3-step consolidated LOCF import)
  const [viewMode, setViewMode] = useState<'directory' | 'import'>('directory');

  // Authoritative Firestore load states (never mask a read failure as empty!)
  const [syncLoading, setSyncLoading] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncMeta, setSyncMeta] = useState<{ projectId: string; databaseId: string } | null>(null);

  // Saved Curriculum Directory filters (Regulation is strictly single-select to prevent mixing regulations)
  const [filterProgramme, setFilterProgramme] = useState<string>('ALL');
  const [selectedRegulation, setSelectedRegulation] = useState<string>('');
  const [filterAcademicYear, setFilterAcademicYear] = useState<string>('ALL');
  const [filterSemester, setFilterSemester] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Inspector & Editor modals (shared across Directory and Consolidated Import Review)
  const [inspectedSubject, setInspectedSubject] = useState<{
    subject: Subject;
    source: 'saved' | 'import';
    reconciliationBadge?: {
      action: 'create' | 'update' | 'skip';
      label: string;
      detail: string;
    } | null;
  } | null>(null);
  const [editingContext, setEditingContext] = useState<{
    subject: Subject;
    source: 'saved' | 'import';
    isNew: boolean;
  } | null>(null);
  const [confirmDeleteSubject, setConfirmDeleteSubject] = useState<Subject | null>(null);
  const [deletingSubjectId, setDeletingSubjectId] = useState<string | null>(null);

  // Global status notice on main screen
  const [statusBanner, setStatusBanner] = useState<{
    tone: 'success' | 'warning' | 'error';
    title: string;
    detail: string;
  } | null>(null);

  // Practical Subject Exclusion Audit & Cleanup state
  const [showPracticalAuditDetails, setShowPracticalAuditDetails] = useState(false);
  const [cleaningPracticals, setCleaningPracticals] = useState(false);
  const [practicalCleanupResult, setPracticalCleanupResult] =
    useState<PracticalCurriculumCleanupResult | null>(null);

  // --- Consolidated LOCF PDF Import Workflow State ---
  // Step 1: Academic Context (Regulation choices are populated dynamically from Firestore + Custom entry)
  const [importProgrammeChoice, setImportProgrammeChoice] = useState<string>('B.Pharm');
  const [importCustomProgramme, setImportCustomProgramme] = useState<string>('');
  const [importRegulationChoice, setImportRegulationChoice] = useState<string>('__CUSTOM__');
  const [importCustomRegulation, setImportCustomRegulation] = useState<string>('');
  const [importAcademicYear, setImportAcademicYear] = useState<string>(
    () => resolveCurrentAcademicYear(academicYears, settings.defaultAcademicYear) || '2026-2027'
  );

  // Step 2: PDF Upload & Extraction
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractProgress, setExtractProgress] = useState<{
    current: number;
    total: number;
    stage: string;
  } | null>(null);
  const [extractionError, setExtractionError] = useState<{
    category: string;
    message: string;
    detail?: string;
  } | null>(null);

  // Step 3: Consolidated Extraction Review (in-memory only until Admin confirms!)
  const [extractionOutput, setExtractionOutput] = useState<LocfExtractionOutput | null>(null);
  const [reviewSubjects, setReviewSubjects] = useState<Subject[]>([]);
  const [reconciliationMode, setReconciliationMode] =
    useState<CurriculumReconciliationMode>('merge_missing');
  const [reviewFilter, setReviewFilter] = useState<
    'ALL' | 'COMPLETE' | 'WARNINGS' | 'NEW' | 'MATCHED'
  >('ALL');
  const [reviewSearch, setReviewSearch] = useState<string>('');
  const [showExcludedList, setShowExcludedList] = useState(false);

  // Final Consolidated Save State
  const [savingConsolidated, setSavingConsolidated] = useState(false);
  const [saveProgress, setSaveProgress] = useState<{
    completed: number;
    total: number;
    code: string;
  } | null>(null);
  const [consolidatedSaveResult, setConsolidatedSaveResult] =
    useState<ConsolidatedCurriculumSaveResult | null>(null);

  const effectiveImportProgramme =
    importProgrammeChoice === '__CUSTOM__'
      ? importCustomProgramme.trim()
      : importProgrammeChoice.trim();
  const effectiveImportRegulation =
    importRegulationChoice === '__CUSTOM__'
      ? importCustomRegulation.trim()
      : importRegulationChoice.trim();

  const onCurriculumSyncedRef = useRef(onCurriculumSynced);
  onCurriculumSyncedRef.current = onCurriculumSynced;
  const userRef = useRef(user);
  userRef.current = user;
  const mountedRef = useRef(true);
  const inFlightCurriculumLoadRef = useRef(false);
  const initialCurriculumSessionKeyRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const curriculumCloudEnabled = isCloudSyncEnabled(user);
  const curriculumSessionKey = `${user.id}:${user.authProvider}:${
    curriculumCloudEnabled ? 'cloud' : 'local'
  }`;

  // Authoritative Firestore Server Refresh strictly once on mount or on explicit manual Refresh
  const refreshCurriculumFromFirestore = useCallback(async (silent = false) => {
    const activeUser = userRef.current;
    if (!isCloudSyncEnabled(activeUser)) {
      return;
    }
    if (inFlightCurriculumLoadRef.current) return;
    inFlightCurriculumLoadRef.current = true;
    setSyncLoading(true);
    setSyncError(null);
    try {
      const result = await syncEngine.loadCurriculumFromServer(activeUser);
      if (!mountedRef.current) return;
      onCurriculumSyncedRef.current?.(result.subjects, result.batches);
      setLastSyncedAt(result.syncedAt);
      setSyncMeta({ projectId: result.projectId, databaseId: result.databaseId });
      if (!silent) {
        const theoryTotal = result.subjects.filter((s) => {
          const c = detectPracticalOrNonTheorySubject(s);
          return !c.isPractical && !c.isNonTheory;
        }).length;
        setStatusBanner({
          tone: 'success',
          title: 'Curriculum Updated',
          detail: `Loaded ${theoryTotal} Theory subject(s) from Firestore (${result.batches.length} import batch record(s)).`,
        });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setSyncError(
        err instanceof Error
          ? err.message
          : 'Unable to read Academic Curriculum records from Firestore.'
      );
    } finally {
      inFlightCurriculumLoadRef.current = false;
      if (mountedRef.current) {
        setSyncLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!curriculumCloudEnabled) return;
    if (initialCurriculumSessionKeyRef.current === curriculumSessionKey) return;
    initialCurriculumSessionKeyRef.current = curriculumSessionKey;
    void refreshCurriculumFromFirestore(true);
  }, [curriculumCloudEnabled, curriculumSessionKey, refreshCurriculumFromFirestore]);

  // Separate valid Theory subjects from any legacy Practical / non-Theory records in Firestore
  const savedTheorySubjects = useMemo(() => {
    return subjects
      .filter((s) => {
        const c = detectPracticalOrNonTheorySubject(s);
        return !c.isPractical && !c.isNonTheory;
      })
      .sort((a, b) => {
        const progCmp = (a.programme || '').localeCompare(b.programme || '');
        if (progCmp !== 0) return progCmp;
        const regCmp = (a.regulation || '').localeCompare(b.regulation || '');
        if (regCmp !== 0) return regCmp;
        if (a.semester !== b.semester) return a.semester - b.semester;
        return (a.code || '').localeCompare(b.code || '');
      });
  }, [subjects]);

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

  // Dynamic filter options derived strictly from real saved Theory curriculum records in Firestore
  const availableProgrammes = useMemo(
    () => Array.from(new Set(savedTheorySubjects.map((s) => s.programme).filter(Boolean))).sort(),
    [savedTheorySubjects]
  );
  const allSavedRegulations = useMemo(
    () =>
      Array.from(new Set(savedTheorySubjects.map((s) => s.regulation).filter(Boolean))).sort(
        compareRegulationsNewestFirst
      ),
    [savedTheorySubjects]
  );
  const programmeScopedSubjects = useMemo(
    () =>
      filterProgramme === 'ALL'
        ? savedTheorySubjects
        : savedTheorySubjects.filter((s) => s.programme === filterProgramme),
    [savedTheorySubjects, filterProgramme]
  );
  const availableRegulations = useMemo(
    () =>
      Array.from(new Set(programmeScopedSubjects.map((s) => s.regulation).filter(Boolean))).sort(
        compareRegulationsNewestFirst
      ),
    [programmeScopedSubjects]
  );

  // Count saved subjects per available regulation (for the Regulation Switcher)
  const regulationSubjectCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of programmeScopedSubjects) {
      if (!s.regulation) continue;
      counts.set(s.regulation, (counts.get(s.regulation) || 0) + 1);
    }
    return counts;
  }, [programmeScopedSubjects]);

  // Keep selectedRegulation strictly synchronized to regulations actually present in Firestore
  useEffect(() => {
    if (availableRegulations.length === 0) {
      if (selectedRegulation !== '') setSelectedRegulation('');
      return;
    }
    if (!selectedRegulation || !availableRegulations.includes(selectedRegulation)) {
      setSelectedRegulation(availableRegulations[0]);
      setFilterAcademicYear('ALL');
      setFilterSemester('ALL');
    }
  }, [availableRegulations, selectedRegulation]);

  // Default Step 1 import regulation choice to an existing regulation when first loaded (without overriding custom input)
  useEffect(() => {
    if (
      allSavedRegulations.length > 0 &&
      importRegulationChoice === '__CUSTOM__' &&
      importCustomRegulation.trim() === ''
    ) {
      setImportRegulationChoice(allSavedRegulations[0]);
    }
  }, [allSavedRegulations, importRegulationChoice, importCustomRegulation]);

  // Strict regulation-wise separation: only subjects belonging to selectedRegulation are displayed
  const regulationScopedSubjects = useMemo(() => {
    if (!selectedRegulation) return programmeScopedSubjects;
    return programmeScopedSubjects.filter((s) => s.regulation === selectedRegulation);
  }, [programmeScopedSubjects, selectedRegulation]);

  const availableAcademicYears = useMemo(
    () =>
      resolveAcademicYearValueList({
        registry: academicYears,
        extraValues: [
          ...regulationScopedSubjects.map((s) => s.academicYear),
          ...batches.map((b) => b.academicYear),
        ],
        includeInactive: true,
        preserveValue: filterAcademicYear !== 'ALL' ? filterAcademicYear : null,
      }),
    [academicYears, regulationScopedSubjects, batches, filterAcademicYear]
  );
  const importAcademicYearOptions = useMemo(
    () =>
      resolveAcademicYearOptions({
        registry: academicYears,
        extraValues: [
          settings.defaultAcademicYear,
          importAcademicYear,
          ...batches.map((b) => b.academicYear),
          ...subjects.map((s) => s.academicYear),
        ],
        includeInactive: false,
        preserveValue: importAcademicYear,
        fallbackDefault: settings.defaultAcademicYear,
      }),
    [academicYears, settings.defaultAcademicYear, importAcademicYear, batches, subjects]
  );
  const availableSemesters = useMemo(
    () =>
      Array.from(new Set(regulationScopedSubjects.map((s) => s.semester))).sort((a, b) => a - b),
    [regulationScopedSubjects]
  );

  const filteredSavedSubjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return regulationScopedSubjects.filter((s) => {
      if (filterAcademicYear !== 'ALL' && !academicYearMatches(s.academicYear, filterAcademicYear)) {
        return false;
      }
      if (filterSemester !== 'ALL' && String(s.semester) !== filterSemester) return false;
      if (q) {
        const hay = `${s.code} ${s.name} ${s.category} ${s.programme} ${s.regulation}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [regulationScopedSubjects, filterAcademicYear, filterSemester, searchQuery]);

  const savedCompleteCount = useMemo(
    () => regulationScopedSubjects.filter((s) => (s.incompleteFields?.length || 0) === 0).length,
    [regulationScopedSubjects]
  );
  const savedWarningCount = regulationScopedSubjects.length - savedCompleteCount;

  const importProgrammeOptions = useMemo(
    () => Array.from(new Set([...PRESET_PROGRAMMES, ...availableProgrammes])).sort(),
    [availableProgrammes]
  );
  const isImportingNewRegulation =
    Boolean(effectiveImportRegulation) &&
    !allSavedRegulations.some(
      (r) => r.trim().toLowerCase() === effectiveImportRegulation.toLowerCase()
    );

  // Consolidated Reconciliation Plan (live-computed against existing Firestore subjects)
  const reconciliationPlan = useMemo(() => {
    if (!extractionOutput) return null;
    return buildCurriculumReconciliationPlan(
      reviewSubjects,
      savedTheorySubjects,
      reconciliationMode,
      true
    );
  }, [extractionOutput, reviewSubjects, savedTheorySubjects, reconciliationMode]);

  const filteredReviewItems = useMemo(() => {
    if (!reconciliationPlan) return [];
    const q = reviewSearch.trim().toLowerCase();
    return reconciliationPlan.items.filter((item) => {
      const sub = item.extracted;
      const hasWarn = (sub.incompleteFields?.length || 0) > 0;
      if (reviewFilter === 'COMPLETE' && hasWarn) return false;
      if (reviewFilter === 'WARNINGS' && !hasWarn) return false;
      if (reviewFilter === 'NEW' && item.existingMatch !== null) return false;
      if (reviewFilter === 'MATCHED' && item.existingMatch === null) return false;
      if (q) {
        const hay = `${sub.code} ${sub.name} ${sub.category} sem ${sub.semester}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [reconciliationPlan, reviewFilter, reviewSearch]);

  // --- Handlers ---
  const handleSelectPdfFile = (file: File | null) => {
    setExtractionError(null);
    setConsolidatedSaveResult(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.pdf') && file.type !== 'application/pdf') {
      setExtractionError({
        category: getErrorCategoryLabel('invalid_file_type'),
        message: `"${file.name}" is not a PDF file. Select an official .pdf LOCF syllabus document.`,
      });
      return;
    }
    if (file.size === 0) {
      setExtractionError({
        category: getErrorCategoryLabel('file_read_error'),
        message: `"${file.name}" is empty (0 bytes). Choose a valid PDF file.`,
      });
      return;
    }
    if (file.size > MAX_LOCF_PDF_BYTES) {
      setExtractionError({
        category: getErrorCategoryLabel('file_too_large'),
        message: `"${file.name}" (${formatBytes(file.size)}) exceeds the 50 MB client-side PDF limit.`,
      });
      return;
    }
    setSelectedFile(file);
  };

  const handleRunExtractionFromSelectedFile = async () => {
    if (!selectedFile) return;
    if (!effectiveImportProgramme || !effectiveImportRegulation || !importAcademicYear.trim()) {
      setExtractionError({
        category: 'Academic Context Required',
        message: 'Specify Programme, Regulation, and Academic Year before extracting the LOCF PDF.',
      });
      return;
    }

    setExtracting(true);
    setExtractionError(null);
    setConsolidatedSaveResult(null);
    setExtractProgress({ current: 0, total: 1, stage: 'Reading local PDF bytes…' });

    try {
      const output = await extractLocfPdf(
        selectedFile,
        importAcademicYear.trim(),
        user.displayName || user.username,
        (cur, tot) =>
          setExtractProgress({
            current: cur,
            total: tot,
            stage: `Extracting page ${cur} of ${tot}…`,
          }),
        effectiveImportProgramme,
        effectiveImportRegulation
      );
      setExtractionOutput(output);
      setReviewSubjects(output.subjects);
      setReviewFilter('ALL');
      setReviewSearch('');
      setShowExcludedList(false);
    } catch (err) {
      if (err instanceof LocfExtractionError) {
        setExtractionError({
          category: getErrorCategoryLabel(err.code),
          message: err.message,
          detail: err.detail,
        });
      } else {
        setExtractionError({
          category: 'PDF Extraction Error',
          message:
            err instanceof Error ? err.message : 'Unable to extract syllabus from the selected PDF.',
        });
      }
    } finally {
      setExtracting(false);
      setExtractProgress(null);
    }
  };

  const handleExtractStagedInstitutionalPdf = async () => {
    if (!effectiveImportProgramme || !effectiveImportRegulation || !importAcademicYear.trim()) {
      setExtractionError({
        category: 'Academic Context Required',
        message: 'Specify Programme, Regulation, and Academic Year before extracting.',
      });
      return;
    }
    setExtracting(true);
    setExtractionError(null);
    setConsolidatedSaveResult(null);
    setExtractProgress({ current: 0, total: 1, stage: 'Loading staged institutional B.Pharm LOCF PDF…' });

    try {
      const { buffer, size } = await fetchInstitutionalLocfPdfBuffer(ATTACHED_LOCF_PDF_PATH);
      const output = await extractLocfPdfBuffer(
        buffer,
        ATTACHED_LOCF_PDF_FILENAME,
        size,
        importAcademicYear.trim(),
        user.displayName || user.username,
        (cur, tot) =>
          setExtractProgress({
            current: cur,
            total: tot,
            stage: `Extracting page ${cur} of ${tot}…`,
          }),
        effectiveImportProgramme,
        effectiveImportRegulation
      );
      setExtractionOutput(output);
      setReviewSubjects(output.subjects);
      setReviewFilter('ALL');
      setReviewSearch('');
      setShowExcludedList(false);
    } catch (err) {
      if (err instanceof LocfExtractionError) {
        setExtractionError({
          category: getErrorCategoryLabel(err.code),
          message: err.message,
          detail: err.detail,
        });
      } else {
        setExtractionError({
          category: 'Network / Hosted Asset Fetch Error',
          message:
            err instanceof Error
              ? err.message
              : 'Could not load staged institutional PDF. Upload the PDF directly from your device above.',
        });
      }
    } finally {
      setExtracting(false);
      setExtractProgress(null);
    }
  };

  const handleConfirmAndSaveConsolidated = async () => {
    if (!extractionOutput || !reconciliationPlan) return;
    if (reconciliationPlan.toWrite.length === 0) {
      setStatusBanner({
        tone: 'warning',
        title: 'No Records Selected to Write',
        detail:
          'All extracted subjects already matched existing curriculum records and are set to Skip. Choose "Merge missing fields" or "Update from LOCF" to update matched subjects.',
      });
      return;
    }

    setSavingConsolidated(true);
    setConsolidatedSaveResult(null);
    setSaveProgress({
      completed: 0,
      total: reconciliationPlan.toWrite.length,
      code: reconciliationPlan.toWrite[0]?.code || '',
    });

    try {
      const result = await syncEngine.saveConsolidatedCurriculumWithReadback({
        batch: {
          ...extractionOutput.batch,
          programme: effectiveImportProgramme,
          regulation: effectiveImportRegulation,
          academicYear: importAcademicYear.trim(),
          nonTheoryCount: extractionOutput.excludedSubjects.length,
        },
        subjects: reconciliationPlan.toWrite,
        user,
        onProgress: (completed, total, code) => setSaveProgress({ completed, total, code }),
      });

      setConsolidatedSaveResult(result);
      onCurriculumSynced?.(result.refreshedSubjects, result.refreshedBatches);
      setLastSyncedAt(result.verifiedAt);
      setSyncMeta({ projectId: result.projectId, databaseId: result.databaseId });

      if (result.failedWrites.length === 0 && result.serverReadbackMissingIds.length === 0) {
        setStatusBanner({
          tone: 'success',
          title: 'Consolidated Curriculum Saved & Verified on Firestore',
          detail: `Saved ${result.savedCount} Theory subject(s) (${result.serverReadbackConfirmedCount} confirmed on server readback; ${result.serverTotalSubjects} total records on server).`,
        });
      } else {
        setStatusBanner({
          tone: 'warning',
          title: 'Consolidated Curriculum Partially Saved',
          detail: `Saved ${result.savedCount} subject(s); ${result.failedWrites.length} failed write(s); ${result.serverReadbackMissingIds.length} missing on server readback. Inspect details below.`,
        });
      }
    } catch (err) {
      setStatusBanner({
        tone: 'error',
        title: 'Curriculum Save Failed',
        detail: err instanceof Error ? err.message : 'Unable to save consolidated curriculum.',
      });
    } finally {
      setSavingConsolidated(false);
      setSaveProgress(null);
    }
  };

  const handleSaveFromEditor = async (updated: Subject) => {
    if (!editingContext) return;
    if (editingContext.source === 'import') {
      // Update strictly in memory inside Consolidated Extraction Review
      const recomputed: Subject = {
        ...updated,
        classification: 'Theory',
        incompleteFields: computeIncompleteSubjectFields({ ...updated, classification: 'Theory' }),
      };
      setReviewSubjects((prev) => prev.map((s) => (s.id === recomputed.id ? recomputed : s)));
      if (inspectedSubject?.subject.id === recomputed.id) {
        setInspectedSubject({ ...inspectedSubject, subject: recomputed });
      }
      return;
    }

    // Direct save from Add Subject / Edit Saved Subject -> write to Firestore + server readback
    const res = await syncEngine.saveSingleCurriculumSubjectWithReadback(
      { ...updated, published: true, classification: 'Theory' },
      user
    );
    const updatedList = subjects.some((s) => s.id === res.subject.id)
      ? subjects.map((s) => (s.id === res.subject.id ? res.subject : s))
      : [...subjects, res.subject];
    onCurriculumSynced?.(updatedList, batches);
    setStatusBanner({
      tone: 'success',
      title: editingContext.isNew ? 'Theory Subject Added' : 'Theory Subject Updated',
      detail: `${res.subject.code} — ${res.subject.name} saved${
        res.serverConfirmed ? ' and confirmed on Firestore server readback.' : ' locally.'
      }`,
    });
  };

  const handleConfirmDeleteSavedSubject = async () => {
    if (!confirmDeleteSubject) return;
    setDeletingSubjectId(confirmDeleteSubject.id);
    try {
      await onDeleteSubject(confirmDeleteSubject.id);
      setStatusBanner({
        tone: 'success',
        title: 'Subject Removed',
        detail: `Deleted ${confirmDeleteSubject.code} — ${confirmDeleteSubject.name} from Academic Curriculum.`,
      });
      setConfirmDeleteSubject(null);
    } catch (err) {
      setStatusBanner({
        tone: 'error',
        title: 'Delete Failed',
        detail: err instanceof Error ? err.message : 'Unable to delete subject.',
      });
    } finally {
      setDeletingSubjectId(null);
    }
  };

  const handleDownloadPracticalBackup = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      exportedBy: user.email || user.username,
      purpose: 'SRMCOP ExamSuite Academic Curriculum — Practical Subject Cleanup Backup',
      summary: {
        scannedTotal: practicalAudit.scannedTotal,
        theoryCount: practicalAudit.theoryCount,
        practicalDetectedCount: practicalAudit.practicalItems.length,
        safeToDeleteCount: practicalAudit.safeToDeleteCount,
        blockedByHistoryCount: practicalAudit.blockedByHistoryCount,
      },
      records: practicalAudit.practicalItems.map((item) => ({
        subject: item.subject,
        reason: item.reason,
        safeToDelete: item.safeToDelete,
        blockingNote: item.blockingNote,
        dependentAllocationIds: item.dependentAllocationIds,
        dependentQuestionCount: item.dependentQuestionCount,
        dependentDraftCount: item.dependentDraftCount,
        dependentSubmissionCount: item.dependentSubmissionCount,
        dependentMappingIds: item.dependentMappingIds,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ExamSuite_Practical_Curriculum_Backup_${new Date().toISOString().slice(0, 10)}.json`;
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
      onCurriculumSynced?.(result.refreshedSubjects, batches);
      setStatusBanner({
        tone: result.failedDeletions.length === 0 ? 'success' : 'warning',
        title: 'Practical Curriculum Cleanup Completed',
        detail: `Removed ${result.deletedSubjectIds.length} Practical record(s) from Academic Curriculum (${result.failedDeletions.length} failed; ${result.remainingPracticalOnServer} remaining on server). Valid Theory records and historical exam data were preserved.`,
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

  const resetImportWorkspace = () => {
    setSelectedFile(null);
    setExtractionOutput(null);
    setReviewSubjects([]);
    setExtractionError(null);
    setConsolidatedSaveResult(null);
    setReviewFilter('ALL');
    setReviewSearch('');
    setShowExcludedList(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const openAddSubjectModal = () => {
    const prog =
      filterProgramme !== 'ALL'
        ? filterProgramme
        : availableProgrammes[0] || 'B.Pharm';
    const reg = selectedRegulation || allSavedRegulations[0] || 'PCI 2026';
    const ay =
      filterAcademicYear !== 'ALL'
        ? filterAcademicYear
        : settings.defaultAcademicYear || '2026-2027';
    const blank = createBlankSubject(ay, undefined, prog, reg);
    setEditingContext({ subject: blank, source: 'saved', isNew: true });
  };

  return (
    <div className="space-y-6 pb-10">
      {/* Top Action Header */}
      <div className="glass-panel rounded-3xl p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-sky-700 uppercase tracking-wider">
            <BookOpen className="w-4 h-4" />
            <span>Regulation-Wise Theory Curriculum</span>
          </div>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold text-[#172554] tracking-tight">
            Academic Curriculum
          </h1>
          <p className="mt-1 text-sm text-slate-600 max-w-2xl">
            Manage official LOCF Theory curricula across programmes and regulations. Import complete
            LOCF PDFs for consolidated review or add individual Theory subjects directly.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {viewMode === 'import' ? (
            <button
              type="button"
              onClick={() => setViewMode('directory')}
              className="glass-btn px-4 py-2.5 rounded-2xl text-xs font-semibold text-slate-700 inline-flex items-center gap-2 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Saved Curriculum</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void refreshCurriculumFromFirestore(false)}
                disabled={syncLoading}
                className="glass-btn px-3.5 py-2.5 rounded-2xl text-xs font-semibold text-slate-700 inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                title="Reload Academic Curriculum directly from Firestore server"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncLoading ? 'animate-spin' : ''}`} />
                <span>{syncLoading ? 'Loading…' : 'Refresh'}</span>
              </button>
              <button
                type="button"
                onClick={openAddSubjectModal}
                className="glass-btn px-4 py-2.5 rounded-2xl text-xs font-semibold text-[#172554] inline-flex items-center gap-2 cursor-pointer"
              >
                <Plus className="w-4 h-4 text-sky-600" />
                <span>Add Subject</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setStatusBanner(null);
                  setViewMode('import');
                }}
                className="glass-btn-primary px-5 py-2.5 rounded-2xl text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                <FileUp className="w-4 h-4" />
                <span>Import LOCF PDF</span>
              </button>
            </>
          )}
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
            aria-label="Dismiss message"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODE 1: SAVED ACADEMIC CURRICULUM DIRECTORY (DEFAULT MAIN SCREEN)   */}
      {/* =================================================================== */}
      {viewMode === 'directory' && (
        <div className="space-y-5">
          {/* Genuine Firestore Read Error Banner (NEVER masked as empty!) */}
          {syncError && (
            <div className="rounded-3xl p-5 bg-rose-50/95 border border-rose-200/90 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-bold text-rose-950">
                    Unable to Load Academic Curriculum from Firestore
                  </h2>
                  <p className="text-xs text-rose-800 mt-1 break-words">{syncError}</p>
                  <p className="text-[11px] text-rose-700 mt-1">
                    Existing curriculum records are not shown as empty while a server read error is
                    active. Retry once your connection or Firebase session is restored.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void refreshCurriculumFromFirestore(false)}
                disabled={syncLoading}
                className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-rose-900 border-rose-300 shrink-0 cursor-pointer"
              >
                Retry Firestore Read
              </button>
            </div>
          )}

          {/* Legacy Practical Exclusion Audit & Safe Cleanup Panel (ONLY shown when Practical records exist) */}
          {practicalAudit.practicalItems.length > 0 && (
            <div className="glass-panel rounded-3xl p-5 border border-amber-200/80 bg-amber-50/55 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <h2 className="text-sm font-bold text-amber-950">
                      {practicalAudit.practicalItems.length} Legacy Practical / Non-Theory Record(s)
                      Detected in Firestore Curriculum
                    </h2>
                    <p className="text-xs text-amber-900/90 mt-0.5">
                      Academic Curriculum is strictly Theory-only.{' '}
                      <strong className="tabular-nums">{practicalAudit.safeToDeleteCount}</strong>{' '}
                      record(s) have zero historical questions, drafts, or submissions and can be
                      safely removed after downloading a JSON backup.{' '}
                      {practicalAudit.blockedByHistoryCount > 0 && (
                        <>
                          <strong className="tabular-nums">
                            {practicalAudit.blockedByHistoryCount}
                          </strong>{' '}
                          record(s) are linked to historical exam records and will be preserved for
                          separate migration.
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
                    <span>{showPracticalAuditDetails ? 'Hide Audit' : 'Inspect Records'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadPracticalBackup}
                    className="glass-btn px-3 py-2 rounded-xl text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Backup JSON</span>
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
                          : `Remove ${practicalAudit.safeToDeleteCount} Safe Practical Record(s)`}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {showPracticalAuditDetails && (
                <div className="glass-subsurface rounded-2xl overflow-hidden">
                  <div className="overflow-x-auto max-h-64">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200/70 text-slate-500 uppercase tracking-wider bg-white/60">
                          <th className="py-2 px-3 font-semibold">Code</th>
                          <th className="py-2 px-3 font-semibold">Subject Title</th>
                          <th className="py-2 px-3 font-semibold">Reason</th>
                          <th className="py-2 px-3 font-semibold text-center">Dependencies</th>
                          <th className="py-2 px-3 font-semibold">Action</th>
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
                            <td className="py-2 px-3 text-center tabular-nums text-slate-600">
                              Q:{item.dependentQuestionCount} · D:{item.dependentDraftCount} · S:
                              {item.dependentSubmissionCount} · A:{item.dependentAllocationIds.length}
                            </td>
                            <td className="py-2 px-3">
                              {item.safeToDelete ? (
                                <span className="font-semibold text-amber-800">Safe to remove</span>
                              ) : (
                                <span className="font-semibold text-rose-700">
                                  {item.blockingNote}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {practicalCleanupResult && (
                <div className="rounded-2xl p-3 bg-white/75 text-xs text-slate-700">
                  Removed <strong>{practicalCleanupResult.deletedSubjectIds.length}</strong>{' '}
                  Practical curriculum document(s) and{' '}
                  <strong>{practicalCleanupResult.deletedMappingIds.length}</strong> exclusively
                  linked mapping(s). Server readback verified{' '}
                  <strong>{practicalCleanupResult.remainingPracticalOnServer}</strong> remaining
                  Practical/non-Theory record(s).
                </div>
              )}
            </div>
          )}

          {/* Dynamic Regulation Selector Bar (Strictly populated from Firestore curriculum records) */}
          {availableRegulations.length > 0 && (
            <div className="glass-panel rounded-3xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-sky-700">
                  Curriculum Regulation Selector
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-[#172554]">
                    Active Regulation View: {selectedRegulation || availableRegulations[0]}
                  </span>
                  <span className="text-xs text-slate-500">
                    ({availableRegulations.length} regulation
                    {availableRegulations.length === 1 ? '' : 's'} present in Firestore)
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-0.5">
                  {availableRegulations.length === 1
                    ? 'Only regulations saved in Academic Curriculum are shown. Import an older PCI regulation LOCF PDF later to switch between regulations without altering existing records.'
                    : 'Switching regulations displays only that regulation’s LOCF curriculum, CLOs, units, sessions, PO/PSO matrix, books, and assessment pattern without mixing records.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {availableProgrammes.length > 1 && (
                  <select
                    value={filterProgramme}
                    onChange={(e) => {
                      setFilterProgramme(e.target.value);
                      setFilterAcademicYear('ALL');
                      setFilterSemester('ALL');
                    }}
                    className="glass-input rounded-xl px-3 py-2 text-xs font-semibold text-[#172554]"
                    aria-label="Filter by Programme"
                  >
                    <option value="ALL">All Programmes</option>
                    {availableProgrammes.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                )}

                <div
                  className="flex flex-wrap items-center gap-1 p-1 glass-subsurface rounded-2xl"
                  role="tablist"
                  aria-label="Select Curriculum Regulation"
                >
                  {availableRegulations.map((reg) => {
                    const isActive = reg === selectedRegulation;
                    const count = regulationSubjectCounts.get(reg) || 0;
                    return (
                      <button
                        key={reg}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => {
                          setSelectedRegulation(reg);
                          setFilterAcademicYear('ALL');
                          setFilterSemester('ALL');
                        }}
                        className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer whitespace-nowrap tabular-nums ${
                          isActive
                            ? 'bg-white text-[#172554] shadow-sm border border-sky-200/80'
                            : 'text-slate-600 hover:text-[#172554] hover:bg-white/60'
                        }`}
                      >
                        {reg} ({count})
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Summary Metrics Bar (Scoped to Selected Regulation) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="glass-panel rounded-2xl p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {selectedRegulation ? `${selectedRegulation} Theory Subjects` : 'Saved Theory Subjects'}
              </p>
              <p className="mt-1.5 text-2xl font-bold text-[#172554] tabular-nums">
                {syncLoading && savedTheorySubjects.length === 0
                  ? '—'
                  : regulationScopedSubjects.length}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                {savedTheorySubjects.length} total across {allSavedRegulations.length || 0}{' '}
                regulation{allSavedRegulations.length === 1 ? '' : 's'}
              </p>
            </div>
            <div className="glass-panel rounded-2xl p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Complete LOCF Records
              </p>
              <p className="mt-1.5 text-2xl font-bold text-emerald-700 tabular-nums">
                {savedCompleteCount}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Units, CLOs &amp; assessment validated
              </p>
            </div>
            <div className="glass-panel rounded-2xl p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Needs Review / Warnings
              </p>
              <p className="mt-1.5 text-2xl font-bold text-amber-700 tabular-nums">
                {savedWarningCount}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Open any row to complete missing fields
              </p>
            </div>
            <div className="glass-panel rounded-2xl p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Firestore Sync Status
              </p>
              <p className="mt-1.5 text-sm font-bold text-slate-900">
                {syncLoading
                  ? 'Reading Server…'
                  : syncError
                  ? 'Sync Error'
                  : lastSyncedAt
                  ? 'Server Verified'
                  : isCloudSyncEnabled(user)
                  ? 'Connected'
                  : 'Local Mode'}
              </p>
              <p className="mt-1 text-[11px] text-slate-500 truncate">
                {lastSyncedAt
                  ? `Synced ${new Date(lastSyncedAt).toLocaleTimeString()}`
                  : syncMeta
                  ? syncMeta.projectId
                  : 'Named Firestore database'}
              </p>
            </div>
          </div>

          {/* Saved Curriculum Filters & Directory Table */}
          <div className="glass-panel rounded-3xl overflow-hidden">
            {/* Filter Controls */}
            <div className="p-5 border-b border-white/60 bg-white/45 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-[#172554]">
                    Saved Academic Curriculum
                    {selectedRegulation ? ` — ${selectedRegulation}` : ''}
                  </h2>
                  <p className="text-xs text-slate-600">
                    Showing <strong className="tabular-nums">{filteredSavedSubjects.length}</strong>{' '}
                    of <strong className="tabular-nums">{regulationScopedSubjects.length}</strong>{' '}
                    Theory subject(s) in{' '}
                    <strong>{selectedRegulation || 'saved curriculum'}</strong>. Click any subject
                    to view full LOCF syllabus, CLOs, PO/PSO matrix, books, and assessment pattern.
                  </p>
                </div>
                {(filterProgramme !== 'ALL' ||
                  filterAcademicYear !== 'ALL' ||
                  filterSemester !== 'ALL' ||
                  searchQuery.trim() !== '') && (
                  <button
                    type="button"
                    onClick={() => {
                      setFilterProgramme('ALL');
                      setFilterAcademicYear('ALL');
                      setFilterSemester('ALL');
                      setSearchQuery('');
                    }}
                    className="text-xs font-semibold text-sky-700 hover:text-sky-900 self-start sm:self-auto cursor-pointer"
                  >
                    Clear Filters
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search code or subject title…"
                    className="glass-input w-full rounded-xl pl-8 pr-3 py-2 text-xs"
                  />
                </div>

                <select
                  value={filterProgramme}
                  onChange={(e) => setFilterProgramme(e.target.value)}
                  className="glass-input rounded-xl px-3 py-2 text-xs"
                  aria-label="Filter by Programme"
                >
                  <option value="ALL">All Programmes</option>
                  {availableProgrammes.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>

                <select
                  value={filterAcademicYear}
                  onChange={(e) => setFilterAcademicYear(e.target.value)}
                  className="glass-input rounded-xl px-3 py-2 text-xs"
                  aria-label="Filter by Academic Year"
                >
                  <option value="ALL">All Academic Years</option>
                  {availableAcademicYears.map((ay) => (
                    <option key={ay} value={ay}>
                      AY {ay}
                    </option>
                  ))}
                </select>

                <select
                  value={filterSemester}
                  onChange={(e) => setFilterSemester(e.target.value)}
                  className="glass-input rounded-xl px-3 py-2 text-xs tabular-nums"
                  aria-label="Filter by Semester"
                >
                  <option value="ALL">All Semesters</option>
                  {availableSemesters.map((sem) => (
                    <option key={sem} value={String(sem)}>
                      Semester {toRomanNumeral(sem)} (Sem {sem})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Table / Loading / Genuine Empty State */}
            {syncLoading && savedTheorySubjects.length === 0 ? (
              <div className="p-14 flex flex-col items-center justify-center text-center gap-3">
                <Loader2 className="w-7 h-7 text-sky-600 animate-spin" />
                <p className="text-sm font-semibold text-slate-800">
                  Loading saved Academic Curriculum from Firestore…
                </p>
                <p className="text-xs text-slate-500">
                  Reading live curriculum records from the configured institutional database.
                </p>
              </div>
            ) : syncError && savedTheorySubjects.length === 0 ? (
              <div className="p-12 text-center text-xs text-rose-700">
                Firestore read failed. Resolve the error above and click{' '}
                <strong>Retry Firestore Read</strong>.
              </div>
            ) : savedTheorySubjects.length === 0 ? (
              <div className="p-14 flex flex-col items-center justify-center text-center gap-3">
                <BookOpen className="w-9 h-9 text-slate-300" />
                <div>
                  <h3 className="text-sm font-bold text-slate-800">
                    No Theory Curriculum Records Saved Yet
                  </h3>
                  <p className="text-xs text-slate-500 mt-1 max-w-md">
                    Import an official LOCF PDF to extract all eligible Theory subjects in one
                    consolidated review, or add a Theory subject manually.
                  </p>
                </div>
                <div className="flex items-center gap-2.5 mt-2">
                  <button
                    type="button"
                    onClick={() => setViewMode('import')}
                    className="glass-btn-primary px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileUp className="w-3.5 h-3.5" />
                    Import LOCF PDF
                  </button>
                  <button
                    type="button"
                    onClick={openAddSubjectModal}
                    className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Subject
                  </button>
                </div>
              </div>
            ) : filteredSavedSubjects.length === 0 ? (
              <div className="p-12 text-center text-sm text-slate-500">
                No saved Theory subjects match the active filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200/70 bg-white/55 text-slate-500 uppercase tracking-wider">
                      <th className="py-3 px-4 font-semibold">Subject Code</th>
                      <th className="py-3 px-4 font-semibold">Subject Name</th>
                      <th className="py-3 px-3 font-semibold">Programme · Reg</th>
                      <th className="py-3 px-3 font-semibold text-center">Sem</th>
                      <th className="py-3 px-3 font-semibold text-center">Credits</th>
                      <th className="py-3 px-3 font-semibold text-center">Units</th>
                      <th className="py-3 px-3 font-semibold text-center">CLOs</th>
                      <th className="py-3 px-3 font-semibold">Status</th>
                      <th className="py-3 px-4 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/50">
                    {filteredSavedSubjects.map((sub) => {
                      const warnings = sub.incompleteFields?.length || 0;
                      const populatedUnits = (sub.units || []).filter(
                        (u) => (u.topics?.length || 0) > 0 || Boolean(u.title?.trim())
                      ).length;
                      return (
                        <tr
                          key={sub.id}
                          onClick={() =>
                            setInspectedSubject({
                              subject: sub,
                              source: 'saved',
                              reconciliationBadge: null,
                            })
                          }
                          className="hover:bg-white/65 transition-colors cursor-pointer"
                        >
                          <td className="py-3 px-4 font-mono font-bold text-[#1e3a8a] whitespace-nowrap">
                            {sub.code}
                          </td>
                          <td className="py-3 px-4">
                            <p className="font-semibold text-slate-900 leading-snug">{sub.name}</p>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {sub.category || 'Theory Course'} · AY {sub.academicYear}
                            </p>
                          </td>
                          <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                            <span className="font-medium">{sub.programme}</span>
                            <span className="text-slate-400"> · </span>
                            <span>{sub.regulation}</span>
                          </td>
                          <td className="py-3 px-3 text-center tabular-nums text-slate-700 whitespace-nowrap">
                            Sem {sub.semester}
                          </td>
                          <td className="py-3 px-3 text-center tabular-nums font-semibold text-slate-900">
                            {sub.credits}
                          </td>
                          <td className="py-3 px-3 text-center tabular-nums text-slate-700">
                            {populatedUnits}/5
                          </td>
                          <td className="py-3 px-3 text-center tabular-nums text-slate-700">
                            {sub.clos?.length || 0}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            {warnings === 0 ? (
                              <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Complete
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 font-semibold text-amber-700"
                                title={sub.incompleteFields.join(' · ')}
                              >
                                <AlertTriangle className="w-3.5 h-3.5" />
                                {warnings} Warning{warnings === 1 ? '' : 's'}
                              </span>
                            )}
                          </td>
                          <td
                            className="py-3 px-4 text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  setInspectedSubject({
                                    subject: sub,
                                    source: 'saved',
                                    reconciliationBadge: null,
                                  })
                                }
                                className="p-1.5 rounded-lg text-slate-600 hover:text-[#1e3a8a] hover:bg-white/80 cursor-pointer"
                                title="Inspect full LOCF curriculum details"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingContext({ subject: sub, source: 'saved', isNew: false })
                                }
                                className="p-1.5 rounded-lg text-slate-600 hover:text-sky-700 hover:bg-white/80 cursor-pointer"
                                title="Edit subject"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteSubject(sub)}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50/80 cursor-pointer"
                                title="Delete subject"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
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
        </div>
      )}

      {/* =================================================================== */}
      {/* MODE 2: REDESIGNED 3-STEP CONSOLIDATED LOCF PDF IMPORT WORKFLOW     */}
      {/* =================================================================== */}
      {viewMode === 'import' && (
        <div className="space-y-6">
          {/* Step Indicator Strip */}
          <div className="glass-panel rounded-2xl px-5 py-3.5 flex flex-wrap items-center gap-4 text-xs">
            <div className="flex items-center gap-2 font-semibold text-[#172554]">
              <span className="w-5 h-5 rounded-full bg-sky-600 text-white inline-flex items-center justify-center text-[11px] font-bold">
                1
              </span>
              <span>Academic Context</span>
            </div>
            <span className="text-slate-300">→</span>
            <div
              className={`flex items-center gap-2 font-semibold ${
                selectedFile || extractionOutput ? 'text-[#172554]' : 'text-slate-500'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full inline-flex items-center justify-center text-[11px] font-bold ${
                  selectedFile || extractionOutput
                    ? 'bg-sky-600 text-white'
                    : 'bg-slate-200 text-slate-600'
                }`}
              >
                2
              </span>
              <span>Upload &amp; Extract Entire LOCF</span>
            </div>
            <span className="text-slate-300">→</span>
            <div
              className={`flex items-center gap-2 font-semibold ${
                extractionOutput ? 'text-[#172554]' : 'text-slate-500'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full inline-flex items-center justify-center text-[11px] font-bold ${
                  extractionOutput ? 'bg-sky-600 text-white' : 'bg-slate-200 text-slate-600'
                }`}
              >
                3
              </span>
              <span>Consolidated Review &amp; Save</span>
            </div>
          </div>

          {/* Steps 1 & 2 Card (shown prior to extraction, or collapsible after extraction) */}
          {!extractionOutput && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Step 1: Academic Context */}
              <div className="lg:col-span-5 glass-panel rounded-3xl p-6 space-y-4">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-sky-700">
                    Step 1
                  </p>
                  <h2 className="text-base font-bold text-[#172554] mt-0.5">
                    Select Academic Context
                  </h2>
                  <p className="text-xs text-slate-600 mt-1">
                    Define the target Programme, Regulation, and Academic Year for all Theory
                    subjects extracted from this LOCF PDF.
                  </p>
                </div>

                <div className="space-y-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-[#172554] mb-1">
                      Programme *
                    </label>
                    <select
                      value={importProgrammeChoice}
                      onChange={(e) => setImportProgrammeChoice(e.target.value)}
                      className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                    >
                      {importProgrammeOptions.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                      <option value="__CUSTOM__">Other Programme…</option>
                    </select>
                    {importProgrammeChoice === '__CUSTOM__' && (
                      <input
                        type="text"
                        value={importCustomProgramme}
                        onChange={(e) => setImportCustomProgramme(e.target.value)}
                        placeholder="Enter Programme name (e.g., M.Pharm Pharmaceutics)"
                        className="glass-input w-full rounded-xl px-3.5 py-2 text-sm mt-2"
                      />
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#172554] mb-1">
                      Regulation *
                    </label>
                    <select
                      value={importRegulationChoice}
                      onChange={(e) => setImportRegulationChoice(e.target.value)}
                      className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                    >
                      {allSavedRegulations.map((r) => (
                        <option key={r} value={r}>
                          {r} (Existing in Firestore)
                        </option>
                      ))}
                      <option value="__CUSTOM__">+ New / Older PCI Regulation…</option>
                    </select>
                    {importRegulationChoice === '__CUSTOM__' && (
                      <input
                        type="text"
                        value={importCustomRegulation}
                        onChange={(e) => setImportCustomRegulation(e.target.value)}
                        placeholder="Enter Regulation (e.g., PCI 2017, PCI 2014, PCI 2026)"
                        className="glass-input w-full rounded-xl px-3.5 py-2 text-sm mt-2"
                      />
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="curriculum-import-ay"
                      className="block text-xs font-semibold text-[#172554] mb-1"
                    >
                      Academic Year *
                    </label>
                    <select
                      id="curriculum-import-ay"
                      value={importAcademicYear}
                      onChange={(e) => setImportAcademicYear(e.target.value)}
                      className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm font-mono-num"
                    >
                      {importAcademicYearOptions.map((opt) => (
                        <option key={opt.canonicalKey} value={opt.value}>
                          {opt.value}
                          {opt.isCurrent ? ' (Current Active)' : ''}
                        </option>
                      ))}
                    </select>
                    <p className="text-[11px] text-slate-500 mt-1">
                      Populated from central Academic Years in Subject Management (independent of Regulation).
                    </p>
                  </div>
                </div>

                {isImportingNewRegulation && allSavedRegulations.length > 0 && (
                  <div className="rounded-2xl p-3.5 bg-sky-50/90 border border-sky-200/80 text-xs text-sky-950 space-y-1">
                    <p className="font-bold">Separate Regulation Curriculum Guaranteed</p>
                    <p>
                      Saving under <strong>{effectiveImportRegulation}</strong> creates a separate
                      regulation dataset keyed by (Subject Code + Programme + Regulation). Existing
                      curriculum records ({allSavedRegulations.join(', ')}) remain untouched.
                    </p>
                  </div>
                )}

                <div className="glass-subsurface rounded-2xl p-3.5 text-xs text-slate-600 space-y-1">
                  <p className="font-semibold text-slate-800">Extraction &amp; Governance Rules</p>
                  <p>• Extracts all eligible Theory subjects in one pass — no per-subject prompts.</p>
                  <p>• Strictly excludes Practical, Internship, and Project courses before saving.</p>
                  <p>• Preserves exact LOCF wording, S1–S10 session order, CLOs, PO/PSO &amp; books.</p>
                  <p>• Separates regulations by (Code + Programme + Regulation) — never mixes or overwrites other regulations.</p>
                </div>
              </div>

              {/* Step 2: PDF Upload */}
              <div className="lg:col-span-7 glass-panel rounded-3xl p-6 flex flex-col justify-between gap-5">
                <div className="space-y-4">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-wider text-sky-700">
                      Step 2
                    </p>
                    <h2 className="text-base font-bold text-[#172554] mt-0.5">
                      Upload Institutional LOCF PDF
                    </h2>
                    <p className="text-xs text-slate-600 mt-1">
                      Files are parsed directly in your browser using local binary bytes (no remote
                      Blob fetch). Multi-page institutional LOCF reports up to 50 MB are supported.
                    </p>
                  </div>

                  {/* Drag & Drop Zone */}
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDragging(false);
                      const f = e.dataTransfer.files?.[0] ?? null;
                      handleSelectPdfFile(f);
                    }}
                    className={`rounded-2xl border-2 border-dashed p-7 text-center transition-all ${
                      isDragging
                        ? 'border-sky-500 bg-sky-50/70'
                        : 'border-slate-300/90 bg-white/55 hover:border-sky-400/80'
                    }`}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".pdf,application/pdf"
                      className="hidden"
                      onChange={(e) => handleSelectPdfFile(e.target.files?.[0] ?? null)}
                    />

                    {!selectedFile ? (
                      <div className="flex flex-col items-center gap-3">
                        <div className="w-12 h-12 rounded-2xl bg-sky-100/80 text-sky-700 flex items-center justify-center">
                          <Upload className="w-6 h-6" />
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-slate-800">
                            Drag and drop an LOCF PDF here
                          </p>
                          <p className="text-xs text-slate-500 mt-0.5">
                            PDF (.pdf) up to 50 MB · Text-based multi-page institutional LOCF files
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-[#172554] cursor-pointer"
                        >
                          Browse PDF File
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-col sm:flex-row items-center justify-between gap-4 text-left bg-white/80 rounded-2xl p-4 border border-sky-200/70">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-xl bg-sky-100 text-sky-700 flex items-center justify-center shrink-0">
                            <FileText className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-slate-900 truncate">
                              {selectedFile.name}
                            </p>
                            <p className="text-xs text-slate-500 tabular-nums">
                              {formatBytes(selectedFile.size)} · Ready for extraction
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            disabled={extracting}
                            className="glass-btn px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-700 cursor-pointer"
                          >
                            Replace
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedFile(null);
                              setExtractionError(null);
                              if (fileInputRef.current) fileInputRef.current.value = '';
                            }}
                            disabled={extracting}
                            className="glass-btn px-3 py-1.5 rounded-xl text-xs font-semibold text-rose-700 cursor-pointer"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Extraction Progress Bar */}
                  {extracting && extractProgress && (
                    <div className="glass-subsurface rounded-2xl p-4 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[#172554] inline-flex items-center gap-2">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600" />
                          {extractProgress.stage}
                        </span>
                        <span className="tabular-nums font-semibold text-slate-600">
                          {extractProgress.total > 0
                            ? `${Math.round((extractProgress.current / extractProgress.total) * 100)}%`
                            : ''}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-200/80 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-sky-500 to-indigo-500 transition-all duration-150"
                          style={{
                            width: `${
                              extractProgress.total > 0
                                ? Math.min(
                                    100,
                                    Math.round(
                                      (extractProgress.current / extractProgress.total) * 100
                                    )
                                  )
                                : 10
                            }%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Categorized Extraction Error Display */}
                  {extractionError && (
                    <div className="rounded-2xl p-4 bg-rose-50/95 border border-rose-200 space-y-1.5 text-xs">
                      <div className="flex items-center gap-2 font-bold text-rose-900">
                        <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                        <span>{extractionError.category}</span>
                      </div>
                      <p className="text-rose-800 leading-relaxed">{extractionError.message}</p>
                      {extractionError.detail && (
                        <p className="text-[11px] font-mono text-rose-700/90 break-words">
                          Diagnostic: {extractionError.detail}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Extraction Action Bar */}
                <div className="pt-4 border-t border-white/60 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => void handleExtractStagedInstitutionalPdf()}
                    disabled={extracting}
                    className="glass-btn px-3.5 py-2.5 rounded-xl text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                    title="Optional shortcut to load the staged B.Pharm PCI 2026 LOCF PDF bundled in public/assets/aistudio"
                  >
                    <FileText className="w-3.5 h-3.5 text-sky-600" />
                    <span>Load Staged B.Pharm LOCF PDF</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleRunExtractionFromSelectedFile()}
                    disabled={!selectedFile || extracting}
                    className="glass-btn-primary px-6 py-2.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {extracting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Extracting LOCF…</span>
                      </>
                    ) : (
                      <>
                        <FileUp className="w-4 h-4" />
                        <span>Extract Entire LOCF</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Step 3: Consolidated Extraction Review (Single Unified Screen) */}
          {extractionOutput && reconciliationPlan && (
            <div className="space-y-5">
              {/* Summary Bar */}
              <div className="glass-panel rounded-3xl p-5 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-wider text-sky-700">
                      Step 3 — Consolidated Extraction Review (Not Yet Saved)
                    </p>
                    <h2 className="text-lg font-bold text-[#172554] mt-0.5">
                      {effectiveImportProgramme} · {effectiveImportRegulation} · AY{' '}
                      {importAcademicYear}
                    </h2>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Source PDF:{' '}
                      <span className="font-semibold text-slate-800">
                        {extractionOutput.batch.fileName}
                      </span>{' '}
                      ({extractionOutput.diagnostics.totalPages} pages ·{' '}
                      {formatBytes(extractionOutput.batch.fileSize)})
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={resetImportWorkspace}
                      disabled={savingConsolidated}
                      className="glass-btn px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 cursor-pointer"
                    >
                      Upload Different PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleConfirmAndSaveConsolidated()}
                      disabled={savingConsolidated || reconciliationPlan.toWrite.length === 0}
                      className="glass-btn-primary px-5 py-2.5 rounded-xl text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {savingConsolidated ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>
                            Saving {saveProgress?.completed ?? 0}/{saveProgress?.total ?? 0}…
                          </span>
                        </>
                      ) : (
                        <>
                          <ShieldCheck className="w-4 h-4" />
                          <span>
                            Confirm &amp; Save Curriculum ({reconciliationPlan.toWrite.length}{' '}
                            Theory Subject{reconciliationPlan.toWrite.length === 1 ? '' : 's'})
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Consolidated Metrics Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  <div className="glass-subsurface rounded-2xl p-3">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Eligible Theory
                    </p>
                    <p className="mt-1 text-xl font-bold text-[#172554] tabular-nums">
                      {reconciliationPlan.items.length}
                    </p>
                  </div>
                  <div className="glass-subsurface rounded-2xl p-3">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Complete
                    </p>
                    <p className="mt-1 text-xl font-bold text-emerald-700 tabular-nums">
                      {
                        reconciliationPlan.items.filter(
                          (i) => (i.extracted.incompleteFields?.length || 0) === 0
                        ).length
                      }
                    </p>
                  </div>
                  <div className="glass-subsurface rounded-2xl p-3">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Warnings
                    </p>
                    <p className="mt-1 text-xl font-bold text-amber-700 tabular-nums">
                      {
                        reconciliationPlan.items.filter(
                          (i) => (i.extracted.incompleteFields?.length || 0) > 0
                        ).length
                      }
                    </p>
                  </div>
                  <div className="glass-subsurface rounded-2xl p-3">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      New Records
                    </p>
                    <p className="mt-1 text-xl font-bold text-sky-700 tabular-nums">
                      {reconciliationPlan.newCount}
                    </p>
                  </div>
                  <div className="glass-subsurface rounded-2xl p-3">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Matched Existing
                    </p>
                    <p className="mt-1 text-xl font-bold text-indigo-700 tabular-nums">
                      {reconciliationPlan.matchedCount}
                    </p>
                  </div>
                  <div className="glass-subsurface rounded-2xl p-3">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Practical Excluded
                    </p>
                    <p className="mt-1 text-xl font-bold text-slate-700 tabular-nums">
                      {extractionOutput.excludedSubjects.length}
                    </p>
                  </div>
                </div>

                {/* Reconciliation Strategy Control (when matching existing saved subjects) */}
                {reconciliationPlan.matchedCount > 0 && (
                  <div className="glass-subsurface rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                    <div className="text-xs text-slate-700">
                      <p className="font-bold text-[#172554]">
                        Existing Curriculum Records Matched ({reconciliationPlan.matchedCount})
                      </p>
                      <p className="mt-0.5 text-slate-600">
                        Existing Firestore document IDs and downstream allocations/questions are
                        always preserved. Choose how matched subjects should be reconciled:
                      </p>
                    </div>
                    <select
                      value={reconciliationMode}
                      onChange={(e) =>
                        setReconciliationMode(e.target.value as CurriculumReconciliationMode)
                      }
                      disabled={savingConsolidated}
                      className="glass-input rounded-xl px-3.5 py-2 text-xs font-semibold text-[#172554] lg:min-w-[320px]"
                    >
                      <option value="merge_missing">
                        Merge missing LOCF fields only (Preserve curated data)
                      </option>
                      <option value="skip_existing">
                        Preserve existing untouched (Save new subjects only)
                      </option>
                      <option value="update_preserving_manual">
                        Update from LOCF (Keep manual fields if LOCF is blank)
                      </option>
                    </select>
                  </div>
                )}

                {/* Excluded Practical/Non-Theory Transparency Toggle */}
                {extractionOutput.excludedSubjects.length > 0 && (
                  <div className="rounded-2xl bg-slate-50/80 border border-slate-200/70 px-4 py-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-700">
                        <strong className="tabular-nums">
                          {extractionOutput.diagnostics.excludedPracticalCount}
                        </strong>{' '}
                        Practical and{' '}
                        <strong className="tabular-nums">
                          {extractionOutput.diagnostics.excludedOtherCount}
                        </strong>{' '}
                        other non-Theory course(s) were automatically excluded and will not be
                        saved.
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowExcludedList((v) => !v)}
                        className="font-semibold text-sky-700 hover:text-sky-900 inline-flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        {showExcludedList ? 'Hide Excluded List' : 'View Excluded Courses'}
                        {showExcludedList ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                    {showExcludedList && (
                      <div className="mt-3 pt-3 border-t border-slate-200/70 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-48 overflow-y-auto">
                        {extractionOutput.excludedSubjects.map((ex) => (
                          <div
                            key={`${ex.code}-${ex.name}`}
                            className="bg-white/80 rounded-xl px-3 py-2 border border-slate-200/60"
                          >
                            <p className="font-mono font-bold text-slate-800">
                              {ex.code}{' '}
                              <span className="font-sans font-normal text-slate-500">
                                ({ex.classification})
                              </span>
                            </p>
                            <p className="text-[11px] text-slate-600 truncate">{ex.name}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Live Save Progress Bar */}
                {savingConsolidated && saveProgress && (
                  <div className="glass-subsurface rounded-2xl p-4 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#172554] inline-flex items-center gap-2">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600" />
                        Writing {saveProgress.code} ({saveProgress.completed} of{' '}
                        {saveProgress.total}) to Firestore…
                      </span>
                      <span className="tabular-nums font-semibold text-slate-600">
                        {Math.round((saveProgress.completed / Math.max(1, saveProgress.total)) * 100)}
                        %
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-200/80 overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-sky-500 to-emerald-500 transition-all duration-150"
                        style={{
                          width: `${Math.round(
                            (saveProgress.completed / Math.max(1, saveProgress.total)) * 100
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* Post-Save Persistence & Server Readback Report */}
                {consolidatedSaveResult && (
                  <div
                    className={`rounded-2xl p-4 border text-xs space-y-2 ${
                      consolidatedSaveResult.failedWrites.length === 0 &&
                      consolidatedSaveResult.serverReadbackMissingIds.length === 0
                        ? 'bg-emerald-50/90 border-emerald-200 text-emerald-950'
                        : 'bg-amber-50/90 border-amber-200 text-amber-950'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-bold">
                        Firestore Persistence &amp; Server Readback Report (
                        {consolidatedSaveResult.projectId} / {consolidatedSaveResult.databaseId})
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          if (effectiveImportRegulation) {
                            setSelectedRegulation(effectiveImportRegulation);
                          }
                          resetImportWorkspace();
                          setViewMode('directory');
                        }}
                        className="glass-btn px-3 py-1.5 rounded-xl font-semibold text-slate-800 cursor-pointer"
                      >
                        View {effectiveImportRegulation || 'Saved'} Curriculum
                      </button>
                    </div>
                    <p className="tabular-nums">
                      Saved: <strong>{consolidatedSaveResult.savedCount}</strong> · Confirmed on
                      Server Readback:{' '}
                      <strong>{consolidatedSaveResult.serverReadbackConfirmedCount}</strong> ·
                      Failed Writes: <strong>{consolidatedSaveResult.failedWrites.length}</strong> ·
                      Batch Record:{' '}
                      <strong>{consolidatedSaveResult.batchSaved ? 'Saved' : 'Failed'}</strong> ·
                      Total Subjects on Server:{' '}
                      <strong>{consolidatedSaveResult.serverTotalSubjects}</strong>
                    </p>
                    {consolidatedSaveResult.batchError && (
                      <p className="text-rose-800">
                        Batch metadata error: {consolidatedSaveResult.batchError}
                      </p>
                    )}
                    {consolidatedSaveResult.failedWrites.length > 0 && (
                      <div className="mt-2 max-h-40 overflow-y-auto space-y-1 bg-white/80 rounded-xl p-2.5 border border-rose-200">
                        {consolidatedSaveResult.failedWrites.map((fw) => (
                          <p key={fw.subjectId} className="text-rose-800 font-mono text-[11px]">
                            {fw.subjectCode} ({fw.subjectId}): {fw.error}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Consolidated Review Table */}
              <div className="glass-panel rounded-3xl overflow-hidden">
                <div className="p-4 border-b border-white/60 bg-white/45 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: 'ALL', label: `All (${reconciliationPlan.items.length})` },
                        {
                          id: 'COMPLETE',
                          label: `Complete (${
                            reconciliationPlan.items.filter(
                              (i) => (i.extracted.incompleteFields?.length || 0) === 0
                            ).length
                          })`,
                        },
                        {
                          id: 'WARNINGS',
                          label: `Warnings (${
                            reconciliationPlan.items.filter(
                              (i) => (i.extracted.incompleteFields?.length || 0) > 0
                            ).length
                          })`,
                        },
                        { id: 'NEW', label: `New (${reconciliationPlan.newCount})` },
                        { id: 'MATCHED', label: `Matched (${reconciliationPlan.matchedCount})` },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setReviewFilter(f.id)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer tabular-nums ${
                          reviewFilter === f.id
                            ? 'bg-white text-[#1e3a8a] shadow-sm border border-sky-200/80'
                            : 'text-slate-600 hover:bg-white/60'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  <div className="relative md:w-64">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={reviewSearch}
                      onChange={(e) => setReviewSearch(e.target.value)}
                      placeholder="Filter extracted subjects…"
                      className="glass-input w-full rounded-xl pl-8 pr-3 py-1.5 text-xs"
                    />
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200/70 bg-white/55 text-slate-500 uppercase tracking-wider">
                        <th className="py-3 px-4 font-semibold">Subject Code</th>
                        <th className="py-3 px-4 font-semibold">Subject Name</th>
                        <th className="py-3 px-3 font-semibold text-center">Credits</th>
                        <th className="py-3 px-3 font-semibold text-center">Units</th>
                        <th className="py-3 px-3 font-semibold text-center">CLOs</th>
                        <th className="py-3 px-3 font-semibold">Extraction Status</th>
                        <th className="py-3 px-3 font-semibold">Reconciliation</th>
                        <th className="py-3 px-4 font-semibold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/50">
                      {filteredReviewItems.map((item) => {
                        const sub = item.extracted;
                        const warnings = sub.incompleteFields?.length || 0;
                        const populatedUnits = (sub.units || []).filter(
                          (u) => (u.topics?.length || 0) > 0 || Boolean(u.title?.trim())
                        ).length;
                        const totalSessions = (sub.units || []).reduce(
                          (acc, u) => acc + (u.topics?.length || 0),
                          0
                        );
                        const recBadge = {
                          action: item.action,
                          label:
                            item.action === 'create'
                              ? 'New Record'
                              : item.action === 'update'
                              ? 'Update Existing'
                              : 'Keep Existing (Skip)',
                          detail: item.reason,
                        };
                        return (
                          <tr
                            key={sub.id}
                            onClick={() =>
                              setInspectedSubject({
                                subject: sub,
                                source: 'import',
                                reconciliationBadge: recBadge,
                              })
                            }
                            className="hover:bg-white/65 transition-colors cursor-pointer"
                          >
                            <td className="py-3 px-4 font-mono font-bold text-[#1e3a8a] whitespace-nowrap">
                              {sub.code}
                            </td>
                            <td className="py-3 px-4">
                              <p className="font-semibold text-slate-900 leading-snug">{sub.name}</p>
                              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                                Sem {sub.semester} · {totalSessions} sessions ·{' '}
                                {sub.recommendedBooks?.length || 0} book(s)
                              </p>
                            </td>
                            <td className="py-3 px-3 text-center tabular-nums font-semibold text-slate-900">
                              {sub.credits}
                            </td>
                            <td className="py-3 px-3 text-center tabular-nums text-slate-700">
                              {populatedUnits}/5
                            </td>
                            <td className="py-3 px-3 text-center tabular-nums text-slate-700">
                              {sub.clos?.length || 0}
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap">
                              {warnings === 0 ? (
                                <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Complete
                                </span>
                              ) : (
                                <span
                                  className="inline-flex items-center gap-1 font-semibold text-amber-700"
                                  title={sub.incompleteFields.join(' · ')}
                                >
                                  <AlertTriangle className="w-3.5 h-3.5" />
                                  {warnings} Warning{warnings === 1 ? '' : 's'}
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap">
                              <span
                                className={`font-semibold ${
                                  item.action === 'create'
                                    ? 'text-sky-700'
                                    : item.action === 'update'
                                    ? 'text-indigo-700'
                                    : 'text-slate-500'
                                }`}
                                title={item.reason}
                              >
                                {recBadge.label}
                              </span>
                            </td>
                            <td
                              className="py-3 px-4 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setInspectedSubject({
                                      subject: sub,
                                      source: 'import',
                                      reconciliationBadge: recBadge,
                                    })
                                  }
                                  className="p-1.5 rounded-lg text-slate-600 hover:text-[#1e3a8a] hover:bg-white/80 cursor-pointer"
                                  title="Inspect extracted LOCF details"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditingContext({
                                      subject: sub,
                                      source: 'import',
                                      isNew: false,
                                    })
                                  }
                                  className="p-1.5 rounded-lg text-slate-600 hover:text-sky-700 hover:bg-white/80 cursor-pointer"
                                  title="Edit extracted subject before saving"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReviewSubjects((prev) => prev.filter((x) => x.id !== sub.id))
                                  }
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50/80 cursor-pointer"
                                  title="Exclude from this import"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Subject Detail Inspector Modal */}
      {inspectedSubject && (
        <SubjectDetailInspectorModal
          subject={inspectedSubject.subject}
          reconciliationBadge={inspectedSubject.reconciliationBadge}
          onClose={() => setInspectedSubject(null)}
          onEdit={(sub) => {
            const src = inspectedSubject.source;
            setInspectedSubject(null);
            setEditingContext({ subject: sub, source: src, isNew: false });
          }}
        />
      )}

      {/* Add / Edit Theory Subject Modal */}
      {editingContext && (
        <SubjectEditorModal
          subject={editingContext.subject}
          existingSubjects={
            editingContext.source === 'import' ? reviewSubjects : savedTheorySubjects
          }
          saveLabel={
            editingContext.source === 'import'
              ? 'Apply Edit to Review'
              : editingContext.isNew
              ? 'Save Theory Subject'
              : 'Update Theory Subject'
          }
          onSave={handleSaveFromEditor}
          onClose={() => setEditingContext(null)}
        />
      )}

      {/* Delete Confirmation Modal */}
      {confirmDeleteSubject && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
        >
          <div className="glass-panel-strong rounded-3xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-base font-bold text-slate-900">Remove Subject from Curriculum?</h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Are you sure you want to delete{' '}
                  <strong>
                    {confirmDeleteSubject.code} — {confirmDeleteSubject.name}
                  </strong>{' '}
                  ({confirmDeleteSubject.programme} · {confirmDeleteSubject.regulation})?
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteSubject(null)}
                disabled={Boolean(deletingSubjectId)}
                className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteSavedSubject()}
                disabled={Boolean(deletingSubjectId)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white cursor-pointer disabled:opacity-60"
              >
                {deletingSubjectId ? 'Deleting…' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
