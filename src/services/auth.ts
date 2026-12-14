import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type {
  AuthUser,
  FacultyAccountAuditEvent,
  FacultyProfile,
  UserRole,
} from '../types/exam';
import {
  buildDeterministicFacultyUid,
  facultyIdKey,
  isValidFacultyId,
  normalizeFacultyId,
} from './allocationLogic';
import { examRepository, generateId } from './db';
import {
  ACTIVE_FIREBASE_PROJECT_ID,
  ACTIVE_FIRESTORE_DATABASE_ID,
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
} from './firebase';

/**
 * Client-Side Firebase Authentication & Faculty Self-Registration Service for SRMCOP ExamSuite.
 *
 * Compatible with AI Studio Starter-tier Firebase projects:
 * - Uses Firebase Authentication Client SDK (Email/Password + mandatory Email Verification).
 * - Uses Firestore Security Rules for zero-trust one-time UID linking and access enforcement.
 * - Zero Firebase Admin SDK, zero service-account credentials, zero Google Sign-In,
 *   zero plain-text passwords in Firestore, and zero public Faculty ID-to-email collections.
 */

const SESSION_STORAGE_KEY = 'srmcop_examsuite_auth_session_v1';
const DEVICE_ID_HINTS_KEY = 'srmcop_examsuite_device_id_hints_v1';
const PENDING_REGISTRATION_HINT_KEY = 'srmcop_examsuite_pending_reg_hint_v1';

// Guards `onAuthStateChanged` from firing mid-transaction (e.g., while `signInFaculty` is still
// verifying emailVerified, Faculty ID match, or one-time UID linking).
let activeAuthTransactionCount = 0;

interface PilotAccount {
  id: string;
  username: string;
  password: string;
  displayName: string;
  role: UserRole;
  roleLabel: string;
}

/**
 * Local development-only sandbox accounts strictly gated under `import.meta.env.DEV`.
 * Vite statically evaluates `import.meta.env.DEV` to `false` in production builds,
 * stripping all pilot entries completely from `dist/`.
 */
const PILOT_ACCOUNTS: readonly PilotAccount[] = import.meta.env.DEV
  ? [
      {
        id: 'usr_faculty_pilot',
        username: 'faculty',
        password: '123',
        displayName: 'Faculty Account',
        role: 'faculty',
        roleLabel: 'Faculty',
      },
      {
        id: 'usr_admin_pilot',
        username: 'admin',
        password: '123',
        displayName: 'Sessional Committee – Admin',
        role: 'admin',
        roleLabel: 'Sessional Committee – Admin',
      },
    ]
  : [];

const EXISTING_PILOT_FACULTY_PASSWORD = import.meta.env.DEV ? '123' : '';

export type LoginPortalType = 'faculty' | 'admin';

export type FacultyIdResolutionResult =
  | { status: 'ok'; profile: FacultyProfile }
  | { status: 'not_found' }
  | { status: 'inactive'; error: string }
  | { status: 'duplicate'; error: string }
  | { status: 'missing_id'; error: string };

export interface PasswordValidationResult {
  valid: boolean;
  error?: string;
}

export interface FacultyProfileSignInEvaluation {
  outcome:
    | 'ready_linked'
    | 'ready_to_link'
    | 'not_found'
    | 'duplicate_email'
    | 'faculty_id_mismatch'
    | 'inactive'
    | 'suspended'
    | 'requires_review'
    | 'uid_conflict';
  profile?: FacultyProfile;
  error?: string;
}

export type AuthOperationResult<T = AuthUser> =
  | { ok: true; user: T; newlyLinked?: boolean }
  | {
      ok: false;
      error: string;
      code?:
        | 'email_required'
        | 'email_not_verified'
        | 'invalid_credentials'
        | 'inactive_profile'
        | 'suspended'
        | 'requires_review'
        | 'uid_conflict'
        | 'not_authorized'
        | 'provider_disabled'
        | 'permission_denied'
        | 'network_error';
      resolvedEmailForResend?: string;
    };

export type RegistrationErrorCode =
  | 'account_exists_or_incomplete'
  | 'weak_password'
  | 'invalid_email'
  | 'invalid_faculty_id'
  | 'too_many_requests'
  | 'provider_disabled'
  | 'network_error'
  | 'unknown';

export type RegistrationResult =
  | {
      ok: true;
      facultyId: string;
      email: string;
      maskedEmail: string;
      verificationEmailSent: boolean;
      verificationEmailError?: string;
      verificationEmailCode?: string;
      message: string;
    }
  | {
      ok: false;
      error: string;
      code?: RegistrationErrorCode;
    };

export type ResendVerificationResult =
  | { ok: true; alreadyVerified: boolean; message: string }
  | {
      ok: false;
      error: string;
      code?: 'invalid_input' | 'invalid_credentials' | 'too_many_requests' | 'network_error' | 'unknown';
    };

export type FirestoreLookupErrorCategory =
  | 'permission_denied'
  | 'unavailable'
  | 'network_error'
  | 'not_found'
  | 'invalid_argument'
  | 'unknown';

export interface FirestoreOperationDiagnostic {
  stage: string;
  code: string;
  category: FirestoreLookupErrorCategory;
  retryable: boolean;
}

export interface FacultyProfileLookupResult {
  candidates: FacultyProfile[];
  errors: FirestoreOperationDiagnostic[];
  hadPermissionDenied: boolean;
  hadNetworkOrUnavailable: boolean;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeInstitutionalEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidInstitutionalEmail(raw: string): boolean {
  const normalized = normalizeInstitutionalEmail(raw);
  return normalized.length >= 5 && normalized.length <= 254 && EMAIL_PATTERN.test(normalized);
}

/**
 * Enforces Firebase Authentication password requirements and strong institutional policy.
 */
export function validateRegistrationPassword(
  password: string,
  confirmPassword: string
): PasswordValidationResult {
  if (!password) {
    return { valid: false, error: 'Password is required.' };
  }
  if (password.length < 8) {
    return { valid: false, error: 'Password must be at least 8 characters long.' };
  }
  if (password.length > 128) {
    return { valid: false, error: 'Password must be 128 characters or fewer.' };
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return {
      valid: false,
      error: 'Password must include both letters and numbers.',
    };
  }
  if (password !== confirmPassword) {
    return { valid: false, error: 'Password and Confirm Password do not match.' };
  }
  return { valid: true };
}

/**
 * Masks an institutional email for local device recognition hints without displaying the full address.
 */
export function maskEmailAddress(email: string): string {
  const normalized = normalizeInstitutionalEmail(email);
  const atIndex = normalized.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  if (local.length <= 2) {
    return `${local[0] ?? '*'}***@${domain}`;
  }
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
}

// =============================================================================
// Device-Local Faculty ID Convenience Store (Strictly Browser-Local, Zero Passwords)
// Never synced to Firestore, never exposed publicly, opt-in per browser device.
// =============================================================================

function readDeviceIdHints(): Record<string, string> {
  try {
    const raw = localStorage.getItem(DEVICE_ID_HINTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && isValidInstitutionalEmail(v)) {
        clean[k] = normalizeInstitutionalEmail(v);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writeDeviceIdHints(hints: Record<string, string>): void {
  try {
    localStorage.setItem(DEVICE_ID_HINTS_KEY, JSON.stringify(hints));
  } catch {
    // Ignore restricted browser storage
  }
}

export function getRememberedEmailForFacultyId(rawFacultyId: string): string | null {
  const key = facultyIdKey(normalizeFacultyId(rawFacultyId));
  if (!key) return null;
  const hints = readDeviceIdHints();
  return hints[key] ?? null;
}

export function rememberFacultyIdOnDevice(rawFacultyId: string, email: string): void {
  const key = facultyIdKey(normalizeFacultyId(rawFacultyId));
  const normalizedEmail = normalizeInstitutionalEmail(email);
  if (!key || !isValidInstitutionalEmail(normalizedEmail)) return;
  const hints = readDeviceIdHints();
  hints[key] = normalizedEmail;
  writeDeviceIdHints(hints);
}

export function forgetRememberedFacultyId(rawFacultyId: string): void {
  const key = facultyIdKey(normalizeFacultyId(rawFacultyId));
  if (!key) return;
  const hints = readDeviceIdHints();
  if (key in hints) {
    delete hints[key];
    writeDeviceIdHints(hints);
  }
}

export function getPendingRegistrationHint(): { facultyId: string; email: string } | null {
  try {
    const raw = sessionStorage.getItem(PENDING_REGISTRATION_HINT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { facultyId?: unknown; email?: unknown };
    if (
      typeof parsed.facultyId === 'string' &&
      typeof parsed.email === 'string' &&
      isValidInstitutionalEmail(parsed.email)
    ) {
      return {
        facultyId: normalizeFacultyId(parsed.facultyId),
        email: normalizeInstitutionalEmail(parsed.email),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function savePendingRegistrationHint(facultyId: string, email: string): void {
  try {
    sessionStorage.setItem(
      PENDING_REGISTRATION_HINT_KEY,
      JSON.stringify({
        facultyId: normalizeFacultyId(facultyId),
        email: normalizeInstitutionalEmail(email),
      })
    );
  } catch {
    // Ignore sessionStorage restrictions
  }
}

export function clearPendingRegistrationHint(): void {
  try {
    sessionStorage.removeItem(PENDING_REGISTRATION_HINT_KEY);
  } catch {
    // Ignore
  }
}

// =============================================================================
// Pure Identity Evaluation Helpers (Exported for Deterministic Automated Tests)
// =============================================================================

/**
 * Evaluates candidate Faculty Master profile(s) retrieved for an authenticated,
 * email-verified Firebase user during sign-in or first-time self-registration linking.
 *
 * Enforces:
 * - Case-insensitive trimmed email matching (supporting both legacy `email` and `normalizedEmail`).
 * - One email cannot link to multiple Faculty Master records (`duplicate_email`).
 * - One Firebase Auth UID cannot link to multiple Faculty Master records (`uid_conflict`).
 * - Canonical Faculty ID verification (`faculty_id_mismatch` blocks linking for Admin review).
 */
export function evaluateFacultyProfileForSignIn(params: {
  candidates: FacultyProfile[];
  enteredFacultyId?: string;
  firebaseUid: string;
  verifiedEmail: string;
}): FacultyProfileSignInEvaluation {
  const { candidates, enteredFacultyId, firebaseUid, verifiedEmail } = params;
  const normalizedVerifiedEmail = normalizeInstitutionalEmail(verifiedEmail);

  const profileEmailMatches = (p: FacultyProfile): boolean => {
    const rawNorm = normalizeInstitutionalEmail(p.email || '');
    const explicitNorm = p.normalizedEmail ? normalizeInstitutionalEmail(p.normalizedEmail) : '';
    return rawNorm === normalizedVerifiedEmail || (Boolean(explicitNorm) && explicitNorm === normalizedVerifiedEmail);
  };

  // Deduplicate candidates by document ID while preserving order
  const uniqueById = new Map<string, FacultyProfile>();
  for (const c of candidates) {
    uniqueById.set(c.id, c);
  }
  const uniqueCandidates = Array.from(uniqueById.values());

  const uidLinkedMatches = uniqueCandidates.filter(
    (p) => Boolean((p.authUid || '').trim()) && (p.authUid || '').trim() === firebaseUid
  );
  const emailMatches = uniqueCandidates.filter(profileEmailMatches);

  // Prevent a single Firebase UID from ever linking to multiple Faculty Master records
  if (uidLinkedMatches.length > 1) {
    return {
      outcome: 'uid_conflict',
      profile: uidLinkedMatches[0],
      error:
        'This authentication account is linked to multiple Faculty Master records. Access is paused pending Sessional Committee Administrator review.',
    };
  }

  // Prevent a verified UID already bound to Profile A from linking to another email-matched Profile B
  if (uidLinkedMatches.length === 1) {
    const linkedId = uidLinkedMatches[0].id;
    const conflictingEmailProfile = emailMatches.find((p) => p.id !== linkedId);
    if (conflictingEmailProfile) {
      return {
        outcome: 'uid_conflict',
        profile: conflictingEmailProfile,
        error:
          'This authentication account is already linked to a different Faculty Master record. Account linking has been blocked pending Sessional Committee Administrator review.',
      };
    }
  }

  // Prevent one institutional email from linking to multiple Faculty Master records
  if (emailMatches.length > 1) {
    return {
      outcome: 'duplicate_email',
      profile: emailMatches[0],
      error:
        'Multiple Faculty Master records match this institutional email. Account linking is paused pending Sessional Committee Administrator review.',
    };
  }

  // Filter strictly to records whose stored email matches the verified Firebase Auth email
  // or whose authUid is already bound to this Firebase UID.
  const matching = uniqueCandidates.filter(
    (p) => (Boolean((p.authUid || '').trim()) && (p.authUid || '').trim() === firebaseUid) || profileEmailMatches(p)
  );

  if (matching.length === 0) {
    return {
      outcome: 'not_found',
      error:
        'We could not verify an active Faculty Master profile matching your Faculty ID and verified institutional email. Please check your details or contact the Sessional Committee Administrator.',
    };
  }

  if (matching.length > 1) {
    return {
      outcome: 'duplicate_email',
      profile: matching[0],
      error:
        'Multiple Faculty Master records match this institutional email. Access is paused pending Sessional Committee Administrator review.',
    };
  }

  const profile = matching[0];
  const canonicalCode = normalizeFacultyId(profile.facultyCode);

  if (!canonicalCode) {
    return {
      outcome: 'requires_review',
      profile,
      error:
        'This Faculty Master record is missing a valid Faculty ID and requires Administrator review.',
    };
  }

  // If the faculty member entered a Faculty ID on the login screen, enforce exact canonical match (case-insensitive)
  if (enteredFacultyId !== undefined && enteredFacultyId.trim().length > 0) {
    if (facultyIdKey(enteredFacultyId) !== facultyIdKey(canonicalCode)) {
      return {
        outcome: 'faculty_id_mismatch',
        profile,
        error:
          'The Faculty ID you entered does not match the institutional email on file in Faculty Master. Account linking has been blocked — please verify your Faculty ID or contact the Sessional Committee Administrator for review.',
      };
    }
  }

  if (!profile.active) {
    return {
      outcome: 'inactive',
      profile,
      error:
        'This faculty profile is currently inactive. Please contact the Sessional Committee Administrator.',
    };
  }

  if (profile.accountStatus === 'suspended') {
    return {
      outcome: 'suspended',
      profile,
      error:
        'Portal access for this faculty account has been suspended by the Sessional Committee Administrator.',
    };
  }

  if (profile.accountStatus === 'requires_review') {
    return {
      outcome: 'requires_review',
      profile,
      error:
        'This faculty account is currently marked for Administrator review. Please contact the Sessional Committee Administrator.',
    };
  }

  const storedUid = (profile.authUid || '').trim();
  if (storedUid && storedUid !== firebaseUid) {
    return {
      outcome: 'uid_conflict',
      profile,
      error:
        'This Faculty Master record is already linked to another authentication account. Please contact the Sessional Committee Administrator for review.',
    };
  }

  if (!storedUid) {
    // Normalized email MUST exactly match to permit one-time self-linking
    if (!profileEmailMatches(profile)) {
      return {
        outcome: 'not_found',
        error:
          'Verified email does not match the institutional email stored in Faculty Master.',
      };
    }
    return { outcome: 'ready_to_link', profile };
  }

  return { outcome: 'ready_linked', profile };
}

/**
 * Safely resolves an entered Faculty ID (case-insensitive) against a local profile list
 * (used strictly for local development pilot fallback and session reconciliation).
 */
export function resolveFacultyIdentityById(
  rawIdentifier: string,
  facultyProfiles: FacultyProfile[]
): FacultyIdResolutionResult {
  const cleaned = normalizeFacultyId(rawIdentifier);
  const key = facultyIdKey(cleaned);
  if (!key) return { status: 'not_found' };

  const codeMatches = facultyProfiles.filter((p) => facultyIdKey(p.facultyCode) === key);
  if (codeMatches.length > 1) {
    return {
      status: 'duplicate',
      error:
        'Multiple faculty records share this Faculty ID. Please contact the Sessional Committee Admin to resolve the duplicate Faculty ID.',
    };
  }

  let matched: FacultyProfile | undefined = codeMatches[0];
  if (!matched) {
    const rawLower = rawIdentifier.trim().toLowerCase();
    const legacyMatches = facultyProfiles.filter(
      (p) => p.username.trim().toLowerCase() === rawLower
    );
    if (legacyMatches.length > 1) {
      return {
        status: 'duplicate',
        error:
          'Multiple faculty records match this login identifier. Please contact the Sessional Committee Admin.',
      };
    }
    matched = legacyMatches[0];
  }

  if (!matched) {
    return { status: 'not_found' };
  }

  const canonicalCode = normalizeFacultyId(matched.facultyCode);
  if (!canonicalCode) {
    return {
      status: 'missing_id',
      error:
        'This faculty profile does not have a valid Faculty ID assigned. Please contact the Sessional Committee Admin.',
    };
  }

  const allSameCode = facultyProfiles.filter(
    (p) => facultyIdKey(p.facultyCode) === facultyIdKey(canonicalCode)
  );
  if (allSameCode.length > 1) {
    return {
      status: 'duplicate',
      error:
        'Duplicate Faculty ID detected for this account. Please contact the Sessional Committee Admin to resolve it.',
    };
  }

  if (!matched.active) {
    return {
      status: 'inactive',
      error:
        'This faculty account is currently inactive. Please contact the Sessional Committee Admin.',
    };
  }

  return { status: 'ok', profile: matched };
}

function buildPilotFacultyAuthUser(profile: FacultyProfile): AuthUser {
  const canonicalCode = normalizeFacultyId(profile.facultyCode);
  return {
    id: buildDeterministicFacultyUid(canonicalCode, profile.authUid),
    username: canonicalCode,
    facultyCode: canonicalCode,
    facultyProfileId: profile.id,
    displayName: profile.fullName,
    email: profile.email || undefined,
    role: 'faculty',
    roleLabel: 'Faculty',
    authProvider: 'pilot',
    emailVerified: true,
  };
}

function persistLocalSession(user: AuthUser): void {
  if (!import.meta.env.DEV) return;
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user));
  } catch {
    // Ignore storage quota issues in restricted browsers
  }
}

function getFirebaseErrorCode(err: unknown): string {
  if (
    err &&
    typeof err === 'object' &&
    'code' in err &&
    typeof (err as { code?: unknown }).code === 'string'
  ) {
    return (err as { code: string }).code;
  }
  return 'unknown';
}

/**
 * Classifies Firestore / Firebase errors into structured, non-sensitive diagnostics
 * so permission denials, network interruptions, and schema rejections are never
 * silently converted into misleading "not found" results.
 */
export function classifyFirestoreError(err: unknown, stage: string): FirestoreOperationDiagnostic {
  const code = getFirebaseErrorCode(err);
  const rawMessage = err instanceof Error ? err.message.toLowerCase() : String(err || '').toLowerCase();

  if (
    code === 'permission-denied' ||
    code === 'firestore/permission-denied' ||
    rawMessage.includes('missing or insufficient permissions') ||
    rawMessage.includes('permission-denied')
  ) {
    return { stage, code, category: 'permission_denied', retryable: false };
  }

  if (
    code === 'unavailable' ||
    code === 'firestore/unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'aborted' ||
    rawMessage.includes('client is offline') ||
    rawMessage.includes('could not reach cloud firestore')
  ) {
    return { stage, code, category: 'unavailable', retryable: true };
  }

  if (
    code === 'auth/network-request-failed' ||
    rawMessage.includes('network') ||
    rawMessage.includes('failed to fetch') ||
    rawMessage.includes('offline')
  ) {
    return { stage, code, category: 'network_error', retryable: true };
  }

  if (code === 'not-found' || code === 'firestore/not-found') {
    return { stage, code, category: 'not_found', retryable: false };
  }

  if (
    code === 'invalid-argument' ||
    code === 'failed-precondition' ||
    code === 'firestore/invalid-argument' ||
    code === 'firestore/failed-precondition'
  ) {
    return { stage, code, category: 'invalid_argument', retryable: false };
  }

  return { stage, code, category: 'unknown', retryable: true };
}

/**
 * Maps a Firebase `sendEmailVerification` error code to an accurate, non-sensitive
 * user-facing message without ever falsely claiming that the email was delivered.
 */
export function classifyVerificationSendError(code: string): {
  error: string;
  retryable: boolean;
} {
  if (code === 'auth/too-many-requests') {
    return {
      error:
        'Your account was created, but Firebase temporarily throttled verification email delivery. Wait a few minutes and use "Retry Verification Email" below (do not create another account).',
      retryable: true,
    };
  }
  if (code === 'auth/network-request-failed') {
    return {
      error:
        'Your account was created, but a network interruption prevented sending the verification email. Check your connection and use "Retry Verification Email" below (do not create another account).',
      retryable: true,
    };
  }
  return {
    error:
      'Your account was created, but we could not confirm delivery of the verification email right now. Use "Retry Verification Email" below or sign in later to request a fresh link (do not create another account).',
    retryable: true,
  };
}

/**
 * Maps a Firebase `createUserWithEmailAndPassword` error code to a structured registration failure.
 * Exported for deterministic automated testing.
 */
export function mapRegistrationAuthError(code: string): {
  ok: false;
  code: RegistrationErrorCode;
  error: string;
} {
  if (code === 'auth/email-already-in-use') {
    // Non-enumerating message: never disclose whether the email belongs to another person
    return {
      ok: false,
      code: 'account_exists_or_incomplete',
      error:
        'Unable to create a new account with these details. If you have already registered, please sign in with your Faculty ID or use Forgot Password.',
    };
  }
  if (code === 'auth/weak-password') {
    return {
      ok: false,
      code: 'weak_password',
      error: 'Password is too weak. Use at least 8 characters with both letters and numbers.',
    };
  }
  if (code === 'auth/invalid-email') {
    return {
      ok: false,
      code: 'invalid_email',
      error: 'Enter a valid institutional email address.',
    };
  }
  if (code === 'auth/too-many-requests') {
    return {
      ok: false,
      code: 'too_many_requests',
      error: 'Too many registration attempts. Please wait a few minutes and try again.',
    };
  }
  if (code === 'auth/operation-not-allowed') {
    return {
      ok: false,
      code: 'provider_disabled',
      error:
        'Email/Password authentication is not enabled in Firebase Console yet. Please ask the Administrator to enable Email/Password sign-in.',
    };
  }
  if (code === 'auth/network-request-failed') {
    return {
      ok: false,
      code: 'network_error',
      error:
        'Network error while contacting Firebase Authentication. Please check your connection and try again.',
    };
  }
  return {
    ok: false,
    code: 'unknown',
    error: 'Unable to complete registration right now. Please try again shortly.',
  };
}

function logAuthEvent(
  stage:
    | 'self_registration'
    | 'email_verification'
    | 'faculty_login'
    | 'admin_login'
    | 'account_linking'
    | 'password_reset'
    | 'session_restore',
  outcome: string,
  meta?: Record<string, string | number | boolean | null | undefined>
): void {
  const payload = { stage, outcome, ...(meta ?? {}) };
  if (outcome === 'ok' || outcome === 'linked' || outcome === 'restored') {
    console.info('[ExamSuite Auth]', payload);
  } else {
    console.warn('[ExamSuite Auth]', payload);
  }
}

// =============================================================================
// Verified ID Token Enforcement & Bootstrap Admin Firestore Verification
// =============================================================================

export interface VerifiedIdTokenCheck {
  verified: boolean;
  email: string;
  userEmailVerified: boolean;
  tokenEmailVerified: boolean;
  errorCode?: string;
}

/**
 * Reloads the Firebase Auth user from the server and forces a fresh ID token so Firestore
 * Security Rules immediately receive up-to-date `email` and `email_verified: true` JWT claims
 * (eliminating stale cached tokens right after email verification).
 */
export async function ensureVerifiedFirebaseIdToken(
  fbUser: FirebaseUser
): Promise<VerifiedIdTokenCheck> {
  try {
    await fbUser.reload();
  } catch (err) {
    const code = getFirebaseErrorCode(err);
    // Allow offline cached check only when network is unavailable; otherwise record code
    if (code !== 'auth/network-request-failed') {
      logAuthEvent('email_verification', 'reload_warning', { code });
    }
  }

  const userEmailVerified = Boolean(fbUser.emailVerified);
  let tokenEmailVerified = false;
  let tokenEmail = normalizeInstitutionalEmail(fbUser.email || '');

  try {
    const tokenResult = await fbUser.getIdTokenResult(true);
    tokenEmailVerified = tokenResult.claims.email_verified === true;
    if (typeof tokenResult.claims.email === 'string' && tokenResult.claims.email.trim()) {
      tokenEmail = normalizeInstitutionalEmail(tokenResult.claims.email);
    }
  } catch (err) {
    const code = getFirebaseErrorCode(err);
    logAuthEvent('email_verification', 'token_refresh_failed', { code });
    return {
      verified: false,
      email: tokenEmail,
      userEmailVerified,
      tokenEmailVerified: false,
      errorCode: code,
    };
  }

  return {
    verified: userEmailVerified && tokenEmailVerified && Boolean(tokenEmail),
    email: tokenEmail,
    userEmailVerified,
    tokenEmailVerified,
  };
}

/**
 * Ensures the verified bootstrapped Admin has a durable `/admins/{uid}` record in the named
 * Firestore database and actively verifies that live Firestore Security Rules recognize `isAdmin()`
 * write permissions for the current ID token before admitting the session into the Admin Portal.
 *
 * Note: `match /admins/{adminUid}` allows `get` for any verified user reading their own UID,
 * whereas `create, update` strictly requires `isAdmin()`. Performing a server-verified upsert
 * confirms genuine Admin write authorization on the named database rather than relying on cache.
 */
async function ensureBootstrappedAdminRecord(
  fbUser: FirebaseUser,
  authUser: AuthUser
): Promise<
  | { ok: true; created: boolean; displayName?: string; adminId?: string }
  | { ok: false; code: string; permissionDenied: boolean }
> {
  const adminRef = doc(db, 'admins', fbUser.uid);
  let existingData: { displayName?: string; adminId?: string; grantedAt?: string } | null = null;
  let existed = false;

  try {
    const snap = await getDocFromServer(adminRef);
    if (snap.exists()) {
      existed = true;
      existingData = snap.data() as { displayName?: string; adminId?: string; grantedAt?: string };
    }
  } catch (readErr) {
    const readCode = getFirebaseErrorCode(readErr);
    const readMsg = readErr instanceof Error ? readErr.message.toLowerCase() : '';
    const readPermDenied =
      readCode === 'permission-denied' ||
      readMsg.includes('missing or insufficient permissions') ||
      readMsg.includes('permission-denied');
    if (readPermDenied) {
      logAuthEvent('admin_login', 'firestore_admin_read_denied', {
        code: readCode,
        projectId: ACTIVE_FIREBASE_PROJECT_ID,
        databaseId: ACTIVE_FIRESTORE_DATABASE_ID,
        emailVerified: fbUser.emailVerified,
      });
      return { ok: false, code: readCode, permissionDenied: true };
    }
    // Transient network / unavailable error during server read — continue to write attempt or fallback
  }

  try {
    const now = new Date().toISOString();
    const email = normalizeInstitutionalEmail(fbUser.email || authUser.email || '');
    const adminId = (
      existingData?.adminId ||
      authUser.username ||
      email.split('@')[0] ||
      'admin'
    ).slice(0, 40);
    const displayName = (
      existingData?.displayName ||
      authUser.displayName ||
      'Sessional Committee – Admin'
    ).slice(0, 160);
    const grantedAt = (existingData?.grantedAt || now).slice(0, 64);

    await setDoc(adminRef, {
      uid: fbUser.uid,
      email,
      adminId,
      displayName,
      grantedAt,
    });

    logAuthEvent('admin_login', 'ok', {
      bootstrapAdminDocCreated: !existed,
      bootstrapAdminWriteVerified: true,
      databaseId: ACTIVE_FIRESTORE_DATABASE_ID,
    });
    return { ok: true, created: !existed, displayName, adminId };
  } catch (err) {
    const code = getFirebaseErrorCode(err);
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    const permissionDenied =
      code === 'permission-denied' ||
      msg.includes('missing or insufficient permissions') ||
      msg.includes('permission-denied');
    logAuthEvent('admin_login', 'firestore_admin_check_failed', {
      code,
      permissionDenied,
      projectId: ACTIVE_FIREBASE_PROJECT_ID,
      databaseId: ACTIVE_FIRESTORE_DATABASE_ID,
      emailVerified: fbUser.emailVerified,
      existed,
    });
    return { ok: false, code, permissionDenied };
  }
}

// =============================================================================
// Scoped Firestore Profile Lookup & Zero-Trust Account Linking
// =============================================================================

async function fetchOwnFacultyProfileCandidates(
  fbUser: FirebaseUser
): Promise<FacultyProfileLookupResult> {
  const email = normalizeInstitutionalEmail(fbUser.email || '');
  const byId = new Map<string, FacultyProfile>();
  const errors: FirestoreOperationDiagnostic[] = [];

  // 1. Scoped query by own linked authUid
  try {
    const uidSnap = await getDocs(
      query(collection(db, 'facultyProfiles'), where('authUid', '==', fbUser.uid), limit(5))
    );
    for (const d of uidSnap.docs) {
      const p = d.data() as FacultyProfile;
      byId.set(p.id, p);
    }
  } catch (err) {
    const diagnostic = classifyFirestoreError(err, 'lookup_by_auth_uid');
    errors.push(diagnostic);
    logAuthEvent('account_linking', 'lookup_error', {
      operation: diagnostic.stage,
      code: diagnostic.code,
      category: diagnostic.category,
      retryable: diagnostic.retryable,
    });
  }

  // 2. Scoped queries by own verified institutional email (never reads any other faculty record)
  // Queries both `normalizedEmail` (for legacy mixed-case Faculty Master records) and `email`
  // (for existing lowercase records) using Firestore rules-enforced equality constraints.
  if (email && fbUser.emailVerified) {
    try {
      const normalizedSnap = await getDocs(
        query(collection(db, 'facultyProfiles'), where('normalizedEmail', '==', email), limit(5))
      );
      for (const d of normalizedSnap.docs) {
        const p = d.data() as FacultyProfile;
        byId.set(p.id, p);
      }
    } catch (err) {
      const diagnostic = classifyFirestoreError(err, 'lookup_by_normalized_email');
      errors.push(diagnostic);
      logAuthEvent('account_linking', 'lookup_error', {
        operation: diagnostic.stage,
        code: diagnostic.code,
        category: diagnostic.category,
        retryable: diagnostic.retryable,
      });
    }

    try {
      const emailSnap = await getDocs(
        query(collection(db, 'facultyProfiles'), where('email', '==', email), limit(5))
      );
      for (const d of emailSnap.docs) {
        const p = d.data() as FacultyProfile;
        byId.set(p.id, p);
      }
    } catch (err) {
      const diagnostic = classifyFirestoreError(err, 'lookup_by_email');
      errors.push(diagnostic);
      logAuthEvent('account_linking', 'lookup_error', {
        operation: diagnostic.stage,
        code: diagnostic.code,
        category: diagnostic.category,
        retryable: diagnostic.retryable,
      });
    }
  }

  return {
    candidates: Array.from(byId.values()),
    errors,
    hadPermissionDenied: errors.some((e) => e.category === 'permission_denied'),
    hadNetworkOrUnavailable: errors.some(
      (e) => e.category === 'unavailable' || e.category === 'network_error'
    ),
  };
}

async function writeFacultySelfAuditEvent(params: {
  action: 'self_registration_linked' | 'registration_conflict';
  profile: FacultyProfile;
  fbUser: FirebaseUser;
  reason?: string;
}): Promise<void> {
  const { action, profile, fbUser, reason } = params;
  const now = new Date().toISOString();
  const auditId = generateId('faud');
  const event: FacultyAccountAuditEvent = {
    id: auditId,
    action,
    facultyProfileId: profile.id,
    facultyCode: normalizeFacultyId(profile.facultyCode) || 'UNASSIGNED',
    facultyEmail: normalizeInstitutionalEmail(profile.normalizedEmail || profile.email),
    actorUid: fbUser.uid,
    actorEmail: normalizeInstitutionalEmail(fbUser.email || profile.email),
    actorName: profile.fullName || normalizeFacultyId(profile.facultyCode) || 'Faculty',
    actorRole: 'faculty',
    linkedUid: action === 'self_registration_linked' ? fbUser.uid : profile.authUid ?? null,
    reason: reason ?? null,
    createdAt: now,
  };
  try {
    await setDoc(doc(db, 'facultyAccountAudit', auditId), event);
  } catch (err) {
    const diagnostic = classifyFirestoreError(err, 'write_faculty_audit_event');
    logAuthEvent('account_linking', 'audit_write_error', {
      action,
      operation: diagnostic.stage,
      code: diagnostic.code,
      category: diagnostic.category,
    });
  }
}

/**
 * Performs the Firestore-rules-verified one-time UID link on an existing active Faculty Master record.
 * Never overwrites Faculty Master identity fields (name, email, facultyCode, department, designation, active).
 */
async function performSecureFacultyUidLink(
  profile: FacultyProfile,
  fbUser: FirebaseUser
): Promise<
  | { ok: true; updatedProfile: FacultyProfile }
  | {
      ok: false;
      code: 'permission_denied' | 'network_error' | 'requires_review';
      error: string;
      diagnostic: FirestoreOperationDiagnostic;
    }
> {
  const now = new Date().toISOString();
  const canonicalCode = normalizeFacultyId(profile.facultyCode);

  try {
    await updateDoc(doc(db, 'facultyProfiles', profile.id), {
      authUid: fbUser.uid,
      accountStatus: 'active',
      accountLinkedAt: now,
      emailVerifiedAt: now,
      updatedAt: now,
      updatedBy: canonicalCode,
    });

    const updatedProfile: FacultyProfile = {
      ...profile,
      authUid: fbUser.uid,
      accountStatus: 'active',
      accountLinkedAt: now,
      emailVerifiedAt: now,
      updatedAt: now,
      updatedBy: canonicalCode,
    };

    await writeFacultySelfAuditEvent({
      action: 'self_registration_linked',
      profile: updatedProfile,
      fbUser,
      reason: 'Verified institutional email account securely linked to existing Faculty Master profile.',
    });

    logAuthEvent('account_linking', 'linked', { facultyProfileId: profile.id });
    return { ok: true, updatedProfile };
  } catch (err) {
    const diagnostic = classifyFirestoreError(err, 'link_faculty_uid');
    logAuthEvent('account_linking', 'rejected', {
      operation: diagnostic.stage,
      code: diagnostic.code,
      category: diagnostic.category,
      retryable: diagnostic.retryable,
    });

    if (diagnostic.category === 'unavailable' || diagnostic.category === 'network_error') {
      return {
        ok: false,
        code: 'network_error',
        diagnostic,
        error:
          'A temporary network or database interruption occurred while linking your Faculty Master profile. Your account has been preserved — please check your connection and sign in again to retry.',
      };
    }

    if (diagnostic.category === 'permission_denied') {
      return {
        ok: false,
        code: 'permission_denied',
        diagnostic,
        error:
          'Your institutional email is verified, but Firestore security rules rejected linking to this Faculty Master record. It may already be linked, inactive, flagged for review, or have a legacy email format. Your account has been preserved — please contact the Sessional Committee Administrator, then sign in again.',
      };
    }

    return {
      ok: false,
      code: 'requires_review',
      diagnostic,
      error:
        'Unable to securely link your account to the Faculty Master profile right now. Your account has been preserved — please try signing in again or contact the Sessional Committee Administrator.',
    };
  }
}

async function syncUserProfileDocument(
  fbUser: FirebaseUser,
  authUser: AuthUser,
  linkedProfile: FacultyProfile | null
): Promise<{ ok: true } | { ok: false; diagnostic: FirestoreOperationDiagnostic }> {
  try {
    const profileRef = doc(db, 'users', fbUser.uid);
    const existing = await getDoc(profileRef);
    const now = new Date().toISOString();
    const canonicalFacultyCode = linkedProfile ? normalizeFacultyId(linkedProfile.facultyCode) : '';

    const identityPatch: Record<string, unknown> = {
      displayName: authUser.displayName,
      username: canonicalFacultyCode || authUser.username,
      updatedAt: now,
    };
    if (authUser.role === 'admin') {
      identityPatch.role = 'admin';
    }
    if (canonicalFacultyCode && linkedProfile?.id) {
      identityPatch.facultyCode = canonicalFacultyCode;
      identityPatch.facultyProfileId = linkedProfile.id;
    }

    if (!existing.exists()) {
      await setDoc(profileRef, {
        uid: fbUser.uid,
        email: normalizeInstitutionalEmail(fbUser.email || authUser.email || ''),
        role: authUser.role,
        ...identityPatch,
      });
    } else {
      await setDoc(profileRef, identityPatch, { merge: true });
    }
    return { ok: true };
  } catch (err) {
    const diagnostic = classifyFirestoreError(err, 'sync_user_profile');
    logAuthEvent('account_linking', 'user_profile_sync_failed', {
      operation: diagnostic.stage,
      code: diagnostic.code,
      category: diagnostic.category,
      retryable: diagnostic.retryable,
    });
    return { ok: false, diagnostic };
  }
}

// =============================================================================
// Public Auth Flows: Self-Registration, Verification, Faculty Login, Admin Login, Reset
// =============================================================================

/**
 * Initiates Faculty Self-Registration using Firebase Authentication Client SDK.
 *
 * Security design (AI Studio Starter-tier compatible):
 * - Does NOT query `/facultyProfiles` while unauthenticated (never exposes the directory).
 * - Creates the Firebase Email/Password account using the submitted institutional email,
 *   sends mandatory Firebase email verification (reporting delivery failures accurately),
 *   and immediately signs out.
 * - Identity verification and one-time UID linking against the existing Faculty Master
 *   record occur strictly AFTER email verification succeeds and are enforced by Firestore Rules.
 */
export async function registerFacultyAccount(params: {
  facultyId: string;
  email: string;
  password: string;
  confirmPassword: string;
}): Promise<RegistrationResult> {
  const canonicalId = normalizeFacultyId(params.facultyId);
  const normalizedEmail = normalizeInstitutionalEmail(params.email);

  if (!canonicalId) {
    return { ok: false, code: 'invalid_faculty_id', error: 'Faculty ID is required.' };
  }
  if (canonicalId.includes('@') || !isValidFacultyId(canonicalId)) {
    return {
      ok: false,
      code: 'invalid_faculty_id',
      error:
        'Enter a valid institutional Faculty ID (letters, numbers, hyphens, dots, slashes, or underscores without spaces).',
    };
  }
  if (!isValidInstitutionalEmail(normalizedEmail)) {
    return {
      ok: false,
      code: 'invalid_email',
      error: 'Enter a valid institutional email address.',
    };
  }

  const pwCheck = validateRegistrationPassword(params.password, params.confirmPassword);
  if (!pwCheck.valid) {
    return { ok: false, code: 'weak_password', error: pwCheck.error || 'Invalid password.' };
  }

  activeAuthTransactionCount++;
  try {
    const cred = await createUserWithEmailAndPassword(auth, normalizedEmail, params.password);
    let verificationEmailSent = false;
    let verificationEmailError: string | undefined;
    let verificationEmailCode: string | undefined;

    try {
      await sendEmailVerification(cred.user);
      verificationEmailSent = true;
    } catch (verifyErr) {
      verificationEmailCode = getFirebaseErrorCode(verifyErr);
      const classified = classifyVerificationSendError(verificationEmailCode);
      verificationEmailError = classified.error;
      logAuthEvent('email_verification', 'send_failed', {
        code: verificationEmailCode,
        retryable: classified.retryable,
      });
    }

    // Mandatory: never grant portal access before email verification succeeds
    await signOut(auth).catch(() => undefined);

    savePendingRegistrationHint(canonicalId, normalizedEmail);
    logAuthEvent('self_registration', verificationEmailSent ? 'ok' : 'verification_send_failed', {
      emailSent: verificationEmailSent,
      ...(verificationEmailCode ? { verifyCode: verificationEmailCode } : {}),
    });

    if (!verificationEmailSent) {
      return {
        ok: true,
        facultyId: canonicalId,
        email: normalizedEmail,
        maskedEmail: maskEmailAddress(normalizedEmail),
        verificationEmailSent: false,
        verificationEmailCode,
        verificationEmailError,
        message:
          verificationEmailError ||
          'Your account was created, but verification email delivery could not be confirmed. Use Retry Verification Email below without creating another account.',
      };
    }

    return {
      ok: true,
      facultyId: canonicalId,
      email: normalizedEmail,
      maskedEmail: maskEmailAddress(normalizedEmail),
      verificationEmailSent: true,
      message:
        'Verification email sent. Open your institutional email inbox, click the Firebase verification link, and then return here to sign in and activate your Faculty Portal account.',
    };
  } catch (err) {
    const code = getFirebaseErrorCode(err);
    logAuthEvent('self_registration', 'failed', { code });
    await signOut(auth).catch(() => undefined);
    return mapRegistrationAuthError(code);
  } finally {
    activeAuthTransactionCount = Math.max(0, activeAuthTransactionCount - 1);
  }
}

/**
 * Resends the Firebase email verification link for an existing, unverified account
 * and immediately signs back out so unverified accounts never gain portal access.
 * Never creates another Firebase Authentication account.
 */
export async function resendFacultyVerificationEmail(params: {
  email: string;
  password: string;
}): Promise<ResendVerificationResult> {
  const normalizedEmail = normalizeInstitutionalEmail(params.email);
  if (!isValidInstitutionalEmail(normalizedEmail) || !params.password) {
    return {
      ok: false,
      code: 'invalid_input',
      error: 'Please enter your institutional email and password to resend the verification email.',
    };
  }

  activeAuthTransactionCount++;
  try {
    const cred = await signInWithEmailAndPassword(auth, normalizedEmail, params.password);
    await cred.user.reload();

    if (cred.user.emailVerified) {
      await signOut(auth).catch(() => undefined);
      return {
        ok: true,
        alreadyVerified: true,
        message: 'Your institutional email is already verified. You may now sign in to link and access your account.',
      };
    }

    await sendEmailVerification(cred.user);
    await signOut(auth).catch(() => undefined);
    logAuthEvent('email_verification', 'ok', { resent: true });

    return {
      ok: true,
      alreadyVerified: false,
      message:
        'A fresh verification link has been sent to your institutional email. Verify your email first, then sign in again.',
    };
  } catch (err) {
    const code = getFirebaseErrorCode(err);
    logAuthEvent('email_verification', 'resend_failed', { code });
    await signOut(auth).catch(() => undefined);
    if (code === 'auth/too-many-requests') {
      return {
        ok: false,
        code: 'too_many_requests',
        error: 'Verification email was recently sent. Please wait a couple of minutes before requesting another.',
      };
    }
    if (code === 'auth/network-request-failed') {
      return {
        ok: false,
        code: 'network_error',
        error: 'Network error while sending verification email. Please check your connection and try again.',
      };
    }
    if (
      code === 'auth/invalid-credential' ||
      code === 'auth/wrong-password' ||
      code === 'auth/user-not-found'
    ) {
      return {
        ok: false,
        code: 'invalid_credentials',
        error:
          'Unable to resend verification email with the entered password. Check your password or use Forgot Password to recover access.',
      };
    }
    return {
      ok: false,
      code: 'unknown',
      error: 'Unable to resend verification email right now. Please try again shortly.',
    };
  } finally {
    activeAuthTransactionCount = Math.max(0, activeAuthTransactionCount - 1);
  }
}

/**
 * Authenticates a Faculty member with Faculty ID + Password (and Institutional Email when
 * not already remembered locally on this browser). Enforces email verification, validates
 * against existing Faculty Master, performs zero-trust UID linking on first verified login,
 * and blocks inactive, suspended, unlinked, or review-flagged profiles.
 */
export async function signInFaculty(params: {
  facultyId: string;
  email?: string;
  password: string;
  rememberDevice?: boolean;
  overrideProfiles?: FacultyProfile[];
}): Promise<AuthOperationResult> {
  const trimmedId = params.facultyId.trim();
  const password = params.password;

  if (!trimmedId || !password) {
    return { ok: false, error: 'Please enter both Faculty ID and password.' };
  }
  if (trimmedId.includes('@')) {
    return {
      ok: false,
      error: 'Please enter your Faculty ID (not your email address) in the Faculty ID field.',
    };
  }

  const canonicalEnteredId = normalizeFacultyId(trimmedId);

  // Local development-only unit-test / sandbox pilot support (completely stripped from production)
  if (import.meta.env.DEV) {
    if (params.overrideProfiles) {
      const res = resolveFacultyIdentityById(canonicalEnteredId, params.overrideProfiles);
      if (
        res.status === 'ok' &&
        EXISTING_PILOT_FACULTY_PASSWORD &&
        password === EXISTING_PILOT_FACULTY_PASSWORD
      ) {
        return { ok: true, user: buildPilotFacultyAuthUser(res.profile) };
      }
      if (res.status === 'duplicate' || res.status === 'inactive' || res.status === 'missing_id') {
        return { ok: false, error: res.error };
      }
      return { ok: false, error: 'Invalid Faculty ID or password.' };
    }

    const matchedPilot = PILOT_ACCOUNTS.find(
      (acc) =>
        acc.role === 'faculty' &&
        acc.username.toLowerCase() === canonicalEnteredId.toLowerCase() &&
        acc.password === password
    );
    if (matchedPilot && !params.email?.trim()) {
      const pilotUser: AuthUser = {
        id: matchedPilot.id,
        username: matchedPilot.username,
        displayName: matchedPilot.displayName,
        role: 'faculty',
        roleLabel: matchedPilot.roleLabel,
        authProvider: 'pilot',
        emailVerified: true,
      };
      persistLocalSession(pilotUser);
      return { ok: true, user: pilotUser };
    }
  }

  // Resolve institutional email strictly from explicit user input OR this browser's own local hint
  const explicitEmail = params.email ? normalizeInstitutionalEmail(params.email) : '';
  const pendingHint = getPendingRegistrationHint();
  const pendingEmail =
    pendingHint && facultyIdKey(pendingHint.facultyId) === facultyIdKey(canonicalEnteredId)
      ? pendingHint.email
      : '';
  const rememberedEmail = getRememberedEmailForFacultyId(canonicalEnteredId) || '';

  const resolvedEmail = explicitEmail || pendingEmail || rememberedEmail;

  if (!resolvedEmail) {
    return {
      ok: false,
      code: 'email_required',
      error:
        'Enter your institutional email address to verify your Faculty ID on this browser. (After your first verified sign-in on this device, you can sign in with Faculty ID and password alone.)',
    };
  }

  if (!isValidInstitutionalEmail(resolvedEmail)) {
    return { ok: false, error: 'Enter a valid institutional email address.' };
  }

  activeAuthTransactionCount++;
  try {
    const cred = await signInWithEmailAndPassword(auth, resolvedEmail, password);

    // 1 & 2. Mandatory Email Verification Gate + Forced Fresh JWT Claim Verification
    const tokenCheck = await ensureVerifiedFirebaseIdToken(cred.user);
    if (!tokenCheck.verified) {
      logAuthEvent('email_verification', 'unverified_blocked', {
        userEmailVerified: tokenCheck.userEmailVerified,
        tokenEmailVerified: tokenCheck.tokenEmailVerified,
      });
      await signOut(auth).catch(() => undefined);
      return {
        ok: false,
        code: 'email_not_verified',
        resolvedEmailForResend: resolvedEmail,
        error:
          'Your institutional email is not verified yet (or your verification token has not refreshed). Please click the verification link in your inbox and sign in again.',
      };
    }

    // 3. Query ONLY own matching Faculty Master records (enforced by Firestore rules)
    const lookup = await fetchOwnFacultyProfileCandidates(cred.user);

    // Never convert a Firestore permission denial or network outage into a misleading "not found"
    if (lookup.candidates.length === 0 && lookup.hadPermissionDenied) {
      await signOut(auth).catch(() => undefined);
      logAuthEvent('faculty_login', 'lookup_permission_denied', {
        errorCount: lookup.errors.length,
      });
      return {
        ok: false,
        code: 'permission_denied',
        error:
          'Your institutional email is verified, but Firestore denied access while looking up your Faculty Master profile. Your account has been preserved — please ask the Sessional Committee Administrator to check your Faculty Master record and security rules, then sign in again.',
      };
    }

    if (lookup.candidates.length === 0 && lookup.hadNetworkOrUnavailable) {
      await signOut(auth).catch(() => undefined);
      logAuthEvent('faculty_login', 'lookup_network_error', {
        errorCount: lookup.errors.length,
      });
      return {
        ok: false,
        code: 'network_error',
        error:
          'A temporary network or database interruption occurred while verifying your Faculty Master record. Your account has been preserved — please check your internet connection and sign in again.',
      };
    }

    const evaluation = evaluateFacultyProfileForSignIn({
      candidates: lookup.candidates,
      enteredFacultyId: canonicalEnteredId,
      firebaseUid: cred.user.uid,
      verifiedEmail: tokenCheck.email || cred.user.email || resolvedEmail,
    });

    if (evaluation.outcome === 'uid_conflict' && evaluation.profile) {
      await writeFacultySelfAuditEvent({
        action: 'registration_conflict',
        profile: evaluation.profile,
        fbUser: cred.user,
        reason: 'Attempted sign-in/linking on a Faculty Master record already linked to a different Firebase UID.',
      });
      await signOut(auth).catch(() => undefined);
      logAuthEvent('faculty_login', 'uid_conflict');
      return {
        ok: false,
        code: 'uid_conflict',
        error: evaluation.error || 'Account linking conflict detected. Please contact the Administrator.',
      };
    }

    if (evaluation.outcome === 'faculty_id_mismatch' && evaluation.profile) {
      await writeFacultySelfAuditEvent({
        action: 'registration_conflict',
        profile: evaluation.profile,
        fbUser: cred.user,
        reason: `Faculty ID mismatch during sign-in/linking (entered "${canonicalEnteredId}", Faculty Master has "${normalizeFacultyId(evaluation.profile.facultyCode)}").`,
      });
      await signOut(auth).catch(() => undefined);
      logAuthEvent('faculty_login', 'faculty_id_mismatch');
      return {
        ok: false,
        code: 'requires_review',
        error:
          evaluation.error ||
          'The Faculty ID entered does not match Faculty Master. Account linking has been blocked pending Administrator review.',
      };
    }

    if (evaluation.outcome === 'duplicate_email' && evaluation.profile) {
      await writeFacultySelfAuditEvent({
        action: 'registration_conflict',
        profile: evaluation.profile,
        fbUser: cred.user,
        reason: 'Multiple Faculty Master records share this verified institutional email; linking blocked for Administrator review.',
      });
      await signOut(auth).catch(() => undefined);
      logAuthEvent('faculty_login', 'duplicate_email');
      return {
        ok: false,
        code: 'requires_review',
        error:
          evaluation.error ||
          'Multiple Faculty Master records match this institutional email. Access is paused pending Administrator review.',
      };
    }

    if (
      evaluation.outcome !== 'ready_linked' &&
      evaluation.outcome !== 'ready_to_link'
    ) {
      await signOut(auth).catch(() => undefined);
      logAuthEvent('faculty_login', evaluation.outcome);
      const mappedCode =
        evaluation.outcome === 'inactive'
          ? 'inactive_profile'
          : evaluation.outcome === 'suspended'
          ? 'suspended'
          : evaluation.outcome === 'requires_review'
          ? 'requires_review'
          : 'invalid_credentials';
      return {
        ok: false,
        code: mappedCode,
        error:
          evaluation.error ||
          'Invalid Faculty ID or credentials. Please check your details and try again.',
      };
    }

    let finalProfile = evaluation.profile!;
    let newlyLinked = false;

    // 4. One-Time Zero-Trust UID Linking (enforced by Firestore Security Rules)
    if (evaluation.outcome === 'ready_to_link') {
      const linkResult = await performSecureFacultyUidLink(finalProfile, cred.user);
      if (!linkResult.ok) {
        await signOut(auth).catch(() => undefined);
        return {
          ok: false,
          code: linkResult.code,
          error: linkResult.error,
        };
      }
      finalProfile = linkResult.updatedProfile;
      newlyLinked = true;
    }

    // 5. Build AuthUser & sync `/users/{uid}` (required for Firestore Rules `isAuthorizedActiveFaculty()`)
    const canonicalCode = normalizeFacultyId(finalProfile.facultyCode);
    const authUser: AuthUser = {
      id: cred.user.uid,
      username: canonicalCode,
      facultyCode: canonicalCode,
      facultyProfileId: finalProfile.id,
      displayName: finalProfile.fullName,
      email: normalizeInstitutionalEmail(cred.user.email || finalProfile.email),
      role: 'faculty',
      roleLabel: 'Faculty',
      authProvider: 'firebase',
      emailVerified: true,
    };

    const syncResult = await syncUserProfileDocument(cred.user, authUser, finalProfile);
    if (!syncResult.ok) {
      await signOut(auth).catch(() => undefined);
      if (
        syncResult.diagnostic.category === 'unavailable' ||
        syncResult.diagnostic.category === 'network_error'
      ) {
        return {
          ok: false,
          code: 'network_error',
          error:
            'A temporary network interruption prevented activating your Faculty Portal session. Your account and profile remain preserved — please sign in again to retry.',
        };
      }
      if (syncResult.diagnostic.category === 'permission_denied') {
        return {
          ok: false,
          code: 'permission_denied',
          error:
            'Firestore denied user profile activation while verifying your Faculty ID identity. Your account has been preserved — please ask the Sessional Committee Administrator to check your Faculty ID formatting and security rules, then sign in again.',
        };
      }
      return {
        ok: false,
        code: 'not_authorized',
        error:
          'Unable to activate your Faculty Portal session right now. Your account has been preserved — please try signing in again or contact the Sessional Committee Administrator.',
      };
    }

    // Persist local-only device Faculty ID shortcut if user opted in
    clearPendingRegistrationHint();
    if (params.rememberDevice !== false) {
      rememberFacultyIdOnDevice(canonicalCode, authUser.email || resolvedEmail);
    }
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore
    }

    logAuthEvent('faculty_login', 'ok', { newlyLinked });
    return { ok: true, user: authUser, newlyLinked };
  } catch (err) {
    const code = getFirebaseErrorCode(err);
    logAuthEvent('faculty_login', 'auth_error', { code });
    await signOut(auth).catch(() => undefined);

    if (code === 'auth/too-many-requests') {
      return {
        ok: false,
        error: 'Too many sign-in attempts. Please wait a few minutes and try again.',
      };
    }
    if (code === 'auth/operation-not-allowed') {
      return {
        ok: false,
        code: 'provider_disabled',
        error:
          'Email/Password sign-in is not yet enabled in Firebase Authentication. Please enable Email/Password in Firebase Console.',
      };
    }
    if (code === 'auth/network-request-failed') {
      return {
        ok: false,
        error: 'Network error while contacting Firebase Authentication. Please check your connection.',
      };
    }

    return {
      ok: false,
      code: 'invalid_credentials',
      error: 'Invalid Faculty ID or password. Please check your credentials and try again.',
    };
  } finally {
    activeAuthTransactionCount = Math.max(0, activeAuthTransactionCount - 1);
  }
}

/**
 * Authenticates a Sessional Committee Administrator using Firebase Email/Password Client SDK
 * and verifies authorization against `/admins/{uid}` or the bootstrapped verified Admin email.
 * Zero hardcoded production Admin credentials.
 */
export async function signInAdmin(params: {
  email: string;
  password: string;
}): Promise<AuthOperationResult> {
  const trimmed = params.email.trim();
  const password = params.password;

  if (!trimmed || !password) {
    return { ok: false, error: 'Please enter both Admin Email and password.' };
  }

  // Local development-only sandbox admin shortcut (completely stripped from production)
  if (import.meta.env.DEV) {
    const matchedPilot = PILOT_ACCOUNTS.find(
      (acc) =>
        acc.role === 'admin' &&
        acc.username.toLowerCase() === trimmed.toLowerCase() &&
        acc.password === password
    );
    if (matchedPilot) {
      const pilotUser: AuthUser = {
        id: matchedPilot.id,
        username: matchedPilot.username,
        displayName: matchedPilot.displayName,
        role: 'admin',
        roleLabel: matchedPilot.roleLabel,
        authProvider: 'pilot',
        emailVerified: true,
      };
      persistLocalSession(pilotUser);
      return { ok: true, user: pilotUser };
    }
  }

  const normalizedEmail = normalizeInstitutionalEmail(trimmed);
  if (!isValidInstitutionalEmail(normalizedEmail)) {
    return { ok: false, error: 'Enter your authorized Admin email address.' };
  }

  activeAuthTransactionCount++;
  try {
    const cred = await signInWithEmailAndPassword(auth, normalizedEmail, password);
    const tokenCheck = await ensureVerifiedFirebaseIdToken(cred.user);

    if (!tokenCheck.verified) {
      logAuthEvent('admin_login', 'unverified_blocked', {
        userEmailVerified: tokenCheck.userEmailVerified,
        tokenEmailVerified: tokenCheck.tokenEmailVerified,
      });
      await signOut(auth).catch(() => undefined);
      return {
        ok: false,
        code: 'email_not_verified',
        resolvedEmailForResend: normalizedEmail,
        error:
          'Your Administrator email address is not verified yet in your Firebase ID token. Please complete email verification and sign in again.',
      };
    }

    const verifiedEmail = tokenCheck.email || normalizedEmail;
    const isBootstrapped = verifiedEmail === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
    let isFirestoreAdmin = false;
    let adminDisplayName = cred.user.displayName || 'Sessional Committee – Admin';
    let adminUsername = verifiedEmail.split('@')[0] || 'admin';

    if (isBootstrapped) {
      const bootstrapCheck = await ensureBootstrappedAdminRecord(cred.user, {
        id: cred.user.uid,
        username: adminUsername,
        displayName: adminDisplayName,
        email: verifiedEmail,
        role: 'admin',
        roleLabel: 'Sessional Committee – Admin',
        authProvider: 'firebase',
        emailVerified: true,
      });
      if (!bootstrapCheck.ok && bootstrapCheck.permissionDenied) {
        await signOut(auth).catch(() => undefined);
        return {
          ok: false,
          code: 'not_authorized',
          error:
            'Signed in with Firebase Auth, but Firestore denied Administrator permissions for this account. Confirm your email is verified and Firestore security rules are deployed to the named database, then sign in again.',
        };
      }
      if (bootstrapCheck.ok) {
        isFirestoreAdmin = true;
        if (bootstrapCheck.displayName) adminDisplayName = bootstrapCheck.displayName;
        if (bootstrapCheck.adminId) adminUsername = bootstrapCheck.adminId;
      }
    } else {
      try {
        const adminSnap = await getDoc(doc(db, 'admins', cred.user.uid));
        if (adminSnap.exists()) {
          isFirestoreAdmin = true;
          const data = adminSnap.data() as { displayName?: string; adminId?: string };
          if (data.displayName) adminDisplayName = data.displayName;
          if (data.adminId) adminUsername = data.adminId;
        }
      } catch {
        isFirestoreAdmin = false;
      }
    }

    if (!isBootstrapped && !isFirestoreAdmin) {
      logAuthEvent('admin_login', 'non_admin_rejected');
      await signOut(auth).catch(() => undefined);
      return {
        ok: false,
        code: 'not_authorized',
        error: 'Invalid Administrator credentials or insufficient privileges.',
      };
    }

    const authUser: AuthUser = {
      id: cred.user.uid,
      username: adminUsername,
      displayName: adminDisplayName,
      email: verifiedEmail,
      role: 'admin',
      roleLabel: 'Sessional Committee – Admin',
      authProvider: 'firebase',
      emailVerified: true,
    };

    const syncResult = await syncUserProfileDocument(cred.user, authUser, null);
    if (!syncResult.ok) {
      logAuthEvent('admin_login', 'user_profile_sync_warning', {
        code: syncResult.diagnostic.code,
        category: syncResult.diagnostic.category,
      });
    }
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore
    }

    logAuthEvent('admin_login', 'ok');
    return { ok: true, user: authUser };
  } catch (err) {
    const code = getFirebaseErrorCode(err);
    logAuthEvent('admin_login', 'auth_error', { code });
    await signOut(auth).catch(() => undefined);

    if (code === 'auth/too-many-requests') {
      return {
        ok: false,
        error: 'Too many sign-in attempts. Please wait a few minutes and try again.',
      };
    }
    if (code === 'auth/operation-not-allowed') {
      return {
        ok: false,
        code: 'provider_disabled',
        error:
          'Email/Password sign-in is not yet enabled in Firebase Authentication. Please enable Email/Password in Firebase Console.',
      };
    }
    return {
      ok: false,
      code: 'invalid_credentials',
      error: 'Invalid Administrator email or password. Please check your credentials and try again.',
    };
  } finally {
    activeAuthTransactionCount = Math.max(0, activeAuthTransactionCount - 1);
  }
}

/**
 * Initiates Firebase Client SDK password reset without ever disclosing institutional emails
 * or confirming whether an arbitrary account exists.
 */
export async function requestPasswordReset(params: {
  identifier?: string;
  email?: string;
  portalType: LoginPortalType;
}): Promise<
  | { ok: true; message: string }
  | { ok: false; code?: 'email_required'; error: string }
> {
  const genericSuccess =
    'If an account matches the submitted details, a password reset link has been sent to the registered institutional email address.';

  const explicitEmail = params.email ? normalizeInstitutionalEmail(params.email) : '';
  const rememberedEmail =
    params.portalType === 'faculty' && params.identifier
      ? getRememberedEmailForFacultyId(params.identifier) || ''
      : '';

  const targetEmail = explicitEmail || rememberedEmail;

  if (!targetEmail) {
    return {
      ok: false,
      code: 'email_required',
      error:
        params.portalType === 'admin'
          ? 'Please enter your Administrator email address.'
          : 'Please enter your institutional email address alongside your Faculty ID to receive a reset link.',
    };
  }

  if (!isValidInstitutionalEmail(targetEmail)) {
    return { ok: false, error: 'Please enter a valid institutional email address.' };
  }

  try {
    await sendPasswordResetEmail(auth, targetEmail);
    logAuthEvent('password_reset', 'ok');
    return { ok: true, message: genericSuccess };
  } catch (err) {
    const code = getFirebaseErrorCode(err);
    logAuthEvent('password_reset', 'handled_error', { code });

    if (code === 'auth/too-many-requests') {
      return {
        ok: false,
        error: 'Too many password reset requests. Please wait a few minutes and try again.',
      };
    }
    if (code === 'auth/invalid-email') {
      return { ok: false, error: 'Please enter a valid institutional email address.' };
    }
    if (code === 'auth/network-request-failed') {
      return {
        ok: false,
        error: 'Network error while requesting a password reset link. Please check your connection and try again.',
      };
    }

    // Never reveal `auth/user-not-found` or expose any email address
    return { ok: true, message: genericSuccess };
  }
}

// =============================================================================
// Active Session Resolution & Reload Listener
// =============================================================================

export async function resolveFirebaseAuthUser(fbUser: FirebaseUser): Promise<AuthUser | null> {
  // Always reload user & force-refresh ID token so Firestore Security Rules immediately see
  // up-to-date `email` and `email_verified: true` JWT claims after page reload or email verification.
  const tokenCheck = await ensureVerifiedFirebaseIdToken(fbUser);
  const email = tokenCheck.email;
  if (!tokenCheck.verified || !email) {
    logAuthEvent('session_restore', 'unverified_token_rejected', {
      userEmailVerified: tokenCheck.userEmailVerified,
      tokenEmailVerified: tokenCheck.tokenEmailVerified,
    });
    return null;
  }

  // 1. Check Admin membership first
  const isBootstrappedAdmin = email === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
  if (isBootstrappedAdmin) {
    const adminUser: AuthUser = {
      id: fbUser.uid,
      username: email.split('@')[0] || 'admin',
      displayName: fbUser.displayName || 'Sessional Committee – Admin',
      email,
      role: 'admin',
      roleLabel: 'Sessional Committee – Admin',
      authProvider: 'firebase',
      emailVerified: true,
    };
    const bootstrapCheck = await ensureBootstrappedAdminRecord(fbUser, adminUser);
    if (!bootstrapCheck.ok && bootstrapCheck.permissionDenied) {
      logAuthEvent('session_restore', 'admin_firestore_denied');
      return null;
    }
    if (bootstrapCheck.ok) {
      if (bootstrapCheck.displayName) adminUser.displayName = bootstrapCheck.displayName;
      if (bootstrapCheck.adminId) adminUser.username = bootstrapCheck.adminId;
    }
    await syncUserProfileDocument(fbUser, adminUser, null);
    logAuthEvent('session_restore', 'restored', { role: 'admin' });
    return adminUser;
  }

  try {
    const adminSnap = await getDoc(doc(db, 'admins', fbUser.uid));
    if (adminSnap.exists()) {
      const data = adminSnap.data() as { displayName?: string; adminId?: string };
      const adminUser: AuthUser = {
        id: fbUser.uid,
        username: data.adminId || email.split('@')[0] || 'admin',
        displayName: data.displayName || fbUser.displayName || 'Sessional Committee – Admin',
        email,
        role: 'admin',
        roleLabel: 'Sessional Committee – Admin',
        authProvider: 'firebase',
        emailVerified: true,
      };
      await syncUserProfileDocument(fbUser, adminUser, null);
      logAuthEvent('session_restore', 'restored', { role: 'admin' });
      return adminUser;
    }
  } catch {
    // Proceed to Faculty check
  }

  // 2. Faculty session restoration: must have an active, non-suspended, UID-linked Faculty Master record
  const lookup = await fetchOwnFacultyProfileCandidates(fbUser);
  if (lookup.candidates.length === 0 && (lookup.hadPermissionDenied || lookup.hadNetworkOrUnavailable)) {
    logAuthEvent('session_restore', 'faculty_lookup_error', {
      permissionDenied: lookup.hadPermissionDenied,
      networkOrUnavailable: lookup.hadNetworkOrUnavailable,
    });
    return null;
  }

  const evaluation = evaluateFacultyProfileForSignIn({
    candidates: lookup.candidates,
    firebaseUid: fbUser.uid,
    verifiedEmail: email,
  });

  if (evaluation.outcome !== 'ready_linked' || !evaluation.profile) {
    // Do NOT auto-link silently during passive reload without explicit Faculty ID entry;
    // also immediately terminate session if Admin suspended or deactivated the faculty profile.
    logAuthEvent('session_restore', 'faculty_session_rejected', { outcome: evaluation.outcome });
    return null;
  }

  const profile = evaluation.profile;
  const canonicalCode = normalizeFacultyId(profile.facultyCode);
  const facultyUser: AuthUser = {
    id: fbUser.uid,
    username: canonicalCode,
    facultyCode: canonicalCode,
    facultyProfileId: profile.id,
    displayName: profile.fullName,
    email,
    role: 'faculty',
    roleLabel: 'Faculty',
    authProvider: 'firebase',
    emailVerified: true,
  };

  await syncUserProfileDocument(fbUser, facultyUser, profile);
  logAuthEvent('session_restore', 'restored', { role: 'faculty' });
  return facultyUser;
}

export function subscribeFirebaseAuth(
  onUserChanged: (user: AuthUser | null) => void
): () => void {
  return onAuthStateChanged(auth, async (fbUser) => {
    if (activeAuthTransactionCount > 0) {
      return;
    }
    if (!fbUser) {
      onUserChanged(null);
      return;
    }
    // Always resolve through ensureVerifiedFirebaseIdToken (which calls reload() + getIdTokenResult(true))
    // so recently verified accounts refresh their JWT claims immediately and unverified accounts stay blocked.
    const resolved = await resolveFirebaseAuthUser(fbUser);
    if (!resolved) {
      onUserChanged(null);
      return;
    }
    onUserChanged(resolved);
  });
}

export function getStoredSession(): AuthUser | null {
  if (!import.meta.env.DEV) {
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage access errors
    }
    return null;
  }

  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthUser>;
    if (
      typeof parsed.id === 'string' &&
      typeof parsed.username === 'string' &&
      (parsed.role === 'faculty' || parsed.role === 'admin')
    ) {
      const validPilot = PILOT_ACCOUNTS.find(
        (acc) => acc.id === parsed.id && acc.role === parsed.role
      );
      if (validPilot) {
        return {
          id: validPilot.id,
          username:
            parsed.role === 'faculty' && typeof parsed.facultyCode === 'string' && parsed.facultyCode
              ? normalizeFacultyId(parsed.facultyCode)
              : validPilot.username,
          facultyCode:
            typeof parsed.facultyCode === 'string' && parsed.facultyCode
              ? normalizeFacultyId(parsed.facultyCode)
              : undefined,
          facultyProfileId:
            typeof parsed.facultyProfileId === 'string' ? parsed.facultyProfileId : undefined,
          displayName:
            typeof parsed.displayName === 'string' && parsed.displayName.trim()
              ? parsed.displayName
              : validPilot.displayName,
          email: typeof parsed.email === 'string' ? parsed.email : undefined,
          role: validPilot.role,
          roleLabel: validPilot.roleLabel,
          authProvider: 'pilot',
          emailVerified: true,
        };
      }

      if (
        parsed.role === 'faculty' &&
        typeof parsed.facultyCode === 'string' &&
        normalizeFacultyId(parsed.facultyCode).length > 0 &&
        typeof parsed.facultyProfileId === 'string' &&
        parsed.facultyProfileId.length > 0
      ) {
        const canonicalCode = normalizeFacultyId(parsed.facultyCode);
        return {
          id: parsed.id,
          username: canonicalCode,
          facultyCode: canonicalCode,
          facultyProfileId: parsed.facultyProfileId,
          displayName:
            typeof parsed.displayName === 'string' && parsed.displayName.trim()
              ? parsed.displayName
              : canonicalCode,
          email: typeof parsed.email === 'string' ? parsed.email : undefined,
          role: 'faculty',
          roleLabel: 'Faculty',
          authProvider: 'pilot',
          emailVerified: true,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function reconcilePilotSessionWithProfiles(
  user: AuthUser,
  facultyProfiles: FacultyProfile[]
): AuthUser | null {
  if (!import.meta.env.DEV) {
    return user.authProvider === 'pilot' ? null : user;
  }
  if (user.authProvider !== 'pilot' || user.role !== 'faculty' || !user.facultyProfileId) {
    return user;
  }
  if (facultyProfiles.length === 0) return user;

  const profile =
    facultyProfiles.find((p) => p.id === user.facultyProfileId) ??
    (user.facultyCode
      ? facultyProfiles.find((p) => facultyIdKey(p.facultyCode) === facultyIdKey(user.facultyCode))
      : undefined);

  if (!profile || !profile.active || profile.accountStatus === 'suspended') return null;
  const canonicalCode = normalizeFacultyId(profile.facultyCode);
  if (!canonicalCode) return null;

  const duplicateCount = facultyProfiles.filter(
    (p) => facultyIdKey(p.facultyCode) === facultyIdKey(canonicalCode)
  ).length;
  if (duplicateCount > 1) return null;

  const refreshed: AuthUser = {
    ...user,
    id:
      user.id === 'usr_faculty_pilot'
        ? user.id
        : buildDeterministicFacultyUid(canonicalCode, profile.authUid),
    username: canonicalCode,
    facultyCode: canonicalCode,
    facultyProfileId: profile.id,
    displayName: profile.fullName,
    email: profile.email || undefined,
  };
  persistLocalSession(refreshed);
  return refreshed;
}

export async function clearStoredSession(): Promise<void> {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore
  }
  try {
    if (auth.currentUser) {
      await signOut(auth);
    }
  } catch {
    // Ignore sign-out errors when offline
  }
}
