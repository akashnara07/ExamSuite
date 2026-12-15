import { collection, doc, getDoc, getDocs, limit, orderBy, query, setDoc, writeBatch } from 'firebase/firestore';
import type {
  AuthUser,
  FacultyAccountAuditAction,
  FacultyAccountAuditEvent,
  FacultyAccountStatus,
  FacultyProfile,
  FacultyUidClaim,
} from '../types/exam';
import { facultyIdKey, normalizeFacultyId } from './allocationLogic';
import { generateId } from './db';
import { db } from './firebase';

/**
 * Pure classification + Admin Firestore governance service for Faculty Account Status.
 *
 * Uses only the authenticated Admin's Firebase Client SDK session and Firestore Security Rules
 * (no Firebase Admin SDK, no bulk account creation, no temporary password assignment).
 */

export type LinkageDisplayStatus =
  | 'linked'
  | 'awaiting_link'
  | 'not_registered'
  | 'conflict'
  | 'missing_email';
export type VerificationDisplayStatus = 'verified' | 'pending_verification' | 'not_verified';
export type ActivationDisplayStatus =
  | 'active'
  | 'verified_awaiting_link'
  | 'pending_verification'
  | 'not_registered'
  | 'requires_review'
  | 'suspended'
  | 'inactive';

export interface FacultyAccountStatusRow {
  profile: FacultyProfile;
  facultyCode: string;
  email: string;
  linkageStatus: LinkageDisplayStatus;
  verificationStatus: VerificationDisplayStatus;
  activationStatus: ActivationDisplayStatus;
  conflictReasons: string[];
  hasConflict: boolean;
}

export interface FacultyAccountStatusSummary {
  total: number;
  linkedActive: number;
  notRegistered: number;
  pendingVerification: number;
  verifiedAwaitingLink: number;
  requiresReviewOrConflict: number;
  suspended: number;
  inactive: number;
}

export interface LegacyProfileNormalizationItem {
  profile: FacultyProfile;
  reasons: string[];
  originalEmail: string;
  normalizedEmail: string;
  originalFacultyCode: string;
  canonicalFacultyCode: string;
  blockedByConflict: boolean;
  conflictReason?: string;
}

export interface LegacyProfileNormalizationPlan {
  items: LegacyProfileNormalizationItem[];
  safeToApply: FacultyProfile[];
  blockedItems: LegacyProfileNormalizationItem[];
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Deterministic status classifier for all Faculty Master records.
 * Differentiates Not Registered, Pending Verification, Verified / Awaiting Link,
 * Active (strictly UID-linked + eligible), Conflict / Requires Review, Suspended, and Inactive.
 * Never falsely marks an unlinked record as Active.
 */
export function classifyFacultyAccountStatuses(profiles: FacultyProfile[]): {
  rows: FacultyAccountStatusRow[];
  summary: FacultyAccountStatusSummary;
} {
  const codeCounts = new Map<string, number>();
  const emailCounts = new Map<string, number>();
  const uidCounts = new Map<string, number>();

  for (const p of profiles) {
    const codeKey = facultyIdKey(p.facultyCode);
    if (codeKey) codeCounts.set(codeKey, (codeCounts.get(codeKey) ?? 0) + 1);

    const email = (p.normalizedEmail || p.email || '').trim().toLowerCase();
    if (email && EMAIL_REGEX.test(email)) {
      emailCounts.set(email, (emailCounts.get(email) ?? 0) + 1);
    }

    const uid = (p.authUid || '').trim();
    if (uid) uidCounts.set(uid, (uidCounts.get(uid) ?? 0) + 1);
  }

  let linkedActive = 0;
  let notRegistered = 0;
  let pendingVerification = 0;
  let verifiedAwaitingLink = 0;
  let requiresReviewOrConflict = 0;
  let suspended = 0;
  let inactive = 0;

  const rows: FacultyAccountStatusRow[] = profiles.map((profile) => {
    const facultyCode = normalizeFacultyId(profile.facultyCode);
    const codeKey = facultyIdKey(facultyCode);
    const email = (profile.email || '').trim();
    const normalizedEmail = (profile.normalizedEmail || profile.email || '').trim().toLowerCase();
    const uid = (profile.authUid || '').trim();
    const hasEmailVerifiedTimestamp = Boolean((profile.emailVerifiedAt || '').trim());

    const conflictReasons: string[] = [];
    if (!codeKey) conflictReasons.push('Missing Faculty ID');
    else if ((codeCounts.get(codeKey) ?? 0) > 1) conflictReasons.push('Duplicate Faculty ID');

    if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
      conflictReasons.push('Missing or invalid institutional email');
    } else if ((emailCounts.get(normalizedEmail) ?? 0) > 1) {
      conflictReasons.push('Duplicate institutional email');
    }

    if (uid && (uidCounts.get(uid) ?? 0) > 1) {
      conflictReasons.push('Duplicate linked Firebase UID across profiles');
    }

    if (profile.accountStatus === 'requires_review') {
      conflictReasons.push(
        profile.reviewNote?.trim()
          ? `Flagged for review: ${profile.reviewNote.trim()}`
          : 'Marked for Administrator review'
      );
    }

    const hasConflict = conflictReasons.length > 0;

    let linkageStatus: LinkageDisplayStatus;
    if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
      linkageStatus = 'missing_email';
    } else if (
      (codeKey && (codeCounts.get(codeKey) ?? 0) > 1) ||
      (emailCounts.get(normalizedEmail) ?? 0) > 1 ||
      (uid && (uidCounts.get(uid) ?? 0) > 1)
    ) {
      linkageStatus = 'conflict';
    } else if (uid) {
      linkageStatus = 'linked';
    } else if (
      profile.accountStatus === 'verified_awaiting_link' ||
      hasEmailVerifiedTimestamp
    ) {
      linkageStatus = 'awaiting_link';
    } else {
      linkageStatus = 'not_registered';
    }

    let verificationStatus: VerificationDisplayStatus;
    if (uid || hasEmailVerifiedTimestamp || profile.accountStatus === 'verified_awaiting_link') {
      verificationStatus = 'verified';
    } else if (profile.accountStatus === 'pending_verification') {
      verificationStatus = 'pending_verification';
    } else {
      verificationStatus = 'not_verified';
    }

    let activationStatus: ActivationDisplayStatus;
    if (!profile.active) {
      activationStatus = 'inactive';
      inactive++;
    } else if (profile.accountStatus === 'suspended') {
      activationStatus = 'suspended';
      suspended++;
    } else if (hasConflict || profile.accountStatus === 'requires_review') {
      activationStatus = 'requires_review';
      requiresReviewOrConflict++;
    } else if (uid) {
      activationStatus = 'active';
      linkedActive++;
    } else if (
      profile.accountStatus === 'verified_awaiting_link' ||
      hasEmailVerifiedTimestamp
    ) {
      activationStatus = 'verified_awaiting_link';
      verifiedAwaitingLink++;
    } else if (profile.accountStatus === 'pending_verification') {
      activationStatus = 'pending_verification';
      pendingVerification++;
    } else {
      activationStatus = 'not_registered';
      notRegistered++;
    }

    return {
      profile,
      facultyCode,
      email: email || normalizedEmail,
      linkageStatus,
      verificationStatus,
      activationStatus,
      conflictReasons,
      hasConflict,
    };
  });

  // Sort conflicts & suspended first, then awaiting link / pending verification, then active, then not registered, then inactive
  const priority: Record<ActivationDisplayStatus, number> = {
    requires_review: 0,
    suspended: 1,
    verified_awaiting_link: 2,
    pending_verification: 3,
    active: 4,
    not_registered: 5,
    inactive: 6,
  };
  rows.sort((a, b) => {
    const pDiff = priority[a.activationStatus] - priority[b.activationStatus];
    if (pDiff !== 0) return pDiff;
    return a.profile.fullName.localeCompare(b.profile.fullName);
  });

  return {
    rows,
    summary: {
      total: profiles.length,
      linkedActive,
      notRegistered,
      pendingVerification,
      verifiedAwaitingLink,
      requiresReviewOrConflict,
      suspended,
      inactive,
    },
  };
}

/**
 * Identifies legacy Faculty Master records that need `normalizedEmail` populated or canonical
 * `facultyCode` / `username` whitespace normalization for reliable Firestore equality lookups.
 * Strictly preserves original `id`, `email`, `authUid`, and `accountStatus` (never alters statuses).
 */
export function buildLegacyProfileNormalizationPlan(
  profiles: FacultyProfile[],
  adminUser: AuthUser,
  nowIso = new Date().toISOString()
): LegacyProfileNormalizationPlan {
  const actor = adminUser.displayName || adminUser.username || 'Admin';
  const codeCounts = new Map<string, number>();
  const emailCounts = new Map<string, number>();

  for (const p of profiles) {
    const ck = facultyIdKey(p.facultyCode);
    if (ck) codeCounts.set(ck, (codeCounts.get(ck) ?? 0) + 1);
    const em = (p.email || '').trim().toLowerCase();
    if (em) emailCounts.set(em, (emailCounts.get(em) ?? 0) + 1);
  }

  const items: LegacyProfileNormalizationItem[] = [];
  const safeToApply: FacultyProfile[] = [];
  const blockedItems: LegacyProfileNormalizationItem[] = [];

  for (const profile of profiles) {
    const originalEmail = profile.email || '';
    const normalizedEmail = originalEmail.trim().toLowerCase();
    const originalFacultyCode = profile.facultyCode || '';
    const canonicalFacultyCode = normalizeFacultyId(originalFacultyCode);
    const reasons: string[] = [];

    if (normalizedEmail && profile.normalizedEmail !== normalizedEmail) {
      if (originalEmail !== normalizedEmail) {
        reasons.push('Add normalized lowercase email index for mixed-case/untrimmed email');
      } else {
        reasons.push('Populate normalizedEmail index field');
      }
    }
    if (canonicalFacultyCode && originalFacultyCode !== canonicalFacultyCode) {
      reasons.push(`Trim Faculty ID formatting ("${originalFacultyCode}" → "${canonicalFacultyCode}")`);
    }
    if (canonicalFacultyCode && profile.username !== canonicalFacultyCode) {
      reasons.push(`Align username to canonical Faculty ID ("${canonicalFacultyCode}")`);
    }

    if (reasons.length === 0) continue;

    const ck = facultyIdKey(canonicalFacultyCode);
    let blockedByConflict = false;
    let conflictReason: string | undefined;

    if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
      blockedByConflict = true;
      conflictReason = 'Invalid or missing institutional email';
    } else if ((emailCounts.get(normalizedEmail) ?? 0) > 1) {
      blockedByConflict = true;
      conflictReason = 'Duplicate normalized institutional email across Faculty Master';
    } else if (!ck) {
      blockedByConflict = true;
      conflictReason = 'Missing Faculty ID';
    } else if ((codeCounts.get(ck) ?? 0) > 1) {
      blockedByConflict = true;
      conflictReason = 'Duplicate canonical Faculty ID across Faculty Master';
    }

    const item: LegacyProfileNormalizationItem = {
      profile,
      reasons,
      originalEmail,
      normalizedEmail,
      originalFacultyCode,
      canonicalFacultyCode,
      blockedByConflict,
      conflictReason,
    };
    items.push(item);

    if (blockedByConflict) {
      blockedItems.push(item);
    } else {
      // Strictly preserve id, original email, authUid, accountStatus, active, createdAt, createdBy
      safeToApply.push({
        ...profile,
        facultyCode: canonicalFacultyCode,
        username: canonicalFacultyCode,
        normalizedEmail,
        updatedBy: actor,
        updatedAt: nowIso,
      });
    }
  }

  return { items, safeToApply, blockedItems };
}

/**
 * Generates a portable JSON backup snapshot before an Admin runs legacy profile normalization.
 */
export function buildLegacyProfilesBackupJson(profiles: FacultyProfile[]): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      collection: 'facultyProfiles',
      recordCount: profiles.length,
      records: profiles,
    },
    null,
    2
  );
}

/**
 * Applies an Admin governance transition (Mark for Review, Clear Review, Suspend Access,
 * Restore Access) to a Faculty Master profile and appends an immutable audit event.
 *
 * Security enforcement:
 * - Only verified Admins pass `firestore.rules` for these fields.
 * - Setting `accountStatus` to `'suspended'` or `'requires_review'` immediately revokes
 *   Firestore read/write access on all academic collections via `isAuthorizedActiveFaculty()`.
 * - Restoring or clearing review on an unlinked account never falsely marks it `active`.
 */
export function buildAdminGovernanceProfileUpdate(params: {
  profile: FacultyProfile;
  action: 'marked_for_review' | 'review_cleared' | 'access_suspended' | 'access_restored';
  adminUser: AuthUser;
  reason?: string;
}): { updatedProfile: FacultyProfile; auditEvent: FacultyAccountAuditEvent } {
  const { profile, action, adminUser, reason } = params;
  const now = new Date().toISOString();
  const actorName = adminUser.displayName || adminUser.username;
  const actorEmail = (adminUser.email || '').trim().toLowerCase();
  const trimmedReason = (reason || '').trim().slice(0, 1000) || null;
  const hasLinkedUid = Boolean((profile.authUid || '').trim());
  const unlinkedFallbackStatus: FacultyAccountStatus = (profile.emailVerifiedAt || '').trim()
    ? 'verified_awaiting_link'
    : 'not_registered';

  let nextStatus: FacultyAccountStatus;
  let nextSuspendedAt: string | null = profile.suspendedAt ?? null;
  let nextSuspendedBy: string | null = profile.suspendedBy ?? null;
  let nextReviewNote: string | null = profile.reviewNote ?? null;

  switch (action) {
    case 'marked_for_review':
      nextStatus = 'requires_review';
      nextReviewNote = trimmedReason || 'Flagged for Administrator review';
      break;
    case 'review_cleared':
      nextStatus = hasLinkedUid ? 'active' : unlinkedFallbackStatus;
      nextReviewNote = null;
      break;
    case 'access_suspended':
      nextStatus = 'suspended';
      nextSuspendedAt = now;
      nextSuspendedBy = actorName;
      nextReviewNote = trimmedReason || 'Portal access suspended by Administrator';
      break;
    case 'access_restored':
      nextStatus = hasLinkedUid ? 'active' : unlinkedFallbackStatus;
      nextSuspendedAt = null;
      nextSuspendedBy = null;
      nextReviewNote = null;
      break;
  }

  const updatedProfile: FacultyProfile = {
    ...profile,
    accountStatus: nextStatus,
    reviewNote: nextReviewNote,
    suspendedAt: nextSuspendedAt,
    suspendedBy: nextSuspendedBy,
    updatedBy: actorName,
    updatedAt: now,
  };

  const auditEvent: FacultyAccountAuditEvent = {
    id: generateId('faud'),
    action: action as FacultyAccountAuditAction,
    facultyProfileId: profile.id,
    facultyCode: normalizeFacultyId(profile.facultyCode) || 'UNASSIGNED',
    facultyEmail: (profile.normalizedEmail || profile.email || 'unknown@srmist.edu.in')
      .trim()
      .toLowerCase(),
    actorUid: adminUser.id,
    actorEmail: actorEmail || 'admin@srmcop.edu',
    actorName,
    actorRole: 'admin',
    linkedUid: profile.authUid ?? null,
    reason: trimmedReason,
    createdAt: now,
  };

  return { updatedProfile, auditEvent };
}

export async function recordFacultyAccountAuditEvent(
  event: FacultyAccountAuditEvent
): Promise<void> {
  await setDoc(doc(db, 'facultyAccountAudit', event.id), event);
}

export async function fetchFacultyAccountAuditHistory(
  maxRecords = 50
): Promise<FacultyAccountAuditEvent[]> {
  const snap = await getDocs(
    query(
      collection(db, 'facultyAccountAudit'),
      orderBy('createdAt', 'desc'),
      limit(maxRecords)
    )
  );
  return snap.docs.map((d) => d.data() as FacultyAccountAuditEvent);
}

// =============================================================================
// Admin-Only Controlled UID Claim Registry Audit & Idempotent Backfill
// Never runs automatically on startup — strictly on-demand with Admin confirmation.
// =============================================================================

export interface UidClaimBackfillCandidate {
  uid: string;
  profile: FacultyProfile;
  claim: FacultyUidClaim;
}

export interface DuplicateUidConflictGroup {
  uid: string;
  profiles: FacultyProfile[];
  existingClaim: FacultyUidClaim | null;
  reason: string;
}

export interface InconsistentLinkedProfileItem {
  profile: FacultyProfile;
  uid: string;
  reason: string;
}

export interface ConflictingExistingClaimItem {
  uid: string;
  existingClaim: FacultyUidClaim;
  linkedProfile: FacultyProfile | null;
  reason: string;
}

export interface FacultyUidClaimBackfillReport {
  totalLinkedProfiles: number;
  alreadyClaimedValidCount: number;
  cleanBackfillCandidates: UidClaimBackfillCandidate[];
  duplicateUidGroups: DuplicateUidConflictGroup[];
  inconsistentProfiles: InconsistentLinkedProfileItem[];
  conflictingExistingClaims: ConflictingExistingClaimItem[];
  hasConflicts: boolean;
}

export interface UidClaimBackfillExecutionResult {
  createdCount: number;
  skippedExistingCount: number;
  failedCount: number;
  errors: Array<{ uid: string; facultyCode: string; error: string }>;
}

/**
 * Audits existing UID-linked Faculty Master profiles against `/facultyUidClaims/{uid}`.
 * - Identifies clean 1-to-1 linked accounts eligible for idempotent claim creation.
 * - Flags any UID linked to multiple profiles WITHOUT automatically picking a winner.
 * - Flags inconsistent linked profiles (missing email or Faculty ID) and mismatched/orphaned claims.
 */
export function buildFacultyUidClaimBackfillReport(
  profiles: FacultyProfile[],
  existingClaims: FacultyUidClaim[],
  adminUser: AuthUser,
  nowIso = new Date().toISOString()
): FacultyUidClaimBackfillReport {
  const actor = adminUser.displayName || adminUser.username || adminUser.id || 'Admin';
  const claimByUid = new Map<string, FacultyUidClaim>();
  for (const c of existingClaims) {
    const uid = (c.uid || '').trim();
    if (uid) claimByUid.set(uid, c);
  }

  const linkedByUid = new Map<string, FacultyProfile[]>();
  let totalLinkedProfiles = 0;

  for (const profile of profiles) {
    const uid = (profile.authUid || '').trim();
    if (!uid) continue;
    totalLinkedProfiles++;
    const list = linkedByUid.get(uid) ?? [];
    list.push(profile);
    linkedByUid.set(uid, list);
  }

  let alreadyClaimedValidCount = 0;
  const cleanBackfillCandidates: UidClaimBackfillCandidate[] = [];
  const duplicateUidGroups: DuplicateUidConflictGroup[] = [];
  const inconsistentProfiles: InconsistentLinkedProfileItem[] = [];
  const conflictingExistingClaims: ConflictingExistingClaimItem[] = [];

  for (const [uid, matchingProfiles] of linkedByUid.entries()) {
    const existingClaim = claimByUid.get(uid) ?? null;

    if (matchingProfiles.length > 1) {
      duplicateUidGroups.push({
        uid,
        profiles: matchingProfiles,
        existingClaim,
        reason: `UID is linked to ${matchingProfiles.length} Faculty Master profiles (${matchingProfiles
          .map((p) => normalizeFacultyId(p.facultyCode) || p.id)
          .join(', ')}). Manual Administrator resolution required — no automatic reassignment performed.`,
      });
      continue;
    }

    const profile = matchingProfiles[0];
    const canonicalCode = normalizeFacultyId(profile.facultyCode);
    const normalizedEmail = (profile.normalizedEmail || profile.email || '').trim().toLowerCase();

    if (!canonicalCode) {
      inconsistentProfiles.push({
        profile,
        uid,
        reason: 'Linked Faculty Master profile is missing a valid canonical Faculty ID.',
      });
      continue;
    }

    if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
      inconsistentProfiles.push({
        profile,
        uid,
        reason: 'Linked Faculty Master profile is missing a valid institutional email address.',
      });
      continue;
    }

    if (existingClaim) {
      const profileMatches = existingClaim.facultyProfileId === profile.id;
      const codeMatches = facultyIdKey(existingClaim.facultyCode) === facultyIdKey(canonicalCode);
      const emailMatches =
        (existingClaim.normalizedEmail || '').trim().toLowerCase() === normalizedEmail;

      if (profileMatches && codeMatches && emailMatches) {
        alreadyClaimedValidCount++;
      } else {
        const mismatches: string[] = [];
        if (!profileMatches) {
          mismatches.push(
            `claim points to profile "${existingClaim.facultyProfileId}" instead of "${profile.id}"`
          );
        }
        if (!codeMatches) {
          mismatches.push(
            `claim Faculty ID "${existingClaim.facultyCode}" differs from "${canonicalCode}"`
          );
        }
        if (!emailMatches) {
          mismatches.push(
            `claim email "${existingClaim.normalizedEmail}" differs from "${normalizedEmail}"`
          );
        }
        conflictingExistingClaims.push({
          uid,
          existingClaim,
          linkedProfile: profile,
          reason: `Existing UID claim disagrees with Faculty Master (${mismatches.join('; ')}).`,
        });
      }
      continue;
    }

    const claim: FacultyUidClaim = {
      uid,
      facultyProfileId: profile.id,
      facultyCode: canonicalCode,
      normalizedEmail,
      linkedAt: profile.accountLinkedAt || profile.updatedAt || nowIso,
      createdAt: nowIso,
      createdBy: actor,
      auditId: null,
    };

    cleanBackfillCandidates.push({ uid, profile, claim });
  }

  // Flag any existing claim whose UID is no longer referenced by any Faculty Master profile
  for (const [uid, existingClaim] of claimByUid.entries()) {
    if (linkedByUid.has(uid)) continue;
    const referencedProfile = profiles.find((p) => p.id === existingClaim.facultyProfileId) ?? null;
    conflictingExistingClaims.push({
      uid,
      existingClaim,
      linkedProfile: referencedProfile,
      reason: referencedProfile
        ? `Existing UID claim points to ${normalizeFacultyId(referencedProfile.facultyCode) || referencedProfile.id}, whose current authUid is "${referencedProfile.authUid || 'unlinked'}".`
        : `Existing UID claim references missing Faculty Master profile "${existingClaim.facultyProfileId}".`,
    });
  }

  cleanBackfillCandidates.sort((a, b) => a.claim.facultyCode.localeCompare(b.claim.facultyCode));

  return {
    totalLinkedProfiles,
    alreadyClaimedValidCount,
    cleanBackfillCandidates,
    duplicateUidGroups,
    inconsistentProfiles,
    conflictingExistingClaims,
    hasConflicts:
      duplicateUidGroups.length > 0 ||
      inconsistentProfiles.length > 0 ||
      conflictingExistingClaims.length > 0,
  };
}

/**
 * Exports a portable JSON backup of Faculty Master profiles, existing UID claims, and the
 * pre-backfill conflict audit report prior to running controlled Admin UID claim backfill.
 */
export function buildUidClaimBackfillBackupJson(
  profiles: FacultyProfile[],
  existingClaims: FacultyUidClaim[],
  report: FacultyUidClaimBackfillReport
): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      purpose: 'SRMCOP ExamSuite Admin UID Claim Registry Audit & Pre-Backfill Backup',
      summary: {
        totalLinkedProfiles: report.totalLinkedProfiles,
        alreadyClaimedValidCount: report.alreadyClaimedValidCount,
        cleanBackfillCandidateCount: report.cleanBackfillCandidates.length,
        duplicateUidGroupCount: report.duplicateUidGroups.length,
        inconsistentProfileCount: report.inconsistentProfiles.length,
        conflictingExistingClaimCount: report.conflictingExistingClaims.length,
      },
      existingFacultyUidClaims: existingClaims,
      facultyProfiles: profiles,
    },
    null,
    2
  );
}

export async function fetchAllFacultyUidClaims(maxRecords = 500): Promise<FacultyUidClaim[]> {
  const snap = await getDocs(query(collection(db, 'facultyUidClaims'), limit(maxRecords)));
  return snap.docs.map((d) => d.data() as FacultyUidClaim);
}

/**
 * Idempotently writes clean `/facultyUidClaims/{uid}` documents after explicit Admin confirmation.
 * Never overwrites an already-existing UID claim document.
 */
export async function executeAdminUidClaimBackfill(
  cleanCandidates: UidClaimBackfillCandidate[],
  adapters?: {
    claimExists?: (uid: string) => Promise<boolean>;
    createClaim?: (claim: FacultyUidClaim) => Promise<void>;
  }
): Promise<UidClaimBackfillExecutionResult> {
  const checkExists =
    adapters?.claimExists ??
    (async (uid: string) => {
      const snap = await getDoc(doc(db, 'facultyUidClaims', uid));
      return snap.exists();
    });
  const writeClaim =
    adapters?.createClaim ??
    (async (claim: FacultyUidClaim) => {
      await setDoc(doc(db, 'facultyUidClaims', claim.uid), claim);
    });

  let createdCount = 0;
  let skippedExistingCount = 0;
  let failedCount = 0;
  const errors: Array<{ uid: string; facultyCode: string; error: string }> = [];

  for (const candidate of cleanCandidates) {
    try {
      const existsAlready = await checkExists(candidate.uid);
      if (existsAlready) {
        skippedExistingCount++;
        continue;
      }
      await writeClaim(candidate.claim);
      createdCount++;
    } catch (err) {
      failedCount++;
      errors.push({
        uid: candidate.uid,
        facultyCode: candidate.claim.facultyCode,
        error: err instanceof Error ? err.message : 'Failed to create UID claim document.',
      });
    }
  }

  return { createdCount, skippedExistingCount, failedCount, errors };
}

// =============================================================================
// Controlled Admin UID Claim Repair Workflows (Atomic Batches)
// Option A: Retain existing profile link & repair claim (+ uid_claim_repaired audit)
// Option B: Deliberately unlink profile & remove claim (+ uid_claim_unlinked audit)
// Never auto-resolves duplicate legacy UID mappings and never modifies Firebase Auth.
// =============================================================================

export interface AdminRetainAndRepairUidClaimBundle {
  uid: string;
  profileId: string;
  repairedClaim: FacultyUidClaim;
  auditEvent: FacultyAccountAuditEvent;
}

export interface AdminUnlinkAndRemoveUidClaimBundle {
  uid: string;
  deleteClaimUid: string;
  profileToUnlink: {
    id: string;
    patch: {
      authUid: null;
      accountLinkedAt: null;
      accountStatus: FacultyAccountStatus;
      updatedBy: string;
      updatedAt: string;
    };
    updatedProfile: FacultyProfile;
  } | null;
  auditEvent: FacultyAccountAuditEvent;
}

/**
 * Builds an atomic Option A repair bundle:
 * Retains the target Faculty Master profile's existing `authUid === uid` link,
 * repairs `/facultyUidClaims/{uid}` to match the profile's canonical Faculty ID & email,
 * and appends a `uid_claim_repaired` audit event in the same writeBatch.
 */
export function buildAdminRetainAndRepairClaimBundle(params: {
  uid: string;
  profile: FacultyProfile;
  existingClaim: FacultyUidClaim | null;
  adminUser: AuthUser;
  reason?: string;
  nowIso?: string;
  auditId?: string;
}): { ok: true; bundle: AdminRetainAndRepairUidClaimBundle } | { ok: false; error: string } {
  const uid = params.uid.trim();
  const profile = params.profile;
  const now = params.nowIso || new Date().toISOString();
  const auditId = params.auditId || generateId('faud');
  const actorName = params.adminUser.displayName || params.adminUser.username || 'Admin';
  const actorEmail = (params.adminUser.email || '').trim().toLowerCase() || 'admin@srmcop.edu';

  if (!uid) {
    return { ok: false, error: 'A valid Firebase UID is required to repair a UID claim.' };
  }
  if ((profile.authUid || '').trim() !== uid) {
    return {
      ok: false,
      error:
        'Retain & Repair is only permitted when the target Faculty Master profile currently holds this Firebase UID.',
    };
  }

  const canonicalCode = normalizeFacultyId(profile.facultyCode);
  const normalizedEmail = (profile.normalizedEmail || profile.email || '').trim().toLowerCase();
  if (!canonicalCode) {
    return {
      ok: false,
      error: 'Target Faculty Master profile is missing a valid canonical Faculty ID.',
    };
  }
  if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
    return {
      ok: false,
      error: 'Target Faculty Master profile is missing a valid institutional email address.',
    };
  }

  const trimmedReason =
    (params.reason || '').trim().slice(0, 1000) ||
    `Administrator repaired /facultyUidClaims/${uid} to match linked Faculty Master profile ${canonicalCode} (${profile.id}).`;

  const repairedClaim: FacultyUidClaim = {
    uid,
    facultyProfileId: profile.id,
    facultyCode: canonicalCode,
    normalizedEmail,
    linkedAt: profile.accountLinkedAt || params.existingClaim?.linkedAt || now,
    createdAt: params.existingClaim?.createdAt || now,
    createdBy: actorName,
    auditId,
  };

  const auditEvent: FacultyAccountAuditEvent = {
    id: auditId,
    action: 'uid_claim_repaired',
    facultyProfileId: profile.id,
    facultyCode: canonicalCode,
    facultyEmail: normalizedEmail,
    actorUid: params.adminUser.id,
    actorEmail,
    actorName,
    actorRole: 'admin',
    linkedUid: uid,
    reason: trimmedReason,
    createdAt: now,
  };

  return {
    ok: true,
    bundle: {
      uid,
      profileId: profile.id,
      repairedClaim,
      auditEvent,
    },
  };
}

/**
 * Builds an atomic Option B repair bundle:
 * Deliberately unlinks the Faculty Master profile (if it currently holds `authUid === uid`),
 * removes `/facultyUidClaims/{uid}`, and appends a `uid_claim_unlinked` audit event
 * in one atomic writeBatch. Never leaves a profile still holding a deleted UID claim.
 */
export function buildAdminUnlinkAndRemoveClaimBundle(params: {
  uid: string;
  profile: FacultyProfile | null;
  existingClaim: FacultyUidClaim;
  adminUser: AuthUser;
  reason?: string;
  nowIso?: string;
  auditId?: string;
}): { ok: true; bundle: AdminUnlinkAndRemoveUidClaimBundle } | { ok: false; error: string } {
  const uid = params.uid.trim();
  const profile = params.profile;
  const claim = params.existingClaim;
  const now = params.nowIso || new Date().toISOString();
  const auditId = params.auditId || generateId('faud');
  const actorName = params.adminUser.displayName || params.adminUser.username || 'Admin';
  const actorEmail = (params.adminUser.email || '').trim().toLowerCase() || 'admin@srmcop.edu';

  if (!uid) {
    return { ok: false, error: 'A valid Firebase UID is required to remove a UID claim.' };
  }

  const profileHoldsUid = Boolean(profile && (profile.authUid || '').trim() === uid);
  let profileToUnlink: AdminUnlinkAndRemoveUidClaimBundle['profileToUnlink'] = null;

  if (profile && profileHoldsUid) {
    const unlinkedStatus: FacultyAccountStatus = (profile.emailVerifiedAt || '').trim()
      ? 'verified_awaiting_link'
      : 'not_registered';
    const patch = {
      authUid: null as null,
      accountLinkedAt: null as null,
      accountStatus: unlinkedStatus,
      updatedBy: actorName,
      updatedAt: now,
    };
    profileToUnlink = {
      id: profile.id,
      patch,
      updatedProfile: {
        ...profile,
        ...patch,
      },
    };
  }

  const targetProfileId = profile?.id || claim.facultyProfileId;
  const targetCode =
    normalizeFacultyId(profile?.facultyCode || claim.facultyCode) || 'UNASSIGNED';
  const targetEmail = (
    profile?.normalizedEmail ||
    profile?.email ||
    claim.normalizedEmail ||
    'unknown@srmist.edu.in'
  )
    .trim()
    .toLowerCase();

  const trimmedReason =
    (params.reason || '').trim().slice(0, 1000) ||
    (profileToUnlink
      ? `Administrator deliberately unlinked Faculty Master profile ${targetCode} (${targetProfileId}) and removed /facultyUidClaims/${uid}.`
      : `Administrator removed orphaned UID claim /facultyUidClaims/${uid} referencing ${targetCode} (${targetProfileId}).`);

  const auditEvent: FacultyAccountAuditEvent = {
    id: auditId,
    action: 'uid_claim_unlinked',
    facultyProfileId: targetProfileId,
    facultyCode: targetCode,
    facultyEmail: targetEmail,
    actorUid: params.adminUser.id,
    actorEmail,
    actorName,
    actorRole: 'admin',
    linkedUid: uid,
    reason: trimmedReason,
    createdAt: now,
  };

  return {
    ok: true,
    bundle: {
      uid,
      deleteClaimUid: uid,
      profileToUnlink,
      auditEvent,
    },
  };
}

/**
 * Commits Option A (Retain Profile Link & Repair Claim) as one atomic Firestore writeBatch.
 */
export async function executeAdminRetainAndRepairUidClaim(
  bundle: AdminRetainAndRepairUidClaimBundle,
  commitFn?: (bundle: AdminRetainAndRepairUidClaimBundle) => Promise<void>
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    if (commitFn) {
      await commitFn(bundle);
    } else {
      const batch = writeBatch(db);
      batch.set(doc(db, 'facultyUidClaims', bundle.uid), bundle.repairedClaim);
      batch.set(doc(db, 'facultyAccountAudit', bundle.auditEvent.id), bundle.auditEvent);
      await batch.commit();
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Unable to commit atomic UID claim repair batch.',
    };
  }
}

/**
 * Commits Option B (Deliberately Unlink Profile & Remove Claim) as one atomic Firestore writeBatch.
 */
export async function executeAdminUnlinkAndRemoveUidClaim(
  bundle: AdminUnlinkAndRemoveUidClaimBundle,
  commitFn?: (bundle: AdminUnlinkAndRemoveUidClaimBundle) => Promise<void>
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    if (commitFn) {
      await commitFn(bundle);
    } else {
      const batch = writeBatch(db);
      if (bundle.profileToUnlink) {
        batch.update(
          doc(db, 'facultyProfiles', bundle.profileToUnlink.id),
          bundle.profileToUnlink.patch
        );
      }
      batch.delete(doc(db, 'facultyUidClaims', bundle.deleteClaimUid));
      batch.set(doc(db, 'facultyAccountAudit', bundle.auditEvent.id), bundle.auditEvent);
      await batch.commit();
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Unable to commit atomic profile unlink and UID claim removal batch.',
    };
  }
}

