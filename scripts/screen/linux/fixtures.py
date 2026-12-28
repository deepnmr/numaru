"""Test-only stand-ins for logind and the desktop lock service inside the test container.

A container has no login manager and no screen locker. These two small D-Bus services give
the helper's unchanged checks something to ask, so the other scenarios can run. What they
answer comes from a JSON state file. Anything proven only through them is NOT a proof for a
real lock service; the lock scenarios say so and end as NOT-VERIFIED.

  fixtures.py login <state.json>   org.freedesktop.login1 on the (private) system bus
  fixtures.py saver <state.json>   org.freedesktop.ScreenSaver on the session bus
"""
import json
import os
import sys

import dbus
import dbus.mainloop.glib
import dbus.service
from gi.repository import GLib


def state(path):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


class Login(dbus.service.Object):
    def __init__(self, bus, path):
        super().__init__(bus, "/org/freedesktop/login1/session/auto")
        self.path = path

    @dbus.service.method("org.freedesktop.DBus.Properties", in_signature="s",
                         out_signature="a{sv}")
    def GetAll(self, _interface):
        now = state(self.path)
        return {
            "Remote": dbus.Boolean(now["Remote"]),
            "Active": dbus.Boolean(now["Active"]),
            "LockedHint": dbus.Boolean(now["LockedHint"]),
            "Type": dbus.String(now["Type"]),
            "User": dbus.Struct((dbus.UInt32(os.getuid()), dbus.ObjectPath("/user")),
                                signature="uo"),
            "Seat": dbus.Struct((dbus.String("seat0"), dbus.ObjectPath("/seat")),
                                signature="so"),
        }


class Saver(dbus.service.Object):
    def __init__(self, bus, path):
        super().__init__(bus, "/org/freedesktop/ScreenSaver")
        self.path = path

    @dbus.service.method("org.freedesktop.ScreenSaver", in_signature="", out_signature="b")
    def GetActive(self):
        return dbus.Boolean(state(self.path)["saver"])


def main():
    kind, path = sys.argv[1], sys.argv[2]
    dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
    if kind == "login":
        bus = dbus.SystemBus()
        name = dbus.service.BusName("org.freedesktop.login1", bus)
        service = Login(bus, path)
    else:
        bus = dbus.SessionBus()
        name = dbus.service.BusName("org.freedesktop.ScreenSaver", bus)
        service = Saver(bus, path)
    print("ready", kind, name.get_name(), type(service).__name__, flush=True)
    GLib.MainLoop().run()


if __name__ == "__main__":
    main()
