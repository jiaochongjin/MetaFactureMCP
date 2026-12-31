# metafacture-mcp

> 当前版本：**v1.0.3.0**（发布日期：2026-12-31）。查看版本与更新记录：`node dist\bin.js --version` / `--changelog`、MCP 工具 `get_version_info` 或资源 `metafacture://version`；详细版本号规则见 [VERSIONING.md](VERSIONING.md)，更新记录见 [CHANGELOG.md](CHANGELOG.md)，全部工具见 [工具说明.md](工具说明.md)。

**MetaFacture MCP Server** —— 让支持 [MCP（Model Context Protocol）](https://modelcontextprotocol.io) 的 AI 客户端（Claude Code、Cursor、VS Code、Cherry Studio 等）通过 ScriptEngine 驱动 **中科时代 SINSEGYE MetaFacture**（基于 CODESYS V3.5 SP18 内核）的 PLC 工程。

服务常驻一个可见界面的 MetaFacture 实例，MCP 工具调用通过文件 IPC 交给实例内的 `watcher.py` 在 IDE 主线程执行，因此命令执行完后 IDE 菜单仍可正常操作，工程状态实时可见。

> 架构参考 [Codesys-MCP-Master](https://github.com/phobicdotno/Codesys-MCP-Master)（MIT），安装探测、启动器、attach 脚本和工具层均针对 MetaFacture 重写。

## 功能特性

- **自动探测安装**：从注册表卸载项、默认安装目录和 `METAFACTURE_PATH` 定位 `MetaFacture.exe`、版本号（如 `1.2.3.1-beta`）与 profile（`CODESYS V3.5 SP18 Patch 88`）。
- **常驻会话**：`launch_metafacture` 启动一次可见的 MetaFacture，之后所有工具共用同一实例；上一次会话遗留的 watcher 若仍存活会直接接管，不重复启动。
- **attach 模式**：对用户手动以管理员身份打开的 MetaFacture，自动生成接管脚本并在 `%PROGRAMDATA%\MetaFacture\Script Commands\` 注册一键工具栏命令 `MetaFacture MCP: attach`（只需重启并启用一次）；当前窗口也可在 IDE 中"工具 → 脚本 → 执行脚本文件..."运行脚本，之后任意 MCP 工具调用都会自动接管，断开时只卸载 watcher，不关闭 IDE。
- **headless 模式**：`--mode headless` 时每条命令启动一次 `--noUI` 的 MetaFacture 执行脚本，适合批处理/CI 场景。
- **141 个 MCP 工具**：原生 53 个（工程新建/打开/保存/关闭、编译与编译消息、`compile_with_auto_libs` 编译并自动补库、POU/DUT/GVL/方法/属性/文件夹、删除重命名移动、引用查找与符号重命名、任务与库、设备连接/仿真/下载/启停、变量读写/强制/监控、PLCopen XML 导入导出）+ 从上游 `Codesys-MCP-Master` 移植的 75 个（工程归档与比较、原生导出导入、按行读写代码、构建属性、PLC 设置、设备参数与 IO 映射、任务配置、库引用/缺失库下载、接口/动作/持久变量、用户管理、文本列表/图池/外部文件、网络扫描、符号配置、在线读运行版本等）+ Visu 原生与高级工具 13 个（设计指南、元件清单、单页/多页导出、布局校验、SVG 预览、Frame 模板捕获、增量批量同步、标准示例库、Unicode 字符串选项、运行时回归、桌面截图/点击等）。上游 7 个依赖 SSH、git 发布流水线或多安装 TUI 选择的工具暂未移植，详见下文。
- **Visu 全量原生控件（50 类）**：覆盖 MetaFacture 4.2「可视化工具箱」全部控件，含 Common Controls 11、Alarm/Measurement 7、Lamps/Switches/Bitmaps 6、Special Controls 11、Date/Time 5，加上 label/button/lamp/textfield/combobox/alarm-banner/rectangle/line/image-switcher 与原生 **frame（VisuFbFrame + 接口模板）**，共 50 种 `element.type`。支持多页面批量导出、`inputActions`（含 `change_screen` 切页与 `write_variable` 全部 14 个字段）、按钮/开关的 `tapVar`/`toggleVar`（自动写 `ConfiguredComplexInputs`）、Apple HIG 浅色配色与 `members` 原生成员覆盖；模板与踩坑记录见 `src/visu/` 与 `metafacture://pitfalls` 资源（1–41 条）。
- **高级 Visu 能力（六项成熟度升级）**：
  - **原生 Frame + 接口模板**：`visu_capture_frame_template` 抓取现有 VisuFbFrame 为 `.xml.tmpl`/`.json`；`type:"frame"` + `frameTemplate` + `params` + `frameScreen` 渲染接口参数（内置 `VisuElem3DPath.ControlPanel` 模板）。
  - **完整输入动作字段**：`write_variable` 的 variable/input_type/min/max/dialog_title/password/use_text_output_variable/text_output_initialized/other_var_conversion/format/dialog_position/dialog_x/dialog_y/input_type_legacy 全部提供友好名映射（`dialog_title` 是变量表达式，留空或填 STRING/WSTRING 变量路径，不填普通标题文本）。
  - **视觉自动校验**：`visu_check_layout` 检查越界、重叠、小触摸目标、间距、对比度、文本溢出；`autoFix` 自动修正叶控件重叠；`visu_preview_svg` 离线渲染 SVG 预览。
  - **增量批量同步**：`visu_sync_pages` 按内容哈希跳过未变更页，变更页通过一次 `visu_batch_apply` 脚本自动删除同名旧对象+导入+一次保存，并可选连续编译（无需人工确认“对象已存在”对话框）；修改少量页面时免除其余页面的重复导入。
  - **编译缓存与耗时拆分**：`visu_sync_pages` 的 `compile:true` 带缓存指纹（页面状态哈希 + 工程文件 mtime/size），无变更且工程文件未修改时复用上次成功的编译结果（`compile.cached=true`），不再启动全量编译；返回 `timings.generateMs/batchMs/compileMs/totalMs` 与 `compileCache`，支持 `compile:false` 快速迭代、最后统一编译。
  - **自动化运行时回归**：`visu_runtime_regression` 一次在线会话执行 start/write/wait/assert/read/stop 步骤；支持 `cases` 按页面分组并配合 `onlyChangedPages:true` 读取同步 manifest，只执行覆盖“已导入但 `verifiedHash` 不等于当前 hash”的变更页面的用例，成功后写回 `verifiedHash/verifiedAt`，后续无变更页面直接跳过不连接设备；`desktop_screenshot` / `desktop_click` 完成真实运行窗口截图与按钮点击留证。
  - **文档/示例/测试体系**：`docs/guide.md` 新手指南、`docs/testing.md` 自动化验证、`docs/examples.md` 标准示例；`visu_examples` 内置 overview/axis/frame/alarm 四套标准页面；`npm test` 覆盖布局、Frame 捕获、完整输入动作、预览与协议注册。
- **优雅关闭**：关闭前检查未保存工程，按 `unsavedChanges`（`save` / `discard` / `keep-open` / `ask`）处理。
- **权限预检**：MetaFacture.exe 清单要求管理员权限，未提升权限时返回带解决步骤的明确提示，而不是模棱两可的启动失败。
- **内置资源**：`metafacture://st-style-guide`（ST 代码风格指南）与 `metafacture://user-guide`（工具使用流程），引导 AI 写出符合规范的代码。
- **结构化日志**：全部输出到 stderr（stdout 留给 MCP 协议），`--verbose` / `--debug` 可调级别。

## 环境要求

- Windows（MetaFacture 仅 Windows）
- Node.js >= 18
- 已安装 MetaFacture（默认 `C:\SINSEGYE Automation\MetaFacture`）
- 使用 `launch_metafacture` / `headless` 时，MCP 客户端需以**管理员身份**运行（或改用 `attach_metafacture` 接管手动以管理员身份打开的 MetaFacture）

## 安装与构建

```powershell
cd metafacture-mcp
npm install
npm run build      # tsc 编译到 dist/，并同步 src/scripts 与 Visu 模板/目录到 dist/
npm test           # vitest 单元测试（70 项，9 个测试文件）
```

## 配置到 MCP 客户端

```powershell
node dist\bin.js --print-config
```

会输出可直接粘贴到 MCP 客户端配置里的 JSON，例如：

```json
{
  "mcpServers": {
    "metafacture": {
      "command": "node",
      "args": [
        "C:\\新建文件夹\\metafacture-mcp\\dist\\bin.js",
        "--metafacture-path",
        "C:\\SINSEGYE Automation\\MetaFacture\\CODESYS\\Common\\MetaFacture.exe",
        "--metafacture-profile",
        "CODESYS V3.5 SP18 Patch 88",
        "--workspace",
        "C:\\新建文件夹\\metafacture-mcp"
      ],
      "env": {}
    }
  }
}
```

> `--workspace` 是工程相对路径的基准目录，按需改成自己的工程目录。需要自动启动 MetaFacture 时，以管理员身份启动 MCP 客户端。

## 命令行参数

| 参数 | 说明 |
|---|---|
| `--metafacture-path <path>` | `MetaFacture.exe`、其所在目录或安装根目录（默认自动探测；也可用环境变量 `METAFACTURE_PATH`） |
| `--metafacture-profile <name>` | 传给 `--profile=` 的 profile 名（也可用 `METAFACTURE_PROFILE`；默认取安装目录下最新的 `*.profile.xml`） |
| `--workspace <dir>` | 工程相对路径基准目录（也可用 `METAFACTURE_WORKSPACE`；默认当前目录） |
| `--mode <persistent\|headless>` | 运行模式（也可用 `METAFACTURE_MODE`；默认 `persistent`） |
| `--timeout <seconds>` | 单条命令默认超时，默认 `180` |
| `--no-auto-launch` | 不在首次工具调用时自动启动 MetaFacture |
| `--no-keep-alive` | MCP 服务退出时尝试关闭 MetaFacture（有未保存工程则保留） |
| `--detect` | 只探测本机 MetaFacture 安装并打印结果 |
| `--print-config` | 打印可粘贴到 MCP 客户端的 JSON 配置 |
| `--verbose` / `--debug` | 日志级别（info / debug，默认 warn） |
| `--version` / `--help` | 版本号与帮助 |

## 运行模式与连接方式

### persistent（默认）

- **launch**：首次需要 IDE 的工具调用会自动 `launch_metafacture`（也可显式调用）。启动 `MetaFacture.exe --profile="..." --runscript="<会话目录>\watcher.py"`，等 `ready.signal` 出现后即就绪。
- **adopt（自动接管）**：每次 `launch` 前以及任意工具调用前（即使 `--no-auto-launch`）先扫描 `%TEMP%\metafacture-mcp\` 下进程仍存活、watcher 可应答（`MCP_PONG`）的会话，直接接管，不再启动新实例；`get_metafacture_status` 也会先接管再返回真实状态。属于其他存活 MCP 服务或已收到 `terminate.signal` 的会话不会碰。
- **attach**：`attach_metafacture` 生成 `%LOCALAPPDATA%\MetaFacture-MCP\attach-metafacture-mcp.py`，同时写入 `%PROGRAMDATA%\MetaFacture\Script Commands\config.json`（保留其他命令，最多 16 条，含 `metafacture-mcp-attach.ico` 与相对路径 launcher）。当前已打开的窗口可在 IDE 中"工具 → 脚本 → 执行脚本文件..."运行脚本；重启 MetaFacture 并在"工具 → 自定义"启用一次工具栏命令后，每次手动打开点一下 `MetaFacture MCP: attach` 图标即可。脚本在 IDE 内建 watcher 后立即返回，之后直接调用任意工具（或 `attach_metafacture(waitSeconds)`）自动接管。`shutdown_metafacture` 对 attach 会话只卸载 watcher、写 `terminate.signal` 并删除会话目录，**不杀进程**。
- **shutdown**：非 attach 会话默认检查未保存工程；有未保存且 `unsavedChanges` 为 `ask` 时返回 `DecisionNeededError` 提示，按 `save` / `discard` / `keep-open` 处理后关闭。

### headless

`--mode headless`：每条命令临时写脚本并启动一次 `MetaFacture.exe --profile="..." --noUI --runscript="<temp>.py"`，以 `SCRIPT_SUCCESS` / `SCRIPT_ERROR` 标记判断结果。适合无人值守批处理；同样需要管理员权限。此模式下 `launch_metafacture` / `shutdown_metafacture` 不可用，`attach_metafacture` 返回不支持。

## 内置工具（141 个）

### 原生工具（53 个，`src/server.ts`）

| 分类 | 工具 |
|---|---|
| 连接与生命周期（4） | `get_metafacture_status` `launch_metafacture` `shutdown_metafacture` `attach_metafacture` |
| 工程管理（8） | `create_project` `open_project` `save_project` `save_project_as` `close_project` `get_project_info` `get_project_structure` `clean_all` |
| 编译与导入导出（5） | `compile_project` `compile_with_auto_libs` `get_compile_messages` `export_plcopen_xml` `import_plcopen_xml` |
| 对象与代码（14） | `get_pou_code` `get_all_pou_code` `create_pou` `set_pou_code` `create_dut` `create_gvl` `create_method` `create_property` `create_folder` `delete_object` `rename_object` `move_object` `find_references` `rename_symbol` |
| 应用、任务与库（6） | `list_applications` `list_tasks` `create_task` `add_pou_to_task` `list_libraries` `add_library` |
| 设备与在线（8） | `list_device_repository` `set_simulation_mode` `connect_to_device` `disconnect_from_device` `download_to_device` `start_stop_application` `get_application_state` `reset_application` |
| 变量与监控（8） | `read_variable` `read_variables` `write_variable` `write_variables` `force_variables` `unforce_variables` `list_forced_variables` `monitor_variables` |

> 兼容上游命名：`get_codesys_status` / `launch_codesys` / `shutdown_codesys` / `attach_codesys` / `list_project_libraries` 分别对应上面的 `get_metafacture_status` / `launch_metafacture` / `shutdown_metafacture` / `attach_metafacture` / `list_libraries`。

### Visu 原生与高级工具（13 个，`src/visu-tools.ts` + `src/server.ts`）

| 工具 | 说明 |
|---|---|
| `visu_list_elements` | 列出 50 类原生元件（含 `frame`）、可绑定参数、`members` 用法与导航配方 |
| `visu_design_guide` | 返回 Apple HIG 浅色风格设计规范（页面底色、卡片、侧边栏、状态色等） |
| `visu_create_page_export` | 生成单个 Visu 页面 `.export`，支持 `autoFix`/`strict` 布局校验、Frame 与完整输入动作 |
| `visu_create_pages_export` | 一次生成多页 `.export`（每页独立 GUID） |
| `visu_check_layout` | 离线视觉校验：越界、重叠、触摸目标、间距、对比度、文本溢出；`autoFix` 自动修复 |
| `visu_preview_svg` | 把页面规格离线渲染为 SVG 预览 |
| `visu_capture_frame_template` | 从现有 `.export`/object XML 抓取原生 VisuFbFrame 生成模板 + 参数 catalog |
| `visu_sync_pages` | 多页增量同步：哈希缓存跳过未变更页，一次脚本批量删除+导入+保存，可选编译；带编译缓存、耗时拆分与待验证页面清单 |
| `visu_examples` | 标准示例库：overview / axis / frame / alarm |
| `visu_unicode_strings` | 读取/开启/关闭工程“字符串使用 UTF-8 编码（Unicode 字符串）”选项，并同步维护 Application 编译器定义 `VISU_USEWSTRING` |
| `visu_runtime_regression` | 一次在线会话执行 start/write/wait/assert/read/stop 运行时回归；支持 cases 按页面分组，onlyChangedPages 只回归变更页面并回写 verifiedHash |
| `desktop_screenshot` | 截取主屏幕 PNG（回归留证） |
| `desktop_click` | 主屏幕坐标左键单击/双击（点击真实 Visu 运行窗口按钮） |

**控件覆盖**：`label` `button` `lamp` `textfield` `combobox` `alarm-banner` `rectangle` `line` `image-switcher` `frame` + 工具箱控件 `scrollbar` `slider` `spin-control` `invisible-input` `radio-button` `combobox-table` `progress-bar` `checkbox` `tab-control` `group-box` `table` `alarm-table` `bar-display` `meter-90` `meter-180` `meter-360` `potentiometer-360` `histogram` `dip-switch` `power-switch` `push-switch` `push-switch-led` `rocker-switch` `rotary-switch` `trace` `trend` `legend-displayer` `native-control` `browser-control` `waiting-symbol-cube` `waiting-symbol-flower` `text-editor` `xy-chart` `path-3d` `control-panel` `date-range-selector` `time-selector` `calendar` `analog-clock` `datetime-picker`。

**用法要点**：新控件默认只给几何参数；变量绑定或特定属性用 `members`（键为原生成员 Id，值为字符串/数字/布尔），例如 Trend 目标记录 `members: { "2833066001": "MyTrendRecording" }`；开关家族支持 `toggleVar` / `tapVar` 并自动注入 `ConfiguredComplexInputs`；`write_variable` 的 14 个字段均可用友好名填写；Frame 用 `frameTemplate`/`frameScreen`/`params` 渲染接口参数。详见 `docs/guide.md`、`docs/testing.md`、`docs/examples.md` 与 `metafacture://pitfalls`（1–36 条）。

### 上游移植工具（75 个，`src/upstream-tools.ts`）

由 `tools\upstream-port\gen.cjs`（配合 `compat-header.ts`）从上游 `Codesys-MCP-Master v0.19.0` 的 `src/server.ts` 自动转换注册（`s.tool` → `addTool`，参数、描述与 Python 模板保持上游原文），兼容层只替换路径解析、Python 字面量、结果格式化等本仓库差异点：

- **工程与互操作（14）**：`save_project_archive` `save_as_compiled_library` `export_native` `import_native` `set_project_info` `get_compiler_version` `set_compiler_version_to_newest` `set_active_application` `compare_projects` `open_project_archive` `application_build` `check_online_change` `get_signature_crc` `set_exclude_from_build`
- **代码、文本、构建与任务（9）**：`get_text_lines` `edit_text_lines` `get_build_properties` `set_build_properties` `create_interface` `create_action` `create_persistent_vars` `remove_pou_from_task` `configure_task`
- **设备、参数与 IO（16）**：`add_device` `update_device_type` `plug_device` `unplug_device` `list_device_parameters` `get_device_parameter` `set_device_parameter` `set_device_state` `get_device_identification` `get_plc_settings` `set_plc_settings` `export_io_mappings_csv` `import_io_mappings_csv` `install_device_description` `find_device_description` `remove_device_description`
- **库与符号配置（14）**：`download_missing_libraries` `get_library_reference` `set_library_reference` `remove_library` `find_symbol_config` `list_all_signatures` `list_all_datatypes` `list_configured_symbols` `get_symbol_config_settings` `create_symbol_config` `set_symbol_config_settings` `set_symbol_access` `set_signature_access_bulk` `export_symbol_xsd`
- **PLC 文件、源码与启动应用（6）**：`plc_file_list` `plc_file_transfer` `plc_file_delete` `source_download` `source_upload` `create_boot_application`
- **用户、文本与资源（9）**：`list_project_users` `add_project_user` `remove_project_user` `create_text_list` `import_text_list_file` `create_image_pool` `add_external_file` `grant_object_access` `add_device_user`
- **网络、版本与通信（7）**：`scan_network_devices` `verify_device_reachable` `rebind_device_to_scan_result` `read_running_version_online` `set_nvl_sender` `create_nvl_receiver` `create_redundancy_config`

**未移植的 7 个上游工具**（及原因）：

| 工具 | 原因 |
|---|---|
| `launch_codesys_with_project` | 依赖上游多安装选择与启动器（`CodesysLauncher` / `resolveRuntime`），MetaFacture 已有 `launch_metafacture` |
| `get_user_selection` | 上游 phobiCS-tui 专用选择会话，MetaFacture 无对应流程 |
| `bump_project_version` / `release_project_version` / `mirror_export` | 依赖 git 仓库、tag、CHANGELOG 与镜像生成的发布流水线，本机无 git 命令 |
| `read_running_version_ssh` / `restart_runtime_ssh` | 依赖 `ssh2` 依赖包与 Linux 运行时 SSH 服务，当前环境无法安装 npm 包 |

工具详细参数见 MCP `tools/list` 返回的描述；建议 AI 在写 ST 代码前先读 `metafacture://st-style-guide`。

## 内置资源

| URI | 内容 |
|---|---|
| `metafacture://st-style-guide` | ST 代码风格指南：中文注释、匈牙利命名法、声明与实现规范等 |
| `metafacture://user-guide` | 使用指南：连接方式、推荐流程、路径约定、注意事项 |
| `metafacture://pitfalls` | 踩坑与避坑指南（1–36 条）：工程格式、`.approj` 与设备添加、按钮/颜色/切页、全量控件模板采集、`members` 用法、生成器与 export 不同步、FB 实例数组绑定、Unicode 字符串、原生 Frame、布局校验、增量同步、运行时回归等 |

## 推荐使用流程

1. `get_metafacture_status` —— 查看安装、profile、会话状态、是否已连接。
2. `create_project`（或 `open_project`）打开工程。
3. `create_dut` / `create_gvl` / `create_pou` / `create_method` / `create_property` 建对象，并在 `declarationCode` / `implementationCode` 中直接写入完整 ST 代码。
4. `compile_project` 编译；根据返回的错误/警告修改，`get_compile_messages` 查看最近一次编译信息。
5. 无硬件调试：`set_simulation_mode` 打开仿真 → `connect_to_device` → `download_to_device` → `start_stop_application('start')`。
6. `get_application_state` / `read_variable(s)` / `write_variable(s)` / `monitor_variables` / `force_variables` 在线调试。
7. `save_project` 保存；`shutdown_metafacture` 关闭（会检查未保存工程）。

**路径约定**：`projectFilePath` 可传相对路径（相对 `--workspace`）或绝对路径；POU 路径形如 `Application/PLC_PRG`、`Application/FB_Motor`；多设备工程可用 `applicationPath` 指定应用（见 `list_applications`）。

**工程格式**：`create_project` 的目标路径以 `.approj` 结尾时，创建与 `文档\未命名2.approj` 一致的 MetaFacture Application Project（默认设备 `Sinsegye x86_64-Linux-SM-CNC`；结构为 `Device → Plc Logic → Application → Library Manager / PLC_PRG / Task Configuration → MainTask`）。主站/从站用 `add_device(parentPath=..., deviceName=..., targetDeviceName=...)` 添加：主站挂在 `Device` 下，从站挂在主站节点下；只有带固定槽位的模块才用 `plug_device`。不要向非 primary 工程添加设备（会报 GUID 无效）。

**自动保存**：修改类工具（`create_*` / `set_pou_code` / `delete_object` / `rename_object` / `move_object` / `create_task` / `add_pou_to_task` / `add_library` / `import_plcopen_xml` / `set_simulation_mode`）成功后自行保存工程。

## 常见问题

- **提示"MetaFacture.exe 要求管理员权限"**：以管理员身份重启 MCP 客户端后再调用 `launch_metafacture`；或手动以管理员身份启动 MetaFacture，用 `attach_metafacture` 接管。
- **一直卡在"启动中"**：查看 stderr 日志（`--debug`）；或检查会话目录 `%TEMP%\metafacture-mcp\<sessionId>\watcher_error.txt` 是否有 `FATAL` 信息。
- **一个工程只能被一个实例打开**：若已有无法接管的 MetaFacture 打开着目标工程，先关闭它或 attach 到它。
- **`shutdown_metafacture` 要求选择 `unsavedChanges`**：按需传 `save` / `discard` / `keep-open`。
- **编译有 error**：`compile_project` 返回 `isError=true` 并在正文列出编译消息；warning 不影响返回。

## 目录结构

```
metafacture-mcp/
├─ src/
│  ├─ bin.ts              CLI 入口（参数解析、安装探测、--detect / --print-config）
│  ├─ detect.ts           MetaFacture 安装探测（注册表 / 目录 / profile / 版本）
│  ├─ launcher.ts         常驻会话：launch / adopt / attach / shutdown / 健康监控
│  ├─ attach.ts           attach 接管脚本生成（基于 watcher.py 模板）
│  ├─ attach-command.ts   向 MetaFacture Script Commands 注册一键接管工具栏命令
│  ├─ headless.ts         --noUI 单次执行器
│  ├─ ipc.ts              文件 IPC 客户端（commands/ → results/，串行互斥、进度续期）
│  ├─ script-manager.ts   Python 脚本模板加载与 {PARAM} 插值
│  ├─ server.ts           MCP Server：原生与高级工具注册，并调用 upstream-tools.ts / visu-tools.ts
│  ├─ upstream-tools.ts   上游 Codesys-MCP-Master 移植的 75 个工具（自动生成 + 兼容层）
│  ├─ st-style.ts         内置文本资源（ST 风格指南 / 使用指南）
│  ├─ logger.ts           结构化日志（写 stderr）
│  ├─ types.ts            共享类型
│  ├─ visu-tools.ts       Visu 原生/高级工具注册（含 sync_pages / layout / frame / examples）
│  ├─ visu/               generator、frame、layout、preview、examples、templates、catalog
│  ├─ scripts/            Python 脚本模板（watcher.py、compile_project.py、visu_batch_apply.py、visu_runtime_regression.py 等 131 个）
├─ tests/                 vitest 单元测试（9 个文件 70 项）
│  └─ helpers/mock-watcher.ts  测试用假 watcher（模拟文件 IPC 协议）
├─ tools/
│  ├─ postbuild.cjs       构建后同步 src/scripts 与 Visu 模板/目录 → dist/
│  ├─ smoke-stdio.cjs     stdio 冒烟：握手 → tools/list → get_metafacture_status
│  ├─ e2e-run.cjs         管理员权限下的真机端到端：建工程 → 建对象 → 编译 → 保存 → 关闭
│  └─ e2e-upstream-tools.cjs  管理员权限下验证移植工具的 19 步真机端到端
├─ docs/
│  ├─ architecture.md     架构与 IPC 协议说明
│  ├─ guide.md            新手指南（推荐工作流、Frame、输入动作、效率、排障）
│  ├─ testing.md          自动化验证指南（离线/批量/在线回归/截图点击）
│  ├─ examples.md         标准示例库说明
│  └─ visu-native-format-progress.md  原生控件格式进展
├─ dist/                  构建产物（tsc 输出 + scripts/）
└─ package.json
```

## 开发与测试

```powershell
npm run typecheck               # tsc --noEmit
npm test                        # vitest --run（70 项）
npm run build                   # 编译 + 同步脚本模板
node tools\smoke-stdio.cjs      # 不需管理员权限的 stdio 冒烟测试
node dist\bin.js --detect       # 查看本机 MetaFacture 探测结果

# 真机端到端（需管理员权限，会启动并最终关闭一个可见的 MetaFacture）
node tools\e2e-run.cjs C:\新建文件夹\mf_test_ws
node tools\e2e-upstream-tools.cjs C:\新建文件夹\mf_test_ws   # 验证移植的 75 个工具（19 步）
```

- 日志：统一走 `logger.ts` 输出到 stderr；MCP 协议占用 stdout，不能向 stdout 打印日志。
- `dist/scripts` 由 `tools/postbuild.cjs` 手动递归复制（本机 Node 22 上 `fs.cpSync` 会触发 0xC0000409 崩溃，故不使用）。

## 致谢与许可

- 架构参考：[Codesys-MCP-Master](https://github.com/phobicdotno/Codesys-MCP-Master)（MIT，phobicdotno）。
- 本项目基于 [MIT License](LICENSE) 开源。