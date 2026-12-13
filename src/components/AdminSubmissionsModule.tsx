import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  SlidersHorizontal,
  X,
  Clock,
  Inbox,
  FileCheck2,
  BadgeCheck,
  RotateCcw,
  Eye,
  Download,
  GitCompare,
  ArrowUpDown,
  FileSpreadsheet,
  ChevronLeft,
  ChevronRight,
  Info,
  AlertTriangle,
  UserX,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  RefreshCw,
} from 'lucide-react';
import { getSessionalLabel, getSessionalTabTitle } from '../rules/pci2026';
import {
  generateInstitutionalQuestionPaperPdf,
  triggerPdfDownload,
} from '../services/pdfGenerator';
import {
  buildSubjectSubmissionRows,
  computeSessionalProgressList,
  computeSubmissionSummaryCounts,
  formatAcademicYearShort,
  getSubmissionStatusLabel,
  matchesStatusFilter,
  resolveDependentFilterOptions,
  sortSubmissionRows,
  triggerSubmissionExcelDownload,
  type AdminSubmissionFilters,
  type AdminSubmissionRowStatus,
  type AdminSubmissionSortField,
  type AdminSubmissionStatusFilter,
  type SortDirection,
  type SubjectSubmissionRow,
} from '../services/submissionsLogic';
import type {
  AcademicYearRecord,
  AuthUser,
  CurriculumBatch,
  InstitutionalSettings,
  SessionalType,
  Subject,
  SubjectAllocation,
  SubmittedPaper,
} from '../types/exam';
import {
  AdminSubmissionReviewModal,
  PendingSubjectDetailModal,
  type ReviewModalInitialTab,
} from './AdminSubmissionReviewModal';

export interface AdminSubmissionsModuleProps {
  user: AuthUser;
  settings: InstitutionalSettings;
  academicYears?: AcademicYearRecord[];
  batches: CurriculumBatch[];
  subjects: Subject[];
  allocations: SubjectAllocation[];
  submissions: SubmittedPaper[];
  initialStatusFilter?: AdminSubmissionStatusFilter;
  initialAcademicYearFilter?: string;
  filterNonce?: number;
  onStartReviewSubmission: (sub: SubmittedPaper, note?: string) => Promise<void>;
  onApproveSubmission: (sub: SubmittedPaper, note?: string) => Promise<void>;
  onReopenSubmission: (sub: SubmittedPaper, note: string) => Promise<void>;
  onOpenAllocations?: () => void;
  onOpenCurriculum?: () => void;
}

const DEFAULT_FILTERS: AdminSubmissionFilters = {
  academicYear: 'ALL',
  programme: 'ALL',
  regulation: 'ALL',
  batch: 'ALL',
  year: 'ALL',
  semester: 'ALL',
  sessional: 'CLA-1',
  status: 'ALL',
};

const STATUS_STYLE_MAP: Record<
  AdminSubmissionRowStatus,
  { badge: string; dot: string }
> = {
  pending: {
    badge: 'bg-slate-100/90 border-slate-200 text-slate-700',
    dot: 'text-slate-500',
  },
  submitted: {
    badge: 'bg-blue-50/90 border-blue-200/80 text-[#1D5EC8]',
    dot: 'text-[#3975E8]',
  },
  under_review: {
    badge: 'bg-violet-50/90 border-violet-200/80 text-[#6344D4]',
    dot: 'text-[#7657E8]',
  },
  requires_correction: {
    badge: 'bg-amber-50/90 border-amber-200/80 text-amber-800',
    dot: 'text-amber-600',
  },
  resubmitted: {
    badge: 'bg-cyan-50/90 border-cyan-200/80 text-cyan-800',
    dot: 'text-cyan-600',
  },
  approved: {
    badge: 'bg-emerald-50/90 border-emerald-200/80 text-emerald-700',
    dot: 'text-emerald-600',
  },
};

function formatDateCell(iso: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms) || ms <= 0) return '—';
  return new Date(ms).toLocaleDateString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatDateTimeShort(iso: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms) || ms <= 0) return '—';
  return new Date(ms).toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const AdminSubmissionsModule: React.FC<AdminSubmissionsModuleProps> = ({
  settings,
  academicYears = [],
  batches,
  subjects,
  allocations,
  submissions,
  initialStatusFilter = 'ALL',
  initialAcademicYearFilter = 'ALL',
  filterNonce = 0,
  onStartReviewSubmission,
  onApproveSubmission,
  onReopenSubmission,
  onOpenAllocations,
  onOpenCurriculum,
}) => {
  const dataset = useMemo(
    () => ({ academicYears, batches, subjects, allocations, submissions }),
    [academicYears, batches, subjects, allocations, submissions]
  );

  // Staged filters (editable in filter panel) & Applied filters (driving table + summary)
  const [stagedFilters, setStagedFilters] = useState<AdminSubmissionFilters>({
    ...DEFAULT_FILTERS,
    academicYear: initialAcademicYearFilter || 'ALL',
    status: initialStatusFilter || 'ALL',
  });
  const [appliedFilters, setAppliedFilters] = useState<AdminSubmissionFilters>({
    ...DEFAULT_FILTERS,
    academicYear: initialAcademicYearFilter || 'ALL',
    status: initialStatusFilter || 'ALL',
  });

  // Sync incoming drill-down filters from Admin Dashboard
  useEffect(() => {
    const next: AdminSubmissionFilters = {
      ...DEFAULT_FILTERS,
      academicYear: initialAcademicYearFilter || 'ALL',
      status: initialStatusFilter || 'ALL',
    };
    setStagedFilters(next);
    setAppliedFilters(next);
    setPage(1);
  }, [initialStatusFilter, initialAcademicYearFilter, filterNonce]);

  // Mobile collapsible filter drawer state
  const [filtersExpandedMobile, setFiltersExpandedMobile] = useState(false);

  // Table search, faculty search, sorting, pagination
  const [subjectSearch, setSubjectSearch] = useState('');
  const [facultySearch, setFacultySearch] = useState('');
  const [sortField, setSortField] = useState<AdminSubmissionSortField>('status');
  const [sortDir, setSortDir] = useState<SortDirection>('asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Modals & action feedback
  const [reviewingRowKey, setReviewingRowKey] = useState<string | null>(null);
  const [reviewInitialTab, setReviewInitialTab] = useState<ReviewModalInitialTab>('pdf');
  const [pendingDetailRowKey, setPendingDetailRowKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Dependent options for staged dropdowns and applied view
  const stagedOptions = useMemo(
    () => resolveDependentFilterOptions(dataset, stagedFilters),
    [dataset, stagedFilters]
  );

  const appliedOptions = useMemo(
    () => resolveDependentFilterOptions(dataset, appliedFilters),
    [dataset, appliedFilters]
  );

  // Check whether staged dropdowns differ from currently applied filters
  const hasUnappliedFilterChanges = useMemo(() => {
    const s = stagedOptions.effective;
    const a = appliedOptions.effective;
    return (
      s.academicYear !== a.academicYear ||
      s.programme !== a.programme ||
      s.regulation !== a.regulation ||
      s.batch !== a.batch ||
      s.year !== a.year ||
      s.semester !== a.semester ||
      s.sessional !== a.sessional ||
      s.status !== a.status
    );
  }, [stagedOptions.effective, appliedOptions.effective]);

  const hasAnyActiveFilter = useMemo(() => {
    const a = appliedOptions.effective;
    return (
      a.academicYear !== 'ALL' ||
      a.programme !== 'ALL' ||
      a.regulation !== 'ALL' ||
      a.batch !== 'ALL' ||
      a.year !== 'ALL' ||
      a.semester !== 'ALL' ||
      a.status !== 'ALL' ||
      subjectSearch.trim().length > 0 ||
      facultySearch.trim().length > 0
    );
  }, [appliedOptions.effective, subjectSearch, facultySearch]);

  // Sessional progress tabs (CLA-1, CLA-2, and CLA-3 when applicable to selected programme)
  const sessionalProgress = useMemo(
    () => computeSessionalProgressList(dataset, appliedOptions),
    [dataset, appliedOptions]
  );

  // All rows for the active academic context + active sessional (before status/search filtering)
  const contextRows = useMemo(
    () => buildSubjectSubmissionRows(dataset, appliedOptions.effective),
    [dataset, appliedOptions.effective]
  );

  // Summary counts for the 5 KPI cards
  const summary = useMemo(
    () => computeSubmissionSummaryCounts(contextRows),
    [contextRows]
  );

  // Filtered + searched + sorted table rows
  const filteredRows = useMemo(() => {
    const sq = subjectSearch.trim().toLowerCase();
    const fq = facultySearch.trim().toLowerCase();

    const matched = contextRows.filter((row) => {
      if (!matchesStatusFilter(row, appliedOptions.effective.status)) return false;
      if (sq) {
        const hitSubject =
          row.subjectCode.toLowerCase().includes(sq) ||
          row.subjectName.toLowerCase().includes(sq);
        if (!hitSubject) return false;
      }
      if (fq) {
        const facText = [
          row.assignedFacultyLabel || '',
          row.assignedFacultyUsername || '',
          row.assignedFacultyEmail || '',
          row.isUnallocated ? 'faculty not allocated unallocated' : '',
        ]
          .join(' ')
          .toLowerCase();
        if (!facText.includes(fq)) return false;
      }
      return true;
    });

    return sortSubmissionRows(matched, sortField, sortDir);
  }, [contextRows, appliedOptions.effective.status, subjectSearch, facultySearch, sortField, sortDir]);

  // Pagination calculations
  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, safePage, pageSize]);

  // Resolve live row references for open modals so status updates immediately after Approve/Review/Return
  const activeReviewRow = useMemo(
    () => (reviewingRowKey ? contextRows.find((r) => r.rowKey === reviewingRowKey) ?? null : null),
    [reviewingRowKey, contextRows]
  );
  const activePendingRow = useMemo(
    () =>
      pendingDetailRowKey ? contextRows.find((r) => r.rowKey === pendingDetailRowKey) ?? null : null,
    [pendingDetailRowKey, contextRows]
  );

  // Active context summary segments
  const activeContextLabel = useMemo(() => {
    const eff = appliedOptions.effective;
    const parts: string[] = [];
    parts.push(
      eff.academicYear !== 'ALL'
        ? formatAcademicYearShort(eff.academicYear)
        : appliedOptions.academicYears.length === 1
        ? formatAcademicYearShort(appliedOptions.academicYears[0])
        : 'All Academic Years'
    );
    parts.push(
      eff.programme !== 'ALL'
        ? eff.programme
        : appliedOptions.programmes.length === 1
        ? appliedOptions.programmes[0]
        : 'All Programmes'
    );
    if (eff.regulation !== 'ALL') {
      parts.push(eff.regulation);
    } else if (appliedOptions.regulations.length === 1) {
      parts.push(appliedOptions.regulations[0]);
    }
    if (eff.batch !== 'ALL') parts.push(eff.batch);
    if (eff.year !== 'ALL') parts.push(`Year ${eff.year}`);
    if (eff.semester !== 'ALL') parts.push(`Sem ${eff.semester}`);
    parts.push(getSessionalTabTitle(eff.sessional));
    return parts.join('  |  ');
  }, [appliedOptions]);

  // Filter Handlers
  const handleApplyFilters = () => {
    setAppliedFilters({ ...stagedOptions.effective });
    setPage(1);
    setFiltersExpandedMobile(false);
  };

  const handleClearFilters = () => {
    const reset: AdminSubmissionFilters = {
      ...DEFAULT_FILTERS,
      sessional: appliedOptions.sessionals[0] || 'CLA-1',
    };
    setStagedFilters(reset);
    setAppliedFilters(reset);
    setSubjectSearch('');
    setFacultySearch('');
    setPage(1);
  };

  const handleSelectSessionalTab = (sessional: SessionalType) => {
    setStagedFilters((prev) => ({ ...prev, sessional }));
    setAppliedFilters((prev) => ({ ...prev, sessional }));
    setPage(1);
  };

  const handleSummaryCardClick = (targetStatus: AdminSubmissionStatusFilter) => {
    const nextStatus =
      appliedOptions.effective.status === targetStatus ? 'ALL' : targetStatus;
    setStagedFilters((prev) => ({ ...prev, status: nextStatus }));
    setAppliedFilters((prev) => ({ ...prev, status: nextStatus }));
    setPage(1);
  };

  const handleDownloadPdf = async (sub: SubmittedPaper) => {
    setActionError(null);
    if (sub.pdfDataUrl) {
      triggerPdfDownload(sub.pdfDataUrl, sub.pdfFileName);
      return;
    }
    try {
      const res = await generateInstitutionalQuestionPaperPdf(
        sub.paperSnapshot,
        sub.subjectSnapshot,
        sub.blueprintSnapshot,
        settings
      );
      triggerPdfDownload(res.dataUrl, sub.pdfFileName || res.fileName);
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : 'Failed to generate institutional question paper PDF.'
      );
    }
  };

  const handlePrintPdf = (_sub: SubmittedPaper) => {
    window.setTimeout(() => {
      window.print();
    }, 240);
  };

  const openReviewModal = (row: SubjectSubmissionRow, tab: ReviewModalInitialTab = 'pdf') => {
    if (!row.latestSubmission) {
      setPendingDetailRowKey(row.rowKey);
      return;
    }
    setReviewInitialTab(tab);
    setReviewingRowKey(row.rowKey);
  };

  const handleExportExcel = () => {
    if (filteredRows.length === 0) return;
    triggerSubmissionExcelDownload(
      filteredRows,
      appliedOptions.effective.sessional,
      appliedOptions.effective.academicYear
    );
    setActionNotice(
      `Exported ${filteredRows.length} subject submission record${
        filteredRows.length === 1 ? '' : 's'
      } (${getSessionalLabel(appliedOptions.effective.sessional)}) to Excel CSV.`
    );
  };

  // Distinct faculty suggestions for quick filtering
  const facultyOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of contextRows) {
      if (r.assignedFacultyLabel) set.add(r.assignedFacultyLabel);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [contextRows]);

  const summaryCards: {
    key: AdminSubmissionStatusFilter;
    label: string;
    count: number;
    description: string;
    subNote?: string;
    icon: React.ComponentType<{ className?: string }>;
    iconTone: string;
  }[] = [
    {
      key: 'pending',
      label: 'Pending',
      count: summary.pending,
      description: 'Not yet submitted by faculty',
      subNote:
        summary.unallocated > 0
          ? `${summary.unallocated} without faculty allocation`
          : undefined,
      icon: Clock,
      iconTone: 'bg-slate-100/90 border border-white/90 text-slate-600',
    },
    {
      key: 'submitted',
      label: 'Submitted',
      count: summary.submitted,
      description: 'Awaiting committee review',
      subNote:
        summary.resubmitted > 0
          ? `${summary.resubmitted} corrected resubmission${summary.resubmitted === 1 ? '' : 's'}`
          : undefined,
      icon: Inbox,
      iconTone: 'icon-glass-blue',
    },
    {
      key: 'under_review',
      label: 'Under Review',
      count: summary.underReview,
      description: 'Committee review in progress',
      icon: FileCheck2,
      iconTone: 'icon-glass-violet',
    },
    {
      key: 'approved',
      label: 'Approved',
      count: summary.approved,
      description: 'Approved & archived PDFs',
      icon: BadgeCheck,
      iconTone: 'icon-glass-cyan',
    },
    {
      key: 'requires_correction',
      label: 'Requires Correction',
      count: summary.requiresCorrection,
      description: 'Returned for resubmission',
      icon: RotateCcw,
      iconTone: 'icon-glass-peach',
    },
  ];

  // Contextual empty-state copy for table
  const getTableEmptyState = () => {
    const status = appliedOptions.effective.status;
    if (!appliedOptions.hasAnyAcademicData) {
      return {
        title: 'No academic curriculum or examination context configured yet.',
        detail:
          'Load and publish curriculum subjects in Academic Curriculum to start tracking sessional question paper submissions.',
        showCurriculumBtn: true,
      };
    }
    if (contextRows.length === 0) {
      return {
        title:
          appliedOptions.effective.academicYear !== 'ALL'
            ? `No subjects or records found for ${formatAcademicYearShort(
                appliedOptions.effective.academicYear
              )}.`
            : 'No subjects configured for the selected academic context.',
        detail:
          'Adjust the Academic Year, Programme, Regulation, Batch, Year, or Semester filters, or publish subjects for this context.',
        showCurriculumBtn: false,
      };
    }
    if (status === 'submitted' || status === 'pending_review') {
      return {
        title: 'No papers pending committee review.',
        detail: `All currently submitted ${getSessionalLabel(
          appliedOptions.effective.sessional
        )} papers have been reviewed, or no papers have been submitted yet.`,
        showCurriculumBtn: false,
      };
    }
    if (status === 'under_review') {
      return {
        title: 'No papers currently under review.',
        detail: 'Open any submitted paper and mark it Under Review to track active committee inspection.',
        showCurriculumBtn: false,
      };
    }
    if (status === 'approved') {
      return {
        title: 'No approved papers yet for this sessional.',
        detail: 'Approved question papers and their final archived PDFs will appear here once approved by the committee.',
        showCurriculumBtn: false,
      };
    }
    if (status === 'requires_correction') {
      return {
        title: 'No papers requiring correction.',
        detail: 'Papers returned to faculty with correction comments will appear here until resubmitted.',
        showCurriculumBtn: false,
      };
    }
    if (status === 'unallocated') {
      return {
        title: 'All subjects in this context have faculty allocated.',
        detail: 'No unallocated administrative gaps detected.',
        showCurriculumBtn: false,
      };
    }
    return {
      title: 'No subjects match your current search or filters.',
      detail: 'Clear the search input or reset filters to view all subjects for this examination cycle.',
      showCurriculumBtn: false,
    };
  };

  const renderRowActions = (row: SubjectSubmissionRow) => {
    const sub = row.latestSubmission;
    if (row.status === 'pending' || !sub) {
      return (
        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => setPendingDetailRowKey(row.rowKey)}
            className="glass-btn rounded-xl px-2.5 py-1.5 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Info className="w-3.5 h-3.5 text-[#3975E8]" />
            <span>{row.isUnallocated ? 'Allocation Info' : 'Subject Details'}</span>
          </button>
        </div>
      );
    }

    if (row.status === 'submitted') {
      return (
        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => openReviewModal(row, 'pdf')}
            className="glass-btn-primary rounded-xl px-2.5 py-1.5 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Open Review</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadPdf(sub)}
            title="Download Submitted PDF"
            className="glass-btn rounded-xl px-2 py-1.5 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#3975E8]" />
            <span className="hidden xl:inline">PDF</span>
          </button>
        </div>
      );
    }

    if (row.status === 'under_review') {
      return (
        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => openReviewModal(row, 'pdf')}
            className="glass-btn-primary rounded-xl px-2.5 py-1.5 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <FileCheck2 className="w-3.5 h-3.5" />
            <span>Continue Review</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadPdf(sub)}
            title="Download Submitted PDF"
            className="glass-btn rounded-xl p-1.5 text-[#3975E8] cursor-pointer"
            aria-label={`Download ${row.subjectCode} PDF`}
          >
            <Download className="w-3.5 h-3.5" />
          </button>
        </div>
      );
    }

    if (row.status === 'requires_correction') {
      return (
        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => openReviewModal(row, 'versions')}
            className="glass-btn rounded-xl px-2.5 py-1.5 text-[11px] font-semibold text-amber-800 border-amber-200/80 bg-amber-50/75 hover:bg-amber-100/80 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Correction Info</span>
          </button>
          <button
            type="button"
            onClick={() => openReviewModal(row, 'pdf')}
            title="View Returned Paper"
            className="glass-btn rounded-xl p-1.5 text-[#172554] cursor-pointer"
            aria-label={`View returned paper ${row.subjectCode}`}
          >
            <Eye className="w-3.5 h-3.5" />
          </button>
        </div>
      );
    }

    if (row.status === 'resubmitted') {
      return (
        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => openReviewModal(row, 'pdf')}
            className="glass-btn-primary rounded-xl px-2.5 py-1.5 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Review Corrected</span>
          </button>
          {row.versions.length > 1 && (
            <button
              type="button"
              onClick={() => openReviewModal(row, 'versions')}
              title="Compare with previous version"
              className="glass-btn rounded-xl px-2 py-1.5 text-[11px] font-semibold text-[#7657E8] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <GitCompare className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Compare</span>
            </button>
          )}
        </div>
      );
    }

    // Approved
    return (
      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={() => openReviewModal(row, 'pdf')}
          className="glass-btn rounded-xl px-2.5 py-1.5 text-[11px] font-semibold text-emerald-700 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
        >
          <BadgeCheck className="w-3.5 h-3.5" />
          <span>View Approved</span>
        </button>
        <button
          type="button"
          onClick={() => void handleDownloadPdf(sub)}
          title="Download Final Approved PDF"
          className="glass-btn-primary rounded-xl px-2.5 py-1.5 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Final PDF</span>
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Compact Active Context & Dependent Academic Filters */}
      <section
        aria-label="Academic Context Filters"
        className="no-print glass-panel rounded-3xl p-4 sm:p-5 space-y-4"
      >
        {/* Top Context Strip + Mobile Filter Toggle */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
              <SlidersHorizontal className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-[#64748B]">
                Selected Examination Context
              </p>
              <p className="text-xs sm:text-sm font-semibold text-[#172554] truncate tabular-nums">
                {appliedOptions.hasAnyAcademicData
                  ? activeContextLabel
                  : 'No academic curriculum configured yet'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setFiltersExpandedMobile((v) => !v)}
              className="lg:hidden glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#3975E8]" />
              <span>Filters</span>
              {filtersExpandedMobile ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>

            {hasAnyActiveFilter && (
              <button
                type="button"
                onClick={handleClearFilters}
                className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold text-[#64748B] hover:text-[#172554] inline-flex items-center gap-1 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Clear Filters</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleApplyFilters}
              disabled={!hasUnappliedFilterChanges}
              className="glass-btn-primary rounded-xl px-3.5 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Apply Filters</span>
            </button>
          </div>
        </div>

        {/* 8 Dependent Filters Grid */}
        <div
          className={`${
            filtersExpandedMobile ? 'grid' : 'hidden lg:grid'
          } grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1 border-t hairline-divider`}
        >
          {/* 1. Academic Year */}
          <div className="space-y-1">
            <label
              htmlFor="sub-filter-ay"
              className="block text-[11px] font-medium text-[#64748B]"
            >
              Academic Year
            </label>
            <select
              id="sub-filter-ay"
              value={stagedOptions.effective.academicYear}
              onChange={(e) =>
                setStagedFilters((prev) => ({
                  ...prev,
                  academicYear: e.target.value,
                  batch: 'ALL',
                }))
              }
              className="glass-input w-full rounded-xl px-3 py-1.5 text-xs font-medium text-[#172554] tabular-nums cursor-pointer"
            >
              <option value="ALL">All Academic Years</option>
              {stagedOptions.academicYears.map((ay) => (
                <option key={ay} value={ay}>
                  {formatAcademicYearShort(ay)} ({ay})
                </option>
              ))}
            </select>
          </div>

          {/* 2. Programme */}
          <div className="space-y-1">
            <label
              htmlFor="sub-filter-programme"
              className="block text-[11px] font-medium text-[#64748B]"
            >
              Programme
            </label>
            <select
              id="sub-filter-programme"
              value={stagedOptions.effective.programme}
              onChange={(e) =>
                setStagedFilters((prev) => ({
                  ...prev,
                  programme: e.target.value,
                  regulation: 'ALL',
                  batch: 'ALL',
                  year: 'ALL',
                  semester: 'ALL',
                }))
              }
              className="glass-input w-full rounded-xl px-3 py-1.5 text-xs font-medium text-[#172554] cursor-pointer"
            >
              <option value="ALL">All Programmes</option>
              {stagedOptions.programmes.map((prog) => (
                <option key={prog} value={prog}>
                  {prog}
                </option>
              ))}
            </select>
          </div>

          {/* 3. Regulation (dependent on Programme) */}
          <div className="space-y-1">
            <label
              htmlFor="sub-filter-regulation"
              className="block text-[11px] font-medium text-[#64748B]"
            >
              Regulation
            </label>
            <select
              id="sub-filter-regulation"
              value={stagedOptions.effective.regulation}
              onChange={(e) =>
                setStagedFilters((prev) => ({
                  ...prev,
                  regulation: e.target.value,
                  batch: 'ALL',
                  year: 'ALL',
                  semester: 'ALL',
                }))
              }
              className="glass-input w-full rounded-xl px-3 py-1.5 text-xs font-medium text-[#172554] cursor-pointer"
            >
              <option value="ALL">All Regulations</option>
              {stagedOptions.regulations.map((reg) => (
                <option key={reg} value={reg}>
                  {reg}
                </option>
              ))}
            </select>
          </div>

          {/* 4. Batch (dependent on Academic Year & Programme) */}
          <div className="space-y-1">
            <label
              htmlFor="sub-filter-batch"
              className="block text-[11px] font-medium text-[#64748B]"
            >
              Batch
            </label>
            <select
              id="sub-filter-batch"
              value={stagedOptions.effective.batch}
              onChange={(e) =>
                setStagedFilters((prev) => ({ ...prev, batch: e.target.value }))
              }
              className="glass-input w-full rounded-xl px-3 py-1.5 text-xs font-medium text-[#172554] cursor-pointer"
            >
              <option value="ALL">All Batches</option>
              {stagedOptions.batches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          {/* 5. Year of Study */}
          <div className="space-y-1">
            <label
              htmlFor="sub-filter-year"
              className="block text-[11px] font-medium text-[#64748B]"
            >
              Year of Study
            </label>
            <select
              id="sub-filter-year"
              value={stagedOptions.effective.year}
              onChange={(e) =>
                setStagedFilters((prev) => ({
                  ...prev,
                  year: e.target.value,
                  semester: 'ALL',
                }))
              }
              className="glass-input w-full rounded-xl px-3 py-1.5 text-xs font-medium text-[#172554] cursor-pointer"
            >
              <option value="ALL">All Years</option>
              {stagedOptions.years.map((yr) => (
                <option key={yr} value={String(yr)}>
                  Year {yr}
                </option>
              ))}
            </select>
          </div>

          {/* 6. Semester (dependent on Year of Study) */}
          <div className="space-y-1">
            <label
              htmlFor="sub-filter-semester"
              className="block text-[11px] font-medium text-[#64748B]"
            >
              Semester
            </label>
            <select
              id="sub-filter-semester"
              value={stagedOptions.effective.semester}
              onChange={(e) =>
                setStagedFilters((prev) => ({ ...prev, semester: e.target.value }))
              }
              className="glass-input w-full rounded-xl px-3 py-1.5 text-xs font-medium text-[#172554] cursor-pointer"
            >
              <option value="ALL">All Semesters</option>
              {stagedOptions.semesters.map((sem) => (
                <option key={sem} value={String(sem)}>
                  Semester {sem}
                </option>
              ))}
            </select>
          </div>

          {/* 7. Sessional (dynamic per Programme / Regulation) */}
          <div className="space-y-1">
            <label
              htmlFor="sub-filter-sessional"
              className="block text-[11px] font-medium text-[#64748B]"
            >
              Sessional Examination
            </label>
            <select
              id="sub-filter-sessional"
              value={stagedOptions.effective.sessional}
              onChange={(e) =>
                setStagedFilters((prev) => ({
                  ...prev,
                  sessional: e.target.value as SessionalType,
                }))
              }
              className="glass-input w-full rounded-xl px-3 py-1.5 text-xs font-medium text-[#172554] cursor-pointer"
            >
              {stagedOptions.sessionals.map((sess) => (
                <option key={sess} value={sess}>
                  {getSessionalTabTitle(sess)}
                </option>
              ))}
            </select>
          </div>

          {/* 8. Submission Status */}
          <div className="space-y-1">
            <label
              htmlFor="sub-filter-status"
              className="block text-[11px] font-medium text-[#64748B]"
            >
              Submission Status
            </label>
            <select
              id="sub-filter-status"
              value={stagedOptions.effective.status}
              onChange={(e) =>
                setStagedFilters((prev) => ({
                  ...prev,
                  status: e.target.value as AdminSubmissionStatusFilter,
                }))
              }
              className="glass-input w-full rounded-xl px-3 py-1.5 text-xs font-medium text-[#172554] cursor-pointer"
            >
              <option value="ALL">All Statuses</option>
              <option value="pending">Pending (Not Submitted)</option>
              <option value="unallocated">Faculty Not Allocated</option>
              <option value="submitted">Submitted (Awaiting Review)</option>
              <option value="resubmitted">Resubmitted (Corrected)</option>
              <option value="under_review">Under Review</option>
              <option value="approved">Approved</option>
              <option value="requires_correction">Requires Correction</option>
            </select>
          </div>
        </div>
      </section>

      {/* Prominent Sessional Selection Tabs with Per-Sessional Progress Bars */}
      <section aria-label="Sessional Examination Cycles" className="no-print">
        <div
          className={`grid grid-cols-1 ${
            sessionalProgress.length === 3 ? 'md:grid-cols-3' : 'md:grid-cols-2'
          } gap-3.5`}
        >
          {sessionalProgress.map((item) => {
            const isActive = appliedOptions.effective.sessional === item.sessional;
            return (
              <button
                key={item.sessional}
                type="button"
                onClick={() => handleSelectSessionalTab(item.sessional)}
                aria-pressed={isActive}
                className={`rounded-3xl p-4 sm:p-5 text-left transition-all cursor-pointer ${
                  isActive
                    ? 'glass-panel-strong ring-2 ring-[#3975E8]/45 bg-white/85'
                    : 'glass-panel hover:bg-white/75'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`font-display text-sm sm:text-[15px] font-bold ${
                      isActive ? 'text-[#172554]' : 'text-[#334155]'
                    }`}
                  >
                    {getSessionalTabTitle(item.sessional)}
                  </span>
                  <span
                    className={`text-xs font-mono-num font-bold ${
                      isActive ? 'text-[#3975E8]' : 'text-[#64748B]'
                    }`}
                  >
                    {item.totalSubjects > 0 ? `${item.percent}%` : '—'}
                  </span>
                </div>

                <p className="text-xs text-[#64748B] mt-1 tabular-nums">
                  {item.totalSubjects > 0
                    ? `${item.submittedSubjects} of ${item.totalSubjects} subject${
                        item.totalSubjects === 1 ? '' : 's'
                      } submitted – ${item.percent}%`
                    : 'No subjects configured for this cycle'}
                </p>

                <div
                  role="progressbar"
                  aria-label={`${getSessionalTabTitle(item.sessional)} submission progress`}
                  aria-valuenow={item.percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  className="mt-3 h-2 w-full rounded-full bg-[#172554]/[0.07] overflow-hidden"
                >
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      isActive
                        ? 'bg-gradient-to-r from-[#3975E8] to-[#7657E8]'
                        : 'bg-[#3975E8]/55'
                    }`}
                    style={{ width: `${item.totalSubjects > 0 ? item.percent : 0}%` }}
                  />
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 5 Clickable Submission Summary Cards */}
      <section
        aria-label="Submission Summary"
        className="no-print grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3.5"
      >
        {summaryCards.map((card) => {
          const Icon = card.icon;
          const isSelected =
            appliedOptions.effective.status === card.key ||
            (card.key === 'submitted' && appliedOptions.effective.status === 'pending_review');
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => handleSummaryCardClick(card.key)}
              aria-pressed={isSelected}
              className={`rounded-3xl p-4 text-left transition-all flex flex-col justify-between gap-2.5 cursor-pointer ${
                isSelected
                  ? 'glass-panel-strong ring-2 ring-[#3975E8]/45 bg-white/85'
                  : 'glass-panel hover:bg-white/80'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${card.iconTone}`}
                >
                  <Icon className="w-4 h-4" />
                </span>
                <span className="font-display font-mono-num text-2xl sm:text-3xl font-bold text-[#172554]">
                  {card.count}
                </span>
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[#172554] truncate">{card.label}</p>
                <p className="text-[11px] text-[#64748B] truncate mt-0.5">
                  {card.subNote || card.description}
                </p>
              </div>
            </button>
          );
        })}
      </section>

      {/* Notices & Unallocated Administrative Alert */}
      {(actionNotice || actionError || summary.unallocated > 0) && (
        <div className="no-print space-y-2">
          {summary.unallocated > 0 && (
            <div className="glass-panel rounded-2xl px-4 py-3 border-rose-200/70 bg-rose-50/55 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-900">
              <span className="inline-flex items-center gap-2">
                <UserX className="w-4 h-4 text-rose-600 shrink-0" />
                <span>
                  <strong className="font-semibold font-mono-num">{summary.unallocated}</strong>{' '}
                  pending {summary.unallocated === 1 ? 'subject has' : 'subjects have'} no faculty
                  allocated (administrative allocation action required, not a faculty delay).
                </span>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleSummaryCardClick('unallocated')}
                  className="text-xs font-semibold text-rose-700 hover:underline cursor-pointer"
                >
                  {appliedOptions.effective.status === 'unallocated'
                    ? 'Show All'
                    : 'Filter Unallocated'}
                </button>
                {onOpenAllocations && (
                  <>
                    <span className="text-rose-300" aria-hidden="true">
                      ·
                    </span>
                    <button
                      type="button"
                      onClick={onOpenAllocations}
                      className="text-xs font-semibold text-[#3975E8] hover:underline cursor-pointer"
                    >
                      Manage Faculty Allocations
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {actionNotice && (
            <div className="rounded-2xl bg-emerald-50/90 border border-emerald-200 px-4 py-2.5 text-xs text-emerald-800 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                {actionNotice}
              </span>
              <button
                type="button"
                onClick={() => setActionNotice(null)}
                aria-label="Dismiss notice"
                className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {actionError && (
            <div
              role="alert"
              className="rounded-2xl bg-red-50/95 border border-red-200 px-4 py-2.5 text-xs text-red-800 flex items-center justify-between gap-2"
            >
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                {actionError}
              </span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                aria-label="Dismiss error"
                className="text-red-700 hover:text-red-900 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Primary Working Area: Subject-Wise Submission Table */}
      <section className="no-print glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#172554]">
              Subject-wise Submissions — {getSessionalTabTitle(appliedOptions.effective.sessional)}
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5 tabular-nums">
              Showing {filteredRows.length} of {contextRows.length} subject
              {contextRows.length === 1 ? '' : 's'} · {summary.pendingAssigned} awaiting faculty
              submission · {summary.approved} approved
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={filteredRows.length === 0}
              onClick={handleExportExcel}
              className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              <span>Export to Excel</span>
            </button>
          </div>
        </div>

        {/* Table Search, Faculty Filter & Sort Toolbar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5">
          <div className="relative lg:col-span-4">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={subjectSearch}
              onChange={(e) => {
                setSubjectSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search by subject code or name…"
              aria-label="Search by subject code or name"
              className="glass-input w-full rounded-xl pl-8 pr-3 py-2 text-xs"
            />
          </div>

          <div className="relative lg:col-span-4">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              list="admin-sub-faculty-suggestions"
              value={facultySearch}
              onChange={(e) => {
                setFacultySearch(e.target.value);
                setPage(1);
              }}
              placeholder="Filter by assigned faculty…"
              aria-label="Filter by assigned faculty"
              className="glass-input w-full rounded-xl pl-8 pr-3 py-2 text-xs"
            />
            <datalist id="admin-sub-faculty-suggestions">
              {facultyOptions.map((fac) => (
                <option key={fac} value={fac} />
              ))}
            </datalist>
          </div>

          <div className="flex items-center gap-2 lg:col-span-4">
            <label htmlFor="sub-sort-field" className="sr-only">
              Sort by
            </label>
            <select
              id="sub-sort-field"
              value={sortField}
              onChange={(e) => {
                setSortField(e.target.value as AdminSubmissionSortField);
                setPage(1);
              }}
              className="glass-input flex-1 rounded-xl px-3 py-2 text-xs font-medium text-[#172554] cursor-pointer"
            >
              <option value="status">Sort: Submission Status</option>
              <option value="subjectName">Sort: Subject Name</option>
              <option value="submissionDate">Sort: Submission Date</option>
            </select>
            <button
              type="button"
              onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
              title={`Order: ${sortDir === 'asc' ? 'Ascending' : 'Descending'}`}
              aria-label="Toggle sort order"
              className="glass-btn rounded-xl px-3 py-2 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <ArrowUpDown className="w-3.5 h-3.5 text-[#3975E8]" />
              <span>{sortDir === 'asc' ? 'Asc' : 'Desc'}</span>
            </button>
          </div>
        </div>

        {/* Empty State or Table */}
        {filteredRows.length === 0 ? (
          (() => {
            const empty = getTableEmptyState();
            return (
              <div className="glass-subsurface rounded-2xl py-14 px-6 text-center space-y-2.5">
                <div className="w-12 h-12 rounded-2xl icon-glass-blue mx-auto flex items-center justify-center">
                  <Inbox className="w-5 h-5" />
                </div>
                <p className="text-sm font-semibold text-[#172554]">{empty.title}</p>
                <p className="text-xs text-[#64748B] max-w-md mx-auto leading-relaxed">
                  {empty.detail}
                </p>
                <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                  {empty.showCurriculumBtn && onOpenCurriculum && (
                    <button
                      type="button"
                      onClick={onOpenCurriculum}
                      className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
                    >
                      Open Academic Curriculum
                    </button>
                  )}
                  {hasAnyActiveFilter && (
                    <button
                      type="button"
                      onClick={handleClearFilters}
                      className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
                    >
                      Reset Filters
                    </button>
                  )}
                </div>
              </div>
            );
          })()
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b hairline-divider text-[11px] font-semibold text-[#64748B]">
                    <th className="py-2.5 px-3 whitespace-nowrap">Subject Code</th>
                    <th className="py-2.5 px-3">Subject Name</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Year / Sem</th>
                    <th className="py-2.5 px-3">Assigned Faculty</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Submission Status</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Submission Date</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Last Updated</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#172554]/[0.07]">
                  {paginatedRows.map((row) => {
                    const sub = row.latestSubmission;
                    const style = STATUS_STYLE_MAP[row.status];
                    return (
                      <tr
                        key={row.rowKey}
                        className="hover:bg-white/50 transition-colors align-top"
                      >
                        <td className="py-3.5 px-3 font-mono-num font-semibold text-[#3975E8] whitespace-nowrap">
                          {row.subjectCode}
                        </td>

                        <td className="py-3.5 px-3 min-w-[200px] max-w-[280px]">
                          <p className="font-semibold text-[#172554] leading-snug">
                            {row.subjectName}
                          </p>
                          <p className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                            {row.programme} · {row.regulation}
                            {row.academicYear ? ` · ${formatAcademicYearShort(row.academicYear)}` : ''}
                            {row.batch ? ` · ${row.batch}` : ''} · {row.credits} Cr
                          </p>
                        </td>

                        <td className="py-3.5 px-3 text-[#475569] tabular-nums whitespace-nowrap">
                          Yr {row.year} / Sem {row.semester}
                        </td>

                        <td className="py-3.5 px-3 min-w-[165px]">
                          {row.isUnallocated ? (
                            <div>
                              <span className="inline-flex items-center gap-1 font-semibold text-rose-700">
                                <UserX className="w-3.5 h-3.5 shrink-0" />
                                Faculty Not Allocated
                              </span>
                              <p className="text-[11px] text-rose-600/90 mt-0.5">
                                Administrative allocation needed
                              </p>
                            </div>
                          ) : (
                            <div>
                              <p className="font-medium text-[#172554]">
                                {row.assignedFacultyLabel}
                              </p>
                              {row.status === 'pending' ? (
                                <p className="text-[11px] text-[#64748B] mt-0.5">
                                  Awaiting Submission
                                </p>
                              ) : row.currentAllocationDiffers && row.allocation ? (
                                <p className="text-[11px] text-[#64748B] mt-0.5">
                                  Current alloc: @{row.allocation.facultyUsername}
                                </p>
                              ) : row.batch ? (
                                <p className="text-[11px] text-[#64748B] mt-0.5">{row.batch}</p>
                              ) : null}
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <div className="space-y-1">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${style.badge}`}
                            >
                              {getSubmissionStatusLabel(row.status)}
                            </span>
                            {sub && (
                              <p className="text-[11px] font-mono-num text-[#64748B]">
                                v{sub.version}
                                {row.versions.length > 1
                                  ? ` (${row.versions.length} versions)`
                                  : ''}
                              </p>
                            )}
                            {row.status === 'requires_correction' && sub?.reopenNote && (
                              <p
                                className="text-[11px] text-amber-800 max-w-[200px] truncate"
                                title={sub.reopenNote}
                              >
                                {sub.reopenNote}
                              </p>
                            )}
                          </div>
                        </td>

                        <td className="py-3.5 px-3 font-mono-num text-[11px] text-[#475569] whitespace-nowrap">
                          {row.submissionDate ? (
                            <>
                              <p>{formatDateCell(row.submissionDate)}</p>
                              <p className="text-[10px] text-[#64748B] mt-0.5">
                                {new Date(row.submissionDate).toLocaleTimeString(undefined, {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </p>
                            </>
                          ) : (
                            <span className="text-[#94A3B8]">—</span>
                          )}
                        </td>

                        <td className="py-3.5 px-3 font-mono-num text-[11px] text-[#64748B] whitespace-nowrap">
                          {formatDateTimeShort(row.lastUpdatedAt)}
                        </td>

                        <td className="py-3.5 px-3 text-right whitespace-nowrap">
                          {renderRowActions(row)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Responsive Mobile / Small-Screen Subject Cards */}
            <div className="md:hidden space-y-3">
              {paginatedRows.map((row) => {
                const sub = row.latestSubmission;
                const style = STATUS_STYLE_MAP[row.status];
                return (
                  <div
                    key={row.rowKey}
                    className="glass-subsurface rounded-2xl p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-mono-num font-bold text-[#3975E8]">
                          {row.subjectCode}
                        </p>
                        <p className="text-sm font-semibold text-[#172554] leading-snug mt-0.5">
                          {row.subjectName}
                        </p>
                        <p className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                          Yr {row.year} / Sem {row.semester} · {row.programme}
                          {row.batch ? ` · ${row.batch}` : ''}
                        </p>
                      </div>
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold shrink-0 ${style.badge}`}
                      >
                        {getSubmissionStatusLabel(row.status)}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs pt-2 border-t hairline-divider">
                      <div>
                        <p className="text-[10px] text-[#64748B]">Assigned Faculty</p>
                        {row.isUnallocated ? (
                          <p className="font-semibold text-rose-700 mt-0.5">
                            Faculty Not Allocated
                          </p>
                        ) : (
                          <p className="font-medium text-[#172554] mt-0.5 truncate">
                            {row.assignedFacultyLabel}
                          </p>
                        )}
                      </div>
                      <div>
                        <p className="text-[10px] text-[#64748B]">Submission Date</p>
                        <p className="font-mono-num text-[#475569] mt-0.5">
                          {row.submissionDate
                            ? `${formatDateCell(row.submissionDate)} (v${sub?.version})`
                            : row.isUnallocated
                            ? 'Allocation required'
                            : 'Awaiting Submission'}
                        </p>
                      </div>
                    </div>

                    <div className="pt-2 border-t hairline-divider flex justify-end">
                      {renderRowActions(row)}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Pagination Footer */}
            <div className="pt-3 border-t hairline-divider flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-[#64748B]">
              <div className="flex items-center gap-2 tabular-nums">
                <span>
                  Showing {(safePage - 1) * pageSize + 1}–
                  {Math.min(safePage * pageSize, filteredRows.length)} of {filteredRows.length}{' '}
                  subjects
                </span>
                <span aria-hidden="true">·</span>
                <label className="inline-flex items-center gap-1.5">
                  <span>Rows:</span>
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setPage(1);
                    }}
                    className="glass-input rounded-lg px-2 py-1 text-xs font-medium text-[#172554] cursor-pointer"
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </label>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="glass-btn rounded-xl px-2.5 py-1.5 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Prev</span>
                </button>
                <span className="px-2.5 font-mono-num font-semibold text-[#172554]">
                  Page {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="glass-btn rounded-xl px-2.5 py-1.5 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </section>

      {/* Committee Paper Review, PDF Preview, Mapping, Blueprint & Version Compare Modal */}
      {activeReviewRow && (
        <AdminSubmissionReviewModal
          row={activeReviewRow}
          settings={settings}
          initialTab={reviewInitialTab}
          onClose={() => setReviewingRowKey(null)}
          onDownloadPdf={handleDownloadPdf}
          onPrintPdf={handlePrintPdf}
          onStartReview={async (sub, note) => {
            await onStartReviewSubmission(sub, note);
            setActionNotice(
              `${sub.subjectCode} (v${sub.version}) marked Under Review by the Sessional Committee.`
            );
          }}
          onApprove={async (sub, note) => {
            await onApproveSubmission(sub, note);
            setActionNotice(
              `${sub.subjectCode} (v${sub.version}) approved and preserved in the archive.`
            );
          }}
          onReturnForCorrection={async (sub, note) => {
            await onReopenSubmission(sub, note);
            setActionNotice(
              `${sub.subjectCode} (v${sub.version}) returned to @${sub.facultyUsername} for correction.`
            );
          }}
        />
      )}

      {/* Pending Subject & Allocation Info Modal (No Fabricated Paper Preview) */}
      {activePendingRow && (
        <PendingSubjectDetailModal
          row={activePendingRow}
          onClose={() => setPendingDetailRowKey(null)}
          onManageAllocations={onOpenAllocations}
        />
      )}
    </div>
  );
};
