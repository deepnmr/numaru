"""Closed v1 input language. Reject malformed requests before touching a display."""
import json


class Refusal(Exception):
    """A request that is not carried out. `effect` says how much may have happened."""

    def __init__(self, code, reason=None, effect="none"):
        self.code = code
        self.reason = reason or code
        self.effect = effect
        self.released = None
        super().__init__(self.reason)


def require(ok, code="Protocol", reason=None, effect="none"):
    if not ok:
        raise Refusal(code, reason, effect)


def string(value, low=1, high=256):
    if not isinstance(value, str) or "\0" in value:
        return False
    try:
        return low <= len(value.encode("utf-16-le")) // 2 <= high
    except UnicodeEncodeError:
        return False


def number(low=0, high=2**53 - 1):
    return lambda value: type(value) is int and low <= value <= high


def one(*options):
    return lambda value: value in options


def array(rule, low, high):
    return lambda a: isinstance(a, list) and low <= len(a) <= high and all(map(rule, a))


def record(optional=(), **fields):
    def matches(d):
        return (isinstance(d, dict) and fields.keys() - set(optional) <= d.keys() <= fields.keys()
                and all(fields[k](v) for k, v in d.items()))
    return matches


point = record(frame=string, x=number(0, 65536), y=number(0, 65536))
delta = number(-1000, 1000)
params = {op: record() for op in ("press", "toggle", "raise", "focus")}
params.update(
    menu=record(path=array(string, 1, 12)),
    set=record(text=lambda s: string(s, 0, 2048)),
    type=record(text=lambda s: string(s, 1, 2048)),
    chord=record(keys=array(lambda s: string(s, 1, 20), 1, 4)),
    click=record(point=point),
    scroll=record(["point"], dx=delta, dy=delta, point=point),
    drag=record(**{"from": point, "to": point}),
)


def intent(d):
    return (record(win=string, gen=string, ref=string, action=one(*params),
                   route=one("foreground", "background"), params=lambda _: True)(d)
            and params[d["action"]](d["params"]))


permit = record(call=string, epoch=number(), deadlineMs=number(1, 30000),
                approved=array(one("front", "consequence", "capture"), 0, 3))
args = dict(
    hello=record(clientBuild=string, platform=string), probe=record(),
    list=record(["app"], kind=one("apps", "windows", "displays"), app=string),
    tree=record(["maxNodes"], win=string, maxNodes=number(1, 500)),
    menus=record(win=string), locate=record(win=string, gen=string, point=point),
    capture=record(["crop"], target=record(kind=one("window", "display"), key=string),
                   crop=record(x=number(0, 65536), y=number(0, 65536),
                               w=number(1, 65536), h=number(1, 65536)),
                   maxPx=number(1, 4096), permit=permit),
    inspect=record(intent=intent), commit=record(ticket=string, permit=permit),
    pulse=record(epoch=number()),
    stop=record(epoch=number(), reason=one("abort", "user", "close", "fault")),
    close=record(),
)
request = record(v=number(1, 1), sid=string, id=number(1), ttlMs=number(1, 60000),
                 op=one(*args), args=lambda _: True)


def unique(pairs):
    result = dict(pairs)
    require(len(pairs) == len(result))
    return result


def parse(line):
    require(len(line) <= 65537 and line.endswith(b"\n"))
    try:
        msg = json.loads(line.decode("utf-8"), object_pairs_hook=unique)
        require(request(msg) and args[msg["op"]](msg["args"]))
    except (ValueError, RecursionError):
        raise Refusal("Protocol") from None
    return msg
