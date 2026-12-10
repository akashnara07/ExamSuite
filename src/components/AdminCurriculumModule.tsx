import React, { useMemo, useRef, useState } from 'react';
import {
  Upload,
  FileText,
  Plus,
  CheckCircle2,
  AlertTriangle,
  Pencil,
  Trash2,
  Send,
  FileCode,
  Eye,
  EyeOff,
  Download,
} from 'lucide-react';
import {
  ATTACHED_LOCF_PDF_FILENAME,
  ATTACHED_LOCF_PDF_PATH,
} from '../constants/assets';
import { computeIncompleteSubjectFields } from '../rules/pci2026';
import { generateId } from '../services/db';
import {
  createBlankSubject,
  extractLocfPdf,
  extractLocfPdfBuffer,
} from '../services/locfParser';
import type {
  AuthUser,
  CurriculumBatch,
  InstitutionalSettings,
  Subject,
} from '../types/exam';
import { SubjectEditorModal } from './SubjectEditorModal';

interface AdminCurriculumModuleProps {
  user: AuthUser;
  settings: InstitutionalSettings;
  batches: CurriculumBatch[];
  subjects: Subject[];
  onSaveBatchAndSubjects: (batch: CurriculumBatch, extracted: Subject[]) => Promise<void>;
  onSaveSubject: (subject: Subject) => Promise<void>;
  onDeleteSubject: (subjectId: string) => Promise<void>;
  onPublishSubjects: (subjectIds: string[], batchId?: string) => Promise<void>;
  onDeleteBatch: (batchId: string) => Promise<void>;
}

export const AdminCurriculumModule: React.FC<AdminCurriculumModuleProps> = ({
  user,
  settings,
  batches,
  subjects,
  onSaveBatchAndSubjects,
  onSaveSubject,
  onDeleteSubject,
  onPublishSubjects,
  onDeleteBatch,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const jsonInputRef = useRef<HTMLInputElement | null>(null);

  const [programme, setProgramme] = useState('B.Pharm');
  const [regulation, setRegulation] = useState('PCI 2026');
  const [academicYear, setAcademicYear] = useState(settings.defaultAcademicYear);
  const [extracting, setExtracting] = useState(false);
  const [progress, setProgress] = useState<{ cur: number; total: number } | null>(null);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const [selectedBatchId, setSelectedBatchId] = useState<string>('ALL_DRAFTS');
  const [editingSubject, setEditingSubject] = useState<Subject | null>(null);
  const [showRawText, setShowRawText] = useState(false);

  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setStatusMessage({ type: 'error', text: 'Please select a valid LOCF PDF document (.pdf).' });
      return;
    }

    setExtracting(true);
    setStatusMessage(null);
    setProgress({ cur: 0, total: 1 });

    try {
      const result = await extractLocfPdf(
        file,
        academicYear.trim() || '2026-2027',
        user.username,
        (cur, total) => {
          setProgress({ cur, total });
        },
        programme.trim() || 'B.Pharm',
        regulation.trim() || 'PCI 2026'
      );
      await onSaveBatchAndSubjects(result.batch, result.subjects);
      setSelectedBatchId(result.batch.id);
      setStatusMessage({
        type: result.subjects.length > 0 ? 'success' : 'info',
        text:
          result.subjects.length > 0
            ? `Extracted ${result.subjects.length} course(s) (${result.batch.theoryCount} Theory, ${result.batch.nonTheoryCount} Non-Theory) from ${result.batch.totalPages} pages. Review and correct incomplete fields before publishing.`
            : `Read ${result.batch.totalPages} PDF pages from "${file.name}", but no standard course-code blocks matched automatically. Use the Raw Text Viewer or Add Course manually below.`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: `Could not read PDF: ${err instanceof Error ? err.message : 'Unknown parsing error.'}`,
      });
    } finally {
      setExtracting(false);
      setProgress(null);
    }
  };

  const handleLoadAttachedLocf = async () => {
    setExtracting(true);
    setStatusMessage(null);
    setProgress({ cur: 0, total: 1 });
    try {
      const response = await fetch(ATTACHED_LOCF_PDF_PATH);
      if (!response.ok) {
        throw new Error(`Unable to fetch attached LOCF PDF (HTTP ${response.status}).`);
      }
      const buffer = await response.arrayBuffer();
      const result = await extractLocfPdfBuffer(
        buffer,
        ATTACHED_LOCF_PDF_FILENAME,
        buffer.byteLength,
        academicYear.trim() || '2026-2027',
        user.username,
        (cur, total) => setProgress({ cur, total }),
        'B.Pharm',
        'PCI 2026'
      );
      await onSaveBatchAndSubjects(result.batch, result.subjects);
      setSelectedBatchId(result.batch.id);
      setStatusMessage({
        type: result.subjects.length > 0 ? 'success' : 'info',
        text: `Extracted ${result.subjects.length} course(s) (${result.batch.theoryCount} Theory eligible, ${result.batch.nonTheoryCount} Non-Theory excluded) from ${result.batch.totalPages} pages (${result.batch.programme} · ${result.batch.regulation}). Review below and click Publish Curriculum to activate Theory courses for Faculty.`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: `Could not extract attached LOCF PDF: ${
          err instanceof Error ? err.message : 'Unknown error.'
        }`,
      });
    } finally {
      setExtracting(false);
      setProgress(null);
    }
  };

  const handleJsonImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const rawList = Array.isArray(parsed) ? parsed : Array.isArray(parsed.subjects) ? parsed.subjects : null;
      if (!rawList) {
        setStatusMessage({
          type: 'error',
          text: 'JSON must be an array of course objects or an object containing a "subjects" array.',
        });
        return;
      }

      const now = new Date().toISOString();
      const batchId = generateId('batch');
      const resolvedProgramme =
        (typeof parsed.programme === 'string' && parsed.programme.trim()) || programme.trim() || 'B.Pharm';
      const resolvedRegulation =
        (typeof parsed.regulation === 'string' && parsed.regulation.trim()) || regulation.trim() || 'PCI 2026';

      const normalized: Subject[] = rawList.map((item: Partial<Subject>) => {
        const sub: Subject = {
          id: generateId('sub'),
          programme: (item.programme ?? resolvedProgramme).toString().trim(),
          regulation: (item.regulation ?? resolvedRegulation).toString().trim(),
          academicYear: item.academicYear || academicYear,
          year: (item.year && item.year >= 1 && item.year <= 4
            ? item.year
            : Math.ceil(((item.semester ?? 1) as number) / 2)) as Subject['year'],
          semester: (item.semester && item.semester >= 1 && item.semester <= 8
            ? item.semester
            : 1) as Subject['semester'],
          code: (item.code ?? '').toString().trim().toUpperCase(),
          name: (item.name ?? '').toString().trim(),
          credits: Number(item.credits) || 0,
          category: (item.category ?? '').toString().trim(),
          classification:
            item.classification === 'Practical' ||
            item.classification === 'Internship' ||
            item.classification === 'Project' ||
            item.classification === 'Other'
              ? item.classification
              : 'Theory',
          units: Array.isArray(item.units) ? item.units : [],
          clos: Array.isArray(item.clos) ? item.clos : [],
          assessmentDistribution: item.assessmentDistribution ?? {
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
        return sub;
      });

      const theoryCount = normalized.filter((s) => s.classification === 'Theory').length;
      const batch: CurriculumBatch = {
        id: batchId,
        fileName: file.name,
        fileSize: file.size,
        programme: resolvedProgramme,
        regulation: resolvedRegulation,
        academicYear,
        uploadedBy: user.username,
        uploadedAt: now,
        publishedAt: null,
        status: 'draft',
        totalPages: 0,
        totalExtracted: normalized.length,
        theoryCount,
        nonTheoryCount: normalized.length - theoryCount,
        extractionNotes: ['Imported from structured JSON file. Review and publish to activate.'],
      };

      await onSaveBatchAndSubjects(batch, normalized);
      setSelectedBatchId(batchId);
      setStatusMessage({
        type: 'success',
        text: `Imported ${normalized.length} course(s) into Extraction Review (${theoryCount} Theory).`,
      });
    } catch {
      setStatusMessage({ type: 'error', text: 'Invalid JSON file format.' });
    }
  };

  const downloadJsonSchemaTemplate = () => {
    const emptySchema = {
      programme: programme.trim() || 'B.Pharm',
      regulation: regulation.trim() || 'PCI 2026',
      note: 'Empty structural template only — no sample courses included. Populate with exact curriculum data.',
      subjects: [
        {
          academicYear: academicYear,
          year: 1,
          semester: 1,
          code: '',
          name: '',
          credits: 3,
          category: '',
          classification: 'Theory',
          units: [
            { unitNumber: 1, title: '', hours: 0, topics: [{ id: 't1', title: '', subtopics: [] }] },
            { unitNumber: 2, title: '', hours: 0, topics: [] },
            { unitNumber: 3, title: '', hours: 0, topics: [] },
            { unitNumber: 4, title: '', hours: 0, topics: [] },
            { unitNumber: 5, title: '', hours: 0, topics: [] },
          ],
          clos: [
            {
              id: 'c1',
              code: 'CLO1',
              statement: '',
              depthOfAttainment: '',
              poMappings: [],
              psoMappings: [],
            },
          ],
          assessmentDistribution: {
            cla1: { L1: null, L2: null, L3: null },
            cla2: { L1: null, L2: null, L3: null },
          },
        },
      ],
    };
    const blob = new Blob([JSON.stringify(emptySchema, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'SRMCOP_Academic_Curriculum_Template.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const activeBatch = useMemo(
    () => batches.find((b) => b.id === selectedBatchId) ?? null,
    [batches, selectedBatchId]
  );

  const reviewSubjects = useMemo(() => {
    if (selectedBatchId === 'ALL_DRAFTS') {
      return subjects.filter((s) => !s.published);
    }
    if (selectedBatchId === 'ALL') {
      return subjects;
    }
    return subjects.filter((s) => s.curriculumBatchId === selectedBatchId);
  }, [subjects, selectedBatchId]);

  const draftTheoryEligible = reviewSubjects.filter(
    (s) => !s.published && s.classification === 'Theory' && s.code.trim() && s.name.trim() && s.credits >= 1
  );

  const handlePublishReview = async () => {
    if (draftTheoryEligible.length === 0) return;
    const ids = reviewSubjects
      .filter((s) => !s.published && s.code.trim() && s.name.trim())
      .map((s) => s.id);
    await onPublishSubjects(ids, activeBatch?.id);
    setStatusMessage({
      type: 'success',
      text: `Published ${draftTheoryEligible.length} Theory subject(s) to the Faculty Portal. Non-theory entries remain excluded from Question Bank and Question Paper preparation.`,
    });
  };

  return (
    <div className="space-y-4">
      {/* Upload & Setup Panel */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-base font-bold text-[#172554]">
              Load Academic Curriculum
            </h2>
            <p className="text-xs text-[#64748B] max-w-2xl leading-relaxed">
              Upload an official LOCF curriculum PDF or structured JSON to extract courses, credits,
              Theory/Practical classification, Units I–V, topics, CLOs, PO/PSO correlations, and
              assessment-level percentages. Missing fields are flagged explicitly for Admin review
              before publishing.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              type="text"
              value={programme}
              onChange={(e) => setProgramme(e.target.value)}
              aria-label="Programme"
              className="glass-input rounded-xl px-3 py-1.5 text-xs w-28"
              placeholder="Programme"
            />
            <input
              type="text"
              value={regulation}
              onChange={(e) => setRegulation(e.target.value)}
              aria-label="Regulation"
              className="glass-input rounded-xl px-3 py-1.5 text-xs w-28"
              placeholder="Regulation"
            />
            <input
              type="text"
              value={academicYear}
              onChange={(e) => setAcademicYear(e.target.value)}
              aria-label="Academic Year"
              className="glass-input rounded-xl px-3 py-1.5 text-xs font-mono-num w-28"
              placeholder="2026-2027"
            />
          </div>
        </div>

        {/* Interactive dropzone / action row */}
        <div className="glass-subsurface rounded-2xl p-6 border-dashed border-2 border-[#3975E8]/25 flex flex-col md:flex-row items-center justify-between gap-5">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl icon-glass-blue flex items-center justify-center shrink-0">
              <Upload className="w-5 h-5" />
            </div>
            <div>
              <p className="text-sm font-semibold text-[#172554]">
                {extracting && progress
                  ? `Extracting PDF page ${progress.cur} of ${progress.total}…`
                  : 'Upload Curriculum PDF or Structured JSON'}
              </p>
              <p className="text-xs text-[#64748B] mt-0.5">
                Processed locally in your browser · Nothing is fabricated if a field is absent ·
                Theory courses eligible for question papers
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,application/pdf"
              onChange={handlePdfUpload}
              className="hidden"
            />
            <input
              ref={jsonInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleJsonImport}
              className="hidden"
            />
            <button
              type="button"
              onClick={handleLoadAttachedLocf}
              disabled={extracting}
              className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{extracting ? 'Extracting…' : 'Load Attached LOCF PDF'}</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={extracting}
              className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-[#3975E8]" />
              <span>Upload LOCF PDF</span>
            </button>
            <button
              type="button"
              onClick={() => jsonInputRef.current?.click()}
              disabled={extracting}
              className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <FileCode className="w-3.5 h-3.5" />
              <span>Import JSON</span>
            </button>
            <button
              type="button"
              onClick={downloadJsonSchemaTemplate}
              className="glass-btn rounded-xl px-3 py-2 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              title="Download empty JSON schema template"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Empty Schema</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setEditingSubject(
                  createBlankSubject(
                    academicYear.trim() || '2026-2027',
                    activeBatch?.id,
                    programme.trim() || 'B.Pharm',
                    regulation.trim() || 'PCI 2026'
                  )
                )
              }
              className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Course Manually</span>
            </button>
          </div>
        </div>

        {statusMessage && (
          <div
            role="status"
            className={`rounded-2xl px-4 py-3 text-xs flex items-start gap-2.5 border ${
              statusMessage.type === 'success'
                ? 'bg-emerald-50/85 border-emerald-200 text-emerald-900'
                : statusMessage.type === 'error'
                ? 'bg-red-50/85 border-red-200 text-red-800'
                : 'bg-[#E9F2FF]/85 border-[#3975E8]/25 text-[#172554]'
            }`}
          >
            {statusMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            )}
            <span>{statusMessage.text}</span>
          </div>
        )}
      </section>

      {/* Extraction Review Workspace */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#172554]">
              Extraction Review &amp; Publishing
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Inspect extracted courses, correct errors, verify CLO–PO/PSO mappings and L1/L2/L3
              distributions, then publish to make Theory subjects visible to Faculty.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedBatchId}
              onChange={(e) => {
                setSelectedBatchId(e.target.value);
                setShowRawText(false);
              }}
              aria-label="Filter review queue"
              className="glass-input rounded-xl px-3 py-2 text-xs font-medium"
            >
              <option value="ALL_DRAFTS">
                Unpublished Drafts ({subjects.filter((s) => !s.published).length})
              </option>
              <option value="ALL">All Loaded Courses ({subjects.length})</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  Batch: {b.fileName} ({b.status})
                </option>
              ))}
            </select>

            {activeBatch?.rawTextExcerpt && (
              <button
                type="button"
                onClick={() => setShowRawText((p) => !p)}
                className="glass-btn rounded-xl px-3 py-2 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                {showRawText ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{showRawText ? 'Hide Extracted Text' : 'Inspect Raw PDF Text'}</span>
              </button>
            )}

            {draftTheoryEligible.length > 0 && (
              <button
                type="button"
                onClick={handlePublishReview}
                className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Publish Curriculum ({draftTheoryEligible.length} Theory)</span>
              </button>
            )}
          </div>
        </div>

        {/* Uploaded Batch metadata banner */}
        {activeBatch && (
          <div className="glass-subsurface rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[#64748B]">
              <span className="font-semibold text-[#172554]">{activeBatch.fileName}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{activeBatch.totalPages} pages</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{activeBatch.academicYear}</span>
              <span aria-hidden="true">·</span>
              <span>
                Status: <strong className="text-[#172554] capitalize">{activeBatch.status}</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                onDeleteBatch(activeBatch.id);
                setSelectedBatchId('ALL_DRAFTS');
              }}
              className="text-xs text-red-600 hover:text-red-700 font-medium whitespace-nowrap cursor-pointer"
            >
              Remove Batch Log
            </button>
          </div>
        )}

        {/* Optional Raw Text Inspector */}
        {showRawText && activeBatch?.rawTextExcerpt && (
          <div className="rounded-2xl bg-white/85 border border-white p-4">
            <p className="text-[11px] font-semibold text-[#64748B] mb-2">
              Extracted PDF text excerpt (first 60,000 characters) — copy directly into course editor
              if needed
            </p>
            <pre className="text-[11px] font-mono-num text-[#172554] whitespace-pre-wrap max-h-64 overflow-y-auto leading-relaxed">
              {activeBatch.rawTextExcerpt}
            </pre>
          </div>
        )}

        {/* Course Review Table */}
        {reviewSubjects.length === 0 ? (
          <div className="glass-subsurface rounded-2xl py-12 px-6 text-center">
            <div className="w-12 h-12 rounded-2xl icon-glass-violet mx-auto flex items-center justify-center mb-3">
              <FileText className="w-5 h-5" />
            </div>
            <p className="text-sm font-semibold text-[#172554]">
              {subjects.length === 0 ? 'No curriculum loaded yet.' : 'No unpublished courses in review.'}
            </p>
            <p className="text-xs text-[#64748B] mt-1 max-w-md mx-auto">
              {subjects.length === 0
                ? 'Load the attached curriculum PDF, upload a LOCF PDF, import a structured JSON file, or add a Theory course manually to begin.'
                : 'Switch the selector above to "All Loaded Courses" or visit Subject Management to inspect published courses.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b hairline-divider text-[11px] font-semibold text-[#64748B]">
                  <th className="py-2.5 px-3">Code</th>
                  <th className="py-2.5 px-3">Course Name</th>
                  <th className="py-2.5 px-3">Yr / Sem</th>
                  <th className="py-2.5 px-3 text-right">Credits</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Completeness</th>
                  <th className="py-2.5 px-3">State</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172554]/[0.06] text-xs">
                {reviewSubjects.map((sub) => {
                  const missing = computeIncompleteSubjectFields(sub);
                  const isTheory = sub.classification === 'Theory';
                  return (
                    <tr key={sub.id} className="hover:bg-white/45 transition-colors">
                      <td className="py-3 px-3 font-mono-num font-semibold text-[#172554] whitespace-nowrap">
                        {sub.code || <span className="text-red-600">Missing</span>}
                      </td>
                      <td className="py-3 px-3 text-[#172554] min-w-[200px]">
                        <p className="font-medium">
                          {sub.name || <span className="text-red-600">Missing name</span>}
                        </p>
                        <p className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                          {sub.units.filter((u) => u.topics.length > 0).length}/5 units with topics ·{' '}
                          {sub.clos.length} CLO{sub.clos.length === 1 ? '' : 's'}
                        </p>
                      </td>
                      <td className="py-3 px-3 tabular-nums text-[#64748B] whitespace-nowrap">
                        Yr {sub.year} / Sem {sub.semester}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num text-[#172554]">
                        {sub.credits > 0 ? sub.credits : '—'}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`font-medium ${
                            isTheory ? 'text-[#3975E8]' : 'text-[#64748B]'
                          }`}
                        >
                          {sub.classification}
                          {!isTheory && ' (Excluded)'}
                        </span>
                      </td>
                      <td className="py-3 px-3 min-w-[180px]">
                        {missing.length === 0 ? (
                          <span className="text-emerald-700 font-medium inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Complete
                          </span>
                        ) : (
                          <span
                            className="text-amber-700 font-medium inline-flex items-center gap-1"
                            title={missing.join('\n')}
                          >
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate max-w-[200px]">
                              {missing.length} missing: {missing[0]}
                            </span>
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap text-[#64748B]">
                        {sub.published ? 'Published' : 'Draft'}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingSubject(sub)}
                            className="glass-btn rounded-lg px-2.5 py-1 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" /> Edit
                          </button>
                          {!sub.published && isTheory && sub.code.trim() && sub.name.trim() && sub.credits >= 1 && (
                            <button
                              type="button"
                              onClick={() => onPublishSubjects([sub.id])}
                              className="glass-btn-primary rounded-lg px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                            >
                              Publish
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onDeleteSubject(sub.id)}
                            aria-label={`Delete ${sub.code}`}
                            className="p-1.5 rounded-lg text-[#64748B] hover:text-red-600 hover:bg-white/70 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editingSubject && (
        <SubjectEditorModal
          subject={editingSubject}
          onSave={onSaveSubject}
          onClose={() => setEditingSubject(null)}
        />
      )}
    </div>
  );
};
