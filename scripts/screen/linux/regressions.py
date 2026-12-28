"""Linux helper contract regressions, run by x11-regressions in the isolated container."""
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "native/screen-helper/linux"))

import at
import identity
import protocol
from control import Control, Plan, needs_confirmation
from protocol import Refusal


class Checks(unittest.TestCase):
    def test_tree_budget(self):
        root = Mock()
        root.get_child_count.return_value = 2**31
        root.get_child_at_index.return_value = root
        root.get_role.return_value = at.R.PANEL
        root.get_role_name.return_value = "panel"
        root.get_interfaces.return_value = []
        root.get_name.side_effect = ["first", "second", "third"]
        access = at.Access(SimpleNamespace(x=None))
        win = SimpleNamespace(frame=root, key="w")
        result = access.snapshot(win, 3, time.monotonic() + 1)
        self.assertTrue(result["truncated"])
        self.assertEqual(root.get_child_at_index.call_count, 2)
        self.assertEqual(root.get_name.call_count, 3)
        self.assertEqual(access.generations["w"].meta,
                         [(n["role"], n["name"]) for n in result["nodes"]])
        self.assertTrue(access.snapshot(win, 3, 0)["truncated"])
        root.get_child_at_index.return_value = None
        with self.assertRaises(Refusal):
            list(at.Walk().children(root))
        self.assertEqual(root.get_child_at_index.call_count, 3)

    def test_menu_and_hit_bounds(self):
        root = Mock()
        root.get_child_count.return_value = 1
        root.get_child_at_index.return_value = root
        root.get_role.return_value = at.R.PANEL
        root.get_name.return_value = "container"
        root.get_interfaces.return_value = []
        access = at.Access(SimpleNamespace(x=None))
        with self.assertRaises(Refusal):
            access.menus(SimpleNamespace(frame=root, key="w"), time.monotonic() + 1)
        with self.assertRaises(Refusal):
            access.hit(root, 1, 2)
        root.get_role.return_value = at.R.PASSWORD_TEXT
        with self.assertRaises(Refusal):
            access.hit(root, 1, 2)
        with patch.object(at, "Atspi") as api:
            api.Action.get_n_actions.return_value = 65
            with self.assertRaises(Refusal):
                access.action_index(root, ["click"])
            api.Action.get_action_name.assert_not_called()
        with patch.object(at, "GLib") as bus:
            stream = bus.MainContext.default.return_value
            stream.iteration.return_value = True
            with self.assertRaises(Refusal):
                access.pump()
            self.assertLessEqual(stream.iteration.call_count, 256)

    def test_identity(self):
        safe = dict(id="Edit", name="Edit", fixed=[], categories={"Utility"}, hidden=False)
        for name in ("python3.12", "java", "electron", "node", "flatpak", "kitty", "keepassxc"):
            program = "/usr/bin/" + name
            with self.assertRaises(Refusal):
                identity.installed_entry(program, [dict(safe, program=program)])
        path = "/usr/bin/edit"
        good = dict(safe, program=path)
        self.assertEqual(identity.installed_entry(path, [good]), good)
        prefs = dict(good, id="Settings", categories={"Settings"}, fixed=["--preferences"])
        self.assertEqual(identity.installed_entry(path, [good, prefs]), good)
        with self.assertRaises(Refusal):
            identity.installed_entry(path, [good, prefs], ["--preferences"])
        with self.assertRaises(Refusal):
            identity.installed_entry(path, [prefs], ["--preferences"])
        for changes in (dict(categories={"TerminalEmulator"}), dict(categories=set()),
                        dict(id="org.kde.konsole"), dict(name="1Password")):
            blocked = dict(good, **changes)
            other = dict(good, id="Specific", fixed=["--editor"])
            for entries in ([blocked, other], [good, dict(blocked, hidden=True)]):
                with self.assertRaises(Refusal):
                    identity.installed_entry(path, entries, ["--editor"])
        with tempfile.TemporaryDirectory() as folder:
            link = Path(folder) / "link.desktop"
            link.symlink_to("/usr/share/applications/numaru-screen-testapp.desktop")
            self.assertIsNone(identity.read_entry(link))

    def test_risk(self):
        for label in ("Delete", "Don't Save", "Send", "Pay", "", "OK", "S\u200bend"):
            self.assertTrue(needs_confirmation("press", label, [], ""))
        self.assertFalse(needs_confirmation("press", "Bump", [], ""))
        for text in ("a\nb", "a\rb", "a\u2028b", "a\u2029b"):
            self.assertTrue(needs_confirmation("type", "Story", [], text))

    def test_changed_drop_target(self):
        x = Mock()
        x.test = True
        node = Mock()
        node.get_role.return_value = at.R.PANEL
        node.get_name.return_value = "Pad"
        node.get_interfaces.return_value = ["Component"]
        node.get_role_name.return_value = "panel"
        window = SimpleNamespace(frame=Mock(), xid=8)
        control = Control(SimpleNamespace(x=x), threading.Event())
        control.deadline = time.monotonic() + 3
        control.at.resolve = Mock(return_value=(window, SimpleNamespace(meta=[("panel", "Pad")]),
                                               node, 0))
        control.to_root = Mock(side_effect=lambda point, *_: point)
        control.at.hit = Mock(return_value=node)
        x.pointer.return_value = (2, 2, 0)
        intent = dict(win="w", gen="g", ref="r", action="drag", route="foreground",
                      params={"from": (1, 1), "to": (2, 2)})
        plan = control.plan(intent, committing=True)

        def move(px, py, _stop):
            if (px, py) == (2, 2):
                control.at.hit.return_value = Mock()

        x.move.side_effect = move
        with self.assertRaises(Refusal) as error:
            plan.send()
        self.assertEqual(error.exception.code, "TargetMismatch")

    def test_unexpected_exception_releases(self):
        x = Mock()
        x.held = [("key", 42)]
        x.release_all.return_value = (0, 0)
        control = Control(SimpleNamespace(x=x), threading.Event())
        control.deadline = time.monotonic() + 1
        plan = Plan(Mock(), Mock(), "value")
        plan.send = Mock(side_effect=OSError())
        with self.assertRaises(OSError):
            control.perform({"route": "background"}, plan, False)
        x.release_all.assert_called_once()

    def test_protocol(self):
        self.assertFalse(protocol.string("\ud800"))
        for line in (b"\xff\n", b"{\n", b"[" * 2000 + b"]" * 2000 + b"\n"):
            with self.assertRaises(Refusal) as error:
                protocol.parse(line)
            self.assertEqual(error.exception.code, "Protocol")


if __name__ == "__main__":
    unittest.main(verbosity=2)
