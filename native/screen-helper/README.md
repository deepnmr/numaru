# Local screen helpers

Screen control is opt-in: set the screen section to {"enabled":true}. Use nmr screen status for diagnostics. On macOS, nmr screen build-helper compiles the checked-in Swift sources into the private screen directory. Build before packing to include the current architecture. No setup action requests OS permissions. The prepare command prints the responsible process and panes on macOS.

List apps first. Use a verified app key for the windows list; get a window key, then read a tree or menus for its current generation and references. Element actions default to the background. Foreground changes require a separate confirmation every time. A grant for an app ends with the running session at the latest; a new session asks again. Do not authorize arbitrary shell access in a session that must not be able to change your user files.

Use /screen-stop to halt input and /screen-resume to discard old references and restart checks. Check for stuck keys or buttons before resuming after a release error. An interrupted action may already have changed the application. Never repeat it blindly.

A capture requires approval for the specified scope. A second question controls sharing: only an approved PNG gets a session-private path for the engine read tool. A crop is a pixel rectangle of the last matching frame, not a new capture. Window coordinates expire after ten seconds, a newer frame, a change to the target or an input attempt. Display captures are for viewing, not global input.

A helper names in hello what it can do beyond the first protocol, and the client sends nothing else: launch (find and launch: open an installed app without bringing it forward), named-action (an element action by the name the tree lists for it), click-buttons (a double click, the middle or right button), in-use (inspect says whether the person works in that app now, for the pause setting). The macOS helper has all four and keeps the reference of an element that is still there from one reading to the next, which a diff (tree with since) needs. The Linux and Windows helpers have none of them yet: open, action and those clicks are refused there, and since falls back to the whole tree.

## Adding a platform

Use src/screen/wire.ts for v1 packet types and validators. Implement a fixed launcher in src/screen/platform and wire it into launchers in backend.ts. The platform string in hello is the Node platform (darwin, linux or win32). Implement user-only preparation in the prepare table in cli.ts. Never create a portal session from a model tool call. On Wayland an expired restoration token may prompt, so the default must use no portal requests at all.

An app key has three colon-separated fields: platform tag (mac, linux, win), verified signer or installation identity, and stable executable or bundle identifier. Use letters, digits, dots, underscores and hyphens in each component. On Linux bind the key to the verified canonical executable and installed app identity, not a PID or title. On Windows verify the executable path, publisher and application identity, and enforce session and integrity boundaries. The helper must not map an unverifiable app to a key. Window keys include the instance lifetime and are scoped to a helper session. The unfiltered windows request only refreshes known windows. The helper must recheck the live object and route on commit and consume the ticket even on failure.

Unit tests in test/screen use a stand-in helper. They do not prove access to a real screen.

## Linux

The Linux helper is plain Python 3 source in native/screen-helper/linux. It is started as /usr/bin/python3 -I -B main.py with a small fixed environment (display, session bus, runtime folder). It uses the standard library, PyGObject with the Atspi typelib when present, and libX11, libXtst, libXrandr, libXcomposite and libXRes through ctypes on X11. Nothing is installed or downloaded for the user; a missing part is named by the probe together with the feature that needs it.

session.py decides between Wayland and X11 (Wayland wins when both are set), refuses SSH logins, and asks logind and the desktop lock service before every request. identity.py ties a window's process to a root-owned executable and a root-owned desktop entry; programs run by an interpreter, sandboxed programs with their own file tree and programs in the user's folders get no key. at.py reads AT-SPI, x11.py holds the X11 calls with a second server connection that only releases keys and buttons, control.py checks a change (inspect) and performs it once (commit). wayland.py holds only what the preparation step says: no portal request exists anywhere in the helper.

