/**
 * Standard example library for generated Visu pages. All specs follow the
 * Apple light HIG tokens and pass checkLayout with 0 errors.
 */
import { VisuPageSpec } from './generator';

const PARENT_GUID_PLACEHOLDER = '00000000-0000-0000-0000-000000000000';

function nav(title: string, activeTarget: string, screen: string): any[] {
  const items = [
    { label: '总览', screen: 'Visu_Overview' },
    { label: '轴控', screen: 'Visu_Axis' },
    { label: '报警', screen: 'Visu_Alarm' },
  ];
  return [
    { type: 'label', name: 'Sidebar', x: 0, y: 0, width: 200, height: 600, fill: '#FFFFFF', frame: '#E5E5EA', text: '' },
    { type: 'label', name: 'AppTitle', x: 24, y: 28, width: 152, height: 28, text: title, fontSize: 20, fontColor: '#1D1D1F', hAlign: 'LEFT' },
    ...items.map((item, i) => ({
      type: 'button',
      name: `Nav_${item.screen}`,
      x: 16,
      y: 88 + i * 52,
      width: 168,
      height: 40,
      text: item.label,
      fill: item.screen === screen ? '#0071E3' : '#FFFFFF',
      frame: item.screen === screen ? '#0071E3' : '#E5E5EA',
      fontColor: item.screen === screen ? '#FFFFFF' : '#1D1D1F',
      inputActions: [{ event: 'OnMouseClick', type: 'change_screen', values: { screen: item.screen } }],
    })),
  ];
}

export function getExampleNames(): string[] {
  return ['overview', 'axis', 'frame', 'alarm'];
}

export function getExamplePage(name: string): VisuPageSpec {
  switch (name) {
    case 'overview':
      return {
        name: 'Visu_Overview',
        width: 800,
        height: 600,
        background: '#F5F5F7',
        parentGuid: PARENT_GUID_PLACEHOLDER,
        designTheme: 'apple-light',
        elements: [
          ...nav('产线总览', 'Visu_Overview', 'Visu_Overview'),
          { type: 'label', name: 'Title', x: 224, y: 24, width: 300, height: 32, text: '产线运行总览', fontSize: 24, fontColor: '#1D1D1F', hAlign: 'LEFT', fill: 'transparent', frame: 'transparent' },
          { type: 'label', name: 'CardSpeed', x: 224, y: 80, width: 256, height: 140, text: '', fill: '#FFFFFF', frame: '#E5E5EA' },
          { type: 'label', name: 'SpeedLabel', x: 244, y: 96, width: 160, height: 20, text: '线速度', fontSize: 13, fontColor: '#86868B', hAlign: 'LEFT', fill: 'transparent', frame: 'transparent' },
          { type: 'textfield', name: 'SpeedValue', x: 244, y: 126, width: 216, height: 44, text: '%.2f mm/s', textVar: 'GVL.fLineSpeed', fontColor: '#1D1D1F' },
          { type: 'label', name: 'CardState', x: 504, y: 80, width: 256, height: 140, text: '', fill: '#FFFFFF', frame: '#E5E5EA' },
          { type: 'label', name: 'StateLabel', x: 524, y: 96, width: 160, height: 20, text: '设备状态', fontSize: 13, fontColor: '#86868B', hAlign: 'LEFT', fill: 'transparent', frame: 'transparent' },
          { type: 'lamp', name: 'RunLamp', x: 524, y: 130, width: 200, height: 30, text: '运行中', var: 'GVL.bRunning' },
          { type: 'button', name: 'StartBtn', x: 224, y: 244, width: 160, height: 44, text: '启动', inputActions: [{ type: 'write_variable', values: { variable: 'GVL.bStart', input_type: 'Default' } }, { type: 'toggle_variable', values: { variable: 'GVL.bRunning' } }] },
          { type: 'button', name: 'ResetBtn', x: 400, y: 244, width: 160, height: 44, text: '复位', fill: '#FFFFFF', frame: '#0071E3', fontColor: '#0071E3', inputActions: [{ type: 'toggle_variable', values: { variable: 'GVL.bReset' } }] },
        ],
      } as any;
    case 'axis':
      return {
        name: 'Visu_Axis',
        width: 800,
        height: 600,
        background: '#F5F5F7',
        parentGuid: PARENT_GUID_PLACEHOLDER,
        designTheme: 'apple-light',
        elements: [
          ...nav('轴控面板', 'Visu_Axis', 'Visu_Axis'),
          { type: 'label', name: 'Title', x: 224, y: 24, width: 300, height: 32, text: '轴 01 控制', fontSize: 24, fontColor: '#1D1D1F', hAlign: 'LEFT', fill: 'transparent', frame: 'transparent' },
          { type: 'label', name: 'AxisCard', x: 224, y: 80, width: 536, height: 220, text: '', fill: '#FFFFFF', frame: '#E5E5EA' },
          { type: 'textfield', name: 'ActualPos', x: 248, y: 104, width: 220, height: 44, text: '位置 %.2f mm', textVar: 'GVL.gAxis[1].fActPos' },
          { type: 'textfield', name: 'TargetPos', x: 248, y: 164, width: 220, height: 44, text: '目标 %.2f mm', textVar: 'GVL.gAxis[1].fTargetPos', inputActions: [{ type: 'write_variable', values: { variable: 'GVL.gAxis[1].fTargetPos', input_type: 'VisuDialogs.Numpad', min: '-1000', max: '1000', dialog_title: '', format: '%.2f', password: false, use_text_output_variable: true, text_output_initialized: true, other_var_conversion: '', dialog_position: 'UseGlobalSetting', dialog_x: '', dialog_y: '', input_type_legacy: '' } }] },
          { type: 'button', name: 'ServoOn', x: 488, y: 104, width: 112, height: 44, text: '使能', toggleVar: 'GVL.gAxis[1].bEnable' },
          { type: 'button', name: 'Home', x: 616, y: 104, width: 112, height: 44, text: '回零', fill: '#FFFFFF', frame: '#0071E3', fontColor: '#0071E3', toggleVar: 'GVL.gAxis[1].bHome' },
          { type: 'button', name: 'MoveAbs', x: 488, y: 164, width: 112, height: 44, text: '绝对定位', toggleVar: 'GVL.gAxis[1].bMoveAbs' },
          { type: 'button', name: 'Stop', x: 616, y: 164, width: 112, height: 44, text: '停止', fill: '#FF3B30', frame: '#FF3B30', toggleVar: 'GVL.gAxis[1].bStop' },
        ],
      } as any;
    case 'frame':
      return {
        name: 'Visu_FrameDemo',
        width: 800,
        height: 600,
        background: '#F5F5F7',
        parentGuid: PARENT_GUID_PLACEHOLDER,
        designTheme: 'apple-light',
        elements: [
          { type: 'label', name: 'Title', x: 24, y: 24, width: 400, height: 32, text: '原生 Frame + 接口模板示例', fontSize: 22, fontColor: '#1D1D1F', hAlign: 'LEFT' },
          { type: 'label', name: 'HostCard', x: 24, y: 76, width: 752, height: 460, text: '', fill: '#FFFFFF', frame: '#E5E5EA' },
          { type: 'frame', name: 'ControlPanelFrame', x: 48, y: 100, width: 460, height: 380, params: { vc: 'GVL.gPanel' } },
        ],
      } as any;
    case 'alarm':
      return {
        name: 'Visu_Alarm',
        width: 800,
        height: 600,
        background: '#F5F5F7',
        parentGuid: PARENT_GUID_PLACEHOLDER,
        designTheme: 'apple-light',
        elements: [
          ...nav('报警中心', 'Visu_Alarm', 'Visu_Alarm'),
          { type: 'label', name: 'Title', x: 224, y: 24, width: 300, height: 32, text: '报警与事件', fontSize: 24, fontColor: '#1D1D1F', hAlign: 'LEFT', fill: 'transparent', frame: 'transparent' },
          { type: 'alarm-banner', name: 'TopAlarm', x: 224, y: 80, width: 536, height: 48, text: '当前最高优先级报警' },
          { type: 'alarm-table', name: 'AlarmList', x: 224, y: 144, width: 536, height: 300 },
          { type: 'button', name: 'AckBtn', x: 224, y: 468, width: 160, height: 44, text: '确认报警', toggleVar: 'GVL.bAlarmAck' },
        ],
      } as any;
    default:
      throw new Error(`未知示例页面: ${name}。可用示例: ${getExampleNames().join(', ')}`);
  }
}