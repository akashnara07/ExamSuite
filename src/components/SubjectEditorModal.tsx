import React, { useMemo, useState } from 'react';
import {
  X,
  Plus,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  Save,
  BookOpen,
  Layers,
  Target,
  Sliders,
} from 'lucide-react';
import {
  ASSESSMENT_LEVELS,
  computeIncompleteSubjectFields,
  extractCloAcademicFields,
  extractSessionCode,
  unitLabel,
} from '../rules/pci2026';
import { generateId } from '../services/db';
import {
  detectPracticalOrNonTheorySubject,
  findDuplicateSubjectInContext,
} from '../services/curriculumReconciliation';
import type {
  CLODefinition,
  CorrelationMapping,
  Subject,
  SyllabusTopic,
  SyllabusUnit,
  UnitNumber,
} from '../types/exam';

interface SubjectEditorModalProps {
  subject: Subject;
  existingSubjects?: Subject[];
  saveLabel?: string;
  onSave: (updated: Subject) => Promise<void> | void;
  onClose: () => void;
}

type EditorTab = 'details' | 'units' | 'clos' | 'assessment';

const PO_CODES = ['PO1', 'PO2', 'PO3', 'PO4', 'PO5', 'PO6', 'PO7', 'PO8', 'PO9', 'PO10', 'PO11', 'PO12'];
const PSO_CODES = ['PSO1', 'PSO2', 'PSO3', 'PSO4'];

function ensureFiveUnits(existing: SyllabusUnit[]): SyllabusUnit[] {
  const map = new Map(existing.map((u) => [u.unitNumber, u]));
  return ([1, 2, 3, 4, 5] as UnitNumber[]).map(
    (num) =>
      map.get(num) ?? {
        unitNumber: num,
        title: '',
        topics: [],
      }
  );
}

export const SubjectEditorModal: React.FC<SubjectEditorModalProps> = ({
  subject,
  existingSubjects = [],
  saveLabel,
  onSave,
  onClose,
}) => {
  const [tab, setTab] = useState<EditorTab>('details');
  const [form, setForm] = useState<Subject>(() => ({
    ...subject,
    classification: 'Theory',
    courseInfo: {
      lectureHours: subject.courseInfo?.lectureHours ?? subject.credits ?? 3,
      tutorialHours: subject.courseInfo?.tutorialHours ?? 0,
      practicalHours: 0,
      credits: subject.courseInfo?.credits ?? subject.credits ?? 3,
      offeringDepartment: subject.courseInfo?.offeringDepartment ?? '',
      prerequisites: subject.courseInfo?.prerequisites ?? '',
      corequisites: subject.courseInfo?.corequisites ?? '',
      progressiveCourses: subject.courseInfo?.progressiveCourses ?? '',
      dataBookStandards: subject.courseInfo?.dataBookStandards ?? '',
      rationale: [...(subject.courseInfo?.rationale ?? [])],
    },
    scope: subject.scope ?? '',
    objectives: [...(subject.objectives ?? [])],
    recommendedBooks: [...(subject.recommendedBooks ?? [])],
    units: ensureFiveUnits(subject.units).map((u) => ({
      ...u,
      topics: u.topics.map((t) => ({
        ...t,
        sessionCode: extractSessionCode(t) || undefined,
      })),
    })),
    clos: subject.clos.map((c) => {
      const normalized = extractCloAcademicFields(c);
      return {
        ...c,
        depthOfAttainment: normalized.depth,
        cloLevel: normalized.cloLevel,
        expectedProficiency: normalized.expectedProficiency,
        expectedAttainment: normalized.expectedAttainment,
        poMappings: [...c.poMappings],
        psoMappings: [...c.psoMappings],
      };
    }),
    assessmentDistribution: {
      cla1: { ...subject.assessmentDistribution.cla1 },
      cla2: { ...subject.assessmentDistribution.cla2 },
      finalExam: subject.assessmentDistribution.finalExam
        ? { ...subject.assessmentDistribution.finalExam }
        : { L1: null, L2: null, L3: null },
      note: subject.assessmentDistribution.note ?? '',
    },
  }));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [newTopicText, setNewTopicText] = useState<Record<number, string>>({});
  const [newSubtopicText, setNewSubtopicText] = useState<Record<string, string>>({});

  const incompleteFields = useMemo(() => computeIncompleteSubjectFields(form), [form]);
  const duplicateMatch = useMemo(
    () => findDuplicateSubjectInContext(form, existingSubjects),
    [form, existingSubjects]
  );
  const practicalCheck = useMemo(
    () => detectPracticalOrNonTheorySubject({ ...form, classification: 'Theory' }),
    [form]
  );

  const handleSemesterChange = (sem: number) => {
    const safeSem = Math.min(8, Math.max(1, sem)) as Subject['semester'];
    const yr = Math.ceil(safeSem / 2) as Subject['year'];
    setForm((prev) => ({ ...prev, semester: safeSem, year: yr }));
  };

  const updateUnit = (unitNumber: UnitNumber, patch: Partial<SyllabusUnit>) => {
    setForm((prev) => ({
      ...prev,
      units: prev.units.map((u) => (u.unitNumber === unitNumber ? { ...u, ...patch } : u)),
    }));
  };

  const addTopic = (unitNumber: UnitNumber) => {
    const title = (newTopicText[unitNumber] ?? '').trim();
    if (!title) return;
    const detectedCode = extractSessionCode(title);
    setForm((prev) => ({
      ...prev,
      units: prev.units.map((u) => {
        if (u.unitNumber !== unitNumber) return u;
        const nextCode = detectedCode || `S${u.topics.length + 1}`;
        const formattedTitle = detectedCode ? title : `${nextCode}: ${title}`;
        return {
          ...u,
          topics: [
            ...u.topics,
            { id: generateId('top'), sessionCode: nextCode, title: formattedTitle, subtopics: [] },
          ],
        };
      }),
    }));
    setNewTopicText((prev) => ({ ...prev, [unitNumber]: '' }));
  };

  const updateTopic = (
    unitNumber: UnitNumber,
    topicId: string,
    patch: Partial<SyllabusTopic>
  ) => {
    setForm((prev) => ({
      ...prev,
      units: prev.units.map((u) =>
        u.unitNumber === unitNumber
          ? {
              ...u,
              topics: u.topics.map((t) => (t.id === topicId ? { ...t, ...patch } : t)),
            }
          : u
      ),
    }));
  };

  const removeTopic = (unitNumber: UnitNumber, topicId: string) => {
    setForm((prev) => ({
      ...prev,
      units: prev.units.map((u) =>
        u.unitNumber === unitNumber
          ? { ...u, topics: u.topics.filter((t) => t.id !== topicId) }
          : u
      ),
    }));
  };

  const addSubtopics = (unitNumber: UnitNumber, topicId: string) => {
    const raw = (newSubtopicText[topicId] ?? '').trim();
    if (!raw) return;
    const items = raw
      .split(/[,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) return;
    setForm((prev) => ({
      ...prev,
      units: prev.units.map((u) =>
        u.unitNumber === unitNumber
          ? {
              ...u,
              topics: u.topics.map((t) =>
                t.id === topicId ? { ...t, subtopics: [...t.subtopics, ...items] } : t
              ),
            }
          : u
      ),
    }));
    setNewSubtopicText((prev) => ({ ...prev, [topicId]: '' }));
  };

  const removeSubtopic = (unitNumber: UnitNumber, topicId: string, idx: number) => {
    setForm((prev) => ({
      ...prev,
      units: prev.units.map((u) =>
        u.unitNumber === unitNumber
          ? {
              ...u,
              topics: u.topics.map((t) =>
                t.id === topicId
                  ? { ...t, subtopics: t.subtopics.filter((_, i) => i !== idx) }
                  : t
              ),
            }
          : u
      ),
    }));
  };

  const addClo = () => {
    const nextNum = form.clos.length + 1;
    const newClo: CLODefinition = {
      id: generateId('clo'),
      code: `CLO-${nextNum}`,
      statement: '',
      depthOfAttainment: '',
      cloLevel: '',
      expectedProficiency: null,
      expectedAttainment: null,
      poMappings: [],
      psoMappings: [],
    };
    setForm((prev) => ({ ...prev, clos: [...prev.clos, newClo] }));
  };

  const updateClo = (cloId: string, patch: Partial<CLODefinition>) => {
    setForm((prev) => ({
      ...prev,
      clos: prev.clos.map((c) => (c.id === cloId ? { ...c, ...patch } : c)),
    }));
  };

  const removeClo = (cloId: string) => {
    setForm((prev) => ({ ...prev, clos: prev.clos.filter((c) => c.id !== cloId) }));
  };

  const cycleCorrelation = (
    cloId: string,
    kind: 'poMappings' | 'psoMappings',
    code: string
  ) => {
    setForm((prev) => ({
      ...prev,
      clos: prev.clos.map((c) => {
        if (c.id !== cloId) return c;
        const list: CorrelationMapping[] = [...c[kind]];
        const idx = list.findIndex((m) => m.code === code);
        if (idx === -1) {
          list.push({ code, value: 1 });
        } else if (list[idx].value < 3) {
          list[idx] = { code, value: (list[idx].value + 1) as 1 | 2 | 3 };
        } else {
          list.splice(idx, 1);
        }
        return { ...c, [kind]: list };
      }),
    }));
  };

  const setLevelValue = (
    sessional: 'cla1' | 'cla2' | 'finalExam',
    level: 'L1' | 'L2' | 'L3',
    raw: string
  ) => {
    const trimmed = raw.trim();
    const val = trimmed === '' ? null : Math.max(0, Math.min(100, Number(trimmed)));
    setForm((prev) => ({
      ...prev,
      assessmentDistribution: {
        ...prev.assessmentDistribution,
        [sessional]: {
          ...(prev.assessmentDistribution[sessional] ?? { L1: null, L2: null, L3: null }),
          [level]: Number.isNaN(val) ? null : val,
        },
      },
    }));
  };

  const handleSave = async () => {
    setSaveError(null);
    const trimmedCode = form.code.trim().toUpperCase();
    const trimmedName = form.name.trim();

    if (!trimmedCode || !trimmedName) {
      setSaveError('Subject Code and Subject Name are required.');
      setTab('details');
      return;
    }

    if (practicalCheck.isPractical || practicalCheck.isNonTheory) {
      setSaveError(
        `Practical subjects are excluded from Academic Curriculum (${practicalCheck.reason}). Enter a valid Theory subject only.`
      );
      setTab('details');
      return;
    }

    if (duplicateMatch) {
      setSaveError(
        `Duplicate Subject Code: ${trimmedCode} already exists for ${form.programme} · ${form.regulation} (${duplicateMatch.name}). Edit the existing record instead of creating a duplicate.`
      );
      setTab('details');
      return;
    }

    setSaving(true);
    try {
      const cleanedObjectives = (form.objectives ?? [])
        .map((s) => s.trim())
        .filter(Boolean);
      const cleanedBooks = (form.recommendedBooks ?? [])
        .map((s) => s.trim())
        .filter(Boolean);
      const cleanedRationale = (form.courseInfo?.rationale ?? [])
        .map((s) => s.trim())
        .filter(Boolean);

      const finalExamDist = form.assessmentDistribution.finalExam;
      const hasFinalExam =
        finalExamDist &&
        (finalExamDist.L1 != null || finalExamDist.L2 != null || finalExamDist.L3 != null);

      const cleaned: Subject = {
        ...form,
        programme: form.programme.trim() || 'B.Pharm',
        regulation: form.regulation.trim() || 'PCI 2026',
        code: trimmedCode,
        name: trimmedName,
        category: form.category.trim() || 'Discipline Core Courses',
        classification: 'Theory',
        academicYear: form.academicYear.trim() || '2026-2027',
        courseInfo: {
          lectureHours: form.courseInfo?.lectureHours ?? form.credits,
          tutorialHours: form.courseInfo?.tutorialHours ?? 0,
          practicalHours: 0,
          credits: form.credits,
          offeringDepartment: form.courseInfo?.offeringDepartment?.trim() || undefined,
          prerequisites: form.courseInfo?.prerequisites?.trim() || undefined,
          corequisites: form.courseInfo?.corequisites?.trim() || undefined,
          progressiveCourses: form.courseInfo?.progressiveCourses?.trim() || undefined,
          dataBookStandards: form.courseInfo?.dataBookStandards?.trim() || undefined,
          rationale: cleanedRationale.length > 0 ? cleanedRationale : undefined,
        },
        scope: form.scope?.trim() || undefined,
        objectives: cleanedObjectives.length > 0 ? cleanedObjectives : undefined,
        recommendedBooks: cleanedBooks.length > 0 ? cleanedBooks : undefined,
        units: form.units.filter((u) => u.unitNumber >= 1 && u.unitNumber <= 5),
        assessmentDistribution: {
          cla1: form.assessmentDistribution.cla1,
          cla2: form.assessmentDistribution.cla2,
          ...(hasFinalExam ? { finalExam: finalExamDist } : {}),
          ...(form.assessmentDistribution.note?.trim()
            ? { note: form.assessmentDistribution.note.trim() }
            : {}),
        },
        incompleteFields: computeIncompleteSubjectFields({ ...form, classification: 'Theory' }),
        updatedAt: new Date().toISOString(),
      };
      await onSave(cleaned);
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save subject.');
    } finally {
      setSaving(false);
    }
  };

  const cla1 = form.assessmentDistribution.cla1;
  const cla2 = form.assessmentDistribution.cla2;
  const finalExam = form.assessmentDistribution.finalExam ?? { L1: null, L2: null, L3: null };
  const cla1Total =
    cla1.L1 != null || cla1.L2 != null || cla1.L3 != null
      ? (cla1.L1 ?? 0) + (cla1.L2 ?? 0) + (cla1.L3 ?? 0)
      : null;
  const cla2Total =
    cla2.L1 != null || cla2.L2 != null || cla2.L3 != null
      ? (cla2.L1 ?? 0) + (cla2.L2 ?? 0) + (cla2.L3 ?? 0)
      : null;
  const finalExamTotal =
    finalExam.L1 != null || finalExam.L2 != null || finalExam.L3 != null
      ? (finalExam.L1 ?? 0) + (finalExam.L2 ?? 0) + (finalExam.L3 ?? 0)
      : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6">
      <div
        className="fixed inset-0 bg-[#172554]/25 backdrop-blur-md"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Edit Subject LOCF Details"
        className="relative z-10 glass-panel-strong rounded-3xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b hairline-divider flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-bold text-[#172554] truncate">
              {form.code ? `${form.code} — ${form.name || 'Untitled Course'}` : 'New Course'}
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              {form.programme || 'Programme'} · {form.regulation || 'Regulation'} · Year {form.year} ·
              Semester {form.semester} · {form.classification}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close editor"
            className="glass-btn rounded-xl p-2 text-[#64748B] hover:text-[#172554] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Incomplete fields notice (never fabricate missing LOCF values) */}
        {incompleteFields.length > 0 ? (
          <div className="px-6 py-2.5 bg-amber-50/85 border-b border-amber-200/70 flex items-start gap-2.5 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold">Incomplete LOCF fields ({incompleteFields.length}): </span>
              <span>{incompleteFields.join(' · ')}</span>
            </div>
          </div>
        ) : (
          <div className="px-6 py-2 bg-emerald-50/75 border-b border-emerald-200/70 flex items-center gap-2 text-xs text-emerald-800">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="font-medium">All required curriculum fields are populated.</span>
          </div>
        )}

        {saveError && (
          <div className="px-6 py-2.5 bg-rose-50/95 border-b border-rose-200 flex items-start gap-2.5 text-xs text-rose-900">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span className="font-medium">{saveError}</span>
          </div>
        )}

        {/* Section Tabs */}
        <div className="px-6 pt-3 pb-2 border-b hairline-divider flex items-center gap-1.5 overflow-x-auto">
          {[
            { id: 'details' as EditorTab, label: 'Course Info & Scope', icon: BookOpen },
            { id: 'units' as EditorTab, label: 'Units & Sessions (I–V)', icon: Layers },
            { id: 'clos' as EditorTab, label: `CLOs & PO/PSO (${form.clos.length})`, icon: Target },
            { id: 'assessment' as EditorTab, label: 'Books & Assessment', icon: Sliders },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-all cursor-pointer ${
                  active
                    ? 'bg-white text-[#3975E8] shadow-sm border border-white'
                    : 'text-[#64748B] hover:text-[#172554] hover:bg-white/50'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {tab === 'details' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">Programme</label>
                <input
                  type="text"
                  value={form.programme}
                  onChange={(e) => setForm((p) => ({ ...p, programme: e.target.value }))}
                  placeholder="e.g., B.Pharm"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">Regulation</label>
                <input
                  type="text"
                  value={form.regulation}
                  onChange={(e) => setForm((p) => ({ ...p, regulation: e.target.value }))}
                  placeholder="e.g., PCI 2026"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">Academic Year</label>
                <input
                  type="text"
                  value={form.academicYear}
                  onChange={(e) => setForm((p) => ({ ...p, academicYear: e.target.value }))}
                  placeholder="e.g., 2026-2027"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm font-mono-num"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">
                  Subject Code *
                </label>
                <input
                  type="text"
                  value={form.code}
                  onChange={(e) => setForm((p) => ({ ...p, code: e.target.value }))}
                  placeholder="Enter exact LOCF code"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm font-mono-num uppercase"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#172554] mb-1">
                  Subject Name *
                </label>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Enter exact subject title from LOCF"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">
                  Course Classification
                </label>
                <input
                  type="text"
                  value="Theory (Only Theory subjects permitted)"
                  disabled
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm opacity-80"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">
                  Credit Value (1–4) *
                </label>
                <select
                  value={form.credits}
                  onChange={(e) => setForm((p) => ({ ...p, credits: Number(e.target.value) }))}
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm tabular-nums"
                >
                  <option value={0}>Select credit value…</option>
                  <option value={1}>1 Credit (10 Marks / 6 Questions)</option>
                  <option value={2}>2 Credits (10 Marks / 6 Questions)</option>
                  <option value={3}>3 Credits (15 Marks / 7 Questions)</option>
                  <option value={4}>4 Credits (20 Marks / 9 Questions)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">
                  Course Category
                </label>
                <input
                  type="text"
                  value={form.category}
                  onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
                  placeholder="e.g., Discipline Core Courses, Elective"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">Semester *</label>
                <select
                  value={form.semester}
                  onChange={(e) => handleSemesterChange(Number(e.target.value))}
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm tabular-nums"
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
                    <option key={s} value={s}>
                      Semester {s} (Year {Math.ceil(s / 2)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">Academic Year Level</label>
                <input
                  type="text"
                  value={`Year ${form.year}`}
                  disabled
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm opacity-70"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">
                  Offering Department
                </label>
                <input
                  type="text"
                  value={form.courseInfo?.offeringDepartment ?? ''}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      courseInfo: { ...p.courseInfo, offeringDepartment: e.target.value },
                    }))
                  }
                  placeholder="e.g., Pharmaceutics, Pharmacology"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">
                  L / T Hours (per week)
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min={0}
                    max={10}
                    value={form.courseInfo?.lectureHours ?? ''}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        courseInfo: {
                          ...p.courseInfo,
                          lectureHours: e.target.value === '' ? null : Number(e.target.value),
                        },
                      }))
                    }
                    placeholder="L"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm tabular-nums"
                  />
                  <input
                    type="number"
                    min={0}
                    max={10}
                    value={form.courseInfo?.tutorialHours ?? ''}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        courseInfo: {
                          ...p.courseInfo,
                          tutorialHours: e.target.value === '' ? null : Number(e.target.value),
                        },
                      }))
                    }
                    placeholder="T"
                    className="glass-input w-full rounded-xl px-3 py-2 text-sm tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">
                  Pre-requisite Courses
                </label>
                <input
                  type="text"
                  value={form.courseInfo?.prerequisites ?? ''}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      courseInfo: { ...p.courseInfo, prerequisites: e.target.value },
                    }))
                  }
                  placeholder="Nil or course codes"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172554] mb-1">
                  Co-requisite / Progressive Courses
                </label>
                <input
                  type="text"
                  value={form.courseInfo?.corequisites ?? ''}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      courseInfo: { ...p.courseInfo, corequisites: e.target.value },
                    }))
                  }
                  placeholder="Nil or course codes"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div className="sm:col-span-2 lg:col-span-3">
                <label className="block text-xs font-semibold text-[#172554] mb-1">
                  Scope (if specified in LOCF)
                </label>
                <textarea
                  rows={3}
                  value={form.scope ?? ''}
                  onChange={(e) => setForm((p) => ({ ...p, scope: e.target.value }))}
                  placeholder="Leave blank if the LOCF document does not define a separate Scope section."
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div className="sm:col-span-2 lg:col-span-3 grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#172554] mb-1">
                    Course Learning Rationale (CLR — one per line)
                  </label>
                  <textarea
                    rows={4}
                    value={(form.courseInfo?.rationale ?? []).join('\n')}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        courseInfo: {
                          ...p.courseInfo,
                          rationale: e.target.value.split('\n'),
                        },
                      }))
                    }
                    placeholder="CLR-1: ..."
                    className="glass-input w-full rounded-xl px-3.5 py-2 text-xs leading-relaxed"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#172554] mb-1">
                    Course Objectives (one per line)
                  </label>
                  <textarea
                    rows={4}
                    value={(form.objectives ?? []).join('\n')}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        objectives: e.target.value.split('\n'),
                      }))
                    }
                    placeholder="Enter verbatim course objectives if present in LOCF..."
                    className="glass-input w-full rounded-xl px-3.5 py-2 text-xs leading-relaxed"
                  />
                </div>
              </div>
              {duplicateMatch && (
                <div className="sm:col-span-2 lg:col-span-3 rounded-2xl p-3.5 bg-rose-50/90 border border-rose-200 text-xs text-rose-900">
                  Duplicate Subject Code detected: <strong>{duplicateMatch.code}</strong> already exists under{' '}
                  <strong>
                    {duplicateMatch.programme} · {duplicateMatch.regulation}
                  </strong>{' '}
                  ({duplicateMatch.name}).
                </div>
              )}
            </div>
          )}

          {tab === 'units' && (
            <div className="space-y-4">
              <p className="text-xs text-[#64748B]">
                CLA-1 (Sessional I) covers complete Units I, II, and III. CLA-2 (Sessional II) covers
                complete Units IV and V. Unit III is never split between sessionals.
              </p>
              {form.units.map((unit) => (
                <div
                  key={unit.unitNumber}
                  className="glass-subsurface rounded-2xl p-4 space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                    <span className="text-xs font-bold text-[#3975E8] whitespace-nowrap shrink-0 w-24">
                      {unitLabel(unit.unitNumber)} · {unit.unitNumber <= 3 ? 'CLA-1' : 'CLA-2'}
                    </span>
                    <input
                      type="text"
                      value={unit.title}
                      onChange={(e) => updateUnit(unit.unitNumber, { title: e.target.value })}
                      placeholder={`Enter ${unitLabel(unit.unitNumber)} heading / title`}
                      className="glass-input flex-1 rounded-xl px-3 py-1.5 text-sm"
                    />
                    <input
                      type="number"
                      min={0}
                      max={60}
                      value={unit.hours ?? ''}
                      onChange={(e) =>
                        updateUnit(unit.unitNumber, {
                          hours: e.target.value ? Number(e.target.value) : undefined,
                        })
                      }
                      placeholder="Hrs"
                      className="glass-input w-20 rounded-xl px-2.5 py-1.5 text-sm tabular-nums"
                    />
                  </div>

                  {/* Topic list */}
                  <div className="space-y-2 pl-0 sm:pl-2">
                    {unit.topics.length === 0 ? (
                      <p className="text-xs text-[#64748B] italic">No topics entered for this unit.</p>
                    ) : (
                      unit.topics.map((topic) => (
                        <div
                          key={topic.id}
                          className="bg-white/70 rounded-xl px-3 py-2 border border-white/90 space-y-1.5"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                            <div className="flex-1 min-w-0 space-y-1">
                              <p className="text-xs font-semibold text-[#172554]">{topic.title}</p>
                              {form.clos.length > 0 && (
                                <div className="flex flex-wrap items-center gap-2">
                                  <label className="text-[10px] font-medium text-[#64748B]">
                                    Verified CLO Link (Optional):
                                  </label>
                                  <select
                                    value={topic.verifiedCloId ?? ''}
                                    onChange={(e) =>
                                      updateTopic(unit.unitNumber, topic.id, {
                                        verifiedCloId: e.target.value || undefined,
                                      })
                                    }
                                    className="glass-input rounded-lg px-2 py-0.5 text-[11px] font-medium"
                                  >
                                    <option value="">Independent (not pre-mapped)</option>
                                    {form.clos.map((c) => (
                                      <option key={c.id} value={c.id}>
                                        {c.code}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => removeTopic(unit.unitNumber, topic.id)}
                              aria-label="Remove syllabus session"
                              className="text-[#64748B] hover:text-red-600 p-0.5 cursor-pointer self-end sm:self-start"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          {topic.subtopics.length > 0 && (
                            <div className="flex flex-wrap gap-x-2 gap-y-1 text-[11px] text-[#64748B]">
                              {topic.subtopics.map((st, idx) => (
                                <span key={`${topic.id}_${idx}`} className="inline-flex items-center gap-1">
                                  <span>{st}</span>
                                  <button
                                    type="button"
                                    onClick={() => removeSubtopic(unit.unitNumber, topic.id, idx)}
                                    className="hover:text-red-600 cursor-pointer"
                                    aria-label={`Remove subtopic ${st}`}
                                  >
                                    ×
                                  </button>
                                  {idx < topic.subtopics.length - 1 && (
                                    <span aria-hidden="true">·</span>
                                  )}
                                </span>
                              ))}
                            </div>
                          )}
                          <div className="flex items-center gap-1.5 pt-0.5">
                            <input
                              type="text"
                              value={newSubtopicText[topic.id] ?? ''}
                              onChange={(e) =>
                                setNewSubtopicText((p) => ({ ...p, [topic.id]: e.target.value }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  addSubtopics(unit.unitNumber, topic.id);
                                }
                              }}
                              placeholder="Add subtopics (comma-separated)…"
                              className="glass-input flex-1 rounded-lg px-2.5 py-1 text-[11px]"
                            />
                            <button
                              type="button"
                              onClick={() => addSubtopics(unit.unitNumber, topic.id)}
                              className="glass-btn rounded-lg px-2 py-1 text-[11px] font-medium cursor-pointer"
                            >
                              + Subtopic
                            </button>
                          </div>
                        </div>
                      ))
                    )}

                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={newTopicText[unit.unitNumber] ?? ''}
                        onChange={(e) =>
                          setNewTopicText((p) => ({ ...p, [unit.unitNumber]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addTopic(unit.unitNumber);
                          }
                        }}
                        placeholder={`Add topic to ${unitLabel(unit.unitNumber)}…`}
                        className="glass-input flex-1 rounded-xl px-3 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => addTopic(unit.unitNumber)}
                        className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold flex items-center gap-1 whitespace-nowrap cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Topic
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === 'clos' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <p className="text-xs text-[#64748B]">
                  Click any PO or PSO cell to cycle correlation strength: blank → 1 (Low) → 2
                  (Moderate) → 3 (High) → blank. Faculty automatically inherit these mappings when
                  selecting a CLO.
                </p>
                <button
                  type="button"
                  onClick={addClo}
                  className="glass-btn-primary rounded-xl px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add CLO
                </button>
              </div>

              {form.clos.length === 0 ? (
                <div className="glass-subsurface rounded-2xl p-8 text-center">
                  <p className="text-sm font-semibold text-[#172554]">No CLOs added yet</p>
                  <p className="text-xs text-[#64748B] mt-1">
                    Add Course Learning Outcomes from the curriculum to enable automatic PO/PSO
                    derivation in the Question Bank and Paper Builder.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {form.clos.map((clo) => (
                    <div key={clo.id} className="glass-subsurface rounded-2xl p-4 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-start">
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                            Code
                          </label>
                          <input
                            type="text"
                            value={clo.code}
                            onChange={(e) =>
                              updateClo(clo.id, { code: e.target.value.toUpperCase() })
                            }
                            className="glass-input w-full rounded-xl px-2.5 py-1.5 text-xs font-mono-num font-semibold"
                          />
                        </div>
                        <div className="sm:col-span-9">
                          <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                            CLO Statement
                          </label>
                          <input
                            type="text"
                            value={clo.statement}
                            onChange={(e) => updateClo(clo.id, { statement: e.target.value })}
                            placeholder="Enter exact Course Learning Outcome statement"
                            className="glass-input w-full rounded-xl px-3 py-1.5 text-xs"
                          />
                        </div>
                        <div className="sm:col-span-1 flex justify-end pt-5">
                          <button
                            type="button"
                            onClick={() => removeClo(clo.id)}
                            aria-label={`Delete ${clo.code}`}
                            className="p-1.5 rounded-lg text-[#64748B] hover:text-red-600 hover:bg-white/70 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div className="col-span-2 sm:col-span-1">
                          <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                            Depth of Attainment
                          </label>
                          <input
                            type="text"
                            value={clo.depthOfAttainment}
                            onChange={(e) =>
                              updateClo(clo.id, { depthOfAttainment: e.target.value })
                            }
                            placeholder="e.g., K (C), KH (D)"
                            className="glass-input w-full rounded-xl px-2.5 py-1.5 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                            Level (L)
                          </label>
                          <input
                            type="text"
                            value={clo.cloLevel ?? ''}
                            onChange={(e) =>
                              updateClo(clo.id, { cloLevel: e.target.value.toUpperCase() })
                            }
                            placeholder="e.g., L2"
                            className="glass-input w-full rounded-xl px-2.5 py-1.5 text-xs font-mono-num"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                            EP (%)
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={clo.expectedProficiency ?? ''}
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              updateClo(clo.id, {
                                expectedProficiency:
                                  raw === '' ? null : Math.max(0, Math.min(100, Number(raw))),
                              });
                            }}
                            placeholder="e.g., 60"
                            className="glass-input w-full rounded-xl px-2.5 py-1.5 text-xs font-mono-num"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-[#64748B] mb-1">
                            EA (%)
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={clo.expectedAttainment ?? ''}
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              updateClo(clo.id, {
                                expectedAttainment:
                                  raw === '' ? null : Math.max(0, Math.min(100, Number(raw))),
                              });
                            }}
                            placeholder="e.g., 60"
                            className="glass-input w-full rounded-xl px-2.5 py-1.5 text-xs font-mono-num"
                          />
                        </div>
                      </div>

                      {/* PO / PSO Correlation Selector Matrix */}
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-1">
                        <div className="lg:col-span-9">
                          <p className="text-[11px] font-semibold text-[#64748B] mb-1.5">
                            PO Mapping (Correlation 1–3)
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {PO_CODES.map((code) => {
                              const found = clo.poMappings.find((m) => m.code === code);
                              return (
                                <button
                                  key={code}
                                  type="button"
                                  onClick={() => cycleCorrelation(clo.id, 'poMappings', code)}
                                  className={`px-2 py-1 rounded-lg text-[11px] font-mono-num border transition-colors cursor-pointer ${
                                    found
                                      ? 'bg-[#3975E8] text-white border-[#3975E8] font-semibold'
                                      : 'bg-white/70 text-[#64748B] border-white hover:border-[#3975E8]/40'
                                  }`}
                                >
                                  {code}
                                  {found ? `:${found.value}` : ''}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                        <div className="lg:col-span-3">
                          <p className="text-[11px] font-semibold text-[#64748B] mb-1.5">
                            PSO Mapping (1–3)
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {PSO_CODES.map((code) => {
                              const found = clo.psoMappings.find((m) => m.code === code);
                              return (
                                <button
                                  key={code}
                                  type="button"
                                  onClick={() => cycleCorrelation(clo.id, 'psoMappings', code)}
                                  className={`px-2 py-1 rounded-lg text-[11px] font-mono-num border transition-colors cursor-pointer ${
                                    found
                                      ? 'bg-[#7657E8] text-white border-[#7657E8] font-semibold'
                                      : 'bg-white/70 text-[#64748B] border-white hover:border-[#7657E8]/40'
                                  }`}
                                >
                                  {code}
                                  {found ? `:${found.value}` : ''}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'assessment' && (
            <div className="space-y-4">
              <p className="text-xs text-[#64748B]">
                Enter the subject-specific grouped LOCF assessment-level percentages independently
                for CLA-1 and CLA-2 as specified in the uploaded curriculum. Each sessional should
                total 100%. Do not apply a generic distribution unless stated in the curriculum.
              </p>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[
                  {
                    key: 'cla1' as const,
                    title: 'CLA-1 — Sessional I (Units I–III)',
                    data: cla1,
                    total: cla1Total,
                  },
                  {
                    key: 'cla2' as const,
                    title: 'CLA-2 — Sessional II (Units IV–V)',
                    data: cla2,
                    total: cla2Total,
                  },
                  {
                    key: 'finalExam' as const,
                    title: 'Final Exam — End Semester (Units I–V)',
                    data: finalExam,
                    total: finalExamTotal,
                  },
                ].map((block) => (
                  <div key={block.key} className="glass-subsurface rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-bold text-[#172554]">{block.title}</h3>
                      <span
                        className={`text-xs font-mono-num font-semibold ${
                          block.total === 100
                            ? 'text-emerald-700'
                            : block.total === null
                            ? 'text-[#64748B]'
                            : 'text-amber-700'
                        }`}
                      >
                        {block.total === null ? 'Not set' : `${block.total}%`}
                      </span>
                    </div>

                    {(['L1', 'L2', 'L3'] as const).map((lvl) => (
                      <div key={lvl} className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#172554]">
                            {lvl} — {ASSESSMENT_LEVELS[lvl].shortLabel}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={block.data[lvl] ?? ''}
                            onChange={(e) => setLevelValue(block.key, lvl, e.target.value)}
                            placeholder="—"
                            className="glass-input w-16 rounded-xl px-2 py-1.5 text-xs text-right font-mono-num"
                          />
                          <span className="text-xs text-[#64748B]">%</span>
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>

              <div className="glass-subsurface rounded-2xl p-4 space-y-2">
                <label className="block text-xs font-bold text-[#172554]">
                  Assessment Pattern Summary / Notes
                </label>
                <input
                  type="text"
                  value={form.assessmentDistribution.note ?? ''}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      assessmentDistribution: {
                        ...p.assessmentDistribution,
                        note: e.target.value,
                      },
                    }))
                  }
                  placeholder="e.g., CLA-1 (20% · Units I–III), CLA-2 (20% · Units IV–V), Final Exam (60% · Units I–V)"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-xs"
                />
              </div>

              <div className="glass-subsurface rounded-2xl p-4 space-y-2">
                <label className="block text-xs font-bold text-[#172554]">
                  Recommended Books &amp; References (one book per line)
                </label>
                <textarea
                  rows={6}
                  value={(form.recommendedBooks ?? []).join('\n')}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      recommendedBooks: e.target.value.split('\n'),
                    }))
                  }
                  placeholder="Enter official LOCF recommended textbooks and reference books, one per line..."
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-xs leading-relaxed"
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t hairline-divider flex items-center justify-between gap-3">
          <span className="text-xs text-[#64748B]">
            Theory subject · {form.published ? 'Active in Academic Curriculum' : 'Pending confirmation'}
          </span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || Boolean(duplicateMatch) || practicalCheck.isPractical || practicalCheck.isNonTheory}
              className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving…' : saveLabel || 'Save Theory Subject'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
