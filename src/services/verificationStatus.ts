import type {
  DisplayedVerificationStatus,
  FacultyDecisionAction,
  IndividualCheckStatus,
  QuestionVerificationRecord,
  VerificationStatus,
} from '../types/exam';

export type AggregatableCheckStatus = IndividualCheckStatus | VerificationStatus;

/**
 * Normalizes a raw individual check status string without ever falsely defaulting
 * unknown, missing, or unconfigured statuses to `review_recommended`.
 */
export function normalizeIndividualCheckStatus(
  raw: unknown,
  fallback: IndividualCheckStatus = 'not_yet_verified'
): IndividualCheckStatus {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  switch (cleaned) {
    case 'aligned':
    case 'pass':
    case 'passed':
    case 'ok':
      return 'aligned';
    case 'review_recommended':
    case 'review':
    case 'warning':
    case 'advisory':
      return 'review_recommended';
    case 'mismatch_detected':
    case 'mismatch':
    case 'misaligned':
      return 'mismatch_detected';
    case 'not_applicable':
    case 'na':
    case 'n_a':
      return 'not_applicable';
    case 'not_configured':
    case 'unconfigured':
      return 'not_configured';
    case 'verification_failed':
    case 'failed':
    case 'error':
    case 'unavailable':
      return 'verification_failed';
    case 'not_yet_verified':
    case 'not_fully_verified':
    case 'pending':
      return 'not_yet_verified';
    default:
      return fallback;
  }
}

export function isNonApplicableStatus(status: AggregatableCheckStatus): boolean {
  return status === 'not_applicable' || status === 'not_configured';
}

export function isPendingStatus(status: AggregatableCheckStatus): boolean {
  return status === 'not_yet_verified' || status === 'not_fully_verified';
}

/**
 * SINGLE AUTHORITATIVE STATUS AGGREGATION FUNCTION (AI Verification Result)
 * Shared across Server, Question Bank, Paper Builder, Faculty Portal, Admin Portal,
 * Question-Level Verification Details, and Paper-Level Summaries.
 *
 * Aggregation Rules:
 * 1. Verification service failed -> `verification_failed`
 * 2. No applicable checks configured (all `not_applicable` / `not_configured` or empty) -> `not_configured`
 * 3. At least one confirmed `mismatch_detected` -> `mismatch_detected`
 * 4. At least one genuine `review_recommended` and no mismatch -> `review_recommended`
 * 5. No mismatch or concern, but one or more required checks are pending -> `not_fully_verified`
 * 6. All applicable checks are `aligned` -> `aligned`
 */
export function aggregateCheckStatuses(
  statuses: readonly AggregatableCheckStatus[],
  options?: { serviceFailed?: boolean }
): VerificationStatus {
  if (options?.serviceFailed || statuses.some((s) => s === 'verification_failed')) {
    return 'verification_failed';
  }

  const applicable = statuses.filter((s) => !isNonApplicableStatus(s));
  if (applicable.length === 0) {
    return 'not_configured';
  }

  if (applicable.some((s) => s === 'mismatch_detected')) {
    return 'mismatch_detected';
  }

  if (applicable.some((s) => s === 'review_recommended')) {
    return 'review_recommended';
  }

  if (applicable.some((s) => isPendingStatus(s))) {
    return 'not_fully_verified';
  }

  return 'aligned';
}

/**
 * Derives the effective individual status for the duplicate check from a verification record.
 */
export function getDuplicateCheckStatus(
  verification: Pick<QuestionVerificationRecord, 'duplicateCheck' | 'unavailableReason' | 'status'>
): IndividualCheckStatus {
  if (
    verification.status === 'verification_failed' ||
    Boolean(verification.unavailableReason)
  ) {
    return 'verification_failed';
  }
  if (verification.duplicateCheck?.status) {
    const normalized = normalizeIndividualCheckStatus(verification.duplicateCheck.status);
    if (isNonApplicableStatus(normalized) || normalized === 'verification_failed') {
      return normalized;
    }
    if (normalized === 'not_yet_verified') {
      return 'not_yet_verified';
    }
  }
  const hasRealDuplicate =
    Boolean(verification.duplicateCheck?.hasPotentialDuplicate) &&
    Array.isArray(verification.duplicateCheck?.similarQuestionIds) &&
    verification.duplicateCheck.similarQuestionIds.length > 0;
  if (hasRealDuplicate) {
    return 'review_recommended';
  }
  const explanation = (verification.duplicateCheck?.explanation ?? '').toLowerCase();
  if (explanation.includes('pending until')) {
    return 'not_yet_verified';
  }
  return 'aligned';
}

/**
 * Extracts all individual verification check statuses from a QuestionVerificationRecord.
 */
export function extractIndividualCheckStatuses(
  verification: QuestionVerificationRecord
): {
  checks: IndividualCheckStatus[];
  serviceFailed: boolean;
  concernLabels: string[];
  mismatchLabels: string[];
  pendingLabels: string[];
} {
  const serviceFailed =
    verification.status === 'verification_failed' ||
    Boolean(verification.unavailableReason?.trim());

  const namedChecks: { label: string; status: IndividualCheckStatus }[] = [
    {
      label: 'Unit Alignment',
      status: normalizeIndividualCheckStatus(verification.unitAlignment?.status),
    },
    {
      label: 'Syllabus Relevance',
      status: normalizeIndividualCheckStatus(verification.syllabusRelevance?.status),
    },
    {
      label: 'SLO Alignment',
      status: normalizeIndividualCheckStatus(
        verification.sloAlignment?.status,
        'not_configured'
      ),
    },
    {
      label: 'CLO Alignment',
      status: normalizeIndividualCheckStatus(verification.cloAlignment?.status),
    },
    {
      label: 'Assessment Level',
      status: normalizeIndividualCheckStatus(verification.cognitiveLevelCheck?.status),
    },
    {
      label: 'Question Clarity',
      status: normalizeIndividualCheckStatus(verification.clarityCheck?.status),
    },
    {
      label: 'Marks Suitability',
      status: normalizeIndividualCheckStatus(verification.marksSuitability?.status),
    },
    {
      label: 'Scientific Notation',
      status: normalizeIndividualCheckStatus(verification.scientificNotationCheck?.status),
    },
    {
      label: 'Duplicate Detection',
      status: getDuplicateCheckStatus(verification),
    },
  ];

  const concernLabels: string[] = [];
  const mismatchLabels: string[] = [];
  const pendingLabels: string[] = [];

  for (const item of namedChecks) {
    if (item.status === 'mismatch_detected') mismatchLabels.push(item.label);
    else if (item.status === 'review_recommended') concernLabels.push(item.label);
    else if (item.status === 'not_yet_verified') pendingLabels.push(item.label);
  }

  return {
    checks: namedChecks.map((c) => c.status),
    serviceFailed: serviceFailed || namedChecks.some((c) => c.status === 'verification_failed'),
    concernLabels,
    mismatchLabels,
    pendingLabels,
  };
}

/**
 * Checks whether a question currently has an active, valid Faculty Retention decision
 * for its evaluated version (applies strictly to the reviewed inputHash and never
 * carries over automatically to edited question versions).
 */
export function isActiveFacultyRetention(
  verification?: QuestionVerificationRecord | null,
  currentInputHash?: string
): boolean {
  if (!verification) return false;
  if (verification.jobStatus === 'in_progress' || verification.jobStatus === 'pending') return false;
  const decision = verification.facultyDecision;
  if (!decision || decision.action !== 'retained_with_justification') return false;
  if (!decision.justification || !decision.justification.trim()) return false;

  // Bind decision strictly to the question version that was reviewed
  if (decision.appliesToInputHash && decision.appliesToInputHash !== verification.inputHash) {
    return false;
  }
  if (currentInputHash && verification.inputHash !== currentInputHash) {
    return false;
  }

  // Only overrides displayed status when the AI assessment raised a review/mismatch concern
  return (
    verification.status === 'review_recommended' ||
    verification.status === 'mismatch_detected'
  );
}

/**
 * SINGLE AUTHORITATIVE DISPLAYED STATUS RESOLVER
 * Distinguishes:
 * - Verification in Progress (`verification_in_progress`) while active job is running
 * - Retained by Faculty (`retained_by_faculty`) when faculty reviewed & justified an AI concern
 * - Authoritative AI Verification Result (`aligned`, `review_recommended`, `mismatch_detected`,
 *   `not_fully_verified`, `verification_failed`, `not_configured`, `not_yet_verified`)
 */
export function deriveDisplayedVerificationStatus(
  verification?: QuestionVerificationRecord | null,
  currentInputHash?: string
): DisplayedVerificationStatus {
  if (!verification) return 'not_yet_verified';
  if (verification.jobStatus === 'pending') {
    return 'verification_pending';
  }
  if (verification.jobStatus === 'in_progress') {
    return 'verification_in_progress';
  }
  const reconciled = reconcileVerificationRecord(verification);
  if (isActiveFacultyRetention(reconciled, currentInputHash)) {
    return 'retained_by_faculty';
  }
  return reconciled.status;
}

const CONTRADICTORY_WARNING_PATTERN =
  /\b(review recommended|requires review|needs review|mismatch|misaligned|discrepancy|concern|advisory|unavailable|failed|not yet verified|pending|missing slo|no official slo)\b/i;

/**
 * Reconciles a QuestionVerificationRecord so:
 * - `status` ALWAYS strictly agrees with its underlying individual AI verification check results
 *   (and is NEVER overwritten to `aligned` when faculty retains with justification).
 * - `displayedStatus` reflects `verification_in_progress` while running, `retained_by_faculty`
 *   when retained for the matching version, or the authoritative AI `status` otherwise.
 * - All underlying individual check results, original AI concern, and history remain preserved.
 */
export function reconcileVerificationRecord(
  verification: QuestionVerificationRecord
): QuestionVerificationRecord {
  // Never temporarily show Review Recommended or Mismatch while checks are queued or actively running
  if (verification.jobStatus === 'pending') {
    return {
      ...verification,
      status: 'not_yet_verified',
      displayedStatus: 'verification_pending',
      jobStatus: 'pending',
      summaryExplanation:
        'Queued for background Smart Question Alignment verification against official LOCF curriculum records.',
    };
  }
  if (verification.jobStatus === 'in_progress') {
    return {
      ...verification,
      status: 'not_yet_verified',
      displayedStatus: 'verification_in_progress',
      jobStatus: 'in_progress',
      summaryExplanation:
        'Smart Question Alignment Checker is verifying this question against official LOCF curriculum records…',
    };
  }

  const { checks, serviceFailed, concernLabels, mismatchLabels, pendingLabels } =
    extractIndividualCheckStatuses(verification);

  const authoritativeStatus = aggregateCheckStatuses(checks, { serviceFailed });

  // Build synchronized AI explanation that never contradicts the authoritative AI status
  let summaryExplanation = (verification.summaryExplanation ?? '').trim();

  if (authoritativeStatus === 'aligned') {
    if (
      !summaryExplanation ||
      verification.status !== 'aligned' ||
      CONTRADICTORY_WARNING_PATTERN.test(summaryExplanation)
    ) {
      summaryExplanation =
        'All applicable curriculum alignment checks are aligned with the selected LOCF mapping.';
    }
  } else if (authoritativeStatus === 'verification_failed') {
    summaryExplanation =
      verification.unavailableReason?.trim() ||
      summaryExplanation ||
      'Verification service is currently unavailable. Please retry alignment verification.';
  } else if (authoritativeStatus === 'not_configured') {
    summaryExplanation =
      'No applicable alignment checks are configured for this question.';
  } else if (authoritativeStatus === 'not_fully_verified') {
    if (!summaryExplanation || verification.status !== 'not_fully_verified') {
      summaryExplanation =
        pendingLabels.length > 0
          ? `Verification is incomplete. Pending required check(s): ${pendingLabels.join(', ')}.`
          : 'One or more required alignment checks are still pending verification.';
    }
  } else if (authoritativeStatus === 'review_recommended') {
    if (!summaryExplanation || verification.status !== 'review_recommended') {
      summaryExplanation =
        concernLabels.length > 0
          ? `Review recommended for: ${concernLabels.join(', ')}.`
          : 'Review recommended based on individual alignment checks.';
    }
  } else if (authoritativeStatus === 'mismatch_detected') {
    if (!summaryExplanation || verification.status !== 'mismatch_detected') {
      summaryExplanation =
        mismatchLabels.length > 0
          ? `Curriculum mismatch detected in: ${mismatchLabels.join(', ')}.`
          : 'A curriculum alignment mismatch was detected.';
    }
  }

  const normalizedDuplicate: QuestionVerificationRecord['duplicateCheck'] = {
    ...verification.duplicateCheck,
    hasPotentialDuplicate:
      Boolean(verification.duplicateCheck?.hasPotentialDuplicate) &&
      Array.isArray(verification.duplicateCheck?.similarQuestionIds) &&
      verification.duplicateCheck.similarQuestionIds.length > 0,
    similarQuestionIds: Array.isArray(verification.duplicateCheck?.similarQuestionIds)
      ? verification.duplicateCheck.similarQuestionIds
      : [],
  };

  const resolvedJobStatus =
    authoritativeStatus === 'verification_failed'
      ? 'failed'
      : authoritativeStatus === 'not_yet_verified'
      ? verification.jobStatus ?? 'idle'
      : 'completed';

  const baseReconciled: QuestionVerificationRecord =
    authoritativeStatus === 'aligned'
      ? {
          ...verification,
          status: 'aligned',
          jobStatus: resolvedJobStatus,
          summaryExplanation,
          duplicateCheck: normalizedDuplicate,
          suggestedAlternativeUnit: null,
          suggestedAlternativeTopicId: null,
          suggestedAlternativeTopicLabel: null,
          suggestedAlternativeCloId: null,
          suggestedAlternativeCloCode: null,
          unavailableReason: undefined,
        }
      : {
          ...verification,
          status: authoritativeStatus,
          jobStatus: resolvedJobStatus,
          summaryExplanation,
          duplicateCheck: normalizedDuplicate,
        };

  const displayedStatus: DisplayedVerificationStatus = isActiveFacultyRetention(baseReconciled)
    ? 'retained_by_faculty'
    : baseReconciled.status;

  return {
    ...baseReconciled,
    displayedStatus,
  };
}

/**
 * Returns true if reconciling a stored verification record changes its status, displayedStatus,
 * or explanation (e.g., an old stored `review_recommended` that was retained with justification
 * or whose individual checks are all `aligned`).
 */
export function hasStaleVerificationAggregate(
  verification?: QuestionVerificationRecord | null
): boolean {
  if (!verification) return false;
  const reconciled = reconcileVerificationRecord(verification);
  return (
    reconciled.status !== verification.status ||
    reconciled.displayedStatus !== verification.displayedStatus ||
    reconciled.summaryExplanation !== verification.summaryExplanation ||
    (reconciled.status === 'aligned' &&
      Boolean(
        verification.suggestedAlternativeUnit ||
          verification.suggestedAlternativeTopicId ||
          verification.suggestedAlternativeCloId
      ))
  );
}

/**
 * Human-readable canonical label for every DisplayedVerificationStatus, VerificationStatus,
 * and IndividualCheckStatus.
 */
export function getVerificationStatusLabel(
  status: DisplayedVerificationStatus | VerificationStatus | IndividualCheckStatus,
  compact = false
): string {
  switch (status) {
    case 'verification_pending':
      return compact ? 'Pending' : 'Verification Pending';
    case 'verification_in_progress':
      return compact ? 'Verifying…' : 'Verification in Progress';
    case 'retained_by_faculty':
      return compact ? 'Retained' : 'Retained by Faculty';
    case 'aligned':
      return 'Aligned';
    case 'review_recommended':
      return compact ? 'Review' : 'Review Recommended';
    case 'mismatch_detected':
      return compact ? 'Mismatch' : 'Mismatch Detected';
    case 'not_fully_verified':
      return compact ? 'Pending' : 'Not Fully Verified';
    case 'verification_failed':
      return compact ? 'Failed' : 'Verification Failed';
    case 'not_configured':
      return 'Not Configured';
    case 'not_applicable':
      return compact ? 'N/A' : 'Not Applicable';
    case 'not_yet_verified':
    default:
      return compact ? 'Unverified' : 'Not Yet Verified';
  }
}

/**
 * Human-readable canonical label for the Faculty Decision field.
 */
export function getFacultyDecisionLabel(action?: FacultyDecisionAction | null): string {
  switch (action) {
    case 'retained_with_justification':
      return 'Retained with Justification';
    case 'mapping_corrected':
    case 'mapping_reviewed':
      return 'Mapping Corrected';
    case 'question_edited':
      return 'Question Edited';
    case 'not_reviewed':
    default:
      return 'Not Reviewed';
  }
}
