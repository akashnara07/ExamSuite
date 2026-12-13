import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Send,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  formatContextLabel,
  type AllocationPublishValidationResult,
  type ResolvedAllocationContext,
  type SubjectAllocationBoardState,
} from '../services/allocationLogic';

interface AllocationReviewPublishModalProps {
  context: ResolvedAllocationContext;
  boardState: SubjectAllocationBoardState;
  validation: AllocationPublishValidationResult;
  onConfirmPublish: (notes: string) => Promise<void>;
  onSelectSubjectForFix: (subjectId: string) => void;
  onClose: () => void;
}

const STATUS_LABEL: Record<string, { label: string; className: string }> = {
  published: { label: 'Published', className: 'text-emerald-700' },
  allocated: { label: 'Allocated', className: 'text-sky-700' },
  draft: { label: 'Draft', className: 'text-amber-700' },
  not_allocated: { label: 'Not Allocated', className: 'text-rose-700' },
};

export const AllocationReviewPublishModal: React.FC<AllocationReviewPublishModalProps> = ({
  context,
  boardState,
  validation,
  onConfirmPublish,
  onSelectSubjectForFix,
  onClose,
}) => {
  const [notes, setNotes] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);

  const { eligibleRows, summary } = boardState;

  const handlePublish = async () => {
    if (!validation.valid || publishing) return;
    setPublishing(true);
    setPublishError(null);
    try {
      await onConfirmPublish(notes.trim());
      onClose();
    } catch (err) {
      setPublishError(
        err instanceof Error
          ? err.message
          : 'Unable to publish allocations. Your draft has been preserved.'
      );
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Review and Publish Faculty Subject Allotments"
    >
      <div className="glass-panel-strong rounded-3xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl border border-white/80">
        {/* Header */}
        <div className="px-6 py-5 border-b border-slate-200/70 bg-white/60 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-700 uppercase tracking-wider">
              <ShieldCheck className="w-4 h-4" />
              <span>Consolidated Allocation Review</span>
            </div>
            <h2 className="mt-1 text-lg font-bold text-[#172554]">
              Review &amp; Publish Subject Allocations
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">{formatContextLabel(context)}</p>
          </div>
          <button
            type="button"
            disabled={publishing}
            onClick={onClose}
            className="p-1.5 rounded-xl hover:bg-slate-200/60 text-slate-500 cursor-pointer disabled:opacity-40"
            aria-label="Close review modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {/* Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="glass-subsurface rounded-2xl p-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Total Eligible Subjects
              </p>
              <p className="mt-1 text-2xl font-bold text-[#172554] tabular-nums">
                {summary.totalEligible}
              </p>
            </div>
            <div className="glass-subsurface rounded-2xl p-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Allocated Subjects
              </p>
              <p className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">
                {summary.assignedCount}
              </p>
            </div>
            <div className="glass-subsurface rounded-2xl p-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Unallocated Subjects
              </p>
              <p
                className={`mt-1 text-2xl font-bold tabular-nums ${
                  summary.unallocatedCount > 0 ? 'text-rose-700' : 'text-slate-700'
                }`}
              >
                {summary.unallocatedCount}
              </p>
            </div>
            <div className="glass-subsurface rounded-2xl p-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Draft Allocations
              </p>
              <p className="mt-1 text-2xl font-bold text-amber-700 tabular-nums">
                {summary.draftCount}
              </p>
            </div>
          </div>

          {/* Validation Blockers */}
          {!validation.valid && (
            <div className="rounded-2xl p-4 bg-rose-50/90 border border-rose-200/90 space-y-2 text-xs text-rose-950">
              <div className="flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">
                    Publication Blocked — {validation.issues.length} Issue
                    {validation.issues.length === 1 ? '' : 's'} Must Be Resolved First
                  </p>
                  <p className="text-rose-800 mt-0.5">
                    Every eligible Active Theory subject in this semester must have one active
                    primary faculty member before publishing to the Faculty Portal.
                  </p>
                </div>
              </div>
              <ul className="space-y-1 pl-6 list-disc text-rose-900 max-h-32 overflow-y-auto">
                {validation.issues.map((issue, idx) => (
                  <li key={`${issue.subjectId}-${idx}`}>
                    <span className="font-mono font-bold">{issue.subjectCode}</span> —{' '}
                    {issue.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Live Server Publish Failure Notice */}
          {publishError && (
            <div className="rounded-2xl p-4 bg-rose-50 border border-rose-300 text-xs text-rose-950 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">Publication Failed — Draft Preserved</p>
                <p className="break-words">{publishError}</p>
              </div>
            </div>
          )}

          {/* Consolidated Subject Review Table */}
          <div className="rounded-2xl border border-slate-200/80 bg-white/75 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200/80 bg-slate-50/80 text-slate-500 uppercase tracking-wider">
                  <th className="py-2.5 px-4 font-semibold">Subject Code</th>
                  <th className="py-2.5 px-4 font-semibold">Subject Name</th>
                  <th className="py-2.5 px-4 font-semibold">Assigned Faculty</th>
                  <th className="py-2.5 px-4 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60">
                {eligibleRows.map((row) => {
                  const statusMeta = STATUS_LABEL[row.status] || STATUS_LABEL.not_allocated;
                  const isMissing = row.status === 'not_allocated' || row.hasInactiveFacultyWarning;
                  return (
                    <tr
                      key={row.subject.id}
                      className={isMissing ? 'bg-rose-50/60' : 'hover:bg-slate-50/60'}
                    >
                      <td className="py-2.5 px-4 font-mono font-bold text-[#1e3a8a] whitespace-nowrap">
                        {row.subject.code}
                      </td>
                      <td className="py-2.5 px-4 text-slate-900 font-medium">
                        {row.subject.name}
                      </td>
                      <td className="py-2.5 px-4">
                        {row.assignedDisplayName ? (
                          <div>
                            <span className="font-semibold text-slate-900">
                              {row.assignedDisplayName}
                            </span>
                            {row.assignedFacultyCode && (
                              <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                                ({row.assignedFacultyCode})
                              </span>
                            )}
                            {row.assignedDepartment && (
                              <p className="text-[11px] text-slate-500">{row.assignedDepartment}</p>
                            )}
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onSelectSubjectForFix(row.subject.id);
                            }}
                            className="text-rose-700 font-semibold hover:underline cursor-pointer"
                          >
                            Unassigned — click to assign
                          </button>
                        )}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span className={`font-semibold ${statusMeta.className}`}>
                          {statusMeta.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Optional Release Note */}
          {validation.valid && (
            <div className="space-y-1.5">
              <label
                htmlFor="allocation-publish-notes"
                className="text-xs font-semibold text-slate-700"
              >
                Publication Note (Optional — recorded in Allocation History)
              </label>
              <input
                id="allocation-publish-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={publishing}
                placeholder="e.g., Approved by Sessional Committee for AY 2026-2027"
                className="glass-input w-full rounded-xl px-3.5 py-2 text-xs"
              />
            </div>
          )}

          {validation.valid && (
            <div className="rounded-2xl px-4 py-3 bg-emerald-50/75 border border-emerald-200/80 text-xs text-emerald-950 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <p>
                Publishing writes all{' '}
                <strong className="tabular-nums">{summary.totalEligible}</strong> subject
                allocation(s) to Firestore, verifies each record via server readback, records an
                immutable Allocation History snapshot, and updates Faculty Portal subject visibility
                immediately.
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200/70 bg-white/60 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={publishing}
            onClick={onClose}
            className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
          >
            Back to Subjects
          </button>
          <button
            type="button"
            disabled={!validation.valid || publishing}
            onClick={() => void handlePublish()}
            className="glass-btn-primary px-5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {publishing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>{publishing ? 'Publishing & Verifying…' : 'Confirm & Publish Allocations'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
