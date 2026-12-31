using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

namespace CrimsonSetup
{
    static class Program
    {
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int size);

        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            foreach (var a in args)
            {
                if (a.Equals("--uninstall", StringComparison.OrdinalIgnoreCase))
                {
                    RunUninstall();
                    return;
                }
            }
            Application.Run(new SetupForm());
        }

        public static void ApplyDarkTitlebar(IntPtr hwnd)
        {
            try
            {
                int dark = 1;
                DwmSetWindowAttribute(hwnd, 20, ref dark, 4);
                int cap = 0x00110B0B; // deep obsidian-crimson BGR
                DwmSetWindowAttribute(hwnd, 35, ref cap, 4);
            }
            catch { }
        }

        static void RunUninstall()
        {
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Crimson Cinema");
            var res = MessageBox.Show(
                "Crimson Cinema bilgisayarınızdan kaldırılsın mı?\n(İzleme ayarlarınız ve veritabanınız korunur.)",
                "Crimson Cinema — Kaldır",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question);
            if (res != DialogResult.Yes) return;

            try
            {
                foreach (var p in Process.GetProcessesByName("CrimsonCinema"))
                {
                    try { p.Kill(); p.WaitForExit(1500); } catch { }
                }
                var deskLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Crimson Cinema.lnk");
                var startLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Crimson Cinema.lnk");
                if (File.Exists(deskLnk)) File.Delete(deskLnk);
                if (File.Exists(startLnk)) File.Delete(startLnk);

                Registry.CurrentUser.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\CrimsonCinema", false);
                Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\SystemFileAssociations\.mkv\shell\CrimsonCinema", false);
                Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\SystemFileAssociations\.mp4\shell\CrimsonCinema", false);
                Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\magnet", false);

                // Delete install folder via brief cmd cleanup after this process exits
                if (Directory.Exists(dir))
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = "cmd.exe",
                        Arguments = "/C ping 127.0.0.1 -n 2 > nul & rmdir /S /Q \"" + dir + "\"",
                        CreateNoWindow = true,
                        UseShellExecute = false
                    });
                }
                MessageBox.Show("Crimson Cinema başarıyla kaldırıldı.", "Crimson Cinema", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            catch (Exception ex)
            {
                MessageBox.Show("Kaldırma hatası: " + ex.Message, "Crimson Cinema", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }

    public class SetupForm : Form
    {
        TextBox txtDir;
        CheckBox chkDesktop, chkStart, chkAssoc, chkMagnet, chkLaunch;
        ProgressBar bar;
        Label lblStatus;
        Button btnInstall, btnBrowse;

        public SetupForm()
        {
            Text = "Crimson Cinema — Kurulum Sihirbazı";
            ClientSize = new Size(520, 395);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(11, 11, 16);
            ForeColor = Color.FromArgb(242, 243, 247);
            Font = new Font("Segoe UI", 9.5f);
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            Load += (s, e) => Program.ApplyDarkTitlebar(Handle);

            var accent = new Panel { Dock = DockStyle.Top, Height = 3, BackColor = Color.FromArgb(220, 26, 40) };
            Controls.Add(accent);

            var title = new Label
            {
                Text = "CRIMSON CINEMA",
                Font = new Font("Segoe UI", 16f, FontStyle.Bold),
                ForeColor = Color.White,
                Location = new Point(26, 22),
                AutoSize = true
            };
            var sub = new Label
            {
                Text = "Bağımsız %100 Saf Rust + 4K HDR libmpv Sinema İstemcisi · v4.0",
                Font = new Font("Segoe UI", 9f),
                ForeColor = Color.FromArgb(156, 163, 175),
                Location = new Point(28, 54),
                AutoSize = true
            };
            Controls.Add(title);
            Controls.Add(sub);

            var lblDir = new Label
            {
                Text = "Kurulum Klasörü",
                Font = new Font("Segoe UI", 9f, FontStyle.Bold),
                ForeColor = Color.FromArgb(209, 213, 219),
                Location = new Point(28, 92),
                AutoSize = true
            };
            Controls.Add(lblDir);

            var defaultDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Crimson Cinema");
            txtDir = new TextBox
            {
                Text = defaultDir,
                Location = new Point(28, 115),
                Size = new Size(374, 28),
                BackColor = Color.FromArgb(20, 20, 29),
                ForeColor = Color.White,
                BorderStyle = BorderStyle.FixedSingle
            };
            btnBrowse = new Button
            {
                Text = "Gözat...",
                Location = new Point(410, 114),
                Size = new Size(82, 27),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(26, 26, 36),
                ForeColor = Color.White
            };
            btnBrowse.FlatAppearance.BorderColor = Color.FromArgb(60, 60, 76);
            btnBrowse.Click += (s, e) =>
            {
                using (var dlg = new FolderBrowserDialog { SelectedPath = txtDir.Text })
                {
                    if (dlg.ShowDialog() == DialogResult.OK)
                        txtDir.Text = Path.Combine(dlg.SelectedPath, "Crimson Cinema");
                }
            };
            Controls.Add(txtDir);
            Controls.Add(btnBrowse);

            chkDesktop = MakeCheck("Masaüstü kısayolu oluştur", 158, true);
            chkStart = MakeCheck("Başlat menüsü kısayolu oluştur", 184, true);
            chkAssoc = MakeCheck(".mkv ve .mp4 dosyalarına \"Crimson Cinema ile Aç\" ekle", 210, true);
            chkMagnet = MakeCheck("magnet: bağlantılarını Crimson Cinema ile aç", 236, false);
            chkLaunch = MakeCheck("Kurulum tamamlanınca Crimson Cinema'yı başlat", 262, true);

            bar = new ProgressBar
            {
                Location = new Point(28, 302),
                Size = new Size(464, 14),
                Style = ProgressBarStyle.Continuous
            };
            lblStatus = new Label
            {
                Text = "Kuruluma hazır · Tüm bileşenler (libmpv, shaders, runtime) dahildir.",
                ForeColor = Color.FromArgb(156, 163, 175),
                Font = new Font("Segoe UI", 8.5f),
                Location = new Point(28, 322),
                Size = new Size(340, 20)
            };

            btnInstall = new Button
            {
                Text = "Kurulumu Başlat",
                Location = new Point(352, 338),
                Size = new Size(140, 38),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(220, 26, 40),
                ForeColor = Color.White,
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
                Cursor = Cursors.Hand
            };
            btnInstall.FlatAppearance.BorderSize = 0;
            btnInstall.Click += async (s, e) => await StartInstallAsync();

            Controls.Add(bar);
            Controls.Add(lblStatus);
            Controls.Add(btnInstall);
        }

        CheckBox MakeCheck(string text, int top, bool check)
        {
            var c = new CheckBox
            {
                Text = text,
                Checked = check,
                Location = new Point(28, top),
                AutoSize = true,
                ForeColor = Color.FromArgb(229, 231, 235)
            };
            Controls.Add(c);
            return c;
        }

        async Task StartInstallAsync()
        {
            btnInstall.Enabled = false;
            btnBrowse.Enabled = false;
            txtDir.Enabled = false;
            var targetDir = txtDir.Text.Trim();
            lblStatus.Text = "Dosyalar çıkarılıyor...";
            bar.Value = 5;

            try
            {
                await Task.Run(() =>
                {
                    foreach (var p in Process.GetProcessesByName("CrimsonCinema"))
                    {
                        try { p.Kill(); p.WaitForExit(1500); } catch { }
                    }

                    Directory.CreateDirectory(targetDir);
                    using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                    {
                        if (stream == null) throw new Exception("Gömülü kurulum paketi bulunamadı.");
                        using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
                        {
                            int total = Math.Max(1, zip.Entries.Count);
                            int done = 0;
                            foreach (var entry in zip.Entries)
                            {
                                var outPath = Path.Combine(targetDir, entry.FullName);
                                if (string.IsNullOrEmpty(entry.Name))
                                {
                                    Directory.CreateDirectory(outPath);
                                }
                                else
                                {
                                    Directory.CreateDirectory(Path.GetDirectoryName(outPath));
                                    entry.ExtractToFile(outPath, true);
                                }
                                done++;
                                int pct = 5 + (int)((done * 80.0) / total);
                                Invoke((Action)(() =>
                                {
                                    bar.Value = Math.Min(88, pct);
                                    lblStatus.Text = "Kuruluyor: " + entry.Name;
                                }));
                            }
                        }
                    }

                    // Copy self as Uninstall.exe inside install folder
                    var uninstExe = Path.Combine(targetDir, "Uninstall.exe");
                    File.Copy(Application.ExecutablePath, uninstExe, true);

                    var exePath = Path.Combine(targetDir, "CrimsonCinema.exe");
                    var icoPath = Path.Combine(targetDir, "crimson.ico");

                    if (chkDesktop.Checked)
                        CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Crimson Cinema.lnk"), exePath, targetDir, icoPath);
                    if (chkStart.Checked)
                        CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Crimson Cinema.lnk"), exePath, targetDir, icoPath);

                    // Register Windows Apps & Features Uninstall Entry
                    using (var key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\CrimsonCinema"))
                    {
                        key.SetValue("DisplayName", "Crimson Cinema");
                        key.SetValue("DisplayVersion", "4.0.0");
                        key.SetValue("Publisher", "Crimson Cinema");
                        key.SetValue("DisplayIcon", icoPath);
                        key.SetValue("InstallLocation", targetDir);
                        key.SetValue("UninstallString", "\"" + uninstExe + "\" --uninstall");
                        key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                        key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    }

                    if (chkAssoc.Checked)
                    {
                        foreach (var ext in new[] { ".mkv", ".mp4" })
                        {
                            using (var k = Registry.CurrentUser.CreateSubKey(@"Software\Classes\SystemFileAssociations\" + ext + @"\shell\CrimsonCinema"))
                            {
                                k.SetValue("", "Crimson Cinema ile Aç");
                                k.SetValue("Icon", icoPath);
                            }
                            using (var c = Registry.CurrentUser.CreateSubKey(@"Software\Classes\SystemFileAssociations\" + ext + @"\shell\CrimsonCinema\command"))
                            {
                                c.SetValue("", "\"" + exePath + "\" \"%1\"");
                            }
                        }
                    }

                    if (chkMagnet.Checked)
                    {
                        using (var mk = Registry.CurrentUser.CreateSubKey(@"Software\Classes\magnet"))
                        {
                            mk.SetValue("", "URL:Magnet Protocol");
                            mk.SetValue("URL Protocol", "");
                        }
                        using (var mc = Registry.CurrentUser.CreateSubKey(@"Software\Classes\magnet\shell\open\command"))
                        {
                            mc.SetValue("", "\"" + exePath + "\" \"%1\"");
                        }
                    }
                });

                bar.Value = 100;
                lblStatus.Text = "Kurulum tamamlandı!";
                if (chkLaunch.Checked)
                {
                    var exePath = Path.Combine(targetDir, "CrimsonCinema.exe");
                    Process.Start(new ProcessStartInfo { FileName = exePath, WorkingDirectory = targetDir, UseShellExecute = true });
                }
                Close();
            }
            catch (Exception ex)
            {
                MessageBox.Show("Kurulum hatası: " + ex.Message, "Crimson Cinema Kurulum", MessageBoxButtons.OK, MessageBoxIcon.Error);
                btnInstall.Enabled = true;
                btnBrowse.Enabled = true;
                txtDir.Enabled = true;
                lblStatus.Text = "Kurulum iptal edildi.";
            }
        }

        static void CreateShortcut(string lnkPath, string target, string workDir, string icon)
        {
            var t = Type.GetTypeFromProgID("WScript.Shell");
            dynamic shell = Activator.CreateInstance(t);
            dynamic sc = shell.CreateShortcut(lnkPath);
            sc.TargetPath = target;
            sc.WorkingDirectory = workDir;
            sc.IconLocation = icon + ",0";
            sc.Description = "Crimson Cinema — Native Rust 4K HDR Sinema İstemcisi";
            sc.Save();
        }
    }
}
