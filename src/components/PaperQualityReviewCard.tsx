import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  MinusCircle,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { getVerificationStatusLabel } from '../services/verificationStatus';
import type {
  DisplayedVerificationStatus,
  PaperQualityReviewSummary,
} from '../types/exam';

interface PaperQualityReviewCardProps {
  review: PaperQualityReviewSummary;
  verifyingPaper: boolean;
  onVerifyAllUnchecked: () => void;
}

function overallBadgeStyle(status: DisplayedVerificationStatus): string {
  switch (status) {
    case 'verification_in_progress':
      return 'bg-[#E9F2FF] border-[#BFDBFE] text-[#2563EB]';
    case 'retained_by_faculty':
      return 'bg-indigo-50 border-indigo-200 text-indigo-700';
    case 'aligned':
      return 'bg-emerald-50 border-emerald-200 text-emerald-700';
    case 'review_recommended':
      return 'bg-amber-50 border-amber-200 text-amber-800';
    case 'mismatch_detected':
    case 'verification_failed':
      return 'bg-rose-50 border-rose-200 text-rose-700';
    default:
      return 'bg-slate-100 border-slate-200 text-slate-600';
  }
}

export const PaperQualityReviewCard: React.FC<PaperQualityReviewCardProps> = ({
  review,
  verifyingPaper,
  onVerifyAllUnchecked,
}) => {
  const [checksOpen, setChecksOpen] = useState(false);
  const overallStatus: DisplayedVerificationStatus = review.overallStatus ?? 'not_yet_verified';

  return (
    <div className="glass-panel rounded-3xl p-4 sm:p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="icon-glass-cyan w-8 h-8 rounded-xl flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="font-display text-sm font-bold text-[#172554] truncate">
              Paper Quality Review
            </h3>
            {review.totalFilledSlots > 0 && (
              <span
                className={`inline-flex items-center mt-0.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${overallBadgeStyle(
                  overallStatus
                )}`}
              >
                {getVerificationStatusLabel(overallStatus)}
              </span>
            )}
          </div>
        </div>
        {review.totalFilledSlots > 0 && (
          <button
            type="button"
            disabled={verifyingPaper}
            onClick={onVerifyAllUnchecked}
            title="Run AI curriculum alignment review on paper questions"
            className="glass-btn rounded-xl px-2.5 py-1 text-[11px] font-semibold text-[#3975E8] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${verifyingPaper ? 'animate-spin' : ''}`} />
            <span>{verifyingPaper ? 'Checking…' : 'Review'}</span>
          </button>
        )}
      </div>

      {/* Compact Key Metrics */}
      <div className="divide-y divide-[#172554]/8 text-xs">
        <div className="py-1.5 flex items-center justify-between">
          <span className="text-[#475569]">Questions Aligned</span>
          <span className="font-mono-num font-bold text-emerald-700">
            {review.alignedCount}
          </span>
        </div>
        {review.retainedWithJustificationCount > 0 && (
          <div className="py-1.5 flex items-center justify-between">
            <span className="text-[#475569]">Retained by Faculty</span>
            <span className="font-mono-num font-bold text-indigo-700">
              {review.retainedWithJustificationCount}
            </span>
          </div>
        )}
        <div className="py-1.5 flex items-center justify-between">
          <span className="text-[#475569]">Review Recommended</span>
          <span
            className={`font-mono-num font-bold ${
              review.reviewRecommendedCount > 0 ? 'text-amber-700' : 'text-[#64748B]'
            }`}
          >
            {review.reviewRecommendedCount}
          </span>
        </div>
        <div className="py-1.5 flex items-center justify-between">
          <span className="text-[#475569]">Mismatch Detected</span>
          <span
            className={`font-mono-num font-bold ${
              review.mismatchDetectedCount > 0 ? 'text-rose-700' : 'text-[#64748B]'
            }`}
          >
            {review.mismatchDetectedCount}
          </span>
        </div>
        {(review.verificationFailedCount ?? 0) > 0 && (
          <div className="py-1.5 flex items-center justify-between">
            <span className="text-[#475569]">Verification Failed</span>
            <span className="font-mono-num font-bold text-rose-700">
              {review.verificationFailedCount}
            </span>
          </div>
        )}
        <div className="py-1.5 flex items-center justify-between">
          <span className="text-[#475569]">Missing Mappings</span>
          <span
            className={`font-mono-num font-bold ${
              review.missingMappingsCount > 0 ? 'text-rose-700' : 'text-[#64748B]'
            }`}
          >
            {review.missingMappingsCount}
          </span>
        </div>
        <div className="py-1.5 flex items-center justify-between">
          <span className="text-[#475569]">Blueprint Deviations</span>
          <span
            className={`font-mono-num font-bold ${
              review.blueprintDeviationsCount > 0 ? 'text-amber-700' : 'text-emerald-700'
            }`}
          >
            {review.blueprintDeviationsCount}
          </span>
        </div>
      </div>

      {/* Expandable 7 Compact Check Indicators */}
      <div className="pt-1 border-t hairline-divider">
        <button
          type="button"
          onClick={() => setChecksOpen((prev) => !prev)}
          aria-expanded={checksOpen}
          className="w-full flex items-center justify-between text-[11px] font-semibold text-[#3975E8] hover:text-[#2563EB] py-1 cursor-pointer"
        >
          <span>Quality Check Indicators ({review.indicators.length})</span>
          {checksOpen ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" />
          )}
        </button>

        {checksOpen && (
          <div className="mt-2 space-y-1.5">
            {review.indicators.map((ind) => (
              <div
                key={ind.key}
                title={ind.detail}
                className="flex items-center justify-between gap-2 rounded-xl bg-white/70 border border-white px-2.5 py-1.5 text-[11px]"
              >
                <span className="text-[#172554] font-medium truncate">{ind.label}</span>
                {ind.status === 'aligned' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                ) : ind.status === 'review_recommended' ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                ) : ind.status === 'mismatch_detected' ? (
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                ) : ind.status === 'verification_failed' ? (
                  <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                ) : ind.status === 'not_configured' ? (
                  <MinusCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                ) : (
                  <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
