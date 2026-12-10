import type {
  AuthUser,
  ImportJobRecord,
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

export const IMPORT_CONFIRMATION_MESSAGE =
  'Questions imported successfully. Smart Question Alignment Checker is now verifying your questions in the background. You can continue using ExamSuite and return to Import Activity to view progress.';

export function isImportJobVerificationActive(job: Pick<ImportJobRecord, 'verificationStatus'>): boolean {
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

/**
 * Triggers the persistent server-side background verification worker via Express + Firestore REST API.
 * Continues independently even if the user navigates away, refreshes, or closes the browser tab.
 */
export async function triggerServerImportJobVerification(params: {
  jobId: string;
  subject: Subject;
  mode: 'start' | 'retry';
}): Promise<{ ok: boolean; started?: boolean; alreadyRunning?: boolean; error?: string }> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    return { ok: false, error: 'Firebase session unavailable for server worker.' };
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
      body: JSON.stringify({ subject: params.subject }),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      started?: boolean;
      alreadyRunning?: boolean;
      error?: string;
    };
    if (!resp.ok || !data.ok) {
      return {
        ok: false,
        error: data.error || `Background verification endpoint returned status ${resp.status}.`,
      };
    }
    return {
      ok: true,
      started: Boolean(data.started),
      alreadyRunning: Boolean(data.alreadyRunning),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach background verification server.',
    };
  }
}

/**
 * App-root fallback background verification worker for Pilot (local-only) sessions or
 * when the Firebase server REST route cannot be reached. Runs at the application root so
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
      const effectiveStatus =
        forceInProgress &&
        (computed.verificationPendingCount > 0 || computed.verificationInProgressCount > 0)
          ? 'in_progress'
          : computed.verificationStatus;
      const isTerminal =
        isFinal && effectiveStatus !== 'pending' && effectiveStatus !== 'in_progress';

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
 * Starts or retries background verification for an ImportJob:
 * - For Firebase-authenticated users: triggers the persistent Express + Firestore REST server worker
 *   (independent of the browser tab), falling back to the app-root worker only if unreachable.
 * - For local Pilot users: runs the decoupled app-root background worker directly.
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
    const serverResp = await triggerServerImportJobVerification({
      jobId: job.id,
      subject,
      mode,
    });
    if (serverResp.ok) {
      return { dispatchedVia: 'server', alreadyRunning: serverResp.alreadyRunning };
    }
  }

  void runAppBackgroundImportVerification({
    job,
    subject,
    user,
    retryFailedOnly: mode === 'retry',
    onProgressTick,
  });
  return { dispatchedVia: 'local' };
}
