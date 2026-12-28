using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Collections.Concurrent;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.Runtime.InteropServices;

// Keep heartbeats independent from PowerShell, even while a test waits for a UI event.
public sealed class Client : IDisposable {
    public readonly Process child = new Process();
    public readonly string sid = Guid.NewGuid().ToString("N");
    readonly object gate = new object();
    readonly BlockingCollection<string> output = new BlockingCollection<string>();
    int id;
    Timer pulse;
    public Client(string file, bool restricted) {
        var s=child.StartInfo;
        s.FileName=Environment.ExpandEnvironmentVariables(@"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe");
        s.Arguments="-NoProfile -NonInteractive "+(restricted ? "-ExecutionPolicy Restricted " : "")+"-File \""+file+"\"";
        s.UseShellExecute=false;
        s.RedirectStandardInput=s.RedirectStandardOutput=s.RedirectStandardError=true;
        s.CreateNoWindow=true;
        s.StandardOutputEncoding=new UTF8Encoding(false);
        child.OutputDataReceived+=delegate(object sender,DataReceivedEventArgs e) {
            if (e.Data==null) output.CompleteAdding();
            else if (!e.Data.Contains("\"stopReady\":true,\"epoch\"") && !e.Data.Contains("\"epoch\":1,\"stopReady\":true")) output.Add(e.Data);
        };
        child.Start();
        child.BeginOutputReadLine();
    }
    public void Send(string op,string args) {
        lock (gate) {
            string packet="{\"v\":1,\"sid\":\""+sid+"\",\"id\":"+(++id)+",\"op\":\""+op+"\",\"ttlMs\":5000,\"args\":"+args+"}\n";
            byte[] data=Encoding.UTF8.GetBytes(packet);
            child.StandardInput.BaseStream.Write(data,0,data.Length);
            child.StandardInput.BaseStream.Flush();
        }
    }
    public string Read() {
        string line;
        if (!output.TryTake(out line,10000)) throw new Exception("No response: "+(child.HasExited ? child.StandardError.ReadToEnd() : "timeout"));
        return line;
    }
    public string Call(string op,string args) {
        Send(op,args);
        var line=Read();
        if (op=="hello") pulse=new Timer(delegate(object _) {
            try { Send("pulse","{\"epoch\":1}"); } catch (IOException) { } catch (InvalidOperationException) { }
        },null,0,100);
        return line;
    }
    public string StopDuring(string commit,int vk) {
        Send("commit",commit);
        var ready=Stopwatch.StartNew();
        while (GetAsyncKeyState(vk)>=0 && ready.ElapsedMilliseconds<1500) Thread.Yield();
        if (GetAsyncKeyState(vk)>=0) throw new Exception("No held input observed");
        var timer=Stopwatch.StartNew();
        pulse.Dispose();
        Send("stop","{\"epoch\":2,\"reason\":\"user\"}");
        var reply=Read();
        if (GetAsyncKeyState(vk)<0 || timer.ElapsedMilliseconds>=1000) throw new Exception("Input still down or stop late");
        Console.WriteLine("Observed held VK="+vk+" and released in "+timer.ElapsedMilliseconds+"ms");
        return reply;
    }
    [DllImport("user32")] public static extern bool LockWorkStation();
    // RunAs blocks for UAC. Only the operator can approve it. The foreground
    // test thread continues to probe the normal helper during this interval.
    public static System.Threading.Tasks.Task RequestWorker(string script,string run) {
        return System.Threading.Tasks.Task.Run(delegate {
            var start=new ProcessStartInfo(
                Environment.ExpandEnvironmentVariables(@"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"),
                "-NoProfile -NonInteractive -File \""+script+"\" -Run "+run);
            start.UseShellExecute=true;
            start.Verb="runas";
            using (var worker=Process.Start(start)) {
                if (!worker.WaitForExit(30000)) throw new TimeoutException("Session test timed out");
                if (worker.ExitCode!=0) throw new Exception("Session task failed or was not removed");
            }
        });
    }
    public void Dispose() {
        if (pulse!=null) pulse.Dispose();
        if (!child.HasExited) {
            child.StandardInput.Close();
            if (!child.WaitForExit(2000)) child.Kill();
        }
        child.Dispose();
    }
    [DllImport("user32")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32")] static extern IntPtr WindowFromPoint(System.Drawing.Point p);
    [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr h,int which);
    [DllImport("user32")] static extern bool GetWindowRect(IntPtr h,out Box b);
    [StructLayout(LayoutKind.Sequential)] struct Box { public int x,y,right,bottom; }
    [DllImport("user32")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32")] static extern void mouse_event(uint flags,int x,int y,int data,IntPtr extra);
    public static void OpenFind(IntPtr h) {
        Box b;
        if (!GetWindowRect(h,out b)) throw new Exception("No new Notepad window");
        var point=new System.Drawing.Point(b.x+100,b.y+14);
        if (GetAncestor(WindowFromPoint(point),2)!=h) throw new Exception("Notepad obstructed");
        SetCursorPos(point.X,point.Y);
        mouse_event(2,0,0,0,IntPtr.Zero);
        mouse_event(4,0,0,0,IntPtr.Zero);
        if (!SpinWait.SpinUntil(()=>GetForegroundWindow()==h,1000)) throw new Exception("No Notepad focus");
        System.Windows.Forms.SendKeys.SendWait("^f");
        if (!SpinWait.SpinUntil(()=>GetForegroundWindow()!=h,1000)) throw new Exception("No Find dialog");
    }
    [DllImport("user32")] public static extern bool AllowSetForegroundWindow(int pid);
    [DllImport("user32")] public static extern short GetAsyncKeyState(int key);
}
