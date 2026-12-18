using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

internal static class Launcher
{
    [STAThread]
    private static void Main()
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string batPath = Path.Combine(baseDir, "Start-App.bat");

        if (!File.Exists(batPath))
        {
            MessageBox.Show(
                "Khong tim thay file Start-App.bat trong thu muc ung dung.",
                "AppOnTapNgoaiNgu",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            return;
        }

        if (!HasNodeJs(baseDir))
        {
            MessageBox.Show(
                "Khong tim thay Node.js (>= 22.13) tren may.\nVui long cai dat Node.js LTS tai https://nodejs.org/ roi mo lai ung dung.",
                "AppOnTapNgoaiNgu",
                MessageBoxButtons.OK,
                MessageBoxIcon.Warning
            );
            return;
        }

        if (!Directory.Exists(Path.Combine(baseDir, "node_modules")))
        {
            MessageBox.Show(
                "Chua cai dat thu vien (node_modules).\nVui long mo Command Prompt tai thu muc nay va chay lenh: npm install",
                "AppOnTapNgoaiNgu",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information
            );
            return;
        }

        var psi = new ProcessStartInfo
        {
            FileName = batPath,
            WorkingDirectory = baseDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden
        };

        Process.Start(psi);
    }

    private static bool HasNodeJs(string baseDir)
    {
        if (File.Exists(Path.Combine(baseDir, "runtime", "node.exe"))) return true;
        if (File.Exists(@"C:\Program Files\nodejs\node.exe")) return true;
        if (File.Exists(@"C:\Program Files (x86)\nodejs\node.exe")) return true;

        string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        foreach (string dir in pathEnv.Split(';'))
        {
            if (string.IsNullOrWhiteSpace(dir)) continue;
            try
            {
                if (File.Exists(Path.Combine(dir.Trim(), "node.exe"))) return true;
            }
            catch
            {
                // Ignore invalid PATH entries
            }
        }
        return false;
    }
}
