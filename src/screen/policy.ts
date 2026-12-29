import { resolve } from "node:path";
import type { Ui } from "../contract.ts";
import type { Output, Item, Intent } from "./wire.ts";
import { plainActions } from "./reading.ts";
const forbiddenApps = new Set([
  "dev.warp.warp-stable",
  "dev.warp.warp-preview",
  "co.zeit.hyper",
  "com.apple.scripteditor2",
  "com.apple.automator",
  "com.apple.keychainaccess",
  "com.apple.passwords",
  "com.bitwarden.desktop",
  "com.1password.1password",
  "com.agilebits.onepassword7",
  "com.mitchellh.ghostty",
  "net.kovidgoyal.kitty",
  "org.alacritty",
  "com.github.wez.wezterm",
  "org.kde.konsole",
  "com.apple.terminal",
  "com.googlecode.iterm2",
  "com.apple.shortcuts",
  "com.apple.securityagent",
  "com.apple.systempreferences",
  "cmd.exe",
  "powershell.exe",
  "pwsh.exe",
]);
const sensitiveName =
  /(?:^|[.:_ -])(?:warp(?:-?terminal|[-.]stable|[-.]preview)?|ghostty|hyper(?:term)?|kitty|alacritty|wezterm|konsole|xterm|cmd\.exe|powershell|pwsh|script.?editor|automator|keychain.?access|bitwarden|1password|onepassword|agilebits|keepass|strongbox|dashlane|lastpass|proton.?pass|passwords|암호|키체인|스크립트편집기)(?:$|[.:_ -])/i;
export function promptField(value: string, limit = 160) {
  const plain = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
  return JSON.stringify(
    plain.length > limit ? plain.slice(0, limit) + "…" : plain,
  );
}
export function blocked(label: string) {
  return /password|secure.?text|terminal|iterm|console|shell|run.?dialog|command.?prompt|system.?settings|systempreferences|security|permissions?|privacy|developer.?tools|protected.?document|암호|비밀번호|실행.?창|터미널|보안|권한|개인정보/i.test(
    label.normalize("NFKC").replace(/[\s\p{Cf}]+/gu, ""),
  );
}
export function checkTarget(app: Item) {
  if (
    !/^(mac|linux|win):[a-zA-Z0-9_.-]+:[a-zA-Z0-9_.-]+$/.test(app.key) ||
    !app.name ||
    forbiddenApps.has(app.key.split(":").at(-1)!.toLowerCase()) ||
    [app.name, app.key].some((x) =>
      sensitiveName.test(x.normalize("NFKC").replace(/\p{Cf}/gu, "")),
    ) ||
    blocked(app.name + " " + app.key)
  )
    throw Error("PolicyBlocked");
}
export function classify(
  intent: Intent,
  target: Output["inspect"],
  previous?: string,
) {
  const text = [
    target.role,
    target.name,
    ...(target.path ?? []),
    ...target.risk,
    ...(Array.isArray(intent.params.path) ? intent.params.path : []),
    ...(intent.action === "action" ? [String(intent.params.name)] : []),
  ]
    .join(" ")
    .normalize("NFKC")
    .replace(/[\s\p{Cf}]+/gu, "");
  if (
    blocked(text) ||
    target.risk.some((r) => r !== "consequence") ||
    !target.proof ||
    target.proof === "unknown" ||
    intent.route !== target.route ||
    intent.win !== target.win
  )
    throw Error("PolicyBlocked");
  if (
    intent.action === "chord" &&
    !/^(?:shift,)?(?:enter|return|backspace|tab|left|right|up|down|space|escape)$|^(?:command|control),s$/i.test(
      (intent.params.keys as string[]).join(","),
    )
  )
    throw Error("PolicyBlocked");
  if (
    ["raise", "focus", "chord", "type", "click", "drag"].includes(
      intent.action,
    ) &&
    intent.route !== "foreground"
  )
    throw Error("BackgroundUnavailable");
  return (
    /consequence|buy|purchase|sell|pay|transfer|send|submit|post|publish|delete|remove|erase|empty|trash|save|overwrite|allow|install|order|checkout|share|reply|confirm|authorize|approve|구매|구입|판매|지불|결제|송금|이체|전송|보내|게시|삭제|제거|지우|비우|저장|덮어쓰|확인|승인|설치|공유|허용|주문|답장/i.test(
      text,
    ) ||
    /^(ok|yes|예|네)$/i.test(target.name.trim()) ||
    (["press", "toggle", "menu", "click", "drag"].includes(intent.action) &&
      !/[\p{L}\p{N}]/u.test(target.name)) ||
    intent.action === "chord" ||
    (intent.action === "action" && !plainActions.includes(String(intent.params.name))) ||
    (intent.action === "set" &&
      previous !== undefined &&
      previous !== "" &&
      previous !== intent.params.text) ||
    /[\p{Cc}\p{Zl}\p{Zp}]/u.test(String(intent.params.text ?? ""))
  );
}
export function demand(probe: Output["probe"], action: string) {
  const code =
    probe.blockedReason ||
    (!probe.local
      ? "RemoteSession"
      : !probe.display
        ? "NoDisplay"
        : probe.lock === "locked"
          ? "Locked"
          : probe.lock !== "unlocked"
            ? "LockUnknown"
            : !probe.stopReady
              ? "StopUnavailable"
              : "");
  if (code) throw Error(code);
  const missing = probe.rights.filter(
    (r) =>
      r.state !== "granted" &&
      (action === "status" ||
        (action === "capture"
          ? r.name === "recording"
          : r.name === "accessibility")),
  );
  if (!probe.holder || probe.holder === "unknown") throw Error("HolderUnknown");
  const required =
    action === "capture"
      ? ["recording"]
      : action === "status"
        ? ["recording", "accessibility"]
        : ["accessibility"];
  if (required.some((name) => !probe.rights.some((r) => r.name === name)))
    throw Error("PermissionDenied: missing permission state");
  if (missing.length)
    throw Error(
      "PermissionDenied: " +
        missing
          .map((r) =>
            // Linux helpers give a whole sentence; there is no settings pane to point at.
            probe.holder.startsWith("Linux ")
              ? r.name + ": " + r.setting
              : "Enable " +
                r.setting +
                " for " +
                probe.holder +
                " in System Settings > Privacy & Security, then restart " +
                probe.holder +
                ".",
          )
          .join(" "),
    );
}
export async function answer<T>(
  question: Promise<T>,
  signal: AbortSignal,
  ms = 30000,
): Promise<T> {
  if (signal.aborted || ms <= 0) throw Error("ConsentRequired");
  let cancel: () => void = () => {};
  let timer: NodeJS.Timeout | undefined;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(Error("ConsentRequired"));
    timer = setTimeout(cancel, ms);
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([question, stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}
// These grants belong only to this process and configuration root.
const processGrants = new Map<string, Set<string>>();
export class Permissions {
  private allowed = new Set<string>();
  private root: string;
  reset() {
    this.allowed.clear();
  }
  constructor(root: string) {
    this.root = resolve(root);
  }
  async allow(app: Item, what: string, ui: Ui, signal: AbortSignal) {
    checkTarget(app);
    if (processGrants.get(this.root)?.has(app.key)) return;
    if (ui.hasUI && this.allowed.has(app.key)) return;
    if (!ui.hasUI) throw Error("ConsentRequired");
    const result = await answer(
      ui.select(
        "Allow all screen actions (now: " +
          promptField(what) +
          ") in " +
          promptField(app.name) +
          "?\nVerified ID: " +
          app.key +
          "\nSensitive actions still require confirmation. No grants are saved to disk.",
        ["this session only", "allow until nmr exits", "refuse"],
      ),
      signal,
    );
    if (signal.aborted) throw Error("Stopped");
    if (result === "this session only") this.allowed.add(app.key);
    else if (result === "allow until nmr exits") {
      let grants = processGrants.get(this.root);
      if (!grants) processGrants.set(this.root, (grants = new Set()));
      grants.add(app.key);
    } else throw Error("ConsentRequired");
  }
}
