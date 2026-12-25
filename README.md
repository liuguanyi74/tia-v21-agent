# TIA V21 Agent

通过 CLI 和 MCP 在 Windows 上创建博途 V21 测试工程，将 SCL 或原生 LAD 程序编译到虚拟存储卡，并在 PLCSIM Advanced 中运行逻辑测试。仅用于本地仿真。该项目由社区独立开发。

## v0.6 通用工程引擎

Agent 可以直接提交一份 JSON 描述程序块、变量、依赖关系和顺序测试。更换工程只需换 JSON 与 PLC 源码。命令行支持引用文件，MCP 支持在请求中直接提交全部源码。首次部署请先按下文准备 Windows 环境。

~~~powershell
node tia.mjs project_validate tank.project.json
node tia.mjs project_compile tank.project.json
node tia.mjs project_run tank.project.json
~~~

只做静态校验时无需安装博途。分开执行 compile 和 run 会生成两个新工程，run 已包含编译。详见 [Agent 编写工程指南](PROJECTS.md)。

| 可直接使用的配置 | 行为 | 测试步数 |
|---|---|---|
| [tank.project.json](tank.project.json) | 内联 SCL，液位迟滞控制，Int 数据块读写 | 7 |
| [gate.project.json](gate.project.json) | SCL 组合逻辑，兼容 gate_loop | 6 |
| [lad.project.json](lad.project.json) | SIMATIC SD 自锁，兼容 lad_loop | 13 |
| [modular.project.json](modular.project.json) | LAD、SCL、UDT、FB、FC、实例 DB、互锁断言，兼容 modular_loop | 27 |

## 新主机部署

在运行博途和 PLCSIM Advanced 的同一台 Windows 主机上部署。先用 CLI 验收，再按需接入 MCP。当前版本使用本机 Softbus 和 stdio，不提供远程服务。

### 1. 准备运行环境

| 组件 | 已验证的配置 |
|---|---|
| 操作系统 | Windows x64，版本需符合所装西门子软件的系统要求 |
| 工程软件 | TIA Portal V21，含支持 S7-1500 的 STEP 7 Professional 和 Openness V21 |
| 仿真软件 | S7-PLCSIM Advanced V8.0 及其 x64 API。普通 PLCSIM V21 未验证 |
| 运行与构建 | [Node.js 24.x](https://nodejs.org/en/download)、Windows PowerShell 5.1、.NET Framework 4.8 和下文所列的 x64 编译器 |

西门子软件、许可和 SDK 需自行准备。使用源码 ZIP 无需安装 Git、Visual Studio 或 Python，也无需运行 `npm install`。

### 2. 下载和解压

[下载 main 分支源码 ZIP](https://github.com/liuguanyi74/tia-v21-agent/archive/refs/heads/main.zip)。解压后将含有 `tia.mjs` 的目录重命名为 `tia-v21-agent`，放在当前用户可写的目录。以下示例使用 `C:\Tools\tia-v21-agent`，换目录时请同步修改命令和 MCP 配置。

在 **64 位 Windows PowerShell** 中运行以下检查。三个文件检查都应返回 `True`。

~~~powershell
Set-Location -LiteralPath 'C:\Tools\tia-v21-agent'
node --version
Test-Path .\tia.mjs
Test-Path .\Main.scl
Test-Path 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
~~~

### 3. 配置 Openness 权限

在将来运行 Agent 的用户会话中执行以下命令，记下第一条输出的账户名。如果第二条已显示 `Siemens TIA Openness`，直接进入第 4 步。

~~~powershell
whoami.exe
whoami.exe /groups | Select-String 'Siemens TIA Openness'
~~~

如果缺少该组，请让管理员在目标主机上用 **管理员 PowerShell** 执行以下命令。把示例账户替换为上一步记录的运行账户，尤其注意管理员与运行账户可能不同。该操作会持续授予该账户使用 Openness 的权限。

~~~powershell
Add-LocalGroupMember -Group 'Siemens TIA Openness' -Member 'COMPUTER\username'
~~~

若找不到该组，先检查 Openness 安装。加组后请保存工作、**注销 Windows 并重新登录**，再次检查组成员身份。仅重开终端或博途不会刷新登录令牌。后续操作回到普通用户的 PowerShell，重新进入项目目录。参见[西门子权限说明](https://docs.tia.siemens.cloud/r/en-us/v3.2.0/siome-manual/information-model-for-sinumerik/workflows/creating-an-information-model-from-plc-data-of-a-tia-portal-project/granting-permission-for-tia-openness)。

### 4. 核对并修改 DLL 路径

源码中保留了开发机的路径。先把下面两个变量改成目标主机的实际安装目录，再运行检查。若博途安装在 C 盘，可先检查 `C:\Program Files\Siemens\Automation\Portal V21\PublicAPI\V21\net48`。

~~~powershell
$api = 'D:\siemens\Portal V21\PublicAPI\V21\net48'
$sim = 'C:\Program Files (x86)\Common Files\Siemens\PLCSIMADV\API\8.0'
Test-Path (Join-Path $api 'Siemens.Engineering.Base.dll')
Test-Path (Join-Path $api 'Siemens.Engineering.Step7.dll')
Test-Path (Join-Path $sim 'Siemens.Simatic.Simulation.Runtime.Api.x64.dll')
~~~

三个结果都应为 `True`。**这些变量只用于检查，不会修改源码。** 如果路径有变化，请同步编辑以下文件，保留原有的引号和 C# 字符串前缀。

| 文件 | 博途路径 | PLCSIM Advanced 路径 |
|---|---|---|
| [Loop.cs](Loop.cs) | `api` 填目录 | `sim` 填目录 |
| [build.ps1](build.ps1) | `$api` 填目录 | `$sim` 填目录 |
| [bridge.ps1](bridge.ps1) | `$tia` 填含 `Siemens.Engineering.Base.dll` 的完整文件路径 | `$sim` 填含 `Siemens.Simatic.Simulation.Runtime.Api.x64.dll` 的完整文件路径 |

### 5. 构建与诊断

在 PLCSIM Advanced 控制面板确认使用本地 PLCSIM（Softbus）通信。工具不会自动切换网络模式。若其他仿真正在使用不同模式，请先协调，避免中断已有任务。

~~~powershell
Set-Location -LiteralPath 'C:\Tools\tia-v21-agent'
.\build.ps1
Test-Path .\Loop.exe
node tia.mjs doctor
node project.test.mjs
node smoke.mjs
~~~

构建成功后会出现 `Loop.exe`。诊断结果应无 `tiaError` 和 `simError`，且 `sim.networkMode` 为 `Softbus`。没有打开工程或注册实例时，空数组是正常结果。`MCP smoke test passed` 表示协议冒烟测试通过，完整验收还需下一步。

### 6. 运行完整验收

保持仓库自带的 `Main.scl` 不变，执行以下命令。首次启动博途可能需要数分钟，若出现 Openness 授权提示，请核实程序和路径后再批准。

~~~powershell
node tia.mjs gate_loop
~~~

**验收通过条件**为退出码 0、`passed: true` 且 `cases` 包含 6 条 PASS。返回的 `project` 和 `report` 是本次工程与报告的绝对路径。测试会创建独立工程、使用仿真许可并在结束时释放虚拟 CPU。若失败，请查看[常见问题](#常见问题)。

## 双电机模块化工程

使用 V21、PLCSIM Advanced V8.0 和 Softbus，按上文完成部署。进入项目根目录运行以下命令，或在 MCP 调用 `modular_loop`，参数为 `{}`。若当前会话已用 `sim_create` 创建实例，先用 `sim_release` 释放。

~~~powershell
node tia.mjs modular_loop
~~~

该命令创建独立的 `DualMotor.ap21`。它根据 [modular.project.json](modular.project.json) 载入 [modular](modular) 中的源文件并生成实例 DB，编译并导出程序块，通过虚拟存储卡运行测试。默认编号由 V21 自动分配，实际编号以本次报告为准。

| 源文件 | 工程对象及职责 |
|---|---|
| [UDT_Motor.udt](modular/UDT_Motor.udt) | 电机命令、故障、许可、运行状态和启动次数 |
| [DB_Global.db](modular/DB_Global.db) | 两个 UDT 实例 Motor1、Motor2 和公共禁止位 Inhibit |
| [FC_Interlock.scl](modular/FC_Interlock.scl) | 采集输入，根据上一周期运行状态及对方请求计算许可 |
| [FB_Motor.scl](modular/FB_Motor.scl) | 上升沿启动、停止及故障优先、自保持、启动计数 |
| 配置中的两个 instanceOf 声明（Instances.db 仅为旧版参考） | DB_Motor1 和 DB_Motor2 各自存储 FB_Motor 的静态状态 |
| [Main.s7dcl](modular/Main.s7dcl) | 原生 LAD OB1，先调用 FC，再分别通过两个实例 DB 调用同一个 FB |

| 通道 | 启动 | 停止 | 故障 | 驱动输出 |
|---|---|---|---|---|
| 电机 1 | I0.0 | I0.1 | I0.2 | Q0.0 |
| 电机 2 | I0.3 | I0.4 | I0.5 | Q0.1 |

本示例约定所有输入高电平有效。两台空闲时同时请求则均不启动。运行中的电机优先，被拒绝的请求必须先撤销再重新发出。停止、故障或全局禁止解除时，持续按住启动不会自动重启。

测试在同一个 RUN 会话内执行 27 步。每步写入模拟输入字节 IB0 和 `DB_Global.Inhibit`，在 3 秒内要求连续 5 次采样符合预期。程序读取两个输出、两个实例的 Drive、Latched、PrevCmd、Starts 及全局 DB 的命令、故障、Running、RunCount。采样发现两个输出同时有效即失败。最后两台均停止，启动计数分别为 3 和 2。未测试断电保持、逐扫描周期时序或生产设备安全功能。

返回的 `project` 指向工程，`report` 指向本次 JSON 报告。`blocks` 和 `dataTypes` 列出工程对象，`exportDirectory` 下有 7 个 XML 及重新导出的 Main.s7dcl。报告中的 `steps` 按别名记录 `expected` 和 `actual`，包括实例计数和全局镜像值。工程和虚拟卡保留在本机，测试结束后释放新建实例。请勿将生成的工程、密钥和卡数据提交至公开仓库。

复制工程配置后可调整依赖、源码与判据。没有为外部任意 PLC 暴露 DB 写入接口。

## LAD 电机启停自锁

完成新主机部署后，在项目目录执行以下命令，或通过 MCP 调用 `lad_loop`，参数为 `{}`。与 `gate_loop` 一样，此操作会创建独立工程、下载虚拟卡并运行本机 Softbus 实例。若当前 MCP 会话已用 `sim_create` 创建实例，请先用 `sim_release` 释放。

~~~powershell
node tia.mjs lad_loop
~~~

[Main.s7dcl](Main.s7dcl) 使用 [SIMATIC SD 的 LAD 语法](https://docs.tia.siemens.cloud/r/en-us/v21/creating-and-managing-blocks/exporting-and-importing-blocks-in-simatic-sd-format-s7-1200-s7-1500-s7-1200-g2/representation-of-lad-program-code-in-simatic-sd-format-s7-1200-s7-1500-s7-1200-g2)。工具建立 `MotorSignals` 变量表，通过 `ImportFromDocuments` 导入原生 LAD 组织块，并核对块语言和编号。打开 `MotorLAD.ap21` 后，在 `PLC_1` 的程序块中查看和编辑 `Main [OB1]`。

~~~text
       StopCmd         StartCmd           MotorOn
       %I0.1           %I0.0              %Q0.0
  |-----|/|-------+-----| |-------+--------( )-----|
                  |    MotorOn    |
                  |    %Q0.0      |
                  +-----| |-------+
~~~

输入为模拟命令。`StopCmd = TRUE` 断开常闭触点。启动和电机反馈并联，按下启动后即使松开，反馈也能保持线圈得电。停止优先。若一直按住启动再松开停止，电机会重新启动。本示例仅演示仿真逻辑，未实现防重启、急停或安全联锁。

测试按顺序执行 13 步，沿用同一台运行中的 CPU。每步在 3 秒内连续 5 次核对输入、输出及 RUN 状态。第 3 步与第 5 步输入相同，预期输出不同，用于区分自锁与普通组合逻辑。

| 步骤 | 启动 I0.0 | 停止 I0.1 | 预期 Q0.0 | 检查点 |
|---|---|---|---|---|
| 1 | 0 | 0 | 0 | 初始停止 |
| 2 | 1 | 0 | 1 | 启动 |
| 3 | 0 | 0 | 1 | 松开后保持 |
| 4 | 0 | 1 | 0 | 停止 |
| 5 | 0 | 0 | 0 | 解除停止后保持断开 |
| 6–9 | 0 → 1 → 0 → 0 | 1 → 1 → 1 → 0 | 均为 0 | 停止期间禁止启动 |
| 10–13 | 1 → 1 → 0 → 0 | 0 → 1 → 1 → 0 | 1 → 0 → 0 → 0 | 再启动后同时按下，停止优先 |

成功时返回 `passed: true`、`language: LAD` 和 13 条 PASS。跟随 `report` 找到本次目录，`Input/Main.s7dcl` 是本次输入快照，`Export/Main.s7dcl` 和 `Export/Main.xml` 由博途编译后导出，`report.json` 记录了下载、运行和清理结果。模板、变量表和预期值针对上述示例，可在 lad.project.json 中调整变量和测试步骤。当前工具不自动推导任意梯形图的测试用例。

## GateTest 测试范围

MCP 工具 gate_loop 参数为 {}。操作时间包括启动 V21 和编译，请为客户端预留数分钟。CLI 会在缺少 Loop.exe 或 Loop.cs、Engine.cs、build.ps1 更新后调用 build.ps1，也可单独运行 .\build.ps1。运行 .\Loop.exe --probe 只检查新建空虚拟 CPU 的输入读写和释放。

完整路径由 Loop.cs 实现。新工程位于 runs 下的唯一目录，名为 GateTest，目标为 CPU 1511-1 PN（6ES7 511-1AL03-0AB0，V3.0），槽 2、3 各插入一个 16 点 DI、DQ 模块。仅在该新工程内替换默认 Main，导入工作区 Main.scl，执行设备编译，保存工程和编译日志输出。下载使用 DownloadProvider 的目录重载，要求明确选择 PlcSimulationAdvanced。检查 Card\SIMATIC.S7S\OMSSTORE 后将卡数据复制至新建且处于 Off 的 Softbus 实例的 SIMATIC_MC，随后上电并请求 RUN。无在线设备搜索、IP 下载或物理 PLC 回退路径。工程、卡文件和实例持久化目录保留供诊断。

固定判据为 Q0.0 = I0.0 AND NOT I0.1。按 00、10、11、01、10、00 顺序施加输入，期望 0、1、0、0、1、0。每组须在 3 秒内连续 5 次读到正确输入、输出和 RUN 状态。全部通过后检查 STOP、断电并注销。只有收到六条通过记录、最终 PROJECT_PASS 和退出码 0 才会返回 passed=true。修改 Main.scl 后不会自动改变判据。

本机已实测通过工程创建、编译、虚拟存储卡下载、RUN、六组信号、STOP 和释放。成功时 JSON 中的 project 指向 GateTest.ap21，report 指向本次运行目录的 report.json，stdout 包含编译与下载记录。失败时检查 stdout 和 details。每次运行新建独立目录，联调中失败的历史工程也会保留，请按报告中的路径打开已通过的工程。

该工程专供本机 Softbus 仿真。每次生成独立的完整访问密码，使用当前 Windows 账户的 DPAPI 加密保存为 test-key.dpapi。测试工程未启用 PLC 机密配置数据密码保护，显示屏未设密码（编译警告）。不要用于生产设备。卡目录和工程都可能包含项目数据，请妥善保管整个运行目录。

参考 [西门子虚拟存储卡离线下载说明](https://support.industry.siemens.com/cs/attachments/109977691/s7-plcsim_advanced_function_manual_en-US_en-US.pdf#page=65)。

## 可选的分项测试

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

支持 stdio 的客户端可在本机启动 `node tia.mjs mcp`。对于使用 `mcpServers` 的客户端，把下列 `tia-local` 条目合并到现有配置，保留其他服务。也可复制 [mcp.example.json](mcp.example.json) 后修改。JSON 中 Windows 路径的反斜杠要写成双反斜杠。

~~~json
{
  "mcpServers": {
    "tia-local": {
      "command": "node",
      "args": ["C:\\Tools\\tia-v21-agent\\tia.mjs", "mcp"]
    }
  }
}
~~~

如果客户端找不到 Node.js，运行 `(Get-Command node).Source`，将 `command` 改为该可执行文件的绝对路径。重启客户端或重新连接服务，用 `tools/list` 确认能发现 18 个工具。先调用 `doctor`，再调用 `gate_loop`，两者参数均为 `{}`。后者会新建工程并运行完整验收，请为客户端预留数分钟。协议版本为 `2025-06-18`，结果在 `content[0].text` 中，以 JSON 编码。

| 工具 | 参数 | 行为 |
|---|---|---|
| doctor / tia_processes / sim_instances | {} | 检查接口、列进程、列实例 |
| project_validate | project 对象 | 离线校验并列出实际导入顺序 |
| project_compile | project 对象 | 创建、编译和导出，无下载与仿真 |
| project_run | project 对象 | 新建工程，编译、下载虚拟卡并执行配置中的测试 |
| modular_loop | {} | 创建混合语言双电机工程并验证 27 步互锁、状态及 DB 读写。 |
| lad_loop | {} | 导入和导出原生 LAD OB1，运行电机自锁 13 步测试。 |
| gate_loop | {} | 创建工程、编译、下载至独立虚拟卡并执行六组测试。若当前会话已有自建 CPU，请先调用 sim_release。 |
| sim_status | instance | 查询状态和 ID |
| sim_read_bit | instance, address | 读取 I、Q、M 位 |
| sim_create | {} | 创建一个随机命名的空 CPU，返回 instance 和 storage |
| sim_power_on / sim_power_off | instance | 上电或断电 |
| sim_run / sim_stop | instance | 请求 RUN 或 STOP |
| sim_write_bit | instance, address, value | 写 I 或 M 位，value 必须是布尔值，检查 matched |
| sim_release | instance | 按需停止、断电并注销 |

同一 MCP 连接中先调用 sim_create，再把返回的精确名称传给后续调用，例如 {"instance":"Agent_实际名称","address":"I0.0","value":true}。结束时调用 sim_release。每个服务进程只管理一个自建实例，不要将同一进程共享给互不信任的客户端。已有实例仅支持查询。会话工具不操作物理 PLC 或网卡。gate_loop 使用独立工程和虚拟存储卡。

CLI 查询示例为 node tia.mjs sim_read_bit PLC_1 Q0.0。单独控制仿真实例需用 batch 或 MCP。批处理按数组顺序执行，参数中的 "$created" 自动替换为本批创建的实例名。首个错误或回读不符会终止后续步骤并尝试释放，CLI 返回非零退出码。正常批次结束和 MCP 标准输入关闭时也尝试释放。常驻 PowerShell 桥接单次调用超时 60 秒，强制终止后应重新查询实例状态。注销保留西门子 Persistence 目录下对应的虚拟存储，不自动删除文件。

## 常见问题

| 现象 | 排查方法 |
|---|---|
| 找不到 `node` 或 `tia.mjs` | 重新打开终端，检查 `node --version`、当前目录和 ZIP 是否多解压了一层。 |
| PowerShell 拒绝运行脚本 | 用 `Get-ExecutionPolicy -List` 检查策略。确认下载来源和脚本内容可信后，按组织策略处理下载文件的阻止标记。不要全局关闭脚本安全策略。 |
| 编译报 `CS0006` 或找不到 DLL | 重做第 4 步，区分目录和文件路径。改过 `build.ps1` 后手动运行 `.\build.ps1`，避免继续使用旧程序。 |
| `doctor` 正常，创建工程时仍报 `EngineeringSecurityException` | 枚举进程不代表有权启动工程会话。检查实际运行 Agent 的账户和登录令牌，按第 3 步处理。 |
| `ConnectionError -10` | 检查 Advanced 运行时、许可和通信模式。在宿主机普通 PowerShell 中运行 `node tia.mjs doctor`，对比 Agent 沙箱结果。 |
| `Requires local Softbus` | 在 Advanced 控制面板核对本地通信设置，确认 `node tia.mjs sim_instances` 返回 `Softbus`。 |
| `IsEmpty -52` | `live.mjs` 对空 CPU 的测试预期出现此错误。若 `gate_loop` 报错，请检查日志中的下载结果、`PLC_1` 和卡目录，确认工程型号与仿真 CPU 匹配。 |
| 客户端超时或没有工具 | 核对 Node 和脚本绝对路径，先在终端运行 `node smoke.mjs`。完整验收耗时更长，重试前先检查实例列表和已有报告。 |

## 参考资料

- [西门子 V21 Openness 概览](https://docs.tia.siemens.cloud/r/en-us/v21.1/what-s-new-in-tia-portal/changes-in-previous-versions-of-tia-portal/changes-in-tia-portal-v21/system-functions)
- [PLCSIM Advanced API 手册](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf)
