import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { User as FirebaseUser } from 'firebase/auth';
import type {
  FacultyAuthSignal,
  FacultyProfile,
  FacultyRegistrationIndexEntry,
  FacultyRegistrationIndexMeta,
  FacultyUidClaim,
} from '../src/types/exam';
import {
  buildFacultyMasterDiagnosticReport,
  buildFacultyRegistrationIndexProjection,
  buildFacultyRegistrationIndexSyncPreview,
  computeFacultyLookupHash,
  deduplicateFacultyProfilesByDocumentId,
  matchFacultyMasterIdentity,
} from '../src/services/facultyIdentity';
import {
  buildAtomicFacultyLinkBundle,
  evaluateFacultyProfileForSignIn,
  executeAtomicFacultyLink,
  registerFacultyAccount,
  verifyFacultyIdentityForRegistration,
  type AtomicFacultyLinkBundle,
} from '../src/services/auth';
import {
  classifyFacultyAccountStatuses,
  fetchAllFacultyAuthSignals,
  fetchAllFacultyProfilesFromServer,
} from '../src/services/facultyAccountGovernance';

/**
 * Comprehensive verification suite covering all 14 required SRMCOP ExamSuite
 * Faculty Self-Registration identity-matching, two-phase Auth, atomic linking,
 * and Admin governance/diagnostic scenarios across multiple Faculty Master records.
 */

function makeProfile(overrides: Partial<FacultyProfile> & { id: string }): FacultyProfile {
  return {
    id: overrides.id,
    facultyCode: overrides.facultyCode ?? 'SRMCP101',
    fullName: overrides.fullName ?? 'Dr. Ananya Krishnan',
    email: overrides.email ?? 'ananya.k@srmist.edu.in',
    normalizedEmail:
      overrides.normalizedEmail !== undefined
        ? overrides.normalizedEmail
        : (overrides.email ?? 'ananya.k@srmist.edu.in').trim().toLowerCase(),
    username: overrides.username ?? (overrides.facultyCode ?? 'SRMCP101'),
    authUid: overrides.authUid ?? null,
    accountStatus: overrides.accountStatus ?? 'not_registered',
    accountLinkedAt: overrides.accountLinkedAt ?? null,
    emailVerifiedAt: overrides.emailVerifiedAt ?? null,
    reviewNote: overrides.reviewNote ?? null,
    suspendedAt: overrides.suspendedAt ?? null,
    suspendedBy: overrides.suspendedBy ?? null,
    department: overrides.department ?? 'Department of Pharmaceutics',
    designation: overrides.designation ?? 'Associate Professor',
    active: overrides.active ?? true,
    createdBy: 'Admin',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedBy: 'Admin',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

// Multi-record institutional Faculty Master fixture covering clean, legacy, duplicate,
// inactive, flagged, suspended, and already-registered faculty records.
const FIXTURE_PROFILES: FacultyProfile[] = [
  // Record 1: Clean eligible faculty (Dr. Ananya Krishnan)
  makeProfile({
    id: 'fac_001',
    facultyCode: 'SRMCP101',
    fullName: 'Dr. Ananya Krishnan',
    designation: 'Associate Professor',
    department: 'Department of Pharmaceutics',
    email: 'ananya.k@srmist.edu.in',
  }),
  // Record 2: Second clean eligible faculty (Dr. Karthik Subramanian)
  makeProfile({
    id: 'fac_002',
    facultyCode: 'SRMCP102',
    fullName: 'Dr. Karthik Subramanian',
    designation: 'Professor',
    department: 'Department of Pharmacology',
    email: 'karthik.s@srmist.edu.in',
  }),
  // Record 3: Legacy record with mixed-case email, surrounding spaces, missing normalizedEmail
  makeProfile({
    id: 'fac_legacy',
    facultyCode: '  SRMCP105  ',
    fullName: 'Dr. Meenakshi Sundaram',
    designation: 'Assistant Professor',
    department: 'Department of Pharmaceutical Chemistry',
    email: '  Meenakshi.S@SRMIST.edu.in ',
    normalizedEmail: null,
    username: 'meenakshi_old',
  }),
  // Records 4 & 5: Duplicate Faculty ID (SRMCP200) across two different people
  makeProfile({
    id: 'fac_dup_id_a',
    facultyCode: 'SRMCP200',
    fullName: 'Dr. Ravi Shankar',
    designation: 'Professor',
    department: 'Department of Pharmacognosy',
    email: 'ravi.shankar@srmist.edu.in',
  }),
  makeProfile({
    id: 'fac_dup_id_b',
    facultyCode: 'srmcp200',
    fullName: 'Dr. Rajeshwari Devi',
    designation: 'Associate Professor',
    department: 'Department of Pharmacognosy',
    email: 'rajeshwari.d@srmist.edu.in',
  }),
  // Records 6 & 7: Duplicate Institutional Email across two different Faculty IDs
  makeProfile({
    id: 'fac_dup_email_a',
    facultyCode: 'SRMCP301',
    fullName: 'Dr. Suresh Babu',
    designation: 'Assistant Professor',
    department: 'Department of Pharmacy Practice',
    email: 'shared.dept@srmist.edu.in',
  }),
  makeProfile({
    id: 'fac_dup_email_b',
    facultyCode: 'SRMCP302',
    fullName: 'Dr. Priya Nair',
    designation: 'Assistant Professor',
    department: 'Department of Pharmacy Practice',
    email: 'SHARED.DEPT@SRMIST.EDU.IN',
    normalizedEmail: null,
  }),
  // Record 8: Inactive faculty
  makeProfile({
    id: 'fac_inactive',
    facultyCode: 'SRMCP401',
    fullName: 'Dr. Vigneshwaran M',
    designation: 'Lecturer',
    department: 'Department of Pharmaceutics',
    email: 'vignesh.m@srmist.edu.in',
    active: false,
  }),
  // Record 9: Flagged for Administrator review
  makeProfile({
    id: 'fac_flagged',
    facultyCode: 'SRMCP402',
    fullName: 'Dr. Deepa Lakshmi',
    designation: 'Associate Professor',
    department: 'Department of Pharmacology',
    email: 'deepa.l@srmist.edu.in',
    accountStatus: 'requires_review',
    reviewNote: 'Pending transfer verification',
  }),
  // Record 10: Already registered & UID-linked faculty
  makeProfile({
    id: 'fac_linked',
    facultyCode: 'SRMCP501',
    fullName: 'Dr. Senthil Kumar',
    designation: 'Professor',
    department: 'Department of Pharmaceutical Analysis',
    email: 'senthil.k@srmist.edu.in',
    authUid: 'uid_senthil_501',
    accountStatus: 'active',
    accountLinkedAt: '2026-02-10T10:00:00.000Z',
    emailVerifiedAt: '2026-02-10T09:55:00.000Z',
  }),
];

async function runTests() {
  let passed = 0;
  const test = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  };

  // Build deterministic SHA-256 lookup index directly from Faculty Master fixture
  const projection = await buildFacultyRegistrationIndexProjection(
    FIXTURE_PROFILES,
    'Sessional Committee – Admin'
  );
  const indexMap = new Map<string, FacultyRegistrationIndexEntry>(
    projection.entries.map((e) => [e.lookupHash, e])
  );
  const indexMeta: FacultyRegistrationIndexMeta = projection.meta;

  const indexAdapters = {
    readIndexEntry: async (hash: string) => indexMap.get(hash) ?? null,
    readIndexMeta: async () => indexMeta,
  };

  console.log('Running SRMCOP ExamSuite Faculty Self-Registration Identity Matching Tests (14 Scenarios)...');

  // ---------------------------------------------------------------------------
  // Scenario 1: Correct Faculty ID & matching email
  // ---------------------------------------------------------------------------
  await test('Scenario 1: Correct Faculty ID & matching email returns read-only Faculty Master details and permits registration', async () => {
    const direct = matchFacultyMasterIdentity({
      profiles: FIXTURE_PROFILES,
      enteredFacultyId: 'SRMCP101',
      enteredEmail: 'ananya.k@srmist.edu.in',
      mode: 'registration',
    });
    assert.equal(direct.ok, true);
    assert.equal(direct.outcome, 'matched_eligible');
    assert.equal(direct.confirmation?.fullName, 'Dr. Ananya Krishnan');
    assert.equal(direct.confirmation?.designation, 'Associate Professor');
    assert.equal(direct.confirmation?.department, 'Department of Pharmaceutics');
    assert.equal(direct.confirmation?.email, 'ananya.k@srmist.edu.in');

    const step1 = await verifyFacultyIdentityForRegistration(
      { facultyId: 'SRMCP101', email: 'ananya.k@srmist.edu.in' },
      indexAdapters
    );
    assert.equal(step1.ok, true);
    if (step1.ok) {
      assert.equal(step1.confirmation.facultyProfileId, 'fac_001');
      assert.equal(step1.confirmation.fullName, 'Dr. Ananya Krishnan');
      assert.equal(step1.confirmation.designation, 'Associate Professor');
      assert.equal(step1.confirmation.department, 'Department of Pharmaceutics');
    }

    let createdAuthEmail = '';
    let recordedStage = '';
    let verificationSent = false;
    let signedOut = false;

    const reg = await registerFacultyAccount(
      {
        facultyId: 'SRMCP101',
        email: 'ananya.k@srmist.edu.in',
        password: 'Password123',
        confirmPassword: 'Password123',
      },
      {
        ...indexAdapters,
        createAuthAccount: async (email) => {
          createdAuthEmail = email;
          return {
            user: { uid: 'uid_ananya_101', email, emailVerified: false } as FirebaseUser,
          };
        },
        recordAuthSignal: async ({ stage }) => {
          recordedStage = stage;
        },
        sendVerification: async () => {
          verificationSent = true;
        },
        signOutAuth: async () => {
          signedOut = true;
        },
      }
    );

    assert.equal(reg.ok, true);
    assert.equal(createdAuthEmail, 'ananya.k@srmist.edu.in');
    assert.equal(recordedStage, 'pending_verification');
    assert.equal(verificationSent, true);
    assert.equal(signedOut, true);
  });

  // ---------------------------------------------------------------------------
  // Scenario 2: Correct Faculty ID with incorrect email
  // ---------------------------------------------------------------------------
  await test('Scenario 2: Correct Faculty ID with incorrect email is blocked without creating Auth account', async () => {
    const direct = matchFacultyMasterIdentity({
      profiles: FIXTURE_PROFILES,
      enteredFacultyId: 'SRMCP101',
      enteredEmail: 'wrong.email@srmist.edu.in',
      mode: 'registration',
    });
    assert.equal(direct.ok, false);
    assert.equal(direct.outcome, 'id_email_mismatch');

    let authCreated = false;
    const reg = await registerFacultyAccount(
      {
        facultyId: 'SRMCP101',
        email: 'wrong.email@srmist.edu.in',
        password: 'Password123',
        confirmPassword: 'Password123',
      },
      {
        ...indexAdapters,
        createAuthAccount: async () => {
          authCreated = true;
          throw new Error('Should not create Auth account');
        },
      }
    );
    assert.equal(reg.ok, false);
    assert.equal(reg.code, 'identity_not_matched');
    assert.equal(authCreated, false);
  });

  // ---------------------------------------------------------------------------
  // Scenario 3: Incorrect Faculty ID with correct email
  // ---------------------------------------------------------------------------
  await test('Scenario 3: Incorrect Faculty ID with correct email is blocked in Phase 1 and Phase 2', async () => {
    const direct = matchFacultyMasterIdentity({
      profiles: FIXTURE_PROFILES,
      enteredFacultyId: 'SRMCP999',
      enteredEmail: 'ananya.k@srmist.edu.in',
      mode: 'registration',
    });
    assert.equal(direct.ok, false);
    assert.equal(direct.outcome, 'id_email_mismatch');

    const step1 = await verifyFacultyIdentityForRegistration(
      { facultyId: 'SRMCP999', email: 'ananya.k@srmist.edu.in' },
      indexAdapters
    );
    assert.equal(step1.ok, false);
    assert.equal(step1.code, 'identity_not_matched');

    const phase2 = evaluateFacultyProfileForSignIn({
      candidates: [FIXTURE_PROFILES[0]],
      enteredFacultyId: 'SRMCP999',
      firebaseUid: 'uid_ananya_101',
      verifiedEmail: 'ananya.k@srmist.edu.in',
    });
    assert.equal(phase2.outcome, 'faculty_id_mismatch');
  });

  // ---------------------------------------------------------------------------
  // Scenario 4: Faculty ID & email belonging to different records
  // ---------------------------------------------------------------------------
  await test('Scenario 4: Faculty ID from Record A with institutional email from Record B is rejected', async () => {
    const direct = matchFacultyMasterIdentity({
      profiles: FIXTURE_PROFILES,
      enteredFacultyId: 'SRMCP101', // Dr. Ananya
      enteredEmail: 'karthik.s@srmist.edu.in', // Dr. Karthik
      mode: 'registration',
    });
    assert.equal(direct.ok, false);
    assert.equal(direct.outcome, 'cross_record_mismatch');

    const step1 = await verifyFacultyIdentityForRegistration(
      { facultyId: 'SRMCP101', email: 'karthik.s@srmist.edu.in' },
      indexAdapters
    );
    assert.equal(step1.ok, false);
    assert.equal(step1.code, 'identity_not_matched');

    const phase2 = evaluateFacultyProfileForSignIn({
      candidates: [FIXTURE_PROFILES[0], FIXTURE_PROFILES[1]],
      enteredFacultyId: 'SRMCP101',
      firebaseUid: 'uid_karthik_102',
      verifiedEmail: 'karthik.s@srmist.edu.in',
    });
    assert.equal(phase2.outcome, 'faculty_id_mismatch');
  });

  // ---------------------------------------------------------------------------
  // Scenario 5: Email with uppercase letters or surrounding spaces (+ legacy record)
  // ---------------------------------------------------------------------------
  await test('Scenario 5: Uppercase/spaced email and legacy Faculty Master record normalize and match cleanly', async () => {
    const direct = matchFacultyMasterIdentity({
      profiles: FIXTURE_PROFILES,
      enteredFacultyId: '  srmcp105 ',
      enteredEmail: '   MEENAKSHI.S@SRMIST.EDU.IN  ',
      mode: 'registration',
    });
    assert.equal(direct.ok, true);
    assert.equal(direct.outcome, 'matched_eligible');
    assert.equal(direct.confirmation?.facultyProfileId, 'fac_legacy');
    assert.equal(direct.confirmation?.facultyCode, 'SRMCP105');
    assert.equal(direct.confirmation?.normalizedEmail, 'meenakshi.s@srmist.edu.in');

    const step1 = await verifyFacultyIdentityForRegistration(
      { facultyId: ' srmcp105 ', email: '  MEENAKSHI.S@SRMIST.EDU.IN ' },
      indexAdapters
    );
    assert.equal(step1.ok, true);
    if (step1.ok) {
      assert.equal(step1.confirmation.fullName, 'Dr. Meenakshi Sundaram');
      assert.equal(step1.confirmation.department, 'Department of Pharmaceutical Chemistry');
    }

    const phase2 = evaluateFacultyProfileForSignIn({
      candidates: [FIXTURE_PROFILES[2]],
      enteredFacultyId: 'srmcp105',
      firebaseUid: 'uid_meenakshi_105',
      verifiedEmail: '  Meenakshi.S@srmist.edu.in ',
    });
    assert.equal(phase2.outcome, 'ready_to_link');
    assert.equal(phase2.profile?.id, 'fac_legacy');
  });

  // ---------------------------------------------------------------------------
  // Scenario 6: Duplicate Faculty ID
  // ---------------------------------------------------------------------------
  await test('Scenario 6: Duplicate Faculty ID stops registration, refers to Admin, and never picks first match', async () => {
    const direct = matchFacultyMasterIdentity({
      profiles: FIXTURE_PROFILES,
      enteredFacultyId: 'SRMCP200',
      enteredEmail: 'ravi.shankar@srmist.edu.in',
      mode: 'registration',
    });
    assert.equal(direct.ok, false);
    assert.equal(direct.outcome, 'duplicate_faculty_id');
    assert.equal(direct.adminReferralRequired, true);
    assert.equal(direct.duplicateProfiles.length, 2);

    let authCreated = false;
    const reg = await registerFacultyAccount(
      {
        facultyId: 'SRMCP200',
        email: 'ravi.shankar@srmist.edu.in',
        password: 'Password123',
        confirmPassword: 'Password123',
      },
      {
        ...indexAdapters,
        createAuthAccount: async () => {
          authCreated = true;
          throw new Error('Should not create Auth account');
        },
      }
    );
    assert.equal(reg.ok, false);
    assert.equal(reg.code, 'duplicate_faculty_id');
    assert.equal(reg.adminReferralRequired, true);
    assert.equal(authCreated, false);
  });

  // ---------------------------------------------------------------------------
  // Scenario 7: Duplicate institutional email
  // ---------------------------------------------------------------------------
  await test('Scenario 7: Duplicate institutional email stops registration and Phase 2 linking, referring to Admin', async () => {
    const direct = matchFacultyMasterIdentity({
      profiles: FIXTURE_PROFILES,
      enteredFacultyId: 'SRMCP301',
      enteredEmail: 'shared.dept@srmist.edu.in',
      mode: 'registration',
    });
    assert.equal(direct.ok, false);
    assert.equal(direct.outcome, 'duplicate_email');
    assert.equal(direct.adminReferralRequired, true);

    const step1 = await verifyFacultyIdentityForRegistration(
      { facultyId: 'SRMCP301', email: 'shared.dept@srmist.edu.in' },
      indexAdapters
    );
    assert.equal(step1.ok, false);
    assert.equal(step1.code, 'duplicate_email');
    assert.equal(step1.adminReferralRequired, true);

    const phase2 = evaluateFacultyProfileForSignIn({
      candidates: [FIXTURE_PROFILES[5], FIXTURE_PROFILES[6]],
      enteredFacultyId: 'SRMCP301',
      firebaseUid: 'uid_suresh_301',
      verifiedEmail: 'shared.dept@srmist.edu.in',
    });
    assert.equal(phase2.outcome, 'duplicate_email');
  });

  // ---------------------------------------------------------------------------
  // Scenario 8: Inactive faculty
  // ---------------------------------------------------------------------------
  await test('Scenario 8: Inactive faculty profile is blocked in Phase 1 and Phase 2', async () => {
    const step1 = await verifyFacultyIdentityForRegistration(
      { facultyId: 'SRMCP401', email: 'vignesh.m@srmist.edu.in' },
      indexAdapters
    );
    assert.equal(step1.ok, false);
    assert.equal(step1.code, 'inactive_profile');
    assert.equal(step1.adminReferralRequired, true);

    const phase2 = evaluateFacultyProfileForSignIn({
      candidates: [FIXTURE_PROFILES[7]],
      enteredFacultyId: 'SRMCP401',
      firebaseUid: 'uid_vignesh_401',
      verifiedEmail: 'vignesh.m@srmist.edu.in',
    });
    assert.equal(phase2.outcome, 'inactive');
  });

  // ---------------------------------------------------------------------------
  // Scenario 9: Flagged faculty (requires_review)
  // ---------------------------------------------------------------------------
  await test('Scenario 9: Flagged faculty (requires_review) is blocked in Phase 1 and Phase 2', async () => {
    const step1 = await verifyFacultyIdentityForRegistration(
      { facultyId: 'SRMCP402', email: 'deepa.l@srmist.edu.in' },
      indexAdapters
    );
    assert.equal(step1.ok, false);
    assert.equal(step1.code, 'flagged_for_review');
    assert.equal(step1.adminReferralRequired, true);

    const phase2 = evaluateFacultyProfileForSignIn({
      candidates: [FIXTURE_PROFILES[8]],
      enteredFacultyId: 'SRMCP402',
      firebaseUid: 'uid_deepa_402',
      verifiedEmail: 'deepa.l@srmist.edu.in',
    });
    assert.equal(phase2.outcome, 'requires_review');
  });

  // ---------------------------------------------------------------------------
  // Scenario 10: Already registered faculty
  // ---------------------------------------------------------------------------
  await test('Scenario 10: Already registered faculty is blocked from duplicate registration with recovery option', async () => {
    const step1 = await verifyFacultyIdentityForRegistration(
      { facultyId: 'SRMCP501', email: 'senthil.k@srmist.edu.in' },
      indexAdapters
    );
    assert.equal(step1.ok, false);
    if (!step1.ok) {
      assert.equal(step1.code, 'already_registered');
      assert.equal(step1.canRecoverExistingAccount, true);
    }

    let authCreated = false;
    const reg = await registerFacultyAccount(
      {
        facultyId: 'SRMCP501',
        email: 'senthil.k@srmist.edu.in',
        password: 'Password123',
        confirmPassword: 'Password123',
      },
      {
        ...indexAdapters,
        createAuthAccount: async () => {
          authCreated = true;
          throw new Error('Should not create duplicate Auth account');
        },
      }
    );
    assert.equal(reg.ok, false);
    assert.equal(reg.code, 'already_registered');
    assert.equal(authCreated, false);
  });

  // ---------------------------------------------------------------------------
  // Scenario 11: Existing Auth account awaiting verification
  // ---------------------------------------------------------------------------
  await test('Scenario 11: Existing Auth account awaiting verification triggers recovery and shows Registration Pending Verification in Admin status', async () => {
    const reg = await registerFacultyAccount(
      {
        facultyId: 'SRMCP101',
        email: 'ananya.k@srmist.edu.in',
        password: 'Password123',
        confirmPassword: 'Password123',
      },
      {
        ...indexAdapters,
        createAuthAccount: async () => {
          throw { code: 'auth/email-already-in-use', message: 'Email already in use' };
        },
        signOutAuth: async () => undefined,
      }
    );
    assert.equal(reg.ok, false);
    assert.equal(reg.code, 'account_exists_or_incomplete');

    const pendingSignal: FacultyAuthSignal = {
      uid: 'uid_ananya_101',
      email: 'ananya.k@srmist.edu.in',
      facultyProfileId: 'fac_001',
      facultyCode: 'SRMCP101',
      emailVerified: false,
      stage: 'pending_verification',
      createdAt: '2026-03-01T08:00:00.000Z',
      updatedAt: '2026-03-01T08:00:00.000Z',
    };

    const status = classifyFacultyAccountStatuses(FIXTURE_PROFILES, [pendingSignal]);
    const row = status.rows.find((r) => r.profile.id === 'fac_001')!;
    assert.equal(row.activationStatus, 'pending_verification');
    assert.equal(row.verificationStatus, 'pending_verification');
    assert.ok(row.unlinkedAuthWarning?.includes('awaiting institutional email verification'));
  });

  // ---------------------------------------------------------------------------
  // Scenario 12: Verified Auth account awaiting linking
  // ---------------------------------------------------------------------------
  await test('Scenario 12: Verified Auth account awaiting linking is classified as Email Verified — Awaiting Link in Admin status and ready_to_link in Phase 2', async () => {
    const verifiedSignal: FacultyAuthSignal = {
      uid: 'uid_karthik_102',
      email: 'karthik.s@srmist.edu.in',
      facultyProfileId: 'fac_002',
      facultyCode: 'SRMCP102',
      emailVerified: true,
      stage: 'verified_awaiting_link',
      createdAt: '2026-03-01T08:00:00.000Z',
      updatedAt: '2026-03-01T08:05:00.000Z',
    };

    const status = classifyFacultyAccountStatuses(FIXTURE_PROFILES, [verifiedSignal]);
    const row = status.rows.find((r) => r.profile.id === 'fac_002')!;
    assert.equal(row.activationStatus, 'verified_awaiting_link');
    assert.equal(row.verificationStatus, 'verified');
    assert.equal(row.linkageStatus, 'awaiting_link');
    assert.ok(row.unlinkedAuthWarning?.includes('email is verified'));

    const phase2 = evaluateFacultyProfileForSignIn({
      candidates: [FIXTURE_PROFILES[1]],
      enteredFacultyId: 'SRMCP102',
      firebaseUid: 'uid_karthik_102',
      verifiedEmail: 'karthik.s@srmist.edu.in',
    });
    assert.equal(phase2.outcome, 'ready_to_link');
  });

  // ---------------------------------------------------------------------------
  // Scenario 13: Successful UID claim & atomic audit creation
  // ---------------------------------------------------------------------------
  await test('Scenario 13: Successful atomic 3-document UID claim, Faculty Master link, and audit event commit', async () => {
    const profile = FIXTURE_PROFILES[1]; // SRMCP102
    const bundle = buildAtomicFacultyLinkBundle({
      profile,
      firebaseUid: 'uid_karthik_102',
      verifiedEmail: 'karthik.s@srmist.edu.in',
      nowIso: '2026-03-01T08:10:00.000Z',
      auditId: 'faud_scenario_13',
    });

    const committed: AtomicFacultyLinkBundle[] = [];
    const exec = await executeAtomicFacultyLink(bundle, async (b) => {
      committed.push(b);
    });

    assert.equal(exec.ok, true);
    assert.equal(committed.length, 1);
    assert.equal(committed[0].profileId, 'fac_002');
    assert.equal(committed[0].profilePatch.authUid, 'uid_karthik_102');
    assert.equal(committed[0].profilePatch.accountStatus, 'active');
    assert.equal(committed[0].uidClaim.uid, 'uid_karthik_102');
    assert.equal(committed[0].uidClaim.facultyProfileId, 'fac_002');
    assert.equal(committed[0].uidClaim.auditId, 'faud_scenario_13');
    assert.equal(committed[0].auditEvent.action, 'self_registration_linked');
    assert.equal(committed[0].auditEvent.linkedUid, 'uid_karthik_102');

    // Verify Admin status transitions cleanly to Active once linked
    const updatedProfiles = FIXTURE_PROFILES.map((p) =>
      p.id === 'fac_002' ? bundle.updatedProfile : p
    );
    const linkedSignal: FacultyAuthSignal = {
      uid: 'uid_karthik_102',
      email: 'karthik.s@srmist.edu.in',
      facultyProfileId: 'fac_002',
      facultyCode: 'SRMCP102',
      emailVerified: true,
      stage: 'linked',
      createdAt: '2026-03-01T08:00:00.000Z',
      updatedAt: '2026-03-01T08:10:00.000Z',
    };
    const statusAfter = classifyFacultyAccountStatuses(updatedProfiles, [linkedSignal]);
    const rowAfter = statusAfter.rows.find((r) => r.profile.id === 'fac_002')!;
    assert.equal(rowAfter.activationStatus, 'active');
    assert.equal(rowAfter.linkageStatus, 'linked');
  });

  // ---------------------------------------------------------------------------
  // Scenario 14: Failed atomic linking followed by successful retry
  // ---------------------------------------------------------------------------
  await test('Scenario 14: Failed atomic linking leaves zero partial writes and succeeds cleanly on retry', async () => {
    const profile = FIXTURE_PROFILES[0]; // SRMCP101
    const dbProfiles = new Map<string, FacultyProfile>([[profile.id, { ...profile }]]);
    const dbClaims = new Map<string, FacultyUidClaim>();
    const dbAudits = new Map<string, unknown>();

    let attempt = 0;
    const atomicCommitWithFirstFailure = async (b: AtomicFacultyLinkBundle) => {
      attempt++;
      if (attempt === 1) {
        throw { code: 'unavailable', message: 'Transient Firestore unavailable' };
      }
      // Atomic 3-document write on retry
      dbProfiles.set(b.profileId, b.updatedProfile);
      dbClaims.set(b.uidClaim.uid, b.uidClaim);
      dbAudits.set(b.auditEvent.id, b.auditEvent);
    };

    const bundle1 = buildAtomicFacultyLinkBundle({
      profile: dbProfiles.get(profile.id)!,
      firebaseUid: 'uid_ananya_101',
      verifiedEmail: 'ananya.k@srmist.edu.in',
      auditId: 'faud_retry_attempt_1',
    });

    const firstTry = await executeAtomicFacultyLink(bundle1, atomicCommitWithFirstFailure);
    assert.equal(firstTry.ok, false);
    if (!firstTry.ok) {
      assert.equal(firstTry.code, 'network_error');
    }
    // Zero partial writes persisted after failed batch
    assert.equal(dbProfiles.get(profile.id)?.authUid, null);
    assert.equal(dbClaims.size, 0);
    assert.equal(dbAudits.size, 0);

    // Retry succeeds atomically
    const bundle2 = buildAtomicFacultyLinkBundle({
      profile: dbProfiles.get(profile.id)!,
      firebaseUid: 'uid_ananya_101',
      verifiedEmail: 'ananya.k@srmist.edu.in',
      auditId: 'faud_retry_attempt_2',
    });
    const retry = await executeAtomicFacultyLink(bundle2, atomicCommitWithFirstFailure);
    assert.equal(retry.ok, true);
    assert.equal(dbProfiles.get(profile.id)?.authUid, 'uid_ananya_101');
    assert.equal(dbClaims.get('uid_ananya_101')?.facultyProfileId, profile.id);
    assert.equal(dbAudits.has('faud_retry_attempt_2'), true);
  });

  // ---------------------------------------------------------------------------
  // Bonus Check: Read-only Admin Diagnostic Report & SHA-256 hash determinism
  // ---------------------------------------------------------------------------
  await test('Diagnostic Report accurately identifies duplicates, legacy format inconsistencies, and unlinked Auth accounts without modifying profiles', async () => {
    const hashA = await computeFacultyLookupHash(' srmcp105 ', '  MEENAKSHI.S@SRMIST.EDU.IN ');
    const hashB = await computeFacultyLookupHash('SRMCP105', 'meenakshi.s@srmist.edu.in');
    assert.equal(hashA, hashB);
    assert.equal(/^[0-9a-f]{64}$/.test(hashA), true);

    const report = buildFacultyMasterDiagnosticReport({
      profiles: FIXTURE_PROFILES,
      uidClaims: [],
      authSignals: [
        {
          uid: 'uid_ananya_101',
          email: 'ananya.k@srmist.edu.in',
          emailVerified: false,
          stage: 'pending_verification',
          createdAt: '2026-03-01T08:00:00.000Z',
          updatedAt: '2026-03-01T08:00:00.000Z',
        },
        {
          uid: 'uid_orphan_999',
          email: 'unknown.person@srmist.edu.in',
          emailVerified: true,
          stage: 'verified_awaiting_link',
          createdAt: '2026-03-01T08:00:00.000Z',
          updatedAt: '2026-03-01T08:00:00.000Z',
        },
      ],
    });

    assert.equal(report.hasIssues, true);
    assert.equal(report.duplicateFacultyIds.length, 1);
    assert.equal(report.duplicateFacultyIds[0].key, 'SRMCP200');
    assert.equal(report.duplicateEmails.length, 1);
    assert.equal(report.duplicateEmails[0].key, 'shared.dept@srmist.edu.in');
    assert.ok(report.inconsistentRecords.some((r) => r.profileId === 'fac_legacy'));
    assert.equal(report.unlinkedAuthAccounts.length, 2);
  });

  // ---------------------------------------------------------------------------
  // Scenario 15: Server read failures on {lookupHash} fail closed & block Auth
  // ---------------------------------------------------------------------------
  await test('Scenario 15: Server read failures on {lookupHash} (permission-denied, unavailable, network, unknown) fail closed and never create Auth account', async () => {
    const cases: Array<{
      label: string;
      err: { code: string; message: string };
      expectedCode: string;
      expectedOutcome: string;
    }> = [
      {
        label: 'permission-denied',
        err: { code: 'permission-denied', message: 'Missing or insufficient permissions.' },
        expectedCode: 'permission_denied',
        expectedOutcome: 'permission_denied',
      },
      {
        label: 'unavailable',
        err: { code: 'unavailable', message: 'Could not reach Cloud Firestore backend.' },
        expectedCode: 'unavailable',
        expectedOutcome: 'unavailable',
      },
      {
        label: 'network',
        err: { code: 'auth/network-request-failed', message: 'Network error failed to fetch' },
        expectedCode: 'network_error',
        expectedOutcome: 'network_error',
      },
      {
        label: 'internal/unknown',
        err: { code: 'internal', message: 'Internal Firestore server error' },
        expectedCode: 'firestore_error',
        expectedOutcome: 'firestore_error',
      },
    ];

    for (const c of cases) {
      let authCreated = false;
      const step1 = await verifyFacultyIdentityForRegistration(
        { facultyId: 'SRMCP101', email: 'ananya.k@srmist.edu.in' },
        {
          readIndexEntry: async () => {
            throw c.err;
          },
          readIndexMeta: async () => indexMeta,
        }
      );
      assert.equal(step1.ok, false, `Expected step1 failure for ${c.label}`);
      if (!step1.ok) {
        assert.equal(step1.code, c.expectedCode, `Code mismatch for ${c.label}`);
        assert.equal(step1.outcome, c.expectedOutcome, `Outcome mismatch for ${c.label}`);
      }

      const reg = await registerFacultyAccount(
        {
          facultyId: 'SRMCP101',
          email: 'ananya.k@srmist.edu.in',
          password: 'Password123',
          confirmPassword: 'Password123',
        },
        {
          readIndexEntry: async () => {
            throw c.err;
          },
          readIndexMeta: async () => indexMeta,
          createAuthAccount: async () => {
            authCreated = true;
            throw new Error('Auth creation must never run when server read fails');
          },
        }
      );
      assert.equal(reg.ok, false, `Expected register failure for ${c.label}`);
      assert.equal(reg.code, c.expectedCode, `Register code mismatch for ${c.label}`);
      assert.equal(authCreated, false, `Auth account must not be created on ${c.label}`);
    }
  });

  // ---------------------------------------------------------------------------
  // Scenario 16: Server read failures on _meta fail closed (never index_not_initialized)
  // ---------------------------------------------------------------------------
  await test('Scenario 16: Server read failures on _meta return accurate server error instead of index_not_initialized', async () => {
    const metaFailureCases = [
      { err: { code: 'permission-denied', message: 'Permission denied on _meta' }, expected: 'permission_denied' },
      { err: { code: 'unavailable', message: 'Client is offline' }, expected: 'unavailable' },
      { err: { code: 'auth/network-request-failed', message: 'Network disconnected' }, expected: 'network_error' },
      { err: { code: 'resource-exhausted', message: 'Quota exceeded' }, expected: 'firestore_error' },
    ];

    for (const c of metaFailureCases) {
      let authCreated = false;
      const step1 = await verifyFacultyIdentityForRegistration(
        { facultyId: 'SRMCP999', email: 'absent@srmist.edu.in' },
        {
          readIndexEntry: async () => null, // server confirmed hash doc absent
          readIndexMeta: async () => {
            throw c.err;
          },
        }
      );
      assert.equal(step1.ok, false);
      if (!step1.ok) {
        assert.notEqual(step1.code, 'index_not_initialized');
        assert.equal(step1.code, c.expected);
      }

      const reg = await registerFacultyAccount(
        {
          facultyId: 'SRMCP999',
          email: 'absent@srmist.edu.in',
          password: 'Password123',
          confirmPassword: 'Password123',
        },
        {
          readIndexEntry: async () => null,
          readIndexMeta: async () => {
            throw c.err;
          },
          createAuthAccount: async () => {
            authCreated = true;
            throw new Error('Auth must never be created when _meta read fails');
          },
        }
      );
      assert.equal(reg.ok, false);
      assert.equal(reg.code, c.expected);
      assert.equal(authCreated, false);
    }
  });

  // ---------------------------------------------------------------------------
  // Scenario 17: Stale cache availability NEVER authorizes Firebase Auth creation
  // ---------------------------------------------------------------------------
  await test('Scenario 17: Stale local cache never authorizes registration when server read fails; auth.ts has zero getDoc cache fallback', async () => {
    // Source-level invariant check on verifyFacultyIdentityForRegistration in src/services/auth.ts
    const authSource = fs.readFileSync(path.resolve('src/services/auth.ts'), 'utf8');
    const fnStart = authSource.indexOf('export async function verifyFacultyIdentityForRegistration(');
    const fnEnd = authSource.indexOf('async function recordFacultyAuthSignal(', fnStart);
    assert.ok(fnStart > 0 && fnEnd > fnStart, 'Could not locate verifyFacultyIdentityForRegistration in auth.ts');
    const verifyFnSource = authSource.slice(fnStart, fnEnd);
    assert.ok(
      verifyFnSource.includes('getDocFromServer('),
      'verifyFacultyIdentityForRegistration must call getDocFromServer'
    );
    assert.equal(
      /\bgetDoc\s*\(/.test(verifyFnSource),
      false,
      'verifyFacultyIdentityForRegistration must NOT contain any getDoc() cache fallback'
    );

    // Runtime check: even if a local cache holds an eligible record, server unavailability blocks Auth creation
    const hash = await computeFacultyLookupHash('SRMCP101', 'ananya.k@srmist.edu.in');
    const staleLocalCache = new Map<string, FacultyRegistrationIndexEntry>([
      [hash, indexMap.get(hash)!],
    ]);
    assert.ok(staleLocalCache.has(hash));

    let authCreated = false;
    const reg = await registerFacultyAccount(
      {
        facultyId: 'SRMCP101',
        email: 'ananya.k@srmist.edu.in',
        password: 'Password123',
        confirmPassword: 'Password123',
      },
      {
        // Strictly server-only read throws unavailable even though staleLocalCache has an eligible record
        readIndexEntry: async () => {
          throw { code: 'unavailable', message: 'Failed to get document from server because client is offline.' };
        },
        readIndexMeta: async () => indexMeta,
        createAuthAccount: async () => {
          authCreated = true;
          throw new Error('Stale cache must never authorize Auth account creation');
        },
      }
    );
    assert.equal(reg.ok, false);
    assert.equal(reg.code, 'unavailable');
    assert.equal(authCreated, false);
  });

  // ---------------------------------------------------------------------------
  // Scenario 18: Genuinely absent {lookupHash} vs genuinely missing/uninitialized _meta
  // ---------------------------------------------------------------------------
  await test('Scenario 18: Distinguishes genuinely absent {lookupHash} (identity_not_matched) from missing/uninitialized _meta (index_not_initialized)', async () => {
    const missingWithInitializedMeta = await verifyFacultyIdentityForRegistration(
      { facultyId: 'SRMCP999', email: 'unknown@srmist.edu.in' },
      {
        readIndexEntry: async () => null,
        readIndexMeta: async () => indexMeta,
      }
    );
    assert.equal(missingWithInitializedMeta.ok, false);
    if (!missingWithInitializedMeta.ok) {
      assert.equal(missingWithInitializedMeta.code, 'identity_not_matched');
      assert.equal(missingWithInitializedMeta.outcome, 'not_matched');
    }

    const missingWithAbsentMeta = await verifyFacultyIdentityForRegistration(
      { facultyId: 'SRMCP999', email: 'unknown@srmist.edu.in' },
      {
        readIndexEntry: async () => null,
        readIndexMeta: async () => null,
      }
    );
    assert.equal(missingWithAbsentMeta.ok, false);
    if (!missingWithAbsentMeta.ok) {
      assert.equal(missingWithAbsentMeta.code, 'index_not_initialized');
      assert.equal(missingWithAbsentMeta.outcome, 'index_not_initialized');
    }

    const missingWithUninitializedMeta = await verifyFacultyIdentityForRegistration(
      { facultyId: 'SRMCP999', email: 'unknown@srmist.edu.in' },
      {
        readIndexEntry: async () => null,
        readIndexMeta: async () => ({ ...indexMeta, initialized: false }),
      }
    );
    assert.equal(missingWithUninitializedMeta.ok, false);
    if (!missingWithUninitializedMeta.ok) {
      assert.equal(missingWithUninitializedMeta.code, 'index_not_initialized');
    }
  });

  // ---------------------------------------------------------------------------
  // Scenario 19: Deterministic paginated Auth Signal retrieval + cross-page deduplication
  // ---------------------------------------------------------------------------
  await test('Scenario 19: Paginated fetchAllFacultyAuthSignals traverses multiple pages deterministically and deduplicates across pages', async () => {
    const mkSig = (uid: string, stage: FacultyAuthSignal['stage']): FacultyAuthSignal => ({
      uid,
      email: `${uid}@srmist.edu.in`,
      emailVerified: stage !== 'pending_verification',
      stage,
      createdAt: '2026-03-01T08:00:00.000Z',
      updatedAt: '2026-03-01T08:05:00.000Z',
    });

    const pages: Record<string, { items: Array<{ id: string; data: FacultyAuthSignal }>; nextCursor: string | null }> = {
      START: {
        items: [
          { id: 'uid_01', data: mkSig('uid_01', 'pending_verification') },
          { id: 'uid_02', data: mkSig('uid_02', 'verified_awaiting_link') },
        ],
        nextCursor: 'cursor_p1',
      },
      cursor_p1: {
        items: [
          // Intentional overlap on uid_02 with updated stage to verify cross-page deduplication
          { id: 'uid_02', data: mkSig('uid_02', 'linked') },
          { id: 'uid_03', data: mkSig('uid_03', 'pending_verification') },
        ],
        nextCursor: 'cursor_p2',
      },
      cursor_p2: {
        items: [{ id: 'uid_04', data: mkSig('uid_04', 'verified_awaiting_link') }],
        nextCursor: null,
      },
    };

    const cursorsSeen: Array<string | null> = [];
    const result = await fetchAllFacultyAuthSignals<string>({
      pageSize: 2,
      fetchPage: async (cursor) => {
        cursorsSeen.push(cursor);
        return pages[cursor ?? 'START'];
      },
    });

    assert.equal(result.complete, true);
    assert.equal(result.error, null);
    assert.equal(result.pagesFetched, 3);
    assert.equal(result.signals.length, 4);
    assert.equal(result.totalFetched, 4);
    assert.deepEqual(cursorsSeen, [null, 'cursor_p1', 'cursor_p2']);
    assert.equal(result.signals.find((s) => s.uid === 'uid_02')?.stage, 'linked');
  });

  // ---------------------------------------------------------------------------
  // Scenario 20: Incomplete Auth Signal pagination reports failure explicitly
  // ---------------------------------------------------------------------------
  await test('Scenario 20: Incomplete Auth Signal pagination returns complete=false with explicit error on mid-pagination failure or safety cap', async () => {
    const mkSig = (uid: string): FacultyAuthSignal => ({
      uid,
      email: `${uid}@srmist.edu.in`,
      emailVerified: false,
      stage: 'pending_verification',
      createdAt: '2026-03-01T08:00:00.000Z',
      updatedAt: '2026-03-01T08:00:00.000Z',
    });

    const midFail = await fetchAllFacultyAuthSignals<string>({
      pageSize: 2,
      fetchPage: async (cursor) => {
        if (cursor === null) {
          return {
            items: [
              { id: 'uid_a', data: mkSig('uid_a') },
              { id: 'uid_b', data: mkSig('uid_b') },
            ],
            nextCursor: 'cursor_2',
          };
        }
        throw new Error('Firestore unavailable while fetching page 2 of /facultyAuthSignals');
      },
    });

    assert.equal(midFail.complete, false);
    assert.equal(midFail.pagesFetched, 1);
    assert.equal(midFail.signals.length, 2);
    assert.ok(midFail.error?.includes('page 2'));

    // Also test safety maxPages cap truncation -> complete: false
    const capped = await fetchAllFacultyAuthSignals<number>({
      pageSize: 1,
      maxPages: 2,
      fetchPage: async (cursor) => {
        const next = (cursor ?? 0) + 1;
        return {
          items: [{ id: `uid_${next}`, data: mkSig(`uid_${next}`) }],
          nextCursor: next,
        };
      },
    });
    assert.equal(capped.complete, false);
    assert.equal(capped.pagesFetched, 2);
    assert.ok(capped.error?.includes('safety limit'));
  });

  // ---------------------------------------------------------------------------
  // Scenario 21: Pre-Confirmation Registration Index Sync Preview metrics
  // ---------------------------------------------------------------------------
  await test('Scenario 21: Registration Index Sync Preview calculates exact counts for profiles, unique entries, duplicate IDs, duplicate emails, ambiguous entries, and stale docs without altering Faculty Master profiles', async () => {
    const invalidProfile = makeProfile({
      id: 'fac_invalid',
      facultyCode: 'SRMCP990',
      fullName: 'Dr. Missing Email',
      email: '',
      normalizedEmail: null,
    });
    const profilesWithInvalid = [...FIXTURE_PROFILES, invalidProfile];
    const snapshotBefore = JSON.stringify(profilesWithInvalid);

    const existingValidHash = await computeFacultyLookupHash('SRMCP101', 'ananya.k@srmist.edu.in');
    const existingLegacyHash = await computeFacultyLookupHash('SRMCP105', 'meenakshi.s@srmist.edu.in');
    const staleHash1 = 'a'.repeat(64);
    const staleHash2 = 'b'.repeat(64);

    const preview = await buildFacultyRegistrationIndexSyncPreview({
      profiles: profilesWithInvalid,
      existingIndexDocIds: [existingValidHash, existingLegacyHash, staleHash1, staleHash2, '_meta'],
      updatedBy: 'Sessional Committee – Admin',
      nowIso: '2026-03-10T10:00:00.000Z',
    });

    // Faculty Master records must never be mutated
    assert.equal(JSON.stringify(profilesWithInvalid), snapshotBefore);

    // 10 fixture profiles + 1 invalid = 11 total; 10 indexable, 1 skipped
    assert.equal(preview.totalProfilesToIndex, 11);
    assert.equal(preview.indexableProfileCount, 10);
    assert.equal(preview.skippedInvalidProfileCount, 1);

    // 10 unique (facultyId, email) pairs: 2 already exist (update), 8 new (create)
    assert.equal(preview.uniqueLookupEntriesCount, 10);
    assert.equal(preview.entriesToUpdateCount, 2);
    assert.equal(preview.entriesToCreateCount, 8);

    // Duplicate Faculty ID: fac_dup_id_a & fac_dup_id_b (2 records in 1 group)
    assert.equal(preview.duplicateFacultyIdRecordCount, 2);
    assert.equal(preview.duplicateFacultyIdGroupCount, 1);

    // Duplicate institutional email: fac_dup_email_a & fac_dup_email_b (2 records in 1 group)
    assert.equal(preview.duplicateEmailRecordCount, 2);
    assert.equal(preview.duplicateEmailGroupCount, 1);

    // Ambiguous entries: the 2 duplicate-ID entries + 2 duplicate-email entries = 4
    assert.equal(preview.ambiguousEntryCount, 4);

    // Stale index docs: staleHash1 & staleHash2 (_meta is excluded)
    assert.equal(preview.staleIndexDocCount, 2);
    assert.deepEqual(preview.staleIndexDocIds, [staleHash1, staleHash2]);
  });

  // ---------------------------------------------------------------------------
  // Scenario 22: Same Firestore document appearing twice in input is deduplicated
  // ---------------------------------------------------------------------------
  await test('Scenario 22: Same Firestore document appearing twice in input is deduplicated by doc ID with zero false duplicates', async () => {
    const docA1 = makeProfile({
      id: 'fac_same_doc_1',
      facultyCode: 'SRMCP601',
      fullName: 'Dr. Kavitha Raman',
      email: 'kavitha.r@srmist.edu.in',
      updatedAt: '2026-03-01T08:00:00.000Z',
    });
    const docA2 = {
      ...docA1,
      updatedAt: '2026-03-02T09:00:00.000Z',
    };

    const dedup = deduplicateFacultyProfilesByDocumentId([docA1, docA2]);
    assert.equal(dedup.rawInputCount, 2);
    assert.equal(dedup.uniqueDocumentCount, 1);
    assert.equal(dedup.repeatedInputCount, 1);
    assert.deepEqual(dedup.repeatedDocumentIds, ['fac_same_doc_1']);
    assert.equal(dedup.uniqueProfiles[0].updatedAt, '2026-03-02T09:00:00.000Z');

    const report = buildFacultyMasterDiagnosticReport({ profiles: [docA1, docA2] });
    assert.equal(report.rawInputCount, 2);
    assert.equal(report.totalProfiles, 1);
    assert.equal(report.repeatedInputCount, 1);
    assert.equal(report.duplicateFacultyIds.length, 0);
    assert.equal(report.duplicateEmails.length, 0);
    assert.equal(report.duplicateFacultyIdRecordCount, 0);
    assert.equal(report.duplicateEmailRecordCount, 0);

    const preview = await buildFacultyRegistrationIndexSyncPreview({
      profiles: [docA1, docA2],
      existingIndexDocIds: [],
      updatedBy: 'Admin',
    });
    assert.equal(preview.rawInputCount, 2);
    assert.equal(preview.repeatedInputCount, 1);
    assert.equal(preview.totalProfilesToIndex, 1);
    assert.equal(preview.uniqueLookupEntriesCount, 1);
    assert.equal(preview.duplicateFacultyIdGroupCount, 0);
    assert.equal(preview.duplicateFacultyIdRecordCount, 0);
    assert.equal(preview.duplicateEmailGroupCount, 0);
    assert.equal(preview.duplicateEmailRecordCount, 0);
    assert.equal(preview.ambiguousEntryCount, 0);

    const status = classifyFacultyAccountStatuses([docA1, docA2]);
    assert.equal(status.rows.length, 1);
    assert.equal(status.rows[0].hasConflict, false);
  });

  // ---------------------------------------------------------------------------
  // Scenario 23: Two distinct documents with the same Faculty ID (different emails)
  // ---------------------------------------------------------------------------
  await test('Scenario 23: Two distinct Firestore documents with the same Faculty ID report 1 duplicate ID group (with doc IDs) and 0 duplicate email groups', async () => {
    const doc1 = makeProfile({
      id: 'fac_doc_id_dup_1',
      facultyCode: 'SRMCP701',
      fullName: 'Dr. Aravind Swamy',
      email: 'aravind.s@srmist.edu.in',
    });
    const doc2 = makeProfile({
      id: 'fac_doc_id_dup_2',
      facultyCode: 'SRMCP701',
      fullName: 'Dr. Bhuvaneswari K',
      email: 'bhuvaneswari.k@srmist.edu.in',
    });

    const report = buildFacultyMasterDiagnosticReport({ profiles: [doc1, doc2] });
    assert.equal(report.totalProfiles, 2);
    assert.equal(report.repeatedInputCount, 0);
    assert.equal(report.duplicateFacultyIds.length, 1);
    assert.equal(report.duplicateFacultyIdRecordCount, 2);
    assert.deepEqual(
      report.duplicateFacultyIds[0].profiles.map((p) => p.id).sort(),
      ['fac_doc_id_dup_1', 'fac_doc_id_dup_2']
    );
    assert.equal(report.duplicateEmails.length, 0);
    assert.equal(report.duplicateEmailRecordCount, 0);

    const preview = await buildFacultyRegistrationIndexSyncPreview({
      profiles: [doc1, doc2],
      existingIndexDocIds: [],
      updatedBy: 'Admin',
    });
    assert.equal(preview.duplicateFacultyIdGroupCount, 1);
    assert.equal(preview.duplicateFacultyIdRecordCount, 2);
    assert.equal(preview.duplicateEmailGroupCount, 0);
    assert.equal(preview.duplicateEmailRecordCount, 0);
    assert.equal(preview.ambiguousEntryCount, 2);
  });

  // ---------------------------------------------------------------------------
  // Scenario 24: Two distinct documents with the same institutional email (different Faculty IDs)
  // ---------------------------------------------------------------------------
  await test('Scenario 24: Two distinct Firestore documents with the same email report 0 duplicate ID groups and 1 duplicate email group (with doc IDs)', async () => {
    const doc1 = makeProfile({
      id: 'fac_doc_email_dup_1',
      facultyCode: 'SRMCP711',
      fullName: 'Dr. Chandrasekar V',
      email: 'shared.pharmacy@srmist.edu.in',
    });
    const doc2 = makeProfile({
      id: 'fac_doc_email_dup_2',
      facultyCode: 'SRMCP712',
      fullName: 'Dr. Divya Bharathi',
      email: 'shared.pharmacy@srmist.edu.in',
    });

    const report = buildFacultyMasterDiagnosticReport({ profiles: [doc1, doc2] });
    assert.equal(report.totalProfiles, 2);
    assert.equal(report.repeatedInputCount, 0);
    assert.equal(report.duplicateFacultyIds.length, 0);
    assert.equal(report.duplicateEmails.length, 1);
    assert.equal(report.duplicateEmailRecordCount, 2);
    assert.deepEqual(
      report.duplicateEmails[0].profiles.map((p) => p.id).sort(),
      ['fac_doc_email_dup_1', 'fac_doc_email_dup_2']
    );

    const preview = await buildFacultyRegistrationIndexSyncPreview({
      profiles: [doc1, doc2],
      existingIndexDocIds: [],
      updatedBy: 'Admin',
    });
    assert.equal(preview.duplicateFacultyIdGroupCount, 0);
    assert.equal(preview.duplicateEmailGroupCount, 1);
    assert.equal(preview.duplicateEmailRecordCount, 2);
    assert.equal(preview.ambiguousEntryCount, 2);
  });

  // ---------------------------------------------------------------------------
  // Scenario 25: Two distinct documents with BOTH Faculty ID and email duplicated
  // ---------------------------------------------------------------------------
  await test('Scenario 25: Two distinct Firestore documents duplicating both Faculty ID and email are both preserved and flagged in both groups', async () => {
    const doc1 = makeProfile({
      id: 'fac_both_dup_1',
      facultyCode: 'SRMCP720',
      fullName: 'Dr. Elangovan R',
      email: 'elangovan.r@srmist.edu.in',
    });
    const doc2 = makeProfile({
      id: 'fac_both_dup_2',
      facultyCode: 'SRMCP720',
      fullName: 'Dr. Elangovan R',
      email: 'elangovan.r@srmist.edu.in',
    });

    const report = buildFacultyMasterDiagnosticReport({ profiles: [doc1, doc2] });
    assert.equal(report.totalProfiles, 2);
    assert.equal(report.repeatedInputCount, 0);
    assert.equal(report.duplicateFacultyIds.length, 1);
    assert.equal(report.duplicateFacultyIdRecordCount, 2);
    assert.equal(report.duplicateEmails.length, 1);
    assert.equal(report.duplicateEmailRecordCount, 2);
    assert.deepEqual(
      report.duplicateFacultyIds[0].profiles.map((p) => p.id).sort(),
      ['fac_both_dup_1', 'fac_both_dup_2']
    );
    assert.deepEqual(
      report.duplicateEmails[0].profiles.map((p) => p.id).sort(),
      ['fac_both_dup_1', 'fac_both_dup_2']
    );

    const preview = await buildFacultyRegistrationIndexSyncPreview({
      profiles: [doc1, doc2],
      existingIndexDocIds: [],
      updatedBy: 'Admin',
    });
    assert.equal(preview.totalProfilesToIndex, 2);
    assert.equal(preview.uniqueLookupEntriesCount, 1);
    assert.equal(preview.duplicateFacultyIdGroupCount, 1);
    assert.equal(preview.duplicateEmailGroupCount, 1);
    assert.equal(preview.ambiguousEntryCount, 1);
    assert.equal(preview.entries[0].ambiguous, true);
    assert.equal(preview.entries[0].facultyProfileId, null);
  });

  // ---------------------------------------------------------------------------
  // Scenario 26: Different document IDs with identical names and emails (different Faculty IDs)
  // ---------------------------------------------------------------------------
  await test('Scenario 26: Different document IDs with identical names and emails are never merged by name/email and are flagged as duplicate email', async () => {
    const doc1 = makeProfile({
      id: 'fac_name_email_1',
      facultyCode: 'SRMCP731',
      fullName: 'Dr. Ganesh Murthy',
      email: 'ganesh.m@srmist.edu.in',
    });
    const doc2 = makeProfile({
      id: 'fac_name_email_2',
      facultyCode: 'SRMCP732',
      fullName: 'Dr. Ganesh Murthy',
      email: 'ganesh.m@srmist.edu.in',
    });

    const dedup = deduplicateFacultyProfilesByDocumentId([doc1, doc2]);
    assert.equal(dedup.uniqueDocumentCount, 2);
    assert.equal(dedup.repeatedInputCount, 0);

    const report = buildFacultyMasterDiagnosticReport({ profiles: [doc1, doc2] });
    assert.equal(report.totalProfiles, 2);
    assert.equal(report.duplicateFacultyIds.length, 0);
    assert.equal(report.duplicateEmails.length, 1);
    assert.deepEqual(
      report.duplicateEmails[0].profiles.map((p) => p.id).sort(),
      ['fac_name_email_1', 'fac_name_email_2']
    );
  });

  // ---------------------------------------------------------------------------
  // Scenario 27: Case and whitespace differences in Faculty IDs and emails
  // ---------------------------------------------------------------------------
  await test('Scenario 27: Case and whitespace variations normalize accurately across distinct documents vs same document ID', async () => {
    const doc1 = makeProfile({
      id: 'fac_case_1',
      facultyCode: '  srmcp740 ',
      fullName: 'Dr. Harini S',
      email: '  Harini.S@SRMIST.EDU.IN ',
      normalizedEmail: null,
    });
    const doc1RepeatedWithCanonical = makeProfile({
      id: 'fac_case_1',
      facultyCode: 'SRMCP740',
      fullName: 'Dr. Harini S',
      email: 'harini.s@srmist.edu.in',
      normalizedEmail: 'harini.s@srmist.edu.in',
    });
    const doc2DistinctCaseVariant = makeProfile({
      id: 'fac_case_2',
      facultyCode: 'SRMCP740',
      fullName: 'Dr. Harini Subramanian',
      email: 'harini.s@srmist.edu.in',
    });

    // Same document ID with whitespace/case variation -> 0 genuine duplicates, 1 repeated removed
    const sameDocReport = buildFacultyMasterDiagnosticReport({
      profiles: [doc1, doc1RepeatedWithCanonical],
    });
    assert.equal(sameDocReport.totalProfiles, 1);
    assert.equal(sameDocReport.repeatedInputCount, 1);
    assert.equal(sameDocReport.duplicateFacultyIds.length, 0);
    assert.equal(sameDocReport.duplicateEmails.length, 0);

    // Distinct document IDs with whitespace/case variation -> genuine duplicates detected in both groups
    const distinctDocReport = buildFacultyMasterDiagnosticReport({
      profiles: [doc1, doc2DistinctCaseVariant],
    });
    assert.equal(distinctDocReport.totalProfiles, 2);
    assert.equal(distinctDocReport.repeatedInputCount, 0);
    assert.equal(distinctDocReport.duplicateFacultyIds.length, 1);
    assert.equal(distinctDocReport.duplicateEmails.length, 1);
    assert.deepEqual(
      distinctDocReport.duplicateFacultyIds[0].profiles.map((p) => p.id).sort(),
      ['fac_case_1', 'fac_case_2']
    );
  });

  // ---------------------------------------------------------------------------
  // Scenario 28: Repeated entries across pagination boundaries in server fetcher
  // ---------------------------------------------------------------------------
  await test('Scenario 28: fetchAllFacultyProfilesFromServer deduplicates repeated doc IDs across pagination boundaries while preserving distinct docs and canonical doc.id', async () => {
    const p1 = makeProfile({
      id: 'stale_internal_id_should_be_overridden',
      facultyCode: 'SRMCP801',
      fullName: 'Dr. Indumathi P',
      email: 'indumathi.p@srmist.edu.in',
    });
    const p2 = makeProfile({
      id: 'fac_page_02',
      facultyCode: 'SRMCP802',
      fullName: 'Dr. Jayanthi M',
      email: 'jayanthi.m@srmist.edu.in',
    });
    const p3DistinctDuplicateEmail = makeProfile({
      id: 'fac_page_03',
      facultyCode: 'SRMCP803',
      fullName: 'Dr. Kalpana V',
      email: 'jayanthi.m@srmist.edu.in',
    });

    const pages: Record<
      string,
      { items: Array<{ docId: string; data: FacultyProfile }>; nextCursor: string | null }
    > = {
      START: {
        items: [
          { docId: 'fac_page_01', data: p1 },
          { docId: 'fac_page_02', data: p2 },
        ],
        nextCursor: 'c1',
      },
      c1: {
        items: [
          // Repeated boundary document fac_page_02 + distinct document fac_page_03
          { docId: 'fac_page_02', data: p2 },
          { docId: 'fac_page_03', data: p3DistinctDuplicateEmail },
        ],
        nextCursor: 'c2',
      },
      c2: {
        items: [],
        nextCursor: null,
      },
    };

    const result = await fetchAllFacultyProfilesFromServer<string>({
      pageSize: 2,
      fetchPage: async (cursor) => pages[cursor ?? 'START'],
    });

    assert.equal(result.complete, true);
    assert.equal(result.pagesFetched, 3);
    assert.equal(result.rawInputCount, 4);
    assert.equal(result.uniqueDocumentCount, 3);
    assert.equal(result.repeatedInputCount, 1);
    assert.deepEqual(result.repeatedDocumentIds, ['fac_page_02']);
    // Canonical Firestore docId overrides stale internal data.id
    assert.ok(result.profiles.some((p) => p.id === 'fac_page_01'));
    assert.equal(
      result.profiles.some((p) => p.id === 'stale_internal_id_should_be_overridden'),
      false
    );

    const report = buildFacultyMasterDiagnosticReport({ profiles: result.profiles });
    assert.equal(report.totalProfiles, 3);
    assert.equal(report.duplicateFacultyIds.length, 0);
    assert.equal(report.duplicateEmails.length, 1);
    assert.deepEqual(
      report.duplicateEmails[0].profiles.map((p) => p.id).sort(),
      ['fac_page_02', 'fac_page_03']
    );
  });

  // ---------------------------------------------------------------------------
  // Scenario 29: 47-record dataset with zero genuine duplicates (clean & repeated-twice input)
  // ---------------------------------------------------------------------------
  await test('Scenario 29: Clean 47-record Faculty Master dataset (and repeated-twice input with same doc IDs) reports 47 unique records and 0 genuine duplicates', async () => {
    const clean47: FacultyProfile[] = Array.from({ length: 47 }, (_, idx) => {
      const num = String(idx + 1).padStart(3, '0');
      return makeProfile({
        id: `fac_srmcop_${num}`,
        facultyCode: `SRMCP${num}`,
        fullName: `Dr. Faculty Member ${num}`,
        email: `faculty.${num}@srmist.edu.in`,
      });
    });

    // 1. Clean 47-record input
    const cleanReport = buildFacultyMasterDiagnosticReport({ profiles: clean47 });
    assert.equal(cleanReport.rawInputCount, 47);
    assert.equal(cleanReport.totalProfiles, 47);
    assert.equal(cleanReport.repeatedInputCount, 0);
    assert.equal(cleanReport.duplicateFacultyIds.length, 0);
    assert.equal(cleanReport.duplicateEmails.length, 0);
    assert.equal(cleanReport.hasIssues, false);

    // 2. Repeated-twice input (94 entries, same 47 Firestore document IDs repeated twice)
    const repeated94 = [...clean47, ...clean47.map((p) => ({ ...p }))];
    const dedupReport = buildFacultyMasterDiagnosticReport({ profiles: repeated94 });
    assert.equal(dedupReport.rawInputCount, 94);
    assert.equal(dedupReport.totalProfiles, 47);
    assert.equal(dedupReport.repeatedInputCount, 47);
    assert.equal(dedupReport.duplicateFacultyIds.length, 0);
    assert.equal(dedupReport.duplicateEmails.length, 0);
    assert.equal(dedupReport.hasIssues, false);

    const dedupPreview = await buildFacultyRegistrationIndexSyncPreview({
      profiles: repeated94,
      existingIndexDocIds: [],
      updatedBy: 'Sessional Committee – Admin',
    });
    assert.equal(dedupPreview.rawInputCount, 94);
    assert.equal(dedupPreview.repeatedInputCount, 47);
    assert.equal(dedupPreview.totalProfilesToIndex, 47);
    assert.equal(dedupPreview.uniqueLookupEntriesCount, 47);
    assert.equal(dedupPreview.duplicateFacultyIdGroupCount, 0);
    assert.equal(dedupPreview.duplicateFacultyIdRecordCount, 0);
    assert.equal(dedupPreview.duplicateEmailGroupCount, 0);
    assert.equal(dedupPreview.duplicateEmailRecordCount, 0);
    assert.equal(dedupPreview.ambiguousEntryCount, 0);
  });

  console.log(`\nAll ${passed} Faculty Self-Registration Identity Matching tests passed!`);
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
