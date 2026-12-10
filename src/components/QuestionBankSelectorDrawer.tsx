import React, { useMemo, useState } from 'react';
import {
  X,
  Search,
  BookOpen,
  CheckCircle2,
  AlertCircle,
  Filter,
  Plus,
} from 'lucide-react';
import {
  getEffectiveQuestionFormat,
  isMcqMarks,
  isQuestionCompatibleWithSlot,
  resolveQuestionSection,
  unitLabel,
} from '../rules/pci2026';
import type {
  AssessmentLevel,
  CreditSessionalBlueprint,
  ExamSection,
  QuestionRecord,
  Subject,
  UnitNumber,
} from '../types/exam';
import { FormattedQuestionContent } from '../utils/richText';
import { AlignmentStatusBadge } from './AlignmentStatusBadge';
import { McqOptionsDisplay } from './McqOptionsEditor';

interface QuestionBankSelectorDrawerProps {
  subject: Subject;
  blueprint: CreditSessionalBlueprint;
  questions: QuestionRecord[];
  activeSlotId: string;
  activeSubpartLabel: string;
  activeSection: ExamSection;
  requiredUnit: UnitNumber;
  requiredMarks: number;
  /** Map of already-used sourceQuestionId -> slot label (e.g. "Q1") to prevent duplicate selection */
  usedQuestionIds: Map<string, string>;
  /** Set of normalized question texts already in other slots to prevent duplicate text */
  usedNormalizedTexts: Map<string, string>;
  onSelect: (question: QuestionRecord) => void;
  onClose: () => void;
}

export const QuestionBankSelectorDrawer: React.FC<QuestionBankSelectorDrawerProps> = ({
  subject,
  blueprint,
  questions,
  activeSlotId,
  activeSubpartLabel,
  activeSection,
  requiredUnit,
  requiredMarks,
  usedQuestionIds,
  usedNormalizedTexts,
  onSelect,
  onClose,
}) => {
  const [search, setSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState<ExamSection | 'ALL'>(activeSection);
  const [unitFilter, setUnitFilter] = useState<UnitNumber | 'ALL'>(requiredUnit);
  const [levelFilter, setLevelFilter] = useState<AssessmentLevel | 'ALL'>('ALL');
  const [cloFilter, setCloFilter] = useState<string>('ALL');
  const [strictMarksOnly, setStrictMarksOnly] = useState<boolean>(true);

  const slotExpectsMcq = isMcqMarks(requiredMarks);
  const slotLabel = activeSubpartLabel
    ? `${activeSlotId}(${activeSubpartLabel})`
    : activeSlotId;

  const activeBankQuestions = useMemo(
    () => questions.filter((q) => q.subjectId === subject.id && !q.archived),
    [questions, subject.id]
  );

  const filteredQuestions = useMemo(() => {
    const query = search.trim().toLowerCase();
    return activeBankQuestions.filter((q) => {
      if (!blueprint.applicableUnits.includes(q.unitNumber)) return false;

      const resolvedSec = resolveQuestionSection(q, subject.credits);
      if (sectionFilter !== 'ALL' && resolvedSec !== sectionFilter) return false;
      if (unitFilter !== 'ALL' && q.unitNumber !== unitFilter) return false;
      if (strictMarksOnly && q.marks !== requiredMarks) return false;
      if (levelFilter !== 'ALL' && q.assessmentLevel !== levelFilter) return false;
      if (cloFilter !== 'ALL' && q.cloId !== cloFilter) return false;

      if (query) {
        const optionHay = (q.mcqOptions ?? []).map((o) => o.text).join(' ');
        const hay = `${q.text} ${optionHay} ${q.topicTitle} ${q.sessionCode ?? ''} ${q.cloCode}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [
    activeBankQuestions,
    blueprint.applicableUnits,
    subject.credits,
    sectionFilter,
    unitFilter,
    strictMarksOnly,
    requiredMarks,
    levelFilter,
    cloFilter,
    search,
  ]);

  const resetFiltersToSlot = () => {
    setSearch('');
    setSectionFilter(activeSection);
    setUnitFilter(requiredUnit);
    setLevelFilter('ALL');
    setCloFilter('ALL');
    setStrictMarksOnly(true);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Frosted backdrop */}
      <div
        className="fixed inset-0 bg-[#172554]/20 backdrop-blur-sm transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Spacious Slide-Over Drawer */}
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Select question from bank for ${slotLabel}`}
        className="relative z-10 w-full max-w-2xl h-full glass-panel-strong border-l border-white/95 shadow-2xl flex flex-col"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b hairline-divider flex items-start justify-between gap-3 bg-white/55">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <div className="icon-glass-blue w-8 h-8 rounded-xl flex items-center justify-center shrink-0">
                <BookOpen className="w-4 h-4" />
              </div>
              <h2 className="font-display text-lg font-bold text-[#172554] truncate">
                Select from Question Bank
              </h2>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="px-2.5 py-0.5 rounded-lg bg-[#3975E8]/12 text-[#3975E8] font-bold font-mono-num">
                Slot {slotLabel}
              </span>
              <span className="px-2.5 py-0.5 rounded-lg bg-white/85 border border-slate-200/80 text-[#172554] font-semibold">
                Section {activeSection}
              </span>
              <span className="px-2.5 py-0.5 rounded-lg bg-[#7657E8]/10 text-[#6045D6] font-semibold">
                Required: {unitLabel(requiredUnit)}
              </span>
              <span className="px-2.5 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200/70 font-semibold font-mono-num">
                {requiredMarks} Mark{requiredMarks === 1 ? '' : 's'} ·{' '}
                {slotExpectsMcq ? 'MCQ' : 'Descriptive'}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close question bank selector"
            className="glass-btn rounded-xl p-2 text-[#64748B] hover:text-[#172554] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search & Filters (Question Type filter removed) */}
        <div className="px-6 py-3.5 border-b hairline-divider bg-white/40 space-y-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by question text, MCQ option, syllabus session, or CLO…"
              className="glass-input w-full rounded-xl pl-9 pr-3 py-2 text-xs"
              autoFocus
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <select
              value={sectionFilter}
              onChange={(e) => setSectionFilter(e.target.value as ExamSection | 'ALL')}
              aria-label="Filter by section"
              className="glass-input rounded-xl px-2.5 py-1.5 text-[11px] font-medium"
            >
              <option value="ALL">All Sections</option>
              <option value="A">Section A</option>
              <option value="B">Section B</option>
              <option value="C">Section C</option>
            </select>

            <select
              value={unitFilter}
              onChange={(e) =>
                setUnitFilter(
                  e.target.value === 'ALL' ? 'ALL' : (Number(e.target.value) as UnitNumber)
                )
              }
              aria-label="Filter by unit"
              className="glass-input rounded-xl px-2.5 py-1.5 text-[11px] font-medium"
            >
              <option value="ALL">All Sessional Units</option>
              {blueprint.applicableUnits.map((u) => (
                <option key={u} value={u}>
                  {unitLabel(u)} {u === requiredUnit ? '(Slot Unit)' : ''}
                </option>
              ))}
            </select>

            <select
              value={levelFilter}
              onChange={(e) => setLevelFilter(e.target.value as AssessmentLevel | 'ALL')}
              aria-label="Filter by assessment level"
              className="glass-input rounded-xl px-2.5 py-1.5 text-[11px] font-medium"
            >
              <option value="ALL">All Levels</option>
              <option value="L1">L1</option>
              <option value="L2">L2</option>
              <option value="L3">L3</option>
            </select>

            <select
              value={cloFilter}
              onChange={(e) => setCloFilter(e.target.value)}
              aria-label="Filter by CLO"
              className="glass-input rounded-xl px-2.5 py-1.5 text-[11px] font-medium"
            >
              <option value="ALL">All CLOs</option>
              {subject.clos.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <label className="inline-flex items-center gap-1.5 text-[#475569] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={strictMarksOnly}
                onChange={(e) => setStrictMarksOnly(e.target.checked)}
                className="rounded accent-[#3975E8]"
              />
              <span>
                Match exact slot marks ({requiredMarks}M ·{' '}
                {slotExpectsMcq ? 'MCQ' : 'Descriptive'})
              </span>
            </label>
            <div className="flex items-center gap-2 text-[#64748B]">
              <span>
                Showing <strong className="text-[#172554]">{filteredQuestions.length}</strong>{' '}
                question{filteredQuestions.length === 1 ? '' : 's'}
              </span>
              <button
                type="button"
                onClick={resetFiltersToSlot}
                className="text-[#3975E8] hover:underline font-semibold cursor-pointer"
              >
                Reset
              </button>
            </div>
          </div>
        </div>

        {/* Question List */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {filteredQuestions.length === 0 ? (
            <div className="glass-panel rounded-2xl p-8 text-center space-y-2.5">
              <div className="w-11 h-11 rounded-2xl icon-glass-blue flex items-center justify-center mx-auto">
                <Filter className="w-5 h-5" />
              </div>
              <p className="text-sm font-semibold text-[#172554]">
                No matching questions found in the Question Bank
              </p>
              <p className="text-xs text-[#64748B] max-w-md mx-auto leading-relaxed">
                No active questions match {unitLabel(requiredUnit)}, {requiredMarks}M (
                {slotExpectsMcq ? 'MCQ' : 'Descriptive'}) in {subject.code}. You can relax filters
                above or close this panel and use <strong>Type a New Question</strong> directly
                inside {slotLabel}.
              </p>
            </div>
          ) : (
            filteredQuestions.map((q) => {
              const normText = q.text.trim().toLowerCase().replace(/\s+/g, ' ');
              const usedBySlot =
                usedQuestionIds.get(q.id) ??
                (normText.length >= 12 ? usedNormalizedTexts.get(normText) : undefined);
              const unitMatches = q.unitNumber === requiredUnit;
              const marksMatch = q.marks === requiredMarks;
              const compat = isQuestionCompatibleWithSlot(q, requiredUnit, requiredMarks);
              const isCompatible = compat.compatible;
              const isDisabled = Boolean(usedBySlot) || !isCompatible;
              const effectiveFormat = getEffectiveQuestionFormat(q);

              return (
                <div
                  key={q.id}
                  className={`rounded-2xl p-4 border transition-all space-y-2 ${
                    usedBySlot
                      ? 'bg-slate-50/75 border-slate-200/80 opacity-75'
                      : isCompatible
                      ? 'bg-white/85 hover:bg-white border-white/95 hover:border-[#3975E8]/40 shadow-xs'
                      : 'bg-amber-50/45 border-amber-200/70'
                  }`}
                >
                  {/* Full formatted question text */}
                  <div className="text-sm text-[#172554] leading-relaxed">
                    <FormattedQuestionContent text={q.text} formattedHtml={q.formattedHtml} />
                  </div>

                  {/* MCQ Options Preview (Faculty view — highlights correct answer) */}
                  {q.mcqOptions && q.mcqOptions.some((o) => o.text.trim()) && (
                    <McqOptionsDisplay
                      options={q.mcqOptions}
                      correctOption={q.correctOption}
                      showAnswerKey
                      compact
                    />
                  )}

                  {/* Format / Slot Incompatibility Explanation */}
                  {!usedBySlot && !isCompatible && compat.reason && (
                    <div className="rounded-xl bg-amber-50/90 border border-amber-200/80 px-2.5 py-1.5 text-[11px] text-amber-900 flex items-start gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                      <span>{compat.reason}</span>
                    </div>
                  )}

                  {/* Metadata & Action Row */}
                  <div className="pt-2 border-t hairline-divider flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className={`px-2 py-0.5 rounded-md font-semibold ${
                          unitMatches
                            ? 'bg-[#E9F2FF] text-[#1D5EC8]'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {unitLabel(q.unitNumber)}
                      </span>
                      {q.topicTitle && (
                        <span
                          className="px-2 py-0.5 rounded-md bg-slate-100/90 text-[#475569] max-w-[230px] truncate"
                          title={q.topicTitle}
                        >
                          {q.topicTitle}
                        </span>
                      )}
                      <span
                        className={`px-2 py-0.5 rounded-md font-mono-num font-semibold ${
                          marksMatch
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {q.marks}M · {effectiveFormat === 'mcq' ? 'MCQ' : 'Descriptive'}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-[#3975E8]/10 text-[#3975E8] font-mono-num font-semibold">
                        {q.assessmentLevel}
                      </span>
                      {q.cloCode && (
                        <span className="px-2 py-0.5 rounded-md bg-[#7657E8]/10 text-[#6045D6] font-mono-num font-semibold">
                          {q.cloCode}
                        </span>
                      )}
                      <AlignmentStatusBadge verification={q.verification} compact />
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {usedBySlot ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-xl">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Used in {usedBySlot}</span>
                        </span>
                      ) : !isCompatible ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 bg-amber-100/70 px-2.5 py-1 rounded-xl">
                          <AlertCircle className="w-3.5 h-3.5" />
                          <span>Incompatible</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={isDisabled}
                          onClick={() => onSelect(q)}
                          className="glass-btn-primary rounded-xl px-3.5 py-1.5 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Select</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
};
