using System;
using System.IO;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Runtime.InteropServices;
using System.Threading;
public class DesktopFixture {
    [DllImport("user32")] static extern int GetWindowLong(IntPtr h,int index);
    [DllImport("user32")] static extern int SetWindowLong(IntPtr h,int index,int value);
    [DllImport("user32")] static extern IntPtr WindowFromPoint(System.Drawing.Point p);
    [DllImport("user32")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32")] static extern void mouse_event(uint flags,int x,int y,int data,IntPtr extra);
    static void Record(string text) { File.AppendAllText("events.txt",text+"\n"); }
    [STAThread] public static void Main(string[] args) {
        var application=new Application();
        var panel=new StackPanel();
        var test=new Window {Title="Window under test",Width=400,Height=300,Left=20,Top=40,Content=panel};
        var observer=new Window {Title="Observer",Width=260,Height=200,Left=550,Top=80};
        var menu=new Menu();
        var choice=new MenuItem {Focusable=false,Header="Mark"};
        var send=new MenuItem {Focusable=false,Header="Send"};
        menu.Items.Add(choice);
        menu.Items.Add(send);
        panel.Children.Add(menu);
        var input=new TextBox {Text="seed"};
        AutomationProperties.SetName(input,"Entry");
        panel.Children.Add(input);
        var count=new Button {Focusable=false,Content="Count"};
        var ignore=new Button {Focusable=false,Content="Ignore"};
        panel.Children.Add(count);
        panel.Children.Add(ignore);
        count.Click+=delegate {Record("invoke");count.Content="Counted";};
        ignore.Click+=delegate {Record("ignored");};
        choice.Click+=delegate {Record("menu");choice.Header="Marked";};
        send.Click+=delegate {Record("send");send.Header="Sent";};
        input.TextChanged+=delegate {Record("value");};
        test.Activated+=delegate {Record("active");};
        observer.Activated+=delegate {Record("observer");};
        var quit=new EventWaitHandle(false,EventResetMode.AutoReset,"ScreenQuit");
        ThreadPool.QueueUserWorkItem(delegate {quit.WaitOne(); application.Dispatcher.BeginInvoke(new Action(application.Shutdown));});
        observer.MouseUp+=delegate {
            observer.Topmost=false;
            Record("handles:"+new WindowInteropHelper(test).Handle+","+new WindowInteropHelper(observer).Handle);
            Record("ready");
        };
        test.ShowActivated=false;
        test.Show();
        var target=new WindowInteropHelper(test).Handle;
        SetWindowLong(target,-20,GetWindowLong(target,-20)|0x08000000);
        observer.Topmost=true;
        observer.Content=new Border {Background=System.Windows.Media.Brushes.White};
        observer.Show();
        var pt=observer.PointToScreen(new Point(10,30));
        SetCursorPos((int)pt.X,(int)pt.Y);
        if (WindowFromPoint(new System.Drawing.Point((int)pt.X,(int)pt.Y))!=new WindowInteropHelper(observer).Handle) return;
        mouse_event(2,0,0,0,IntPtr.Zero);
        mouse_event(4,0,0,0,IntPtr.Zero);
        application.Run();
    }
}
