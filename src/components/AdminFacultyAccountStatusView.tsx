import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Flag,
  History,
  KeyRound,
  MailCheck,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AuthUser,
  FacultyAccountAuditAction,
  FacultyAccountAuditEvent,
  FacultyAuthSignal,
  FacultyProfile,
  FacultyRegistrationIndexMeta,
  FacultyUidClaim,
} from '../types/exam';
import {
  buildAdminGovernanceProfileUpdate,
  buildAdminRetainAndRepairClaimBundle,
  buildAdminUnlinkAndRemoveClaimBundle,
  buildFacultyUidClaimBackfillReport,
  buildLegacyProfileNormalizationPlan,
  buildLegacyProfilesBackupJson,
  buildUidClaimBackfillBackupJson,
  classifyFacultyAccountStatuses,
  executeAdminRetainAndRepairUidClaim,
  executeAdminUidClaimBackfill,
  executeAdminUnlinkAndRemoveUidClaim,
  fetchAllFacultyAuthSignals,
  fetchAllFacultyProfilesFromServer,
  fetchAllFacultyUidClaims,
  fetchFacultyAccountAuditHistory,
  fetchFacultyRegistrationIndexMeta,
  recordFacultyAccountAuditEvent,
  type FacultyAccountStatusRow,
  type FetchFacultyProfilesFromServerResult,
} from '../services/facultyAccountGovernance';
import {
  buildFacultyMasterDiagnosticReport,
  type FacultyRegistrationIndexSyncPreview,
} from '../services/facultyIdentity';
import { organizeFacultyDirectory } from '../services/facultyDirectory';
import { syncEngine } from '../services/syncEngine';

interface AdminFacultyAccountStatusViewProps {
  user: AuthUser;
  facultyProfiles: FacultyProfile[];
  cloudSyncEnabled: boolean;
  onSaveFacultyProfile: (profile: FacultyProfile) => Promise<void>;
  onNormalizeLegacyProfiles?: (profiles: FacultyProfile[]) => Promise<void>;
  onRefreshProfiles: () => Promise<void>;
}

type StatusFilterTab =
  | 'all'
  | 'active'
  | 'awaiting_link'
  | 'pending_verification'
  | 'not_registered'
  | 'conflicts'
  | 'suspended'
  | 'inactive';

type GovernanceActionType =
  | 'marked_for_review'
  | 'review_cleared'
  | 'access_suspended'
  | 'access_restored';

interface PendingActionModal {
  row: FacultyAccountStatusRow;
  action: GovernanceActionType;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatAuditActionLabel(action: FacultyAccountAuditAction): string {
  switch (action) {
    case 'self_registration_linked':
      return 'Self-Registration Linked';
    case 'registration_conflict':
      return 'Registration Conflict';
    case 'marked_for_review':
      return 'Marked for Review';
    case 'review_cleared':
      return 'Review Cleared';
    case 'access_suspended':
      return 'Access Suspended';
    case 'access_restored':
      return 'Access Restored';
    case 'uid_claim_repaired':
      return 'UID Claim Repaired';
    case 'uid_claim_unlinked':
      return 'Profile Unlinked & Claim Removed';
  }
}

export const AdminFacultyAccountStatusView: React.FC<AdminFacultyAccountStatusViewProps> = ({
  user,
  facultyProfiles,
  cloudSyncEnabled,
  onSaveFacultyProfile,
  onNormalizeLegacyProfiles,
  onRefreshProfiles,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilterTab>('all');
  const [refreshing, setRefreshing] = useState(false);

  // Governance action modal
  const [pendingAction, setPendingAction] = useState<PendingActionModal | null>(null);
  const [actionNote, setActionNote] = useState('');
  const [applyingAction, setApplyingAction] = useState(false);

  // Controlled Admin legacy identity normalization modal (adds normalizedEmail / trims legacy facultyCode without touching statuses)
  const [normalizeModalOpen, setNormalizeModalOpen] = useState(false);
  const [applyingNormalization, setApplyingNormalization] = useState(false);

  // On-demand Admin UID Claim Registry audit & idempotent backfill modal (never auto-runs on startup)
  const [uidClaimsModalOpen, setUidClaimsModalOpen] = useState(false);
  const [existingUidClaims, setExistingUidClaims] = useState<FacultyUidClaim[]>([]);
  const [loadingUidClaims, setLoadingUidClaims] = useState(false);
  const [uidClaimsError, setUidClaimsError] = useState<string | null>(null);
  const [runningUidBackfill, setRunningUidBackfill] = useState(false);

  // Controlled Admin UID claim repair confirmation state (Retain & Repair vs Deliberately Unlink & Remove)
  const [pendingClaimRepair, setPendingClaimRepair] = useState<{
    uid: string;
    existingClaim: FacultyUidClaim;
    linkedProfile: FacultyProfile | null;
    canRetainAndRepair: boolean;
    retainDisabledReason?: string;
    mode: 'retain_and_repair' | 'unlink_and_remove';
  } | null>(null);
  const [claimRepairReason, setClaimRepairReason] = useState('');
  const [applyingClaimRepair, setApplyingClaimRepair] = useState(false);

  // Audit history panel
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditEvents, setAuditEvents] = useState<FacultyAccountAuditEvent[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  // Authoritative JWT-verified Firebase Auth lifecycle signals & Registration Lookup Index metadata
  const [authSignals, setAuthSignals] = useState<FacultyAuthSignal[]>([]);
  const [authSignalsComplete, setAuthSignalsComplete] = useState(true);
  const [authSignalsError, setAuthSignalsError] = useState<string | null>(null);
  const [indexMeta, setIndexMeta] = useState<FacultyRegistrationIndexMeta | null>(null);
  const [loadingSyncPreview, setLoadingSyncPreview] = useState(false);
  const [pendingSyncPreview, setPendingSyncPreview] =
    useState<FacultyRegistrationIndexSyncPreview | null>(null);
  const [syncPreviewError, setSyncPreviewError] = useState<string | null>(null);
  const [syncingIndex, setSyncingIndex] = useState(false);

  // Authoritative server-paginated Faculty Master snapshot for read-only diagnostics
  const [serverProfilesSnapshot, setServerProfilesSnapshot] =
    useState<FetchFacultyProfilesFromServerResult | null>(null);

  // On-demand Identity Diagnostics & Registration Index modal (strictly read-only diagnostic report)
  const [diagnosticsModalOpen, setDiagnosticsModalOpen] = useState(false);

  // Feedback banner
  const [banner, setBanner] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const effectiveProfiles = useMemo(
    () =>
      cloudSyncEnabled && serverProfilesSnapshot?.complete
        ? serverProfilesSnapshot.profiles
        : facultyProfiles,
    [cloudSyncEnabled, serverProfilesSnapshot, facultyProfiles]
  );

  const { rows, summary } = useMemo(
    () => classifyFacultyAccountStatuses(effectiveProfiles, authSignals),
    [effectiveProfiles, authSignals]
  );

  const diagnosticReport = useMemo(() => {
    const base = buildFacultyMasterDiagnosticReport({
      profiles: effectiveProfiles,
      uidClaims: existingUidClaims,
      authSignals,
    });
    if (cloudSyncEnabled && serverProfilesSnapshot?.complete) {
      const combinedRepeatedCount =
        serverProfilesSnapshot.repeatedInputCount + base.repeatedInputCount;
      const combinedRepeatedDocIds = Array.from(
        new Set([...serverProfilesSnapshot.repeatedDocumentIds, ...base.repeatedDocumentIds])
      ).sort();
      return {
        ...base,
        rawInputCount: serverProfilesSnapshot.rawInputCount,
        repeatedInputCount: combinedRepeatedCount,
        repeatedDocumentIds: combinedRepeatedDocIds,
      };
    }
    return base;
  }, [effectiveProfiles, existingUidClaims, authSignals, cloudSyncEnabled, serverProfilesSnapshot]);

  const normalizationPlan = useMemo(
    () => buildLegacyProfileNormalizationPlan(facultyProfiles, user),
    [facultyProfiles, user]
  );

  const uidClaimReport = useMemo(
    () => buildFacultyUidClaimBackfillReport(facultyProfiles, existingUidClaims, user),
    [facultyProfiles, existingUidClaims, user]
  );

  const linkedAccountCount = useMemo(
    () => rows.filter((r) => r.linkageStatus === 'linked').length,
    [rows]
  );

  const rowByProfileId = useMemo(
    () => new Map(rows.map((row) => [row.profile.id, row])),
    [rows]
  );

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusFilter === 'active' && row.activationStatus !== 'active') return false;
      if (
        statusFilter === 'awaiting_link' &&
        row.activationStatus !== 'verified_awaiting_link'
      ) {
        return false;
      }
      if (
        statusFilter === 'pending_verification' &&
        row.activationStatus !== 'pending_verification'
      ) {
        return false;
      }
      if (statusFilter === 'not_registered' && row.activationStatus !== 'not_registered') {
        return false;
      }
      if (
        statusFilter === 'conflicts' &&
        row.activationStatus !== 'requires_review' &&
        !row.hasConflict
      ) {
        return false;
      }
      if (statusFilter === 'suspended' && row.activationStatus !== 'suspended') return false;
      if (statusFilter === 'inactive' && row.activationStatus !== 'inactive') return false;

      if (!q) return true;
      return (
        row.facultyCode.toLowerCase().includes(q) ||
        row.profile.fullName.toLowerCase().includes(q) ||
        row.email.toLowerCase().includes(q) ||
        row.profile.department.toLowerCase().includes(q) ||
        row.profile.designation.toLowerCase().includes(q) ||
        (row.profile.authUid || '').toLowerCase().includes(q)
      );
    });
  }, [rows, searchQuery, statusFilter]);

  // Organize filtered faculty accounts using the exact same department & designation hierarchy as Faculty Master
  const organizedDirectory = useMemo(
    () => organizeFacultyDirectory(filteredRows.map((r) => r.profile)),
    [filteredRows]
  );

  const loadAuditHistory = useCallback(async () => {
    if (!cloudSyncEnabled) return;
    setLoadingAudit(true);
    setAuditError(null);
    try {
      const events = await fetchFacultyAccountAuditHistory(50);
      setAuditEvents(events);
    } catch (err) {
      setAuditError(
        err instanceof Error ? err.message : 'Unable to load registration and access audit history.'
      );
    } finally {
      setLoadingAudit(false);
    }
  }, [cloudSyncEnabled]);

  const loadAuthSignalsAndIndexMeta = useCallback(async () => {
    if (!cloudSyncEnabled) return;
    const [signalsResult, meta, serverProfilesResult] = await Promise.all([
      fetchAllFacultyAuthSignals({ pageSize: 200 }),
      fetchFacultyRegistrationIndexMeta().catch(() => null),
      fetchAllFacultyProfilesFromServer({ pageSize: 250 }),
    ]);
    setAuthSignals(signalsResult.signals);
    setAuthSignalsComplete(signalsResult.complete);
    setAuthSignalsError(signalsResult.complete ? null : signalsResult.error);
    setIndexMeta(meta);
    setServerProfilesSnapshot(serverProfilesResult);
  }, [cloudSyncEnabled]);

  useEffect(() => {
    if (cloudSyncEnabled) {
      void loadAuthSignalsAndIndexMeta();
    }
  }, [cloudSyncEnabled, loadAuthSignalsAndIndexMeta]);

  useEffect(() => {
    if (auditOpen && cloudSyncEnabled) {
      void loadAuditHistory();
    }
  }, [auditOpen, cloudSyncEnabled, loadAuditHistory]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setBanner(null);
    try {
      await Promise.all([
        onRefreshProfiles(),
        cloudSyncEnabled ? loadAuthSignalsAndIndexMeta() : Promise.resolve(),
      ]);
      if (auditOpen && cloudSyncEnabled) {
        await loadAuditHistory();
      }
      setBanner({
        type: 'info',
        message: 'Faculty account linkage and verification statuses refreshed from Firestore.',
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to refresh account statuses.',
      });
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenDiagnosticsModal = () => {
    setPendingSyncPreview(null);
    setSyncPreviewError(null);
    setDiagnosticsModalOpen(true);
    if (cloudSyncEnabled) {
      void Promise.all([loadAuthSignalsAndIndexMeta(), loadUidClaimsAudit()]);
    }
  };

  const handleRequestSyncPreview = async () => {
    if (!cloudSyncEnabled) return;
    setLoadingSyncPreview(true);
    setSyncPreviewError(null);
    setPendingSyncPreview(null);
    try {
      const preview = await syncEngine.previewFacultyRegistrationIndexSync(facultyProfiles, user);
      setPendingSyncPreview(preview);
    } catch (err) {
      setSyncPreviewError(
        err instanceof Error
          ? err.message
          : 'Unable to calculate Registration Lookup Index synchronization summary.'
      );
    } finally {
      setLoadingSyncPreview(false);
    }
  };

  const handleConfirmSyncRegistrationIndex = async () => {
    if (!cloudSyncEnabled || !pendingSyncPreview) return;
    setSyncingIndex(true);
    setSyncPreviewError(null);
    setBanner(null);
    try {
      const res = await syncEngine.syncFacultyRegistrationIndex(
        facultyProfiles,
        user,
        pendingSyncPreview
      );
      setPendingSyncPreview(null);
      await loadAuthSignalsAndIndexMeta();
      setBanner({
        type: 'success',
        message: `Synchronized Registration Lookup Index (${res.indexedCount} unique lookup entr${
          res.indexedCount === 1 ? 'y' : 'ies'
        } written${
          res.removedStaleCount > 0 ? `, ${res.removedStaleCount} stale document(s) removed` : ''
        }). Faculty Master records were not modified.`,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Unable to synchronize Registration Lookup Index.';
      setSyncPreviewError(message);
      setBanner({
        type: 'error',
        message,
      });
    } finally {
      setSyncingIndex(false);
    }
  };

  const handleDownloadDiagnosticReport = () => {
    const json = JSON.stringify(
      {
        purpose: 'SRMCOP ExamSuite Read-Only Faculty Master & Registration Identity Diagnostic Report',
        registrationIndexStatus: indexMeta
          ? {
              initialized: indexMeta.initialized,
              indexedCount: indexMeta.indexedCount,
              profileCount: indexMeta.profileCount,
              updatedAt: indexMeta.updatedAt,
            }
          : { initialized: false },
        report: diagnosticReport,
      },
      null,
      2
    );
    const blob = new Blob([json], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `srmcop_faculty_identity_diagnostics_${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const openActionModal = (row: FacultyAccountStatusRow, action: GovernanceActionType) => {
    setPendingAction({ row, action });
    setActionNote(row.profile.reviewNote || '');
  };

  const handleConfirmGovernanceAction = async () => {
    if (!pendingAction) return;
    setApplyingAction(true);
    setBanner(null);
    try {
      const { updatedProfile, auditEvent } = buildAdminGovernanceProfileUpdate({
        profile: pendingAction.row.profile,
        action: pendingAction.action,
        adminUser: user,
        reason: actionNote,
      });

      await onSaveFacultyProfile(updatedProfile);

      if (cloudSyncEnabled) {
        try {
          await recordFacultyAccountAuditEvent(auditEvent);
        } catch {
          // Profile governance update succeeded; audit write failure is non-blocking
        }
        if (auditOpen) {
          await loadAuditHistory();
        }
      }

      const labelMap: Record<GovernanceActionType, string> = {
        marked_for_review: `Marked ${updatedProfile.fullName} (${updatedProfile.facultyCode}) for Administrator review. Portal access is paused until review is cleared.`,
        review_cleared: `Cleared Administrator review flag for ${updatedProfile.fullName} (${updatedProfile.facultyCode}).`,
        access_suspended: `Suspended portal access for ${updatedProfile.fullName} (${updatedProfile.facultyCode}). Firestore security rules now immediately block access.`,
        access_restored: `Restored portal access eligibility for ${updatedProfile.fullName} (${updatedProfile.facultyCode}).`,
      };

      setBanner({
        type: 'success',
        message: labelMap[pendingAction.action],
      });
      setPendingAction(null);
      setActionNote('');
    } catch (err) {
      setBanner({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to update faculty account governance status.',
      });
    } finally {
      setApplyingAction(false);
    }
  };

  const handleDownloadBackup = () => {
    const json = buildLegacyProfilesBackupJson(facultyProfiles);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `srmcop_faculty_profiles_backup_${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const loadUidClaimsAudit = useCallback(async () => {
    if (!cloudSyncEnabled) return;
    setLoadingUidClaims(true);
    setUidClaimsError(null);
    try {
      const claims = await fetchAllFacultyUidClaims(500);
      setExistingUidClaims(claims);
    } catch (err) {
      setUidClaimsError(
        err instanceof Error
          ? err.message
          : 'Unable to load /facultyUidClaims registry from Firestore.'
      );
    } finally {
      setLoadingUidClaims(false);
    }
  }, [cloudSyncEnabled]);

  const handleOpenUidClaimsModal = () => {
    setUidClaimsModalOpen(true);
    void loadUidClaimsAudit();
  };

  const handleDownloadUidClaimsBackup = () => {
    const json = buildUidClaimBackfillBackupJson(
      facultyProfiles,
      existingUidClaims,
      uidClaimReport
    );
    const blob = new Blob([json], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `srmcop_uid_claims_backup_${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleRunUidClaimBackfill = async () => {
    if (uidClaimReport.cleanBackfillCandidates.length === 0) return;
    setRunningUidBackfill(true);
    setUidClaimsError(null);
    setBanner(null);
    try {
      const result = await executeAdminUidClaimBackfill(uidClaimReport.cleanBackfillCandidates);
      await loadUidClaimsAudit();
      if (result.failedCount > 0) {
        setUidClaimsError(
          `Created ${result.createdCount} claim(s), skipped ${result.skippedExistingCount} existing, failed ${result.failedCount} (${result.errors
            .slice(0, 3)
            .map((e) => `${e.facultyCode}: ${e.error}`)
            .join('; ')}).`
        );
      } else {
        setBanner({
          type: 'success',
          message: `UID Claim Registry backfill completed: ${result.createdCount} clean claim${
            result.createdCount === 1 ? '' : 's'
          } created${
            result.skippedExistingCount > 0
              ? `, ${result.skippedExistingCount} already existed (skipped)`
              : ''
          }.${
            uidClaimReport.hasConflicts
              ? ' Conflicted/duplicate UID records were left untouched for manual review.'
              : ''
          }`,
        });
      }
    } catch (err) {
      setUidClaimsError(
        err instanceof Error ? err.message : 'Unable to execute UID claim backfill.'
      );
    } finally {
      setRunningUidBackfill(false);
    }
  };

  const openClaimRepairDialog = (params: {
    uid: string;
    existingClaim: FacultyUidClaim;
    linkedProfile: FacultyProfile | null;
  }) => {
    const { uid, existingClaim, linkedProfile } = params;
    const profilesHoldingUid = facultyProfiles.filter((p) => (p.authUid || '').trim() === uid);
    const originalClaimedProfile =
      facultyProfiles.find((p) => p.id === existingClaim.facultyProfileId) ?? null;

    let canRetainAndRepair = false;
    let retainDisabledReason: string | undefined;

    if (profilesHoldingUid.length > 1) {
      retainDisabledReason =
        'Multiple Faculty Master profiles currently share this UID. Resolve duplicate UID mappings manually before repairing the claim.';
    } else if (!linkedProfile || (linkedProfile.authUid || '').trim() !== uid) {
      retainDisabledReason =
        'No Faculty Master profile currently holds this UID. Only removing the orphaned claim is applicable.';
    } else if (
      originalClaimedProfile &&
      originalClaimedProfile.id !== linkedProfile.id &&
      (originalClaimedProfile.authUid || '').trim() === uid
    ) {
      retainDisabledReason =
        'The originally claimed profile still retains this UID. Unlink the duplicate profile first.';
    } else {
      const check = buildAdminRetainAndRepairClaimBundle({
        uid,
        profile: linkedProfile,
        existingClaim,
        adminUser: user,
      });
      if (check.ok) {
        canRetainAndRepair = true;
      } else {
        retainDisabledReason = check.error;
      }
    }

    setUidClaimsError(null);
    setClaimRepairReason('');
    setPendingClaimRepair({
      uid,
      existingClaim,
      linkedProfile,
      canRetainAndRepair,
      retainDisabledReason,
      mode: canRetainAndRepair ? 'retain_and_repair' : 'unlink_and_remove',
    });
  };

  const handleConfirmClaimRepair = async () => {
    if (!pendingClaimRepair) return;
    setApplyingClaimRepair(true);
    setUidClaimsError(null);
    setBanner(null);

    try {
      if (pendingClaimRepair.mode === 'retain_and_repair') {
        if (!pendingClaimRepair.linkedProfile) {
          setUidClaimsError('No linked Faculty Master profile is available for Retain & Repair.');
          return;
        }
        const built = buildAdminRetainAndRepairClaimBundle({
          uid: pendingClaimRepair.uid,
          profile: pendingClaimRepair.linkedProfile,
          existingClaim: pendingClaimRepair.existingClaim,
          adminUser: user,
          reason: claimRepairReason,
        });
        if (!built.ok) {
          setUidClaimsError(built.error);
          return;
        }
        const exec = await executeAdminRetainAndRepairUidClaim(built.bundle);
        if (!exec.ok) {
          setUidClaimsError(exec.error);
          return;
        }
        await Promise.all([
          onRefreshProfiles(),
          loadUidClaimsAudit(),
          auditOpen ? loadAuditHistory() : Promise.resolve(),
        ]);
        setBanner({
          type: 'success',
          message: `Repaired UID claim for ${built.bundle.repairedClaim.facultyCode} (${pendingClaimRepair.uid}) and recorded an audit event.`,
        });
      } else {
        const built = buildAdminUnlinkAndRemoveClaimBundle({
          uid: pendingClaimRepair.uid,
          profile: pendingClaimRepair.linkedProfile,
          existingClaim: pendingClaimRepair.existingClaim,
          adminUser: user,
          reason: claimRepairReason,
        });
        if (!built.ok) {
          setUidClaimsError(built.error);
          return;
        }
        const exec = await executeAdminUnlinkAndRemoveUidClaim(built.bundle);
        if (!exec.ok) {
          setUidClaimsError(exec.error);
          return;
        }
        await Promise.all([
          onRefreshProfiles(),
          loadUidClaimsAudit(),
          auditOpen ? loadAuditHistory() : Promise.resolve(),
        ]);
        setBanner({
          type: 'success',
          message: built.bundle.profileToUnlink
            ? `Unlinked ${built.bundle.auditEvent.facultyCode}, removed /facultyUidClaims/${pendingClaimRepair.uid}, and recorded an audit event atomically.`
            : `Removed orphaned UID claim /facultyUidClaims/${pendingClaimRepair.uid} and recorded an audit event.`,
        });
      }

      setPendingClaimRepair(null);
      setClaimRepairReason('');
    } catch (err) {
      setUidClaimsError(
        err instanceof Error ? err.message : 'Unable to apply controlled UID claim repair.'
      );
    } finally {
      setApplyingClaimRepair(false);
    }
  };

  const handleApplyLegacyNormalization = async () => {
    if (!onNormalizeLegacyProfiles || normalizationPlan.safeToApply.length === 0) return;
    setApplyingNormalization(true);
    setBanner(null);
    try {
      await onNormalizeLegacyProfiles(normalizationPlan.safeToApply);
      setNormalizeModalOpen(false);
      setBanner({
        type: 'success',
        message: `Normalized lookup indexes for ${normalizationPlan.safeToApply.length} Faculty Master record${
          normalizationPlan.safeToApply.length === 1 ? '' : 's'
        } while preserving original emails, document IDs, and account statuses.${
          normalizationPlan.blockedItems.length > 0
            ? ` ${normalizationPlan.blockedItems.length} conflicted record(s) were skipped for manual review.`
            : ''
        }`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to apply Faculty Master identity index normalization.',
      });
    } finally {
      setApplyingNormalization(false);
    }
  };

  const filterTabs: Array<{ id: StatusFilterTab; label: string }> = [
    { id: 'all', label: `All (${summary.total})` },
    { id: 'active', label: `Active (${summary.linkedActive})` },
    ...(summary.verifiedAwaitingLink > 0
      ? [{ id: 'awaiting_link' as const, label: `Verified / Awaiting Link (${summary.verifiedAwaitingLink})` }]
      : []),
    ...(summary.pendingVerification > 0
      ? [{ id: 'pending_verification' as const, label: `Pending Verification (${summary.pendingVerification})` }]
      : []),
    { id: 'not_registered', label: `Not Registered (${summary.notRegistered})` },
    { id: 'conflicts', label: `Conflict (${summary.requiresReviewOrConflict})` },
    { id: 'suspended', label: `Suspended (${summary.suspended})` },
    ...(summary.inactive > 0 ? [{ id: 'inactive' as const, label: `Inactive (${summary.inactive})` }] : []),
  ];

  return (
    <div className="space-y-5">
      {/* Header Action Bar (Aligned with Faculty Master) */}
      <div className="no-print glass-panel rounded-2xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4.5 h-4.5 text-[#3975E8]" />
            </div>
            <h1 className="font-display text-xl sm:text-[22px] font-bold text-[#172554] tracking-tight leading-tight">
              Faculty Account Status
            </h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleOpenDiagnosticsModal}
            className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium text-[#172554] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ShieldAlert
              className={`w-3.5 h-3.5 ${
                diagnosticReport.hasIssues || (cloudSyncEnabled && !indexMeta?.initialized)
                  ? 'text-amber-600'
                  : 'text-[#3975E8]'
              }`}
            />
            <span>Identity Diagnostics</span>
          </button>
          {cloudSyncEnabled && (
            <button
              type="button"
              onClick={handleOpenUidClaimsModal}
              className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium text-[#172554] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5 text-[#3975E8]" />
              <span>UID Claim Registry</span>
            </button>
          )}
          {onNormalizeLegacyProfiles && normalizationPlan.items.length > 0 && (
            <button
              type="button"
              onClick={() => setNormalizeModalOpen(true)}
              className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium text-amber-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-600" />
              <span>Normalize Lookup Index ({normalizationPlan.items.length})</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#3975E8] ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Refreshing…' : 'Refresh Status'}</span>
          </button>
          <button
            type="button"
            onClick={() => setAuditOpen((prev) => !prev)}
            className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <History className="w-3.5 h-3.5 text-[#5A67E8]" />
            <span>Audit History</span>
            {auditOpen ? (
              <ChevronUp className="w-3.5 h-3.5 text-[#64748B]" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B]" />
            )}
          </button>
        </div>
      </div>

      {/* Incomplete Auth Signal Pagination Warning Banner */}
      {cloudSyncEnabled && !authSignalsComplete && (
        <div
          role="alert"
          className="rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border bg-amber-50/90 border-amber-300 text-amber-950 text-[12.5px]"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-semibold">
                Incomplete Firebase Auth Signal Retrieval — Registration Status Report May Be Partial
              </div>
              <p className="text-[12px] text-amber-900">
                {authSignalsError ||
                  'One or more pages of /facultyAuthSignals failed to load from Firestore.'}{' '}
                Pending-verification and unlinked Auth account counts may be incomplete until all
                pages load successfully.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadAuthSignalsAndIndexMeta()}
            className="glass-btn px-3 py-1.5 rounded-xl text-[12px] font-semibold text-amber-950 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 text-amber-700" />
            <span>Retry Load</span>
          </button>
        </div>
      )}

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`rounded-2xl px-4 py-3 flex items-center justify-between gap-3 border text-[13px] ${
            banner.type === 'success'
              ? 'bg-emerald-50/85 border-emerald-200 text-emerald-900'
              : banner.type === 'error'
              ? 'bg-rose-50/85 border-rose-200 text-rose-900'
              : 'bg-blue-50/85 border-blue-200 text-[#172554]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {banner.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            ) : (
              <CheckCircle2
                className={`w-4 h-4 shrink-0 ${
                  banner.type === 'success' ? 'text-emerald-600' : 'text-[#3975E8]'
                }`}
              />
            )}
            <span className="font-medium">{banner.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="p-1 rounded-lg hover:bg-white/60 transition cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Summary KPI Strip (Aligned with Faculty Master) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
        <div className="glass-panel rounded-2xl p-4">
          <p className="text-[11.5px] font-medium text-[#64748B] uppercase tracking-wider">
            Total Accounts
          </p>
          <p className="text-2xl font-bold text-[#172554] tabular-nums mt-1">{summary.total}</p>
          <p className="text-[11.5px] text-[#64748B] mt-0.5">Faculty Master profiles</p>
        </div>
        <div className="glass-panel rounded-2xl p-4">
          <p className="text-[11.5px] font-medium text-[#64748B] uppercase tracking-wider">
            Active &amp; Linked
          </p>
          <p className="text-2xl font-bold text-emerald-700 tabular-nums mt-1">
            {summary.linkedActive}
          </p>
          <p className="text-[11.5px] text-[#64748B] mt-0.5">
            {linkedAccountCount} UID linked total
          </p>
        </div>
        <div className="glass-panel rounded-2xl p-4">
          <p className="text-[11.5px] font-medium text-[#64748B] uppercase tracking-wider">
            Not Registered
          </p>
          <p className="text-2xl font-bold text-[#3975E8] tabular-nums mt-1">
            {summary.notRegistered}
          </p>
          <p className="text-[11.5px] text-[#64748B] mt-0.5">
            {summary.pendingVerification + summary.verifiedAwaitingLink > 0
              ? `${summary.pendingVerification} pending · ${summary.verifiedAwaitingLink} awaiting link`
              : 'No linked Auth account'}
          </p>
        </div>
        <div className="glass-panel rounded-2xl p-4">
          <p className="text-[11.5px] font-medium text-[#64748B] uppercase tracking-wider">
            Conflicts
          </p>
          <p className="text-2xl font-bold text-amber-700 tabular-nums mt-1">
            {summary.requiresReviewOrConflict}
          </p>
          <p className="text-[11.5px] text-[#64748B] mt-0.5">Requires Admin review</p>
        </div>
        <div className="glass-panel rounded-2xl p-4">
          <p className="text-[11.5px] font-medium text-[#64748B] uppercase tracking-wider">
            Suspended
          </p>
          <p className="text-2xl font-bold text-rose-700 tabular-nums mt-1">{summary.suspended}</p>
          <p className="text-[11.5px] text-[#64748B] mt-0.5">Access blocked</p>
        </div>
      </div>

      {/* Registration & Access Audit History Drawer */}
      {auditOpen && (
        <section className="glass-panel rounded-2xl overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-white/80 bg-white/55 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-[#5A67E8]" />
              <h3 className="text-[14.5px] font-semibold text-[#172554]">
                Registration &amp; Access Audit History
              </h3>
            </div>
            {cloudSyncEnabled && (
              <button
                type="button"
                onClick={() => void loadAuditHistory()}
                disabled={loadingAudit}
                className="text-[12px] font-medium text-[#3975E8] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? 'animate-spin' : ''}`} />
                <span>Reload</span>
              </button>
            )}
          </div>

          {!cloudSyncEnabled ? (
            <div className="p-5 text-[12.5px] text-[#64748B]">
              Sign in with an Administrator Firebase account to view Firestore registration and
              access audit logs.
            </div>
          ) : auditError ? (
            <div className="p-5 text-[12.5px] text-rose-700 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{auditError}</span>
            </div>
          ) : loadingAudit ? (
            <div className="p-5 text-[12.5px] text-[#64748B]">Loading audit history…</div>
          ) : auditEvents.length === 0 ? (
            <div className="p-5 text-[12.5px] text-[#64748B]">
              No self-registration linking or access governance events recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/70 bg-white/45 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-4">Event</th>
                    <th className="py-2.5 px-4">Faculty ID &amp; Email</th>
                    <th className="py-2.5 px-4">Actor</th>
                    <th className="py-2.5 px-4">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/60 text-[12px]">
                  {auditEvents.map((evt) => (
                    <tr key={evt.id} className="hover:bg-white/50">
                      <td className="py-2.5 px-4 whitespace-nowrap text-[#64748B] tabular-nums">
                        {formatDateTime(evt.createdAt)}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap font-semibold text-[#172554]">
                        {formatAuditActionLabel(evt.action)}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-[#172554]">{evt.facultyCode}</div>
                        <div className="text-[11px] text-[#64748B]">{evt.facultyEmail}</div>
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap text-[#475569]">
                        {evt.actorName}{' '}
                        <span className="text-[11px] text-[#64748B]">({evt.actorRole})</span>
                      </td>
                      <td className="py-2.5 px-4 text-[#475569] max-w-md">
                        {evt.reason || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Search & Status Filter Bar (Aligned with Faculty Master) */}
      <div className="glass-panel rounded-2xl p-4 flex flex-col gap-3">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by Faculty ID, name, institutional email, department..."
              className="glass-input w-full pl-9 pr-3 py-2 rounded-xl text-[13px]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 bg-white/55 p-1 rounded-xl border border-white/80">
            {filterTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-[12px] font-medium transition whitespace-nowrap cursor-pointer ${
                  statusFilter === tab.id
                    ? 'bg-gradient-to-r from-[#3975E8] to-[#7657E8] text-white shadow-sm'
                    : 'text-[#64748B] hover:text-[#172554]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {organizedDirectory.totalFacultyCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/60 text-[12px] text-[#64748B]">
            <span>
              Showing{' '}
              <strong className="text-[#172554] tabular-nums">
                {organizedDirectory.totalFacultyCount}
              </strong>{' '}
              account{organizedDirectory.totalFacultyCount === 1 ? '' : 's'} across{' '}
              <strong className="text-[#172554] tabular-nums">
                {organizedDirectory.departmentCount}
              </strong>{' '}
              department{organizedDirectory.departmentCount === 1 ? '' : 's'}
            </span>
            <span>Ordered department-wise · Highest to lowest designation · A–Z by name</span>
          </div>
        )}
      </div>

      {/* Empty States or Department-wise Grouped Account Tables */}
      {facultyProfiles.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center">
          <div className="w-12 h-12 rounded-2xl icon-glass-blue flex items-center justify-center mx-auto mb-3">
            <Users className="w-6 h-6 text-[#3975E8]" />
          </div>
          <h3 className="text-[15px] font-semibold text-[#172554]">No Faculty Master Records</h3>
          <p className="text-[13px] text-[#64748B] max-w-md mx-auto mt-1">
            Add or import faculty profiles in Faculty Master first. Once records exist, faculty
            members can self-register and verify their institutional email to activate access.
          </p>
        </div>
      ) : organizedDirectory.groups.length === 0 ? (
        <div className="glass-panel rounded-2xl p-8 text-center">
          <p className="text-[13.5px] font-medium text-[#172554]">
            No faculty account records match the current search or status filter.
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setStatusFilter('all');
            }}
            className="mt-2.5 text-[12.5px] font-medium text-[#3975E8] hover:underline cursor-pointer"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {organizedDirectory.groups.map((group) => (
            <section
              key={group.departmentKey}
              className="glass-panel rounded-2xl overflow-hidden"
            >
              {/* Department Section Header (Aligned with Faculty Master) */}
              <div className="px-4 sm:px-5 py-3.5 border-b border-white/80 bg-white/55 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
                    <Building2 className="w-4 h-4 text-[#3975E8]" />
                  </div>
                  <h3 className="text-[15px] font-semibold text-[#172554] leading-snug truncate">
                    {group.departmentName}{' '}
                    <span className="font-normal text-[#64748B]">–</span>{' '}
                    <span className="text-[#3975E8] tabular-nums">
                      {group.members.length} Faculty
                    </span>
                  </h3>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/70 bg-white/45 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                      <th className="py-3 px-4 whitespace-nowrap">Faculty ID</th>
                      <th className="py-3 px-4 whitespace-nowrap">Faculty Name</th>
                      <th className="py-3 px-4 whitespace-nowrap">Institutional Email</th>
                      <th className="py-3 px-4 whitespace-nowrap">Department</th>
                      <th className="py-3 px-4 whitespace-nowrap">Account Linkage</th>
                      <th className="py-3 px-4 whitespace-nowrap">Verification Status</th>
                      <th className="py-3 px-4 whitespace-nowrap">Access Status</th>
                      <th className="py-3 px-4 whitespace-nowrap">Updated</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/60 text-[13px]">
                    {group.members.map(({ profile }) => {
                      const row = rowByProfileId.get(profile.id);
                      if (!row) return null;
                      const isSuspended = profile.accountStatus === 'suspended';
                      const isMarkedForReview = profile.accountStatus === 'requires_review';

                      return (
                        <tr
                          key={profile.id}
                          className={`transition hover:bg-white/60 ${
                            isSuspended
                              ? 'bg-rose-50/45'
                              : row.hasConflict || isMarkedForReview
                              ? 'bg-amber-50/45'
                              : !profile.active
                              ? 'bg-slate-50/45 text-[#64748B]'
                              : ''
                          }`}
                        >
                          <td className="py-3 px-4 whitespace-nowrap font-semibold text-[#172554] tabular-nums">
                            {row.facultyCode || '—'}
                          </td>

                          <td className="py-3 px-4">
                            <div className="font-semibold text-[#172554]">{profile.fullName}</div>
                            <div className="text-[11px] text-[#64748B] mt-0.5">
                              {profile.designation || '—'}
                            </div>
                          </td>

                          <td className="py-3 px-4">
                            <div className="text-[#172554]">{row.email || '—'}</div>
                            {row.unlinkedAuthWarning && (
                              <div className="text-[11px] font-medium text-indigo-700 mt-1 flex items-start gap-1">
                                <Clock className="w-3 h-3 shrink-0 mt-0.5 text-indigo-600" />
                                <span>{row.unlinkedAuthWarning}</span>
                              </div>
                            )}
                            {row.conflictReasons.length > 0 && (
                              <div className="text-[11px] font-medium text-amber-800 mt-1 space-y-0.5">
                                {row.conflictReasons.map((reason, idx) => (
                                  <div key={idx} className="flex items-start gap-1">
                                    <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5 text-amber-600" />
                                    <span>{reason}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>

                          <td className="py-3 px-4 text-[12.5px] text-[#475569] whitespace-nowrap">
                            {profile.department || 'Unassigned'}
                          </td>

                          <td className="py-3 px-4 whitespace-nowrap">
                            {row.linkageStatus === 'linked' ? (
                              <div>
                                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-emerald-700">
                                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                                  <span>UID Linked</span>
                                </span>
                                <div
                                  className="text-[11px] font-mono-num text-[#64748B] mt-0.5"
                                  title={profile.authUid || undefined}
                                >
                                  {(profile.authUid || '').slice(0, 14)}…
                                </div>
                              </div>
                            ) : row.linkageStatus === 'awaiting_link' ? (
                              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-indigo-700">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>Awaiting Link</span>
                              </span>
                            ) : row.linkageStatus === 'conflict' ? (
                              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-amber-800">
                                <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                                <span>Conflict</span>
                              </span>
                            ) : row.linkageStatus === 'missing_email' ? (
                              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-rose-700">
                                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                <span>Missing Email</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#64748B]">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>Not Linked</span>
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-4 whitespace-nowrap">
                            {row.verificationStatus === 'verified' ? (
                              <div>
                                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-emerald-700">
                                  <MailCheck className="w-3.5 h-3.5 shrink-0" />
                                  <span>Verified</span>
                                </span>
                                {(profile.emailVerifiedAt || profile.accountLinkedAt) && (
                                  <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                                    {formatDateTime(
                                      profile.emailVerifiedAt || profile.accountLinkedAt
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : row.verificationStatus === 'pending_verification' ? (
                              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#3975E8]">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>Pending Verification</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-[12px] text-[#64748B]">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>Not Verified</span>
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-4 whitespace-nowrap">
                            {row.activationStatus === 'active' && (
                              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-emerald-700">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                <span>Active</span>
                              </span>
                            )}
                            {row.activationStatus === 'verified_awaiting_link' && (
                              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-indigo-700">
                                <MailCheck className="w-3.5 h-3.5 shrink-0" />
                                <span>Email Verified — Awaiting Link</span>
                              </span>
                            )}
                            {row.activationStatus === 'pending_verification' && (
                              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#3975E8]">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>Registration Pending Verification</span>
                              </span>
                            )}
                            {row.activationStatus === 'not_registered' && (
                              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#64748B]">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>Not Registered</span>
                              </span>
                            )}
                            {row.activationStatus === 'requires_review' && (
                              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-amber-800">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                                <span>Conflict / Flagged</span>
                              </span>
                            )}
                            {row.activationStatus === 'suspended' && (
                              <div>
                                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-rose-700">
                                  <Ban className="w-3.5 h-3.5 shrink-0" />
                                  <span>Suspended</span>
                                </span>
                                {profile.suspendedAt && (
                                  <div className="text-[11px] text-rose-700/80 mt-0.5 tabular-nums">
                                    {formatDateTime(profile.suspendedAt)}
                                  </div>
                                )}
                              </div>
                            )}
                            {row.activationStatus === 'inactive' && (
                              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#64748B]">
                                <XCircle className="w-3.5 h-3.5 shrink-0" />
                                <span>Inactive</span>
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-4 whitespace-nowrap text-[11.5px] text-[#64748B] tabular-nums">
                            {formatDateTime(profile.updatedAt)}
                          </td>

                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {profile.active && !isSuspended && (
                                <>
                                  {isMarkedForReview ? (
                                    <button
                                      type="button"
                                      onClick={() => openActionModal(row, 'review_cleared')}
                                      className="glass-btn px-2.5 py-1.5 rounded-lg text-[12px] font-medium text-emerald-800 inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                      <span>Clear Review</span>
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => openActionModal(row, 'marked_for_review')}
                                      className="glass-btn px-2.5 py-1.5 rounded-lg text-[12px] font-medium text-amber-800 inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <Flag className="w-3.5 h-3.5 text-amber-600" />
                                      <span>Flag Review</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => openActionModal(row, 'access_suspended')}
                                    className="glass-btn px-2.5 py-1.5 rounded-lg text-[12px] font-medium text-rose-700 inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Ban className="w-3.5 h-3.5 text-rose-600" />
                                    <span>Suspend</span>
                                  </button>
                                </>
                              )}

                              {profile.active && isSuspended && (
                                <button
                                  type="button"
                                  onClick={() => openActionModal(row, 'access_restored')}
                                  className="glass-btn px-2.5 py-1.5 rounded-lg text-[12px] font-medium text-emerald-800 inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <RotateCcw className="w-3.5 h-3.5 text-emerald-600" />
                                  <span>Restore Access</span>
                                </button>
                              )}

                              {!profile.active && (
                                <span className="text-[11.5px] text-[#64748B]">
                                  Manage in Faculty Master
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Governance Action Confirmation Modal */}
      {pendingAction && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel-strong rounded-3xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[16px] font-semibold text-[#172554]">
                  {pendingAction.action === 'access_suspended'
                    ? 'Suspend Faculty Portal Access?'
                    : pendingAction.action === 'access_restored'
                    ? 'Restore Faculty Portal Access?'
                    : pendingAction.action === 'marked_for_review'
                    ? 'Mark Account for Review?'
                    : 'Clear Account Review Flag?'}
                </h3>
                <p className="text-[12.5px] text-[#64748B] mt-1">
                  <strong className="text-[#172554]">{pendingAction.row.profile.fullName}</strong> (
                  {pendingAction.row.facultyCode || 'No ID'} · {pendingAction.row.email || 'No Email'}
                  )
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPendingAction(null)}
                className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="glass-subsurface rounded-xl p-3.5 text-[12.5px] text-[#475569] leading-relaxed">
              {pendingAction.action === 'access_suspended' && (
                <>
                  Suspending access sets <code>accountStatus: &quot;suspended&quot;</code> on this
                  Faculty Master record. Firestore security rules immediately reject reads and
                  writes on all academic collections and block re-login until restored. Existing
                  questions, drafts, and submitted papers remain preserved.
                </>
              )}
              {pendingAction.action === 'access_restored' && (
                <>
                  Restoring access clears the suspension flag so this faculty member can sign in
                  again using their verified Firebase account and linked Faculty ID.
                </>
              )}
              {pendingAction.action === 'marked_for_review' && (
                <>
                  Marking this account for review pauses portal access and first-time UID linking
                  via Firestore security rules until an Administrator clears the flag.
                </>
              )}
              {pendingAction.action === 'review_cleared' && (
                <>
                  Clearing the review flag restores normal account eligibility (if no duplicate
                  Faculty ID or email conflicts remain).
                </>
              )}
            </div>

            <div>
              <label
                htmlFor="governance-reason"
                className="block text-[12px] font-semibold text-[#172554] mb-1"
              >
                Audit Note / Reason (optional)
              </label>
              <textarea
                id="governance-reason"
                rows={2}
                value={actionNote}
                onChange={(e) => setActionNote(e.target.value)}
                placeholder="Record institutional reason for audit trail..."
                className="glass-input w-full rounded-xl px-3 py-2 text-[12.5px]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingAction(null)}
                className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={applyingAction}
                onClick={handleConfirmGovernanceAction}
                className={`px-4 py-2 rounded-xl text-[12.5px] font-semibold text-white cursor-pointer transition ${
                  pendingAction.action === 'access_suspended'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : pendingAction.action === 'marked_for_review'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'glass-btn-primary'
                }`}
              >
                {applyingAction ? 'Applying…' : 'Confirm Action'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Controlled Admin Legacy Identity Index Normalization Modal */}
      {normalizeModalOpen && onNormalizeLegacyProfiles && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel-strong rounded-3xl w-full max-w-2xl p-6 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[16px] font-semibold text-[#172554]">
                  Normalize Faculty Master Lookup Indexes
                </h3>
                <p className="text-[12.5px] text-[#64748B] mt-1">
                  Adds canonical lowercase <code>normalizedEmail</code> indexes and trims stray
                  whitespace on legacy Faculty IDs for reliable Firestore linking. Original email
                  values, document IDs, linked UIDs, and account statuses remain strictly preserved.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNormalizeModalOpen(false)}
                className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B] cursor-pointer"
                aria-label="Close normalization modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 glass-subsurface rounded-xl px-3.5 py-2.5 text-[12px]">
              <span className="text-[#475569]">
                <strong className="text-[#172554] tabular-nums">
                  {normalizationPlan.safeToApply.length}
                </strong>{' '}
                ready to normalize
                {normalizationPlan.blockedItems.length > 0 && (
                  <>
                    {' · '}
                    <strong className="text-amber-800 tabular-nums">
                      {normalizationPlan.blockedItems.length}
                    </strong>{' '}
                    skipped due to conflicts
                  </>
                )}
              </span>
              <button
                type="button"
                onClick={handleDownloadBackup}
                className="text-[#3975E8] font-semibold hover:underline inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Backup JSON</span>
              </button>
            </div>

            <div className="overflow-y-auto flex-1 rounded-xl border border-slate-200/70 bg-white/60 divide-y divide-slate-200/60 text-[12px]">
              {normalizationPlan.items.map((item) => (
                <div key={item.profile.id} className="px-3.5 py-2.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#172554]">
                      {item.profile.fullName}{' '}
                      <span className="text-[#64748B] font-normal">
                        ({item.canonicalFacultyCode || item.originalFacultyCode || 'No ID'})
                      </span>
                    </span>
                    {item.blockedByConflict ? (
                      <span className="text-[11px] font-semibold text-amber-800">
                        Skipped: {item.conflictReason}
                      </span>
                    ) : (
                      <span className="text-[11px] font-semibold text-emerald-700">Ready</span>
                    )}
                  </div>
                  <div className="text-[11.5px] text-[#475569]">
                    Email: <code>{item.originalEmail}</code> → index:{' '}
                    <code>{item.normalizedEmail}</code>
                  </div>
                  <div className="text-[11px] text-[#64748B]">{item.reasons.join(' · ')}</div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setNormalizeModalOpen(false)}
                className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={applyingNormalization || normalizationPlan.safeToApply.length === 0}
                onClick={handleApplyLegacyNormalization}
                className="glass-btn-primary px-4 py-2 rounded-xl text-[12.5px] font-semibold cursor-pointer"
              >
                {applyingNormalization
                  ? 'Normalizing…'
                  : `Normalize ${normalizationPlan.safeToApply.length} Record${
                      normalizationPlan.safeToApply.length === 1 ? '' : 's'
                    }`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Controlled On-Demand Admin UID Claim Registry Audit & Idempotent Backfill Modal */}
      {uidClaimsModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel-strong rounded-3xl w-full max-w-3xl p-6 space-y-4 max-h-[88vh] flex flex-col">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[16px] font-semibold text-[#172554]">
                  UID Claim Registry Audit &amp; Controlled Backfill
                </h3>
                <p className="text-[12.5px] text-[#64748B] mt-1">
                  Audits existing UID-linked Faculty Master accounts against{' '}
                  <code>/facultyUidClaims/{'{uid}'}</code>. Clean 1-to-1 mappings can be backfilled
                  idempotently without overwriting existing claims. Duplicate or inconsistent UIDs
                  are reported for manual resolution and are never auto-reassigned.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setUidClaimsModalOpen(false)}
                className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B] cursor-pointer"
                aria-label="Close UID claim registry modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {uidClaimsError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50/90 px-3.5 py-2.5 text-[12px] text-rose-800 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                <span>{uidClaimsError}</span>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="glass-subsurface rounded-xl p-3">
                <p className="text-[10.5px] font-semibold uppercase tracking-wider text-[#64748B]">
                  Linked Profiles
                </p>
                <p className="text-lg font-bold text-[#172554] tabular-nums mt-0.5">
                  {uidClaimReport.totalLinkedProfiles}
                </p>
              </div>
              <div className="glass-subsurface rounded-xl p-3">
                <p className="text-[10.5px] font-semibold uppercase tracking-wider text-[#64748B]">
                  Valid Claims
                </p>
                <p className="text-lg font-bold text-emerald-700 tabular-nums mt-0.5">
                  {uidClaimReport.alreadyClaimedValidCount}
                </p>
              </div>
              <div className="glass-subsurface rounded-xl p-3">
                <p className="text-[10.5px] font-semibold uppercase tracking-wider text-[#64748B]">
                  Ready to Backfill
                </p>
                <p className="text-lg font-bold text-[#3975E8] tabular-nums mt-0.5">
                  {uidClaimReport.cleanBackfillCandidates.length}
                </p>
              </div>
              <div className="glass-subsurface rounded-xl p-3">
                <p className="text-[10.5px] font-semibold uppercase tracking-wider text-[#64748B]">
                  Conflicts / Issues
                </p>
                <p className="text-lg font-bold text-amber-700 tabular-nums mt-0.5">
                  {uidClaimReport.duplicateUidGroups.length +
                    uidClaimReport.inconsistentProfiles.length +
                    uidClaimReport.conflictingExistingClaims.length}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 glass-subsurface rounded-xl px-3.5 py-2 text-[12px]">
              <button
                type="button"
                onClick={() => void loadUidClaimsAudit()}
                disabled={loadingUidClaims || runningUidBackfill}
                className="text-[#3975E8] font-medium hover:underline inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingUidClaims ? 'animate-spin' : ''}`} />
                <span>{loadingUidClaims ? 'Auditing Firestore…' : 'Re-run Audit'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadUidClaimsBackup}
                disabled={loadingUidClaims}
                className="text-[#3975E8] font-semibold hover:underline inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Backup JSON</span>
              </button>
            </div>

            <div className="overflow-y-auto flex-1 space-y-3 pr-0.5 text-[12px]">
              {loadingUidClaims ? (
                <div className="p-6 text-center text-[#64748B]">
                  Reading /facultyUidClaims from Firestore…
                </div>
              ) : (
                <>
                  {uidClaimReport.duplicateUidGroups.length > 0 && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50/75 p-3.5 space-y-2">
                      <div className="font-semibold text-rose-900 flex items-center gap-1.5">
                        <ShieldAlert className="w-4 h-4 text-rose-600" />
                        <span>
                          Duplicate Legacy UID Mappings ({uidClaimReport.duplicateUidGroups.length})
                          — Manual Resolution Required
                        </span>
                      </div>
                      {uidClaimReport.duplicateUidGroups.map((grp) => (
                        <div
                          key={grp.uid}
                          className="rounded-lg bg-white/80 px-3 py-2 border border-rose-200/70 space-y-1"
                        >
                          <div className="font-mono-num text-[11.5px] font-semibold text-rose-900">
                            UID: {grp.uid}
                          </div>
                          <div className="text-[11.5px] text-rose-800">{grp.reason}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {uidClaimReport.inconsistentProfiles.length > 0 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/75 p-3.5 space-y-2">
                      <div className="font-semibold text-amber-900 flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                        <span>
                          Inconsistent Linked Profiles ({uidClaimReport.inconsistentProfiles.length})
                        </span>
                      </div>
                      {uidClaimReport.inconsistentProfiles.map((item) => (
                        <div
                          key={item.profile.id}
                          className="rounded-lg bg-white/80 px-3 py-2 border border-amber-200/70"
                        >
                          <span className="font-semibold text-[#172554]">
                            {item.profile.fullName}
                          </span>{' '}
                          <span className="text-[#64748B]">({item.uid})</span> — {item.reason}
                        </div>
                      ))}
                    </div>
                  )}

                  {uidClaimReport.conflictingExistingClaims.length > 0 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/75 p-3.5 space-y-2">
                      <div className="font-semibold text-amber-900 flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                        <span>
                          Conflicting or Orphaned Existing Claims (
                          {uidClaimReport.conflictingExistingClaims.length})
                        </span>
                      </div>
                      {uidClaimReport.conflictingExistingClaims.map((item) => (
                        <div
                          key={item.uid}
                          className="rounded-lg bg-white/85 px-3 py-2.5 border border-amber-200/70 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="font-mono-num text-[11.5px] font-semibold text-[#172554] break-all">
                              UID: {item.uid}
                            </div>
                            <div className="text-[11px] text-[#475569]">
                              Claim: <strong>{item.existingClaim.facultyCode}</strong> ·{' '}
                              {item.existingClaim.normalizedEmail} · Profile ID{' '}
                              <code>{item.existingClaim.facultyProfileId}</code>
                            </div>
                            {item.linkedProfile && (
                              <div className="text-[11px] text-[#475569]">
                                Profile: <strong>{item.linkedProfile.fullName}</strong> (
                                {item.linkedProfile.facultyCode} · {item.linkedProfile.email})
                              </div>
                            )}
                            <div className="text-[11.5px] text-amber-900">{item.reason}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              openClaimRepairDialog({
                                uid: item.uid,
                                existingClaim: item.existingClaim,
                                linkedProfile: item.linkedProfile,
                              })
                            }
                            className="glass-btn px-3 py-1.5 rounded-lg text-[11.5px] font-semibold text-[#172554] whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-center"
                          >
                            Repair / Unlink…
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {uidClaimReport.cleanBackfillCandidates.length > 0 ? (
                    <div className="rounded-xl border border-slate-200/70 bg-white/65 divide-y divide-slate-200/60">
                      <div className="px-3.5 py-2 bg-white/80 font-semibold text-[#172554]">
                        Clean Existing Linked Accounts Ready for Backfill (
                        {uidClaimReport.cleanBackfillCandidates.length})
                      </div>
                      {uidClaimReport.cleanBackfillCandidates.map((cand) => (
                        <div
                          key={cand.uid}
                          className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2"
                        >
                          <div>
                            <span className="font-semibold text-[#172554]">
                              {cand.profile.fullName}
                            </span>{' '}
                            <span className="text-[#64748B]">({cand.claim.facultyCode})</span>
                            <div className="text-[11px] text-[#64748B]">
                              {cand.claim.normalizedEmail} · UID:{' '}
                              <span className="font-mono-num">{cand.uid}</span>
                            </div>
                          </div>
                          <span className="text-[11px] font-semibold text-emerald-700">
                            Clean 1-to-1
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-4 py-3 text-emerald-900 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                      <span>
                        All clean UID-linked Faculty Master accounts already have matching{' '}
                        <code>/facultyUidClaims/{'{uid}'}</code> records.
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setUidClaimsModalOpen(false)}
                className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                disabled={
                  loadingUidClaims ||
                  runningUidBackfill ||
                  uidClaimReport.cleanBackfillCandidates.length === 0
                }
                onClick={handleRunUidClaimBackfill}
                className="glass-btn-primary px-4 py-2 rounded-xl text-[12.5px] font-semibold cursor-pointer"
              >
                {runningUidBackfill
                  ? 'Backfilling Claims…'
                  : `Backfill ${uidClaimReport.cleanBackfillCandidates.length} Clean Claim${
                      uidClaimReport.cleanBackfillCandidates.length === 1 ? '' : 's'
                    }`}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Controlled Admin UID Claim Repair / Deliberate Unlink Confirmation Modal */}
      {pendingClaimRepair && (
        <div className="fixed inset-0 z-[60] bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel-strong rounded-3xl w-full max-w-lg p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[16px] font-semibold text-[#172554]">
                  Controlled UID Claim Repair
                </h3>
                <p className="text-[12px] text-[#64748B] mt-0.5">
                  Choose an atomic repair action. Standalone claim deletion while a profile retains
                  the UID is blocked by Firestore security rules. Firebase Authentication accounts
                  and passwords are never modified.
                </p>
              </div>
              <button
                type="button"
                disabled={applyingClaimRepair}
                onClick={() => setPendingClaimRepair(null)}
                className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B] cursor-pointer"
                aria-label="Close claim repair dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="glass-subsurface rounded-xl p-3.5 text-[12px] space-y-1.5">
              <div>
                <span className="text-[#64748B]">Firebase UID:</span>{' '}
                <code className="font-semibold text-[#172554] break-all">
                  {pendingClaimRepair.uid}
                </code>
              </div>
              <div>
                <span className="text-[#64748B]">Current Claim:</span>{' '}
                <strong className="text-[#172554]">
                  {pendingClaimRepair.existingClaim.facultyCode}
                </strong>{' '}
                ({pendingClaimRepair.existingClaim.normalizedEmail}) · Profile{' '}
                <code>{pendingClaimRepair.existingClaim.facultyProfileId}</code>
              </div>
              <div>
                <span className="text-[#64748B]">Faculty Master Profile:</span>{' '}
                {pendingClaimRepair.linkedProfile ? (
                  <>
                    <strong className="text-[#172554]">
                      {pendingClaimRepair.linkedProfile.fullName}
                    </strong>{' '}
                    ({pendingClaimRepair.linkedProfile.facultyCode} ·{' '}
                    {pendingClaimRepair.linkedProfile.email}) · Current{' '}
                    <code>
                      authUid: {pendingClaimRepair.linkedProfile.authUid || 'unlinked'}
                    </code>
                  </>
                ) : (
                  <span className="text-amber-800 font-medium">
                    No matching Faculty Master profile found (orphaned claim)
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-2.5 text-[12.5px]">
              <label
                className={`block rounded-xl border p-3 transition ${
                  pendingClaimRepair.canRetainAndRepair
                    ? pendingClaimRepair.mode === 'retain_and_repair'
                      ? 'border-[#3975E8] bg-blue-50/70 cursor-pointer'
                      : 'border-slate-200 bg-white/65 hover:bg-white cursor-pointer'
                    : 'border-slate-200/70 bg-slate-50/60 opacity-65 cursor-not-allowed'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <input
                    type="radio"
                    name="claim-repair-mode"
                    checked={pendingClaimRepair.mode === 'retain_and_repair'}
                    disabled={!pendingClaimRepair.canRetainAndRepair || applyingClaimRepair}
                    onChange={() =>
                      setPendingClaimRepair((prev) =>
                        prev ? { ...prev, mode: 'retain_and_repair' } : prev
                      )
                    }
                    className="mt-0.5"
                  />
                  <div className="space-y-0.5">
                    <div className="font-semibold text-[#172554]">
                      Option A — Retain Profile Link &amp; Repair Claim
                    </div>
                    <p className="text-[11.5px] text-[#475569]">
                      Atomically updates <code>/facultyUidClaims/{'{uid}'}</code> to match this
                      linked Faculty Master profile&apos;s canonical Faculty ID and email, and logs
                      a <code>uid_claim_repaired</code> audit event.
                    </p>
                    {!pendingClaimRepair.canRetainAndRepair &&
                      pendingClaimRepair.retainDisabledReason && (
                        <p className="text-[11px] text-amber-800 font-medium pt-0.5">
                          {pendingClaimRepair.retainDisabledReason}
                        </p>
                      )}
                  </div>
                </div>
              </label>

              <label
                className={`block rounded-xl border p-3 transition cursor-pointer ${
                  pendingClaimRepair.mode === 'unlink_and_remove'
                    ? 'border-rose-400 bg-rose-50/70'
                    : 'border-slate-200 bg-white/65 hover:bg-white'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <input
                    type="radio"
                    name="claim-repair-mode"
                    checked={pendingClaimRepair.mode === 'unlink_and_remove'}
                    disabled={applyingClaimRepair}
                    onChange={() =>
                      setPendingClaimRepair((prev) =>
                        prev ? { ...prev, mode: 'unlink_and_remove' } : prev
                      )
                    }
                    className="mt-0.5"
                  />
                  <div className="space-y-0.5">
                    <div className="font-semibold text-rose-900">
                      Option B — Deliberately Unlink Profile &amp; Remove Claim
                    </div>
                    <p className="text-[11.5px] text-[#475569]">
                      Atomically clears <code>authUid</code> on the linked Faculty Master profile
                      (if still linked), deletes <code>/facultyUidClaims/{'{uid}'}</code>, and logs
                      a <code>uid_claim_unlinked</code> audit event.
                    </p>
                  </div>
                </div>
              </label>
            </div>

            <div>
              <label
                htmlFor="uid-claim-repair-reason"
                className="block text-[12px] font-semibold text-[#172554] mb-1"
              >
                Repair Audit Note (optional)
              </label>
              <textarea
                id="uid-claim-repair-reason"
                rows={2}
                value={claimRepairReason}
                onChange={(e) => setClaimRepairReason(e.target.value)}
                placeholder="Document why this UID claim is being repaired or unlinked..."
                className="glass-input w-full rounded-xl px-3 py-2 text-[12.5px]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={applyingClaimRepair}
                onClick={() => setPendingClaimRepair(null)}
                className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={applyingClaimRepair}
                onClick={handleConfirmClaimRepair}
                className={`px-4 py-2 rounded-xl text-[12.5px] font-semibold text-white cursor-pointer transition ${
                  pendingClaimRepair.mode === 'unlink_and_remove'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'glass-btn-primary'
                }`}
              >
                {applyingClaimRepair
                  ? 'Applying Atomic Repair…'
                  : pendingClaimRepair.mode === 'retain_and_repair'
                  ? 'Confirm Retain & Repair'
                  : 'Confirm Unlink & Remove'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* On-Demand Read-Only Identity Diagnostics & Registration Lookup Index Modal */}
      {diagnosticsModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#172554]/30 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Faculty Identity Diagnostics and Registration Lookup Index"
        >
          <div className="glass-panel-strong rounded-3xl w-full max-w-3xl max-h-[86vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-white/80 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-4.5 h-4.5 text-[#3975E8]" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-display text-lg font-bold text-[#172554] truncate">
                    Identity Diagnostics &amp; Registration Lookup Index
                  </h3>
                  <p className="text-[11.5px] text-[#64748B]">
                    Read-only diagnostic report across Faculty Master, UID claims, and verified Auth
                    signals. No Faculty Master records are modified automatically.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDiagnosticsModalOpen(false)}
                className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B] hover:text-[#172554] transition cursor-pointer"
                aria-label="Close diagnostics modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4 text-[12.5px]">
              {/* Incomplete Auth Signal Warning inside Diagnostics Modal */}
              {cloudSyncEnabled && !authSignalsComplete && (
                <div className="rounded-2xl bg-amber-50/90 border border-amber-300 p-3.5 flex items-start gap-2.5 text-amber-950">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" />
                  <div className="space-y-0.5 text-[12px]">
                    <div className="font-semibold">
                      Partial Auth Signal Data Loaded ({authSignals.length} signal
                      {authSignals.length === 1 ? '' : 's'} retrieved)
                    </div>
                    <p className="text-amber-900">
                      {authSignalsError ||
                        'Pagination of /facultyAuthSignals did not complete.'}{' '}
                      Unlinked Auth account counts below may be incomplete.
                    </p>
                  </div>
                </div>
              )}

              {/* Incomplete Server Faculty Master Warning inside Diagnostics Modal */}
              {cloudSyncEnabled && serverProfilesSnapshot && !serverProfilesSnapshot.complete && (
                <div className="rounded-2xl bg-amber-50/90 border border-amber-300 p-3.5 flex items-start gap-2.5 text-amber-950">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" />
                  <div className="space-y-0.5 text-[12px]">
                    <div className="font-semibold">
                      Unable to Load Complete Server Faculty Master Snapshot
                    </div>
                    <p className="text-amber-900">
                      {serverProfilesSnapshot.error ||
                        'Server pagination of /facultyProfiles did not complete.'}{' '}
                      Diagnostics below are showing deduplicated local profiles until server
                      retrieval succeeds.
                    </p>
                  </div>
                </div>
              )}

              {/* Registration Lookup Index Status & Explicit Admin Sync with Pre-Confirmation Summary */}
              {cloudSyncEnabled && (
                <div className="rounded-2xl bg-blue-50/75 border border-blue-200/80 p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="font-semibold text-[#172554] flex items-center gap-1.5">
                        <CheckCircle2
                          className={`w-4 h-4 ${
                            indexMeta?.initialized ? 'text-emerald-600' : 'text-amber-600'
                          }`}
                        />
                        <span>
                          Phase 1 Registration Lookup Index:{' '}
                          {indexMeta?.initialized
                            ? `Synced (${indexMeta.indexedCount} of ${indexMeta.profileCount} profiles)`
                            : 'Not yet initialized'}
                        </span>
                      </div>
                      <p className="text-[11.5px] text-[#475569]">
                        {indexMeta?.initialized
                          ? `Last synchronized ${formatDateTime(indexMeta.updatedAt)} by ${indexMeta.updatedBy}.`
                          : 'Preview and confirm once to populate the non-enumerable SHA-256 lookup index derived from Faculty Master so faculty can verify their Faculty ID and email before account creation.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={loadingSyncPreview || syncingIndex}
                      onClick={() => void handleRequestSyncPreview()}
                      className="glass-btn-primary px-4 py-2 rounded-xl text-[12px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${
                          loadingSyncPreview || syncingIndex ? 'animate-spin' : ''
                        }`}
                      />
                      <span>
                        {loadingSyncPreview
                          ? 'Calculating Summary…'
                          : pendingSyncPreview
                          ? 'Refresh Sync Summary'
                          : 'Sync Registration Index'}
                      </span>
                    </button>
                  </div>

                  {syncPreviewError && (
                    <div className="rounded-xl bg-rose-50/90 border border-rose-200 px-3.5 py-2.5 text-[12px] text-rose-900 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
                      <span>{syncPreviewError}</span>
                    </div>
                  )}

                  {pendingSyncPreview && (
                    <div className="rounded-2xl bg-white/90 border border-blue-200 p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-semibold text-[#172554] text-[13px]">
                            Pre-Confirmation Registration Index Synchronization Summary
                          </div>
                          <p className="text-[11.5px] text-[#475569] mt-0.5">
                            Review the computed impact below before writing to{' '}
                            <code>/facultyRegistrationIndex</code>. Faculty Master records (
                            <code>/facultyProfiles</code>) will not be altered.
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                        <div className="rounded-xl bg-slate-50/90 border border-slate-200/80 p-2.5">
                          <div className="text-[10.5px] uppercase tracking-wider text-[#64748B] font-semibold">
                            Unique Profiles to Index
                          </div>
                          <div className="text-base font-bold text-[#172554] tabular-nums mt-0.5">
                            {pendingSyncPreview.totalProfilesToIndex}
                          </div>
                          <div className="text-[11px] text-[#64748B]">
                            {pendingSyncPreview.indexableProfileCount} valid
                            {pendingSyncPreview.skippedInvalidProfileCount > 0
                              ? ` · ${pendingSyncPreview.skippedInvalidProfileCount} skipped`
                              : ''}
                            {pendingSyncPreview.repeatedInputCount > 0
                              ? ` · ${pendingSyncPreview.repeatedInputCount} repeated removed`
                              : ''}
                          </div>
                        </div>

                        <div className="rounded-xl bg-slate-50/90 border border-slate-200/80 p-2.5">
                          <div className="text-[10.5px] uppercase tracking-wider text-[#64748B] font-semibold">
                            Unique Lookup Entries
                          </div>
                          <div className="text-base font-bold text-[#3975E8] tabular-nums mt-0.5">
                            {pendingSyncPreview.uniqueLookupEntriesCount}
                          </div>
                          <div className="text-[11px] text-[#64748B]">
                            {pendingSyncPreview.entriesToCreateCount} create ·{' '}
                            {pendingSyncPreview.entriesToUpdateCount} update
                          </div>
                        </div>

                        <div className="rounded-xl bg-slate-50/90 border border-slate-200/80 p-2.5">
                          <div className="text-[10.5px] uppercase tracking-wider text-[#64748B] font-semibold">
                            Duplicate Faculty ID Records
                          </div>
                          <div
                            className={`text-base font-bold tabular-nums mt-0.5 ${
                              pendingSyncPreview.duplicateFacultyIdRecordCount > 0
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                            }`}
                          >
                            {pendingSyncPreview.duplicateFacultyIdRecordCount}
                          </div>
                          <div className="text-[11px] text-[#64748B]">
                            {pendingSyncPreview.duplicateFacultyIdGroupCount} duplicate ID group
                            {pendingSyncPreview.duplicateFacultyIdGroupCount === 1 ? '' : 's'}
                          </div>
                        </div>

                        <div className="rounded-xl bg-slate-50/90 border border-slate-200/80 p-2.5">
                          <div className="text-[10.5px] uppercase tracking-wider text-[#64748B] font-semibold">
                            Duplicate Email Records
                          </div>
                          <div
                            className={`text-base font-bold tabular-nums mt-0.5 ${
                              pendingSyncPreview.duplicateEmailRecordCount > 0
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                            }`}
                          >
                            {pendingSyncPreview.duplicateEmailRecordCount}
                          </div>
                          <div className="text-[11px] text-[#64748B]">
                            {pendingSyncPreview.duplicateEmailGroupCount} duplicate email group
                            {pendingSyncPreview.duplicateEmailGroupCount === 1 ? '' : 's'}
                          </div>
                        </div>

                        <div className="rounded-xl bg-slate-50/90 border border-slate-200/80 p-2.5">
                          <div className="text-[10.5px] uppercase tracking-wider text-[#64748B] font-semibold">
                            Ambiguous Entries
                          </div>
                          <div
                            className={`text-base font-bold tabular-nums mt-0.5 ${
                              pendingSyncPreview.ambiguousEntryCount > 0
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                            }`}
                          >
                            {pendingSyncPreview.ambiguousEntryCount}
                          </div>
                          <div className="text-[11px] text-[#64748B]">
                            Blocked until duplicates resolved
                          </div>
                        </div>

                        <div className="rounded-xl bg-slate-50/90 border border-slate-200/80 p-2.5">
                          <div className="text-[10.5px] uppercase tracking-wider text-[#64748B] font-semibold">
                            Stale Index Docs to Remove
                          </div>
                          <div
                            className={`text-base font-bold tabular-nums mt-0.5 ${
                              pendingSyncPreview.staleIndexDocCount > 0
                                ? 'text-rose-700'
                                : 'text-emerald-700'
                            }`}
                          >
                            {pendingSyncPreview.staleIndexDocCount}
                          </div>
                          <div className="text-[11px] text-[#64748B]">
                            Obsolete lookup hashes only
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                        <button
                          type="button"
                          disabled={syncingIndex}
                          onClick={() => {
                            setPendingSyncPreview(null);
                            setSyncPreviewError(null);
                          }}
                          className="glass-btn px-3.5 py-2 rounded-xl text-[12px] font-medium cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={syncingIndex}
                          onClick={() => void handleConfirmSyncRegistrationIndex()}
                          className="glass-btn-primary px-4 py-2 rounded-xl text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            {syncingIndex
                              ? 'Applying Index Synchronization…'
                              : 'Confirm & Sync Registration Index'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Diagnostic KPI Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                <div className="rounded-xl bg-white/65 border border-white/85 p-3">
                  <div className="text-[10.5px] uppercase tracking-wider text-[#64748B] font-semibold">
                    Unique Records
                  </div>
                  <div className="text-lg font-bold text-[#172554] tabular-nums mt-0.5">
                    {diagnosticReport.totalProfiles}
                  </div>
                  <div className="text-[10.5px] text-[#64748B]">Distinct doc IDs</div>
                </div>
                <div className="rounded-xl bg-white/65 border border-white/85 p-3">
                  <div className="text-[10.5px] uppercase tracking-wider text-[#64748B] font-semibold">
                    Repeated Inputs
                  </div>
                  <div className="text-lg font-bold text-[#3975E8] tabular-nums mt-0.5">
                    {diagnosticReport.repeatedInputCount}
                  </div>
                  <div className="text-[10.5px] text-[#64748B]">Deduplicated</div>
                </div>
                <div className="rounded-xl bg-white/65 border border-white/85 p-3">
                  <div className="text-[10.5px] uppercase tracking-wider text-[#64748B] font-semibold">
                    Duplicate IDs
                  </div>
                  <div
                    className={`text-lg font-bold tabular-nums mt-0.5 ${
                      diagnosticReport.duplicateFacultyIds.length > 0
                        ? 'text-amber-700'
                        : 'text-emerald-700'
                    }`}
                  >
                    {diagnosticReport.duplicateFacultyIds.length}
                  </div>
                  <div className="text-[10.5px] text-[#64748B]">
                    {diagnosticReport.duplicateFacultyIds.length > 0
                      ? `${diagnosticReport.duplicateFacultyIdRecordCount} distinct docs`
                      : '0 genuine groups'}
                  </div>
                </div>
                <div className="rounded-xl bg-white/65 border border-white/85 p-3">
                  <div className="text-[10.5px] uppercase tracking-wider text-[#64748B] font-semibold">
                    Duplicate Emails
                  </div>
                  <div
                    className={`text-lg font-bold tabular-nums mt-0.5 ${
                      diagnosticReport.duplicateEmails.length > 0
                        ? 'text-amber-700'
                        : 'text-emerald-700'
                    }`}
                  >
                    {diagnosticReport.duplicateEmails.length}
                  </div>
                  <div className="text-[10.5px] text-[#64748B]">
                    {diagnosticReport.duplicateEmails.length > 0
                      ? `${diagnosticReport.duplicateEmailRecordCount} distinct docs`
                      : '0 genuine groups'}
                  </div>
                </div>
                <div className="rounded-xl bg-white/65 border border-white/85 p-3">
                  <div className="text-[10.5px] uppercase tracking-wider text-[#64748B] font-semibold">
                    Unlinked Auth
                  </div>
                  <div
                    className={`text-lg font-bold tabular-nums mt-0.5 ${
                      diagnosticReport.unlinkedAuthAccounts.length > 0
                        ? 'text-indigo-700'
                        : 'text-emerald-700'
                    }`}
                  >
                    {diagnosticReport.unlinkedAuthAccounts.length}
                  </div>
                  <div className="text-[10.5px] text-[#64748B]">Auth signals</div>
                </div>
                <div className="rounded-xl bg-white/65 border border-white/85 p-3">
                  <div className="text-[10.5px] uppercase tracking-wider text-[#64748B] font-semibold">
                    Legacy / Format
                  </div>
                  <div
                    className={`text-lg font-bold tabular-nums mt-0.5 ${
                      diagnosticReport.inconsistentRecords.length > 0
                        ? 'text-amber-700'
                        : 'text-emerald-700'
                    }`}
                  >
                    {diagnosticReport.inconsistentRecords.length}
                  </div>
                  <div className="text-[10.5px] text-[#64748B]">Format checks</div>
                </div>
              </div>

              {diagnosticReport.repeatedInputCount > 0 && (
                <div className="rounded-2xl bg-blue-50/80 border border-blue-200 px-3.5 py-2.5 text-[12px] text-[#172554]">
                  Removed{' '}
                  <strong>
                    {diagnosticReport.repeatedInputCount} repeated input entr
                    {diagnosticReport.repeatedInputCount === 1 ? 'y' : 'ies'}
                  </strong>{' '}
                  sharing existing Firestore document IDs prior to duplicate analysis (processed{' '}
                  <strong>{diagnosticReport.totalProfiles}</strong> unique Faculty Master
                  documents).
                </div>
              )}

              {diagnosticReport.duplicateFacultyIds.length === 0 &&
                diagnosticReport.duplicateEmails.length === 0 && (
                  <div className="rounded-2xl bg-emerald-50/80 border border-emerald-200 p-3.5 flex items-center gap-2.5 text-emerald-900">
                    <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-600" />
                    <span>
                      <strong>0 genuine duplicate Faculty IDs</strong> and{' '}
                      <strong>0 genuine duplicate institutional emails</strong> found across{' '}
                      <strong>{diagnosticReport.totalProfiles}</strong> unique Faculty Master
                      documents.
                    </span>
                  </div>
                )}

              {!diagnosticReport.hasIssues ? null : (
                <div className="space-y-3">
                  {diagnosticReport.duplicateFacultyIds.length > 0 && (
                    <div className="rounded-2xl bg-amber-50/80 border border-amber-200 p-3.5 space-y-2.5">
                      <div className="font-semibold text-amber-900">
                        Genuine Duplicate Faculty IDs ({diagnosticReport.duplicateFacultyIds.length}{' '}
                        group{diagnosticReport.duplicateFacultyIds.length === 1 ? '' : 's'} ·{' '}
                        {diagnosticReport.duplicateFacultyIdRecordCount} distinct Firestore
                        documents)
                      </div>
                      <div className="max-h-52 overflow-y-auto space-y-2">
                        {diagnosticReport.duplicateFacultyIds.map((grp) => (
                          <div
                            key={grp.key}
                            className="rounded-xl bg-white/75 border border-amber-200/80 px-3 py-2 text-[12px] text-amber-950 space-y-1"
                          >
                            <div className="font-semibold">
                              Faculty ID: <code>{grp.displayValue}</code> ({grp.profiles.length}{' '}
                              distinct documents)
                            </div>
                            <ul className="space-y-0.5 pl-3 list-disc">
                              {grp.profiles.map((p) => (
                                <li key={p.id}>
                                  <span className="font-medium">{p.fullName || '(Unnamed)'}</span>{' '}
                                  ({p.email || 'no email'}) —{' '}
                                  <code className="text-[11px] bg-amber-100/80 px-1.5 py-0.5 rounded">
                                    doc: {p.id}
                                  </code>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {diagnosticReport.duplicateEmails.length > 0 && (
                    <div className="rounded-2xl bg-amber-50/80 border border-amber-200 p-3.5 space-y-2.5">
                      <div className="font-semibold text-amber-900">
                        Genuine Duplicate Institutional Emails (
                        {diagnosticReport.duplicateEmails.length} group
                        {diagnosticReport.duplicateEmails.length === 1 ? '' : 's'} ·{' '}
                        {diagnosticReport.duplicateEmailRecordCount} distinct Firestore documents)
                      </div>
                      <div className="max-h-52 overflow-y-auto space-y-2">
                        {diagnosticReport.duplicateEmails.map((grp) => (
                          <div
                            key={grp.key}
                            className="rounded-xl bg-white/75 border border-amber-200/80 px-3 py-2 text-[12px] text-amber-950 space-y-1"
                          >
                            <div className="font-semibold">
                              Email: <code>{grp.displayValue}</code> ({grp.profiles.length}{' '}
                              distinct documents)
                            </div>
                            <ul className="space-y-0.5 pl-3 list-disc">
                              {grp.profiles.map((p) => (
                                <li key={p.id}>
                                  <span className="font-medium">
                                    {p.facultyCode || '(No ID)'} – {p.fullName || '(Unnamed)'}
                                  </span>{' '}
                                  —{' '}
                                  <code className="text-[11px] bg-amber-100/80 px-1.5 py-0.5 rounded">
                                    doc: {p.id}
                                  </code>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {diagnosticReport.unlinkedAuthAccounts.length > 0 && (
                    <div className="rounded-2xl bg-indigo-50/80 border border-indigo-200 p-3.5 space-y-2">
                      <div className="font-semibold text-indigo-900">
                        Unlinked Firebase Auth Accounts ({diagnosticReport.unlinkedAuthAccounts.length})
                      </div>
                      {diagnosticReport.unlinkedAuthAccounts.map((sig) => (
                        <div key={sig.uid} className="text-[12px] text-indigo-950">
                          <strong>{sig.email}</strong>{' '}
                          <span className="text-[11px] font-medium">
                            ({sig.emailVerified ? 'Email Verified — Awaiting Link' : 'Pending Verification'})
                          </span>
                          : {sig.reason}
                        </div>
                      ))}
                    </div>
                  )}

                  {diagnosticReport.inconsistentRecords.length > 0 && (
                    <div className="rounded-2xl bg-white/70 border border-slate-200 p-3.5 space-y-2">
                      <div className="font-semibold text-[#172554]">
                        Inconsistent or Legacy Faculty Master Records (
                        {diagnosticReport.inconsistentRecords.length})
                      </div>
                      <div className="max-h-40 overflow-y-auto space-y-1.5">
                        {diagnosticReport.inconsistentRecords.map((item) => (
                          <div key={item.profileId} className="text-[12px] text-[#475569]">
                            <strong className="text-[#172554]">
                              {item.facultyCode} ({item.fullName})
                            </strong>
                            : {item.issues.join('; ')}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-6 py-3.5 border-t border-white/80 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleDownloadDiagnosticReport}
                className="glass-btn px-3.5 py-2 rounded-xl text-[12px] font-semibold text-[#172554] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#3975E8]" />
                <span>Export Diagnostic Report (JSON)</span>
              </button>
              <button
                type="button"
                onClick={() => setDiagnosticsModalOpen(false)}
                className="glass-btn-primary px-4 py-2 rounded-xl text-[12px] font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
