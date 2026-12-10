import * as pdfjsLib from 'pdfjs-dist';
import { computeIncompleteSubjectFields } from '../rules/pci2026';
import type {
  CLODefinition,
  CorrelationMapping,
  CourseClassification,
  CurriculumBatch,
  Subject,
  SyllabusTopic,
  SyllabusUnit,
  UnitNumber,
} from '../types/exam';
import { generateId } from './db';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

export interface LocfExtractionOutput {
  batch: CurriculumBatch;
  subjects: Subject[];
  fullExtractedText: string;
}

interface PositionedToken {
  x: number;
  y: number;
  str: string;
}

interface PageData {
  pageNumber: number;
  width: number;
  tokens: PositionedToken[];
  text: string;
}

function classifyCourse(code: string, name: string, category: string, l: number, p: number): CourseClassification {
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

function groupTokensIntoRows(tokens: PositionedToken[], yTolerance = 4): PositionedToken[][] {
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

function joinTokens(tokens: PositionedToken[]): string {
  return tokens
    .map((t) => t.str)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract Semester lookup map from the Course Index and Semester summary pages (pages 1..14)
 */
function buildSemesterLookup(pages: PageData[]): Map<string, number> {
  const map = new Map<string, number>();

  for (const page of pages.slice(0, Math.min(20, pages.length))) {
    // Pattern 1: Course Index rows ("1  26BP101T  Basics of Python...  15")
    if (/Course\s+Index/i.test(page.text) || /^\s*Semester\s+Course\s+Code/im.test(page.text)) {
      const rows = groupTokensIntoRows(page.tokens, 3);
      for (const row of rows) {
        const line = joinTokens(row);
        const m = line.match(/^([1-8])\s+((?:26)?[A-Z]{2,4}\d{3}[A-Z0-9]*)\b/);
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
        const codes = body.match(/\b(?:26)?BP\d{3}[A-Z][A-Z0-9]*\b/g) ?? [];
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
  const m = upper.match(/BP([1-8])\d{2}/);
  if (m) return parseInt(m[1], 10);
  return null;
}

/**
 * Parse the 5-column SRMIST "Title & Content" syllabus table (Unit 1 .. Unit 5)
 * across one or more consecutive pages belonging to the same course.
 */
function parseSrmistUnits(coursePages: PageData[]): SyllabusUnit[] {
  // Exact 5 unit column bands on SRMIST 842pt landscape LOCF pages
  const colBounds = [
    { unit: 1 as UnitNumber, minX: 65, maxX: 215 },
    { unit: 2 as UnitNumber, minX: 215, maxX: 362 },
    { unit: 3 as UnitNumber, minX: 362, maxX: 510 },
    { unit: 4 as UnitNumber, minX: 510, maxX: 658 },
    { unit: 5 as UnitNumber, minX: 658, maxX: 900 },
  ];

  const getCol = (x: number): UnitNumber | null => {
    for (const b of colBounds) {
      if (x >= b.minX && x < b.maxX) return b.unit;
    }
    return null;
  };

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
    // Stop scanning syllabus pages once we hit Resources / Rationale / Outcomes
    const hasResources = page.tokens.some(
      (t) => t.x < 80 && /^(Resources|Rationale|Outcomes)$/i.test(t.str)
    );
    const hasTitleContent = page.tokens.some((t) => t.x < 75 && /^Title\s*&?$/i.test(t.str));

    if (hasTitleContent) {
      inSyllabusTable = true;
    } else if (hasResources && !hasTitleContent) {
      inSyllabusTable = false;
      continue;
    }

    if (!inSyllabusTable) continue;

    // Locate anchor Y coordinates on this page
    const titleTok = page.tokens.find((t) => t.x < 75 && /^Title\s*&?$/i.test(t.str));
    const sessionCountTok = page.tokens.find((t) => t.x < 75 && /^Session$/i.test(t.str));
    const countLabelTok = sessionCountTok
      ? page.tokens.find(
          (t) =>
            t.x < 75 &&
            /^Count$/i.test(t.str) &&
            t.y <= sessionCountTok.y &&
            t.y >= sessionCountTok.y - 16
        )
      : undefined;

    // Find S1, S2, ... markers in left column (x < 65)
    const sMarkers = page.tokens
      .filter((t) => t.x < 65 && /^S\d{1,2}$/.test(t.str))
      .sort((a, b) => b.y - a.y);

    // 1. Unit titles band (between Title & Content and Session Count)
    if (titleTok && sessionCountTok) {
      const topY = titleTok.y + 14;
      const botY = sessionCountTok.y + 6;
      const titleTokens = page.tokens
        .filter((t) => t.x >= 65 && t.y <= topY && t.y > botY)
        .sort((a, b) => b.y - a.y || a.x - b.x);

      for (const tok of titleTokens) {
        const col = getCol(tok.x);
        if (col) unitTitles[col].push(tok.str);
      }

      // 2. Session Count band (hours per unit)
      const firstSY = sMarkers[0]?.y ?? sessionCountTok.y - 25;
      const countTokens = page.tokens.filter(
        (t) => t.x >= 65 && t.y <= botY && t.y > firstSY + 10 && /^\d{1,2}$/.test(t.str)
      );
      for (const tok of countTokens) {
        const col = getCol(tok.x);
        if (col && unitHours[col] === undefined) {
          unitHours[col] = parseInt(tok.str, 10);
        }
      }
    }

    // 3. Session rows S1..Sn: assign every content token to its nearest S-marker row
    if (sMarkers.length > 0) {
      const lastSY = sMarkers[sMarkers.length - 1].y;
      const assessmentTok = page.tokens.find(
        (t) => t.x < 75 && /^Assessment$/i.test(t.str) && t.y < lastSY
      );
      const upperLimitY = countLabelTok
        ? countLabelTok.y - 4
        : sessionCountTok
        ? sessionCountTok.y - 14
        : 540;
      const lowerLimitY = assessmentTok ? assessmentTok.y + 7 : 38; // strictly above Assessment / CLA banner or footer
      const bodyTokens = page.tokens
        .filter(
          (t) =>
            t.x >= 65 &&
            t.y < upperLimitY &&
            t.y > lowerLimitY &&
            !/^CLA\s*[-–]\s*[12]\b/i.test(t.str)
        )
        .sort((a, b) => b.y - a.y || a.x - b.x);

      // Compute row boundaries halfway between adjacent S markers
      const bands = sMarkers.map((m, i) => {
        const prev = sMarkers[i - 1];
        const next = sMarkers[i + 1];
        const maxY = prev ? (prev.y + m.y) / 2 : upperLimitY;
        const minY = next ? (m.y + next.y) / 2 : lowerLimitY;
        return { label: m.str, maxY, minY };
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

  // If none of the 5 units had topics or titles, return empty array so incomplete fields are flagged
  const hasAnyContent = units.some((u) => u.title || u.topics.length > 0);
  return hasAnyContent ? units : [];
}

/**
 * Parse SRMIST Outcomes (CLO) matrix including Depth (K/KH/SH/D), L, EP%, EA%, PO1..PO11, PSO1..PSO3
 */
function parseSrmistClos(coursePages: PageData[]): CLODefinition[] {
  const clos: CLODefinition[] = [];

  for (const page of coursePages) {
    const outcomesTok = page.tokens.find((t) => t.x < 75 && /^Outcomes$/i.test(t.str));
    if (!outcomesTok) continue;

    // Detect exact X positions for PO1..PO11 and PSO1..PSO3 headers on this page
    const headerBandTokens = page.tokens.filter(
      (t) => Math.abs(t.y - (outcomesTok.y - 10)) <= 16
    );

    const colCenters: { code: string; kind: 'po' | 'pso'; x: number }[] = [];
    for (const tok of headerBandTokens) {
      const poMatch = tok.str.match(/^PO(\d{1,2})$/i);
      if (poMatch) {
        colCenters.push({ code: `PO${poMatch[1]}`, kind: 'po', x: tok.x + 5 });
      } else if (/^PSO1\s+PSO2\s+PSO3$/i.test(tok.str)) {
        // Pdfjs sometimes merges "PSO1 PSO2 PSO3" into one string token starting around x=763
        colCenters.push({ code: 'PSO1', kind: 'pso', x: tok.x + 6 });
        colCenters.push({ code: 'PSO2', kind: 'pso', x: tok.x + 23 });
        colCenters.push({ code: 'PSO3', kind: 'pso', x: tok.x + 39 });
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
        colCenters.push({ code: `PO${idx + 1}`, kind: 'po', x })
      );
      [768, 786, 802].forEach((x, idx) =>
        colCenters.push({ code: `PSO${idx + 1}`, kind: 'pso', x })
      );
    }

    // Find CLO-1 .. CLO-6 markers below Outcomes header
    const legendTok = page.tokens.find(
      (t) => t.x < 75 && /K\s*=\s*Knows/i.test(t.str) && t.y < outcomesTok.y
    );
    const minY = legendTok ? legendTok.y + 3 : outcomesTok.y - 120;

    const cloMarkers = page.tokens
      .filter((t) => t.x < 68 && /^CLO[-–]?\d+$/i.test(t.str) && t.y < outcomesTok.y && t.y > minY)
      .sort((a, b) => b.y - a.y);

    for (let i = 0; i < cloMarkers.length; i++) {
      const m = cloMarkers[i];
      const nextY = cloMarkers[i + 1]?.y ?? minY;
      const bandTop = m.y + 5;
      const bandBot = i + 1 < cloMarkers.length ? (m.y + nextY) / 2 + 1 : minY;

      const rowTokens = page.tokens
        .filter((t) => t.y <= bandTop && t.y > bandBot && t.x >= 65)
        .sort((a, b) => b.y - a.y || a.x - b.x);

      const statement = joinTokens(rowTokens.filter((t) => t.x >= 65 && t.x < 425));

      // Depth checkmarks (K (C), KH (D), SH (I), D (O)) + L / EP (%) / EA (%)
      const depthLabels: string[] = [];
      for (const tok of rowTokens.filter((t) => t.x >= 425 && t.x < 495)) {
        if (tok.str.includes('√') || tok.str.includes('✓')) {
          if (tok.x < 443) depthLabels.push('K (C)');
          else if (tok.x < 459) depthLabels.push('KH (D)');
          else if (tok.x < 476) depthLabels.push('SH (I)');
          else depthLabels.push('D (O)');
        }
      }
      const levelTok = rowTokens.find(
        (t) => t.x >= 494 && t.x < 510 && /^[1-6]$/.test(t.str)
      );
      const epTok = rowTokens.find((t) => t.x >= 510 && t.x < 527 && /^\d{1,3}$/.test(t.str));
      const eaTok = rowTokens.find((t) => t.x >= 527 && t.x < 544 && /^\d{1,3}$/.test(t.str));

      // PO & PSO correlation values (1, 2, 3) matched by nearest X column center
      const poMappings: CorrelationMapping[] = [];
      const psoMappings: CorrelationMapping[] = [];

      const matrixTokens = rowTokens.filter(
        (t) => t.x >= 542 && /^[123]$/.test(t.str)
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
        if (best && bestDist <= 14) {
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
 * Parse SRMIST "# Level of Thinking" table for subject-specific CLA-1 & CLA-2 Theory L1/L2/L3 %
 */
function parseSrmistAssessmentDistribution(coursePages: PageData[]): {
  cla1: { L1: number | null; L2: number | null; L3: number | null };
  cla2: { L1: number | null; L2: number | null; L3: number | null };
} {
  const empty = {
    cla1: { L1: null as number | null, L2: null as number | null, L3: null as number | null },
    cla2: { L1: null as number | null, L2: null as number | null, L3: null as number | null },
  };

  for (const page of coursePages) {
    const headerTok = page.tokens.find((t) => /Level\s+of\s+Thinking/i.test(t.str));
    if (!headerTok) continue;

    // Locate CLA-1 Theory and CLA-2 Theory X centers dynamically
    const theoryHeaders = page.tokens
      .filter((t) => /^Theory$/i.test(t.str) && t.y < headerTok.y && t.y > headerTok.y - 30)
      .sort((a, b) => a.x - b.x);

    const cla1TheoryX = theoryHeaders[0]?.x ?? 129;
    const cla2TheoryX = theoryHeaders[1]?.x ?? 243;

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
      (t) => t.x < 100 && /Remember/i.test(t.str) && t.y < headerTok.y
    );
    const l2Anchor = page.tokens.find(
      (t) => t.x < 100 && /Apply/i.test(t.str) && t.y < headerTok.y
    );
    const l3Anchor = page.tokens.find(
      (t) => t.x < 100 && /Evaluate/i.test(t.str) && t.y < headerTok.y
    );

    if (!l1Anchor && !l2Anchor && !l3Anchor) continue;

    const parseTriplet = (colX: number) => {
      const r1 = l1Anchor ? readCellAt(l1Anchor.y - 3, colX) ?? readCellAt(l1Anchor.y, colX) : null;
      const r2 = l2Anchor ? readCellAt(l2Anchor.y, colX) : null;
      const r3 = l3Anchor ? readCellAt(l3Anchor.y, colX) : null;

      const rawVals = [r1, r2, r3];
      const hasAnyNumber = rawVals.some((v) => typeof v === 'number');
      if (!hasAnyNumber) {
        return { L1: null, L2: null, L3: null };
      }

      // In SRMIST LOCF tables, '-' alongside numeric rows totaling 100% explicitly means 0%
      const toNum = (v: number | null | 'dash') => (typeof v === 'number' ? v : v === 'dash' ? 0 : null);
      return {
        L1: toNum(r1),
        L2: toNum(r2),
        L3: toNum(r3),
      };
    };

    return {
      cla1: parseTriplet(cla1TheoryX),
      cla2: parseTriplet(cla2TheoryX),
    };
  }

  return empty;
}

/**
 * Extract all courses from an SRMIST B.Pharm PCI 2026 LOCF PDF accurately using page geometry.
 */
function parseSrmistLocfPages(
  pages: PageData[],
  batchId: string,
  academicYear: string,
  programme: string,
  regulation: string
): { subjects: Subject[]; notes: string[] } {
  const notes: string[] = [];
  const now = new Date().toISOString();
  const semLookup = buildSemesterLookup(pages);

  // Identify every course start page (has top header row with "Code" + course code + "Title" + "Category")
  const courseStarts: {
    pageIdx: number;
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
    const codeLabel = page.tokens.find((tok) => tok.x < 50 && tok.y > 490 && /^Code$/i.test(tok.str));
    if (!codeLabel) continue;

    // Collect tokens on the header band near codeLabel.y
    const headerTokens = page.tokens
      .filter((tok) => Math.abs(tok.y - codeLabel.y) <= 14)
      .sort((a, b) => a.x - b.x);

    const titleIdx = headerTokens.findIndex((t) => /^Title$/i.test(t.str));
    const catIdx = headerTokens.findIndex((t) => /^Category$/i.test(t.str));
    const lIdx = headerTokens.findIndex((t) => t.x > 640 && /^L$/i.test(t.str));

    const codeTokens = headerTokens.filter(
      (t) =>
        t.x > codeLabel.x + 5 &&
        (titleIdx > -1 ? t.x < headerTokens[titleIdx].x - 2 : t.x < 120)
    );
    const code = joinTokens(codeTokens).replace(/\s+/g, '').toUpperCase();
    if (!code || code.length < 4) continue;

    const titleStart = titleIdx > -1 ? headerTokens[titleIdx].x + 16 : 135;
    const titleEnd = catIdx > -1 ? headerTokens[catIdx].x - 2 : 450;
    const title = joinTokens(
      headerTokens.filter((t) => t.x >= titleStart && t.x < titleEnd)
    );

    const catStart = catIdx > -1 ? headerTokens[catIdx].x + 30 : 485;
    const catEnd = lIdx > -1 ? headerTokens[lIdx].x - 2 : 680;
    const category = joinTokens(
      headerTokens.filter((t) => t.x >= catStart && t.x < catEnd)
    );

    // Parse L T P C numbers cleanly
    const ltpcTokens = headerTokens
      .filter((t) => t.x >= (lIdx > -1 ? headerTokens[lIdx].x : 680))
      .map((t) => t.str);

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

    courseStarts.push({ pageIdx: i, code, title, category, l, t, p, c });
  }

  if (courseStarts.length === 0) {
    notes.push(
      'No SRMIST LOCF syllabus tables were detected in this PDF. You can inspect the raw text or add courses manually.'
    );
    return { subjects: [], notes };
  }

  const subjects: Subject[] = [];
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

    const units = classification === 'Theory' ? parseSrmistUnits(coursePages) : [];
    const clos = parseSrmistClos(coursePages);
    const assessmentDistribution =
      classification === 'Theory'
        ? parseSrmistAssessmentDistribution(coursePages)
        : {
            cla1: { L1: null, L2: null, L3: null },
            cla2: { L1: null, L2: null, L3: null },
          };

    const sub: Subject = {
      id: generateId('sub'),
      programme,
      regulation,
      academicYear,
      year,
      semester,
      code: cur.code,
      name: cur.title,
      credits: cur.c >= 1 && cur.c <= 4 ? cur.c : cur.c,
      category: cur.category,
      classification,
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

  const theoryCount = subjects.filter((s) => s.classification === 'Theory').length;
  const incompleteTheory = subjects.filter(
    (s) => s.classification === 'Theory' && s.incompleteFields.length > 0
  ).length;

  notes.push(
    `Extracted ${subjects.length} courses (${theoryCount} Theory eligible, ${
      subjects.length - theoryCount
    } Practical/Project/Non-Theory excluded).`
  );
  if (incompleteTheory > 0) {
    notes.push(
      `${incompleteTheory} Theory course(s) have incomplete or unverified fields — inspect and confirm before publishing.`
    );
  }

  return { subjects, notes };
}

/**
 * Core binary PDF extraction entry point accepting any ArrayBuffer (uploaded file or attached LOCF PDF).
 */
export async function extractLocfPdfBuffer(
  arrayBuffer: ArrayBuffer,
  fileName: string,
  fileSize: number,
  academicYear: string,
  uploadedBy: string,
  onProgress?: (currentPage: number, totalPages: number) => void,
  programme = 'B.Pharm',
  regulation = 'PCI 2026'
): Promise<LocfExtractionOutput> {
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;
  const totalPages = pdf.numPages;

  const pages: PageData[] = [];
  const excerptChunks: string[] = [];

  for (let p = 1; p <= totalPages; p++) {
    onProgress?.(p, totalPages);
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 1 });
    const textContent = await page.getTextContent();

    const tokens: PositionedToken[] = [];
    for (const item of textContent.items) {
      if ('str' in item && item.str.trim()) {
        tokens.push({
          x: Math.round(item.transform[4]),
          y: Math.round(item.transform[5]),
          str: item.str.trim(),
        });
      }
    }

    const rows = groupTokensIntoRows(tokens, 4);
    const pageText = rows.map((r) => joinTokens(r)).join('\n');
    pages.push({ pageNumber: p, width: viewport.width, tokens, text: pageText });

    if (excerptChunks.join('\n').length < 60000) {
      excerptChunks.push(`--- Page ${p} ---\n${pageText}`);
    }
  }

  const batchId = generateId('batch');
  const { subjects, notes } = parseSrmistLocfPages(
    pages,
    batchId,
    academicYear,
    programme,
    regulation
  );
  const theoryCount = subjects.filter((s) => s.classification === 'Theory').length;
  const nonTheoryCount = subjects.length - theoryCount;

  const batch: CurriculumBatch = {
    id: batchId,
    fileName,
    fileSize,
    programme,
    regulation,
    academicYear,
    uploadedBy,
    uploadedAt: new Date().toISOString(),
    publishedAt: null,
    status: 'draft',
    totalPages,
    totalExtracted: subjects.length,
    theoryCount,
    nonTheoryCount,
    rawTextExcerpt: excerptChunks.join('\n\n').slice(0, 60000),
    extractionNotes: notes,
  };

  return { batch, subjects, fullExtractedText: excerptChunks.join('\n\n') };
}

export async function extractLocfPdf(
  file: File,
  academicYear: string,
  uploadedBy: string,
  onProgress?: (currentPage: number, totalPages: number) => void,
  programme = 'B.Pharm',
  regulation = 'PCI 2026'
): Promise<LocfExtractionOutput> {
  const buffer = await file.arrayBuffer();
  return extractLocfPdfBuffer(
    buffer,
    file.name,
    file.size,
    academicYear,
    uploadedBy,
    onProgress,
    programme,
    regulation
  );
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
    units: ([1, 2, 3, 4, 5] as UnitNumber[]).map((u) => ({
      unitNumber: u,
      title: '',
      topics: [],
    })),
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
  base.incompleteFields = computeIncompleteSubjectFields(base);
  return base;
}
