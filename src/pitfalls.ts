/**
 * MetaFacture MCP 踩坑记录（pitfalls）。
 *
 * 这些是开发 VisuDemo / MachineTemplate 过程中实际遇到并验证过的问题，
 * 用于避免其他使用者重复踩坑。通过资源 metafacture://pitfalls 暴露。
 */
export const PITFALLS_GUIDE = `# MetaFacture MCP 踩坑与避坑指南

以下问题均在 MetaFacture（CODESYS V3.5 SP18 Patch 88 内核）实际工程中遇到并验证。

## 1. 打开 .mtproj 工程：不要用 ScriptEngine.projects.open

- \`projects.open(path)\` 打开 \`.mtproj\` 会报 \`ZipArchive.ReadCentralDirectory\` / 中央目录条目数不对应。
- **正确做法**：用 MetaFacture 原生启动参数打开：\`MetaFacture.exe --project="C:\\path\\Project.mtproj"\`。
- MCP 的 \`launch_metafacture(projectPath=...)\` 已封装该行为；不要让用户手动双击或手动确认。

## 2. .mtproj 是带 MT.ZIP 前缀的 ZIP，不要直接覆盖写

- 文件头是 6 字节 \`MT.ZIP\`，后面才是 ZIP 数据；ZIP 条目的偏移相对于这 6 字节之后。
- 离线修改工程时：\`raw = open(path,'rb').read(); assert raw[:6]==b'MT.ZIP'; zin = ZipFile(BytesIO(raw[6:]))\`；
  写出时保持 \`b'MT.ZIP' + zip_bytes\`，并保持条目顺序与 \`compresslevel=0\`。
- 修改前必须关闭 MetaFacture 或确认工程未被占用，否则会写坏/被覆盖。
- 写完必须用 \`ZipFile(...).testzip()\` 校验，再重新打开编译。

## 3. Visualization 页面：不要用 ElementTree 重写 .object

- 直接用 Python ElementTree 改 \`.mtproj\` 里的 Visu 页面 \`.object\` 会破坏页面（MetaFacture 显示 \`[unknown]\`/红叉），因为页面对象包含大量二进制/IArchivable 结构。
- **正确做法**：用 \`visu_create_page_export\` 生成标准 \`.export\`，再通过 \`import_native\` 导入；或先 \`export_native\` 导出后用 \`import_native\` 替换。
- 修改页面内容时，生成新的页（新 GUID），删除旧页面后再导入；避免同 GUID 冲突。

## 4. 按钮模板的 Tap/Toggle 成员：否则按钮会锁存

- \`src/visu/templates/element_button.xml.tmpl\` 中 Tap variable（成员 \`1647042231\`）和 Toggle variable（成员 \`1999528970\`）原模板都写入了 \`@@TAP_VAR@@\`。
- 这样按钮会同时触发“按下置位”和“切换锁存”，导致点动按钮变成自锁。
- **做法（生成器已修复）**：\`generator.ts\` 在 \`spec.tapVar\` 非空时把成员 \`1999528970\` 清空，只保留 \`1647042231\` 的 tapVar；单测断言 tapVar 在生成 XML 中只出现 1 次。手写/旧脚本生成后也应执行同样后处理。
- 点动语义：\`tapVar\` 仅在按住期间为 TRUE，适合 PLC 侧捕获上升沿的命令按钮；需要自复位/翻转的按钮不要混用 \`toggle_variable\` 输入动作。

## 5. 中文按钮 caption 的编译警告

- Visu 按钮静态文字包含中文时，编译会报：
  - “字符串字面量包含不可表示的字符…可使用工程选项字符串使用 UTF-8 编码”
  - “字符串常量对目标类型 STRING(n) 来说太长”
- **做法**：按钮 caption 用短英文（ENABLE/HOME/MOVE/STOP…）；页面其它说明文字可保留中文。若必须中文按钮，开启工程选项“字符串使用 UTF-8 编码”并保证按钮字符串长度足够。

## 6. 库引用与 PlaceholderRedirectionTable（重要）

- 在 MetaFacture 工程里直接 \`add_library('Util')\` / \`add_library('Collections')\` / \`add_library('Standard')\` 时：
  - 会在 Library Manager 的 \`Items\` 里增加占位符条目；
  - 但**不会**把对应键写入 \`PlaceholderRedirectionTable\`（尤其是从旧工程另存/克隆的工程）。
- 结果编译仍报：
  - \`ERROR: 不能打开库'#Util'.(原因:占位符库'Util'不能被解析.)\`
  - \`ERROR: 不能打开库'#Collections'.(原因:占位符库'Collections'不能被解析.)\`
  - 有时还有 \`#CBML\`、\`#IoStandard\` 等。
- **不要反复 add_library 或 remove_library**：重复占位符条目不会解决映射缺失。
- **根因**：活动应用（如 \`_PLC_DEVICE_/Plc Logic/Application\`）的 Library Manager 对象（GUID \`5f0326a4-9441-4955-94b4-7bdbdeda9645\`）的 \`PlaceholderRedirectionTable\` 缺少这些映射；设备级 Library Manager（GUID \`1fd6defa-e642-4f1e-8043-31c7d01b6c9e\`，旧工程如 VisuDemo 中）通常已有完整 56 条映射。
- **修复方法（离线）**：从设备级 Library Manager 的 \`PlaceholderRedirectionTable\` 提取所有 \`<Entry><Key><Single Type="string">X</Single></Key><Value><Single Type="string">FQN</Single></Value></Entry>\`，把活动应用 Library Manager 缺少的 key 合并进去（例如 Util→\`Util, 3.5.18.0 (System)\`、Collections→\`Collections, 3.5.17.0 (System)\`、CBML→\`Common Behaviour Model, 3.5.17.0 (3S - Smart Software Solutions GmbH)\`）。
- 修复后重新打开工程，\`compile_project\` 即可 0 错误 0 警告。MCP 的 \`compile_with_auto_libs\` 会在仍遇到占位符不能解析时提示本条目。

## 7. 多 Application 容器

- \`list_applications\` 可能列出两个应用：
  - \`_PLC_DEVICE_/Plc Logic/Application\`（通常是 active，设备类型 4102）；
  - \`PLC/Untitled/Untitled\`（旧工程遗留的嵌套 Application，旧 PLC_PRG、Task、Visualization Manager、Visu 页面可能在这里）。
- 用 \`set_active_application\` 切换 active application；创建 DUT/GVL/FB 时 \`parentPath: 'Application'\` 指向 active 的 \`_PLC_DEVICE_/Plc Logic/Application\`，而旧 \`PLC_PRG\` 可能在 \`PLC/Untitled/Untitled/POUs/PLC_PRG\` 和 \`.../PlcTask/PLC_PRG\` 两处，必须两处都更新。
- 编译输出里出现旧页面的警告说明编译仍然包含 \`PLC/Untitled/Untitled\` 下的对象；不要误以为只编译了 active Application。

## 8. Lamp 在编辑器里空白 / 不亮时灰色

- 系统样式 \`DefaultImages\` 的 \`Element-Lamp-Lamp1-*.svg\` 是 Illustrator 导出的 SVG 1.1，带 DOCTYPE 实体；\`FlatImages\` 为 SVG 1.2 tiny，Off 灯体含灰色 \`#969696\`。
- 若编辑器里 Lamp 显示空白：先确认项目 \`Visualization Manager\` 的 \`VisuStyle\` 为 \`Flat style, 3.5.16.0 (3S-Smart Software Solutions GmbH)\`；仍空白时可在运行时（仿真/WebVisu）确认，或改用“圆点文本变量（●/空格）”方案实现灰/亮状态灯。
- 不要把 Lamp 的 \`styleRole\` 写错；模板默认 \`Element-Lamp-Lamp1-Green\`，可选 Red/Yellow/Blue/Green。

## 9. 提权与窗口操作

- MetaFacture manifest 要求管理员权限；普通权限下不能直接 \`Stop-Process\`，可用 WMI：
  \`Get-CimInstance Win32_Process -Filter "ProcessId=<pid>" | Invoke-CimMethod -MethodName Terminate\`。
- watcher Python 脚本在 MetaFacture 进程内执行（\`mf_exec.py\`），可访问 ScriptEngine；GUI 自动化用 \`System.Windows.Automation\` + Win32 鼠标键盘，需要先 \`SetForegroundWindow\`。
- 关闭再打开时出现的确认框由 MCP/操作脚本自己处理，不要要求用户手动点确认。

## 10. Flat 样式颜色覆盖：显式颜色必须写成标量 uint

- 在 Flat style 下，若颜色成员仍写成 NamedColor 样式角色列表，编辑器/运行时会按 Flat 角色覆盖，表现为 Apple 配色不生效（蓝按钮变灰、白字变黑、线条保持黑色）。
- **做法（generator.ts 已修复）**：
  - 显式 \`fill/frame/alarmFill/alarmFrame\` 一律把对应成员替换为标量 uint 颜色值（成员 \`2812299069/494569607/493260384/135947015\`）。
  - 显式 \`fontColor\` 额外调用 \`unlinkFontColor\`：字体样式成员 \`3729828405\` 写 \`ExplicitColor\`，并把 \`NamedColor\` 置为 \`<Null Name="NamedColor" />\`。
  - button 的 \`2341735680\` 是 **Element-Control-Color（按钮实际底色）**，必须跟随 \`fill\` 写标量 uint；以前误把它写成 \`frame\`，白底按钮在 Flat 样式下会被画成主题灰。line 的同名成员才对应边框色 \`frame\`。
  - button 的 \`438423234\` 是 **Element-Alarm-Fill-Color**，显式 \`alarmFill\` 时写这里；line 才写 \`alarmFrame\`。
- 已实测：蓝色圆角 rectangle + 白色 label、蓝/白/红/灰原生 button 均能按 Apple 色板渲染。

## 11. line 端点坐标是页面绝对坐标

- CODESYS 线条端点成员 \`1357360684/444643082/1837598620/669032122\` 存的是**页面绝对坐标**，不是相对元件 x/y 的偏移。
- **做法**：MCP 对外参数 \`x1/y1/x2/y2\` 按相对 x/y 解释，生成时统一加元件 \`x/y\` 写入；catalog 参数循环必须跳过 \`x1/y1/x2/y2\`，否则会把已换算的值覆盖回原始偏移。
- 已实测 \`x=40,y=130,width=720,height=2,x1=0,y1=0,x2=720,y2=0\` 正确渲染在页面 y=130、x=40..760。

## 12. transparent 颜色

- 颜色解析需支持 \`transparent\` → \`0\`，否则 Apple 默认的透明标签底色会报 \`Invalid color value: transparent\`。

## 13. image-switcher 与 ImagePool 图像路径

- image-switcher 的 \`imageOff/imageOn\` 必须引用工程 ImagePool 中真实存在的图像标识（成员 \`296037572/427565733\`，变量成员 \`743958181\`）。
- 若引用了不存在的 ImagePool 路径（例如臆造的 \`ICONS.pump_run\`），编辑器里会**完全不显示任何图像**，这是正常现象而非生成失败；需要先创建 ImagePool 并导入真实图片路径。

## 14. 多页面 HMI 与 change_screen 页面切换

- 批量多页面用 \`visu_create_pages_export\` 一次生成（每页独立 GUID、独立 \`.export\`），再逐页 \`import_native\`；比逐页调用 \`visu_create_page_export\` 更省往返。
- 侧边栏/快捷导航**必须用原生 button 作为可点击项**（\`fill/frame/fontColor/hAlign\` 可设 Apple 风格），\`inputActions: [{ type: 'change_screen', values: { screen: '目标页名' } }]\` 写在同一个 button 上：文字、点击区域、属性面板里的点击事件都在此元件。
- **不要用 rectangle + 覆盖 label 模拟按钮**：上层 label 会挡住下方 rectangle 的点击，而且设计者/属性面板在 label 上根本看不到 \`VisualElementInputActions\`（label 模板虽有空字典，但不是可靠的可点击元件）。这是 5 页 HMI 侧边栏“看起来有按钮、实际没有点击事件/无法切页”的根因。
- \`change_screen\` 生成的 XML 在 \`VisualElementInputActions\` 字典下，键为 \`OnMouseClick\`，数组类型 \`{69265815-ba9d-4bec-bfcb-427fb9172844}\`，动作类型 \`{b4c3a27b-74e5-4a67-bfa9-12f8c8cda31f}\`，\`Assign33\` 填目标页面名，\`Type=Assignment\`（类型 \`{a418300c-fdec-47d4-86a4-53b5a5f941fa}\`）。
- 目标页名必须与工程中 Visu 对象名完全一致；\`WebVisu\` 的 \`StartVisu\` 默认是 \`Visualization\`，把总览页仍命名为 \`Visualization\` 可保持启动页有效。
- 实测 5 页（Visualization/Visu_Axis/Visu_Cylinder/Visu_Sequence/Visu_Alarms，各 67~76 元件）导入并编译 **0 错误 0 警告**；导入单页约 30~40s，删除 Visu 页前先把活动标签切到 \`PLC_PRG\` 可避免 8s 等待超时（即使超时也常已实际删除，重试前先查结构）。

## 15. 切勿给 MCP 工具传错 projectFilePath

- \`ensure_project_open\` 在当前工程与目标路径不一致时会关闭当前干净工程并尝试 \`projects.open(目标)\`；\`projects.open\` 对带 \`MT.ZIP\` 头的 \`.mtproj\` 会弹出 \`ZipArchive.ReadCentralDirectory\` 模态错误并卡死 watcher（所有后续调用超时）。
- **教训**：调用任何工具前先确认 JSON 参数里的 \`projectFilePath\` 是目标工程（不要复用指向旧工程如 \`VisuDemo.mtproj\` 的参数文件）；切换/打开 \`.mtproj\` 只用 \`launch_metafacture(projectPath=...)\`（走 \`--project\`）或 MetaFacture 界面「文件→打开工程」，出现模态错误框先关掉它再恢复。
- 已打开工程被误关后的恢复：用 GUI「文件→打开工程」重新打开原 \`.mtproj\`（保存提示选「否」放弃脏工程），再确认 \`projects.primary\` 路径与 watcher 可用。

## 16. 原生 button 的 tapVar / toggleVar 必须写 ConfiguredComplexInputs（否则运行时不响应）

- 仅把变量名写进旧成员 \`1647042231\`（Tap）/ \`1999528970\`（Toggle）时，按钮在编辑器里显示正常、也能编译，但**运行时点击不会写变量**；IDE 加载后 \`ConfiguredComplexInputs\` 为空数组。
- **做法（generator.ts 已修复）**：对 button / rectangle 模板的 \`@@CONFIGURED_COMPLEX_INPUTS@@\` 输出完整节点：
  - 无 tap/toggle：\`<Array Name="ConfiguredComplexInputs" Type="{1de566f6-72a7-494c-9353-9a418172c96e}" />\`（节点不能省）。
  - \`tapVar\`：加入 \`Single Type="{1de566f6-...}"\`，\`SignatureName=Visu_TapInput\`、\`Name=Tap\`、成员 \`Id=1186196937\` 的 string Value=变量名。
  - \`toggleVar\`：\`SignatureName=Visu_ToggleInput\`、额外成员 \`Id=2164770859\` bool = \`toggleOn ?? False\`。
- 验证方法：导入保存后直接检索 \`.mtproj\` 内对应 \`<pageGuid>.object\`，应能搜到 \`Visu_TapInput\` 与 \`VisualElementInputActions\`+目标页名；同时 \`button.tapVar\` 的变量名在 XML 中出现 2 次（旧成员 + ConfiguredComplexInputs）。

## 17. 用 GUI 工具箱采集原生控件模板：点击放置，不要批量拖拽

- MetaFacture 4.2 Visual Elements Profile 的二进制描述离线不可直接解析；采集全量原生 XML 模板的可靠办法是：新建干净 Visu 页 → 在右侧「可视化工具箱」点控件项 → 等 300ms 左右 → 点画布空白位置放置 → 保存 \`.mtproj\` → 从 \`.object\` XML 的 \`VisualElementList\` 提取模板。
- **不要用无延时连续拖拽批量放置**：旧 \`drag_job.py\` 的连续 Drag-Reset 会把多个控件堆到同一点，并导致后续选框/几何污染；\`Visu_Samples2\` 的 Alarm/Measurement 因此被移动缩放污染，只能另建干净页重采。规范做法是“点工具箱项 → PowerShell 等待 → 点画布目标位置”，单次 \`mf_exec\` 只做一个点击任务。
- 放置 \`Trend\` 会自动弹「趋势图配置」模态框，放置 \`ControlPanel\` 会弹「赋值参数 <ControlPanel>」模态框；用 \`cancel_dialog.py\` 取消后才能继续。取消弹窗或某些操作后右侧面板会切回「属性」，必须用 \`select_toolbox_tab.py\`（UIA 选中「可视化工具箱」TabItem）重新切回工具箱，再点类别/工具项。
- Special Controls 列表最后 3 项需要先滚动工具箱（\`scroll_toolbox_to.py pct=100\`）才可见；左侧解决方案树滚轮脚本不可靠，用 UIA Tree 的 \`ScrollPattern.SetScrollPercent(-1,100)\` 滚到底。前台窗口必须是 MetaFacture，watcher 脚本运行在 IDE UI 线程，鼠标事件可能在脚本返回后才处理，所以每次操作之间必须留等待并截图确认。

## 18. 从保存页提取模板：清空页面内部引用，警惕自闭合 Single

- \`.mtproj\` 是 \`MT.ZIP\` + ZIP；Python 解析时取 \`raw[6:]\` 打开 \`ZipFile(BytesIO(...))\`。模板源页面快照保存在 \`mf_test_ws\\samples_common_final.mtproj\`、\`samples_special_final.mtproj\`、\`samples_alarm_measure_final.mtproj\`。
- 生成模板时把几何/标识成员 Id（\`1649127785/357335551/2422045748/2134141914/550940142/1473355128\`）替换为 \`@@X@@/@@Y@@/@@WIDTH@@/@@HEIGHT@@/@@CENTER_X@@/@@CENTER_Y@@\`，包装字段替换为 \`@@IDENTIFIER@@/@@IDENTIFICATION_GUID@@/@@OWNING_GUID@@/@@VISUAL_ELEMENT_ID@@\`；并清空 \`PacketName\`、Trend 模板成员 \`2833066001\` 中的页面引用（如 \`Visu_Samples3_Trend1\`），否则导入后的页面会携带不存在的趋势/跟踪记录引用。
- ElementTree 解析后若某个成员是自闭合的 \`<Single Name="Value" Type="string" />\`，写值时要同时支持文本值与自闭合形式（\`generator.ts\` 的 \`setMemberValue\` 已修复），否则模板参数看起来存在但 XML 里写不进去。
- Table、ComboBoxTable（\`ComboBoxArray\`）模板约 2.54MB，AlarmTable 约 0.49MB，40 个新增控件导出约 6.4MB 属于正常体积。导入后用脚本检查页面 \`.object\`：\`@@\` 占位符计数必须为 0，\`Visu_Samples\`/\`Trend1\`/\`Trace1\` 残留引用计数必须为 0；\`import_native\` 单次 120s 超时不代表失败，后台可能已完成，重试前先查工程文件大小/对象结构，避免重复导入。

## 19. 49 类 Visu 元件能力与 members 逃生口

- \`visu_list_elements\` / \`visu_create_page_export\` / \`visu_create_pages_export\` 的 \`element.type\` 现支持 49 类：原 9 类（label/button/lamp/textfield/combobox/alarm-banner/rectangle/line/image-switcher）+ 新增 40 类（Common 11、Alarm/Measurement 7、Switches 6、Special 11、Date/Time 5），覆盖「可视化工具箱」6 大类别全部 47 个条目 + rectangle/line。
- 新增类型：\`scrollbar\`、\`slider\`、\`spin-control\`、\`invisible-input\`、\`radio-button\`、\`combobox-table\`、\`progress-bar\`、\`checkbox\`、\`tab-control\`、\`group-box\`、\`table\`、\`alarm-table\`、\`bar-display\`、\`meter-90\`、\`meter-180\`、\`meter-360\`、\`potentiometer-360\`、\`histogram\`、\`dip-switch\`、\`power-switch\`、\`push-switch\`、\`push-switch-led\`、\`rocker-switch\`、\`rotary-switch\`、\`trace\`、\`trend\`、\`legend-displayer\`、\`native-control\`、\`browser-control\`、\`waiting-symbol-cube\`、\`waiting-symbol-flower\`、\`text-editor\`、\`xy-chart\`、\`path-3d\`、\`control-panel\`（类名 \`VisuFbFrame\`）、\`date-range-selector\`、\`time-selector\`、\`calendar\`、\`analog-clock\`、\`datetime-picker\`。
- 除 switch 家族（\`dip-switch/power-switch/push-switch/push-switch-led/rocker-switch/rotary-switch\`）在 \`ConfiguredComplexInputs\` 为空时会自动注入 \`tapVar/toggleVar\`（\`Visu_TapInput/Visu_ToggleInput\`）外，其余新增控件默认只暴露几何参数；需要绑定变量或改特定属性时，用 \`members\` 字段按原生成员 Id 写值，例如 \`members: { "2833066001": "MyTrendRecording" }\`（Trend 目标趋势记录）或 \`members: { "1999528970": "" }\`。首次使用某控件前，先在 MetaFacture 属性面板确认成员 Id，或从 \`src/visu/catalog/<type>.json\` 查看模板内已有成员。
- Visu Elements Profile 中不在工具箱的 legacy 元素（Image/Pie/Polygon/BarDisplay/Meter/Potentiometer/CamDisplayer 等）未做模板，不属于工具箱 47 项覆盖范围；如确有需要，按第 17、18 条采集新样本再扩展。

## 20. 生成器脚本只写参数，不会自动生成 .export

- 自己写的 \`make_xxx_args.cjs\` 通常只输出 \`args_plant_pages.json\` 与 manifest，**不会调用 MCP**；改完生成器后如果直接 \`import_native\`，导入的仍是上一次留下的旧 \`.export\` 文件，结果导入成功、页名存在，但页面内容完全没变（本次表现为新气缸页应为 353 元件/含 \`sStateText\`，却导入了旧的 303 元件 \`iCycles\` 页面）。
- 正确顺序：改生成器 → 运行生成参数脚本 → \`node mcp_call.cjs visu_create_pages_export @args_plant_pages.json ...\` 重新生成全部 \`.export\` → 检查 \`.export\` 大小和关键字段计数（如 \`sStateText\`/\`bHomed\` > 0）→ \`delete_object\` 删除旧页 → \`import_native\` → 检查 \`.mtproj\` 归档里页面 \`.object\` 的 \`VisualElementIdentifier\` 数量和变量名 → \`compile_project\`。
- 不要只看导入日志“存在页名”或元素总数来自 manifest；必须核对保存后的 \`.object\`。

## 21. 100 个设备要用「模板 FB + 实例数组」，Visu 直接绑定实例成员

- 用户要的 100 轴/100 气缸不是 100 个演示结构体赋值。正确做法：GVL 声明 \`aAxis : ARRAY[1..100] OF FB_AxisCtrl;\`、\`aCylinder : ARRAY[1..100] OF FB_CylinderCtrl;\`，PRG 在 FOR 循环里逐个调用：先给输入成员赋值（如 \`lrCycleTime := 0.004;\`），再 \`GVL_Plant.aAxis[i]();\`。这样程序里是 100 个真实 FB 实例（可在 GVL 展开看到 100 个对象）。
- Visu 可直接绑定 FB 实例数组的输入/输出成员：轴 \`bEnable\`（toggleVar）、\`bHome/bMoveAbs/bStop/bReset\`（tapVar）、\`bEnabled/bHomed/bBusy/bError/lrActPos/lrActVel/sStateText\`（lamp/textfield）；气缸 \`bExtendCmd/bRetractCmd/bReset\`（tapVar）与 \`bExtendDone/bRetractDone/bBusy/bError/sStateText\`。绑定表达式如 \`GVL_Plant.aAxis[3].lrActPos\`，导入后编译 0 错误。
- 不能在外部程序直接给 FB 的 VAR_OUTPUT 成员赋值：\`GVL_Plant.aAxis[i].lrActPos := ...\` 会报编译错误 \`'lrActPos' 不是'FB_AxisCtrl'的输入\`；初始化只写 VAR_INPUT（使能、目标、速度、限位等），实际位置从 0 开始由 FB 运动/回零产生。
- 卡片功能设计：保持型使能用 toggleVar，点动命令（回零/定位/停止/复位/伸出/缩回）用 tapVar；灯保留 \`fill/frame = #C7C7CC\` 作为熄灭灰色，用 \`alarmFill/alarmFrame/colorVar\` 点亮；220×136 小卡片可放 4 个 9px 状态灯 + FB 状态文本 + 位置/速度字段 + 5 个 36×27 按钮，5×5 网格不溢出。

## 22. 创建与「未命名2」一致的 .approj 应用工程

- \`文档\`（\`C:\Users\hp\Documents\`）下的 \`未命名2.approj\` 是 MetaFacture **Application Project**：单设备二进制工程，根设备为 \`Sinsegye x86_64-Linux-SM-CNC\`（type 4102 / id 17d2 0001 / ver 3.5.18.40），结构为 \`Device → Plc Logic → Application → Library Manager / PLC_PRG / Task Configuration → MainTask\`，另有 \`SoftMotion General Axis Pool\`；它没有 \`.mtproj\` 的 \`MT.ZIP\` 头。
- \`projects.create(path, ...)\` 永远写 \`.project\`，把它传给 \`.approj\` 路径也会被改名为 \`.project\` 落盘。正确做法：先在临时 \`.project\` 上用 \`projects.create\` 建工程并 \`project.add('Device', ...)\` 加设备、建 \`PLC_PRG\` 与 \`MainTask\`，最后 \`project.save_as(目标.approj)\`，再删掉临时 \`.project\`。MCP 的 \`create_project\` 已按 \`.approj\` 扩展名自动执行这个流程，默认设备同步为 \`Sinsegye x86_64-Linux-SM-CNC\`。
- **不要向非 primary 工程添加设备或修改对象**：用 \`projects.open(..., primary=False)\` 打开的副本上调用 \`device.add(...)\` 会报 \`对象 GUID 'c6c50d91-...' 无效\`（\`add_device\` 同理）；所有写操作必须在 \`projects.primary\` 指向的活动工程执行。

## 23. 主站、从站设备添加

- 主站/从站统一走 MCP 的 \`add_device\`（底层 \`ScriptDeviceObject.add(name, device_id)\`），挂到已有设备节点下面：\`parentPath='Device'\` 加主站，\`parentPath='Device/主站节点名'\` 加从站；普通从站是自由子节点，不需要 slot。只有设备描述声明了槽位的模块才用 \`plug_device\`（\`parentPath\` + 1-based \`slotPosition\`）。
- 先用 \`list_device_repository(nameContains, vendorContains, deviceType, limit)\` 查本机真实条目。本机 SINSEGYE 仓库示例：主站 \`SINSEGYE EtherCAT Master\`（type 60064 / id 17D2 2031 / ver 4.4.0.0）、通用 \`EtherCAT Master\`（type 64 / id 0000 0001 / ver 4.4.0.0）、\`Modbus TCP Master\`（type 88）、\`SRE6091, PROFIBUS Master\`；从站示例 \`SINSEGYE SRE8200, EtherCAT Slaves with 16 DI\`、\`SM_Drive_EtherCAT_SoE_Standard\`、\`SINSEGYE SRC8200\`、\`Modbus TCP Slave\`（type 89）、\`CANopen Device\`（type 17）、\`EL6631 PROFINET IO Controller\`（EtherCAT 网关从站）。
- 加设备要求当前工程是 \`projects.primary\`，且父节点必须是 \`is_device\` 对象；加完 MCP 会自动保存，随后用 \`get_project_structure\` 检查节点、用 \`compile_project\` 编译验证。**未在活动工程上实测完整主从站拓扑前，不要把“工具存在”说成“已经验证通过”。**

## 24. 工程锁文件命名

- 工程的锁文件是 \`<完整文件名>.~u\`（如 \`MachineTemplate.mtproj.~u\`、\`未命名2.approj.~u\`），不是 \`<basename>.~u\`。\`ensure_project_open\` 已同时检查两种命名，避免把已打开工程误判为未打开而卡在“正在使用”提示框。

## 25. 推荐工作流

1. \`launch_metafacture(projectPath)\` 启动并打开工程（或直接使用已打开的工程）；
2. \`get_project_structure\` / \`list_applications\` 确认活动应用与路径；
3. \`visu_design_guide\`（Apple HIG 规范）→ \`visu_list_elements\` 查看 49 类元件与可绑定参数 → \`visu_create_pages_export\` 批量生成多页 \`.export\` → 逐页 \`import_native\`；新增控件默认给几何参数，变量绑定/特殊属性用 \`members\` 按原生成员 Id 覆盖；
4. \`compile_with_auto_libs\` 或 \`compile_project\` 编译；0 错误后保存；
5. 视觉验证：关闭右侧停靠面板/把 Visu 编辑器缩放调到 50%~60%，在解决方案资源管理器中打开各页并 PrintWindow 截图确认灯/按钮/侧边栏/卡片布局。

## 26. 100 个真实 CiA402 轴 + 轴控 FB + 伺服 Visu（Servo100 实测）

- **不要误判 30 轴保存限制**：克隆 SV2 从站 + SM_Drive_GenericDSP402 子树时，若工程刚从 \`save_as\`/UI 保存命令折腾过，\`p.save()\` 在第 31 对可能报 \`SystemError 未将对象引用设置到对象的实例\`；彻底重开 MetaFacture 并打开原 \`.approj\` 后，\`master.import_native(axis_unit_template.export)\` 可以连续克隆到 100 对，每 10 个保存一次、最终 \`p.save()\` 成功（100 从站 + 100 轴）。先把第 30 对回滚能正常保存，不代表就是数量上限。
- **不要用 watcher 调 UI 保存命令**：\`script_engine.system.commands[703].execute([])\`（“保存工程”）可能让 watcher 永久卡在 Processing command，所有后续脚本超时；只能终止 MetaFacture 重开，或直接使用 \`p.save()\`。\`p.save_as()\` 也可能在抛异常的同时留下副本并改变当前窗口工程路径，导致后续困惑；改名/另存后以磁盘文件时间戳和重开工程为准。
- **长脚本偶发尾部重复字符 SyntaxError**：通过 watcher 执行约 1KB 的 Python 脚本时，偶现文件末尾 2~3 个字符被重复拼接到 script_code（例如 print(...repr(e)) 末尾多出 e))）。将脚本拆短（约 <900 字节）、写盘为 UTF-8 无 BOM 且以换行结尾可稳定规避；不要浪费时间以为是脚本本身语法问题。
- **轴全局变量名**：SV2 从站下的 SoftMotion CiA402 轴即使嵌套在 \`EtherCAT_Master/Servo_XX/Axis_XX\`，PLC 中仍可按 \`Axis_XX\` 访问其 \`AXIS_REF_SM3\`。\`FB_AxisCtrl\` 用 \`pAxis : POINTER TO AXIS_REF_SM3\` 输入，在 \`PLC_PRG\` 初始化段用 \`GVL_Axis.gAxis[i].pAxis := ADR(Axis_XX);\` 绑定 100 个实例；\`MC_Power\` 等 \`VAR_IN_OUT Axis\` 传 \`pAxis^\`，编译 0 错误。\`GVL_Axis : gAxis : ARRAY[1..100] OF FB_AxisCtrl;\` 才是 100 个真实 FB 实例。
- **SM3_Basic 签名差异**：\`MC_Power\` 的使能输入是 \`Enable\` 而不是 \`bEnable\`；此 MetaFacture 版本没有 \`MC_ReadCommandPosition\` / \`MC_ReadCommandVelocity\`（会报未知类型），只用 \`MC_ReadActualPosition\` / \`MC_ReadActualVelocity\`，命令位置 rSetPos 在 MoveAbs/MoveRel/Jog 触发时自行记录。
- **仿真兜底**：\`GVL_Axis.gUseRealAxis := FALSE\` 时 FB 内部走独立软件仿真轴（每实例独立位置/速度/完成状态，不调用 MC 块），HMI 可在无 EtherCAT 硬件和未登录 PLC 时完整验证；TRUE 时走真实 SM3_Basic 调用。Visu 卡按钮直接绑定 \`GVL_Axis.gAxis[i].bEnable\`（toggleVar）和 bReset/bHome/bStop/bMoveAbs/bMoveRel/bJogFwd/bJogBack（tapVar），文本绑定 rActPos/rActVel/rTargetPos/sStateText；每卡 8 个按钮 + 220×140 卡片，5×4/5×5 网格可容 100 轴。
- **验证标准**：\`compile_with_auto_libs\` 返回 0 错误 0 警告（EtherCAT_Master MAC 警告在 100 轴版本消失）；APP 子对象含 GVL_Axis、FB_AxisCtrl、PLC_PRG、Visualization、Visu_Axis_01_25、Visu_Axis_26_50、Visu_Axis_51_75、Visu_Axis_76_100。

## 27. 编译 Visu 报 ArgumentOutOfRangeException: 长度不能小于 0（GetGlobalTextListFilePath）

- **现象**：MetaFacture 编译含 Visu 的工程时抛 \`System.ArgumentOutOfRangeException: 长度不能小于 0。参数名: length\`，栈顶为 \`_3S.CoDeSys.VisualObject.Utilities.GetGlobalTextListFilePath(...) → Substring(Int32 startIndex, Int32 length) ← VisualManagerObject.InstantiationObject.CreateTextListBody / FillBeforeCompileLanguageModel\`。
- **根因**：MetaFacture 内部 \`projects.primary.path\` 返回正斜杠路径（如 \`C:/新建文件夹/Servo100.approj\`）；Visu 工程选项 \`GlobalTextListFilePath\` 为空时，\`GetGlobalTextListFilePath\` 会取项目路径并用 \`LastIndexOf('\\\\')\` 找最后一个反斜杠，正斜杠路径返回 -1，随后 \`Substring(0, -1)\` 崩溃。这是 IDE 自身 bug，不是梯形图/Visu 内容或 MCP 脚本语法问题。
- **修复（无需改注册表）**：在 watcher 内用反射把工程级 Visu 选项 \`GlobalTextListFilePath\` 设为非空绝对路径（例如 \`C:\\\\新建文件夹\\\\GlobalTextList.txt\`），再 \`p.save()\`。关键代码：
  - 找到 \`VisualObject.plugin\` 程序集中的 \`_3S.CoDeSys.VisualObject.VisualOptionsWatcher\` 类型；
  - 读私有静态字段 \`s_Instance\`；
  - 反射调用非公有实例方法 \`get_VisuProjectOptions\` 得到 \`OptionKey\`；
  - 赋值 \`k['GlobalTextListFilePath'] = 工程目录 + '\\\\GlobalTextList.txt'\`（铁 Python 下直接索引赋值即可；\`HasValue\` 是泛型方法不能直接调）。
- **验证**：设置后编译通过（Servo100 0 错误；Visu 中文标签会有未启用 UTF-8 字符串的警告，可在工程选项勾选“字符串使用 UTF-8 编码”消除）；同一工程再次编译前请确认该选项仍在。
- **附带教训**：\`compile_project\` 报 0 错误 0 警告可能来自缓存消息，首次全量编译应确认输出里确实包含最新警告；不要用 \`SaveProjectOptions\`（需要 \`IMetaObject\` workspace 参数，无法直接拿 ScriptProject 调用）。

## 28. Visu 文本框不显示变量值 / 切换按钮 0 和 1 同色

- **文本框（VisuFbElemTextfield）**：只填 \`Text variable\`（成员 2477733581）不够，还必须给 \`Text\` 属性（成员 390574330）填占位格式，否则运行时文本框为空。字符串变量用 \`%s\`、INT/BOOL 用 \`%d\`、REAL/LREAL 用 \`%.2f\` 等。生成器现在在 \`textVar\` 存在且 \`text\` 未提供时默认 \`%s\`，数值变量仍建议显式给格式。
- **切换按钮（VisuFbElemButton, toggleVar）**：\`Toggle color\` 变量成员是 **1999528970**（属性名 \`m_pColorVariables..ToggleColor\`，CRC32 哈希；原模板已给该成员 \`@@TAP_VAR@@\` 占位），切换按钮必须把它设为 \`<toggle/tap variable>\` 或实际变量名，否则即使配置了 \`ConfiguredComplexInputs\` 的 \`Visu_ToggleInput\`，运行时也不会按 0/1 切换颜色。成员 **2478807622** 是 \`m_BitmapInfo.m_stStaticID\`（图像 ID），误写成变量会编译报一堆“配置形象不存在”。\`fill/frame\` 是 FALSE 颜色，\`alarmFill\`（438423234）/ \`alarmFrame\`（135947015）是 TRUE 颜色。生成器对带 \`toggleVar\` 的按钮自动设置 1999528970，并支持 \`toggleColorVar\`。
- **定位成员 ID 的方法**：VisualObject.plugin 的 \`TargetVisuLightHelper..cctor\` 用 \`CalculateCrc32(属性名)\` 注册属性，例如 \`zlib.crc32(b'm_pColorVariables..ToggleColor')=1999528970\`、\`m_BitmapInfo.m_stStaticID=2478807622\`、\`m_pButtonStateVariable..DigitalVar=1647042231\`、\`m_StaticColors.dwAlarmColor=438423234\`、\`m_StaticColors.AlarmColors.dwFrameColor=135947015\`。查 API 属性名对应成员时优先算 CRC32 对照模板 ID，别凭位置猜。
- **经验**：给 100 轴工程做批量 Visu 修正时，可直接改 \`make_axis_visu_args.cjs\` 后重新 \`visu_create_pages_export\`，删除旧 Visu 对象后逐个 \`import_native\` 导入并 \`compile_project\` 验证。

## 29. 输入框点击不弹出虚拟键盘 / Unicode 字符串选项

- **现象**：Visu 的 \`textfield\` 已经绑定了 \`Text variable\` 并填了 \`Text\` 格式，值也正常显示，但点击它只选中/无反应，不弹出数字或文本键盘。
- **根因**：这种 \`textfield\` 只是**显示型文本**；Visu 中输入框弹键盘由元素的 **Input configuration → OnMouseClick → Write variable** 动作触发，不是由 Text variable 自动触发。没有 \`VisualElementInputActions\` 的 OnMouseClick \`write_variable\` 动作，运行时不会打开输入对话框。
- **正确做法**：给需要可编辑的 \`textfield\` 加 \`inputActions: [{event:'OnMouseClick', type:'write_variable', values:{input_type:'VisuDialogs.Numpad', min:'', max:''}}]\`（REAL/数值用 Numpad，字符串用 Keypad 或 Default）。\`write_variable\` 默认 \`UseTextOutputVariable=True\`、\`InputBoxVariable\` 为空，会把输入值写回该元素绑定的 \`Text variable\`；生成器已按 \`input_actions.json\` 默认值生成完整动作 XML。
- **库依赖**：显式使用 \`VisuDialogs.Numpad\` / \`VisuDialogs.Keypad\` 时，应用的 Library Manager 必须引用 **VisuDialogs** 库，否则编译报 C0077（缺少输入对话框库）；可用 MCP \`add_library libraryName="VisuDialogs"\` 添加。对话框名必须与 \`可视化管理器\` 的 \`NumpadDialog\`/\`KeypadDialog\` 一致（本工程默认为 \`VisuDialogs.Numpad\`/\`VisuDialogs.Keypad\`）。
- **Unicode 字符串开关**：在 \`可视化管理器\` 勾选“字符串使用 UTF-8 编码 / Unicode 字符串”只把该对象属性 \`UseUnicodeStrings\` 从 Disabled 写成 \`Enabled\`，不改 PLC 程序、Visu 元素或新增文件；它让 Visu 字符串常量按 Unicode 编译，消除中文字符串长度截断/无法表示类警告。该设置保存在工程数据库（\`.approj\`）内，需 \`p.save()\` 才会落盘。MCP 已提供 \`visu_unicode_strings\` 工具（action=get/enable/disable）封装 \`VisualOptionsWatcher.set_UseUnicodeStrings(bool)\` + \`p.save()\`，无需手工点属性面板；设置后重新编译即可验证。
- **验证**：本工程给 100 个轴卡的 \`rTargetPos\` 文本框配置 OnMouseClick → write_variable → \`VisuDialogs.Numpad\`，并用 \`add_library\` 添加 VisuDialogs 后编译通过；点击 TARGET 数值框弹出数字键盘，确认后写回 \`GVL_Axis.gAxis[i].rTargetPos\`。

## 30. 原生 Frame（VisuFbFrame）与接口模板

- **Frame 不是普通图片**：原生 \`VisuFbFrame\` 元素通过 \`VisualElementFrameInformation.ContainedVisualizations33\` 与成员 2473092364 的 \`VisNodeRefs33\` 指向被嵌入页面；接口参数位于该引用节点的 \`TypeNodeChildren\` 下（每个参数有 \`TypeNodeName\`、\`TypeNodeIdLong\`、\`TypeNodeType\`），参数值写到 \`VisualElemMemberList\` 中 Id = \`TypeNodeIdLong\` 的成员，类型是 string 表达式。生成器用 \`@@PARAM_MEMBERS@@\` 在模板成员表末尾输出这些成员。
- **模板捕获**：用 \`visu_capture_frame_template(exportPath, templateName)\` 从现有工程导出的 .export / object XML 中抓取第一个 VisuFbFrame，自动生成 \`<workspace>/.metafacture-visu/frames/<name>.json\` 与 \`.xml.tmpl\`，把几何、Identifier/GUID、VisualElementId 与目标页面名变成占位符，并剔除当前参数值。之后页面元素用 \`type:"frame", frameTemplate:"<name>", params:{"参数名":"表达式"}\` 渲染。内置模板来自真实样例 \`VisuElem3DPath.ControlPanel\`（参数 \`vc\`，member id 850776853），页面须用 \`frameScreen\` 指定已存在的目标页面，否则编译/运行会找不到目标 Visu。
- **不要手猜成员 ID**：Frame 几何成员与普通元素一致（X=1649127785, Y=357335551, Width=2422045748, Height=2134141914, CenterX=550940142, CenterY=1473355128），但接口参数 Id 依模板而变，必须从目标 Frame 的 TypeNodeChildren 读取。

## 31. 离线布局校验与 SVG 预览

- \`visu_check_layout\` / \`visu_create_page_export(autoFix,strict)\` 在导入 IDE 前检查越界、叶控件重叠、按钮触摸目标、同行/同列间距、对比度、文本溢出估算。大号无文字 label/rectangle、frame、group-box、tab-control 视为容器，允许与子控件重叠；不要为了消除容器告警把所有卡片改小。
- **autoFix 的边界**：自动修复只移动发生重叠的叶控件（先向下、再向右、最后贴边），不会理解业务意图；修正后必须看 \`layout.issues\` 剩余的 warning，复杂页面建议用 \`visu_preview_svg\` 生成 SVG 先在浏览器里目检再导入。
- \`visu_preview_svg\` 只做快速视觉占位（Frame 显示为虚线框 + 目标页面名，textfield 显示变量名），不等同于 MetaFacture 真实渲染；真实像素级验收仍要在线仿真截图。

## 32. 批量导入与增量同步（效率）

- **不要逐页调 import_native**：每页一次工具调用都会重新 ensure_project_open + save，13 页需要十余轮 IPC 往返。用 \`visu_sync_pages\`：只重新生成页面规格哈希变化的页面，所有变更页交给一次 \`visu_batch_apply\` 脚本（删除旧对象 + 连续 import_native + 最后只 save 一次）；未变更页面直接跳过，修改 1 页时无需重新导入其余 12 页。
- **缓存与补导入**：manifest（默认 \`<workspace>/.metafacture-visu/sync-manifest.json\`）记录每页 hash、guid、imported 标记；生成 GUID 省略时沿用旧页 GUID，hash 计算排除 guid 避免每次因 GUID 变化而失效。若上次批量导入失败，页面保持 \`imported=false\`，重试只补导入，不重新生成 export；\`force=true\` 才会强制重建全部。
- **在线占用**：Visu 对象正在在线仿真/下载时，替换或删除对象前要先 \`disconnect_from_device\`（或停止在线连接）；批量脚本本身不主动掉线，避免误触连接流程。导入了新 Visu 后需要完整编译时给 \`compile:true\`，编译失败信息在 \`compile.errorLines\`。

## 33. 自动化运行时回归与桌面截图

- \`visu_runtime_regression\` 在**一次** watcher 会话中完成 ensure_project_open → ensure_online_connection → ensure_logged_in → 顺序执行 start/write/wait/assert/read/stop，避免多次 IPC 导致应用状态/在线会话不稳定。写入 BOOL 用 true/false 或 \"TRUE\"/\"FALSE\"，浮点断言用 \`tolerance\`；如果步骤涉及对话框输入，先确认 \`VisuDialogs\` 库和虚拟键盘配置已在工程中。
- 桌面截图/点击工具（\`desktop_screenshot\` / \`desktop_click\`）走 Windows PowerShell（System.Drawing + user32 SetCursorPos/mouse_event），只操作**主屏幕**且不会自动激活 MetaFacture 或在线仿真窗口；调用前先把目标窗口置前，并先用 \`desktop_screenshot\` 确认坐标。它们是端到端回归的最后一段（点击真实 Visu 按钮 → 用 visu_runtime_regression 断言 PLC 变量变化），不是离线生成器的替代。
- **验证口径**：离线单测/vitest 只能证明生成器、布局校验、Frame 模板捕获逻辑正确；真实在线仿真、下载、点击、视觉像素必须另外跑一次。不要把“生成成功”或“编译 0 错误”说成“已实机验证”。

## 34. Frame 模板的 XML 声明导致真实导入报“意外的 XML 声明”

- **现象**：含 \`type:"frame"\` 的页面离线生成/布局校验/单测都通过，但 \`visu_sync_pages\` 调 \`import_native\` 时抛 \`意外的 XML 声明。XML 声明必须是文档中的第一个节点并且在它之前不允许出现空白字符。第 755 行，位置 3。\`，导入失败。
- **根因**：\`frame.xml.tmpl\` / \`visu_capture_frame_template\` 生成的模板文件第一行保留了 \`<?xml version="1.0" encoding="utf-8"?>\`；生成器把它当作元素片段插进页面的 \`<VisualElementList>\` 后，导出 XML 中间出现了第二个 XML 声明，CODESYS 的 XML 解析器直接拒绝。旧单测只检查占位符和目标页面名，没有检查整份导出是否还有内嵌 XML 声明。
- **修复**：\`generator.ts\` 的 \`readTemplateFile\` 读取模板时统一去掉 BOM 与前导 \`<?xml ...?>\`，保证模板只作为 \`<Single>...\` 片段嵌入；\`tests/visu-advanced.test.ts\` 增加断言：Frame 页面的 \`buildVisuExport\` 输出不得包含 \`<?xml\`。磁盘上的 \`.xml.tmpl\` 可继续保留独立 XML 声明，便于单独打开检查。
- **教训**：生成器拼装类功能除了字符串断言，还应做整份 XML 结构级校验（无内嵌声明/可解析）并至少跑一次真实 \`import_native\`；这次正是实机导入才暴露。

## 35. Frame 更换目标页面后缓存接口不匹配

- **现象**：清除 XML 声明后 \`Visu_McpFrameTest\` 能成功导入，但编译报 1 个错误：\`所引用的可视化 <Visu_Cyl_01_25> 的界面不匹配当前的配置.请更当前可视化的新框架引用.\`。
- **根因**：从样例捕获的 \`VisuFbFrame\` 模板在每个 \`VisNodeRefs33\` 引用节点下缓存了原目标页面的接口树 \`TypeNodeChildren\`（本例为 ControlPanel 的 \`vc : VisuStruct3DControl\`，member id 850776853）。用 \`frameScreen\` 换成工程中没有该接口参数的普通 Visu 页后，缓存的接口树与目标页实际接口不一致，编译器报“界面不匹配”。
- **修复**：生成器在 \`frameScreen\` 与模板原目标页面不同、且调用方没有提供任何 \`params\` 参数值时，调用 \`clearFrameInterfaceChildren\` 把 \`VisNodeRefs33\` 后紧跟的 \`TypeNodeChildren\` 清空为自闭合空列表，让编译器按目标页自身接口解析；若传了 \`params\` 则保留模板接口树（要求目标页实现相同接口）。新增单测断言无参数替换目标页面后导出中不再含 \`VisuStruct3DControl\`。实机 Servo100 导入 + 编译通过（0 错误 0 警告）。
- **用法建议**：只是嵌入工程里已有的普通 Visu 页面时，元素写 \`{"type":"frame","frameScreen":"Visu_Cyl_01_25", ...}\` 且不要传 \`params\`；要使用接口参数，先用 \`visu_capture_frame_template\` 从真正定义该接口的目标页面抓取模板并保持目标页面一致。

## 36. 运行时回归 start 步骤在应用已运行时误报失败

- **现象**：\`visu_runtime_regression\` 登录后应用可能已处于 run 状态，第一句 \`online_app.start()\` 抛“如果应用程序状态为run,则无法启动”，导致 19 步中 18 步通过仍整体 \`ok:false\`。
- **修复**：脚本的 \`start\` 步骤先读取 \`online_app.application_state\`，已包含 \`run\` 时直接记为 PASS（\`application already running\`）；若 \`start()\` 仍因瞬时 run 状态抛同类异常也按已运行处理。这样回归脚本可重复调用，不依赖登录后应用恰好处于停止状态。
- **验证口径**：实机 Servo100 气缸联动回归 23 步（含重复 start 幂等、残留命令清理）全部通过：复位→使能→伸出等待 800ms→\`bExtended=TRUE\`、\`bMoving=FALSE\`、\`GVL_IO.gDI[1]=TRUE\`→缩回→\`bRetracted=TRUE\`、\`bExtended=FALSE\`。真实仿真运行动作仍以实际执行结果为准，不要只凭离线单测下结论。
- **回归后清理**：\`stop\` 只停止应用，在线登录会话仍在；此时删除/替换 Visu 对象会被 MetaFacture 拒绝（“该对象已经用于当前登录的设备”）。清理测试页前先调用 \`disconnect_from_device\`，再执行 \`visu_sync_pages(removePageNames=...) \`。回归步骤还应先清掉上次运行残留的 tap 命令变量（如 \`bExtend\`/\`bRetract\`），否则两条命令同时为 TRUE 时会按 FB 内后判断的缩回优先，导致再次运行断言失败。

## 37. visu_sync_pages 重导入同名 Visu 弹出模态确认框

- **现象**：\`visu_sync_pages\` 修改或重建已存在的 Visu 页面时，IDE 弹出“要导入的一个或多个对象已存在.请选择要替换的对象.”模态对话框，脚本阻塞在 \`parent_object.import_native(...)\`，MCP 调用迟迟不返回且无日志输出。
- **根因**：\`visu_batch_apply\` 只删除 \`removePageNames\` 显式列出的对象；\`visu_sync_pages\` 自己计算出的变更页/补导入页没有加入 \`DELETE_NAMES\`，导致同名对象仍在工程里，\`import_native\` 触发交互确认。
- **修复**：\`visu_sync_pages\` 把本次 \`pagesToImport\` 的页面名自动合并进 \`DELETE_NAMES\`，在 \`import_native\` 前先删除旧对象（不写入 manifest 的 removed 列表，也不删除 manifest 条目）；无需用户手工删除或点击确认框。显式 \`removePageNames\` 仍用于删除不再需要的旧页面。
- **验证**：PackMLFramework 5 页先删除重导时因同名对象卡住；修复后强制重建全部页面一次完成导入，无任何模态对话框。若需要在 PowerShell 脚本里紧急关闭该对话框，也可用 Win32 \`EnumChildWindows\` 找到文字为“确定(&O)”的按钮并 \`PostMessage(BM_CLICK)\`，但根因修复后不应再依赖这种兜底。

## 38. Visu Unicode 字符串必须同时设置可视化选项与编译器定义 VISU_USEWSTRING

- **现象**：仅调用 \`visu_unicode_strings action=enable\` 后，编译虽然消除了中文字符串截断警告，但报 \`你正在使用不一致的unicode设置, 请检查当前应用的编译器定义(->VISU_USEWSTRING)和可视化管理器的设置.\`。
- **根因**：CODESYS/MetaFacture 的 Unicode Visu 文本需要两处一致：① 可视化管理器的 \`UseUnicodeStrings=Enabled\`；② Application 的 Build Properties → Compiler defines 中包含 \`VISU_USEWSTRING\`。另外 \`compiler_defines\` 必须使用**逗号分隔单行**（例如 \`GENERATE_OVERLAY_VISU,VISU_USEWSTRING\`）；写成换行分隔会被当成一个无效定义，反而同时报 overlay 与 unicode 不一致。设置后如果工程一直保持打开，编译器可能沿用旧选项缓存，保存并关闭重开一次工程（MetaFacture 进程不必退出）后重新编译即可恢复正常。
- **修复**：\`visu_unicode_strings\` 脚本在 enable/disable 时同时增删 Application 的 \`VISU_USEWSTRING\` 编译器定义，保留已有 \`GENERATE_OVERLAY_VISU\` 等定义并规范化为逗号分隔；输出会同时显示 \`UNICODE_STRINGS\`、\`COMPILER_DEFINE(S)\`。如仍报不一致，关闭并重开工程一次再编译。
- **验证**：PackMLFramework 在 \`UseUnicodeStrings=Enabled\` + \`GENERATE_OVERLAY_VISU,VISU_USEWSTRING\` 下，重开工程后编译 0 错误 0 警告；53 条中文字符串长度/不可表示警告全部消失。

## 39. Visu write_variable 的 dialog_title 是变量表达式，不是标题文本

- **现象**：Visu 输入动作（Numpad/Keypad）的 \`dialog_title\` 填中文或英文标题文本（例如 \`电机速度设定 / Motor Speed\`、\`Motor Speed\`）后，编译报：
  - \`应该采用',' 或 ')' 代替'电'\` / \`代替'Speed'\`
  - \`不能将类型 '未知的类型: 'ADR(!!!'ERROR'!!!)'' 转换为类型'POINTER TO WSTRING'\` / \`ADR(Motor)\`
- **根因**：\`InputBoxDialogTitle\` 属性会被 Visu 编译器当作变量表达式（生成 \`ADR(<表达式>)\`）解析，不是普通标题字面量。填纯文本会被拆成标识符并触发语法错误，错误信息中的“电”/“Speed”就是标题文本被当成表达式后的第一个报错位置。
- **修复**：\`dialog_title\` 留空使用默认标题，或填工程内已声明的 \`STRING/WSTRING\` 变量路径（如 \`GVL_HMI.sDialogTitle\`）；不要在生成规格里直接填中文/英文标题句子。示例库 \`axis\` 已改为留空，\`input_actions.json\` 与 \`docs/guide.md\` 已标注变量表达式约束。
- **验证**：PackMLFramework 的 \`Visu_PML_Components\` 唯一 Numpad 输入框把 \`dialog_title\` 从中文标题改为空后，导入+编译 0 错误 0 警告。

## 40. visu_runtime_regression 的数值断言必须剥离 IEC 类型前缀

- **现象**：回归步骤 \`assert\` 数值变量时明明值相等却报 \`mismatch\`，例如 \`expected=4\`、\`actual="DINT#4"\`；整段回归全部数值断言失败，但写入与等待步骤均执行成功。
- **根因**：CODESYS 在线 \`read_value()\` 返回带类型前缀的字符串（如 \`DINT#4\`、\`REAL#45.0\`、\`BOOL\` 为 \`TRUE/FALSE\` 无前缀），原脚本 \`_norm()\` 直接 \`float("DINT#4")\` 失败后按字符串比较，永远与数字 \`4\` 不相等。
- **修复**：\`visu_runtime_regression.py\` 增加 \`_strip_type_prefix()\`，对 \`BOOL/BYTE/WORD/DWORD/LWORD/SINT/USINT/INT/UINT/DINT/UDINT/LINT/ULINT/REAL/LREAL/TIME/LTIME\` 前缀先剥离再转数字；普通非容差比较与 \`tolerance\` 容差比较都使用剥离后的值。
- **验证**：修复后 PackMLFramework 运行时回归中 \`DINT#4 == 4\`、\`DINT#17 == 17\` 等数值断言全部通过；写入 Bool 时仍用 \`TRUE/FALSE\` 字符串。

## 41. 编译消息无对象/行号时的定位方法

- **现象**：Visu 导入后的编译错误只返回 \`ERROR: 应该采用',' 或 ')' 代替'X'\` 与 \`ADR(!!!'ERROR'!!!)\`，不带对象名与行号，难以直接定位到哪一页/哪个元素。
- **定位步骤**：① 先逐个核对 Visu 导出的 \`.export\` 中所有非变量文本绑定，尤其是 Input configuration 的 \`InputBoxDialogTitle\`、\`OtherVarConversion\` 等被编译器当表达式解析的字段；② 用 \`visu_sync_pages(force=false, removePageNames=[可疑页])\` 只重建该页并编译，确认错误是否随之变化；③ 把可疑文本改为空或合法变量表达式后复测，错误文本中的关键字通常就是原文本被解析后的第一个 token（如 \`Motor Speed\` → \`代替'Speed'\`、原中文标题 → \`代替'电'\`）。这样可在不删除全部页面的情况下快速二分定位。
`;