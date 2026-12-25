# TIA V21 Agent

通过 CLI 和 MCP 在 Windows 上创建博途 V21 测试工程，将 SCL 编译到虚拟存储卡，并在 PLCSIM Advanced 中运行逻辑测试。仅用于本地仿真。该项目由社区独立开发。

## 运行环境

Windows x64、Node.js 24、Windows PowerShell 5.1、TIA Openness V21 和 PLCSIM Advanced V8.0。无需 npm 安装。西门子软件、许可及 SDK 需自行准备。请按本机安装位置核对 Loop.cs、build.ps1 和 bridge.ps1 中的 DLL 路径。将 mcp.example.json 中的 tia.mjs 路径改为实际绝对路径。普通 PLCSIM V21 未联调。

## 第三阶段 GateTest

在 Windows 注销并重新登录后，确认当前登录令牌包含 Siemens TIA Openness。只关闭博途或重启终端无法刷新原有登录令牌。

~~~powershell
C:\Windows\System32\whoami.exe /groups | Select-String 'Siemens TIA Openness'
node tia.mjs gate_loop
~~~

MCP 工具 gate_loop 参数为 {}。操作时间包括启动 V21 和编译，请为客户端预留数分钟。CLI 会在缺少 Loop.exe 或 Loop.cs 更新后调用 build.ps1，也可单独运行 .\build.ps1。运行 .\Loop.exe --probe 只检查新建空虚拟 CPU 的输入读写和释放。

完整路径由 Loop.cs 实现。新工程位于 runs 下的唯一目录，名为 GateTest，目标为 CPU 1511-1 PN（6ES7 511-1AL03-0AB0，V3.0），槽 2、3 各插入一个 16 点 DI、DQ 模块。仅在该新工程内替换默认 Main，导入工作区 Main.scl，执行设备编译，保存工程和编译日志输出。下载使用 DownloadProvider 的目录重载，要求明确选择 PlcSimulationAdvanced。检查 Card\SIMATIC.S7S\OMSSTORE 后将卡数据复制至新建且处于 Off 的 Softbus 实例的 SIMATIC_MC，随后上电并请求 RUN。无在线设备搜索、IP 下载或物理 PLC 回退路径。工程、卡文件和实例持久化目录保留供诊断。

固定判据为 Q0.0 = I0.0 AND NOT I0.1。按 00、10、11、01、10、00 顺序施加输入，期望 0、1、0、0、1、0。每组须在 3 秒内连续 5 次读到正确输入、输出和 RUN 状态。全部通过后检查 STOP、断电并注销。只有收到六条通过记录、最终 GATE_LOOP_PASS 和退出码 0 才会返回 passed=true。修改 Main.scl 后不会自动改变判据。

本机已实测通过工程创建、编译、虚拟存储卡下载、RUN、六组信号、STOP 和释放。成功时 JSON 中的 project 指向 GateTest.ap21，report 指向本次运行目录的 report.json，stdout 包含编译与下载记录。失败时检查 stdout 和 details。每次运行新建独立目录，联调中失败的历史工程也会保留，请按报告中的路径打开已通过的工程。

该工程专供本机 Softbus 仿真。每次生成独立的完整访问密码，使用当前 Windows 账户的 DPAPI 加密保存为 test-key.dpapi。测试工程未启用 PLC 机密配置数据密码保护，显示屏未设密码（编译警告）。不要用于生产设备。卡目录和工程都可能包含项目数据，请妥善保管整个运行目录。

参考 [西门子虚拟存储卡离线下载说明](https://support.industry.siemens.com/cs/attachments/109977691/s7-plcsim_advanced_function_manual_en-US_en-US.pdf#page=65)。

## 快速验证

~~~powershell
node tia.mjs doctor
node tia.mjs sim_instances
node smoke.mjs
node tia.mjs batch example.json
node live.mjs
~~~

前三条不创建 CPU。后两条各自创建并上电一个全新的本机 Softbus 测试 CPU，会使用仿真许可。example.json 验证 I0.0、M0.0、Q0.0 和断电注销。live.mjs 用 MCP 验证会话隔离、I0.1 回读、空 CPU 的 IsEmpty 错误和释放。测试期间不要向这些实例下载程序。

本机沙箱曾返回 ConnectionError -10，宿主机验证通过。doctor 的 tiaError 和 simError 分别表示接口错误，空数组表示查询成功但无对象。启动查询可能唤起 Runtime Manager。工具不会自动提升权限或切换网络模式。

## Agent 调用

支持 mcpServers 的客户端可合并 mcp.example.json，其他客户端按其中的 command 和 args 启动 stdio 服务。协议版本 2025-06-18，未改全局配置。更新后重启已有服务。通过 tools/list 获取参数，结果在 content[0].text 中，以 JSON 编码。

| 工具 | 参数 | 行为 |
|---|---|---|
| doctor / tia_processes / sim_instances | {} | 检查接口、列进程、列实例 |
| sim_status | instance | 查询状态和 ID |
| sim_read_bit | instance, address | 读取 I、Q、M 位 |
| sim_create | {} | 创建一个随机命名的空 CPU，返回 instance 和 storage |
| sim_power_on / sim_power_off | instance | 上电或断电 |
| sim_run / sim_stop | instance | 请求 RUN 或 STOP |
| sim_write_bit | instance, address, value | 写 I 或 M 位，value 必须是布尔值，检查 matched |
| sim_release | instance | 按需停止、断电并注销 |

同一 MCP 连接中先调用 sim_create，再把返回的精确名称传给后续调用，例如 {"instance":"Agent_实际名称","address":"I0.0","value":true}。结束时调用 sim_release。每个服务进程只管理一个自建实例，不要将同一进程共享给互不信任的客户端。已有实例仅支持查询。会话工具不操作物理 PLC 或网卡。gate_loop 使用独立工程和虚拟存储卡。

CLI 查询示例为 node tia.mjs sim_read_bit PLC_1 Q0.0。改变状态需用 batch 或 MCP。批处理按数组顺序执行，参数中的 "$created" 自动替换为本批创建的实例名。首个错误或回读不符会终止后续步骤并尝试释放，CLI 返回非零退出码。正常批次结束和 MCP 标准输入关闭时也尝试释放。常驻 PowerShell 桥接单次调用超时 60 秒，强制终止后应重新查询实例状态。注销保留西门子 Persistence 目录下对应的虚拟存储，不自动删除文件。

## 验证边界

在 STOP 状态下实测输入和标志位读写及输出位读取。即时回读不保证程序下一周期仍保持该值。新建空 CPU 尝试 RUN 返回 -52 IsEmpty。验证 RUN、从 RUN 转 STOP 和程序逻辑需要在保持 MCP 会话期间向指定虚拟 CPU 加载测试程序。

- [西门子 V21 Openness 概览](https://docs.tia.siemens.cloud/r/en-us/v21.1/what-s-new-in-tia-portal/changes-in-previous-versions-of-tia-portal/changes-in-tia-portal-v21/system-functions)
- [PLCSIM Advanced API 手册](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf)
