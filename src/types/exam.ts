export type UserRole = 'faculty' | 'admin';

export interface AuthUser {
  id: string;
  /** Canonical login username — for Faculty users, matches their unique Faculty ID (facultyCode) */
  username: string;
  /** Canonical institutional Faculty ID from Faculty Master (e.g., SRMCP001) */
  facultyCode?: string;
  /** Linked Faculty Master profile ID */
  facultyProfileId?: string;
  displayName: string;
  role: UserRole;
  roleLabel: string;
  email?: string;
  photoURL?: string;
  authProvider?: 'firebase' | 'pilot';
  /** True when Firebase Auth has confirmed email ownership */
  emailVerified?: boolean;
}

export type AssessmentLevel = 'L1' | 'L2' | 'L3';
export type SessionalType = 'CLA-1' | 'CLA-2' | 'CLA-3';
export type ExamSection = 'A' | 'B' | 'C';
export type CreditTier = '1-2' | '3' | '4';
export type UnitNumber = 1 | 2 | 3 | 4 | 5;
export type CourseClassification = 'Theory' | 'Practical' | 'Internship' | 'Project' | 'Other';
export type QuestionFormat = 'mcq' | 'descriptive';
export type McqOptionKey = 'A' | 'B' | 'C' | 'D';

export interface McqOption {
  key: McqOptionKey;
  text: string;
  formattedHtml?: string;
}

/**
 * Legacy questionType preserved strictly as an optional field for backward compatibility
 * with historical Question Bank records and immutable submitted paper snapshots.
 */
export type QuestionType =
  | 'Very Short Answer'
  | 'Short Answer'
  | 'Short Essay'
  | 'Long Essay'
  | 'Define / Concept'
  | 'Application / Case'
  | 'Diagram / Mechanism'
  | 'Problem Solving';

export type AvailabilityStatus = 'Available' | 'Partially Available' | 'Not Available';

export type VerificationStatus =
  | 'aligned'
  | 'review_recommended'
  | 'mismatch_detected'
  | 'not_yet_verified'
  | 'not_fully_verified'
  | 'verification_failed'
  | 'not_configured';

export type VerificationJobStatus = 'idle' | 'pending' | 'in_progress' | 'completed' | 'failed';

export type DisplayedVerificationStatus =
  | VerificationStatus
  | 'verification_pending'
  | 'verification_in_progress'
  | 'retained_by_faculty';

export type IndividualCheckStatus =
  | 'aligned'
  | 'review_recommended'
  | 'mismatch_detected'
  | 'not_yet_verified'
  | 'not_applicable'
  | 'not_configured'
  | 'verification_failed';

export type SyncState =
  | 'idle'
  | 'saving'
  | 'saved'
  | 'offline_saved'
  | 'sync_pending'
  | 'sync_failed'
  | 'conflict';

export type PaperLifecycleStatus = 'draft' | 'submitted' | 'reopened';
export type SubmissionRecordStatus =
  | 'submitted'
  | 'under_review'
  | 'approved'
  | 'reopened'
  | 'resubmitted'
  | 'superseded';

export interface VerificationDimensionResult {
  status: IndividualCheckStatus;
  explanation: string;
}

export type FacultyDecisionAction =
  | 'not_reviewed'
  | 'retained_with_justification'
  | 'mapping_corrected'
  | 'question_edited'
  | 'mapping_reviewed';

export interface FacultyVerificationDecision {
  action: FacultyDecisionAction;
  justification: string;
  decidedBy: string;
  /** Canonical Faculty ID (e.g., SRMCP001) or Admin username for audit visibility */
  facultyId?: string;
  /** Firebase Auth UID or stable user ID of the decision maker */
  decidedByUid?: string;
  decidedAt: string;
  /** Exact question content + mapping hash that this decision applies to */
  appliesToInputHash?: string;
}

export interface VerificationCurriculumRef {
  subjectId: string;
  subjectCode: string;
  programme?: string;
  regulation?: string;
  subjectUpdatedAt?: string;
  unitNumber: UnitNumber;
  topicId?: string;
  cloId?: string;
  cloCode?: string;
  assessmentLevel: AssessmentLevel;
}

export interface VerificationHistoryEntry {
  archivedAt: string;
  inputHash: string;
  aiStatus: VerificationStatus;
  displayedStatus: DisplayedVerificationStatus;
  summaryExplanation: string;
  facultyDecision?: FacultyVerificationDecision | null;
  curriculumRef?: VerificationCurriculumRef | null;
  supersededByAction?: 'question_edited' | 'mapping_corrected' | 'reverified';
}

export interface QuestionVerificationRecord {
  /** Authoritative AI Verification Result — never mutated to 'aligned' when faculty retains */
  status: VerificationStatus;
  /** Current displayed status across Faculty & Admin portals (e.g. 'retained_by_faculty', 'verification_in_progress') */
  displayedStatus?: DisplayedVerificationStatus;
  /** Processing lifecycle state of the verification job */
  jobStatus?: VerificationJobStatus;
  /** Deterministic idempotency job identifier (questionId + inputHash) */
  jobId?: string;
  /** Deterministic fingerprint of question text + mapping + subject LOCF timestamp */
  inputHash: string;
  /** Snapshot of the curriculum context evaluated by this verification */
  curriculumRef?: VerificationCurriculumRef | null;
  checkedAt: string;
  modelName: string;
  /** Explicitly separates AI academic assessment from official Admin-managed LOCF */
  isAiAssessment: true;
  summaryExplanation: string;
  unitAlignment: VerificationDimensionResult;
  syllabusRelevance: VerificationDimensionResult;
  sloAlignment: {
    status: IndividualCheckStatus;
    explanation: string;
  };
  cloAlignment: VerificationDimensionResult;
  cognitiveLevelCheck: {
    status: IndividualCheckStatus;
    explanation: string;
    suggestedLevel?: AssessmentLevel | null;
  };
  clarityCheck: VerificationDimensionResult;
  duplicateCheck: {
    hasPotentialDuplicate: boolean;
    similarQuestionIds: string[];
    explanation: string;
    status?: IndividualCheckStatus;
  };
  marksSuitability: VerificationDimensionResult;
  scientificNotationCheck: VerificationDimensionResult;
  /** Grounded ONLY in official subject curriculum records — null if none suggested */
  suggestedAlternativeUnit?: UnitNumber | null;
  suggestedAlternativeTopicId?: string | null;
  suggestedAlternativeTopicLabel?: string | null;
  suggestedAlternativeCloId?: string | null;
  suggestedAlternativeCloCode?: string | null;
  facultyDecision?: FacultyVerificationDecision | null;
  /** Preserved historical verification results & faculty justifications from earlier question versions */
  history?: VerificationHistoryEntry[];
  unavailableReason?: string;
}

export interface PaperQualityCheckIndicator {
  key: string;
  label: string;
  status: VerificationStatus;
  detail: string;
}

export interface PaperQualityReviewSummary {
  overallStatus?: DisplayedVerificationStatus;
  totalFilledSlots: number;
  alignedCount: number;
  reviewRecommendedCount: number;
  mismatchDetectedCount: number;
  notYetVerifiedCount: number;
  notFullyVerifiedCount?: number;
  verificationFailedCount?: number;
  notConfiguredCount?: number;
  inProgressCount?: number;
  missingMappingsCount: number;
  blueprintDeviationsCount: number;
  retainedWithJustificationCount: number;
  indicators: PaperQualityCheckIndicator[];
  paperSynthesisNote?: string;
  reviewedAt: string;
}

export interface CorrelationMapping {
  code: string; // e.g., PO1, PO2, PSO1
  value: 1 | 2 | 3; // 1 = Low, 2 = Moderate, 3 = High
}

export interface CLODefinition {
  id: string;
  code: string; // e.g., CLO-1
  statement: string;
  depthOfAttainment: string; // e.g., "K (C), KH (D)"
  cloLevel?: string; // e.g., "L2" from LOCF L column
  expectedProficiency?: number | null; // e.g., 60 from LOCF EP (%)
  expectedAttainment?: number | null; // e.g., 60 from LOCF EA (%)
  poMappings: CorrelationMapping[];
  psoMappings: CorrelationMapping[];
}

export interface SyllabusTopic {
  id: string;
  sessionCode?: string; // e.g., "S1", "S2", ..., "S6"
  title: string;
  subtopics: string[];
  /** Optional official SLO statement if present in LOCF */
  slo?: string;
  /** Optional Admin-verified CLO link (never auto-inferred from syllabus text) */
  verifiedCloId?: string;
}

export interface SyllabusUnit {
  unitNumber: UnitNumber;
  title: string;
  hours?: number;
  topics: SyllabusTopic[];
}

export interface AssessmentDistribution {
  L1: number | null; // Percentage (0-100), null if not yet populated from LOCF
  L2: number | null;
  L3: number | null;
}

export interface SubjectCourseInfo {
  lectureHours?: number | null; // L
  tutorialHours?: number | null; // T
  practicalHours?: number | null; // P
  credits?: number | null; // C
  offeringDepartment?: string;
  prerequisites?: string;
  corequisites?: string;
  progressiveCourses?: string;
  dataBookStandards?: string;
  rationale?: string[]; // Course Learning Rationale (CLR-1..n) statements verbatim from LOCF
}

export interface Subject {
  id: string;
  programme: string;
  regulation: string;
  academicYear: string; // e.g., "2026-2027"
  year: 1 | 2 | 3 | 4;
  semester: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  code: string;
  name: string;
  credits: number; // 1, 2, 3, or 4 for Theory
  category: string; // e.g., "Core Course", "Elective", etc.
  classification: CourseClassification;
  courseInfo?: SubjectCourseInfo;
  scope?: string;
  objectives?: string[];
  recommendedBooks?: string[];
  sourcePdfName?: string;
  units: SyllabusUnit[];
  clos: CLODefinition[];
  assessmentDistribution: {
    cla1: AssessmentDistribution;
    cla2: AssessmentDistribution;
    finalExam?: AssessmentDistribution;
    note?: string;
  };
  published: boolean;
  curriculumBatchId?: string;
  incompleteFields: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Context-scoped examination activation status stored separately from the authoritative
 * Academic Curriculum Subject document (`/subjects/{subjectId}`).
 * Scoped strictly to (subjectId + programme + regulation + academicYear + batch + semester)
 * so toggling status in one regulation, academic year, or admission batch never alters another.
 * Legacy documents created prior to batch scoping omit `batch` and remain preserved.
 */
export interface SubjectActivation {
  id: string;
  subjectId: string;
  subjectCode: string;
  programme: string;
  regulation: string;
  academicYear: string;
  /** Admission cohort / batch (e.g., "2026–2030", "2025–2029"). Optional for legacy unscoped records. */
  batch?: string;
  year: 1 | 2 | 3 | 4;
  semester: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
  notes?: string;
}

export type AcademicYearStatus = 'active' | 'inactive';

/**
 * Authoritative centrally managed Academic Year record stored at
 * `/academicYears/{academicYearId}` (deterministic ID `ay_<startYear>_<endYear>`).
 * Independent of Programme and Regulation (e.g. PCI 2017, PCI 2026).
 */
export interface AcademicYearRecord {
  id: string;
  /** Display label shown across ExamSuite dropdowns (e.g., "2026-2027" or "2026–27") */
  name: string;
  /** Canonical normalized key ("YYYY-YYYY", e.g., "2026-2027") for duplicate prevention & compatible matching */
  canonicalKey: string;
  startYear: number;
  endYear: number;
  /** Optional ISO date string (YYYY-MM-DD) */
  startDate?: string | null;
  /** Optional ISO date string (YYYY-MM-DD) */
  endDate?: string | null;
  status: AcademicYearStatus;
  /** Identifies the single currently active institutional academic year */
  isCurrent: boolean;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export type FacultyAccountStatus =
  | 'not_registered'
  | 'pending_verification'
  | 'verified_awaiting_link'
  | 'active'
  | 'requires_review'
  | 'suspended';

export interface FacultyProfile {
  id: string;
  facultyCode: string; // Institutional employee / faculty ID (e.g., FAC-102)
  fullName: string;
  email: string; // Institutional email (original Faculty Master value preserved)
  normalizedEmail?: string | null; // Trimmed lowercase institutional email for secure Firestore equality queries
  username: string; // Stable login username
  authUid?: string | null; // Linked Firebase Auth UID (set only after verified email self-linking)
  accountStatus?: FacultyAccountStatus | null; // Governance lifecycle enforced by Firestore rules
  accountLinkedAt?: string | null; // ISO timestamp when verified UID linked to this Faculty Master profile
  emailVerifiedAt?: string | null; // ISO timestamp when Firebase email verification was confirmed
  reviewNote?: string | null; // Optional Admin note for conflict review or access suspension
  suspendedAt?: string | null; // ISO timestamp when Admin suspended portal access
  suspendedBy?: string | null; // Admin display name/email who suspended access
  /** Optional legacy metadata preserved strictly for backward read compatibility */
  mustChangePassword?: boolean | null;
  accountProvisionedAt?: string | null;
  accountProvisionedBy?: string | null;
  passwordChangedAt?: string | null;
  department: string;
  designation: string;
  active: boolean;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface FacultyUidClaim {
  uid: string; // Document ID == Firebase Auth UID
  facultyProfileId: string; // Exact /facultyProfiles/{id} document ID
  facultyCode: string; // Canonical Faculty ID via normalizeFacultyId
  normalizedEmail: string; // Trimmed lowercase institutional email
  linkedAt: string; // ISO timestamp matching FacultyProfile.accountLinkedAt
  createdAt: string; // ISO timestamp when claim was created
  createdBy: string; // Canonical Faculty ID (self-link) or Admin actor (backfill)
  auditId?: string | null; // Required for self-registration atomic link; null/optional for Admin backfill
}

export type FacultyAccountAuditAction =
  | 'self_registration_linked'
  | 'registration_conflict'
  | 'marked_for_review'
  | 'review_cleared'
  | 'access_suspended'
  | 'access_restored'
  | 'uid_claim_repaired'
  | 'uid_claim_unlinked';

export interface FacultyAccountAuditEvent {
  id: string;
  action: FacultyAccountAuditAction;
  facultyProfileId: string;
  facultyCode: string;
  facultyEmail: string;
  actorUid: string;
  actorEmail: string;
  actorName: string;
  actorRole: UserRole;
  linkedUid?: string | null;
  reason?: string | null;
  createdAt: string;
}

/**
 * Deterministic cryptographic lookup projection derived strictly from /facultyProfiles.
 * Keyed by SHA-256(canonicalFacultyIdKey + '|' + normalizedEmail) so unauthenticated Phase 1
 * registration can verify exact same-record Faculty Master identity without exposing PII lists.
 */
export interface FacultyRegistrationIndexEntry {
  lookupHash: string;
  facultyProfileId: string | null;
  facultyCode: string;
  fullName: string;
  designation: string;
  department: string;
  email: string;
  normalizedEmail: string;
  active: boolean;
  accountStatus: FacultyAccountStatus;
  alreadyLinked: boolean;
  duplicateCode: boolean;
  duplicateEmail: boolean;
  ambiguous: boolean;
  updatedAt: string;
}

export interface FacultyRegistrationIndexMeta {
  initialized: boolean;
  indexedCount: number;
  profileCount: number;
  updatedAt: string;
  updatedBy: string;
}

export type FacultyAuthSignalStage =
  | 'pending_verification'
  | 'verified_awaiting_link'
  | 'linked';

/**
 * JWT-rule-enforced Firebase Auth verification & linking signal keyed by Firebase Auth UID
 * (/facultyAuthSignals/{uid}). Firestore rules enforce that `email` matches the JWT email
 * and `emailVerified` matches the authoritative JWT `email_verified` claim.
 */
export interface FacultyAuthSignal {
  uid: string;
  email: string;
  facultyProfileId?: string | null;
  facultyCode?: string | null;
  emailVerified: boolean;
  stage: FacultyAuthSignalStage;
  lastErrorCode?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AllocationLifecycleStatus = 'not_started' | 'draft' | 'published';

export type SubjectAllocationRecordStatus =
  | 'published'
  | 'revoked'
  | 'imported'
  | 'draft'
  | 'not_allocated';

export type AllocationImportMatchStatus =
  | 'matched_by_exact_email'
  | 'review_no_exact_email_match'
  | 'not_allocated'
  | 'admin_resolved';

export type AllocationCurriculumMappingStatus =
  | 'matched'
  | 'requires_curriculum_mapping';

export type AllocationAcademicContextStatus =
  | 'verified'
  | 'requires_admin_confirmation';

export interface CurriculumSubjectMapping {
  /** Deterministic ID derived from normalized source course code + optional academic context */
  id: string;
  /** Original source subject code from imported workbook/file */
  sourceCourseCode: string;
  /** Canonical compact normalized key (uppercase, no spaces/hyphens) */
  normalizedSourceCode: string;
  /** Optional context qualifiers when source file supplied them */
  programme?: string;
  regulation?: string;
  academicYear?: string;
  semester?: number | null;
  /** Target official Academic Curriculum Subject ID */
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface SubjectAllocation {
  id: string;
  /** Deterministic academic context key: Programme + Regulation + Academic Year + Batch + Semester */
  contextKey?: string;
  programme?: string;
  regulation?: string;
  year?: number;
  semester?: number;
  department?: string;
  sourceSheet?: string;
  facultyProfileId?: string;
  facultyCode?: string;
  facultyUid: string;
  facultyEmail: string;
  facultyUsername: string;
  facultyDisplayName?: string;
  subjectId: string;
  subjectCode: string;
  subjectName?: string;
  credits?: number;
  batch: string;
  academicYear: string;
  /** Strictly true ONLY for published allocations granting Faculty Portal access */
  approved: boolean;
  allocationStatus?: SubjectAllocationRecordStatus;
  publishedVersion?: number;
  importSource?: 'manual' | 'institutional_import';
  importRowKey?: string;
  importBatchRef?: string;
  importedAt?: string;
  matchStatus?: AllocationImportMatchStatus;
  sourceFacultyName?: string | null;
  sourceFacultyEmail?: string | null;
  matchedFacultyIdSource?: string | null;
  curriculumMappingStatus?: AllocationCurriculumMappingStatus;
  academicContextStatus?: AllocationAcademicContextStatus;
  createdBy?: string;
  createdAt?: string;
  updatedBy?: string;
  updatedAt: string;
  publishedBy?: string;
  publishedAt?: string;
}

export interface AllocationDraftEntry {
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  year: number;
  semester: number;
  credits: number;
  facultyProfileId: string | null;
  facultyCode: string;
  facultyUid: string;
  facultyEmail: string;
  facultyUsername: string;
  facultyDisplayName: string;
  source: 'manual' | 'carried_forward';
  carriedFromContextKey?: string | null;
  carriedFromAcademicYear?: string | null;
  inactiveFacultyFlag?: boolean;
  inactiveFacultyLabel?: string | null;
  unmatchedNewSubject?: boolean;
}

export interface AllocationDraft {
  id: string; // Deterministic contextKey
  programme: string;
  regulation: string;
  academicYear: string;
  batch: string;
  year?: number;
  semester: number;
  status: 'draft';
  entries: AllocationDraftEntry[];
  carriedFromContextKey?: string | null;
  carriedFromLabel?: string | null;
  basePublishedVersion: number;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface AllocationHistoryEntry {
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  year: number;
  semester: number;
  credits: number;
  facultyProfileId: string;
  facultyCode: string;
  facultyUid: string;
  facultyEmail: string;
  facultyUsername: string;
  facultyDisplayName: string;
  allocationStatus: 'published';
}

export interface AllocationHistoryRecord {
  id: string; // Deterministic: hist_<contextKey>_v<version>
  contextKey: string;
  programme: string;
  regulation: string;
  academicYear: string;
  batch: string;
  year?: number;
  semester: number;
  publishedVersion: number;
  allocationStatus: 'published';
  entries: AllocationHistoryEntry[];
  createdBy: string;
  modifiedBy: string;
  publishedBy: string;
  createdAt: string;
  updatedAt: string;
  publishedAt: string;
  notes?: string | null;
}

export interface CurriculumBatch {
  id: string;
  fileName: string;
  fileSize: number;
  programme: string;
  regulation: string;
  academicYear: string;
  uploadedBy: string;
  uploadedAt: string;
  publishedAt: string | null;
  status: 'draft' | 'published';
  totalPages: number;
  totalExtracted: number;
  theoryCount: number;
  nonTheoryCount: number;
  rawTextExcerpt?: string;
  extractionNotes: string[];
}

export interface QuestionRecord {
  id: string;
  programme: string;
  regulation: string;
  subjectId: string;
  subjectCode: string;
  section?: ExamSection;
  unitNumber: UnitNumber;
  topicId: string;
  sessionCode?: string; // e.g., "S1"
  topicTitle: string;
  slo?: string;
  text: string;
  formattedHtml?: string;
  /** Automatically derived from marks: 1 mark -> 'mcq', >1 marks -> 'descriptive' */
  questionFormat?: QuestionFormat;
  /** Structured options A–D required when marks === 1 */
  mcqOptions?: McqOption[];
  /** Faculty-only single correct option key (never displayed in student-facing PDFs) */
  correctOption?: McqOptionKey | null;
  /** Optional faculty-only rationale / explanation (never displayed in student-facing PDFs) */
  mcqExplanation?: string;
  /** Optional faculty-only academic note for descriptive questions (never displayed in student-facing PDFs) */
  facultyNote?: string;
  /** Deprecated legacy field retained optionally for backward compatibility */
  questionType?: QuestionType;
  marks: number;
  cloId: string;
  cloCode: string;
  cloLevel?: string; // e.g., "L2"
  expectedProficiency?: number | null; // e.g., 60
  expectedAttainment?: number | null; // e.g., 60
  assessmentLevel: AssessmentLevel;
  poMappings: CorrelationMapping[];
  psoMappings: CorrelationMapping[];
  depthOfAttainment: string;
  createdBy: string; // username or display name
  createdByUid?: string; // Firebase auth UID when authenticated
  createdByFacultyId?: string; // Canonical Faculty ID when authored/imported by faculty
  /** Source of question creation for audit traceability */
  importSource?: 'manual' | 'excel_import';
  /** Persistent Import Job ID linking imported questions back to their Excel import batch */
  importJobId?: string;
  /** Original 1-indexed worksheet row number when imported via Excel */
  importRowNumber?: number;
  /** Deterministic content fingerprint preventing duplicate imports of identical rows */
  importContentHash?: string;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  usedInSubmissionIds: string[]; // Protects from hard delete
  verification?: QuestionVerificationRecord | null;
}

export type ImportLifecycleStatus =
  | 'uploading'
  | 'validating'
  | 'ready_for_import'
  | 'importing'
  | 'completed'
  | 'completed_with_errors'
  | 'failed';

export type ImportVerificationLifecycleStatus =
  | 'pending'
  | 'in_progress'
  | 'partially_completed'
  | 'completed'
  | 'completed_with_warnings'
  | 'failed';

export interface ImportJobIssueItem {
  rowNumber?: number | null;
  questionId?: string | null;
  message: string;
}

export interface ImportJobSummaryCounts {
  aligned: number;
  reviewRecommended: number;
  retainedByFaculty: number;
  mismatchDetected: number;
  notFullyVerified: number;
  verificationFailed: number;
  notConfigured: number;
}

export interface ImportJobRecord {
  id: string;
  ownerUid: string;
  facultyId: string;
  facultyName: string;
  facultyUsername: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  programme?: string;
  regulation?: string;
  academicYear?: string;
  section: ExamSection;
  fileName: string;
  createdAt: string;
  importCompletedAt?: string | null;
  verificationCompletedAt?: string | null;
  updatedAt: string;
  lastHeartbeatAt?: string | null;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  importedCount: number;
  failedWriteCount: number;
  verificationTotal: number;
  verificationCompletedCount: number;
  verificationInProgressCount: number;
  verificationPendingCount: number;
  verificationFailedCount: number;
  importStatus: ImportLifecycleStatus;
  verificationStatus: ImportVerificationLifecycleStatus;
  questionIds: string[];
  warnings: ImportJobIssueItem[];
  errors: ImportJobIssueItem[];
  workbookFingerprint?: string;
  summaryCounts?: ImportJobSummaryCounts | null;
}

export interface BlueprintSubpartSpec {
  label: string; // 'a', 'b' (or '' for single-unit question)
  unitNumber: UnitNumber;
  marks: number;
}

export interface BlueprintSlotSpec {
  slotId: string; // e.g. 'Q1'
  questionNumber: number;
  section: 'A' | 'B' | 'C';
  marks: number;
  compulsory: boolean;
  choiceGroup?: string; // e.g. 'B-opt', 'C-opt'
  subparts: BlueprintSubpartSpec[];
  unitSummaryLabel: string;
}

export interface SectionSpec {
  section: 'A' | 'B' | 'C';
  title: string;
  instruction: string;
  totalSectionMarks: number;
  displayCount: number;
  answerCount: number;
  patternLabel: string;
}

export interface ValidCombinationSpec {
  id: string;
  label: string; // e.g., "Q1 + Q2 + Q3 + Q5"
  slotIds: string[];
  isCrossPairNote?: boolean;
}

export interface CreditSessionalBlueprint {
  creditTier: CreditTier;
  sessional: SessionalType;
  maxMarks: number;
  totalDisplayedQuestions: number;
  applicableUnits: UnitNumber[];
  unitRequiredMarks: Partial<Record<UnitNumber, number>>;
  sections: SectionSpec[];
  slots: BlueprintSlotSpec[];
  validCombinations: ValidCombinationSpec[];
  choiceRulesSummary: string[];
  pairingNote?: string;
}

export interface PaperSubpartContent {
  subpartLabel: string; // 'a', 'b', or ''
  requiredUnit: UnitNumber;
  requiredMarks: number;
  sourceQuestionId: string | null; // null if created directly and not linked
  text: string;
  formattedHtml?: string;
  /** Automatically derived from requiredMarks: 1 mark -> 'mcq', >1 marks -> 'descriptive' */
  questionFormat?: QuestionFormat;
  mcqOptions?: McqOption[];
  correctOption?: McqOptionKey | null;
  mcqExplanation?: string;
  /** Deprecated legacy field retained optionally for backward compatibility */
  questionType?: QuestionType;
  unitNumber: UnitNumber;
  topicId: string;
  sessionCode?: string;
  topicTitle: string;
  slo?: string;
  marks: number;
  cloId: string;
  cloCode: string;
  cloLevel?: string;
  expectedProficiency?: number | null;
  expectedAttainment?: number | null;
  assessmentLevel: AssessmentLevel;
  poMappings: CorrelationMapping[];
  psoMappings: CorrelationMapping[];
  depthOfAttainment: string;
  verification?: QuestionVerificationRecord | null;
}

export interface PaperSlotContent {
  slotId: string; // 'Q1', etc.
  questionNumber: number;
  section: 'A' | 'B' | 'C';
  subparts: PaperSubpartContent[];
}

export interface DraftPaper {
  id: string;
  examContextId?: string;
  programme: string;
  regulation: string;
  academicYear: string;
  batch?: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  year: number;
  semester: number;
  credits: number;
  creditTier: CreditTier;
  sessional: SessionalType;
  examDate: string;
  duration: string;
  maxMarks: number;
  instructionsNote: string;
  slots: PaperSlotContent[];
  createdBy: string;
  ownerUid?: string;
  createdAt: string;
  updatedAt: string;
  /** Monotonic optimistic concurrency revision counter */
  revision?: number;
  /** Active lifecycle state for single-paper submission & Admin reopen workflow */
  status?: PaperLifecycleStatus;
  activeSubmissionId?: string | null;
  reopenedBy?: string | null;
  reopenedAt?: string | null;
  reopenNote?: string | null;
  paperQualitySnapshot?: PaperQualityReviewSummary | null;
}

export interface CombinationCheckResult {
  id: string;
  label: string;
  slotIds: string[];
  totalMarks: number;
  expectedMarks: number;
  unitMarks: Partial<Record<UnitNumber, number>>;
  expectedUnitMarks: Partial<Record<UnitNumber, number>>;
  passed: boolean;
  isComplete: boolean;
  issues: string[];
  isCrossPairNote?: boolean;
}

export interface LevelDistributionComparison {
  level: AssessmentLevel;
  description: string;
  prescribedPercent: number | null;
  actualMarks: number;
  totalDisplayedMarks: number;
  achievedPercent: number;
  differencePercent: number | null;
  status: 'aligned' | 'deviation' | 'unconfigured';
}

export interface PaperValidationResult {
  isComplete: boolean;
  isValidForSubmission: boolean;
  filledSubparts: number;
  totalSubparts: number;
  totalDisplayedMarks: number;
  maxMarks: number;
  slotErrors: { slotId: string; subpartLabel: string; message: string }[];
  combinationChecks: CombinationCheckResult[];
  crossPairChecks: CombinationCheckResult[];
  levelDistribution: LevelDistributionComparison[];
  hasLevelDeviation: boolean;
  summaryMessages: string[];
}

export interface AcademicBlueprintSummary {
  unitWiseDisplayed: {
    unitNumber: UnitNumber;
    requiredForAnswer: number;
    displayedMarks: number;
    questionCount: number;
  }[];
  cloWise: {
    cloCode: string;
    statement: string;
    displayedMarks: number;
    percent: number;
    poCodes: string[];
    psoCodes: string[];
  }[];
  poSummary: { code: string; cloCount: number; maxCorrelation: number; marksCovered: number }[];
  psoSummary: { code: string; cloCount: number; maxCorrelation: number; marksCovered: number }[];
  levelDistribution: LevelDistributionComparison[];
  totalDisplayedMarks: number;
  maxAnswerableMarks: number;
}

export interface SubmittedPaper {
  id: string;
  /** Deterministic examination context ID linking all versions (v1, v2, ...) of one active paper */
  examContextId?: string;
  version: number;
  status?: SubmissionRecordStatus;
  isLatest?: boolean;
  facultyUsername: string;
  facultyDisplayName: string;
  ownerUid?: string;
  programme: string;
  regulation: string;
  academicYear: string;
  batch?: string;
  year: number;
  semester: number;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  sessional: SessionalType;
  credits: number;
  creditTier: CreditTier;
  maxMarks: number;
  examDate: string;
  duration: string;
  submittedAt: string;
  updatedAt?: string;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  reviewNote?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  approvalNote?: string | null;
  reopenedBy?: string | null;
  reopenedAt?: string | null;
  reopenNote?: string | null;
  /** Immutable frozen snapshots so later question bank or syllabus edits never mutate historical papers */
  paperSnapshot: DraftPaper;
  subjectSnapshot: Subject;
  validationSnapshot: PaperValidationResult;
  blueprintSnapshot: AcademicBlueprintSummary;
  verificationSnapshot?: PaperQualityReviewSummary | null;
  pdfDataUrl: string;
  pdfFileName: string;
}

export interface InstitutionalSettings {
  id: 'default';
  institutionName: string;
  universityName: string;
  campusLocation: string;
  departmentHeader: string;
  defaultAcademicYear: string;
  sessionalCommitteeTitle: string;
  defaultDurations: {
    '1-2': string;
    '3': string;
    '4': string;
  };
  srmLogoDataUrl: string | null;
  collegeLogoDataUrl: string | null;
  footerLeftText: string;
  footerRightText: string;
  levelDeviationTolerancePercent: number;
  updatedAt: string;
}

export interface PendingSyncMutation {
  id: string;
  collection:
    | 'academicYears'
    | 'curriculumBatches'
    | 'subjects'
    | 'subjectActivations'
    | 'facultyProfiles'
    | 'allocations'
    | 'allocationDrafts'
    | 'allocationHistory'
    | 'subjectMappings'
    | 'questions'
    | 'importJobs'
    | 'drafts'
    | 'submissions'
    | 'settings';
  docId: string;
  operation: 'upsert' | 'delete';
  payload?: unknown;
  baseRevision?: number;
  queuedAt: string;
  attempts: number;
  lastError?: string | null;
}
