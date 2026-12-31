# MetaFacture MCP 版本号规则

当前版本：**v1.0.3.2**（发布日期：2026-12-31）

## 四段版本号

格式：`主版本.框架更新.功能新增.Bug更新`，例如 `v1.0.1.1`。

| 段位 | 含义 | 何时 +1 |
|---|---|---|
| 主版本 | 重大架构调整 / 里程碑 | 架构重构、协议层变更、里程碑版本 |
| 框架更新 | 框架 / 平台升级 | Node、MCP SDK、启动器 / 适配层等框架级升级 |
| 功能新增 | 用户可见的新功能 | 新增 MCP 工具、Visu 能力、CLI 能力等 |
| Bug更新 | Bug 修复 / 界面与文案微调 | 修复缺陷、界面微调、文案修正 |

**进位规则：某一位 +1 时，其右侧低位归零。**

- `1.0.1.1` 新增功能 → `1.0.2.0`
- `1.0.2.0` 框架更新 → `1.1.0.0`
- `1.1.0.0` 主版本更新 → `2.0.0.0`

## 发布新版本时同步修改

1. `package.json` 的 `version` 改为新的四段版本号。
2. `src/version.ts` 的 `CHANGELOG` 顶部新增一条记录，包含：
   - `version`：新版本号
   - `date`：**实际发布日期**，格式 `YYYY-MM-DD`（不要使用占位日期，也不要所有版本共用一个占位日期）
   - `type`：`major` / `framework` / `feature` / `bugfix`
   - `summary` / `reason`：本次更新内容与原因
   - `addedTools` / `updatedTools` / `fixed`：本次新增、调整、修复的工具（写清 MCP 工具名或工具组）
3. 重新构建并运行测试：

   ```powershell
   npm run build
   npm test
   ```

4. 运行 `node dist\bin.js --version` 和 `--changelog` 检查版本号、发布日期、工具更新记录是否一致。

## 查看方式

- CLI：`runtime\node.exe dist\bin.js --version`（版本号 + 发布日期）
- CLI：`runtime\node.exe dist\bin.js --changelog`（完整更新记录）
- MCP 工具：`get_version_info`
- MCP 资源：`metafacture://version`

> 软件功能说明 `软件功能说明.html` 不随每次版本变更自动改写；功能确认后应先询问用户是否编写/更新，同意后再写。
