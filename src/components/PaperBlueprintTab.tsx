import React, { useMemo } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Lock,
  Layers,
  ShieldCheck,
  Target,
  BarChart3,
} from 'lucide-react';
import {
  getSectionDescriptor,
  getSessionalLabel,
  toRomanNumeral,
  unitLabel,
} from '../rules/pci2026';
import type {
  AcademicBlueprintSummary,
  CreditSessionalBlueprint,
  DraftPaper,
  ExamSection,
  PaperValidationResult,
  Subject,
  UnitNumber,
} from '../types/exam';

interface PaperBlueprintTabProps {
  subject: Subject;
  draft: DraftPaper;
  blueprint: CreditSessionalBlueprint;
  validation: PaperValidationResult;
  academicSummary: AcademicBlueprintSummary;
  tolerancePercent: number;
}

export const PaperBlueprintTab: React.FC<PaperBlueprintTabProps> = ({
  subject,
  draft,
  blueprint,
  validation,
  academicSummary,
  tolerancePercent,
}) => {
  // Compute checklist items explicitly covering all prescribed validation dimensions
  const checklist = useMemo(() => {
    const emptySlotsCount = validation.totalSubparts - validation.filledSubparts;
    const incorrectMarks = validation.slotErrors.filter((e) => e.message.includes('Must carry'));
    const missingSyllabus = validation.slotErrors.filter((e) =>
      e.message.includes('syllabus content session')
    );
    const invalidUnit = validation.slotErrors.filter(
      (e) => e.message.includes('Must belong to') || e.message.includes('outside')
    );
    const missingClo = validation.slotErrors.filter((e) =>
      e.message.includes('Course Learning Outcome')
    );
    const duplicates = validation.slotErrors.filter(
      (e) => e.message.includes('Duplicate') || e.message.includes('already used')
    );
    const failedCombos = validation.combinationChecks.filter((c) => !c.passed);
    const marksMismatch =
      validation.isComplete &&
      validation.combinationChecks.some((c) => c.totalMarks !== blueprint.maxMarks);

    return [
      {
        label: 'Empty question slots',
        ok: emptySlotsCount === 0,
        detail:
          emptySlotsCount === 0
            ? `All ${validation.totalSubparts} slot(s) populated`
            : `${emptySlotsCount} of ${validation.totalSubparts} slot(s) still empty`,
      },
      {
        label: 'Prescribed marks per slot',
        ok: incorrectMarks.length === 0,
        detail:
          incorrectMarks.length === 0
            ? 'All filled questions match locked blueprint marks'
            : `${incorrectMarks.length} slot(s) have mismatched marks`,
      },
      {
        label: 'LOCF syllabus content mapping',
        ok: missingSyllabus.length === 0 && emptySlotsCount === 0,
        detail:
          missingSyllabus.length > 0
            ? `${missingSyllabus.length} question(s) missing syllabus session mapping`
            : emptySlotsCount > 0
            ? 'Pending completion of remaining empty slots'
            : 'All questions mapped to official LOCF syllabus entries',
      },
      {
        label: 'Sessional unit allocation',
        ok: invalidUnit.length === 0 && emptySlotsCount === 0,
        detail:
          invalidUnit.length > 0
            ? `${invalidUnit.length} question(s) violate unit allocation`
            : `Covers ${blueprint.applicableUnits.map((u) => unitLabel(u)).join(', ')}`,
      },
      {
        label: 'Course Learning Outcome (CLO) mapping',
        ok: missingClo.length === 0 && emptySlotsCount === 0,
        detail:
          missingClo.length > 0
            ? `${missingClo.length} question(s) missing CLO selection`
            : emptySlotsCount > 0
            ? 'Pending remaining empty slots'
            : 'All questions mapped to subject CLOs with auto-derived PO/PSO',
      },
      {
        label: 'Duplicate question check',
        ok: duplicates.length === 0,
        detail:
          duplicates.length === 0
            ? 'No duplicate questions detected across slots'
            : `${duplicates.length} duplicate entry detected`,
      },
      {
        label: 'Valid student answer combinations',
        ok: failedCombos.length === 0,
        detail:
          failedCombos.length === 0
            ? `All ${validation.combinationChecks.length} permitted combinations pass`
            : `${failedCombos.length} of ${validation.combinationChecks.length} combination(s) incomplete or mismatched`,
      },
      {
        label: 'Total answerable marks check',
        ok: !marksMismatch && validation.isComplete,
        detail: validation.isComplete
          ? `Every valid combination equals ${blueprint.maxMarks} Marks`
          : `Target maximum marks: ${blueprint.maxMarks} Marks`,
      },
      {
        label: 'LOCF Assessment-Level distribution (L1 / L2 / L3)',
        ok: !validation.hasLevelDeviation,
        warningOnly: true,
        detail: validation.hasLevelDeviation
          ? `Deviates beyond ±${tolerancePercent}% from LOCF subject target (advisory review)`
          : 'Aligned with LOCF assessment-level target (or unconfigured in LOCF)',
      },
    ];
  }, [validation, blueprint, tolerancePercent]);

  const unitMap = useMemo(
    () => new Map(academicSummary.unitWiseDisplayed.map((u) => [u.unitNumber, u])),
    [academicSummary.unitWiseDisplayed]
  );

  return (
    <div className="space-y-4">
      {/* Read-only notice banner */}
      <div className="glass-panel rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 text-xs text-[#172554]">
          <div className="icon-glass-violet w-8 h-8 rounded-xl flex items-center justify-center shrink-0">
            <Lock className="w-4 h-4" />
          </div>
          <div>
            <p className="font-semibold">
              Prescribed Examination Blueprint & Live Validation (Read-Only)
            </p>
            <p className="text-[11px] text-[#64748B]">
              Governed by the Sessional Committee (Admin) for {subject.programme} ({subject.regulation}) ·{' '}
              {subject.credits} Credit{subject.credits === 1 ? '' : 's'} · {getSessionalLabel(draft.sessional)}
            </p>
          </div>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold ${
            validation.isValidForSubmission
              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
              : 'bg-amber-50 text-amber-800 border border-amber-200'
          }`}
        >
          {validation.isValidForSubmission ? (
            <CheckCircle2 className="w-3.5 h-3.5" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5" />
          )}
          <span>
            {validation.isValidForSubmission ? 'Blueprint Compliant' : 'Validation Pending'}
          </span>
        </span>
      </div>

      {/* A. Prescribed Examination Pattern */}
      <section className="glass-panel rounded-2xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <div className="icon-glass-blue w-8 h-8 rounded-xl flex items-center justify-center">
            <Layers className="w-4 h-4" />
          </div>
          <div>
            <h3 className="font-display text-sm font-bold text-[#172554]">
              A. Prescribed Examination Pattern
            </h3>
            <p className="text-[11px] text-[#64748B]">
              Locked credit-tier structure and compulsory/optional section rules
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="glass-subsurface rounded-xl p-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
              Programme & Regulation
            </p>
            <p className="font-semibold text-[#172554] mt-0.5">
              {subject.programme} ({subject.regulation})
            </p>
          </div>
          <div className="glass-subsurface rounded-xl p-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
              Subject & Credits
            </p>
            <p className="font-semibold text-[#172554] mt-0.5">
              {subject.code} · {subject.credits} Cr ({subject.classification})
            </p>
          </div>
          <div className="glass-subsurface rounded-xl p-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
              Examination & Max Marks
            </p>
            <p className="font-semibold text-[#172554] mt-0.5 font-mono-num">
              {getSessionalLabel(draft.sessional)} · {blueprint.maxMarks} Marks
            </p>
          </div>
          <div className="glass-subsurface rounded-xl p-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
              Year / Sem / Duration
            </p>
            <p className="font-semibold text-[#172554] mt-0.5">
              Year {toRomanNumeral(subject.year)} · Sem {toRomanNumeral(subject.semester)} ·{' '}
              {draft.duration}
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b hairline-divider text-[11px] text-[#64748B] text-left">
                <th className="py-2 pr-3 font-semibold">Section</th>
                <th className="py-2 pr-3 font-semibold">Question Category</th>
                <th className="py-2 pr-3 font-semibold">Selection Rule</th>
                <th className="py-2 pr-3 font-semibold">Questions Shown</th>
                <th className="py-2 text-right font-semibold">Answerable Marks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#172554]/6">
              {(['A', 'B', 'C'] as ExamSection[]).map((sec) => {
                const desc = getSectionDescriptor(blueprint, sec);
                return (
                  <tr key={sec}>
                    <td className="py-2.5 pr-3 font-semibold text-[#172554]">{desc.sectionLabel}</td>
                    <td className="py-2.5 pr-3 text-[#334155]">{desc.categoryLabel}</td>
                    <td className="py-2.5 pr-3 text-[#475569]">{desc.choiceLabel}</td>
                    <td className="py-2.5 pr-3 font-mono-num text-[#172554]">
                      {desc.displayCount} (Answer {desc.answerCount})
                    </td>
                    <td className="py-2.5 text-right font-mono-num font-semibold text-[#172554]">
                      {desc.marksFormula}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {blueprint.choiceRulesSummary.length > 0 && (
          <ul className="text-[11px] text-[#475569] space-y-1 bg-white/60 rounded-xl p-3 border border-white/90">
            {blueprint.choiceRulesSummary.map((rule, i) => (
              <li key={i} className="flex items-start gap-2">
                <span className="text-[#3975E8] font-bold">•</span>
                <span>{rule}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* B. Unit-Wise Allocation & D. Assessment-Level Distribution side by side */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* B. Unit-Wise Allocation */}
        <section className="glass-panel rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <div className="icon-glass-cyan w-8 h-8 rounded-xl flex items-center justify-center">
              <Target className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-display text-sm font-bold text-[#172554]">
                B. Unit-Wise Allocation
              </h3>
              <p className="text-[11px] text-[#64748B]">
                Required answerable marks vs actual paper coverage
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b hairline-divider text-[11px] text-[#64748B] text-left">
                  <th className="py-2 pr-2 font-semibold">Unit</th>
                  <th className="py-2 pr-2 font-semibold">Scope</th>
                  <th className="py-2 pr-2 text-right font-semibold">Required</th>
                  <th className="py-2 pr-2 text-right font-semibold">Paper Marks</th>
                  <th className="py-2 text-right font-semibold">Questions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172554]/6">
                {([1, 2, 3, 4, 5] as UnitNumber[]).map((u) => {
                  const applicable = blueprint.applicableUnits.includes(u);
                  const row = unitMap.get(u);
                  const req = blueprint.unitRequiredMarks[u] ?? 0;
                  const displayed = row?.displayedMarks ?? 0;
                  const qCount = row?.questionCount ?? 0;
                  return (
                    <tr key={u} className={!applicable ? 'opacity-55' : ''}>
                      <td className="py-2 pr-2 font-semibold text-[#172554]">{unitLabel(u)}</td>
                      <td className="py-2 pr-2">
                        {applicable ? (
                          <span className="px-2 py-0.5 rounded-md bg-[#E9F2FF] text-[#1D5EC8] text-[10px] font-semibold">
                            {draft.sessional}
                          </span>
                        ) : (
                          <span className="text-[10px] text-[#64748B]">Not applicable</span>
                        )}
                      </td>
                      <td className="py-2 pr-2 text-right font-mono-num text-[#475569]">
                        {applicable ? `${req}M` : '—'}
                      </td>
                      <td className="py-2 pr-2 text-right font-mono-num font-semibold text-[#172554]">
                        {displayed}M
                      </td>
                      <td className="py-2 text-right font-mono-num text-[#475569]">{qCount}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* D. LOCF Assessment-Level Distribution */}
        <section className="glass-panel rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <div className="icon-glass-peach w-8 h-8 rounded-xl flex items-center justify-center">
              <BarChart3 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-display text-sm font-bold text-[#172554]">
                D. LOCF Assessment-Level Distribution
              </h3>
              <p className="text-[11px] text-[#64748B]">
                Actual L1 / L2 / L3 paper weightage vs prescribed LOCF target (±{tolerancePercent}% tolerance)
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b hairline-divider text-[11px] text-[#64748B] text-left">
                  <th className="py-2 pr-2 font-semibold">Level</th>
                  <th className="py-2 pr-2 text-right font-semibold">Prescribed</th>
                  <th className="py-2 pr-2 text-right font-semibold">Actual</th>
                  <th className="py-2 text-right font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172554]/6">
                {validation.levelDistribution.map((row) => (
                  <tr key={row.level}>
                    <td className="py-2.5 pr-2">
                      <span className="font-mono-num font-bold text-[#3975E8] mr-1.5">
                        {row.level}
                      </span>
                      <span className="text-[#475569]">{row.description}</span>
                    </td>
                    <td className="py-2.5 pr-2 text-right font-mono-num text-[#475569]">
                      {row.prescribedPercent !== null ? `${row.prescribedPercent}%` : 'Not set'}
                    </td>
                    <td className="py-2.5 pr-2 text-right font-mono-num font-semibold text-[#172554]">
                      {row.actualMarks}M ({row.achievedPercent}%)
                    </td>
                    <td className="py-2.5 text-right">
                      {row.status === 'aligned' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 text-[10px] font-semibold">
                          <CheckCircle2 className="w-3 h-3" /> Aligned
                        </span>
                      ) : row.status === 'unconfigured' ? (
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-semibold">
                          LOCF N/A
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 text-[10px] font-semibold">
                          <AlertTriangle className="w-3 h-3" />
                          {row.differencePercent !== null
                            ? `${row.differencePercent > 0 ? '+' : ''}${row.differencePercent}%`
                            : 'Deviation'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {validation.hasLevelDeviation && (
            <p className="text-[11px] text-amber-800 bg-amber-50/85 border border-amber-200/80 rounded-xl px-3 py-2 leading-relaxed">
              Assessment-level distribution deviates from the prescribed LOCF target. Questions are never altered automatically — review L1/L2/L3 balance if required before submitting.
            </p>
          )}
        </section>
      </div>

      {/* C. Section-Wise Answer Combinations */}
      <section className="glass-panel rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-bold text-[#172554]">
              C. Section-Wise Valid Student Answer Combinations
            </h3>
            <p className="text-[11px] text-[#64748B]">
              Every permitted choice path a student can answer must satisfy exact total and unit-wise marks
            </p>
          </div>
          <span className="text-xs font-mono-num font-semibold text-[#3975E8]">
            {validation.combinationChecks.filter((c) => c.passed).length} /{' '}
            {validation.combinationChecks.length} Passed
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {validation.combinationChecks.map((combo) => (
            <div
              key={combo.id}
              className={`rounded-xl p-3 border text-xs flex items-start justify-between gap-2 ${
                combo.passed
                  ? 'bg-emerald-50/50 border-emerald-200/80'
                  : 'bg-white/75 border-slate-200/80'
              }`}
            >
              <div className="space-y-1 min-w-0">
                <p className="font-semibold text-[#172554] font-mono-num">{combo.label}</p>
                <p className="text-[11px] text-[#475569] font-mono-num">
                  {blueprint.applicableUnits
                    .map(
                      (u) =>
                        `${unitLabel(u)}: ${combo.unitMarks[u] ?? 0}/${
                          combo.expectedUnitMarks[u] ?? 0
                        }M`
                    )
                    .join(' · ')}
                </p>
                {combo.issues.length > 0 && (
                  <p className="text-[10px] text-amber-800">{combo.issues.join(' · ')}</p>
                )}
              </div>
              <span
                className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                  combo.passed
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {combo.passed ? (
                  <>
                    <CheckCircle2 className="w-3 h-3" /> {combo.totalMarks}/{combo.expectedMarks}M
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-3 h-3" /> {combo.totalMarks}/{combo.expectedMarks}M
                  </>
                )}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* E. Validation Checklist + CLO/PO/PSO Coverage */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="glass-panel rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <div className="icon-glass-blue w-8 h-8 rounded-xl flex items-center justify-center">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-display text-sm font-bold text-[#172554]">
                E. Validation Checklist
              </h3>
              <p className="text-[11px] text-[#64748B]">
                Live compliance gates required before paper submission
              </p>
            </div>
          </div>

          <div className="space-y-2">
            {checklist.map((item) => (
              <div
                key={item.label}
                className="flex items-start gap-2.5 rounded-xl bg-white/70 border border-white/90 px-3 py-2 text-xs"
              >
                {item.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : item.warningOnly ? (
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <p className="font-semibold text-[#172554]">{item.label}</p>
                  <p className="text-[11px] text-[#64748B]">{item.detail}</p>
                </div>
              </div>
            ))}
          </div>

          {validation.slotErrors.length > 0 && (
            <div className="rounded-xl bg-rose-50/75 border border-rose-200/80 p-3 space-y-1">
              <p className="text-[11px] font-bold text-rose-800">
                Specific Slot Issues ({validation.slotErrors.length})
              </p>
              <ul className="text-[11px] text-rose-700 space-y-0.5 max-h-40 overflow-y-auto">
                {validation.slotErrors.map((err, i) => (
                  <li key={`${err.slotId}-${err.subpartLabel}-${i}`}>• {err.message}</li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {/* CLO / PO / PSO Coverage */}
        <section className="glass-panel rounded-2xl p-5 space-y-3">
          <div>
            <h3 className="font-display text-sm font-bold text-[#172554]">
              CLO, PO & PSO Mapping Summary
            </h3>
            <p className="text-[11px] text-[#64748B]">
              Automatically aggregated from mapped questions in this paper
            </p>
          </div>

          {academicSummary.cloWise.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b hairline-divider text-[11px] text-[#64748B] text-left">
                    <th className="py-2 pr-2 font-semibold">CLO</th>
                    <th className="py-2 pr-2 font-semibold">PO / PSO</th>
                    <th className="py-2 text-right font-semibold">Marks (%)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#172554]/6">
                  {academicSummary.cloWise.map((c) => (
                    <tr key={c.cloCode}>
                      <td className="py-2 pr-2 font-mono-num font-semibold text-[#6045D6] whitespace-nowrap">
                        {c.cloCode}
                      </td>
                      <td className="py-2 pr-2 text-[11px] text-[#475569] font-mono-num">
                        {[...c.poCodes, ...c.psoCodes].join(', ') || '—'}
                      </td>
                      <td className="py-2 text-right font-mono-num font-semibold text-[#172554] whitespace-nowrap">
                        {c.displayedMarks}M ({c.percent}%)
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-[#64748B]">
              No CLOs configured for this subject in the LOCF yet.
            </p>
          )}
        </section>
      </div>
    </div>
  );
};
