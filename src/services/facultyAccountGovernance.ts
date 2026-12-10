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

export type LinkageDisplayStatus = 'linked' | 'not_registered' | 'conflict' | 'missing_email';
export type VerificationDisplayStatus = 'verified' | 'not_verified';
export type ActivationDisplayStatus =
  | 'active'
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
  requiresReviewOrConflict: number;
  suspended: number;
  inactive: number;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Deterministic status classifier for all Faculty Master records.
 * Exported directly for unit testing and Admin Account Status view rendering.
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

    const email = (p.email || '').trim().toLowerCase();
    if (email && EMAIL_REGEX.test(email)) {
      emailCounts.set(email, (emailCounts.get(email) ?? 0) + 1);
    }

    const uid = (p.authUid || '').trim();
    if (uid) uidCounts.set(uid, (uidCounts.get(uid) ?? 0) + 1);
  }

  let linkedActive = 0;
  let notRegistered = 0;
  let requiresReviewOrConflict = 0;
  let suspended = 0;
  let inactive = 0;

  const rows: FacultyAccountStatusRow[] = profiles.map((profile) => {
    const facultyCode = normalizeFacultyId(profile.facultyCode);
    const codeKey = facultyIdKey(facultyCode);
    const email = (profile.email || '').trim().toLowerCase();
    const uid = (profile.authUid || '').trim();

    const conflictReasons: string[] = [];
    if (!codeKey) conflictReasons.push('Missing Faculty ID');
    else if ((codeCounts.get(codeKey) ?? 0) > 1) conflictReasons.push('Duplicate Faculty ID');

    if (!email || !EMAIL_REGEX.test(email)) {
      conflictReasons.push('Missing or invalid institutional email');
    } else if ((emailCounts.get(email) ?? 0) > 1) {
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
    if (!email || !EMAIL_REGEX.test(email)) {
      linkageStatus = 'missing_email';
    } else if (
      (codeKey && (codeCounts.get(codeKey) ?? 0) > 1) ||
      (emailCounts.get(email) ?? 0) > 1 ||
      (uid && (uidCounts.get(uid) ?? 0) > 1)
    ) {
      linkageStatus = 'conflict';
    } else if (uid) {
      linkageStatus = 'linked';
    } else {
      linkageStatus = 'not_registered';
    }

    const verificationStatus: VerificationDisplayStatus =
      uid || profile.emailVerifiedAt ? 'verified' : 'not_verified';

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
    } else {
      activationStatus = 'not_registered';
      notRegistered++;
    }

    return {
      profile,
      facultyCode,
      email,
      linkageStatus,
      verificationStatus,
      activationStatus,
      conflictReasons,
      hasConflict,
    };
  });

  // Sort conflicts & suspended first, then active, then not registered, then inactive
  const priority: Record<ActivationDisplayStatus, number> = {
    requires_review: 0,
    suspended: 1,
    active: 2,
    not_registered: 3,
    inactive: 4,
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
      requiresReviewOrConflict,
      suspended,
      inactive,
    },
  };
}

/**
 * Applies an Admin governance transition (Mark for Review, Clear Review, Suspend Access,
 * Restore Access) to a Faculty Master profile and appends an immutable audit event.
 *
 * Security enforcement:
 * - Only verified Admins pass `firestore.rules` for these fields.
 * - Setting `accountStatus` to `'suspended'` or `'requires_review'` immediately revokes
 *   Firestore read/write access on all academic collections via `isAuthorizedActiveFaculty()`.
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
      nextStatus = hasLinkedUid ? 'active' : 'not_registered';
      nextReviewNote = null;
      break;
    case 'access_suspended':
      nextStatus = 'suspended';
      nextSuspendedAt = now;
      nextSuspendedBy = actorName;
      nextReviewNote = trimmedReason || 'Portal access suspended by Administrator';
      break;
    case 'access_restored':
      nextStatus = hasLinkedUid ? 'active' : 'not_registered';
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
    facultyEmail: (profile.email || 'unknown@srmist.edu.in').trim().toLowerCase(),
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
