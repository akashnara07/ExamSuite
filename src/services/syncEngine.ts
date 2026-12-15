import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  startAfter,
  where,
  writeBatch,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import type {
  AcademicYearRecord,
  AllocationDraft,
  AllocationDraftEntry,
  AllocationHistoryEntry,
  AllocationHistoryRecord,
  AuthUser,
  CurriculumBatch,
  CurriculumSubjectMapping,
  DraftPaper,
  FacultyProfile,
  ImportJobRecord,
  InstitutionalSettings,
  PendingSyncMutation,
  QuestionRecord,
  SessionalType,
  Subject,
  SubjectActivation,
  SubjectAllocation,
  SubmittedPaper,
  SyncState,
} from '../types/exam';
import {
  buildAllocationContextKey,
  buildAllocationDocId,
  buildAllocationHistoryId,
  buildDeterministicFacultyUid,
  classifyAllocationRecordEligibility,
  classifyAllocationSubjectEligibility,
  facultyIdKey,
  formatFacultyDisplayWithId,
  getPublishedAllocationsForContext,
  hasActivePublishedAllocationForSubject,
  isPublishedActiveAllocation,
  normalizeFacultyId,
  normalizeFacultyProfileRecord,
  validateAllocationForPublish,
  type ResolvedAllocationContext,
} from './allocationLogic';
import {
  recalculateStoredDraftVerifications,
  recalculateStoredQuestionVerifications,
  reconcileVerificationRecord,
} from './alignmentService';
import {
  buildFacultyRegistrationIndexSyncPreview,
  type FacultyRegistrationIndexSyncPreview,
} from './facultyIdentity';
import { fetchAllFacultyProfilesFromServer } from './facultyAccountGovernance';
import { examRepository, generateId } from './db';
import {
  ACTIVE_FIREBASE_PROJECT_ID,
  ACTIVE_FIRESTORE_DATABASE_ID,
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  stripUndefined,
} from './firebase';
import {
  buildAllocationImportPreview,
  EXPECTED_IMPORT_FILES,
  loadStagedImportFilesFromPublic,
  prepareAllInstitutionalAllocationsForPersistence,
  validateAllocationPayloadAgainstRules,
} from './institutionalImport';
import {
  detectPracticalOrNonTheorySubject,
  sanitizeCurriculumBatchForFirestore,
  sanitizeSubjectForFirestore,
  type PracticalCurriculumAuditItem,
} from './curriculumReconciliation';
import {
  isSubjectActiveForExamContext,
  sanitizeSubjectActivationForFirestore,
} from './subjectRegistry';
import {
  sanitizeAcademicYearForFirestore,
  sortAcademicYearsNewestFirst,
} from './academicYearRegistry';

export interface CurriculumServerLoadResult {
  subjects: Subject[];
  batches: CurriculumBatch[];
  syncedAt: string;
  projectId: string;
  databaseId: string;
}

export interface SubjectRegistryServerLoadResult {
  subjects: Subject[];
  subjectActivations: SubjectActivation[];
  syncedAt: string;
  projectId: string;
  databaseId: string;
}

export interface BulkSubjectActivationFailure {
  activationId: string;
  subjectId: string;
  subjectCode: string;
  error: string;
}

export interface BulkSubjectActivationResult {
  projectId: string;
  databaseId: string;
  requestedCount: number;
  savedCount: number;
  failedWrites: BulkSubjectActivationFailure[];
  serverReadbackConfirmedCount: number;
  serverReadbackMismatchedIds: string[];
  refreshedActivations: SubjectActivation[];
  verifiedAt: string;
}

export interface ConsolidatedCurriculumSaveFailure {
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  error: string;
}

export interface ConsolidatedCurriculumSaveResult {
  projectId: string;
  databaseId: string;
  savedCount: number;
  failedWrites: ConsolidatedCurriculumSaveFailure[];
  batchSaved: boolean;
  batchError: string | null;
  serverReadbackConfirmedCount: number;
  serverReadbackMissingIds: string[];
  serverTotalSubjects: number;
  refreshedSubjects: Subject[];
  refreshedBatches: CurriculumBatch[];
  verifiedAt: string;
}

export interface PracticalCurriculumCleanupResult {
  deletedSubjectIds: string[];
  deletedSubjectCodes: string[];
  deletedMappingIds: string[];
  failedDeletions: { subjectId: string; subjectCode: string; error: string }[];
  remainingPracticalOnServer: number;
  refreshedSubjects: Subject[];
  verifiedAt: string;
}

export interface DraftConflictPayload {
  draftId: string;
  localDraft: DraftPaper;
  remoteDraft: DraftPaper;
  localBaseRevision: number;
}

export interface DraftSyncOutcome {
  state: SyncState;
  draft: DraftPaper;
  conflict?: DraftConflictPayload;
  error?: string;
}

export function sanitizeFirestoreIdSegment(raw: string): string {
  return (
    raw
      .trim()
      .replace(/[^A-Za-z0-9_.-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32) || 'default'
  );
}

/**
 * Deterministic ID tying an active draft & all submitted versions (v1, v2, ...) to one
 * examination context across devices.
 */
export function buildExamContextId(
  subjectId: string,
  batch: string | undefined,
  sessional: SessionalType,
  ownerKey: string
): string {
  const s = sanitizeFirestoreIdSegment(subjectId);
  const b = sanitizeFirestoreIdSegment(batch || 'regular');
  const sess = sanitizeFirestoreIdSegment(sessional);
  const o = sanitizeFirestoreIdSegment(ownerKey);
  return `ctx_${s}_${b}_${sess}_${o}`.slice(0, 120);
}

export function buildDraftDocId(
  subjectId: string,
  batch: string | undefined,
  sessional: SessionalType,
  ownerKey: string
): string {
  const s = sanitizeFirestoreIdSegment(subjectId);
  const b = sanitizeFirestoreIdSegment(batch || 'regular');
  const sess = sanitizeFirestoreIdSegment(sessional);
  const o = sanitizeFirestoreIdSegment(ownerKey);
  return `draft_${s}_${b}_${sess}_${o}`.slice(0, 120);
}

export function isCloudSyncEnabled(user: AuthUser | null): boolean {
  return Boolean(user && user.authProvider === 'firebase' && auth.currentUser?.uid);
}

function isOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}

function getFirestoreErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    return String((err as { code?: unknown }).code || 'unknown');
  }
  return 'unknown';
}

function isPermissionDeniedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = getFirestoreErrorCode(err);
  const message =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    code === 'permission-denied' ||
    code === 'firestore/permission-denied' ||
    message.includes('missing or insufficient permissions') ||
    message.includes('permission-denied')
  );
}

interface FirestoreTokenDiagnostic {
  refreshed: boolean;
  hasCurrentUser: boolean;
  uid: string | null;
  email: string | null;
  userEmailVerified: boolean;
  emailVerifiedClaim: boolean;
  emailMatchesBootstrap: boolean;
  databaseId: string;
  projectId: string;
}

export function getRuntimeFirestoreBinding(): { projectId: string; databaseId: string } {
  const internal = db as unknown as {
    _databaseId?: { projectId?: string; database?: string };
  };
  return {
    projectId: internal._databaseId?.projectId || ACTIVE_FIREBASE_PROJECT_ID,
    databaseId: internal._databaseId?.database || ACTIVE_FIRESTORE_DATABASE_ID,
  };
}

async function refreshIdTokenForFirestoreWrite(): Promise<FirestoreTokenDiagnostic> {
  const binding = getRuntimeFirestoreBinding();
  const currentUser = auth.currentUser;
  if (!currentUser) {
    return {
      refreshed: false,
      hasCurrentUser: false,
      uid: null,
      email: null,
      userEmailVerified: false,
      emailVerifiedClaim: false,
      emailMatchesBootstrap: false,
      databaseId: binding.databaseId,
      projectId: binding.projectId,
    };
  }
  try {
    await currentUser.reload().catch(() => undefined);
    const tokenResult = await currentUser.getIdTokenResult(true);
    const claimEmail =
      typeof tokenResult.claims.email === 'string'
        ? tokenResult.claims.email.trim().toLowerCase()
        : (currentUser.email || '').trim().toLowerCase();
    return {
      refreshed: true,
      hasCurrentUser: true,
      uid: currentUser.uid,
      email: claimEmail || null,
      userEmailVerified: Boolean(currentUser.emailVerified),
      emailVerifiedClaim: tokenResult.claims.email_verified === true,
      emailMatchesBootstrap: claimEmail === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase(),
      databaseId: binding.databaseId,
      projectId: binding.projectId,
    };
  } catch {
    const fallbackEmail = (currentUser.email || '').trim().toLowerCase();
    return {
      refreshed: false,
      hasCurrentUser: true,
      uid: currentUser.uid,
      email: fallbackEmail || null,
      userEmailVerified: Boolean(currentUser.emailVerified),
      emailVerifiedClaim: false,
      emailMatchesBootstrap: fallbackEmail === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase(),
      databaseId: binding.databaseId,
      projectId: binding.projectId,
    };
  }
}

function formatFirestoreWriteError(
  err: unknown,
  path: string,
  tokenState?: FirestoreTokenDiagnostic
): string {
  const code = getFirestoreErrorCode(err);
  const baseMessage = err instanceof Error ? err.message : String(err || 'Firestore write failed.');
  const binding = getRuntimeFirestoreBinding();
  if (!isPermissionDeniedError(err)) {
    return `[${code}] (${path}): ${baseMessage}`;
  }
  const hints: string[] = [];
  if (tokenState) {
    if (!tokenState.hasCurrentUser) {
      hints.push('No active Firebase Auth session');
    } else {
      hints.push(
        `uid=${tokenState.uid || 'none'}, email=${tokenState.email || 'none'}, email_verified=${tokenState.emailVerifiedClaim}, bootstrapMatch=${tokenState.emailMatchesBootstrap}`
      );
      if (!tokenState.emailVerifiedClaim) {
        hints.push('ID token email_verified claim is false — sign out and sign in again');
      }
    }
  }
  const hintSuffix = hints.length > 0 ? ` — ${hints.join('; ')}` : '';
  return `[${code}] (${path}, project=${binding.projectId}, db=${binding.databaseId}): ${baseMessage}${hintSuffix}`;
}

async function executeWithPermissionRetry<T>(
  operation: () => Promise<T>,
  contextPath: string
): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    if (!isPermissionDeniedError(err) || !auth.currentUser) {
      throw err;
    }
    const tokenState = await refreshIdTokenForFirestoreWrite();
    if (!tokenState.refreshed) {
      throw err;
    }
    try {
      return await operation();
    } catch (retryErr) {
      if (isPermissionDeniedError(retryErr)) {
        console.warn('[ExamSuite Firestore]', {
          stage: 'write_permission_denied',
          code: getFirestoreErrorCode(retryErr),
          path: contextPath,
          projectId: tokenState.projectId,
          databaseId: tokenState.databaseId,
          hasCurrentUser: tokenState.hasCurrentUser,
          emailVerifiedClaim: tokenState.emailVerifiedClaim,
          emailMatchesBootstrap: tokenState.emailMatchesBootstrap,
        });
      }
      throw retryErr;
    }
  }
}

const VALID_ALLOCATION_STATUSES = new Set([
  'published',
  'revoked',
  'imported',
  'draft',
  'not_allocated',
]);
const VALID_MATCH_STATUSES = new Set([
  'matched_by_exact_email',
  'review_no_exact_email_match',
  'not_allocated',
  'admin_resolved',
]);

function clampOptionalString(
  value: unknown,
  maxLen: number,
  preserveNull = false
): string | null | undefined {
  if (value === null) return preserveNull ? null : undefined;
  if (typeof value !== 'string') return undefined;
  return value.slice(0, maxLen);
}

/**
 * Strictly sanitizes a `SubjectAllocation` payload so it is guaranteed to match every
 * allowlist key, type, range, and enum constraint in `firestore.rules` (`isValidAllocation`).
 * Strips any legacy/unexpected keys that would otherwise trigger `hasOnly(...)` permission denials.
 */
export function sanitizeAllocationForFirestore(rec: SubjectAllocation): SubjectAllocation {
  const nowIso = new Date().toISOString().slice(0, 64);
  const rawId = typeof rec.id === 'string' ? rec.id.trim() : '';
  const safeId =
    rawId.length >= 1 && rawId.length <= 128 && /^[A-Za-z0-9_.-]+$/.test(rawId)
      ? rawId
      : `alloc_${sanitizeFirestoreIdSegment(rec.subjectCode || 'item')}`.slice(0, 128);

  const approved = rec.approved === true;
  let allocationStatus =
    typeof rec.allocationStatus === 'string' && VALID_ALLOCATION_STATUSES.has(rec.allocationStatus)
      ? rec.allocationStatus
      : undefined;
  if (!approved && allocationStatus === 'published') {
    allocationStatus = 'draft';
  }
  if (approved && allocationStatus && allocationStatus !== 'published') {
    allocationStatus = 'published';
  }

  const safeYear =
    typeof rec.year === 'number' && Number.isInteger(rec.year) && rec.year >= 1 && rec.year <= 8
      ? rec.year
      : undefined;
  const safeSemester =
    typeof rec.semester === 'number' &&
    Number.isInteger(rec.semester) &&
    rec.semester >= 1 &&
    rec.semester <= 16
      ? rec.semester
      : undefined;
  const safeCredits =
    typeof rec.credits === 'number' &&
    Number.isFinite(rec.credits) &&
    rec.credits >= 0 &&
    rec.credits <= 12
      ? rec.credits
      : undefined;
  const safePublishedVersion =
    typeof rec.publishedVersion === 'number' &&
    Number.isInteger(rec.publishedVersion) &&
    rec.publishedVersion >= 1 &&
    rec.publishedVersion <= 1000
      ? rec.publishedVersion
      : undefined;

  const safeImportSource =
    rec.importSource === 'manual' || rec.importSource === 'institutional_import'
      ? rec.importSource
      : undefined;
  const safeMatchStatus =
    typeof rec.matchStatus === 'string' && VALID_MATCH_STATUSES.has(rec.matchStatus)
      ? rec.matchStatus
      : undefined;
  const safeCurriculumMappingStatus =
    rec.curriculumMappingStatus === 'matched' ||
    rec.curriculumMappingStatus === 'requires_curriculum_mapping'
      ? rec.curriculumMappingStatus
      : undefined;
  const safeAcademicContextStatus =
    rec.academicContextStatus === 'verified' ||
    rec.academicContextStatus === 'requires_admin_confirmation'
      ? rec.academicContextStatus
      : undefined;

  const safeUpdatedAt =
    typeof rec.updatedAt === 'string' && rec.updatedAt.trim().length > 0
      ? rec.updatedAt.trim().slice(0, 64)
      : nowIso;
  const safeSubjectCode =
    typeof rec.subjectCode === 'string' && rec.subjectCode.trim().length > 0
      ? rec.subjectCode.trim().slice(0, 40)
      : 'SUBJECT';

  const sanitized: SubjectAllocation = {
    id: safeId,
    contextKey: clampOptionalString(rec.contextKey, 128) ?? undefined,
    programme: clampOptionalString(rec.programme, 120) ?? undefined,
    regulation: clampOptionalString(rec.regulation, 120) ?? undefined,
    year: safeYear,
    semester: safeSemester,
    department: clampOptionalString(rec.department, 160) ?? undefined,
    sourceSheet: clampOptionalString(rec.sourceSheet, 120) ?? undefined,
    facultyProfileId: clampOptionalString(rec.facultyProfileId, 128) ?? undefined,
    facultyCode: clampOptionalString(rec.facultyCode, 40) ?? undefined,
    facultyUid: (typeof rec.facultyUid === 'string' ? rec.facultyUid : '').slice(0, 128),
    facultyEmail: (typeof rec.facultyEmail === 'string' ? rec.facultyEmail : '').slice(0, 254),
    facultyUsername: (typeof rec.facultyUsername === 'string' ? rec.facultyUsername : '').slice(0, 120),
    facultyDisplayName: clampOptionalString(rec.facultyDisplayName, 160) ?? undefined,
    subjectId: (typeof rec.subjectId === 'string' ? rec.subjectId : '').slice(0, 128),
    subjectCode: safeSubjectCode,
    subjectName: clampOptionalString(rec.subjectName, 260) ?? undefined,
    credits: safeCredits,
    batch: (typeof rec.batch === 'string' ? rec.batch : '').slice(0, 64),
    academicYear: (typeof rec.academicYear === 'string' ? rec.academicYear : '').slice(0, 40),
    approved,
    allocationStatus,
    publishedVersion: safePublishedVersion,
    importSource: safeImportSource,
    importRowKey: clampOptionalString(rec.importRowKey, 128) ?? undefined,
    importBatchRef: clampOptionalString(rec.importBatchRef, 128) ?? undefined,
    importedAt: clampOptionalString(rec.importedAt, 64) ?? undefined,
    matchStatus: safeMatchStatus,
    sourceFacultyName: clampOptionalString(rec.sourceFacultyName, 160, true),
    sourceFacultyEmail: clampOptionalString(rec.sourceFacultyEmail, 254, true),
    matchedFacultyIdSource: clampOptionalString(rec.matchedFacultyIdSource, 40, true),
    curriculumMappingStatus: safeCurriculumMappingStatus,
    academicContextStatus: safeAcademicContextStatus,
    createdBy: clampOptionalString(rec.createdBy, 160) ?? undefined,
    createdAt: clampOptionalString(rec.createdAt, 64) ?? undefined,
    updatedBy: clampOptionalString(rec.updatedBy, 160) ?? undefined,
    updatedAt: safeUpdatedAt,
    publishedBy: clampOptionalString(rec.publishedBy, 160) ?? undefined,
    publishedAt: clampOptionalString(rec.publishedAt, 64) ?? undefined,
  };

  return stripUndefined(sanitized);
}

/**
 * Keeps Firestore submission documents well below the 1 MiB limit by omitting large base64 PDF
 * blobs from cloud storage; SubmissionsView regenerates the exact institutional A4 PDF on demand
 * from the immutable frozen paperSnapshot/subjectSnapshot/blueprintSnapshot when opened on another device.
 */
function prepareCloudSubmission(sub: SubmittedPaper): SubmittedPaper {
  const cloudCopy: SubmittedPaper = {
    ...sub,
    pdfDataUrl: sub.pdfDataUrl && sub.pdfDataUrl.length <= 180_000 ? sub.pdfDataUrl : '',
  };
  return stripUndefined(cloudCopy);
}

async function queueMutation(
  col: PendingSyncMutation['collection'],
  docId: string,
  operation: 'upsert' | 'delete',
  payload?: unknown,
  baseRevision?: number,
  lastError?: string
): Promise<void> {
  const mutation: PendingSyncMutation = {
    id: `${col}:${docId}`,
    collection: col,
    docId,
    operation,
    payload,
    baseRevision,
    queuedAt: new Date().toISOString(),
    attempts: 1,
    lastError: lastError ?? null,
  };
  await examRepository.enqueuePendingSync(mutation);
}

export const syncEngine = {
  /**
   * Pulls latest cloud records from Firestore (when authenticated with Firebase) and merges them
   * into IndexedDB without clobbering any locally queued unsynced drafts.
   */
  async pullFromCloud(user: AuthUser): Promise<{
    synced: boolean;
    pendingCount: number;
    error?: string;
  }> {
    if (!isCloudSyncEnabled(user) || !isOnline()) {
      const pending = await examRepository.listPendingSync();
      return { synced: false, pendingCount: pending.length };
    }

    const uid = auth.currentUser!.uid;
    const pendingList = await examRepository.listPendingSync();
    const pendingDraftIds = new Set(
      pendingList.filter((m) => m.collection === 'drafts').map((m) => m.docId)
    );

    try {
      const userEmailLower = (user.email || auth.currentUser?.email || '').trim().toLowerCase();
      const userFacultyCode = normalizeFacultyId(user.facultyCode);

      const [
        academicYearsSnap,
        batchesSnap,
        subjectsSnap,
        subjectActivationsSnap,
        questionsSnap,
        settingsSnap,
        allocationsByUidSnap,
        allocationsByEmailSnap,
        allocationsByCodeSnap,
        draftsSnap,
        submissionsSnap,
        adminFacultyServerResult,
        facultyProfilesSnap,
        ownFacultyProfileByEmailSnap,
        allocationDraftsSnap,
        allocationHistorySnap,
        subjectMappingsSnap,
        importJobsSnap,
      ] = await Promise.all([
        getDocs(query(collection(db, 'academicYears'), limit(100))).catch(() => null),
        getDocs(query(collection(db, 'curriculumBatches'), limit(150))).catch(() => null),
        getDocs(query(collection(db, 'subjects'), limit(500))).catch(() => null),
        getDocs(query(collection(db, 'subjectActivations'), limit(1000))).catch(() => null),
        getDocs(query(collection(db, 'questions'), limit(1000))),
        getDoc(doc(db, 'settings', 'default')),
        user.role === 'admin'
          ? getDocs(query(collection(db, 'allocations'), limit(500)))
          : getDocs(
              query(
                collection(db, 'allocations'),
                where('approved', '==', true),
                where('facultyUid', '==', uid),
                limit(150)
              )
            ),
        user.role === 'faculty' && userEmailLower
          ? getDocs(
              query(
                collection(db, 'allocations'),
                where('approved', '==', true),
                where('facultyEmail', '==', userEmailLower),
                limit(150)
              )
            ).catch(() => null)
          : Promise.resolve(null),
        user.role === 'faculty' && userFacultyCode
          ? getDocs(
              query(
                collection(db, 'allocations'),
                where('approved', '==', true),
                where('facultyCode', '==', userFacultyCode),
                limit(150)
              )
            ).catch(() => null)
          : Promise.resolve(null),
        user.role === 'admin'
          ? getDocs(query(collection(db, 'drafts'), limit(200)))
          : getDocs(query(collection(db, 'drafts'), where('ownerUid', '==', uid), limit(100))),
        user.role === 'admin'
          ? getDocs(query(collection(db, 'submissions'), limit(300)))
          : getDocs(query(collection(db, 'submissions'), where('ownerUid', '==', uid), limit(150))),
        user.role === 'admin'
          ? fetchAllFacultyProfilesFromServer({ pageSize: 250 })
          : Promise.resolve(null),
        user.role === 'admin'
          ? Promise.resolve(null)
          : getDocs(
              query(collection(db, 'facultyProfiles'), where('authUid', '==', uid), limit(5))
            ).catch(() => null),
        user.role === 'faculty' && userEmailLower
          ? Promise.all([
              getDocs(
                query(
                  collection(db, 'facultyProfiles'),
                  where('normalizedEmail', '==', userEmailLower),
                  limit(5)
                )
              ).catch(() => null),
              getDocs(
                query(
                  collection(db, 'facultyProfiles'),
                  where('email', '==', userEmailLower),
                  limit(5)
                )
              ).catch(() => null),
            ]).then(([normSnap, legacySnap]) => {
              if (normSnap && normSnap.docs.length > 0) return normSnap;
              return legacySnap ?? normSnap;
            })
          : Promise.resolve(null),
        user.role === 'admin'
          ? getDocs(query(collection(db, 'allocationDrafts'), limit(200))).catch(() => null)
          : Promise.resolve(null),
        user.role === 'admin'
          ? getDocs(query(collection(db, 'allocationHistory'), limit(400))).catch(() => null)
          : Promise.resolve(null),
        user.role === 'admin'
          ? getDocs(query(collection(db, 'subjectMappings'), limit(400))).catch(() => null)
          : Promise.resolve(null),
        user.role === 'admin'
          ? getDocs(query(collection(db, 'importJobs'), limit(150))).catch(() => null)
          : getDocs(
              query(collection(db, 'importJobs'), where('ownerUid', '==', uid), limit(100))
            ).catch(() => null),
      ]);

      const remoteAcademicYears = academicYearsSnap
        ? academicYearsSnap.docs.map((d) => d.data() as AcademicYearRecord)
        : null;
      const remoteBatches = batchesSnap
        ? batchesSnap.docs.map((d) => d.data() as CurriculumBatch)
        : null;
      const remoteSubjects = subjectsSnap
        ? subjectsSnap.docs.map((d) => d.data() as Subject)
        : null;
      const remoteSubjectActivations = subjectActivationsSnap
        ? subjectActivationsSnap.docs.map((d) => d.data() as SubjectActivation)
        : null;
      const rawRemoteQuestions = questionsSnap.docs.map((d) => d.data() as QuestionRecord);
      const { normalizedQuestions: remoteQuestions } =
        recalculateStoredQuestionVerifications(rawRemoteQuestions);

      const remoteAllocMap = new Map<string, SubjectAllocation>();
      for (const d of allocationsByUidSnap.docs) {
        const rec = d.data() as SubjectAllocation;
        remoteAllocMap.set(rec.id, rec);
      }
      if (allocationsByEmailSnap) {
        for (const d of allocationsByEmailSnap.docs) {
          const rec = d.data() as SubjectAllocation;
          remoteAllocMap.set(rec.id, rec);
        }
      }
      if (allocationsByCodeSnap) {
        for (const d of allocationsByCodeSnap.docs) {
          const rec = d.data() as SubjectAllocation;
          remoteAllocMap.set(rec.id, rec);
        }
      }
      const remoteAllocations = Array.from(remoteAllocMap.values());
      const rawRemoteDrafts = draftsSnap.docs.map((d) => d.data() as DraftPaper);
      const { normalizedDrafts: remoteDrafts } =
        recalculateStoredDraftVerifications(rawRemoteDrafts);
      const remoteSubmissions = submissionsSnap.docs.map((d) => d.data() as SubmittedPaper);

      if (remoteAcademicYears) {
        const hasPendingAY = pendingList.some((m) => m.collection === 'academicYears');
        if (!hasPendingAY) {
          const localAYs = await examRepository.listAcademicYears();
          const remoteAYIds = new Set(remoteAcademicYears.map((a) => a.id));
          for (const lay of localAYs) {
            if (!remoteAYIds.has(lay.id)) {
              await examRepository.deleteAcademicYear(lay.id);
            }
          }
        }
        if (remoteAcademicYears.length > 0) {
          await examRepository.saveAcademicYearsBulk(remoteAcademicYears);
        }
      }
      if (remoteBatches) {
        const hasPendingBatch = pendingList.some((m) => m.collection === 'curriculumBatches');
        if (!hasPendingBatch) {
          const localBatches = await examRepository.listBatches();
          const remoteBatchIds = new Set(remoteBatches.map((b) => b.id));
          for (const lb of localBatches) {
            if (!remoteBatchIds.has(lb.id)) {
              await examRepository.deleteBatch(lb.id);
            }
          }
        }
        if (remoteBatches.length > 0) await examRepository.saveBatchesBulk(remoteBatches);
      }
      if (remoteSubjects) {
        const hasPendingSubject = pendingList.some((m) => m.collection === 'subjects');
        if (!hasPendingSubject) {
          const localSubjects = await examRepository.listSubjects();
          const remoteSubjectIds = new Set(remoteSubjects.map((s) => s.id));
          for (const ls of localSubjects) {
            if (!remoteSubjectIds.has(ls.id)) {
              await examRepository.deleteSubject(ls.id);
            }
          }
        }
        if (remoteSubjects.length > 0) await examRepository.saveSubjectsBulk(remoteSubjects);
      }
      if (remoteSubjectActivations) {
        const hasPendingActivation = pendingList.some((m) => m.collection === 'subjectActivations');
        if (!hasPendingActivation) {
          const localActs = await examRepository.listSubjectActivations();
          const remoteActIds = new Set(remoteSubjectActivations.map((a) => a.id));
          for (const la of localActs) {
            if (!remoteActIds.has(la.id)) {
              await examRepository.deleteSubjectActivation(la.id);
            }
          }
        }
        if (remoteSubjectActivations.length > 0) {
          await examRepository.saveSubjectActivationsBulk(remoteSubjectActivations);
        }
      }
      if (remoteQuestions.length > 0) await examRepository.saveQuestionsBulk(remoteQuestions);

      // Sync allocations cleanly: remove stale local allocations that are no longer published in cloud
      const hasPendingAlloc = pendingList.some((m) => m.collection === 'allocations');
      if (!hasPendingAlloc) {
        const localAllocs = await examRepository.listAllocations();
        const remoteIds = new Set(remoteAllocations.map((a) => a.id));
        for (const local of localAllocs) {
          if (!remoteIds.has(local.id)) {
            await examRepository.deleteAllocation(local.id);
          }
        }
      }
      if (remoteAllocations.length > 0) await examRepository.saveAllocationsBulk(remoteAllocations);

      const remoteProfileMap = new Map<string, FacultyProfile>();
      if (adminFacultyServerResult && adminFacultyServerResult.complete) {
        for (const p of adminFacultyServerResult.profiles) {
          if (p.id) remoteProfileMap.set(p.id, p);
        }
        // Reconcile local IndexedDB cleanly against authoritative Firestore /facultyProfiles
        // (removes stale local-only IndexedDB entries that no longer exist in Firestore, never touches Firestore).
        const hasPendingFaculty = pendingList.some((m) => m.collection === 'facultyProfiles');
        if (!hasPendingFaculty) {
          const localProfiles = await examRepository.listFacultyProfiles();
          for (const local of localProfiles) {
            if (!remoteProfileMap.has(local.id)) {
              await examRepository.deleteFacultyProfile(local.id);
            }
          }
        }
      } else {
        if (facultyProfilesSnap) {
          for (const d of facultyProfilesSnap.docs) {
            const p = normalizeFacultyProfileRecord({
              ...(d.data() as FacultyProfile),
              id: d.id,
            });
            remoteProfileMap.set(d.id, { ...p, id: d.id });
          }
        }
        if (ownFacultyProfileByEmailSnap) {
          for (const d of ownFacultyProfileByEmailSnap.docs) {
            const p = normalizeFacultyProfileRecord({
              ...(d.data() as FacultyProfile),
              id: d.id,
            });
            remoteProfileMap.set(d.id, { ...p, id: d.id });
          }
        }
      }
      if (remoteProfileMap.size > 0) {
        await examRepository.saveFacultyProfilesBulk(Array.from(remoteProfileMap.values()));
      }
      if (allocationDraftsSnap) {
        const remoteAllocDrafts = allocationDraftsSnap.docs.map((d) => d.data() as AllocationDraft);
        const hasPendingAllocDraft = pendingList.some((m) => m.collection === 'allocationDrafts');
        if (!hasPendingAllocDraft) {
          const localDrafts = await examRepository.listAllocationDrafts();
          const remoteDraftIds = new Set(remoteAllocDrafts.map((d) => d.id));
          for (const ld of localDrafts) {
            if (!remoteDraftIds.has(ld.id)) {
              await examRepository.deleteAllocationDraft(ld.id);
            }
          }
        }
        if (remoteAllocDrafts.length > 0) {
          await examRepository.saveAllocationDraftsBulk(remoteAllocDrafts);
        }
      }
      if (allocationHistorySnap) {
        const remoteHistory = allocationHistorySnap.docs.map(
          (d) => d.data() as AllocationHistoryRecord
        );
        if (remoteHistory.length > 0) {
          await examRepository.saveAllocationHistoryBulk(remoteHistory);
        }
      }
      if (subjectMappingsSnap) {
        const remoteMappings = subjectMappingsSnap.docs.map(
          (d) => d.data() as CurriculumSubjectMapping
        );
        const hasPendingMapping = pendingList.some((m) => m.collection === 'subjectMappings');
        if (!hasPendingMapping) {
          const localMappings = await examRepository.listSubjectMappings();
          const remoteMappingIds = new Set(remoteMappings.map((m) => m.id));
          for (const lm of localMappings) {
            if (!remoteMappingIds.has(lm.id)) {
              await examRepository.deleteSubjectMapping(lm.id);
            }
          }
        }
        if (remoteMappings.length > 0) {
          await examRepository.saveSubjectMappingsBulk(remoteMappings);
        }
      }

      // Merge drafts safely: do not overwrite locally unsynced pending drafts
      const safeRemoteDrafts = remoteDrafts.filter((d) => !pendingDraftIds.has(d.id));
      if (safeRemoteDrafts.length > 0) {
        await examRepository.saveDraftsBulk(safeRemoteDrafts);
      }

      // Merge submissions while preserving any cached local pdfDataUrl
      if (remoteSubmissions.length > 0) {
        const localSubs = await examRepository.listSubmissions();
        const localPdfMap = new Map(localSubs.map((s) => [s.id, s.pdfDataUrl]));
        const mergedSubs = remoteSubmissions.map((rs) => ({
          ...rs,
          pdfDataUrl: rs.pdfDataUrl || localPdfMap.get(rs.id) || '',
        }));
        await examRepository.saveSubmissionsBulk(mergedSubs);
      }

      if (importJobsSnap) {
        const remoteImportJobs = importJobsSnap.docs.map((d) => d.data() as ImportJobRecord);
        if (remoteImportJobs.length > 0) {
          await examRepository.saveImportJobsBulk(remoteImportJobs);
        }
      }

      if (settingsSnap.exists()) {
        await examRepository.saveSettings(settingsSnap.data() as InstitutionalSettings);
      }

      return { synced: true, pendingCount: pendingList.length };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to fetch latest cloud data.';
      return { synced: false, pendingCount: pendingList.length, error: msg };
    }
  },

  /**
   * Saves a Question Paper draft locally to IndexedDB immediately, then syncs to Firestore
   * with optimistic concurrency protection (`revision`) and offline recovery queuing.
   */
  async saveDraftWithSync(
    draft: DraftPaper,
    user: AuthUser,
    localBaseRevision: number,
    options?: { forceOverwrite?: boolean }
  ): Promise<DraftSyncOutcome> {
    const ownerUid = user.authProvider === 'firebase' && auth.currentUser?.uid
      ? auth.currentUser.uid
      : draft.ownerUid || user.id;

    const {
      normalizedDrafts: [reconciledDraft],
    } = recalculateStoredDraftVerifications([draft]);

    const preparedDraft: DraftPaper = {
      ...reconciledDraft,
      ownerUid,
      status: reconciledDraft.status ?? 'draft',
      revision: Math.max(1, reconciledDraft.revision ?? localBaseRevision ?? 1),
      updatedAt: new Date().toISOString(),
    };

    // Always persist locally first for guaranteed zero-data-loss recovery
    await examRepository.saveDraft(preparedDraft);

    if (!isCloudSyncEnabled(user)) {
      return { state: 'saved', draft: preparedDraft };
    }

    if (!isOnline()) {
      await queueMutation('drafts', preparedDraft.id, 'upsert', preparedDraft, localBaseRevision);
      return { state: 'offline_saved', draft: preparedDraft };
    }

    try {
      const ref = doc(db, 'drafts', preparedDraft.id);
      const snap = await getDoc(ref);

      if (snap.exists()) {
        const remoteDraft = snap.data() as DraftPaper;
        const remoteRev = remoteDraft.revision ?? 1;

        // Optimistic concurrency conflict check: never silently overwrite newer cloud revisions
        if (!options?.forceOverwrite && remoteRev > localBaseRevision) {
          return {
            state: 'conflict',
            draft: preparedDraft,
            conflict: {
              draftId: preparedDraft.id,
              localDraft: preparedDraft,
              remoteDraft,
              localBaseRevision,
            },
          };
        }

        const nextRevision = Math.max(remoteRev, localBaseRevision) + 1;
        const cloudDraft: DraftPaper = {
          ...preparedDraft,
          revision: nextRevision,
          createdAt: remoteDraft.createdAt || preparedDraft.createdAt,
        };
        await setDoc(ref, stripUndefined(cloudDraft));
        await examRepository.saveDraft(cloudDraft);
        await examRepository.removePendingSync(`drafts:${cloudDraft.id}`);
        return { state: 'saved', draft: cloudDraft };
      } else {
        const createdDraft: DraftPaper = {
          ...preparedDraft,
          revision: 1,
          status: 'draft',
        };
        await setDoc(ref, stripUndefined(createdDraft));
        await examRepository.saveDraft(createdDraft);
        await examRepository.removePendingSync(`drafts:${createdDraft.id}`);
        return { state: 'saved', draft: createdDraft };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Cloud draft sync failed.';
      await queueMutation('drafts', preparedDraft.id, 'upsert', preparedDraft, localBaseRevision, msg);
      return { state: 'sync_failed', draft: preparedDraft, error: msg };
    }
  },

  /**
   * Persists a Question Bank record locally and syncs to Firestore (or queues if offline).
   */
  async saveQuestionWithSync(question: QuestionRecord, user: AuthUser): Promise<QuestionRecord> {
    const uid =
      user.authProvider === 'firebase' && auth.currentUser?.uid
        ? auth.currentUser.uid
        : question.createdByUid || user.id;

    const record: QuestionRecord = {
      ...question,
      verification: question.verification
        ? reconcileVerificationRecord(question.verification)
        : question.verification,
      createdByUid: question.createdByUid || uid,
      updatedAt: new Date().toISOString(),
    };

    await examRepository.saveQuestion(record);

    if (!isCloudSyncEnabled(user)) return record;
    if (!isOnline()) {
      await queueMutation('questions', record.id, 'upsert', record);
      return record;
    }

    try {
      await setDoc(doc(db, 'questions', record.id), stripUndefined(record));
      await examRepository.removePendingSync(`questions:${record.id}`);
    } catch (err) {
      await queueMutation(
        'questions',
        record.id,
        'upsert',
        record,
        undefined,
        err instanceof Error ? err.message : 'Question sync failed'
      );
    }
    return record;
  },

  /**
   * Controlled bulk persistence for Excel-imported questions:
   * - Verifies active subject-access authorization (Admin or published faculty allocation)
   * - Commits in chunked Firestore writeBatch operations (25 records/batch) with per-record
   *   fallback so partial failures report exact saved vs failed records without silent loss.
   */
  async saveQuestionsBulkWithSync(
    questions: QuestionRecord[],
    user: AuthUser,
    subjectId: string,
    allocations: SubjectAllocation[]
  ): Promise<{
    savedQuestions: QuestionRecord[];
    failed: { question: QuestionRecord; error: string }[];
  }> {
    if (
      user.role !== 'admin' &&
      !hasActivePublishedAllocationForSubject(user, subjectId, allocations)
    ) {
      throw new Error(
        'You are not authorized to import questions into this subject. Only faculty with an active published allocation or Sessional Committee Administrators may add questions.'
      );
    }

    if (questions.length === 0) {
      return { savedQuestions: [], failed: [] };
    }

    const uid =
      user.authProvider === 'firebase' && auth.currentUser?.uid
        ? auth.currentUser.uid
        : user.id;
    const normalizedFacultyId =
      normalizeFacultyId(user.facultyCode || (user.role === 'faculty' ? user.username : '')) ||
      undefined;
    const now = new Date().toISOString();

    const prepared: QuestionRecord[] = questions.map((q) => ({
      ...q,
      subjectId,
      verification: q.verification
        ? reconcileVerificationRecord(q.verification)
        : q.verification,
      createdByUid: q.createdByUid || uid,
      createdByFacultyId: q.createdByFacultyId || normalizedFacultyId,
      updatedAt: now,
    }));

    if (!isCloudSyncEnabled(user)) {
      await examRepository.saveQuestionsBulk(prepared);
      return { savedQuestions: prepared, failed: [] };
    }

    if (!isOnline()) {
      await examRepository.saveQuestionsBulk(prepared);
      for (const rec of prepared) {
        await queueMutation('questions', rec.id, 'upsert', rec);
      }
      return { savedQuestions: prepared, failed: [] };
    }

    const BATCH_SIZE = 25;
    const savedQuestions: QuestionRecord[] = [];
    const failed: { question: QuestionRecord; error: string }[] = [];

    for (let i = 0; i < prepared.length; i += BATCH_SIZE) {
      const chunk = prepared.slice(i, i + BATCH_SIZE);
      try {
        const batch = writeBatch(db);
        for (const rec of chunk) {
          batch.set(doc(db, 'questions', rec.id), stripUndefined(rec));
        }
        await batch.commit();
        await examRepository.saveQuestionsBulk(chunk);
        for (const rec of chunk) {
          await examRepository.removePendingSync(`questions:${rec.id}`);
        }
        savedQuestions.push(...chunk);
      } catch {
        // Controlled fallback: commit each document individually so valid rows still succeed
        // and exact failing rows are reported clearly to the faculty member.
        for (const rec of chunk) {
          try {
            await setDoc(doc(db, 'questions', rec.id), stripUndefined(rec));
            await examRepository.saveQuestion(rec);
            await examRepository.removePendingSync(`questions:${rec.id}`);
            savedQuestions.push(rec);
          } catch (docErr) {
            const msg =
              docErr instanceof Error
                ? docErr.message
                : 'Firestore write rejected for this question.';
            failed.push({ question: rec, error: msg });
          }
        }
      }
    }

    return { savedQuestions, failed };
  },

  /**
   * Persists a persistent Excel Import Job locally to IndexedDB and syncs it to Firestore
   * `/importJobs/{job.id}` (or queues offline if connectivity is temporarily lost).
   */
  async saveImportJobWithSync(job: ImportJobRecord, user: AuthUser): Promise<ImportJobRecord> {
    const ownerUid =
      user.authProvider === 'firebase' && auth.currentUser?.uid
        ? auth.currentUser.uid
        : job.ownerUid || user.id;

    const record: ImportJobRecord = {
      ...job,
      ownerUid: job.ownerUid || ownerUid,
      updatedAt: new Date().toISOString(),
    };

    await examRepository.saveImportJob(record);

    if (!isCloudSyncEnabled(user)) return record;
    if (!isOnline()) {
      await queueMutation('importJobs', record.id, 'upsert', record);
      return record;
    }

    try {
      await setDoc(doc(db, 'importJobs', record.id), stripUndefined(record));
      await examRepository.removePendingSync(`importJobs:${record.id}`);
    } catch (err) {
      await queueMutation(
        'importJobs',
        record.id,
        'upsert',
        record,
        undefined,
        err instanceof Error ? err.message : 'Import job sync failed'
      );
    }
    return record;
  },

  /**
   * Subscribes in real time to `/importJobs` so background server verification progress
   * updates live across all tabs, routes, and devices without blocking UI interaction.
   */
  subscribeImportJobs(
    user: AuthUser,
    onJobsUpdated: (jobs: ImportJobRecord[]) => void
  ): () => void {
    if (!isCloudSyncEnabled(user)) return () => {};
    const uid = auth.currentUser!.uid;
    const q =
      user.role === 'admin'
        ? query(collection(db, 'importJobs'), limit(150))
        : query(collection(db, 'importJobs'), where('ownerUid', '==', uid), limit(100));

    return onSnapshot(
      q,
      (snapshot) => {
        const jobs = snapshot.docs
          .map((d) => d.data() as ImportJobRecord)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        void examRepository.saveImportJobsBulk(jobs);
        onJobsUpdated(jobs);
      },
      () => {
        // Ignore transient offline listener errors; IndexedDB retains latest known state
      }
    );
  },

  /**
   * Subscribes in real time to `/questions` so individual question verification badges
   * update automatically in Question Bank, Paper Builder, and Import Activity as the
   * server background worker finishes each question.
   */
  subscribeQuestions(
    user: AuthUser,
    onQuestionsUpdated: (questions: QuestionRecord[]) => void
  ): () => void {
    if (!isCloudSyncEnabled(user)) return () => {};
    const q = query(collection(db, 'questions'), limit(1000));

    return onSnapshot(
      q,
      (snapshot) => {
        const raw = snapshot.docs.map((d) => d.data() as QuestionRecord);
        const { normalizedQuestions } = recalculateStoredQuestionVerifications(raw);
        const sorted = normalizedQuestions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        void examRepository.saveQuestionsBulk(sorted);
        onQuestionsUpdated(sorted);
      },
      () => {
        // Ignore transient offline listener errors
      }
    );
  },

  async deleteQuestionWithSync(id: string, user: AuthUser): Promise<void> {
    await examRepository.deleteQuestion(id);
    if (!isCloudSyncEnabled(user)) return;
    if (!isOnline()) {
      await queueMutation('questions', id, 'delete');
      return;
    }
    try {
      await deleteDoc(doc(db, 'questions', id));
      await examRepository.removePendingSync(`questions:${id}`);
    } catch (err) {
      await queueMutation(
        'questions',
        id,
        'delete',
        undefined,
        undefined,
        err instanceof Error ? err.message : 'Question delete sync failed'
      );
    }
  },

  async saveSubjectWithSync(subject: Subject, user: AuthUser): Promise<void> {
    await examRepository.saveSubject(subject);
    if (!isCloudSyncEnabled(user) || user.role !== 'admin') return;
    if (!isOnline()) {
      await queueMutation('subjects', subject.id, 'upsert', subject);
      return;
    }
    try {
      await executeWithPermissionRetry(
        () => setDoc(doc(db, 'subjects', subject.id), stripUndefined(subject)),
        `subjects/${subject.id}`
      );
      await examRepository.removePendingSync(`subjects:${subject.id}`);
    } catch (err) {
      await queueMutation(
        'subjects',
        subject.id,
        'upsert',
        subject,
        undefined,
        err instanceof Error ? err.message : 'Subject sync failed'
      );
    }
  },

  async saveSubjectsBulkWithSync(subjects: Subject[], user: AuthUser): Promise<void> {
    await examRepository.saveSubjectsBulk(subjects);
    if (!isCloudSyncEnabled(user) || user.role !== 'admin') return;
    if (isOnline()) {
      await refreshIdTokenForFirestoreWrite();
    }
    for (const s of subjects) {
      if (!isOnline()) {
        await queueMutation('subjects', s.id, 'upsert', s);
      } else {
        try {
          await executeWithPermissionRetry(
            () => setDoc(doc(db, 'subjects', s.id), stripUndefined(s)),
            `subjects/${s.id}`
          );
        } catch (err) {
          await queueMutation(
            'subjects',
            s.id,
            'upsert',
            s,
            undefined,
            err instanceof Error ? err.message : 'Subject bulk sync failed'
          );
        }
      }
    }
  },

  async deleteSubjectWithSync(id: string, user: AuthUser): Promise<void> {
    await examRepository.deleteSubject(id);
    if (!isCloudSyncEnabled(user) || user.role !== 'admin') return;
    if (!isOnline()) {
      await queueMutation('subjects', id, 'delete');
      return;
    }
    try {
      await executeWithPermissionRetry(
        () => deleteDoc(doc(db, 'subjects', id)),
        `subjects/${id}`
      );
    } catch (err) {
      await queueMutation('subjects', id, 'delete', undefined, undefined, String(err));
    }
  },

  async saveBatchWithSync(batch: CurriculumBatch, user: AuthUser): Promise<void> {
    await examRepository.saveBatch(batch);
    if (!isCloudSyncEnabled(user) || user.role !== 'admin') return;
    if (!isOnline()) {
      await queueMutation('curriculumBatches', batch.id, 'upsert', batch);
      return;
    }
    try {
      await executeWithPermissionRetry(
        () => setDoc(doc(db, 'curriculumBatches', batch.id), stripUndefined(batch)),
        `curriculumBatches/${batch.id}`
      );
    } catch (err) {
      await queueMutation('curriculumBatches', batch.id, 'upsert', batch, undefined, String(err));
    }
  },

  async deleteBatchWithSync(id: string, user: AuthUser): Promise<void> {
    await examRepository.deleteBatch(id);
    if (!isCloudSyncEnabled(user) || user.role !== 'admin') return;
    if (!isOnline()) {
      await queueMutation('curriculumBatches', id, 'delete');
      return;
    }
    try {
      await executeWithPermissionRetry(
        () => deleteDoc(doc(db, 'curriculumBatches', id)),
        `curriculumBatches/${id}`
      );
    } catch (err) {
      await queueMutation('curriculumBatches', id, 'delete', undefined, undefined, String(err));
    }
  },

  /**
   * Authoritative server-side read of Academic Curriculum (`subjects` + `curriculumBatches`)
   * directly from the named Firestore database (`ai-studio-srmcopexamsuite-...`).
   * Never masks Firestore read errors as an empty curriculum.
   */
  async loadCurriculumFromServer(user: AuthUser): Promise<CurriculumServerLoadResult> {
    const binding = getRuntimeFirestoreBinding();
    if (!isCloudSyncEnabled(user)) {
      throw new Error(
        `Firebase cloud session is not active for ${binding.projectId} / ${binding.databaseId}. Sign in with your verified Firebase account to load live curriculum data.`
      );
    }
    if (!isOnline()) {
      throw new Error('Network appears offline. Reconnect to load live Academic Curriculum records from Firestore.');
    }

    const tokenState = await refreshIdTokenForFirestoreWrite();

    let subjectsSnap;
    let batchesSnap;
    try {
      [subjectsSnap, batchesSnap] = await Promise.all([
        executeWithPermissionRetry(
          () => getDocsFromServer(query(collection(db, 'subjects'), limit(500))),
          'subjects (server read)'
        ),
        executeWithPermissionRetry(
          () => getDocsFromServer(query(collection(db, 'curriculumBatches'), limit(150))),
          'curriculumBatches (server read)'
        ),
      ]);
    } catch (err) {
      throw new Error(formatFirestoreWriteError(err, 'subjects / curriculumBatches', tokenState));
    }

    const remoteSubjects = subjectsSnap.docs.map((d) => d.data() as Subject);
    const remoteBatches = batchesSnap.docs.map((d) => d.data() as CurriculumBatch);

    // Synchronize local IndexedDB mirror cleanly with authoritative server snapshot
    const pendingList = await examRepository.listPendingSync();
    const hasPendingSubject = pendingList.some((m) => m.collection === 'subjects');
    if (!hasPendingSubject) {
      const localSubjects = await examRepository.listSubjects();
      const remoteIds = new Set(remoteSubjects.map((s) => s.id));
      for (const ls of localSubjects) {
        if (!remoteIds.has(ls.id)) {
          await examRepository.deleteSubject(ls.id);
        }
      }
    }
    if (remoteSubjects.length > 0) {
      await examRepository.saveSubjectsBulk(remoteSubjects);
    }

    const hasPendingBatch = pendingList.some((m) => m.collection === 'curriculumBatches');
    if (!hasPendingBatch) {
      const localBatches = await examRepository.listBatches();
      const remoteBatchIds = new Set(remoteBatches.map((b) => b.id));
      for (const lb of localBatches) {
        if (!remoteBatchIds.has(lb.id)) {
          await examRepository.deleteBatch(lb.id);
        }
      }
    }
    if (remoteBatches.length > 0) {
      await examRepository.saveBatchesBulk(remoteBatches);
    }

    return {
      subjects: remoteSubjects,
      batches: remoteBatches,
      syncedAt: new Date().toISOString(),
      projectId: binding.projectId,
      databaseId: binding.databaseId,
    };
  },

  /**
   * Controlled sequential persistence of a single Theory subject (from Add Subject / Edit Subject)
   * with strict Practical exclusion, payload sanitization, and Firestore server readback verification.
   */
  async saveSingleCurriculumSubjectWithReadback(
    subject: Subject,
    user: AuthUser
  ): Promise<{ subject: Subject; serverConfirmed: boolean; projectId: string; databaseId: string }> {
    const binding = getRuntimeFirestoreBinding();
    if (user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can save Academic Curriculum subjects.');
    }
    const practicalCheck = detectPracticalOrNonTheorySubject(subject);
    if (practicalCheck.isPractical || practicalCheck.isNonTheory) {
      throw new Error(
        `Blocked save for ${subject.code || subject.name}: Practical and non-Theory courses cannot be saved in Academic Curriculum.`
      );
    }

    const sanitized = sanitizeSubjectForFirestore({ ...subject, classification: 'Theory' });

    if (!isCloudSyncEnabled(user)) {
      await examRepository.saveSubject(sanitized);
      return {
        subject: sanitized,
        serverConfirmed: false,
        projectId: binding.projectId,
        databaseId: binding.databaseId,
      };
    }

    if (!isOnline()) {
      throw new Error('Cannot save subject to Firestore while offline. Reconnect and retry.');
    }

    const tokenState = await refreshIdTokenForFirestoreWrite();
    try {
      await executeWithPermissionRetry(
        () => setDoc(doc(db, 'subjects', sanitized.id), sanitized),
        `subjects/${sanitized.id}`
      );
    } catch (err) {
      throw new Error(formatFirestoreWriteError(err, `subjects/${sanitized.id}`, tokenState));
    }

    // Post-write server readback verification
    const readbackSnap = await executeWithPermissionRetry(
      () => getDocFromServer(doc(db, 'subjects', sanitized.id)),
      `subjects/${sanitized.id} (readback)`
    );
    if (!readbackSnap.exists()) {
      throw new Error(
        `Write for ${sanitized.code} (${sanitized.id}) was not confirmed on Firestore server readback.`
      );
    }

    const confirmed = readbackSnap.data() as Subject;
    await examRepository.saveSubject(confirmed);
    await examRepository.removePendingSync(`subjects:${confirmed.id}`);

    return {
      subject: confirmed,
      serverConfirmed: true,
      projectId: binding.projectId,
      databaseId: binding.databaseId,
    };
  },

  /**
   * Controlled sequential persistence for a consolidated LOCF import with strict Theory-only
   * enforcement, partial-failure tracking, and mandatory post-save Firestore server readback.
   */
  async saveConsolidatedCurriculumWithReadback(params: {
    batch: CurriculumBatch;
    subjects: Subject[];
    user: AuthUser;
    onProgress?: (completed: number, total: number, currentCode: string) => void;
  }): Promise<ConsolidatedCurriculumSaveResult> {
    const { batch, subjects, user, onProgress } = params;
    const binding = getRuntimeFirestoreBinding();

    if (user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can save Academic Curriculum imports.');
    }

    // Hard guard: never write Practical or non-Theory subjects to Academic Curriculum
    const practicalOffender = subjects.find((s) => {
      const c = detectPracticalOrNonTheorySubject(s);
      return c.isPractical || c.isNonTheory;
    });
    if (practicalOffender) {
      throw new Error(
        `Blocked curriculum save: ${practicalOffender.code} (${practicalOffender.name}) is a Practical/non-Theory course and must be excluded.`
      );
    }

    const sanitizedSubjects = subjects.map((s) =>
      sanitizeSubjectForFirestore({ ...s, classification: 'Theory' })
    );
    const sanitizedBatch = sanitizeCurriculumBatchForFirestore({
      ...batch,
      status: 'published',
      publishedAt: new Date().toISOString(),
      theoryCount: sanitizedSubjects.length,
      totalExtracted: sanitizedSubjects.length,
    });

    if (!isCloudSyncEnabled(user)) {
      await examRepository.saveBatch(sanitizedBatch);
      if (sanitizedSubjects.length > 0) {
        await examRepository.saveSubjectsBulk(sanitizedSubjects);
      }
      const [refreshedSubjects, refreshedBatches] = await Promise.all([
        examRepository.listSubjects(),
        examRepository.listBatches(),
      ]);
      return {
        projectId: binding.projectId,
        databaseId: binding.databaseId,
        savedCount: sanitizedSubjects.length,
        failedWrites: [],
        batchSaved: true,
        batchError: null,
        serverReadbackConfirmedCount: 0,
        serverReadbackMissingIds: [],
        serverTotalSubjects: refreshedSubjects.length,
        refreshedSubjects,
        refreshedBatches,
        verifiedAt: new Date().toISOString(),
      };
    }

    if (!isOnline()) {
      throw new Error('Network appears offline. Reconnect before saving consolidated curriculum to Firestore.');
    }

    const tokenState = await refreshIdTokenForFirestoreWrite();

    const savedIds: string[] = [];
    const failedWrites: ConsolidatedCurriculumSaveFailure[] = [];

    for (let i = 0; i < sanitizedSubjects.length; i++) {
      const sub = sanitizedSubjects[i];
      onProgress?.(i + 1, sanitizedSubjects.length, sub.code);
      try {
        await executeWithPermissionRetry(
          () => setDoc(doc(db, 'subjects', sub.id), sub),
          `subjects/${sub.id}`
        );
        await examRepository.saveSubject(sub);
        await examRepository.removePendingSync(`subjects:${sub.id}`);
        savedIds.push(sub.id);
      } catch (err) {
        failedWrites.push({
          subjectId: sub.id,
          subjectCode: sub.code,
          subjectName: sub.name,
          error: formatFirestoreWriteError(err, `subjects/${sub.id}`, tokenState),
        });
      }
    }

    let batchSaved = false;
    let batchError: string | null = null;
    try {
      const finalBatch: CurriculumBatch = {
        ...sanitizedBatch,
        status: failedWrites.length === 0 ? 'published' : 'draft',
        publishedAt: failedWrites.length === 0 ? new Date().toISOString() : null,
      };
      await executeWithPermissionRetry(
        () => setDoc(doc(db, 'curriculumBatches', finalBatch.id), finalBatch),
        `curriculumBatches/${finalBatch.id}`
      );
      await examRepository.saveBatch(finalBatch);
      await examRepository.removePendingSync(`curriculumBatches:${finalBatch.id}`);
      batchSaved = true;
    } catch (err) {
      batchError = formatFirestoreWriteError(
        err,
        `curriculumBatches/${sanitizedBatch.id}`,
        tokenState
      );
    }

    // Mandatory post-save Firestore server readback verification
    const serverState = await syncEngine.loadCurriculumFromServer(user);
    const serverIdSet = new Set(serverState.subjects.map((s) => s.id));
    const serverReadbackMissingIds = savedIds.filter((id) => !serverIdSet.has(id));
    const serverReadbackConfirmedCount = savedIds.length - serverReadbackMissingIds.length;

    return {
      projectId: binding.projectId,
      databaseId: binding.databaseId,
      savedCount: savedIds.length,
      failedWrites,
      batchSaved,
      batchError,
      serverReadbackConfirmedCount,
      serverReadbackMissingIds,
      serverTotalSubjects: serverState.subjects.length,
      refreshedSubjects: serverState.subjects,
      refreshedBatches: serverState.batches,
      verifiedAt: serverState.syncedAt,
    };
  },

  /**
   * Controlled cleanup of confirmed Practical/non-Theory documents from `/subjects`
   * ONLY for items verified as safeToDelete (zero historical questions, drafts, or submissions).
   * Never modifies valid Theory subjects, Faculty Master records, or historical exam records.
   */
  async cleanupPracticalCurriculumSubjects(params: {
    safeItems: PracticalCurriculumAuditItem[];
    user: AuthUser;
  }): Promise<PracticalCurriculumCleanupResult> {
    const { safeItems, user } = params;
    if (user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can clean up Practical curriculum records.');
    }

    const targets = safeItems.filter((item) => item.safeToDelete);
    const deletedSubjectIds: string[] = [];
    const deletedSubjectCodes: string[] = [];
    const deletedMappingIds: string[] = [];
    const failedDeletions: { subjectId: string; subjectCode: string; error: string }[] = [];

    const cloudActive = isCloudSyncEnabled(user);
    if (cloudActive && !isOnline()) {
      throw new Error('Cannot run Practical curriculum cleanup while offline.');
    }
    const tokenState = cloudActive ? await refreshIdTokenForFirestoreWrite() : undefined;

    for (const item of targets) {
      const sub = item.subject;
      try {
        if (cloudActive) {
          await executeWithPermissionRetry(
            () => deleteDoc(doc(db, 'subjects', sub.id)),
            `subjects/${sub.id}`
          );
          for (const mappingId of item.dependentMappingIds) {
            await executeWithPermissionRetry(
              () => deleteDoc(doc(db, 'subjectMappings', mappingId)),
              `subjectMappings/${mappingId}`
            ).catch(() => undefined);
            await examRepository.deleteSubjectMapping(mappingId);
            deletedMappingIds.push(mappingId);
          }
        } else {
          for (const mappingId of item.dependentMappingIds) {
            await examRepository.deleteSubjectMapping(mappingId);
            deletedMappingIds.push(mappingId);
          }
        }
        await examRepository.deleteSubject(sub.id);
        await examRepository.removePendingSync(`subjects:${sub.id}`);
        deletedSubjectIds.push(sub.id);
        deletedSubjectCodes.push(sub.code);
      } catch (err) {
        failedDeletions.push({
          subjectId: sub.id,
          subjectCode: sub.code,
          error: formatFirestoreWriteError(err, `subjects/${sub.id}`, tokenState),
        });
      }
    }

    let refreshedSubjects: Subject[];
    if (cloudActive) {
      const serverState = await syncEngine.loadCurriculumFromServer(user);
      refreshedSubjects = serverState.subjects;
    } else {
      refreshedSubjects = await examRepository.listSubjects();
    }

    const remainingPracticalOnServer = refreshedSubjects.filter((s) => {
      const c = detectPracticalOrNonTheorySubject(s);
      return c.isPractical || c.isNonTheory;
    }).length;

    return {
      deletedSubjectIds,
      deletedSubjectCodes,
      deletedMappingIds,
      failedDeletions,
      remainingPracticalOnServer,
      refreshedSubjects,
      verifiedAt: new Date().toISOString(),
    };
  },

  /**
   * Authoritative server-side read of Subject Management registry data:
   * - Official Academic Curriculum subjects (`/subjects`)
   * - Separate context-scoped examination activation statuses (`/subjectActivations`)
   */
  async loadSubjectRegistryFromServer(user: AuthUser): Promise<SubjectRegistryServerLoadResult> {
    const binding = getRuntimeFirestoreBinding();
    if (!isCloudSyncEnabled(user)) {
      throw new Error(
        `Firebase cloud session is not active for ${binding.projectId} / ${binding.databaseId}. Sign in with your verified account to load live Subject Registry data.`
      );
    }
    if (!isOnline()) {
      throw new Error('Network appears offline. Reconnect to load live Subject Registry data from Firestore.');
    }

    const tokenState = await refreshIdTokenForFirestoreWrite();

    let subjectsSnap;
    let activationsSnap;
    try {
      [subjectsSnap, activationsSnap] = await Promise.all([
        executeWithPermissionRetry(
          () => getDocsFromServer(query(collection(db, 'subjects'), limit(500))),
          'subjects (registry server read)'
        ),
        executeWithPermissionRetry(
          () => getDocsFromServer(query(collection(db, 'subjectActivations'), limit(1000))),
          'subjectActivations (registry server read)'
        ),
      ]);
    } catch (err) {
      throw new Error(formatFirestoreWriteError(err, 'subjects / subjectActivations', tokenState));
    }

    const remoteSubjects = subjectsSnap.docs.map((d) => d.data() as Subject);
    const remoteActivations = activationsSnap.docs.map((d) => d.data() as SubjectActivation);

    const pendingList = await examRepository.listPendingSync();
    if (!pendingList.some((m) => m.collection === 'subjects')) {
      const localSubjects = await examRepository.listSubjects();
      const remoteSubIds = new Set(remoteSubjects.map((s) => s.id));
      for (const ls of localSubjects) {
        if (!remoteSubIds.has(ls.id)) await examRepository.deleteSubject(ls.id);
      }
    }
    if (remoteSubjects.length > 0) {
      await examRepository.saveSubjectsBulk(remoteSubjects);
    }

    if (!pendingList.some((m) => m.collection === 'subjectActivations')) {
      const localActs = await examRepository.listSubjectActivations();
      const remoteActIds = new Set(remoteActivations.map((a) => a.id));
      for (const la of localActs) {
        if (!remoteActIds.has(la.id)) await examRepository.deleteSubjectActivation(la.id);
      }
    }
    if (remoteActivations.length > 0) {
      await examRepository.saveSubjectActivationsBulk(remoteActivations);
    }

    return {
      subjects: remoteSubjects,
      subjectActivations: remoteActivations,
      syncedAt: new Date().toISOString(),
      projectId: binding.projectId,
      databaseId: binding.databaseId,
    };
  },

  /**
   * Persists a single context-scoped SubjectActivation status record to `/subjectActivations/{id}`
   * and verifies via `getDocFromServer` readback without modifying the core Academic Curriculum document.
   */
  async saveSubjectActivationWithReadback(
    record: SubjectActivation,
    user: AuthUser,
    onStage?: (stage: 'saving' | 'verifying') => void
  ): Promise<{
    activation: SubjectActivation;
    serverConfirmed: boolean;
    projectId: string;
    databaseId: string;
  }> {
    const binding = getRuntimeFirestoreBinding();
    if (user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can update subject activation status.');
    }
    const sanitized = sanitizeSubjectActivationForFirestore(record);

    if (!isCloudSyncEnabled(user)) {
      onStage?.('saving');
      await examRepository.saveSubjectActivation(sanitized);
      return {
        activation: sanitized,
        serverConfirmed: false,
        projectId: binding.projectId,
        databaseId: binding.databaseId,
      };
    }

    if (!isOnline()) {
      throw new Error('Cannot update subject activation status while offline. Reconnect and retry.');
    }

    onStage?.('saving');
    const tokenState = await refreshIdTokenForFirestoreWrite();
    try {
      await executeWithPermissionRetry(
        () => setDoc(doc(db, 'subjectActivations', sanitized.id), sanitized),
        `subjectActivations/${sanitized.id}`
      );
    } catch (err) {
      throw new Error(
        formatFirestoreWriteError(err, `subjectActivations/${sanitized.id}`, tokenState)
      );
    }

    onStage?.('verifying');
    const readbackSnap = await executeWithPermissionRetry(
      () => getDocFromServer(doc(db, 'subjectActivations', sanitized.id)),
      `subjectActivations/${sanitized.id} (readback)`
    );
    if (!readbackSnap.exists()) {
      throw new Error(
        `Activation update for ${sanitized.subjectCode} was not confirmed on Firestore server readback.`
      );
    }
    const confirmed = readbackSnap.data() as SubjectActivation;
    if (confirmed.active !== sanitized.active) {
      throw new Error(
        `Server readback mismatch for ${sanitized.subjectCode}: expected active=${sanitized.active}, received active=${confirmed.active}.`
      );
    }

    await examRepository.saveSubjectActivation(confirmed);
    await examRepository.removePendingSync(`subjectActivations:${confirmed.id}`);

    return {
      activation: confirmed,
      serverConfirmed: true,
      projectId: binding.projectId,
      databaseId: binding.databaseId,
    };
  },

  /**
   * Fetches the authoritative Academic Year registry directly from the Firestore server
   * and synchronizes the local IndexedDB mirror (no polling).
   */
  async fetchAcademicYearsFromServer(user: AuthUser): Promise<{
    academicYears: AcademicYearRecord[];
    serverConfirmed: boolean;
    projectId: string;
    databaseId: string;
  }> {
    const binding = getRuntimeFirestoreBinding();
    if (!isCloudSyncEnabled(user) || !isOnline()) {
      const local = await examRepository.listAcademicYears();
      return {
        academicYears: sortAcademicYearsNewestFirst(local),
        serverConfirmed: false,
        projectId: binding.projectId,
        databaseId: binding.databaseId,
      };
    }

    const tokenState = await refreshIdTokenForFirestoreWrite();
    try {
      const snap = await executeWithPermissionRetry(
        () => getDocsFromServer(query(collection(db, 'academicYears'), limit(100))),
        'academicYears (server read)'
      );
      const remote = sortAcademicYearsNewestFirst(
        snap.docs.map((d) => d.data() as AcademicYearRecord)
      );
      const local = await examRepository.listAcademicYears();
      const remoteIds = new Set(remote.map((r) => r.id));
      for (const l of local) {
        if (!remoteIds.has(l.id)) {
          await examRepository.deleteAcademicYear(l.id);
        }
      }
      if (remote.length > 0) {
        await examRepository.saveAcademicYearsBulk(remote);
      }
      return {
        academicYears: remote,
        serverConfirmed: true,
        projectId: binding.projectId,
        databaseId: binding.databaseId,
      };
    } catch (err) {
      throw new Error(formatFirestoreWriteError(err, 'academicYears', tokenState));
    }
  },

  /**
   * Persists a centrally managed Academic Year record to `/academicYears/{id}`,
   * atomically demotes any previously current Academic Year when `isCurrent === true`,
   * verifies persistence via `getDocFromServer` + `getDocsFromServer` readback,
   * and never modifies historical curriculum, allocation, or examination records.
   */
  async saveAcademicYearWithReadback(params: {
    record: AcademicYearRecord;
    existingRecords: AcademicYearRecord[];
    user: AuthUser;
    onStage?: (stage: 'saving' | 'verifying') => void;
  }): Promise<{
    saved: AcademicYearRecord;
    academicYears: AcademicYearRecord[];
    serverConfirmed: boolean;
    projectId: string;
    databaseId: string;
  }> {
    const { record, existingRecords, user, onStage } = params;
    const binding = getRuntimeFirestoreBinding();
    if (user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can manage Academic Years.');
    }

    const sanitized = sanitizeAcademicYearForFirestore(record);
    const now = sanitized.updatedAt;
    const actor = sanitized.updatedBy;

    // If marking this Academic Year as Current Active, clear isCurrent on any other registered years
    const recordsToDemote: AcademicYearRecord[] = sanitized.isCurrent
      ? existingRecords
          .filter((r) => r.id !== sanitized.id && r.isCurrent)
          .map((r) =>
            sanitizeAcademicYearForFirestore({
              ...r,
              isCurrent: false,
              updatedBy: actor,
              updatedAt: now,
            })
          )
      : [];

    if (!isCloudSyncEnabled(user)) {
      onStage?.('saving');
      await examRepository.saveAcademicYearsBulk([sanitized, ...recordsToDemote]);
      const localAll = sortAcademicYearsNewestFirst(await examRepository.listAcademicYears());
      return {
        saved: sanitized,
        academicYears: localAll,
        serverConfirmed: false,
        projectId: binding.projectId,
        databaseId: binding.databaseId,
      };
    }

    if (!isOnline()) {
      throw new Error('Cannot save Academic Year while offline. Reconnect to Firestore and retry.');
    }

    onStage?.('saving');
    const tokenState = await refreshIdTokenForFirestoreWrite();

    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'academicYears', sanitized.id), sanitized);
      for (const demoted of recordsToDemote) {
        batch.set(doc(db, 'academicYears', demoted.id), demoted);
      }
      await executeWithPermissionRetry(
        () => batch.commit(),
        `academicYears/${sanitized.id}`
      );
    } catch (err) {
      throw new Error(formatFirestoreWriteError(err, `academicYears/${sanitized.id}`, tokenState));
    }

    onStage?.('verifying');
    const readbackSnap = await executeWithPermissionRetry(
      () => getDocFromServer(doc(db, 'academicYears', sanitized.id)),
      `academicYears/${sanitized.id} (readback)`
    );
    if (!readbackSnap.exists()) {
      throw new Error(
        `Academic Year "${sanitized.name}" was not confirmed on Firestore server readback.`
      );
    }
    const confirmed = readbackSnap.data() as AcademicYearRecord;
    if (
      confirmed.name !== sanitized.name ||
      confirmed.status !== sanitized.status ||
      confirmed.isCurrent !== sanitized.isCurrent
    ) {
      throw new Error(
        `Server readback mismatch for Academic Year "${sanitized.name}". Please reload and verify.`
      );
    }

    const allSnap = await executeWithPermissionRetry(
      () => getDocsFromServer(query(collection(db, 'academicYears'), limit(100))),
      'academicYears (collection readback)'
    );
    const refreshedList = sortAcademicYearsNewestFirst(
      allSnap.docs.map((d) => d.data() as AcademicYearRecord)
    );

    await examRepository.saveAcademicYearsBulk(refreshedList);
    await examRepository.removePendingSync(`academicYears:${confirmed.id}`);

    return {
      saved: confirmed,
      academicYears: refreshedList,
      serverConfirmed: true,
      projectId: binding.projectId,
      databaseId: binding.databaseId,
    };
  },

  /**
   * Persists bulk SubjectActivation updates sequentially with per-record failure tracking
   * and mandatory post-write `getDocsFromServer` server readback verification.
   */
  async saveSubjectActivationsBulkWithReadback(params: {
    records: SubjectActivation[];
    user: AuthUser;
    onProgress?: (completed: number, total: number, subjectCode: string) => void;
    onStage?: (stage: 'saving' | 'verifying') => void;
  }): Promise<BulkSubjectActivationResult> {
    const { records, user, onProgress, onStage } = params;
    const binding = getRuntimeFirestoreBinding();
    if (user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can perform bulk subject activation updates.');
    }

    const sanitizedList = records.map((r) => sanitizeSubjectActivationForFirestore(r));

    if (!isCloudSyncEnabled(user)) {
      if (sanitizedList.length > 0) {
        await examRepository.saveSubjectActivationsBulk(sanitizedList);
      }
      const refreshed = await examRepository.listSubjectActivations();
      return {
        projectId: binding.projectId,
        databaseId: binding.databaseId,
        requestedCount: sanitizedList.length,
        savedCount: sanitizedList.length,
        failedWrites: [],
        serverReadbackConfirmedCount: 0,
        serverReadbackMismatchedIds: [],
        refreshedActivations: refreshed,
        verifiedAt: new Date().toISOString(),
      };
    }

    if (!isOnline()) {
      throw new Error('Network appears offline. Reconnect before applying bulk activation changes.');
    }

    onStage?.('saving');
    const tokenState = await refreshIdTokenForFirestoreWrite();
    const savedExpected = new Map<string, boolean>();
    const failedWrites: BulkSubjectActivationFailure[] = [];

    for (let i = 0; i < sanitizedList.length; i++) {
      const rec = sanitizedList[i];
      onProgress?.(i + 1, sanitizedList.length, rec.subjectCode);
      try {
        await executeWithPermissionRetry(
          () => setDoc(doc(db, 'subjectActivations', rec.id), rec),
          `subjectActivations/${rec.id}`
        );
        await examRepository.saveSubjectActivation(rec);
        await examRepository.removePendingSync(`subjectActivations:${rec.id}`);
        savedExpected.set(rec.id, rec.active);
      } catch (err) {
        failedWrites.push({
          activationId: rec.id,
          subjectId: rec.subjectId,
          subjectCode: rec.subjectCode,
          error: formatFirestoreWriteError(err, `subjectActivations/${rec.id}`, tokenState),
        });
      }
    }

    // Mandatory post-save Firestore server readback verification
    onStage?.('verifying');
    const serverSnap = await executeWithPermissionRetry(
      () => getDocsFromServer(query(collection(db, 'subjectActivations'), limit(1000))),
      'subjectActivations (bulk readback)'
    );
    const refreshedActivations = serverSnap.docs.map((d) => d.data() as SubjectActivation);
    if (refreshedActivations.length > 0) {
      await examRepository.saveSubjectActivationsBulk(refreshedActivations);
    }

    const serverMap = new Map(refreshedActivations.map((a) => [a.id, a]));
    const serverReadbackMismatchedIds: string[] = [];
    for (const [id, expectedActive] of savedExpected.entries()) {
      const serverRec = serverMap.get(id);
      if (!serverRec || serverRec.active !== expectedActive) {
        serverReadbackMismatchedIds.push(id);
      }
    }

    return {
      projectId: binding.projectId,
      databaseId: binding.databaseId,
      requestedCount: sanitizedList.length,
      savedCount: savedExpected.size,
      failedWrites,
      serverReadbackConfirmedCount: savedExpected.size - serverReadbackMismatchedIds.length,
      serverReadbackMismatchedIds,
      refreshedActivations,
      verifiedAt: new Date().toISOString(),
    };
  },

  async previewFacultyRegistrationIndexSync(
    _inMemoryProfiles: FacultyProfile[],
    adminUser: AuthUser
  ): Promise<FacultyRegistrationIndexSyncPreview> {
    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can preview the registration lookup index.');
    }
    if (!isCloudSyncEnabled(adminUser) || !isOnline()) {
      throw new Error('Administrator cloud sync must be online to preview the registration lookup index.');
    }

    await refreshIdTokenForFirestoreWrite();

    const actor = adminUser.displayName || adminUser.username || adminUser.email || 'Admin';

    // 1. Read authoritative /facultyProfiles directly from Firestore server via deterministic
    //    documentId() pagination (never merge in-memory/IndexedDB arrays with server pages).
    const serverProfilesResult = await fetchAllFacultyProfilesFromServer({ pageSize: 250 });
    if (!serverProfilesResult.complete) {
      throw new Error(
        serverProfilesResult.error ||
          'Unable to load all authoritative Faculty Master documents from Firestore to prepare preview.'
      );
    }

    // 2. Deterministically paginate existing /facultyRegistrationIndex document IDs from server
    const existingDocIds: string[] = [];
    const PAGE_SIZE = 250;
    const MAX_PAGES = 40;
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    let pageCount = 0;

    while (pageCount < MAX_PAGES) {
      const q: Query<DocumentData> = cursor
        ? query(
            collection(db, 'facultyRegistrationIndex'),
            orderBy(documentId()),
            startAfter(cursor),
            limit(PAGE_SIZE)
          )
        : query(collection(db, 'facultyRegistrationIndex'), orderBy(documentId()), limit(PAGE_SIZE));
      const snap: QuerySnapshot<DocumentData> = await executeWithPermissionRetry<
        QuerySnapshot<DocumentData>
      >(
        () => getDocsFromServer(q),
        `facultyRegistrationIndex.preview[${pageCount}]`
      );
      pageCount += 1;
      for (const d of snap.docs) {
        if (d.id !== '_meta') {
          existingDocIds.push(d.id);
        }
      }
      if (snap.docs.length < PAGE_SIZE) {
        break;
      }
      cursor = snap.docs[snap.docs.length - 1];
      if (pageCount >= MAX_PAGES) {
        throw new Error(
          'Registration lookup index exceeded pagination safety limit while preparing preview.'
        );
      }
    }

    const preview = await buildFacultyRegistrationIndexSyncPreview({
      profiles: serverProfilesResult.profiles,
      existingIndexDocIds: existingDocIds,
      updatedBy: actor,
    });

    return {
      ...preview,
      rawInputCount: serverProfilesResult.rawInputCount,
      repeatedInputCount:
        serverProfilesResult.repeatedInputCount + preview.repeatedInputCount,
      repeatedDocumentIds: Array.from(
        new Set([...serverProfilesResult.repeatedDocumentIds, ...preview.repeatedDocumentIds])
      ).sort(),
    };
  },

  async syncFacultyRegistrationIndex(
    profiles: FacultyProfile[],
    adminUser: AuthUser,
    confirmedPreview?: FacultyRegistrationIndexSyncPreview
  ): Promise<{
    indexedCount: number;
    removedStaleCount: number;
    ambiguousEntryCount: number;
    updatedAt: string;
  }> {
    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can sync the registration lookup index.');
    }
    if (!isCloudSyncEnabled(adminUser) || !isOnline()) {
      throw new Error('Administrator cloud sync must be online to sync the registration lookup index.');
    }

    await refreshIdTokenForFirestoreWrite();

    const preview =
      confirmedPreview ?? (await this.previewFacultyRegistrationIndexSync(profiles, adminUser));
    const { entries, meta, staleIndexDocIds, ambiguousEntryCount } = preview;

    // Writes ONLY to /facultyRegistrationIndex (never alters /facultyProfiles)
    const CHUNK_SIZE = 350;
    const operations: Array<
      | { kind: 'set'; id: string; data: unknown }
      | { kind: 'delete'; id: string }
    > = [
      ...entries.map((entry) => ({
        kind: 'set' as const,
        id: entry.lookupHash,
        data: stripUndefined(entry),
      })),
      ...staleIndexDocIds.map((id) => ({ kind: 'delete' as const, id })),
      { kind: 'set' as const, id: '_meta', data: stripUndefined(meta) },
    ];

    for (let i = 0; i < operations.length; i += CHUNK_SIZE) {
      const slice = operations.slice(i, i + CHUNK_SIZE);
      await executeWithPermissionRetry(async () => {
        const batch = writeBatch(db);
        for (const op of slice) {
          const ref = doc(db, 'facultyRegistrationIndex', op.id);
          if (op.kind === 'set') {
            batch.set(ref, op.data as Record<string, unknown>);
          } else {
            batch.delete(ref);
          }
        }
        await batch.commit();
      }, `facultyRegistrationIndex.sync[${i}]`);
    }

    return {
      indexedCount: entries.length,
      removedStaleCount: staleIndexDocIds.length,
      ambiguousEntryCount,
      updatedAt: meta.updatedAt,
    };
  },

  async saveFacultyProfileWithSync(profile: FacultyProfile, user: AuthUser): Promise<void> {
    if (user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can manage Faculty Master records.');
    }
    const normalized = normalizeFacultyProfileRecord(profile);
    await examRepository.saveFacultyProfile(normalized);
    if (!isCloudSyncEnabled(user)) return;
    if (!isOnline()) {
      await queueMutation('facultyProfiles', normalized.id, 'upsert', normalized);
      return;
    }
    try {
      await executeWithPermissionRetry(
        () => setDoc(doc(db, 'facultyProfiles', normalized.id), stripUndefined(normalized)),
        `facultyProfiles/${normalized.id}`
      );
      await examRepository.removePendingSync(`facultyProfiles:${normalized.id}`);
    } catch (err) {
      await queueMutation(
        'facultyProfiles',
        normalized.id,
        'upsert',
        normalized,
        undefined,
        String(err)
      );
    }
  },

  async saveFacultyProfilesBulkWithSync(profiles: FacultyProfile[], user: AuthUser): Promise<void> {
    if (user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can import Faculty Master records.');
    }
    if (profiles.length === 0) return;
    const normalized = profiles.map(normalizeFacultyProfileRecord);
    await examRepository.saveFacultyProfilesBulk(normalized);
    if (!isCloudSyncEnabled(user)) return;
    if (isOnline()) {
      await refreshIdTokenForFirestoreWrite();
    }
    for (const p of normalized) {
      if (!isOnline()) {
        await queueMutation('facultyProfiles', p.id, 'upsert', p);
      } else {
        try {
          await executeWithPermissionRetry(
            () => setDoc(doc(db, 'facultyProfiles', p.id), stripUndefined(p)),
            `facultyProfiles/${p.id}`
          );
          await examRepository.removePendingSync(`facultyProfiles:${p.id}`);
        } catch (err) {
          await queueMutation('facultyProfiles', p.id, 'upsert', p, undefined, String(err));
        }
      }
    }
  },

  async syncRegisteredFacultyUsers(
    existingProfiles: FacultyProfile[],
    adminUser: AuthUser
  ): Promise<{ imported: number; linked: number }> {
    if (adminUser.role !== 'admin' || !isCloudSyncEnabled(adminUser) || !isOnline()) {
      return { imported: 0, linked: 0 };
    }
    const usersSnap = await getDocs(query(collection(db, 'users'), limit(300)));
    const now = new Date().toISOString();
    const actor = adminUser.displayName || adminUser.username;
    const toSave: FacultyProfile[] = [];
    const usedCodeKeys = new Set<string>(
      existingProfiles.map((p) => facultyIdKey(p.facultyCode)).filter(Boolean)
    );
    let imported = 0;
    let linked = 0;

    const allocateUniqueFacultyCode = (seed: string): string => {
      const cleaned = seed.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const base = cleaned ? `FAC-${cleaned.slice(0, 8)}` : 'FAC-USER';
      if (!usedCodeKeys.has(facultyIdKey(base))) {
        usedCodeKeys.add(facultyIdKey(base));
        return base;
      }
      let suffix = 2;
      while (usedCodeKeys.has(facultyIdKey(`${base}-${suffix}`))) {
        suffix++;
      }
      const candidate = `${base}-${suffix}`;
      usedCodeKeys.add(facultyIdKey(candidate));
      return candidate;
    };

    for (const uDoc of usersSnap.docs) {
      const u = uDoc.data() as {
        uid?: string;
        email?: string;
        displayName?: string;
        username?: string;
        facultyCode?: string;
        role?: string;
      };
      if (!u.email || u.role === 'admin') continue;
      const emailLower = u.email.trim().toLowerCase();
      const userCodeKey = facultyIdKey(u.facultyCode);
      const match = existingProfiles.find(
        (p) =>
          (u.uid && p.authUid === u.uid) ||
          (userCodeKey && facultyIdKey(p.facultyCode) === userCodeKey) ||
          p.email.toLowerCase() === emailLower
      );
      if (match) {
        // Preserve existing Faculty ID; link authUid and align username with Faculty ID
        const canonicalCode = normalizeFacultyId(match.facultyCode);
        const needsLink = Boolean(u.uid && match.authUid !== u.uid);
        const needsUsernameAlign = Boolean(canonicalCode && match.username !== canonicalCode);
        if (needsLink || needsUsernameAlign) {
          toSave.push({
            ...match,
            facultyCode: canonicalCode || match.facultyCode,
            username: canonicalCode || match.username,
            authUid: u.uid || match.authUid || null,
            updatedBy: actor,
            updatedAt: now,
          });
          if (needsLink) linked++;
        }
      } else {
        const preferredCode = normalizeFacultyId(u.facultyCode);
        const facultyCode =
          preferredCode && !usedCodeKeys.has(facultyIdKey(preferredCode))
            ? (usedCodeKeys.add(facultyIdKey(preferredCode)), preferredCode)
            : allocateUniqueFacultyCode(u.username || emailLower.split('@')[0] || 'FAC');
        toSave.push({
          id: generateId('fac'),
          facultyCode,
          fullName: u.displayName || facultyCode,
          email: emailLower,
          // Canonical single username = Faculty ID
          username: facultyCode,
          authUid: u.uid || null,
          department: 'SRM College of Pharmacy',
          designation: 'Faculty',
          active: true,
          createdBy: actor,
          createdAt: now,
          updatedBy: actor,
          updatedAt: now,
        });
        imported++;
      }
    }

    if (toSave.length > 0) {
      await syncEngine.saveFacultyProfilesBulkWithSync(toSave, adminUser);
    }
    return { imported, linked };
  },

  async saveSubjectMappingWithSync(
    mapping: CurriculumSubjectMapping,
    adminUser: AuthUser
  ): Promise<CurriculumSubjectMapping> {
    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can save subject curriculum mappings.');
    }
    await examRepository.saveSubjectMapping(mapping);
    if (!isCloudSyncEnabled(adminUser)) return mapping;
    if (!isOnline()) {
      await queueMutation('subjectMappings', mapping.id, 'upsert', mapping);
      return mapping;
    }
    try {
      await setDoc(doc(db, 'subjectMappings', mapping.id), stripUndefined(mapping));
      await examRepository.removePendingSync(`subjectMappings:${mapping.id}`);
    } catch (err) {
      await queueMutation('subjectMappings', mapping.id, 'upsert', mapping, undefined, String(err));
    }
    return mapping;
  },

  async deleteSubjectMappingWithSync(id: string, adminUser: AuthUser): Promise<void> {
    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can delete subject curriculum mappings.');
    }
    await examRepository.deleteSubjectMapping(id);
    if (!isCloudSyncEnabled(adminUser)) return;
    if (!isOnline()) {
      await queueMutation('subjectMappings', id, 'delete');
      return;
    }
    try {
      await deleteDoc(doc(db, 'subjectMappings', id));
      await examRepository.removePendingSync(`subjectMappings:${id}`);
    } catch (err) {
      await queueMutation('subjectMappings', id, 'delete', undefined, undefined, String(err));
    }
  },

  async saveAllocationWithSync(allocation: SubjectAllocation, user: AuthUser): Promise<void> {
    if (user.role !== 'admin') {
      throw new Error('Only administrators can modify faculty allocations.');
    }
    const elig = classifyAllocationRecordEligibility(allocation, null);
    if (!elig.eligible) {
      throw new Error(
        elig.reason ||
          `Cannot save allocation for ${allocation.subjectCode}: Practical and Research Project subjects are excluded from Faculty Allocation.`
      );
    }
    const sanitizedAllocation = sanitizeAllocationForFirestore(allocation);
    await examRepository.saveAllocation(sanitizedAllocation);
    if (!isCloudSyncEnabled(user)) return;
    if (!isOnline()) {
      await queueMutation('allocations', sanitizedAllocation.id, 'upsert', sanitizedAllocation);
      return;
    }
    try {
      await executeWithPermissionRetry(
        () => setDoc(doc(db, 'allocations', sanitizedAllocation.id), sanitizedAllocation),
        `allocations/${sanitizedAllocation.id}`
      );
      await examRepository.removePendingSync(`allocations:${sanitizedAllocation.id}`);
    } catch (err) {
      await queueMutation(
        'allocations',
        sanitizedAllocation.id,
        'upsert',
        sanitizedAllocation,
        undefined,
        String(err)
      );
      throw err;
    }
  },

  /**
   * Persists eligible Theory institutional subject allotments in chunked Firestore writeBatches
   * (strictly rejecting any Practical / Research Project records), removes any stale invalid
   * Practical / Research Project allocation IDs passed in `deleteInvalidIds`, and performs a
   * real post-write Firestore readback so reconciliation counts reflect verified database state.
   */
  async persistImportedAllocationsWithSync(
    recordsToWrite: SubjectAllocation[],
    adminUser: AuthUser,
    deleteInvalidIds: string[] = []
  ): Promise<{
    writtenIds: string[];
    removedInvalidCount: number;
    failedWrites: { allocationId: string; courseCode: string; courseName: string; error: string }[];
    verifiedAllocations: SubjectAllocation[];
    cloudVerified: boolean;
  }> {
    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can import subject allotments.');
    }

    // Hard Theory-only enforcement + strict Firestore schema sanitization before any write
    const safeRecordsToWrite = recordsToWrite
      .filter((rec) => classifyAllocationRecordEligibility(rec, null).eligible)
      .map((rec) => sanitizeAllocationForFirestore(rec));

    const writtenIds: string[] = [];
    const failedWrites: {
      allocationId: string;
      courseCode: string;
      courseName: string;
      error: string;
    }[] = [];
    let removedInvalidCount = 0;

    const cloudEnabled = isCloudSyncEnabled(adminUser);
    const online = isOnline();

    // Ensure Firestore receives a fresh verified ID token before committing bulk Admin writes
    let tokenState: FirestoreTokenDiagnostic | undefined;
    if (cloudEnabled && online) {
      tokenState = await refreshIdTokenForFirestoreWrite();
    }

    // 1. Delete any stale invalid Practical / Research Project allocations first
    if (deleteInvalidIds.length > 0) {
      const uniqueDeleteIds = Array.from(new Set(deleteInvalidIds));
      if (cloudEnabled && online) {
        const CHUNK_SIZE = 40;
        for (let i = 0; i < uniqueDeleteIds.length; i += CHUNK_SIZE) {
          const chunk = uniqueDeleteIds.slice(i, i + CHUNK_SIZE);
          try {
            await executeWithPermissionRetry(async () => {
              const batch = writeBatch(db);
              for (const delId of chunk) {
                batch.delete(doc(db, 'allocations', delId));
              }
              await batch.commit();
            }, `allocations/batch_delete(${chunk.length})`);
            for (const delId of chunk) {
              await examRepository.deleteAllocation(delId);
              await examRepository.removePendingSync(`allocations:${delId}`);
              removedInvalidCount++;
            }
          } catch {
            for (const delId of chunk) {
              try {
                await executeWithPermissionRetry(
                  () => deleteDoc(doc(db, 'allocations', delId)),
                  `allocations/${delId}`
                );
                await examRepository.deleteAllocation(delId);
                await examRepository.removePendingSync(`allocations:${delId}`);
                removedInvalidCount++;
              } catch {
                // Best-effort per-doc fallback
              }
            }
          }
        }
      } else {
        for (const delId of uniqueDeleteIds) {
          await examRepository.deleteAllocation(delId);
          removedInvalidCount++;
          if (cloudEnabled) {
            await queueMutation('allocations', delId, 'delete');
          }
        }
      }
    }

    // 2. Write eligible Theory allocation records (idempotent deterministic IDs — zero duplicates)
    if (safeRecordsToWrite.length > 0) {
      if (cloudEnabled && online) {
        const CHUNK_SIZE = 40;
        for (let i = 0; i < safeRecordsToWrite.length; i += CHUNK_SIZE) {
          const chunk = safeRecordsToWrite.slice(i, i + CHUNK_SIZE);
          try {
            await executeWithPermissionRetry(async () => {
              const batch = writeBatch(db);
              for (const rec of chunk) {
                batch.set(doc(db, 'allocations', rec.id), rec);
              }
              await batch.commit();
            }, `allocations/batch_set(${chunk.length})`);
            await examRepository.saveAllocationsBulk(chunk);
            for (const rec of chunk) {
              await examRepository.removePendingSync(`allocations:${rec.id}`);
              writtenIds.push(rec.id);
            }
          } catch {
            for (const rec of chunk) {
              const docPath = `allocations/${rec.id}`;
              try {
                await executeWithPermissionRetry(
                  () => setDoc(doc(db, 'allocations', rec.id), rec),
                  docPath
                );
                await examRepository.saveAllocation(rec);
                await examRepository.removePendingSync(`allocations:${rec.id}`);
                writtenIds.push(rec.id);
              } catch (docErr) {
                const msg = formatFirestoreWriteError(docErr, docPath, tokenState);
                failedWrites.push({
                  allocationId: rec.id,
                  courseCode: rec.subjectCode,
                  courseName: rec.subjectName || rec.subjectCode,
                  error: msg,
                });
              }
            }
          }
        }
      } else {
        await examRepository.saveAllocationsBulk(safeRecordsToWrite);
        for (const rec of safeRecordsToWrite) {
          writtenIds.push(rec.id);
          if (cloudEnabled) {
            await queueMutation('allocations', rec.id, 'upsert', rec);
          }
        }
      }
    }

    // 3. Real post-write readback verification against Firestore when online
    let cloudVerified = false;
    let verifiedAllocations: SubjectAllocation[];

    if (cloudEnabled && online) {
      try {
        const snap = await getDocs(query(collection(db, 'allocations'), limit(500)));
        verifiedAllocations = snap.docs.map((d) => d.data() as SubjectAllocation);
        const localAllocs = await examRepository.listAllocations();
        const remoteIdSet = new Set(verifiedAllocations.map((a) => a.id));
        for (const local of localAllocs) {
          if (!remoteIdSet.has(local.id)) {
            await examRepository.deleteAllocation(local.id);
          }
        }
        if (verifiedAllocations.length > 0) {
          await examRepository.saveAllocationsBulk(verifiedAllocations);
        }
        cloudVerified = true;
      } catch {
        verifiedAllocations = await examRepository.listAllocations();
      }
    } else {
      verifiedAllocations = await examRepository.listAllocations();
    }

    return {
      writtenIds,
      removedInvalidCount,
      failedWrites,
      verifiedAllocations,
      cloudVerified,
    };
  },

  /**
   * Executes the Admin existing-data audit cleanup across Firestore & IndexedDB:
   * - Deletes all invalid Practical and Research Project allocations from `/allocations`.
   * - Updates valid Theory allocations that can now be auto-linked to official Academic Curriculum subjects.
   * - Strips any invalid non-Theory entries from unpublished `/allocationDrafts`.
   * Strictly preserves Faculty Master, credentials, Academic Curriculum, and exam/question-bank records.
   */
  async cleanupAndReconcilePersistedAllocationsWithSync(params: {
    invalidAllocationIdsToDelete: string[];
    autoLinkedTheoryUpdates: SubjectAllocation[];
    cleanedDrafts: AllocationDraft[];
    adminUser: AuthUser;
  }): Promise<{
    deletedCount: number;
    updatedTheoryCount: number;
    cleanedDraftsCount: number;
    verifiedAllocations: SubjectAllocation[];
    cloudVerified: boolean;
  }> {
    const {
      invalidAllocationIdsToDelete,
      autoLinkedTheoryUpdates,
      cleanedDrafts,
      adminUser,
    } = params;

    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can audit and clean faculty allocations.');
    }

    const persistRes = await syncEngine.persistImportedAllocationsWithSync(
      autoLinkedTheoryUpdates,
      adminUser,
      invalidAllocationIdsToDelete
    );

    let cleanedDraftsCount = 0;
    for (const draft of cleanedDrafts) {
      await syncEngine.saveAllocationDraftWithSync(draft, adminUser);
      cleanedDraftsCount++;
    }

    return {
      deletedCount: persistRes.removedInvalidCount,
      updatedTheoryCount: persistRes.writtenIds.length,
      cleanedDraftsCount,
      verifiedAllocations: persistRes.verifiedAllocations,
      cloudVerified: persistRes.cloudVerified,
    };
  },

  /**
   * Explicitly publishes one or more verified imported subject allocations so they become
   * active in Faculty Portal (`approved: true`, `allocationStatus: 'published'`), replacing
   * the unpublished imported record without creating duplicates and recording an immutable
   * AllocationHistoryRecord snapshot per affected academic context.
   */
  async publishImportedAllocationsWithSync(params: {
    targetAllocations: SubjectAllocation[];
    facultyProfiles: FacultyProfile[];
    subjects: Subject[];
    existingAllocations: SubjectAllocation[];
    existingHistory: AllocationHistoryRecord[];
    subjectActivations?: SubjectActivation[];
    adminUser: AuthUser;
    notes?: string;
  }): Promise<{
    publishedCount: number;
    publishedAllocations: SubjectAllocation[];
    historyRecords: AllocationHistoryRecord[];
    skippedReasons: { courseCode: string; reason: string }[];
  }> {
    const {
      targetAllocations,
      facultyProfiles,
      subjects,
      existingAllocations,
      existingHistory,
      subjectActivations = [],
      adminUser,
      notes,
    } = params;

    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can publish faculty allocations.');
    }

    const now = new Date().toISOString();
    const actor = (adminUser.displayName || adminUser.username || 'Admin').slice(0, 160);
    const facultyById = new Map(facultyProfiles.map((f) => [f.id, f]));
    const subjectById = new Map(subjects.map((s) => [s.id, s]));

    const publishedAllocations: SubjectAllocation[] = [];
    const staleImportedIdsToDelete: string[] = [];
    const skippedReasons: { courseCode: string; reason: string }[] = [];

    // Group ready records by contextKey to generate clean AllocationHistoryRecords
    const byContext = new Map<
      string,
      {
        programme: string;
        regulation: string;
        academicYear: string;
        batch: string;
        semester: number;
        year: number;
        records: SubjectAllocation[];
      }
    >();

    for (const raw of targetAllocations) {
      const profile = raw.facultyProfileId ? facultyById.get(raw.facultyProfileId) ?? null : null;
      if (!profile) {
        skippedReasons.push({
          courseCode: raw.subjectCode,
          reason: 'No active Faculty Master profile linked.',
        });
        continue;
      }
      if (!profile.active) {
        skippedReasons.push({
          courseCode: raw.subjectCode,
          reason: `Assigned faculty (${profile.fullName}) is inactive in Faculty Master.`,
        });
        continue;
      }
      const canonicalCode = normalizeFacultyId(profile.facultyCode);
      if (!canonicalCode) {
        skippedReasons.push({
          courseCode: raw.subjectCode,
          reason: `Assigned faculty (${profile.fullName}) is missing a Faculty ID.`,
        });
        continue;
      }
      const sub = raw.subjectId ? subjectById.get(raw.subjectId) ?? null : null;
      if (!sub) {
        skippedReasons.push({
          courseCode: raw.subjectCode,
          reason: 'Curriculum subject mapping is required before publishing.',
        });
        continue;
      }
      const subElig = classifyAllocationSubjectEligibility({ subject: sub });
      if (!subElig.eligible) {
        skippedReasons.push({
          courseCode: raw.subjectCode,
          reason:
            subElig.reason ||
            'Practical and Research Project subjects are excluded from Faculty Allocation.',
        });
        continue;
      }
      const programme = (raw.programme || '').trim();
      const regulation = (raw.regulation || '').trim();
      const academicYear = (raw.academicYear || '').trim();
      const batch = (raw.batch || '').trim();
      const semester = raw.semester ?? sub.semester;
      if (!programme || !regulation || !academicYear || !batch || !semester) {
        skippedReasons.push({
          courseCode: raw.subjectCode,
          reason: 'Academic Context (Programme, Regulation, Academic Year, Batch, Semester) must be confirmed before publishing.',
        });
        continue;
      }
      if (!isSubjectActiveForExamContext(sub, subjectActivations, academicYear, batch)) {
        skippedReasons.push({
          courseCode: raw.subjectCode,
          reason: `Subject is currently marked Inactive in Subject Management for AY ${academicYear} (Batch ${batch}). Activate it for this batch before publishing new allocations.`,
        });
        continue;
      }

      const year = raw.year ?? sub.year ?? Math.ceil(semester / 2);
      const contextKey = buildAllocationContextKey({
        programme,
        regulation,
        academicYear,
        batch,
        semester,
      });

      const canonicalDocId = buildAllocationDocId(contextKey, sub.id);
      const facultyUid = buildDeterministicFacultyUid(canonicalCode || profile.username, profile.authUid);

      const priorContextHistory = existingHistory.filter((h) => h.contextKey === contextKey);
      const priorPublishedInContext = existingAllocations.filter(
        (a) => a.approved && (!a.allocationStatus || a.allocationStatus === 'published') && a.contextKey === contextKey
      );
      const maxVersion = Math.max(
        0,
        ...priorContextHistory.map((h) => h.publishedVersion),
        ...priorPublishedInContext.map((a) => a.publishedVersion ?? 1)
      );
      const nextVersion = maxVersion + 1;

      const publishedRecord: SubjectAllocation = {
        ...raw,
        id: canonicalDocId,
        contextKey,
        programme,
        regulation,
        year,
        semester,
        facultyProfileId: profile.id,
        facultyCode: canonicalCode,
        facultyUid,
        facultyEmail: profile.email.toLowerCase().slice(0, 254),
        facultyUsername: canonicalCode,
        facultyDisplayName: profile.fullName.slice(0, 160),
        subjectId: sub.id,
        subjectCode: sub.code.slice(0, 40),
        subjectName: sub.name.slice(0, 260),
        credits: sub.credits,
        batch,
        academicYear,
        approved: true,
        allocationStatus: 'published',
        publishedVersion: nextVersion,
        curriculumMappingStatus: 'matched',
        academicContextStatus: 'verified',
        updatedBy: actor,
        updatedAt: now,
        publishedBy: actor,
        publishedAt: now,
      };

      publishedAllocations.push(publishedRecord);
      if (raw.id !== canonicalDocId) {
        staleImportedIdsToDelete.push(raw.id);
      }

      const bucket = byContext.get(contextKey) ?? {
        programme,
        regulation,
        academicYear,
        batch,
        semester,
        year,
        records: [],
      };
      bucket.records.push(publishedRecord);
      byContext.set(contextKey, bucket);
    }

    if (publishedAllocations.length === 0) {
      return {
        publishedCount: 0,
        publishedAllocations: [],
        historyRecords: [],
        skippedReasons,
      };
    }

    const historyRecords: AllocationHistoryRecord[] = [];
    for (const [contextKey, bucket] of byContext.entries()) {
      const priorContextHistory = existingHistory.filter((h) => h.contextKey === contextKey);
      const version = Math.max(
        1,
        ...bucket.records.map((r) => r.publishedVersion ?? 1),
        ...priorContextHistory.map((h) => h.publishedVersion + 1)
      );

      // Merge newly published records with existing active published allocations in the same context
      const mergedEntriesBySub = new Map<string, AllocationHistoryEntry>();
      for (const ex of existingAllocations) {
        if (
          ex.approved &&
          (!ex.allocationStatus || ex.allocationStatus === 'published') &&
          ex.contextKey === contextKey &&
          ex.subjectId
        ) {
          mergedEntriesBySub.set(ex.subjectId, {
            subjectId: ex.subjectId,
            subjectCode: ex.subjectCode,
            subjectName: ex.subjectName || ex.subjectCode,
            year: ex.year ?? bucket.year,
            semester: ex.semester ?? bucket.semester,
            credits: ex.credits ?? 3,
            facultyProfileId: ex.facultyProfileId || '',
            facultyCode: ex.facultyCode || ex.facultyUsername,
            facultyUid: ex.facultyUid,
            facultyEmail: ex.facultyEmail,
            facultyUsername: ex.facultyUsername,
            facultyDisplayName: ex.facultyDisplayName || ex.facultyUsername,
            allocationStatus: 'published',
          });
        }
      }
      for (const pub of bucket.records) {
        pub.publishedVersion = version;
        mergedEntriesBySub.set(pub.subjectId, {
          subjectId: pub.subjectId,
          subjectCode: pub.subjectCode,
          subjectName: pub.subjectName || pub.subjectCode,
          year: pub.year ?? bucket.year,
          semester: pub.semester ?? bucket.semester,
          credits: pub.credits ?? 3,
          facultyProfileId: pub.facultyProfileId || '',
          facultyCode: pub.facultyCode || pub.facultyUsername,
          facultyUid: pub.facultyUid,
          facultyEmail: pub.facultyEmail,
          facultyUsername: pub.facultyUsername,
          facultyDisplayName: pub.facultyDisplayName || pub.facultyUsername,
          allocationStatus: 'published',
        });
      }

      historyRecords.push({
        id: buildAllocationHistoryId(contextKey, version),
        contextKey,
        programme: bucket.programme,
        regulation: bucket.regulation,
        academicYear: bucket.academicYear,
        batch: bucket.batch,
        year: bucket.year,
        semester: bucket.semester,
        publishedVersion: version,
        allocationStatus: 'published',
        entries: Array.from(mergedEntriesBySub.values()),
        createdBy: priorContextHistory[0]?.createdBy || actor,
        modifiedBy: actor,
        publishedBy: actor,
        createdAt: priorContextHistory[0]?.createdAt || now,
        updatedAt: now,
        publishedAt: now,
        notes: notes?.trim() ? notes.trim() : 'Published from imported institutional subject allotments',
      });
    }

    // Persist locally first
    for (const staleId of staleImportedIdsToDelete) {
      await examRepository.deleteAllocation(staleId);
    }
    await examRepository.saveAllocationsBulk(publishedAllocations);
    await examRepository.saveAllocationHistoryBulk(historyRecords);

    // Sync to Firestore
    if (isCloudSyncEnabled(adminUser)) {
      for (const staleId of staleImportedIdsToDelete) {
        if (!isOnline()) {
          await queueMutation('allocations', staleId, 'delete');
        } else {
          try {
            await executeWithPermissionRetry(
              () => deleteDoc(doc(db, 'allocations', staleId)),
              `allocations/${staleId}`
            );
            await examRepository.removePendingSync(`allocations:${staleId}`);
          } catch (err) {
            await queueMutation('allocations', staleId, 'delete', undefined, undefined, String(err));
          }
        }
      }
      for (const rec of publishedAllocations) {
        const cleanRec = sanitizeAllocationForFirestore(rec);
        if (!isOnline()) {
          await queueMutation('allocations', cleanRec.id, 'upsert', cleanRec);
        } else {
          try {
            await executeWithPermissionRetry(
              () => setDoc(doc(db, 'allocations', cleanRec.id), cleanRec),
              `allocations/${cleanRec.id}`
            );
            await examRepository.removePendingSync(`allocations:${cleanRec.id}`);
          } catch (err) {
            await queueMutation('allocations', cleanRec.id, 'upsert', cleanRec, undefined, String(err));
          }
        }
      }
      for (const hist of historyRecords) {
        if (!isOnline()) {
          await queueMutation('allocationHistory', hist.id, 'upsert', hist);
        } else {
          try {
            await setDoc(doc(db, 'allocationHistory', hist.id), stripUndefined(hist));
            await examRepository.removePendingSync(`allocationHistory:${hist.id}`);
          } catch (err) {
            await queueMutation('allocationHistory', hist.id, 'upsert', hist, undefined, String(err));
          }
        }
      }
    }

    return {
      publishedCount: publishedAllocations.length,
      publishedAllocations,
      historyRecords,
      skippedReasons,
    };
  },

  /**
   * Reassigns the primary faculty member on an existing eligible Theory subject allocation
   * (whether currently published or unpublished) in-place without creating duplicate allocation
   * records or modifying Faculty Master / Academic Curriculum / historical exam records.
   *
   * - For published allocations: preserves published status, increments publishedVersion,
   *   immediately grants Faculty Portal access to the new faculty, and immediately removes
   *   active allocation access for the previous faculty while preserving historical authorship.
   * - Records an immutable audit entry in `allocationHistory` capturing previous faculty,
   *   new faculty, subject, academic context, administrator, and timestamp.
   */
  async reassignFacultyAllocationWithSync(params: {
    allocation: SubjectAllocation;
    newFaculty: FacultyProfile | null;
    subjects: Subject[];
    existingAllocations: SubjectAllocation[];
    existingHistory: AllocationHistoryRecord[];
    adminUser: AuthUser;
    reason?: string;
  }): Promise<{
    updatedAllocation: SubjectAllocation;
    historyRecord: AllocationHistoryRecord;
    previousFacultyLabel: string;
    newFacultyLabel: string;
  }> {
    const {
      allocation,
      newFaculty,
      subjects,
      existingAllocations,
      existingHistory,
      adminUser,
      reason,
    } = params;

    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can reassign faculty allocations.');
    }

    const linkedSubject = allocation.subjectId
      ? subjects.find((s) => s.id === allocation.subjectId) ?? null
      : null;
    const elig = classifyAllocationRecordEligibility(allocation, linkedSubject);
    if (!elig.eligible) {
      throw new Error(
        elig.reason ||
          'Practical and Research Project subjects are excluded from Faculty Allocation.'
      );
    }

    const wasPublished = isPublishedActiveAllocation(allocation);

    if (wasPublished && !newFaculty) {
      throw new Error(
        'A published allocation must remain assigned to an active faculty member. Use Unpublish to revoke active portal access.'
      );
    }

    if (newFaculty) {
      if (!newFaculty.active) {
        throw new Error(
          `Cannot assign inactive faculty member (${newFaculty.fullName}). Select an active Faculty Master profile.`
        );
      }
      if (!normalizeFacultyId(newFaculty.facultyCode)) {
        throw new Error(
          `Selected faculty member (${newFaculty.fullName}) is missing a Faculty ID in Faculty Master.`
        );
      }
    }

    const now = new Date().toISOString();
    const actor = (adminUser.displayName || adminUser.username || 'Admin').slice(0, 160);

    const previousFacultyLabel = allocation.facultyProfileId || allocation.facultyDisplayName || allocation.facultyCode
      ? formatFacultyDisplayWithId(
          allocation.facultyDisplayName,
          allocation.facultyCode,
          allocation.facultyUsername
        )
      : 'Not Allocated';

    const canonicalNewCode = newFaculty ? normalizeFacultyId(newFaculty.facultyCode) : '';
    const newFacultyLabel = newFaculty
      ? formatFacultyDisplayWithId(newFaculty.fullName, canonicalNewCode, newFaculty.username)
      : 'Not Allocated';

    const hasRealContext = Boolean(
      allocation.programme?.trim() &&
        allocation.regulation?.trim() &&
        allocation.academicYear?.trim() &&
        allocation.batch?.trim() &&
        (allocation.semester ?? linkedSubject?.semester)
    );

    const effectiveProgramme = (allocation.programme || linkedSubject?.programme || '').trim();
    const effectiveRegulation = (allocation.regulation || linkedSubject?.regulation || '').trim();
    const effectiveAY = (allocation.academicYear || linkedSubject?.academicYear || '').trim();
    const effectiveBatch = (allocation.batch || '').trim();
    const effectiveSemester = Math.min(
      16,
      Math.max(1, Number(allocation.semester ?? linkedSubject?.semester ?? 1))
    );
    const effectiveYear = Math.min(
      8,
      Math.max(1, Number(allocation.year ?? linkedSubject?.year ?? Math.ceil(effectiveSemester / 2)))
    );

    const realContextKey = hasRealContext
      ? allocation.contextKey ||
        buildAllocationContextKey({
          programme: effectiveProgramme,
          regulation: effectiveRegulation,
          academicYear: effectiveAY,
          batch: effectiveBatch,
          semester: effectiveSemester,
        })
      : null;

    const historyContextKey =
      wasPublished && realContextKey
        ? realContextKey
        : `audit_reassign_${sanitizeFirestoreIdSegment(allocation.id).slice(0, 88)}`;

    const priorContextHistory = existingHistory.filter((h) => h.contextKey === historyContextKey);
    const priorPublishedInContext =
      wasPublished && realContextKey
        ? existingAllocations.filter(
            (a) => isPublishedActiveAllocation(a) && a.contextKey === realContextKey
          )
        : [];
    const maxVersion = Math.max(
      0,
      ...priorContextHistory.map((h) => h.publishedVersion),
      ...priorPublishedInContext.map((a) => a.publishedVersion ?? 1)
    );
    const nextVersion = Math.min(1000, maxVersion + 1);

    const updatedAllocation: SubjectAllocation = {
      ...allocation,
      facultyProfileId: newFaculty ? newFaculty.id : undefined,
      facultyCode: newFaculty ? canonicalNewCode : undefined,
      facultyUid: newFaculty
        ? buildDeterministicFacultyUid(canonicalNewCode || newFaculty.username, newFaculty.authUid)
        : '',
      facultyEmail: newFaculty ? newFaculty.email.toLowerCase().slice(0, 254) : '',
      facultyUsername: newFaculty ? canonicalNewCode : '',
      facultyDisplayName: newFaculty ? newFaculty.fullName.slice(0, 160) : undefined,
      matchStatus: newFaculty ? 'admin_resolved' : 'not_allocated',
      approved: wasPublished,
      allocationStatus: wasPublished
        ? 'published'
        : newFaculty
        ? 'draft'
        : 'not_allocated',
      publishedVersion: wasPublished ? nextVersion : allocation.publishedVersion,
      updatedBy: actor,
      updatedAt: now,
      publishedBy: wasPublished ? actor : allocation.publishedBy,
      publishedAt: wasPublished ? now : allocation.publishedAt,
    };

    // Build audit history snapshot (for published contexts include all active context entries)
    const entriesBySub = new Map<string, AllocationHistoryEntry>();
    if (wasPublished && realContextKey) {
      for (const ex of existingAllocations) {
        if (
          ex.id !== updatedAllocation.id &&
          isPublishedActiveAllocation(ex) &&
          ex.contextKey === realContextKey &&
          ex.subjectId
        ) {
          entriesBySub.set(ex.subjectId, {
            subjectId: ex.subjectId,
            subjectCode: ex.subjectCode,
            subjectName: ex.subjectName || ex.subjectCode,
            year: ex.year ?? effectiveYear,
            semester: ex.semester ?? effectiveSemester,
            credits: ex.credits ?? 3,
            facultyProfileId: ex.facultyProfileId || '',
            facultyCode: ex.facultyCode || ex.facultyUsername,
            facultyUid: ex.facultyUid,
            facultyEmail: ex.facultyEmail,
            facultyUsername: ex.facultyUsername,
            facultyDisplayName: ex.facultyDisplayName || ex.facultyUsername,
            allocationStatus: 'published',
          });
        }
      }
    }

    entriesBySub.set(updatedAllocation.subjectId || updatedAllocation.subjectCode, {
      subjectId: updatedAllocation.subjectId || updatedAllocation.id,
      subjectCode: updatedAllocation.subjectCode,
      subjectName: updatedAllocation.subjectName || updatedAllocation.subjectCode,
      year: effectiveYear,
      semester: effectiveSemester,
      credits: updatedAllocation.credits ?? linkedSubject?.credits ?? 3,
      facultyProfileId: updatedAllocation.facultyProfileId || '',
      facultyCode: updatedAllocation.facultyCode || updatedAllocation.facultyUsername || 'UNASSIGNED',
      facultyUid: updatedAllocation.facultyUid || 'unassigned',
      facultyEmail: updatedAllocation.facultyEmail || '',
      facultyUsername: updatedAllocation.facultyUsername || 'unassigned',
      facultyDisplayName: updatedAllocation.facultyDisplayName || 'Not Allocated',
      allocationStatus: 'published',
    });

    const trimmedReason = reason?.trim();
    const auditNote = [
      `Faculty Reassignment (${wasPublished ? 'Published' : 'Unpublished'}):`,
      `${updatedAllocation.subjectCode} (${updatedAllocation.subjectName || updatedAllocation.subjectCode})`,
      `reassigned from ${previousFacultyLabel} to ${newFacultyLabel}`,
      `by ${actor} on ${now}.`,
      trimmedReason ? `Reason: ${trimmedReason}` : '',
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 990);

    const historyRecord: AllocationHistoryRecord = {
      id: buildAllocationHistoryId(historyContextKey, nextVersion),
      contextKey: historyContextKey,
      programme: (effectiveProgramme || 'Context Pending').slice(0, 120),
      regulation: (effectiveRegulation || 'Context Pending').slice(0, 120),
      academicYear: (effectiveAY || 'Context Pending').slice(0, 40),
      batch: (effectiveBatch || 'Context Pending').slice(0, 64),
      year: effectiveYear,
      semester: effectiveSemester,
      publishedVersion: nextVersion,
      allocationStatus: 'published',
      entries: Array.from(entriesBySub.values()).slice(0, 100),
      createdBy: priorContextHistory[0]?.createdBy || actor,
      modifiedBy: actor,
      publishedBy: actor,
      createdAt: priorContextHistory[0]?.createdAt || now,
      updatedAt: now,
      publishedAt: now,
      notes: auditNote,
    };

    // Persist locally first
    await examRepository.saveAllocation(updatedAllocation);
    await examRepository.saveAllocationHistory(historyRecord);

    // Sync to Firestore
    if (isCloudSyncEnabled(adminUser)) {
      if (!isOnline()) {
        await queueMutation('allocations', updatedAllocation.id, 'upsert', updatedAllocation);
        await queueMutation('allocationHistory', historyRecord.id, 'upsert', historyRecord);
      } else {
        const cleanUpdated = sanitizeAllocationForFirestore(updatedAllocation);
        try {
          await executeWithPermissionRetry(
            () => setDoc(doc(db, 'allocations', cleanUpdated.id), cleanUpdated),
            `allocations/${cleanUpdated.id}`
          );
          await examRepository.removePendingSync(`allocations:${cleanUpdated.id}`);
        } catch (err) {
          await queueMutation(
            'allocations',
            cleanUpdated.id,
            'upsert',
            cleanUpdated,
            undefined,
            String(err)
          );
        }
        try {
          await setDoc(doc(db, 'allocationHistory', historyRecord.id), stripUndefined(historyRecord));
          await examRepository.removePendingSync(`allocationHistory:${historyRecord.id}`);
        } catch (err) {
          await queueMutation(
            'allocationHistory',
            historyRecord.id,
            'upsert',
            historyRecord,
            undefined,
            String(err)
          );
        }
      }
    }

    return {
      updatedAllocation,
      historyRecord,
      previousFacultyLabel,
      newFacultyLabel,
    };
  },

  /**
   * Unpublishes one or more currently published eligible Theory allocations in-place
   * (`approved: false`, `allocationStatus: 'draft'`), immediately revoking Faculty Portal
   * access while retaining the allocation records and all historical questions/submissions.
   * Records an immutable audit trail entry in `allocationHistory`.
   */
  async unpublishAllocationsWithSync(params: {
    targetAllocations: SubjectAllocation[];
    subjects: Subject[];
    existingHistory: AllocationHistoryRecord[];
    adminUser: AuthUser;
    notes?: string;
  }): Promise<{
    unpublishedCount: number;
    unpublishedAllocations: SubjectAllocation[];
    historyRecords: AllocationHistoryRecord[];
    skippedReasons: { courseCode: string; reason: string }[];
  }> {
    const { targetAllocations, subjects, existingHistory, adminUser, notes } = params;

    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can unpublish faculty allocations.');
    }

    const now = new Date().toISOString();
    const actor = (adminUser.displayName || adminUser.username || 'Admin').slice(0, 160);
    const subjectById = new Map(subjects.map((s) => [s.id, s]));

    const unpublishedAllocations: SubjectAllocation[] = [];
    const skippedReasons: { courseCode: string; reason: string }[] = [];

    const byAuditContext = new Map<
      string,
      {
        programme: string;
        regulation: string;
        academicYear: string;
        batch: string;
        semester: number;
        year: number;
        records: SubjectAllocation[];
      }
    >();

    for (const raw of targetAllocations) {
      if (!isPublishedActiveAllocation(raw)) {
        skippedReasons.push({
          courseCode: raw.subjectCode,
          reason: 'Allocation is not currently published.',
        });
        continue;
      }
      const sub = raw.subjectId ? subjectById.get(raw.subjectId) ?? null : null;
      const elig = classifyAllocationRecordEligibility(raw, sub);
      if (!elig.eligible) {
        skippedReasons.push({
          courseCode: raw.subjectCode,
          reason:
            elig.reason ||
            'Practical and Research Project subjects are excluded from Faculty Allocation.',
        });
        continue;
      }

      const updated: SubjectAllocation = {
        ...raw,
        approved: false,
        allocationStatus: 'draft',
        updatedBy: actor,
        updatedAt: now,
      };
      unpublishedAllocations.push(updated);

      const programme = (raw.programme || sub?.programme || 'Context Pending').trim().slice(0, 120);
      const regulation = (raw.regulation || sub?.regulation || 'Context Pending').trim().slice(0, 120);
      const academicYear = (raw.academicYear || sub?.academicYear || 'Context Pending').trim().slice(0, 40);
      const batch = (raw.batch || 'Context Pending').trim().slice(0, 64);
      const semester = Math.min(16, Math.max(1, Number(raw.semester ?? sub?.semester ?? 1)));
      const year = Math.min(8, Math.max(1, Number(raw.year ?? sub?.year ?? Math.ceil(semester / 2))));
      const baseKey = raw.contextKey || buildAllocationContextKey({
        programme,
        regulation,
        academicYear,
        batch,
        semester,
      });
      const auditContextKey = `audit_unpub_${sanitizeFirestoreIdSegment(baseKey).slice(0, 88)}`;

      const bucket = byAuditContext.get(auditContextKey) ?? {
        programme,
        regulation,
        academicYear,
        batch,
        semester,
        year,
        records: [],
      };
      bucket.records.push(raw);
      byAuditContext.set(auditContextKey, bucket);
    }

    if (unpublishedAllocations.length === 0) {
      return {
        unpublishedCount: 0,
        unpublishedAllocations: [],
        historyRecords: [],
        skippedReasons,
      };
    }

    const historyRecords: AllocationHistoryRecord[] = [];
    for (const [auditContextKey, bucket] of byAuditContext.entries()) {
      const priorHistory = existingHistory.filter((h) => h.contextKey === auditContextKey);
      const maxVersion = Math.max(0, ...priorHistory.map((h) => h.publishedVersion));
      const nextVersion = Math.min(1000, maxVersion + 1);

      const codesSummary = bucket.records
        .map((r) => `${r.subjectCode} (${formatFacultyDisplayWithId(r.facultyDisplayName, r.facultyCode, r.facultyUsername)})`)
        .join(', ');
      const trimmedNote = notes?.trim();
      const auditNote = [
        `Allocation Unpublished (${bucket.records.length} subject${bucket.records.length === 1 ? '' : 's'}):`,
        codesSummary,
        `by ${actor} on ${now}. Faculty Portal access revoked until re-published.`,
        trimmedNote ? `Note: ${trimmedNote}` : '',
      ]
        .filter(Boolean)
        .join(' ')
        .slice(0, 990);

      historyRecords.push({
        id: buildAllocationHistoryId(auditContextKey, nextVersion),
        contextKey: auditContextKey,
        programme: bucket.programme,
        regulation: bucket.regulation,
        academicYear: bucket.academicYear,
        batch: bucket.batch,
        year: bucket.year,
        semester: bucket.semester,
        publishedVersion: nextVersion,
        allocationStatus: 'published',
        entries: bucket.records.slice(0, 100).map((r) => ({
          subjectId: r.subjectId || r.id,
          subjectCode: r.subjectCode,
          subjectName: r.subjectName || r.subjectCode,
          year: r.year ?? bucket.year,
          semester: r.semester ?? bucket.semester,
          credits: r.credits ?? 3,
          facultyProfileId: r.facultyProfileId || '',
          facultyCode: r.facultyCode || r.facultyUsername || 'UNASSIGNED',
          facultyUid: r.facultyUid || 'unassigned',
          facultyEmail: r.facultyEmail || '',
          facultyUsername: r.facultyUsername || 'unassigned',
          facultyDisplayName: r.facultyDisplayName || r.facultyUsername || 'Not Allocated',
          allocationStatus: 'published',
        })),
        createdBy: priorHistory[0]?.createdBy || actor,
        modifiedBy: actor,
        publishedBy: actor,
        createdAt: priorHistory[0]?.createdAt || now,
        updatedAt: now,
        publishedAt: now,
        notes: auditNote,
      });
    }

    await examRepository.saveAllocationsBulk(unpublishedAllocations);
    await examRepository.saveAllocationHistoryBulk(historyRecords);

    if (isCloudSyncEnabled(adminUser)) {
      for (const rec of unpublishedAllocations) {
        const cleanRec = sanitizeAllocationForFirestore(rec);
        if (!isOnline()) {
          await queueMutation('allocations', cleanRec.id, 'upsert', cleanRec);
        } else {
          try {
            await executeWithPermissionRetry(
              () => setDoc(doc(db, 'allocations', cleanRec.id), cleanRec),
              `allocations/${cleanRec.id}`
            );
            await examRepository.removePendingSync(`allocations:${cleanRec.id}`);
          } catch (err) {
            await queueMutation('allocations', cleanRec.id, 'upsert', cleanRec, undefined, String(err));
          }
        }
      }
      for (const hist of historyRecords) {
        if (!isOnline()) {
          await queueMutation('allocationHistory', hist.id, 'upsert', hist);
        } else {
          try {
            await setDoc(doc(db, 'allocationHistory', hist.id), stripUndefined(hist));
            await examRepository.removePendingSync(`allocationHistory:${hist.id}`);
          } catch (err) {
            await queueMutation('allocationHistory', hist.id, 'upsert', hist, undefined, String(err));
          }
        }
      }
    }

    return {
      unpublishedCount: unpublishedAllocations.length,
      unpublishedAllocations,
      historyRecords,
      skippedReasons,
    };
  },

  async deleteAllocationWithSync(id: string, user: AuthUser): Promise<void> {
    if (user.role !== 'admin') {
      throw new Error('Only administrators can delete faculty allocations.');
    }
    await examRepository.deleteAllocation(id);
    if (!isCloudSyncEnabled(user)) return;
    if (!isOnline()) {
      await queueMutation('allocations', id, 'delete');
      return;
    }
    try {
      await executeWithPermissionRetry(
        () => deleteDoc(doc(db, 'allocations', id)),
        `allocations/${id}`
      );
    } catch (err) {
      await queueMutation('allocations', id, 'delete', undefined, undefined, String(err));
    }
  },

  /**
   * Saves an Admin-only unpublished allocation draft. Never writes to `/allocations`
   * so Faculty Portal access remains completely unaffected until explicit publication.
   */
  async saveAllocationDraftWithSync(draft: AllocationDraft, adminUser: AuthUser): Promise<void> {
    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can save allocation drafts.');
    }
    if (!isCloudSyncEnabled(adminUser)) {
      await examRepository.saveAllocationDraft(draft);
      return;
    }
    if (!isOnline()) {
      throw new Error(
        'Cannot save allocation draft while offline. Reconnect to the network and retry — your unsaved edits remain on screen.'
      );
    }
    const tokenState = await refreshIdTokenForFirestoreWrite();
    const payload = stripUndefined(draft);
    try {
      await executeWithPermissionRetry(
        () => setDoc(doc(db, 'allocationDrafts', draft.id), payload),
        `allocationDrafts/${draft.id}`
      );
      const readback = await executeWithPermissionRetry(
        () => getDocFromServer(doc(db, 'allocationDrafts', draft.id)),
        `allocationDrafts/${draft.id} (readback)`
      );
      if (!readback.exists()) {
        throw new Error(
          `Allocation draft (${draft.id}) was not confirmed on Firestore server readback.`
        );
      }
    } catch (err) {
      throw new Error(formatFirestoreWriteError(err, `allocationDrafts/${draft.id}`, tokenState));
    }
    await examRepository.saveAllocationDraft(draft);
    await examRepository.removePendingSync(`allocationDrafts:${draft.id}`);
  },

  async deleteAllocationDraftWithSync(contextKey: string, adminUser: AuthUser): Promise<void> {
    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can clear allocation drafts.');
    }
    await examRepository.deleteAllocationDraft(contextKey);
    if (!isCloudSyncEnabled(adminUser)) return;
    if (!isOnline()) {
      await queueMutation('allocationDrafts', contextKey, 'delete');
      return;
    }
    try {
      await deleteDoc(doc(db, 'allocationDrafts', contextKey));
      await examRepository.removePendingSync(`allocationDrafts:${contextKey}`);
    } catch (err) {
      await queueMutation('allocationDrafts', contextKey, 'delete', undefined, undefined, String(err));
    }
  },

  /**
   * Validates and publishes the complete allocation for a specific academic context:
   * - Enforces uniqueness per Programme + Regulation + Academic Year + Batch + Semester + Subject ID
   * - Removes superseded/duplicate active records in that context so reassigned faculty lose access immediately
   * - Writes an immutable AllocationHistoryRecord version snapshot (never alters prior history)
   * - Clears the working AllocationDraft for this context
   */
  async publishAllocationContextWithSync(params: {
    context: ResolvedAllocationContext;
    contextSubjects: Subject[];
    entries: AllocationDraftEntry[];
    facultyProfiles: FacultyProfile[];
    existingAllocations: SubjectAllocation[];
    existingHistory: AllocationHistoryRecord[];
    allSubjects: Subject[];
    subjectActivations?: SubjectActivation[];
    adminUser: AuthUser;
    notes?: string;
  }): Promise<{
    publishedAllocations: SubjectAllocation[];
    historyRecord: AllocationHistoryRecord;
  }> {
    const {
      context,
      contextSubjects,
      entries,
      facultyProfiles,
      existingAllocations,
      existingHistory,
      allSubjects,
      subjectActivations = [],
      adminUser,
      notes,
    } = params;

    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can publish faculty allocations.');
    }

    const validation = validateAllocationForPublish(
      context,
      contextSubjects,
      entries,
      facultyProfiles,
      existingAllocations,
      subjectActivations
    );
    if (!validation.valid) {
      throw new Error(
        `Cannot publish allocation: ${validation.issues
          .map((i) => `${i.subjectCode}: ${i.reason}`)
          .join(' | ')}`
      );
    }

    const now = new Date().toISOString();
    const actor = adminUser.displayName || adminUser.username;
    const facultyById = new Map(facultyProfiles.map((f) => [f.id, f]));
    const entryBySubjectId = new Map(entries.map((e) => [e.subjectId, e]));

    const priorContextAllocs = getPublishedAllocationsForContext(
      existingAllocations,
      allSubjects,
      context
    );
    const priorHistoryForContext = existingHistory.filter(
      (h) => h.contextKey === context.contextKey
    );
    const maxVersion = Math.max(
      0,
      ...priorHistoryForContext.map((h) => h.publishedVersion),
      ...priorContextAllocs.map((a) => a.publishedVersion ?? 1)
    );
    const nextVersion = maxVersion + 1;

    const publishedAllocations: SubjectAllocation[] = [];
    const historyEntries: AllocationHistoryEntry[] = [];

    for (const sub of contextSubjects) {
      const entry = entryBySubjectId.get(sub.id)!;
      const profile = facultyById.get(entry.facultyProfileId!)!;
      const docId = buildAllocationDocId(context.contextKey, sub.id);
      const priorMatch = priorContextAllocs.find((a) => a.subjectId === sub.id);
      const canonicalCode = normalizeFacultyId(profile.facultyCode);
      const facultyUid = buildDeterministicFacultyUid(canonicalCode || profile.username, profile.authUid);

      const allocRecord: SubjectAllocation = {
        id: docId,
        contextKey: context.contextKey,
        programme: context.programme,
        regulation: context.regulation,
        year: sub.year,
        semester: context.semester,
        facultyProfileId: profile.id,
        facultyCode: canonicalCode,
        facultyUid,
        facultyEmail: profile.email.toLowerCase(),
        facultyUsername: canonicalCode,
        facultyDisplayName: profile.fullName,
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        credits: sub.credits,
        batch: context.batch,
        academicYear: context.academicYear,
        approved: true,
        allocationStatus: 'published',
        publishedVersion: nextVersion,
        createdBy: priorMatch?.createdBy || actor,
        createdAt: priorMatch?.createdAt || now,
        updatedBy: actor,
        updatedAt: now,
        publishedBy: actor,
        publishedAt: now,
      };

      publishedAllocations.push(allocRecord);
      historyEntries.push({
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        year: sub.year,
        semester: context.semester,
        credits: sub.credits,
        facultyProfileId: profile.id,
        facultyCode: canonicalCode,
        facultyUid,
        facultyEmail: profile.email.toLowerCase(),
        facultyUsername: canonicalCode,
        facultyDisplayName: profile.fullName,
        allocationStatus: 'published',
      });
    }

    const historyRecord: AllocationHistoryRecord = {
      id: buildAllocationHistoryId(context.contextKey, nextVersion),
      contextKey: context.contextKey,
      programme: context.programme,
      regulation: context.regulation,
      academicYear: context.academicYear,
      batch: context.batch,
      year: context.year,
      semester: context.semester,
      publishedVersion: nextVersion,
      allocationStatus: 'published',
      entries: historyEntries,
      createdBy: priorHistoryForContext[0]?.createdBy || actor,
      modifiedBy: actor,
      publishedBy: actor,
      createdAt: priorHistoryForContext[0]?.createdAt || now,
      updatedAt: now,
      publishedAt: now,
      notes: notes?.trim() ? notes.trim() : null,
    };

    // Clean up any legacy or superseded allocation doc IDs for this exact context,
    // plus any unpublished imported placeholder records belonging strictly to the same context
    const newDocIds = new Set(publishedAllocations.map((a) => a.id));
    const publishedSubIds = new Set(contextSubjects.map((s) => s.id));
    const publishedCodeKeys = new Set(
      contextSubjects.map((s) => s.code.trim().replace(/\s+/g, ' ').toUpperCase())
    );
    const subjectByIdMap = new Map(allSubjects.map((s) => [s.id, s]));
    const supersededImportedIds = existingAllocations
      .filter((a) => {
        if (isPublishedActiveAllocation(a) || newDocIds.has(a.id)) return false;
        const subMatch =
          (a.subjectId && publishedSubIds.has(a.subjectId)) ||
          publishedCodeKeys.has((a.subjectCode || '').trim().replace(/\s+/g, ' ').toUpperCase());
        if (!subMatch) return false;
        if (a.contextKey) return a.contextKey === context.contextKey;
        const linkedSub = a.subjectId ? subjectByIdMap.get(a.subjectId) : undefined;
        const aProg = a.programme || linkedSub?.programme || '';
        const aReg = a.regulation || linkedSub?.regulation || '';
        const aSem = a.semester ?? linkedSub?.semester;
        if (aProg && aProg !== context.programme) return false;
        if (aReg && aReg !== context.regulation) return false;
        if (a.academicYear && a.academicYear !== context.academicYear) return false;
        if (aSem !== undefined && aSem !== context.semester) return false;
        return true;
      })
      .map((a) => a.id);
    const staleDocIds = Array.from(
      new Set([
        ...priorContextAllocs.map((a) => a.id).filter((id) => !newDocIds.has(id)),
        ...supersededImportedIds,
      ])
    );

    // Server-authoritative Firestore write + readback verification.
    // On ANY failure, preserve the existing draft and abort before clearing drafts or local state.
    if (isCloudSyncEnabled(adminUser)) {
      if (!isOnline()) {
        throw new Error(
          'Cannot publish faculty allocations while offline. Your allocation draft has been preserved — reconnect and try again.'
        );
      }

      const tokenState = await refreshIdTokenForFirestoreWrite();

      // 1. Write all sanitized published allocations to Firestore
      for (const rec of publishedAllocations) {
        const cleanRec = sanitizeAllocationForFirestore(rec);
        try {
          await executeWithPermissionRetry(
            () => setDoc(doc(db, 'allocations', cleanRec.id), cleanRec),
            `allocations/${cleanRec.id}`
          );
        } catch (err) {
          throw new Error(
            `Publication halted on ${rec.subjectCode} (your draft has been preserved): ${formatFirestoreWriteError(
              err,
              `allocations/${cleanRec.id}`,
              tokenState
            )}`
          );
        }
      }

      // 2. Mandatory server readback verification for every published allocation
      for (const rec of publishedAllocations) {
        let readbackSnap;
        try {
          readbackSnap = await executeWithPermissionRetry(
            () => getDocFromServer(doc(db, 'allocations', rec.id)),
            `allocations/${rec.id} (publish readback)`
          );
        } catch (err) {
          throw new Error(
            `Server readback failed for ${rec.subjectCode} (your draft has been preserved): ${formatFirestoreWriteError(
              err,
              `allocations/${rec.id}`,
              tokenState
            )}`
          );
        }
        if (!readbackSnap.exists()) {
          throw new Error(
            `Published allocation for ${rec.subjectCode} was not found on Firestore server readback. Your draft has been preserved.`
          );
        }
        const serverData = readbackSnap.data() as SubjectAllocation;
        if (
          serverData.approved !== true ||
          serverData.allocationStatus !== 'published' ||
          serverData.facultyProfileId !== rec.facultyProfileId
        ) {
          throw new Error(
            `Server readback mismatch for ${rec.subjectCode}. Expected published faculty ${rec.facultyDisplayName}; your draft has been preserved.`
          );
        }
      }

      // 3. Write immutable AllocationHistoryRecord and verify on server
      try {
        await executeWithPermissionRetry(
          () =>
            setDoc(
              doc(db, 'allocationHistory', historyRecord.id),
              stripUndefined(historyRecord)
            ),
          `allocationHistory/${historyRecord.id}`
        );
        const histSnap = await executeWithPermissionRetry(
          () => getDocFromServer(doc(db, 'allocationHistory', historyRecord.id)),
          `allocationHistory/${historyRecord.id} (readback)`
        );
        if (!histSnap.exists()) {
          throw new Error('Allocation history snapshot was not confirmed on Firestore server readback.');
        }
      } catch (err) {
        throw new Error(
          `Allocation history write failed (your draft has been preserved): ${formatFirestoreWriteError(
            err,
            `allocationHistory/${historyRecord.id}`,
            tokenState
          )}`
        );
      }

      // 4. Clean up superseded stale allocation docs in this context & clear draft only after server confirmation
      for (const staleId of staleDocIds) {
        try {
          await executeWithPermissionRetry(
            () => deleteDoc(doc(db, 'allocations', staleId)),
            `allocations/${staleId}`
          );
        } catch (err) {
          await queueMutation('allocations', staleId, 'delete', undefined, undefined, String(err));
        }
      }

      try {
        await deleteDoc(doc(db, 'allocationDrafts', context.contextKey));
        await examRepository.removePendingSync(`allocationDrafts:${context.contextKey}`);
      } catch {
        // Draft may not have existed in cloud if published directly
      }

      for (const rec of publishedAllocations) {
        await examRepository.removePendingSync(`allocations:${rec.id}`);
      }
      await examRepository.removePendingSync(`allocationHistory:${historyRecord.id}`);
    }

    // Commit locally only after server confirmation (or directly in local/offline-demo mode)
    for (const staleId of staleDocIds) {
      await examRepository.deleteAllocation(staleId);
    }
    await examRepository.saveAllocationsBulk(publishedAllocations);
    await examRepository.saveAllocationHistory(historyRecord);
    await examRepository.deleteAllocationDraft(context.contextKey);

    return { publishedAllocations, historyRecord };
  },

  async saveSettingsWithSync(settings: InstitutionalSettings, user: AuthUser): Promise<void> {
    await examRepository.saveSettings(settings);
    if (!isCloudSyncEnabled(user) || user.role !== 'admin') return;
    if (!isOnline()) {
      await queueMutation('settings', 'default', 'upsert', settings);
      return;
    }
    try {
      await executeWithPermissionRetry(
        () => setDoc(doc(db, 'settings', 'default'), stripUndefined(settings)),
        'settings/default'
      );
    } catch (err) {
      await queueMutation('settings', 'default', 'upsert', settings, undefined, String(err));
    }
  },

  /**
   * Submits a question paper: saves immutable versioned snapshot + locks the active draft
   * so faculty cannot edit or resubmit until Sessional Committee Admin explicitly reopens it.
   */
  async submitPaperWithSync(
    submission: SubmittedPaper,
    activeDraft: DraftPaper,
    usedQuestionsToProtect: QuestionRecord[],
    user: AuthUser
  ): Promise<{ submission: SubmittedPaper; lockedDraft: DraftPaper }> {
    const ownerUid =
      user.authProvider === 'firebase' && auth.currentUser?.uid
        ? auth.currentUser.uid
        : activeDraft.ownerUid || user.id;

    const now = new Date().toISOString();
    const isResubmission = submission.version > 1;
    const finalSub: SubmittedPaper = {
      ...submission,
      ownerUid,
      status: isResubmission ? 'resubmitted' : 'submitted',
      isLatest: true,
      updatedAt: now,
    };

    const lockedDraft: DraftPaper = {
      ...activeDraft,
      ownerUid,
      status: 'submitted',
      activeSubmissionId: finalSub.id,
      revision: (activeDraft.revision ?? 1) + 1,
      updatedAt: now,
    };

    // Preserve prior versions immutably in IndexedDB while marking them non-latest locally
    const existingSubs = await examRepository.listSubmissions();
    const priorSameContext = existingSubs.filter(
      (s) =>
        s.id !== finalSub.id &&
        ((finalSub.examContextId && s.examContextId === finalSub.examContextId) ||
          (s.subjectId === finalSub.subjectId &&
            s.academicYear === finalSub.academicYear &&
            (s.batch || 'regular') === (finalSub.batch || 'regular') &&
            s.sessional === finalSub.sessional &&
            (s.ownerUid || s.facultyUsername) === (finalSub.ownerUid || finalSub.facultyUsername)))
    );

    // Always persist locally first
    if (priorSameContext.length > 0) {
      await examRepository.saveSubmissionsBulk(
        priorSameContext.map((p) => ({
          ...p,
          isLatest: false,
          status: p.status === 'reopened' ? 'reopened' : 'superseded',
        }))
      );
    }
    await examRepository.saveSubmission(finalSub);
    await examRepository.saveDraft(lockedDraft);
    if (usedQuestionsToProtect.length > 0) {
      await examRepository.saveQuestionsBulk(usedQuestionsToProtect);
    }

    if (isCloudSyncEnabled(user)) {
      const cloudSub = prepareCloudSubmission(finalSub);
      if (!isOnline()) {
        await queueMutation('submissions', finalSub.id, 'upsert', cloudSub);
        await queueMutation('drafts', lockedDraft.id, 'upsert', lockedDraft, activeDraft.revision ?? 1);
      } else {
        try {
          await setDoc(doc(db, 'submissions', finalSub.id), cloudSub);
          await setDoc(doc(db, 'drafts', lockedDraft.id), stripUndefined(lockedDraft));
          for (const q of usedQuestionsToProtect) {
            await setDoc(doc(db, 'questions', q.id), stripUndefined(q));
          }
          await examRepository.removePendingSync(`drafts:${lockedDraft.id}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Submission sync failed';
          await queueMutation('submissions', finalSub.id, 'upsert', cloudSub, undefined, msg);
          await queueMutation(
            'drafts',
            lockedDraft.id,
            'upsert',
            lockedDraft,
            activeDraft.revision ?? 1,
            msg
          );
        }
      }
    }

    return { submission: finalSub, lockedDraft };
  },

  /**
   * Admin-only: marks a submitted/resubmitted paper as Under Review by the Sessional Committee.
   */
  async startReviewSubmission(
    submission: SubmittedPaper,
    adminUser: AuthUser,
    note?: string
  ): Promise<SubmittedPaper> {
    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can start paper review.');
    }
    const now = new Date().toISOString();
    const updatedSubmission: SubmittedPaper = {
      ...submission,
      status: 'under_review',
      reviewedBy: adminUser.displayName || adminUser.username,
      reviewedAt: now,
      reviewNote: note?.trim() ? note.trim() : submission.reviewNote ?? null,
      updatedAt: now,
    };

    await examRepository.saveSubmission(updatedSubmission);

    if (isCloudSyncEnabled(adminUser)) {
      const cloudSub = prepareCloudSubmission(updatedSubmission);
      if (!isOnline()) {
        await queueMutation('submissions', updatedSubmission.id, 'upsert', cloudSub);
      } else {
        try {
          await setDoc(doc(db, 'submissions', updatedSubmission.id), cloudSub, { merge: true });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Review status sync failed';
          await queueMutation('submissions', updatedSubmission.id, 'upsert', cloudSub, undefined, msg);
        }
      }
    }

    return updatedSubmission;
  },

  /**
   * Admin-only: records Sessional Committee approval on the active submission version,
   * preserving its exact frozen PDF and academic snapshots in the archive.
   */
  async approveSubmission(
    submission: SubmittedPaper,
    adminUser: AuthUser,
    note?: string
  ): Promise<SubmittedPaper> {
    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can approve question papers.');
    }
    const now = new Date().toISOString();
    const reviewer = adminUser.displayName || adminUser.username;
    const updatedSubmission: SubmittedPaper = {
      ...submission,
      status: 'approved',
      isLatest: true,
      reviewedBy: submission.reviewedBy || reviewer,
      reviewedAt: submission.reviewedAt || now,
      approvedBy: reviewer,
      approvedAt: now,
      approvalNote: note?.trim() ? note.trim() : null,
      updatedAt: now,
    };

    await examRepository.saveSubmission(updatedSubmission);

    if (isCloudSyncEnabled(adminUser)) {
      const cloudSub = prepareCloudSubmission(updatedSubmission);
      if (!isOnline()) {
        await queueMutation('submissions', updatedSubmission.id, 'upsert', cloudSub);
      } else {
        try {
          await setDoc(doc(db, 'submissions', updatedSubmission.id), cloudSub, { merge: true });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Approval sync failed';
          await queueMutation('submissions', updatedSubmission.id, 'upsert', cloudSub, undefined, msg);
        }
      }
    }

    return updatedSubmission;
  },

  /**
   * Admin-only Reopen / Return for Correction workflow:
   * Unlocks the assigned faculty member's active paper record while keeping EVERY prior
   * submitted version (and PDF snapshot) completely preserved for Admin inspection.
   */
  async reopenPaperForCorrection(
    submission: SubmittedPaper,
    adminUser: AuthUser,
    note: string
  ): Promise<{ updatedSubmission: SubmittedPaper; reopenedDraft: DraftPaper }> {
    if (adminUser.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can return papers for correction.');
    }
    const trimmedNote = note.trim();
    if (!trimmedNote) {
      throw new Error('Please provide a correction comment or explanation before returning the paper.');
    }
    const now = new Date().toISOString();
    const reviewer = adminUser.displayName || adminUser.username;
    const updatedSubmission: SubmittedPaper = {
      ...submission,
      status: 'reopened',
      reviewedBy: reviewer,
      reviewedAt: now,
      reopenedBy: reviewer,
      reopenedAt: now,
      reopenNote: trimmedNote,
      updatedAt: now,
    };

    const targetDraftId = submission.paperSnapshot.id;
    const existingDraft = await examRepository.getDraft(targetDraftId);
    const baseDraft = existingDraft ?? submission.paperSnapshot;
    const reopenedDraft: DraftPaper = {
      ...baseDraft,
      status: 'reopened',
      reopenedBy: reviewer,
      reopenedAt: now,
      reopenNote: trimmedNote,
      revision: (baseDraft.revision ?? 1) + 1,
      updatedAt: now,
    };

    await examRepository.saveSubmission(updatedSubmission);
    await examRepository.saveDraft(reopenedDraft);

    if (isCloudSyncEnabled(adminUser)) {
      const cloudSub = prepareCloudSubmission(updatedSubmission);
      if (!isOnline()) {
        await queueMutation('submissions', updatedSubmission.id, 'upsert', cloudSub);
        await queueMutation('drafts', reopenedDraft.id, 'upsert', reopenedDraft, baseDraft.revision ?? 1);
      } else {
        try {
          await setDoc(doc(db, 'submissions', updatedSubmission.id), cloudSub, { merge: true });
          await setDoc(doc(db, 'drafts', reopenedDraft.id), stripUndefined(reopenedDraft), { merge: true });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Reopen sync failed';
          await queueMutation('submissions', updatedSubmission.id, 'upsert', cloudSub, undefined, msg);
          await queueMutation('drafts', reopenedDraft.id, 'upsert', reopenedDraft, baseDraft.revision ?? 1, msg);
        }
      }
    }

    return { updatedSubmission, reopenedDraft };
  },

  /**
   * Automatically flushes queued offline changes to Firestore when connectivity resumes.
   * Clears each local queue entry ONLY after Firestore confirms persistence.
   */
  async flushPendingSyncQueue(user: AuthUser): Promise<{
    syncedCount: number;
    remainingCount: number;
    conflicts: DraftConflictPayload[];
    errors: string[];
  }> {
    const pending = await examRepository.listPendingSync();
    if (!isCloudSyncEnabled(user) || !isOnline() || pending.length === 0) {
      return { syncedCount: 0, remainingCount: pending.length, conflicts: [], errors: [] };
    }

    let syncedCount = 0;
    const conflicts: DraftConflictPayload[] = [];
    const errors: string[] = [];

    for (const item of pending) {
      try {
        if (item.collection === 'drafts' && item.operation === 'upsert' && item.payload) {
          const draft = item.payload as DraftPaper;
          const outcome = await syncEngine.saveDraftWithSync(
            draft,
            user,
            item.baseRevision ?? Math.max(0, (draft.revision ?? 1) - 1)
          );
          if (outcome.state === 'conflict' && outcome.conflict) {
            conflicts.push(outcome.conflict);
            continue;
          }
          if (outcome.state === 'saved') {
            await examRepository.removePendingSync(item.id);
            syncedCount++;
          } else if (outcome.error) {
            errors.push(outcome.error);
          }
          continue;
        }

        const ref = doc(db, item.collection, item.docId);
        if (item.operation === 'delete') {
          await executeWithPermissionRetry(
            () => deleteDoc(ref),
            `${item.collection}/${item.docId}`
          );
        } else if (item.payload) {
          await executeWithPermissionRetry(
            () => setDoc(ref, stripUndefined(item.payload as Record<string, unknown>)),
            `${item.collection}/${item.docId}`
          );
        }
        await examRepository.removePendingSync(item.id);
        syncedCount++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Pending sync failed';
        errors.push(msg);
        await examRepository.enqueuePendingSync({
          ...item,
          attempts: item.attempts + 1,
          lastError: msg,
        });
      }
    }

    const remaining = await examRepository.listPendingSync();
    return {
      syncedCount: 0 + syncedCount,
      remainingCount: remaining.length,
      conflicts,
      errors,
    };
  },
};

export type DiagnosticCheckStatus = 'PASS' | 'FAIL' | 'NOT_RUN';

export interface DiagnosticCheckItem {
  key:
    | 'emailVerified'
    | 'adminAuthorization'
    | 'allocationCreation'
    | 'serverReadback'
    | 'idAssertion'
    | 'approvedAssertion'
    | 'subjectCodeAssertion'
    | 'timestampAssertion'
    | 'documentDeletion'
    | 'postDeleteVerification';
  label: string;
  status: DiagnosticCheckStatus;
  detail: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface AdminAllocationDiagnosticReport {
  executedAt: string;
  overallStatus: 'PASS' | 'FAIL';
  identity: {
    hasCurrentUser: boolean;
    uid: string | null;
    email: string | null;
    userEmailVerified: boolean;
    emailVerifiedClaim: boolean;
    emailMatchesBootstrap: boolean;
    appRole: string;
    appAuthProvider: string;
    projectId: string;
    databaseId: string;
  };
  disposableDocId: string;
  disposableDocPath: string;
  checks: DiagnosticCheckItem[];
  cleanedUp: boolean | null;
  cleanupDetail: string;
  verdict: string;
}

/**
 * Admin-only live Firestore allocation write diagnostic runner.
 * Uses the existing authenticated Firebase Client SDK session and the configured
 * named Firestore database (never "(default)").
 *
 * Sequentially verifies:
 *   A. Authentication, email verification, and read-only server Admin authorization
 *   B. Creation of a unique disposable `/allocations/{id}` doc with exactly 4 fields
 *      (`id`, `approved: false`, `subjectCode: "DIAG_TEST"`, `updatedAt`)
 *   C. Immediate `getDocFromServer()` readback with separate assertions for existence
 *      and all 4 fields
 *   D. `deleteDoc()` cleanup in a guaranteed `finally` path whenever creation succeeded,
 *      followed by a second `getDocFromServer()` confirming `exists() === false`
 *
 * Never writes real faculty allocations, never modifies existing records, and never
 * creates or mutates Admin accounts.
 */
export async function runAdminAllocationWriteDiagnostic(
  adminUser: AuthUser
): Promise<AdminAllocationDiagnosticReport> {
  if (adminUser.role !== 'admin') {
    throw new Error('Only Sessional Committee administrators can run Firestore write diagnostics.');
  }

  const executedAt = new Date().toISOString();
  const tokenState = await refreshIdTokenForFirestoreWrite();
  const uniqueSuffix = Math.random().toString(36).slice(2, 8);
  const disposableDocId = `diag_admin_probe_${Date.now()}_${uniqueSuffix}`;
  const disposableDocPath = `allocations/${disposableDocId}`;
  const disposableRef = doc(db, 'allocations', disposableDocId);

  const identity = {
    hasCurrentUser: tokenState.hasCurrentUser,
    uid: tokenState.uid,
    email: tokenState.email,
    userEmailVerified: tokenState.userEmailVerified,
    emailVerifiedClaim: tokenState.emailVerifiedClaim,
    emailMatchesBootstrap: tokenState.emailMatchesBootstrap,
    appRole: adminUser.role,
    appAuthProvider: adminUser.authProvider || 'unknown',
    projectId: tokenState.projectId,
    databaseId: tokenState.databaseId,
  };

  const checks: Record<DiagnosticCheckItem['key'], DiagnosticCheckItem> = {
    emailVerified: {
      key: 'emailVerified',
      label: 'Email verified',
      status: 'NOT_RUN',
      detail: 'Not run.',
    },
    adminAuthorization: {
      key: 'adminAuthorization',
      label: 'Admin authorization',
      status: 'NOT_RUN',
      detail: 'Not run.',
    },
    allocationCreation: {
      key: 'allocationCreation',
      label: 'Allocation document creation',
      status: 'NOT_RUN',
      detail: 'Not run.',
    },
    serverReadback: {
      key: 'serverReadback',
      label: 'Server readback',
      status: 'NOT_RUN',
      detail: 'Not run.',
    },
    idAssertion: {
      key: 'idAssertion',
      label: 'ID assertion',
      status: 'NOT_RUN',
      detail: 'Not run.',
    },
    approvedAssertion: {
      key: 'approvedAssertion',
      label: 'Approved assertion',
      status: 'NOT_RUN',
      detail: 'Not run.',
    },
    subjectCodeAssertion: {
      key: 'subjectCodeAssertion',
      label: 'Subject code assertion',
      status: 'NOT_RUN',
      detail: 'Not run.',
    },
    timestampAssertion: {
      key: 'timestampAssertion',
      label: 'Timestamp assertion',
      status: 'NOT_RUN',
      detail: 'Not run.',
    },
    documentDeletion: {
      key: 'documentDeletion',
      label: 'Document deletion',
      status: 'NOT_RUN',
      detail: 'Not run.',
    },
    postDeleteVerification: {
      key: 'postDeleteVerification',
      label: 'Post-delete server verification',
      status: 'NOT_RUN',
      detail: 'Not run.',
    },
  };

  const orderedCheckKeys: DiagnosticCheckItem['key'][] = [
    'emailVerified',
    'adminAuthorization',
    'allocationCreation',
    'serverReadback',
    'idAssertion',
    'approvedAssertion',
    'subjectCodeAssertion',
    'timestampAssertion',
    'documentDeletion',
    'postDeleteVerification',
  ];

  // Guard: strictly refuse to operate on "(default)" or misconfigured database
  if (
    !tokenState.databaseId ||
    tokenState.databaseId === '(default)' ||
    tokenState.projectId !== ACTIVE_FIREBASE_PROJECT_ID ||
    tokenState.databaseId !== ACTIVE_FIRESTORE_DATABASE_ID
  ) {
    const errMsg = `Refused to run diagnostic: expected project "${ACTIVE_FIREBASE_PROJECT_ID}" and named database "${ACTIVE_FIRESTORE_DATABASE_ID}", but got project "${tokenState.projectId}" and database "${tokenState.databaseId}".`;
    checks.emailVerified = {
      key: 'emailVerified',
      label: 'Email verified',
      status: 'NOT_RUN',
      detail: 'Skipped due to database binding mismatch.',
    };
    checks.allocationCreation = {
      key: 'allocationCreation',
      label: 'Allocation document creation',
      status: 'FAIL',
      detail: errMsg,
      errorCode: 'invalid-database-binding',
      errorMessage: errMsg,
    };
    return {
      executedAt,
      overallStatus: 'FAIL',
      identity,
      disposableDocId,
      disposableDocPath,
      checks: orderedCheckKeys.map((k) => checks[k]),
      cleanedUp: null,
      cleanupDetail: 'No diagnostic document was created.',
      verdict: errMsg,
    };
  }

  // Step A.1: Authentication & email verification
  if (!tokenState.hasCurrentUser || !tokenState.uid) {
    checks.emailVerified = {
      key: 'emailVerified',
      label: 'Email verified',
      status: 'FAIL',
      detail: 'No active Firebase Authentication session found (auth.currentUser is null).',
      errorCode: 'unauthenticated',
      errorMessage: 'Firebase Auth currentUser is null in the active browser session.',
    };
    return {
      executedAt,
      overallStatus: 'FAIL',
      identity,
      disposableDocId,
      disposableDocPath,
      checks: orderedCheckKeys.map((k) => checks[k]),
      cleanedUp: null,
      cleanupDetail: 'No diagnostic document was created (unauthenticated session).',
      verdict:
        'Authentication failure: auth.currentUser is null in this browser session. Sign in with your verified Admin account and re-run.',
    };
  }

  const emailVerifiedOk = tokenState.emailVerifiedClaim === true && tokenState.userEmailVerified === true;
  checks.emailVerified = emailVerifiedOk
    ? {
        key: 'emailVerified',
        label: 'Email verified',
        status: 'PASS',
        detail: `ID token email_verified claim is true (user.emailVerified=${String(tokenState.userEmailVerified)}).`,
      }
    : {
        key: 'emailVerified',
        label: 'Email verified',
        status: 'FAIL',
        detail: `ID token email_verified=${String(tokenState.emailVerifiedClaim)}, user.emailVerified=${String(tokenState.userEmailVerified)}.`,
        errorCode: 'email-not-verified',
        errorMessage: 'Firebase Auth ID token does not have email_verified === true.',
      };

  // Step A.2: Read-only server-verified Admin authorization probe (never creates/modifies /admins)
  // `match /admins/{adminUid}` enforces `allow list: if isAdmin();`.
  try {
    await getDocsFromServer(query(collection(db, 'admins'), limit(1)));
    let adminRecordNote = tokenState.emailMatchesBootstrap
      ? 'Bootstrap Admin email recognized'
      : 'Admin role recognized';
    try {
      const ownAdminSnap = await getDocFromServer(doc(db, 'admins', tokenState.uid));
      adminRecordNote += ownAdminSnap.exists()
        ? `; /admins/${tokenState.uid} record exists.`
        : `; /admins/${tokenState.uid} record not present (authorized via verified bootstrap email).`;
    } catch {
      adminRecordNote += '.';
    }
    checks.adminAuthorization = {
      key: 'adminAuthorization',
      label: 'Admin authorization',
      status: 'PASS',
      detail: `Server isAdmin() check passed on /admins list query. ${adminRecordNote}`,
    };
  } catch (err) {
    const code = getFirestoreErrorCode(err);
    const message = err instanceof Error ? err.message : String(err);
    checks.adminAuthorization = {
      key: 'adminAuthorization',
      label: 'Admin authorization',
      status: 'FAIL',
      detail: `Server isAdmin() check failed on /admins list query.`,
      errorCode: code,
      errorMessage: message,
    };
  }

  // Step B: Disposable document creation with EXACTLY 4 fields (no unrelated fields)
  const submittedUpdatedAt = new Date().toISOString();
  let createdDisposable = false;
  let cleanedUp: boolean | null = null;
  let cleanupDetail = 'No diagnostic document was created; cleanup not required.';

  try {
    await setDoc(disposableRef, {
      id: disposableDocId,
      approved: false,
      subjectCode: 'DIAG_TEST',
      updatedAt: submittedUpdatedAt,
    });
    createdDisposable = true;
    checks.allocationCreation = {
      key: 'allocationCreation',
      label: 'Allocation document creation',
      status: 'PASS',
      detail: `Created ${disposableDocPath} with exact 4-field payload { id, approved: false, subjectCode: "DIAG_TEST", updatedAt }.`,
    };
  } catch (err) {
    const code = getFirestoreErrorCode(err);
    const message = err instanceof Error ? err.message : String(err);
    checks.allocationCreation = {
      key: 'allocationCreation',
      label: 'Allocation document creation',
      status: 'FAIL',
      detail: `Failed to create ${disposableDocPath} on named database.`,
      errorCode: code,
      errorMessage: message,
    };
    const skipReason = 'Skipped because allocation document creation failed.';
    checks.serverReadback.detail = skipReason;
    checks.idAssertion.detail = skipReason;
    checks.approvedAssertion.detail = skipReason;
    checks.subjectCodeAssertion.detail = skipReason;
    checks.timestampAssertion.detail = skipReason;
    checks.documentDeletion.detail = skipReason;
    checks.postDeleteVerification.detail = skipReason;
  }

  // Step C & Step D: Run server readback + 4 assertions, and ALWAYS execute cleanup + post-delete verification in finally
  if (createdDisposable) {
    try {
      const readbackSnap = await getDocFromServer(disposableRef);
      if (!readbackSnap.exists()) {
        checks.serverReadback = {
          key: 'serverReadback',
          label: 'Server readback',
          status: 'FAIL',
          detail: `getDocFromServer(${disposableDocPath}) returned exists() === false.`,
          errorCode: 'not-found',
          errorMessage: `Created document ${disposableDocPath} was not returned by getDocFromServer().`,
        };
        const noDocReason = 'Skipped because server readback did not find the document.';
        checks.idAssertion.detail = noDocReason;
        checks.approvedAssertion.detail = noDocReason;
        checks.subjectCodeAssertion.detail = noDocReason;
        checks.timestampAssertion.detail = noDocReason;
      } else {
        const data = readbackSnap.data();
        checks.serverReadback = {
          key: 'serverReadback',
          label: 'Server readback',
          status: 'PASS',
          detail: `getDocFromServer(${disposableDocPath}) confirmed document exists on named database.`,
        };

        // Assertion 1: id matches document ID
        const idMatches = typeof data.id === 'string' && data.id === disposableDocId;
        checks.idAssertion = idMatches
          ? {
              key: 'idAssertion',
              label: 'ID assertion',
              status: 'PASS',
              detail: `id === "${disposableDocId}" (type: string).`,
            }
          : {
              key: 'idAssertion',
              label: 'ID assertion',
              status: 'FAIL',
              detail: `Expected id === "${disposableDocId}".`,
              errorCode: 'assertion-failed',
              errorMessage: `Expected string "${disposableDocId}", received ${typeof data.id} (${JSON.stringify(data.id)}).`,
            };

        // Assertion 2: approved is strictly boolean false
        const approvedMatches = typeof data.approved === 'boolean' && data.approved === false;
        checks.approvedAssertion = approvedMatches
          ? {
              key: 'approvedAssertion',
              label: 'Approved assertion',
              status: 'PASS',
              detail: 'approved === false (type: boolean).',
            }
          : {
              key: 'approvedAssertion',
              label: 'Approved assertion',
              status: 'FAIL',
              detail: 'Expected approved === false (boolean).',
              errorCode: 'assertion-failed',
              errorMessage: `Expected boolean false, received ${typeof data.approved} (${JSON.stringify(data.approved)}).`,
            };

        // Assertion 3: subjectCode is strictly "DIAG_TEST"
        const subjectCodeMatches =
          typeof data.subjectCode === 'string' && data.subjectCode === 'DIAG_TEST';
        checks.subjectCodeAssertion = subjectCodeMatches
          ? {
              key: 'subjectCodeAssertion',
              label: 'Subject code assertion',
              status: 'PASS',
              detail: 'subjectCode === "DIAG_TEST" (type: string).',
            }
          : {
              key: 'subjectCodeAssertion',
              label: 'Subject code assertion',
              status: 'FAIL',
              detail: 'Expected subjectCode === "DIAG_TEST" (string).',
              errorCode: 'assertion-failed',
              errorMessage: `Expected string "DIAG_TEST", received ${typeof data.subjectCode} (${JSON.stringify(data.subjectCode)}).`,
            };

        // Assertion 4: updatedAt matches submitted ISO timestamp value & string type
        const timestampMatches =
          typeof data.updatedAt === 'string' &&
          data.updatedAt === submittedUpdatedAt &&
          !Number.isNaN(Date.parse(data.updatedAt));
        checks.timestampAssertion = timestampMatches
          ? {
              key: 'timestampAssertion',
              label: 'Timestamp assertion',
              status: 'PASS',
              detail: `updatedAt === "${submittedUpdatedAt}" (valid ISO string matching Firestore rule).`,
            }
          : {
              key: 'timestampAssertion',
              label: 'Timestamp assertion',
              status: 'FAIL',
              detail: `Expected ISO string "${submittedUpdatedAt}".`,
              errorCode: 'assertion-failed',
              errorMessage: `Expected ISO string "${submittedUpdatedAt}", received ${typeof data.updatedAt} (${JSON.stringify(data.updatedAt)}).`,
            };
      }
    } catch (err) {
      const code = getFirestoreErrorCode(err);
      const message = err instanceof Error ? err.message : String(err);
      checks.serverReadback = {
        key: 'serverReadback',
        label: 'Server readback',
        status: 'FAIL',
        detail: `getDocFromServer(${disposableDocPath}) failed.`,
        errorCode: code,
        errorMessage: message,
      };
      const readbackFailReason = 'Skipped because server readback failed.';
      checks.idAssertion.detail = readbackFailReason;
      checks.approvedAssertion.detail = readbackFailReason;
      checks.subjectCodeAssertion.detail = readbackFailReason;
      checks.timestampAssertion.detail = readbackFailReason;
    } finally {
      // Step D: Mandatory cleanup + post-delete server verification
      let deleteSucceeded = false;
      try {
        await deleteDoc(disposableRef);
        deleteSucceeded = true;
        checks.documentDeletion = {
          key: 'documentDeletion',
          label: 'Document deletion',
          status: 'PASS',
          detail: `deleteDoc(${disposableDocPath}) completed.`,
        };
      } catch (err) {
        const code = getFirestoreErrorCode(err);
        const message = err instanceof Error ? err.message : String(err);
        cleanedUp = false;
        cleanupDetail = `deleteDoc(${disposableDocPath}) failed (${code}): ${message}`;
        checks.documentDeletion = {
          key: 'documentDeletion',
          label: 'Document deletion',
          status: 'FAIL',
          detail: `Failed to delete ${disposableDocPath}.`,
          errorCode: code,
          errorMessage: message,
        };
        checks.postDeleteVerification = {
          key: 'postDeleteVerification',
          label: 'Post-delete server verification',
          status: 'NOT_RUN',
          detail: 'Skipped because document deletion failed.',
        };
      }

      if (deleteSucceeded) {
        try {
          const postDeleteSnap = await getDocFromServer(disposableRef);
          if (!postDeleteSnap.exists()) {
            cleanedUp = true;
            cleanupDetail = `Server readback confirmed ${disposableDocPath} no longer exists.`;
            checks.postDeleteVerification = {
              key: 'postDeleteVerification',
              label: 'Post-delete server verification',
              status: 'PASS',
              detail: `getDocFromServer(${disposableDocPath}) confirmed exists() === false.`,
            };
          } else {
            cleanedUp = false;
            cleanupDetail = `Cleanup verification failed: ${disposableDocPath} still exists on server after deleteDoc().`;
            checks.postDeleteVerification = {
              key: 'postDeleteVerification',
              label: 'Post-delete server verification',
              status: 'FAIL',
              detail: `${disposableDocPath} still exists on server after deletion.`,
              errorCode: 'cleanup-incomplete',
              errorMessage: `getDocFromServer(${disposableDocPath}) returned exists() === true after deleteDoc().`,
            };
          }
        } catch (err) {
          const code = getFirestoreErrorCode(err);
          const message = err instanceof Error ? err.message : String(err);
          cleanedUp = false;
          cleanupDetail = `Post-delete server read failed (${code}): ${message}`;
          checks.postDeleteVerification = {
            key: 'postDeleteVerification',
            label: 'Post-delete server verification',
            status: 'FAIL',
            detail: `Unable to verify absence of ${disposableDocPath} via getDocFromServer().`,
            errorCode: code,
            errorMessage: message,
          };
        }
      }
    }
  }

  const orderedChecks = orderedCheckKeys.map((k) => checks[k]);
  const allPassed = orderedChecks.every((c) => c.status === 'PASS');
  const overallStatus: 'PASS' | 'FAIL' = allPassed ? 'PASS' : 'FAIL';

  let verdict: string;
  if (allPassed) {
    verdict =
      'PASS: Live authenticated Admin write, server readback, all 4 field assertions, deletion, and post-delete server verification all succeeded on the named Firestore database.';
  } else if (checks.emailVerified.status !== 'PASS') {
    verdict =
      'FAIL: Firebase Auth ID token does not report email_verified === true. Verify the Admin email and sign in again.';
  } else if (checks.adminAuthorization.status !== 'PASS') {
    verdict = `FAIL: Live Firestore rules denied Admin authorization (${checks.adminAuthorization.errorCode || 'error'}).`;
  } else if (checks.allocationCreation.status !== 'PASS') {
    verdict = `FAIL: Admin authorization passed, but minimal 4-field allocation creation on ${disposableDocPath} was denied (${checks.allocationCreation.errorCode || 'error'}).`;
  } else if (checks.serverReadback.status !== 'PASS') {
    verdict = `FAIL: Document creation succeeded, but immediate server readback failed (${checks.serverReadback.errorCode || 'error'}).`;
  } else if (
    checks.idAssertion.status !== 'PASS' ||
    checks.approvedAssertion.status !== 'PASS' ||
    checks.subjectCodeAssertion.status !== 'PASS' ||
    checks.timestampAssertion.status !== 'PASS'
  ) {
    verdict = 'FAIL: Server readback succeeded, but one or more field assertions did not match.';
  } else if (
    checks.documentDeletion.status !== 'PASS' ||
    checks.postDeleteVerification.status !== 'PASS'
  ) {
    verdict = `FAIL: Write and readback passed, but cleanup verification failed (${cleanupDetail}).`;
  } else {
    verdict = 'FAIL: One or more diagnostic checks did not pass.';
  }

  return {
    executedAt,
    overallStatus,
    identity,
    disposableDocId,
    disposableDocPath,
    checks: orderedChecks,
    cleanedUp,
    cleanupDetail,
    verdict,
  };
}

// =============================================================================
// Controlled Two-Phase Institutional Faculty Subject Allocation Import
// =============================================================================

export interface ControlledImportInvalidRecord {
  allocationId: string;
  subjectCode: string;
  subjectName: string;
  errors: string[];
}

export interface ControlledImportValidationPlan {
  preparedAt: string;
  sourceFile: string;
  sourceUrl: string;
  projectId: string;
  databaseId: string;
  authenticatedUid: string;
  authenticatedEmail: string;
  liveSubjectsCount: number;
  liveFacultyCount: number;
  liveExistingAllocationsCount: number;
  totalEligibleRecords: number;
  facultyMatchedCount: number;
  facultyUnmatchedCount: number;
  identityReviewCount: number;
  notAllocatedCount: number;
  curriculumMatchedCount: number;
  curriculumReviewCount: number;
  preservedExistingCount: number;
  invalidRecords: ControlledImportInvalidRecord[];
  readyRecords: SubjectAllocation[];
  pilotBatchSize: number;
  subjectsSnapshot: Subject[];
  facultySnapshot: FacultyProfile[];
}

export type ControlledRecordStatus = 'VERIFIED' | 'FAILED' | 'NOT_RUN';

export interface ControlledRecordOutcome {
  allocationId: string;
  docPath: string;
  subjectCode: string;
  subjectName: string;
  status: ControlledRecordStatus;
  writeOk: boolean;
  readbackOk: boolean;
  fieldsVerified: boolean;
  errorCode?: string;
  errorMessage?: string;
}

export interface ControlledBatchExecutionResult {
  executedAt: string;
  totalAttemptedOrQueued: number;
  writtenCount: number;
  verifiedCount: number;
  failedCount: number;
  notRunCount: number;
  stoppedOnError: boolean;
  outcomes: ControlledRecordOutcome[];
  failedRecords: ControlledRecordOutcome[];
  verifiedIds: string[];
}

export interface ControlledImportFinalVerification {
  verifiedAt: string;
  projectId: string;
  databaseId: string;
  totalServerAllocations: number;
  totalEligibleTheoryOnServer: number;
  expectedImportedCount: number;
  verifiedOnServerCount: number;
  missingOnServerIds: string[];
  facultyLinkedValidCount: number;
  facultyReviewOrUnassignedCount: number;
  brokenFacultyRefIds: string[];
  curriculumResolvedValidCount: number;
  curriculumReviewPendingCount: number;
  brokenSubjectRefIds: string[];
  countsMatch: boolean;
  reloadedAllocations: SubjectAllocation[];
}

function assertExpectedNamedDatabaseBinding(): { projectId: string; databaseId: string } {
  const binding = getRuntimeFirestoreBinding();
  if (
    !binding.databaseId ||
    binding.databaseId === '(default)' ||
    binding.projectId !== ACTIVE_FIREBASE_PROJECT_ID ||
    binding.databaseId !== ACTIVE_FIRESTORE_DATABASE_ID
  ) {
    throw new Error(
      `Invalid Firestore database binding: expected ${ACTIVE_FIREBASE_PROJECT_ID} / ${ACTIVE_FIRESTORE_DATABASE_ID}, received ${binding.projectId} / ${binding.databaseId}.`
    );
  }
  return binding;
}

function verifyReadbackAllocationMatchesPayload(
  submitted: SubjectAllocation,
  stored: Record<string, unknown>
): string[] {
  const mismatches: string[] = [];
  const checkExact = (field: keyof SubjectAllocation) => {
    const expected = submitted[field];
    if (expected === undefined) return;
    const actual = stored[field as string];
    if (actual !== expected) {
      mismatches.push(
        `${String(field)}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      );
    }
  };
  checkExact('id');
  checkExact('subjectCode');
  checkExact('subjectName');
  checkExact('approved');
  checkExact('allocationStatus');
  checkExact('matchStatus');
  checkExact('curriculumMappingStatus');
  checkExact('academicContextStatus');
  checkExact('subjectId');
  checkExact('facultyProfileId');
  checkExact('facultyCode');
  checkExact('updatedAt');
  return mismatches;
}

/**
 * Phase 0 (Read-Only): Loads the cleaned institutional dataset (`ExamSuite_Faculty_Import_Data_CLEANED.json`),
 * fetches live Academic Curriculum, Faculty Master, existing allocations, and saved mappings directly from
 * the named Firestore server (`getDocsFromServer`), and validates every candidate payload against `firestore.rules`
 * before writing a single document.
 */
export async function prepareControlledAllocationImport(
  adminUser: AuthUser
): Promise<ControlledImportValidationPlan> {
  if (adminUser.role !== 'admin') {
    throw new Error('Only Sessional Committee administrators can prepare allocation imports.');
  }

  const binding = assertExpectedNamedDatabaseBinding();
  const tokenState = await refreshIdTokenForFirestoreWrite();
  if (!tokenState.hasCurrentUser || !tokenState.uid || !tokenState.emailVerifiedClaim) {
    throw new Error(
      'A verified Firebase Auth Admin session is required before loading live curriculum and preparing import.'
    );
  }

  // 1. Load the cleaned institutional import dataset
  const bundle = await loadStagedImportFilesFromPublic();

  // 2. Load live Academic Curriculum, Faculty Master, Allocations, and Mappings directly from server (read-only)
  const [subjectsSnap, facultySnap, allocationsSnap, mappingsSnap] = await Promise.all([
    getDocsFromServer(collection(db, 'subjects')),
    getDocsFromServer(collection(db, 'facultyProfiles')),
    getDocsFromServer(collection(db, 'allocations')),
    getDocsFromServer(collection(db, 'subjectMappings')),
  ]);

  const liveSubjects = subjectsSnap.docs.map((d) => d.data() as Subject);
  const liveFaculty = facultySnap.docs.map((d) => d.data() as FacultyProfile);
  const liveAllocations = allocationsSnap.docs.map((d) => d.data() as SubjectAllocation);
  const liveMappings = mappingsSnap.docs.map((d) => d.data() as CurriculumSubjectMapping);

  // 3. Match against live Academic Curriculum & Faculty Master without inventing mappings or mutating data
  const preview = buildAllocationImportPreview(
    bundle.jsonData.faculty_allocations,
    bundle.jsonData.faculty_master,
    liveFaculty,
    {},
    liveSubjects,
    liveMappings,
    liveAllocations
  );

  const batchPlan = prepareAllInstitutionalAllocationsForPersistence({
    allocationPreview: preview,
    facultyProfiles: liveFaculty,
    subjects: liveSubjects,
    existingAllocations: liveAllocations,
    savedMappings: liveMappings,
    adminUser,
    importBatchRef: EXPECTED_IMPORT_FILES.json,
  });

  // 4. Sanitize and validate every candidate record against firestore.rules constraints
  const readyRecords: SubjectAllocation[] = [];
  const invalidRecords: ControlledImportInvalidRecord[] = [];

  for (const rawRec of batchPlan.recordsToWrite) {
    if (!classifyAllocationRecordEligibility(rawRec, null).eligible) {
      invalidRecords.push({
        allocationId: rawRec.id,
        subjectCode: rawRec.subjectCode,
        subjectName: rawRec.subjectName || rawRec.subjectCode,
        errors: ['Subject is not an eligible Theory allocation.'],
      });
      continue;
    }
    const sanitized = sanitizeAllocationForFirestore(rawRec);
    const check = validateAllocationPayloadAgainstRules(sanitized);
    if (!check.valid) {
      invalidRecords.push({
        allocationId: sanitized.id,
        subjectCode: sanitized.subjectCode,
        subjectName: sanitized.subjectName || sanitized.subjectCode,
        errors: check.errors,
      });
    } else {
      readyRecords.push(sanitized);
    }
  }

  return {
    preparedAt: new Date().toISOString(),
    sourceFile: EXPECTED_IMPORT_FILES.json,
    sourceUrl: bundle.loadedFiles[0] || `${bundle.loadedFrom}/${EXPECTED_IMPORT_FILES.json}`,
    projectId: binding.projectId,
    databaseId: binding.databaseId,
    authenticatedUid: tokenState.uid,
    authenticatedEmail: tokenState.email || adminUser.email || '',
    liveSubjectsCount: liveSubjects.length,
    liveFacultyCount: liveFaculty.length,
    liveExistingAllocationsCount: liveAllocations.length,
    totalEligibleRecords: batchPlan.eligibleTheoryRowsCount,
    facultyMatchedCount: batchPlan.successfullyLinkedCount,
    facultyUnmatchedCount:
      batchPlan.facultyIdentityReviewRequiredCount + batchPlan.notAllocatedCount,
    identityReviewCount: batchPlan.facultyIdentityReviewRequiredCount,
    notAllocatedCount: batchPlan.notAllocatedCount,
    curriculumMatchedCount: batchPlan.automaticallyMatchedCount,
    curriculumReviewCount: batchPlan.curriculumMappingRequiredCount,
    preservedExistingCount:
      batchPlan.existingUnchangedCount + batchPlan.alreadyPublishedMatchedCount,
    invalidRecords,
    readyRecords,
    pilotBatchSize: Math.min(5, readyRecords.length),
    subjectsSnapshot: liveSubjects,
    facultySnapshot: liveFaculty,
  };
}

/**
 * Phases 1 & 2 (Controlled Write + Server Readback + Fail-Fast Stop):
 * Writes validated allocation records sequentially using the authenticated Client SDK,
 * reads back each saved document directly from the server (`getDocFromServer`), verifies
 * stored fields against the submitted payload, and stops immediately if any record fails.
 */
export async function executeControlledAllocationBatch(params: {
  records: SubjectAllocation[];
  adminUser: AuthUser;
  onProgress?: (progress: { completed: number; total: number; currentCode: string }) => void;
}): Promise<ControlledBatchExecutionResult> {
  const { records, adminUser, onProgress } = params;
  if (adminUser.role !== 'admin') {
    throw new Error('Only Sessional Committee administrators can execute controlled allocation imports.');
  }

  assertExpectedNamedDatabaseBinding();
  const tokenState = await refreshIdTokenForFirestoreWrite();
  if (!tokenState.hasCurrentUser || !tokenState.uid || !tokenState.emailVerifiedClaim) {
    throw new Error('Verified Firebase Auth Admin session required before writing allocations.');
  }

  const executedAt = new Date().toISOString();
  const outcomes: ControlledRecordOutcome[] = [];
  const failedRecords: ControlledRecordOutcome[] = [];
  const verifiedIds: string[] = [];
  let writtenCount = 0;
  let stoppedOnError = false;

  for (let i = 0; i < records.length; i++) {
    const rec = sanitizeAllocationForFirestore(records[i]);
    const docPath = `allocations/${rec.id}`;
    onProgress?.({ completed: i, total: records.length, currentCode: rec.subjectCode });

    // Pre-write rule validation guard
    const ruleCheck = validateAllocationPayloadAgainstRules(rec);
    if (!ruleCheck.valid) {
      const outcome: ControlledRecordOutcome = {
        allocationId: rec.id,
        docPath,
        subjectCode: rec.subjectCode,
        subjectName: rec.subjectName || rec.subjectCode,
        status: 'FAILED',
        writeOk: false,
        readbackOk: false,
        fieldsVerified: false,
        errorCode: 'client-rule-validation-failed',
        errorMessage: ruleCheck.errors.join(' '),
      };
      outcomes.push(outcome);
      failedRecords.push(outcome);
      stoppedOnError = true;
      break;
    }

    const docRef = doc(db, 'allocations', rec.id);
    try {
      await setDoc(docRef, rec);
      writtenCount++;
    } catch (err) {
      const outcome: ControlledRecordOutcome = {
        allocationId: rec.id,
        docPath,
        subjectCode: rec.subjectCode,
        subjectName: rec.subjectName || rec.subjectCode,
        status: 'FAILED',
        writeOk: false,
        readbackOk: false,
        fieldsVerified: false,
        errorCode: getFirestoreErrorCode(err),
        errorMessage: err instanceof Error ? err.message : String(err),
      };
      outcomes.push(outcome);
      failedRecords.push(outcome);
      stoppedOnError = true;
      break;
    }

    // Immediate server readback & payload verification
    try {
      const readbackSnap = await getDocFromServer(docRef);
      if (!readbackSnap.exists()) {
        const outcome: ControlledRecordOutcome = {
          allocationId: rec.id,
          docPath,
          subjectCode: rec.subjectCode,
          subjectName: rec.subjectName || rec.subjectCode,
          status: 'FAILED',
          writeOk: true,
          readbackOk: false,
          fieldsVerified: false,
          errorCode: 'readback-not-found',
          errorMessage: `getDocFromServer(${docPath}) returned exists() === false after setDoc().`,
        };
        outcomes.push(outcome);
        failedRecords.push(outcome);
        stoppedOnError = true;
        break;
      }

      const mismatches = verifyReadbackAllocationMatchesPayload(
        rec,
        readbackSnap.data() as Record<string, unknown>
      );
      if (mismatches.length > 0) {
        const outcome: ControlledRecordOutcome = {
          allocationId: rec.id,
          docPath,
          subjectCode: rec.subjectCode,
          subjectName: rec.subjectName || rec.subjectCode,
          status: 'FAILED',
          writeOk: true,
          readbackOk: true,
          fieldsVerified: false,
          errorCode: 'readback-field-mismatch',
          errorMessage: `Stored document did not match submitted payload: ${mismatches.join('; ')}`,
        };
        outcomes.push(outcome);
        failedRecords.push(outcome);
        stoppedOnError = true;
        break;
      }

      await examRepository.saveAllocation(rec);
      await examRepository.removePendingSync(`allocations:${rec.id}`);
      verifiedIds.push(rec.id);
      outcomes.push({
        allocationId: rec.id,
        docPath,
        subjectCode: rec.subjectCode,
        subjectName: rec.subjectName || rec.subjectCode,
        status: 'VERIFIED',
        writeOk: true,
        readbackOk: true,
        fieldsVerified: true,
      });
    } catch (err) {
      const outcome: ControlledRecordOutcome = {
        allocationId: rec.id,
        docPath,
        subjectCode: rec.subjectCode,
        subjectName: rec.subjectName || rec.subjectCode,
        status: 'FAILED',
        writeOk: true,
        readbackOk: false,
        fieldsVerified: false,
        errorCode: getFirestoreErrorCode(err),
        errorMessage: err instanceof Error ? err.message : String(err),
      };
      outcomes.push(outcome);
      failedRecords.push(outcome);
      stoppedOnError = true;
      break;
    }
  }

  // Mark any remaining unattempted records explicitly as NOT_RUN
  if (stoppedOnError && outcomes.length < records.length) {
    for (let j = outcomes.length; j < records.length; j++) {
      const skipped = records[j];
      outcomes.push({
        allocationId: skipped.id,
        docPath: `allocations/${skipped.id}`,
        subjectCode: skipped.subjectCode,
        subjectName: skipped.subjectName || skipped.subjectCode,
        status: 'NOT_RUN',
        writeOk: false,
        readbackOk: false,
        fieldsVerified: false,
      });
    }
  }

  onProgress?.({ completed: outcomes.length, total: records.length, currentCode: '' });

  return {
    executedAt,
    totalAttemptedOrQueued: records.length,
    writtenCount,
    verifiedCount: verifiedIds.length,
    failedCount: failedRecords.length,
    notRunCount: outcomes.filter((o) => o.status === 'NOT_RUN').length,
    stoppedOnError,
    outcomes,
    failedRecords,
    verifiedIds,
  };
}

/**
 * Phase 3 (Final Server Reload & Verification):
 * Reloads `/allocations` directly from the named Firestore server (`getDocsFromServer`),
 * reconciles local IndexedDB cache, and verifies imported records, faculty relationships,
 * and Academic Curriculum subject references.
 */
export async function verifyFinalControlledImportFromServer(params: {
  adminUser: AuthUser;
  importedIds: string[];
  subjects: Subject[];
  facultyProfiles: FacultyProfile[];
}): Promise<ControlledImportFinalVerification> {
  const { adminUser, importedIds, subjects, facultyProfiles } = params;
  if (adminUser.role !== 'admin') {
    throw new Error('Only Sessional Committee administrators can verify allocation imports.');
  }

  const binding = assertExpectedNamedDatabaseBinding();
  const snap = await getDocsFromServer(collection(db, 'allocations'));
  const reloadedAllocations = snap.docs.map((d) => d.data() as SubjectAllocation);

  // Sync local IndexedDB cache cleanly with live server snapshot
  const remoteById = new Map(reloadedAllocations.map((a) => [a.id, a]));
  const localAllocs = await examRepository.listAllocations();
  for (const local of localAllocs) {
    if (!remoteById.has(local.id)) {
      await examRepository.deleteAllocation(local.id);
    }
  }
  if (reloadedAllocations.length > 0) {
    await examRepository.saveAllocationsBulk(reloadedAllocations);
  }

  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const facultyById = new Map(facultyProfiles.map((f) => [f.id, f]));

  const missingOnServerIds: string[] = [];
  let verifiedOnServerCount = 0;
  for (const id of importedIds) {
    if (remoteById.has(id)) {
      verifiedOnServerCount++;
    } else {
      missingOnServerIds.push(id);
    }
  }

  const eligibleServerAllocs = reloadedAllocations.filter(
    (a) =>
      a.allocationStatus !== 'revoked' &&
      classifyAllocationRecordEligibility(a, a.subjectId ? subjectById.get(a.subjectId) ?? null : null)
        .eligible
  );

  let facultyLinkedValidCount = 0;
  let facultyReviewOrUnassignedCount = 0;
  const brokenFacultyRefIds: string[] = [];
  let curriculumResolvedValidCount = 0;
  let curriculumReviewPendingCount = 0;
  const brokenSubjectRefIds: string[] = [];

  for (const alloc of eligibleServerAllocs) {
    if (alloc.facultyProfileId) {
      if (facultyById.has(alloc.facultyProfileId)) {
        facultyLinkedValidCount++;
      } else {
        brokenFacultyRefIds.push(`${alloc.subjectCode} (${alloc.id})`);
      }
    } else {
      facultyReviewOrUnassignedCount++;
    }

    if (alloc.subjectId) {
      if (subjectById.has(alloc.subjectId)) {
        curriculumResolvedValidCount++;
      } else {
        brokenSubjectRefIds.push(`${alloc.subjectCode} (${alloc.id})`);
      }
    } else {
      curriculumReviewPendingCount++;
    }
  }

  return {
    verifiedAt: new Date().toISOString(),
    projectId: binding.projectId,
    databaseId: binding.databaseId,
    totalServerAllocations: reloadedAllocations.length,
    totalEligibleTheoryOnServer: eligibleServerAllocs.length,
    expectedImportedCount: importedIds.length,
    verifiedOnServerCount,
    missingOnServerIds,
    facultyLinkedValidCount,
    facultyReviewOrUnassignedCount,
    brokenFacultyRefIds,
    curriculumResolvedValidCount,
    curriculumReviewPendingCount,
    brokenSubjectRefIds,
    countsMatch:
      missingOnServerIds.length === 0 &&
      brokenFacultyRefIds.length === 0 &&
      brokenSubjectRefIds.length === 0,
    reloadedAllocations,
  };
}


