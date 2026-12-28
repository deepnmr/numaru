"""X11 through ctypes: window ownership, geometry, RandR outputs, pictures and XTest input.

Two server connections are kept. The worker thread uses `dpy`; the control thread uses `ctl`
only to let go of keys and buttons, so a slow accessibility call can never delay a release.
"""
import ctypes as C
import os
import re
import socket
import threading
import time
import unicodedata

from protocol import Refusal, require

ulong = C.c_ulong
long_p = C.POINTER(C.c_long)
ulong_p = C.POINTER(ulong)
int_p = C.POINTER(C.c_int)
uint_p = C.POINTER(C.c_uint)
voidp = C.c_void_p

AUTH_HELP = ("The X server refused this login's authorization. Run from the local login "
             "session that owns the display. Access control is never changed for you.")


class Attributes(C.Structure):
    _fields_ = [("x", C.c_int), ("y", C.c_int), ("width", C.c_int), ("height", C.c_int),
                ("border_width", C.c_int), ("depth", C.c_int), ("visual", voidp), ("root", ulong),
                ("c_class", C.c_int), ("bit_gravity", C.c_int), ("win_gravity", C.c_int),
                ("backing_store", C.c_int), ("backing_planes", ulong), ("backing_pixel", ulong),
                ("save_under", C.c_int), ("colormap", ulong), ("map_installed", C.c_int),
                ("map_state", C.c_int), ("all_event_masks", C.c_long),
                ("your_event_mask", C.c_long), ("do_not_propagate_mask", C.c_long),
                ("override_redirect", C.c_int), ("screen", voidp)]


class ImageFuncs(C.Structure):
    _fields_ = [("create_image", voidp), ("destroy_image", C.CFUNCTYPE(C.c_int, voidp)),
                ("get_pixel", voidp), ("put_pixel", voidp), ("sub_image", voidp),
                ("add_pixel", voidp)]


class Image(C.Structure):
    _fields_ = [("width", C.c_int), ("height", C.c_int), ("xoffset", C.c_int),
                ("format", C.c_int), ("data", voidp), ("byte_order", C.c_int),
                ("bitmap_unit", C.c_int), ("bitmap_bit_order", C.c_int),
                ("bitmap_pad", C.c_int), ("depth", C.c_int), ("bytes_per_line", C.c_int),
                ("bits_per_pixel", C.c_int), ("red_mask", ulong), ("green_mask", ulong),
                ("blue_mask", ulong), ("obdata", voidp), ("f", ImageFuncs)]


class ClientMessage(C.Structure):
    _fields_ = [("type", C.c_int), ("serial", ulong), ("send_event", C.c_int),
                ("display", voidp), ("window", ulong), ("message_type", ulong),
                ("format", C.c_int), ("data", C.c_long * 5)]


class PropertyEvent(C.Structure):
    _fields_ = [("type", C.c_int), ("serial", ulong), ("send_event", C.c_int),
                ("display", voidp), ("window", ulong), ("atom", ulong), ("time", ulong),
                ("state", C.c_int)]


class EventBuffer(C.Union):
    _fields_ = [("type", C.c_int), ("client", ClientMessage), ("property", PropertyEvent),
                ("pad", C.c_long * 24)]


class ErrorEvent(C.Structure):
    _fields_ = [("type", C.c_int), ("display", voidp), ("resourceid", ulong),
                ("serial", ulong), ("error_code", C.c_ubyte), ("request_code", C.c_ubyte),
                ("minor_code", C.c_ubyte)]


class ScreenResources(C.Structure):
    _fields_ = [("timestamp", ulong), ("config_timestamp", ulong), ("ncrtc", C.c_int),
                ("crtcs", ulong_p), ("noutput", C.c_int), ("outputs", ulong_p),
                ("nmode", C.c_int), ("modes", voidp)]


class OutputInfo(C.Structure):
    _fields_ = [("timestamp", ulong), ("crtc", ulong), ("name", C.c_char_p),
                ("name_len", C.c_int), ("mm_width", ulong), ("mm_height", ulong),
                ("connection", C.c_ushort), ("subpixel_order", C.c_ushort),
                ("ncrtc", C.c_int), ("crtcs", ulong_p), ("nclone", C.c_int),
                ("clones", ulong_p), ("nmode", C.c_int), ("npreferred", C.c_int),
                ("modes", ulong_p)]


class CrtcInfo(C.Structure):
    _fields_ = [("timestamp", ulong), ("x", C.c_int), ("y", C.c_int), ("width", C.c_uint),
                ("height", C.c_uint), ("mode", ulong), ("rotation", C.c_ushort),
                ("noutput", C.c_int), ("outputs", ulong_p), ("rotations", C.c_ushort),
                ("npossible", C.c_int), ("possible", ulong_p)]


class ClientIdSpec(C.Structure):
    _fields_ = [("client", ulong), ("mask", C.c_uint)]


class ClientIdValue(C.Structure):
    _fields_ = [("spec", ClientIdSpec), ("length", C.c_long), ("value", voidp)]


def load(name, need=None):
    try:
        return C.CDLL(name)
    except OSError:
        require(need is None, "DependencyMissing", need)
        return None


def declare(lib, name, restype, *argtypes):
    function = getattr(lib, name)
    function.restype = restype
    function.argtypes = list(argtypes)
    return function


ERROR_HANDLER = C.CFUNCTYPE(C.c_int, voidp, C.POINTER(ErrorEvent))
last_error = [0]


@ERROR_HANDLER
def on_error(_display, event):
    # The default handler would end the process. Remember the code; callers check it.
    last_error[0] = event.contents.error_code
    return 0


def socket_alive(number):
    for address in (f"\0/tmp/.X11-unix/X{number}", f"/tmp/.X11-unix/X{number}"):
        try:
            with socket.socket(socket.AF_UNIX) as probe:
                probe.settimeout(.25)
                probe.connect(address)
                return True
        except OSError:
            continue
    return False


class X11:
    def __init__(self):
        name = os.environ.get("DISPLAY", "")
        match = re.fullmatch(r":(\d+)(?:\.\d+)?", name)
        require(match, "RemoteSession", "Only a local display is accepted.")
        require(socket_alive(match.group(1)), "NoDisplay")
        x = self.x = load("libX11.so.6", "libX11 is required for X11 screen control.")
        for spec in (
            ("XInitThreads", C.c_int), ("XOpenDisplay", voidp, C.c_char_p),
            ("XDefaultRootWindow", ulong, voidp), ("XDefaultScreen", C.c_int, voidp),
            ("XInternAtom", ulong, voidp, C.c_char_p, C.c_int),
            ("XGetWindowProperty", C.c_int, voidp, ulong, ulong, C.c_long, C.c_long, C.c_int,
             ulong, ulong_p, int_p, ulong_p, ulong_p, C.POINTER(voidp)),
            ("XFree", C.c_int, voidp), ("XSync", C.c_int, voidp, C.c_int),
            ("XFlush", C.c_int, voidp), ("XSetErrorHandler", voidp, ERROR_HANDLER),
            ("XGetWindowAttributes", C.c_int, voidp, ulong, C.POINTER(Attributes)),
            ("XTranslateCoordinates", C.c_int, voidp, ulong, ulong, C.c_int, C.c_int, int_p,
             int_p, ulong_p),
            ("XQueryTree", C.c_int, voidp, ulong, ulong_p, ulong_p, C.POINTER(ulong_p), uint_p),
            ("XSendEvent", C.c_int, voidp, ulong, C.c_int, C.c_long, C.POINTER(EventBuffer)),
            ("XSelectInput", C.c_int, voidp, ulong, C.c_long), ("XPending", C.c_int, voidp),
            ("XNextEvent", C.c_int, voidp, C.POINTER(EventBuffer)),
            ("XQueryPointer", C.c_int, voidp, ulong, ulong_p, ulong_p, int_p, int_p, int_p,
             int_p, uint_p),
            ("XQueryKeymap", C.c_int, voidp, C.c_char * 32),
            ("XGetInputFocus", C.c_int, voidp, ulong_p, int_p),
            ("XKeysymToKeycode", C.c_ubyte, voidp, ulong),
            ("XGetKeyboardMapping", ulong_p, voidp, C.c_ubyte, C.c_int, int_p),
            ("XGetImage", C.POINTER(Image), voidp, ulong, C.c_int, C.c_int, C.c_uint, C.c_uint,
             ulong, C.c_int),
            ("XFreePixmap", C.c_int, voidp, ulong),
            ("XGetSelectionOwner", ulong, voidp, ulong),
        ):
            declare(x, *spec)
        x.XInitThreads()
        x.XSetErrorHandler(on_error)
        self.dpy = x.XOpenDisplay(name.encode())
        require(self.dpy, "XAuthorization", AUTH_HELP)
        self.ctl = x.XOpenDisplay(name.encode())
        require(self.ctl, "XAuthorization", AUTH_HELP)
        self.root = x.XDefaultRootWindow(self.dpy)
        self.screen = x.XDefaultScreen(self.dpy)
        self.atoms = {}
        self.input_lock = threading.Lock()
        self.held = []
        self.active_events = 0
        x.XSelectInput(self.dpy, self.root, 1 << 22)  # PropertyChangeMask

        dummy = C.c_int()
        self.xtst = load("libXtst.so.6")
        self.test = False
        if self.xtst:
            declare(self.xtst, "XTestQueryExtension", C.c_int, voidp, int_p, int_p, int_p, int_p)
            declare(self.xtst, "XTestFakeKeyEvent", C.c_int, voidp, C.c_uint, C.c_int, ulong)
            declare(self.xtst, "XTestFakeButtonEvent", C.c_int, voidp, C.c_uint, C.c_int, ulong)
            declare(self.xtst, "XTestFakeMotionEvent", C.c_int, voidp, C.c_int, C.c_int, C.c_int,
                    ulong)
            self.test = bool(self.xtst.XTestQueryExtension(self.dpy, dummy, dummy, dummy, dummy))
        self.xrr = load("libXrandr.so.2")
        self.randr = False
        if self.xrr:
            declare(self.xrr, "XRRQueryExtension", C.c_int, voidp, int_p, int_p)
            declare(self.xrr, "XRRGetScreenResourcesCurrent", C.POINTER(ScreenResources), voidp,
                    ulong)
            declare(self.xrr, "XRRFreeScreenResources", None, C.POINTER(ScreenResources))
            declare(self.xrr, "XRRGetOutputInfo", C.POINTER(OutputInfo), voidp,
                    C.POINTER(ScreenResources), ulong)
            declare(self.xrr, "XRRFreeOutputInfo", None, C.POINTER(OutputInfo))
            declare(self.xrr, "XRRGetCrtcInfo", C.POINTER(CrtcInfo), voidp,
                    C.POINTER(ScreenResources), ulong)
            declare(self.xrr, "XRRFreeCrtcInfo", None, C.POINTER(CrtcInfo))
            self.randr = bool(self.xrr.XRRQueryExtension(self.dpy, dummy, dummy))
        self.xcomp = load("libXcomposite.so.1")
        self.composite = False
        if self.xcomp:
            declare(self.xcomp, "XCompositeQueryExtension", C.c_int, voidp, int_p, int_p)
            declare(self.xcomp, "XCompositeNameWindowPixmap", ulong, voidp, ulong)
            self.composite = bool(self.xcomp.XCompositeQueryExtension(self.dpy, dummy, dummy))
        self.xres = load("libXRes.so.1")
        self.res = False
        if self.xres:
            declare(self.xres, "XResQueryExtension", C.c_int, voidp, int_p, int_p)
            declare(self.xres, "XResQueryClientIds", C.c_int, voidp, C.c_long,
                    C.POINTER(ClientIdSpec), long_p, C.POINTER(C.POINTER(ClientIdValue)))
            declare(self.xres, "XResClientIdsDestroy", None, C.c_long, C.POINTER(ClientIdValue))
            self.res = bool(self.xres.XResQueryExtension(self.dpy, dummy, dummy))

    # ---- reading -------------------------------------------------------------------------
    def sync(self, display=None):
        self.x.XSync(display or self.dpy, 0)

    def checked(self, call, *args):
        """Runs one request and reports whether the server accepted it."""
        self.sync()
        last_error[0] = 0
        result = call(self.dpy, *args)
        self.sync()
        return result, last_error[0] == 0

    def atom(self, name):
        if name not in self.atoms:
            self.atoms[name] = self.x.XInternAtom(self.dpy, name.encode(), 0)
        return self.atoms[name]

    def prop(self, window, name):
        """A window property as a list of numbers (32 bit) or bytes (8 bit); None when absent."""
        kind, size, count, rest, data = ulong(), C.c_int(), ulong(), ulong(), voidp()
        (status, good) = self.checked(
            self.x.XGetWindowProperty, window, self.atom(name), 0, 4096, 0, 0,
            C.byref(kind), C.byref(size), C.byref(count), C.byref(rest), C.byref(data))
        if status != 0 or not good or not data:
            return None
        try:
            if size.value == 32:
                return list(C.cast(data, long_p)[:count.value])
            if size.value == 8:
                return C.string_at(data, count.value)
            return None
        finally:
            self.x.XFree(data)

    def clients(self):
        check = self.prop(self.root, "_NET_SUPPORTING_WM_CHECK")
        listed = self.prop(self.root, "_NET_CLIENT_LIST")
        require(check and listed is not None, "Unsupported",
                "The window manager does not publish the EWMH window list.")
        return [value & 0xFFFFFFFF for value in listed]

    def active(self):
        value = self.prop(self.root, "_NET_ACTIVE_WINDOW")
        return (value[0] & 0xFFFFFFFF) if value else 0

    def title(self, window):
        raw = self.prop(window, "_NET_WM_NAME") or self.prop(window, "WM_NAME") or b""
        title = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else ""
        # Never match on a transformed prefix; reject ambiguous or misleading titles.
        if len(title) > 200 or any(unicodedata.category(ch) in {"Cc", "Cf", "Zl", "Zp"}
                                   for ch in title):
            return None
        return title

    def pid(self, window):
        """Process of the client that created the window, as the X server knows it."""
        require(self.res, "DependencyMissing",
                "libXRes and the X-Resource extension are required to verify window owners.")
        spec = ClientIdSpec(window, 2)
        count, values = C.c_long(), C.POINTER(ClientIdValue)()
        (status, good) = self.checked(self.xres.XResQueryClientIds, 1, C.byref(spec),
                                      C.byref(count), C.byref(values))
        if status != 0 or not good:
            return None
        try:
            for index in range(count.value):
                if values[index].length == 4 and values[index].value:
                    return C.cast(values[index].value, C.POINTER(C.c_uint32))[0]
            return None
        finally:
            self.xres.XResClientIdsDestroy(count, values)

    def attributes(self, window):
        info = Attributes()
        (status, good) = self.checked(self.x.XGetWindowAttributes, window, C.byref(info))
        return info if status and good else None

    def rect(self, window):
        """Client area in root coordinates, or None when the window is gone or not shown."""
        info = self.attributes(window)
        if info is None or info.map_state != 2:
            return None
        x, y, child = C.c_int(), C.c_int(), ulong()
        (status, good) = self.checked(self.x.XTranslateCoordinates, window, self.root, 0, 0,
                                      C.byref(x), C.byref(y), C.byref(child))
        if not status or not good:
            return None
        return dict(x=x.value, y=y.value, w=info.width, h=info.height)

    def tree(self, window):
        root, parent, children, count = ulong(), ulong(), ulong_p(), C.c_uint()
        (status, good) = self.checked(self.x.XQueryTree, window, C.byref(root), C.byref(parent),
                                      C.byref(children), C.byref(count))
        if not status or not good:
            return None, []
        try:
            return parent.value, list(children[:count.value])
        finally:
            if children:
                self.x.XFree(children)

    def toplevel(self, window):
        """The ancestor that is a direct child of the root (the window manager's frame)."""
        for _ in range(32):
            parent, _children = self.tree(window)
            if parent is None or parent == 0:
                return None
            if parent == self.root:
                return window
            window = parent
        return None

    def outer_rect(self, window):
        info = self.attributes(window)
        if info is None or info.map_state != 2:
            return None
        border = info.border_width
        return dict(x=info.x, y=info.y, w=info.width + 2 * border, h=info.height + 2 * border)

    def window_at(self, x, y):
        """The top-level X window whose outer area is topmost at a root position."""
        _parent, stack = self.tree(self.root)
        for window in reversed(stack):
            area = self.outer_rect(window)
            if area and area["x"] <= x < area["x"] + area["w"] \
                    and area["y"] <= y < area["y"] + area["h"]:
                return window
        return None

    def pointer(self):
        root, child, x, y, wx, wy, mask = (ulong(), ulong(), C.c_int(), C.c_int(), C.c_int(),
                                           C.c_int(), C.c_uint())
        self.x.XQueryPointer(self.dpy, self.root, C.byref(root), C.byref(child), C.byref(x),
                             C.byref(y), C.byref(wx), C.byref(wy), C.byref(mask))
        return x.value, y.value, mask.value

    def focus(self):
        window, revert = ulong(), C.c_int()
        self.x.XGetInputFocus(self.dpy, C.byref(window), C.byref(revert))
        return window.value

    def drain(self):
        """Counts changes of the active window announced since the last call."""
        self.sync()
        event = EventBuffer()
        while self.x.XPending(self.dpy):
            self.x.XNextEvent(self.dpy, C.byref(event))
            if event.type == 28 and event.property.atom == self.atom("_NET_ACTIVE_WINDOW"):
                self.active_events += 1
        count, self.active_events = self.active_events, 0
        return count

    def outputs(self):
        require(self.randr, "DependencyMissing",
                "libXrandr and the RandR extension are required to list displays.")
        resources = self.xrr.XRRGetScreenResourcesCurrent(self.dpy, self.root)
        require(resources, "Unsupported", "RandR returned no screen resources.")
        found = []
        try:
            for index in range(resources.contents.noutput):
                output = self.xrr.XRRGetOutputInfo(self.dpy, resources,
                                                   resources.contents.outputs[index])
                if not output:
                    continue
                try:
                    # An output that a CRTC drives is a display. The connection flag is not
                    # asked: it is only refreshed when some client makes the server probe.
                    if not output.contents.crtc:
                        continue
                    name = (output.contents.name or b"").decode("utf-8", "replace")
                    crtc = self.xrr.XRRGetCrtcInfo(self.dpy, resources, output.contents.crtc)
                    if not crtc:
                        continue
                    try:
                        if crtc.contents.width and crtc.contents.height:
                            found.append(dict(name=name, x=crtc.contents.x, y=crtc.contents.y,
                                              w=crtc.contents.width, h=crtc.contents.height))
                    finally:
                        self.xrr.XRRFreeCrtcInfo(crtc)
                finally:
                    self.xrr.XRRFreeOutputInfo(output)
        finally:
            self.xrr.XRRFreeScreenResources(resources)
        return found

    # ---- pictures ------------------------------------------------------------------------
    def image(self, drawable, x, y, w, h):
        """Pixels of a drawable as (width, height, RGB bytes). Nothing is written to disk."""
        (image, good) = self.checked(self.x.XGetImage, drawable, x, y, w, h, ulong(~0).value, 2)
        require(image and good, "CaptureFailed", "The X server returned no image.", )
        try:
            info = image.contents
            # A pixmap carries no visual, so its masks are 0; it has its window's layout.
            require(info.bits_per_pixel == 32 and info.byte_order == 0
                    and (info.red_mask, info.blue_mask) in ((0xFF0000, 0xFF), (0, 0)),
                    "Unsupported",
                    "Only 32 bit little-endian true colour displays are supported.")
            stride = info.bytes_per_line
            raw = C.string_at(info.data, stride * info.height)
            rgb = bytearray(info.width * info.height * 3)
            if stride == info.width * 4:
                rgb[0::3], rgb[1::3], rgb[2::3] = raw[2::4], raw[1::4], raw[0::4]
            else:
                for row in range(info.height):
                    line = raw[row * stride:row * stride + info.width * 4]
                    start = row * info.width * 3
                    end = start + info.width * 3
                    rgb[start:end:3], rgb[start + 1:end:3], rgb[start + 2:end:3] = (
                        line[2::4], line[1::4], line[0::4])
            return info.width, info.height, bytes(rgb)
        finally:
            info.f.destroy_image(C.cast(image, voidp))

    def window_image(self, window):
        """A window's own pixels from its composite pixmap; other windows cannot leak in."""
        require(self.composite, "Unsupported",
                "Window pictures need libXcomposite and the Composite extension.")
        manager = self.x.XGetSelectionOwner(self.dpy, self.atom(f"_NET_WM_CM_S{self.screen}"))
        require(manager, "Unsupported", "Window pictures need a running compositing manager. "
                "The screen is never cropped instead.")
        top, area = self.toplevel(window), self.rect(window)
        outer = self.attributes(top) if top else None
        require(area and outer and outer.map_state == 2, "StaleRef")
        (pixmap, good) = self.checked(self.xcomp.XCompositeNameWindowPixmap, top)
        require(pixmap and good, "CaptureFailed", "The window has no composite pixmap.")
        try:
            # The pixmap covers the frame including its border; cut out the client area.
            left = area["x"] - outer.x
            up = area["y"] - outer.y
            require(0 <= left and 0 <= up and left + area["w"] <= outer.width + 2 * outer.border_width
                    and up + area["h"] <= outer.height + 2 * outer.border_width, "StaleFrame")
            return self.image(pixmap, left, up, area["w"], area["h"])
        finally:
            self.x.XFreePixmap(self.dpy, pixmap)
            self.sync()

    # ---- focus ---------------------------------------------------------------------------
    def activate(self, window, deadline):
        """Asks the window manager to activate a window and waits until it says so."""
        event = EventBuffer()
        event.client.type = 33
        event.client.window = window
        event.client.message_type = self.atom("_NET_ACTIVE_WINDOW")
        event.client.format = 32
        event.client.data[0] = 2
        self.x.XSendEvent(self.dpy, self.root, 0, (1 << 20) | (1 << 19), C.byref(event))
        self.sync()
        while time.monotonic() < deadline:
            if self.active() == window:
                return True
            time.sleep(.01)
        return self.active() == window

    # ---- input ---------------------------------------------------------------------------
    def keymap(self, display=None):
        keys = (C.c_char * 32)()
        self.x.XQueryKeymap(display or self.dpy, keys)
        return bytes(keys)

    @staticmethod
    def down(keys, code):
        return bool(keys[code >> 3] & (1 << (code & 7)))

    def key_for(self, symbol):
        """(keycode, needs shift) for a keysym on the current keyboard map."""
        code = self.x.XKeysymToKeycode(self.dpy, symbol)
        require(code, "UnsupportedKey",
                "The current keyboard map has no key for a requested character.")
        width = C.c_int()
        table = self.x.XGetKeyboardMapping(self.dpy, code, 1, C.byref(width))
        require(table, "UnsupportedKey")
        try:
            levels = [table[index] for index in range(min(width.value, 2))]
        finally:
            self.x.XFree(table)
        if levels and levels[0] == symbol:
            return code, False
        require(len(levels) > 1 and levels[1] == symbol, "UnsupportedKey",
                "The character needs a keyboard level other than plain or shift.")
        return code, True

    def focused_on(self, window):
        # GTK often uses a child window as the keyboard recipient.
        focus = self.focus()
        for _ in range(32):
            if focus == window:
                return self.active() == window
            if not focus or focus in (1, self.root):
                return False
            focus, _ = self.tree(focus)
        return False

    def idle_input(self):
        """No held input except the key/button sequence we own."""
        with self.input_lock:
            keys = bytearray(self.keymap())
            mask = self.pointer()[2] & 0x1F00
            for kind, code in self.held:
                if kind == "key":
                    keys[code >> 3] &= ~(1 << (code & 7))
                elif code <= 5:
                    mask &= ~(0x80 << code)
            return not any(keys) and not mask

    def caps_lock(self):
        return bool(self.pointer()[2] & 0x2)

    def fake(self, kind, code, press, stop):
        """Sends one press or release. A press is refused once a stop was asked for."""
        with self.input_lock:
            if press:
                require(not stop.is_set(), "Stopped", effect="partial")
                self.held.append((kind, code))
            send = self.xtst.XTestFakeKeyEvent if kind == "key" else self.xtst.XTestFakeButtonEvent
            send(self.dpy, code, 1 if press else 0, 0)
            self.x.XFlush(self.dpy)
            if not press and (kind, code) in self.held:
                self.held.remove((kind, code))

    def move(self, x, y, stop):
        with self.input_lock:
            require(not stop.is_set(), "Stopped", effect="partial")
            self.xtst.XTestFakeMotionEvent(self.dpy, -1, x, y, 0)
            self.x.XFlush(self.dpy)

    def release_all(self):
        """Lets go of what this helper pressed, newest first, on the control connection."""
        with self.input_lock:
            for kind, code in reversed(self.held):
                send = (self.xtst.XTestFakeKeyEvent if kind == "key"
                        else self.xtst.XTestFakeButtonEvent)
                send(self.ctl, code, 0, 0)
            self.sync(self.ctl)
            keys = self.keymap(self.ctl)
            root, child, x, y, wx, wy, mask = (ulong(), ulong(), C.c_int(), C.c_int(), C.c_int(),
                                               C.c_int(), C.c_uint())
            self.x.XQueryPointer(self.ctl, self.root, C.byref(root), C.byref(child), C.byref(x),
                                 C.byref(y), C.byref(wx), C.byref(wy), C.byref(mask))
            left_keys = sum(1 for kind, code in self.held
                            if kind == "key" and self.down(keys, code))
            # Only buttons 1 to 5 have a state bit; wheel-tilt buttons cannot stay down.
            stuck = [code for kind, code in self.held
                     if kind == "button" and code <= 5 and mask.value & (0x80 << code)]
            self.held = [item for item in self.held
                         if (item[0] == "key" and self.down(keys, item[1]))
                         or (item[0] == "button" and item[1] in stuck)]
            return left_keys, len(stuck)
