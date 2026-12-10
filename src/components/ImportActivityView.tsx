import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Clock,
  Eye,
  FileSpreadsheet,
  Filter,
  Loader2,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { unitLabel } from '../rules/pci2026';
import {
  computeImportJobProgressFromQuestions,
  createRetainedVerificationRecord,
  getDisplayedVerificationStatus,
} from '../services/alignmentService';
import { isImportJobActive } from '../services/importJobService';
import type {
  AuthUser,
  ImportJobRecord,
  ImportLifecycleStatus,
  ImportVerificationLifecycleStatus,
  QuestionRecord,
  Subject,
} from '../types/exam';
import { FormattedQuestionContent } from '../utils/richText';
import { AlignmentDetailsDrawer, type AlignmentDrawerTarget } from './AlignmentDetailsDrawer';
import { AlignmentStatusBadge } from './AlignmentStatusBadge';

type ImportActivityFilter =
  | 'all'
  | 'in_progress'
  | 'completed'
  | 'completed_with_errors'
  | 'failed';

interface ImportActivityViewProps {
  user: AuthUser;
  subjects: Subject[];
  questions: QuestionRecord[];
  importJobs: ImportJobRecord[];
  selectedJobId: string | null;
  onSelectJobId: (jobId: string | null) => void;
  onRetryFailedVerification: (job: ImportJobRecord) => Promise<void>;
  onSaveQuestion: (question: QuestionRecord) => Promise<void>;
  onOpenQuestionBankSubject: (subjectId: string) => void;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getImportStatusBadge(status: ImportLifecycleStatus) {
  switch (status) {
    case 'completed':
      return {
        label: 'Completed',
        cls: 'bg-emerald-50 border-emerald-200 text-emerald-700',
        Icon: CheckCircle2,
      };
    case 'completed_with_errors':
      return {
        label: 'Completed with Errors',
        cls: 'bg-amber-50 border-amber-200 text-amber-800',
        Icon: AlertTriangle,
      };
    case 'failed':
      return {
        label: 'Failed',
        cls: 'bg-rose-50 border-rose-200 text-rose-700',
        Icon: XCircle,
      };
    case 'importing':
    case 'validating':
    case 'uploading':
      return {
        label: status === 'importing' ? 'Importing…' : status === 'validating' ? 'Validating…' : 'Uploading…',
        cls: 'bg-sky-50 border-sky-200 text-sky-700',
        Icon: Loader2,
      };
    default:
      return {
        label: 'Ready',
        cls: 'bg-slate-100 border-slate-200 text-slate-700',
        Icon: Clock,
      };
  }
}

function getVerificationLifecycleBadge(status: ImportVerificationLifecycleStatus) {
  switch (status) {
    case 'pending':
      return {
        label: 'Verification Pending',
        cls: 'bg-sky-50 border-sky-200 text-sky-700',
        Icon: Clock,
        spin: false,
      };
    case 'in_progress':
      return {
        label: 'Verifying in Background',
        cls: 'bg-[#E9F2FF] border-[#BFDBFE] text-[#2563EB]',
        Icon: Loader2,
        spin: true,
      };
    case 'completed':
      return {
        label: 'Verified',
        cls: 'bg-emerald-50 border-emerald-200 text-emerald-700',
        Icon: CheckCircle2,
        spin: false,
      };
    case 'completed_with_warnings':
      return {
        label: 'Completed with Advisories',
        cls: 'bg-amber-50 border-amber-200 text-amber-800',
        Icon: AlertTriangle,
        spin: false,
      };
    case 'partially_completed':
      return {
        label: 'Partially Completed',
        cls: 'bg-amber-50 border-amber-200 text-amber-800',
        Icon: AlertCircle,
        spin: false,
      };
    case 'failed':
    default:
      return {
        label: 'Verification Failed',
        cls: 'bg-rose-50 border-rose-200 text-rose-700',
        Icon: XCircle,
        spin: false,
      };
  }
}

export const ImportActivityView: React.FC<ImportActivityViewProps> = ({
  user,
  subjects,
  questions,
  importJobs,
  selectedJobId,
  onSelectJobId,
  onRetryFailedVerification,
  onSaveQuestion,
  onOpenQuestionBankSubject,
}) => {
  const [filter, setFilter] = useState<ImportActivityFilter>('all');
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [retryFeedback, setRetryFeedback] = useState<string | null>(null);
  const [drawerQuestionId, setDrawerQuestionId] = useState<string | null>(null);

  const questionsById = useMemo(() => {
    const map = new Map<string, QuestionRecord>();
    for (const q of questions) {
      map.set(q.id, q);
    }
    return map;
  }, [questions]);

  const enrichedJobs = useMemo(() => {
    return [...importJobs]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((job) => {
        const jobQuestions = job.questionIds
          .map((id) => questionsById.get(id))
          .filter((q): q is QuestionRecord => Boolean(q));
        const live =
          jobQuestions.length > 0
            ? computeImportJobProgressFromQuestions(job, jobQuestions)
            : null;

        const verificationTotal = live ? live.verificationTotal : job.verificationTotal;
        const verificationCompletedCount = live
          ? live.verificationCompletedCount
          : job.verificationCompletedCount;
        const verificationInProgressCount = live
          ? live.verificationInProgressCount
          : job.verificationInProgressCount;
        const verificationPendingCount = live
          ? live.verificationPendingCount
          : job.verificationPendingCount;
        const verificationFailedCount = live
          ? live.verificationFailedCount
          : job.verificationFailedCount;
        const verificationStatus = live ? live.verificationStatus : job.verificationStatus;
        const summaryCounts = live
          ? live.summaryCounts
          : job.summaryCounts ?? {
              aligned: 0,
              reviewRecommended: 0,
              retainedByFaculty: 0,
              mismatchDetected: 0,
              notFullyVerified: 0,
              verificationFailed: 0,
              notConfigured: 0,
            };
        const processed = verificationCompletedCount + verificationFailedCount;
        const progressPercent =
          verificationTotal > 0
            ? Math.min(100, Math.round((processed / verificationTotal) * 100))
            : 100;

        return {
          job,
          jobQuestions,
          verificationTotal,
          verificationCompletedCount,
          verificationInProgressCount,
          verificationPendingCount,
          verificationFailedCount,
          verificationStatus,
          summaryCounts,
          progressPercent,
          active: isImportJobActive({
            importStatus: job.importStatus,
            verificationStatus,
          }),
        };
      });
  }, [importJobs, questionsById]);

  const selectedEntry = useMemo(
    () => (selectedJobId ? enrichedJobs.find((e) => e.job.id === selectedJobId) ?? null : null),
    [enrichedJobs, selectedJobId]
  );

  const filteredJobs = useMemo(() => {
    return enrichedJobs.filter((entry) => {
      if (filter === 'all') return true;
      if (filter === 'in_progress') return entry.active;
      if (filter === 'completed') {
        return (
          !entry.active &&
          entry.job.importStatus === 'completed' &&
          (entry.verificationStatus === 'completed' ||
            entry.verificationStatus === 'completed_with_warnings')
        );
      }
      if (filter === 'completed_with_errors') {
        return (
          entry.job.importStatus === 'completed_with_errors' ||
          entry.verificationStatus === 'partially_completed' ||
          entry.verificationFailedCount > 0 ||
          entry.job.invalidRows > 0
        );
      }
      if (filter === 'failed') {
        return entry.job.importStatus === 'failed' || entry.verificationStatus === 'failed';
      }
      return true;
    });
  }, [enrichedJobs, filter]);

  const filterCounts = useMemo(() => {
    return {
      all: enrichedJobs.length,
      in_progress: enrichedJobs.filter((e) => e.active).length,
      completed: enrichedJobs.filter(
        (e) =>
          !e.active &&
          e.job.importStatus === 'completed' &&
          (e.verificationStatus === 'completed' ||
            e.verificationStatus === 'completed_with_warnings')
      ).length,
      completed_with_errors: enrichedJobs.filter(
        (e) =>
          e.job.importStatus === 'completed_with_errors' ||
          e.verificationStatus === 'partially_completed' ||
          e.verificationFailedCount > 0 ||
          e.job.invalidRows > 0
      ).length,
      failed: enrichedJobs.filter(
        (e) => e.job.importStatus === 'failed' || e.verificationStatus === 'failed'
      ).length,
    };
  }, [enrichedJobs]);

  const handleRetryClick = async (job: ImportJobRecord) => {
    setRetryingJobId(job.id);
    setRetryFeedback(null);
    try {
      await onRetryFailedVerification(job);
      setRetryFeedback(
        'Background verification retry has been triggered for failed or pending questions. Existing verified questions remain untouched.'
      );
    } catch (err) {
      setRetryFeedback(
        err instanceof Error ? err.message : 'Unable to trigger verification retry right now.'
      );
    } finally {
      setRetryingJobId(null);
    }
  };

  // Job Detail View
  if (selectedEntry) {
    const {
      job,
      jobQuestions,
      verificationTotal,
      verificationCompletedCount,
      verificationInProgressCount,
      verificationPendingCount,
      verificationFailedCount,
      verificationStatus,
      summaryCounts,
      progressPercent,
    } = selectedEntry;

    const subject = subjects.find((s) => s.id === job.subjectId) ?? null;
    const importBadge = getImportStatusBadge(job.importStatus);
    const ImportIcon = importBadge.Icon;
    const verBadge = getVerificationLifecycleBadge(verificationStatus);
    const VerIcon = verBadge.Icon;

    const canRetry =
      !retryingJobId &&
      (verificationFailedCount > 0 ||
        verificationPendingCount > 0 ||
        verificationStatus === 'failed' ||
        verificationStatus === 'partially_completed');

    const drawerQuestion = drawerQuestionId ? questionsById.get(drawerQuestionId) ?? null : null;
    const drawerTarget: AlignmentDrawerTarget | null =
      drawerQuestion && drawerQuestion.verification
        ? {
            label: `Row ${drawerQuestion.importRowNumber ?? '—'} · Section ${drawerQuestion.section} · ${unitLabel(drawerQuestion.unitNumber)}`,
            text: drawerQuestion.text,
            formattedHtml: drawerQuestion.formattedHtml,
            marks: drawerQuestion.marks,
            unitNumber: drawerQuestion.unitNumber,
            topicId: drawerQuestion.topicId,
            topicTitle: drawerQuestion.topicTitle,
            slo: drawerQuestion.slo,
            cloId: drawerQuestion.cloId,
            cloCode: drawerQuestion.cloCode,
            assessmentLevel: drawerQuestion.assessmentLevel,
            verification: drawerQuestion.verification,
          }
        : null;

    const subjectQuestions = questions.filter((q) => q.subjectId === job.subjectId && !q.archived);

    return (
      <div className="space-y-4">
        {/* Top Action Bar */}
        <div className="glass-panel rounded-3xl p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <button
              type="button"
              onClick={() => {
                setDrawerQuestionId(null);
                setRetryFeedback(null);
                onSelectJobId(null);
              }}
              className="glass-btn rounded-xl p-2 text-[#172554] hover:text-[#3975E8] shrink-0 cursor-pointer"
              aria-label="Back to Import Activity"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-bold text-[#172554] truncate">
                  {job.subjectCode} – {job.subjectName}
                </h2>
                <span className="text-[11px] font-semibold rounded-full bg-[#E9F2FF] border border-[#BFDBFE] text-[#2563EB] px-2.5 py-0.5">
                  Section {job.section}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${importBadge.cls}`}
                >
                  <ImportIcon className="w-3 h-3" />
                  <span>Import: {importBadge.label}</span>
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${verBadge.cls}`}
                >
                  <VerIcon className={`w-3 h-3 ${verBadge.spin ? 'animate-spin' : ''}`} />
                  <span>{verBadge.label}</span>
                </span>
              </div>
              <p className="text-xs text-[#64748B] mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                <span className="font-mono-num">Job ID: {job.id}</span>
                <span>File: {job.fileName}</span>
                <span>Created: {formatDateTime(job.createdAt)}</span>
                {user.role === 'admin' && (
                  <span>
                    Faculty: {job.facultyName} ({job.facultyId})
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onOpenQuestionBankSubject(job.subjectId)}
              className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-[#172554] hover:text-[#3975E8] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Open Question Bank</span>
            </button>
            {canRetry && (
              <button
                type="button"
                onClick={() => void handleRetryClick(job)}
                disabled={retryingJobId === job.id}
                className="rounded-xl px-3.5 py-2 text-xs font-semibold text-white bg-gradient-to-r from-[#5274F2] to-[#7C3AED] hover:opacity-95 shadow-sm inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${retryingJobId === job.id ? 'animate-spin' : ''}`}
                />
                <span>Retry Failed Verification</span>
              </button>
            )}
          </div>
        </div>

        {retryFeedback && (
          <div className="glass-panel rounded-2xl px-4 py-3 border border-[#BFDBFE] bg-[#EFF6FF]/80 text-xs text-[#1E3A8A]">
            {retryFeedback}
          </div>
        )}

        {/* Section A & B: Import Summary + Live Verification Progress */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Import Summary */}
          <div className="glass-panel rounded-3xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-200/80 flex items-center justify-center">
                  <FileSpreadsheet className="w-4 h-4 text-indigo-600" />
                </div>
                <div>
                  <h3 className="font-display text-sm font-bold text-[#172554]">Import Summary</h3>
                  <p className="text-[11px] text-[#64748B]">
                    Excel rows parsed and saved to the Question Bank
                  </p>
                </div>
              </div>
              {job.importCompletedAt && (
                <span className="text-[11px] text-[#64748B] font-mono-num">
                  Saved {formatDateTime(job.importCompletedAt)}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-2xl bg-white/70 border border-white/80 p-3">
                <p className="text-[11px] text-[#64748B]">Total Rows</p>
                <p className="font-display text-xl font-bold text-[#172554] font-mono-num mt-0.5">
                  {job.totalRows}
                </p>
              </div>
              <div className="rounded-2xl bg-white/70 border border-white/80 p-3">
                <p className="text-[11px] text-[#64748B]">Valid Rows</p>
                <p className="font-display text-xl font-bold text-emerald-700 font-mono-num mt-0.5">
                  {job.validRows}
                </p>
              </div>
              <div className="rounded-2xl bg-white/70 border border-white/80 p-3">
                <p className="text-[11px] text-[#64748B]">Skipped / Invalid</p>
                <p className="font-display text-xl font-bold text-amber-700 font-mono-num mt-0.5">
                  {job.invalidRows}
                </p>
              </div>
              <div className="rounded-2xl bg-white/70 border border-white/80 p-3">
                <p className="text-[11px] text-[#64748B]">Imported Saved</p>
                <p className="font-display text-xl font-bold text-[#3975E8] font-mono-num mt-0.5">
                  {job.importedCount}
                </p>
              </div>
            </div>

            {(job.errors.length > 0 || job.warnings.length > 0) && (
              <div className="space-y-2 pt-1">
                {job.errors.length > 0 && (
                  <div className="rounded-2xl bg-rose-50/80 border border-rose-200/80 p-3 space-y-1">
                    <p className="text-[11px] font-bold text-rose-800">
                      Import Errors ({job.errors.length})
                    </p>
                    <ul className="text-[11px] text-rose-700 space-y-0.5 max-h-28 overflow-y-auto">
                      {job.errors.slice(0, 10).map((err, i) => (
                        <li key={i}>
                          {err.rowNumber ? `Row ${err.rowNumber}: ` : ''}
                          {err.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {job.warnings.length > 0 && (
                  <div className="rounded-2xl bg-amber-50/80 border border-amber-200/80 p-3 space-y-1">
                    <p className="text-[11px] font-bold text-amber-800">
                      Import Warnings ({job.warnings.length})
                    </p>
                    <ul className="text-[11px] text-amber-800 space-y-0.5 max-h-24 overflow-y-auto">
                      {job.warnings.slice(0, 8).map((w, i) => (
                        <li key={i}>
                          {w.rowNumber ? `Row ${w.rowNumber}: ` : ''}
                          {w.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Verification Progress */}
          <div className="glass-panel rounded-3xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-[#E9F2FF] border border-[#BFDBFE] flex items-center justify-center">
                  <Activity className="w-4 h-4 text-[#2563EB]" />
                </div>
                <div>
                  <h3 className="font-display text-sm font-bold text-[#172554]">
                    Smart Question Verification Progress
                  </h3>
                  <p className="text-[11px] text-[#64748B]">
                    Runs independently in the background; questions remain available in Question Bank
                  </p>
                </div>
              </div>
              <span className="font-display text-lg font-bold text-[#172554] font-mono-num">
                {progressPercent}%
              </span>
            </div>

            <div className="h-2.5 rounded-full bg-slate-200/80 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-500 ${
                  verificationStatus === 'failed'
                    ? 'bg-rose-500'
                    : verificationStatus === 'completed'
                    ? 'bg-emerald-500'
                    : 'bg-gradient-to-r from-[#3975E8] to-[#7C3AED]'
                }`}
                style={{ width: `${Math.max(verificationTotal === 0 ? 100 : 3, progressPercent)}%` }}
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              <div className="rounded-2xl bg-white/70 border border-white/80 p-2.5">
                <p className="text-[10px] text-[#64748B]">Total</p>
                <p className="font-display text-lg font-bold text-[#172554] font-mono-num">
                  {verificationTotal}
                </p>
              </div>
              <div className="rounded-2xl bg-white/70 border border-white/80 p-2.5">
                <p className="text-[10px] text-[#64748B]">Verified</p>
                <p className="font-display text-lg font-bold text-emerald-700 font-mono-num">
                  {verificationCompletedCount}
                </p>
              </div>
              <div className="rounded-2xl bg-white/70 border border-white/80 p-2.5">
                <p className="text-[10px] text-[#64748B]">In Progress</p>
                <p className="font-display text-lg font-bold text-[#2563EB] font-mono-num">
                  {verificationInProgressCount}
                </p>
              </div>
              <div className="rounded-2xl bg-white/70 border border-white/80 p-2.5">
                <p className="text-[10px] text-[#64748B]">Pending</p>
                <p className="font-display text-lg font-bold text-sky-700 font-mono-num">
                  {verificationPendingCount}
                </p>
              </div>
              <div className="rounded-2xl bg-white/70 border border-white/80 p-2.5">
                <p className="text-[10px] text-[#64748B]">Failed</p>
                <p className="font-display text-lg font-bold text-rose-700 font-mono-num">
                  {verificationFailedCount}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
              <span>
                Last updated:{' '}
                <strong className="font-mono-num text-[#334155]">
                  {formatDateTime(job.lastHeartbeatAt || job.updatedAt)}
                </strong>
              </span>
              {job.verificationCompletedAt && (
                <span>
                  Completed:{' '}
                  <strong className="font-mono-num text-emerald-700">
                    {formatDateTime(job.verificationCompletedAt)}
                  </strong>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Section C: Authoritative Final Verification Summary */}
        <div className="glass-panel rounded-3xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-sm font-bold text-[#172554]">
              Verification Outcome Summary
            </h3>
            <span className="text-[11px] text-[#64748B]">
              Derived live from actual Question Bank verification records
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <div className="rounded-2xl bg-emerald-50/75 border border-emerald-200/80 p-3">
              <p className="text-[11px] text-emerald-800 font-medium">Aligned</p>
              <p className="font-display text-xl font-bold text-emerald-700 font-mono-num mt-0.5">
                {summaryCounts.aligned}
              </p>
            </div>
            <div className="rounded-2xl bg-amber-50/75 border border-amber-200/80 p-3">
              <p className="text-[11px] text-amber-800 font-medium">Review Recommended</p>
              <p className="font-display text-xl font-bold text-amber-800 font-mono-num mt-0.5">
                {summaryCounts.reviewRecommended}
              </p>
            </div>
            <div className="rounded-2xl bg-indigo-50/75 border border-indigo-200/80 p-3">
              <p className="text-[11px] text-indigo-800 font-medium">Retained by Faculty</p>
              <p className="font-display text-xl font-bold text-indigo-700 font-mono-num mt-0.5">
                {summaryCounts.retainedByFaculty}
              </p>
            </div>
            <div className="rounded-2xl bg-rose-50/75 border border-rose-200/80 p-3">
              <p className="text-[11px] text-rose-800 font-medium">Mismatch Detected</p>
              <p className="font-display text-xl font-bold text-rose-700 font-mono-num mt-0.5">
                {summaryCounts.mismatchDetected}
              </p>
            </div>
            <div className="rounded-2xl bg-slate-50/90 border border-slate-200/90 p-3">
              <p className="text-[11px] text-slate-700 font-medium">Not Fully Verified</p>
              <p className="font-display text-xl font-bold text-slate-700 font-mono-num mt-0.5">
                {summaryCounts.notFullyVerified}
              </p>
            </div>
            <div className="rounded-2xl bg-rose-50/60 border border-rose-200/70 p-3">
              <p className="text-[11px] text-rose-800 font-medium">Verification Failed</p>
              <p className="font-display text-xl font-bold text-rose-700 font-mono-num mt-0.5">
                {summaryCounts.verificationFailed}
              </p>
            </div>
          </div>
        </div>

        {/* Section D: Question-wise Verification Results */}
        <div className="glass-panel rounded-3xl overflow-hidden">
          <div className="px-5 py-4 border-b border-white/60 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-bold text-[#172554]">
                Question-wise Verification Results ({jobQuestions.length})
              </h3>
              <p className="text-[11px] text-[#64748B]">
                Click any verified question to open full Smart Question Alignment details or retain
                with justification.
              </p>
            </div>
          </div>

          {jobQuestions.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#64748B]">
              No imported question records found for this job.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/70 bg-white/40 text-[11px] font-semibold text-[#64748B] uppercase tracking-wider">
                    <th className="py-3 px-4 w-16">Row</th>
                    <th className="py-3 px-4">Question & Curriculum Mapping</th>
                    <th className="py-3 px-4 w-44">Alignment Status</th>
                    <th className="py-3 px-4 w-64">Summary</th>
                    <th className="py-3 px-4 w-28 text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/50 text-xs">
                  {jobQuestions.map((q) => {
                    const displayed = getDisplayedVerificationStatus(q.verification);
                    const hasDetails =
                      Boolean(q.verification) &&
                      displayed !== 'verification_pending' &&
                      displayed !== 'verification_in_progress';
                    return (
                      <tr key={q.id} className="hover:bg-white/50 transition-colors">
                        <td className="py-3.5 px-4 font-mono-num text-[#64748B] align-top">
                          {q.importRowNumber ?? '—'}
                        </td>
                        <td className="py-3.5 px-4 align-top max-w-md">
                          <div className="text-[#172554] font-medium line-clamp-2 leading-relaxed">
                            <FormattedQuestionContent
                              text={q.text}
                              formattedHtml={q.formattedHtml}
                            />
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[11px] text-[#64748B]">
                            <span className="rounded-md bg-white/80 border border-slate-200/80 px-1.5 py-0.5 font-medium text-[#334155]">
                              {unitLabel(q.unitNumber)}
                            </span>
                            {q.topicTitle && (
                              <span className="truncate max-w-[220px]" title={q.topicTitle}>
                                {q.topicTitle}
                              </span>
                            )}
                            <span className="rounded-md bg-indigo-50/80 border border-indigo-200/70 px-1.5 py-0.5 font-mono-num text-indigo-700 font-semibold">
                              {q.assessmentLevel}
                            </span>
                            {q.cloCode && (
                              <span className="rounded-md bg-sky-50/80 border border-sky-200/70 px-1.5 py-0.5 font-mono-num text-sky-700 font-semibold">
                                {q.cloCode}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 align-top">
                          <AlignmentStatusBadge
                            verification={q.verification}
                            onOpenDetails={
                              hasDetails ? () => setDrawerQuestionId(q.id) : undefined
                            }
                          />
                        </td>
                        <td className="py-3.5 px-4 align-top text-[11px] text-[#475569] leading-relaxed">
                          {q.verification?.summaryExplanation ||
                            'Queued for Smart Question Alignment verification.'}
                        </td>
                        <td className="py-3.5 px-4 align-top text-right">
                          {hasDetails && subject ? (
                            <button
                              type="button"
                              onClick={() => setDrawerQuestionId(q.id)}
                              className="glass-btn rounded-xl px-2.5 py-1.5 text-[11px] font-semibold text-[#172554] hover:text-[#3975E8] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Eye className="w-3 h-3" />
                              <span>Inspect</span>
                            </button>
                          ) : (
                            <span className="text-[11px] text-[#94A3B8]">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Reuse existing Smart Question Alignment Details Drawer */}
        {drawerQuestion && drawerTarget && subject && (
          <AlignmentDetailsDrawer
            target={drawerTarget}
            subject={subject}
            allSubjectQuestions={subjectQuestions}
            canEdit={
              user.role === 'admin' ||
              drawerQuestion.createdByUid === user.id ||
              drawerQuestion.createdBy === user.username
            }
            onReviewMapping={() => {
              setDrawerQuestionId(null);
              onOpenQuestionBankSubject(job.subjectId);
            }}
            onEditQuestion={() => {
              setDrawerQuestionId(null);
              onOpenQuestionBankSubject(job.subjectId);
            }}
            onRetainWithJustification={async (justification) => {
              if (!drawerQuestion.verification) return;
              const updatedVer = createRetainedVerificationRecord(drawerQuestion.verification, {
                justification,
                decidedBy: user.displayName || user.username,
                facultyId: user.facultyCode || user.username,
                decidedByUid: user.id,
              });
              await onSaveQuestion({
                ...drawerQuestion,
                verification: updatedVer,
                updatedAt: new Date().toISOString(),
              });
            }}
            onClose={() => setDrawerQuestionId(null)}
          />
        )}
      </div>
    );
  }

  // Import Activity List View
  return (
    <div className="space-y-4">
      {/* Filter Toolbar */}
      <div className="glass-panel rounded-3xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Filter className="w-4 h-4 text-[#64748B]" />
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'in_progress', label: 'In Progress' },
                { id: 'completed', label: 'Completed' },
                { id: 'completed_with_errors', label: 'Completed with Errors' },
                { id: 'failed', label: 'Failed' },
              ] as const
            ).map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer inline-flex items-center gap-1.5 ${
                    active
                      ? 'bg-gradient-to-r from-[#5274F2] to-[#7C3AED] text-white shadow-sm'
                      : 'bg-white/65 hover:bg-white text-[#475569] border border-white/80'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`font-mono-num text-[11px] ${
                      active ? 'text-white/90' : 'text-[#64748B]'
                    }`}
                  >
                    {filterCounts[tab.id]}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        <p className="text-[11px] text-[#64748B]">
          Persistent across navigation, browser refresh, and devices
        </p>
      </div>

      {/* Job Table / Empty State */}
      <div className="glass-panel rounded-3xl overflow-hidden">
        {filteredJobs.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-[#E9F2FF] border border-[#BFDBFE] flex items-center justify-center mx-auto">
              <FileSpreadsheet className="w-6 h-6 text-[#3975E8]" />
            </div>
            <h3 className="font-display text-base font-bold text-[#172554]">
              {enrichedJobs.length === 0
                ? 'No Excel Question Imports Yet'
                : 'No Import Jobs Match This Filter'}
            </h3>
            <p className="text-xs text-[#64748B] max-w-md mx-auto">
              {enrichedJobs.length === 0
                ? 'When you import questions via Excel from any Question Bank section, each import job and its background Smart Question Alignment verification progress will appear here.'
                : 'Try switching to "All" to view your full Excel question import history.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200/70 bg-white/40 text-[11px] font-semibold text-[#64748B] uppercase tracking-wider">
                  <th className="py-3 px-4">Import Job & File</th>
                  <th className="py-3 px-4">Subject & Section</th>
                  {user.role === 'admin' && <th className="py-3 px-4">Faculty</th>}
                  <th className="py-3 px-4">Date & Time</th>
                  <th className="py-3 px-4 text-center">Imported</th>
                  <th className="py-3 px-4">Import Status</th>
                  <th className="py-3 px-4">Verification Progress</th>
                  <th className="py-3 px-4">Outcome Summary</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 text-xs">
                {filteredJobs.map((entry) => {
                  const {
                    job,
                    verificationTotal,
                    verificationCompletedCount,
                    verificationFailedCount,
                    verificationStatus,
                    summaryCounts,
                    progressPercent,
                  } = entry;
                  const importBadge = getImportStatusBadge(job.importStatus);
                  const ImportIcon = importBadge.Icon;
                  const verBadge = getVerificationLifecycleBadge(verificationStatus);
                  const VerIcon = verBadge.Icon;
                  const processed = verificationCompletedCount + verificationFailedCount;

                  return (
                    <tr
                      key={job.id}
                      onClick={() => onSelectJobId(job.id)}
                      className="hover:bg-white/60 transition-colors cursor-pointer"
                    >
                      <td className="py-3.5 px-4 align-top">
                        <p className="font-mono-num text-[11px] font-semibold text-[#172554]">
                          {job.id}
                        </p>
                        <p
                          className="text-[11px] text-[#64748B] truncate max-w-[180px] mt-0.5"
                          title={job.fileName}
                        >
                          {job.fileName}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 align-top">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono-num font-bold text-[#172554]">
                            {job.subjectCode}
                          </span>
                          <span className="text-[10px] font-semibold rounded-full bg-[#E9F2FF] border border-[#BFDBFE] text-[#2563EB] px-2 py-0.5">
                            Sec {job.section}
                          </span>
                        </div>
                        <p
                          className="text-[11px] text-[#475569] truncate max-w-[200px] mt-0.5"
                          title={job.subjectName}
                        >
                          {job.subjectName}
                        </p>
                      </td>
                      {user.role === 'admin' && (
                        <td className="py-3.5 px-4 align-top">
                          <p className="font-medium text-[#172554]">{job.facultyName}</p>
                          <p className="font-mono-num text-[11px] text-[#64748B]">
                            {job.facultyId}
                          </p>
                        </td>
                      )}
                      <td className="py-3.5 px-4 align-top whitespace-nowrap font-mono-num text-[11px] text-[#475569]">
                        {formatDateTime(job.createdAt)}
                      </td>
                      <td className="py-3.5 px-4 align-top text-center">
                        <span className="font-display font-bold text-sm text-[#172554] font-mono-num">
                          {job.importedCount}
                        </span>
                        {job.invalidRows > 0 && (
                          <p className="text-[10px] text-amber-700 font-mono-num">
                            {job.invalidRows} skipped
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4 align-top">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap ${importBadge.cls}`}
                        >
                          <ImportIcon className="w-3 h-3" />
                          <span>{importBadge.label}</span>
                        </span>
                      </td>
                      <td className="py-3.5 px-4 align-top min-w-[160px]">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap ${verBadge.cls}`}
                        >
                          <VerIcon
                            className={`w-3 h-3 ${verBadge.spin ? 'animate-spin' : ''}`}
                          />
                          <span>{verBadge.label}</span>
                        </span>
                        <div className="mt-1.5 flex items-center gap-2">
                          <div className="flex-1 h-1.5 rounded-full bg-slate-200/80 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                verificationStatus === 'failed'
                                  ? 'bg-rose-500'
                                  : verificationStatus === 'completed'
                                  ? 'bg-emerald-500'
                                  : 'bg-gradient-to-r from-[#3975E8] to-[#7C3AED]'
                              }`}
                              style={{ width: `${Math.max(4, progressPercent)}%` }}
                            />
                          </div>
                          <span className="text-[10px] font-mono-num text-[#475569] shrink-0">
                            {processed}/{verificationTotal}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 align-top">
                        <div className="flex flex-wrap gap-1 text-[10px] font-mono-num">
                          {summaryCounts.aligned > 0 && (
                            <span className="rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 px-1.5 py-0.5 font-semibold">
                              {summaryCounts.aligned} Aligned
                            </span>
                          )}
                          {summaryCounts.reviewRecommended > 0 && (
                            <span className="rounded-md bg-amber-50 border border-amber-200 text-amber-800 px-1.5 py-0.5 font-semibold">
                              {summaryCounts.reviewRecommended} Review
                            </span>
                          )}
                          {summaryCounts.retainedByFaculty > 0 && (
                            <span className="rounded-md bg-indigo-50 border border-indigo-200 text-indigo-700 px-1.5 py-0.5 font-semibold inline-flex items-center gap-0.5">
                              <ShieldCheck className="w-2.5 h-2.5" />
                              {summaryCounts.retainedByFaculty} Retained
                            </span>
                          )}
                          {summaryCounts.mismatchDetected > 0 && (
                            <span className="rounded-md bg-rose-50 border border-rose-200 text-rose-700 px-1.5 py-0.5 font-semibold">
                              {summaryCounts.mismatchDetected} Mismatch
                            </span>
                          )}
                          {summaryCounts.verificationFailed > 0 && (
                            <span className="rounded-md bg-rose-50 border border-rose-200 text-rose-700 px-1.5 py-0.5 font-semibold">
                              {summaryCounts.verificationFailed} Failed
                            </span>
                          )}
                          {summaryCounts.aligned === 0 &&
                            summaryCounts.reviewRecommended === 0 &&
                            summaryCounts.retainedByFaculty === 0 &&
                            summaryCounts.mismatchDetected === 0 &&
                            summaryCounts.verificationFailed === 0 && (
                              <span className="text-[#94A3B8]">
                                {entry.active ? 'Checking…' : '—'}
                              </span>
                            )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 align-top text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectJobId(job.id);
                          }}
                          className="glass-btn rounded-xl px-3 py-1.5 text-[11px] font-semibold text-[#172554] hover:text-[#3975E8] whitespace-nowrap cursor-pointer"
                        >
                          View Details
                        </button>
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
  );
};
