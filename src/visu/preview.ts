/**
 * Lightweight SVG preview renderer for VisuPageSpec. Useful for fast visual
 * checks (no MetaFacture round-trip): cards, buttons, text overflow, frames.
 */
import { VisuElementSpec, VisuPageSpec, parseColorUint } from './generator';

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function color(input: string | undefined, fallback: string): { css: string; opacity: number } {
  try {
    const uint = Number(parseColorUint(input, Number(parseColorUint(fallback, 0xff000000)) | 0)) >>> 0;
    const a = ((uint >>> 24) & 0xff) / 255;
    const r = (uint >>> 16) & 0xff;
    const g = (uint >>> 8) & 0xff;
    const b = uint & 0xff;
    return { css: `rgb(${r},${g},${b})`, opacity: Number(a.toFixed(3)) };
  } catch {
    return { css: fallback, opacity: 1 };
  }
}

function textAnchor(hAlign: string | undefined): string {
  const a = (hAlign ?? 'HCENTER').toUpperCase();
  if (a === 'LEFT') return 'start';
  if (a === 'RIGHT') return 'end';
  return 'middle';
}

function anchorX(el: VisuElementSpec): number {
  const a = (el.hAlign ?? 'HCENTER').toUpperCase();
  if (a === 'LEFT') return el.x + 8;
  if (a === 'RIGHT') return el.x + el.width - 8;
  return el.x + el.width / 2;
}

function anchorY(el: VisuElementSpec, fontSize: number): number {
  const a = (el.vAlign ?? 'VCENTER').toUpperCase();
  if (a === 'TOP') return el.y + fontSize + 4;
  if (a === 'BOTTOM') return el.y + el.height - 6;
  return el.y + el.height / 2 + fontSize * 0.35;
}

function sampleValue(varName: string | undefined): string {
  const v = varName ?? '';
  if (/(StateCurrentName|StateName)$/.test(v)) return 'Idle';
  if (/UnitModeCurrentName$/.test(v)) return 'Production';
  if (/MotorState$/.test(v)) return 'Stopped';
  if (/CylState$/.test(v)) return 'Retracted';
  if (/ValveState$/.test(v)) return 'Closed';
  if (/(AlarmText|Alarm\[0\]\.Text)$/.test(v)) return 'No active alarm';
  if (/StopReason\.Text$/.test(v)) return 'None';
  return '';
}

function sampleActive(varName: string | undefined): boolean {
  if (!varName) return false;
  return /aStateActive\[4\]/.test(varName) || /aModeActive\[1\]/.test(varName);
}
function roleColor(styleRole: string | undefined): string {
  const s = String(styleRole ?? '');
  if (/Red/i.test(s)) return '#FF3B30';
  if (/Yellow/i.test(s)) return '#FF9500';
  if (/Blue/i.test(s)) return '#0071E3';
  return '#34C759';
}
function textLabel(el: VisuElementSpec): string {
  if (el.text) return el.text;
  if (el.type === 'textfield' && el.textVar) return '%s';
  return '';
}

export function renderPageSvg(spec: VisuPageSpec): string {
  const width = Math.trunc(spec.width ?? 800);
  const height = Math.trunc(spec.height ?? 600);
  const bg = color(spec.background, '#F5F5F7');
  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="'Microsoft YaHei','Segoe UI',Arial,sans-serif">`);
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${bg.css}" fill-opacity="${bg.opacity}"/>`);

  const elements = spec.elements ?? [];
  elements.forEach((el, index) => {
    const effectiveFill = el.colorVar && sampleActive(el.colorVar) ? (el.alarmFill ?? el.fill) : el.fill;
    const effectiveFrame = el.colorVar && sampleActive(el.colorVar) ? (el.alarmFrame ?? el.frame) : el.frame;
    const fill = color(effectiveFill ?? (el.type === 'button' ? '#0071E3' : '#FFFFFF'), '#FFFFFF');
    const frame = color(effectiveFrame ?? '#D2D2D7', '#D2D2D7');
    const font = color(el.fontColor ?? '#1D1D1F', '#1D1D1F');
    const fontSize = el.fontSize ?? (el.type === 'button' ? 15 : 12);
    const rx = el.type === 'rectangle' && el.shape === 'rounded' ? (el.cornerRadius ?? 5) : el.type === 'button' || el.type === 'textfield' ? 8 : 0;
    parts.push(`<g data-index="${index}" data-type="${esc(el.type)}">`);
    if (el.type === 'line') {
      const x1 = el.x + (el.x1 ?? 0);
      const y1 = el.y + (el.y1 ?? 0);
      const x2 = el.x + (el.x2 ?? el.width);
      const y2 = el.y + (el.y2 ?? 0);
      parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${frame.css}" stroke-opacity="${frame.opacity}" stroke-width="${el.borderWidth ?? 1}"/>`);
    } else if (el.type === 'rectangle' && el.shape === 'ellipse') {
      parts.push(`<ellipse cx="${el.x + el.width / 2}" cy="${el.y + el.height / 2}" rx="${el.width / 2}" ry="${el.height / 2}" fill="${fill.css}" fill-opacity="${fill.opacity}" stroke="${frame.css}" stroke-opacity="${frame.opacity}" stroke-width="${el.borderWidth ?? 1}"/>`);
    } else if (el.type === 'lamp') {
      const cy = el.y + el.height / 2;
      const lampOn = sampleActive((el as any).var);
      parts.push(`<circle cx="${el.x + 12}" cy="${cy}" r="${Math.min(8, el.height / 2)}" fill="${lampOn ? roleColor(el.styleRole) : '#8E8E93'}" stroke="#D2D2D7"/>`);
      parts.push(`<text x="${el.x + 26}" y="${cy + fontSize * 0.35}" font-size="${fontSize}" fill="${font.css}">${esc(textLabel(el) || 'lamp')}</text>`);
    } else if (el.type === 'frame') {
      parts.push(`<rect x="${el.x}" y="${el.y}" width="${el.width}" height="${el.height}" fill="#F2F2F7" stroke="#86868B" stroke-dasharray="6 4" stroke-width="1.5"/>`);
      parts.push(`<text x="${el.x + el.width / 2}" y="${el.y + el.height / 2}" text-anchor="middle" font-size="12" fill="#6E6E73">FRAME ${esc(el.frameScreen ?? '')}</text>`);
    } else {
      const transform = el.angle ? ` transform="rotate(${el.angle} ${el.x + el.width / 2} ${el.y + el.height / 2})"` : '';
      if (el.type !== 'label' || (el.fill && el.fill !== 'transparent') || (el.frame && el.frame !== 'transparent')) {
        parts.push(`<rect x="${el.x}" y="${el.y}" width="${el.width}" height="${el.height}" rx="${rx}" fill="${fill.css}" fill-opacity="${fill.opacity}" stroke="${frame.css}" stroke-opacity="${frame.opacity}" stroke-width="${el.borderWidth ?? 1}"${transform}/>`);
      }
      const label = textLabel(el);
      const lines = label.split(/\r?\n/);
      const startY = anchorY(el, fontSize) - ((lines.length - 1) * (fontSize + 4)) / 2;
      lines.forEach((line, li) => {
        if (!line) return;
        const raw = line
          .replace(/%%/g, '%')
          .replace(/%\.\d+f/g, '12.34')
          .replace(/%[sd]/g, (m) => {
            if (el.type !== 'textfield') return '';
            if (m === '%s' && el.textVar) return sampleValue(el.textVar) || `[${el.textVar.split('.').pop()}]`;
            return '0';
          });
        parts.push(`<text x="${anchorX(el)}" y="${startY + li * (fontSize + 4)}" text-anchor="${textAnchor(el.hAlign)}" font-size="${fontSize}" fill="${font.css}" font-weight="${el.type === 'button' ? 500 : 400}">${esc(raw)}</text>`);
      });
    }
    parts.push('</g>');
  });
  parts.push('</svg>');
  return parts.join('\n');
}

export function renderPageHtmlPreview(spec: VisuPageSpec): string {
  const svg = renderPageSvg(spec);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(spec.name)} - Visu Preview</title>
<style>body{margin:0;background:#E5E5EA;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;box-sizing:border-box}main{background:#fff;border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,.18);overflow:hidden}</style>
</head><body><main>${svg}</main></body></html>`;
}