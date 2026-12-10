import { extractSessionCode, formatSessionDisplay } from '../rules/pci2026';
import type { QuestionRecord, Subject, SyllabusTopic, SyllabusUnit, UnitNumber } from '../types/exam';

export type QuestionSecondarySort = 'locf' | 'newest' | 'level' | 'clo';

export interface OrderedLocfSession {
  key: string;
  topic: SyllabusTopic;
  sessionCode: string;
  sessionNumber: number | null;
  /** Exact official LOCF syllabus wording (without duplicating session code prefix) */
  content: string;
  /** Exact official LOCF display heading (e.g., "S1: ...") */
  fullLabel: string;
  curriculumIndex: number;
}

export interface UnitSessionQuestionGroup {
  key: string;
  isUnmapped: boolean;
  sessionCode: string;
  sessionNumber: number | null;
  /** Exact LOCF syllabus content wording, or "Unmapped Syllabus Content" for unmapped items */
  headingTitle: string;
  /** Exact full LOCF label if mapped */
  fullLabel: string;
  subtopics: string[];
  topicId: string | null;
  questions: QuestionRecord[];
}

export interface UnitTabMeta {
  unitNumber: UnitNumber;
  title: string;
  hours?: number;
  sessions: OrderedLocfSession[];
}

const DEFAULT_UNITS: readonly UnitNumber[] = [1, 2, 3, 4, 5];

/**
 * Extracts the canonical session identifier (e.g. "S1", "S10", "S12") from a SyllabusTopic
 * or raw text string, supporting multi-digit session codes cleanly without altering wording.
 */
export function extractNormalizedSessionCode(
  topicOrTitle: Pick<SyllabusTopic, 'sessionCode' | 'title'> | string | null | undefined
): string {
  if (!topicOrTitle) return '';
  const fromExisting = extractSessionCode(topicOrTitle);
  if (fromExisting) return fromExisting.toUpperCase();

  const raw =
    typeof topicOrTitle === 'string'
      ? topicOrTitle.trim()
      : (topicOrTitle.sessionCode?.trim() || topicOrTitle.title?.trim() || '');

  if (!raw) return '';

  const directMatch = raw.match(/^(?:S|Session\s*)0*(\d{1,3})(?:\s*[:–—-]|$|\s)/i);
  if (directMatch) {
    return `S${parseInt(directMatch[1], 10)}`;
  }

  return '';
}

/**
 * Parses a natural numeric session index for numerical ordering (e.g., S1 -> 1, S9 -> 9, S10 -> 10).
 * Ensures S10 always sorts after S9 rather than lexicographically after S1.
 */
export function parseSessionNumber(
  sessionCodeOrTitle: Pick<SyllabusTopic, 'sessionCode' | 'title'> | string | null | undefined
): number | null {
  if (!sessionCodeOrTitle) return null;

  const raw =
    typeof sessionCodeOrTitle === 'string'
      ? sessionCodeOrTitle.trim()
      : (sessionCodeOrTitle.sessionCode?.trim() || sessionCodeOrTitle.title?.trim() || '');

  if (!raw) return null;

  const sMatch = raw.match(/^(?:S|Session\s*)0*(\d{1,3})(?:\b|[:–—-])/i);
  if (sMatch) {
    const parsed = parseInt(sMatch[1], 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  return null;
}

/**
 * Natural numeric comparator for session identifiers (S1 < S2 < ... < S9 < S10 < S11).
 */
export function compareSessionOrder(
  a: { sessionNumber: number | null; sessionCode: string; curriculumIndex: number },
  b: { sessionNumber: number | null; sessionCode: string; curriculumIndex: number }
): number {
  if (a.sessionNumber !== null && b.sessionNumber !== null) {
    if (a.sessionNumber !== b.sessionNumber) {
      return a.sessionNumber - b.sessionNumber;
    }
    return a.curriculumIndex - b.curriculumIndex;
  }
  if (a.sessionNumber !== null && b.sessionNumber === null) return -1;
  if (a.sessionNumber === null && b.sessionNumber !== null) return 1;
  return a.curriculumIndex - b.curriculumIndex;
}

/**
 * Dynamically retrieves the actual syllabus sessions for the given subject and unit
 * from the loaded LOCF curriculum data, sorted strictly in natural numerical order (S1..S10..Sn).
 * Never renames, paraphrases, combines, or invents session headings.
 */
export function getOrderedUnitSessions(
  subject: Subject | null | undefined,
  unitNumber: UnitNumber
): OrderedLocfSession[] {
  if (!subject) return [];
  const unitObj = subject.units.find((u) => u.unitNumber === unitNumber);
  if (!unitObj || !Array.isArray(unitObj.topics) || unitObj.topics.length === 0) {
    return [];
  }

  const mapped: OrderedLocfSession[] = unitObj.topics.map((topic, index) => {
    const formatted = formatSessionDisplay(topic);
    const sessionCode = formatted.sessionCode || extractNormalizedSessionCode(topic);
    const sessionNumber = parseSessionNumber(sessionCode || topic.title);

    return {
      key: topic.id || `${unitNumber}::${sessionCode || 'topic'}::${index}`,
      topic,
      sessionCode,
      sessionNumber,
      content: formatted.content,
      fullLabel: formatted.fullLabel,
      curriculumIndex: index,
    };
  });

  return mapped.sort(compareSessionOrder);
}

/**
 * Dynamically determines the ordered Unit tabs for a subject from its loaded curriculum
 * configuration and any saved questions for that section.
 * For standard 5-unit subjects, yields Units I–V in order. For subjects with custom unit
 * structures, uses the actual curriculum configuration without assuming identical structures.
 */
export function getOrderedSubjectUnits(
  subject: Subject | null | undefined,
  sectionQuestions: QuestionRecord[] = []
): UnitTabMeta[] {
  const unitByNum = new Map<UnitNumber, SyllabusUnit>();
  if (subject && Array.isArray(subject.units)) {
    for (const u of subject.units) {
      if (u && u.unitNumber >= 1 && u.unitNumber <= 5) {
        unitByNum.set(u.unitNumber, u);
      }
    }
  }

  const unitNumsSet = new Set<UnitNumber>();
  if (unitByNum.size > 0) {
    for (const num of unitByNum.keys()) {
      unitNumsSet.add(num);
    }
  } else {
    for (const num of DEFAULT_UNITS) {
      unitNumsSet.add(num);
    }
  }

  // Ensure any saved question's unit is always accessible via its own Unit tab
  for (const q of sectionQuestions) {
    if (q.unitNumber >= 1 && q.unitNumber <= 5) {
      unitNumsSet.add(q.unitNumber);
    }
  }

  const sortedNums = Array.from(unitNumsSet).sort((a, b) => a - b);

  return sortedNums.map((unitNumber) => {
    const unitObj = unitByNum.get(unitNumber);
    return {
      unitNumber,
      title: unitObj?.title ?? '',
      hours: unitObj?.hours,
      sessions: getOrderedUnitSessions(subject, unitNumber),
    };
  });
}

function normalizeExactText(raw: string | null | undefined): string {
  return (raw || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Matches a saved QuestionRecord strictly to its official LOCF syllabus session in the selected Unit.
 * Returns null if the question has missing or unmapped session information — never guesses or
 * auto-assigns an unmapped question to a session.
 */
export function matchQuestionToUnitSession(
  question: QuestionRecord,
  orderedSessions: OrderedLocfSession[]
): OrderedLocfSession | null {
  if (orderedSessions.length === 0) return null;

  // 1. Exact saved topicId match
  if (question.topicId) {
    const byId = orderedSessions.find((s) => s.topic.id === question.topicId);
    if (byId) return byId;
  }

  // 2. Exact saved sessionCode match (normalized e.g. "S10" === "S10")
  const qSessionCode = extractNormalizedSessionCode(
    question.sessionCode || question.topicTitle
  );
  if (qSessionCode) {
    const byCode = orderedSessions.find(
      (s) => s.sessionCode && s.sessionCode.toUpperCase() === qSessionCode.toUpperCase()
    );
    if (byCode) return byCode;
  }

  // 3. Exact official LOCF title / fullLabel / content match (handles re-imported curriculum IDs)
  const qTitleNorm = normalizeExactText(question.topicTitle);
  if (qTitleNorm) {
    const byTitle = orderedSessions.find(
      (s) =>
        normalizeExactText(s.fullLabel) === qTitleNorm ||
        normalizeExactText(s.topic.title) === qTitleNorm ||
        (s.content && normalizeExactText(s.content) === qTitleNorm)
    );
    if (byTitle) return byTitle;
  }

  return null;
}

/**
 * Consistent secondary ordering for questions mapped to the same LOCF session.
 */
export function compareQuestionsWithinSession(
  a: QuestionRecord,
  b: QuestionRecord,
  secondarySort: QuestionSecondarySort = 'locf'
): number {
  const byCreatedThenId = () => {
    const ca = a.createdAt || a.updatedAt || '';
    const cb = b.createdAt || b.updatedAt || '';
    const cmp = ca.localeCompare(cb);
    if (cmp !== 0) return cmp;
    return a.id.localeCompare(b.id);
  };

  switch (secondarySort) {
    case 'newest': {
      const cmp = (b.updatedAt || b.createdAt || '').localeCompare(
        a.updatedAt || a.createdAt || ''
      );
      return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
    }
    case 'level': {
      const cmp = a.assessmentLevel.localeCompare(b.assessmentLevel);
      return cmp !== 0 ? cmp : byCreatedThenId();
    }
    case 'clo': {
      const cmp = (a.cloCode || 'ZZZ').localeCompare(b.cloCode || 'ZZZ');
      return cmp !== 0 ? cmp : byCreatedThenId();
    }
    case 'locf':
    default:
      return byCreatedThenId();
  }
}

/**
 * Groups the selected Unit's filtered questions strictly according to the official PCI 2026 LOCF
 * syllabus session sequence (S1, S2, ..., S9, S10, ...), with missing/unmapped questions placed
 * at the end under "Unmapped Syllabus Content".
 *
 * - Empty LOCF sessions are omitted by default (keeps the list focused and responsive to filters).
 * - Never mutates input question records, IDs, or mappings.
 */
export function groupUnitQuestionsByLocfSession(params: {
  subject: Subject | null | undefined;
  unitNumber: UnitNumber;
  questions: QuestionRecord[];
  secondarySort?: QuestionSecondarySort;
  includeEmptySessions?: boolean;
}): UnitSessionQuestionGroup[] {
  const {
    subject,
    unitNumber,
    questions,
    secondarySort = 'locf',
    includeEmptySessions = false,
  } = params;

  const orderedSessions = getOrderedUnitSessions(subject, unitNumber);
  const buckets = new Map<string, QuestionRecord[]>();
  for (const session of orderedSessions) {
    buckets.set(session.key, []);
  }
  const unmappedQuestions: QuestionRecord[] = [];

  for (const q of questions) {
    const matched = matchQuestionToUnitSession(q, orderedSessions);
    if (matched) {
      buckets.get(matched.key)!.push(q);
    } else {
      unmappedQuestions.push(q);
    }
  }

  const groups: UnitSessionQuestionGroup[] = [];

  for (const session of orderedSessions) {
    const list = buckets.get(session.key) ?? [];
    if (list.length === 0 && !includeEmptySessions) continue;

    const sortedList = [...list].sort((a, b) =>
      compareQuestionsWithinSession(a, b, secondarySort)
    );

    groups.push({
      key: session.key,
      isUnmapped: false,
      sessionCode: session.sessionCode,
      sessionNumber: session.sessionNumber,
      headingTitle: session.content || session.fullLabel,
      fullLabel: session.fullLabel,
      subtopics: session.topic.subtopics ?? [],
      topicId: session.topic.id,
      questions: sortedList,
    });
  }

  if (unmappedQuestions.length > 0) {
    const sortedUnmapped = [...unmappedQuestions].sort((a, b) =>
      compareQuestionsWithinSession(a, b, secondarySort)
    );
    groups.push({
      key: `unmapped::unit_${unitNumber}`,
      isUnmapped: true,
      sessionCode: '',
      sessionNumber: null,
      headingTitle: 'Unmapped Syllabus Content',
      fullLabel: 'Unmapped Syllabus Content',
      subtopics: [],
      topicId: null,
      questions: sortedUnmapped,
    });
  }

  return groups;
}
