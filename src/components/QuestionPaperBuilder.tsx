import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Calendar,
  Clock,
  ChevronDown,
  ChevronRight,
  FileText,
  Layers,
  LayoutList,
  Lock,
  PenLine,
  Plus,
  Edit3,
  RefreshCw,
  Trash2,
  ArrowLeft,
  Save,
  Send,
  BarChart3,
  Target,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  ArrowUpDown,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  canSwapSlots,
  computeAcademicBlueprint,
  createEmptyDraftPaper,
  createEmptyMcqOptions,
  deriveQuestionFormat,
  getApplicableSessionalsForProgramme,
  getBlueprint,
  getEffectiveQuestionFormat,
  getSectionDescriptor,
  getSessionalLabel,
  isMcqMarks,
  isQuestionCompatibleWithSlot,
  toRomanNumeral,
  unitLabel,
  validateQuestionPaper,
} from '../rules/pci2026';
import {
  buildInProgressVerification,
  buildVerificationCurriculumRef,
  buildVerificationJobId,
  computePaperQualityReview,
  computeVerificationInputHash,
  createRetainedVerificationRecord,
  fetchPaperQualitySynthesis,
  reconcileVerificationRecord,
  verifyQuestionAlignment,
} from '../services/alignmentService';
import {
  hasActivePublishedAllocationForSubject,
  resolveFacultyAllocatedSubjects,
} from '../services/allocationLogic';
import { examRepository, generateId } from '../services/db';
import { generateInstitutionalPaperPdf } from '../services/pdfGenerator';
import {
  buildDraftDocId,
  buildExamContextId,
  type DraftConflictPayload,
  type DraftSyncOutcome,
} from '../services/syncEngine';
import {
  resolveAcademicYearOptions,
  resolveCurrentAcademicYear,
} from '../services/academicYearRegistry';
import type {
  AcademicYearRecord,
  AuthUser,
  DraftPaper,
  ExamSection,
  InstitutionalSettings,
  PaperSubpartContent,
  QuestionRecord,
  SessionalType,
  Subject,
  SubjectAllocation,
  SubmittedPaper,
  SyncState,
  UnitNumber,
} from '../types/exam';
import { FormattedQuestionContent } from '../utils/richText';
import { AlignmentDetailsDrawer } from './AlignmentDetailsDrawer';
import { AlignmentStatusBadge } from './AlignmentStatusBadge';
import { DraftConflictModal } from './DraftConflictModal';
import {
  InlineSlotQuestionEditor,
  type InlineSlotQuestionPayload,
} from './InlineSlotQuestionEditor';
import { InstitutionalPaperPreview } from './InstitutionalPaperPreview';
import { PaperBlueprintTab } from './PaperBlueprintTab';
import { PaperQualityReviewCard } from './PaperQualityReviewCard';
import { QuestionBankSelectorDrawer } from './QuestionBankSelectorDrawer';
import { SaveSyncStatusPill } from './SaveSyncStatusPill';
import { McqOptionsDisplay } from './McqOptionsEditor';

interface QuestionPaperBuilderProps {
  user: AuthUser;
  settings: InstitutionalSettings;
  academicYears?: AcademicYearRecord[];
  subjects: Subject[];
  allocations: SubjectAllocation[];
  questions: QuestionRecord[];
  drafts: DraftPaper[];
  submissions: SubmittedPaper[];
  selectedSubjectId: string;
  selectedSessional: SessionalType;
  onSelectSubjectId: (id: string) => void;
  onSelectSessional: (sessional: SessionalType) => void;
  onSaveDraftWithSync: (
    draft: DraftPaper,
    localBaseRevision: number,
    options?: { forceOverwrite?: boolean }
  ) => Promise<DraftSyncOutcome>;
  onSaveQuestion: (q: QuestionRecord) => Promise<void>;
  onSubmitPaper: (
    submission: SubmittedPaper,
    activeDraft: DraftPaper,
    usedQuestionIds: string[]
  ) => Promise<void>;
  onGoToSubmissions: () => void;
  onBackToSubjects?: () => void;
}

type BuilderTab = 'builder' | 'blueprint' | 'preview';

interface ActiveSlotRef {
  slotId: string;
  subpartIndex: number;
}

const SECTION_HEADER_STYLES: Record<
  ExamSection,
  { bg: string; badge: string; badgeDone: string }
> = {
  A: {
    bg: 'from-[#E4F0FF]/90 via-[#ECF4FF]/85 to-[#E8F1FF]/85 border-[#3975E8]/15',
    badge: 'bg-white/90 text-[#3975E8] border-[#3975E8]/20',
    badgeDone: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  B: {
    bg: 'from-[#EEEAFF]/90 via-[#F2EEFF]/85 to-[#EEEBFF]/85 border-[#7657E8]/15',
    badge: 'bg-white/90 text-[#6045D6] border-[#7657E8]/20',
    badgeDone: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  C: {
    bg: 'from-[#FFEFE4]/90 via-[#FFF4EC]/85 to-[#FFEFE5]/85 border-[#C25E28]/15',
    badge: 'bg-white/90 text-[#C25E28] border-[#C25E28]/20',
    badgeDone: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
};

export const QuestionPaperBuilder: React.FC<QuestionPaperBuilderProps> = ({
  user,
  settings,
  academicYears = [],
  subjects,
  allocations,
  questions,
  drafts,
  submissions,
  selectedSubjectId,
  selectedSessional,
  onSelectSubjectId,
  onSelectSessional,
  onSaveDraftWithSync,
  onSaveQuestion,
  onSubmitPaper,
  onGoToSubmissions,
  onBackToSubjects,
}) => {
  // Strictly enforce Admin-published faculty subject allocations (no fallback to unallocated subjects)
  const facultyAccess = useMemo(
    () => resolveFacultyAllocatedSubjects(user, subjects, allocations),
    [user, subjects, allocations]
  );

  const facultyApprovedAllocations = facultyAccess.activeAllocations;
  const publishedTheory = facultyAccess.allocatedSubjects;

  const activeSubject = useMemo(
    () =>
      publishedTheory.find((s) => s.id === selectedSubjectId) ?? publishedTheory[0] ?? null,
    [publishedTheory, selectedSubjectId]
  );

  // Derive default batch from Admin allocation or active academic year
  const defaultBatchForSubject = useMemo(() => {
    if (!activeSubject) return 'Regular';
    const alloc = facultyApprovedAllocations.find((a) => a.subjectId === activeSubject.id);
    if (alloc?.batch) return alloc.batch;
    return (
      activeSubject.academicYear ||
      resolveCurrentAcademicYear(academicYears, settings.defaultAcademicYear) ||
      'Regular'
    );
  }, [activeSubject, facultyApprovedAllocations, academicYears, settings.defaultAcademicYear]);

  const builderAcademicYearOptions = useMemo(
    () =>
      resolveAcademicYearOptions({
        registry: academicYears,
        extraValues: [
          settings.defaultAcademicYear,
          activeSubject?.academicYear,
          ...facultyApprovedAllocations.map((a) => a.academicYear),
          ...drafts.map((d) => d.academicYear),
        ],
        includeInactive: false,
        preserveValue: activeSubject?.academicYear || settings.defaultAcademicYear,
        fallbackDefault: settings.defaultAcademicYear,
      }),
    [academicYears, settings.defaultAcademicYear, activeSubject, facultyApprovedAllocations, drafts]
  );

  const [selectedBatch, setSelectedBatch] = useState<string>(defaultBatchForSubject);

  useEffect(() => {
    setSelectedBatch(defaultBatchForSubject);
  }, [defaultBatchForSubject]);

  const [activeTab, setActiveTab] = useState<BuilderTab>('builder');
  const [openSections, setOpenSections] = useState<Record<ExamSection, boolean>>({
    A: true,
    B: false,
    C: false,
  });

  const [activatedSlotKey, setActivatedSlotKey] = useState<string>('Q1:0');
  const [inlineEditorSlot, setInlineEditorSlot] = useState<ActiveSlotRef | null>(null);
  const [bankDrawerSlot, setBankDrawerSlot] = useState<ActiveSlotRef | null>(null);
  const [alignmentDrawerSlot, setAlignmentDrawerSlot] = useState<ActiveSlotRef | null>(null);

  const [toast, setToast] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const [submitModalOpen, setSubmitModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Autosave, Offline & Conflict Protection State
  const [syncState, setSyncState] = useState<SyncState>('saved');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [activeConflict, setActiveConflict] = useState<DraftConflictPayload | null>(null);
  const [resolvingConflict, setResolvingConflict] = useState(false);

  // AI Verification State
  const [verifyingSlots, setVerifyingSlots] = useState<Record<string, boolean>>({});
  const [verifyingPaper, setVerifyingPaper] = useState(false);
  const [paperSynthesisNote, setPaperSynthesisNote] = useState<string | undefined>(undefined);

  const previewRef = useRef<HTMLDivElement | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const baseRevisionRef = useRef<number>(1);
  const latestDraftRef = useRef<DraftPaper | null>(null);

  const showToast = (message: string, kind: 'success' | 'error' = 'success') => {
    setToast({ kind, message });
    window.setTimeout(() => {
      setToast((cur) => (cur?.message === message ? null : cur));
    }, 4000);
  };

  // Deterministic Examination Context ID & Draft ID
  const examContextId = useMemo(
    () =>
      activeSubject
        ? buildExamContextId(activeSubject.id, selectedBatch, selectedSessional, user.id)
        : '',
    [activeSubject, selectedBatch, selectedSessional, user.id]
  );

  const deterministicDraftId = useMemo(
    () =>
      activeSubject
        ? buildDraftDocId(activeSubject.id, selectedBatch, selectedSessional, user.id)
        : '',
    [activeSubject, selectedBatch, selectedSessional, user.id]
  );

  const legacyDraftId = useMemo(
    () =>
      activeSubject
        ? `draft_${activeSubject.id}_${selectedSessional}_${user.username}`
        : '',
    [activeSubject, selectedSessional, user.username]
  );

  const findExistingDraft = useCallback((): DraftPaper | null => {
    if (!activeSubject) return null;
    return (
      drafts.find(
        (d) =>
          d.id === deterministicDraftId ||
          (d.examContextId && d.examContextId === examContextId) ||
          d.id === legacyDraftId
      ) ?? null
    );
  }, [activeSubject, drafts, deterministicDraftId, examContextId, legacyDraftId]);

  const buildFreshDraft = useCallback(
    (subject: Subject): DraftPaper => {
      const base = createEmptyDraftPaper(subject, selectedSessional, user.username, settings);
      return {
        ...base,
        id: deterministicDraftId || base.id,
        examContextId,
        batch: selectedBatch,
        ownerUid: user.id,
        revision: 1,
        status: 'draft',
        activeSubmissionId: null,
        reopenedBy: null,
        reopenedAt: null,
        reopenNote: null,
        instructionsNote: '',
      };
    },
    [selectedSessional, user.username, user.id, settings, deterministicDraftId, examContextId, selectedBatch]
  );

  const [draft, setDraft] = useState<DraftPaper | null>(() => {
    if (!activeSubject) return null;
    const existing = findExistingDraft();
    if (existing) {
      baseRevisionRef.current = existing.revision ?? 1;
      return { ...existing, instructionsNote: '', batch: existing.batch || selectedBatch };
    }
    baseRevisionRef.current = 1;
    return buildFreshDraft(activeSubject);
  });

  useEffect(() => {
    latestDraftRef.current = draft;
  }, [draft]);

  // Reload draft when subject, sessional, batch, or remote Admin reopen status changes
  const existingDraftForContext = useMemo(() => findExistingDraft(), [findExistingDraft]);

  useEffect(() => {
    if (!activeSubject) {
      setDraft(null);
      return;
    }
    const existing = existingDraftForContext;
    const nextDraft = existing
      ? {
          ...existing,
          id: existing.id,
          examContextId: existing.examContextId || examContextId,
          batch: existing.batch || selectedBatch,
          ownerUid: existing.ownerUid || user.id,
          revision: existing.revision ?? 1,
          status: existing.status ?? 'draft',
          instructionsNote: '',
        }
      : buildFreshDraft(activeSubject);

    baseRevisionRef.current = nextDraft.revision ?? 1;
    setDraft(nextDraft);
    setLastSavedAt(existing?.updatedAt ?? null);
    setSyncState(typeof navigator !== 'undefined' && !navigator.onLine ? 'offline_saved' : 'saved');
    setInlineEditorSlot(null);
    setBankDrawerSlot(null);
    setAlignmentDrawerSlot(null);
    setPaperSynthesisNote(undefined);
    setOpenSections({ A: true, B: false, C: false });
    setActivatedSlotKey(`${nextDraft.slots[0]?.slotId ?? 'Q1'}:0`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeSubject?.id,
    selectedSessional,
    selectedBatch,
    user.id,
    existingDraftForContext?.status,
    existingDraftForContext?.reopenedAt,
  ]);

  // Monitor browser online/offline transitions
  useEffect(() => {
    const handleOffline = () => setSyncState('offline_saved');
    const handleOnline = () => {
      if (latestDraftRef.current) {
        setSyncState('sync_pending');
        void executeCloudSync(latestDraftRef.current, false);
      }
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  // Submissions linked to this exact examination context (v1, v2, ...)
  const contextSubmissions = useMemo(() => {
    if (!activeSubject) return [];
    return submissions
      .filter(
        (s) =>
          (s.examContextId && s.examContextId === examContextId) ||
          (s.subjectId === activeSubject.id &&
            s.sessional === selectedSessional &&
            (s.ownerUid === user.id || s.facultyUsername === user.username) &&
            (!s.batch || s.batch === selectedBatch))
      )
      .sort((a, b) => b.version - a.version);
  }, [submissions, activeSubject, examContextId, selectedSessional, user.id, user.username, selectedBatch]);

  const latestSubmission = contextSubmissions[0] ?? null;

  // Single-paper lock: locked whenever active draft is submitted (or latest submission is submitted & not reopened)
  const isLockedSubmitted = useMemo(() => {
    if (!draft) return false;
    if (draft.status === 'reopened') return false;
    if (draft.status === 'submitted') return true;
    if (latestSubmission && latestSubmission.status !== 'reopened') return true;
    return false;
  }, [draft, latestSubmission]);

  const isReopenedForCorrection = draft?.status === 'reopened';

  const blueprint = useMemo(
    () => (activeSubject ? getBlueprint(activeSubject.credits, selectedSessional) : null),
    [activeSubject, selectedSessional]
  );

  const validation = useMemo(() => {
    if (!draft || !activeSubject) return null;
    return validateQuestionPaper(draft, activeSubject, settings.levelDeviationTolerancePercent);
  }, [draft, activeSubject, settings.levelDeviationTolerancePercent]);

  const academicSummary = useMemo(() => {
    if (!draft || !activeSubject || !validation) return null;
    return computeAcademicBlueprint(draft, activeSubject, validation);
  }, [draft, activeSubject, validation]);

  const paperQualityReview = useMemo(() => {
    if (!draft || !activeSubject || !validation) return null;
    return computePaperQualityReview(draft, activeSubject, validation, paperSynthesisNote);
  }, [draft, activeSubject, validation, paperSynthesisNote]);

  const activeSubjectQuestions = useMemo(
    () =>
      activeSubject
        ? questions.filter((q) => q.subjectId === activeSubject.id && !q.archived)
        : [],
    [questions, activeSubject]
  );

  // Execute Firestore + IndexedDB sync with optimistic concurrency protection
  const executeCloudSync = useCallback(
    async (
      targetDraft: DraftPaper,
      showConfirmToast: boolean,
      options?: { forceOverwrite?: boolean }
    ) => {
      setSyncState(typeof navigator !== 'undefined' && !navigator.onLine ? 'offline_saved' : 'saving');
      const outcome = await onSaveDraftWithSync(targetDraft, baseRevisionRef.current, options);

      if (outcome.state === 'conflict' && outcome.conflict) {
        setSyncState('conflict');
        setActiveConflict(outcome.conflict);
        return;
      }

      if (outcome.state === 'saved') {
        baseRevisionRef.current = outcome.draft.revision ?? baseRevisionRef.current;
        setDraft((cur) =>
          cur && cur.id === outcome.draft.id
            ? { ...cur, revision: outcome.draft.revision, updatedAt: outcome.draft.updatedAt }
            : cur
        );
        setLastSavedAt(outcome.draft.updatedAt);
        setSyncState('saved');
        if (showConfirmToast) showToast('Draft question paper saved.');
        return;
      }

      setLastSavedAt(outcome.draft.updatedAt);
      setSyncState(outcome.state);
      if (showConfirmToast) {
        if (outcome.state === 'offline_saved') {
          showToast('Offline – changes saved safely on this device.');
        } else if (outcome.state === 'sync_failed') {
          showToast('Saved locally on this device; cloud sync will retry automatically.', 'error');
        }
      }
    },
    [onSaveDraftWithSync]
  );

  // Local immediate persistence + debounced (1200ms) cloud autosave
  const commitDraft = useCallback(
    (
      updater: (prev: DraftPaper) => DraftPaper,
      options?: { immediate?: boolean; showToast?: boolean }
    ) => {
      if (!latestDraftRef.current) return;
      const next: DraftPaper = {
        ...updater(latestDraftRef.current),
        instructionsNote: '',
        examContextId,
        batch: selectedBatch,
        ownerUid: user.id,
        updatedAt: new Date().toISOString(),
      };
      latestDraftRef.current = next;
      setDraft(next);

      // Immediate local durability in IndexedDB
      void examRepository.saveDraft(next);
      setLastSavedAt(next.updatedAt);

      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setSyncState('offline_saved');
        void onSaveDraftWithSync(next, baseRevisionRef.current);
        if (options?.showToast) showToast('Offline – changes saved safely on this device.');
        return;
      }

      if (options?.immediate) {
        void executeCloudSync(next, Boolean(options.showToast));
      } else {
        setSyncState('saving');
        saveTimerRef.current = window.setTimeout(() => {
          if (latestDraftRef.current) {
            void executeCloudSync(latestDraftRef.current, Boolean(options?.showToast));
          }
        }, 1200);
      }
    },
    [examContextId, selectedBatch, user.id, onSaveDraftWithSync, executeCloudSync]
  );

  // Verify a single slot subpart against official LOCF curriculum (reuses hash cache!)
  const verifySubpartInBuilder = useCallback(
    async (
      slotId: string,
      subpartIndex: number,
      sp: PaperSubpartContent,
      forceRefresh = false
    ) => {
      if (!activeSubject || !sp.text.trim()) return;
      const key = `${slotId}:${subpartIndex}`;
      setVerifyingSlots((prev) => ({ ...prev, [key]: true }));
      try {
        const verification = await verifyQuestionAlignment(
          {
            id: sp.sourceQuestionId ?? undefined,
            text: sp.text,
            formattedHtml: sp.formattedHtml,
            marks: sp.marks,
            questionFormat: getEffectiveQuestionFormat(sp),
            mcqOptions: sp.mcqOptions,
            correctOption: sp.correctOption,
            unitNumber: sp.unitNumber,
            topicId: sp.topicId,
            topicTitle: sp.topicTitle,
            slo: sp.slo,
            cloId: sp.cloId,
            cloCode: sp.cloCode,
            assessmentLevel: sp.assessmentLevel,
            existingVerification: sp.verification,
          },
          activeSubject,
          activeSubjectQuestions,
          { forceRefresh }
        );

        commitDraft((prev) => ({
          ...prev,
          slots: prev.slots.map((slot) => {
            if (slot.slotId !== slotId) return slot;
            return {
              ...slot,
              subparts: slot.subparts.map((item, idx) =>
                idx === subpartIndex ? { ...item, verification } : item
              ),
            };
          }),
        }));

        // Keep linked Question Bank record synchronized so Faculty & Admin portals show identical status
        if (sp.sourceQuestionId) {
          const bankQ = questions.find((q) => q.id === sp.sourceQuestionId);
          const canUpdateBankQ =
            bankQ &&
            (user.role === 'admin' ||
              bankQ.createdBy === user.username ||
              bankQ.createdByUid === user.id);
          const contentMatches =
            bankQ &&
            bankQ.text.trim() === sp.text.trim() &&
            bankQ.unitNumber === sp.unitNumber &&
            bankQ.cloCode === sp.cloCode &&
            bankQ.assessmentLevel === sp.assessmentLevel;
          if (
            bankQ &&
            canUpdateBankQ &&
            contentMatches &&
            JSON.stringify(bankQ.verification ?? null) !== JSON.stringify(verification)
          ) {
            void onSaveQuestion({
              ...bankQ,
              verification,
              updatedAt: new Date().toISOString(),
            });
          }
        }
      } finally {
        setVerifyingSlots((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [activeSubject, activeSubjectQuestions, commitDraft, questions, user.id, user.role, user.username, onSaveQuestion]
  );

  // Verify all filled slots in the paper + fetch concise paper synthesis note
  const handleVerifyFullPaper = async () => {
    if (!draft || !activeSubject || !validation || verifyingPaper) return;
    setVerifyingPaper(true);
    try {
      for (const slot of draft.slots) {
        for (let idx = 0; idx < slot.subparts.length; idx++) {
          const sp = slot.subparts[idx];
          if (!sp.text.trim()) continue;
          await verifySubpartInBuilder(slot.slotId, idx, sp, false);
        }
      }
      if (latestDraftRef.current) {
        const note = await fetchPaperQualitySynthesis(
          latestDraftRef.current,
          activeSubject,
          validation
        );
        if (note) setPaperSynthesisNote(note);
      }
    } finally {
      setVerifyingPaper(false);
    }
  };

  // Compute completed answerable marks per section
  const sectionProgress = useMemo(() => {
    const result: Record<
      ExamSection,
      {
        filledSlots: number;
        totalSlots: number;
        filledSubparts: number;
        totalSubparts: number;
        completedMarks: number;
        targetMarks: number;
      }
    > = {
      A: { filledSlots: 0, totalSlots: 0, filledSubparts: 0, totalSubparts: 0, completedMarks: 0, targetMarks: 0 },
      B: { filledSlots: 0, totalSlots: 0, filledSubparts: 0, totalSubparts: 0, completedMarks: 0, targetMarks: 0 },
      C: { filledSlots: 0, totalSlots: 0, filledSubparts: 0, totalSubparts: 0, completedMarks: 0, targetMarks: 0 },
    };
    if (!draft || !blueprint) return result;

    for (const sec of ['A', 'B', 'C'] as ExamSection[]) {
      const desc = getSectionDescriptor(blueprint, sec);
      const secSlots = draft.slots.filter((s) => s.section === sec);
      let filledSlots = 0;
      let filledSubparts = 0;
      let totalSubparts = 0;
      const slotMarkList: number[] = [];

      for (const slot of secSlots) {
        let slotFilledMarks = 0;
        let allSubpartsFilled = true;
        for (const sp of slot.subparts) {
          totalSubparts++;
          if (sp.text.trim()) {
            filledSubparts++;
            slotFilledMarks += sp.marks;
          } else {
            allSubpartsFilled = false;
          }
        }
        if (allSubpartsFilled && slot.subparts.length > 0) {
          filledSlots++;
        }
        slotMarkList.push(slotFilledMarks);
      }

      slotMarkList.sort((a, b) => b - a);
      const completedMarks = Math.min(
        desc.totalSectionMarks,
        slotMarkList.slice(0, desc.answerCount).reduce((acc, m) => acc + m, 0)
      );

      result[sec] = {
        filledSlots,
        totalSlots: secSlots.length,
        filledSubparts,
        totalSubparts,
        completedMarks,
        targetMarks: desc.totalSectionMarks,
      };
    }
    return result;
  }, [draft, blueprint]);

  const totalCompletedAnswerableMarks = useMemo(
    () =>
      sectionProgress.A.completedMarks +
      sectionProgress.B.completedMarks +
      sectionProgress.C.completedMarks,
    [sectionProgress]
  );

  // Track used questions across other slots (for duplicate prevention in Bank drawer)
  const { usedQuestionIds, usedNormalizedTexts } = useMemo(() => {
    const idMap = new Map<string, string>();
    const textMap = new Map<string, string>();
    if (!draft) return { usedQuestionIds: idMap, usedNormalizedTexts: textMap };

    for (const slot of draft.slots) {
      slot.subparts.forEach((sp, idx) => {
        if (
          bankDrawerSlot &&
          bankDrawerSlot.slotId === slot.slotId &&
          bankDrawerSlot.subpartIndex === idx
        ) {
          return;
        }
        const label = sp.subpartLabel ? `${slot.slotId}(${sp.subpartLabel})` : slot.slotId;
        if (sp.sourceQuestionId) idMap.set(sp.sourceQuestionId, label);
        const norm = sp.text.trim().toLowerCase().replace(/\s+/g, ' ');
        if (norm.length >= 12) textMap.set(norm, label);
      });
    }
    return { usedQuestionIds: idMap, usedNormalizedTexts: textMap };
  }, [draft, bankDrawerSlot]);

  const handleMetaChange = (field: 'examDate' | 'academicYear' | 'duration', value: string) => {
    if (isLockedSubmitted) return;
    commitDraft((prev) => ({ ...prev, [field]: value }));
  };

  const handleSelectFromBank = async (q: QuestionRecord) => {
    if (!bankDrawerSlot || isLockedSubmitted) return;
    const { slotId, subpartIndex } = bankDrawerSlot;
    const targetSubpart = latestDraftRef.current?.slots
      .find((s) => s.slotId === slotId)
      ?.subparts[subpartIndex];

    if (targetSubpart) {
      const compat = isQuestionCompatibleWithSlot(
        q,
        targetSubpart.requiredUnit,
        targetSubpart.requiredMarks
      );
      if (!compat.compatible) {
        showToast(
          compat.reason ?? 'Selected question format is incompatible with this slot.',
          'error'
        );
        return;
      }
    }

    const effectiveFormat = deriveQuestionFormat(q.marks);
    const updatedSubpart: Partial<PaperSubpartContent> = {
      sourceQuestionId: q.id,
      text: q.text,
      formattedHtml: q.formattedHtml,
      questionFormat: effectiveFormat,
      mcqOptions:
        effectiveFormat === 'mcq' && q.mcqOptions
          ? q.mcqOptions.map((o) => ({ ...o }))
          : undefined,
      correctOption: effectiveFormat === 'mcq' ? q.correctOption ?? null : undefined,
      mcqExplanation: effectiveFormat === 'mcq' ? q.mcqExplanation : undefined,
      questionType: q.questionType,
      unitNumber: q.unitNumber,
      topicId: q.topicId,
      sessionCode: q.sessionCode,
      topicTitle: q.topicTitle,
      slo: q.slo,
      marks: q.marks,
      cloId: q.cloId,
      cloCode: q.cloCode,
      cloLevel: q.cloLevel,
      expectedProficiency: q.expectedProficiency,
      expectedAttainment: q.expectedAttainment,
      assessmentLevel: q.assessmentLevel,
      poMappings: [...q.poMappings],
      psoMappings: [...q.psoMappings],
      depthOfAttainment: q.depthOfAttainment,
      verification: q.verification ? reconcileVerificationRecord(q.verification) : null,
    };

    commitDraft((prev) => ({
      ...prev,
      slots: prev.slots.map((slot) => {
        if (slot.slotId !== slotId) return slot;
        return {
          ...slot,
          subparts: slot.subparts.map((sp, idx) =>
            idx !== subpartIndex ? sp : { ...sp, ...updatedSubpart }
          ),
        };
      }),
    }));

    setBankDrawerSlot(null);
    setInlineEditorSlot(null);
    showToast(`Inserted question into ${slotId}.`);

    // Contextual alignment check on selection (reuses cached hash automatically if already verified)
    const currentSlot = latestDraftRef.current?.slots.find((s) => s.slotId === slotId);
    const sp = currentSlot?.subparts[subpartIndex];
    if (sp) {
      void verifySubpartInBuilder(slotId, subpartIndex, sp, false);
    }
  };

  const handleSaveInlineQuestion = async (
    slotId: string,
    subpartIndex: number,
    section: ExamSection,
    subpart: PaperSubpartContent,
    payload: InlineSlotQuestionPayload
  ) => {
    if (!activeSubject || isLockedSubmitted) return;

    let linkedQuestionId = subpart.sourceQuestionId;
    const matchedTopic = activeSubject.units
      .find((u) => u.unitNumber === payload.unitNumber)
      ?.topics.find((t) => t.id === payload.topicId);

    const nextSubpart: PaperSubpartContent = {
      ...subpart,
      sourceQuestionId: linkedQuestionId,
      text: payload.text,
      formattedHtml: payload.formattedHtml,
      questionFormat: payload.questionFormat,
      mcqOptions: payload.mcqOptions ? payload.mcqOptions.map((o) => ({ ...o })) : undefined,
      correctOption: payload.correctOption,
      mcqExplanation: payload.mcqExplanation,
      unitNumber: payload.unitNumber,
      topicId: payload.topicId,
      sessionCode: payload.sessionCode,
      topicTitle: payload.topicTitle,
      slo: matchedTopic?.slo || subpart.slo,
      marks: subpart.requiredMarks,
      cloId: payload.cloId,
      cloCode: payload.cloCode,
      cloLevel: payload.cloLevel,
      expectedProficiency: payload.expectedProficiency,
      expectedAttainment: payload.expectedAttainment,
      assessmentLevel: payload.assessmentLevel,
      poMappings: [...payload.poMappings],
      psoMappings: [...payload.psoMappings],
      depthOfAttainment: payload.depthOfAttainment,
    };

    // Determine if content or mappings changed vs existing verification
    const nextHash = computeVerificationInputHash(
      {
        text: nextSubpart.text,
        formattedHtml: nextSubpart.formattedHtml,
        questionFormat: nextSubpart.questionFormat,
        mcqOptions: nextSubpart.mcqOptions,
        correctOption: nextSubpart.correctOption,
        unitNumber: nextSubpart.unitNumber,
        topicId: nextSubpart.topicId,
        topicTitle: nextSubpart.topicTitle,
        slo: nextSubpart.slo,
        cloId: nextSubpart.cloId,
        cloCode: nextSubpart.cloCode,
        assessmentLevel: nextSubpart.assessmentLevel,
        marks: nextSubpart.marks,
      },
      activeSubject
    );

    const hasValidMatchingVerification =
      subpart.verification &&
      subpart.verification.inputHash === nextHash &&
      subpart.verification.jobStatus !== 'in_progress' &&
      subpart.verification.status !== 'not_yet_verified' &&
      subpart.verification.status !== 'not_fully_verified';

    const resolvedRecordId = payload.saveToCommonBank
      ? linkedQuestionId || generateId('q')
      : linkedQuestionId || `${slotId}_${subpartIndex}`;
    const jobId = buildVerificationJobId(resolvedRecordId, nextHash);
    const curriculumRef = buildVerificationCurriculumRef(
      {
        unitNumber: nextSubpart.unitNumber,
        topicId: nextSubpart.topicId,
        cloId: nextSubpart.cloId,
        cloCode: nextSubpart.cloCode,
        assessmentLevel: nextSubpart.assessmentLevel,
      },
      activeSubject
    );

    const textChanged =
      subpart.text.trim() !== nextSubpart.text.trim() ||
      (subpart.formattedHtml ?? '') !== (nextSubpart.formattedHtml ?? '');
    const supersededByAction = textChanged ? 'question_edited' : 'mapping_corrected';

    const initialVerification = hasValidMatchingVerification
      ? subpart.verification
      : buildInProgressVerification({
          inputHash: nextHash,
          jobId,
          curriculumRef,
          priorVerification: subpart.verification,
          supersededByAction,
        });

    nextSubpart.verification = initialVerification;

    if (payload.saveToCommonBank) {
      const now = new Date().toISOString();
      const newRecord: QuestionRecord = {
        id: resolvedRecordId,
        programme: activeSubject.programme,
        regulation: activeSubject.regulation,
        subjectId: activeSubject.id,
        subjectCode: activeSubject.code,
        section,
        unitNumber: payload.unitNumber,
        topicId: payload.topicId,
        sessionCode: payload.sessionCode,
        topicTitle: payload.topicTitle,
        slo: nextSubpart.slo,
        text: payload.text,
        formattedHtml: payload.formattedHtml,
        questionFormat: payload.questionFormat,
        mcqOptions: payload.mcqOptions ? payload.mcqOptions.map((o) => ({ ...o })) : undefined,
        correctOption: payload.correctOption,
        mcqExplanation: payload.mcqExplanation,
        marks: subpart.requiredMarks,
        cloId: payload.cloId,
        cloCode: payload.cloCode,
        cloLevel: payload.cloLevel,
        expectedProficiency: payload.expectedProficiency,
        expectedAttainment: payload.expectedAttainment,
        assessmentLevel: payload.assessmentLevel,
        poMappings: [...payload.poMappings],
        psoMappings: [...payload.psoMappings],
        depthOfAttainment: payload.depthOfAttainment,
        createdBy: user.username,
        createdByUid: user.id,
        createdByFacultyId: user.facultyCode || (user.role === 'faculty' ? user.username : undefined),
        importSource: 'manual',
        createdAt: now,
        updatedAt: now,
        archived: false,
        usedInSubmissionIds: [],
        verification: initialVerification,
      };
      await onSaveQuestion(newRecord);
      linkedQuestionId = newRecord.id;
      nextSubpart.sourceQuestionId = linkedQuestionId;
    }

    commitDraft((prev) => ({
      ...prev,
      slots: prev.slots.map((slot) => {
        if (slot.slotId !== slotId) return slot;
        return {
          ...slot,
          subparts: slot.subparts.map((sp, idx) => (idx !== subpartIndex ? sp : nextSubpart)),
        };
      }),
    }));

    setInlineEditorSlot(null);
    showToast(
      payload.saveToCommonBank
        ? `Added to ${slotId} and saved to Common Question Bank.`
        : `Saved question to ${slotId}.`
    );

    // Automatically run deduplicated verification in the background if changed
    if (!hasValidMatchingVerification) {
      const slotKey = `${slotId}:${subpartIndex}`;
      setVerifyingSlots((prev) => ({ ...prev, [slotKey]: true }));
      void verifyQuestionAlignment(
        {
          id: resolvedRecordId,
          text: nextSubpart.text,
          formattedHtml: nextSubpart.formattedHtml,
          marks: nextSubpart.marks,
          questionFormat: nextSubpart.questionFormat,
          mcqOptions: nextSubpart.mcqOptions,
          correctOption: nextSubpart.correctOption,
          unitNumber: nextSubpart.unitNumber,
          topicId: nextSubpart.topicId,
          topicTitle: nextSubpart.topicTitle,
          slo: nextSubpart.slo,
          cloId: nextSubpart.cloId,
          cloCode: nextSubpart.cloCode,
          assessmentLevel: nextSubpart.assessmentLevel,
          existingVerification: initialVerification,
        },
        activeSubject,
        activeSubjectQuestions,
        { supersededByAction }
      )
        .then((finalVerification) => {
          commitDraft((prev) => ({
            ...prev,
            slots: prev.slots.map((slot) => {
              if (slot.slotId !== slotId) return slot;
              return {
                ...slot,
                subparts: slot.subparts.map((item, idx) =>
                  idx === subpartIndex && item.verification?.inputHash === nextHash
                    ? { ...item, verification: finalVerification }
                    : item
                ),
              };
            }),
          }));
        })
        .finally(() => {
          setVerifyingSlots((prev) => {
            const copy = { ...prev };
            delete copy[slotKey];
            return copy;
          });
        });
    }
  };

  const handleRetainSlotJustification = async (
    slotId: string,
    subpartIndex: number,
    justification: string
  ) => {
    const slot = draft?.slots.find((s) => s.slotId === slotId);
    const sp = slot?.subparts[subpartIndex];
    if (!sp?.verification) return;

    const updatedVerification = createRetainedVerificationRecord(sp.verification, {
      justification,
      decidedBy: user.username,
      facultyId: user.facultyCode || user.username,
      decidedByUid: user.id,
    });

    commitDraft(
      (prev) => ({
        ...prev,
        slots: prev.slots.map((s) =>
          s.slotId !== slotId
            ? s
            : {
                ...s,
                subparts: s.subparts.map((item, idx) =>
                  idx === subpartIndex ? { ...item, verification: updatedVerification } : item
                ),
              }
        ),
      }),
      { immediate: true }
    );

    // Also persist decision to linked Question Bank item if authored by this faculty or admin
    if (sp.sourceQuestionId) {
      const bankQ = questions.find((q) => q.id === sp.sourceQuestionId);
      if (bankQ) {
        await onSaveQuestion({
          ...bankQ,
          verification: updatedVerification,
          updatedAt: new Date().toISOString(),
        });
      }
    }
    showToast('Academic justification retained for this question.');
  };

  const handleRemoveSubpart = (slotId: string, subpartIndex: number) => {
    if (isLockedSubmitted) return;
    commitDraft((prev) => ({
      ...prev,
      slots: prev.slots.map((slot) => {
        if (slot.slotId !== slotId) return slot;
        return {
          ...slot,
          subparts: slot.subparts.map((sp, idx) =>
            idx !== subpartIndex
              ? sp
              : {
                  ...sp,
                  sourceQuestionId: null,
                  text: '',
                  formattedHtml: undefined,
                  questionFormat: deriveQuestionFormat(sp.requiredMarks),
                  mcqOptions: isMcqMarks(sp.requiredMarks) ? createEmptyMcqOptions() : undefined,
                  correctOption: isMcqMarks(sp.requiredMarks) ? null : undefined,
                  mcqExplanation: undefined,
                  topicId: '',
                  sessionCode: undefined,
                  topicTitle: '',
                  slo: undefined,
                  cloId: '',
                  cloCode: '',
                  cloLevel: undefined,
                  expectedProficiency: null,
                  expectedAttainment: null,
                  poMappings: [],
                  psoMappings: [],
                  depthOfAttainment: '',
                  verification: null,
                }
          ),
        };
      }),
    }));
    setInlineEditorSlot(null);
    setActivatedSlotKey(`${slotId}:${subpartIndex}`);
  };

  const handleSwapSlot = (slotIdA: string, slotIdB: string) => {
    if (!blueprint || !canSwapSlots(blueprint, slotIdA, slotIdB) || isLockedSubmitted) return;
    commitDraft((prev) => {
      const slotA = prev.slots.find((s) => s.slotId === slotIdA);
      const slotB = prev.slots.find((s) => s.slotId === slotIdB);
      if (!slotA || !slotB) return prev;
      return {
        ...prev,
        slots: prev.slots.map((slot) => {
          if (slot.slotId === slotIdA) {
            return { ...slot, subparts: slotB.subparts.map((sp) => ({ ...sp })) };
          }
          if (slot.slotId === slotIdB) {
            return { ...slot, subparts: slotA.subparts.map((sp) => ({ ...sp })) };
          }
          return slot;
        }),
      };
    });
    showToast(`Swapped ${slotIdA} and ${slotIdB}.`);
  };

  const handleClearPaperConfirm = async () => {
    if (!activeSubject || isLockedSubmitted) return;
    const fresh = buildFreshDraft(activeSubject);
    fresh.id = draft?.id || fresh.id;
    fresh.revision = draft?.revision ?? 1;
    fresh.status = draft?.status === 'reopened' ? 'reopened' : 'draft';
    fresh.reopenedBy = draft?.reopenedBy ?? null;
    fresh.reopenedAt = draft?.reopenedAt ?? null;
    fresh.reopenNote = draft?.reopenNote ?? null;

    latestDraftRef.current = fresh;
    setDraft(fresh);
    await executeCloudSync(fresh, false);
    setInlineEditorSlot(null);
    setBankDrawerSlot(null);
    setClearModalOpen(false);
    setActivatedSlotKey(`${fresh.slots[0]?.slotId ?? 'Q1'}:0`);
    showToast('Question paper cleared.');
  };

  const handleOpenSubmitModal = () => {
    if (!validation?.isValidForSubmission || isLockedSubmitted) return;
    setSubmitModalOpen(true);
    // Run concise paper-level synthesis if online and not yet computed
    if (draft && activeSubject && !paperSynthesisNote) {
      void fetchPaperQualitySynthesis(draft, activeSubject, validation).then((note) => {
        if (note) setPaperSynthesisNote(note);
      });
    }
  };

  const handleConfirmSubmit = async () => {
    if (!draft || !activeSubject || !validation || !academicSummary || !paperQualityReview) return;
    if (!validation.isValidForSubmission || isLockedSubmitted) return;

    if (!hasActivePublishedAllocationForSubject(user, activeSubject.id, allocations)) {
      setSubmitModalOpen(false);
      showToast(
        'Your active published allocation for this subject is no longer valid. Contact the Sessional Committee.',
        'error'
      );
      return;
    }

    setSubmitting(true);
    try {
      const cleanDraft: DraftPaper = {
        ...draft,
        examContextId,
        batch: selectedBatch,
        ownerUid: user.id,
        instructionsNote: '',
        paperQualitySnapshot: structuredClone(paperQualityReview),
        updatedAt: new Date().toISOString(),
      };
      const pdfResult = await generateInstitutionalPaperPdf(cleanDraft, activeSubject, settings);

      const nextVersion = (latestSubmission?.version ?? 0) + 1;

      const frozenSubmission: SubmittedPaper = {
        id: generateId('sub'),
        examContextId,
        version: nextVersion,
        status: nextVersion > 1 ? 'resubmitted' : 'submitted',
        isLatest: true,
        facultyUsername: user.username,
        facultyDisplayName: user.displayName,
        ownerUid: user.id,
        programme: activeSubject.programme,
        regulation: activeSubject.regulation,
        academicYear: cleanDraft.academicYear,
        batch: selectedBatch,
        year: activeSubject.year,
        semester: activeSubject.semester,
        subjectId: activeSubject.id,
        subjectCode: activeSubject.code,
        subjectName: activeSubject.name,
        sessional: cleanDraft.sessional,
        credits: activeSubject.credits,
        creditTier: cleanDraft.creditTier,
        maxMarks: cleanDraft.maxMarks,
        examDate: cleanDraft.examDate,
        duration: cleanDraft.duration,
        submittedAt: new Date().toISOString(),
        paperSnapshot: structuredClone(cleanDraft),
        subjectSnapshot: structuredClone(activeSubject),
        validationSnapshot: structuredClone(validation),
        blueprintSnapshot: structuredClone(academicSummary),
        verificationSnapshot: structuredClone(paperQualityReview),
        pdfDataUrl: pdfResult.dataUrl,
        pdfFileName: pdfResult.fileName,
      };

      const usedIds = Array.from(
        new Set(
          cleanDraft.slots
            .flatMap((slot) => slot.subparts)
            .map((sp) => sp.sourceQuestionId)
            .filter((id): id is string => Boolean(id))
        )
      );

      await onSubmitPaper(frozenSubmission, cleanDraft, usedIds);
      setSubmitModalOpen(false);
      showToast(`Question paper v${frozenSubmission.version} submitted and locked for review.`);
      onGoToSubmissions();
    } catch {
      showToast('Unable to submit paper right now. Please try again.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Conflict Resolution Handlers
  const handleKeepLocalConflict = async () => {
    if (!activeConflict) return;
    setResolvingConflict(true);
    try {
      const merged: DraftPaper = {
        ...activeConflict.localDraft,
        revision: (activeConflict.remoteDraft.revision ?? 1) + 1,
        updatedAt: new Date().toISOString(),
      };
      baseRevisionRef.current = activeConflict.remoteDraft.revision ?? 1;
      await executeCloudSync(merged, false, { forceOverwrite: true });
      setActiveConflict(null);
      showToast('Your local draft changes were kept and synced to the cloud.');
    } finally {
      setResolvingConflict(false);
    }
  };

  const handleLoadCloudConflict = async () => {
    if (!activeConflict) return;
    setResolvingConflict(true);
    try {
      const remote = activeConflict.remoteDraft;
      await examRepository.saveDraft(remote);
      await examRepository.removePendingSync(`drafts:${remote.id}`);
      baseRevisionRef.current = remote.revision ?? 1;
      latestDraftRef.current = remote;
      setDraft(remote);
      setLastSavedAt(remote.updatedAt);
      setSyncState('saved');
      setActiveConflict(null);
      showToast('Loaded the latest cloud draft revision.');
    } finally {
      setResolvingConflict(false);
    }
  };

  if (!activeSubject || !draft || !blueprint || !validation || !academicSummary || !paperQualityReview) {
    return (
      <div className="glass-panel rounded-3xl p-10 text-center space-y-3">
        <div className="w-12 h-12 rounded-2xl icon-glass-blue flex items-center justify-center mx-auto">
          <BookOpen className="w-6 h-6" />
        </div>
        <h2 className="font-display text-lg font-bold text-[#172554]">
          {user.role === 'faculty'
            ? 'No Allocated Subjects Available'
            : 'No Published Theory Subjects Available'}
        </h2>
        <p className="text-sm text-[#64748B] max-w-md mx-auto">
          {user.role === 'faculty'
            ? 'Subjects assigned to you through published Faculty Allocations by the Sessional Committee will appear here automatically for question paper preparation.'
            : 'Published theory subjects from the Sessional Committee (Admin) will appear here automatically for sessional question paper preparation.'}
        </p>
      </div>
    );
  }

  const paperStatus = useMemo(() => {
    if (isLockedSubmitted) {
      return {
        label: `Submitted (v${latestSubmission?.version ?? 1})`,
        cls: 'bg-[#E9F2FF]/95 text-[#1D5EC8] border-[#BFDBFE]',
        icon: 'lock' as const,
      };
    }
    if (isReopenedForCorrection) {
      return {
        label: 'Reopened for Correction',
        cls: 'bg-amber-50/95 text-amber-800 border-amber-200',
        icon: 'warn' as const,
      };
    }
    if (validation.filledSubparts === 0) {
      return {
        label: 'Not Started',
        cls: 'bg-slate-100/90 text-slate-700 border-slate-200',
        icon: 'neutral' as const,
      };
    }
    if (validation.isValidForSubmission) {
      return {
        label: 'Ready to Submit',
        cls: 'bg-emerald-50/95 text-emerald-700 border-emerald-200/90',
        icon: 'ok' as const,
      };
    }
    if (validation.isComplete && validation.slotErrors.length > 0) {
      return {
        label: 'Needs Attention',
        cls: 'bg-amber-50/95 text-amber-800 border-amber-200/90',
        icon: 'warn' as const,
      };
    }
    return {
      label: 'In Progress',
      cls: 'bg-emerald-50/85 text-emerald-700 border-emerald-200/80',
      icon: 'ok' as const,
    };
  }, [validation, isLockedSubmitted, isReopenedForCorrection, latestSubmission]);

  const unitCoverageRows = useMemo(() => {
    const displayedMap = new Map(
      academicSummary.unitWiseDisplayed.map((u) => [u.unitNumber, u])
    );
    return ([1, 2, 3, 4, 5] as UnitNumber[]).map((u) => {
      const applicable = blueprint.applicableUnits.includes(u);
      const req = blueprint.unitRequiredMarks[u] ?? 0;
      const entry = displayedMap.get(u);
      const marks = entry?.displayedMarks ?? 0;
      const count = entry?.questionCount ?? 0;
      const pct = applicable && req > 0 ? Math.min(100, Math.round((marks / req) * 100)) : 0;
      return { unitNumber: u, applicable, req, marks, count, pct };
    });
  }, [academicSummary.unitWiseDisplayed, blueprint]);

  const drawerSlotSpec = bankDrawerSlot
    ? blueprint.slots.find((s) => s.slotId === bankDrawerSlot.slotId) ?? null
    : null;
  const drawerSubpartSpec =
    drawerSlotSpec && bankDrawerSlot
      ? drawerSlotSpec.subparts[bankDrawerSlot.subpartIndex] ?? null
      : null;

  const alignmentTargetSubpart = useMemo(() => {
    if (!alignmentDrawerSlot || !draft) return null;
    const slot = draft.slots.find((s) => s.slotId === alignmentDrawerSlot.slotId);
    const sp = slot?.subparts[alignmentDrawerSlot.subpartIndex];
    if (!slot || !sp || !sp.verification) return null;
    const label = sp.subpartLabel ? `${slot.slotId}(${sp.subpartLabel})` : slot.slotId;
    return { slot, sp, label };
  }, [alignmentDrawerSlot, draft]);

  return (
    <div className="space-y-4 pb-2">
      {/* Top Integrated Header Row + Save/Sync Status Pill */}
      <div className="no-print flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 px-1">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl sm:text-[28px] font-bold text-[#172554] tracking-tight leading-tight">
              Question Paper Builder
            </h1>
            <SaveSyncStatusPill
              state={syncState}
              lastSavedAt={lastSavedAt}
              onRetrySync={() => draft && void executeCloudSync(draft, true)}
              onOpenConflict={() => activeConflict && setActiveConflict({ ...activeConflict })}
            />
          </div>
          <p className="text-xs sm:text-sm text-[#64748B]">
            Structured sessional workspace with LOCF mapping and live validation
          </p>
        </div>

        {/* Navigation Tabs: Builder | Blueprint | PDF Preview */}
        <div
          role="tablist"
          aria-label="Question Paper Builder sections"
          className="inline-flex items-center gap-1.5 glass-panel rounded-2xl p-1.5 self-start lg:self-auto"
        >
          {(
            [
              ['builder', 'Builder', LayoutList],
              ['blueprint', 'Blueprint', Layers],
              ['preview', 'PDF Preview', FileText],
            ] as const
          ).map(([tabId, label, Icon]) => {
            const active = activeTab === tabId;
            return (
              <button
                key={tabId}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tabId)}
                className={`rounded-xl px-4 py-2 text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                  active
                    ? 'glass-btn-primary'
                    : 'text-[#475569] hover:text-[#172554] hover:bg-white/75'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Submission Lock Banner or Reopen-for-Correction Banner */}
      {isLockedSubmitted && (
        <div className="no-print rounded-2xl bg-[#E9F2FF]/90 border border-[#BFDBFE] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-[#172554] shadow-xs">
          <div className="flex items-start gap-2.5">
            <Lock className="w-4 h-4 text-[#2563EB] shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-[#172554]">
                Question Paper Submitted (v{latestSubmission?.version ?? 1}) — Locked for Sessional
                Committee Review
              </p>
              <p className="text-[#475569] mt-0.5">
                Editing and resubmission are locked for this examination context. If revisions are
                needed, the Sessional Committee (Admin) can reopen this paper for correction.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onGoToSubmissions}
            className="glass-btn rounded-xl px-3.5 py-1.5 text-xs font-semibold text-[#2563EB] shrink-0 cursor-pointer"
          >
            View Submission
          </button>
        </div>
      )}

      {isReopenedForCorrection && (
        <div className="no-print rounded-2xl bg-amber-50/95 border border-amber-200 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-950 shadow-xs">
          <RotateCcw className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">
              Reopened for Correction by Sessional Committee (Previous Version v
              {latestSubmission?.version ?? 1} Preserved)
            </p>
            {draft.reopenNote && <p className="text-amber-900 mt-0.5">{draft.reopenNote}</p>}
            <p className="text-[11px] text-amber-800/90 mt-0.5">
              Make the required updates below and submit to create v
              {(latestSubmission?.version ?? 1) + 1}.
            </p>
          </div>
        </div>
      )}

      {/* Transient Toast Banner */}
      {toast && (
        <div
          role="status"
          className={`no-print rounded-2xl px-4 py-2.5 text-xs font-semibold flex items-center justify-between gap-2 shadow-sm border ${
            toast.kind === 'error'
              ? 'bg-rose-50/95 text-rose-700 border-rose-200'
              : 'bg-emerald-50/95 text-emerald-800 border-emerald-200'
          }`}
        >
          <span className="flex items-center gap-2">
            {toast.kind === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.message}</span>
          </span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss message"
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Subject & Examination Details Card (clean 2-row card, NO General Instructions Note) */}
      <section className="no-print glass-panel rounded-3xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
            <div className="icon-glass-blue w-10 h-10 rounded-xl flex items-center justify-center shrink-0">
              <BookOpen className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                {publishedTheory.length > 1 ? (
                  <select
                    aria-label="Select published theory subject"
                    value={activeSubject.id}
                    onChange={(e) => onSelectSubjectId(e.target.value)}
                    className="bg-transparent font-display text-base sm:text-lg font-bold text-[#172554] pr-6 py-0.5 rounded-lg hover:bg-white/60 focus:outline-none focus:ring-2 focus:ring-[#3975E8]/30 max-w-full cursor-pointer"
                  >
                    {publishedTheory.map((sub) => (
                      <option key={sub.id} value={sub.id}>
                        {sub.code} – {sub.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <h2 className="font-display text-base sm:text-lg font-bold text-[#172554] truncate">
                    {activeSubject.code} – {activeSubject.name}
                  </h2>
                )}
              </div>
              <p className="text-xs text-[#64748B] mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span>
                  {activeSubject.programme} ({activeSubject.regulation})
                </span>
                <span className="text-[#CBD5E1]">|</span>
                <span>Year: {toRomanNumeral(activeSubject.year)}</span>
                <span className="text-[#CBD5E1]">|</span>
                <span>Semester: {toRomanNumeral(activeSubject.semester)}</span>
                <span className="text-[#CBD5E1]">|</span>
                <span>Credits: {activeSubject.credits}</span>
                {selectedBatch && (
                  <>
                    <span className="text-[#CBD5E1]">|</span>
                    <span>Batch: {selectedBatch}</span>
                  </>
                )}
              </p>
            </div>
          </div>

          {/* Sessional Switcher Pill (dynamically scoped to Programme configuration) */}
          <div className="inline-flex items-center rounded-2xl bg-[#EAE8FF]/75 border border-white/90 p-1 self-start lg:self-auto shrink-0">
            {getApplicableSessionalsForProgramme(
              activeSubject.programme,
              activeSubject.regulation
            ).map((sess) => {
              const active = selectedSessional === sess;
              return (
                <button
                  key={sess}
                  type="button"
                  onClick={() => onSelectSessional(sess)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                    active
                      ? 'bg-white text-[#5243D6] shadow-xs'
                      : 'text-[#64748B] hover:text-[#172554]'
                  }`}
                >
                  {getSessionalLabel(sess)}
                </button>
              );
            })}
          </div>
        </div>

        {/* 4 Examination Fields: Exam Date | Academic Year | Batch | Duration */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          <div>
            <label
              htmlFor="qp-exam-date"
              className="block text-xs font-semibold text-[#172554] mb-1"
            >
              Exam Date <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <input
                id="qp-exam-date"
                type="date"
                disabled={isLockedSubmitted}
                value={draft.examDate}
                onChange={(e) => handleMetaChange('examDate', e.target.value)}
                className="glass-input w-full rounded-xl px-3.5 py-2 text-xs font-medium disabled:opacity-65"
              />
              {!draft.examDate && (
                <Calendar className="w-3.5 h-3.5 text-[#94A3B8] pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 hidden" />
              )}
            </div>
          </div>

          <div>
            <label
              htmlFor="qp-academic-year"
              className="block text-xs font-semibold text-[#172554] mb-1"
            >
              Academic Year
            </label>
            <select
              id="qp-academic-year"
              disabled={isLockedSubmitted}
              value={draft.academicYear}
              onChange={(e) => handleMetaChange('academicYear', e.target.value)}
              className="glass-input w-full rounded-xl px-3.5 py-2 text-xs font-medium font-mono-num disabled:opacity-65"
            >
              {resolveAcademicYearOptions({
                registry: academicYears,
                extraValues: [
                  ...builderAcademicYearOptions.map((o) => o.value),
                  draft.academicYear,
                ],
                includeInactive: false,
                preserveValue: draft.academicYear,
                fallbackDefault: settings.defaultAcademicYear,
              }).map((opt) => (
                <option key={opt.canonicalKey} value={opt.value}>
                  {opt.value}
                  {opt.isCurrent ? ' (Current Active)' : opt.status === 'inactive' ? ' (Archived)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="qp-batch"
              className="block text-xs font-semibold text-[#172554] mb-1"
            >
              Batch
            </label>
            <input
              id="qp-batch"
              type="text"
              disabled={isLockedSubmitted}
              value={selectedBatch}
              onChange={(e) => setSelectedBatch(e.target.value)}
              placeholder="e.g., 2026–2030 / Batch A"
              className="glass-input w-full rounded-xl px-3.5 py-2 text-xs font-medium disabled:opacity-65"
            />
          </div>

          <div>
            <label
              htmlFor="qp-duration"
              className="block text-xs font-semibold text-[#172554] mb-1"
            >
              Duration
            </label>
            <div className="relative">
              <Clock className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="qp-duration"
                type="text"
                disabled={isLockedSubmitted}
                value={draft.duration}
                onChange={(e) => handleMetaChange('duration', e.target.value)}
                placeholder="45 Minutes"
                className="glass-input w-full rounded-xl pl-8 pr-3.5 py-2 text-xs font-medium disabled:opacity-65"
              />
            </div>
          </div>
        </div>
      </section>

      {/* ACTIVE TAB CONTENT */}
      {activeTab === 'builder' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Main Paper-First Build Area */}
          <div className="lg:col-span-8 xl:col-span-9 glass-panel rounded-3xl p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2 pb-1">
              <div className="flex items-center gap-2.5">
                <div className="icon-glass-violet w-8 h-8 rounded-xl flex items-center justify-center">
                  <FileText className="w-4 h-4" />
                </div>
                <h2 className="font-display text-base font-bold text-[#172554]">
                  Question Paper – Build
                </h2>
              </div>
              <span className="px-3 py-1 rounded-full bg-[#E9F2FF]/90 border border-[#3975E8]/20 text-xs font-mono-num font-bold text-[#2563EB]">
                {totalCompletedAnswerableMarks} / {blueprint.maxMarks} Marks
              </span>
            </div>

            {/* Expandable Section Accordions */}
            <div className="space-y-3">
              {(['A', 'B', 'C'] as ExamSection[]).map((sec) => {
                const desc = getSectionDescriptor(blueprint, sec);
                const prog = sectionProgress[sec];
                const isOpen = openSections[sec];
                const style = SECTION_HEADER_STYLES[sec];
                const secSlots = draft.slots.filter((s) => s.section === sec);
                const sectionComplete =
                  prog.totalSubparts > 0 && prog.filledSubparts === prog.totalSubparts;

                return (
                  <div
                    key={sec}
                    className="rounded-2xl border border-white/90 bg-white/55 overflow-hidden shadow-xs"
                  >
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() =>
                        setOpenSections((prev) => ({ ...prev, [sec]: !prev[sec] }))
                      }
                      className={`w-full px-4 py-3 bg-gradient-to-r ${style.bg} flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer transition-colors`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {isOpen ? (
                          <ChevronDown className="w-4 h-4 text-[#3975E8] shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-[#475569] shrink-0" />
                        )}
                        <span className="font-display text-sm font-bold text-[#172554]">
                          {desc.sectionLabel} – {desc.categoryLabel}
                        </span>
                        <span className="text-xs font-medium text-[#475569]">
                          ({desc.choiceLabel})
                        </span>
                      </div>

                      <div className="flex items-center gap-2.5 ml-auto">
                        <span className="text-xs font-semibold text-[#172554] font-mono-num">
                          {desc.marksFormula}
                        </span>
                        <span
                          className={`px-2.5 py-0.5 rounded-full border text-[11px] font-mono-num font-bold ${
                            sectionComplete ? style.badgeDone : style.badge
                          }`}
                        >
                          {prog.completedMarks} / {prog.targetMarks}
                        </span>
                      </div>
                    </button>

                    {isOpen && (
                      <div className="p-3.5 space-y-3 bg-white/45">
                        {secSlots.map((slot) => {
                          const slotSpec = blueprint.slots.find((s) => s.slotId === slot.slotId);
                          const swappableTarget =
                            secSlots.find(
                              (other) =>
                                other.slotId !== slot.slotId &&
                                canSwapSlots(blueprint, slot.slotId, other.slotId)
                            )?.slotId ?? null;

                          return (
                            <div
                              key={slot.slotId}
                              className="rounded-2xl bg-white/75 border border-white/95 p-3.5 space-y-3 shadow-xs"
                            >
                              {slot.subparts.length > 1 && (
                                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b hairline-divider">
                                  <div className="flex items-center gap-2">
                                    <span className="px-2.5 py-0.5 rounded-lg bg-[#E9F2FF] text-[#172554] text-xs font-bold font-mono-num">
                                      {slot.slotId}
                                    </span>
                                    <span className="px-2.5 py-0.5 rounded-lg bg-[#3975E8]/10 text-[#2563EB] text-[11px] font-semibold font-mono-num">
                                      {slotSpec?.marks ?? 0} Marks Total
                                    </span>
                                    {slotSpec?.unitSummaryLabel && (
                                      <span className="text-[11px] text-[#64748B]">
                                        {slotSpec.unitSummaryLabel}
                                      </span>
                                    )}
                                  </div>
                                  {swappableTarget && !isLockedSubmitted && (
                                    <button
                                      type="button"
                                      onClick={() => handleSwapSlot(slot.slotId, swappableTarget)}
                                      className="glass-btn rounded-lg px-2.5 py-1 text-[11px] font-semibold text-[#475569] hover:text-[#172554] inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <ArrowUpDown className="w-3 h-3" />
                                      <span>Swap with {swappableTarget}</span>
                                    </button>
                                  )}
                                </div>
                              )}

                              {slot.subparts.map((sp, spIdx) => {
                                const slotKey = `${slot.slotId}:${spIdx}`;
                                const displayQId = sp.subpartLabel
                                  ? `${slot.slotId}(${sp.subpartLabel})`
                                  : slot.slotId;
                                const isFilled = Boolean(sp.text.trim());
                                const isEditingInline =
                                  !isLockedSubmitted &&
                                  inlineEditorSlot?.slotId === slot.slotId &&
                                  inlineEditorSlot?.subpartIndex === spIdx;
                                const isActivatedEmpty =
                                  !isLockedSubmitted &&
                                  !isFilled &&
                                  (activatedSlotKey === slotKey || isEditingInline);

                                return (
                                  <div key={slotKey} className="space-y-2">
                                    <div className="flex flex-wrap items-center gap-2.5">
                                      <div className="flex items-center gap-1.5 shrink-0">
                                        <span className="px-2.5 py-1 rounded-lg bg-[#EEF4FF] text-[#172554] text-xs font-bold font-mono-num">
                                          {displayQId}
                                        </span>
                                        <span className="px-2.5 py-1 rounded-lg bg-[#E4F0FF]/85 text-[#2563EB] text-[11px] font-semibold font-mono-num">
                                          {sp.requiredMarks} Mark{sp.requiredMarks === 1 ? '' : 's'}
                                        </span>
                                        <span className="px-2 py-0.5 rounded-md bg-white/90 border border-slate-200/80 text-[10px] font-semibold text-[#64748B]">
                                          {unitLabel(sp.requiredUnit)}
                                        </span>
                                      </div>

                                      {/* EMPTY SLOT CONTROLS */}
                                      {!isFilled && isActivatedEmpty && (
                                        <div className="flex-1 min-w-[260px] flex flex-wrap items-center gap-2">
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setInlineEditorSlot(null);
                                              setBankDrawerSlot({
                                                slotId: slot.slotId,
                                                subpartIndex: spIdx,
                                              });
                                            }}
                                            className="flex-1 min-w-[175px] rounded-xl bg-white/95 hover:bg-white border border-[#3975E8]/40 hover:border-[#3975E8] px-3.5 py-2 text-xs font-semibold text-[#1D5EC8] flex items-center justify-center gap-2 shadow-xs transition-all cursor-pointer"
                                          >
                                            <BookOpen className="w-3.5 h-3.5" />
                                            <span>Select from Question Bank</span>
                                          </button>

                                          <span className="text-[10px] font-bold uppercase tracking-wider text-[#94A3B8] px-1">
                                            OR
                                          </span>

                                          <button
                                            type="button"
                                            onClick={() =>
                                              setInlineEditorSlot(
                                                isEditingInline
                                                  ? null
                                                  : { slotId: slot.slotId, subpartIndex: spIdx }
                                              )
                                            }
                                            className={`flex-1 min-w-[175px] rounded-xl px-3.5 py-2 text-xs font-semibold flex items-center justify-center gap-2 transition-all cursor-pointer border ${
                                              isEditingInline
                                                ? 'bg-gradient-to-r from-[#E6E0FF] to-[#E2EEFF] border-[#7657E8]/55 text-[#4C34C9] shadow-xs'
                                                : 'bg-gradient-to-r from-[#F0ECFF] to-[#EBF3FF] hover:from-[#E8E2FF] hover:to-[#E1EDFF] border-[#7657E8]/35 text-[#5239D1]'
                                            }`}
                                          >
                                            <PenLine className="w-3.5 h-3.5" />
                                            <span>Type a New Question</span>
                                          </button>
                                        </div>
                                      )}

                                      {!isFilled && !isActivatedEmpty && !isLockedSubmitted && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setActivatedSlotKey(slotKey);
                                            setInlineEditorSlot(null);
                                          }}
                                          className="flex-1 min-w-[220px] rounded-xl border border-dashed border-[#3975E8]/40 bg-[#F4F8FF]/70 hover:bg-[#EAF3FF]/85 px-4 py-2 text-xs font-semibold text-[#2563EB] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                                        >
                                          <Plus className="w-3.5 h-3.5" />
                                          <span>Select from Question Bank or Type a New Question</span>
                                        </button>
                                      )}

                                      {/* FILLED SLOT ALIGNMENT BADGE + ACTIONS */}
                                      {isFilled && (
                                        <div className="ml-auto flex flex-wrap items-center gap-1.5">
                                          <AlignmentStatusBadge
                                            verification={sp.verification}
                                            verifying={Boolean(verifyingSlots[slotKey])}
                                            onOpenDetails={() =>
                                              setAlignmentDrawerSlot({
                                                slotId: slot.slotId,
                                                subpartIndex: spIdx,
                                              })
                                            }
                                            onRequestVerify={() =>
                                              void verifySubpartInBuilder(
                                                slot.slotId,
                                                spIdx,
                                                sp,
                                                true
                                              )
                                            }
                                          />

                                          {!isLockedSubmitted && (
                                            <>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setInlineEditorSlot(
                                                    isEditingInline
                                                      ? null
                                                      : { slotId: slot.slotId, subpartIndex: spIdx }
                                                  )
                                                }
                                                className="glass-btn rounded-lg px-2.5 py-1 text-[11px] font-semibold text-[#172554] inline-flex items-center gap-1 cursor-pointer"
                                              >
                                                <Edit3 className="w-3 h-3 text-[#3975E8]" />
                                                <span>Edit</span>
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  setInlineEditorSlot(null);
                                                  setBankDrawerSlot({
                                                    slotId: slot.slotId,
                                                    subpartIndex: spIdx,
                                                  });
                                                }}
                                                className="glass-btn rounded-lg px-2.5 py-1 text-[11px] font-semibold text-[#172554] inline-flex items-center gap-1 cursor-pointer"
                                              >
                                                <RefreshCw className="w-3 h-3 text-[#7657E8]" />
                                                <span>Replace</span>
                                              </button>
                                              {slot.subparts.length === 1 && swappableTarget && (
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    handleSwapSlot(slot.slotId, swappableTarget)
                                                  }
                                                  title={`Swap with ${swappableTarget}`}
                                                  className="glass-btn rounded-lg px-2 py-1 text-[11px] font-semibold text-[#475569] inline-flex items-center gap-1 cursor-pointer"
                                                >
                                                  <ArrowUpDown className="w-3 h-3" />
                                                  <span className="hidden sm:inline">
                                                    Swap {swappableTarget}
                                                  </span>
                                                </button>
                                              )}
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  handleRemoveSubpart(slot.slotId, spIdx)
                                                }
                                                aria-label={`Remove question from ${displayQId}`}
                                                className="rounded-lg bg-rose-50/90 hover:bg-rose-100 border border-rose-200/80 px-2 py-1 text-[11px] font-semibold text-rose-700 inline-flex items-center gap-1 cursor-pointer"
                                              >
                                                <Trash2 className="w-3 h-3" />
                                                <span>Remove</span>
                                              </button>
                                            </>
                                          )}
                                        </div>
                                      )}
                                    </div>

                                    {/* Filled Question Rich Display */}
                                    {isFilled && !isEditingInline && (
                                      <div className="pl-1 sm:pl-2 pt-1 space-y-2">
                                        <div className="text-sm text-[#172554] leading-relaxed">
                                          <FormattedQuestionContent
                                            text={sp.text}
                                            formattedHtml={sp.formattedHtml}
                                          />
                                        </div>

                                        {isMcqMarks(sp.requiredMarks) &&
                                          sp.mcqOptions &&
                                          sp.mcqOptions.some((o) => o.text.trim()) && (
                                            <McqOptionsDisplay
                                              options={sp.mcqOptions}
                                              correctOption={sp.correctOption}
                                              explanation={sp.mcqExplanation}
                                              showAnswerKey
                                              compact
                                            />
                                          )}

                                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                          {isMcqMarks(sp.requiredMarks) && (
                                            <span className="px-2 py-0.5 rounded-md bg-cyan-50 border border-cyan-200/80 text-cyan-800 font-semibold">
                                              MCQ
                                            </span>
                                          )}
                                          {sp.topicTitle && (
                                            <span
                                              className="px-2 py-0.5 rounded-md bg-slate-100/90 text-[#475569] max-w-md truncate"
                                              title={sp.topicTitle}
                                            >
                                              {sp.topicTitle}
                                            </span>
                                          )}
                                          <span className="px-2 py-0.5 rounded-md bg-[#3975E8]/10 text-[#3975E8] font-mono-num font-semibold">
                                            {sp.assessmentLevel}
                                          </span>
                                          {sp.cloCode && (
                                            <span className="px-2 py-0.5 rounded-md bg-[#7657E8]/10 text-[#6045D6] font-mono-num font-semibold">
                                              {sp.cloCode}
                                            </span>
                                          )}
                                          {sp.poMappings.length > 0 && (
                                            <span className="px-2 py-0.5 rounded-md bg-[#EEF5FF] border border-[#C5DCFF]/80 text-[#1D5EC8] font-mono-num font-medium">
                                              {sp.poMappings.map((p) => `${p.code}·${p.value}`).join(', ')}
                                            </span>
                                          )}
                                          {sp.psoMappings.length > 0 && (
                                            <span className="px-2 py-0.5 rounded-md bg-[#F5F2FF] border border-[#DDD6FE]/80 text-[#5B46E8] font-mono-num font-medium">
                                              {sp.psoMappings.map((p) => `${p.code}·${p.value}`).join(', ')}
                                            </span>
                                          )}
                                          <span className="px-2 py-0.5 rounded-md bg-white/80 border border-slate-200/70 text-[#64748B]">
                                            {sp.sourceQuestionId ? 'Question Bank' : 'Paper Draft'}
                                          </span>
                                        </div>
                                      </div>
                                    )}

                                    {/* Inline Rich-Text Editor */}
                                    {isEditingInline && (
                                      <InlineSlotQuestionEditor
                                        subject={activeSubject}
                                        slotId={slot.slotId}
                                        section={slot.section}
                                        subpart={sp}
                                        isEditingExisting={isFilled}
                                        onSave={(payload) =>
                                          handleSaveInlineQuestion(
                                            slot.slotId,
                                            spIdx,
                                            slot.section,
                                            sp,
                                            payload
                                          )
                                        }
                                        onCancel={() => setInlineEditorSlot(null)}
                                      />
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Sticky Sidebar: Paper Summary + Unit Coverage + Compact Paper Quality Review */}
          <aside className="lg:col-span-4 xl:col-span-3 space-y-4 lg:sticky lg:top-5">
            {/* Paper Summary Card */}
            <div className="glass-panel rounded-3xl p-4 sm:p-5 space-y-3.5">
              <div className="flex items-center gap-2.5">
                <div className="icon-glass-blue w-8 h-8 rounded-xl flex items-center justify-center">
                  <BarChart3 className="w-4 h-4" />
                </div>
                <h3 className="font-display text-sm font-bold text-[#172554]">
                  Paper Summary
                </h3>
              </div>

              <div className="divide-y divide-[#172554]/8 text-xs">
                <div className="py-2 flex items-center justify-between">
                  <span className="text-[#475569]">Total Marks</span>
                  <span className="font-mono-num font-bold text-[#172554]">
                    {blueprint.maxMarks}
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between">
                  <span className="text-[#475569]">Question Slots</span>
                  <span className="font-mono-num font-bold text-[#172554]">
                    {validation.totalSubparts}
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between">
                  <span className="text-[#475569]">Filled Slots</span>
                  <span className="font-mono-num font-bold text-[#172554]">
                    {validation.filledSubparts}
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between">
                  <span className="text-[#475569]">Marks Completed</span>
                  <span className="font-mono-num font-bold text-[#172554]">
                    {totalCompletedAnswerableMarks} / {blueprint.maxMarks}
                  </span>
                </div>
              </div>

              <div
                className={`rounded-2xl border px-3 py-2 text-xs font-semibold flex items-center justify-center gap-2 ${paperStatus.cls}`}
              >
                {paperStatus.icon === 'lock' ? (
                  <Lock className="w-4 h-4 shrink-0" />
                ) : paperStatus.icon === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : paperStatus.icon === 'warn' ? (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 opacity-50 shrink-0" />
                )}
                <span>Paper Status: {paperStatus.label}</span>
              </div>
            </div>

            {/* Unit Coverage Card */}
            <div className="glass-panel rounded-3xl p-4 sm:p-5 space-y-3.5">
              <div className="flex items-center gap-2.5">
                <div className="icon-glass-violet w-8 h-8 rounded-xl flex items-center justify-center">
                  <Target className="w-4 h-4" />
                </div>
                <h3 className="font-display text-sm font-bold text-[#172554]">
                  Unit Coverage
                </h3>
              </div>

              <div className="space-y-2.5">
                {unitCoverageRows.map((row) => (
                  <div
                    key={row.unitNumber}
                    title={
                      row.applicable
                        ? `${unitLabel(row.unitNumber)}: ${row.marks}M displayed (Target: ${row.req}M, ${row.count} question${row.count === 1 ? '' : 's'})`
                        : `${unitLabel(row.unitNumber)}: Outside ${draft.sessional} scope`
                    }
                    className={`flex items-center gap-3 text-xs ${
                      row.applicable ? '' : 'opacity-45'
                    }`}
                  >
                    <span className="w-12 font-semibold text-[#172554] shrink-0">
                      {unitLabel(row.unitNumber)}
                    </span>
                    <div className="flex-1 h-2 rounded-full bg-[#DCE6F7]/85 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[#3975E8] to-[#7657E8] transition-all duration-300"
                        style={{ width: `${row.pct}%` }}
                      />
                    </div>
                    <span className="w-8 text-right font-mono-num font-bold text-[#172554] shrink-0">
                      {row.applicable ? row.marks : '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Compact Paper Quality Review Card */}
            <PaperQualityReviewCard
              review={paperQualityReview}
              verifyingPaper={verifyingPaper}
              onVerifyAllUnchecked={() => void handleVerifyFullPaper()}
            />
          </aside>
        </div>
      )}

      {activeTab === 'blueprint' && (
        <PaperBlueprintTab
          subject={activeSubject}
          draft={draft}
          blueprint={blueprint}
          validation={validation}
          academicSummary={academicSummary}
          tolerancePercent={settings.levelDeviationTolerancePercent}
        />
      )}

      {activeTab === 'preview' && (
        <div ref={previewRef} className="overflow-x-auto pb-2">
          <InstitutionalPaperPreview
            draft={draft}
            subject={activeSubject}
            blueprintSummary={academicSummary}
            settings={settings}
          />
        </div>
      )}

      {/* Persistent Bottom Action Bar */}
      <div className="no-print glass-panel rounded-3xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBackToSubjects}
          className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to Subjects</span>
        </button>

        <div className="flex flex-wrap items-center gap-2.5 ml-auto">
          <button
            type="button"
            disabled={isLockedSubmitted}
            onClick={() => commitDraft((prev) => prev, { immediate: true, showToast: true })}
            className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5 text-[#3975E8]" />
            <span>Save as Draft</span>
          </button>

          <button
            type="button"
            disabled={isLockedSubmitted}
            onClick={() => setClearModalOpen(true)}
            className="rounded-xl bg-rose-50/90 hover:bg-rose-100 border border-rose-200/80 px-4 py-2 text-xs font-semibold text-rose-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear Paper</span>
          </button>

          <button
            type="button"
            disabled={!validation.isValidForSubmission || isLockedSubmitted}
            onClick={handleOpenSubmitModal}
            title={
              isLockedSubmitted
                ? 'This paper has been submitted and locked. Only Sessional Committee Admin can reopen it.'
                : validation.isValidForSubmission
                ? 'Review quality checks and submit validated question paper to the Sessional Committee'
                : 'Complete all blueprint slots and resolve mandatory validation checks in the Blueprint tab before submitting'
            }
            className="glass-btn-primary rounded-xl px-5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>
              {isLockedSubmitted
                ? 'Submitted (Locked)'
                : isReopenedForCorrection
                ? `Resubmit Paper (v${(latestSubmission?.version ?? 1) + 1})`
                : 'Submit Paper'}
            </span>
          </button>
        </div>
      </div>

      {/* Slide-Over Question Bank Selector Drawer */}
      {bankDrawerSlot && drawerSlotSpec && drawerSubpartSpec && !isLockedSubmitted && (
        <QuestionBankSelectorDrawer
          subject={activeSubject}
          blueprint={blueprint}
          questions={questions}
          activeSlotId={drawerSlotSpec.slotId}
          activeSubpartLabel={drawerSubpartSpec.label}
          activeSection={drawerSlotSpec.section}
          requiredUnit={drawerSubpartSpec.unitNumber}
          requiredMarks={drawerSubpartSpec.marks}
          usedQuestionIds={usedQuestionIds}
          usedNormalizedTexts={usedNormalizedTexts}
          onSelect={handleSelectFromBank}
          onClose={() => setBankDrawerSlot(null)}
        />
      )}

      {/* Click-to-Open Alignment Details Slide-Over Panel (Closed by Default) */}
      {alignmentDrawerSlot && alignmentTargetSubpart && (
        <AlignmentDetailsDrawer
          target={{
            label: alignmentTargetSubpart.label,
            text: alignmentTargetSubpart.sp.text,
            formattedHtml: alignmentTargetSubpart.sp.formattedHtml,
            marks: alignmentTargetSubpart.sp.marks,
            unitNumber: alignmentTargetSubpart.sp.unitNumber,
            topicId: alignmentTargetSubpart.sp.topicId,
            topicTitle: alignmentTargetSubpart.sp.topicTitle,
            slo: alignmentTargetSubpart.sp.slo,
            cloId: alignmentTargetSubpart.sp.cloId,
            cloCode: alignmentTargetSubpart.sp.cloCode,
            assessmentLevel: alignmentTargetSubpart.sp.assessmentLevel,
            verification: alignmentTargetSubpart.sp.verification!,
          }}
          subject={activeSubject}
          allSubjectQuestions={activeSubjectQuestions}
          canEdit={!isLockedSubmitted}
          onReviewMapping={() => {
            const ref = alignmentDrawerSlot;
            setAlignmentDrawerSlot(null);
            setInlineEditorSlot(ref);
          }}
          onEditQuestion={() => {
            const ref = alignmentDrawerSlot;
            setAlignmentDrawerSlot(null);
            setInlineEditorSlot(ref);
          }}
          onRetainWithJustification={(justification) =>
            handleRetainSlotJustification(
              alignmentDrawerSlot.slotId,
              alignmentDrawerSlot.subpartIndex,
              justification
            )
          }
          onClose={() => setAlignmentDrawerSlot(null)}
        />
      )}

      {/* Draft Conflict Resolution Modal */}
      {activeConflict && (
        <DraftConflictModal
          conflict={activeConflict}
          resolving={resolvingConflict}
          onKeepLocal={handleKeepLocalConflict}
          onLoadCloud={handleLoadCloudConflict}
          onDismiss={() => setActiveConflict(null)}
        />
      )}

      {/* Clear Paper Confirmation Modal */}
      {clearModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-[#172554]/25 backdrop-blur-md"
            onClick={() => setClearModalOpen(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm Clear Paper"
            className="relative z-10 glass-panel-strong rounded-3xl w-full max-w-md p-6 space-y-4"
          >
            <h3 className="font-display text-lg font-bold text-[#172554]">
              Clear Current Question Paper?
            </h3>
            <p className="text-xs text-[#475569] leading-relaxed">
              This will clear all question slots in your current draft for{' '}
              <strong>
                {activeSubject.code} ({getSessionalLabel(draft.sessional)})
              </strong>
              . Questions already saved to the Common Department Question Bank will remain safe.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setClearModalOpen(false)}
                className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleClearPaperConfirm}
                className="rounded-xl bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 text-xs font-semibold cursor-pointer shadow-sm"
              >
                Clear All Slots
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pre-Submission Paper-Level Quality Review & Confirmation Modal */}
      {submitModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-[#172554]/25 backdrop-blur-md"
            onClick={() => !submitting && setSubmitModalOpen(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Paper Quality Review and Submit Question Paper"
            className="relative z-10 glass-panel-strong rounded-3xl w-full max-w-xl max-h-[92vh] flex flex-col overflow-hidden"
          >
            <div className="px-6 py-4 border-b hairline-divider flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="icon-glass-blue w-10 h-10 rounded-xl flex items-center justify-center shrink-0">
                  <Send className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-display text-base sm:text-lg font-bold text-[#172554] truncate">
                    Paper Quality Review &amp; Submission
                  </h3>
                  <p className="text-xs text-[#64748B] truncate">
                    {activeSubject.code} – {activeSubject.name} ·{' '}
                    {getSessionalLabel(draft.sessional)} · Batch {selectedBatch}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setSubmitModalOpen(false)}
                aria-label="Close submission dialog"
                className="glass-btn rounded-xl p-1.5 text-[#64748B] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3.5 text-xs">
              {/* Mandatory Blueprint Validation (Passed) */}
              <div className="rounded-2xl bg-emerald-50/80 border border-emerald-200 p-3.5 space-y-1">
                <p className="font-bold text-emerald-800 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  Mandatory Blueprint &amp; Structural Validation Passed
                </p>
                <p className="text-emerald-900">
                  Maximum Marks: <strong>{blueprint.maxMarks}M</strong> · Slots Validated:{' '}
                  <strong>
                    {validation.filledSubparts}/{validation.totalSubparts}
                  </strong>{' '}
                  · Exam Date: <strong>{draft.examDate}</strong> · Duration:{' '}
                  <strong>{draft.duration}</strong>
                </p>
              </div>

              {/* Advisory AI Quality Summary */}
              <div className="glass-subsurface rounded-2xl p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-bold text-[#172554] inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-[#5B46E8]" />
                    Advisory AI Quality Review Summary
                  </p>
                  <button
                    type="button"
                    disabled={verifyingPaper}
                    onClick={() => void handleVerifyFullPaper()}
                    className="text-[11px] font-semibold text-[#3975E8] hover:underline cursor-pointer disabled:opacity-50"
                  >
                    {verifyingPaper ? 'Checking…' : 'Run Check'}
                  </button>
                </div>

                <div className="grid grid-cols-4 gap-2 text-center">
                  <div className="rounded-xl bg-white/80 py-2 px-1">
                    <p className="font-mono-num text-sm font-bold text-emerald-700">
                      {paperQualityReview.alignedCount}
                    </p>
                    <p className="text-[10px] text-[#64748B]">Aligned</p>
                  </div>
                  <div className="rounded-xl bg-white/80 py-2 px-1">
                    <p className="font-mono-num text-sm font-bold text-amber-700">
                      {paperQualityReview.reviewRecommendedCount}
                    </p>
                    <p className="text-[10px] text-[#64748B]">Review</p>
                  </div>
                  <div className="rounded-xl bg-white/80 py-2 px-1">
                    <p className="font-mono-num text-sm font-bold text-rose-700">
                      {paperQualityReview.mismatchDetectedCount}
                    </p>
                    <p className="text-[10px] text-[#64748B]">Mismatch</p>
                  </div>
                  <div className="rounded-xl bg-white/80 py-2 px-1">
                    <p className="font-mono-num text-sm font-bold text-slate-600">
                      {paperQualityReview.notYetVerifiedCount}
                    </p>
                    <p className="text-[10px] text-[#64748B]">Unchecked</p>
                  </div>
                </div>

                {paperSynthesisNote && (
                  <div className="rounded-xl bg-[#F3F6FF]/90 border border-[#C5DCFF]/80 p-2.5 text-[11px] text-[#172554] leading-relaxed flex items-start gap-2">
                    <Sparkles className="w-3.5 h-3.5 text-[#5B46E8] shrink-0 mt-0.5" />
                    <span>{paperSynthesisNote}</span>
                  </div>
                )}

                {(paperQualityReview.reviewRecommendedCount > 0 ||
                  paperQualityReview.mismatchDetectedCount > 0) && (
                  <div className="rounded-xl bg-amber-50/90 border border-amber-200 px-3 py-2 text-[11px] text-amber-900 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                    <span>
                      Advisory notices are present ({paperQualityReview.retainedWithJustificationCount}{' '}
                      retained with faculty justification). AI advisories do not block submission
                      when faculty confirms academic appropriateness.
                    </span>
                  </div>
                )}

                {validation.hasLevelDeviation && (
                  <div className="rounded-xl bg-amber-50/90 border border-amber-200 px-3 py-2 text-[11px] text-amber-800 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                    <span>
                      Advisory: LOCF L1/L2/L3 assessment-level distribution deviates beyond ±
                      {settings.levelDeviationTolerancePercent}% of target.
                    </span>
                  </div>
                )}
              </div>

              <p className="text-[11px] text-[#64748B] leading-relaxed">
                Submitting creates immutable version{' '}
                <strong>v{(latestSubmission?.version ?? 0) + 1}</strong> with an institutional A4
                PDF and locks this paper for Sessional Committee review. Only Sessional Committee
                Admin can reopen a submitted paper for correction.
              </p>
            </div>

            <div className="px-6 py-4 border-t hairline-divider bg-white/70 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setSubmitModalOpen(false)}
                className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirmSubmit}
                className="glass-btn-primary rounded-xl px-5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{submitting ? 'Generating PDF & Submitting…' : 'Confirm & Submit'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
