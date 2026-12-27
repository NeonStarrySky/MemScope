using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace MemScope
{
    internal sealed partial class MainWindow : Form
    {
        const string Origin = "https://memscope.local";
        const string Page = Origin + "/index.html";
        readonly WebView2 browser = new WebView2();
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 1048576, RecursionLimit = 8 };
        readonly Timer timer = new Timer { Interval = 220 };
        readonly string initialFile;
        string directory, target, targetKey, record, recordKey;
        FileStream source;
        long sourceLength;
        readonly byte[] copyBuffer = new byte[256 * 1024];
        Capture active;
        MonitorSession monitor;
        Rectangle normalBounds;
        Size normalMinimum;
        FormWindowState normalState;
        bool docked;
        bool ready;
        CoreWebView2 Web { get { return browser.CoreWebView2; } }

        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

        internal MainWindow(string file)
        {
            initialFile = file;
            Text = "MemScope  ·  内存访问可视化";
            BackColor = Color.FromArgb(11, 15, 21);
            StartPosition = FormStartPosition.CenterScreen;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            var workArea = Screen.PrimaryScreen.WorkingArea;
            double scale;
            using (var graphics = Graphics.FromHwnd(IntPtr.Zero)) scale = graphics.DpiX / 96.0;
            MinimumSize = new Size(Math.Min(workArea.Width, (int)(960 * scale)),
                                   Math.Min(workArea.Height, (int)(680 * scale)));
            ClientSize = new Size(Math.Min(workArea.Width - 40, (int)(1480 * scale)),
                                  Math.Min(workArea.Height - 68, (int)(900 * scale)));
            if (workArea.Width < 1350 * scale || workArea.Height < 860 * scale)
                WindowState = FormWindowState.Maximized;
            browser.Dock = DockStyle.Fill;
            browser.DefaultBackgroundColor = BackColor;
            browser.AllowExternalDrop = true;
            Controls.Add(browser);
            timer.Tick += Poll;
            Shown += Initialize;
            FormClosing += delegate {
                timer.Stop();
                if (source != null) source.Dispose();
                if (active != null) active.Dispose();
                if (monitor != null) monitor.Dispose();
                active = null;
                browser.Dispose();
            };
#if SMOKE
            PrepareSmoke();
#endif
        }

        async void Initialize(object sender, EventArgs args)
        {
            try
            {
                int dark = 1;
                DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
                directory = LocalFiles.RecordDirectory();
                string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                              "MemScope", "WebView2");
#if SMOKE
                profile = Path.Combine(SmokeRoot, "profile");
                directory = SmokeRoot;
#endif
                var environment = await CoreWebView2Environment.CreateAsync(null, profile);
                await browser.EnsureCoreWebView2Async(environment);
                Web.Settings.IsStatusBarEnabled = false;
                Web.Settings.AreDefaultContextMenusEnabled = false;
                Web.Settings.AreDevToolsEnabled = false;
                Web.Settings.IsWebMessageEnabled = true;
                Web.Settings.AreHostObjectsAllowed = false;
                Web.Settings.IsGeneralAutofillEnabled = false;
                Web.Settings.IsPasswordAutosaveEnabled = false;
                Web.SetVirtualHostNameToFolderMapping("memscope.local",
                    Path.Combine(LocalFiles.Root, "ui"), CoreWebView2HostResourceAccessKind.Deny);
                Web.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e) {
                    if (e.Uri != Page || ready) e.Cancel = true;
                };
                Web.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; };
                Web.WebMessageReceived += OnMessage;
                Web.NavigationCompleted += delegate(object s, CoreWebView2NavigationCompletedEventArgs e) {
                    if (!e.IsSuccess && !ready) Fail("本地界面加载失败。请检查 ui 目录是否完整。");
                };
                Web.Navigate(Page);
            }
            catch (WebView2RuntimeNotFoundException) { Fail("没有找到 Microsoft Edge WebView2 运行时，请安装后重试。"); }
            catch (Exception ex) { Fail("桌面界面无法启动。\n" + ex.Message); }
        }
        void Fail(string error)
        {
#if SMOKE
            FinishSmoke(new Exception(error));
#else
            MessageBox.Show(this, error, "MemScope", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
#endif
        }

        // The WebView pulls one bounded read-only chunk at a time. It cannot
        // name a path, seek the source or request more than a single session.
        void ShareNext(string key)
        {
            if (source == null || recordKey != key || Web.Source != Page) return;
            long offset = source.Position;
            int size = (int)Math.Min(8 * 1024 * 1024, sourceLength - offset);
            try
            {
                using (var shared = Web.Environment.CreateSharedBuffer((ulong)size))
                {
                    using (var dest = shared.OpenStream())
                    {
                        for (int left = size; left > 0; )
                        {
                            int length = Math.Min(copyBuffer.Length, left);
                            LocalFiles.ReadExact(source,copyBuffer,0,length);
                            dest.Write(copyBuffer,0,length);
                            left -= length;
                        }
                    }
                    Web.PostSharedBufferToScript(shared,CoreWebView2SharedBufferAccess.ReadOnly,
                        json.Serialize(new { key=key, offset=offset }));
                }
                if (source.Position >= sourceLength) { source.Dispose(); source = null; }
            }
            catch
            {
                if (source != null) source.Dispose();
                source = null;
                throw;
            }
        }

        void Post(object payload)
        {
            if (!IsDisposed && Web != null) Web.PostWebMessageAsJson(json.Serialize(payload));
        }
        void Error(string message) { Post(new { type="error", text=message, running=active!=null && !active.Ended }); }

        void SelectTarget(string file, bool initial)
        {
            target = targetKey = null;
            string path = Path.GetFullPath(file);
            int bits = LocalFiles.CheckTarget(path);
            target = path;
            targetKey = Guid.NewGuid().ToString("N");
            Post(new { type="target", key=targetKey, path=path, bits=bits, initial=initial });
        }
        void ShowRecord(string file, string warning)
        {
            var info = new FileInfo(file);
            if (!info.Exists || info.Length < 128 || info.Length > LocalFiles.MaxBytes ||
                !String.Equals(info.Extension, ".mtrace", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("请选择有效的 .mtrace 文件。");
            record = info.FullName;
            recordKey = Guid.NewGuid().ToString("N");
            if (source != null) source.Dispose();
            source = LocalFiles.ReadShared(record);
            sourceLength = info.Length;
            Post(new { type="record", key=recordKey, path=record, warning=warning, size=sourceLength });
        }
        void ChooseTarget()
        {
            using (var pick = new OpenFileDialog { Filter = "Windows 程序 (*.exe)|*.exe", CheckFileExists=true,
                                                  RestoreDirectory=true, Title="选择要启动并采集的程序" })
            {
                if (pick.ShowDialog(this) == DialogResult.OK) SelectTarget(pick.FileName, false);
            }
        }
        void SaveRecord()
        {
            using (var save = new SaveFileDialog { Filter="MemScope 记录 (*.mtrace)|*.mtrace",
                DefaultExt="mtrace", FileName=Path.GetFileName(record), RestoreDirectory=true, OverwritePrompt=true })
            {
                if (save.ShowDialog(this) != DialogResult.OK) return;
                if (String.Equals(record,save.FileName,StringComparison.OrdinalIgnoreCase)) return;
                if (!String.Equals(Path.GetExtension(save.FileName),".mtrace",StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("请使用 .mtrace 扩展名。");
                File.Copy(record,save.FileName,true);
                Post(new { type="message", text="记录已保存" });
            }
        }

        void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (e.Source != Page || e.WebMessageAsJson.Length > 32768) return;
            try
            {
                var m = json.Deserialize<Dictionary<string,object>>(e.WebMessageAsJson);
                if (m == null || !m.ContainsKey("action")) return;
                string action = m["action"] as string;
                if (monitor != null)
                {
                    if (action == "dockMonitor" && (string)m["key"] == monitor.Key) {
                        DockMonitor(!docked);
                        Post(new { type="monitorDock", docked=docked });
                        return;
                    }
                    if (action == "endMonitor" && (string)m["key"] == monitor.Key) {
                        monitor.Stop();
                        PollMonitor();
                    }
                    return;
                }
                if (!ready && action != "ready") return;
                switch (action)
                {
                    case "ready":
                        if (ready) break;
                        ready = true;
                        Post(new { type="config", directory=directory });
                        if (!String.IsNullOrEmpty(initialFile))
                        {
                            if (initialFile.EndsWith(".exe",StringComparison.OrdinalIgnoreCase))
                                SelectTarget(initialFile,true);
                            else ShowRecord(initialFile,null);
                        }
#if SMOKE
                        BeginInvoke((Action)RunSmoke);
#endif
                        break;
                    case "choose":
                        if (active == null) BeginInvoke((Action)delegate {
                            try { ChooseTarget(); } catch (Exception ex) { Error(ex.Message); }
                        });
                        break;
                    case "dropTarget":
                        if (active == null && e.AdditionalObjects != null && e.AdditionalObjects.Count == 1)
                        {
                            var file = e.AdditionalObjects[0] as CoreWebView2File;
                            if (file != null) SelectTarget(file.Path,true);
                        }
                        break;
                    case "example":
                        if (active == null) SelectTarget(Path.Combine(LocalFiles.Root,"examples","matrix.exe"),false);
                        break;
                    case "monitor":
                        if (active != null || source != null || targetKey == null || targetKey != (string)m["target"])
                            throw new InvalidOperationException("请先结束当前采集并重新选择程序。");
                        monitor = new MonitorSession(Web,target,(string)m["args"],(bool)m["console"],(int)m["rate"]);
                        timer.Interval = 12;
                        timer.Start();
                        break;
                    case "start":
                        if (active != null) throw new InvalidOperationException("已有采集任务在运行。");
                        if (targetKey == null || targetKey != (string)m["target"])
                            throw new InvalidOperationException("请重新选择程序。");
                        active = new Capture(target,(string)m["args"],(int)m["limit"],(int)m["skip"],
                                             (bool)m["libraries"],(bool)m["console"],directory,(bool)m["manual"]);
                        Post(new { type="begin", name=active.Name, waiting=active.Waiting });
                        timer.Start();
                        break;
                    case "beginRecording":
                        if (active != null) {
                            active.BeginRecording();
                            Post(new { type="recording", name=active.Name });
                        }
                        break;
                    case "stop":
                        if (active != null) active.Stop();
                        break;
                    case "read":
                        ShareNext((string)m["key"]);
                        break;
                    case "cancelRead":
                        if (source != null && recordKey == (string)m["key"])
                        {
                            source.Dispose();
                            source = null;
                        }
                        break;
                    case "reopen":
                        if (active == null && recordKey != null && recordKey == (string)m["key"])
                            ShowRecord(record, null);
                        break;
                    case "save":
                        if (recordKey != null && recordKey == (string)m["key"])
                            BeginInvoke((Action)delegate {
                                try { SaveRecord(); } catch (Exception ex) { Error(ex.Message); }
                            });
                        break;
                    case "folder":
                        if (recordKey != null && recordKey == (string)m["key"])
                            Process.Start(new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"), "/select," + MemScope.Capture.Quote(record)) { UseShellExecute=false });
                        break;
                }
            }
            catch (Exception ex) { Error(ex.Message); }
        }

        void DockMonitor(bool on)
        {
            if (docked == on) return;
            if (on) {
                var area = Screen.FromControl(this).WorkingArea;
                double scale;
                using (var g = CreateGraphics()) scale = g.DpiX / 96.0;
                normalState = WindowState;
                normalBounds = normalState == FormWindowState.Normal ? Bounds : RestoreBounds;
                normalMinimum = MinimumSize;
                int width = Math.Min(area.Width, (int)(732 * scale));
                WindowState = FormWindowState.Normal;
                MinimumSize = new Size(width, Math.Min(area.Height, (int)(625 * scale)));
                Bounds = new Rectangle(area.Right-width, area.Top, width, area.Height);
                TopMost = true;
            } else {
                TopMost = false;
                WindowState = FormWindowState.Normal;
                MinimumSize = normalMinimum;
                Bounds = normalBounds;
                WindowState = normalState;
            }
            docked = on;
        }
        void PollMonitor()
        {
            string message;
            try {
                monitor.Poll();
                if (!monitor.Ended) return;
                message = monitor.Warning;
            } catch (Exception ex) { message = ex.Message; }
            timer.Stop();
            timer.Interval = 220;
            string key = monitor.Key;
            monitor.Dispose();
            monitor = null;
            DockMonitor(false);
            Post(new { type="monitorEnd", key=key, warning=message });
        }
        void Poll(object sender, EventArgs e)
        {
            if (monitor != null) { PollMonitor(); return; }
            if (active == null) return;
            bool completed = false;
            try
            {
                var preview = active.Poll();
                if (!active.Ended)
                {
                    Post(new { type="progress", count=active.Count, limit=active.Limit,
                               elapsed=active.Timer.ElapsedMilliseconds, preview=preview });
                    return;
                }
                completed = true;
                ShowRecord(active.PathName,active.Warning);
            }
            catch (Exception ex)
            {
                completed = true;
                Post(new { type="error", text=ex.Message, running=false });
            }
            finally
            {
                if (completed)
                {
                    timer.Stop();
                    active.Dispose();
                    active = null;
                }
            }
        }
    }

    internal static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainWindow(args.Length == 1 ? args[0] : null));
        }
    }
}
