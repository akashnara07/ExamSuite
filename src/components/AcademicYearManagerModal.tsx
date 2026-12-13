import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Edit3,
  Loader2,
  Plus,
  Power,
  Star,
  X,
} from 'lucide-react';
import {
  buildAcademicYearRecord,
  countAcademicYearDependencies,
  resolveAcademicYearOptions,
  resolveCurrentAcademicYear,
  validateAcademicYearDraft,
  type AcademicYearDependencySummary,
  type AcademicYearOptionItem,
} from '../services/academicYearRegistry';
import type {
  AcademicYearRecord,
  AcademicYearStatus,
  AllocationDraft,
  AuthUser,
  CurriculumBatch,
  DraftPaper,
  InstitutionalSettings,
  Subject,
  SubjectActivation,
  SubjectAllocation,
  SubmittedPaper,
} from '../types/exam';

interface AcademicYearManagerModalProps {
  open: boolean;
  onClose: () => void;
  user: AuthUser;
  settings: InstitutionalSettings;
  academicYears: AcademicYearRecord[];
  batches?: CurriculumBatch[];
  subjects?: Subject[];
  subjectActivations?: SubjectActivation[];
  allocations?: SubjectAllocation[];
  allocationDrafts?: AllocationDraft[];
  drafts?: DraftPaper[];
  submissions?: SubmittedPaper[];
  onSaveAcademicYear: (
    record: AcademicYearRecord,
    onStage?: (stage: 'saving' | 'verifying') => void
  ) => Promise<{
    saved: AcademicYearRecord;
    academicYears: AcademicYearRecord[];
    serverConfirmed: boolean;
  }>;
  onSelectAcademicYear?: (academicYearName: string) => void;
}

interface FormState {
  name: string;
  startDate: string;
  endDate: string;
  status: AcademicYearStatus;
  isCurrent: boolean;
}

const EMPTY_FORM: FormState = {
  name: '',
  startDate: '',
  endDate: '',
  status: 'active',
  isCurrent: false,
};

function formatDateDisplay(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function summarizeDependencies(dep: AcademicYearDependencySummary): string {
  if (dep.total === 0) return 'No linked examination records yet';
  const parts: string[] = [];
  if (dep.curriculumBatches > 0) parts.push(`${dep.curriculumBatches} curriculum batch${dep.curriculumBatches === 1 ? '' : 'es'}`);
  if (dep.subjects > 0) parts.push(`${dep.subjects} subject${dep.subjects === 1 ? '' : 's'}`);
  if (dep.subjectActivations > 0) parts.push(`${dep.subjectActivations} activation${dep.subjectActivations === 1 ? '' : 's'}`);
  if (dep.allocations > 0) parts.push(`${dep.allocations} allocation${dep.allocations === 1 ? '' : 's'}`);
  if (dep.allocationDrafts > 0) parts.push(`${dep.allocationDrafts} allocation draft${dep.allocationDrafts === 1 ? '' : 's'}`);
  if (dep.drafts > 0) parts.push(`${dep.drafts} paper draft${dep.drafts === 1 ? '' : 's'}`);
  if (dep.submissions > 0) parts.push(`${dep.submissions} submission${dep.submissions === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

export const AcademicYearManagerModal: React.FC<AcademicYearManagerModalProps> = ({
  open,
  onClose,
  user,
  settings,
  academicYears,
  batches = [],
  subjects = [],
  subjectActivations = [],
  allocations = [],
  allocationDrafts = [],
  drafts = [],
  submissions = [],
  onSaveAcademicYear,
  onSelectAcademicYear,
}) => {
  const [formMode, setFormMode] = useState<'closed' | 'create' | 'edit'>('closed');
  const [editingRecord, setEditingRecord] = useState<AcademicYearRecord | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saveStage, setSaveStage] = useState<'idle' | 'saving' | 'verifying'>('idle');
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Deactivation confirmation target (required when dependent activity exists)
  const [confirmDeactivate, setConfirmDeactivate] = useState<{
    record: AcademicYearRecord;
    dependencies: AcademicYearDependencySummary;
    fromForm?: boolean;
  } | null>(null);

  const extraHistoricalValues = useMemo(() => {
    const vals: Array<string | undefined | null> = [settings.defaultAcademicYear];
    for (const b of batches) vals.push(b.academicYear);
    for (const s of subjects) vals.push(s.academicYear);
    for (const a of subjectActivations) vals.push(a.academicYear);
    for (const alloc of allocations) vals.push(alloc.academicYear);
    for (const d of allocationDrafts) vals.push(d.academicYear);
    for (const dr of drafts) vals.push(dr.academicYear);
    for (const sub of submissions) vals.push(sub.academicYear);
    return vals;
  }, [
    settings.defaultAcademicYear,
    batches,
    subjects,
    subjectActivations,
    allocations,
    allocationDrafts,
    drafts,
    submissions,
  ]);

  const allOptions = useMemo(
    () =>
      resolveAcademicYearOptions({
        registry: academicYears,
        extraValues: extraHistoricalValues,
        includeInactive: true,
        fallbackDefault: settings.defaultAcademicYear,
      }),
    [academicYears, extraHistoricalValues, settings.defaultAcademicYear]
  );

  const dependencyMap = useMemo(() => {
    const map = new Map<string, AcademicYearDependencySummary>();
    for (const opt of allOptions) {
      map.set(
        opt.canonicalKey,
        countAcademicYearDependencies(opt.value, {
          batches,
          subjects,
          subjectActivations,
          allocations,
          allocationDrafts,
          drafts,
          submissions,
        })
      );
    }
    return map;
  }, [allOptions, batches, subjects, subjectActivations, allocations, allocationDrafts, drafts, submissions]);

  const currentAcademicYearLabel = useMemo(
    () => resolveCurrentAcademicYear(academicYears, settings.defaultAcademicYear),
    [academicYears, settings.defaultAcademicYear]
  );

  if (!open) return null;

  const isBusy = saveStage !== 'idle';
  const editingDeps = editingRecord
    ? dependencyMap.get(editingRecord.canonicalKey) ?? {
        curriculumBatches: 0,
        subjects: 0,
        subjectActivations: 0,
        allocations: 0,
        allocationDrafts: 0,
        drafts: 0,
        submissions: 0,
        total: 0,
      }
    : null;

  const openCreateForm = (prefillName = '') => {
    setFormMode('create');
    setEditingRecord(null);
    setForm({
      name: prefillName,
      startDate: '',
      endDate: '',
      status: 'active',
      isCurrent: academicYears.length === 0 && Boolean(prefillName),
    });
    setFormError(null);
    setConfirmDeactivate(null);
  };

  const openEditForm = (record: AcademicYearRecord) => {
    setFormMode('edit');
    setEditingRecord(record);
    setForm({
      name: record.name,
      startDate: record.startDate || '',
      endDate: record.endDate || '',
      status: record.status,
      isCurrent: record.isCurrent,
    });
    setFormError(null);
    setConfirmDeactivate(null);
  };

  const executePersist = async (record: AcademicYearRecord, isNew: boolean) => {
    setFormError(null);
    setBanner(null);
    setSaveStage('saving');
    try {
      const result = await onSaveAcademicYear(record, (stage) => setSaveStage(stage));
      setFormMode('closed');
      setEditingRecord(null);
      setConfirmDeactivate(null);
      if (isNew && result.saved.status === 'active') {
        onSelectAcademicYear?.(result.saved.name);
      }
      setBanner({
        type: 'success',
        message: result.serverConfirmed
          ? `Academic Year "${result.saved.name}" saved and confirmed on Firestore server readback. It is now available across all ExamSuite modules.`
          : `Academic Year "${result.saved.name}" saved locally and updated across all ExamSuite modules.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save Academic Year.';
      setFormError(msg);
      setBanner({ type: 'error', message: msg });
    } finally {
      setSaveStage('idle');
    }
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const validation = validateAcademicYearDraft(
      {
        name: form.name,
        startDate: form.startDate || null,
        endDate: form.endDate || null,
        status: form.status,
        isCurrent: form.isCurrent,
      },
      academicYears,
      editingRecord?.id ?? null
    );

    if (!validation.valid) {
      setFormError(validation.error || 'Please review the Academic Year fields.');
      return;
    }

    const actor = user.displayName || user.username || user.email || 'Admin';
    const nextRecord = buildAcademicYearRecord({
      name: form.name,
      startDate: form.startDate || null,
      endDate: form.endDate || null,
      status: form.status,
      isCurrent: form.isCurrent,
      actor,
      existing: editingRecord,
    });

    // Require explicit confirmation before deactivating when dependent examination activity exists
    if (
      editingRecord &&
      editingRecord.status === 'active' &&
      nextRecord.status === 'inactive' &&
      editingDeps &&
      editingDeps.total > 0
    ) {
      setConfirmDeactivate({
        record: nextRecord,
        dependencies: editingDeps,
        fromForm: true,
      });
      return;
    }

    await executePersist(nextRecord, !editingRecord);
  };

  const handleQuickToggleStatus = async (item: AcademicYearOptionItem) => {
    if (!item.record) {
      openCreateForm(item.value);
      return;
    }
    const deps = dependencyMap.get(item.canonicalKey) ?? {
      curriculumBatches: 0,
      subjects: 0,
      subjectActivations: 0,
      allocations: 0,
      allocationDrafts: 0,
      drafts: 0,
      submissions: 0,
      total: 0,
    };
    const nextStatus: AcademicYearStatus = item.record.status === 'active' ? 'inactive' : 'active';
    const actor = user.displayName || user.username || user.email || 'Admin';
    const updated = buildAcademicYearRecord({
      name: item.record.name,
      startDate: item.record.startDate,
      endDate: item.record.endDate,
      status: nextStatus,
      isCurrent: nextStatus === 'active' ? item.record.isCurrent : false,
      actor,
      existing: item.record,
    });

    if (nextStatus === 'inactive' && deps.total > 0) {
      setConfirmDeactivate({
        record: updated,
        dependencies: deps,
        fromForm: false,
      });
      return;
    }

    await executePersist(updated, false);
  };

  const handleSetAsCurrent = async (item: AcademicYearOptionItem) => {
    const actor = user.displayName || user.username || user.email || 'Admin';
    const record = buildAcademicYearRecord({
      name: item.record?.name || item.value,
      startDate: item.record?.startDate ?? null,
      endDate: item.record?.endDate ?? null,
      status: 'active',
      isCurrent: true,
      actor,
      existing: item.record ?? null,
    });
    await executePersist(record, !item.record);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ay-manager-title"
    >
      <div className="glass-panel-strong rounded-3xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-white/80 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
              <Calendar className="w-4.5 h-4.5 text-[#3975E8]" />
            </div>
            <div className="min-w-0">
              <h2 id="ay-manager-title" className="text-[17px] font-semibold text-[#172554] leading-tight">
                Manage Academic Years
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                Central institutional registry shared automatically across Curriculum, Subjects, Allocations, Question Bank, Paper Builder, and Reports.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            aria-label="Close Academic Year Manager"
            className="p-2 rounded-xl hover:bg-white/70 text-[#64748B] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-6 overflow-y-auto space-y-4">
          {/* Currently Active Academic Year Bar + Add Button */}
          <div className="glass-subsurface rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                Currently Active Academic Year
              </p>
              <p className="text-base font-bold text-[#172554] font-mono-num mt-0.5">
                {currentAcademicYearLabel || 'Not set'}
              </p>
              <p className="text-[11.5px] text-[#64748B] mt-0.5">
                Academic Year is independent of PCI Regulation. Changing the active year never modifies historical records.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openCreateForm()}
              disabled={isBusy}
              className="glass-btn-primary px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Academic Year</span>
            </button>
          </div>

          {/* Feedback Banner */}
          {banner && (
            <div
              className={`rounded-2xl px-4 py-3 flex items-start justify-between gap-3 border text-xs ${
                banner.type === 'success'
                  ? 'bg-emerald-50/90 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50/90 border-rose-200 text-rose-900'
              }`}
            >
              <div className="flex items-start gap-2 min-w-0">
                {banner.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                )}
                <span className="font-medium leading-relaxed">{banner.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setBanner(null)}
                className="p-0.5 rounded hover:bg-white/60 cursor-pointer"
                aria-label="Dismiss message"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Deactivation Confirmation Panel (Mandatory when dependent activity exists) */}
          {confirmDeactivate && (
            <div className="rounded-2xl bg-amber-50/95 border border-amber-200 p-4 space-y-3 text-xs text-amber-950">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4.5 h-4.5 text-amber-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-semibold text-sm text-amber-950">
                    Confirm Deactivation of Academic Year {confirmDeactivate.record.name}
                  </p>
                  <p className="text-amber-900 leading-relaxed">
                    This Academic Year has{' '}
                    <strong className="tabular-nums">{confirmDeactivate.dependencies.total}</strong>{' '}
                    linked institutional record{confirmDeactivate.dependencies.total === 1 ? '' : 's'}:{' '}
                    {summarizeDependencies(confirmDeactivate.dependencies)}.
                  </p>
                  <p className="text-amber-900 leading-relaxed">
                    Deactivating marks it as <strong>Inactive</strong> so it is no longer offered for
                    new creation forms, while preserving all historical curriculum, activations,
                    allocations, question papers, and reports untouched.
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDeactivate(null)}
                  disabled={isBusy}
                  className="glass-btn px-3.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void executePersist(confirmDeactivate.record, false)}
                  disabled={isBusy}
                  className="px-4 py-1.5 rounded-xl text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {saveStage === 'verifying'
                      ? 'Verifying Readback…'
                      : saveStage === 'saving'
                      ? 'Saving…'
                      : 'Confirm Deactivate'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Create / Edit Academic Year Form */}
          {formMode !== 'closed' && (
            <form
              onSubmit={handleSubmitForm}
              className="rounded-2xl border border-sky-200/80 bg-white/75 p-4 space-y-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#172554]">
                  {formMode === 'edit'
                    ? `Edit Academic Year (${editingRecord?.name})`
                    : 'Register New Academic Year'}
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setFormMode('closed');
                    setEditingRecord(null);
                    setFormError(null);
                  }}
                  disabled={isBusy}
                  className="text-xs text-[#64748B] hover:text-[#172554] cursor-pointer"
                >
                  Cancel
                </button>
              </div>

              {formError && (
                <div className="rounded-xl bg-rose-50/90 border border-rose-200 px-3 py-2 text-xs text-rose-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="ay-name-input"
                    className="block text-xs font-semibold text-[#172554] mb-1"
                  >
                    Academic Year Display Name *
                  </label>
                  <input
                    id="ay-name-input"
                    type="text"
                    value={form.name}
                    onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder="e.g., 2027-2028 or 2027–28"
                    disabled={formMode === 'edit' && Boolean(editingDeps && editingDeps.total > 0)}
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs font-mono-num disabled:opacity-65"
                    required
                  />
                  <p className="text-[11px] text-[#64748B] mt-1">
                    {formMode === 'edit' && editingDeps && editingDeps.total > 0
                      ? 'Display name is locked because linked historical records exist.'
                      : 'Consecutive year span only (e.g. 2026-2027 or 2026–27). Regulations like PCI 2026 are managed separately.'}
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="ay-status-select"
                    className="block text-xs font-semibold text-[#172554] mb-1"
                  >
                    Status *
                  </label>
                  <select
                    id="ay-status-select"
                    value={form.status}
                    onChange={(e) => {
                      const nextStatus = e.target.value as AcademicYearStatus;
                      setForm((prev) => ({
                        ...prev,
                        status: nextStatus,
                        isCurrent: nextStatus === 'active' ? prev.isCurrent : false,
                      }));
                    }}
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="active">Active (Selectable across ExamSuite)</option>
                    <option value="inactive">Inactive (Historical archive only)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="ay-start-date"
                    className="block text-xs font-semibold text-[#172554] mb-1"
                  >
                    Start Date (optional)
                  </label>
                  <input
                    id="ay-start-date"
                    type="date"
                    value={form.startDate}
                    onChange={(e) => setForm((prev) => ({ ...prev, startDate: e.target.value }))}
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs font-mono-num"
                  />
                </div>

                <div>
                  <label
                    htmlFor="ay-end-date"
                    className="block text-xs font-semibold text-[#172554] mb-1"
                  >
                    End Date (optional)
                  </label>
                  <input
                    id="ay-end-date"
                    type="date"
                    value={form.endDate}
                    onChange={(e) => setForm((prev) => ({ ...prev, endDate: e.target.value }))}
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs font-mono-num"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2.5 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={form.isCurrent}
                  disabled={form.status !== 'active'}
                  onChange={(e) => setForm((prev) => ({ ...prev, isCurrent: e.target.checked }))}
                  className="mt-0.5 w-4 h-4 rounded accent-[#3975E8]"
                />
                <span className="text-xs text-[#172554]">
                  <strong>Set as Currently Active Academic Year</strong>
                  <span className="block text-[11px] text-[#64748B]">
                    Makes this the default selected Academic Year for new workflows without modifying any historical records.
                  </span>
                </span>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/70">
                <p className="text-[11px] text-[#64748B]">
                  No duplicate subjects, allocations, or examination papers are auto-created.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setFormMode('closed');
                      setEditingRecord(null);
                      setFormError(null);
                    }}
                    disabled={isBusy}
                    className="glass-btn px-3.5 py-2 rounded-xl text-xs font-medium cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isBusy}
                    className="glass-btn-primary px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>
                      {saveStage === 'verifying'
                        ? 'Verifying Firestore Readback…'
                        : saveStage === 'saving'
                        ? 'Saving to Firestore…'
                        : formMode === 'edit'
                        ? 'Save Changes'
                        : 'Save Academic Year'}
                    </span>
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Available Academic Years List */}
          <div className="rounded-2xl border border-white/80 bg-white/60 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200/70 bg-white/50 flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
                Registered &amp; Historical Academic Years ({allOptions.length})
              </h3>
              <span className="text-[11px] text-[#64748B]">
                Historical records are never silently deleted
              </span>
            </div>

            {allOptions.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#64748B]">
                No Academic Years registered yet. Click <strong>Add Academic Year</strong> to create
                the first institutional Academic Year.
              </div>
            ) : (
              <div className="divide-y divide-slate-200/60">
                {allOptions.map((item) => {
                  const deps = dependencyMap.get(item.canonicalKey);
                  const dateRange =
                    item.startDate || item.endDate
                      ? `${formatDateDisplay(item.startDate) || '—'} to ${
                          formatDateDisplay(item.endDate) || '—'
                        }`
                      : null;

                  return (
                    <div
                      key={item.canonicalKey}
                      className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 hover:bg-white/60 transition"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="text-sm font-bold text-[#172554] font-mono-num">
                            {item.value}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span
                            className={`text-xs font-semibold ${
                              item.status === 'active' ? 'text-emerald-700' : 'text-slate-500'
                            }`}
                          >
                            {item.status === 'active' ? 'Active' : 'Inactive'}
                          </span>
                          {item.isCurrent && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">
                                ·
                              </span>
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#3975E8]">
                                <Star className="w-3 h-3 fill-[#3975E8]" />
                                Currently Active
                              </span>
                            </>
                          )}
                          {!item.isRegistered && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">
                                ·
                              </span>
                              <span className="text-[11px] font-medium text-amber-700">
                                Detected in existing records (not yet registered)
                              </span>
                            </>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[#64748B]">
                          {dateRange && (
                            <>
                              <span className="tabular-nums">{dateRange}</span>
                              <span aria-hidden="true">·</span>
                            </>
                          )}
                          <span>{deps ? summarizeDependencies(deps) : 'No linked records'}</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {!item.isRegistered ? (
                          <button
                            type="button"
                            onClick={() => openCreateForm(item.value)}
                            disabled={isBusy}
                            className="glass-btn px-3 py-1.5 rounded-lg text-xs font-medium text-[#3975E8] whitespace-nowrap cursor-pointer"
                          >
                            Register in Central Registry
                          </button>
                        ) : (
                          <>
                            {item.status === 'active' && !item.isCurrent && (
                              <button
                                type="button"
                                onClick={() => void handleSetAsCurrent(item)}
                                disabled={isBusy}
                                className="glass-btn px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#3975E8] inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                                title="Set as Currently Active Academic Year"
                              >
                                <Star className="w-3 h-3" />
                                <span>Set Active Year</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => item.record && openEditForm(item.record)}
                              disabled={isBusy}
                              className="glass-btn px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                            >
                              <Edit3 className="w-3 h-3 text-[#3975E8]" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleQuickToggleStatus(item)}
                              disabled={isBusy}
                              className={`glass-btn px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                                item.status === 'active'
                                  ? 'text-amber-800 hover:text-amber-900'
                                  : 'text-emerald-800 hover:text-emerald-900'
                              }`}
                            >
                              <Power className="w-3 h-3" />
                              <span>{item.status === 'active' ? 'Deactivate' : 'Activate'}</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
