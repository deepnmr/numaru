"""Wayland: what the preparation step can say. Nothing here talks to a desktop portal.

Why no portal session is opened, restored or kept:
- A restore token is not a promise. When the stored permission cannot be restored the portal
  shows its consent window again, so a call made for the model could open a window by itself.
- A session lives only as long as the D-Bus connection that started it. Keeping it for later
  calls would need a long-lived process that holds the right to inject input for anyone who
  can reach it.
- Even with a session, a Wayland client cannot learn where a window is on the screen, so a
  pointer position could not be tied to the element it is meant for.
"""

X11_NOTE = "This is an X11 session. Nothing needs to be prepared."
LIMITS = (
    "Wayland screen control works through accessibility (AT-SPI) only: listing applications "
    "and windows that expose it, reading element trees, pressing and toggling elements, "
    "replacing text, choosing menu items and scrolling through accessible scroll bars. "
    "Not available on Wayland: pictures of the screen or of a window, typing and key "
    "combinations, pointer clicks and drags, bringing a window forward, and positions on the "
    "screen. Reason: these need a RemoteDesktop or ScreenCast portal session, and such a "
    "session cannot be reused later without the risk that the portal opens its consent "
    "window during a call made for the model. No portal request was sent."
)


def report(kind):
    """What `nmr screen prepare` tells the user. Zero portal requests are made."""
    if kind == "x11":
        return dict(session="x11", prepared=True, portalRequests=0, message=X11_NOTE)
    return dict(session="wayland", prepared=False, portalRequests=0, message=LIMITS)
