import React, { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Info,
  Loader2,
  Lock,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import {
  ASSESSMENT_LEVELS,
  formatSessionDisplay,
  resolveQuestionSection,
  toRomanNumeral,
  unitLabel,
} from '../rules/pci2026';
import { computeImportJobProgressFromQuestions } from '../services/alignmentService';
import { generateId } from '../services/db';
import {
  buildQuestionRecordsFromExcelRows,
  computeWorkbookFingerprint,
  generateInstructionsPlainText,
  generateQuestionBankExcelTemplate,
  generateValidationErrorReportWorkbook,
  getSectionWorksheetConfig,
  parseAndValidateQuestionExcelWorkbook,
  type ExcelRowValidationStatus,
  type ExcelWorkbookParseResult,
  type ParsedExcelQuestionRow,
} from '../services/excelQuestionImport';
import { IMPORT_CONFIRMATION_MESSAGE } from '../services/importJobService';
import type {
  AuthUser,
  ExamSection,
  ImportJobIssueItem,
  ImportJobRecord,
  QuestionRecord,
  Subject,
} from '../types/exam';
import { FormattedQuestionContent } from '../utils/richText';
import { AlignmentStatusBadge } from './AlignmentStatusBadge';
import { McqOptionsDisplay } from './McqOptionsEditor';
import { AcademicOutcomeContributionPanel } from './QuestionAcademicMappingSection';

interface ExcelQuestionImportPageProps {
  subject: Subject;
  section: ExamSection;
  user: AuthUser;
  existingQuestions: QuestionRecord[];
  importJobs?: ImportJobRecord[];
  onSaveQuestionsBulk: (
    qs: QuestionRecord[],
    subjectId: string
  ) => Promise<{
    savedQuestions: QuestionRecord[];
    failed: { question: QuestionRecord; error: string }[];
  }>;
  onStartImportJob?: (job: ImportJobRecord, subject: Subject) => Promise<void>;
  onOpenImportJobDetail?: (jobId: string) => void;
  onEditImportedQuestion: (q: QuestionRecord) => void;
  onBackToOverview: () => void;
  onOpenSectionList: (toastMessage?: string) => void;
  onNavigateToSubjects: () => void;
}

type PreviewFilter = 'ALL' | ExcelRowValidationStatus;

interface ImportExecutionResult {
  jobId: string;
  savedQuestionIds: string[];
  initialSavedQuestions: QuestionRecord[];
  failed: { question: QuestionRecord; error: string }[];
  flaggedRowNumbers: Set<number>;
}

function triggerBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const ExcelQuestionImportPage: React.FC<ExcelQuestionImportPageProps> = ({
  subject,
  section,
  user,
  existingQuestions,
  importJobs = [],
  onSaveQuestionsBulk,
  onStartImportJob,
  onOpenImportJobDetail,
  onEditImportedQuestion,
  onBackToOverview,
  onOpenSectionList,
  onNavigateToSubjects,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const sectionConfig = useMemo(
    () => getSectionWorksheetConfig(subject, section),
    [subject, section]
  );

  const activeSubjectQuestions = useMemo(
    () => existingQuestions.filter((q) => q.subjectId === subject.id && !q.archived),
    [existingQuestions, subject.id]
  );

  const currentSectionCount = useMemo(
    () =>
      activeSubjectQuestions.filter(
        (q) => resolveQuestionSection(q, subject.credits) === section
      ).length,
    [activeSubjectQuestions, subject.credits, section]
  );

  const totalLocfTopics = useMemo(
    () => subject.units.reduce((acc, u) => acc + u.topics.length, 0),
    [subject.units]
  );

  // Template / instructions download state
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [downloadingErrorReport, setDownloadingErrorReport] = useState(false);

  // Upload & parsing state (never retains raw file or ArrayBuffer in memory after parse)
  const [isDragging, setIsDragging] = useState(false);
  const [parsingFile, setParsingFile] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [parseResult, setParseResult] = useState<ExcelWorkbookParseResult | null>(null);

  // Preview table UI state
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>('ALL');
  const [previewSearch, setPreviewSearch] = useState('');
  const [expandedRowNumber, setExpandedRowNumber] = useState<number | null>(null);

  // Confirmation & commit state
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [committingImport, setCommittingImport] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [importOutcome, setImportOutcome] = useState<ImportExecutionResult | null>(null);

  const importableRows = useMemo(
    () =>
      parseResult
        ? parseResult.rows.filter((r) => r.status === 'valid' || r.status === 'warning')
        : [],
    [parseResult]
  );

  const canImport =
    Boolean(parseResult) &&
    parseResult!.structuralErrors.length === 0 &&
    importableRows.length > 0 &&
    !committingImport;

  const filteredPreviewRows = useMemo(() => {
    if (!parseResult) return [];
    const term = previewSearch.trim().toLowerCase();
    return parseResult.rows.filter((row) => {
      if (previewFilter !== 'ALL' && row.status !== previewFilter) return false;
      if (!term) return true;
      const haystack = [
        String(row.excelRowNumber),
        row.text,
        row.rawQuestionText,
        row.rawUnit,
        row.rawTopic,
        row.resolvedTopic ? formatSessionDisplay(row.resolvedTopic).fullLabel : '',
        row.rawClo,
        row.resolvedClo?.code || '',
        row.errors.join(' '),
        row.warnings.join(' '),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [parseResult, previewFilter, previewSearch]);

  const handleDownloadTemplate = async () => {
    setDownloadingTemplate(true);
    setUploadError(null);
    try {
      const { buffer, fileName } = await generateQuestionBankExcelTemplate(subject, section);
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      triggerBlobDownload(blob, fileName);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Unable to generate Excel template for this subject.'
      );
    } finally {
      setDownloadingTemplate(false);
    }
  };

  const handleDownloadInstructions = () => {
    const content = generateInstructionsPlainText(subject, section);
    const safeCode = subject.code.replace(/[^A-Za-z0-9_-]+/g, '_');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    triggerBlobDownload(blob, `SRMCOP_QB_${safeCode}_Section_${section}_Import_Instructions.txt`);
  };

  const handleDownloadErrorReport = async () => {
    if (!parseResult) return;
    setDownloadingErrorReport(true);
    try {
      const { buffer, fileName } = await generateValidationErrorReportWorkbook(
        parseResult,
        subject,
        section
      );
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      triggerBlobDownload(blob, fileName);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Unable to generate validation error report.'
      );
    } finally {
      setDownloadingErrorReport(false);
    }
  };

  const processSelectedFile = async (file: File) => {
    setUploadError(null);
    setCommitError(null);
    setImportOutcome(null);
    setShowConfirmModal(false);

    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      setUploadError(
        'Invalid file format. Please upload an official SRMCOP ExamSuite Excel workbook (.xlsx only).'
      );
      return;
    }

    if (file.size > 12 * 1024 * 1024) {
      setUploadError(
        'Workbook exceeds the 12 MB safety limit. Please remove embedded high-resolution media and upload questions in smaller batches.'
      );
      return;
    }

    setParsingFile(true);
    try {
      // Read buffer locally for parsing only; discarded immediately after function returns
      const arrayBuffer = await file.arrayBuffer();
      const result = await parseAndValidateQuestionExcelWorkbook({
        buffer: arrayBuffer,
        fileName: file.name,
        subject,
        targetSection: section,
        existingQuestions: activeSubjectQuestions,
      });
      setParseResult(result);
      setPreviewFilter('ALL');
      setPreviewSearch('');
      setExpandedRowNumber(null);
    } catch (err) {
      setParseResult(null);
      setUploadError(
        err instanceof Error
          ? err.message
          : 'Unable to read the uploaded .xlsx workbook. Ensure the file is a valid Excel workbook.'
      );
    } finally {
      setParsingFile(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void processSelectedFile(file);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void processSelectedFile(file);
    }
  };

  const handleCancelImport = () => {
    setParseResult(null);
    setUploadError(null);
    setCommitError(null);
    setShowConfirmModal(false);
    setPreviewFilter('ALL');
    setPreviewSearch('');
    setExpandedRowNumber(null);
  };

  const executeConfirmedImport = async () => {
    if (!parseResult || !canImport) return;
    setShowConfirmModal(false);
    setCommittingImport(true);
    setCommitError(null);

    try {
      const fingerprint = computeWorkbookFingerprint({
        rows: parseResult.rows,
        subjectId: subject.id,
        section,
        fileName: parseResult.fileName,
      });

      // Duplicate submission protection: detect if this exact workbook was already imported recently
      const duplicateJob = importJobs.find(
        (j) =>
          j.workbookFingerprint === fingerprint &&
          j.subjectId === subject.id &&
          j.section === section &&
          j.importedCount > 0 &&
          Date.now() - Date.parse(j.createdAt) < 10 * 60 * 1000
      );
      if (duplicateJob) {
        setCommittingImport(false);
        setCommitError(
          `This exact workbook (${parseResult.fileName}) was already imported as job ${duplicateJob.id}. Open Import Activity to view its verification progress without duplicating questions.`
        );
        return;
      }

      const jobId = generateId('imp');
      const nowIso = new Date().toISOString();
      const flaggedRows = new Set(
        importableRows
          .filter((r) => r.hasUnsupportedContentFlag || r.warnings.length > 0)
          .map((r) => r.excelRowNumber)
      );

      // 1. Build QuestionRecords with `importJobId` and initial `Verification Pending` status
      const recordsToSave = buildQuestionRecordsFromExcelRows({
        rows: parseResult.rows,
        subject,
        user,
        importJobId: jobId,
        nowIso,
      });

      // 2. Save ALL valid questions immediately to Firestore / Question Bank BEFORE verification starts
      const { savedQuestions, failed } = await onSaveQuestionsBulk(recordsToSave, subject.id);
      const importCompletedAt = new Date().toISOString();

      // Collect concise structured warnings & errors for the persistent ImportJob record
      const jobWarnings: ImportJobIssueItem[] = [
        ...parseResult.structuralWarnings.map((message) => ({ message })),
        ...parseResult.rows.flatMap((r) =>
          r.warnings.map((message) => ({ rowNumber: r.excelRowNumber, message }))
        ),
      ].slice(0, 60);

      const jobErrors: ImportJobIssueItem[] = [
        ...parseResult.rows.flatMap((r) =>
          r.errors.map((message) => ({ rowNumber: r.excelRowNumber, message }))
        ),
        ...failed.map((f) => ({
          rowNumber: f.question.importRowNumber,
          message: f.error,
        })),
      ].slice(0, 60);

      const importStatus =
        savedQuestions.length === 0
          ? 'failed'
          : failed.length > 0 || parseResult.errorCount > 0
          ? 'completed_with_errors'
          : 'completed';

      const facultyId = user.facultyCode || user.username;
      const persistedJob: ImportJobRecord = {
        id: jobId,
        ownerUid: user.id,
        facultyId,
        facultyName: user.displayName || facultyId,
        facultyUsername: user.username,
        subjectId: subject.id,
        subjectCode: subject.code,
        subjectName: subject.name,
        section,
        fileName: parseResult.fileName,
        createdAt: nowIso,
        importCompletedAt,
        verificationCompletedAt: savedQuestions.length === 0 ? importCompletedAt : null,
        updatedAt: importCompletedAt,
        lastHeartbeatAt: importCompletedAt,
        totalRows: parseResult.totalDetectedRows,
        validRows: importableRows.length,
        invalidRows: parseResult.errorCount,
        importedCount: savedQuestions.length,
        failedWriteCount: failed.length,
        verificationTotal: savedQuestions.length,
        verificationCompletedCount: 0,
        verificationInProgressCount: 0,
        verificationPendingCount: savedQuestions.length,
        verificationFailedCount: 0,
        importStatus,
        verificationStatus: savedQuestions.length > 0 ? 'pending' : 'completed',
        questionIds: savedQuestions.map((q) => q.id),
        warnings: jobWarnings,
        errors: jobErrors,
        workbookFingerprint: fingerprint,
        summaryCounts: {
          aligned: 0,
          reviewRecommended: 0,
          retainedByFaculty: 0,
          mismatchDetected: 0,
          notFullyVerified: 0,
          verificationFailed: 0,
          notConfigured: 0,
        },
      };

      // 3. Persist ImportJob & immediately dispatch independent background verification
      if (onStartImportJob) {
        await onStartImportJob(persistedJob, subject);
      }

      setImportOutcome({
        jobId,
        savedQuestionIds: savedQuestions.map((q) => q.id),
        initialSavedQuestions: savedQuestions,
        failed,
        flaggedRowNumbers: flaggedRows,
      });

      // Clear parsed workbook state now that valid records have been committed
      setParseResult(null);
      setCommittingImport(false);
    } catch (err) {
      setCommittingImport(false);
      setCommitError(
        err instanceof Error
          ? err.message
          : 'Unable to save imported questions to the Question Bank.'
      );
    }
  };

  // Resolve live persisted job & live question records so progress updates smoothly in real time
  // without coupling background verification to this component's lifecycle.
  const liveOutcomeJob = useMemo(
    () => (importOutcome ? importJobs.find((j) => j.id === importOutcome.jobId) ?? null : null),
    [importOutcome, importJobs]
  );

  const liveOutcomeQuestions = useMemo(() => {
    if (!importOutcome) return [];
    const byId = new Map(existingQuestions.map((q) => [q.id, q]));
    return importOutcome.savedQuestionIds
      .map((id) => byId.get(id) ?? importOutcome.initialSavedQuestions.find((q) => q.id === id))
      .filter((q): q is QuestionRecord => Boolean(q));
  }, [importOutcome, existingQuestions]);

  const liveOutcomeProgress = useMemo(() => {
    if (!importOutcome) return null;
    const baseJob =
      liveOutcomeJob ??
      ({
        questionIds: importOutcome.savedQuestionIds,
        verificationTotal: importOutcome.savedQuestionIds.length,
        verificationStatus: 'pending',
      } as const);
    return computeImportJobProgressFromQuestions(baseJob, liveOutcomeQuestions);
  }, [importOutcome, liveOutcomeJob, liveOutcomeQuestions]);

  const renderStatusBadge = (status: ExcelRowValidationStatus) => {
    if (status === 'valid') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3 h-3" />
          Valid
        </span>
      );
    }
    if (status === 'warning') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 whitespace-nowrap">
          <AlertTriangle className="w-3 h-3" />
          Warning
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-200 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700 whitespace-nowrap">
        <AlertCircle className="w-3 h-3" />
        Error
      </span>
    );
  };

  const renderPoPsoBadges = (row: ParsedExcelQuestionRow) => {
    if (!row.resolvedClo) {
      return <span className="text-[11px] text-[#94A3B8]">Not Available</span>;
    }
    const pos = row.resolvedClo.poMappings.filter((m) => m.value > 0);
    const psos = row.resolvedClo.psoMappings.filter((m) => m.value > 0);
    if (pos.length === 0 && psos.length === 0) {
      return <span className="text-[11px] text-[#94A3B8]">Not Available</span>;
    }
    return (
      <div className="flex flex-wrap gap-1 mt-1">
        {pos.slice(0, 4).map((m) => (
          <span
            key={m.code}
            className="rounded-md bg-[#E9F2FF] border border-[#C5DCFF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1E40AF] font-mono-num"
          >
            {m.code}:{m.value}
          </span>
        ))}
        {psos.slice(0, 2).map((m) => (
          <span
            key={m.code}
            className="rounded-md bg-[#EFEBFF] border border-[#DDD6FE] px-1.5 py-0.5 text-[10px] font-semibold text-[#5B46E8] font-mono-num"
          >
            {m.code}:{m.value}
          </span>
        ))}
        {pos.length + psos.length > 6 && (
          <span className="text-[10px] font-medium text-[#64748B]">
            +{pos.length + psos.length - 6}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4 pb-8">
      {/* Hidden strict .xlsx file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={handleFileInputChange}
        className="hidden"
      />

      {/* 1. Subject & Section Header Card */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <nav
            aria-label="Breadcrumb"
            className="flex flex-wrap items-center gap-1.5 text-xs text-[#64748B]"
          >
            <button
              type="button"
              onClick={onBackToOverview}
              aria-label="Back to Subject Question Bank"
              className="w-7 h-7 rounded-xl glass-btn flex items-center justify-center text-[#3975E8] mr-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onNavigateToSubjects}
              className="hover:text-[#3975E8] font-medium transition-colors cursor-pointer"
            >
              Question Bank
            </button>
            <ChevronRight className="w-3.5 h-3.5 opacity-60" />
            <button
              type="button"
              onClick={onBackToOverview}
              className="hover:text-[#3975E8] font-mono-num font-semibold text-[#172554] transition-colors cursor-pointer"
            >
              {subject.code}
            </button>
            <ChevronRight className="w-3.5 h-3.5 opacity-60" />
            <button
              type="button"
              onClick={() => onOpenSectionList()}
              className="hover:text-[#3975E8] font-medium text-[#172554] transition-colors cursor-pointer"
            >
              Section {section}
            </button>
            <ChevronRight className="w-3.5 h-3.5 opacity-60" />
            <span className="font-semibold text-[#3975E8]">Import via Excel</span>
          </nav>

          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E9F2FF]/90 border border-[#7657E8]/25 px-3.5 py-1.5 text-xs font-semibold text-[#4B3CC4] shadow-2xs">
            <Lock className="w-3.5 h-3.5 text-[#5A67E8]" />
            <span>
              Section {section} – {sectionConfig.shortLabel} ({sectionConfig.marks}{' '}
              {sectionConfig.marks === 1 ? 'Mark' : 'Marks'} / Question)
            </span>
          </span>
        </div>

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-2xl icon-glass-blue flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div className="min-w-0 space-y-1">
              <h2 className="font-display text-xl sm:text-2xl font-bold text-[#172554]">
                Section {section} – {sectionConfig.actionLabel} via Excel
              </h2>
              <p className="text-xs sm:text-sm text-[#64748B] flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span className="font-semibold text-[#172554]">
                  {subject.code} – {subject.name}
                </span>
                <span aria-hidden="true">|</span>
                <span>Year: {toRomanNumeral(subject.year)}</span>
                <span aria-hidden="true">|</span>
                <span>Semester: {toRomanNumeral(subject.semester)}</span>
                <span aria-hidden="true">|</span>
                <span className="font-mono-num">Credits: {subject.credits}</span>
                <span aria-hidden="true">|</span>
                <span className="font-mono-num font-semibold text-[#3975E8]">
                  Existing in Section {section}: {currentSectionCount}
                </span>
              </p>
              {(subject.programme || subject.regulation || subject.academicYear) && (
                <p className="text-[11px] text-[#64748B]">
                  {[subject.programme, subject.regulation, subject.academicYear]
                    .filter(Boolean)
                    .join(' · ')}{' '}
                  · Curriculum: {subject.units.length} Units · {totalLocfTopics} LOCF Sessions ·{' '}
                  {subject.clos.length} CLOs
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onBackToOverview}
            className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 self-start lg:self-center cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Question Bank</span>
          </button>
        </div>
      </section>

      {/* 2. Download Template Card & Upload Workbook Card */}
      {!importOutcome && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Step 1: Download Empty Excel Template */}
          <section className="glass-panel rounded-3xl p-5 sm:p-6 flex flex-col justify-between gap-5">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#3975E8]">
                  <span className="w-5 h-5 rounded-lg bg-[#E9F2FF] border border-[#BFDBFE] text-[#2563EB] inline-flex items-center justify-center font-mono-num">
                    1
                  </span>
                  Download Section Template
                </span>
                <span className="text-[11px] font-medium text-[#64748B]">
                  Worksheet: {sectionConfig.sheetName}
                </span>
              </div>

              <h3 className="font-display text-base sm:text-lg font-bold text-[#172554]">
                Download Empty Excel Template
              </h3>

              <p className="text-xs text-[#475569] leading-relaxed">
                Generates a blank, subject-locked <span className="font-semibold">.xlsx</span>{' '}
                workbook pre-populated with official curriculum dropdowns for{' '}
                <span className="font-semibold text-[#172554]">{subject.code}</span>. Marks (
                {sectionConfig.marks} {sectionConfig.marks === 1 ? 'Mark' : 'Marks'}) and PO/PSO
                outcome mappings are automatically inherited from curriculum records.
              </p>

              <div className="glass-subsurface rounded-2xl p-3.5 space-y-1.5 text-[11px] text-[#475569]">
                <p className="font-semibold text-[#172554]">Included in this workbook:</p>
                <ul className="space-y-1 list-disc list-inside">
                  <li>
                    <span className="font-semibold text-[#172554]">{sectionConfig.sheetName}</span>{' '}
                    (placed first) plus the other two section sheets for {subject.code}
                  </li>
                  <li>
                    Validated Excel dropdowns for Unit ({subject.units.length}), unit-filtered LOCF
                    Syllabus Content ({totalLocfTopics}), Assessment Level (L1/L2/L3), and CLO (
                    {subject.clos.length})
                    {sectionConfig.isMcq ? ', plus Correct Answer (A/B/C/D)' : ''}
                  </li>
                  <li>
                    Protected subject metadata headers and built-in{' '}
                    <span className="font-semibold">Instructions</span> worksheet
                  </li>
                </ul>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={downloadingTemplate}
                onClick={handleDownloadTemplate}
                className="glass-btn-primary rounded-2xl px-4 py-2.5 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {downloadingTemplate ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                <span>
                  {downloadingTemplate ? 'Generating Template...' : 'Download Empty Excel Template'}
                </span>
              </button>

              <button
                type="button"
                onClick={handleDownloadInstructions}
                className="glass-btn rounded-2xl px-3.5 py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-[#3975E8]" />
                <span>Download Instructions</span>
              </button>
            </div>
          </section>

          {/* Step 2: Upload Completed Excel Workbook */}
          <section className="glass-panel rounded-3xl p-5 sm:p-6 flex flex-col justify-between gap-4">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#5B46E8]">
                  <span className="w-5 h-5 rounded-lg bg-[#EFEBFF] border border-[#DDD6FE] text-[#5B46E8] inline-flex items-center justify-center font-mono-num">
                    2
                  </span>
                  Validate &amp; Preview
                </span>
                <span className="text-[11px] font-medium text-[#64748B]">.xlsx files only</span>
              </div>

              <h3 className="font-display text-base sm:text-lg font-bold text-[#172554]">
                Upload Completed Excel Workbook
              </h3>

              <p className="text-xs text-[#475569] leading-relaxed">
                Upload the completed template for{' '}
                <span className="font-semibold text-[#172554]">
                  {subject.code} · Section {section}
                </span>
                . Every row is validated against official units, LOCF syllabus sessions, CLOs,
                scientific formatting, and duplicate rules before anything is saved.
              </p>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              onClick={() => !parsingFile && fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (!parsingFile) fileInputRef.current?.click();
                }
              }}
              className={`rounded-2xl border-2 border-dashed p-6 text-center transition-all cursor-pointer ${
                isDragging
                  ? 'border-[#3975E8] bg-[#E9F2FF]/70'
                  : 'border-[#CBD5E1] bg-white/55 hover:border-[#3975E8]/60 hover:bg-white/75'
              }`}
            >
              {parsingFile ? (
                <div className="py-3 space-y-2">
                  <Loader2 className="w-7 h-7 text-[#3975E8] animate-spin mx-auto" />
                  <p className="text-xs font-semibold text-[#172554]">
                    Reading &amp; validating workbook rows...
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="w-11 h-11 rounded-2xl icon-glass-violet mx-auto flex items-center justify-center">
                    <Upload className="w-5 h-5" />
                  </div>
                  <p className="text-xs font-semibold text-[#172554]">
                    Drag &amp; drop your completed <span className="font-mono-num">.xlsx</span>{' '}
                    workbook here, or click to browse
                  </p>
                  <p className="text-[11px] text-[#64748B]">
                    {parseResult
                      ? `Loaded: ${parseResult.fileName} · Click to upload a corrected workbook`
                      : 'Supports bold, italic, underline, superscript/subscript, Greek & scientific Unicode symbols'}
                  </p>
                </div>
              )}
            </div>

            {uploadError && (
              <div className="rounded-2xl bg-rose-50/95 border border-rose-200 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-800">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{uploadError}</span>
              </div>
            )}
          </section>
        </div>
      )}

      {/* 3. Structural Errors / Warnings Banner */}
      {parseResult && parseResult.structuralErrors.length > 0 && (
        <section className="rounded-3xl bg-rose-50/95 border border-rose-200 p-5 space-y-2.5 shadow-xs">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2 text-rose-800">
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
              <h3 className="font-display text-sm sm:text-base font-bold">
                Workbook Structure Validation Failed
              </h3>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Upload Corrected Workbook</span>
            </button>
          </div>
          <ul className="space-y-1 text-xs text-rose-800 list-disc list-inside">
            {parseResult.structuralErrors.map((err, idx) => (
              <li key={idx} className="leading-relaxed">
                {err}
              </li>
            ))}
          </ul>
        </section>
      )}

      {parseResult &&
        parseResult.structuralErrors.length === 0 &&
        parseResult.structuralWarnings.length > 0 && (
          <section className="rounded-2xl bg-amber-50/90 border border-amber-200 px-4 py-3 space-y-1 text-xs text-amber-900">
            <div className="flex items-center gap-2 font-semibold">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>Workbook Notices</span>
            </div>
            <ul className="space-y-0.5 list-disc list-inside text-[11px] text-amber-800">
              {parseResult.structuralWarnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          </section>
        )}

      {/* 4. Validation Summary & Preview Table */}
      {parseResult && parseResult.structuralErrors.length === 0 && (
        <>
          <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-base sm:text-lg font-bold text-[#172554]">
                  Validation Summary – {parseResult.fileName}
                </h3>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Worksheet:{' '}
                  <span className="font-semibold text-[#172554]">
                    {parseResult.sheetNameUsed || sectionConfig.sheetName}
                  </span>
                  {parseResult.emptyRowsSkipped > 0 && (
                    <span> · {parseResult.emptyRowsSkipped} blank row(s) skipped</span>
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(parseResult.errorCount > 0 || parseResult.warningCount > 0) && (
                  <button
                    type="button"
                    disabled={downloadingErrorReport}
                    onClick={handleDownloadErrorReport}
                    className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    {downloadingErrorReport ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5 text-rose-600" />
                    )}
                    <span>Download Validation Error Report</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[#3975E8]" />
                  <span>Upload Corrected Workbook</span>
                </button>
              </div>
            </div>

            {/* 5 KPI Summary Tiles */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              <div className="glass-subsurface rounded-2xl px-3.5 py-3">
                <p className="text-[11px] font-medium text-[#64748B]">Total Rows Detected</p>
                <p className="font-mono-num text-xl font-bold text-[#172554] mt-0.5">
                  {parseResult.totalDetectedRows}
                </p>
              </div>
              <div className="glass-subsurface rounded-2xl px-3.5 py-3">
                <p className="text-[11px] font-medium text-emerald-700">Valid Questions</p>
                <p className="font-mono-num text-xl font-bold text-emerald-800 mt-0.5">
                  {parseResult.validCount}
                </p>
              </div>
              <div className="glass-subsurface rounded-2xl px-3.5 py-3">
                <p className="text-[11px] font-medium text-amber-800">Warnings (Importable)</p>
                <p className="font-mono-num text-xl font-bold text-amber-900 mt-0.5">
                  {parseResult.warningCount}
                </p>
              </div>
              <div className="glass-subsurface rounded-2xl px-3.5 py-3">
                <p className="text-[11px] font-medium text-rose-700">Errors (Rejected)</p>
                <p className="font-mono-num text-xl font-bold text-rose-800 mt-0.5">
                  {parseResult.errorCount}
                </p>
              </div>
              <div className="glass-subsurface rounded-2xl px-3.5 py-3 col-span-2 sm:col-span-1">
                <p className="text-[11px] font-medium text-[#475569]">Duplicates / Similar</p>
                <p className="font-mono-num text-xl font-bold text-[#172554] mt-0.5">
                  {parseResult.duplicateCount}
                </p>
              </div>
            </div>

            {/* Filter Tabs + Search */}
            {parseResult.rows.length > 0 && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { key: 'ALL', label: `All (${parseResult.rows.length})` },
                      { key: 'valid', label: `Valid (${parseResult.validCount})` },
                      { key: 'warning', label: `Warnings (${parseResult.warningCount})` },
                      { key: 'error', label: `Errors (${parseResult.errorCount})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setPreviewFilter(tab.key)}
                      className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                        previewFilter === tab.key
                          ? 'bg-gradient-to-r from-[#3975E8] to-[#5B46E8] text-white shadow-xs'
                          : 'glass-btn text-[#475569]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={previewSearch}
                    onChange={(e) => setPreviewSearch(e.target.value)}
                    placeholder="Filter preview rows..."
                    className="glass-input w-full rounded-xl pl-8 pr-3 py-1.5 text-xs"
                  />
                </div>
              </div>
            )}

            {/* Preview Table */}
            {parseResult.rows.length === 0 ? (
              <div className="glass-subsurface rounded-2xl p-8 text-center space-y-2">
                <Info className="w-6 h-6 text-[#3975E8] mx-auto" />
                <p className="text-sm font-semibold text-[#172554]">
                  No questions were detected in the uploaded worksheet.
                </p>
                <p className="text-xs text-[#64748B]">
                  Enter questions starting at Row 7 in "{sectionConfig.sheetName}", save the file,
                  and upload again.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-white/70 bg-white/55">
                <table className="w-full text-left border-collapse min-w-[860px]">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC]/80 text-[11px] font-semibold text-[#64748B]">
                      <th className="py-3 px-3 w-20">Excel Row</th>
                      <th className="py-3 px-3">Question Preview</th>
                      <th className="py-3 px-3 w-24">Unit</th>
                      <th className="py-3 px-3 w-48">Syllabus Content</th>
                      <th className="py-3 px-3 w-20">Level</th>
                      <th className="py-3 px-3 w-44">CLO &amp; PO/PSO</th>
                      <th className="py-3 px-3 w-28">Status</th>
                      <th className="py-3 px-3 w-44">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]/80 text-xs">
                    {filteredPreviewRows.map((row) => {
                      const isExpanded = expandedRowNumber === row.excelRowNumber;
                      const topicLabel = row.resolvedTopic
                        ? formatSessionDisplay(row.resolvedTopic).fullLabel
                        : row.rawTopic || '—';
                      return (
                        <React.Fragment key={row.excelRowNumber}>
                          <tr
                            className={`align-top transition-colors ${
                              row.status === 'error'
                                ? 'bg-rose-50/40 hover:bg-rose-50/70'
                                : row.status === 'warning'
                                ? 'bg-amber-50/35 hover:bg-amber-50/65'
                                : 'hover:bg-white/70'
                            }`}
                          >
                            <td className="py-3 px-3 font-mono-num font-bold text-[#172554]">
                              #{row.excelRowNumber}
                            </td>

                            <td className="py-3 px-3 max-w-sm">
                              <div className="text-[#172554] leading-relaxed line-clamp-3">
                                {row.text ? (
                                  <FormattedQuestionContent
                                    text={row.text}
                                    formattedHtml={row.formattedHtml}
                                  />
                                ) : (
                                  <span className="italic text-rose-600">(Missing question text)</span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                                {sectionConfig.isMcq && row.correctOption && (
                                  <span className="rounded-md bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                                    Key: {row.correctOption}
                                  </span>
                                )}
                                {row.hasUnsupportedContentFlag && (
                                  <span className="rounded-md bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                    Review in Editor
                                  </span>
                                )}
                                {(row.isDuplicateInFile || row.isDuplicateInBank) && (
                                  <span className="rounded-md bg-rose-50 border border-rose-200 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                                    Duplicate
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="py-3 px-3 font-medium text-[#172554] whitespace-nowrap">
                              {row.unitNumber ? unitLabel(row.unitNumber) : row.rawUnit || '—'}
                            </td>

                            <td className="py-3 px-3 text-[#334155] leading-snug">
                              <span className="line-clamp-2">{topicLabel}</span>
                            </td>

                            <td className="py-3 px-3">
                              {row.assessmentLevel ? (
                                <span
                                  title={ASSESSMENT_LEVELS[row.assessmentLevel].label}
                                  className="inline-flex rounded-lg bg-[#E9F2FF] border border-[#BFDBFE] px-2 py-0.5 text-[11px] font-bold text-[#1E40AF] font-mono-num"
                                >
                                  {row.assessmentLevel}
                                </span>
                              ) : (
                                <span className="text-rose-600 font-medium">
                                  {row.rawAssessmentLevel || '—'}
                                </span>
                              )}
                            </td>

                            <td className="py-3 px-3">
                              <div className="font-mono-num font-semibold text-[#172554]">
                                {row.resolvedClo?.code || row.rawClo || '—'}
                              </div>
                              {renderPoPsoBadges(row)}
                            </td>

                            <td className="py-3 px-3">{renderStatusBadge(row.status)}</td>

                            <td className="py-3 px-3">
                              <div className="space-y-1">
                                {row.errors.length > 0 && (
                                  <p className="text-[11px] font-medium text-rose-700 line-clamp-2">
                                    {row.errors[0]}
                                    {row.errors.length > 1
                                      ? ` (+${row.errors.length - 1} more)`
                                      : ''}
                                  </p>
                                )}
                                {row.errors.length === 0 && row.warnings.length > 0 && (
                                  <p className="text-[11px] font-medium text-amber-800 line-clamp-2">
                                    {row.warnings[0]}
                                    {row.warnings.length > 1
                                      ? ` (+${row.warnings.length - 1} more)`
                                      : ''}
                                  </p>
                                )}
                                {row.errors.length === 0 && row.warnings.length === 0 && (
                                  <p className="text-[11px] text-emerald-700">Ready to import</p>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedRowNumber(isExpanded ? null : row.excelRowNumber)
                                  }
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#3975E8] hover:underline cursor-pointer"
                                >
                                  <ChevronDown
                                    className={`w-3.5 h-3.5 transition-transform ${
                                      isExpanded ? 'rotate-180' : ''
                                    }`}
                                  />
                                  <span>{isExpanded ? 'Hide preview' : 'Inspect row'}</span>
                                </button>
                              </div>
                            </td>
                          </tr>

                          {/* Expandable Row Detail Preview */}
                          {isExpanded && (
                            <tr className="bg-white/75">
                              <td colSpan={8} className="p-4">
                                <div className="space-y-3">
                                  <div className="glass-subsurface rounded-2xl p-3.5 space-y-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <span className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
                                        Full Question Preview (Excel Row #{row.excelRowNumber})
                                      </span>
                                      <span className="text-[11px] font-semibold text-[#3975E8] font-mono-num">
                                        Section {section} · {row.marks}{' '}
                                        {row.marks === 1 ? 'Mark' : 'Marks'}
                                      </span>
                                    </div>
                                    <div className="text-sm text-[#172554] leading-relaxed">
                                      <FormattedQuestionContent
                                        text={row.text || row.rawQuestionText}
                                        formattedHtml={row.formattedHtml}
                                      />
                                    </div>

                                    {sectionConfig.isMcq && row.mcqOptions && (
                                      <div className="pt-2">
                                        <McqOptionsDisplay
                                          options={row.mcqOptions}
                                          correctOption={row.correctOption ?? null}
                                          explanation={row.explanationOrNote}
                                          showAnswerKey
                                          compact
                                        />
                                        <p className="text-[10px] text-[#64748B] mt-1.5">
                                          Answer key and explanation are stored for faculty
                                          reference only and never appear on student-facing papers
                                          or PDFs.
                                        </p>
                                      </div>
                                    )}

                                    {!sectionConfig.isMcq && row.explanationOrNote && (
                                      <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] px-3 py-2 text-xs text-[#475569]">
                                        <span className="font-semibold text-[#172554]">
                                          Faculty Note (Faculty-only):{' '}
                                        </span>
                                        {row.explanationOrNote}
                                      </div>
                                    )}
                                  </div>

                                  {row.resolvedClo && (
                                    <AcademicOutcomeContributionPanel
                                      clo={row.resolvedClo}
                                      fallbackCloCode={row.resolvedClo.code}
                                      fallbackPoMappings={row.resolvedClo.poMappings}
                                      fallbackPsoMappings={row.resolvedClo.psoMappings}
                                      compact
                                    />
                                  )}

                                  {row.errors.length > 0 && (
                                    <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 space-y-1">
                                      <p className="text-[11px] font-bold text-rose-800">
                                        Validation Errors (Row will not be imported)
                                      </p>
                                      <ul className="list-disc list-inside text-xs text-rose-700 space-y-0.5">
                                        {row.errors.map((err, i) => (
                                          <li key={i}>{err}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}

                                  {row.warnings.length > 0 && (
                                    <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 space-y-1">
                                      <p className="text-[11px] font-bold text-amber-900">
                                        Validation Warnings (Row is importable; review recommended)
                                      </p>
                                      <ul className="list-disc list-inside text-xs text-amber-800 space-y-0.5">
                                        {row.warnings.map((w, i) => (
                                          <li key={i}>{w}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* 5. Import Confirmation Action Bar */}
            {parseResult.rows.length > 0 && (
              <div className="glass-subsurface rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-xs sm:text-sm font-bold text-[#172554]">
                    {importableRows.length > 0
                      ? `${importableRows.length} valid question${
                          importableRows.length === 1 ? '' : 's'
                        } ready to import into Section ${section}`
                      : 'No valid rows available to import'}
                  </p>
                  <p className="text-[11px] text-[#64748B]">
                    {parseResult.warningCount > 0 && (
                      <span>
                        Includes {parseResult.warningCount} row
                        {parseResult.warningCount === 1 ? '' : 's'} with non-critical warnings.{' '}
                      </span>
                    )}
                    {parseResult.errorCount > 0 && (
                      <span>
                        {parseResult.errorCount} invalid row
                        {parseResult.errorCount === 1 ? '' : 's'} will be skipped automatically.
                      </span>
                    )}
                    {parseResult.warningCount === 0 && parseResult.errorCount === 0 && (
                      <span>
                        All rows passed curriculum, scientific formatting, and duplicate validation.
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleCancelImport}
                    className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
                  >
                    Cancel Import
                  </button>
                  <button
                    type="button"
                    disabled={!canImport}
                    onClick={() => setShowConfirmModal(true)}
                    className="glass-btn-primary rounded-xl px-5 py-2 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {committingImport ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4" />
                    )}
                    <span>
                      {committingImport
                        ? 'Importing Questions...'
                        : `Import Valid Questions (${importableRows.length})`}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {commitError && (
              <div className="rounded-2xl bg-rose-50 border border-rose-200 px-4 py-3 flex items-start gap-2 text-xs text-rose-800">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{commitError}</span>
              </div>
            )}
          </section>
        </>
      )}

      {/* 6. Post-Import Confirmation & Live Background Verification Progress */}
      {importOutcome && liveOutcomeProgress && (
        <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-lg font-bold text-[#172554]">
                    Questions Imported Successfully
                  </h3>
                  <span className="font-mono-num text-[11px] font-semibold rounded-full bg-white/80 border border-slate-200 px-2.5 py-0.5 text-[#475569]">
                    Job ID: {importOutcome.jobId}
                  </span>
                </div>
                <p className="text-xs text-[#334155] leading-relaxed max-w-2xl">
                  {IMPORT_CONFIRMATION_MESSAGE}
                </p>
                <p className="text-xs text-[#475569] pt-0.5">
                  <span className="font-semibold text-emerald-700 font-mono-num">
                    {liveOutcomeQuestions.length}
                  </span>{' '}
                  question{liveOutcomeQuestions.length === 1 ? '' : 's'} immediately available in{' '}
                  <span className="font-semibold text-[#172554]">
                    {subject.code} · Section {section}
                  </span>{' '}
                  and Question Paper Builder
                  {importOutcome.failed.length > 0 && (
                    <span className="text-rose-700 font-semibold">
                      {' '}
                      · {importOutcome.failed.length} failed to save
                    </span>
                  )}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onOpenImportJobDetail && (
                <button
                  type="button"
                  onClick={() => onOpenImportJobDetail(importOutcome.jobId)}
                  className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-[#3975E8] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Activity className="w-3.5 h-3.5" />
                  <span>Open Import Activity</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setImportOutcome(null);
                  setParseResult(null);
                }}
                className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-[#3975E8]" />
                <span>Import Another Workbook</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onOpenSectionList(
                    `Imported ${liveOutcomeQuestions.length} question${
                      liveOutcomeQuestions.length === 1 ? '' : 's'
                    } into Section ${section} via Excel. Background verification is tracked in Import Activity.`
                  )
                }
                className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>View Section {section} Questions</span>
              </button>
            </div>
          </div>

          {/* Live Smart Question Alignment Checker Progress (backed by persistent ImportJob) */}
          {liveOutcomeQuestions.length > 0 && (
            <div className="glass-subsurface rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {liveOutcomeProgress.verificationStatus === 'pending' ||
                  liveOutcomeProgress.verificationStatus === 'in_progress' ? (
                    <Loader2 className="w-4 h-4 text-[#3975E8] animate-spin" />
                  ) : (
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  )}
                  <span className="text-xs font-bold text-[#172554]">
                    {liveOutcomeProgress.verificationStatus === 'pending' ||
                    liveOutcomeProgress.verificationStatus === 'in_progress'
                      ? `Background Verification Running (${
                          liveOutcomeProgress.verificationCompletedCount +
                          liveOutcomeProgress.verificationFailedCount
                        } / ${liveOutcomeProgress.verificationTotal} · ${
                          liveOutcomeProgress.progressPercent
                        }%)`
                      : `Background Verification Finished (${
                          liveOutcomeProgress.verificationCompletedCount
                        } verified, ${liveOutcomeProgress.verificationFailedCount} failed)`}
                  </span>
                </div>
                <span className="text-[11px] text-[#64748B]">
                  Safe to navigate away — verification continues in the background
                </span>
              </div>

              <div className="h-2 rounded-full bg-[#E2E8F0] overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#3975E8] to-[#7657E8] transition-all duration-300"
                  style={{
                    width: `${Math.max(4, liveOutcomeProgress.progressPercent)}%`,
                  }}
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1 text-xs">
                <div className="rounded-xl bg-emerald-50/80 border border-emerald-200/80 px-3 py-2">
                  <p className="text-[11px] text-emerald-700 font-medium">Aligned</p>
                  <p className="font-mono-num text-base font-bold text-emerald-800">
                    {liveOutcomeProgress.summaryCounts.aligned}
                  </p>
                </div>
                <div className="rounded-xl bg-amber-50/80 border border-amber-200/80 px-3 py-2">
                  <p className="text-[11px] text-amber-800 font-medium">Review Recommended</p>
                  <p className="font-mono-num text-base font-bold text-amber-900">
                    {liveOutcomeProgress.summaryCounts.reviewRecommended}
                  </p>
                </div>
                <div className="rounded-xl bg-indigo-50/80 border border-indigo-200/80 px-3 py-2">
                  <p className="text-[11px] text-indigo-700 font-medium">Retained</p>
                  <p className="font-mono-num text-base font-bold text-indigo-800">
                    {liveOutcomeProgress.summaryCounts.retainedByFaculty}
                  </p>
                </div>
                <div className="rounded-xl bg-rose-50/80 border border-rose-200/80 px-3 py-2">
                  <p className="text-[11px] text-rose-700 font-medium">Mismatch / Failed</p>
                  <p className="font-mono-num text-base font-bold text-rose-800">
                    {liveOutcomeProgress.summaryCounts.mismatchDetected +
                      liveOutcomeProgress.summaryCounts.verificationFailed}
                  </p>
                </div>
                <div className="rounded-xl bg-sky-50/80 border border-sky-200/80 px-3 py-2">
                  <p className="text-[11px] text-sky-700 font-medium">Pending / Running</p>
                  <p className="font-mono-num text-base font-bold text-sky-900">
                    {liveOutcomeProgress.verificationPendingCount +
                      liveOutcomeProgress.verificationInProgressCount}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Failed Save Records (if any) */}
          {importOutcome.failed.length > 0 && (
            <div className="rounded-2xl bg-rose-50 border border-rose-200 p-4 space-y-2">
              <p className="text-xs font-bold text-rose-800">
                Records Failed to Save ({importOutcome.failed.length})
              </p>
              <ul className="space-y-1 text-xs text-rose-700 list-disc list-inside">
                {importOutcome.failed.map((item, idx) => (
                  <li key={idx}>
                    Row #{item.question.importRowNumber ?? '—'}: {item.error}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Imported Questions List with Direct Scientific Editor Access */}
          {liveOutcomeQuestions.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold text-[#172554] uppercase tracking-wider">
                  Imported Questions ({liveOutcomeQuestions.length})
                </h4>
                <span className="text-[11px] text-[#64748B]">
                  All imported questions are already saved and editable immediately
                </span>
              </div>

              <div className="divide-y divide-[#E2E8F0] rounded-2xl border border-white/70 bg-white/60 overflow-hidden">
                {liveOutcomeQuestions.map((q) => {
                  const hadWarning =
                    q.importRowNumber !== undefined &&
                    importOutcome.flaggedRowNumbers.has(q.importRowNumber);
                  return (
                    <div
                      key={q.id}
                      className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono-num text-[11px] font-bold text-[#64748B]">
                            Row #{q.importRowNumber ?? '—'}
                          </span>
                          <span className="rounded-md bg-[#E9F2FF] border border-[#BFDBFE] px-1.5 py-0.5 text-[10px] font-semibold text-[#1E40AF]">
                            {unitLabel(q.unitNumber)}
                          </span>
                          <span className="rounded-md bg-[#EFEBFF] border border-[#DDD6FE] px-1.5 py-0.5 text-[10px] font-semibold text-[#5B46E8] font-mono-num">
                            {q.assessmentLevel} · {q.cloCode}
                          </span>
                          <AlignmentStatusBadge verification={q.verification} compact />
                          {hadWarning && (
                            <span className="rounded-md bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                              Import Warning
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#172554] line-clamp-2">
                          <FormattedQuestionContent text={q.text} formattedHtml={q.formattedHtml} />
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => onEditImportedQuestion(q)}
                        className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 self-start sm:self-center cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5 text-[#3975E8]" />
                        <span>Edit in Scientific Editor</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Explicit Confirmation Modal Before Writing to Firestore */}
      {showConfirmModal && parseResult && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-excel-import-title"
        >
          <div className="glass-panel-strong rounded-3xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl icon-glass-blue flex items-center justify-center shrink-0">
                  <FileSpreadsheet className="w-5 h-5" />
                </div>
                <div>
                  <h3
                    id="confirm-excel-import-title"
                    className="font-display text-base font-bold text-[#172554]"
                  >
                    Confirm Question Bank Import
                  </h3>
                  <p className="text-[11px] text-[#64748B]">
                    {subject.code} · Section {section} ({sectionConfig.marks}{' '}
                    {sectionConfig.marks === 1 ? 'Mark' : 'Marks'})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                aria-label="Close confirmation"
                className="p-1.5 rounded-xl hover:bg-slate-100 text-[#64748B] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="glass-subsurface rounded-2xl p-4 space-y-2 text-xs text-[#334155]">
              <p>
                You are about to import{' '}
                <span className="font-bold text-[#172554] font-mono-num">
                  {importableRows.length}
                </span>{' '}
                valid question{importableRows.length === 1 ? '' : 's'} into the common departmental
                Question Bank for <span className="font-semibold">{subject.name}</span>.
              </p>
              <ul className="space-y-1 text-[11px] text-[#475569] list-disc list-inside">
                <li>
                  Clean valid rows:{' '}
                  <span className="font-mono-num font-semibold text-emerald-700">
                    {parseResult.validCount}
                  </span>
                </li>
                {parseResult.warningCount > 0 && (
                  <li>
                    Rows with non-critical warnings (importable):{' '}
                    <span className="font-mono-num font-semibold text-amber-800">
                      {parseResult.warningCount}
                    </span>
                  </li>
                )}
                {parseResult.errorCount > 0 && (
                  <li>
                    Invalid rows automatically excluded:{' '}
                    <span className="font-mono-num font-semibold text-rose-700">
                      {parseResult.errorCount}
                    </span>
                  </li>
                )}
                <li>
                  Smart Question Alignment Checker will run automatically immediately after saving.
                </li>
              </ul>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeConfirmedImport}
                className="glass-btn-primary rounded-xl px-5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Import {importableRows.length} Questions</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
