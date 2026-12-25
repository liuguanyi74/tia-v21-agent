# 用 JSON 生成博途 V21 工程

从 [tank.project.json](tank.project.json) 开始。它是一份完整的内联工程，包含一个 SCL 主程序、一个 FC、一个全局 DB、四个信号和七步验收。复制后修改，无需重编译 C#。已有 LAD 和 UDT 文件时可以参考 [modular.project.json](modular.project.json)。

## 三个入口

| CLI 子命令 / MCP 工具 | 成功结果 | 副作用 |
|---|---|---|
| project_validate | valid=true，order、variables、tests | 只校验配置，不调用博途 |
| project_compile | passed=true，project、blocks、dataTypes、exportDirectory、report | 启动独立 V21 会话，生成工程并编译和导出 |
| project_run | 上述字段及 steps、cases | 完整编译后下载虚拟存储卡，新建 Softbus CPU 并执行全部步骤 |

~~~powershell
node tia.mjs project_validate tank.project.json
node tia.mjs project_run tank.project.json
~~~

CLI 从调用者的当前目录解析 JSON 路径，再从 JSON 所在目录解析源文件。MCP 的 arguments 只有一个 `project` 字段，值为实际 JSON 对象。下面的请求可直接用于已完成初始化的 stdio 连接。将工具名改为 `project_run` 即可运行。

~~~json
{
  "jsonrpc": "2.0",
  "id": 7,
  "method": "tools/call",
  "params": {
    "name": "project_validate",
    "arguments": {
      "project": {
        "name": "EchoTest",
        "blocks": [{
          "name": "Main",
          "kind": "OB",
          "source": "ORGANIZATION_BLOCK \"Main\"\nVERSION : 0.1\nBEGIN\n    \"Lamp\" := \"Button\";\nEND_ORGANIZATION_BLOCK\n"
        }],
        "variables": {
          "Button": {"address": "%I0.0"},
          "Lamp": {"address": "%Q0.0"}
        },
        "tests": [
          {"name": "on", "set": {"Button": true}, "expect": {"Lamp": true}},
          {"name": "off", "set": {"Button": false}, "expect": {"Lamp": false}}
        ]
      }
    }
  }
}
~~~

Agent 工作流建议先调用 `project_validate`，检查 order 是否符合编写意图。修改 PLC 源码时可只执行 `project_compile`。需要完整测试则直接执行 `project_run`。上述三个工具每次独立处理输入，不会向任意已有 CPU 下载。若已有会话 CPU，请在编译或运行前先 `sim_release`。读取 `result.content[0].text` 中的 JSON，并检查 `isError`。成功的离线校验不代表博途语法、类型和块调用已通过编译。

## 工程与程序块

- `name` 为工程名，`table` 为可选变量表名，默认 Signals。标识符只用 ASCII 字母、数字和下划线，不以数字开头，最长 64 字符。不同块名和变量别名按大小写不敏感判重，引用名要与声明完全一致。
- `blocks` 每项描述一个块。必须包含 `Main`（OB1）。每份源码只声明一个同名对象，声明头以双引号包围块名。
- `kind` 取 OB、FC、FB、GlobalDB、InstanceDB 或 UDT。OB/FB/FC 的 `language` 默认 SCL，LAD 使用 SIMATIC SD。DB 和 UDT 不填 language。
- CLI 文件可用 `file` 指向同目录或子目录内的 .scl、.s7dcl、.db 或 .udt。路径用正斜杠，文件名仅用字母、数字、下划线、点和短横线。MCP 只能提交 `source` 内联字符串，不允许用 `file` 读取本机路径。文本编码为 UTF-8。
- `dependsOn` 列出直接依赖的块名。引擎按这些边排序，拒绝缺失引用和依赖环。它不解析源码自动推导所有依赖。例如 FC 访问全局 DB 时，在 FC 上声明对 DB 的依赖；DB 使用 UDT 时，在 DB 上声明对 UDT 的依赖。
- `{"name":"DB_A","kind":"InstanceDB","instanceOf":"FB_A"}` 会自动生成 DB 源码并依赖 FB_A。需要初始值时可显式提供 source。编译后按 V21 实际对象读取编号、语言和实例关联。
- 容量限制为 256 个块、1000 个测试步骤，展开后的工程 JSON 至多 4 MiB。不同版本的 C# SDK 或 .NET 限制也可能约束实际工程大小。

## 变量与测试

`variables` 是别名到信号描述的映射。别名用于 `set`、`expect` 和 `forbid`。

| address 示例 | 类型 | 默认行为 |
|---|---|---|
| %I0.0、%I1.7 | Bool | 建立 PLC 变量，可模拟写入 |
| %Q0.0、%Q1.7 | Bool | 建立 PLC 变量，只读 |
| %M0.2 | Bool | 建立 PLC 变量，可写，地址范围由虚拟 CPU 决定 |
| TankData.Level、DB_Global.Motor1.RunCount | Bool、Int、DInt | 绑定已有 DB 成员，不创建变量表项。默认只读，用 writable=true 显式开放本次仿真写入 |

`type` 默认 Bool。Bool 使用 JSON true/false，Int 和 DInt 使用有符号 16、32 位整数。I/Q/M 可用 `tag:false` 只作为测试别名，或用 `writable:false` 禁止写入。DB 的类型和字段需与源码一致。对于嵌套结构可使用点路径，V21 对具体字段的可访问性以实际仿真结果为准。

测试按声明顺序在同一 CPU 的 RUN 状态下执行。未指定的输入保持上一步值，程序本身可以改变 M 和 DB。每个步骤都要有唯一 `name` 和非空 `expect`，可选 `set`。每次采样会核对 set 的回读；同名 expect 覆盖该步的回读目标。同一字节的 I/M 位合并写入，不同字节和 DB 的写入不保证原子性。

- 顶层 `intervalMs` 默认为 40（5–1000）。顶层或单步 `timeoutMs` 默认为 3000（10–60000），`stable` 默认为 5（1–100）。连续达到指定次数才算通过。总超时应大于采样间隔乘以稳定次数，并给 API 调用留出时间。
- 顶层 `forbid` 是禁止状态列表。例如 `[{"Drive1":true,"Drive2":true}]` 表示任何一次采样如果两个输出都为真，即刻失败。它无法捕捉采样间隙的单扫描脉冲，也不构成安全保护。
- 步骤失败后终止后续测试，并尝试断电和注销。超时或命中禁止状态时，报告中的 `steps` 保留最后实测值、目标、连续匹配次数、耗时和禁止状态标记。引擎调用失败时查看 `error` 和 `stdout`，不要仅根据退出前某条 PASS 判断整体成功。

## 范围、复现和回归

当前硬件固定为 CPU 1511-1 PN V3.0 和 16 点 DI/DQ，仅控制本机 PLCSIM Advanced 新实例。请只运行可信的 PLC 源码。当前不提供在线物理 PLC 下载、通用硬件组态或已有工程改写。工具不验证功能安全。

每次构建或运行使用 `runs/<随机 ID>/`。`project.json` 包含已展开的源码，可复制后重新运行。`plan.json` 是内部执行计划，`Input` 保存实际源码，`Export` 保存 XML 和 LAD 文档。`report.json` 是本次结果；参数校验失败时尚未创建运行目录。成果可能包含项目机密，只分享已审查的文件。

~~~powershell
node project.test.mjs
node smoke.mjs
node project.live.mjs --compile
node project.live.mjs
~~~

第一项只使用 Node.js，第二项会查询 Openness。最后两项在宿主机真实创建工程，最后一项还会使用仿真许可。命令返回后可用 `node tia.mjs sim_instances` 检查释放情况。

