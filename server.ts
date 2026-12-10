import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';
import {
  buildInProgressVerification,
  buildUnavailableVerification,
  buildVerificationCurriculumRef,
  buildVerificationJobId,
  computeImportJobProgressFromQuestions,
  computeVerificationInputHash,
  getDisplayedVerificationStatus,
  selectDuplicateCandidates,
} from './src/services/alignmentService';
import {
  getFirestoreDoc,
  patchFirestoreDoc,
  queryQuestionsBySubject,
  validateFirestoreDocId,
} from './src/services/firestoreRest';
import {
  normalizeIndividualCheckStatus,
  reconcileVerificationRecord,
} from './src/services/verificationStatus';
import type {
  ImportJobRecord,
  IndividualCheckStatus,
  QuestionRecord,
  QuestionVerificationRecord,
  Subject,
  UnitNumber,
} from './src/types/exam';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MODEL_NAME = 'gemini-4-hydrogen';
const FALLBACK_MODEL_NAME = 'gemini-3.5-flash-lite';
const SERVER_VERIFICATION_CONCURRENCY = 2;

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function generateWithResilience(
  ai: GoogleGenAI,
  params: Omit<Parameters<GoogleGenAI['models']['generateContent']>[0], 'model'>
): Promise<{
  response: Awaited<ReturnType<GoogleGenAI['models']['generateContent']>>;
  modelUsed: string;
}> {
  try {
    const response = await ai.models.generateContent({ model: MODEL_NAME, ...params });
    return { response, modelUsed: MODEL_NAME };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTransient =
      msg.includes('503') ||
      msg.includes('429') ||
      msg.includes('UNAVAILABLE') ||
      msg.includes('RESOURCE_EXHAUSTED');
    if (!isTransient) throw err;
    // Brief backoff retry on stable Flash model for transient capacity spikes
    await new Promise((r) => setTimeout(r, 500));
    const response = await ai.models.generateContent({ model: FALLBACK_MODEL_NAME, ...params });
    return { response, modelUsed: FALLBACK_MODEL_NAME };
  }
}

interface CurriculumTopicInput {
  id: string;
  unitNumber: number;
  sessionCode?: string;
  title: string;
  slo?: string;
}

interface CurriculumCloInput {
  id: string;
  code: string;
  statement: string;
  cloLevel?: string;
  depthOfAttainment?: string;
}

interface CandidateQuestionInput {
  id: string;
  text: string;
  unitNumber: number;
  marks: number;
}

interface VerifyQuestionBody {
  question: {
    id?: string;
    text: string;
    formattedHtml?: string;
    marks: number;
    questionFormat?: 'mcq' | 'descriptive';
    mcqOptions?: { key: string; text: string; formattedHtml?: string }[];
    correctOption?: string | null;
    questionType?: string;
    unitNumber: number;
    topicId?: string;
    topicTitle?: string;
    slo?: string;
    cloId?: string;
    cloCode?: string;
    assessmentLevel: 'L1' | 'L2' | 'L3';
  };
  subject: {
    code: string;
    name: string;
    programme?: string;
    regulation?: string;
    credits: number;
    units: { unitNumber: number; title: string }[];
    topics: CurriculumTopicInput[];
    clos: CurriculumCloInput[];
  };
  candidateQuestions?: CandidateQuestionInput[];
}

interface VerifyPaperBody {
  subject: {
    code: string;
    name: string;
    credits: number;
  };
  sessional: string;
  slots: {
    slotId: string;
    section: string;
    marks: number;
    unitNumber: number;
    topicTitle?: string;
    cloCode?: string;
    assessmentLevel: string;
    text: string;
    verificationStatus?: string;
  }[];
  levelDistributionSummary: string;
}

const VERIFICATION_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    overallStatus: {
      type: Type.STRING,
      description: 'One of: aligned, review_recommended, mismatch_detected',
    },
    summaryExplanation: {
      type: Type.STRING,
      description: 'Concise 1-2 sentence academic explanation of the alignment assessment.',
    },
    unitAlignmentStatus: { type: Type.STRING },
    unitAlignmentExplanation: { type: Type.STRING },
    syllabusRelevanceStatus: { type: Type.STRING },
    syllabusRelevanceExplanation: { type: Type.STRING },
    sloAlignmentStatus: {
      type: Type.STRING,
      description: 'One of: aligned, review_recommended, mismatch_detected, not_applicable',
    },
    sloAlignmentExplanation: { type: Type.STRING },
    cloAlignmentStatus: { type: Type.STRING },
    cloAlignmentExplanation: { type: Type.STRING },
    cognitiveLevelStatus: { type: Type.STRING },
    cognitiveLevelExplanation: { type: Type.STRING },
    suggestedLevel: {
      type: Type.STRING,
      description: 'Empty string if aligned, or one of L1, L2, L3 if a different cognitive level fits better.',
    },
    clarityStatus: { type: Type.STRING },
    clarityExplanation: { type: Type.STRING },
    hasPotentialDuplicate: { type: Type.BOOLEAN },
    similarQuestionIds: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    duplicateExplanation: { type: Type.STRING },
    marksSuitabilityStatus: { type: Type.STRING },
    marksSuitabilityExplanation: { type: Type.STRING },
    scientificNotationStatus: { type: Type.STRING },
    scientificNotationExplanation: { type: Type.STRING },
    suggestedAlternativeUnit: {
      type: Type.INTEGER,
      description: '0 if current unit is fine; otherwise a valid unitNumber (1-5) present in official units.',
    },
    suggestedAlternativeTopicId: {
      type: Type.STRING,
      description: 'Empty string if current topic is fine; otherwise exact id from official topics list.',
    },
    suggestedAlternativeCloId: {
      type: Type.STRING,
      description: 'Empty string if current CLO is fine; otherwise exact id from official CLOs list.',
    },
  },
  required: [
    'overallStatus',
    'summaryExplanation',
    'unitAlignmentStatus',
    'unitAlignmentExplanation',
    'syllabusRelevanceStatus',
    'syllabusRelevanceExplanation',
    'sloAlignmentStatus',
    'sloAlignmentExplanation',
    'cloAlignmentStatus',
    'cloAlignmentExplanation',
    'cognitiveLevelStatus',
    'cognitiveLevelExplanation',
    'suggestedLevel',
    'clarityStatus',
    'clarityExplanation',
    'hasPotentialDuplicate',
    'similarQuestionIds',
    'duplicateExplanation',
    'marksSuitabilityStatus',
    'marksSuitabilityExplanation',
    'scientificNotationStatus',
    'scientificNotationExplanation',
    'suggestedAlternativeUnit',
    'suggestedAlternativeTopicId',
    'suggestedAlternativeCloId',
  ],
};

function normalizeStatus(raw: unknown): IndividualCheckStatus {
  // Never falsely default unknown/missing values to review_recommended
  return normalizeIndividualCheckStatus(raw, 'not_yet_verified');
}

function normalizeSloStatus(
  raw: unknown,
  hasOfficialSlo: boolean
): IndividualCheckStatus {
  if (!hasOfficialSlo) return 'not_configured';
  return normalizeIndividualCheckStatus(raw, 'not_yet_verified');
}

type QuestionEvalOutcome =
  | {
      available: true;
      modelName: string;
      result: Omit<
        QuestionVerificationRecord,
        'inputHash' | 'checkedAt' | 'modelName' | 'isAiAssessment' | 'facultyDecision'
      >;
    }
  | {
      available: false;
      httpStatus?: number;
      reason: string;
      transient?: boolean;
    };

/**
 * Shared Smart Question Alignment evaluation engine used by both `/api/verify-question`
 * and the server-side persistent Excel Import background verification worker.
 */
async function evaluateQuestionWithGemini(
  body: VerifyQuestionBody | undefined
): Promise<QuestionEvalOutcome> {
  if (!body?.question?.text || typeof body.question.text !== 'string' || !body.subject?.code) {
    return { available: false, httpStatus: 400, reason: 'Invalid verification request payload.' };
  }

  if (body.question.text.length > 20000) {
    return {
      available: false,
      httpStatus: 400,
      reason: 'Question text exceeds maximum allowed length.',
    };
  }

  const marksNum = Number(body.question.marks);
  if (!Number.isFinite(marksNum) || marksNum < 1 || marksNum > 20) {
    return {
      available: false,
      httpStatus: 400,
      reason: 'Question marks must be between 1 and 20.',
    };
  }

  const rawFormat = body.question.questionFormat;
  if (rawFormat !== undefined && rawFormat !== 'mcq' && rawFormat !== 'descriptive') {
    return { available: false, httpStatus: 400, reason: 'Invalid questionFormat value.' };
  }

  if (rawFormat === 'mcq' && marksNum !== 1) {
    return {
      available: false,
      httpStatus: 400,
      reason: 'MCQ format is only permitted for 1-mark questions.',
    };
  }

  if (rawFormat === 'descriptive' && marksNum === 1) {
    return {
      available: false,
      httpStatus: 400,
      reason: '1-mark questions must use MCQ format.',
    };
  }

  const effectiveFormat: 'mcq' | 'descriptive' =
    rawFormat ?? (marksNum === 1 ? 'mcq' : 'descriptive');

  const validOptionKeys = ['A', 'B', 'C', 'D'] as const;
  let sanitizedMcqOptions: { key: string; text: string; htmlSnippet?: string }[] | undefined;
  let sanitizedCorrectOption: string | null | undefined;

  if (effectiveFormat === 'mcq') {
    if (body.question.mcqOptions !== undefined) {
      if (!Array.isArray(body.question.mcqOptions) || body.question.mcqOptions.length !== 4) {
        return {
          available: false,
          httpStatus: 400,
          reason: '1-mark MCQ questions require exactly 4 answer options (A, B, C, D).',
        };
      }
      const byKey = new Map<string, { text: string; formattedHtml?: string }>();
      for (const opt of body.question.mcqOptions) {
        if (
          !opt ||
          typeof opt.key !== 'string' ||
          typeof opt.text !== 'string' ||
          opt.text.length > 4000
        ) {
          return { available: false, httpStatus: 400, reason: 'Invalid MCQ option payload.' };
        }
        byKey.set(opt.key, { text: opt.text, formattedHtml: opt.formattedHtml });
      }
      for (const key of validOptionKeys) {
        if (!byKey.has(key)) {
          return { available: false, httpStatus: 400, reason: `Missing MCQ option ${key}.` };
        }
      }
      sanitizedMcqOptions = validOptionKeys.map((key) => {
        const item = byKey.get(key)!;
        return {
          key,
          text: item.text.trim(),
          htmlSnippet: item.formattedHtml ? item.formattedHtml.slice(0, 800) : undefined,
        };
      });
    }

    if (body.question.correctOption !== undefined && body.question.correctOption !== null) {
      if (!validOptionKeys.includes(body.question.correctOption as (typeof validOptionKeys)[number])) {
        return {
          available: false,
          httpStatus: 400,
          reason: 'correctOption must be one of A, B, C, or D.',
        };
      }
      sanitizedCorrectOption = body.question.correctOption;
    } else {
      sanitizedCorrectOption = null;
    }
  }

  const ai = createGeminiClient();
  if (!ai) {
    return {
      available: false,
      reason: 'AI verification service is not configured on this server (GEMINI_API_KEY missing).',
    };
  }

  const officialTopics = Array.isArray(body.subject.topics) ? body.subject.topics.slice(0, 120) : [];
  const officialClos = Array.isArray(body.subject.clos) ? body.subject.clos.slice(0, 20) : [];
  const officialUnits = Array.isArray(body.subject.units) ? body.subject.units.slice(0, 5) : [];
  const candidates = Array.isArray(body.candidateQuestions)
    ? body.candidateQuestions.slice(0, 8)
    : [];

  const selectedTopic = officialTopics.find((t) => t.id === body.question.topicId) ?? null;
  const selectedClo =
    officialClos.find((c) => c.id === body.question.cloId || c.code === body.question.cloCode) ??
    null;
  const officialSlo = (body.question.slo || selectedTopic?.slo || '').trim();
  const hasOfficialSlo = officialSlo.length > 0;

  const systemInstruction = [
    'You are an academic quality reviewer for a pharmacy college examination management system (SRMCOP ExamSuite).',
    'Your role is strictly ADVISORY. You evaluate whether a pharmacy examination question aligns with the faculty-selected official LOCF curriculum mapping.',
    'CRITICAL RULES:',
    '1. Never invent missing curriculum relationships, topics, SLOs, or CLOs.',
    '2. Only suggest suggestedAlternativeUnit, suggestedAlternativeTopicId, or suggestedAlternativeCloId if the exact ID/number exists in the provided OFFICIAL CURRICULUM lists and there is a genuine academic mismatch.',
    '3. If officialSlo is empty, set sloAlignmentStatus to "not_configured" and explain that no official SLO is configured for this session. A missing optional SLO must NEVER trigger review_recommended.',
    '4. For duplicate detection: pharmacy questions frequently share standard pharmaceutical terminology (e.g., dosage forms, pharmacopoeia, pharmacokinetics). Only mark hasPotentialDuplicate=true if a candidate question tests the SAME specific concept with substantially overlapping scope/prompt, not merely because it shares pharmacy terms.',
    '5. Evaluate cognitive level accurately: L1 = Remember/Understand (define, list, state, describe, classify, explain basics), L2 = Apply/Analyze (compare, differentiate, calculate, apply, explain mechanism/clinical correlation, analyze), L3 = Evaluate/Create (evaluate, justify, design formulation/regimen, critically assess).',
    '6. Check marks suitability (e.g., 1M = concise Multiple Choice Question; 2-3M = brief descriptive explanation/classification; 5-7M = comprehensive mechanism, synthesis, or structured essay).',
    '7. Check scientific notation, chemical formulas, units, Greek symbols, and academic clarity (note if formatting uses raw unformatted subscripts like H2SO4 instead of proper chemical/math notation, or if phrasing is ambiguous).',
    '8. For 1-mark Multiple Choice Questions (questionFormat="mcq"), also evaluate option clarity and scientific notation across options (A)–(D), distractor plausibility, and whether the designated correctOption unambiguously answers the question stem.',
    '9. Use overallStatus="aligned" when all applicable individual checks are aligned; "review_recommended" ONLY when at least one applicable check has a genuine concern requiring attention (and no mismatch); "mismatch_detected" when the question clearly belongs to a different Unit, Syllabus Content session, or CLO. Do not mark overallStatus="review_recommended" if every applicable individual check is "aligned".',
  ].join('\n');

  const userPrompt = JSON.stringify(
    {
      subject: {
        code: body.subject.code,
        name: body.subject.name,
        credits: body.subject.credits,
        officialUnits,
        officialTopics: officialTopics.map((t) => ({
          id: t.id,
          unitNumber: t.unitNumber,
          sessionCode: t.sessionCode ?? '',
          title: t.title,
          slo: t.slo ?? '',
        })),
        officialClos,
      },
      selectedMapping: {
        unitNumber: body.question.unitNumber,
        topicId: body.question.topicId ?? '',
        topicTitle: body.question.topicTitle || selectedTopic?.title || '',
        officialSlo,
        cloId: body.question.cloId ?? '',
        cloCode: body.question.cloCode || selectedClo?.code || '',
        cloStatement: selectedClo?.statement ?? '',
        assessmentLevel: body.question.assessmentLevel,
        marks: marksNum,
        questionFormat: effectiveFormat,
      },
      questionContent: {
        plainText: body.question.text,
        hasRichFormattingHtml: Boolean(body.question.formattedHtml),
        htmlSnippet: (body.question.formattedHtml ?? '').slice(0, 1800),
        ...(effectiveFormat === 'mcq'
          ? {
              mcqOptions: sanitizedMcqOptions ?? [],
              correctOption: sanitizedCorrectOption ?? null,
            }
          : {}),
      },
      candidateQuestionsForDuplicateCheck: candidates,
    },
    null,
    2
  );

  try {
    const { response, modelUsed } = await generateWithResilience(ai, {
      contents: userPrompt,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: VERIFICATION_RESPONSE_SCHEMA,
        temperature: 0.15,
      },
    });

    const rawText = response.text;
    if (!rawText) {
      return {
        available: false,
        transient: true,
        reason: 'Empty response returned by AI verification model.',
      };
    }

    const parsed = JSON.parse(rawText) as Record<string, unknown>;

    // Strict grounding validation against official curriculum
    const validUnitNums = new Set(officialUnits.map((u) => u.unitNumber));
    const rawAltUnit = Number(parsed.suggestedAlternativeUnit);
    const groundedAltUnit: UnitNumber | null =
      Number.isInteger(rawAltUnit) &&
      rawAltUnit >= 1 &&
      rawAltUnit <= 5 &&
      rawAltUnit !== body.question.unitNumber &&
      (validUnitNums.size === 0 || validUnitNums.has(rawAltUnit))
        ? (rawAltUnit as UnitNumber)
        : null;

    const rawAltTopicId =
      typeof parsed.suggestedAlternativeTopicId === 'string'
        ? parsed.suggestedAlternativeTopicId.trim()
        : '';
    const matchedAltTopic =
      rawAltTopicId && rawAltTopicId !== body.question.topicId
        ? officialTopics.find((t) => t.id === rawAltTopicId) ?? null
        : null;

    const rawAltCloId =
      typeof parsed.suggestedAlternativeCloId === 'string'
        ? parsed.suggestedAlternativeCloId.trim()
        : '';
    const matchedAltClo =
      rawAltCloId && rawAltCloId !== body.question.cloId
        ? officialClos.find((c) => c.id === rawAltCloId || c.code === rawAltCloId) ?? null
        : null;

    const candidateIdSet = new Set(candidates.map((c) => c.id));
    const groundedSimilarIds = Array.isArray(parsed.similarQuestionIds)
      ? parsed.similarQuestionIds.filter(
          (id): id is string => typeof id === 'string' && candidateIdSet.has(id)
        )
      : [];

    const rawSuggestedLevel =
      typeof parsed.suggestedLevel === 'string' ? parsed.suggestedLevel.trim() : '';
    const groundedSuggestedLevel =
      (rawSuggestedLevel === 'L1' || rawSuggestedLevel === 'L2' || rawSuggestedLevel === 'L3') &&
      rawSuggestedLevel !== body.question.assessmentLevel
        ? rawSuggestedLevel
        : null;

    const hasGroundedDuplicate =
      Boolean(parsed.hasPotentialDuplicate) && groundedSimilarIds.length > 0;

    const rawRecord: QuestionVerificationRecord = {
      status: normalizeStatus(parsed.overallStatus) as QuestionVerificationRecord['status'],
      inputHash: '',
      checkedAt: new Date().toISOString(),
      modelName: modelUsed,
      isAiAssessment: true,
      summaryExplanation:
        typeof parsed.summaryExplanation === 'string' && parsed.summaryExplanation.trim()
          ? parsed.summaryExplanation.trim()
          : 'Alignment assessment completed.',
      unitAlignment: {
        status: normalizeStatus(parsed.unitAlignmentStatus),
        explanation:
          String(parsed.unitAlignmentExplanation ?? '').trim() || 'Checked against selected unit.',
      },
      syllabusRelevance: {
        status: normalizeStatus(parsed.syllabusRelevanceStatus),
        explanation:
          String(parsed.syllabusRelevanceExplanation ?? '').trim() ||
          'Checked against selected syllabus content.',
      },
      sloAlignment: {
        status: normalizeSloStatus(parsed.sloAlignmentStatus, hasOfficialSlo),
        explanation: hasOfficialSlo
          ? String(parsed.sloAlignmentExplanation ?? '').trim() || 'Checked against official SLO.'
          : 'No official SLO is configured in the curriculum for this session.',
      },
      cloAlignment: {
        status: normalizeStatus(parsed.cloAlignmentStatus),
        explanation:
          String(parsed.cloAlignmentExplanation ?? '').trim() || 'Checked against selected CLO.',
      },
      cognitiveLevelCheck: {
        status: normalizeStatus(parsed.cognitiveLevelStatus),
        explanation:
          String(parsed.cognitiveLevelExplanation ?? '').trim() ||
          'Checked against L1/L2/L3 cognitive taxonomy.',
        suggestedLevel: groundedSuggestedLevel,
      },
      clarityCheck: {
        status: normalizeStatus(parsed.clarityStatus),
        explanation:
          String(parsed.clarityExplanation ?? '').trim() || 'Checked for academic clarity.',
      },
      duplicateCheck: {
        hasPotentialDuplicate: hasGroundedDuplicate,
        similarQuestionIds: groundedSimilarIds,
        status: hasGroundedDuplicate ? 'review_recommended' : 'aligned',
        explanation: hasGroundedDuplicate
          ? String(parsed.duplicateExplanation ?? '').trim() ||
            'Potential conceptual overlap detected with existing subject bank entry.'
          : 'No substantial duplicate found in this subject question bank.',
      },
      marksSuitability: {
        status: normalizeStatus(parsed.marksSuitabilityStatus),
        explanation:
          String(parsed.marksSuitabilityExplanation ?? '').trim() ||
          'Checked depth against assigned marks.',
      },
      scientificNotationCheck: {
        status: normalizeStatus(parsed.scientificNotationStatus),
        explanation:
          String(parsed.scientificNotationExplanation ?? '').trim() ||
          'Checked scientific notation and formatting.',
      },
      suggestedAlternativeUnit: groundedAltUnit,
      suggestedAlternativeTopicId: matchedAltTopic?.id ?? null,
      suggestedAlternativeTopicLabel: matchedAltTopic
        ? `${matchedAltTopic.sessionCode ? `${matchedAltTopic.sessionCode}: ` : ''}${matchedAltTopic.title}`
        : null,
      suggestedAlternativeCloId: matchedAltClo?.id ?? null,
      suggestedAlternativeCloCode: matchedAltClo?.code ?? null,
      facultyDecision: null,
    };

    const reconciled = reconcileVerificationRecord(rawRecord);

    return {
      available: true,
      modelName: modelUsed,
      result: {
        status: reconciled.status,
        summaryExplanation: reconciled.summaryExplanation,
        unitAlignment: reconciled.unitAlignment,
        syllabusRelevance: reconciled.syllabusRelevance,
        sloAlignment: reconciled.sloAlignment,
        cloAlignment: reconciled.cloAlignment,
        cognitiveLevelCheck: reconciled.cognitiveLevelCheck,
        clarityCheck: reconciled.clarityCheck,
        duplicateCheck: reconciled.duplicateCheck,
        marksSuitability: reconciled.marksSuitability,
        scientificNotationCheck: reconciled.scientificNotationCheck,
        suggestedAlternativeUnit: reconciled.suggestedAlternativeUnit,
        suggestedAlternativeTopicId: reconciled.suggestedAlternativeTopicId,
        suggestedAlternativeTopicLabel: reconciled.suggestedAlternativeTopicLabel,
        suggestedAlternativeCloId: reconciled.suggestedAlternativeCloId,
        suggestedAlternativeCloCode: reconciled.suggestedAlternativeCloCode,
      },
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'AI verification service temporarily unavailable.';
    const transient =
      message.includes('503') ||
      message.includes('429') ||
      message.includes('UNAVAILABLE') ||
      message.includes('ETIMEDOUT') ||
      message.includes('ECONNRESET') ||
      message.includes('fetch failed');
    return {
      available: false,
      transient,
      reason: `AI verification unavailable: ${message}`,
    };
  }
}

/**
 * In-memory idempotency guard keyed by persistent `jobId`.
 * Ensures duplicate server background verification jobs are never spawned concurrently
 * for the same Excel import job.
 */
const activeServerImportJobs = new Map<
  string,
  { startedAt: number; mode: 'start' | 'retry'; promise: Promise<void> }
>();

const JWT_TOKEN_REGEX = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function extractBearerIdToken(authHeader: unknown): string | null {
  if (typeof authHeader !== 'string') return null;
  const trimmed = authHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) return null;
  const token = trimmed.slice(7).trim();
  if (token.length < 32 || token.length > 8192) return null;
  if (!JWT_TOKEN_REGEX.test(token)) return null;
  return token;
}

function isValidSubjectPayload(raw: unknown, expectedSubjectId: string): raw is Subject {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Partial<Subject>;
  return (
    typeof s.id === 'string' &&
    s.id === expectedSubjectId &&
    typeof s.code === 'string' &&
    typeof s.name === 'string' &&
    typeof s.credits === 'number' &&
    Array.isArray(s.units) &&
    Array.isArray(s.clos)
  );
}

/**
 * Runs persistent server-side background verification for an Excel import job.
 * Operates completely independently of the faculty browser tab, updating each question
 * and `/importJobs/{jobId}` directly in Firestore via the Firestore REST API.
 */
async function runServerImportVerificationWorker(params: {
  job: ImportJobRecord;
  subject: Subject;
  idToken: string;
  retryFailedOnly: boolean;
}): Promise<void> {
  const { job, subject, idToken, retryFailedOnly } = params;
  const targetQuestionIds = Array.isArray(job.questionIds)
    ? job.questionIds.filter((id) => validateFirestoreDocId(id))
    : [];

  // Load existing subject questions for duplicate detection & current job question states
  const subjectQuestions = await queryQuestionsBySubject(subject.id, idToken, 300);
  const subjectQuestionsById = new Map<string, QuestionRecord>();
  for (const q of subjectQuestions) {
    subjectQuestionsById.set(q.id, q);
  }

  // Ensure every question belonging to this import job is loaded accurately from Firestore
  for (const qId of targetQuestionIds) {
    if (!subjectQuestionsById.has(qId)) {
      const fetched = await getFirestoreDoc<QuestionRecord>('questions', qId, idToken);
      if (fetched.ok) {
        subjectQuestionsById.set(qId, fetched.data);
      }
    }
  }

  const getJobQuestionsList = (): QuestionRecord[] =>
    targetQuestionIds
      .map((qId) => subjectQuestionsById.get(qId))
      .filter((q): q is QuestionRecord => Boolean(q));

  // Serialize job progress writes so concurrent workers never overwrite newer counts
  let jobPatchChain: Promise<void> = Promise.resolve();
  const persistJobProgress = (forceInProgress = false, isFinalPass = false): Promise<void> => {
    jobPatchChain = jobPatchChain.then(async () => {
      const now = new Date().toISOString();
      const computed = computeImportJobProgressFromQuestions(job, getJobQuestionsList());
      const effectiveStatus =
        forceInProgress && (computed.verificationPendingCount > 0 || computed.verificationInProgressCount > 0)
          ? 'in_progress'
          : computed.verificationStatus;

      const isTerminal =
        isFinalPass &&
        effectiveStatus !== 'pending' &&
        effectiveStatus !== 'in_progress';

      const fields: Record<string, unknown> = {
        verificationTotal: computed.verificationTotal,
        verificationCompletedCount: computed.verificationCompletedCount,
        verificationInProgressCount: computed.verificationInProgressCount,
        verificationPendingCount: computed.verificationPendingCount,
        verificationFailedCount: computed.verificationFailedCount,
        verificationStatus: effectiveStatus,
        summaryCounts: computed.summaryCounts,
        lastHeartbeatAt: now,
        updatedAt: now,
      };
      const fieldPaths = [
        'verificationTotal',
        'verificationCompletedCount',
        'verificationInProgressCount',
        'verificationPendingCount',
        'verificationFailedCount',
        'verificationStatus',
        'summaryCounts',
        'lastHeartbeatAt',
        'updatedAt',
      ];
      if (isTerminal) {
        fields.verificationCompletedAt = now;
        fieldPaths.push('verificationCompletedAt');
      }

      await patchFirestoreDoc('importJobs', job.id, fields, fieldPaths, idToken);
    });
    return jobPatchChain;
  };

  // Decide which questions need verification without re-verifying already valid results
  const queueIds: string[] = [];
  for (const qId of targetQuestionIds) {
    const q = subjectQuestionsById.get(qId);
    if (!q || q.archived) continue;
    const expectedHash = computeVerificationInputHash(
      {
        text: q.text,
        formattedHtml: q.formattedHtml,
        questionFormat: q.questionFormat,
        mcqOptions: q.mcqOptions,
        correctOption: q.correctOption,
        unitNumber: q.unitNumber,
        topicId: q.topicId,
        topicTitle: q.topicTitle,
        slo: q.slo,
        cloId: q.cloId,
        cloCode: q.cloCode,
        assessmentLevel: q.assessmentLevel,
        marks: q.marks,
      },
      subject
    );
    const displayed = getDisplayedVerificationStatus(q.verification);
    const sameHash = q.verification?.inputHash === expectedHash;

    if (retryFailedOnly) {
      if (
        displayed === 'verification_failed' ||
        displayed === 'verification_pending' ||
        displayed === 'not_yet_verified' ||
        displayed === 'not_fully_verified' ||
        !sameHash
      ) {
        queueIds.push(qId);
      }
    } else {
      const alreadyDoneForHash =
        sameHash &&
        displayed !== 'verification_pending' &&
        displayed !== 'verification_in_progress' &&
        displayed !== 'not_yet_verified' &&
        displayed !== 'not_fully_verified';
      if (!alreadyDoneForHash) {
        queueIds.push(qId);
      }
    }
  }

  if (queueIds.length === 0) {
    await persistJobProgress(false, true);
    return;
  }

  // Mark job as actively running before processing
  await persistJobProgress(true, false);

  const flatTopics: CurriculumTopicInput[] = subject.units.flatMap((u) =>
    u.topics.map((t) => ({
      id: t.id,
      unitNumber: u.unitNumber,
      sessionCode: t.sessionCode,
      title: t.title,
      slo: t.slo,
    }))
  );
  const subjectPayload: VerifyQuestionBody['subject'] = {
    code: subject.code,
    name: subject.name,
    programme: subject.programme,
    regulation: subject.regulation,
    credits: subject.credits,
    units: subject.units.map((u) => ({ unitNumber: u.unitNumber, title: u.title })),
    topics: flatTopics,
    clos: subject.clos.map((c) => ({
      id: c.id,
      code: c.code,
      statement: c.statement,
      cloLevel: c.cloLevel,
      depthOfAttainment: c.depthOfAttainment,
    })),
  };

  let cursor = 0;

  const verifyOneQuestion = async (qId: string): Promise<void> => {
    const q = subjectQuestionsById.get(qId);
    if (!q || q.archived) return;

    const inputHash = computeVerificationInputHash(
      {
        text: q.text,
        formattedHtml: q.formattedHtml,
        questionFormat: q.questionFormat,
        mcqOptions: q.mcqOptions,
        correctOption: q.correctOption,
        unitNumber: q.unitNumber,
        topicId: q.topicId,
        topicTitle: q.topicTitle,
        slo: q.slo,
        cloId: q.cloId,
        cloCode: q.cloCode,
        assessmentLevel: q.assessmentLevel,
        marks: q.marks,
      },
      subject
    );
    const vJobId = buildVerificationJobId(q.id, inputHash);
    const curriculumRef = buildVerificationCurriculumRef(
      {
        unitNumber: q.unitNumber,
        topicId: q.topicId,
        cloId: q.cloId,
        cloCode: q.cloCode,
        assessmentLevel: q.assessmentLevel,
      },
      subject
    );

    // 1. Mark question Verification in Progress in Firestore
    const inProgressVer = buildInProgressVerification({
      inputHash,
      jobId: vJobId,
      curriculumRef,
      priorVerification: q.verification,
      supersededByAction: 'reverified',
    });
    const startIso = new Date().toISOString();
    const updatedInProgress: QuestionRecord = {
      ...q,
      verification: inProgressVer,
      updatedAt: startIso,
    };
    subjectQuestionsById.set(q.id, updatedInProgress);
    await patchFirestoreDoc(
      'questions',
      q.id,
      { verification: inProgressVer, updatedAt: startIso },
      ['verification', 'updatedAt'],
      idToken
    );
    await persistJobProgress(true, false);

    // 2. Run Gemini alignment verification with transient retry backoff
    const candidates = selectDuplicateCandidates(
      q.text,
      q.id,
      Array.from(subjectQuestionsById.values())
    );
    const evalBody: VerifyQuestionBody = {
      question: {
        id: q.id,
        text: q.text,
        formattedHtml: q.formattedHtml,
        marks: q.marks,
        questionFormat: q.questionFormat,
        mcqOptions: q.questionFormat === 'mcq' ? q.mcqOptions : undefined,
        correctOption: q.questionFormat === 'mcq' ? q.correctOption ?? null : undefined,
        unitNumber: q.unitNumber,
        topicId: q.topicId,
        topicTitle: q.topicTitle,
        slo: q.slo,
        cloId: q.cloId,
        cloCode: q.cloCode,
        assessmentLevel: q.assessmentLevel,
      },
      subject: subjectPayload,
      candidateQuestions: candidates,
    };

    let outcome: QuestionEvalOutcome | null = null;
    const retryDelaysMs = [0, 900, 2200];
    for (let attempt = 0; attempt < retryDelaysMs.length; attempt++) {
      if (retryDelaysMs[attempt] > 0) {
        await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
      }
      outcome = await evaluateQuestionWithGemini(evalBody);
      if (outcome.available || !outcome.transient) {
        break;
      }
    }

    // 3. Persist final question verification result (never delete question on failure)
    let finalVerification: QuestionVerificationRecord;
    if (outcome && outcome.available) {
      const preservedDecision =
        q.verification?.inputHash === inputHash ? q.verification.facultyDecision ?? null : null;
      finalVerification = reconcileVerificationRecord({
        ...outcome.result,
        inputHash,
        jobId: vJobId,
        jobStatus: 'completed',
        curriculumRef,
        checkedAt: new Date().toISOString(),
        modelName: outcome.modelName,
        isAiAssessment: true,
        facultyDecision: preservedDecision,
        history: inProgressVer.history,
      });
    } else {
      finalVerification = buildUnavailableVerification(
        inputHash,
        outcome?.reason || 'Verification service did not respond. Please retry failed verification.',
        {
          jobId: vJobId,
          curriculumRef,
          history: inProgressVer.history,
        }
      );
    }

    const doneIso = new Date().toISOString();
    const updatedDone: QuestionRecord = {
      ...q,
      verification: finalVerification,
      updatedAt: doneIso,
    };
    subjectQuestionsById.set(q.id, updatedDone);
    await patchFirestoreDoc(
      'questions',
      q.id,
      { verification: finalVerification, updatedAt: doneIso },
      ['verification', 'updatedAt'],
      idToken
    );

    // 4. Persist live job progress snapshot
    await persistJobProgress(false, false);
  };

  const workerCount = Math.min(SERVER_VERIFICATION_CONCURRENCY, queueIds.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < queueIds.length) {
      const idx = cursor++;
      const qId = queueIds[idx];
      if (!qId) continue;
      try {
        await verifyOneQuestion(qId);
      } catch (err) {
        console.error(`Import job ${job.id} verification error on question ${qId}:`, err);
      }
    }
  });

  await Promise.all(workers);

  // Final authoritative status reconciliation pass
  await persistJobProgress(false, true);
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      aiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      model: MODEL_NAME,
    });
  });

  app.post('/api/verify-question', async (req, res) => {
    const outcome = await evaluateQuestionWithGemini(req.body as VerifyQuestionBody | undefined);
    if (!outcome.available) {
      if (outcome.httpStatus) {
        res.status(outcome.httpStatus).json({ available: false, reason: outcome.reason });
        return;
      }
      res.json({ available: false, reason: outcome.reason });
      return;
    }
    res.json({
      available: true,
      modelName: outcome.modelName,
      result: outcome.result,
    });
  });

  /**
   * Persistent server-side background verification trigger & retry endpoints for Excel Import Jobs.
   * Uses the authenticated caller's Firebase ID token to authorize against Firestore Security Rules
   * and continues running independently of the browser tab.
   */
  const handleImportJobVerificationRequest = async (
    req: express.Request,
    res: express.Response,
    retryFailedOnly: boolean
  ) => {
    const jobId = req.params.jobId;
    if (!validateFirestoreDocId(jobId)) {
      res.status(400).json({ ok: false, error: 'Invalid import job ID.' });
      return;
    }

    const idToken = extractBearerIdToken(req.headers.authorization);
    if (!idToken) {
      res.status(401).json({
        ok: false,
        error: 'Authentication required to trigger background import verification.',
      });
      return;
    }

    // Authorize against Firestore Rules by reading the ImportJob with the caller's token
    const jobResp = await getFirestoreDoc<ImportJobRecord>('importJobs', jobId, idToken);
    if (!jobResp.ok) {
      const status = jobResp.status === 401 || jobResp.status === 403 ? 403 : jobResp.status === 404 ? 404 : 502;
      res.status(status).json({ ok: false, error: jobResp.error });
      return;
    }
    const job = jobResp.data;

    // Deduplicate concurrent verification runs for the same import job
    if (activeServerImportJobs.has(jobId)) {
      res.status(202).json({
        ok: true,
        alreadyRunning: true,
        jobId,
        verificationStatus: 'in_progress',
      });
      return;
    }

    // Resolve official curriculum subject from Firestore first, falling back to validated request snapshot
    let subject: Subject | null = null;
    if (validateFirestoreDocId(job.subjectId)) {
      const subjectResp = await getFirestoreDoc<Subject>('subjects', job.subjectId, idToken);
      if (subjectResp.ok && subjectResp.data?.code && Array.isArray(subjectResp.data?.units)) {
        subject = subjectResp.data;
      }
    }
    if (!subject && isValidSubjectPayload((req.body as { subject?: unknown } | undefined)?.subject, job.subjectId)) {
      subject = (req.body as { subject: Subject }).subject;
    }
    if (!subject) {
      res.status(404).json({
        ok: false,
        error: 'Subject curriculum record could not be loaded for this import job.',
      });
      return;
    }

    const workerPromise = runServerImportVerificationWorker({
      job,
      subject,
      idToken,
      retryFailedOnly,
    })
      .catch((err) => {
        console.error(`Background import verification failed for job ${jobId}:`, err);
      })
      .finally(() => {
        activeServerImportJobs.delete(jobId);
      });

    activeServerImportJobs.set(jobId, {
      startedAt: Date.now(),
      mode: retryFailedOnly ? 'retry' : 'start',
      promise: workerPromise,
    });

    res.status(202).json({
      ok: true,
      started: true,
      jobId,
      verificationStatus: 'in_progress',
    });
  };

  app.post('/api/import-jobs/:jobId/start-verification', (req, res) => {
    void handleImportJobVerificationRequest(req, res, false);
  });

  app.post('/api/import-jobs/:jobId/retry-failed', (req, res) => {
    void handleImportJobVerificationRequest(req, res, true);
  });

  app.post('/api/verify-paper', async (req, res) => {
    const body = req.body as VerifyPaperBody | undefined;
    if (!body?.subject?.code || !Array.isArray(body.slots)) {
      res.status(400).json({ available: false, reason: 'Invalid paper review request.' });
      return;
    }

    const ai = createGeminiClient();
    if (!ai) {
      res.json({
        available: false,
        reason: 'AI paper review is unavailable because GEMINI_API_KEY is not configured.',
      });
      return;
    }

    try {
      const { response, modelUsed } = await generateWithResilience(ai, {
        contents: JSON.stringify(body, null, 2),
        config: {
          systemInstruction:
            'You are an academic quality advisor for a pharmacy sessional question paper. Provide a concise 2-3 sentence advisory synthesis highlighting overall syllabus balance, cognitive level spread, and any notable repetition or quality focus areas. Never invent missing curriculum rules or reject a paper outright.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              paperSynthesisNote: { type: Type.STRING },
            },
            required: ['paperSynthesisNote'],
          },
          temperature: 0.2,
        },
      });
      const parsed = JSON.parse(response.text || '{}') as { paperSynthesisNote?: string };
      res.json({
        available: true,
        modelName: modelUsed,
        paperSynthesisNote: parsed.paperSynthesisNote?.trim() || '',
      });
    } catch (err) {
      res.json({
        available: false,
        reason: err instanceof Error ? err.message : 'Unable to run AI paper synthesis.',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SRMCOP ExamSuite server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SRMCOP ExamSuite server:', err);
  process.exit(1);
});
