import React, { useEffect, useMemo, useState } from 'react';
import {
  Eye,
  Download,
  Printer,
  Inbox,
  X,
  FileCheck2,
  Search,
  RotateCcw,
  CheckCircle2,
  History,
  AlertTriangle,
} from 'lucide-react';
import { getSessionalLabel } from '../rules/pci2026';
import { academicYearMatches, resolveAcademicYearValueList } from '../services/academicYearRegistry';
import { computePaperQualityReview } from '../services/alignmentService';
import { facultyIdKey } from '../services/allocationLogic';
import {
  generateInstitutionalQuestionPaperPdf,
  triggerPdfDownload,
} from '../services/pdfGenerator';
import type {
  AcademicYearRecord,
  AuthUser,
  CurriculumBatch,
  InstitutionalSettings,
  Subject,
  SubjectAllocation,
  SubmittedPaper,
} from '../types/exam';
import type { AdminSubmissionStatusFilter } from '../services/submissionsLogic';
import { AdminSubmissionsModule } from './AdminSubmissionsModule';
import { InstitutionalPaperPreview } from './InstitutionalPaperPreview';

export type SubmissionStatusFilter = AdminSubmissionStatusFilter;

interface SubmissionsViewProps {
  user: AuthUser;
  settings: InstitutionalSettings;
  academicYears?: AcademicYearRecord[];
  batches?: CurriculumBatch[];
  subjects?: Subject[];
  allocations?: SubjectAllocation[];
  submissions: SubmittedPaper[];
  mode: 'faculty' | 'admin';
  initialStatusFilter?: SubmissionStatusFilter;
  initialAcademicYearFilter?: string;
  filterNonce?: number;
  onStartReviewSubmission?: (submission: SubmittedPaper, note?: string) => Promise<void>;
  onApproveSubmission?: (submission: SubmittedPaper, note?: string) => Promise<void>;
  onReopenSubmission?: (submission: SubmittedPaper, note: string) => Promise<void>;
  onOpenAllocations?: () => void;
  onOpenCurriculum?: () => void;
}

function getContextKey(sub: SubmittedPaper): string {
  return (
    sub.examContextId ||
    `${sub.subjectId}::${sub.batch || 'regular'}::${sub.sessional}::${sub.ownerUid || sub.facultyUsername}`
  );
}

function getReconciledSubmissionReview(sub: SubmittedPaper) {
  if (sub.paperSnapshot && sub.subjectSnapshot && sub.validationSnapshot) {
    return computePaperQualityReview(
      sub.paperSnapshot,
      sub.subjectSnapshot,
      sub.validationSnapshot,
      sub.verificationSnapshot?.paperSynthesisNote
    );
  }
  return sub.verificationSnapshot ?? null;
}

export const SubmissionsView: React.FC<SubmissionsViewProps> = (props) => {
  if (
    props.mode === 'admin' &&
    props.onStartReviewSubmission &&
    props.onApproveSubmission &&
    props.onReopenSubmission
  ) {
    return (
      <AdminSubmissionsModule
        user={props.user}
        settings={props.settings}
        academicYears={props.academicYears}
        batches={props.batches ?? []}
        subjects={props.subjects ?? []}
        allocations={props.allocations ?? []}
        submissions={props.submissions}
        initialStatusFilter={props.initialStatusFilter}
        initialAcademicYearFilter={props.initialAcademicYearFilter}
        filterNonce={props.filterNonce}
        onStartReviewSubmission={props.onStartReviewSubmission}
        onApproveSubmission={props.onApproveSubmission}
        onReopenSubmission={props.onReopenSubmission}
        onOpenAllocations={props.onOpenAllocations}
        onOpenCurriculum={props.onOpenCurriculum}
      />
    );
  }
  return <FacultySubmissionsViewInner {...props} />;
};

const FacultySubmissionsViewInner: React.FC<SubmissionsViewProps> = ({
  user,
  settings,
  academicYears: academicYearRecords = [],
  submissions,
  mode,
  initialStatusFilter = 'ALL',
  initialAcademicYearFilter = 'ALL',
  filterNonce = 0,
  onReopenSubmission,
}) => {
  const [search, setSearch] = useState('');
  const [academicYearFilter, setAcademicYearFilter] = useState(initialAcademicYearFilter);
  const [yearFilter, setYearFilter] = useState('ALL');
  const [semesterFilter, setSemesterFilter] = useState('ALL');
  const [subjectFilter, setSubjectFilter] = useState('ALL');
  const [sessionalFilter, setSessionalFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<SubmissionStatusFilter>(initialStatusFilter);

  useEffect(() => {
    setStatusFilter(initialStatusFilter);
    setAcademicYearFilter(initialAcademicYearFilter);
  }, [initialStatusFilter, initialAcademicYearFilter, filterNonce]);

  const [viewing, setViewing] = useState<SubmittedPaper | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  // Admin reopen-for-correction modal state (fallback only if called without Admin handlers)
  const [reopeningTarget, setReopeningTarget] = useState<SubmittedPaper | null>(null);
  const [reopenNote, setReopenNote] = useState('');
  const [reopeningBusy, setReopeningBusy] = useState(false);
  const [reopenFeedback, setReopenFeedback] = useState<string | null>(null);

  const scoped = useMemo(() => {
    if (mode === 'faculty') {
      const userFacultyKey = facultyIdKey(user.facultyCode || user.username);
      return submissions.filter(
        (s) =>
          (s.ownerUid && s.ownerUid === user.id) ||
          s.facultyUsername === user.username ||
          (userFacultyKey && facultyIdKey(s.facultyUsername) === userFacultyKey)
      );
    }
    return submissions;
  }, [submissions, mode, user.username, user.facultyCode, user.id]);

  // Track the highest submitted version per exam context so Admin can reopen the active latest version
  // while keeping all prior versions (v1, v2, ...) immutably visible and downloadable
  const latestVersionByContext = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of scoped) {
      const key = getContextKey(s);
      const prev = map.get(key) ?? 0;
      if (s.version > prev) {
        map.set(key, s.version);
      }
    }
    return map;
  }, [scoped]);

  const versionCountByContext = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of scoped) {
      const key = getContextKey(s);
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [scoped]);

  const academicYears = useMemo(
    () =>
      resolveAcademicYearValueList({
        registry: academicYearRecords,
        extraValues: scoped.map((s) => s.academicYear),
        includeInactive: true,
      }),
    [academicYearRecords, scoped]
  );

  const subjectOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of scoped) {
      map.set(s.subjectCode, `${s.subjectCode} — ${s.subjectName}`);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [scoped]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scoped.filter((s) => {
      if (
        academicYearFilter !== 'ALL' &&
        !academicYearMatches(s.academicYear, academicYearFilter)
      ) {
        return false;
      }
      if (yearFilter !== 'ALL' && String(s.year) !== yearFilter) return false;
      if (semesterFilter !== 'ALL' && String(s.semester) !== semesterFilter) return false;
      if (subjectFilter !== 'ALL' && s.subjectCode !== subjectFilter) return false;
      if (sessionalFilter !== 'ALL' && s.sessional !== sessionalFilter) return false;
      if (statusFilter !== 'ALL') {
        const ctxKey = getContextKey(s);
        const latestVer = latestVersionByContext.get(ctxKey) ?? s.version;
        const isLatest = s.version === latestVer;
        const rawStatus = s.status ?? 'submitted';
        if (statusFilter === 'pending_review' || statusFilter === 'submitted') {
          if (
            !isLatest ||
            (rawStatus !== 'submitted' &&
              rawStatus !== 'resubmitted' &&
              rawStatus !== 'under_review')
          ) {
            return false;
          }
        } else if (statusFilter === 'under_review') {
          if (!isLatest || rawStatus !== 'under_review') return false;
        } else if (statusFilter === 'requires_correction') {
          if (!isLatest || rawStatus !== 'reopened') return false;
        } else if (statusFilter === 'approved') {
          if (!isLatest || rawStatus !== 'approved') return false;
        } else if (statusFilter === 'resubmitted') {
          if (!isLatest || (rawStatus !== 'resubmitted' && !(s.version > 1 && rawStatus === 'submitted'))) {
            return false;
          }
        }
      }
      if (!q) return true;
      return (
        s.subjectCode.toLowerCase().includes(q) ||
        s.subjectName.toLowerCase().includes(q) ||
        s.facultyUsername.toLowerCase().includes(q) ||
        (s.batch || '').toLowerCase().includes(q)
      );
    });
  }, [
    scoped,
    latestVersionByContext,
    academicYearFilter,
    yearFilter,
    semesterFilter,
    subjectFilter,
    sessionalFilter,
    statusFilter,
    search,
  ]);

  const handleDownload = async (sub: SubmittedPaper) => {
    setDownloadError(null);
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
      setDownloadError(
        err instanceof Error
          ? err.message
          : 'Failed to generate institutional question paper PDF.'
      );
    }
  };

  const handleOpenAndPrint = (sub: SubmittedPaper) => {
    setViewing(sub);
    setTimeout(() => {
      window.print();
    }, 280);
  };

  const handleConfirmReopen = async () => {
    if (!reopeningTarget || !onReopenSubmission) return;
    setReopeningBusy(true);
    setDownloadError(null);
    try {
      await onReopenSubmission(reopeningTarget, reopenNote);
      setReopenFeedback(
        `Reopened ${reopeningTarget.subjectCode} (${getSessionalLabel(
          reopeningTarget.sessional
        )}, v${reopeningTarget.version}) for @${reopeningTarget.facultyUsername}. Version ${
          reopeningTarget.version
        } remains preserved in full.`
      );
      setReopeningTarget(null);
      setReopenNote('');
    } catch (err) {
      setDownloadError(
        err instanceof Error
          ? err.message
          : 'Unable to reopen question paper for correction.'
      );
    } finally {
      setReopeningBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="no-print glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-bold text-[#172554]">
              {mode === 'faculty'
                ? 'My Submitted Question Papers'
                : 'Direct Faculty Submissions — Sessional Committee'}
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              {mode === 'faculty'
                ? 'Immutable record of question papers you submitted directly to the Sessional Committee.'
                : 'All finalized sessional question papers received directly from faculty. Reopening a paper unlocks a revision draft while preserving every submitted version and PDF snapshot.'}
            </p>
          </div>
          <span className="text-xs font-mono-num text-[#64748B] whitespace-nowrap">
            {filtered.length} of {scoped.length} submission{scoped.length === 1 ? '' : 's'}
          </span>
        </div>

        {reopenFeedback && (
          <div className="rounded-xl bg-emerald-50/90 border border-emerald-200/80 px-3.5 py-2.5 text-xs text-emerald-800 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {reopenFeedback}
            </span>
            <button
              type="button"
              onClick={() => setReopenFeedback(null)}
              className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
              aria-label="Dismiss notice"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {downloadError && (
          <div
            role="alert"
            className="rounded-xl bg-red-50/95 border border-red-200 px-3.5 py-2.5 text-xs text-red-800"
          >
            {downloadError}
          </div>
        )}

        {/* Filter Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search code / faculty…"
              className="glass-input w-full rounded-xl pl-8 pr-2.5 py-1.5 text-xs"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as SubmissionStatusFilter)}
            aria-label="Filter by submission status"
            className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">All Statuses</option>
            <option value="pending_review">Pending Review</option>
            <option value="approved">Approved</option>
            <option value="requires_correction">Requires Correction</option>
          </select>

          <select
            value={academicYearFilter}
            onChange={(e) => setAcademicYearFilter(e.target.value)}
            aria-label="Filter by academic year"
            className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">All Academic Years</option>
            {academicYears.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>

          <select
            value={yearFilter}
            onChange={(e) => setYearFilter(e.target.value)}
            aria-label="Filter by year"
            className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">All Years (1–4)</option>
            {[1, 2, 3, 4].map((y) => (
              <option key={y} value={String(y)}>
                Year {y}
              </option>
            ))}
          </select>

          <select
            value={semesterFilter}
            onChange={(e) => setSemesterFilter(e.target.value)}
            aria-label="Filter by semester"
            className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">All Semesters</option>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
              <option key={s} value={String(s)}>
                Semester {s}
              </option>
            ))}
          </select>

          <select
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            aria-label="Filter by subject"
            className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">All Subjects</option>
            {subjectOptions.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>

          <select
            value={sessionalFilter}
            onChange={(e) => setSessionalFilter(e.target.value)}
            aria-label="Filter by sessional"
            className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">All Sessionals</option>
            <option value="CLA-1">Sessional I (CLA-1)</option>
            <option value="CLA-2">Sessional II (CLA-2)</option>
            <option value="CLA-3">Sessional III (CLA-3)</option>
          </select>
        </div>

        {/* Table / Empty state */}
        {scoped.length === 0 ? (
          <div className="glass-subsurface rounded-2xl py-16 px-6 text-center space-y-2.5">
            <div className="w-14 h-14 rounded-2xl icon-glass-peach mx-auto flex items-center justify-center">
              <Inbox className="w-6 h-6" />
            </div>
            <p className="text-sm font-semibold text-[#172554]">
              {mode === 'faculty'
                ? 'No question papers submitted yet.'
                : 'No submissions received yet.'}
            </p>
            <p className="text-xs text-[#64748B] max-w-md mx-auto">
              {mode === 'faculty'
                ? 'Complete and validate a question paper inside the Question Paper Builder to submit directly to the Sessional Committee.'
                : 'Submitted faculty sessional question papers and downloadable A4 PDFs will appear here as soon as faculty submit them.'}
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="glass-subsurface rounded-2xl py-12 px-6 text-center">
            <p className="text-sm font-semibold text-[#172554]">
              No submissions match your filters.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b hairline-divider text-[11px] font-semibold text-[#64748B]">
                  <th className="py-2.5 px-3">Subject</th>
                  <th className="py-2.5 px-3">Sessional</th>
                  <th className="py-2.5 px-3">Faculty</th>
                  <th className="py-2.5 px-3">Yr / Sem</th>
                  <th className="py-2.5 px-3 text-right">Marks / Ver</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Submitted At</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172554]/[0.07]">
                {filtered.map((sub) => {
                  const ctxKey = getContextKey(sub);
                  const latestVer = latestVersionByContext.get(ctxKey) ?? sub.version;
                  const totalVersions = versionCountByContext.get(ctxKey) ?? 1;
                  const isLatest = sub.version === latestVer;
                  const isReopened = sub.status === 'reopened';
                  const isHistorical = !isLatest;
                  const canAdminReopen =
                    mode === 'admin' &&
                    Boolean(onReopenSubmission) &&
                    isLatest &&
                    !isReopened;
                  const vSnap = getReconciledSubmissionReview(sub);

                  return (
                    <tr key={sub.id} className="hover:bg-white/45 transition-colors">
                      <td className="py-3 px-3 min-w-[210px]">
                        <p className="font-semibold text-[#172554]">
                          <span className="font-mono-num text-[#3975E8] mr-1.5">
                            {sub.subjectCode}
                          </span>
                          {sub.subjectName}
                        </p>
                        <p className="text-[11px] text-[#64748B] font-mono-num mt-0.5">
                          {sub.programme} · {sub.regulation} · {sub.academicYear}
                          {sub.batch ? ` · ${sub.batch}` : ''} · {sub.credits} Cr
                        </p>
                        {isReopened && sub.reopenNote && (
                          <p className="text-[11px] text-amber-800 mt-1 bg-amber-50/80 border border-amber-200/70 rounded-lg px-2 py-0.5 inline-block">
                            Correction note: {sub.reopenNote}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-3 font-medium text-[#172554] whitespace-nowrap">
                        {getSessionalLabel(sub.sessional)}
                      </td>
                      <td className="py-3 px-3 font-mono-num text-[#64748B] whitespace-nowrap">
                        @{sub.facultyUsername}
                      </td>
                      <td className="py-3 px-3 tabular-nums text-[#64748B] whitespace-nowrap">
                        Yr {sub.year} / Sem {sub.semester}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num whitespace-nowrap">
                        <span className="font-semibold text-[#172554]">{sub.maxMarks}M</span>
                        <span className="text-[#64748B]"> · v{sub.version}</span>
                        {totalVersions > 1 && (
                          <span
                            className="block text-[10px] text-[#64748B]"
                            title={`${totalVersions} preserved versions for this examination context`}
                          >
                            {totalVersions} versions
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="space-y-1">
                          {isReopened ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                              <RotateCcw className="w-3 h-3" /> Requires Correction
                            </span>
                          ) : isHistorical ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100/90 border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                              <History className="w-3 h-3" /> Preserved v{sub.version}
                            </span>
                          ) : sub.status === 'approved' ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                              <CheckCircle2 className="w-3 h-3" /> Approved
                            </span>
                          ) : sub.status === 'under_review' ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 border border-violet-200 px-2 py-0.5 text-[11px] font-semibold text-[#6344D4]">
                              <Eye className="w-3 h-3" /> Under Review
                            </span>
                          ) : sub.status === 'resubmitted' || sub.version > 1 ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-cyan-50 border border-cyan-200 px-2 py-0.5 text-[11px] font-semibold text-cyan-800">
                              <FileCheck2 className="w-3 h-3" /> Resubmitted
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 border border-blue-200 px-2 py-0.5 text-[11px] font-semibold text-[#1D5EC8]">
                              <FileCheck2 className="w-3 h-3" /> Submitted
                            </span>
                          )}
                          {sub.status === 'approved' && sub.approvalNote && (
                            <p className="text-[10px] text-emerald-700 max-w-[180px] truncate">
                              Note: {sub.approvalNote}
                            </p>
                          )}
                          {vSnap && (
                            <p className="text-[10px] font-mono-num text-[#64748B]">
                              Aligned {vSnap.alignedCount}/{vSnap.totalFilledSlots}
                              {vSnap.reviewRecommendedCount > 0
                                ? ` · Review ${vSnap.reviewRecommendedCount}`
                                : ''}
                              {vSnap.mismatchDetectedCount > 0
                                ? ` · Mismatch ${vSnap.mismatchDetectedCount}`
                                : ''}
                            </p>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono-num text-[11px] text-[#64748B] whitespace-nowrap">
                        {new Date(sub.submittedAt).toLocaleString()}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setViewing(sub)}
                            className="glass-btn rounded-xl px-2.5 py-1.5 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5 text-[#3975E8]" />
                            View PDF
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownload(sub)}
                            className="glass-btn-primary rounded-xl px-2.5 py-1.5 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenAndPrint(sub)}
                            aria-label={`Print ${sub.subjectCode} PDF`}
                            title="Print question paper"
                            className="glass-btn rounded-xl p-1.5 text-[#172554] cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                          </button>
                          {canAdminReopen && (
                            <button
                              type="button"
                              onClick={() => {
                                setReopeningTarget(sub);
                                setReopenNote('');
                              }}
                              title="Reopen this submitted paper so faculty can submit a corrected version"
                              className="glass-btn rounded-xl px-2.5 py-1.5 text-[11px] font-semibold text-amber-800 border-amber-200/80 bg-amber-50/75 hover:bg-amber-100/80 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Reopen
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
        )}
      </section>

      {/* Admin Reopen-for-Correction Confirmation Modal */}
      {reopeningTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-[#172554]/30 backdrop-blur-md"
            onClick={() => !reopeningBusy && setReopeningTarget(null)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Reopen Question Paper for Correction"
            className="relative z-10 glass-panel-strong rounded-3xl w-full max-w-lg p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-amber-50 border border-amber-200/80 flex items-center justify-center text-amber-700 shrink-0">
                  <RotateCcw className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-display text-base font-bold text-[#172554]">
                    Reopen for Correction
                  </h3>
                  <p className="text-xs text-[#64748B]">
                    {reopeningTarget.subjectCode} · {getSessionalLabel(reopeningTarget.sessional)} ·
                    @{reopeningTarget.facultyUsername}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={reopeningBusy}
                onClick={() => setReopeningTarget(null)}
                aria-label="Close modal"
                className="glass-btn rounded-xl p-1.5 text-[#64748B] hover:text-[#172554] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-2xl bg-blue-50/75 border border-blue-200/70 p-3.5 text-xs text-[#172554] space-y-1">
              <p className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-[#3975E8] shrink-0" />
                Version Preservation Guarantee
              </p>
              <p className="text-[#475569] leading-relaxed">
                Submitted version <strong>v{reopeningTarget.version}</strong> and its institutional
                A4 PDF remain permanently preserved for Sessional Committee inspection. Unlocking
                allows <strong>@{reopeningTarget.facultyUsername}</strong> to edit their draft and
                submit corrected version <strong>v{reopeningTarget.version + 1}</strong>.
              </p>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="reopen-correction-note"
                className="block text-xs font-semibold text-[#172554]"
              >
                Correction Instruction for Faculty (optional)
              </label>
              <textarea
                id="reopen-correction-note"
                rows={3}
                value={reopenNote}
                onChange={(e) => setReopenNote(e.target.value)}
                placeholder="e.g. Please review Section B CLO mapping and replace duplicate Unit II question."
                className="glass-input w-full rounded-2xl px-3.5 py-2.5 text-xs resize-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={reopeningBusy}
                onClick={() => setReopeningTarget(null)}
                className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={reopeningBusy}
                onClick={handleConfirmReopen}
                className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {reopeningBusy ? 'Reopening…' : 'Confirm Reopen'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Submitted Frozen PDF Viewer Modal */}
      {viewing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-5 print:static print:p-0">
          <div
            className="no-print fixed inset-0 bg-[#172554]/30 backdrop-blur-md"
            onClick={() => setViewing(null)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Submitted Question Paper PDF Preview"
            className="relative z-10 glass-panel-strong rounded-3xl w-full max-w-5xl max-h-[94vh] flex flex-col overflow-hidden print:max-h-none print:shadow-none print:border-none print:bg-white print:rounded-none"
          >
            <div className="no-print px-5 py-3.5 border-b hairline-divider flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-display text-sm sm:text-base font-bold text-[#172554] truncate">
                  {viewing.subjectCode} — {viewing.subjectName} (v{viewing.version})
                </h3>
                <p className="text-[11px] text-[#64748B] truncate tabular-nums">
                  {getSessionalLabel(viewing.sessional)}
                  {viewing.batch ? ` · ${viewing.batch}` : ''} · Submitted by @
                  {viewing.facultyUsername} on {new Date(viewing.submittedAt).toLocaleString()} ·
                  Frozen immutable snapshot
                  {(() => {
                    const viewingReview = getReconciledSubmissionReview(viewing);
                    return viewingReview
                      ? ` · Alignment: ${viewingReview.alignedCount}/${viewingReview.totalFilledSlots} aligned`
                      : '';
                  })()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewing(null)}
                aria-label="Close preview"
                className="glass-btn rounded-xl p-2 text-[#64748B] hover:text-[#172554] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 sm:p-5 print:p-0 print:overflow-visible">
              <InstitutionalPaperPreview
                draft={viewing.paperSnapshot}
                subject={viewing.subjectSnapshot}
                blueprintSummary={viewing.blueprintSnapshot}
                settings={settings}
                frozenPdfDataUrl={viewing.pdfDataUrl}
                frozenPdfFileName={viewing.pdfFileName}
                compactToolbar
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

