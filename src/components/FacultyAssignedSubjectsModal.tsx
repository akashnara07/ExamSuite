import React from 'react';
import { Building2, Mail, UserCheck, X } from 'lucide-react';
import type { FacultyWiseSummaryRow } from '../services/allocationLogic';

interface FacultyAssignedSubjectsModalProps {
  faculty: FacultyWiseSummaryRow;
  onClose: () => void;
}

const ALLOC_STATUS_STYLE: Record<'published' | 'allocated' | 'draft', { label: string; cls: string }> = {
  published: { label: 'Published', cls: 'text-emerald-700' },
  allocated: { label: 'Allocated', cls: 'text-sky-700' },
  draft: { label: 'Draft', cls: 'text-amber-700' },
};

export const FacultyAssignedSubjectsModal: React.FC<FacultyAssignedSubjectsModalProps> = ({
  faculty,
  onClose,
}) => {
  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Assigned Subjects for ${faculty.facultyName}`}
    >
      <div className="glass-panel-strong rounded-3xl max-w-3xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-2xl border border-white/80">
        <div className="px-6 py-5 border-b border-slate-200/70 bg-white/60 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <span className="inline-flex items-center gap-1 font-semibold text-sky-700">
                <UserCheck className="w-3.5 h-3.5" />
                <span>Faculty Workload Summary</span>
              </span>
              {faculty.facultyCode && (
                <>
                  <span className="text-slate-300">·</span>
                  <span className="font-mono font-bold text-[#1e3a8a]">{faculty.facultyCode}</span>
                </>
              )}
            </div>
            <h2 className="mt-1 text-lg font-bold text-[#172554]">{faculty.facultyName}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
              {faculty.department && (
                <span className="inline-flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5 text-slate-400" />
                  {faculty.department}
                </span>
              )}
              {faculty.designation && <span>{faculty.designation}</span>}
              {faculty.email && (
                <span className="inline-flex items-center gap-1 text-slate-500">
                  <Mail className="w-3.5 h-3.5 text-slate-400" />
                  {faculty.email}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl hover:bg-slate-200/60 text-slate-500 cursor-pointer"
            aria-label="Close faculty workload modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4 flex-1">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-600">
            <span>
              Total Assigned:{' '}
              <strong className="text-[#172554] tabular-nums">{faculty.totalCount}</strong>
            </span>
            <span>
              Published:{' '}
              <strong className="text-emerald-700 tabular-nums">{faculty.publishedCount}</strong>
            </span>
            {faculty.allocatedCount > 0 && (
              <span>
                Allocated (Unpublished):{' '}
                <strong className="text-sky-700 tabular-nums">{faculty.allocatedCount}</strong>
              </span>
            )}
            {faculty.draftCount > 0 && (
              <span>
                Draft:{' '}
                <strong className="text-amber-700 tabular-nums">{faculty.draftCount}</strong>
              </span>
            )}
            {faculty.inactiveSubjectCount > 0 && (
              <span>
                Preserved Inactive Subjects:{' '}
                <strong className="text-slate-700 tabular-nums">
                  {faculty.inactiveSubjectCount}
                </strong>
              </span>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white/75 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200/80 bg-slate-50/80 text-slate-500 uppercase tracking-wider">
                  <th className="py-2.5 px-3.5 font-semibold">Subject Code</th>
                  <th className="py-2.5 px-3.5 font-semibold">Subject Name</th>
                  <th className="py-2.5 px-3.5 font-semibold">Programme · Reg</th>
                  <th className="py-2.5 px-3.5 font-semibold whitespace-nowrap">AY / Sem</th>
                  <th className="py-2.5 px-3.5 font-semibold text-center">Credits</th>
                  <th className="py-2.5 px-3.5 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60">
                {faculty.assignedSubjects.map((item, idx) => {
                  const st = ALLOC_STATUS_STYLE[item.allocationStatus];
                  return (
                    <tr
                      key={`${item.subjectId}-${item.academicYear}-${item.semester}-${idx}`}
                      className={item.subjectActive ? 'hover:bg-slate-50/60' : 'bg-slate-50/75 text-slate-500'}
                    >
                      <td className="py-2.5 px-3.5 font-mono font-bold text-[#1e3a8a] whitespace-nowrap">
                        {item.subjectCode}
                      </td>
                      <td className="py-2.5 px-3.5 font-medium text-slate-900">
                        {item.subjectName}
                        {!item.subjectActive && (
                          <span className="ml-2 text-[11px] font-semibold text-slate-500">
                            (Subject Inactive)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3.5 whitespace-nowrap text-slate-700">
                        {item.programme} · {item.regulation}
                      </td>
                      <td className="py-2.5 px-3.5 whitespace-nowrap tabular-nums text-slate-700">
                        {item.academicYear} · Sem {item.semester}
                      </td>
                      <td className="py-2.5 px-3.5 text-center tabular-nums">
                        {item.credits ?? '—'}
                      </td>
                      <td className="py-2.5 px-3.5 whitespace-nowrap">
                        <span className={`font-semibold ${st.cls}`}>{st.label}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="px-6 py-4 border-t border-slate-200/70 bg-white/60 flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="glass-btn px-4 py-2 rounded-xl text-xs font-semibold text-slate-700 cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
