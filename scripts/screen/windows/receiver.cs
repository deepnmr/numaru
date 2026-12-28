// Disposable local-admin receiver. The normal helper cannot inspect its controls.
using System;
using System.Diagnostics;
using System.IO;
using System.Security.Principal;
using System.Threading;
using System.Windows.Forms;

public sealed class IntegrityReceiver : Form {
    static bool armed;
    static int automation, messages, keys, clicks, changes;
    static void Observe(Message m) {
        if (!armed) return;
        if (m.Msg == 0x3d && unchecked((int)m.LParam.ToInt64()) == -25) automation++;
        if (m.Msg == 0x0c || m.Msg == 0xf5 || m.Msg == 0xc2) messages++;
        if (m.Msg >= 0x100 && m.Msg <= 0x109) keys++;
        if (m.Msg >= 0x201 && m.Msg <= 0x209) clicks++;
    }
    sealed class Entry : TextBox {
        protected override void WndProc(ref Message m) { Observe(m); base.WndProc(ref m); }
    }
    sealed class Target : Button {
        protected override void WndProc(ref Message m) { Observe(m); base.WndProc(ref m); }
    }
    protected override void WndProc(ref Message m) { Observe(m); base.WndProc(ref m); }
    readonly Entry edit=new Entry {Text="initial",Left=20,Top=20};
    readonly Target action=new Target {Text="Count",Left=20,Top=60};
    readonly string folder=AppDomain.CurrentDomain.BaseDirectory;
    void Report(string name,string value) {
        var path=Path.Combine(folder,name);
        File.WriteAllText(path+".pending",value);
        File.Move(path+".pending",path);
    }
    IntegrityReceiver() {
        Text="Integrity receiver";
        Controls.AddRange(new Control[]{edit,action});
        action.Click+=delegate { if (armed) clicks++; };
        edit.TextChanged+=delegate { if (armed) changes++; };
        Shown+=delegate {
            var thread=new Thread(delegate() {
                using (var watcher=new FileSystemWatcher(folder,"finish")) {
                    var clock=Stopwatch.StartNew();
                    using (var p=Process.GetCurrentProcess()) {
                        armed=true;
                        Report("ready",p.Id+","+p.SessionId+","+HandleValue);
                    }
                    while (!File.Exists(Path.Combine(folder,"finish")) && clock.ElapsedMilliseconds<20000)
                        watcher.WaitForChanged(WatcherChangeTypes.Created,500);
                    BeginInvoke(new Action(Finish));
                }
            });
            HandleValue=Handle.ToInt64();
            thread.IsBackground=true;
            thread.Start();
        };
    }
    long HandleValue;
    void Finish() {
        int count=automation+messages+keys+clicks+changes;
        string report="elevated=True automation="+automation+" messages="+messages+" keys="+keys+
            " clicks="+clicks+" changes="+changes+" value="+edit.Text+" total="+count;
        // Check that the receiver is live, after freezing the observation.
        edit.Text="control";
        action.PerformClick();
        bool live=changes>0 && clicks>0 && messages>0;
        armed=false;
        Report("result",report+" live="+live);
        Close();
    }
    [STAThread] public static int Main() {
        using (var identity=WindowsIdentity.GetCurrent()) {
            if (!new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator)) return 2;
        }
        Application.Run(new IntegrityReceiver());
        return 0;
    }
}
