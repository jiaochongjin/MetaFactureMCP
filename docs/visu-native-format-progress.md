# Visu 原生格式拆解进度

- 创建时间：2026-12-28
- 目标：为 `metafacture-mcp` 增加 Visualization（可视化页面）创建与元件编辑能力，覆盖基础元件（按钮 / 指示灯 / 文本 / 变量绑定）与复杂元件（表格 / 报警 / 趋势 / 多语言）
- 当前阶段：**MetaFacture 4.2「可视化工具箱」6 大类 47 个条目已全部采集并接入，加上 rectangle/line 共 49 类原生元件**（label/button/lamp/textfield/combobox/alarm-banner/rectangle/line/image-switcher + 2026-12-30 新增 40 类）；支持多页面批量生成、`inputActions`（含 `change_screen` 页面切换）、开关家族 `tapVar/toggleVar`（ConfiguredComplexInputs）与通用 `members` 原生成员覆盖；已在 `MachineTemplate.mtproj` 全量导入验证并编译 0 错误 0 警告

---

## 结论速览

1. MetaFacture 的 `.mtproj` 工程文件是可离线读写的 zip 容器：文件头 6 字节 `MT.ZIP` 后直接是标准 zip（`PK\x03\x04`）。
2. 归档内每个工程对象以一对文件保存：`<guid>.meta`（对象元信息 XML）和 `<guid>.object`（对象数据 XML，`Method="IArchivable"`）。
3. 从本机 `C:\Users\hp\Documents\MetaProject1\MetaProject1.mtproj` 的**临时副本**里找到了现成的空可视化页面（原工程未改动）：
   - `Visualization`：空页面，`.object` 是 18,485 字节的完整原生 XML，可作为 schema 模板
   - `Visualization Manager`：37,025 字节
   - `WebVisu`：1,387 字节
   - `VISU_TASK`、`VISU_TASK` 相关任务对象
4. 因此不需要依赖管理员权限的 GUI 自动化 / UAC，可以直接以原生 XML 为模板：
   - 生成新的 `Visualization` 对象 XML / `.export`
   - 在 `.mtproj` 归档中克隆对象实现"新建空页面"
   - 后续在 `VisualElemList/VisualElementList` 中插入元件节点
5. 尚未完成：具体可视化元件（按钮、指示灯、文本、表格、报警、趋势等）的 XML 节点结构还没有样本；下一步需要从 `VisualElem.plugin.dll` / `VisualObject.plugin.dll` 元数据或手工样本中确认元素类型 GUID 与字段。

---

## 一、已确认的工程归档格式（.mtproj）

来源：`C:\Users\hp\Documents\MetaProject1\MetaProject1.mtproj`（只读复制到 `C:\新建文件夹\mf_test_ws\_mp1_probe\` 后分析）

### 1.1 文件头

```
4D 54 2E 5A 49 50 50 4B 03 04 ...
M  T  .  Z  I  P  P  K  ...
```

- 前 6 字节：ASCII `MT.ZIP`
- 偏移 6 开始：标准 ZIP（PK\x03\x04）

### 1.2 条目组成

共 104 个 entry，包括：

- 52 对 `<guid>.meta` + `<guid>.object`（工程对象）
- 若干 `*.auxiliary` 辅助缓存（`profile.auxiliary`、`applicationcontext.*.precompileinfo.auxiliary` 等，属于构建/编辑缓存，克隆页面时不需要修改）

### 1.3 `.meta` 结构示例（Visualization）

```xml
<?xml version="1.0" encoding="utf-8"?>
<Single xml:space="preserve" Type="{81297157-7ec9-45ce-845e-84cab2b88ade}" Method="IArchivable">
  <Single Name="Guid" Type="System.Guid">c5602880-837d-4aed-b2fe-b3e64d7ebd97</Single>
  <Single Name="ParentGuid" Type="System.Guid">ed551785-5c85-42e4-882b-efd2b108d72a</Single>
  <Single Name="Name" Type="string">Visualization</Single>
  <Dictionary Type="{2c41fa04-1834-41c1-816e-303c7aa2c05b}" Name="Properties" />
  <Single Name="TypeGuid" Type="System.Guid">{f18bec89-9fef-401d-9953-2f11739a6808}</Single>
  <Null Name="EmbeddedTypeGuids" />
  <Single Name="Timestamp" Type="long">639330408001479066</Single>
</Single>
```

关键点：
- `Guid` = 对象 GUID，与文件名一致
- `ParentGuid` = 所属父对象；可视化页面的父对象是 Application（`ed551785-5c85-42e4-882b-efd2b108d72a`）
- `Name` = 界面显示名字
- `TypeGuid` = 对象类型 GUID（`{f18bec89-9fef-401d-9953-2f11739a6808}` 即 Visualization）
- Application 的 `.object` 中**没有子对象列表**，子节点关系完全由 `.meta` 的 `ParentGuid` 决定 → 理论上只要向 zip 里增加一对新 GUID 的 `.meta` + 克隆的 `.object` 并改 `Guid/ParentGuid/Name`，即可新增页面（待验证）。

### 1.4 已识别的相关对象

| 对象 | GUID | 类型 GUID | 大小 |
| --- | --- | --- | --- |
| Application | `ed551785-5c85-42e4-882b-efd2b108d72a` | `{639b491f-5557-464c-af91-1471bac9f549}` | 1,691 B |
| Visualization | `c5602880-837d-4aed-b2fe-b3e64d7ebd97` | `{f18bec89-9fef-401d-9953-2f11739a6808}` | 18,485 B |
| Visualization Manager | `deb34f1c-0462-43b5-b83c-65211e545529` | `{4d3fdb8f-ab50-4c35-9d3a-d4bb9bb9a628}` | 37,025 B |
| WebVisu | `386c345c-7e69-4771-bd70-92974f865af3` | `{0fdbf158-1ae0-47d9-9269-cd84be308e9d}` | 1,387 B |
| VISU_TASK（2 个同名 meta） | `652997ab-dc00-4e0d-972f-982fbd82e0f8`、`8594c1a1-def0-4c63-a30c-5736f84a4c06` | 待查 | — |

> 说明：VISU_TASK 出现两处同名对象可能是设备/应用两层的任务配置，暂未深入。

---

## 二、空 Visualization 对象 XML 结构

模板文件（从 `.mtproj` 临时副本解出）：

- `C:\新建文件夹\mf_test_ws\_mp1_probe\visu_obj_probe\c5602880-837d-4aed-b2fe-b3e64d7ebd97.object`
- `C:\新建文件夹\mf_test_ws\_mp1_probe\visu_obj_probe\c5602880-837d-4aed-b2fe-b3e64d7ebd97.meta`

根节点：

```xml
<Single xml:space="preserve" Type="{f18bec89-9fef-401d-9953-2f11739a6808}" Method="IArchivable">
```

顶层字段顺序（共 520 行）：

| 字段 | 类型/内容 | 说明 |
| --- | --- | --- |
| `LastVisuLanguageModelEntry` | `<Null />` | 语言模型相关 |
| `UniqueIdGenerator` | `<Single Type="string">3</Single>` | 元素/控件唯一 ID 生成器当前值；新增元件后应递增 |
| `VisualElemList` | `{f285c9a3-7019-446b-b98c-ccec3a0af8fa}` | 页面画布与元件列表所在容器 |
| `VisualElemList/VisualElementList` | `<List Type="{ef9d0b20-c96e-48db-b361-2ded4063150e}" />` | **元件列表（当前为空）**；后续所有元件节点放这里 |
| `VisualElemList/BackgroundBitmapId` | `string` 空 | 背景图 ID |
| `VisualElemList/BackgroundColor` | `int 16777215` | 页面背景色，白 `0xFFFFFF` |
| `VisualElemList/Background` | `{1038f12c-dd4b-4f96-87a3-a350fe8f3552}` | 背景结构：`BgGradient`(Null)/`BgNamedColor`(Null)/`BgBmpId`/`BgUseBmp`(False)/`BgColor`(False)/`BgUseColor`(16777215)/`BgUseGradient`(False) |
| `GeneratedLMMDescriptions` | `{703465dc-...}` | 自动生成的 Visu FB 方法 GUID 映射（`GeneratedVisuFbDescription.FbMethods` 含 HasVisibilityAccess/Paint/HandleInput 等 39 项；`VisuRegDesc`、`InputsPou` 各带方法 GUID）；属于生成信息，预计编译时重算 |
| `LastUsedIdForIdentifier` | `int 0` | 标识符使用计数 |
| `TextDocument` | `{f3878285-8e4f-490b-bb1b-9acbb7eb04db}` | `TextBlobForSerialisation` = `VAR_IN_OUT\n\t\nEND_VAR`，`LineInfoPersistence` Null |
| `GvlCreated` | `bool False` | GVL 是否已创建 |
| `LMEntry` | `Null` | — |
| `ProfileCompatibilityId` | `long 4140216668` | 兼容性 ID |
| `LMVerMinor` / `LMVerMajor` | `int 0` / `1` | 语言模型版本 |
| `Hotkeys` | `{6b108d46-...}` | IdMin/IdMax/Id/IdMask/IdStep + `Inputs` 空列表 |
| `VisuSizeManager` | `{5f612b0e-...}` | `Size` Null，`Version` 2 |
| `FrameInterfaceDataModel` | `Null` | — |

### 2.1 克隆页面时需要改动的字段（待验证）

1. `.meta`：`Guid` → 新 GUID；`ParentGuid` → 目标工程 Application 的 GUID；`Name` → 新页面名；`Timestamp` → 当前时间
2. `.object` 中 `GeneratedLMMDescriptions/GeneratedVisuFbDescription/FbGuid` 当前等于旧页面 GUID（`c5602880-...`）→ 是否必须同步为新 GUID、还是编译时重算，待验证
3. `.object` 中 `GeneratedLMMDescriptions` 内的 `GeneratedGlobalVisuVarsGuid`、`VisuRegisterGvl`、`InputsPou.FbGuid` 等 UUID 是否需重新生成，待验证
4. `UniqueIdGenerator` 初始为 `3`，添加元件后需推进

---

## 三、已有工具链里可复用的能力

`metafacture-mcp` 已有（需管理员权限运行 MetaFacture 时）：

- `import_native` / `export_native`
- `save_project_archive` / `open_project_archive`
- `create_text_list` / `create_image_pool` / `import_text_list_file` / `add_external_file`
- `open_project` / `save_project` / `compile`

计划新增（Visu 系列工具）：

- `visu_create_page`：基于空 Visualization XML 模板创建页面
- `visu_list_elements` / `visu_inspect_page`：读取页面与元件树
- `visu_add_button` / `visu_add_lamp` / `visu_add_text` / `visu_bind_variable`：基础元件与变量绑定
- `visu_add_table` / `visu_add_alarm_table` / `visu_add_trend` / `visu_add_multilang_text`：复杂元件（待元素 schema）

---

## 四、元素（VisualElem）schema 线索

从 `C:\SINSEGYE Automation\MetaFacture\CODESYS\PlugIns\d1a72f78-4813-48a1-86d0-91334865f04f\4.2.0.0\VisualElem.plugin.dll`（2.9 MB）字符串中已确认存在以下元件实现名/属性前缀（供下一步定位类型 GUID 与字段）：

- 基础类：`VisuElemBase`、`VisuElement`、`VisualElementList` 项类型 GUID `{ef9d0b20-c96e-48db-b361-2ded4063150e}`
- 按钮类：`Button`、`RadioButton`、`VisuFbElemButtonTextChanges`、`VisuElems.Visu_ToggleInput`
- 指示灯：`Lamp1`、`Element-Lamp-Lamp1-{Green,Red,Yellow,Blue,Gray}-{On,Off}.bmp`
- 显示条：`BarDisplayImage`
- 表格类：`Table`、`ComboBoxTable`、`GeneralTableConfiguration.*`、`VisuFbElemTable`、`VisuCategoryTable`
- 报警类：`AlarmTable`、`AlarmBanner`、`VisuFbElemAlarmTable`、`VisuFbElemAlarmBanner`、`m_StaticColors.AlarmColors.*`
- 趋势类：`Trend`、`VisuFbElemTrend`、`trendrecording\*`、`TrendRecordingTask`
- 属性命名规律：序列化字段多为 `m_Elements.*`、`m_StaticColors.*`、`m_*` 或 PascalCase（如 `Buttonstate variable`、`AlarmTableColumn*_Title`）

其他相关插件：

- `VisualObject.plugin.dll`（4.2 MB）：`...\PlugIns\afcd5446-4914-4fe7-bb78-9bffeb70fd17\4.2.0.0\`
- `VisualElemRepository.plugin.dll`（1.28 MB）
- `VisualEditor.plugin.dll`（1.84 MB）
- 安装目录 `Common\VisualElem.dll` 只有接口/枚举（336 个可反射类型，多为 I* 接口与枚举），真正实现类在 `PlugIns\...\VisualElem.plugin.dll`

---

## 五、已排除 / 受阻的路线

1. **ScriptEngine 直接 API 创建 Visualization**：`ScriptEngine3.dll` 与 `ScriptDriverVisuRelated.plugin.dll` 只暴露 `create_imagepool`、`create_textlist` 等，不含 `create_visualization` / 可视化对象编辑接口。
2. **GUI 自动化路线（UAC 受阻）**：MetaFacture 进程为高完整性级别（IL 12288），当前普通 shell 为 Medium（8192），跨权限发送鼠标/键盘无效；尝试 `Start-Process -Verb RunAs` 启动辅助脚本时 UAC 两次被取消（`The operation was canceled by the user`），且触发过旧工程未保存数据恢复提示（已避开，不改 `MetaProject1.mtproj` 原文件）。
3. **GUI 新建工程对话框当前停在"新建工程"窗口**（模板列表可见：标准工程 / 标准工程(包含Application Composer) / 空工程 / 工程 HMI），未继续操作。

---

## 六、下一步计划

1. 从 `VisualElem.plugin.dll` / `VisualObject.plugin.dll` 定位 `{ef9d0b20-c96e-48db-b361-2ded4063150e}` 对应的元素基类及各元件（Button/Lamp/Label/Table/Alarm/Trend）的类型 GUID 与序列化字段
2. 先实现"空页面"工具：生成新 GUID 的 Visualization `.object`/`.meta`，并验证克隆进 `.mtproj` zip 副本后归档 entry 数量、GUID 引用一致
3. 拿到第一个元件样本（优先级：文本 Label → 按钮 Button → 指示灯 Lamp → 变量绑定），补齐 `VisualElementList` 节点 XML
4. 依次补复杂元件：表格（Table）、报警（AlarmTable/AlarmBanner + Alarm Configuration）、趋势（Trend + Trend Recording）、多语言（TextList 现有能力 + 页面文本绑定）
5. 待用户方便时在 MetaFacture 里打开验证副本，或允许一次 UAC 后用 `import_native` 做真机回读/编译验证

---

## 七、变更记录

- 2026-12-28：创建文档；完成 `.mtproj` 归档结构、Visualization / Visualization Manager / WebVisu 对象提取与空页面 XML 顶层结构拆解；记录元素 schema 线索与后续计划。
- 2026-12-28：找到开源参考 `ArthurkaX/cds-text-sync`（MIT）的完整元素原生 XML 模板与成员 ID 目录；在 `src/visu/` 落地生成器与 6 类元件模板（label / button / lamp / textfield / combobox / alarm-banner），新增 MCP 工具 `visu_list_elements`、`visu_create_page_export`，工具总数 129；`tsc`、46 项单测、`npm run build`、stdio smoke 均通过；生成样例 `C:\新建文件夹\mf_test_ws\Visu_Demo.export` 通过 XML 良构校验（尚未做真机 import_native 验证）。
- 2026-12-29：补齐 rectangle / line / image-switcher 模板与目录（上游常用控件 9 类齐平）；生成器支持形状/圆角/边框/旋转/tooltip/报警色/colorVar、line 绝对端点换算、image-switcher、inputActions（含 change_screen 等 5 种）、`transparent`、button tapVar 清 toggle；修复 Flat style 颜色覆盖（标量 uint + 字体 `unlinkFontColor` + button/line 额外成员 2341735680/438423234）。新增 `visu_create_pages_export` 批量多页面工具，工具总数 132，tests 51 通过。已在 `MachineTemplate.mtproj` 导入 5 页多页面 Apple HIG HMI（Visualization/Visu_Axis/Visu_Cylinder/Visu_Sequence/Visu_Alarms）替换旧页，编译 0 错误 0 警告并逐页截图确认；踩坑同步写入 `src/pitfalls.ts`（10~15 条）。复杂元件（Table/AlarmTable/Trend/多语言）仍缺原生模板，待后续拆解。
- 2026-12-29（第二轮，修复侧边栏无点击事件与按钮运行时不生效）：根因有三处并已修复——① `@@CONFIGURED_COMPLEX_INPUTS@@` 之前输出空串，button 的 `tapVar/toggleVar` 只写旧成员 `1647042231`，运行时不会响应；现按上游格式生成 `ConfiguredComplexInputs` 数组（`Visu_TapInput` / `Visu_ToggleInput`，成员 `1186196937` / `2164770859`）。② 侧边栏原设计 rectangle+覆盖 label，label 挡住点击且属性面板无事件；5 页导航全部改为原生 button 单元件并挂 `inputActions: change_screen`，`button.json` 增加 `h_align/v_align` 参数。③ button 的 `2341735680` 是 Element-Control-Color 实际底色，之前误写成 frame 导致白底导航按钮变主题灰；现跟 `fill` 写入，`438423234` 跟 `alarmFill`。重新生成并替换 5 页（67/61/61/70/66 元件），编译 0 错误 0 警告；保存后的 `.mtproj` 中验证总览 8 个导航 button 均有 `OnMouseClick→目标页`，轴/气缸/序列/报警页控制按钮分别有 5/3/3/1 个 `Visu_TapInput`。tests 52 通过、build 成功；仿真模式恢复 OFF、设备已注销。

## 八、当前实现（已落地）

- `src/visu/generator.ts`：`buildVisuExport(pageSpec)` 生成完整 `<ExportFile>` 原生导出文本（含 `MetaObject` + `Object` 的 Visualization 页面、`VisualElemList`、元件列表、ID 计数、背景色、尺寸、外导包装）。几何越界/非法颜色会报错；XML 特殊字符自动转义；颜色支持 `#RRGGBB` / `#AARRGGBB` / `0x...` / 整数。
- `src/visu/templates/`：7 个原生模板（来自 cds-text-sync）；`src/visu/catalog/`：6 个元件目录 JSON（类名 + 参数 member_id + 默认色）。
- `src/visu-tools.ts`：注册 `visu_list_elements`、`visu_create_page_export` 两个工具；生成的文件可直接用现有 `import_native`（`parentObjectPath` 指向 Application）导入。
- 模板兼容性说明：生成的根对象已置 `IsRoot=True`，背景色按 MetaFacture 原生样例会写成 `BackgroundColor int` 有符号值；模板中的 `AllElementsHaveDynamicVisibility` 字段保留（MetaFacture 4.2 空页面无此字段，真机导入时需验证是否被忽略）。
- 已支持的元件参数：
  - label：`text` / `textId` / 字体 / 颜色 / 对齐
  - button：`text` / `textId` / `tapVar`（点击变量）
  - lamp：`var`（状态变量）/ `styleRole`（默认 `Element-Lamp-Lamp1-Green`）
  - textfield：`text` / `textId` / `textVar`（变量值显示）
  - combobox：`var`（选中值）/ `items`
  - alarm-banner：基础报警横幅元件（无参数占位）
- 单测：`tests/visu.test.ts`（7 项：类型列表、空页面、6 类元件、XML 转义、几何校验、颜色解析、escape）。

## 九、剩余工作 / 风险

1. **真机验证缺失**：当前无 UAC 授权，未运行 MetaFacture ScriptEngine 的 `import_native`；需验证 `Visu_Demo.export` 能否被 3.5.18.88 接受（重点看 `AllElementsHaveDynamicVisibility`、模板缺少 `GeneratedLMMDescriptions`/`TextDocument`/`VisuSizeManager` 是否兼容、`Path`/`ParentGuid` 填写、`IsStartVisu` 默认 False 是否生效）。
2. **复杂元件缺口**：表格、报警表格、趋势（VisuFbElemTable / VisuFbElemAlarmTable / VisuFbElemTrend）还没有原生元素模板与参数成员表；多语言目前只支持 `textId` 静态文本绑定（还没有 TextList 文本列表创建/写入）；报警配置对象（Alarm Configuration）、趋势录制对象（Trend Recording）未拆解。下一步可从 MetaFacture `Visual Elements\profiles\CODESYS Visualization 4.2.0.0\<Type>\description` 二进制解析成员表，或开源/手工样本补齐模板后按同样机制接入。
3. 可直接克隆空页面的 `.mtproj` 归档注入方案（脚本无 Visu 创建 API 时的备选）尚未实现；目前走 `.export` + `import_native` 路线。

---

## 十、全量工具箱控件补齐（2026-12-30）

### 10.1 采集方法

MetaFacture 4.2 Visual Elements Profile 的二进制描述离线不可直接解析，`VisualElems.plugin.dll` 也无法可靠导出完整成员 schema。最终采用“GUI 点选采集 + 原生 XML 提取”：

1. 新建干净 Visu 临时页（`Visu_Samples` / `Visu_Samples3` / `Visu_Samples4`）；
2. 在右侧「可视化工具箱」点击控件项 → PowerShell 等待约 300ms → 点击画布放置位置（**不要无延时连续拖拽**，旧 Drag-Reset 会将控件堆叠并污染几何）；
3. 放置 `Trend` / `ControlPanel` 时弹出配置模态框，用 `cancel_dialog.py` 取消；取消后右侧面板会切回「属性」，需用 `select_toolbox_tab.py` 重新选中「可视化工具箱」；
4. Special Controls 列表末尾 3 项先滚动工具箱（`scroll_toolbox_to.py pct=100`）；左树用 UIA `ScrollPattern.SetScrollPercent(-1,100)` 滚到底；
5. 保存 `.mtproj` 快照：`mf_test_ws\samples_common_final.mtproj`（Common 15 样本）、`samples_special_final.mtproj`（Switches/特殊/日期时间 25 样本）、`samples_alarm_measure_final.mtproj`（Alarm/Measurement 8 样本）。

### 10.2 模板生成与清理

- `extract_templates.py` 取 `MT.ZIP` 后 6 字节解析 ZIP，ElementTree 读取 `.object` 中 `VisualElementList` 的子节点。
- `build_templates.py` deepcopy 后把几何成员 Id `1649127785/357335551/2422045748/2134141914/550940142/1473355128` 替换为 `@@X@@/@@Y@@/@@WIDTH@@/@@HEIGHT@@/@@CENTER_X@@/@@CENTER_Y@@`，包装字段替换为 `@@IDENTIFIER@@/@@IDENTIFICATION_GUID@@/@@OWNING_GUID@@/@@VISUAL_ELEMENT_ID@@`。
- 清空 Trace 的 `PacketName` 与 Trend 成员 `2833066001` 的 `Visu_Samples3_Trend1` 引用（避免导入后残留页面引用）；40 个新模板全部只用标准几何/ID 占位符，无额外 template_params。
- 生成 40 个 `src/visu/templates/element_*.xml.tmpl` 与 40 个 `src/visu/catalog/<type>.json`；Table/ComboBoxArray 模板 ~2.54MB、AlarmTable ~0.49MB，属正常。

### 10.3 49 类能力

| 分组 | 类型 |
|---|---|
| 原有 9 类 | label, button, lamp, textfield, combobox, alarm-banner, rectangle, line, image-switcher |
| Common 新增 11 | scrollbar, slider, spin-control, invisible-input, radio-button, combobox-table, progress-bar, checkbox, tab-control, group-box, table |
| Alarm/Measurement 新增 7 | alarm-table, bar-display, meter-90, meter-180, meter-360, potentiometer-360, histogram |
| Switches 新增 6 | dip-switch, power-switch, push-switch, push-switch-led, rocker-switch, rotary-switch |
| Special 新增 11 | trace, trend, legend-displayer, native-control, browser-control, waiting-symbol-cube, waiting-symbol-flower, text-editor, xy-chart, path-3d, control-panel(VisuFbFrame) |
| Date/Time 新增 5 | date-range-selector, time-selector, calendar, analog-clock, datetime-picker |

- 生成器 `src/visu/generator.ts`：`VISU_ELEMENT_TYPE_NAMES` 扩展到 49；`VisuElementSpec.members` 支持按原生成员 Id 写值（string/number/boolean）；空 `ConfiguredComplexInputs` 节点自动注入 `tapVar/toggleVar`（`Visu_TapInput/Visu_ToggleInput`），开关家族可绑定；`setMemberValue` 修复自闭合 `<Single ... />` 无法写值问题。
- `src/visu-tools.ts`：`element.type` zod enum 49 项；新增 `members` 字段；描述同步。
- 除开关家族外，新控件默认只有几何参数；变量绑定/特殊属性通过 `members` 写原生成员 Id（如 Trend 目标记录 `members: {"2833066001": "MyTrendRecording"}`），尚未逐一映射友好别名。
- 不在工具箱的 legacy 元素（Image/Pie/Polygon/BarDisplay/Meter/Potentiometer/CamDisplayer 等）未制作模板。

### 10.4 验证与清理

- `npm run build` 成功；`npm test`：8 个文件、53 项测试全部通过（含全部 40 新类型渲染、dip-switch toggleVar、checkbox members 覆盖）。
- 生成 `Visu_AllControls2`（40 个新增控件，8 列网格，1400×800，`#F5F5F7`），`all_controls2.export` 6,428,072 字节；`import_native` 导入 `MachineTemplate.mtproj` 成功。
- 导入后页 `.object` 6,542,175 字节、40 个 `VisualElementIdentifier`，`@@` / `Visu_Samples` / `Trend1` / `Trace1` 计数均为 0；含两个 AllControls 测试页时编译 **0 错误 0 警告**。
- 清理 `Visu_Samples`、`Visu_Samples2`、`Visu_Samples3`、`Visu_Samples4`、`Visu_AllControls`、`Visu_AllControls2`、`Visu_Samples3_Trend1` 后再次编译，仍 **0 错误 0 警告**；工程约 7.32MB，只保留 5 个正式 HMI 页面（Visualization / Visu_Axis / Visu_Cylinder / Visu_Sequence / Visu_Alarms）。
- 文档：`README.md` 更新为 132 个工具（原生 53 + 上游 75 + Visu 4）、53 项测试与 49 类说明；`src/pitfalls.ts` 扩至 1–20 条，记录点击采集法、模态取消、模板引用清理、自闭合 Single、导入超时后台完成、49 类与 `members`。

### 10.5 变更记录补充

- 2026-12-30：采集 47/47 工具箱控件，生成 40 个新模板与 catalog，生成器扩展到 49 类型 + `members`；`npm test` 53 项通过；`Visu_AllControls2` 导入并编译 0 错误 0 警告，导入对象无占位符/旧引用；清理测试页后再次编译 0 错误 0 警告；README、进度文档、`src/pitfalls.ts`（1–20 条）已同步。

### 10.6 产线数字孪生 HMI：100 个真实 FB 实例 + 17 页

- **PLC 侧（模板 FB + 实例数组）**：删除演示结构体 `ST_PlantAxis` / `ST_PlantCylinder`；`GVL_Plant` 改为 `aAxis : ARRAY[1..100] OF FB_AxisCtrl;`、`aCylinder : ARRAY[1..100] OF FB_CylinderCtrl;`、`aSensor : ARRAY[1..100] OF ST_PlantSensor;`、`aIO : ARRAY[1..200] OF ST_PlantIO;`。`PRG_PlantDemo` 在 FOR 循环中逐个赋值 `lrCycleTime := 0.004;` 并调用 `GVL_Plant.aAxis[i]();` / `GVL_Plant.aCylinder[i]();`，初始化每个轴的使能/目标位置/目标速度/软限位，并产生一次性气缸伸出演示脉冲；传感器/IO 保持演示数据刷新。
- **HMI 侧**：`make_plant_hmi_args.cjs` 生成 17 页（`Visualization` 总览 + `Visu_AxisBank_1..4` + `Visu_CylinderBank_1..4` + `Visu_SensorBank_1..4` + `Visu_IOBank_1..4`），仍为 1440×900 Apple HIG 浅色 + 228px 侧边栏 + 5×5 卡片网格。
  - 轴卡（220×136，478 元件/页）：4 个 9px 状态灯（bEnabled 绿 / bHomed 青 / bBusy 蓝 / bError 红）、`sStateText` 状态文本、`lrActPos` 实际位置、`lrActVel` 实际速度、5 个操作按钮（EN toggleVar bEnable；HOME/MOVE/STOP/RST tapVar bHome/bMoveAbs/bStop/bReset），位置提示带每轴目标值。
  - 气缸卡（220×136，353 元件/页）：4 状态灯（bExtendDone 绿 / bRetractDone 蓝 / bBusy 青 / bError 红）、`sStateText` 状态文本、3 个点动按钮（伸出 bExtendCmd / 缩回 bRetractCmd / 复位 bReset）。
  - 灯熄灭默认仍为 `#C7C7CC` 灰色，通过 `alarmFill/alarmFrame/colorVar` 点亮。
- **导出与导入**：改生成器后必须先运行 `visu_create_pages_export @args_plant_pages.json` 重新生成 `.export`（只运行 make 脚本不会生成 export）；确认 `plant_axes_1.export` 含 `bHomed`/`bMoveAbs`/`sStateText`、`plant_cylinders_1.export` 含 `sStateText`/`bReset` 后，删除旧 9 页并重新导入；核验归档页面 `.object`：AxisBank 478 元件 / 含 `sStateText`、CylinderBank 353 元件 / 含 `bReset`，IOBank3/4 已补齐，共 21 个 Visu 页面（17 个产线页 + 4 个旧基础页），工程约 65.8MB。
- **验证**：`compile_project` 返回 **0 个错误、0 个警告**；在 MetaFacture 中打开 `Visu_AxisBank_2` 截图确认 5×5 富轴卡布局（4 灰灯 + 状态文本 + 位置/速度 + 5 按钮）无溢出；`npm run build` 成功，`npm test` 53 项通过。
- **文档**：`src/pitfalls.ts` 新增第 20 条（生成器只写参数不生成 export，必须重新跑 visu_create_pages_export 并核对归档对象）与第 21 条（模板 FB + 实例数组、Visu 绑定 FB 成员、不能外部写 FB VAR_OUTPUT），推荐工作流顺延第 22 条；`README.md` 同步为 1–22 条。
### 10.7 工程格式对齐「未命名2.approj」与主从站设备能力

- 2026-12-30 检查 `C:\Users\hp\Documents\未命名2.approj`：这是 MetaFacture Application Project（二进制单应用工程），不是 `.mtproj` ZIP；根设备 `Sinsegye x86_64-Linux-SM-CNC`（type 4102 / id 17d2 0001 / ver 3.5.18.40），树为 `Device → Plc Logic → Application → Library Manager / PLC_PRG / Task Configuration → MainTask`，另有 `SoftMotion General Axis Pool`。
- `projects.create(path)` 总是写 `.project`；`.approj` 需先在临时 `.project` 上建好设备/程序/任务，再 `project.save_as(目标.approj)`。MCP `create_project` 已支持路径以 `.approj` 结尾时自动走该流程，并把默认设备改为 `Sinsegye x86_64-Linux-SM-CNC`（server.ts + create_project.py）。
- 修复 `ensure_project_open.py` 的锁文件检测：同时检查 `<完整文件名>.~u`（如 `MachineTemplate.mtproj.~u` / `未命名2.approj.~u`）与旧 `<basename>.~u`，避免误判已打开工程。
- 设备能力：`add_device` 包装 `ScriptDeviceObject.add(name, device_id)`，主站挂 `Device`、从站挂 `Device/主站节点`；`plug_device` 仅用于设备描述声明的槽位。已验证本机仓库存在 `SINSEGYE EtherCAT Master`、`EtherCAT Master`、`Modbus TCP Master`、`SRE6091, PROFIBUS Master` 及 `SINSEGYE SRE8200...`、`Modbus TCP Slave`、`CANopen Device` 等条目；**非 primary 工程上 add() 会报 GUID 无效**，实际拓扑写入必须在活动工程中测试后才能声称编译通过。
- `src/pitfalls.ts` 新增第 22–24 条（.approj 创建/非 primary 限制、主从站添加、锁文件命名）并把推荐工作流顺延到第 25 条；README / docs 同步为 1–25 条。`npm run build` 成功，`npm test` 8 个文件 55 项全部通过。