import React, { useState } from 'react';
import { AlertTriangle, CloudDownload, GitCompare, HardDriveUpload, X } from 'lucide-react';
import type { DraftPaper } from '../types/exam';
import type { DraftConflictPayload } from '../services/syncEngine';

interface DraftConflictModalProps {
  conflict: DraftConflictPayload;
  resolving: boolean;
  onKeepLocal: () => void;
  onLoadCloud: () => void;
  onDismiss: () => void;
}

function countFilledSubparts(draft: DraftPaper): number {
  let count = 0;
  for (const slot of draft.slots) {
    for (const sp of slot.subparts) {
      if (sp.text.trim()) count++;
    }
  }
  return count;
}

export const DraftConflictModal: React.FC<DraftConflictModalProps> = ({
  conflict,
  resolving,
  onKeepLocal,
  onLoadCloud,
  onDismiss,
}) => {
  const [showCompare, setShowCompare] = useState(false);

  const localFilled = countFilledSubparts(conflict.localDraft);
  const remoteFilled = countFilledSubparts(conflict.remoteDraft);

  const differingSlots = conflict.localDraft.slots
    .map((slot, idx) => {
      const remoteSlot = conflict.remoteDraft.slots[idx];
      const localTexts = slot.subparts.map((s) => s.text.trim()).join(' | ');
      const remoteTexts = (remoteSlot?.subparts ?? []).map((s) => s.text.trim()).join(' | ');
      if (localTexts === remoteTexts) return null;
      return {
        slotId: slot.slotId,
        localTexts: localTexts || '(Empty)',
        remoteTexts: remoteTexts || '(Empty)',
      };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-[#172554]/25 backdrop-blur-md"
        onClick={() => !resolving && onDismiss()}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Draft Synchronization Conflict"
        className="relative z-10 glass-panel-strong rounded-3xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        <div className="px-6 py-4 border-b hairline-divider flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-2xl icon-glass-peach flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-display text-base sm:text-lg font-bold text-[#172554]">
                Newer Cloud Draft Detected
              </h3>
              <p className="text-xs text-[#64748B] mt-0.5 leading-relaxed">
                This question paper was updated on another device or session (Cloud Rev{' '}
                {conflict.remoteDraft.revision ?? 1} vs your base Rev {conflict.localBaseRevision}).
                Both versions have been safely preserved — choose how to proceed.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={resolving}
            onClick={onDismiss}
            aria-label="Close conflict dialog"
            className="glass-btn rounded-xl p-1.5 text-[#64748B] hover:text-[#172554] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="glass-subsurface rounded-2xl p-4 space-y-1.5 border border-[#3975E8]/25">
              <p className="font-bold text-[#172554]">Your Local Changes (This Device)</p>
              <p className="text-[#475569] font-mono-num">
                Base Rev {conflict.localBaseRevision} · {localFilled} filled slots
              </p>
              <p className="text-[11px] text-[#64748B]">
                Updated: {new Date(conflict.localDraft.updatedAt).toLocaleString()}
              </p>
              <p className="text-[11px] text-[#64748B]">
                Exam Date: {conflict.localDraft.examDate || 'Not set'}
              </p>
            </div>

            <div className="glass-subsurface rounded-2xl p-4 space-y-1.5 border border-[#7657E8]/25">
              <p className="font-bold text-[#172554]">Latest Cloud Draft (Firestore)</p>
              <p className="text-[#475569] font-mono-num">
                Cloud Rev {conflict.remoteDraft.revision ?? 1} · {remoteFilled} filled slots
              </p>
              <p className="text-[11px] text-[#64748B]">
                Updated: {new Date(conflict.remoteDraft.updatedAt).toLocaleString()}
              </p>
              <p className="text-[11px] text-[#64748B]">
                Exam Date: {conflict.remoteDraft.examDate || 'Not set'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowCompare((prev) => !prev)}
            className="glass-btn rounded-xl px-3.5 py-2 text-xs font-semibold text-[#3975E8] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <GitCompare className="w-3.5 h-3.5" />
            <span>
              {showCompare
                ? 'Hide Side-by-Side Comparison'
                : `Compare Differences (${differingSlots.length} slot${differingSlots.length === 1 ? '' : 's'})`}
            </span>
          </button>

          {showCompare && (
            <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
              {differingSlots.length === 0 ? (
                <p className="text-xs text-[#64748B] italic">
                  Question text is identical across slots; only metadata (exam date/duration/status)
                  differs.
                </p>
              ) : (
                differingSlots.map((diff) => (
                  <div
                    key={diff.slotId}
                    className="rounded-2xl bg-white/85 border border-white p-3 space-y-2 text-xs"
                  >
                    <p className="font-mono-num font-bold text-[#172554]">{diff.slotId}</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="rounded-xl bg-[#E9F2FF]/60 p-2.5">
                        <p className="text-[10px] font-bold uppercase text-[#2563EB] mb-0.5">
                          Local
                        </p>
                        <p className="text-[#172554] line-clamp-3">{diff.localTexts}</p>
                      </div>
                      <div className="rounded-xl bg-[#EEEBFF]/60 p-2.5">
                        <p className="text-[10px] font-bold uppercase text-[#5B46E8] mb-0.5">
                          Cloud
                        </p>
                        <p className="text-[#172554] line-clamp-3">{diff.remoteTexts}</p>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t hairline-divider bg-white/70 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={resolving}
            onClick={onLoadCloud}
            className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold text-[#172554] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <CloudDownload className="w-3.5 h-3.5 text-[#5B46E8]" />
            <span>Load Latest Cloud Draft</span>
          </button>
          <button
            type="button"
            disabled={resolving}
            onClick={onKeepLocal}
            className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <HardDriveUpload className="w-3.5 h-3.5" />
            <span>{resolving ? 'Syncing…' : 'Keep My Local Changes'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
