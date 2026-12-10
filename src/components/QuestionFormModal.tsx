import React, { useMemo, useState } from 'react';
import { X, Save, AlertTriangle, Lock } from 'lucide-react';
import {
  createEmptyMcqOptions,
  deriveQuestionFormat,
  extractCloAcademicFields,
  formatSessionDisplay,
  isMcqMarks,
  normalizeMcqOptions,
  resolveQuestionSection,
  unitLabel,
  validateMcqFields,
} from '../rules/pci2026';
import { generateId } from '../services/db';
import type {
  AssessmentLevel,
  AuthUser,
  ExamSection,
  McqOption,
  McqOptionKey,
  QuestionRecord,
  Subject,
  UnitNumber,
} from '../types/exam';
import { McqOptionsEditor } from './McqOptionsEditor';
import { QuestionAcademicMappingSection } from './QuestionAcademicMappingSection';
import { RichQuestionEditor } from './RichQuestionEditor';

export interface QuestionFormResult {
  question: QuestionRecord;
  saveToCommonBank: boolean;
}

interface QuestionFormModalProps {
  subject: Subject;
  user: AuthUser;
  existingQuestions: QuestionRecord[];
  initialQuestion?: QuestionRecord | null;
  lockedSection?: ExamSection;
  lockedUnit?: UnitNumber;
  lockedMarks?: number;
  slotContextLabel?: string;
  showSaveToBankOption?: boolean;
  defaultSaveToBank?: boolean;
  onSubmit: (result: QuestionFormResult) => Promise<void> | void;
  onClose: () => void;
}

const STANDARD_MARKS = [1, 2, 3, 4, 5, 7, 10];

export const QuestionFormModal: React.FC<QuestionFormModalProps> = ({
  subject,
  user,
  existingQuestions,
  initialQuestion,
  lockedSection,
  lockedUnit,
  lockedMarks,
  slotContextLabel,
  showSaveToBankOption = false,
  defaultSaveToBank = true,
  onSubmit,
  onClose,
}) => {
  const [unitNumber, setUnitNumber] = useState<UnitNumber>(
    lockedUnit ?? initialQuestion?.unitNumber ?? 1
  );
  const [topicId, setTopicId] = useState<string>(initialQuestion?.topicId ?? '');
  const [text, setText] = useState<string>(initialQuestion?.text ?? '');
  const [formattedHtml, setFormattedHtml] = useState<string>(
    initialQuestion?.formattedHtml ?? ''
  );
  const [marks, setMarks] = useState<number>(lockedMarks ?? initialQuestion?.marks ?? 3);
  const [mcqOptions, setMcqOptions] = useState<McqOption[]>(() =>
    initialQuestion?.mcqOptions?.length
      ? normalizeMcqOptions(initialQuestion.mcqOptions)
      : createEmptyMcqOptions()
  );
  const [correctOption, setCorrectOption] = useState<McqOptionKey | null>(
    initialQuestion?.correctOption ?? null
  );
  const [mcqExplanation, setMcqExplanation] = useState<string>(
    initialQuestion?.mcqExplanation ?? ''
  );
  const [cloId, setCloId] = useState<string>(
    initialQuestion?.cloId ?? subject.clos[0]?.id ?? ''
  );
  const [assessmentLevel, setAssessmentLevel] = useState<AssessmentLevel>(
    initialQuestion?.assessmentLevel ?? 'L1'
  );
  const [saveToBank, setSaveToBank] = useState<boolean>(defaultSaveToBank);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const isMcq = isMcqMarks(marks);

  const selectedUnit = useMemo(
    () => subject.units.find((u) => u.unitNumber === unitNumber),
    [subject.units, unitNumber]
  );

  const selectedClo = useMemo(
    () => subject.clos.find((c) => c.id === cloId) ?? null,
    [subject.clos, cloId]
  );

  const duplicateMatch = useMemo(() => {
    const normalized = text.trim().toLowerCase().replace(/\s+/g, ' ');
    if (normalized.length < 15) return null;
    return (
      existingQuestions.find(
        (q) =>
          q.subjectId === subject.id &&
          !q.archived &&
          q.id !== initialQuestion?.id &&
          q.text.trim().toLowerCase().replace(/\s+/g, ' ') === normalized
      ) ?? null
    );
  }, [text, existingQuestions, subject.id, initialQuestion?.id]);

  const handleUnitChange = (newUnit: UnitNumber) => {
    setUnitNumber(newUnit);
    setTopicId('');
  };

  const handleTopicChange = (nextTopicId: string) => {
    setTopicId(nextTopicId);
    const chosen = selectedUnit?.topics.find((t) => t.id === nextTopicId);
    if (chosen?.verifiedCloId && subject.clos.some((c) => c.id === chosen.verifiedCloId)) {
      setCloId(chosen.verifiedCloId);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!text.trim()) {
      setError('Please enter the question statement.');
      return;
    }
    if (marks < 1 || marks > 20 || !Number.isInteger(marks)) {
      setError('Marks must be a whole number between 1 and 20.');
      return;
    }
    if (isMcq) {
      const mcqCheck = validateMcqFields(mcqOptions, correctOption);
      if (!mcqCheck.valid) {
        setError(mcqCheck.errorMessage ?? 'Complete all four options (A–D) and select one correct answer.');
        return;
      }
    }
    if (subject.clos.length > 0 && !selectedClo) {
      setError('Please select a Course Learning Outcome (CLO) from the LOCF list.');
      return;
    }

    const matchedTopic = selectedUnit?.topics.find((t) => t.id === topicId);
    const topicDisplay = matchedTopic ? formatSessionDisplay(matchedTopic) : null;
    const cloAcademic = extractCloAcademicFields(selectedClo);
    const now = new Date().toISOString();
    const cleanedOptions = isMcq
      ? normalizeMcqOptions(mcqOptions).map((opt) => ({
          key: opt.key,
          text: opt.text.trim(),
          formattedHtml: opt.formattedHtml?.trim() || undefined,
        }))
      : undefined;

    const baseRecord: QuestionRecord = {
      id: initialQuestion?.id ?? generateId('q'),
      programme: subject.programme,
      regulation: subject.regulation,
      subjectId: subject.id,
      subjectCode: subject.code,
      section: lockedSection ?? initialQuestion?.section,
      unitNumber,
      topicId: matchedTopic?.id ?? '',
      sessionCode: topicDisplay?.sessionCode || undefined,
      topicTitle: topicDisplay?.fullLabel ?? '',
      text: text.trim(),
      formattedHtml: formattedHtml.trim() || undefined,
      questionFormat: deriveQuestionFormat(marks),
      mcqOptions: cleanedOptions,
      correctOption: isMcq ? correctOption : null,
      mcqExplanation: isMcq ? mcqExplanation.trim() || undefined : undefined,
      questionType: initialQuestion?.questionType,
      marks,
      cloId: selectedClo?.id ?? '',
      cloCode: selectedClo?.code ?? '',
      cloLevel: cloAcademic.cloLevel || undefined,
      expectedProficiency: cloAcademic.expectedProficiency,
      expectedAttainment: cloAcademic.expectedAttainment,
      assessmentLevel,
      poMappings: selectedClo ? [...selectedClo.poMappings] : [],
      psoMappings: selectedClo ? [...selectedClo.psoMappings] : [],
      depthOfAttainment: cloAcademic.depth,
      createdBy: initialQuestion?.createdBy ?? user.username,
      createdByUid: initialQuestion?.createdByUid ?? user.id,
      createdAt: initialQuestion?.createdAt ?? now,
      updatedAt: now,
      archived: initialQuestion?.archived ?? false,
      usedInSubmissionIds: initialQuestion?.usedInSubmissionIds ?? [],
    };
    const record: QuestionRecord = {
      ...baseRecord,
      section: baseRecord.section ?? resolveQuestionSection(baseRecord, subject.credits),
    };

    setSaving(true);
    try {
      await onSubmit({ question: record, saveToCommonBank: saveToBank });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6">
      <div
        className="fixed inset-0 bg-[#172554]/25 backdrop-blur-md"
        onClick={onClose}
        aria-hidden="true"
      />
      <form
        onSubmit={handleSave}
        role="dialog"
        aria-modal="true"
        aria-label={initialQuestion ? 'Edit Question' : 'Create Question'}
        className="relative z-10 glass-panel-strong rounded-3xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        <div className="px-6 py-4 border-b hairline-divider flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-bold text-[#172554] truncate">
              {slotContextLabel
                ? `${initialQuestion ? 'Edit' : 'Create'} Question · ${slotContextLabel}`
                : initialQuestion
                ? 'Edit Question'
                : 'Add Question to Common Bank'}
            </h2>
            <p className="text-xs text-[#64748B] truncate mt-0.5">
              {subject.programme} → {subject.regulation} → {subject.code} — {subject.name}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="glass-btn rounded-xl p-2 text-[#64748B] hover:text-[#172554] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Marks Allocation */}
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="w-44">
              <label className="block text-xs font-semibold text-[#172554] mb-1 flex items-center gap-1">
                <span>Marks *</span>
                {lockedMarks && <Lock className="w-3 h-3 text-[#3975E8]" />}
              </label>
              {lockedMarks ? (
                <input
                  type="number"
                  value={lockedMarks}
                  disabled
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs tabular-nums opacity-75"
                />
              ) : (
                <select
                  value={marks}
                  onChange={(e) => setMarks(Number(e.target.value))}
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs tabular-nums"
                >
                  {STANDARD_MARKS.map((m) => (
                    <option key={m} value={m}>
                      {m} Mark{m === 1 ? '' : 's'}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <span className="text-[11px] font-medium text-[#475569] bg-white/75 border border-white/90 rounded-lg px-2.5 py-1.5">
              {isMcq
                ? '1-Mark Multiple Choice Question (MCQ)'
                : `${marks}-Mark Descriptive Question`}
            </span>
          </div>

          {/* Question Statement */}
          <div>
            <label
              htmlFor="q-text"
              className="block text-xs font-semibold text-[#172554] mb-1.5"
            >
              {isMcq ? 'Question Statement *' : 'Question Text *'}
            </label>
            <RichQuestionEditor
              id="q-text"
              initialHtml={initialQuestion?.formattedHtml}
              initialText={initialQuestion?.text}
              resetKey={initialQuestion?.id ?? 'new-modal'}
              placeholder={
                isMcq
                  ? 'Write the 1-mark MCQ question statement…'
                  : 'Write the complete, clear academic question…'
              }
              compact
              onChange={({ text: nextText, formattedHtml: nextHtml }) => {
                setText(nextText);
                setFormattedHtml(nextHtml);
              }}
            />
            {duplicateMatch && (
              <div className="mt-2 flex items-start gap-2 rounded-xl bg-amber-50/90 border border-amber-200 px-3 py-2 text-[11px] text-amber-900">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  An identical question already exists in {subject.code} (
                  {unitLabel(duplicateMatch.unitNumber)}, {duplicateMatch.marks}M, by @
                  {duplicateMatch.createdBy}). Avoid duplicate creation unless intended.
                </span>
              </div>
            )}
          </div>

          {/* Automatic MCQ Options Editor for 1-mark questions */}
          {isMcq && (
            <McqOptionsEditor
              options={mcqOptions}
              correctOption={correctOption}
              explanation={mcqExplanation}
              resetKey={initialQuestion?.id ?? 'new-modal'}
              onOptionsChange={setMcqOptions}
              onCorrectOptionChange={setCorrectOption}
              onExplanationChange={setMcqExplanation}
              compact
            />
          )}

          {/* Shared Academic Mapping Section */}
          <QuestionAcademicMappingSection
            subject={subject}
            unitNumber={unitNumber}
            lockedUnit={lockedUnit}
            topicId={topicId}
            assessmentLevel={assessmentLevel}
            cloId={cloId}
            onUnitChange={(u) => {
              if (u) handleUnitChange(u);
            }}
            onTopicChange={handleTopicChange}
            onAssessmentLevelChange={setAssessmentLevel}
            onCloChange={setCloId}
            compact
          />

          {showSaveToBankOption && (
            <label className="flex items-center gap-2.5 text-xs text-[#172554] cursor-pointer select-none pt-1">
              <input
                type="checkbox"
                checked={saveToBank}
                onChange={(e) => setSaveToBank(e.target.checked)}
                className="w-4 h-4 rounded accent-[#3975E8]"
              />
              <span>
                Also save this question to the <strong>common department Question Bank</strong> for{' '}
                {subject.code}
              </span>
            </label>
          )}

          {error && (
            <p role="alert" className="text-xs text-red-700 font-medium">
              {error}
            </p>
          )}
        </div>

        <div className="px-6 py-4 border-t hairline-divider flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving…' : initialQuestion ? 'Update Question' : 'Save Question'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
