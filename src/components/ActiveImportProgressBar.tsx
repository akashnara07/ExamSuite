import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
  X,
} from 'lucide-react';
import { computeImportJobProgressFromQuestions } from '../services/alignmentService';
import { isImportJobActive } from '../services/importJobService';
import type { ImportJobRecord, QuestionRecord } from '../types/exam';

export interface ImportBannerNotification {
  id: string;
  jobId: string;
  variant: 'info' | 'success' | 'warning';
  title: string;
  message: string;
  createdAt: string;
}

interface ActiveImportProgressBarProps {
  importJobs: ImportJobRecord[];
  questions: QuestionRecord[];
  notifications: ImportBannerNotification[];
  onOpenJobDetail: (jobId: string) => void;
  onDismissNotification: (notificationId: string) => void;
}

export const ActiveImportProgressBar: React.FC<ActiveImportProgressBarProps> = ({
  importJobs,
  questions,
  notifications,
  onOpenJobDetail,
  onDismissNotification,
}) => {
  const activeJobs = importJobs.filter((job) => {
    const live =
      job.questionIds.length > 0
        ? computeImportJobProgressFromQuestions(job, questions)
        : null;
    const effectiveStatus = live ? live.verificationStatus : job.verificationStatus;
    return isImportJobActive({
      importStatus: job.importStatus,
      verificationStatus: effectiveStatus,
    });
  });

  if (activeJobs.length === 0 && notifications.length === 0) {
    return null;
  }

  return (
    <div className="no-print space-y-2.5" aria-live="polite">
      {/* Dismissible non-blocking import confirmation & completion notifications */}
      {notifications.map((note) => {
        const isSuccess = note.variant === 'success';
        const isWarning = note.variant === 'warning';
        return (
          <div
            key={note.id}
            className={`glass-panel rounded-2xl px-4 py-3 flex items-start justify-between gap-3 border ${
              isSuccess
                ? 'border-emerald-200/90 bg-emerald-50/75'
                : isWarning
                ? 'border-amber-200/90 bg-amber-50/75'
                : 'border-[#BFDBFE]/90 bg-[#EFF6FF]/80'
            }`}
          >
            <div className="flex items-start gap-2.5 min-w-0">
              {isSuccess ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : isWarning ? (
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              ) : (
                <Activity className="w-4 h-4 text-[#2563EB] shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <p className="text-xs font-bold text-[#172554] leading-snug">{note.title}</p>
                <p className="text-xs text-[#334155] mt-0.5 leading-relaxed">{note.message}</p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onOpenJobDetail(note.jobId)}
                className="glass-btn rounded-xl px-2.5 py-1.5 text-[11px] font-semibold text-[#172554] hover:text-[#3975E8] inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <span>View Details</span>
                <ArrowRight className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => onDismissNotification(note.id)}
                aria-label="Dismiss notification"
                className="p-1 rounded-lg text-[#64748B] hover:text-[#172554] hover:bg-white/60 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        );
      })}

      {/* Persistent non-blocking active verification progress indicator(s) — one independent card per job */}
      {activeJobs.map((job) => {
        const hasLoadedQuestions =
          job.questionIds.length > 0 &&
          job.questionIds.some((id) => questions.some((q) => q.id === id));
        const live = hasLoadedQuestions
          ? computeImportJobProgressFromQuestions(job, questions)
          : null;

        const total = live ? live.verificationTotal : job.verificationTotal;
        const verified = live ? live.verificationCompletedCount : job.verificationCompletedCount;
        const failed = live ? live.verificationFailedCount : job.verificationFailedCount;
        const inProgress = live
          ? live.verificationInProgressCount
          : job.verificationInProgressCount;
        const pending = live ? live.verificationPendingCount : job.verificationPendingCount;
        const processed = verified + failed;
        const progressPercent =
          total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;

        const isPendingOnly =
          (live ? live.verificationStatus : job.verificationStatus) === 'pending' &&
          inProgress === 0;

        return (
          <div
            key={job.id}
            role="button"
            tabIndex={0}
            onClick={() => onOpenJobDetail(job.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onOpenJobDetail(job.id);
              }
            }}
            className="glass-panel rounded-2xl px-4 py-3 border border-[#BFDBFE]/90 bg-white/75 hover:bg-white/90 transition-all cursor-pointer shadow-[0_8px_24px_-12px_rgba(57,117,232,0.28)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#E9F2FF] to-[#EDE9FE] border border-[#BFDBFE] flex items-center justify-center shrink-0">
                  {isPendingOnly ? (
                    <Clock className="w-4 h-4 text-[#2563EB]" />
                  ) : (
                    <Loader2 className="w-4 h-4 text-[#2563EB] animate-spin" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold text-[#172554]">
                      Question Import – Verification in Progress
                    </span>
                    <span className="text-[11px] font-mono-num text-[#3975E8] font-semibold bg-[#E9F2FF] border border-[#BFDBFE] rounded-full px-2 py-0.5">
                      {job.subjectCode} · Section {job.section}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#475569] truncate mt-0.5">
                    {job.subjectName} · Imported:{' '}
                    <strong className="font-mono-num text-[#172554]">{job.importedCount}</strong> ·
                    Verified:{' '}
                    <strong className="font-mono-num text-emerald-700">{verified}</strong> ·
                    Pending:{' '}
                    <strong className="font-mono-num text-[#2563EB]">
                      {pending + inProgress}
                    </strong>
                    {failed > 0 && (
                      <>
                        {' '}
                        · Failed:{' '}
                        <strong className="font-mono-num text-rose-700">{failed}</strong>
                      </>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div className="w-28 sm:w-36">
                  <div className="flex items-center justify-between text-[11px] font-mono-num text-[#475569] mb-1">
                    <span>
                      {processed}/{total}
                    </span>
                    <span className="font-bold text-[#172554]">{progressPercent}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-200/80 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#3975E8] to-[#7C3AED] transition-all duration-300"
                      style={{ width: `${Math.max(4, progressPercent)}%` }}
                    />
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#3975E8] whitespace-nowrap">
                  <span>Inspect</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
