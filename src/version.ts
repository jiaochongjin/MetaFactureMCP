/**
 * MetaFacture MCP 版本信息与更新记录。
 *
 * 版本号规则（四段）：主版本.框架更新.功能新增.Bug更新
 *   - 主版本：重大架构调整 / 里程碑 +1
 *   - 框架更新：Node / MCP SDK / MetaFacture 适配层等框架级升级 +1
 *   - 功能新增：新增工具或用户可见功能 +1
 *   - Bug更新：Bug 修复 / 界面与文案微调 +1
 *   - 任意一位 +1 时，其右侧低位归零（例如 1.0.1.1 新增功能 -> 1.0.2.0；1.0.2.0 框架更新 -> 1.1.0.0）
 *
 * 发布新版本时：同步修改 package.json 的 version，并在 CHANGELOG 顶部新增一条记录，
 * 写清版本号、实际发布日期（YYYY-MM-DD）、本次新增/调整/修复了哪些工具及原因。
 */

export type VersionChangeType = 'initial' | 'major' | 'framework' | 'feature' | 'bugfix';

export interface VersionEntry {
  version: string;
  /** 实际发布日，格式 YYYY-MM-DD */
  date: string;
  type: VersionChangeType;
  summary: string;
  /** 本版本新增的工具（MCP tool 名称或工具组） */
  addedTools?: string[];
  /** 本版本调整/优化的工具 */
  updatedTools?: string[];
  /** 本版本修复的问题（按工具归类） */
  fixed?: string[];
  /** 本次变更原因 */
  reason?: string;
}

export const VERSIONING_RULES = [
  '版本号四段：主版本.框架更新.功能新增.Bug更新（例如 v1.0.1.1）',
  '主版本：重大架构调整 / 里程碑 +1',
  '框架更新：Node / MCP SDK / 启动器 / 适配层等框架级升级 +1',
  '功能新增：新增 MCP 工具或用户可见功能 +1',
  'Bug更新：Bug 修复 / 界面与文案微调 +1',
  '某一位 +1 时低位归零：1.0.1.1 新增功能 -> 1.0.2.0；1.0.2.0 框架更新 -> 1.1.0.0',
];

/** 更新记录按版本从新到旧排列；每个版本必须使用实际发布日期。 */
export const CHANGELOG: VersionEntry[] = [
  {
    version: '1.0.3.2',
    date: '2026-12-31',
    type: 'bugfix',
    summary: '修复 create_graphical 创建 LD/FBD/CFC/SFC 图形化 POU 时只保留 POU 头（PROGRAM/FUNCTION_BLOCK 名称）、未写入调用方声明代码（VAR 变量块等）的问题：现在 PLCopenXML 导入成功后会把完整 ST 声明写入 textual_declaration 并保存，梯形图中引用的变量不再报未定义/显示红色波浪线。',
    updatedTools: [
      'create_graphical：导入 PLCopenXML 后调用 set_pou_code 写入完整 declaration（含 VAR 块）并保存工程；失败时明确返回错误',
    ],
    fixed: [
      'create_graphical 忽略了 declaration 参数，生成的梯形图变量（如 xStart/xRun）在声明区缺失并导致编译报“没有定义标识符”及编辑器变量下标红',
    ],
    reason: '用户反馈新建的 RT_LD 梯形图中 xStart/xRun 带红色波浪线、声明区只有 PROGRAM RT_LD；检查发现 create_graphical 仅用 declaration 校验名称，导入 XML 后未写入声明代码。',
  },
  {
    version: '1.0.3.1',
    date: '2026-12-31',
    type: 'bugfix',
    summary: '修复普通工具自动切换工程导致 IDE 项目树被重建/折叠的问题：ensure_project_open 不再在后台关闭当前工程并打开另一个工程，普通工具请求非当前工程路径时直接报错并提示显式调用 open_project / create_project / open_project_archive；同一工程访问检查失败也不再自动关闭重开，避免重载项目视图；close_project 只关闭当前主工程，不再为关闭而先切换工程；update_device_type 目标设备类型与当前完全相同时直接 no-op，不再无谓重建设备树。',
    updatedTools: [
      'ensure_project_open（脚本助手）：新增 ProjectSwitchNotAllowedError，当前已打开工程与请求路径不一致时拒绝自动切换，不再 close 当前工程后 projects.open 另一个工程；仅 open_project 显式允许切换；同一工程访问失败时拒绝自动 close/reopen',
      'open_project：显式标记 ALLOW_PROJECT_SWITCH=True，正常承担工程切换职责',
      'close_project：只关闭当前 primary 工程；请求路径与当前工程不一致时拒绝，不再先打开/切换工程再关闭',
      'update_device_type：解析出的设备 identification（type/id/version）与当前设备一致时直接成功返回 no-op，不调用 ScriptObject.update()，不重建设备树',
    ],
    fixed: [
      '普通工具传入另一个 projectFilePath 时 MCP 悄悄关闭当前工程并打开目标工程，导致 IDE 项目树被重建、折叠',
      'update_device_type 对相同设备类型仍调用 update()，无谓重建设备树并折叠项目树',
      'close_project 对非当前工程路径会先切换工程再关闭，间接切换/重载项目视图',
    ],
    reason: '用户反馈 MCP 老是切换工程、动项目树/设备树、把解决方案资源管理器项目树折叠掉；根因是 ensure_project_open 的自动切换逻辑与 update_device_type 的同类型无谓更新，现已改为默认拒绝自动切换、仅显式生命周期工具允许切换。',
  },
  {
    version: '1.0.3.0',
    date: '2026-12-31',
    type: 'feature',
    summary: '大幅提速与多线程并发：MetaFactureMCP.cmd 新增常驻守护进程（命名管道复用同一个 MCP Server，单次调用免去启动 Node、MCP 初始化和会话接管）；文件 IPC 轮询从 100→1000ms 退避改为 8→32ms，watcher 轮询从 50ms 降到 10ms；ensure_project_open 增加快速路径避免每次脚本运行重复触发 IronPython 大函数 JIT；新增 create_pou_batch 批量创建 POU 工具（单次保存）；batch 新增 parallel/maxConcurrency 并发池，守护进程支持多客户端并发请求。',
    addedTools: [
      'create_pou_batch：一次调用批量创建多个 Program / FunctionBlock / Function POU（可带声明与 ST 实现），全部创建完只保存一次工程，避免逐个创建和重复保存',
      'MetaFactureMCP.cmd daemon status|stop：常驻守护进程管理；客户端默认自动使用后台守护进程，调用更快',
      'batch 新增 parallel 与 maxConcurrency 参数：可用最多 16 个并发线程同时提交批量步骤（结果仍按步骤顺序返回）',
    ],
    updatedTools: [
      'MetaFactureMCP.cmd call / status / list-tools / doctor：改走常驻守护进程命名管道，实测 get_project_info 单次调用约 1.16s → 0.15s（守护进程热调用），同一守护进程管道往返约 60ms',
      '文件 IPC（src/ipc.ts）：结果轮询 8ms 起步、32ms 封顶（旧版 100ms 起步指数退避到 1000ms）',
      'watcher.py：命令目录轮询 POLL_INTERVAL 50ms → 10ms，降低单个脚本命令的响应等待',
      'ensure_project_open 脚本助手：工程已在前台打开时直接返回（快速路径），避免每次调用都执行包含重试/重开逻辑的大函数导致 IronPython 首次调用 JIT 耗时约 160ms；实测 prepared 脚本 240ms → 60ms',
      'create_pou / create_pou_batch：批量创建路径共享一次工程打开、一次保存，适合一次生成整个程序包含的多个 FB/FC/Program',
      'batch：兼容原有顺序模式，并新增多线程并发池',
    ],
    fixed: ['单次 CLI 调用每次重启 MCP Server、反复初始化与接管会话导致的高延迟', '每个脚本重复触发 ensure_project_open 大函数 JIT 导致约 160ms 固定延迟'],
    reason: '用户反馈 MCP 调用过慢、写程序耗时；通过常驻守护进程、低延迟 IPC 轮询、更快的 watcher 以及并发 batch 提升整体吞吐与单次响应速度。',
  },
  {
    version: '1.0.2.0',
    date: '2026-12-31',
    type: 'feature',
    summary: '去掉双击安装技能步骤：工具包根目录直接提供 SKILL.md 与 使用说明.txt，豆包或其他 AI 软件解压后直接读取即可通过 MetaFactureMCP.cmd 调用；同时新增 工具说明.md，完整列出全部 MCP 工具的功能说明与参数。',
    addedTools: [
      'SKILL.md：放在工具包根目录，给豆包/AI 直接读取的使用指南（无需安装到技能目录）',
      '工具说明.md：自动从 MCP Server 实际注册的 tools/list 生成，列出全部工具的分类、功能说明与参数',
      '使用说明.txt：两步极简使用说明（解压 → 让 AI 读取 SKILL.md）',
    ],
    updatedTools: [
      '分发包结构：移除 安装到豆包技能.cmd、install-doubao-skill.cjs 与 doubao-skill 模板，减少使用步骤',
      'README-分发版.md：改为直接读取 SKILL.md / 使用说明.txt 的方式',
    ],
    fixed: [],
    reason: '使用者不希望先双击安装技能再使用；改为让豆包或其他 AI 软件直接读取包内 SKILL.md 后调用 MetaFactureMCP.cmd，一步即可开始操作，并补充完整工具说明。',
  },
  {
    version: '1.0.1.0',
    date: '2026-12-31',
    type: 'feature',
    summary: '新增豆包零配置直连能力：随包提供 MetaFactureMCP.cmd 直接调用器与豆包本地技能安装脚本，拿到包后一键安装技能即可让豆包直接调用全部 MCP 工具，无需手工生成/粘贴 MCP 客户端配置。',
    addedTools: [
      'MetaFactureMCP.cmd 直接调用器：status / launch / attach / list-tools / call <tool> [jsonArgs|@args.json] / shutdown / version / doctor',
      '安装到豆包技能.cmd：一键把 MetaFacture MCP 技能安装到当前用户的豆包本地技能目录（%USERPROFILE%\\Doubao\\skills\\MetaFactureMCP）',
      'doubao-skill/SKILL.md.tmpl：豆包技能使用指南模板，自动写入工具包绝对路径',
    ],
    updatedTools: [
      '分发包使用流程：由“检测→生成配置→粘贴到 MCP 客户端”简化为“解压→双击安装到豆包技能→直接让豆包调用”',
      '版本信息：当前版本升级为 v1.0.1.0，补充本版本新增及更新的工具清单',
    ],
    fixed: [],
    reason: '上一版需要使用者手工执行检测、生成并粘贴 MCP 配置、处理管理员权限与 attach，步骤过多；本版本增加直接调用器与豆包技能一键安装，做到拿到包即可让豆包调用。',
  },
  {
    version: '1.0.0.0',
    date: '2026-12-31',
    type: 'initial',
    summary: '首个对外正式版本：将 MetaFacture MCP 打包为可分发工具，内置 Node 运行时与配置生成脚本，并新增版本信息 / 更新记录能力。',
    addedTools: [
      'get_version_info（MCP 工具，查看当前版本、发布日期、最近更新记录与受影响工具）',
      '工程生命周期与对象：create_project / open_project / save_project / close_project / get_project_structure / get_pou_code / set_pou_code / create_pou / create_dut / create_gvl / create_method / create_property / create_folder / delete_object / rename_object / move_object 等',
      '编译与构建：compile_project / get_compile_messages / compile_with_auto_libs / get_project_info / get_all_pou_code / search_code / get_outline 等',
      '设备与在线：connect_to_device / download_to_device / start_stop_application / read_variables / write_variables / monitor_variables / force_variables / set_simulation_mode / 在线读写变量等',
      '图形化与批量：create_graphical / read_graphical / batch / checkpoint / trace / sim_test 等',
      'Visu 全量控件与页面生成：visu_design_guide / visu_list_elements / visu_create_pages_export / visu_sync_pages / visu_check_layout / visu_preview_svg / visu_capture_frame_template / visu_runtime_regression 等',
    ],
    updatedTools: [
      'CLI：metafacture-mcp --version 显示版本号与发布日期；--changelog 显示完整更新记录',
      'MCP 资源：metafacture://version 提供版本号、发布日期与更新记录',
    ],
    fixed: [],
    reason: '首次正式对外发布，需要让使用者确认工具版本、查看每个版本更新了哪些工具，并可独立部署到其他电脑。',
  },
];

export function getPackageVersion(): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pkg = require('../package.json') as { version?: string };
  return pkg.version || CHANGELOG[0].version;
}

export function getCurrentEntry(): VersionEntry {
  const current = getPackageVersion();
  return CHANGELOG.find((e) => e.version === current) || CHANGELOG[0];
}

/** 单行版本标识：v1.0.0.0 (2026-12-31) */
export function getVersionBanner(): string {
  const entry = getCurrentEntry();
  return `metafacture-mcp v${entry.version} (${entry.date})`;
}

function renderEntry(e: VersionEntry): string {
  const lines: string[] = [];
  const typeLabel: Record<VersionChangeType, string> = {
    initial: '首次发布',
    major: '主版本更新',
    framework: '框架更新',
    feature: '功能新增',
    bugfix: 'Bug 修复',
  };
  lines.push(`v${e.version} (${e.date}) [${typeLabel[e.type]}]`);
  lines.push(`  摘要：${e.summary}`);
  if (e.reason) lines.push(`  原因：${e.reason}`);
  if (e.addedTools?.length) {
    lines.push('  新增工具：');
    for (const t of e.addedTools) lines.push(`    - ${t}`);
  }
  if (e.updatedTools?.length) {
    lines.push('  更新工具：');
    for (const t of e.updatedTools) lines.push(`    - ${t}`);
  }
  if (e.fixed?.length) {
    lines.push('  修复：');
    for (const t of e.fixed) lines.push(`    - ${t}`);
  }
  return lines.join('\n');
}

/** 给 MCP 工具 get_version_info 使用的纯文本 */
export function getVersionInfoText(): string {
  const entry = getCurrentEntry();
  return [
    getVersionBanner(),
    '',
    '版本号规则：',
    ...VERSIONING_RULES.map((r) => `  - ${r}`),
    '',
    '最近更新记录：',
    ...CHANGELOG.map((e) => renderEntry(e)),
  ].join('\n');
}

/** 给 CLI --changelog 与 metafacture://version 使用的 Markdown */
export function getChangelogMarkdown(): string {
  const parts: string[] = ['# MetaFacture MCP 更新记录', '', `当前版本：**v${getCurrentEntry().version}**（发布日期：${getCurrentEntry().date}）`, '', '## 版本号规则', '', ...VERSIONING_RULES.map((r) => `- ${r}`), '', '## 更新记录', ''];
  for (const e of CHANGELOG) {
    parts.push(`### v${e.version}（${e.date}）`, '', e.summary, '');
    if (e.reason) parts.push(`**更新原因：** ${e.reason}`, '');
    if (e.addedTools?.length) {
      parts.push('**新增工具：**', '');
      for (const t of e.addedTools) parts.push(`- ${t}`);
      parts.push('');
    }
    if (e.updatedTools?.length) {
      parts.push('**更新工具：**', '');
      for (const t of e.updatedTools) parts.push(`- ${t}`);
      parts.push('');
    }
    if (e.fixed?.length) {
      parts.push('**修复：**', '');
      for (const t of e.fixed) parts.push(`- ${t}`);
      parts.push('');
    }
  }
  return parts.join('\n');
}
