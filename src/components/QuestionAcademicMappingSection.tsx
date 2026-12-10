import React, { useMemo } from 'react';
import { Award, Check, Layers, Lock } from 'lucide-react';
import type {
  AssessmentLevel,
  CLODefinition,
  CorrelationMapping,
  Subject,
  UnitNumber,
} from '../types/exam';
import {
  ASSESSMENT_LEVELS,
  formatSessionDisplay,
  unitLabel,
} from '../rules/pci2026';

interface AcademicOutcomeContributionPanelProps {
  /** Official CLO definition retrieved from curriculum records */
  clo?: CLODefinition | null;
  /** Optional fallback CLO code when inspecting an archived/snapshot record */
  fallbackCloCode?: string;
  /** Optional fallback PO mappings when inspecting a snapshot without full CLO object */
  fallbackPoMappings?: CorrelationMapping[];
  /** Optional fallback PSO mappings when inspecting a snapshot without full CLO object */
  fallbackPsoMappings?: CorrelationMapping[];
  /** Compact spacing for inline editor / detail drawers */
  compact?: boolean;
}

/**
 * Shared read-only Course Outcome & PO/PSO Contribution visual hierarchy.
 * Displays ONLY official curriculum-backed CLO description, Programme Outcomes (PO),
 * and Programme Specific Outcomes (PSO). Never displays Depth of Attainment or EP/EA,
 * and never invents placeholder curriculum values.
 */
export const AcademicOutcomeContributionPanel: React.FC<
  AcademicOutcomeContributionPanelProps
> = ({
  clo,
  fallbackCloCode,
  fallbackPoMappings,
  fallbackPsoMappings,
  compact = false,
}) => {
  const cloCode = clo?.code || fallbackCloCode || '';
  const cloStatement = clo?.statement?.trim() || '';
  const poMappings = clo ? clo.poMappings : fallbackPoMappings ?? [];
  const psoMappings = clo ? clo.psoMappings : fallbackPsoMappings ?? [];

  if (!cloCode && poMappings.length === 0 && psoMappings.length === 0) {
    return (
      <div
        className={`glass-subsurface rounded-2xl border border-white/80 ${
          compact ? 'px-3.5 py-3' : 'px-4 py-3.5'
        }`}
      >
        <p className="text-xs text-[#64748B]">
          Select a Course Outcome (CLO) to view its official outcome statement and
          Programme Outcome (PO / PSO) contributions.
        </p>
      </div>
    );
  }

  return (
    <div
      className={`glass-subsurface rounded-2xl border border-white/85 ${
        compact ? 'p-3.5 space-y-3' : 'p-4 space-y-3.5'
      }`}
    >
      {/* 1. Selected Course Outcome */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
            Selected Course Outcome
          </span>
          {cloCode && (
            <span className="inline-flex items-center rounded-lg bg-[#EFEBFF] border border-[#DDD6FE] px-2 py-0.5 font-mono-num text-[11px] font-bold text-[#5B46E8]">
              {cloCode}
            </span>
          )}
        </div>
        <p className="text-xs sm:text-[13px] text-[#172554] leading-relaxed font-medium">
          {cloStatement ? cloStatement : 'Not available'}
        </p>
      </div>

      {/* 2 & 3. Programme Outcomes (PO) and Programme Specific Outcomes (PSO) */}
      <div className="pt-2.5 border-t hairline-divider space-y-2.5">
        <p className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
          This question contributes to
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Programme Outcomes (PO) */}
          <div className="rounded-xl bg-white/75 border border-[#C7DCFF]/75 px-3 py-2.5 space-y-1.5">
            <p className="text-[11px] font-semibold text-[#1D5EC8]">
              Programme Outcomes (PO)
            </p>
            {poMappings.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {poMappings.map((item) => (
                  <span
                    key={item.code}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#EEF5FF] border border-[#C5DCFF] pl-2 pr-1 py-0.5 text-[11px]"
                  >
                    <span className="font-mono-num font-bold text-[#172554]">
                      {item.code}
                    </span>
                    <span
                      aria-hidden="true"
                      className="text-[#94A3B8] text-[10px]"
                    >
                      ·
                    </span>
                    <span className="inline-flex items-center justify-center min-w-[18px] px-1 rounded-md bg-[#3975E8] text-white font-mono-num text-[10px] font-bold leading-4">
                      {item.value}
                    </span>
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[#64748B]">Not available</p>
            )}
          </div>

          {/* Programme Specific Outcomes (PSO) */}
          <div className="rounded-xl bg-white/75 border border-[#DDD6FE]/80 px-3 py-2.5 space-y-1.5">
            <p className="text-[11px] font-semibold text-[#5B46E8]">
              Programme Specific Outcomes (PSO)
            </p>
            {psoMappings.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {psoMappings.map((item) => (
                  <span
                    key={item.code}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#F5F2FF] border border-[#DDD6FE] pl-2 pr-1 py-0.5 text-[11px]"
                  >
                    <span className="font-mono-num font-bold text-[#172554]">
                      {item.code}
                    </span>
                    <span
                      aria-hidden="true"
                      className="text-[#94A3B8] text-[10px]"
                    >
                      ·
                    </span>
                    <span className="inline-flex items-center justify-center min-w-[18px] px-1 rounded-md bg-[#7657E8] text-white font-mono-num text-[10px] font-bold leading-4">
                      {item.value}
                    </span>
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[#64748B]">Not available</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

interface QuestionAcademicMappingSectionProps {
  subject: Subject;
  unitNumber: UnitNumber | '';
  /** When set (e.g., Paper Builder blueprint slot), unit is displayed read-only and locked */
  lockedUnit?: UnitNumber;
  topicId: string;
  assessmentLevel: AssessmentLevel;
  cloId: string;
  onUnitChange?: (unit: UnitNumber | '') => void;
  onTopicChange: (topicId: string) => void;
  onAssessmentLevelChange: (level: AssessmentLevel) => void;
  onCloChange: (cloId: string) => void;
  errors?: {
    unit?: string;
    topic?: string;
    clo?: string;
  };
  /** Compact visual density for inline slot editing while keeping identical fields and hierarchy */
  compact?: boolean;
  idPrefix?: string;
}

/**
 * Single shared Question Academic Mapping component used identically across:
 *  - Question Bank: Add Question
 *  - Question Bank: Edit Question
 *  - Question Paper Builder: Inline New / Edit Question
 *
 * Includes ONLY:
 *  1. Unit
 *  2. Syllabus Content (LOCF)
 *  3. Assessment Level (L1 / L2 / L3) — never overwritten on CLO change
 *  4. Course Outcome (CLO)
 *  5. Compact read-only Selected Course Outcome + PO & PSO Contribution panel
 */
export const QuestionAcademicMappingSection: React.FC<
  QuestionAcademicMappingSectionProps
> = ({
  subject,
  unitNumber,
  lockedUnit,
  topicId,
  assessmentLevel,
  cloId,
  onUnitChange,
  onTopicChange,
  onAssessmentLevelChange,
  onCloChange,
  errors,
  compact = false,
  idPrefix = 'qam',
}) => {
  const effectiveUnit: UnitNumber | '' = lockedUnit ?? unitNumber;

  const selectedUnitDef = useMemo(() => {
    if (!effectiveUnit) return null;
    return subject.units.find((u) => u.unitNumber === effectiveUnit) ?? null;
  }, [subject.units, effectiveUnit]);

  const selectedTopic = useMemo(() => {
    if (!selectedUnitDef || !topicId) return null;
    return selectedUnitDef.topics.find((t) => t.id === topicId) ?? null;
  }, [selectedUnitDef, topicId]);

  const selectedClo = useMemo(
    () => subject.clos.find((c) => c.id === cloId) ?? null,
    [subject.clos, cloId]
  );

  const levelList: AssessmentLevel[] = ['L1', 'L2', 'L3'];

  const inputBaseCls = (hasErr?: boolean) =>
    `glass-input w-full rounded-xl ${
      compact ? 'px-3 py-2 text-xs' : 'px-3.5 py-2.5 text-sm'
    } text-[#172554] ${hasErr ? 'border-rose-300 ring-2 ring-rose-100' : ''}`;

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      {/* Syllabus Mapping: Unit + Syllabus Content (LOCF) */}
      <div
        className={
          compact
            ? 'space-y-2.5'
            : 'glass-panel rounded-3xl p-5 sm:p-6 space-y-4'
        }
      >
        {!compact && (
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl icon-glass-violet flex items-center justify-center shrink-0">
              <Layers className="w-4 h-4" />
            </div>
            <h2 className="font-display text-base font-bold text-[#172554]">
              Syllabus Mapping
            </h2>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5">
          {/* 1. Unit */}
          <div className="md:col-span-4 space-y-1">
            <label
              htmlFor={`${idPrefix}-unit`}
              className={`block ${
                compact ? 'text-[11px]' : 'text-xs'
              } font-semibold text-[#172554]`}
            >
              Unit <span className="text-rose-500">*</span>
            </label>
            {lockedUnit ? (
              <div
                id={`${idPrefix}-unit`}
                className={`glass-input w-full rounded-xl ${
                  compact ? 'px-3 py-2 text-xs' : 'px-3.5 py-2.5 text-sm'
                } text-[#172554] bg-white/70 flex items-center justify-between gap-2`}
              >
                <span className="font-semibold truncate">
                  {unitLabel(lockedUnit)}
                  {selectedUnitDef?.title ? ` — ${selectedUnitDef.title}` : ''}
                </span>
                <Lock className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
              </div>
            ) : (
              <select
                id={`${idPrefix}-unit`}
                value={unitNumber}
                onChange={(e) => {
                  const val = e.target.value;
                  onUnitChange?.(val ? (Number(val) as UnitNumber) : '');
                }}
                className={inputBaseCls(Boolean(errors?.unit))}
              >
                <option value="">Select unit</option>
                {subject.units.map((u) => (
                  <option key={u.unitNumber} value={u.unitNumber}>
                    {unitLabel(u.unitNumber)}
                    {u.title ? ` – ${u.title}` : ''}
                  </option>
                ))}
              </select>
            )}
            {errors?.unit && (
              <p className="text-[11px] font-medium text-rose-600">{errors.unit}</p>
            )}
          </div>

          {/* 2. Syllabus Content (LOCF) */}
          <div className="md:col-span-8 space-y-1">
            <label
              htmlFor={`${idPrefix}-topic`}
              className={`block ${
                compact ? 'text-[11px]' : 'text-xs'
              } font-semibold text-[#172554]`}
            >
              Syllabus Content (LOCF) <span className="text-rose-500">*</span>
            </label>
            <select
              id={`${idPrefix}-topic`}
              value={topicId}
              disabled={!effectiveUnit}
              onChange={(e) => onTopicChange(e.target.value)}
              className={`${inputBaseCls(Boolean(errors?.topic))} disabled:opacity-55`}
            >
              <option value="">
                {!effectiveUnit
                  ? 'Select a unit first'
                  : selectedUnitDef && selectedUnitDef.topics.length > 0
                  ? 'Select LOCF syllabus session content'
                  : 'No syllabus sessions configured for this unit'}
              </option>
              {selectedUnitDef?.topics.map((t) => (
                <option key={t.id} value={t.id}>
                  {formatSessionDisplay(t).fullLabel}
                </option>
              ))}
            </select>
            {errors?.topic && (
              <p className="text-[11px] font-medium text-rose-600">{errors.topic}</p>
            )}
            {!compact && selectedTopic && selectedTopic.subtopics.length > 0 && (
              <p className="text-[11px] text-[#64748B] leading-relaxed pt-0.5">
                <span className="font-semibold text-[#475569]">Subtopics:</span>{' '}
                {selectedTopic.subtopics.join(' · ')}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Academic Mapping: Assessment Level + Course Outcome (CLO) + Read-Only PO/PSO Contributions */}
      <div
        className={
          compact
            ? 'space-y-3 pt-2 border-t hairline-divider'
            : 'glass-panel rounded-3xl p-5 sm:p-6 space-y-4'
        }
      >
        {!compact && (
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl icon-glass-cyan flex items-center justify-center shrink-0">
              <Award className="w-4 h-4" />
            </div>
            <h2 className="font-display text-base font-bold text-[#172554]">
              Academic Outcome Mapping
            </h2>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* 3. Assessment Level (L1 / L2 / L3) */}
          <div className="lg:col-span-6 space-y-1.5">
            <span
              className={`block ${
                compact ? 'text-[11px]' : 'text-xs'
              } font-semibold text-[#172554]`}
            >
              Assessment Level <span className="text-rose-500">*</span>
            </span>
            <div
              className="grid grid-cols-3 gap-2"
              role="radiogroup"
              aria-label="Assessment Level"
            >
              {levelList.map((lvl) => {
                const selected = assessmentLevel === lvl;
                return (
                  <button
                    key={lvl}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => onAssessmentLevelChange(lvl)}
                    className={`relative rounded-2xl text-left transition-all cursor-pointer border ${
                      compact ? 'p-2.5' : 'p-3'
                    } ${
                      selected
                        ? 'bg-[#EEF5FF]/95 border-[#3975E8] shadow-[0_6px_18px_-8px_rgba(57,117,232,0.5)]'
                        : 'bg-white/75 border-white/95 hover:bg-white/95'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className={`font-mono-num ${
                          compact ? 'text-xs' : 'text-sm'
                        } font-bold ${
                          selected ? 'text-[#2563EB]' : 'text-[#172554]'
                        }`}
                      >
                        {lvl}
                      </span>
                      {selected && (
                        <span className="w-4 h-4 rounded-full bg-[#3975E8] text-white flex items-center justify-center shrink-0">
                          <Check className="w-2.5 h-2.5" strokeWidth={3} />
                        </span>
                      )}
                    </div>
                    <p
                      className={`${
                        compact ? 'text-[10.5px]' : 'text-[11px]'
                      } font-medium leading-snug mt-1 ${
                        selected ? 'text-[#1D4ED8]' : 'text-[#475569]'
                      }`}
                    >
                      {ASSESSMENT_LEVELS[lvl].label}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. Course Outcome (CLO) */}
          <div className="lg:col-span-6 space-y-1.5">
            <label
              htmlFor={`${idPrefix}-clo`}
              className={`block ${
                compact ? 'text-[11px]' : 'text-xs'
              } font-semibold text-[#172554]`}
            >
              Course Outcome (CLO) <span className="text-rose-500">*</span>
            </label>
            <select
              id={`${idPrefix}-clo`}
              value={cloId}
              onChange={(e) => onCloChange(e.target.value)}
              className={inputBaseCls(Boolean(errors?.clo))}
            >
              <option value="">
                {subject.clos.length > 0
                  ? 'Select Course Outcome (CLO)'
                  : 'No CLOs configured in curriculum'}
              </option>
              {subject.clos.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code}
                  {c.statement ? ` – ${c.statement}` : ''}
                </option>
              ))}
            </select>
            {errors?.clo && (
              <p className="text-[11px] font-medium text-rose-600">{errors.clo}</p>
            )}
          </div>
        </div>

        {/* 5. Compact Read-Only Selected Course Outcome + PO & PSO Contribution Hierarchy */}
        <AcademicOutcomeContributionPanel clo={selectedClo} compact={compact} />
      </div>
    </div>
  );
};
