import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { installPreset } from "../guard/preset.ts";
import { applyMainFallback } from "../models/apply.ts";
import { isRecord } from "../core/private-files.ts";
import { visibleForTerminal } from "../core/terminal-text.ts";
import { configRootOf } from "../shared.ts";
import { autoSync, modelSettings, setDefaultModel } from "./models.ts";
import { doctor, renderChecks } from "./doctor.ts";
import { loadPart } from "../core/reinstall.ts";
import { launcherName, runLauncher } from "../core/launcher.ts";

interface Installer {
  installTarball(
    tarball: Buffer,
    home: string,
    engine?: string,
    options?: { allowUnsigned?: boolean; forward?: boolean },
  ): Promise<unknown>;
  engineForUpgrade(tarball: Buffer, root: string, current: string): string | undefined;
  activate(root: string, version: string, engine: string): Promise<void>;
}

/** The administration module of a feature; a missing one is named with how to put it back, not with a module path. */
export const adminPart = (name: string, load: (name: string) => Promise<unknown> = (part) => import(`../${part}/cli.ts`)): Promise<unknown> =>
  loadPart(`nmr ${name}`, () => load(name), "run the command again");

/**
 * The agent folder a session would use, and numaru's folder beside it: the one MITDOL_CODING_AGENT_DIR names, which
 * then holds everything itself, or `<root>/agent`. The programs stay in `root` either way.
 */
export function agentHome(root: string, env: NodeJS.ProcessEnv = process.env): { agentDir: string; configRoot: string } {
  const moved = env.MITDOL_CODING_AGENT_DIR?.trim();
  if (!moved) return { agentDir: join(root, "agent"), configRoot: root };
  const agentDir = resolve(moved === "~" ? homedir() : moved.startsWith("~/") ? join(homedir(), moved.slice(2)) : moved);
  return { agentDir, configRoot: configRootOf(agentDir) };
}

export async function main(
  args: string[],
  root = join(homedir(), ".numaru"),
): Promise<void> {
  const { agentDir, configRoot } = agentHome(root);
  try {
    switch (args[0]) {
      case "doctor": {
        // Only this command needs every feature; the others start without reading them.
        const { features } = await loadPart("nmr doctor", () => import("../features.ts"), "run the command again");
        const checks = doctor({
          root: configRoot,
          agentDir,
          modules: features,
          engine: (more) => runLauncher(join(root, "libexec", launcherName("nmr")), more),
        });
        console.log(
          args.includes("--json")
            ? JSON.stringify({ checks })
            : renderChecks(checks),
        );
        if (checks.some((check) => check.status === "FAIL"))
          process.exitCode = 1;
        break;
      }
      case "setup":
        installPreset({ agentDir });
        console.log("Permission preset installed.");
        break;
      case "models": {
        if (args[1] === "sync") {
          const automatic = args.includes("--auto");
          const result = await autoSync(agentDir, undefined, automatic);
          if (result.reason) {
            console.error(`WARN models: ${visibleForTerminal(result.reason)}`);
            if (!automatic) process.exitCode = 1;
          } else if (!automatic) console.log(`Models ${result.status}.`);
        } else if (args[1] === "apply") {
          const settings = modelSettings(agentDir);
          const list = settings.mainFallback ?? [];
          if (
            !Array.isArray(list) ||
            !list.every(
              (item: unknown): item is string => typeof item === "string",
            )
          )
            throw new Error("models.mainFallback: expected model list");
          applyMainFallback({ agentDir, list });
          console.log("Main fallback applied.");
        } else if (args[1] === "default" && args[2]) {
          const result = setDefaultModel(
            agentDir,
            args[2],
            args.includes("--force"),
          );
          console.log(
            `${result.changed ? "Default model set" : "Default model kept"}: ${result.model}`,
          );
        } else
          throw new Error(
            "Usage: nmr models sync [--auto] | apply | default <provider/id> [--force]",
          );
        break;
      }
      case "upgrade":
      case "rollback": {
        // The installer of this release, which was checked when it was installed; nothing beside it is asked.
        const installer = (await import(
          pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../../../admin/install.mjs")).href
        )) as Installer;
        const engine = readFileSync(join(root, "engine-bin"), "utf8").trim();
        if (args[0] === "upgrade") {
          const at = args.indexOf("--from");
          if (at < 0 || !args[at + 1])
            throw new Error("Usage: nmr upgrade --from <bundle.tgz> [--allow-unsigned]");
          const bundle = readFileSync(args[at + 1]!);
          await installer.installTarball(
            bundle,
            dirname(root),
            installer.engineForUpgrade(bundle, root, engine),
            { allowUnsigned: args.includes("--allow-unsigned"), forward: true },
          );
        } else {
          const previous = join(root, "previous-version");
          if (!existsSync(previous))
            throw new Error("No previous version to roll back to.");
          await installer.activate(
            root,
            readFileSync(previous, "utf8").trim(),
            engine,
          );
          unlinkSync(previous);
        }
        console.log(
          `Current version: ${readFileSync(join(root, "current-version"), "utf8").trim()}`,
        );
        break;
      }
      case "browser":
      case "thread":
      case "screen": {
        const mod = await adminPart(args[0]);
        if (!isRecord(mod) || typeof mod.main !== "function")
          throw new Error(`${args[0]} administration is unavailable.`);
        // The browser and the screen keep their files in numaru's folder; nmr thread still finds the agent folder below root.
        await (mod.main as (args: string[], root: string) => Promise<void>)(
          args.slice(1),
          args[0] === "thread" ? root : configRoot,
        );
        break;
      }
      default:
        throw new Error("Unknown admin command.");
    }
  } catch (error) {
    console.error(visibleForTerminal(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
