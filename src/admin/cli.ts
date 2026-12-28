import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { features } from "../features.ts";
import { installPreset } from "../guard/preset.ts";
import { applyMainFallback } from "../models/apply.ts";
import { isRecord } from "../core/private-files.ts";
import { autoSync, modelSettings, setDefaultModel } from "./models.ts";
import { doctor, renderChecks } from "./doctor.ts";

interface Installer {
  installTarball(
    tarball: string,
    home: string,
    engine?: string,
  ): Promise<unknown>;
  engineForUpgrade(tarball: string, root: string, current: string): string | undefined;
  activate(root: string, version: string, engine: string): Promise<void>;
}

export async function main(
  args: string[],
  root = join(homedir(), ".numaru"),
): Promise<void> {
  const agentDir = join(root, "agent");
  try {
    switch (args[0]) {
      case "doctor": {
        const checks = doctor({ root, modules: features });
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
            console.error(`WARN models: ${result.reason}`);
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
        const modulePath = fileURLToPath(import.meta.url);
        const source = join(
          dirname(modulePath),
          "../../../scripts/install/install.mjs",
        );
        const installed = join(
          dirname(modulePath),
          "../../../admin/install.mjs",
        );
        const installer = (await import(
          pathToFileURL(existsSync(source) ? source : installed).href
        )) as Installer;
        const engine = readFileSync(join(root, "engine-bin"), "utf8").trim();
        if (args[0] === "upgrade") {
          const at = args.indexOf("--from");
          if (at < 0 || !args[at + 1])
            throw new Error("Usage: nmr upgrade --from <bundle.tgz>");
          const bundle = args[at + 1]!;
          await installer.installTarball(
            bundle,
            dirname(root),
            installer.engineForUpgrade(bundle, root, engine),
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
        let mod: unknown;
        try {
          mod = await import(`../${args[0]}/cli.ts`);
        } catch (error) {
          // The feature is not part of this installation: say that, not a module path.
          if ((error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND")
            throw new Error(
              `The ${args[0]} feature is not part of this installation.`,
              { cause: error },
            );
          throw error;
        }
        if (!isRecord(mod) || typeof mod.main !== "function")
          throw new Error(`${args[0]} administration is unavailable.`);
        await (mod.main as (args: string[], root: string) => Promise<void>)(
          args.slice(1),
          root,
        );
        break;
      }
      default:
        throw new Error("Unknown admin command.");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
