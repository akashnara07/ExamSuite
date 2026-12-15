import type {
  FacultyAccountStatus,
  FacultyAuthSignal,
  FacultyProfile,
  FacultyRegistrationIndexEntry,
  FacultyRegistrationIndexMeta,
  FacultyUidClaim,
} from '../types/exam';
import { facultyIdKey, isValidFacultyId, normalizeFacultyId } from './allocationLogic';

/**
 * Canonical Faculty Identity Matching, Registration Lookup Projection & Diagnostic Engine
 * for SRMCOP ExamSuite.
 *
 * Authoritative source of truth: Admin-maintained Faculty Master (/facultyProfiles).
 * Reused across Phase 1 registration, Phase 2 sign-in, atomic UID linking, session restoration,
 * registration lookup index derivation, and Admin diagnostic reporting.
 */

export const INSTITUTIONAL_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeCanonicalFacultyId(raw: string | null | undefined): string {
  return normalizeFacultyId(raw);
}

export function canonicalFacultyIdKey(raw: string | null | undefined): string {
  return facultyIdKey(raw);
}

export function normalizeInstitutionalEmail(raw: string | null | undefined): string {
  return (raw || '').trim().toLowerCase();
}

export function isValidInstitutionalEmailFormat(raw: string | null | undefined): boolean {
  const email = normalizeInstitutionalEmail(raw);
  return email.length > 0 && email.length <= 254 && INSTITUTIONAL_EMAIL_REGEX.test(email);
}

export function getProfileNormalizedEmail(profile: Pick<FacultyProfile, 'email' | 'normalizedEmail'>): string {
  return normalizeInstitutionalEmail(profile.normalizedEmail || profile.email);
}

export function getProfileDisplayEmail(profile: Pick<FacultyProfile, 'email' | 'normalizedEmail'>): string {
  const raw = (profile.email || '').trim();
  return raw || getProfileNormalizedEmail(profile);
}

export interface DeduplicatedFacultyProfilesResult {
  /** Unique Faculty Master records keyed strictly by canonical Firestore document ID (`id`). */
  uniqueProfiles: FacultyProfile[];
  /** Total raw entries received before document-ID deduplication. */
  rawInputCount: number;
  /** Number of unique Faculty Master documents retained. */
  uniqueDocumentCount: number;
  /** Number of repeated entries removed because they shared an already-seen Firestore document ID. */
  repeatedInputCount: number;
  /** Unique canonical Firestore document IDs that appeared more than once in the input. */
  repeatedDocumentIds: string[];
}

/**
 * Deduplicates a Faculty Master profile list strictly by canonical Firestore document ID (`profile.id`).
 *
 * Critical guarantees:
 * - NEVER deduplicates by Faculty ID (`facultyCode`), institutional email, or full name —
 *   distinct Firestore documents with matching Faculty IDs, emails, or names are ALWAYS preserved
 *   so genuine duplicate documents are accurately detected.
 * - When the exact same Firestore document ID appears multiple times (e.g., merged snapshots or
 *   overlapping pagination pages), keeps the freshest representation (`updatedAt` comparison,
 *   falling back to the latest occurrence) and records the removed repetition count.
 */
export function deduplicateFacultyProfilesByDocumentId(
  profiles: FacultyProfile[]
): DeduplicatedFacultyProfilesResult {
  const byDocId = new Map<string, FacultyProfile>();
  const repeatedIds = new Set<string>();
  let repeatedInputCount = 0;

  for (let i = 0; i < profiles.length; i++) {
    const raw = profiles[i];
    if (!raw) continue;
    const canonicalDocId = (raw.id || '').trim();
    const mapKey = canonicalDocId || `__missing_doc_id_${i}`;
    const record: FacultyProfile = canonicalDocId
      ? { ...raw, id: canonicalDocId }
      : raw;

    const existing = byDocId.get(mapKey);
    if (!existing) {
      byDocId.set(mapKey, record);
      continue;
    }

    repeatedInputCount += 1;
    if (canonicalDocId) {
      repeatedIds.add(canonicalDocId);
    }

    // Prefer the record with the newer updatedAt timestamp (or latest occurrence on tie)
    const existingUpdated = (existing.updatedAt || '').trim();
    const candidateUpdated = (record.updatedAt || '').trim();
    if (!existingUpdated || (candidateUpdated && candidateUpdated >= existingUpdated)) {
      byDocId.set(mapKey, record);
    }
  }

  const uniqueProfiles = Array.from(byDocId.values());
  return {
    uniqueProfiles,
    rawInputCount: profiles.length,
    uniqueDocumentCount: uniqueProfiles.length,
    repeatedInputCount,
    repeatedDocumentIds: Array.from(repeatedIds).sort(),
  };
}

/**
 * Computes a deterministic 64-character lowercase SHA-256 hex digest of
 * `${facultyIdKey(facultyId)}|${normalizeInstitutionalEmail(email)}`.
 *
 * Uses Web Crypto `crypto.subtle.digest` in browsers and Node.js 20+ (both provide `globalThis.crypto.subtle`).
 */
export async function computeFacultyLookupHash(
  facultyId: string,
  email: string
): Promise<string> {
  const codeKey = canonicalFacultyIdKey(facultyId);
  const emailNorm = normalizeInstitutionalEmail(email);
  const payload = `${codeKey}|${emailNorm}`;
  const encoded = new TextEncoder().encode(payload);

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto SHA-256 is unavailable in this runtime environment.');
  }

  const digest = await subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface FacultyIdentityConfirmation {
  facultyProfileId: string;
  facultyCode: string;
  fullName: string;
  designation: string;
  department: string;
  email: string;
  normalizedEmail: string;
  lookupHash?: string;
}

export type FacultyIdentityMatchOutcome =
  | 'matched_eligible'
  | 'matched_linked'
  | 'invalid_input'
  | 'not_found'
  | 'id_email_mismatch'
  | 'cross_record_mismatch'
  | 'duplicate_faculty_id'
  | 'duplicate_email'
  | 'ambiguous_match'
  | 'inactive'
  | 'flagged_for_review'
  | 'suspended'
  | 'already_registered'
  | 'linked_to_another_account';

export interface FacultyIdentityMatchResult {
  ok: boolean;
  outcome: FacultyIdentityMatchOutcome;
  profile: FacultyProfile | null;
  confirmation: FacultyIdentityConfirmation | null;
  canonicalFacultyId: string;
  normalizedEmail: string;
  duplicateProfiles: FacultyProfile[];
  message: string;
  adminReferralRequired: boolean;
}

/**
 * Single authoritative identity-matching function for SRMCOP ExamSuite.
 *
 * Guarantees:
 * - Both canonical Faculty ID and normalized institutional email MUST match the SAME Faculty Master record.
 * - Handles legacy records with inconsistent casing or surrounding whitespace safely.
 * - Detects duplicate Faculty IDs and duplicate institutional emails across the candidate pool;
 *   never silently picks the first record.
 * - Enforces active status, suspension status, review-flag status, and UID ownership consistency.
 */
export function matchFacultyMasterIdentity(params: {
  profiles: FacultyProfile[];
  enteredFacultyId: string;
  enteredEmail: string;
  firebaseUid?: string | null;
  mode: 'registration' | 'sign_in' | 'session_restore';
}): FacultyIdentityMatchResult {
  const canonicalFacultyId = normalizeCanonicalFacultyId(params.enteredFacultyId);
  const enteredCodeKey = canonicalFacultyIdKey(canonicalFacultyId);
  const normalizedEmail = normalizeInstitutionalEmail(params.enteredEmail);
  const firebaseUid = (params.firebaseUid || '').trim();

  if (!canonicalFacultyId || !isValidFacultyId(canonicalFacultyId)) {
    return {
      ok: false,
      outcome: 'invalid_input',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: [],
      message:
        'Enter a valid Faculty ID (letters, numbers, hyphens, dots, slashes, or underscores without spaces).',
      adminReferralRequired: false,
    };
  }

  if (!isValidInstitutionalEmailFormat(normalizedEmail)) {
    return {
      ok: false,
      outcome: 'invalid_input',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: [],
      message: 'Enter a valid institutional email address.',
      adminReferralRequired: false,
    };
  }

  // Deduplicate strictly by canonical Firestore document ID so repeated snapshots of the
  // same document never mask or fabricate duplicate Faculty ID / email conflicts.
  const { uniqueProfiles } = deduplicateFacultyProfilesByDocumentId(params.profiles);

  const codeMatches = uniqueProfiles.filter(
    (p) => canonicalFacultyIdKey(p.facultyCode) === enteredCodeKey
  );
  const emailMatches = uniqueProfiles.filter(
    (p) => getProfileNormalizedEmail(p) === normalizedEmail
  );
  const sameRecordMatches = uniqueProfiles.filter(
    (p) =>
      canonicalFacultyIdKey(p.facultyCode) === enteredCodeKey &&
      getProfileNormalizedEmail(p) === normalizedEmail
  );

  // 1. Duplicate Faculty ID detection (never pick first match)
  if (codeMatches.length > 1) {
    return {
      ok: false,
      outcome: 'duplicate_faculty_id',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: codeMatches,
      message:
        'Multiple Faculty Master records share this Faculty ID. Registration and sign-in are paused until the Sessional Committee Administrator resolves the duplicate record.',
      adminReferralRequired: true,
    };
  }

  // 2. Duplicate institutional email detection (never pick first match)
  if (emailMatches.length > 1) {
    return {
      ok: false,
      outcome: 'duplicate_email',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: emailMatches,
      message:
        'Multiple Faculty Master records share this institutional email address. Please contact the Sessional Committee Administrator to resolve the duplicate record.',
      adminReferralRequired: true,
    };
  }

  // 3. Ambiguous multi-record match safeguard
  if (sameRecordMatches.length > 1) {
    return {
      ok: false,
      outcome: 'ambiguous_match',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: sameRecordMatches,
      message:
        'Faculty Master identity lookup returned multiple conflicting records. Please contact the Sessional Committee Administrator.',
      adminReferralRequired: true,
    };
  }

  // 4. Same-record requirement: BOTH Faculty ID and email must match the SAME Faculty Master document
  if (sameRecordMatches.length === 0) {
    if (codeMatches.length === 0 && emailMatches.length === 0) {
      return {
        ok: false,
        outcome: 'not_found',
        profile: null,
        confirmation: null,
        canonicalFacultyId,
        normalizedEmail,
        duplicateProfiles: [],
        message:
          'No matching Faculty Master record was found for this Faculty ID and institutional email. Please confirm your institutional details with the Sessional Committee Administrator.',
        adminReferralRequired: false,
      };
    }

    if (
      codeMatches.length === 1 &&
      emailMatches.length === 1 &&
      codeMatches[0].id !== emailMatches[0].id
    ) {
      return {
        ok: false,
        outcome: 'cross_record_mismatch',
        profile: null,
        confirmation: null,
        canonicalFacultyId,
        normalizedEmail,
        duplicateProfiles: [],
        message:
          'The entered Faculty ID and institutional email do not match the same Faculty Master record. Please verify both details with the Sessional Committee Administrator.',
        adminReferralRequired: false,
      };
    }

    return {
      ok: false,
      outcome: 'id_email_mismatch',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: [],
      message:
        'The entered Faculty ID and institutional email do not match the same Faculty Master record. Please check both fields or contact the Sessional Committee Administrator.',
      adminReferralRequired: false,
    };
  }

  const matched = sameRecordMatches[0];
  const matchedCanonicalCode = normalizeCanonicalFacultyId(matched.facultyCode);
  const matchedDisplayEmail = getProfileDisplayEmail(matched);
  const matchedNormEmail = getProfileNormalizedEmail(matched);

  const confirmation: FacultyIdentityConfirmation = {
    facultyProfileId: matched.id,
    facultyCode: matchedCanonicalCode,
    fullName: (matched.fullName || '').trim(),
    designation: (matched.designation || '').trim(),
    department: (matched.department || '').trim(),
    email: matchedDisplayEmail,
    normalizedEmail: matchedNormEmail,
  };

  // 5. Lifecycle & governance eligibility checks
  if (!matched.active) {
    return {
      ok: false,
      outcome: 'inactive',
      profile: matched,
      confirmation: null,
      canonicalFacultyId: matchedCanonicalCode,
      normalizedEmail: matchedNormEmail,
      duplicateProfiles: [],
      message:
        'This Faculty Master profile is currently inactive. Please contact the Sessional Committee Administrator to reactivate your profile before registering or signing in.',
      adminReferralRequired: true,
    };
  }

  if (matched.accountStatus === 'suspended') {
    return {
      ok: false,
      outcome: 'suspended',
      profile: matched,
      confirmation: null,
      canonicalFacultyId: matchedCanonicalCode,
      normalizedEmail: matchedNormEmail,
      duplicateProfiles: [],
      message:
        'Your Faculty Portal access has been suspended by the Sessional Committee Administrator. Please contact the Administrator for assistance.',
      adminReferralRequired: true,
    };
  }

  if (matched.accountStatus === 'requires_review') {
    return {
      ok: false,
      outcome: 'flagged_for_review',
      profile: matched,
      confirmation: null,
      canonicalFacultyId: matchedCanonicalCode,
      normalizedEmail: matchedNormEmail,
      duplicateProfiles: [],
      message:
        'Your Faculty Master profile is flagged for Administrator review. Please contact the Sessional Committee Administrator to clear the review flag.',
      adminReferralRequired: true,
    };
  }

  const linkedUid = (matched.authUid || '').trim();

  if (params.mode === 'registration') {
    if (linkedUid) {
      return {
        ok: false,
        outcome: 'already_registered',
        profile: matched,
        confirmation: null,
        canonicalFacultyId: matchedCanonicalCode,
        normalizedEmail: matchedNormEmail,
        duplicateProfiles: [],
        message:
          'This Faculty Master profile is already registered and linked to an active Faculty Portal account. Please sign in with your Faculty ID or use Forgot Password.',
        adminReferralRequired: false,
      };
    }

    return {
      ok: true,
      outcome: 'matched_eligible',
      profile: matched,
      confirmation,
      canonicalFacultyId: matchedCanonicalCode,
      normalizedEmail: matchedNormEmail,
      duplicateProfiles: [],
      message: 'Faculty Master identity verified.',
      adminReferralRequired: false,
    };
  }

  // Sign-in or session restore mode
  if (linkedUid) {
    if (firebaseUid && linkedUid !== firebaseUid) {
      return {
        ok: false,
        outcome: 'linked_to_another_account',
        profile: matched,
        confirmation: null,
        canonicalFacultyId: matchedCanonicalCode,
        normalizedEmail: matchedNormEmail,
        duplicateProfiles: [],
        message:
          'This Faculty Master profile is already linked to a different login identity. Please contact the Sessional Committee Administrator.',
        adminReferralRequired: true,
      };
    }
    return {
      ok: true,
      outcome: 'matched_linked',
      profile: matched,
      confirmation,
      canonicalFacultyId: matchedCanonicalCode,
      normalizedEmail: matchedNormEmail,
      duplicateProfiles: [],
      message: 'Faculty Master identity verified and linked.',
      adminReferralRequired: false,
    };
  }

  return {
    ok: true,
    outcome: 'matched_eligible',
    profile: matched,
    confirmation,
    canonicalFacultyId: matchedCanonicalCode,
    normalizedEmail: matchedNormEmail,
    duplicateProfiles: [],
    message: 'Faculty Master identity verified and eligible for secure UID linking.',
    adminReferralRequired: false,
  };
}

/**
 * Evaluates a `/facultyRegistrationIndex/{lookupHash}` projection document using the exact same
 * eligibility and duplicate-detection semantics as `matchFacultyMasterIdentity`.
 */
export function evaluateRegistrationIndexEntry(
  entry: FacultyRegistrationIndexEntry
): FacultyIdentityMatchResult {
  const canonicalFacultyId = normalizeCanonicalFacultyId(entry.facultyCode);
  const normalizedEmail = normalizeInstitutionalEmail(entry.normalizedEmail || entry.email);

  if (entry.duplicateCode) {
    return {
      ok: false,
      outcome: 'duplicate_faculty_id',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: [],
      message:
        'Multiple Faculty Master records share this Faculty ID. Registration is paused until the Sessional Committee Administrator resolves the duplicate record.',
      adminReferralRequired: true,
    };
  }

  if (entry.duplicateEmail) {
    return {
      ok: false,
      outcome: 'duplicate_email',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: [],
      message:
        'Multiple Faculty Master records share this institutional email address. Please contact the Sessional Committee Administrator to resolve the duplicate record.',
      adminReferralRequired: true,
    };
  }

  if (entry.ambiguous || !entry.facultyProfileId) {
    return {
      ok: false,
      outcome: 'ambiguous_match',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: [],
      message:
        'Faculty Master identity record is ambiguous and requires Administrator verification before registration.',
      adminReferralRequired: true,
    };
  }

  if (!entry.active) {
    return {
      ok: false,
      outcome: 'inactive',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: [],
      message:
        'This Faculty Master profile is currently inactive. Please contact the Sessional Committee Administrator to reactivate your profile before registering.',
      adminReferralRequired: true,
    };
  }

  if (entry.accountStatus === 'suspended') {
    return {
      ok: false,
      outcome: 'suspended',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: [],
      message:
        'Your Faculty Portal access has been suspended by the Sessional Committee Administrator. Please contact the Administrator for assistance.',
      adminReferralRequired: true,
    };
  }

  if (entry.accountStatus === 'requires_review') {
    return {
      ok: false,
      outcome: 'flagged_for_review',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: [],
      message:
        'Your Faculty Master profile is flagged for Administrator review. Please contact the Sessional Committee Administrator before registering.',
      adminReferralRequired: true,
    };
  }

  if (entry.alreadyLinked || entry.accountStatus === 'active') {
    return {
      ok: false,
      outcome: 'already_registered',
      profile: null,
      confirmation: null,
      canonicalFacultyId,
      normalizedEmail,
      duplicateProfiles: [],
      message:
        'This Faculty Master profile is already registered and linked to an active Faculty Portal account. Please sign in with your Faculty ID or use Forgot Password.',
      adminReferralRequired: false,
    };
  }

  return {
    ok: true,
    outcome: 'matched_eligible',
    profile: null,
    confirmation: {
      facultyProfileId: entry.facultyProfileId,
      facultyCode: canonicalFacultyId,
      fullName: (entry.fullName || '').trim(),
      designation: (entry.designation || '').trim(),
      department: (entry.department || '').trim(),
      email: (entry.email || normalizedEmail).trim(),
      normalizedEmail,
      lookupHash: entry.lookupHash,
    },
    canonicalFacultyId,
    normalizedEmail,
    duplicateProfiles: [],
    message: 'Faculty Master identity verified.',
    adminReferralRequired: false,
  };
}

/**
 * Derives deterministic `/facultyRegistrationIndex/{lookupHash}` projection records strictly
 * from the authoritative Faculty Master collection (`/facultyProfiles`).
 *
 * - Never mutates or recreates `/facultyProfiles`.
 * - Encodes `duplicateCode`, `duplicateEmail`, and `ambiguous` flags whenever duplicates exist
 *   anywhere in Faculty Master so Phase 1 blocks ambiguous registrations deterministically.
 */
export async function buildFacultyRegistrationIndexProjection(
  profiles: FacultyProfile[],
  updatedBy: string,
  nowIso = new Date().toISOString()
): Promise<{
  entries: FacultyRegistrationIndexEntry[];
  meta: FacultyRegistrationIndexMeta;
}> {
  // Deduplicate strictly by canonical Firestore document ID before checking for
  // duplicate Faculty IDs or duplicate institutional emails across distinct documents.
  const { uniqueProfiles } = deduplicateFacultyProfilesByDocumentId(profiles);

  const codeCounts = new Map<string, number>();
  const emailCounts = new Map<string, number>();

  for (const p of uniqueProfiles) {
    const ck = canonicalFacultyIdKey(p.facultyCode);
    if (ck) codeCounts.set(ck, (codeCounts.get(ck) ?? 0) + 1);
    const em = getProfileNormalizedEmail(p);
    if (em && isValidInstitutionalEmailFormat(em)) {
      emailCounts.set(em, (emailCounts.get(em) ?? 0) + 1);
    }
  }

  const byHash = new Map<string, FacultyProfile[]>();
  for (const p of uniqueProfiles) {
    const canonicalCode = normalizeCanonicalFacultyId(p.facultyCode);
    const normEmail = getProfileNormalizedEmail(p);
    if (!canonicalCode || !isValidFacultyId(canonicalCode) || !isValidInstitutionalEmailFormat(normEmail)) {
      continue;
    }
    const lookupHash = await computeFacultyLookupHash(canonicalCode, normEmail);
    const list = byHash.get(lookupHash) ?? [];
    list.push(p);
    byHash.set(lookupHash, list);
  }

  const entries: FacultyRegistrationIndexEntry[] = [];
  for (const [lookupHash, bucket] of byHash.entries()) {
    const primary = bucket[0];
    const canonicalCode = normalizeCanonicalFacultyId(primary.facultyCode);
    const codeKey = canonicalFacultyIdKey(canonicalCode);
    const normEmail = getProfileNormalizedEmail(primary);
    const displayEmail = getProfileDisplayEmail(primary);

    const duplicateCode = (codeCounts.get(codeKey) ?? 0) > 1;
    const duplicateEmail = (emailCounts.get(normEmail) ?? 0) > 1;
    const exactDuplicatePair = bucket.length > 1;
    const ambiguous = duplicateCode || duplicateEmail || exactDuplicatePair;

    const alreadyLinked = bucket.some((p) => Boolean((p.authUid || '').trim()));
    const anySuspended = bucket.some((p) => p.accountStatus === 'suspended');
    const anyRequiresReview = bucket.some((p) => p.accountStatus === 'requires_review');
    const derivedStatus: FacultyAccountStatus = anySuspended
      ? 'suspended'
      : anyRequiresReview || ambiguous
      ? 'requires_review'
      : alreadyLinked
      ? 'active'
      : primary.accountStatus || 'not_registered';

    entries.push({
      lookupHash,
      facultyProfileId: ambiguous ? null : primary.id,
      facultyCode: canonicalCode,
      fullName: (primary.fullName || '').trim(),
      designation: (primary.designation || '').trim(),
      department: (primary.department || '').trim(),
      email: displayEmail,
      normalizedEmail: normEmail,
      active: bucket.every((p) => Boolean(p.active)),
      accountStatus: derivedStatus,
      alreadyLinked,
      duplicateCode,
      duplicateEmail,
      ambiguous,
      updatedAt: nowIso,
    });
  }

  entries.sort((a, b) => a.facultyCode.localeCompare(b.facultyCode));

  return {
    entries,
    meta: {
      initialized: true,
      indexedCount: entries.length,
      profileCount: uniqueProfiles.length,
      updatedAt: nowIso,
      updatedBy: (updatedBy || 'Admin').trim().slice(0, 160),
    },
  };
}

export interface FacultyRegistrationIndexSyncPreview {
  /** Total raw profile entries received before canonical Firestore document-ID deduplication. */
  rawInputCount: number;
  /** Number of repeated entries sharing an already-seen Firestore document ID removed prior to analysis. */
  repeatedInputCount: number;
  /** Canonical Firestore document IDs that appeared more than once in the raw input. */
  repeatedDocumentIds: string[];
  /** Number of unique Faculty Master Firestore documents processed. */
  totalProfilesToIndex: number;
  indexableProfileCount: number;
  skippedInvalidProfileCount: number;
  uniqueLookupEntriesCount: number;
  entriesToCreateCount: number;
  entriesToUpdateCount: number;
  /** Number of distinct Faculty Master documents sharing a normalized Faculty ID with another distinct document. */
  duplicateFacultyIdRecordCount: number;
  /** Number of normalized Faculty IDs shared by more than one distinct Firestore document. */
  duplicateFacultyIdGroupCount: number;
  /** Number of distinct Faculty Master documents sharing a normalized institutional email with another distinct document. */
  duplicateEmailRecordCount: number;
  /** Number of normalized institutional emails shared by more than one distinct Firestore document. */
  duplicateEmailGroupCount: number;
  ambiguousEntryCount: number;
  staleIndexDocCount: number;
  staleIndexDocIds: string[];
  entries: FacultyRegistrationIndexEntry[];
  meta: FacultyRegistrationIndexMeta;
}

/**
 * Pure pre-confirmation summary builder for `/facultyRegistrationIndex` synchronization.
 * Deduplicates strictly by canonical Firestore document ID first, then computes exact impact
 * counts across distinct Firestore documents without modifying any Faculty Master record or
 * writing to Firestore.
 */
export async function buildFacultyRegistrationIndexSyncPreview(params: {
  profiles: FacultyProfile[];
  existingIndexDocIds: string[];
  updatedBy: string;
  nowIso?: string;
}): Promise<FacultyRegistrationIndexSyncPreview> {
  const { profiles, existingIndexDocIds, updatedBy, nowIso = new Date().toISOString() } = params;
  const dedup = deduplicateFacultyProfilesByDocumentId(profiles);
  const { uniqueProfiles } = dedup;

  const { entries, meta } = await buildFacultyRegistrationIndexProjection(
    uniqueProfiles,
    updatedBy,
    nowIso
  );

  const codeCounts = new Map<string, number>();
  const emailCounts = new Map<string, number>();
  let indexableProfileCount = 0;

  for (const p of uniqueProfiles) {
    const canonicalCode = normalizeCanonicalFacultyId(p.facultyCode);
    const codeKey = canonicalFacultyIdKey(canonicalCode);
    const normEmail = getProfileNormalizedEmail(p);
    if (codeKey) {
      codeCounts.set(codeKey, (codeCounts.get(codeKey) ?? 0) + 1);
    }
    if (normEmail && isValidInstitutionalEmailFormat(normEmail)) {
      emailCounts.set(normEmail, (emailCounts.get(normEmail) ?? 0) + 1);
    }
    if (canonicalCode && isValidFacultyId(canonicalCode) && isValidInstitutionalEmailFormat(normEmail)) {
      indexableProfileCount += 1;
    }
  }

  let duplicateFacultyIdRecordCount = 0;
  let duplicateFacultyIdGroupCount = 0;
  for (const count of codeCounts.values()) {
    if (count > 1) {
      duplicateFacultyIdGroupCount += 1;
      duplicateFacultyIdRecordCount += count;
    }
  }

  let duplicateEmailRecordCount = 0;
  let duplicateEmailGroupCount = 0;
  for (const count of emailCounts.values()) {
    if (count > 1) {
      duplicateEmailGroupCount += 1;
      duplicateEmailRecordCount += count;
    }
  }

  const validHashes = new Set(entries.map((e) => e.lookupHash));
  const existingSet = new Set(
    existingIndexDocIds
      .map((id) => (id || '').trim())
      .filter((id) => id.length > 0 && id !== '_meta')
  );

  let entriesToCreateCount = 0;
  let entriesToUpdateCount = 0;
  let ambiguousEntryCount = 0;
  for (const entry of entries) {
    if (entry.ambiguous) ambiguousEntryCount += 1;
    if (existingSet.has(entry.lookupHash)) {
      entriesToUpdateCount += 1;
    } else {
      entriesToCreateCount += 1;
    }
  }

  const staleIndexDocIds: string[] = [];
  for (const id of existingSet) {
    if (!validHashes.has(id)) {
      staleIndexDocIds.push(id);
    }
  }
  staleIndexDocIds.sort();

  return {
    rawInputCount: dedup.rawInputCount,
    repeatedInputCount: dedup.repeatedInputCount,
    repeatedDocumentIds: dedup.repeatedDocumentIds,
    totalProfilesToIndex: dedup.uniqueDocumentCount,
    indexableProfileCount,
    skippedInvalidProfileCount: dedup.uniqueDocumentCount - indexableProfileCount,
    uniqueLookupEntriesCount: entries.length,
    entriesToCreateCount,
    entriesToUpdateCount,
    duplicateFacultyIdRecordCount,
    duplicateFacultyIdGroupCount,
    duplicateEmailRecordCount,
    duplicateEmailGroupCount,
    ambiguousEntryCount,
    staleIndexDocCount: staleIndexDocIds.length,
    staleIndexDocIds,
    entries,
    meta,
  };
}

// =============================================================================
// Read-Only Admin Diagnostic Report (never auto-mutates production records)
// =============================================================================

export interface DuplicateIdentityGroup {
  key: string;
  displayValue: string;
  profiles: Array<{
    id: string;
    facultyCode: string;
    fullName: string;
    email: string;
    department: string;
    active: boolean;
    authUid: string | null;
    accountStatus: FacultyAccountStatus | null;
  }>;
}

export interface InconsistentFacultyRecordItem {
  profileId: string;
  facultyCode: string;
  fullName: string;
  email: string;
  issues: string[];
}

export interface UnlinkedAuthSignalItem {
  uid: string;
  email: string;
  emailVerified: boolean;
  stage: FacultyAuthSignal['stage'];
  matchedProfileId: string | null;
  matchedFacultyCode: string | null;
  matchedFullName: string | null;
  reason: string;
  updatedAt: string;
}

export interface FacultyMasterDiagnosticReport {
  generatedAt: string;
  /** Raw profile entries received prior to canonical Firestore document-ID deduplication. */
  rawInputCount: number;
  /** Unique Faculty Master Firestore documents processed after document-ID deduplication. */
  totalProfiles: number;
  /** Repeated input entries sharing an already-seen Firestore document ID removed before analysis. */
  repeatedInputCount: number;
  /** Canonical Firestore document IDs that appeared more than once in the input. */
  repeatedDocumentIds: string[];
  totalUidClaims: number;
  totalAuthSignals: number;
  duplicateFacultyIds: DuplicateIdentityGroup[];
  duplicateFacultyIdRecordCount: number;
  duplicateEmails: DuplicateIdentityGroup[];
  duplicateEmailRecordCount: number;
  duplicateLinkedUids: DuplicateIdentityGroup[];
  inconsistentRecords: InconsistentFacultyRecordItem[];
  unlinkedAuthAccounts: UnlinkedAuthSignalItem[];
  orphanedUidClaims: Array<{
    uid: string;
    facultyProfileId: string;
    facultyCode: string;
    normalizedEmail: string;
    reason: string;
  }>;
  hasIssues: boolean;
}

/**
 * Generates a comprehensive, strictly read-only diagnostic report across Faculty Master,
 * `/facultyUidClaims`, and `/facultyAuthSignals` for Administrator inspection.
 *
 * - Deduplicates input profiles strictly by canonical Firestore document ID (`id`) first so
 *   repeated representations of the same document are NEVER misreported as duplicate Faculty IDs
 *   or duplicate institutional emails.
 * - Preserves distinct Firestore documents even when their Faculty IDs, emails, or names match.
 * - Never modifies any Firestore document or Firebase Auth user.
 */
export function buildFacultyMasterDiagnosticReport(params: {
  profiles: FacultyProfile[];
  uidClaims?: FacultyUidClaim[];
  authSignals?: FacultyAuthSignal[];
  nowIso?: string;
}): FacultyMasterDiagnosticReport {
  const { profiles, uidClaims = [], authSignals = [], nowIso = new Date().toISOString() } = params;
  const dedup = deduplicateFacultyProfilesByDocumentId(profiles);
  const { uniqueProfiles } = dedup;

  const toSummary = (p: FacultyProfile) => ({
    id: p.id,
    facultyCode: p.facultyCode || '',
    fullName: p.fullName || '',
    email: p.email || '',
    department: p.department || '',
    active: Boolean(p.active),
    authUid: (p.authUid || '').trim() || null,
    accountStatus: p.accountStatus ?? null,
  });

  const byCode = new Map<string, FacultyProfile[]>();
  const byEmail = new Map<string, FacultyProfile[]>();
  const byUid = new Map<string, FacultyProfile[]>();
  const inconsistentRecords: InconsistentFacultyRecordItem[] = [];

  for (const p of uniqueProfiles) {
    const rawCode = p.facultyCode || '';
    const canonicalCode = normalizeCanonicalFacultyId(rawCode);
    const codeKey = canonicalFacultyIdKey(canonicalCode);
    const rawEmail = p.email || '';
    const normEmail = getProfileNormalizedEmail(p);
    const uid = (p.authUid || '').trim();

    if (codeKey) {
      const list = byCode.get(codeKey) ?? [];
      list.push(p);
      byCode.set(codeKey, list);
    }

    if (normEmail && isValidInstitutionalEmailFormat(normEmail)) {
      const list = byEmail.get(normEmail) ?? [];
      list.push(p);
      byEmail.set(normEmail, list);
    }

    if (uid) {
      const list = byUid.get(uid) ?? [];
      list.push(p);
      byUid.set(uid, list);
    }

    const issues: string[] = [];
    if (!canonicalCode) {
      issues.push('Missing Faculty ID');
    } else if (!isValidFacultyId(canonicalCode)) {
      issues.push(`Invalid Faculty ID format ("${rawCode}")`);
    } else if (rawCode !== canonicalCode) {
      issues.push(`Faculty ID contains extra whitespace ("${rawCode}" vs "${canonicalCode}")`);
    }

    if (!normEmail || !isValidInstitutionalEmailFormat(normEmail)) {
      issues.push('Missing or invalid institutional email');
    } else {
      if (rawEmail !== rawEmail.trim()) {
        issues.push('Institutional email has leading or trailing whitespace');
      }
      if (rawEmail.trim() !== normEmail) {
        issues.push('Institutional email contains uppercase characters');
      }
      if ((p.normalizedEmail || '') !== normEmail) {
        issues.push('Missing or outdated normalizedEmail index field');
      }
    }

    if (canonicalCode && (p.username || '') !== canonicalCode) {
      issues.push(`Legacy username ("${p.username || ''}") differs from canonical Faculty ID ("${canonicalCode}")`);
    }

    if (!(p.fullName || '').trim()) issues.push('Missing Faculty Name');
    if (!(p.department || '').trim()) issues.push('Missing Department');
    if (!(p.designation || '').trim()) issues.push('Missing Designation');

    if (issues.length > 0) {
      inconsistentRecords.push({
        profileId: p.id,
        facultyCode: canonicalCode || '(Missing)',
        fullName: p.fullName || '(Unnamed)',
        email: rawEmail || '(Missing)',
        issues,
      });
    }
  }

  const duplicateFacultyIds: DuplicateIdentityGroup[] = [];
  let duplicateFacultyIdRecordCount = 0;
  for (const [key, list] of byCode.entries()) {
    // Only report when more than one DISTINCT Firestore document ID shares this normalized Faculty ID
    const distinctDocCount = new Set(list.map((p) => (p.id || '').trim())).size;
    if (list.length > 1 && distinctDocCount > 1) {
      duplicateFacultyIds.push({
        key,
        displayValue: normalizeCanonicalFacultyId(list[0].facultyCode),
        profiles: list.map(toSummary),
      });
      duplicateFacultyIdRecordCount += list.length;
    }
  }
  duplicateFacultyIds.sort((a, b) => a.displayValue.localeCompare(b.displayValue));

  const duplicateEmails: DuplicateIdentityGroup[] = [];
  let duplicateEmailRecordCount = 0;
  for (const [key, list] of byEmail.entries()) {
    // Only report when more than one DISTINCT Firestore document ID shares this normalized email
    const distinctDocCount = new Set(list.map((p) => (p.id || '').trim())).size;
    if (list.length > 1 && distinctDocCount > 1) {
      duplicateEmails.push({
        key,
        displayValue: key,
        profiles: list.map(toSummary),
      });
      duplicateEmailRecordCount += list.length;
    }
  }
  duplicateEmails.sort((a, b) => a.displayValue.localeCompare(b.displayValue));

  const duplicateLinkedUids: DuplicateIdentityGroup[] = [];
  for (const [uid, list] of byUid.entries()) {
    const distinctDocCount = new Set(list.map((p) => (p.id || '').trim())).size;
    if (list.length > 1 && distinctDocCount > 1) {
      duplicateLinkedUids.push({
        key: uid,
        displayValue: uid,
        profiles: list.map(toSummary),
      });
    }
  }

  const profileById = new Map(uniqueProfiles.map((p) => [p.id, p]));
  const orphanedUidClaims: FacultyMasterDiagnosticReport['orphanedUidClaims'] = [];
  for (const claim of uidClaims) {
    const uid = (claim.uid || '').trim();
    if (!uid) continue;
    const linkedList = byUid.get(uid) ?? [];
    const targetProfile = profileById.get(claim.facultyProfileId) ?? null;
    if (linkedList.length === 0) {
      orphanedUidClaims.push({
        uid,
        facultyProfileId: claim.facultyProfileId,
        facultyCode: claim.facultyCode,
        normalizedEmail: claim.normalizedEmail,
        reason: targetProfile
          ? `UID claim points to ${targetProfile.facultyCode}, whose Faculty Master authUid is currently unlinked.`
          : `UID claim references missing Faculty Master profile "${claim.facultyProfileId}".`,
      });
    } else if (linkedList.length === 1 && linkedList[0].id !== claim.facultyProfileId) {
      orphanedUidClaims.push({
        uid,
        facultyProfileId: claim.facultyProfileId,
        facultyCode: claim.facultyCode,
        normalizedEmail: claim.normalizedEmail,
        reason: `UID claim points to "${claim.facultyProfileId}", but UID is linked to "${linkedList[0].id}" (${linkedList[0].facultyCode}).`,
      });
    }
  }

  const unlinkedAuthAccounts: UnlinkedAuthSignalItem[] = [];
  for (const signal of authSignals) {
    const uid = (signal.uid || '').trim();
    if (!uid) continue;
    const linkedProfiles = byUid.get(uid) ?? [];
    if (linkedProfiles.length > 0) continue; // Already linked in Faculty Master

    const normEmail = normalizeInstitutionalEmail(signal.email);
    const matchingByEmail = byEmail.get(normEmail) ?? [];
    const matched = matchingByEmail.length === 1 ? matchingByEmail[0] : null;

    let reason: string;
    if (matchingByEmail.length > 1) {
      reason = `Firebase Auth account exists (${signal.emailVerified ? 'email verified' : 'verification pending'}), but multiple Faculty Master records share email "${normEmail}".`;
    } else if (!matched) {
      reason = `Firebase Auth account exists (${signal.emailVerified ? 'email verified' : 'verification pending'}), but no matching Faculty Master record was found for "${normEmail}".`;
    } else if ((matched.authUid || '').trim() && matched.authUid !== uid) {
      reason = `Firebase Auth account exists for "${normEmail}", but Faculty Master profile ${matched.facultyCode} is already linked to another UID.`;
    } else if (signal.emailVerified) {
      reason = 'Email is verified in Firebase Authentication, awaiting Phase 2 sign-in and atomic UID linking.';
    } else {
      reason = 'Firebase Auth account created during registration; awaiting institutional email verification.';
    }

    unlinkedAuthAccounts.push({
      uid,
      email: normEmail,
      emailVerified: Boolean(signal.emailVerified),
      stage: signal.stage,
      matchedProfileId: matched?.id ?? null,
      matchedFacultyCode: matched ? normalizeCanonicalFacultyId(matched.facultyCode) : null,
      matchedFullName: matched?.fullName ?? null,
      reason,
      updatedAt: signal.updatedAt || signal.createdAt || '',
    });
  }

  return {
    generatedAt: nowIso,
    rawInputCount: dedup.rawInputCount,
    totalProfiles: dedup.uniqueDocumentCount,
    repeatedInputCount: dedup.repeatedInputCount,
    repeatedDocumentIds: dedup.repeatedDocumentIds,
    totalUidClaims: uidClaims.length,
    totalAuthSignals: authSignals.length,
    duplicateFacultyIds,
    duplicateFacultyIdRecordCount,
    duplicateEmails,
    duplicateEmailRecordCount,
    duplicateLinkedUids,
    inconsistentRecords,
    unlinkedAuthAccounts,
    orphanedUidClaims,
    hasIssues:
      duplicateFacultyIds.length > 0 ||
      duplicateEmails.length > 0 ||
      duplicateLinkedUids.length > 0 ||
      inconsistentRecords.length > 0 ||
      unlinkedAuthAccounts.length > 0 ||
      orphanedUidClaims.length > 0,
  };
}
