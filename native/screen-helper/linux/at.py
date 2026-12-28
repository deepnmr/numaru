"""AT-SPI: verified applications, their windows, element snapshots and element actions.

Every call here runs on the worker thread. libatspi serves names, roles, states and children
from its cache only while its own main loop runs, which this helper never starts, so every
read asks the application. Only the interface list is cached; a snapshot clears it first.
"""
import hashlib
import secrets
import time
from collections import deque

from identity import Identities, started
from protocol import Refusal, require
from session import Atspi, GLib

if Atspi:
    R, S = Atspi.Role, Atspi.StateType
    TOP = {R.FRAME, R.DIALOG, R.ALERT, R.FILE_CHOOSER, R.COLOR_CHOOSER, R.FONT_CHOOSER}
    CLOSED = {R.PASSWORD_TEXT, R.TERMINAL}
    TOGGLES = {R.CHECK_BOX, R.TOGGLE_BUTTON, R.RADIO_BUTTON, R.CHECK_MENU_ITEM,
               R.RADIO_MENU_ITEM}
    PRESSES = {R.PUSH_BUTTON, R.LINK}
    MENU_LEAVES = {R.MENU_ITEM, R.CHECK_MENU_ITEM, R.RADIO_MENU_ITEM}
    TEXTS = {R.TEXT, R.ENTRY, R.PARAGRAPH, R.DOCUMENT_TEXT, R.SPIN_BUTTON}
    VALUES = {R.SLIDER, R.SCROLL_BAR, R.PROGRESS_BAR, R.SPIN_BUTTON, R.LEVEL_BAR}
    STATES = {S.ENABLED: "enabled", S.FOCUSABLE: "focusable", S.FOCUSED: "focused",
              S.SELECTED: "selected", S.SELECTABLE: "selectable", S.CHECKED: "checked",
              S.PRESSED: "pressed", S.EXPANDED: "expanded", S.EDITABLE: "editable",
              S.ACTIVE: "active", S.SHOWING: "showing", S.VISIBLE: "visible",
              S.VERTICAL: "vertical", S.HORIZONTAL: "horizontal", S.MULTI_LINE: "multi-line",
              S.IS_DEFAULT: "default", S.MODAL: "modal", S.READ_ONLY: "read-only",
              S.BUSY: "busy"}
    # States that say something happened in the window. Focus and hover states are left out
    # so that a mere focus move is never taken for the effect of an action.
    EFFECTS = (S.CHECKED, S.SELECTED, S.EXPANDED, S.ENABLED, S.SHOWING, S.PRESSED)

PRESS_NAMES = ("click", "press", "activate")
TOGGLE_NAMES = ("toggle", "click")
TEXT_LIMIT = 2048
NODE_LIMIT = 500


class Window:
    def __init__(self, key, name, app, frame, xid=None, bounds=None):
        self.key, self.name, self.app, self.frame = key, name, app, frame
        self.xid, self.bounds = xid, bounds


class Generation:
    def __init__(self, window, menus=False):
        self.id = secrets.token_hex(8)
        self.window = window
        self.menus = menus
        self.nodes = []
        self.meta = []
        self.paths = {}

    def ref(self, index):
        return f"{self.id}:{index}"


class Walk:
    """Charge attempted indices, including missing children, across one traversal."""
    def __init__(self, count=NODE_LIMIT, deadline=float("inf")):
        self.left = count
        self.end = min(deadline, time.monotonic() + 2)

    def check(self):
        require(time.monotonic() < self.end, "Timeout")

    def children(self, node):
        self.check()
        count = node.get_child_count()
        require(count >= 0, "IncompleteTree")
        for index in range(count):
            self.check()
            require(self.left > 0, "IncompleteTree")
            self.left -= 1
            child = node.get_child_at_index(index)
            require(child is not None, "IncompleteTree")
            yield child


def has(node, state):
    return node.get_state_set().contains(state)


def clip(text, limit=TEXT_LIMIT):
    """Cuts a text to the protocol's limit, which counts UTF-16 units."""
    text = text or ""
    if len(text) * 2 <= limit:
        return text
    raw = text.encode("utf-16-le")[:limit * 2]
    return raw.decode("utf-16-le", "ignore")


def text_of(node, limit=TEXT_LIMIT):
    return Atspi.Text.get_text(node, 0, limit) or ""


class Access:
    def __init__(self, session):
        self.session = session
        # Window keys are only good inside this helper process.
        self.nonce = secrets.token_hex(4)
        self.identities = Identities()
        self.keys = {}
        self.generations = {}
        self.window_events = 0
        self.listener = None

    # ---- events --------------------------------------------------------------------------
    def listen(self):
        if self.listener is None:
            self.listener = Atspi.EventListener.new(self.on_event)
            for kind in ("window:activate", "window:deactivate"):
                self.listener.register(kind)

    def on_event(self, _event):
        self.window_events += 1

    def pump(self, seconds=0.0):
        """Delivers pending accessibility events; returns how many window switches came."""
        context = GLib.MainContext.default()
        end = time.monotonic() + seconds
        for _ in range(256):
            if not context.iteration(False):
                if not seconds:
                    break
                time.sleep(.005)
            if seconds and time.monotonic() >= end:
                break
        else:
            raise Refusal("Busy", "Accessibility events did not settle.")
        count, self.window_events = self.window_events, 0
        return count

    # ---- applications and windows --------------------------------------------------------
    def scan(self):
        """(windows of verified applications, verified applications, something was left out)."""
        self.session.access()
        self.listen()
        self.identities.refresh()
        x = self.session.x
        windows, apps, partial = [], {}, False
        shown = {}
        if x:
            for xid in x.clients():
                area = x.rect(xid)
                if area:
                    shown[xid] = (x.pid(xid), x.title(xid), area)
        known, self.keys = self.keys, {}
        desktop = Atspi.get_desktop(0)
        walk = Walk()
        try:
            applications = list(walk.children(desktop))
        except Refusal:
            return [], [], True
        for app in applications:
            try:
                pid = app.get_process_id()
                who = self.identities.of(pid)
                frames = []
                for node in walk.children(app):
                    try:
                        if node.get_role() in TOP and has(node, S.SHOWING):
                            box = Atspi.Component.get_extents(node, Atspi.CoordType.SCREEN) if x else None
                            frames.append((node, node.get_name() or "", box))
                    except GLib.Error:
                        partial = True
            except Refusal as error:
                partial |= error.code != "PolicyBlocked"
                continue
            except GLib.Error:
                partial = True
                continue
            apps[who["key"]] = who
            for frame, name, box in frames:
                if not x:
                    key = self.keys[frame] = known.get(frame) or "wl:" + secrets.token_hex(8)
                    windows.append(Window(key, name, who, frame))
                    continue
                fits = [xid for xid, (owner, title, area) in shown.items()
                        if owner == pid and title == name
                        and box.x <= area["x"] and box.y <= area["y"]
                        and area["x"] + area["w"] <= box.x + box.width
                        and area["y"] + area["h"] <= box.y + box.height]
                if len(fits) != 1:
                    partial = True
                    continue
                xid = fits[0]
                key = f"x11:{xid:x}-{who['started']:x}-{self.nonce}"
                windows.append(Window(key, name, who, frame, xid, shown[xid][2]))
        taken = [window.xid for window in windows if window.xid]
        if len(taken) != len(set(taken)):
            # Two accessible frames claim one X window: neither is trusted.
            windows = [window for window in windows if taken.count(window.xid) == 1]
            partial = True
        return windows, list(apps.values()), partial

    def window(self, key):
        windows, _apps, _partial = self.scan()
        found = [window for window in windows if window.key == key]
        require(len(found) == 1, "StaleRef", "The window is gone or its owner is not verified.")
        return found[0]

    # ---- snapshots -----------------------------------------------------------------------
    def describe(self, node, with_bounds):
        role = node.get_role()
        if role in CLOSED:
            return None
        states = node.get_state_set()
        interfaces = set(node.get_interfaces())
        info = dict(role=clip(node.get_role_name(), 256) or "unknown", name=clip(node.get_name()),
                    states=[label for state, label in STATES.items() if states.contains(state)])
        if "Text" in interfaces and role in TEXTS:
            info["value"] = clip(text_of(node))
        elif "Value" in interfaces and role in VALUES:
            info["value"] = repr(float(Atspi.Value.get_current_value(node)))
        if with_bounds and "Component" in interfaces and states.contains(S.SHOWING):
            box = Atspi.Component.get_extents(node, Atspi.CoordType.SCREEN)
            if box.width > 0 and box.height > 0:
                info["bounds"] = dict(x=box.x, y=box.y, w=box.width, h=box.height)
        actions = []
        if "Action" in interfaces:
            if role in TOGGLES:
                actions.append("toggle")
            elif role in PRESSES:
                actions.append("press")
        if "EditableText" in interfaces and states.contains(S.EDITABLE):
            actions.append("set")
        if role in (R.SCROLL_BAR, R.SCROLL_PANE):
            actions.append("scroll")
        info["actions"] = actions
        return info

    def snapshot(self, window, limit, deadline):
        generation = Generation(window)
        walk = Walk(limit - 1, deadline)
        window.frame.clear_cache()
        nodes, focused, truncated = [], None, False
        queue = deque([(window.frame, None)])
        active = has(window.frame, S.ACTIVE)
        while queue:
            node, parent = queue.popleft()
            try:
                walk.check()
            except Refusal:
                truncated = True
                break
            try:
                info = self.describe(node, self.session.x is not None)
                if info is None:
                    continue
            except GLib.Error:
                truncated = True
                continue
            ref = generation.ref(len(generation.nodes))
            generation.nodes.append(node)
            generation.meta.append((info["role"], info["name"]))
            info["ref"] = ref
            if parent is not None:
                info["parent"] = parent
            if active and "focused" in info["states"]:
                focused = ref
            nodes.append(info)
            try:
                for child in walk.children(node):
                    queue.append((child, ref))
            except (Refusal, GLib.Error):
                truncated = True
        self.generations[window.key] = generation
        result = dict(gen=generation.id, nodes=nodes, truncated=truncated)
        if focused:
            result["focused"] = focused
        return result

    def menus(self, window, deadline):
        """Leaf items of the window's menu bars with their paths. Starts a new generation."""
        generation = Generation(window, menus=True)
        items = []
        budget = Walk(deadline=deadline)

        def walk(node, path, depth):
            require(depth <= 12, "IncompleteTree")
            for child in budget.children(node):
                role = child.get_role()
                name = child.get_name() or ""
                require(len(name.encode("utf-16-le")) <= 512, "IncompleteTree")
                if role in (R.MENU, *MENU_LEAVES) and not name:
                    # A separator or an unnamed entry: it cannot be named in a path.
                    continue
                if role in MENU_LEAVES:
                    ref = generation.ref(len(generation.nodes))
                    states = child.get_state_set()
                    enabled = states.contains(S.ENABLED) and states.contains(S.SENSITIVE)
                    generation.nodes.append(child)
                    generation.meta.append((child.get_role_name(), name))
                    generation.paths[ref] = (path + [name], enabled)
                    items.append(dict(ref=ref, path=path + [name], enabled=enabled))
                elif role == R.MENU:
                    walk(child, path + [name], depth + 1)
                elif role in (R.MENU_BAR, R.FILLER, R.PANEL, R.TOOL_BAR) or role in TOP:
                    walk(child, path, depth + 1)

        try:
            walk(window.frame, [], 0)
        except GLib.Error:
            raise Refusal("StaleRef") from None
        self.generations[window.key] = generation
        return dict(gen=generation.id, items=items)

    def resolve(self, win, gen, ref):
        """The live element of a reference, after checking window, generation and owner."""
        generation = self.generations.get(win)
        require(generation is not None and generation.id == gen and ref.startswith(gen + ":"),
                "StaleRef", "The reference is not from the latest snapshot of this window.")
        try:
            index = int(ref[len(gen) + 1:])
        except ValueError:
            raise Refusal("StaleRef") from None
        require(0 <= index < len(generation.nodes), "StaleRef")
        window = self.window(win)
        old = generation.window
        require(window.frame == old.frame and window.app["key"] == old.app["key"]
                and window.app["pid"] == old.app["pid"]
                and window.app["started"] == old.app["started"], "StaleRef",
                "The window was replaced since the snapshot.")
        node = generation.nodes[index]
        try:
            require(started(window.app["pid"]) == window.app["started"]
                    and (node.get_role_name(), node.get_name() or "") == generation.meta[index]
                    and node.get_role() not in CLOSED, "StaleRef",
                    "The element changed since the snapshot.")
        except (GLib.Error, OSError):
            raise Refusal("StaleRef") from None
        return window, generation, node, index

    # ---- observation ---------------------------------------------------------------------
    def digest(self, frame):
        """A fingerprint of what a window shows: roles, names, texts, values, checked states."""
        summary = hashlib.sha256()
        queue = deque([frame])
        walk = Walk(NODE_LIMIT - 1)
        while queue:
            node = queue.popleft()
            try:
                role = node.get_role()
                if role in CLOSED:
                    continue
                states = node.get_state_set()
                parts = [str(int(role)), node.get_name() or "",
                         "".join("1" if states.contains(state) else "0" for state in EFFECTS)]
                if role in TEXTS:
                    parts.append(text_of(node, 512))
                if role in VALUES:
                    parts.append(repr(Atspi.Value.get_current_value(node)))
                kids = list(walk.children(node))
            except GLib.Error:
                summary.update(b"?")
                continue
            parts.append(str(len(kids)))
            summary.update("\x1f".join(parts).encode("utf-8", "replace") + b"\x1e")
            queue.extend(kids)
        return summary.hexdigest()

    def hit(self, frame, x, y):
        """Descend through layout-only containers too. An incomplete hit is not safe."""
        budget = Walk()

        def descend(current, depth):
            require(depth < 40, "PolicyBlocked")
            chosen = None
            for child in budget.children(current):
                visible = has(child, S.SHOWING) and "Component" in child.get_interfaces()
                if visible:
                    box = Atspi.Component.get_extents(child, Atspi.CoordType.SCREEN)
                    if not (box.x <= x < box.x + box.width and box.y <= y < box.y + box.height):
                        continue
                require(child.get_role() not in CLOSED, "PolicyBlocked")
                nested = descend(child, depth + 1)
                if visible or nested is not None:
                    chosen = nested or child
            return chosen

        return descend(frame, 0) or frame

    def action_index(self, node, wanted):
        """Index of the first action whose name is one of the verified names."""
        count = Atspi.Action.get_n_actions(node)
        require(0 <= count <= 64, "Unsupported")
        for index in range(count):
            if (Atspi.Action.get_action_name(node, index) or "").lower() in wanted:
                return index
        raise Refusal("Unsupported", "The element offers no verified action.")

    def scroll_bar(self, node, vertical):
        """The scroll bar of the nearest scrolling area around an element."""
        wanted = S.VERTICAL if vertical else S.HORIZONTAL
        current = node
        for _ in range(12):
            if current is None:
                break
            role = current.get_role()
            if role == R.SCROLL_BAR and has(current, wanted):
                return current
            if role == R.SCROLL_PANE:
                bars = [child for child in Walk().children(current)
                        if child.get_role() == R.SCROLL_BAR and has(child, wanted)]
                require(len(bars) == 1, "Unsupported",
                        "The scrolling area has no accessible scroll bar for that direction.")
                return bars[0]
            current = current.get_parent()
        raise Refusal("Unsupported", "The element is not inside an accessible scrolling area.")
