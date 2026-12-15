/**
 * Security Rules Specification & Test Cases for SRMCOP ExamSuite.
 * Documents verifiable RBAC, ownership isolation, submission locking, and schema invariants
 * enforced in /firestore.rules.
 */

export interface SecurityRuleTestCase {
  id: string;
  actor:
    | 'anonymous'
    | 'unverifiedAdmin'
    | 'facultyA'
    | 'facultyB'
    | 'admin'
    | 'adminMixedCase';
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  expected: 'ALLOW' | 'DENY';
  rationale: string;
}

export const SECURITY_RULE_TEST_MATRIX: readonly SecurityRuleTestCase[] = [
  {
    id: 'SR-01',
    actor: 'anonymous',
    operation: 'list',
    path: '/questions',
    expected: 'DENY',
    rationale: 'Unauthenticated users must never read departmental Question Bank records.',
  },
  {
    id: 'SR-02',
    actor: 'facultyA',
    operation: 'create',
    path: '/questions/q_valid_1',
    expected: 'ALLOW',
    rationale: 'Authenticated faculty can add a validated question bound to their own createdByUid.',
  },
  {
    id: 'SR-03',
    actor: 'facultyB',
    operation: 'update',
    path: '/questions/q_owned_by_A',
    expected: 'DENY',
    rationale: 'Faculty B cannot edit text or overwrite authorship of Faculty A question.',
  },
  {
    id: 'SR-04',
    actor: 'facultyB',
    operation: 'get',
    path: '/drafts/draft_owned_by_A',
    expected: 'DENY',
    rationale: 'Faculty drafts are strictly private to their owner and Admin.',
  },
  {
    id: 'SR-05',
    actor: 'facultyA',
    operation: 'update',
    path: '/drafts/draft_submitted_A',
    expected: 'DENY',
    rationale: 'Submitted drafts are locked until Sessional Committee Admin reopens them.',
  },
  {
    id: 'SR-06',
    actor: 'admin',
    operation: 'update',
    path: '/drafts/draft_submitted_A',
    expected: 'ALLOW',
    rationale: 'Sessional Committee Admin can transition a submitted draft to reopened.',
  },
  {
    id: 'SR-07',
    actor: 'facultyA',
    operation: 'update',
    path: '/submissions/sub_v1_A',
    expected: 'DENY',
    rationale: 'Submitted papers are immutable for faculty.',
  },
  {
    id: 'SR-08',
    actor: 'facultyB',
    operation: 'get',
    path: '/submissions/sub_v1_A',
    expected: 'DENY',
    rationale: 'Faculty cannot inspect another faculty member submitted question paper.',
  },
  {
    id: 'SR-09',
    actor: 'admin',
    operation: 'update',
    path: '/submissions/sub_v1_A',
    expected: 'ALLOW',
    rationale: 'Admin can mark a submission reopened/superseded while preserving immutable snapshots.',
  },
  {
    id: 'SR-10',
    actor: 'facultyA',
    operation: 'create',
    path: '/subjects/sub_hack',
    expected: 'DENY',
    rationale: 'Only Sessional Committee Admin can publish or edit LOCF subjects.',
  },
  {
    id: 'SR-11',
    actor: 'facultyA',
    operation: 'update',
    path: '/users/facultyA_uid',
    expected: 'DENY',
    rationale: 'Faculty cannot escalate their own role to admin.',
  },
  {
    id: 'SR-12',
    actor: 'facultyA',
    operation: 'create',
    path: '/admins/facultyA_uid',
    expected: 'DENY',
    rationale: 'Only existing Admins can grant Admin membership.',
  },
  {
    id: 'SR-13',
    actor: 'admin',
    operation: 'create',
    path: '/allocations/imp_alloc_bp106t_40e431d2',
    expected: 'ALLOW',
    rationale: 'Verified bootstrap Admin (without a faculty profile) can persist valid imported Theory allocations.',
  },
  {
    id: 'SR-14',
    actor: 'adminMixedCase',
    operation: 'update',
    path: '/allocations/imp_alloc_bp605t_a1b2c3d4',
    expected: 'ALLOW',
    rationale: 'Verified bootstrap Admin with mixed-case email claim passes case-insensitive isAdmin() check.',
  },
  {
    id: 'SR-15',
    actor: 'admin',
    operation: 'delete',
    path: '/allocations/imp_alloc_stale_practical',
    expected: 'ALLOW',
    rationale: 'Verified Admin can remove stale non-Theory allocation records.',
  },
  {
    id: 'SR-16',
    actor: 'unverifiedAdmin',
    operation: 'create',
    path: '/allocations/imp_alloc_bp106t_40e431d2',
    expected: 'DENY',
    rationale: 'Bootstrap Admin email without email_verified == true in JWT must be denied all Firestore writes.',
  },
  {
    id: 'SR-17',
    actor: 'facultyA',
    operation: 'create',
    path: '/allocations/imp_alloc_bp106t_40e431d2',
    expected: 'DENY',
    rationale: 'Ordinary verified faculty cannot create, update, or delete /allocations records.',
  },
  {
    id: 'SR-18',
    actor: 'admin',
    operation: 'create',
    path: '/admins/bootstrap_admin_uid',
    expected: 'ALLOW',
    rationale: 'Verified bootstrap Admin can initialize their own /admins/{uid} membership record.',
  },
  {
    id: 'SR-19',
    actor: 'facultyA',
    operation: 'update',
    path: '/facultyProfiles/fac_a_unlinked (standalone without batch claim + audit)',
    expected: 'DENY',
    rationale: 'First-time self-link must atomically create /facultyUidClaims/{uid} and self_registration_linked audit.',
  },
  {
    id: 'SR-20',
    actor: 'facultyA',
    operation: 'create',
    path: '/facultyUidClaims/uid_facultyA (atomic batch with profile + audit)',
    expected: 'ALLOW',
    rationale: 'Verified faculty can atomically claim their own UID once while linking their eligible profile and audit.',
  },
  {
    id: 'SR-21',
    actor: 'facultyA',
    operation: 'update',
    path: '/facultyUidClaims/uid_facultyA',
    expected: 'DENY',
    rationale: 'Faculty can never update or mutate an existing UID claim.',
  },
  {
    id: 'SR-22',
    actor: 'facultyA',
    operation: 'delete',
    path: '/facultyUidClaims/uid_facultyA',
    expected: 'DENY',
    rationale: 'Faculty cannot delete their UID claim to re-link to another Faculty Master profile.',
  },
  {
    id: 'SR-23',
    actor: 'facultyA',
    operation: 'create',
    path: '/facultyAccountAudit/faud_forged (standalone self_registration_linked)',
    expected: 'DENY',
    rationale: 'Standalone or forged self_registration_linked audit events are denied outside an atomic first-time link.',
  },
  {
    id: 'SR-24',
    actor: 'facultyA',
    operation: 'create',
    path: '/facultyAccountAudit/faud_conflict (registration_conflict)',
    expected: 'ALLOW',
    rationale: 'Verified faculty can record registration_conflict audit events for their own matching profile without touching claims.',
  },
  {
    id: 'SR-25',
    actor: 'facultyA',
    operation: 'get',
    path: '/facultyUidClaims/uid_facultyB',
    expected: 'DENY',
    rationale: 'Faculty can only read their own /facultyUidClaims/{uid} record, never another user claim.',
  },
  {
    id: 'SR-26',
    actor: 'admin',
    operation: 'create',
    path: '/facultyUidClaims/uid_legacy_clean (backfill for already-linked profile)',
    expected: 'ALLOW',
    rationale: 'Verified Admin can idempotently backfill a UID claim when the target profile already has authUid == uid.',
  },
  {
    id: 'SR-27',
    actor: 'admin',
    operation: 'delete',
    path: '/facultyUidClaims/uid_linked_profile (standalone delete while profile retains authUid)',
    expected: 'DENY',
    rationale: 'Admin cannot delete a UID claim while the referenced Faculty Master profile still retains authUid == uid.',
  },
  {
    id: 'SR-28',
    actor: 'facultyA',
    operation: 'update',
    path: '/users/uid_facultyA (mismatched facultyProfileId vs existing UID claim)',
    expected: 'DENY',
    rationale: '/users/{uid} must agree with both /facultyProfiles and any existing /facultyUidClaims/{uid}.',
  },
  {
    id: 'SR-29',
    actor: 'facultyA',
    operation: 'create',
    path: '/facultyAccountAudit/faud_bad_code (self_registration_linked with mismatched facultyCode)',
    expected: 'DENY',
    rationale: 'self_registration_linked audit must match the canonical facultyCode of the resulting linked profile and UID claim.',
  },
  {
    id: 'SR-30',
    actor: 'facultyA',
    operation: 'create',
    path: '/facultyAccountAudit/faud_bad_email (self_registration_linked with mismatched facultyEmail)',
    expected: 'DENY',
    rationale: 'self_registration_linked audit must match both the verified auth email and the linked profile institutional email.',
  },
  {
    id: 'SR-31',
    actor: 'facultyA',
    operation: 'create',
    path: '/facultyAccountAudit/faud_wrong_claim (self_registration_linked pointing to mismatched UID claim)',
    expected: 'DENY',
    rationale: 'self_registration_linked audit must bind strictly to the atomic /facultyUidClaims/{uid} auditId, profileId, code, and email.',
  },
  {
    id: 'SR-32',
    actor: 'admin',
    operation: 'update',
    path: '/facultyUidClaims/uid_repair (atomic retain & repair with uid_claim_repaired audit)',
    expected: 'ALLOW',
    rationale: 'Verified Admin can atomically repair a UID claim to match a linked profile when original profile is released and uid_claim_repaired audit commits.',
  },
  {
    id: 'SR-33',
    actor: 'admin',
    operation: 'delete',
    path: '/facultyUidClaims/uid_unlink (atomic profile authUid=null + claim delete + uid_claim_unlinked audit)',
    expected: 'ALLOW',
    rationale: 'Verified Admin can delete a UID claim in the same atomic batch that clears authUid on the referenced profile.',
  },
  {
    id: 'SR-34',
    actor: 'admin',
    operation: 'update',
    path: '/facultyProfiles/fac_other (assigning authUid already claimed by fac_owner)',
    expected: 'DENY',
    rationale: 'Admin cannot assign an authUid to a Faculty Master profile when /facultyUidClaims/{uid} belongs to a different profile.',
  },
];



