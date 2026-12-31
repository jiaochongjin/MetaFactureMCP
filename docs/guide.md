# MetaFacture MCP 新手指南

本指南面向第一次用 `metafacture-mcp` 生成/修改 MetaFacture（CODESYS V3.5 SP18 内核）工程和 Visu 界面的工程师与 AI 客户端。工具数量与参数以 `dist` 构建后的 MCP `tools/list` 为准。

## 1. 运行前准备

1. Windows + Node.js >= 18 + 已安装 MetaFacture。
2. 推荐用管理员身份把 MCP 客户端接到可见的 MetaFacture 窗口；如果 MetaFacture 已经手动打开，使用一次工具栏 `MetaFacture MCP: attach` 或“工具 → 脚本 → 执行脚本文件”运行生成的 attach 脚本即可，无需关闭 IDE。
3. `--workspace` 指向你的工程目录；相对路径都以它为基准。
4. 每次修改工程前，先 `get_project_structure` / `list_applications` 确认当前活动工程与应用路径；在线仿真占用 Visu 对象时，先 `disconnect_from_device`。

## 2. 推荐工作流（Visu 页面）

```
visu_design_guide                 # 先读 Apple HIG 规范与色板
visu_examples action=list        # 看标准示例
visu_examples action=get name=axis
visu_check_layout autoFix=true   # 先离线检查/自动修复重叠（不访问 IDE）
visu_preview_svg outputPath=...  # 离线 SVG 预览，浏览器打开目检
visu_capture_frame_template      # 如需嵌入现有 Visu 页面，先抓取 Frame 模板
visu_sync_pages importPages=true compile=true
visu_runtime_regression          # 可选：在线运行回归
desktop_screenshot / desktop_click
```

### 2.1 页面规格要点

- 页面必须提供 `name`、`outputPath`、`parentGuid`（Application 对象的 GUID）。
- 元素坐标/宽度/高度是像素；不得越界，`visu_check_layout` 会提前报错。
- Apple 浅色 HIG 默认色：画布 `#F5F5F7`、卡片 `#FFFFFF`、边框 `#E5E5EA`、正文 `#1D1D1F`、次要文字 `#6E6E73`、强调色 `#0071E3`、成功/TRUE `#34C759`、危险 `#FF3B30`。
- 文本显示变量必须同时给 `text` 占位格式（字符串 `%s`、整数/BOOL `%d`、REAL `%.2f`）和 `textVar`；只有变量名不会显示值。
- 切换按钮 `toggleVar` 会生成 `Visu_ToggleInput` 并自动设置 ToggleColor；`fill/frame` 是 FALSE 颜色，`alarmFill/alarmFrame` 是 TRUE 颜色。
- 可编辑输入框用 `textfield` + `inputActions: [{event:'OnMouseClick', type:'write_variable', values:{input_type:'VisuDialogs.Numpad', min:'', max:''}}]`；使用对话框库需先给应用加 `VisuDialogs` 库。
- 页面导航用原生 `button` + `inputActions: [{type:'change_screen', values:{screen:'目标页面名'}}]`，不要用 rectangle 上覆盖 label 模拟按钮。

### 2.2 原生 Frame + 接口模板

1. 用 `visu_capture_frame_template` 从现有 `.export` / object XML 中抓取一个 `VisuFbFrame`，例如：

```json
{ "exportPath": "C:/proj/frames/control_panel.export", "templateName": "recipe_panel" }
```

2. 输出到 `<workspace>/.metafacture-visu/frames/recipe_panel.json` 与 `.xml.tmpl`，并列出接口参数（名称、`member_id`、类型、默认值）。
3. 在页面里使用：

```json
{
  "type": "frame",
  "x": 40, "y": 100, "width": 460, "height": 380,
  "frameTemplate": "recipe_panel",
  "frameScreen": "Visu_RecipeChild",
  "params": { "vc": "GVL.gPanel" }
}
```

4. 不写 `frameTemplate` 时使用内置 `VisuElem3DPath.ControlPanel` 模板（参数 `vc`，member id 850776853）；必须指定一个工程中真实存在的 `frameScreen`，否则运行时会找不到目标页。

### 2.3 完整输入动作字段

`write_variable` 支持以下 `values` 键：

| 键 | XML 字段 | 说明 |
|---|---|---|
| `variable` | InputBoxVariable | 目标变量；留空时写回元素自身 textVar |
| `input_type` | InputType | `Default` / `Edit` / `VisuDialogs.Numpad` / `VisuDialogs.Keypad` |
| `min` / `max` | InputBoxMin / InputBoxMax | 输入范围表达式 |
| `dialog_title` | InputBoxDialogTitle | 对话框标题变量表达式：留空或填 STRING/WSTRING 变量路径，不能填普通标题文本（编译器按变量解析） |
| `password` | Password | 密码掩码（布尔） |
| `use_text_output_variable` | UseTextOutputVariable | 是否写回元素文本输出变量（默认 true） |
| `text_output_initialized` | TextOutputVariableInitialized | 输出变量初始化标记 |
| `other_var_conversion` | OtherVarConversion | 类型转换表达式 |
| `format` | Format | 输入值格式（如 `%.2f`） |
| `dialog_position` | DialogPosition | 枚举，默认 `UseGlobalSetting` |
| `dialog_x` / `dialog_y` | DialogXPos / DialogYPos | 自定义对话框坐标 |
| `input_type_legacy` | InputType_4_9_0_0 | 旧版本兼容字段 |

其他动作：`change_screen`（`screen`, `assign_expr`, `assignment_type`）、`open_dialog`（`dialog`, `params`, `modal`, `centered`, `position_x`, `position_y`）、`toggle_variable`（`variable`）、`st_snippet`（`snippet`）。

## 3. 多页效率：增量同步

- `visu_sync_pages` 是推荐入口：按页面规格哈希缓存，未变更页完全跳过；变更页在**一次** IDE 脚本中自动删除同名旧对象 + 连续 `import_native` + 最后保存一次（无需人工处理“对象已存在”确认框）。
- 默认 manifest：`<workspace>/.metafacture-visu/sync-manifest.json`。
- 常用参数：`autoFix`、`strict`、`importPages=false`（只离线生成）、`force=true`、`removePageNames`、`compile`、`timeoutMs`。
- 修改单页规格后再次调用，通常只重建 1 页并 1 次保存；其它页面重新导入次数降为 0。
- 如果在线仿真占用对象，先 `disconnect_from_device`；批量脚本不会主动掉线。

### 3.1 快速迭代与编译缓存

- 编辑阶段用 `compile:false`：只重建/导入/保存变更页，不触发全量编译。
- 提交前传 `compile:true`：首次编译成功后，manifest 记录 `stateHash + 工程文件 mtime/size`；下次页面无变更且工程文件未修改时直接返回 `compile.cached=true`，不启动 IDE 编译。
- 响应里的 `timings` 拆分 `generateMs / batchMs / compileMs / totalMs`，`compileCache` 给出命中/未命中原因（例如“工程文件在上次编译后已被修改”会强制重编）。
- 变更页或删除页会清除旧编译缓存；工程 POU/库等任何保存导致工程文件变化也会使缓存失效。

### 3.2 只回归变更页面

`visu_runtime_regression` 支持按页面分组的 `cases`，配合 `onlyChangedPages:true` 使用：

```json
{
  "projectFilePath": "C:/.../Servo100.approj",
  "onlyChangedPages": true,
  "markVerified": true,
  "cases": [
    {
      "name": "cylinders",
      "pages": ["Visu_Cyl_01_25"],
      "steps": [{"action": "start"}, {"action": "assert", "variable": "GVL_Cylinder.gCyl[1].bEnabled", "expected": true}]
    }
  ]
}
```

- 工具读取同步 manifest，只挑出 `imported=true` 且 `verifiedHash !== hash` 的页面，只执行 `pages` 命中的用例。
- 全部步骤通过后写回 `verifiedHash/verifiedAt/lastVerifiedCase`；再次调用如果没有待验证页面，直接返回 `skipped:true`，不连接设备。
- 返回值包含 `changedPages / uncoveredPages / skippedCases / markedVerified / cases`；`uncoveredPages` 提醒你还有变更页面没有对应回归用例。

## 4. 常见错误速查

| 现象 | 原因与处理 |
|---|---|
| 编译抛 `GetGlobalTextListFilePath ... Substring` | 工程路径正斜杠 + GlobalTextListFilePath 为空；见 `metafacture://pitfalls` 第 27 条，用 `visu_unicode_strings` / 修复脚本设置 |
| textfield 不显示值 | 缺 `text` 占位格式（`%s`/`%d`/`%.2f`） |
| 点击 textfield 不弹键盘 | 缺 OnMouseClick `write_variable` 动作；并确认已引 `VisuDialogs` 库 |
| 切换按钮 0/1 同色 | 需 ToggleColor 成员 1999528970；生成器对 `toggleVar` 自动设置 |
| 界面中文截断警告 | 用 `visu_unicode_strings action=enable` 开启 UTF-8 字符串（会同步增删 Application 编译器定义 `VISU_USEWSTRING`）；若编译仍报 Unicode 设置不一致，关闭并重开工程一次 |
| `visu_sync_pages` 导入失败 | 看 `batchApply.error`；缓存保留 `imported=false`，重试只补导入 |
| Frame 编译/运行找不到页 | `frameScreen` 必须是工程中已存在的 Visu 页面名 |
| 编译报 `应该采用',' 或 ')' 代替'X'` + `ADR(!!!'ERROR'!!!)` | 检查 Visu 输入动作的 `dialog_title` 是否填了标题文本；改成空或合法变量路径 |
| 编译报 Unicode 设置不一致 | 确认 `visu_unicode_strings` 的 `UNICODE_STRINGS=Enabled` 且 `COMPILER_DEFINES` 含 `VISU_USEWSTRING`；保存后重开工程一次再编译 |
| 桌面截图/点击无效 | 先把目标 Visu 仿真窗口置前；坐标相对主屏幕；先 `desktop_screenshot` 确认 |

完整踩坑与实测记录见 `metafacture://pitfalls` 资源与 `docs/testing.md`。