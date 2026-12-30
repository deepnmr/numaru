"""Requests on the screen: lists, snapshots, pictures, and changes in two steps.

`inspect` checks a wanted change on the live screen without touching it and hands out a
ticket; `commit` checks everything again, performs the change once and reports only what it
then observed. Nothing is retried and no other way of delivery is tried.
"""
import base64
import math
import re
import secrets
import unicodedata
import struct
import time
import zlib

import at
from protocol import Refusal, require
from session import PORTAL

FOREGROUND = {"raise", "focus", "type", "chord", "click", "drag"}
KEYS = {"enter": 0xFF0D, "return": 0xFF0D, "backspace": 0xFF08, "tab": 0xFF09,
        "left": 0xFF51, "up": 0xFF52, "right": 0xFF53, "down": 0xFF54, "space": 0x20,
        "escape": 0xFF1B}
SHIFT, CONTROL = 0xFFE1, 0xFFE3
PNG_LIMIT = 4 * 1024 * 1024
FRAME_SECONDS = 10
CONFIRM_SECONDS = .5
# Additional native checks; shared policy remains authoritative and may require more.
CONSEQUENCE = re.compile(
    r"buy|purchase|sell|pay|transfer|send|submit|post|publish|delete|remove|erase|empty|trash|"
    r"save|overwrite|allow|install|order|checkout|share|reply|confirm|authorize|approve|discard|"
    r"구매|구입|판매|지불|결제|송금|이체|전송|보내|게시|삭제|제거|지우|비우|저장|덮어쓰|확인|승인|설치|공유|허용|주문|답장"
)


def needs_confirmation(action, name, path, text):
    if action == "chord" or any(unicodedata.category(ch) in {"Cc", "Zl", "Zp"} for ch in text):
        return True
    label = unicodedata.normalize("NFKC", " ".join([name, *path])).casefold()
    compact = "".join(ch for ch in label if not ch.isspace() and unicodedata.category(ch) != "Cf")
    return (bool(CONSEQUENCE.search(compact)) or name.strip().casefold() in {"ok", "yes", "예", "네"}
            or (action in {"press", "toggle", "menu", "click", "drag"}
                and not any(ch.isalnum() for ch in name)))


NO_GLOBAL = "Wayland gives no global positions. Use element references."
NO_RAISE = "A Wayland compositor decides which window is active. It cannot be forced."
NO_WINDOW_PICTURE = ("Wayland has no picture of a single window. The whole screen is never "
                     "used instead.")


def png(width, height, rgb):
    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    row = width * 3
    raw = b"".join(b"\0" + rgb[start:start + row] for start in range(0, row * height, row))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2,
                                                              0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b""))


def shrink(width, height, rgb, step):
    """Keeps every `step`-th pixel in both directions."""
    if step == 1:
        return width, height, rgb
    rows = []
    row = width * 3
    for top in range(0, height, step):
        line = rgb[top * row:(top + 1) * row]
        small = bytearray(len(line[0::3 * step]) * 3)
        small[0::3], small[1::3], small[2::3] = (line[0::3 * step], line[1::3 * step],
                                                 line[2::3 * step])
        rows.append(bytes(small))
    return len(rows[0]) // 3, len(rows), b"".join(rows)


class Plan:
    """One checked change: how to send it, what proves it, and how to see the proof."""

    def __init__(self, window, node, proof):
        self.window, self.node, self.proof = window, node, proof
        self.role = self.name = ""
        self.previous = None
        self.risk = []
        self.path = None
        self.same = lambda: False
        self.ready = lambda: None
        self.before = lambda: None
        self.send = lambda: None
        self.check = lambda base: False
        self.keep_front = False

    def binding(self):
        return (self.window.app["key"], self.window.name, self.node, self.role, self.name,
                self.path, self.risk, self.proof, self.previous)


class Control:
    def __init__(self, session, stop):
        self.session = session
        self.stop = stop
        self.at = at.Access(session)
        self.tickets = {}
        self.frames = {}
        self.epoch = 1
        self.deadline = 0.0

    # ---- shared checks -------------------------------------------------------------------
    def alive(self):
        require(not self.stop.is_set(), "Stopped")
        require(time.monotonic() < self.deadline, "Timeout")

    def run(self, op, args, deadline):
        self.deadline = deadline
        self.session.check()
        try:
            return getattr(self, "op_" + op)(args)
        except at.GLib.Error:
            raise Refusal("AccessibilityFailed",
                          "The application did not answer over the accessibility bus.") from None

    def permit(self, permit, need):
        require(permit["epoch"] == self.epoch and need in permit["approved"],
                "ConsentRequired", f"This call was not approved for: {need}.")

    # ---- lists ---------------------------------------------------------------------------
    def outputs(self):
        """RandR outputs that do not overlap another one, and whether some were left out."""
        found = self.session.x.outputs()

        def crosses(a, b):
            return (a["x"] < b["x"] + b["w"] and b["x"] < a["x"] + a["w"]
                    and a["y"] < b["y"] + b["h"] and b["y"] < a["y"] + a["h"])

        clear = [one for one in found
                 if not any(other is not one and crosses(one, other) for other in found)]
        return clear, len(clear) != len(found)

    def op_list(self, args):
        kind = args["kind"]
        if kind == "displays":
            require(self.session.x, "PortalUnavailable", PORTAL)
            found, partial = self.outputs()
            items = [dict(key="output:" + one["name"], name=one["name"], scale=1,
                          bounds=dict(x=one["x"], y=one["y"], w=one["w"], h=one["h"]))
                     for one in found]
            return dict(items=items, partial=partial)
        windows, apps, partial = self.at.scan()
        if kind == "apps":
            items = [dict(key=app["key"], name=at.clip(app["name"], 256)) for app in apps]
        else:
            items = []
            for window in windows:
                if "app" in args and window.app["key"] != args["app"]:
                    continue
                item = dict(key=window.key, name=at.clip(window.name), app=window.app["key"])
                if window.bounds:
                    item["bounds"] = window.bounds
                    item["scale"] = 1
                items.append(item)
        return dict(items=items[:at.NODE_LIMIT], partial=partial or len(items) > at.NODE_LIMIT)

    def op_tree(self, args):
        window = self.at.window(args["win"])
        return self.at.snapshot(window, args.get("maxNodes", at.NODE_LIMIT), self.deadline)

    def op_menus(self, args):
        return self.at.menus(self.at.window(args["win"]), self.deadline)

    # ---- pictures ------------------------------------------------------------------------
    def geometry(self, target):
        """What must stay the same for a picture of this target to remain usable."""
        x = self.session.x
        layout = tuple(sorted((o["name"], o["x"], o["y"], o["w"], o["h"]) for o in x.outputs()))
        if target["kind"] == "display":
            return layout
        try:
            xid = int(target["key"][4:].split("-")[0], 16)
        except ValueError:
            raise Refusal("StaleFrame") from None
        area = x.rect(xid)
        require(area, "StaleFrame")
        return layout + ((area["x"], area["y"], area["w"], area["h"]),)

    def op_capture(self, args):
        self.permit(args["permit"], "capture")
        target = args["target"]
        x = self.session.x
        if not x:
            raise Refusal("Unsupported" if target["kind"] == "window" else "PortalUnavailable",
                          NO_WINDOW_PICTURE if target["kind"] == "window" else PORTAL)
        geometry = self.geometry(target)
        if target["kind"] == "display":
            found, _partial = self.outputs()
            match = [one for one in found if "output:" + one["name"] == target["key"]]
            require(len(match) == 1, "StaleRef", "No such display.")
            area = match[0]
            width, height, rgb = x.image(x.root, area["x"], area["y"], area["w"], area["h"])
        else:
            window = self.at.window(target["key"])
            area = window.bounds
            width, height, rgb = x.window_image(window.xid)
        left = top = 0
        crop = args.get("crop")
        if crop:
            require(crop["x"] + crop["w"] <= width and crop["y"] + crop["h"] <= height,
                    "StaleFrame", "The crop lies outside the target.")
            row = width * 3
            rgb = b"".join(rgb[(crop["y"] + line) * row + crop["x"] * 3:
                               (crop["y"] + line) * row + (crop["x"] + crop["w"]) * 3]
                           for line in range(crop["h"]))
            left, top, width, height = crop["x"], crop["y"], crop["w"], crop["h"]
        require(rgb != rgb[:3] * (len(rgb) // 3), "CaptureFailed",
                "The picture is blank. Nothing is returned.")
        step = max(1, math.ceil(max(width, height) / args["maxPx"]))
        while True:
            small_w, small_h, small = shrink(width, height, rgb, step)
            data = png(small_w, small_h, small)
            if len(data) <= PNG_LIMIT:
                break
            step += 1
            require(step <= 64, "CaptureFailed", "The picture does not fit the size limit.")
        frame = secrets.token_hex(8)
        regions = [dict(pixels=dict(x=0, y=0, w=small_w, h=small_h),
                        logical=dict(x=area["x"] + left, y=area["y"] + top, w=width, h=height),
                        sx=small_w / width, sy=small_h / height)]
        require(self.geometry(target) == geometry, "StaleFrame")
        for old in [key for key, value in self.frames.items() if value["target"] == target]:
            del self.frames[old]
        self.frames[frame] = dict(target=target, regions=regions, made=time.monotonic(),
                                  geometry=geometry)
        return dict(frame=frame, target=target, width=small_w, height=small_h, regions=regions,
                    usable=True, png64=base64.b64encode(data).decode())

    def to_root(self, point, window, need_top):
        """Root position of a picture position, refused when the picture no longer fits."""
        frame = self.frames.get(point["frame"])
        require(frame and time.monotonic() - frame["made"] <= FRAME_SECONDS, "StaleFrame",
                "The picture is older than 10 seconds or was replaced. Take a new one.")
        require(self.geometry(frame["target"]) == frame["geometry"], "StaleFrame",
                "The window or the displays changed after the picture.")
        if frame["target"]["kind"] == "window":
            require(frame["target"]["key"] == window.key, "StaleFrame",
                    "The picture shows another window.")
        for region in frame["regions"]:
            pixels, logical = region["pixels"], region["logical"]
            if pixels["x"] <= point["x"] < pixels["x"] + pixels["w"] \
                    and pixels["y"] <= point["y"] < pixels["y"] + pixels["h"]:
                x = math.floor(logical["x"] + (point["x"] - pixels["x"]) / region["sx"])
                y = math.floor(logical["y"] + (point["y"] - pixels["y"]) / region["sy"])
                break
        else:
            raise Refusal("StaleFrame", "The position is outside the picture.")
        area = self.session.x.rect(window.xid)
        require(area and area["x"] <= x < area["x"] + area["w"]
                and area["y"] <= y < area["y"] + area["h"], "OutsideWindow",
                "The position is not inside the target window.")
        if need_top:
            server = self.session.x
            require(server.window_at(x, y) == server.toplevel(window.xid), "Obscured",
                    "Another window covers that position.")
        return x, y

    def op_locate(self, args):
        require(self.session.x, "Unsupported", NO_GLOBAL)
        window, generation, _node, _index = self.at.resolve(args["win"], args["gen"],
                                                           args["gen"] + ":0")
        x, y = self.to_root(args["point"], window, False)
        found = self.at.hit(window.frame, x, y)
        for index, node in enumerate(generation.nodes):
            if node == found:
                return dict(ref=generation.ref(index))
        raise Refusal("StaleRef", "The element at that position is not in the snapshot.")

    # ---- changes: checking ---------------------------------------------------------------
    def plan(self, intent, committing=False):
        action, route, params = intent["action"], intent["route"], intent["params"]
        x = self.session.x
        pointed = action == "scroll" and "point" in params
        if not x:
            require(action != "raise", "Unsupported", NO_RAISE)
            require(action not in FOREGROUND and not pointed, "PortalUnavailable", PORTAL)
        window, generation, node, index = self.at.resolve(intent["win"], intent["gen"],
                                                          intent["ref"])
        if action in FOREGROUND or pointed:
            require(route == "foreground", "BackgroundUnavailable",
                    "This action needs the window in front. Ask for the foreground route.")
            require(x.test, "DependencyMissing",
                    "Foreground input needs libXtst and the XTEST extension.")
        else:
            require(route == "background", "Unsupported",
                    "This action is done in the background. Do not ask for the foreground.")
        S, R, A = at.S, at.R, at.Atspi
        role, states = node.get_role(), node.get_state_set()
        interfaces = set(node.get_interfaces())
        usable = states.contains(S.ENABLED) and states.contains(S.SENSITIVE)
        plan = Plan(window, node, "window-change")
        plan.role, plan.name = generation.meta[index]
        require(role not in at.CLOSED, "PolicyBlocked")
        plan.before = lambda: self.at.digest(window.frame)
        plan.check = lambda base: self.at.digest(window.frame) != base

        def editable():
            require("EditableText" in interfaces and "Text" in interfaces
                    and states.contains(S.EDITABLE) and usable, "Unsupported",
                    "The element is not an editable text.")

        def at_point(name):
            px, py = self.to_root(params[name], window, committing)
            return px, py

        def guard_input(keyboard=False):
            # Never count our own held modifiers/button as user intervention.
            self.alive()
            require(node.get_role() == role and role not in at.CLOSED, "PolicyBlocked")
            if keyboard:
                require(at.has(node, S.FOCUSED), "FocusChanged")
            require(x.focused_on(window.xid), "FocusChanged")
            require(x.idle_input(), "KeyHeld")
            self.alive()

        def take_focus():
            require(A.Component.grab_focus(node), "Unconfirmed",
                    "The element refused keyboard focus.")
            end = time.monotonic() + .3
            while not at.has(node, S.FOCUSED):
                require(time.monotonic() < end, "Unconfirmed",
                        "The element did not take keyboard focus. Nothing was typed.")
                time.sleep(.01)

        if action == "press":
            require(role in at.PRESSES and usable and "Action" in interfaces, "Unsupported",
                    "Only enabled buttons and links can be pressed.")
            which = self.at.action_index(node, at.PRESS_NAMES)
            plan.send = lambda: require(A.Action.do_action(node, which), "Unconfirmed",
                                        effect="unknown")
        elif action == "toggle":
            require(role in at.TOGGLES and usable and "Action" in interfaces, "Unsupported",
                    "Only enabled check boxes, switches and radio buttons can be toggled.")
            which = self.at.action_index(node, at.TOGGLE_NAMES)
            was = states.contains(S.CHECKED)
            plan.proof = "checked"
            plan.before = lambda: None
            plan.send = lambda: require(A.Action.do_action(node, which), "Unconfirmed",
                                        effect="unknown")
            plan.check = lambda base: at.has(node, S.CHECKED) != was
        elif action == "set":
            editable()
            wanted = params["text"]
            plan.proof = "value"
            plan.previous = at.text_of(node, at.TEXT_LIMIT + 1)
            plan.before = lambda: None
            plan.same = lambda: plan.previous == wanted

            def set_value():
                require(at.text_of(node, at.TEXT_LIMIT + 1) == plan.previous, "StaleRef")
                self.alive()
                require(A.EditableText.set_text_contents(node, wanted), "Unconfirmed",
                        effect="unknown")

            plan.send = set_value
            plan.check = lambda base: at.text_of(node, len(wanted) + 1) == wanted
        elif action == "menu":
            require(generation.menus and intent["ref"] in generation.paths, "StaleRef",
                    "Menu items come from the latest `menus` result.")
            path, enabled = generation.paths[intent["ref"]]
            require(path == params["path"], "StaleRef", "The path does not match the item.")
            twins = [1 for other, _on in generation.paths.values() if other == path]
            require(len(twins) == 1, "Ambiguous",
                    "More than one menu item has this path. Nothing was selected.")
            require(enabled and usable, "Unsupported", "The menu item is disabled.")
            which = self.at.action_index(node, ("click", "activate"))
            plan.path = path
            plan.send = lambda: require(A.Action.do_action(node, which), "Unconfirmed",
                                        effect="unknown")
        elif action == "scroll":
            dx, dy = params["dx"], params["dy"]
            require((dx == 0) != (dy == 0), "Unsupported",
                    "Scroll along exactly one direction per call.")
            delta = dy or dx
            bar = self.at.scroll_bar(node, dy != 0)
            plan.proof = "scroll"
            plan.before = lambda: A.Value.get_current_value(bar)
            plan.check = lambda base: (A.Value.get_current_value(bar) - base) * delta > 0
            if pointed:
                px, py = at_point("point")
                button = (5 if dy > 0 else 4) if dy else (7 if dx > 0 else 6)
                clicks = max(1, min(10, round(abs(delta) / 50)))

                def wheel():
                    guard_input()
                    x.move(px, py, self.stop)
                    for _ in range(clicks):
                        guard_input()
                        x.fake("button", button, True, self.stop)
                        x.fake("button", button, False, self.stop)

                plan.ready = lambda: at_point("point")
                plan.send = wheel
            else:
                low = A.Value.get_minimum_value(bar)
                high = A.Value.get_maximum_value(bar)
                now = A.Value.get_current_value(bar)
                goal = min(high, max(low, now + delta))
                require(goal != now, "AtLimit", "The view cannot scroll further that way.")
                plan.send = lambda: require(A.Value.set_current_value(bar, goal), "Unconfirmed",
                                            effect="unknown")
        elif action == "raise":
            require(index == 0, "Unsupported", "Raise takes the root reference of the window.")
            plan.proof = "active"
            plan.keep_front = True
            plan.before = lambda: None
            plan.check = lambda base: x.active() == window.xid
        elif action == "focus":
            require(states.contains(S.FOCUSABLE) and usable, "Unsupported",
                    "The element cannot take keyboard focus.")
            plan.proof = "focused"
            plan.keep_front = True
            plan.before = lambda: None
            plan.send = lambda: require(A.Component.grab_focus(node), "Unconfirmed",
                                        effect="unknown")
            plan.check = lambda base: at.has(node, S.FOCUSED)
        elif action == "type":
            editable()
            text = params["text"]
            require(states.contains(S.MULTI_LINE) or not set(text) & {"\n", "\r", "\t"},
                    "Unsupported", "Line breaks and tabs are typed only into multi-line text.")
            strokes = [x.key_for(self.keysym(char)) for char in text]
            shift = x.key_for(SHIFT)[0]
            plan.proof = "text"

            def expected():
                take_focus()
                require(not x.caps_lock(), "KeyHeld", "Caps Lock is on. Nothing was typed.")
                old = at.text_of(node, -1)
                start = end = A.Text.get_caret_offset(node)
                if A.Text.get_n_selections(node) > 0:
                    # Typing replaces a selection, e.g. the one an entry makes on focus.
                    chosen = A.Text.get_selection(node, 0)
                    start, end = chosen.start_offset, chosen.end_offset
                return old[:start] + text.replace("\r", "\n") + old[end:]

            def typing():
                for code, shifted in strokes:
                    guard_input(keyboard=True)
                    if shifted:
                        x.fake("key", shift, True, self.stop)
                        guard_input(keyboard=True)
                    x.fake("key", code, True, self.stop)
                    time.sleep(.001)
                    x.fake("key", code, False, self.stop)
                    if shifted:
                        x.fake("key", shift, False, self.stop)
                    time.sleep(.0005)

            plan.before = expected
            plan.send = typing
            plan.check = lambda base: at.text_of(node, -1) == base
        elif action == "chord":
            names = [key.lower() for key in params["keys"]]
            if names == ["control", "s"]:
                codes = [x.key_for(CONTROL)[0], x.key_for(ord("s"))[0]]
            else:
                require(names[-1] in KEYS and names[:-1] in ([], ["shift"]), "PolicyBlocked",
                        "This key combination is not allowed.")
                codes = [x.key_for(SHIFT)[0]] * (len(names) - 1) + [x.key_for(KEYS[names[-1]])[0]]
            require(index != 0 and states.contains(S.FOCUSABLE) and usable, "Unsupported",
                    "Keys are sent to a focusable element, not to the window as a whole.")

            def chord():
                take_focus()
                for code in codes:
                    guard_input(keyboard=True)
                    x.fake("key", code, True, self.stop)
                for code in reversed(codes):
                    x.fake("key", code, False, self.stop)

            plan.send = chord
        elif action == "click":
            def aim():
                px, py = at_point("point")
                require(self.at.hit(window.frame, px, py) == node, "TargetMismatch",
                        "The position is not on the referenced element.")
                return px, py

            aim()

            def click():
                px, py = aim()
                guard_input()
                x.move(px, py, self.stop)
                guard_input()
                x.fake("button", 1, True, self.stop)
                x.fake("button", 1, False, self.stop)

            plan.ready = aim
            plan.send = click
        elif action == "drag":
            # Main permits drops on the same reference only. Both endpoints must
            # continue to name that object, not merely another control in its window.
            plan.proof = "same-control-drop"
            plan.path = ["Drop on same control: " + at.clip(plan.name, 220)]

            def ends():
                start, end = at_point("from"), at_point("to")
                for point in (start, end):
                    require(self.at.hit(window.frame, *point) == node, "TargetMismatch")
                require((node.get_role_name(), node.get_name() or "") == (plan.role, plan.name),
                        "StaleRef")
                return start, end
            ends()

            def drag():
                (ax, ay), (bx, by) = ends()
                steps = max(2, math.ceil(math.hypot(bx - ax, by - ay) / 12))
                guard_input()
                x.move(ax, ay, self.stop)
                ends()
                guard_input()
                x.fake("button", 1, True, self.stop)
                for step in range(1, steps + 1):
                    time.sleep(.008)
                    guard_input()
                    if step == steps:
                        ends()
                    x.move(round(ax + (bx - ax) * step / steps),
                           round(ay + (by - ay) * step / steps), self.stop)
                ends()
                require(x.pointer()[:2] == (bx, by), "TargetMismatch")
                guard_input()
                x.fake("button", 1, False, self.stop)

            plan.ready = ends
            plan.send = drag
        if (states.contains(S.IS_DEFAULT)
                or needs_confirmation(action, plan.name, plan.path or [], params.get("text", ""))
                or (action == "set" and plan.previous and plan.previous != params["text"])):
            plan.risk = ["consequence"]
        return plan

    @staticmethod
    def keysym(char):
        if char in "\n\r":
            return KEYS["enter"]
        if char == "\t":
            return KEYS["tab"]
        code = ord(char)
        require(code >= 0x20 and code != 0x7F, "UnsupportedKey",
                "Control characters cannot be typed.")
        return code if code < 0x100 else 0x01000000 + code

    def op_inspect(self, args):
        intent = args["intent"]
        plan = self.plan(intent)
        ticket = secrets.token_hex(16)
        now = time.monotonic()
        for old in [key for key, value in self.tickets.items() if value["expires"] < now]:
            del self.tickets[old]
        require(len(self.tickets) < 16, "Busy", "Too many open tickets.")
        self.tickets[ticket] = dict(intent=intent, binding=plan.binding(), expires=now + 30)
        result = dict(ticket=ticket, app=plan.window.app["key"], win=intent["win"],
                      role=plan.role, name=plan.name, risk=plan.risk,
                      route=intent["route"], proof=plan.proof, expiresMs=30000)
        if plan.path:
            result["path"] = plan.path
        return result

    # ---- changes: doing ------------------------------------------------------------------
    def focus_state(self):
        """Front window and keyboard focus. The pointer is left out: the user may move it."""
        x = self.session.x
        if x:
            return x.active(), x.focus()
        windows, _apps, _partial = self.at.scan()
        return tuple(sorted(window.key for window in windows
                            if at.has(window.frame, at.S.ACTIVE)))

    def let_go(self):
        """Releases what is still held after an action; True when nothing remains down."""
        x = self.session.x
        if not x or not x.held:
            return True
        keys, buttons = x.release_all()
        return keys == 0 and buttons == 0

    def op_commit(self, args):
        ticket = self.tickets.pop(args["ticket"], None)
        permit = args["permit"]
        require(ticket and time.monotonic() < ticket["expires"]
                and permit["epoch"] == self.epoch, "ConsentRequired",
                "The ticket is unknown, used or expired.")
        intent = ticket["intent"]
        plan = self.plan(intent, committing=False)
        require(plan.binding() == ticket["binding"], "StaleRef",
                "The target changed since it was inspected.")
        front = intent["route"] == "foreground"
        if front:
            self.permit(permit, "front")
        if "consequence" in plan.risk:
            self.permit(permit, "consequence")
        self.deadline = min(self.deadline, time.monotonic() + permit["deadlineMs"] / 1000)
        with self.session.exclusive():
            try:
                self.session.check()
                return self.perform(intent, plan, front)
            finally:
                self.frames.clear()

    def perform(self, intent, plan, front):
        x = self.session.x
        window = plan.window
        result = dict(route=intent["route"], observed=plan.proof, focusChanges=0,
                      restored=True, released=True)
        self.alive()
        if plan.same():
            return result
        self.at.pump()
        if x:
            x.drain()
        start = self.focus_state()
        origin = None
        sent = False
        try:
            if front:
                require(x.idle_input(), "KeyHeld",
                        "A key or button is held down. Nothing was sent.")
                origin = (x.active(), x.pointer()[:2])
                if origin[0] != window.xid:
                    require(x.activate(window.xid, time.monotonic() + .5), "FocusDenied",
                            "The window manager did not bring the window forward.")
                require(x.active() == window.xid, "FocusChanged", "The window lost the front.")
                fresh = self.plan(intent, committing=True)
                require(fresh.binding() == plan.binding(), "StaleRef")
                plan = fresh
                plan.ready()
            self.alive()
            base = plan.before()
            self.alive()
            if front:
                require(x.focused_on(window.xid), "FocusChanged")
                require(x.idle_input(), "KeyHeld")
            sent = True
            plan.send()
            end = time.monotonic() + CONFIRM_SECONDS
            seen = False
            while not seen:
                try:
                    seen = plan.check(base)
                except at.GLib.Error:
                    seen = False
                if seen or time.monotonic() >= end:
                    break
                time.sleep(.02)
        except Refusal as error:
            error.released = self.let_go()
            if sent and error.effect == "none":
                # A stop in mid-action leaves a part done; anything else is not known.
                error.effect = "partial" if error.code == "Stopped" else "unknown"
            if origin and not plan.keep_front:
                self.undo(origin, window, error)
            raise
        except at.GLib.Error:
            released = self.let_go()
            failure = Refusal("AccessibilityFailed", "The application stopped answering.",
                              "unknown" if sent else "none")
            failure.released = released
            if origin and not plan.keep_front:
                self.undo(origin, window, failure)
            raise failure from None
        finally:
            result["released"] = self.let_go()
        if origin and not plan.keep_front:
            result["restored"] = not self.stop.is_set() and self.restore(origin, window)
        heard = self.at.pump(.05)
        moved = x.drain() if x else 0
        changes = heard + moved
        if front:
            # Changes of the active window as the X server announced them.
            result["focusChanges"] = max(moved, 1 if origin[0] != window.xid else 0)
        else:
            if changes == 0 and self.focus_state() != start:
                changes = 1
            result["focusChanges"] = changes
            if changes:
                failure = Refusal("FocusChanged", "The front window or the keyboard focus "
                                  "changed during a background action.", "unknown")
                failure.released = result["released"]
                raise failure
        if self.stop.is_set():
            failure = Refusal("Stopped", effect="partial")
            failure.released = result["released"]
            raise failure
        if not seen:
            failure = Refusal("Unconfirmed", "No change was observed within 500 ms. "
                              "Nothing is retried.", "unknown")
            failure.released = result["released"]
            raise failure
        return result

    def left(self, window):
        """Whether someone else took the front after this helper had brought `window` there."""
        x = self.session.x
        now = x.active()
        return now != window.xid and (not now or x.pid(now) != window.app["pid"])

    def undo(self, origin, window, failure):
        """Gives the front back after a failed input. `failure` says so when that did not work."""
        try:
            if self.stop.is_set() or self.left(window):
                return
            good = self.restore(origin, window)
        except Refusal:
            good = False
        if not good and not self.stop.is_set():
            failure.reason += " (RestoreFailed: the window that was in front did not come back)"

    def restore(self, origin, window):
        """Puts the earlier front window and pointer back unless someone else moved on."""
        x = self.session.x
        active, pointer = origin
        if self.left(window):
            # Their choice is left alone.
            return False
        if x.pointer()[:2] != pointer:
            x.move(pointer[0], pointer[1], self.stop)
        good = True
        if active and active != window.xid:
            good = x.activate(active, time.monotonic() + .5)
        x.sync()
        return good and x.pointer()[:2] == pointer
