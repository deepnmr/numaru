"""Exchange only test bundles/results with the offline VM over QEMU's private socket."""
import base64
import re
import socket
import sys


def receive(stream):
    data = stream.readline(65536)
    if not data.endswith(b"\n"):
        raise RuntimeError("Incomplete guest reply")
    return data.decode("ascii").strip()


def main(case):
    if not re.fullmatch(r"ready|shutdown|win-[a-z-]+", case):
        raise ValueError("Invalid scenario")
    with socket.socket(socket.AF_UNIX) as conn:
        conn.settimeout(6)
        conn.connect("serial.sock")
        with conn.makefile("rb") as stream:
            conn.sendall(b"ready\n")
            line = receive(stream)
            print(line, flush=True)
            if not line.startswith("ready "):
                raise RuntimeError("Interactive Windows session not ready")
            if case == "ready":
                return 0
            if case == "shutdown":
                conn.sendall(b"shutdown\n")
                return int(receive(stream) != "shutdown")
            data = base64.b64encode(sys.stdin.buffer.read())
            for start in range(0, len(data), 4096):
                part = data[start:start + 4096]
                conn.sendall(b"+" + part + b"\n")
                if receive(stream) != f"+{start + len(part)}":
                    raise RuntimeError("Guest bundle acknowledgement mismatch")
            conn.settimeout(70)
            conn.sendall(f"run {case}\n".encode())
            while True:
                line = receive(stream)
                print(line, flush=True)
                if line.startswith("exit "):
                    return int(line[5:])


sys.exit(main(sys.argv[1]))
