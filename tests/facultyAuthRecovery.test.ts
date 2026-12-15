import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthUser, FacultyProfile } from '../src/types/exam';
import {
  classifyFirestoreError,
  classifyVerificationSendError,
  evaluateFacultyProfileForSignIn,
  isValidInstitutionalEmail,
  mapRegistrationAuthError,
  normalizeInstitutionalEmail,
  validateRegistrationPassword,
} from '../src/services/auth';
import {
  facultyIdKey,
  isValidFacultyId,
  normalizeFacultyId,
  normalizeFacultyProfileRecord,
} from '../src/services/allocationLogic';
import {
  buildAdminGovernanceProfileUpdate,
  buildLegacyProfileNormalizationPlan,
  buildLegacyProfilesBackupJson,
  classifyFacultyAccountStatuses,
} from '../src/services/facultyAccountGovernance';

const NOW = '2026-12-13T10:00:00.000Z';

const ADMIN_USER: AuthUser = {
  id: 'uid_admin_1',
  username: 'one.narayanan',
  displayName: 'Sessional Committee – Admin',
  email: 'one.narayanan@gmail.com',
  role: 'admin',
  roleLabel: 'Sessional Committee – Admin',
  authProvider: 'firebase',
  emailVerified: true,
};

function makeProfile(overrides: Partial<FacultyProfile> = {}): FacultyProfile {
  return {
    id: 'fac_001',
    facultyCode: 'SRMCP001',
    fullName: 'Dr. Priya Sharma',
    email: 'priya.sharma@srmist.edu.in',
    normalizedEmail: 'priya.sharma@srmist.edu.in',
    username: 'SRMCP001',
    authUid: null,
    accountStatus: 'not_registered',
    accountLinkedAt: null,
    emailVerifiedAt: null,
    reviewNote: null,
    suspendedAt: null,
    suspendedBy: null,
    department: 'Pharmaceutics',
    designation: 'Professor',
    active: true,
    createdBy: 'Admin',
    createdAt: NOW,
    updatedBy: 'Admin',
    updatedAt: NOW,
    ...overrides,
  };
}

let passed = 0;

function runTest(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`PASS [${String(passed).padStart(2, '0')}]: ${name}`);
}

// 1. New faculty registration validation & canonicalization
runTest('01. New faculty registration input validation & normalization', () => {
  assert.equal(normalizeFacultyId('  SRM CP-001 '), 'SRMCP-001');
  assert.equal(isValidFacultyId('SRMCP-001'), true);
  assert.equal(isValidFacultyId('bad@email.com'), false);
  assert.equal(normalizeInstitutionalEmail('  Priya.Sharma@SRMIST.EDU.IN '), 'priya.sharma@srmist.edu.in');
  assert.equal(isValidInstitutionalEmail('Priya.Sharma@SRMIST.edu.in'), true);
  assert.equal(validateRegistrationPassword('Pharm2026', 'Pharm2026').valid, true);
  assert.equal(validateRegistrationPassword('short1', 'short1').valid, false);
  assert.equal(validateRegistrationPassword('Pharm2026', 'Mismatch1').valid, false);
});

// 2. Existing email registration attempt (`auth/email-already-in-use`)
runTest('02. Existing email registration maps to account_exists_or_incomplete with non-enumerating copy', () => {
  const mapped = mapRegistrationAuthError('auth/email-already-in-use');
  assert.equal(mapped.ok, false);
  assert.equal(mapped.code, 'account_exists_or_incomplete');
  assert.equal(
    mapped.error,
    'Unable to create a new account with these details. If you have already registered, please sign in with your Faculty ID or use Forgot Password.'
  );
  // Distinct other codes must not collapse into account_exists_or_incomplete
  assert.equal(mapRegistrationAuthError('auth/too-many-requests').code, 'too_many_requests');
  assert.equal(mapRegistrationAuthError('auth/network-request-failed').code, 'network_error');
  assert.equal(mapRegistrationAuthError('auth/weak-password').code, 'weak_password');
});

// 3 & 4. LoginPage recovery actions (Continue to Sign In & Forgot Password)
runTest('03. Registration screen recovery action — Continue to Sign In prefills ID/email and clears password', () => {
  const loginSrc = fs.readFileSync(path.resolve('src/components/LoginPage.tsx'), 'utf8');
  assert.ok(loginSrc.includes("result.code === 'account_exists_or_incomplete'"));
  assert.ok(loginSrc.includes('handleContinueToSignInFromRegistration'));
  assert.ok(loginSrc.includes('Continue to Sign In'));
  const handlerMatch = loginSrc.match(
    /const handleContinueToSignInFromRegistration = \(\) => \{[\s\S]*?\};/
  );
  assert.ok(handlerMatch, 'handleContinueToSignInFromRegistration must exist');
  const handlerBody = handlerMatch[0];
  assert.ok(handlerBody.includes('setIdentifier(canonicalId)'));
  assert.ok(handlerBody.includes('setInstitutionalEmail(normalizedEmail)'));
  assert.ok(handlerBody.includes("setPassword('')"));
  assert.ok(handlerBody.includes("setConfirmPassword('')"));
  assert.ok(handlerBody.includes("setMode('login')"));
});

runTest('04. Registration screen recovery action — Forgot Password prefills ID/email and uses reset flow', () => {
  const loginSrc = fs.readFileSync(path.resolve('src/components/LoginPage.tsx'), 'utf8');
  assert.ok(loginSrc.includes('handleForgotPasswordFromRegistration'));
  assert.ok(loginSrc.includes('Forgot Password'));
  const handlerMatch = loginSrc.match(
    /const handleForgotPasswordFromRegistration = \(\) => \{[\s\S]*?\};/
  );
  assert.ok(handlerMatch, 'handleForgotPasswordFromRegistration must exist');
  const handlerBody = handlerMatch[0];
  assert.ok(handlerBody.includes('setIdentifier(canonicalId)'));
  assert.ok(handlerBody.includes('setInstitutionalEmail(normalizedEmail)'));
  assert.ok(handlerBody.includes("setPassword('')"));
  assert.ok(handlerBody.includes("setMode('forgot')"));
});

// 5. Verification email delivery failure
runTest('05. Verification email delivery failure reports actual error and never claims email was sent', () => {
  const throttled = classifyVerificationSendError('auth/too-many-requests');
  assert.equal(throttled.retryable, true);
  assert.match(throttled.error, /throttled/i);
  assert.doesNotMatch(throttled.error, /Verification email sent\./i);

  const network = classifyVerificationSendError('auth/network-request-failed');
  assert.equal(network.retryable, true);
  assert.match(network.error, /network/i);

  const generic = classifyVerificationSendError('auth/internal-error');
  assert.equal(generic.retryable, true);
  assert.match(generic.error, /could not confirm delivery/i);

  const authSrc = fs.readFileSync(path.resolve('src/services/auth.ts'), 'utf8');
  assert.ok(authSrc.includes('verificationEmailSent: false'));
  assert.ok(authSrc.includes('verificationEmailSent: true'));
});

// 6. Resend verification email flow preserves existing account (never calls createUserWithEmailAndPassword)
runTest('06. Resend verification email flow uses signIn + sendEmailVerification + signOut without creating accounts', () => {
  const authSrc = fs.readFileSync(path.resolve('src/services/auth.ts'), 'utf8');
  const resendBlock = authSrc.slice(
    authSrc.indexOf('export async function resendFacultyVerificationEmail'),
    authSrc.indexOf('export async function signInFaculty')
  );
  assert.ok(resendBlock.includes('signInWithEmailAndPassword'));
  assert.ok(resendBlock.includes('sendEmailVerification'));
  assert.ok(resendBlock.includes('signOut(auth)'));
  assert.ok(!resendBlock.includes('createUserWithEmailAndPassword'));
  assert.ok(resendBlock.includes("code: 'too_many_requests'"));
  assert.ok(resendBlock.includes("code: 'network_error'"));
  assert.ok(resendBlock.includes("code: 'invalid_credentials'"));
});

// 7. Existing unverified Auth account status & verification gate
runTest('07. Existing unverified account is classified as Pending Verification (never Active)', () => {
  const pendingProfile = makeProfile({
    authUid: null,
    accountStatus: 'pending_verification',
    emailVerifiedAt: null,
  });
  const { rows, summary } = classifyFacultyAccountStatuses([pendingProfile]);
  assert.equal(rows[0].activationStatus, 'pending_verification');
  assert.equal(rows[0].verificationStatus, 'pending_verification');
  assert.equal(summary.pendingVerification, 1);
  assert.equal(summary.linkedActive, 0);
});

// 8. Existing verified but unlinked Auth account
runTest('08. Existing verified but unlinked account evaluates as ready_to_link and Verified / Awaiting Link', () => {
  const unlinkedVerified = makeProfile({
    authUid: null,
    accountStatus: 'verified_awaiting_link',
    emailVerifiedAt: NOW,
  });
  const status = classifyFacultyAccountStatuses([unlinkedVerified]);
  assert.equal(status.rows[0].activationStatus, 'verified_awaiting_link');
  assert.equal(status.rows[0].linkageStatus, 'awaiting_link');
  assert.equal(status.rows[0].verificationStatus, 'verified');
  assert.equal(status.summary.verifiedAwaitingLink, 1);
  assert.equal(status.summary.linkedActive, 0);

  const evalRes = evaluateFacultyProfileForSignIn({
    candidates: [unlinkedVerified],
    enteredFacultyId: 'SRMCP001',
    firebaseUid: 'uid_faculty_1',
    verifiedEmail: 'priya.sharma@srmist.edu.in',
  });
  assert.equal(evalRes.outcome, 'ready_to_link');
  assert.equal(evalRes.profile?.id, 'fac_001');
});

// 9. Successful first-time Faculty Master linking (transitions to Active after UID bind)
runTest('09. First-time linking transitions profile from ready_to_link to Active without altering original email', () => {
  const legacyProfile = makeProfile({
    email: 'Priya.Sharma@SRMIST.edu.in',
    normalizedEmail: 'priya.sharma@srmist.edu.in',
    authUid: null,
    accountStatus: 'not_registered',
  });
  const evalBefore = evaluateFacultyProfileForSignIn({
    candidates: [legacyProfile],
    enteredFacultyId: 'srmcp001',
    firebaseUid: 'uid_faculty_99',
    verifiedEmail: 'priya.sharma@srmist.edu.in',
  });
  assert.equal(evalBefore.outcome, 'ready_to_link');

  const linkedProfile: FacultyProfile = {
    ...legacyProfile,
    authUid: 'uid_faculty_99',
    accountStatus: 'active',
    accountLinkedAt: NOW,
    emailVerifiedAt: NOW,
  };
  assert.equal(linkedProfile.email, 'Priya.Sharma@SRMIST.edu.in');
  const statusAfter = classifyFacultyAccountStatuses([linkedProfile]);
  assert.equal(statusAfter.rows[0].activationStatus, 'active');
  assert.equal(statusAfter.rows[0].linkageStatus, 'linked');
  assert.equal(statusAfter.summary.linkedActive, 1);
});

// 10. Existing linked faculty sign-in
runTest('10. Existing linked faculty signs in directly as ready_linked', () => {
  const linked = makeProfile({
    authUid: 'uid_faculty_1',
    accountStatus: 'active',
    accountLinkedAt: NOW,
    emailVerifiedAt: NOW,
  });
  const evalRes = evaluateFacultyProfileForSignIn({
    candidates: [linked],
    enteredFacultyId: 'SRMCP001',
    firebaseUid: 'uid_faculty_1',
    verifiedEmail: 'priya.sharma@srmist.edu.in',
  });
  assert.equal(evalRes.outcome, 'ready_linked');
  assert.equal(evalRes.profile?.id, 'fac_001');
});

// 11. Mixed-case legacy email matching & Admin-controlled normalization plan
runTest('11. Mixed-case & whitespace legacy email matching and safe normalization plan preserve original email & doc ID', () => {
  const legacyMixed = makeProfile({
    id: 'fac_legacy_11',
    email: '  Dr.Ananya.Rao@SRMIST.EDU.IN  ',
    normalizedEmail: undefined,
    facultyCode: ' SRMCP 011 ',
    username: 'legacy_user',
    authUid: null,
    accountStatus: 'not_registered',
  });

  // Direct evaluation matches trimmed lowercase verified email
  const evalRes = evaluateFacultyProfileForSignIn({
    candidates: [legacyMixed],
    enteredFacultyId: 'SRMCP011',
    firebaseUid: 'uid_ananya',
    verifiedEmail: 'dr.ananya.rao@srmist.edu.in',
  });
  assert.equal(evalRes.outcome, 'ready_to_link');

  // Admin normalization plan preserves original email, id, authUid, accountStatus
  const plan = buildLegacyProfileNormalizationPlan([legacyMixed], ADMIN_USER, NOW);
  assert.equal(plan.items.length, 1);
  assert.equal(plan.blockedItems.length, 0);
  assert.equal(plan.safeToApply.length, 1);
  assert.equal(plan.safeToApply[0].id, 'fac_legacy_11');
  assert.equal(plan.safeToApply[0].email, '  Dr.Ananya.Rao@SRMIST.EDU.IN  ');
  assert.equal(plan.safeToApply[0].normalizedEmail, 'dr.ananya.rao@srmist.edu.in');
  assert.equal(plan.safeToApply[0].facultyCode, 'SRMCP011');
  assert.equal(plan.safeToApply[0].username, 'SRMCP011');
  assert.equal(plan.safeToApply[0].accountStatus, 'not_registered');

  // Backup JSON snapshot contains original untouched record
  const backup = JSON.parse(buildLegacyProfilesBackupJson([legacyMixed]));
  assert.equal(backup.recordCount, 1);
  assert.equal(backup.records[0].id, 'fac_legacy_11');
});

// 12. Faculty ID normalization & Faculty ID mismatch blocking
runTest('12. Canonical Faculty ID normalization and Faculty ID mismatch block linking for Admin review', () => {
  const normalized = normalizeFacultyProfileRecord(
    makeProfile({
      facultyCode: '  FAC-102  ',
      username: 'old_username',
      email: 'Faculty.One@SRMIST.edu.in',
      normalizedEmail: undefined,
    })
  );
  assert.equal(normalized.facultyCode, 'FAC-102');
  assert.equal(normalized.username, 'FAC-102');
  assert.equal(normalized.email, 'Faculty.One@SRMIST.edu.in');
  assert.equal(normalized.normalizedEmail, 'faculty.one@srmist.edu.in');
  assert.equal(facultyIdKey(' fac-102 '), 'FAC-102');

  const mismatchEval = evaluateFacultyProfileForSignIn({
    candidates: [makeProfile({ facultyCode: 'SRMCP001' })],
    enteredFacultyId: 'SRMCP999',
    firebaseUid: 'uid_faculty_1',
    verifiedEmail: 'priya.sharma@srmist.edu.in',
  });
  assert.equal(mismatchEval.outcome, 'faculty_id_mismatch');
  assert.equal(mismatchEval.profile?.id, 'fac_001');
  assert.match(mismatchEval.error || '', /Administrator/i);
});

// 13. Duplicate UID conflict (both directions)
runTest('13. Duplicate UID conflict blocks linking when profile is linked to another UID OR UID is linked to another profile', () => {
  // Direction A: Faculty Master profile already linked to a different UID
  const alreadyLinkedOther = makeProfile({ authUid: 'uid_original_owner', accountStatus: 'active' });
  const conflictA = evaluateFacultyProfileForSignIn({
    candidates: [alreadyLinkedOther],
    enteredFacultyId: 'SRMCP001',
    firebaseUid: 'uid_intruder',
    verifiedEmail: 'priya.sharma@srmist.edu.in',
  });
  assert.equal(conflictA.outcome, 'uid_conflict');

  // Direction B: Same Firebase UID already linked to Profile A tries to link to Profile B
  const profileA = makeProfile({
    id: 'fac_A',
    facultyCode: 'SRMCP001',
    email: 'old@srmist.edu.in',
    normalizedEmail: 'old@srmist.edu.in',
    authUid: 'uid_shared',
    accountStatus: 'active',
  });
  const profileB = makeProfile({
    id: 'fac_B',
    facultyCode: 'SRMCP002',
    email: 'new@srmist.edu.in',
    normalizedEmail: 'new@srmist.edu.in',
    authUid: null,
    accountStatus: 'not_registered',
  });
  const conflictB = evaluateFacultyProfileForSignIn({
    candidates: [profileA, profileB],
    enteredFacultyId: 'SRMCP002',
    firebaseUid: 'uid_shared',
    verifiedEmail: 'new@srmist.edu.in',
  });
  assert.equal(conflictB.outcome, 'uid_conflict');

  // Governance classifier flags duplicate UIDs across profiles
  const statusDupUid = classifyFacultyAccountStatuses([
    makeProfile({ id: 'fac_1', facultyCode: 'SRMCP001', email: 'a@srmist.edu.in', authUid: 'uid_dup' }),
    makeProfile({ id: 'fac_2', facultyCode: 'SRMCP002', email: 'b@srmist.edu.in', authUid: 'uid_dup' }),
  ]);
  assert.equal(statusDupUid.summary.requiresReviewOrConflict, 2);
  assert.equal(statusDupUid.summary.linkedActive, 0);
});

// 14. Duplicate email conflict
runTest('14. Duplicate email conflict blocks linking and blocks auto-normalization', () => {
  const dup1 = makeProfile({
    id: 'fac_dup_1',
    facultyCode: 'SRMCP101',
    email: 'Shared@SRMIST.edu.in',
    normalizedEmail: undefined,
  });
  const dup2 = makeProfile({
    id: 'fac_dup_2',
    facultyCode: 'SRMCP102',
    email: 'shared@srmist.edu.in',
    normalizedEmail: undefined,
  });

  const evalRes = evaluateFacultyProfileForSignIn({
    candidates: [dup1, dup2],
    enteredFacultyId: 'SRMCP101',
    firebaseUid: 'uid_test',
    verifiedEmail: 'shared@srmist.edu.in',
  });
  assert.equal(evalRes.outcome, 'duplicate_email');
  assert.ok(evalRes.profile);

  const plan = buildLegacyProfileNormalizationPlan([dup1, dup2], ADMIN_USER, NOW);
  assert.equal(plan.safeToApply.length, 0);
  assert.equal(plan.blockedItems.length, 2);
});

// 15. Firestore permission-denied handling
runTest('15. Firestore permission-denied is classified explicitly and never downgraded to not-found', () => {
  const diag = classifyFirestoreError(
    { code: 'permission-denied', message: 'Missing or insufficient permissions.' },
    'lookup_by_normalized_email'
  );
  assert.equal(diag.category, 'permission_denied');
  assert.equal(diag.code, 'permission-denied');
  assert.equal(diag.retryable, false);

  const authSrc = fs.readFileSync(path.resolve('src/services/auth.ts'), 'utf8');
  assert.ok(authSrc.includes('if (lookup.candidates.length === 0 && lookup.hadPermissionDenied)'));
  assert.ok(authSrc.includes("code: 'permission_denied'"));
});

// 16. Network failure during account linking
runTest('16. Network / unavailable errors during linking are classified as retryable while preserving account', () => {
  const unavailable = classifyFirestoreError(
    { code: 'unavailable', message: 'Could not reach Cloud Firestore backend.' },
    'link_faculty_uid'
  );
  assert.equal(unavailable.category, 'unavailable');
  assert.equal(unavailable.retryable, true);

  const network = classifyFirestoreError(
    new Error('Failed to fetch: network offline'),
    'sync_user_profile'
  );
  assert.equal(network.category, 'network_error');
  assert.equal(network.retryable, true);
});

// 17. Account audit history preservation & immutability rules
runTest('17. Account audit events capture normalized identity and Firestore rules enforce append-only immutability', () => {
  const profile = makeProfile({
    email: 'Priya.Sharma@SRMIST.edu.in',
    normalizedEmail: 'priya.sharma@srmist.edu.in',
    authUid: 'uid_priya',
    accountStatus: 'active',
  });
  const { auditEvent } = buildAdminGovernanceProfileUpdate({
    profile,
    action: 'marked_for_review',
    adminUser: ADMIN_USER,
    reason: 'Verify institutional transfer',
  });
  assert.equal(auditEvent.action, 'marked_for_review');
  assert.equal(auditEvent.facultyProfileId, 'fac_001');
  assert.equal(auditEvent.facultyCode, 'SRMCP001');
  assert.equal(auditEvent.facultyEmail, 'priya.sharma@srmist.edu.in');
  assert.equal(auditEvent.linkedUid, 'uid_priya');

  const rulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  const auditRuleBlock = rulesSrc.slice(rulesSrc.indexOf('match /facultyAccountAudit/{auditId}'));
  assert.ok(auditRuleBlock.includes('allow update, delete: if false;'));
  assert.ok(auditRuleBlock.includes('isAtomicSelfLinkAuditCreate(auditId)'));
  assert.ok(auditRuleBlock.includes('isFacultyConflictAuditCreate()'));
  assert.ok(rulesSrc.includes('matchesVerifiedFacultyEmail('));
});

// 18. Admin suspension and restoration
runTest('18. Admin suspension blocks sign-in and restoration never falsely marks unlinked profiles active', () => {
  const linked = makeProfile({
    authUid: 'uid_faculty_18',
    accountStatus: 'active',
    emailVerifiedAt: NOW,
    accountLinkedAt: NOW,
  });

  // Suspend linked profile
  const suspended = buildAdminGovernanceProfileUpdate({
    profile: linked,
    action: 'access_suspended',
    adminUser: ADMIN_USER,
    reason: 'Leave of absence',
  });
  assert.equal(suspended.updatedProfile.accountStatus, 'suspended');
  assert.equal(
    evaluateFacultyProfileForSignIn({
      candidates: [suspended.updatedProfile],
      enteredFacultyId: 'SRMCP001',
      firebaseUid: 'uid_faculty_18',
      verifiedEmail: 'priya.sharma@srmist.edu.in',
    }).outcome,
    'suspended'
  );
  assert.equal(
    classifyFacultyAccountStatuses([suspended.updatedProfile]).rows[0].activationStatus,
    'suspended'
  );

  // Restore linked profile -> returns to active
  const restoredLinked = buildAdminGovernanceProfileUpdate({
    profile: suspended.updatedProfile,
    action: 'access_restored',
    adminUser: ADMIN_USER,
    reason: 'Returned to duty',
  });
  assert.equal(restoredLinked.updatedProfile.accountStatus, 'active');
  assert.equal(
    evaluateFacultyProfileForSignIn({
      candidates: [restoredLinked.updatedProfile],
      enteredFacultyId: 'SRMCP001',
      firebaseUid: 'uid_faculty_18',
      verifiedEmail: 'priya.sharma@srmist.edu.in',
    }).outcome,
    'ready_linked'
  );

  // Restore unlinked verified profile -> verified_awaiting_link (NEVER active without authUid)
  const unlinkedVerifiedSuspended = makeProfile({
    authUid: null,
    accountStatus: 'suspended',
    emailVerifiedAt: NOW,
  });
  const restoredUnlinkedVerified = buildAdminGovernanceProfileUpdate({
    profile: unlinkedVerifiedSuspended,
    action: 'access_restored',
    adminUser: ADMIN_USER,
  });
  assert.equal(restoredUnlinkedVerified.updatedProfile.accountStatus, 'verified_awaiting_link');

  // Restore unlinked never-verified profile -> not_registered (NEVER active without authUid)
  const unlinkedNeverVerifiedSuspended = makeProfile({
    authUid: null,
    accountStatus: 'suspended',
    emailVerifiedAt: null,
  });
  const restoredUnlinked = buildAdminGovernanceProfileUpdate({
    profile: unlinkedNeverVerifiedSuspended,
    action: 'access_restored',
    adminUser: ADMIN_USER,
  });
  assert.equal(restoredUnlinked.updatedProfile.accountStatus, 'not_registered');
});

// Verify Firestore security rules invariants for normalizedEmail & canonical facultyCode
runTest('19. Firestore security rules preserve strict zero-trust gates while supporting normalizedEmail & canonical facultyCode', () => {
  const rulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.ok(rulesSrc.includes('function normalizeFacultyCodeRule(code)'));
  assert.ok(rulesSrc.includes('function matchesVerifiedFacultyEmail(profileData)'));
  assert.ok(rulesSrc.includes("|| resource.data.normalizedEmail == request.auth.token.email.lower()"));
  assert.ok(rulesSrc.includes("|| profileData.accountStatus == 'verified_awaiting_link'"));
  assert.ok(rulesSrc.includes('request.resource.data.email == resource.data.email'));
  assert.ok(rulesSrc.includes('request.resource.data.facultyCode == resource.data.facultyCode'));
});

console.log(`\nALL ${passed} AUTOMATED AUTH RECOVERY & LINKING TESTS PASSED.`);
