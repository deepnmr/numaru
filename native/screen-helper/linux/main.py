#!/usr/bin/python3
"""numaru screen helper for Linux. Protocol v1: one JSON line in, one JSON line out.

Start it as `python3 -I -B main.py`. `python3 -I -B main.py --prepare` prints what the
user-typed preparation step has to say and exits.

Threads: the reader answers `pulse`, `stop` and `close` at once; one worker does everything
that touches the accessibility bus or the display; a watchdog stops input when the host's
pulse has been missing for 300 ms.
"""
import json
import os
import queue
import signal
import sys
import threading
import time
import traceback

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
# The lock check must ask the machine's own system bus, never one named by the environment.
os.environ.pop("DBUS_SYSTEM_BUS_ADDRESS", None)

from protocol import Refusal, parse, require  # noqa: E402

BUILD = "linux-1"
LIMITS = dict(lineBytes=8 * 1024 * 1024, nodes=500, textChars=2048)
PULSE_GAP = .3


class Helper:
    def __init__(self):
        from session import Session
        self.session = Session()
        self.control = None
        self.out = sys.stdout.buffer
        self.write_lock = threading.Lock()
        self.halt_lock = threading.Lock()
        self.stop = threading.Event()
        self.jobs = queue.Queue()
        self.sid = None
        self.last_id = 0
        self.epoch = 1
        self.running = None
        self.pulse_at = None
        self.unknown = False

    # ---- output --------------------------------------------------------------------------
    def send(self, ident, ok, body):
        message = dict(v=1, id=ident, sid=self.sid or "", ok=ok)
        message["data" if ok else "error"] = body
        line = json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"
        if len(line) > LIMITS["lineBytes"]:
            line = json.dumps(dict(v=1, id=ident, sid=self.sid or "", ok=False, error=dict(
                code="Protocol", reason="The answer is larger than the line limit.",
                effect="none"))).encode() + b"\n"
        try:
            with self.write_lock:
                self.out.write(line)
                self.out.flush()
        except (BrokenPipeError, ValueError):
            self.halt()
            os._exit(1)

    def fail(self, ident, error):
        body = dict(code=error.code, reason=str(error.reason)[:2048], effect=error.effect)
        if error.released is not None:
            body["released"] = error.released
        self.send(ident, False, body)

    # ---- stopping ------------------------------------------------------------------------
    def halt(self):
        """Closes input for good and lets go of every key and button this helper holds."""
        with self.halt_lock:
            self.stop.set()
            x = self.session.x
            if not x or not x.xtst:
                return 0, 0
            try:
                return x.release_all()
            except Exception:
                self.unknown = True
                return -1, -1

    def watch(self):
        while True:
            time.sleep(.05)
            at = self.pulse_at
            if at is not None and not self.stop.is_set() and time.monotonic() - at > PULSE_GAP:
                self.halt()

    def wait_signal(self, signals):
        # Never re-enter halt() from the thread currently releasing input.
        signal.sigwait(signals)
        keys, buttons = self.halt()
        os._exit(0 if keys == 0 and buttons == 0 else 1)

    # ---- requests ------------------------------------------------------------------------
    def envelope(self, line):
        """(message, None) for a valid request, else (None, id to blame or 0)."""
        try:
            return parse(line), None
        except (Refusal, ValueError, RecursionError):
            pass
        try:
            loose = json.loads(line.decode("utf-8"))
            ident = loose.get("id")
            if type(ident) is int and ident > self.last_id and loose.get("sid") == self.sid:
                return None, ident
        except (ValueError, AttributeError, RecursionError):
            pass
        return None, 0

    def read(self):
        stream = sys.stdin.buffer
        while True:
            line = stream.readline(65538)
            if not line:
                return
            received = time.monotonic()
            message, blamed = self.envelope(line)
            if message is None:
                if blamed:
                    self.last_id = blamed
                else:
                    self.halt()
                self.fail(blamed, Refusal("Protocol", "The request is not valid protocol v1."))
                continue
            ident, op, args = message["id"], message["op"], message["args"]
            if ident <= self.last_id or (self.sid is None) != (op == "hello") \
                    or (self.sid is not None and message["sid"] != self.sid):
                self.halt()
                self.fail(0, Refusal("Protocol", "Wrong request number, session or order."))
                continue
            self.last_id = ident
            if op == "hello":
                if args["platform"] != "linux":
                    self.fail(ident, Refusal("Protocol", "This helper is for Linux."))
                    continue
                self.sid = message["sid"]
                self.pulse_at = received
                kind = self.session.kind
                features = ["at-spi", kind] + (["xtest", "randr", "composite"]
                                              if kind == "x11" else [])
                self.send(ident, True, dict(helperBuild=BUILD, platform="linux",
                                            features=features, limits=LIMITS))
            elif op == "pulse":
                self.pulse_at = received
                self.send(ident, True, dict(epoch=self.epoch, stopReady=not self.unknown))
            elif op in ("stop", "close"):
                interrupted = self.running
                keys, buttons = self.halt()
                released = keys == 0 and buttons == 0
                if op == "stop":
                    self.epoch = max(self.epoch, args["epoch"])
                    data = dict(stopped=True, released=released, remainingKeys=max(keys, 0),
                                remainingButtons=max(buttons, 0))
                    if interrupted is not None:
                        data["interruptedId"] = interrupted
                    if released:
                        self.send(ident, True, data)
                    else:
                        failure = Refusal("ReleaseUnknown", "Keys or buttons may still be "
                                          "held. Check them before any new input.", "unknown")
                        failure.released = False
                        self.fail(ident, failure)
                else:
                    self.send(ident, True, dict(closed=True, released=released))
            elif self.stop.is_set():
                self.fail(ident, Refusal("Stopped", "Stopped. Start a new session to go on."))
            elif self.running is not None:
                self.fail(ident, Refusal("Busy", "Another request is still running."))
            else:
                self.running = ident
                self.jobs.put((message, received))

    def work(self):
        while True:
            message, received = self.jobs.get()
            ident, op, args = message["id"], message["op"], message["args"]
            try:
                require(not self.stop.is_set(), "Stopped")
                if op == "probe":
                    data = self.session.probe()
                else:
                    if self.control is None:
                        from control import Control
                        self.control = Control(self.session, self.stop)
                    data = self.control.run(op, args, received + message["ttlMs"] / 1000)
                require(not self.stop.is_set(), "Stopped",
                        effect="partial" if op == "commit" else "none")
                self.running = None
                self.send(ident, True, data)
            except Refusal as error:
                self.running = None
                if op == "commit" and error.released is None:
                    x = self.session.x
                    error.released = not (x and x.held)
                self.fail(ident, error)
            except Exception as error:
                self.running = None
                # Type and place only: an error text could quote what is on the screen.
                frame = traceback.extract_tb(error.__traceback__)[-1]
                where = f"{type(error).__name__} at {os.path.basename(frame.filename)}:{frame.lineno}"
                failure = Refusal("Internal", f"The helper failed on this request ({where}).",
                                  "unknown" if op == "commit" else "none")
                if op == "commit":
                    keys, buttons = self.halt()
                    failure.released = keys == 0 and buttons == 0
                self.fail(ident, failure)

    def serve(self):
        signals = {signal.SIGTERM, signal.SIGINT, signal.SIGHUP}
        signal.pthread_sigmask(signal.SIG_BLOCK, signals)
        threading.Thread(target=self.wait_signal, args=(signals,), daemon=True).start()
        threading.Thread(target=self.work, daemon=True).start()
        threading.Thread(target=self.watch, daemon=True).start()
        self.read()
        keys, buttons = self.halt()
        os._exit(0 if keys == 0 and buttons == 0 else 1)


def main():
    if sys.argv[1:] == ["--prepare"]:
        from session import Session
        from wayland import report
        result = report(Session().kind)
        sys.stdout.write(json.dumps(result) + "\n")
        return 0 if result["prepared"] else 3
    if sys.argv[1:]:
        return 2
    # Library warnings may quote window titles; they never leave through standard error.
    os.dup2(os.open(os.devnull, os.O_WRONLY), 2)
    Helper().serve()
    return 0


if __name__ == "__main__":
    sys.exit(main())
