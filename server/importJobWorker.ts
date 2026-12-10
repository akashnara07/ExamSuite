import {
  buildInProgressVerification,
  buildUnavailableVerification,
  buildVerificationCurriculumRef,
  buildVerificationJobId,
  computeImportJobProgressFromQuestions,
  computeVerificationInputHash,
  getDisplayedVerificationStatus,
  selectDuplicateCandidates,
} from '../src/services/alignmentService';
import {
  getFirestoreDoc,
  patchFirestoreDoc,
  queryQuestionsBySubject,
  validateFirestoreDocId,
} from '../src/services/firestoreRest';
import { reconcileVerificationRecord } from '../src/services/verificationStatus';
import type {
  ImportJobRecord,
  ImportVerificationLifecycleStatus,
  QuestionRecord,
  QuestionVerificationRecord,
  Subject,
} from '../src/types/exam';
import {
  evaluateQuestionWithGemini,
  type CurriculumTopicInput,
  type QuestionEvalOutcome,
  type VerifyQuestionBody,
} from './aiVerification';

const JWT_TOKEN_REGEX = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

// Serverless-safe defaults tuned to finish comfortably inside Vercel's 60s maxDuration
const DEFAULT_BATCH_MAX_QUESTIONS = 6;
const MAX_ALLOWED_BATCH_QUESTIONS = 12;
const DEFAULT_BATCH_TIME_BUDGET_MS = 22_000;
const MAX_ALLOWED_TIME_BUDGET_MS = 45_000;
const BATCH_CONCURRENCY = 2;
const IN_PROGRESS_LEASE_MS = 30_000;

export function extractBearerIdToken(authHeader: unknown): string | null {
  if (typeof authHeader !== 'string') return null;
  const trimmed = authHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) return null;
  const token = trimmed.slice(7).trim();
  if (token.length < 32 || token.length > 8192) return null;
  if (!JWT_TOKEN_REGEX.test(token)) return null;
  return token;
}

function isValidSubjectPayload(raw: unknown, expectedSubjectId: string): raw is Subject {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Partial<Subject>;
  return (
    typeof s.id === 'string' &&
    s.id === expectedSubjectId &&
    typeof s.code === 'string' &&
    typeof s.name === 'string' &&
    typeof s.credits === 'number' &&
    Array.isArray(s.units) &&
    Array.isArray(s.clos)
  );
}

function parseSkipQuestionIds(raw: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(raw)) return out;
  for (const item of raw.slice(0, 500)) {
    if (validateFirestoreDocId(item)) {
      out.add(item);
    }
  }
  return out;
}

function isQuestionActivelyLeased(q: QuestionRecord, nowMs: number): boolean {
  if (getDisplayedVerificationStatus(q.verification) !== 'verification_in_progress') {
    return false;
  }
  const stamp = q.updatedAt || q.verification?.checkedAt;
  if (!stamp) return false;
  const parsed = Date.parse(stamp);
  if (!Number.isFinite(parsed)) return false;
  return nowMs - parsed < IN_PROGRESS_LEASE_MS;
}

export interface ImportJobVerificationRequestBody {
  subject?: unknown;
  skipQuestionIds?: unknown;
  maxQuestions?: unknown;
  timeBudgetMs?: unknown;
}

export type ImportJobVerificationHttpResult =
  | {
      statusCode: number;
      body: {
        ok: true;
        started: boolean;
        alreadyRunning?: boolean;
        jobId: string;
        mode: 'batched';
        verificationStatus: ImportVerificationLifecycleStatus;
        processedCount: number;
        remainingCount: number;
        inFlightSkippedCount: number;
        attemptedQuestionIds: string[];
        hasMore: boolean;
        done: boolean;
      };
    }
  | {
      statusCode: number;
      body: {
        ok: false;
        error: string;
      };
    };

/**
 * Durable, idempotent, Vercel-compatible batch verification handler for Excel Import Jobs.
 *
 * Unlike an in-memory fire-and-forget Express worker (which Vercel serverless runtimes terminate
 * after sending the HTTP response), this engine:
 * 1. Authenticates & authorizes against Firestore Security Rules using the caller's Firebase ID token.
 * 2. Treats Firestore `/importJobs/{jobId}` and `/questions/{id}` (named database) as source of truth.
 * 3. Verifies a bounded batch of unverified/failed questions within a strict time budget BEFORE responding.
 * 4. Writes each question result and live job progress durably to Firestore as each item completes.
 * 5. Never marks a job completed while pending/in-progress questions remain, and returns `hasMore`
 *    so the app-root coordinator can immediately continue the next batch (or resume on reconnect).
 */
export async function executeImportJobVerificationBatch(params: {
  jobId: string;
  authHeader: unknown;
  requestBody?: ImportJobVerificationRequestBody;
  retryFailedOnly: boolean;
}): Promise<ImportJobVerificationHttpResult> {
  const { jobId, authHeader, requestBody, retryFailedOnly } = params;

  if (!validateFirestoreDocId(jobId)) {
    return { statusCode: 400, body: { ok: false, error: 'Invalid import job ID.' } };
  }

  const idToken = extractBearerIdToken(authHeader);
  if (!idToken) {
    return {
      statusCode: 401,
      body: {
        ok: false,
        error: 'Authentication required to trigger background import verification.',
      },
    };
  }

  // Authorize against Firestore Security Rules by reading the ImportJob with the caller's token
  const jobResp = await getFirestoreDoc<ImportJobRecord>('importJobs', jobId, idToken);
  if (!jobResp.ok) {
    const statusCode =
      jobResp.status === 401 || jobResp.status === 403
        ? 403
        : jobResp.status === 404
        ? 404
        : 502;
    return { statusCode, body: { ok: false, error: jobResp.error } };
  }
  const job = jobResp.data;

  // Resolve official curriculum subject from Firestore first, falling back to validated request snapshot
  let subject: Subject | null = null;
  if (validateFirestoreDocId(job.subjectId)) {
    const subjectResp = await getFirestoreDoc<Subject>('subjects', job.subjectId, idToken);
    if (subjectResp.ok && subjectResp.data?.code && Array.isArray(subjectResp.data?.units)) {
      subject = subjectResp.data;
    }
  }
  if (!subject && isValidSubjectPayload(requestBody?.subject, job.subjectId)) {
    subject = requestBody.subject;
  }
  if (!subject) {
    return {
      statusCode: 404,
      body: {
        ok: false,
        error: 'Subject curriculum record could not be loaded for this import job.',
      },
    };
  }

  const targetQuestionIds = Array.isArray(job.questionIds)
    ? job.questionIds.filter((id) => validateFirestoreDocId(id))
    : [];

  const skipIds = parseSkipQuestionIds(requestBody?.skipQuestionIds);

  const requestedMax = Number(requestBody?.maxQuestions);
  const maxBatchQuestions =
    Number.isFinite(requestedMax) && requestedMax >= 1
      ? Math.min(MAX_ALLOWED_BATCH_QUESTIONS, Math.floor(requestedMax))
      : DEFAULT_BATCH_MAX_QUESTIONS;

  const requestedBudget = Number(requestBody?.timeBudgetMs);
  const timeBudgetMs =
    Number.isFinite(requestedBudget) && requestedBudget >= 5_000
      ? Math.min(MAX_ALLOWED_TIME_BUDGET_MS, Math.floor(requestedBudget))
      : DEFAULT_BATCH_TIME_BUDGET_MS;

  const startedAtMs = Date.now();

  // Load existing subject questions for duplicate detection & current job question states
  const subjectQuestions = await queryQuestionsBySubject(subject.id, idToken, 300);
  const subjectQuestionsById = new Map<string, QuestionRecord>();
  for (const q of subjectQuestions) {
    subjectQuestionsById.set(q.id, q);
  }

  // Ensure every question belonging to this import job is loaded accurately from Firestore
  for (const qId of targetQuestionIds) {
    if (!subjectQuestionsById.has(qId)) {
      const fetched = await getFirestoreDoc<QuestionRecord>('questions', qId, idToken);
      if (fetched.ok) {
        subjectQuestionsById.set(qId, fetched.data);
      }
    }
  }

  const getJobQuestionsList = (): QuestionRecord[] =>
    targetQuestionIds
      .map((qId) => subjectQuestionsById.get(qId))
      .filter((q): q is QuestionRecord => Boolean(q));

  // Serialize job progress writes so concurrent workers never overwrite newer counts
  let jobPatchChain: Promise<ImportVerificationLifecycleStatus> = Promise.resolve(
    job.verificationStatus
  );
  const persistJobProgress = (
    forceInProgress = false,
    isFinalPass = false
  ): Promise<ImportVerificationLifecycleStatus> => {
    jobPatchChain = jobPatchChain.then(async () => {
      const now = new Date().toISOString();
      const computed = computeImportJobProgressFromQuestions(job, getJobQuestionsList());
      const hasUnfinished =
        computed.verificationPendingCount > 0 || computed.verificationInProgressCount > 0;
      const effectiveStatus: ImportVerificationLifecycleStatus = forceInProgress
        ? 'in_progress'
        : computed.verificationStatus;

      const isTerminal =
        isFinalPass &&
        !hasUnfinished &&
        effectiveStatus !== 'pending' &&
        effectiveStatus !== 'in_progress';

      const fields: Record<string, unknown> = {
        verificationTotal: computed.verificationTotal,
        verificationCompletedCount: computed.verificationCompletedCount,
        verificationInProgressCount: computed.verificationInProgressCount,
        verificationPendingCount: computed.verificationPendingCount,
        verificationFailedCount: computed.verificationFailedCount,
        verificationStatus: effectiveStatus,
        summaryCounts: computed.summaryCounts,
        lastHeartbeatAt: now,
        updatedAt: now,
      };
      const fieldPaths = [
        'verificationTotal',
        'verificationCompletedCount',
        'verificationInProgressCount',
        'verificationPendingCount',
        'verificationFailedCount',
        'verificationStatus',
        'summaryCounts',
        'lastHeartbeatAt',
        'updatedAt',
      ];
      if (isTerminal) {
        fields.verificationCompletedAt = now;
        fieldPaths.push('verificationCompletedAt');
      }

      const patchResp = await patchFirestoreDoc('importJobs', job.id, fields, fieldPaths, idToken);
      if (!patchResp.ok) {
        console.error(
          `Import job ${job.id} Firestore progress patch failed (status ${patchResp.status}).`
        );
      }
      return effectiveStatus;
    });
    return jobPatchChain;
  };

  // Decide which questions need verification without re-verifying already valid results
  const queueIds: string[] = [];
  let inFlightSkippedCount = 0;

  for (const qId of targetQuestionIds) {
    if (skipIds.has(qId)) continue;
    const q = subjectQuestionsById.get(qId);
    if (!q || q.archived) continue;

    // Prevent duplicate concurrent verification if another active serverless batch owns this question
    if (isQuestionActivelyLeased(q, startedAtMs)) {
      inFlightSkippedCount += 1;
      continue;
    }

    const expectedHash = computeVerificationInputHash(
      {
        text: q.text,
        formattedHtml: q.formattedHtml,
        questionFormat: q.questionFormat,
        mcqOptions: q.mcqOptions,
        correctOption: q.correctOption,
        unitNumber: q.unitNumber,
        topicId: q.topicId,
        topicTitle: q.topicTitle,
        slo: q.slo,
        cloId: q.cloId,
        cloCode: q.cloCode,
        assessmentLevel: q.assessmentLevel,
        marks: q.marks,
      },
      subject
    );
    const displayed = getDisplayedVerificationStatus(q.verification);
    const sameHash = q.verification?.inputHash === expectedHash;

    if (retryFailedOnly) {
      if (
        displayed === 'verification_failed' ||
        displayed === 'verification_pending' ||
        displayed === 'verification_in_progress' ||
        displayed === 'not_yet_verified' ||
        displayed === 'not_fully_verified' ||
        !sameHash
      ) {
        queueIds.push(qId);
      }
    } else {
      const alreadyDoneForHash =
        sameHash &&
        displayed !== 'verification_pending' &&
        displayed !== 'verification_in_progress' &&
        displayed !== 'not_yet_verified' &&
        displayed !== 'not_fully_verified';
      if (!alreadyDoneForHash) {
        queueIds.push(qId);
      }
    }
  }

  // Nothing left to process in this invocation
  if (queueIds.length === 0) {
    const hasInFlight = inFlightSkippedCount > 0;
    const finalStatus = await persistJobProgress(hasInFlight, !hasInFlight);
    return {
      statusCode: hasInFlight ? 202 : 200,
      body: {
        ok: true,
        started: false,
        alreadyRunning: hasInFlight,
        jobId,
        mode: 'batched',
        verificationStatus: finalStatus,
        processedCount: 0,
        remainingCount: inFlightSkippedCount,
        inFlightSkippedCount,
        attemptedQuestionIds: [],
        hasMore: hasInFlight,
        done: !hasInFlight,
      },
    };
  }

  // Mark job as actively running before processing this batch
  await persistJobProgress(true, false);

  const flatTopics: CurriculumTopicInput[] = subject.units.flatMap((u) =>
    u.topics.map((t) => ({
      id: t.id,
      unitNumber: u.unitNumber,
      sessionCode: t.sessionCode,
      title: t.title,
      slo: t.slo,
    }))
  );
  const subjectPayload: VerifyQuestionBody['subject'] = {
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
  };

  const batchIds = queueIds.slice(0, maxBatchQuestions);
  const attemptedQuestionIds: string[] = [];
  let cursor = 0;

  const verifyOneQuestion = async (qId: string): Promise<void> => {
    const q = subjectQuestionsById.get(qId);
    if (!q || q.archived) return;

    const inputHash = computeVerificationInputHash(
      {
        text: q.text,
        formattedHtml: q.formattedHtml,
        questionFormat: q.questionFormat,
        mcqOptions: q.mcqOptions,
        correctOption: q.correctOption,
        unitNumber: q.unitNumber,
        topicId: q.topicId,
        topicTitle: q.topicTitle,
        slo: q.slo,
        cloId: q.cloId,
        cloCode: q.cloCode,
        assessmentLevel: q.assessmentLevel,
        marks: q.marks,
      },
      subject
    );
    const vJobId = buildVerificationJobId(q.id, inputHash);
    const curriculumRef = buildVerificationCurriculumRef(
      {
        unitNumber: q.unitNumber,
        topicId: q.topicId,
        cloId: q.cloId,
        cloCode: q.cloCode,
        assessmentLevel: q.assessmentLevel,
      },
      subject
    );

    // 1. Mark question Verification in Progress in Firestore
    const inProgressVer = buildInProgressVerification({
      inputHash,
      jobId: vJobId,
      curriculumRef,
      priorVerification: q.verification,
      supersededByAction: 'reverified',
    });
    const startIso = new Date().toISOString();
    const updatedInProgress: QuestionRecord = {
      ...q,
      verification: inProgressVer,
      updatedAt: startIso,
    };
    subjectQuestionsById.set(q.id, updatedInProgress);
    await patchFirestoreDoc(
      'questions',
      q.id,
      { verification: inProgressVer, updatedAt: startIso },
      ['verification', 'updatedAt'],
      idToken
    );
    await persistJobProgress(true, false);

    // 2. Run Gemini alignment verification with transient retry backoff
    const candidates = selectDuplicateCandidates(
      q.text,
      q.id,
      Array.from(subjectQuestionsById.values())
    );
    const evalBody: VerifyQuestionBody = {
      question: {
        id: q.id,
        text: q.text,
        formattedHtml: q.formattedHtml,
        marks: q.marks,
        questionFormat: q.questionFormat,
        mcqOptions: q.questionFormat === 'mcq' ? q.mcqOptions : undefined,
        correctOption: q.questionFormat === 'mcq' ? q.correctOption ?? null : undefined,
        unitNumber: q.unitNumber,
        topicId: q.topicId,
        topicTitle: q.topicTitle,
        slo: q.slo,
        cloId: q.cloId,
        cloCode: q.cloCode,
        assessmentLevel: q.assessmentLevel,
      },
      subject: subjectPayload,
      candidateQuestions: candidates,
    };

    let outcome: QuestionEvalOutcome | null = null;
    const retryDelaysMs = [0, 800, 1800];
    for (let attempt = 0; attempt < retryDelaysMs.length; attempt++) {
      if (retryDelaysMs[attempt] > 0) {
        // Respect time budget before sleeping for a retry
        if (Date.now() - startedAtMs + retryDelaysMs[attempt] > timeBudgetMs) {
          break;
        }
        await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
      }
      outcome = await evaluateQuestionWithGemini(evalBody);
      if (outcome.available || !outcome.transient) {
        break;
      }
    }

    // 3. Persist final question verification result (never delete question on failure)
    let finalVerification: QuestionVerificationRecord;
    if (outcome && outcome.available) {
      const preservedDecision =
        q.verification?.inputHash === inputHash ? q.verification.facultyDecision ?? null : null;
      finalVerification = reconcileVerificationRecord({
        ...outcome.result,
        inputHash,
        jobId: vJobId,
        jobStatus: 'completed',
        curriculumRef,
        checkedAt: new Date().toISOString(),
        modelName: outcome.modelName,
        isAiAssessment: true,
        facultyDecision: preservedDecision,
        history: inProgressVer.history,
      });
    } else {
      finalVerification = buildUnavailableVerification(
        inputHash,
        outcome?.reason ||
          'Verification service did not respond. Please retry failed verification.',
        {
          jobId: vJobId,
          curriculumRef,
          history: inProgressVer.history,
        }
      );
    }

    const doneIso = new Date().toISOString();
    const updatedDone: QuestionRecord = {
      ...q,
      verification: finalVerification,
      updatedAt: doneIso,
    };
    subjectQuestionsById.set(q.id, updatedDone);
    const writeResp = await patchFirestoreDoc(
      'questions',
      q.id,
      { verification: finalVerification, updatedAt: doneIso },
      ['verification', 'updatedAt'],
      idToken
    );
    if (!writeResp.ok) {
      console.error(
        `Import job ${job.id} question ${q.id} verification write failed (status ${writeResp.status}).`
      );
    }

    attemptedQuestionIds.push(q.id);
    await persistJobProgress(true, false);
  };

  const workerCount = Math.min(BATCH_CONCURRENCY, batchIds.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < batchIds.length) {
      // Stop starting new questions once our serverless time budget is reached
      if (attemptedQuestionIds.length > 0 && Date.now() - startedAtMs >= timeBudgetMs) {
        break;
      }
      const idx = cursor++;
      const qId = batchIds[idx];
      if (!qId) continue;
      try {
        await verifyOneQuestion(qId);
      } catch (err) {
        console.error(
          `Import job ${job.id} verification error on question ${qId}:`,
          err instanceof Error ? err.message : 'Unknown error'
        );
      }
    }
  });

  await Promise.all(workers);

  const attemptedSet = new Set(attemptedQuestionIds);
  const unattemptedInQueue = queueIds.filter((id) => !attemptedSet.has(id)).length;
  const remainingCount = unattemptedInQueue + inFlightSkippedCount;
  const hasMore = remainingCount > 0;

  // Never mark a job completed while questions remain unverified
  const finalStatus = await persistJobProgress(hasMore, !hasMore);

  return {
    statusCode: hasMore ? 202 : 200,
    body: {
      ok: true,
      started: true,
      jobId,
      mode: 'batched',
      verificationStatus: finalStatus,
      processedCount: attemptedQuestionIds.length,
      remainingCount,
      inFlightSkippedCount,
      attemptedQuestionIds,
      hasMore,
      done: !hasMore,
    },
  };
}
