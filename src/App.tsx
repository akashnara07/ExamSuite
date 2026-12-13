import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActiveImportProgressBar,
  type ImportBannerNotification,
} from './components/ActiveImportProgressBar';
import { AdminCurriculumModule } from './components/AdminCurriculumModule';
import { AdminDashboard } from './components/AdminDashboard';
import { AdminDataImportView } from './components/AdminDataImportView';
import { AdminExamPatternView } from './components/AdminExamPatternView';
import { AdminFacultyAllocationView } from './components/AdminFacultyAllocationView';
import { AdminFacultyAccountStatusView } from './components/AdminFacultyAccountStatusView';
import { AdminFacultyMasterView } from './components/AdminFacultyMasterView';
import { AdminSubjectsView } from './components/AdminSubjectsView';
import { FacultyDashboard } from './components/FacultyDashboard';
import { ImportActivityView } from './components/ImportActivityView';
import { LoginPage } from './components/LoginPage';
import {
  PortalShell,
  type AdminRoute,
  type FacultyRoute,
  type PortalRoute,
} from './components/PortalShell';
import { QuestionBankView } from './components/QuestionBankView';
import { QuestionPaperBuilder } from './components/QuestionPaperBuilder';
import { SubmissionsView, type SubmissionStatusFilter } from './components/SubmissionsView';
import { INSTITUTIONAL_PAPER_IDENTITY } from './constants/assets';
import { DEFAULT_SETTINGS } from './rules/pci2026';
import {
  buildInProgressVerification,
  buildVerificationCurriculumRef,
  computeImportJobProgressFromQuestions,
  computeVerificationInputHash,
  evaluateAutoVerificationNeed,
  recalculateStoredDraftVerifications,
  recalculateStoredQuestionVerifications,
  reconcileVerificationRecord,
  verifyQuestionAlignment,
} from './services/alignmentService';
import {
  facultyIdKey,
  normalizeFacultyProfileRecord,
  resolveFacultyAllocatedSubjects,
  type ResolvedAllocationContext,
} from './services/allocationLogic';
import {
  clearStoredSession,
  getStoredSession,
  reconcilePilotSessionWithProfiles,
  subscribeFirebaseAuth,
} from './services/auth';
import { examRepository, generateId } from './services/db';
import { testFirestoreConnection } from './services/firebase';
import {
  dispatchImportJobVerification,
  IMPORT_CONFIRMATION_MESSAGE,
  isImportJobActive,
  isImportJobStale,
} from './services/importJobService';
import {
  auditPersistedAllocations,
} from './services/institutionalImport';
import {
  isCloudSyncEnabled,
  syncEngine,
  type DraftSyncOutcome,
} from './services/syncEngine';
import type {
  AcademicYearRecord,
  AllocationDraft,
  AllocationDraftEntry,
  AllocationHistoryRecord,
  AuthUser,
  CurriculumBatch,
  CurriculumSubjectMapping,
  DraftPaper,
  FacultyProfile,
  ImportJobRecord,
  InstitutionalSettings,
  QuestionRecord,
  SessionalType,
  Subject,
  SubjectActivation,
  SubjectAllocation,
  SubmittedPaper,
} from './types/exam';

const FACULTY_ROUTES: readonly FacultyRoute[] = [
  'dashboard',
  'question-bank',
  'import-activity',
  'paper-builder',
  'submissions',
];

const ADMIN_ROUTES: readonly AdminRoute[] = [
  'dashboard',
  'curriculum',
  'subjects',
  'faculty-master',
  'faculty-accounts',
  'faculty-allocation',
  'data-import',
  'exam-pattern',
  'question-bank',
  'import-activity',
  'submissions',
];

const ROUTE_STORAGE_KEY = 'srmcop_examsuite_active_route_v1';

export function App() {
  const [user, setUser] = useState<AuthUser | null>(() => getStoredSession());
  const [activeRoute, setActiveRoute] = useState<PortalRoute>(() => {
    try {
      const saved = sessionStorage.getItem(ROUTE_STORAGE_KEY) as PortalRoute | null;
      return saved || 'dashboard';
    } catch {
      return 'dashboard';
    }
  });

  const [loading, setLoading] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);

  // Persistent IndexedDB + Firestore-synced state — strictly starts empty (zero mock data)
  const [academicYears, setAcademicYears] = useState<AcademicYearRecord[]>([]);
  const [batches, setBatches] = useState<CurriculumBatch[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [subjectActivations, setSubjectActivations] = useState<SubjectActivation[]>([]);
  const [facultyProfiles, setFacultyProfiles] = useState<FacultyProfile[]>([]);
  const [allocations, setAllocations] = useState<SubjectAllocation[]>([]);
  const [allocationDrafts, setAllocationDrafts] = useState<AllocationDraft[]>([]);
  const [allocationHistory, setAllocationHistory] = useState<AllocationHistoryRecord[]>([]);
  const [subjectMappings, setSubjectMappings] = useState<CurriculumSubjectMapping[]>([]);
  const [questions, setQuestions] = useState<QuestionRecord[]>([]);
  const [importJobs, setImportJobs] = useState<ImportJobRecord[]>([]);
  const [drafts, setDrafts] = useState<DraftPaper[]>([]);
  const [submissions, setSubmissions] = useState<SubmittedPaper[]>([]);
  const [settings, setSettings] = useState<InstitutionalSettings>({ ...DEFAULT_SETTINGS });

  // Cross-module selection state preserved when navigating between views
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [selectedSessional, setSelectedSessional] = useState<SessionalType>('CLA-1');
  const [selectedImportJobId, setSelectedImportJobId] = useState<string | null>(null);
  const [importNotifications, setImportNotifications] = useState<ImportBannerNotification[]>([]);

  // Tracks active automatic verification job IDs (questionId + inputHash) to prevent duplicate jobs
  const activeAutoVerifyJobsRef = useRef<Set<string>>(new Set());
  // Tracks previous active status per ImportJob ID to emit completion notifications accurately
  const prevImportJobActiveRef = useRef<Map<string, boolean>>(new Map());
  // Prevents duplicate stale-job auto-recovery calls within the same session
  const recoveredStaleImportJobsRef = useRef<Set<string>>(new Set());
  // Prevents repeating automated existing-allocation cleanup for the same audit fingerprint
  const lastAutoAuditKeyRef = useRef<string>('');

  // Admin Dashboard drill-down filter states
  const [submissionsStatusFilter, setSubmissionsStatusFilter] =
    useState<SubmissionStatusFilter>('ALL');
  const [submissionsAcademicYearFilter, setSubmissionsAcademicYearFilter] =
    useState<string>('ALL');
  const [submissionsFilterNonce, setSubmissionsFilterNonce] = useState(0);

  const loadAllData = useCallback(async () => {
    try {
      setStorageError(null);
      const [ayList, b, s, sa, fp, a, ad, ah, sm, q, ij, d, sub, cfg] = await Promise.all([
        examRepository.listAcademicYears(),
        examRepository.listBatches(),
        examRepository.listSubjects(),
        examRepository.listSubjectActivations(),
        examRepository.listFacultyProfiles(),
        examRepository.listAllocations(),
        examRepository.listAllocationDrafts(),
        examRepository.listAllocationHistory(),
        examRepository.listSubjectMappings(),
        examRepository.listQuestions(),
        examRepository.listImportJobs(),
        examRepository.listDrafts(),
        examRepository.listSubmissions(),
        examRepository.getSettings(),
      ]);
      const { normalizedQuestions, changedQuestions } =
        recalculateStoredQuestionVerifications(q);
      const { normalizedDrafts, changedDrafts } =
        recalculateStoredDraftVerifications(d);

      const normalizedProfiles = fp.map(normalizeFacultyProfileRecord);

      setAcademicYears(ayList);
      setBatches(b);
      setSubjects(s);
      setSubjectActivations(sa);
      setFacultyProfiles(normalizedProfiles);
      setAllocations(a);
      setAllocationDrafts(ad);
      setAllocationHistory(ah);
      setSubjectMappings(sm);
      setQuestions(normalizedQuestions);
      setImportJobs(ij);
      setDrafts(normalizedDrafts);
      setSubmissions(sub);
      setSettings(cfg);

      // Re-validate restored Faculty ID pilot session against latest Faculty Master records
      if (user && user.authProvider === 'pilot' && user.role === 'faculty' && user.facultyProfileId) {
        const reconciled = reconcilePilotSessionWithProfiles(user, normalizedProfiles);
        if (!reconciled) {
          void clearStoredSession();
          setUser(null);
        } else if (
          reconciled.username !== user.username ||
          reconciled.displayName !== user.displayName ||
          reconciled.email !== user.email ||
          reconciled.id !== user.id
        ) {
          setUser(reconciled);
        }
      }

      // Persist recalculated aggregate statuses locally (and to Firestore if signed in and authorized)
      // without rerunning AI verification or altering underlying individual check results
      if (changedQuestions.length > 0) {
        void examRepository.saveQuestionsBulk(changedQuestions).then(() => {
          if (user && isCloudSyncEnabled(user)) {
            for (const item of changedQuestions) {
              const canWrite =
                user.role === 'admin' ||
                item.createdBy === user.username ||
                item.createdByUid === user.id;
              if (canWrite) {
                void syncEngine.saveQuestionWithSync(item, user);
              }
            }
          }
        });
      }
      if (changedDrafts.length > 0) {
        void Promise.all(changedDrafts.map((dr) => examRepository.saveDraft(dr)));
      }
    } catch (err) {
      setStorageError(
        err instanceof Error ? err.message : 'Unable to initialize local IndexedDB storage.'
      );
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadAllData();
    void testFirestoreConnection();
  }, [loadAllData]);

  // Restore active Firebase Authentication sessions automatically across reloads
  useEffect(() => {
    const unsubscribe = subscribeFirebaseAuth((fbResolvedUser) => {
      if (fbResolvedUser) {
        setUser(fbResolvedUser);
      } else {
        setUser((prev) => (prev?.authProvider === 'firebase' ? null : prev));
      }
    });
    return () => unsubscribe();
  }, []);

  // Cloud pull + queued offline mutation sync whenever a verified Firebase-authenticated user signs in or reconnects.
  useEffect(() => {
    if (!user || user.authProvider !== 'firebase') return;

    let cancelled = false;
    const syncWithCloud = async () => {
      await syncEngine.flushPendingSyncQueue(user);
      await syncEngine.pullFromCloud(user);
      if (!cancelled) {
        await loadAllData();
      }
    };

    void syncWithCloud();

    const handleOnline = () => {
      void syncWithCloud();
    };
    window.addEventListener('online', handleOnline);

    // Real-time Firestore listeners so server-side background verification progress & question statuses
    // update live across tabs, routes, and devices without refreshing.
    const unsubImportJobs = syncEngine.subscribeImportJobs(user, (liveJobs) => {
      if (!cancelled) setImportJobs(liveJobs);
    });
    const unsubQuestions = syncEngine.subscribeQuestions(user, (liveQuestions) => {
      if (!cancelled) setQuestions(liveQuestions);
    });

    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnline);
      unsubImportJobs();
      unsubQuestions();
    };
  }, [user, loadAllData]);

  // Emit non-blocking in-app completion notifications when any background import job finishes
  useEffect(() => {
    const prevMap = prevImportJobActiveRef.current;
    for (const job of importJobs) {
      const live =
        job.questionIds.length > 0 && job.questionIds.some((id) => questions.some((q) => q.id === id))
          ? computeImportJobProgressFromQuestions(job, questions)
          : null;
      const effectiveStatus = live ? live.verificationStatus : job.verificationStatus;
      const isNowActive = isImportJobActive({
        importStatus: job.importStatus,
        verificationStatus: effectiveStatus,
      });
      const wasActive = prevMap.get(job.id);
      if (wasActive === true && !isNowActive) {
        const verified = live ? live.verificationCompletedCount : job.verificationCompletedCount;
        const failed = live ? live.verificationFailedCount : job.verificationFailedCount;
        const hasIssues =
          failed > 0 ||
          effectiveStatus === 'failed' ||
          effectiveStatus === 'partially_completed' ||
          effectiveStatus === 'completed_with_warnings';
        setImportNotifications((prev) => {
          const deduped = prev.filter(
            (n) => !(n.jobId === job.id && n.variant !== 'info')
          );
          const nextNote: ImportBannerNotification = {
            id: generateId('notif'),
            jobId: job.id,
            variant: hasIssues ? 'warning' : 'success',
            title: `Verification Completed – ${job.subjectCode} (Section ${job.section})`,
            message: `Smart Question Alignment verification finished for ${job.fileName}: ${verified} verified${
              failed > 0 ? `, ${failed} failed (can be retried in Import Activity)` : ', 0 failed'
            }.`,
            createdAt: new Date().toISOString(),
          };
          return [nextNote, ...deduped].slice(0, 4);
        });
      }
      prevMap.set(job.id, isNowActive);
    }
  }, [importJobs, questions]);

  // Automatic stale-job recovery on reload / reconnect so interrupted jobs resume idempotently
  useEffect(() => {
    if (!user || subjects.length === 0 || importJobs.length === 0) return;
    for (const job of importJobs) {
      const isOwner =
        user.role === 'admin' ||
        job.ownerUid === user.id ||
        job.facultyUsername === user.username;
      if (!isOwner) continue;
      if (!isImportJobStale(job, 45_000)) continue;
      if (recoveredStaleImportJobsRef.current.has(job.id)) continue;
      const subject = subjects.find((s) => s.id === job.subjectId);
      if (!subject) continue;

      recoveredStaleImportJobsRef.current.add(job.id);
      void dispatchImportJobVerification({
        job,
        subject,
        user,
        mode: 'start',
        onProgressTick: async () => {
          const [latestJobs, latestQs] = await Promise.all([
            examRepository.listImportJobs(),
            examRepository.listQuestions(),
          ]);
          setImportJobs(latestJobs);
          setQuestions(latestQs);
        },
      });
    }
  }, [user, subjects, importJobs]);

  // Enforce strict role-based route boundaries (Faculty can NEVER access Admin pages)
  const safeRoute: PortalRoute = useMemo(() => {
    if (!user) return 'dashboard';
    if (user.role === 'faculty') {
      return (FACULTY_ROUTES as readonly string[]).includes(activeRoute)
        ? activeRoute
        : 'dashboard';
    }
    return (ADMIN_ROUTES as readonly string[]).includes(activeRoute) ? activeRoute : 'dashboard';
  }, [user, activeRoute]);

  const navigateToRoute = (route: PortalRoute) => {
    if (!user) return;
    if (user.role === 'faculty' && !(FACULTY_ROUTES as readonly string[]).includes(route)) {
      return;
    }
    if (user.role === 'admin' && !(ADMIN_ROUTES as readonly string[]).includes(route)) {
      return;
    }
    setActiveRoute(route);
    try {
      sessionStorage.setItem(ROUTE_STORAGE_KEY, route);
    } catch {
      // Ignore
    }
  };

  const handleNavigate = (route: PortalRoute) => {
    if (route === 'submissions') {
      setSubmissionsStatusFilter('ALL');
      setSubmissionsAcademicYearFilter('ALL');
      setSubmissionsFilterNonce((n) => n + 1);
    }
    navigateToRoute(route);
  };

  const handleOpenSubjectsFromDashboard = (mode: 'theory' | 'allocations') => {
    if (mode === 'allocations') {
      navigateToRoute('faculty-allocation');
      return;
    }
    navigateToRoute('subjects');
  };

  const handleOpenSubmissionsFromDashboard = (
    statusFilter: SubmissionStatusFilter,
    academicYear = 'ALL'
  ) => {
    setSubmissionsStatusFilter(statusFilter);
    setSubmissionsAcademicYearFilter(academicYear || 'ALL');
    setSubmissionsFilterNonce((n) => n + 1);
    navigateToRoute('submissions');
  };

  const handleLoginSuccess = (loggedIn: AuthUser) => {
    setUser(loggedIn);
    setActiveRoute('dashboard');
    try {
      sessionStorage.setItem(ROUTE_STORAGE_KEY, 'dashboard');
    } catch {
      // Ignore
    }
  };

  const handleLogout = () => {
    void clearStoredSession();
    setUser(null);
    setActiveRoute('dashboard');
  };

  // Repository & Cloud Sync mutations
  const handleSaveBatchAndSubjects = async (batch: CurriculumBatch, extracted: Subject[]) => {
    if (!user) return;
    await syncEngine.saveBatchWithSync(batch, user);
    if (extracted.length > 0) {
      await syncEngine.saveSubjectsBulkWithSync(extracted, user);
    }
    const [b, s] = await Promise.all([examRepository.listBatches(), examRepository.listSubjects()]);
    setBatches(b);
    setSubjects(s);
  };

  const handleSaveSubject = async (subject: Subject) => {
    if (!user) return;
    await syncEngine.saveSubjectWithSync(subject, user);
    setSubjects(await examRepository.listSubjects());
  };

  const handleDeleteSubject = async (subjectId: string) => {
    if (!user) return;
    await syncEngine.deleteSubjectWithSync(subjectId, user);
    setSubjects(await examRepository.listSubjects());
  };

  const handleDeleteBatch = async (batchId: string) => {
    if (!user) return;
    await syncEngine.deleteBatchWithSync(batchId, user);
    setBatches(await examRepository.listBatches());
  };

  const handlePublishSubjects = async (subjectIds: string[], batchId?: string) => {
    if (!user) return;
    const now = new Date().toISOString();
    const toUpdate = subjects
      .filter((s) => subjectIds.includes(s.id))
      .map((s) => ({ ...s, published: true, updatedAt: now }));
    if (toUpdate.length > 0) {
      await syncEngine.saveSubjectsBulkWithSync(toUpdate, user);
    }
    if (batchId) {
      const targetBatch = batches.find((b) => b.id === batchId);
      if (targetBatch) {
        await syncEngine.saveBatchWithSync(
          {
            ...targetBatch,
            status: 'published',
            publishedAt: now,
          },
          user
        );
      }
    }
    const [b, s] = await Promise.all([examRepository.listBatches(), examRepository.listSubjects()]);
    setBatches(b);
    setSubjects(s);
  };

  const handleSaveAllocation = async (allocation: SubjectAllocation) => {
    if (!user) return;
    await syncEngine.saveAllocationWithSync(allocation, user);
    setAllocations(await examRepository.listAllocations());
  };

  const handleDeleteAllocation = async (id: string) => {
    if (!user) return;
    await syncEngine.deleteAllocationWithSync(id, user);
    setAllocations(await examRepository.listAllocations());
  };

  const handleSaveFacultyProfile = async (profile: FacultyProfile) => {
    if (!user || user.role !== 'admin') return;
    await syncEngine.saveFacultyProfileWithSync(profile, user);
    setFacultyProfiles(await examRepository.listFacultyProfiles());
  };

  const handleImportFacultyProfiles = async (profiles: FacultyProfile[]) => {
    if (!user || user.role !== 'admin') return;
    await syncEngine.saveFacultyProfilesBulkWithSync(profiles, user);
    setFacultyProfiles(await examRepository.listFacultyProfiles());
  };

  const handleSyncRegisteredFaculty = async (): Promise<{ imported: number; linked: number }> => {
    if (!user || user.role !== 'admin') return { imported: 0, linked: 0 };
    const result = await syncEngine.syncRegisteredFacultyUsers(facultyProfiles, user);
    setFacultyProfiles(await examRepository.listFacultyProfiles());
    return result;
  };

  const handleCurriculumSynced = useCallback(
    (nextSubjects: Subject[], nextBatches?: CurriculumBatch[]) => {
      setSubjects(nextSubjects);
      if (nextBatches) setBatches(nextBatches);
    },
    []
  );

  const handleRegistrySynced = useCallback(
    (nextSubjects: Subject[], nextActivations: SubjectActivation[]) => {
      setSubjects(nextSubjects);
      setSubjectActivations(nextActivations);
    },
    []
  );

  const handleSaveAllocationDraft = async (draft: AllocationDraft) => {
    if (!user || user.role !== 'admin') return;
    await syncEngine.saveAllocationDraftWithSync(draft, user);
    setAllocationDrafts(await examRepository.listAllocationDrafts());
  };

  const handleDeleteAllocationDraft = async (contextKey: string) => {
    if (!user || user.role !== 'admin') return;
    await syncEngine.deleteAllocationDraftWithSync(contextKey, user);
    setAllocationDrafts(await examRepository.listAllocationDrafts());
  };

  const handlePublishAllocationContext = async (params: {
    context: ResolvedAllocationContext;
    contextSubjects: Subject[];
    entries: AllocationDraftEntry[];
    notes?: string;
  }) => {
    if (!user || user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can publish allocations.');
    }
    const result = await syncEngine.publishAllocationContextWithSync({
      ...params,
      facultyProfiles,
      existingAllocations: allocations,
      existingHistory: allocationHistory,
      allSubjects: subjects,
      subjectActivations,
      adminUser: user,
    });
    const [nextAllocs, nextDrafts, nextHist] = await Promise.all([
      examRepository.listAllocations(),
      examRepository.listAllocationDrafts(),
      examRepository.listAllocationHistory(),
    ]);
    setAllocations(nextAllocs);
    setAllocationDrafts(nextDrafts);
    setAllocationHistory(nextHist);
    return result;
  };

  const handlePersistImportedAllocations = async (
    recordsToWrite: SubjectAllocation[],
    deleteInvalidIds: string[] = []
  ) => {
    if (!user || user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can import subject allotments.');
    }
    const result = await syncEngine.persistImportedAllocationsWithSync(
      recordsToWrite,
      user,
      deleteInvalidIds
    );
    setAllocations(result.verifiedAllocations);
    return result;
  };

  const handleSaveSubjectMapping = async (mapping: CurriculumSubjectMapping) => {
    if (!user || user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can save curriculum subject mappings.');
    }
    await syncEngine.saveSubjectMappingWithSync(mapping, user);
    setSubjectMappings(await examRepository.listSubjectMappings());
  };

  const handleCleanupAndReconcileAllocations = useCallback(async () => {
    if (!user || user.role !== 'admin') {
      return {
        deletedCount: 0,
        updatedTheoryCount: 0,
        cleanedDraftsCount: 0,
        cloudVerified: false,
      };
    }
    const audit = auditPersistedAllocations({
      allocations,
      allocationDrafts,
      subjects,
      savedMappings: subjectMappings,
      adminUser: user,
    });
    if (!audit.hasIssues) {
      return {
        deletedCount: 0,
        updatedTheoryCount: 0,
        cleanedDraftsCount: 0,
        cloudVerified: isCloudSyncEnabled(user),
      };
    }
    const res = await syncEngine.cleanupAndReconcilePersistedAllocationsWithSync({
      invalidAllocationIdsToDelete: audit.invalidAllocationIdsToDelete,
      autoLinkedTheoryUpdates: audit.autoLinkedTheoryUpdates,
      cleanedDrafts: audit.cleanedDrafts,
      adminUser: user,
    });
    setAllocations(res.verifiedAllocations);
    if (res.cleanedDraftsCount > 0) {
      setAllocationDrafts(await examRepository.listAllocationDrafts());
    }
    return {
      deletedCount: res.deletedCount,
      updatedTheoryCount: res.updatedTheoryCount,
      cleanedDraftsCount: res.cleanedDraftsCount,
      cloudVerified: res.cloudVerified,
    };
  }, [user, allocations, allocationDrafts, subjects, subjectMappings]);

  // Automatically audit & clean any stale Practical / Research Project allocations or unlinked
  // Theory allocations when Admin loads existing data (preserving all valid data & curriculum).
  useEffect(() => {
    if (loading || !user || user.role !== 'admin') return;
    if (allocations.length === 0 && allocationDrafts.length === 0) return;

    const audit = auditPersistedAllocations({
      allocations,
      allocationDrafts,
      subjects,
      savedMappings: subjectMappings,
      adminUser: user,
    });
    if (!audit.hasIssues) return;

    const fingerprint = [
      audit.invalidAllocationIdsToDelete.sort().join(','),
      audit.autoLinkedTheoryUpdates.map((a) => `${a.id}:${a.subjectId}`).sort().join(','),
      audit.cleanedDrafts.map((d) => d.id).sort().join(','),
    ].join('||');
    if (lastAutoAuditKeyRef.current === fingerprint) return;
    lastAutoAuditKeyRef.current = fingerprint;

    void handleCleanupAndReconcileAllocations();
  }, [
    loading,
    user,
    allocations,
    allocationDrafts,
    subjects,
    subjectMappings,
    handleCleanupAndReconcileAllocations,
  ]);

  const handlePublishImportedAllocations = async (params: {
    targetAllocations: SubjectAllocation[];
    notes?: string;
  }) => {
    if (!user || user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can publish faculty allocations.');
    }
    const result = await syncEngine.publishImportedAllocationsWithSync({
      targetAllocations: params.targetAllocations,
      facultyProfiles,
      subjects,
      existingAllocations: allocations,
      existingHistory: allocationHistory,
      subjectActivations,
      adminUser: user,
      notes: params.notes,
    });
    const [nextAllocs, nextHist] = await Promise.all([
      examRepository.listAllocations(),
      examRepository.listAllocationHistory(),
    ]);
    setAllocations(nextAllocs);
    setAllocationHistory(nextHist);
    return result;
  };

  const handleReassignFacultyAllocation = async (params: {
    allocation: SubjectAllocation;
    newFaculty: FacultyProfile | null;
    reason?: string;
  }) => {
    if (!user || user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can reassign faculty allocations.');
    }
    const result = await syncEngine.reassignFacultyAllocationWithSync({
      allocation: params.allocation,
      newFaculty: params.newFaculty,
      subjects,
      existingAllocations: allocations,
      existingHistory: allocationHistory,
      adminUser: user,
      reason: params.reason,
    });
    const [nextAllocs, nextHist] = await Promise.all([
      examRepository.listAllocations(),
      examRepository.listAllocationHistory(),
    ]);
    setAllocations(nextAllocs);
    setAllocationHistory(nextHist);
    return result;
  };

  const handleUnpublishAllocations = async (params: {
    targetAllocations: SubjectAllocation[];
    notes?: string;
  }) => {
    if (!user || user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can unpublish faculty allocations.');
    }
    const result = await syncEngine.unpublishAllocationsWithSync({
      targetAllocations: params.targetAllocations,
      subjects,
      existingHistory: allocationHistory,
      adminUser: user,
      notes: params.notes,
    });
    const [nextAllocs, nextHist] = await Promise.all([
      examRepository.listAllocations(),
      examRepository.listAllocationHistory(),
    ]);
    setAllocations(nextAllocs);
    setAllocationHistory(nextHist);
    return result;
  };

  const runBackgroundAutoVerification = useCallback(
    async (
      savedRecord: QuestionRecord,
      subject: Subject,
      actor: AuthUser,
      expectedInputHash: string,
      jobId: string,
      supersededByAction: 'question_edited' | 'mapping_corrected'
    ) => {
      if (activeAutoVerifyJobsRef.current.has(jobId)) {
        return;
      }
      activeAutoVerifyJobsRef.current.add(jobId);

      try {
        const allLatestQuestions = await examRepository.listQuestions();
        const subjectQuestions = allLatestQuestions.filter(
          (item) => item.subjectId === subject.id && !item.archived
        );

        const verification = await verifyQuestionAlignment(
          {
            id: savedRecord.id,
            text: savedRecord.text,
            formattedHtml: savedRecord.formattedHtml,
            marks: savedRecord.marks,
            questionFormat: savedRecord.questionFormat,
            mcqOptions: savedRecord.mcqOptions,
            correctOption: savedRecord.correctOption,
            questionType: savedRecord.questionType,
            unitNumber: savedRecord.unitNumber,
            topicId: savedRecord.topicId,
            topicTitle: savedRecord.topicTitle,
            slo: savedRecord.slo,
            cloId: savedRecord.cloId,
            cloCode: savedRecord.cloCode,
            assessmentLevel: savedRecord.assessmentLevel,
            existingVerification: savedRecord.verification,
          },
          subject,
          subjectQuestions,
          { supersededByAction }
        );

        // Race-condition guard: re-read latest record and discard stale result if question was edited mid-job
        const postJobQuestions = await examRepository.listQuestions();
        const latestRecord = postJobQuestions.find((item) => item.id === savedRecord.id);
        if (!latestRecord) return;

        const latestHash = computeVerificationInputHash(
          {
            text: latestRecord.text,
            formattedHtml: latestRecord.formattedHtml,
            questionFormat: latestRecord.questionFormat,
            mcqOptions: latestRecord.mcqOptions,
            correctOption: latestRecord.correctOption,
            unitNumber: latestRecord.unitNumber,
            topicId: latestRecord.topicId,
            topicTitle: latestRecord.topicTitle,
            slo: latestRecord.slo,
            cloId: latestRecord.cloId,
            cloCode: latestRecord.cloCode,
            assessmentLevel: latestRecord.assessmentLevel,
            marks: latestRecord.marks,
          },
          subject
        );
        if (latestHash !== expectedInputHash) {
          return;
        }

        const mergedVerification = reconcileVerificationRecord({
          ...verification,
          history: verification.history ?? latestRecord.verification?.history,
        });

        await syncEngine.saveQuestionWithSync(
          {
            ...latestRecord,
            verification: mergedVerification,
            updatedAt: new Date().toISOString(),
          },
          actor
        );
        setQuestions(await examRepository.listQuestions());
      } catch {
        // Question remains safely persisted even if background verification throws unexpectedly
      } finally {
        activeAutoVerifyJobsRef.current.delete(jobId);
      }
    },
    []
  );

  const handleSaveQuestion = async (q: QuestionRecord) => {
    if (!user) return;
    const prevRecord = questions.find((item) => item.id === q.id);
    const subject = subjects.find((s) => s.id === q.subjectId);
    const autoEval = evaluateAutoVerificationNeed(q, prevRecord, subject);

    if (autoEval.shouldVerify && subject) {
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

      // Save immediately with 'Verification in Progress' so the question is never lost
      // and never temporarily displays stale Review Recommended / Mismatch / Retained status.
      const priorVerification = prevRecord?.verification ?? q.verification;
      const inProgressVerification = buildInProgressVerification({
        inputHash: autoEval.inputHash,
        jobId: autoEval.jobId,
        curriculumRef,
        priorVerification,
        supersededByAction: autoEval.supersededByAction,
      });

      const savedWithInProgress = await syncEngine.saveQuestionWithSync(
        {
          ...q,
          verification: inProgressVerification,
        },
        user
      );
      setQuestions(await examRepository.listQuestions());

      // Automatically initiate deduplicated background verification right after successful save
      void runBackgroundAutoVerification(
        savedWithInProgress,
        subject,
        user,
        autoEval.inputHash,
        autoEval.jobId,
        autoEval.supersededByAction
      );
      return;
    }

    const prepared: QuestionRecord = {
      ...q,
      verification: q.verification ? reconcileVerificationRecord(q.verification) : q.verification,
    };
    await syncEngine.saveQuestionWithSync(prepared, user);
    setQuestions(await examRepository.listQuestions());
  };

  const handleSaveQuestionsBulk = async (
    newQuestions: QuestionRecord[],
    subjectId: string
  ): Promise<{
    savedQuestions: QuestionRecord[];
    failed: { question: QuestionRecord; error: string }[];
  }> => {
    if (!user) {
      return {
        savedQuestions: [],
        failed: newQuestions.map((question) => ({ question, error: 'Not signed in.' })),
      };
    }
    const result = await syncEngine.saveQuestionsBulkWithSync(
      newQuestions,
      user,
      subjectId,
      allocations
    );
    setQuestions(await examRepository.listQuestions());
    return result;
  };

  const refreshImportAndQuestionState = useCallback(async () => {
    const [latestJobs, latestQs] = await Promise.all([
      examRepository.listImportJobs(),
      examRepository.listQuestions(),
    ]);
    setImportJobs(latestJobs);
    setQuestions(latestQs);
  }, []);

  const handleStartImportJob = async (job: ImportJobRecord, subject: Subject) => {
    if (!user) return;
    const savedJob = await syncEngine.saveImportJobWithSync(job, user);
    prevImportJobActiveRef.current.set(savedJob.id, savedJob.questionIds.length > 0);
    setImportJobs(await examRepository.listImportJobs());

    // Immediately show required clear non-blocking confirmation notification
    if (savedJob.importedCount > 0) {
      setImportNotifications((prev) => {
        const infoNote: ImportBannerNotification = {
          id: generateId('notif'),
          jobId: savedJob.id,
          variant: 'info',
          title: `Import Saved – ${savedJob.subjectCode} (Section ${savedJob.section})`,
          message: IMPORT_CONFIRMATION_MESSAGE,
          createdAt: new Date().toISOString(),
        };
        return [infoNote, ...prev.filter((n) => n.jobId !== savedJob.id)].slice(0, 4);
      });

      await dispatchImportJobVerification({
        job: savedJob,
        subject,
        user,
        mode: 'start',
        onProgressTick: refreshImportAndQuestionState,
      });
    }
  };

  const handleRetryImportJobVerification = async (job: ImportJobRecord) => {
    if (!user) return;
    const subject = subjects.find((s) => s.id === job.subjectId);
    if (!subject) {
      throw new Error('Subject curriculum record not found for this import job.');
    }
    prevImportJobActiveRef.current.set(job.id, true);
    await dispatchImportJobVerification({
      job,
      subject,
      user,
      mode: 'retry',
      onProgressTick: refreshImportAndQuestionState,
    });
  };

  const handleOpenImportJobDetail = (jobId: string) => {
    setSelectedImportJobId(jobId);
    navigateToRoute('import-activity');
  };

  const handleDismissImportNotification = (notificationId: string) => {
    setImportNotifications((prev) => prev.filter((n) => n.id !== notificationId));
  };

  const handleDeleteQuestion = async (id: string) => {
    if (!user) return;
    const target = questions.find((q) => q.id === id);
    if (target && target.usedInSubmissionIds.length > 0) {
      // Historical protection: never hard-delete a question already used in submitted papers
      await syncEngine.saveQuestionWithSync(
        {
          ...target,
          archived: true,
          updatedAt: new Date().toISOString(),
        },
        user
      );
    } else {
      await syncEngine.deleteQuestionWithSync(id, user);
    }
    setQuestions(await examRepository.listQuestions());
  };

  const handleSaveDraftWithSync = async (
    draft: DraftPaper,
    localBaseRevision: number,
    options?: { forceOverwrite?: boolean }
  ): Promise<DraftSyncOutcome> => {
    if (!user) {
      return { state: 'sync_failed', draft, error: 'Not signed in.' };
    }
    const outcome = await syncEngine.saveDraftWithSync(draft, user, localBaseRevision, options);
    setDrafts(await examRepository.listDrafts());
    return outcome;
  };

  const handleSubmitPaper = async (
    submission: SubmittedPaper,
    activeDraft: DraftPaper,
    usedQuestionIds: string[]
  ) => {
    if (!user) return;
    const idSet = new Set(usedQuestionIds);
    const updatedQs = questions
      .filter((q) => idSet.has(q.id))
      .map((q) => ({
        ...q,
        usedInSubmissionIds: q.usedInSubmissionIds.includes(submission.id)
          ? q.usedInSubmissionIds
          : [...q.usedInSubmissionIds, submission.id],
      }));

    await syncEngine.submitPaperWithSync(submission, activeDraft, updatedQs, user);

    const [subs, drs, qs] = await Promise.all([
      examRepository.listSubmissions(),
      examRepository.listDrafts(),
      examRepository.listQuestions(),
    ]);
    setSubmissions(subs);
    setDrafts(drs);
    setQuestions(qs);
  };

  const handleStartReviewSubmission = async (submission: SubmittedPaper, note?: string) => {
    if (!user || user.role !== 'admin') return;
    await syncEngine.startReviewSubmission(submission, user, note);
    setSubmissions(await examRepository.listSubmissions());
  };

  const handleApproveSubmission = async (submission: SubmittedPaper, note?: string) => {
    if (!user || user.role !== 'admin') return;
    await syncEngine.approveSubmission(submission, user, note);
    setSubmissions(await examRepository.listSubmissions());
  };

  const handleReopenSubmission = async (submission: SubmittedPaper, note: string) => {
    if (!user || user.role !== 'admin') return;
    await syncEngine.reopenPaperForCorrection(submission, user, note);
    const [subs, drs] = await Promise.all([
      examRepository.listSubmissions(),
      examRepository.listDrafts(),
    ]);
    setSubmissions(subs);
    setDrafts(drs);
  };

  const handleSaveSettings = async (updated: InstitutionalSettings) => {
    if (!user) return;
    const canonicalSettings: InstitutionalSettings = {
      ...DEFAULT_SETTINGS,
      ...updated,
      institutionName: INSTITUTIONAL_PAPER_IDENTITY.institutionName,
      universityName: INSTITUTIONAL_PAPER_IDENTITY.universityName,
      campusLocation: INSTITUTIONAL_PAPER_IDENTITY.campusLocation,
      footerLeftText: INSTITUTIONAL_PAPER_IDENTITY.footerLeftText,
      footerRightText: INSTITUTIONAL_PAPER_IDENTITY.footerRightText,
      srmLogoDataUrl: null,
      collegeLogoDataUrl: null,
    };
    await syncEngine.saveSettingsWithSync(canonicalSettings, user);
    setSettings(canonicalSettings);
  };

  const handleSaveAcademicYear = async (
    record: AcademicYearRecord,
    onStage?: (stage: 'saving' | 'verifying') => void
  ) => {
    if (!user || user.role !== 'admin') {
      throw new Error('Only Sessional Committee administrators can manage Academic Years.');
    }
    const result = await syncEngine.saveAcademicYearWithReadback({
      record,
      existingRecords: academicYears,
      user,
      onStage,
    });
    // Immediately update shared application-level Academic Years state from verified readback
    setAcademicYears(result.academicYears);

    // Sync institutional defaultAcademicYear only when Admin explicitly designates a new Current Academic Year
    if (result.saved.isCurrent && result.saved.name !== settings.defaultAcademicYear) {
      await handleSaveSettings({
        ...settings,
        defaultAcademicYear: result.saved.name,
        updatedAt: new Date().toISOString(),
      });
    }

    return {
      saved: result.saved,
      academicYears: result.academicYears,
      serverConfirmed: result.serverConfirmed,
    };
  };

  if (!user) {
    return <LoginPage onLoginSuccess={handleLoginSuccess} />;
  }

  const pageMeta: Record<PortalRoute, { title: string; subtitle?: string }> = {
    dashboard:
      user.role === 'faculty'
        ? {
            title: 'Faculty Dashboard',
            subtitle:
              'Manage subject-wise question banks and prepare internal examination question papers.',
          }
        : {
            title: 'Admin Dashboard',
            subtitle: 'Academic administration and examination management.',
          },
    curriculum: {
      title: 'Academic Curriculum',
      subtitle: 'Upload, inspect, correct, and publish curriculum master data',
    },
    subjects: {
      title: 'Subject Management',
      subtitle:
        'Consolidated Theory Subject Registry linked to Academic Curriculum with semester-wise Active/Inactive control',
    },
    'faculty-master': {
      title: 'Faculty Master',
    },
    'faculty-accounts': {
      title: 'Faculty Account Status',
    },
    'faculty-allocation': {
      title: 'Faculty Allocation',
      subtitle:
        'Assign primary faculty per academic context, carry forward prior terms, publish access, and audit history',
    },
    'data-import': {
      title: 'Faculty & Allocation Data Import',
      subtitle:
        'Validate institutional JSON/CSV rosters, prevent duplicates, review unresolved identities, and stage unpublished allocation drafts',
    },
    'exam-pattern': {
      title: 'Examination Management',
      subtitle: 'Credit-based examination rules, unit allocations & sessional blueprints',
    },
    'question-bank': {
      title: user.role === 'faculty' ? 'Question Bank' : 'Department Question Bank',
      subtitle: 'Create, manage and review questions with curriculum alignment',
    },
    'import-activity': {
      title: 'Import Activity',
      subtitle:
        'Track Excel bulk question imports, background Smart Question Alignment verification progress, and detailed results',
    },
    'paper-builder': {
      title: 'Question Paper Builder',
      subtitle: 'Structured sessional workspace with LOCF mapping and live validation',
    },
    submissions:
      user.role === 'faculty'
        ? {
            title: 'Question Paper Submissions',
            subtitle: 'Preserved question papers submitted directly to the Sessional Committee',
          }
        : {
            title: 'Question Paper Submissions',
            subtitle:
              'Track, review and manage faculty question paper submissions across academic years and examination cycles.',
          },
  };

  const meta = pageMeta[safeRoute];
  const userFacultyKey = facultyIdKey(user.facultyCode || user.username);
  const facultyOwnSubmissions = submissions.filter(
    (s) =>
      (s.ownerUid && s.ownerUid === user.id) ||
      s.facultyUsername === user.username ||
      (userFacultyKey && facultyIdKey(s.facultyUsername) === userFacultyKey)
  );
  const facultyOwnDrafts = drafts.filter(
    (d) =>
      (d.ownerUid && d.ownerUid === user.id) ||
      d.createdBy === user.username ||
      (userFacultyKey && facultyIdKey(d.createdBy) === userFacultyKey)
  );
  // Strict published-allocation + Active-subject scope for Faculty Portal active workflows
  // (Historical submissions remain preserved & accessible via SubmissionsView)
  const facultyAllocatedSubjects =
    user.role === 'faculty'
      ? resolveFacultyAllocatedSubjects(user, subjects, allocations, subjectActivations)
          .allocatedSubjects
      : subjects;

  // Scope visible import jobs: Faculty sees their own jobs; Admin sees all departmental import jobs
  const visibleImportJobs =
    user.role === 'admin'
      ? importJobs
      : importJobs.filter(
          (job) =>
            job.ownerUid === user.id ||
            job.facultyUsername === user.username ||
            (userFacultyKey && facultyIdKey(job.facultyId) === userFacultyKey)
        );

  const activeImportCount = visibleImportJobs.filter((job) => {
    const live =
      job.questionIds.length > 0 && job.questionIds.some((id) => questions.some((q) => q.id === id))
        ? computeImportJobProgressFromQuestions(job, questions)
        : null;
    return isImportJobActive({
      importStatus: job.importStatus,
      verificationStatus: live ? live.verificationStatus : job.verificationStatus,
    });
  }).length;

  return (
    <PortalShell
      user={user}
      activeRoute={safeRoute}
      onNavigate={(route) => {
        if (route === 'import-activity') setSelectedImportJobId(null);
        handleNavigate(route);
      }}
      onLogout={handleLogout}
      pageTitle={meta.title}
      pageSubtitle={meta.subtitle}
      hidePageHeader={
        (user.role === 'faculty' && safeRoute === 'paper-builder') ||
        (user.role === 'admin' && safeRoute === 'faculty-accounts')
      }
      submissionCount={user.role === 'faculty' ? facultyOwnSubmissions.length : submissions.length}
      activeImportCount={activeImportCount}
      topBanner={
        <ActiveImportProgressBar
          importJobs={visibleImportJobs}
          questions={questions}
          notifications={importNotifications}
          onOpenJobDetail={handleOpenImportJobDetail}
          onDismissNotification={handleDismissImportNotification}
        />
      }
    >
      {storageError ? (
        <div className="glass-panel rounded-3xl p-6 text-sm text-red-700">
          <strong>Storage Error:</strong> {storageError}
        </div>
      ) : loading ? (
        <div className="glass-panel rounded-3xl p-8 space-y-3 animate-pulse">
          <div className="h-5 w-48 rounded-lg bg-white/80" />
          <div className="h-32 w-full rounded-2xl bg-white/60" />
        </div>
      ) : user.role === 'faculty' ? (
        <>
          {safeRoute === 'dashboard' && (
            <FacultyDashboard
              academicYears={academicYears}
              subjects={facultyAllocatedSubjects}
              questions={questions}
              drafts={facultyOwnDrafts}
              submissions={facultyOwnSubmissions}
              onManageBank={(subId) => {
                setSelectedSubjectId(subId);
                handleNavigate('question-bank');
              }}
              onPreparePaper={(subId, sessional) => {
                setSelectedSubjectId(subId);
                setSelectedSessional(sessional);
                handleNavigate('paper-builder');
              }}
              onNavigateSubmissions={() => handleNavigate('submissions')}
            />
          )}

          {safeRoute === 'question-bank' && (
            <QuestionBankView
              user={user}
              academicYears={academicYears}
              subjects={facultyAllocatedSubjects}
              questions={questions}
              importJobs={visibleImportJobs}
              loading={loading}
              loadError={storageError}
              selectedSubjectId={selectedSubjectId}
              onSelectSubjectId={setSelectedSubjectId}
              onSaveQuestion={handleSaveQuestion}
              onSaveQuestionsBulk={handleSaveQuestionsBulk}
              onStartImportJob={handleStartImportJob}
              onOpenImportJobDetail={handleOpenImportJobDetail}
              onDeleteQuestion={handleDeleteQuestion}
              onOpenPaperBuilder={(subId) => {
                setSelectedSubjectId(subId);
                handleNavigate('paper-builder');
              }}
            />
          )}

          {safeRoute === 'import-activity' && (
            <ImportActivityView
              user={user}
              subjects={facultyAllocatedSubjects}
              questions={questions}
              importJobs={visibleImportJobs}
              selectedJobId={selectedImportJobId}
              onSelectJobId={setSelectedImportJobId}
              onRetryFailedVerification={handleRetryImportJobVerification}
              onSaveQuestion={handleSaveQuestion}
              onOpenQuestionBankSubject={(subId) => {
                setSelectedSubjectId(subId);
                handleNavigate('question-bank');
              }}
            />
          )}

          {safeRoute === 'paper-builder' && (
            <QuestionPaperBuilder
              user={user}
              settings={settings}
              academicYears={academicYears}
              subjects={facultyAllocatedSubjects}
              allocations={allocations}
              questions={questions}
              drafts={drafts}
              submissions={submissions}
              selectedSubjectId={selectedSubjectId}
              selectedSessional={selectedSessional}
              onSelectSubjectId={setSelectedSubjectId}
              onSelectSessional={setSelectedSessional}
              onSaveDraftWithSync={handleSaveDraftWithSync}
              onSaveQuestion={handleSaveQuestion}
              onSubmitPaper={handleSubmitPaper}
              onGoToSubmissions={() => handleNavigate('submissions')}
              onBackToSubjects={() => handleNavigate('question-bank')}
            />
          )}

          {safeRoute === 'submissions' && (
            <SubmissionsView
              user={user}
              settings={settings}
              academicYears={academicYears}
              submissions={submissions}
              mode="faculty"
            />
          )}
        </>
      ) : (
        <>
          {safeRoute === 'dashboard' && (
            <AdminDashboard
              academicYears={academicYears}
              batches={batches}
              subjects={subjects}
              allocations={allocations}
              questions={questions}
              submissions={submissions}
              settings={settings}
              onNavigate={(r) => handleNavigate(r)}
              onOpenSubjects={handleOpenSubjectsFromDashboard}
              onOpenSubmissions={handleOpenSubmissionsFromDashboard}
            />
          )}

          {safeRoute === 'curriculum' && (
            <AdminCurriculumModule
              user={user}
              settings={settings}
              academicYears={academicYears}
              batches={batches}
              subjects={subjects}
              allocations={allocations}
              questions={questions}
              drafts={drafts}
              submissions={submissions}
              subjectMappings={subjectMappings}
              onSaveBatchAndSubjects={handleSaveBatchAndSubjects}
              onSaveSubject={handleSaveSubject}
              onDeleteSubject={handleDeleteSubject}
              onPublishSubjects={handlePublishSubjects}
              onDeleteBatch={handleDeleteBatch}
              onCurriculumSynced={handleCurriculumSynced}
            />
          )}

          {safeRoute === 'subjects' && (
            <AdminSubjectsView
              user={user}
              settings={settings}
              academicYears={academicYears}
              batches={batches}
              subjects={subjects}
              subjectActivations={subjectActivations}
              allocations={allocations}
              allocationDrafts={allocationDrafts}
              questions={questions}
              drafts={drafts}
              submissions={submissions}
              subjectMappings={subjectMappings}
              onSaveSubject={handleSaveSubject}
              onSaveAcademicYear={handleSaveAcademicYear}
              onRegistrySynced={handleRegistrySynced}
              onNavigateCurriculum={() => handleNavigate('curriculum')}
              onOpenFacultyAllocation={() => handleNavigate('faculty-allocation')}
            />
          )}

          {safeRoute === 'faculty-master' && (
            <AdminFacultyMasterView
              user={user}
              facultyProfiles={facultyProfiles}
              allocations={allocations}
              cloudSyncEnabled={isCloudSyncEnabled(user)}
              onSaveFacultyProfile={handleSaveFacultyProfile}
              onImportFacultyProfiles={handleImportFacultyProfiles}
              onSyncRegisteredFaculty={handleSyncRegisteredFaculty}
            />
          )}

          {safeRoute === 'faculty-accounts' && (
            <AdminFacultyAccountStatusView
              user={user}
              facultyProfiles={facultyProfiles}
              cloudSyncEnabled={isCloudSyncEnabled(user)}
              onSaveFacultyProfile={handleSaveFacultyProfile}
              onRefreshProfiles={async () => {
                if (isCloudSyncEnabled(user)) {
                  await syncEngine.pullFromCloud(user);
                }
                await loadAllData();
              }}
            />
          )}

          {safeRoute === 'faculty-allocation' && (
            <AdminFacultyAllocationView
              user={user}
              academicYears={academicYears}
              batches={batches}
              subjects={subjects}
              subjectActivations={subjectActivations}
              facultyProfiles={facultyProfiles}
              allocations={allocations}
              allocationDrafts={allocationDrafts}
              allocationHistory={allocationHistory}
              subjectMappings={subjectMappings}
              onSaveAllocation={handleSaveAllocation}
              onSaveSubjectMapping={handleSaveSubjectMapping}
              onCleanupAllocations={handleCleanupAndReconcileAllocations}
              onPersistImportedAllocations={handlePersistImportedAllocations}
              onReloadAllocations={setAllocations}
              onPublishImportedAllocations={handlePublishImportedAllocations}
              onReassignFacultyAllocation={handleReassignFacultyAllocation}
              onUnpublishAllocations={handleUnpublishAllocations}
              onSaveAllocationDraft={handleSaveAllocationDraft}
              onDeleteAllocationDraft={handleDeleteAllocationDraft}
              onPublishAllocationContext={handlePublishAllocationContext}
              onOpenFacultyMaster={() => handleNavigate('faculty-master')}
              onOpenCurriculum={() => handleNavigate('curriculum')}
            />
          )}

          {safeRoute === 'data-import' && (
            <AdminDataImportView
              user={user}
              academicYears={academicYears}
              batches={batches}
              subjects={subjects}
              facultyProfiles={facultyProfiles}
              allocations={allocations}
              allocationDrafts={allocationDrafts}
              allocationHistory={allocationHistory}
              subjectMappings={subjectMappings}
              onSaveSubjectMapping={handleSaveSubjectMapping}
              onCleanupAllocations={handleCleanupAndReconcileAllocations}
              onImportFacultyProfiles={handleImportFacultyProfiles}
              onPersistImportedAllocations={handlePersistImportedAllocations}
              onReloadAllocations={setAllocations}
              onSaveAllocationDraft={handleSaveAllocationDraft}
              onOpenFacultyMaster={() => handleNavigate('faculty-master')}
              onOpenFacultyAllocation={() => handleNavigate('faculty-allocation')}
              onOpenCurriculum={() => handleNavigate('curriculum')}
            />
          )}

          {safeRoute === 'exam-pattern' && (
            <AdminExamPatternView
              settings={settings}
              academicYears={academicYears}
              onSaveSettings={handleSaveSettings}
            />
          )}

          {safeRoute === 'question-bank' && (
            <QuestionBankView
              user={user}
              academicYears={academicYears}
              subjects={subjects}
              questions={questions}
              importJobs={visibleImportJobs}
              loading={loading}
              loadError={storageError}
              selectedSubjectId={selectedSubjectId}
              onSelectSubjectId={setSelectedSubjectId}
              onSaveQuestion={handleSaveQuestion}
              onSaveQuestionsBulk={handleSaveQuestionsBulk}
              onStartImportJob={handleStartImportJob}
              onOpenImportJobDetail={handleOpenImportJobDetail}
              onDeleteQuestion={handleDeleteQuestion}
            />
          )}

          {safeRoute === 'import-activity' && (
            <ImportActivityView
              user={user}
              subjects={subjects}
              questions={questions}
              importJobs={visibleImportJobs}
              selectedJobId={selectedImportJobId}
              onSelectJobId={setSelectedImportJobId}
              onRetryFailedVerification={handleRetryImportJobVerification}
              onSaveQuestion={handleSaveQuestion}
              onOpenQuestionBankSubject={(subId) => {
                setSelectedSubjectId(subId);
                handleNavigate('question-bank');
              }}
            />
          )}

          {safeRoute === 'submissions' && (
            <SubmissionsView
              user={user}
              settings={settings}
              academicYears={academicYears}
              batches={batches}
              subjects={subjects}
              allocations={allocations}
              submissions={submissions}
              mode="admin"
              initialStatusFilter={submissionsStatusFilter}
              initialAcademicYearFilter={submissionsAcademicYearFilter}
              filterNonce={submissionsFilterNonce}
              onStartReviewSubmission={handleStartReviewSubmission}
              onApproveSubmission={handleApproveSubmission}
              onReopenSubmission={handleReopenSubmission}
              onOpenAllocations={() => handleNavigate('faculty-allocation')}
              onOpenCurriculum={() => handleNavigate('curriculum')}
            />
          )}
        </>
      )}
    </PortalShell>
  );
}

export default App;

