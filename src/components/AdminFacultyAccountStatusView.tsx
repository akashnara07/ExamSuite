import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Flag,
  History,
  KeyRound,
  MailCheck,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import type {
  AuthUser,
  FacultyAccountAuditAction,
  FacultyAccountAuditEvent,
  FacultyProfile,
} from '../types/exam';
import {
  buildAdminGovernanceProfileUpdate,
  classifyFacultyAccountStatuses,
  fetchFacultyAccountAuditHistory,
  recordFacultyAccountAuditEvent,
  type FacultyAccountStatusRow,
} from '../services/facultyAccountGovernance';

interface AdminFacultyAccountStatusViewProps {
  user: AuthUser;
  facultyProfiles: FacultyProfile[];
  cloudSyncEnabled: boolean;
  onSaveFacultyProfile: (profile: FacultyProfile) => Promise<void>;
  onRefreshProfiles: () => Promise<void>;
  onOpenFacultyMaster: () => void;
}

type StatusFilterTab = 'all' | 'active' | 'not_registered' | 'conflicts' | 'suspended' | 'inactive';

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
  }
}

export const AdminFacultyAccountStatusView: React.FC<AdminFacultyAccountStatusViewProps> = ({
  user,
  facultyProfiles,
  cloudSyncEnabled,
  onSaveFacultyProfile,
  onRefreshProfiles,
  onOpenFacultyMaster,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilterTab>('all');
  const [refreshing, setRefreshing] = useState(false);

  // Governance action modal
  const [pendingAction, setPendingAction] = useState<PendingActionModal | null>(null);
  const [actionNote, setActionNote] = useState('');
  const [applyingAction, setApplyingAction] = useState(false);

  // Audit history panel
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditEvents, setAuditEvents] = useState<FacultyAccountAuditEvent[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  // Feedback banner
  const [banner, setBanner] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const { rows, summary } = useMemo(
    () => classifyFacultyAccountStatuses(facultyProfiles),
    [facultyProfiles]
  );

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusFilter === 'active' && row.activationStatus !== 'active') return false;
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

  useEffect(() => {
    if (auditOpen && cloudSyncEnabled) {
      void loadAuditHistory();
    }
  }, [auditOpen, cloudSyncEnabled, loadAuditHistory]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setBanner(null);
    try {
      await onRefreshProfiles();
      if (auditOpen && cloudSyncEnabled) {
        await loadAuditHistory();
      }
      setBanner({
        type: 'info',
        message: 'Faculty account linkage and activation statuses refreshed from Firestore.',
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

  return (
    <div className="space-y-5">
      {/* Header Action Bar */}
      <div className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0 mt-0.5">
            <KeyRound className="w-4.5 h-4.5 text-[#3975E8]" />
          </div>
          <div className="min-w-0">
            <h2 className="text-[17px] font-semibold text-[#172554] leading-tight">
              Faculty Account Status &amp; Access Governance
            </h2>
            <p className="text-[12.5px] text-[#64748B] mt-0.5 leading-relaxed">
              Faculty members self-register with their Faculty ID and institutional email and verify
              their email before linking to existing Faculty Master records. Use this console to
              audit linkage, flag conflicts, and suspend or restore access.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#3975E8] ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Refreshing…' : 'Refresh Status'}</span>
          </button>
          <button
            type="button"
            onClick={() => setAuditOpen((prev) => !prev)}
            className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <History className="w-3.5 h-3.5 text-[#5A67E8]" />
            <span>Audit History</span>
            {auditOpen ? (
              <ChevronUp className="w-3.5 h-3.5 text-[#64748B]" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B]" />
            )}
          </button>
          <button
            type="button"
            onClick={onOpenFacultyMaster}
            className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium text-[#3975E8] flex items-center gap-1.5 cursor-pointer"
          >
            <span>Faculty Master</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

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

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="glass-panel rounded-2xl p-3.5">
          <p className="text-[11px] font-medium text-[#64748B] uppercase tracking-wider">
            Total Faculty
          </p>
          <p className="text-2xl font-bold text-[#172554] tabular-nums mt-1">{summary.total}</p>
          <p className="text-[11px] text-[#64748B] mt-0.5">Faculty Master records</p>
        </div>
        <div className="glass-panel rounded-2xl p-3.5">
          <p className="text-[11px] font-medium text-[#64748B] uppercase tracking-wider">
            Linked &amp; Active
          </p>
          <p className="text-2xl font-bold text-emerald-700 tabular-nums mt-1">
            {summary.linkedActive}
          </p>
          <p className="text-[11px] text-[#64748B] mt-0.5">Verified &amp; portal ready</p>
        </div>
        <div className="glass-panel rounded-2xl p-3.5">
          <p className="text-[11px] font-medium text-[#64748B] uppercase tracking-wider">
            Not Registered
          </p>
          <p className="text-2xl font-bold text-[#3975E8] tabular-nums mt-1">
            {summary.notRegistered}
          </p>
          <p className="text-[11px] text-[#64748B] mt-0.5">Awaiting self-registration</p>
        </div>
        <div className="glass-panel rounded-2xl p-3.5">
          <p className="text-[11px] font-medium text-[#64748B] uppercase tracking-wider">
            Review / Conflict
          </p>
          <p className="text-2xl font-bold text-amber-700 tabular-nums mt-1">
            {summary.requiresReviewOrConflict}
          </p>
          <p className="text-[11px] text-[#64748B] mt-0.5">Needs Admin check</p>
        </div>
        <div className="glass-panel rounded-2xl p-3.5">
          <p className="text-[11px] font-medium text-[#64748B] uppercase tracking-wider">
            Suspended
          </p>
          <p className="text-2xl font-bold text-rose-700 tabular-nums mt-1">{summary.suspended}</p>
          <p className="text-[11px] text-[#64748B] mt-0.5">Blocked by security rules</p>
        </div>
        <div className="glass-panel rounded-2xl p-3.5">
          <p className="text-[11px] font-medium text-[#64748B] uppercase tracking-wider">
            Inactive
          </p>
          <p className="text-2xl font-bold text-[#64748B] tabular-nums mt-1">{summary.inactive}</p>
          <p className="text-[11px] text-[#64748B] mt-0.5">Deactivated in Master</p>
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

      {/* Search & Status Filter Bar */}
      <div className="glass-panel rounded-2xl p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by Faculty ID, name, email, department, or UID..."
            className="glass-input w-full pl-9 pr-3 py-2 rounded-xl text-[13px]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5 bg-white/55 p-1 rounded-xl border border-white/80">
          {(
            [
              { id: 'all', label: `All (${summary.total})` },
              { id: 'active', label: `Active (${summary.linkedActive})` },
              { id: 'not_registered', label: `Not Registered (${summary.notRegistered})` },
              { id: 'conflicts', label: `Review (${summary.requiresReviewOrConflict})` },
              { id: 'suspended', label: `Suspended (${summary.suspended})` },
              { id: 'inactive', label: `Inactive (${summary.inactive})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-[12px] font-medium transition cursor-pointer ${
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

      {/* Main Faculty Account Status Table */}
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
      ) : filteredRows.length === 0 ? (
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
        <section className="glass-panel rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200/70 bg-white/45 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                  <th className="py-3 px-4">Faculty ID</th>
                  <th className="py-3 px-4">Faculty Name</th>
                  <th className="py-3 px-4">Institutional Email</th>
                  <th className="py-3 px-4">Account Linkage</th>
                  <th className="py-3 px-4">Email Verification</th>
                  <th className="py-3 px-4">Activation Status</th>
                  <th className="py-3 px-4 text-right">Governance Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60 text-[13px]">
                {filteredRows.map((row) => {
                  const { profile } = row;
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
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-semibold text-[#172554] tabular-nums">
                          {row.facultyCode || '—'}
                        </div>
                        <div className="text-[11px] text-[#64748B] mt-0.5">
                          {profile.department || 'No department'}
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <div className="font-semibold text-[#172554]">{profile.fullName}</div>
                        <div className="text-[11px] text-[#64748B] mt-0.5">
                          {profile.designation || '—'}
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <div className="text-[#172554]">{row.email || '—'}</div>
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
                                {formatDateTime(profile.emailVerifiedAt || profile.accountLinkedAt)}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-[12px] text-[#64748B]">Pending Self-Registration</span>
                        )}
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap">
                        {row.activationStatus === 'active' && (
                          <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-emerald-700">
                            <span className="w-2 h-2 rounded-full bg-emerald-500" />
                            Active
                          </span>
                        )}
                        {row.activationStatus === 'not_registered' && (
                          <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#3975E8]">
                            <span className="w-2 h-2 rounded-full bg-[#3975E8]" />
                            Not Registered
                          </span>
                        )}
                        {row.activationStatus === 'requires_review' && (
                          <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-amber-800">
                            <span className="w-2 h-2 rounded-full bg-amber-500" />
                            Requires Review
                          </span>
                        )}
                        {row.activationStatus === 'suspended' && (
                          <div>
                            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-rose-700">
                              <span className="w-2 h-2 rounded-full bg-rose-500" />
                              Suspended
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
                            <span className="w-2 h-2 rounded-full bg-slate-400" />
                            Inactive
                          </span>
                        )}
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
    </div>
  );
};
