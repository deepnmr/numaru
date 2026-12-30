"""Parts of the shipped Linux helper without a desktop: gi is a stand-in, X11 is never loaded."""
import os
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class BusError(Exception):
    """Stands in for GLib.Error."""


gi = types.ModuleType("gi")
gi.require_version = lambda *_: None
gi.repository = types.ModuleType("gi.repository")
gi.repository.Atspi = Mock()
gi.repository.Gio = Mock()
gi.repository.GLib = SimpleNamespace(Error=BusError)
sys.modules.update({"gi": gi, "gi.repository": gi.repository})
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "native/screen-helper/linux"))

from control import Control, Plan  # noqa: E402
from protocol import Refusal  # noqa: E402
from session import Session  # noqa: E402

TARGET, EARLIER, OTHER = 8, 5, 6


class Desk:
    """An X server with one active window and one pointer."""

    def __init__(self):
        self.front, self.at, self.held = EARLIER, (1, 2), []
        self.stuck = False

    def active(self):
        return self.front

    def focus(self):
        return self.front

    def pointer(self):
        return (*self.at, 0)

    def pid(self, window):
        return window * 100

    def activate(self, window, _deadline):
        if window == EARLIER and self.stuck:
            return False
        self.front = window
        return True

    def move(self, x, y, _stop):
        self.at = (x, y)

    def focused_on(self, window):
        return self.front == window

    def idle_input(self):
        return True

    def drain(self):
        return 0

    def sync(self):
        pass


class Checks(unittest.TestCase):
    def fail_in_front(self, error, meanwhile=lambda desk, stop: None, stuck=False):
        desk, stop = Desk(), threading.Event()
        desk.stuck = stuck
        control = Control(SimpleNamespace(x=desk), stop)
        control.deadline = time.monotonic() + 5
        control.at = Mock()
        window = SimpleNamespace(xid=TARGET, app=dict(key="k", pid=TARGET * 100), name="w")
        plan = Plan(window, Mock(), "changed")

        def send():
            desk.move(30, 40, stop)
            meanwhile(desk, stop)
            raise error

        plan.send = send
        control.plan = lambda *_args, **_more: plan
        with self.assertRaises(Refusal) as caught:
            control.perform(dict(route="foreground"), plan, True)
        return desk, caught.exception

    def test_both_kinds_of_failure_give_the_front_back(self):
        for error, code in ((BusError(), "AccessibilityFailed"), (Refusal("KeyHeld"), "KeyHeld")):
            desk, failure = self.fail_in_front(error)
            self.assertEqual((desk.front, desk.at), (EARLIER, (1, 2)), code)
            self.assertEqual((failure.code, failure.effect), (code, "unknown"))
            self.assertNotIn("RestoreFailed", failure.reason)

    def test_a_return_that_fails_is_said(self):
        for error in (BusError(), Refusal("KeyHeld")):
            _desk, failure = self.fail_in_front(error, stuck=True)
            self.assertIn("RestoreFailed", failure.reason)

    def test_what_the_person_did_is_left_alone(self):
        def leave(desk, _stop):
            desk.front = OTHER

        for error in (BusError(), Refusal("KeyHeld")):
            desk, failure = self.fail_in_front(error, leave)
            self.assertEqual((desk.front, desk.at), (OTHER, (30, 40)))
            self.assertNotIn("RestoreFailed", failure.reason)
            desk, failure = self.fail_in_front(error, lambda _desk, stop: stop.set())
            self.assertEqual((desk.front, desk.at), (TARGET, (30, 40)))
            self.assertNotIn("RestoreFailed", failure.reason)

    def test_the_probe_names_a_runtime_folder_that_cannot_hold_the_lock(self):
        with tempfile.TemporaryDirectory() as base:
            private, shared, link = (Path(base) / name for name in ("private", "shared", "link"))
            private.mkdir(mode=0o700)
            shared.mkdir()
            shared.chmod(0o750)
            link.symlink_to(private)
            owner = os.getuid()
            for folder, user, state in ((private, owner, "granted"), (shared, owner, "denied"),
                                        (link, owner, "denied"), (private, owner + 1, "denied"),
                                        (Path(base) / "gone", owner, "denied"),
                                        (None, owner, "denied")):
                with patch.dict(os.environ), patch.object(os, "getuid", return_value=user):
                    os.environ.pop("XDG_RUNTIME_DIR", None)
                    if folder:
                        os.environ["XDG_RUNTIME_DIR"] = str(folder)
                    rights = Session().probe()["rights"]
                found = [one for one in rights if one["name"] == "runtime folder"]
                self.assertEqual([one["state"] for one in found], [state], folder)
                self.assertIn("XDG_RUNTIME_DIR", found[0]["setting"])
                self.assertLessEqual(len(found[0]["setting"]), 256)


if __name__ == "__main__":
    unittest.main()
