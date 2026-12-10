import React, { useMemo, useState } from 'react';
import {
  X,
  Download,
  Printer,
  CheckCircle2,
  RotateCcw,
  FileText,
  Layers,
  ShieldCheck,
  GitCompare,
  Clock,
  AlertTriangle,
  BookOpen,
  UserCheck,
  ArrowRight,
  Eye,
  BadgeCheck,
  History,
} from 'lucide-react';
import { getSessionalLabel, unitLabel } from '../rules/pci2026';
import {
  computePaperQualityReview,
  getVerificationStatusLabel,
  reconcileVerificationRecord,
} from '../services/alignmentService';
import {
  buildVersionDiff,
  deriveSubmissionStatus,
  formatAcademicYearShort,
  getSubmissionStatusLabel,
  type AdminSubmissionRowStatus,
  type SubjectSubmissionRow,
} from '../services/submissionsLogic';
import type { InstitutionalSettings, SubmittedPaper } from '../types/exam';
import { InstitutionalPaperPreview } from './InstitutionalPaperPreview';

export type ReviewModalInitialTab = 'pdf' | 'mapping' | 'blueprint' | 'versions';

interface AdminSubmissionReviewModalProps {
  row: SubjectSubmissionRow;
  settings: InstitutionalSettings;
  initialTab?: ReviewModalInitialTab;
  onClose: () => void;
  onDownloadPdf: (sub: SubmittedPaper) => Promise<void>;
  onPrintPdf: (sub: SubmittedPaper) => void;
  onStartReview: (sub: SubmittedPaper, note?: string) => Promise<void>;
  onApprove: (sub: SubmittedPaper, note?: string) => Promise<void>;
  onReturnForCorrection: (sub: SubmittedPaper, note: string) => Promise<void>;
}

const STATUS_BADGE_STYLES: Record<AdminSubmissionRowStatus, string> = {
  pending: 'bg-slate-100/90 border-slate-200 text-slate-700',
  submitted: 'bg-blue-50/90 border-blue-200/80 text-[#1D5EC8]',
  under_review: 'bg-violet-50/90 border-violet-200/80 text-[#6344D4]',
  requires_correction: 'bg-amber-50/90 border-amber-200/80 text-amber-800',
  resubmitted: 'bg-cyan-50/90 border-cyan-200/80 text-cyan-800',
  approved: 'bg-emerald-50/90 border-emerald-200/80 text-emerald-700',
};

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms) || ms <= 0) return '—';
  return new Date(ms).toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const AdminSubmissionReviewModal: React.FC<AdminSubmissionReviewModalProps> = ({
  row,
  settings,
  initialTab = 'pdf',
  onClose,
  onDownloadPdf,
  onPrintPdf,
  onStartReview,
  onApprove,
  onReturnForCorrection,
}) => {
  const latestSubmission = row.latestSubmission;
  const [selectedVersionId, setSelectedVersionId] = useState<string>(
    latestSubmission?.id ?? ''
  );
  const [activeTab, setActiveTab] = useState<ReviewModalInitialTab>(initialTab);
  const [actionMode, setActionMode] = useState<'none' | 'approve' | 'return'>('none');
  const [decisionNote, setDecisionNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const activeSub = useMemo(() => {
    return (
      row.versions.find((v) => v.id === selectedVersionId) ??
      row.versions[0] ??
      null
    );
  }, [row.versions, selectedVersionId]);

  if (!activeSub || !latestSubmission) return null;

  const isViewingLatest = activeSub.id === latestSubmission.id;
  const activeStatus = deriveSubmissionStatus(activeSub);
  const latestStatus = deriveSubmissionStatus(latestSubmission);

  const previousVersion = useMemo(() => {
    const idx = row.versions.findIndex((v) => v.id === activeSub.id);
    if (idx < 0 || idx + 1 >= row.versions.length) return null;
    return row.versions[idx + 1];
  }, [row.versions, activeSub.id]);

  const versionDiff = useMemo(() => {
    if (!previousVersion) return [];
    return buildVersionDiff(activeSub, previousVersion);
  }, [activeSub, previousVersion]);

  const changedSlotsCount = versionDiff.filter((d) => d.changed).length;

  const handleStartReviewClick = async () => {
    setBusy(true);
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      await onStartReview(latestSubmission);
      setFeedbackMsg(
        `Marked ${latestSubmission.subjectCode} (v${latestSubmission.version}) as Under Review.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to mark paper as Under Review.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmApprove = async () => {
    setBusy(true);
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      await onApprove(latestSubmission, decisionNote);
      setActionMode('none');
      setDecisionNote('');
      setFeedbackMsg(
        `Approved ${latestSubmission.subjectCode} (v${latestSubmission.version}). The final PDF and academic snapshots are preserved in the archive.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to approve question paper.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReturn = async () => {
    if (!decisionNote.trim()) {
      setErrorMsg('Please enter a correction comment or explanation for the faculty.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      await onReturnForCorrection(latestSubmission, decisionNote.trim());
      setActionMode('none');
      setDecisionNote('');
      setFeedbackMsg(
        `Returned ${latestSubmission.subjectCode} (v${latestSubmission.version}) to @${latestSubmission.facultyUsername} for correction. Version ${latestSubmission.version} remains preserved.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to return question paper for correction.'
      );
    } finally {
      setBusy(false);
    }
  };

  const vSnap =
    activeSub.paperSnapshot && activeSub.subjectSnapshot && activeSub.validationSnapshot
      ? computePaperQualityReview(
          activeSub.paperSnapshot,
          activeSub.subjectSnapshot,
          activeSub.validationSnapshot,
          activeSub.verificationSnapshot?.paperSynthesisNote
        )
      : activeSub.verificationSnapshot ?? null;
  const valSnap = activeSub.validationSnapshot;
  const bpSnap = activeSub.blueprintSnapshot;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 print:static print:p-0">
      <div
        className="no-print fixed inset-0 bg-[#172554]/30 backdrop-blur-md"
        onClick={() => !busy && onClose()}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Review Question Paper — ${activeSub.subjectCode}`}
        className="relative z-10 glass-panel-strong rounded-3xl w-full max-w-6xl max-h-[95vh] flex flex-col overflow-hidden print:max-h-none print:shadow-none print:border-none print:bg-white print:rounded-none"
      >
        {/* Modal Header */}
        <div className="no-print px-5 py-4 border-b hairline-divider flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-base font-bold text-[#172554] truncate">
                <span className="font-mono-num text-[#3975E8] mr-1.5">
                  {activeSub.subjectCode}
                </span>
                {activeSub.subjectName}
              </h3>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                  STATUS_BADGE_STYLES[activeStatus]
                }`}
              >
                {getSubmissionStatusLabel(activeStatus)}
              </span>
              <span className="text-[11px] font-mono-num font-semibold text-[#64748B]">
                v{activeSub.version}
                {isViewingLatest ? ' (Latest)' : ' (Archived Version)'}
              </span>
            </div>
            <p className="text-xs text-[#64748B] tabular-nums truncate">
              {activeSub.programme} · {activeSub.regulation} ·{' '}
              {formatAcademicYearShort(activeSub.academicYear)}
              {activeSub.batch ? ` · ${activeSub.batch}` : ''} ·{' '}
              {getSessionalLabel(activeSub.sessional)} · Submitted by{' '}
              <strong className="font-semibold text-[#172554]">
                {activeSub.facultyDisplayName || `@${activeSub.facultyUsername}`}
              </strong>{' '}
              on {formatDateTime(activeSub.submittedAt)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {row.versions.length > 1 && (
              <label className="inline-flex items-center gap-1.5 text-xs text-[#64748B]">
                <span className="sr-only">Select Version</span>
                <select
                  value={activeSub.id}
                  onChange={(e) => setSelectedVersionId(e.target.value)}
                  className="glass-input rounded-xl px-2.5 py-1.5 text-xs font-medium text-[#172554] cursor-pointer tabular-nums"
                >
                  {row.versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.version}
                      {v.id === latestSubmission.id ? ' (Latest)' : ' (Previous)'} ·{' '}
                      {getSubmissionStatusLabel(deriveSubmissionStatus(v))}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <button
              type="button"
              onClick={() => void onDownloadPdf(activeSub)}
              className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[#3975E8]" />
              <span>{activeStatus === 'approved' ? 'Download Final PDF' : 'Download PDF'}</span>
            </button>

            <button
              type="button"
              onClick={() => onPrintPdf(activeSub)}
              className="glass-btn rounded-xl p-2 text-[#172554] cursor-pointer"
              title="Print Question Paper"
              aria-label="Print Question Paper"
            >
              <Printer className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              aria-label="Close review modal"
              className="glass-btn rounded-xl p-2 text-[#64748B] hover:text-[#172554] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Review Section Tabs */}
        <div className="no-print px-5 py-2.5 border-b hairline-divider bg-white/40 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#172554]/[0.04]">
            <button
              type="button"
              onClick={() => setActiveTab('pdf')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer ${
                activeTab === 'pdf'
                  ? 'bg-white text-[#172554] shadow-sm'
                  : 'text-[#64748B] hover:text-[#172554]'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Submitted PDF</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('mapping')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer ${
                activeTab === 'mapping'
                  ? 'bg-white text-[#172554] shadow-sm'
                  : 'text-[#64748B] hover:text-[#172554]'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Questions & Mapping</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('blueprint')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer ${
                activeTab === 'blueprint'
                  ? 'bg-white text-[#172554] shadow-sm'
                  : 'text-[#64748B] hover:text-[#172554]'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Blueprint & Alignment</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('versions')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer ${
                activeTab === 'versions'
                  ? 'bg-white text-[#172554] shadow-sm'
                  : 'text-[#64748B] hover:text-[#172554]'
              }`}
            >
              <GitCompare className="w-3.5 h-3.5" />
              <span>
                Versions ({row.versions.length})
              </span>
            </button>
          </div>

          <div className="text-[11px] font-mono-num text-[#64748B]">
            Max Marks: <strong className="text-[#172554]">{activeSub.maxMarks}</strong> · Duration:{' '}
            <strong className="text-[#172554]">{activeSub.duration}</strong> · Exam Date:{' '}
            <strong className="text-[#172554]">{activeSub.examDate || '—'}</strong>
          </div>
        </div>

        {/* Notices */}
        {(feedbackMsg || errorMsg) && (
          <div className="no-print px-5 pt-3 space-y-2">
            {feedbackMsg && (
              <div className="rounded-xl bg-emerald-50/90 border border-emerald-200 px-3.5 py-2 text-xs text-emerald-800 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  {feedbackMsg}
                </span>
                <button
                  type="button"
                  onClick={() => setFeedbackMsg(null)}
                  className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
                  aria-label="Dismiss message"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl bg-red-50/95 border border-red-200 px-3.5 py-2 text-xs text-red-800"
              >
                {errorMsg}
              </div>
            )}
          </div>
        )}

        {/* Scrollable Tab Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 print:p-0 print:overflow-visible">
          {activeTab === 'pdf' && (
            <InstitutionalPaperPreview
              draft={activeSub.paperSnapshot}
              subject={activeSub.subjectSnapshot}
              blueprintSummary={activeSub.blueprintSnapshot}
              settings={settings}
              frozenPdfDataUrl={activeSub.pdfDataUrl}
              frozenPdfFileName={activeSub.pdfFileName}
              compactToolbar
            />
          )}

          {activeTab === 'mapping' && (
            <div className="space-y-4">
              <div className="glass-subsurface rounded-2xl p-4 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#172554]">
                  Frozen Question Content & LOCF Academic Mapping (v{activeSub.version})
                </span>
                <span className="text-[#64748B]">
                  Snapshot preserved independently of subsequent Question Bank or syllabus edits
                </span>
              </div>

              <div className="space-y-3">
                {activeSub.paperSnapshot.slots.map((slot) => (
                  <div
                    key={slot.slotId}
                    className="glass-panel rounded-2xl p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2 border-b hairline-divider pb-2">
                      <span className="text-xs font-bold text-[#172554] font-mono-num">
                        {slot.slotId} · Section {slot.section}
                      </span>
                      <span className="text-[11px] font-mono-num text-[#64748B]">
                        {slot.subparts.reduce((s, sp) => s + sp.marks, 0)} Marks
                      </span>
                    </div>

                    <div className="space-y-3">
                      {slot.subparts.map((sp, idx) => (
                        <div
                          key={`${slot.slotId}-${idx}`}
                          className="rounded-xl bg-white/65 border border-white/80 p-3 space-y-2"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <p className="text-xs sm:text-[13px] text-[#172554] font-medium leading-relaxed flex-1">
                              {sp.subpartLabel ? (
                                <strong className="mr-1.5">({sp.subpartLabel})</strong>
                              ) : null}
                              {sp.text || '—'}
                            </p>
                            <span className="text-[11px] font-mono-num font-semibold text-[#3975E8] shrink-0">
                              {sp.marks} {sp.marks === 1 ? 'Mark' : 'Marks'}
                            </span>
                          </div>

                          {sp.mcqOptions && sp.mcqOptions.length > 0 && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1 text-[11px] text-[#475569]">
                              {sp.mcqOptions.map((opt) => (
                                <div
                                  key={opt.key}
                                  className={`rounded-lg px-2.5 py-1 border ${
                                    sp.correctOption === opt.key
                                      ? 'bg-emerald-50/80 border-emerald-200 text-emerald-800 font-semibold'
                                      : 'bg-white/60 border-[#172554]/[0.08]'
                                  }`}
                                >
                                  ({opt.key}) {opt.text}
                                  {sp.correctOption === opt.key ? ' ✓ Key' : ''}
                                </div>
                              ))}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#64748B] pt-1 border-t border-[#172554]/[0.06] tabular-nums">
                            <span>
                              <strong className="text-[#172554]">Unit:</strong>{' '}
                              {unitLabel(sp.unitNumber)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              <strong className="text-[#172554]">Topic:</strong>{' '}
                              {sp.sessionCode ? `${sp.sessionCode} — ` : ''}
                              {sp.topicTitle || '—'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              <strong className="text-[#172554]">CLO:</strong>{' '}
                              {sp.cloCode || '—'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              <strong className="text-[#172554]">Level:</strong>{' '}
                              {sp.assessmentLevel}
                            </span>
                            {sp.poMappings.length > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  <strong className="text-[#172554]">PO:</strong>{' '}
                                  {sp.poMappings.map((m) => `${m.code}(${m.value})`).join(', ')}
                                </span>
                              </>
                            )}
                            {sp.psoMappings.length > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  <strong className="text-[#172554]">PSO:</strong>{' '}
                                  {sp.psoMappings.map((m) => `${m.code}(${m.value})`).join(', ')}
                                </span>
                              </>
                            )}
                          </div>

                          {sp.verification && (() => {
                            const reconciled = reconcileVerificationRecord(sp.verification);
                            return (
                              <div className="text-[11px] text-[#475569] bg-blue-50/50 border border-blue-200/60 rounded-lg px-2.5 py-1.5">
                                <strong className="text-[#172554]">
                                  Alignment Check ({getVerificationStatusLabel(reconciled.status)}):
                                </strong>{' '}
                                {reconciled.summaryExplanation}
                              </div>
                            );
                          })()}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'blueprint' && (
            <div className="space-y-4">
              {/* Blueprint Validation Status */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="glass-subsurface rounded-2xl p-4">
                  <p className="text-[11px] font-medium text-[#64748B]">Blueprint Validation</p>
                  <p className="text-sm font-bold text-[#172554] mt-1">
                    {valSnap.isValidForSubmission ? 'Valid for Submission' : 'Validation Issues'}
                  </p>
                  <p className="text-xs text-[#64748B] mt-1 tabular-nums">
                    {valSnap.filledSubparts}/{valSnap.totalSubparts} slots ·{' '}
                    {valSnap.totalDisplayedMarks} displayed marks (Max {valSnap.maxMarks}M)
                  </p>
                </div>

                <div className="glass-subsurface rounded-2xl p-4">
                  <p className="text-[11px] font-medium text-[#64748B]">Answer Combinations</p>
                  <p className="text-sm font-bold text-[#172554] mt-1 tabular-nums">
                    {valSnap.combinationChecks.filter((c) => c.passed).length} /{' '}
                    {valSnap.combinationChecks.length} Passed
                  </p>
                  <p className="text-xs text-[#64748B] mt-1">
                    {valSnap.hasLevelDeviation
                      ? 'Assessment-level distribution deviation noted'
                      : 'Assessment-level distribution within tolerance'}
                  </p>
                </div>

                <div className="glass-subsurface rounded-2xl p-4">
                  <p className="text-[11px] font-medium text-[#64748B]">
                    Smart Question Alignment Checker
                  </p>
                  {vSnap ? (
                    <>
                      <p className="text-sm font-bold text-[#172554] mt-1 tabular-nums">
                        {getVerificationStatusLabel(vSnap.overallStatus ?? 'not_yet_verified')} (
                        {vSnap.alignedCount} / {vSnap.totalFilledSlots} Aligned)
                      </p>
                      <p className="text-xs text-[#64748B] mt-1 tabular-nums">
                        Review: {vSnap.reviewRecommendedCount} · Mismatch:{' '}
                        {vSnap.mismatchDetectedCount} · Retained:{' '}
                        {vSnap.retainedWithJustificationCount}
                      </p>
                    </>
                  ) : (
                    <p className="text-xs text-[#64748B] mt-1">
                      No alignment verification snapshot recorded for this submission.
                    </p>
                  )}
                </div>
              </div>

              {/* Assessment Level Distribution */}
              <div className="glass-panel rounded-2xl p-4 space-y-2.5">
                <h4 className="text-xs font-bold text-[#172554] flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-[#3975E8]" />
                  Assessment-Level Distribution (L1 / L2 / L3)
                </h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs tabular-nums">
                    <thead>
                      <tr className="border-b hairline-divider text-[11px] text-[#64748B]">
                        <th className="py-2 pr-3 font-semibold">Level</th>
                        <th className="py-2 px-3 font-semibold">Description</th>
                        <th className="py-2 px-3 text-right font-semibold">Prescribed %</th>
                        <th className="py-2 px-3 text-right font-semibold">Achieved %</th>
                        <th className="py-2 pl-3 text-right font-semibold">Marks</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#172554]/[0.06]">
                      {bpSnap.levelDistribution.map((lvl) => (
                        <tr key={lvl.level}>
                          <td className="py-2 pr-3 font-semibold text-[#172554]">{lvl.level}</td>
                          <td className="py-2 px-3 text-[#64748B]">{lvl.description}</td>
                          <td className="py-2 px-3 text-right text-[#64748B]">
                            {lvl.prescribedPercent !== null ? `${lvl.prescribedPercent}%` : '—'}
                          </td>
                          <td className="py-2 px-3 text-right font-semibold text-[#172554]">
                            {lvl.achievedPercent}%
                          </td>
                          <td className="py-2 pl-3 text-right text-[#172554]">
                            {lvl.actualMarks}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Unit-wise & CLO-wise Breakdown */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="glass-panel rounded-2xl p-4 space-y-2.5">
                  <h4 className="text-xs font-bold text-[#172554]">Unit-Wise Marks Allocation</h4>
                  <table className="w-full text-left border-collapse text-xs tabular-nums">
                    <thead>
                      <tr className="border-b hairline-divider text-[11px] text-[#64748B]">
                        <th className="py-1.5 pr-3 font-semibold">Unit</th>
                        <th className="py-1.5 px-3 text-right font-semibold">Questions</th>
                        <th className="py-1.5 px-3 text-right font-semibold">Displayed Marks</th>
                        <th className="py-1.5 pl-3 text-right font-semibold">Answerable Target</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#172554]/[0.06]">
                      {bpSnap.unitWiseDisplayed.map((u) => (
                        <tr key={u.unitNumber}>
                          <td className="py-2 pr-3 font-semibold text-[#172554]">
                            {unitLabel(u.unitNumber)}
                          </td>
                          <td className="py-2 px-3 text-right text-[#64748B]">
                            {u.questionCount}
                          </td>
                          <td className="py-2 px-3 text-right font-semibold text-[#172554]">
                            {u.displayedMarks}
                          </td>
                          <td className="py-2 pl-3 text-right text-[#64748B]">
                            {u.requiredForAnswer}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="glass-panel rounded-2xl p-4 space-y-2.5">
                  <h4 className="text-xs font-bold text-[#172554]">CLO / PO / PSO Coverage</h4>
                  {bpSnap.cloWise.length === 0 ? (
                    <p className="text-xs text-[#64748B]">No CLO breakdown recorded.</p>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs tabular-nums">
                      <thead>
                        <tr className="border-b hairline-divider text-[11px] text-[#64748B]">
                          <th className="py-1.5 pr-3 font-semibold">CLO</th>
                          <th className="py-1.5 px-3 text-right font-semibold">Marks (%)</th>
                          <th className="py-1.5 pl-3 font-semibold">Mapped PO / PSO</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#172554]/[0.06]">
                        {bpSnap.cloWise.map((c) => (
                          <tr key={c.cloCode}>
                            <td className="py-2 pr-3 font-semibold text-[#172554]">{c.cloCode}</td>
                            <td className="py-2 px-3 text-right text-[#172554]">
                              {c.displayedMarks} ({c.percent}%)
                            </td>
                            <td className="py-2 pl-3 text-[#64748B]">
                              {[...c.poCodes, ...c.psoCodes].join(', ') || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>

              {/* Alignment Checker Detailed Indicators */}
              {vSnap && vSnap.indicators.length > 0 && (
                <div className="glass-panel rounded-2xl p-4 space-y-2.5">
                  <h4 className="text-xs font-bold text-[#172554]">
                    Quality & Alignment Checker Indicators
                  </h4>
                  {vSnap.paperSynthesisNote && (
                    <p className="text-xs text-[#475569] leading-relaxed bg-white/60 rounded-xl p-3">
                      {vSnap.paperSynthesisNote}
                    </p>
                  )}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {vSnap.indicators.map((ind) => (
                      <div
                        key={ind.key}
                        className="glass-subsurface rounded-xl px-3 py-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#172554]">{ind.label}</span>
                          <span className="text-[11px] font-medium text-[#64748B]">
                            {getVerificationStatusLabel(ind.status)}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#64748B] mt-1">{ind.detail}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'versions' && (
            <div className="space-y-4">
              {/* Preserved Version Timeline */}
              <div className="glass-panel rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-bold text-[#172554] flex items-center gap-1.5">
                    <History className="w-4 h-4 text-[#3975E8]" />
                    Preserved Submission Versions ({row.versions.length})
                  </h4>
                  <span className="text-[11px] text-[#64748B]">
                    All versions remain immutable within this examination context
                  </span>
                </div>

                <div className="divide-y divide-[#172554]/[0.07]">
                  {row.versions.map((ver) => {
                    const verStatus = deriveSubmissionStatus(ver);
                    const isSelected = ver.id === activeSub.id;
                    return (
                      <div
                        key={ver.id}
                        className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono-num font-bold text-[#172554]">
                              Version v{ver.version}
                            </span>
                            {ver.id === latestSubmission.id && (
                              <span className="text-[11px] font-semibold text-[#3975E8]">
                                Latest Version
                              </span>
                            )}
                            <span
                              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                STATUS_BADGE_STYLES[verStatus]
                              }`}
                            >
                              {getSubmissionStatusLabel(verStatus)}
                            </span>
                          </div>
                          <p className="text-[11px] text-[#64748B] tabular-nums">
                            Submitted {formatDateTime(ver.submittedAt)} by{' '}
                            {ver.facultyDisplayName || `@${ver.facultyUsername}`}
                          </p>
                          {ver.reopenNote && (
                            <p className="text-[11px] text-amber-800">
                              Correction comment ({ver.reopenedBy || 'Admin'}): {ver.reopenNote}
                            </p>
                          )}
                          {ver.approvedAt && (
                            <p className="text-[11px] text-emerald-700">
                              Approved by {ver.approvedBy || 'Admin'} on{' '}
                              {formatDateTime(ver.approvedAt)}
                              {ver.approvalNote ? ` · ${ver.approvalNote}` : ''}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedVersionId(ver.id);
                              setActiveTab('pdf');
                            }}
                            className={`glass-btn rounded-xl px-3 py-1.5 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                              isSelected ? 'ring-1 ring-[#3975E8]/40' : ''
                            }`}
                          >
                            <Eye className="w-3.5 h-3.5 text-[#3975E8]" />
                            Inspect PDF
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDownloadPdf(ver)}
                            className="glass-btn rounded-xl px-2.5 py-1.5 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            PDF
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Side-by-Side Comparison with Previous Version */}
              {previousVersion ? (
                <div className="glass-panel rounded-2xl p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-[#172554] flex items-center gap-1.5">
                      <GitCompare className="w-4 h-4 text-[#7657E8]" />
                      Comparison: v{previousVersion.version} → v{activeSub.version}
                    </h4>
                    <span className="text-[11px] font-mono-num text-[#64748B]">
                      {changedSlotsCount} of {versionDiff.length} question slot
                      {versionDiff.length === 1 ? '' : 's'} modified
                    </span>
                  </div>

                  <div className="space-y-2.5">
                    {versionDiff.map((diff) => (
                      <div
                        key={`${diff.slotId}-${diff.subpartLabel}`}
                        className={`rounded-xl p-3 border text-xs ${
                          diff.changed
                            ? 'bg-amber-50/55 border-amber-200/80'
                            : 'bg-white/55 border-white/80'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                          <span className="font-mono-num font-bold text-[#172554]">
                            {diff.slotId}
                            {diff.subpartLabel ? `(${diff.subpartLabel})` : ''} · Section{' '}
                            {diff.section}
                          </span>
                          <span className="text-[11px] font-medium text-[#64748B]">
                            {diff.changed ? diff.changes.join(' · ') : 'Unchanged'}
                          </span>
                        </div>

                        {diff.changed && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1">
                            <div className="rounded-lg bg-white/75 border border-[#172554]/[0.08] p-2.5">
                              <p className="text-[10px] font-semibold text-[#64748B] mb-1">
                                Previous (v{previousVersion.version}) · {diff.previousMeta}
                              </p>
                              <p className="text-xs text-[#475569] leading-relaxed">
                                {diff.previousText || '—'}
                              </p>
                            </div>
                            <div className="rounded-lg bg-white/95 border border-blue-200/70 p-2.5">
                              <p className="text-[10px] font-semibold text-[#3975E8] mb-1">
                                Current (v{activeSub.version}) · {diff.currentMeta}
                              </p>
                              <p className="text-xs text-[#172554] leading-relaxed font-medium">
                                {diff.currentText || '—'}
                              </p>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="glass-subsurface rounded-2xl p-5 text-center text-xs text-[#64748B]">
                  This is the initial submitted version (v{activeSub.version}). When a paper is
                  returned and resubmitted, a slot-by-slot version comparison appears here
                  automatically.
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky Committee Decision Footer */}
        <div className="no-print px-5 py-3.5 border-t hairline-divider bg-white/70 space-y-3">
          {!isViewingLatest && (
            <div className="rounded-xl bg-slate-100/90 border border-slate-200 px-3.5 py-2 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
              <span>
                You are inspecting preserved historical version <strong>v{activeSub.version}</strong>.
                Review decisions apply to the latest version (<strong>v{latestSubmission.version}</strong>).
              </span>
              <button
                type="button"
                onClick={() => setSelectedVersionId(latestSubmission.id)}
                className="font-semibold text-[#3975E8] hover:underline cursor-pointer"
              >
                Switch to v{latestSubmission.version}
              </button>
            </div>
          )}

          {actionMode !== 'none' ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="committee-decision-note"
                  className="text-xs font-semibold text-[#172554]"
                >
                  {actionMode === 'return'
                    ? 'Correction Comment / Explanation for Faculty (Required)'
                    : 'Committee Approval Note (Optional)'}
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setActionMode('none');
                    setDecisionNote('');
                    setErrorMsg(null);
                  }}
                  className="text-xs text-[#64748B] hover:text-[#172554] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
              <textarea
                id="committee-decision-note"
                rows={2}
                value={decisionNote}
                onChange={(e) => setDecisionNote(e.target.value)}
                placeholder={
                  actionMode === 'return'
                    ? 'Specify exact corrections required (e.g., revise Section B Q4 syllabus alignment and replace duplicate question)...'
                    : 'Optional approval remark recorded with the final archived paper...'
                }
                className="glass-input w-full rounded-xl px-3.5 py-2 text-xs resize-none"
              />
              <div className="flex items-center justify-end gap-2">
                {actionMode === 'return' ? (
                  <button
                    type="button"
                    disabled={busy || !decisionNote.trim()}
                    onClick={() => void handleConfirmReturn()}
                    className="rounded-xl px-4 py-2 text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>
                      {busy ? 'Returning Paper…' : 'Confirm Return for Correction'}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirmApprove()}
                    className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <BadgeCheck className="w-3.5 h-3.5" />
                    <span>{busy ? 'Approving…' : 'Confirm Approval'}</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              {/* Current Status Summary */}
              <div className="text-xs text-[#64748B] min-w-0">
                {latestStatus === 'approved' ? (
                  <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                    <BadgeCheck className="w-4 h-4 shrink-0" />
                    Approved by {latestSubmission.approvedBy || 'Sessional Committee'} on{' '}
                    {formatDateTime(latestSubmission.approvedAt)}
                    {latestSubmission.approvalNote ? ` · ${latestSubmission.approvalNote}` : ''}
                  </span>
                ) : latestStatus === 'requires_correction' ? (
                  <span className="inline-flex items-center gap-1.5 text-amber-800 font-medium">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    Returned on {formatDateTime(latestSubmission.reopenedAt)} — Awaiting corrected
                    resubmission (v{latestSubmission.version + 1}) from @
                    {latestSubmission.facultyUsername}
                  </span>
                ) : latestStatus === 'under_review' ? (
                  <span className="inline-flex items-center gap-1.5 text-[#6344D4] font-medium">
                    <Clock className="w-4 h-4 shrink-0" />
                    Review in progress ({latestSubmission.reviewedBy || 'Committee'} ·{' '}
                    {formatDateTime(latestSubmission.reviewedAt)})
                  </span>
                ) : (
                  <span>
                    {latestStatus === 'resubmitted'
                      ? `Corrected version v${latestSubmission.version} received and ready for committee review.`
                      : `Paper v${latestSubmission.version} submitted and awaiting Sessional Committee review.`}
                  </span>
                )}
              </div>

              {/* Decision Controls */}
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {(latestStatus === 'submitted' || latestStatus === 'resubmitted') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStartReviewClick()}
                    className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-[#6344D4] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Clock className="w-3.5 h-3.5" />
                    <span>Mark Under Review</span>
                  </button>
                )}

                {latestStatus !== 'requires_correction' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setActionMode('return');
                      setDecisionNote('');
                      setErrorMsg(null);
                    }}
                    className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-amber-800 border-amber-200/80 bg-amber-50/75 hover:bg-amber-100/80 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Return for Correction</span>
                  </button>
                )}

                {latestStatus !== 'approved' && latestStatus !== 'requires_correction' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setActionMode('approve');
                      setDecisionNote('');
                      setErrorMsg(null);
                    }}
                    className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <BadgeCheck className="w-3.5 h-3.5" />
                    <span>Approve Paper</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

interface PendingSubjectDetailModalProps {
  row: SubjectSubmissionRow;
  onClose: () => void;
  onManageAllocations?: () => void;
}

/**
 * Clean subject & faculty allocation details modal for Pending subjects.
 * Never fabricates a paper preview when no submission exists.
 */
export const PendingSubjectDetailModal: React.FC<PendingSubjectDetailModalProps> = ({
  row,
  onClose,
  onManageAllocations,
}) => {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-[#172554]/30 backdrop-blur-md"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Subject and Allocation Details — ${row.subjectCode}`}
        className="relative z-10 glass-panel-strong rounded-3xl w-full max-w-xl p-6 space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <span className="w-11 h-11 rounded-2xl icon-glass-violet flex items-center justify-center shrink-0">
              <BookOpen className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <h3 className="font-display text-base font-bold text-[#172554]">
                <span className="font-mono-num text-[#3975E8] mr-1.5">{row.subjectCode}</span>
                {row.subjectName}
              </h3>
              <p className="text-xs text-[#64748B] mt-0.5 tabular-nums">
                {row.programme} · {row.regulation} ·{' '}
                {row.academicYear ? formatAcademicYearShort(row.academicYear) : '—'} ·{' '}
                {getSessionalLabel(row.sessional)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close subject details"
            className="glass-btn rounded-xl p-1.5 text-[#64748B] hover:text-[#172554] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Subject Academic Details */}
        <div className="glass-subsurface rounded-2xl p-4 grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
          <div>
            <p className="text-[11px] text-[#64748B]">Year / Semester</p>
            <p className="font-semibold text-[#172554] mt-0.5 tabular-nums">
              Year {row.year} / Sem {row.semester}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[#64748B]">Credits</p>
            <p className="font-semibold text-[#172554] mt-0.5 tabular-nums">
              {row.credits} {row.credits === 1 ? 'Credit' : 'Credits'}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[#64748B]">Syllabus Units</p>
            <p className="font-semibold text-[#172554] mt-0.5 tabular-nums">
              {row.subject.units.length} Configured · {row.subject.clos.length} CLOs
            </p>
          </div>
        </div>

        {/* Faculty Allocation Status */}
        <div className="glass-panel rounded-2xl p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-bold text-[#172554]">
            <UserCheck className="w-4 h-4 text-[#3975E8]" />
            <span>Faculty Allocation Information</span>
          </div>

          {row.isUnallocated ? (
            <div className="rounded-xl bg-rose-50/85 border border-rose-200/80 p-3.5 text-xs text-rose-800 space-y-1">
              <p className="font-semibold">Faculty Not Allocated (Administrative Action Required)</p>
              <p className="text-rose-700 leading-relaxed">
                No approved faculty allocation exists for this subject in the selected academic
                context. Assign a primary faculty member in Subject Management before tracking
                submission compliance.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <p className="text-[11px] text-[#64748B]">Assigned Primary Faculty</p>
                <p className="font-semibold text-[#172554] mt-0.5">
                  {row.assignedFacultyLabel || '—'}
                </p>
                {row.assignedFacultyEmail && (
                  <p className="text-[11px] text-[#64748B] mt-0.5">{row.assignedFacultyEmail}</p>
                )}
              </div>
              <div>
                <p className="text-[11px] text-[#64748B]">Batch & Submission Status</p>
                <p className="font-semibold text-[#172554] mt-0.5">
                  {row.batch || 'General'} · Awaiting Submission
                </p>
                {row.allocation?.updatedAt && (
                  <p className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                    Allocated {formatDateTime(row.allocation.updatedAt)}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="rounded-xl bg-slate-50/85 border border-slate-200/80 px-3.5 py-2.5 text-xs text-[#64748B]">
          No question paper has been submitted for{' '}
          <strong className="text-[#172554]">{getSessionalLabel(row.sessional)}</strong> yet. Once
          submitted through the Faculty Question Paper Builder, its PDF, academic mapping, and
          blueprint snapshot will appear here automatically.
        </div>

        <div className="flex items-center justify-end gap-2">
          {onManageAllocations && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onManageAllocations();
              }}
              className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>Manage Faculty Allocations</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
