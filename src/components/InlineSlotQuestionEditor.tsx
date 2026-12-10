import React, { useMemo, useState } from 'react';
import { Plus, Check, Info, Lock, AlertCircle } from 'lucide-react';
import {
  createEmptyMcqOptions,
  deriveQuestionFormat,
  extractCloAcademicFields,
  formatSessionDisplay,
  isMcqMarks,
  normalizeMcqOptions,
  unitLabel,
  validateMcqFields,
} from '../rules/pci2026';
import type {
  AssessmentLevel,
  ExamSection,
  McqOption,
  McqOptionKey,
  PaperSubpartContent,
  QuestionFormat,
  Subject,
  UnitNumber,
} from '../types/exam';
import { RichQuestionEditor } from './RichQuestionEditor';
import { QuestionAcademicMappingSection } from './QuestionAcademicMappingSection';
import { McqOptionsEditor } from './McqOptionsEditor';

export interface InlineSlotQuestionPayload {
  text: string;
  formattedHtml?: string;
  questionFormat: QuestionFormat;
  mcqOptions?: McqOption[];
  correctOption?: McqOptionKey | null;
  mcqExplanation?: string;
  unitNumber: UnitNumber;
  topicId: string;
  sessionCode?: string;
  topicTitle: string;
  assessmentLevel: AssessmentLevel;
  cloId: string;
  cloCode: string;
  cloLevel?: string;
  expectedProficiency?: number | null;
  expectedAttainment?: number | null;
  poMappings: Subject['clos'][number]['poMappings'];
  psoMappings: Subject['clos'][number]['psoMappings'];
  depthOfAttainment: string;
  saveToCommonBank: boolean;
}

interface InlineSlotQuestionEditorProps {
  subject: Subject;
  slotId: string;
  section: ExamSection;
  subpart: PaperSubpartContent;
  isEditingExisting: boolean;
  onSave: (payload: InlineSlotQuestionPayload) => Promise<void> | void;
  onCancel: () => void;
}

export const InlineSlotQuestionEditor: React.FC<InlineSlotQuestionEditorProps> = ({
  subject,
  slotId,
  section,
  subpart,
  isEditingExisting,
  onSave,
  onCancel,
}) => {
  const lockedUnit = subpart.requiredUnit;
  const lockedMarks = subpart.requiredMarks;
  const isMcq = isMcqMarks(lockedMarks);
  const derivedFormat = deriveQuestionFormat(lockedMarks);

  const [text, setText] = useState<string>(subpart.text || '');
  const [formattedHtml, setFormattedHtml] = useState<string>(subpart.formattedHtml || '');

  const [mcqOptions, setMcqOptions] = useState<McqOption[]>(() =>
    isMcq ? normalizeMcqOptions(subpart.mcqOptions) : createEmptyMcqOptions()
  );
  const [correctOption, setCorrectOption] = useState<McqOptionKey | null>(
    isMcq ? subpart.correctOption ?? null : null
  );
  const [mcqExplanation, setMcqExplanation] = useState<string>(
    subpart.mcqExplanation || ''
  );

  const [topicId, setTopicId] = useState<string>(subpart.topicId || '');
  const [assessmentLevel, setAssessmentLevel] = useState<AssessmentLevel>(
    subpart.assessmentLevel || 'L1'
  );
  const [cloId, setCloId] = useState<string>(
    subpart.cloId || subject.clos[0]?.id || ''
  );
  const [saveToCommonBank, setSaveToCommonBank] = useState<boolean>(!isEditingExisting);
  const [error, setError] = useState<string | null>(null);
  const [mcqMissingKeys, setMcqMissingKeys] = useState<McqOptionKey[]>([]);
  const [mcqMissingCorrect, setMcqMissingCorrect] = useState(false);
  const [saving, setSaving] = useState(false);

  const unitDef = useMemo(
    () => subject.units.find((u) => u.unitNumber === lockedUnit),
    [subject.units, lockedUnit]
  );

  const selectedClo = useMemo(
    () => subject.clos.find((c) => c.id === cloId) ?? null,
    [subject.clos, cloId]
  );

  const cloAcademic = useMemo(
    () => extractCloAcademicFields(selectedClo),
    [selectedClo]
  );

  const handleTopicChange = (nextId: string) => {
    setTopicId(nextId);
    const chosen = unitDef?.topics.find((t) => t.id === nextId);
    if (chosen?.verifiedCloId && subject.clos.some((c) => c.id === chosen.verifiedCloId)) {
      setCloId(chosen.verifiedCloId);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMcqMissingKeys([]);
    setMcqMissingCorrect(false);

    if (!text.trim()) {
      setError(
        isMcq
          ? 'Enter the MCQ question statement before adding it to this slot.'
          : 'Enter the question text before adding it to this slot.'
      );
      return;
    }

    if (isMcq) {
      const mcqCheck = validateMcqFields(mcqOptions, correctOption);
      if (!mcqCheck.valid) {
        setMcqMissingKeys(mcqCheck.missingKeys);
        setMcqMissingCorrect(!mcqCheck.hasCorrectOption);
        setError(
          mcqCheck.errorMessage ??
            'Enter all 4 MCQ options (A–D) and select one correct answer.'
        );
        return;
      }
    }

    if (unitDef && unitDef.topics.length > 0 && !topicId) {
      setError(`Select an LOCF syllabus content session for ${unitLabel(lockedUnit)}.`);
      return;
    }

    if (subject.clos.length > 0 && !selectedClo) {
      setError('Select a Course Outcome (CLO) from the subject curriculum.');
      return;
    }

    const matchedTopic = unitDef?.topics.find((t) => t.id === topicId);
    const topicDisplay = matchedTopic ? formatSessionDisplay(matchedTopic) : null;

    const normalizedOptions = isMcq
      ? normalizeMcqOptions(mcqOptions).map((opt) => ({
          key: opt.key,
          text: opt.text.trim(),
          formattedHtml: opt.formattedHtml?.trim() || undefined,
        }))
      : undefined;

    setSaving(true);
    try {
      await onSave({
        text: text.trim(),
        formattedHtml: formattedHtml.trim() || undefined,
        questionFormat: derivedFormat,
        mcqOptions: normalizedOptions,
        correctOption: isMcq ? correctOption : undefined,
        mcqExplanation: isMcq && mcqExplanation.trim() ? mcqExplanation.trim() : undefined,
        unitNumber: lockedUnit,
        topicId: matchedTopic?.id ?? '',
        sessionCode: topicDisplay?.sessionCode || undefined,
        topicTitle: topicDisplay?.fullLabel ?? '',
        assessmentLevel,
        cloId: selectedClo?.id ?? '',
        cloCode: selectedClo?.code ?? '',
        cloLevel: cloAcademic.cloLevel || undefined,
        expectedProficiency: cloAcademic.expectedProficiency,
        expectedAttainment: cloAcademic.expectedAttainment,
        poMappings: selectedClo ? [...selectedClo.poMappings] : [],
        psoMappings: selectedClo ? [...selectedClo.psoMappings] : [],
        depthOfAttainment: cloAcademic.depth,
        saveToCommonBank,
      });
    } finally {
      setSaving(false);
    }
  };

  const resetKey = `${slotId}-${subpart.subpartLabel}-${isEditingExisting ? 'edit' : 'new'}`;

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-3 rounded-2xl bg-white/85 border border-[#3975E8]/22 p-4 space-y-4 shadow-sm"
    >
      {/* Question Text + Shared Scientific Rich-Text Editor */}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
          <label
            htmlFor={`inline-editor-${resetKey}`}
            className="text-xs font-semibold text-[#172554]"
          >
            {isMcq ? 'Question Statement' : 'Question Text'}{' '}
            <span className="text-rose-500">*</span>
          </label>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#64748B]">
            <Lock className="w-3 h-3 text-[#3975E8]" />
            <span>
              Section {section} · {lockedMarks} Mark{lockedMarks === 1 ? '' : 's'} ·{' '}
              {unitLabel(lockedUnit)} ·{' '}
              <strong className="text-[#1D5EC8]">
                {isMcq ? 'MCQ (Auto)' : 'Descriptive'}
              </strong>
            </span>
          </span>
        </div>

        <RichQuestionEditor
          id={`inline-editor-${resetKey}`}
          initialHtml={subpart.formattedHtml}
          initialText={subpart.text}
          resetKey={resetKey}
          placeholder={
            isMcq
              ? 'Enter the MCQ question statement… (supports equations, chemical formulas, symbols & structures)'
              : 'Enter the question here… (supports equations, chemical formulas, symbols, tables, structures, and Word paste)'
          }
          hasError={Boolean(error && !text.trim())}
          compact
          onChange={({ text: nextText, formattedHtml: nextHtml }) => {
            setText(nextText);
            setFormattedHtml(nextHtml);
            if (error) setError(null);
          }}
        />
      </div>

      {/* Automatic 1-Mark MCQ Options & Single Correct Answer */}
      {isMcq && (
        <div className="pt-2 border-t hairline-divider">
          <McqOptionsEditor
            options={mcqOptions}
            correctOption={correctOption}
            explanation={mcqExplanation}
            resetKey={resetKey}
            missingKeys={mcqMissingKeys}
            missingCorrectAnswer={mcqMissingCorrect}
            compact
            idPrefix={`inline-mcq-${resetKey}`}
            onOptionsChange={(nextOpts) => {
              setMcqOptions(nextOpts);
              setMcqMissingKeys([]);
              if (error) setError(null);
            }}
            onCorrectOptionChange={(key) => {
              setCorrectOption(key);
              setMcqMissingCorrect(false);
              if (error) setError(null);
            }}
            onExplanationChange={setMcqExplanation}
          />
        </div>
      )}

      {/* Shared Academic Mapping Section (Unit [Locked] · Syllabus Content · Level · CLO + Read-only PO/PSO) */}
      <QuestionAcademicMappingSection
        subject={subject}
        unitNumber={lockedUnit}
        lockedUnit={lockedUnit}
        topicId={topicId}
        assessmentLevel={assessmentLevel}
        cloId={cloId}
        onTopicChange={(nextId) => {
          handleTopicChange(nextId);
          if (error) setError(null);
        }}
        onAssessmentLevelChange={setAssessmentLevel}
        onCloChange={(nextCloId) => {
          setCloId(nextCloId);
          if (error) setError(null);
        }}
        compact
        idPrefix={`inline-${resetKey}`}
      />

      {error && (
        <div
          role="alert"
          className="rounded-xl bg-rose-50/90 border border-rose-200 px-3 py-2 text-xs text-rose-700 font-medium flex items-center gap-2"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Footer Row: Save to Common Question Bank + Cancel / Add Question */}
      <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
        <label className="inline-flex items-center gap-2 text-xs text-[#172554] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={saveToCommonBank}
            onChange={(e) => setSaveToCommonBank(e.target.checked)}
            className="w-4 h-4 rounded accent-[#3975E8]"
          />
          <span className="font-medium">Save to Common Question Bank</span>
          <span
            title="When checked, this question is also stored in the shared department Question Bank for future papers. Leave unchecked to keep it only in this paper."
            className="text-[#64748B] hover:text-[#3975E8]"
          >
            <Info className="w-3.5 h-3.5" />
          </span>
        </label>

        <div className="flex items-center gap-2 ml-auto">
          <button
            type="button"
            onClick={onCancel}
            className="glass-btn rounded-xl px-4 py-1.5 text-xs font-semibold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="glass-btn-primary rounded-xl px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            {isEditingExisting ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            <span>
              {saving
                ? 'Saving…'
                : isEditingExisting
                ? 'Update Question'
                : 'Add Question'}
            </span>
          </button>
        </div>
      </div>
    </form>
  );
};
