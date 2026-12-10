import React, { useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  Download,
  Printer,
  FileCheck2,
  RotateCcw,
  AlertTriangle,
} from 'lucide-react';
import {
  computeAcademicBlueprint,
  getBlueprint,
  getSessionalLabel,
  isMcqMarks,
  normalizeMcqOptions,
  unitLabel,
  validateQuestionPaper,
} from '../rules/pci2026';
import {
  generateInstitutionalQuestionPaperPdf,
  triggerPdfDownload,
} from '../services/pdfGenerator';
import type {
  AcademicBlueprintSummary,
  BlueprintSlotSpec,
  DraftPaper,
  InstitutionalSettings,
  Subject,
} from '../types/exam';
import { INSTITUTIONAL_PAPER_IDENTITY } from '../constants/assets';
import { FormattedQuestionContent } from '../utils/richText';
import { InstitutionalCrest } from './InstitutionalCrest';

interface InstitutionalPaperPreviewProps {
  draft: DraftPaper;
  subject: Subject;
  blueprintSummary?: AcademicBlueprintSummary;
  settings: InstitutionalSettings;
  frozenPdfDataUrl?: string;
  frozenPdfFileName?: string;
  compactToolbar?: boolean;
}

function formatDate(raw: string): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(
    2,
    '0'
  )}.${d.getFullYear()}`;
}

function romanYear(y: number): string {
  return ['I', 'II', 'III', 'IV'][y - 1] ?? String(y);
}

function romanSem(s: number): string {
  return ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'][s - 1] ?? String(s);
}

function formatCoColumnCode(subjectCode: string, cloCode: string, index: number): string {
  const numMatch = cloCode.match(/(\d+)$/);
  const n = numMatch ? numMatch[1] : String(index + 1);
  if (subjectCode?.trim()) {
    return `${subjectCode.trim()}.${n}`;
  }
  return cloCode || `CLO-${n}`;
}

export const InstitutionalPaperPreview: React.FC<InstitutionalPaperPreviewProps> = ({
  draft,
  subject,
  blueprintSummary: passedSummary,
  settings,
  frozenPdfDataUrl,
  frozenPdfFileName,
  compactToolbar = false,
}) => {
  const blueprintSummary = useMemo(() => {
    if (passedSummary) return passedSummary;
    const val = validateQuestionPaper(draft, subject, settings.levelDeviationTolerancePercent);
    return computeAcademicBlueprint(draft, subject, val);
  }, [passedSummary, draft, subject, settings.levelDeviationTolerancePercent]);

  const [zoom, setZoom] = useState<number>(compactToolbar ? 78 : 90);
  const [pageIndex, setPageIndex] = useState<number>(0);
  const [generating, setGenerating] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [generatedInfo, setGeneratedInfo] = useState<{
    dataUrl: string;
    fileName: string;
    pageCount: number;
    generatedAt: string;
  } | null>(null);

  const pattern = useMemo(
    () => getBlueprint(subject.credits || draft.credits, draft.sessional),
    [subject.credits, draft.credits, draft.sessional]
  );

  const slotMap = useMemo(
    () => new Map(draft.slots.map((s) => [s.slotId, s])),
    [draft.slots]
  );

  const totalChars = useMemo(() => {
    let chars = 0;
    for (const s of draft.slots) {
      for (const sp of s.subparts) {
        const optionChars =
          sp.mcqOptions?.reduce((sum, o) => sum + (o.text || '').length + 12, 0) ?? 0;
        chars += (sp.text || '').length + optionChars + 45;
      }
    }
    return chars;
  }, [draft.slots]);

  const totalSubpartRows = useMemo(
    () => pattern.slots.reduce((acc, s) => acc + s.subparts.length, 0),
    [pattern.slots]
  );

  const needsTwoPages = totalChars > 1050 || totalSubpartRows > 12;
  const pageCount = needsTwoPages ? 2 : 1;
  const safePage = Math.min(pageIndex, pageCount - 1);

  const handleGeneratePdf = async () => {
    setPdfError(null);
    setGenerating(true);
    try {
      const res = await generateInstitutionalQuestionPaperPdf(
        draft,
        subject,
        blueprintSummary,
        settings
      );
      setGeneratedInfo({
        dataUrl: res.dataUrl,
        fileName: res.fileName,
        pageCount: res.pageCount,
        generatedAt: new Date().toLocaleTimeString(),
      });
      return res;
    } catch (err) {
      setPdfError(
        err instanceof Error
          ? err.message
          : 'Failed to generate institutional PDF. Verify that both official logos are accessible.'
      );
      return null;
    } finally {
      setGenerating(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (frozenPdfDataUrl && frozenPdfFileName) {
      triggerPdfDownload(frozenPdfDataUrl, frozenPdfFileName);
      return;
    }
    const res = await handleGeneratePdf();
    if (res) {
      triggerPdfDownload(res.dataUrl, res.fileName);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const getFormalSectionBanner = (secKey: 'A' | 'B' | 'C') => {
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
  };

  const renderSectionRows = (sectionKey: 'A' | 'B' | 'C') => {
    const sec = pattern.sections.find((s) => s.section === sectionKey);
    if (!sec) return null;
    const secSlots: BlueprintSlotSpec[] = pattern.slots.filter((s) => s.section === sectionKey);
    const banner = getFormalSectionBanner(sectionKey);

    return (
      <React.Fragment key={sectionKey}>
        <tr>
          <td
            colSpan={6}
            className="text-center font-bold text-[11.5px] py-1.5 px-3 bg-[#F8F9FC]"
          >
            <span>{banner.left}</span>
            <span className="ml-8">{banner.right}</span>
          </td>
        </tr>
        {sectionKey === 'A' && (
          <tr className="text-[11px] font-bold text-center">
            <td className="py-1.5 px-1 w-[40px]">Q.No</td>
            <td className="py-1.5 px-2">Question</td>
            <td className="py-1.5 px-1 w-[44px]">Marks</td>
            <td className="py-1.5 px-1 w-[56px]">CO / CLO</td>
            <td className="py-1.5 px-1 w-[68px]">PO</td>
            <td className="py-1.5 px-1 w-[46px]">Level</td>
          </tr>
        )}
        {secSlots.map((spec, idx) => {
          const slot = slotMap.get(spec.slotId);
          const subparts = slot?.subparts ?? [];
          const nextSpec = secSlots[idx + 1];

          const showOrAfter =
            (!spec.compulsory &&
              nextSpec &&
              spec.choiceGroup === nextSpec.choiceGroup &&
              sec.answerCount === 1 &&
              sec.displayCount === 2) ||
            (draft.creditTier === '3' &&
              sec.section === 'B' &&
              spec.slotId === 'Q4' &&
              nextSpec?.slotId === 'Q5');

          return (
            <React.Fragment key={spec.slotId}>
              {spec.subparts.length === 1 ? (
                <tr className="align-top text-[11.5px] leading-[1.42]">
                  <td className="text-center font-bold py-2 px-1.5 w-[40px]">
                    {spec.questionNumber}
                  </td>
                  <td className="py-2 px-2.5 break-words">
                    {subparts[0]?.text?.trim() ? (
                      <div className="space-y-1.5 break-inside-avoid">
                        <FormattedQuestionContent
                          text={subparts[0].text}
                          formattedHtml={subparts[0].formattedHtml}
                        />
                        {isMcqMarks(spec.marks) &&
                          subparts[0].mcqOptions &&
                          subparts[0].mcqOptions.some((o) => o.text.trim()) && (
                            <div className="grid grid-cols-2 gap-x-4 gap-y-1 pt-0.5 pl-1 text-[11px] leading-[1.38]">
                              {normalizeMcqOptions(subparts[0].mcqOptions).map((opt) => (
                                <div key={opt.key} className="flex items-start gap-1 break-inside-avoid">
                                  <span className="font-bold shrink-0">({opt.key})</span>
                                  <div className="min-w-0 flex-1">
                                    <FormattedQuestionContent
                                      text={opt.text}
                                      formattedHtml={opt.formattedHtml}
                                    />
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                      </div>
                    ) : (
                      <span className="italic text-gray-400">
                        [Question not entered — {unitLabel(spec.subparts[0].unitNumber)}]
                      </span>
                    )}
                  </td>
                  <td className="text-center font-bold py-2 px-1.5 w-[44px] tabular-nums">
                    {spec.marks}
                  </td>
                  <td className="text-center py-2 px-1.5 w-[56px] text-[10.5px]">
                    {subparts[0]?.cloCode || '—'}
                  </td>
                  <td className="text-center py-2 px-1.5 w-[68px] text-[9.5px] leading-tight">
                    {subparts[0]?.poMappings?.length
                      ? subparts[0].poMappings.map((p) => p.code).join(', ')
                      : '—'}
                  </td>
                  <td className="text-center font-bold py-2 px-1.5 w-[46px] text-[10.5px]">
                    {subparts[0]?.text?.trim() ? subparts[0].assessmentLevel : '—'}
                  </td>
                </tr>
              ) : (
                spec.subparts.map((reqSp, spIdx) => {
                  const sp = subparts[spIdx];
                  return (
                    <tr
                      key={`${spec.slotId}_${reqSp.label}`}
                      className="align-top text-[11.5px] leading-[1.42]"
                    >
                      {spIdx === 0 && (
                        <td
                          rowSpan={spec.subparts.length}
                          className="text-center font-bold align-middle py-2 px-1.5 w-[40px]"
                        >
                          {spec.questionNumber}
                        </td>
                      )}
                      <td className="py-2 px-2.5 break-words">
                        <div className="flex items-start gap-1 break-inside-avoid">
                          <span className="font-bold shrink-0">({reqSp.label})</span>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div>
                              {sp?.text?.trim() ? (
                                <FormattedQuestionContent
                                  text={sp.text}
                                  formattedHtml={sp.formattedHtml}
                                />
                              ) : (
                                <span className="italic text-gray-400">
                                  [Subpart not entered]
                                </span>
                              )}
                              <span className="text-[10px] text-gray-600 ml-1">
                                [{unitLabel(reqSp.unitNumber)}]
                              </span>
                            </div>
                            {isMcqMarks(reqSp.marks) &&
                              sp?.mcqOptions &&
                              sp.mcqOptions.some((o) => o.text.trim()) && (
                                <div className="grid grid-cols-2 gap-x-4 gap-y-1 pt-0.5 text-[11px] leading-[1.38]">
                                  {normalizeMcqOptions(sp.mcqOptions).map((opt) => (
                                    <div key={opt.key} className="flex items-start gap-1">
                                      <span className="font-bold shrink-0">({opt.key})</span>
                                      <div className="min-w-0 flex-1">
                                        <FormattedQuestionContent
                                          text={opt.text}
                                          formattedHtml={opt.formattedHtml}
                                        />
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                          </div>
                        </div>
                      </td>
                      <td className="text-center py-2 px-1.5 w-[44px] tabular-nums">
                        {reqSp.marks}
                      </td>
                      <td className="text-center py-2 px-1.5 w-[56px] text-[10.5px]">
                        {sp?.cloCode || '—'}
                      </td>
                      <td className="text-center py-2 px-1.5 w-[68px] text-[9.5px] leading-tight">
                        {sp?.poMappings?.length
                          ? sp.poMappings.map((p) => p.code).join(', ')
                          : '—'}
                      </td>
                      <td className="text-center font-bold py-2 px-1.5 w-[46px] text-[10.5px]">
                        {sp?.text?.trim() ? sp.assessmentLevel : '—'}
                      </td>
                    </tr>
                  );
                })
              )}

              {showOrAfter && (
                <tr>
                  <td
                    colSpan={6}
                    className="text-center font-bold text-[10.5px] py-0.5 tracking-wider"
                  >
                    (OR)
                  </td>
                </tr>
              )}
            </React.Fragment>
          );
        })}
      </React.Fragment>
    );
  };

  const renderBottomDistributionAndSignatures = () => {
    const l1 = blueprintSummary.levelDistribution.find((l) => l.level === 'L1');
    const l2 = blueprintSummary.levelDistribution.find((l) => l.level === 'L2');
    const l3 = blueprintSummary.levelDistribution.find((l) => l.level === 'L3');
    const totalDisp = blueprintSummary.totalDisplayedMarks;
    const clos = blueprintSummary.cloWise;

    return (
      <div className="mt-5 space-y-4">
        {/* Bottom Table 1: Dynamic CO / CLO-Wise Marks Distribution (matches Sessional qp.pdf) */}
        <table className="text-[10.5px] text-center">
          <thead>
            <tr className="font-bold">
              <th className="py-1.5 px-2 w-[90px]">CO</th>
              {clos.length > 0 ? (
                clos.map((c, idx) => (
                  <th key={c.cloCode} className="py-1.5 px-2">
                    {formatCoColumnCode(draft.subjectCode, c.cloCode, idx)}
                  </th>
                ))
              ) : (
                <th className="py-1.5 px-2 italic font-normal">No CLOs Defined</th>
              )}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            <tr>
              <td className="py-1.5 px-2 font-bold">Marks</td>
              {clos.length > 0 ? (
                clos.map((c) => (
                  <td key={c.cloCode} className="py-1.5 px-2">
                    {c.displayedMarks}
                  </td>
                ))
              ) : (
                <td className="py-1.5 px-2">—</td>
              )}
            </tr>
          </tbody>
        </table>

        {/* Bottom Table 2: Grouped LOCF Assessment Level Distribution (L1, L2, L3 — replaces KL 1..6) */}
        <table className="text-[10.5px] text-center">
          <thead>
            <tr className="font-bold">
              <th className="py-1.5 px-2">Assessment Level</th>
              <th className="py-1.5 px-2">L1 (Remember / Understand)</th>
              <th className="py-1.5 px-2">L2 (Apply / Analyze)</th>
              <th className="py-1.5 px-2">L3 (Evaluate / Create)</th>
              <th className="py-1.5 px-2">Total</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            <tr>
              <td className="py-1.5 px-2 font-bold">Marks</td>
              <td className="py-1.5 px-2">{l1?.actualMarks ?? 0}</td>
              <td className="py-1.5 px-2">{l2?.actualMarks ?? 0}</td>
              <td className="py-1.5 px-2">{l3?.actualMarks ?? 0}</td>
              <td className="py-1.5 px-2 font-bold">{totalDisp}</td>
            </tr>
            <tr>
              <td className="py-1.5 px-2 font-bold">Achieved % (Target)</td>
              <td className="py-1.5 px-2">
                {(l1?.achievedPercent ?? 0).toFixed(1)}% (
                {l1?.prescribedPercent != null ? `${l1.prescribedPercent}%` : '—'})
              </td>
              <td className="py-1.5 px-2">
                {(l2?.achievedPercent ?? 0).toFixed(1)}% (
                {l2?.prescribedPercent != null ? `${l2.prescribedPercent}%` : '—'})
              </td>
              <td className="py-1.5 px-2">
                {(l3?.achievedPercent ?? 0).toFixed(1)}% (
                {l3?.prescribedPercent != null ? `${l3.prescribedPercent}%` : '—'})
              </td>
              <td className="py-1.5 px-2 font-bold">{totalDisp > 0 ? '100.0%' : '0.0%'}</td>
            </tr>
          </tbody>
        </table>

        {/* Exact Closing Line & Signature (matches Sessional qp.pdf) */}
        <div className="pt-5 pb-2 text-center space-y-8">
          <p className="text-[12.5px] font-bold tracking-wide">*ALL THE BEST*</p>
          <p className="text-[12.5px] font-bold">Signature of the Staff In charge</p>
        </div>
      </div>
    );
  };

  const renderFooter = (pageNum: number) => (
    <div className="mt-auto pt-3 border-t border-gray-400 flex items-center justify-between text-[9px] text-gray-600">
      <span>{INSTITUTIONAL_PAPER_IDENTITY.footerLeftText}</span>
      <span>{pageCount > 1 ? `Page ${pageNum} of ${pageCount}` : ''}</span>
      <span>{INSTITUTIONAL_PAPER_IDENTITY.footerRightText}</span>
    </div>
  );

  const renderSheet = (pIdx: number) => {
    const sectionsOnPage: ('A' | 'B' | 'C')[] = !needsTwoPages
      ? ['A', 'B', 'C']
      : pIdx === 0
      ? ['A', 'B']
      : ['C'];
    const showBottom = !needsTwoPages || pIdx === 1;

    return (
      <div
        key={pIdx}
        className="institutional-paper-sheet print-only-sheet w-[794px] min-h-[1123px] px-[46px] py-[40px] flex flex-col justify-between text-black mx-auto"
      >
        <div>
          {pIdx === 0 ? (
            <>
              {/* Official Institutional Letterhead (matches Sessional qp.pdf) */}
              <div className="flex items-center justify-between gap-3 pb-3">
                <div className="w-[140px] flex items-center justify-start">
                  <InstitutionalCrest variant="srm" height={56} />
                </div>
                <div className="text-center flex-1 leading-[1.35]">
                  <p className="text-[14.5px] font-bold uppercase tracking-wide">
                    {INSTITUTIONAL_PAPER_IDENTITY.institutionName}
                  </p>
                  <p className="text-[14px] font-bold uppercase">
                    {INSTITUTIONAL_PAPER_IDENTITY.universityName}
                  </p>
                  <p className="text-[13px] font-bold uppercase">
                    {INSTITUTIONAL_PAPER_IDENTITY.campusShort}
                  </p>
                  <p className="text-[13.5px] font-bold uppercase mt-0.5">
                    {subject.programme === 'B.Pharm'
                      ? 'B. PHARMACY'
                      : subject.programme.toUpperCase()}{' '}
                    <span className="italic">
                      (
                      {subject.regulation.toUpperCase().includes('REGULATION')
                        ? subject.regulation.toUpperCase()
                        : `${subject.regulation.toUpperCase()} REGULATIONS`}
                      )
                    </span>
                  </p>
                </div>
                <div className="w-[110px] flex items-center justify-end">
                  <InstitutionalCrest variant="college" height={72} />
                </div>
              </div>

              {/* Register Number Strip: 15 boxes with R | A pre-filled */}
              <table className="text-[12px] font-bold text-center">
                <tbody>
                  <tr>
                    {Array.from({ length: 15 }).map((_, i) => (
                      <td key={i} className="h-[26px] w-[6.66%] p-0 align-middle">
                        {i === 0 ? 'R' : i === 1 ? 'A' : ''}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>

              {/* 4-Row Institutional Course Metadata Table */}
              <table className="text-[11.5px] -mt-[1px]">
                <tbody>
                  <tr>
                    <td className="py-1.5 px-2.5 font-bold w-[160px] leading-tight">
                      Continuous
                      <br />
                      Assessment
                    </td>
                    <td className="py-1.5 px-2.5">{getSessionalLabel(draft.sessional)}</td>
                    <td className="py-1.5 px-2.5 font-bold w-[150px]">Date</td>
                    <td className="py-1.5 px-2.5 w-[124px] tabular-nums">
                      {formatDate(draft.examDate)}
                    </td>
                  </tr>
                  <tr className="bg-[#F2F2F2]">
                    <td className="py-1.5 px-2.5 font-bold leading-tight">
                      Course Code &amp; Course
                      <br />
                      Name
                    </td>
                    <td className="py-1.5 px-2.5 font-bold">
                      {draft.subjectCode} – {draft.subjectName}
                    </td>
                    <td className="py-1.5 px-2.5 font-bold">Duration</td>
                    <td className="py-1.5 px-2.5">
                      {draft.duration || settings.defaultDurations[draft.creditTier]}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-1.5 px-2.5 font-bold">Year/ Semester</td>
                    <td className="py-1.5 px-2.5">
                      {romanYear(draft.year)} Year / Semester {romanSem(draft.semester)}
                    </td>
                    <td className="py-1.5 px-2.5 font-bold leading-tight">
                      Maximum
                      <br />
                      Marks
                    </td>
                    <td className="py-1.5 px-2.5 font-bold tabular-nums">
                      {draft.maxMarks} Marks
                    </td>
                  </tr>
                  <tr className="bg-[#F2F2F2]">
                    <td className="py-1.5 px-2.5 font-bold">Academic Year</td>
                    <td className="py-1.5 px-2.5 tabular-nums">
                      {draft.academicYear || settings.defaultAcademicYear}
                    </td>
                    <td className="py-1.5 px-2.5 font-bold">Credit Points</td>
                    <td className="py-1.5 px-2.5 font-bold tabular-nums">{draft.credits}</td>
                  </tr>
                </tbody>
              </table>

              {/* Assessment Level Legend Box (LOCF Grouped L1, L2, L3 replacing legacy K1–K6) */}
              <table className="mt-3 text-[11px] font-bold">
                <tbody>
                  <tr>
                    <td className="py-1.5 px-2.5 w-[160px] leading-tight">
                      ASSESSMENT LEVEL
                      <br />
                      (LOCF)
                    </td>
                    <td className="py-1.5 px-2.5 leading-tight">
                      L1: Remember /<br />
                      Understand
                    </td>
                    <td className="py-1.5 px-2.5 leading-tight">
                      L2: Apply /<br />
                      Analyze
                    </td>
                    <td className="py-1.5 px-2.5 leading-tight">
                      L3: Evaluate /<br />
                      Create
                    </td>
                  </tr>
                </tbody>
              </table>
            </>
          ) : (
            <div className="border-b border-gray-800 pb-1.5 mb-3 flex items-center justify-between text-[10.5px] font-bold">
              <span>
                {draft.subjectCode} – {draft.subjectName}
              </span>
              <span>
                {getSessionalLabel(draft.sessional)} · {subject.programme} ({subject.regulation}) · Contd.
              </span>
            </div>
          )}

          {/* Main Questions Table */}
          <table className="mt-3">
            <tbody>{sectionsOnPage.map((sec) => renderSectionRows(sec))}</tbody>
          </table>

          {showBottom && renderBottomDistributionAndSignatures()}
        </div>

        {renderFooter(pIdx + 1)}
      </div>
    );
  };

  return (
    <div className="space-y-3">
      {/* Frosted Glass Preview Toolbar */}
      <div className="no-print glass-panel rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 glass-subsurface rounded-xl px-1.5 py-1">
            <button
              type="button"
              onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
              disabled={safePage === 0}
              aria-label="Previous page"
              className="p-1 rounded-lg hover:bg-white/80 disabled:opacity-35 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5 text-[#172554]" />
            </button>
            <span className="text-xs font-mono-num font-semibold text-[#172554] px-1.5 whitespace-nowrap">
              Page {safePage + 1} / {pageCount}
            </span>
            <button
              type="button"
              onClick={() => setPageIndex((p) => Math.min(pageCount - 1, p + 1))}
              disabled={safePage >= pageCount - 1}
              aria-label="Next page"
              className="p-1 rounded-lg hover:bg-white/80 disabled:opacity-35 cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5 text-[#172554]" />
            </button>
          </div>

          <div className="flex items-center gap-1 glass-subsurface rounded-xl px-1.5 py-1">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(50, z - 10))}
              disabled={zoom <= 50}
              aria-label="Zoom out"
              className="p-1 rounded-lg hover:bg-white/80 disabled:opacity-35 cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5 text-[#172554]" />
            </button>
            <span className="text-xs font-mono-num font-semibold text-[#172554] w-11 text-center">
              {zoom}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(130, z + 10))}
              disabled={zoom >= 130}
              aria-label="Zoom in"
              className="p-1 rounded-lg hover:bg-white/80 disabled:opacity-35 cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5 text-[#172554]" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(90)}
              aria-label="Reset zoom"
              title="Reset zoom"
              className="p-1 rounded-lg hover:bg-white/80 text-[#64748B] cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          </div>

          {generatedInfo && (
            <span className="hidden xl:inline text-[11px] text-emerald-700 font-medium">
              PDF ready ({generatedInfo.pageCount} pg · {generatedInfo.generatedAt})
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!frozenPdfDataUrl && (
            <button
              type="button"
              disabled={generating}
              onClick={handleGeneratePdf}
              className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <FileCheck2 className="w-3.5 h-3.5 text-[#7657E8]" />
              <span>{generating ? 'Generating…' : 'Generate PDF'}</span>
            </button>
          )}
          <button
            type="button"
            disabled={generating}
            onClick={handleDownloadPdf}
            className="glass-btn-primary rounded-xl px-3.5 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download PDF</span>
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="glass-btn rounded-xl px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-[#172554]" />
            <span>Print</span>
          </button>
        </div>
      </div>

      {pdfError && (
        <div
          role="alert"
          className="no-print rounded-2xl bg-red-50/90 border border-red-200 px-4 py-2.5 text-xs text-red-800 flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
          <span>{pdfError}</span>
        </div>
      )}

      {/* Live Scaled A4 Preview Stage */}
      <div className="glass-subsurface rounded-3xl p-4 sm:p-6 overflow-x-auto">
        <div
          className="no-print flex justify-center origin-top"
          style={{
            minHeight: `${Math.round((1123 * zoom) / 100) + 12}px`,
          }}
        >
          <div
            style={{
              transform: `scale(${zoom / 100})`,
              transformOrigin: 'top center',
              width: 794,
            }}
          >
            {renderSheet(safePage)}
          </div>
        </div>

        <div className="hidden print:block space-y-6">
          {Array.from({ length: pageCount }).map((_, idx) => renderSheet(idx))}
        </div>
      </div>
    </div>
  );
};
