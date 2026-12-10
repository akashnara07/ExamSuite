import React from 'react';
import { CheckCircle2, HelpCircle, ListChecks } from 'lucide-react';
import type { McqOption, McqOptionKey } from '../types/exam';
import { MCQ_OPTION_KEYS, normalizeMcqOptions } from '../rules/pci2026';
import { RichQuestionEditor } from './RichQuestionEditor';
import { FormattedQuestionContent } from '../utils/richText';

interface McqOptionsEditorProps {
  options: McqOption[];
  correctOption: McqOptionKey | null;
  explanation?: string;
  onOptionsChange: (nextOptions: McqOption[]) => void;
  onCorrectOptionChange: (key: McqOptionKey) => void;
  onExplanationChange: (value: string) => void;
  /** Changing this key resets option rich-text editors (e.g., on Save & Add Another) */
  resetKey?: string | number;
  errorMessage?: string;
  missingKeys?: McqOptionKey[];
  missingCorrectAnswer?: boolean;
  compact?: boolean;
  idPrefix?: string;
}

/**
 * Structured 4-option (A–D) MCQ Answer Editor automatically rendered whenever a question
 * carries 1 mark. Every option supports scientific rich text (chemical formulas, subscripts,
 * superscripts, Greek symbols, LaTeX equations, and structures).
 */
export const McqOptionsEditor: React.FC<McqOptionsEditorProps> = ({
  options,
  correctOption,
  explanation = '',
  onOptionsChange,
  onCorrectOptionChange,
  onExplanationChange,
  resetKey = 0,
  errorMessage,
  missingKeys = [],
  missingCorrectAnswer = false,
  compact = false,
  idPrefix = 'mcq',
}) => {
  const normalized = normalizeMcqOptions(options);

  const handleOptionEdit = (
    key: McqOptionKey,
    text: string,
    formattedHtml: string
  ) => {
    const next = normalized.map((opt) =>
      opt.key === key
        ? {
            key,
            text,
            formattedHtml: formattedHtml || undefined,
          }
        : opt
    );
    onOptionsChange(next);
  };

  return (
    <div className={compact ? 'space-y-2.5' : 'space-y-3.5'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-xl icon-glass-cyan flex items-center justify-center shrink-0">
            <ListChecks className="w-3.5 h-3.5" />
          </div>
          <div>
            <p className="text-xs font-bold text-[#172554]">
              Answer Options (A–D) &amp; Correct Answer{' '}
              <span className="text-rose-500">*</span>
            </p>
            <p className="text-[11px] text-[#64748B]">
              1-mark questions are automatically structured as Multiple Choice Questions. Select one correct option.
            </p>
          </div>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold border ${
            correctOption
              ? 'bg-emerald-50/90 border-emerald-200 text-emerald-700'
              : missingCorrectAnswer
              ? 'bg-rose-50/90 border-rose-200 text-rose-700'
              : 'bg-[#EEF5FF]/90 border-[#C5DCFF] text-[#2563EB]'
          }`}
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>
            {correctOption
              ? `Correct Answer: Option ${correctOption}`
              : 'Select Correct Answer'}
          </span>
        </span>
      </div>

      {/* 4 Structured Option Cards (A, B, C, D) */}
      <div
        className="grid grid-cols-1 gap-2.5"
        role="radiogroup"
        aria-label="Select correct MCQ answer option"
      >
        {MCQ_OPTION_KEYS.map((key) => {
          const opt = normalized.find((o) => o.key === key) ?? {
            key,
            text: '',
            formattedHtml: undefined,
          };
          const isCorrect = correctOption === key;
          const isMissing = missingKeys.includes(key);

          return (
            <div
              key={key}
              className={`rounded-2xl border transition-all ${
                compact ? 'p-2.5' : 'p-3'
              } ${
                isCorrect
                  ? 'bg-emerald-50/55 border-emerald-300/90 shadow-[0_6px_18px_-10px_rgba(16,185,129,0.45)]'
                  : isMissing
                  ? 'bg-rose-50/40 border-rose-300'
                  : 'bg-white/70 border-white/95'
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-start gap-2.5">
                {/* Single-select Correct Answer Control */}
                <label
                  htmlFor={`${idPrefix}-correct-${key}`}
                  className={`inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl border text-xs font-semibold shrink-0 cursor-pointer transition-colors ${
                    isCorrect
                      ? 'bg-emerald-600 border-emerald-600 text-white shadow-2xs'
                      : missingCorrectAnswer
                      ? 'bg-white/90 border-rose-300 text-[#172554] hover:border-emerald-400'
                      : 'bg-white/90 border-slate-200/90 text-[#172554] hover:border-[#3975E8]'
                  }`}
                >
                  <input
                    id={`${idPrefix}-correct-${key}`}
                    type="radio"
                    name={`${idPrefix}-correct-answer`}
                    value={key}
                    checked={isCorrect}
                    onChange={() => onCorrectOptionChange(key)}
                    className="sr-only"
                  />
                  <span
                    className={`w-5 h-5 rounded-md font-mono-num text-[11px] font-bold flex items-center justify-center ${
                      isCorrect
                        ? 'bg-white/20 text-white'
                        : 'bg-[#EEF5FF] text-[#1D5EC8]'
                    }`}
                  >
                    {key}
                  </span>
                  <span className="text-[11px]">
                    {isCorrect ? 'Correct' : 'Mark Correct'}
                  </span>
                </label>

                {/* Rich-text Scientific Option Editor */}
                <div className="flex-1 min-w-0">
                  <RichQuestionEditor
                    id={`${idPrefix}-option-${key}`}
                    resetKey={`${resetKey}-${key}`}
                    initialHtml={opt.formattedHtml}
                    initialText={opt.text}
                    placeholder={`Enter Option ${key}… (supports chemical formulas, superscripts/subscripts & equations)`}
                    hasError={isMissing}
                    optionMode
                    ariaLabel={`Option ${key}`}
                    onChange={({ text, formattedHtml }) =>
                      handleOptionEdit(key, text, formattedHtml)
                    }
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {errorMessage && (
        <p className="text-xs font-semibold text-rose-600">{errorMessage}</p>
      )}

      {/* Optional Faculty-Only Explanation */}
      <div className="space-y-1 pt-0.5">
        <label
          htmlFor={`${idPrefix}-explanation`}
          className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-[#475569]"
        >
          <HelpCircle className="w-3.5 h-3.5 text-[#3975E8]" />
          <span>Answer Explanation / Faculty Note (Optional)</span>
          <span className="font-normal text-[#64748B]">
            · Faculty reference only — never printed on student question papers or PDFs
          </span>
        </label>
        <textarea
          id={`${idPrefix}-explanation`}
          rows={compact ? 2 : 2}
          value={explanation}
          onChange={(e) => onExplanationChange(e.target.value)}
          placeholder="Optional rationale, textbook reference, or key calculation note for faculty review…"
          className="glass-input w-full rounded-xl px-3 py-2 text-xs text-[#172554] resize-y"
        />
      </div>
    </div>
  );
};

interface McqOptionsDisplayProps {
  options?: McqOption[] | null;
  correctOption?: McqOptionKey | null;
  explanation?: string;
  /**
   * When true, highlights the correct answer key and shows optional faculty explanation.
   * MUST ALWAYS remain false for student-facing question paper previews and PDF exports.
   */
  showAnswerKey?: boolean;
  compact?: boolean;
}

/**
 * Clean read-only renderer for MCQ options A–D in Question Bank, Paper Builder, and Drawer.
 */
export const McqOptionsDisplay: React.FC<McqOptionsDisplayProps> = ({
  options,
  correctOption,
  explanation,
  showAnswerKey = false,
  compact = false,
}) => {
  const populated = normalizeMcqOptions(options).filter((o) => o.text.trim().length > 0);
  if (populated.length === 0) return null;

  return (
    <div className={compact ? 'space-y-1.5 pt-1' : 'space-y-2 pt-1.5'}>
      <div
        className={`grid grid-cols-1 sm:grid-cols-2 ${
          compact ? 'gap-1.5' : 'gap-2'
        }`}
      >
        {normalizeMcqOptions(options).map((opt) => {
          const isCorrect = showAnswerKey && correctOption === opt.key;
          return (
            <div
              key={opt.key}
              className={`rounded-xl border px-2.5 py-1.5 flex items-start gap-2 text-xs ${
                isCorrect
                  ? 'bg-emerald-50/90 border-emerald-300 text-emerald-950'
                  : 'bg-white/80 border-slate-200/80 text-[#172554]'
              }`}
            >
              <span
                className={`font-mono-num text-[11px] font-bold px-1.5 py-0.5 rounded-md shrink-0 ${
                  isCorrect
                    ? 'bg-emerald-600 text-white'
                    : 'bg-[#EEF5FF] text-[#1D5EC8]'
                }`}
              >
                {opt.key}
              </span>
              <div className="flex-1 min-w-0 leading-relaxed">
                {opt.text.trim() ? (
                  <FormattedQuestionContent
                    text={opt.text}
                    formattedHtml={opt.formattedHtml}
                  />
                ) : (
                  <span className="italic text-[#94A3B8]">Empty option</span>
                )}
              </div>
              {isCorrect && (
                <span className="shrink-0 text-[10px] font-bold text-emerald-700 bg-emerald-100/90 px-1.5 py-0.5 rounded-md">
                  Answer
                </span>
              )}
            </div>
          );
        })}
      </div>

      {showAnswerKey && explanation?.trim() && (
        <div className="rounded-xl bg-[#F6F8FF]/90 border border-[#DCE6FF] px-3 py-2 text-[11px] text-[#475569] leading-relaxed">
          <span className="font-semibold text-[#172554]">Faculty Note: </span>
          {explanation.trim()}
        </div>
      )}
    </div>
  );
};
