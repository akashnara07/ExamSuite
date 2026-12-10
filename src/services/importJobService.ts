import type {
  AuthUser,
  ImportJobRecord,
  ImportVerificationLifecycleStatus,
  QuestionRecord,
  Subject,
} from '../types/exam';
import {
  buildInProgressVerification,
  buildUnavailableVerification,
  buildVerificationCurriculumRef,
  buildVerificationJobId,
  computeImportJobProgressFromQuestions,
  computeVerificationInputHash,
  getDisplayedVerificationStatus,
  reconcileVerificationRecord,
  verifyQuestionAlignment,
} from './alignmentService';
import { examRepository } from './db';
import { auth } from './firebase';
import { isCloudSyncEnabled, syncEngine } from './syncEngine';

const activeLocalImportJobWorkers = new Map<string, Promise<void>>();
const activeServerBatchCoordinators = new Map<string, Promise<void>>();

export const IMPORT_CONFIRMATION_MESSAGE =
  'Questions imported successfully. Smart Question Alignment Checker is now verifying your questions in the background. You can continue using ExamSuite and return to Import Activity to view progress.';

export function isImportJobVerificationActive(
  job: Pick<ImportJobRecord, 'verificationStatus'>
): boolean {
  return job.verificationStatus === 'pending' || job.verificationStatus === 'in_progress';
}

export function isImportJobActive(
  job: Pick<ImportJobRecord, 'importStatus' | 'verificationStatus'>
): boolean {
  return (
    job.importStatus === 'uploading' ||
    job.importStatus === 'validating' ||
    job.importStatus === 'importing' ||
    isImportJobVerificationActive(job)
  );
}

export function isImportJobStale(job: ImportJobRecord, staleAfterMs = 45_000): boolean {
  if (!isImportJobVerificationActive(job)) return false;
  const stamp = job.lastHeartbeatAt || job.updatedAt || job.createdAt;
  const parsed = Date.parse(stamp);
  if (!Number.isFinite(parsed)) return true;
  return Date.now() - parsed >= staleAfterMs;
}

export interface ServerImportBatchResponse {
  ok: boolean;
  httpStatus?: number;
  started?: boolean;
  alreadyRunning?: boolean;
  mode?: 'batched';
  verificationStatus?: ImportVerificationLifecycleStatus;
  processedCount?: number;
  remainingCount?: number;
  inFlightSkippedCount?: number;
  attemptedQuestionIds?: string[];
  hasMore?: boolean;
  done?: boolean;
  error?: string;
}

/**
 * Invokes a single durable, time-budgeted server verification batch via `/api/import-jobs/:jobId/*`.
 * Works identically on Vercel Node.js serverless functions and the local Express server.
 */
export async function triggerServerImportJobVerification(params: {
  jobId: string;
  subject: Subject;
  mode: 'start' | 'retry';
  skipQuestionIds?: string[];
}): Promise<ServerImportBatchResponse> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    return { ok: false, error: 'Firebase session unavailable for server verification.' };
  }
  try {
    const idToken = await currentUser.getIdToken();
    const endpoint =
      params.mode === 'retry'
        ? `/api/import-jobs/${encodeURIComponent(params.jobId)}/retry-failed`
        : `/api/import-jobs/${encodeURIComponent(params.jobId)}/start-verification`;
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        subject: params.subject,
        ...(params.skipQuestionIds && params.skipQuestionIds.length > 0
          ? { skipQuestionIds: params.skipQuestionIds }
          : {}),
      }),
    });
    const data = (await resp.json().catch(() => ({}))) as Partial<ServerImportBatchResponse>;
    if (!resp.ok || !data.ok) {
      return {
        ok: false,
        httpStatus: resp.status,
        error: data.error || `Background verification endpoint returned status ${resp.status}.`,
      };
    }
    return {
      ok: true,
      httpStatus: resp.status,
      started: Boolean(data.started),
      alreadyRunning: Boolean(data.alreadyRunning),
      mode: data.mode,
      verificationStatus: data.verificationStatus,
      processedCount: typeof data.processedCount === 'number' ? data.processedCount : 0,
      remainingCount: typeof data.remainingCount === 'number' ? data.remainingCount : 0,
      inFlightSkippedCount:
        typeof data.inFlightSkippedCount === 'number' ? data.inFlightSkippedCount : 0,
      attemptedQuestionIds: Array.isArray(data.attemptedQuestionIds)
        ? data.attemptedQuestionIds
        : [],
      hasMore: Boolean(data.hasMore),
      done: Boolean(data.done),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach background verification server.',
    };
  }
}

/**
 * App-root durable batch coordinator for Vercel serverless functions.
 * Runs outside any individual page component so faculty can navigate across ExamSuite while
 * bounded server batches verify questions and persist every result durably to Firestore.
 * If interrupted (e.g., browser closed), Firestore holds the exact remaining state and the next
 * session automatically resumes from remaining unverified questions.
 */
function runServerBatchedImportVerification(params: {
  job: ImportJobRecord;
  subject: Subject;
  user: AuthUser;
  mode: 'start' | 'retry';
  onProgressTick: () => Promise<void>;
}): Promise<void> {
  const { job, subject, user, mode, onProgressTick } = params;
  const existing = activeServerBatchCoordinators.get(job.id);
  if (existing) {
    return existing;
  }

  const coordinator = (async () => {
    const attemptedIds = new Set<string>();
    const totalQuestions = Math.max(1, Array.isArray(job.questionIds) ? job.questionIds.length : 1);
    const maxBatches = totalQuestions + 10;
    let consecutiveInFlightWaits = 0;

    for (let batchIdx = 0; batchIdx < maxBatches; batchIdx++) {
      // Stop cleanly if user signed out or went offline
      if (!auth.currentUser || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        break;
      }

      const resp = await triggerServerImportJobVerification({
        jobId: job.id,
        subject,
        mode,
        skipQuestionIds: mode === 'retry' && attemptedIds.size > 0 ? Array.from(attemptedIds) : undefined,
      });

      if (!resp.ok) {
        // On auth errors (401/403) or missing job (404), do not fall back or spam retries
        if (resp.httpStatus === 401 || resp.httpStatus === 403 || resp.httpStatus === 404) {
          break;
        }
        // If the first server batch endpoint is unreachable, fall back to the app-root local worker
        if (batchIdx === 0) {
          await runAppBackgroundImportVerification({
            job,
            subject,
            user,
            retryFailedOnly: mode === 'retry',
            onProgressTick,
          });
        }
        break;
      }

      if (resp.attemptedQuestionIds) {
        for (const id of resp.attemptedQuestionIds) {
          attemptedIds.add(id);
        }
      }

      await onProgressTick();

      if (resp.done || !resp.hasMore) {
        break;
      }

      // If another serverless invocation holds short-lived leases on remaining questions, wait briefly
      if ((resp.processedCount ?? 0) === 0 && (resp.inFlightSkippedCount ?? 0) > 0) {
        consecutiveInFlightWaits += 1;
        if (consecutiveInFlightWaits > 12) {
          break;
        }
        await new Promise((r) => setTimeout(r, 3000));
      } else {
        consecutiveInFlightWaits = 0;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  })().finally(() => {
    activeServerBatchCoordinators.delete(job.id);
  });

  activeServerBatchCoordinators.set(job.id, coordinator);
  return coordinator;
}

/**
 * App-root fallback background verification worker for offline / local development sessions or
 * when the `/api/import-jobs/*` route cannot be reached. Runs at the application root so
 * navigating away from the Excel Import page never cancels verification.
 */
export async function runAppBackgroundImportVerification(params: {
  job: ImportJobRecord;
  subject: Subject;
  user: AuthUser;
  retryFailedOnly: boolean;
  onProgressTick: () => Promise<void>;
}): Promise<void> {
  const { job, subject, user, retryFailedOnly, onProgressTick } = params;
  if (activeLocalImportJobWorkers.has(job.id)) {
    return activeLocalImportJobWorkers.get(job.id)!;
  }

  const worker = (async () => {
    const allQuestions = await examRepository.listQuestions();
    const byId = new Map<string, QuestionRecord>(allQuestions.map((q) => [q.id, q]));
    const targetIds = Array.isArray(job.questionIds) ? job.questionIds : [];

    const getJobQuestions = (): QuestionRecord[] =>
      targetIds.map((id) => byId.get(id)).filter((q): q is QuestionRecord => Boolean(q));

    const persistJob = async (forceInProgress = false, isFinal = false) => {
      const latestJob = (await examRepository.getImportJob(job.id)) || job;
      const computed = computeImportJobProgressFromQuestions(latestJob, getJobQuestions());
      const now = new Date().toISOString();
      const hasUnfinished =
        computed.verificationPendingCount > 0 || computed.verificationInProgressCount > 0;
      const effectiveStatus =
        forceInProgress && hasUnfinished ? 'in_progress' : computed.verificationStatus;
      const isTerminal =
        isFinal &&
        !hasUnfinished &&
        effectiveStatus !== 'pending' &&
        effectiveStatus !== 'in_progress';

      const nextJob: ImportJobRecord = {
        ...latestJob,
        verificationTotal: computed.verificationTotal,
        verificationCompletedCount: computed.verificationCompletedCount,
        verificationInProgressCount: computed.verificationInProgressCount,
        verificationPendingCount: computed.verificationPendingCount,
        verificationFailedCount: computed.verificationFailedCount,
        verificationStatus: effectiveStatus,
        summaryCounts: computed.summaryCounts,
        lastHeartbeatAt: now,
        updatedAt: now,
        verificationCompletedAt: isTerminal ? now : latestJob.verificationCompletedAt ?? null,
      };
      await syncEngine.saveImportJobWithSync(nextJob, user);
      await onProgressTick();
    };

    const queueIds: string[] = [];
    for (const qId of targetIds) {
      const q = byId.get(qId);
      if (!q || q.archived) continue;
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
          displayed === 'not_yet_verified' ||
          displayed === 'not_fully_verified' ||
          !sameHash
        ) {
          queueIds.push(qId);
        }
      } else {
        const alreadyDone =
          sameHash &&
          displayed !== 'verification_pending' &&
          displayed !== 'verification_in_progress' &&
          displayed !== 'not_yet_verified' &&
          displayed !== 'not_fully_verified';
        if (!alreadyDone) {
          queueIds.push(qId);
        }
      }
    }

    if (queueIds.length === 0) {
      await persistJob(false, true);
      return;
    }

    await persistJob(true, false);

    let cursor = 0;
    const processOne = async (qId: string) => {
      const q = byId.get(qId);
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

      const inProg = buildInProgressVerification({
        inputHash,
        jobId: vJobId,
        curriculumRef,
        priorVerification: q.verification,
        supersededByAction: 'reverified',
      });
      const updatedInProg = await syncEngine.saveQuestionWithSync(
        { ...q, verification: inProg, updatedAt: new Date().toISOString() },
        user
      );
      byId.set(q.id, updatedInProg);
      await persistJob(true, false);

      try {
        const subjectQuestions = Array.from(byId.values()).filter(
          (item) => item.subjectId === subject.id && !item.archived
        );
        const verified = await verifyQuestionAlignment(
          {
            id: q.id,
            text: q.text,
            formattedHtml: q.formattedHtml,
            marks: q.marks,
            questionFormat: q.questionFormat,
            mcqOptions: q.mcqOptions,
            correctOption: q.correctOption,
            questionType: q.questionType,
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
          subjectQuestions,
          { forceRefresh: retryFailedOnly, supersededByAction: 'reverified' }
        );
        const finalVer = reconcileVerificationRecord(verified);
        const savedFinal = await syncEngine.saveQuestionWithSync(
          { ...updatedInProg, verification: finalVer, updatedAt: new Date().toISOString() },
          user
        );
        byId.set(q.id, savedFinal);
      } catch {
        const failedVer = buildUnavailableVerification(
          inputHash,
          'Verification failed unexpectedly. Please retry failed verification.',
          { jobId: vJobId, curriculumRef }
        );
        const savedFailed = await syncEngine.saveQuestionWithSync(
          { ...updatedInProg, verification: failedVer, updatedAt: new Date().toISOString() },
          user
        );
        byId.set(q.id, savedFailed);
      }

      await persistJob(false, false);
    };

    const workers = Array.from({ length: Math.min(2, queueIds.length) }, async () => {
      while (cursor < queueIds.length) {
        const idx = cursor++;
        const qId = queueIds[idx];
        if (qId) await processOne(qId);
      }
    });

    await Promise.all(workers);
    await persistJob(false, true);
  })().finally(() => {
    activeLocalImportJobWorkers.delete(job.id);
  });

  activeLocalImportJobWorkers.set(job.id, worker);
  return worker;
}

/**
 * Starts or retries background verification for an ImportJob without blocking the calling screen:
 * - For Firebase-authenticated users: dispatches the app-root durable server batch coordinator
 *   calling `/api/import-jobs/:jobId/start-verification` or `/retry-failed` in bounded batches.
 * - For offline / local development sessions: runs the app-root background worker directly.
 */
export async function dispatchImportJobVerification(params: {
  job: ImportJobRecord;
  subject: Subject;
  user: AuthUser;
  mode: 'start' | 'retry';
  onProgressTick: () => Promise<void>;
}): Promise<{ dispatchedVia: 'server' | 'local'; alreadyRunning?: boolean; error?: string }> {
  const { job, subject, user, mode, onProgressTick } = params;
  if (isCloudSyncEnabled(user) && (typeof navigator === 'undefined' || navigator.onLine)) {
    const alreadyRunning = activeServerBatchCoordinators.has(job.id);
    if (!alreadyRunning) {
      void runServerBatchedImportVerification({
        job,
        subject,
        user,
        mode,
        onProgressTick,
      });
    }
    return { dispatchedVia: 'server', alreadyRunning };
  }

  const alreadyRunning = activeLocalImportJobWorkers.has(job.id);
  if (!alreadyRunning) {
    void runAppBackgroundImportVerification({
      job,
      subject,
      user,
      retryFailedOnly: mode === 'retry',
      onProgressTick,
    });
  }
  return { dispatchedVia: 'local', alreadyRunning };
}
