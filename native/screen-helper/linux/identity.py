"""Which application a process is, checked against files the user cannot replace.

Verified: the process belongs to this user, its executable is the file on disk that /proc
names, that file and every folder above it are owned by root and not writable by others,
and a root-owned desktop entry starts exactly that file.
Not verifiable, so refused: programs run by an interpreter or a wrapper script, programs in a
sandbox with its own file tree (Flatpak, Snap), programs in the user's own folders, and
entries hidden from the application menu.
"""
import hashlib
import os
import re
import shlex
import stat

from protocol import Refusal, require

ENTRY_DIRS = ("/usr/local/share/applications", "/usr/share/applications")
PATH_DIRS = ("/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin",
             "/usr/games")
# Terminals, system settings and security tools stay closed whatever the user allowed.
CLOSED = {"TerminalEmulator", "Settings", "DesktopSettings", "HardwareSettings", "Security",
          "Debugger", "IDE", "PackageManager"}
REFUSED = "The owner of this window cannot be verified."
SHARED = re.compile(
    r"(?:pythonw?|pypy|ruby|perl|php|node(?:js)?|electron|javaw?|openjdk|mono|dotnet|"
    r"gjs|cjs|lua|tclsh|wish|bun|deno|env|flatpak|snap|wine|wine64|wineserver|busybox|"
    r"sh|bash|dash|zsh|fish|ksh|csh|x-www-browser|xdg-open)(?:[-.]?\d+)*", re.I)
SENSITIVE = re.compile(
    r"terminal|console|shell|password|keychain|scripteditor|security|permissions|privacy|"
    r"(?:^|[.:_ -])(?:kitty|alacritty|wezterm|xterm|uxterm|konsole|ghostty|warp|hyper|"
    r"terminator|tilix|urxvt|rxvt|st|foot|xfce4-appfinder|krunner|rofi|dmenu|seahorse|"
    r"keepass(?:x|xc)?|bitwarden|1password|onepassword|lastpass|dashlane|strongbox|"
    r"proton.?pass|gnome-control-center|systemsettings\d*|code|codium)(?:$|[.:_ -])", re.I)


def installed_entry(program, entries, arguments=()):
    """Only an argument-free entry grants identity. Arguments can only veto it."""
    binary = os.path.basename(program)
    require(not SHARED.fullmatch(binary) and not SENSITIVE.search(binary), "PolicyBlocked", REFUSED)
    matches = [item for item in entries if item["program"] == program]
    for item in matches:
        require(item["categories"] and not SENSITIVE.search(item["id"])
                and not SENSITIVE.search(item["name"]), "PolicyBlocked", REFUSED)
        # A terminal or security alias is never eligible, even on another mode.
        mode = item["fixed"]
        blocked = item["categories"] & CLOSED
        if blocked and blocked <= {"Settings", "DesktopSettings"} and mode:
            # Editors may also register a separate --preferences entry.
            if arguments[:len(mode)] != mode and not set(mode).intersection(arguments):
                continue
        require(not blocked, "PolicyBlocked", "This application cannot be controlled.")
    public = [item for item in matches if not item["hidden"] and not item["fixed"]]
    require(len(public) == 1, "PolicyBlocked", REFUSED)
    return public[0]


def trusted(path):
    """True when neither the file nor any folder above it can be changed by a normal user."""
    path = os.path.realpath(path)
    require(os.path.isabs(path), "PolicyBlocked", REFUSED)
    current = path
    while True:
        try:
            info = os.stat(current)
        except OSError:
            return False
        if info.st_uid != 0 or info.st_mode & (stat.S_IWGRP | stat.S_IWOTH):
            return False
        parent = os.path.dirname(current)
        if parent == current:
            return True
        current = parent


def started(pid):
    """Start time of a process in clock ticks since boot; it changes when a pid is reused."""
    with open(f"/proc/{pid}/stat", "rb") as handle:
        return int(handle.read().rsplit(b")", 1)[1].split()[19])


def resolve(command):
    if os.path.isabs(command):
        return os.path.realpath(command)
    for folder in PATH_DIRS:
        candidate = os.path.join(folder, command)
        if os.path.isfile(candidate):
            return os.path.realpath(candidate)
    return None


def read_entry(path):
    values = {}
    section = ""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, encoding="utf-8", errors="replace") as handle:
            info = os.fstat(handle.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid or info.st_mode & 0o022:
                return None
            for line in handle:
                line = line.strip()
                if line.startswith("["):
                    section = line
                elif section == "[Desktop Entry]" and "=" in line and not line.startswith("#"):
                    key, value = line.split("=", 1)
                    values.setdefault(key.strip(), value.strip())
    except OSError:
        return None
    return values


def entries():
    """Desktop entries from root-owned system folders: id, program, fixed arguments."""
    found = []
    seen = set()
    for folder in ENTRY_DIRS:
        if not trusted(folder) or os.path.realpath(folder) != folder:
            continue
        try:
            names = sorted(os.listdir(folder))
        except OSError:
            continue
        for name in names:
            ident = name[:-8]
            if not name.endswith(".desktop") or ident in seen \
                    or not re.fullmatch(r"[A-Za-z0-9_.-]{1,120}", ident):
                continue
            path = os.path.join(folder, name)
            values = read_entry(path)
            if not values or values.get("Type") != "Application":
                continue
            try:
                words = shlex.split(values.get("Exec", ""))
            except ValueError:
                continue
            if not words:
                continue
            program = resolve(words[0])
            if program is None:
                continue
            seen.add(ident)
            found.append(dict(
                id=ident, program=program,
                fixed=[word for word in words[1:] if not re.fullmatch(r"%[a-zA-Z]", word)],
                name=values.get("Name", ident)[:200],
                hidden=values.get("NoDisplay") == "true" or values.get("Hidden") == "true",
                categories=set(filter(None, values.get("Categories", "").split(";")))))
    return found


class Identities:
    def __init__(self):
        self.known = None

    def refresh(self):
        self.known = entries()

    def of(self, pid):
        """The verified application of a process: dict(key, name, exe, entry, pid, started).

        Raises PolicyBlocked when the process cannot be tied to an application entry or the
        entry belongs to a kind of program that is always closed.
        """
        if self.known is None:
            self.refresh()
        try:
            require(os.stat(f"/proc/{pid}").st_uid == os.getuid(), "PolicyBlocked", REFUSED)
            begun = started(pid)
            link = os.readlink(f"/proc/{pid}/exe")
            inside = os.stat(f"/proc/{pid}/exe")
            outside = os.stat(link)
            with open(f"/proc/{pid}/cmdline", "rb") as handle:
                raw = handle.read(65537)
            require(0 < len(raw) <= 65536, "PolicyBlocked", REFUSED)
            arguments = os.fsdecode(raw).split("\0")[1:]
        except (OSError, ValueError, IndexError):
            raise Refusal("PolicyBlocked", REFUSED) from None
        # A different file behind the same name means another file tree (a sandbox).
        require((inside.st_dev, inside.st_ino) == (outside.st_dev, outside.st_ino)
                and stat.S_ISREG(outside.st_mode) and trusted(link), "PolicyBlocked", REFUSED)
        program = os.path.realpath(link)
        entry = installed_entry(program, self.known, arguments)
        digest = hashlib.sha256(program.encode()).hexdigest()[:16]
        return dict(key=f"linux:{entry['id']}:{digest}", name=entry["name"], exe=program,
                    entry=entry["id"], pid=pid, started=begun)
