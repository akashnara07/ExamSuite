import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  FilePlus2,
  Search,
  Library,
  CheckCircle2,
  AlertCircle,
  MinusCircle,
  Send,
  Layers,
  Scale,
} from 'lucide-react';
import { computeSubjectAvailability, getCreditTier } from '../rules/pci2026';
import { academicYearMatches, resolveAcademicYearValueList } from '../services/academicYearRegistry';
import type {
  AcademicYearRecord,
  DraftPaper,
  QuestionRecord,
  SessionalType,
  Subject,
  SubmittedPaper,
} from '../types/exam';

interface FacultyDashboardProps {
  academicYears?: AcademicYearRecord[];
  subjects: Subject[];
  questions: QuestionRecord[];
  drafts: DraftPaper[];
  submissions: SubmittedPaper[];
  onManageBank: (subjectId: string) => void;
  onPreparePaper: (subjectId: string, sessional: SessionalType) => void;
  onNavigateSubmissions?: () => void;
}

export const FacultyDashboard: React.FC<FacultyDashboardProps> = ({
  academicYears: academicYearRecords = [],
  subjects,
  questions,
  drafts,
  submissions,
  onManageBank,
  onPreparePaper,
  onNavigateSubmissions,
}) => {
  const [search, setSearch] = useState('');
  const [programmeFilter, setProgrammeFilter] = useState<string>('ALL');
  const [regulationFilter, setRegulationFilter] = useState<string>('ALL');
  const [academicYearFilter, setAcademicYearFilter] = useState<string>('ALL');
  const [yearFilter, setYearFilter] = useState<string>('ALL');
  const [semesterFilter, setSemesterFilter] = useState<string>('ALL');
  const [sessionalFilter, setSessionalFilter] = useState<SessionalType | 'ALL'>('ALL');

  const publishedSubjects = useMemo(
    () => subjects.filter((s) => s.published && s.classification === 'Theory'),
    [subjects]
  );

  // Dynamic filter options populated strictly from Admin-published curriculum records
  const programmes = useMemo(
    () => Array.from(new Set(publishedSubjects.map((s) => s.programme).filter(Boolean))).sort(),
    [publishedSubjects]
  );

  const regulations = useMemo(
    () =>
      Array.from(
        new Set(
          publishedSubjects
            .filter((s) => programmeFilter === 'ALL' || s.programme === programmeFilter)
            .map((s) => s.regulation)
            .filter(Boolean)
        )
      ).sort(),
    [publishedSubjects, programmeFilter]
  );

  const academicYears = useMemo(
    () =>
      resolveAcademicYearValueList({
        registry: academicYearRecords,
        extraValues: publishedSubjects
          .filter(
            (s) =>
              (programmeFilter === 'ALL' || s.programme === programmeFilter) &&
              (regulationFilter === 'ALL' || s.regulation === regulationFilter)
          )
          .map((s) => s.academicYear),
        includeInactive: true,
      }),
    [academicYearRecords, publishedSubjects, programmeFilter, regulationFilter]
  );

  const years = useMemo(
    () =>
      Array.from(
        new Set(
          publishedSubjects
            .filter(
              (s) =>
                (programmeFilter === 'ALL' || s.programme === programmeFilter) &&
                (regulationFilter === 'ALL' || s.regulation === regulationFilter) &&
                (academicYearFilter === 'ALL' ||
                  academicYearMatches(s.academicYear, academicYearFilter))
            )
            .map((s) => s.year)
        )
      ).sort((a, b) => a - b),
    [publishedSubjects, programmeFilter, regulationFilter, academicYearFilter]
  );

  const semesters = useMemo(
    () =>
      Array.from(
        new Set(
          publishedSubjects
            .filter(
              (s) =>
                (programmeFilter === 'ALL' || s.programme === programmeFilter) &&
                (regulationFilter === 'ALL' || s.regulation === regulationFilter) &&
                (academicYearFilter === 'ALL' ||
                  academicYearMatches(s.academicYear, academicYearFilter)) &&
                (yearFilter === 'ALL' || String(s.year) === yearFilter)
            )
            .map((s) => s.semester)
        )
      ).sort((a, b) => a - b),
    [publishedSubjects, programmeFilter, regulationFilter, academicYearFilter, yearFilter]
  );

  const hasSelectedAcademicContext =
    publishedSubjects.length > 0 &&
    (programmeFilter !== 'ALL' || regulationFilter !== 'ALL');

  const activeSessionalScope: SessionalType | 'ALL' = hasSelectedAcademicContext
    ? sessionalFilter
    : 'ALL';

  // Subjects scoped by selected academic context filters (used for KPIs & table)
  const contextualSubjects = useMemo(() => {
    return publishedSubjects.filter((sub) => {
      if (programmeFilter !== 'ALL' && sub.programme !== programmeFilter) return false;
      if (regulationFilter !== 'ALL' && sub.regulation !== regulationFilter) return false;
      if (
        academicYearFilter !== 'ALL' &&
        !academicYearMatches(sub.academicYear, academicYearFilter)
      ) {
        return false;
      }
      if (yearFilter !== 'ALL' && String(sub.year) !== yearFilter) return false;
      if (semesterFilter !== 'ALL' && String(sub.semester) !== semesterFilter) return false;
      return true;
    });
  }, [
    publishedSubjects,
    programmeFilter,
    regulationFilter,
    academicYearFilter,
    yearFilter,
    semesterFilter,
  ]);

  const enriched = useMemo(() => {
    return contextualSubjects.map((sub) => {
      const avail = computeSubjectAvailability(sub, questions, activeSessionalScope);
      const hasDraftCla1 = drafts.some((d) => d.subjectId === sub.id && d.sessional === 'CLA-1');
      const hasDraftCla2 = drafts.some((d) => d.subjectId === sub.id && d.sessional === 'CLA-2');
      return { sub, avail, hasDraftCla1, hasDraftCla2 };
    });
  }, [contextualSubjects, questions, activeSessionalScope, drafts]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return enriched;
    return enriched.filter(
      ({ sub }) =>
        sub.code.toLowerCase().includes(q) ||
        sub.name.toLowerCase().includes(q) ||
        sub.programme.toLowerCase().includes(q) ||
        sub.regulation.toLowerCase().includes(q)
    );
  }, [enriched, search]);

  // Contextual real-time summary counts (responsive to selected academic context, 0 when empty)
  const contextualSubjectIds = useMemo(
    () => new Set(contextualSubjects.map((s) => s.id)),
    [contextualSubjects]
  );

  const fullyCoveredCount = useMemo(
    () => enriched.filter((item) => item.avail.status === 'Available').length,
    [enriched]
  );

  const contextualQuestionsCount = useMemo(() => {
    if (publishedSubjects.length === 0) return 0;
    return questions.filter((q) => !q.archived && contextualSubjectIds.has(q.subjectId)).length;
  }, [questions, contextualSubjectIds, publishedSubjects.length]);

  const contextualSubmissionsCount = useMemo(() => {
    return submissions.filter((s) => {
      if (programmeFilter !== 'ALL' && s.programme !== programmeFilter) return false;
      if (regulationFilter !== 'ALL' && s.regulation !== regulationFilter) return false;
      if (
        academicYearFilter !== 'ALL' &&
        !academicYearMatches(s.academicYear, academicYearFilter)
      ) {
        return false;
      }
      if (yearFilter !== 'ALL' && String(s.year) !== yearFilter) return false;
      if (semesterFilter !== 'ALL' && String(s.semester) !== semesterFilter) return false;
      return true;
    }).length;
  }, [
    submissions,
    programmeFilter,
    regulationFilter,
    academicYearFilter,
    yearFilter,
    semesterFilter,
  ]);

  const firstSubjectId = filtered[0]?.sub.id ?? publishedSubjects[0]?.id ?? '';
  const targetSessional: SessionalType = activeSessionalScope === 'CLA-2' ? 'CLA-2' : 'CLA-1';

  const contextBannerLabel = useMemo(() => {
    const parts: string[] = [];
    if (programmeFilter !== 'ALL') parts.push(programmeFilter);
    if (regulationFilter !== 'ALL') parts.push(regulationFilter);
    if (academicYearFilter !== 'ALL') parts.push(academicYearFilter);
    if (yearFilter !== 'ALL') parts.push(`Year ${yearFilter}`);
    if (semesterFilter !== 'ALL') parts.push(`Semester ${semesterFilter}`);
    return parts.join(' → ');
  }, [programmeFilter, regulationFilter, academicYearFilter, yearFilter, semesterFilter]);

  return (
    <div className="space-y-4">
      {/* 4 Translucent Pastel-Icon Summary Cards (strictly calculated from actual records) */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        {[
          {
            label: 'Published Subjects',
            value: contextualSubjects.length,
            detail: contextBannerLabel || 'Configured curriculum',
            icon: BookOpen,
            iconTone: 'icon-glass-violet',
          },
          {
            label: 'Subjects Fully Covered',
            value: fullyCoveredCount,
            detail:
              contextualSubjects.length > 0
                ? `of ${contextualSubjects.length} subject${contextualSubjects.length === 1 ? '' : 's'}`
                : 'Question bank coverage',
            icon: CheckCircle2,
            iconTone: 'icon-glass-cyan',
          },
          {
            label: 'Common Bank Questions',
            value: contextualQuestionsCount,
            detail: 'Active department bank',
            icon: Layers,
            iconTone: 'icon-glass-blue',
          },
          {
            label: 'My Submitted Papers',
            value: contextualSubmissionsCount,
            detail: 'Sent to Sessional Committee',
            icon: Send,
            iconTone: 'icon-glass-peach',
          },
        ].map((stat) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.label}
              className="glass-panel rounded-3xl p-4 sm:p-5 flex items-center gap-3.5"
            >
              <div
                className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${stat.iconTone}`}
              >
                <Icon className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#64748B] truncate">{stat.label}</p>
                <p className="font-display font-mono-num text-2xl sm:text-3xl font-bold text-[#172554] leading-tight mt-0.5">
                  {stat.value}
                </p>
                <p className="text-[11px] text-[#64748B] truncate mt-0.5">{stat.detail}</p>
              </div>
            </div>
          );
        })}
      </section>

      {/* Quick Actions Card */}
      <section className="glass-panel rounded-3xl p-5 space-y-3.5">
        <h2 className="font-display text-sm font-bold text-[#172554]">Quick Actions</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {[
            {
              label: 'Manage Question Bank',
              icon: BookOpen,
              tone: 'icon-glass-blue',
              onClick: () => onManageBank(firstSubjectId),
            },
            {
              label: 'Build Question Paper',
              icon: FilePlus2,
              tone: 'icon-glass-violet',
              onClick: () => onPreparePaper(firstSubjectId, targetSessional),
            },
            {
              label: 'My Submissions',
              icon: Send,
              tone: 'icon-glass-peach',
              onClick: () => onNavigateSubmissions?.(),
            },
          ].map((act) => {
            const Icon = act.icon;
            return (
              <button
                key={act.label}
                type="button"
                onClick={act.onClick}
                className="glass-subsurface hover:bg-white/85 rounded-2xl p-4 flex flex-col items-center justify-center gap-2.5 text-center transition-all hover:-translate-y-0.5 cursor-pointer"
              >
                <span
                  className={`w-11 h-11 rounded-2xl flex items-center justify-center ${act.tone}`}
                >
                  <Icon className="w-5 h-5" />
                </span>
                <span className="text-xs font-semibold text-[#172554]">{act.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Available Subjects Section */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-[#172554]">
                Available Subjects
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                Select a subject to manage its common question bank or prepare a question paper.
              </p>
            </div>
            {contextBannerLabel && (
              <span className="text-xs font-medium text-[#3975E8] glass-subsurface rounded-xl px-3 py-1.5 self-start md:self-auto">
                {contextBannerLabel}
              </span>
            )}
          </div>

          {/* Dynamic Academic Context Filters populated strictly from Admin-published curriculum */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={programmeFilter}
              onChange={(e) => {
                setProgrammeFilter(e.target.value);
                setRegulationFilter('ALL');
                setAcademicYearFilter('ALL');
                setYearFilter('ALL');
                setSemesterFilter('ALL');
                if (e.target.value === 'ALL') setSessionalFilter('ALL');
              }}
              aria-label="Filter by programme"
              disabled={programmes.length === 0}
              className="glass-input rounded-xl px-3 py-1.5 text-xs disabled:opacity-60"
            >
              <option value="ALL">All Programmes</option>
              {programmes.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>

            <select
              value={regulationFilter}
              onChange={(e) => {
                setRegulationFilter(e.target.value);
                setAcademicYearFilter('ALL');
                setYearFilter('ALL');
                setSemesterFilter('ALL');
              }}
              aria-label="Filter by academic regulation"
              disabled={regulations.length === 0}
              className="glass-input rounded-xl px-3 py-1.5 text-xs disabled:opacity-60"
            >
              <option value="ALL">All Regulations</option>
              {regulations.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>

            <select
              value={academicYearFilter}
              onChange={(e) => {
                setAcademicYearFilter(e.target.value);
                setYearFilter('ALL');
                setSemesterFilter('ALL');
              }}
              aria-label="Filter by academic year"
              disabled={academicYears.length === 0}
              className="glass-input rounded-xl px-3 py-1.5 text-xs disabled:opacity-60"
            >
              <option value="ALL">All Academic Years</option>
              {academicYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>

            <select
              value={yearFilter}
              onChange={(e) => {
                setYearFilter(e.target.value);
                setSemesterFilter('ALL');
              }}
              aria-label="Filter by year"
              disabled={years.length === 0}
              className="glass-input rounded-xl px-3 py-1.5 text-xs disabled:opacity-60"
            >
              <option value="ALL">All Years</option>
              {years.map((yr) => (
                <option key={yr} value={String(yr)}>
                  Year {yr}
                </option>
              ))}
            </select>

            <select
              value={semesterFilter}
              onChange={(e) => setSemesterFilter(e.target.value)}
              aria-label="Filter by semester"
              disabled={semesters.length === 0}
              className="glass-input rounded-xl px-3 py-1.5 text-xs disabled:opacity-60"
            >
              <option value="ALL">All Semesters</option>
              {semesters.map((s) => (
                <option key={s} value={String(s)}>
                  Semester {s}
                </option>
              ))}
            </select>

            {/* Sessional filter appears contextually only when an academic programme/regulation context is selected */}
            {hasSelectedAcademicContext && (
              <div className="flex items-center gap-1 p-1 glass-subsurface rounded-xl">
                {[
                  { id: 'ALL' as const, label: 'All Units' },
                  { id: 'CLA-1' as const, label: 'CLA-1 (Units I–III)' },
                  { id: 'CLA-2' as const, label: 'CLA-2 (Units IV–V)' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSessionalFilter(opt.id)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                      sessionalFilter === opt.id
                        ? 'bg-white text-[#3975E8] shadow-sm'
                        : 'text-[#64748B] hover:text-[#172554]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}

            <div className="relative ml-auto">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search subject…"
                className="glass-input rounded-xl pl-8 pr-3 py-1.5 text-xs w-44"
              />
            </div>
          </div>
        </div>

        {publishedSubjects.length === 0 ? (
          <div className="glass-subsurface rounded-2xl py-14 px-6 text-center space-y-2.5">
            <div className="w-12 h-12 rounded-2xl icon-glass-blue mx-auto flex items-center justify-center">
              <Library className="w-5 h-5" />
            </div>
            <p className="text-sm font-semibold text-[#172554]">
              No subjects are currently allocated to your account
            </p>
            <p className="text-xs text-[#64748B] max-w-md mx-auto leading-relaxed">
              Subjects appear here automatically once the Sessional Committee publishes your Faculty
              Allocation for the active academic year, batch, and semester.
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="glass-subsurface rounded-2xl py-10 px-6 text-center">
            <p className="text-sm font-semibold text-[#172554]">No subjects match your filters.</p>
            <p className="text-xs text-[#64748B] mt-1">
              Clear your search term or adjust the selected academic filters.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b hairline-divider text-[11px] font-semibold text-[#64748B]">
                  <th className="py-2.5 px-3">Code</th>
                  <th className="py-2.5 px-3">Subject Name</th>
                  <th className="py-2.5 px-3">Year / Sem</th>
                  <th className="py-2.5 px-3 text-right">Credits</th>
                  <th className="py-2.5 px-3">Question Bank Availability</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172554]/[0.07] text-xs">
                {filtered.map(({ sub, avail, hasDraftCla1, hasDraftCla2 }) => {
                  const tier = getCreditTier(sub.credits || 3);
                  const maxMarks = tier === '1-2' ? 10 : tier === '3' ? 15 : 20;
                  return (
                    <tr key={sub.id} className="hover:bg-white/45 transition-colors">
                      <td className="py-3.5 px-3 font-mono-num font-bold text-[#3975E8] whitespace-nowrap">
                        {sub.code}
                      </td>
                      <td className="py-3.5 px-3 min-w-[220px]">
                        <p className="text-sm font-semibold text-[#172554]">{sub.name}</p>
                        <p className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                          {sub.programme} · {sub.regulation} · {sub.academicYear} · Max {maxMarks}M/sessional
                          {(hasDraftCla1 || hasDraftCla2) && (
                            <span className="text-[#7657E8] font-medium">
                              {' '}
                              · Draft saved (
                              {[hasDraftCla1 ? 'CLA-1' : '', hasDraftCla2 ? 'CLA-2' : '']
                                .filter(Boolean)
                                .join(', ')}
                              )
                            </span>
                          )}
                        </p>
                      </td>
                      <td className="py-3.5 px-3 text-[#64748B] tabular-nums whitespace-nowrap">
                        Year {sub.year} · Sem {sub.semester}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono-num font-semibold text-[#172554] whitespace-nowrap">
                        {sub.credits}
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5 font-semibold">
                          {avail.status === 'Available' ? (
                            <span className="text-emerald-700 inline-flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5" /> Available
                            </span>
                          ) : avail.status === 'Partially Available' ? (
                            <span className="text-amber-700 inline-flex items-center gap-1">
                              <AlertCircle className="w-3.5 h-3.5" /> Partially Available
                            </span>
                          ) : (
                            <span className="text-[#64748B] inline-flex items-center gap-1">
                              <MinusCircle className="w-3.5 h-3.5" /> Not Available
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-[#64748B] font-mono-num mt-0.5">
                          {avail.totalQuestions} Q · {avail.coveredUnits}/{avail.requiredUnits} units
                        </p>
                      </td>
                      <td className="py-3.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onManageBank(sub.id)}
                            className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <BookOpen className="w-3.5 h-3.5 text-[#7657E8]" />
                            <span>Question Bank</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onPreparePaper(sub.id, targetSessional)}
                            className="glass-btn-primary rounded-xl px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <FilePlus2 className="w-3.5 h-3.5" />
                            <span>Prepare Paper</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Contextual Sessional Examination Rules & Syllabus Coverage — shown ONLY when an academic context is selected */}
      {hasSelectedAcademicContext && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <section className="glass-panel rounded-3xl p-5 lg:col-span-8 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Scale className="w-4 h-4 text-[#3975E8]" />
                <h2 className="font-display text-sm font-bold text-[#172554]">
                  Sessional Examination Pattern
                </h2>
              </div>
              <span className="text-[11px] font-medium text-[#64748B]">{contextBannerLabel}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b hairline-divider text-[#64748B] text-[11px]">
                    <th className="py-2 pr-3 font-semibold">Course Credits</th>
                    <th className="py-2 px-3 text-right font-semibold">Total Marks</th>
                    <th className="py-2 pl-4 font-semibold">Question Pattern (per sessional)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#172554]/[0.06] tabular-nums">
                  <tr>
                    <td className="py-2.5 pr-3 font-semibold text-[#172554]">1 – 2 Credits</td>
                    <td className="py-2.5 px-3 text-right font-bold text-[#172554]">10</td>
                    <td className="py-2.5 pl-4 text-[#172554]">
                      A: 2 × 1 &nbsp;·&nbsp; B: 1 × 3 (1 of 2) &nbsp;·&nbsp; C: 1 × 5 (1 of 2)
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2.5 pr-3 font-semibold text-[#172554]">3 Credits</td>
                    <td className="py-2.5 px-3 text-right font-bold text-[#172554]">15</td>
                    <td className="py-2.5 pl-4 text-[#172554]">
                      A: 2 × 1 &nbsp;·&nbsp; B: 2 × 3 (Q3 + 1 of Q4/Q5) &nbsp;·&nbsp; C: 1 × 7 (1 of 2)
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2.5 pr-3 font-semibold text-[#172554]">4 Credits</td>
                    <td className="py-2.5 px-3 text-right font-bold text-[#172554]">20</td>
                    <td className="py-2.5 pl-4 text-[#172554]">
                      A: 4 × 1 &nbsp;·&nbsp; B: 2 × 3 (2 of 3) &nbsp;·&nbsp; C: 1 × 10 (1 of 2)
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section className="glass-panel rounded-3xl p-5 lg:col-span-4 space-y-3">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-[#7657E8]" />
              <h2 className="font-display text-sm font-bold text-[#172554]">
                Syllabus Coverage
              </h2>
            </div>
            <div className="space-y-2.5 text-xs">
              <div className="glass-subsurface rounded-2xl p-3">
                <p className="font-semibold text-[#172554]">CLA-1 · Sessional I (20%)</p>
                <p className="text-[#64748B] mt-0.5">Complete Units I, II &amp; III</p>
              </div>
              <div className="glass-subsurface rounded-2xl p-3">
                <p className="font-semibold text-[#172554]">CLA-2 · Sessional II (20%)</p>
                <p className="text-[#64748B] mt-0.5">Complete Units IV &amp; V</p>
              </div>
              <p className="text-[11px] text-[#64748B] px-1">
                End-Semester Exam: 60% · Unit III is never split between sessionals.
              </p>
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
