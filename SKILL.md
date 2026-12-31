---
name: metafacture-mcp
description: 操作中科时代 MetaFacture（CODESYS V3.5 SP18 内核）PLC 工程、读写 ST 代码、编译/仿真/在线调试、生成 Visu 页面，或使用 MetaFacture MCP 时使用。直接读取本文件即可通过同目录的 MetaFactureMCP.cmd 调用全部 MCP 工具，无需安装或配置 MCP 客户端。
metadata:
  display_name: MetaFacture MCP
  display_description: 通过 MetaFacture MCP 操控 MetaFacture PLC 工程
---

# MetaFacture MCP 使用指南（给 AI 直接读取）

本文件所在的目录就是 MetaFacture MCP 便携工具包目录（下文用 `<包目录>` 表示；例如 `C:\工具\MetaFactureMCP`）。

- 直接调用器：`<包目录>\MetaFactureMCP.cmd`
- 不需要安装技能，不需要修改 MCP 客户端配置，不需要对方另外安装 Node.js。
- 所有操作都通过命令行执行；不要用截图或鼠标点击操作 IDE 界面。

## 第一次使用：确认连接

1. 查看状态：

   ```powershell
   & "<包目录>\MetaFactureMCP.cmd" status
   ```

2. 如果状态不是 `ready`：
   - 用户已经手动以管理员身份打开 MetaFacture：调用 `attach` 接管：

     ```powershell
     & "<包目录>\MetaFactureMCP.cmd" attach 15
     ```

   - 否则调用 `launch` 自动启动/接管 MetaFacture（工程路径可选，支持 `.approj` / `.mtproj`）：

     ```powershell
     & "<包目录>\MetaFactureMCP.cmd" launch "D:\path\to\Project.approj"
     ```

     MetaFacture 需要管理员权限；如果弹出 UAC 提示，请用户点一次“是”，等待命令返回后再执行 `status` 确认。

3. 如果 `launch` 返回权限不足或 UAC 超时：请用户手动以管理员身份打开 MetaFacture，然后重试 `attach 15`。

## 调用 MCP 工具

- 查看全部工具（可按关键词过滤）：

  ```powershell
  & "<包目录>\MetaFactureMCP.cmd" list-tools
  & "<包目录>\MetaFactureMCP.cmd" list-tools visu
  ```

- 调用任意工具：把参数写成 UTF-8 JSON 文件，再用 `@绝对路径` 传入（避免 Windows 命令行引号转义问题）：

  ```powershell
  '{"projectFilePath":"D:/work/Demo.approj"}' | Set-Content -Encoding UTF8 C:\Temp\args.json
  & "<包目录>\MetaFactureMCP.cmd" call get_project_structure "@C:\Temp\args.json" 120
  ```

  参数为空时可省略或传 `"{}"`（如 `call get_metafacture_status "{}"`）。第三个参数是超时秒数（默认 300 秒，编译/在线回归建议 300–600）。

- 常用工具：
  - 打开/读取工程：`open_project`、`get_project_info`、`get_project_structure`、`get_pou_code`、`get_all_pou_code`
  - 写入代码：`create_pou`、`create_pou_batch`（批量创建多个 POU，只保存一次工程，强烈推荐写整套程序时使用）、`set_pou_code`、`create_dut`、`create_gvl`、`create_method`、`create_property`
  - 编译：`compile_project`、`get_compile_messages`
  - 在线/仿真：`connect_to_device`、`download_to_device`、`start_stop_application`、`read_variables`、`write_variables`
  - Visu：`visu_design_guide`、`visu_list_elements`、`visu_sync_pages`、`visu_check_layout`、`visu_runtime_regression`
  - 图形化/批量：`create_graphical`、`read_graphical`、`batch`
  - 版本信息：`get_version_info`、`MetaFactureMCP.cmd version`

- 工程路径统一使用绝对路径（`D:/work/Demo.approj` 或 `D:\\work\\Demo.approj` 都可以）。
- 修改代码或 Visu 后按工具返回结果确认是否已保存/编译；批量操作优先使用 `batch` 工具减少往返，需要并行提交时加 `"parallel": true`（可配 `maxConcurrency`，最大 16，结果仍按步骤顺序返回；IDE 内的脚本执行仍按顺序落盘）。
- 性能：`MetaFactureMCP.cmd` 会自动启动常驻守护进程复用 MCP Server，**首次调用约 0.7s，之后单次工具调用约 0.1–0.2s**；可用 `MetaFactureMCP.cmd daemon status` 查看、`daemon stop` 停止（30 分钟无调用自动退出）。不要每次调用前重启守护进程。
- 更多工具说明见同目录 `工具说明.md`（完整参数）与 `README.md`。

## 注意事项

- 不要用截图、鼠标点击等 GUI 方式修改工程；全部通过 `MetaFactureMCP.cmd call` 完成。
- 如果在线登录或下载仿真报“已添加了具有相同键的项”或“长度不能小于 0”：先关闭 MetaFacture，删除工程同目录的 `*.simulation.bootinfo`、`*.simulation.bootinfo_guids`、`*.simulation.compileinfo` 和 `*_approj.precompilecache`，再用 `launch` 重开工程。
- 操作前确认当前打开的是用户指定的工程，避免误改其他工程。
