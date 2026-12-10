import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import html2canvas from 'html2canvas-pro';
import {
  INSTITUTIONAL_PAPER_IDENTITY,
  loadImageAsset,
  OFFICIAL_COLLEGE_LOGO_PATH,
  OFFICIAL_SRM_LOGO_PATH,
  type LoadedImageAsset,
} from '../constants/assets';
import {
  computeAcademicBlueprint,
  getBlueprint,
  getSessionalLabel,
  isMcqMarks,
  normalizeMcqOptions,
  unitLabel,
  validateQuestionPaper,
} from '../rules/pci2026';
import type {
  AcademicBlueprintSummary,
  DraftPaper,
  InstitutionalSettings,
  McqOption,
  Subject,
} from '../types/exam';
import { populateEditorDomFromHtml } from '../utils/richText';

function formatDisplayDate(isoOrRaw: string): string {
  if (!isoOrRaw) return '';
  const d = new Date(isoOrRaw);
  if (Number.isNaN(d.getTime())) return isoOrRaw;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}.${month}.${year}`;
}

function getRomanYear(year: number): string {
  return ['I', 'II', 'III', 'IV'][year - 1] ?? String(year);
}

function getRomanSemester(sem: number): string {
  return ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'][sem - 1] ?? String(sem);
}

function formatCoColumnCode(subjectCode: string, cloCode: string, index: number): string {
  const numMatch = cloCode.match(/(\d+)$/);
  const n = numMatch ? numMatch[1] : String(index + 1);
  if (subjectCode?.trim()) {
    return `${subjectCode.trim()}.${n}`;
  }
  return cloCode || `CLO-${n}`;
}

function getFormalSectionBanner(draft: DraftPaper, secKey: 'A' | 'B' | 'C') {
  if (secKey === 'A') {
    const n = draft.creditTier === '4' ? 4 : 2;
    return {
      left: 'I.  SECTION A – Answer All Questions (Compulsory)',
      right: `(${n} × 1 = ${n} Marks)`,
    };
  }
  if (secKey === 'B') {
    if (draft.creditTier === '1-2') {
      return {
        left: 'II.  SECTION B – Answer any ONE of the following',
        right: '(1 × 3 = 3 Marks)',
      };
    }
    if (draft.creditTier === '3') {
      return {
        left: 'II.  SECTION B – Q3 Compulsory; Answer any ONE of Q4 / Q5',
        right: '(2 × 3 = 6 Marks)',
      };
    }
    return {
      left: 'II.  SECTION B – Answer any TWO of the following',
      right: '(2 × 3 = 6 Marks)',
    };
  }
  const cMarks = draft.creditTier === '1-2' ? 5 : draft.creditTier === '3' ? 7 : 10;
  return {
    left: 'III.  SECTION C – Answer any ONE of the following',
    right: `(1 × ${cMarks} = ${cMarks} Marks)`,
  };
}

function addOfficialLogoFit(
  doc: jsPDF,
  asset: LoadedImageAsset,
  x: number,
  y: number,
  maxW: number,
  maxH: number,
  alignRight = false
) {
  let drawW = maxW;
  let drawH = drawW / asset.aspectRatio;
  if (drawH > maxH) {
    drawH = maxH;
    drawW = drawH * asset.aspectRatio;
  }
  const drawX = alignRight ? x + (maxW - drawW) : x;
  const drawY = y + (maxH - drawH) / 2;
  const fmt = asset.dataUrl.includes('image/jpeg') ? 'JPEG' : 'PNG';
  doc.addImage(asset.dataUrl, fmt, drawX, drawY, drawW, drawH, undefined, 'FAST');
}

export interface GeneratedPdfResult {
  dataUrl: string;
  fileName: string;
  pageCount: number;
  blob: Blob;
}

/**
 * Helper to create a pure-DOM element with inline styles (hex colors only, zero Tailwind oklch).
 */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  styles: Partial<CSSStyleDeclaration> = {},
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node.style, styles);
  if (text !== undefined) node.textContent = text;
  return node;
}

function styledTd(
  content: string | Node,
  styles: Partial<CSSStyleDeclaration> = {},
  attrs: Record<string, string> = {}
): HTMLTableCellElement {
  const td = el('td', {
    border: '1px solid #1F2937',
    padding: '5px 7px',
    verticalAlign: 'top',
    color: '#000000',
    ...styles,
  });
  Object.entries(attrs).forEach(([k, v]) => td.setAttribute(k, v));
  if (typeof content === 'string') {
    td.textContent = content;
  } else {
    td.appendChild(content);
  }
  return td;
}

function buildRichQuestionNode(text: string, formattedHtml?: string): HTMLElement {
  const wrap = el('div', {
    color: '#000000',
    fontSize: '11.5px',
    lineHeight: '1.45',
    wordBreak: 'break-word',
  });
  wrap.className = 'academic-rich-content';

  if (formattedHtml && formattedHtml.trim()) {
    populateEditorDomFromHtml(wrap, formattedHtml);
    // Strip editor-only interactive chip borders so PDF equations look like clean publication math
    wrap.querySelectorAll('.sr-eq-chip').forEach((chip) => {
      const h = chip as HTMLElement;
      h.style.background = 'transparent';
      h.style.border = 'none';
      h.style.padding = '0';
      h.style.margin = h.getAttribute('data-eq-mode') === 'block' ? '4px auto' : '0 2px';
    });
    // Ensure nested tables use crisp black print borders
    wrap.querySelectorAll('table').forEach((tbl) => {
      const t = tbl as HTMLElement;
      t.style.borderCollapse = 'collapse';
      t.style.margin = '4px 0';
      t.style.fontSize = '10.5px';
      t.querySelectorAll('th, td').forEach((cell) => {
        const c = cell as HTMLElement;
        c.style.border = '1px solid #374151';
        c.style.padding = '2px 5px';
        c.style.color = '#000000';
      });
    });
    return wrap;
  }

  wrap.style.whiteSpace = 'pre-wrap';
  wrap.textContent = text;
  return wrap;
}

/**
 * Renders student-facing MCQ options (A)-(D) cleanly below the question statement.
 * STRICT PRIVACY / EXAM INTEGRITY RULE: Never outputs correctOption or mcqExplanation.
 */
function buildStudentMcqOptionsNode(options?: McqOption[] | null): HTMLElement | null {
  const normalized = normalizeMcqOptions(options);
  if (!normalized.some((o) => o.text.trim().length > 0)) return null;

  const grid = el('div', {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    columnGap: '14px',
    rowGap: '4px',
    marginTop: '6px',
    paddingLeft: '4px',
    breakInside: 'avoid',
  });

  for (const opt of normalized) {
    const item = el('div', {
      display: 'flex',
      alignItems: 'flex-start',
      gap: '4px',
      fontSize: '11px',
      lineHeight: '1.38',
      color: '#000000',
    });
    item.appendChild(el('span', { fontWeight: '700', flexShrink: '0' }, `(${opt.key})`));
    const content = buildRichQuestionNode(opt.text, opt.formattedHtml);
    content.style.fontSize = '11px';
    content.style.lineHeight = '1.38';
    content.style.flex = '1';
    content.style.minWidth = '0';
    item.appendChild(content);
    grid.appendChild(item);
  }
  return grid;
}

/**
 * Plain-text fallback formatter for student-facing MCQ options (A)-(D).
 * NEVER includes correctOption or mcqExplanation.
 */
export function formatStudentMcqQuestionText(
  statement: string,
  marks: number,
  options?: McqOption[] | null
): string {
  const base = statement || '[Question not entered]';
  if (!isMcqMarks(marks)) return base;
  const normalized = normalizeMcqOptions(options);
  if (!normalized.some((o) => o.text.trim().length > 0)) return base;
  const optLines = [
    `  (A) ${normalized[0].text.trim()}    (B) ${normalized[1].text.trim()}`,
    `  (C) ${normalized[2].text.trim()}    (D) ${normalized[3].text.trim()}`,
  ];
  return `${base}\n${optLines.join('\n')}`;
}

/**
 * High-fidelity browser A4 PDF generator that renders the official institutional paper
 * with KaTeX math/mhchem equations, Unicode Greek/chemistry symbols, superscripts/subscripts,
 * nested tables, chemical structure diagrams, and actual uploaded SRMIST + SRMCOP logos.
 * Uses intelligent row-level pagination so no question, equation, or diagram splits across pages.
 */
async function generateHighFidelityDomPdf(
  draft: DraftPaper,
  subject: Subject,
  blueprintSummary: AcademicBlueprintSummary,
  settings: InstitutionalSettings,
  srmLogo: LoadedImageAsset,
  collegeLogo: LoadedImageAsset
): Promise<GeneratedPdfResult> {
  const PAGE_W = 794;
  const PAGE_H = 1123;
  const PAD_X = 46;
  const PAD_TOP = 38;
  const PAD_BOTTOM = 38;
  const FOOTER_H = 26;
  const MAX_CONTENT_H = PAGE_H - PAD_TOP - PAD_BOTTOM - FOOTER_H;

  const pattern = getBlueprint(subject.credits || draft.credits, draft.sessional);
  const slotMap = new Map(draft.slots.map((s) => [s.slotId, s]));

  // Hidden offscreen staging container inside the viewport coordinate space (never visible to user)
  const host = el('div', {
    position: 'fixed',
    left: '-10000px',
    top: '0',
    width: `${PAGE_W}px`,
    background: '#FFFFFF',
    color: '#000000',
    fontFamily: '"Times New Roman", Georgia, "Liberation Serif", serif',
    zIndex: '-1',
  });
  document.body.appendChild(host);

  try {
    // Wait for fonts (including KaTeX math fonts) to settle
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }

    // Build Page 1 Header + Register Strip + 4-Row Metadata + LOCF Legend (NO General Instructions Note)
    const buildHeaderBlock = (): HTMLElement => {
      const box = el('div', { width: '100%' });

      // Letterhead row
      const headRow = el('div', {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        paddingBottom: '10px',
      });

      const leftLogoWrap = el('div', { width: '140px', display: 'flex', justifyContent: 'flex-start' });
      const srmImg = document.createElement('img');
      srmImg.src = srmLogo.dataUrl;
      srmImg.alt = 'SRMIST';
      Object.assign(srmImg.style, { height: '54px', width: 'auto', objectFit: 'contain' });
      leftLogoWrap.appendChild(srmImg);

      const centerText = el('div', { flex: '1', textAlign: 'center', lineHeight: '1.35' });
      centerText.appendChild(
        el(
          'div',
          { fontSize: '14.5px', fontWeight: '700', textTransform: 'uppercase' },
          INSTITUTIONAL_PAPER_IDENTITY.institutionName
        )
      );
      centerText.appendChild(
        el(
          'div',
          { fontSize: '14px', fontWeight: '700', textTransform: 'uppercase' },
          INSTITUTIONAL_PAPER_IDENTITY.universityName
        )
      );
      centerText.appendChild(
        el(
          'div',
          { fontSize: '13px', fontWeight: '700', textTransform: 'uppercase' },
          INSTITUTIONAL_PAPER_IDENTITY.campusShort
        )
      );
      const progLine = el('div', {
        fontSize: '13.5px',
        fontWeight: '700',
        textTransform: 'uppercase',
        marginTop: '2px',
      });
      const progLabel =
        subject.programme === 'B.Pharm' ? 'B. PHARMACY' : (subject.programme || 'B. PHARMACY').toUpperCase();
      const regUpper = (subject.regulation || 'PCI 2026').toUpperCase();
      progLine.appendChild(document.createTextNode(`${progLabel} `));
      progLine.appendChild(
        el(
          'span',
          { fontStyle: 'italic' },
          regUpper.includes('REGULATION') ? `(${regUpper})` : `(${regUpper} REGULATIONS)`
        )
      );
      centerText.appendChild(progLine);

      const rightLogoWrap = el('div', { width: '110px', display: 'flex', justifyContent: 'flex-end' });
      const colImg = document.createElement('img');
      colImg.src = collegeLogo.dataUrl;
      colImg.alt = 'SRM College of Pharmacy';
      Object.assign(colImg.style, { height: '68px', width: 'auto', objectFit: 'contain' });
      rightLogoWrap.appendChild(colImg);

      headRow.append(leftLogoWrap, centerText, rightLogoWrap);
      box.appendChild(headRow);

      // Register Number 15-box strip (R | A)
      const regTable = el('table', {
        width: '100%',
        borderCollapse: 'collapse',
        fontSize: '12px',
        fontWeight: '700',
        textAlign: 'center',
      });
      const regTr = el('tr');
      for (let i = 0; i < 15; i++) {
        regTr.appendChild(
          styledTd(i === 0 ? 'R' : i === 1 ? 'A' : '', {
            height: '25px',
            width: '6.66%',
            padding: '0',
            textAlign: 'center',
            verticalAlign: 'middle',
          })
        );
      }
      regTable.appendChild(regTr);
      box.appendChild(regTable);

      // 4-Row Metadata Table
      const metaTable = el('table', {
        width: '100%',
        borderCollapse: 'collapse',
        fontSize: '11.5px',
        marginTop: '-1px',
      });
      const metaRows: [string, string, string, string, boolean][] = [
        ['Continuous\nAssessment', getSessionalLabel(draft.sessional), 'Date', formatDisplayDate(draft.examDate), false],
        [
          'Course Code & Course\nName',
          `${draft.subjectCode} – ${draft.subjectName}`,
          'Duration',
          draft.duration || settings.defaultDurations[draft.creditTier],
          true,
        ],
        [
          'Year/ Semester',
          `${getRomanYear(draft.year)} Year / Semester ${getRomanSemester(draft.semester)}`,
          'Maximum\nMarks',
          `${draft.maxMarks} Marks`,
          false,
        ],
        [
          'Academic Year',
          draft.academicYear || settings.defaultAcademicYear,
          'Credit Points',
          `${draft.credits}`,
          true,
        ],
      ];

      metaRows.forEach(([c1, c2, c3, c4, shaded], rIdx) => {
        const bg = shaded ? '#F2F2F2' : '#FFFFFF';
        const tr = el('tr');
        tr.appendChild(styledTd(c1, { width: '158px', fontWeight: '700', whiteSpace: 'pre-line', background: bg, verticalAlign: 'middle' }));
        tr.appendChild(styledTd(c2, { fontWeight: rIdx === 1 ? '700' : '400', background: bg, verticalAlign: 'middle' }));
        tr.appendChild(styledTd(c3, { width: '144px', fontWeight: '700', whiteSpace: 'pre-line', background: bg, verticalAlign: 'middle' }));
        tr.appendChild(styledTd(c4, { width: '124px', fontWeight: rIdx >= 2 ? '700' : '400', background: bg, verticalAlign: 'middle' }));
        metaTable.appendChild(tr);
      });
      box.appendChild(metaTable);

      // LOCF Assessment Level Legend Box
      const legTable = el('table', {
        width: '100%',
        borderCollapse: 'collapse',
        fontSize: '11px',
        fontWeight: '700',
        marginTop: '10px',
      });
      const legTr = el('tr');
      legTr.appendChild(styledTd('ASSESSMENT LEVEL\n(LOCF)', { width: '158px', whiteSpace: 'pre-line', verticalAlign: 'middle' }));
      legTr.appendChild(styledTd('L1: Remember /\nUnderstand', { whiteSpace: 'pre-line', verticalAlign: 'middle' }));
      legTr.appendChild(styledTd('L2: Apply /\nAnalyze', { whiteSpace: 'pre-line', verticalAlign: 'middle' }));
      legTr.appendChild(styledTd('L3: Evaluate /\nCreate', { whiteSpace: 'pre-line', verticalAlign: 'middle' }));
      legTable.appendChild(legTr);
      box.appendChild(legTable);

      return box;
    };

    const buildContinuationHeader = (): HTMLElement => {
      const bar = el('div', {
        display: 'flex',
        justifyContent: 'space-between',
        borderBottom: '1px solid #1F2937',
        paddingBottom: '6px',
        marginBottom: '10px',
        fontSize: '10.5px',
        fontWeight: '700',
      });
      bar.appendChild(el('span', {}, `${draft.subjectCode} – ${draft.subjectName}`));
      bar.appendChild(
        el(
          'span',
          {},
          `${getSessionalLabel(draft.sessional)} · ${subject.programme} (${subject.regulation}) · Contd.`
        )
      );
      return bar;
    };

    const buildQuestionsColHeader = (): HTMLTableRowElement => {
      const tr = el('tr', { fontSize: '11px', fontWeight: '700', textAlign: 'center' });
      tr.appendChild(styledTd('Q.No', { width: '40px', textAlign: 'center', fontWeight: '700' }));
      tr.appendChild(styledTd('Question', { textAlign: 'center', fontWeight: '700' }));
      tr.appendChild(styledTd('Marks', { width: '44px', textAlign: 'center', fontWeight: '700' }));
      tr.appendChild(styledTd('CO / CLO', { width: '56px', textAlign: 'center', fontWeight: '700' }));
      tr.appendChild(styledTd('PO', { width: '68px', textAlign: 'center', fontWeight: '700' }));
      tr.appendChild(styledTd('Level', { width: '46px', textAlign: 'center', fontWeight: '700' }));
      return tr;
    };

    // Build atomic table-row groups (so multi-subpart questions and section banners stay cleanly together)
    const rowGroups: HTMLTableRowElement[][] = [];
    for (const sec of pattern.sections) {
      const banner = getFormalSectionBanner(draft, sec.section);
      const bannerTr = el('tr');
      const bannerSpan = el('div', { textAlign: 'center', fontWeight: '700', fontSize: '11.5px' });
      bannerSpan.appendChild(el('span', {}, banner.left));
      bannerSpan.appendChild(el('span', { marginLeft: '28px' }, banner.right));
      bannerTr.appendChild(styledTd(bannerSpan, { background: '#F8F9FC', padding: '6px 10px' }, { colspan: '6' }));

      if (sec.section === 'A') {
        rowGroups.push([bannerTr, buildQuestionsColHeader()]);
      } else {
        rowGroups.push([bannerTr]);
      }

      const secSlots = pattern.slots.filter((s) => s.section === sec.section);
      secSlots.forEach((spec, idx) => {
        const slot = slotMap.get(spec.slotId);
        const subparts = slot?.subparts ?? [];
        const group: HTMLTableRowElement[] = [];

        if (spec.subparts.length === 1) {
          const sp = subparts[0];
          const tr = el('tr');
          tr.appendChild(styledTd(String(spec.questionNumber), { width: '40px', textAlign: 'center', fontWeight: '700', fontSize: '11.5px' }));
          const qCellContent = el('div', { breakInside: 'avoid' });
          if (sp?.text?.trim()) {
            qCellContent.appendChild(buildRichQuestionNode(sp.text, sp.formattedHtml));
            if (isMcqMarks(spec.marks)) {
              const optsNode = buildStudentMcqOptionsNode(sp.mcqOptions);
              if (optsNode) qCellContent.appendChild(optsNode);
            }
          } else {
            qCellContent.appendChild(
              el('span', { fontStyle: 'italic', color: '#6B7280', fontSize: '11px' }, `[Question not entered — ${unitLabel(spec.subparts[0].unitNumber)}]`)
            );
          }
          tr.appendChild(styledTd(qCellContent));
          tr.appendChild(styledTd(String(spec.marks), { width: '44px', textAlign: 'center', fontWeight: '700', fontSize: '11.5px' }));
          tr.appendChild(styledTd(sp?.cloCode || '—', { width: '56px', textAlign: 'center', fontSize: '10.5px' }));
          tr.appendChild(
            styledTd(
              sp?.poMappings?.length ? sp.poMappings.map((p) => p.code).join(', ') : '—',
              { width: '68px', textAlign: 'center', fontSize: '9.5px', lineHeight: '1.25' }
            )
          );
          tr.appendChild(
            styledTd(sp?.text?.trim() ? sp.assessmentLevel : '—', {
              width: '46px',
              textAlign: 'center',
              fontWeight: '700',
              fontSize: '10.5px',
            })
          );
          group.push(tr);
        } else {
          spec.subparts.forEach((reqSp, spIdx) => {
            const sp = subparts[spIdx];
            const tr = el('tr');
            if (spIdx === 0) {
              tr.appendChild(
                styledTd(
                  String(spec.questionNumber),
                  { width: '40px', textAlign: 'center', verticalAlign: 'middle', fontWeight: '700', fontSize: '11.5px' },
                  { rowspan: String(spec.subparts.length) }
                )
              );
            }
            const cellWrap = el('div', { display: 'flex', alignItems: 'flex-start', gap: '4px', breakInside: 'avoid' });
            cellWrap.appendChild(el('span', { fontWeight: '700', fontSize: '11.5px', flexShrink: '0' }, `(${reqSp.label})`));
            const inner = el('div', { flex: '1', minWidth: '0' });
            if (sp?.text?.trim()) {
              inner.appendChild(buildRichQuestionNode(sp.text, sp.formattedHtml));
            } else {
              inner.appendChild(el('span', { fontStyle: 'italic', color: '#6B7280', fontSize: '11px' }, '[Subpart not entered]'));
            }
            inner.appendChild(el('span', { fontSize: '10px', color: '#4B5563', marginLeft: '4px' }, `[${unitLabel(reqSp.unitNumber)}]`));
            if (sp?.text?.trim() && isMcqMarks(reqSp.marks)) {
              const optsNode = buildStudentMcqOptionsNode(sp.mcqOptions);
              if (optsNode) inner.appendChild(optsNode);
            }
            cellWrap.appendChild(inner);

            tr.appendChild(styledTd(cellWrap));
            tr.appendChild(styledTd(String(reqSp.marks), { width: '44px', textAlign: 'center', fontSize: '11.5px' }));
            tr.appendChild(styledTd(sp?.cloCode || '—', { width: '56px', textAlign: 'center', fontSize: '10.5px' }));
            tr.appendChild(
              styledTd(
                sp?.poMappings?.length ? sp.poMappings.map((p) => p.code).join(', ') : '—',
                { width: '68px', textAlign: 'center', fontSize: '9.5px', lineHeight: '1.25' }
              )
            );
            tr.appendChild(
              styledTd(sp?.text?.trim() ? sp.assessmentLevel : '—', {
                width: '46px',
                textAlign: 'center',
                fontWeight: '700',
                fontSize: '10.5px',
              })
            );
            group.push(tr);
          });
        }

        const nextSpec = secSlots[idx + 1];
        const showOr =
          (!spec.compulsory &&
            nextSpec &&
            spec.choiceGroup === nextSpec.choiceGroup &&
            sec.answerCount === 1 &&
            sec.displayCount === 2) ||
          (draft.creditTier === '3' &&
            sec.section === 'B' &&
            spec.slotId === 'Q4' &&
            nextSpec?.slotId === 'Q5');

        if (showOr) {
          const orTr = el('tr');
          orTr.appendChild(
            styledTd('(OR)', { textAlign: 'center', fontWeight: '700', fontSize: '10.5px', padding: '2px 6px' }, { colspan: '6' })
          );
          group.push(orTr);
        }

        rowGroups.push(group);
      });
    }

    // Build Bottom CO-wise + L1/L2/L3 Distribution + Signatures Block
    const buildBottomBlock = (): HTMLElement => {
      const wrap = el('div', { marginTop: '14px' });
      const clos = blueprintSummary.cloWise;

      const coTable = el('table', { width: '100%', borderCollapse: 'collapse', fontSize: '10.5px', textAlign: 'center' });
      const coHeadTr = el('tr');
      coHeadTr.appendChild(styledTd('CO', { fontWeight: '700', width: '90px', textAlign: 'center' }));
      if (clos.length > 0) {
        clos.forEach((c, idx) =>
          coHeadTr.appendChild(styledTd(formatCoColumnCode(draft.subjectCode, c.cloCode, idx), { fontWeight: '700', textAlign: 'center' }))
        );
      } else {
        coHeadTr.appendChild(styledTd('No CLOs Defined', { fontStyle: 'italic', textAlign: 'center' }));
      }
      const coBodyTr = el('tr');
      coBodyTr.appendChild(styledTd('Marks', { fontWeight: '700', textAlign: 'center' }));
      if (clos.length > 0) {
        clos.forEach((c) => coBodyTr.appendChild(styledTd(String(c.displayedMarks), { textAlign: 'center' })));
      } else {
        coBodyTr.appendChild(styledTd('—', { textAlign: 'center' }));
      }
      coTable.append(coHeadTr, coBodyTr);
      wrap.appendChild(coTable);

      const l1 = blueprintSummary.levelDistribution.find((l) => l.level === 'L1');
      const l2 = blueprintSummary.levelDistribution.find((l) => l.level === 'L2');
      const l3 = blueprintSummary.levelDistribution.find((l) => l.level === 'L3');
      const totalDisp = blueprintSummary.totalDisplayedMarks;

      const lvlTable = el('table', {
        width: '100%',
        borderCollapse: 'collapse',
        fontSize: '10.5px',
        textAlign: 'center',
        marginTop: '10px',
      });
      const lHead = el('tr');
      [
        'Assessment Level',
        'L1 (Remember / Understand)',
        'L2 (Apply / Analyze)',
        'L3 (Evaluate / Create)',
        'Total',
      ].forEach((h) => lHead.appendChild(styledTd(h, { fontWeight: '700', textAlign: 'center' })));

      const lRow1 = el('tr');
      lRow1.appendChild(styledTd('Marks', { fontWeight: '700', textAlign: 'center' }));
      lRow1.appendChild(styledTd(String(l1?.actualMarks ?? 0), { textAlign: 'center' }));
      lRow1.appendChild(styledTd(String(l2?.actualMarks ?? 0), { textAlign: 'center' }));
      lRow1.appendChild(styledTd(String(l3?.actualMarks ?? 0), { textAlign: 'center' }));
      lRow1.appendChild(styledTd(String(totalDisp), { fontWeight: '700', textAlign: 'center' }));

      const lRow2 = el('tr');
      lRow2.appendChild(styledTd('Achieved % (Target)', { fontWeight: '700', textAlign: 'center' }));
      [l1, l2, l3].forEach((l) =>
        lRow2.appendChild(
          styledTd(
            `${(l?.achievedPercent ?? 0).toFixed(1)}% (${l?.prescribedPercent != null ? `${l.prescribedPercent}%` : '—'})`,
            { textAlign: 'center' }
          )
        )
      );
      lRow2.appendChild(styledTd(totalDisp > 0 ? '100.0%' : '0.0%', { fontWeight: '700', textAlign: 'center' }));

      lvlTable.append(lHead, lRow1, lRow2);
      wrap.appendChild(lvlTable);

      const sig = el('div', { textAlign: 'center', paddingTop: '18px' });
      sig.appendChild(el('div', { fontSize: '12.5px', fontWeight: '700', letterSpacing: '0.04em' }, '*ALL THE BEST*'));
      sig.appendChild(
        el('div', { fontSize: '12.5px', fontWeight: '700', marginTop: '30px' }, 'Signature of the Staff In charge')
      );
      wrap.appendChild(sig);

      return wrap;
    };

    // Paginate cleanly across A4 sheets by live DOM height measurement
    const pages: HTMLElement[] = [];

    const createSheet = (isFirstPage: boolean) => {
      const sheet = el('div', {
        width: `${PAGE_W}px`,
        height: `${PAGE_H}px`,
        padding: `${PAD_TOP}px ${PAD_X}px ${PAD_BOTTOM}px ${PAD_X}px`,
        background: '#FFFFFF',
        color: '#000000',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        boxSizing: 'border-box',
        overflow: 'hidden',
      });
      const body = el('div', { width: '100%' });
      if (isFirstPage) {
        body.appendChild(buildHeaderBlock());
      } else {
        body.appendChild(buildContinuationHeader());
      }
      const qTable = el('table', {
        width: '100%',
        borderCollapse: 'collapse',
        marginTop: isFirstPage ? '10px' : '0px',
      });
      const tbody = el('tbody');
      if (!isFirstPage) {
        tbody.appendChild(buildQuestionsColHeader());
      }
      qTable.appendChild(tbody);
      body.appendChild(qTable);

      const footer = el('div', {
        borderTop: '1px solid #9CA3AF',
        paddingTop: '6px',
        display: 'flex',
        justifyContent: 'space-between',
        fontSize: '9px',
        color: '#4B5563',
      });

      sheet.append(body, footer);
      host.appendChild(sheet);
      pages.push(sheet);
      return { sheet, body, qTable, tbody, footer };
    };

    let current = createSheet(true);

    for (const group of rowGroups) {
      group.forEach((tr) => current.tbody.appendChild(tr));
      if (current.body.scrollHeight > MAX_CONTENT_H && current.tbody.children.length > group.length) {
        // Move this atomic row group to a fresh page so it never gets clipped
        group.forEach((tr) => tr.remove());
        current = createSheet(false);
        group.forEach((tr) => current.tbody.appendChild(tr));
      }
    }

    const bottomBlock = buildBottomBlock();
    current.body.appendChild(bottomBlock);
    if (current.body.scrollHeight > MAX_CONTENT_H) {
      bottomBlock.remove();
      current = createSheet(false);
      // Remove empty questions table on pure summary/signature continuation page
      current.qTable.remove();
      current.body.appendChild(bottomBlock);
    }

    // Stamp footers with accurate page numbering
    const totalPages = pages.length;
    pages.forEach((sheet, idx) => {
      const footer = sheet.lastElementChild as HTMLElement;
      footer.replaceChildren(
        el('span', {}, INSTITUTIONAL_PAPER_IDENTITY.footerLeftText),
        el('span', {}, totalPages > 1 ? `Page ${idx + 1} of ${totalPages}` : ''),
        el('span', {}, INSTITUTIONAL_PAPER_IDENTITY.footerRightText)
      );
    });

    // Capture each A4 sheet at crisp high-DPI and assemble jsPDF
    const doc = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    for (let i = 0; i < pages.length; i++) {
      const canvas = await html2canvas(pages[i], {
        scale: 2.3,
        useCORS: true,
        backgroundColor: '#FFFFFF',
        logging: false,
        width: PAGE_W,
        height: PAGE_H,
      });
      if (i > 0) doc.addPage();
      const imgData = canvas.toDataURL('image/jpeg', 0.94);
      doc.addImage(imgData, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
    }

    const safeCode = (draft.subjectCode || 'COURSE').replace(/[^A-Za-z0-9_-]/g, '_');
    const safeReg = (subject.regulation || 'REG').replace(/[^A-Za-z0-9_-]/g, '');
    const fileName = `SRMCOP_${safeCode}_${draft.sessional}_${safeReg}.pdf`;
    const dataUrl = doc.output('datauristring');
    const blob = doc.output('blob');

    return { dataUrl, fileName, pageCount: pages.length, blob };
  } finally {
    host.remove();
  }
}

/**
 * Fallback jsPDF vector generator (used only if DOM rendering is unavailable).
 */
async function generateFallbackAutoTablePdf(
  draft: DraftPaper,
  subject: Subject,
  blueprintSummary: AcademicBlueprintSummary,
  settings: InstitutionalSettings,
  srmLogo: LoadedImageAsset,
  collegeLogo: LoadedImageAsset
): Promise<GeneratedPdfResult> {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2;
  const pattern = getBlueprint(subject.credits || draft.credits, draft.sessional);

  let y = 11;
  addOfficialLogoFit(doc, srmLogo, marginX, y, 36, 20, false);
  addOfficialLogoFit(doc, collegeLogo, marginX + contentWidth - 22, y, 22, 22, true);

  doc.setTextColor(0, 0, 0);
  doc.setFont('times', 'bold');
  doc.setFontSize(12);
  doc.text(INSTITUTIONAL_PAPER_IDENTITY.institutionName, pageWidth / 2, y + 4.5, { align: 'center' });
  doc.setFontSize(11.5);
  doc.text(INSTITUTIONAL_PAPER_IDENTITY.universityName, pageWidth / 2, y + 9.5, { align: 'center' });
  doc.setFontSize(11);
  doc.text(INSTITUTIONAL_PAPER_IDENTITY.campusShort, pageWidth / 2, y + 14.5, { align: 'center' });

  y += 24.5;
  const boxW = contentWidth / 15;
  for (let i = 0; i < 15; i++) {
    doc.rect(marginX + i * boxW, y, boxW, 7);
    if (i === 0) doc.text('R', marginX + i * boxW + boxW / 2, y + 4.9, { align: 'center' });
    if (i === 1) doc.text('A', marginX + i * boxW + boxW / 2, y + 4.9, { align: 'center' });
  }
  y += 7;

  autoTable(doc, {
    startY: y,
    margin: { left: marginX, right: marginX },
    theme: 'grid',
    styles: { font: 'times', fontSize: 9.2, textColor: [0, 0, 0] },
    body: [
      ['Continuous Assessment', getSessionalLabel(draft.sessional), 'Date', formatDisplayDate(draft.examDate)],
      ['Course Code & Name', `${draft.subjectCode} – ${draft.subjectName}`, 'Duration', draft.duration],
      ['Year / Semester', `${getRomanYear(draft.year)} / ${getRomanSemester(draft.semester)}`, 'Maximum Marks', `${draft.maxMarks} Marks`],
      ['Academic Year', draft.academicYear, 'Credit Points', `${draft.credits}`],
    ],
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  y = (doc as any).lastAutoTable.finalY + 5;
  const slotMap = new Map(draft.slots.map((s) => [s.slotId, s]));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows: any[] = [];
  for (const sec of pattern.sections) {
    const banner = getFormalSectionBanner(draft, sec.section);
    rows.push([{ content: `${banner.left}  ${banner.right}`, colSpan: 6, styles: { halign: 'center', fontStyle: 'bold' } }]);
    for (const spec of pattern.slots.filter((s) => s.section === sec.section)) {
      const sp = slotMap.get(spec.slotId)?.subparts[0];
      rows.push([
        String(spec.questionNumber),
        formatStudentMcqQuestionText(sp?.text || '[Question not entered]', spec.marks, sp?.mcqOptions),
        String(spec.marks),
        sp?.cloCode || '—',
        sp?.poMappings?.map((p) => p.code).join(', ') || '—',
        sp?.assessmentLevel || '—',
      ]);
    }
  }

  autoTable(doc, {
    startY: y,
    margin: { left: marginX, right: marginX, bottom: 18 },
    theme: 'grid',
    head: [['Q.No', 'Question', 'Marks', 'CO / CLO', 'PO', 'Level']],
    body: rows,
  });

  const safeCode = (draft.subjectCode || 'COURSE').replace(/[^A-Za-z0-9_-]/g, '_');
  const safeReg = (subject.regulation || 'REG').replace(/[^A-Za-z0-9_-]/g, '');
  const fileName = `SRMCOP_${safeCode}_${draft.sessional}_${safeReg}.pdf`;

  const pageCount = doc.getNumberOfPages();
  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p);
    doc.setFontSize(7.5);
    doc.text(INSTITUTIONAL_PAPER_IDENTITY.footerLeftText, marginX, pageHeight - 7);
    doc.text(INSTITUTIONAL_PAPER_IDENTITY.footerRightText, pageWidth - marginX, pageHeight - 7, { align: 'right' });
  }

  return {
    dataUrl: doc.output('datauristring'),
    fileName,
    pageCount,
    blob: doc.output('blob'),
  };
}

/**
 * Generates an authoritative A4 institutional PDF faithfully preserving the official
 * SRM College of Pharmacy template with actual uploaded SRMIST & SRMCOP logos,
 * rich scientific equations, chemical formulas, tables, chemical structures, and NO General Instructions Note.
 */
export async function generateInstitutionalQuestionPaperPdf(
  draft: DraftPaper,
  subject: Subject,
  blueprintSummary: AcademicBlueprintSummary,
  settings: InstitutionalSettings
): Promise<GeneratedPdfResult> {
  const [srmLogo, collegeLogo] = await Promise.all([
    loadImageAsset(OFFICIAL_SRM_LOGO_PATH),
    loadImageAsset(OFFICIAL_COLLEGE_LOGO_PATH),
  ]);

  if (typeof document !== 'undefined') {
    try {
      return await generateHighFidelityDomPdf(
        draft,
        subject,
        blueprintSummary,
        settings,
        srmLogo,
        collegeLogo
      );
    } catch {
      // Fallback safely if canvas capture fails in a constrained environment
    }
  }

  return generateFallbackAutoTablePdf(
    draft,
    subject,
    blueprintSummary,
    settings,
    srmLogo,
    collegeLogo
  );
}

/**
 * Convenience wrapper computing the academic blueprint summary automatically.
 */
export async function generateInstitutionalPaperPdf(
  draft: DraftPaper,
  subject: Subject,
  settings: InstitutionalSettings
): Promise<GeneratedPdfResult> {
  const validation = validateQuestionPaper(draft, subject, settings.levelDeviationTolerancePercent);
  const summary = computeAcademicBlueprint(draft, subject, validation);
  return generateInstitutionalQuestionPaperPdf(draft, subject, summary, settings);
}

export function triggerPdfDownload(dataUrl: string, fileName: string): void {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
