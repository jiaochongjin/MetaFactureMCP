# MetaFacture MCP 自动化验证指南

验证分四层：离线生成/校验 → 协议注册 → 批量导入/编译 → 在线运行时回归。每层能证明的结论不同，交付时不要混淆。

## 1. 离线生成与布局校验（无 IDE）

```powershell
cd metafacture-mcp
npm run typecheck
npm test
```

当前测试覆盖（9 个文件、70 项）：

| 文件 | 覆盖内容 |
|---|---|
| `tests/visu.test.ts` | 50 类控件、原生导出格式、输入动作、颜色、XML 转义 |
| `tests/visu-advanced.test.ts` | 布局越界/重叠/小目标/对比度检测、autoFix、Frame 捕获与参数渲染、write_variable 全部字段、SVG/HTML 预览 |
| `tests/server.test.ts` | InMemoryTransport 下 141 个工具注册、描述与 inputSchema 合法性 |
| `tests/helper-contract.test.ts` | watcher 脚本 helper 接口契约 |
| 其他 | 安装探测、attach、IPC、launcher、脚本管理 |

手工工具冒烟（不访问 IDE）：

```powershell
node mcp_call.cjs visu_examples '{"action":"list"}' 30
node mcp_call.cjs visu_check_layout @args_page.json 30
node mcp_call.cjs visu_preview_svg @args_preview.json 30
node mcp_call.cjs visu_sync_pages @args_sync_offline.json 30   # importPages:false
```

把同一 `visu_sync_pages` 调用连跑两次，第二次应出现 `"changed": []`、`"skipped": [{"reason":"未变更，跳过生成与导入"}]`、`elapsedMs` 明显下降，证明增量缓存生效。修改一个元素后再跑，应只重建该页。

## 2. 原生 Frame 模板验证

- 单测：`buildVisuExport` 用内置 frame 生成页面，检查占位符全部替换、`VisuFbFrame`、目标页面名、`params.vc` 写入 member Id `850776853`、几何成员被替换。
- 单测：把生成的页面写到临时 `.export`，调用 `captureFrameTemplate` 再次捕获，检查 catalog 中 `screen`、`params[0]` 与原页面一致，再用捕获模板渲染第二个页面。
- 实机：将含 Frame 的页面导入工程并编译；目标页面必须存在，运行时检查嵌入页是否显示、接口参数是否生效。

## 3. 批量导入与编译验证（需要 IDE）

```json
{
  "projectFilePath": "C:/proj/My.approj",
  "parentGuid": "<Application GUID>",
  "parentObjectPath": "Application",
  "pages": [ /* 与 visu_create_pages_export 相同 */ ],
  "autoFix": true,
  "compile": true
}
```

调用 `visu_sync_pages` 后核对返回 JSON：

- `changed`：本次重建页面列表
- `skipped`：缓存命中列表
- `batchApply.ok`：批量脚本是否成功
- `compile.ok/errorCount/warningCount/errorLines`：后续编译结果；`compile.cached=true` 表示命中编译缓存，`compile.cacheMissReason` 给出未命中原因
- `compileCache`：`stateHash`、`cacheHit`、`reason`
- `pendingVerificationPages`：已导入但尚未通过运行时回归的页面
- `timings`：`generateMs / batchMs / compileMs / totalMs` 分阶段耗时
- `layoutWarnings`：仍存在的布局 warning（autoFix 不处理 warning）
- `estimatedSavedCalls`：相比逐页调用节省的导入调用数

编译缓存验证：页面无变更且工程文件未修改时，连续两次传 `compile:true`，第一次 `cached=false` 并记录编译耗时，第二次应 `cached=true`、`timings.compileMs=0`、`elapsedMs` 毫秒级；修改工程 POU 或页面后再调用应重新编译。

若需要自己控制导入顺序，也可直接调用脚本工具 `visu_batch_apply`（通过 MCP 内部 `runProjectScript`）或在 `visu_sync_pages` 中传 `removePageNames`/`force`。

## 4. 在线运行时回归

一次脚本完成“连接 → 登录 → 步骤序列”，避免多次 IPC 带来的超时/状态漂移：

```json
{
  "projectFilePath": "C:/proj/My.approj",
  "steps": [
    { "action": "start" },
    { "action": "wait", "ms": 500 },
    { "action": "write", "variable": "GVL.gSimulate", "value": true },
    { "action": "assert", "variable": "GVL.gSimulate", "expected": true },
    { "action": "write", "variable": "GVL.fLineSpeed", "value": 12.5 },
    { "action": "wait", "ms": 200 },
    { "action": "assert", "variable": "GVL.fLineSpeed", "expected": 12.5, "tolerance": 0.01 },
    { "action": "read", "variable": "GVL.bRunning" }
  ]
}
```

- 浮点断言用 `tolerance`；BOOL 比较不区分 `TRUE/true/1`（文本布尔归一化，数值按浮点归一化）。
- `write` 优先走 `set_prepared_value + write_prepared_values`，失败回退 `write_value` 等方法。
- 脚本输出 `REGRESSION_STEP` 逐条结果、`REGRESSION_SUMMARY` JSON，任意断言失败工具返回 `isError=true`。
- 按页面回归：传 `cases`（每项含 `name/pages/steps`）和 `onlyChangedPages:true`，只执行 `pages` 命中“`imported=true` 且 `verifiedHash !== hash`”页面的用例；成功后回写 `verifiedHash/verifiedAt/lastVerifiedCase`。没有待验证页面时返回 `skipped:true` 且不启动在线连接。

### 4.1 点击真实 Visu 按钮 + 截图

1. 启动在线仿真，把目标 Visu 窗口置于主屏幕前台。
2. `desktop_screenshot {"outputPath":".../before.png"}` 确认按钮坐标与画面。
3. `desktop_click {"x":480,"y":260}`（或 `doubleClick:true`）。
4. `visu_runtime_regression` 断言按钮写入的 PLC 变量或状态变化。
5. `desktop_screenshot {"outputPath":".../after.png"}` 保存点击后的界面。

注意：桌面工具只操作主屏幕，不负责激活窗口；它们依赖 Windows PowerShell 的 System.Drawing / user32，在无桌面会话的 CI 环境不可用。

## 5. 2026-12-30 Servo100 实机验证记录

- **Frame 页面**：`Visu_McpFrameTest`（1480×1000，内嵌已有页 `Visu_Cyl_01_25`）经 `visu_sync_pages` 导入并编译：`batchApply.ok=true`，`compile.ok=true`、0 错误 0 警告。
- 实机暴露并修复两个 Frame 生成器问题：内嵌模板带 `<?xml ...?>` 声明导致导入报“意外的 XML 声明”；更换 `frameScreen` 后模板缓存接口树不匹配导致编译报“界面不匹配”。修复后已重新导入编译通过，测试页验证后已删除，删除后重新编译仍 0 错误 0 警告。
- **在线运行时回归**：`visu_runtime_regression` 在 Servo100 仿真设备上 23/23 步全部通过（start/重复 start 幂等/复位/使能/伸出/等待/断言/缩回/清理/stop），验证 `GVL_Cylinder.gCyl[1]`、`GVL_IO.gDI[1]` 联动；验证结束后已 `disconnect_from_device` 恢复离线状态。
- 实机还修复了 `start` 在应用已 run 时误报失败的问题（改为幂等 PASS）。
- **编译缓存实测**：Servo100 无变更状态调用 `visu_sync_pages(compile:true)`：首次 `cached=false`、`timings.compileMs≈18049`、总耗时 18.1 秒；紧接着第二次调用 `cached=true`、`timings.compileMs=0`、总耗时 **4ms**，未启动 IDE 编译。
- **变更页回归实测**：测试 manifest 标记 `Visu_Cyl_01_25` 待验证，`visu_runtime_regression`（`cases` + `onlyChangedPages:true`）23/23 通过并写回 `verifiedHash`；再次调用直接返回 `skipped:true`（无待验证页面），未启动在线连接。验证后已 `disconnect_from_device`。

## 6. 验收清单

- [ ] `npm run typecheck`、`npm test` 全绿（70 项）
- [ ] `visu_list_elements` 列出 50 类，含 `frame` / `VisuFbFrame`
- [ ] `visu_sync_pages` 第二次调用跳过未变更页
- [ ] `compile:true` 第二次无变更调用命中编译缓存（`cached=true`，`compileMs=0`）
- [ ] `visu_runtime_regression` 的 `onlyChangedPages` 只跑变更页面用例，二次调用 `skipped=true`
- [ ] 含 Frame / textfield / toggle 按钮 / 输入动作的页面布局校验 0 error
- [ ] 批量导入后 `compile_project` 0 error、0 warning
- [ ] 在线回归 `visu_runtime_regression` 全部 PASS
- [ ] 截图/点击回归留存 before/after 图片