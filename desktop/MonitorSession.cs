using Microsoft.Web.WebView2.Core;
using System;
using System.Diagnostics;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Runtime.InteropServices;
using System.Threading;

namespace MemScope
{
    // Private per-run, pagefile-backed mailbox. No source path or raw HANDLE
    // crosses into script. A second, read-only ring isolates WebView from the
    // producer. The UI thread only copies bounded, fully published slots.
    internal sealed class MonitorSession : IDisposable
    {
        const int Stride = 24, Page = 12288, Size = Page + 262144 * Stride;
        readonly byte[] scratch = new byte[1024 * Stride];
        readonly int mask, batchSize, slotBytes;
        readonly MemoryMappedFile memory;
        readonly MemoryMappedViewAccessor source;
        readonly CoreWebView2SharedBuffer display;
        readonly IntPtr dest;
        readonly Stopwatch clock = Stopwatch.StartNew();
        readonly Process runner;
        internal readonly string Key = Guid.NewGuid().ToString("N");
        internal readonly int Bits, Rate;
        internal readonly string Name;
        uint seen, sent, skipped;
        long heartbeat;
        bool ready, stopped;
        internal bool Ended { get; private set; }
        internal string Warning { get; private set; }
        internal int Pid { get { return source.ReadInt32(24); } }
        internal long Count { get { return source.ReadInt64(136); } }
#if SMOKE
        // Optional bounded fixture for replay tests. Never compiled into releases.
        internal BinaryWriter Fixture;
        internal void BeginFixture()
        {
            Fixture = new BinaryWriter(new MemoryStream(80 * 1024 * 1024));
            source.ReadArray(0, scratch, 0, 128);
            Fixture.Write(scratch, 0, 128);
        }
#endif

        internal MonitorSession(CoreWebView2 web, string exe, string args, bool console, int rate)
        {
            Bits = LocalFiles.CheckTarget(exe);
            Name = Path.GetFileName(exe);
            if (rate != 1 && rate != 8 && rate != 64) throw new ArgumentException("无效的采样间隔。");
            if (args.Length > 4096 || args.IndexOfAny(new[] { '\0', '\r', '\n' }) >= 0)
                throw new ArgumentException("命令行参数无效。");
            Rate = rate;
            mask = rate == 1 ? 255 : rate == 8 ? 511 : 1023;
            batchSize = rate == 1 ? 1024 : 4096 / rate;
            slotBytes = batchSize * Stride;
            string root = Path.Combine(LocalFiles.Root, "runtime");
            string tool = Path.Combine(root, "bin" + Bits, "drrun.exe");
            string client = Path.Combine(root, Bits == 64 ? "x64" : "x86", "mscope.dll");
            if (!File.Exists(tool) || !File.Exists(client) || root.Contains(";"))
                throw new FileNotFoundException("请将完整的监视组件放在路径不含分号的本地目录。");
            string name = @"Local\MemScope-" + Key;
            try
            {
                memory = MemoryMappedFile.CreateNew(name, Size, MemoryMappedFileAccess.ReadWrite);
                source = memory.CreateViewAccessor();
                source.Write(156, 1);
                display = web.Environment.CreateSharedBuffer(Size);
                dest = display.Buffer;
                var command = "-quiet -no_follow_children -msgbox_mask 0 -stderr_mask 63 -c " +
                    Capture.Quote(client) + " " + Capture.Quote(name) + " stream " + rate + " -- " + Capture.Quote(exe);
                if (!String.IsNullOrWhiteSpace(args)) command += " " + args;
                var info = new ProcessStartInfo(tool, command) {
                    UseShellExecute = false, CreateNoWindow = !console,
                    WorkingDirectory = Path.GetDirectoryName(exe)
                };
#if SMOKE
                string testDir = Environment.GetEnvironmentVariable("MEMSCOPE_MONITOR_CWD");
                if (!String.IsNullOrEmpty(testDir)) {
                    info.WorkingDirectory = testDir;
                    info.RedirectStandardOutput = true;
                    info.RedirectStandardError = true;
                    info.WindowStyle = ProcessWindowStyle.Hidden;
                }
#endif
                runner = Process.Start(info);
                if (runner == null) throw new InvalidOperationException("无法启动监视程序。");
#if SMOKE
                if (info.RedirectStandardOutput) {
                    runner.OutputDataReceived += delegate(object sender, DataReceivedEventArgs line) {
                        if (line.Data != null) File.AppendAllText(Path.Combine(testDir,"stdout.log"), line.Data + Environment.NewLine);
                    };
                    runner.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs line) {
                        if (line.Data != null) File.AppendAllText(Path.Combine(testDir,"stderr.log"), line.Data + Environment.NewLine);
                    };
                    runner.BeginOutputReadLine();
                    runner.BeginErrorReadLine();
                }
#endif
                web.PostSharedBufferToScript(display, CoreWebView2SharedBufferAccess.ReadOnly,
                    new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(
                        new { monitor=true, key=Key, name=Name, bits=Bits, rate=rate }));
            }
            catch { Dispose(); throw; }
        }

        internal void Stop()
        {
            stopped = true;
            source.Write(128, 1);
        }

        internal void Poll()
        {
            long ms = clock.ElapsedMilliseconds;
            if (ms >= heartbeat) {
                source.Write(156, (int)(ms / 1000 + 2));
                heartbeat = ms + 1000;
            }
            bool exited = runner.HasExited;
            int status = source.ReadInt32(28);
            uint head = source.ReadUInt32(132);
            if (!ready && (head != 0 || status != 0 || source.ReadUInt32(152) != 0))
            {
                source.ReadArray(0, scratch, 0, 128);
                if (System.Text.Encoding.ASCII.GetString(scratch, 0, 8) == "MSCOPE01"
                    && BitConverter.ToInt32(scratch, 16) == Bits && BitConverter.ToInt32(scratch, 12) == Stride)
                {
                    Marshal.Copy(scratch, 0, dest, 128);
                    ready = true;
                }
                else if (head != 0 || status != 0) throw new InvalidDataException("实时数据头异常，请检查采集器版本。");
            }
            // Never let the monitor back-pressure the target. Keep the newest
            // slots on overload, publishing a visible skipped-batch counter.
            uint pending = unchecked(head - seen);
            if (head < seen) --pending; // native reserves zero as the torn-slot marker
            uint budget = Rate == 1 ? 128u : (uint)(mask + 1);
            if (pending > budget) {
                skipped += pending - budget;
                seen = unchecked(head - budget);
            }
            while (seen != head)
            {
                uint seq = unchecked(++seen);
                if (seq == 0) continue;
                int slot = (int)(seq - 1) & mask;
                int stamp = 5120 + slot * 4;
                if (source.ReadUInt32(stamp) != seq) { ++skipped; continue; }
                Thread.MemoryBarrier();
                int n = source.ReadInt32(1024 + slot * 4);
                if (n < 1 || n > batchSize) { ++skipped; continue; }
                source.ReadArray(Page + slot * slotBytes, scratch, 0, n * Stride);
                Thread.MemoryBarrier();
                if (source.ReadUInt32(stamp) != seq) { ++skipped; continue; }
#if SMOKE
                if (Fixture != null && Fixture.BaseStream.Position < 79L*1024*1024) {
                    Fixture.Write((uint)ms);
                    Fixture.Write(n);
                    Fixture.Write(scratch,0,n*Stride);
                }
#endif
                if (sent == UInt32.MaxValue) sent = 0;
                int to = (int)sent & mask;
                Marshal.WriteInt32(dest, 5120 + to * 4, 0);
                Thread.MemoryBarrier();
                Marshal.Copy(scratch, 0, IntPtr.Add(dest, Page + to * slotBytes), n * Stride);
                Marshal.WriteInt32(dest, 1024 + to * 4, n);
                Thread.MemoryBarrier();
                Marshal.WriteInt32(dest, 5120 + to * 4, unchecked((int)++sent));
            }
            Marshal.WriteInt32(dest, 128, unchecked((int)skipped));
            Marshal.WriteInt64(dest, 136, Count);
            Marshal.WriteInt64(dest, 144, source.ReadInt64(144));
            Marshal.WriteInt32(dest, 56, source.ReadInt32(56));
            Thread.MemoryBarrier();
            Marshal.WriteInt32(dest, 132, unchecked((int)sent));
            if (exited || stopped || status != 0 || (!ready && ms > 90000)) {
                Ended = true;
                if (exited && runner.ExitCode != 0) Warning = "目标或采集器退出码 0x" + runner.ExitCode.ToString("X8");
                else if (!ready && !stopped) Warning = "未收到采集器响应，请检查配套运行库和目标程序。";
                else if (status > 3) Warning = "采集器初始化或共享内存异常。";
                else if (!stopped && sent == 0) Warning = "程序没有提交样本。可尝试逐条模式。";
            }
        }

        public void Dispose()
        {
            if (source != null) {
                Stop();
                source.Dispose();
            }
            if (runner != null) runner.Dispose();
            if (display != null) display.Dispose();
            if (memory != null) memory.Dispose();
        }
    }
}
