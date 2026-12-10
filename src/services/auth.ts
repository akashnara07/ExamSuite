import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { collection, doc, getDoc, getDocs, limit, query, setDoc, where } from 'firebase/firestore';
import type { AuthUser, FacultyProfile, UserRole } from '../types/exam';
import {
  buildDeterministicFacultyUid,
  facultyIdKey,
  normalizeFacultyId,
} from './allocationLogic';
import { examRepository } from './db';
import { auth, BOOTSTRAPPED_ADMIN_EMAIL, db, googleProvider } from './firebase';

/**
 * Authentication module for SRMCOP ExamSuite.
 * - Uses institutional Faculty ID (Faculty Master `facultyCode`) as the canonical faculty username.
 * - Preserves existing password authentication and Firebase Google authentication without adding
 *   new login methods or exposing credentials in Firestore.
 */

const SESSION_STORAGE_KEY = 'srmcop_examsuite_auth_session_v1';

interface PilotAccount {
  id: string;
  username: string;
  password: string;
  displayName: string;
  role: UserRole;
  roleLabel: string;
}

/**
 * Local pilot/demo credentials are strictly restricted to Vite development mode (`import.meta.env.DEV`).
 * In production builds (`vite build` / Vercel), `import.meta.env.DEV` is statically replaced with `false`,
 * disabling local pilot login and stripping these entries from the compiled production bundle.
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

export type FacultyIdResolutionResult =
  | { status: 'ok'; profile: FacultyProfile }
  | { status: 'not_found' }
  | { status: 'inactive'; error: string }
  | { status: 'duplicate'; error: string }
  | { status: 'missing_id'; error: string };

/**
 * Safely resolves an entered Faculty ID (case-insensitive) to a unique active Faculty Master record.
 * Refuses ambiguous duplicate Faculty IDs, missing Faculty IDs, and deactivated accounts.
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
    // Backward compatibility: allow matching legacy username if it maps uniquely to a profile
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

  // Ensure the matched profile's Faculty ID is not duplicated elsewhere in Faculty Master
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

/**
 * Authenticates a user using:
 * 1) Institutional email or Faculty ID (resolved against Faculty Master) via Firebase Auth Email/Password,
 * 2) Local development-only pilot accounts (strictly disabled & stripped in production builds).
 */
export async function authenticateCredentials(
  rawUsername: string,
  password: string,
  overrideProfiles?: FacultyProfile[]
): Promise<{ ok: true; user: AuthUser } | { ok: false; error: string }> {
  const trimmed = rawUsername.trim();
  const normalizedLower = trimmed.toLowerCase();
  if (!trimmed || !password) {
    return { ok: false, error: 'Please enter both Faculty ID / email and password.' };
  }

  const profiles =
    overrideProfiles ??
    (await examRepository.listFacultyProfiles().catch(() => [] as FacultyProfile[]));

  // 1. Local development-only pilot/admin accounts (never active in production builds)
  if (import.meta.env.DEV) {
    const matchedPilot = PILOT_ACCOUNTS.find(
      (acc) => acc.username.toLowerCase() === normalizedLower && acc.password === password
    );

    if (matchedPilot) {
      let linkedProfile: FacultyProfile | null = null;
      if (matchedPilot.role === 'faculty' && profiles.length > 0) {
        const resolution = resolveFacultyIdentityById(trimmed, profiles);
        if (resolution.status === 'ok') {
          linkedProfile = resolution.profile;
        }
      }

      const user: AuthUser = linkedProfile
        ? {
            id: matchedPilot.id,
            username: normalizeFacultyId(linkedProfile.facultyCode) || matchedPilot.username,
            facultyCode: normalizeFacultyId(linkedProfile.facultyCode) || undefined,
            facultyProfileId: linkedProfile.id,
            displayName: linkedProfile.fullName || matchedPilot.displayName,
            email: linkedProfile.email || undefined,
            role: 'faculty',
            roleLabel: 'Faculty',
            authProvider: 'pilot',
          }
        : {
            id: matchedPilot.id,
            username: matchedPilot.username,
            displayName: matchedPilot.displayName,
            role: matchedPilot.role,
            roleLabel: matchedPilot.roleLabel,
            authProvider: 'pilot',
          };

      persistLocalSession(user);
      return { ok: true, user };
    }
  }

  // 2. Direct Firebase Email/Password authentication when an email address is entered
  if (trimmed.includes('@') && !overrideProfiles) {
    try {
      const cred = await signInWithEmailAndPassword(auth, normalizedLower, password);
      const fbUser = await resolveFirebaseAuthUser(cred.user);
      try {
        localStorage.removeItem(SESSION_STORAGE_KEY);
      } catch {
        // Ignore
      }
      return { ok: true, user: fbUser };
    } catch (err) {
      const fbCode = (err as { code?: string })?.code || '';
      if (fbCode === 'auth/too-many-requests') {
        return {
          ok: false,
          error: 'Too many failed sign-in attempts. Please wait a moment and try again.',
        };
      }
      return {
        ok: false,
        error:
          'Invalid email or password. You can also use "Sign in with Google" with your institutional account.',
      };
    }
  }

  // 3. Resolve Faculty ID from Faculty Master
  const resolution = resolveFacultyIdentityById(trimmed, profiles);
  if (
    resolution.status === 'duplicate' ||
    resolution.status === 'inactive' ||
    resolution.status === 'missing_id'
  ) {
    return { ok: false, error: resolution.error };
  }

  if (resolution.status === 'ok') {
    const profile = resolution.profile;

    // 3a. Authenticate against Firebase Email/Password using the mapped institutional email
    if (profile.email && !overrideProfiles) {
      try {
        const cred = await signInWithEmailAndPassword(auth, profile.email, password);
        const fbUser = await resolveFirebaseAuthUser(cred.user, profile);
        try {
          localStorage.removeItem(SESSION_STORAGE_KEY);
        } catch {
          // Ignore
        }
        return { ok: true, user: fbUser };
      } catch (err) {
        const fbCode = (err as { code?: string })?.code || '';
        if (fbCode === 'auth/too-many-requests') {
          return {
            ok: false,
            error: 'Too many failed sign-in attempts. Please wait a moment and try again.',
          };
        }
        if (fbCode === 'auth/wrong-password' || fbCode === 'auth/invalid-credential') {
          return {
            ok: false,
            error: 'Invalid Faculty ID or password. Please check your credentials and try again.',
          };
        }
        if (!import.meta.env.DEV) {
          return {
            ok: false,
            error:
              'Password sign-in is not configured for this account. Please use "Sign in with Google" with your institutional email.',
          };
        }
      }
    }

    // 3b. Local development-only pilot password fallback (never enabled in production builds)
    if (
      import.meta.env.DEV &&
      EXISTING_PILOT_FACULTY_PASSWORD &&
      password === EXISTING_PILOT_FACULTY_PASSWORD
    ) {
      const user = buildPilotFacultyAuthUser(profile);
      persistLocalSession(user);
      return { ok: true, user };
    }

    return {
      ok: false,
      error: 'Invalid Faculty ID or password. Please check your credentials and try again.',
    };
  }

  return {
    ok: false,
    error: import.meta.env.DEV
      ? 'Invalid Faculty ID or password. Please check your credentials and try again.'
      : 'Account not found. Please sign in with your institutional email and password or use "Sign in with Google".',
  };
}

/**
 * Looks up a Firebase-authenticated user's matching Faculty Master profile without ever
 * listing unrelated faculty records (strictly scoped by authUid or verified institutional email).
 */
async function findMatchingFacultyProfileForFirebaseUser(
  fbUser: FirebaseUser
): Promise<FacultyProfile | null> {
  const email = (fbUser.email || '').trim().toLowerCase();
  const candidates = new Map<string, FacultyProfile>();

  // 1. Scoped Firestore lookup (strictly own authUid / verified email per firestore.rules)
  try {
    const byUidSnap = await getDocs(
      query(collection(db, 'facultyProfiles'), where('authUid', '==', fbUser.uid), limit(5))
    );
    for (const d of byUidSnap.docs) {
      const p = d.data() as FacultyProfile;
      candidates.set(p.id, p);
    }
  } catch {
    // Offline or not yet linked by authUid
  }

  if (candidates.size === 0 && email && fbUser.emailVerified) {
    try {
      const byEmailSnap = await getDocs(
        query(collection(db, 'facultyProfiles'), where('email', '==', email), limit(5))
      );
      for (const d of byEmailSnap.docs) {
        const p = d.data() as FacultyProfile;
        candidates.set(p.id, p);
      }
    } catch {
      // Offline or unverified email
    }
  }

  // 2. Local IndexedDB fallback when offline
  if (candidates.size === 0) {
    try {
      const localProfiles = await examRepository.listFacultyProfiles();
      for (const p of localProfiles) {
        if (
          (p.authUid && p.authUid === fbUser.uid) ||
          (email && p.email.trim().toLowerCase() === email)
        ) {
          candidates.set(p.id, p);
        }
      }
    } catch {
      // Ignore IndexedDB unavailability
    }
  }

  const matchedList = Array.from(candidates.values()).filter((p) => p.active);
  if (matchedList.length !== 1) return null;
  const profile = matchedList[0];
  return normalizeFacultyId(profile.facultyCode) ? profile : null;
}

export async function resolveFirebaseAuthUser(
  fbUser: FirebaseUser,
  knownProfile?: FacultyProfile | null
): Promise<AuthUser> {
  const email = (fbUser.email || '').toLowerCase();
  const baseUsername = email ? email.split('@')[0] : fbUser.uid.slice(0, 10);
  let role: UserRole = 'faculty';

  if (email === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase() && fbUser.emailVerified) {
    role = 'admin';
  } else {
    try {
      const adminSnap = await getDoc(doc(db, 'admins', fbUser.uid));
      if (adminSnap.exists()) {
        role = 'admin';
      }
    } catch {
      // Non-admin user reading /admins/{uid} cleanly falls back to faculty
    }
  }

  const linkedProfile =
    role === 'faculty'
      ? knownProfile ?? (await findMatchingFacultyProfileForFirebaseUser(fbUser))
      : null;

  const canonicalFacultyCode = linkedProfile
    ? normalizeFacultyId(linkedProfile.facultyCode)
    : '';

  const authUser: AuthUser = {
    id: fbUser.uid,
    username: canonicalFacultyCode || baseUsername,
    facultyCode: canonicalFacultyCode || undefined,
    facultyProfileId: linkedProfile?.id || undefined,
    displayName: linkedProfile?.fullName || fbUser.displayName || canonicalFacultyCode || baseUsername,
    email: fbUser.email || linkedProfile?.email || undefined,
    photoURL: fbUser.photoURL || undefined,
    role,
    roleLabel: role === 'admin' ? 'Sessional Committee – Admin' : 'Faculty',
    authProvider: 'firebase',
  };

  // Sync user profile document cleanly (linking verified Faculty ID for server-side Firestore rules)
  try {
    const profileRef = doc(db, 'users', fbUser.uid);
    const existing = await getDoc(profileRef);
    const now = new Date().toISOString();
    const identityPatch: Record<string, unknown> = {
      displayName: authUser.displayName,
      username: authUser.username,
      updatedAt: now,
    };
    if (canonicalFacultyCode && linkedProfile?.id) {
      identityPatch.facultyCode = canonicalFacultyCode;
      identityPatch.facultyProfileId = linkedProfile.id;
    }

    if (!existing.exists()) {
      await setDoc(profileRef, {
        uid: fbUser.uid,
        email: fbUser.email || `${baseUsername}@srmist.edu.in`,
        role: authUser.role,
        ...identityPatch,
      });
    } else {
      await setDoc(profileRef, identityPatch, { merge: true });
    }
  } catch {
    // Offline or restricted profile update should never block login
  }

  return authUser;
}

export async function signInWithGoogleFirebase(): Promise<
  { ok: true; user: AuthUser } | { ok: false; error: string }
> {
  try {
    const cred = await signInWithPopup(auth, googleProvider);
    const user = await resolveFirebaseAuthUser(cred.user);
    // Clear any local pilot session when authenticated with Firebase
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore
    }
    return { ok: true, user };
  } catch (err) {
    const msg =
      err instanceof Error && err.message.includes('popup-closed-by-user')
        ? 'Sign-in window was closed before completion.'
        : err instanceof Error
        ? err.message
        : 'Unable to complete Google sign-in.';
    return { ok: false, error: msg };
  }
}

export function subscribeFirebaseAuth(
  onUserChanged: (user: AuthUser | null) => void
): () => void {
  return onAuthStateChanged(auth, async (fbUser) => {
    if (!fbUser) {
      onUserChanged(null);
      return;
    }
    const resolved = await resolveFirebaseAuthUser(fbUser);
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
        };
      }

      // Restore Faculty ID session (re-validated against Faculty Master in App on mount)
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
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Re-validates a restored Faculty ID pilot session against the latest Faculty Master directory.
 * Returns null if the profile was deactivated or invalidated (or if pilot auth is disabled in production).
 */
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

  if (!profile || !profile.active) return null;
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
