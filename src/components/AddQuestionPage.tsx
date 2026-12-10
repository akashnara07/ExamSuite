import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Lock,
  Plus,
  Save,
} from 'lucide-react';
import {
  createEmptyMcqOptions,
  deriveQuestionFormat,
  extractCloAcademicFields,
  formatSessionDisplay,
  getSectionMarksForSubject,
  isMcqMarks,
  normalizeMcqOptions,
  resolveQuestionSection,
  toRomanNumeral,
  unitLabel,
  validateMcqFields,
} from '../rules/pci2026';
import type {
  AssessmentLevel,
  AuthUser,
  ExamSection,
  McqOption,
  McqOptionKey,
  QuestionRecord,
  Subject,
  SyllabusUnit,
  UnitNumber,
} from '../types/exam';
import { RichQuestionEditor } from './RichQuestionEditor';
import { QuestionAcademicMappingSection } from './QuestionAcademicMappingSection';
import { McqOptionsEditor } from './McqOptionsEditor';

interface AddQuestionPageProps {
  subject: Subject;
  section: ExamSection;
  user: AuthUser;
  existingQuestions: QuestionRecord[];
  initialQuestion?: QuestionRecord | null;
  onSaveQuestion: (q: QuestionRecord) => Promise<void>;
  onCancel: () => void;
  onSavedReturn: (message: string) => void;
  onNavigateToSubjects: () => void;
  onNavigateToOverview: () => void;
  onNavigateToSectionList: () => void;
}

interface FieldErrors {
  text?: string;
  mcq?: string;
  mcqMissingKeys?: McqOptionKey[];
  mcqMissingCorrect?: boolean;
  unitNumber?: string;
  topic?: string;
  cloId?: string;
}

export const AddQuestionPage: React.FC<AddQuestionPageProps> = ({
  subject,
  section,
  user,
  existingQuestions,
  initialQuestion,
  onSaveQuestion,
  onCancel,
  onSavedReturn,
  onNavigateToSubjects,
  onNavigateToOverview,
  onNavigateToSectionList,
}) => {
  const isEditing = Boolean(initialQuestion);
  const topRef = useRef<HTMLDivElement>(null);

  // Dynamically derive prescribed locked marks from subject credit value & examination pattern
  const lockedMarks = useMemo(
    () => getSectionMarksForSubject(subject.credits)[section],
    [subject.credits, section]
  );

  // Global marks-based automatic classification (1 mark -> MCQ, >1 marks -> Descriptive)
  const isMcq = isMcqMarks(lockedMarks);
  const derivedFormat = deriveQuestionFormat(lockedMarks);

  const sortedUnits = useMemo<SyllabusUnit[]>(() => {
    if (subject.units.length > 0) {
      return [...subject.units].sort((a, b) => a.unitNumber - b.unitNumber);
    }
    return ([1, 2, 3, 4, 5] as UnitNumber[]).map((u) => ({
      unitNumber: u,
      title: '',
      topics: [],
    }));
  }, [subject.units]);

  // Resolve initial topicId cleanly even if curriculum records were re-imported
  const resolveInitialTopicId = (): string => {
    if (!initialQuestion) return '';
    const unitObj = sortedUnits.find((u) => u.unitNumber === initialQuestion.unitNumber);
    if (!unitObj) return initialQuestion.topicId ?? '';
    if (initialQuestion.topicId && unitObj.topics.some((t) => t.id === initialQuestion.topicId)) {
      return initialQuestion.topicId;
    }
    const bySessionOrTitle = unitObj.topics.find((t) => {
      const disp = formatSessionDisplay(t);
      return (
        (initialQuestion.sessionCode && disp.sessionCode === initialQuestion.sessionCode) ||
        disp.fullLabel === initialQuestion.topicTitle ||
        t.title === initialQuestion.topicTitle
      );
    });
    return bySessionOrTitle?.id ?? initialQuestion.topicId ?? '';
  };

  const resolveInitialCloId = (): string => {
    if (!initialQuestion) return '';
    if (initialQuestion.cloId && subject.clos.some((c) => c.id === initialQuestion.cloId)) {
      return initialQuestion.cloId;
    }
    if (initialQuestion.cloCode) {
      const byCode = subject.clos.find((c) => c.code === initialQuestion.cloCode);
      if (byCode) return byCode.id;
    }
    return initialQuestion.cloId ?? '';
  };

  const [editorResetKey, setEditorResetKey] = useState(0);
  const [editorSeedHtml, setEditorSeedHtml] = useState(
    initialQuestion?.formattedHtml ?? ''
  );
  const [editorSeedText, setEditorSeedText] = useState(initialQuestion?.text ?? '');

  const [text, setText] = useState(initialQuestion?.text ?? '');
  const [formattedHtml, setFormattedHtml] = useState(initialQuestion?.formattedHtml ?? '');

  // Structured MCQ fields (active only when lockedMarks === 1)
  const [mcqOptions, setMcqOptions] = useState<McqOption[]>(() =>
    isMcq ? normalizeMcqOptions(initialQuestion?.mcqOptions) : createEmptyMcqOptions()
  );
  const [correctOption, setCorrectOption] = useState<McqOptionKey | null>(
    isMcq ? initialQuestion?.correctOption ?? null : null
  );
  const [mcqExplanation, setMcqExplanation] = useState<string>(
    initialQuestion?.mcqExplanation ?? ''
  );

  const [unitNumber, setUnitNumber] = useState<UnitNumber | ''>(
    initialQuestion?.unitNumber ?? ''
  );
  const [topicId, setTopicId] = useState<string>(resolveInitialTopicId);
  const [assessmentLevel, setAssessmentLevel] = useState<AssessmentLevel>(
    initialQuestion?.assessmentLevel ?? 'L1'
  );
  const [cloId, setCloId] = useState<string>(resolveInitialCloId);

  // Explicit opt-in toggle for reusing academic mappings on Save & Add Another
  const [keepMappingsForNext, setKeepMappingsForNext] = useState(false);

  const [errors, setErrors] = useState<FieldErrors>({});
  const [savingMode, setSavingMode] = useState<'save' | 'save-another' | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [pendingLeaveAction, setPendingLeaveAction] = useState<(() => void) | null>(null);

  // Guard: if subject dynamically changes while mounted, reset all dependent curriculum selections
  const previousSubjectIdRef = useRef(subject.id);
  useEffect(() => {
    if (previousSubjectIdRef.current !== subject.id) {
      previousSubjectIdRef.current = subject.id;
      setUnitNumber('');
      setTopicId('');
      setCloId('');
      setErrors({});
    }
  }, [subject.id]);

  const activeSubjectQuestions = useMemo(
    () => existingQuestions.filter((q) => q.subjectId === subject.id && !q.archived),
    [existingQuestions, subject.id]
  );

  const activeSectionCount = useMemo(
    () =>
      activeSubjectQuestions.filter(
        (q) => resolveQuestionSection(q, subject.credits) === section
      ).length,
    [activeSubjectQuestions, subject.credits, section]
  );

  const selectedUnitObj = useMemo(
    () =>
      unitNumber === ''
        ? null
        : sortedUnits.find((u) => u.unitNumber === unitNumber) ?? null,
    [sortedUnits, unitNumber]
  );

  const unitTopics = useMemo(() => selectedUnitObj?.topics ?? [], [selectedUnitObj]);

  const selectedTopicObj = useMemo(
    () => unitTopics.find((t) => t.id === topicId) ?? null,
    [unitTopics, topicId]
  );

  const selectedClo = useMemo(
    () => subject.clos.find((c) => c.id === cloId) ?? null,
    [subject.clos, cloId]
  );

  const duplicateMatch = useMemo(() => {
    const normalized = text.trim().toLowerCase().replace(/\s+/g, ' ');
    if (normalized.length < 12) return null;
    return (
      activeSubjectQuestions.find(
        (q) =>
          q.id !== initialQuestion?.id &&
          q.text.trim().toLowerCase().replace(/\s+/g, ' ') === normalized
      ) ?? null
    );
  }, [text, activeSubjectQuestions, initialQuestion]);

  const hasUnsavedChanges = useMemo(() => {
    if (isEditing && initialQuestion) {
      const initialOpts = normalizeMcqOptions(initialQuestion.mcqOptions);
      const mcqChanged =
        isMcq &&
        (correctOption !== (initialQuestion.correctOption ?? null) ||
          mcqExplanation !== (initialQuestion.mcqExplanation ?? '') ||
          mcqOptions.some((o, i) => o.text !== (initialOpts[i]?.text ?? '')));
      return (
        text !== initialQuestion.text ||
        formattedHtml !== (initialQuestion.formattedHtml ?? '') ||
        unitNumber !== initialQuestion.unitNumber ||
        topicId !== initialQuestion.topicId ||
        assessmentLevel !== initialQuestion.assessmentLevel ||
        cloId !== initialQuestion.cloId ||
        mcqChanged
      );
    }
    return (
      text.trim().length > 0 ||
      (isMcq && mcqOptions.some((o) => o.text.trim().length > 0))
    );
  }, [
    isEditing,
    initialQuestion,
    isMcq,
    text,
    formattedHtml,
    unitNumber,
    topicId,
    assessmentLevel,
    cloId,
    mcqOptions,
    correctOption,
    mcqExplanation,
  ]);

  const requestLeave = (action: () => void) => {
    if (hasUnsavedChanges) {
      setPendingLeaveAction(() => action);
      return;
    }
    action();
  };

  const handleUnitChange = (nextUnit: UnitNumber | '') => {
    setUnitNumber(nextUnit);
    // Changing unit strictly resets previously selected syllabus content
    setTopicId('');
    setErrors((prev) => ({ ...prev, unitNumber: undefined, topic: undefined }));
  };

  const handleTopicChange = (nextTopicId: string) => {
    setTopicId(nextTopicId);
    if (errors.topic) setErrors((prev) => ({ ...prev, topic: undefined }));

    // Only preselect a CLO if Admin explicitly stored a verified session-to-CLO link.
    // Never invent or infer a session-to-CLO mapping automatically, and NEVER overwrite Assessment Level.
    const chosen = unitTopics.find((t) => t.id === nextTopicId);
    if (chosen?.verifiedCloId && subject.clos.some((c) => c.id === chosen.verifiedCloId)) {
      setCloId(chosen.verifiedCloId);
      setErrors((prev) => ({ ...prev, cloId: undefined }));
    }
  };

  const validateFields = (): FieldErrors => {
    const next: FieldErrors = {};
    if (!text.trim()) {
      next.text = isMcq
        ? 'Question statement is required.'
        : 'Question text is required.';
    } else if (text.trim().length < 6) {
      next.text = 'Please enter a complete academic question.';
    }

    if (isMcq) {
      const mcqValidation = validateMcqFields(mcqOptions, correctOption);
      if (!mcqValidation.valid) {
        next.mcq = mcqValidation.errorMessage ?? 'Complete all 4 MCQ options and select the correct answer.';
        next.mcqMissingKeys = mcqValidation.missingKeys;
        next.mcqMissingCorrect = !mcqValidation.hasCorrectOption;
      }
    }

    if (unitNumber === '') {
      next.unitNumber = 'Select a syllabus unit.';
    } else if (unitTopics.length > 0 && !topicId) {
      next.topic = `Select an LOCF syllabus content session from ${unitLabel(unitNumber)}.`;
    }

    if (subject.clos.length > 0 && !cloId) {
      next.cloId = 'Select a Course Outcome (CLO).';
    }

    return next;
  };

  const buildRecord = (): QuestionRecord => {
    const now = new Date().toISOString();
    const resolvedUnit = (unitNumber || 1) as UnitNumber;
    const topicDisplay = selectedTopicObj ? formatSessionDisplay(selectedTopicObj) : null;
    const cloAcademic = extractCloAcademicFields(selectedClo);

    const normalizedOptions = isMcq
      ? normalizeMcqOptions(mcqOptions).map((opt) => ({
          key: opt.key,
          text: opt.text.trim(),
          formattedHtml: opt.formattedHtml?.trim() || undefined,
        }))
      : undefined;

    return {
      id:
        initialQuestion?.id ??
        `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      programme: subject.programme,
      regulation: subject.regulation,
      subjectId: subject.id,
      subjectCode: subject.code,
      section,
      unitNumber: resolvedUnit,
      topicId: selectedTopicObj?.id ?? '',
      sessionCode: topicDisplay?.sessionCode || undefined,
      topicTitle: topicDisplay?.fullLabel ?? '',
      slo: selectedTopicObj?.slo || initialQuestion?.slo || undefined,
      text: text.trim(),
      formattedHtml: formattedHtml || undefined,
      questionFormat: derivedFormat,
      mcqOptions: normalizedOptions,
      correctOption: isMcq ? correctOption : undefined,
      mcqExplanation: isMcq && mcqExplanation.trim() ? mcqExplanation.trim() : undefined,
      facultyNote: !isMcq ? initialQuestion?.facultyNote : undefined,
      questionType: initialQuestion?.questionType,
      marks: lockedMarks,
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
      createdByFacultyId:
        initialQuestion?.createdByFacultyId ??
        (user.facultyCode || (user.role === 'faculty' ? user.username : undefined)),
      importSource: initialQuestion?.importSource ?? 'manual',
      importRowNumber: initialQuestion?.importRowNumber,
      importContentHash: initialQuestion?.importContentHash,
      createdAt: initialQuestion?.createdAt ?? now,
      updatedAt: now,
      archived: initialQuestion?.archived ?? false,
      usedInSubmissionIds: initialQuestion?.usedInSubmissionIds ?? [],
      verification: initialQuestion?.verification ?? null,
    };
  };

  const handleSave = async (mode: 'save' | 'save-another') => {
    setSaveError(null);
    const validationErrors = validateFields();
    setErrors(validationErrors);
    if (Object.keys(validationErrors).length > 0) {
      topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    setSavingMode(mode);
    try {
      const record = buildRecord();
      // Save immediately to Firestore; App.tsx automatically initiates deduplicated
      // alignment verification in the background whenever content or mappings changed.
      await onSaveQuestion(record);

      const statusNote = ' · Alignment verification started automatically';

      if (mode === 'save-another') {
        const nextSectionCount = activeSectionCount + 1;
        setBannerMessage(
          `Saved to Section ${section} (${unitLabel(record.unitNumber)})${statusNote}. Section ${section} now has ${nextSectionCount} active question${nextSectionCount === 1 ? '' : 's'}.`
        );
        // Reset question text & MCQ fields cleanly
        setText('');
        setFormattedHtml('');
        setEditorSeedHtml('');
        setEditorSeedText('');
        if (isMcq) {
          setMcqOptions(createEmptyMcqOptions());
          setCorrectOption(null);
          setMcqExplanation('');
        }
        setEditorResetKey((k) => k + 1);
        setErrors({});

        // Only keep unit/syllabus content/level/CLO if faculty explicitly checked the option
        if (!keepMappingsForNext) {
          setUnitNumber('');
          setTopicId('');
          setAssessmentLevel('L1');
          setCloId('');
        }
        topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        onSavedReturn(
          isEditing
            ? `Updated question in ${subject.code} · Section ${section} (${unitLabel(record.unitNumber)})${statusNote}.`
            : `Question added to ${subject.code} · Section ${section} (${unitLabel(record.unitNumber)})${statusNote}.`
        );
      }
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Unable to save question. Please try again.'
      );
    } finally {
      setSavingMode(null);
    }
  };

  return (
    <div ref={topRef} className="space-y-4 pb-6">
      {/* Breadcrumb + Heading + Locked Section Badge */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <nav
            aria-label="Breadcrumb"
            className="flex flex-wrap items-center gap-1.5 text-xs text-[#64748B]"
          >
            <button
              type="button"
              onClick={() => requestLeave(onCancel)}
              aria-label="Go back"
              className="w-7 h-7 rounded-xl glass-btn flex items-center justify-center text-[#3975E8] mr-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => requestLeave(onNavigateToSubjects)}
              className="hover:text-[#3975E8] font-medium transition-colors cursor-pointer"
            >
              Question Bank
            </button>
            <ChevronRight className="w-3.5 h-3.5 opacity-60" />
            <button
              type="button"
              onClick={() => requestLeave(onNavigateToOverview)}
              className="hover:text-[#3975E8] font-mono-num font-semibold text-[#172554] transition-colors cursor-pointer"
            >
              {subject.code}
            </button>
            <ChevronRight className="w-3.5 h-3.5 opacity-60" />
            <button
              type="button"
              onClick={() => requestLeave(onNavigateToSectionList)}
              className="hover:text-[#3975E8] font-medium text-[#172554] transition-colors cursor-pointer"
            >
              Section {section}
            </button>
            <ChevronRight className="w-3.5 h-3.5 opacity-60" />
            <span className="font-semibold text-[#3975E8]">
              {isEditing ? 'Edit Question' : 'Add Questions'}
            </span>
          </nav>

          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E9F2FF]/90 border border-[#7657E8]/25 px-3.5 py-1.5 text-xs font-semibold text-[#4B3CC4] shadow-2xs">
              <Lock className="w-3.5 h-3.5 text-[#5A67E8]" />
              <span>
                Section {section}: {lockedMarks} {lockedMarks === 1 ? 'Mark' : 'Marks'} ·{' '}
                {isMcq ? 'MCQ (Auto)' : 'Descriptive'}
              </span>
            </span>
          </div>
        </div>

        <div className="space-y-1">
          <h2 className="font-display text-xl sm:text-2xl font-bold text-[#172554]">
            {isEditing ? `Edit Question – Section ${section}` : `Add Questions – Section ${section}`}
          </h2>
          <p className="text-xs sm:text-sm text-[#64748B] flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="font-semibold text-[#172554]">
              {subject.code} – {subject.name}
            </span>
            <span aria-hidden="true">|</span>
            <span>Year: {toRomanNumeral(subject.year)}</span>
            <span aria-hidden="true">|</span>
            <span>Semester: {toRomanNumeral(subject.semester)}</span>
            <span aria-hidden="true">|</span>
            <span className="font-mono-num">Credits: {subject.credits}</span>
          </p>
        </div>
      </section>

      {/* Feedback Banners */}
      {bannerMessage && (
        <div className="rounded-2xl bg-emerald-50/90 border border-emerald-200 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-emerald-800 shadow-sm">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="font-medium">{bannerMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => requestLeave(onNavigateToSectionList)}
            className="text-emerald-800 font-semibold underline underline-offset-2 hover:text-emerald-950 self-start sm:self-auto cursor-pointer"
          >
            View Section {section} Questions
          </button>
        </div>
      )}

      {saveError && (
        <div className="rounded-2xl bg-red-50/90 border border-red-200 px-4 py-3 flex items-center gap-2 text-xs text-red-700">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{saveError}</span>
        </div>
      )}

      {/* SECTION 1: Question Details (Automatically MCQ for 1 Mark, Descriptive for >1 Mark) */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
              <BookOpen className="w-4 h-4" />
            </div>
            <h3 className="font-display text-base font-bold text-[#172554]">
              Question Details
            </h3>
          </div>
          <span
            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${
              isMcq
                ? 'bg-cyan-50/90 border-cyan-200 text-cyan-800'
                : 'bg-[#EEF5FF]/90 border-[#C5DCFF] text-[#1D5EC8]'
            }`}
          >
            {isMcq
              ? 'Multiple Choice Question (1 Mark)'
              : `Descriptive Question (${lockedMarks} Marks)`}
          </span>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="section-question-editor"
            className="text-xs font-semibold text-[#172554] block"
          >
            {isMcq ? 'Question Statement' : 'Question Text'}{' '}
            <span className="text-red-600">*</span>
          </label>
          <RichQuestionEditor
            id="section-question-editor"
            initialHtml={editorSeedHtml}
            initialText={editorSeedText}
            resetKey={editorResetKey}
            placeholder={
              isMcq
                ? 'Enter the MCQ question statement… (supports chemical formulas, equations, symbols, tables & structures)'
                : 'Enter the complete academic question…'
            }
            hasError={Boolean(errors.text)}
            onChange={({ text: nextText, formattedHtml: nextHtml }) => {
              setText(nextText);
              setFormattedHtml(nextHtml);
              if (errors.text) setErrors((prev) => ({ ...prev, text: undefined }));
            }}
          />
          {errors.text && <p className="text-xs text-red-600 font-medium">{errors.text}</p>}
          {duplicateMatch && (
            <div className="rounded-xl bg-amber-50/90 border border-amber-200 px-3 py-2 flex items-start gap-2 text-xs text-amber-800">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
              <span>
                An identical active question already exists in{' '}
                <strong>
                  Section {resolveQuestionSection(duplicateMatch, subject.credits)} ·{' '}
                  {unitLabel(duplicateMatch.unitNumber)}
                </strong>
                . Please review before saving.
              </span>
            </div>
          )}
        </div>

        {/* Automatic Structured MCQ Answer Options (A–D) + Single Correct Answer when Marks === 1 */}
        {isMcq && (
          <div className="pt-2 border-t hairline-divider">
            <McqOptionsEditor
              options={mcqOptions}
              correctOption={correctOption}
              explanation={mcqExplanation}
              resetKey={editorResetKey}
              errorMessage={errors.mcq}
              missingKeys={errors.mcqMissingKeys}
              missingCorrectAnswer={errors.mcqMissingCorrect}
              idPrefix="qb-add-mcq"
              onOptionsChange={(nextOpts) => {
                setMcqOptions(nextOpts);
                if (errors.mcq) {
                  setErrors((prev) => ({
                    ...prev,
                    mcq: undefined,
                    mcqMissingKeys: undefined,
                  }));
                }
              }}
              onCorrectOptionChange={(key) => {
                setCorrectOption(key);
                if (errors.mcq || errors.mcqMissingCorrect) {
                  setErrors((prev) => ({
                    ...prev,
                    mcq: undefined,
                    mcqMissingCorrect: false,
                  }));
                }
              }}
              onExplanationChange={setMcqExplanation}
            />
          </div>
        )}
      </section>

      {/* SECTIONS 2 & 3: Shared Question Academic Mapping (Unit · Syllabus Content · Level · CLO + PO/PSO) */}
      <QuestionAcademicMappingSection
        subject={subject}
        unitNumber={unitNumber}
        topicId={topicId}
        assessmentLevel={assessmentLevel}
        cloId={cloId}
        onUnitChange={handleUnitChange}
        onTopicChange={handleTopicChange}
        onAssessmentLevelChange={setAssessmentLevel}
        onCloChange={(nextCloId) => {
          setCloId(nextCloId);
          if (errors.cloId) setErrors((prev) => ({ ...prev, cloId: undefined }));
        }}
        errors={{
          unit: errors.unitNumber,
          topic: errors.topic,
          clo: errors.cloId,
        }}
        idPrefix="qb-add"
      />

      {/* Persistent Bottom Action Bar */}
      <footer className="glass-panel-strong rounded-2xl px-4 sm:px-5 py-3.5 sticky bottom-3 z-20 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          {!isEditing ? (
            <label className="inline-flex items-center gap-2 text-xs text-[#64748B] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={keepMappingsForNext}
                onChange={(e) => setKeepMappingsForNext(e.target.checked)}
                className="w-3.5 h-3.5 rounded accent-[#3975E8]"
              />
              <span>
                Keep Unit, Syllabus Content, Level &amp; CLO selected on &ldquo;Save &amp; Add
                Another&rdquo;
              </span>
            </label>
          ) : (
            <span className="text-xs text-[#64748B]">
              Editing preserves question ID and historical submission references.
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={savingMode !== null}
            onClick={() => requestLeave(onCancel)}
            className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
          >
            Cancel
          </button>

          {!isEditing && (
            <button
              type="button"
              disabled={savingMode !== null}
              onClick={() => handleSave('save-another')}
              className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold text-[#3975E8] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{savingMode === 'save-another' ? 'Saving…' : 'Save & Add Another'}</span>
            </button>
          )}

          <button
            type="button"
            disabled={savingMode !== null}
            onClick={() => handleSave('save')}
            className="glass-btn-primary rounded-xl px-5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>
              {savingMode === 'save'
                ? 'Saving…'
                : isEditing
                ? 'Update Question'
                : 'Save Question'}
            </span>
          </button>
        </div>
      </footer>

      {/* In-app Frosted-Glass Unsaved Changes Confirmation Dialog */}
      {pendingLeaveAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="unsaved-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#172554]/20 backdrop-blur-sm"
        >
          <div className="glass-panel-strong rounded-3xl p-6 max-w-md w-full space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl icon-glass-peach flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3
                  id="unsaved-dialog-title"
                  className="font-display text-base font-bold text-[#172554]"
                >
                  Discard unsaved changes?
                </h3>
                <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                  You have unsaved content in this question form. Leaving now will discard your
                  current entry without modifying the Question Bank.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingLeaveAction(null)}
                className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                Keep Editing
              </button>
              <button
                type="button"
                onClick={() => {
                  const action = pendingLeaveAction;
                  setPendingLeaveAction(null);
                  action();
                }}
                className="rounded-xl px-4 py-2 text-xs font-semibold bg-red-600 text-white hover:bg-red-700 transition-colors cursor-pointer"
              >
                Discard &amp; Leave
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
