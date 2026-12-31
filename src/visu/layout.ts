/**
 * Offline visual validation for generated Visu pages: bounds, overlap,
 * touch targets, spacing, contrast and a lightweight text-fit heuristic.
 */
import { VisuElementSpec, VisuPageSpec, parseColorUint } from './generator';

export type LayoutSeverity = 'error' | 'warning' | 'info';

export interface LayoutIssue {
  severity: LayoutSeverity;
  code: string;
  elementIndex?: number;
  elementName?: string;
  relatedIndex?: number;
  message: string;
}

export interface LayoutReport {
  ok: boolean;
  page: string;
  width: number;
  height: number;
  errorCount: number;
  warningCount: number;
  issues: LayoutIssue[];
}

export interface AutoFixResult {
  spec: VisuPageSpec;
  moved: number;
  issuesBefore: LayoutIssue[];
  issuesAfter: LayoutIssue[];
}

function isLine(el: VisuElementSpec): boolean {
  return el.type === 'line';
}

/** Large text-less label / rectangle / frame / container controls may host children intentionally. */
export function isContainerElement(el: VisuElementSpec): boolean {
  if (el.type === 'frame' || el.type === 'group-box' || el.type === 'tab-control') return true;
  if (el.type === 'line') return false;
  if (el.type === 'label' || el.type === 'rectangle') {
    const hasInput = !!(el.inputActions && el.inputActions.length > 0);
    const hasColorBinding = !!(el.colorVar || el.textVar || el.var);
    return !hasInput && !hasColorBinding && !(el.text && el.text.trim()) && el.width >= 120 && el.height >= 60;
  }
  return false;
}

const INTERACTIVE_TYPES = new Set([
  'button', 'textfield', 'checkbox', 'combobox', 'combobox-table', 'radio-button',
  'slider', 'spin-control', 'invisible-input', 'scrollbar', 'dip-switch', 'power-switch',
  'push-switch', 'push-switch-led', 'rocker-switch', 'rotary-switch', 'date-range-selector',
  'time-selector', 'datetime-picker', 'text-editor',
]);

export function isInteractiveElement(el: VisuElementSpec): boolean {
  return INTERACTIVE_TYPES.has(el.type) || !!(el.inputActions && el.inputActions.length > 0);
}

function overlapRect(a: VisuElementSpec, b: VisuElementSpec): { w: number; h: number; area: number } {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const w = Math.max(0, x2 - x1);
  const h = Math.max(0, y2 - y1);
  return { w, h, area: w * h };
}

function labelOf(el: VisuElementSpec, index: number): string {
  return el.name ? `${el.name}` : `#${index + 1} ${el.type}`;
}

function cssLuminance(colorInput: string | undefined): number | null {
  if (!colorInput) return null;
  const text = String(colorInput).trim().toLowerCase();
  if (text === 'transparent' || text === '0') return null;
  try {
    const uint = Number(parseColorUint(colorInput, 0)) >>> 0;
    const alpha = (uint >>> 24) & 0xff;
    if (alpha < 16) return null;
    const channels = [((uint >>> 16) & 0xff) / 255, ((uint >>> 8) & 0xff) / 255, (uint & 0xff) / 255].map((c) =>
      c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
    );
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  } catch {
    return null;
  }
}

function contrastRatio(a: string | undefined, b: string | undefined): number | null {
  const la = cssLuminance(a);
  const lb = cssLuminance(b);
  if (la === null || lb === null) return null;
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

function estimatedTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code > 0x2e80) width += fontSize * 1.0;
    else if (code >= 65 && code <= 90) width += fontSize * 0.65;
    else width += fontSize * 0.56;
  }
  return width;
}

const TEXT_TYPES = new Set(['label', 'button', 'textfield', 'combobox', 'checkbox', 'radio-button']);

/**
 * Check page layout. Containers (large text-less labels/rectangles, frames,
 * group boxes) are allowed to overlap their children, while leaf controls and
 * text elements must not overlap each other.
 */
export function checkLayout(spec: VisuPageSpec): LayoutReport {
  const width = Math.trunc(spec.width ?? 800);
  const height = Math.trunc(spec.height ?? 600);
  const elements = spec.elements ?? [];
  const issues: LayoutIssue[] = [];

  elements.forEach((el, i) => {
    const name = labelOf(el, i);
    if (!Number.isFinite(el.x) || !Number.isFinite(el.y) || !Number.isFinite(el.width) || !Number.isFinite(el.height)) {
      issues.push({ severity: 'error', code: 'INVALID_GEOMETRY', elementIndex: i, elementName: name, message: `${name} 坐标/尺寸不是有效数字` });
      return;
    }
    if (el.width <= 0 || el.height <= 0) {
      issues.push({ severity: 'error', code: 'NON_POSITIVE_SIZE', elementIndex: i, elementName: name, message: `${name} 宽高必须大于 0` });
    }
    if (el.x < 0 || el.y < 0) {
      issues.push({ severity: 'error', code: 'NEGATIVE_POSITION', elementIndex: i, elementName: name, message: `${name} 起点 (${el.x},${el.y}) 超出页面左上边界` });
    }
    if (el.x + el.width > width) {
      issues.push({ severity: 'error', code: 'OUT_OF_BOUNDS_RIGHT', elementIndex: i, elementName: name, message: `${name} 右边界 ${el.x + el.width} 超出页面宽度 ${width}` });
    }
    if (el.y + el.height > height) {
      issues.push({ severity: 'error', code: 'OUT_OF_BOUNDS_BOTTOM', elementIndex: i, elementName: name, message: `${name} 下边界 ${el.y + el.height} 超出页面高度 ${height}` });
    }

    if (isInteractiveElement(el)) {
      if (el.type === 'button' && (el.height < 32 || el.width < 44)) {
        issues.push({ severity: 'warning', code: 'SMALL_TOUCH_TARGET', elementIndex: i, elementName: name, message: `${name} 触摸目标 ${el.width}x${el.height} 小于建议的 44x32` });
      } else if (el.height < 24) {
        issues.push({ severity: 'warning', code: 'SMALL_CONTROL', elementIndex: i, elementName: name, message: `${name} 高度 ${el.height} 小于 24px，交互不便` });
      }
    }

    if (TEXT_TYPES.has(el.type) && el.text && !el.text.includes('%')) {
      const fontSize = el.fontSize ?? 12;
      const required = estimatedTextWidth(el.text, fontSize);
      if (required > el.width - 8) {
        issues.push({ severity: 'warning', code: 'TEXT_OVERFLOW', elementIndex: i, elementName: name, message: `${name} 文本 "${el.text}" 估算宽度 ${Math.round(required)}px 超过可用宽度 ${el.width - 8}px` });
      }
    }

    if (TEXT_TYPES.has(el.type) && el.fontColor && el.fill) {
      const ratio = contrastRatio(el.fontColor, el.fill);
      if (ratio !== null && ratio < 3.0) {
        issues.push({ severity: 'warning', code: 'LOW_CONTRAST', elementIndex: i, elementName: name, message: `${name} 文字/背景对比度 ${ratio.toFixed(2)}:1 低于 3:1` });
      }
    }
  });

  // Pairwise overlap (ignore lines and containers; identical containers' children are checked separately).
  for (let i = 0; i < elements.length; i++) {
    const a = elements[i];
    if (isLine(a) || isContainerElement(a)) continue;
    for (let j = i + 1; j < elements.length; j++) {
      const b = elements[j];
      if (isLine(b) || isContainerElement(b)) continue;
      const ov = overlapRect(a, b);
      if (ov.w > 2 && ov.h > 2 && ov.area > 4) {
        issues.push({
          severity: 'error',
          code: 'OVERLAP',
          elementIndex: i,
          elementName: labelOf(a, i),
          relatedIndex: j,
          message: `${labelOf(a, i)} 与 ${labelOf(b, j)} 重叠 ${ov.w}x${ov.h}px`,
        });
      }
    }
  }

  // Spacing between interactive controls aligned in a row / column.
  for (let i = 0; i < elements.length; i++) {
    const a = elements[i];
    if (!isInteractiveElement(a)) continue;
    for (let j = i + 1; j < elements.length; j++) {
      const b = elements[j];
      if (!isInteractiveElement(b)) continue;
      const verticalOverlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      const horizontalOverlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      if (verticalOverlap > Math.min(a.height, b.height) * 0.5) {
        const gap = Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width);
        if (gap > 0 && gap < 4) {
          issues.push({ severity: 'warning', code: 'TIGHT_HORIZONTAL_GAP', elementIndex: i, elementName: labelOf(a, i), relatedIndex: j, message: `${labelOf(a, i)} 与 ${labelOf(b, j)} 水平间距仅 ${gap}px` });
        }
      }
      if (horizontalOverlap > Math.min(a.width, b.width) * 0.5) {
        const gap = Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height);
        if (gap > 0 && gap < 4) {
          issues.push({ severity: 'warning', code: 'TIGHT_VERTICAL_GAP', elementIndex: i, elementName: labelOf(a, i), relatedIndex: j, message: `${labelOf(a, i)} 与 ${labelOf(b, j)} 垂直间距仅 ${gap}px` });
        }
      }
    }
  }

  const errorCount = issues.filter((x) => x.severity === 'error').length;
  const warningCount = issues.filter((x) => x.severity === 'warning').length;
  return {
    ok: errorCount === 0,
    page: spec.name ?? '',
    width,
    height,
    errorCount,
    warningCount,
    issues,
  };
}

function boundsSafe(el: VisuElementSpec, width: number, height: number): VisuElementSpec {
  return {
    ...el,
    x: Math.max(0, Math.min(Math.trunc(el.x), Math.max(0, width - el.width))),
    y: Math.max(0, Math.min(Math.trunc(el.y), Math.max(0, height - el.height))),
  };
}

/**
 * Resolve leaf/leaf overlaps by shifting the later element down (then right if
 * the bottom is reached). Never moves decorative containers or lines.
 */
export function autoFixLayout(input: VisuPageSpec, gap = 8, maxPasses = 60): AutoFixResult {
  const width = Math.trunc(input.width ?? 800);
  const height = Math.trunc(input.height ?? 600);
  const spec: VisuPageSpec = { ...input, elements: (input.elements ?? []).map((el) => ({ ...el })) };
  const before = checkLayout(spec).issues;
  const elements = spec.elements!;
  let moved = 0;
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = false;
    for (let i = 0; i < elements.length; i++) {
      const a = elements[i];
      if (isLine(a) || isContainerElement(a)) continue;
      for (let j = i + 1; j < elements.length; j++) {
        const b = elements[j];
        if (isLine(b) || isContainerElement(b)) continue;
        const ov = overlapRect(a, b);
        if (!(ov.w > 2 && ov.h > 2 && ov.area > 4)) continue;
        const candidateDown = boundsSafe({ ...b, y: a.y + a.height + gap }, width, height);
        const stillDown = overlapRect(a, candidateDown).area > 4;
        if (!stillDown) {
          elements[j] = candidateDown;
        } else {
          const candidateRight = boundsSafe({ ...b, x: a.x + a.width + gap, y: b.y }, width, height);
          if (overlapRect(a, candidateRight).area <= 4) {
            elements[j] = candidateRight;
          } else {
            // Last resort: push below the lowest conflicting element, clamped.
            elements[j] = boundsSafe({ ...b, y: Math.min(height - b.height, a.y + a.height + gap) }, width, height);
          }
        }
        moved += 1;
        changed = true;
      }
    }
    for (let i = 0; i < elements.length; i++) elements[i] = boundsSafe(elements[i], width, height);
    if (!changed) break;
  }
  const after = checkLayout(spec).issues;
  return { spec, moved, issuesBefore: before, issuesAfter: after };
}

export function formatLayoutReport(report: LayoutReport): string {
  const lines: string[] = [];
  lines.push(`页面 ${report.page} (${report.width}x${report.height}): ${report.errorCount} error / ${report.warningCount} warning`);
  for (const issue of report.issues.slice(0, 60)) {
    lines.push(`- [${issue.severity.toUpperCase()}] ${issue.code}: ${issue.message}`);
  }
  if (report.issues.length > 60) lines.push(`... 另有 ${report.issues.length - 60} 条`);
  return lines.join('\n');
}