"""One GET with the TLS and HTTP/2 fingerprint of a real browser, through curl_cffi.

Reads {"url", "impersonate", "headers", "timeout"} as JSON on stdin and writes one JSON object to stdout:
{"status", "url", "headers", "cookies", "text"} or {"error"}. Runs on Python 3.9 and newer.
"""
import json
import sys


def main():
    request = json.load(sys.stdin)
    try:
        from curl_cffi import requests as browser_like
    except ImportError:
        json.dump({"error": "curl_cffi not installed"}, sys.stdout)
        return
    try:
        response = browser_like.get(
            request["url"],
            impersonate=request.get("impersonate") or "chrome",
            headers=request.get("headers") or {},
            timeout=request.get("timeout") or 25,
            allow_redirects=True,
        )
    except Exception as error:  # every failure of one attempt is data for the trace, not a crash of the chain
        json.dump({"error": "%s:%s" % (type(error).__name__, str(error)[:200])}, sys.stdout)
        return
    try:
        cookies = {cookie.name: cookie.value for cookie in response.cookies.jar}
    except Exception:
        cookies = dict(response.cookies or {})
    json.dump(
        {
            "status": int(response.status_code or 0),
            "url": str(response.url),
            "headers": {key.lower(): value for key, value in dict(response.headers).items()},
            "cookies": cookies,
            "text": response.text or "",
        },
        sys.stdout,
    )


if __name__ == "__main__":
    main()
