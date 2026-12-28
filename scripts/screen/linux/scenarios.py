"""Real scenarios for the Linux screen helper: scenarios.py <x11|wayland> <name>

Each scenario drives the real helper against a real X server or Wayland compositor and
prints what independent observers saw. Exit codes: 0 pass, 1 failed, 77 not verified.
"""
import faulthandler
import json
import os
import subprocess
import sys
import time
import traceback

from lab import (HELPER, LOGS, REPO, TESTS, BusLog, Eye, Failed, InputLog, NotVerified, Sway, World,
                 XEye, check, marker_counts, observed, output, picture, say, until)

worlds = []
A, B = "Numaru Test A", "Numaru Test B"
PLAIN = ["/usr/bin/python3", TESTS + "/plainwin.py"]


# ---- common set-up -------------------------------------------------------------------------
def x11(server="xvfb", compositor=False):
    world = World("x11")
    worlds.append(world)
    world.buses()
    if server == "xorg":
        if not os.path.exists("/tmp/.X11-unix/X98"):
            raise NotVerified("Xorg with the dummy video driver did not start in this container")
        world.xorg_two_outputs()
        name = "Xorg " + output(["dpkg-query", "-W", "-f", "${Version}", "xserver-xorg-core"]) \
            + " with the dummy video driver"
    else:
        world.xvfb()
        name = "Xvfb " + output(["dpkg-query", "-W", "-f", "${Version}", "xvfb"])
    os.environ["GDK_BACKEND"] = "x11"
    manager = world.openbox()
    say(f"ENVIRONMENT X server: {name}; window manager: {manager}")
    if compositor:
        say("ENVIRONMENT compositing manager: picom " + world.compositing().split("\n")[0])
    return world, XEye(), Eye()


def wayland():
    world = World("wayland")
    worlds.append(world)
    world.buses()
    version = world.sway()
    say(f"ENVIRONMENT Wayland compositor: {version}, wlroots headless backend, pixman "
        "renderer; GNOME and KDE were not run: not verified")
    return world, Sway(), Eye()


def test_windows(world, eye, *args):
    proc = world.app(*args)
    return proc, eye.frame(A), None if "--no-b" in args else eye.frame(B)


def place(xeye, xid, x, y, width=None, height=None):
    values = dict(x=x, y=y)
    if width:
        values.update(width=width, height=height)
    xeye.configure(xid, **values)
    last = None
    for _ in range(40):
        time.sleep(.1)
        now = xeye.geometry(xid)
        if now == last:
            return now
        last = now
    raise Failed("the window geometry did not settle")


class FocusWatch:
    """Counts real changes of the active X window, from the server's own events."""

    def __init__(self):
        from Xlib import X, display
        self.d = display.Display(os.environ["DISPLAY"])
        self.root = self.d.screen().root
        self.atom = self.d.intern_atom("_NET_ACTIVE_WINDOW")
        self.root.change_attributes(event_mask=X.PropertyChangeMask)
        self.d.sync()
        self.last = self.value()

    def value(self):
        from Xlib import X
        got = self.root.get_full_property(self.atom, X.AnyPropertyType)
        return int(got.value[0]) if got is not None and len(got.value) else 0

    def changes(self):
        time.sleep(.25)
        self.d.sync()
        count = 0
        while self.d.pending_events():
            event = self.d.next_event()
            if getattr(event, "atom", None) == self.atom:
                now = self.value()
                if now != self.last:
                    count += 1
                    self.last = now
        return count


def xid_of(key):
    """The X window a helper window key stands for (keys are x11:<xid>-<owner start>-<nonce>)."""
    return int(key[4:].split("-")[0], 16)


def ref_of(helper, tree, role, name):
    return helper.find(tree["nodes"], role, name)["ref"]


def error_of(reply):
    return None if reply["ok"] else reply["error"]["code"]


# ---- X11 -----------------------------------------------------------------------------------
def x11_probe():
    world = World("x11")
    worlds.append(world)
    world.spawn("system-bus", ["dbus-daemon", "--nofork", "--nopidfile", "--config-file",
                               TESTS + "/system-bus.conf"])
    until(lambda: os.path.exists("/run/dbus/system_bus_socket"), 5, "the private system bus")
    world.set_state()
    world.fixture("login")
    world.xvfb()
    os.environ["GDK_BACKEND"] = "x11"
    say("ENVIRONMENT X server: Xvfb " + output(["dpkg-query", "-W", "-f", "${Version}", "xvfb"])
        + "; window manager: " + world.openbox())
    extensions = output(["xdpyinfo", "-queryExtensions"])
    for name in ("XTEST", "RANDR", "Composite", "X-Resource"):
        check(name in extensions, f"xdpyinfo lists the {name} extension of the X server")

    say("-- first without an accessibility bus")
    bare = world.session_bus(TESTS + "/session-bare.conf")
    env = dict(os.environ, DBUS_SESSION_BUS_ADDRESS=bare)
    world.fixture("saver", env=env)
    asked = subprocess.run(["dbus-send", "--bus=" + bare, "--print-reply", "--dest=org.a11y.Bus",
                            "/org/a11y/bus", "org.a11y.Bus.GetAddress"], capture_output=True,
                           text=True)
    observed("dbus-send org.a11y.Bus.GetAddress on the bare bus",
             f"exit {asked.returncode}: {asked.stderr.strip()[:120]}")
    check(asked.returncode != 0, "this session bus has no accessibility bus")
    check("AT_SPI_BUS" not in output(["xprop", "-root"]), "the X root has no AT_SPI_BUS yet")
    helper = world.helper(env=env)
    probe = helper.ok("probe", {})
    rights = {right["name"]: right for right in probe["rights"]}
    observed("helper probe without AT",
             {name: right["state"] for name, right in rights.items()})
    check(rights["x11"]["state"] == "granted", "X server reported on its own: granted")
    check(rights["XTest"]["state"] == "granted", "XTest reported on its own: granted")
    check(rights["accessibility"]["state"] == "denied", "AT reported on its own: denied")
    hint = rights["accessibility"]["setting"]
    observed("what the helper says is needed", hint)
    for needed in ("python3-gi", "gir1.2-atspi-2.0", "at-spi2-core", "trees and actions"):
        check(needed in hint, f"the message names {needed!r}")
    listed = helper.refused("list", dict(kind="windows"), "DependencyMissing")
    check("at-spi2-core" in listed["reason"], "a list request is refused with the same hint")
    helper.close()

    say("-- then with the accessibility bus")
    os.environ["DBUS_SESSION_BUS_ADDRESS"] = world.session_bus()
    world.fixture("saver")
    eye = Eye()
    world.app()
    eye.frame(A)
    check("AT_SPI_BUS" in output(["xprop", "-root"]), "the X root now names the AT-SPI bus")
    helper = world.helper()
    observed("helper hello", helper.hello)
    probe = helper.ok("probe", {})
    states = {right["name"]: right["state"] for right in probe["rights"]}
    observed("helper probe with AT", dict(states, lock=probe["lock"], local=probe["local"],
                                          display=probe["display"], holder=probe["holder"]))
    check(all(state == "granted" for state in states.values()) and probe["lock"] == "unlocked"
          and "blockedReason" not in probe, "X server, AT and XTest are each granted")
    helper.close()
    prepared = run_prepare()
    observed("`nmr screen prepare` on X11 (real command module)", (prepared.returncode,
                                                                    prepared.stdout.strip()))
    check(prepared.returncode == 0 and "Nothing needs to be prepared" in prepared.stdout,
          "on X11 the preparation step says nothing is needed")


def x11_owner():
    world, xeye, eye = x11()
    log = InputLog()
    proc, frame_a, frame_b = test_windows(world, eye)
    other = world.app(name="mousepad", program="/usr/bin/mousepad")
    stray = world.spawn("plainwin", PLAIN + ["Stray Window"])
    xid_a, xid_b = xeye.by_title(A), xeye.by_title(B)
    stray_xid = xeye.by_title("Stray Window")
    eye.frame("Stray Window")
    until(lambda: [t for t in eye.frames() if "Mousepad" in t], 20, "mousepad on AT-SPI")
    helper = world.helper()
    mark = log.mark()

    windows = helper.ok("list", dict(kind="windows"))
    apps = {app["key"]: app["name"] for app in helper.ok("list", dict(kind="apps"))["items"]}
    observed("helper apps", apps)
    observed("helper windows", [(w["key"], w["name"], w["app"]) for w in windows["items"]])
    observed("X server _NET_CLIENT_LIST", [(hex(x), xeye.title(x), xeye.pid(x))
                                           for x in xeye.clients()])
    at_owner = {title: pid for title, (_frame, pid) in eye.frames().items()}
    observed("AT-SPI frames and their process", at_owner)
    exe = os.readlink(f"/proc/{proc.pid}/exe")
    observed("executable of the test program", exe)
    for title, xid in ((A, xid_a), (B, xid_b)):
        item = helper.window(title)
        check(xid_of(item["key"]) == xid, f"{title}: helper key {item['key']} stands for the "
              f"EWMH window {xid:#x}")
        check(xeye.pid(xid) == proc.pid == at_owner[title],
              f"{title}: X server owner and AT owner are both pid {proc.pid}")
        check(item["app"].startswith("linux:numaru-screen-testapp:"),
              f"{title}: app key {item['app']} names the desktop entry of {exe}")
    check(xeye.pid(stray_xid) == stray.pid and at_owner.get("Stray Window") == stray.pid,
          "the stray window really exists on X and on AT-SPI (run by an interpreter)")
    check(not any(w["name"] == "Stray Window" for w in windows["items"]),
          "the helper does not list the window whose program cannot be verified")
    forged = helper.window(A)["key"].replace(f"{xid_a:x}-", f"{stray_xid:x}-")
    helper.refused("tree", dict(win=forged), "StaleRef")
    say(f"ok   a tree of the unverified window is refused (forged key {forged})")
    again = world.helper()
    check(again.window(A)["key"] != helper.window(A)["key"],
          "another helper process names the same window with a different key")
    again.refused("tree", dict(win=helper.window(A)["key"]), "StaleRef")
    say("ok   a window key of one helper process is refused by another")
    again.close()

    win_a = helper.window(A)["key"]
    pad = [w for w in windows["items"] if "Mousepad" in w["name"]][0]
    check(pad["app"] != helper.window(A)["app"] and xeye.pid(xid_of(pad["key"])) == other.pid,
          f"the second owner is another program (pid {other.pid}, {pad['app']})")
    tree_a = helper.ok("tree", dict(win=win_a))
    bump = ref_of(helper, tree_a, "push button", "Bump")
    tree_pad = helper.ok("tree", dict(win=pad["key"]))
    crossed = helper.refused("inspect", helper.intent("press", pad["key"], tree_a["gen"], bump),
                             "StaleRef")
    observed("reference of window A used on the other owner's window", crossed)
    helper.refused("inspect", helper.intent("press", win_a, tree_pad["gen"],
                                            tree_pad["nodes"][0]["ref"]), "StaleRef")
    say("ok   a reference of the other owner used on window A is refused")

    seen = helper.ok("inspect", helper.intent("press", win_a, tree_a["gen"], bump))
    newer = helper.ok("tree", dict(win=win_a))
    check(newer["gen"] != tree_a["gen"], "a new snapshot has a new generation")
    old = helper.refused("inspect", helper.intent("press", win_a, tree_a["gen"], bump),
                         "StaleRef")
    observed("reference of the previous generation", old)
    late = helper.call("commit", dict(ticket=seen["ticket"], permit=helper.permit()))
    check(error_of(late) == "StaleRef", "a ticket made before the new snapshot is refused too")
    check(eye.status(frame_a) == "idle", "observer: window A is unchanged (status 'idle')")
    names = [node["name"] for node in newer["nodes"]]
    check(len(eye.find(frame_a, "password text")) == 1 and "Secret" not in names
          and "hunter2" not in json.dumps(newer),
          "the password field exists on AT-SPI but is absent from the helper's tree")
    check(log.since(mark) == [], "X server input record: 0 key, button and motion events")
    helper.close()


def x11_background():
    world, xeye, eye = x11()
    log = InputLog()
    _proc, frame_a, frame_b = test_windows(world, eye)
    xid_a, xid_b = xeye.by_title(A), xeye.by_title(B)
    xeye.activate(xid_b)
    watch = FocusWatch()
    helper = world.helper()
    win_a, win_b = helper.window(A)["key"], helper.window(B)["key"]
    before = (xeye.active(), xeye.focus(), xeye.pointer()[:2])
    observed("before: active window, focus owner, pointer", (hex(before[0]), hex(before[1]),
                                                             before[2]))
    check(before[0] == xid_b, "window B is in front, window A is in the background")
    mark = log.mark()

    tree = helper.ok("tree", dict(win=win_a))
    seen, reply = helper.change("press", win_a, tree["gen"],
                                ref_of(helper, tree, "push button", "Bump"))
    observed("helper press", reply.get("data") or reply.get("error"))
    check(reply["ok"] and reply["data"]["focusChanges"] == 0 and seen["proof"] == "window-change",
          "the helper reports the press as observed with 0 focus changes")
    check(eye.status(frame_a) == "count 1", "observer: the button was pressed exactly once "
          "(status 'count 1')")

    tree = helper.ok("tree", dict(win=win_a))
    field = eye.one(frame_a, "text", "Field")
    seen, reply = helper.change("set", win_a, tree["gen"], ref_of(helper, tree, "text", "Field"),
                                dict(text="hello numaru"))
    observed("helper set", reply.get("data") or reply.get("error"))
    check(reply["ok"] and reply["data"]["observed"] == "value", "the helper reports the value")
    check(eye.text(field) == "hello numaru", "observer: the field holds exactly the new value")
    check(eye.status(frame_a) == "count 1", "observer: nothing else was pressed")

    after = (xeye.active(), xeye.focus(), xeye.pointer()[:2])
    observed("after: active window, focus owner, pointer", (hex(after[0]), hex(after[1]),
                                                            after[2]))
    check(after == before, "active window, focus owner and pointer are the same as before")
    check(watch.changes() == 0, "X server announced 0 changes of the active window")
    check(log.since(mark) == [], "X server input record: 0 synthetic input events")

    say("-- a window that ignores the action")
    xeye.activate(xid_a)
    watch = FocusWatch()
    tree_b = helper.ok("tree", dict(win=win_b))
    seen, reply = helper.change("press", win_b, tree_b["gen"],
                                ref_of(helper, tree_b, "push button", "Dead"))
    observed("helper press on the button that does nothing", reply.get("error"))
    check(error_of(reply) == "Unconfirmed" and reply["error"]["effect"] == "unknown",
          "no success is reported: Unconfirmed, effect unknown")
    check(eye.status(frame_b) == "quiet", "observer: window B did not change")
    check(watch.changes() == 0 and xeye.active() == xid_a, "still 0 focus changes")

    say("-- a button that brings its own window forward")
    tree_b = helper.ok("tree", dict(win=win_b))
    seen, reply = helper.change("press", win_b, tree_b["gen"],
                                ref_of(helper, tree_b, "push button", "Grab"))
    moved = watch.changes()
    observed("observer: changes of the active window caused by the application", moved)
    observed("helper answer", reply.get("data") or reply.get("error"))
    if moved or xeye.active() != xid_a:
        check(error_of(reply) == "FocusChanged", "the focus change is reported, not hidden")
    else:
        check(reply["ok"] and reply["data"]["focusChanges"] == 0,
              "the window manager kept the focus; the helper reports 0 changes")
    helper.close()


def x11_menu():
    world, xeye, eye = x11()
    _proc, frame_a, _frame_b = test_windows(world, eye)
    xeye.activate(xeye.by_title(B))
    watch = FocusWatch()
    helper = world.helper()
    win = helper.window(A)["key"]
    menus = helper.ok("menus", dict(win=win))
    observed("helper menu paths", [(item["path"], item["enabled"]) for item in menus["items"]])
    marks = [item for item in menus["items"] if item["path"] == ["File", "Mark"]]
    twins = [item for item in menus["items"] if item["path"] == ["File", "Twin"]]
    check(len(marks) == 1 and len(twins) == 2, "one path File > Mark, two paths File > Twin")

    seen, reply = helper.change("menu", win, menus["gen"], marks[0]["ref"],
                                dict(path=["File", "Mark"]))
    observed("helper menu selection", reply.get("data") or reply.get("error"))
    check(reply["ok"] and seen["path"] == ["File", "Mark"], "the helper selected one path")
    tool = Tool(world)
    waited = tool.run(dict(action="wait", args=dict(win=tool.window(A), role="label",
                                                    name="menu Mark", state="present",
                                                    timeoutMs=5000)))
    observed("tool `wait` through the TypeScript runtime", waited)
    check(not waited["isError"] and '"state":"present"' in waited["text"],
          "the state wait ended with the element present")
    check(eye.status(frame_a) == "menu Mark", "observer: the menu item ran once ('menu Mark')")
    tool.close()

    menus = helper.ok("menus", dict(win=win))
    twin = [item for item in menus["items"] if item["path"] == ["File", "Twin"]][0]
    refused = helper.refused("inspect", helper.intent("menu", win, menus["gen"], twin["ref"],
                                                      dict(path=["File", "Twin"])), "Ambiguous")
    observed("helper answer for the path that exists twice", refused)
    time.sleep(.3)
    check(eye.status(frame_a) == "menu Mark", "observer: 0 runs of the ambiguous item")
    check(watch.changes() == 0, "0 focus changes during the menu work")
    helper.close()


def x11_type():
    world, xeye, eye = x11()
    log = InputLog()
    _proc, frame_a, _frame_b = test_windows(world, eye)
    xid_a, xid_b = xeye.by_title(A), xeye.by_title(B)
    xeye.activate(xid_b)
    helper = world.helper()
    win = helper.window(A)["key"]
    field = eye.one(frame_a, "text", "Field")
    origin = (xeye.active(), xeye.pointer()[:2])
    keymap = xeye.keymap_digest()
    clipboard = (xeye.selection_owner("CLIPBOARD"), xeye.selection_owner("PRIMARY"))
    tree = helper.ok("tree", dict(win=win))
    ref = ref_of(helper, tree, "text", "Field")

    mark = log.mark()
    helper.refused("inspect", helper.intent("type", win, tree["gen"], ref, dict(text="hi")),
                   "BackgroundUnavailable")
    seen, reply = helper.change("type", win, tree["gen"], ref, dict(text="hi"), "foreground")
    observed("typing without the foreground approval", reply.get("error"))
    check(error_of(reply) == "ConsentRequired" and log.since(mark) == []
          and eye.text(field) == "" and xeye.active() == xid_b,
          "without approval: refused, 0 input events, text and front window unchanged")

    mark = log.mark()
    seen, reply = helper.change("type", win, tree["gen"], ref, dict(text="hi"), "foreground",
                                approved=["front"])
    observed("helper typing with approval", reply.get("data") or reply.get("error"))
    check(reply["ok"] and reply["data"]["observed"] == "text" and reply["data"]["restored"]
          and reply["data"]["released"], "the helper reports the text, release and restore")
    presses = log.since(mark, "key-press")
    observed("X server input record", log.summary(mark))
    check(len(presses) == 2 and len(log.since(mark, "key-release")) == 2,
          "X server recorded exactly 2 key presses and 2 releases")
    check(eye.text(field) == "hi", "observer: the field holds the 2 characters 'hi'")
    until(lambda: xeye.active() == xid_b, 2, "the earlier window to be active again")
    observed("after: active window and pointer", (hex(xeye.active()), xeye.pointer()[:2]))
    check((xeye.active(), xeye.pointer()[:2]) == origin,
          "observer: the original window is active again and the pointer is where it was")
    check(xeye.held() == (0, 0), "observer: no key or button is left down")

    mark = log.mark()
    tree = helper.ok("tree", dict(win=win))
    ref = ref_of(helper, tree, "text", "Field")
    refused = helper.refused("inspect", helper.intent("type", win, tree["gen"], ref,
                                                      dict(text="한"), "foreground"),
                             "UnsupportedKey")
    observed("a character the keyboard map does not have", refused)
    check(log.since(mark) == [] and eye.text(field) == "hi",
          "0 input events and the text is unchanged")
    check(xeye.keymap_digest() == keymap, "the keyboard map was not changed to fake the key")
    check((xeye.selection_owner("CLIPBOARD"), xeye.selection_owner("PRIMARY")) == clipboard,
          "the clipboard was not used instead")
    check(xeye.active() == xid_b, "the front window is still the original one")
    helper.close()


def x11_images():
    world, xeye, eye = x11("xorg")
    _proc, frame_a, _frame_b = test_windows(world, eye, "--a", "40,40", "--b", "1100,60")
    xid_a, xid_b = xeye.by_title(A), xeye.by_title(B)
    place(xeye, xid_a, 40, 40)
    place(xeye, xid_b, 1100, 60)
    helper = world.helper()
    # The helper is asked first: xrandr would make the server probe its outputs.
    displays = helper.ok("list", dict(kind="displays"))["items"]
    observed("helper displays", [(d["key"], d["bounds"]) for d in displays])
    randr = output(["xrandr", "--listactivemonitors"])
    observed("xrandr --listactivemonitors", " | ".join(randr.split("\n")[1:3]))
    expected = {"output:DUMMY0": dict(x=0, y=0, w=1024, h=768),
                "output:DUMMY1": dict(x=1024, y=0, w=800, h=600)}
    check({d["key"]: d["bounds"] for d in displays} == expected,
          "two RandR outputs with the origins and sizes set through xrandr")
    check("1024/" in randr and "+1024+0" in randr, "xrandr itself reports the same layout")

    win_a = helper.window(A)["key"]
    refused = helper.refused("capture", dict(target=dict(kind="window", key=win_a), maxPx=4096,
                                             permit=helper.permit("capture")), "Unsupported")
    observed("window picture without a compositing manager", refused)
    helper.refused("capture", dict(target=dict(kind="display", key="output:DUMMY0"), maxPx=4096,
                                   permit=helper.permit()), "ConsentRequired")
    say("ok   a picture without the capture approval is refused")

    for key, area in expected.items():
        shot = helper.ok("capture", dict(target=dict(kind="display", key=key), maxPx=4096,
                                         permit=helper.permit("capture")))
        image = picture(shot)
        mine = marker_counts(image)
        server = xeye.pixel_counts(area["x"], area["y"], area["w"], area["h"])
        observed(f"{key}: picture size, marker pixels (magenta, green), X server's own count",
                 (image.size, mine, server))
        check(image.size == (area["w"], area["h"]) == (shot["width"], shot["height"]),
              f"{key}: the picture has the size of the output")
        check(mine == server, f"{key}: the picture shows what the X server shows there")
        check((mine[0] > 0, mine[1] > 0) == ((True, False) if key.endswith("0") else
                                             (False, True)),
              f"{key}: only the marker of the window placed on this output is in the picture")
        region = shot["regions"][0]
        check(region["logical"] == area and region["sx"] == 1,
              f"{key}: the region maps picture pixels to the output's origin")

    say("ENVIRONMENT compositing manager: picom " + world.compositing().split("\n")[0])
    ax, ay, aw, ah = xeye.geometry(xid_a)
    place(xeye, xid_b, ax + 60, ay + ah - 245)
    xeye.activate(xid_b)
    time.sleep(.5)
    on_screen = xeye.pixel_counts(ax, ay, aw, ah)
    observed("on the screen, inside window A's area (magenta, green)", on_screen)
    check(on_screen[1] > 0, "on the real screen window B's green marker covers part of window A")
    shot = helper.ok("capture", dict(target=dict(kind="window", key=helper.window(A)["key"]),
                                     maxPx=4096, permit=helper.permit("capture")))
    image = picture(shot)
    counts = marker_counts(image)
    observed("XComposite window picture: size, (magenta, green)", (image.size, counts))
    check(image.size == (aw, ah), "the window picture has the size of window A")
    check(counts[1] == 0, "the window picture holds 0 pixels of the other window's marker")
    check(counts[0] == aw * 24 and counts[0] > on_screen[0],
          "window A's own marker is complete in the picture although it is covered on screen")
    helper.close()


def x11_frame():
    world, xeye, eye = x11("xorg", compositor=True)
    log = InputLog()
    _proc, frame_a, _frame_b = test_windows(world, eye, "--no-b")
    xid = xeye.by_title(A)
    place(xeye, xid, 60, 60)
    helper = world.helper()
    win = helper.window(A)["key"]

    def shoot():
        shot = helper.ok("capture", dict(target=dict(kind="window", key=helper.window(A)["key"]),
                                         maxPx=4096, permit=helper.permit("capture")))
        tree = helper.ok("tree", dict(win=win))
        node = helper.find(tree["nodes"], "push button", "Target")
        region = shot["regions"][0]
        box = node["bounds"]
        point = dict(frame=shot["frame"],
                     x=round((box["x"] + box["w"] / 2 - region["logical"]["x"]) * region["sx"]),
                     y=round((box["y"] + box["h"] / 2 - region["logical"]["y"]) * region["sy"]))
        return shot, tree, node, point

    shot, tree, node, point = shoot()
    found = helper.ok("locate", dict(win=win, gen=tree["gen"], point=point))
    observed("picture point and the element found there", (point, found["ref"], node["name"]))
    check(found["ref"] == node["ref"], "the picture position matches exactly the button Target")
    wrong = dict(point, y=point["y"] + node["bounds"]["h"] + 8)
    other = helper.ok("locate", dict(win=win, gen=tree["gen"], point=wrong))
    check(other["ref"] != node["ref"], "a position below it is a different element")
    helper.refused("inspect", helper.intent("click", win, tree["gen"], node["ref"],
                                            dict(point=wrong), "foreground"), "TargetMismatch")
    say("ok   a click whose position is not on the referenced element is refused")

    mark = log.mark()
    seen, reply = helper.change("click", win, tree["gen"], node["ref"], dict(point=point),
                                "foreground", approved=["front"])
    observed("helper click", reply.get("data") or reply.get("error"))
    presses = log.since(mark, "button-press")
    observed("X server input record", [(e[0], e[1], e[2], e[3]) for e in presses])
    box = node["bounds"]
    check(reply["ok"] and len(presses) == 1 and presses[0][1] == 1
          and box["x"] <= presses[0][2] < box["x"] + box["w"]
          and box["y"] <= presses[0][3] < box["y"] + box["h"],
          "X server recorded exactly 1 press of button 1, inside the button")
    check(eye.status(frame_a) == "target hit", "observer: the button Target was pressed")

    def stale(what, change):
        shot, tree, node, point = shoot()
        mark = log.mark()
        change()
        fresh = helper.ok("tree", dict(win=win))
        ref = ref_of(helper, fresh, "push button", "Target")
        refused = helper.refused("inspect", helper.intent("click", win, fresh["gen"], ref,
                                                          dict(point=point), "foreground"),
                                 "StaleFrame")
        events = log.since(mark)
        observed(f"old picture position after {what}", (refused["code"], f"{len(events)} input "
                                                        "events recorded"))
        check(events == [], f"after {what}: 0 input events")

    x, y, width, height = xeye.geometry(xid)
    stale("moving the window", lambda: place(xeye, xid, x + 45, y + 30))
    stale("resizing the window", lambda: place(xeye, xid, x + 45, y + 30, width + 60, height))

    def outputs():
        done = subprocess.run(["xrandr", "--output", "DUMMY1", "--pos", "1024x120"],
                              capture_output=True, text=True)
        if done.returncode != 0:
            raise NotVerified("the RandR layout could not be changed: " + done.stderr[:120])
        time.sleep(.3)
        # The helper is asked before any other client makes the server probe its outputs.
        seen = {d["key"]: d["bounds"] for d in helper.ok("list", dict(kind="displays"))["items"]}
        observed("helper displays after the change", seen)
        check(seen.get("output:DUMMY1", {}).get("y") == 120 and len(seen) == 2,
              "the helper sees both outputs and the new origin at once")

    stale("changing the RandR output layout", outputs)
    observed("xrandr after the change",
             " | ".join(output(["xrandr", "--listactivemonitors"]).split("\n")[1:3]))

    shot, tree, node, point = shoot()
    time.sleep(.2)
    ident = helper.send("inspect", helper.intent("click", win, tree["gen"], node["ref"],
                                                 dict(point=point), "foreground"))
    check(helper.wait(ident)["ok"], "a fresh picture is usable again")
    check(eye.status(frame_a) == "target hit", "observer: no further press happened")
    helper.close()


def x11_pointer():
    world, xeye, eye = x11(compositor=True)
    log = InputLog()
    _proc, frame_a, _frame_b = test_windows(world, eye, "--b", "900,80")
    xid_a, xid_b = xeye.by_title(A), xeye.by_title(B)
    place(xeye, xid_a, 60, 40)
    place(xeye, xid_b, 900, 80)
    helper = world.helper()
    win_a, win_b = helper.window(A)["key"], helper.window(B)["key"]
    bar = [n for n in eye.find(frame_a, "scroll bar") if eye.has(n, "VERTICAL")][0]

    def shoot(key):
        return helper.ok("capture", dict(target=dict(kind="window", key=key), maxPx=4096,
                                         permit=helper.permit("capture")))

    def at(shot, node, fx=.5, fy=.5):
        region, box = shot["regions"][0], node["bounds"]
        return dict(frame=shot["frame"],
                    x=round((box["x"] + box["w"] * fx - region["logical"]["x"]) * region["sx"]),
                    y=round((box["y"] + box["h"] * fy - region["logical"]["y"]) * region["sy"]))

    for dy, button in ((150, 5), (-100, 4)):
        shot = shoot(win_a)
        tree = helper.ok("tree", dict(win=win_a))
        story = helper.find(tree["nodes"], "text", "Story")
        start = eye.value(bar)
        mark = log.mark()
        seen, reply = helper.change("scroll", win_a, tree["gen"], story["ref"],
                                    dict(dx=0, dy=dy, point=at(shot, story)), "foreground",
                                    approved=["front"])
        end = eye.value(bar)
        wheel = [e[1] for e in log.since(mark, "button-press")]
        observed(f"wheel dy={dy}: scroll position before, after; wheel buttons recorded",
                 (start, end, wheel))
        check(reply["ok"] and reply["data"]["observed"] == "scroll",
              "the helper reports the scroll as observed")
        check((end - start) * dy > 0, "observer: the position moved in the requested direction")
        check(wheel and set(wheel) == {button}, f"X server recorded only wheel button {button}")

    shot = shoot(win_a)
    tree = helper.ok("tree", dict(win=win_a))
    pad = helper.find(tree["nodes"], "drawing area", "Pad")
    start, goal = at(shot, pad, .2, .3), at(shot, pad, .8, .7)
    mark = log.mark()
    target = helper.find(tree["nodes"], "push button", "Target")
    different = {"from": start, "to": at(shot, target)}
    helper.refused("inspect", helper.intent("drag", win_a, tree["gen"], pad["ref"], different,
                                            "foreground"), "TargetMismatch")
    check(not log.since(mark), "different control in same window: no drag started")
    seen, reply = helper.change("drag", win_a, tree["gen"], pad["ref"],
                                {"from": start, "to": goal}, "foreground", approved=["front"])
    check(seen["proof"] == "same-control-drop" and seen["name"] == "Pad"
          and any("Pad" in part for part in seen["path"]), "inspection binds both endpoints")
    status = eye.status(frame_a)
    box, region = pad["bounds"], shot["regions"][0]
    want = (round(goal["x"] / region["sx"] + region["logical"]["x"] - box["x"]),
            round(goal["y"] / region["sy"] + region["logical"]["y"] - box["y"]))
    observed("drag inside window A: application status, wanted end inside the pad",
             (status, want))
    observed("X server input record", log.summary(mark))
    check(reply["ok"], "the helper reports the drag as observed")
    end = tuple(int(n) for n in status.rsplit(" to ", 1)[1].split(","))
    check(status.startswith("pad drag") and abs(end[0] - want[0]) <= 1
          and abs(end[1] - want[1]) <= 1, "observer: the drag ended on the goal")
    check(len(log.since(mark, "button-press")) == 1 and xeye.held() == (0, 0),
          "exactly 1 button press, and nothing is left down")

    say("-- a drag that would end in another window")
    shot_a, shot_b = shoot(win_a), shoot(win_b)
    tree = helper.ok("tree", dict(win=win_a))
    pad = helper.find(tree["nodes"], "drawing area", "Pad")
    tree_b = helper.ok("tree", dict(win=win_b))
    dead = helper.find(tree_b["nodes"], "push button", "Dead")
    tree = helper.ok("tree", dict(win=win_a))
    pad = helper.find(tree["nodes"], "drawing area", "Pad")
    mark = log.mark()
    refused = helper.refused("inspect", helper.intent(
        "drag", win_a, tree["gen"], pad["ref"],
        {"from": at(shot_a, pad, .2, .3), "to": at(shot_b, dead)}, "foreground"))
    events = log.since(mark)
    observed("drag from window A to a position in window B", (refused["code"],
                                                              f"{len(events)} input events"))
    check(refused["code"] in ("StaleFrame", "OutsideWindow") and events == [],
          "refused before it starts: 0 button presses, 0 motions")
    check(eye.status(frame_a) == status, "observer: window A saw no new press")

    helper.close()


def x11_regressions():
    """Synthetic application only: deny incomplete consent and interrupt typing on focus loss."""
    world, xeye, eye = x11()
    subprocess.run(["/usr/bin/python3", "-I", "-B", TESTS + "/regressions.py"], check=True)
    log = InputLog()
    _proc, frame, _ = test_windows(world, eye, "--repair-check", "--no-b")
    xeye.activate(xeye.by_title(A))
    helper = world.helper()
    win = helper.window(A)["key"]
    small = helper.ok("tree", dict(win=win, maxNodes=3))
    check(small["truncated"] and len(small["nodes"]) == 3, "real tree stops at three nodes")
    tree = helper.ok("tree", dict(win=win))
    story = eye.one(frame, "text", "Story")
    original = eye.text(story)
    mark = log.mark()
    for action, role, name, params, route in (
            ("press", "push button", "Delete", {}, "background"),
            ("set", "text", "Story", dict(text="replacement"), "background"),
            ("type", "text", "Story", dict(text="a\nb"), "foreground")):
        ref = ref_of(helper, tree, role, name)
        request = helper.intent(action, win, tree["gen"], ref, params, route)
        plan = helper.ok("inspect", request)
        check(plan["risk"] == ["consequence"], f"{action} on {name}: additional consent required")
        grant = helper.permit("front") if route == "foreground" else helper.permit()
        refused = helper.refused("commit", dict(ticket=plan["ticket"], permit=grant),
                                 "ConsentRequired")
        observed(f"{action} without consequence approval", refused["code"])
        helper.refused("commit", dict(ticket=plan["ticket"], permit=grant), "ConsentRequired")
    check(eye.status(frame) == "idle" and eye.text(story) == original and not log.since(mark),
          "no destructive press, overwrite, or key input before approval")
    field = eye.one(frame, "text", "Field")
    request = helper.intent("type", win, tree["gen"], ref_of(helper, tree, "text", "Field"),
                            dict(text="abcdef"), "foreground")
    plan = helper.ok("inspect", request)
    check(not plan["risk"], "ordinary typing does not request unrelated consent")
    failure = helper.refused("commit", dict(ticket=plan["ticket"], permit=helper.permit("front")),
                             "FocusChanged")
    keys = log.since(mark, "key-press")
    observed("field moved focus to Story on first edit: key count, X state, failure",
             (len(keys), xeye.held(), failure["code"]))
    check(eye.text(field) == "a" and len(keys) == 1 and eye.text(story) == original
          and xeye.held() == (0, 0), "no remaining input reached the new focus owner")
    helper.close()


def x11_stop():
    world, xeye, eye = x11(compositor=True)
    log = InputLog()
    _proc, frame_a, _frame_b = test_windows(world, eye, "--no-b")
    xid = xeye.by_title(A)
    place(xeye, xid, 60, 40)
    xeye.activate(xid)

    say("-- stop while keys are being typed; a second holder of the seat in between")
    first, second = world.helper(), world.helper()
    win = first.window(A)["key"]
    tree = first.ok("tree", dict(win=win))
    story = first.find(tree["nodes"], "text", "Story")
    seen = first.ok("inspect", first.intent("type", win, tree["gen"], story["ref"],
                                            dict(text="numaru " * 250), "foreground"))
    win2 = second.window(A)["key"]
    tree2 = second.ok("tree", dict(win=win2))
    seen2 = second.ok("inspect", second.intent("press", win2, tree2["gen"],
                                               ref_of(second, tree2, "push button", "Bump")))
    mark = log.mark()
    typing = first.send("commit", dict(ticket=seen["ticket"], permit=first.permit("front")))
    until(lambda: len(log.events) > mark + 6, 5, "the first key events in the X server")
    busy = second.call("commit", dict(ticket=seen2["ticket"], permit=second.permit()))
    observed("second helper asking for the same seat during the typing", busy.get("error"))
    check(error_of(busy) == "Busy", "the second holder of the seat is refused")
    check(eye.status(frame_a) == "idle", "observer: the second helper changed nothing")
    down = until(lambda: xeye.held()[0], 3, "a key that is down in the X server")
    asked = time.monotonic()
    reply, took = first.stop()
    left = None
    while time.monotonic() - asked < 1:
        left = xeye.held()
        if left == (0, 0):
            break
        time.sleep(.002)
    clean_after = time.monotonic() - asked
    observed("keys down at the moment of the stop", down)
    observed("stop answer and its delay", (reply.get("data") or reply.get("error"),
                                           f"{took * 1000:.0f} ms"))
    observed("X server: (keys, buttons) down after the stop", (left,
                                                               f"{clean_after * 1000:.0f} ms"))
    check(reply["ok"] and reply["data"]["released"] and reply["data"]["remainingKeys"] == 0
          and took < 1, "the helper answered the stop within 1 s with nothing held")
    check(left == (0, 0) and clean_after < 1,
          "X server: 0 keys and 0 buttons down within 1 s of the stop")
    count = len(log.since(0, "key-press"))
    time.sleep(.4)
    check(len(log.since(0, "key-press")) == count, "no key press after the stop")
    interrupted = first.wait(typing)
    observed("answer to the interrupted typing", interrupted.get("error"))
    check(error_of(interrupted) == "Stopped" and interrupted["error"]["effect"] == "partial",
          "the interrupted action is reported as stopped with a partial effect")
    first.refused("list", dict(kind="apps"), "Stopped")
    say("ok   after the stop the helper refuses further requests")
    first.close()
    second.close()

    say("-- stop in the middle of a drag")
    helper = world.helper()
    win = helper.window(A)["key"]
    shot = helper.ok("capture", dict(target=dict(kind="window", key=win), maxPx=4096,
                                     permit=helper.permit("capture")))
    tree = helper.ok("tree", dict(win=win))
    pad = helper.find(tree["nodes"], "drawing area", "Pad")
    region, box = shot["regions"][0], pad["bounds"]

    def at(fx):
        return dict(frame=shot["frame"],
                    x=round((box["x"] + box["w"] * fx - region["logical"]["x"]) * region["sx"]),
                    y=round((box["y"] + box["h"] * .5 - region["logical"]["y"]) * region["sy"]))

    seen = helper.ok("inspect", helper.intent("drag", win, tree["gen"], pad["ref"],
                                              {"from": at(.03), "to": at(.97)}, "foreground"))
    drag = helper.send("commit", dict(ticket=seen["ticket"], permit=helper.permit("front")))
    until(lambda: xeye.held()[1], 3, "the button that is down in the X server")
    asked = time.monotonic()
    reply, took = helper.stop()
    while time.monotonic() - asked < 1:
        left = xeye.held()
        if left == (0, 0):
            break
        time.sleep(.002)
    clean_after = time.monotonic() - asked
    observed("stop during the drag: answer, delay", (reply.get("data") or reply.get("error"),
                                                    f"{took * 1000:.0f} ms"))
    observed("X server: (keys, buttons) down after the stop", (left,
                                                               f"{clean_after * 1000:.0f} ms"))
    check(reply["ok"] and reply["data"]["remainingButtons"] == 0 and took < 1
          and left == (0, 0) and clean_after < 1,
          "X server: 0 keys and 0 buttons down within 1 s of the stop")
    moves = len(log.events)
    time.sleep(.4)
    check(len(log.events) == moves, "no pointer motion or button event after the stop")
    interrupted = helper.wait(drag)
    observed("answer to the interrupted drag", interrupted.get("error"))
    check(error_of(interrupted) == "Stopped", "the interrupted drag is reported as stopped")
    helper.close()


def lock_cases(world, log_input, bus_reads, title):
    """Shared by the X11 and Wayland lock scenarios. Uses the test stand-ins only."""
    helper = world.helper()
    win = helper.window(title)["key"]
    tree = helper.ok("tree", dict(win=win))
    seen = helper.ok("inspect", helper.intent("press", win, tree["gen"],
                                              ref_of(helper, tree, "push button", "Bump")))

    def closed(code, what):
        since = time.monotonic()
        mark = log_input() if log_input else None
        probe = helper.ok("probe", {})
        observed(f"{what}: helper probe", (probe["lock"], probe.get("blockedReason")))
        check(probe.get("blockedReason") == code, f"{what}: the probe says {code}")
        for op, args in (("list", dict(kind="windows")), ("tree", dict(win=win)),
                         ("menus", dict(win=win)),
                         ("commit", dict(ticket=seen["ticket"], permit=helper.permit()))):
            helper.refused(op, args, code)
        say(f"ok   {what}: list, tree, menus and commit are refused with {code}")
        reads = bus_reads(since)
        observed(f"{what}: accessibility bus method calls during the refusals", len(reads))
        check(reads == [], f"{what}: 0 reads over the accessibility bus")
        if log_input:
            check(log_input(mark) == [], f"{what}: 0 input events in the X server")

    world.set_state(LockedHint=True)
    closed("Locked", "session locked (LockedHint)")
    world.set_state(saver=True)
    closed("Locked", "lock service active")
    world.set_state()
    check("blockedReason" not in helper.ok("probe", {}), "unlocked again: the probe is clear")
    world.saver.terminate()
    world.saver.wait(3)
    closed("LockUnknown", "lock service gone")
    world.saver = world.fixture("saver")
    check("blockedReason" not in helper.ok("probe", {}), "lock service back: the probe is clear")
    world.login.terminate()
    world.login.wait(3)
    closed("LockUnknown", "login manager gone")
    helper.close()


def a11y_bus(world):
    address = subprocess.run(
        ["dbus-send", "--session", "--print-reply=literal", "--dest=org.a11y.Bus",
         "/org/a11y/bus", "org.a11y.Bus.GetAddress"], capture_output=True, text=True).stdout
    return BusLog(world, "a11y", address.strip())


def x11_lock():
    world, xeye, eye = x11()
    log = InputLog()
    _proc, frame_a, _frame_b = test_windows(world, eye)
    monitor = a11y_bus(world)
    lock_cases(world, lambda mark=None: log.mark() if mark is None else log.since(mark),
               lambda since: monitor.calls("", since), A)
    check(eye.status(frame_a) == "idle", "observer: the window never changed")
    raise NotVerified("no real logind session and no real screen lock service exist in the "
                      "container; Locked and LockUnknown above were produced by the test "
                      "stand-ins in fixtures.py, which is not a proof for a real lock")


def x11_remote():
    world = World("x11")
    worlds.append(world)
    world.buses()
    world.xvfb(auth=True)
    os.environ["GDK_BACKEND"] = "x11"
    say("ENVIRONMENT X server: Xvfb with a cookie (-auth); window manager: " + world.openbox()
        + "; " + subprocess.run(["ssh", "-V"], capture_output=True, text=True).stderr.strip())
    eye, xeye = Eye(), XEye()
    world.app()
    eye.frame(A)
    log = InputLog()
    mark = log.mark()
    access = output(["xhost"])
    codes = []

    say("-- a machine without a display server")
    bare = {k: v for k, v in os.environ.items() if k not in ("DISPLAY", "XAUTHORITY")}
    for what, env in (("no DISPLAY at all", bare),
                      ("DISPLAY=:77 where nothing listens", dict(bare, DISPLAY=":77"))):
        helper = world.helper(env=env)
        probe = helper.ok("probe", {})
        observed(what, (probe["display"], probe.get("blockedReason")))
        check(probe.get("blockedReason") == "NoDisplay", f"{what}: NoDisplay")
        codes.append(probe.get("blockedReason"))
        helper.refused("list", dict(kind="windows"), "NoDisplay")
        helper.close()

    say("-- a display forwarded through SSH (real sshd and ssh -Y inside the container)")
    home = os.environ["HOME"]
    os.makedirs(home + "/.ssh", mode=0o700, exist_ok=True)
    for name in ("host", "user"):
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f",
                        f"{home}/.ssh/{name}"], check=True)
    with open(home + "/.ssh/authorized_keys", "w", encoding="utf-8") as handle:
        handle.write(open(home + "/.ssh/user.pub", encoding="utf-8").read())
    os.chmod(home + "/.ssh/authorized_keys", 0o600)
    world.spawn("sshd", ["/usr/sbin/sshd", "-D", "-e", "-p", "2222", "-h", home + "/.ssh/host",
                         "-o", "ListenAddress=127.0.0.1", "-o", "UsePAM=no",
                         "-o", "X11Forwarding=yes", "-o", "X11UseLocalhost=yes",
                         "-o", "PidFile=none", "-o", "StrictModes=no",
                         "-o", f"AuthorizedKeysFile={home}/.ssh/authorized_keys"])
    ssh = ["ssh", "-Y", "-p", "2222", "-i", home + "/.ssh/user", "-o", "BatchMode=yes",
           "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null",
           "-o", "LogLevel=ERROR", "tester@127.0.0.1"]
    until(lambda: subprocess.run(ssh + ["true"], capture_output=True).returncode == 0, 10,
          "the SSH login")
    inside = output(ssh + ["sh -c 'echo DISPLAY=$DISPLAY; echo SSH_CONNECTION=$SSH_CONNECTION; "
                           "xdpyinfo | grep -m1 dimensions'"]).split("\n")
    observed("inside the SSH login", [line.strip() for line in inside if line])
    check(inside[0].startswith("DISPLAY=localhost:") and "dimensions" in "".join(inside),
          "the SSH login really has a working forwarded display")
    run = "/usr/bin/python3 -I -B " + HELPER
    for what, command in (
            ("helper started in the SSH login", run),
            ("same, with the SSH variables removed and the local display named",
             "env -u SSH_CONNECTION -u SSH_CLIENT -u SSH_TTY DISPLAY=:99 "
             f"XAUTHORITY={os.environ['XAUTHORITY']} "
             f"DBUS_SESSION_BUS_ADDRESS='{os.environ['DBUS_SESSION_BUS_ADDRESS']}' "
             "XDG_RUNTIME_DIR=/run/user/1000 " + run)):
        helper = world.helper(command=ssh + [command])
        probe = helper.ok("probe", {})
        observed(what, (probe["local"], probe.get("blockedReason")))
        check(probe.get("blockedReason") == "RemoteSession" and probe["local"] is False,
              f"{what}: RemoteSession")
        codes.append(probe.get("blockedReason"))
        for op, args in (("list", dict(kind="windows")), ("list", dict(kind="displays"))):
            helper.refused(op, args, "RemoteSession")
        helper.close()

    say("-- the X server refuses the authorization")
    empty = "/tmp/numaru-empty-xauth"
    open(empty, "w").close()
    trace = LOGS + "/xauth-trace.txt"
    helper = world.helper(env=dict(os.environ, XAUTHORITY=empty), trace=trace,
                          trace_expr="execve")
    probe = helper.ok("probe", {})
    observed("helper with an empty authority file", (probe["display"],
                                                    probe.get("blockedReason")))
    check(probe.get("blockedReason") == "XAuthorization", "X authorization failure: "
          "XAuthorization")
    codes.append(probe.get("blockedReason"))
    refused = helper.refused("list", dict(kind="windows"), "XAuthorization")
    observed("what the helper tells the user", refused["reason"])
    helper.close()
    time.sleep(.3)
    started = [line for line in open(trace, encoding="utf-8", errors="replace")
               if "execve(" in line]
    observed("programs started by the helper (strace execve)",
             [line.split('"')[1] for line in started])
    check(all("xhost" not in line and "xauth" not in line for line in started)
          and len(started) == 1, "the helper started nothing to loosen the access control")
    check(output(["xhost"]) == access and "enabled" in access,
          "xhost: access control is still enabled and its list is unchanged")
    denied = subprocess.run(["xdpyinfo"], env=dict(os.environ, XAUTHORITY=empty),
                            capture_output=True, text=True)
    check(denied.returncode != 0, "a client without the cookie is still refused by the server")

    say("-- summary")
    observed("error codes seen in the three situations", codes)
    check(len(set(codes)) == 3, "the three situations give three different errors")
    check(log.since(mark) == [], "X server input record over the whole scenario: 0 events")
    check(eye.status(eye.frame(A)) == "idle", "observer: the window never changed")


# ---- Wayland -------------------------------------------------------------------------------
def traced(world, name):
    path = f"{LOGS}/{name}-trace.txt"
    return world.helper(trace=path), path


def socket_use(path):
    """(X11 socket lines, Wayland connects, Wayland lines that are not a connect)."""
    time.sleep(.3)
    lines = open(path, encoding="utf-8", errors="replace").read().split("\n")
    x11_lines = [line for line in lines if ".X11-unix" in line]
    wl = [line for line in lines if "wayland-" in line]
    return x11_lines, [line for line in wl if "connect(" in line], \
        [line for line in wl if "connect(" not in line]


def wl_select():
    world, sway, eye = wayland()
    world.xvfb()
    xeye = XEye()
    log = InputLog()
    clients = xeye.client_count()
    test_windows(world, eye)
    observed("environment given to the helper", {k: os.environ[k] for k in
                                                 ("DISPLAY", "WAYLAND_DISPLAY")})
    check(os.path.exists("/tmp/.X11-unix/X99") and sway.window(A)["pid"],
          "an X server and a Wayland compositor are both running")
    mark = log.mark()
    helper, trace = traced(world, "select")
    observed("helper hello features", helper.hello["features"])
    probe = helper.ok("probe", {})
    observed("helper probe", (probe["holder"], [(r["name"], r["state"])
                                                for r in probe["rights"]]))
    check(helper.hello["features"] == ["at-spi", "wayland"] and probe["holder"] == "Linux wayland",
          "exactly one display system is chosen: Wayland")
    check(not any(r["name"] in ("x11", "XTest") for r in probe["rights"]),
          "no X11 or XTest right is offered")
    win = helper.window(A)["key"]
    tree = helper.ok("tree", dict(win=win))
    check(len(tree["nodes"]) > 5, "the helper reads the window through AT-SPI")
    helper.refused("list", dict(kind="displays"), "PortalUnavailable")
    helper.refused("capture", dict(target=dict(kind="display", key="output:screen"), maxPx=800,
                                   permit=helper.permit("capture")), "PortalUnavailable")
    helper.refused("inspect", helper.intent("type", win, tree["gen"],
                                            ref_of(helper, tree, "text", "Field"),
                                            dict(text="x"), "foreground"), "PortalUnavailable")
    say("ok   pictures and typing are refused instead of going through X11")
    helper.close()
    x11_lines, connects, _other = socket_use(trace)
    observed("helper system calls: X11 socket uses, Wayland socket connects",
             (len(x11_lines), len(connects)))
    check(x11_lines == [], "the helper never connected to the X server")
    observed("X server clients before the helper, after it", (clients, xeye.client_count()))
    check(xeye.client_count() == clients, "X server: no client appeared for the helper")
    check(log.since(mark) == [], "X server input record: 0 XTest events")


def private_window(world, sway):
    """A real Wayland window of a program that does not expose accessibility."""
    env = dict(os.environ, NO_AT_BRIDGE="1", GTK_A11Y="none")
    world.spawn("private", PLAIN + ["Private Window"], env=env)
    return sway.window("Private Window")


def wl_tree():
    world, sway, eye = wayland()
    proc, frame_a, _frame_b = test_windows(world, eye)
    private = private_window(world, sway)
    helper = world.helper()
    apps = helper.ok("list", dict(kind="apps"))["items"]
    windows = helper.ok("list", dict(kind="windows"))
    observed("compositor windows (swaymsg)", [(w["name"], w["pid"], w["rect"])
                                              for w in sway.windows()])
    observed("AT-SPI frames (observer)", sorted(eye.frames()))
    observed("helper apps", apps)
    observed("helper windows", windows["items"])
    check(private["rect"]["width"] > 0 and "Private Window" not in eye.frames(),
          "the private window is on the screen but not on AT-SPI")
    check(sorted(w["name"] for w in windows["items"]) == [A, B],
          "the helper returns exactly the windows AT-SPI exposes for verified programs")
    check(all(w["app"] == apps[0]["key"] and w["key"].startswith("wl:")
              for w in windows["items"]) and len(apps) == 1, "each window names its app")
    win = helper.window(A)["key"]
    tree = helper.ok("tree", dict(win=win))
    roles = sorted({node["role"] for node in tree["nodes"]})
    observed("roles in the helper's tree", roles)
    theirs = sorted(node.get_name() for node in eye.find(frame_a, "push button"))
    mine = sorted(node["name"] for node in tree["nodes"] if node["role"] == "push button")
    check(mine == theirs == ["Bump", "Target"], "buttons match what the observer reads")
    check(all(node["ref"].startswith(tree["gen"] + ":") for node in tree["nodes"]),
          "every element has a reference of this generation")
    everything = json.dumps([apps, windows, tree, helper.ok("menus", dict(win=win))])
    observed("positions in everything the helper returned",
             (everything.count('"bounds"'), everything.count('"scale"')))
    check('"bounds"' not in everything and '"scale"' not in everything,
          "0 global positions are returned on Wayland")
    check("Private" not in everything, "nothing about the private window is returned")
    check(len(eye.find(frame_a, "password text")) == 1 and "hunter2" not in everything
          and "Secret" not in everything, "the password field is left out")
    helper.refused("locate", dict(win=win, gen=tree["gen"],
                                  point=dict(frame="none", x=1, y=1)), "Unsupported")
    say("ok   looking up an element by position is refused")
    helper.close()


def wl_background():
    world, sway, eye = wayland()
    _proc, frame_a, _frame_b = test_windows(world, eye)
    sway.window(A)
    sway.focus(B)
    before = sway.focused()
    inputs = sway.inputs()
    observed("compositor focus before", before)
    done = sway.watch()
    helper, trace = traced(world, "background")
    win = helper.window(A)["key"]
    tree = helper.ok("tree", dict(win=win))
    seen, reply = helper.change("press", win, tree["gen"],
                                ref_of(helper, tree, "push button", "Bump"))
    observed("helper press", reply.get("data") or reply.get("error"))
    check(reply["ok"] and reply["data"]["focusChanges"] == 0, "the helper reports the press")
    check(eye.status(frame_a) == "count 1", "observer: pressed exactly once ('count 1')")
    tree = helper.ok("tree", dict(win=win))
    seen, reply = helper.change("set", win, tree["gen"], ref_of(helper, tree, "text", "Field"),
                                dict(text="wayland value"))
    observed("helper set", reply.get("data") or reply.get("error"))
    check(reply["ok"] and eye.text(eye.one(frame_a, "text", "Field")) == "wayland value",
          "observer: the field holds exactly the new value")
    check(eye.status(frame_a) == "count 1", "observer: nothing else was pressed")
    tree = helper.ok("tree", dict(win=win))
    field = ref_of(helper, tree, "text", "Field")
    for action, params in (("type", dict(text="ab")), ("chord", dict(keys=["enter"]))):
        refused = helper.refused("inspect", helper.intent(action, win, tree["gen"], field,
                                                          params, "foreground"),
                                 "PortalUnavailable")
    observed("key input asked for explicitly", refused)
    helper.close()
    events = done()
    observed("compositor focus after, focus events during the actions",
             (sway.focused(), len(events)))
    check(sway.focused() == before and events == [], "compositor: 0 focus changes")
    check(sway.inputs() == inputs, "compositor: no virtual keyboard or pointer was created "
          f"(input devices: {len(inputs)} before and after)")
    _x11, connects, other = socket_use(trace)
    observed("helper system calls on the Wayland socket: connects, messages",
             (len(connects), len(other)))
    check(other == [], "the helper sent 0 messages to the compositor: no key was sent instead")


def wl_menu_scroll():
    world, sway, eye = wayland()
    _proc, frame_a, _frame_b = test_windows(world, eye)
    sway.focus(B)
    before = sway.focused()
    private = private_window(world, sway)
    sway.focus(B)
    helper = world.helper()
    win = helper.window(A)["key"]
    menus = helper.ok("menus", dict(win=win))
    mark = [item for item in menus["items"] if item["path"] == ["File", "Mark"]][0]
    seen, reply = helper.change("menu", win, menus["gen"], mark["ref"],
                                dict(path=["File", "Mark"]))
    observed("helper menu selection", reply.get("data") or reply.get("error"))
    check(reply["ok"], "the helper selected File > Mark")
    tool = Tool(world)
    waited = tool.run(dict(action="wait", args=dict(win=tool.window(A), role="label",
                                                    name="menu Mark", state="present",
                                                    timeoutMs=5000)))
    observed("tool `wait` through the TypeScript runtime", waited)
    check(not waited["isError"] and '"state":"present"' in waited["text"],
          "the state wait ended")
    tool.close()
    check(eye.status(frame_a) == "menu Mark", "observer: the menu item ran ('menu Mark')")

    bar = [n for n in eye.find(frame_a, "scroll bar") if eye.has(n, "VERTICAL")][0]
    tree = helper.ok("tree", dict(win=win))
    story = helper.find(tree["nodes"], "text", "Story")
    start = eye.value(bar)
    seen, reply = helper.change("scroll", win, tree["gen"], story["ref"], dict(dx=0, dy=240))
    observed("accessible scroll: position before, after", (start, eye.value(bar)))
    check(reply["ok"] and reply["data"]["observed"] == "scroll" and eye.value(bar) > start,
          "observer: the scroll position moved down")
    tree = helper.ok("tree", dict(win=win))
    bump = ref_of(helper, tree, "push button", "Bump")
    helper.refused("inspect", helper.intent("scroll", win, tree["gen"], bump,
                                            dict(dx=0, dy=100)), "Unsupported")
    say("ok   scrolling an element outside any accessible scrolling area is refused")

    observed("window without accessibility, as the compositor sees it",
             (private["name"], private["pid"]))
    listed = [w["name"] for w in helper.ok("list", dict(kind="windows"))["items"]]
    check("Private Window" not in listed, "the helper does not offer that window")
    for key in (f"wl:{private['id']}", "wl:0000000000000000", "Private Window"):
        helper.refused("tree", dict(win=key), "StaleRef")
        helper.refused("menus", dict(win=key), "StaleRef")
    say("ok   tree and menus for the window without AT are refused")
    check(sway.focused() == before, "compositor: the focus did not move")
    helper.close()


def wl_window_deny():
    world, sway, eye = wayland()
    _proc, frame_a, _frame_b = test_windows(world, eye)
    sway.window(A)
    sway.focus(B)
    before = sway.focused()
    done = sway.watch()
    monitor = BusLog(world, "session")
    helper, trace = traced(world, "deny")
    win = helper.window(A)["key"]
    tree = helper.ok("tree", dict(win=win))
    root = tree["nodes"][0]["ref"]
    field = ref_of(helper, tree, "text", "Field")
    point = dict(frame="none", x=5, y=5)
    for what, op, args, code in (
            ("forced raise", "inspect", helper.intent("raise", win, tree["gen"], root, {},
                                                      "foreground"), "Unsupported"),
            ("typing into one window", "inspect",
             helper.intent("type", win, tree["gen"], field, dict(text="ab"), "foreground"),
             "PortalUnavailable"),
            ("click in one window", "inspect",
             helper.intent("click", win, tree["gen"], field, dict(point=point), "foreground"),
             "PortalUnavailable"),
            ("picture of one window", "capture",
             dict(target=dict(kind="window", key=win), maxPx=1024,
                  permit=helper.permit("capture")), "Unsupported")):
        refused = helper.refused(op, args, code)
        observed(what, (refused["code"], refused["reason"][:90]))
    helper.close()
    events = done()
    check(sway.focused() == before and events == [],
          f"compositor: focus unchanged ({before[0]}), 0 focus events: nothing was raised")
    check(eye.text(eye.one(frame_a, "text", "Field")) == "" and eye.status(frame_a) == "idle",
          "observer: no text arrived and nothing was pressed")
    _x11, connects, other = socket_use(trace)
    portal = monitor.calls("org.freedesktop.portal")
    observed("helper: messages to the compositor, portal calls on the session bus",
             (len(other), len(portal)))
    check(other == [] and portal == [],
          "0 whole-screen substitutes: no compositor capture request and no portal call")


def portal_state():
    def ask(method, *args):
        return output(["dbus-send", "--session", "--print-reply", "--dest=org.freedesktop.DBus",
                       "/org/freedesktop/DBus", "org.freedesktop.DBus." + method, *args])
    return ("org.freedesktop.portal.Desktop" in ask("ListActivatableNames"),
            "boolean true" in ask("NameHasOwner", "string:org.freedesktop.portal.Desktop"))


def wl_portal_deny():
    world, sway, eye = wayland()
    _proc, frame_a, _frame_b = test_windows(world, eye)
    sway.window(A)
    activatable, running = portal_state()
    observed("portal service before: can be started, is running", (activatable, running))
    if not activatable:
        raise NotVerified("no xdg-desktop-portal is installed, so 'zero requests' proves nothing")
    check(not running, "no portal session exists: the portal is not even running")
    monitor = BusLog(world, "session")
    helper = world.helper()
    win = helper.window(A)["key"]
    tree = helper.ok("tree", dict(win=win))
    field = ref_of(helper, tree, "text", "Field")
    pad = ref_of(helper, tree, "drawing area", "Pad")
    point = dict(frame="none", x=5, y=5)
    for what, op, args in (
            ("picture of the screen", "capture",
             dict(target=dict(kind="display", key="output:HEADLESS-1"), maxPx=1024,
                  permit=helper.permit("capture"))),
            ("list of displays", "list", dict(kind="displays")),
            ("key combination", "inspect",
             helper.intent("chord", win, tree["gen"], field, dict(keys=["enter"]),
                           "foreground")),
            ("typing", "inspect",
             helper.intent("type", win, tree["gen"], field, dict(text="ab"), "foreground")),
            ("drag", "inspect",
             helper.intent("drag", win, tree["gen"], pad, {"from": point, "to": point},
                           "foreground"))):
        refused = helper.refused(op, args, "PortalUnavailable")
        observed(what, refused["code"])
    check("nmr screen prepare" in refused["reason"], "the reason names `nmr screen prepare`: "
          + refused["reason"])
    probe = helper.ok("probe", {})
    check({r["name"]: r["state"] for r in probe["rights"]}["recording"] == "denied",
          "the probe reports recording and input as not available")
    helper.close()
    prepared = subprocess.run(["/usr/bin/python3", "-I", "-B", HELPER, "--prepare"],
                              capture_output=True, text=True)
    observed("helper part of `nmr screen prepare`", (prepared.returncode,
                                                     prepared.stdout.strip()[:160]))
    check(prepared.returncode == 3 and json.loads(prepared.stdout)["portalRequests"] == 0,
          "the preparation step explains the limits and sends no portal request either")
    typed = run_prepare()
    observed("`nmr screen prepare` typed by the user (real command module)",
             (typed.returncode, typed.stderr.strip()[:230]))
    check(typed.returncode == 1 and typed.stderr.startswith("Not prepared. Wayland")
          and "No portal request was sent" in typed.stderr,
          "the user's command ends as an error that gives the reason and the limits")
    calls = monitor.calls("org.freedesktop.portal")
    observed("session bus: method calls to org.freedesktop.portal.*", len(calls))
    observed("portal service after: can be started, is running", portal_state())
    check(calls == [] and portal_state() == (True, False),
          "0 portal requests: no Start, no chooser and no permission window can have opened")
    check(eye.status(frame_a) == "idle", "observer: nothing was pressed")


def wl_lock():
    world, sway, eye = wayland()
    _proc, frame_a, _frame_b = test_windows(world, eye)
    sway.window(A)
    monitor = a11y_bus(world)
    lock_cases(world, None, lambda since: monitor.calls("", since), A)
    check(eye.status(frame_a) == "idle", "observer: the window never changed")
    raise NotVerified("no real logind session and no compositor lock signal exist in the "
                      "container (sway headless has no locker running); Locked and LockUnknown "
                      "above were produced by the test stand-ins in fixtures.py")


def wl_stop():
    world, sway, eye = wayland()
    _proc, frame_a, _frame_b = test_windows(world, eye)
    sway.window(A)
    monitor = a11y_bus(world)
    tool = Tool(world)
    win = tool.window(A)
    tree = tool.run(dict(action="tree", args=dict(win=win)))
    check(not tree["isError"], "the tool reads the tree through the real helper")
    nodes = json.loads(tree["text"])
    bump = [n for n in nodes["nodes"] if n["name"] == "Bump"][0]["ref"]
    waiting = tool.start(dict(action="wait", args=dict(win=win, role="label", name="never there",
                                                       state="present", timeoutMs=10000)))
    until(lambda: len(monitor.calls("")) > 40, 5, "the wait to poll over the accessibility bus")
    time.sleep(.35)
    asked = time.monotonic()
    tool.send(dict(stop="user"))
    stopped = tool.result(waiting)
    took = time.monotonic() - asked
    time.sleep(.2)
    quiet_from = time.monotonic()
    time.sleep(1.0)
    late = monitor.calls("", quiet_from)
    observed("tool answer to the interrupted wait", (stopped["text"][:80], f"{took * 1000:.0f} ms"))
    observed("accessibility bus method calls in the second after the stop", len(late))
    check(stopped["isError"] and took < 1, "the wait ended within 1 s of the user's stop")
    check(late == [], "the polling stopped: 0 reads after the stop")
    press = dict(action="press", args=dict(win=win, gen=nodes["gen"], ref=bump, params={}))
    again = tool.run(press)
    observed("an action before /screen-resume", again["text"][:80])
    check(again["isError"] and "Stopped" in again["text"], "input is refused until resumed")
    check(eye.status(frame_a) == "idle", "observer: 0 presses arrived in the window")
    tool.send(dict(resume=True))
    reused = tool.run(press)
    observed("the old window key and reference after /screen-resume", reused["text"][:80])
    check(reused["isError"] and "PolicyBlocked" in reused["text"],
          "after resuming, the earlier window key is unknown to the fresh session")
    fresh = tool.window(A)
    press["args"]["win"] = fresh
    reused = tool.run(press)
    observed("the old reference with the window's new key", reused["text"][:80])
    check(fresh != win and reused["isError"] and "StaleRef" in reused["text"],
          "the earlier reference is refused as stale")
    check(eye.status(frame_a) == "idle", "observer: still 0 presses")
    asked = tool.asked()
    observed("questions the tool put to the user in this scenario", asked)
    allows = [title for title in asked if title.startswith("Allow ")]
    check(len(allows) == 2, "the app permission was asked again after the resume: the earlier "
          "approval was not reused")
    tool.close()


def wl_stream():
    world, sway, eye = wayland()
    test_windows(world, eye)
    monitor = BusLog(world, "session")
    helper = world.helper()
    refused = helper.refused("capture", dict(target=dict(kind="display", key="output:HEADLESS-1"),
                                             maxPx=1024, permit=helper.permit("capture")),
                             "PortalUnavailable")
    observed("picture request without a stream", refused)
    check(monitor.calls("org.freedesktop.portal") == [], "0 portal calls, so 0 consent windows")
    helper.close()
    raise NotVerified("needs two already approved ScreenCast streams with different scales. "
                      "The container has one headless output and no approved portal session, "
                      "and the helper by design never opens one; only the refusal was observed")


def wl_input_release():
    world, sway, eye = wayland()
    _proc, frame_a, _frame_b = test_windows(world, eye)
    helper = world.helper()
    win = helper.window(A)["key"]
    tree = helper.ok("tree", dict(win=win))
    refused = helper.refused("inspect", helper.intent(
        "type", win, tree["gen"], ref_of(helper, tree, "text", "Field"), dict(text="ab"),
        "foreground"), "PortalUnavailable")
    observed("foreground typing without an input session", refused)
    check(eye.text(eye.one(frame_a, "text", "Field")) == "", "observer: no text arrived")
    helper.close()
    raise NotVerified("needs an already approved RemoteDesktop input session and a verified "
                      "target position. Neither exists here and the helper has no Wayland "
                      "input path, so key and drag release on Wayland could not be observed")


# ---- real applications ---------------------------------------------------------------------
def real_app(world, eye, helper, focus_before, focus_after, extra):
    app = world.app(name="mousepad", program="/usr/bin/mousepad")
    title = until(lambda: [t for t in eye.frames() if "Mousepad" in t], 25,
                  "Mousepad on AT-SPI")[0]
    frame = eye.frame(title)
    observed("real application", (output(["dpkg-query", "-W", "mousepad"]).strip(),
                                  os.readlink(f"/proc/{app.pid}/exe"), title))
    apps = helper.ok("list", dict(kind="apps"))["items"]
    mine = [a for a in apps if a["key"].startswith("linux:org.xfce.mousepad:")]
    observed("helper app identity", mine)
    check(len(mine) == 1, "the helper verified Mousepad through its installed desktop entry")
    window = [w for w in helper.ok("list", dict(kind="windows", app=mine[0]["key"]))["items"]]
    check(len(window) == 1, "one Mousepad window")
    win = window[0]["key"]
    tree = helper.ok("tree", dict(win=win))
    roles = {}
    for node in tree["nodes"]:
        roles[node["role"]] = roles.get(node["role"], 0) + 1
    observed("element tree read from Mousepad", (len(tree["nodes"]), roles))
    texts = [n for n in tree["nodes"] if n["role"] == "text" and "set" in n["actions"]]
    check(len(tree["nodes"]) > 10 and len(texts) == 1, "the tree holds the editable document")
    document = [n for n in eye.find(frame, "text") if eye.has(n, "EDITABLE")][0]
    check(eye.text(document) == "", "observer: the document is empty before")
    before = focus_before()
    seen, reply = helper.change("set", win, tree["gen"], texts[0]["ref"],
                                dict(text="written by numaru"))
    observed("helper set", reply.get("data") or reply.get("error"))
    check(reply["ok"] and reply["data"]["observed"] == "value"
          and reply["data"]["focusChanges"] == 0, "the helper reports the value, 0 focus changes")
    check(eye.text(document) == "written by numaru",
          "observer: Mousepad's document holds exactly the value, set once")
    focus_after(before)
    menus = helper.ok("menus", dict(win=win))
    observed("menu paths read from Mousepad", (len(menus["items"]),
                                               [i["path"] for i in menus["items"][:4]]))
    extra()


def x11_real_app():
    world, xeye, eye = x11()
    log = InputLog()
    world.app("--no-b")
    front = xeye.by_title(A)
    eye.frame(A)
    helper = world.helper()
    watch = []

    def before():
        xeye.activate(front)
        watch.append(FocusWatch())
        state = (xeye.active(), xeye.focus(), xeye.pointer()[:2])
        observed("before: active window, focus owner, pointer", (hex(state[0]), hex(state[1]),
                                                                 state[2]))
        watch.append(log.mark())
        return state

    def after(state):
        now = (xeye.active(), xeye.focus(), xeye.pointer()[:2])
        observed("after: active window, focus owner, pointer", (hex(now[0]), hex(now[1]),
                                                                now[2]))
        check(now == state and watch[0].changes() == 0,
              "X server: the active window, focus owner and pointer did not change (0 changes)")
        check(log.since(watch[1]) == [], "X server input record: 0 synthetic input events")

    real_app(world, eye, helper, before, after, lambda: None)
    helper.close()


def wl_real_app():
    world, sway, eye = wayland()
    world.app("--no-b")
    sway.window(A)
    helper = world.helper()
    watch = []

    def before():
        sway.focus(A)
        state = sway.focused()
        observed("compositor focus before", state)
        watch.append(sway.watch())
        return state

    def after(state):
        events = watch[0]()
        observed("compositor focus after, focus events", (sway.focused(), len(events)))
        check(sway.focused() == state and events == [], "compositor: 0 focus changes")

    real_app(world, eye, helper, before, after, lambda: None)
    helper.close()


def run_prepare():
    """The user-typed `nmr screen prepare`: the real command module under Node."""
    script = ("import(process.argv[1] + '/src/screen/cli.ts')"
              ".then((m) => m.main(['prepare'], process.argv[2]))"
              ".catch((e) => { console.error(e.message); process.exit(1); })")
    return subprocess.run(["node", "-e", script, REPO, "/tmp/numaru-prepare-root"],
                          capture_output=True, text=True, timeout=30)


def tool_call(tool, action, **args):
    return tool.run(dict(action=action, args=args))


def x11_tool():
    """Not a checklist item: the whole `screen` tool (TypeScript) on the real helper, X11."""
    world, xeye, eye = x11(compositor=True)
    log = InputLog()
    _proc, frame_a, _frame_b = test_windows(world, eye, "--b", "900,80")
    xid_b = xeye.by_title(B)
    xeye.activate(xid_b)
    tool = Tool(world)
    status = tool_call(tool, "status")
    observed("tool status", status["text"][:260])
    check(not status["isError"] and '"lock":"unlocked"' in status["text"], "status is clear")
    win = tool.window(A)

    def tree():
        return json.loads(tool_call(tool, "tree", win=win)["text"])

    def node(snapshot, role, name):
        return [n for n in snapshot["nodes"] if n["role"] == role and n["name"] == name][0]

    snap = tree()
    done = tool_call(tool, "press", win=win, gen=snap["gen"],
                     ref=node(snap, "push button", "Bump")["ref"], params={})
    observed("tool press", done)
    check(not done["isError"] and eye.status(frame_a) == "count 1",
          "observer: the tool's press arrived once")
    snap = tree()
    done = tool_call(tool, "set", win=win, gen=snap["gen"], ref=node(snap, "text", "Field")["ref"],
                     params=dict(text="from the tool"))
    observed("tool set", done)
    check(not done["isError"] and eye.text(eye.one(frame_a, "text", "Field")) == "from the tool",
          "observer: the tool's value arrived")

    shot = tool_call(tool, "capture", target=dict(kind="window", key=win))
    check(not shot["isError"], "the tool took a window picture: " + shot["text"][:120])
    data = json.loads(shot["text"])
    info = os.stat(data["path"])
    with open(data["path"], "rb") as handle:
        magic = handle.read(8)
    observed("shared picture file", (data["path"].split("/screen/")[1], oct(info.st_mode & 0o777),
                                     data["width"], data["height"]))
    check(info.st_mode & 0o777 == 0o600 and magic == b"\x89PNG\r\n\x1a\n",
          "the picture the model may read is a private PNG file")
    snap = tree()
    target = node(snap, "push button", "Target")
    region, box = data["regions"][0], target["bounds"]
    point = dict(frame=data["frame"],
                 x=round((box["x"] + box["w"] / 2 - region["logical"]["x"]) * region["sx"]),
                 y=round((box["y"] + box["h"] / 2 - region["logical"]["y"]) * region["sy"]))
    found = tool_call(tool, "locate", win=win, gen=snap["gen"], point=point)
    observed("tool locate", found)
    check(not found["isError"] and json.loads(found["text"])["ref"] == target["ref"],
          "the picture position is the button Target")
    mark = log.mark()
    done = tool_call(tool, "click", win=win, gen=snap["gen"], ref=target["ref"],
                     route="foreground", params=dict(point=point))
    observed("tool click", done)
    check(not done["isError"] and eye.status(frame_a) == "target hit"
          and len(log.since(mark, "button-press")) == 1,
          "observer: one real button press reached the button")
    until(lambda: xeye.active() == xid_b, 2, "the earlier window to be active again")
    say("ok   observer: the earlier window is active again")

    snap = tree()
    mark = log.mark()
    done = tool_call(tool, "type", win=win, gen=snap["gen"], ref=node(snap, "text", "Field")["ref"],
                     route="foreground", params=dict(text="Ok!"))
    observed("tool type", done)
    typed = eye.text(eye.one(frame_a, "text", "Field"))
    observed("field after typing; key presses recorded", (typed, len(log.since(mark, "key-press"))))
    check(not done["isError"] and "Ok!" in typed, "observer: the typed characters arrived")
    menus = json.loads(tool_call(tool, "menus", win=win)["text"])
    item = [i for i in menus["items"] if i["path"] == ["File", "Mark"]][0]
    done = tool_call(tool, "menu", win=win, gen=menus["gen"], ref=item["ref"],
                     params=dict(path=["File", "Mark"]))
    observed("tool menu", done)
    check(not done["isError"] and eye.status(frame_a) == "menu Mark",
          "observer: the menu item ran")
    observed("questions the tool put to the user", tool.asked())
    check(xeye.held() == (0, 0), "observer: no key or button is left down")
    tool.close()


def wl_tool():
    """Not a checklist item: the whole `screen` tool (TypeScript) on the real helper, Wayland."""
    world, sway, eye = wayland()
    _proc, frame_a, _frame_b = test_windows(world, eye)
    sway.window(A)
    sway.focus(B)
    before = sway.focused()
    monitor = BusLog(world, "session")
    tool = Tool(world)
    status = tool_call(tool, "status")
    observed("tool status on Wayland", status["text"][:330])
    check(status["isError"] and "PermissionDenied" in status["text"]
          and "nmr screen prepare" in status["text"] and "System Settings" not in status["text"],
          "status explains what Wayland lacks and names the prepare command")
    win = tool.window(A)
    snap = json.loads(tool_call(tool, "tree", win=win)["text"])
    bump = [n for n in snap["nodes"] if n["name"] == "Bump"][0]
    done = tool_call(tool, "press", win=win, gen=snap["gen"], ref=bump["ref"], params={})
    observed("tool press", done)
    check(not done["isError"] and eye.status(frame_a) == "count 1",
          "observer: the tool's press arrived once")
    for what, call in (
            ("window picture", dict(action="capture", args=dict(target=dict(kind="window",
                                                                            key=win)))),
            ("typing", dict(action="type", args=dict(win=win, gen=snap["gen"], ref=bump["ref"],
                                                     route="foreground",
                                                     params=dict(text="ab"))))):
        refused = tool.run(call)
        observed(f"tool {what}", refused["text"][:200])
        check(refused["isError"], f"{what} is refused through the tool")
    check(monitor.calls("org.freedesktop.portal") == [] and sway.focused() == before,
          "0 portal calls on the session bus and the compositor's focus did not move")
    tool.close()


# ---- the TypeScript tool, driven for real --------------------------------------------------
class Tool:
    """Runs numaru's real `screen` runtime (TypeScript, under Node) against the real helper."""

    def __init__(self, world):
        node = output(["node", "--version"]).strip()
        if not node:
            raise NotVerified("Node is not installed in the container")
        self.proc = subprocess.Popen(["node", TESTS + "/tool.mjs", "/opt/numaru/repo"],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=open(LOGS + "/tool.log", "ab"))
        world.procs.append(self.proc)
        self.count = 0
        ready = json.loads(self.proc.stdout.readline())
        say(f"NOTE the tool runs src/screen/runtime.ts under Node {node}; it started "
            f"{ready['launcher']}")

    def send(self, message):
        self.proc.stdin.write(json.dumps(message).encode() + b"\n")
        self.proc.stdin.flush()

    def start(self, call):
        self.count += 1
        self.send(dict(id=self.count, call=call))
        return self.count

    def result(self, ident, seconds=15):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            line = self.proc.stdout.readline()
            if not line:
                break
            message = json.loads(line)
            if message.get("id") == ident:
                return message
        raise Failed("the tool did not answer")

    def run(self, call):
        return self.result(self.start(call))

    def window(self, title):
        """The key of a window as this tool's own helper process names it."""
        apps = json.loads(self.run(dict(action="list", args=dict(kind="apps")))["text"])
        for app in apps["items"]:
            listed = self.run(dict(action="list", args=dict(kind="windows", app=app["key"])))
            for item in json.loads(listed["text"])["items"]:
                if item["name"] == title:
                    return item["key"]
        raise Failed(f"the tool does not list a window titled {title!r}")

    def asked(self):
        self.count += 1
        self.send(dict(id=self.count, asked=True))
        return self.result(self.count)["asked"]

    def close(self):
        try:
            self.send(dict(close=True))
            self.proc.wait(5)
        except (OSError, subprocess.TimeoutExpired):
            self.proc.kill()


def conformance():
    """The TypeScript side's own protocol check (test/screen/conformance.mjs) on the real helper."""
    world, xeye, eye = x11()
    done = subprocess.run(["node", REPO + "/test/screen/conformance.mjs", "linux",
                           "/usr/bin/python3", "-I", "-B", HELPER], capture_output=True,
                          text=True, timeout=60)
    observed("conformance.mjs", (done.returncode, done.stdout.strip(),
                                 done.stderr.strip()[-400:]))
    check(done.returncode == 0 and "PASS protocol conformance linux" in done.stdout,
          "the helper passes the protocol conformance check of the TypeScript side")


SCENARIOS = {
    ("x11", "x11-regressions"): x11_regressions,
    ("x11", "conformance"): conformance, ("x11", "x11-tool"): x11_tool,
    ("wayland", "wl-tool"): wl_tool,
    ("x11", "x11-probe"): x11_probe, ("x11", "x11-owner"): x11_owner,
    ("x11", "x11-background"): x11_background, ("x11", "x11-menu"): x11_menu,
    ("x11", "x11-type"): x11_type, ("x11", "x11-images"): x11_images,
    ("x11", "x11-frame"): x11_frame, ("x11", "x11-pointer"): x11_pointer,
    ("x11", "x11-stop"): x11_stop, ("x11", "x11-lock"): x11_lock,
    ("x11", "x11-remote"): x11_remote, ("x11", "x11-real-app"): x11_real_app,
    ("wayland", "wl-select"): wl_select, ("wayland", "wl-tree"): wl_tree,
    ("wayland", "wl-background"): wl_background, ("wayland", "wl-menu-scroll"): wl_menu_scroll,
    ("wayland", "wl-window-deny"): wl_window_deny, ("wayland", "wl-portal-deny"): wl_portal_deny,
    ("wayland", "wl-lock"): wl_lock, ("wayland", "wl-stop"): wl_stop,
    ("wayland", "wl-stream"): wl_stream, ("wayland", "wl-input-release"): wl_input_release,
    ("wayland", "wl-real-app"): wl_real_app,
}


def main():
    # A scenario that hangs prints where, instead of dying silently at the time limit.
    faulthandler.dump_traceback_later(100, exit=True, file=sys.stdout)
    key = tuple(sys.argv[1:3])
    if key not in SCENARIOS:
        say(f"unknown scenario {' '.join(sys.argv[1:])}; known: "
            + ", ".join(f"{p} {n}" for p, n in sorted(SCENARIOS)))
        return 2
    say(f"SCENARIO {key[0]} {key[1]}")
    try:
        SCENARIOS[key]()
        say(f"PASS {key[1]}")
        return 0
    except NotVerified as reason:
        say(f"NOT-VERIFIED: {reason}")
        return 77
    except Failed as reason:
        say(f"FAIL {key[1]}: {reason}")
        return 1
    except Exception:
        say(f"FAIL {key[1]}: unexpected error\n{traceback.format_exc()}")
        return 1
    finally:
        for world in worlds:
            world.cleanup()


if __name__ == "__main__":
    sys.exit(main())
