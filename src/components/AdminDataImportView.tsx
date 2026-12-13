import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  FileCheck2,
  FileJson,
  FileSpreadsheet,
  Filter,
  FolderUp,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type {
  AcademicYearRecord,
  AllocationDraft,
  AllocationHistoryRecord,
  AuthUser,
  CurriculumBatch,
  CurriculumSubjectMapping,
  FacultyProfile,
  Subject,
  SubjectActivation,
  SubjectAllocation,
} from '../types/exam';
import {
  classifyAllocationRecordEligibility,
  formatContextLabel,
  formatFacultyOptionLabel,
  getContextLifecycleStatus,
  getPublishedAllocationsForContext,
  getSubjectsForAllocationContext,
  isEligibleTheorySubject,
  resolveAllocationFilterOptions,
  type AllocationContextSelection,
} from '../services/allocationLogic';
import {
  auditPersistedAllocations,
  buildAllocationImportPreview,
  buildAllocationReconciliationReport,
  buildContextAllocationDraftPreview,
  buildFacultyMasterImportPreview,
  buildUnpublishedAllocationDraftDocument,
  createCurriculumSubjectMapping,
  EXPECTED_IMPORT_FILES,
  loadStagedImportFilesFromPublic,
  parseFacultyAllocationExcelFile,
  parseFacultyMasterCsvText,
  parseFacultyMasterExcelFile,
  parseInstitutionalImportJson,
  prepareAllInstitutionalAllocationsForPersistence,
  prepareFacultyProfilesForCommit,
  validateImportSources,
  type AllocationDraftImportOutcome,
  type AllocationImportPreviewRow,
  type AllocationReconciliationReport,
  type FacultyImportAction,
  type FacultyImportOutcome,
  type StagedImportBundle,
} from '../services/institutionalImport';
import {
  runAdminAllocationWriteDiagnostic,
  type AdminAllocationDiagnosticReport,
} from '../services/syncEngine';
import { LiveWriteDiagnosticPanel } from './LiveWriteDiagnosticPanel';
import { ControlledAllocationImportPanel } from './ControlledAllocationImportPanel';

interface AdminDataImportViewProps {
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
  /** Controls whether both stages or a focused Advanced Administration tool is shown. */
  mode?: 'full' | 'faculty-import' | 'allocation-import';
  onSaveSubjectMapping: (mapping: CurriculumSubjectMapping) => Promise<void>;
  onCleanupAllocations: () => Promise<{
    deletedCount: number;
    updatedTheoryCount: number;
    cleanedDraftsCount: number;
    cloudVerified: boolean;
  }>;
  onImportFacultyProfiles: (profiles: FacultyProfile[]) => Promise<void>;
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
  onSaveAllocationDraft: (draft: AllocationDraft) => Promise<void>;
  onOpenFacultyMaster: () => void;
  onOpenFacultyAllocation: () => void;
  onOpenCurriculum: () => void;
}

const EMPTY_SELECTION: AllocationContextSelection = {
  programme: '',
  regulation: '',
  academicYear: '',
  batch: '',
  semester: '',
};

type PrimaryStageTab = 'faculty-master' | 'allocations';
type AllocationSubTab =
  | 'all'
  | 'unmatched'
  | 'review'
  | 'not-allocated'
  | 'context-draft';
type FacultyActionFilter = 'all' | FacultyImportAction | 'warnings';

export const AdminDataImportView: React.FC<AdminDataImportViewProps> = ({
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
  mode = 'full',
  onSaveSubjectMapping,
  onCleanupAllocations,
  onImportFacultyProfiles,
  onPersistImportedAllocations,
  onReloadAllocations,
  onSaveAllocationDraft,
  onOpenFacultyMaster,
  onOpenFacultyAllocation,
  onOpenCurriculum,
}) => {
  // Defense-in-depth Admin-only guard
  if (user.role !== 'admin') {
    return (
      <div className="glass-panel rounded-3xl p-8 text-center space-y-2">
        <AlertCircle className="w-8 h-8 text-red-600 mx-auto" />
        <h2 className="text-base font-semibold text-[#172554]">Administrator Access Required</h2>
        <p className="text-sm text-[#64748B]">
          Institutional Faculty Master and Allocation imports are restricted to Sessional Committee
          administrators.
        </p>
      </div>
    );
  }

  const [bundle, setBundle] = useState<StagedImportBundle | null>(null);
  const [loadingSource, setLoadingSource] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [showValidationDetails, setShowValidationDetails] = useState(false);

  const [activeStage, setActiveStage] = useState<PrimaryStageTab>(
    mode === 'allocation-import' ? 'allocations' : 'faculty-master'
  );
  const [allocationSubTab, setAllocationSubTab] = useState<AllocationSubTab>('all');

  useEffect(() => {
    if (mode === 'faculty-import') {
      setActiveStage('faculty-master');
    } else if (mode === 'allocation-import') {
      setActiveStage('allocations');
    }
  }, [mode]);

  // Faculty Master preview filters
  const [facultySearch, setFacultySearch] = useState('');
  const [facultyFilter, setFacultyFilter] = useState<FacultyActionFilter>('all');

  // Allocation preview filters & manual Admin overrides for unresolved review rows / unmatched subjects
  const [allocationSearch, setAllocationSearch] = useState('');
  const [manualOverrides, setManualOverrides] = useState<Record<string, string | null>>({});
  const [pendingSubjectMappingByRow, setPendingSubjectMappingByRow] = useState<
    Record<string, string>
  >({});
  const [savingMappingRowKey, setSavingMappingRowKey] = useState<string | null>(null);
  const [mappingFeedback, setMappingFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [cleaningUp, setCleaningUp] = useState(false);

  // Explicit Admin academic context selection (never invented)
  const [contextSelection, setContextSelection] =
    useState<AllocationContextSelection>(EMPTY_SELECTION);
  const [addingNewBatch, setAddingNewBatch] = useState(false);
  const [newBatchInput, setNewBatchInput] = useState('');

  // Confirmation modal states & execution outcomes
  const [confirmFacultyModalOpen, setConfirmFacultyModalOpen] = useState(false);
  const [committingFaculty, setCommittingFaculty] = useState(false);
  const [facultyOutcome, setFacultyOutcome] = useState<FacultyImportOutcome | null>(null);
  const [facultyCommitError, setFacultyCommitError] = useState<string | null>(null);

  const [confirmDraftModalOpen, setConfirmDraftModalOpen] = useState(false);
  const [committingDraft, setCommittingDraft] = useState(false);
  const [draftOutcome, setDraftOutcome] = useState<AllocationDraftImportOutcome | null>(null);
  const [draftCommitError, setDraftCommitError] = useState<string | null>(null);

  const [confirmPersistAllotmentsOpen, setConfirmPersistAllotmentsOpen] = useState(false);
  const [persistingAllotments, setPersistingAllotments] = useState(false);
  const [persistAllotmentsError, setPersistAllotmentsError] = useState<string | null>(null);
  const [reconciliationReport, setReconciliationReport] =
    useState<AllocationReconciliationReport | null>(null);
  const [runningDiagnostic, setRunningDiagnostic] = useState(false);
  const [diagnosticReport, setDiagnosticReport] =
    useState<AdminAllocationDiagnosticReport | null>(null);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);
  const [controlledImportOpen, setControlledImportOpen] = useState(false);
  const autoSwitchedStageRef = useRef(false);

  const fileUploadRef = useRef<HTMLInputElement | null>(null);

  const handleLoadStagedFiles = useCallback(async () => {
    setLoadingSource(true);
    setSourceError(null);
    try {
      const loaded = await loadStagedImportFilesFromPublic();
      setBundle(loaded);
      setManualOverrides({});
      setFacultyOutcome(null);
      setDraftOutcome(null);
    } catch (err) {
      setSourceError(
        err instanceof Error ? err.message : 'Unable to load staged institutional import files.'
      );
    } finally {
      setLoadingSource(false);
    }
  }, []);

  // Load staged files on demand when Admin opens the Data Import tool
  useEffect(() => {
    void handleLoadStagedFiles();
  }, [handleLoadStagedFiles]);

  // Support Excel (.xlsx) and local JSON/CSV file uploads
  const handleUploadLocalFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setLoadingSource(true);
    setSourceError(null);
    setMappingFeedback(null);
    try {
      const files = Array.from(fileList);
      const excelFile = files.find(
        (f) => f.name.toLowerCase().endsWith('.xlsx') || f.name.toLowerCase().endsWith('.xls')
      );

      if (excelFile) {
        const parsedBundle =
          mode === 'faculty-import'
            ? await parseFacultyMasterExcelFile(excelFile)
            : await parseFacultyAllocationExcelFile(excelFile, facultyProfiles);
        setBundle(parsedBundle);
        setManualOverrides({});
        setPendingSubjectMappingByRow({});
        setFacultyOutcome(null);
        setDraftOutcome(null);
        setReconciliationReport(null);
        setActiveStage(mode === 'faculty-import' ? 'faculty-master' : 'allocations');
        if (mode !== 'faculty-import') {
          setAllocationSubTab('all');
        }
        return;
      }

      // Standalone Faculty Master CSV upload in faculty-import mode
      const singleCsvFile =
        mode === 'faculty-import' && files.length === 1 && files[0].name.toLowerCase().endsWith('.csv')
          ? files[0]
          : null;
      if (singleCsvFile) {
        const csvText = await singleCsvFile.text();
        const parsedBundle = parseFacultyMasterCsvText(csvText, singleCsvFile.name);
        setBundle(parsedBundle);
        setManualOverrides({});
        setPendingSubjectMappingByRow({});
        setFacultyOutcome(null);
        setDraftOutcome(null);
        setReconciliationReport(null);
        setActiveStage('faculty-master');
        return;
      }

      let nextJson = bundle?.jsonData ?? null;
      let nextFacultyCsv = bundle?.facultyMasterCsvText ?? null;
      let nextAllocCsv = bundle?.facultyAllocationCsvText ?? null;
      let nextReviewCsv = bundle?.allocationReviewCsvText ?? null;
      const uploadedNames: string[] = [];

      for (const file of files) {
        const lower = file.name.toLowerCase();
        const text = await file.text();
        if (lower.endsWith('.json')) {
          nextJson = parseInstitutionalImportJson(text);
          uploadedNames.push(file.name);
        } else if (lower.endsWith('.csv')) {
          if (lower.includes('review')) {
            nextReviewCsv = text;
          } else if (lower.includes('alloc')) {
            nextAllocCsv = text;
          } else if (lower.includes('master') || lower.includes('faculty')) {
            nextFacultyCsv = text;
          } else {
            const firstLine = text.split(/\r?\n/)[0]?.toLowerCase() || '';
            if (firstLine.includes('course_code') && firstLine.includes('matched_faculty_id')) {
              nextAllocCsv = text;
            } else if (firstLine.includes('faculty_id') && firstLine.includes('official_email')) {
              nextFacultyCsv = text;
            } else {
              nextReviewCsv = text;
            }
          }
          uploadedNames.push(file.name);
        }
      }

      if (!nextJson) {
        throw new Error(
          mode === 'faculty-import'
            ? `Upload a Faculty Master Excel (.xlsx) workbook, CSV file, or consolidated JSON file (${EXPECTED_IMPORT_FILES.json}).`
            : `Upload a Faculty Allocation Excel (.xlsx) workbook or include the consolidated JSON file (${EXPECTED_IMPORT_FILES.json}).`
        );
      }

      setBundle({
        loadedFrom: 'Local file upload',
        jsonData: nextJson,
        facultyMasterCsvText: nextFacultyCsv,
        facultyAllocationCsvText: nextAllocCsv,
        allocationReviewCsvText: nextReviewCsv,
        loadedFiles: uploadedNames,
        missingOptionalFiles: [],
      });
      setManualOverrides({});
      setPendingSubjectMappingByRow({});
      setFacultyOutcome(null);
      setDraftOutcome(null);
      setReconciliationReport(null);
    } catch (err) {
      setSourceError(err instanceof Error ? err.message : 'Unable to parse uploaded import files.');
    } finally {
      setLoadingSource(false);
      if (fileUploadRef.current) fileUploadRef.current.value = '';
    }
  };

  // Cross-validation between consolidated JSON and the 3 CSV files
  const crossValidation = useMemo(() => {
    if (!bundle) return null;
    return validateImportSources(bundle);
  }, [bundle]);

  // Faculty Master diff preview against live Firestore facultyProfiles
  const facultyPreview = useMemo(() => {
    if (!bundle) return null;
    return buildFacultyMasterImportPreview(bundle.jsonData.faculty_master, facultyProfiles);
  }, [bundle, facultyProfiles]);

  // Allocation preview with automatic Academic Curriculum matching & strict Theory-only filtering
  const allocationPreview = useMemo(() => {
    if (!bundle) return null;
    return buildAllocationImportPreview(
      bundle.jsonData.faculty_allocations,
      bundle.jsonData.faculty_master,
      facultyProfiles,
      manualOverrides,
      subjects,
      subjectMappings,
      allocations
    );
  }, [bundle, facultyProfiles, manualOverrides, subjects, subjectMappings, allocations]);

  // Theory-only persistent allotment import plan (strictly excludes Practical, Research Project, and Inactive new subjects)
  const allotmentsBatchPlan = useMemo(() => {
    if (!allocationPreview) return null;
    return prepareAllInstitutionalAllocationsForPersistence({
      allocationPreview,
      facultyProfiles,
      subjects,
      subjectActivations,
      existingAllocations: allocations,
      savedMappings: subjectMappings,
      adminUser: user,
      importBatchRef: bundle?.loadedFiles?.[0] || EXPECTED_IMPORT_FILES.json,
    });
  }, [
    allocationPreview,
    facultyProfiles,
    subjects,
    subjectActivations,
    allocations,
    subjectMappings,
    user,
    bundle,
  ]);

  // Audit existing persisted allocations for legacy Practical / Research Project or unlinked Theory entries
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

  const subjectById = useMemo(() => new Map(subjects.map((s) => [s.id, s])), [subjects]);

  const eligibleTheorySubjects = useMemo(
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

  const persistedEligibleTheoryCount = useMemo(
    () =>
      allocations.filter(
        (a) =>
          a.allocationStatus !== 'revoked' &&
          classifyAllocationRecordEligibility(a, a.subjectId ? subjectById.get(a.subjectId) ?? null : null)
            .eligible
      ).length,
    [allocations, subjectById]
  );

  // In full multi-stage mode, default to Stage 2 once Faculty Master is already populated
  useEffect(() => {
    if (
      mode === 'full' &&
      !autoSwitchedStageRef.current &&
      facultyPreview &&
      (facultyPreview.totalCount === 0 ||
        (facultyPreview.newCount === 0 && facultyPreview.updateCount === 0))
    ) {
      autoSwitchedStageRef.current = true;
      setActiveStage('allocations');
    }
  }, [mode, facultyPreview]);

  // Active Faculty Master options for manual Admin resolution in Unresolved Identity Review
  const activeFacultyOptions = useMemo(() => {
    return [...facultyProfiles]
      .filter((f) => f.active)
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }, [facultyProfiles]);

  // Real academic context options (strictly from Central Academic Year Registry + existing Firestore subjects/batches)
  const filterOptions = useMemo(
    () =>
      resolveAllocationFilterOptions(
        {
          academicYears,
          batches,
          subjects,
          allocations,
          allocationDrafts,
          allocationHistory,
        },
        contextSelection
      ),
    [
      academicYears,
      batches,
      subjects,
      allocations,
      allocationDrafts,
      allocationHistory,
      contextSelection,
    ]
  );

  const resolvedContext = filterOptions.resolved;

  const contextSubjects = useMemo(() => {
    if (!resolvedContext) return [];
    return getSubjectsForAllocationContext(subjects, resolvedContext, subjectActivations);
  }, [subjects, resolvedContext, subjectActivations]);

  const existingDraftForContext = useMemo(() => {
    if (!resolvedContext) return null;
    return allocationDrafts.find((d) => d.id === resolvedContext.contextKey) ?? null;
  }, [allocationDrafts, resolvedContext]);

  const existingPublishedForContext = useMemo(() => {
    if (!resolvedContext) return [];
    return getPublishedAllocationsForContext(allocations, subjects, resolvedContext);
  }, [allocations, subjects, resolvedContext]);

  const existingHistoryForContext = useMemo(() => {
    if (!resolvedContext) return [];
    return allocationHistory.filter((h) => h.contextKey === resolvedContext.contextKey);
  }, [allocationHistory, resolvedContext]);

  const contextLifecycle = useMemo(
    () =>
      getContextLifecycleStatus(
        existingDraftForContext,
        existingPublishedForContext,
        existingHistoryForContext
      ),
    [existingDraftForContext, existingPublishedForContext, existingHistoryForContext]
  );

  const contextDraftPreview = useMemo(() => {
    if (!resolvedContext || !allocationPreview) return null;
    return buildContextAllocationDraftPreview({
      context: resolvedContext,
      contextSubjects,
      allocationPreview,
      existingDraft: existingDraftForContext,
      existingPublishedForContext,
      facultyProfiles,
    });
  }, [
    resolvedContext,
    contextSubjects,
    allocationPreview,
    existingDraftForContext,
    existingPublishedForContext,
    facultyProfiles,
  ]);

  // Filtered Faculty Master rows for table display
  const filteredFacultyRows = useMemo(() => {
    if (!facultyPreview) return [];
    const q = facultySearch.trim().toLowerCase();
    return facultyPreview.rows.filter((row) => {
      if (facultyFilter === 'warnings' && row.warnings.length === 0) return false;
      if (facultyFilter !== 'all' && facultyFilter !== 'warnings' && row.action !== facultyFilter) {
        return false;
      }
      if (!q) return true;
      return (
        row.facultyId.toLowerCase().includes(q) ||
        row.fullName.toLowerCase().includes(q) ||
        row.email.toLowerCase().includes(q) ||
        row.department.toLowerCase().includes(q) ||
        row.designation.toLowerCase().includes(q)
      );
    });
  }, [facultyPreview, facultySearch, facultyFilter]);

  // Filtered Allocation rows for All / Unmatched / Excluded / Review / Not Allocated sub-tabs
  const filteredAllocationRows = useMemo(() => {
    if (!allocationPreview) return [];
    const q = allocationSearch.trim().toLowerCase();
    return allocationPreview.rows.filter((row) => {
      if (
        allocationSubTab === 'unmatched' &&
        row.curriculumStatus !== 'requires_curriculum_entry' &&
        row.curriculumStatus !== 'ambiguous_context'
      ) {
        return false;
      }
      if (
        allocationSubTab === 'review' &&
        (!row.eligibility.eligible || row.category !== 'review_required')
      ) {
        return false;
      }
      if (
        allocationSubTab === 'not-allocated' &&
        (!row.eligibility.eligible || row.category !== 'not_allocated')
      ) {
        return false;
      }
      if (!q) return true;
      return (
        row.courseCode.toLowerCase().includes(q) ||
        row.courseName.toLowerCase().includes(q) ||
        (row.matchedSubject?.code || '').toLowerCase().includes(q) ||
        (row.matchedSubject?.name || '').toLowerCase().includes(q) ||
        row.department.toLowerCase().includes(q) ||
        row.sourceSheet.toLowerCase().includes(q) ||
        row.facultyNameSource.toLowerCase().includes(q) ||
        row.facultyEmailSource.toLowerCase().includes(q) ||
        row.matchedFacultyId.toLowerCase().includes(q) ||
        row.matchedFacultyName.toLowerCase().includes(q) ||
        row.curriculumStatusLabel.toLowerCase().includes(q)
      );
    });
  }, [allocationPreview, allocationSubTab, allocationSearch]);

  // Persist a reusable manual subject mapping for an unmatched Theory subject
  const handleSaveRowCurriculumMapping = async (row: AllocationImportPreviewRow) => {
    const selectedSubjectId = pendingSubjectMappingByRow[row.rowKey];
    if (!selectedSubjectId) return;
    const targetSubject = subjectById.get(selectedSubjectId);
    if (!targetSubject || !isEligibleTheorySubject(targetSubject)) {
      setMappingFeedback({
        type: 'error',
        message: 'Only eligible Theory subjects from Academic Curriculum can be mapped.',
      });
      return;
    }

    setSavingMappingRowKey(row.rowKey);
    setMappingFeedback(null);
    try {
      const mapping = createCurriculumSubjectMapping({
        sourceCourseCode: row.courseCode,
        subject: targetSubject,
        adminUser: user,
        context: {
          programme: row.sourceProgramme || targetSubject.programme,
          regulation: row.sourceRegulation || targetSubject.regulation,
          academicYear: row.sourceAcademicYear || targetSubject.academicYear,
          semester: row.sourceSemester ?? targetSubject.semester,
        },
      });
      await onSaveSubjectMapping(mapping);
      setPendingSubjectMappingByRow((prev) => {
        const copy = { ...prev };
        delete copy[row.rowKey];
        return copy;
      });
      setMappingFeedback({
        type: 'success',
        message: `Saved persistent curriculum mapping: ${row.courseCode} → ${targetSubject.code} (${targetSubject.name}). Future imports will match this subject automatically.`,
      });
    } catch (err) {
      setMappingFeedback({
        type: 'error',
        message:
          err instanceof Error ? err.message : `Failed to save mapping for ${row.courseCode}.`,
      });
    } finally {
      setSavingMappingRowKey(null);
    }
  };

  const handleRunExistingDataCleanup = async () => {
    setCleaningUp(true);
    setMappingFeedback(null);
    try {
      const res = await onCleanupAllocations();
      const parts: string[] = [];
      if (res.deletedCount > 0) {
        parts.push(`removed ${res.deletedCount} excluded Practical / Research Project record(s)`);
      }
      if (res.updatedTheoryCount > 0) {
        parts.push(`auto-linked ${res.updatedTheoryCount} Theory subject(s) to Academic Curriculum`);
      }
      if (res.cleanedDraftsCount > 0) {
        parts.push(`cleaned ${res.cleanedDraftsCount} allocation draft(s)`);
      }
      setMappingFeedback({
        type: 'success',
        message:
          parts.length > 0
            ? `Existing Faculty Allocation records reconciled: ${parts.join(', ')}. Academic Curriculum, Faculty Master, and valid Theory allocations were preserved.`
            : 'All persisted Faculty Allocation records are already clean and matched.',
      });
    } catch (err) {
      setMappingFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to clean allocation records.',
      });
    } finally {
      setCleaningUp(false);
    }
  };

  // Commit Faculty Master import after explicit Admin confirmation
  const handleConfirmFacultyImport = async () => {
    if (!facultyPreview) return;
    setCommittingFaculty(true);
    setFacultyCommitError(null);
    try {
      const prepared = prepareFacultyProfilesForCommit(facultyPreview, facultyProfiles, user);
      if (prepared.profilesToWrite.length > 0) {
        await onImportFacultyProfiles(prepared.profilesToWrite);
      }
      setFacultyOutcome({
        executedAt: new Date().toISOString(),
        importedCount: prepared.importedCount,
        updatedCount: prepared.updatedCount,
        skippedCount: prepared.skippedCount,
        errorCount: prepared.errorCount,
        reviewCount: allocationPreview?.reviewRequiredCount ?? 0,
        writtenProfiles: prepared.profilesToWrite,
      });
      setConfirmFacultyModalOpen(false);
    } catch (err) {
      setFacultyCommitError(
        err instanceof Error ? err.message : 'Failed to write Faculty Master records to Firestore.'
      );
    } finally {
      setCommittingFaculty(false);
    }
  };

  // Commit Unpublished Allocation Draft after explicit Admin confirmation
  const handleConfirmSaveAllocationDraft = async () => {
    if (!contextDraftPreview || !resolvedContext) return;
    setCommittingDraft(true);
    setDraftCommitError(null);
    try {
      const draftDoc = buildUnpublishedAllocationDraftDocument({
        draftPreview: contextDraftPreview,
        existingDraft: existingDraftForContext,
        basePublishedVersion: contextLifecycle.latestPublishedVersion,
        adminUser: user,
      });
      await onSaveAllocationDraft(draftDoc);
      setDraftOutcome({
        executedAt: draftDoc.updatedAt,
        contextKey: resolvedContext.contextKey,
        contextLabel: formatContextLabel(resolvedContext),
        draft: draftDoc,
        importedAssignedCount:
          contextDraftPreview.matchedFromFileCount + contextDraftPreview.manualResolvedCount,
        updatedCount: contextDraftPreview.updatedEntriesCount,
        skippedUnchangedCount: contextDraftPreview.unchangedEntriesCount,
        preservedNotAllocatedCount:
          contextDraftPreview.preservedNotAllocatedCount +
          contextDraftPreview.subjectsNotInFileCount,
        requiringReviewCount:
          contextDraftPreview.reviewPendingCount +
          contextDraftPreview.facultyMissingOrInactiveCount,
        outOfContextSkippedCount: contextDraftPreview.outOfContextFileRowsCount,
      });
      setConfirmDraftModalOpen(false);
    } catch (err) {
      setDraftCommitError(
        err instanceof Error ? err.message : 'Failed to save unpublished Allocation Draft.'
      );
    } finally {
      setCommittingDraft(false);
    }
  };

  // Persist eligible Theory subject allotments directly to Firestore /allocations (unpublished)
  const handleConfirmPersistAllAllotments = async () => {
    if (!allotmentsBatchPlan) return;
    setPersistingAllotments(true);
    setPersistAllotmentsError(null);
    setDiagnosticReport(null);
    setDiagnosticError(null);
    try {
      const writeResult = await onPersistImportedAllocations(
        allotmentsBatchPlan.recordsToWrite,
        allotmentsBatchPlan.invalidExistingAllocationIdsToDelete
      );
      const report = buildAllocationReconciliationReport({
        plan: allotmentsBatchPlan,
        persistedAllocations: writeResult.verifiedAllocations,
        failedWrites: writeResult.failedWrites,
        removedInvalidAllocationsCount: writeResult.removedInvalidCount,
        cloudVerified: writeResult.cloudVerified,
        importBatchRef: bundle?.loadedFiles?.[0] || EXPECTED_IMPORT_FILES.json,
      });
      setReconciliationReport(report);
      setConfirmPersistAllotmentsOpen(false);
    } catch (err) {
      setPersistAllotmentsError(
        err instanceof Error
          ? err.message
          : 'Failed to persist eligible Theory subject allotments to Firestore.'
      );
    } finally {
      setPersistingAllotments(false);
    }
  };

  const handleRunLiveWriteDiagnostic = async () => {
    if (runningDiagnostic) return;
    setRunningDiagnostic(true);
    setDiagnosticError(null);
    setDiagnosticReport(null);
    try {
      const result = await runAdminAllocationWriteDiagnostic(user);
      setDiagnosticReport(result);
    } catch (err) {
      setDiagnosticError(
        err instanceof Error ? err.message : 'Unable to execute Firestore write diagnostic.'
      );
    } finally {
      setRunningDiagnostic(false);
    }
  };

  const handleAddBatchConfirm = () => {
    const cleaned = newBatchInput.trim();
    if (!cleaned) return;
    setContextSelection((prev) => ({ ...prev, batch: cleaned }));
    setNewBatchInput('');
    setAddingNewBatch(false);
  };

  const totalActionableFaculty = (facultyPreview?.newCount ?? 0) + (facultyPreview?.updateCount ?? 0);
  const hasUnimportedFacultyNeededForAllocations = useMemo(() => {
    if (!allocationPreview) return false;
    return allocationPreview.rows.some(
      (r) =>
        r.eligibility.eligible &&
        r.category === 'matched' &&
        !r.resolvedProfile &&
        r.existsInImportFacultyMaster
    );
  }, [allocationPreview]);

  return (
    <div className="space-y-5">
      {/* Hidden local file uploader (supports Excel .xlsx/.xls + JSON + CSV) */}
      <input
        ref={fileUploadRef}
        type="file"
        multiple
        accept=".xlsx,.xls,.json,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/json,text/csv"
        onChange={(e) => void handleUploadLocalFiles(e.target.files)}
        className="hidden"
      />

      {/* Source Bundle & JSON/CSV Cross-Validation Panel */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="icon-glass-blue w-11 h-11 rounded-2xl flex items-center justify-center shrink-0">
              {mode === 'faculty-import' ? (
                <Users className="w-5 h-5 text-[#3975E8]" />
              ) : (
                <Database className="w-5 h-5 text-[#3975E8]" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-[#172554] leading-snug">
                {mode === 'faculty-import'
                  ? 'Faculty Master Excel & CSV Import'
                  : mode === 'allocation-import'
                  ? 'Subject Allocation Excel & Institutional Import'
                  : 'Institutional Faculty & Allocation Import Staging'}
              </h2>
              <p className="text-xs sm:text-sm text-[#64748B] mt-0.5">
                {mode === 'faculty-import'
                  ? 'Upload an Excel (.xlsx), CSV, or institutional JSON file to add newly appointed faculty or update department, designation, and email. Existing Faculty IDs are preserved and require Admin confirmation.'
                  : mode === 'allocation-import'
                  ? 'Upload an Excel (.xlsx) allocation workbook or load the staged institutional dataset. Validates Active Theory eligibility, detects duplicates and conflicts, and requires explicit Admin confirmation with Firestore server readback.'
                  : 'Upload an Excel (.xlsx) Faculty Allocation file or load the staged institutional dataset. Automatically matches eligible Theory subjects to Academic Curriculum and prevents duplicate allocations.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {mode === 'full' && (
              <button
                type="button"
                onClick={() => void handleRunLiveWriteDiagnostic()}
                disabled={runningDiagnostic}
                className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-[#172554] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                {runningDiagnostic ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#3975E8]" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5 text-[#3975E8]" />
                )}
                <span>
                  {runningDiagnostic ? 'Running Live Diagnostic…' : 'Run Live Write Diagnostic'}
                </span>
              </button>
            )}
            {mode !== 'faculty-import' && (
              <button
                type="button"
                onClick={() => setControlledImportOpen((prev) => !prev)}
                className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-[#3975E8] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Database className="w-3.5 h-3.5" />
                <span>Controlled Two-Phase Import</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleLoadStagedFiles()}
              disabled={loadingSource}
              className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-[#172554] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingSource ? 'animate-spin' : ''}`} />
              <span>Reload Staged Dataset</span>
            </button>
            <button
              type="button"
              onClick={() => fileUploadRef.current?.click()}
              disabled={loadingSource}
              className="glass-btn-primary rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              <FolderUp className="w-3.5 h-3.5" />
              <span>
                {mode === 'faculty-import'
                  ? 'Upload Faculty Excel / CSV'
                  : 'Upload Allocation Excel / JSON'}
              </span>
            </button>
          </div>
        </div>

        <LiveWriteDiagnosticPanel
          running={runningDiagnostic}
          report={diagnosticReport}
          error={diagnosticError}
          onDismiss={() => {
            setDiagnosticReport(null);
            setDiagnosticError(null);
          }}
        />

        {mode !== 'faculty-import' && (
          <ControlledAllocationImportPanel
            user={user}
            open={controlledImportOpen}
            onClose={() => setControlledImportOpen(false)}
            onSyncReloadedAllocations={onReloadAllocations}
          />
        )}

        {sourceError && (
          <div className="rounded-2xl bg-amber-50/90 border border-amber-200/80 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">Import Source Unavailable</p>
              <p className="text-amber-800">{sourceError}</p>
            </div>
          </div>
        )}

        {bundle && crossValidation && (
          <div className="glass-subsurface rounded-2xl p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {crossValidation.overallValid ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                )}
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[#172554]">
                    {crossValidation.overallValid
                      ? 'JSON & CSV Cross-Validation Verified'
                      : 'Cross-Validation Discrepancies Detected'}
                  </p>
                  <p className="text-[11px] text-[#64748B] truncate">
                    Source: {bundle.loadedFrom} · {bundle.loadedFiles.length} file(s) loaded ·{' '}
                    {crossValidation.jsonFacultyCount} faculty ·{' '}
                    {crossValidation.jsonAllocationCount} allocations (
                    {crossValidation.matchedAllocationCount} matched,{' '}
                    {crossValidation.jsonReviewCount} review, {crossValidation.notAllocatedCount}{' '}
                    not allocated)
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowValidationDetails((prev) => !prev)}
                className="text-xs font-medium text-[#3975E8] hover:text-[#172554] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>{showValidationDetails ? 'Hide validation checks' : 'View validation checks'}</span>
                {showValidationDetails ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            {showValidationDetails && (
              <div className="pt-3 border-t border-[#172554]/8 grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
                    Automated Source Verification
                  </p>
                  <ul className="space-y-1.5">
                    {crossValidation.checks.map((chk) => (
                      <li
                        key={chk.key}
                        className="flex items-start gap-2 text-xs text-[#172554]"
                      >
                        {chk.passed ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                        )}
                        <span>
                          <span className="font-medium">{chk.label}:</span>{' '}
                          <span className="text-[#64748B]">{chk.detail}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
                    Import Governance Rules
                  </p>
                  <ul className="space-y-1 text-xs text-[#64748B] list-disc pl-4">
                    {(bundle.jsonData.notes && bundle.jsonData.notes.length > 0
                      ? bundle.jsonData.notes
                      : [
                          'Employee ID is used as both Faculty ID and login username.',
                          'Subject allocations match strictly by supplied matched_faculty_id.',
                          'Unresolved identity records are separated for manual Admin review.',
                          'Academic context is never invented and allocations stay unpublished drafts.',
                        ]
                    ).map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Primary Two-Stage Navigation Tabs (shown only in combined full mode) */}
      {bundle && facultyPreview && allocationPreview && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            {mode === 'full' ? (
              <div className="glass-panel rounded-2xl p-1 inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setActiveStage('faculty-master')}
                  className={`px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-2 transition-all whitespace-nowrap cursor-pointer ${
                    activeStage === 'faculty-master'
                      ? 'bg-gradient-to-r from-[#5274F2] via-[#686AEF] to-[#8662EE] text-white shadow-sm'
                      : 'text-[#172554]/80 hover:bg-white/60'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>1. Faculty Master Preview</span>
                  <span className="font-mono-num opacity-90">{facultyPreview.totalCount}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveStage('allocations')}
                  className={`px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-2 transition-all whitespace-nowrap cursor-pointer ${
                    activeStage === 'allocations'
                      ? 'bg-gradient-to-r from-[#5274F2] via-[#686AEF] to-[#8662EE] text-white shadow-sm'
                      : 'text-[#172554]/80 hover:bg-white/60'
                  }`}
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  <span>2. Subject Allocations &amp; Review</span>
                  <span className="font-mono-num opacity-90">{allocationPreview.totalCount}</span>
                </button>
              </div>
            ) : (
              <div />
            )}

            <div className="flex flex-wrap items-center gap-3 text-xs text-[#64748B]">
              <span>
                Live Firestore Faculty Master:{' '}
                <strong className="font-mono-num text-[#172554]">{facultyProfiles.length}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Persisted Theory Allotments:{' '}
                <strong className="font-mono-num text-[#172554]">
                  {persistedEligibleTheoryCount}
                </strong>
              </span>
              {allotmentsBatchPlan && (allotmentsBatchPlan.excludedInactiveCount ?? 0) > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-700">
                    Inactive Subjects Excluded:{' '}
                    <strong className="font-mono-num">
                      {allotmentsBatchPlan.excludedInactiveCount}
                    </strong>
                  </span>
                </>
              )}
            </div>
          </div>

          {/* ================================================================= */}
          {/* STAGE 1: FACULTY MASTER IMPORT PREVIEW & COMMIT                   */}
          {/* ================================================================= */}
          {activeStage === 'faculty-master' && (
            <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-5">
              {/* Execution Outcome Report (when completed) */}
              {facultyOutcome && (
                <div className="rounded-2xl bg-emerald-50/90 border border-emerald-200/80 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="text-sm font-semibold text-emerald-950">
                        Faculty Master Import Completed
                      </p>
                      <p className="text-xs text-emerald-900 font-mono-num">
                        Imported: {facultyOutcome.importedCount} · Updated:{' '}
                        {facultyOutcome.updatedCount} · Skipped (Existing):{' '}
                        {facultyOutcome.skippedCount} · Errors: {facultyOutcome.errorCount} ·
                        Allocation Records Requiring Review: {facultyOutcome.reviewCount}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={onOpenFacultyMaster}
                      className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold text-[#172554] whitespace-nowrap cursor-pointer"
                    >
                      Open Faculty Master
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveStage('allocations')}
                      className="glass-btn-primary rounded-xl px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                    >
                      <span>Proceed to Allocations</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* Metrics Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="glass-subsurface rounded-2xl p-3.5">
                  <p className="text-[11px] font-medium text-[#64748B]">Records in File</p>
                  <p className="text-xl font-bold font-mono-num text-[#172554] mt-1">
                    {facultyPreview.totalCount}
                  </p>
                </div>
                <div className="glass-subsurface rounded-2xl p-3.5">
                  <p className="text-[11px] font-medium text-[#64748B]">New to Import</p>
                  <p className="text-xl font-bold font-mono-num text-[#3975E8] mt-1">
                    {facultyPreview.newCount}
                  </p>
                </div>
                <div className="glass-subsurface rounded-2xl p-3.5">
                  <p className="text-[11px] font-medium text-[#64748B]">Updates Existing</p>
                  <p className="text-xl font-bold font-mono-num text-amber-700 mt-1">
                    {facultyPreview.updateCount}
                  </p>
                </div>
                <div className="glass-subsurface rounded-2xl p-3.5">
                  <p className="text-[11px] font-medium text-[#64748B]">Skipped (Identical)</p>
                  <p className="text-xl font-bold font-mono-num text-emerald-700 mt-1">
                    {facultyPreview.skippedCount}
                  </p>
                </div>
                <div className="glass-subsurface rounded-2xl p-3.5">
                  <p className="text-[11px] font-medium text-[#64748B]">Notices / Errors</p>
                  <p className="text-xl font-bold font-mono-num text-[#172554] mt-1">
                    {facultyPreview.warningCount} / {facultyPreview.errorCount}
                  </p>
                </div>
              </div>

              {/* Filter & Commit Action Bar */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
                  <div className="relative flex-1 min-w-[210px] max-w-sm">
                    <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={facultySearch}
                      onChange={(e) => setFacultySearch(e.target.value)}
                      placeholder="Search Employee ID, name, email, department..."
                      className="glass-input w-full rounded-xl pl-8 pr-3 py-2 text-xs text-[#172554]"
                    />
                  </div>

                  <div className="inline-flex items-center gap-1 glass-subsurface rounded-xl p-1">
                    {(
                      [
                        ['all', `All (${facultyPreview.totalCount})`],
                        ['new', `New (${facultyPreview.newCount})`],
                        ['update', `Update (${facultyPreview.updateCount})`],
                        ['skip_unchanged', `Skipped (${facultyPreview.skippedCount})`],
                        ['warnings', `Notices (${facultyPreview.warningCount})`],
                      ] as [FacultyActionFilter, string][]
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setFacultyFilter(key)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                          facultyFilter === key
                            ? 'bg-white text-[#172554] shadow-xs font-semibold'
                            : 'text-[#64748B] hover:text-[#172554]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setFacultyCommitError(null);
                    setConfirmFacultyModalOpen(true);
                  }}
                  disabled={totalActionableFaculty === 0}
                  className="glass-btn-primary rounded-xl px-4 py-2.5 text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>
                    {totalActionableFaculty > 0
                      ? `Review & Import ${totalActionableFaculty} Faculty Record${totalActionableFaculty === 1 ? '' : 's'}`
                      : 'All Faculty Records Up to Date'}
                  </span>
                </button>
              </div>

              {/* Faculty Master Preview Table */}
              <div className="overflow-x-auto rounded-2xl border border-[#172554]/10 bg-white/70">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#172554]/10 bg-white/80 text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
                      <th className="py-2.5 px-3 w-10">#</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Faculty ID / Username</th>
                      <th className="py-2.5 px-3">Faculty Name &amp; Designation</th>
                      <th className="py-2.5 px-3">Official Email</th>
                      <th className="py-2.5 px-3">Department</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Import Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#172554]/8 text-xs">
                    {filteredFacultyRows.map((row) => (
                      <tr key={`${row.rowIndex}-${row.facultyId}`} className="hover:bg-white/75">
                        <td className="py-2.5 px-3 font-mono-num text-[#64748B]">
                          {row.rowIndex}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className="font-mono-num font-semibold text-[#172554]">
                            {row.facultyId || '—'}
                          </span>
                          <p className="text-[11px] text-[#64748B]">Username: {row.username || '—'}</p>
                        </td>
                        <td className="py-2.5 px-3">
                          <p className="font-medium text-[#172554]">{row.fullName}</p>
                          <p className="text-[11px] text-[#64748B]">{row.designation}</p>
                        </td>
                        <td className="py-2.5 px-3">
                          <p className="text-[#172554]">{row.email || '—'}</p>
                          {row.warnings.map((w, idx) => (
                            <p
                              key={idx}
                              className="text-[11px] text-amber-700 mt-0.5 flex items-start gap-1"
                            >
                              <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                              <span>{w}</span>
                            </p>
                          ))}
                        </td>
                        <td className="py-2.5 px-3 text-[#172554]/90">{row.department}</td>
                        <td className="py-2.5 px-3">
                          {row.action === 'new' && (
                            <span className="text-xs font-semibold text-[#3975E8]">
                              Import New
                            </span>
                          )}
                          {row.action === 'update' && (
                            <div>
                              <span className="text-xs font-semibold text-amber-700">
                                Update Existing
                              </span>
                              <p className="text-[11px] text-[#64748B]">
                                Changes: {row.changedFields.join(', ')}
                              </p>
                            </div>
                          )}
                          {row.action === 'skip_unchanged' && (
                            <span className="text-xs font-medium text-emerald-700">
                              Skip (Already Exists)
                            </span>
                          )}
                          {row.action === 'error' && (
                            <div className="text-red-700">
                              <span className="text-xs font-semibold">Blocked</span>
                              {row.errors.map((err, i) => (
                                <p key={i} className="text-[11px]">
                                  {err}
                                </p>
                              ))}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                    {filteredFacultyRows.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-xs text-[#64748B]">
                          No faculty records match the current search or filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* ================================================================= */}
          {/* STAGE 2: SUBJECT ALLOCATIONS, UNRESOLVED REVIEW & DRAFT IMPORT    */}
          {/* ================================================================= */}
          {activeStage === 'allocations' && (
            <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-5">
              {/* Helpful prompt if Faculty Master has not yet been imported */}
              {hasUnimportedFacultyNeededForAllocations && (
                <div className="rounded-2xl bg-blue-50/90 border border-blue-200/80 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-[#172554]">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 text-[#3975E8] shrink-0 mt-0.5" />
                    <p>
                      Some matched Faculty IDs in the allocation file are not yet saved in
                      Firestore Faculty Master. Import Faculty Master first so all matched
                      allocations link cleanly to active faculty profiles.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveStage('faculty-master')}
                    className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold text-[#3975E8] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Go to Faculty Master Import
                  </button>
                </div>
              )}

              {/* Allocation Draft Execution Report */}
              {draftOutcome && (
                <div className="rounded-2xl bg-emerald-50/90 border border-emerald-200/80 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="text-sm font-semibold text-emerald-950">
                        Unpublished Allocation Draft Saved — {draftOutcome.contextLabel}
                      </p>
                      <p className="text-xs text-emerald-900 font-mono-num">
                        Assigned: {draftOutcome.importedAssignedCount} · Updated:{' '}
                        {draftOutcome.updatedCount} · Skipped (Unchanged):{' '}
                        {draftOutcome.skippedUnchangedCount} · Preserved Not Allocated:{' '}
                        {draftOutcome.preservedNotAllocatedCount} · Requiring Review:{' '}
                        {draftOutcome.requiringReviewCount} · Outside Selected Context:{' '}
                        {draftOutcome.outOfContextSkippedCount}
                      </p>
                      <p className="text-[11px] text-emerald-800">
                        Status remains Unpublished Draft. Faculty Portal access will not change
                        until you review and publish in Faculty Allocation.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenFacultyAllocation}
                    className="glass-btn-primary rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>Review &amp; Publish in Faculty Allocation</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Mapping / Cleanup Feedback Banner */}
              {mappingFeedback && (
                <div
                  className={`rounded-2xl px-4 py-3 flex items-center justify-between gap-3 border text-xs ${
                    mappingFeedback.type === 'success'
                      ? 'bg-emerald-50/90 border-emerald-200 text-emerald-950'
                      : 'bg-rose-50/90 border-rose-200 text-rose-900'
                  }`}
                >
                  <div className="flex items-start gap-2">
                    {mappingFeedback.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    )}
                    <span className="font-medium leading-snug">{mappingFeedback.message}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMappingFeedback(null)}
                    className="p-1 rounded-lg hover:bg-white/60 shrink-0"
                    aria-label="Dismiss message"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Existing Persisted Data Audit & Cleanup Banner */}
              {existingAudit.hasIssues && (
                <div className="rounded-2xl bg-amber-50/90 border border-amber-200/90 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-semibold">
                        Existing Persisted Allocations Require Cleanup &amp; Curriculum Reconciliation
                      </p>
                      <p className="text-amber-900 leading-relaxed">
                        Found{' '}
                        <strong>{existingAudit.invalidPracticalAllocations.length}</strong>{' '}
                        Practical and{' '}
                        <strong>{existingAudit.invalidResearchProjectAllocations.length}</strong>{' '}
                        Research Project allocation record(s) to remove, plus{' '}
                        <strong>{existingAudit.autoLinkedTheoryUpdates.length}</strong> Theory
                        allocation(s) ready for automatic Academic Curriculum linking. Academic
                        Curriculum, Faculty Master, and valid Theory allocations remain untouched.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRunExistingDataCleanup()}
                    disabled={cleaningUp}
                    className="glass-btn-primary rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${cleaningUp ? 'animate-spin' : ''}`} />
                    <span>{cleaningUp ? 'Cleaning…' : 'Clean & Reconcile Existing Data'}</span>
                  </button>
                </div>
              )}

              {/* Eligible Theory Subject Allotments Persistence Action Banner */}
              {allotmentsBatchPlan && (
                <div className="rounded-2xl bg-blue-50/75 border border-blue-200/80 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Database className="w-4 h-4 text-[#3975E8]" />
                      <p className="text-sm font-semibold text-[#172554]">
                        Persist {allotmentsBatchPlan.eligibleTheoryRowsCount} Eligible Theory
                        Subject Allotments into Faculty Allocation
                      </p>
                    </div>
                    <p className="text-xs text-[#475569] leading-relaxed">
                      Automatically matches exact course codes to Academic Curriculum without
                      modifying Academic Curriculum or Faculty Master, and keeps imported records{' '}
                      <strong>unpublished</strong> until confirmed and published.
                    </p>
                    <p className="text-[11.5px] font-mono-num text-[#172554]">
                      Auto-matched Theory:{' '}
                      <strong className="text-emerald-700">
                        {allotmentsBatchPlan.automaticallyMatchedCount}
                      </strong>{' '}
                      · Unmatched Theory:{' '}
                      <strong className="text-indigo-700">
                        {allotmentsBatchPlan.curriculumMappingRequiredCount}
                      </strong>{' '}
                      · New to create: <strong>{allotmentsBatchPlan.newToCreateCount}</strong> ·
                      Existing matched:{' '}
                      <strong>
                        {allotmentsBatchPlan.existingUnchangedCount +
                          allotmentsBatchPlan.existingToUpdateCount +
                          allotmentsBatchPlan.alreadyPublishedMatchedCount}
                      </strong>{' '}
                      · Linked via Faculty ID:{' '}
                      <strong className="text-emerald-700">
                        {allotmentsBatchPlan.successfullyLinkedCount}
                      </strong>
                      {allotmentsBatchPlan.invalidExistingAllocationIdsToDelete.length > 0 && (
                        <>
                          {' '}
                          · Stale records to remove:{' '}
                          <strong className="text-amber-700">
                            {allotmentsBatchPlan.invalidExistingAllocationIdsToDelete.length}
                          </strong>
                        </>
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setPersistAllotmentsError(null);
                        setConfirmPersistAllotmentsOpen(true);
                      }}
                      className="glass-btn-primary rounded-xl px-4 py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <ShieldCheck className="w-4 h-4" />
                      <span>
                        {allotmentsBatchPlan.recordsToWrite.length > 0
                          ? `Import ${allotmentsBatchPlan.recordsToWrite.length} Theory Allotment(s)`
                          : allotmentsBatchPlan.invalidExistingAllocationIdsToDelete.length > 0
                          ? `Clean ${allotmentsBatchPlan.invalidExistingAllocationIdsToDelete.length} Invalid & Reconcile`
                          : `Verify & Reconcile ${allotmentsBatchPlan.eligibleTheoryRowsCount} Theory Allotments`}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={onOpenFacultyAllocation}
                      className="glass-btn rounded-xl px-3.5 py-2.5 text-xs font-semibold text-[#172554] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <span>Open Faculty Allocation</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* Verified Database Reconciliation Report */}
              {reconciliationReport && (
                <div className="rounded-2xl bg-emerald-50/90 border border-emerald-200/80 p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-sm font-semibold text-emerald-950">
                          Database Reconciliation Report —{' '}
                          {reconciliationReport.verifiedPersistedCount} /{' '}
                          {reconciliationReport.eligibleTheoryRowsCount} Eligible Theory Allotments
                          Verified
                        </p>
                        <p className="text-[11.5px] text-emerald-800">
                          {reconciliationReport.cloudVerified
                            ? 'Verified directly against live Firestore /allocations collection.'
                            : 'Verified against persisted local allocation records.'}
                          {reconciliationReport.removedInvalidAllocationsCount > 0
                            ? ` Removed ${reconciliationReport.removedInvalidAllocationsCount} stale non-eligible record(s).`
                            : ''}{' '}
                          Faculty Master &amp; Academic Curriculum were preserved untouched.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenFacultyAllocation}
                      className="glass-btn-primary rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <span>Review &amp; Publish in Faculty Allocation</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 text-xs">
                    <div className="bg-white/75 rounded-xl p-2.5 border border-emerald-200/60">
                      <p className="text-[10.5px] text-[#64748B]">Total Rows Processed</p>
                      <p className="text-base font-bold font-mono-num text-[#172554]">
                        {reconciliationReport.totalSourceRows}
                      </p>
                    </div>
                    <div className="bg-white/75 rounded-xl p-2.5 border border-emerald-200/60">
                      <p className="text-[10.5px] text-[#64748B]">Auto-Matched Theory</p>
                      <p className="text-base font-bold font-mono-num text-emerald-700">
                        {reconciliationReport.automaticallyMatchedCount} /{' '}
                        {reconciliationReport.eligibleTheoryRowsCount}
                      </p>
                    </div>
                    <div className="bg-white/75 rounded-xl p-2.5 border border-emerald-200/60">
                      <p className="text-[10.5px] text-[#64748B]">New / Existing Matched</p>
                      <p className="text-base font-bold font-mono-num text-[#3975E8]">
                        {reconciliationReport.newAllocationsCreatedCount} /{' '}
                        {reconciliationReport.existingAllocationsMatchedCount}
                      </p>
                    </div>
                    <div className="bg-white/75 rounded-xl p-2.5 border border-emerald-200/60">
                      <p className="text-[10.5px] text-[#64748B]">Linked / Review / Unassigned</p>
                      <p className="text-base font-bold font-mono-num text-amber-700">
                        {reconciliationReport.successfullyLinkedCount} /{' '}
                        {reconciliationReport.facultyIdentityReviewRequiredCount} /{' '}
                        {reconciliationReport.notAllocatedCount}
                      </p>
                    </div>
                    <div className="bg-white/75 rounded-xl p-2.5 border border-emerald-200/60">
                      <p className="text-[10.5px] text-[#64748B]">Unmatched / Context / Failed</p>
                      <p className="text-base font-bold font-mono-num text-[#172554]">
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
                    <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 space-y-2 text-xs text-rose-900">
                      <p className="font-semibold">
                        Failed Firestore Writes ({reconciliationReport.failedWrites.length}):
                      </p>
                      <ul className="list-disc pl-4 space-y-0.5">
                        {reconciliationReport.failedWrites.slice(0, 10).map((fw) => (
                          <li key={fw.allocationId}>
                            <strong>{fw.courseCode}</strong> ({fw.courseName}): {fw.error}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* 4-Metric Import Preview Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <button
                  type="button"
                  onClick={() => setAllocationSubTab('all')}
                  className={`glass-subsurface rounded-2xl p-3 text-left transition cursor-pointer ${
                    allocationSubTab === 'all' ? 'ring-2 ring-[#3975E8]/40' : 'hover:bg-white/70'
                  }`}
                >
                  <p className="text-[11px] font-medium text-[#64748B]">Total Rows Processed</p>
                  <p className="text-xl font-bold font-mono-num text-[#172554] mt-1">
                    {allocationPreview.totalRowsProcessed}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setAllocationSubTab('all')}
                  className="glass-subsurface rounded-2xl p-3 text-left hover:bg-white/70 transition cursor-pointer"
                >
                  <p className="text-[11px] font-medium text-[#64748B]">
                    Auto-Matched Theory
                  </p>
                  <p className="text-xl font-bold font-mono-num text-emerald-700 mt-1">
                    {allocationPreview.automaticallyMatchedTheoryCount}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setAllocationSubTab('unmatched')}
                  className={`glass-subsurface rounded-2xl p-3 text-left transition cursor-pointer ${
                    allocationSubTab === 'unmatched'
                      ? 'ring-2 ring-indigo-500/45'
                      : 'hover:bg-white/70'
                  }`}
                >
                  <p className="text-[11px] font-medium text-[#64748B]">Unmatched Theory</p>
                  <p className="text-xl font-bold font-mono-num text-indigo-700 mt-1">
                    {allocationPreview.unmatchedTheoryCount}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setAllocationSubTab('context-draft')}
                  className={`glass-subsurface rounded-2xl p-3 text-left transition cursor-pointer ${
                    allocationSubTab === 'context-draft'
                      ? 'ring-2 ring-violet-500/45'
                      : 'hover:bg-white/70'
                  }`}
                >
                  <p className="text-[11px] font-medium text-[#64748B]">Awaiting Confirmation</p>
                  <p className="text-xl font-bold font-mono-num text-violet-700 mt-1">
                    {allocationPreview.awaitingConfirmationCount}
                  </p>
                </button>
              </div>

              {/* Allocation Sub-Navigation Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#172554]/10 pb-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ['all', `All Rows (${allocationPreview.totalRowsProcessed})`],
                      [
                        'unmatched',
                        `Unmatched Subjects (${allocationPreview.unmatchedTheoryCount})`,
                      ],
                      ['review', `Identity Review (${allocationPreview.reviewRequiredCount})`],
                      [
                        'not-allocated',
                        `Not Allocated (${allocationPreview.notAllocatedCount})`,
                      ],
                      ['context-draft', 'Confirm Context & Save Draft'],
                    ] as [AllocationSubTab, string][]
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setAllocationSubTab(key)}
                      className={`px-3 py-2 rounded-xl text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                        allocationSubTab === key
                          ? 'bg-white text-[#3975E8] shadow-xs border border-[#3975E8]/25'
                          : 'text-[#64748B] hover:text-[#172554] hover:bg-white/50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {allocationSubTab !== 'context-draft' && (
                  <div className="relative min-w-[220px] flex-1 max-w-xs">
                    <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={allocationSearch}
                      onChange={(e) => setAllocationSearch(e.target.value)}
                      placeholder="Filter course code, title, faculty ID, status..."
                      className="glass-input w-full rounded-xl pl-8 pr-3 py-1.5 text-xs text-[#172554]"
                    />
                  </div>
                )}
              </div>

              {/* SUB-TABS: ALL, UNMATCHED SUBJECTS, EXCLUDED, IDENTITY REVIEW, NOT ALLOCATED */}
              {allocationSubTab !== 'context-draft' && (
                <div className="space-y-3">
                  {allocationSubTab === 'unmatched' && (
                    <div className="rounded-2xl bg-indigo-50/85 border border-indigo-200/80 px-4 py-3 text-xs text-indigo-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-start gap-2.5">
                        <BookOpen className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-semibold">
                            Unmatched Theory Subjects (Not Found in Academic Curriculum or Ambiguous
                            Context)
                          </p>
                          <p className="text-indigo-900 mt-0.5">
                            Fuzzy name matching is disabled to guarantee accuracy. Add the missing
                            Theory course in Academic Curriculum first, or map an existing Theory
                            curriculum subject below. Saved mappings are persisted and reused
                            automatically in all subsequent imports.
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={onOpenCurriculum}
                        className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold text-indigo-800 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Open Academic Curriculum
                      </button>
                    </div>
                  )}

                  {allocationSubTab === 'review' && (
                    <div className="rounded-2xl bg-amber-50/85 border border-amber-200/80 px-4 py-3 text-xs text-amber-950 flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-semibold">
                          Unresolved Faculty Identity Records (Manual Admin Review)
                        </p>
                        <p className="text-amber-900 mt-0.5">
                          These eligible Theory courses had no exact institutional email match in
                          Faculty Master and were intentionally NOT auto-assigned by name. You may
                          leave them as Not Allocated or explicitly select an active Faculty Master
                          member below.
                        </p>
                      </div>
                    </div>
                  )}

                  {allocationSubTab === 'not-allocated' && (
                    <div className="rounded-2xl bg-white/75 border border-[#172554]/10 px-4 py-3 text-xs text-[#172554] flex items-start gap-2.5">
                      <FileCheck2 className="w-4 h-4 text-[#3975E8] shrink-0 mt-0.5" />
                      <div>
                        <p className="font-semibold">
                          Eligible Theory Subjects Preserved as Not Allocated
                        </p>
                        <p className="text-[#64748B] mt-0.5">
                          These Theory courses have no faculty assignment in the workbook and will
                          be preserved explicitly as Not Allocated.
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="overflow-x-auto rounded-2xl border border-[#172554]/10 bg-white/70">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#172554]/10 bg-white/80 text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
                          <th className="py-2.5 px-3 whitespace-nowrap">Course Code</th>
                          <th className="py-2.5 px-3">Subject &amp; Curriculum Match</th>
                          <th className="py-2.5 px-3">Source Faculty Entry</th>
                          <th className="py-2.5 px-3">
                            {allocationSubTab === 'review'
                              ? 'Manual Admin Resolution'
                              : 'Matched Faculty ID'}
                          </th>
                          <th className="py-2.5 px-3 whitespace-nowrap">Import Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#172554]/8 text-xs">
                        {filteredAllocationRows.map((row) => {
                          const isUnmatched =
                            row.curriculumStatus === 'requires_curriculum_entry' ||
                            row.curriculumStatus === 'ambiguous_context';
                          const selectedMapSubjectId = pendingSubjectMappingByRow[row.rowKey] || '';
                          const candidateOptions =
                            row.curriculumStatus === 'ambiguous_context' &&
                            row.candidateSubjects.length > 0
                              ? row.candidateSubjects
                              : eligibleTheorySubjects;

                          return (
                            <tr
                              key={row.rowKey}
                              className={
                                isUnmatched
                                  ? 'bg-indigo-50/25 hover:bg-indigo-50/45'
                                  : 'hover:bg-white/75'
                              }
                            >
                              <td className="py-2.5 px-3 align-top font-mono-num font-semibold text-[#172554] whitespace-nowrap">
                                <span>{row.courseCode}</span>
                                {row.matchedSubject &&
                                  row.matchedSubject.code !== row.courseCode && (
                                    <p className="text-[10.5px] font-medium text-emerald-700 mt-0.5">
                                      Curriculum: {row.matchedSubject.code}
                                    </p>
                                  )}
                              </td>
                              <td className="py-2.5 px-3 align-top min-w-[260px]">
                                <p className="font-medium text-[#172554]">
                                  {row.matchedSubject?.name || row.courseName}
                                </p>
                                <p className="text-[11px] text-[#64748B]">
                                  {row.department || row.sourceSheet || '—'}
                                  {row.matchedSubject
                                    ? ` · ${row.matchedSubject.programme} · ${row.matchedSubject.regulation} · Sem ${row.matchedSubject.semester} · ${row.matchedSubject.credits} Cr`
                                    : row.sourceSheet &&
                                      row.department &&
                                      row.sourceSheet !== row.department
                                    ? ` · Sheet: ${row.sourceSheet}`
                                    : ''}
                                </p>
                                {row.curriculumMatchReason && !row.matchedSubject && (
                                  <p className="text-[11px] mt-1 text-indigo-800">
                                    {row.curriculumMatchReason}
                                  </p>
                                )}
                                {isUnmatched && candidateOptions.length > 0 && (
                                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                    <select
                                      value={selectedMapSubjectId}
                                      onChange={(e) =>
                                        setPendingSubjectMappingByRow((prev) => ({
                                          ...prev,
                                          [row.rowKey]: e.target.value,
                                        }))
                                      }
                                      className="glass-input flex-1 min-w-[200px] rounded-lg px-2 py-1 text-[11px] text-[#172554]"
                                      aria-label={`Map ${row.courseCode} to existing Theory curriculum subject`}
                                    >
                                      <option value="">
                                        — Map to Existing Theory Curriculum Subject —
                                      </option>
                                      {candidateOptions.map((sub) => (
                                        <option key={sub.id} value={sub.id}>
                                          {sub.code} — {sub.name} ({sub.programme} · {sub.regulation}{' '}
                                          · AY {sub.academicYear} · Sem {sub.semester})
                                        </option>
                                      ))}
                                    </select>
                                    <button
                                      type="button"
                                      onClick={() => void handleSaveRowCurriculumMapping(row)}
                                      disabled={
                                        !selectedMapSubjectId ||
                                        savingMappingRowKey === row.rowKey
                                      }
                                      className="glass-btn-primary rounded-lg px-2.5 py-1 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                    >
                                      <Save className="w-3 h-3" />
                                      <span>
                                        {savingMappingRowKey === row.rowKey
                                          ? 'Saving…'
                                          : 'Save Mapping'}
                                      </span>
                                    </button>
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 align-top">
                                {row.facultyNameSource || row.facultyEmailSource ? (
                                  <>
                                    <p className="text-[#172554]">
                                      {row.facultyNameSource || '—'}
                                    </p>
                                    <p className="text-[11px] text-[#64748B]">
                                      {row.facultyEmailSource || 'No email'}
                                    </p>
                                  </>
                                ) : (
                                  <span className="text-[#64748B]">Unassigned in workbook</span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 align-top">
                                {row.category === 'matched' ? (
                                  <div>
                                    <p className="font-medium text-[#172554]">
                                      {row.resolvedProfile
                                        ? formatFacultyOptionLabel(row.resolvedProfile)
                                        : `${row.matchedFacultyName || 'Faculty'} – ${
                                            row.matchedFacultyId
                                          }`}
                                    </p>
                                    <p className="text-[11px] text-[#64748B]">
                                      {row.resolvedProfile
                                        ? 'Linked to live Faculty Master'
                                        : 'Pending Faculty Master import'}
                                    </p>
                                  </div>
                                ) : row.category === 'not_allocated' ? (
                                  <span className="text-[#64748B] font-medium">Not Allocated</span>
                                ) : (
                                  <div className="space-y-1 min-w-[220px]">
                                    <select
                                      value={manualOverrides[row.rowKey] || ''}
                                      onChange={(e) =>
                                        setManualOverrides((prev) => ({
                                          ...prev,
                                          [row.rowKey]: e.target.value || null,
                                        }))
                                      }
                                      className="glass-input w-full rounded-xl px-2.5 py-1.5 text-xs text-[#172554]"
                                    >
                                      <option value="">Leave Not Allocated (Review Later)</option>
                                      {activeFacultyOptions.map((fac) => (
                                        <option key={fac.id} value={fac.id}>
                                          {formatFacultyOptionLabel(fac)}
                                        </option>
                                      ))}
                                    </select>
                                    <p className="text-[11px] text-amber-800">{row.reviewReason}</p>
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 align-top whitespace-nowrap space-y-1">
                                {row.curriculumStatus === 'automatically_matched' && (
                                  <p className="text-xs font-semibold text-emerald-700">
                                    Automatically Matched
                                  </p>
                                )}
                                {row.curriculumStatus === 'manually_mapped' && (
                                  <p className="text-xs font-semibold text-emerald-700">
                                    Automatically Matched (Saved Mapping)
                                  </p>
                                )}
                                {row.curriculumStatus === 'requires_curriculum_entry' && (
                                  <p className="text-xs font-semibold text-indigo-700">
                                    Requires Curriculum Entry
                                  </p>
                                )}
                                {row.curriculumStatus === 'ambiguous_context' && (
                                  <p className="text-xs font-semibold text-amber-700">
                                    Requires Admin Confirmation
                                  </p>
                                )}
                                {row.awaitingAdminConfirmation && (
                                  <p className="text-[11px] font-medium text-violet-700">
                                    Requires Admin Confirmation
                                  </p>
                                )}
                                {row.category === 'review_required' && (
                                  <p className="text-[11px] font-medium text-amber-700">
                                    {manualOverrides[row.rowKey]
                                      ? 'Faculty Resolved by Admin'
                                      : 'Faculty Identity Review'}
                                  </p>
                                )}
                                {row.category === 'not_allocated' && (
                                  <p className="text-[11px] text-[#64748B]">Not Allocated</p>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                        {filteredAllocationRows.length === 0 && (
                          <tr>
                            <td colSpan={5} className="py-8 text-center text-xs text-[#64748B]">
                              No allocation records match the current tab or search filter.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex justify-end pt-1">
                    <button
                      type="button"
                      onClick={() => setAllocationSubTab('context-draft')}
                      className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <span>Confirm Academic Context &amp; Save Draft</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* SUB-TAB D: ACADEMIC CONTEXT CONFIRMATION & UNPUBLISHED DRAFT SAVE */}
              {allocationSubTab === 'context-draft' && (
                <div className="space-y-5">
                  <div className="glass-subsurface rounded-2xl p-4 space-y-4">
                    <div className="flex items-start gap-2.5">
                      <Filter className="w-4 h-4 text-[#3975E8] shrink-0 mt-0.5" />
                      <div>
                        <h3 className="text-sm font-semibold text-[#172554]">
                          Confirm Target Academic Context
                        </h3>
                        <p className="text-xs text-[#64748B] mt-0.5">
                          Programme, Regulation, Academic Year, Batch, and Semester are never
                          inferred from the import files. Select an existing published curriculum
                          context below to stage an unpublished Allocation Draft.
                        </p>
                      </div>
                    </div>

                    {filterOptions.programmes.length === 0 ? (
                      <div className="rounded-2xl bg-white/75 border border-[#172554]/10 p-6 text-center space-y-3">
                        <BookOpen className="w-7 h-7 text-[#3975E8] mx-auto" />
                        <div className="space-y-1">
                          <p className="text-sm font-semibold text-[#172554]">
                            No Published Curriculum Subjects Found
                          </p>
                          <p className="text-xs text-[#64748B] max-w-md mx-auto">
                            Publish your programme curriculum and Theory subjects in Academic
                            Curriculum first so imported allocations can be mapped to real course
                            records without inventing academic metadata.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={onOpenCurriculum}
                          className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <span>Open Academic Curriculum</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                        {/* Programme */}
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-[#64748B]">
                            Programme
                          </label>
                          <select
                            value={contextSelection.programme}
                            onChange={(e) =>
                              setContextSelection({
                                programme: e.target.value,
                                regulation: '',
                                academicYear: '',
                                batch: '',
                                semester: '',
                              })
                            }
                            className="glass-input w-full rounded-xl px-3 py-2 text-xs text-[#172554]"
                          >
                            <option value="">Select programme…</option>
                            {filterOptions.programmes.map((p) => (
                              <option key={p} value={p}>
                                {p}
                              </option>
                            ))}
                          </select>
                        </div>

                        {/* Regulation */}
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-[#64748B]">
                            Regulation
                          </label>
                          <select
                            value={contextSelection.regulation}
                            disabled={!contextSelection.programme}
                            onChange={(e) =>
                              setContextSelection((prev) => ({
                                ...prev,
                                regulation: e.target.value,
                                academicYear: '',
                                batch: '',
                                semester: '',
                              }))
                            }
                            className="glass-input w-full rounded-xl px-3 py-2 text-xs text-[#172554] disabled:opacity-50"
                          >
                            <option value="">Select regulation…</option>
                            {filterOptions.regulations.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                        </div>

                        {/* Academic Year */}
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-[#64748B]">
                            Academic Year
                          </label>
                          <select
                            value={contextSelection.academicYear}
                            disabled={!contextSelection.regulation}
                            onChange={(e) =>
                              setContextSelection((prev) => ({
                                ...prev,
                                academicYear: e.target.value,
                                batch: '',
                                semester: '',
                              }))
                            }
                            className="glass-input w-full rounded-xl px-3 py-2 text-xs text-[#172554] disabled:opacity-50"
                          >
                            <option value="">Select academic year…</option>
                            {filterOptions.academicYears.map((ay) => (
                              <option key={ay} value={ay}>
                                {ay}
                              </option>
                            ))}
                          </select>
                        </div>

                        {/* Batch */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between">
                            <label className="text-[11px] font-semibold text-[#64748B]">
                              Batch
                            </label>
                            {contextSelection.academicYear && !addingNewBatch && (
                              <button
                                type="button"
                                onClick={() => setAddingNewBatch(true)}
                                className="text-[11px] font-medium text-[#3975E8] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                              >
                                <Plus className="w-3 h-3" />
                                <span>New</span>
                              </button>
                            )}
                          </div>
                          {addingNewBatch ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                value={newBatchInput}
                                onChange={(e) => setNewBatchInput(e.target.value)}
                                placeholder="e.g. 2026-2030"
                                className="glass-input w-full rounded-xl px-2.5 py-2 text-xs text-[#172554]"
                              />
                              <button
                                type="button"
                                onClick={handleAddBatchConfirm}
                                className="glass-btn-primary rounded-xl px-2.5 py-2 text-xs font-semibold shrink-0 cursor-pointer"
                              >
                                Add
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setAddingNewBatch(false);
                                  setNewBatchInput('');
                                }}
                                className="glass-btn rounded-xl p-2 text-[#64748B] shrink-0 cursor-pointer"
                                aria-label="Cancel new batch"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <select
                              value={contextSelection.batch}
                              disabled={!contextSelection.academicYear}
                              onChange={(e) =>
                                setContextSelection((prev) => ({
                                  ...prev,
                                  batch: e.target.value,
                                }))
                              }
                              className="glass-input w-full rounded-xl px-3 py-2 text-xs text-[#172554] disabled:opacity-50"
                            >
                              <option value="">
                                {filterOptions.batches.length === 0
                                  ? 'Click "+ New" to enter batch…'
                                  : 'Select batch…'}
                              </option>
                              {filterOptions.batches.map((b) => (
                                <option key={b} value={b}>
                                  {b}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>

                        {/* Semester */}
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-[#64748B]">
                            Semester
                          </label>
                          <select
                            value={contextSelection.semester}
                            disabled={!contextSelection.academicYear}
                            onChange={(e) =>
                              setContextSelection((prev) => ({
                                ...prev,
                                semester: e.target.value,
                              }))
                            }
                            className="glass-input w-full rounded-xl px-3 py-2 text-xs text-[#172554] disabled:opacity-50"
                          >
                            <option value="">Select semester…</option>
                            {filterOptions.semesters.map((sem) => (
                              <option key={sem} value={String(sem)}>
                                Semester {sem}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Context-Matched Draft Preview Table */}
                  {resolvedContext && contextDraftPreview && (
                    <div className="space-y-4">
                      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-[#172554]">
                            Unpublished Draft Preview — {formatContextLabel(resolvedContext)}
                          </p>
                          <p className="text-xs text-[#64748B] mt-0.5 font-mono-num">
                            {contextDraftPreview.subjectRows.length} published Theory subject(s) ·{' '}
                            {contextDraftPreview.matchedFromFileCount +
                              contextDraftPreview.manualResolvedCount}{' '}
                            assigned ·{' '}
                            {contextDraftPreview.preservedNotAllocatedCount +
                              contextDraftPreview.subjectsNotInFileCount}{' '}
                            not allocated ·{' '}
                            {contextDraftPreview.reviewPendingCount +
                              contextDraftPreview.facultyMissingOrInactiveCount}{' '}
                            requiring review · {contextDraftPreview.outOfContextFileRowsCount}{' '}
                            file row(s) outside this context
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            setDraftCommitError(null);
                            setConfirmDraftModalOpen(true);
                          }}
                          disabled={contextDraftPreview.subjectRows.length === 0}
                          className="glass-btn-primary rounded-xl px-4 py-2.5 text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                        >
                          <Save className="w-4 h-4" />
                          <span>Save Unpublished Allocation Draft</span>
                        </button>
                      </div>

                      {contextDraftPreview.subjectRows.length === 0 ? (
                        <div className="rounded-2xl bg-white/75 border border-[#172554]/10 p-6 text-center text-xs text-[#64748B]">
                          No published Theory subjects were found for{' '}
                          <strong className="text-[#172554]">
                            {formatContextLabel(resolvedContext)}
                          </strong>
                          .
                        </div>
                      ) : (
                        <div className="overflow-x-auto rounded-2xl border border-[#172554]/10 bg-white/70">
                          <table className="w-full text-left border-collapse">
                            <thead>
                              <tr className="border-b border-[#172554]/10 bg-white/80 text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
                                <th className="py-2.5 px-3 whitespace-nowrap">Course Code</th>
                                <th className="py-2.5 px-3">Published Theory Subject</th>
                                <th className="py-2.5 px-3">Draft Primary Faculty</th>
                                <th className="py-2.5 px-3">Mapping Basis</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#172554]/8 text-xs">
                              {contextDraftPreview.subjectRows.map((item) => (
                                <tr key={item.subject.id} className="hover:bg-white/75">
                                  <td className="py-2.5 px-3 font-mono-num font-semibold text-[#172554] whitespace-nowrap">
                                    {item.subject.code}
                                  </td>
                                  <td className="py-2.5 px-3">
                                    <p className="font-medium text-[#172554]">
                                      {item.subject.name}
                                    </p>
                                    <p className="text-[11px] text-[#64748B]">
                                      Sem {item.subject.semester} · {item.subject.credits} Credits
                                    </p>
                                  </td>
                                  <td className="py-2.5 px-3">
                                    {item.assignedProfile ? (
                                      <span className="font-semibold text-[#172554]">
                                        {formatFacultyOptionLabel(item.assignedProfile)}
                                      </span>
                                    ) : (
                                      <span className="text-[#64748B] font-medium">
                                        Not Allocated
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3">
                                    <span
                                      className={`text-xs font-medium ${
                                        item.status === 'matched_faculty_id' ||
                                        item.status === 'manual_review_resolved'
                                          ? 'text-emerald-700'
                                          : item.status === 'review_left_unallocated' ||
                                            item.status === 'faculty_missing_or_inactive'
                                          ? 'text-amber-700'
                                          : 'text-[#64748B]'
                                      }`}
                                    >
                                      {item.note}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </>
      )}

      {/* ================================================================= */}
      {/* ADMIN CONFIRMATION MODAL: FACULTY MASTER IMPORT                   */}
      {/* ================================================================= */}
      {confirmFacultyModalOpen && facultyPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#172554]/30 backdrop-blur-sm">
          <div className="glass-panel-strong rounded-3xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="icon-glass-blue w-9 h-9 rounded-xl flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-4 h-4 text-[#3975E8]" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-[#172554]">
                    Confirm Faculty Master Import
                  </h3>
                  <p className="text-xs text-[#64748B]">
                    Review exact record counts before writing to Firestore.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmFacultyModalOpen(false)}
                className="p-1.5 rounded-xl text-[#64748B] hover:text-[#172554] cursor-pointer"
                aria-label="Close confirmation dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="glass-subsurface rounded-2xl p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-[#64748B]">New faculty profiles to create</span>
                <span className="font-mono-num font-semibold text-[#3975E8]">
                  {facultyPreview.newCount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Existing faculty profiles to update</span>
                <span className="font-mono-num font-semibold text-amber-700">
                  {facultyPreview.updateCount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Existing unchanged records skipped</span>
                <span className="font-mono-num font-semibold text-emerald-700">
                  {facultyPreview.skippedCount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Blocked / conflicting rows</span>
                <span className="font-mono-num font-semibold text-[#172554]">
                  {facultyPreview.errorCount}
                </span>
              </div>
            </div>

            <p className="text-xs text-[#64748B] leading-relaxed">
              Employee ID will be stored as both <strong>Faculty ID</strong> and{' '}
              <strong>Username</strong>. Existing faculty profiles are updated in place without
              creating duplicates or altering active status or linked Firebase Auth UIDs.
            </p>

            {facultyCommitError && (
              <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
                {facultyCommitError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmFacultyModalOpen(false)}
                disabled={committingFaculty}
                className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold text-[#172554] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmFacultyImport()}
                disabled={committingFaculty || totalActionableFaculty === 0}
                className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <FileJson className="w-3.5 h-3.5" />
                <span>
                  {committingFaculty ? 'Importing to Firestore…' : 'Confirm & Write to Firestore'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* ADMIN CONFIRMATION MODAL: UNPUBLISHED ALLOCATION DRAFT            */}
      {/* ================================================================= */}
      {confirmDraftModalOpen && resolvedContext && contextDraftPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#172554]/30 backdrop-blur-sm">
          <div className="glass-panel-strong rounded-3xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="icon-glass-blue w-9 h-9 rounded-xl flex items-center justify-center shrink-0">
                  <FileSpreadsheet className="w-4 h-4 text-[#3975E8]" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-[#172554]">
                    Confirm Unpublished Allocation Draft
                  </h3>
                  <p className="text-xs text-[#64748B]">
                    {formatContextLabel(resolvedContext)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmDraftModalOpen(false)}
                className="p-1.5 rounded-xl text-[#64748B] hover:text-[#172554] cursor-pointer"
                aria-label="Close draft confirmation dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="glass-subsurface rounded-2xl p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-[#64748B]">Assigned via matched Faculty ID / Review</span>
                <span className="font-mono-num font-semibold text-emerald-700">
                  {contextDraftPreview.matchedFromFileCount +
                    contextDraftPreview.manualResolvedCount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Entries changed vs. current draft/published</span>
                <span className="font-mono-num font-semibold text-[#3975E8]">
                  {contextDraftPreview.updatedEntriesCount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Unchanged entries skipped</span>
                <span className="font-mono-num font-semibold text-[#172554]">
                  {contextDraftPreview.unchangedEntriesCount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Preserved as Not Allocated</span>
                <span className="font-mono-num font-semibold text-[#64748B]">
                  {contextDraftPreview.preservedNotAllocatedCount +
                    contextDraftPreview.subjectsNotInFileCount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Requiring review (unresolved / missing ID)</span>
                <span className="font-mono-num font-semibold text-amber-700">
                  {contextDraftPreview.reviewPendingCount +
                    contextDraftPreview.facultyMissingOrInactiveCount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Import file rows outside this context</span>
                <span className="font-mono-num font-semibold text-[#64748B]">
                  {contextDraftPreview.outOfContextFileRowsCount}
                </span>
              </div>
            </div>

            <p className="text-xs text-[#64748B] leading-relaxed">
              This saves strictly to <strong>allocationDrafts</strong> with status{' '}
              <strong>draft</strong>. Published allocations and Faculty Portal subject visibility
              remain completely unchanged until you explicitly publish this context in{' '}
              <strong>Faculty Allocation</strong>.
            </p>

            {draftCommitError && (
              <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
                {draftCommitError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDraftModalOpen(false)}
                disabled={committingDraft}
                className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold text-[#172554] cursor-pointer"
              >
                Cancel
              </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmSaveAllocationDraft()}
                  disabled={committingDraft}
                  className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>
                    {committingDraft ? 'Saving Draft…' : 'Confirm & Save Unpublished Draft'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

      {/* ================================================================= */}
      {/* ADMIN CONFIRMATION MODAL: PERSIST ELIGIBLE THEORY ALLOTMENTS      */}
      {/* ================================================================= */}
      {confirmPersistAllotmentsOpen && allotmentsBatchPlan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#172554]/30 backdrop-blur-sm">
          <div className="glass-panel-strong rounded-3xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="icon-glass-blue w-9 h-9 rounded-xl flex items-center justify-center shrink-0">
                  <Database className="w-4 h-4 text-[#3975E8]" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-[#172554]">
                    Confirm Theory Subject Allotment Import
                  </h3>
                  <p className="text-xs text-[#64748B]">
                    Persists {allotmentsBatchPlan.eligibleTheoryRowsCount} eligible Theory
                    allotment(s) into Faculty Allocation.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmPersistAllotmentsOpen(false)}
                disabled={persistingAllotments}
                className="p-1.5 rounded-xl text-[#64748B] hover:text-[#172554] cursor-pointer"
                aria-label="Close allotment import confirmation"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="glass-subsurface rounded-2xl p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-[#64748B]">Total rows processed</span>
                <span className="font-mono-num font-bold text-[#172554]">
                  {allotmentsBatchPlan.totalSourceRows}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Automatically matched theory subjects</span>
                <span className="font-mono-num font-semibold text-emerald-700">
                  {allotmentsBatchPlan.automaticallyMatchedCount} /{' '}
                  {allotmentsBatchPlan.eligibleTheoryRowsCount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Unmatched theory subjects</span>
                <span className="font-mono-num font-semibold text-indigo-700">
                  {allotmentsBatchPlan.curriculumMappingRequiredCount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Allocations awaiting confirmation</span>
                <span className="font-mono-num font-semibold text-violet-700">
                  {allotmentsBatchPlan.academicContextConfirmationRequiredCount}
                </span>
              </div>
              <div className="border-t border-slate-200/70 pt-2 space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-[#64748B]">New Theory records to create</span>
                  <span className="font-mono-num font-semibold text-[#3975E8]">
                    {allotmentsBatchPlan.newToCreateCount}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Existing records to update / already matched</span>
                  <span className="font-mono-num font-semibold text-[#172554]">
                    {allotmentsBatchPlan.existingToUpdateCount} /{' '}
                    {allotmentsBatchPlan.existingUnchangedCount +
                      allotmentsBatchPlan.alreadyPublishedMatchedCount}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">
                    Linked via Faculty ID / Identity Review / Not Allocated
                  </span>
                  <span className="font-mono-num font-semibold text-[#172554]">
                    {allotmentsBatchPlan.successfullyLinkedCount} /{' '}
                    {allotmentsBatchPlan.facultyIdentityReviewRequiredCount} /{' '}
                    {allotmentsBatchPlan.notAllocatedCount}
                  </span>
                </div>
                {allotmentsBatchPlan.invalidExistingAllocationIdsToDelete.length > 0 && (
                  <div className="flex justify-between">
                    <span className="text-amber-800 font-medium">
                      Stale non-eligible records to remove
                    </span>
                    <span className="font-mono-num font-semibold text-amber-800">
                      {allotmentsBatchPlan.invalidExistingAllocationIdsToDelete.length}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {persistAllotmentsError && (
              <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
                {persistAllotmentsError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmPersistAllotmentsOpen(false)}
                disabled={persistingAllotments}
                className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold text-[#172554] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmPersistAllAllotments()}
                disabled={persistingAllotments}
                className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>
                  {persistingAllotments
                    ? 'Writing & Reconciling in Firestore…'
                    : allotmentsBatchPlan.recordsToWrite.length > 0 ||
                      allotmentsBatchPlan.invalidExistingAllocationIdsToDelete.length > 0
                    ? `Persist ${allotmentsBatchPlan.recordsToWrite.length} Theory Allotment(s)`
                    : 'Reconcile Against Firestore'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
