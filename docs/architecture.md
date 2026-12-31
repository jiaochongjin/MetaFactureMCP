# 架构与 IPC 协议说明

## 总览

```
MCP 客户端（Claude Code / Cursor / ...）
        │  stdio（MCP JSON-RPC，stdout 仅协议、stderr 为日志）
        ▼
dist/bin.js ──► server.ts（McpServer：52 个原生 tools + upstream-tools.ts 的 75 个移植 tools + 2 个 resources）
                  │  工具处理函数：ScriptManager 取模板 → 填参数 → 拼 Python 脚本
                  ▼
              ScriptExecutor（两种实现，均为同一接口）
        ┌─────────────────────────────┬────────────────────────────┐
        ▼                             ▼                            ▼
  MetaFactureLauncher            HeadlessExecutor
  （persistent，默认）            （--mode headless，每次 --noUI）
        │  IpcClient（文件 IPC）            │  spawn + --runscript
        ▼                                 ▼
  MetaFacture.exe --profile=... --runscript=<会话目录>\watcher.py
        │  主线程 WinForms Timer（watcher.py）轮询 commands/
        ▼
  CODESYS ScriptEngine（IronPython 2.7）：执行脚本 → results/<id>.result.json
```

- **persistent**：MetaFacture 只启动一次，watcher 以主线程 WinForms Timer 常驻轮询，脚本执行完立即返回，IDE 菜单和界面保持可用；所有命令在 IDE 主线程执行，无跨线程封送。
- **headless**：每条命令临时写一个脚本文件，启动 `MetaFacture.exe --noUI --runscript=<temp>.py`，以输出中的 `SCRIPT_SUCCESS` / `SCRIPT_ERROR` 判断成败。需要管理员权限，`launch_metafacture` / `attach_metafacture` 在该模式下不可用。

## 模块职责

| 文件 | 职责 |
|---|---|
| `src/bin.ts` | CLI 入口：`--detect`、`--print-config`、参数与环境变量（`METAFACTURE_PATH` / `METAFACTURE_PROFILE` / `METAFACTURE_WORKSPACE` / `METAFACTURE_MODE`）解析，组装 `ServerConfig` 后启动 stdio 服务 |
| `src/detect.ts` | 安装探测：注册表卸载项 `MetaFacture` / `CODESYS 64 3.5.x`、默认安装目录、`ReleaseNotes.txt` 首行版本、`*.profile.xml` 列表，选出最新 profile |
| `src/launcher.ts` | `MetaFactureLauncher`：launch / adopt（`tryAdoptExistingSessions`、`adoptSessionDir`）/ shutdown / 健康监控 / `pruneSessions` / 权限预检（`whoami /groups` 查 `S-1-16-12288\|16384`）/ `findRunningMetaFacture`（CIM 查进程） |
| `src/attach.ts` | `buildAttachScript()` / `writeAttachScript()`：以 `watcher.py` 模板为底，把 `IPC_BASE_DIR` 占位行替换为运行时在 `%TEMP%\metafacture-mcp\attach-<pid>-<time>` 创建会话目录的代码；默认落盘 `%LOCALAPPDATA%\MetaFacture-MCP\attach-metafacture-mcp.py` |
| `src/ipc.ts` | `IpcClient`：写 `commands/<id>.py` + `<id>.command.json`，轮询 `results/<id>.result.json`；命令前注入进度前导（`mcp_progress` 续期、IronPython json 补丁）；异步互斥锁串行 |
| `src/headless.ts` | `HeadlessExecutor`：逐条启动 `--noUI` 实例并读取脚本输出 |
| `src/script-manager.ts` | 模板读取（`src/scripts` → 构建后 `dist/scripts`，不缓存，改脚本无需重启）、`{PARAM}` 插值、`pyLiteral` / `pyRaw` / `pyTriple` 转义、设备凭据记忆 |
| `src/server.ts` | MCP Server：工具注册（`addTool`）、`handleResult` 统一处理 IPC 结果、自动启动（`autoLaunch`）、退出时 `dispose(keepAlive)`；创建 `registerUpstreamTools(...)` 注册移植工具 |
| `src/upstream-tools.ts` | 从上游 Codesys-MCP-Master v0.19.0 的 `server.ts` 自动转换生成的 75 个工具注册（`_upstream/gen.cjs` 用 TypeScript AST 抽取 `s.tool(...)` 块并替换为 `addTool(...)`），内含兼容层：`resolvePath` / `sanitizePouPath` / `pyStringLiteral` 等 Python 字面量、`formatToolResponse` / `markerResponse` / `formatModifyingResponse`（本仓库不做 auto-mirror 与版本钉，`enforceVersionPin` 恒放行）、`createIecObject` / `plcSettingsParams` / `buildPropParams` / `devDescParams` / `libRefParams` / 保留字校验等上游 helper |
| `src/st-style.ts` | 内置资源文本：`ST_STYLE_GUIDE`、`USER_GUIDE` |
| `src/logger.ts` | 结构化日志：`launcherLog` / `ipcLog` / `serverLog` / `headlessLog`，统一写 stderr，级别 debug/info/warn/error |

## 会话目录布局

根目录：`%TEMP%\metafacture-mcp\`（测试中通过 `LauncherDeps.sessionBaseDir` 注入临时目录）。

```
%TEMP%\metafacture-mcp\
└─ <sessionId>\                  UUID（launch）或 attach-<pid>-<unix秒>（attach）
   ├─ watcher.py                 launch 时按模板生成（写入实际 IPC 路径）
   ├─ ready.signal               watcher 就绪后写入：{version, pid, ipc_dir, timestamp}
   ├─ owner.json                 写会话的 MCP 服务：{serverPid, ...}（判断是否属于其他存活的 MCP 服务）
   ├─ terminate.signal           优雅退出请求（存在即表示会话已请求终止）
   ├─ watcher_error.txt          watcher 导入 scriptengine 失败等 FATAL 信息（若有）
   ├─ commands\                  Node 写入：<requestId>.py、<requestId>.command.json
   └─ results\                   watcher 写入：<requestId>.result.json、<requestId>.progress
```

### IPC 时序

1. Node 生成 `requestId`（uuid），`atomicWrite` 脚本（含进度前导）到 `commands\<id>.py`，再原子写 `<id>.command.json`（`{requestId, scriptPath, timestamp}`）。
2. watcher 每轮取字典序最小的 `.command.json`，读取脚本、`exec` 执行，结果原子写入 `results\<id>.result.json` 并删除命令文件与脚本。
3. Node 轮询结果文件（100ms 起，退避到最大 1s）；读到后按 `deleteResultAfterRead` 清理。
4. 超时窗口随 `.progress` 文件增长而续期（`mcp_progress(stage)` 上报阶段），超时报错会带上停滞阶段名。
5. `abortWhen` 回调（如进程已退出）返回 true 时立即结束等待。

### 结果约定

```json
{ "requestId": "...", "success": true, "output": "...", "error": "", "timestamp": 1730000000.0 }
```

- `success=false` 或输出含 `SCRIPT_ERROR` 视为失败；`handleResult` 把失败转成 `isError=true` 的 MCP 返回。
- 脚本用 `###MF_xxx###` 标记输出数据段（如 `###MF_PROJECTS###[{...}]`），由 `server.ts` 解析成结构化文本。

## 接管（adopt）规则

`listSessions()` 扫描 `sessionBaseDir` 下所有含 `ready.signal` 的目录，得到 `{dir, pid, alive, attached, ownerPid, ownerAlive, terminated}`：

- `tryAdoptExistingSessions()`：候选 = `alive && !terminated && !ownerAlive && pid != null`，按目录 mtime 从新到旧逐个 `adoptSessionDir`。
- `adoptSessionDir(dir)`：先确认 `ready.signal` 的 pid 存活、无 `terminate.signal`，再向该会话发 `print("MCP_PONG")` 探测（带 `abortWhen: pid 存活`）；输出含 `MCP_PONG` 才接管，随后写 `owner.json`、置 `ready`、启动健康监控。
- `attached` 由目录名前缀 `attach-` 判定。
- `pruneSessions()`：不碰当前会话、其他存活 MCP 服务的会话、以及存活且未终止的会话；已终止会话超过 60s、从未就绪且超过 24h、进程已退出的会话可删除。

## 关闭（shutdown）规则

| 情况 | 行为 |
|---|---|
| 有未保存工程且 `unsavedChanges='ask'`（默认） | 抛 `DecisionNeededError`，提示选择 `save` / `discard` / `keep-open` |
| `save` | 先执行保存脚本，再无未保存项后关闭 |
| `keep-open` | 不关闭，保持 `ready`，返回"保持打开"提示 |
| attach 会话（任意选择） | 写 `terminate.signal`、清 watcher、删会话目录，**不杀进程**，状态回 `stopped` |
| 自启动会话 | 写 `terminate.signal`；等待 `shutdownWaitMs`（默认 6s），未退出则 `taskkill /PID` 强杀 |

`dispose(keepAlive)`：MCP 服务退出时，`keepAlive=true` 只断开并保留会话目录（下次可 adopt），`false` 时尝试优雅关闭（有未保存工程则保留）。

## 权限与权限不足时的降级

- `MetaFacture.exe` 清单为 `requireAdministrator`。启动前用 `isProcessElevated()` 预检；未提升时抛 `ElevationRequiredError`，MCP 工具把解决步骤（以管理员身份重启 MCP 客户端 / 手动打开后 attach）作为正文返回。
- spawn 阶段若出现 `ELEVATION_REQUIRED` / `EACCES` / `EPERM` 也归为权限错误。
- 未提升权限仍可使用：`get_metafacture_status`、`attach_metafacture`（生成脚本 + 轮询等待 `ready.signal`）。

## 脚本模板（`src/scripts/`，128 个）

- `watcher.py`：常驻轮询器，同时是 attach 脚本的模板（`IPC_BASE_DIR = r"{IPC_BASE_DIR}"` 占位行在 attach 时被替换）。
- 其余每个工具对应一个或多个模板（`create_pou.py`、`set_pou_code.py`、`compile_project.py`、`get_compile_messages.py`、`connect_to_device.py`、`monitor_variables.py`、`text_lines.py`、`plc_settings.py`、`build_properties.py`、`create_iec_object.py`、符号配置系列 ……），由 `ScriptManager.interpolate` 填参。其中从上游 Codesys-MCP-Master 原样复制了 70 个模板（未覆盖本仓库已有的 6 个 MetaFacture 适配版本）。
- 兼容 IronPython 2.7（MetaFacture 内置）与 CPython 3；ST 标识符校验在 `st_identifiers.py` 与 `server.ts` 两侧完成。

## 测试

- `tests/detect.test.ts`：探测逻辑（注册表/目录/版本/profile）。
- `tests/ipc.test.ts`：文件 IPC 收发、错误透传、超时、`abortWhen`、并发命令互斥、进度阶段解析。
- `tests/launcher.test.ts`：用 `tests/helpers/mock-watcher.ts`（纯 Node 模拟 watcher：写 `ready.signal`、轮询 `commands/`、写 `results/`）覆盖接管（含"属于其他存活 MCP 服务的会话不接管"）、未提升权限报错、launch 的 `ask`/`save`/`discard` 分支、attach 关闭只卸载 watcher、`pruneSessions`、attach 脚本生成；用 `spawnSleeper()` 起占位进程模拟常驻 MetaFacture。
- `tests/script-manager.test.ts`：模板插值、转义、真实模板（watcher、create_dut、create_pou）插值、设备凭据注入与记忆。
- `tests/server.test.ts`：工具注册完整性（127 个工具均有描述与合法 inputSchema）、两个资源、headless 模式状态、IEC 标识符/保留字校验。
- `tests/helper-contract.test.ts`：静态契约检查——每个工具调用的 Python 模板若引用了 helper 函数（`ensure_project_open`、`select_application` ……），该工具的 helpers 列表必须包含对应 helper，防止只在真机才暴露的 `NameError`。
- `tools/smoke-stdio.cjs`：真实进程级冒烟（不需要管理员权限），验证 `initialize` → `tools/list`(127) → `get_metafacture_status` → `resources/list`。
- `tools/e2e-run.cjs`：真机端到端（需管理员权限）。启动 MetaFacture → 新建工程 `E2E_Demo.project` → 建 `ST_Demo` / `GVL_Test` / `PRG_Test`（带 ST 代码）→ 回读代码 → 编译 → 编译消息 → 工程结构 → 应用/工程信息/任务/库 → 保存 → 关闭，报告写到 `<workspace>\e2e-report.log`。
- `tools/e2e-upstream-tools.cjs`：真机端到端（需管理员权限），验证移植工具链路：新建 `E2E_Upstream.project` → 建 POU → `get_compiler_version` → `set_project_info`/`get_project_info` → `get_text_lines`/`edit_text_lines` 回读 → `get_build_properties` → `application_build(rebuild)` → `get_compile_messages` → `check_online_change` → `get_plc_settings` → `list_project_users` → `save_project_archive` → `export_native` → 保存/关闭；19 步全部通过，报告写到 `<workspace>\e2e-upstream-report.log`。