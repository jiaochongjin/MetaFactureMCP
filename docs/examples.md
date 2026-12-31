# 标准 Visu 示例库

示例由 `src/visu/examples.ts` 提供，可用工具读取：

```powershell
node mcp_call.cjs visu_examples '{"action":"list"}' 30
node mcp_call.cjs visu_examples '{"action":"get","name":"axis"}' 30
```

所有示例遵循 Apple 浅色 HIG，`visu_check_layout` 结果均为 0 error / 0 warning。

| 示例名 | 页面名 | 内容 | 演示要点 |
|---|---|---|---|
| `overview` | `Visu_Overview` | 左侧导航 + 线速度卡片 + 状态灯 + 启动/复位按钮 | 卡片容器、textfield 占位格式、lamp、change_screen、write_variable、toggle_variable |
| `axis` | `Visu_Axis` | 轴卡：实际位置/目标位置文本框 + 使能/回零/绝对定位/停止按钮 | 完整 `write_variable` 字段（Numpad、min/max、dialog_title、format、password 等）、toggleVar |
| `frame` | `Visu_FrameDemo` | 原生 `VisuFbFrame` 嵌入 Host 卡片 | 内置 Frame 模板 + `params.vc`；导入前把 `frameScreen` 改为工程里已有的目标页面或先捕获自定义模板 |
| `alarm` | `Visu_Alarm` | 报警横幅 + 报警表 + 确认按钮 | alarm-banner、alarm-table、确认动作 |

## 用法一：通过 visu_sync_pages 生成

把 `visu_examples` 返回的页面 JSON 放进 `visu_sync_pages.pages`，替换 `parentGuid` 为工程 Application GUID，并指定每个页面的 `outputPath`。示例中 `parentGuid` 是占位 GUID，直接使用会导入失败。

## 用法二：作为自定义页面的骨架

复制示例的坐标体系（800×600、200px 侧边栏、卡片 24px 间距）后再扩展；添加新控件后先跑：

```json
{ "type": "button", "x": 224, "y": 244, "width": 160, "height": 44, "text": "启动" }
```

并调用 `visu_check_layout {"autoFix": true, ...}` 确认无越界/重叠，再用 `visu_preview_svg` 目检。

## 与 Servo100 大规模项目的组合

- 100 轴/100 气缸/200 IO 的分页卡片（每页 25 项）可以使用 `visu_sync_pages` 分批维护：只改某一轴页面时只会重建该页并一次导入。
- 大规模页面建议卡片容器与子控件分层清晰：大号无文字 label 作为容器可被子控件覆盖，布局校验会忽略容器与子控件的重叠，但会严格检查叶控件之间是否互相遮挡。