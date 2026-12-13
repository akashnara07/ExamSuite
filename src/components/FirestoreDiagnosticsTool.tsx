import React, { useMemo, useState } from 'react';
import { Database, RefreshCw, ShieldCheck } from 'lucide-react';
import type { AuthUser } from '../types/exam';
import {
  getRuntimeFirestoreBinding,
  runAdminAllocationWriteDiagnostic,
  type AdminAllocationDiagnosticReport,
} from '../services/syncEngine';
import { LiveWriteDiagnosticPanel } from './LiveWriteDiagnosticPanel';

interface FirestoreDiagnosticsToolProps {
  user: AuthUser;
}

export const FirestoreDiagnosticsTool: React.FC<FirestoreDiagnosticsToolProps> = ({ user }) => {
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<AdminAllocationDiagnosticReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const binding = useMemo(() => getRuntimeFirestoreBinding(), []);

  const handleRunDiagnostic = async () => {
    if (running) return;
    setRunning(true);
    setError(null);
    setReport(null);
    try {
      const result = await runAdminAllocationWriteDiagnostic(user);
      setReport(result);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to execute live Firestore write diagnostic.'
      );
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="glass-subsurface rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="icon-glass-blue w-10 h-10 rounded-xl flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4.5 h-4.5 text-[#3975E8]" />
            </div>
            <div className="min-w-0 space-y-1">
              <h3 className="text-sm font-semibold text-[#172554]">
                Live Firestore Allocation Write Diagnostic
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Verifies Admin authorization, disposable 4-field allocation document creation,
                Firestore server readback, field assertions, cleanup deletion, and post-delete
                server verification without modifying any institutional allocation records.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleRunDiagnostic()}
            disabled={running}
            className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            {running ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5" />
            )}
            <span>{running ? 'Running Diagnostic…' : 'Run Live Write Diagnostic'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-slate-200/70 text-xs">
          <div className="space-y-0.5">
            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1">
              <Database className="w-3 h-3 text-slate-400" />
              <span>Firebase Project</span>
            </p>
            <p className="font-mono text-[#172554] break-all">{binding.projectId}</p>
          </div>
          <div className="space-y-0.5 sm:col-span-2">
            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">
              Named Firestore Database
            </p>
            <p className="font-mono text-[#172554] break-all">{binding.databaseId}</p>
          </div>
        </div>
      </div>

      <LiveWriteDiagnosticPanel
        running={running}
        report={report}
        error={error}
        onDismiss={() => {
          setReport(null);
          setError(null);
        }}
      />
    </div>
  );
};
