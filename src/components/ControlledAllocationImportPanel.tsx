import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Play,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AuthUser, SubjectAllocation } from '../types/exam';
import {
  executeControlledAllocationBatch,
  prepareControlledAllocationImport,
  verifyFinalControlledImportFromServer,
  type ControlledBatchExecutionResult,
  type ControlledImportFinalVerification,
  type ControlledImportValidationPlan,
} from '../services/syncEngine';

interface ControlledAllocationImportPanelProps {
  user: AuthUser;
  open: boolean;
  onClose: () => void;
  onSyncReloadedAllocations?: (reloaded: SubjectAllocation[]) => void;
}

export const ControlledAllocationImportPanel: React.FC<ControlledAllocationImportPanelProps> = ({
  user,
  open,
  onClose,
  onSyncReloadedAllocations,
}) => {
  const [preparing, setPreparing] = useState(false);
  const [plan, setPlan] = useState<ControlledImportValidationPlan | null>(null);
  const [prepError, setPrepError] = useState<string | null>(null);

  const [runningPilot, setRunningPilot] = useState(false);
  const [pilotResult, setPilotResult] = useState<ControlledBatchExecutionResult | null>(null);

  const [runningRemaining, setRunningRemaining] = useState(false);
  const [remainingResult, setRemainingResult] = useState<ControlledBatchExecutionResult | null>(
    null
  );

  const [progress, setProgress] = useState<{
    completed: number;
    total: number;
    currentCode: string;
  } | null>(null);

  const [verifyingFinal, setVerifyingFinal] = useState(false);
  const [finalVerification, setFinalVerification] =
    useState<ControlledImportFinalVerification | null>(null);
  const [executionError, setExecutionError] = useState<string | null>(null);

  if (!open) return null;

  const isBusy = preparing || runningPilot || runningRemaining || verifyingFinal;

  const handlePrepare = async () => {
    if (isBusy) return;
    setPreparing(true);
    setPrepError(null);
    setExecutionError(null);
    setPlan(null);
    setPilotResult(null);
    setRemainingResult(null);
    setFinalVerification(null);
    try {
      const nextPlan = await prepareControlledAllocationImport(user);
      setPlan(nextPlan);
    } catch (err) {
      setPrepError(
        err instanceof Error ? err.message : 'Unable to load and validate cleaned import dataset.'
      );
    } finally {
      setPreparing(false);
    }
  };

  const handleRunPilotBatch = async () => {
    if (!plan || isBusy || plan.readyRecords.length === 0) return;
    setRunningPilot(true);
    setExecutionError(null);
    setPilotResult(null);
    setRemainingResult(null);
    setFinalVerification(null);
    const pilotRecords = plan.readyRecords.slice(0, plan.pilotBatchSize);
    try {
      const res = await executeControlledAllocationBatch({
        records: pilotRecords,
        adminUser: user,
        onProgress: setProgress,
      });
      setPilotResult(res);

      // If no remaining records exist and pilot passed completely, run final server verification right away
      if (!res.stoppedOnError && plan.readyRecords.length <= plan.pilotBatchSize) {
        setVerifyingFinal(true);
        try {
          const finalRes = await verifyFinalControlledImportFromServer({
            adminUser: user,
            importedIds: res.verifiedIds,
            subjects: plan.subjectsSnapshot,
            facultyProfiles: plan.facultySnapshot,
          });
          setFinalVerification(finalRes);
          onSyncReloadedAllocations?.(finalRes.reloadedAllocations);
        } finally {
          setVerifyingFinal(false);
        }
      }
    } catch (err) {
      setExecutionError(err instanceof Error ? err.message : 'Pilot batch execution failed.');
    } finally {
      setProgress(null);
      setRunningPilot(false);
    }
  };

  const handleRunRemainingBatch = async () => {
    if (!plan || !pilotResult || pilotResult.failedCount > 0 || isBusy) return;
    const remainingRecords = plan.readyRecords.slice(plan.pilotBatchSize);
    if (remainingRecords.length === 0) return;
    setRunningRemaining(true);
    setExecutionError(null);
    setRemainingResult(null);
    setFinalVerification(null);
    try {
      const res = await executeControlledAllocationBatch({
        records: remainingRecords,
        adminUser: user,
        onProgress: setProgress,
      });
      setRemainingResult(res);

      const allVerifiedIds = [...pilotResult.verifiedIds, ...res.verifiedIds];
      setVerifyingFinal(true);
      try {
        const finalRes = await verifyFinalControlledImportFromServer({
          adminUser: user,
          importedIds: allVerifiedIds,
          subjects: plan.subjectsSnapshot,
          facultyProfiles: plan.facultySnapshot,
        });
        setFinalVerification(finalRes);
        onSyncReloadedAllocations?.(finalRes.reloadedAllocations);
      } finally {
        setVerifyingFinal(false);
      }
    } catch (err) {
      setExecutionError(err instanceof Error ? err.message : 'Remaining batch execution failed.');
    } finally {
      setProgress(null);
      setRunningRemaining(false);
    }
  };

  const handleRunServerReloadOnly = async () => {
    if (!plan || isBusy) return;
    setVerifyingFinal(true);
    setExecutionError(null);
    try {
      const importedIds = [
        ...(pilotResult?.verifiedIds ?? []),
        ...(remainingResult?.verifiedIds ?? []),
      ];
      const finalRes = await verifyFinalControlledImportFromServer({
        adminUser: user,
        importedIds,
        subjects: plan.subjectsSnapshot,
        facultyProfiles: plan.facultySnapshot,
      });
      setFinalVerification(finalRes);
      onSyncReloadedAllocations?.(finalRes.reloadedAllocations);
    } catch (err) {
      setExecutionError(err instanceof Error ? err.message : 'Server reload verification failed.');
    } finally {
      setVerifyingFinal(false);
    }
  };

  const pilotPassedCleanly = Boolean(
    pilotResult && !pilotResult.stoppedOnError && pilotResult.failedCount === 0
  );
  const remainingCount = plan ? Math.max(0, plan.readyRecords.length - plan.pilotBatchSize) : 0;
  const totalImportedVerified =
    (pilotResult?.verifiedCount ?? 0) + (remainingResult?.verifiedCount ?? 0);
  const allFailedRecords = [
    ...(pilotResult?.failedRecords ?? []),
    ...(remainingResult?.failedRecords ?? []),
  ];

  return (
    <div className="rounded-2xl border border-[#3975E8]/25 bg-white/95 shadow-sm p-4 sm:p-5 space-y-4 text-xs text-[#172554]">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="icon-glass-blue w-9 h-9 rounded-xl flex items-center justify-center shrink-0">
            <Database className="w-4 h-4 text-[#3975E8]" />
          </div>
          <div className="min-w-0">
            <h4 className="text-[14px] font-semibold text-[#172554]">
              Controlled Two-Phase Allocation Import (Server Readback Verified)
            </h4>
            <p className="text-[11.5px] text-[#64748B] mt-0.5">
              Loads the cleaned institutional dataset against live Academic Curriculum and Faculty
              Master from Firestore, validates every payload against security rules, imports a
              5-record pilot batch with individual server readback, and only unlocks the remaining
              records if the pilot passes with zero errors.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          disabled={isBusy}
          className="p-1 rounded-lg hover:bg-slate-100 text-[#64748B] shrink-0 cursor-pointer disabled:opacity-40"
          aria-label="Close controlled import panel"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Step Controls */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handlePrepare()}
          disabled={isBusy}
          className="glass-btn-primary rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${preparing ? 'animate-spin' : ''}`} />
          <span>
            {preparing
              ? 'Loading Live Curriculum & Validating…'
              : plan
              ? '1. Re-validate Against Live Server'
              : '1. Load Cleaned Dataset & Validate'}
          </span>
        </button>

        {plan && plan.readyRecords.length > 0 && (
          <button
            type="button"
            onClick={() => void handleRunPilotBatch()}
            disabled={isBusy || pilotPassedCleanly}
            className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-[#172554] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {runningPilot ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#3975E8]" />
            ) : (
              <Play className="w-3.5 h-3.5 text-[#3975E8]" />
            )}
            <span>
              {runningPilot
                ? 'Running Pilot Batch…'
                : pilotPassedCleanly
                ? `2. Pilot Batch Verified (${pilotResult?.verifiedCount}/${plan.pilotBatchSize})`
                : `2. Run Pilot Batch (First ${plan.pilotBatchSize} Records)`}
            </span>
          </button>
        )}

        {plan && remainingCount > 0 && (
          <button
            type="button"
            onClick={() => void handleRunRemainingBatch()}
            disabled={isBusy || !pilotPassedCleanly || Boolean(remainingResult && !remainingResult.stoppedOnError)}
            className="glass-btn-primary rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
          >
            {runningRemaining ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5" />
            )}
            <span>
              {runningRemaining
                ? 'Importing Remaining Records…'
                : remainingResult && !remainingResult.stoppedOnError
                ? `3. Remaining Verified (${remainingResult.verifiedCount}/${remainingCount})`
                : `3. Import Remaining ${remainingCount} Validated Records`}
            </span>
          </button>
        )}

        {plan && (
          <button
            type="button"
            onClick={() => void handleRunServerReloadOnly()}
            disabled={isBusy}
            className="glass-btn rounded-xl px-3 py-2 text-xs font-semibold text-[#172554] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${verifyingFinal ? 'animate-spin' : ''}`} />
            <span>{verifyingFinal ? 'Reloading from Server…' : 'Verify & Reload from Server'}</span>
          </button>
        )}
      </div>

      {/* Live Sequential Progress */}
      {progress && (
        <div className="rounded-xl bg-blue-50 border border-blue-200 px-3.5 py-2.5 flex items-center gap-2 text-blue-950">
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#3975E8] shrink-0" />
          <span className="font-mono text-[11.5px]">
            Writing &amp; reading back from server: {progress.completed} / {progress.total}
            {progress.currentCode ? ` (${progress.currentCode})` : ''}
          </span>
        </div>
      )}

      {/* Prep or Execution Errors */}
      {(prepError || executionError) && (
        <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 flex items-start gap-2 text-rose-900">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span className="font-medium break-words">{prepError || executionError}</span>
        </div>
      )}

      {/* Phase 0 Validation Summary */}
      {plan && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono text-[#475569] bg-slate-50 rounded-xl px-3 py-2 border border-slate-200">
            <span>Source: {plan.sourceFile}</span>
            <span>Project: {plan.projectId}</span>
            <span>Database: {plan.databaseId}</span>
            <span>Live Curriculum Subjects: {plan.liveSubjectsCount}</span>
            <span>Live Faculty Master: {plan.liveFacultyCount}</span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
              <p className="text-[10.5px] text-[#64748B]">Eligible Theory</p>
              <p className="text-base font-bold font-mono-num text-[#172554]">
                {plan.totalEligibleRecords}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
              <p className="text-[10.5px] text-[#64748B]">Faculty Matched</p>
              <p className="text-base font-bold font-mono-num text-emerald-700">
                {plan.facultyMatchedCount}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
              <p className="text-[10.5px] text-[#64748B]">Faculty Unmatched</p>
              <p className="text-base font-bold font-mono-num text-amber-700">
                {plan.facultyUnmatchedCount}
              </p>
              <p className="text-[10px] text-[#64748B]">
                {plan.identityReviewCount} review · {plan.notAllocatedCount} unassigned
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
              <p className="text-[10.5px] text-[#64748B]">Curriculum Matched</p>
              <p className="text-base font-bold font-mono-num text-emerald-700">
                {plan.curriculumMatchedCount}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
              <p className="text-[10.5px] text-[#64748B]">Curriculum Review</p>
              <p className="text-base font-bold font-mono-num text-indigo-700">
                {plan.curriculumReviewCount}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
              <p className="text-[10.5px] text-[#64748B]">Preserved Existing</p>
              <p className="text-base font-bold font-mono-num text-slate-700">
                {plan.preservedExistingCount}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
              <p className="text-[10.5px] text-[#64748B]">Invalid Payloads</p>
              <p
                className={`text-base font-bold font-mono-num ${
                  plan.invalidRecords.length > 0 ? 'text-rose-700' : 'text-emerald-700'
                }`}
              >
                {plan.invalidRecords.length}
              </p>
            </div>
            <div className="rounded-xl border border-[#3975E8]/30 bg-blue-50/60 p-2.5">
              <p className="text-[10.5px] text-[#3975E8] font-medium">Ready to Import</p>
              <p className="text-base font-bold font-mono-num text-[#172554]">
                {plan.readyRecords.length}
              </p>
            </div>
          </div>

          {plan.invalidRecords.length > 0 && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 space-y-1 text-rose-900">
              <p className="font-semibold">
                Invalid Records Blocked Before Write ({plan.invalidRecords.length}):
              </p>
              <ul className="list-disc pl-4 space-y-0.5 font-mono text-[11px]">
                {plan.invalidRecords.map((inv) => (
                  <li key={inv.allocationId}>
                    {inv.subjectCode} ({inv.allocationId}): {inv.errors.join('; ')}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {plan.readyRecords.length === 0 && plan.invalidRecords.length === 0 && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 flex items-center gap-2 text-emerald-900">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                All {plan.totalEligibleRecords} eligible Theory allocation records are already
                persisted and up to date on the named Firestore database. Click{' '}
                <strong>Verify &amp; Reload from Server</strong> to confirm counts.
              </span>
            </div>
          )}
        </div>
      )}

      {/* Pilot & Remaining Batch Execution Results */}
      {(pilotResult || remainingResult) && (
        <div className="space-y-2.5">
          {[
            { label: 'Phase 1 — Pilot Batch', res: pilotResult },
            { label: 'Phase 2 — Remaining Records', res: remainingResult },
          ]
            .filter(
              (entry): entry is { label: string; res: ControlledBatchExecutionResult } =>
                entry.res !== null
            )
            .map(({ label, res }) => (
              <div
                key={label}
                className={`rounded-xl border p-3 space-y-2 ${
                  res.failedCount > 0
                    ? 'bg-rose-50/80 border-rose-200'
                    : 'bg-emerald-50/75 border-emerald-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-[#172554]">
                    {label}:{' '}
                    <span className={res.failedCount > 0 ? 'text-rose-700' : 'text-emerald-700'}>
                      {res.verifiedCount} / {res.totalAttemptedOrQueued} verified by server readback
                    </span>
                    {res.stoppedOnError && (
                      <span className="text-rose-700">
                        {' '}
                        · Stopped on first error ({res.notRunCount} NOT RUN)
                      </span>
                    )}
                  </p>
                </div>

                <div className="max-h-48 overflow-y-auto rounded-lg border border-[#172554]/10 bg-white">
                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[10px] uppercase tracking-wide text-[#64748B]">
                        <th className="py-1.5 px-2.5">Subject</th>
                        <th className="py-1.5 px-2.5">Document Path</th>
                        <th className="py-1.5 px-2.5">Status</th>
                        <th className="py-1.5 px-2.5">Write / Readback / Fields</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {res.outcomes.map((o) => (
                        <tr
                          key={o.allocationId}
                          className={
                            o.status === 'FAILED'
                              ? 'bg-rose-50/60'
                              : o.status === 'NOT_RUN'
                              ? 'bg-slate-50/60'
                              : ''
                          }
                        >
                          <td className="py-1.5 px-2.5 font-semibold">{o.subjectCode}</td>
                          <td className="py-1.5 px-2.5 font-mono text-[10.5px]">{o.docPath}</td>
                          <td className="py-1.5 px-2.5 font-semibold whitespace-nowrap">
                            <span
                              className={
                                o.status === 'VERIFIED'
                                  ? 'text-emerald-700'
                                  : o.status === 'FAILED'
                                  ? 'text-rose-700'
                                  : 'text-slate-500'
                              }
                            >
                              {o.status === 'NOT_RUN' ? 'NOT RUN' : o.status}
                            </span>
                          </td>
                          <td className="py-1.5 px-2.5 text-[#475569]">
                            {o.status === 'VERIFIED'
                              ? 'setDoc PASS · getDocFromServer PASS · payload match PASS'
                              : o.status === 'NOT_RUN'
                              ? 'Skipped (halted on prior failure)'
                              : `[${o.errorCode || 'error'}] ${o.errorMessage || 'Unknown failure'}`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
        </div>
      )}

      {/* Final Server Verification Report */}
      {finalVerification && (
        <div
          className={`rounded-xl border p-3.5 space-y-2.5 ${
            finalVerification.countsMatch && allFailedRecords.length === 0
              ? 'bg-emerald-50/90 border-emerald-200'
              : 'bg-amber-50/90 border-amber-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {finalVerification.countsMatch && allFailedRecords.length === 0 ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            )}
            <h5 className="text-[13px] font-semibold text-[#172554]">
              Final Server Reload Verification —{' '}
              {finalVerification.countsMatch && allFailedRecords.length === 0
                ? 'CONFIRMED PERSISTED'
                : 'ATTENTION REQUIRED'}
            </h5>
          </div>

          <div className="overflow-x-auto rounded-lg border border-[#172554]/10 bg-white">
            <table className="w-full text-left border-collapse text-[11.5px]">
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-1.5 px-3 font-medium w-64">Named Firestore Database</td>
                  <td className="py-1.5 px-3 font-mono">
                    {finalVerification.projectId} / {finalVerification.databaseId}
                  </td>
                </tr>
                <tr>
                  <td className="py-1.5 px-3 font-medium">Eligible Theory Records (Dataset)</td>
                  <td className="py-1.5 px-3 font-mono-num">{plan?.totalEligibleRecords ?? '—'}</td>
                </tr>
                <tr>
                  <td className="py-1.5 px-3 font-medium">Imported &amp; Readback-Verified (Run)</td>
                  <td className="py-1.5 px-3 font-mono-num">
                    {totalImportedVerified} written &amp; verified ·{' '}
                    {finalVerification.verifiedOnServerCount} /{' '}
                    {finalVerification.expectedImportedCount} present on final server reload
                  </td>
                </tr>
                <tr>
                  <td className="py-1.5 px-3 font-medium">Total Eligible Theory on Server</td>
                  <td className="py-1.5 px-3 font-mono-num">
                    {finalVerification.totalEligibleTheoryOnServer} (total docs in /allocations:{' '}
                    {finalVerification.totalServerAllocations})
                  </td>
                </tr>
                <tr>
                  <td className="py-1.5 px-3 font-medium">Faculty Relationships (Server)</td>
                  <td className="py-1.5 px-3">
                    {finalVerification.facultyLinkedValidCount} linked to valid Faculty Master ·{' '}
                    {finalVerification.facultyReviewOrUnassignedCount} review / unassigned ·{' '}
                    {finalVerification.brokenFacultyRefIds.length} broken ref(s)
                  </td>
                </tr>
                <tr>
                  <td className="py-1.5 px-3 font-medium">Academic Curriculum Refs (Server)</td>
                  <td className="py-1.5 px-3">
                    {finalVerification.curriculumResolvedValidCount} resolved to live Academic
                    Curriculum · {finalVerification.curriculumReviewPendingCount} awaiting manual
                    curriculum mapping · {finalVerification.brokenSubjectRefIds.length} broken
                    ref(s)
                  </td>
                </tr>
                <tr>
                  <td className="py-1.5 px-3 font-medium">Failed Records</td>
                  <td className="py-1.5 px-3">
                    {allFailedRecords.length === 0
                      ? '0'
                      : allFailedRecords
                          .map((f) => `${f.subjectCode} (${f.allocationId}): [${f.errorCode}] ${f.errorMessage}`)
                          .join(' | ')}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
