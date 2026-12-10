import { GoogleGenAI, Type } from '@google/genai';
import { getFirestoreRestConfig } from '../src/services/firestoreRest';
import {
  normalizeIndividualCheckStatus,
  reconcileVerificationRecord,
} from '../src/services/verificationStatus';
import type {
  IndividualCheckStatus,
  QuestionVerificationRecord,
  UnitNumber,
} from '../src/types/exam';

export const MODEL_NAME = 'gemini-4-hydrogen';
export const FALLBACK_MODEL_NAME = 'gemini-3.5-flash-lite';

export function createGeminiClient(): GoogleGenAI | null {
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

export function getHealthPayload(): {
  ok: true;
  aiConfigured: boolean;
  model: string;
  fallbackModel: string;
  firestoreConfigured: boolean;
  firestoreDatabaseId: string | null;
  runtime: 'vercel-serverless' | 'node-express';
} {
  const firestoreCfg = getFirestoreRestConfig();
  return {
    ok: true,
    aiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    model: MODEL_NAME,
    fallbackModel: FALLBACK_MODEL_NAME,
    firestoreConfigured: Boolean(firestoreCfg),
    firestoreDatabaseId: firestoreCfg?.databaseId ?? null,
    runtime: process.env.VERCEL ? 'vercel-serverless' : 'node-express',
  };
}

function classifyGeminiError(err: unknown): {
  reason: string;
  transient: boolean;
} {
  const rawMessage =
    err instanceof Error ? err.message : 'AI verification service temporarily unavailable.';
  const upper = rawMessage.toUpperCase();

  if (
    upper.includes('404') ||
    upper.includes('NOT_FOUND') ||
    upper.includes('IS NOT FOUND') ||
    upper.includes('NOT SUPPORTED FOR GENERATECONTENT')
  ) {
    return {
      transient: false,
      reason: `Configured Gemini model (${MODEL_NAME}) is unavailable for the active GEMINI_API_KEY: ${rawMessage}`,
    };
  }

  if (
    upper.includes('API_KEY_INVALID') ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('403') ||
    upper.includes('UNAUTHENTICATED')
  ) {
    return {
      transient: false,
      reason: `Gemini API authentication or permission error for GEMINI_API_KEY: ${rawMessage}`,
    };
  }

  const transient =
    upper.includes('503') ||
    upper.includes('429') ||
    upper.includes('UNAVAILABLE') ||
    upper.includes('RESOURCE_EXHAUSTED') ||
    upper.includes('ETIMEDOUT') ||
    upper.includes('ECONNRESET') ||
    upper.includes('FETCH FAILED');

  return {
    transient,
    reason: `AI verification unavailable: ${rawMessage}`,
  };
}

export async function generateWithResilience(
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

export interface CurriculumTopicInput {
  id: string;
  unitNumber: number;
  sessionCode?: string;
  title: string;
  slo?: string;
}

export interface CurriculumCloInput {
  id: string;
  code: string;
  statement: string;
  cloLevel?: string;
  depthOfAttainment?: string;
}

export interface CandidateQuestionInput {
  id: string;
  text: string;
  unitNumber: number;
  marks: number;
}

export interface VerifyQuestionBody {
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

export interface VerifyPaperBody {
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
      description:
        'Empty string if aligned, or one of L1, L2, L3 if a different cognitive level fits better.',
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
      description:
        '0 if current unit is fine; otherwise a valid unitNumber (1-5) present in official units.',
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

function normalizeSloStatus(raw: unknown, hasOfficialSlo: boolean): IndividualCheckStatus {
  if (!hasOfficialSlo) return 'not_configured';
  return normalizeIndividualCheckStatus(raw, 'not_yet_verified');
}

export type QuestionEvalOutcome =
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
 * Shared Smart Question Alignment evaluation engine used by `/api/verify-question`
 * and the durable Excel Import verification worker across Express and Vercel.
 */
export async function evaluateQuestionWithGemini(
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
      if (
        !validOptionKeys.includes(body.question.correctOption as (typeof validOptionKeys)[number])
      ) {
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
    const classified = classifyGeminiError(err);
    return {
      available: false,
      transient: classified.transient,
      reason: classified.reason,
    };
  }
}

export type PaperEvalOutcome =
  | {
      available: true;
      modelName: string;
      paperSynthesisNote: string;
    }
  | {
      available: false;
      httpStatus?: number;
      reason: string;
    };

export async function evaluatePaperWithGemini(
  body: VerifyPaperBody | undefined
): Promise<PaperEvalOutcome> {
  if (!body?.subject?.code || !Array.isArray(body.slots)) {
    return { available: false, httpStatus: 400, reason: 'Invalid paper review request.' };
  }

  const ai = createGeminiClient();
  if (!ai) {
    return {
      available: false,
      reason: 'AI paper review is unavailable because GEMINI_API_KEY is not configured.',
    };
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
    return {
      available: true,
      modelName: modelUsed,
      paperSynthesisNote: parsed.paperSynthesisNote?.trim() || '',
    };
  } catch (err) {
    const classified = classifyGeminiError(err);
    return {
      available: false,
      reason: classified.reason,
    };
  }
}
