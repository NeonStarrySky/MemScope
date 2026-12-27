# MemScope 开发交接

MemScope 从 Windows 桌面启动已有的 x86 或 x64 原生 EXE。只看地址和读写方向时无需源码。想知道哪行代码发起了访问，可以用匹配的 PDB 生成报告。想知道地址属于哪个对象或字段，还需要运行时的对象范围和生命周期信息。

| 接手时想做的事 | 从这里开始 | 完成标志 |
| --- | --- | --- |
| 看懂地图 | 在 Edge 或 Chrome 打开本地 `ui/index.html`，选择普通矩阵转置 | 按 `Home` 后单步，连续两次读相差 4 B，连续两次写相差 512 B |
| 观察运行中的变化 | 构建桌面版，点「实时监视」，选自带的 `matrix.exe`，参数填 `16 9000`，选轻量 | 收到样本，点选或放大格子，定格后能单步，结束后能回放样本 |
| 检查事件顺序 | 点「采集程序」，选同一示例，参数改为 `128 1`，立即记录 | 等目标退出，重新打开生成的 `.mtrace`，读写总数和结束时一致 |
| 定位到函数 | 阅读 [PDB 回放说明](../README.md#用本地-pdb-生成带函数名的回放)，准备采集当时的 EXE 和同名 PDB | 报告可按函数筛选，仍能定位到原始指令地址 |

内置教学数据只保留两个数组的一次运算。自己启动样例还会记录初始化等访问，事件总数通常大于教学数据的 32,768 条。仅启动自己有权分析的可信程序。目标按当前用户权限运行，工作目录是 EXE 所在目录。

## 在一台新机器上构建

使用 64 位 Windows 和 PowerShell 7。安装 Visual Studio 或 Build Tools 的 C++ 桌面开发组件，包含 MSVC x86/x64、Windows SDK、CMake 3.20 以上和 Ninja。桌面宿主使用 .NET Framework 4.8 和 x64 WebView2 运行时。脚本通过 `vswhere.exe` 和 `VsDevCmd.bat` 加载编译环境。

```powershell
git clone https://github.com/NeonStarrySky/MemScope.git
Set-Location -LiteralPath .\MemScope
pwsh -NoProfile -File .\tools\build.ps1 -Package
```

首次构建调用 `curl.exe` 和 `tar.exe`，下载并校验 DynamoRIO 11.92.20811 与 WebView2 SDK 1.0.4443.33。版本、来源和 SHA-256 见 [deps.ps1](../tools/deps.ps1)。离线构建可提前备好原始压缩包 `.deps/dr.zip`、`.deps/webview2.zip`，让脚本完成校验与解压。浏览器端使用原生 JavaScript，无需安装 npm 依赖。

| 输出 | 用途 |
| --- | --- |
| `build/x64`、`build/x86` | 每种架构各有 `mscope.dll`、`probe.exe` 和 `matrix.exe` |
| `dist/MemScope/MemScope.exe` | 运行桌面版，保留整个目录，包含两种架构的运行库 |
| `dist/MemScope-Windows-x64.zip` | 供分发的桌面压缩包，文件清单在 [build.ps1](../tools/build.ps1) |
| `dist/MemScope-Viewer.html` | 独立离线查看器，也是生成符号报告的模板 |

先完成一次完整构建。只改前端或 C# 时用 `-SkipNative -Package` 更新桌面版和独立页面。新增前端脚本时，同时检查 `ui/index.html`、打包清单和 [viewer.ps1](../tools/viewer.ps1) 的内联规则。它匹配小写字母文件名并重算内容安全策略里的脚本摘要。只改 `dist` 下的副本会在下次构建时丢失。

## 数据怎样到达屏幕

**入口**　[MemScope.cs](../desktop/MemScope.cs) 管理 WinForms、WebView2 和命令，配合 [desktop.js](../ui/desktop.js) 传递消息。选择 EXE 后，宿主根据目标位数启动配套的 DynamoRIO 和 [collector.c](../native/collector.c)。当前只支持从工具启动，不支持附加到已运行的进程，也不跟踪子进程。

**共用采集逻辑**　采集器在指令执行前记录数据虚拟地址、指令地址、长度和标志，按线程缓存 4,096 次访问，提交时补线程号。一次读改写可以产生两条事件。故障指令可能已经被记录，异常退出可能丢失尾批。跨线程按批次提交顺序合并，事件序号不能用来推算跨线程因果或真实耗时。采集器不保存内存字节、GPU 显存或缓存命中信息。

### 实时监视

1. 主模块指令的访存先进入每线程缓冲区。轻量每 64 次随机取一次，精细每 8 次取一次，逐条保留每次访问。三档都要计算访存地址。样本稀疏时需要等待满批或线程正常退出。
2. [MonitorSession.cs](../desktop/MonitorSession.cs) 从具名共享内存复制已发布的槽位到 WebView2 只读缓冲区。宿主定时器的目标间隔为 12 ms。两块缓冲区各有 12 KiB 控制区和 6 MiB 数据区。每条事件 24 B，轻量、精细、逐条的槽数乘每槽容量分别为 1,024 × 64、512 × 512、256 × 1,024。
3. [stream.js](../ui/stream.js) 的 `StreamData.read` 消费槽位，[monitor.js](../ui/monitor.js) 按动画帧更新热图、曲线和交互。两次交接都要在复制前后核对槽位序号，序号 0 留给写入中状态。如果渲染跟不上，接收端跳过过期批次。修改布局时同时更新 C、C#、JS 和两端的测试。
4. 定格只影响监视画面，继续时追到最新数据。最近 131,072 条已接收样本可转给回放界面。实时模式不自动写入 `.mtrace`，逐条档也有可能跳批。需要可复查的连续记录时使用完整采集。

### 完整采集与回放

[Capture.cs](../desktop/Capture.cs) 负责文件采集、手动启停和预览。可选择包含主模块以外的用户态指令。启停按批次生效，暂停预览期间仍会写入。宿主约每 220 ms 检查一次，预览最多显示最新 8,192 条。结束后每次传输最多 8 MiB。文件大小应为 `128 + 24 × 事件数` 字节，最多 1,000 万条。字段、状态和限制见 [记录格式 v1](trace-format.md)。

[app.js](../ui/app.js) 将校验和索引交给运行 [engine.js](../ui/engine.js) 的 Web Worker。[controls.js](../ui/controls.js) 处理交互，[render.js](../ui/render.js) 用 WebGL 2 绘制 64 × 32 格地图，缺少支持时使用 Canvas 2D。改动筛选或切换记录时，要保证原始序号仍可定位，旧请求的返回值不会覆盖新画面。

## 地图为什么显示这段地址

实时总览由 `StreamData.ingest`、`rank` 和 `mark` 共同决定。先把样本的起始地址向下对齐到 4 KiB 页。最多缓存 4,096 页，满时一次淘汰较旧的 1,024 页。再次遇到被淘汰的页，会从头计数。

- 常规更新至少间隔 450 ms。每页新分数为 `上次分数 × 0.34 + 新增读数 + 新增写数`。取最近 2.2 秒内出现过的候选页，侧栏列前 6 页。地图筛选只影响着色。
- 总览选前 128 页，再按真实地址排序。通常至少间隔 1.8 秒才重新排布，减少格子跳动。满图覆盖 512 KiB 的热点页，平均每格 256 B。若只选中 32 页，每格为 64 B。两个相邻格子可能跨过很大的地址空洞。
- 双击进入连续视图，用滚轮缩放，按 `G` 定位已知地址，按 `0` 返回总览。连续视图跨度为 `2,048 × 每格字节数`。页计数按起始地址累计，着色会覆盖一次访问跨过的多个格子。离线回放由 `engine.js` 基于记录建立地址索引，使用另一套选区逻辑。

## 回归与性能验收

在已构建的仓库根目录运行。开发环境使用 Node.js 24、64 位 Python 3.12 和 Edge。浏览器测试需要 Python 的 `playwright` 包，可用 `python -m pip install playwright` 安装。测试使用随附程序或合成事件，不依赖外部项目。

```powershell
node --test tests/engine.test.js tests/stream.test.js
python -B -X utf8 tests/report_test.py
python -B -X utf8 tests/native_test.py
python -B -X utf8 tests/stream_test.py
python -B -X utf8 tests/release_test.py
python -B -X utf8 tests/monitor_ui.py
python -B -X utf8 tests/monitor_ui.py --cpu
python -B -X utf8 tests/ui_test.py --document dist/MemScope-Viewer.html
```

各条命令应以退出码 0 结束。前两条验证索引、流读取和模拟符号报告。原生测试逐项对照已知读写和尾批，流测试覆盖两种架构、三档采样、环形缓冲区回绕和停止。发行包测试会解压到带中文和空格的路径并运行包内采集器。浏览器监视测试使用合成数据，实际桌面链路还要单独检查。

```powershell
pwsh -NoProfile -File .\tools\build.ps1 -SkipNative -Smoke
$app = Start-Process -FilePath "$PWD\build\desktop-test\MemScope.exe" -WindowStyle Hidden -PassThru -Wait
Get-Content -LiteralPath .\build\desktop-test\test-output\desktop-test.log
if ($app.ExitCode) { throw '桌面自测失败' }
```

自测入口只编译进 `build/desktop-test`。更大规模的桌面测试和基准脚本见 [性能实测与复现](performance.md)。记录三个独立的数值，分别是地图提交帧率、有新样本的帧率和目标程序自身的帧率。一次限帧 OpenGL 测试中，前两项为 59.95 和 54.61 FPS。另一次对照中，目标首帧从约 2.4 秒延长至 20.1 秒，监视轮包含宿主启动。评估开销时还应比较不限帧的相同工作负载、CPU、工作集和跳批数。

## 常见故障与容易回归的地方

| 现象 | 先做的检查 |
| --- | --- |
| 下载或校验失败 | 对照 `tools/deps.ps1` 检查缓存包的 SHA-256、来源和版本。使用全新源码目录和已校验的包复测。 |
| 采集器崩溃或只写出 128 字节 | 用两种架构的 `probe.exe` 运行原生测试。x64 写入标志占第 31 位，生成立即数时保留 `(int32_t)flags`。检查寄存器恢复、`DR_EMIT_STORE_TRANSLATIONS` 和线程尾批。 |
| 实时图空白或样本很少 | 先用矩阵程序验证，检查运行库是否配套、目标是否主要在 DLL 或子进程工作。对比已处理、已发送、已接收和跳过批次，再试逐条档。 |
| 只在压缩包或离线页面出错 | 重新生成包并运行 `release_test.py` 与独立页面测试。核对运行库、脚本清单、内联摘要和 WebView2 运行时。 |
| PDB 无法解析 | 只对已结束的主模块记录使用 [report.py](../tools/report.py)。保留当时的 EXE 和同目录同名 PDB。v1 记录未存 EXE 摘要，同名且同映像大小也不能证明是同一次构建。 |

## 下一步建议从指令定位到对象字段

[report.js](../ui/report.js) 已能按发出访问的指令归入函数。优化和内联会影响源代码行号。仅凭地址每次增加 24 B，仍无法确定读到的是哪个实体的哪个字段。

建议先在自带的可核对样例中做离线验证，保持现有 v1 记录可读。

1. 选一个布局已知的结构体数组，记录同一次运行中的基址、有效元素数、元素大小、字段偏移和生效区间。明确对象与访存事件如何对时，跨线程只按批次排列时要保留不确定性。
2. 在地址属于有效区间时，用 `地址差 / 元素大小` 的整数商定位数组下标，用余数和访问宽度寻找相交字段。实体 ID 需要额外映射。跨字段访问应显示所有相交字段。
3. 验收数组扩容、地址复用、对象释放和未知布局。旧地址不能沿用过期标签。信息不足时保留地址与指令，并标记归属未知。验证正确后再评估实时标注的成本。

## 提交和分发边界

生成物放在 `build/`、`dist/`、`out/`，本机依赖放在 `.deps/`。提交前逐项看 `git diff --cached --stat` 和 `git diff --cached --check`。忽略规则覆盖 `*.mtrace` 和日志，但任意目录下的 EXE、PDB 和 HTML 报告仍可能进入版本库。报告内嵌完整记录、地址、函数和源文件信息。外部目标、记录和报告留在本地。

仓库内的 [samples.js](../ui/samples.js) 来源是 [matrix.c](../examples/matrix.c)。需要更新样例时，先构建，再执行 `python -B tools/samples.py` 并重新打包。地址和线程号可能随运行变化。对外提供桌面版时使用经过验收的 ZIP，保留依赖许可证。
