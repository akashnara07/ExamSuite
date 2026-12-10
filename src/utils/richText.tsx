import React, { useEffect, useMemo, useRef } from 'react';
import katex from 'katex';
import 'katex/contrib/mhchem';

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

const ALLOWED_TAGS = new Set([
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'strike',
  'sup',
  'sub',
  'p',
  'br',
  'ul',
  'ol',
  'li',
  'blockquote',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'img',
  'span',
]);

const ALLOWED_ALIGNS = new Set(['left', 'center', 'right', 'justify']);

const DROP_ENTIRELY_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'xml',
  'meta',
  'link',
  'head',
  'title',
  'noscript',
  'template',
  'form',
  'input',
  'button',
  'textarea',
  'select',
]);

export function isSafeImageDataUrl(src: string | null | undefined): boolean {
  if (!src) return false;
  const trimmed = src.trim();
  if (trimmed.length > 4_500_000) return false; // Guard against oversized payloads (~3.3MB binary)
  return SAFE_DATA_IMAGE_RE.test(trimmed);
}

export function clampImageWidth(raw: string | number | null | undefined): number {
  const num = typeof raw === 'number' ? raw : parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(num)) return 65;
  return Math.max(25, Math.min(100, Math.round(num)));
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Strips Microsoft Word / Office conditional comments, XML blocks, and unsafe markup
 * prior to DOM parsing so pasted academic content stays clean and lightweight.
 */
function stripOfficeNoise(rawHtml: string): string {
  return rawHtml
    .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<xml[\s\S]*?<\/xml>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<\/?o:[^>]*>/gi, '')
    .replace(/<\/?w:[^>]*>/gi, '')
    .replace(/<\/?m:[^>]*>/gi, '')
    .replace(/<\/?v:[^>]*>/gi, '');
}

function parseStyleMap(styleText: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!styleText) return map;
  for (const part of styleText.split(';')) {
    const colonIdx = part.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = part.slice(0, colonIdx).trim().toLowerCase();
    const val = part.slice(colonIdx + 1).trim().toLowerCase();
    if (key && val) map.set(key, val);
  }
  return map;
}

function detectIndentLevel(el: Element, styles: Map<string, string>): number {
  const existing = parseInt(el.getAttribute('data-indent') || '', 10);
  if (Number.isFinite(existing) && existing >= 1 && existing <= 4) return existing;

  const ml = styles.get('margin-left') || styles.get('padding-left') || '';
  if (!ml) return 0;
  const match = ml.match(/([\d.]+)\s*(px|pt|in|cm|em|rem)/i);
  if (!match) return 0;
  const val = parseFloat(match[1]);
  const unit = match[2].toLowerCase();
  let px = val;
  if (unit === 'pt') px = val * 1.33;
  else if (unit === 'in') px = val * 96;
  else if (unit === 'cm') px = val * 37.8;
  else if (unit === 'em' || unit === 'rem') px = val * 16;

  if (px < 18) return 0;
  return Math.max(1, Math.min(4, Math.round(px / 28)));
}

function detectAlignment(el: Element, styles: Map<string, string>): string | null {
  const attrAlign = (el.getAttribute('data-align') || el.getAttribute('align') || '')
    .trim()
    .toLowerCase();
  if (ALLOWED_ALIGNS.has(attrAlign) && attrAlign !== 'left') return attrAlign;

  const styleAlign = (styles.get('text-align') || '').split(/\s+/)[0];
  if (ALLOWED_ALIGNS.has(styleAlign) && styleAlign !== 'left') return styleAlign;
  return null;
}

function sanitizeNodeToHtml(node: Node, normalizeWordStyles: boolean): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return escapeHtmlText(node.textContent ?? '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as Element;
  const rawTag = el.tagName.toLowerCase();

  if (DROP_ENTIRELY_TAGS.has(rawTag)) return '';

  // Dedicated equation token: <span data-latex="..." data-eq-mode="inline|block">
  const latexAttr = el.getAttribute('data-latex');
  if (latexAttr !== null) {
    const cleanLatex = latexAttr.trim().slice(0, 2000);
    if (!cleanLatex) return '';
    const mode = el.getAttribute('data-eq-mode') === 'block' ? 'block' : 'inline';
    return `<span data-latex="${escapeHtmlAttr(cleanLatex)}" data-eq-mode="${mode}"></span>`;
  }

  // Image / chemical structure diagram
  if (rawTag === 'img') {
    const src = el.getAttribute('src') ?? '';
    if (!isSafeImageDataUrl(src)) return '';
    const alt = (el.getAttribute('alt') ?? 'Scientific diagram').trim().slice(0, 180);
    const width = clampImageWidth(el.getAttribute('data-width') ?? el.getAttribute('width'));
    const kind = el.getAttribute('data-kind') === 'structure' ? 'structure' : 'diagram';
    return `<img src="${escapeHtmlAttr(src.trim())}" alt="${escapeHtmlAttr(alt)}" data-width="${width}" data-kind="${kind}" />`;
  }

  if (rawTag === 'br') return '<br />';

  const styles = normalizeWordStyles ? parseStyleMap(el.getAttribute('style')) : new Map<string, string>();

  // Recurse children first
  const childrenHtml = Array.from(el.childNodes)
    .map((child) => sanitizeNodeToHtml(child, normalizeWordStyles))
    .join('');

  // Map heading tags and divs into clean paragraphs
  let tag = rawTag;
  if (tag === 'div' || tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
    tag = 'p';
  }

  // If element is a non-allowed wrapper (e.g., <font>, <a>, <section>, <article>), unwrap but preserve inline Word semantic styles
  const isWrapperSpan = tag === 'span' || !ALLOWED_TAGS.has(tag);

  let wrapped = childrenHtml;

  if (normalizeWordStyles) {
    const fw = styles.get('font-weight') || '';
    const fs = styles.get('font-style') || '';
    const td = styles.get('text-decoration') || styles.get('text-decoration-line') || '';
    const va = styles.get('vertical-align') || '';

    if ((fw === 'bold' || fw === '700' || fw === '600' || fw === '800') && rawTag !== 'b' && rawTag !== 'strong' && rawTag !== 'th') {
      wrapped = `<strong>${wrapped}</strong>`;
    }
    if (fs === 'italic' && rawTag !== 'i' && rawTag !== 'em') {
      wrapped = `<em>${wrapped}</em>`;
    }
    if (td.includes('underline') && rawTag !== 'u') {
      wrapped = `<u>${wrapped}</u>`;
    }
    if (td.includes('line-through') && rawTag !== 's' && rawTag !== 'del' && rawTag !== 'strike') {
      wrapped = `<s>${wrapped}</s>`;
    }
    if ((va === 'super' || va === 'top' || va.startsWith('text-top')) && rawTag !== 'sup') {
      wrapped = `<sup>${wrapped}</sup>`;
    } else if ((va === 'sub' || va === 'bottom') && rawTag !== 'sub') {
      wrapped = `<sub>${wrapped}</sub>`;
    }
  }

  if (isWrapperSpan) {
    return wrapped;
  }

  // Normalize synonyms to canonical tags
  if (tag === 'b') tag = 'strong';
  if (tag === 'i') tag = 'em';
  if (tag === 'del' || tag === 'strike') tag = 's';

  // Block attributes: alignment & indent
  if (tag === 'p' || tag === 'blockquote' || tag === 'li') {
    const attrs: string[] = [];
    const align = detectAlignment(el, styles);
    if (align) attrs.push(`data-align="${align}"`);
    const indent = detectIndentLevel(el, styles);
    if (indent > 0 && tag === 'p') attrs.push(`data-indent="${indent}"`);
    const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
    return `<${tag}${attrStr}>${wrapped}</${tag}>`;
  }

  // Table cell spans (safe bounded integers only)
  if (tag === 'td' || tag === 'th') {
    const attrs: string[] = [];
    const colspan = parseInt(el.getAttribute('colspan') || '', 10);
    const rowspan = parseInt(el.getAttribute('rowspan') || '', 10);
    if (Number.isFinite(colspan) && colspan > 1 && colspan <= 12) attrs.push(`colspan="${colspan}"`);
    if (Number.isFinite(rowspan) && rowspan > 1 && rowspan <= 12) attrs.push(`rowspan="${rowspan}"`);
    const align = detectAlignment(el, styles);
    if (align) attrs.push(`data-align="${align}"`);
    const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
    return `<${tag}${attrStr}>${wrapped}</${tag}>`;
  }

  return `<${tag}>${wrapped}</${tag}>`;
}

/**
 * Node-safe fallback sanitizer (used only when DOMParser is unavailable, e.g., CLI unit tests).
 */
function fallbackSanitizeWithoutDom(html: string): string {
  const cleaned = stripOfficeNoise(html)
    .replace(/<(iframe|object|embed|svg|math|form|input|button|textarea|select)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\sstyle\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
    .replace(/javascript\s*:/gi, '');

  return cleaned.replace(
    /<\/?([a-zA-Z0-9:-]+)((?:"[^"]*"|'[^']*'|[^'">])*)>/g,
    (full, rawTag: string, rawAttrs: string) => {
    const tag = rawTag.toLowerCase();
    const isClosing = full.startsWith('</');
    if (tag === 'div') return isClosing ? '</p>' : '<p>';
    if (tag === 'b') return isClosing ? '</strong>' : '<strong>';
    if (tag === 'i') return isClosing ? '</em>' : '<em>';
    if (tag === 'del' || tag === 'strike') return isClosing ? '</s>' : '<s>';
    if (!ALLOWED_TAGS.has(tag)) return '';
    if (isClosing) return `</${tag}>`;
    if (tag === 'br') return '<br />';
    if (tag === 'span') {
      const latexMatch = rawAttrs.match(/data-latex\s*=\s*"([^"]*)"/i);
      if (!latexMatch) return '';
      const modeMatch = rawAttrs.match(/data-eq-mode\s*=\s*"(inline|block)"/i);
      return `<span data-latex="${escapeHtmlAttr(latexMatch[1].slice(0, 2000))}" data-eq-mode="${modeMatch ? modeMatch[1] : 'inline'}">`;
    }
    if (tag === 'img') {
      const srcMatch = rawAttrs.match(/src\s*=\s*"([^"]*)"/i);
      if (!srcMatch || !isSafeImageDataUrl(srcMatch[1])) return '';
      const altMatch = rawAttrs.match(/alt\s*=\s*"([^"]*)"/i);
      const widthMatch = rawAttrs.match(/data-width\s*=\s*"(\d+)"/i);
      const kindMatch = rawAttrs.match(/data-kind\s*=\s*"(structure|diagram)"/i);
      return `<img src="${escapeHtmlAttr(srcMatch[1])}" alt="${escapeHtmlAttr(altMatch?.[1] ?? 'Scientific diagram')}" data-width="${clampImageWidth(widthMatch?.[1])}" data-kind="${kindMatch?.[1] ?? 'diagram'}" />`;
    }
    return `<${tag}>`;
  });
}

/**
 * Strict allowlist sanitizer for persisted and rendered academic rich text.
 * Blocks scripts, event handlers, inline styles, unsafe URLs, and arbitrary HTML injection.
 */
export function sanitizeAcademicHtml(html: string): string {
  if (!html) return '';
  if (typeof DOMParser === 'undefined') {
    return fallbackSanitizeWithoutDom(html).trim();
  }
  const doc = new DOMParser().parseFromString(`<div>${stripOfficeNoise(html)}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return '';
  return Array.from(root.childNodes)
    .map((child) => sanitizeNodeToHtml(child, false))
    .join('')
    .trim();
}

/**
 * Normalizes HTML pasted from Microsoft Word, Google Docs, PDFs, or notes.
 * Preserves semantic bold, italic, underline, strikethrough, super/subscript, lists, tables,
 * alignment, indentation, and Unicode Greek/math/chemical characters while stripping Office bloat.
 */
export function normalizePastedAcademicHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  const stripped = stripOfficeNoise(rawHtml);
  if (typeof DOMParser === 'undefined') {
    return fallbackSanitizeWithoutDom(stripped).trim();
  }

  const doc = new DOMParser().parseFromString(`<div>${stripped}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return '';

  // Convert consecutive Word MsoListParagraph blocks into semantic <ul> or <ol> lists
  const children = Array.from(root.children);
  let i = 0;
  while (i < children.length) {
    const el = children[i];
    const cls = (el.getAttribute('class') || '').toLowerCase();
    const style = (el.getAttribute('style') || '').toLowerCase();
    const isWordList = cls.includes('msolistparagraph') || style.includes('mso-list:');

    if (isWordList) {
      const firstText = (el.textContent || '').trim();
      const isOrdered = /^\d+[.)]\s+/.test(firstText) || /^[a-z][.)]\s+/i.test(firstText);
      const listEl = doc.createElement(isOrdered ? 'ol' : 'ul');
      el.parentNode?.insertBefore(listEl, el);

      while (i < children.length) {
        const cur = children[i];
        const curCls = (cur.getAttribute('class') || '').toLowerCase();
        const curStyle = (cur.getAttribute('style') || '').toLowerCase();
        if (!curCls.includes('msolistparagraph') && !curStyle.includes('mso-list:')) break;

        const li = doc.createElement('li');
        // Strip leading Word bullet glyph or numbering text node if present
        const cloned = cur.cloneNode(true) as Element;
        const firstTextNode = cloned.firstChild;
        if (firstTextNode && firstTextNode.nodeType === Node.TEXT_NODE && firstTextNode.textContent) {
          firstTextNode.textContent = firstTextNode.textContent.replace(
            /^\s*(?:[•·●○▪▫\-–—]|\d+[.)]|[a-z][.)])\s+/i,
            ''
          );
        }
        while (cloned.firstChild) li.appendChild(cloned.firstChild);
        listEl.appendChild(li);
        cur.remove();
        i++;
      }
      continue;
    }
    i++;
  }

  return Array.from(root.childNodes)
    .map((child) => sanitizeNodeToHtml(child, true))
    .join('')
    .trim();
}

/**
 * Extracts searchable plain text from formatted HTML, including human-readable representations
 * of KaTeX equations and chemical structure alt text.
 */
export function extractPlainTextFromHtml(html: string): string {
  if (!html) return '';
  if (typeof DOMParser === 'undefined') {
    return html
      .replace(/<span[^>]*data-latex="([^"]+)"[^>]*><\/span>/gi, ' $1 ')
      .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, ' [$1] ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  const doc = new DOMParser().parseFromString(`<div>${sanitizeAcademicHtml(html)}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return '';

  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();

    const latex = el.getAttribute('data-latex');
    if (latex) {
      parts.push(latex.replace(/\\ce\{([^}]+)\}/g, '$1'));
      return;
    }
    if (tag === 'img') {
      const alt = el.getAttribute('alt') || 'Diagram';
      parts.push(`[${alt}]`);
      return;
    }
    if (tag === 'br') {
      parts.push('\n');
      return;
    }

    const isBlock = tag === 'p' || tag === 'li' || tag === 'tr' || tag === 'blockquote';
    if (tag === 'td' || tag === 'th') {
      Array.from(el.childNodes).forEach(walk);
      parts.push('\t');
      return;
    }
    Array.from(el.childNodes).forEach(walk);
    if (isBlock) parts.push('\n');
  };

  walk(root);
  return parts
    .join('')
    .replace(/\u00A0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Safely renders a LaTeX or mhchem (`\ce{...}`) expression into a DOM element using KaTeX
 * with `trust: false` to prevent all HTML/URL injection.
 */
export function renderLatexIntoElement(latex: string, element: HTMLElement, displayMode = false): void {
  try {
    katex.render(latex, element, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
      maxSize: 500,
      maxExpand: 300,
    });
  } catch {
    element.textContent = latex;
  }
}

/**
 * Safely builds live editor DOM nodes inside a contentEditable container from sanitized HTML.
 * Converts equation tokens into clickable, rendered KaTeX chips (`contentEditable="false"`).
 */
export function populateEditorDomFromHtml(container: HTMLElement, rawHtml: string): void {
  const cleanHtml = sanitizeAcademicHtml(rawHtml);
  container.replaceChildren();
  if (!cleanHtml) return;

  const parsed = new DOMParser().parseFromString(`<div>${cleanHtml}</div>`, 'text/html');
  const sourceRoot = parsed.body.firstElementChild;
  if (!sourceRoot) return;

  const buildNode = (srcNode: Node): Node | null => {
    if (srcNode.nodeType === Node.TEXT_NODE) {
      return document.createTextNode(srcNode.textContent ?? '');
    }
    if (srcNode.nodeType !== Node.ELEMENT_NODE) return null;

    const srcEl = srcNode as Element;
    const tag = srcEl.tagName.toLowerCase();

    const latex = srcEl.getAttribute('data-latex');
    if (latex !== null) {
      const mode = srcEl.getAttribute('data-eq-mode') === 'block' ? 'block' : 'inline';
      const chip = document.createElement('span');
      chip.className = 'sr-eq-chip';
      chip.setAttribute('contenteditable', 'false');
      chip.setAttribute('data-latex', latex);
      chip.setAttribute('data-eq-mode', mode);
      chip.setAttribute('title', 'Click to edit equation');
      renderLatexIntoElement(latex, chip, mode === 'block');
      return chip;
    }

    if (tag === 'img') {
      const src = srcEl.getAttribute('src') ?? '';
      if (!isSafeImageDataUrl(src)) return null;
      const width = clampImageWidth(srcEl.getAttribute('data-width'));
      const kind = srcEl.getAttribute('data-kind') === 'structure' ? 'structure' : 'diagram';
      const img = document.createElement('img');
      img.src = src;
      img.alt = srcEl.getAttribute('alt') ?? 'Scientific diagram';
      img.setAttribute('data-width', String(width));
      img.setAttribute('data-kind', kind);
      img.style.width = `${width}%`;
      img.style.maxWidth = '100%';
      img.style.height = 'auto';
      return img;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      const frag = document.createDocumentFragment();
      Array.from(srcEl.childNodes).forEach((ch) => {
        const built = buildNode(ch);
        if (built) frag.appendChild(built);
      });
      return frag;
    }

    const el = document.createElement(tag);
    for (const attr of ['data-align', 'data-indent', 'colspan', 'rowspan']) {
      const v = srcEl.getAttribute(attr);
      if (v) el.setAttribute(attr, v);
    }
    if (tag === 'table') {
      el.className = 'academic-inline-table';
    }
    Array.from(srcEl.childNodes).forEach((ch) => {
      const built = buildNode(ch);
      if (built) el.appendChild(built);
    });
    return el;
  };

  Array.from(sourceRoot.childNodes).forEach((ch) => {
    const built = buildNode(ch);
    if (built) container.appendChild(built);
  });
}

/**
 * Serializes a contentEditable container back into canonical, minimal sanitized HTML.
 * Equation chips are collapsed back to clean `<span data-latex="..." data-eq-mode="..."></span>`.
 */
export function serializeEditorDomToHtml(container: HTMLElement): string {
  return Array.from(container.childNodes)
    .map((child) => sanitizeNodeToHtml(child, true))
    .join('')
    .trim();
}

/**
 * Pure React component for rendering a KaTeX math / chemistry (`\ce{...}`) expression
 * without using dangerouslySetInnerHTML.
 */
export const MathFormula: React.FC<{
  latex: string;
  displayMode?: boolean;
  className?: string;
}> = ({ latex, displayMode = false, className }) => {
  const ref = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (ref.current) {
      renderLatexIntoElement(latex, ref.current, displayMode);
    }
  }, [latex, displayMode]);

  return (
    <span
      ref={ref}
      className={
        className ??
        (displayMode ? 'academic-eq-block' : 'academic-eq-inline')
      }
      aria-label={latex}
    />
  );
};

function renderDomNodeToReact(node: Node, key: string): React.ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;

  const el = node as Element;
  const tag = el.tagName.toLowerCase();

  // Equation token
  const latex = el.getAttribute('data-latex');
  if (latex !== null) {
    const isBlock = el.getAttribute('data-eq-mode') === 'block';
    return <MathFormula key={key} latex={latex} displayMode={isBlock} />;
  }

  // Safe raster chemical structure / scientific diagram
  if (tag === 'img') {
    const src = el.getAttribute('src') ?? '';
    if (!isSafeImageDataUrl(src)) return null;
    const alt = el.getAttribute('alt') ?? 'Scientific diagram';
    const width = clampImageWidth(el.getAttribute('data-width'));
    return (
      <figure key={key} className="my-2 max-w-full">
        <img
          src={src}
          alt={alt}
          style={{ width: `${width}%`, maxWidth: '100%', height: 'auto' }}
          className="block rounded-lg border border-slate-200/80 bg-white"
        />
      </figure>
    );
  }

  const children = Array.from(el.childNodes).map((child, idx) =>
    renderDomNodeToReact(child, `${key}-${idx}`)
  );

  const align = el.getAttribute('data-align');
  const indent = el.getAttribute('data-indent');
  const blockProps: Record<string, string | undefined> = {};
  if (align && ALLOWED_ALIGNS.has(align)) blockProps['data-align'] = align;
  if (indent && /^[1-4]$/.test(indent)) blockProps['data-indent'] = indent;

  switch (tag) {
    case 'strong':
    case 'b':
      return <strong key={key}>{children}</strong>;
    case 'em':
    case 'i':
      return <em key={key}>{children}</em>;
    case 'u':
      return <u key={key}>{children}</u>;
    case 's':
    case 'del':
    case 'strike':
      return <s key={key}>{children}</s>;
    case 'sup':
      return <sup key={key}>{children}</sup>;
    case 'sub':
      return <sub key={key}>{children}</sub>;
    case 'br':
      return <br key={key} />;
    case 'ul':
      return (
        <ul key={key} className="list-disc pl-5 my-1 space-y-0.5">
          {children}
        </ul>
      );
    case 'ol':
      return (
        <ol key={key} className="list-decimal pl-5 my-1 space-y-0.5">
          {children}
        </ol>
      );
    case 'li':
      return (
        <li key={key} {...blockProps}>
          {children}
        </li>
      );
    case 'blockquote':
      return (
        <blockquote key={key} {...blockProps}>
          {children}
        </blockquote>
      );
    case 'table':
      return (
        <table key={key} className="academic-inline-table">
          {children}
        </table>
      );
    case 'thead':
      return <thead key={key}>{children}</thead>;
    case 'tbody':
      return <tbody key={key}>{children}</tbody>;
    case 'tr':
      return <tr key={key}>{children}</tr>;
    case 'th': {
      const colSpan = parseInt(el.getAttribute('colspan') || '', 10);
      const rowSpan = parseInt(el.getAttribute('rowspan') || '', 10);
      return (
        <th
          key={key}
          colSpan={Number.isFinite(colSpan) && colSpan > 1 ? colSpan : undefined}
          rowSpan={Number.isFinite(rowSpan) && rowSpan > 1 ? rowSpan : undefined}
          {...blockProps}
        >
          {children}
        </th>
      );
    }
    case 'td': {
      const colSpan = parseInt(el.getAttribute('colspan') || '', 10);
      const rowSpan = parseInt(el.getAttribute('rowspan') || '', 10);
      return (
        <td
          key={key}
          colSpan={Number.isFinite(colSpan) && colSpan > 1 ? colSpan : undefined}
          rowSpan={Number.isFinite(rowSpan) && rowSpan > 1 ? rowSpan : undefined}
          {...blockProps}
        >
          {children}
        </td>
      );
    }
    case 'p':
    case 'div':
      return (
        <p key={key} {...blockProps}>
          {children}
        </p>
      );
    default:
      return <React.Fragment key={key}>{children}</React.Fragment>;
  }
}

/**
 * Safely renders rich academic question content (formatting, lists, tables, superscripts/subscripts,
 * KaTeX mathematical & chemical equations, and chemical structure diagrams) as a pure React tree
 * without dangerouslySetInnerHTML.
 */
export const FormattedQuestionContent: React.FC<{
  text: string;
  formattedHtml?: string;
  className?: string;
}> = ({ text, formattedHtml, className }) => {
  const rendered = useMemo(() => {
    if (!formattedHtml || !formattedHtml.trim()) return null;
    if (typeof DOMParser === 'undefined') return null;
    const clean = sanitizeAcademicHtml(formattedHtml);
    if (!clean) return null;
    const doc = new DOMParser().parseFromString(`<div>${clean}</div>`, 'text/html');
    const root = doc.body.firstElementChild;
    if (!root) return null;
    return Array.from(root.childNodes).map((child, idx) =>
      renderDomNodeToReact(child, `n-${idx}`)
    );
  }, [formattedHtml]);

  if (rendered && rendered.length > 0) {
    return <div className={`academic-rich-content ${className ?? ''}`}>{rendered}</div>;
  }
  return <span className={`whitespace-pre-wrap ${className ?? ''}`}>{text}</span>;
};
