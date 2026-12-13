import { computeIncompleteSubjectFields } from '../rules/pci2026';
import type {
  AssessmentDistribution,
  CLODefinition,
  CorrelationMapping,
  CourseClassification,
  CurriculumBatch,
  Subject,
  SubjectCourseInfo,
  SyllabusTopic,
  SyllabusUnit,
  UnitNumber,
} from '../types/exam';
import { generateId } from './db';

export type LocfExtractionErrorCode =
  | 'invalid_file_type'
  | 'file_too_large'
  | 'file_read_error'
  | 'corrupt_pdf'
  | 'worker_load_failed'
  | 'network_fetch_error'
  | 'scanned_pdf_ocr_required'
  | 'text_extraction_failed';

export class LocfExtractionError extends Error {
  readonly code: LocfExtractionErrorCode;
  readonly detail?: string;

  constructor(code: LocfExtractionErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'LocfExtractionError';
    this.code = code;
    this.detail = detail;
  }
}

export interface ExcludedLocfCourse {
  code: string;
  name: string;
  classification: CourseClassification;
  credits: number;
  semester: number;
  category: string;
  reason: string;
}

export interface LocfExtractionOutput {
  batch: CurriculumBatch;
  /** Strictly Theory subjects eligible for Academic Curriculum (Practical & non-Theory are NEVER included) */
  subjects: Subject[];
  /** Practical, Internship, Project, and non-Theory entries excluded during extraction */
  excludedSubjects: ExcludedLocfCourse[];
  fullExtractedText: string;
  diagnostics: {
    totalPages: number;
    nonEmptyPages: number;
    totalCharacters: number;
    detectedCourseBlocks: number;
    eligibleTheoryCount: number;
    excludedPracticalCount: number;
    excludedOtherCount: number;
    parserMode: 'srmist_locf_table' | 'generic_locf_text';
  };
}

export interface PositionedToken {
  x: number;
  y: number;
  str: string;
}

export interface PageData {
  pageNumber: number;
  width: number;
  tokens: PositionedToken[];
  text: string;
}

export function classifyCourse(
  code: string,
  name: string,
  category: string,
  l: number,
  p: number
): CourseClassification {
  const combined = `${code} ${name} ${category}`.toLowerCase();
  if (/\binternship\b|\bindustrial training\b|\bhospital training\b/.test(combined)) {
    return 'Internship';
  }
  if (/\bproject\b|\bdissertation\b|\bpractice school\b/.test(combined)) {
    return 'Project';
  }
  if (
    /\bpractical\b|\blaboratory\b|\blab\b|\bworkshop\b/.test(combined) ||
    /(?:^|26)[A-Z]{2,4}\d{3}P(?:[A-Z0-9]*)?$/i.test(code.trim()) ||
    (p > 0 && l === 0)
  ) {
    return 'Practical';
  }
  if (
    /\btheory\b/.test(combined) ||
    /(?:^|26)[A-Z]{2,4}\d{3}T(?:[A-Z0-9]*)?$/i.test(code.trim()) ||
    l > 0
  ) {
    return 'Theory';
  }
  return 'Other';
}

export function groupTokensIntoRows(tokens: PositionedToken[], yTolerance = 4): PositionedToken[][] {
  const sorted = [...tokens].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: PositionedToken[][] = [];
  for (const tok of sorted) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(lastRow[0].y - tok.y) <= yTolerance) {
      lastRow.push(tok);
    } else {
      rows.push([tok]);
    }
  }
  for (const r of rows) {
    r.sort((a, b) => a.x - b.x);
  }
  return rows;
}

export function joinTokens(tokens: PositionedToken[]): string {
  return tokens
    .map((t) => t.str)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract Semester lookup map from the Course Index and Semester summary pages (pages 1..20)
 */
function buildSemesterLookup(pages: PageData[]): Map<string, number> {
  const map = new Map<string, number>();

  for (const page of pages.slice(0, Math.min(22, pages.length))) {
    // Pattern 1: Course Index rows ("1  26BP101T  Basics of Python...  15")
    if (/Course\s+Index/i.test(page.text) || /^\s*Semester\s+Course\s+Code/im.test(page.text)) {
      const rows = groupTokensIntoRows(page.tokens, 3);
      for (const row of rows) {
        const line = joinTokens(row);
        const m = line.match(/^([1-8])\s+((?:26)?[A-Z]{2,5}\d{3}[A-Z0-9]*)\b/);
        if (m) {
          map.set(m[2].toUpperCase(), parseInt(m[1], 10));
        }
      }
    }

    // Pattern 2: Semester header followed by course codes
    const semChunks = page.text.split(/Semester\s+([1-8])\b/i);
    if (semChunks.length >= 3) {
      for (let i = 1; i < semChunks.length; i += 2) {
        const sem = parseInt(semChunks[i], 10);
        const body = semChunks[i + 1] ?? '';
        const codes = body.match(/\b(?:26)?[A-Z]{2,4}\d{3}[A-Z][A-Z0-9]*\b/g) ?? [];
        for (const c of codes) {
          if (!map.has(c.toUpperCase())) {
            map.set(c.toUpperCase(), sem);
          }
        }
      }
    }
  }

  return map;
}

function inferSemesterFromCode(code: string, lookup: Map<string, number>): number | null {
  const upper = code.toUpperCase();
  if (lookup.has(upper)) return lookup.get(upper)!;
  const m = upper.match(/(?:BP|PD|MP|PH)([1-8])\d{2}/);
  if (m) return parseInt(m[1], 10);
  return null;
}

/**
 * Extract secondary metadata row right below the SRMIST Code/Title/Category header:
 * Course Offering Department | Pre-requisite Courses | Co-requisite Courses | Progressive Courses | Data Book / Codes/Standards
 */
function parseSrmistCourseInfoHeader(
  firstPage: PageData,
  codeLabelY: number,
  l: number,
  t: number,
  p: number,
  c: number
): SubjectCourseInfo {
  const info: SubjectCourseInfo = {
    lectureHours: l,
    tutorialHours: t,
    practicalHours: p,
    credits: c,
  };

  // Find Title & Content anchor to bound the header metadata band cleanly
  const titleContentTok = firstPage.tokens.find(
    (tok) => tok.x < 75 && /^Title\s*&?$/i.test(tok.str) && tok.y < codeLabelY
  );
  const topY = codeLabelY - 8;
  const botY = titleContentTok ? titleContentTok.y + 8 : codeLabelY - 70;

  const bandTokens = firstPage.tokens
    .filter((tok) => tok.y < topY && tok.y > botY)
    .sort((a, b) => b.y - a.y || a.x - b.x);

  if (bandTokens.length === 0) return info;

  const bandText = joinTokens(bandTokens);

  const extractField = (labelRe: RegExp, stopRe: RegExp): string | undefined => {
    const startMatch = labelRe.exec(bandText);
    if (!startMatch) return undefined;
    const tail = bandText.slice(startMatch.index + startMatch[0].length);
    const stopMatch = stopRe.exec(tail);
    const raw = (stopMatch ? tail.slice(0, stopMatch.index) : tail)
      .replace(/^[:–—-\s]+/, '')
      .trim();
    if (!raw || /^(nil|none|n\/a|-|—)$/i.test(raw)) return raw || undefined;
    return raw;
  };

  const dept = extractField(
    /Course\s+Offering\s+Department/i,
    /Pre-?requisite\s+Courses|Co-?requisite\s+Courses|Progressive\s+Courses|Data\s+Book/i
  );
  const prereq = extractField(
    /Pre-?requisite\s+Courses/i,
    /Co-?requisite\s+Courses|Progressive\s+Courses|Data\s+Book/i
  );
  const coreq = extractField(
    /Co-?requisite\s+Courses/i,
    /Progressive\s+Courses|Data\s+Book/i
  );
  const progressive = extractField(
    /Progressive\s+Courses/i,
    /Data\s+Book/i
  );
  const dataBook = extractField(/Data\s+Book\s*\/?\s*Codes\s*\/?\s*Standards/i, /$/);

  if (dept) info.offeringDepartment = dept;
  if (prereq) info.prerequisites = prereq;
  if (coreq) info.corequisites = coreq;
  if (progressive) info.progressiveCourses = progressive;
  if (dataBook) info.dataBookStandards = dataBook;

  return info;
}

/**
 * Parse the 5-column SRMIST "Title & Content" syllabus table (Unit 1 .. Unit 5)
 * preserving exact S1..S10 numeric order without merging or alphabetizing.
 */
function parseSrmistUnits(coursePages: PageData[]): SyllabusUnit[] {
  const unitTitles: Record<UnitNumber, string[]> = { 1: [], 2: [], 3: [], 4: [], 5: [] };
  const unitHours: Partial<Record<UnitNumber, number>> = {};
  const unitSessions: Record<UnitNumber, Map<string, string[]>> = {
    1: new Map(),
    2: new Map(),
    3: new Map(),
    4: new Map(),
    5: new Map(),
  };

  let inSyllabusTable = false;

  for (const page of coursePages) {
    const scale = page.width > 0 ? page.width / 842 : 1;
    const colBounds = [
      { unit: 1 as UnitNumber, minX: 65 * scale, maxX: 215 * scale },
      { unit: 2 as UnitNumber, minX: 215 * scale, maxX: 362 * scale },
      { unit: 3 as UnitNumber, minX: 362 * scale, maxX: 510 * scale },
      { unit: 4 as UnitNumber, minX: 510 * scale, maxX: 658 * scale },
      { unit: 5 as UnitNumber, minX: 658 * scale, maxX: 920 * scale },
    ];

    const getCol = (x: number): UnitNumber | null => {
      for (const b of colBounds) {
        if (x >= b.minX && x < b.maxX) return b.unit;
      }
      return null;
    };

    const hasResources = page.tokens.some(
      (t) => t.x < 85 * scale && /^(Resources|Rationale|Outcomes)$/i.test(t.str)
    );
    const hasTitleContent = page.tokens.some(
      (t) => t.x < 80 * scale && /^Title\s*&?$/i.test(t.str)
    );

    if (hasTitleContent) {
      inSyllabusTable = true;
    } else if (hasResources && !hasTitleContent) {
      inSyllabusTable = false;
      continue;
    }

    if (!inSyllabusTable) continue;

    const titleTok = page.tokens.find((t) => t.x < 80 * scale && /^Title\s*&?$/i.test(t.str));
    const sessionCountTok = page.tokens.find((t) => t.x < 80 * scale && /^Session$/i.test(t.str));
    const countLabelTok = sessionCountTok
      ? page.tokens.find(
          (t) =>
            t.x < 80 * scale &&
            /^Count$/i.test(t.str) &&
            t.y <= sessionCountTok.y &&
            t.y >= sessionCountTok.y - 16
        )
      : undefined;

    // Find S1, S2, ..., S10+ markers in left column
    const sMarkers = page.tokens
      .filter((t) => t.x < 65 * scale && /^S\d{1,2}$/i.test(t.str))
      .sort((a, b) => b.y - a.y);

    // 1. Unit titles band (between Title & Content and Session Count) — read once on first table page
    if (titleTok && sessionCountTok) {
      const topY = titleTok.y + 14;
      const botY = sessionCountTok.y + 6;
      const alreadyHasTitles = ([1, 2, 3, 4, 5] as UnitNumber[]).some(
        (u) => unitTitles[u].length > 0
      );
      if (!alreadyHasTitles) {
        const titleTokens = page.tokens
          .filter((t) => t.x >= 65 * scale && t.y <= topY && t.y > botY)
          .sort((a, b) => b.y - a.y || a.x - b.x);

        for (const tok of titleTokens) {
          const col = getCol(tok.x);
          if (col) unitTitles[col].push(tok.str);
        }
      }

      // 2. Session Count band (hours per unit)
      const firstSY = sMarkers[0]?.y ?? sessionCountTok.y - 25;
      const countTokens = page.tokens.filter(
        (t) => t.x >= 65 * scale && t.y <= botY && t.y > firstSY + 10 && /^\d{1,2}$/.test(t.str)
      );
      for (const tok of countTokens) {
        const col = getCol(tok.x);
        if (col && unitHours[col] === undefined) {
          unitHours[col] = parseInt(tok.str, 10);
        }
      }
    }

    // 3. Session rows S1..S10+: assign every content token to its exact S-marker row
    if (sMarkers.length > 0) {
      const lastSY = sMarkers[sMarkers.length - 1].y;
      const assessmentTok = page.tokens.find(
        (t) => t.x < 80 * scale && /^Assessment$/i.test(t.str) && t.y < lastSY
      );
      const upperLimitY = countLabelTok
        ? countLabelTok.y - 4
        : sessionCountTok
        ? sessionCountTok.y - 14
        : 540;
      const lowerLimitY = assessmentTok ? assessmentTok.y + 7 : 38;

      const bodyTokens = page.tokens
        .filter(
          (t) =>
            t.x >= 65 * scale &&
            t.y < upperLimitY &&
            t.y > lowerLimitY &&
            !/^CLA\s*[-–]\s*[12]\b/i.test(t.str)
        )
        .sort((a, b) => b.y - a.y || a.x - b.x);

      const bands = sMarkers.map((m, i) => {
        const prev = sMarkers[i - 1];
        const next = sMarkers[i + 1];
        const maxY = prev ? (prev.y + m.y) / 2 : upperLimitY;
        const minY = next ? (m.y + next.y) / 2 : lowerLimitY;
        return { label: m.str.toUpperCase(), maxY, minY };
      });

      for (const tok of bodyTokens) {
        const col = getCol(tok.x);
        if (!col) continue;
        const band = bands.find((b) => tok.y <= b.maxY && tok.y > b.minY);
        if (!band) continue;
        const uMap = unitSessions[col];
        const arr = uMap.get(band.label) ?? [];
        arr.push(tok.str);
        uMap.set(band.label, arr);
      }
    }
  }

  const units: SyllabusUnit[] = ([1, 2, 3, 4, 5] as UnitNumber[]).map((uNum) => {
    const rawTitle = unitTitles[uNum].join(' ').replace(/\s+/g, ' ').trim();
    const cleanTitle = /^Unit\s*[1-5]$/i.test(rawTitle) ? '' : rawTitle;
    const topics: SyllabusTopic[] = [];

    // Strict numeric session ordering: S1, S2, ..., S9, S10 (NEVER alphabetical)
    const orderedSessions = Array.from(unitSessions[uNum].entries()).sort((a, b) => {
      const na = parseInt(a[0].slice(1), 10) || 0;
      const nb = parseInt(b[0].slice(1), 10) || 0;
      return na - nb;
    });

    for (const [sLabel, words] of orderedSessions) {
      const text = words.join(' ').replace(/\s+/g, ' ').trim();
      if (text.length >= 4) {
        topics.push({
          id: generateId('top'),
          sessionCode: sLabel.toUpperCase(),
          title: `${sLabel.toUpperCase()}: ${text}`,
          subtopics: [],
        });
      }
    }

    return {
      unitNumber: uNum,
      title: cleanTitle,
      hours: unitHours[uNum],
      topics,
    };
  });

  const hasAnyContent = units.some((u) => u.title || u.topics.length > 0);
  return hasAnyContent ? units : [];
}

/**
 * Parse two-column SRMIST "Resources" (Recommended Books & References) section verbatim,
 * preserving book numbering 1, 2, 3, ... without blending left and right columns.
 */
function parseSrmistResources(coursePages: PageData[]): string[] {
  const numberedBooks = new Map<number, string>();
  const fallbackBooks: string[] = [];

  for (const page of coursePages) {
    const scale = page.width > 0 ? page.width / 842 : 1;
    const resourcesTok = page.tokens.find(
      (t) => t.x < 85 * scale && /^Resources$/i.test(t.str)
    );
    if (!resourcesTok) continue;

    // Lower bound is Rationale (CLR), PO1 legend, or Outcomes
    const lowerAnchors = page.tokens.filter(
      (t) =>
        t.y < resourcesTok.y &&
        (
          (t.x < 120 * scale && /^(Rationale|Outcomes)$/i.test(t.str)) ||
          /^Rationale\s*\(CLR\)/i.test(t.str) ||
          /^PO1\s*:/i.test(t.str)
        )
    );
    const lowerY =
      lowerAnchors.length > 0
        ? Math.max(...lowerAnchors.map((a) => a.y)) + 4
        : 45;
    const upperY = resourcesTok.y + 12;

    const bandTokens = page.tokens.filter(
      (t) =>
        t.x >= 24 * scale &&
        t.y < resourcesTok.y - 2 &&
        t.y > lowerY &&
        !/^Resources$/i.test(t.str)
    );
    if (bandTokens.length === 0) continue;

    // SRMIST Resources two-column layout: left col starts x~32 (text x~47), right col starts x~422 (text x~437)
    const splitX = 415 * scale;
    const leftTokens = bandTokens.filter((t) => t.x < splitX);
    const rightTokens = bandTokens.filter((t) => t.x >= splitX);

    const parseColumn = (colTokens: PositionedToken[]) => {
      const rows = groupTokensIntoRows(colTokens, 4);
      let currentNum: number | null = null;
      let currentParts: string[] = [];

      const flush = () => {
        const text = currentParts.join(' ').replace(/\s+/g, ' ').trim();
        if (text.length >= 4) {
          if (currentNum !== null && !numberedBooks.has(currentNum)) {
            numberedBooks.set(currentNum, text);
          } else if (currentNum === null) {
            fallbackBooks.push(text);
          }
        }
        currentParts = [];
      };

      for (const row of rows) {
        const line = joinTokens(row);
        if (!line) continue;
        const m = line.match(/^(\d{1,2})\s*[.)]?\s+(.+)$/);
        if (m) {
          const num = parseInt(m[1], 10);
          if (num >= 1 && num <= 40) {
            flush();
            currentNum = num;
            currentParts = [m[2].trim()];
            continue;
          }
        }
        if (currentNum !== null) {
          currentParts.push(line);
        } else {
          fallbackBooks.push(line);
        }
      }
      flush();
    };

    parseColumn(leftTokens);
    parseColumn(rightTokens);
  }

  if (numberedBooks.size > 0) {
    return Array.from(numberedBooks.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, text]) => text);
  }
  return fallbackBooks.slice(0, 40);
}

/**
 * Parse SRMIST "Rationale (CLR)" statements verbatim from the left column
 * (cleanly excluding the PO1..PO11 legend on the right side).
 */
function parseSrmistRationaleAndScope(coursePages: PageData[]): {
  rationale: string[];
  scope?: string;
  objectives?: string[];
} {
  const rationale: string[] = [];

  for (const page of coursePages) {
    const scale = page.width > 0 ? page.width / 842 : 1;
    const rationaleTok = page.tokens.find(
      (t) =>
        t.x < 140 * scale &&
        (/^Rationale/i.test(t.str) || /^CLR[-–]1$/i.test(t.str))
    );
    if (!rationaleTok) continue;

    const outcomesTok = page.tokens.find(
      (t) => t.x < 85 * scale && /^Outcomes$/i.test(t.str) && t.y < rationaleTok.y
    );
    const minY = outcomesTok ? outcomesTok.y + 6 : 45;
    const maxY = rationaleTok.y + 10;

    // Detect PO legend X position on the right so CLR text never blends with PO descriptions
    const poLegendTok = page.tokens.find(
      (t) => t.x > 360 * scale && t.y <= maxY + 12 && t.y > minY && /^PO1\s*:/i.test(t.str)
    );
    const maxClrX = poLegendTok ? poLegendTok.x - 8 : 475 * scale;

    const clrMarkers = page.tokens
      .filter(
        (t) =>
          t.x < 95 * scale &&
          /^CLR[-–]?\d+$/i.test(t.str) &&
          t.y <= maxY &&
          t.y > minY
      )
      .sort((a, b) => b.y - a.y);

    if (clrMarkers.length > 0) {
      for (let i = 0; i < clrMarkers.length; i++) {
        const m = clrMarkers[i];
        const nextY = clrMarkers[i + 1]?.y ?? minY;
        const bandTop = m.y + 6;
        const bandBot = i + 1 < clrMarkers.length ? (m.y + nextY) / 2 + 1 : minY;

        const rowTokens = page.tokens
          .filter(
            (t) =>
              t.y <= bandTop &&
              t.y > bandBot &&
              t.x > m.x + 18 &&
              t.x < maxClrX
          )
          .sort((a, b) => b.y - a.y || a.x - b.x);

        const stmt = joinTokens(rowTokens).replace(/^["“]+|["”]+$/g, '').trim();
        if (stmt) {
          const code = m.str.toUpperCase().replace(/^CLR(\d)/, 'CLR-$1');
          rationale.push(`${code}: ${stmt}`);
        }
      }
    }
  }

  return { rationale };
}

/**
 * Parse SRMIST Outcomes (CLO) matrix including Depth (K/KH/SH/D), L, EP%, EA%, PO1..PO12, PSO1..PSO4
 */
function parseSrmistClos(coursePages: PageData[]): CLODefinition[] {
  const clos: CLODefinition[] = [];

  for (const page of coursePages) {
    const scale = page.width > 0 ? page.width / 842 : 1;
    const outcomesTok = page.tokens.find(
      (t) => t.x < 85 * scale && /^Outcomes$/i.test(t.str)
    );
    if (!outcomesTok) continue;

    // Detect exact X positions for PO1..PO12 and PSO1..PSO4 headers on this page
    const headerBandTokens = page.tokens.filter(
      (t) => Math.abs(t.y - (outcomesTok.y - 10)) <= 18
    );

    const colCenters: { code: string; kind: 'po' | 'pso'; x: number }[] = [];
    for (const tok of headerBandTokens) {
      const poMatch = tok.str.match(/^PO(\d{1,2})$/i);
      if (poMatch) {
        const n = parseInt(poMatch[1], 10);
        if (n >= 1 && n <= 12) {
          colCenters.push({ code: `PO${n}`, kind: 'po', x: tok.x + 5 });
        }
      } else if (/^PSO1\s+PSO2\s+PSO3(?:\s+PSO4)?$/i.test(tok.str)) {
        colCenters.push({ code: 'PSO1', kind: 'pso', x: tok.x + 6 });
        colCenters.push({ code: 'PSO2', kind: 'pso', x: tok.x + 23 });
        colCenters.push({ code: 'PSO3', kind: 'pso', x: tok.x + 39 });
        if (/PSO4/i.test(tok.str)) {
          colCenters.push({ code: 'PSO4', kind: 'pso', x: tok.x + 55 });
        }
      } else {
        const psoMatch = tok.str.match(/^PSO(\d)$/i);
        if (psoMatch) {
          colCenters.push({ code: `PSO${psoMatch[1]}`, kind: 'pso', x: tok.x + 5 });
        }
      }
    }

    // Fallback to verified SRMIST standard column X-positions if headers merged unexpectedly
    if (colCenters.length < 11) {
      colCenters.length = 0;
      const defaultPOX = [551, 571, 591, 611, 632, 651, 672, 692, 710, 730, 750];
      defaultPOX.forEach((x, idx) =>
        colCenters.push({ code: `PO${idx + 1}`, kind: 'po', x: x * scale })
      );
      [768, 786, 802].forEach((x, idx) =>
        colCenters.push({ code: `PSO${idx + 1}`, kind: 'pso', x: x * scale })
      );
    }

    const legendTok = page.tokens.find(
      (t) => t.x < 85 * scale && /K\s*=\s*Knows/i.test(t.str) && t.y < outcomesTok.y
    );
    const minY = legendTok ? legendTok.y + 3 : outcomesTok.y - 140;

    const cloMarkers = page.tokens
      .filter(
        (t) =>
          t.x < 72 * scale &&
          /^CLO[-–]?\d+$/i.test(t.str) &&
          t.y < outcomesTok.y &&
          t.y > minY
      )
      .sort((a, b) => b.y - a.y);

    for (let i = 0; i < cloMarkers.length; i++) {
      const m = cloMarkers[i];
      const nextY = cloMarkers[i + 1]?.y ?? minY;
      const bandTop = m.y + 5;
      const bandBot = i + 1 < cloMarkers.length ? (m.y + nextY) / 2 + 1 : minY;

      const rowTokens = page.tokens
        .filter((t) => t.y <= bandTop && t.y > bandBot && t.x >= 65 * scale)
        .sort((a, b) => b.y - a.y || a.x - b.x);

      const statement = joinTokens(rowTokens.filter((t) => t.x >= 65 * scale && t.x < 425 * scale));

      const depthLabels: string[] = [];
      for (const tok of rowTokens.filter((t) => t.x >= 425 * scale && t.x < 495 * scale)) {
        if (tok.str.includes('√') || tok.str.includes('✓')) {
          if (tok.x < 443 * scale) depthLabels.push('K (C)');
          else if (tok.x < 459 * scale) depthLabels.push('KH (D)');
          else if (tok.x < 476 * scale) depthLabels.push('SH (I)');
          else depthLabels.push('D (O)');
        }
      }
      const levelTok = rowTokens.find(
        (t) => t.x >= 494 * scale && t.x < 510 * scale && /^[1-6]$/.test(t.str)
      );
      const epTok = rowTokens.find(
        (t) => t.x >= 510 * scale && t.x < 527 * scale && /^\d{1,3}$/.test(t.str)
      );
      const eaTok = rowTokens.find(
        (t) => t.x >= 527 * scale && t.x < 544 * scale && /^\d{1,3}$/.test(t.str)
      );

      const poMappings: CorrelationMapping[] = [];
      const psoMappings: CorrelationMapping[] = [];

      const matrixTokens = rowTokens.filter(
        (t) => t.x >= 542 * scale && /^[123]$/.test(t.str)
      );

      for (const tok of matrixTokens) {
        let best = colCenters[0];
        let bestDist = Infinity;
        for (const col of colCenters) {
          const d = Math.abs(tok.x - col.x);
          if (d < bestDist) {
            bestDist = d;
            best = col;
          }
        }
        if (best && bestDist <= 14 * scale) {
          const val = parseInt(tok.str, 10) as 1 | 2 | 3;
          if (best.kind === 'po' && !poMappings.some((p) => p.code === best.code)) {
            poMappings.push({ code: best.code, value: val });
          } else if (best.kind === 'pso' && !psoMappings.some((p) => p.code === best.code)) {
            psoMappings.push({ code: best.code, value: val });
          }
        }
      }

      clos.push({
        id: generateId('clo'),
        code: m.str.toUpperCase().replace(/^CLO(\d)/, 'CLO-$1'),
        statement,
        depthOfAttainment: depthLabels.join(', '),
        cloLevel: levelTok ? `L${levelTok.str}` : '',
        expectedProficiency: epTok ? parseInt(epTok.str, 10) : null,
        expectedAttainment: eaTok ? parseInt(eaTok.str, 10) : null,
        poMappings,
        psoMappings,
      });
    }
  }

  return clos;
}

/**
 * Parse SRMIST "# Level of Thinking" table for CLA-1, CLA-2, and Final Exam Theory L1/L2/L3 %
 */
function parseSrmistAssessmentDistribution(coursePages: PageData[]): {
  cla1: AssessmentDistribution;
  cla2: AssessmentDistribution;
  finalExam?: AssessmentDistribution;
  note?: string;
} {
  const empty: {
    cla1: AssessmentDistribution;
    cla2: AssessmentDistribution;
  } = {
    cla1: { L1: null, L2: null, L3: null },
    cla2: { L1: null, L2: null, L3: null },
  };

  for (const page of coursePages) {
    const headerTok = page.tokens.find((t) => /Level\s+of\s+Thinking/i.test(t.str));
    if (!headerTok) continue;

    const theoryHeaders = page.tokens
      .filter((t) => /^Theory$/i.test(t.str) && t.y < headerTok.y && t.y > headerTok.y - 32)
      .sort((a, b) => a.x - b.x);

    const cla1TheoryX = theoryHeaders[0]?.x ?? 129;
    const cla2TheoryX = theoryHeaders[1]?.x ?? 243;
    const finalTheoryX = theoryHeaders[2]?.x ?? 356;

    const readCellAt = (targetY: number, targetX: number): number | null | 'dash' => {
      const candidates = page.tokens.filter(
        (t) => Math.abs(t.y - targetY) <= 7 && Math.abs(t.x - targetX) <= 22
      );
      for (const c of candidates) {
        const pct = c.str.match(/^(\d{1,3})\s*%$/);
        if (pct) return parseInt(pct[1], 10);
        if (c.str === '-' || c.str === '–') return 'dash';
      }
      return null;
    };

    const l1Anchor = page.tokens.find(
      (t) => t.x < 110 && /Remember/i.test(t.str) && t.y < headerTok.y
    );
    const l2Anchor = page.tokens.find(
      (t) => t.x < 110 && /Apply/i.test(t.str) && t.y < headerTok.y
    );
    const l3Anchor = page.tokens.find(
      (t) => t.x < 110 && /Evaluate/i.test(t.str) && t.y < headerTok.y
    );

    if (!l1Anchor && !l2Anchor && !l3Anchor) continue;

    const parseTriplet = (colX: number): AssessmentDistribution => {
      const r1 = l1Anchor ? readCellAt(l1Anchor.y - 3, colX) ?? readCellAt(l1Anchor.y, colX) : null;
      const r2 = l2Anchor ? readCellAt(l2Anchor.y, colX) : null;
      const r3 = l3Anchor ? readCellAt(l3Anchor.y, colX) : null;

      const rawVals = [r1, r2, r3];
      const hasAnyNumber = rawVals.some((v) => typeof v === 'number');
      if (!hasAnyNumber) {
        return { L1: null, L2: null, L3: null };
      }

      // In SRMIST LOCF tables, '-' alongside numeric rows totaling 100% explicitly means 0%
      const toNum = (v: number | null | 'dash') =>
        typeof v === 'number' ? v : v === 'dash' ? 0 : null;
      return {
        L1: toNum(r1),
        L2: toNum(r2),
        L3: toNum(r3),
      };
    };

    const cla1 = parseTriplet(cla1TheoryX);
    const cla2 = parseTriplet(cla2TheoryX);
    const finalExam = theoryHeaders.length >= 3 ? parseTriplet(finalTheoryX) : undefined;
    const hasFinal =
      finalExam && (finalExam.L1 !== null || finalExam.L2 !== null || finalExam.L3 !== null);

    return {
      cla1,
      cla2,
      ...(hasFinal ? { finalExam } : {}),
      note: 'CLA-1 (20% · Units I–III), CLA-2 (20% · Units IV–V), Final Exam (60% · Units I–V)',
    };
  }

  return empty;
}

/**
 * Fallback generic LOCF text parser for non-SRMIST portrait PCI / Pharm.D / M.Pharm syllabus PDFs
 * that use explicit headings like "Course Code", "Scope:", "Objectives:", "UNIT - I", "Recommended Books".
 * Never fabricates missing data.
 */
function parseGenericLocfPages(
  pages: PageData[],
  batchId: string,
  academicYear: string,
  programme: string,
  regulation: string,
  sourcePdfName: string
): { subjects: Subject[]; excludedSubjects: ExcludedLocfCourse[]; notes: string[] } {
  const notes: string[] = [];
  const fullText = pages.map((p) => p.text).join('\n');
  const now = new Date().toISOString();

  // Detect course blocks beginning with a course code header like "BP101T. HUMAN ANATOMY..." or "Course Code: MP101T"
  const headerRe =
    /(?:^|\n)\s*(?:Course\s*Code\s*[:–-]?\s*)?((?:26)?[A-Z]{2,5}\d{3}[A-Z0-9]{0,5})\s*[.:–-]\s*([A-Za-z][^\n]{3,140})/gm;

  const matches: { index: number; code: string; name: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = headerRe.exec(fullText)) !== null) {
    const code = m[1].trim().toUpperCase();
    const name = m[2].trim();
    if (/^(UNIT|CLO|CLR|PO|PSO|ISBN|PAGE)$/i.test(code)) continue;
    matches.push({ index: m.index, code, name });
  }

  const subjects: Subject[] = [];
  const excludedSubjects: ExcludedLocfCourse[] = [];
  const seenCodes = new Set<string>();

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    if (seenCodes.has(cur.code)) continue;
    seenCodes.add(cur.code);

    const endIdx = matches[i + 1]?.index ?? fullText.length;
    const block = fullText.slice(cur.index, Math.min(endIdx, cur.index + 24000));

    // Only accept blocks that contain at least Unit or Scope or CLO indicators
    if (!/(UNIT\s*[-–]?\s*[I1V]|Scope\s*:|Objectives\s*:|CLO[-–]?\s*1|CO\s*1)/i.test(block)) {
      continue;
    }

    const creditMatch = block.match(/Credits?\s*[:–-]?\s*(\d)/i);
    const credits = creditMatch ? parseInt(creditMatch[1], 10) : 3;
    const semMatch = block.match(/Semester\s*[:–-]?\s*([1-8]|I{1,3}|IV|VI{0,3})/i);
    const romanToNum: Record<string, number> = {
      I: 1,
      II: 2,
      III: 3,
      IV: 4,
      V: 5,
      VI: 6,
      VII: 7,
      VIII: 8,
    };
    const parsedSem = semMatch
      ? romanToNum[semMatch[1].toUpperCase()] ?? parseInt(semMatch[1], 10)
      : inferSemesterFromCode(cur.code, new Map());
    const semester = (parsedSem && parsedSem >= 1 && parsedSem <= 8 ? parsedSem : 1) as Subject['semester'];
    const year = Math.ceil(semester / 2) as Subject['year'];

    const classification = classifyCourse(cur.code, cur.name, '', credits > 0 ? credits : 0, 0);
    if (classification !== 'Theory') {
      excludedSubjects.push({
        code: cur.code,
        name: cur.name,
        classification,
        credits,
        semester,
        category: '',
        reason: `Excluded from Academic Curriculum (${classification} subject — Theory-only policy).`,
      });
      continue;
    }

    const scopeMatch = block.match(/Scope\s*[:–-]?\s*([\s\S]*?)(?=\n\s*(?:Objectives?|Course\s+Objectives?|UNIT\s*[-–]?\s*[I1]|Syllabus|Course\s+Content))/i);
    const scope = scopeMatch ? scopeMatch[1].replace(/\s+/g, ' ').trim() : undefined;

    const objMatch = block.match(/(?:Course\s+)?Objectives?\s*[:–-]?\s*([\s\S]*?)(?=\n\s*(?:UNIT\s*[-–]?\s*[I1]|Course\s+Content|Syllabus|Course\s+Outcomes|CLO))/i);
    const objectives = objMatch
      ? objMatch[1]
          .split(/\n+/)
          .map((l) => l.replace(/^[\d•\-*.)\s]+/, '').trim())
          .filter((l) => l.length >= 6)
      : undefined;

    const booksMatch = block.match(/(?:Recommended\s+Books|Text\s*Books|Reference\s+Books|Resources)\s*[:–-]?\s*([\s\S]*?)$/i);
    const recommendedBooks = booksMatch
      ? booksMatch[1]
          .split(/\n+/)
          .map((l) => l.replace(/^[\d•\-*.)\s]+/, '').trim())
          .filter((l) => l.length >= 6)
          .slice(0, 30)
      : undefined;

    const unitDefs: SyllabusUnit[] = [];
    const unitRe = /UNIT\s*[-–]?\s*(I{1,3}|IV|V|[1-5])\s*[:–-]?\s*([^\n]*)/gi;
    const unitStarts: { uNum: UnitNumber; title: string; start: number; endHeader: number }[] = [];
    let um: RegExpExecArray | null;
    while ((um = unitRe.exec(block)) !== null) {
      const token = um[1].toUpperCase();
      const num = (romanToNum[token] ?? parseInt(token, 10)) as UnitNumber;
      if (num >= 1 && num <= 5 && !unitStarts.some((x) => x.uNum === num)) {
        unitStarts.push({
          uNum: num,
          title: um[2].replace(/\(\s*\d+\s*Hours?\s*\)/i, '').trim(),
          start: um.index,
          endHeader: um.index + um[0].length,
        });
      }
    }
    for (let uIdx = 0; uIdx < unitStarts.length; uIdx++) {
      const u = unitStarts[uIdx];
      const nextPos = unitStarts[uIdx + 1]?.start ?? block.length;
      const body = block
        .slice(u.endHeader, Math.min(nextPos, u.endHeader + 4000))
        .split(/(?:Recommended\s+Books|Text\s*Books|Reference\s+Books|Resources|Course\s+Outcomes)/i)[0]
        .trim();
      const lines = body
        .split(/\n+/)
        .map((l) => l.trim())
        .filter((l) => l.length >= 4);
      const topics: SyllabusTopic[] = lines.map((line, idx) => ({
        id: generateId('top'),
        sessionCode: `S${idx + 1}`,
        title: `S${idx + 1}: ${line.replace(/^S\d{1,2}\s*[:–-]\s*/i, '')}`,
        subtopics: [],
      }));
      unitDefs.push({
        unitNumber: u.uNum,
        title: u.title,
        topics,
      });
    }

    const sub: Subject = {
      id: generateId('sub'),
      programme,
      regulation,
      academicYear,
      year,
      semester,
      code: cur.code,
      name: cur.name,
      credits,
      category: 'Core Course',
      classification: 'Theory',
      courseInfo: { credits },
      ...(scope ? { scope } : {}),
      ...(objectives && objectives.length > 0 ? { objectives } : {}),
      ...(recommendedBooks && recommendedBooks.length > 0 ? { recommendedBooks } : {}),
      sourcePdfName,
      units: unitDefs,
      clos: [],
      assessmentDistribution: {
        cla1: { L1: null, L2: null, L3: null },
        cla2: { L1: null, L2: null, L3: null },
      },
      published: false,
      curriculumBatchId: batchId,
      incompleteFields: [],
      createdAt: now,
      updatedAt: now,
    };
    sub.incompleteFields = computeIncompleteSubjectFields(sub);
    subjects.push(sub);
  }

  if (subjects.length === 0) {
    notes.push(
      'No recognizable Theory LOCF syllabus sections were detected in this PDF. Verify the PDF format or use Add Subject for manual entry.'
    );
  } else {
    notes.push(
      `Extracted ${subjects.length} eligible Theory subject(s) using generic LOCF parser (${excludedSubjects.length} Practical/non-Theory excluded).`
    );
  }

  return { subjects, excludedSubjects, notes };
}

/**
 * Pure extraction engine operating on pre-extracted PDF page tokens (testable in Node & browser).
 * Strictly excludes Practical, Internship, and Project subjects from returned `subjects`.
 */
export function parseLocfPages(
  pages: PageData[],
  params: {
    fileName: string;
    fileSize: number;
    academicYear: string;
    uploadedBy: string;
    programme: string;
    regulation: string;
  }
): LocfExtractionOutput {
  const { fileName, fileSize, academicYear, uploadedBy, programme, regulation } = params;
  const totalPages = pages.length;
  const nonEmptyPages = pages.filter((p) => p.text.trim().length > 0).length;
  const totalCharacters = pages.reduce((sum, p) => sum + p.text.trim().length, 0);

  // Explicit scanned/image-only PDF detection (never return empty silent success)
  const avgCharsPerPage = totalPages > 0 ? totalCharacters / totalPages : 0;
  if (totalPages > 0 && (totalCharacters < 80 || (nonEmptyPages <= Math.floor(totalPages * 0.15) && avgCharsPerPage < 40))) {
    throw new LocfExtractionError(
      'scanned_pdf_ocr_required',
      `This PDF appears to be scanned or image-only (${totalPages} page(s), ${totalCharacters} extractable text characters). OCR text recognition is required before automated LOCF extraction.`,
      `nonEmptyPages=${nonEmptyPages}/${totalPages}, avgCharsPerPage=${avgCharsPerPage.toFixed(1)}`
    );
  }

  const batchId = generateId('batch');
  const notes: string[] = [];
  const now = new Date().toISOString();
  const semLookup = buildSemesterLookup(pages);

  // Identify every SRMIST course start page (top header row with "Code" + course code + "Title" + "Category")
  const courseStarts: {
    pageIdx: number;
    codeLabelY: number;
    code: string;
    title: string;
    category: string;
    l: number;
    t: number;
    p: number;
    c: number;
  }[] = [];

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const scale = page.width > 0 ? page.width / 842 : 1;
    const codeLabel = page.tokens.find(
      (tok) => tok.x < 55 * scale && tok.y > 470 && /^Code$/i.test(tok.str)
    );
    if (!codeLabel) continue;

    const headerTokens = page.tokens
      .filter((tok) => Math.abs(tok.y - codeLabel.y) <= 14)
      .sort((a, b) => a.x - b.x);

    const titleIdx = headerTokens.findIndex((t) => /^Title$/i.test(t.str));
    const catIdx = headerTokens.findIndex((t) => /^Category$/i.test(t.str));
    const lIdx = headerTokens.findIndex((t) => t.x > 600 * scale && /^L$/i.test(t.str));

    const codeTokens = headerTokens.filter(
      (t) =>
        t.x > codeLabel.x + 5 &&
        (titleIdx > -1 ? t.x < headerTokens[titleIdx].x - 2 : t.x < 125 * scale)
    );
    const code = joinTokens(codeTokens).replace(/\s+/g, '').toUpperCase();
    if (!code || code.length < 4) continue;

    const titleStart = titleIdx > -1 ? headerTokens[titleIdx].x + 16 : 135 * scale;
    const titleEnd = catIdx > -1 ? headerTokens[catIdx].x - 2 : 450 * scale;
    const title = joinTokens(
      headerTokens.filter((t) => t.x >= titleStart && t.x < titleEnd)
    );

    const catStart = catIdx > -1 ? headerTokens[catIdx].x + 30 : 485 * scale;
    const catEnd = lIdx > -1 ? headerTokens[lIdx].x - 2 : 680 * scale;
    const category = joinTokens(
      headerTokens.filter((t) => t.x >= catStart && t.x < catEnd)
    );

    const ltpcTokens = headerTokens
      .filter((t) => t.x >= (lIdx > -1 ? headerTokens[lIdx].x : 680 * scale))
      .map((t) => t.str.trim())
      .filter(Boolean);

    const readAfter = (key: string): number => {
      const idx = ltpcTokens.findIndex((s) => s.toUpperCase() === key);
      if (idx > -1 && ltpcTokens[idx + 1] && /^\d+$/.test(ltpcTokens[idx + 1])) {
        return parseInt(ltpcTokens[idx + 1], 10);
      }
      return 0;
    };

    const l = readAfter('L');
    const t = readAfter('T');
    const p = readAfter('P');
    const c = readAfter('C');

    courseStarts.push({
      pageIdx: i,
      codeLabelY: codeLabel.y,
      code,
      title,
      category,
      l,
      t,
      p,
      c,
    });
  }

  let subjects: Subject[] = [];
  let excludedSubjects: ExcludedLocfCourse[] = [];
  let parserMode: 'srmist_locf_table' | 'generic_locf_text' = 'srmist_locf_table';

  if (courseStarts.length > 0) {
    const seenCodes = new Set<string>();

    for (let i = 0; i < courseStarts.length; i++) {
      const cur = courseStarts[i];
      if (seenCodes.has(cur.code)) continue;
      seenCodes.add(cur.code);

      const nextStartPage = courseStarts[i + 1]?.pageIdx ?? pages.length;
      const coursePages = pages.slice(cur.pageIdx, Math.min(nextStartPage, cur.pageIdx + 6));

      const classification = classifyCourse(cur.code, cur.title, cur.category, cur.l, cur.p);
      const detectedSem = inferSemesterFromCode(cur.code, semLookup);
      const semester = (detectedSem && detectedSem >= 1 && detectedSem <= 8
        ? detectedSem
        : 1) as Subject['semester'];
      const year = Math.ceil(semester / 2) as Subject['year'];

      // STRICT PRACTICAL & NON-THEORY EXCLUSION BEFORE EXTRACTION OUTPUT
      if (classification !== 'Theory') {
        excludedSubjects.push({
          code: cur.code,
          name: cur.title,
          classification,
          credits: cur.c,
          semester,
          category: cur.category,
          reason:
            classification === 'Practical'
              ? 'Practical subject strictly excluded from Academic Curriculum (Theory-only).'
              : `${classification} course excluded from Academic Curriculum (Theory-only).`,
        });
        continue;
      }

      const courseInfo = parseSrmistCourseInfoHeader(
        coursePages[0],
        cur.codeLabelY,
        cur.l,
        cur.t,
        cur.p,
        cur.c
      );
      const units = parseSrmistUnits(coursePages);
      const clos = parseSrmistClos(coursePages);
      const recommendedBooks = parseSrmistResources(coursePages);
      const { rationale, scope, objectives } = parseSrmistRationaleAndScope(coursePages);
      const assessmentDistribution = parseSrmistAssessmentDistribution(coursePages);

      if (rationale.length > 0) {
        courseInfo.rationale = rationale;
      }

      const sub: Subject = {
        id: generateId('sub'),
        programme,
        regulation,
        academicYear,
        year,
        semester,
        code: cur.code,
        name: cur.title,
        credits: cur.c,
        category: cur.category,
        classification: 'Theory',
        courseInfo,
        ...(scope ? { scope } : {}),
        ...(objectives && objectives.length > 0 ? { objectives } : {}),
        ...(recommendedBooks.length > 0 ? { recommendedBooks } : {}),
        sourcePdfName: fileName,
        units,
        clos,
        assessmentDistribution,
        published: false,
        curriculumBatchId: batchId,
        incompleteFields: [],
        createdAt: now,
        updatedAt: now,
      };

      const missing = computeIncompleteSubjectFields(sub);
      if (detectedSem === null && !missing.includes('Semester')) {
        missing.push('Semester (verify detected value)');
      }
      sub.incompleteFields = missing;
      subjects.push(sub);
    }

    const excludedPracticalCount = excludedSubjects.filter(
      (e) => e.classification === 'Practical'
    ).length;
    const excludedOtherCount = excludedSubjects.length - excludedPracticalCount;
    const incompleteTheory = subjects.filter((s) => s.incompleteFields.length > 0).length;

    notes.push(
      `Extracted ${subjects.length} eligible Theory subject(s) from ${totalPages} pages (${excludedPracticalCount} Practical and ${excludedOtherCount} other non-Theory course(s) strictly excluded).`
    );
    if (incompleteTheory > 0) {
      notes.push(
        `${incompleteTheory} Theory subject(s) have warnings or incomplete fields — review and edit before final confirmation.`
      );
    }
  } else {
    parserMode = 'generic_locf_text';
    const generic = parseGenericLocfPages(
      pages,
      batchId,
      academicYear,
      programme,
      regulation,
      fileName
    );
    subjects = generic.subjects;
    excludedSubjects = generic.excludedSubjects;
    notes.push(...generic.notes);

    if (subjects.length === 0 && excludedSubjects.length === 0) {
      throw new LocfExtractionError(
        'text_extraction_failed',
        'Text was read from the PDF, but no structured LOCF Theory subjects could be identified. Confirm this PDF is an official LOCF syllabus document, or enter subjects using Add Subject.',
        `pages=${totalPages}, totalCharacters=${totalCharacters}`
      );
    }
  }

  // Keep rawTextExcerpt strictly below Firestore 40,000-character rule cap
  const excerptChunks: string[] = [];
  let excerptLen = 0;
  for (const p of pages) {
    const chunk = `--- Page ${p.pageNumber} ---\n${p.text}`;
    if (excerptLen + chunk.length > 34000) break;
    excerptChunks.push(chunk);
    excerptLen += chunk.length + 2;
  }
  const rawTextExcerpt = excerptChunks.join('\n\n').slice(0, 35000);

  const excludedPracticalCount = excludedSubjects.filter(
    (e) => e.classification === 'Practical'
  ).length;
  const excludedOtherCount = excludedSubjects.length - excludedPracticalCount;

  const batch: CurriculumBatch = {
    id: batchId,
    fileName: fileName.slice(0, 260),
    fileSize,
    programme,
    regulation,
    academicYear,
    uploadedBy,
    uploadedAt: now,
    publishedAt: null,
    status: 'draft',
    totalPages,
    totalExtracted: subjects.length,
    theoryCount: subjects.length,
    nonTheoryCount: excludedSubjects.length,
    rawTextExcerpt,
    extractionNotes: notes,
  };

  return {
    batch,
    subjects,
    excludedSubjects,
    fullExtractedText: rawTextExcerpt,
    diagnostics: {
      totalPages,
      nonEmptyPages,
      totalCharacters,
      detectedCourseBlocks: subjects.length + excludedSubjects.length,
      eligibleTheoryCount: subjects.length,
      excludedPracticalCount,
      excludedOtherCount,
      parserMode,
    },
  };
}

export function createBlankSubject(
  academicYear: string,
  batchId?: string,
  programme = 'B.Pharm',
  regulation = 'PCI 2026'
): Subject {
  const now = new Date().toISOString();
  const base: Subject = {
    id: generateId('sub'),
    programme,
    regulation,
    academicYear,
    year: 1,
    semester: 1,
    code: '',
    name: '',
    credits: 3,
    category: 'Discipline Core Courses',
    classification: 'Theory',
    courseInfo: {
      lectureHours: 3,
      tutorialHours: 0,
      practicalHours: 0,
      credits: 3,
      offeringDepartment: '',
      prerequisites: 'Nil',
      corequisites: 'Nil',
      progressiveCourses: 'Nil',
      dataBookStandards: 'Nil',
      rationale: [],
    },
    scope: '',
    objectives: [],
    recommendedBooks: [],
    units: ([1, 2, 3, 4, 5] as UnitNumber[]).map((u) => ({
      unitNumber: u,
      title: '',
      topics: [],
    })),
    clos: [],
    assessmentDistribution: {
      cla1: { L1: null, L2: null, L3: null },
      cla2: { L1: null, L2: null, L3: null },
      finalExam: { L1: null, L2: null, L3: null },
      note: '',
    },
    published: true,
    curriculumBatchId: batchId,
    incompleteFields: [],
    createdAt: now,
    updatedAt: now,
  };
  base.incompleteFields = computeIncompleteSubjectFields(base);
  return base;
}
