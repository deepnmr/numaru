"""Test bench for the Linux screen scenarios, run inside the test container.

It starts the servers a scenario needs (buses, X server and window manager, or a Wayland
compositor), drives the helper over its real standard input and output, and holds observers
that do NOT go through the helper: python-xlib for the X server's own state and input
record, a second AT-SPI client, swaymsg for the compositor's focus, dbus-monitor for bus
traffic. A scenario may only call something a pass when one of these observers saw it.
"""
import base64
import io
import json
import os
import subprocess
import threading
import time
import uuid

REPO = "/opt/numaru/repo"
HELPER = REPO + "/native/screen-helper/linux/main.py"
TESTS = REPO + "/scripts/screen/linux"
LOGS = "/tmp/numaru-logs"
TESTAPP = "/usr/local/bin/numaru-screen-testapp"
STATE = "/tmp/numaru-fixture.json"


class NotVerified(Exception):
    """A condition the scenario needs is missing here."""


class Failed(Exception):
    """An observation contradicts the criterion."""


def say(text):
    print(text, flush=True)


def observed(what, value):
    say(f"OBSERVED {what}: {value}")


def check(good, what):
    say(("ok   " if good else "FAIL ") + what)
    if not good:
        raise Failed(what)


def until(test, seconds, what):
    """Waits for a condition with a bound; returns the truthy value of the test."""
    end = time.monotonic() + seconds
    while True:
        value = test()
        if value:
            return value
        if time.monotonic() >= end:
            raise Failed(f"timed out after {seconds}s waiting for {what}")
        time.sleep(.02)


def output(args, env=None, timeout=10):
    return subprocess.run(args, env=env, capture_output=True, text=True, timeout=timeout,
                          stdin=subprocess.DEVNULL).stdout


class World:
    def __init__(self, kind):
        self.kind = kind
        self.procs = []
        os.makedirs(LOGS, exist_ok=True)

    # ---- processes -----------------------------------------------------------------------
    def spawn(self, name, args, env=None, pipe=False):
        log = open(f"{LOGS}/{name}.log", "ab")
        proc = subprocess.Popen(args, env=env or dict(os.environ), stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE if pipe else log, stderr=log,
                                start_new_session=True)
        self.procs.append(proc)
        return proc

    def cleanup(self):
        for proc in reversed(self.procs):
            if proc.poll() is None:
                proc.terminate()
        for proc in self.procs:
            try:
                proc.wait(2)
            except subprocess.TimeoutExpired:
                proc.kill()

    # ---- buses and the lock fixtures -----------------------------------------------------
    def set_state(self, **changes):
        state = dict(Remote=False, Active=True, LockedHint=False, Type=self.kind, saver=False)
        state.update(changes)
        with open(STATE + ".new", "w", encoding="utf-8") as handle:
            json.dump(state, handle)
        os.replace(STATE + ".new", STATE)

    def session_bus(self, config=None):
        args = ["dbus-daemon", "--nofork", "--nopidfile", "--print-address=1"]
        args += ["--config-file", config] if config else ["--session"]
        proc = self.spawn("session-bus", args, pipe=True)
        return proc.stdout.readline().decode().strip()

    def fixture(self, kind, env=None):
        proc = self.spawn("fixture-" + kind, ["python3", TESTS + "/fixtures.py", kind, STATE],
                          env=env, pipe=True)
        line = proc.stdout.readline().decode()
        if not line.startswith("ready"):
            raise Failed(f"fixture {kind} did not start")
        return proc

    def buses(self):
        self.spawn("system-bus", ["dbus-daemon", "--nofork", "--nopidfile", "--config-file",
                                  TESTS + "/system-bus.conf"])
        until(lambda: os.path.exists("/run/dbus/system_bus_socket"), 5, "the private system bus")
        os.environ["DBUS_SESSION_BUS_ADDRESS"] = self.session_bus()
        self.set_state()
        self.login = self.fixture("login")
        self.saver = self.fixture("saver")
        say("NOTE seat and lock answers come from scripts/screen/linux/fixtures.py (test "
            "stand-ins on private buses); the container has no logind and no screen locker")

    # ---- X11 -----------------------------------------------------------------------------
    def xvfb(self, size="1600x900", auth=False):
        args = ["Xvfb", ":99", "-screen", "0", size + "x24", "-nolisten", "tcp"]
        if auth:
            cookie = output(["mcookie"]).strip()
            subprocess.run(["xauth", "-f", "/tmp/numaru-xauth", "add", ":99", ".", cookie],
                           check=True, capture_output=True)
            args += ["-auth", "/tmp/numaru-xauth"]
            os.environ["XAUTHORITY"] = "/tmp/numaru-xauth"
        self.spawn("xvfb", args)
        until(lambda: os.path.exists("/tmp/.X11-unix/X99"), 10, "Xvfb")
        os.environ["DISPLAY"] = ":99"
        return output(["Xvfb", "-version"]) or "Xvfb"

    def xorg_two_outputs(self):
        """Two RandR outputs side by side on the Xorg server that entry.sh started as root."""
        os.environ["DISPLAY"] = ":98"
        for args in (["--newmode", "numaru800", "0", "800", "800", "800", "800", "600", "600",
                      "600", "600"], ["--addmode", "DUMMY1", "numaru800"],
                     ["--output", "DUMMY0", "--mode", "1024x768", "--pos", "0x0", "--output",
                      "DUMMY1", "--mode", "numaru800", "--pos", "1024x0"]):
            done = subprocess.run(["xrandr", *args], capture_output=True, text=True)
            if done.returncode != 0:
                raise NotVerified("two RandR outputs could not be set up: " + done.stderr[:200])

    def openbox(self):
        self.spawn("openbox", ["openbox"])
        until(lambda: "window id" in output(["xprop", "-root", "_NET_SUPPORTING_WM_CHECK"]), 10,
              "openbox")
        return output(["openbox", "--version"]).splitlines()[0]

    def compositing(self):
        """Starts picom, a compositing manager that owns the _NET_WM_CM_S0 selection."""
        self.spawn("picom", ["picom", "--backend", "xrender", "--no-fading-openclose"])
        eye = XEye()
        until(lambda: eye.selection_owner("_NET_WM_CM_S0"), 10, "the compositing manager")
        return output(["picom", "--version"]).strip()

    # ---- Wayland -------------------------------------------------------------------------
    def sway(self):
        config = "/tmp/numaru-sway.conf"
        with open(config, "w", encoding="utf-8") as handle:
            handle.write("output HEADLESS-1 resolution 1280x800\nfocus_follows_mouse no\n")
        env = dict(os.environ, WLR_BACKENDS="headless", WLR_LIBINPUT_NO_DEVICES="1",
                   WLR_RENDERER="pixman")
        env.pop("DISPLAY", None)
        self.spawn("sway", ["sway", "--unsupported-gpu", "-c", config], env=env)
        runtime = os.environ["XDG_RUNTIME_DIR"]

        def sockets():
            names = os.listdir(runtime)
            ipc = [name for name in names if name.startswith("sway-ipc.")]
            return ipc[0] if ipc and "wayland-1" in names else None

        ipc = until(sockets, 15, "sway")
        os.environ.update(WAYLAND_DISPLAY="wayland-1", SWAYSOCK=f"{runtime}/{ipc}",
                          GDK_BACKEND="wayland", XDG_SESSION_TYPE="wayland")
        return output(["sway", "--version"]).strip()

    # ---- programs ------------------------------------------------------------------------
    def app(self, *args, name="testapp", program=TESTAPP, env=None):
        return self.spawn(name, [program, *args], env=env)

    def helper(self, **options):
        return Client(self, **options)


class Client:
    """Speaks protocol v1 with a real helper process and keeps the 100 ms pulse going."""

    def __init__(self, world, env=None, pulse=True, hello=True, trace=None,
                 trace_expr="connect,sendmsg,sendto,write,writev", command=None):
        args = command or ["/usr/bin/python3", "-I", "-B", HELPER]
        if trace:
            args = ["strace", "-f", "-qq", "-yy", "-e", "trace=" + trace_expr, "-o",
                    trace] + args
        self.proc = subprocess.Popen(args, env=env or dict(os.environ), stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        world.procs.append(self.proc)
        self.sid = uuid.uuid4().hex
        self.next = 0
        self.lock = threading.Lock()
        self.replies = {}
        self.arrived = threading.Condition()
        self.alive = True
        threading.Thread(target=self.read, daemon=True).start()
        self.hello = self.ok("hello", dict(clientBuild="lab", platform="linux")) if hello \
            else None
        if pulse:
            threading.Thread(target=self.beat, daemon=True).start()

    def read(self):
        for line in self.proc.stdout:
            message = json.loads(line)
            with self.arrived:
                self.replies[message["id"]] = (message, time.monotonic())
                self.arrived.notify_all()
        with self.arrived:
            self.alive = False
            self.arrived.notify_all()

    def beat(self):
        while self.alive:
            try:
                self.send("pulse", dict(epoch=1), 300)
            except (BrokenPipeError, ValueError, OSError):
                return
            time.sleep(.1)

    def send(self, op, args, ttl=5000):
        with self.lock:
            self.next += 1
            ident = self.next
            line = json.dumps(dict(v=1, id=ident, sid=self.sid, op=op, ttlMs=ttl, args=args))
            self.proc.stdin.write(line.encode() + b"\n")
            self.proc.stdin.flush()
        return ident

    def wait(self, ident, seconds=8):
        end = time.monotonic() + seconds
        with self.arrived:
            while ident not in self.replies:
                left = end - time.monotonic()
                if left <= 0 or not self.alive:
                    raise Failed(f"no answer to request {ident}")
                self.arrived.wait(left)
            return self.replies[ident][0]

    def call(self, op, args, ttl=5000):
        return self.wait(self.send(op, args, ttl), ttl / 1000 + 3)

    def ok(self, op, args, ttl=5000):
        reply = self.call(op, args, ttl)
        if not reply["ok"]:
            raise Failed(f"{op} was refused: {reply['error']}")
        return reply["data"]

    def refused(self, op, args, code=None):
        reply = self.call(op, args)
        if reply["ok"]:
            raise Failed(f"{op} unexpectedly succeeded: {str(reply['data'])[:200]}")
        if code and reply["error"]["code"] != code:
            raise Failed(f"{op} refused with {reply['error']}, expected {code}")
        return reply["error"]

    @staticmethod
    def permit(*approved, ms=5000):
        return dict(call="lab", epoch=1, approved=list(approved), deadlineMs=ms)

    def intent(self, action, win, gen, ref, params=None, route="background"):
        return dict(intent=dict(action=action, win=win, gen=gen, ref=ref, route=route,
                                params=params or {}))

    def change(self, action, win, gen, ref, params=None, route="background", approved=()):
        """inspect then commit; returns (inspect data, full commit reply)."""
        seen = self.ok("inspect", self.intent(action, win, gen, ref, params, route))
        reply = self.call("commit", dict(ticket=seen["ticket"], permit=self.permit(*approved)))
        return seen, reply

    def find(self, nodes, role, name):
        hits = [node for node in nodes if node["role"] == role and node["name"] == name]
        if len(hits) != 1:
            raise Failed(f"expected one {role} named {name!r}, found {len(hits)}")
        return hits[0]

    def window(self, title):
        items = self.ok("list", dict(kind="windows"))["items"]
        hits = [item for item in items if item["name"] == title]
        if len(hits) != 1:
            raise Failed(f"expected one window titled {title!r}, helper lists "
                         f"{[item['name'] for item in items]}")
        return hits[0]

    def stop(self):
        sent = time.monotonic()
        ident = self.send("stop", dict(epoch=2, reason="user"), 750)
        reply = self.wait(ident, 3)
        return reply, self.replies[ident][1] - sent

    def close(self):
        try:
            self.call("close", {}, 750)
            self.proc.stdin.close()
            self.proc.wait(3)
        except (Failed, OSError, subprocess.TimeoutExpired):
            self.proc.kill()
        self.alive = False


class Eye:
    """A second AT-SPI client, independent of the helper."""

    def __init__(self):
        import gi
        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi
        self.A = Atspi
        Atspi.init()

    def apps(self):
        desktop = self.A.get_desktop(0)
        found = []
        for index in range(desktop.get_child_count()):
            app = desktop.get_child_at_index(index)
            if app is not None:
                found.append(app)
        return found

    def frames(self):
        result = {}
        for app in self.apps():
            try:
                for index in range(app.get_child_count()):
                    frame = app.get_child_at_index(index)
                    if frame is not None:
                        result[frame.get_name()] = (frame, app.get_process_id())
            except Exception:
                continue
        return result

    def frame(self, title, seconds=15):
        return until(lambda: self.frames().get(title), seconds, f"window {title!r} on AT-SPI")[0]

    def find(self, root, role, name=None):
        hits = []

        def walk(node):
            if node is None:
                return
            if node.get_role_name() == role and (name is None or node.get_name() == name):
                hits.append(node)
            for index in range(node.get_child_count()):
                walk(node.get_child_at_index(index))

        walk(root)
        return hits

    def one(self, root, role, name=None):
        hits = self.find(root, role, name)
        if len(hits) != 1:
            raise Failed(f"observer expected one {role} {name!r}, found {len(hits)}")
        return hits[0]

    def text(self, node):
        return self.A.Text.get_text(node, 0, 100000)

    def value(self, node):
        return self.A.Value.get_current_value(node)

    def has(self, node, state):
        return node.get_state_set().contains(getattr(self.A.StateType, state))

    def status(self, frame):
        """The text of the first label of a test window (its status line)."""
        return self.find(frame, "label")[0].get_name()


class XEye:
    """The X server's own view, through python-xlib (not through the helper)."""

    def __init__(self):
        from Xlib import X, display
        self.X = X
        self.d = display.Display(os.environ["DISPLAY"])
        self.root = self.d.screen().root

    def atom(self, name):
        return self.d.intern_atom(name)

    def prop(self, window, name):
        value = window.get_full_property(self.atom(name), self.X.AnyPropertyType)
        return None if value is None else value.value

    def clients(self):
        return [int(xid) for xid in (self.prop(self.root, "_NET_CLIENT_LIST") or [])]

    def active(self):
        value = self.prop(self.root, "_NET_ACTIVE_WINDOW")
        return int(value[0]) if value is not None and len(value) else 0

    def title(self, xid):
        value = self.prop(self.d.create_resource_object("window", xid), "_NET_WM_NAME")
        return value.decode() if isinstance(value, bytes) else str(value)

    def by_title(self, title, seconds=15):
        def look():
            hits = [xid for xid in self.clients() if self.title(xid) == title]
            return hits[0] if len(hits) == 1 else None
        return until(look, seconds, f"X window {title!r}")

    def pid(self, xid):
        """Process of the window's client as the server knows it (X-Resource extension)."""
        from Xlib.ext import res
        reply = self.d.res_query_client_ids([{"client": xid, "mask": res.LocalClientPIDMask}])
        for entry in reply.ids:
            if entry.value:
                return int(entry.value[0])
        return None

    def client_count(self):
        return len(self.d.res_query_clients().clients)

    def geometry(self, xid):
        window = self.d.create_resource_object("window", xid)
        size = window.get_geometry()
        place = window.translate_coords(self.root, 0, 0)
        return -place.x, -place.y, size.width, size.height

    def focus(self):
        focus = self.d.get_input_focus().focus
        return getattr(focus, "id", int(focus) if isinstance(focus, int) else 0)

    def pointer(self):
        reply = self.root.query_pointer()
        return reply.root_x, reply.root_y, reply.mask

    def held(self):
        """(keys down, buttons down) in the server right now."""
        keys = sum(bin(byte).count("1") for byte in self.d.query_keymap())
        return keys, bin(self.pointer()[2] & 0x1F00).count("1")

    def activate(self, xid):
        from Xlib.protocol import event
        message = event.ClientMessage(window=xid, client_type=self.atom("_NET_ACTIVE_WINDOW"),
                                      data=(32, [2, self.X.CurrentTime, 0, 0, 0]))
        mask = self.X.SubstructureRedirectMask | self.X.SubstructureNotifyMask
        self.root.send_event(message, event_mask=mask)
        self.d.sync()
        until(lambda: self.active() == xid, 5, f"window {xid:#x} to become active")

    def configure(self, xid, **values):
        self.d.create_resource_object("window", xid).configure(**values)
        self.d.sync()

    def selection_owner(self, name):
        owner = self.d.get_selection_owner(self.atom(name))
        return getattr(owner, "id", owner)

    def keymap_digest(self):
        low = self.d.display.info.min_keycode
        count = self.d.display.info.max_keycode - low + 1
        return hash(tuple(tuple(row) for row in self.d.get_keyboard_mapping(low, count)))

    def pixel_counts(self, x, y, width, height):
        """How many pure magenta and pure green pixels the screen itself shows in an area."""
        raw = self.root.get_image(x, y, width, height, self.X.ZPixmap, 0xFFFFFFFF).data
        magenta = green = 0
        for index in range(0, len(raw), 4):
            blue, grn, red = raw[index], raw[index + 1], raw[index + 2]
            if red == 255 and grn == 0 and blue == 255:
                magenta += 1
            elif red == 0 and grn == 255 and blue == 0:
                green += 1
        return magenta, green


class InputLog:
    """Every core key, button and motion event the X server processes (RECORD extension)."""

    def __init__(self):
        from Xlib import X, display
        from Xlib.ext import record
        from Xlib.protocol import rq
        self.X, self.rq = X, rq
        self.control = display.Display(os.environ["DISPLAY"])
        self.data = display.Display(os.environ["DISPLAY"])
        if not self.data.has_extension("RECORD"):
            raise NotVerified("the X server has no RECORD extension to observe input with")
        self.events = []
        self.context = self.data.record_create_context(0, [record.AllClients], [{
            "core_requests": (0, 0), "core_replies": (0, 0), "ext_requests": (0, 0, 0, 0),
            "ext_replies": (0, 0, 0, 0), "delivered_events": (0, 0),
            "device_events": (X.KeyPress, X.MotionNotify), "errors": (0, 0),
            "client_started": False, "client_died": False}])
        self.record = record
        threading.Thread(target=self.run, daemon=True).start()
        time.sleep(.1)

    def run(self):
        try:
            self.data.record_enable_context(self.context, self.take)
        except Exception:
            # The X server went away at the end of the scenario.
            return

    def take(self, reply):
        if reply.category != self.record.FromServer or reply.client_swapped:
            return
        data = reply.data
        while len(data) >= 32:
            event, data = self.rq.EventField(None).parse_binary_value(
                data, self.data.display, None, None)
            names = {self.X.KeyPress: "key-press", self.X.KeyRelease: "key-release",
                     self.X.ButtonPress: "button-press", self.X.ButtonRelease: "button-release",
                     self.X.MotionNotify: "motion"}
            if event.type in names:
                self.events.append((names[event.type], event.detail, event.root_x,
                                    event.root_y, time.monotonic()))

    def settle(self):
        """Lets the record stream catch up with the server."""
        self.control.sync()
        time.sleep(.15)

    def mark(self):
        self.settle()
        return len(self.events)

    def since(self, mark, kind=None):
        self.settle()
        return [event for event in self.events[mark:] if kind is None or event[0] == kind]

    def summary(self, mark):
        counts = {}
        for event in self.since(mark):
            counts[event[0]] = counts.get(event[0], 0) + 1
        return counts


class Sway:
    """The compositor's own view through its IPC."""

    def tree(self):
        return json.loads(output(["swaymsg", "-t", "get_tree"]))

    def windows(self):
        found = []

        def walk(node):
            if node.get("type") in ("con", "floating_con") and node.get("pid"):
                found.append(dict(name=node.get("name"), pid=node.get("pid"), id=node["id"],
                                  focused=node.get("focused"), rect=node.get("rect")))
            for child in node.get("nodes", []) + node.get("floating_nodes", []):
                walk(child)

        walk(self.tree())
        return found

    def window(self, title, seconds=15):
        def look():
            hits = [window for window in self.windows() if window["name"] == title]
            return hits[0] if hits else None
        return until(look, seconds, f"sway window {title!r}")

    def focused(self):
        hits = [window for window in self.windows() if window["focused"]]
        return (hits[0]["name"], hits[0]["id"]) if hits else None

    def focus(self, title):
        ident = self.window(title)["id"]
        subprocess.run(["swaymsg", f"[con_id={ident}]", "focus"], capture_output=True)
        until(lambda: (self.focused() or ("", 0))[1] == ident, 5, f"sway focus on {title!r}")

    def inputs(self):
        return json.loads(output(["swaymsg", "-t", "get_inputs"]) or "[]")

    def watch(self):
        """Starts recording window events; returns a function that gives the focus events."""
        proc = subprocess.Popen(["swaymsg", "-t", "subscribe", "-m", '["window"]'],
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        events = []

        def pump():
            for line in proc.stdout:
                try:
                    events.append(json.loads(line))
                except ValueError:
                    continue

        threading.Thread(target=pump, daemon=True).start()
        time.sleep(.2)

        def done():
            time.sleep(.3)
            proc.terminate()
            return [event for event in events if event.get("change") == "focus"]

        return done


class BusLog:
    """dbus-monitor on one bus; counts method calls that match a text."""

    def __init__(self, world, name, address=None):
        address = address or os.environ["DBUS_SESSION_BUS_ADDRESS"]
        self.proc = world.spawn("monitor-" + name, ["dbus-monitor", "--address", address],
                                pipe=True)
        self.lines = []
        threading.Thread(target=self.pump, daemon=True).start()
        until(lambda: self.lines, 5, "dbus-monitor to attach")

    def pump(self):
        for line in self.proc.stdout:
            self.lines.append((time.monotonic(), line.decode("utf-8", "replace").rstrip()))

    def calls(self, text, since=0.0):
        time.sleep(.2)
        return [line for at, line in self.lines
                if at >= since and line.startswith("method call") and text in line]


def picture(data):
    from PIL import Image
    return Image.open(io.BytesIO(base64.b64decode(data["png64"]))).convert("RGB")


def marker_counts(image):
    """(pure magenta, pure green) pixel counts of a decoded picture."""
    magenta = green = 0
    for red, grn, blue in image.getdata():
        if red == 255 and grn == 0 and blue == 255:
            magenta += 1
        elif red == 0 and grn == 255 and blue == 0:
            green += 1
    return magenta, green
