import { describe, it, expect } from 'vitest';
import {
  buildVisuExport,
  listVisuElementTypes,
  parseColorUint,
  xmlEscape,
  VisuElementSpec,
} from '../src/visu/generator';

const PARENT = 'ed551785-5c85-42e4-882b-efd2b108d72a';

function sampleElements(): VisuElementSpec[] {
  return [
    { type: 'label', x: 10, y: 10, width: 120, height: 30, text: '温度显示' },
    { type: 'button', x: 140, y: 10, width: 100, height: 36, text: '启动', tapVar: 'GVL.xStart' },
    { type: 'lamp', x: 250, y: 10, width: 32, height: 32, var: 'GVL.xRunning' },
    { type: 'textfield', x: 10, y: 60, width: 160, height: 30, textVar: 'GVL.frTemp' },
    { type: 'combobox', x: 10, y: 100, width: 160, height: 30, var: 'GVL.iMode', items: '0,1,2' },
    { type: 'alarm-banner', x: 10, y: 140, width: 400, height: 40 },
    {
      type: 'rectangle',
      x: 10,
      y: 200,
      width: 120,
      height: 48,
      shape: 'rounded',
      cornerRadius: 12,
      fill: '#0071E3',
      frame: '#0071E3',
      alarmFill: '#34C759',
      alarmFrame: '#34C759',
      colorVar: 'GVL.xRunning',
      inputActions: [{ type: 'change_screen', values: { screen: 'Visu_Axis' } }],
    },
    { type: 'rectangle', x: 140, y: 200, width: 24, height: 24, shape: 'ellipse', fill: '#8E8E93', frame: '#8E8E93' },
    { type: 'line', x: 10, y: 260, width: 200, height: 2, x1: 0, y1: 1, x2: 200, y2: 1, frame: '#D2D2D7' },
    { type: 'image-switcher', x: 10, y: 280, width: 48, height: 48, var: 'GVL.xPump', imageOff: 'ICONS.pump_stop', imageOn: 'ICONS.pump_run' },
  ];
}

describe('visu generator', () => {
  it('lists supported element types with native class names', () => {
    const types = listVisuElementTypes();
    expect(types.map((t) => t.type).slice(0, 9)).toEqual([
      'label',
      'button',
      'lamp',
      'textfield',
      'combobox',
      'alarm-banner',
      'rectangle',
      'line',
      'image-switcher',
    ]);
    expect(types).toHaveLength(50);
    const names = Object.fromEntries(types.map((t) => [t.type, t.typeName]));
    expect(names.label).toBe('VisuFbLabel');
    expect(names.button).toBe('VisuFbElemButton');
    expect(names.lamp).toBe('VisuFbElemLamp');
    expect(names.textfield).toBe('VisuFbElemTextfield');
    expect(names.combobox).toBe('VisuFbComboBoxInteger');
    expect(names['alarm-banner']).toBe('VisuFbElemAlarmBanner');
    expect(names.rectangle).toBe('VisuFbElemSimple');
    expect(names.line).toBe('VisuFbElemLine');
    expect(names['image-switcher']).toBe('VisuFbImageSwitcher');
    // new native toolbox types
    expect(names['alarm-table']).toBe('VisuFbElemAlarmTable');
    expect(names.trend).toBe('VisuFbElemTrend');
    expect(names['browser-control']).toBe('VisuFbWebBrowser');
    expect(names['tabular' as string]).toBeUndefined();
    expect(names['tab-control']).toBe('VisuFbTabControl');
    expect(names['control-panel']).toBe('VisuFbFrame');
    expect(names['datetime-picker']).toBe('VisuFbDateTimePicker');
    expect(names['meter-360']).toBe('VisuFbElemMeter360');
    expect(names.histogram).toBe('VisuFbHistogram');
  });

  it('builds an empty page export without unresolved placeholders', () => {
    const result = buildVisuExport({ name: 'Visu_Main', parentGuid: PARENT });
    expect(result.elementIdentifiers).toEqual([]);
    expect(result.guid).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.xml).toContain('<ExportFile>');
    expect(result.xml).toContain('</ExportFile>');
    expect(result.xml).not.toMatch(/@@[A-Z0-9_]+@@/);
    expect(result.xml).toContain('<Single Name="IsRoot" Type="bool">True</Single>');
    expect(result.xml).toContain(PARENT);
    expect(result.xml).toContain('>Visu_Main<');
    expect(result.xml).toContain('<Single Name="SizeX" Type="int">800</Single>');
    expect(result.xml).toContain('<Single Name="SizeY" Type="int">600</Single>');
  });

  it('renders all supported element types into the page', () => {
    const result = buildVisuExport({
      name: 'Visu_All',
      parentGuid: PARENT,
      width: 800,
      height: 600,
      elements: sampleElements(),
    });
    expect(result.elementIdentifiers).toEqual([
      'GenElemInst_2',
      'GenElemInst_3',
      'GenElemInst_4',
      'GenElemInst_5',
      'GenElemInst_6',
      'GenElemInst_7',
      'GenElemInst_8',
      'GenElemInst_9',
      'GenElemInst_10',
      'GenElemInst_11',
    ]);
    expect(result.xml).not.toMatch(/@@[A-Z0-9_]+@@/);
    expect(result.xml).toContain('<Single Name="LastUsedIdForIdentifier" Type="int">11</Single>');
    expect(result.xml).toContain('<Single Name="UniqueIdGenerator" Type="string">11</Single>');
    expect(result.xml).toContain('GVL.xStart');
    expect(result.xml).toContain('GVL.xRunning');
    expect(result.xml).toContain('GVL.frTemp');
    expect(result.xml).toContain('GVL.iMode');
    expect((result.xml.match(/VisualElementTypeName/g) ?? []).length).toBeGreaterThanOrEqual(10);
    expect(result.xml).toContain('温度显示');
    expect(result.xml).toContain('启动');
    expect(result.xml).toContain('VISU_ST_ROUNDRECT');
    expect(result.xml).toContain('VISU_ST_CIRCLE');
    expect(result.xml).toContain('VisuFbElemLine');
    expect(result.xml).toContain('VisuFbImageSwitcher');
    expect(result.xml).toContain('ICONS.pump_run');
    expect(result.xml).toContain('a418300c-fdec-47d4-86a4-53b5a5f941fa');
    expect(result.xml).toContain('Visu_Axis');
    // line endpoints are stored as page-absolute coordinates (x + local offset)
    expect(result.xml).toContain('<Single Name="Id" Type="long">1357360684</Single>');
    const lineX1 = result.xml.match(/1357360684<\/Single>\s*<Single Name="Value" Type="int">(-?\d+)<\/Single>/);
    expect(lineX1?.[1]).toBe('10');
    // explicit font color unlinks NamedColor style role
    expect(result.xml).toContain('<Null Name="NamedColor" />');
    // momentary button keeps legacy tap member plus runtime-effective Visu_TapInput (no latch in toggle variable)
    expect((result.xml.match(/GVL\.xStart/g) ?? []).length).toBe(2);
    expect(result.xml).toContain('Name="ConfiguredComplexInputs"');
    expect(result.xml).toContain('Visu_TapInput');
    expect(result.xml).toMatch(
      /<Single Name="Id" Type="long">1186196937<\/Single>\s*<Single Name="Value" Type="string">GVL\.xStart<\/Single>/
    );
  });

  it('writes ConfiguredComplexInputs and change_screen action on native buttons', () => {
    const result = buildVisuExport({
      name: 'Visu_Nav',
      parentGuid: PARENT,
      width: 400,
      height: 300,
      elements: [
        { type: 'button', x: 10, y: 10, width: 140, height: 40, text: '轴控制', fill: '#FFFFFF', frame: '#E5E5EA', fontColor: '#1D1D1F', hAlign: 'LEFT', inputActions: [{ type: 'change_screen', values: { screen: 'Visu_Axis' } }] },
        { type: 'button', x: 10, y: 60, width: 140, height: 40, text: '启动', tapVar: 'GVL.xStart' },
      ],
    });
    expect(result.xml).not.toMatch(/@@[A-Z0-9_]+@@/);
    // 导航按钮：事件写在 VisualElementInputActions，且带 Button/INPUT_ACTIONS 文本
    expect(result.xml).toContain('Name="VisualElementInputActions"');
    expect(result.xml).toContain('>OnMouseClick<');
    expect(result.xml).toContain('<Single Name="Assign33" Type="string">Visu_Axis</Single>');
    // 未配置 tap 的按钮也必须保留空 ConfiguredComplexInputs（而不是缺节点）
    expect(result.xml).toContain('<Array Name="ConfiguredComplexInputs" Type="{1de566f6-72a7-494c-9353-9a418172c96e}" />');
    // 水平对齐参数写入成员 2340015797
    expect(result.xml).toMatch(/<Single Name="Id" Type="long">2340015797<\/Single>\s*<Single Name="Value" Type="string">LEFT<\/Single>/);
    // 按钮实际底色 Element-Control-Color 必须跟随 fill（白色），不是 frame 边框色
    expect(result.xml).toMatch(/<Single Name="Id" Type="long">2341735680<\/Single>\s*<Single Name="Value" Type="uint">4294967295<\/Single>/);
    expect(result.xml).toMatch(/<Single Name="Id" Type="long">494569607<\/Single>\s*<Single Name="Value" Type="uint">4293256682<\/Single>/);
  });

  it('renders every new native toolbox control type and raw member overrides', () => {
    const existing = new Set(['label', 'button', 'lamp', 'textfield', 'combobox', 'alarm-banner', 'rectangle', 'line', 'image-switcher']);
    const newTypes = listVisuElementTypes()
      .filter((t) => !existing.has(t.type))
      .map((t) => t.type);
    expect(newTypes).toHaveLength(41);
    const elements: VisuElementSpec[] = newTypes.map((type, i) => ({
      type,
      x: 8 + (i % 8) * 160,
      y: 8 + Math.floor(i / 8) * 120,
      width: 140,
      height: 90,
      ...(type === 'dip-switch' ? { toggleVar: 'GVL.xDip' } : {}),
      ...(type === 'checkbox' ? { members: { '2340015797': 'RIGHT' } } : {}),
    }));
    const result = buildVisuExport({ name: 'Visu_All_New', parentGuid: PARENT, width: 1400, height: 900, background: '#F5F5F7', elements });
    expect(result.elementIdentifiers).toHaveLength(41);
    expect(result.xml).not.toMatch(/@@[A-Z0-9_]+@@/);
    for (const t of listVisuElementTypes()) {
      if (newTypes.includes(t.type)) expect(result.xml).toContain(`>${t.typeName}<`);
    }
    expect(result.xml).toContain('GVL.xDip');
    expect(result.xml).toContain('Visu_ToggleInput');
    expect(result.xml).toMatch(/<Single Name="Id" Type="long">2340015797<\/Single>\s*<Single Name="Value" Type="string">RIGHT<\/Single>/);
  });

  it('escapes XML special characters', () => {
    const result = buildVisuExport({
      name: 'Visu<&>"',
      parentGuid: PARENT,
      elements: [{ type: 'label', x: 0, y: 0, width: 100, height: 30, text: 'A<B>&"C"' }],
    });
    expect(result.xml).toContain('A&lt;B&gt;&amp;&quot;C&quot;');
    expect(result.xml).not.toMatch(/@@[A-Z0-9_]+@@/);
  });

  it('rejects invalid geometry and out-of-page elements', () => {
    expect(() =>
      buildVisuExport({ name: 'Bad', parentGuid: PARENT, width: 400, height: 300, elements: [{ type: 'label', x: 10, y: 10, width: 0, height: 10 }] })
    ).toThrow(/bounds invalid/);
    expect(() =>
      buildVisuExport({ name: 'Bad', parentGuid: PARENT, width: 400, height: 300, elements: [{ type: 'label', x: 350, y: 10, width: 100, height: 10 }] })
    ).toThrow(/outside screen/);
    expect(() => buildVisuExport({ name: ' ', parentGuid: PARENT })).toThrow(/name is required/);
    expect(() => buildVisuExport({ name: 'Ok', parentGuid: '' })).toThrow(/parentGuid/);
  });

  it('parses colors and applies them to background and labels', () => {
    expect(parseColorUint(undefined, -16777216)).toBe('4278190080');
    expect(parseColorUint('#FF0000', -1)).toBe('4294901760');
    expect(parseColorUint('#80FF0000', -1)).toBe('2164195328');
    expect(parseColorUint('0x000000', -1)).toBe('4278190080');
    expect(parseColorUint('-1', 0)).toBe('4294967295');
    expect(parseColorUint('transparent', -1)).toBe('0');
    expect(() => parseColorUint('#XYZ', 0)).toThrow(/Invalid color/);

    const result = buildVisuExport({
      name: 'Visu_Color',
      parentGuid: PARENT,
      background: '#000000',
      elements: [{ type: 'label', x: 1, y: 2, width: 50, height: 20, fill: '#FF0000', frame: '#00FF00', fontColor: '#0000FF' }],
    });
    expect(result.xml).not.toMatch(/@@[A-Z0-9_]+@@/);
    expect(result.xml).toContain('<Single Name="BackgroundColor" Type="int">-16777216</Single>');
  });

  it('xmlEscape handles all five entities', () => {
    expect(xmlEscape(`<&>"'`)).toBe('&lt;&amp;&gt;&quot;&apos;');
  });
});