"""A window of a program that cannot be verified: it is run by an interpreter, so its
executable is the interpreter and no application entry starts it. Usage: plainwin.py <title>
"""
import sys

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gtk  # noqa: E402

window = Gtk.Window(title=sys.argv[1])
window.set_default_size(260, 120)
window.add(Gtk.Button(label="Stray"))
window.connect("destroy", Gtk.main_quit)
window.show_all()
Gtk.main()
