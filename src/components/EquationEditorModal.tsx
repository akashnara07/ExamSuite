import React, { useState } from 'react';
import { X, Sigma, FlaskConical, Calculator, Check } from 'lucide-react';
import { MathFormula } from '../utils/richText';

interface EquationTemplate {
  label: string;
  latex: string;
  preview: string;
}

const EQUATION_TABS: Record<
  'math' | 'chemistry' | 'pharmacy' | 'multiline',
  { label: string; templates: EquationTemplate[] }
> = {
  math: {
    label: 'Mathematics',
    templates: [
      { label: 'Fraction', latex: '\\frac{a}{b}', preview: '\\frac{a}{b}' },
      { label: 'Square Root', latex: '\\sqrt{x}', preview: '\\sqrt{x}' },
      { label: 'nth Root', latex: '\\sqrt[n]{x}', preview: '\\sqrt[n]{x}' },
      { label: 'Power', latex: 'x^{n}', preview: 'x^{n}' },
      { label: 'Subscript', latex: 'x_{i}', preview: 'x_{i}' },
      { label: 'Summation', latex: '\\sum_{i=1}^{n} x_i', preview: '\\sum_{i=1}^{n} x_i' },
      { label: 'Integral', latex: '\\int_{a}^{b} f(x)\\,dx', preview: '\\int_{a}^{b} f(x)\\,dx' },
      { label: 'Derivative', latex: '\\frac{dC}{dt} = -kC', preview: '\\frac{dC}{dt} = -kC' },
      { label: 'Logarithm', latex: '\\log_{10}\\left(\\frac{A}{B}\\right)', preview: '\\log_{10}\\left(\\frac{A}{B}\\right)' },
      { label: 'Mean ± SD', latex: '\\bar{x} \\pm \\sigma', preview: '\\bar{x} \\pm \\sigma' },
    ],
  },
  chemistry: {
    label: 'Chemistry (mhchem)',
    templates: [
      { label: 'Reaction', latex: '\\ce{2H2 + O2 -> 2H2O}', preview: '\\ce{2H2 + O2 -> 2H2O}' },
      { label: 'Equilibrium', latex: '\\ce{CH3COOH <=> CH3COO- + H+}', preview: '\\ce{CH3COOH <=> CH3COO- + H+}' },
      { label: 'Catalyst Arrow', latex: '\\ce{R-COOH + R\'-OH ->[H2SO4][\\Delta] R-COOR\' + H2O}', preview: '\\ce{R-COOH + R\'-OH ->[H2SO4][\\Delta] R-COOR\' + H2O}' },
      { label: 'Ionic Charge', latex: '\\ce{Ca^{2+} + 2Cl- -> CaCl2}', preview: '\\ce{Ca^{2+} + 2Cl- -> CaCl2}' },
      { label: 'Hydrate', latex: '\\ce{CuSO4.5H2O}', preview: '\\ce{CuSO4.5H2O}' },
      { label: 'Gas / Precipitate', latex: '\\ce{Ag+ + Cl- -> AgCl v}', preview: '\\ce{Ag+ + Cl- -> AgCl v}' },
      { label: 'Acid Formula', latex: '\\ce{H2SO4}', preview: '\\ce{H2SO4}' },
      { label: 'Redox Half', latex: '\\ce{MnO4- + 8H+ + 5e- -> Mn^{2+} + 4H2O}', preview: '\\ce{MnO4- + 8H+ + 5e- -> Mn^{2+} + 4H2O}' },
    ],
  },
  pharmacy: {
    label: 'Pharmaceutical Sciences',
    templates: [
      { label: 'Henderson–Hasselbalch', latex: '\\mathrm{pH} = \\mathrm{p}K_a + \\log\\frac{[\\ce{A-}]}{[\\ce{HA}]}', preview: '\\mathrm{pH} = \\mathrm{p}K_a + \\log\\frac{[\\ce{A-}]}{[\\ce{HA}]}' },
      { label: 'Michaelis–Menten', latex: 'v = \\frac{V_{\\max}[S]}{K_m + [S]}', preview: 'v = \\frac{V_{\\max}[S]}{K_m + [S]}' },
      { label: 'First-Order Half-Life', latex: 't_{1/2} = \\frac{0.693}{k_e}', preview: 't_{1/2} = \\frac{0.693}{k_e}' },
      { label: 'Clearance & Vd', latex: 'CL = k_e \\cdot V_d = \\frac{0.693 \\cdot V_d}{t_{1/2}}', preview: 'CL = k_e \\cdot V_d' },
      { label: 'Beer–Lambert Law', latex: 'A = \\varepsilon \\cdot c \\cdot l', preview: 'A = \\varepsilon \\cdot c \\cdot l' },
      { label: 'Arrhenius Equation', latex: 'k = A \\, e^{-E_a / RT}', preview: 'k = A \\, e^{-E_a / RT}' },
      { label: 'Bioavailability (F)', latex: 'F = \\frac{\\mathrm{AUC}_{\\text{oral}} \\cdot D_{\\text{IV}}}{\\mathrm{AUC}_{\\text{IV}} \\cdot D_{\\text{oral}}} \\times 100', preview: 'F = \\frac{\\mathrm{AUC}_{\\text{oral}}}{\\mathrm{AUC}_{\\text{IV}}}' },
      { label: 'Noyes–Whitney', latex: '\\frac{dC}{dt} = \\frac{D \\cdot S}{V \\cdot h}(C_s - C)', preview: '\\frac{dC}{dt} = \\frac{D \\cdot S}{V \\cdot h}(C_s - C)' },
    ],
  },
  multiline: {
    label: 'Multi-line',
    templates: [
      {
        label: 'Aligned Steps',
        latex: '\\begin{aligned}\n\\mathrm{pH} &= \\mathrm{p}K_a + \\log\\frac{[\\text{Salt}]}{[\\text{Acid}]} \\\\\n&= 4.76 + \\log(1.0) = 4.76\n\\end{aligned}',
        preview: '\\begin{aligned} a &= b \\\\ &= c \\end{aligned}',
      },
      {
        label: 'Two-Step Reaction',
        latex: '\\begin{aligned}\n\\ce{A + B &-> C} \\\\\n\\ce{C + D &-> E + H2O}\n\\end{aligned}',
        preview: '\\ce{A + B -> C}',
      },
      {
        label: 'Piecewise / Cases',
        latex: 'C(t) = \\begin{cases} C_0 e^{-kt}, & t \\ge 0 \\\\ 0, & t < 0 \\end{cases}',
        preview: 'C(t) = \\begin{cases} C_0 e^{-kt} \\\\ 0 \\end{cases}',
      },
    ],
  },
};

interface EquationEditorModalProps {
  initialLatex?: string;
  initialMode?: 'inline' | 'block';
  isEditing?: boolean;
  onInsert: (latex: string, mode: 'inline' | 'block') => void;
  onClose: () => void;
}

export const EquationEditorModal: React.FC<EquationEditorModalProps> = ({
  initialLatex = '',
  initialMode = 'inline',
  isEditing = false,
  onInsert,
  onClose,
}) => {
  const [latex, setLatex] = useState<string>(initialLatex);
  const [mode, setMode] = useState<'inline' | 'block'>(initialMode);
  const [activeTab, setActiveTab] = useState<'math' | 'chemistry' | 'pharmacy' | 'multiline'>('math');

  const insertSnippet = (snippet: string) => {
    setLatex((prev) => (prev.trim() ? `${prev} ${snippet}` : snippet));
  };

  const handleConfirm = () => {
    const trimmed = latex.trim();
    if (!trimmed) return;
    onInsert(trimmed, mode);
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
        aria-label="Scientific Equation Editor"
        className="relative z-10 glass-panel-strong rounded-3xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        <div className="px-5 py-4 border-b hairline-divider flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="icon-glass-blue w-9 h-9 rounded-xl flex items-center justify-center">
              <Sigma className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-display text-base font-bold text-[#172554]">
                {isEditing ? 'Edit Scientific Equation' : 'Equation & Chemical Formula Editor'}
              </h3>
              <p className="text-[11px] text-[#64748B]">
                Supports LaTeX math and chemical equations via <span className="font-mono-num">\ce&#123;...&#125;</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close equation editor"
            className="glass-btn rounded-xl p-2 text-[#64748B] hover:text-[#172554] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Template Category Tabs */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['math', 'Mathematics', Calculator],
                ['chemistry', 'Chemistry', FlaskConical],
                ['pharmacy', 'Pharmacy Formulas', Sigma],
                ['multiline', 'Multi-line', Sigma],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`rounded-xl px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                  activeTab === key
                    ? 'glass-btn-primary'
                    : 'glass-btn text-[#475569] hover:text-[#172554]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {/* Template Quick-Insert Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
            {EQUATION_TABS[activeTab].templates.map((tpl) => (
              <button
                key={tpl.label}
                type="button"
                onClick={() => {
                  if (activeTab === 'multiline') setMode('block');
                  insertSnippet(tpl.latex);
                }}
                className="rounded-xl bg-white/80 hover:bg-white border border-white/95 hover:border-[#3975E8]/40 px-2.5 py-2 text-left transition-all cursor-pointer shadow-xs"
              >
                <div className="text-[10px] font-semibold text-[#64748B] truncate mb-1">
                  {tpl.label}
                </div>
                <div className="text-xs text-[#172554] overflow-hidden text-ellipsis whitespace-nowrap">
                  <MathFormula latex={tpl.preview} />
                </div>
              </button>
            ))}
          </div>

          {/* LaTeX / mhchem Input */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label htmlFor="eq-latex-input" className="text-xs font-semibold text-[#172554]">
                Equation Expression (LaTeX / \ce&#123;...&#125;)
              </label>
              <div className="inline-flex items-center rounded-xl bg-white/75 border border-white/90 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setMode('inline')}
                  className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer transition-colors ${
                    mode === 'inline'
                      ? 'bg-[#3975E8] text-white'
                      : 'text-[#64748B] hover:text-[#172554]'
                  }`}
                >
                  Inline
                </button>
                <button
                  type="button"
                  onClick={() => setMode('block')}
                  className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer transition-colors ${
                    mode === 'block'
                      ? 'bg-[#3975E8] text-white'
                      : 'text-[#64748B] hover:text-[#172554]'
                  }`}
                >
                  Centered Block
                </button>
              </div>
            </div>
            <textarea
              id="eq-latex-input"
              rows={3}
              value={latex}
              onChange={(e) => setLatex(e.target.value)}
              placeholder="e.g., \ce{2H2 + O2 -> 2H2O} or \frac{dC}{dt} = -kC"
              className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm font-mono-num leading-relaxed"
              autoFocus
            />
          </div>

          {/* Live Rendered Preview */}
          <div className="rounded-2xl bg-white/85 border border-[#3975E8]/20 p-4">
            <p className="text-[11px] font-semibold text-[#64748B] uppercase tracking-wider mb-2">
              Live Rendered Preview
            </p>
            <div className="min-h-[54px] flex items-center justify-center text-[#172554] overflow-x-auto px-2 py-1">
              {latex.trim() ? (
                <MathFormula latex={latex.trim()} displayMode={mode === 'block'} />
              ) : (
                <span className="text-xs text-[#94A3B8]">
                  Select a template or type an equation above to preview…
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t hairline-divider flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setLatex('')}
            className="text-xs font-medium text-[#64748B] hover:text-[#172554] cursor-pointer px-2 py-1"
          >
            Clear
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="glass-btn rounded-xl px-4 py-2 text-xs font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!latex.trim()}
              onClick={handleConfirm}
              className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{isEditing ? 'Update Equation' : 'Insert Equation'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
