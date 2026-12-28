using System;
using System.Drawing;
using System.Windows.Forms;
using System.Threading;
using System.Runtime.InteropServices;
using System.IO;

// This button advertises a focus-neutral action through its accessibility provider.
public class ActionButton : Button {
    sealed class ActionPeer : ControlAccessibleObject {
        readonly ActionButton button;
        public ActionPeer(ActionButton owner) : base(owner) { button=owner; }
        public override AccessibleRole Role { get { return AccessibleRole.PushButton; } }
        public override string DefaultAction { get { return "Press"; } }
        public override void DoDefaultAction() { button.BeginInvoke(new Action(button.PerformClick)); }
    }
    protected override AccessibleObject CreateAccessibilityInstance() { return new ActionPeer(this); }
}
public class Fixture : Form {
    [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32")] static extern bool AllowSetForegroundWindow(int pid);
    [DllImport("user32")] static extern bool LockSetForegroundWindow(int mode);
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32")] static extern void mouse_event(uint flags,int x,int y,int data,IntPtr extra);
    static void ActivateFixture(Form form) {
        // Test-only desktop arrangement. Never click an unverified point.
        form.TopMost=true;
        Point p=form.PointToScreen(new Point(10,30));
        Cursor.Position=p;
        if (WindowFromPoint(p)!=form.Handle) throw new InvalidOperationException("Fixture obstructed");
        mouse_event(2,0,0,0,IntPtr.Zero);
        mouse_event(4,0,0,0,IntPtr.Zero);
        form.TopMost=false;
    }
    const string log="events.txt";
    static void Record(string msg) { File.AppendAllText(log,msg+"\n"); }
    readonly TextBox input=new TextBox {Name="input", AccessibleName="Entry",Text="seed",Width=240,Left=24,Top=55};
    readonly Button button=new ActionButton {Text="Count",Width=110,Left=24,Top=100};
    readonly Button ignore=new ActionButton {Text="Ignore",Width=110,Left=160,Top=100};
    readonly Label pad=new Label {Text="Drag area",BackColor=Color.AliceBlue,Left=24,Top=160,Width=250,Height=80};
    readonly ListBox list=new ListBox {AccessibleName="Rows",Left=300,Top=54,Height=200,Width=160};
    readonly TextBox secret=new TextBox {AccessibleName="Private",Text="never-export-this",PasswordChar='*',Left=24,Top=300};
    readonly Form front=new Form {Text="Observer",Width=270,Height=160,StartPosition=FormStartPosition.Manual,Left=620,Top=80};
    public Fixture(string mode,int helper) {
        Width=520; Height=420; Left=40; Top=40;
        StartPosition=FormStartPosition.Manual;
        Text="Window under test";
        var menu=new MenuStrip();
        var choice=new ToolStripMenuItem("Mark");
        var send=new ToolStripMenuItem("Send");
        choice.Click+=delegate { Record("menu"); choice.Text="Marked"; };
        send.Click+=delegate { Record("send"); send.Text="Sent"; };
        menu.Items.Add(choice);
        menu.Items.Add(send);
        Controls.AddRange(new Control[]{input,button,ignore,pad,list,menu});
        if (mode=="win-tree") Controls.Add(secret);
        for (int i=0;i<80;i++) list.Items.Add("Row "+i);
        button.Click+=delegate { Record("invoke"); button.Text="Counted"; };
        ignore.Click+=delegate { Record("ignored"); };
        input.TextChanged+=delegate { Record("value"); };
        input.KeyDown+=delegate { Record("keydown"); };
        input.KeyUp+=delegate { Record("keyup"); };
        pad.MouseDown+=delegate { Record("down"); pad.Capture=true; };
        pad.MouseUp+=delegate(object sender,MouseEventArgs e) {
            Record("up:"+e.X+","+e.Y);
            pad.Text="Dropped"; pad.Capture=false;
        };
        Activated+=delegate { Record("active"); };
        front.Activated+=delegate { Record("observer"); };
        var hide=new EventWaitHandle(false,EventResetMode.AutoReset,"ScreenHide");
        var shift=new EventWaitHandle(false,EventResetMode.AutoReset,"ScreenMove");
        var cancel=new EventWaitHandle(false,EventResetMode.AutoReset,"ScreenQuit");
        var blur=new EventWaitHandle(false,EventResetMode.AutoReset,"ScreenBlur");
        var t=new Thread(delegate() {
            for (;;) {
                int cmd=WaitHandle.WaitAny(new WaitHandle[]{hide,shift,cancel,blur});
                if (cmd==2) { BeginInvoke(new Action(Close)); break; }
                BeginInvoke(new Action(delegate {
                    if (cmd==3) { if (ignore.Focus()) Record("blurred"); return; }
                    if (cmd==0) button.Dispose();
                    else Left+=10;
                    Record("changed");
                }));
            }
        });
        t.IsBackground=true;
        Shown+=delegate {
            t.Start();
            input.Focus(); input.SelectionStart=input.TextLength; input.SelectionLength=0;
            front.Show();
            front.MouseUp+=delegate {
            if (mode=="win-click" || mode=="win-pointer" || mode=="win-stop" || mode=="win-dpi") SetForegroundWindow(Handle);
            else SetForegroundWindow(front.Handle);
            if (mode=="win-foreground") Record("grant:"+AllowSetForegroundWindow(helper));
            if (mode=="win-denied") { WindowState=FormWindowState.Minimized; Record("minimized"); }
            Record("handles:"+Handle+","+front.Handle);
            Record("ready");
            };
            ActivateFixture(front);
        };
        // Shown fires after native child handles are created.
    }
    [STAThread] public static void Main(string[] args) {
        Application.EnableVisualStyles();
        Application.Run(new Fixture(args[0],Int32.Parse(args[1])));
    }
}
