import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  MinusCircle,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  deriveDisplayedVerificationStatus,
  getVerificationStatusLabel,
  reconcileVerificationRecord,
} from '../services/verificationStatus';
import type { DisplayedVerificationStatus, QuestionVerificationRecord } from '../types/exam';

interface AlignmentStatusBadgeProps {
  verification?: QuestionVerificationRecord | null;
  verifying?: boolean;
  /** Opens the Alignment Details slide-over panel */
  onOpenDetails?: () => void;
  /** Optional trigger to run or retry verification (only used for failed / unverified states) */
  onRequestVerify?: () => void;
  compact?: boolean;
}

export const AlignmentStatusBadge: React.FC<AlignmentStatusBadgeProps> = ({
  verification,
  verifying = false,
  onOpenDetails,
  onRequestVerify,
  compact = false,
}) => {
  const reconciled = verification ? reconcileVerificationRecord(verification) : null;
  const displayedStatus: DisplayedVerificationStatus = verifying
    ? 'verification_in_progress'
    : deriveDisplayedVerificationStatus(reconciled);
  const label = getVerificationStatusLabel(displayedStatus, compact);

  if (displayedStatus === 'verification_pending') {
    if (onOpenDetails && reconciled) {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenDetails();
          }}
          title="Question is saved and queued for background Smart Question Alignment verification."
          className="inline-flex items-center gap-1 rounded-full bg-sky-50/95 hover:bg-sky-100/90 border border-sky-200 px-2.5 py-0.5 text-[11px] font-semibold text-sky-700 whitespace-nowrap transition-colors cursor-pointer"
        >
          <Clock className="w-3 h-3 shrink-0" />
          <span>{label}</span>
        </button>
      );
    }
    return (
      <span
        title="Question is saved and queued for background Smart Question Alignment verification."
        className="inline-flex items-center gap-1 rounded-full bg-sky-50/95 border border-sky-200 px-2.5 py-0.5 text-[11px] font-semibold text-sky-700 whitespace-nowrap"
      >
        <Clock className="w-3 h-3 shrink-0" />
        <span>{label}</span>
      </span>
    );
  }

  if (displayedStatus === 'verification_in_progress') {
    return (
      <span
        title="Smart Question Alignment Checker is verifying this question against official LOCF curriculum records"
        className="inline-flex items-center gap-1 rounded-full bg-[#E9F2FF] border border-[#BFDBFE] px-2.5 py-0.5 text-[11px] font-semibold text-[#2563EB] whitespace-nowrap"
      >
        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
        <span>{label}</span>
      </span>
    );
  }

  if (displayedStatus === 'retained_by_faculty') {
    const decision = reconciled?.facultyDecision;
    const tooltip = decision?.justification
      ? `Retained by Faculty (${decision.facultyId || decision.decidedBy}): ${decision.justification}`
      : 'Reviewed and retained by faculty with justification. Click to view original AI assessment and justification.';
    if (onOpenDetails && reconciled) {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenDetails();
          }}
          title={tooltip}
          className="inline-flex items-center gap-1 rounded-full bg-indigo-50/95 hover:bg-indigo-100/90 border border-indigo-200 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 whitespace-nowrap transition-colors cursor-pointer"
        >
          <ShieldCheck className="w-3 h-3 shrink-0" />
          <span>{label}</span>
        </button>
      );
    }
    return (
      <span
        title={tooltip}
        className="inline-flex items-center gap-1 rounded-full bg-indigo-50/95 border border-indigo-200 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 whitespace-nowrap"
      >
        <ShieldCheck className="w-3 h-3 shrink-0" />
        <span>{label}</span>
      </span>
    );
  }

  if (displayedStatus === 'aligned') {
    if (onOpenDetails && reconciled) {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenDetails();
          }}
          title={
            reconciled.summaryExplanation ||
            'All applicable curriculum alignment checks are aligned'
          }
          className="inline-flex items-center gap-1 rounded-full bg-emerald-50/95 hover:bg-emerald-100/90 border border-emerald-200 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 whitespace-nowrap transition-colors cursor-pointer"
        >
          <CheckCircle2 className="w-3 h-3 shrink-0" />
          <span>{label}</span>
        </button>
      );
    }
    return (
      <span
        title={
          reconciled?.summaryExplanation ||
          'All applicable curriculum alignment checks are aligned'
        }
        className="inline-flex items-center gap-1 rounded-full bg-emerald-50/95 border border-emerald-200 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 whitespace-nowrap"
      >
        <CheckCircle2 className="w-3 h-3 shrink-0" />
        <span>{label}</span>
      </span>
    );
  }

  if (displayedStatus === 'review_recommended') {
    if (onOpenDetails && reconciled) {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenDetails();
          }}
          title={reconciled.summaryExplanation || 'Click to inspect alignment review details'}
          className="inline-flex items-center gap-1 rounded-full bg-amber-50/95 hover:bg-amber-100/95 border border-amber-200/95 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 whitespace-nowrap transition-colors cursor-pointer"
        >
          <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
          <span>{label}</span>
        </button>
      );
    }
    return (
      <span
        title={reconciled?.summaryExplanation || 'Alignment review recommended'}
        className="inline-flex items-center gap-1 rounded-full bg-amber-50/95 border border-amber-200/95 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 whitespace-nowrap"
      >
        <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
        <span>{label}</span>
      </span>
    );
  }

  if (displayedStatus === 'mismatch_detected') {
    if (onOpenDetails && reconciled) {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenDetails();
          }}
          title={reconciled.summaryExplanation || 'Click to inspect curriculum mismatch details'}
          className="inline-flex items-center gap-1 rounded-full bg-rose-50/95 hover:bg-rose-100/95 border border-rose-200/95 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700 whitespace-nowrap transition-colors cursor-pointer"
        >
          <AlertCircle className="w-3 h-3 text-rose-600 shrink-0" />
          <span>{label}</span>
        </button>
      );
    }
    return (
      <span
        title={reconciled?.summaryExplanation || 'Curriculum mismatch detected'}
        className="inline-flex items-center gap-1 rounded-full bg-rose-50/95 border border-rose-200/95 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700 whitespace-nowrap"
      >
        <AlertCircle className="w-3 h-3 text-rose-600 shrink-0" />
        <span>{label}</span>
      </span>
    );
  }

  if (displayedStatus === 'verification_failed') {
    if (onRequestVerify) {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRequestVerify();
          }}
          title={
            reconciled?.unavailableReason ||
            reconciled?.summaryExplanation ||
            'Verification service failed. Click to retry.'
          }
          className="inline-flex items-center gap-1 rounded-full bg-rose-50/90 hover:bg-rose-100/90 border border-rose-200 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700 whitespace-nowrap transition-colors cursor-pointer"
        >
          <XCircle className="w-3 h-3 shrink-0" />
          <span>{label}</span>
        </button>
      );
    }
    return (
      <span
        title={
          reconciled?.unavailableReason ||
          reconciled?.summaryExplanation ||
          'Verification service failed'
        }
        className="inline-flex items-center gap-1 rounded-full bg-rose-50/90 border border-rose-200 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700 whitespace-nowrap"
      >
        <XCircle className="w-3 h-3 shrink-0" />
        <span>{label}</span>
      </span>
    );
  }

  if (displayedStatus === 'not_configured') {
    return (
      <span
        title={reconciled?.summaryExplanation || 'No applicable alignment checks configured'}
        className="inline-flex items-center gap-1 rounded-full bg-slate-100/90 border border-slate-200/90 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap"
      >
        <MinusCircle className="w-3 h-3 shrink-0" />
        <span>{label}</span>
      </span>
    );
  }

  if (onRequestVerify) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRequestVerify();
        }}
        title={
          reconciled?.summaryExplanation ||
          'Verification pending. Click to check alignment against official LOCF curriculum.'
        }
        className="inline-flex items-center gap-1 rounded-full bg-slate-100/90 hover:bg-slate-200/80 border border-slate-200/90 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap transition-colors cursor-pointer"
      >
        <Clock className="w-3 h-3 shrink-0" />
        <span>{label}</span>
      </button>
    );
  }

  return (
    <span
      title={reconciled?.summaryExplanation || 'Verification pending'}
      className="inline-flex items-center gap-1 rounded-full bg-slate-100/90 border border-slate-200/90 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap"
    >
      <Clock className="w-3 h-3 shrink-0" />
      <span>{label}</span>
    </span>
  );
};
