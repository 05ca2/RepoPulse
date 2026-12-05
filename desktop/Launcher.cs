// RepoPulse 原生桌面启动器：C# Win32 程序，直接拉起服务并打开 Edge 应用窗口
// 编译：见 desktop/build-exe.js
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace RepoPulse
{
    class Launcher
    {
        [DllImport("user32.dll")]
        static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("kernel32.dll")]
        static extern IntPtr GetConsoleWindow();

        const string PROJECT_DIR = @"D:\新建文件夹\RepoPulse";
        const string CORE_URL = "http://127.0.0.1:3000/health";
        const string GATEWAY_URL = "http://127.0.0.1:8787/health";

        [STAThread]
        static void Main(string[] args)
        {
            // 隐藏控制台窗口（winexe 模式下通常无窗口，双保险）
            IntPtr console = GetConsoleWindow();
            if (console != IntPtr.Zero) ShowWindow(console, 0);

            try
            {
                if (!IsPortOpen(CORE_URL)) StartNode("src\\server.js");
                if (!IsPortOpen(GATEWAY_URL)) StartNode("src\\gateway\\gateway.js");
                Thread.Sleep(1500);
                OpenAppWindow();
            }
            catch (Exception ex)
            {
                ShowError("RepoPulse 启动失败：" + ex.Message);
            }
        }

        // 用 HttpWebRequest 检测服务是否已监听
        static bool IsPortOpen(string url)
        {
            try
            {
                var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(url);
                req.Timeout = 1200;
                req.Method = "GET";
                using (var res = (System.Net.HttpWebResponse)req.GetResponse())
                    return (int)res.StatusCode == 200;
            }
            catch
            {
                return false;
            }
        }

        // 用 node 启动服务，工作目录为项目根，窗口隐藏
        static void StartNode(string script)
        {
            string node = FindNode();
            if (string.IsNullOrEmpty(node))
            {
                ShowError("未找到 node.exe，请先安装 Node.js 22 或把 node.exe 加入 PATH");
                return;
            }
            var psi = new ProcessStartInfo
            {
                FileName = node,
                Arguments = "\"" + Path.Combine(PROJECT_DIR, script) + "\"",
                WorkingDirectory = PROJECT_DIR,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            Process.Start(psi);
        }

        // 查找 node.exe：PATH 优先，再找常见安装位置
        static string FindNode()
        {
            string fromPath = FindInPath("node.exe");
            if (!string.IsNullOrEmpty(fromPath)) return fromPath;
            string[] candidates = {
                @"C:\Program Files\nodejs\node.exe",
                @"C:\Users\gps35\.workbuddy\binaries\node\versions\22.22.2\node.exe"
            };
            foreach (var c in candidates) if (File.Exists(c)) return c;
            return null;
        }

        static string FindInPath(string name)
        {
            string path = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (var dir in path.Split(';'))
            {
                try
                {
                    string full = Path.Combine(dir.Trim(), name);
                    if (File.Exists(full)) return full;
                }
                catch { }
            }
            return null;
        }

        // 用 Edge/Chrome 应用模式打开独立窗口
        static void OpenAppWindow()
        {
            string[] browsers = {
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
            };
            string browser = null;
            foreach (var b in browsers) if (File.Exists(b)) { browser = b; break; }
            if (browser == null)
            {
                ShowError("未找到 Edge 或 Chrome 浏览器");
                return;
            }
            string profile = Path.Combine(PROJECT_DIR, "data", "edge-profile");
            Directory.CreateDirectory(profile);
            string args = "--app=http://127.0.0.1:3000 --window-size=1300,840 --user-data-dir=\"" + profile + "\"";
            var psi = new ProcessStartInfo
            {
                FileName = browser,
                Arguments = args,
                UseShellExecute = true,
                WindowStyle = ProcessWindowStyle.Normal
            };
            Process.Start(psi);
        }

        static void ShowError(string msg)
        {
            try { System.Windows.Forms.MessageBox.Show(msg, "RepoPulse", System.Windows.Forms.MessageBoxButtons.OK, System.Windows.Forms.MessageBoxIcon.Error); }
            catch { }
        }
    }
}
