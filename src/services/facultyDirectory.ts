import type { FacultyProfile } from '../types/exam';

export interface DesignationRankInfo {
  /** Exact trimmed designation value from Faculty Master (never auto-modified in storage) */
  originalDesignation: string;
  /** Numeric seniority rank (lower = higher seniority; 999 = unrecognized / pending review) */
  rank: number;
  /** Institutional tier label */
  tierLabel: string;
  /** Whether the designation is covered by the configured institutional hierarchy */
  recognized: boolean;
  /** Flagged for administrator review when blank or outside configured hierarchy */
  needsAdminReview: boolean;
  /** Human-readable explanation when flagged for review */
  reviewReason: string | null;
}

export interface RankedFacultyEntry {
  profile: FacultyProfile;
  designationInfo: DesignationRankInfo;
}

export interface FacultyDepartmentGroup {
  /** Normalized case-insensitive grouping key */
  departmentKey: string;
  /** Display heading preserved from actual Faculty Master records */
  departmentName: string;
  /** True when records had no Department value */
  isUnassignedDepartment: boolean;
  /** Faculty members in this department ordered by designation rank, then alphabetically by name */
  members: RankedFacultyEntry[];
  /** Number of members in this department with unrecognised or missing designations */
  reviewFlagCount: number;
}

export interface OrganizedFacultyDirectory {
  groups: FacultyDepartmentGroup[];
  totalFacultyCount: number;
  departmentCount: number;
  unrecognizedDesignations: {
    designation: string;
    count: number;
    facultyNames: string[];
  }[];
  totalReviewFlagCount: number;
}

const UNASSIGNED_DEPT_KEY = '__unassigned_department__';
const UNASSIGNED_DEPT_LABEL = 'Unassigned Department';

/**
 * Normalizes a faculty name purely for deterministic alphabetical comparison
 * (collapses stray double dots or double spaces without altering stored data).
 */
export function normalizeFacultyNameForSort(name: string | null | undefined): string {
  return (name || '')
    .trim()
    .replace(/\.+/g, '.')
    .replace(/\s+/g, ' ');
}

function normalizeDesignationForMatch(raw: string | null | undefined): string {
  return (raw || '')
    .trim()
    .replace(/[–—]/g, '-')
    .replace(/\s*-\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Classifies an actual Faculty Master designation against the institutional seniority hierarchy.
 *
 * Hierarchy (lower rank = higher seniority):
 * 1. Dean / Head of Institution (100–129)
 * 2. Professor (200–249)
 * 3. Associate Professor (300–349)
 * 4. Assistant Professor (400–449)
 * 5. Other recognised faculty designations (500–559)
 * 6. Unrecognised / missing designations (999) — placed last and flagged for Admin review
 *
 * Strictly preserves original designation & grade text and never treats standalone
 * Grade I / Grade II labels as interchangeable with academic designations.
 */
export function classifyFacultyDesignation(
  rawDesignation: string | null | undefined
): DesignationRankInfo {
  const originalDesignation = (rawDesignation || '').trim();
  if (!originalDesignation) {
    return {
      originalDesignation: '',
      rank: 999,
      tierLabel: 'Unrecognised Designation',
      recognized: false,
      needsAdminReview: true,
      reviewReason: 'Designation is missing — review and update in Faculty Master.',
    };
  }

  const normalized = normalizeDesignationForMatch(originalDesignation);
  const lower = normalized.toLowerCase();

  const hasHodOrHead = /\b(hod|h\.o\.d\.?|head(\s+of\s+(the\s+)?department)?)\b/i.test(lower);
  const hasResearchTrack = /\bresearch(\s+faculty)?\b/i.test(lower);
  const researchOffset = hasResearchTrack ? 2 : 0;

  // 1. Dean / Head of Institution
  if (/\b(associate\s+dean|vice\s*[-]?\s*principal|deputy\s+director)\b/i.test(lower)) {
    return {
      originalDesignation,
      rank: 120,
      tierLabel: 'Dean / Head of Institution',
      recognized: true,
      needsAdminReview: false,
      reviewReason: null,
    };
  }
  if (/\bdean\b/i.test(lower)) {
    return {
      originalDesignation,
      rank: 100,
      tierLabel: 'Dean / Head of Institution',
      recognized: true,
      needsAdminReview: false,
      reviewReason: null,
    };
  }
  if (/\b(principal|head\s+of\s+(the\s+)?institution|director)\b/i.test(lower)) {
    return {
      originalDesignation,
      rank: 110,
      tierLabel: 'Dean / Head of Institution',
      recognized: true,
      needsAdminReview: false,
      reviewReason: null,
    };
  }

  // 3. Associate Professor (checked before standalone Professor)
  // Handles exact institutional values including concatenated typo "Associate ProfessorI"
  if (/\bassociate\s+professor(?:i|ii|iii)?\b/i.test(lower)) {
    let subRank = 320;
    if (hasHodOrHead) {
      subRank = 300;
    } else if (/\b(selection\s+grade|senior\s+grade|sr\.?\s*g\.?)\b/i.test(lower)) {
      subRank = 310;
    } else if (/\bgrade\s*[-]?\s*(iii|3)\b/i.test(lower)) {
      subRank = 315;
    } else if (/\bgrade\s*[-]?\s*(ii|2)\b/i.test(lower)) {
      subRank = 321;
    } else if (
      /\bgrade\s*[-]?\s*(i|1)\b/i.test(lower) ||
      /\bassociate\s+professori\b/i.test(lower) ||
      /\s-\s*i\b/i.test(lower)
    ) {
      subRank = 322;
    }

    return {
      originalDesignation,
      rank: subRank + researchOffset,
      tierLabel: 'Associate Professor',
      recognized: true,
      needsAdminReview: false,
      reviewReason: null,
    };
  }

  // 4. Assistant Professor (checked before standalone Professor)
  if (/\bassistant\s+professor\b/i.test(lower)) {
    let subRank = 430;
    if (hasHodOrHead) {
      subRank = 400;
    } else if (/\b(selection\s+grade|senior\s+grade|sr\.?\s*g\.?|s\.?\s*g\.?)\b/i.test(lower)) {
      subRank = 405;
    } else if (
      /\bgrade\s*[-]?\s*(iii|3)\b/i.test(lower) ||
      /\bstage\s*[-]?\s*(iii|3)\b/i.test(lower) ||
      /\s-\s*iii\b/i.test(lower)
    ) {
      subRank = 408;
    } else if (
      /\bgrade\s*[-]?\s*(ii|2)\b/i.test(lower) ||
      /\bstage\s*[-]?\s*(ii|2)\b/i.test(lower) ||
      /\s-\s*ii\b/i.test(lower)
    ) {
      subRank = 410;
    } else if (
      /\bgrade\s*[-]?\s*(i|1)\b/i.test(lower) ||
      /\bstage\s*[-]?\s*(i|1)\b/i.test(lower) ||
      /\s-\s*(i|1)\b/i.test(lower)
    ) {
      subRank = 420;
    } else if (/\b(ordinary\s+grade|o\.?\s*g\.?)\b/i.test(lower)) {
      subRank = 425;
    }

    return {
      originalDesignation,
      rank: subRank + researchOffset,
      tierLabel: 'Assistant Professor',
      recognized: true,
      needsAdminReview: false,
      reviewReason: null,
    };
  }

  // 2. Professor (excluding Associate / Assistant already handled above)
  if (/\bprofessor\b/i.test(lower)) {
    let subRank = 220;
    if (hasHodOrHead) {
      subRank = 200;
    } else if (/\bsenior\s+professor\b/i.test(lower)) {
      subRank = 210;
    } else if (/\bemeritus\b/i.test(lower)) {
      subRank = 230;
    } else if (/\b(adjunct|visiting)\b/i.test(lower)) {
      subRank = 240;
    } else if (/\bprofessor\s+of\s+practice\b/i.test(lower)) {
      subRank = 245;
    }

    return {
      originalDesignation,
      rank: subRank + researchOffset,
      tierLabel: 'Professor',
      recognized: true,
      needsAdminReview: false,
      reviewReason: null,
    };
  }

  // 5. Other recognised faculty teaching designations
  if (/\bsenior\s+lecturer\b/i.test(lower)) {
    return {
      originalDesignation,
      rank: 510 + researchOffset,
      tierLabel: 'Other Recognised Designation',
      recognized: true,
      needsAdminReview: false,
      reviewReason: null,
    };
  }
  if (/\blecturer\b/i.test(lower)) {
    return {
      originalDesignation,
      rank: 520 + researchOffset,
      tierLabel: 'Other Recognised Designation',
      recognized: true,
      needsAdminReview: false,
      reviewReason: null,
    };
  }
  if (/\b(clinical\s+instructor|teaching\s+fellow|instructor)\b/i.test(lower)) {
    return {
      originalDesignation,
      rank: 530 + researchOffset,
      tierLabel: 'Other Recognised Designation',
      recognized: true,
      needsAdminReview: false,
      reviewReason: null,
    };
  }
  if (/\b(tutor|demonstrator)\b/i.test(lower)) {
    return {
      originalDesignation,
      rank: 540 + researchOffset,
      tierLabel: 'Other Recognised Designation',
      recognized: true,
      needsAdminReview: false,
      reviewReason: null,
    };
  }
  if (/\b(research\s+associate|post[\s-]?doctoral\s+fellow)\b/i.test(lower)) {
    return {
      originalDesignation,
      rank: 550,
      tierLabel: 'Other Recognised Designation',
      recognized: true,
      needsAdminReview: false,
      reviewReason: null,
    };
  }

  // 6. Unrecognised designations (including standalone Grade I / Grade II labels without academic title)
  const isBareGradeOnly = /^(grade\s*[-]?\s*(i|ii|iii|iv|1|2|3|4)|stage\s*\d+|level\s*\d+)$/i.test(
    lower
  );

  return {
    originalDesignation,
    rank: 999,
    tierLabel: 'Unrecognised Designation',
    recognized: false,
    needsAdminReview: true,
    reviewReason: isBareGradeOnly
      ? 'Grade label alone is not an academic designation — administrator review required.'
      : 'Designation is not covered by the configured institutional hierarchy — administrator review required.',
  };
}

/**
 * Deterministic comparator for faculty members within the same department:
 * 1. Highest institutional designation to lowest (unrecognised placed last)
 * 2. For unrecognised designations, grouped alphabetically by raw designation label
 * 3. Alphabetically by faculty name
 * 4. Stable tie-breakers by Faculty ID then record ID
 */
export function compareRankedFacultyEntries(a: RankedFacultyEntry, b: RankedFacultyEntry): number {
  if (a.designationInfo.rank !== b.designationInfo.rank) {
    return a.designationInfo.rank - b.designationInfo.rank;
  }
  if (!a.designationInfo.recognized && !b.designationInfo.recognized) {
    const desigCmp = a.designationInfo.originalDesignation.localeCompare(
      b.designationInfo.originalDesignation,
      'en',
      { sensitivity: 'base', numeric: true }
    );
    if (desigCmp !== 0) return desigCmp;
  }
  const nameCmp = normalizeFacultyNameForSort(a.profile.fullName).localeCompare(
    normalizeFacultyNameForSort(b.profile.fullName),
    'en',
    { sensitivity: 'base', numeric: true }
  );
  if (nameCmp !== 0) return nameCmp;

  const codeCmp = (a.profile.facultyCode || '').localeCompare(b.profile.facultyCode || '', 'en', {
    sensitivity: 'base',
    numeric: true,
  });
  if (codeCmp !== 0) return codeCmp;

  return a.profile.id.localeCompare(b.profile.id);
}

/**
 * Groups filtered Faculty Master records dynamically by Department and orders members
 * within each department from highest designation to lowest, then alphabetically by name.
 * Never hardcodes department names, never emits empty sections, and never mutates input records.
 */
export function organizeFacultyDirectory(
  profiles: FacultyProfile[]
): OrganizedFacultyDirectory {
  const bucketMap = new Map<
    string,
    {
      departmentName: string;
      isUnassignedDepartment: boolean;
      members: RankedFacultyEntry[];
      reviewFlagCount: number;
    }
  >();

  const unrecognizedMap = new Map<
    string,
    { designation: string; count: number; facultyNames: string[] }
  >();

  let totalReviewFlagCount = 0;

  for (const profile of profiles) {
    const rawDept = (profile.department || '').trim();
    const isUnassigned = rawDept.length === 0;
    const deptKey = isUnassigned ? UNASSIGNED_DEPT_KEY : rawDept.toLowerCase().replace(/\s+/g, ' ');
    const displayDept = isUnassigned ? UNASSIGNED_DEPT_LABEL : rawDept;

    const designationInfo = classifyFacultyDesignation(profile.designation);
    const entry: RankedFacultyEntry = { profile, designationInfo };

    let bucket = bucketMap.get(deptKey);
    if (!bucket) {
      bucket = {
        departmentName: displayDept,
        isUnassignedDepartment: isUnassigned,
        members: [],
        reviewFlagCount: 0,
      };
      bucketMap.set(deptKey, bucket);
    }

    bucket.members.push(entry);

    if (designationInfo.needsAdminReview) {
      bucket.reviewFlagCount++;
      totalReviewFlagCount++;
      const label = designationInfo.originalDesignation || '(Missing Designation)';
      const key = label.toLowerCase();
      const existing = unrecognizedMap.get(key);
      if (existing) {
        existing.count++;
        existing.facultyNames.push(profile.fullName);
      } else {
        unrecognizedMap.set(key, {
          designation: label,
          count: 1,
          facultyNames: [profile.fullName],
        });
      }
    }
  }

  const groups: FacultyDepartmentGroup[] = Array.from(bucketMap.entries())
    .map(([departmentKey, bucket]) => ({
      departmentKey,
      departmentName: bucket.departmentName,
      isUnassignedDepartment: bucket.isUnassignedDepartment,
      members: [...bucket.members].sort(compareRankedFacultyEntries),
      reviewFlagCount: bucket.reviewFlagCount,
    }))
    .sort((a, b) => {
      if (a.isUnassignedDepartment !== b.isUnassignedDepartment) {
        return a.isUnassignedDepartment ? 1 : -1;
      }
      return a.departmentName.localeCompare(b.departmentName, 'en', {
        sensitivity: 'base',
        numeric: true,
      });
    });

  const unrecognizedDesignations = Array.from(unrecognizedMap.values()).sort((a, b) =>
    a.designation.localeCompare(b.designation, 'en', { sensitivity: 'base' })
  );

  return {
    groups,
    totalFacultyCount: profiles.length,
    departmentCount: groups.length,
    unrecognizedDesignations,
    totalReviewFlagCount,
  };
}

/**
 * Returns faculty profiles for selection dropdowns ordered internally by:
 * 1. Department-wise grouping (dynamic, from Faculty Master)
 * 2. Designation hierarchy (highest to lowest within each department)
 * 3. Alphabetically by faculty name
 *
 * Department names are used strictly for internal ordering and are NOT emitted for UI display.
 * Only active faculty are offered for new assignments; if an existing allocation currently
 * references an inactive profile, `currentAssignedProfileId` keeps that profile visible as
 * the current selection without offering other inactive profiles.
 */
export function getSortedFacultyForDropdown(
  profiles: FacultyProfile[],
  currentAssignedProfileId?: string | null
): FacultyProfile[] {
  const currentId = (currentAssignedProfileId || '').trim();
  const eligible = profiles.filter(
    (profile) => profile.active || (currentId.length > 0 && profile.id === currentId)
  );
  const directory = organizeFacultyDirectory(eligible);
  return directory.groups.flatMap((group) => group.members.map((member) => member.profile));
}

/**
 * Filters pre-ordered faculty dropdown options immediately by Faculty Name,
 * Faculty ID, or Institutional Email while preserving internal sort order.
 */
export function filterFacultyDropdownOptions(
  orderedProfiles: FacultyProfile[],
  query: string
): FacultyProfile[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return orderedProfiles;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return orderedProfiles.filter((profile) => {
    const searchable = [
      profile.fullName,
      profile.facultyCode,
      profile.username,
      profile.email,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return tokens.every((token) => searchable.includes(token));
  });
}

