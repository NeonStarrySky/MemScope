# MemScope 性能实测与复现

2026-12-27 在单台 Windows 11 x64 机器测试。处理器为 Core i7-13620H，系统可见内存约 15.65 GiB。测试程序是随附的 `matrix.exe`，以 16 × 16 小块转置两份 128 × 128 矩阵。选择主模块指令，不跳过事件。结果描述这一种负载，其他程序、磁盘、图形驱动和系统负载会影响速度。

## 从点击开始到拿到地图

用隐藏的实际桌面窗口连续测试三轮。参数 `16 310`，单轮上限 10,000,000 条，文件大小为 240,000,128 字节。计时从点击“开始采集”到提交完整记录的第一帧。各阶段以毫秒表示。

| 轮次 | 启动、采集至收到完成消息 | 传输 | 校验和建索引 | 总计 |
| --- | ---: | ---: | ---: | ---: |
| 1 | 985 | 1,988 | 2,868 | 5,967 |
| 2 | 969 | 1,220 | 2,917 | 5,217 |
| 3 | 965 | 1,297 | 2,515 | 4,903 |

三轮总时间中位数为 **5.22 秒**。总计还包含启动后台计算、传递消息和界面绘制。每轮都核对了 1,000 万条总数，再跳至第 6,123,456 条，验证累计读写数之和。桌面测试同时验证取消传输后重开原文件、多批实时预览、暂停画面时采集继续和手动停止。

**波动和限制**　开发期间同规模的独立测试中，有一轮耗时 20.78 秒，其中索引约 15.54 秒，另有一次在生成时间轴时超过自测的 50 秒等待上限。后续单轮耗时 5.29 秒。未能确认慢轮的唯一原因，表中只列加入分段计时后最后一次完整的连续三轮。程序本身没有 50 秒加载上限。建议从 100 万次开始，在需要更长历史时才提高限额。

## 采集对目标程序的影响

每种规模先直接运行一次预热，再交替执行原程序和开启采集的程序各三次，核对退出码、计算结果以及记录长度。下表为进程启动至退出的中位数，包含采集器启动和写盘。有效速率按记录条数除以这段总耗时计算。直接运行的基线也包含进程启动和样例初始化。

| 上限 | 直接运行 | 开启采集 | 耗时比 | 有效速率 |
| --- | ---: | ---: | ---: | ---: |
| 100 万条 | 61.51 ms | 626.48 ms | 10.2 倍 | 160 万条/秒 |
| 1,000 万条 | 62.46 ms | 844.29 ms | 13.5 倍 | 1,184 万条/秒 |

两种规模下开启采集的三次时间分别是 626.48、719.30、573.65 ms 和 901.77、844.29、787.73 ms。记录上限只限制写出的事件数。程序可能在达到上限后继续执行。这组数据无法推算真实内存带宽。

## 浏览器回放和计算成本

在独立的无界面 Edge 159.0.4402.78 窗口中打开本地页面，视口 1440 × 900，使用 WebGL 2，测试环境允许软件渲染。每份来自一次新的采集。载入计时从文件选择变更开始，到提交完整地图的第一帧。循环回放 3.2 秒，速度设为每秒 100 万次访问。只计每个动画回调中看到的不同访问位置，显示器的实际呈现帧率可能更低。

| 记录 | 打开至首帧 | 其中建索引 | 每秒观察到的不同画面 | 帧间隔 p95 |
| --- | ---: | ---: | ---: | ---: |
| 100 万条 | 462 ms | 184 ms | 143 | 8.4 ms |
| 1,000 万条 | 3,668 ms | 2,730 ms | 128 | 7.9 ms |

另用 Node.js 24.19.0 单独测试同一份索引代码。每个规模测 160 次总览跳转、160 次最近 16,384 条窗口、20 次中间位置平移和 12 次锁定。p95 指按耗时排序后取约 95% 位置的样本。这些数值只包括后台计算，未计入图形渲染、页面更新和磁盘读取。常驻内存是测试末尾整个 Node 进程的值，桌面版还要计入 WebView2 等开销。

| 记录 | 索引 | 总览跳转 p95 | 近期窗口 p95 | 平移 p95 | 锁定 p95 | 末尾常驻内存 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 万条 | 199 ms | 1.46 ms | 0.84 ms | 2.47 ms | 0.57 ms | 79 MiB |
| 1,000 万条 | 1,624 ms | 2.86 ms | 0.79 ms | 3.10 ms | 1.96 ms | 319 MiB |

## 实现取舍

- 采集器使用 [DynamoRIO](https://dynamorio.org/API_samples.html) 的用户态插桩机制。每线程用 [drx 缓冲区](https://dynamorio.org/group__drx.html) 批量提交。地址、指令位置、方向和长度在执行前写入，线程号在批量提交时补上。写入标记使用有符号 32 位立即数，保留已生成代码的地址翻译信息，覆盖了开发中 x64 写入指令编码和采集结束切换的崩溃回归。
- 采集中每约 220 ms 检查进度，只传最近至多 8,192 条。完成后用 [WebView2 只读共享缓冲区](https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2.postsharedbuffertoscript) 分块传输，每次最多 8 MiB，一次只请求一块。
- Web Worker 校验文件并建立索引。总览按地址紧排，从 4 KiB 区块开始，地址高度分散时合并区块，保留原始地址用于放大。大记录会按地址分桶，分开存储读写的序号。累计地图缓存约 128 个检查点，近期窗口只处理指定长度。
- 地图固定为 64 × 32 格，以纹理批量绘制，指针和选中标记独立叠加。WebGL 2 不可用时切换到 Canvas 2D。快速拖动时只保留最新请求，避免旧帧排队。

## 从源码构建

在项目根目录使用 64 位 PowerShell。需要带 C++ 桌面开发工具和 Windows SDK 的 Visual Studio、CMake 3.20 或以上、Ninja、.NET Framework 4.8 和 WebView2。首次构建会下载 [DynamoRIO Windows 11.92.20811](https://github.com/DynamoRIO/dynamorio/releases/tag/cronbuild-11.92.20811) 和 [WebView2 SDK 1.0.4443.33](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4443.33)，按 `tools/deps.ps1` 固定的 SHA-256 校验到 `.deps`。分发包附带所用组件的许可证。用户运行发行包无需这些构建工具。

```powershell
pwsh -File .\tools\build.ps1 -Package
```

输出为 `dist\MemScope`、`dist\MemScope-Windows-x64.zip` 和独立的 `dist\MemScope-Viewer.html`。本地修改界面后可加 `-SkipNative` 跳过已编译的原生组件。需要重新生成内置实测示例时，先构建，执行 `python -B tools/samples.py`，再构建一次。因系统分配地址和线程号不同，重新生成的示例二进制内容可能不同。

## 持续监视的测量

实时监视单独使用两块固定大小的共享内存，分别连接采集器和只读 WebView2 地图。每块包含 12 KiB 控制区和 6 MiB 数据区。每个槽位先标为写入中，写完才发布序号。接收端在复制前后核对序号。轻量、精细和逐条模式分别使用 1,024、512、256 个槽位，容量分别为 64、512、1,024 个样本每槽。数据过快时丢弃过期批次，避免目标等待地图。单独的快照缓存保留最近 131,072 个已收到的样本。

轻量模式在一个有 60 帧上限的本地 x64 OpenGL 应用上测试，程序含 1,000 个精灵。目标窗口隐藏，桌面监视窗口可见，使用 WebGL 2。进入第 181 帧后，15.3636 秒内地图提交 921 帧，约 59.95 FPS。其中 839 帧收到了新样本，约 54.61 帧每秒。计数器增量为 5,752,448 个样本，跳过 0 批。衰减帧也需要绘制。上述统计不保证显示器实际呈现了每一帧。

另一组同机测试每轮预热后测约 12 秒。原生运行与轻量监视的应用帧率分别为 59.57、59.67 FPS。目标进程平均占用约 0.69、0.80 个逻辑核心，工作集中位数约 113、253 MiB。两轮从启动测试到首帧分别约 2.4、20.1 秒，监视轮包括桌面宿主启动。CPU 与内存数据不含监视器及其 WebView2 渲染进程。启动开销明显，限帧和负载波动会掩盖耗时差异。本次结果无法代表无帧率上限的应用。

## 复现实验

以下命令仅用于源码工作区。测试用到 Node.js、Python 3.12 和已安装的 Microsoft Edge。浏览器测试还需 Python 包 `playwright`。脚本默认使用独立测试窗口或无界面模式，不使用日常浏览器会话。请预留至少 1 GiB 空闲磁盘，分开运行压力测试。

```powershell
node --test --test-reporter=spec tests/engine.test.js tests/stream.test.js
python -B -X utf8 tests/stream_test.py
python -B -X utf8 tests/monitor_ui.py
python -B -X utf8 tests/monitor_ui.py --cpu
python -B tests/native_test.py
python -B -X utf8 tests/release_test.py
python -B -X utf8 tests/ui_test.py --document dist/MemScope/ui/index.html
python -B -X utf8 tests/ui_test.py --cpu --document dist/MemScope/ui/index.html
python -B -X utf8 tests/ui_test.py --document dist/MemScope-Viewer.html
python -B -X utf8 tests/bench.py
python -B -X utf8 tests/interactive_bench.py
```

可选的 `python -B -X utf8 tests/installed_test.py` 只用 Windows 的 32 位和 64 位 `sort.exe /?`，以及可用时的 `node.exe --version`。它比较程序文件摘要、标准输出和退出码。

```powershell
pwsh -File .\tools\build.ps1 -SkipNative -Smoke
$env:MEMSCOPE_LARGE = '3'
$app = Start-Process -FilePath "$PWD\build\desktop-test\MemScope.exe" -WindowStyle Hidden -PassThru -Wait
Get-Content -LiteralPath build/desktop-test/test-output/desktop-test.log
if ($app.ExitCode) { throw '桌面版自测失败' }
```

桌面自测入口只编译进 `build/desktop-test`。可不设置 `MEMSCOPE_LARGE` 跳过千万条测试。性能脚本会将结果写到 `build/bench.json`、`build/interactive.json`，桌面自测的日志和截图保存在 `build/desktop-test/test-output`。
