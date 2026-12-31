# MetaFacture MCP 分发包说明

当前版本：**v1.0.3.0**，发布日期：**2026-12-31**

这个文件夹是便携版 MetaFacture MCP 工具包，内置 Node 运行时。**不需要安装技能、不需要改 MCP 客户端配置**，解压后直接让豆包或其他 AI 读取根目录的 `SKILL.md` 即可使用。

## 使用方法（只有一步）

1. 把整个 `MetaFactureMCP` 文件夹（或解压 `MetaFactureMCP_v1.0.3.0.zip`）放到对方电脑任意位置，保持文件夹结构完整。
2. 直接对豆包或其他能执行命令的 AI 说：

   > 读取 `C:\工具\MetaFactureMCP\SKILL.md`，按里面的说明用 MetaFacture MCP 操作 MetaFacture 工程，工程路径是 `D:\work\Demo.approj`

   也可以把 `使用说明.txt` 或整个文件夹路径发给 AI。AI 会读取同目录的 `SKILL.md`，通过 `MetaFactureMCP.cmd` 自动调用全部 MCP 工具；首次自动启动 MetaFacture 时若弹出 UAC，点一次“是”。

前提只有一条：对方电脑已安装 **中科时代 MetaFacture**（默认路径 `C:\SINSEGYE Automation\MetaFacture` 会自动识别；装在其他位置时设置环境变量 `METAFACTURE_PATH` 指向 `MetaFacture.exe` 或其安装目录即可）。

## 分发包里有什么

| 路径 | 用途 |
|---|---|
| `SKILL.md` | **给 AI 直接读取的使用指南**（不安装也能用） |
| `使用说明.txt` | 极简使用说明（解压 → 让 AI 读取 SKILL.md） |
| `工具说明.md` | **全部 MCP 工具说明**：按分类列出所有工具、功能描述与参数（自动从实际注册的 tools/list 生成） |
| `MetaFactureMCP.cmd` | 直接调用器：`status` / `launch` / `attach` / `list-tools` / `call` / `shutdown` / `version` / `doctor` / `daemon status\|stop`；自动启用常驻守护进程加速（首次 ~0.7s，之后单次 ~0.1–0.2s） |
| `runtime\node.exe` | 内置 Node.js 运行时，不依赖对方系统里的 Node |
| `dist\` / `node_modules\` | MCP Server 与运行依赖 |
| `生成MCP配置.cmd` / `MCP-config.json` | 可选：给传统 MCP 客户端使用的标准 JSON 配置生成器 |
| `查看版本.cmd` / `查看更新记录.cmd` | 查看版本号、发布日期与各版本工具更新记录 |
| `CHANGELOG.md` / `VERSIONING.md` | 更新记录与四段版本号规则 |
| `README.md` | 完整功能与工具说明 |

## 常用命令示例

```powershell
& "C:\工具\MetaFactureMCP\MetaFactureMCP.cmd" status
& "C:\工具\MetaFactureMCP\MetaFactureMCP.cmd" launch "D:\work\Demo.approj"
& "C:\工具\MetaFactureMCP\MetaFactureMCP.cmd" list-tools
'{"projectFilePath":"D:/work/Demo.approj"}' | Set-Content -Encoding UTF8 C:\Temp\args.json
& "C:\工具\MetaFactureMCP\MetaFactureMCP.cmd" call get_project_structure "@C:\Temp\args.json" 120
```

完整工具清单与参数见 `工具说明.md`；调用 `MetaFactureMCP.cmd list-tools` 也可即时查询。

## 版本号与更新记录

- 版本号格式：`主版本.框架更新.功能新增.Bug更新`，如 `v1.0.1.1`；某一位 +1 时右侧低位归零。
- 当前版本：`v1.0.3.0`（2026-12-31），性能与并发升级：常驻守护进程、低延迟 IPC/watcher、ensure_project_open 快速路径、`batch` 多线程并发池（`parallel`/`maxConcurrency`）。
- 查看方式：双击 `查看版本.cmd` / `查看更新记录.cmd`，或运行 `MetaFactureMCP.cmd version`，或在 MCP 客户端调用 `get_version_info`、读取 `metafacture://version`。
- 后续每次发布：同步更新 `package.json` 的 `version` 和 `src/version.ts` 的 `CHANGELOG`，写明版本号、实际发布日期、新增/调整/修复的工具及原因；具体见 `VERSIONING.md`。
- 软件功能说明 `软件功能说明.html` 不随版本自动改写；如需编写或更新，先征得用户确认后再写。
