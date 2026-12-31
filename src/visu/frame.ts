/**
 * Native VisuFbFrame capture: turns an existing VisuFbFrame element (from a
 * project .export / object XML) into a reusable golden template + catalog JSON
 * that generator.ts can render with interface parameters.
 */
import * as fs from 'fs';
import * as path from 'path';

export interface FrameParamDef {
  name: string;
  member_id: number;
  iec_type: string;
  default: string;
  description?: string;
}

export interface CapturedFrameCatalog {
  type: 'frame';
  visualElementTypeName: 'VisuFbFrame';
  screen: string;
  golden_template: string;
  captured: true;
  params: FrameParamDef[];
}

const FRAME_TYPE = 'VisuFbFrame';
const MEMBER_TYPE = '{c694e3a2-5c0b-4177-ab35-cb06bd5a6a02}';
const MEMBER_LIST_TYPE = '{a4b83bea-3742-489c-9fe8-d96d68dba7ab}';

function findTagEnd(xml: string, openStart: number): number {
  const end = xml.indexOf('>', openStart);
  if (end < 0) throw new Error('Malformed XML: missing >');
  return end;
}

function findBalancedSingleEnd(xml: string, start: number): number {
  if (!xml.startsWith('<Single', start)) throw new Error('Expected <Single at ' + start);
  let pos = start;
  let depth = 0;
  for (;;) {
    const open = xml.indexOf('<Single', pos);
    const close = xml.indexOf('</Single>', pos);
    if (close < 0) throw new Error('Malformed XML: unbalanced <Single>');
    if (open >= 0 && open < close) {
      const openEnd = findTagEnd(xml, open);
      if (xml[openEnd - 1] !== '/') depth += 1;
      pos = openEnd + 1;
    } else {
      depth -= 1;
      if (depth === 0) return close + '</Single>'.length;
      pos = close + '</Single>'.length;
    }
  }
}

function findBalancedListEnd(xml: string, start: number): number {
  if (!xml.startsWith('<List', start)) throw new Error('Expected <List at ' + start);
  let pos = start;
  let depth = 0;
  for (;;) {
    const open = xml.indexOf('<List', pos);
    const close = xml.indexOf('</List>', pos);
    if (close < 0) throw new Error('Malformed XML: unbalanced <List>');
    if (open >= 0 && open < close) {
      const openEnd = findTagEnd(xml, open);
      if (xml[openEnd - 1] !== '/') depth += 1;
      pos = openEnd + 1;
    } else {
      depth -= 1;
      if (depth === 0) return close + '</List>'.length;
      pos = close + '</List>'.length;
    }
  }
}

/** Iterate top-level <Single> child blocks in a XML fragment (e.g. inside a <List>). */
function topLevelSingles(fragment: string): Array<{ start: number; end: number; xml: string }> {
  const result: Array<{ start: number; end: number; xml: string }> = [];
  let pos = 0;
  while (pos < fragment.length) {
    const open = fragment.indexOf('<Single', pos);
    if (open < 0) break;
    const openEnd = findTagEnd(fragment, open);
    const selfClosing = fragment[openEnd - 1] === '/';
    if (selfClosing) {
      result.push({ start: open, end: openEnd + 1, xml: fragment.slice(open, openEnd + 1) });
      pos = openEnd + 1;
    } else {
      const end = findBalancedSingleEnd(fragment, open);
      result.push({ start: open, end, xml: fragment.slice(open, end) });
      pos = end;
    }
  }
  return result;
}

function readNamedScalar(xml: string, name: string): string | undefined {
  const re = new RegExp(`<Single Name="${name}"[^>]*>([^<]*)</Single>`);
  const m = xml.match(re);
  if (m) return m[1];
  const reEmpty = new RegExp(`<Single Name="${name}"[^>]*/>`);
  if (reEmpty.test(xml)) return '';
  return undefined;
}

function readMemberId(entryXml: string): string | undefined {
  return readNamedScalar(entryXml, 'Id');
}

function extractFrameElement(xml: string): { xml: string; start: number; end: number } {
  const typeMatch = /<Single Name="VisualElementTypeName"[^>]*>VisuFbFrame<\/Single>/.exec(xml);
  if (!typeMatch || typeMatch.index === undefined) {
    throw new Error('No VisuFbFrame element found in the supplied XML/export.');
  }
  const typeIndex = typeMatch.index;
  // Walk backwards to the nearest enclosing <Single> block containing the type scalar.
  let cursor = typeIndex;
  for (;;) {
    const prev = xml.lastIndexOf('<Single', cursor);
    if (prev < 0) throw new Error('Could not locate enclosing VisuFbFrame <Single> block.');
    const openEnd = findTagEnd(xml, prev);
    if (xml[openEnd - 1] === '/') {
      cursor = prev - 1;
      continue;
    }
    const end = findBalancedSingleEnd(xml, prev);
    if (end > typeIndex) {
      const block = xml.slice(prev, end);
      if (block.includes('VisualElementIdentifier')) {
        return { xml: block, start: prev, end };
      }
    }
    cursor = prev - 1;
  }
}

function findMemberListRange(frameXml: string): { openStart: number; closeStart: number; closeEnd: number } {
  const marker = `<List Name="VisualElemMemberList" Type="${MEMBER_LIST_TYPE}">`;
  const openStart = frameXml.indexOf(marker);
  if (openStart < 0) throw new Error('VisuFbFrame has no VisualElemMemberList.');
  const closeEnd = findBalancedListEnd(frameXml, openStart);
  const closeStart = closeEnd - '</List>'.length;
  return { openStart, closeStart, closeEnd };
}

function collectParams(frameXml: string, memberListXml: string): FrameParamDef[] {
  // Find the first non-empty VisNodeRefs33 (the actual interface reference, not catalog metadata).
  const refRe = /<Single Name="VisNodeRefs33" Type="string">([^<]+)<\/Single>/g;
  let refMatch: RegExpExecArray | null;
  let refIndex = -1;
  let refEnd = -1;
  let screen = '';
  while ((refMatch = refRe.exec(frameXml)) !== null) {
    if (refMatch[1].trim()) {
      refIndex = refMatch.index;
      refEnd = refRe.lastIndex;
      screen = refMatch[1].trim();
      break;
    }
  }
  if (refIndex < 0) throw new Error('VisuFbFrame has no non-empty VisNodeRefs33 target visualization.');
  const listStart = frameXml.indexOf('<List Name="TypeNodeChildren"', refEnd);
  if (listStart < 0) throw new Error('VisuFbFrame interface has no TypeNodeChildren list.');
  const listEnd = findBalancedListEnd(frameXml, listStart);
  const listOpenEnd = findTagEnd(frameXml, listStart) + 1;
  const children = topLevelSingles(frameXml.slice(listOpenEnd, listEnd - '</List>'.length));
  const defaults = new Map<string, string>();
  for (const entry of topLevelSingles(memberListXml)) {
    const id = readMemberId(entry.xml);
    if (!id) continue;
    const value = /<Single Name="Value"[^>]*>([^<]*)<\/Single>/.exec(entry.xml);
    defaults.set(id.trim(), value ? value[1] : '');
  }
  const params: FrameParamDef[] = [];
  for (const child of children) {
    const name = readNamedScalar(child.xml, 'TypeNodeName')?.trim() ?? '';
    const idText = readNamedScalar(child.xml, 'TypeNodeIdLong')?.trim() ?? '';
    if (!name || !/^\d+$/.test(idText)) continue;
    const typeBlock = /<Single Name="TypeNodeType"[\s\S]*?<\/Single>\s*<\/Single>/.exec(child.xml);
    const iecType = typeBlock ? (readNamedScalar(typeBlock[0], 'QualifiedName')?.trim() ?? '') : '';
    params.push({
      name,
      member_id: Number(idText),
      iec_type: iecType,
      default: defaults.get(idText) ?? '',
    });
  }
  return params.map((p) => ({ ...p, __screen: screen } as any)).map(({ __screen, ...p }: any) => {
    if (!screen) throw new Error('Empty frame screen name');
    return p;
  });
}

function extractScreen(frameXml: string): string {
  const refRe = /<Single Name="VisNodeRefs33" Type="string">([^<]+)<\/Single>/g;
  let m: RegExpExecArray | null;
  while ((m = refRe.exec(frameXml)) !== null) {
    if (m[1].trim()) return m[1].trim();
  }
  const first = /<Array Name="ContainedVisualizations33"[^>]*>\s*<Single Type="string">([^<]+)<\/Single>/.exec(frameXml);
  if (first && first[1].trim()) return first[1].trim();
  throw new Error('VisuFbFrame has no target visualization name.');
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Convert a VisuFbFrame Single block into a golden template with placeholders.
 */
export function buildFrameTemplateFromXml(xml: string): { template: string; screen: string; params: FrameParamDef[] } {
  const frame = extractFrameElement(xml).xml;
  const memberRange = findMemberListRange(frame);
  const memberListContent = frame.slice(memberRange.openStart, memberRange.closeEnd);
  const params = collectParams(frame, memberListContent);
  const screen = extractScreen(frame);
  const paramIds = new Set(params.map((p) => String(p.member_id)));
  let out = frame;

  // identifiers / GUIDs
  out = out.replace(/<Single Name="VisualElementIdentifier" Type="string">[^<]*<\/Single>/,
    '<Single Name="VisualElementIdentifier" Type="string">@@IDENTIFIER@@</Single>');
  out = out.replace(/<Single Name="VisualElementId" Type="int">\d+<\/Single>/,
    '<Single Name="VisualElementId" Type="int">@@VISUAL_ELEMENT_ID@@</Single>');
  out = out.replace(/(<Single Name="VisualElementIdentification" Type="System\.Guid">)[^<]*(<\/Single>)/,
    '$1@@IDENTIFICATION_GUID@@$2');
  out = out.replace(/(<Single Name="VisualElementOwningObjectGuid" Type="System\.Guid">)[^<]*(<\/Single>)/,
    '$1@@OWNING_GUID@@$2');

  // geometry members
  const geometry: Record<string, string> = {
    '1649127785': '@@X@@',
    '357335551': '@@Y@@',
    '2422045748': '@@WIDTH@@',
    '2134141914': '@@HEIGHT@@',
    '550940142': '@@CENTER_X@@',
    '1473355128': '@@CENTER_Y@@',
  };
  for (const [id, placeholder] of Object.entries(geometry)) {
    const re = new RegExp(
      `(<Single Name="Id" Type="long">${id}</Single>\\s*<Single Name="Value" Type="int">)[^<]*(</Single>)`
    );
    out = out.replace(re, `$1${placeholder}$2`);
  }

  // Target visualization name in reference + frame information arrays.
  out = out.split(screen).join('@@SCREEN_NAME@@');

  // Rebuild VisualElemMemberList: drop current values for interface params, append placeholder.
  const range = findMemberListRange(out);
  const marker = `<List Name="VisualElemMemberList" Type="${MEMBER_LIST_TYPE}">`;
  const openEnd = range.openStart + marker.length;
  const inner = out.slice(openEnd, range.closeStart);
  const kept: string[] = [];
  for (const entry of topLevelSingles(inner)) {
    const id = readMemberId(entry.xml);
    if (id && paramIds.has(id.trim())) continue;
    kept.push(entry.xml);
  }
  const newInner = '\n' + kept.join('\n') + '\n                @@PARAM_MEMBERS@@\n              ';
  out = out.slice(0, openEnd) + newInner + out.slice(range.closeStart);

  return {
    template: `<?xml version="1.0" encoding="utf-8"?>\n${out}\n`,
    screen,
    params,
  };
}

/** Read a .export / XML file, capture the first VisuFbFrame and write catalog + template. */
export function captureFrameTemplate(
  exportPath: string,
  templateName: string,
  outDir: string
): { catalogPath: string; templatePath: string; catalog: CapturedFrameCatalog } {
  const xml = fs.readFileSync(exportPath, 'utf8').replace(/^\uFEFF/, '');
  const safeName = templateName.trim().replace(/[^a-zA-Z0-9_.-]+/g, '_');
  if (!safeName) throw new Error('templateName 不能为空。');
  const built = buildFrameTemplateFromXml(xml);
  fs.mkdirSync(outDir, { recursive: true });
  const templatePath = path.join(outDir, `${safeName}.xml.tmpl`);
  const catalogPath = path.join(outDir, `${safeName}.json`);
  const catalog: CapturedFrameCatalog = {
    type: 'frame',
    visualElementTypeName: 'VisuFbFrame',
    screen: built.screen,
    golden_template: `${safeName}.xml.tmpl`,
    captured: true,
    params: built.params,
  };
  fs.writeFileSync(templatePath, built.template, 'utf8');
  fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
  return { catalogPath, templatePath, catalog };
}

/** Parse only the frame metadata (for listing captured frames / debugging). */
export function inspectFrameXml(xml: string): { screen: string; params: FrameParamDef[] } {
  const built = buildFrameTemplateFromXml(xml);
  return { screen: built.screen, params: built.params };
}

/** Build a param member snippet (kept here for tests / docs). */
export function frameParamMemberXml(param: FrameParamDef, expression: string): string {
  return (
    `<Single Type="${MEMBER_TYPE}" Method="IArchivable">\n` +
    `  <Single Name="Id" Type="long">${param.member_id}</Single>\n` +
    `  <Single Name="Value" Type="string">${escapeXml(expression)}</Single>\n` +
    `</Single>`
  );
}