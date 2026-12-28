import type { Api, JsonSchema } from "../contract.ts";
import { isRecord, readJsonFile } from "./private-files.ts";
import { repair, type Repaired } from "./schema.ts";

type Values = Record<string, unknown>;

export interface SettingsReader {
  /** The settings in use. Values the file holds but the schema refuses never get in. */
  get(): Values;
  /** What is wrong with the file now, and whether the settings from before that change are still in use. */
  problems(): { found: string[]; kept: boolean };
}

const readers = new WeakMap<Api, SettingsReader>();

/** The content of the file is wrong. A file or folder that is not safe to read has another text and stays an error. */
const wrongContent = (error: unknown) =>
  error instanceof Error &&
  (error as Error & { code?: unknown }).code === "LAYER_SETTINGS_INVALID" &&
  error.message.endsWith("invalid stored settings");

/**
 * Declares the settings and reads them so that one wrong value does not cost the rest. At the start wrong parts are
 * left out. A change that brings a new problem later is not taken over: the last settings stay in use.
 */
export function defineSettings(api: Api, schema: JsonSchema, defaults: Values): SettingsReader {
  api.settings.define(schema, defaults);
  let current: Values | undefined;
  let accepted: string[] = [];
  let state: { found: string[]; kept: boolean } = { found: [], kept: false };

  const stored = (): Repaired => {
    try {
      const parsed = readJsonFile(api.settings.path()) ?? {};
      const { value, problems } = repair(parsed, schema);
      return { value: value ?? {}, problems: problems.length > 0 ? problems : ["$: does not match the settings schema"] };
    } catch (error) {
      return { value: undefined, problems: [error instanceof Error ? error.message : String(error)] };
    }
  };
  const reader: SettingsReader = {
    get() {
      try {
        current = api.settings.get();
        accepted = [];
        state = { found: [], kept: false };
        return current;
      } catch (error) {
        if (!wrongContent(error)) throw error;
      }
      const { value, problems } = stored();
      const known = isRecord(value) && problems.every((problem) => accepted.includes(problem));
      const kept = current !== undefined && !known;
      if (!kept) {
        current = { ...defaults, ...(isRecord(value) ? value : {}) };
        accepted = problems;
      }
      state = { found: problems, kept };
      return current ?? defaults;
    },
    problems() {
      reader.get();
      return state;
    },
  };
  readers.set(api, reader);
  return reader;
}

/** The reader of a layer that has declared its settings with `defineSettings`. */
export function settingsOf(api: Api): SettingsReader {
  const reader = readers.get(api);
  if (reader === undefined) throw new Error("the settings are not declared yet");
  return reader;
}
