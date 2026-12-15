/**
 * Automated Verification Suite — Secure Faculty UID Linking, Atomic Audit Enforcement,
 * /facultyUidClaims/{uid} Uniqueness, Admin Backfill, and /users/{uid} Sync Isolation.
 *
 * Covers all 19 required scenarios from the SRMCOP ExamSuite security specification:
 *  1. First-time verified linking succeeds.
 *  2. Profile, UID claim, and self_registration_linked audit all commit together atomically.
 *  3. Audit write failure causes entire atomic batch to fail (profile & claim untouched).
 *  4. UID claim creation failure causes entire atomic batch to fail (profile & audit untouched).
 *  5. UID already claimed by another profile is rejected.
 *  6. Profile already linked to another UID is rejected.
 *  7. Two simultaneous attempts to claim the same UID cannot both succeed.
 *  8. Faculty cannot claim another faculty member's profile.
 *  9. Unverified email cannot complete linking.
 * 10. Suspended faculty account cannot link.
 * 11. Inactive faculty account cannot link.
 * 12. Mismatched Faculty ID is rejected.
 * 13. Mismatched institutional email is rejected.
 * 14. False self_registration_linked audit event is rejected (while valid registration_conflict is allowed).
 * 15. Faculty cannot update or delete an existing UID claim.
 * 16. Valid existing linked account remains functional (with or without backfilled claim).
 * 17. Clean existing UID mappings can be backfilled idempotently.
 * 18. Duplicate legacy UID mappings are reported without automatic reassignment.
 * 19. /users/{uid} sync failure is reported (profile_sync_failed) without undoing the committed link.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AuthUser,
  FacultyAccountAuditEvent,
  FacultyProfile,
  FacultyUidClaim,
} from '../src/types/exam';
import {
  buildAtomicFacultyLinkBundle,
  buildConsistentUserProfilePatch,
  evaluateFacultyProfileForSignIn,
  evaluateUidClaimLookupForSessionRestore,
  evaluateUidClaimLookupForSignIn,
  executeAtomicFacultyLink,
  fetchOwnUidClaimWithReader,
  formatPostLinkProfileSyncFailure,
  validateUidClaimConsistency,
} from '../src/services/auth';
import {
  buildAdminRetainAndRepairClaimBundle,
  buildAdminUnlinkAndRemoveClaimBundle,
  buildFacultyUidClaimBackfillReport,
  buildUidClaimBackfillBackupJson,
  executeAdminRetainAndRepairUidClaim,
  executeAdminUidClaimBackfill,
  executeAdminUnlinkAndRemoveUidClaim,
} from '../src/services/facultyAccountGovernance';
import { SECURITY_RULE_TEST_MATRIX } from '../firestore.rules.test';

// =============================================================================
// Test Fixtures
// =============================================================================

function makeProfile(overrides: Partial<FacultyProfile> = {}): FacultyProfile {
  return {
    id: 'fac_1001',
    facultyCode: 'SRMCOP-101',
    fullName: 'Dr. Kavitha Raman',
    email: 'kavitha.r@srmist.edu.in',
    normalizedEmail: 'kavitha.r@srmist.edu.in',
    username: 'SRMCOP-101',
    authUid: null,
    accountStatus: 'not_registered',
    accountLinkedAt: null,
    emailVerifiedAt: null,
    reviewNote: null,
    suspendedAt: null,
    suspendedBy: null,
    department: 'Pharmaceutics',
    designation: 'Associate Professor',
    active: true,
    createdBy: 'Admin',
    createdAt: '2026-01-10T09:00:00.000Z',
    updatedBy: 'Admin',
    updatedAt: '2026-01-10T09:00:00.000Z',
    ...overrides,
  };
}

const ADMIN_USER: AuthUser = {
  id: 'uid_admin_1',
  username: 'admin',
  displayName: 'Sessional Committee Admin',
  email: 'one.narayanan@gmail.com',
  role: 'admin',
  roleLabel: 'Sessional Committee – Admin',
  authProvider: 'firebase',
  emailVerified: true,
};

// =============================================================================
// In-Memory Atomic Firestore + Security Rules Mirror
// Faithfully enforces the exact invariants encoded in /firestore.rules for
// /facultyProfiles, /facultyUidClaims, /facultyAccountAudit, and /users.
// =============================================================================

interface SimAuthContext {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAdmin?: boolean;
}

interface SimBatchOp {
  type: 'updateProfile' | 'createClaim' | 'updateClaim' | 'deleteClaim' | 'createAudit';
  id: string;
  data?: Record<string, unknown>;
}

function normCode(v: unknown): string {
  return typeof v === 'string' ? v.trim().replace(/\s+/g, '') : '';
}

function normEmail(v: unknown): string {
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

class SimulatedAtomicFirestore {
  profiles = new Map<string, FacultyProfile>();
  claims = new Map<string, FacultyUidClaim>();
  audits = new Map<string, FacultyAccountAuditEvent>();
  users = new Map<string, Record<string, unknown>>();
  injectFailureOnOp?: SimBatchOp['type'];

  seedProfile(p: FacultyProfile): void {
    this.profiles.set(p.id, structuredClone(p));
  }

  seedClaim(c: FacultyUidClaim): void {
    this.claims.set(c.uid, structuredClone(c));
  }

  private matchesVerifiedEmail(profile: FacultyProfile, email: string): boolean {
    const target = normEmail(email);
    return (
      normEmail(profile.email) === target ||
      (Boolean(profile.normalizedEmail) && normEmail(profile.normalizedEmail) === target)
    );
  }

  private isEligibleFirstTimeLink(profile: FacultyProfile, email: string): boolean {
    const allowedStatuses = new Set([
      undefined,
      null,
      'not_registered',
      'pending_verification',
      'verified_awaiting_link',
    ]);
    return (
      profile.active === true &&
      allowedStatuses.has(profile.accountStatus) &&
      (!profile.authUid || profile.authUid === '') &&
      this.matchesVerifiedEmail(profile, email)
    );
  }

  /**
   * Executes a Firestore-style atomic writeBatch:
   * - Computes post-batch `after` state
   * - Validates EVERY operation against the rules mirroring /firestore.rules
   * - If ANY operation fails validation (or injected failure triggers), NOTHING commits!
   */
  commitBatch(auth: SimAuthContext | null, ops: SimBatchOp[]): void {
    // Prepare staged post-batch copies (getAfter semantics)
    const afterProfiles = new Map(this.profiles);
    const afterClaims = new Map(this.claims);
    const afterAudits = new Map(this.audits);

    for (const op of ops) {
      if (this.injectFailureOnOp && op.type === this.injectFailureOnOp) {
        const err = Object.assign(new Error(`Simulated failure on ${op.type}`), {
          code: 'permission-denied',
        });
        throw err;
      }
      if (op.type === 'updateProfile') {
        const prev = afterProfiles.get(op.id);
        if (!prev) throw Object.assign(new Error('Profile not found'), { code: 'not-found' });
        afterProfiles.set(op.id, { ...prev, ...(op.data as Partial<FacultyProfile>) });
      } else if (op.type === 'createClaim') {
        if (this.claims.has(op.id)) {
          throw Object.assign(new Error('UID claim already exists'), { code: 'permission-denied' });
        }
        afterClaims.set(op.id, structuredClone(op.data) as unknown as FacultyUidClaim);
      } else if (op.type === 'updateClaim') {
        const prev = afterClaims.get(op.id);
        if (!prev) throw Object.assign(new Error('UID claim not found'), { code: 'not-found' });
        afterClaims.set(op.id, { ...prev, ...(op.data as Partial<FacultyUidClaim>) });
      } else if (op.type === 'deleteClaim') {
        afterClaims.delete(op.id);
      } else if (op.type === 'createAudit') {
        if (this.audits.has(op.id)) {
          throw Object.assign(new Error('Audit already exists'), { code: 'permission-denied' });
        }
        afterAudits.set(op.id, structuredClone(op.data) as unknown as FacultyAccountAuditEvent);
      }
    }

    const permissionDenied = (msg: string): Error =>
      Object.assign(new Error(`PERMISSION_DENIED: ${msg}`), { code: 'permission-denied' });

    const isVerified = Boolean(auth && auth.uid && auth.email && auth.emailVerified);
    const isAdmin = Boolean(isVerified && auth?.isAdmin);
    const isUnlinkedFromUid = (profile: FacultyProfile | undefined, uid: string): boolean =>
      !profile || !profile.authUid || profile.authUid === '' || profile.authUid !== uid;

    // Validate every operation against rules mirroring /firestore.rules
    for (const op of ops) {
      if (op.type === 'updateClaim') {
        if (!isAdmin || !auth) throw permissionDenied('only Admin may repair /facultyUidClaims');
        const beforeClaim = this.claims.get(op.id);
        const afterClaim = afterClaims.get(op.id);
        if (!beforeClaim || !afterClaim || afterClaim.uid !== beforeClaim.uid || !afterClaim.auditId) {
          throw permissionDenied('invalid Admin UID claim repair payload');
        }
        const targetProfileAfter = afterProfiles.get(afterClaim.facultyProfileId);
        if (
          !targetProfileAfter ||
          targetProfileAfter.authUid !== op.id ||
          normCode(targetProfileAfter.facultyCode) !== normCode(afterClaim.facultyCode) ||
          !this.matchesVerifiedEmail(targetProfileAfter, afterClaim.normalizedEmail)
        ) {
          throw permissionDenied('Admin repair target profile must hold uid with matching code and email');
        }
        if (
          beforeClaim.facultyProfileId !== afterClaim.facultyProfileId &&
          this.profiles.has(beforeClaim.facultyProfileId) &&
          !isUnlinkedFromUid(afterProfiles.get(beforeClaim.facultyProfileId), op.id)
        ) {
          throw permissionDenied('original claimed profile still retains authUid');
        }
        const auditAfter = afterAudits.get(afterClaim.auditId);
        if (
          !auditAfter ||
          auditAfter.id !== afterClaim.auditId ||
          auditAfter.action !== 'uid_claim_repaired' ||
          auditAfter.facultyProfileId !== afterClaim.facultyProfileId ||
          normCode(auditAfter.facultyCode) !== normCode(afterClaim.facultyCode) ||
          normEmail(auditAfter.facultyEmail) !== normEmail(afterClaim.normalizedEmail) ||
          auditAfter.actorUid !== auth.uid ||
          auditAfter.actorRole !== 'admin' ||
          auditAfter.linkedUid !== op.id
        ) {
          throw permissionDenied('missing or mismatched atomic uid_claim_repaired audit');
        }
        continue;
      }

      if (op.type === 'deleteClaim') {
        if (!isAdmin) throw permissionDenied('only Admin may delete /facultyUidClaims');
        const beforeClaim = this.claims.get(op.id);
        if (beforeClaim && this.profiles.has(beforeClaim.facultyProfileId)) {
          const refAfter = afterProfiles.get(beforeClaim.facultyProfileId);
          if (!isUnlinkedFromUid(refAfter, op.id)) {
            throw permissionDenied(
              'cannot delete UID claim while referenced Faculty Master profile still retains authUid'
            );
          }
        }
        continue;
      }

      if (op.type === 'updateProfile') {
        if (isAdmin) {
          const after = afterProfiles.get(op.id);
          const nextUid = (after?.authUid || '').trim();
          if (nextUid) {
            const claimAfter = afterClaims.get(nextUid);
            if (claimAfter && claimAfter.facultyProfileId !== op.id) {
              throw permissionDenied('cannot assign authUid claimed by a different profile');
            }
          }
          continue;
        }
        if (!isVerified || !auth) throw permissionDenied('email not verified');
        const before = this.profiles.get(op.id);
        const after = afterProfiles.get(op.id);
        if (!before || !after) throw permissionDenied('profile missing');
        if (!this.isEligibleFirstTimeLink(before, auth.email)) {
          throw permissionDenied('profile not eligible for first-time link');
        }
        if (after.authUid !== auth.uid || after.accountStatus !== 'active') {
          throw permissionDenied('invalid post-link profile state');
        }
        if (this.claims.has(auth.uid)) {
          throw permissionDenied('UID claim already exists before batch');
        }
        const verifiedEmail = normEmail(auth.email);
        const claimAfter = afterClaims.get(auth.uid);
        if (
          !claimAfter ||
          claimAfter.uid !== auth.uid ||
          claimAfter.facultyProfileId !== op.id ||
          normCode(claimAfter.facultyCode) !== normCode(after.facultyCode) ||
          claimAfter.normalizedEmail !== verifiedEmail ||
          !this.matchesVerifiedEmail(after, verifiedEmail) ||
          !claimAfter.auditId
        ) {
          throw permissionDenied('missing or mismatched atomic /facultyUidClaims/{uid}');
        }
        const auditAfter = afterAudits.get(claimAfter.auditId);
        if (
          !auditAfter ||
          auditAfter.id !== claimAfter.auditId ||
          auditAfter.action !== 'self_registration_linked' ||
          auditAfter.facultyProfileId !== op.id ||
          normCode(auditAfter.facultyCode) !== normCode(after.facultyCode) ||
          normEmail(auditAfter.facultyEmail) !== verifiedEmail ||
          normEmail(auditAfter.actorEmail) !== verifiedEmail ||
          auditAfter.actorRole !== 'faculty' ||
          auditAfter.actorUid !== auth.uid ||
          auditAfter.linkedUid !== auth.uid
        ) {
          throw permissionDenied('missing or mismatched atomic self_registration_linked audit');
        }
      }

      if (op.type === 'createClaim') {
        const claim = op.data as unknown as FacultyUidClaim;
        if (isAdmin) {
          const prof = this.profiles.get(claim.facultyProfileId);
          if (
            !prof ||
            prof.authUid !== op.id ||
            normCode(prof.facultyCode) !== normCode(claim.facultyCode) ||
            !this.matchesVerifiedEmail(prof, claim.normalizedEmail)
          ) {
            throw permissionDenied('admin backfill claim does not match target linked profile');
          }
          continue;
        }
        if (!isVerified || !auth || auth.uid !== op.id) {
          throw permissionDenied('claim UID mismatch or unverified');
        }
        if (
          claim.createdBy !== auth.uid ||
          claim.normalizedEmail !== normEmail(auth.email) ||
          !claim.auditId
        ) {
          throw permissionDenied('invalid self-link claim fields');
        }
        const profileBefore = this.profiles.get(claim.facultyProfileId);
        const profileAfter = afterProfiles.get(claim.facultyProfileId);
        const auditAfter = afterAudits.get(claim.auditId);
        if (
          !profileBefore ||
          !profileAfter ||
          !this.isEligibleFirstTimeLink(profileBefore, auth.email)
        ) {
          throw permissionDenied('target profile not eligible');
        }
        if (
          profileAfter.authUid !== auth.uid ||
          profileAfter.accountStatus !== 'active' ||
          normCode(profileAfter.facultyCode) !== normCode(claim.facultyCode) ||
          !this.matchesVerifiedEmail(profileAfter, claim.normalizedEmail)
        ) {
          throw permissionDenied('target profile did not link atomically');
        }
        if (
          !auditAfter ||
          auditAfter.id !== claim.auditId ||
          auditAfter.action !== 'self_registration_linked' ||
          auditAfter.facultyProfileId !== claim.facultyProfileId ||
          normCode(auditAfter.facultyCode) !== normCode(claim.facultyCode) ||
          normEmail(auditAfter.facultyEmail) !== normEmail(claim.normalizedEmail) ||
          normEmail(auditAfter.actorEmail) !== normEmail(claim.normalizedEmail) ||
          auditAfter.actorRole !== 'faculty' ||
          auditAfter.actorUid !== auth.uid ||
          auditAfter.linkedUid !== auth.uid
        ) {
          throw permissionDenied('audit did not commit atomically with claim');
        }
      }

      if (op.type === 'createAudit') {
        const evt = op.data as unknown as FacultyAccountAuditEvent;
        if (isAdmin && evt.actorRole === 'admin' && evt.actorUid === auth?.uid) continue;
        if (!isVerified || !auth) throw permissionDenied('unverified audit write');
        if (evt.actorUid !== auth.uid || evt.actorRole !== 'faculty') {
          throw permissionDenied('invalid actor');
        }
        if (normEmail(evt.actorEmail) !== normEmail(auth.email)) {
          throw permissionDenied('actorEmail mismatch');
        }

        if (evt.action === 'self_registration_linked') {
          if (evt.linkedUid !== auth.uid || normEmail(evt.facultyEmail) !== normEmail(auth.email)) {
            throw permissionDenied('invalid self_registration_linked payload');
          }
          if (this.claims.has(auth.uid)) throw permissionDenied('UID claim already exists');
          const profileBefore = this.profiles.get(evt.facultyProfileId);
          const profileAfter = afterProfiles.get(evt.facultyProfileId);
          const claimAfter = afterClaims.get(auth.uid);
          if (
            !profileBefore ||
            !profileAfter ||
            !this.isEligibleFirstTimeLink(profileBefore, auth.email)
          ) {
            throw permissionDenied(
              'cannot forge self_registration_linked for ineligible or already-linked profile'
            );
          }
          if (
            profileAfter.authUid !== auth.uid ||
            profileAfter.accountStatus !== 'active' ||
            normCode(profileAfter.facultyCode) !== normCode(evt.facultyCode) ||
            !this.matchesVerifiedEmail(profileAfter, evt.facultyEmail) ||
            !claimAfter ||
            claimAfter.uid !== auth.uid ||
            claimAfter.facultyProfileId !== evt.facultyProfileId ||
            normCode(claimAfter.facultyCode) !== normCode(evt.facultyCode) ||
            normEmail(claimAfter.normalizedEmail) !== normEmail(evt.facultyEmail) ||
            normEmail(claimAfter.normalizedEmail) !== normEmail(auth.email) ||
            claimAfter.auditId !== op.id
          ) {
            throw permissionDenied('self_registration_linked requires atomic claim + profile link');
          }
        } else if (evt.action === 'registration_conflict') {
          const prof = this.profiles.get(evt.facultyProfileId);
          if (!prof || (!this.matchesVerifiedEmail(prof, auth.email) && prof.authUid !== auth.uid)) {
            throw permissionDenied('conflict audit must reference caller profile');
          }
        } else {
          throw permissionDenied('faculty cannot write admin audit actions');
        }
      }
    }

    // All rules passed -> atomic commit!
    this.profiles = afterProfiles;
    this.claims = afterClaims;
    this.audits = afterAudits;
  }
}

// =============================================================================
// Test Runner
// =============================================================================

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

async function runAll(): Promise<void> {
  console.log('Running SRMCOP ExamSuite Secure UID Linking & Mandatory Audit Test Suite...\n');

  // Scenarios 1 & 2: First-time verified linking succeeds & all 3 docs commit atomically
  await test('1 & 2. First-time verified linking atomically commits profile, UID claim, and self_registration_linked audit together', async () => {
    const store = new SimulatedAtomicFirestore();
    const profile = makeProfile();
    store.seedProfile(profile);

    const auth: SimAuthContext = {
      uid: 'uid_kavitha_1',
      email: 'kavitha.r@srmist.edu.in',
      emailVerified: true,
    };

    const bundle = buildAtomicFacultyLinkBundle({
      profile,
      firebaseUid: auth.uid,
      verifiedEmail: auth.email,
      nowIso: '2026-06-01T10:00:00.000Z',
      auditId: 'faud_link_001',
    });

    const res = await executeAtomicFacultyLink(bundle, async (b) => {
      store.commitBatch(auth, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
      ]);
    });

    assert.equal(res.ok, true);
    assert.equal(store.profiles.get(profile.id)?.authUid, auth.uid);
    assert.equal(store.profiles.get(profile.id)?.accountStatus, 'active');
    assert.equal(store.claims.get(auth.uid)?.facultyProfileId, profile.id);
    assert.equal(store.claims.get(auth.uid)?.auditId, 'faud_link_001');
    assert.equal(store.audits.get('faud_link_001')?.action, 'self_registration_linked');
    assert.equal(store.audits.get('faud_link_001')?.linkedUid, auth.uid);
  });

  // Scenario 3: Audit write failure causes entire atomic batch to fail
  await test('3. Audit write failure rolls back entire atomic batch (profile and UID claim remain untouched)', async () => {
    const store = new SimulatedAtomicFirestore();
    const profile = makeProfile();
    store.seedProfile(profile);
    store.injectFailureOnOp = 'createAudit';

    const auth: SimAuthContext = {
      uid: 'uid_kavitha_2',
      email: 'kavitha.r@srmist.edu.in',
      emailVerified: true,
    };
    const bundle = buildAtomicFacultyLinkBundle({
      profile,
      firebaseUid: auth.uid,
      verifiedEmail: auth.email,
      auditId: 'faud_fail_audit',
    });

    const res = await executeAtomicFacultyLink(bundle, async (b) => {
      store.commitBatch(auth, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
      ]);
    });

    assert.equal(res.ok, false);
    assert.equal(store.profiles.get(profile.id)?.authUid, null);
    assert.equal(store.profiles.get(profile.id)?.accountStatus, 'not_registered');
    assert.equal(store.claims.has(auth.uid), false);
    assert.equal(store.audits.has('faud_fail_audit'), false);
  });

  // Scenario 4: UID claim creation failure causes entire atomic batch to fail
  await test('4. UID claim creation failure rolls back entire atomic batch (profile and audit remain untouched)', async () => {
    const store = new SimulatedAtomicFirestore();
    const profile = makeProfile();
    store.seedProfile(profile);
    store.injectFailureOnOp = 'createClaim';

    const auth: SimAuthContext = {
      uid: 'uid_kavitha_3',
      email: 'kavitha.r@srmist.edu.in',
      emailVerified: true,
    };
    const bundle = buildAtomicFacultyLinkBundle({
      profile,
      firebaseUid: auth.uid,
      verifiedEmail: auth.email,
      auditId: 'faud_fail_claim',
    });

    const res = await executeAtomicFacultyLink(bundle, async (b) => {
      store.commitBatch(auth, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
      ]);
    });

    assert.equal(res.ok, false);
    assert.equal(store.profiles.get(profile.id)?.authUid, null);
    assert.equal(store.claims.has(auth.uid), false);
    assert.equal(store.audits.has('faud_fail_claim'), false);
  });

  // Scenario 5: UID already claimed by another profile is rejected
  await test('5. UID already claimed by another profile is rejected both by rules and claim validator', async () => {
    const store = new SimulatedAtomicFirestore();
    const profileA = makeProfile({ id: 'fac_A', facultyCode: 'FAC-A', email: 'a@srmist.edu.in', normalizedEmail: 'a@srmist.edu.in', authUid: 'uid_shared' });
    const profileB = makeProfile({ id: 'fac_B', facultyCode: 'FAC-B', email: 'b@srmist.edu.in', normalizedEmail: 'b@srmist.edu.in', authUid: null });
    const existingClaim: FacultyUidClaim = {
      uid: 'uid_shared',
      facultyProfileId: 'fac_A',
      facultyCode: 'FAC-A',
      normalizedEmail: 'a@srmist.edu.in',
      linkedAt: '2026-05-01T10:00:00.000Z',
      createdAt: '2026-05-01T10:00:00.000Z',
      createdBy: 'uid_shared',
      auditId: 'faud_a',
    };
    store.seedProfile(profileA);
    store.seedProfile(profileB);
    store.seedClaim(existingClaim);

    // Client-side claim consistency check rejects
    const consistency = validateUidClaimConsistency({
      claim: existingClaim,
      profile: profileB,
      firebaseUid: 'uid_shared',
      verifiedEmail: 'b@srmist.edu.in',
    });
    assert.equal(consistency.ok, false);

    // Server-side atomic batch also rejects
    const bundleB = buildAtomicFacultyLinkBundle({
      profile: profileB,
      firebaseUid: 'uid_shared',
      verifiedEmail: 'b@srmist.edu.in',
      auditId: 'faud_b',
    });
    const res = await executeAtomicFacultyLink(bundleB, async (b) => {
      store.commitBatch({ uid: 'uid_shared', email: 'b@srmist.edu.in', emailVerified: true }, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
      ]);
    });
    assert.equal(res.ok, false);
    assert.equal(store.profiles.get('fac_B')?.authUid, null);
    assert.equal(store.claims.get('uid_shared')?.facultyProfileId, 'fac_A');
  });

  // Scenario 6: Profile already linked to another UID is rejected
  await test('6. Profile already linked to another UID is rejected', async () => {
    const store = new SimulatedAtomicFirestore();
    const profile = makeProfile({
      id: 'fac_owned',
      authUid: 'uid_original_owner',
      accountStatus: 'active',
    });
    store.seedProfile(profile);

    const evalRes = evaluateFacultyProfileForSignIn({
      candidates: [profile],
      enteredFacultyId: 'SRMCOP-101',
      firebaseUid: 'uid_intruder',
      verifiedEmail: 'kavitha.r@srmist.edu.in',
    });
    assert.equal(evalRes.outcome, 'uid_conflict');

    const bundle = buildAtomicFacultyLinkBundle({
      profile,
      firebaseUid: 'uid_intruder',
      verifiedEmail: 'kavitha.r@srmist.edu.in',
      auditId: 'faud_intruder',
    });
    const res = await executeAtomicFacultyLink(bundle, async (b) => {
      store.commitBatch({ uid: 'uid_intruder', email: 'kavitha.r@srmist.edu.in', emailVerified: true }, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
      ]);
    });
    assert.equal(res.ok, false);
    assert.equal(store.profiles.get('fac_owned')?.authUid, 'uid_original_owner');
    assert.equal(store.claims.has('uid_intruder'), false);
  });

  // Scenario 7: Two simultaneous attempts to claim the same UID cannot both succeed
  await test('7. Two simultaneous attempts to claim the same UID cannot both succeed', async () => {
    const store = new SimulatedAtomicFirestore();
    const p1 = makeProfile({ id: 'fac_race_1', facultyCode: 'FAC-R1', email: 'race@srmist.edu.in', normalizedEmail: 'race@srmist.edu.in' });
    const p2 = makeProfile({ id: 'fac_race_2', facultyCode: 'FAC-R2', email: 'race@srmist.edu.in', normalizedEmail: 'race@srmist.edu.in' });
    store.seedProfile(p1);
    store.seedProfile(p2);

    const auth: SimAuthContext = { uid: 'uid_race', email: 'race@srmist.edu.in', emailVerified: true };
    const b1 = buildAtomicFacultyLinkBundle({ profile: p1, firebaseUid: auth.uid, verifiedEmail: auth.email, auditId: 'faud_r1' });
    const b2 = buildAtomicFacultyLinkBundle({ profile: p2, firebaseUid: auth.uid, verifiedEmail: auth.email, auditId: 'faud_r2' });

    const [r1, r2] = await Promise.all([
      executeAtomicFacultyLink(b1, async (b) => {
        store.commitBatch(auth, [
          { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
          { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
          { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
        ]);
      }),
      executeAtomicFacultyLink(b2, async (b) => {
        store.commitBatch(auth, [
          { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
          { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
          { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
        ]);
      }),
    ]);

    const successes = [r1, r2].filter((r) => r.ok);
    const failures = [r1, r2].filter((r) => !r.ok);
    assert.equal(successes.length, 1);
    assert.equal(failures.length, 1);
    assert.equal(store.claims.size, 1);
    assert.equal(store.audits.size, 1);
  });

  // Scenario 8: Faculty cannot claim another faculty member's profile
  await test('8. Faculty cannot claim another faculty member profile', async () => {
    const store = new SimulatedAtomicFirestore();
    const victim = makeProfile({ id: 'fac_victim', facultyCode: 'FAC-V', email: 'victim@srmist.edu.in', normalizedEmail: 'victim@srmist.edu.in' });
    store.seedProfile(victim);

    const attackerAuth: SimAuthContext = {
      uid: 'uid_attacker',
      email: 'attacker@srmist.edu.in',
      emailVerified: true,
    };
    const bundle = buildAtomicFacultyLinkBundle({
      profile: victim,
      firebaseUid: attackerAuth.uid,
      verifiedEmail: attackerAuth.email,
      auditId: 'faud_attack',
    });

    const res = await executeAtomicFacultyLink(bundle, async (b) => {
      store.commitBatch(attackerAuth, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
      ]);
    });
    assert.equal(res.ok, false);
    assert.equal(store.profiles.get('fac_victim')?.authUid, null);
    assert.equal(store.claims.has('uid_attacker'), false);
  });

  // Scenario 9: Unverified email cannot complete linking
  await test('9. Unverified email cannot complete linking', async () => {
    const store = new SimulatedAtomicFirestore();
    const profile = makeProfile();
    store.seedProfile(profile);

    const unverifiedAuth: SimAuthContext = {
      uid: 'uid_unverified',
      email: 'kavitha.r@srmist.edu.in',
      emailVerified: false,
    };
    const bundle = buildAtomicFacultyLinkBundle({
      profile,
      firebaseUid: unverifiedAuth.uid,
      verifiedEmail: unverifiedAuth.email,
      auditId: 'faud_unverified',
    });

    const res = await executeAtomicFacultyLink(bundle, async (b) => {
      store.commitBatch(unverifiedAuth, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
      ]);
    });
    assert.equal(res.ok, false);
    assert.equal(store.profiles.get(profile.id)?.authUid, null);
  });

  // Scenario 10: Suspended faculty account cannot link
  await test('10. Suspended faculty account cannot link', async () => {
    const store = new SimulatedAtomicFirestore();
    const suspended = makeProfile({ accountStatus: 'suspended' });
    store.seedProfile(suspended);

    const evalRes = evaluateFacultyProfileForSignIn({
      candidates: [suspended],
      enteredFacultyId: 'SRMCOP-101',
      firebaseUid: 'uid_susp',
      verifiedEmail: suspended.email,
    });
    assert.equal(evalRes.outcome, 'suspended');

    const bundle = buildAtomicFacultyLinkBundle({
      profile: suspended,
      firebaseUid: 'uid_susp',
      verifiedEmail: suspended.email,
      auditId: 'faud_susp',
    });
    const res = await executeAtomicFacultyLink(bundle, async (b) => {
      store.commitBatch({ uid: 'uid_susp', email: suspended.email, emailVerified: true }, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
      ]);
    });
    assert.equal(res.ok, false);
    assert.equal(store.profiles.get(suspended.id)?.authUid, null);
  });

  // Scenario 11: Inactive faculty account cannot link
  await test('11. Inactive faculty account cannot link', async () => {
    const store = new SimulatedAtomicFirestore();
    const inactive = makeProfile({ active: false });
    store.seedProfile(inactive);

    const evalRes = evaluateFacultyProfileForSignIn({
      candidates: [inactive],
      enteredFacultyId: 'SRMCOP-101',
      firebaseUid: 'uid_inact',
      verifiedEmail: inactive.email,
    });
    assert.equal(evalRes.outcome, 'inactive');

    const bundle = buildAtomicFacultyLinkBundle({
      profile: inactive,
      firebaseUid: 'uid_inact',
      verifiedEmail: inactive.email,
      auditId: 'faud_inact',
    });
    const res = await executeAtomicFacultyLink(bundle, async (b) => {
      store.commitBatch({ uid: 'uid_inact', email: inactive.email, emailVerified: true }, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
      ]);
    });
    assert.equal(res.ok, false);
    assert.equal(store.profiles.get(inactive.id)?.authUid, null);
  });

  // Scenario 12: Mismatched Faculty ID is rejected
  await test('12. Mismatched Faculty ID is rejected', () => {
    const profile = makeProfile({ facultyCode: 'SRMCOP-101' });
    const evalRes = evaluateFacultyProfileForSignIn({
      candidates: [profile],
      enteredFacultyId: 'SRMCOP-999',
      firebaseUid: 'uid_101',
      verifiedEmail: profile.email,
    });
    assert.equal(evalRes.outcome, 'faculty_id_mismatch');
  });

  // Scenario 13: Mismatched institutional email is rejected
  await test('13. Mismatched institutional email is rejected', () => {
    const profile = makeProfile({ email: 'real@srmist.edu.in', normalizedEmail: 'real@srmist.edu.in' });
    const evalRes = evaluateFacultyProfileForSignIn({
      candidates: [profile],
      enteredFacultyId: 'SRMCOP-101',
      firebaseUid: 'uid_101',
      verifiedEmail: 'other@srmist.edu.in',
    });
    assert.equal(evalRes.outcome, 'not_found');
  });

  // Scenario 14: False self_registration_linked audit event is rejected; valid registration_conflict is allowed
  await test('14. Standalone/forged self_registration_linked audit is rejected while registration_conflict audit is allowed', () => {
    const store = new SimulatedAtomicFirestore();
    const profile = makeProfile();
    store.seedProfile(profile);

    const auth: SimAuthContext = {
      uid: 'uid_kavitha_1',
      email: profile.email,
      emailVerified: true,
    };

    // Standalone forged self_registration_linked (no profile update / no claim)
    assert.throws(() => {
      store.commitBatch(auth, [
        {
          type: 'createAudit',
          id: 'faud_forged',
          data: {
            id: 'faud_forged',
            action: 'self_registration_linked',
            facultyProfileId: profile.id,
            facultyCode: profile.facultyCode,
            facultyEmail: profile.email,
            actorUid: auth.uid,
            actorEmail: auth.email,
            actorName: profile.fullName,
            actorRole: 'faculty',
            linkedUid: auth.uid,
            reason: 'Forged standalone link event',
            createdAt: '2026-06-01T10:00:00.000Z',
          },
        },
      ]);
    }, /PERMISSION_DENIED/);

    // Valid registration_conflict audit succeeds without touching profile or claim
    store.commitBatch(auth, [
      {
        type: 'createAudit',
        id: 'faud_conflict_1',
        data: {
          id: 'faud_conflict_1',
          action: 'registration_conflict',
          facultyProfileId: profile.id,
          facultyCode: profile.facultyCode,
          facultyEmail: profile.email,
          actorUid: auth.uid,
          actorEmail: auth.email,
          actorName: profile.fullName,
          actorRole: 'faculty',
          linkedUid: null,
          reason: 'Faculty ID mismatch reported',
          createdAt: '2026-06-01T10:00:00.000Z',
        },
      },
    ]);
    assert.equal(store.audits.get('faud_conflict_1')?.action, 'registration_conflict');
  });

  // Scenario 15: Faculty cannot update or delete an existing UID claim; Admin standalone delete blocked if profile still linked
  await test('15. Faculty cannot update or delete an existing UID claim (and Admin cannot update or delete without consistency)', () => {
    const store = new SimulatedAtomicFirestore();
    const linkedProfile = makeProfile({
      id: 'fac_1001',
      authUid: 'uid_fac_1',
      accountStatus: 'active',
    });
    const claim: FacultyUidClaim = {
      uid: 'uid_fac_1',
      facultyProfileId: 'fac_1001',
      facultyCode: 'SRMCOP-101',
      normalizedEmail: 'kavitha.r@srmist.edu.in',
      linkedAt: '2026-06-01T10:00:00.000Z',
      createdAt: '2026-06-01T10:00:00.000Z',
      createdBy: 'uid_fac_1',
      auditId: 'faud_1',
    };
    store.seedProfile(linkedProfile);
    store.seedClaim(claim);

    const facAuth: SimAuthContext = {
      uid: 'uid_fac_1',
      email: 'kavitha.r@srmist.edu.in',
      emailVerified: true,
    };
    const adminAuth: SimAuthContext = {
      uid: 'uid_admin_1',
      email: 'one.narayanan@gmail.com',
      emailVerified: true,
      isAdmin: true,
    };

    assert.throws(() => {
      store.commitBatch(facAuth, [{ type: 'updateClaim', id: 'uid_fac_1', data: { facultyProfileId: 'fac_other' } }]);
    }, /PERMISSION_DENIED/);

    assert.throws(() => {
      store.commitBatch(facAuth, [{ type: 'deleteClaim', id: 'uid_fac_1' }]);
    }, /PERMISSION_DENIED/);

    // Admin arbitrary update without matching target profile & audit is denied
    assert.throws(() => {
      store.commitBatch(adminAuth, [{ type: 'updateClaim', id: 'uid_fac_1', data: { facultyProfileId: 'fac_other' } }]);
    }, /PERMISSION_DENIED/);

    // Admin standalone delete while linkedProfile still holds authUid == uid_fac_1 is DENIED
    assert.throws(() => {
      store.commitBatch(adminAuth, [{ type: 'deleteClaim', id: 'uid_fac_1' }]);
    }, /PERMISSION_DENIED/);
    assert.equal(store.claims.has('uid_fac_1'), true);
  });

  // Scenario 16: Valid existing linked account remains functional (with or without backfilled claim)
  await test('16. Valid existing linked account remains functional both before and after claim backfill', () => {
    const existingProfile = makeProfile({
      id: 'fac_legacy_1',
      authUid: 'uid_legacy_1',
      accountStatus: 'active',
      accountLinkedAt: '2026-03-01T08:00:00.000Z',
    });

    const evalRes = evaluateFacultyProfileForSignIn({
      candidates: [existingProfile],
      enteredFacultyId: 'SRMCOP-101',
      firebaseUid: 'uid_legacy_1',
      verifiedEmail: existingProfile.email,
    });
    assert.equal(evalRes.outcome, 'ready_linked');

    // Before backfill (claim === null): permitted
    assert.equal(
      validateUidClaimConsistency({
        claim: null,
        profile: existingProfile,
        firebaseUid: 'uid_legacy_1',
        verifiedEmail: existingProfile.email,
      }).ok,
      true
    );

    // After backfill (matching claim): permitted
    const matchingClaim: FacultyUidClaim = {
      uid: 'uid_legacy_1',
      facultyProfileId: existingProfile.id,
      facultyCode: existingProfile.facultyCode,
      normalizedEmail: existingProfile.email,
      linkedAt: existingProfile.accountLinkedAt!,
      createdAt: '2026-06-01T10:00:00.000Z',
      createdBy: 'Admin',
      auditId: null,
    };
    assert.equal(
      validateUidClaimConsistency({
        claim: matchingClaim,
        profile: existingProfile,
        firebaseUid: 'uid_legacy_1',
        verifiedEmail: existingProfile.email,
      }).ok,
      true
    );
  });

  // Scenario 17: Clean existing UID mappings can be backfilled idempotently
  await test('17. Clean existing UID mappings backfill idempotently without overwriting existing claims', async () => {
    const p1 = makeProfile({
      id: 'fac_b1',
      facultyCode: 'FAC-B1',
      email: 'b1@srmist.edu.in',
      normalizedEmail: 'b1@srmist.edu.in',
      authUid: 'uid_b1',
      accountStatus: 'active',
    });
    const p2 = makeProfile({
      id: 'fac_b2',
      facultyCode: 'FAC-B2',
      email: 'b2@srmist.edu.in',
      normalizedEmail: 'b2@srmist.edu.in',
      authUid: 'uid_b2',
      accountStatus: 'active',
    });

    const claimStore = new Map<string, FacultyUidClaim>();
    // p2 already has an existing claim
    claimStore.set('uid_b2', {
      uid: 'uid_b2',
      facultyProfileId: 'fac_b2',
      facultyCode: 'FAC-B2',
      normalizedEmail: 'b2@srmist.edu.in',
      linkedAt: '2026-05-01T00:00:00.000Z',
      createdAt: '2026-05-01T00:00:00.000Z',
      createdBy: 'uid_b2',
      auditId: 'faud_existing',
    });

    const report1 = buildFacultyUidClaimBackfillReport(
      [p1, p2],
      Array.from(claimStore.values()),
      ADMIN_USER,
      '2026-06-01T12:00:00.000Z'
    );
    assert.equal(report1.alreadyClaimedValidCount, 1);
    assert.equal(report1.cleanBackfillCandidates.length, 1);
    assert.equal(report1.cleanBackfillCandidates[0].uid, 'uid_b1');

    // Verify portable JSON backup contains summary & records
    const backup = JSON.parse(buildUidClaimBackfillBackupJson([p1, p2], Array.from(claimStore.values()), report1));
    assert.equal(backup.summary.cleanBackfillCandidateCount, 1);
    assert.equal(backup.facultyProfiles.length, 2);

    // Run 1: creates uid_b1
    const run1 = await executeAdminUidClaimBackfill(report1.cleanBackfillCandidates, {
      claimExists: async (uid) => claimStore.has(uid),
      createClaim: async (c) => {
        claimStore.set(c.uid, c);
      },
    });
    assert.equal(run1.createdCount, 1);
    assert.equal(run1.skippedExistingCount, 0);
    assert.equal(run1.failedCount, 0);

    // Run 2 (re-running same candidates): idempotently skips existing claim
    const run2 = await executeAdminUidClaimBackfill(report1.cleanBackfillCandidates, {
      claimExists: async (uid) => claimStore.has(uid),
      createClaim: async () => {
        throw new Error('Should never overwrite an existing claim');
      },
    });
    assert.equal(run2.createdCount, 0);
    assert.equal(run2.skippedExistingCount, 1);
    assert.equal(run2.failedCount, 0);
    assert.equal(claimStore.get('uid_b2')?.auditId, 'faud_existing');
  });

  // Scenario 18: Duplicate legacy UID mappings are reported without automatic reassignment
  await test('18. Duplicate legacy UID mappings are reported without automatic winner selection or reassignment', () => {
    const dup1 = makeProfile({
      id: 'fac_dup_1',
      facultyCode: 'FAC-D1',
      email: 'd1@srmist.edu.in',
      normalizedEmail: 'd1@srmist.edu.in',
      authUid: 'uid_legacy_dup',
    });
    const dup2 = makeProfile({
      id: 'fac_dup_2',
      facultyCode: 'FAC-D2',
      email: 'd2@srmist.edu.in',
      normalizedEmail: 'd2@srmist.edu.in',
      authUid: 'uid_legacy_dup',
    });
    const clean = makeProfile({
      id: 'fac_clean_1',
      facultyCode: 'FAC-C1',
      email: 'c1@srmist.edu.in',
      normalizedEmail: 'c1@srmist.edu.in',
      authUid: 'uid_clean_1',
    });

    const report = buildFacultyUidClaimBackfillReport([dup1, dup2, clean], [], ADMIN_USER);
    assert.equal(report.hasConflicts, true);
    assert.equal(report.duplicateUidGroups.length, 1);
    assert.equal(report.duplicateUidGroups[0].uid, 'uid_legacy_dup');
    assert.equal(report.duplicateUidGroups[0].profiles.length, 2);
    // Clean mapping is still separated safely; duplicate UID is NEVER in cleanBackfillCandidates
    assert.equal(report.cleanBackfillCandidates.length, 1);
    assert.equal(report.cleanBackfillCandidates[0].uid, 'uid_clean_1');
  });

  // Scenario 19: /users/{uid} sync failure is reported without undoing the committed link
  await test('19. /users/{uid} sync failure reports profile_sync_failed without undoing committed link', async () => {
    const store = new SimulatedAtomicFirestore();
    const profile = makeProfile();
    store.seedProfile(profile);

    const auth: SimAuthContext = {
      uid: 'uid_sync_test',
      email: profile.email,
      emailVerified: true,
    };

    // Step A: Atomic faculty link commits cleanly
    const bundle = buildAtomicFacultyLinkBundle({
      profile,
      firebaseUid: auth.uid,
      verifiedEmail: auth.email,
      auditId: 'faud_sync_test',
    });
    const linkRes = await executeAtomicFacultyLink(bundle, async (b) => {
      store.commitBatch(auth, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
      ]);
    });
    assert.equal(linkRes.ok, true);

    // Step B: Verify consistent /users/{uid} patch validation works and rejects mismatched payloads
    const goodPatch = buildConsistentUserProfilePatch({
      fbUid: auth.uid,
      verifiedEmail: auth.email,
      authUser: {
        id: auth.uid,
        username: 'SRMCOP-101',
        facultyCode: 'SRMCOP-101',
        facultyProfileId: profile.id,
        displayName: profile.fullName,
        email: auth.email,
        role: 'faculty',
        roleLabel: 'Faculty',
        authProvider: 'firebase',
        emailVerified: true,
      },
      linkedProfile: linkRes.updatedProfile,
    });
    assert.equal(goodPatch.ok, true);

    const badPatch = buildConsistentUserProfilePatch({
      fbUid: auth.uid,
      verifiedEmail: auth.email,
      authUser: {
        id: auth.uid,
        username: 'SRMCOP-999',
        facultyCode: 'SRMCOP-999',
        facultyProfileId: 'fac_other',
        displayName: profile.fullName,
        email: auth.email,
        role: 'faculty',
        roleLabel: 'Faculty',
        authProvider: 'firebase',
        emailVerified: true,
      },
      linkedProfile: linkRes.updatedProfile,
    });
    assert.equal(badPatch.ok, false);

    // Step C: Simulate /users/{uid} sync failure AFTER committed link
    const syncFailure = formatPostLinkProfileSyncFailure(
      { stage: 'sync_user_profile', code: 'unavailable', category: 'unavailable', retryable: true },
      true
    );
    assert.equal(syncFailure.ok, false);
    assert.equal(syncFailure.code, 'profile_sync_failed');
    assert.match(syncFailure.error, /NOT undone/i);

    // Committed profile link, UID claim, and audit MUST remain intact!
    assert.equal(store.profiles.get(profile.id)?.authUid, auth.uid);
    assert.equal(store.claims.get(auth.uid)?.facultyProfileId, profile.id);
    assert.equal(store.audits.get('faud_sync_test')?.action, 'self_registration_linked');
  });

  // Structural verification of live /firestore.rules file & security matrix
  await test('20. /firestore.rules contains required atomic UID claim, tightened audit binding, and safe Admin repair rules', () => {
    const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    assert.match(rulesText, /match \/facultyUidClaims\/\{uid\}/);
    assert.match(rulesText, /allow update:\s*if isAdminRepairUidClaimUpdate\(uid\);/);
    assert.match(rulesText, /allow delete:\s*if isSafeAdminUidClaimDelete\(uid\);/);
    assert.match(rulesText, /function isAtomicSelfLinkProfileUpdate\(facultyId\)/);
    assert.match(rulesText, /function isAtomicSelfLinkUidClaimCreate\(uid\)/);
    assert.match(rulesText, /function isAtomicSelfLinkAuditCreate\(auditId\)/);
    assert.match(rulesText, /function hasMatchingAfterAudit\(auditId, facultyId, expectedFacultyCode, expectedNormalizedEmail\)/);
    assert.match(rulesText, /function hasMatchingAfterClaimForAudit\(auditId, profileId, facultyCode, normalizedEmail\)/);
    assert.match(rulesText, /function hasNoConflictingAdminAuthUidAssignment\(facultyId\)/);
    assert.match(rulesText, /function isFacultyConflictAuditCreate\(\)/);
    assert.match(rulesText, /function matchesExistingUidClaimIfPresent\(/);
    assert.ok(SECURITY_RULE_TEST_MATRIX.length >= 34, 'Security rule test matrix should include SR-01..SR-34');
  });

  // ===========================================================================
  // Final Hardening Scenarios (21–27) covering all 10 required verification cases
  // ===========================================================================

  // Scenario 21: Fail-closed UID claim lookup on permission_denied during sign-in
  await test('21. UID claim lookup failing with permission_denied stops sign-in and is never treated as an absent claim', async () => {
    const lookup = await fetchOwnUidClaimWithReader('uid_perm_fail', async () => {
      throw Object.assign(new Error('Missing or insufficient permissions.'), {
        code: 'permission-denied',
      });
    });
    assert.equal(lookup.ok, false);
    if (lookup.ok) throw new Error('Expected failed lookup');
    assert.equal(lookup.diagnostic.category, 'permission_denied');

    const gate = evaluateUidClaimLookupForSignIn(lookup);
    assert.equal(gate.ok, false);
    if (gate.ok) throw new Error('Expected fail-closed sign-in gate');
    assert.equal(gate.result.code, 'permission_denied');
    assert.equal(gate.shouldSignOut, false);

    // Contrast with genuinely absent claim: ok === true && claim === null
    const absentLookup = await fetchOwnUidClaimWithReader('uid_no_claim', async () => null);
    assert.equal(absentLookup.ok, true);
    if (!absentLookup.ok) throw new Error('Expected successful empty lookup');
    assert.equal(absentLookup.claim, null);
    const absentGate = evaluateUidClaimLookupForSignIn(absentLookup);
    assert.equal(absentGate.ok, true);
  });

  // Scenario 22: Fail-closed UID claim lookup on network_error / unavailable during sign-in
  await test('22. UID claim lookup failing with network_error or unavailable stops sign-in with retryable error without unnecessary sign-out', async () => {
    for (const errObj of [
      Object.assign(new Error('Could not reach Cloud Firestore backend'), { code: 'unavailable' }),
      Object.assign(new Error('Network request failed'), { code: 'auth/network-request-failed' }),
    ]) {
      const lookup = await fetchOwnUidClaimWithReader('uid_net_fail', async () => {
        throw errObj;
      });
      assert.equal(lookup.ok, false);
      const gate = evaluateUidClaimLookupForSignIn(lookup);
      assert.equal(gate.ok, false);
      if (gate.ok) throw new Error('Expected fail-closed sign-in gate');
      assert.equal(gate.result.code, 'network_error');
      assert.equal(gate.shouldSignOut, false);
    }
  });

  // Scenario 23: Fail-closed UID claim lookup during passive session restoration
  await test('23. UID claim lookup failure during passive session restoration blocks restoration instead of treating claim as absent', async () => {
    const failedLookup = await fetchOwnUidClaimWithReader('uid_restore_fail', async () => {
      throw Object.assign(new Error('Client is offline'), { code: 'unavailable' });
    });
    const restoreGate = evaluateUidClaimLookupForSessionRestore(failedLookup);
    assert.equal(restoreGate.ok, false);
    if (restoreGate.ok) throw new Error('Expected fail-closed session restore gate');
    assert.equal(restoreGate.diagnostic.category, 'unavailable');

    const permLookup = await fetchOwnUidClaimWithReader('uid_restore_perm', async () => {
      throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
    });
    const restorePermGate = evaluateUidClaimLookupForSessionRestore(permLookup);
    assert.equal(restorePermGate.ok, false);
    if (restorePermGate.ok) throw new Error('Expected fail-closed session restore gate on permission_denied');
    assert.equal(restorePermGate.diagnostic.category, 'permission_denied');
  });

  // Scenario 24: self_registration_linked audit with mismatched Faculty ID is rejected
  await test('24. Successful self_registration_linked audit containing a mismatched Faculty ID is rejected atomically', async () => {
    const store = new SimulatedAtomicFirestore();
    const profile = makeProfile({ id: 'fac_code_check', facultyCode: 'SRMCOP-101' });
    store.seedProfile(profile);

    const auth: SimAuthContext = {
      uid: 'uid_code_check',
      email: profile.email,
      emailVerified: true,
    };
    const bundle = buildAtomicFacultyLinkBundle({
      profile,
      firebaseUid: auth.uid,
      verifiedEmail: auth.email,
      auditId: 'faud_bad_code',
    });

    // Tamper audit facultyCode to a different Faculty ID
    const tamperedAudit: FacultyAccountAuditEvent = {
      ...bundle.auditEvent,
      facultyCode: 'SRMCOP-999',
    };

    const res = await executeAtomicFacultyLink(bundle, async (b) => {
      store.commitBatch(auth, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: tamperedAudit.id, data: tamperedAudit as unknown as Record<string, unknown> },
      ]);
    });

    assert.equal(res.ok, false);
    assert.equal(store.profiles.get(profile.id)?.authUid, null);
    assert.equal(store.claims.has(auth.uid), false);
    assert.equal(store.audits.has('faud_bad_code'), false);
  });

  // Scenario 25: self_registration_linked audit with mismatched email is rejected
  await test('25. Successful self_registration_linked audit containing a mismatched email is rejected atomically', async () => {
    const store = new SimulatedAtomicFirestore();
    const profile = makeProfile({ id: 'fac_email_check', email: 'kavitha.r@srmist.edu.in', normalizedEmail: 'kavitha.r@srmist.edu.in' });
    store.seedProfile(profile);

    const auth: SimAuthContext = {
      uid: 'uid_email_check',
      email: profile.email,
      emailVerified: true,
    };
    const bundle = buildAtomicFacultyLinkBundle({
      profile,
      firebaseUid: auth.uid,
      verifiedEmail: auth.email,
      auditId: 'faud_bad_email',
    });

    const tamperedAudit: FacultyAccountAuditEvent = {
      ...bundle.auditEvent,
      facultyEmail: 'someone.else@srmist.edu.in',
    };

    const res = await executeAtomicFacultyLink(bundle, async (b) => {
      store.commitBatch(auth, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: b.uidClaim.uid, data: b.uidClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: tamperedAudit.id, data: tamperedAudit as unknown as Record<string, unknown> },
      ]);
    });

    assert.equal(res.ok, false);
    assert.equal(store.profiles.get(profile.id)?.authUid, null);
    assert.equal(store.claims.has(auth.uid), false);
    assert.equal(store.audits.has('faud_bad_email'), false);
  });

  // Scenario 26: self_registration_linked audit linked to the wrong UID claim is rejected
  await test('26. self_registration_linked audit linked to a mismatched UID claim (wrong auditId or profile) is rejected atomically', async () => {
    const store = new SimulatedAtomicFirestore();
    const profile = makeProfile({ id: 'fac_claim_bind' });
    store.seedProfile(profile);

    const auth: SimAuthContext = {
      uid: 'uid_claim_bind',
      email: profile.email,
      emailVerified: true,
    };
    const bundle = buildAtomicFacultyLinkBundle({
      profile,
      firebaseUid: auth.uid,
      verifiedEmail: auth.email,
      auditId: 'faud_actual_id',
    });

    // Tamper claim's auditId so claim and audit disagree
    const mismatchedClaim: FacultyUidClaim = {
      ...bundle.uidClaim,
      auditId: 'faud_different_id',
    };

    const res = await executeAtomicFacultyLink(bundle, async (b) => {
      store.commitBatch(auth, [
        { type: 'updateProfile', id: b.profileId, data: b.profilePatch },
        { type: 'createClaim', id: mismatchedClaim.uid, data: mismatchedClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
      ]);
    });

    assert.equal(res.ok, false);
    assert.equal(store.profiles.get(profile.id)?.authUid, null);
    assert.equal(store.claims.has(auth.uid), false);
    assert.equal(store.audits.has('faud_actual_id'), false);
  });

  // Scenario 27: Admin claim repair cannot leave a profile/claim mismatch (Option A, Option B, and conflict guards)
  await test('27. Admin claim repair enforces profile/claim consistency (blocks standalone delete & conflicting reassignment; allows atomic Option A & Option B)', async () => {
    const store = new SimulatedAtomicFirestore();
    const adminAuth: SimAuthContext = {
      uid: ADMIN_USER.id,
      email: ADMIN_USER.email!,
      emailVerified: true,
      isAdmin: true,
    };

    const profileA = makeProfile({
      id: 'fac_repair_A',
      facultyCode: 'SRMCOP-201',
      email: 'repair.a@srmist.edu.in',
      normalizedEmail: 'repair.a@srmist.edu.in',
      authUid: 'uid_repair_1',
      accountStatus: 'active',
      accountLinkedAt: '2026-04-01T10:00:00.000Z',
    });
    const profileB = makeProfile({
      id: 'fac_repair_B',
      facultyCode: 'SRMCOP-202',
      email: 'repair.b@srmist.edu.in',
      normalizedEmail: 'repair.b@srmist.edu.in',
      authUid: null,
      accountStatus: 'not_registered',
    });
    // Stale claim whose facultyCode/email drifted from profileA
    const driftedClaim: FacultyUidClaim = {
      uid: 'uid_repair_1',
      facultyProfileId: 'fac_repair_A',
      facultyCode: 'SRMCOP-OLD',
      normalizedEmail: 'old.a@srmist.edu.in',
      linkedAt: '2026-04-01T10:00:00.000Z',
      createdAt: '2026-04-01T10:00:00.000Z',
      createdBy: 'uid_repair_1',
      auditId: 'faud_old',
    };
    store.seedProfile(profileA);
    store.seedProfile(profileB);
    store.seedClaim(driftedClaim);

    // (a) Admin cannot assign uid_repair_1 to profileB while claim belongs to profileA
    assert.throws(() => {
      store.commitBatch(adminAuth, [
        { type: 'updateProfile', id: 'fac_repair_B', data: { authUid: 'uid_repair_1' } },
      ]);
    }, /PERMISSION_DENIED/);

    // (b) Admin standalone delete of claim while profileA still holds uid_repair_1 is DENIED
    assert.throws(() => {
      store.commitBatch(adminAuth, [{ type: 'deleteClaim', id: 'uid_repair_1' }]);
    }, /PERMISSION_DENIED/);

    // (c) Option A — Retain existing profile link & repair claim atomically (+ uid_claim_repaired audit) SUCCEEDS
    const builtOptionA = buildAdminRetainAndRepairClaimBundle({
      uid: 'uid_repair_1',
      profile: profileA,
      existingClaim: driftedClaim,
      adminUser: ADMIN_USER,
      reason: 'Aligned claim Faculty ID and email with Faculty Master record',
      nowIso: '2026-06-02T09:00:00.000Z',
      auditId: 'faud_repair_opt_a',
    });
    assert.equal(builtOptionA.ok, true);
    if (!builtOptionA.ok) throw new Error('Expected Option A bundle to build');

    const execA = await executeAdminRetainAndRepairUidClaim(builtOptionA.bundle, async (b) => {
      store.commitBatch(adminAuth, [
        { type: 'updateClaim', id: b.uid, data: b.repairedClaim as unknown as Record<string, unknown> },
        { type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> },
      ]);
    });
    assert.equal(execA.ok, true);
    assert.equal(store.claims.get('uid_repair_1')?.facultyCode, 'SRMCOP-201');
    assert.equal(store.claims.get('uid_repair_1')?.normalizedEmail, 'repair.a@srmist.edu.in');
    assert.equal(store.audits.get('faud_repair_opt_a')?.action, 'uid_claim_repaired');

    // (d) Option B — Deliberately unlink profileA & remove claim atomically (+ uid_claim_unlinked audit) SUCCEEDS
    const builtOptionB = buildAdminUnlinkAndRemoveClaimBundle({
      uid: 'uid_repair_1',
      profile: store.profiles.get('fac_repair_A')!,
      existingClaim: store.claims.get('uid_repair_1')!,
      adminUser: ADMIN_USER,
      reason: 'Deliberate Admin unlink for re-registration',
      nowIso: '2026-06-02T10:00:00.000Z',
      auditId: 'faud_repair_opt_b',
    });
    assert.equal(builtOptionB.ok, true);
    if (!builtOptionB.ok) throw new Error('Expected Option B bundle to build');
    assert.ok(builtOptionB.bundle.profileToUnlink);

    const execB = await executeAdminUnlinkAndRemoveUidClaim(builtOptionB.bundle, async (b) => {
      const ops: SimBatchOp[] = [];
      if (b.profileToUnlink) {
        ops.push({ type: 'updateProfile', id: b.profileToUnlink.id, data: b.profileToUnlink.patch });
      }
      ops.push({ type: 'deleteClaim', id: b.deleteClaimUid });
      ops.push({ type: 'createAudit', id: b.auditEvent.id, data: b.auditEvent as unknown as Record<string, unknown> });
      store.commitBatch(adminAuth, ops);
    });
    assert.equal(execB.ok, true);
    assert.equal(store.profiles.get('fac_repair_A')?.authUid, null);
    assert.equal(store.profiles.get('fac_repair_A')?.accountStatus, 'not_registered');
    assert.equal(store.claims.has('uid_repair_1'), false);
    assert.equal(store.audits.get('faud_repair_opt_b')?.action, 'uid_claim_unlinked');
  });

  console.log(`\nAll ${passed} tests passed.`);
}

runAll().catch((err) => {
  console.error('\nTEST FAILURE:', err);
  process.exit(1);
});
