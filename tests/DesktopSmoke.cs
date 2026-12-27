// Compiled only into build/desktop-test by tools/build.ps1 -Smoke.
using Microsoft.Web.WebView2.Core;
using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MemScope
{
    internal sealed partial class MainWindow
    {
        static readonly string SmokeRoot = Path.Combine(LocalFiles.Root, "test-output");
        static readonly string SmokeLog = Path.Combine(SmokeRoot, "desktop-test.log");
        readonly Timer watchdog = new Timer { Interval = 60000 };
        bool finished;
        static void Log(string line)
        {
            File.AppendAllText(SmokeLog, line + Environment.NewLine, Encoding.UTF8);
        }
        void PrepareSmoke()
        {
            Directory.CreateDirectory(SmokeRoot);
            File.WriteAllText(SmokeLog, "Starting desktop test\n", Encoding.UTF8);
            ShowInTaskbar = false;
            Opacity = MonitorDir == null ? 0 : 1;
            if (MonitorDir != null) watchdog.Interval = 210000;
            if (!String.IsNullOrEmpty(Environment.GetEnvironmentVariable("MEMSCOPE_LARGE")))
                watchdog.Interval = 240000;
            watchdog.Tick += delegate { FinishSmoke(new TimeoutException("Desktop smoke timeout")); };
            watchdog.Start();
        }
        void FinishSmoke(Exception error)
        {
            if (finished) return;
            finished = true;
            watchdog.Stop();
            Environment.ExitCode = error == null ? 0 : 1;
            Log(error == null ? "PASS" : "FAIL " + error.ToString());
            Close();
        }
        async Task WaitFor(string condition)
        {
            var clock = Stopwatch.StartNew();
            while (clock.ElapsedMilliseconds < 50000)
            {
                if (await Web.ExecuteScriptAsync("Boolean(" + condition + ")") == "true") return;
                await Task.Delay(70);
            }
            string snapshot = await Web.ExecuteScriptAsync(
                "JSON.stringify({text:document.body.innerText.slice(0,1500),url:location.href,busy:S.busy,pos:S.pos,live:S.live})");
            throw new TimeoutException(condition + " " + snapshot);
        }
        async Task Snapshot(string name)
        {
            using (var file = File.Create(Path.Combine(SmokeRoot, name + ".png")))
                await Web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, file);
        }
        async void RunSmoke()
        {
            try
            {
                await WaitFor("S.frame && S.index.n===32768 && !S.busy && !pending");
                if (MonitorDir != null) {
                    await RunMonitor();
                    FinishSmoke(null);
                    return;
                }
                Log("Sample: " + await Web.ExecuteScriptAsync("paint.backend+' '+S.frame.pos"));
                await Snapshot("intro");
                await Web.ExecuteScriptAsync("$('capture').click(); $('tryExample').click()");
                await WaitFor("target && target.bits===64 && !$('run').disabled");
                await Snapshot("capture");
                await Web.ExecuteScriptAsync(@"
                    host.addEventListener('message', function cancelOnce(e){
                        if(e.data.type!=='record') return;
                        host.removeEventListener('message',cancelOnce);
                        $('cancelLoad').click();
                    });");
                await Web.ExecuteScriptAsync("$('args').value='16 12'; $('run').click()");
                await WaitFor("!S.live && !incoming && !$('reopen').hidden");
                await Web.ExecuteScriptAsync("$('reopen').click()");
                await WaitFor("S.source?.key && !S.live && !S.busy && !pending && S.index.n>393216");
                Log("Cancelled transfer and reopened original record");
                Log("Desktop x64 example: " + await Web.ExecuteScriptAsync("S.index.meta"));
                await Snapshot("result");
                await Web.ExecuteScriptAsync("$('capture').click()");
                SelectTarget(Path.GetFullPath(Path.Combine(LocalFiles.Root,"..","x86","probe.exe")), false);
                await WaitFor("target && target.bits===32 && !$('run').disabled");
                await Web.ExecuteScriptAsync("$('args').value='s 40'; $('manual').click(); $('run').click()");
                await WaitFor("S.live && !$('beginRecording').hidden && !$('waiting').hidden");
                await Task.Delay(500);
                if (active == null || !active.Waiting || active.Count != 0)
                    throw new InvalidOperationException("Manual recording started early");
                await Snapshot("waiting");
                await Web.ExecuteScriptAsync("$('beginRecording').click()");
                await WaitFor("S.source?.live && S.live && S.index.meta.bits===32 && !pending");
                Log("Live x86 preview: " + await Web.ExecuteScriptAsync("S.index.meta"));
                await WaitFor("!$('freeze').hidden && $('previous').disabled && $('scale').disabled");
                await Snapshot("live");
                await Web.ExecuteScriptAsync("$('freeze').click()");
                await WaitFor("S.frozen && !S.busy && !pending && S.frame?.pos>1 && !$('scale').disabled");
                await Web.ExecuteScriptAsync("globalThis.frozenAt=S.source.offset; globalThis.held=S.frame.pos; $('previous').click()");
                await WaitFor("!pending && S.frame?.pos===held-1");
                await Web.ExecuteScriptAsync("lock(cellFor(S.frame.current.addr,S.view,S.index.map))");
                await WaitFor("S.frame?.match?.count && !pending && S.frame.pos===held-1 && latest.count>frozenAt+held");
                await WaitFor("S.source.offset===frozenAt && S.frame.pos===held-1");
                Log("Preview frozen, capture advanced: " + await Web.ExecuteScriptAsync("[frozenAt+held,latest.count]"));
                await Snapshot("paused");
                await Web.ExecuteScriptAsync("$('freeze').click()");
                await WaitFor("!S.frozen && !pending && S.source.offset>frozenAt && S.frame?.pos===8192");
                await Web.ExecuteScriptAsync("$('stop').click()");
                await WaitFor("S.source?.key && !S.live && !S.busy && !pending && S.index.meta.status===3 && S.index.meta.bits===32 && S.index.meta.manual");
                Log("Manual stop x86: " + await Web.ExecuteScriptAsync("S.index.meta"));
                await Web.ExecuteScriptAsync("$('capture').click(); $('tryExample').click()");
                await WaitFor("target && target.bits===64 && !$('run').disabled");
                await Web.ExecuteScriptAsync("$('args').value='128 10'; $('cap').value='100000'; $('run').click()");
                await WaitFor("S.source?.key && !S.live && !S.busy && !pending && S.index.n===100000 && S.index.meta.status===2");
                Log("Limit: " + await Web.ExecuteScriptAsync("S.index.meta"));
                int repeat;
                if (!int.TryParse(Environment.GetEnvironmentVariable("MEMSCOPE_LARGE"), out repeat))
                    repeat = 0;
                if (repeat > 0)
                {
                    await Web.ExecuteScriptAsync(@"
                        globalThis.times = {};
                        host.addEventListener('message',e=>{
                            if(e.data.type==='record') times.record = performance.now();
                        });
                        host.addEventListener('sharedbufferreceived',e=>{
                            if(!incoming) times.transfer = performance.now();
                        });
                        const actualPaint = paintFrame;
                        paintFrame = () => {
                            actualPaint();
                            if (times.transfer && !times.done && S.frame?.pos===10000000 && !S.live)
                                times.done = performance.now();
                        };
                    ");
                }
                for (int pass = 0; pass < Math.Min(4,repeat); ++pass)
                {
                    await Web.ExecuteScriptAsync("$('capture').click(); $('tryExample').click()");
                    await WaitFor("target && target.bits===64 && !$('run').disabled");
                    Stopwatch timer = Stopwatch.StartNew();
                    await Web.ExecuteScriptAsync("$('args').value='16 310'; $('cap').value='10000000'; globalThis.times={start:performance.now()}; $('run').click()");
                    await WaitFor("times.done && S.source?.key && !S.live && !S.busy && !pending && S.index.n===10000000 && S.frame?.pos===S.index.n");
                    Log("10M round " + (pass+1) + ", UI poll " + timer.ElapsedMilliseconds + " ms: " +
                        await Web.ExecuteScriptAsync(@"({
                            launch_to_record:Math.round(times.record-times.start),
                            transfer:Math.round(times.transfer-times.record),
                            index:Math.round(S.perf.index),
                            start_to_frame:Math.round(times.done-times.start)
                        })"));
                    await Web.ExecuteScriptAsync("seek(6123456)");
                    await WaitFor("S.frame.pos===6123456 && S.frame.reads+S.frame.writes===S.frame.pos");
                    if (pass == 0) await Snapshot("large");
                    // The 240 MB fixture is generated and owned by this smoke process.
                    if (Path.GetDirectoryName(record) == SmokeRoot && new FileInfo(record).Length == 240000128)
                        File.Delete(record);
                }
                await MonitorControls();
                FinishSmoke(null);
            }
            catch (Exception ex) { FinishSmoke(ex); }
        }

        static readonly string MonitorDir = Environment.GetEnvironmentVariable("MEMSCOPE_MONITOR_CWD");

        async Task MonitorControls()
        {
            await Web.ExecuteScriptAsync("$('monitor').click()");
            SelectTarget(Path.GetFullPath(Path.Combine(LocalFiles.Root,"..","x86","probe.exe")),false);
            await WaitFor("target?.bits===32 && !$('run').disabled && !$('monitorSettings').hidden");
            await Web.ExecuteScriptAsync("$('args').value='s 80'; $('sampling').value='8';$('run').click()");
            await WaitFor("Monitor.current?.data.count>512 && Monitor.current.data.pages.length");
            await Web.ExecuteScriptAsync("$('moDock').click()");
            await WaitFor("$('moDock').getAttribute('aria-pressed')==='true'");
            if (!docked || !TopMost) throw new Exception("Docking failed");
            await Task.Delay(200);
            await Snapshot("monitor-docked");
            await Web.ExecuteScriptAsync("$('moDock').click()");
            await WaitFor("$('moDock').getAttribute('aria-pressed')==='false'");
            if (docked || TopMost) throw new Exception("Window not restored");
            await Web.ExecuteScriptAsync("$('moPause').click();globalThis.atFreeze=Monitor.current.data.count; $('moMore').click();$('moWrite').click()");
            await Task.Delay(400);
            await WaitFor("Monitor.current.paused && Monitor.current.data.count===atFreeze && Monitor.current.data.focus!=null && Monitor.current.data.op===2");
            await Web.ExecuteScriptAsync("$('moFit').click(); $('moPause').click()");
            await WaitFor("Monitor.current.data.count>atFreeze && !Monitor.current.paused");
            await Web.ExecuteScriptAsync("$('moFinish').click()");
            await WaitFor("Monitor.current.ended && !$('moReplay').disabled");
            await Web.ExecuteScriptAsync("$('moReplay').click()");
            await WaitFor("!Monitor.current && !S.live && !S.busy && !pending && S.source.sample===8 && S.frame.pos>0 && S.index.meta.bits===32");
            Log("Real-time buffer, freeze/resume, zoom/filter, stop and replay: OK");
        }

        async Task RunMonitor()
        {
            int rate = int.Parse(Environment.GetEnvironmentVariable("MEMSCOPE_MONITOR_RATE"));
            if (rate != 1 && rate != 8 && rate != 64) throw new ArgumentException("rate");
            await WaitFor("target && dialog.open && !$('run').disabled");
            await Web.ExecuteScriptAsync("$('useMonitor').click(); $('sampling').value='"+rate+"'; $('run').click()");
            await WaitFor("Monitor.current || !$('problem')?.hidden && $('problem')?.innerText");
            if (monitor == null) throw new InvalidOperationException(await Web.ExecuteScriptAsync("document.body.innerText"));
            var wait = Stopwatch.StartNew();
            while (monitor != null && monitor.Pid == 0 && wait.ElapsedMilliseconds < 60000) await Task.Delay(40);
            if (monitor == null || monitor.Pid == 0) throw new InvalidDataException("Missing stream header");
            File.WriteAllText(Path.Combine(MonitorDir,"pid.txt"),monitor.Pid.ToString());
            string output = Path.Combine(MonitorDir,"stdout.log");
            string stats = Path.Combine(MonitorDir,"map.jsonl");
            bool measuring = false, saved = false;
            bool fixtureRequested = Environment.GetEnvironmentVariable("MEMSCOPE_MONITOR_FIXTURE") == "1";
            BinaryWriter fixture = null;
            var watch = Stopwatch.StartNew();
            await Web.ExecuteScriptAsync("globalThis.errs=[]; window.addEventListener('error',e=>errs.push(e.message));");
            while (monitor != null)
            {
                if (!measuring && File.Exists(output)) {
                    try { measuring = File.ReadAllText(output).Contains("heartbeat: frame=181,"); } catch (IOException) {}
                    if (measuring) watch.Restart();
                }
                string data = await Web.ExecuteScriptAsync(@"(()=>{
                  const s=Monitor.current,d=s.data;
                  return {at:performance.now(),frames:s.frames,active:d.framesWithData,render:Monitor.backend,
                    count:d.count,read:d.reads,write:d.writes,total:d.total,sent:d.sent,pages:d.pages.length,
                    loss:d.skipped+d.producerSkipped,invalid:d.invalid,fps:s.fps,errors:errs,missed:d.missed};
                })()");
                if (measuring && fixture == null && !File.ReadAllText(output).Contains("render loop exited at frame"))
                    File.AppendAllText(stats,data+Environment.NewLine);
                if (measuring && !saved && watch.ElapsedMilliseconds>9800) {
                    using (var file = File.Create(Path.Combine(MonitorDir,"live.png")))
                        await Web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,file);
                    saved=true;
                }
                if (monitor != null && fixtureRequested && fixture == null && measuring && watch.ElapsedMilliseconds>15200) {
                    monitor.BeginFixture();
                    fixture=monitor.Fixture;
                }
                await Task.Delay(240);
            }
            if (fixture != null) using (fixture)
                using (var file=File.Create(Path.Combine(MonitorDir,"preview.bin")))
                    ((MemoryStream)fixture.BaseStream).WriteTo(file);
            await WaitFor("Monitor.current.ended && Monitor.current.data.count>0");
            Log(await Web.ExecuteScriptAsync("[$('moAlert').innerText,Monitor.current.frames,Monitor.current.data.count,errs]"));
            await Web.ExecuteScriptAsync("$('moReplay').click()");
            await WaitFor("!S.busy && S.source.sample && S.index.n>0 && !pending");
            Log(await Web.ExecuteScriptAsync("S.index.meta"));
            await Task.Delay(750);
        }
    }
}
