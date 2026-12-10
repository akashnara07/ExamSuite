import type {
  AcademicBlueprintSummary,
  AssessmentLevel,
  AvailabilityStatus,
  CLODefinition,
  CombinationCheckResult,
  CreditSessionalBlueprint,
  CreditTier,
  DraftPaper,
  ExamSection,
  InstitutionalSettings,
  LevelDistributionComparison,
  McqOption,
  McqOptionKey,
  PaperSlotContent,
  PaperSubpartContent,
  PaperValidationResult,
  QuestionFormat,
  QuestionRecord,
  QuestionType,
  SessionalType,
  Subject,
  SyllabusTopic,
  UnitNumber,
} from '../types/exam';

/**
 * Genuine B.Pharm PCI 2026 Examination System Rules.
 * These are statutory/LOCF rules—NOT mock academic records.
 */

export const PROGRAMME_NAME = 'B.Pharm' as const;
export const REGULATION_NAME = 'PCI 2026' as const;

export const ASSESSMENT_WEIGHTAGES = [
  { key: 'CLA-1', label: 'CLA-1 (Sessional I)', weightage: 20, coverage: 'Units I, II & III (Complete)' },
  { key: 'CLA-2', label: 'CLA-2 (Sessional II)', weightage: 20, coverage: 'Units IV & V (Complete)' },
  { key: 'ESE', label: 'End-Semester Examination', weightage: 60, coverage: 'Units I–V (Complete)' },
] as const;

export const COMBINED_CLA_WEIGHTAGE = 40;

export const ASSESSMENT_LEVELS: Record<
  AssessmentLevel,
  { code: AssessmentLevel; label: string; shortLabel: string; bloomsEquivalent: string }
> = {
  L1: {
    code: 'L1',
    label: 'Remember / Understand',
    shortLabel: 'Remember / Understand',
    bloomsEquivalent: 'Grouped LOCF Level 1 (replaces K1 & K2)',
  },
  L2: {
    code: 'L2',
    label: 'Apply / Analyze',
    shortLabel: 'Apply / Analyze',
    bloomsEquivalent: 'Grouped LOCF Level 2 (replaces K3 & K4)',
  },
  L3: {
    code: 'L3',
    label: 'Evaluate / Create',
    shortLabel: 'Evaluate / Create',
    bloomsEquivalent: 'Grouped LOCF Level 3 (replaces K5 & K6)',
  },
};

export const QUESTION_TYPES: QuestionType[] = [
  'Very Short Answer',
  'Define / Concept',
  'Short Answer',
  'Short Essay',
  'Long Essay',
  'Application / Case',
  'Diagram / Mechanism',
  'Problem Solving',
];

export const ROMAN_UNITS: Record<UnitNumber, string> = {
  1: 'I',
  2: 'II',
  3: 'III',
  4: 'IV',
  5: 'V',
};

export function unitLabel(u: UnitNumber): string {
  return `Unit ${ROMAN_UNITS[u]}`;
}

export const ROMAN_NUMERALS: Record<number, string> = {
  1: 'I',
  2: 'II',
  3: 'III',
  4: 'IV',
  5: 'V',
  6: 'VI',
  7: 'VII',
  8: 'VIII',
};

export function toRomanNumeral(n: number): string {
  return ROMAN_NUMERALS[n] ?? String(n);
}

export function getCreditTier(credits: number): CreditTier {
  if (credits <= 2) return '1-2';
  if (credits === 3) return '3';
  return '4';
}

export function getApplicableUnits(sessional: SessionalType): UnitNumber[] {
  // LOCF-based coverage: Unit III is NOT divided across sessionals
  if (sessional === 'CLA-1') return [1, 2, 3];
  if (sessional === 'CLA-2') return [4, 5];
  return [1, 2, 3, 4, 5];
}

export function getSessionalLabel(sessional: SessionalType): string {
  if (sessional === 'CLA-1') return 'Sessional I (CLA-1)';
  if (sessional === 'CLA-2') return 'Sessional II (CLA-2)';
  return 'Sessional III (CLA-3)';
}

export function getSessionalTabTitle(sessional: SessionalType): string {
  if (sessional === 'CLA-1') return 'CLA-1 – Sessional I';
  if (sessional === 'CLA-2') return 'CLA-2 – Sessional II';
  return 'CLA-3 – Sessional III';
}

/**
 * Dynamically determines applicable examination cycles (sessionals) from programme/regulation
 * configuration without hardcoding a single programme.
 * - Pharm.D programmes support CLA-1, CLA-2, and CLA-3.
 * - B.Pharm, M.Pharm, and standard two-sessional programmes use CLA-1 and CLA-2.
 * - Existing historical submission sessionals for the context are always preserved if present.
 */
export function getApplicableSessionalsForProgramme(
  programme?: string | null,
  _regulation?: string | null,
  observedProgrammes?: string[],
  observedSessionals?: SessionalType[]
): SessionalType[] {
  const isPharmD = (val?: string | null) =>
    Boolean(val && /\bpharm\.?\s*d\b/i.test(val.trim()));

  const hasHistoricalCla3 = Boolean(observedSessionals?.includes('CLA-3'));

  if (programme && programme !== 'ALL') {
    if (isPharmD(programme) || hasHistoricalCla3) {
      return ['CLA-1', 'CLA-2', 'CLA-3'];
    }
    return ['CLA-1', 'CLA-2'];
  }

  // When viewing across all programmes, only include CLA-3 if a Pharm.D programme or CLA-3 record exists
  const anyPharmDConfigured = Boolean(observedProgrammes?.some((p) => isPharmD(p)));
  if (anyPharmDConfigured || hasHistoricalCla3) {
    return ['CLA-1', 'CLA-2', 'CLA-3'];
  }
  return ['CLA-1', 'CLA-2'];
}

export const DEFAULT_SETTINGS: InstitutionalSettings = {
  id: 'default',
  institutionName: 'SRM COLLEGE OF PHARMACY',
  universityName: 'SRM INSTITUTE OF SCIENCE AND TECHNOLOGY',
  campusLocation: 'Kattankulathur – 603 203, Chengalpattu District, Tamil Nadu',
  departmentHeader: 'INTERNAL SESSIONAL EXAMINATION',
  defaultAcademicYear: '2026-2027',
  sessionalCommitteeTitle: 'Sessional Examination Committee',
  defaultDurations: {
    '1-2': '45 Minutes',
    '3': '1 Hour',
    '4': '1 Hour 15 Minutes',
  },
  srmLogoDataUrl: null,
  collegeLogoDataUrl: null,
  footerLeftText: 'SRM College of Pharmacy · SRMIST',
  footerRightText: 'Confidential — Internal Sessional Assessment',
  levelDeviationTolerancePercent: 5,
  updatedAt: new Date(0).toISOString(),
};

/**
 * Complete authoritative B.Pharm PCI 2026 Question-Wise Blueprints (Sections 9, 10, 11).
 */
export const PCI_2026_BLUEPRINTS: Record<
  `${CreditTier}_${'CLA-1' | 'CLA-2'}`,
  CreditSessionalBlueprint
> = {
  '1-2_CLA-1': {
    creditTier: '1-2',
    sessional: 'CLA-1',
    maxMarks: 10,
    totalDisplayedQuestions: 6,
    applicableUnits: [1, 2, 3],
    unitRequiredMarks: { 1: 3, 2: 3, 3: 4 },
    sections: [
      {
        section: 'A',
        title: 'SECTION – A',
        instruction: 'Answer ALL questions. (2 × 1 = 2 Marks)',
        totalSectionMarks: 2,
        displayCount: 2,
        answerCount: 2,
        patternLabel: '2 × 1 = 2 (Compulsory)',
      },
      {
        section: 'B',
        title: 'SECTION – B',
        instruction: 'Answer ANY ONE question. (1 × 3 = 3 Marks)',
        totalSectionMarks: 3,
        displayCount: 2,
        answerCount: 1,
        patternLabel: 'Answer 1 of 2 (1 × 3 = 3)',
      },
      {
        section: 'C',
        title: 'SECTION – C',
        instruction: 'Answer ANY ONE question. (1 × 5 = 5 Marks)',
        totalSectionMarks: 5,
        displayCount: 2,
        answerCount: 1,
        patternLabel: 'Answer 1 of 2 (1 × 5 = 5)',
      },
    ],
    slots: [
      {
        slotId: 'Q1',
        questionNumber: 1,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 3, marks: 1 }],
        unitSummaryLabel: 'Unit III (1)',
      },
      {
        slotId: 'Q2',
        questionNumber: 2,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 3, marks: 1 }],
        unitSummaryLabel: 'Unit III (1)',
      },
      {
        slotId: 'Q3',
        questionNumber: 3,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-1of2',
        subparts: [{ label: '', unitNumber: 1, marks: 3 }],
        unitSummaryLabel: 'Unit I (3)',
      },
      {
        slotId: 'Q4',
        questionNumber: 4,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-1of2',
        subparts: [{ label: '', unitNumber: 2, marks: 3 }],
        unitSummaryLabel: 'Unit II (3)',
      },
      {
        slotId: 'Q5',
        questionNumber: 5,
        section: 'C',
        marks: 5,
        compulsory: false,
        choiceGroup: 'C-1of2',
        subparts: [
          { label: 'a', unitNumber: 2, marks: 3 },
          { label: 'b', unitNumber: 3, marks: 2 },
        ],
        unitSummaryLabel: 'Unit II (3) + Unit III (2)',
      },
      {
        slotId: 'Q6',
        questionNumber: 6,
        section: 'C',
        marks: 5,
        compulsory: false,
        choiceGroup: 'C-1of2',
        subparts: [
          { label: 'a', unitNumber: 1, marks: 3 },
          { label: 'b', unitNumber: 3, marks: 2 },
        ],
        unitSummaryLabel: 'Unit I (3) + Unit III (2)',
      },
    ],
    validCombinations: [
      { id: 'c1', label: 'Q1 + Q2 + Q3 + Q5', slotIds: ['Q1', 'Q2', 'Q3', 'Q5'] },
      { id: 'c2', label: 'Q1 + Q2 + Q4 + Q6', slotIds: ['Q1', 'Q2', 'Q4', 'Q6'] },
      { id: 'x1', label: 'Q1 + Q2 + Q3 + Q6 (Cross-pair)', slotIds: ['Q1', 'Q2', 'Q3', 'Q6'], isCrossPairNote: true },
      { id: 'x2', label: 'Q1 + Q2 + Q4 + Q5 (Cross-pair)', slotIds: ['Q1', 'Q2', 'Q4', 'Q5'], isCrossPairNote: true },
    ],
    choiceRulesSummary: [
      'Section A: Q1 + Q2 compulsory.',
      'Section B: Answer Q3 or Q4.',
      'Section C: Answer Q5 or Q6.',
      'Prescribed balanced combinations: (Q3 with Q5) and (Q4 with Q6) both yield Unit I = 3, Unit II = 3, Unit III = 4.',
    ],
    pairingNote:
      'Per B.Pharm PCI 2026 Section 11 blueprint, paired paths (Q3 + Q5) and (Q4 + Q6) strictly balance Units I (3), II (3), and III (4). Cross-pairs are shown separately for transparency.',
  },

  '1-2_CLA-2': {
    creditTier: '1-2',
    sessional: 'CLA-2',
    maxMarks: 10,
    totalDisplayedQuestions: 6,
    applicableUnits: [4, 5],
    unitRequiredMarks: { 4: 5, 5: 5 },
    sections: [
      {
        section: 'A',
        title: 'SECTION – A',
        instruction: 'Answer ALL questions. (2 × 1 = 2 Marks)',
        totalSectionMarks: 2,
        displayCount: 2,
        answerCount: 2,
        patternLabel: '2 × 1 = 2 (Compulsory)',
      },
      {
        section: 'B',
        title: 'SECTION – B',
        instruction: 'Answer ANY ONE question. (1 × 3 = 3 Marks)',
        totalSectionMarks: 3,
        displayCount: 2,
        answerCount: 1,
        patternLabel: 'Answer 1 of 2 (1 × 3 = 3)',
      },
      {
        section: 'C',
        title: 'SECTION – C',
        instruction: 'Answer ANY ONE question. (1 × 5 = 5 Marks)',
        totalSectionMarks: 5,
        displayCount: 2,
        answerCount: 1,
        patternLabel: 'Answer 1 of 2 (1 × 5 = 5)',
      },
    ],
    slots: [
      {
        slotId: 'Q1',
        questionNumber: 1,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 4, marks: 1 }],
        unitSummaryLabel: 'Unit IV (1)',
      },
      {
        slotId: 'Q2',
        questionNumber: 2,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 5, marks: 1 }],
        unitSummaryLabel: 'Unit V (1)',
      },
      {
        slotId: 'Q3',
        questionNumber: 3,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-1of2',
        subparts: [{ label: '', unitNumber: 4, marks: 3 }],
        unitSummaryLabel: 'Unit IV (3)',
      },
      {
        slotId: 'Q4',
        questionNumber: 4,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-1of2',
        subparts: [{ label: '', unitNumber: 5, marks: 3 }],
        unitSummaryLabel: 'Unit V (3)',
      },
      {
        slotId: 'Q5',
        questionNumber: 5,
        section: 'C',
        marks: 5,
        compulsory: false,
        choiceGroup: 'C-1of2',
        subparts: [
          { label: 'a', unitNumber: 4, marks: 1 },
          { label: 'b', unitNumber: 5, marks: 4 },
        ],
        unitSummaryLabel: 'Unit IV (1) + Unit V (4)',
      },
      {
        slotId: 'Q6',
        questionNumber: 6,
        section: 'C',
        marks: 5,
        compulsory: false,
        choiceGroup: 'C-1of2',
        subparts: [
          { label: 'a', unitNumber: 4, marks: 4 },
          { label: 'b', unitNumber: 5, marks: 1 },
        ],
        unitSummaryLabel: 'Unit IV (4) + Unit V (1)',
      },
    ],
    validCombinations: [
      { id: 'c1', label: 'Q1 + Q2 + Q3 + Q5', slotIds: ['Q1', 'Q2', 'Q3', 'Q5'] },
      { id: 'c2', label: 'Q1 + Q2 + Q4 + Q6', slotIds: ['Q1', 'Q2', 'Q4', 'Q6'] },
      { id: 'x1', label: 'Q1 + Q2 + Q3 + Q6 (Cross-pair)', slotIds: ['Q1', 'Q2', 'Q3', 'Q6'], isCrossPairNote: true },
      { id: 'x2', label: 'Q1 + Q2 + Q4 + Q5 (Cross-pair)', slotIds: ['Q1', 'Q2', 'Q4', 'Q5'], isCrossPairNote: true },
    ],
    choiceRulesSummary: [
      'Section A: Q1 + Q2 compulsory.',
      'Section B: Answer Q3 or Q4.',
      'Section C: Answer Q5 or Q6.',
      'Prescribed balanced combinations: (Q3 with Q5) and (Q4 with Q6) both yield Unit IV = 5, Unit V = 5.',
    ],
    pairingNote:
      'Per B.Pharm PCI 2026 Section 11 blueprint, paired paths (Q3 + Q5) and (Q4 + Q6) strictly balance Units IV (5) and V (5). Cross-pairs are shown separately for transparency.',
  },

  '3_CLA-1': {
    creditTier: '3',
    sessional: 'CLA-1',
    maxMarks: 15,
    totalDisplayedQuestions: 7,
    applicableUnits: [1, 2, 3],
    unitRequiredMarks: { 1: 5, 2: 5, 3: 5 },
    sections: [
      {
        section: 'A',
        title: 'SECTION – A',
        instruction: 'Answer ALL questions. (2 × 1 = 2 Marks)',
        totalSectionMarks: 2,
        displayCount: 2,
        answerCount: 2,
        patternLabel: '2 × 1 = 2 (Compulsory)',
      },
      {
        section: 'B',
        title: 'SECTION – B',
        instruction: 'Q3 is compulsory. Answer EITHER Q4 OR Q5. (2 × 3 = 6 Marks)',
        totalSectionMarks: 6,
        displayCount: 3,
        answerCount: 2,
        patternLabel: 'Q3 compulsory + 1 of Q4/Q5 (6)',
      },
      {
        section: 'C',
        title: 'SECTION – C',
        instruction: 'Answer ANY ONE question. (1 × 7 = 7 Marks)',
        totalSectionMarks: 7,
        displayCount: 2,
        answerCount: 1,
        patternLabel: 'Answer 1 of Q6/Q7 (7)',
      },
    ],
    slots: [
      {
        slotId: 'Q1',
        questionNumber: 1,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 1, marks: 1 }],
        unitSummaryLabel: 'Unit I (1)',
      },
      {
        slotId: 'Q2',
        questionNumber: 2,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 2, marks: 1 }],
        unitSummaryLabel: 'Unit II (1)',
      },
      {
        slotId: 'Q3',
        questionNumber: 3,
        section: 'B',
        marks: 3,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 1, marks: 3 }],
        unitSummaryLabel: 'Unit I (3) · Compulsory',
      },
      {
        slotId: 'Q4',
        questionNumber: 4,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-opt',
        subparts: [
          { label: 'a', unitNumber: 1, marks: 1 },
          { label: 'b', unitNumber: 2, marks: 2 },
        ],
        unitSummaryLabel: 'Unit I (1) + Unit II (2)',
      },
      {
        slotId: 'Q5',
        questionNumber: 5,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-opt',
        subparts: [
          { label: 'a', unitNumber: 1, marks: 1 },
          { label: 'b', unitNumber: 2, marks: 2 },
        ],
        unitSummaryLabel: 'Unit I (1) + Unit II (2)',
      },
      {
        slotId: 'Q6',
        questionNumber: 6,
        section: 'C',
        marks: 7,
        compulsory: false,
        choiceGroup: 'C-opt',
        subparts: [
          { label: 'a', unitNumber: 2, marks: 2 },
          { label: 'b', unitNumber: 3, marks: 5 },
        ],
        unitSummaryLabel: 'Unit II (2) + Unit III (5)',
      },
      {
        slotId: 'Q7',
        questionNumber: 7,
        section: 'C',
        marks: 7,
        compulsory: false,
        choiceGroup: 'C-opt',
        subparts: [
          { label: 'a', unitNumber: 2, marks: 2 },
          { label: 'b', unitNumber: 3, marks: 5 },
        ],
        unitSummaryLabel: 'Unit II (2) + Unit III (5)',
      },
    ],
    validCombinations: [
      { id: 'c1', label: 'Q1 + Q2 + Q3 + Q4 + Q6', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q6'] },
      { id: 'c2', label: 'Q1 + Q2 + Q3 + Q4 + Q7', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q7'] },
      { id: 'c3', label: 'Q1 + Q2 + Q3 + Q5 + Q6', slotIds: ['Q1', 'Q2', 'Q3', 'Q5', 'Q6'] },
      { id: 'c4', label: 'Q1 + Q2 + Q3 + Q5 + Q7', slotIds: ['Q1', 'Q2', 'Q3', 'Q5', 'Q7'] },
    ],
    choiceRulesSummary: [
      'Q1, Q2, and Q3 are compulsory.',
      'Section B choice: Answer Q4 or Q5.',
      'Section C choice: Answer Q6 or Q7.',
      'All 4 possible student answer combinations yield 5 marks per unit (Unit I = 5, Unit II = 5, Unit III = 5).',
    ],
  },

  '3_CLA-2': {
    creditTier: '3',
    sessional: 'CLA-2',
    maxMarks: 15,
    totalDisplayedQuestions: 7,
    applicableUnits: [4, 5],
    unitRequiredMarks: { 4: 7, 5: 8 },
    sections: [
      {
        section: 'A',
        title: 'SECTION – A',
        instruction: 'Answer ALL questions. (2 × 1 = 2 Marks)',
        totalSectionMarks: 2,
        displayCount: 2,
        answerCount: 2,
        patternLabel: '2 × 1 = 2 (Compulsory)',
      },
      {
        section: 'B',
        title: 'SECTION – B',
        instruction: 'Q3 is compulsory. Answer EITHER Q4 OR Q5. (2 × 3 = 6 Marks)',
        totalSectionMarks: 6,
        displayCount: 3,
        answerCount: 2,
        patternLabel: 'Q3 compulsory + 1 of Q4/Q5 (6)',
      },
      {
        section: 'C',
        title: 'SECTION – C',
        instruction: 'Answer ANY ONE question. (1 × 7 = 7 Marks)',
        totalSectionMarks: 7,
        displayCount: 2,
        answerCount: 1,
        patternLabel: 'Answer 1 of Q6/Q7 (7)',
      },
    ],
    slots: [
      {
        slotId: 'Q1',
        questionNumber: 1,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 4, marks: 1 }],
        unitSummaryLabel: 'Unit IV (1)',
      },
      {
        slotId: 'Q2',
        questionNumber: 2,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 5, marks: 1 }],
        unitSummaryLabel: 'Unit V (1)',
      },
      {
        slotId: 'Q3',
        questionNumber: 3,
        section: 'B',
        marks: 3,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 4, marks: 3 }],
        unitSummaryLabel: 'Unit IV (3) · Compulsory',
      },
      {
        slotId: 'Q4',
        questionNumber: 4,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-opt',
        subparts: [{ label: '', unitNumber: 5, marks: 3 }],
        unitSummaryLabel: 'Unit V (3)',
      },
      {
        slotId: 'Q5',
        questionNumber: 5,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-opt',
        subparts: [{ label: '', unitNumber: 5, marks: 3 }],
        unitSummaryLabel: 'Unit V (3)',
      },
      {
        slotId: 'Q6',
        questionNumber: 6,
        section: 'C',
        marks: 7,
        compulsory: false,
        choiceGroup: 'C-opt',
        subparts: [
          { label: 'a', unitNumber: 4, marks: 3 },
          { label: 'b', unitNumber: 5, marks: 4 },
        ],
        unitSummaryLabel: 'Unit IV (3) + Unit V (4)',
      },
      {
        slotId: 'Q7',
        questionNumber: 7,
        section: 'C',
        marks: 7,
        compulsory: false,
        choiceGroup: 'C-opt',
        subparts: [
          { label: 'a', unitNumber: 4, marks: 3 },
          { label: 'b', unitNumber: 5, marks: 4 },
        ],
        unitSummaryLabel: 'Unit IV (3) + Unit V (4)',
      },
    ],
    validCombinations: [
      { id: 'c1', label: 'Q1 + Q2 + Q3 + Q4 + Q6', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q6'] },
      { id: 'c2', label: 'Q1 + Q2 + Q3 + Q4 + Q7', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q7'] },
      { id: 'c3', label: 'Q1 + Q2 + Q3 + Q5 + Q6', slotIds: ['Q1', 'Q2', 'Q3', 'Q5', 'Q6'] },
      { id: 'c4', label: 'Q1 + Q2 + Q3 + Q5 + Q7', slotIds: ['Q1', 'Q2', 'Q3', 'Q5', 'Q7'] },
    ],
    choiceRulesSummary: [
      'Q1, Q2, and Q3 are compulsory.',
      'Section B choice: Answer Q4 or Q5.',
      'Section C choice: Answer Q6 or Q7.',
      'All 4 possible student answer combinations yield Unit IV = 7 and Unit V = 8.',
    ],
  },

  '4_CLA-1': {
    creditTier: '4',
    sessional: 'CLA-1',
    maxMarks: 20,
    totalDisplayedQuestions: 9,
    applicableUnits: [1, 2, 3],
    unitRequiredMarks: { 1: 6, 2: 7, 3: 7 },
    sections: [
      {
        section: 'A',
        title: 'SECTION – A',
        instruction: 'Answer ALL questions. (4 × 1 = 4 Marks)',
        totalSectionMarks: 4,
        displayCount: 4,
        answerCount: 4,
        patternLabel: '4 × 1 = 4 (Compulsory)',
      },
      {
        section: 'B',
        title: 'SECTION – B',
        instruction: 'Answer ANY TWO questions. (2 × 3 = 6 Marks)',
        totalSectionMarks: 6,
        displayCount: 3,
        answerCount: 2,
        patternLabel: 'Answer 2 of 3 (2 × 3 = 6)',
      },
      {
        section: 'C',
        title: 'SECTION – C',
        instruction: 'Answer ANY ONE question. (1 × 10 = 10 Marks)',
        totalSectionMarks: 10,
        displayCount: 2,
        answerCount: 1,
        patternLabel: 'Answer 1 of 2 (1 × 10 = 10)',
      },
    ],
    slots: [
      {
        slotId: 'Q1',
        questionNumber: 1,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 1, marks: 1 }],
        unitSummaryLabel: 'Unit I (1)',
      },
      {
        slotId: 'Q2',
        questionNumber: 2,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 1, marks: 1 }],
        unitSummaryLabel: 'Unit I (1)',
      },
      {
        slotId: 'Q3',
        questionNumber: 3,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 2, marks: 1 }],
        unitSummaryLabel: 'Unit II (1)',
      },
      {
        slotId: 'Q4',
        questionNumber: 4,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 2, marks: 1 }],
        unitSummaryLabel: 'Unit II (1)',
      },
      {
        slotId: 'Q5',
        questionNumber: 5,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-2of3',
        subparts: [
          { label: 'a', unitNumber: 1, marks: 2 },
          { label: 'b', unitNumber: 2, marks: 1 },
        ],
        unitSummaryLabel: 'Unit I (2) + Unit II (1)',
      },
      {
        slotId: 'Q6',
        questionNumber: 6,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-2of3',
        subparts: [
          { label: 'a', unitNumber: 1, marks: 2 },
          { label: 'b', unitNumber: 2, marks: 1 },
        ],
        unitSummaryLabel: 'Unit I (2) + Unit II (1)',
      },
      {
        slotId: 'Q7',
        questionNumber: 7,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-2of3',
        subparts: [
          { label: 'a', unitNumber: 1, marks: 2 },
          { label: 'b', unitNumber: 2, marks: 1 },
        ],
        unitSummaryLabel: 'Unit I (2) + Unit II (1)',
      },
      {
        slotId: 'Q8',
        questionNumber: 8,
        section: 'C',
        marks: 10,
        compulsory: false,
        choiceGroup: 'C-1of2',
        subparts: [
          { label: 'a', unitNumber: 2, marks: 3 },
          { label: 'b', unitNumber: 3, marks: 7 },
        ],
        unitSummaryLabel: 'Unit II (3) + Unit III (7)',
      },
      {
        slotId: 'Q9',
        questionNumber: 9,
        section: 'C',
        marks: 10,
        compulsory: false,
        choiceGroup: 'C-1of2',
        subparts: [
          { label: 'a', unitNumber: 2, marks: 3 },
          { label: 'b', unitNumber: 3, marks: 7 },
        ],
        unitSummaryLabel: 'Unit II (3) + Unit III (7)',
      },
    ],
    validCombinations: [
      { id: 'c1', label: 'Q1–Q4 + (Q5, Q6) + Q8', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q8'] },
      { id: 'c2', label: 'Q1–Q4 + (Q5, Q6) + Q9', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q9'] },
      { id: 'c3', label: 'Q1–Q4 + (Q5, Q7) + Q8', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q7', 'Q8'] },
      { id: 'c4', label: 'Q1–Q4 + (Q5, Q7) + Q9', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q7', 'Q9'] },
      { id: 'c5', label: 'Q1–Q4 + (Q6, Q7) + Q8', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q6', 'Q7', 'Q8'] },
      { id: 'c6', label: 'Q1–Q4 + (Q6, Q7) + Q9', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q6', 'Q7', 'Q9'] },
    ],
    choiceRulesSummary: [
      'Section A: Q1–Q4 compulsory.',
      'Section B: Answer any two of Q5–Q7.',
      'Section C: Answer one of Q8–Q9.',
      'All 6 valid student answer combinations yield Unit I = 6, Unit II = 7, and Unit III = 7.',
    ],
  },

  '4_CLA-2': {
    creditTier: '4',
    sessional: 'CLA-2',
    maxMarks: 20,
    totalDisplayedQuestions: 9,
    applicableUnits: [4, 5],
    unitRequiredMarks: { 4: 10, 5: 10 },
    sections: [
      {
        section: 'A',
        title: 'SECTION – A',
        instruction: 'Answer ALL questions. (4 × 1 = 4 Marks)',
        totalSectionMarks: 4,
        displayCount: 4,
        answerCount: 4,
        patternLabel: '4 × 1 = 4 (Compulsory)',
      },
      {
        section: 'B',
        title: 'SECTION – B',
        instruction: 'Answer ANY TWO questions. (2 × 3 = 6 Marks)',
        totalSectionMarks: 6,
        displayCount: 3,
        answerCount: 2,
        patternLabel: 'Answer 2 of 3 (2 × 3 = 6)',
      },
      {
        section: 'C',
        title: 'SECTION – C',
        instruction: 'Answer ANY ONE question. (1 × 10 = 10 Marks)',
        totalSectionMarks: 10,
        displayCount: 2,
        answerCount: 1,
        patternLabel: 'Answer 1 of 2 (1 × 10 = 10)',
      },
    ],
    slots: [
      {
        slotId: 'Q1',
        questionNumber: 1,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 4, marks: 1 }],
        unitSummaryLabel: 'Unit IV (1)',
      },
      {
        slotId: 'Q2',
        questionNumber: 2,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 4, marks: 1 }],
        unitSummaryLabel: 'Unit IV (1)',
      },
      {
        slotId: 'Q3',
        questionNumber: 3,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 4, marks: 1 }],
        unitSummaryLabel: 'Unit IV (1)',
      },
      {
        slotId: 'Q4',
        questionNumber: 4,
        section: 'A',
        marks: 1,
        compulsory: true,
        subparts: [{ label: '', unitNumber: 5, marks: 1 }],
        unitSummaryLabel: 'Unit V (1)',
      },
      {
        slotId: 'Q5',
        questionNumber: 5,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-2of3',
        subparts: [{ label: '', unitNumber: 5, marks: 3 }],
        unitSummaryLabel: 'Unit V (3)',
      },
      {
        slotId: 'Q6',
        questionNumber: 6,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-2of3',
        subparts: [{ label: '', unitNumber: 5, marks: 3 }],
        unitSummaryLabel: 'Unit V (3)',
      },
      {
        slotId: 'Q7',
        questionNumber: 7,
        section: 'B',
        marks: 3,
        compulsory: false,
        choiceGroup: 'B-2of3',
        subparts: [{ label: '', unitNumber: 5, marks: 3 }],
        unitSummaryLabel: 'Unit V (3)',
      },
      {
        slotId: 'Q8',
        questionNumber: 8,
        section: 'C',
        marks: 10,
        compulsory: false,
        choiceGroup: 'C-1of2',
        subparts: [
          { label: 'a', unitNumber: 4, marks: 7 },
          { label: 'b', unitNumber: 5, marks: 3 },
        ],
        unitSummaryLabel: 'Unit IV (7) + Unit V (3)',
      },
      {
        slotId: 'Q9',
        questionNumber: 9,
        section: 'C',
        marks: 10,
        compulsory: false,
        choiceGroup: 'C-1of2',
        subparts: [
          { label: 'a', unitNumber: 4, marks: 7 },
          { label: 'b', unitNumber: 5, marks: 3 },
        ],
        unitSummaryLabel: 'Unit IV (7) + Unit V (3)',
      },
    ],
    validCombinations: [
      { id: 'c1', label: 'Q1–Q4 + (Q5, Q6) + Q8', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q8'] },
      { id: 'c2', label: 'Q1–Q4 + (Q5, Q6) + Q9', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q9'] },
      { id: 'c3', label: 'Q1–Q4 + (Q5, Q7) + Q8', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q7', 'Q8'] },
      { id: 'c4', label: 'Q1–Q4 + (Q5, Q7) + Q9', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q7', 'Q9'] },
      { id: 'c5', label: 'Q1–Q4 + (Q6, Q7) + Q8', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q6', 'Q7', 'Q8'] },
      { id: 'c6', label: 'Q1–Q4 + (Q6, Q7) + Q9', slotIds: ['Q1', 'Q2', 'Q3', 'Q4', 'Q6', 'Q7', 'Q9'] },
    ],
    choiceRulesSummary: [
      'Section A: Q1–Q4 compulsory.',
      'Section B: Answer any two of Q5–Q7.',
      'Section C: Answer one of Q8–Q9.',
      'All 6 valid student answer combinations yield Unit IV = 10 and Unit V = 10.',
    ],
  },
};

export function getBlueprint(credits: number, sessional: SessionalType): CreditSessionalBlueprint {
  const tier = getCreditTier(credits);
  if (sessional === 'CLA-3') {
    return {
      ...PCI_2026_BLUEPRINTS[`${tier}_CLA-2`],
      sessional: 'CLA-3',
    };
  }
  return PCI_2026_BLUEPRINTS[`${tier}_${sessional}`];
}

/**
 * Dynamically retrieves marks per question for Sections A, B, and C
 * from the configured credit-based examination blueprint (never hardcoded in UI).
 */
export function getSectionMarksForSubject(credits: number): Record<ExamSection, number> {
  const bp = getBlueprint(credits || 3, 'CLA-1');
  const markFor = (sec: ExamSection, fallback: number): number => {
    const slot = bp.slots.find((s) => s.section === sec);
    return slot ? slot.marks : fallback;
  };
  return {
    A: markFor('A', 1),
    B: markFor('B', 3),
    C: markFor('C', 5),
  };
}

export interface SectionDescriptor {
  section: ExamSection;
  sectionLabel: string; // e.g., "Section A"
  categoryLabel: string; // e.g., "Very Short Answer" | "Short Answer" | "Long Answer"
  choiceLabel: string; // e.g., "Compulsory" | "Answer any One" | "Answer any Two"
  marksPerQuestion: number;
  marksFormula: string; // e.g., "2 × 1 = 2 Marks"
  totalSectionMarks: number;
  displayCount: number;
  answerCount: number;
}

/**
 * Dynamically derives human-readable section titles, choice summaries, and marks formulas
 * directly from the active credit/sessional blueprint (never hardcoded per UI screen).
 */
export function getSectionDescriptor(
  blueprint: CreditSessionalBlueprint,
  section: ExamSection
): SectionDescriptor {
  const secSpec = blueprint.sections.find((s) => s.section === section);
  const secSlots = blueprint.slots.filter((s) => s.section === section);
  const marksPerQuestion = secSlots[0]?.marks ?? (section === 'A' ? 1 : section === 'B' ? 3 : 5);
  const answerCount = secSpec?.answerCount ?? secSlots.length;
  const displayCount = secSpec?.displayCount ?? secSlots.length;
  const totalSectionMarks = secSpec?.totalSectionMarks ?? answerCount * marksPerQuestion;

  const categoryLabel =
    marksPerQuestion <= 1
      ? 'Very Short Answer'
      : marksPerQuestion <= 3
      ? 'Short Answer'
      : 'Long Answer';

  const compulsorySlots = secSlots.filter((s) => s.compulsory);
  const optionalSlots = secSlots.filter((s) => !s.compulsory);

  let choiceLabel = 'Compulsory';
  if (optionalSlots.length === 0) {
    choiceLabel = 'Compulsory';
  } else if (compulsorySlots.length > 0 && optionalSlots.length > 0) {
    const compIds = compulsorySlots.map((s) => s.slotId).join(', ');
    const optIds = optionalSlots.map((s) => s.slotId).join('/');
    const optNeeded = Math.max(1, answerCount - compulsorySlots.length);
    choiceLabel = `${compIds} Compulsory + ${optNeeded} of ${optIds}`;
  } else if (answerCount === 1) {
    choiceLabel = 'Answer any One';
  } else if (answerCount === 2) {
    choiceLabel = 'Answer any Two';
  } else {
    choiceLabel = `Answer any ${answerCount}`;
  }

  const marksFormula = `${answerCount} × ${marksPerQuestion} = ${totalSectionMarks} Mark${
    totalSectionMarks === 1 ? '' : 's'
  }`;

  return {
    section,
    sectionLabel: `Section ${section}`,
    categoryLabel,
    choiceLabel,
    marksPerQuestion,
    marksFormula,
    totalSectionMarks,
    displayCount,
    answerCount,
  };
}

/**
 * Resolves the examination section (A, B, or C) of a question record.
 * Uses the explicitly stored `section` when present, and falls back to matching
 * marks against the subject's examination pattern for legacy records.
 */
export function resolveQuestionSection(q: QuestionRecord, subjectCredits: number): ExamSection {
  if (q.section === 'A' || q.section === 'B' || q.section === 'C') {
    return q.section;
  }
  const secMarks = getSectionMarksForSubject(subjectCredits);
  if (q.marks === secMarks.A) return 'A';
  if (q.marks === secMarks.B) return 'B';
  if (q.marks === secMarks.C) return 'C';
  if (q.marks <= secMarks.A) return 'A';
  if (q.marks <= secMarks.B) return 'B';
  return 'C';
}

/**
 * Computes actual active question counts across Sections A, B, and C for a subject.
 */
export function computeSubjectSectionCounts(
  subject: Subject,
  allQuestions: QuestionRecord[]
): {
  A: number;
  B: number;
  C: number;
  total: number;
  bySectionUnit: Record<ExamSection, Record<UnitNumber, number>>;
} {
  const active = allQuestions.filter((q) => q.subjectId === subject.id && !q.archived);
  const bySectionUnit: Record<ExamSection, Record<UnitNumber, number>> = {
    A: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
    B: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
    C: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
  };
  let A = 0;
  let B = 0;
  let C = 0;

  for (const q of active) {
    const sec = resolveQuestionSection(q, subject.credits);
    if (sec === 'A') A++;
    else if (sec === 'B') B++;
    else C++;
    if (bySectionUnit[sec][q.unitNumber] !== undefined) {
      bySectionUnit[sec][q.unitNumber]++;
    }
  }

  return { A, B, C, total: active.length, bySectionUnit };
}

export const MCQ_OPTION_KEYS: readonly McqOptionKey[] = ['A', 'B', 'C', 'D'] as const;

/**
 * Global marks-based classification rule (never hardcoded to Section A):
 * Any 1-mark question is automatically classified as a Multiple Choice Question (MCQ).
 * Any question carrying more than 1 mark is automatically classified as Descriptive.
 */
export function isMcqMarks(marks: number): boolean {
  return Number(marks) === 1;
}

export function deriveQuestionFormat(marks: number): QuestionFormat {
  return isMcqMarks(marks) ? 'mcq' : 'descriptive';
}

export function getEffectiveQuestionFormat(item: {
  marks: number;
  questionFormat?: QuestionFormat;
}): QuestionFormat {
  if (item.questionFormat === 'mcq' || item.questionFormat === 'descriptive') {
    return item.questionFormat;
  }
  return deriveQuestionFormat(item.marks);
}

export function createEmptyMcqOptions(): McqOption[] {
  return MCQ_OPTION_KEYS.map((key) => ({ key, text: '', formattedHtml: undefined }));
}

export function normalizeMcqOptions(options?: McqOption[] | null): McqOption[] {
  const byKey = new Map<McqOptionKey, McqOption>();
  if (Array.isArray(options)) {
    for (const opt of options) {
      if (opt && MCQ_OPTION_KEYS.includes(opt.key)) {
        byKey.set(opt.key, {
          key: opt.key,
          text: typeof opt.text === 'string' ? opt.text : '',
          formattedHtml: opt.formattedHtml,
        });
      }
    }
  }
  return MCQ_OPTION_KEYS.map(
    (key) => byKey.get(key) ?? { key, text: '', formattedHtml: undefined }
  );
}

export function validateMcqFields(
  options?: McqOption[] | null,
  correctOption?: McqOptionKey | null
): {
  valid: boolean;
  missingKeys: McqOptionKey[];
  hasCorrectOption: boolean;
  errorMessage: string | null;
} {
  const normalized = normalizeMcqOptions(options);
  const missingKeys = normalized
    .filter((o) => !o.text.trim())
    .map((o) => o.key);
  const hasCorrectOption = Boolean(correctOption && MCQ_OPTION_KEYS.includes(correctOption));

  if (missingKeys.length > 0 && !hasCorrectOption) {
    return {
      valid: false,
      missingKeys,
      hasCorrectOption,
      errorMessage: `Enter all 4 MCQ options (missing: ${missingKeys.join(', ')}) and select the single correct answer.`,
    };
  }
  if (missingKeys.length > 0) {
    return {
      valid: false,
      missingKeys,
      hasCorrectOption,
      errorMessage: `Complete all 4 MCQ answer options (missing: ${missingKeys.join(', ')}).`,
    };
  }
  if (!hasCorrectOption) {
    return {
      valid: false,
      missingKeys,
      hasCorrectOption,
      errorMessage: 'Select one correct answer option (A, B, C, or D).',
    };
  }
  return { valid: true, missingKeys: [], hasCorrectOption: true, errorMessage: null };
}

export function hasCompleteMcqData(item: {
  marks: number;
  mcqOptions?: McqOption[] | null;
  correctOption?: McqOptionKey | null;
}): boolean {
  if (!isMcqMarks(item.marks)) return false;
  return validateMcqFields(item.mcqOptions, item.correctOption).valid;
}

/**
 * Validates whether a Question Bank entry can be inserted into a Question Paper Builder slot,
 * enforcing unit, marks, and automatic MCQ vs Descriptive format compatibility.
 */
export function isQuestionCompatibleWithSlot(
  question: QuestionRecord,
  requiredUnit: UnitNumber,
  requiredMarks: number
): { compatible: boolean; reason: string | null } {
  if (question.marks !== requiredMarks) {
    return {
      compatible: false,
      reason: `Marks mismatch: slot requires ${requiredMarks} mark${requiredMarks === 1 ? '' : 's'}, question carries ${question.marks}.`,
    };
  }
  if (question.unitNumber !== requiredUnit) {
    return {
      compatible: false,
      reason: `Unit mismatch: slot requires ${unitLabel(requiredUnit)}, question belongs to ${unitLabel(question.unitNumber)}.`,
    };
  }

  const slotExpectsMcq = isMcqMarks(requiredMarks);
  const hasPopulatedMcqOptions = Boolean(
    question.mcqOptions && question.mcqOptions.some((o) => o.text.trim().length > 0)
  );

  if (slotExpectsMcq) {
    if (question.questionFormat === 'descriptive') {
      return {
        compatible: false,
        reason: 'Format mismatch: 1-mark slots require a Multiple Choice Question (MCQ).',
      };
    }
    const mcqCheck = validateMcqFields(question.mcqOptions, question.correctOption);
    if (!mcqCheck.valid) {
      return {
        compatible: false,
        reason:
          'Incomplete MCQ: 1-mark slot requires 4 options (A–D) and 1 correct answer. Edit this question in Question Bank to complete its options.',
      };
    }
  } else {
    if (question.questionFormat === 'mcq' || hasPopulatedMcqOptions) {
      return {
        compatible: false,
        reason: `Format mismatch: MCQ questions cannot be placed in a ${requiredMarks}-mark descriptive slot.`,
      };
    }
  }

  return { compatible: true, reason: null };
}

export function createEmptyDraftPaper(
  subject: Subject,
  sessional: SessionalType,
  username: string,
  settings: InstitutionalSettings
): DraftPaper {
  const blueprint = getBlueprint(subject.credits, sessional);
  const now = new Date().toISOString();
  const slots: PaperSlotContent[] = blueprint.slots.map((spec) => ({
    slotId: spec.slotId,
    questionNumber: spec.questionNumber,
    section: spec.section,
    subparts: spec.subparts.map(
      (sp): PaperSubpartContent => {
        const format = deriveQuestionFormat(sp.marks);
        return {
          subpartLabel: sp.label,
          requiredUnit: sp.unitNumber,
          requiredMarks: sp.marks,
          sourceQuestionId: null,
          text: '',
          formattedHtml: undefined,
          questionFormat: format,
          mcqOptions: format === 'mcq' ? createEmptyMcqOptions() : undefined,
          correctOption: format === 'mcq' ? null : undefined,
          mcqExplanation: undefined,
          unitNumber: sp.unitNumber,
          topicId: '',
          sessionCode: undefined,
          topicTitle: '',
          marks: sp.marks,
          cloId: '',
          cloCode: '',
          cloLevel: undefined,
          expectedProficiency: null,
          expectedAttainment: null,
          assessmentLevel: 'L1',
          poMappings: [],
          psoMappings: [],
          depthOfAttainment: '',
        };
      }
    ),
  }));

  return {
    id: `draft_${subject.id}_${sessional}_${username}`,
    programme: subject.programme,
    regulation: subject.regulation,
    academicYear: subject.academicYear || settings.defaultAcademicYear,
    subjectId: subject.id,
    subjectCode: subject.code,
    subjectName: subject.name,
    year: subject.year,
    semester: subject.semester,
    credits: subject.credits,
    creditTier: blueprint.creditTier,
    sessional,
    examDate: '',
    duration: settings.defaultDurations[blueprint.creditTier],
    maxMarks: blueprint.maxMarks,
    instructionsNote: '',
    slots,
    createdBy: username,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Check if two slots have identical unit/mark allocations and can be safely reordered/swapped
 * without violating the prescribed locked blueprint.
 */
export function canSwapSlots(
  blueprint: CreditSessionalBlueprint,
  slotIdA: string,
  slotIdB: string
): boolean {
  const a = blueprint.slots.find((s) => s.slotId === slotIdA);
  const b = blueprint.slots.find((s) => s.slotId === slotIdB);
  if (!a || !b || a.slotId === b.slotId) return false;
  if (a.section !== b.section || a.marks !== b.marks || a.compulsory !== b.compulsory) return false;
  if (a.choiceGroup !== b.choiceGroup) return false;
  if (a.subparts.length !== b.subparts.length) return false;
  return a.subparts.every(
    (sp, i) => sp.unitNumber === b.subparts[i].unitNumber && sp.marks === b.subparts[i].marks
  );
}

/**
 * Full mathematical validation of a draft question paper against B.Pharm PCI 2026 rules,
 * including every permissible student answer combination and subject-specific LOCF L1/L2/L3 targets.
 */
export function validateQuestionPaper(
  draft: DraftPaper,
  subject: Subject,
  tolerancePercent = 5
): PaperValidationResult {
  const blueprint = getBlueprint(subject.credits, draft.sessional);
  const slotMap = new Map(draft.slots.map((s) => [s.slotId, s]));
  const slotErrors: { slotId: string; subpartLabel: string; message: string }[] = [];

  let totalSubparts = 0;
  let filledSubparts = 0;
  let totalDisplayedMarks = 0;

  const levelMarks: Record<AssessmentLevel, number> = { L1: 0, L2: 0, L3: 0 };
  const seenTexts = new Map<string, string>();
  const seenSourceIds = new Map<string, string>();

  for (const spec of blueprint.slots) {
    const content = slotMap.get(spec.slotId);
    if (!content) {
      slotErrors.push({ slotId: spec.slotId, subpartLabel: '', message: 'Slot missing from draft.' });
      continue;
    }

    for (let i = 0; i < spec.subparts.length; i++) {
      totalSubparts++;
      const req = spec.subparts[i];
      const sp = content.subparts[i];
      const label = req.label ? `(${req.label})` : '';

      if (!sp || !sp.text.trim()) {
        slotErrors.push({
          slotId: spec.slotId,
          subpartLabel: req.label,
          message: `${spec.slotId}${label}: Question text is required (${unitLabel(req.unitNumber)}, ${req.marks}M).`,
        });
        continue;
      }

      filledSubparts++;
      totalDisplayedMarks += sp.marks;
      levelMarks[sp.assessmentLevel] += sp.marks;

      if (!blueprint.applicableUnits.includes(sp.unitNumber)) {
        slotErrors.push({
          slotId: spec.slotId,
          subpartLabel: req.label,
          message: `${spec.slotId}${label}: ${unitLabel(sp.unitNumber)} is outside ${draft.sessional} syllabus coverage.`,
        });
      }

      if (sp.unitNumber !== req.unitNumber) {
        slotErrors.push({
          slotId: spec.slotId,
          subpartLabel: req.label,
          message: `${spec.slotId}${label}: Must belong to ${unitLabel(req.unitNumber)} (found ${unitLabel(sp.unitNumber)}).`,
        });
      }

      if (sp.marks !== req.marks) {
        slotErrors.push({
          slotId: spec.slotId,
          subpartLabel: req.label,
          message: `${spec.slotId}${label}: Must carry ${req.marks} mark(s) (found ${sp.marks}).`,
        });
      }

      if (isMcqMarks(req.marks)) {
        if (sp.questionFormat === 'descriptive') {
          slotErrors.push({
            slotId: spec.slotId,
            subpartLabel: req.label,
            message: `${spec.slotId}${label}: 1-mark questions must be configured as Multiple Choice Questions (MCQ).`,
          });
        } else {
          const mcqValidation = validateMcqFields(sp.mcqOptions, sp.correctOption);
          if (!mcqValidation.valid && mcqValidation.errorMessage) {
            slotErrors.push({
              slotId: spec.slotId,
              subpartLabel: req.label,
              message: `${spec.slotId}${label}: ${mcqValidation.errorMessage}`,
            });
          }
        }
      } else if (sp.questionFormat === 'mcq') {
        slotErrors.push({
          slotId: spec.slotId,
          subpartLabel: req.label,
          message: `${spec.slotId}${label}: Questions carrying more than 1 mark must be descriptive (not MCQ).`,
        });
      }

      const unitDef = subject.units.find((u) => u.unitNumber === sp.unitNumber);
      if (unitDef && unitDef.topics.length > 0 && !sp.topicId?.trim() && !sp.topicTitle?.trim()) {
        slotErrors.push({
          slotId: spec.slotId,
          subpartLabel: req.label,
          message: `${spec.slotId}${label}: Select an LOCF syllabus content session for ${unitLabel(sp.unitNumber)}.`,
        });
      }

      if (subject.clos.length > 0 && !sp.cloCode.trim()) {
        slotErrors.push({
          slotId: spec.slotId,
          subpartLabel: req.label,
          message: `${spec.slotId}${label}: Select a Course Learning Outcome (CLO).`,
        });
      }

      if (sp.sourceQuestionId) {
        const existingSrc = seenSourceIds.get(sp.sourceQuestionId);
        if (existingSrc) {
          slotErrors.push({
            slotId: spec.slotId,
            subpartLabel: req.label,
            message: `${spec.slotId}${label}: Same Question Bank entry is already used in ${existingSrc}.`,
          });
        } else {
          seenSourceIds.set(sp.sourceQuestionId, `${spec.slotId}${label}`);
        }
      }

      const normalized = sp.text.trim().toLowerCase().replace(/\s+/g, ' ');
      if (normalized.length >= 12) {
        const existing = seenTexts.get(normalized);
        if (existing) {
          slotErrors.push({
            slotId: spec.slotId,
            subpartLabel: req.label,
            message: `${spec.slotId}${label}: Duplicate question text already used in ${existing}.`,
          });
        } else {
          seenTexts.set(normalized, `${spec.slotId}${label}`);
        }
      }
    }
  }

  const evalCombo = (combo: (typeof blueprint.validCombinations)[number]): CombinationCheckResult => {
    const unitMarks: Partial<Record<UnitNumber, number>> = {};
    for (const u of blueprint.applicableUnits) unitMarks[u] = 0;

    let totalMarks = 0;
    let isComplete = true;
    const issues: string[] = [];

    for (const sid of combo.slotIds) {
      const slot = slotMap.get(sid);
      if (!slot) {
        isComplete = false;
        issues.push(`${sid} missing`);
        continue;
      }
      for (const sp of slot.subparts) {
        if (!sp.text.trim()) {
          isComplete = false;
        } else {
          totalMarks += sp.marks;
          unitMarks[sp.unitNumber] = (unitMarks[sp.unitNumber] || 0) + sp.marks;
        }
      }
    }

    if (totalMarks !== blueprint.maxMarks) {
      issues.push(`Total ${totalMarks}/${blueprint.maxMarks}M`);
    }

    for (const u of blueprint.applicableUnits) {
      const req = blueprint.unitRequiredMarks[u] ?? 0;
      const got = unitMarks[u] ?? 0;
      if (got !== req) {
        issues.push(`${unitLabel(u)}: ${got}/${req}M`);
      }
    }

    return {
      id: combo.id,
      label: combo.label,
      slotIds: combo.slotIds,
      totalMarks,
      expectedMarks: blueprint.maxMarks,
      unitMarks,
      expectedUnitMarks: blueprint.unitRequiredMarks,
      passed: isComplete && issues.length === 0,
      isComplete,
      issues,
      isCrossPairNote: combo.isCrossPairNote,
    };
  };

  const combinationChecks = blueprint.validCombinations
    .filter((c) => !c.isCrossPairNote)
    .map(evalCombo);
  const crossPairChecks = blueprint.validCombinations
    .filter((c) => c.isCrossPairNote)
    .map(evalCombo);

  const prescribed =
    draft.sessional === 'CLA-1'
      ? subject.assessmentDistribution.cla1
      : subject.assessmentDistribution.cla2;

  const levelDistribution: LevelDistributionComparison[] = (['L1', 'L2', 'L3'] as AssessmentLevel[]).map(
    (level) => {
      const pVal = prescribed[level];
      const actualMarks = levelMarks[level];
      const achievedPercent =
        totalDisplayedMarks > 0 ? Math.round((actualMarks / totalDisplayedMarks) * 1000) / 10 : 0;
      if (pVal === null || pVal === undefined) {
        return {
          level,
          description: ASSESSMENT_LEVELS[level].label,
          prescribedPercent: null,
          actualMarks,
          totalDisplayedMarks,
          achievedPercent,
          differencePercent: null,
          status: 'unconfigured',
        };
      }
      const diff = Math.round((achievedPercent - pVal) * 10) / 10;
      return {
        level,
        description: ASSESSMENT_LEVELS[level].label,
        prescribedPercent: pVal,
        actualMarks,
        totalDisplayedMarks,
        achievedPercent,
        differencePercent: diff,
        status:
          totalDisplayedMarks === 0
            ? 'deviation'
            : Math.abs(diff) <= tolerancePercent
            ? 'aligned'
            : 'deviation',
      };
    }
  );

  const hasLevelDeviation = levelDistribution.some(
    (l) => l.status === 'deviation' && totalDisplayedMarks > 0
  );

  const isComplete = filledSubparts === totalSubparts && totalSubparts > 0;
  const allCombosValid = combinationChecks.every((c) => c.passed);
  const isValidForSubmission = isComplete && slotErrors.length === 0 && allCombosValid;

  const summaryMessages: string[] = [];
  if (!isComplete) {
    summaryMessages.push(`${totalSubparts - filledSubparts} question slot(s) still empty.`);
  }
  if (slotErrors.length > 0 && isComplete) {
    summaryMessages.push(`${slotErrors.length} slot rule or mapping issue(s) to resolve.`);
  }
  if (!allCombosValid && isComplete) {
    summaryMessages.push('One or more valid answer combinations do not match required unit marks.');
  }
  if (hasLevelDeviation) {
    summaryMessages.push(
      `LOCF L1/L2/L3 distribution deviates from prescribed subject target (±${tolerancePercent}% tolerance). Review before submitting.`
    );
  }
  if (isValidForSubmission && !hasLevelDeviation) {
    summaryMessages.push('All examination blueprint rules and valid answer combinations are satisfied.');
  }

  return {
    isComplete,
    isValidForSubmission,
    filledSubparts,
    totalSubparts,
    totalDisplayedMarks,
    maxMarks: blueprint.maxMarks,
    slotErrors,
    combinationChecks,
    crossPairChecks,
    levelDistribution,
    hasLevelDeviation,
    summaryMessages,
  };
}

export function computeAcademicBlueprint(
  draft: DraftPaper,
  subject: Subject,
  validation: PaperValidationResult
): AcademicBlueprintSummary {
  const blueprint = getBlueprint(subject.credits, draft.sessional);
  const unitDisplayedMap = new Map<UnitNumber, { marks: number; count: number }>();
  for (const u of blueprint.applicableUnits) {
    unitDisplayedMap.set(u, { marks: 0, count: 0 });
  }

  const cloMarksMap = new Map<string, number>();
  const poMap = new Map<string, { clos: Set<string>; maxCorr: number; marks: number }>();
  const psoMap = new Map<string, { clos: Set<string>; maxCorr: number; marks: number }>();

  let totalDisplayedMarks = 0;

  for (const slot of draft.slots) {
    for (const sp of slot.subparts) {
      if (!sp.text.trim()) continue;
      totalDisplayedMarks += sp.marks;
      const curU = unitDisplayedMap.get(sp.unitNumber) ?? { marks: 0, count: 0 };
      unitDisplayedMap.set(sp.unitNumber, {
        marks: curU.marks + sp.marks,
        count: curU.count + 1,
      });

      if (sp.cloCode) {
        cloMarksMap.set(sp.cloCode, (cloMarksMap.get(sp.cloCode) ?? 0) + sp.marks);
      }

      for (const po of sp.poMappings) {
        const entry = poMap.get(po.code) ?? { clos: new Set<string>(), maxCorr: 0, marks: 0 };
        if (sp.cloCode) entry.clos.add(sp.cloCode);
        entry.maxCorr = Math.max(entry.maxCorr, po.value);
        entry.marks += sp.marks;
        poMap.set(po.code, entry);
      }

      for (const pso of sp.psoMappings) {
        const entry = psoMap.get(pso.code) ?? { clos: new Set<string>(), maxCorr: 0, marks: 0 };
        if (sp.cloCode) entry.clos.add(sp.cloCode);
        entry.maxCorr = Math.max(entry.maxCorr, pso.value);
        entry.marks += sp.marks;
        psoMap.set(pso.code, entry);
      }
    }
  }

  const unitWiseDisplayed = blueprint.applicableUnits.map((u) => ({
    unitNumber: u,
    requiredForAnswer: blueprint.unitRequiredMarks[u] ?? 0,
    displayedMarks: unitDisplayedMap.get(u)?.marks ?? 0,
    questionCount: unitDisplayedMap.get(u)?.count ?? 0,
  }));

  const cloWise = subject.clos.map((clo) => {
    const m = cloMarksMap.get(clo.code) ?? 0;
    return {
      cloCode: clo.code,
      statement: clo.statement,
      displayedMarks: m,
      percent: totalDisplayedMarks > 0 ? Math.round((m / totalDisplayedMarks) * 1000) / 10 : 0,
      poCodes: clo.poMappings.map((p) => `${p.code}(${p.value})`),
      psoCodes: clo.psoMappings.map((p) => `${p.code}(${p.value})`),
    };
  });

  const sortCode = (a: string, b: string) => {
    const na = parseInt(a.replace(/\D/g, ''), 10) || 0;
    const nb = parseInt(b.replace(/\D/g, ''), 10) || 0;
    return na - nb || a.localeCompare(b);
  };

  const poSummary = Array.from(poMap.entries())
    .sort(([a], [b]) => sortCode(a, b))
    .map(([code, v]) => ({
      code,
      cloCount: v.clos.size,
      maxCorrelation: v.maxCorr,
      marksCovered: v.marks,
    }));

  const psoSummary = Array.from(psoMap.entries())
    .sort(([a], [b]) => sortCode(a, b))
    .map(([code, v]) => ({
      code,
      cloCount: v.clos.size,
      maxCorrelation: v.maxCorr,
      marksCovered: v.marks,
    }));

  return {
    unitWiseDisplayed,
    cloWise,
    poSummary,
    psoSummary,
    levelDistribution: validation.levelDistribution,
    totalDisplayedMarks,
    maxAnswerableMarks: blueprint.maxMarks,
  };
}

/**
 * Calculate real Question Bank availability from stored records.
 * - Not Available: 0 active questions.
 * - Available: Active questions cover all syllabus units (or all applicable sessional units if specified).
 * - Partially Available: Some syllabus units have questions, while others do not.
 */
export function computeSubjectAvailability(
  subject: Subject,
  allQuestions: QuestionRecord[],
  sessionalFilter?: SessionalType | 'ALL'
): {
  status: AvailabilityStatus;
  totalQuestions: number;
  coveredUnits: number;
  requiredUnits: number;
  unitCounts: Record<UnitNumber, number>;
} {
  const active = allQuestions.filter((q) => q.subjectId === subject.id && !q.archived);
  const unitCounts: Record<UnitNumber, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const q of active) {
    if (unitCounts[q.unitNumber] !== undefined) {
      unitCounts[q.unitNumber]++;
    }
  }

  const targetUnits: UnitNumber[] =
    sessionalFilter === 'CLA-1'
      ? [1, 2, 3]
      : sessionalFilter === 'CLA-2'
      ? [4, 5]
      : subject.units.length > 0
      ? subject.units.map((u) => u.unitNumber)
      : [1, 2, 3, 4, 5];

  const relevantTotal = targetUnits.reduce((acc, u) => acc + unitCounts[u], 0);
  const coveredUnits = targetUnits.filter((u) => unitCounts[u] > 0).length;
  const requiredUnits = targetUnits.length;

  let status: AvailabilityStatus = 'Not Available';
  if (relevantTotal === 0) {
    status = 'Not Available';
  } else if (coveredUnits === requiredUnits) {
    status = 'Available';
  } else {
    status = 'Partially Available';
  }

  return {
    status,
    totalQuestions: relevantTotal,
    coveredUnits,
    requiredUnits,
    unitCounts,
  };
}

export function computeIncompleteSubjectFields(subject: Partial<Subject>): string[] {
  const missing: string[] = [];
  if (!subject.code?.trim()) missing.push('Subject Code');
  if (!subject.name?.trim()) missing.push('Subject Name');
  if (!subject.credits || subject.credits < 1 || subject.credits > 4) missing.push('Credit Value (1–4)');
  if (!subject.semester || subject.semester < 1 || subject.semester > 8) missing.push('Semester');
  if (!subject.year || subject.year < 1 || subject.year > 4) missing.push('Year');
  if (!subject.academicYear?.trim()) missing.push('Academic Year');

  if (subject.classification === 'Theory') {
    const units = subject.units ?? [];
    if (units.length < 5) {
      missing.push(`Syllabus Units (${units.length}/5 defined)`);
    } else {
      const emptyTopicUnits = units.filter((u) => !u.topics || u.topics.length === 0);
      if (emptyTopicUnits.length > 0) {
        missing.push(
          `Topics missing in ${emptyTopicUnits.map((u) => unitLabel(u.unitNumber)).join(', ')}`
        );
      }
    }

    const clos = subject.clos ?? [];
    if (clos.length === 0) {
      missing.push('Course Learning Outcomes (CLOs)');
    } else {
      const unmappedClos = clos.filter(
        (c) => (!c.poMappings || c.poMappings.length === 0) && (!c.psoMappings || c.psoMappings.length === 0)
      );
      if (unmappedClos.length > 0) {
        missing.push(`PO/PSO mapping missing for ${unmappedClos.map((c) => c.code).join(', ')}`);
      }
    }

    const dist = subject.assessmentDistribution;
    const cla1Sum =
      dist?.cla1.L1 != null && dist?.cla1.L2 != null && dist?.cla1.L3 != null
        ? dist.cla1.L1 + dist.cla1.L2 + dist.cla1.L3
        : null;
    const cla2Sum =
      dist?.cla2.L1 != null && dist?.cla2.L2 != null && dist?.cla2.L3 != null
        ? dist.cla2.L1 + dist.cla2.L2 + dist.cla2.L3
        : null;

    if (cla1Sum === null) missing.push('CLA-1 Assessment Level % (L1/L2/L3)');
    else if (cla1Sum !== 100) missing.push(`CLA-1 L1/L2/L3 total is ${cla1Sum}% (expected 100%)`);

    if (cla2Sum === null) missing.push('CLA-2 Assessment Level % (L1/L2/L3)');
    else if (cla2Sum !== 100) missing.push(`CLA-2 L1/L2/L3 total is ${cla2Sum}% (expected 100%)`);
  }

  return missing;
}

/**
 * Extracts exact LOCF session identifier (e.g. "S1", "S2") from a SyllabusTopic or raw title.
 */
export function extractSessionCode(
  topicOrTitle: Pick<SyllabusTopic, 'sessionCode' | 'title'> | string | null | undefined
): string {
  if (!topicOrTitle) return '';
  if (typeof topicOrTitle !== 'string') {
    const explicit = topicOrTitle.sessionCode?.trim();
    if (explicit) return explicit.toUpperCase();
    const m = topicOrTitle.title?.trim().match(/^(S\d{1,2})\s*[:–—-]/i);
    return m ? m[1].toUpperCase() : '';
  }
  const m = topicOrTitle.trim().match(/^(S\d{1,2})\s*[:–—-]/i);
  return m ? m[1].toUpperCase() : '';
}

/**
 * Formats a LOCF syllabus session entry without duplicating its session identifier or altering wording.
 */
export function formatSessionDisplay(
  topic: Pick<SyllabusTopic, 'sessionCode' | 'title'>
): { sessionCode: string; content: string; fullLabel: string } {
  const sessionCode = extractSessionCode(topic);
  const rawTitle = (topic.title ?? '').trim();
  const stripped = sessionCode
    ? rawTitle.replace(new RegExp(`^${sessionCode}\\s*[:–—-]\\s*`, 'i'), '').trim()
    : rawTitle;
  const content = stripped || rawTitle;
  const fullLabel = sessionCode ? `${sessionCode}: ${content}` : content;
  return { sessionCode, content, fullLabel };
}

export interface NormalizedCloAcademicFields {
  depth: string;
  cloLevel: string;
  expectedProficiency: number | null;
  expectedAttainment: number | null;
}

/**
 * Extracts structured Depth of Attainment, CLO Level (L), Expected Proficiency (EP %),
 * and Expected Attainment (EA %) from a CLO or saved QuestionRecord.
 * Supports both new structured fields and legacy combined strings without fabricating missing values.
 */
export function extractCloAcademicFields(
  source:
    | Partial<
        Pick<
          CLODefinition,
          'depthOfAttainment' | 'cloLevel' | 'expectedProficiency' | 'expectedAttainment'
        >
      >
    | null
    | undefined
): NormalizedCloAcademicFields {
  if (!source) {
    return { depth: '', cloLevel: '', expectedProficiency: null, expectedAttainment: null };
  }

  let depth = (source.depthOfAttainment ?? '').trim();
  let cloLevel = (source.cloLevel ?? '').trim();
  let ep: number | null =
    typeof source.expectedProficiency === 'number' && !Number.isNaN(source.expectedProficiency)
      ? source.expectedProficiency
      : null;
  let ea: number | null =
    typeof source.expectedAttainment === 'number' && !Number.isNaN(source.expectedAttainment)
      ? source.expectedAttainment
      : null;

  // Gracefully decompose legacy combined strings like "K(C), KH(D) · L2 · EP 60% / EA 60%"
  if (depth.includes('·')) {
    const parts = depth
      .split('·')
      .map((p) => p.trim())
      .filter(Boolean);
    const remainingDepthParts: string[] = [];

    for (const part of parts) {
      const levelMatch = part.match(/^L(\d+)$/i);
      const epEaMatch = part.match(/^EP\s*(\d{1,3})%?\s*\/\s*EA\s*(\d{1,3})%?$/i);
      if (levelMatch) {
        if (!cloLevel) cloLevel = `L${levelMatch[1]}`;
      } else if (epEaMatch) {
        if (ep === null) ep = parseInt(epEaMatch[1], 10);
        if (ea === null) ea = parseInt(epEaMatch[2], 10);
      } else {
        remainingDepthParts.push(part);
      }
    }
    depth = remainingDepthParts.join(' · ');
  }

  // Normalize compact depth tokens (e.g. "K(C), KH(D)" -> "K (C), KH (D)") for consistent LOCF display
  if (depth) {
    depth = depth
      .replace(/\b(K|KH|SH|D)\((C|D|I|O)\)/g, '$1 ($2)')
      .replace(/\s+/g, ' ')
      .trim();
  }

  if (cloLevel && /^\d+$/.test(cloLevel)) {
    cloLevel = `L${cloLevel}`;
  }

  return {
    depth,
    cloLevel,
    expectedProficiency: ep,
    expectedAttainment: ea,
  };
}

