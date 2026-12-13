import { DEFAULT_SETTINGS } from '../rules/pci2026';
import type {
  AcademicYearRecord,
  AllocationDraft,
  AllocationHistoryRecord,
  CurriculumBatch,
  CurriculumSubjectMapping,
  DraftPaper,
  FacultyProfile,
  ImportJobRecord,
  InstitutionalSettings,
  PendingSyncMutation,
  QuestionRecord,
  Subject,
  SubjectActivation,
  SubjectAllocation,
  SubmittedPaper,
} from '../types/exam';

/**
 * Durable browser-side IndexedDB persistence layer for SRMCOP ExamSuite.
 * Serves as immediate local recovery store & offline synchronization queue
 * paired with Firebase Firestore cloud persistence.
 *
 * DATA POLICY: Starts completely empty. Zero mock records are ever seeded.
 */

const DB_NAME = 'SRMCOP_ExamSuite_DB';
const DB_VERSION = 7;

const STORES = {
  academicYears: 'academicYears',
  curriculumBatches: 'curriculumBatches',
  subjects: 'subjects',
  subjectActivations: 'subjectActivations',
  facultyProfiles: 'facultyProfiles',
  allocations: 'allocations',
  allocationDrafts: 'allocationDrafts',
  allocationHistory: 'allocationHistory',
  subjectMappings: 'subjectMappings',
  questions: 'questions',
  importJobs: 'importJobs',
  drafts: 'drafts',
  submissions: 'submissions',
  settings: 'settings',
  pendingSync: 'pendingSync',
} as const;

type StoreName = (typeof STORES)[keyof typeof STORES];

export interface ExamSuiteBackup {
  schemaVersion: 1;
  exportedAt: string;
  application: 'SRMCOP ExamSuite';
  programmes?: string[];
  regulations?: string[];
  academicYears?: AcademicYearRecord[];
  curriculumBatches: CurriculumBatch[];
  subjects: Subject[];
  subjectActivations?: SubjectActivation[];
  facultyProfiles?: FacultyProfile[];
  allocations?: SubjectAllocation[];
  allocationDrafts?: AllocationDraft[];
  allocationHistory?: AllocationHistoryRecord[];
  questions: QuestionRecord[];
  drafts: DraftPaper[];
  submissions: SubmittedPaper[];
  settings: InstitutionalSettings;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      const names: StoreName[] = [
        STORES.academicYears,
        STORES.curriculumBatches,
        STORES.subjects,
        STORES.subjectActivations,
        STORES.facultyProfiles,
        STORES.allocations,
        STORES.allocationDrafts,
        STORES.allocationHistory,
        STORES.subjectMappings,
        STORES.questions,
        STORES.importJobs,
        STORES.drafts,
        STORES.submissions,
        STORES.settings,
        STORES.pendingSync,
      ];
      for (const name of names) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' });
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB.'));
  });
  return dbPromise;
}

async function getAllFromStore<T>(storeName: StoreName): Promise<T[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error);
  });
}

async function getByIdFromStore<T>(storeName: StoreName, id: string): Promise<T | null> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(id);
    req.onsuccess = () => resolve((req.result as T) ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function putInStore<T extends { id: string }>(storeName: StoreName, record: T): Promise<T> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.put(record);
    req.onsuccess = () => resolve(record);
    req.onerror = () => reject(req.error);
  });
}

async function putManyInStore<T extends { id: string }>(
  storeName: StoreName,
  records: T[]
): Promise<void> {
  if (records.length === 0) return;
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    for (const r of records) {
      store.put(r);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteFromStore(storeName: StoreName, id: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function clearStore(storeName: StoreName): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export const examRepository = {
  // Central Academic Year Registry
  listAcademicYears: () =>
    getAllFromStore<AcademicYearRecord>(STORES.academicYears).then((list) =>
      list.sort((a, b) => b.startYear - a.startYear || b.canonicalKey.localeCompare(a.canonicalKey))
    ),
  saveAcademicYear: (record: AcademicYearRecord) => putInStore(STORES.academicYears, record),
  saveAcademicYearsBulk: (records: AcademicYearRecord[]) =>
    putManyInStore(STORES.academicYears, records),
  deleteAcademicYear: (id: string) => deleteFromStore(STORES.academicYears, id),

  // Curriculum Batches
  listBatches: () =>
    getAllFromStore<CurriculumBatch>(STORES.curriculumBatches).then((list) =>
      list.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))
    ),
  saveBatch: (batch: CurriculumBatch) => putInStore(STORES.curriculumBatches, batch),
  saveBatchesBulk: (batches: CurriculumBatch[]) => putManyInStore(STORES.curriculumBatches, batches),
  deleteBatch: (id: string) => deleteFromStore(STORES.curriculumBatches, id),

  // Subjects
  listSubjects: () =>
    getAllFromStore<Subject>(STORES.subjects).then((list) =>
      list.sort(
        (a, b) =>
          a.semester - b.semester || a.code.localeCompare(b.code) || a.name.localeCompare(b.name)
      )
    ),
  saveSubject: (subject: Subject) => putInStore(STORES.subjects, subject),
  saveSubjectsBulk: (subjects: Subject[]) => putManyInStore(STORES.subjects, subjects),
  deleteSubject: (id: string) => deleteFromStore(STORES.subjects, id),

  // Context-scoped Subject Examination Activations
  listSubjectActivations: () =>
    getAllFromStore<SubjectActivation>(STORES.subjectActivations).then((list) =>
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    ),
  saveSubjectActivation: (record: SubjectActivation) =>
    putInStore(STORES.subjectActivations, record),
  saveSubjectActivationsBulk: (records: SubjectActivation[]) =>
    putManyInStore(STORES.subjectActivations, records),
  deleteSubjectActivation: (id: string) => deleteFromStore(STORES.subjectActivations, id),

  // Faculty Master Profiles
  listFacultyProfiles: () =>
    getAllFromStore<FacultyProfile>(STORES.facultyProfiles).then((list) =>
      list.sort((a, b) => a.fullName.localeCompare(b.fullName) || a.facultyCode.localeCompare(b.facultyCode))
    ),
  saveFacultyProfile: (profile: FacultyProfile) => putInStore(STORES.facultyProfiles, profile),
  saveFacultyProfilesBulk: (profiles: FacultyProfile[]) =>
    putManyInStore(STORES.facultyProfiles, profiles),
  deleteFacultyProfile: (id: string) => deleteFromStore(STORES.facultyProfiles, id),

  // Published Faculty Subject Allocations
  listAllocations: () =>
    getAllFromStore<SubjectAllocation>(STORES.allocations).then((list) =>
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    ),
  saveAllocation: (allocation: SubjectAllocation) => putInStore(STORES.allocations, allocation),
  saveAllocationsBulk: (allocations: SubjectAllocation[]) =>
    putManyInStore(STORES.allocations, allocations),
  deleteAllocation: (id: string) => deleteFromStore(STORES.allocations, id),

  // Admin Draft Allocations (separate from published allocations)
  listAllocationDrafts: () =>
    getAllFromStore<AllocationDraft>(STORES.allocationDrafts).then((list) =>
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    ),
  getAllocationDraft: (id: string) => getByIdFromStore<AllocationDraft>(STORES.allocationDrafts, id),
  saveAllocationDraft: (draft: AllocationDraft) => putInStore(STORES.allocationDrafts, draft),
  saveAllocationDraftsBulk: (drafts: AllocationDraft[]) =>
    putManyInStore(STORES.allocationDrafts, drafts),
  deleteAllocationDraft: (id: string) => deleteFromStore(STORES.allocationDrafts, id),

  // Immutable Published Allocation History
  listAllocationHistory: () =>
    getAllFromStore<AllocationHistoryRecord>(STORES.allocationHistory).then((list) =>
      list.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    ),
  saveAllocationHistory: (record: AllocationHistoryRecord) =>
    putInStore(STORES.allocationHistory, record),
  saveAllocationHistoryBulk: (records: AllocationHistoryRecord[]) =>
    putManyInStore(STORES.allocationHistory, records),

  // Persistent Admin Subject-to-Curriculum Code Mappings
  listSubjectMappings: () =>
    getAllFromStore<CurriculumSubjectMapping>(STORES.subjectMappings).then((list) =>
      list.sort((a, b) => a.sourceCourseCode.localeCompare(b.sourceCourseCode))
    ),
  saveSubjectMapping: (mapping: CurriculumSubjectMapping) =>
    putInStore(STORES.subjectMappings, mapping),
  saveSubjectMappingsBulk: (mappings: CurriculumSubjectMapping[]) =>
    putManyInStore(STORES.subjectMappings, mappings),
  deleteSubjectMapping: (id: string) => deleteFromStore(STORES.subjectMappings, id),

  // Common Department Question Bank
  listQuestions: () =>
    getAllFromStore<QuestionRecord>(STORES.questions).then((list) =>
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    ),
  saveQuestion: (q: QuestionRecord) => putInStore(STORES.questions, q),
  saveQuestionsBulk: (qs: QuestionRecord[]) => putManyInStore(STORES.questions, qs),
  deleteQuestion: (id: string) => deleteFromStore(STORES.questions, id),

  // Persistent Excel Import Jobs
  listImportJobs: () =>
    getAllFromStore<ImportJobRecord>(STORES.importJobs).then((list) =>
      list.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    ),
  getImportJob: (id: string) => getByIdFromStore<ImportJobRecord>(STORES.importJobs, id),
  saveImportJob: (job: ImportJobRecord) => putInStore(STORES.importJobs, job),
  saveImportJobsBulk: (jobs: ImportJobRecord[]) => putManyInStore(STORES.importJobs, jobs),
  deleteImportJob: (id: string) => deleteFromStore(STORES.importJobs, id),

  // Draft Question Papers
  listDrafts: () =>
    getAllFromStore<DraftPaper>(STORES.drafts).then((list) =>
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    ),
  getDraft: (id: string) => getByIdFromStore<DraftPaper>(STORES.drafts, id),
  saveDraft: (draft: DraftPaper) => putInStore(STORES.drafts, draft),
  saveDraftsBulk: (drafts: DraftPaper[]) => putManyInStore(STORES.drafts, drafts),
  deleteDraft: (id: string) => deleteFromStore(STORES.drafts, id),

  // Immutable Submitted Papers
  listSubmissions: () =>
    getAllFromStore<SubmittedPaper>(STORES.submissions).then((list) =>
      list.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
    ),
  saveSubmission: (sub: SubmittedPaper) => putInStore(STORES.submissions, sub),
  saveSubmissionsBulk: (subs: SubmittedPaper[]) => putManyInStore(STORES.submissions, subs),

  // Offline Pending Synchronization Queue
  listPendingSync: () =>
    getAllFromStore<PendingSyncMutation>(STORES.pendingSync).then((list) =>
      list.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt))
    ),
  enqueuePendingSync: (mutation: PendingSyncMutation) => putInStore(STORES.pendingSync, mutation),
  removePendingSync: (id: string) => deleteFromStore(STORES.pendingSync, id),
  clearPendingSync: () => clearStore(STORES.pendingSync),

  // Institutional Settings
  getSettings: async (): Promise<InstitutionalSettings> => {
    const stored = await getByIdFromStore<InstitutionalSettings>(STORES.settings, 'default');
    if (!stored) return { ...DEFAULT_SETTINGS };
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      defaultDurations: {
        ...DEFAULT_SETTINGS.defaultDurations,
        ...(stored.defaultDurations ?? {}),
      },
    };
  },
  saveSettings: (settings: InstitutionalSettings) => putInStore(STORES.settings, settings),

  // Full backup & maintenance
  exportBackup: async (): Promise<ExamSuiteBackup> => {
    const [
      academicYears,
      curriculumBatches,
      subjects,
      subjectActivations,
      facultyProfiles,
      allocations,
      allocationDrafts,
      allocationHistory,
      questions,
      drafts,
      submissions,
      settings,
    ] = await Promise.all([
      examRepository.listAcademicYears(),
      examRepository.listBatches(),
      examRepository.listSubjects(),
      examRepository.listSubjectActivations(),
      examRepository.listFacultyProfiles(),
      examRepository.listAllocations(),
      examRepository.listAllocationDrafts(),
      examRepository.listAllocationHistory(),
      examRepository.listQuestions(),
      examRepository.listDrafts(),
      examRepository.listSubmissions(),
      examRepository.getSettings(),
    ]);

    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      application: 'SRMCOP ExamSuite',
      programmes: Array.from(new Set(subjects.map((s) => s.programme).filter(Boolean))),
      regulations: Array.from(new Set(subjects.map((s) => s.regulation).filter(Boolean))),
      academicYears,
      curriculumBatches,
      subjects,
      subjectActivations,
      facultyProfiles,
      allocations,
      allocationDrafts,
      allocationHistory,
      questions,
      drafts,
      submissions,
      settings,
    };
  },

  importBackup: async (backup: ExamSuiteBackup, replaceExisting: boolean): Promise<void> => {
    if (replaceExisting) {
      await Promise.all([
        clearStore(STORES.academicYears),
        clearStore(STORES.curriculumBatches),
        clearStore(STORES.subjects),
        clearStore(STORES.facultyProfiles),
        clearStore(STORES.allocations),
        clearStore(STORES.allocationDrafts),
        clearStore(STORES.allocationHistory),
        clearStore(STORES.questions),
        clearStore(STORES.drafts),
        clearStore(STORES.submissions),
      ]);
    }
    if (Array.isArray(backup.academicYears)) {
      await putManyInStore(STORES.academicYears, backup.academicYears);
    }
    if (Array.isArray(backup.curriculumBatches)) {
      await putManyInStore(STORES.curriculumBatches, backup.curriculumBatches);
    }
    if (Array.isArray(backup.subjects)) {
      await putManyInStore(STORES.subjects, backup.subjects);
    }
    if (Array.isArray(backup.subjectActivations)) {
      await putManyInStore(STORES.subjectActivations, backup.subjectActivations);
    }
    if (Array.isArray(backup.facultyProfiles)) {
      await putManyInStore(STORES.facultyProfiles, backup.facultyProfiles);
    }
    if (Array.isArray(backup.allocations)) {
      await putManyInStore(STORES.allocations, backup.allocations);
    }
    if (Array.isArray(backup.allocationDrafts)) {
      await putManyInStore(STORES.allocationDrafts, backup.allocationDrafts);
    }
    if (Array.isArray(backup.allocationHistory)) {
      await putManyInStore(STORES.allocationHistory, backup.allocationHistory);
    }
    if (Array.isArray(backup.questions)) {
      await putManyInStore(STORES.questions, backup.questions);
    }
    if (Array.isArray(backup.drafts)) {
      await putManyInStore(STORES.drafts, backup.drafts);
    }
    if (Array.isArray(backup.submissions)) {
      await putManyInStore(STORES.submissions, backup.submissions);
    }
    if (backup.settings) {
      await putInStore(STORES.settings, { ...DEFAULT_SETTINGS, ...backup.settings, id: 'default' });
    }
  },

  clearAllAcademicData: async (): Promise<void> => {
    await Promise.all([
      clearStore(STORES.curriculumBatches),
      clearStore(STORES.subjects),
      clearStore(STORES.subjectActivations),
      clearStore(STORES.facultyProfiles),
      clearStore(STORES.allocations),
      clearStore(STORES.allocationDrafts),
      clearStore(STORES.allocationHistory),
      clearStore(STORES.subjectMappings),
      clearStore(STORES.questions),
      clearStore(STORES.importJobs),
      clearStore(STORES.drafts),
      clearStore(STORES.submissions),
      clearStore(STORES.pendingSync),
    ]);
  },
};
