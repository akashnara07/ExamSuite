import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  List,
  ListOrdered,
  Indent,
  Outdent,
  Subscript,
  Superscript,
  Sigma,
  Table2,
  FlaskConical,
  Undo2,
  Redo2,
  Eraser,
  Search,
  Trash2,
  Plus,
} from 'lucide-react';
import {
  clampImageWidth,
  extractPlainTextFromHtml,
  isSafeImageDataUrl,
  normalizePastedAcademicHtml,
  populateEditorDomFromHtml,
  renderLatexIntoElement,
  sanitizeAcademicHtml,
  serializeEditorDomToHtml,
} from '../utils/richText';
import { EquationEditorModal } from './EquationEditorModal';
import { ChemicalStructureModal } from './ChemicalStructureModal';

export interface RichQuestionEditorValue {
  text: string;
  formattedHtml: string;
}

interface RichQuestionEditorProps {
  id?: string;
  initialHtml?: string;
  initialText?: string;
  /** Changing this key resets the editor content (e.g., when switching slot or clearing form) */
  resetKey?: string | number;
  placeholder?: string;
  hasError?: boolean;
  compact?: boolean;
  /** Ultra-compact scientific mode tailored for MCQ answer options (retains bold/italic/sub/sup/symbols/equations/structures) */
  optionMode?: boolean;
  ariaLabel?: string;
  onChange: (value: RichQuestionEditorValue) => void;
}

type SymbolCategoryKey =
  | 'greek'
  | 'chemistry'
  | 'math'
  | 'arrows'
  | 'superscripts'
  | 'subscripts'
  | 'special';

interface SymbolEntry {
  glyph: string;
  name: string;
  category: SymbolCategoryKey;
}

const SYMBOL_CATEGORIES: { key: SymbolCategoryKey; label: string }[] = [
  { key: 'greek', label: 'Greek' },
  { key: 'chemistry', label: 'Chemistry' },
  { key: 'math', label: 'Math' },
  { key: 'arrows', label: 'Arrows' },
  { key: 'superscripts', label: 'Sup' },
  { key: 'subscripts', label: 'Sub' },
  { key: 'special', label: 'Special' },
];

const SCIENTIFIC_SYMBOLS: SymbolEntry[] = [
  // Greek
  { glyph: 'α', name: 'alpha', category: 'greek' },
  { glyph: 'β', name: 'beta', category: 'greek' },
  { glyph: 'γ', name: 'gamma', category: 'greek' },
  { glyph: 'δ', name: 'delta', category: 'greek' },
  { glyph: 'ε', name: 'epsilon', category: 'greek' },
  { glyph: 'ζ', name: 'zeta', category: 'greek' },
  { glyph: 'η', name: 'eta viscosity', category: 'greek' },
  { glyph: 'θ', name: 'theta angle', category: 'greek' },
  { glyph: 'κ', name: 'kappa', category: 'greek' },
  { glyph: 'λ', name: 'lambda wavelength', category: 'greek' },
  { glyph: 'μ', name: 'mu micro', category: 'greek' },
  { glyph: 'ν', name: 'nu frequency', category: 'greek' },
  { glyph: 'ξ', name: 'xi', category: 'greek' },
  { glyph: 'π', name: 'pi', category: 'greek' },
  { glyph: 'ρ', name: 'rho density', category: 'greek' },
  { glyph: 'σ', name: 'sigma standard deviation', category: 'greek' },
  { glyph: 'τ', name: 'tau', category: 'greek' },
  { glyph: 'φ', name: 'phi', category: 'greek' },
  { glyph: 'χ', name: 'chi', category: 'greek' },
  { glyph: 'ψ', name: 'psi', category: 'greek' },
  { glyph: 'ω', name: 'omega', category: 'greek' },
  { glyph: 'Δ', name: 'Delta change heat', category: 'greek' },
  { glyph: 'Γ', name: 'Gamma', category: 'greek' },
  { glyph: 'Λ', name: 'Lambda', category: 'greek' },
  { glyph: 'Σ', name: 'Sigma sum', category: 'greek' },
  { glyph: 'Φ', name: 'Phi', category: 'greek' },
  { glyph: 'Ω', name: 'Omega ohm', category: 'greek' },
  // Chemistry & Pharmacy
  { glyph: 'H₂O', name: 'water', category: 'chemistry' },
  { glyph: 'H₂SO₄', name: 'sulfuric acid', category: 'chemistry' },
  { glyph: 'HCl', name: 'hydrochloric acid', category: 'chemistry' },
  { glyph: 'NaOH', name: 'sodium hydroxide', category: 'chemistry' },
  { glyph: 'CO₂', name: 'carbon dioxide', category: 'chemistry' },
  { glyph: 'NH₃', name: 'ammonia', category: 'chemistry' },
  { glyph: 'CH₃COOH', name: 'acetic acid', category: 'chemistry' },
  { glyph: 'KMnO₄', name: 'potassium permanganate', category: 'chemistry' },
  { glyph: 'Na⁺', name: 'sodium ion', category: 'chemistry' },
  { glyph: 'Cl⁻', name: 'chloride ion', category: 'chemistry' },
  { glyph: 'Ca²⁺', name: 'calcium ion', category: 'chemistry' },
  { glyph: 'H⁺', name: 'hydrogen proton', category: 'chemistry' },
  { glyph: 'OH⁻', name: 'hydroxide ion', category: 'chemistry' },
  { glyph: 'pKa', name: 'acid dissociation pKa', category: 'chemistry' },
  { glyph: 'pH', name: 'pH', category: 'chemistry' },
  { glyph: 'IC₅₀', name: 'IC50 concentration', category: 'chemistry' },
  { glyph: 'EC₅₀', name: 'EC50 effective', category: 'chemistry' },
  { glyph: 'LD₅₀', name: 'LD50 lethal dose', category: 'chemistry' },
  { glyph: 't₁/₂', name: 'half life', category: 'chemistry' },
  { glyph: 'ΔG°', name: 'Gibbs free energy', category: 'chemistry' },
  { glyph: 'ΔH°', name: 'enthalpy', category: 'chemistry' },
  { glyph: 'μg/mL', name: 'microgram per mL', category: 'chemistry' },
  { glyph: 'mg/kg', name: 'milligram per kg', category: 'chemistry' },
  { glyph: 'mol L⁻¹', name: 'molarity', category: 'chemistry' },
  // Math
  { glyph: '±', name: 'plus minus', category: 'math' },
  { glyph: '×', name: 'multiply times', category: 'math' },
  { glyph: '÷', name: 'divide', category: 'math' },
  { glyph: '≤', name: 'less than or equal', category: 'math' },
  { glyph: '≥', name: 'greater than or equal', category: 'math' },
  { glyph: '≠', name: 'not equal', category: 'math' },
  { glyph: '≈', name: 'approximately equal', category: 'math' },
  { glyph: '≡', name: 'equivalent identical', category: 'math' },
  { glyph: '∞', name: 'infinity', category: 'math' },
  { glyph: '√', name: 'square root radical', category: 'math' },
  { glyph: '∛', name: 'cube root', category: 'math' },
  { glyph: '∑', name: 'summation', category: 'math' },
  { glyph: '∏', name: 'product', category: 'math' },
  { glyph: '∫', name: 'integral', category: 'math' },
  { glyph: '∂', name: 'partial derivative', category: 'math' },
  { glyph: '∇', name: 'nabla gradient', category: 'math' },
  { glyph: '∝', name: 'proportional to', category: 'math' },
  { glyph: '∈', name: 'element of', category: 'math' },
  { glyph: '∉', name: 'not element of', category: 'math' },
  { glyph: '∪', name: 'union', category: 'math' },
  { glyph: '∩', name: 'intersection', category: 'math' },
  { glyph: '∠', name: 'angle', category: 'math' },
  { glyph: '⊥', name: 'perpendicular', category: 'math' },
  { glyph: '∥', name: 'parallel', category: 'math' },
  // Arrows
  { glyph: '→', name: 'right arrow reaction', category: 'arrows' },
  { glyph: '←', name: 'left arrow', category: 'arrows' },
  { glyph: '↔', name: 'resonance double headed arrow', category: 'arrows' },
  { glyph: '⇌', name: 'reversible equilibrium', category: 'arrows' },
  { glyph: '⇄', name: 'reversible arrows', category: 'arrows' },
  { glyph: '↑', name: 'up arrow gas evolved', category: 'arrows' },
  { glyph: '↓', name: 'down arrow precipitate', category: 'arrows' },
  { glyph: '⇒', name: 'implies double right', category: 'arrows' },
  { glyph: '⇔', name: 'iff double arrow', category: 'arrows' },
  { glyph: '⟶', name: 'long right reaction arrow', category: 'arrows' },
  { glyph: '⟵', name: 'long left arrow', category: 'arrows' },
  // Superscripts
  { glyph: '⁰', name: 'superscript 0', category: 'superscripts' },
  { glyph: '¹', name: 'superscript 1', category: 'superscripts' },
  { glyph: '²', name: 'superscript 2 squared', category: 'superscripts' },
  { glyph: '³', name: 'superscript 3 cubed', category: 'superscripts' },
  { glyph: '⁴', name: 'superscript 4', category: 'superscripts' },
  { glyph: '⁵', name: 'superscript 5', category: 'superscripts' },
  { glyph: '⁶', name: 'superscript 6', category: 'superscripts' },
  { glyph: '⁷', name: 'superscript 7', category: 'superscripts' },
  { glyph: '⁸', name: 'superscript 8', category: 'superscripts' },
  { glyph: '⁹', name: 'superscript 9', category: 'superscripts' },
  { glyph: '⁺', name: 'superscript plus cation', category: 'superscripts' },
  { glyph: '⁻', name: 'superscript minus anion', category: 'superscripts' },
  { glyph: 'ⁿ', name: 'superscript n', category: 'superscripts' },
  // Subscripts
  { glyph: '₀', name: 'subscript 0', category: 'subscripts' },
  { glyph: '₁', name: 'subscript 1', category: 'subscripts' },
  { glyph: '₂', name: 'subscript 2', category: 'subscripts' },
  { glyph: '₃', name: 'subscript 3', category: 'subscripts' },
  { glyph: '₄', name: 'subscript 4', category: 'subscripts' },
  { glyph: '₅', name: 'subscript 5', category: 'subscripts' },
  { glyph: '₆', name: 'subscript 6', category: 'subscripts' },
  { glyph: '₇', name: 'subscript 7', category: 'subscripts' },
  { glyph: '₈', name: 'subscript 8', category: 'subscripts' },
  { glyph: '₉', name: 'subscript 9', category: 'subscripts' },
  { glyph: '₊', name: 'subscript plus', category: 'subscripts' },
  { glyph: '₋', name: 'subscript minus', category: 'subscripts' },
  // Special
  { glyph: '°', name: 'degree', category: 'special' },
  { glyph: '°C', name: 'degree Celsius', category: 'special' },
  { glyph: '°F', name: 'degree Fahrenheit', category: 'special' },
  { glyph: 'Å', name: 'Angstrom', category: 'special' },
  { glyph: '‰', name: 'per mille', category: 'special' },
  { glyph: '·', name: 'middle dot hydrate', category: 'special' },
  { glyph: '•', name: 'bullet', category: 'special' },
  { glyph: '–', name: 'en dash', category: 'special' },
  { glyph: '—', name: 'em dash', category: 'special' },
  { glyph: '†', name: 'dagger', category: 'special' },
  { glyph: '‡', name: 'double dagger', category: 'special' },
  { glyph: '§', name: 'section', category: 'special' },
  { glyph: '®', name: 'registered', category: 'special' },
  { glyph: '™', name: 'trademark', category: 'special' },
];

function plainTextToHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br />');
}

export const RichQuestionEditor: React.FC<RichQuestionEditorProps> = ({
  id,
  initialHtml,
  initialText,
  resetKey = 0,
  placeholder = 'Enter the complete academic question…',
  hasError = false,
  compact = false,
  optionMode = false,
  ariaLabel = 'Question text editor',
  onChange,
}) => {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  const [symbolsOpen, setSymbolsOpen] = useState(false);
  const [symbolTab, setSymbolTab] = useState<SymbolCategoryKey>('greek');
  const [symbolSearch, setSymbolSearch] = useState('');

  const [alignOpen, setAlignOpen] = useState(false);
  const [tableOpen, setTableOpen] = useState(false);
  const [tableRows, setTableRows] = useState(3);
  const [tableCols, setTableCols] = useState(3);

  const [eqModalOpen, setEqModalOpen] = useState(false);
  const [editingEqNode, setEditingEqNode] = useState<HTMLElement | null>(null);
  const [editingEqInitial, setEditingEqInitial] = useState<{
    latex: string;
    mode: 'inline' | 'block';
  }>({ latex: '', mode: 'inline' });

  const [structureModalOpen, setStructureModalOpen] = useState(false);
  const [selectedImgEl, setSelectedImgEl] = useState<HTMLImageElement | null>(null);
  const [selectedImgWidth, setSelectedImgWidth] = useState<number>(60);

  // Initialize / reset DOM content when resetKey changes
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const htmlToLoad = initialHtml
      ? sanitizeAcademicHtml(initialHtml)
      : initialText
      ? plainTextToHtml(initialText)
      : '';
    populateEditorDomFromHtml(el, htmlToLoad);
    setSelectedImgEl(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  // Close popovers on outside click
  useEffect(() => {
    if (!symbolsOpen && !alignOpen && !tableOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target as Node)) {
        setSymbolsOpen(false);
        setAlignOpen(false);
        setTableOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [symbolsOpen, alignOpen, tableOpen]);

  const filteredSymbols = useMemo(() => {
    const q = symbolSearch.trim().toLowerCase();
    if (q) {
      return SCIENTIFIC_SYMBOLS.filter(
        (s) => s.glyph.toLowerCase().includes(q) || s.name.toLowerCase().includes(q)
      );
    }
    return SCIENTIFIC_SYMBOLS.filter((s) => s.category === symbolTab);
  }, [symbolSearch, symbolTab]);

  const saveSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editorRef.current) return;
    const range = sel.getRangeAt(0);
    if (editorRef.current.contains(range.commonAncestorContainer)) {
      savedRangeRef.current = range.cloneRange();
    }
  };

  const restoreSelection = () => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel) return;
    if (savedRangeRef.current && el.contains(savedRangeRef.current.commonAncestorContainer)) {
      sel.removeAllRanges();
      sel.addRange(savedRangeRef.current);
    } else {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  };

  const emitChange = () => {
    const el = editorRef.current;
    if (!el) return;
    const formattedHtml = serializeEditorDomToHtml(el);
    const text = extractPlainTextFromHtml(formattedHtml);
    onChange({ text, formattedHtml });
  };

  const execCmd = (command: string, value?: string) => {
    restoreSelection();
    document.execCommand(command, false, value);
    saveSelection();
    emitChange();
  };

  const insertNodeAtCursor = (node: Node) => {
    const el = editorRef.current;
    if (!el) return;

    // Prefer live selection inside the editor if present; otherwise restore saved range
    const liveSel = window.getSelection();
    if (
      liveSel &&
      liveSel.rangeCount > 0 &&
      el.contains(liveSel.getRangeAt(0).commonAncestorContainer)
    ) {
      savedRangeRef.current = liveSel.getRangeAt(0).cloneRange();
    } else {
      restoreSelection();
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!el.contains(range.commonAncestorContainer)) {
      range.selectNodeContents(el);
      range.collapse(false);
    }

    // Record the last child BEFORE insertNode() empties a DocumentFragment
    const lastInsertedNode: Node | null =
      node.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? node.lastChild : node;
    if (!lastInsertedNode) return;

    range.deleteContents();
    range.insertNode(node);

    // Move caret immediately after the last inserted node
    const afterRange = document.createRange();
    if (lastInsertedNode.parentNode) {
      afterRange.setStartAfter(lastInsertedNode);
      afterRange.collapse(true);
    } else {
      afterRange.selectNodeContents(el);
      afterRange.collapse(false);
    }
    sel.removeAllRanges();
    sel.addRange(afterRange);
    savedRangeRef.current = afterRange.cloneRange();
    emitChange();
  };

  const insertSymbol = (glyph: string) => {
    insertNodeAtCursor(document.createTextNode(glyph));
  };

  const applyAlignment = (align: 'left' | 'center' | 'right' | 'justify') => {
    const cmdMap = {
      left: 'justifyLeft',
      center: 'justifyCenter',
      right: 'justifyRight',
      justify: 'justifyFull',
    } as const;
    execCmd(cmdMap[align]);
    setAlignOpen(false);
  };

  const insertTable = (rows: number, cols: number) => {
    const rCount = Math.max(1, Math.min(8, rows));
    const cCount = Math.max(1, Math.min(8, cols));
    const table = document.createElement('table');
    table.className = 'academic-inline-table';
    const tbody = document.createElement('tbody');

    for (let r = 0; r < rCount; r++) {
      const tr = document.createElement('tr');
      for (let c = 0; c < cCount; c++) {
        const cell = document.createElement(r === 0 ? 'th' : 'td');
        cell.textContent = r === 0 ? `Header ${c + 1}` : '\u00A0';
        tr.appendChild(cell);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);

    const spacer = document.createElement('p');
    spacer.appendChild(document.createElement('br'));

    const frag = document.createDocumentFragment();
    frag.appendChild(table);
    frag.appendChild(spacer);
    insertNodeAtCursor(frag);
    setTableOpen(false);
  };

  const handleInsertOrUpdateEquation = (latex: string, mode: 'inline' | 'block') => {
    if (editingEqNode && editorRef.current?.contains(editingEqNode)) {
      editingEqNode.setAttribute('data-latex', latex);
      editingEqNode.setAttribute('data-eq-mode', mode);
      renderLatexIntoElement(latex, editingEqNode, mode === 'block');
      setEditingEqNode(null);
      emitChange();
      return;
    }

    const chip = document.createElement('span');
    chip.className = 'sr-eq-chip';
    chip.setAttribute('contenteditable', 'false');
    chip.setAttribute('data-latex', latex);
    chip.setAttribute('data-eq-mode', mode);
    chip.setAttribute('title', 'Click to edit equation');
    renderLatexIntoElement(latex, chip, mode === 'block');

    const frag = document.createDocumentFragment();
    frag.appendChild(chip);
    frag.appendChild(document.createTextNode('\u00A0'));
    insertNodeAtCursor(frag);
  };

  const handleInsertStructure = (payload: {
    src: string;
    alt: string;
    width: number;
    kind: 'structure' | 'diagram';
  }) => {
    if (!isSafeImageDataUrl(payload.src)) return;
    const img = document.createElement('img');
    img.src = payload.src;
    img.alt = payload.alt;
    img.setAttribute('data-width', String(clampImageWidth(payload.width)));
    img.setAttribute('data-kind', payload.kind);
    img.style.width = `${clampImageWidth(payload.width)}%`;
    img.style.maxWidth = '100%';
    img.style.height = 'auto';

    const p = document.createElement('p');
    p.appendChild(img);
    insertNodeAtCursor(p);
  };

  const handleEditorClick = (e: React.MouseEvent<HTMLDivElement>) => {
    saveSelection();
    const target = e.target as HTMLElement | null;
    if (!target) return;

    // Click on existing equation chip -> open Equation Editor to edit in place
    const eqChip = target.closest('.sr-eq-chip') as HTMLElement | null;
    if (eqChip && editorRef.current?.contains(eqChip)) {
      const latex = eqChip.getAttribute('data-latex') || '';
      const mode = eqChip.getAttribute('data-eq-mode') === 'block' ? 'block' : 'inline';
      setEditingEqNode(eqChip);
      setEditingEqInitial({ latex, mode });
      setEqModalOpen(true);
      return;
    }

    // Click on diagram/structure image -> select for resizing or removal
    if (target.tagName.toLowerCase() === 'img' && editorRef.current?.contains(target)) {
      const img = target as HTMLImageElement;
      setSelectedImgEl(img);
      setSelectedImgWidth(clampImageWidth(img.getAttribute('data-width')));
      return;
    }

    setSelectedImgEl(null);
  };

  const handleResizeSelectedImg = (newWidth: number) => {
    if (!selectedImgEl) return;
    const clamped = clampImageWidth(newWidth);
    selectedImgEl.setAttribute('data-width', String(clamped));
    selectedImgEl.style.width = `${clamped}%`;
    setSelectedImgWidth(clamped);
    emitChange();
  };

  const handleRemoveSelectedImg = () => {
    if (!selectedImgEl) return;
    selectedImgEl.remove();
    setSelectedImgEl(null);
    emitChange();
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    // 1. Direct clipboard image paste (chemical structures, screenshots, diagrams)
    const items = Array.from(e.clipboardData.items || []);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (imgItem) {
      const file = imgItem.getAsFile();
      if (file && file.size <= 3_000_000) {
        e.preventDefault();
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = typeof reader.result === 'string' ? reader.result : '';
          if (isSafeImageDataUrl(dataUrl)) {
            handleInsertStructure({
              src: dataUrl,
              alt: 'Pasted scientific diagram',
              width: 60,
              kind: 'diagram',
            });
          }
        };
        reader.readAsDataURL(file);
        return;
      }
    }

    // 2. Rich HTML paste from Microsoft Word, Google Docs, or formatted academic notes
    const htmlData = e.clipboardData.getData('text/html');
    if (htmlData && htmlData.trim()) {
      e.preventDefault();
      const normalized = normalizePastedAcademicHtml(htmlData);
      if (normalized) {
        const temp = document.createElement('div');
        populateEditorDomFromHtml(temp, normalized);
        const frag = document.createDocumentFragment();
        while (temp.firstChild) frag.appendChild(temp.firstChild);
        if (frag.hasChildNodes()) {
          insertNodeAtCursor(frag);
          return;
        }
      }
    }

    // 3. Clean plain-text fallback preserving line breaks and Unicode scientific symbols
    const plain = e.clipboardData.getData('text/plain');
    if (plain) {
      e.preventDefault();
      const lines = plain.split(/\r?\n/);
      const frag = document.createDocumentFragment();
      lines.forEach((line, idx) => {
        if (idx > 0) frag.appendChild(document.createElement('br'));
        frag.appendChild(document.createTextNode(line));
      });
      insertNodeAtCursor(frag);
    }
  };

  const handleClearFormatting = () => {
    restoreSelection();
    document.execCommand('removeFormat', false);
    emitChange();
  };

  const btnCls =
    'p-1.5 rounded-lg text-[#475569] hover:text-[#172554] hover:bg-white/95 transition-colors cursor-pointer';

  return (
    <div
      className={`rounded-2xl overflow-visible border transition-all bg-white/80 ${
        hasError
          ? 'border-rose-300 ring-2 ring-rose-100'
          : 'border-[#172554]/11 focus-within:border-[#3975E8] focus-within:ring-2 focus-within:ring-[#3975E8]/15'
      }`}
    >
      {/* Unified Scientific Rich-Text Toolbar */}
      <div
        ref={toolbarRef}
        className="relative flex flex-wrap items-center gap-0.5 px-2.5 py-1.5 border-b border-[#172554]/8 bg-gradient-to-r from-[#F4F8FF]/95 via-white/90 to-[#F6F3FF]/95 rounded-t-2xl"
      >
        {/* Text formatting */}
        <button
          type="button"
          title="Bold (Ctrl+B)"
          aria-label="Bold"
          onMouseDown={(e) => {
            e.preventDefault();
            execCmd('bold');
          }}
          className={btnCls}
        >
          <Bold className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Italic (Ctrl+I)"
          aria-label="Italic"
          onMouseDown={(e) => {
            e.preventDefault();
            execCmd('italic');
          }}
          className={btnCls}
        >
          <Italic className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Underline (Ctrl+U)"
          aria-label="Underline"
          onMouseDown={(e) => {
            e.preventDefault();
            execCmd('underline');
          }}
          className={btnCls}
        >
          <Underline className="w-3.5 h-3.5" />
        </button>
        {!optionMode && (
          <>
            <button
              type="button"
              title="Strikethrough"
              aria-label="Strikethrough"
              onMouseDown={(e) => {
                e.preventDefault();
                execCmd('strikeThrough');
              }}
              className={btnCls}
            >
              <Strikethrough className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-4 bg-[#172554]/10 mx-1" aria-hidden="true" />

            {/* Alignment dropdown */}
            <div className="relative">
              <button
                type="button"
                title="Text alignment"
                aria-label="Text alignment"
                onMouseDown={(e) => {
                  e.preventDefault();
                  saveSelection();
                  setAlignOpen((v) => !v);
                  setSymbolsOpen(false);
                  setTableOpen(false);
                }}
                className={`${btnCls} ${alignOpen ? 'bg-[#3975E8]/12 text-[#3975E8]' : ''}`}
              >
                <AlignLeft className="w-3.5 h-3.5" />
              </button>
              {alignOpen && (
                <div className="absolute left-0 top-full mt-1.5 z-40 glass-panel-strong rounded-xl p-1 flex items-center gap-0.5 shadow-lg">
                  {(
                    [
                      ['left', 'Align Left', AlignLeft],
                      ['center', 'Align Center', AlignCenter],
                      ['right', 'Align Right', AlignRight],
                      ['justify', 'Justify', AlignJustify],
                    ] as const
                  ).map(([al, lbl, Icon]) => (
                    <button
                      key={al}
                      type="button"
                      title={lbl}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        applyAlignment(al);
                      }}
                      className={btnCls}
                    >
                      <Icon className="w-3.5 h-3.5" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Lists & Indentation */}
            <button
              type="button"
              title="Bulleted list"
              aria-label="Bulleted list"
              onMouseDown={(e) => {
                e.preventDefault();
                execCmd('insertUnorderedList');
              }}
              className={btnCls}
            >
              <List className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Numbered list"
              aria-label="Numbered list"
              onMouseDown={(e) => {
                e.preventDefault();
                execCmd('insertOrderedList');
              }}
              className={btnCls}
            >
              <ListOrdered className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Increase indent"
              aria-label="Increase indent"
              onMouseDown={(e) => {
                e.preventDefault();
                execCmd('indent');
              }}
              className={btnCls}
            >
              <Indent className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Decrease indent"
              aria-label="Decrease indent"
              onMouseDown={(e) => {
                e.preventDefault();
                execCmd('outdent');
              }}
              className={btnCls}
            >
              <Outdent className="w-3.5 h-3.5" />
            </button>
          </>
        )}

        <span className="w-px h-4 bg-[#172554]/10 mx-1" aria-hidden="true" />

        {/* Subscript & Superscript */}
        <button
          type="button"
          title="Subscript (e.g., H₂O)"
          aria-label="Subscript"
          onMouseDown={(e) => {
            e.preventDefault();
            execCmd('subscript');
          }}
          className={btnCls}
        >
          <Subscript className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Superscript (e.g., Ca²⁺)"
          aria-label="Superscript"
          onMouseDown={(e) => {
            e.preventDefault();
            execCmd('superscript');
          }}
          className={btnCls}
        >
          <Superscript className="w-3.5 h-3.5" />
        </button>

        <span className="w-px h-4 bg-[#172554]/10 mx-1" aria-hidden="true" />

        {/* Searchable Scientific Symbol Panel */}
        <div className="relative">
          <button
            type="button"
            title="Scientific & pharmaceutical symbols"
            onMouseDown={(e) => {
              e.preventDefault();
              saveSelection();
              setSymbolsOpen((v) => !v);
              setTableOpen(false);
              setAlignOpen(false);
            }}
            className={`px-2 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer ${
              symbolsOpen
                ? 'bg-[#3975E8]/14 text-[#3975E8]'
                : 'text-[#475569] hover:text-[#172554] hover:bg-white/95'
            }`}
          >
            <span className="text-xs">Ω</span>
            <span>Symbols</span>
          </button>

          {symbolsOpen && (
            <div className="absolute left-0 top-full mt-1.5 z-40 w-80 max-w-[88vw] glass-panel-strong rounded-2xl p-3 shadow-xl space-y-2.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={symbolSearch}
                  onChange={(e) => setSymbolSearch(e.target.value)}
                  placeholder="Search α, pKa, H₂SO₄, ⇌, μg…"
                  className="glass-input w-full rounded-xl pl-8 pr-2.5 py-1.5 text-xs"
                />
              </div>

              {!symbolSearch.trim() && (
                <div className="flex flex-wrap gap-1">
                  {SYMBOL_CATEGORIES.map((cat) => (
                    <button
                      key={cat.key}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setSymbolTab(cat.key);
                      }}
                      className={`px-2 py-0.5 rounded-lg text-[10px] font-semibold cursor-pointer transition-colors ${
                        symbolTab === cat.key
                          ? 'bg-[#3975E8] text-white'
                          : 'bg-white/80 text-[#64748B] hover:text-[#172554]'
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-6 gap-1 max-h-44 overflow-y-auto pr-0.5">
                {filteredSymbols.map((sym) => (
                  <button
                    key={`${sym.category}-${sym.glyph}`}
                    type="button"
                    title={sym.name}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertSymbol(sym.glyph);
                    }}
                    className={`min-h-8 px-1 rounded-lg bg-white/85 hover:bg-[#3975E8]/12 hover:text-[#3975E8] border border-slate-200/70 text-xs font-medium text-[#172554] flex items-center justify-center transition-colors cursor-pointer ${
                      sym.glyph.length > 3 ? 'col-span-2 text-[11px]' : ''
                    }`}
                  >
                    {sym.glyph}
                  </button>
                ))}
                {filteredSymbols.length === 0 && (
                  <p className="col-span-6 text-[11px] text-[#64748B] text-center py-3">
                    No matching symbols found.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Dedicated Equation Editor */}
        <button
          type="button"
          title="Insert mathematical equation or chemical reaction (LaTeX / mhchem)"
          onMouseDown={(e) => {
            e.preventDefault();
            saveSelection();
            setEditingEqNode(null);
            setEditingEqInitial({ latex: '', mode: 'inline' });
            setEqModalOpen(true);
            setSymbolsOpen(false);
            setTableOpen(false);
          }}
          className="px-2 py-1 rounded-lg text-[11px] font-semibold text-[#475569] hover:text-[#3975E8] hover:bg-white/95 flex items-center gap-1 transition-colors cursor-pointer"
        >
          <Sigma className="w-3.5 h-3.5" />
          <span>Equation</span>
        </button>

        {/* Table Creator */}
        {!optionMode && (
          <div className="relative">
            <button
              type="button"
              title="Insert table"
              onMouseDown={(e) => {
                e.preventDefault();
                saveSelection();
                setTableOpen((v) => !v);
                setSymbolsOpen(false);
                setAlignOpen(false);
              }}
              className={`px-2 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer ${
                tableOpen
                  ? 'bg-[#3975E8]/14 text-[#3975E8]'
                  : 'text-[#475569] hover:text-[#172554] hover:bg-white/95'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Table</span>
            </button>

            {tableOpen && (
              <div className="absolute left-0 top-full mt-1.5 z-40 w-56 glass-panel-strong rounded-2xl p-3 shadow-xl space-y-2.5">
                <p className="text-[11px] font-semibold text-[#172554]">Insert Table</p>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] text-[#64748B] mb-0.5">Rows</label>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      value={tableRows}
                      onChange={(e) => setTableRows(Number(e.target.value))}
                      className="glass-input w-full rounded-lg px-2 py-1 text-xs font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#64748B] mb-0.5">Columns</label>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      value={tableCols}
                      onChange={(e) => setTableCols(Number(e.target.value))}
                      className="glass-input w-full rounded-lg px-2 py-1 text-xs font-mono-num"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => insertTable(tableRows, tableCols)}
                  className="glass-btn-primary w-full rounded-xl py-1.5 text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Insert {tableRows} × {tableCols} Table</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Chemical Structure / Diagram */}
        <button
          type="button"
          title="Draw chemical structure or upload / paste diagram"
          onMouseDown={(e) => {
            e.preventDefault();
            saveSelection();
            setStructureModalOpen(true);
            setSymbolsOpen(false);
            setTableOpen(false);
          }}
          className="px-2 py-1 rounded-lg text-[11px] font-semibold text-[#475569] hover:text-[#7657E8] hover:bg-white/95 flex items-center gap-1 transition-colors cursor-pointer"
        >
          <FlaskConical className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Structure</span>
        </button>

        {/* Right utility group: Undo / Redo / Clear */}
        <div className="ml-auto flex items-center gap-0.5">
          <button
            type="button"
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
            onMouseDown={(e) => {
              e.preventDefault();
              execCmd('undo');
            }}
            className={btnCls}
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="Redo (Ctrl+Y)"
            aria-label="Redo"
            onMouseDown={(e) => {
              e.preventDefault();
              execCmd('redo');
            }}
            className={btnCls}
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="Clear formatting"
            aria-label="Clear formatting"
            onMouseDown={(e) => {
              e.preventDefault();
              handleClearFormatting();
            }}
            className={btnCls}
          >
            <Eraser className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Selected Diagram Resize Controls */}
      {selectedImgEl && (
        <div className="px-3 py-1.5 bg-[#E9F2FF]/75 border-b border-[#3975E8]/15 flex flex-wrap items-center gap-2 text-[11px] text-[#172554]">
          <span className="font-semibold text-[#3975E8]">Diagram Width:</span>
          {[35, 50, 65, 80, 100].map((pct) => (
            <button
              key={pct}
              type="button"
              onClick={() => handleResizeSelectedImg(pct)}
              className={`px-2 py-0.5 rounded-md font-mono-num font-semibold cursor-pointer ${
                selectedImgWidth === pct
                  ? 'bg-[#3975E8] text-white'
                  : 'bg-white/90 text-[#475569] hover:text-[#172554]'
              }`}
            >
              {pct}%
            </button>
          ))}
          <button
            type="button"
            onClick={handleRemoveSelectedImg}
            className="ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 hover:bg-rose-100 font-semibold cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            <span>Remove</span>
          </button>
        </div>
      )}

      {/* Editable Scientific Surface */}
      <div
        id={id}
        ref={editorRef}
        contentEditable
        role="textbox"
        aria-multiline="true"
        aria-label={ariaLabel}
        data-placeholder={placeholder}
        onInput={emitChange}
        onBlur={saveSelection}
        onKeyUp={saveSelection}
        onClick={handleEditorClick}
        onPaste={handlePaste}
        suppressContentEditableWarning
        className={`academic-rich-editor academic-rich-content w-full ${
          optionMode
            ? 'min-h-[42px] max-h-[160px] px-3 py-2 text-[13px]'
            : compact
            ? 'min-h-[96px] max-h-[340px] px-3.5 py-2.5 text-sm'
            : 'min-h-[126px] max-h-[340px] px-3.5 py-2.5 text-sm'
        } overflow-y-auto text-[#172554] leading-relaxed focus:outline-none`}
      />

      {eqModalOpen && (
        <EquationEditorModal
          initialLatex={editingEqInitial.latex}
          initialMode={editingEqInitial.mode}
          isEditing={Boolean(editingEqNode)}
          onInsert={handleInsertOrUpdateEquation}
          onClose={() => {
            setEqModalOpen(false);
            setEditingEqNode(null);
          }}
        />
      )}

      {structureModalOpen && (
        <ChemicalStructureModal
          onInsert={handleInsertStructure}
          onClose={() => setStructureModalOpen(false)}
        />
      )}
    </div>
  );
};
