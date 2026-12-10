import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import type { SyncState } from '../types/exam';

interface SaveSyncStatusPillProps {
  state: SyncState;
  lastSavedAt: string | null;
  onRetrySync?: () => void;
  onOpenConflict?: () => void;
}

export const SaveSyncStatusPill: React.FC<SaveSyncStatusPillProps> = ({
  state,
  lastSavedAt,
  onRetrySync,
  onOpenConflict,
}) => {
  const formattedTime = lastSavedAt
    ? new Date(lastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null;

  if (state === 'saving') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E9F2FF]/90 border border-[#BFDBFE] px-3 py-1 text-[11px] font-semibold text-[#2563EB]">
        <Loader2 className="w-3 h-3 animate-spin" />
        <span>Saving Changes</span>
      </span>
    );
  }

  if (state === 'offline_saved') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50/95 border border-amber-200 px-3 py-1 text-[11px] font-semibold text-amber-800">
        <CloudOff className="w-3 h-3" />
        <span>
          Offline – Changes Saved on This Device
          {formattedTime ? ` · ${formattedTime}` : ''}
        </span>
      </span>
    );
  }

  if (state === 'sync_pending') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50/95 border border-amber-200 px-3 py-1 text-[11px] font-semibold text-amber-800">
        <Loader2 className="w-3 h-3 animate-spin" />
        <span>Sync Pending</span>
      </span>
    );
  }

  if (state === 'sync_failed') {
    return (
      <button
        type="button"
        onClick={onRetrySync}
        className="inline-flex items-center gap-1.5 rounded-full bg-rose-50/95 hover:bg-rose-100 border border-rose-200 px-3 py-1 text-[11px] font-semibold text-rose-700 cursor-pointer"
      >
        <RefreshCw className="w-3 h-3" />
        <span>Synchronization Failed · Retry</span>
      </button>
    );
  }

  if (state === 'conflict') {
    return (
      <button
        type="button"
        onClick={onOpenConflict}
        className="inline-flex items-center gap-1.5 rounded-full bg-amber-100/95 hover:bg-amber-200/80 border border-amber-300 px-3 py-1 text-[11px] font-bold text-amber-900 cursor-pointer"
      >
        <AlertTriangle className="w-3 h-3" />
        <span>Cloud Conflict Detected · Resolve</span>
      </button>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50/90 border border-emerald-200/85 px-3 py-1 text-[11px] font-semibold text-emerald-700">
      <CheckCircle2 className="w-3 h-3" />
      <span>
        All Changes Saved{formattedTime ? ` · ${formattedTime}` : ''}
      </span>
    </span>
  );
};
