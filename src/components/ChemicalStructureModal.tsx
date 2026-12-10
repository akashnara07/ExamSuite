import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Upload,
  FlaskConical,
  Undo2,
  Trash2,
  Check,
  Image as ImageIcon,
  Hexagon,
  Pentagon,
  Minus,
  Type,
} from 'lucide-react';
import { clampImageWidth, isSafeImageDataUrl } from '../utils/richText';

type DrawTool =
  | 'single'
  | 'double'
  | 'triple'
  | 'wedge'
  | 'dash'
  | 'benzene'
  | 'cyclohexane'
  | 'cyclopentane'
  | 'atom';

type DrawElement =
  | {
      type: 'bond';
      style: 'single' | 'double' | 'triple' | 'wedge' | 'dash';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | {
      type: 'ring';
      kind: 'benzene' | 'cyclohexane' | 'cyclopentane';
      cx: number;
      cy: number;
      radius: number;
    }
  | {
      type: 'atom';
      x: number;
      y: number;
      label: string;
    };

const ATOM_LABELS = [
  'N',
  'O',
  'S',
  'P',
  'OH',
  'NH₂',
  'COOH',
  'CH₃',
  'Cl',
  'Br',
  'F',
  'NO₂',
  'CHO',
  'OCH₃',
  'H',
];

const CANVAS_W = 560;
const CANVAS_H = 300;
const SNAP_GRID = 18;

function snap(v: number): number {
  return Math.round(v / SNAP_GRID) * SNAP_GRID;
}

function drawCanvasElements(
  ctx: CanvasRenderingContext2D,
  elements: DrawElement[],
  preview: DrawElement | null,
  showGrid: boolean
) {
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  if (showGrid) {
    ctx.fillStyle = '#E2E8F0';
    for (let x = SNAP_GRID; x < CANVAS_W; x += SNAP_GRID) {
      for (let y = SNAP_GRID; y < CANVAS_H; y += SNAP_GRID) {
        ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
      }
    }
  }

  const all = preview ? [...elements, preview] : elements;

  ctx.strokeStyle = '#0F172A';
  ctx.fillStyle = '#0F172A';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const el of all) {
    if (el.type === 'bond') {
      const dx = el.x2 - el.x1;
      const dy = el.y2 - el.y1;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;

      ctx.lineWidth = 2;
      if (el.style === 'single') {
        ctx.beginPath();
        ctx.moveTo(el.x1, el.y1);
        ctx.lineTo(el.x2, el.y2);
        ctx.stroke();
      } else if (el.style === 'double') {
        const offset = 3;
        ctx.beginPath();
        ctx.moveTo(el.x1 + nx * offset, el.y1 + ny * offset);
        ctx.lineTo(el.x2 + nx * offset, el.y2 + ny * offset);
        ctx.moveTo(el.x1 - nx * offset, el.y1 - ny * offset);
        ctx.lineTo(el.x2 - nx * offset, el.y2 - ny * offset);
        ctx.stroke();
      } else if (el.style === 'triple') {
        const offset = 4.2;
        ctx.beginPath();
        ctx.moveTo(el.x1, el.y1);
        ctx.lineTo(el.x2, el.y2);
        ctx.moveTo(el.x1 + nx * offset, el.y1 + ny * offset);
        ctx.lineTo(el.x2 + nx * offset, el.y2 + ny * offset);
        ctx.moveTo(el.x1 - nx * offset, el.y1 - ny * offset);
        ctx.lineTo(el.x2 - nx * offset, el.y2 - ny * offset);
        ctx.stroke();
      } else if (el.style === 'wedge') {
        const halfW = 5.5;
        ctx.beginPath();
        ctx.moveTo(el.x1, el.y1);
        ctx.lineTo(el.x2 + nx * halfW, el.y2 + ny * halfW);
        ctx.lineTo(el.x2 - nx * halfW, el.y2 - ny * halfW);
        ctx.closePath();
        ctx.fill();
      } else if (el.style === 'dash') {
        const steps = Math.max(4, Math.floor(len / 7));
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const cx = el.x1 + dx * t;
          const cy = el.y1 + dy * t;
          const halfW = 5.2 * t;
          ctx.beginPath();
          ctx.moveTo(cx + nx * halfW, cy + ny * halfW);
          ctx.lineTo(cx - nx * halfW, cy - ny * halfW);
          ctx.stroke();
        }
      }
    } else if (el.type === 'ring') {
      const sides = el.kind === 'cyclopentane' ? 5 : 6;
      const startAngle = el.kind === 'cyclopentane' ? -Math.PI / 2 : -Math.PI / 6;
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < sides; i++) {
        const a = startAngle + (i * 2 * Math.PI) / sides;
        pts.push({
          x: el.cx + el.radius * Math.cos(a),
          y: el.cy + el.radius * Math.sin(a),
        });
      }
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < sides; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      ctx.stroke();

      if (el.kind === 'benzene') {
        // Kekulé aromatic inner double bonds
        const innerR = el.radius * 0.78;
        for (const edgeIdx of [0, 2, 4]) {
          const a1 = startAngle + (edgeIdx * 2 * Math.PI) / 6;
          const a2 = startAngle + (((edgeIdx + 1) % 6) * 2 * Math.PI) / 6;
          ctx.beginPath();
          ctx.moveTo(el.cx + innerR * Math.cos(a1), el.cy + innerR * Math.sin(a1));
          ctx.lineTo(el.cx + innerR * Math.cos(a2), el.cy + innerR * Math.sin(a2));
          ctx.stroke();
        }
      }
    } else if (el.type === 'atom') {
      ctx.font = 'bold 16px "Times New Roman", Georgia, serif';
      const metrics = ctx.measureText(el.label);
      const padX = 4;
      const boxW = metrics.width + padX * 2;
      const boxH = 20;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(el.x - boxW / 2, el.y - boxH / 2, boxW, boxH);
      ctx.fillStyle = '#0F172A';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(el.label, el.x, el.y + 1);
    }
  }
}

interface ChemicalStructureModalProps {
  onInsert: (payload: { src: string; alt: string; width: number; kind: 'structure' | 'diagram' }) => void;
  onClose: () => void;
}

export const ChemicalStructureModal: React.FC<ChemicalStructureModalProps> = ({
  onInsert,
  onClose,
}) => {
  const [tab, setTab] = useState<'draw' | 'upload'>('draw');
  const [tool, setTool] = useState<DrawTool>('benzene');
  const [atomLabel, setAtomLabel] = useState<string>('OH');
  const [elements, setElements] = useState<DrawElement[]>([
    { type: 'ring', kind: 'benzene', cx: 216, cy: 144, radius: 48 },
  ]);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [previewEl, setPreviewEl] = useState<DrawElement | null>(null);

  const [uploadedSrc, setUploadedSrc] = useState<string>('');
  const [altText, setAltText] = useState<string>('Chemical structure');
  const [widthPercent, setWidthPercent] = useState<number>(55);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (tab !== 'draw') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    drawCanvasElements(ctx, elements, previewEl, true);
  }, [tab, elements, previewEl]);

  const getCanvasPoint = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
    const y = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
    return { x: snap(x), y: snap(y) };
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = getCanvasPoint(e);
    if (tool === 'benzene' || tool === 'cyclohexane' || tool === 'cyclopentane') {
      setElements((prev) => [
        ...prev,
        { type: 'ring', kind: tool, cx: pt.x, cy: pt.y, radius: 46 },
      ]);
      return;
    }
    if (tool === 'atom') {
      if (!atomLabel.trim()) return;
      setElements((prev) => [
        ...prev,
        { type: 'atom', x: pt.x, y: pt.y, label: atomLabel.trim().slice(0, 12) },
      ]);
      return;
    }
    setDragStart(pt);
    setPreviewEl({
      type: 'bond',
      style: tool,
      x1: pt.x,
      y1: pt.y,
      x2: pt.x + 36,
      y2: pt.y,
    });
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!dragStart) return;
    if (
      tool !== 'single' &&
      tool !== 'double' &&
      tool !== 'triple' &&
      tool !== 'wedge' &&
      tool !== 'dash'
    ) {
      return;
    }
    const pt = getCanvasPoint(e);
    setPreviewEl({
      type: 'bond',
      style: tool,
      x1: dragStart.x,
      y1: dragStart.y,
      x2: pt.x,
      y2: pt.y,
    });
  };

  const handleCanvasMouseUp = () => {
    if (!dragStart || !previewEl) return;
    if (
      previewEl.type === 'bond' &&
      Math.hypot(previewEl.x2 - previewEl.x1, previewEl.y2 - previewEl.y1) >= 10
    ) {
      setElements((prev) => [...prev, previewEl]);
    }
    setDragStart(null);
    setPreviewEl(null);
  };

  const applyScaffold = (kind: 'benzene' | 'pyridine' | 'naphthalene' | 'phenol') => {
    if (kind === 'benzene') {
      setElements([{ type: 'ring', kind: 'benzene', cx: 270, cy: 144, radius: 50 }]);
      setAltText('Benzene ring structure');
    } else if (kind === 'pyridine') {
      setElements([
        { type: 'ring', kind: 'benzene', cx: 270, cy: 144, radius: 50 },
        { type: 'atom', x: 270, y: 194, label: 'N' },
      ]);
      setAltText('Pyridine ring structure');
    } else if (kind === 'naphthalene') {
      setElements([
        { type: 'ring', kind: 'benzene', cx: 226, cy: 144, radius: 50 },
        { type: 'ring', kind: 'benzene', cx: 313, cy: 144, radius: 50 },
      ]);
      setAltText('Naphthalene bicyclic structure');
    } else {
      setElements([
        { type: 'ring', kind: 'benzene', cx: 252, cy: 162, radius: 48 },
        { type: 'bond', style: 'single', x1: 252, y1: 114, x2: 252, y2: 72 },
        { type: 'atom', x: 252, y: 66, label: 'OH' },
      ]);
      setAltText('Phenol chemical structure');
    }
  };

  const exportDrawnStructure = (): string => {
    const outCanvas = document.createElement('canvas');
    const scale = 2;
    outCanvas.width = CANVAS_W * scale;
    outCanvas.height = CANVAS_H * scale;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) return '';
    ctx.scale(scale, scale);
    drawCanvasElements(ctx, elements, null, false);
    return outCanvas.toDataURL('image/png');
  };

  const processImageFile = (file: File) => {
    setUploadError(null);
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      setUploadError('Please choose a PNG, JPG, WebP, or GIF image file.');
      return;
    }
    if (file.size > 3_000_000) {
      setUploadError('Image exceeds 3 MB. Please use a lighter image.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (isSafeImageDataUrl(result)) {
        setUploadedSrc(result);
        if (!altText.trim() || altText === 'Chemical structure') {
          setAltText(file.name.replace(/\.[^.]+$/, ''));
        }
      } else {
        setUploadError('Unsupported image format.');
      }
    };
    reader.readAsDataURL(file);
  };

  const handlePasteZone = (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData.items);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (imgItem) {
      e.preventDefault();
      const file = imgItem.getAsFile();
      if (file) processImageFile(file);
    }
  };

  const handleInsert = () => {
    if (tab === 'draw') {
      if (elements.length === 0) return;
      const src = exportDrawnStructure();
      if (!isSafeImageDataUrl(src)) return;
      onInsert({
        src,
        alt: altText.trim() || 'Chemical structure',
        width: clampImageWidth(widthPercent),
        kind: 'structure',
      });
      onClose();
      return;
    }

    if (!isSafeImageDataUrl(uploadedSrc)) return;
    onInsert({
      src: uploadedSrc,
      alt: altText.trim() || 'Scientific diagram',
      width: clampImageWidth(widthPercent),
      kind: 'diagram',
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-5">
      <div
        className="fixed inset-0 bg-[#172554]/25 backdrop-blur-md"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Insert Chemical Structure or Scientific Diagram"
        className="relative z-10 glass-panel-strong rounded-3xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden"
      >
        <div className="px-5 py-4 border-b hairline-divider flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="icon-glass-violet w-9 h-9 rounded-xl flex items-center justify-center">
              <FlaskConical className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-display text-base font-bold text-[#172554]">
                Chemical Structure & Scientific Diagram
              </h3>
              <p className="text-[11px] text-[#64748B]">
                Draw crisp molecular structures or upload / paste diagrams with resizable print scaling
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close structure modal"
            className="glass-btn rounded-xl p-2 text-[#64748B] hover:text-[#172554] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Mode Tabs */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTab('draw')}
              className={`rounded-xl px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all ${
                tab === 'draw' ? 'glass-btn-primary' : 'glass-btn text-[#475569]'
              }`}
            >
              <Hexagon className="w-3.5 h-3.5" />
              <span>Draw Structure</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('upload')}
              className={`rounded-xl px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all ${
                tab === 'upload' ? 'glass-btn-primary' : 'glass-btn text-[#475569]'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>Upload / Paste Diagram</span>
            </button>
          </div>

          {tab === 'draw' ? (
            <div className="space-y-3">
              {/* Drawing Tools */}
              <div className="flex flex-wrap items-center gap-1.5 bg-white/70 border border-white/90 rounded-2xl p-2">
                {(
                  [
                    ['benzene', 'Benzene', Hexagon],
                    ['cyclohexane', 'C6 Ring', Hexagon],
                    ['cyclopentane', 'C5 Ring', Pentagon],
                    ['single', 'Single', Minus],
                    ['double', 'Double', Minus],
                    ['triple', 'Triple', Minus],
                    ['wedge', 'Wedge', Minus],
                    ['dash', 'Dash', Minus],
                    ['atom', 'Atom / Group', Type],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTool(id)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition-colors ${
                      tool === id
                        ? 'bg-[#3975E8] text-white shadow-xs'
                        : 'bg-white/80 text-[#334155] hover:bg-white'
                    }`}
                  >
                    <Icon className="w-3 h-3" />
                    <span>{label}</span>
                  </button>
                ))}
                <div className="ml-auto flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setElements((prev) => prev.slice(0, -1))}
                    disabled={elements.length === 0}
                    title="Undo last stroke"
                    className="rounded-lg p-1.5 bg-white/80 text-[#475569] hover:text-[#172554] disabled:opacity-40 cursor-pointer"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setElements([])}
                    disabled={elements.length === 0}
                    title="Clear canvas"
                    className="rounded-lg p-1.5 bg-white/80 text-rose-600 hover:bg-rose-50 disabled:opacity-40 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {tool === 'atom' && (
                <div className="flex flex-wrap items-center gap-1.5 px-1">
                  <span className="text-[11px] font-semibold text-[#64748B]">Group:</span>
                  {ATOM_LABELS.map((lbl) => (
                    <button
                      key={lbl}
                      type="button"
                      onClick={() => setAtomLabel(lbl)}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-mono-num font-semibold cursor-pointer border ${
                        atomLabel === lbl
                          ? 'bg-[#3975E8] text-white border-[#3975E8]'
                          : 'bg-white/80 text-[#172554] border-slate-200 hover:border-[#3975E8]/50'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                  <input
                    type="text"
                    value={atomLabel}
                    onChange={(e) => setAtomLabel(e.target.value)}
                    placeholder="Custom"
                    maxLength={12}
                    className="glass-input rounded-lg px-2 py-0.5 text-[11px] w-20 font-mono-num"
                  />
                </div>
              )}

              {/* Quick Scaffolds */}
              <div className="flex flex-wrap items-center gap-1.5 px-1">
                <span className="text-[11px] text-[#64748B] font-medium">Quick templates:</span>
                {(
                  [
                    ['benzene', 'Benzene'],
                    ['pyridine', 'Pyridine'],
                    ['phenol', 'Phenol'],
                    ['naphthalene', 'Naphthalene'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => applyScaffold(id)}
                    className="rounded-lg bg-white/75 hover:bg-white border border-slate-200/80 px-2.5 py-0.5 text-[11px] font-medium text-[#334155] cursor-pointer"
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Interactive Canvas */}
              <div className="rounded-2xl overflow-hidden border border-slate-200/90 bg-white shadow-inner">
                <canvas
                  ref={canvasRef}
                  width={CANVAS_W}
                  height={CANVAS_H}
                  onMouseDown={handleCanvasMouseDown}
                  onMouseMove={handleCanvasMouseMove}
                  onMouseUp={handleCanvasMouseUp}
                  onMouseLeave={handleCanvasMouseUp}
                  className="w-full h-auto block cursor-crosshair select-none"
                />
              </div>
              <p className="text-[11px] text-[#64748B]">
                Click to place rings or functional groups; click and drag to draw single, double, triple, wedge, or dash bonds.
              </p>
            </div>
          ) : (
            <div className="space-y-3" onPaste={handlePasteZone}>
              <label className="flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[#3975E8]/35 bg-white/75 hover:bg-white/95 p-6 text-center cursor-pointer transition-colors">
                <Upload className="w-6 h-6 text-[#3975E8]" />
                <div className="text-xs font-semibold text-[#172554]">
                  Click to upload PNG / JPG / WebP or press Ctrl+V to paste a diagram
                </div>
                <div className="text-[11px] text-[#64748B]">
                  Supports chemical structures, mechanisms, reaction schemes, graphs, and charts (max 3 MB)
                </div>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) processImageFile(f);
                  }}
                  className="sr-only"
                />
              </label>

              {uploadError && (
                <p role="alert" className="text-xs text-rose-700 font-medium">
                  {uploadError}
                </p>
              )}

              {uploadedSrc && (
                <div className="rounded-2xl bg-white p-3 border border-slate-200 flex justify-center">
                  <img
                    src={uploadedSrc}
                    alt={altText}
                    style={{ width: `${widthPercent}%`, maxHeight: '220px', objectFit: 'contain' }}
                    className="rounded-lg"
                  />
                </div>
              )}
            </div>
          )}

          {/* Label & Print Width */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-xs font-semibold text-[#172554] mb-1">
                Diagram Caption / Alt Label
              </label>
              <input
                type="text"
                value={altText}
                onChange={(e) => setAltText(e.target.value)}
                placeholder="e.g., Benzene ring or Michaelis-Menten curve"
                className="glass-input w-full rounded-xl px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#172554] mb-1">
                Print Width ({widthPercent}%)
              </label>
              <div className="flex items-center gap-2.5 pt-1.5">
                <input
                  type="range"
                  min={25}
                  max={100}
                  step={5}
                  value={widthPercent}
                  onChange={(e) => setWidthPercent(Number(e.target.value))}
                  className="flex-1 accent-[#3975E8]"
                />
                <span className="text-xs font-mono-num font-semibold text-[#172554] w-10 text-right">
                  {widthPercent}%
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t hairline-divider flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleInsert}
            disabled={tab === 'draw' ? elements.length === 0 : !uploadedSrc}
            className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Insert into Question</span>
          </button>
        </div>
      </div>
    </div>
  );
};
