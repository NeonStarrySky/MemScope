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
            Opacity = 0;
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
                FinishSmoke(null);
            }
            catch (Exception ex) { FinishSmoke(ex); }
        }
    }
}
