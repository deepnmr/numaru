"""Local seat, display, accessibility and lock checks. No portal API is called, not even to probe."""
import fcntl
import os
import re
import socket
import stat
from contextlib import contextmanager
from pathlib import Path

from protocol import Refusal, require

try:
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi, Gio, GLib
except (ImportError, ValueError):
    Atspi = Gio = GLib = None

AT_HELP = ("Enable the session accessibility bus; install python3-gi, gir1.2-atspi-2.0 and "
           "at-spi2-core for AT-SPI trees and actions.")
PORTAL = ("No approved Wayland portal session. `nmr screen prepare` explains the limits. "
          "Only accessibility (AT-SPI) trees and actions are available.")
LOCK_HELP = ("Cannot verify that the session is active and unlocked. This needs logind and "
             "a desktop lock service (org.freedesktop.ScreenSaver or org.gnome.ScreenSaver).")

FOLDER_HELP = ("Input needs XDG_RUNTIME_DIR to name a folder that belongs to you and has mode 0700. "
               "Trees and pictures work without it.")


def runtime_folder():
    """The private folder that holds the seat lock, or None when there is none that is safe."""
    folder = os.environ.get("XDG_RUNTIME_DIR")
    if not folder:
        return None
    try:
        info = os.lstat(folder)
    except OSError:
        return None
    private = (stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid()
               and not info.st_mode & 0o077)
    return Path(folder) if private else None


def remote():
    """True when this process runs under an SSH login."""
    if any(os.environ.get(name) for name in ("SSH_CLIENT", "SSH_CONNECTION", "SSH_TTY")):
        return True
    pid = os.getppid()
    while pid > 1:
        try:
            data = Path(f"/proc/{pid}/stat").read_text()
            if data[data.find("(") + 1:data.rfind(")")].startswith("sshd"):
                return True
            pid = int(data.rsplit(")", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            return True
    return False


def call(bus, service, path, interface, method, payload=None):
    return bus.call_sync(service, path, interface, method, payload, None,
                         Gio.DBusCallFlags.NO_AUTO_START, 250, None).unpack()[0]


def lock_check(kind):
    """The seat name when logind and the desktop lock service both say active and unlocked."""
    try:
        system = Gio.bus_get_sync(Gio.BusType.SYSTEM)
        props = call(system, "org.freedesktop.login1", "/org/freedesktop/login1/session/auto",
                     "org.freedesktop.DBus.Properties", "GetAll",
                     GLib.Variant("(s)", ("org.freedesktop.login1.Session",)))
        remote_login, user, seat = props["Remote"], props["User"][0], props["Seat"][0]
        session_kind, active, locked = props["Type"], props["Active"], props["LockedHint"]
    except (GLib.Error, KeyError, IndexError, TypeError):
        raise Refusal("LockUnknown", LOCK_HELP) from None
    require(remote_login is False, "RemoteSession")
    require(user == os.getuid() and session_kind == kind and seat, "LockUnknown", LOCK_HELP)
    require(active is True and locked is False, "Locked")
    try:
        session = Gio.bus_get_sync(Gio.BusType.SESSION)
    except GLib.Error:
        raise Refusal("LockUnknown", LOCK_HELP) from None
    for service in ("org.freedesktop.ScreenSaver", "org.gnome.ScreenSaver"):
        try:
            saver = call(session, service, "/" + service.replace(".", "/"), service, "GetActive")
        except GLib.Error:
            continue
        require(saver is False, "Locked")
        return seat
    raise Refusal("LockUnknown", LOCK_HELP)


class Session:
    def __init__(self):
        self.wayland = bool(os.getenv("WAYLAND_DISPLAY")
                            or os.getenv("XDG_SESSION_TYPE") == "wayland")
        self.kind = "wayland" if self.wayland else "x11"
        self.x = self.seat = None
        self.at = False

    def display(self):
        """Checks the display server is there. On Wayland the X11 code is never loaded."""
        if self.wayland:
            name = os.getenv("WAYLAND_DISPLAY") or "wayland-0"
            path = Path(name) if name.startswith("/") else \
                Path(os.environ.get("XDG_RUNTIME_DIR") or "/nonexistent") / name
            try:
                require(path.is_socket() and path.stat().st_uid == os.getuid(), "NoDisplay")
                with socket.socket(socket.AF_UNIX) as probe:
                    probe.settimeout(.25)
                    probe.connect(str(path))
            except OSError:
                raise Refusal("NoDisplay") from None
            return
        name = os.getenv("DISPLAY")
        require(name, "NoDisplay")
        require(re.fullmatch(r":\d+(?:\.\d+)?", name), "RemoteSession",
                "The display is forwarded from another machine.")
        if not self.x:
            from x11 import X11
            self.x = X11()
        self.x.sync()

    def check(self):
        """Everything that must hold right before the screen is read or changed."""
        require(not remote(), "RemoteSession", "Screen control is closed under SSH.")
        self.display()
        require(Atspi, "DependencyMissing", AT_HELP)
        seat = lock_check(self.kind)
        require(self.seat in (None, seat), "LockUnknown", LOCK_HELP)
        self.seat = seat

    def access(self):
        require(Atspi and os.getenv("DBUS_SESSION_BUS_ADDRESS"), "DependencyMissing", AT_HELP)
        if not self.at:
            try:
                bus = Gio.bus_get_sync(Gio.BusType.SESSION)
                address = bus.call_sync("org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus",
                                        "GetAddress", None, None, Gio.DBusCallFlags.NONE, 1000,
                                        None).unpack()[0]
                require(address.startswith("unix:"), "DependencyMissing", AT_HELP)
                Atspi.set_timeout(500, 1000)
                require(Atspi.init() in (0, 1) and Atspi.get_desktop(0), "DependencyMissing",
                        AT_HELP)
                self.at = True
            except GLib.Error:
                raise Refusal("DependencyMissing", AT_HELP) from None

    def probe(self):
        """State only: nothing on the screen is read and nothing is asked of the user."""
        code, lock, local, shown = None, "unknown", True, False
        if remote():
            code, local = "RemoteSession", False
        else:
            try:
                self.display()
                shown = True
            except Refusal as error:
                code, local = error.code, error.code != "RemoteSession"
        rights = []

        def right(name, granted, hint):
            rights.append(dict(name=name, state="granted" if granted else "denied",
                               setting=hint))

        right(self.kind, shown, "Run in the local desktop login that owns the display.")
        accessible = False
        if shown:
            try:
                self.access()
                accessible = True
            except Refusal:
                pass
            if Atspi is None:
                code = "DependencyMissing"
            else:
                try:
                    self.seat = lock_check(self.kind)
                    lock = "unlocked"
                except Refusal as error:
                    lock = "locked" if error.code == "Locked" else "unknown"
                    code = error.code
        right("accessibility", accessible, AT_HELP)
        if self.wayland:
            right("recording", False, PORTAL)
            right("input", False, PORTAL)
        else:
            right("XTest", bool(self.x and self.x.test),
                  "Foreground input needs libXtst and the XTEST extension of the X server.")
            right("recording", bool(self.x and self.x.randr),
                  "Pictures need libXrandr and the RandR extension of the X server.")
        right("runtime folder", runtime_folder() is not None, FOLDER_HELP)
        result = dict(local=local, display=shown, lock=lock, holder="Linux " + self.kind,
                      rights=rights, stopReady=True)
        if code:
            result["blockedReason"] = code
        return result

    @contextmanager
    def exclusive(self):
        """One input at a time per seat, across processes."""
        root = runtime_folder()
        require(root and self.seat and re.fullmatch(r"[\w-]{1,64}", self.seat),
                "SeatUnavailable", "No private runtime folder to hold the seat lock. " + FOLDER_HELP)
        try:
            fd = os.open(root / f"numaru-screen-{self.seat}.lock",
                         os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR | os.O_NONBLOCK, 0o600)
        except OSError:
            raise Refusal("SeatUnavailable") from None
        try:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                    and info.st_uid == os.getuid() and not info.st_mode & 0o077,
                    "SeatUnavailable")
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Refusal("Busy", "Another session is using this seat's input.") from None
            yield
        finally:
            os.close(fd)
