$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -ne 5 -or $ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    throw 'Windows PowerShell 5.1 with Add-Type is required; check the execution and language policies.'
}
$wpf = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) WPF
$refs = @('System.dll','System.Core.dll','System.Web.Extensions.dll','System.Drawing.dll')
foreach ($lib in 'UIAutomationClient','UIAutomationTypes','WindowsBase') {
    $path = Join-Path $wpf "$lib.dll"
    [void][Reflection.Assembly]::LoadFrom($path)
    $refs += $path
}
Add-Type -ReferencedAssemblies $refs -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Map = System.Collections.Generic.Dictionary<string,object>;
using UI = System.Windows.Automation.AutomationElement;

public static class DesktopChannel {
    sealed class Denied : Exception {
        public readonly string Code;
        public Denied(string code, string reason = null) : base(reason ?? code) { Code = code; }
    }
    static void Require(bool ok, string code = "Protocol") {
        if (!ok) throw new Denied(code);
    }
    static void Shape(Map o, string keys = "", string optional = "") {
        var required = keys.Split(new[]{' '}, StringSplitOptions.RemoveEmptyEntries);
        Require(o != null && required.All(o.ContainsKey) && !o.Keys.Except(required.Concat(optional.Split(' '))).Any());
    }
    static Map Obj(Map o, string key) {
        var m = o[key] as Map;
        Require(m != null);
        return m;
    }
    static string Text(Map o, string key, int max = 256, int min = 1) {
        var t = o[key] as string;
        Require(t != null && t.Length >= min && t.Length <= max && !t.Contains("\0"));
        return t;
    }
    static int Num(Map o, string key, int max = 65536, int min = 0) {
        Require(o[key] is int);
        int n = (int)o[key];
        Require(n >= min && n <= max);
        return n;
    }
    static string[] Strings(Map o, string k, int max, int min, int length = 256) {
        var a = o[k] as object[];
        Require(a != null && a.Length >= min && a.Length <= max);
        var result = a.Cast<string>().ToArray();
        Require(result.All(t => !String.IsNullOrEmpty(t) && t.Length <= length && !t.Contains("\0")));
        return result;
    }
    static string Key() { return Guid.NewGuid().ToString("N"); }
    static JavaScriptSerializer Json() {
        return new JavaScriptSerializer { MaxJsonLength = 8388608, RecursionLimit = 24 };
    }
    // Reject duplicate names (including escaped spellings) before deserialization.
    static Map Parse(string line) {
        var json = Json();
        var sets = new Stack<HashSet<string>>();
        bool key = false;
        for (int i = 0; i < line.Length; i++) {
            char c = line[i];
            if (c == '"') {
                int first = i;
                while (++i < line.Length && line[i] != '"') {
                    Require(line[i] >= ' ');
                    if (line[i] == '\\') i++;
                }
                Require(i < line.Length);
                int j = i + 1;
                while (j < line.Length && Char.IsWhiteSpace(line[j])) j++;
                key = j < line.Length && line[j] == ':';
                if (key) {
                    var name = json.Deserialize<string>(line.Substring(first, i - first + 1));
                    Require(name != "__type" && name.Length > 0 && sets.Peek().Add(name));
                }
            } else if (c == '{') sets.Push(new HashSet<string>());
            else if (c == '}') sets.Pop();
            else if (c == ':') { Require(key); key = false; }
            else Require(c != '\'');
        }
        Require(sets.Count == 0);
        return json.DeserializeObject(line) as Map;
    }
    static readonly Stopwatch Clock = Stopwatch.StartNew();
    static long Now { get { return Clock.ElapsedMilliseconds; } }
    static readonly object Output = new object();
    static readonly object Gate = new object();
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false,true);
    static string session;
    static volatile bool stopped, changed, uncertain;
    static int current;
    static long lastBeat, deadline;
    static void Check() {
        Require(!uncertain,"ReleaseUnknown");
        Require(!stopped,"Stopped");
        Require(Now < Interlocked.Read(ref deadline),"Timeout");
    }
    static void Reply(int id, object value) {
        var e = value as Denied;
        Map r = new Map { {"v",1},{"sid",session},{"id",id},{"ok",e == null} };
        if (e == null) r["data"] = value;
        else r["error"] = new {code=e.Code,reason=e.Message,effect=changed ? "unknown" : "none",released=!uncertain};
        string line = Json().Serialize(r);
        Require(Utf8.GetByteCount(line) <= 8388608);
        lock (Output) Console.WriteLine(line);
    }
    static void Work(int id, string op, Map args) {
        object result;
        try {
            result = Dispatch(op,args);
            Check();
        } catch (Denied e) { result = e; }
        catch (ElementNotAvailableException) { result = new Denied("StaleRef"); }
        catch (UnauthorizedAccessException) { result = new Denied("PermissionDenied"); }
        catch (Exception e) { result = new Denied("Unavailable",e.GetType().Name); }
        // Serializing and writing a large reply must never hold the release gate.
        lock (Gate) current=0;
        if (!stopped) {
            try { Reply(id,result); }
            catch { Halt(); }
        }
    }
    static void Halt() {
        stopped = true;
        lock (Gate) Release();
    }
    static int checking;
    static void Tick(object state) {
        if (stopped || Interlocked.Exchange(ref checking,1)!=0) return;
        try {
            if (Now - Interlocked.Read(ref lastBeat) >= 300 ||
                (current != 0 && Now >= Interlocked.Read(ref deadline))) Halt();
        } finally { Interlocked.Exchange(ref checking,0); }
    }
    public static void Run() {
        Console.OutputEncoding = Utf8;
        int seq = 0;
        var input = new BufferedStream(Console.OpenStandardInput(),8192);
        var bytes = new byte[65536];
        Timer watchdog = null;
        try {
            for (;;) {
                int n = 0, b;
                while ((b = input.ReadByte()) != 10) {
                    if (b == -1) return;
                    Require(n < bytes.Length);
                    bytes[n++] = (byte)b;
                }
                var request = Parse(Utf8.GetString(bytes,0,n));
                Shape(request,"v sid id ttlMs op args");
                string sid = Text(request,"sid"), op = Text(request,"op");
                int id = Num(request,"id",Int32.MaxValue,1);
                int ttl = Num(request,"ttlMs",30000,1);
                var a = Obj(request,"args");
                Require(Num(request,"v") == 1 && id > seq && (seq == 0 ? op == "hello" : sid == session && op != "hello"));
                seq = id;
                if (op == "hello") {
                    Shape(a,"clientBuild platform");
                    Text(a,"clientBuild");
                    Require(Text(a,"platform") == "win32");
                    session = sid;
                    Reply(id,new {platform="win32",helperBuild="windows-1",features=new[]{"uia","gdi","sendinput"},
                        limits=new {lineBytes=65536,nodes=500,textChars=2048}});
                    Interlocked.Exchange(ref lastBeat,Now);
                    watchdog = new Timer(Tick,null,20,20);
                } else if (op == "stop" || op == "close") {
                    Halt();
                    if (op == "stop") {
                        Shape(a,"reason epoch");
                        Require(Num(a,"epoch") > 1 && new[]{"abort","user","fault","close"}.Contains(Text(a,"reason")));
                        Reply(id,new {stopped=true,released=!uncertain,remainingKeys=held.Count(k => !k.mouse),remainingButtons=held.Count(k => k.mouse)});
                    } else {
                        Shape(a);
                        Reply(id,new {closed=true,released=!uncertain});
                    }
                    return;
                } else if (op == "pulse") {
                    Shape(a,"epoch");
                    Require(Num(a,"epoch") == 1);
                    Interlocked.Exchange(ref lastBeat,Now);
                    Reply(id,new {epoch=1,stopReady=!stopped && !uncertain});
                } else lock (Gate) {
                    Require(current == 0);
                    changed = false;
                    Interlocked.Exchange(ref deadline,Now+ttl);
                    current = id;
                    var worker = new Thread(() => Work(id,op,a));
                    worker.IsBackground = true;
                    worker.SetApartmentState(ApartmentState.MTA);
                    worker.Start();
                }
            }
        } catch {
            Halt();
            Reply(seq,new Denied("Protocol"));
        } finally {
            if (watchdog != null) watchdog.Dispose();
            Halt();
        }
    }

    const string User = "user32.dll";
    static readonly IntPtr Zero = IntPtr.Zero;
    [StructLayout(LayoutKind.Sequential)] struct Box {
        public int left,top,right,bottom;
        public Rectangle Rect { get { return Rectangle.FromLTRB(left,top,right,bottom); } }
    }
    [DllImport(User)] static extern bool GetWindowRect(IntPtr h,out Box box);
    [DllImport(User)] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport(User)] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport(User)] static extern IntPtr OpenInputDesktop(int flags,bool inherit,int rights);
    [DllImport(User)] static extern bool CloseDesktop(IntPtr h);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h,int kind,StringBuilder name,int size,out int n);
    [DllImport(User)] static extern int GetSystemMetrics(int index);
    [DllImport("kernel32")] static extern int WTSGetActiveConsoleSessionId();
    [DllImport("wtsapi32")] static extern bool WTSQuerySessionInformationW(IntPtr s,int id,int kind,out IntPtr ptr,out int n);
    [DllImport("wtsapi32")] static extern void WTSFreeMemory(IntPtr ptr);
    [DllImport("kernel32")] static extern IntPtr OpenProcess(int rights,bool inherit,int pid);
    [DllImport("advapi32")] static extern bool OpenProcessToken(IntPtr p,int access,out IntPtr handle);
    [DllImport("advapi32")] static extern bool GetTokenInformation(IntPtr handle,int kind,IntPtr data,int size,out int n);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr h);
    [DllImport(User)] static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport(User)] static extern bool IsWindowVisible(IntPtr h);
    [DllImport(User)] static extern bool IsIconic(IntPtr h);
    [DllImport(User)] static extern int GetWindowLongW(IntPtr h,int index);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder b,int max);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder b,int max);
    delegate bool EnumWin(IntPtr h,IntPtr arg);
    [DllImport(User)] static extern bool EnumWindows(EnumWin fn,IntPtr arg);
    [DllImport(User)] static extern IntPtr GetForegroundWindow();
    [DllImport(User)] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport(User)] static extern bool GetCursorPos(out Point p);
    [DllImport(User)] static extern IntPtr WindowFromPoint(Point p);
    [DllImport(User)] static extern IntPtr GetAncestor(IntPtr h,int kind);
    [DllImport(User)] static extern bool ScreenToClient(IntPtr h,ref Point p);
    [DllImport(User)] static extern bool GetClientRect(IntPtr h,out Box b);
    static readonly int SessionId = Process.GetCurrentProcess().SessionId;
    static string Status() {
        Check();
        if (SessionId == 0) return "SessionZero";
        if (!Environment.UserInteractive || WTSGetActiveConsoleSessionId() != SessionId || GetSystemMetrics(0x1000) != 0 ||
            new[]{"SSH_CLIENT","SSH_TTY","SSH_CONNECTION"}.Any(k => Environment.GetEnvironmentVariable(k) != null)) return "RemoteSession";
        IntPtr ptr;
        int n;
        if (!WTSQuerySessionInformationW(Zero,SessionId,25,out ptr,out n)) return "LockUnknown";
        try {
            // WTSINFOEX_LEVEL1 follows a DWORD and padding on x64.
            int start = IntPtr.Size == 8 ? 8 : 4;
            if (n < start+12 || Marshal.ReadInt32(ptr) != 1 || Marshal.ReadInt32(ptr,start) != SessionId) return "LockUnknown";
            if (Marshal.ReadInt32(ptr,start+4) != 0) return "RemoteSession";
            int state = Marshal.ReadInt32(ptr,start+8);
            if (state == 0) return "Locked";
            if (state != 1) return "LockUnknown";
        } finally { WTSFreeMemory(ptr); }
        IntPtr desk = OpenInputDesktop(0,false,1);
        if (desk == Zero) return "SecureDesktop";
        try {
            var name = new StringBuilder(256);
            if (!GetUserObjectInformation(desk,2,name,512,out n)) return "LockUnknown";
            if (!name.ToString().Equals("Default",StringComparison.OrdinalIgnoreCase)) return "SecureDesktop";
        } finally { CloseDesktop(desk); }
        return GetSystemMetrics(80) > 0 ? null : "NoDisplay";
    }
    static void Ready() {
        string error = Status();
        if (error != null) throw new Denied(error);
    }
    static object Probe() {
        var reason = Status();
        var data = new Map {
            {"local",reason != "SessionZero" && reason != "RemoteSession"},{"display",reason == null},
            {"lock",reason == null ? "unlocked" : reason == "Locked" ? "locked" : "unknown"},
            {"holder","Windows PowerShell"},{"stopReady",!stopped && !uncertain},
            {"rights",new[]{new {name="accessibility",state=reason == null ? "granted" : "unknown",setting="UI Automation (same user and integrity)"},
                            new {name="recording",state=reason == null ? "granted" : "unknown",setting="Visible interactive desktop"}}}
        };
        if (reason != null) data["blockedReason"] = reason;
        return data;
    }
    static int Integrity(Process p) {
        IntPtr token;
        // Process.Handle asks for all access, which a normal client does not have
        // for a high-integrity process. Query only the token metadata we need.
        IntPtr process=OpenProcess(0x1000,false,p.Id);
        Require(process!=Zero,"PermissionDenied");
        try { Require(OpenProcessToken(process,8,out token),"PermissionDenied"); }
        finally { CloseHandle(process); }
        try {
            using (var identity = new WindowsIdentity(token))
                Require(identity.User.Equals(WindowsIdentity.GetCurrent().User),"PermissionDenied");
            int size;
            GetTokenInformation(token,25,Zero,0,out size);
            IntPtr storage = Marshal.AllocHGlobal(size);
            try {
                Require(size >= IntPtr.Size && GetTokenInformation(token,25,storage,size,out size),"PermissionDenied");
                var sid = new SecurityIdentifier(Marshal.ReadIntPtr(storage));
                return Int32.Parse(sid.Value.Split('-').Last());
            } finally { Marshal.FreeHGlobal(storage); }
        } finally { CloseHandle(token); }
    }
    static string Normalize(string s) { return Regex.Replace(s.Normalize(NormalizationForm.FormKC),@"[\s\p{Cf}]","").ToLowerInvariant(); }
    static bool Blocked(string s) {
        return Regex.IsMatch(Normalize(s),@"password|securetext|terminal|console|shell|run.?dialog|commandprompt|systemsettings|security|permissions?|privacy|devtools|developertools|protected.?document|credential|\uc554\ud638|\ube44\ubc00\ubc88\ud638|\uc2e4\ud589\ucc3d|\ud130\ubbf8\ub110|\ubcf4\uc548|\uad8c\ud55c|\uac1c\uc778\uc815\ubcf4");
    }
    static string Label(string s) {
        Require(s != null && s.Length <= 2048 && !s.Contains("\0"),"PolicyBlocked");
        return s;
    }
    static bool UnsafeApp(string value) {
        if (String.IsNullOrEmpty(value)) return false;
        var s=Normalize(Path.GetFileName(value));
        if (Blocked(s)) return true;
        // Check components of package IDs as well as file and product names.
        return Regex.IsMatch(s,@"(?:^|[.!_\-])(?:cmd|pwsh|conhost|mmc|regedit|control|explorer|taskmgr|consent|rundll32|mshta|runas|logonui|wt|wscript|cscript|wsl|bash|devenv|code|codeinsiders|vscode|visualstudiocode|visualstudiocodeinsiders|cursor|idea(?:64)?|intellijidea|pycharm(?:64)?|webstorm(?:64)?|rider(?:64)?|mintty|alacritty|wezterm|putty|kitty|ghostty|hyper|warp|konsole|xterm|keepass(?:xc)?|bitwarden|dashlane|lastpass|protonpass|strongbox|settings|immersivecontrolpanel)(?:$|[.!_\-])");
    }
    [DllImport(User)] static extern bool EnumChildWindows(IntPtr parent,EnumWin fn,IntPtr arg);
    [DllImport("kernel32",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern int GetApplicationUserModelId(IntPtr process,ref uint size,StringBuilder name);
    static string PackageId(Process p,bool required) {
        IntPtr process=OpenProcess(0x1000,false,p.Id);
        Require(process!=Zero,"PolicyBlocked");
        try {
            uint size=512;
            var name=new StringBuilder((int)size);
            int status=GetApplicationUserModelId(process,ref size,name);
            // Unpackaged desktop processes have no package or application ID.
            if (!required && (status==15700 || status==15703)) return "";
            string id=name.ToString();
            Require(status==0 && id.Length>0 && !UnsafeApp(id),"PolicyBlocked");
            return id;
        } finally { CloseHandle(process); }
    }
    static IntPtr ContentWindow(IntPtr frame,bool hosted,out int processId) {
        IntPtr content=frame;
        if (hosted) {
            var candidates=new List<IntPtr>();
            EnumChildWindows(frame,delegate(IntPtr h,IntPtr arg) {
                var cls=new StringBuilder(256);
                if (IsWindowVisible(h) && GetClassName(h,cls,cls.Capacity)>0 && cls.ToString()=="Windows.UI.Core.CoreWindow")
                    candidates.Add(h);
                return true;
            },Zero);
            Require(candidates.Count==1,"PolicyBlocked");
            content=candidates[0];
            Require(GetAncestor(content,2)==frame,"StaleRef");
        }
        Require(GetWindowThreadProcessId(content,out processId)!=0,"StaleRef");
        return content;
    }
    static string AppKey(string path,string package) {
        using (var sha = SHA256.Create())
        using (var file = File.OpenRead(path)) {
            Require(Path.IsPathRooted(path) && File.Exists(path) && Path.GetFullPath(path)==path,"PolicyBlocked");
            var version=FileVersionInfo.GetVersionInfo(path);
            Require(!UnsafeApp(Path.GetFileName(path)) && !UnsafeApp(version.OriginalFilename) &&
                !UnsafeApp(version.InternalName) && !UnsafeApp(version.ProductName),"PolicyBlocked");
            var location=Utf8.GetBytes(path.ToUpperInvariant()+(package.Length==0 ? "" : "\0"+package));
            sha.TransformBlock(location,0,location.Length,location,0);
            // The identity includes the full PE image (including its publisher
            // certificate, when present), not just the executable's file name.
            string hash = BitConverter.ToString(sha.ComputeHash(file)).Replace("-","");
            return "win:"+Regex.Replace(Path.GetFileName(path),"[^A-Za-z0-9_.-]","-")+":"+hash;
        }
    }
    sealed class Window {
        public IntPtr handle,content;
        public int pid,framePid,thread;
        public long start,frameStart;
        public bool hosted;
        public string key,app,name,title,image,package;
        public Rectangle area;
        public uint dpi;
        public bool denied,higher;
        public void Verify() {
            Check();
            int owner;
            Require(IsWindowVisible(handle) && GetWindowThreadProcessId(handle,out owner)==thread && framePid==owner,"StaleRef");
            if (denied) throw new Denied("PermissionDenied",name+(higher ? " has higher integrity." : " has unverified integrity.")+" Reopen it as the same user without elevation.");
            int actual;
            Require(ContentWindow(handle,hosted,out actual)==content && actual==pid,"StaleRef");
            if (hosted) {
                using (var frame=Process.GetProcessById(framePid)) {
                    Require(frame.StartTime.Ticks==frameStart && frame.SessionId==SessionId && Integrity(frame)<=self,"StaleRef");
                }
            }
            using (var process = Process.GetProcessById(pid)) {
                Require(process.StartTime.Ticks==start && process.SessionId==SessionId,"StaleRef");
                Require(Integrity(process)<=self,"PermissionDenied");
                Require(process.MainModule.FileName==image && PackageId(process,hosted)==package,"StaleRef");
            }
            var b = new StringBuilder(2049);
            GetWindowText(handle,b,b.Capacity);
            Require(title == b.ToString() && !Blocked(title),"StaleRef");
        }
    }
    static int self;
    static readonly HashSet<string> granted = new HashSet<string>();
    static void Forget(Window w) {
        frames.Remove(w.key);
        trees.Remove(w.key);
        if (pending!=null && pending.tree.w==w) pending=null;
    }
    static readonly Dictionary<string,Window> windows = new Dictionary<string,Window>();
    static object Bounds(Rectangle r) { return new {x=r.Left,y=r.Top,w=r.Width,h=r.Height}; }
    static object ListWindows(string kind, string filter) {
        if (kind=="windows" && filter!=null) granted.Add(filter);
        var names = new HashSet<string>();
        var items = new List<object>();
        bool partial = false;
        var handles = new List<IntPtr>();
        Require(EnumWindows(delegate(IntPtr h,IntPtr arg) { if (IsWindowVisible(h)) handles.Add(h); return true; },Zero),"Unavailable");
        var seen = new HashSet<string>();
        var keys = new Dictionary<string,string>();
        foreach (var h in handles) {
            Ready();
            if (items.Count == 500) { partial = true; break; }
            int pid;
            int thread = GetWindowThreadProcessId(h,out pid);
            if (thread == 0) continue;
            try {
                using (var frame=Process.GetProcessById(pid)) {
                    if (frame.SessionId!=SessionId || UnsafeApp(frame.ProcessName)) continue;
                    var b=new StringBuilder(2049);
                    if (GetClassName(h,b,b.Capacity)==0 || Blocked(b.ToString())) continue;
                    bool hosted=frame.ProcessName.Equals("ApplicationFrameHost",StringComparison.OrdinalIgnoreCase);
                    if (hosted) {
                        if (Integrity(frame)>self || !String.Equals(frame.MainModule.FileName,
                            Path.Combine(Environment.SystemDirectory,"ApplicationFrameHost.exe"),StringComparison.OrdinalIgnoreCase)) continue;
                    } else if (b.ToString()=="ApplicationFrameWindow") continue;
                    int appPid;
                    IntPtr content=ContentWindow(h,hosted,out appPid);
                    if (hosted ? appPid==pid : appPid!=pid) continue;
                    using (var p=Process.GetProcessById(appPid)) {
                        string name=p.ProcessName;
                        if (p.SessionId!=SessionId || name.Length>120 || UnsafeApp(name)) continue;
                        bool elevated, higher=false;
                        try { higher=Integrity(p)>self; elevated=higher; } catch { elevated=true; }
                        string app, package=null, image=null;
                        if (elevated) app="win:"+name+":denied";
                        else {
                            image=p.MainModule.FileName;
                            package=PackageId(p,hosted);
                            string cache=image+"\0"+package;
                            if (!keys.TryGetValue(cache,out app)) keys[cache]=app=AppKey(image,package);
                        }
                        if (Blocked(app)) continue;
                        Box box;
                        if (!GetWindowRect(h,out box) || box.Rect.Width <= 0 || box.Rect.Height <= 0) continue;
                        if (kind == "apps") {
                            if (names.Add(app)) items.Add(new {key=app,name=name});
                            continue;
                        }
                        if (!granted.Contains(app)) continue;
                        string title = name;
                        if (!elevated) {
                            if (GetWindowText(h,b,b.Capacity) <= 0 || b.Length >= 2048 || Blocked(b.ToString())) continue;
                            title = b.ToString();
                        }
                        // Denied handles never become actionable and do not need full process metadata.
                        long start=elevated ? 0 : p.StartTime.Ticks;
                        long frameStart=hosted ? frame.StartTime.Ticks : start;
                        string id = h.ToInt64()+":"+pid+":"+frameStart+":"+thread+":"+content+":"+appPid+":"+start;
                        Window w;
                        if (!windows.TryGetValue(id,out w) || w.app!=app || w.title!=title || w.higher!=higher) {
                            if (w!=null) Forget(w);
                            w = new Window {
                                key=Key(), handle=h, framePid=pid, frameStart=frameStart, hosted=hosted,
                                content=content, pid=appPid, thread=thread, start=start, name=name, title=title,
                                app=app, denied=elevated, higher=higher, image=image, package=package
                            };
                            windows[id]=w;
                        }
                        seen.Add(id);
                        w.area = box.Rect;
                        w.dpi = GetDpiForWindow(h);
                        if (filter == null || filter == app) items.Add(new {key=w.key,app=app,name=title,bounds=Bounds(w.area),scale=Math.Max(1,w.dpi)/96.0});
                    }
                }
            } catch { partial = true; }
        }
        if (kind == "windows") foreach (var id in windows.Keys.Except(seen).ToArray()) {
            Forget(windows[id]);
            windows.Remove(id);
        }
        return new {items=items,partial=partial};
    }
    static Window Find(string key) {
        var w = windows.Values.SingleOrDefault(i => i.key == key);
        Require(w != null,"StaleRef");
        w.Verify();
        return w;
    }

    sealed class Node {
        public string id,role,name,runtime,parent;
        public UI element;
        public string[] path;
        public Rectangle area;
    }
    sealed class Tree {
        public string gen = Key();
        public Window w;
        public List<Node> nodes = new List<Node>();
        public bool truncated;
        public string focused;
    }
    static readonly Dictionary<string,Tree> trees = new Dictionary<string,Tree>();
    static string Runtime(UI e) { return String.Join(".",e.GetRuntimeId()); }
    static Rectangle Area(UI e) {
        var r = e.Current.BoundingRectangle;
        return r.IsEmpty ? Rectangle.Empty : Rectangle.FromLTRB((int)r.X,(int)r.Y,(int)Math.Ceiling(r.Right),(int)Math.Ceiling(r.Bottom));
    }
    static bool Same(UI e, Window w) {
        if (e == null || e.Current.ProcessId != w.pid) return false;
        for (int i=0;i<32 && e!=null;i++,e=TreeWalker.RawViewWalker.GetParent(e)) {
            int h=e.Current.NativeWindowHandle;
            if (h != 0) return new IntPtr(h) == w.handle || GetAncestor(new IntPtr(h),2) == w.handle;
        }
        return false;
    }
    static T Pattern<T>(UI e,AutomationPattern p) where T : class {
        object val;
        return e.TryGetCurrentPattern(p,out val) ? val as T : null;
    }
    static ValuePattern Value(UI e) { return Pattern<ValuePattern>(e,ValuePattern.Pattern); }
    static TogglePattern Toggle(UI e) { return Pattern<TogglePattern>(e,TogglePattern.Pattern); }
    static ScrollPattern Scroll(UI e) { return Pattern<ScrollPattern>(e,ScrollPattern.Pattern); }
    static InvokePattern Invoke(UI e) { return Pattern<InvokePattern>(e,InvokePattern.Pattern); }
    static string ReadValue(UI e) {
        Require(!e.Current.IsPassword,"PolicyBlocked");
        var v=Value(e);
        return v != null ? v.Current.Value : null;
    }
    static void Visit(Tree tree, UI e, Node parent, int depth, int limit, string[] menu) {
        Check();
        if (depth>30 || tree.nodes.Count >= limit) { tree.truncated=true; return; }
        if (e.Current.ProcessId != tree.w.pid || e.Current.IsPassword || Blocked(e.Current.ClassName)) {
            tree.truncated=true;
            return;
        }
        string name = e.Current.Name ?? "";
        if (name.Length>2048 || Blocked(name)) { tree.truncated=true; return; }
        string role = e.Current.ControlType.ProgrammaticName.Split('.').Last();
        if (role == "MenuItem") menu = menu.Concat(new[]{name}).ToArray();
        var node = new Node {id=Key(),role=role,name=Label(name),element=e,area=Area(e),
            parent=parent==null ? null : parent.id,runtime=Runtime(e),path=menu};
        tree.nodes.Add(node);
        if (e.Current.HasKeyboardFocus) tree.focused=node.id;
        var walker=TreeWalker.ControlViewWalker;
        for (UI c=walker.GetFirstChild(e); c!=null;c=walker.GetNextSibling(c)) {
            if (tree.nodes.Count>=limit) { tree.truncated=true; break; }
            Visit(tree,c,node,depth+1,limit,menu);
        }
    }
    static Map Describe(Node node) {
        Check();
        var e=node.element;
        var actions = new List<string>();
        var states = new List<string>();
        var obj=new Map{{"ref",node.id},{"role",node.role},{"name",node.name},{"states",states},{"actions",actions}};
        if (node.parent!=null) obj["parent"]=node.parent;
        if (node.area.Width>0 && node.area.Height>0) obj["bounds"]=Bounds(node.area);
        if (e.Current.HasKeyboardFocus) states.Add("focused");
        if (e.Current.IsEnabled) states.Add("enabled");
        if (e.Current.IsOffscreen) states.Add("offscreen");
        var select = Pattern<SelectionItemPattern>(e,SelectionItemPattern.Pattern);
        if (select!=null && select.Current.IsSelected) states.Add("selected");
        var toggle=Toggle(e);
        if (toggle!=null) {
            actions.Add("toggle");
            if (toggle.Current.ToggleState==ToggleState.On) states.Add("checked");
        }
        if (Invoke(e)!=null) actions.Add(node.role=="MenuItem" ? "menu" : "press");
        if (Scroll(e)!=null) actions.Add("scroll");
        if ((node.role=="Edit" || node.role=="Document") && Value(e)!=null) {
            if (!Value(e).Current.IsReadOnly) actions.Add("set");
            string text=ReadValue(e);
            if (text!=null && text.Length<=2048) obj["value"]=Label(text);
        }
        return obj;
    }
    static Tree Snapshot(Window w,int limit) {
        w.Verify();
        UI root=UI.FromHandle(w.content);
        Require(root.Current.NativeWindowHandle==w.content.ToInt32() && root.Current.ProcessId==w.pid,"StaleRef");
        var tree=new Tree {w=w};
        Visit(tree,root,null,0,limit,new string[0]);
        Require(tree.nodes.Count>0,"PolicyBlocked");
        return tree;
    }
    static object TreeReply(Window w,int limit,bool menus) {
        trees.Remove(w.key);
        var tree=Snapshot(w,limit);
        var result=new Map{{"gen",tree.gen}};
        if (!menus) {
            result["nodes"]=tree.nodes.Select(Describe).ToArray();
            result["truncated"]=tree.truncated;
            if (tree.focused!=null) result["focused"]=tree.focused;
        } else {
            result["items"]=tree.nodes.Where(i => i.role=="MenuItem" && i.path.Length<=12 && i.path.All(t => t.Length>0 && t.Length<=256))
                .Select(i=> new { @ref=i.id,path=i.path,enabled=i.element.Current.IsEnabled && Invoke(i.element)!=null }).ToArray();
        }
        w.Verify();
        trees[w.key]=tree;
        return result;
    }
    static Tree GetTree(Window w,string gen) {
        Tree tree;
        Require(trees.TryGetValue(w.key,out tree) && tree.gen==gen,"StaleRef");
        return tree;
    }
    static void Validate(Node node,Window w) {
        Require(node!=null,"StaleRef");
        UI e=node.element;
        Require(Same(e,w) && node.runtime==Runtime(e) && !e.Current.IsPassword && node.name==e.Current.Name &&
            node.role==e.Current.ControlType.ProgrammaticName.Split('.').Last(),"StaleRef");
        Require(e.Current.IsEnabled,"Unavailable");
    }

    delegate bool Display(IntPtr monitor,IntPtr dc,ref Box area,IntPtr arg);
    [DllImport(User)] static extern bool EnumDisplayMonitors(IntPtr dc,IntPtr clip,Display callback,IntPtr arg);
    [DllImport("shcore")] static extern int GetDpiForMonitor(IntPtr monitor,int kind,out uint x,out uint y);
    [DllImport(User)] static extern bool PrintWindow(IntPtr h,IntPtr dc,int flags);
    [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr h,int kind,out Box area,int size);
    sealed class MonitorInfo {
        public string key;
        public Rectangle area;
        public double scale;
    }
    static List<MonitorInfo> Displays() {
        var result=new List<MonitorInfo>();
        Require(EnumDisplayMonitors(Zero,Zero,delegate(IntPtr h,IntPtr dc,ref Box b,IntPtr arg) {
            uint x,y;
            if (GetDpiForMonitor(h,0,out x,out y)!=0 || x!=y || x==0) return false;
            result.Add(new MonitorInfo {key="display-"+h.ToInt64(),area=b.Rect,scale=x/96.0});
            return true;
        },Zero) && result.Count>0,"NoDisplay");
        return result;
    }
    static string Layout() {
        return String.Join(";",Displays().Select(i=>i.key+":"+i.area+":"+i.scale));
    }
    sealed class Frame {
        public long at;
        public string token=Key(),layout;
        public Rectangle area,dwm;
        public uint dpi;
        public int width,height;
        public double sx,sy;
        public Window w;
        public void Verify() {
            Box b,d;
            Require(w!=null && Now-at<=10000 && layout==Layout() && GetWindowRect(w.handle,out b) && b.Rect==w.area &&
                GetDpiForWindow(w.handle)==dpi && DwmGetWindowAttribute(w.handle,9,out d,16)==0 && d.Rect==dwm,"StaleFrame");
            w.Verify();
        }
    }
    static readonly Dictionary<string,Frame> frames=new Dictionary<string,Frame>();
    static readonly HashSet<string> used=new HashSet<string>();
    static void Permit(Map p,params string[] required) {
        Shape(p,"call epoch deadlineMs approved");
        string call=Text(p,"call");
        var approved=Strings(p,"approved",3,0);
        Require(used.Add(call) && Num(p,"epoch")==1 && !approved.Except(new[]{"front","capture","consequence"}).Any() && !required.Except(approved).Any(),"ConsentRequired");
        var end=Now+Num(p,"deadlineMs",30000,1);
        Interlocked.Exchange(ref deadline,Math.Min(end,Interlocked.Read(ref deadline)));
    }
    // EnumWindows produces z-order. Never accept a surface absent from the
    // user's exact list, even when its owner has an earlier application grant.
    static string[] DisplayScene(Rectangle area,string[] allowed) {
        Ready();
        var handles=new List<IntPtr>();
        Require(EnumWindows(delegate(IntPtr h,IntPtr arg) {
            if (IsWindowVisible(h) && !IsIconic(h)) handles.Add(h);
            return true;
        },Zero),"Unavailable");
        var scene=new List<string>();
        foreach (var h in handles) {
            Box box;
            Require(GetWindowRect(h,out box),"PolicyBlocked");
            if (!area.IntersectsWith(box.Rect)) continue;
            var w=windows.Values.SingleOrDefault(i=>i.handle==h);
            Require(w!=null && allowed.Contains(w.key) && !w.denied && box.Rect==w.area,"PolicyBlocked");
            Require(!Snapshot(w,500).truncated,"PolicyBlocked");
            w.Verify();
            scene.Add(w.key+":"+h.ToInt64()+":"+box.Rect+":"+GetDpiForWindow(h));
        }
        Require(scene.Count>0,"PolicyBlocked");
        Ready();
        return scene.ToArray();
    }
    static void SameScene(string[] before,string[] after) {
        Require(before.SequenceEqual(after),"StaleFrame");
    }
    const int PngLimit=4194304;
    // The part of the image as PNG, made smaller until it fits the limit.
    static byte[] Fitted(Bitmap image,Rectangle crop,double scale,int limit,out Size size) {
        for (;;scale*=0.75) {
            size=new Size(Math.Max(1,(int)(crop.Width*scale)),Math.Max(1,(int)(crop.Height*scale)));
            using (var result=new Bitmap(size.Width,size.Height))
            using (var data=new MemoryStream()) {
                using (var g=Graphics.FromImage(result)) g.DrawImage(image,new Rectangle(Point.Empty,size),crop,GraphicsUnit.Pixel);
                int pixel=result.GetPixel(0,0).ToArgb();
                bool varied=false;
                for (int y=0;!varied && y<size.Height;y+=Math.Max(1,size.Height/100))
                    for (int x=0;x<size.Width;x+=Math.Max(1,size.Width/100))
                        if (result.GetPixel(x,y).ToArgb()!=pixel) { varied=true; break; }
                Require(varied,"CaptureUnavailable");
                result.Save(data,System.Drawing.Imaging.ImageFormat.Png);
                if (data.Length<=limit) return data.ToArray();
            }
        }
    }
    static object Capture(Map args) {
        Shape(args,"target maxPx permit","crop windows");
        string[] allowed=null;
        Permit(Obj(args,"permit"),"capture");
        int max=Num(args,"maxPx",4096,1);
        var target=Obj(args,"target");
        Shape(target,"kind key");
        var key=Text(target,"key");
        frames.Remove(key);
        var f=new Frame {at=Now,layout=Layout()};
        Rectangle area;
        if (Text(target,"kind")=="window") {
            Require(!args.ContainsKey("windows"));
            f.w=Find(key);
            var tree=Snapshot(f.w,500);
            Require(!tree.truncated && !IsIconic(f.w.handle),"PolicyBlocked");
            area=f.w.area;
            f.dpi=f.w.dpi;
            Box dwm=new Box();
            Require(f.dpi>0 && DwmGetWindowAttribute(f.w.handle,9,out dwm,16)==0,"StaleFrame");
            f.dwm=dwm.Rect;
            f.Verify();
        } else {
            Require(Text(target,"kind")=="display");
            var screen=Displays().SingleOrDefault(i=>i.key==key);
            Require(screen!=null,"NoDisplay");
            area=screen.area;
            Require(args.ContainsKey("windows"),"ConsentRequired");
            allowed=Strings(args,"windows",100,1);
        }
        Require(area.Width>0 && area.Height>0 && (long)area.Width*area.Height<=16777216,"Unavailable");
        var crop=new Rectangle(Point.Empty,area.Size);
        if (args.ContainsKey("crop")) {
            var c=Obj(args,"crop");
            Shape(c,"x y w h");
            var r=new Rectangle(Num(c,"x"),Num(c,"y"),Num(c,"w",65536,1),Num(c,"h",65536,1));
            Require(crop.Contains(r),"StaleFrame");
            crop=r;
        }
        f.area=new Rectangle(area.X+crop.X,area.Y+crop.Y,crop.Width,crop.Height);
        double scale=Math.Min(1,max/(double)Math.Max(crop.Width,crop.Height));
        string png;
        Ready();
        using (var image=new Bitmap(area.Width,area.Height,System.Drawing.Imaging.PixelFormat.Format24bppRgb)) {
            using (var g=Graphics.FromImage(image)) {
                if (f.w!=null) {
                    var dc=g.GetHdc();
                    try { Require(PrintWindow(f.w.handle,dc,2),"CaptureUnavailable"); }
                    finally { g.ReleaseHdc(dc); }
                } else {
                    var before=DisplayScene(area,allowed);
                    Require(f.layout==Layout(),"StaleFrame");
                    g.CopyFromScreen(area.Location,Point.Empty,area.Size);
                    SameScene(before,DisplayScene(area,allowed));
                    Require(f.layout==Layout(),"StaleFrame");
                }
            }
            Size size;
            png=Convert.ToBase64String(Fitted(image,crop,scale,PngLimit,out size));
            // Positions in the picture count from the size it was sent in.
            f.width=size.Width;
            f.height=size.Height;
            f.sx=f.width/(double)crop.Width;
            f.sy=f.height/(double)crop.Height;
        }
        Ready();
        if (f.w!=null) f.Verify();
        frames[key]=f;
        return new {frame=f.token,target=target,width=f.width,height=f.height,usable=f.w!=null,png64=png,
            regions=new[]{new {pixels=Bounds(new Rectangle(0,0,f.width,f.height)),logical=Bounds(f.area),sx=f.sx,sy=f.sy}}};
    }
    static void Client(Window w,Point p) {
        Box b;
        Require(GetAncestor(WindowFromPoint(p),2)==w.handle && GetClientRect(w.handle,out b) && ScreenToClient(w.handle,ref p) && b.Rect.Contains(p),"StaleFrame");
    }
    static Point Hit(Tree tree,Map point,out Node node) {
        Shape(point,"frame x y");
        Frame f;
        Require(frames.TryGetValue(tree.w.key,out f) && f.token==Text(point,"frame"),"StaleFrame");
        f.Verify();
        int x=Num(point,"x"),y=Num(point,"y");
        Require(x<f.width && y<f.height,"StaleFrame");
        var p=new Point(f.area.X+(int)(x/f.sx),f.area.Y+(int)(y/f.sy));
        Client(tree.w,p);
        var e=UI.FromPoint(new System.Windows.Point(p.X,p.Y));
        Require(Same(e,tree.w) && !e.Current.IsPassword,"StaleFrame");
        node=tree.nodes.SingleOrDefault(i=>i.runtime==Runtime(e));
        Require(node!=null && node.area==Area(e) && node.area.Contains(p),"StaleFrame");
        Validate(node,tree.w);
        return p;
    }

    [StructLayout(LayoutKind.Sequential)] struct Mouse {
        public int x,y,data,flags,time;
        public IntPtr extra;
    }
    [StructLayout(LayoutKind.Sequential)] struct KeyData {
        public ushort vk,scan;
        public int flags,time;
        public IntPtr extra;
    }
    [StructLayout(LayoutKind.Explicit)] struct Event {
        [FieldOffset(0)] public Mouse mouse;
        [FieldOffset(0)] public KeyData key;
    }
    [StructLayout(LayoutKind.Sequential)] struct Input {
        public int type;
        public Event ev;
    }
    [DllImport(User)] static extern uint SendInput(uint count,Input[] input,int size);
    [DllImport(User)] static extern short GetAsyncKeyState(int key);
    [DllImport(User)] static extern bool SetCursorPos(int x,int y);
    sealed class Pressed {
        public bool mouse;
        public int vk;
        public Input up;
    }
    static readonly List<Pressed> held=new List<Pressed>();
    static bool Down(int key) { return GetAsyncKeyState(key)<0; }
    static bool Send(Input i) { return SendInput(1,new[]{i},Marshal.SizeOf(typeof(Input)))==1; }
    static void Release() {
        for (int i=held.Count-1;i>=0;i--) {
            var k=held[i];
            IntPtr d=OpenInputDesktop(0,false,1);
            bool safe=d!=Zero;
            if (safe) CloseDesktop(d);
            if (!safe || !Send(k.up) || (k.vk!=0 && !SpinWait.SpinUntil(()=>!Down(k.vk),50))) uncertain=true;
            else held.RemoveAt(i);
        }
        if (uncertain) stopped=true;
    }
    static void CheckPointer(IntPtr target,Point expected) {
        Point cursor;
        Require(GetCursorPos(out cursor) && cursor==expected && GetAncestor(WindowFromPoint(cursor),2)==target,"StaleFrame");
        Box box;
        Require(GetClientRect(target,out box) && ScreenToClient(target,ref cursor) && box.Rect.Contains(cursor),"StaleFrame");
    }
    static bool Focused(Node node,Window w) {
        UI focused=UI.FocusedElement;
        return Same(focused,w) && Runtime(focused)==node.runtime && focused.Equals(node.element) &&
            focused.Current.HasKeyboardFocus && !focused.Current.IsPassword;
    }
    static void Press(Plan plan,int vk,ushort scan,bool mouse) {
        Window w=plan.tree.w;
        Ready();
        w.Verify();
        // Provider calls must not hold up stop or release.
        if (!mouse) Require(Focused(plan.node,w),"FocusChanged");
        lock (Gate) {
            Check();
            Require(GetForegroundWindow()==w.handle,"FocusChanged");
            Require(vk==0 || !Down(vk),"Busy");
            var down=new Input();
            if (mouse) down.ev.mouse.flags=2;
            else {
                down.type=1;
                down.ev.key.vk=(ushort)vk;
                down.ev.key.scan=scan;
                if (vk==0) down.ev.key.flags=4;
            }
            var up=down;
            if (mouse) up.ev.mouse.flags=4;
            else up.ev.key.flags|=2;
            Require(!new[]{16,17,18,91,92}.Any(key=>Down(key) && !held.Any(k=>!k.mouse && k.vk==key)),"Busy");
            Require(!new[]{1,2,4,5,6}.Any(Down),"Busy");
            if (mouse) CheckPointer(w.handle,plan.start);
            Check();
            held.Add(new Pressed {mouse=mouse,vk=vk,up=up});
            changed=true;
            if (!Send(down)) {
                held.RemoveAt(held.Count-1);
                throw new Denied("InputDenied");
            }
        }
    }
    static void Lift() {
        lock (Gate) Release();
        Check();
    }
    delegate void Listener(IntPtr hook,int kind,IntPtr h,int obj,int child,int thread,int time);
    [DllImport(User)] static extern IntPtr SetWinEventHook(int first,int last,IntPtr module,Listener callback,int pid,int thread,int flags);
    [DllImport(User)] static extern bool UnhookWinEvent(IntPtr hook);
    [StructLayout(LayoutKind.Sequential)] struct Msg {
        public IntPtr h;
        public int msg;
        public IntPtr wParam,lParam;
        public uint time;
        public Point pt;
        public uint reserved;
    }
    [DllImport(User)] static extern bool PeekMessage(out Msg msg,IntPtr hwnd,int first,int last,int flags);
    [DllImport(User)] static extern IntPtr DispatchMessage(ref Msg msg);
    sealed class Watch : IDisposable {
        readonly Listener listener;
        readonly List<IntPtr> hooks=new List<IntPtr>();
        public int events;
        public readonly IntPtr front=GetForegroundWindow();
        public Point cursor;
        public Watch() {
            listener=delegate(IntPtr hook,int kind,IntPtr h,int obj,int child,int thread,int time) {
                if (kind!=0x800b || obj==-9) events++;
            };
            Require(GetCursorPos(out cursor) && front!=Zero,"BackgroundUnavailable");
            foreach (var kind in new[]{3,0x8005,0x800b}) {
                var h=SetWinEventHook(kind,kind,Zero,listener,0,0,0);
                if (h==Zero) { Dispose(); throw new Denied("BackgroundUnavailable"); }
                hooks.Add(h);
            }
        }
        public void Pump(bool background) {
            Msg m;
            while (PeekMessage(out m,Zero,0,0,1)) { Check(); DispatchMessage(ref m); }
            if (!background) return;
            Point p;
            Require(events==0 && GetCursorPos(out p) && p==cursor && front==GetForegroundWindow(),"FocusChanged");
        }
        public void Dispose() {
            foreach (var h in hooks) UnhookWinEvent(h);
            GC.KeepAlive(listener);
        }
    }
    sealed class Plan {
        public string token=Key(),action,proof,route,prior;
        public bool consequence;
        public bool? focused;
        public long expires;
        public Tree tree;
        public Node node;
        public Map intent,parameters;
        public Point start,end;
    }
    static Plan pending;
    static readonly Dictionary<string,int> keyCodes=new Dictionary<string,int> {
        {"shift",16},{"control",17},{"s",83},{"enter",13},{"return",13},{"space",32},
        {"backspace",8},{"tab",9},{"escape",27},{"left",37},{"up",38},{"right",39},{"down",40}
    };
    static bool Consequential(string action,string role,string name,string[] path) {
        string label=Normalize(name);
        string context=Normalize(role+name+String.Join("",path));
        Require(!Blocked(context),"PolicyBlocked");
        if (Regex.IsMatch(context,"buy|purchase|sell|pay|transfer|send|submit|post|publish|delete|remove|erase|empty|trash|save|overwrite|allow|install|order|checkout|share|reply|confirm|authorize|approve|reset|format|\uad6c\ub9e4|\uad6c\uc785|\ud310\ub9e4|\uc9c0\ubd88|\uacb0\uc81c|\uc1a1\uae08|\uc774\uccb4|\uc804\uc1a1|\ubcf4\ub0b4|\uac8c\uc2dc|\uc0ad\uc81c|\uc81c\uac70|\uc9c0\uc6b0|\ube44\uc6b0|\uc800\uc7a5|\ub36e\uc5b4\uc4f0|\ud655\uc778|\uc2b9\uc778|\uc124\uce58|\uacf5\uc720|\ud5c8\uc6a9|\uc8fc\ubb38|\ub2f5\uc7a5")) return true;
        if (Regex.IsMatch(label,"^(ok|yes|\uc608|\ub124)$")) return true;
        if (action=="chord") return true;
        if (!new[]{"press","toggle","menu","click","drag"}.Contains(action)) return false;
        // Unknown effects (including icons and untranslated labels) need a permit.
        // A menu path with unknown ancestors is not a harmless leaf by itself.
        return !new[]{"mark","zoom","zoomin","zoomout","nextpage","previouspage","preview","refresh","expand","collapse"}.Contains(label)
            || path.Any(part=>Normalize(part)!=label);
    }
    static bool TextRisk(string action,string prior,string value) {
        return Regex.IsMatch(value,@"[\p{Cc}\p{Zl}\p{Zp}]") ||
            (action=="set" && !String.IsNullOrEmpty(prior) && prior!=value);
    }
    static Plan Inspect(Map intent) {
        Shape(intent,"action win gen ref route params");
        var w=Find(Text(intent,"win"));
        var t=GetTree(w,Text(intent,"gen"));
        var n=t.nodes.SingleOrDefault(i=>i.id==Text(intent,"ref"));
        Validate(n,w);
        var e=n.element;
        var p=Obj(intent,"params");
        string action=Text(intent,"action"),route=Text(intent,"route");
        Require(route=="background" || route=="foreground");
        // UIA's auto-focus flag alone did not stop stock controls activating
        // their parent in testing. Only admit an explicit non-activating tool
        // window, or the OS-provided native Edit value provider.
        if (route=="background") {
            bool passive=(GetWindowLongW(w.handle,-20)&0x08000000)!=0;
            bool editor=action=="set" && e.Current.ClassName=="Edit" && e.Current.FrameworkId=="Win32";
            Require((passive && (action=="set" || !e.Current.IsKeyboardFocusable)) || editor,"BackgroundUnavailable");
        }
        bool risk=Consequential(action,n.role,n.name,n.path);
        var plan=new Plan {action=action,route=route,tree=t,node=n,parameters=p,intent=intent,consequence=risk,expires=Now+30000};
        if (action=="type" || action=="chord") {
            // An inactive window has no system focus to attest. After activation,
            // Execute and every individual key-down still require that exact node.
            if (GetForegroundWindow()==w.handle) {
                plan.focused=Focused(n,w);
                Require(plan.focused.Value,"FocusChanged");
            }
        }
        if (new[]{"click","drag","chord","type","focus","raise"}.Contains(action)) Require(route=="foreground","BackgroundUnavailable");
        switch (action) {
            case "type": case "set": {
                Shape(p,"text");
                var value=Text(p,"text",2048,action=="set" ? 0 : 1);
                Require((n.role=="Edit" || n.role=="Document") && Value(e)!=null && !Value(e).Current.IsReadOnly,"BackgroundUnavailable");
                plan.prior=ReadValue(e);
                Require(plan.prior!=null,"Unavailable");
                plan.consequence |= TextRisk(action,plan.prior,value);
                plan.proof=action=="type" ? "inserted" : plan.prior==value ? "unchanged" : "value";
                break;
            }
            case "press": case "menu": case "toggle": case "click": {
                if (action=="menu") {
                    Shape(p,"path");
                    var path=Strings(p,"path",12,1);
                    Require(n.role=="MenuItem" && n.path.SequenceEqual(path) && t.nodes.Count(i=>i.role=="MenuItem" && i.path.SequenceEqual(path))==1,"PolicyBlocked");
                } else if (action=="click") {
                    Shape(p,"point");
                    Node hit;
                    plan.start=Hit(t,Obj(p,"point"),out hit);
                    Require(hit==n,"StaleFrame");
                } else Shape(p);
                if (action=="toggle" || (action=="click" && Toggle(e)!=null)) {
                    Require(Toggle(e)!=null,"Unavailable");
                    plan.prior=Toggle(e).Current.ToggleState.ToString();
                    plan.proof="toggle";
                } else {
                    Require(Invoke(e)!=null && (n.role=="Button" || action=="menu"),"BackgroundUnavailable");
                    plan.proof="target-label";
                }
                break;
            }
            case "raise": case "focus":
                Shape(p);
                Require(action=="raise" ? n.parent==null : e.Current.IsKeyboardFocusable,"Unavailable");
                plan.proof=action;
                break;
            case "chord": {
                Shape(p,"keys");
                string combo=String.Join(",",Strings(p,"keys",4,1,20)).ToLowerInvariant();
                Require(Regex.IsMatch(combo,"^(shift,)?(left|right|up|down|space|backspace)$") && n.role=="Edit" && Value(e)!=null && !Value(e).Current.IsReadOnly,"PolicyBlocked");
                plan.prior=ReadValue(e);
                plan.consequence=true;
                plan.proof="value-change";
                break;
            }
            case "scroll": {
                Shape(p,"dx dy","point");
                int x=Num(p,"dx",1000,-1000), y=Num(p,"dy",1000,-1000);
                Require((x==0)!=(y==0));
                var scroll=Scroll(e);
                Require(scroll!=null && (x==0 ? scroll.Current.VerticallyScrollable : scroll.Current.HorizontallyScrollable),"BackgroundUnavailable");
                plan.prior=(x==0 ? scroll.Current.VerticalScrollPercent : scroll.Current.HorizontalScrollPercent).ToString();
                if (p.ContainsKey("point")) { Node hit; Hit(t,Obj(p,"point"),out hit); Require(n==hit,"StaleFrame"); }
                plan.proof="scroll";
                break;
            }
            case "drag": {
                Shape(p,"from to");
                Node start,end;
                plan.start=Hit(t,Obj(p,"from"),out start);
                plan.end=Hit(t,Obj(p,"to"),out end);
                Require(n==start && start==end && plan.start!=plan.end,"StaleFrame");
                plan.proof="target-label";
                break;
            }
            default: throw new Denied("Protocol");
        }
        return plan;
    }


    // Windows SDK UIAutomationClient: the .NET Framework wrapper defaults to
    // activating windows. Acquire each pattern from a no-auto-focus COM client.
    // _VtblGap entries skip unused methods of the published IUnknown contracts.
    [ComImport,Guid("34723aff-0c9d-49d0-9896-7ab52df8cd8a"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Client2 {
        void _VtblGap1_3();
        NativeElement FromHandle(IntPtr h);
        void _VtblGap2_14();
        [return:MarshalAs(UnmanagedType.IUnknown)] object TrueCondition();
        void _VtblGap3_36();
        [return:MarshalAs(UnmanagedType.Bool)] bool AutoFocus();
        void SetAutoFocus([MarshalAs(UnmanagedType.Bool)] bool focus);
    }
    [ComImport,Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface NativeElement {
        void _VtblGap1_1();
        [return:MarshalAs(UnmanagedType.SafeArray,SafeArraySubType=VarEnum.VT_I4)] int[] RuntimeId();
        void _VtblGap2_1();
        Elements FindAll(int scope,[MarshalAs(UnmanagedType.IUnknown)] object condition);
        void _VtblGap3_9();
        [return:MarshalAs(UnmanagedType.IUnknown)] object Pattern(int id);
    }
    [ComImport,Guid("14314595-b4bc-4055-95f2-58f2e42c9855"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Elements {
        int Length();
        NativeElement At(int index);
    }
    [ComImport,Guid("fb377fbe-8ea6-46d5-9c73-6499642d3059"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface NativeInvoke { void Invoke(); }
    [ComImport,Guid("a94cd8b1-0844-4cd6-9d2d-640537ab39e9"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface NativeValue { void SetValue([MarshalAs(UnmanagedType.BStr)] string text); }
    [ComImport,Guid("88f4d42a-e881-459d-a77c-73bbbb7e02dc"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface NativeScroll { void Scroll(ScrollAmount dx,ScrollAmount dy); }
    [ComImport,Guid("94cf8058-9b8d-4ab9-8bfd-4cd0a33c8c70"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface NativeToggle { void Toggle(); }
    static T Quiet<T>(Plan plan,AutomationPattern type) where T:class {
        var client=(Client2)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("e22ad333-b25f-460c-83d0-0581107395c9")));
        client.SetAutoFocus(false);
        Require(!client.AutoFocus(),"BackgroundUnavailable");
        var root=client.FromHandle(plan.tree.w.content);
        var elements=root.FindAll(7,client.TrueCondition());
        int count=elements.Length();
        Require(count<=500,"BackgroundUnavailable");
        for (int i=0;i<count;i++) {
            var item=elements.At(i);
            if (String.Join(".",item.RuntimeId())!=plan.node.runtime) continue;
            var provider=item.Pattern(type.Id) as T;
            Require(provider!=null,"BackgroundUnavailable");
            Ready();
            plan.tree.w.Verify();
            Validate(plan.node,plan.tree.w);
            Check();
            changed=true;
            return provider;
        }
        throw new Denied("StaleRef");
    }
    static bool Observed(Plan plan) {
        var e=plan.node.element;
        var p=plan.parameters;
        switch (plan.proof) {
            case "value": case "unchanged": return ReadValue(e)==Text(p,"text",2048,0);
            case "inserted": {
                string text=ReadValue(e),key=Text(p,"text",2048);
                if (text==null || text.Length!=plan.prior.Length+key.Length) return false;
                for (int i=0;i<=plan.prior.Length;i++)
                    if (text.IndexOf(key,i,StringComparison.Ordinal)==i && text.Remove(i,key.Length)==plan.prior) return true;
                return false;
            }
            case "value-change": return ReadValue(e)!=plan.prior;
            case "toggle": return Toggle(e).Current.ToggleState.ToString()!=plan.prior;
            case "scroll": {
                var state=Scroll(e).Current;
                int x=Num(p,"dx",1000,-1000),y=Num(p,"dy",1000,-1000);
                return ((x==0 ? state.VerticalScrollPercent : state.HorizontalScrollPercent)-Double.Parse(plan.prior))*(x+y)>0;
            }
            case "focus": return e.Current.HasKeyboardFocus;
            case "raise": return GetForegroundWindow()==plan.tree.w.handle;
            default: return e.Current.Name!=plan.node.name;
        }
    }
    static void Move(Window w,Point p) {
        Ready();
        Client(w,p);
        lock (Gate) {
            Check();
            Require(GetForegroundWindow()==w.handle,"FocusChanged");
            changed=true;
            Require(SetCursorPos(p.X,p.Y),"InputDenied");
        }
    }
    [DllImport(User)] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int width,int height,uint flags);
    // Every visible top-level window, the uppermost first.
    static List<IntPtr> Stack() {
        var list=new List<IntPtr>();
        EnumWindows(delegate(IntPtr h,IntPtr arg) { if (IsWindowVisible(h)) list.Add(h); return true; },Zero);
        return list;
    }
    // Where the window belongs now: the last window beneath it that used to sit above it, or zero.
    // The walk stops once it meets a window that already sat deeper earlier, so anything the person
    // has lowered in the meantime keeps the place they gave it.
    static IntPtr Covered(List<IntPtr> before,List<IntPtr> now,IntPtr window) {
        int formerRank=before.IndexOf(window);
        int nowRank=now.IndexOf(window);
        if (formerRank<0 || nowRank<0) return Zero;
        IntPtr under=Zero;
        foreach (var other in now.Skip(nowRank+1)) {
            int otherFormer=before.IndexOf(other);
            if (otherFormer>formerRank) break;
            if (otherFormer>=0) under=other;
        }
        return under;
    }
    // Bringing a window forward lifts it over all others, and the return leaves it right behind the
    // front one. An order that does not come back is no failure of the input.
    static void PutUnder(List<IntPtr> before,IntPtr window) {
        if (GetForegroundWindow()==window) return;
        IntPtr above=Covered(before,Stack(),window);
        if (above==Zero) return;
        // No size, no move, no activation, and no waiting for a window that hangs.
        SetWindowPos(window,above,0,0,0,0,0x4000|0x10|0x2|0x1);
        SpinWait.SpinUntil(()=>Covered(before,Stack(),window)==Zero,100);
    }
    static void Execute(Plan plan,Watch watch) {
        var w=plan.tree.w;
        var e=plan.node.element;
        var p=plan.parameters;
        bool bg=plan.route=="background";
        bool pointer=plan.action=="drag" || plan.action=="click";
        Point last=watch.cursor;
        bool brought=false;
        List<IntPtr> before=null;
        try {
            if (!bg) Require(!IsIconic(w.handle),"ForegroundDenied");
            if (!bg && watch.front!=w.handle) {
                Check();
                before=Stack();
                Require(SetForegroundWindow(w.handle) && SpinWait.SpinUntil(()=>GetForegroundWindow()==w.handle,250),"ForegroundDenied");
                changed=brought=true;
            }
            Ready();
            w.Verify();
            Validate(plan.node,w);
            watch.Pump(bg);
            Check();
            switch (plan.action) {
                case "raise": break;
                case "focus": changed=true; e.SetFocus(); break;
                case "press": case "menu": Quiet<NativeInvoke>(plan,InvokePattern.Pattern).Invoke(); break;
                case "toggle": Quiet<NativeToggle>(plan,TogglePattern.Pattern).Toggle(); break;
                case "set":
                    if (plan.proof!="unchanged") {
                        var editor=Quiet<NativeValue>(plan,ValuePattern.Pattern);
                        Require(ReadValue(e)==plan.prior,"StaleRef");
                        Check();
                        editor.SetValue(Text(p,"text",2048,0));
                    }
                    break;
                case "scroll": {
                    int x=Num(p,"dx",1000,-1000),y=Num(p,"dy",1000,-1000);
                    ScrollAmount dir=x+y>0 ? ScrollAmount.SmallIncrement : ScrollAmount.SmallDecrement;
                    Quiet<NativeScroll>(plan,ScrollPattern.Pattern).Scroll(x==0 ? ScrollAmount.NoAmount : dir,y==0 ? ScrollAmount.NoAmount : dir);
                    break;
                }
                case "type": case "chord":
                    Require(!new[]{1,2,16,17,18,91,92}.Any(Down),"Busy");
                    Require(e.Current.HasKeyboardFocus && UI.FocusedElement.Equals(e),"FocusChanged");
                    if (plan.action=="type") {
                        foreach (char ch in Text(p,"text",2048)) {
                            Press(plan,0,ch,false);
                            Lift();
                        }
                    } else {
                        foreach (string k in Strings(p,"keys",4,1,20)) Press(plan,keyCodes[k.ToLowerInvariant()],0,false);
                        Lift();
                    }
                    break;
                case "click": case "drag":
                    Require(!new[]{1,2,16,17,18,91,92}.Any(Down),"Busy");
                    Move(w,plan.start);
                    last=plan.start;
                    Client(w,last);
                    Press(plan,1,0,true);
                    if (plan.action=="drag") {
                        for (int i=1;i<=24;i++) {
                            Point currentPos;
                            Require(GetCursorPos(out currentPos) && currentPos==last,"FocusChanged");
                            Point next=new Point(plan.start.X+(plan.end.X-plan.start.X)*i/24,plan.start.Y+(plan.end.Y-plan.start.Y)*i/24);
                            Move(w,next);
                            last=next;
                            Thread.Yield();
                        }
                        CheckPointer(w.handle,plan.end);
                    }
                    Lift();
                    break;
            }
            var end=Now+500;
            for (;;) {
                Ready();
                watch.Pump(bg);
                if (Observed(plan)) break;
                Require(Now<end,"Unconfirmed");
                Thread.Yield();
            }
            watch.Pump(bg);
        } finally {
            lock (Gate) Release();
            if (!stopped && !bg) {
                Point pos;
                if (pointer && last!=watch.cursor) {
                    Require(GetForegroundWindow()==w.handle && GetCursorPos(out pos) && pos==last &&
                        SetCursorPos(watch.cursor.X,watch.cursor.Y) && GetCursorPos(out pos) && pos==watch.cursor,"RestoreFailed");
                }
                if (before!=null && plan.action!="raise" && plan.action!="focus") {
                    if (brought) Require(GetForegroundWindow()==w.handle && SetForegroundWindow(watch.front) &&
                        SpinWait.SpinUntil(()=>GetForegroundWindow()==watch.front,250),"RestoreFailed");
                    PutUnder(before,w.handle);
                }
            }
        }
    }
    static object Commit(Map args) {
        var plan=pending;
        pending=null;
        Shape(args,"ticket permit");
        Require(plan!=null && plan.token==Text(args,"ticket") && Now<plan.expires,"ConsentRequired");
        var need=new List<string>();
        if (plan.route=="foreground") need.Add("front");
        if (plan.consequence) need.Add("consequence");
        Permit(Obj(args,"permit"),need.ToArray());
        using (var mutex=new Mutex(false,@"Local\numaru-screen-"+WindowsIdentity.GetCurrent().User.Value)) {
            Require(mutex.WaitOne(0),"Busy");
            try {
                var again=Inspect(plan.intent);
                Require(plan.focused==again.focused && plan.node==again.node && plan.proof==again.proof && plan.prior==again.prior &&
                    plan.start==again.start && plan.end==again.end && plan.consequence==again.consequence,"StaleRef");
                frames.Clear();
                using (var watch=new Watch()) {
                    Check();
                    Execute(plan,watch);
                    return new {route=plan.route,observed=plan.proof,focusChanges=watch.events,restored=true,released=!uncertain};
                }
            } finally { mutex.ReleaseMutex(); }
        }
    }
    static object Dispatch(string op,Map a) {
        Check();
        if (op=="probe") { Shape(a); return Probe(); }
        Ready();
        Require(SetThreadDpiAwarenessContext(new IntPtr(-4))!=Zero,"DpiUnknown");
        using (var me=Process.GetCurrentProcess()) self=Integrity(me);
        switch (op) {
            case "list": {
                Shape(a,"kind","app");
                var kind=Text(a,"kind");
                if (kind=="displays") return new {items=Displays().Select(d=>new {key=d.key,name=d.key,bounds=Bounds(d.area),scale=d.scale}).ToArray(),partial=false};
                Require(kind=="windows" || kind=="apps");
                return ListWindows(kind,a.ContainsKey("app") ? Text(a,"app") : null);
            }
            case "tree": case "menus":
                Shape(a,op=="tree" ? "win maxNodes" : "win");
                return TreeReply(Find(Text(a,"win")),op=="tree" ? Num(a,"maxNodes",500,1) : 500,op=="menus");
            case "locate": {
                Shape(a,"win gen point");
                var t=GetTree(Find(Text(a,"win")),Text(a,"gen"));
                Node n;
                Hit(t,Obj(a,"point"),out n);
                return new {@ref=n.id};
            }
            case "capture": return Capture(a);
            case "inspect": {
                Shape(a,"intent");
                pending=null;
                var plan=Inspect(Obj(a,"intent"));
                pending=plan;
                var inspected=new Map {
                    {"ticket",plan.token},{"app",plan.tree.w.app},{"win",plan.tree.w.key},
                    {"role",plan.node.role},{"name",plan.node.name},{"path",plan.node.path},
                    {"risk",plan.consequence ? new[]{"consequence"} : new string[0]},
                    {"route",plan.route},{"proof",plan.proof},{"expiresMs",30000}
                };
                if (plan.focused.HasValue) inspected["focused"]=plan.focused.Value;
                return inspected;
            }
            case "commit": return Commit(a);
            default: throw new Denied("Protocol");
        }
    }
}
'@
[DesktopChannel]::Run()
