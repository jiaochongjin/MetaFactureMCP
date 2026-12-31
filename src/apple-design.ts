/**
 * Apple Human Interface Guidelines 风格设计规范（面向 MetaFacture Visualization）。
 *
 * 用于让通过本 MCP 生成的 HMI 页面默认遵循 Apple 风格：
 * - 克制的层级与留白、清晰的主次关系、单一强调色；
 * - 标志性的浅色画布（#F5F5F7）与白色卡片，避免大面积高饱和深色块；
 * - 触控/点击目标 >= 44px，字号层级明确，状态色语义统一；
 * - 深色模式使用纯黑/分层石墨灰，而不是廉价的海军蓝。
 */

export type AppleThemeName = 'apple-light' | 'apple-dark';

export interface AppleThemeTokens {
  name: AppleThemeName;
  canvas: string;
  surface: string;
  surfaceAlt: string;
  field: string;
  border: string;
  separator: string;
  text: string;
  muted: string;
  accent: string;
  accentHover: string;
  accentText: string;
  success: string;
  warning: string;
  danger: string;
  blue: string;
  yellow: string;
  green: string;
  red: string;
  fontFamily: string;
  titleSize: number;
  headingSize: number;
  bodySize: number;
  captionSize: number;
  controlHeight: number;
  spacingUnit: number;
}

export const APPLE_LIGHT: AppleThemeTokens = {
  name: 'apple-light',
  canvas: '#FFF5F5F7',
  surface: '#FFFFFFFF',
  surfaceAlt: '#FFF2F2F7',
  field: '#FFFFFFFF',
  border: '#FFD2D2D7',
  separator: '#FFE5E5EA',
  text: '#FF1D1D1F',
  muted: '#FF6E6E73',
  accent: '#FF0071E3',
  accentHover: '#FF0077ED',
  accentText: '#FFFFFFFF',
  success: '#FF34C759',
  warning: '#FFFF9F0A',
  danger: '#FFFF3B30',
  blue: '#FF007AFF',
  yellow: '#FFFFCC00',
  green: '#FF34C759',
  red: '#FFFF3B30',
  fontFamily: 'Microsoft YaHei',
  titleSize: 26,
  headingSize: 17,
  bodySize: 14,
  captionSize: 12,
  controlHeight: 44,
  spacingUnit: 8,
};

export const APPLE_DARK: AppleThemeTokens = {
  name: 'apple-dark',
  canvas: '#FF000000',
  surface: '#FF1C1C1E',
  surfaceAlt: '#FF2C2C2E',
  field: '#FF2C2C2E',
  border: '#FF3A3A3C',
  separator: '#FF38383A',
  text: '#FFF5F5F7',
  muted: '#FF98989D',
  accent: '#FF0A84FF',
  accentHover: '#FF409CFF',
  accentText: '#FFFFFFFF',
  success: '#FF30D158',
  warning: '#FFFFD60A',
  danger: '#FFFF453A',
  blue: '#FF0A84FF',
  yellow: '#FFFFD60A',
  green: '#FF30D158',
  red: '#FFFF453A',
  fontFamily: 'Microsoft YaHei',
  titleSize: 26,
  headingSize: 17,
  bodySize: 14,
  captionSize: 12,
  controlHeight: 44,
  spacingUnit: 8,
};

export function appleTheme(name: AppleThemeName | undefined): AppleThemeTokens {
  return name === 'apple-dark' ? APPLE_DARK : APPLE_LIGHT;
}

export const APPLE_DESIGN_GUIDE = `# Apple Design 风格 HMI 设计规范（MetaFacture Visualization）

本规范参考 Apple Human Interface Guidelines 的视觉与交互原则，适用于通过 metafacture-mcp 生成的所有 Visu 页面。调用 visu_create_page_export 时默认按本规范设计（designTheme 默认 apple-light；也可显式选择 apple-dark）。

## 1. 核心原则

1. **Purpose（目的先于装饰）**：每一块区域只服务于一个明确任务；先信息架构，再视觉样式。
2. **Hierarchy（层级清晰）**：用留白、字号、字重和浅色分隔建立层级；不要用大量高饱和色块和粗边框堆叠。
3. **Restraint（克制）**：每个页面只保留一个主强调色（Apple 蓝 #0071E3 / 深色 #0A84FF）；状态色仅用于状态语义；不要彩虹色装饰。
4. **Consistency（一致）**：控件高度、圆角观感、间距、字体层级统一；同一含义使用同一颜色与文案。
5. **Feedback（即时反馈）**：按钮有明确的按下/禁用/成功/故障状态；危险操作使用系统红且与普通操作拉开距离。
6. **Accessibility（可访问性）**：正文对比度 ≥ 4.5:1；点击目标 ≥ 44px；关键状态不能只靠颜色，需配合文字/图标。

## 2. 色彩（Apple 系统色，语义化使用）

### 浅色模式（默认 apple-light）
- 画布背景 Canvas：\`#F5F5F7\`（标志性浅灰，替代廉价的纯白/深海军蓝大底）
- 卡片/面板 Surface：\`#FFFFFF\`
- 次级表面 Surface Alt：\`#F2F2F7\`
- 输入框 Field：\`#FFFFFF\`，边框 \`#D2D2D7\`
- 主文字：\`#1D1D1F\`；次文字/说明：\`#6E6E73\`
- 主强调色 Accent：\`#0071E3\`（按钮/选中/焦点），悬停 \`#0077ED\`
- 成功 Green：\`#34C759\`；警告 Yellow/Orange：\`#FF9F0A\`；错误 Red：\`#FF3B30\`；信息 Blue：\`#007AFF\`

### 深色模式（apple-dark）
- 画布：\`#000000\`，卡片：\`#1C1C1E\`，输入框：\`#2C2C2E\`，分隔线：\`#38383A\`
- 文字：\`#F5F5F7\`，次文字：\`#98989D\`
- 强调色：\`#0A84FF\`；成功 \`#30D158\`；警告 \`#FFD60A\`；错误 \`#FF453A\`

### 禁止事项
- 不要用大面积高饱和蓝/紫渐变作为主背景；
- 不要用深蓝色 header + 青色描边 + 大量彩色灯的组合（廉价工业风）；
- 不要给每个面板都加粗边框；优先用底色差、细分隔线和 16–24px 留白区分区域。

## 3. 字体与层级

- 字体：Windows 下中文优先 \`Microsoft YaHei\`；英文/数字可用 \`Segoe UI\` 近似 SF Pro。
- 页面标题 24–28px，面板标题 16–18px，正文/控件 13–15px，辅助说明 11–12px。
- 标题左对齐，不要在 header 中居中放一大段口号式文字。
- 数值读数使用等宽或表格对齐；单位写在标签里或字段旁，避免混在数值中。

## 4. 布局与间距

- 使用 8pt 栅格：4/8/12/16/24/32px。
- 页面外边距 20–24px；卡片内边距 16–20px；卡片间距 16px。
- 控件高度：按钮/输入框 40–48px（推荐 44px）；两列并排卡片等宽、底边对齐、间隙固定。
- 重要操作放在拇指/鼠标自然区域；危险按钮（停止/复位）与主操作分离，颜色用系统红/橙，不要与主按钮同色相邻。
- 复杂页面按“标题区 → 状态概览 → 主操作区 → 细节/诊断区”组织，避免仪表板平铺所有内容。

## 5. 控件规范（MetaFacture 现有基础元件）

- **Label**：用于标题、说明、面板底色与细分隔线；正文 label 无边框；面板使用 Surface 填充 + 1px 浅灰分隔线或仅底色差。
- **Button**：主操作使用 Accent 蓝填充 + 白字；次操作用 Surface/浅灰底 + 深色字；危险操作使用系统红；高度 ≥ 44px。
- **TextField**：白底/深色 field 底、1px 边框，内容左对齐或居中；只读状态字段与可编辑输入用不同底色区分。
- **Lamp**：仅用于状态（运行/故障/到位/使能），必须配合文字标签；样式角色使用 Red/Yellow/Green/Blue；关闭状态应显示灰色灯体。
- **Lamp 样式要求**：项目 Visualization Manager 的 VisuStyle 使用 \`Flat style, 3.5.16.0 (3S-Smart Software Solutions GmbH)\`（其灯 SVG 为 1.2 tiny，编辑器和运行时都能正确绘制灰色/彩色灯）；不要用 Default/Basic style（其灯 SVG 为 1.1，编辑器中可能空白）。
- **禁止**：在按钮上堆叠中文+英文导致溢出；按钮文字优先简短英文或中文 2–4 字；中文文本不要用过长字符串常量写入 STRING 短字段。

## 6. 状态与反馈

- 正常/运行：Green；待机/提示：Blue 或灰色；警告：Orange/Yellow；故障：Red。
- 状态变化必须同时有文字或数值反馈，指示灯只是辅助。
- 危险操作（Stop/Reset/整机复位）需视觉区分，必要时二次确认（MetaFacture 可通过按钮状态/页面逻辑实现）。
- 关键数值（位置、速度、周期计数）使用大号字，次要诊断信息降低字号与对比度。

## 7. MCP 默认行为

- \`visu_create_page_export\` 支持 \`designTheme\`：\`apple-light\`（默认）/ \`apple-dark\` / \`custom\`。
- 默认 \`apple-light\` 会自动使用 \`#F5F5F7\` 画布、\`#FFFFFF\` 卡片、\`#D2D2D7\` 边框、\`#1D1D1F\` 文字、\`#0071E3\` 强调色，并设置 \`Microsoft YaHei\` 字体。
- 需要自定义品牌色时传 \`designTheme: "custom"\` 并显式填写各元件 fill/frame/fontColor；但除非品牌规范要求，仍应遵守层级、留白、单一强调色与 44px 控件高度原则。
- 设计完成后检查：是否存在大面积高饱和背景？是否有无文字说明的灯？按钮是否同色难以区分？字体是否过小？若存在，按本规范修正。
`;

export function getAppleDesignGuide(): string {
  return APPLE_DESIGN_GUIDE;
}
