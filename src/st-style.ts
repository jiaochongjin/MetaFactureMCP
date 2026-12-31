/**
 * 内置 MCP resource 文本：ST 代码风格指南与工具使用指南。
 */

export const ST_STYLE_GUIDE = `# MetaFacture / IEC 61131-3 ST 代码风格指南

在本 MCP 中通过 create_pou / set_pou_code / create_dut / create_gvl 等工具写入 ST 代码时，遵循以下约定：

## 注释
- 注释统一使用中文。
- 每个变量声明行都要有行尾注释，说明用途、单位、取值范围或默认值。
- 每个枚举、结构体、功能块（FUNCTION_BLOCK）、程序（PROGRAM）、全局变量表（GVL）的类型定义本身都要有说明注释（\`(* ... *)\` 或 \`//\`），写清楚职责与使用场景。

## 命名
- 变量使用匈牙利命名法，类型前缀示例：
  - \`b\`：BOOL，例如 \`bEnable\`、\`bRunCmd\`
  - \`i\`：INT / UINT / SINT 等 16 位整数，例如 \`iStep\`、\`iRetryCount\`
  - \`di\`：DINT / UDINT 等 32 位整数，例如 \`diCounter\`
  - \`r\`：REAL，例如 \`rSetpoint\`、\`rActualValue\`
  - \`lr\`：LREAL；\`s\`：STRING；\`t\`：TIME；\`dt\`：DATE_AND_TIME
  - \`e\`：枚举，例如 \`eState\`
  - \`stru\`：结构体，例如 \`struConfig\`、\`struStatus\`
  - \`a\` / 复数前缀表示数组，例如 \`abInput\`、\`aiRawValues\`
- 功能块（FB）的私有变量以 \`_\` 开头，例如 \`_bFirstScan\`、\`_iEdgeCount\`、\`_tonDebounce\`。
- FB 实例名以 \`fb\` 开头，例如 \`fbMotor\`、\`fbStateMachine\`；FB 内部的私有实例以 \`_fb\` 开头，例如 \`_fbTimer\`、\`_fbRisingEdge\`。
- 全局变量、结构体成员同样按类型加前缀；避免使用 IEC 保留字和编译器运算符当变量名（例如 \`sIn\` 会被解析为 SIN，\`diV\` 会被解析为 DIV）。

## PackML
- 使用 PackML 状态机时，采用完整的 OMAC PackML 17 个状态：
  Idle、Starting、Execute、Completing、Complete、Suspending、Suspended、Unsuspending、
  Unholding、Holding、Held、Resetting、Stopping、Stopped、Aborting、Aborted、Clearing。
- 状态枚举用 \`e\` 前缀（如 \`ePackMLState\`），每个状态成员都要有中文注释。

## 结构示例

\`\`\`iecst
(* ============================================================
   功能块：FB_MotorControl
   说明：单台电机的启停控制与故障保护（示例，展示注释与命名规范）
   ============================================================ *)
FUNCTION_BLOCK FB_MotorControl
VAR_INPUT
    bStart         : BOOL;              (* 启动命令：上升沿触发启动 *)
    bStop          : BOOL;              (* 停止命令：TRUE 时立即停止 *)
    rSpeedSetpoint : REAL;              (* 速度设定值，单位：rpm *)
END_VAR
VAR_OUTPUT
    bRunning       : BOOL;              (* 电机运行状态 *)
    bFault         : BOOL;              (* 故障标志：过载或超时 *)
END_VAR
VAR
    _bStartOld     : BOOL;              (* 上一周期启动命令，用于边沿检测 *)
    _fbStartEdge   : R_TRIG;            (* 启动命令上升沿检测实例 *)
    _fbRunTimeout  : TON;               (* 运行反馈超时定时器实例 *)
    _tFeedbackTimeout : TIME := T#5S;   (* 运行反馈超时时间，默认 5 秒 *)
END_VAR
\`\`\`
`;

export const USER_GUIDE = `# MetaFacture MCP 使用指南

## 连接方式
- 默认（persistent）模式：第一次调用任意需要 IDE 的工具时，会自动启动一个可见的 MetaFacture 实例（内含 watcher 定时器），之后所有工具共用它。
- attach 模式：如果 MetaFacture 是你手动以管理员身份打开的，调用 attach_metafacture 生成接管脚本，在 MetaFacture 中通过“工具 → 脚本 → 执行脚本文件...”运行它即可接管。
- 由于 MetaFacture.exe 要求管理员权限，如果 MCP 客户端没有以管理员身份运行，launch_metafacture 会返回明确的权限提示。

## 推荐流程
1. get_metafacture_status 查看安装、profile、是否已连接。
2. create_project（或 open_project）打开工程。
3. create_dut / create_gvl / create_pou / create_method / create_property 创建对象；在 declarationCode / implementationCode 里直接写入完整 ST 代码（遵循 \`metafacture://st-style-guide\`）。
4. compile_with_auto_libs（或 compile_project）编译，根据返回的错误/警告修改；get_compile_messages 可查看最近一次编译信息。compile_with_auto_libs 会自动识别缺失库并 add_library 后重试。
4.1 生成 HMI 前读取 \`metafacture://apple-design-guide\` 或调用 visu_design_guide；单页用 visu_create_page_export，多页面用 visu_create_pages_export 批量生成（每页独立 GUID，默认 apple-light 主题），再逐页 import_native 导入。
5. 需要无硬件测试：set_simulation_mode 打开仿真 → connect_to_device → download_to_device → start_stop_application('start')。
6. get_application_state / read_variable(s) / write_variable(s) / monitor_variables / force_variables 进行在线调试。
7. save_project 保存；shutdown_metafacture 关闭（遇到未保存工程会要求显式选择 save / discard / keep-open）。

## 排坑与设计资源
- \`metafacture://pitfalls\`：踩坑与避坑指南（.mtproj 打开、MT.ZIP、Visu 离线编辑、Flat 标量颜色/字体 unlink、button Element-Control-Color 底色、line 绝对坐标、按钮 Tap/Toggle 必须写 ConfiguredComplexInputs、中文 caption、PlaceholderRedirectionTable、多 Application、Lamp 样式、image-switcher 路径、多页面 change_screen 用原生 button 导航、projectFilePath 传错导致卡死、提权与窗口操作）。
- \`metafacture://apple-design-guide\`：Apple HIG 风格 HMI 规范（默认生成主题 apple-light）。

## 路径约定
- projectFilePath 可传相对路径（相对于 MCP 的 workspace 目录）或绝对路径。
- POU 路径形如 \`Application/PLC_PRG\`、\`Application/FB_Motor\`、\`Application/GVL_Main\`。
- 多设备工程可用 applicationPath 指定应用（见 list_applications）。

## 注意
- 修改类工具（create_* / set_pou_code / delete_object / rename_object / move_object / create_task / add_pou_to_task / add_library / import_plcopen_xml / set_simulation_mode）成功后会自行保存工程。
- 编译类错误（error）会让 compile_project 返回 isError=true 并在正文列出消息。
- 一个工程同时只能被一个 MetaFacture 实例打开；ensure_project_open 会自动切换到目标工程，但不会丢弃未保存的修改。
`;