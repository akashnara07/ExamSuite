import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Building2,
  Check,
  CheckCircle2,
  Loader2,
  Mail,
  Search,
  UserCheck,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import {
  formatFacultyDisplayWithId,
  normalizeFacultyId,
  searchFacultyMasterForAssignment,
  type ResolvedAllocationContext,
  type SubjectAllocationRowView,
} from '../services/allocationLogic';
import { getCurriculumMappingSummary } from '../services/subjectRegistry';
import type { FacultyProfile, Subject } from '../types/exam';

interface SubjectAssignmentModalProps {
  context: ResolvedAllocationContext;
  row: SubjectAllocationRowView;
  facultyProfiles: FacultyProfile[];
  onSaveDraftAssignment: (subjectId: string, faculty: FacultyProfile | null) => Promise<void>;
  onReplacePublishedDirectly?: (
    allocationId: string,
    newFaculty: FacultyProfile
  ) => Promise<void>;
  onInspectCurriculum: (subject: Subject) => void;
  onClose: () => void;
}

export const SubjectAssignmentModal: React.FC<SubjectAssignmentModalProps> = ({
  context,
  row,
  facultyProfiles,
  onSaveDraftAssignment,
  onReplacePublishedDirectly,
  onInspectCurriculum,
  onClose,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFacultyId, setSelectedFacultyId] = useState<string | null>(
    row.assignedFaculty?.id ?? row.entry.facultyProfileId ?? null
  );
  const [savingMode, setSavingMode] = useState<'idle' | 'draft' | 'replace' | 'clear'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const curriculumSummary = useMemo(
    () => getCurriculumMappingSummary(row.subject),
    [row.subject]
  );

  const filteredFaculty = useMemo(
    () =>
      searchFacultyMasterForAssignment(
        facultyProfiles,
        searchQuery,
        row.assignedFaculty?.id ?? row.entry.facultyProfileId
      ),
    [facultyProfiles, searchQuery, row.assignedFaculty?.id, row.entry.facultyProfileId]
  );

  const selectedFaculty = useMemo(
    () => (selectedFacultyId ? facultyProfiles.find((f) => f.id === selectedFacultyId) ?? null : null),
    [facultyProfiles, selectedFacultyId]
  );

  const currentAssignedId = row.assignedFaculty?.id ?? row.entry.facultyProfileId ?? null;
  const selectionChanged = selectedFacultyId !== currentAssignedId;
  const canReplacePublishedDirectly =
    Boolean(row.publishedAllocation) &&
    Boolean(onReplacePublishedDirectly) &&
    Boolean(selectedFaculty && selectedFaculty.active) &&
    selectedFaculty?.id !== row.publishedAllocation?.facultyProfileId;

  const isBusy = savingMode !== 'idle';

  const handleSaveDraft = async () => {
    if (!selectedFaculty) {
      setErrorMsg('Select an active faculty member from Faculty Master before saving.');
      return;
    }
    if (!selectedFaculty.active) {
      setErrorMsg(
        `${selectedFaculty.fullName} is currently marked Inactive in Faculty Master. Select an active faculty member.`
      );
      return;
    }
    if (!normalizeFacultyId(selectedFaculty.facultyCode)) {
      setErrorMsg(
        `${selectedFaculty.fullName} does not have a Faculty ID in Faculty Master. Update Faculty Master first.`
      );
      return;
    }
    setSavingMode('draft');
    setErrorMsg(null);
    try {
      await onSaveDraftAssignment(row.subject.id, selectedFaculty);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save draft assignment.');
    } finally {
      setSavingMode('idle');
    }
  };

  const handleClearAssignment = async () => {
    setSavingMode('clear');
    setErrorMsg(null);
    try {
      await onSaveDraftAssignment(row.subject.id, null);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to clear draft assignment.');
    } finally {
      setSavingMode('idle');
    }
  };

  const handleReplacePublished = async () => {
    if (!row.publishedAllocation || !onReplacePublishedDirectly || !selectedFaculty) return;
    if (!selectedFaculty.active) {
      setErrorMsg('Replacement faculty must be Active in Faculty Master.');
      return;
    }
    setSavingMode('replace');
    setErrorMsg(null);
    try {
      await onReplacePublishedDirectly(row.publishedAllocation.id, selectedFaculty);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to replace published faculty.');
    } finally {
      setSavingMode('idle');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Assign Faculty for ${row.subject.code}`}
    >
      <div className="glass-panel-strong rounded-3xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl border border-white/80">
        {/* Header */}
        <div className="px-6 py-5 border-b border-slate-200/70 bg-white/55 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <span className="font-mono font-bold text-[#1e3a8a]">{row.subject.code}</span>
              <span className="text-slate-300">·</span>
              <span className="font-semibold text-slate-700">{context.programme}</span>
              <span className="text-slate-300">·</span>
              <span className="text-slate-600">{context.regulation}</span>
              <span className="text-slate-300">·</span>
              <span className="text-slate-600 tabular-nums">
                AY {context.academicYear} · Sem {context.semester}
              </span>
            </div>
            <h2 className="mt-1 text-lg font-bold text-[#172554] leading-snug">
              {row.subject.name}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="p-1.5 rounded-xl hover:bg-slate-200/60 text-slate-500 cursor-pointer shrink-0 disabled:opacity-40"
            aria-label="Close assignment modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {/* Subject Metadata & Linked Curriculum Reference */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="glass-subsurface rounded-2xl p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Year / Semester
              </p>
              <p className="mt-1 font-bold text-slate-900 tabular-nums">
                Year {row.subject.year} · Sem {row.subject.semester}
              </p>
            </div>
            <div className="glass-subsurface rounded-2xl p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Credits
              </p>
              <p className="mt-1 font-bold text-slate-900 tabular-nums">
                {row.subject.credits} Cr
              </p>
            </div>
            <div className="glass-subsurface rounded-2xl p-3 col-span-2 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Linked Curriculum
                </p>
                <p className="mt-1 font-semibold text-[#172554] truncate">
                  {curriculumSummary.label} · {row.subject.units?.length || 0} units ·{' '}
                  {row.subject.clos?.length || 0} CLOs
                </p>
              </div>
              <button
                type="button"
                onClick={() => onInspectCurriculum(row.subject)}
                className="glass-btn px-2.5 py-1.5 rounded-xl text-[11px] font-semibold text-[#172554] inline-flex items-center gap-1 shrink-0 cursor-pointer"
                title="Inspect linked Academic Curriculum LOCF syllabus"
              >
                <BookOpen className="w-3.5 h-3.5 text-sky-600" />
                <span>Inspect</span>
              </button>
            </div>
          </div>

          {/* Current Assignment Status */}
          <div className="rounded-2xl px-4 py-3 bg-white/65 border border-slate-200/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Primary Faculty Assignment
              </p>
              {selectedFaculty ? (
                <p className="mt-0.5 font-semibold text-slate-900">
                  {formatFacultyDisplayWithId(
                    selectedFaculty.fullName,
                    selectedFaculty.facultyCode,
                    selectedFaculty.username
                  )}
                  {selectedFaculty.department ? (
                    <span className="font-normal text-slate-600">
                      {' '}
                      · {selectedFaculty.department}
                    </span>
                  ) : null}
                </p>
              ) : (
                <p className="mt-0.5 text-slate-500 italic">No primary faculty selected yet</p>
              )}
            </div>
            {row.hasInactiveFacultyWarning && (
              <span className="inline-flex items-center gap-1 text-amber-800 font-semibold">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Previous faculty ({row.inactiveFacultyLabel || 'Inactive'}) is inactive
                </span>
              </span>
            )}
          </div>

          {errorMsg && (
            <div className="rounded-2xl px-4 py-3 bg-rose-50 border border-rose-200 text-xs text-rose-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Searchable Faculty Master Picker */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="faculty-assignment-search"
                className="text-xs font-bold text-[#172554] inline-flex items-center gap-1.5"
              >
                <Users className="w-3.5 h-3.5 text-sky-600" />
                <span>Select Primary Faculty from Faculty Master</span>
              </label>
              <span className="text-[11px] text-slate-500 tabular-nums">
                {filteredFaculty.length} faculty match{filteredFaculty.length === 1 ? '' : 'es'}
              </span>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="faculty-assignment-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by Faculty Name, Faculty ID, Department, Designation, or Email…"
                className="glass-input w-full rounded-2xl pl-10 pr-4 py-2.5 text-xs"
                autoFocus
              />
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white/70 max-h-64 overflow-y-auto divide-y divide-slate-200/60">
              {filteredFaculty.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  No active faculty members in Faculty Master match &ldquo;{searchQuery}&rdquo;.
                </div>
              ) : (
                filteredFaculty.map((fac) => {
                  const isSelected = selectedFacultyId === fac.id;
                  const code = normalizeFacultyId(fac.facultyCode);
                  return (
                    <button
                      key={fac.id}
                      type="button"
                      disabled={!fac.active && !isSelected}
                      onClick={() => {
                        setSelectedFacultyId(fac.id);
                        setErrorMsg(null);
                      }}
                      className={`w-full text-left px-4 py-3 flex items-start justify-between gap-3 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-sky-50/90'
                          : fac.active
                          ? 'hover:bg-slate-50/90'
                          : 'opacity-60 cursor-not-allowed bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="text-xs font-bold text-slate-900">{fac.fullName}</span>
                          {code ? (
                            <span className="font-mono text-[11px] font-semibold text-[#1e3a8a]">
                              {code}
                            </span>
                          ) : (
                            <span className="text-[11px] font-semibold text-amber-700">
                              Missing Faculty ID
                            </span>
                          )}
                          {!fac.active && (
                            <span className="text-[11px] font-semibold text-rose-700">
                              Inactive
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
                          {fac.department && (
                            <span className="inline-flex items-center gap-1">
                              <Building2 className="w-3 h-3 text-slate-400" />
                              {fac.department}
                            </span>
                          )}
                          {fac.designation && <span>{fac.designation}</span>}
                          {fac.email && (
                            <span className="inline-flex items-center gap-1 text-slate-500">
                              <Mail className="w-3 h-3 text-slate-400" />
                              {fac.email}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="shrink-0 mt-0.5">
                        {isSelected ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-700">
                            <Check className="w-4 h-4" />
                            <span>Selected</span>
                          </span>
                        ) : (
                          <span className="text-[11px] font-semibold text-slate-400">Select</span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 border-t border-slate-200/70 bg-white/60 flex flex-wrap items-center justify-between gap-2.5">
          <div>
            {currentAssignedId && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleClearAssignment()}
                className="px-3 py-2 rounded-xl text-xs font-semibold text-rose-700 hover:bg-rose-50 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {savingMode === 'clear' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <UserMinus className="w-3.5 h-3.5" />
                )}
                <span>Clear Assignment</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={onClose}
              className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>

            {canReplacePublishedDirectly && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleReplacePublished()}
                className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-emerald-800 border-emerald-300/80 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                title="Immediately update the published allocation record and write an immutable history version"
              >
                {savingMode === 'replace' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                )}
                <span>
                  {savingMode === 'replace' ? 'Replacing…' : 'Replace Published Immediately'}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={isBusy || !selectedFaculty || !selectedFaculty.active}
              onClick={() => void handleSaveDraft()}
              className="glass-btn-primary px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {savingMode === 'draft' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <UserCheck className="w-3.5 h-3.5" />
              )}
              <span>
                {savingMode === 'draft'
                  ? 'Saving Draft…'
                  : selectionChanged
                  ? 'Save Draft Assignment'
                  : 'Keep Assignment'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
