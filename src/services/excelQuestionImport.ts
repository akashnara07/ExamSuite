import ExcelJS from 'exceljs';
import type {
  AssessmentLevel,
  AuthUser,
  CLODefinition,
  ExamSection,
  McqOption,
  McqOptionKey,
  QuestionRecord,
  Subject,
  SyllabusTopic,
  SyllabusUnit,
  UnitNumber,
} from '../types/exam';
import {
  ASSESSMENT_LEVELS,
  deriveQuestionFormat,
  extractCloAcademicFields,
  formatSessionDisplay,
  getSectionMarksForSubject,
  isMcqMarks,
  MCQ_OPTION_KEYS,
  ROMAN_UNITS,
  toRomanNumeral,
  unitLabel,
} from '../rules/pci2026';
import {
  buildPendingVerification,
  buildVerificationCurriculumRef,
  buildVerificationJobId,
  computeVerificationInputHash,
  selectDuplicateCandidates,
} from './alignmentService';
import { extractPlainTextFromHtml, sanitizeAcademicHtml } from '../utils/richText';

export const EXCEL_TEMPLATE_VERSION = 'SRMCOP-QB-EXCEL-V1';
const TEMPLATE_ENTRY_ROWS = 200;
const METADATA_SHEET_NAME = '_CurriculumRef';
const INSTRUCTIONS_SHEET_NAME = 'Instructions';

export interface SectionWorksheetConfig {
  section: ExamSection;
  sheetName: string;
  shortLabel: string;
  actionLabel: string;
  marks: number;
  isMcq: boolean;
}

export function getSectionWorksheetConfig(
  subject: Subject,
  section: ExamSection
): SectionWorksheetConfig {
  const sectionMarks = getSectionMarksForSubject(subject.credits);
  const marks = sectionMarks[section];
  const isMcq = isMcqMarks(marks);

  if (section === 'A') {
    return {
      section: 'A',
      sheetName: isMcq ? 'Section A - MCQ' : 'Section A - Very Short',
      shortLabel: isMcq ? 'MCQ' : 'Very Short Answer',
      actionLabel: isMcq ? 'Import MCQs' : 'Import Very Short Questions',
      marks,
      isMcq,
    };
  }
  if (section === 'B') {
    return {
      section: 'B',
      sheetName: isMcq ? 'Section B - MCQ' : 'Section B - Short Answer',
      shortLabel: isMcq ? 'MCQ' : 'Short Answer',
      actionLabel: isMcq ? 'Import MCQs' : 'Import Short Answer Questions',
      marks,
      isMcq,
    };
  }
  return {
    section: 'C',
    sheetName: isMcq ? 'Section C - MCQ' : 'Section C - Long Answer',
    shortLabel: isMcq ? 'MCQ' : 'Long Answer',
    actionLabel: isMcq ? 'Import MCQs' : 'Import Long Answer Questions',
    marks,
    isMcq,
  };
}

export function formatUnitDropdownOption(unit: SyllabusUnit): string {
  const base = unitLabel(unit.unitNumber);
  const title = (unit.title || '').trim().replace(/\s+/g, ' ');
  if (!title) return base;
  const truncated = title.length > 90 ? `${title.slice(0, 87)}...` : title;
  return `${base} - ${truncated}`;
}

export function formatTopicDropdownOption(topic: SyllabusTopic): string {
  const disp = formatSessionDisplay(topic);
  const label = disp.fullLabel.trim().replace(/\s+/g, ' ');
  return label.length > 180 ? `${label.slice(0, 177)}...` : label;
}

export function formatCloDropdownOption(clo: CLODefinition): string {
  const code = clo.code.trim();
  const stmt = (clo.statement || '').trim().replace(/\s+/g, ' ');
  if (!stmt) return code;
  const combined = `${code} - ${stmt}`;
  return combined.length > 160 ? `${combined.slice(0, 157)}...` : combined;
}

/**
 * Deterministic fingerprint for duplicate-upload protection (never overwrites existing questions
 * and prevents accidental duplicate creation if faculty retries after a timeout).
 */
export function computeQuestionImportHash(params: {
  subjectId: string;
  section: ExamSection;
  marks: number;
  text: string;
  mcqOptions?: McqOption[];
}): string {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const payload = JSON.stringify({
    s: params.subjectId,
    sec: params.section,
    m: params.marks,
    t: norm(params.text),
    o: params.mcqOptions ? params.mcqOptions.map((o) => `${o.key}:${norm(o.text)}`) : [],
  });
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < payload.length; i++) {
    const ch = payload.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `qimp_${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

/**
 * Plain-text Instructions guide for the "Download Instructions" button and the Instructions sheet.
 */
export function buildExcelImportInstructionsLines(
  subject: Subject,
  primarySection: ExamSection
): { heading: string; bullets: string[] }[] {
  const cfgA = getSectionWorksheetConfig(subject, 'A');
  const cfgB = getSectionWorksheetConfig(subject, 'B');
  const cfgC = getSectionWorksheetConfig(subject, 'C');
  const primaryCfg = getSectionWorksheetConfig(subject, primarySection);

  return [
    {
      heading: '1. Subject & Examination Context (System Locked)',
      bullets: [
        `Subject: ${subject.code} – ${subject.name}`,
        `Programme / Regulation: ${subject.programme || 'Configured'} · ${subject.regulation || 'Configured'} · Academic Year: ${subject.academicYear || 'Active'}`,
        `Year / Semester / Credits: Year ${toRomanNumeral(subject.year)} · Semester ${toRomanNumeral(subject.semester)} · ${subject.credits} Credits`,
        `Primary Selected Section: Section ${primaryCfg.section} (${primaryCfg.shortLabel}, ${primaryCfg.marks} ${primaryCfg.marks === 1 ? 'Mark' : 'Marks'} per question)`,
        `Configured Marks Pattern: Section A = ${cfgA.marks}M | Section B = ${cfgB.marks}M | Section C = ${cfgC.marks}M. Marks cannot be changed through Excel.`,
      ],
    },
    {
      heading: '2. How to Enter Questions',
      bullets: [
        `Enter one question per row starting at Row 7 in the "${primaryCfg.sheetName}" worksheet.`,
        'All three section worksheets are included for this subject; the active import screen imports from your currently selected section worksheet.',
        'Do not modify or delete the locked header rows (Rows 1–6) or the hidden curriculum reference worksheet.',
        'Do not add manual Marks, Question Type, or PO/PSO columns — marks and PO/PSO mappings are automatically populated from official curriculum records.',
      ],
    },
    {
      heading: '3. Required & Optional Fields',
      bullets: [
        'Section A (1-Mark MCQ): Question Statement, Option A, Option B, Option C, Option D, Correct Answer (A/B/C/D), Unit, Syllabus Content (LOCF), Assessment Level (L1/L2/L3), and CLO are mandatory. Explanation / Faculty Note is optional.',
        'Section B (Short Answer) & Section C (Long Answer): Question Statement, Unit, Syllabus Content (LOCF), Assessment Level (L1/L2/L3), and CLO are mandatory. Explanation / Faculty Note is optional.',
        'Correct Answer and Explanation / Faculty Note are strictly faculty-only and never appear on student-facing examination papers or PDFs.',
      ],
    },
    {
      heading: '4. Allowed Assessment Levels (LOCF)',
      bullets: [
        `L1 – ${ASSESSMENT_LEVELS.L1.label}`,
        `L2 – ${ASSESSMENT_LEVELS.L2.label}`,
        `L3 – ${ASSESSMENT_LEVELS.L3.label}`,
      ],
    },
    {
      heading: '5. Selecting Units, Syllabus Content (LOCF), and CLOs',
      bullets: [
        'First select a Unit from the dropdown list (populated directly from this subject’s published Firestore curriculum).',
        'Next open the Syllabus Content (LOCF) dropdown — Excel dynamically filters the sessions/topics belonging strictly to the selected Unit.',
        'Select the official Course Outcome (CLO) from the CLO dropdown. Associated PO/PSO IDs and correlation values will be populated automatically during import.',
        'If a session-to-CLO link is not preconfigured, select the official CLO manually from the subject’s CLO dropdown.',
      ],
    },
    {
      heading: '6. Scientific Formatting, Equations & Special Content',
      bullets: [
        'Supported Excel formatting preserved on import: bold, italic, underline, strikethrough, subscripts, superscripts, line breaks (Alt+Enter), Unicode Greek letters (α, β, γ, Δ, μ), chemical formulae (H₂SO₄, C₆H₁₂O₆), and mathematical symbols (±, ≤, ≥, →, ⇌).',
        'Embedded Excel drawings, chemical structure pictures, or native Office equation objects cannot be automatically converted; affected rows are flagged with a warning so you can refine them in the Question Bank scientific rich-text editor after import.',
      ],
    },
    {
      heading: '7. Uploading the Completed Workbook',
      bullets: [
        'Save the file in standard Excel Workbook (.xlsx) format.',
        'Return to SRMCOP ExamSuite → Question Bank → Section Import page and click "Upload Completed Excel".',
        'Review the validation preview, download the error report if any rows need correction, and confirm "Import Valid Questions" to save into the common departmental Question Bank.',
      ],
    },
  ];
}

export function generateInstructionsPlainText(
  subject: Subject,
  primarySection: ExamSection
): string {
  const sections = buildExcelImportInstructionsLines(subject, primarySection);
  const lines: string[] = [
    'SRMCOP ExamSuite — Excel Question Bank Import Instructions',
    `Template Version: ${EXCEL_TEMPLATE_VERSION}`,
    '====================================================================',
    '',
  ];
  for (const sec of sections) {
    lines.push(sec.heading);
    lines.push('-'.repeat(sec.heading.length));
    for (const b of sec.bullets) {
      lines.push(`• ${b}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function populateSectionWorksheet(params: {
  workbook: ExcelJS.Workbook;
  subject: Subject;
  config: SectionWorksheetConfig;
  unitCount: number;
  cloCount: number;
  unitNamedRanges: Map<UnitNumber, string>;
}): ExcelJS.Worksheet {
  const { workbook, subject, config, unitCount, cloCount, unitNamedRanges } = params;
  const sheet = workbook.addWorksheet(config.sheetName, {
    views: [{ state: 'frozen', ySplit: 6 }],
  });

  const colCount = config.isMcq ? 11 : 6;
  const lastColLetter = config.isMcq ? 'K' : 'F';

  // Metadata banner rows 1-5 (locked)
  sheet.mergeCells(`A1:${lastColLetter}1`);
  const r1 = sheet.getCell('A1');
  r1.value = `SRMCOP ExamSuite — Question Bank Excel Template (${config.sheetName})`;
  r1.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FF172554' } };
  r1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE9F2FF' } };
  r1.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  sheet.getRow(1).height = 26;

  sheet.mergeCells(`A2:${lastColLetter}2`);
  const r2 = sheet.getCell('A2');
  r2.value = `Subject: ${subject.code} – ${subject.name}   |   Programme: ${subject.programme || 'N/A'}   |   Regulation: ${subject.regulation || 'N/A'}`;
  r2.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E3A8A' } };
  r2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F8FF' } };
  r2.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  sheet.getRow(2).height = 20;

  sheet.mergeCells(`A3:${lastColLetter}3`);
  const r3 = sheet.getCell('A3');
  r3.value = `Academic Year: ${subject.academicYear || 'Active'}   |   Year ${toRomanNumeral(subject.year)} · Semester ${toRomanNumeral(subject.semester)}   |   Credits: ${subject.credits}   |   Template Version: ${EXCEL_TEMPLATE_VERSION}`;
  r3.font = { name: 'Calibri', size: 9.5, color: { argb: 'FF475569' } };
  r3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
  r3.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  sheet.getRow(3).height = 19;

  sheet.mergeCells(`A4:${lastColLetter}4`);
  const r4 = sheet.getCell('A4');
  r4.value = `Section ${config.section} (${config.shortLabel})   |   Applicable Marks: ${config.marks} ${config.marks === 1 ? 'Mark' : 'Marks'} per Question (System-Locked)   |   Enter questions starting at Row 7.`;
  r4.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF4338CA' } };
  r4.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F0FF' } };
  r4.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  sheet.getRow(4).height = 20;

  sheet.mergeCells(`A5:${lastColLetter}5`);
  const r5 = sheet.getCell('A5');
  r5.value =
    'Required columns are marked with *. Select Unit first so the Syllabus Content (LOCF) dropdown filters to that Unit. PO/PSO mappings are auto-populated from official curriculum data.';
  r5.font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF64748B' } };
  r5.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  sheet.getRow(5).height = 18;

  // Header row (Row 6)
  const headers = config.isMcq
    ? [
        'Question Statement *',
        'Option A *',
        'Option B *',
        'Option C *',
        'Option D *',
        'Correct Answer (A/B/C/D) *',
        'Unit *',
        'Syllabus Content (LOCF) *',
        'Assessment Level (L1/L2/L3) *',
        'CLO *',
        'Explanation / Faculty Note',
      ]
    : [
        'Question Statement *',
        'Unit *',
        'Syllabus Content (LOCF) *',
        'Assessment Level (L1/L2/L3) *',
        'CLO *',
        'Explanation / Faculty Note',
      ];

  const colWidths = config.isMcq
    ? [48, 24, 24, 24, 24, 22, 28, 42, 24, 34, 34]
    : [56, 30, 46, 26, 36, 38];

  sheet.columns = headers.map((h, i) => ({
    key: `c${i + 1}`,
    width: colWidths[i],
  }));

  const headerRow = sheet.getRow(6);
  headerRow.height = 28;
  headers.forEach((h, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = h;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E499B' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF1E3A8A' } },
      bottom: { style: 'medium', color: { argb: 'FF1E3A8A' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });

  // Unlock rows 7..(7 + TEMPLATE_ENTRY_ROWS - 1) and attach Excel data validations
  const startRow = 7;
  const endRow = startRow + TEMPLATE_ENTRY_ROWS - 1;
  const unitColIdx = config.isMcq ? 7 : 2;
  const unitColLetter = config.isMcq ? 'G' : 'B';
  const topicColIdx = config.isMcq ? 8 : 3;
  const levelColIdx = config.isMcq ? 9 : 4;
  const cloColIdx = config.isMcq ? 10 : 5;
  const hasAnyTopics = unitNamedRanges.size > 0;

  for (let r = startRow; r <= endRow; r++) {
    const row = sheet.getRow(r);
    row.height = 24;
    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      cell.protection = { locked: false };
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
      cell.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
      cell.border = {
        top: { style: 'hair', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } },
        left: { style: 'hair', color: { argb: 'FFE2E8F0' } },
        right: { style: 'hair', color: { argb: 'FFE2E8F0' } },
      };
    }

    // Correct Answer validation (MCQ only)
    if (config.isMcq) {
      row.getCell(6).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [`${METADATA_SHEET_NAME}!$E$2:$E$5`],
        showErrorMessage: true,
        errorStyle: 'stop',
        errorTitle: 'Invalid Correct Answer',
        error: 'Select exactly one correct option: A, B, C, or D.',
      };
    }

    // Unit validation
    if (unitCount > 0) {
      row.getCell(unitColIdx).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [`${METADATA_SHEET_NAME}!$A$2:$A$${unitCount + 1}`],
        showErrorMessage: true,
        errorStyle: 'stop',
        errorTitle: 'Invalid Unit',
        error: 'Select a valid Syllabus Unit configured for this subject.',
      };
    }

    // Dependent Syllabus Content (LOCF) validation filtered by selected Unit
    if (unitCount > 0 && hasAnyTopics) {
      row.getCell(topicColIdx).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [
          `=INDIRECT(VLOOKUP(${unitColLetter}${r},${METADATA_SHEET_NAME}!$A$2:$B$${unitCount + 1},2,FALSE))`,
        ],
        showErrorMessage: true,
        errorStyle: 'warning',
        errorTitle: 'Syllabus Content Validation',
        error: 'Select an official LOCF Syllabus Content session belonging to the chosen Unit.',
      };
    }

    // Assessment Level validation (L1, L2, L3)
    row.getCell(levelColIdx).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`${METADATA_SHEET_NAME}!$C$2:$C$4`],
      showErrorMessage: true,
      errorStyle: 'stop',
      errorTitle: 'Invalid Assessment Level',
      error: 'Select L1, L2, or L3.',
    };

    // CLO validation (only official subject CLOs)
    if (cloCount > 0) {
      row.getCell(cloColIdx).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [`${METADATA_SHEET_NAME}!$D$2:$D$${cloCount + 1}`],
        showErrorMessage: true,
        errorStyle: 'stop',
        errorTitle: 'Invalid CLO',
        error: 'Select an official Course Outcome (CLO) defined for this subject.',
      };
    }
  }

  return sheet;
}

/**
 * Generates a real `.xlsx` workbook dynamically populated with the selected subject's actual
 * Firestore curriculum (Units, Unit-dependent LOCF Syllabus Content, CLOs, and locked section marks).
 * Contains the 3 section worksheets (primary selected section first), an Instructions sheet,
 * and a hidden `_CurriculumRef` validation & metadata worksheet.
 */
export async function generateQuestionBankExcelTemplate(
  subject: Subject,
  primarySection: ExamSection
): Promise<{ buffer: ArrayBuffer; fileName: string }> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SRMCOP ExamSuite';
  workbook.created = new Date();
  workbook.modified = new Date();

  const sortedUnits = [...subject.units].sort((a, b) => a.unitNumber - b.unitNumber);
  const clos = [...subject.clos];
  const sectionMarks = getSectionMarksForSubject(subject.credits);

  // Build section order so the selected section worksheet opens first
  const allSections: ExamSection[] = ['A', 'B', 'C'];
  const orderedSections: ExamSection[] = [
    primarySection,
    ...allSections.filter((s) => s !== primarySection),
  ];

  // Track which units have non-empty topic lists for Defined Names
  const unitNamedRanges = new Map<UnitNumber, string>();
  for (const unit of sortedUnits) {
    if (unit.topics.length > 0) {
      unitNamedRanges.set(unit.unitNumber, `UNIT_${unit.unitNumber}_TOPICS`);
    }
  }

  // 1. Add the 3 Section Worksheets (Primary first)
  const createdSectionSheets: ExcelJS.Worksheet[] = [];
  for (const sec of orderedSections) {
    const cfg = getSectionWorksheetConfig(subject, sec);
    const sheet = populateSectionWorksheet({
      workbook,
      subject,
      config: cfg,
      unitCount: sortedUnits.length,
      cloCount: clos.length,
      unitNamedRanges,
    });
    createdSectionSheets.push(sheet);
  }

  // 2. Add Instructions Worksheet
  const instSheet = workbook.addWorksheet(INSTRUCTIONS_SHEET_NAME);
  instSheet.columns = [
    { key: 'a', width: 32 },
    { key: 'b', width: 92 },
  ];
  instSheet.mergeCells('A1:B1');
  const instTitle = instSheet.getCell('A1');
  instTitle.value = `SRMCOP ExamSuite — Bulk Question Import Instructions (${subject.code})`;
  instTitle.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FF172554' } };
  instTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE9F2FF' } };
  instTitle.alignment = { vertical: 'middle', indent: 1 };
  instSheet.getRow(1).height = 28;

  let instRowCursor = 3;
  const instBlocks = buildExcelImportInstructionsLines(subject, primarySection);
  for (const block of instBlocks) {
    instSheet.mergeCells(`A${instRowCursor}:B${instRowCursor}`);
    const headCell = instSheet.getCell(`A${instRowCursor}`);
    headCell.value = block.heading;
    headCell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF1E3A8A' } };
    headCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    instSheet.getRow(instRowCursor).height = 22;
    instRowCursor++;

    for (const bullet of block.bullets) {
      instSheet.mergeCells(`A${instRowCursor}:B${instRowCursor}`);
      const bCell = instSheet.getCell(`A${instRowCursor}`);
      bCell.value = `• ${bullet}`;
      bCell.font = { name: 'Calibri', size: 10, color: { argb: 'FF334155' } };
      bCell.alignment = { wrapText: true, vertical: 'top', indent: 1 };
      instSheet.getRow(instRowCursor).height = bullet.length > 105 ? 32 : 20;
      instRowCursor++;
    }
    instRowCursor++;
  }

  // 3. Add Hidden Curriculum Reference & Metadata Worksheet
  const refSheet = workbook.addWorksheet(METADATA_SHEET_NAME, { state: 'hidden' });
  refSheet.getRow(1).values = [
    'UnitOption',
    'UnitTopicRange',
    'AssessmentLevel',
    'CloOption',
    'CorrectAnswer',
    'Unit1Topics',
    'Unit2Topics',
    'Unit3Topics',
    'Unit4Topics',
    'Unit5Topics',
    '',
    'MetaKey',
    'MetaValue',
  ];

  // Units (Col A & Col B)
  sortedUnits.forEach((unit, idx) => {
    const r = idx + 2;
    refSheet.getCell(`A${r}`).value = formatUnitDropdownOption(unit);
    refSheet.getCell(`B${r}`).value =
      unitNamedRanges.get(unit.unitNumber) ?? 'EMPTY_TOPICS';
  });

  // Assessment Levels (Col C)
  (['L1', 'L2', 'L3'] as AssessmentLevel[]).forEach((lvl, idx) => {
    refSheet.getCell(`C${idx + 2}`).value = lvl;
  });

  // Official CLOs (Col D)
  clos.forEach((clo, idx) => {
    refSheet.getCell(`D${idx + 2}`).value = formatCloDropdownOption(clo);
  });

  // Correct Answer keys (Col E)
  MCQ_OPTION_KEYS.forEach((key, idx) => {
    refSheet.getCell(`E${idx + 2}`).value = key;
  });

  // Per-Unit LOCF Syllabus Content lists (Cols F-J) + Workbook Defined Names
  const unitColLetters: Record<UnitNumber, string> = {
    1: 'F',
    2: 'G',
    3: 'H',
    4: 'I',
    5: 'J',
  };
  for (const unit of sortedUnits) {
    const colLetter = unitColLetters[unit.unitNumber];
    if (!colLetter || unit.topics.length === 0) continue;
    unit.topics.forEach((topic, idx) => {
      refSheet.getCell(`${colLetter}${idx + 2}`).value = formatTopicDropdownOption(topic);
    });
    const rangeName = unitNamedRanges.get(unit.unitNumber);
    if (rangeName) {
      workbook.definedNames.add(
        `${METADATA_SHEET_NAME}!$${colLetter}$2:$${colLetter}$${unit.topics.length + 1}`,
        rangeName
      );
    }
  }
  // Empty fallback defined name in case a unit has no configured topics yet
  refSheet.getCell('K2').value = '';
  workbook.definedNames.add(`${METADATA_SHEET_NAME}!$K$2:$K$2`, 'EMPTY_TOPICS');

  // Authoritative Metadata Key-Value Pairs (Cols L & M)
  const metadataPairs: [string, string][] = [
    ['template_version', EXCEL_TEMPLATE_VERSION],
    ['subject_id', subject.id],
    ['subject_code', subject.code],
    ['subject_name', subject.name],
    ['programme', subject.programme || ''],
    ['regulation', subject.regulation || ''],
    ['academic_year', subject.academicYear || ''],
    ['year', String(subject.year)],
    ['semester', String(subject.semester)],
    ['credits', String(subject.credits)],
    ['primary_section', primarySection],
    ['section_a_marks', String(sectionMarks.A)],
    ['section_b_marks', String(sectionMarks.B)],
    ['section_c_marks', String(sectionMarks.C)],
    ['generated_at', new Date().toISOString()],
  ];
  metadataPairs.forEach(([k, v], idx) => {
    refSheet.getCell(`L${idx + 2}`).value = k;
    refSheet.getCell(`M${idx + 2}`).value = v;
  });

  // Protect header/reference sheets while keeping entry cells editable
  for (const sheet of createdSectionSheets) {
    await sheet.protect('', {
      selectLockedCells: true,
      selectUnlockedCells: true,
      formatCells: true,
      formatRows: true,
      formatColumns: true,
      insertRows: false,
      deleteRows: false,
    });
  }
  await instSheet.protect('', {
    selectLockedCells: true,
    selectUnlockedCells: true,
  });
  await refSheet.protect('', {
    selectLockedCells: false,
    selectUnlockedCells: false,
  });

  const rawBuffer = await workbook.xlsx.writeBuffer();
  const arrayBuffer =
    rawBuffer instanceof ArrayBuffer
      ? rawBuffer
      : (rawBuffer as Uint8Array).buffer.slice(
          (rawBuffer as Uint8Array).byteOffset,
          (rawBuffer as Uint8Array).byteOffset + (rawBuffer as Uint8Array).byteLength
        );

  const safeCode = subject.code.replace(/[^A-Za-z0-9_-]+/g, '_');
  const fileName = `SRMCOP_QB_${safeCode}_Section_${primarySection}_Template.xlsx`;
  return { buffer: arrayBuffer as ArrayBuffer, fileName };
}

// =============================================================================
// PARSING, RICH-TEXT CONVERSION & CURRICULUM VALIDATION
// =============================================================================

export type ExcelRowValidationStatus = 'valid' | 'warning' | 'error';

export interface ParsedExcelQuestionRow {
  excelRowNumber: number;
  status: ExcelRowValidationStatus;
  errors: string[];
  warnings: string[];
  isDuplicateInFile: boolean;
  isDuplicateInBank: boolean;
  similarBankQuestionIds: string[];
  hasUnsupportedContentFlag: boolean;
  // Raw & parsed question text + rich HTML
  rawQuestionText: string;
  text: string;
  formattedHtml?: string;
  // MCQ fields (Section A / 1-mark)
  mcqOptions?: McqOption[];
  correctOption?: McqOptionKey | null;
  rawCorrectAnswer?: string;
  // Faculty-only note / explanation
  explanationOrNote?: string;
  // Resolved curriculum entities (strictly from Subject in Firestore)
  rawUnit: string;
  unitNumber: UnitNumber | null;
  rawTopic: string;
  resolvedTopic: SyllabusTopic | null;
  rawAssessmentLevel: string;
  assessmentLevel: AssessmentLevel | null;
  rawClo: string;
  resolvedClo: CLODefinition | null;
  // System-inherited fields
  section: ExamSection;
  marks: number;
  importContentHash: string;
}

export interface WorkbookMetadataRead {
  templateVersion: string | null;
  subjectId: string | null;
  subjectCode: string | null;
  subjectName: string | null;
  programme: string | null;
  regulation: string | null;
  academicYear: string | null;
  credits: number | null;
  primarySection: ExamSection | null;
}

export interface ExcelWorkbookParseResult {
  fileName: string;
  sheetNameUsed: string | null;
  metadata: WorkbookMetadataRead;
  structuralErrors: string[];
  structuralWarnings: string[];
  totalDetectedRows: number;
  emptyRowsSkipped: number;
  validCount: number;
  warningCount: number;
  errorCount: number;
  duplicateCount: number;
  rows: ParsedExcelQuestionRow[];
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function textWithLineBreaksToHtml(raw: string): string {
  return escapeHtml(raw).replace(/\r\n|\r|\n/g, '<br />');
}

interface ExtractedCellContent {
  plainText: string;
  formattedHtml?: string;
  warnings: string[];
  errors: string[];
  hasUnsupportedContent: boolean;
}

/**
 * Extracts text and supported scientific rich-text formatting from an ExcelJS cell
 * without silently losing formulas, errors, superscripts/subscripts, or Unicode symbols.
 */
function extractCellRichContent(cell: ExcelJS.Cell | undefined, fieldLabel: string): ExtractedCellContent {
  if (!cell || cell.value === null || cell.value === undefined) {
    return { plainText: '', warnings: [], errors: [], hasUnsupportedContent: false };
  }

  const val = cell.value;
  const warnings: string[] = [];
  const errors: string[] = [];
  let hasUnsupportedContent = false;

  // Formula / Error objects
  if (typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
    if ('error' in val && typeof val.error === 'string') {
      errors.push(`${fieldLabel} contains an Excel formula error (${val.error}).`);
      return { plainText: '', warnings, errors, hasUnsupportedContent: true };
    }

    if ('formula' in val || 'sharedFormula' in val) {
      const fVal = val as ExcelJS.CellFormulaValue;
      const result = fVal.result;
      hasUnsupportedContent = true;
      if (result && typeof result === 'object' && 'error' in result) {
        errors.push(`${fieldLabel} formula evaluated to an error (${String(result.error)}).`);
        return { plainText: '', warnings, errors, hasUnsupportedContent: true };
      }
      if (result !== undefined && result !== null && String(result).trim().length > 0) {
        const evaluated = String(result).trim();
        warnings.push(
          `${fieldLabel} uses an Excel formula; imported evaluated value. Verify formatting in the scientific editor if needed.`
        );
        return {
          plainText: evaluated,
          formattedHtml: undefined,
          warnings,
          errors,
          hasUnsupportedContent: true,
        };
      }
      errors.push(
        `${fieldLabel} contains an un-evaluated Excel formula with no cached text value. Save the workbook in Excel or replace with plain/formatted text.`
      );
      return { plainText: '', warnings, errors, hasUnsupportedContent: true };
    }

    if ('richText' in val && Array.isArray(val.richText)) {
      let hasMarkup = false;
      const htmlParts: string[] = [];
      const plainParts: string[] = [];

      for (const run of val.richText) {
        const chunk = typeof run.text === 'string' ? run.text : '';
        if (!chunk) continue;
        plainParts.push(chunk);
        let segment = textWithLineBreaksToHtml(chunk);
        const font = run.font;
        if (font) {
          if (font.vertAlign === 'superscript') {
            segment = `<sup>${segment}</sup>`;
            hasMarkup = true;
          } else if (font.vertAlign === 'subscript') {
            segment = `<sub>${segment}</sub>`;
            hasMarkup = true;
          }
          if (font.underline) {
            segment = `<u>${segment}</u>`;
            hasMarkup = true;
          }
          if (font.strike) {
            segment = `<s>${segment}</s>`;
            hasMarkup = true;
          }
          if (font.italic) {
            segment = `<em>${segment}</em>`;
            hasMarkup = true;
          }
          if (font.bold) {
            segment = `<strong>${segment}</strong>`;
            hasMarkup = true;
          }
        }
        htmlParts.push(segment);
      }

      const rawPlain = plainParts.join('').trim();
      const hasNewline = /\r|\n/.test(rawPlain);
      if (hasNewline) hasMarkup = true;

      let formattedHtml: string | undefined;
      if (hasMarkup && rawPlain) {
        const paragraphs = htmlParts
          .join('')
          .split(/(?:<br \/>){2,}/)
          .map((p) => p.trim())
          .filter(Boolean);
        const rawHtml =
          paragraphs.length > 1
            ? paragraphs.map((p) => `<p>${p}</p>`).join('')
            : `<p>${htmlParts.join('')}</p>`;
        formattedHtml = sanitizeAcademicHtml(rawHtml) || undefined;
      }

      const finalPlain = formattedHtml
        ? extractPlainTextFromHtml(formattedHtml) || rawPlain
        : rawPlain;

      return {
        plainText: finalPlain.trim(),
        formattedHtml,
        warnings,
        errors,
        hasUnsupportedContent,
      };
    }

    if ('hyperlink' in val && 'text' in val) {
      const linkText = String(val.text ?? '').trim();
      return { plainText: linkText, warnings, errors, hasUnsupportedContent: false };
    }
  }

  // Scalar string / number / boolean / Date
  const rawStr = val instanceof Date ? val.toISOString() : String(val);
  const trimmed = rawStr.trim();
  if (!trimmed) {
    return { plainText: '', warnings: [], errors: [], hasUnsupportedContent: false };
  }

  // Check whole-cell font styles (e.g. cell-level bold, italic, underline, sup/sub)
  const cellFont = cell.font;
  const hasCellStyle = Boolean(
    cellFont &&
      (cellFont.bold ||
        cellFont.italic ||
        cellFont.underline ||
        cellFont.strike ||
        cellFont.vertAlign === 'superscript' ||
        cellFont.vertAlign === 'subscript')
  );
  const hasNewline = /\r|\n/.test(trimmed);

  // Check for raw complex equation or markdown-like table indicators that may need editor verification
  if (/\\(?:frac|int|sum|sqrt|begin\{|ce\{)|\$\$[\s\S]+\$\$/.test(trimmed)) {
    warnings.push(
      `${fieldLabel} contains raw LaTeX/equation markup; preserved verbatim — open in the scientific editor after import to convert to a rendered KaTeX equation.`
    );
    hasUnsupportedContent = true;
  }

  if (hasCellStyle || hasNewline) {
    let segment = textWithLineBreaksToHtml(trimmed);
    if (cellFont?.vertAlign === 'superscript') segment = `<sup>${segment}</sup>`;
    else if (cellFont?.vertAlign === 'subscript') segment = `<sub>${segment}</sub>`;
    if (cellFont?.underline) segment = `<u>${segment}</u>`;
    if (cellFont?.strike) segment = `<s>${segment}</s>`;
    if (cellFont?.italic) segment = `<em>${segment}</em>`;
    if (cellFont?.bold) segment = `<strong>${segment}</strong>`;

    const paragraphs = segment
      .split(/(?:<br \/>){2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    const rawHtml =
      paragraphs.length > 1
        ? paragraphs.map((p) => `<p>${p}</p>`).join('')
        : `<p>${segment}</p>`;
    const cleanHtml = sanitizeAcademicHtml(rawHtml) || undefined;
    return {
      plainText: trimmed,
      formattedHtml: cleanHtml,
      warnings,
      errors,
      hasUnsupportedContent,
    };
  }

  return {
    plainText: trimmed,
    formattedHtml: undefined,
    warnings,
    errors,
    hasUnsupportedContent,
  };
}

function getCellPlainString(cell: ExcelJS.Cell | undefined): string {
  if (!cell || cell.value === null || cell.value === undefined) return '';
  const v = cell.value;
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v).trim();
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    if ('richText' in v && Array.isArray(v.richText)) {
      return v.richText.map((r) => r.text ?? '').join('').trim();
    }
    if ('result' in v && v.result !== undefined && v.result !== null) {
      return String(v.result).trim();
    }
    if ('text' in v && typeof v.text === 'string') {
      return v.text.trim();
    }
  }
  return '';
}

function readWorkbookMetadata(workbook: ExcelJS.Workbook): WorkbookMetadataRead {
  const meta: WorkbookMetadataRead = {
    templateVersion: null,
    subjectId: null,
    subjectCode: null,
    subjectName: null,
    programme: null,
    regulation: null,
    academicYear: null,
    credits: null,
    primarySection: null,
  };

  const refSheet = workbook.getWorksheet(METADATA_SHEET_NAME);
  if (!refSheet) return meta;

  const map = new Map<string, string>();
  refSheet.eachRow((row, rowNum) => {
    if (rowNum < 2) return;
    const k = getCellPlainString(row.getCell(12)).toLowerCase();
    const v = getCellPlainString(row.getCell(13));
    if (k) map.set(k, v);
  });

  meta.templateVersion = map.get('template_version') || null;
  meta.subjectId = map.get('subject_id') || null;
  meta.subjectCode = map.get('subject_code') || null;
  meta.subjectName = map.get('subject_name') || null;
  meta.programme = map.get('programme') || null;
  meta.regulation = map.get('regulation') || null;
  meta.academicYear = map.get('academic_year') || null;
  const creditsRaw = map.get('credits');
  meta.credits = creditsRaw && Number.isFinite(Number(creditsRaw)) ? Number(creditsRaw) : null;
  const secRaw = (map.get('primary_section') || '').toUpperCase();
  meta.primarySection = secRaw === 'A' || secRaw === 'B' || secRaw === 'C' ? secRaw : null;

  return meta;
}

function findWorksheetForSection(
  workbook: ExcelJS.Workbook,
  subject: Subject,
  targetSection: ExamSection
): ExcelJS.Worksheet | null {
  const cfg = getSectionWorksheetConfig(subject, targetSection);
  const exact = workbook.getWorksheet(cfg.sheetName);
  if (exact) return exact;

  const lowerTarget = `section ${targetSection.toLowerCase()}`;
  for (const ws of workbook.worksheets) {
    const name = ws.name.trim().toLowerCase();
    if (name === METADATA_SHEET_NAME.toLowerCase() || name === INSTRUCTIONS_SHEET_NAME.toLowerCase()) {
      continue;
    }
    if (name.startsWith(lowerTarget) || name.includes(`section ${targetSection.toLowerCase()} `) || name.includes(`section ${targetSection.toLowerCase()}-`) || name.includes(`section ${targetSection.toLowerCase()}–`)) {
      return ws;
    }
  }
  return null;
}

function normalizeHeaderToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\*/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

interface DetectedColumnMap {
  headerRowNumber: number;
  questionCol: number | null;
  optionACol: number | null;
  optionBCol: number | null;
  optionCCol: number | null;
  optionDCol: number | null;
  correctAnswerCol: number | null;
  unitCol: number | null;
  topicCol: number | null;
  levelCol: number | null;
  cloCol: number | null;
  explanationCol: number | null;
  disallowedMarksCol: number | null;
  disallowedPoPsoCols: string[];
}

function detectColumnsInWorksheet(
  worksheet: ExcelJS.Worksheet,
  isMcq: boolean
): DetectedColumnMap | null {
  const maxScan = Math.min(12, worksheet.rowCount || 12);

  for (let r = 1; r <= maxScan; r++) {
    const row = worksheet.getRow(r);
    const map: DetectedColumnMap = {
      headerRowNumber: r,
      questionCol: null,
      optionACol: null,
      optionBCol: null,
      optionCCol: null,
      optionDCol: null,
      correctAnswerCol: null,
      unitCol: null,
      topicCol: null,
      levelCol: null,
      cloCol: null,
      explanationCol: null,
      disallowedMarksCol: null,
      disallowedPoPsoCols: [],
    };

    const colLimit = Math.max(row.cellCount, 15);
    for (let c = 1; c <= colLimit; c++) {
      const rawText = getCellPlainString(row.getCell(c));
      if (!rawText) continue;
      const h = normalizeHeaderToken(rawText);

      if (
        !map.questionCol &&
        (h === 'question statement' ||
          h === 'question' ||
          h === 'question text' ||
          h === 'mcq statement' ||
          h === 'stem')
      ) {
        map.questionCol = c;
      } else if (!map.optionACol && (h === 'option a' || h === 'opt a' || h === 'choice a')) {
        map.optionACol = c;
      } else if (!map.optionBCol && (h === 'option b' || h === 'opt b' || h === 'choice b')) {
        map.optionBCol = c;
      } else if (!map.optionCCol && (h === 'option c' || h === 'opt c' || h === 'choice c')) {
        map.optionCCol = c;
      } else if (!map.optionDCol && (h === 'option d' || h === 'opt d' || h === 'choice d')) {
        map.optionDCol = c;
      } else if (
        !map.correctAnswerCol &&
        (h.startsWith('correct answer') ||
          h === 'correct option' ||
          h === 'answer key' ||
          h === 'answer')
      ) {
        map.correctAnswerCol = c;
      } else if (!map.unitCol && (h === 'unit' || h === 'syllabus unit' || h === 'unit number')) {
        map.unitCol = c;
      } else if (
        !map.topicCol &&
        (h.startsWith('syllabus content') ||
          h === 'locf content' ||
          h === 'locf session' ||
          h === 'syllabus topic' ||
          h === 'topic' ||
          h === 'session')
      ) {
        map.topicCol = c;
      } else if (
        !map.levelCol &&
        (h.startsWith('assessment level') || h === 'level' || h === 'cognitive level' || h === 'bloom level')
      ) {
        map.levelCol = c;
      } else if (!map.cloCol && (h === 'clo' || h === 'course outcome' || h === 'clo code')) {
        map.cloCol = c;
      } else if (
        !map.explanationCol &&
        (h.includes('explanation') || h.includes('faculty note') || h === 'note' || h === 'rationale')
      ) {
        map.explanationCol = c;
      } else if (h === 'marks' || h === 'mark' || h === 'question marks') {
        map.disallowedMarksCol = c;
      } else if (
        h === 'po' ||
        h === 'pso' ||
        h === 'po mapping' ||
        h === 'pso mapping' ||
        h === 'po pso'
      ) {
        map.disallowedPoPsoCols.push(rawText);
      }
    }

    const hitCount = [
      map.questionCol,
      map.unitCol,
      map.topicCol,
      map.levelCol,
      map.cloCol,
      isMcq ? map.optionACol : null,
    ].filter(Boolean).length;

    if (hitCount >= 3) {
      return map;
    }
  }

  return null;
}

function resolveUnitFromCell(rawUnit: string, subject: Subject): SyllabusUnit | null {
  const cleaned = rawUnit.trim();
  if (!cleaned) return null;

  const lower = cleaned.toLowerCase();

  // Direct match against formatted dropdown label
  for (const unit of subject.units) {
    if (formatUnitDropdownOption(unit).toLowerCase() === lower) {
      return unit;
    }
  }

  // Match "Unit I", "Unit II", "Unit 1", "I", "1", or prefix "Unit III - ..."
  const match = cleaned.match(/^(?:unit\s*)?(i{1,3}|iv|v|[1-5])(?:\b|\s*[-–—:])/i);
  if (match) {
    const token = match[1].toUpperCase();
    let num: UnitNumber | null = null;
    if (token === '1' || token === 'I') num = 1;
    else if (token === '2' || token === 'II') num = 2;
    else if (token === '3' || token === 'III') num = 3;
    else if (token === '4' || token === 'IV') num = 4;
    else if (token === '5' || token === 'V') num = 5;

    if (num) {
      return subject.units.find((u) => u.unitNumber === num) ?? null;
    }
  }

  return null;
}

function resolveTopicFromCell(
  rawTopic: string,
  selectedUnit: SyllabusUnit | null,
  subject: Subject
): {
  topic: SyllabusTopic | null;
  belongsToOtherUnit: UnitNumber | null;
} {
  const cleaned = rawTopic.trim();
  if (!cleaned) return { topic: null, belongsToOtherUnit: null };

  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const targetNorm = norm(cleaned);

  // Extract leading session code if present (e.g. "S1", "S12")
  const sessionMatch = cleaned.match(/^(S\d{1,2})\b/i);
  const leadingSession = sessionMatch ? sessionMatch[1].toUpperCase() : null;

  const matchInUnit = (unit: SyllabusUnit): SyllabusTopic | null => {
    for (const t of unit.topics) {
      const disp = formatSessionDisplay(t);
      const dropLabel = formatTopicDropdownOption(t);
      if (
        norm(dropLabel) === targetNorm ||
        norm(disp.fullLabel) === targetNorm ||
        norm(t.title) === targetNorm ||
        norm(t.id) === targetNorm
      ) {
        return t;
      }
      // Match truncated dropdown prefix (first 170 chars)
      if (dropLabel.endsWith('...') && norm(disp.fullLabel).startsWith(norm(dropLabel.slice(0, -3)))) {
        if (targetNorm === norm(dropLabel)) return t;
      }
      if (leadingSession && disp.sessionCode && disp.sessionCode.toUpperCase() === leadingSession) {
        // Verify title part isn't contradicting if provided
        const afterColon = cleaned.replace(/^S\d{1,2}\s*[:\-–—]?\s*/i, '').trim();
        if (
          !afterColon ||
          norm(disp.content).includes(norm(afterColon).slice(0, 40)) ||
          norm(afterColon).includes(norm(disp.content).slice(0, 40))
        ) {
          return t;
        }
      }
    }
    return null;
  };

  if (selectedUnit) {
    const matched = matchInUnit(selectedUnit);
    if (matched) return { topic: matched, belongsToOtherUnit: null };
  }

  // Check if the supplied syllabus content actually belongs to a DIFFERENT unit
  for (const unit of subject.units) {
    if (selectedUnit && unit.unitNumber === selectedUnit.unitNumber) continue;
    const otherMatch = matchInUnit(unit);
    if (otherMatch) {
      return { topic: null, belongsToOtherUnit: unit.unitNumber };
    }
  }

  return { topic: null, belongsToOtherUnit: null };
}

function resolveCloFromCell(rawClo: string, subject: Subject): CLODefinition | null {
  const cleaned = rawClo.trim();
  if (!cleaned) return null;

  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const targetNorm = norm(cleaned);
  const compactTarget = cleaned.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

  for (const clo of subject.clos) {
    if (
      norm(formatCloDropdownOption(clo)) === targetNorm ||
      norm(clo.code) === targetNorm ||
      norm(clo.id) === targetNorm ||
      clo.code.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() === compactTarget
    ) {
      return clo;
    }
  }

  // Match prefix like "CLO-1 - ..." or "CLO 1"
  const prefixMatch = cleaned.match(/^(CLO\s*-?\s*\d+)/i);
  if (prefixMatch) {
    const prefixCompact = prefixMatch[1].replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    for (const clo of subject.clos) {
      if (clo.code.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() === prefixCompact) {
        return clo;
      }
    }
  }

  return null;
}

/**
 * Parses and strictly validates an uploaded `.xlsx` workbook for the active Subject & Section.
 * Never mutates Firestore and never silently modifies faculty-entered text to pass validation.
 */
export async function parseAndValidateQuestionExcelWorkbook(params: {
  buffer: ArrayBuffer;
  fileName: string;
  subject: Subject;
  targetSection: ExamSection;
  existingQuestions: QuestionRecord[];
}): Promise<ExcelWorkbookParseResult> {
  const { buffer, fileName, subject, targetSection, existingQuestions } = params;
  const config = getSectionWorksheetConfig(subject, targetSection);
  const structuralErrors: string[] = [];
  const structuralWarnings: string[] = [];

  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch (err) {
    return {
      fileName,
      sheetNameUsed: null,
      metadata: {
        templateVersion: null,
        subjectId: null,
        subjectCode: null,
        subjectName: null,
        programme: null,
        regulation: null,
        academicYear: null,
        credits: null,
        primarySection: null,
      },
      structuralErrors: [
        `Unable to read "${fileName}" as a valid Excel (.xlsx) workbook: ${
          err instanceof Error ? err.message : 'Corrupted or unsupported file format.'
        }`,
      ],
      structuralWarnings: [],
      totalDetectedRows: 0,
      emptyRowsSkipped: 0,
      validCount: 0,
      warningCount: 0,
      errorCount: 0,
      duplicateCount: 0,
      rows: [],
    };
  }

  const metadata = readWorkbookMetadata(workbook);

  // Validate template version & subject context metadata
  if (!metadata.templateVersion) {
    structuralErrors.push(
      'Missing SRMCOP ExamSuite template metadata worksheet (_CurriculumRef). Please download and use the official empty Excel template for this subject.'
    );
  } else if (metadata.templateVersion !== EXCEL_TEMPLATE_VERSION) {
    structuralErrors.push(
      `Unsupported template version "${metadata.templateVersion}" (expected "${EXCEL_TEMPLATE_VERSION}"). Download a fresh template for this subject.`
    );
  }

  if (metadata.subjectId && metadata.subjectId !== subject.id) {
    structuralErrors.push(
      `Subject mismatch: this workbook was generated for ${metadata.subjectCode || metadata.subjectId} (${metadata.subjectName || 'another subject'}), not ${subject.code} – ${subject.name}.`
    );
  } else if (
    metadata.subjectCode &&
    metadata.subjectCode.trim().toUpperCase() !== subject.code.trim().toUpperCase()
  ) {
    structuralErrors.push(
      `Subject code mismatch: workbook specifies "${metadata.subjectCode}" instead of "${subject.code}".`
    );
  }

  if (
    metadata.programme &&
    subject.programme &&
    metadata.programme.trim().toLowerCase() !== subject.programme.trim().toLowerCase()
  ) {
    structuralErrors.push(
      `Programme mismatch: workbook specifies "${metadata.programme}", active subject is "${subject.programme}".`
    );
  }

  if (
    metadata.regulation &&
    subject.regulation &&
    metadata.regulation.trim().toLowerCase() !== subject.regulation.trim().toLowerCase()
  ) {
    structuralErrors.push(
      `Regulation mismatch: workbook specifies "${metadata.regulation}", active subject is "${subject.regulation}".`
    );
  }

  if (metadata.credits !== null && metadata.credits !== subject.credits) {
    structuralErrors.push(
      `Credits / examination pattern mismatch: workbook was generated for ${metadata.credits} credits, while ${subject.code} is configured for ${subject.credits} credits.`
    );
  }

  const worksheet = findWorksheetForSection(workbook, subject, targetSection);
  if (!worksheet) {
    structuralErrors.push(
      `Required worksheet "${config.sheetName}" for Section ${targetSection} was not found in this workbook.`
    );
    return {
      fileName,
      sheetNameUsed: null,
      metadata,
      structuralErrors,
      structuralWarnings,
      totalDetectedRows: 0,
      emptyRowsSkipped: 0,
      validCount: 0,
      warningCount: 0,
      errorCount: 0,
      duplicateCount: 0,
      rows: [],
    };
  }

  const colMap = detectColumnsInWorksheet(worksheet, config.isMcq);
  if (!colMap) {
    structuralErrors.push(
      `Could not recognize the required column headers in worksheet "${worksheet.name}". Ensure Row 6 headers were not deleted.`
    );
    return {
      fileName,
      sheetNameUsed: worksheet.name,
      metadata,
      structuralErrors,
      structuralWarnings,
      totalDetectedRows: 0,
      emptyRowsSkipped: 0,
      validCount: 0,
      warningCount: 0,
      errorCount: 0,
      duplicateCount: 0,
      rows: [],
    };
  }

  // Check mandatory columns
  const missingCols: string[] = [];
  if (!colMap.questionCol) missingCols.push('Question Statement');
  if (config.isMcq) {
    if (!colMap.optionACol) missingCols.push('Option A');
    if (!colMap.optionBCol) missingCols.push('Option B');
    if (!colMap.optionCCol) missingCols.push('Option C');
    if (!colMap.optionDCol) missingCols.push('Option D');
    if (!colMap.correctAnswerCol) missingCols.push('Correct Answer (A/B/C/D)');
  }
  if (!colMap.unitCol) missingCols.push('Unit');
  if (!colMap.topicCol) missingCols.push('Syllabus Content (LOCF)');
  if (!colMap.levelCol) missingCols.push('Assessment Level (L1/L2/L3)');
  if (!colMap.cloCol) missingCols.push('CLO');

  if (missingCols.length > 0) {
    structuralErrors.push(
      `Missing mandatory column(s) in "${worksheet.name}": ${missingCols.join(', ')}.`
    );
  }

  if (colMap.disallowedMarksCol) {
    structuralWarnings.push(
      `A manual "Marks" column was detected in "${worksheet.name}" and will be ignored — marks are system-locked to ${config.marks} ${config.marks === 1 ? 'mark' : 'marks'} for Section ${targetSection}.`
    );
  }

  if (colMap.disallowedPoPsoCols.length > 0) {
    structuralWarnings.push(
      `Manual PO/PSO column(s) (${colMap.disallowedPoPsoCols.join(', ')}) will be ignored — PO/PSO mappings are automatically populated from official curriculum records.`
    );
  }

  // Identify any embedded worksheet images/drawings and map them to 1-indexed Excel rows
  const imageRows = new Set<number>();
  try {
    const imgs = worksheet.getImages();
    for (const img of imgs) {
      const tlRow = Math.floor(img.range?.tl?.nativeRow ?? -1) + 1;
      const brRow = Math.floor(img.range?.br?.nativeRow ?? tlRow - 1) + 1;
      if (tlRow > 0) {
        for (let rr = tlRow; rr <= Math.max(tlRow, brRow); rr++) {
          imageRows.add(rr);
        }
      }
    }
  } catch {
    // Ignore if workbook has no drawing anchors
  }

  // Build lookup of existing active questions in this subject & section for duplicate prevention
  const activeSubjectQuestions = existingQuestions.filter(
    (q) => q.subjectId === subject.id && !q.archived
  );
  const existingBankHashes = new Set<string>();
  const existingBankNormTexts = new Set<string>();
  for (const q of activeSubjectQuestions) {
    if (q.importContentHash) existingBankHashes.add(q.importContentHash);
    const computed = computeQuestionImportHash({
      subjectId: q.subjectId,
      section: q.section || targetSection,
      marks: q.marks,
      text: q.text,
      mcqOptions: q.mcqOptions,
    });
    existingBankHashes.add(computed);
    existingBankNormTexts.add(q.text.trim().toLowerCase().replace(/\s+/g, ' '));
  }

  const seenInFileHashes = new Map<string, number>();
  const rows: ParsedExcelQuestionRow[] = [];
  let emptyRowsSkipped = 0;

  const firstDataRow = colMap.headerRowNumber + 1;
  const lastRow = worksheet.rowCount;

  for (let r = firstDataRow; r <= lastRow; r++) {
    const row = worksheet.getRow(r);

    // Determine whether this row has any user-entered content in any mapped column
    const relevantCols = [
      colMap.questionCol,
      colMap.optionACol,
      colMap.optionBCol,
      colMap.optionCCol,
      colMap.optionDCol,
      colMap.correctAnswerCol,
      colMap.unitCol,
      colMap.topicCol,
      colMap.levelCol,
      colMap.cloCol,
      colMap.explanationCol,
    ].filter((c): c is number => c !== null);

    const hasAnyValue = relevantCols.some((c) => {
      const v = row.getCell(c).value;
      if (v === null || v === undefined) return false;
      if (typeof v === 'string') return v.trim().length > 0;
      return true;
    });

    if (!hasAnyValue) {
      emptyRowsSkipped++;
      continue;
    }

    const rowErrors: string[] = [];
    const rowWarnings: string[] = [];
    let hasUnsupportedContentFlag = false;

    if (imageRows.has(r)) {
      hasUnsupportedContentFlag = true;
      rowWarnings.push(
        'Embedded image/chemical structure detected in Excel at this row. Images cannot be auto-converted from Excel — open this question in the scientific editor after import to attach the diagram.'
      );
    }

    // 1. Question Statement
    const qExtracted = colMap.questionCol
      ? extractCellRichContent(row.getCell(colMap.questionCol), 'Question Statement')
      : { plainText: '', warnings: [], errors: [], hasUnsupportedContent: false };
    rowErrors.push(...qExtracted.errors);
    rowWarnings.push(...qExtracted.warnings);
    if (qExtracted.hasUnsupportedContent) hasUnsupportedContentFlag = true;

    const text = qExtracted.plainText.trim();
    if (!text) {
      rowErrors.push('Question Statement is required and cannot be empty.');
    } else if (text.length < 6) {
      rowErrors.push('Question Statement is too short (minimum 6 characters).');
    } else if (text.length > 20000) {
      rowErrors.push('Question Statement exceeds the 20,000-character limit.');
    }

    // 2. MCQ Options & Correct Answer (when section is 1-mark MCQ)
    let mcqOptions: McqOption[] | undefined;
    let correctOption: McqOptionKey | null | undefined;
    let rawCorrectAnswer: string | undefined;

    if (config.isMcq) {
      const optColPairs: [McqOptionKey, number | null][] = [
        ['A', colMap.optionACol],
        ['B', colMap.optionBCol],
        ['C', colMap.optionCCol],
        ['D', colMap.optionDCol],
      ];

      const builtOptions: McqOption[] = [];
      const missingOptKeys: McqOptionKey[] = [];

      for (const [optKey, colIdx] of optColPairs) {
        const optEx = colIdx
          ? extractCellRichContent(row.getCell(colIdx), `Option ${optKey}`)
          : { plainText: '', warnings: [], errors: [], hasUnsupportedContent: false };
        rowErrors.push(...optEx.errors);
        rowWarnings.push(...optEx.warnings);
        if (optEx.hasUnsupportedContent) hasUnsupportedContentFlag = true;

        const optText = optEx.plainText.trim();
        if (!optText) {
          missingOptKeys.push(optKey);
        } else if (optText.length > 4000) {
          rowErrors.push(`Option ${optKey} exceeds the 4,000-character limit.`);
        }
        builtOptions.push({
          key: optKey,
          text: optText,
          formattedHtml: optEx.formattedHtml,
        });
      }

      if (missingOptKeys.length > 0) {
        rowErrors.push(`All four MCQ options are mandatory (missing Option ${missingOptKeys.join(', ')}).`);
      }

      // Warn if two MCQ options are identical
      const nonEmptyOptNorms = builtOptions
        .filter((o) => o.text.length > 0)
        .map((o) => o.text.toLowerCase().replace(/\s+/g, ' '));
      if (new Set(nonEmptyOptNorms).size < nonEmptyOptNorms.length) {
        rowWarnings.push('Two or more MCQ options have identical text.');
      }

      mcqOptions = builtOptions;

      rawCorrectAnswer = colMap.correctAnswerCol
        ? getCellPlainString(row.getCell(colMap.correctAnswerCol))
        : '';
      const normAns = rawCorrectAnswer.trim().toUpperCase();
      if (normAns === 'A' || normAns === 'B' || normAns === 'C' || normAns === 'D') {
        correctOption = normAns;
      } else {
        correctOption = null;
        rowErrors.push(
          rawCorrectAnswer
            ? `Correct Answer "${rawCorrectAnswer}" is invalid — enter exactly one of A, B, C, or D.`
            : 'Correct Answer (A/B/C/D) is required for Section A MCQs.'
        );
      }
    }

    // 3. Unit validation against actual subject units
    const rawUnit = colMap.unitCol ? getCellPlainString(row.getCell(colMap.unitCol)) : '';
    const resolvedUnitObj = resolveUnitFromCell(rawUnit, subject);
    if (!rawUnit) {
      rowErrors.push('Unit is required.');
    } else if (!resolvedUnitObj) {
      rowErrors.push(
        `Unit "${rawUnit}" does not match any configured unit for ${subject.code} (available: ${subject.units
          .map((u) => `Unit ${ROMAN_UNITS[u.unitNumber]}`)
          .join(', ') || 'None'}).`
      );
    }

    // 4. Syllabus Content (LOCF) validation against selected Unit
    const rawTopic = colMap.topicCol ? getCellPlainString(row.getCell(colMap.topicCol)) : '';
    const topicResolution = resolveTopicFromCell(rawTopic, resolvedUnitObj, subject);
    const resolvedTopic = topicResolution.topic;

    if (resolvedUnitObj && resolvedUnitObj.topics.length > 0) {
      if (!rawTopic) {
        rowErrors.push(
          `Syllabus Content (LOCF) is required for ${unitLabel(resolvedUnitObj.unitNumber)}.`
        );
      } else if (!resolvedTopic) {
        if (topicResolution.belongsToOtherUnit) {
          rowErrors.push(
            `Syllabus Content "${rawTopic}" belongs to ${unitLabel(
              topicResolution.belongsToOtherUnit
            )}, not ${unitLabel(resolvedUnitObj.unitNumber)}.`
          );
        } else {
          rowErrors.push(
            `Syllabus Content "${rawTopic}" was not found in ${unitLabel(
              resolvedUnitObj.unitNumber
            )} of ${subject.code}. Select an official LOCF entry from the dropdown.`
          );
        }
      }
    } else if (!resolvedUnitObj && !rawTopic) {
      rowErrors.push('Syllabus Content (LOCF) is required.');
    }

    // 5. Assessment Level (L1/L2/L3)
    const rawLevel = colMap.levelCol ? getCellPlainString(row.getCell(colMap.levelCol)) : '';
    const normLevel = rawLevel.trim().toUpperCase();
    let assessmentLevel: AssessmentLevel | null = null;
    if (normLevel === 'L1' || normLevel === 'L2' || normLevel === 'L3') {
      assessmentLevel = normLevel;
    } else if (/^L[123]\b/.test(normLevel)) {
      assessmentLevel = normLevel.slice(0, 2) as AssessmentLevel;
    } else {
      rowErrors.push(
        rawLevel
          ? `Assessment Level "${rawLevel}" is invalid — allowed values are L1, L2, or L3.`
          : 'Assessment Level (L1/L2/L3) is required.'
      );
    }

    // 6. Official CLO validation against subject.clos
    const rawClo = colMap.cloCol ? getCellPlainString(row.getCell(colMap.cloCol)) : '';
    const resolvedClo = resolveCloFromCell(rawClo, subject);
    if (subject.clos.length > 0) {
      if (!rawClo) {
        rowErrors.push('Course Outcome (CLO) is required.');
      } else if (!resolvedClo) {
        rowErrors.push(
          `CLO "${rawClo}" does not exist in ${subject.code} (available: ${subject.clos
            .map((c) => c.code)
            .join(', ')}).`
        );
      }
    }

    // 7. Optional Explanation / Faculty Note
    const expExtracted = colMap.explanationCol
      ? extractCellRichContent(row.getCell(colMap.explanationCol), 'Explanation / Faculty Note')
      : { plainText: '', warnings: [], errors: [], hasUnsupportedContent: false };
    rowErrors.push(...expExtracted.errors);
    rowWarnings.push(...expExtracted.warnings);
    const explanationOrNote = expExtracted.plainText.trim() || undefined;
    if (explanationOrNote && explanationOrNote.length > 4000) {
      rowErrors.push('Explanation / Faculty Note exceeds the 4,000-character limit.');
    }

    // 8. Duplicate detection (in-file + existing Question Bank + lexical similarity)
    const importContentHash = computeQuestionImportHash({
      subjectId: subject.id,
      section: targetSection,
      marks: config.marks,
      text,
      mcqOptions,
    });

    let isDuplicateInFile = false;
    let isDuplicateInBank = false;
    const similarBankQuestionIds: string[] = [];

    if (text.length >= 6) {
      const prevRow = seenInFileHashes.get(importContentHash);
      if (prevRow !== undefined) {
        isDuplicateInFile = true;
        rowErrors.push(`Duplicate question detected within this workbook (identical to Row ${prevRow}).`);
      } else {
        seenInFileHashes.set(importContentHash, r);
      }

      const normText = text.toLowerCase().replace(/\s+/g, ' ');
      if (existingBankHashes.has(importContentHash) || existingBankNormTexts.has(normText)) {
        isDuplicateInBank = true;
        rowErrors.push(
          'Already exists in the Question Bank for this subject (skipped to prevent duplicate re-upload).'
        );
      } else {
        // Check potential similarity against existing bank questions (warning, not blocking)
        const candidates = selectDuplicateCandidates(text, undefined, activeSubjectQuestions);
        if (candidates.length > 0) {
          // Only flag genuinely close lexical matches as warnings so normal subject terms don't spam
          const targetWords = new Set(
            normText
              .replace(/[^a-z0-9\s]/g, ' ')
              .split(/\s+/)
              .filter((w) => w.length >= 4)
          );
          for (const cand of candidates) {
            const candWords = new Set(
              cand.text
                .toLowerCase()
                .replace(/[^a-z0-9\s]/g, ' ')
                .split(/\s+/)
                .filter((w) => w.length >= 4)
            );
            let overlap = 0;
            for (const w of targetWords) if (candWords.has(w)) overlap++;
            const union = new Set([...targetWords, ...candWords]).size || 1;
            if (overlap / union >= 0.5) {
              similarBankQuestionIds.push(cand.id);
            }
          }
          if (similarBankQuestionIds.length > 0) {
            rowWarnings.push(
              `Potentially similar to ${similarBankQuestionIds.length} existing question(s) in this subject.`
            );
          }
        }
      }
    }

    const status: ExcelRowValidationStatus =
      rowErrors.length > 0 ? 'error' : rowWarnings.length > 0 ? 'warning' : 'valid';

    rows.push({
      excelRowNumber: r,
      status,
      errors: rowErrors,
      warnings: rowWarnings,
      isDuplicateInFile,
      isDuplicateInBank,
      similarBankQuestionIds,
      hasUnsupportedContentFlag,
      rawQuestionText: qExtracted.plainText,
      text,
      formattedHtml: qExtracted.formattedHtml,
      mcqOptions,
      correctOption,
      rawCorrectAnswer,
      explanationOrNote,
      rawUnit,
      unitNumber: resolvedUnitObj?.unitNumber ?? null,
      rawTopic,
      resolvedTopic,
      rawAssessmentLevel: rawLevel,
      assessmentLevel,
      rawClo,
      resolvedClo,
      section: targetSection,
      marks: config.marks,
      importContentHash,
    });
  }

  // Helpful notice if the active section worksheet has 0 rows while another section worksheet has data
  if (rows.length === 0 && structuralErrors.length === 0) {
    const otherPopulatedSections: string[] = [];
    for (const sec of (['A', 'B', 'C'] as ExamSection[]).filter((s) => s !== targetSection)) {
      const otherWs = findWorksheetForSection(workbook, subject, sec);
      if (!otherWs) continue;
      const otherCfg = getSectionWorksheetConfig(subject, sec);
      const otherCols = detectColumnsInWorksheet(otherWs, otherCfg.isMcq);
      if (!otherCols || !otherCols.questionCol) continue;
      let count = 0;
      for (let rr = otherCols.headerRowNumber + 1; rr <= otherWs.rowCount; rr++) {
        if (getCellPlainString(otherWs.getRow(rr).getCell(otherCols.questionCol))) count++;
      }
      if (count > 0) {
        otherPopulatedSections.push(`Section ${sec} (${count} row${count === 1 ? '' : 's'})`);
      }
    }
    if (otherPopulatedSections.length > 0) {
      structuralErrors.push(
        `No question rows found in "${worksheet.name}" (Section ${targetSection}), but questions were detected in ${otherPopulatedSections.join(', ')}. Open the matching section's Import page or place your questions in "${worksheet.name}".`
      );
    } else {
      structuralErrors.push(
        `No question rows were found in "${worksheet.name}". Enter at least one question starting at Row ${firstDataRow} and upload again.`
      );
    }
  }

  const validCount = rows.filter((r) => r.status === 'valid').length;
  const warningCount = rows.filter((r) => r.status === 'warning').length;
  const errorCount = rows.filter((r) => r.status === 'error').length;
  const duplicateCount = rows.filter(
    (r) => r.isDuplicateInFile || r.isDuplicateInBank || r.similarBankQuestionIds.length > 0
  ).length;

  return {
    fileName,
    sheetNameUsed: worksheet.name,
    metadata,
    structuralErrors,
    structuralWarnings,
    totalDetectedRows: rows.length,
    emptyRowsSkipped,
    validCount,
    warningCount,
    errorCount,
    duplicateCount,
    rows,
  };
}

/**
 * Computes a deterministic fingerprint for an uploaded workbook's importable rows + target context
 * so accidental double-clicks or repeated submissions of the exact same workbook are detected.
 */
export function computeWorkbookFingerprint(params: {
  rows: ParsedExcelQuestionRow[];
  subjectId: string;
  section: ExamSection;
  fileName: string;
}): string {
  const importableHashes = params.rows
    .filter((r) => r.status === 'valid' || r.status === 'warning')
    .map((r) => `${r.excelRowNumber}:${r.importContentHash}`)
    .sort()
    .join('|');
  const raw = `${params.subjectId}::${params.section}::${params.fileName.trim().toLowerCase()}::${importableHashes}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `wb_${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

/**
 * Converts validated import rows (status === 'valid' | 'warning') into schema-compliant
 * `QuestionRecord` objects ready for the common departmental Question Bank in Firestore.
 * Automatically populates read-only PO/PSO mappings from the subject's official CLOs and
 * sets the initial `Verification Pending` state when linked to an import job.
 */
export function buildQuestionRecordsFromExcelRows(params: {
  rows: ParsedExcelQuestionRow[];
  subject: Subject;
  user: AuthUser;
  importJobId?: string;
  nowIso?: string;
}): QuestionRecord[] {
  const { rows, subject, user, importJobId } = params;
  const now = params.nowIso || new Date().toISOString();
  const importable = rows.filter((r) => r.status === 'valid' || r.status === 'warning');
  const facultyId = user.facultyCode || (user.role === 'faculty' ? user.username : undefined);

  return importable.map((row) => {
    const topicDisplay = row.resolvedTopic ? formatSessionDisplay(row.resolvedTopic) : null;
    const cloAcademic = extractCloAcademicFields(row.resolvedClo);
    const isMcq = isMcqMarks(row.marks);
    const format = deriveQuestionFormat(row.marks);

    // Deterministic ID seeded by content hash so retries never create duplicate Firestore docs
    const docId = `q_${row.importContentHash}_${row.excelRowNumber}`.slice(0, 120);
    const unitNumber = (row.unitNumber ?? 1) as UnitNumber;
    const assessmentLevel = row.assessmentLevel ?? 'L1';
    const topicId = row.resolvedTopic?.id ?? '';
    const topicTitle = topicDisplay?.fullLabel ?? '';
    const slo = row.resolvedTopic?.slo || undefined;
    const cloId = row.resolvedClo?.id ?? '';
    const cloCode = row.resolvedClo?.code ?? '';

    const verificationInput = {
      text: row.text,
      formattedHtml: row.formattedHtml || undefined,
      questionFormat: format,
      mcqOptions: isMcq && row.mcqOptions ? row.mcqOptions : undefined,
      correctOption: isMcq ? row.correctOption ?? null : undefined,
      unitNumber,
      topicId,
      topicTitle,
      slo,
      cloId,
      cloCode,
      assessmentLevel,
      marks: row.marks,
    };

    const initialVerification = importJobId
      ? (() => {
          const inputHash = computeVerificationInputHash(verificationInput, subject);
          const vJobId = buildVerificationJobId(docId, inputHash);
          const curriculumRef = buildVerificationCurriculumRef(verificationInput, subject);
          return buildPendingVerification({
            inputHash,
            jobId: vJobId,
            curriculumRef,
          });
        })()
      : null;

    return {
      id: docId,
      programme: subject.programme,
      regulation: subject.regulation,
      subjectId: subject.id,
      subjectCode: subject.code,
      section: row.section,
      unitNumber,
      topicId,
      sessionCode: topicDisplay?.sessionCode || undefined,
      topicTitle,
      slo,
      text: row.text,
      formattedHtml: row.formattedHtml || undefined,
      questionFormat: format,
      mcqOptions: isMcq && row.mcqOptions ? row.mcqOptions : undefined,
      correctOption: isMcq ? row.correctOption ?? null : undefined,
      mcqExplanation: isMcq ? row.explanationOrNote : undefined,
      facultyNote: !isMcq ? row.explanationOrNote : undefined,
      marks: row.marks,
      cloId,
      cloCode,
      cloLevel: cloAcademic.cloLevel || undefined,
      expectedProficiency: cloAcademic.expectedProficiency,
      expectedAttainment: cloAcademic.expectedAttainment,
      assessmentLevel,
      // Read-only official PO/PSO mappings populated strictly from subject curriculum
      poMappings: row.resolvedClo ? [...row.resolvedClo.poMappings] : [],
      psoMappings: row.resolvedClo ? [...row.resolvedClo.psoMappings] : [],
      depthOfAttainment: cloAcademic.depth,
      createdBy: user.username,
      createdByUid: user.id,
      createdByFacultyId: facultyId ? facultyId.slice(0, 40) : undefined,
      importSource: 'excel_import',
      importJobId: importJobId || undefined,
      importRowNumber: row.excelRowNumber,
      importContentHash: row.importContentHash,
      createdAt: now,
      updatedAt: now,
      archived: false,
      usedInSubmissionIds: [],
      verification: initialVerification,
    };
  });
}

/**
 * Generates a downloadable `.xlsx` validation error & warning report containing original Excel
 * row numbers and exact validation details so faculty can correct their workbook and re-upload.
 */
export async function generateValidationErrorReportWorkbook(
  result: ExcelWorkbookParseResult,
  subject: Subject,
  section: ExamSection
): Promise<{ buffer: ArrayBuffer; fileName: string }> {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('Validation Report');
  sheet.columns = [
    { header: 'Excel Row', key: 'row', width: 12 },
    { header: 'Validation Status', key: 'status', width: 18 },
    { header: 'Question Preview', key: 'question', width: 48 },
    { header: 'Unit', key: 'unit', width: 18 },
    { header: 'Syllabus Content', key: 'topic', width: 32 },
    { header: 'Level', key: 'level', width: 10 },
    { header: 'CLO', key: 'clo', width: 14 },
    { header: 'Errors', key: 'errors', width: 48 },
    { header: 'Warnings', key: 'warnings', width: 44 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E499B' } };
  headerRow.height = 24;

  const flaggedRows = result.rows.filter((r) => r.status === 'error' || r.status === 'warning');
  for (const r of flaggedRows) {
    const added = sheet.addRow({
      row: r.excelRowNumber,
      status: r.status === 'error' ? 'Error (Not Imported)' : 'Warning (Importable)',
      question: r.text || r.rawQuestionText || '(Empty)',
      unit: r.unitNumber ? unitLabel(r.unitNumber) : r.rawUnit || '—',
      topic: r.resolvedTopic ? formatSessionDisplay(r.resolvedTopic).fullLabel : r.rawTopic || '—',
      level: r.assessmentLevel || r.rawAssessmentLevel || '—',
      clo: r.resolvedClo?.code || r.rawClo || '—',
      errors: r.errors.join(' | ') || '—',
      warnings: r.warnings.join(' | ') || '—',
    });
    added.alignment = { wrapText: true, vertical: 'top' };
  }

  const rawBuf = await wb.xlsx.writeBuffer();
  const arrayBuffer =
    rawBuf instanceof ArrayBuffer
      ? rawBuf
      : (rawBuf as Uint8Array).buffer.slice(
          (rawBuf as Uint8Array).byteOffset,
          (rawBuf as Uint8Array).byteOffset + (rawBuf as Uint8Array).byteLength
        );
  const safeCode = subject.code.replace(/[^A-Za-z0-9_-]+/g, '_');
  return {
    buffer: arrayBuffer as ArrayBuffer,
    fileName: `SRMCOP_QB_${safeCode}_Section_${section}_Validation_Report.xlsx`,
  };
}
