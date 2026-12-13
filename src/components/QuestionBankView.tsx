import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Eye,
  FilePlus2,
  FileSpreadsheet,
  Layers,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  ASSESSMENT_LEVELS,
  computeSubjectAvailability,
  computeSubjectSectionCounts,
  extractSessionCode,
  getEffectiveQuestionFormat,
  getSectionMarksForSubject,
  hasCompleteMcqData,
  isMcqMarks,
  resolveQuestionSection,
  toRomanNumeral,
  unitLabel,
} from '../rules/pci2026';
import {
  computeQuestionBankVerificationCounts,
  createRetainedVerificationRecord,
  getDisplayedVerificationStatus,
  getVerificationStatusLabel,
  isActiveFacultyRetention,
  verifyQuestionAlignment,
} from '../services/alignmentService';
import {
  academicYearMatches,
  resolveAcademicYearValueList,
} from '../services/academicYearRegistry';
import type {
  AcademicYearRecord,
  AssessmentLevel,
  AuthUser,
  AvailabilityStatus,
  DisplayedVerificationStatus,
  ExamSection,
  ImportJobRecord,
  QuestionRecord,
  Subject,
  UnitNumber,
} from '../types/exam';
import { getSectionWorksheetConfig } from '../services/excelQuestionImport';
import {
  getOrderedSubjectUnits,
  groupUnitQuestionsByLocfSession,
  matchQuestionToUnitSession,
  type QuestionSecondarySort,
} from '../services/questionBankGrouping';
import { FormattedQuestionContent } from '../utils/richText';
import { AddQuestionPage } from './AddQuestionPage';
import { AlignmentDetailsDrawer } from './AlignmentDetailsDrawer';
import { AlignmentStatusBadge } from './AlignmentStatusBadge';
import { ExcelQuestionImportPage } from './ExcelQuestionImportPage';
import { AcademicOutcomeContributionPanel } from './QuestionAcademicMappingSection';
import { McqOptionsDisplay } from './McqOptionsEditor';

interface QuestionBankViewProps {
  user: AuthUser;
  academicYears?: AcademicYearRecord[];
  subjects: Subject[];
  questions: QuestionRecord[];
  importJobs?: ImportJobRecord[];
  loading?: boolean;
  loadError?: string | null;
  selectedSubjectId: string;
  onSelectSubjectId: (id: string) => void;
  onSaveQuestion: (q: QuestionRecord) => Promise<void>;
  onSaveQuestionsBulk?: (
    qs: QuestionRecord[],
    subjectId: string
  ) => Promise<{
    savedQuestions: QuestionRecord[];
    failed: { question: QuestionRecord; error: string }[];
  }>;
  onStartImportJob?: (job: ImportJobRecord, subject: Subject) => Promise<void>;
  onOpenImportJobDetail?: (jobId: string) => void;
  onDeleteQuestion: (id: string) => Promise<void>;
  onOpenPaperBuilder?: (subjectId: string) => void;
}

type SubView = 'subjects' | 'overview' | 'view-section' | 'add-question' | 'import-excel';

const UNIT_SESSION_HEADER_STYLES: Record<UnitNumber, string> = {
  1: 'bg-[#E9F2FF]/80 border-[#C5DCFF]/80 text-[#172554]',
  2: 'bg-[#EEEBFF]/80 border-[#D8CEFF]/80 text-[#172554]',
  3: 'bg-[#FFF0E8]/80 border-[#FFD8C4]/80 text-[#172554]',
  4: 'bg-[#E8F8F0]/80 border-[#C4EDD7]/80 text-[#172554]',
  5: 'bg-[#E8F5FF]/80 border-[#C5E4FF]/80 text-[#172554]',
};

const SECTION_CARD_ACCENTS: Record<
  ExamSection,
  { titleColor: string; pillBg: string; gradientSurface: string }
> = {
  A: {
    titleColor: 'text-[#1E40AF]',
    pillBg: 'bg-[#E9F2FF] text-[#2563EB] border-[#BFDBFE]',
    gradientSurface: 'from-[#E9F2FF]/55 via-white/75 to-white/80',
  },
  B: {
    titleColor: 'text-[#4338CA]',
    pillBg: 'bg-[#EFEBFF] text-[#5B46E8] border-[#DDD6FE]',
    gradientSurface: 'from-[#EFEBFF]/55 via-white/75 to-white/80',
  },
  C: {
    titleColor: 'text-[#9A3412]',
    pillBg: 'bg-[#FFF0E6] text-[#C2410C] border-[#FED7AA]',
    gradientSurface: 'from-[#FFE8DC]/55 via-white/75 to-white/80',
  },
};

export const QuestionBankView: React.FC<QuestionBankViewProps> = ({
  user,
  academicYears: academicYearsRegistry = [],
  subjects,
  questions,
  importJobs = [],
  loading = false,
  loadError = null,
  selectedSubjectId,
  onSelectSubjectId,
  onSaveQuestion,
  onSaveQuestionsBulk,
  onStartImportJob,
  onOpenImportJobDetail,
  onOpenPaperBuilder,
}) => {
  const theorySubjects = useMemo(
    () => subjects.filter((s) => s.published && s.classification === 'Theory'),
    [subjects]
  );

  // Connected 4-screen workflow state
  const [subView, setSubView] = useState<SubView>('subjects');
  const [activeSection, setActiveSection] = useState<ExamSection>('A');
  const [addOriginView, setAddOriginView] = useState<'overview' | 'view-section'>('overview');
  const [editingQuestion, setEditingQuestion] = useState<QuestionRecord | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Screen 1: Subject List filters (strictly populated from Admin-published Theory subjects)
  const [programmeFilter, setProgrammeFilter] = useState<string>('ALL');
  const [regulationFilter, setRegulationFilter] = useState<string>('ALL');
  const [academicYearFilter, setAcademicYearFilter] = useState<string>('ALL');
  const [yearFilter, setYearFilter] = useState<string>('ALL');
  const [semesterFilter, setSemesterFilter] = useState<string>('ALL');
  const [subjectSearch, setSubjectSearch] = useState<string>('');

  // Screen 3: View Questions state (separate Unit tabs I–V within the same page)
  const [activeUnit, setActiveUnit] = useState<UnitNumber>(1);
  const [questionSearch, setQuestionSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [topicFilterByUnit, setTopicFilterByUnit] = useState<Partial<Record<UnitNumber, string>>>(
    {}
  );
  const [levelFilter, setLevelFilter] = useState<string>('ALL');
  const [cloFilter, setCloFilter] = useState<string>('ALL');
  const [verificationFilter, setVerificationFilter] = useState<
    DisplayedVerificationStatus | 'ALL'
  >('ALL');
  const [sortQuestions, setSortQuestions] = useState<QuestionSecondarySort>('locf');
  const [showArchived, setShowArchived] = useState(false);

  const [expandedDetailId, setExpandedDetailId] = useState<string | null>(null);
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);
  const [archiveTarget, setArchiveTarget] = useState<QuestionRecord | null>(null);

  // Anchor to keep newly selected Unit list scrolled from the top when switching Unit tabs
  const unitContentTopRef = useRef<HTMLDivElement | null>(null);

  // Click-to-open Alignment Details Slide-Over Panel (strictly closed by default)
  const [alignmentDrawerQuestionId, setAlignmentDrawerQuestionId] = useState<string | null>(null);
  const [verifyingQuestionIds, setVerifyingQuestionIds] = useState<Record<string, boolean>>({});

  // Dynamic filter dropdown values strictly from published Theory records
  const programmes = useMemo(
    () => Array.from(new Set(theorySubjects.map((s) => s.programme).filter(Boolean))).sort(),
    [theorySubjects]
  );
  const regulations = useMemo(
    () => Array.from(new Set(theorySubjects.map((s) => s.regulation).filter(Boolean))).sort(),
    [theorySubjects]
  );
  const academicYears = useMemo(
    () =>
      resolveAcademicYearValueList({
        registry: academicYearsRegistry,
        extraValues: theorySubjects.map((s) => s.academicYear),
        includeInactive: true,
        preserveValue: academicYearFilter !== 'ALL' ? academicYearFilter : null,
      }),
    [academicYearsRegistry, theorySubjects, academicYearFilter]
  );
  const years = useMemo(
    () => Array.from(new Set(theorySubjects.map((s) => s.year))).sort((a, b) => a - b),
    [theorySubjects]
  );
  const semesters = useMemo(
    () => Array.from(new Set(theorySubjects.map((s) => s.semester))).sort((a, b) => a - b),
    [theorySubjects]
  );

  // Enrich each published subject with actual section counts and availability
  const enrichedSubjects = useMemo(() => {
    return theorySubjects.map((subject) => ({
      subject,
      availability: computeSubjectAvailability(subject, questions, 'ALL'),
      sectionCounts: computeSubjectSectionCounts(subject, questions),
      sectionMarks: getSectionMarksForSubject(subject.credits),
    }));
  }, [theorySubjects, questions]);

  const filteredSubjects = useMemo(() => {
    const q = subjectSearch.trim().toLowerCase();
    return enrichedSubjects
      .filter(({ subject }) => {
        if (programmeFilter !== 'ALL' && subject.programme !== programmeFilter) return false;
        if (regulationFilter !== 'ALL' && subject.regulation !== regulationFilter) return false;
        if (
          academicYearFilter !== 'ALL' &&
          !academicYearMatches(subject.academicYear, academicYearFilter)
        ) {
          return false;
        }
        if (yearFilter !== 'ALL' && String(subject.year) !== yearFilter) return false;
        if (semesterFilter !== 'ALL' && String(subject.semester) !== semesterFilter) return false;
        if (!q) return true;
        return (
          subject.code.toLowerCase().includes(q) ||
          subject.name.toLowerCase().includes(q) ||
          subject.programme.toLowerCase().includes(q) ||
          subject.regulation.toLowerCase().includes(q)
        );
      })
      .sort(
        (a, b) =>
          a.subject.year - b.subject.year ||
          a.subject.semester - b.subject.semester ||
          a.subject.code.localeCompare(b.subject.code)
      );
  }, [
    enrichedSubjects,
    programmeFilter,
    regulationFilter,
    academicYearFilter,
    yearFilter,
    semesterFilter,
    subjectSearch,
  ]);

  const hasActiveSubjectFilters =
    programmeFilter !== 'ALL' ||
    regulationFilter !== 'ALL' ||
    academicYearFilter !== 'ALL' ||
    yearFilter !== 'ALL' ||
    semesterFilter !== 'ALL' ||
    subjectSearch.trim().length > 0;

  const resetSubjectFilters = () => {
    setProgrammeFilter('ALL');
    setRegulationFilter('ALL');
    setAcademicYearFilter('ALL');
    setYearFilter('ALL');
    setSemesterFilter('ALL');
    setSubjectSearch('');
  };

  const selectedEntry = useMemo(
    () => enrichedSubjects.find((e) => e.subject.id === selectedSubjectId) ?? null,
    [enrichedSubjects, selectedSubjectId]
  );

  const selectedSubject = selectedEntry?.subject ?? null;

  // Section-specific questions for Screen 3
  const sectionQuestionsAll = useMemo(() => {
    if (!selectedSubject) return [];
    return questions.filter(
      (q) =>
        q.subjectId === selectedSubject.id &&
        resolveQuestionSection(q, selectedSubject.credits) === activeSection
    );
  }, [questions, selectedSubject, activeSection]);

  const activeSectionQuestionCount = useMemo(
    () => sectionQuestionsAll.filter((q) => !q.archived).length,
    [sectionQuestionsAll]
  );

  const topicSubtopicsLookup = useMemo(() => {
    const map = new Map<string, string[]>();
    if (!selectedSubject) return map;
    for (const u of selectedSubject.units) {
      for (const t of u.topics) {
        map.set(t.id, t.subtopics);
        map.set(t.title.toLowerCase(), t.subtopics);
      }
    }
    return map;
  }, [selectedSubject]);

  // Dynamic Unit tabs derived strictly from loaded curriculum configuration (and any saved questions)
  const unitTabs = useMemo(
    () => getOrderedSubjectUnits(selectedSubject, sectionQuestionsAll),
    [selectedSubject, sectionQuestionsAll]
  );

  const effectiveActiveUnit: UnitNumber = useMemo(() => {
    if (unitTabs.some((t) => t.unitNumber === activeUnit)) return activeUnit;
    return unitTabs[0]?.unitNumber ?? 1;
  }, [unitTabs, activeUnit]);

  const activeUnitMeta = useMemo(
    () => unitTabs.find((t) => t.unitNumber === effectiveActiveUnit) ?? unitTabs[0] ?? null,
    [unitTabs, effectiveActiveUnit]
  );

  const activeUnitSessions = useMemo(
    () => activeUnitMeta?.sessions ?? [],
    [activeUnitMeta]
  );

  const activeTopicFilter = topicFilterByUnit[effectiveActiveUnit] ?? 'ALL';

  const matchesSharedFilters = useMemo(() => {
    const qText = questionSearch.trim().toLowerCase();
    return (q: QuestionRecord): boolean => {
      if (!showArchived && q.archived) return false;
      if (levelFilter !== 'ALL' && q.assessmentLevel !== (levelFilter as AssessmentLevel)) {
        return false;
      }
      if (cloFilter !== 'ALL' && q.cloCode !== cloFilter) return false;
      if (
        verificationFilter !== 'ALL' &&
        getDisplayedVerificationStatus(q.verification) !== verificationFilter
      ) {
        return false;
      }
      if (!qText) return true;
      const relatedSubtopics =
        topicSubtopicsLookup.get(q.topicId) ??
        topicSubtopicsLookup.get(q.topicTitle.toLowerCase()) ??
        [];
      const optionHay = (q.mcqOptions ?? []).map((o) => o.text).join(' ').toLowerCase();
      return (
        q.text.toLowerCase().includes(qText) ||
        optionHay.includes(qText) ||
        q.topicTitle.toLowerCase().includes(qText) ||
        (q.sessionCode ?? '').toLowerCase().includes(qText) ||
        relatedSubtopics.some((st) => st.toLowerCase().includes(qText)) ||
        q.cloCode.toLowerCase().includes(qText)
      );
    };
  }, [
    showArchived,
    levelFilter,
    cloFilter,
    verificationFilter,
    questionSearch,
    topicSubtopicsLookup,
  ]);

  // Unit-specific question counts (total vs matching active search/filters) for every Unit tab
  const unitTabCounts = useMemo(() => {
    const counts = new Map<UnitNumber, { total: number; filtered: number }>();
    for (const tab of unitTabs) {
      const unitBase = sectionQuestionsAll.filter(
        (q) => q.unitNumber === tab.unitNumber && (showArchived ? true : !q.archived)
      );
      const unitTopicSelection = topicFilterByUnit[tab.unitNumber] ?? 'ALL';
      const unitFiltered = unitBase.filter((q) => {
        if (!matchesSharedFilters(q)) return false;
        if (unitTopicSelection === 'ALL') return true;
        const matchedSession = matchQuestionToUnitSession(q, tab.sessions);
        if (unitTopicSelection === '__UNMAPPED__') {
          return matchedSession === null;
        }
        return matchedSession?.key === unitTopicSelection || q.topicId === unitTopicSelection;
      });
      counts.set(tab.unitNumber, {
        total: unitBase.length,
        filtered: unitFiltered.length,
      });
    }
    return counts;
  }, [unitTabs, sectionQuestionsAll, showArchived, topicFilterByUnit, matchesSharedFilters]);

  // All saved questions for the currently selected Unit (before search/topic/level/CLO filters)
  const activeUnitBaseQuestions = useMemo(
    () =>
      sectionQuestionsAll.filter(
        (q) => q.unitNumber === effectiveActiveUnit && (showArchived ? true : !q.archived)
      ),
    [sectionQuestionsAll, effectiveActiveUnit, showArchived]
  );

  // Whether the selected Unit contains any unmapped questions (for Syllabus Content filter dropdown)
  const activeUnitHasUnmapped = useMemo(
    () =>
      activeUnitBaseQuestions.some(
        (q) => matchQuestionToUnitSession(q, activeUnitSessions) === null
      ),
    [activeUnitBaseQuestions, activeUnitSessions]
  );

  // Filtered questions for the currently selected Unit (no artificial pagination or row limits)
  const activeUnitFilteredQuestions = useMemo(() => {
    return activeUnitBaseQuestions.filter((q) => {
      if (!matchesSharedFilters(q)) return false;
      if (activeTopicFilter === 'ALL') return true;
      const matchedSession = matchQuestionToUnitSession(q, activeUnitSessions);
      if (activeTopicFilter === '__UNMAPPED__') {
        return matchedSession === null;
      }
      return matchedSession?.key === activeTopicFilter || q.topicId === activeTopicFilter;
    });
  }, [activeUnitBaseQuestions, matchesSharedFilters, activeTopicFilter, activeUnitSessions]);

  // Selected Unit's questions grouped strictly in official PCI 2026 LOCF session sequence (S1..S10..Sn)
  const activeUnitSessionGroups = useMemo(
    () =>
      groupUnitQuestionsByLocfSession({
        subject: selectedSubject,
        unitNumber: effectiveActiveUnit,
        questions: activeUnitFilteredQuestions,
        secondarySort: sortQuestions,
        includeEmptySessions: false,
      }),
    [selectedSubject, effectiveActiveUnit, activeUnitFilteredQuestions, sortQuestions]
  );

  const handleSelectUnitTab = (unitNumber: UnitNumber) => {
    if (unitNumber === effectiveActiveUnit) return;
    setActiveUnit(unitNumber);
    setExpandedDetailId(null);
    // Display the newly selected Unit's question list from the top if scrolled down
    requestAnimationFrame(() => {
      const anchor = unitContentTopRef.current;
      if (anchor) {
        const rect = anchor.getBoundingClientRect();
        if (rect.top < 72) {
          anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    });
  };

  // Navigation helpers
  const openSubjectOverview = (subjectId: string) => {
    onSelectSubjectId(subjectId);
    setToastMessage(null);
    setSubView('overview');
  };

  const openSectionView = (section: ExamSection) => {
    setActiveSection(section);
    const firstUnit = getOrderedSubjectUnits(selectedSubject, [])[0]?.unitNumber ?? 1;
    setActiveUnit(firstUnit);
    setQuestionSearch('');
    setTopicFilterByUnit({});
    setLevelFilter('ALL');
    setCloFilter('ALL');
    setVerificationFilter('ALL');
    setShowArchived(false);
    setSortQuestions('locf');
    setExpandedDetailId(null);
    setAlignmentDrawerQuestionId(null);
    setSelectedQuestionIds([]);
    setToastMessage(null);
    setSubView('view-section');
  };

  const openAddQuestionForSection = (
    section: ExamSection,
    origin: 'overview' | 'view-section',
    editItem?: QuestionRecord
  ) => {
    setActiveSection(section);
    setAddOriginView(origin);
    setEditingQuestion(editItem ?? null);
    setAlignmentDrawerQuestionId(null);
    setToastMessage(null);
    setSubView('add-question');
  };

  const openExcelImportForSection = (section: ExamSection) => {
    setActiveSection(section);
    setEditingQuestion(null);
    setAlignmentDrawerQuestionId(null);
    setToastMessage(null);
    setSubView('import-excel');
  };

  const handleBulkSaveFallback = async (
    qs: QuestionRecord[],
    subjectId: string
  ): Promise<{
    savedQuestions: QuestionRecord[];
    failed: { question: QuestionRecord; error: string }[];
  }> => {
    if (onSaveQuestionsBulk) {
      return onSaveQuestionsBulk(qs, subjectId);
    }
    const savedQuestions: QuestionRecord[] = [];
    const failed: { question: QuestionRecord; error: string }[] = [];
    for (const q of qs) {
      try {
        await onSaveQuestion(q);
        savedQuestions.push(q);
      } catch (err) {
        failed.push({
          question: q,
          error: err instanceof Error ? err.message : 'Unable to save question.',
        });
      }
    }
    return { savedQuestions, failed };
  };

  const canManageQuestion = (q: QuestionRecord) =>
    user.role === 'admin' || q.createdBy === user.username || q.createdByUid === user.id;

  const handleRunVerificationForQuestion = async (
    q: QuestionRecord,
    subject: Subject,
    forceRefresh = false
  ) => {
    if (verifyingQuestionIds[q.id]) return;
    setVerifyingQuestionIds((prev) => ({ ...prev, [q.id]: true }));
    try {
      const subjectQs = questions.filter((item) => item.subjectId === subject.id && !item.archived);
      const verification = await verifyQuestionAlignment(
        {
          id: q.id,
          text: q.text,
          formattedHtml: q.formattedHtml,
          marks: q.marks,
          questionFormat: getEffectiveQuestionFormat(q),
          mcqOptions: q.mcqOptions,
          correctOption: q.correctOption,
          unitNumber: q.unitNumber,
          topicId: q.topicId,
          topicTitle: q.topicTitle,
          slo: q.slo,
          cloId: q.cloId,
          cloCode: q.cloCode,
          assessmentLevel: q.assessmentLevel,
          existingVerification: q.verification,
        },
        subject,
        subjectQs,
        { forceRefresh }
      );
      await onSaveQuestion({
        ...q,
        verification,
        updatedAt: new Date().toISOString(),
      });
    } finally {
      setVerifyingQuestionIds((prev) => {
        const next = { ...prev };
        delete next[q.id];
        return next;
      });
    }
  };

  const handleRetainWithJustification = async (q: QuestionRecord, justification: string) => {
    if (!q.verification) return;
    const retained = createRetainedVerificationRecord(q.verification, {
      justification,
      decidedBy: user.username,
      facultyId: user.facultyCode || user.username,
      decidedByUid: user.id,
    });
    const updated: QuestionRecord = {
      ...q,
      verification: retained,
      updatedAt: new Date().toISOString(),
    };
    await onSaveQuestion(updated);
    setToastMessage('Question retained by faculty with academic justification.');
  };

  // Real verification counts for Landing, Subject Overview, and Section List (zero mock data)
  const overallVerificationStats = useMemo(() => {
    const visibleSubjectIds = new Set(filteredSubjects.map((s) => s.subject.id));
    const activeQs = questions.filter((q) => !q.archived && visibleSubjectIds.has(q.subjectId));
    return computeQuestionBankVerificationCounts(activeQs);
  }, [filteredSubjects, questions]);

  const selectedSubjectVerificationStats = useMemo(() => {
    if (!selectedSubject) return computeQuestionBankVerificationCounts([]);
    return computeQuestionBankVerificationCounts(
      questions.filter((q) => !q.archived && q.subjectId === selectedSubject.id)
    );
  }, [selectedSubject, questions]);

  const sectionVerificationStats = useMemo(
    () =>
      computeQuestionBankVerificationCounts(sectionQuestionsAll.filter((q) => !q.archived)),
    [sectionQuestionsAll]
  );

  const alignmentDrawerQuestion = useMemo(
    () =>
      alignmentDrawerQuestionId
        ? questions.find((q) => q.id === alignmentDrawerQuestionId) ?? null
        : null,
    [alignmentDrawerQuestionId, questions]
  );

  const confirmArchiveToggle = async () => {
    if (!archiveTarget) return;
    const target = archiveTarget;
    const nextArchived = !target.archived;
    await onSaveQuestion({
      ...target,
      archived: nextArchived,
      updatedAt: new Date().toISOString(),
    });
    setArchiveTarget(null);
    setToastMessage(
      nextArchived
        ? 'Question archived. It has been removed from active Question Paper Builder selection while preserving historical records.'
        : 'Question restored to the active Question Bank.'
    );
  };

  const renderAvailabilityBadge = (status: AvailabilityStatus) => {
    if (status === 'Available') {
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50/95 border border-emerald-200 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 whitespace-nowrap">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
          Available
        </span>
      );
    }
    if (status === 'Partially Available') {
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50/95 border border-amber-200 px-2.5 py-1 text-[11px] font-semibold text-amber-700 whitespace-nowrap">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
          Partially Available
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-50/95 border border-rose-200 px-2.5 py-1 text-[11px] font-semibold text-rose-700 whitespace-nowrap">
        <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
        Not Available
      </span>
    );
  };

  // Genuine empty state when Admin has not yet published Theory subjects or Faculty has no published allocations
  if (theorySubjects.length === 0) {
    return (
      <section className="glass-panel rounded-3xl py-16 px-6 text-center space-y-3">
        <div className="w-14 h-14 rounded-2xl icon-glass-violet mx-auto flex items-center justify-center">
          <BookOpen className="w-6 h-6" />
        </div>
        <h2 className="font-display text-lg font-bold text-[#172554]">
          {user.role === 'admin'
            ? 'No subjects published yet.'
            : 'No subjects are currently allocated to your account.'}
        </h2>
        <p className="text-xs text-[#64748B] max-w-md mx-auto leading-relaxed">
          {user.role === 'admin'
            ? 'The common department Question Bank displays published Theory subjects from the configured academic curriculum. Upload and publish curriculum records in Academic Curriculum to populate subjects here.'
            : 'Your Question Bank displays only subjects officially assigned to you through published Faculty Allocations by the Sessional Committee. Contact Admin if a subject assignment is pending.'}
        </p>
      </section>
    );
  }

  // ============================================================================
  // SCREEN 4: ADD / EDIT QUESTIONS (SECTION-SPECIFIC DEDICATED PAGE)
  // ============================================================================
  if (subView === 'add-question' && selectedSubject) {
    return (
      <AddQuestionPage
        key={
          editingQuestion
            ? `edit-${editingQuestion.id}`
            : `add-${selectedSubject.id}-${activeSection}`
        }
        subject={selectedSubject}
        section={activeSection}
        user={user}
        existingQuestions={questions}
        initialQuestion={editingQuestion}
        onSaveQuestion={onSaveQuestion}
        onCancel={() => {
          setEditingQuestion(null);
          setSubView(addOriginView);
        }}
        onSavedReturn={(message) => {
          setEditingQuestion(null);
          setToastMessage(message);
          setSubView('view-section');
        }}
        onNavigateToSubjects={() => {
          setEditingQuestion(null);
          setSubView('subjects');
        }}
        onNavigateToOverview={() => {
          setEditingQuestion(null);
          setSubView('overview');
        }}
        onNavigateToSectionList={() => {
          setEditingQuestion(null);
          setSubView('view-section');
        }}
      />
    );
  }

  // ============================================================================
  // SCREEN 5: IMPORT QUESTIONS VIA EXCEL (SECTION-SPECIFIC BULK WORKFLOW)
  // ============================================================================
  if (subView === 'import-excel' && selectedSubject) {
    return (
      <ExcelQuestionImportPage
        key={`excel-${selectedSubject.id}-${activeSection}`}
        subject={selectedSubject}
        section={activeSection}
        user={user}
        existingQuestions={questions}
        importJobs={importJobs}
        onSaveQuestionsBulk={handleBulkSaveFallback}
        onStartImportJob={onStartImportJob}
        onOpenImportJobDetail={onOpenImportJobDetail}
        onEditImportedQuestion={(q) =>
          openAddQuestionForSection(activeSection, 'view-section', q)
        }
        onBackToOverview={() => {
          setToastMessage(null);
          setSubView('overview');
        }}
        onOpenSectionList={(message) => {
          if (message) setToastMessage(message);
          setSubView('view-section');
        }}
        onNavigateToSubjects={() => {
          setToastMessage(null);
          setSubView('subjects');
        }}
      />
    );
  }

  // ============================================================================
  // SCREEN 3: VIEW QUESTIONS (SEPARATE UNIT I–V TABS + LOCF SESSION GROUPS)
  // ============================================================================
  if (subView === 'view-section' && selectedSubject && selectedEntry) {
    const lockedMarks = selectedEntry.sectionMarks[activeSection];
    const hasSharedActiveFilters =
      questionSearch.trim().length > 0 ||
      levelFilter !== 'ALL' ||
      cloFilter !== 'ALL' ||
      verificationFilter !== 'ALL';
    const hasSectionFilters =
      hasSharedActiveFilters ||
      activeTopicFilter !== 'ALL' ||
      showArchived;
    const otherUnitsWithMatches = unitTabs.filter(
      (t) =>
        t.unitNumber !== effectiveActiveUnit &&
        (unitTabCounts.get(t.unitNumber)?.filtered ?? 0) > 0
    );

    return (
      <div className="space-y-4 pb-6">
        {toastMessage && (
          <div className="rounded-2xl bg-emerald-50/90 border border-emerald-200 px-4 py-3 flex items-center justify-between gap-3 text-xs text-emerald-800 shadow-sm">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="font-medium">{toastMessage}</span>
            </div>
            <button
              type="button"
              onClick={() => setToastMessage(null)}
              aria-label="Dismiss notification"
              className="p-1 rounded-lg hover:bg-emerald-100/80 text-emerald-700 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Header: Breadcrumb, Section Heading, Locked Marks Badge */}
        <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <nav
              aria-label="Breadcrumb"
              className="flex flex-wrap items-center gap-1.5 text-xs text-[#64748B]"
            >
              <button
                type="button"
                onClick={() => {
                  setToastMessage(null);
                  setSubView('overview');
                }}
                aria-label="Back to Subject Overview"
                className="w-7 h-7 rounded-xl glass-btn flex items-center justify-center text-[#3975E8] mr-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setToastMessage(null);
                  setSubView('subjects');
                }}
                className="hover:text-[#3975E8] font-medium transition-colors cursor-pointer"
              >
                Question Bank
              </button>
              <ChevronRight className="w-3.5 h-3.5 opacity-60" />
              <button
                type="button"
                onClick={() => {
                  setToastMessage(null);
                  setSubView('overview');
                }}
                className="hover:text-[#3975E8] font-mono-num font-semibold text-[#172554] transition-colors cursor-pointer"
              >
                {selectedSubject.code}
              </button>
              <ChevronRight className="w-3.5 h-3.5 opacity-60" />
              <span className="font-medium text-[#172554]">Section {activeSection}</span>
              <ChevronRight className="w-3.5 h-3.5 opacity-60" />
              <span className="font-semibold text-[#3975E8]">View Questions</span>
            </nav>

            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E9F2FF]/90 border border-[#7657E8]/25 px-3.5 py-1.5 text-xs font-semibold text-[#4B3CC4] shadow-2xs">
              <Lock className="w-3.5 h-3.5 text-[#5A67E8]" />
              <span>
                Section {activeSection} – {lockedMarks}{' '}
                {lockedMarks === 1 ? 'Mark' : 'Marks'} per Question
              </span>
            </span>
          </div>

          <div className="space-y-1">
            <h2 className="font-display text-xl sm:text-2xl font-bold text-[#172554]">
              Section {activeSection} – Questions
            </h2>
            <p className="text-xs sm:text-sm text-[#64748B] flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="font-semibold text-[#172554]">
                {selectedSubject.code} – {selectedSubject.name}
              </span>
              <span aria-hidden="true">|</span>
              <span>Year: {toRomanNumeral(selectedSubject.year)}</span>
              <span aria-hidden="true">|</span>
              <span>Semester: {toRomanNumeral(selectedSubject.semester)}</span>
              <span aria-hidden="true">|</span>
              <span className="font-mono-num">Credits: {selectedSubject.credits}</span>
            </p>
          </div>

          {/* Summary Stat Tile + Search Bar + Filters Toggle + Add Question CTA */}
          <div className="flex flex-col lg:flex-row lg:items-center gap-3 pt-1">
            <div className="glass-subsurface rounded-2xl px-4 py-2.5 flex items-center gap-3 shrink-0">
              <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
                <Layers className="w-4 h-4" />
              </div>
              <div>
                <p className="text-[11px] font-medium text-[#64748B] leading-tight">
                  Questions in this section
                </p>
                <p className="font-mono-num text-xl font-bold text-[#172554] leading-tight mt-0.5">
                  {activeSectionQuestionCount}
                </p>
              </div>
            </div>

            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={questionSearch}
                onChange={(e) => setQuestionSearch(e.target.value)}
                placeholder="Search by question text, topic or subtopic..."
                className="glass-input w-full rounded-2xl pl-10 pr-4 py-2.5 text-sm"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setFiltersOpen((prev) => !prev)}
                aria-expanded={filtersOpen}
                className={`glass-btn rounded-2xl px-4 py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                  filtersOpen ? 'ring-1 ring-[#3975E8]/35 text-[#3975E8]' : ''
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Filters</span>
              </button>

              <button
                type="button"
                onClick={() => openExcelImportForSection(activeSection)}
                className="glass-btn rounded-2xl px-4 py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                <span>Import via Excel</span>
              </button>

              <button
                type="button"
                onClick={() => openAddQuestionForSection(activeSection, 'view-section')}
                className="glass-btn-primary rounded-2xl px-4 py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Add Question</span>
              </button>
            </div>
          </div>

          {/* Compact Verification Summary Strip (real counts only) */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setVerificationFilter('ALL')}
              className={`glass-subsurface rounded-2xl px-3.5 py-2.5 text-left transition-all cursor-pointer ${
                verificationFilter === 'ALL' ? 'ring-1 ring-[#3975E8]/40 bg-white/80' : 'hover:bg-white/75'
              }`}
            >
              <p className="text-[11px] font-medium text-[#64748B]">Total Questions</p>
              <p className="font-mono-num text-lg font-bold text-[#172554] mt-0.5">
                {sectionVerificationStats.total}
              </p>
            </button>

            <button
              type="button"
              onClick={() =>
                setVerificationFilter(verificationFilter === 'aligned' ? 'ALL' : 'aligned')
              }
              className={`glass-subsurface rounded-2xl px-3.5 py-2.5 text-left transition-all cursor-pointer ${
                verificationFilter === 'aligned'
                  ? 'ring-1 ring-emerald-400 bg-emerald-50/70'
                  : 'hover:bg-white/75'
              }`}
            >
              <p className="text-[11px] font-medium text-emerald-700 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" /> Aligned
              </p>
              <p className="font-mono-num text-lg font-bold text-emerald-800 mt-0.5">
                {sectionVerificationStats.aligned}
              </p>
            </button>

            <button
              type="button"
              onClick={() =>
                setVerificationFilter(
                  verificationFilter === 'review_recommended' ? 'ALL' : 'review_recommended'
                )
              }
              className={`glass-subsurface rounded-2xl px-3.5 py-2.5 text-left transition-all cursor-pointer ${
                verificationFilter === 'review_recommended'
                  ? 'ring-1 ring-amber-400 bg-amber-50/75'
                  : 'hover:bg-white/75'
              }`}
            >
              <p className="text-[11px] font-medium text-amber-800 inline-flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" /> Review Recommended
              </p>
              <p className="font-mono-num text-lg font-bold text-amber-900 mt-0.5">
                {sectionVerificationStats.reviewRecommended}
              </p>
            </button>

            <button
              type="button"
              onClick={() =>
                setVerificationFilter(
                  verificationFilter === 'retained_by_faculty' ? 'ALL' : 'retained_by_faculty'
                )
              }
              className={`glass-subsurface rounded-2xl px-3.5 py-2.5 text-left transition-all cursor-pointer ${
                verificationFilter === 'retained_by_faculty'
                  ? 'ring-1 ring-indigo-400 bg-indigo-50/75'
                  : 'hover:bg-white/75'
              }`}
            >
              <p className="text-[11px] font-medium text-indigo-700 inline-flex items-center gap-1">
                <ShieldCheck className="w-3 h-3" /> Retained by Faculty
              </p>
              <p className="font-mono-num text-lg font-bold text-indigo-800 mt-0.5">
                {sectionVerificationStats.retainedByFaculty}
              </p>
            </button>

            <button
              type="button"
              onClick={() =>
                setVerificationFilter(
                  verificationFilter === 'mismatch_detected' ? 'ALL' : 'mismatch_detected'
                )
              }
              className={`glass-subsurface rounded-2xl px-3.5 py-2.5 text-left transition-all cursor-pointer ${
                verificationFilter === 'mismatch_detected'
                  ? 'ring-1 ring-rose-400 bg-rose-50/75'
                  : 'hover:bg-white/75'
              }`}
            >
              <p className="text-[11px] font-medium text-rose-700 inline-flex items-center gap-1">
                <AlertCircle className="w-3 h-3" /> Mismatch Detected
              </p>
              <p className="font-mono-num text-lg font-bold text-rose-800 mt-0.5">
                {sectionVerificationStats.mismatchDetected}
              </p>
            </button>
          </div>

          {/* 4-Column Compact Filter Controls (Syllabus Content, Assessment Level, CLO, Verification Status) */}
          {filtersOpen && (
            <div className="space-y-2.5 pt-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-[#172554] pl-0.5 block">
                    Syllabus Content ({unitLabel(effectiveActiveUnit)})
                  </label>
                  <select
                    value={activeTopicFilter}
                    onChange={(e) =>
                      setTopicFilterByUnit((prev) => ({
                        ...prev,
                        [effectiveActiveUnit]: e.target.value,
                      }))
                    }
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs font-medium"
                  >
                    <option value="ALL">All Sessions in {unitLabel(effectiveActiveUnit)}</option>
                    {activeUnitSessions.map((session) => (
                      <option key={session.key} value={session.key}>
                        {session.fullLabel}
                      </option>
                    ))}
                    {activeUnitHasUnmapped && (
                      <option value="__UNMAPPED__">Unmapped Syllabus Content</option>
                    )}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-[#172554] pl-0.5 block">
                    Assessment Level
                  </label>
                  <select
                    value={levelFilter}
                    onChange={(e) => setLevelFilter(e.target.value)}
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs font-medium"
                  >
                    <option value="ALL">All Levels</option>
                    {(['L1', 'L2', 'L3'] as AssessmentLevel[]).map((lvl) => (
                      <option key={lvl} value={lvl}>
                        {lvl} – {ASSESSMENT_LEVELS[lvl].label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-[#172554] pl-0.5 block">
                    CLO
                  </label>
                  <select
                    value={cloFilter}
                    onChange={(e) => setCloFilter(e.target.value)}
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs font-medium"
                  >
                    <option value="ALL">All CLOs</option>
                    {selectedSubject.clos.map((c) => (
                      <option key={c.id} value={c.code}>
                        {c.code}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-[#172554] pl-0.5 block">
                    Verification Status
                  </label>
                  <select
                    value={verificationFilter}
                    onChange={(e) =>
                      setVerificationFilter(e.target.value as DisplayedVerificationStatus | 'ALL')
                    }
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs font-medium"
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="aligned">Aligned</option>
                    <option value="review_recommended">Review Recommended</option>
                    <option value="retained_by_faculty">Retained by Faculty</option>
                    <option value="mismatch_detected">Mismatch Detected</option>
                    <option value="verification_pending">Verification Pending</option>
                    <option value="verification_in_progress">Verification in Progress</option>
                    <option value="not_fully_verified">Not Fully Verified</option>
                    <option value="verification_failed">Verification Failed</option>
                    <option value="not_configured">Not Configured</option>
                    <option value="not_yet_verified">Not Yet Verified</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B] pt-1">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5">
                    <span>Order within session:</span>
                    <select
                      value={sortQuestions}
                      onChange={(e) => setSortQuestions(e.target.value as QuestionSecondarySort)}
                      className="glass-input rounded-lg px-2 py-1 text-xs font-medium text-[#172554]"
                    >
                      <option value="locf">Default (Creation Order)</option>
                      <option value="newest">Recently Updated</option>
                      <option value="level">Assessment Level</option>
                      <option value="clo">CLO Code</option>
                    </select>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showArchived}
                      onChange={(e) => setShowArchived(e.target.checked)}
                      className="rounded accent-[#3975E8]"
                    />
                    <span>Show archived</span>
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  {hasSectionFilters && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuestionSearch('');
                        setTopicFilterByUnit({});
                        setLevelFilter('ALL');
                        setCloFilter('ALL');
                        setVerificationFilter('ALL');
                        setShowArchived(false);
                      }}
                      className="text-xs font-semibold text-[#3975E8] hover:underline cursor-pointer"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Data Load Error Notice (if any) */}
        {loadError && (
          <div
            role="alert"
            className="rounded-2xl bg-rose-50/90 border border-rose-200 px-4 py-3 flex items-start gap-2.5 text-xs text-rose-800 shadow-sm"
          >
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Unable to refresh all Question Bank records</p>
              <p className="text-rose-700 mt-0.5">{loadError}</p>
            </div>
          </div>
        )}

        {/* Scroll Anchor for Unit Switching */}
        <div ref={unitContentTopRef} className="scroll-mt-4" />

        {/* Separate Sticky Unit Tabs (Unit I – Unit V) within the Same View Questions Page */}
        <div
          role="tablist"
          aria-label="Syllabus Units"
          className="sticky top-3 z-20 glass-panel-strong rounded-2xl p-2 shadow-[0_12px_32px_-16px_rgba(23,37,84,0.22)]"
        >
          <div
            className={`grid grid-cols-2 gap-1.5 ${
              unitTabs.length <= 2
                ? 'sm:grid-cols-2'
                : unitTabs.length === 3
                ? 'sm:grid-cols-3'
                : unitTabs.length === 4
                ? 'sm:grid-cols-4'
                : 'sm:grid-cols-5'
            }`}
          >
            {unitTabs.map((tab) => {
              const isSelected = tab.unitNumber === effectiveActiveUnit;
              const counts = unitTabCounts.get(tab.unitNumber) ?? { total: 0, filtered: 0 };
              const showFilteredPair =
                (hasSharedActiveFilters ||
                  (topicFilterByUnit[tab.unitNumber] ?? 'ALL') !== 'ALL') &&
                counts.filtered !== counts.total;

              return (
                <button
                  key={tab.unitNumber}
                  id={`qb-unit-tab-${tab.unitNumber}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  aria-controls={`qb-unit-panel-${tab.unitNumber}`}
                  onClick={() => handleSelectUnitTab(tab.unitNumber)}
                  title={
                    tab.title
                      ? `${unitLabel(tab.unitNumber)} — ${tab.title}`
                      : unitLabel(tab.unitNumber)
                  }
                  className={`rounded-xl px-3 py-2.5 text-left transition-all flex items-center justify-between gap-2 cursor-pointer ${
                    isSelected
                      ? 'bg-gradient-to-r from-[#5274F2] via-[#686AEF] to-[#8662EE] text-white font-semibold shadow-[0_8px_22px_-6px_rgba(82,116,242,0.52)]'
                      : 'bg-white/65 hover:bg-white/95 text-[#172554] font-medium border border-white/80 hover:border-[#3975E8]/25'
                  }`}
                >
                  <span className="font-display text-xs sm:text-[13px] font-bold truncate">
                    {unitLabel(tab.unitNumber)}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-mono-num font-bold tabular-nums shrink-0 ${
                      isSelected
                        ? 'bg-white/20 text-white'
                        : 'bg-[#E9F2FF] text-[#2563EB] border border-[#BFDBFE]/70'
                    }`}
                  >
                    {showFilteredPair ? `${counts.filtered}/${counts.total}` : counts.total}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Selected Unit Content Area — Displays All Saved Questions Grouped by Official LOCF Session Order */}
        <div
          id={`qb-unit-panel-${effectiveActiveUnit}`}
          role="tabpanel"
          aria-labelledby={`qb-unit-tab-${effectiveActiveUnit}`}
          className="space-y-4"
        >
          {/* Active Unit Header Summary Strip */}
          <section className="glass-panel rounded-2xl px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display text-sm sm:text-base font-bold text-[#172554]">
                  {unitLabel(effectiveActiveUnit)}
                </h3>
                {activeUnitMeta?.title && (
                  <span className="text-xs sm:text-[13px] text-[#475569] font-medium">
                    — {activeUnitMeta.title}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#64748B] mt-0.5">
                Grouped strictly by official PCI 2026 LOCF syllabus session sequence
                {activeUnitSessions.length > 0
                  ? ` (${activeUnitSessions.length} configured session${
                      activeUnitSessions.length === 1 ? '' : 's'
                    })`
                  : ''}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full bg-[#E9F2FF]/90 border border-[#BFDBFE]/80 px-3 py-1 font-mono-num font-semibold text-[#1E40AF] tabular-nums">
                {activeUnitFilteredQuestions.length === activeUnitBaseQuestions.length
                  ? `${activeUnitBaseQuestions.length} ${
                      activeUnitBaseQuestions.length === 1 ? 'Question' : 'Questions'
                    }`
                  : `${activeUnitFilteredQuestions.length} of ${activeUnitBaseQuestions.length} Questions`}
              </span>
              {activeUnitSessionGroups.length > 0 && (
                <span className="rounded-full bg-white/80 border border-white px-3 py-1 font-medium text-[#475569] tabular-nums">
                  {activeUnitSessionGroups.length}{' '}
                  {activeUnitSessionGroups.length === 1 ? 'Session Group' : 'Session Groups'}
                </span>
              )}
            </div>
          </section>

          {loading ? (
            <section className="glass-panel rounded-3xl py-16 px-6 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl icon-glass-blue mx-auto flex items-center justify-center">
                <Loader2 className="w-5 h-5 animate-spin" />
              </div>
              <h3 className="font-display text-base font-bold text-[#172554]">
                Loading {unitLabel(effectiveActiveUnit)} questions…
              </h3>
              <p className="text-xs text-[#64748B]">
                Retrieving saved Question Bank records and LOCF syllabus sessions.
              </p>
            </section>
          ) : activeUnitBaseQuestions.length === 0 ? (
            <section className="glass-panel rounded-3xl py-14 px-6 text-center space-y-3">
              <div className="w-14 h-14 rounded-2xl icon-glass-blue mx-auto flex items-center justify-center">
                <BookOpen className="w-6 h-6" />
              </div>
              <h3 className="font-display text-base font-bold text-[#172554]">
                No questions added for {unitLabel(effectiveActiveUnit)} in Section {activeSection}{' '}
                yet.
              </h3>
              <p className="text-xs text-[#64748B] max-w-md mx-auto leading-relaxed">
                Add syllabus-mapped {lockedMarks}-mark questions for{' '}
                {unitLabel(effectiveActiveUnit)} individually or import them in bulk via Excel so
                they are immediately available in the Question Paper Builder.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2.5 mt-1">
                <button
                  type="button"
                  onClick={() => openAddQuestionForSection(activeSection, 'view-section')}
                  className="glass-btn-primary rounded-xl px-5 py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Question</span>
                </button>
                <button
                  type="button"
                  onClick={() => openExcelImportForSection(activeSection)}
                  className="glass-btn rounded-xl px-5 py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                  <span>Import via Excel</span>
                </button>
              </div>
            </section>
          ) : activeUnitSessionGroups.length === 0 ? (
            <section className="glass-panel rounded-3xl py-12 px-6 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl icon-glass-violet mx-auto flex items-center justify-center">
                <Search className="w-5 h-5" />
              </div>
              <h3 className="font-display text-base font-bold text-[#172554]">
                No questions in {unitLabel(effectiveActiveUnit)} match the current filters.
              </h3>
              <p className="text-xs text-[#64748B] max-w-md mx-auto leading-relaxed">
                {unitLabel(effectiveActiveUnit)} has {activeUnitBaseQuestions.length} saved{' '}
                {activeUnitBaseQuestions.length === 1 ? 'question' : 'questions'} in Section{' '}
                {activeSection}. Adjust your search or clear filters to view them.
                {otherUnitsWithMatches.length > 0 && (
                  <>
                    {' '}
                    Matching questions exist in{' '}
                    {otherUnitsWithMatches.map((u) => unitLabel(u.unitNumber)).join(', ')}.
                  </>
                )}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {hasSectionFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuestionSearch('');
                      setTopicFilterByUnit((prev) => ({
                        ...prev,
                        [effectiveActiveUnit]: 'ALL',
                      }));
                      setLevelFilter('ALL');
                      setCloFilter('ALL');
                      setVerificationFilter('ALL');
                      setShowArchived(false);
                    }}
                    className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold text-[#3975E8] cursor-pointer"
                  >
                    Clear Filters
                  </button>
                )}
              </div>
            </section>
          ) : (
            <div className="space-y-4">
              {activeUnitSessionGroups.map((sessionGroup) => {
                const groupQuestionIds = sessionGroup.questions.map((r) => r.id);
                const allChecked =
                  groupQuestionIds.length > 0 &&
                  groupQuestionIds.every((id) => selectedQuestionIds.includes(id));
                const headerTint = sessionGroup.isUnmapped
                  ? 'bg-amber-50/85 border-amber-200/80 text-amber-950'
                  : UNIT_SESSION_HEADER_STYLES[effectiveActiveUnit];

                return (
                  <section
                    key={sessionGroup.key}
                    className="glass-panel rounded-2xl overflow-hidden"
                  >
                    {/* Official LOCF Syllabus Session Heading */}
                    <div
                      className={`px-4 sm:px-5 py-3 flex flex-wrap items-start justify-between gap-3 border-b ${headerTint}`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        {sessionGroup.isUnmapped ? (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-amber-100 border border-amber-300/80 px-2 py-0.5 text-[11px] font-bold text-amber-800 shrink-0 mt-0.5">
                            <AlertTriangle className="w-3 h-3" />
                            <span>Unmapped</span>
                          </span>
                        ) : sessionGroup.sessionCode ? (
                          <span className="inline-flex items-center rounded-lg bg-white/90 border border-[#3975E8]/25 px-2.5 py-0.5 font-mono-num text-xs font-bold text-[#2563EB] shrink-0 mt-0.5 shadow-2xs">
                            {sessionGroup.sessionCode}
                          </span>
                        ) : null}

                        <div className="min-w-0 space-y-0.5">
                          <h4 className="font-display text-xs sm:text-sm font-bold text-[#172554] leading-snug">
                            {sessionGroup.headingTitle}
                          </h4>
                          {sessionGroup.isUnmapped ? (
                            <p className="text-[11px] text-amber-800/90">
                              Missing or unrecognized LOCF session mapping — edit individual
                              questions to assign an official syllabus session.
                            </p>
                          ) : sessionGroup.subtopics.length > 0 ? (
                            <p className="text-[11px] text-[#64748B] leading-relaxed">
                              {sessionGroup.subtopics.join(' · ')}
                            </p>
                          ) : null}
                        </div>
                      </div>

                      <span className="rounded-full bg-white/85 border border-white px-2.5 py-0.5 text-[11px] font-semibold text-[#3975E8] tabular-nums shrink-0">
                        {sessionGroup.questions.length}{' '}
                        {sessionGroup.questions.length === 1 ? 'Question' : 'Questions'}
                      </span>
                    </div>

                    {/* Session Questions Table (Natural Document Vertical Scroll, Horizontal Scroll Only on Narrow Screens) */}
                    <div className="bg-white/60 overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b hairline-divider text-[11px] font-bold text-[#64748B] bg-white/40">
                            <th className="py-2.5 pl-4 pr-2 w-10">
                              <input
                                type="checkbox"
                                checked={allChecked}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedQuestionIds((prev) =>
                                      Array.from(new Set([...prev, ...groupQuestionIds]))
                                    );
                                  } else {
                                    setSelectedQuestionIds((prev) =>
                                      prev.filter((id) => !groupQuestionIds.includes(id))
                                    );
                                  }
                                }}
                                aria-label={`Select all questions in ${sessionGroup.fullLabel}`}
                                className="rounded accent-[#3975E8]"
                              />
                            </th>
                            <th className="py-2.5 px-3 min-w-[260px]">Question</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap text-center">Marks</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap text-center">Unit</th>
                            <th className="py-2.5 px-3 min-w-[150px]">Syllabus Content</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap text-center">CLO</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap text-center">Level</th>
                            <th className="py-2.5 px-2.5 whitespace-nowrap">Author</th>
                            <th className="py-2.5 px-3 whitespace-nowrap">Alignment Status</th>
                            <th className="py-2.5 pl-3 pr-4 whitespace-nowrap text-right">
                              Actions
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#172554]/[0.06]">
                          {sessionGroup.questions.map((q) => {
                            const isChecked = selectedQuestionIds.includes(q.id);
                            const isDetailOpen = expandedDetailId === q.id;
                            const manageable = canManageQuestion(q);
                            const matchedClo = selectedSubject.clos.find(
                              (c) => c.id === q.cloId || c.code === q.cloCode
                            );
                            const qSessionCode =
                              q.sessionCode || extractSessionCode(q.topicTitle);
                                const subtopics =
                                  topicSubtopicsLookup.get(q.topicId) ??
                                  topicSubtopicsLookup.get(q.topicTitle.toLowerCase()) ??
                                  [];
                                const isOneMarkMcq = isMcqMarks(lockedMarks);
                                const isCompleteMcq = isOneMarkMcq && hasCompleteMcqData(q);

                                return (
                                  <React.Fragment key={q.id}>
                                    <tr
                                      className={`transition-colors hover:bg-white/80 ${
                                        q.archived ? 'opacity-60' : ''
                                      } ${isDetailOpen ? 'bg-[#E9F2FF]/45' : ''}`}
                                    >
                                      <td className="py-3 pl-4 pr-2 align-top">
                                        <input
                                          type="checkbox"
                                          checked={isChecked}
                                          onChange={(e) => {
                                            setSelectedQuestionIds((prev) =>
                                              e.target.checked
                                                ? [...prev, q.id]
                                                : prev.filter((id) => id !== q.id)
                                            );
                                          }}
                                          aria-label="Select question"
                                          className="mt-1 rounded accent-[#3975E8]"
                                        />
                                      </td>
                                      <td className="py-3 px-3 align-top">
                                        <div className="text-xs sm:text-[13px] font-medium text-[#172554] leading-relaxed line-clamp-2">
                                          <FormattedQuestionContent
                                            text={q.text}
                                            formattedHtml={q.formattedHtml}
                                          />
                                        </div>
                                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                          {isOneMarkMcq && (
                                            isCompleteMcq ? (
                                              <span className="inline-flex items-center gap-1 rounded-md bg-cyan-50 border border-cyan-200 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-800">
                                                MCQ · Answer: {q.correctOption}
                                              </span>
                                            ) : (
                                              <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                                MCQ options required — edit to complete
                                              </span>
                                            )
                                          )}
                                          {q.archived && (
                                            <span className="inline-block rounded-md bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">
                                              Archived
                                            </span>
                                          )}
                                        </div>
                                      </td>
                                      <td className="py-3 px-2.5 align-top text-center whitespace-nowrap font-mono-num text-xs font-bold text-[#172554]">
                                        {lockedMarks}
                                      </td>
                                      <td className="py-3 px-2.5 align-top text-center whitespace-nowrap text-xs font-semibold text-[#475569]">
                                        {unitLabel(q.unitNumber)}
                                      </td>
                                      <td className="py-3 px-3 align-top text-xs text-[#475569]">
                                        <span className="line-clamp-2">
                                          {q.topicTitle || '—'}
                                        </span>
                                      </td>
                                      <td className="py-3 px-2.5 align-top text-center whitespace-nowrap">
                                        <span className="inline-flex rounded-full bg-[#F3E8FF] border border-[#E9D5FF] px-2.5 py-0.5 font-mono-num text-[11px] font-bold text-[#7E22CE]">
                                          {q.cloCode || '—'}
                                        </span>
                                      </td>
                                      <td className="py-3 px-2.5 align-top text-center whitespace-nowrap">
                                        <span className="inline-flex rounded-full bg-[#EEEBFF] border border-[#DDD6FE] px-2.5 py-0.5 font-mono-num text-[11px] font-bold text-[#5B46E8]">
                                          {q.assessmentLevel}
                                        </span>
                                      </td>
                                      <td className="py-3 px-2.5 align-top whitespace-nowrap text-[11px] font-mono-num text-[#64748B]">
                                        @{q.createdBy}
                                      </td>
                                      <td className="py-3 px-3 align-top whitespace-nowrap">
                                        <AlignmentStatusBadge
                                          verification={q.verification}
                                          verifying={Boolean(verifyingQuestionIds[q.id])}
                                          onOpenDetails={() => setAlignmentDrawerQuestionId(q.id)}
                                          onRequestVerify={() =>
                                            handleRunVerificationForQuestion(q, selectedSubject, true)
                                          }
                                        />
                                      </td>
                                      <td className="py-3 pl-3 pr-4 align-top whitespace-nowrap">
                                        <div className="flex items-center justify-end gap-1">
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setExpandedDetailId(isDetailOpen ? null : q.id)
                                            }
                                            title={isDetailOpen ? 'Hide details' : 'View details'}
                                            aria-label="View question details"
                                            className={`p-1.5 rounded-lg border transition-colors cursor-pointer ${
                                              isDetailOpen
                                                ? 'bg-[#3975E8] text-white border-[#3975E8]'
                                                : 'bg-white/85 border-white text-[#172554] hover:text-[#3975E8]'
                                            }`}
                                          >
                                            <Eye className="w-3.5 h-3.5" />
                                          </button>

                                          {(() => {
                                            const rowDisplayedStatus = getDisplayedVerificationStatus(
                                              q.verification
                                            );
                                            const allowRetry =
                                              rowDisplayedStatus === 'verification_failed' ||
                                              rowDisplayedStatus === 'not_yet_verified' ||
                                              rowDisplayedStatus === 'not_fully_verified';
                                            if (!allowRetry) return null;
                                            return (
                                              <button
                                                type="button"
                                                disabled={Boolean(verifyingQuestionIds[q.id])}
                                                onClick={() =>
                                                  handleRunVerificationForQuestion(
                                                    q,
                                                    selectedSubject,
                                                    true
                                                  )
                                                }
                                                title="Retry curriculum alignment verification"
                                                aria-label="Retry curriculum alignment verification"
                                                className="p-1.5 rounded-lg bg-white/85 border border-white text-[#5B46E8] hover:bg-[#EEEBFF]/80 transition-colors cursor-pointer disabled:opacity-50"
                                              >
                                                <RefreshCw
                                                  className={`w-3.5 h-3.5 ${
                                                    verifyingQuestionIds[q.id]
                                                      ? 'animate-spin'
                                                      : ''
                                                  }`}
                                                />
                                              </button>
                                            );
                                          })()}

                                          {manageable && (
                                            <>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  openAddQuestionForSection(
                                                    activeSection,
                                                    'view-section',
                                                    q
                                                  )
                                                }
                                                title="Edit question"
                                                aria-label="Edit question"
                                                className="p-1.5 rounded-lg bg-white/85 border border-white text-[#172554] hover:text-[#3975E8] transition-colors cursor-pointer"
                                              >
                                                <Pencil className="w-3.5 h-3.5" />
                                              </button>

                                              <button
                                                type="button"
                                                onClick={() => setArchiveTarget(q)}
                                                title={
                                                  q.archived
                                                    ? 'Restore question'
                                                    : 'Archive question'
                                                }
                                                aria-label={
                                                  q.archived
                                                    ? 'Restore question'
                                                    : 'Archive question'
                                                }
                                                className={`p-1.5 rounded-lg bg-white/85 border border-white transition-colors cursor-pointer ${
                                                  q.archived
                                                    ? 'text-emerald-700 hover:bg-emerald-50'
                                                    : 'text-rose-600 hover:bg-rose-50'
                                                }`}
                                              >
                                                {q.archived ? (
                                                  <RotateCcw className="w-3.5 h-3.5" />
                                                ) : (
                                                  <Archive className="w-3.5 h-3.5" />
                                                )}
                                              </button>
                                            </>
                                          )}
                                        </div>
                                      </td>
                                    </tr>

                                    {/* Expanded Question Detail Panel */}
                                    {isDetailOpen && (
                                      <tr className="bg-[#F5F9FF]/90">
                                        <td colSpan={10} className="px-5 py-4">
                                          <div className="glass-panel rounded-2xl p-4 sm:p-5 space-y-4">
                                            <div className="flex items-start justify-between gap-3">
                                              <div className="space-y-2 flex-1 min-w-0">
                                                <p className="text-[11px] font-bold uppercase tracking-wider text-[#3975E8]">
                                                  Complete Question &amp; Academic Mapping
                                                </p>
                                                <div className="text-sm text-[#172554] leading-relaxed">
                                                  <FormattedQuestionContent
                                                    text={q.text}
                                                    formattedHtml={q.formattedHtml}
                                                  />
                                                </div>
                                                {q.mcqOptions && q.mcqOptions.some((o) => o.text.trim()) && (
                                                  <McqOptionsDisplay
                                                    options={q.mcqOptions}
                                                    correctOption={q.correctOption}
                                                    explanation={q.mcqExplanation}
                                                    showAnswerKey
                                                  />
                                                )}
                                              </div>
                                              <button
                                                type="button"
                                                onClick={() => setExpandedDetailId(null)}
                                                aria-label="Close detail panel"
                                                className="p-1.5 rounded-lg glass-btn text-[#64748B] hover:text-[#172554] cursor-pointer"
                                              >
                                                <X className="w-3.5 h-3.5" />
                                              </button>
                                            </div>

                                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs pt-2 border-t hairline-divider">
                                              <div>
                                                <p className="text-[11px] text-[#64748B]">Marks</p>
                                                <p className="font-mono-num font-bold text-[#172554] mt-0.5">
                                                  {lockedMarks} {lockedMarks === 1 ? 'Mark' : 'Marks'} (Section {activeSection})
                                                </p>
                                              </div>
                                              <div>
                                                <p className="text-[11px] text-[#64748B]">Format (Auto)</p>
                                                <p className="font-semibold text-[#172554] mt-0.5">
                                                  {isOneMarkMcq ? 'Multiple Choice (MCQ)' : 'Descriptive'}
                                                </p>
                                              </div>
                                              <div>
                                                <p className="text-[11px] text-[#64748B]">Unit</p>
                                                <p className="font-semibold text-[#172554] mt-0.5">
                                                  {unitLabel(q.unitNumber)}
                                                </p>
                                              </div>
                                              <div>
                                                <p className="text-[11px] text-[#64748B]">Assessment Level</p>
                                                <p className="font-semibold text-[#172554] mt-0.5">
                                                  {q.assessmentLevel} – {ASSESSMENT_LEVELS[q.assessmentLevel].label}
                                                </p>
                                              </div>
                                            </div>

                                            <div className="glass-subsurface rounded-xl p-3 space-y-1 text-xs">
                                              <div className="flex items-center gap-2">
                                                <p className="text-[11px] font-semibold text-[#64748B]">
                                                  Syllabus Content (LOCF)
                                                </p>
                                                {qSessionCode && (
                                                  <span className="font-mono-num text-[10px] font-bold rounded bg-[#E9F2FF] border border-[#C5DCFF] px-1.5 py-0.5 text-[#2563EB]">
                                                    {qSessionCode}
                                                  </span>
                                                )}
                                              </div>
                                              <p className="font-semibold text-[#172554] leading-relaxed">
                                                {q.topicTitle || '—'}
                                              </p>
                                              {subtopics.length > 0 && (
                                                <p className="text-[11px] text-[#64748B]">
                                                  {subtopics.join(' · ')}
                                                </p>
                                              )}
                                            </div>

                                            <AcademicOutcomeContributionPanel
                                              clo={matchedClo}
                                              fallbackCloCode={q.cloCode}
                                              fallbackPoMappings={q.poMappings}
                                              fallbackPsoMappings={q.psoMappings}
                                              compact
                                            />

                                            {q.facultyNote && (
                                              <div className="glass-subsurface rounded-xl px-3 py-2 text-xs text-[#475569]">
                                                <span className="font-semibold text-[#172554]">
                                                  Faculty Note (Faculty-only):{' '}
                                                </span>
                                                {q.facultyNote}
                                              </div>
                                            )}

                                            {isActiveFacultyRetention(q.verification) &&
                                              q.verification?.facultyDecision && (
                                                <div className="rounded-xl bg-indigo-50/85 border border-indigo-200 px-3.5 py-2.5 text-xs space-y-1.5">
                                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                                    <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-800">
                                                      <ShieldCheck className="w-3.5 h-3.5 text-indigo-600" />
                                                      Retained by Faculty
                                                    </span>
                                                    <span className="text-[11px] text-indigo-700/90">
                                                      Original AI Result:{' '}
                                                      <strong>
                                                        {getVerificationStatusLabel(
                                                          q.verification.status
                                                        )}
                                                      </strong>
                                                    </span>
                                                  </div>
                                                  <p className="text-[#172554] leading-relaxed">
                                                    <span className="font-semibold text-indigo-800">
                                                      Academic Justification:{' '}
                                                    </span>
                                                    {q.verification.facultyDecision.justification}
                                                  </p>
                                                  <p className="text-[11px] text-indigo-700/85 font-mono-num">
                                                    Faculty ID:{' '}
                                                    {q.verification.facultyDecision.facultyId ||
                                                      q.verification.facultyDecision.decidedBy}{' '}
                                                    ·{' '}
                                                    {new Date(
                                                      q.verification.facultyDecision.decidedAt
                                                    ).toLocaleString()}
                                                  </p>
                                                </div>
                                              )}

                                            <div className="flex flex-wrap items-center justify-end gap-2.5 text-[11px] text-[#64748B] pt-1">
                                              {q.importSource === 'excel_import' && (
                                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                                                  <FileSpreadsheet className="w-3 h-3" />
                                                  Excel Import
                                                  {q.importRowNumber ? ` (Row ${q.importRowNumber})` : ''}
                                                </span>
                                              )}
                                              <span>Added by @{q.createdBy}</span>
                                              {q.usedInSubmissionIds.length > 0 && (
                                                <span className="inline-flex items-center gap-1 text-[#3975E8] font-medium">
                                                  <Lock className="w-3 h-3" />
                                                  Used in {q.usedInSubmissionIds.length} submitted paper
                                                  {q.usedInSubmissionIds.length === 1 ? '' : 's'}
                                                </span>
                                              )}
                                            </div>
                                          </div>
                                        </td>
                                      </tr>
                                    )}
                                  </React.Fragment>
                                );
                              })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>

        {/* In-App Archive / Restore Confirmation Modal */}
        {archiveTarget && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="archive-dialog-title"
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#172554]/20 backdrop-blur-sm"
          >
            <div className="glass-panel-strong rounded-3xl p-6 max-w-md w-full space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl icon-glass-peach flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3
                    id="archive-dialog-title"
                    className="font-display text-base font-bold text-[#172554]"
                  >
                    {archiveTarget.archived ? 'Restore this question?' : 'Archive this question?'}
                  </h3>
                  <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                    {archiveTarget.archived
                      ? 'Restoring makes this question active again in the Question Bank and Question Paper Builder.'
                      : 'Archiving removes this question from active Question Paper Builder selection without permanently deleting it or altering submitted question papers.'}
                  </p>
                </div>
              </div>

              <div className="glass-subsurface rounded-xl p-3 text-xs text-[#172554] line-clamp-3">
                {archiveTarget.text}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setArchiveTarget(null)}
                  className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmArchiveToggle}
                  className={`rounded-xl px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer ${
                    archiveTarget.archived
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : 'bg-rose-600 hover:bg-rose-700'
                  }`}
                >
                  {archiveTarget.archived ? 'Restore Question' : 'Confirm Archive'}
                </button>
              </div>
            </div>
          </div>
        )}
        {/* Click-to-Open Alignment Details Slide-Over Panel (Closed by Default) */}
        {alignmentDrawerQuestion && alignmentDrawerQuestion.verification && (
          <AlignmentDetailsDrawer
            target={{
              label: `Section ${activeSection} · ${unitLabel(alignmentDrawerQuestion.unitNumber)}`,
              text: alignmentDrawerQuestion.text,
              formattedHtml: alignmentDrawerQuestion.formattedHtml,
              marks: lockedMarks,
              unitNumber: alignmentDrawerQuestion.unitNumber,
              topicId: alignmentDrawerQuestion.topicId,
              topicTitle: alignmentDrawerQuestion.topicTitle,
              slo: alignmentDrawerQuestion.slo,
              cloId: alignmentDrawerQuestion.cloId,
              cloCode: alignmentDrawerQuestion.cloCode,
              assessmentLevel: alignmentDrawerQuestion.assessmentLevel,
              verification: alignmentDrawerQuestion.verification,
            }}
            subject={selectedSubject}
            allSubjectQuestions={questions.filter(
              (item) => item.subjectId === selectedSubject.id && !item.archived
            )}
            canEdit={canManageQuestion(alignmentDrawerQuestion)}
            onReviewMapping={() => {
              const q = alignmentDrawerQuestion;
              setAlignmentDrawerQuestionId(null);
              openAddQuestionForSection(activeSection, 'view-section', q);
            }}
            onEditQuestion={() => {
              const q = alignmentDrawerQuestion;
              setAlignmentDrawerQuestionId(null);
              openAddQuestionForSection(activeSection, 'view-section', q);
            }}
            onRetainWithJustification={(justification) =>
              handleRetainWithJustification(alignmentDrawerQuestion, justification)
            }
            onClose={() => setAlignmentDrawerQuestionId(null)}
          />
        )}
      </div>
    );
  }

  // ============================================================================
  // SCREEN 2: SUBJECT QUESTION BANK OVERVIEW (THREE SECTION CARDS: A, B, C)
  // ============================================================================
  if (subView === 'overview' && selectedSubject && selectedEntry) {
    const { sectionCounts, sectionMarks } = selectedEntry;
    const sections: ExamSection[] = ['A', 'B', 'C'];

    return (
      <div className="space-y-5 pb-6">
        {toastMessage && (
          <div className="rounded-2xl bg-emerald-50/90 border border-emerald-200 px-4 py-3 flex items-center justify-between gap-3 text-xs text-emerald-800 shadow-sm">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="font-medium">{toastMessage}</span>
            </div>
            <button
              type="button"
              onClick={() => setToastMessage(null)}
              aria-label="Dismiss notification"
              className="p-1 rounded-lg hover:bg-emerald-100/80 text-emerald-700 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Breadcrumb & Subject Overview Heading */}
        <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <nav
              aria-label="Breadcrumb"
              className="flex flex-wrap items-center gap-1.5 text-xs text-[#64748B]"
            >
              <button
                type="button"
                onClick={() => {
                  setToastMessage(null);
                  setSubView('subjects');
                }}
                aria-label="Back to Subject List"
                className="w-7 h-7 rounded-xl glass-btn flex items-center justify-center text-[#3975E8] mr-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setToastMessage(null);
                  setSubView('subjects');
                }}
                className="hover:text-[#3975E8] font-medium transition-colors cursor-pointer"
              >
                Question Bank
              </button>
              <ChevronRight className="w-3.5 h-3.5 opacity-60" />
              <span className="font-mono-num font-semibold text-[#172554]">
                {selectedSubject.code}
              </span>
            </nav>

            {onOpenPaperBuilder && (
              <button
                type="button"
                onClick={() => onOpenPaperBuilder(selectedSubject.id)}
                className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <FilePlus2 className="w-3.5 h-3.5 text-[#3975E8]" />
                <span>Prepare Paper</span>
              </button>
            )}
          </div>

          <h2 className="font-display text-xl sm:text-2xl font-bold text-[#172554]">
            Question Bank – Subject
          </h2>

          {/* Subject Details & Dynamic Examination Pattern Card */}
          <div className="glass-subsurface rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-start gap-3.5 min-w-0">
              <div className="w-11 h-11 rounded-2xl icon-glass-blue flex items-center justify-center shrink-0">
                <BookOpen className="w-5 h-5" />
              </div>
              <div className="min-w-0 space-y-1">
                <h3 className="font-display text-base sm:text-lg font-bold text-[#172554]">
                  {selectedSubject.code} – {selectedSubject.name}
                </h3>
                <p className="text-xs text-[#64748B] flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span>Year: {toRomanNumeral(selectedSubject.year)}</span>
                  <span aria-hidden="true">|</span>
                  <span>Semester: {toRomanNumeral(selectedSubject.semester)}</span>
                  <span aria-hidden="true">|</span>
                  <span className="font-mono-num font-semibold text-[#172554]">
                    Credits: {selectedSubject.credits}
                  </span>
                  <span aria-hidden="true">|</span>
                  <span className="font-mono-num font-semibold text-[#3975E8]">
                    Total Questions: {sectionCounts.total}
                  </span>
                </p>
                {(selectedSubject.programme || selectedSubject.regulation) && (
                  <p className="text-[11px] text-[#64748B]">
                    {[selectedSubject.programme, selectedSubject.regulation, selectedSubject.academicYear]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-col lg:items-end gap-1.5 shrink-0">
              <span className="inline-flex rounded-full bg-[#EFEBFF] border border-[#DDD6FE] px-3 py-1 text-[11px] font-bold text-[#5B46E8] w-fit">
                Examination Pattern
              </span>
              <p className="text-xs font-medium text-[#475569] tabular-nums">
                Section A: {sectionMarks.A} {sectionMarks.A === 1 ? 'Mark' : 'Marks'} | Section B:{' '}
                {sectionMarks.B} Marks | Section C: {sectionMarks.C} Marks
              </p>
            </div>
          </div>

          {/* Subject Compact Verification Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <div className="glass-subsurface rounded-2xl px-3.5 py-2.5">
              <p className="text-[11px] font-medium text-[#64748B]">Total Questions</p>
              <p className="font-mono-num text-lg font-bold text-[#172554] mt-0.5">
                {selectedSubjectVerificationStats.total}
              </p>
            </div>
            <div className="glass-subsurface rounded-2xl px-3.5 py-2.5">
              <p className="text-[11px] font-medium text-emerald-700">Aligned</p>
              <p className="font-mono-num text-lg font-bold text-emerald-800 mt-0.5">
                {selectedSubjectVerificationStats.aligned}
              </p>
            </div>
            <div className="glass-subsurface rounded-2xl px-3.5 py-2.5">
              <p className="text-[11px] font-medium text-amber-800">Review Recommended</p>
              <p className="font-mono-num text-lg font-bold text-amber-900 mt-0.5">
                {selectedSubjectVerificationStats.reviewRecommended}
              </p>
            </div>
            <div className="glass-subsurface rounded-2xl px-3.5 py-2.5">
              <p className="text-[11px] font-medium text-indigo-700">Retained by Faculty</p>
              <p className="font-mono-num text-lg font-bold text-indigo-800 mt-0.5">
                {selectedSubjectVerificationStats.retainedByFaculty}
              </p>
            </div>
            <div className="glass-subsurface rounded-2xl px-3.5 py-2.5">
              <p className="text-[11px] font-medium text-rose-700">Mismatch Detected</p>
              <p className="font-mono-num text-lg font-bold text-rose-800 mt-0.5">
                {selectedSubjectVerificationStats.mismatchDetected}
              </p>
            </div>
          </div>
        </section>

        {/* Three Prominent Section Cards: Section A, Section B, Section C */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {sections.map((sec) => {
            const marks = sectionMarks[sec];
            const count = sectionCounts[sec];
            const accent = SECTION_CARD_ACCENTS[sec];

            return (
              <article
                key={sec}
                className={`glass-panel rounded-3xl p-6 bg-gradient-to-b ${accent.gradientSurface} flex flex-col justify-between gap-6`}
              >
                <div className="space-y-5">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className={`font-display text-lg font-bold ${accent.titleColor}`}>
                      Section {sec}
                    </h3>
                    <span
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap ${accent.pillBg}`}
                    >
                      {marks} {marks === 1 ? 'Mark' : 'Marks'} / Question
                    </span>
                  </div>

                  <div>
                    <p className="font-mono-num text-4xl font-bold text-[#172554] leading-none">
                      {count}
                    </p>
                    <p className="text-xs font-medium text-[#64748B] mt-2">
                      {count === 0 ? 'No questions added yet.' : 'Questions in bank'}
                    </p>
                  </div>
                </div>

                <div className="space-y-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => openSectionView(sec)}
                    className="glass-btn w-full rounded-2xl py-2.5 px-4 text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <BookOpen className="w-4 h-4 text-[#3975E8]" />
                    <span>View Questions</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => openAddQuestionForSection(sec, 'overview')}
                    className="glass-btn-primary w-full rounded-2xl py-2.5 px-4 text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Add Questions</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => openExcelImportForSection(sec)}
                    title={getSectionWorksheetConfig(selectedSubject, sec).actionLabel}
                    className="glass-btn w-full rounded-2xl py-2.5 px-4 text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer border-emerald-200/80 hover:border-emerald-300 text-[#172554]"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                    <span>
                      Import via Excel ·{' '}
                      {getSectionWorksheetConfig(selectedSubject, sec).shortLabel}
                    </span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    );
  }

  // ============================================================================
  // SCREEN 1: FACULTY QUESTION BANK – COMPLETE SUBJECT LIST
  // ============================================================================
  return (
    <div className="space-y-4 pb-6">
      {toastMessage && (
        <div className="rounded-2xl bg-emerald-50/90 border border-emerald-200 px-4 py-3 flex items-center justify-between gap-3 text-xs text-emerald-800 shadow-sm">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="font-medium">{toastMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            aria-label="Dismiss notification"
            className="p-1 rounded-lg hover:bg-emerald-100/80 text-emerald-700 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Compact Verification Summary Bar (strictly real counts — zero mock records) */}
      <section className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="glass-panel rounded-2xl px-4 py-3.5 flex items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold text-[#64748B]">Total Questions</p>
            <p className="font-mono-num text-2xl font-bold text-[#172554] mt-0.5">
              {overallVerificationStats.total}
            </p>
          </div>
          <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
            <Layers className="w-4 h-4" />
          </div>
        </div>

        <div className="glass-panel rounded-2xl px-4 py-3.5 flex items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold text-emerald-700">Aligned</p>
            <p className="font-mono-num text-2xl font-bold text-emerald-800 mt-0.5">
              {overallVerificationStats.aligned}
            </p>
          </div>
          <div className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-200/80 text-emerald-600 flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-4 h-4" />
          </div>
        </div>

        <div className="glass-panel rounded-2xl px-4 py-3.5 flex items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold text-amber-800">Review Recommended</p>
            <p className="font-mono-num text-2xl font-bold text-amber-900 mt-0.5">
              {overallVerificationStats.reviewRecommended}
            </p>
          </div>
          <div className="w-9 h-9 rounded-xl bg-amber-50 border border-amber-200/80 text-amber-600 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-4 h-4" />
          </div>
        </div>

        <div className="glass-panel rounded-2xl px-4 py-3.5 flex items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold text-indigo-700">Retained by Faculty</p>
            <p className="font-mono-num text-2xl font-bold text-indigo-800 mt-0.5">
              {overallVerificationStats.retainedByFaculty}
            </p>
          </div>
          <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-200/80 text-indigo-600 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4 h-4" />
          </div>
        </div>

        <div className="glass-panel rounded-2xl px-4 py-3.5 flex items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold text-rose-700">Mismatch Detected</p>
            <p className="font-mono-num text-2xl font-bold text-rose-800 mt-0.5">
              {overallVerificationStats.mismatchDetected}
            </p>
          </div>
          <div className="w-9 h-9 rounded-xl bg-rose-50 border border-rose-200/80 text-rose-600 flex items-center justify-center shrink-0">
            <AlertCircle className="w-4 h-4" />
          </div>
        </div>
      </section>

      {/* Academic Filters & Search Panel */}
      <section className="glass-panel rounded-3xl p-5 space-y-3.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <select
            value={programmeFilter}
            onChange={(e) => setProgrammeFilter(e.target.value)}
            aria-label="Filter by Programme"
            className="glass-input rounded-xl px-3 py-2 text-xs font-medium"
          >
            <option value="ALL">Programme (All)</option>
            {programmes.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <select
            value={regulationFilter}
            onChange={(e) => setRegulationFilter(e.target.value)}
            aria-label="Filter by Regulation"
            className="glass-input rounded-xl px-3 py-2 text-xs font-medium"
          >
            <option value="ALL">Regulation (All)</option>
            {regulations.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>

          <select
            value={academicYearFilter}
            onChange={(e) => setAcademicYearFilter(e.target.value)}
            aria-label="Filter by Academic Year"
            className="glass-input rounded-xl px-3 py-2 text-xs font-medium"
          >
            <option value="ALL">Academic Year (All)</option>
            {academicYears.map((ay) => (
              <option key={ay} value={ay}>
                {ay}
              </option>
            ))}
          </select>

          <select
            value={yearFilter}
            onChange={(e) => setYearFilter(e.target.value)}
            aria-label="Filter by Year"
            className="glass-input rounded-xl px-3 py-2 text-xs font-medium"
          >
            <option value="ALL">Year (All)</option>
            {years.map((y) => (
              <option key={y} value={String(y)}>
                Year {toRomanNumeral(y)}
              </option>
            ))}
          </select>

          <select
            value={semesterFilter}
            onChange={(e) => setSemesterFilter(e.target.value)}
            aria-label="Filter by Semester"
            className="glass-input rounded-xl px-3 py-2 text-xs font-medium"
          >
            <option value="ALL">Semester (All)</option>
            {semesters.map((sem) => (
              <option key={sem} value={String(sem)}>
                Semester {toRomanNumeral(sem)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="relative flex-1 max-w-md">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={subjectSearch}
              onChange={(e) => setSubjectSearch(e.target.value)}
              placeholder="Search by subject code or name..."
              className="glass-input w-full rounded-xl pl-9 pr-3 py-2 text-xs"
            />
          </div>

          <div className="flex items-center gap-3 text-xs text-[#64748B]">
            <span className="tabular-nums font-medium">
              {filteredSubjects.length} Theory subject{filteredSubjects.length === 1 ? '' : 's'}
            </span>
            {hasActiveSubjectFilters && (
              <button
                type="button"
                onClick={resetSubjectFilters}
                className="font-semibold text-[#3975E8] hover:underline cursor-pointer"
              >
                Reset filters
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Complete Published Theory Subject Table */}
      <section className="glass-panel rounded-3xl overflow-hidden">
        {filteredSubjects.length === 0 ? (
          <div className="py-14 px-6 text-center space-y-2.5">
            <p className="text-sm font-semibold text-[#172554]">
              No subjects match the current filters.
            </p>
            <p className="text-xs text-[#64748B]">
              Adjust or reset the academic filters above to inspect all published Theory subjects.
            </p>
            {hasActiveSubjectFilters && (
              <button
                type="button"
                onClick={resetSubjectFilters}
                className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold text-[#3975E8] mt-1 cursor-pointer"
              >
                Reset Filters
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b hairline-divider bg-white/45 text-[11px] font-bold text-[#475569]">
                  <th className="py-3.5 pl-5 pr-3 whitespace-nowrap">Subject Code</th>
                  <th className="py-3.5 px-3 min-w-[240px]">Subject Name</th>
                  <th className="py-3.5 px-3 whitespace-nowrap text-center">Year</th>
                  <th className="py-3.5 px-3 whitespace-nowrap text-center">Semester</th>
                  <th className="py-3.5 px-3 whitespace-nowrap text-center">Credits</th>
                  <th className="py-3.5 px-2.5 whitespace-nowrap text-center">Section A</th>
                  <th className="py-3.5 px-2.5 whitespace-nowrap text-center">Section B</th>
                  <th className="py-3.5 px-2.5 whitespace-nowrap text-center">Section C</th>
                  <th className="py-3.5 px-3 whitespace-nowrap text-center">Status</th>
                  <th className="py-3.5 pl-3 pr-5 whitespace-nowrap text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172554]/[0.06]">
                {filteredSubjects.map(({ subject, availability, sectionCounts }) => {
                  const isPreviouslySelected = selectedSubjectId === subject.id;
                  return (
                    <tr
                      key={subject.id}
                      onClick={() => openSubjectOverview(subject.id)}
                      className={`transition-colors cursor-pointer ${
                        isPreviouslySelected
                          ? 'bg-[#3975E8]/[0.05] hover:bg-[#3975E8]/[0.09]'
                          : 'hover:bg-white/65'
                      }`}
                    >
                      <td className="py-3.5 pl-5 pr-3 align-middle whitespace-nowrap">
                        <span className="font-mono-num text-xs font-bold text-[#172554]">
                          {subject.code}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 align-middle">
                        <p className="text-sm font-semibold text-[#172554] leading-snug">
                          {subject.name}
                        </p>
                        <p className="text-[11px] text-[#64748B] mt-0.5">
                          {[subject.programme, subject.regulation, subject.academicYear]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </td>
                      <td className="py-3.5 px-3 align-middle text-center whitespace-nowrap text-xs font-semibold text-[#172554]">
                        {toRomanNumeral(subject.year)}
                      </td>
                      <td className="py-3.5 px-3 align-middle text-center whitespace-nowrap text-xs font-semibold text-[#172554]">
                        {toRomanNumeral(subject.semester)}
                      </td>
                      <td className="py-3.5 px-3 align-middle text-center whitespace-nowrap font-mono-num text-xs font-semibold text-[#172554]">
                        {subject.credits}
                      </td>
                      <td className="py-3.5 px-2.5 align-middle text-center whitespace-nowrap">
                        <span className="inline-flex rounded-full bg-[#E9F2FF] border border-[#BFDBFE]/80 px-2.5 py-0.5 font-mono-num text-[11px] font-bold text-[#2563EB]">
                          A: {sectionCounts.A}
                        </span>
                      </td>
                      <td className="py-3.5 px-2.5 align-middle text-center whitespace-nowrap">
                        <span className="inline-flex rounded-full bg-[#EFEBFF] border border-[#DDD6FE]/80 px-2.5 py-0.5 font-mono-num text-[11px] font-bold text-[#5B46E8]">
                          B: {sectionCounts.B}
                        </span>
                      </td>
                      <td className="py-3.5 px-2.5 align-middle text-center whitespace-nowrap">
                        <span className="inline-flex rounded-full bg-[#FFF0E6] border border-[#FED7AA]/80 px-2.5 py-0.5 font-mono-num text-[11px] font-bold text-[#C2410C]">
                          C: {sectionCounts.C}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 align-middle text-center whitespace-nowrap">
                        {renderAvailabilityBadge(availability.status)}
                      </td>
                      <td className="py-3.5 pl-3 pr-5 align-middle text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openSubjectOverview(subject.id);
                          }}
                          className="glass-btn rounded-xl px-3.5 py-1.5 text-xs font-semibold text-[#172554] hover:text-[#3975E8] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <span>Open</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
