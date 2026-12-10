import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Download,
  Edit3,
  FileSpreadsheet,
  KeyRound,
  RefreshCw,
  Search,
  Upload,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';
import type { AuthUser, FacultyProfile, SubjectAllocation } from '../types/exam';
import {
  detectFacultyIdIssues,
  facultyIdKey,
  isValidFacultyId,
  normalizeFacultyId,
  parseFacultyCsv,
  type ParsedFacultyCsvRow,
} from '../services/allocationLogic';
import { organizeFacultyDirectory } from '../services/facultyDirectory';
import { generateId } from '../services/db';

interface AdminFacultyMasterViewProps {
  user: AuthUser;
  facultyProfiles: FacultyProfile[];
  allocations: SubjectAllocation[];
  cloudSyncEnabled: boolean;
  onSaveFacultyProfile: (profile: FacultyProfile) => Promise<void>;
  onImportFacultyProfiles: (profiles: FacultyProfile[]) => Promise<void>;
  onSyncRegisteredFaculty: () => Promise<{ imported: number; linked: number }>;
  onOpenFacultyAllocation: () => void;
  onOpenAccountProvisioning?: () => void;
}

interface FacultyFormState {
  facultyCode: string;
  fullName: string;
  email: string;
  department: string;
  designation: string;
  active: boolean;
}

const EMPTY_FORM: FacultyFormState = {
  facultyCode: '',
  fullName: '',
  email: '',
  department: '',
  designation: '',
  active: true,
};

function formatDateTime(iso: string | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export const AdminFacultyMasterView: React.FC<AdminFacultyMasterViewProps> = ({
  user,
  facultyProfiles,
  allocations,
  cloudSyncEnabled,
  onSaveFacultyProfile,
  onImportFacultyProfiles,
  onSyncRegisteredFaculty,
  onOpenFacultyAllocation,
  onOpenAccountProvisioning,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  // Add/Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<FacultyProfile | null>(null);
  const [form, setForm] = useState<FacultyFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Deactivate/Reactivate modal
  const [statusTarget, setStatusTarget] = useState<FacultyProfile | null>(null);
  const [togglingStatus, setTogglingStatus] = useState(false);

  // CSV Import modal
  const [importOpen, setImportOpen] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Sync Registered Users state
  const [syncingUsers, setSyncingUsers] = useState(false);

  // Feedback banner
  const [banner, setBanner] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(
    null
  );

  // Detect any missing or duplicate Faculty IDs so Admin can resolve them safely
  const idIntegrity = useMemo(() => detectFacultyIdIssues(facultyProfiles), [facultyProfiles]);

  // Real active assignment counts per faculty profile (strictly from published allocations)
  const activeAssignmentCountByProfileId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const alloc of allocations) {
      if (!alloc.approved || (alloc.allocationStatus && alloc.allocationStatus !== 'published')) {
        continue;
      }
      const allocCodeKey = facultyIdKey(alloc.facultyCode || alloc.facultyUsername);
      const match = facultyProfiles.find(
        (p) =>
          (alloc.facultyProfileId && p.id === alloc.facultyProfileId) ||
          (alloc.facultyUid && p.authUid && p.authUid === alloc.facultyUid) ||
          (allocCodeKey && facultyIdKey(p.facultyCode) === allocCodeKey) ||
          (alloc.facultyEmail && p.email.toLowerCase() === alloc.facultyEmail.toLowerCase())
      );
      if (match) {
        counts.set(match.id, (counts.get(match.id) ?? 0) + 1);
      }
    }
    return counts;
  }, [allocations, facultyProfiles]);

  const stats = useMemo(() => {
    const total = facultyProfiles.length;
    const active = facultyProfiles.filter((f) => f.active).length;
    const inactive = total - active;
    const linked = facultyProfiles.filter((f) => Boolean(f.authUid)).length;
    return { total, active, inactive, linked };
  }, [facultyProfiles]);

  const filteredProfiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return facultyProfiles.filter((f) => {
      if (statusFilter === 'active' && !f.active) return false;
      if (statusFilter === 'inactive' && f.active) return false;
      if (!q) return true;
      return (
        f.fullName.toLowerCase().includes(q) ||
        f.facultyCode.toLowerCase().includes(q) ||
        f.email.toLowerCase().includes(q) ||
        f.username.toLowerCase().includes(q) ||
        f.department.toLowerCase().includes(q) ||
        f.designation.toLowerCase().includes(q)
      );
    });
  }, [facultyProfiles, searchQuery, statusFilter]);

  // Dynamic department-wise grouping with designation hierarchy & alphabetical sorting
  const organizedDirectory = useMemo(
    () => organizeFacultyDirectory(filteredProfiles),
    [filteredProfiles]
  );

  const parsedCsvRows: ParsedFacultyCsvRow[] = useMemo(() => {
    if (!csvText.trim()) return [];
    return parseFacultyCsv(csvText, facultyProfiles);
  }, [csvText, facultyProfiles]);

  const validCsvRows = useMemo(
    () => parsedCsvRows.filter((r) => r.errors.length === 0),
    [parsedCsvRows]
  );

  const openAddModal = () => {
    setEditingProfile(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (profile: FacultyProfile) => {
    setEditingProfile(profile);
    setForm({
      facultyCode: profile.facultyCode,
      fullName: profile.fullName,
      email: profile.email,
      department: profile.department,
      designation: profile.designation,
      active: profile.active,
    });
    setFormError(null);
    setModalOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const code = normalizeFacultyId(form.facultyCode);
    const fullName = form.fullName.trim();
    const email = form.email.trim().toLowerCase();
    const department = form.department.trim();
    const designation = form.designation.trim();

    if (!code) {
      setFormError('Faculty ID is required and serves as the faculty login username.');
      return;
    }
    if (!isValidFacultyId(code)) {
      setFormError(
        'Faculty ID may contain letters, numbers, hyphens, dots, slashes, or underscores without spaces (max 40 characters).'
      );
      return;
    }
    if (!fullName) {
      setFormError('Faculty Full Name is required.');
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFormError('Enter a valid institutional email address.');
      return;
    }

    const codeKey = facultyIdKey(code);
    const dupCode = facultyProfiles.find(
      (f) => f.id !== editingProfile?.id && facultyIdKey(f.facultyCode) === codeKey
    );
    if (dupCode) {
      setFormError(
        `Faculty ID "${code}" is already assigned to ${dupCode.fullName}. Each faculty member must have a unique Faculty ID.`
      );
      return;
    }

    const dupEmail = facultyProfiles.find(
      (f) => f.id !== editingProfile?.id && f.email.toLowerCase() === email
    );
    if (dupEmail) {
      setFormError(`Email "${email}" is already registered to ${dupEmail.fullName}.`);
      return;
    }

    setSaving(true);
    try {
      const now = new Date().toISOString();
      const actor = user.displayName || user.username;
      const record: FacultyProfile = {
        id: editingProfile?.id || generateId('fac'),
        facultyCode: code,
        fullName,
        email,
        // Canonical single identity: Faculty ID is the faculty member's login username
        username: code,
        authUid: editingProfile?.authUid ?? null,
        accountStatus: editingProfile?.accountStatus ?? (editingProfile?.authUid ? 'active' : 'not_registered'),
        accountLinkedAt: editingProfile?.accountLinkedAt ?? null,
        emailVerifiedAt: editingProfile?.emailVerifiedAt ?? null,
        reviewNote: editingProfile?.reviewNote ?? null,
        suspendedAt: editingProfile?.suspendedAt ?? null,
        suspendedBy: editingProfile?.suspendedBy ?? null,
        mustChangePassword: editingProfile?.mustChangePassword ?? null,
        accountProvisionedAt: editingProfile?.accountProvisionedAt ?? null,
        accountProvisionedBy: editingProfile?.accountProvisionedBy ?? null,
        passwordChangedAt: editingProfile?.passwordChangedAt ?? null,
        department,
        designation,
        active: form.active,
        createdBy: editingProfile?.createdBy || actor,
        createdAt: editingProfile?.createdAt || now,
        updatedBy: actor,
        updatedAt: now,
      };
      await onSaveFacultyProfile(record);
      setModalOpen(false);
      setBanner({
        type: 'success',
        message: editingProfile
          ? `Updated faculty profile for ${record.fullName} – ${record.facultyCode}.`
          : `Added ${record.fullName} – ${record.facultyCode} to Faculty Master.`,
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save faculty profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmToggleStatus = async () => {
    if (!statusTarget) return;
    setTogglingStatus(true);
    try {
      const now = new Date().toISOString();
      const actor = user.displayName || user.username;
      const updated: FacultyProfile = {
        ...statusTarget,
        active: !statusTarget.active,
        updatedBy: actor,
        updatedAt: now,
      };
      await onSaveFacultyProfile(updated);
      setBanner({
        type: 'success',
        message: updated.active
          ? `Reactivated ${updated.fullName} (${updated.facultyCode}). They can now be assigned in Faculty Allocation.`
          : `Deactivated ${updated.fullName} (${updated.facultyCode}). Historical allocations and papers remain preserved.`,
      });
      setStatusTarget(null);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to update faculty status.',
      });
    } finally {
      setTogglingStatus(false);
    }
  };

  const handleCsvFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleDownloadCsvTemplate = () => {
    const headerOnly = 'Faculty ID,Full Name,Email,Department,Designation,Status\n';
    const blob = new Blob([headerOnly], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'srmcop_faculty_master_template.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleImportValidRows = async () => {
    if (validCsvRows.length === 0) return;
    setImporting(true);
    try {
      const now = new Date().toISOString();
      const actor = user.displayName || user.username;
      const existingById = new Map(facultyProfiles.map((p) => [p.id, p]));

      const profilesToSave: FacultyProfile[] = validCsvRows.map((row) => {
        const existing = row.existingMatchId ? existingById.get(row.existingMatchId) : undefined;
        return {
          id: existing?.id || generateId('fac'),
          facultyCode: row.facultyCode,
          fullName: row.fullName,
          email: row.email,
          username: row.username,
          authUid: existing?.authUid ?? null,
          accountStatus: existing?.accountStatus ?? (existing?.authUid ? 'active' : 'not_registered'),
          accountLinkedAt: existing?.accountLinkedAt ?? null,
          emailVerifiedAt: existing?.emailVerifiedAt ?? null,
          reviewNote: existing?.reviewNote ?? null,
          suspendedAt: existing?.suspendedAt ?? null,
          suspendedBy: existing?.suspendedBy ?? null,
          mustChangePassword: existing?.mustChangePassword ?? null,
          accountProvisionedAt: existing?.accountProvisionedAt ?? null,
          accountProvisionedBy: existing?.accountProvisionedBy ?? null,
          passwordChangedAt: existing?.passwordChangedAt ?? null,
          department: row.department,
          designation: row.designation,
          active: row.active,
          createdBy: existing?.createdBy || actor,
          createdAt: existing?.createdAt || now,
          updatedBy: actor,
          updatedAt: now,
        };
      });

      await onImportFacultyProfiles(profilesToSave);
      const updatedCount = validCsvRows.filter((r) => Boolean(r.existingMatchId)).length;
      const createdCount = validCsvRows.length - updatedCount;
      setImportOpen(false);
      setCsvText('');
      setBanner({
        type: 'success',
        message: `Imported ${profilesToSave.length} faculty record${
          profilesToSave.length === 1 ? '' : 's'
        } (${createdCount} added, ${updatedCount} updated).`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to import faculty records.',
      });
    } finally {
      setImporting(false);
    }
  };

  const handleSyncRegisteredUsers = async () => {
    setSyncingUsers(true);
    setBanner(null);
    try {
      const result = await onSyncRegisteredFaculty();
      if (result.imported === 0 && result.linked === 0) {
        setBanner({
          type: 'info',
          message: 'All registered faculty sign-in accounts are already linked in Faculty Master.',
        });
      } else {
        setBanner({
          type: 'success',
          message: `Synced registered accounts: ${result.imported} added and ${result.linked} linked to existing faculty profiles.`,
        });
      }
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to sync registered users.',
      });
    } finally {
      setSyncingUsers(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Action Bar */}
      <div className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
              <Users className="w-4.5 h-4.5 text-[#3975E8]" />
            </div>
            <div>
              <h2 className="text-[17px] font-semibold text-[#172554] leading-tight">
                Faculty Master Directory
              </h2>
              <p className="text-[12.5px] text-[#64748B] mt-0.5">
                Maintain authoritative faculty profiles, institutional emails, login identities, and active status.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {cloudSyncEnabled && (
            <button
              type="button"
              onClick={handleSyncRegisteredUsers}
              disabled={syncingUsers}
              className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium flex items-center gap-1.5"
              title="Link signed-in Firebase faculty accounts into Faculty Master"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#3975E8] ${syncingUsers ? 'animate-spin' : ''}`} />
              <span>{syncingUsers ? 'Syncing…' : 'Sync Sign-Ins'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setCsvText('');
              setImportOpen(true);
            }}
            className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5 text-[#5A67E8]" />
            <span>Import CSV</span>
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="glass-btn-primary px-4 py-2 rounded-xl text-[12.5px] font-semibold flex items-center gap-1.5"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>Add Faculty</span>
          </button>
          {onOpenAccountProvisioning && (
            <button
              type="button"
              onClick={onOpenAccountProvisioning}
              className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium text-[#172554] flex items-center gap-1.5"
              title="View self-registered faculty account linkage, verification, and access governance"
            >
              <KeyRound className="w-3.5 h-3.5 text-[#5A67E8]" />
              <span>Account Status</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenFacultyAllocation}
            className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium text-[#3975E8] flex items-center gap-1.5"
          >
            <span>Faculty Allocation</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Data Integrity Warning for Missing or Duplicate Faculty IDs */}
      {idIntegrity.hasIssues && (
        <div className="rounded-2xl bg-amber-50/90 border border-amber-200 px-4 py-3.5 space-y-2 text-[12.5px] text-amber-950">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4.5 h-4.5 shrink-0 mt-0.5 text-amber-600" />
            <div className="space-y-1">
              <p className="font-semibold">
                Faculty ID Integrity Attention Required
              </p>
              <p className="text-amber-900">
                Faculty ID is the unique login username for every faculty member. Resolve the
                following record issue{idIntegrity.missing.length + idIntegrity.duplicates.length === 1 ? '' : 's'} to enable sign-in and allocation publishing:
              </p>
              <ul className="list-disc pl-5 space-y-0.5 text-amber-900">
                {idIntegrity.missing.map((p) => (
                  <li key={`missing-${p.id}`}>
                    <span className="font-semibold">{p.fullName}</span> ({p.email}) is missing a
                    Faculty ID.
                  </li>
                ))}
                {idIntegrity.duplicates.map((dup) => (
                  <li key={`dup-${dup.normalizedId}`}>
                    Duplicate Faculty ID <span className="font-semibold">{dup.displayId}</span>{' '}
                    shared by {dup.profiles.map((p) => p.fullName).join(', ')}.
                  </li>
                ))}
              </ul>
            </div>
          </div>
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
            className="p-1 rounded-lg hover:bg-white/60 transition"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="glass-panel rounded-2xl p-4">
          <p className="text-[11.5px] font-medium text-[#64748B] uppercase tracking-wider">
            Total Faculty
          </p>
          <p className="text-2xl font-bold text-[#172554] tabular-nums mt-1">{stats.total}</p>
          <p className="text-[11.5px] text-[#64748B] mt-0.5">Registered in Faculty Master</p>
        </div>
        <div className="glass-panel rounded-2xl p-4">
          <p className="text-[11.5px] font-medium text-[#64748B] uppercase tracking-wider">
            Active Faculty
          </p>
          <p className="text-2xl font-bold text-emerald-700 tabular-nums mt-1">{stats.active}</p>
          <p className="text-[11.5px] text-[#64748B] mt-0.5">Eligible for subject allocation</p>
        </div>
        <div className="glass-panel rounded-2xl p-4">
          <p className="text-[11.5px] font-medium text-[#64748B] uppercase tracking-wider">
            Inactive Faculty
          </p>
          <p className="text-2xl font-bold text-amber-700 tabular-nums mt-1">{stats.inactive}</p>
          <p className="text-[11.5px] text-[#64748B] mt-0.5">Excluded from new assignments</p>
        </div>
        <div className="glass-panel rounded-2xl p-4">
          <p className="text-[11.5px] font-medium text-[#64748B] uppercase tracking-wider">
            Linked Auth Identities
          </p>
          <p className="text-2xl font-bold text-[#3975E8] tabular-nums mt-1">{stats.linked}</p>
          <p className="text-[11.5px] text-[#64748B] mt-0.5">Matched with Firebase Sign-In</p>
        </div>
      </div>

      {/* Directory Search & Status Filter Bar */}
      <div className="glass-panel rounded-2xl p-4 flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by Faculty ID, name, email, department..."
              className="glass-input w-full pl-9 pr-3 py-2 rounded-xl text-[13px]"
            />
          </div>

          <div className="flex items-center gap-1.5 bg-white/55 p-1 rounded-xl border border-white/80">
            {(['all', 'active', 'inactive'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-3 py-1.5 rounded-lg text-[12px] font-medium transition ${
                  statusFilter === tab
                    ? 'bg-gradient-to-r from-[#3975E8] to-[#7657E8] text-white shadow-sm'
                    : 'text-[#64748B] hover:text-[#172554]'
                }`}
              >
                {tab === 'all'
                  ? `All (${stats.total})`
                  : tab === 'active'
                  ? `Active (${stats.active})`
                  : `Inactive (${stats.inactive})`}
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
              faculty member{organizedDirectory.totalFacultyCount === 1 ? '' : 's'} across{' '}
              <strong className="text-[#172554] tabular-nums">
                {organizedDirectory.departmentCount}
              </strong>{' '}
              department{organizedDirectory.departmentCount === 1 ? '' : 's'}
            </span>
            <span>Ordered department-wise · Highest to lowest designation · A–Z by name</span>
          </div>
        )}
      </div>

      {/* Unrecognised Designation Review Notice (only shown when records fall outside configured hierarchy) */}
      {organizedDirectory.totalReviewFlagCount > 0 && (
        <div className="rounded-2xl bg-amber-50/90 border border-amber-200 px-4 py-3.5 text-[12.5px] text-amber-950 flex items-start gap-2.5">
          <AlertTriangle className="w-4.5 h-4.5 shrink-0 mt-0.5 text-amber-600" />
          <div className="space-y-1">
            <p className="font-semibold">
              Designation Hierarchy Review Required ({organizedDirectory.totalReviewFlagCount}{' '}
              record{organizedDirectory.totalReviewFlagCount === 1 ? '' : 's'})
            </p>
            <p className="text-amber-900 leading-relaxed">
              The following designation value
              {organizedDirectory.unrecognizedDesignations.length === 1 ? ' is' : 's are'} not
              covered by the configured academic hierarchy and{' '}
              {organizedDirectory.unrecognizedDesignations.length === 1 ? 'has' : 'have'} been
              placed after recognised designations without altering stored records:{' '}
              {organizedDirectory.unrecognizedDesignations.map((item, idx) => (
                <span key={item.designation}>
                  {idx > 0 ? ', ' : ''}
                  <strong className="text-amber-950">{item.designation}</strong> ({item.count})
                </span>
              ))}
              . Use Edit on flagged rows if a designation requires correction.
            </p>
          </div>
        </div>
      )}

      {/* Empty States or Department-wise Grouped Tables */}
      {facultyProfiles.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center">
          <div className="w-12 h-12 rounded-2xl icon-glass-blue flex items-center justify-center mx-auto mb-3">
            <Users className="w-6 h-6 text-[#3975E8]" />
          </div>
          <h3 className="text-[15px] font-semibold text-[#172554]">
            No Faculty Members Added Yet
          </h3>
          <p className="text-[13px] text-[#64748B] max-w-md mx-auto mt-1">
            Add faculty records individually, import a department CSV roster, or sync registered
            institutional accounts before assigning subjects in Faculty Allocation.
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={openAddModal}
              className="glass-btn-primary px-4 py-2 rounded-xl text-[12.5px] font-semibold inline-flex items-center gap-1.5"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Add First Faculty</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCsvText('');
                setImportOpen(true);
              }}
              className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5"
            >
              <Upload className="w-3.5 h-3.5 text-[#5A67E8]" />
              <span>Import CSV Roster</span>
            </button>
          </div>
        </div>
      ) : organizedDirectory.groups.length === 0 ? (
        <div className="glass-panel rounded-2xl p-8 text-center">
          <p className="text-[13.5px] font-medium text-[#172554]">
            No faculty records match the current search or status filter.
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setStatusFilter('all');
            }}
            className="mt-2.5 text-[12.5px] font-medium text-[#3975E8] hover:underline"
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
              {/* Department Section Heading */}
              <div className="px-4 sm:px-5 py-3.5 border-b border-white/80 bg-white/55 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
                    <Building2 className="w-4 h-4 text-[#3975E8]" />
                  </div>
                  <h3 className="text-[15px] font-semibold text-[#172554] leading-snug truncate">
                    {group.departmentName}{' '}
                    <span className="font-normal text-[#64748B]">–</span>{' '}
                    <span className="text-[#3975E8] tabular-nums">
                      {group.members.length} {group.members.length === 1 ? 'Faculty' : 'Faculty'}
                    </span>
                  </h3>
                </div>

                {group.reviewFlagCount > 0 && (
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-amber-800">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span>
                      {group.reviewFlagCount} designation
                      {group.reviewFlagCount === 1 ? '' : 's'} for review
                    </span>
                  </span>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/70 bg-white/45 text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                      <th className="py-3 px-4">Faculty ID (Username)</th>
                      <th className="py-3 px-4">Faculty Name</th>
                      <th className="py-3 px-4">Institutional Email</th>
                      <th className="py-3 px-4">Designation</th>
                      <th className="py-3 px-4 text-center">Active Subjects</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Updated</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/60 text-[13px]">
                    {group.members.map(({ profile, designationInfo }) => {
                      const assignedCount = activeAssignmentCountByProfileId.get(profile.id) ?? 0;
                      const isMissingCode = !normalizeFacultyId(profile.facultyCode);
                      const isDuplicateCode = idIntegrity.duplicateProfileIds.has(profile.id);
                      return (
                        <tr
                          key={profile.id}
                          className={`transition hover:bg-white/60 ${
                            isMissingCode || isDuplicateCode || designationInfo.needsAdminReview
                              ? 'bg-amber-50/40'
                              : !profile.active
                              ? 'bg-slate-50/45 text-[#64748B]'
                              : ''
                          }`}
                        >
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="font-semibold text-[#172554] tabular-nums">
                              {profile.facultyCode || '—'}
                            </div>
                            {isMissingCode ? (
                              <div className="text-[11px] font-medium text-amber-700 mt-0.5">
                                Missing Faculty ID
                              </div>
                            ) : isDuplicateCode ? (
                              <div className="text-[11px] font-medium text-rose-700 mt-0.5">
                                Duplicate Faculty ID
                              </div>
                            ) : (
                              <div className="text-[11px] text-[#64748B] mt-0.5">
                                Login Username
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-[#172554]">{profile.fullName}</div>
                            {profile.authUid && (
                              <div className="text-[11px] text-[#3975E8] font-medium mt-0.5">
                                Auth Linked
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <div className="text-[#172554]">{profile.email}</div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="text-[#172554] font-medium">
                              {profile.designation || '—'}
                            </div>
                            {designationInfo.needsAdminReview && (
                              <div
                                className="text-[11px] font-medium text-amber-700 mt-0.5 inline-flex items-center gap-1"
                                title={designationInfo.reviewReason || undefined}
                              >
                                <AlertTriangle className="w-3 h-3 shrink-0 text-amber-600" />
                                <span>Admin Review Required</span>
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-center tabular-nums font-semibold text-[#172554]">
                            {assignedCount}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center gap-1.5 text-[12px] font-semibold ${
                                profile.active ? 'text-emerald-700' : 'text-amber-700'
                              }`}
                            >
                              <span
                                className={`w-2 h-2 rounded-full ${
                                  profile.active ? 'bg-emerald-500' : 'bg-amber-500'
                                }`}
                              />
                              {profile.active ? 'Active' : 'Inactive'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-[12px] text-[#64748B] whitespace-nowrap tabular-nums">
                            {formatDateTime(profile.updatedAt)}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditModal(profile)}
                                className="glass-btn px-2.5 py-1.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1"
                              >
                                <Edit3 className="w-3.5 h-3.5 text-[#3975E8]" />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setStatusTarget(profile)}
                                className={`glass-btn px-2.5 py-1.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1 ${
                                  profile.active
                                    ? 'text-amber-800 hover:text-amber-900'
                                    : 'text-emerald-800 hover:text-emerald-900'
                                }`}
                              >
                                {profile.active ? (
                                  <>
                                    <UserX className="w-3.5 h-3.5 text-amber-600" />
                                    <span>Deactivate</span>
                                  </>
                                ) : (
                                  <>
                                    <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                                    <span>Reactivate</span>
                                  </>
                                )}
                              </button>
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

      {/* Add / Edit Faculty Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel-strong rounded-3xl w-full max-w-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-white/80 flex items-center justify-between">
              <div>
                <h3 className="text-[16px] font-semibold text-[#172554]">
                  {editingProfile ? 'Edit Faculty Profile' : 'Add Faculty Member'}
                </h3>
                <p className="text-[12px] text-[#64748B] mt-0.5">
                  Stable institutional record used for Faculty Allocation and Faculty Portal access.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveForm} className="p-6 space-y-4">
              {formError && (
                <div className="rounded-xl bg-rose-50/90 border border-rose-200 px-3.5 py-2.5 text-[12.5px] text-rose-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[12px] font-semibold text-[#172554] mb-1">
                    Faculty ID (Login Username) *
                  </label>
                  <input
                    type="text"
                    value={form.facultyCode}
                    onChange={(e) => setForm((prev) => ({ ...prev, facultyCode: e.target.value }))}
                    placeholder="e.g., SRMCP001"
                    className="glass-input w-full px-3 py-2 rounded-xl text-[13px]"
                    required
                  />
                  <p className="text-[11px] text-[#64748B] mt-1">
                    Unique institutional Faculty ID used directly as the faculty portal username.
                  </p>
                </div>
                <div>
                  <label className="block text-[12px] font-semibold text-[#172554] mb-1">
                    Full Name *
                  </label>
                  <input
                    type="text"
                    value={form.fullName}
                    onChange={(e) => setForm((prev) => ({ ...prev, fullName: e.target.value }))}
                    placeholder="Full institutional name"
                    className="glass-input w-full px-3 py-2 rounded-xl text-[13px]"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-[12px] font-semibold text-[#172554] mb-1">
                  Institutional Email *
                </label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm((prev) => ({ ...prev, email: e.target.value }))}
                  placeholder="name@srmist.edu.in"
                  className="glass-input w-full px-3 py-2 rounded-xl text-[13px]"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[12px] font-semibold text-[#172554] mb-1">
                    Department
                  </label>
                  <input
                    type="text"
                    value={form.department}
                    onChange={(e) => setForm((prev) => ({ ...prev, department: e.target.value }))}
                    placeholder="e.g., Pharmaceutics"
                    className="glass-input w-full px-3 py-2 rounded-xl text-[13px]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-semibold text-[#172554] mb-1">
                    Designation
                  </label>
                  <input
                    type="text"
                    value={form.designation}
                    onChange={(e) => setForm((prev) => ({ ...prev, designation: e.target.value }))}
                    placeholder="e.g., Associate Professor"
                    className="glass-input w-full px-3 py-2 rounded-xl text-[13px]"
                  />
                </div>
              </div>

              <div className="glass-subsurface rounded-xl px-3.5 py-2.5 flex items-center justify-between">
                <div>
                  <p className="text-[12.5px] font-semibold text-[#172554]">Active Status</p>
                  <p className="text-[11.5px] text-[#64748B]">
                    Only active faculty appear as assignable options in Faculty Allocation.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.active}
                    onChange={(e) => setForm((prev) => ({ ...prev, active: e.target.checked }))}
                    className="w-4 h-4 rounded accent-[#3975E8]"
                  />
                  <span className="text-[12.5px] font-semibold text-[#172554]">
                    {form.active ? 'Active' : 'Inactive'}
                  </span>
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="glass-btn-primary px-5 py-2 rounded-xl text-[12.5px] font-semibold"
                >
                  {saving ? 'Saving…' : editingProfile ? 'Save Changes' : 'Add Faculty'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Deactivate / Reactivate Confirmation Modal */}
      {statusTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel-strong rounded-3xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  statusTarget.active ? 'bg-amber-100/80 text-amber-700' : 'bg-emerald-100/80 text-emerald-700'
                }`}
              >
                {statusTarget.active ? (
                  <UserX className="w-5 h-5" />
                ) : (
                  <UserCheck className="w-5 h-5" />
                )}
              </div>
              <div>
                <h3 className="text-[15.5px] font-semibold text-[#172554]">
                  {statusTarget.active ? 'Deactivate Faculty Member?' : 'Reactivate Faculty Member?'}
                </h3>
                <p className="text-[12.5px] text-[#64748B] mt-1">
                  <span className="font-semibold text-[#172554]">{statusTarget.fullName}</span> (
                  {statusTarget.facultyCode} · {statusTarget.email})
                </p>
              </div>
            </div>

            <div className="glass-subsurface rounded-xl p-3.5 text-[12.5px] text-[#475569] leading-relaxed">
              {statusTarget.active ? (
                <>
                  Deactivated faculty members cannot be newly assigned or carried forward into
                  upcoming academic allocations. All historical allocations, question bank entries,
                  and submitted question papers authored by this faculty remain intact.
                </>
              ) : (
                <>
                  Reactivating this profile immediately restores eligibility in Faculty Allocation
                  dropdowns and future academic year carry-forwards.
                </>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setStatusTarget(null)}
                className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmToggleStatus}
                disabled={togglingStatus}
                className={`px-4 py-2 rounded-xl text-[12.5px] font-semibold text-white transition ${
                  statusTarget.active
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {togglingStatus
                  ? 'Updating…'
                  : statusTarget.active
                  ? 'Confirm Deactivate'
                  : 'Confirm Reactivate'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CSV Import Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-panel-strong rounded-3xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-white/80 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center">
                  <FileSpreadsheet className="w-4.5 h-4.5 text-[#3975E8]" />
                </div>
                <div>
                  <h3 className="text-[16px] font-semibold text-[#172554]">
                    Import Faculty Records (CSV)
                  </h3>
                  <p className="text-[12px] text-[#64748B]">
                    Upload or paste CSV rows. Existing records matched by Email or Faculty ID will be updated cleanly.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="p-1.5 rounded-xl hover:bg-white/70 text-[#64748B]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 overflow-y-auto flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleCsvFileUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5"
                  >
                    <Upload className="w-3.5 h-3.5 text-[#3975E8]" />
                    <span>Choose CSV File</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadCsvTemplate}
                    className="glass-btn px-3.5 py-2 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5 text-[#5A67E8]" />
                    <span>Download Blank Template</span>
                  </button>
                </div>
                <span className="text-[11.5px] text-[#64748B]">
                  Required columns: Faculty ID, Full Name, Email (Faculty ID is used as username)
                </span>
              </div>

              <textarea
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                rows={5}
                placeholder={'Faculty ID,Full Name,Email,Department,Designation,Status\n...'}
                className="glass-input w-full rounded-xl p-3 text-[12.5px] font-mono leading-relaxed"
              />

              {parsedCsvRows.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-semibold text-[#172554]">
                      Preview ({parsedCsvRows.length} rows parsed)
                    </span>
                    <span className="text-[#64748B]">
                      <span className="font-semibold text-emerald-700">
                        {validCsvRows.length} valid
                      </span>{' '}
                      ·{' '}
                      <span className="font-semibold text-rose-700">
                        {parsedCsvRows.length - validCsvRows.length} with errors
                      </span>
                    </span>
                  </div>

                  <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200/75 bg-white/65">
                    <table className="w-full text-left text-[12px] border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200/70 bg-white/80 text-[11px] uppercase text-[#64748B]">
                          <th className="py-2 px-3">Row</th>
                          <th className="py-2 px-3">Faculty ID</th>
                          <th className="py-2 px-3">Full Name</th>
                          <th className="py-2 px-3">Email</th>
                          <th className="py-2 px-3">Validation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200/60">
                        {parsedCsvRows.map((row) => (
                          <tr
                            key={row.rowNumber}
                            className={row.errors.length > 0 ? 'bg-rose-50/70' : ''}
                          >
                            <td className="py-2 px-3 tabular-nums text-[#64748B]">
                              #{row.rowNumber}
                            </td>
                            <td className="py-2 px-3 font-medium text-[#172554]">
                              {row.facultyCode || '—'}
                            </td>
                            <td className="py-2 px-3 text-[#172554]">{row.fullName || '—'}</td>
                            <td className="py-2 px-3 text-[#475569]">{row.email || '—'}</td>
                            <td className="py-2 px-3">
                              {row.errors.length > 0 ? (
                                <span className="text-rose-700 font-medium">
                                  {row.errors.join('; ')}
                                </span>
                              ) : row.existingMatchId ? (
                                <span className="text-[#3975E8] font-medium">Update Existing</span>
                              ) : (
                                <span className="text-emerald-700 font-medium">Ready to Add</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-white/80 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="glass-btn px-4 py-2 rounded-xl text-[12.5px] font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleImportValidRows}
                disabled={importing || validCsvRows.length === 0}
                className="glass-btn-primary px-5 py-2 rounded-xl text-[12.5px] font-semibold"
              >
                {importing
                  ? 'Importing…'
                  : `Import ${validCsvRows.length} Valid Record${
                      validCsvRows.length === 1 ? '' : 's'
                    }`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
