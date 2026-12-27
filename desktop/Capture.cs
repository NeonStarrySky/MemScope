using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;

namespace MemScope
{
    // The worker file is append-only except for its final status header.
    // Paths come from the native picker, never from an imported trace.
    internal static class LocalFiles
    {
        internal static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
        internal const long MaxBytes = 128 + 24L * 10000000;

        internal static string RecordDirectory()
        {
            string directory = Path.Combine(Root, "records");
            try
            {
                Directory.CreateDirectory(directory);
                string test = Path.Combine(directory, Guid.NewGuid().ToString("N") + ".tmp");
                using (FileStream probe = new FileStream(test, FileMode.CreateNew, FileAccess.Write,
                                                        FileShare.None, 1, FileOptions.DeleteOnClose)) {}
            }
            catch (Exception ex)
            {
                if (!(ex is IOException || ex is UnauthorizedAccessException)) throw;
                directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                         "MemScope", "records");
                Directory.CreateDirectory(directory);
            }
            return directory;
        }

        internal static int CheckTarget(string path)
        {
            if (!String.Equals(Path.GetExtension(path), ".exe", StringComparison.OrdinalIgnoreCase) ||
                new Uri(Path.GetFullPath(path)).IsUnc || !File.Exists(path))
                throw new InvalidDataException("请选择本机磁盘上的 Windows EXE 文件。");
            using (var reader = new BinaryReader(File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read)))
            {
                if (reader.BaseStream.Length < 64 || reader.ReadUInt16() != 0x5a4d)
                    throw new InvalidDataException("文件缺少有效的 Windows 程序头。");
                reader.BaseStream.Position = 60;
                uint pe = reader.ReadUInt32();
                if (pe > reader.BaseStream.Length - 26) throw new InvalidDataException("程序头已损坏。");
                reader.BaseStream.Position = pe;
                if (reader.ReadUInt32() != 0x4550) throw new InvalidDataException("这不是 Windows PE 文件。");
                ushort cpu = reader.ReadUInt16();
                reader.BaseStream.Position = pe + 22;
                ushort flags = reader.ReadUInt16(), magic = reader.ReadUInt16();
                if ((flags & 2) == 0 || (flags & 0x2000) != 0)
                    throw new InvalidDataException("请选择可直接启动的 EXE，不能选择动态库。");
                if (cpu == 0x8664 && magic == 0x20b) return 64;
                if (cpu == 0x14c && magic == 0x10b) return 32;
                throw new InvalidDataException("当前支持 x86 和 x64 程序。");
            }
        }

        internal static FileStream ReadShared(string path)
        {
            return new FileStream(path, FileMode.Open, FileAccess.Read,
                                  FileShare.ReadWrite | FileShare.Delete, 65536, FileOptions.SequentialScan);
        }

        internal static void ReadExact(Stream input, byte[] bytes, int start, int length)
        {
            while (length > 0)
            {
                int n = input.Read(bytes, start, length);
                if (n == 0) throw new EndOfStreamException("记录文件尚未写完。");
                start += n;
                length -= n;
            }
        }
    }

    internal sealed class Capture : IDisposable
    {
        internal readonly string PathName;
        internal readonly string Name;
        internal readonly int Limit;
        internal readonly Stopwatch Timer = Stopwatch.StartNew();
        internal int Count { get; private set; }
        internal int Status { get; private set; }
        internal bool Ended { get; private set; }
        internal string Warning { get; private set; }
        internal bool StopRequested { get { return stopAt >= 0; } }
        internal bool Waiting { get; private set; }
        private Process runner;
        private long stopAt = -1;
        private int lastCount;
        private int unreadable;
        private string Marker { get { return PathName + ".stop"; } }
        private string StartMarker { get { return PathName + ".start"; } }

        internal static string Quote(string path)
        {
            // Only file names are quoted this way. The user-provided argument
            // string follows -- verbatim and never passes through a shell.
            if (path.IndexOf('"') >= 0 || path.EndsWith("\\"))
                throw new ArgumentException("文件名不正确。");
            return "\"" + path + "\"";
        }

        internal Capture(string exe, string args, int limit, int skip, bool libraries,
                         bool console, string directory, bool manual)
        {
            int bits = LocalFiles.CheckTarget(exe);
            if (args.Length > 4096 || args.IndexOfAny(new[] { '\0', '\r', '\n' }) >= 0)
                throw new ArgumentException("命令行参数无效，最多允许 4,096 个字符。");
            if (limit < 1 || limit > 10000000 || skip < 0 || skip > 1000000000)
                throw new ArgumentException("请输入有效的采集上限与跳过数量。");
            string root = Path.Combine(LocalFiles.Root, "runtime");
            string tool = Path.Combine(root, "bin" + bits, "drrun.exe");
            string client = Path.Combine(root, bits == 64 ? "x64" : "x86", "mscope.dll");
            if (!File.Exists(tool) || !File.Exists(client))
                throw new FileNotFoundException("缺少采集组件，请解压完整的 MemScope 目录。");
            if ((root + directory).Contains(";"))
                throw new InvalidOperationException("采集组件和记录目录的路径不能含有分号。");
            var label = Path.GetFileNameWithoutExtension(exe).Replace(';','_');
            if (label.Length > 40) label = label.Substring(0, 40);
            string file = DateTime.Now.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture) +
                "-" + label + "-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".mtrace";
            PathName = Path.Combine(directory, file);
            if (PathName.Length >= 254)
                throw new IOException("记录路径太长，请将 MemScope 放在较短的本地目录。");
            Name = Path.GetFileName(exe);
            Limit = limit;
            Waiting = manual;
            var disk = new DriveInfo(Path.GetPathRoot(directory));
            if (disk.AvailableFreeSpace < 24L * limit + 10485760)
                throw new IOException("记录盘可用空间不足，请调低采集上限。");
            string command = "-quiet -no_follow_children -msgbox_mask 0 -stderr_mask 63 -c " +
                Quote(client) + " " + Quote(PathName) + " " + limit + " " +
                (libraries ? "1" : "0") + " " + skip + (manual ? " 1" : " 0") + " -- " + Quote(exe);
            if (!String.IsNullOrWhiteSpace(args)) command += " " + args;
            var info = new ProcessStartInfo(tool, command) {
                UseShellExecute = false, CreateNoWindow = !console,
                WorkingDirectory = Path.GetDirectoryName(exe)
            };
            runner = Process.Start(info);
            if (runner == null) throw new InvalidOperationException("无法启动采集程序。");
        }

        internal void BeginRecording()
        {
            if (Ended || StopRequested || !Waiting) return;
            using (var stream = File.Open(StartMarker, FileMode.CreateNew, FileAccess.Write, FileShare.Read)) {}
            Waiting = false;
            Timer.Restart();
        }

        internal void Stop()
        {
            if (Ended || StopRequested) return;
            using (var stream = File.Open(Marker, FileMode.CreateNew, FileAccess.Write, FileShare.Read)) {}
            stopAt = Timer.ElapsedMilliseconds;
        }

        // The WebView only receives a small tail sample while recording. On
        // completion it fetches the original binary via read-only shared buffers.
        internal string Poll()
        {
            bool exited = runner.HasExited;
            string preview = null;
            if (File.Exists(PathName))
            {
                try
                {
                    using (var input = LocalFiles.ReadShared(PathName))
                    {
                        if (input.Length >= 128)
                        {
                            byte[] header = new byte[128];
                            LocalFiles.ReadExact(input, header, 0, header.Length);
                            if (Encoding.ASCII.GetString(header, 0, 8) != "MSCOPE01")
                                throw new InvalidDataException("采集器返回了无法识别的记录。");
                            Status = BitConverter.ToInt32(header, 28);
                            if (input.Length > LocalFiles.MaxBytes)
                                throw new InvalidDataException("记录超出了支持的事件数量。");
                            Count = (int)((input.Length - 128) / 24);
                            if (!exited && Status == 0 && Count > lastCount)
                            {
                                int length = Math.Min(8192, Count) * 24;
                                byte[] tail = new byte[128 + length];
                                Buffer.BlockCopy(header, 0, tail, 0, 128);
                                input.Position = 128 + 24L * Count - length;
                                LocalFiles.ReadExact(input, tail, 128, length);
                                preview = Convert.ToBase64String(tail);
                                lastCount = Count;
                            }
                        }
                    }
                    unreadable = 0;
                }
                catch (IOException)
                {
                    if (exited && ++unreadable > 8) throw;
                    return null;
                }
            }
            if (exited || Status != 0)
            {
                Ended = true;
                if (exited && runner.ExitCode != 0)
                    Warning = "目标或采集器的退出码为 0x" + runner.ExitCode.ToString("X8") + "。";
                if (Status == 4) Warning = "采集器写盘失败，请检查目录权限和可用空间。";
                if (Waiting && Count == 0 && Warning == null)
                    throw new InvalidOperationException(StopRequested ? "已取消本次记录。目标程序仍可继续运行。" :
                        "程序在开始记录前已退出。运行时间较短的程序请使用立即记录。");
                if (Count == 0)
                    throw new InvalidOperationException((Warning ?? "") +
                        "没有可回放的访问。请检查参数，尝试减小跳过数量、包含动态库，或改用原生 EXE。");
            }
            else if (StopRequested && Timer.ElapsedMilliseconds - stopAt > 1400)
            {
                // An idle target can stay in a blocking OS call indefinitely.
                // Leave the marker for its next buffer flush; do not terminate it.
                Ended = true;
                Warning = "目标暂未提交新批次，显示已写入的记录。目标下次提交时会收到停止请求。";
                if (Count == 0)
                    throw new InvalidOperationException("已请求停止。当前没有完整批次，目标程序仍可继续运行。");
            }
            return preview;
        }

        public void Dispose()
        {
            if (runner == null) return;
            if (!Ended && !runner.HasExited)
            {
                try { Stop(); } catch (IOException) {} catch (UnauthorizedAccessException) {}
            }
            if (runner.HasExited || Status != 0)
            {
                foreach (var marker in new[] { Marker, StartMarker })
                    if (File.Exists(marker))
                        try { File.Delete(marker); } catch (IOException) {} catch (UnauthorizedAccessException) {}
            }
            runner.Dispose();
            runner = null;
        }
    }
}
