import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  Pencil,
  Plus,
  ChevronDown,
  ChevronRight,
  Library,
  AlertTriangle,
  UserCheck,
  Trash2,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { computeIncompleteSubjectFields, getCreditTier, unitLabel } from '../rules/pci2026';
import {
  buildDeterministicFacultyUid,
  classifyAllocationRecordEligibility,
  formatFacultyDisplayWithId,
  formatFacultyOptionLabel,
  isEligibleTheorySubject,
  normalizeFacultyId,
} from '../services/allocationLogic';
import { generateId } from '../services/db';
import { createBlankSubject } from '../services/locfParser';
import type {
  AuthUser,
  FacultyProfile,
  InstitutionalSettings,
  Subject,
  SubjectAllocation,
} from '../types/exam';
import { SubjectEditorModal } from './SubjectEditorModal';

interface AdminSubjectsViewProps {
  user?: AuthUser;
  settings: InstitutionalSettings;
  subjects: Subject[];
  facultyProfiles?: FacultyProfile[];
  allocations?: SubjectAllocation[];
  initialViewMode?: 'theory' | 'non-theory' | 'allocations';
  viewModeNonce?: number;
  onSaveSubject: (subject: Subject) => Promise<void>;
  onSaveAllocation?: (allocation: SubjectAllocation) => Promise<void>;
  onDeleteAllocation?: (id: string) => Promise<void>;
  onNavigateCurriculum: () => void;
  onOpenFacultyAllocation?: () => void;
}

export const AdminSubjectsView: React.FC<AdminSubjectsViewProps> = ({
  user,
  settings,
  subjects,
  facultyProfiles = [],
  allocations = [],
  initialViewMode = 'theory',
  viewModeNonce = 0,
  onSaveSubject,
  onSaveAllocation,
  onDeleteAllocation,
  onNavigateCurriculum,
  onOpenFacultyAllocation,
}) => {
  const [search, setSearch] = useState('');
  const [programmeFilter, setProgrammeFilter] = useState<string>('ALL');
  const [regulationFilter, setRegulationFilter] = useState<string>('ALL');
  const [semesterFilter, setSemesterFilter] = useState<string>('ALL');
  const [viewMode, setViewMode] = useState<'theory' | 'non-theory' | 'allocations'>(initialViewMode);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingSubject, setEditingSubject] = useState<Subject | null>(null);

  useEffect(() => {
    setViewMode(initialViewMode);
  }, [initialViewMode, viewModeNonce]);

  // Faculty allocation form state
  const [allocSubjectId, setAllocSubjectId] = useState('');
  const [allocFacultyProfileId, setAllocFacultyProfileId] = useState('');
  const [allocBatch, setAllocBatch] = useState('Batch A');
  const [allocAcademicYear, setAllocAcademicYear] = useState(settings.defaultAcademicYear);
  const [allocSaving, setAllocSaving] = useState(false);
  const [allocNotice, setAllocNotice] = useState<string | null>(null);

  const activeFacultyProfiles = useMemo(
    () =>
      facultyProfiles
        .filter((f) => f.active && Boolean(normalizeFacultyId(f.facultyCode)))
        .sort((a, b) => a.fullName.localeCompare(b.fullName)),
    [facultyProfiles]
  );

  const publishedTheory = useMemo(
    () => subjects.filter((s) => s.published && isEligibleTheorySubject(s)),
    [subjects]
  );

  const excludedNonTheory = useMemo(
    () => subjects.filter((s) => !isEligibleTheorySubject(s)),
    [subjects]
  );

  const eligibleAllocations = useMemo(() => {
    const byId = new Map(subjects.map((s) => [s.id, s]));
    return allocations.filter(
      (a) => classifyAllocationRecordEligibility(a, byId.get(a.subjectId)).eligible
    );
  }, [allocations, subjects]);

  const programmes = useMemo(
    () => Array.from(new Set(subjects.map((s) => s.programme).filter(Boolean))).sort(),
    [subjects]
  );

  const regulations = useMemo(
    () =>
      Array.from(
        new Set(
          subjects
            .filter((s) => programmeFilter === 'ALL' || s.programme === programmeFilter)
            .map((s) => s.regulation)
            .filter(Boolean)
        )
      ).sort(),
    [subjects, programmeFilter]
  );

  const filtered = useMemo(() => {
    const base = viewMode === 'theory' ? publishedTheory : excludedNonTheory;
    const q = search.trim().toLowerCase();
    return base.filter((s) => {
      if (programmeFilter !== 'ALL' && s.programme !== programmeFilter) return false;
      if (regulationFilter !== 'ALL' && s.regulation !== regulationFilter) return false;
      if (semesterFilter !== 'ALL' && String(s.semester) !== semesterFilter) return false;
      if (!q) return true;
      return (
        s.code.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q)
      );
    });
  }, [
    publishedTheory,
    excludedNonTheory,
    viewMode,
    search,
    programmeFilter,
    regulationFilter,
    semesterFilter,
  ]);

  const handleAddAllocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSaveAllocation || !allocSubjectId || !allocFacultyProfileId) return;
    const sub = publishedTheory.find((s) => s.id === allocSubjectId);
    const profile = activeFacultyProfiles.find((f) => f.id === allocFacultyProfileId);
    if (!sub || !profile) return;
    const canonicalCode = normalizeFacultyId(profile.facultyCode);
    if (!canonicalCode) return;

    setAllocSaving(true);
    setAllocNotice(null);
    try {
      const record: SubjectAllocation = {
        id: generateId('alloc'),
        programme: sub.programme,
        regulation: sub.regulation,
        year: sub.year,
        semester: sub.semester,
        facultyProfileId: profile.id,
        facultyCode: canonicalCode,
        facultyUid: buildDeterministicFacultyUid(canonicalCode, profile.authUid),
        facultyUsername: canonicalCode,
        facultyEmail: profile.email.toLowerCase(),
        facultyDisplayName: profile.fullName,
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        credits: sub.credits,
        academicYear: allocAcademicYear.trim() || sub.academicYear,
        batch: allocBatch.trim() || 'Regular',
        approved: true,
        allocationStatus: 'published',
        updatedAt: new Date().toISOString(),
      };
      await onSaveAllocation(record);
      setAllocFacultyProfileId('');
      setAllocNotice(
        `Assigned ${sub.code} (${record.batch}) to ${profile.fullName} – ${canonicalCode} as Admin-approved.`
      );
    } finally {
      setAllocSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 glass-subsurface rounded-xl w-fit">
            <button
              type="button"
              onClick={() => setViewMode('theory')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                viewMode === 'theory'
                  ? 'bg-white text-[#172554] shadow-sm'
                  : 'text-[#64748B] hover:text-[#172554]'
              }`}
            >
              Published Theory ({publishedTheory.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode('non-theory')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                viewMode === 'non-theory'
                  ? 'bg-white text-[#172554] shadow-sm'
                  : 'text-[#64748B] hover:text-[#172554]'
              }`}
            >
              Excluded Non-Theory ({excludedNonTheory.length})
            </button>
            {(onOpenFacultyAllocation || onSaveAllocation) && (
              <button
                type="button"
                onClick={() => {
                  if (onOpenFacultyAllocation) {
                    onOpenFacultyAllocation();
                  } else {
                    setViewMode('allocations');
                  }
                }}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
                  viewMode === 'allocations'
                    ? 'bg-white text-[#172554] shadow-sm'
                    : 'text-[#64748B] hover:text-[#172554]'
                }`}
              >
                <UserCheck className="w-3.5 h-3.5" />
                Faculty Allocations ({eligibleAllocations.length})
              </button>
            )}
          </div>

          {viewMode !== 'allocations' && (
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative flex-1 sm:flex-initial">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search code or title…"
                  className="glass-input rounded-xl pl-8 pr-3 py-1.5 text-xs w-full sm:w-56"
                />
              </div>
              {programmes.length > 0 && (
                <select
                  value={programmeFilter}
                  onChange={(e) => {
                    setProgrammeFilter(e.target.value);
                    setRegulationFilter('ALL');
                  }}
                  aria-label="Filter by programme"
                  className="glass-input rounded-xl px-3 py-1.5 text-xs"
                >
                  <option value="ALL">All Programmes</option>
                  {programmes.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              )}
              {regulations.length > 0 && (
                <select
                  value={regulationFilter}
                  onChange={(e) => setRegulationFilter(e.target.value)}
                  aria-label="Filter by regulation"
                  className="glass-input rounded-xl px-3 py-1.5 text-xs"
                >
                  <option value="ALL">All Regulations</option>
                  {regulations.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              )}
              <select
                value={semesterFilter}
                onChange={(e) => setSemesterFilter(e.target.value)}
                aria-label="Filter by semester"
                className="glass-input rounded-xl px-3 py-1.5 text-xs"
              >
                <option value="ALL">All Semesters</option>
                {[1, 2, 3, 4, 5, 6, 7, 8].map((sem) => (
                  <option key={sem} value={String(sem)}>
                    Semester {sem}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() =>
                  setEditingSubject({
                    ...createBlankSubject(settings.defaultAcademicYear),
                    published: true,
                  })
                }
                className="glass-btn-primary rounded-xl px-3.5 py-1.5 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Theory Subject</span>
              </button>
            </div>
          )}
        </div>

        {viewMode === 'allocations' ? (
          <div className="space-y-4">
            <div className="glass-subsurface rounded-2xl p-4 space-y-3">
              <div>
                <h3 className="font-display text-sm font-bold text-[#172554]">
                  Admin-Approved Faculty Subject Allocations
                </h3>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Assign specific Theory subjects and batches to faculty accounts. Once approved
                  allocations exist for a faculty user, their Question Paper Builder restricts
                  paper preparation to those approved subjects and batches.
                </p>
              </div>

              {allocNotice && (
                <div className="rounded-xl bg-emerald-50/90 border border-emerald-200 px-3 py-2 text-xs text-emerald-800">
                  {allocNotice}
                </div>
              )}

              <form
                onSubmit={handleAddAllocation}
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-end"
              >
                <div className="lg:col-span-2 space-y-1">
                  <label className="block text-[11px] font-semibold text-[#172554]">
                    Published Theory Subject *
                  </label>
                  <select
                    required
                    value={allocSubjectId}
                    onChange={(e) => setAllocSubjectId(e.target.value)}
                    className="glass-input w-full rounded-xl px-3 py-1.5 text-xs"
                  >
                    <option value="">Select subject…</option>
                    {publishedTheory.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} — {s.name} ({s.programme})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold text-[#172554]">
                    Faculty Member (Name – Faculty ID) *
                  </label>
                  <select
                    required
                    value={allocFacultyProfileId}
                    onChange={(e) => setAllocFacultyProfileId(e.target.value)}
                    disabled={activeFacultyProfiles.length === 0}
                    className="glass-input w-full rounded-xl px-3 py-1.5 text-xs disabled:opacity-55"
                  >
                    <option value="">
                      {activeFacultyProfiles.length === 0
                        ? 'Add faculty in Faculty Master first…'
                        : 'Select faculty…'}
                    </option>
                    {activeFacultyProfiles.map((f) => (
                      <option key={f.id} value={f.id}>
                        {formatFacultyOptionLabel(f)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold text-[#172554]">
                    Batch &amp; Academic Year
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={allocBatch}
                      onChange={(e) => setAllocBatch(e.target.value)}
                      placeholder="Batch A"
                      className="glass-input w-1/2 rounded-xl px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      value={allocAcademicYear}
                      onChange={(e) => setAllocAcademicYear(e.target.value)}
                      placeholder="2026-2027"
                      className="glass-input w-1/2 rounded-xl px-2.5 py-1.5 text-xs font-mono-num"
                    />
                  </div>
                </div>

                <div>
                  <button
                    type="submit"
                    disabled={
                      allocSaving ||
                      publishedTheory.length === 0 ||
                      activeFacultyProfiles.length === 0
                    }
                    className="glass-btn-primary w-full rounded-xl px-3.5 py-1.5 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {allocSaving ? 'Saving…' : 'Assign Subject'}
                  </button>
                </div>
              </form>
            </div>

            {eligibleAllocations.length === 0 ? (
              <div className="glass-subsurface rounded-2xl py-10 px-6 text-center space-y-1.5">
                <p className="text-sm font-semibold text-[#172554]">
                  No faculty subject allocations configured yet.
                </p>
                <p className="text-xs text-[#64748B] max-w-md mx-auto">
                  All published Theory subjects are currently accessible in the Question Paper
                  Builder until subject-level allocations are assigned.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b hairline-divider text-[11px] font-semibold text-[#64748B]">
                      <th className="py-2.5 px-3">Faculty</th>
                      <th className="py-2.5 px-3">Subject</th>
                      <th className="py-2.5 px-3">Batch / Academic Year</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#172554]/[0.07]">
                    {eligibleAllocations.map((a) => {
                      const sub = subjects.find((s) => s.id === a.subjectId);
                      return (
                        <tr key={a.id} className="hover:bg-white/45 transition-colors">
                          <td className="py-2.5 px-3 text-[#172554]">
                            <span className="font-semibold">
                              {formatFacultyDisplayWithId(
                                a.facultyDisplayName,
                                a.facultyCode,
                                a.facultyUsername
                              )}
                            </span>
                            {a.facultyEmail && (
                              <span className="block text-[11px] text-[#64748B]">
                                {a.facultyEmail}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="font-mono-num font-semibold text-[#3975E8] mr-1.5">
                              {a.subjectCode}
                            </span>
                            <span className="text-[#172554] font-medium">
                              {sub?.name || 'Subject record'}
                            </span>
                            <span className="block text-[11px] text-[#64748B]">
                              {sub ? `${sub.programme} · ${sub.regulation}` : a.academicYear}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-[#64748B] font-mono-num">
                            {a.batch || 'Regular'} · {a.academicYear}
                          </td>
                          <td className="py-2.5 px-3">
                            {a.approved ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                                <CheckCircle2 className="w-3 h-3" /> Approved
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                                <XCircle className="w-3 h-3" /> Revoked
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {onSaveAllocation && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onSaveAllocation({
                                      ...a,
                                      approved: !a.approved,
                                      updatedAt: new Date().toISOString(),
                                    })
                                  }
                                  className="glass-btn rounded-xl px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                                >
                                  {a.approved ? 'Revoke' : 'Approve'}
                                </button>
                              )}
                              {onDeleteAllocation && (
                                <button
                                  type="button"
                                  onClick={() => onDeleteAllocation(a.id)}
                                  aria-label={`Delete allocation for ${a.facultyUsername}`}
                                  className="glass-btn rounded-xl p-1.5 text-red-600 hover:bg-red-50 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : filtered.length === 0 ? (
          <div className="glass-subsurface rounded-2xl py-12 px-6 text-center space-y-2.5">
            <div className="w-12 h-12 rounded-2xl icon-glass-violet mx-auto flex items-center justify-center">
              <Library className="w-5 h-5" />
            </div>
            <p className="text-sm font-semibold text-[#172554]">
              {viewMode === 'theory'
                ? publishedTheory.length === 0
                  ? 'No subjects available.'
                  : 'No published Theory subjects match your filter.'
                : 'No excluded non-theory courses recorded.'}
            </p>
            <p className="text-xs text-[#64748B] max-w-md mx-auto">
              {publishedTheory.length === 0 && viewMode === 'theory'
                ? 'Load and publish curriculum data in Academic Curriculum, or add a Theory subject directly.'
                : 'Adjust your search or filters to see other records.'}
            </p>
            {publishedTheory.length === 0 && viewMode === 'theory' && (
              <button
                type="button"
                onClick={onNavigateCurriculum}
                className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer mt-1"
              >
                Open Academic Curriculum
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-[#172554]/[0.07]">
            {filtered.map((sub) => {
              const isOpen = expandedId === sub.id;
              const missing = computeIncompleteSubjectFields(sub);
              const tier = getCreditTier(sub.credits || 3);
              const maxMarks = tier === '1-2' ? 10 : tier === '3' ? 15 : 20;
              return (
                <div key={sub.id} className="py-3.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isOpen ? null : sub.id)}
                      className="flex items-start gap-2.5 text-left min-w-0 flex-1 cursor-pointer"
                    >
                      <span className="mt-0.5 text-[#64748B] shrink-0">
                        {isOpen ? (
                          <ChevronDown className="w-4 h-4" />
                        ) : (
                          <ChevronRight className="w-4 h-4" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="font-mono-num text-xs font-bold text-[#3975E8]">
                            {sub.code}
                          </span>
                          <span className="text-sm font-semibold text-[#172554]">{sub.name}</span>
                        </div>
                        <p className="text-xs text-[#64748B] mt-0.5 tabular-nums">
                          {sub.programme} · {sub.regulation} · {sub.academicYear} · Year {sub.year} / Sem {sub.semester} · {sub.credits}{' '}
                          Credit{sub.credits === 1 ? '' : 's'}
                          {sub.classification === 'Theory'
                            ? ` · Pattern: ${tier} Cr (${maxMarks}M/sessional)`
                            : ` · ${sub.classification} (Excluded)`}
                          {sub.category ? ` · ${sub.category}` : ''}
                        </p>
                      </div>
                    </button>

                    <div className="flex items-center gap-3 shrink-0 pl-6 sm:pl-0">
                      {missing.length > 0 && sub.classification === 'Theory' && (
                        <span
                          className="text-[11px] font-medium text-amber-700 inline-flex items-center gap-1"
                          title={missing.join('\n')}
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          {missing.length} incomplete
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setEditingSubject(sub)}
                        className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit LOCF
                      </button>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="mt-3 ml-6 glass-subsurface rounded-2xl p-4 grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                      <div className="space-y-2">
                        <p className="font-semibold text-[#172554]">Syllabus Units (I–V)</p>
                        {sub.units.length === 0 ? (
                          <p className="text-[#64748B] italic">No units entered.</p>
                        ) : (
                          sub.units.map((u) => (
                            <div key={u.unitNumber} className="text-[#172554]/90">
                              <span className="font-semibold">{unitLabel(u.unitNumber)}</span>
                              {u.title ? `: ${u.title}` : ''}{' '}
                              <span className="text-[#64748B] tabular-nums">
                                ({u.topics.length} topic{u.topics.length === 1 ? '' : 's'})
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                      <div className="space-y-2">
                        <p className="font-semibold text-[#172554]">
                          CLOs &amp; Derived PO/PSO Mappings
                        </p>
                        {sub.clos.length === 0 ? (
                          <p className="text-[#64748B] italic">No CLOs configured.</p>
                        ) : (
                          sub.clos.map((c) => (
                            <div key={c.id} className="space-y-0.5">
                              <p className="text-[#172554]">
                                <strong className="font-mono-num">{c.code}</strong>: {c.statement || '—'}
                              </p>
                              <p className="text-[11px] text-[#64748B] font-mono-num">
                                PO:{' '}
                                {c.poMappings.length > 0
                                  ? c.poMappings.map((p) => `${p.code}(${p.value})`).join(', ')
                                  : 'None'}{' '}
                                · PSO:{' '}
                                {c.psoMappings.length > 0
                                  ? c.psoMappings.map((p) => `${p.code}(${p.value})`).join(', ')
                                  : 'None'}
                              </p>
                            </div>
                          ))
                        )}
                        <div className="pt-2 border-t hairline-divider text-[11px] text-[#64748B] font-mono-num">
                          CLA-1 Target: L1 {sub.assessmentDistribution.cla1.L1 ?? '—'}% · L2{' '}
                          {sub.assessmentDistribution.cla1.L2 ?? '—'}% · L3{' '}
                          {sub.assessmentDistribution.cla1.L3 ?? '—'}%
                          <br />
                          CLA-2 Target: L1 {sub.assessmentDistribution.cla2.L1 ?? '—'}% · L2{' '}
                          {sub.assessmentDistribution.cla2.L2 ?? '—'}% · L3{' '}
                          {sub.assessmentDistribution.cla2.L3 ?? '—'}%
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {editingSubject && (
        <SubjectEditorModal
          subject={editingSubject}
          onSave={onSaveSubject}
          onClose={() => setEditingSubject(null)}
        />
      )}
    </div>
  );
};

