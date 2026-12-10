import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Edit3,
  FlaskConical,
  GraduationCap,
  History,
  Layers,
  Loader2,
  MinusCircle,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { ASSESSMENT_LEVELS, unitLabel } from '../rules/pci2026';
import {
  deriveDisplayedVerificationStatus,
  getDuplicateCheckStatus,
  getFacultyDecisionLabel,
  isActiveFacultyRetention,
  reconcileVerificationRecord,
} from '../services/verificationStatus';
import type {
  AssessmentLevel,
  DisplayedVerificationStatus,
  IndividualCheckStatus,
  QuestionRecord,
  QuestionVerificationRecord,
  Subject,
  UnitNumber,
  VerificationStatus,
} from '../types/exam';
import { FormattedQuestionContent } from '../utils/richText';

export interface AlignmentDrawerTarget {
  label?: string; // e.g., "Q1" or "Section B · Unit II"
  text: string;
  formattedHtml?: string;
  marks: number;
  unitNumber: UnitNumber;
  topicId?: string;
  topicTitle?: string;
  slo?: string;
  cloId?: string;
  cloCode?: string;
  assessmentLevel: AssessmentLevel;
  verification: QuestionVerificationRecord;
}

interface AlignmentDetailsDrawerProps {
  target: AlignmentDrawerTarget;
  subject: Subject;
  allSubjectQuestions?: QuestionRecord[];
  canEdit?: boolean;
  onReviewMapping: () => void;
  onEditQuestion: () => void;
  onRetainWithJustification: (justification: string) => Promise<void> | void;
  onClose: () => void;
}

function statusPill(
  status: DisplayedVerificationStatus | VerificationStatus | IndividualCheckStatus
) {
  if (status === 'verification_in_progress') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-[#E9F2FF] border border-[#BFDBFE] px-2 py-0.5 text-[10px] font-bold text-[#2563EB]">
        <Loader2 className="w-3 h-3 animate-spin" />
        Verification in Progress
      </span>
    );
  }
  if (status === 'retained_by_faculty') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
        <ShieldCheck className="w-3 h-3" />
        Retained by Faculty
      </span>
    );
  }
  if (status === 'aligned') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
        <CheckCircle2 className="w-3 h-3" />
        Aligned
      </span>
    );
  }
  if (status === 'review_recommended') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800">
        <AlertTriangle className="w-3 h-3" />
        Review Recommended
      </span>
    );
  }
  if (status === 'mismatch_detected') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-200 px-2 py-0.5 text-[10px] font-bold text-rose-700">
        <AlertCircle className="w-3 h-3" />
        Mismatch Detected
      </span>
    );
  }
  if (status === 'verification_failed') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-200 px-2 py-0.5 text-[10px] font-bold text-rose-700">
        <XCircle className="w-3 h-3" />
        Verification Failed
      </span>
    );
  }
  if (status === 'not_fully_verified') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
        <Clock className="w-3 h-3" />
        Not Fully Verified
      </span>
    );
  }
  if (status === 'not_configured') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
        <MinusCircle className="w-3 h-3" />
        Not Configured
      </span>
    );
  }
  if (status === 'not_applicable') {
    return (
      <span className="inline-flex items-center rounded-full bg-slate-100 border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
        Not Applicable
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
      <Clock className="w-3 h-3" />
      Not Yet Verified
    </span>
  );
}

export const AlignmentDetailsDrawer: React.FC<AlignmentDetailsDrawerProps> = ({
  target,
  subject,
  allSubjectQuestions = [],
  canEdit = true,
  onReviewMapping,
  onEditQuestion,
  onRetainWithJustification,
  onClose,
}) => {
  const verification = reconcileVerificationRecord(target.verification);
  const displayedStatus = deriveDisplayedVerificationStatus(verification);
  const isRetained = isActiveFacultyRetention(verification);
  const historyEntries = verification.history ?? [];

  const [showJustificationForm, setShowJustificationForm] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [justificationText, setJustificationText] = useState(
    verification.facultyDecision?.justification ?? ''
  );
  const [savingDecision, setSavingDecision] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);

  const matchedUnit = subject.units.find((u) => u.unitNumber === target.unitNumber);
  const matchedTopic = matchedUnit?.topics.find((t) => t.id === target.topicId);
  const officialSlo = (target.slo || matchedTopic?.slo || '').trim();
  const matchedClo = subject.clos.find(
    (c) => c.id === target.cloId || (target.cloCode && c.code === target.cloCode)
  );

  const similarQuestions = (verification.duplicateCheck.similarQuestionIds || [])
    .map((id) => allSubjectQuestions.find((q) => q.id === id))
    .filter((q): q is QuestionRecord => Boolean(q));

  const handleSaveJustification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (justificationText.trim().length < 5) {
      setDecisionError('Please enter a brief academic justification (at least 5 characters).');
      return;
    }
    setDecisionError(null);
    setSavingDecision(true);
    try {
      await onRetainWithJustification(justificationText.trim());
      setShowJustificationForm(false);
    } finally {
      setSavingDecision(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-[#172554]/20 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Curriculum Alignment Details"
        className="relative z-10 w-full max-w-2xl h-full glass-panel-strong border-l border-white/95 shadow-2xl flex flex-col"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b hairline-divider bg-white/60 flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <div
                className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                  displayedStatus === 'retained_by_faculty'
                    ? 'bg-indigo-50 text-indigo-600 border border-indigo-200'
                    : displayedStatus === 'verification_in_progress'
                    ? 'bg-[#E9F2FF] text-[#2563EB] border border-[#BFDBFE]'
                    : displayedStatus === 'aligned'
                    ? 'bg-emerald-50 text-emerald-600 border border-emerald-200'
                    : displayedStatus === 'mismatch_detected' ||
                      displayedStatus === 'verification_failed'
                    ? 'bg-rose-50 text-rose-600 border border-rose-200'
                    : displayedStatus === 'review_recommended'
                    ? 'bg-amber-50 text-amber-700 border border-amber-200'
                    : 'bg-slate-100 text-slate-600 border border-slate-200'
                }`}
              >
                {displayedStatus === 'retained_by_faculty' ? (
                  <ShieldCheck className="w-4 h-4" />
                ) : displayedStatus === 'verification_in_progress' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : displayedStatus === 'aligned' ? (
                  <CheckCircle2 className="w-4 h-4" />
                ) : displayedStatus === 'mismatch_detected' ? (
                  <AlertCircle className="w-4 h-4" />
                ) : displayedStatus === 'verification_failed' ? (
                  <XCircle className="w-4 h-4" />
                ) : displayedStatus === 'review_recommended' ? (
                  <AlertTriangle className="w-4 h-4" />
                ) : (
                  <Clock className="w-4 h-4" />
                )}
              </div>
              <h2 className="font-display text-base sm:text-lg font-bold text-[#172554]">
                Curriculum Alignment Details
              </h2>
              {statusPill(displayedStatus)}
            </div>
            <p className="text-[11px] text-[#64748B] flex flex-wrap items-center gap-2">
              <span>
                {subject.code} · {target.label ? `${target.label} · ` : ''}
                {target.marks} Mark{target.marks === 1 ? '' : 's'}
              </span>
              <span>·</span>
              <span className="inline-flex items-center gap-1 text-[#4B3CC4] font-medium">
                <Sparkles className="w-3 h-3" />
                Advisory AI Assessment (Faculty mapping remains authoritative)
              </span>
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close alignment details"
            className="glass-btn rounded-xl p-2 text-[#64748B] hover:text-[#172554] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
          {/* Separate Status Fields: AI Verification Result | Faculty Decision | Displayed Status */}
          <section className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="glass-subsurface rounded-2xl p-3 space-y-1">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                AI Verification Result
              </p>
              <div>{statusPill(verification.status)}</div>
            </div>
            <div className="glass-subsurface rounded-2xl p-3 space-y-1">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                Faculty Decision
              </p>
              <p className="text-xs font-semibold text-[#172554]">
                {getFacultyDecisionLabel(verification.facultyDecision?.action)}
              </p>
            </div>
            <div className="glass-subsurface rounded-2xl p-3 space-y-1">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                Current Displayed Status
              </p>
              <div>{statusPill(displayedStatus)}</div>
            </div>
          </section>

          {/* Retained by Faculty Audit Panel (Visible to both Faculty and Admin) */}
          {isRetained && verification.facultyDecision && (
            <section className="rounded-2xl bg-indigo-50/85 border border-indigo-200 p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-indigo-900">
                  <ShieldCheck className="w-4 h-4 text-indigo-600" />
                  <span>Retained by Faculty with Academic Justification</span>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => setShowJustificationForm((prev) => !prev)}
                    className="text-[11px] font-semibold text-indigo-700 hover:underline cursor-pointer"
                  >
                    {showJustificationForm ? 'Cancel Edit' : 'Update Justification'}
                  </button>
                )}
              </div>

              <div className="rounded-xl bg-white/80 border border-indigo-100 p-3 space-y-1.5 text-xs">
                <p className="text-[11px] font-semibold text-[#64748B]">Faculty Justification</p>
                <p className="text-[#172554] leading-relaxed">
                  {verification.facultyDecision.justification}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-indigo-800/90">
                <span>
                  Faculty ID:{' '}
                  <strong className="font-mono-num">
                    {verification.facultyDecision.facultyId ||
                      verification.facultyDecision.decidedBy}
                  </strong>
                  {verification.facultyDecision.decidedBy &&
                    verification.facultyDecision.facultyId &&
                    verification.facultyDecision.decidedBy !==
                      verification.facultyDecision.facultyId && (
                      <span> (@{verification.facultyDecision.decidedBy})</span>
                    )}
                </span>
                <span className="font-mono-num">
                  {new Date(verification.facultyDecision.decidedAt).toLocaleString()}
                </span>
              </div>

              <p className="text-[11px] text-indigo-700/85 leading-relaxed">
                Original AI verification result (
                <strong>
                  {verification.status === 'mismatch_detected'
                    ? 'Mismatch Detected'
                    : 'Review Recommended'}
                </strong>
                ) and concern are preserved below for academic audit. Editing the question or its
                curriculum mapping will automatically trigger fresh verification.
              </p>
            </section>
          )}

          {/* 1. Original Question Text */}
          <section className="glass-subsurface rounded-2xl p-4 space-y-1.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#3975E8]">
              Original Question
            </p>
            <div className="text-sm text-[#172554] leading-relaxed">
              <FormattedQuestionContent
                text={target.text}
                formattedHtml={target.formattedHtml}
              />
            </div>
          </section>

          {/* 2–6. Official Selected Mapping Snapshot */}
          <section className="rounded-2xl bg-white/80 border border-white p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#3975E8]" />
              <h3 className="text-xs font-bold text-[#172554]">
                Selected Official LOCF Curriculum Mapping
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="glass-subsurface rounded-xl p-2.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                  Selected Unit
                </p>
                <p className="font-semibold text-[#172554] mt-0.5">
                  {unitLabel(target.unitNumber)}
                  {matchedUnit?.title ? ` — ${matchedUnit.title}` : ''}
                </p>
              </div>

              <div className="glass-subsurface rounded-xl p-2.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                  Assessment Level
                </p>
                <p className="font-semibold text-[#172554] mt-0.5">
                  {target.assessmentLevel} — {ASSESSMENT_LEVELS[target.assessmentLevel].label}
                </p>
              </div>

              <div className="glass-subsurface rounded-xl p-2.5 sm:col-span-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                  Selected Syllabus Content
                </p>
                <p className="font-medium text-[#172554] mt-0.5 leading-relaxed">
                  {target.topicTitle || matchedTopic?.title || 'Not mapped'}
                </p>
              </div>

              <div className="glass-subsurface rounded-xl p-2.5 sm:col-span-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                  Selected SLO (Specific Learning Outcome)
                </p>
                <p className="text-[#172554] mt-0.5 leading-relaxed">
                  {officialSlo || 'Not available in official LOCF record for this session.'}
                </p>
              </div>

              <div className="glass-subsurface rounded-xl p-2.5 sm:col-span-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                  Selected Course Learning Outcome (CLO)
                </p>
                <p className="font-medium text-[#172554] mt-0.5 leading-relaxed">
                  {target.cloCode || matchedClo?.code || 'Not mapped'}
                  {matchedClo?.statement ? `: ${matchedClo.statement}` : ''}
                </p>
              </div>
            </div>
          </section>

          {/* 7. Preserved Original AI Alignment Explanation */}
          <section className="rounded-2xl bg-gradient-to-br from-[#F3F6FF]/90 to-[#F7F2FF]/85 border border-[#C5DCFF]/80 p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#5B46E8]" />
                <h3 className="text-xs font-bold text-[#172554]">
                  {isRetained ? 'Original AI Assessment & Concern' : 'AI Alignment Explanation'}
                </h3>
              </div>
              <span className="text-[10px] font-mono-num text-[#64748B]">
                Advisory · {new Date(verification.checkedAt).toLocaleString()}
              </span>
            </div>
            <p className="text-xs text-[#172554] leading-relaxed">
              {verification.summaryExplanation}
            </p>
          </section>

          {/* 8 & 9. Grounded Curriculum-Supported Alternative Suggestions */}
          {(verification.suggestedAlternativeUnit ||
            verification.suggestedAlternativeTopicLabel ||
            verification.suggestedAlternativeCloCode) && (
            <section className="rounded-2xl bg-amber-50/75 border border-amber-200/85 p-4 space-y-2.5">
              <div className="flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-amber-700" />
                <h3 className="text-xs font-bold text-amber-950">
                  Official Curriculum Alternatives to Consider
                </h3>
              </div>
              <div className="space-y-1.5 text-xs text-amber-950">
                {(verification.suggestedAlternativeUnit ||
                  verification.suggestedAlternativeTopicLabel) && (
                  <p>
                    <strong>Suggested Unit / Syllabus Content:</strong>{' '}
                    {verification.suggestedAlternativeUnit
                      ? `${unitLabel(verification.suggestedAlternativeUnit)}`
                      : unitLabel(target.unitNumber)}
                    {verification.suggestedAlternativeTopicLabel
                      ? ` — ${verification.suggestedAlternativeTopicLabel}`
                      : ''}
                  </p>
                )}
                {verification.suggestedAlternativeCloCode && (
                  <p>
                    <strong>Suggested CLO:</strong> {verification.suggestedAlternativeCloCode}
                    {(() => {
                      const altClo = subject.clos.find(
                        (c) =>
                          c.id === verification.suggestedAlternativeCloId ||
                          c.code === verification.suggestedAlternativeCloCode
                      );
                      return altClo?.statement ? ` — ${altClo.statement}` : '';
                    })()}
                  </p>
                )}
              </div>
              <p className="text-[11px] text-amber-800/90">
                Suggestions are strictly grounded in published LOCF records. Your mapping is never
                changed automatically.
              </p>
            </section>
          )}

          {/* 10–13. Detailed Verification Dimensions */}
          <section className="rounded-2xl bg-white/80 border border-white p-4 space-y-3">
            <h3 className="text-xs font-bold text-[#172554]">Detailed Verification Checks</h3>

            <div className="divide-y divide-[#172554]/[0.07] text-xs">
              <div className="py-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#172554]">Unit &amp; Syllabus Relevance</span>
                  <div className="flex items-center gap-1.5">
                    {statusPill(verification.unitAlignment.status)}
                    {statusPill(verification.syllabusRelevance.status)}
                  </div>
                </div>
                <p className="text-[#475569] leading-relaxed">
                  {verification.unitAlignment.explanation}{' '}
                  {verification.syllabusRelevance.explanation}
                </p>
              </div>

              <div className="py-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#172554]">SLO &amp; CLO Alignment</span>
                  <div className="flex items-center gap-1.5">
                    {statusPill(verification.sloAlignment.status)}
                    {statusPill(verification.cloAlignment.status)}
                  </div>
                </div>
                <p className="text-[#475569] leading-relaxed">
                  {verification.cloAlignment.explanation}
                  {officialSlo ? ` ${verification.sloAlignment.explanation}` : ''}
                </p>
              </div>

              <div className="py-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#172554] inline-flex items-center gap-1.5">
                    <GraduationCap className="w-3.5 h-3.5 text-[#3975E8]" />
                    Assessment-Level Consistency ({target.assessmentLevel})
                  </span>
                  {statusPill(verification.cognitiveLevelCheck.status)}
                </div>
                <p className="text-[#475569] leading-relaxed">
                  {verification.cognitiveLevelCheck.explanation}
                  {verification.cognitiveLevelCheck.suggestedLevel && (
                    <span className="ml-1 font-semibold text-[#4B3CC4]">
                      (Suggested level: {verification.cognitiveLevelCheck.suggestedLevel})
                    </span>
                  )}
                </p>
              </div>

              <div className="py-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#172554] inline-flex items-center gap-1.5">
                    <Copy className="w-3.5 h-3.5 text-[#5B46E8]" />
                    Duplicate Detection Result
                  </span>
                  {statusPill(getDuplicateCheckStatus(verification))}
                </div>
                <p className="text-[#475569] leading-relaxed">
                  {verification.duplicateCheck.explanation}
                </p>
                {similarQuestions.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    {similarQuestions.map((sq) => (
                      <div
                        key={sq.id}
                        className="rounded-xl bg-amber-50/70 border border-amber-200/80 px-3 py-2 text-[11px] text-[#172554]"
                      >
                        <span className="font-semibold text-amber-800">
                          Similar Bank Question ({unitLabel(sq.unitNumber)} · {sq.marks}M):
                        </span>{' '}
                        {sq.text}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="py-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#172554]">
                    Question Clarity &amp; Marks Suitability ({target.marks}M)
                  </span>
                  <div className="flex items-center gap-1.5">
                    {statusPill(verification.clarityCheck.status)}
                    {statusPill(verification.marksSuitability.status)}
                  </div>
                </div>
                <p className="text-[#475569] leading-relaxed">
                  {verification.clarityCheck.explanation} {verification.marksSuitability.explanation}
                </p>
              </div>

              <div className="py-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#172554] inline-flex items-center gap-1.5">
                    <FlaskConical className="w-3.5 h-3.5 text-[#3975E8]" />
                    Scientific Notation &amp; Formatting Check
                  </span>
                  {statusPill(verification.scientificNotationCheck.status)}
                </div>
                <p className="text-[#475569] leading-relaxed">
                  {verification.scientificNotationCheck.explanation}
                </p>
              </div>
            </div>
          </section>

          {/* Preserved Verification & Decision History from Prior Versions */}
          {historyEntries.length > 0 && (
            <section className="rounded-2xl bg-white/75 border border-white p-4 space-y-2">
              <button
                type="button"
                onClick={() => setShowHistory((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 text-xs font-bold text-[#172554] cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <History className="w-4 h-4 text-[#5B46E8]" />
                  <span>
                    Previous Verification &amp; Decision History ({historyEntries.length})
                  </span>
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-[#64748B] transition-transform ${
                    showHistory ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {showHistory && (
                <div className="space-y-2.5 pt-2">
                  {[...historyEntries].reverse().map((entry, idx) => (
                    <div
                      key={`${entry.inputHash}-${idx}`}
                      className="glass-subsurface rounded-xl p-3 space-y-1.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {statusPill(entry.displayedStatus)}
                          {entry.displayedStatus === 'retained_by_faculty' && (
                            <span className="text-[10px] text-[#64748B]">
                              (AI Result: {entry.aiStatus.replace(/_/g, ' ')})
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] font-mono-num text-[#64748B]">
                          Superseded {new Date(entry.archivedAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-[#475569] leading-relaxed">{entry.summaryExplanation}</p>
                      {entry.facultyDecision?.justification && (
                        <div className="rounded-lg bg-indigo-50/75 border border-indigo-100 px-2.5 py-2 text-[11px] text-indigo-950">
                          <strong>
                            Prior Justification (
                            {entry.facultyDecision.facultyId || entry.facultyDecision.decidedBy}):
                          </strong>{' '}
                          {entry.facultyDecision.justification}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Inline Justification Entry Form */}
          {showJustificationForm && (
            <form
              onSubmit={handleSaveJustification}
              className="rounded-2xl bg-white/90 border border-[#3975E8]/35 p-4 space-y-3 shadow-sm"
            >
              <label
                htmlFor="faculty-retention-justification"
                className="block text-xs font-bold text-[#172554]"
              >
                Academic Justification to Retain Current Mapping
              </label>
              <textarea
                id="faculty-retention-justification"
                rows={3}
                value={justificationText}
                onChange={(e) => {
                  setJustificationText(e.target.value);
                  if (decisionError) setDecisionError(null);
                }}
                placeholder="Briefly explain why the selected unit, session, CLO, or cognitive level is academically appropriate…"
                className="glass-input w-full rounded-xl px-3 py-2 text-xs resize-none"
                autoFocus
              />
              {decisionError && (
                <p className="text-xs text-rose-600 font-medium">{decisionError}</p>
              )}
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowJustificationForm(false)}
                  className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingDecision}
                  className="glass-btn-primary rounded-xl px-4 py-1.5 text-xs font-semibold cursor-pointer"
                >
                  {savingDecision ? 'Saving…' : 'Save Justification'}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Footer Actions: Review Mapping | Retain with Justification (when not already retained) | Edit Question | Close */}
        <div className="px-6 py-4 border-t hairline-divider bg-white/70 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={onReviewMapping}
                  className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-[#172554] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5 text-[#3975E8]" />
                  <span>Review Mapping</span>
                </button>

                {!isRetained &&
                  (verification.status === 'review_recommended' ||
                    verification.status === 'mismatch_detected') && (
                    <button
                      type="button"
                      onClick={() => setShowJustificationForm((prev) => !prev)}
                      className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-[#4B3CC4] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Retain with Justification</span>
                    </button>
                  )}

                <button
                  type="button"
                  onClick={onEditQuestion}
                  className="glass-btn-primary rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>Edit Question</span>
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold text-[#475569] cursor-pointer ml-auto"
          >
            Close
          </button>
        </div>
      </aside>
    </div>
  );
};
