import React, { useMemo, useState } from 'react';
import { Lock, Save, CheckCircle2 } from 'lucide-react';
import {
  ASSESSMENT_LEVELS,
  ASSESSMENT_WEIGHTAGES,
  COMBINED_CLA_WEIGHTAGE,
  PCI_2026_BLUEPRINTS,
  unitLabel,
} from '../rules/pci2026';
import {
  resolveAcademicYearOptions,
  resolveCurrentAcademicYear,
} from '../services/academicYearRegistry';
import type { AcademicYearRecord, CreditTier, InstitutionalSettings } from '../types/exam';

interface AdminExamPatternViewProps {
  settings: InstitutionalSettings;
  academicYears?: AcademicYearRecord[];
  onSaveSettings: (updated: InstitutionalSettings) => Promise<void>;
}

export const AdminExamPatternView: React.FC<AdminExamPatternViewProps> = ({
  settings,
  academicYears = [],
  onSaveSettings,
}) => {
  const [tier, setTier] = useState<CreditTier>('3');
  const [sessional, setSessional] = useState<'CLA-1' | 'CLA-2'>('CLA-1');
  const [durations, setDurations] = useState({ ...settings.defaultDurations });
  const [tolerance, setTolerance] = useState(settings.levelDeviationTolerancePercent);
  const [defaultAcademicYear, setDefaultAcademicYear] = useState(
    () => resolveCurrentAcademicYear(academicYears, settings.defaultAcademicYear) || settings.defaultAcademicYear
  );
  const [savedNotice, setSavedNotice] = useState(false);

  const academicYearOptions = useMemo(
    () =>
      resolveAcademicYearOptions({
        registry: academicYears,
        extraValues: [settings.defaultAcademicYear, defaultAcademicYear],
        includeInactive: false,
        preserveValue: defaultAcademicYear,
        fallbackDefault: settings.defaultAcademicYear,
      }),
    [academicYears, settings.defaultAcademicYear, defaultAcademicYear]
  );

  const blueprint = PCI_2026_BLUEPRINTS[`${tier}_${sessional}`];

  const handleSaveRulesMeta = async () => {
    await onSaveSettings({
      ...settings,
      defaultAcademicYear: defaultAcademicYear || settings.defaultAcademicYear,
      defaultDurations: { ...durations },
      levelDeviationTolerancePercent: tolerance,
      updatedAt: new Date().toISOString(),
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2600);
  };

  return (
    <div className="space-y-4">
      {/* Top Assessment Weightage & LOCF Syllabus Coverage */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="glass-panel rounded-3xl p-5 lg:col-span-7 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-[#172554]">
              Sessional Assessment Structure
            </h2>
            <span className="text-xs text-[#64748B] inline-flex items-center gap-1">
              <Lock className="w-3.5 h-3.5 text-[#3975E8]" /> Locked for Faculty
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b hairline-divider text-[#64748B]">
                  <th className="py-2 pr-3 font-semibold">Assessment</th>
                  <th className="py-2 px-3 font-semibold">Syllabus Coverage</th>
                  <th className="py-2 pl-3 text-right font-semibold">Weightage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172554]/[0.06]">
                {ASSESSMENT_WEIGHTAGES.map((w) => (
                  <tr key={w.key}>
                    <td className="py-2.5 pr-3 font-semibold text-[#172554]">{w.label}</td>
                    <td className="py-2.5 px-3 text-[#64748B]">{w.coverage}</td>
                    <td className="py-2.5 pl-3 text-right font-mono-num font-bold text-[#3975E8]">
                      {w.weightage}%
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t hairline-divider">
                  <td colSpan={2} className="py-2.5 pr-3 text-[#64748B] font-medium">
                    Combined Continuous Learning Assessment (CLA-1 + CLA-2)
                  </td>
                  <td className="py-2.5 pl-3 text-right font-mono-num font-bold text-[#172554]">
                    {COMBINED_CLA_WEIGHTAGE}%
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="text-[11px] text-[#64748B] pt-1">
            LOCF policy: Unit III is included completely in CLA-1 (Sessional I) and is NOT split
            across Sessional I and Sessional II.
          </p>
        </section>

        <section className="glass-panel rounded-3xl p-5 lg:col-span-5 space-y-3">
          <h2 className="font-display text-base font-bold text-[#172554]">
            Grouped LOCF Assessment Levels
          </h2>
          <div className="divide-y divide-[#172554]/[0.06] text-xs">
            {(['L1', 'L2', 'L3'] as const).map((code) => (
              <div key={code} className="py-2.5 flex items-start justify-between gap-3">
                <div>
                  <p className="font-semibold text-[#172554]">
                    <span className="font-mono-num text-[#7657E8] mr-1.5">{code}</span>
                    {ASSESSMENT_LEVELS[code].label}
                  </p>
                  <p className="text-[11px] text-[#64748B] mt-0.5">
                    {ASSESSMENT_LEVELS[code].bloomsEquivalent}
                  </p>
                </div>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-[#64748B]">
            Replaces legacy K1–K6 designations across Question Bank, Builder, Blueprint, and PDF.
          </p>
        </section>
      </div>

      {/* Interactive Credit-Tier & Sessional Blueprint Viewer */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#172554]">
              Credit-Based Question Paper Blueprints
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Automatically loaded from each Theory subject&apos;s LOCF credit value.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 glass-subsurface rounded-xl">
              {(['1-2', '3', '4'] as CreditTier[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTier(t)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                    tier === t
                      ? 'bg-white text-[#172554] shadow-sm'
                      : 'text-[#64748B] hover:text-[#172554]'
                  }`}
                >
                  {t} Credit{t === '1-2' ? 's (10M)' : t === '3' ? 's (15M)' : 's (20M)'}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 p-1 glass-subsurface rounded-xl">
              {(['CLA-1', 'CLA-2'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSessional(s)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                    sessional === s
                      ? 'bg-white text-[#3975E8] shadow-sm'
                      : 'text-[#64748B] hover:text-[#172554]'
                  }`}
                >
                  {s === 'CLA-1' ? 'Sessional I (Units I–III)' : 'Sessional II (Units IV–V)'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Summary strip */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="glass-subsurface rounded-2xl p-4">
            <p className="text-[#64748B]">Section Structure</p>
            <div className="mt-2 space-y-1">
              {blueprint.sections.map((sec) => (
                <div key={sec.section} className="flex justify-between gap-2">
                  <span className="font-semibold text-[#172554]">Section {sec.section}</span>
                  <span className="text-[#64748B] tabular-nums">{sec.patternLabel}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="glass-subsurface rounded-2xl p-4">
            <p className="text-[#64748B]">Equal Unit-Wise Allocation (Target)</p>
            <div className="mt-2 space-y-1">
              {blueprint.applicableUnits.map((u) => (
                <div key={u} className="flex justify-between gap-2">
                  <span className="font-semibold text-[#172554]">{unitLabel(u)}</span>
                  <span className="font-mono-num font-bold text-[#3975E8]">
                    {blueprint.unitRequiredMarks[u]} Marks
                  </span>
                </div>
              ))}
              <div className="flex justify-between gap-2 pt-1 border-t hairline-divider">
                <span className="font-semibold text-[#172554]">Maximum Marks</span>
                <span className="font-mono-num font-bold text-[#172554]">
                  {blueprint.maxMarks} Marks
                </span>
              </div>
            </div>
          </div>
          <div className="glass-subsurface rounded-2xl p-4">
            <p className="text-[#64748B]">Validated Answer Combinations</p>
            <ul className="mt-2 space-y-1 text-[#172554] font-mono-num text-[11px]">
              {blueprint.validCombinations
                .filter((c) => !c.isCrossPairNote)
                .map((c) => (
                  <li key={c.id}>{c.label}</li>
                ))}
            </ul>
            {blueprint.pairingNote && (
              <p className="text-[10.5px] text-[#64748B] mt-2 leading-relaxed">
                {blueprint.pairingNote}
              </p>
            )}
          </div>
        </div>

        {/* Question-wise blueprint table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b hairline-divider text-[#64748B]">
                <th className="py-2.5 px-3 font-semibold">Question</th>
                <th className="py-2.5 px-3 font-semibold">Section</th>
                <th className="py-2.5 px-3 font-semibold">Rule</th>
                <th className="py-2.5 px-3 text-right font-semibold">Marks</th>
                <th className="py-2.5 px-3 font-semibold">Structured Unit Allocation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#172554]/[0.06]">
              {blueprint.slots.map((slot) => (
                <tr key={slot.slotId} className="hover:bg-white/45">
                  <td className="py-2.5 px-3 font-mono-num font-bold text-[#172554]">
                    {slot.slotId}
                  </td>
                  <td className="py-2.5 px-3 text-[#64748B]">Section {slot.section}</td>
                  <td className="py-2.5 px-3 text-[#172554]">
                    {slot.compulsory ? 'Compulsory' : 'Optional choice group'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-[#172554]">
                    {slot.marks}
                  </td>
                  <td className="py-2.5 px-3 text-[#172554]">
                    {slot.subparts.length === 1 ? (
                      <span>
                        {unitLabel(slot.subparts[0].unitNumber)} ({slot.subparts[0].marks} mark
                        {slot.subparts[0].marks === 1 ? '' : 's'})
                      </span>
                    ) : (
                      <span className="font-medium">
                        {slot.subparts
                          .map((sp) => `(${sp.label}) ${unitLabel(sp.unitNumber)} – ${sp.marks}M`)
                          .join('  +  ')}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Editable Committee Parameters (Durations & L1/L2/L3 Tolerance) */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#172554]">
              Default Durations &amp; Deviation Threshold
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Pre-fills duration in new question papers and controls when L1/L2/L3 distribution
              deviations are flagged.
            </p>
          </div>
          <button
            type="button"
            onClick={handleSaveRulesMeta}
            className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            {savedNotice ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" /> Saved
              </>
            ) : (
              <>
                <Save className="w-3.5 h-3.5" /> Save Parameters
              </>
            )}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <div>
            <label
              htmlFor="exam-default-ay"
              className="block font-semibold text-[#172554] mb-1"
            >
              Default Academic Year
            </label>
            <select
              id="exam-default-ay"
              value={defaultAcademicYear}
              onChange={(e) => setDefaultAcademicYear(e.target.value)}
              className="glass-input w-full rounded-xl px-3 py-2 text-xs font-mono-num"
            >
              {academicYearOptions.map((opt) => (
                <option key={opt.canonicalKey} value={opt.value}>
                  {opt.value}
                  {opt.isCurrent ? ' (Current Active)' : ''}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-[#64748B] mt-1">
              From central registry in Subject Management. Never alters historical papers.
            </p>
          </div>
          <div>
            <label className="block font-semibold text-[#172554] mb-1">1–2 Credit Duration</label>
            <input
              type="text"
              value={durations['1-2']}
              onChange={(e) => setDurations((p) => ({ ...p, '1-2': e.target.value }))}
              className="glass-input w-full rounded-xl px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block font-semibold text-[#172554] mb-1">3 Credit Duration</label>
            <input
              type="text"
              value={durations['3']}
              onChange={(e) => setDurations((p) => ({ ...p, '3': e.target.value }))}
              className="glass-input w-full rounded-xl px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block font-semibold text-[#172554] mb-1">4 Credit Duration</label>
            <input
              type="text"
              value={durations['4']}
              onChange={(e) => setDurations((p) => ({ ...p, '4': e.target.value }))}
              className="glass-input w-full rounded-xl px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block font-semibold text-[#172554] mb-1">
              L1/L2/L3 Tolerance (±%)
            </label>
            <input
              type="number"
              min={0}
              max={25}
              value={tolerance}
              onChange={(e) => setTolerance(Math.max(0, Math.min(25, Number(e.target.value) || 0)))}
              className="glass-input w-full rounded-xl px-3 py-2 text-xs font-mono-num"
            />
          </div>
        </div>
      </section>
    </div>
  );
};
