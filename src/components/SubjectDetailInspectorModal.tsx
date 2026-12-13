import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardList,
  Edit3,
  FileText,
  GraduationCap,
  Layers,
  Target,
  X,
} from 'lucide-react';
import {
  extractCloAcademicFields,
  formatSessionDisplay,
  unitLabel,
} from '../rules/pci2026';
import type { Subject } from '../types/exam';

interface SubjectDetailInspectorModalProps {
  subject: Subject;
  reconciliationBadge?: {
    action: 'create' | 'update' | 'skip';
    label: string;
    detail: string;
  } | null;
  onClose: () => void;
  onEdit?: (subject: Subject) => void;
}

type InspectorTab = 'overview' | 'syllabus' | 'outcomes' | 'resources';

export const SubjectDetailInspectorModal: React.FC<SubjectDetailInspectorModalProps> = ({
  subject,
  reconciliationBadge,
  onClose,
  onEdit,
}) => {
  const [activeTab, setActiveTab] = useState<InspectorTab>('overview');

  const sortedPoCodes = useMemo(() => {
    const set = new Set<string>();
    for (const clo of subject.clos || []) {
      for (const m of clo.poMappings || []) set.add(m.code.toUpperCase());
    }
    const fallback = Array.from({ length: 12 }, (_, i) => `PO${i + 1}`);
    const list = set.size > 0 ? Array.from(set) : fallback.slice(0, 11);
    return list.sort((a, b) => {
      const na = parseInt(a.replace(/\D/g, ''), 10) || 0;
      const nb = parseInt(b.replace(/\D/g, ''), 10) || 0;
      return na - nb;
    });
  }, [subject.clos]);

  const sortedPsoCodes = useMemo(() => {
    const set = new Set<string>();
    for (const clo of subject.clos || []) {
      for (const m of clo.psoMappings || []) set.add(m.code.toUpperCase());
    }
    const list = set.size > 0 ? Array.from(set) : ['PSO1', 'PSO2', 'PSO3'];
    return list.sort((a, b) => {
      const na = parseInt(a.replace(/\D/g, ''), 10) || 0;
      const nb = parseInt(b.replace(/\D/g, ''), 10) || 0;
      return na - nb;
    });
  }, [subject.clos]);

  const totalSessions = useMemo(
    () => (subject.units || []).reduce((sum, u) => sum + (u.topics?.length || 0), 0),
    [subject.units]
  );

  const tabs: { id: InspectorTab; label: string; icon: React.ReactNode; count?: number }[] = [
    { id: 'overview', label: 'Course Info & Scope', icon: <FileText className="w-4 h-4" /> },
    {
      id: 'syllabus',
      label: 'Units & Sessions',
      icon: <Layers className="w-4 h-4" />,
      count: subject.units?.length || 0,
    },
    {
      id: 'outcomes',
      label: 'CLOs & PO/PSO Matrix',
      icon: <Target className="w-4 h-4" />,
      count: subject.clos?.length || 0,
    },
    {
      id: 'resources',
      label: 'Books & Assessment',
      icon: <BookOpen className="w-4 h-4" />,
      count: subject.recommendedBooks?.length || 0,
    },
  ];

  const info = subject.courseInfo;
  const dist = subject.assessmentDistribution;
  const hasWarnings = (subject.incompleteFields?.length || 0) > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-slate-900/45 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label={`Subject Details: ${subject.code}`}
    >
      <div className="glass-panel-strong w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden rounded-3xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/60 bg-white/55 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 mb-1">
              <span className="font-mono font-bold text-sm text-[#1e3a8a] tracking-tight">
                {subject.code || 'UNTITLED'}
              </span>
              <span className="text-slate-300">•</span>
              <span>{subject.programme}</span>
              <span className="text-slate-300">•</span>
              <span>{subject.regulation}</span>
              <span className="text-slate-300">•</span>
              <span>AY {subject.academicYear}</span>
              <span className="text-slate-300">•</span>
              <span className="tabular-nums">
                Year {subject.year}, Sem {subject.semester}
              </span>
              <span className="text-slate-300">•</span>
              <span className="tabular-nums font-semibold text-slate-800">
                {subject.credits} Credit{subject.credits === 1 ? '' : 's'}
              </span>
            </div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-900 leading-snug">
              {subject.name || 'Untitled Theory Subject'}
            </h2>
            {reconciliationBadge && (
              <p className="mt-1 text-xs text-slate-600">
                <span className="font-semibold text-slate-800">{reconciliationBadge.label}:</span>{' '}
                {reconciliationBadge.detail}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(subject)}
                className="glass-btn-primary px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit Subject
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="glass-btn p-2 rounded-xl text-slate-600 hover:text-slate-900"
              aria-label="Close inspector"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Validation Warning Banner if incomplete */}
        {hasWarnings && (
          <div className="px-6 py-2.5 bg-amber-50/90 border-b border-amber-200/80 flex items-start gap-2.5 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold">Extraction Warnings ({subject.incompleteFields.length}):</span>{' '}
              {subject.incompleteFields.join(' · ')}
            </div>
          </div>
        )}

        {/* Section Tabs */}
        <div className="px-6 pt-3 pb-2 border-b border-white/60 bg-white/40 flex flex-wrap gap-1.5">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-all ${
                  active
                    ? 'bg-white text-[#1e3a8a] shadow-sm border border-sky-200/80'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
                {typeof tab.count === 'number' && (
                  <span className="ml-0.5 text-[11px] tabular-nums text-slate-500">
                    ({tab.count})
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {activeTab === 'overview' && (
            <div className="space-y-5">
              {/* Course Information Grid */}
              <div className="glass-subsurface rounded-2xl p-5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3 flex items-center gap-1.5">
                  <GraduationCap className="w-4 h-4 text-sky-600" />
                  Course Information
                </h3>
                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      L / T / P / C Hours
                    </dt>
                    <dd className="mt-0.5 font-semibold text-slate-900 tabular-nums">
                      L: {info?.lectureHours ?? '—'} · T: {info?.tutorialHours ?? '—'} · P:{' '}
                      {info?.practicalHours ?? 0} · C: {info?.credits ?? subject.credits}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Course Category
                    </dt>
                    <dd className="mt-0.5 font-medium text-slate-900">
                      {subject.category || 'Not specified in LOCF'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Offering Department
                    </dt>
                    <dd className="mt-0.5 font-medium text-slate-900">
                      {info?.offeringDepartment || 'Not specified in LOCF'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Classification & Status
                    </dt>
                    <dd className="mt-0.5 font-medium text-slate-900">
                      {subject.classification} · {subject.published ? 'Saved / Active' : 'Pending Save'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Pre-requisite Courses
                    </dt>
                    <dd className="mt-0.5 text-slate-800">{info?.prerequisites || 'Nil'}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Co-requisite Courses
                    </dt>
                    <dd className="mt-0.5 text-slate-800">{info?.corequisites || 'Nil'}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Progressive Courses
                    </dt>
                    <dd className="mt-0.5 text-slate-800">{info?.progressiveCourses || 'Nil'}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Data Book / Codes / Standards
                    </dt>
                    <dd className="mt-0.5 text-slate-800">{info?.dataBookStandards || 'Nil'}</dd>
                  </div>
                </dl>
                {subject.sourcePdfName && (
                  <p className="mt-3 pt-3 border-t border-slate-200/70 text-xs text-slate-500">
                    Source LOCF PDF: <span className="font-medium text-slate-700">{subject.sourcePdfName}</span>
                  </p>
                )}
              </div>

              {/* Scope */}
              <div className="glass-subsurface rounded-2xl p-5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                  Scope
                </h3>
                {subject.scope?.trim() ? (
                  <p className="text-sm text-slate-800 leading-relaxed whitespace-pre-line">
                    {subject.scope}
                  </p>
                ) : (
                  <p className="text-sm text-slate-500 italic">
                    No separate Scope paragraph was present in the source LOCF PDF.
                  </p>
                )}
              </div>

              {/* Course Rationale (CLR) & Objectives */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="glass-subsurface rounded-2xl p-5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2.5">
                    Course Learning Rationale (CLR)
                  </h3>
                  {info?.rationale && info.rationale.length > 0 ? (
                    <ul className="space-y-2 text-sm text-slate-800">
                      {info.rationale.map((line, i) => (
                        <li key={i} className="leading-relaxed">
                          {line}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-slate-500 italic">
                      No Rationale (CLR) statements recorded.
                    </p>
                  )}
                </div>

                <div className="glass-subsurface rounded-2xl p-5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2.5">
                    Course Objectives
                  </h3>
                  {subject.objectives && subject.objectives.length > 0 ? (
                    <ol className="list-decimal list-inside space-y-2 text-sm text-slate-800">
                      {subject.objectives.map((obj, i) => (
                        <li key={i} className="leading-relaxed">
                          {obj}
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="text-sm text-slate-500 italic">
                      No separate Objectives section was present in the source LOCF PDF.
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'syllabus' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between text-xs text-slate-600">
                <span>
                  Preserved in official unit &amp; session sequence (S1–S10 numeric order).
                </span>
                <span className="font-semibold text-slate-800 tabular-nums">
                  {subject.units?.length || 0} Units · {totalSessions} Sessions
                </span>
              </div>

              {!subject.units || subject.units.length === 0 ? (
                <div className="glass-subsurface rounded-2xl p-8 text-center text-sm text-slate-500">
                  No syllabus units extracted for this subject. Click <strong>Edit Subject</strong> to enter units and sessions.
                </div>
              ) : (
                subject.units.map((unit) => (
                  <div
                    key={unit.unitNumber}
                    className="glass-subsurface rounded-2xl overflow-hidden border border-white/70"
                  >
                    <div className="px-4 py-3 bg-white/65 border-b border-slate-200/60 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-xs font-bold uppercase tracking-wider text-[#1e3a8a] mr-2">
                          {unitLabel(unit.unitNumber)}
                        </span>
                        <span className="text-sm font-semibold text-slate-900">
                          {unit.title || 'Untitled Unit'}
                        </span>
                      </div>
                      <span className="text-xs text-slate-600 tabular-nums">
                        {unit.hours ? `${unit.hours} Sessions / Hours · ` : ''}
                        {unit.topics?.length || 0} Topic{(unit.topics?.length || 0) === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div className="divide-y divide-slate-200/50">
                      {!unit.topics || unit.topics.length === 0 ? (
                        <p className="px-4 py-3 text-xs text-slate-500 italic">
                          No session topics recorded in {unitLabel(unit.unitNumber)}.
                        </p>
                      ) : (
                        unit.topics.map((topic) => {
                          const disp = formatSessionDisplay(topic);
                          return (
                            <div
                              key={topic.id}
                              className="px-4 py-2.5 flex items-start gap-3 text-sm"
                            >
                              <span className="w-10 shrink-0 font-mono text-xs font-bold text-sky-700 pt-0.5 tabular-nums">
                                {disp.sessionCode || '•'}
                              </span>
                              <p className="text-slate-800 leading-relaxed">{disp.content}</p>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'outcomes' && (
            <div className="space-y-4">
              {!subject.clos || subject.clos.length === 0 ? (
                <div className="glass-subsurface rounded-2xl p-8 text-center text-sm text-slate-500">
                  No Course Learning Outcomes (CLOs) were extracted. Click <strong>Edit Subject</strong> to add CLOs and PO/PSO mappings.
                </div>
              ) : (
                <>
                  {/* CLO Statements & Attainment */}
                  <div className="glass-subsurface rounded-2xl overflow-hidden">
                    <div className="px-4 py-3 bg-white/60 border-b border-slate-200/60">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                        Course Learning Outcomes (CLOs)
                      </h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-200/70 text-slate-500 uppercase tracking-wider">
                            <th className="py-2.5 px-4 font-semibold w-20">CLO</th>
                            <th className="py-2.5 px-4 font-semibold">Statement</th>
                            <th className="py-2.5 px-3 font-semibold w-36">Depth</th>
                            <th className="py-2.5 px-3 font-semibold text-center w-16">Level</th>
                            <th className="py-2.5 px-3 font-semibold text-right w-16">EP %</th>
                            <th className="py-2.5 px-3 font-semibold text-right w-16">EA %</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/50">
                          {subject.clos.map((clo) => {
                            const norm = extractCloAcademicFields(clo);
                            return (
                              <tr key={clo.id} className="hover:bg-white/50">
                                <td className="py-2.5 px-4 font-mono font-bold text-[#1e3a8a]">
                                  {clo.code}
                                </td>
                                <td className="py-2.5 px-4 text-slate-800 leading-relaxed">
                                  {clo.statement || <span className="italic text-slate-400">Blank</span>}
                                </td>
                                <td className="py-2.5 px-3 text-slate-700">
                                  {norm.depth || '—'}
                                </td>
                                <td className="py-2.5 px-3 text-center font-semibold text-slate-800">
                                  {norm.cloLevel || '—'}
                                </td>
                                <td className="py-2.5 px-3 text-right tabular-nums text-slate-700">
                                  {norm.expectedProficiency != null ? `${norm.expectedProficiency}%` : '—'}
                                </td>
                                <td className="py-2.5 px-3 text-right tabular-nums text-slate-700">
                                  {norm.expectedAttainment != null ? `${norm.expectedAttainment}%` : '—'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* CLO-PO & CLO-PSO Mapping Matrix */}
                  <div className="glass-subsurface rounded-2xl overflow-hidden">
                    <div className="px-4 py-3 bg-white/60 border-b border-slate-200/60 flex items-center justify-between">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                        CLO – PO &amp; PSO Articulation Matrix
                      </h3>
                      <span className="text-[11px] text-slate-500">
                        1 = Low · 2 = Moderate · 3 = High
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-center text-xs tabular-nums">
                        <thead>
                          <tr className="border-b border-slate-200/70 text-slate-500">
                            <th className="py-2 px-3 text-left font-semibold">CLO</th>
                            {sortedPoCodes.map((po) => (
                              <th key={po} className="py-2 px-2 font-semibold">
                                {po}
                              </th>
                            ))}
                            {sortedPsoCodes.map((pso) => (
                              <th
                                key={pso}
                                className="py-2 px-2 font-semibold text-indigo-700 bg-indigo-50/40"
                              >
                                {pso}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/50">
                          {subject.clos.map((clo) => {
                            const poMap = new Map(
                              (clo.poMappings || []).map((m) => [m.code.toUpperCase(), m.value])
                            );
                            const psoMap = new Map(
                              (clo.psoMappings || []).map((m) => [m.code.toUpperCase(), m.value])
                            );
                            return (
                              <tr key={clo.id} className="hover:bg-white/50">
                                <td className="py-2 px-3 text-left font-mono font-bold text-[#1e3a8a]">
                                  {clo.code}
                                </td>
                                {sortedPoCodes.map((po) => {
                                  const v = poMap.get(po);
                                  return (
                                    <td
                                      key={po}
                                      className={`py-2 px-2 ${
                                        v === 3
                                          ? 'font-bold text-slate-900'
                                          : v
                                          ? 'font-medium text-slate-700'
                                          : 'text-slate-300'
                                      }`}
                                    >
                                      {v ?? '—'}
                                    </td>
                                  );
                                })}
                                {sortedPsoCodes.map((pso) => {
                                  const v = psoMap.get(pso);
                                  return (
                                    <td
                                      key={pso}
                                      className={`py-2 px-2 bg-indigo-50/25 ${
                                        v === 3
                                          ? 'font-bold text-indigo-900'
                                          : v
                                          ? 'font-medium text-indigo-700'
                                          : 'text-slate-300'
                                      }`}
                                    >
                                      {v ?? '—'}
                                    </td>
                                  );
                                })}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {activeTab === 'resources' && (
            <div className="space-y-5">
              {/* Assessment Pattern */}
              <div className="glass-subsurface rounded-2xl p-5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3 flex items-center gap-1.5">
                  <ClipboardList className="w-4 h-4 text-sky-600" />
                  Assessment Pattern (Level of Thinking Distribution)
                </h3>
                {dist?.note && (
                  <p className="text-xs text-slate-600 mb-3">{dist.note}</p>
                )}
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs tabular-nums">
                    <thead>
                      <tr className="border-b border-slate-200/70 text-slate-500 uppercase tracking-wider">
                        <th className="py-2 pr-4 font-semibold">Assessment Component</th>
                        <th className="py-2 px-3 font-semibold text-right">L1 (Remember / Understand)</th>
                        <th className="py-2 px-3 font-semibold text-right">L2 (Apply / Analyze)</th>
                        <th className="py-2 px-3 font-semibold text-right">L3 (Evaluate / Create)</th>
                        <th className="py-2 pl-3 font-semibold text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/50">
                      {[
                        { label: 'CLA-1 (Sessional I · Units I–III)', data: dist?.cla1 },
                        { label: 'CLA-2 (Sessional II · Units IV–V)', data: dist?.cla2 },
                        ...(dist?.finalExam
                          ? [{ label: 'Final Exam (End-Semester · Units I–V)', data: dist.finalExam }]
                          : []),
                      ].map((row) => {
                        const d = row.data;
                        const total =
                          d && d.L1 != null && d.L2 != null && d.L3 != null
                            ? d.L1 + d.L2 + d.L3
                            : null;
                        return (
                          <tr key={row.label}>
                            <td className="py-2.5 pr-4 font-medium text-slate-800">{row.label}</td>
                            <td className="py-2.5 px-3 text-right text-slate-800">
                              {d?.L1 != null ? `${d.L1}%` : '—'}
                            </td>
                            <td className="py-2.5 px-3 text-right text-slate-800">
                              {d?.L2 != null ? `${d.L2}%` : '—'}
                            </td>
                            <td className="py-2.5 px-3 text-right text-slate-800">
                              {d?.L3 != null ? `${d.L3}%` : '—'}
                            </td>
                            <td className="py-2.5 pl-3 text-right font-semibold text-slate-900">
                              {total != null ? `${total}%` : 'Not set'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Recommended Books & References */}
              <div className="glass-subsurface rounded-2xl p-5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3 flex items-center gap-1.5">
                  <BookOpen className="w-4 h-4 text-sky-600" />
                  Recommended Books &amp; References
                </h3>
                {subject.recommendedBooks && subject.recommendedBooks.length > 0 ? (
                  <ol className="list-decimal list-inside space-y-2 text-sm text-slate-800">
                    {subject.recommendedBooks.map((book, idx) => (
                      <li key={idx} className="leading-relaxed">
                        {book}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-sm text-slate-500 italic">
                    No recommended books or references were recorded for this subject.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-white/60 bg-white/50 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            {hasWarnings ? (
              <>
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                <span>{subject.incompleteFields.length} warning(s) noted</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>Complete LOCF Theory curriculum record</span>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-slate-700"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
