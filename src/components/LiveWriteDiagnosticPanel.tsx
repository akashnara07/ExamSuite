import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  MinusCircle,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  AdminAllocationDiagnosticReport,
  DiagnosticCheckStatus,
} from '../services/syncEngine';

interface LiveWriteDiagnosticPanelProps {
  running: boolean;
  report: AdminAllocationDiagnosticReport | null;
  error: string | null;
  onDismiss: () => void;
}

function renderStatusLabel(status: DiagnosticCheckStatus): React.ReactNode {
  if (status === 'PASS') {
    return (
      <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>PASS</span>
      </span>
    );
  }
  if (status === 'FAIL') {
    return (
      <span className="inline-flex items-center gap-1 font-semibold text-rose-700">
        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
        <span>FAIL</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 font-semibold text-slate-500">
      <MinusCircle className="w-3.5 h-3.5 shrink-0" />
      <span>NOT RUN</span>
    </span>
  );
}

export const LiveWriteDiagnosticPanel: React.FC<LiveWriteDiagnosticPanelProps> = ({
  running,
  report,
  error,
  onDismiss,
}) => {
  if (!running && !report && !error) return null;

  return (
    <div
      className={`rounded-2xl border p-4 space-y-3 text-xs ${
        running
          ? 'bg-blue-50/80 border-blue-200 text-[#172554]'
          : error || report?.overallStatus === 'FAIL'
          ? 'bg-rose-50/85 border-rose-200 text-[#172554]'
          : 'bg-emerald-50/85 border-emerald-200 text-[#172554]'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          {running ? (
            <RefreshCw className="w-4 h-4 text-[#3975E8] animate-spin shrink-0 mt-0.5" />
          ) : error || report?.overallStatus === 'FAIL' ? (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          ) : (
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          )}
          <div className="min-w-0 space-y-0.5">
            <h4 className="text-[13px] font-semibold text-[#172554]">
              {running
                ? 'Running Live Firestore Allocation Write Diagnostic…'
                : error
                ? 'Live Firestore Diagnostic Execution Error'
                : report?.overallStatus === 'PASS'
                ? 'Live Firestore Allocation Write Diagnostic — PASS'
                : 'Live Firestore Allocation Write Diagnostic — FAIL'}
            </h4>
            {running && (
              <p className="text-[11.5px] text-[#475569]">
                Verifying Firebase Auth session, Admin authorization, disposable 4-field allocation
                write, server readback, field assertions, deletion, and post-delete server
                verification on the named Firestore database.
              </p>
            )}
            {!running && error && (
              <p className="text-[11.5px] text-rose-800 font-medium break-words">{error}</p>
            )}
            {!running && report && (
              <p
                className={`text-[11.5px] font-medium ${
                  report.overallStatus === 'PASS' ? 'text-emerald-900' : 'text-rose-900'
                }`}
              >
                {report.verdict}
              </p>
            )}
          </div>
        </div>

        {!running && (
          <button
            type="button"
            onClick={onDismiss}
            className="p-1 rounded-lg hover:bg-white/70 text-[#64748B] shrink-0 cursor-pointer"
            aria-label="Close diagnostic report"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {!running && report && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#475569] font-mono">
            <span>Executed: {report.executedAt}</span>
            <span>Disposable Path: {report.disposableDocPath}</span>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[#172554]/12 bg-white">
            <table className="w-full text-left border-collapse text-[11.5px]">
              <thead>
                <tr className="border-b border-[#172554]/10 bg-slate-50 text-[10.5px] font-semibold uppercase tracking-wide text-[#64748B]">
                  <th className="py-2 px-3 w-56">Check</th>
                  <th className="py-2 px-3 w-44">Status / Value</th>
                  <th className="py-2 px-3">Details / Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172554]/8">
                <tr>
                  <td className="py-2 px-3 font-medium text-[#172554]">Firebase project</td>
                  <td className="py-2 px-3 font-mono text-[#172554]" colSpan={2}>
                    {report.identity.projectId || 'Not configured'}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-3 font-medium text-[#172554]">Firestore database</td>
                  <td className="py-2 px-3 font-mono text-[#172554]" colSpan={2}>
                    {report.identity.databaseId || 'Not configured'}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-3 font-medium text-[#172554]">Authenticated UID</td>
                  <td className="py-2 px-3 font-mono text-[#172554]" colSpan={2}>
                    {report.identity.uid || 'Not signed in'}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-3 font-medium text-[#172554]">Authenticated email</td>
                  <td className="py-2 px-3 font-mono text-[#172554]" colSpan={2}>
                    {report.identity.email || 'Not signed in'}
                  </td>
                </tr>

                {report.checks.map((chk) => (
                  <tr
                    key={chk.key}
                    className={
                      chk.status === 'FAIL'
                        ? 'bg-rose-50/45'
                        : chk.status === 'NOT_RUN'
                        ? 'bg-slate-50/50'
                        : ''
                    }
                  >
                    <td className="py-2 px-3 font-medium text-[#172554]">{chk.label}</td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      {renderStatusLabel(chk.status)}
                    </td>
                    <td className="py-2 px-3 text-[#475569] break-words">
                      <span>{chk.detail}</span>
                      {(chk.errorCode || chk.errorMessage) && (
                        <div className="mt-1 rounded bg-rose-50 border border-rose-200 px-2 py-1 font-mono text-[11px] text-rose-900 break-all">
                          {chk.errorCode ? `[${chk.errorCode}] ` : ''}
                          {chk.errorMessage || ''}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
