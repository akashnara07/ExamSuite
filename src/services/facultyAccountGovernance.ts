import { collection, doc, getDocs, limit, orderBy, query, setDoc } from 'firebase/firestore';
import type {
  AuthUser,
  FacultyAccountAuditAction,
  FacultyAccountAuditEvent,
  FacultyAccountStatus,
  FacultyProfile,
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
