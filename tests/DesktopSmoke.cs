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
            while (clock.ElapsedMilliseconds < 10000)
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
                await Web.ExecuteScriptAsync("$('args').value='16 12'; $('run').click()");
                await WaitFor("S.source?.key && !S.live && !S.busy && !pending && S.index.n>393216");
                Log("Desktop x64 example: " + await Web.ExecuteScriptAsync("S.index.meta"));
                await Snapshot("result");
                await Web.ExecuteScriptAsync("$('capture').click()");
                SelectTarget(Path.GetFullPath(Path.Combine(LocalFiles.Root,"..","x86","probe.exe")), false);
                await WaitFor("target && target.bits===32 && !$('run').disabled");
                await Web.ExecuteScriptAsync("$('args').value='s'; $('run').click()");
                await WaitFor("S.source?.live && S.live && S.index.meta.bits===32 && !pending");
                Log("Live x86 preview: " + await Web.ExecuteScriptAsync("S.index.meta"));
                await Snapshot("live");
                await Web.ExecuteScriptAsync("$('stop').click()");
                await WaitFor("S.source?.key && !S.live && !S.busy && !pending && S.index.meta.status===3 && S.index.meta.bits===32");
                Log("Manual stop x86: " + await Web.ExecuteScriptAsync("S.index.meta"));
                await Web.ExecuteScriptAsync("$('capture').click(); $('tryExample').click()");
                await WaitFor("target && target.bits===64 && !$('run').disabled");
                await Web.ExecuteScriptAsync("$('args').value='128 10'; $('cap').value='100000'; $('run').click()");
                await WaitFor("S.source?.key && !S.live && !S.busy && !pending && S.index.n===100000 && S.index.meta.status===2");
                Log("Limit: " + await Web.ExecuteScriptAsync("S.index.meta"));
                FinishSmoke(null);
            }
            catch (Exception ex) { FinishSmoke(ex); }
        }
    }
}
