import type {
  AcademicYearRecord,
  AcademicYearStatus,
  AllocationDraft,
  CurriculumBatch,
  DraftPaper,
  Subject,
  SubjectActivation,
  SubjectAllocation,
  SubmittedPaper,
} from '../types/exam';

export interface ParsedAcademicYear {
  /** Cleaned display label entered by Admin (e.g., "2026-2027" or "2026–27") */
  displayName: string;
  /** Canonical four-digit span key (e.g., "2026-2027") used for deduplication and matching */
  canonicalKey: string;
  /** Deterministic Firestore document ID (e.g., "ay_2026_2027") */
  docId: string;
  startYear: number;
  endYear: number;
}

export interface AcademicYearValidationResult {
  valid: boolean;
  error?: string;
  parsed?: ParsedAcademicYear;
}

export interface AcademicYearOptionItem {
  /** Value used by dropdowns (preserves existing historical string or registered display name) */
  value: string;
  /** Display label */
  label: string;
  canonicalKey: string;
  status: AcademicYearStatus;
  isCurrent: boolean;
  isRegistered: boolean;
  startYear: number;
  endYear: number;
  startDate?: string | null;
  endDate?: string | null;
  record?: AcademicYearRecord;
}

export interface AcademicYearDependencySummary {
  curriculumBatches: number;
  subjects: number;
  subjectActivations: number;
  allocations: number;
  allocationDrafts: number;
  drafts: number;
  submissions: number;
  total: number;
}

const REGULATION_PATTERN = /\b(pci|reg|regulation|cbcs|aicte|ugc|r-\d+|r\d{2,4})\b/i;
const ACADEMIC_YEAR_SPAN_PATTERN = /^(\d{4})\s*[-–—/]\s*(\d{2}|\d{4})$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses an Academic Year string such as "2026-2027", "2026–27", "2026-27", or "2026/27".
 * Strictly rejects Regulation strings (e.g., "PCI 2017", "PCI 2026") and bare single years.
 */
export function parseAcademicYearInput(raw: string): ParsedAcademicYear | null {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^AY\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || cleaned.length > 32) return null;
  if (REGULATION_PATTERN.test(cleaned)) return null;

  const match = ACADEMIC_YEAR_SPAN_PATTERN.exec(cleaned);
  if (!match) return null;

  const startYear = Number(match[1]);
  const rawEnd = match[2];
  const endYear =
    rawEnd.length === 2
      ? Math.floor(startYear / 100) * 100 + Number(rawEnd) + (Number(rawEnd) < startYear % 100 ? 100 : 0)
      : Number(rawEnd);

  if (!Number.isInteger(startYear) || !Number.isInteger(endYear)) return null;
  if (startYear < 2000 || startYear > 2100) return null;
  if (endYear !== startYear + 1) return null;

  const canonicalKey = `${startYear}-${endYear}`;
  const docId = `ay_${startYear}_${endYear}`;
  // Normalize spaces around dash while preserving the admin's chosen dash & 2/4-digit style
  const dashChar = cleaned.includes('–') ? '–' : '-';
  const displayName = `${startYear}${dashChar}${rawEnd}`;

  return {
    displayName,
    canonicalKey,
    docId,
    startYear,
    endYear,
  };
}

/**
 * Returns true if the input string appears to be a Regulation (e.g., "PCI 2017", "PCI 2026")
 * rather than an Academic Year span.
 */
export function looksLikeRegulationNotAcademicYear(raw: string): boolean {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return false;
  if (REGULATION_PATTERN.test(cleaned)) return true;
  if (/^\d{4}$/.test(cleaned)) return true;
  return false;
}

/**
 * Returns canonical key ("YYYY-YYYY") when parseable, or normalized lowercase string otherwise.
 * Used for compatible matching across historical records without mutating stored strings.
 */
export function normalizeAcademicYearKey(raw: string | undefined | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const parsed = parseAcademicYearInput(trimmed);
  if (parsed) return parsed.canonicalKey;
  return trimmed.toLowerCase();
}

/**
 * Compatible equality check between two Academic Year strings (e.g., "2026-2027" matches "2026–27").
 */
export function academicYearMatches(
  a: string | undefined | null,
  b: string | undefined | null
): boolean {
  const keyA = normalizeAcademicYearKey(a);
  const keyB = normalizeAcademicYearKey(b);
  if (!keyA || !keyB) return false;
  return keyA === keyB;
}

/**
 * Validates an Academic Year form draft before persisting to Firestore.
 * Enforces:
 * - Valid consecutive academic year span (rejects PCI regulations / single years / invalid spans)
 * - No duplicates against registered records (including equivalent dash/year formats)
 * - Valid optional start/end ISO dates with startDate <= endDate
 */
export function validateAcademicYearDraft(
  input: {
    name: string;
    startDate?: string | null;
    endDate?: string | null;
    status: AcademicYearStatus;
    isCurrent: boolean;
  },
  existingRecords: AcademicYearRecord[],
  editingId?: string | null
): AcademicYearValidationResult {
  const rawName = String(input.name || '').trim();
  if (!rawName) {
    return { valid: false, error: 'Academic Year name is required (for example, 2026-2027 or 2026–27).' };
  }

  if (looksLikeRegulationNotAcademicYear(rawName)) {
    return {
      valid: false,
      error: `"${rawName}" looks like a Regulation or single year. Enter an Academic Year span such as 2026-2027 or 2026–27 (Regulation is managed separately).`,
    };
  }

  const parsed = parseAcademicYearInput(rawName);
  if (!parsed) {
    return {
      valid: false,
      error: 'Enter a valid consecutive Academic Year span such as 2026-2027 or 2026–27 (end year must immediately follow start year).',
    };
  }

  const duplicate = existingRecords.find(
    (rec) =>
      rec.id !== editingId &&
      (rec.id === parsed.docId ||
        rec.canonicalKey === parsed.canonicalKey ||
        academicYearMatches(rec.name, parsed.displayName))
  );
  if (duplicate) {
    return {
      valid: false,
      error: `Academic Year "${duplicate.name}" already exists in the central registry. Duplicate academic year records are not allowed.`,
    };
  }

  const startDate = input.startDate?.trim() || null;
  const endDate = input.endDate?.trim() || null;

  if (startDate && !ISO_DATE_PATTERN.test(startDate)) {
    return { valid: false, error: 'Start date must be a valid YYYY-MM-DD date.' };
  }
  if (endDate && !ISO_DATE_PATTERN.test(endDate)) {
    return { valid: false, error: 'End date must be a valid YYYY-MM-DD date.' };
  }
  if (startDate && endDate && startDate > endDate) {
    return { valid: false, error: 'End date must be on or after the start date.' };
  }

  if (input.isCurrent && input.status !== 'active') {
    return {
      valid: false,
      error: 'An inactive Academic Year cannot be marked as the Currently Active Academic Year.',
    };
  }

  return { valid: true, parsed };
}

/**
 * Builds a complete, Firestore-compliant AcademicYearRecord from validated input.
 */
export function buildAcademicYearRecord(params: {
  name: string;
  startDate?: string | null;
  endDate?: string | null;
  status: AcademicYearStatus;
  isCurrent: boolean;
  actor: string;
  existing?: AcademicYearRecord | null;
}): AcademicYearRecord {
  const parsed = parseAcademicYearInput(params.name);
  if (!parsed) {
    throw new Error(`Invalid Academic Year format: "${params.name}"`);
  }
  const now = new Date().toISOString();
  const actor = (params.actor || 'Admin').trim().slice(0, 160) || 'Admin';
  const startDate = params.startDate?.trim() ? params.startDate.trim().slice(0, 32) : null;
  const endDate = params.endDate?.trim() ? params.endDate.trim().slice(0, 32) : null;

  return {
    id: params.existing?.id || parsed.docId,
    name: parsed.displayName.slice(0, 32),
    canonicalKey: parsed.canonicalKey,
    startYear: parsed.startYear,
    endYear: parsed.endYear,
    startDate,
    endDate,
    status: params.status,
    isCurrent: params.status === 'active' ? Boolean(params.isCurrent) : false,
    createdBy: (params.existing?.createdBy || actor).slice(0, 160),
    createdAt: params.existing?.createdAt || now,
    updatedBy: actor,
    updatedAt: now,
  };
}

/**
 * Sanitizes an AcademicYearRecord strictly to the blueprint-defined keys and length limits
 * so Firestore security rules always accept valid Admin writes cleanly.
 */
export function sanitizeAcademicYearForFirestore(record: AcademicYearRecord): AcademicYearRecord {
  const parsed = parseAcademicYearInput(record.name) || parseAcademicYearInput(record.canonicalKey);
  const startYear = parsed?.startYear ?? record.startYear;
  const endYear = parsed?.endYear ?? record.endYear;
  const canonicalKey = parsed?.canonicalKey ?? record.canonicalKey ?? `${startYear}-${endYear}`;
  const id = (record.id || parsed?.docId || `ay_${startYear}_${endYear}`).trim().slice(0, 64);
  const now = new Date().toISOString();

  return {
    id,
    name: String(record.name || canonicalKey).trim().slice(0, 32),
    canonicalKey: String(canonicalKey).trim().slice(0, 32),
    startYear: Number(startYear),
    endYear: Number(endYear),
    startDate: record.startDate ? String(record.startDate).trim().slice(0, 32) : null,
    endDate: record.endDate ? String(record.endDate).trim().slice(0, 32) : null,
    status: record.status === 'inactive' ? 'inactive' : 'active',
    isCurrent: record.status === 'active' ? Boolean(record.isCurrent) : false,
    createdBy: String(record.createdBy || 'Admin').trim().slice(0, 160) || 'Admin',
    createdAt: String(record.createdAt || now).trim().slice(0, 64),
    updatedBy: String(record.updatedBy || 'Admin').trim().slice(0, 160) || 'Admin',
    updatedAt: String(record.updatedAt || now).trim().slice(0, 64),
  };
}

/**
 * Sorts Academic Year records newest-first by startYear, then by canonicalKey descending.
 */
export function sortAcademicYearsNewestFirst<
  T extends { startYear?: number; canonicalKey?: string; value?: string; name?: string }
>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const syA = a.startYear ?? parseAcademicYearInput(a.canonicalKey || a.value || a.name || '')?.startYear ?? 0;
    const syB = b.startYear ?? parseAcademicYearInput(b.canonicalKey || b.value || b.name || '')?.startYear ?? 0;
    if (syB !== syA) return syB - syA;
    const kA = a.canonicalKey || a.value || a.name || '';
    const kB = b.canonicalKey || b.value || b.name || '';
    return kB.localeCompare(kA);
  });
}

/**
 * Merges centrally registered Academic Years with any existing historical academic year strings
 * found across institutional records, deduplicating by canonical key WITHOUT mutating
 * historical documents.
 *
 * Regulation values (e.g., "PCI 2017", "PCI 2026") are filtered out so dimensions never mix.
 */
export function resolveAcademicYearOptions(params: {
  registry?: AcademicYearRecord[];
  extraValues?: Array<string | undefined | null>;
  includeInactive?: boolean;
  preserveValue?: string | null;
  fallbackDefault?: string | null;
}): AcademicYearOptionItem[] {
  const {
    registry = [],
    extraValues = [],
    includeInactive = true,
    preserveValue = null,
    fallbackDefault = null,
  } = params;

  const byCanonical = new Map<string, AcademicYearOptionItem>();

  // 1. Central authoritative registry entries take precedence
  for (const rec of registry) {
    if (!rec?.name?.trim()) continue;
    const key = normalizeAcademicYearKey(rec.canonicalKey || rec.name);
    if (!key) continue;
    const isPreserved = preserveValue ? academicYearMatches(rec.name, preserveValue) : false;
    if (!includeInactive && rec.status !== 'active' && !isPreserved) continue;

    byCanonical.set(key, {
      value: rec.name.trim(),
      label: rec.name.trim(),
      canonicalKey: rec.canonicalKey || key,
      status: rec.status,
      isCurrent: rec.status === 'active' && Boolean(rec.isCurrent),
      isRegistered: true,
      startYear: rec.startYear,
      endYear: rec.endYear,
      startDate: rec.startDate ?? null,
      endDate: rec.endDate ?? null,
      record: rec,
    });
  }

  // 2. Include existing/legacy academic year strings from historical records compatibly
  const legacyCandidates = [...extraValues];
  if (preserveValue?.trim()) legacyCandidates.push(preserveValue.trim());
  if (byCanonical.size === 0 && fallbackDefault?.trim()) {
    legacyCandidates.push(fallbackDefault.trim());
  }

  for (const raw of legacyCandidates) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    if (looksLikeRegulationNotAcademicYear(trimmed)) continue;
    const parsed = parseAcademicYearInput(trimmed);
    const key = parsed ? parsed.canonicalKey : trimmed.toLowerCase();
    if (byCanonical.has(key)) continue;

    // If this canonical key exists in the registry as inactive and includeInactive=false, respect inactive status unless explicitly preserved
    const matchingRegistryRec = registry.find(
      (r) => normalizeAcademicYearKey(r.canonicalKey || r.name) === key
    );
    if (matchingRegistryRec && !includeInactive && matchingRegistryRec.status !== 'active') {
      if (!preserveValue || !academicYearMatches(trimmed, preserveValue)) {
        continue;
      }
    }

    byCanonical.set(key, {
      value: trimmed,
      label: trimmed,
      canonicalKey: key,
      status: 'active',
      isCurrent: false,
      isRegistered: false,
      startYear: parsed?.startYear ?? 0,
      endYear: parsed?.endYear ?? 0,
      startDate: null,
      endDate: null,
    });
  }

  const sorted = sortAcademicYearsNewestFirst(Array.from(byCanonical.values()));

  // If no explicit isCurrent is marked yet, identify fallbackDefault (if active) for display clarity
  const hasExplicitCurrent = sorted.some((item) => item.isCurrent);
  if (!hasExplicitCurrent && fallbackDefault?.trim()) {
    const fallbackMatch = sorted.find(
      (item) => item.status === 'active' && academicYearMatches(item.value, fallbackDefault)
    );
    if (fallbackMatch) {
      fallbackMatch.isCurrent = true;
    }
  }

  return sorted;
}

/**
 * Convenience helper returning plain dropdown string values from the central registry
 * merged compatibly with historical values.
 */
export function resolveAcademicYearValueList(params: {
  registry?: AcademicYearRecord[];
  extraValues?: Array<string | undefined | null>;
  includeInactive?: boolean;
  preserveValue?: string | null;
  fallbackDefault?: string | null;
}): string[] {
  return resolveAcademicYearOptions(params).map((opt) => opt.value);
}

/**
 * Resolves the currently active Academic Year display value from the central registry,
 * falling back cleanly to settings.defaultAcademicYear or the newest active option.
 */
export function resolveCurrentAcademicYear(
  registry: AcademicYearRecord[] | undefined,
  fallbackDefault?: string | null
): string {
  const list = registry ?? [];
  const explicitCurrent = list.find((r) => r.status === 'active' && r.isCurrent);
  if (explicitCurrent?.name?.trim()) return explicitCurrent.name.trim();

  const activeSorted = sortAcademicYearsNewestFirst(list.filter((r) => r.status === 'active'));
  if (fallbackDefault?.trim()) {
    const matchFallback = activeSorted.find((r) => academicYearMatches(r.name, fallbackDefault));
    if (matchFallback) return matchFallback.name.trim();
  }
  if (activeSorted.length > 0) return activeSorted[0].name.trim();

  return (fallbackDefault || '').trim();
}

/**
 * Counts dependent examination & curriculum activity referencing an Academic Year
 * (compatibly matching "2026-2027" vs "2026–27") so Admin receives an explicit
 * confirmation prompt before deactivating an Academic Year with active/historical records.
 */
export function countAcademicYearDependencies(
  academicYearName: string,
  data: {
    batches?: CurriculumBatch[];
    subjects?: Subject[];
    subjectActivations?: SubjectActivation[];
    allocations?: SubjectAllocation[];
    allocationDrafts?: AllocationDraft[];
    drafts?: DraftPaper[];
    submissions?: SubmittedPaper[];
  }
): AcademicYearDependencySummary {
  const curriculumBatches = (data.batches ?? []).filter((b) =>
    academicYearMatches(b.academicYear, academicYearName)
  ).length;
  const subjects = (data.subjects ?? []).filter((s) =>
    academicYearMatches(s.academicYear, academicYearName)
  ).length;
  const subjectActivations = (data.subjectActivations ?? []).filter((a) =>
    academicYearMatches(a.academicYear, academicYearName)
  ).length;
  const allocations = (data.allocations ?? []).filter((a) =>
    academicYearMatches(a.academicYear, academicYearName)
  ).length;
  const allocationDrafts = (data.allocationDrafts ?? []).filter((d) =>
    academicYearMatches(d.academicYear, academicYearName)
  ).length;
  const drafts = (data.drafts ?? []).filter((d) =>
    academicYearMatches(d.academicYear, academicYearName)
  ).length;
  const submissions = (data.submissions ?? []).filter((s) =>
    academicYearMatches(s.academicYear, academicYearName)
  ).length;

  return {
    curriculumBatches,
    subjects,
    subjectActivations,
    allocations,
    allocationDrafts,
    drafts,
    submissions,
    total:
      curriculumBatches +
      subjects +
      subjectActivations +
      allocations +
      allocationDrafts +
      drafts +
      submissions,
  };
}
