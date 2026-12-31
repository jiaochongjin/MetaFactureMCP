import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildVisuExport, listVisuElementTypes } from '../src/visu/generator';
import { autoFixLayout, checkLayout } from '../src/visu/layout';
import { renderPageSvg, renderPageHtmlPreview } from '../src/visu/preview';
import { captureFrameTemplate, buildFrameTemplateFromXml } from '../src/visu/frame';
import { getExampleNames, getExamplePage } from '../src/visu/examples';
import {
  checkCompileCache,
  computeSyncStateHash,
  markPagesVerified,
  ProjectSyncEntry,
  RegressionCase,
  selectRegressionCases,
  writeCompileCache,
} from '../src/visu/sync';

const PARENT = 'ed551785-5c85-42e4-882b-efd2b108d72a';

describe('visual layout validation and auto-fix', () => {
  it('reports overlaps, out-of-bounds, small targets and low contrast', () => {
    const report = checkLayout({
      name: 'BadLayout',
      width: 400,
      height: 300,
      parentGuid: PARENT,
      elements: [
        { type: 'button', x: 20, y: 20, width: 120, height: 44, text: 'A', fill: '#FFFFFF', fontColor: '#FFFFFF' },
        { type: 'button', x: 60, y: 30, width: 120, height: 44, text: 'B' },
        { type: 'button', x: 380, y: 20, width: 80, height: 20, text: 'Out' },
      ],
    });
    const codes = report.issues.map((i) => i.code);
    expect(report.ok).toBe(false);
    expect(codes).toContain('OVERLAP');
    expect(codes).toContain('OUT_OF_BOUNDS_RIGHT');
    expect(codes).toContain('SMALL_TOUCH_TARGET');
    expect(codes).toContain('LOW_CONTRAST');
    expect(report.errorCount).toBeGreaterThanOrEqual(2);
  });

  it('autoFixLayout moves overlapping leaf controls inside the page', () => {
    const fixed = autoFixLayout({
      name: 'FixMe',
      width: 400,
      height: 300,
      parentGuid: PARENT,
      elements: [
        { type: 'button', x: 20, y: 20, width: 120, height: 44, text: 'A' },
        { type: 'button', x: 60, y: 30, width: 120, height: 44, text: 'B' },
        { type: 'button', x: 390, y: 200, width: 80, height: 40, text: 'Edge' },
      ],
    });
    expect(fixed.moved).toBeGreaterThan(0);
    const afterOverlap = fixed.issuesAfter.filter((i) => i.code === 'OVERLAP');
    expect(afterOverlap).toHaveLength(0);
    const report = checkLayout(fixed.spec);
    expect(report.issues.filter((i) => i.code === 'OUT_OF_BOUNDS_RIGHT' || i.code === 'OUT_OF_BOUNDS_BOTTOM')).toHaveLength(0);
  });

  it('containers may overlap their children without being flagged', () => {
    const report = checkLayout({
      name: 'CardPage',
      width: 400,
      height: 300,
      parentGuid: PARENT,
      elements: [
        { type: 'label', x: 10, y: 10, width: 300, height: 120, text: '', fill: '#FFFFFF', frame: '#E5E5EA' },
        { type: 'label', x: 30, y: 30, width: 120, height: 20, text: '标题', fill: 'transparent', frame: 'transparent' },
        { type: 'button', x: 30, y: 60, width: 120, height: 44, text: '按钮' },
      ],
    });
    expect(report.issues.filter((i) => i.code === 'OVERLAP')).toHaveLength(0);
  });

  it('all built-in examples pass layout validation with zero errors', () => {
    for (const name of getExampleNames()) {
      const page = getExamplePage(name);
      const report = checkLayout({ ...page, width: page.width ?? 800, height: page.height ?? 600 });
      expect(report.errorCount, `${name}: ${JSON.stringify(report.issues)}`).toBe(0);
    }
  });
});

describe('frame + interface template support', () => {
  it('lists frame as a native VisuFbFrame element type', () => {
    const frame = listVisuElementTypes().find((t) => t.type === 'frame');
    expect(frame?.typeName).toBe('VisuFbFrame');
  });

  it('renders built-in frame with screen name + interface parameter expression', () => {
    const result = buildVisuExport({
      name: 'Visu_FrameHost',
      parentGuid: PARENT,
      width: 800,
      height: 600,
      elements: [
        {
          type: 'frame',
          x: 40,
          y: 80,
          width: 460,
          height: 380,
          frameScreen: 'VisuEmbedded',
          params: { vc: 'GVL.gPanel' },
        },
      ],
    });
    expect(result.xml).not.toMatch(/@@[A-Z0-9_]+@@/);
    // A frame template file has its own XML declaration on disk, but it is
    // inserted as a fragment: a second <?xml inside the export breaks CODESYS import.
    expect(result.xml).not.toContain('<?xml');
    expect(result.xml).toContain('>VisuFbFrame<');
    expect(result.xml).toContain('>VisuEmbedded<');
    expect(result.xml).toContain('>GVL.gPanel<');
    expect(result.xml).toContain('<Single Name="Id" Type="long">850776853</Single>');
    // geometry placeholders substituted
    expect(result.xml).toMatch(/<Single Name="Id" Type="long">1649127785<\/Single>\s*<Single Name="Value" Type="int">40<\/Single>/);
    expect(result.xml).toMatch(/<Single Name="Id" Type="long">2422045748<\/Single>\s*<Single Name="Value" Type="int">460<\/Single>/);
  });

  it('clears cached template interface when frameScreen differs and no params are supplied', () => {
    const result = buildVisuExport({
      name: 'Visu_FrameGenericHost',
      parentGuid: PARENT,
      width: 800,
      height: 600,
      elements: [{ type: 'frame', x: 20, y: 40, width: 400, height: 300, frameScreen: 'Visualization' }],
    });
    expect(result.xml).toContain('>Visualization<');
    expect(result.xml).toContain('>VisuFbFrame<');
    // Built-in template cached the ControlPanel interface (vc: VisuStruct3DControl);
    // embedding a different/no-interface page must not leave that cached tree.
    expect(result.xml).not.toContain('VisuStruct3DControl');
    expect(result.xml).not.toContain('<Single Name="VisNodeRefs33" Type="string">VisuElem3DPath.ControlPanel</Single>');
    expect(result.xml).not.toContain('<?xml');
  });

  it('captures a VisuFbFrame export into reusable catalog + template and renders params', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mf_frame_'));
    const srcExport = path.join(tmp, 'source.export');
    const page = buildVisuExport({
      name: 'Visu_CaptureSource',
      parentGuid: PARENT,
      width: 800,
      height: 600,
      elements: [{ type: 'frame', x: 10, y: 20, width: 300, height: 200, frameScreen: 'Visu_Child', params: { vc: 'GVL.gPanel' } }],
    });
    fs.writeFileSync(srcExport, page.xml, 'utf8');
    const captured = captureFrameTemplate(srcExport, 'myframe', path.join(tmp, 'frames'));
    expect(captured.catalog.screen).toBe('Visu_Child');
    expect(captured.catalog.params.map((p) => p.name)).toEqual(['vc']);
    expect(captured.catalog.params[0].member_id).toBe(850776853);
    expect(fs.existsSync(captured.templatePath)).toBe(true);

    const host = buildVisuExport({
      name: 'Visu_FrameHost',
      parentGuid: PARENT,
      width: 800,
      height: 600,
      frameTemplateDir: path.join(tmp, 'frames'),
      elements: [{ type: 'frame', x: 30, y: 40, width: 320, height: 220, frameTemplate: 'myframe', params: { vc: 'GVL.gOther' } }],
    });
    expect(host.xml).not.toMatch(/@@[A-Z0-9_]+@@/);
    expect(host.xml).toContain('>Visu_Child<');
    expect(host.xml).toContain('>GVL.gOther<');
  });

  it('rejects XML without a VisuFbFrame', () => {
    expect(() => buildFrameTemplateFromXml('<ExportFile><StructuredView /></ExportFile>')).toThrow(/VisuFbFrame/);
  });
});

describe('input actions all fields + SVG preview', () => {
  it('maps every write_variable input action field including dialog/format/password', () => {
    const result = buildVisuExport({
      name: 'Visu_Input',
      parentGuid: PARENT,
      width: 400,
      height: 300,
      elements: [
        {
          type: 'textfield',
          x: 20,
          y: 20,
          width: 220,
          height: 44,
          text: '目标 %.2f',
          textVar: 'GVL.fTarget',
          inputActions: [
            {
              event: 'OnMouseClick',
              type: 'write_variable',
              values: {
                variable: 'GVL.fTarget',
                input_type: 'VisuDialogs.Numpad',
                min: '-100',
                max: '100',
                dialog_title: '目标位置',
                password: true,
                use_text_output_variable: true,
                text_output_initialized: true,
                other_var_conversion: 'REAL_TO_STRING',
                format: '%.2f',
                dialog_position: 'Centered',
                dialog_x: '100',
                dialog_y: '120',
                input_type_legacy: 'Numpad',
              },
            },
          ],
        },
      ],
    });
    expect(result.xml).toContain('目标位置');
    expect(result.xml).toContain('<Single Name="InputBoxVariable" Type="string">GVL.fTarget</Single>');
    expect(result.xml).toContain('<Single Name="Password" Type="bool">True</Single>');
    expect(result.xml).toContain('<Single Name="InputBoxDialogTitle" Type="string">目标位置</Single>');
    expect(result.xml).toContain('<Single Name="OtherVarConversion" Type="string">REAL_TO_STRING</Single>');
    expect(result.xml).toContain('<Single Name="Format" Type="string">%.2f</Single>');
    expect(result.xml).toContain('<Single Name="DialogPosition" Type="{16f3f59a-37ad-4991-a1af-cc2926974e08}">Centered</Single>');
    expect(result.xml).toContain('<Single Name="DialogXPos" Type="string">100</Single>');
    expect(result.xml).toContain('<Single Name="DialogYPos" Type="string">120</Single>');
    expect(result.xml).toContain('<Single Name="InputType_4_9_0_0" Type="string">Numpad</Single>');
  });

  it('renders SVG/HTML preview containing page, elements and frame placeholder', () => {
    const page = getExamplePage('frame');
    const svg = renderPageSvg({ ...page, width: page.width ?? 800, height: page.height ?? 600 });
    expect(svg).toContain('<svg');
    expect(svg).toContain('FRAME');
    expect(svg).toContain('原生 Frame');
    const html = renderPageHtmlPreview(page);
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('<svg');
  });
});

describe('compile cache and changed-page regression selection', () => {
  it('reuses compile cache only when page state and project file are unchanged', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-sync-'));
    const project = path.join(tmp, 'Demo.approj');
    fs.writeFileSync(project, 'v1');
    const entry: ProjectSyncEntry = {
      pages: {
        Visu_A: { hash: 'h1', imported: true },
        Visu_B: { hash: 'h2', imported: true },
      },
    };
    const stateHash = computeSyncStateHash(entry);
    writeCompileCache(entry, project, stateHash, 'Application', true, 0, 0, 1234);
    const hit = checkCompileCache(entry, project, stateHash, 'application');
    expect(hit.hit).toBe(true);

    // Different app path or page state => miss.
    expect(checkCompileCache(entry, project, stateHash, 'OtherApp').hit).toBe(false);
    expect(checkCompileCache(entry, project, 'different-state', 'Application').hit).toBe(false);

    // Project file edited after compile => miss.
    fs.writeFileSync(project, 'v2-longer-content');
    const miss = checkCompileCache(entry, project, stateHash, 'Application');
    expect(miss.hit).toBe(false);
    expect(miss.reason).toMatch(/工程文件/);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('does not reuse failed compile cache and hashes page import state', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-sync-'));
    const project = path.join(tmp, 'Demo.approj');
    fs.writeFileSync(project, 'v1');
    const entry: ProjectSyncEntry = {
      pages: { Visu_A: { hash: 'h1', imported: false } },
    };
    const stateBefore = computeSyncStateHash(entry);
    writeCompileCache(entry, project, stateBefore, 'Application', false, 1, 0, 500);
    expect(checkCompileCache(entry, project, stateBefore, 'Application').hit).toBe(false);
    entry.pages.Visu_A.imported = true;
    expect(computeSyncStateHash(entry)).not.toBe(stateBefore);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('selects regression cases only for changed imported pages and marks them verified', () => {
    const entry: ProjectSyncEntry = {
      pages: {
        Visu_Axis_01_25: { hash: 'axis-v2', imported: true, verifiedHash: 'axis-v1' },
        Visu_Cyl_01_25: { hash: 'cyl-v1', imported: true },
        Visu_IO: { hash: 'io-v1', imported: false },
        Visu_Old: { hash: 'old-v1', imported: true, verifiedHash: 'old-v1' },
      },
    };
    const cases: RegressionCase[] = [
      { name: 'axes', pages: ['Visu_Axis_01_25'], steps: [{ action: 'wait', ms: 1 }] },
      { name: 'cylinders', pages: ['Visu_Cyl_01_25'], steps: [{ action: 'wait', ms: 1 }] },
      { name: 'io', pages: ['Visu_IO'], steps: [{ action: 'wait', ms: 1 }] },
    ];
    const sel = selectRegressionCases(cases, entry);
    expect(sel.changedPages).toEqual(['Visu_Axis_01_25', 'Visu_Cyl_01_25']);
    expect(sel.matchedCases.map((c) => c.name)).toEqual(['axes', 'cylinders']);
    expect(sel.skippedCases).toEqual(['io']);
    expect(sel.uncoveredPages).toEqual([]);

    const updated = markPagesVerified(entry, ['Visu_Axis_01_25'], 'axes', '2026-12-30T00:00:00Z');
    expect(updated).toEqual(['Visu_Axis_01_25']);
    expect(entry.pages.Visu_Axis_01_25.verifiedHash).toBe('axis-v2');
    expect(entry.pages.Visu_Axis_01_25.lastVerifiedCase).toBe('axes');
    // Second selection only sees the still-unverified cylinder page.
    expect(selectRegressionCases(cases, entry).changedPages).toEqual(['Visu_Cyl_01_25']);
  });

  it('reports uncovered changed pages when no regression case matches them', () => {
    const entry: ProjectSyncEntry = {
      pages: { Visu_New: { hash: 'new', imported: true } },
    };
    const sel = selectRegressionCases(
      [{ name: 'old', pages: ['Visu_Old'], steps: [{ action: 'wait', ms: 1 }] }],
      entry
    );
    expect(sel.matchedCases).toEqual([]);
    expect(sel.uncoveredPages).toEqual(['Visu_New']);
  });
});