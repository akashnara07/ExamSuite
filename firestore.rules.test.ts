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
];

