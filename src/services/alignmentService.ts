import type {
  AssessmentLevel,
  DisplayedVerificationStatus,
  DraftPaper,
  ImportJobRecord,
  ImportJobSummaryCounts,
  ImportVerificationLifecycleStatus,
  IndividualCheckStatus,
  McqOption,
  McqOptionKey,
  PaperQualityCheckIndicator,
  PaperQualityReviewSummary,
  PaperSubpartContent,
  PaperValidationResult,
  QuestionFormat,
  QuestionRecord,
  QuestionVerificationRecord,
  Subject,
  UnitNumber,
  VerificationCurriculumRef,
  VerificationHistoryEntry,
  VerificationStatus,
} from '../types/exam';
import {
  aggregateCheckStatuses,
  deriveDisplayedVerificationStatus,
  getDuplicateCheckStatus,
  getFacultyDecisionLabel,
  getVerificationStatusLabel,
  hasStaleVerificationAggregate,
  isActiveFacultyRetention,
  reconcileVerificationRecord,
} from './verificationStatus';

export {
  aggregateCheckStatuses,
  deriveDisplayedVerificationStatus,
  getDuplicateCheckStatus,
  getFacultyDecisionLabel,
  getVerificationStatusLabel,
  hasStaleVerificationAggregate,
  isActiveFacultyRetention,
  reconcileVerificationRecord,
};

const MAX_VERIFICATION_HISTORY_ENTRIES = 10;

/**
 * In-flight verification job registry keyed by deterministic `jobId` (`vjob_<id>_<hash>`).
 * Prevents duplicate concurrent AI verification requests caused by repeated renders,
 * double-clicks, listeners, or accidental duplicate saves of the same question version.
 */
const inFlightVerificationJobs = new Map<string, Promise<QuestionVerificationRecord>>();

/**
 * Deterministic hash of all inputs that affect AI alignment verification.
 * Guarantees cached results are reused when nothing changed, and automatically
 * invalidates whenever question text, MCQ options, correct answer, formatting,
 * mapping (Unit, Syllabus Content, Assessment Level, CLO), or curriculum changes.
 */
export function computeVerificationInputHash(
  input: {
    text: string;
    formattedHtml?: string;
    questionFormat?: QuestionFormat;
    mcqOptions?: McqOption[];
    correctOption?: McqOptionKey | null;
    unitNumber: UnitNumber;
    topicId?: string;
    topicTitle?: string;
    slo?: string;
    cloId?: string;
    cloCode?: string;
    assessmentLevel: AssessmentLevel;
    marks: number;
  },
  subject: Subject
): string {
  const effectiveFormat: QuestionFormat =
    input.questionFormat ?? (input.marks === 1 ? 'mcq' : 'descriptive');
  const normalizedOptions =
    effectiveFormat === 'mcq' && Array.isArray(input.mcqOptions)
      ? input.mcqOptions.map((opt) => ({
          key: opt.key,
          text: opt.text.replace(/\s+/g, ' ').trim(),
          html: (opt.formattedHtml ?? '').replace(/\s+/g, ' ').trim(),
        }))
      : [];

  const canonical = JSON.stringify({
    text: input.text.replace(/\s+/g, ' ').trim(),
    html: (input.formattedHtml ?? '').replace(/\s+/g, ' ').trim(),
    format: effectiveFormat,
    mcqOptions: normalizedOptions,
    correctOption: effectiveFormat === 'mcq' ? input.correctOption ?? null : null,
    unit: input.unitNumber,
    topicId: input.topicId ?? '',
    topicTitle: input.topicTitle ?? '',
    slo: input.slo ?? '',
    cloId: input.cloId ?? '',
    cloCode: input.cloCode ?? '',
    level: input.assessmentLevel,
    marks: input.marks,
    subjectId: subject.id,
    subjectUpdatedAt: subject.updatedAt,
  });

  // FNV-1a 64-bit-style dual 32-bit hash for fast synchronous deterministic hashing
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < canonical.length; i++) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `v1_${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

export function buildVerificationJobId(questionId: string | undefined, inputHash: string): string {
  const safeId = (questionId || 'draft').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  return `vjob_${safeId}_${inputHash}`.slice(0, 128);
}

export function buildVerificationCurriculumRef(
  input: {
    unitNumber: UnitNumber;
    topicId?: string;
    cloId?: string;
    cloCode?: string;
    assessmentLevel: AssessmentLevel;
  },
  subject: Subject
): VerificationCurriculumRef {
  return {
    subjectId: subject.id,
    subjectCode: subject.code,
    programme: subject.programme,
    regulation: subject.regulation,
    subjectUpdatedAt: subject.updatedAt,
    unitNumber: input.unitNumber,
    topicId: input.topicId || undefined,
    cloId: input.cloId || undefined,
    cloCode: input.cloCode || undefined,
    assessmentLevel: input.assessmentLevel,
  };
}

/**
 * Preserves the prior verification result & any faculty justification in `history`
 * when a question is edited or its curriculum mapping is modified.
 */
export function appendVerificationHistory(
  priorVerification: QuestionVerificationRecord | null | undefined,
  nextInputHash: string,
  supersededByAction: 'question_edited' | 'mapping_corrected' | 'reverified' = 'question_edited'
): VerificationHistoryEntry[] | undefined {
  const existingHistory = Array.isArray(priorVerification?.history)
    ? [...priorVerification.history]
    : [];

  if (
    !priorVerification ||
    priorVerification.jobStatus === 'in_progress' ||
    priorVerification.jobStatus === 'pending' ||
    !priorVerification.inputHash ||
    priorVerification.inputHash === nextInputHash
  ) {
    return existingHistory.length > 0
      ? existingHistory.slice(-MAX_VERIFICATION_HISTORY_ENTRIES)
      : undefined;
  }

  const reconciledPrior = reconcileVerificationRecord(priorVerification);
  const hasMeaningfulPrior =
    reconciledPrior.status !== 'not_yet_verified' ||
    Boolean(reconciledPrior.facultyDecision?.justification);

  if (hasMeaningfulPrior) {
    // Avoid duplicating the exact same history entry if already archived
    const alreadyArchived = existingHistory.some(
      (entry) =>
        entry.inputHash === reconciledPrior.inputHash &&
        entry.aiStatus === reconciledPrior.status &&
        (entry.facultyDecision?.decidedAt ?? null) ===
          (reconciledPrior.facultyDecision?.decidedAt ?? null)
    );
    if (!alreadyArchived) {
      existingHistory.push({
        archivedAt: new Date().toISOString(),
        inputHash: reconciledPrior.inputHash,
        aiStatus: reconciledPrior.status,
        displayedStatus: deriveDisplayedVerificationStatus(reconciledPrior),
        summaryExplanation: reconciledPrior.summaryExplanation,
        facultyDecision: reconciledPrior.facultyDecision ?? null,
        curriculumRef: reconciledPrior.curriculumRef ?? null,
        supersededByAction,
      });
    }
  }

  return existingHistory.length > 0
    ? existingHistory.slice(-MAX_VERIFICATION_HISTORY_ENTRIES)
    : undefined;
}

/**
 * Builds the persisted `Verification Pending` record assigned immediately when questions
 * are imported via Excel so they are instantly visible in the Question Bank and Paper Builder
 * while background server verification runs.
 */
export function buildPendingVerification(params: {
  inputHash: string;
  jobId: string;
  curriculumRef?: VerificationCurriculumRef | null;
  priorVerification?: QuestionVerificationRecord | null;
}): QuestionVerificationRecord {
  const { inputHash, jobId, curriculumRef, priorVerification } = params;
  return {
    status: 'not_yet_verified',
    displayedStatus: 'verification_pending',
    jobStatus: 'pending',
    jobId,
    inputHash,
    curriculumRef: curriculumRef ?? null,
    checkedAt: new Date().toISOString(),
    modelName: priorVerification?.modelName || 'gemini-4-hydrogen',
    isAiAssessment: true,
    summaryExplanation:
      'Queued for background Smart Question Alignment verification against official LOCF curriculum records.',
    unitAlignment: { status: 'not_yet_verified', explanation: 'Queued for background verification.' },
    syllabusRelevance: { status: 'not_yet_verified', explanation: 'Queued for background verification.' },
    sloAlignment: { status: 'not_yet_verified', explanation: 'Queued for background verification.' },
    cloAlignment: { status: 'not_yet_verified', explanation: 'Queued for background verification.' },
    cognitiveLevelCheck: {
      status: 'not_yet_verified',
      explanation: 'Queued for background verification.',
      suggestedLevel: null,
    },
    clarityCheck: { status: 'not_yet_verified', explanation: 'Queued for background verification.' },
    duplicateCheck: {
      hasPotentialDuplicate: false,
      similarQuestionIds: [],
      status: 'not_yet_verified',
      explanation: 'Queued for background verification.',
    },
    marksSuitability: { status: 'not_yet_verified', explanation: 'Queued for background verification.' },
    scientificNotationCheck: {
      status: 'not_yet_verified',
      explanation: 'Queued for background verification.',
    },
    suggestedAlternativeUnit: null,
    suggestedAlternativeTopicId: null,
    suggestedAlternativeTopicLabel: null,
    suggestedAlternativeCloId: null,
    suggestedAlternativeCloCode: null,
    facultyDecision: null,
  };
}

/**
 * Builds the transient `Verification in Progress` record saved while checks are running.
 * Never displays an outdated Review Recommended, Mismatch, or stale Retained status while running.
 */
export function buildInProgressVerification(params: {
  inputHash: string;
  jobId: string;
  curriculumRef?: VerificationCurriculumRef | null;
  priorVerification?: QuestionVerificationRecord | null;
  supersededByAction?: 'question_edited' | 'mapping_corrected' | 'reverified';
}): QuestionVerificationRecord {
  const { inputHash, jobId, curriculumRef, priorVerification, supersededByAction } = params;
  const history = appendVerificationHistory(
    priorVerification,
    inputHash,
    supersededByAction ?? 'question_edited'
  );

  // If re-running on the exact same hash, preserve prior faculty decision only if inputHash matches
  const preservedDecision =
    priorVerification?.inputHash === inputHash
      ? priorVerification.facultyDecision ?? null
      : null;

  return {
    status: 'not_yet_verified',
    displayedStatus: 'verification_in_progress',
    jobStatus: 'in_progress',
    jobId,
    inputHash,
    curriculumRef: curriculumRef ?? null,
    checkedAt: new Date().toISOString(),
    modelName: priorVerification?.modelName || 'gemini-4-hydrogen',
    isAiAssessment: true,
    summaryExplanation:
      'Smart Question Alignment Checker is verifying this question against official LOCF curriculum records…',
    unitAlignment: { status: 'not_yet_verified', explanation: 'Verification in progress.' },
    syllabusRelevance: { status: 'not_yet_verified', explanation: 'Verification in progress.' },
    sloAlignment: { status: 'not_yet_verified', explanation: 'Verification in progress.' },
    cloAlignment: { status: 'not_yet_verified', explanation: 'Verification in progress.' },
    cognitiveLevelCheck: {
      status: 'not_yet_verified',
      explanation: 'Verification in progress.',
      suggestedLevel: null,
    },
    clarityCheck: { status: 'not_yet_verified', explanation: 'Verification in progress.' },
    duplicateCheck: {
      hasPotentialDuplicate: false,
      similarQuestionIds: [],
      status: 'not_yet_verified',
      explanation: 'Verification in progress.',
    },
    marksSuitability: { status: 'not_yet_verified', explanation: 'Verification in progress.' },
    scientificNotationCheck: {
      status: 'not_yet_verified',
      explanation: 'Verification in progress.',
    },
    suggestedAlternativeUnit: null,
    suggestedAlternativeTopicId: null,
    suggestedAlternativeTopicLabel: null,
    suggestedAlternativeCloId: null,
    suggestedAlternativeCloCode: null,
    facultyDecision: preservedDecision,
    history,
  };
}

export function buildUnavailableVerification(
  inputHash: string,
  reason: string,
  meta?: {
    jobId?: string;
    curriculumRef?: VerificationCurriculumRef | null;
    history?: VerificationHistoryEntry[];
  }
): QuestionVerificationRecord {
  return {
    status: 'verification_failed',
    displayedStatus: 'verification_failed',
    jobStatus: 'failed',
    jobId: meta?.jobId,
    inputHash,
    curriculumRef: meta?.curriculumRef ?? null,
    checkedAt: new Date().toISOString(),
    modelName: 'gemini-4-hydrogen',
    isAiAssessment: true,
    summaryExplanation: reason,
    unitAlignment: { status: 'verification_failed', explanation: reason },
    syllabusRelevance: { status: 'verification_failed', explanation: reason },
    sloAlignment: { status: 'verification_failed', explanation: reason },
    cloAlignment: { status: 'verification_failed', explanation: reason },
    cognitiveLevelCheck: {
      status: 'verification_failed',
      explanation: reason,
      suggestedLevel: null,
    },
    clarityCheck: { status: 'verification_failed', explanation: reason },
    duplicateCheck: {
      hasPotentialDuplicate: false,
      similarQuestionIds: [],
      status: 'verification_failed',
      explanation: 'Duplicate verification unavailable until the verification service responds.',
    },
    marksSuitability: { status: 'verification_failed', explanation: reason },
    scientificNotationCheck: { status: 'verification_failed', explanation: reason },
    suggestedAlternativeUnit: null,
    suggestedAlternativeTopicId: null,
    suggestedAlternativeTopicLabel: null,
    suggestedAlternativeCloId: null,
    suggestedAlternativeCloCode: null,
    facultyDecision: null,
    history: meta?.history,
    unavailableReason: reason,
  };
}

/**
 * Records a mandatory faculty justification for retaining a question despite an AI concern.
 * - Preserves the original AI verification result (`status`, `summaryExplanation`, all individual checks)
 *   untouched — NEVER converts the AI result to `aligned`.
 * - Binds the decision strictly to `verification.inputHash` so any future edit invalidates retention.
 * - Updates `displayedStatus` to `retained_by_faculty`.
 */
export function createRetainedVerificationRecord(
  verification: QuestionVerificationRecord,
  params: {
    justification: string;
    decidedBy: string;
    facultyId?: string;
    decidedByUid?: string;
    decidedAt?: string;
  }
): QuestionVerificationRecord {
  const trimmed = params.justification.trim();
  if (trimmed.length < 5) {
    throw new Error('Please enter an academic justification (at least 5 characters).');
  }
  const baseReconciled = reconcileVerificationRecord(verification);
  const updated: QuestionVerificationRecord = {
    ...baseReconciled,
    facultyDecision: {
      action: 'retained_with_justification',
      justification: trimmed.slice(0, 2000),
      decidedBy: params.decidedBy.slice(0, 160),
      facultyId: (params.facultyId || params.decidedBy).slice(0, 40),
      decidedByUid: params.decidedByUid?.slice(0, 128),
      decidedAt: params.decidedAt || new Date().toISOString(),
      appliesToInputHash: baseReconciled.inputHash,
    },
  };
  return reconcileVerificationRecord(updated);
}

/**
 * Determines whether saving a question should automatically trigger the Smart Question
 * Alignment Checker. Prevents redundant verification for unrelated metadata updates
 * (e.g., archiving, `usedInSubmissionIds`, or saving a faculty retention justification).
 */
export function evaluateAutoVerificationNeed(
  nextRecord: QuestionRecord,
  prevRecord: QuestionRecord | null | undefined,
  subject: Subject | null | undefined
): {
  shouldVerify: boolean;
  inputHash: string;
  jobId: string;
  supersededByAction: 'question_edited' | 'mapping_corrected';
} {
  if (!subject || nextRecord.archived || !nextRecord.text.trim()) {
    return {
      shouldVerify: false,
      inputHash: nextRecord.verification?.inputHash || '',
      jobId: nextRecord.verification?.jobId || '',
      supersededByAction: 'question_edited',
    };
  }

  const inputHash = computeVerificationInputHash(
    {
      text: nextRecord.text,
      formattedHtml: nextRecord.formattedHtml,
      questionFormat: nextRecord.questionFormat,
      mcqOptions: nextRecord.mcqOptions,
      correctOption: nextRecord.correctOption,
      unitNumber: nextRecord.unitNumber,
      topicId: nextRecord.topicId,
      topicTitle: nextRecord.topicTitle,
      slo: nextRecord.slo,
      cloId: nextRecord.cloId,
      cloCode: nextRecord.cloCode,
      assessmentLevel: nextRecord.assessmentLevel,
      marks: nextRecord.marks,
    },
    subject
  );
  const jobId = buildVerificationJobId(nextRecord.id, inputHash);

  // Classify whether the edit changed the question text vs curriculum mappings for audit history
  const textChanged =
    !prevRecord ||
    prevRecord.text.trim() !== nextRecord.text.trim() ||
    (prevRecord.formattedHtml ?? '') !== (nextRecord.formattedHtml ?? '');
  const supersededByAction: 'question_edited' | 'mapping_corrected' = textChanged
    ? 'question_edited'
    : 'mapping_corrected';

  const currentVer = nextRecord.verification;
  if (currentVer && currentVer.inputHash === inputHash) {
    // Questions queued inside a bulk Excel import job are verified by the background import worker
    if (currentVer.jobStatus === 'pending' && nextRecord.importJobId) {
      return { shouldVerify: false, inputHash, jobId, supersededByAction };
    }
    // Already verified (or failed/retained) for this exact content + mapping + curriculum hash
    if (currentVer.jobStatus === 'in_progress') {
      return { shouldVerify: true, inputHash, jobId, supersededByAction };
    }
    const reconciled = reconcileVerificationRecord(currentVer);
    if (
      reconciled.status !== 'not_yet_verified' &&
      reconciled.status !== 'not_fully_verified'
    ) {
      return { shouldVerify: false, inputHash, jobId, supersededByAction };
    }
  }

  return { shouldVerify: true, inputHash, jobId, supersededByAction };
}

function tokenizeForSimilarity(text: string): Set<string> {
  const stop = new Set([
    'what', 'which', 'where', 'when', 'define', 'explain', 'describe', 'write', 'short',
    'note', 'notes', 'discuss', 'classify', 'with', 'from', 'that', 'this', 'their',
    'about', 'into', 'give', 'list', 'state', 'briefly', 'suitable', 'example', 'examples',
  ]);
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !stop.has(w))
  );
}

/**
 * Selects up to 6 most lexically relevant candidate questions in the same subject
 * so server-side AI can perform nuanced conceptual duplicate detection without token bloat.
 */
export function selectDuplicateCandidates(
  questionText: string,
  excludeQuestionId: string | undefined,
  subjectQuestions: QuestionRecord[]
): { id: string; text: string; unitNumber: number; marks: number }[] {
  const targetTokens = tokenizeForSimilarity(questionText);
  if (targetTokens.size === 0) return [];

  const scored = subjectQuestions
    .filter((q) => !q.archived && q.id !== excludeQuestionId && q.text.trim().length >= 8)
    .map((q) => {
      const qTokens = tokenizeForSimilarity(q.text);
      let overlap = 0;
      for (const t of targetTokens) {
        if (qTokens.has(t)) overlap++;
      }
      const union = new Set([...targetTokens, ...qTokens]).size || 1;
      const jaccard = overlap / union;
      return { q, score: jaccard };
    })
    .filter((item) => item.score >= 0.14)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  return scored.map(({ q }) => ({
    id: q.id,
    text: q.text.slice(0, 500),
    unitNumber: q.unitNumber,
    marks: q.marks,
  }));
}

export async function verifyQuestionAlignment(
  input: {
    id?: string;
    text: string;
    formattedHtml?: string;
    marks: number;
    questionFormat?: QuestionFormat;
    mcqOptions?: McqOption[];
    correctOption?: McqOptionKey | null;
    questionType?: string;
    unitNumber: UnitNumber;
    topicId?: string;
    topicTitle?: string;
    slo?: string;
    cloId?: string;
    cloCode?: string;
    assessmentLevel: AssessmentLevel;
    existingVerification?: QuestionVerificationRecord | null;
  },
  subject: Subject,
  subjectQuestions: QuestionRecord[],
  options?: {
    forceRefresh?: boolean;
    supersededByAction?: 'question_edited' | 'mapping_corrected' | 'reverified';
  }
): Promise<QuestionVerificationRecord> {
  const inputHash = computeVerificationInputHash(input, subject);
  const jobId = buildVerificationJobId(input.id, inputHash);
  const curriculumRef = buildVerificationCurriculumRef(input, subject);

  // Reuse cached verification when inputs are unchanged and a completed verification already exists.
  // Always reconcile via the authoritative aggregator so stale cached statuses are corrected
  // immediately without unnecessarily rerunning AI.
  if (
    !options?.forceRefresh &&
    input.existingVerification &&
    input.existingVerification.inputHash === inputHash &&
    input.existingVerification.jobStatus !== 'in_progress' &&
    input.existingVerification.jobStatus !== 'pending'
  ) {
    const reconciledCached = reconcileVerificationRecord(input.existingVerification);
    if (
      reconciledCached.status !== 'not_yet_verified' &&
      reconciledCached.status !== 'not_fully_verified' &&
      reconciledCached.status !== 'verification_failed'
    ) {
      return {
        ...reconciledCached,
        jobId: reconciledCached.jobId || jobId,
        curriculumRef: reconciledCached.curriculumRef || curriculumRef,
      };
    }
  }

  // Idempotency guard: if this exact (questionId, inputHash) job is already running, reuse its Promise
  if (!options?.forceRefresh && inFlightVerificationJobs.has(jobId)) {
    return inFlightVerificationJobs.get(jobId)!;
  }

  const history = appendVerificationHistory(
    input.existingVerification,
    inputHash,
    options?.supersededByAction ?? 'question_edited'
  );

  const executeJob = async (): Promise<QuestionVerificationRecord> => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return buildUnavailableVerification(
        inputHash,
        'Offline mode: question saved on this device. Verification failed while offline and can be retried once connected.',
        { jobId, curriculumRef, history }
      );
    }

    const candidates = selectDuplicateCandidates(input.text, input.id, subjectQuestions);
    const flatTopics = subject.units.flatMap((u) =>
      u.topics.map((t) => ({
        id: t.id,
        unitNumber: u.unitNumber,
        sessionCode: t.sessionCode,
        title: t.title,
        slo: t.slo,
      }))
    );

    const effectiveFormat: QuestionFormat =
      input.questionFormat ?? (input.marks === 1 ? 'mcq' : 'descriptive');

    try {
      const response = await fetch('/api/verify-question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId,
          inputHash,
          question: {
            id: input.id,
            text: input.text,
            formattedHtml: input.formattedHtml,
            marks: input.marks,
            questionFormat: effectiveFormat,
            mcqOptions: effectiveFormat === 'mcq' ? input.mcqOptions : undefined,
            correctOption: effectiveFormat === 'mcq' ? input.correctOption ?? null : undefined,
            questionType: input.questionType,
            unitNumber: input.unitNumber,
            topicId: input.topicId,
            topicTitle: input.topicTitle,
            slo: input.slo,
            cloId: input.cloId,
            cloCode: input.cloCode,
            assessmentLevel: input.assessmentLevel,
          },
          subject: {
            code: subject.code,
            name: subject.name,
            programme: subject.programme,
            regulation: subject.regulation,
            credits: subject.credits,
            units: subject.units.map((u) => ({ unitNumber: u.unitNumber, title: u.title })),
            topics: flatTopics,
            clos: subject.clos.map((c) => ({
              id: c.id,
              code: c.code,
              statement: c.statement,
              cloLevel: c.cloLevel,
              depthOfAttainment: c.depthOfAttainment,
            })),
          },
          candidateQuestions: candidates,
        }),
      });

      if (!response.ok) {
        return buildUnavailableVerification(
          inputHash,
          `AI verification service responded with status ${response.status}.`,
          { jobId, curriculumRef, history }
        );
      }

      const data = (await response.json()) as {
        available: boolean;
        reason?: string;
        modelName?: string;
        result?: Omit<
          QuestionVerificationRecord,
          'inputHash' | 'checkedAt' | 'modelName' | 'isAiAssessment' | 'facultyDecision'
        >;
      };

      if (!data.available || !data.result) {
        return buildUnavailableVerification(
          inputHash,
          data.reason || 'AI verification service is currently unavailable.',
          { jobId, curriculumRef, history }
        );
      }

      // Preserve faculty justification ONLY if inputHash strictly matches the reviewed version
      const preservedDecision =
        input.existingVerification?.inputHash === inputHash
          ? input.existingVerification.facultyDecision ?? null
          : null;

      const freshRecord: QuestionVerificationRecord = {
        ...data.result,
        inputHash,
        jobId,
        jobStatus: 'completed',
        curriculumRef,
        checkedAt: new Date().toISOString(),
        modelName: data.modelName || 'gemini-4-hydrogen',
        isAiAssessment: true,
        facultyDecision: preservedDecision,
        history,
      };

      return reconcileVerificationRecord(freshRecord);
    } catch {
      return buildUnavailableVerification(
        inputHash,
        'Unable to reach AI verification service. Please retry verification.',
        { jobId, curriculumRef, history }
      );
    }
  };

  const jobPromise = executeJob().finally(() => {
    if (inFlightVerificationJobs.get(jobId) === jobPromise) {
      inFlightVerificationJobs.delete(jobId);
    }
  });
  inFlightVerificationJobs.set(jobId, jobPromise);
  return jobPromise;
}

/**
 * Returns the authoritative AI verification result status (preserving original AI concern
 * even when retained by faculty).
 */
export function getEffectiveVerificationStatus(
  verification?: QuestionVerificationRecord | null
): VerificationStatus {
  if (!verification) return 'not_yet_verified';
  return reconcileVerificationRecord(verification).status;
}

/**
 * Returns the authoritative current Displayed Status across Faculty & Admin portals
 * (`verification_in_progress`, `retained_by_faculty`, `aligned`, `review_recommended`,
 * `mismatch_detected`, `not_fully_verified`, `verification_failed`, `not_configured`, `not_yet_verified`).
 */
export function getDisplayedVerificationStatus(
  verification?: QuestionVerificationRecord | null,
  currentInputHash?: string
): DisplayedVerificationStatus {
  return deriveDisplayedVerificationStatus(verification, currentInputHash);
}

/**
 * Re-evaluates existing stored QuestionRecords using the authoritative shared aggregation rules
 * without calling AI verification. Preserves every underlying individual check result and
 * synchronizes `displayedStatus` (including existing retained questions).
 */
export function recalculateStoredQuestionVerifications(questions: QuestionRecord[]): {
  normalizedQuestions: QuestionRecord[];
  changedQuestions: QuestionRecord[];
} {
  const changedQuestions: QuestionRecord[] = [];
  const normalizedQuestions = questions.map((q) => {
    if (!q.verification || !hasStaleVerificationAggregate(q.verification)) {
      return q;
    }
    const reconciled = reconcileVerificationRecord(q.verification);
    const updated: QuestionRecord = {
      ...q,
      verification: reconciled,
    };
    changedQuestions.push(updated);
    return updated;
  });
  return { normalizedQuestions, changedQuestions };
}

/**
 * Re-evaluates existing stored DraftPaper subpart verifications using the authoritative
 * shared aggregation rules without calling AI verification.
 */
export function recalculateStoredDraftVerifications(drafts: DraftPaper[]): {
  normalizedDrafts: DraftPaper[];
  changedDrafts: DraftPaper[];
} {
  const changedDrafts: DraftPaper[] = [];
  const normalizedDrafts = drafts.map((draft) => {
    let draftChanged = false;
    const nextSlots = draft.slots.map((slot) => ({
      ...slot,
      subparts: slot.subparts.map((sp) => {
        if (!sp.verification || !hasStaleVerificationAggregate(sp.verification)) {
          return sp;
        }
        draftChanged = true;
        return {
          ...sp,
          verification: reconcileVerificationRecord(sp.verification),
        };
      }),
    }));
    if (!draftChanged) return draft;
    const updated: DraftPaper = {
      ...draft,
      slots: nextSlots,
    };
    changedDrafts.push(updated);
    return updated;
  });
  return { normalizedDrafts, changedDrafts };
}

/**
 * Computes consistent Question Bank status counts across Faculty & Admin portals using
 * the single authoritative `getDisplayedVerificationStatus`.
 * - Retained questions count in `retainedByFaculty` — NEVER in `reviewRecommended` and NEVER in `aligned`.
 */
export function computeQuestionBankVerificationCounts(questions: QuestionRecord[]): {
  total: number;
  aligned: number;
  reviewRecommended: number;
  retainedByFaculty: number;
  mismatchDetected: number;
  pending: number;
  inProgress: number;
  notYetVerified: number;
  notFullyVerified: number;
  verificationFailed: number;
  notConfigured: number;
} {
  let aligned = 0;
  let reviewRecommended = 0;
  let retainedByFaculty = 0;
  let mismatchDetected = 0;
  let pending = 0;
  let inProgress = 0;
  let notYetVerified = 0;
  let notFullyVerified = 0;
  let verificationFailed = 0;
  let notConfigured = 0;

  for (const q of questions) {
    const st = getDisplayedVerificationStatus(q.verification);
    if (st === 'aligned') aligned++;
    else if (st === 'retained_by_faculty') retainedByFaculty++;
    else if (st === 'verification_pending') pending++;
    else if (st === 'verification_in_progress') inProgress++;
    else if (st === 'review_recommended') reviewRecommended++;
    else if (st === 'mismatch_detected') mismatchDetected++;
    else if (st === 'not_fully_verified') notFullyVerified++;
    else if (st === 'verification_failed') verificationFailed++;
    else if (st === 'not_configured') notConfigured++;
    else notYetVerified++;
  }

  return {
    total: questions.length,
    aligned,
    reviewRecommended,
    retainedByFaculty,
    mismatchDetected,
    pending,
    inProgress,
    notYetVerified,
    notFullyVerified,
    verificationFailed,
    notConfigured,
  };
}

/**
 * Authoritatively computes an ImportJobRecord's live verification progress, lifecycle status,
 * and final result summary strictly from the actual saved QuestionRecord documents belonging to the job.
 *
 * Guarantees:
 * - Never marks a job `completed` while any question remains `pending` or `in_progress`.
 * - Never invents mock progress counts or statuses.
 * - Reflects live faculty retentions (`retained_by_faculty`) and retries automatically.
 */
export function computeImportJobProgressFromQuestions(
  job: Pick<ImportJobRecord, 'questionIds' | 'verificationTotal' | 'verificationStatus'>,
  questions: QuestionRecord[]
): {
  verificationTotal: number;
  verificationCompletedCount: number;
  verificationInProgressCount: number;
  verificationPendingCount: number;
  verificationFailedCount: number;
  progressPercent: number;
  verificationStatus: ImportVerificationLifecycleStatus;
  summaryCounts: ImportJobSummaryCounts;
} {
  const questionById = new Map<string, QuestionRecord>();
  for (const q of questions) {
    questionById.set(q.id, q);
  }

  const targetIds = Array.isArray(job.questionIds) ? job.questionIds : [];
  const total = targetIds.length > 0 ? targetIds.length : job.verificationTotal;

  const summaryCounts: ImportJobSummaryCounts = {
    aligned: 0,
    reviewRecommended: 0,
    retainedByFaculty: 0,
    mismatchDetected: 0,
    notFullyVerified: 0,
    verificationFailed: 0,
    notConfigured: 0,
  };

  let completedCount = 0;
  let inProgressCount = 0;
  let pendingCount = 0;
  let failedCount = 0;

  for (const qId of targetIds) {
    const q = questionById.get(qId);
    if (!q || !q.verification) {
      pendingCount++;
      continue;
    }

    const displayed = getDisplayedVerificationStatus(q.verification);
    if (displayed === 'verification_pending') {
      pendingCount++;
    } else if (displayed === 'verification_in_progress') {
      inProgressCount++;
    } else if (displayed === 'verification_failed') {
      failedCount++;
      summaryCounts.verificationFailed++;
    } else if (displayed === 'not_yet_verified') {
      pendingCount++;
    } else if (displayed === 'aligned') {
      completedCount++;
      summaryCounts.aligned++;
    } else if (displayed === 'retained_by_faculty') {
      completedCount++;
      summaryCounts.retainedByFaculty++;
    } else if (displayed === 'review_recommended') {
      completedCount++;
      summaryCounts.reviewRecommended++;
    } else if (displayed === 'mismatch_detected') {
      completedCount++;
      summaryCounts.mismatchDetected++;
    } else if (displayed === 'not_fully_verified') {
      completedCount++;
      summaryCounts.notFullyVerified++;
    } else if (displayed === 'not_configured') {
      completedCount++;
      summaryCounts.notConfigured++;
    }
  }

  const processed = completedCount + failedCount;
  const progressPercent = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 100;

  let verificationStatus: ImportVerificationLifecycleStatus;
  if (total === 0) {
    verificationStatus = 'completed';
  } else if (inProgressCount > 0) {
    verificationStatus = 'in_progress';
  } else if (pendingCount > 0) {
    // Still active: some questions have not yet been verified
    verificationStatus = processed > 0 || job.verificationStatus === 'in_progress'
      ? 'in_progress'
      : 'pending';
  } else if (failedCount === total) {
    verificationStatus = 'failed';
  } else if (failedCount > 0) {
    verificationStatus = 'partially_completed';
  } else if (
    summaryCounts.reviewRecommended > 0 ||
    summaryCounts.mismatchDetected > 0 ||
    summaryCounts.notFullyVerified > 0
  ) {
    verificationStatus = 'completed_with_warnings';
  } else {
    verificationStatus = 'completed';
  }

  return {
    verificationTotal: total,
    verificationCompletedCount: completedCount,
    verificationInProgressCount: inProgressCount,
    verificationPendingCount: pendingCount,
    verificationFailedCount: failedCount,
    progressPercent,
    verificationStatus,
    summaryCounts,
  };
}

/**
 * Aggregates compact Paper Quality Review metrics across all filled question slots
 * in a DraftPaper + live structural validation result using the single authoritative aggregator.
 * Retained questions count under `retainedWithJustificationCount` and do NOT inflate
 * unresolved `reviewRecommendedCount`.
 */
export function computePaperQualityReview(
  draft: DraftPaper,
  subject: Subject,
  validation: PaperValidationResult,
  paperSynthesisNote?: string
): PaperQualityReviewSummary {
  const filledSubparts: PaperSubpartContent[] = [];
  for (const slot of draft.slots) {
    for (const sp of slot.subparts) {
      if (sp.text.trim()) filledSubparts.push(sp);
    }
  }

  let alignedCount = 0;
  let reviewRecommendedCount = 0;
  let mismatchDetectedCount = 0;
  let notYetVerifiedCount = 0;
  let notFullyVerifiedCount = 0;
  let verificationFailedCount = 0;
  let notConfiguredCount = 0;
  let inProgressCount = 0;
  let missingMappingsCount = 0;
  let retainedWithJustificationCount = 0;

  const unitSyllStatuses: IndividualCheckStatus[] = [];
  const sloCloStatuses: IndividualCheckStatus[] = [];
  const clarityStatuses: IndividualCheckStatus[] = [];
  const marksStatuses: IndividualCheckStatus[] = [];
  const notationStatuses: IndividualCheckStatus[] = [];
  const duplicateStatuses: IndividualCheckStatus[] = [];
  const unresolvedQuestionStatuses: VerificationStatus[] = [];
  let duplicateFlagCount = 0;

  // Also detect exact/near-duplicate questions within the same paper
  const seenNormalized = new Map<string, number>();

  for (const sp of filledSubparts) {
    const hasTopic = subject.units.find((u) => u.unitNumber === sp.unitNumber)?.topics.length
      ? Boolean(sp.topicId || sp.topicTitle)
      : true;
    const hasClo = subject.clos.length > 0 ? Boolean(sp.cloId || sp.cloCode) : true;
    if (!hasTopic || !hasClo || !sp.assessmentLevel) {
      missingMappingsCount++;
    }

    const norm = sp.text.trim().toLowerCase().replace(/\s+/g, ' ');
    if (norm.length >= 12) {
      seenNormalized.set(norm, (seenNormalized.get(norm) ?? 0) + 1);
    }

    const reconciled = sp.verification ? reconcileVerificationRecord(sp.verification) : null;
    const displayed = getDisplayedVerificationStatus(reconciled);

    if (displayed === 'verification_in_progress') {
      inProgressCount++;
    } else if (displayed === 'retained_by_faculty') {
      retainedWithJustificationCount++;
      // Retained by faculty resolves the active review prompt without falsely counting as AI-aligned
      unresolvedQuestionStatuses.push('aligned');
    } else if (displayed === 'aligned') {
      alignedCount++;
      unresolvedQuestionStatuses.push('aligned');
    } else if (displayed === 'review_recommended') {
      reviewRecommendedCount++;
      unresolvedQuestionStatuses.push('review_recommended');
    } else if (displayed === 'mismatch_detected') {
      mismatchDetectedCount++;
      unresolvedQuestionStatuses.push('mismatch_detected');
    } else if (displayed === 'not_fully_verified') {
      notFullyVerifiedCount++;
      unresolvedQuestionStatuses.push('not_fully_verified');
    } else if (displayed === 'verification_failed') {
      verificationFailedCount++;
      unresolvedQuestionStatuses.push('verification_failed');
    } else if (displayed === 'not_configured') {
      notConfiguredCount++;
      unresolvedQuestionStatuses.push('not_configured');
    } else {
      notYetVerifiedCount++;
      unresolvedQuestionStatuses.push('not_yet_verified');
    }

    if (reconciled && reconciled.jobStatus !== 'in_progress' && reconciled.jobStatus !== 'pending') {
      unitSyllStatuses.push(reconciled.unitAlignment.status, reconciled.syllabusRelevance.status);
      sloCloStatuses.push(reconciled.sloAlignment.status, reconciled.cloAlignment.status);
      clarityStatuses.push(reconciled.clarityCheck.status);
      marksStatuses.push(reconciled.marksSuitability.status);
      notationStatuses.push(reconciled.scientificNotationCheck.status);
      const dupSt = getDuplicateCheckStatus(reconciled);
      duplicateStatuses.push(dupSt);
      if (dupSt === 'review_recommended') duplicateFlagCount++;
    } else {
      unitSyllStatuses.push('not_yet_verified');
      sloCloStatuses.push('not_yet_verified');
      clarityStatuses.push('not_yet_verified');
      marksStatuses.push('not_yet_verified');
      notationStatuses.push('not_yet_verified');
      duplicateStatuses.push('not_yet_verified');
    }
  }

  let internalPaperDuplicates = 0;
  for (const count of seenNormalized.values()) {
    if (count > 1) internalPaperDuplicates++;
  }

  const blueprintDeviationsCount =
    validation.slotErrors.length +
    validation.combinationChecks.filter((c) => c.isComplete && !c.passed).length +
    (validation.hasLevelDeviation ? 1 : 0);

  const unitSyllAgg: VerificationStatus =
    filledSubparts.length === 0 ? 'not_yet_verified' : aggregateCheckStatuses(unitSyllStatuses);
  const sloCloAgg: VerificationStatus =
    filledSubparts.length === 0 ? 'not_yet_verified' : aggregateCheckStatuses(sloCloStatuses);
  const levelDistAgg: VerificationStatus =
    filledSubparts.length === 0
      ? 'not_yet_verified'
      : validation.hasLevelDeviation
      ? 'review_recommended'
      : 'aligned';
  const dupAgg: VerificationStatus =
    filledSubparts.length === 0
      ? 'not_yet_verified'
      : internalPaperDuplicates > 0
      ? 'mismatch_detected'
      : aggregateCheckStatuses(duplicateStatuses);
  const clarityAgg: VerificationStatus =
    filledSubparts.length === 0 ? 'not_yet_verified' : aggregateCheckStatuses(clarityStatuses);
  const marksAgg: VerificationStatus =
    filledSubparts.length === 0 ? 'not_yet_verified' : aggregateCheckStatuses(marksStatuses);
  const notationAgg: VerificationStatus =
    filledSubparts.length === 0 ? 'not_yet_verified' : aggregateCheckStatuses(notationStatuses);

  const indicators: PaperQualityCheckIndicator[] = [
    {
      key: 'unit-syllabus',
      label: 'Unit & Syllabus Alignment',
      status: unitSyllAgg,
      detail:
        unitSyllAgg === 'aligned'
          ? 'All verified questions align with assigned units and syllabus sessions.'
          : unitSyllAgg === 'verification_failed'
          ? 'Verification failed on one or more questions.'
          : unitSyllAgg === 'not_fully_verified' || unitSyllAgg === 'not_yet_verified'
          ? 'One or more questions are pending verification.'
          : 'One or more questions have a unit or syllabus alignment advisory.',
    },
    {
      key: 'slo-clo',
      label: 'SLO & CLO Alignment',
      status: sloCloAgg,
      detail:
        sloCloAgg === 'aligned'
          ? 'CLO and configured SLO mappings align with question statements.'
          : sloCloAgg === 'not_configured'
          ? 'No CLO/SLO checks configured for this subject.'
          : sloCloAgg === 'verification_failed'
          ? 'Verification failed on one or more questions.'
          : sloCloAgg === 'not_fully_verified' || sloCloAgg === 'not_yet_verified'
          ? 'One or more questions are pending verification.'
          : 'Review recommended on one or more CLO/SLO mappings.',
    },
    {
      key: 'level-dist',
      label: 'Assessment-Level Distribution',
      status: levelDistAgg,
      detail: validation.hasLevelDeviation
        ? 'L1/L2/L3 mark percentages deviate beyond configured tolerance.'
        : 'L1/L2/L3 mark distribution is within configured curriculum targets.',
    },
    {
      key: 'duplicates',
      label: 'Duplicate Detection',
      status: dupAgg,
      detail:
        internalPaperDuplicates > 0
          ? `${internalPaperDuplicates} repeated question(s) detected inside this paper.`
          : duplicateFlagCount > 0
          ? `${duplicateFlagCount} question(s) share conceptual overlap with existing bank entries.`
          : dupAgg === 'verification_failed'
          ? 'Duplicate check unavailable due to verification service failure.'
          : dupAgg === 'not_fully_verified' || dupAgg === 'not_yet_verified'
          ? 'Duplicate verification pending on one or more questions.'
          : 'No duplicate questions detected.',
    },
    {
      key: 'clarity',
      label: 'Question Clarity',
      status: clarityAgg,
      detail:
        clarityAgg === 'aligned'
          ? 'All verified questions are clear and unambiguous.'
          : clarityAgg === 'verification_failed'
          ? 'Verification failed on one or more questions.'
          : clarityAgg === 'not_fully_verified' || clarityAgg === 'not_yet_verified'
          ? 'One or more questions are pending verification.'
          : 'Clarity improvements suggested on one or more questions.',
    },
    {
      key: 'marks',
      label: 'Marks Suitability',
      status: marksAgg,
      detail:
        marksAgg === 'aligned'
          ? 'Question scope matches allocated marks.'
          : marksAgg === 'verification_failed'
          ? 'Verification failed on one or more questions.'
          : marksAgg === 'not_fully_verified' || marksAgg === 'not_yet_verified'
          ? 'One or more questions are pending verification.'
          : 'Check expected answer depth against marks on flagged slots.',
    },
    {
      key: 'notation',
      label: 'Scientific Notation & Formatting',
      status: notationAgg,
      detail:
        notationAgg === 'aligned'
          ? 'Chemical formulas, math notation, and symbols look clean.'
          : notationAgg === 'verification_failed'
          ? 'Verification failed on one or more questions.'
          : notationAgg === 'not_fully_verified' || notationAgg === 'not_yet_verified'
          ? 'One or more questions are pending verification.'
          : 'Formatting or scientific notation review suggested.',
    },
  ];

  let overallStatus: DisplayedVerificationStatus;
  if (filledSubparts.length === 0) {
    overallStatus = 'not_yet_verified';
  } else if (inProgressCount > 0) {
    overallStatus = 'verification_in_progress';
  } else {
    const baseAgg = aggregateCheckStatuses([
      ...unresolvedQuestionStatuses,
      ...(internalPaperDuplicates > 0 ? (['mismatch_detected'] as const) : []),
      ...(validation.hasLevelDeviation ? (['review_recommended'] as const) : []),
    ]);
    overallStatus =
      baseAgg === 'aligned' && retainedWithJustificationCount > 0
        ? 'retained_by_faculty'
        : baseAgg;
  }

  return {
    overallStatus,
    totalFilledSlots: filledSubparts.length,
    alignedCount,
    reviewRecommendedCount,
    mismatchDetectedCount,
    notYetVerifiedCount,
    notFullyVerifiedCount,
    verificationFailedCount,
    notConfiguredCount,
    inProgressCount,
    missingMappingsCount,
    blueprintDeviationsCount,
    retainedWithJustificationCount,
    indicators,
    paperSynthesisNote,
    reviewedAt: new Date().toISOString(),
  };
}

export async function fetchPaperQualitySynthesis(
  draft: DraftPaper,
  subject: Subject,
  validation: PaperValidationResult
): Promise<string | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
  const slots = draft.slots.flatMap((slot) =>
    slot.subparts
      .filter((sp) => sp.text.trim().length > 0)
      .map((sp) => ({
        slotId: sp.subpartLabel ? `${slot.slotId}(${sp.subpartLabel})` : slot.slotId,
        section: slot.section,
        marks: sp.marks,
        unitNumber: sp.unitNumber,
        topicTitle: sp.topicTitle,
        cloCode: sp.cloCode,
        assessmentLevel: sp.assessmentLevel,
        text: sp.text.slice(0, 400),
        verificationStatus: getDisplayedVerificationStatus(sp.verification),
      }))
  );

  if (slots.length === 0) return null;

  const levelDistributionSummary = validation.levelDistribution
    .map(
      (d) =>
        `${d.level}: ${d.achievedPercent}% (Target: ${d.prescribedPercent ?? 'N/A'}%)`
    )
    .join(', ');

  try {
    const res = await fetch('/api/verify-paper', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subject: { code: subject.code, name: subject.name, credits: subject.credits },
        sessional: draft.sessional,
        slots,
        levelDistributionSummary,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { available?: boolean; paperSynthesisNote?: string };
    return data.available && data.paperSynthesisNote ? data.paperSynthesisNote : null;
  } catch {
    return null;
  }
}
