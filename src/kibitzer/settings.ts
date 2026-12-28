import type { EventCaps } from "./events.ts";

export interface Settings {
  enabled: boolean;
  maxItems: number;
  category: string;
  eventCaps: Partial<EventCaps>;
  sidecarMaxTokens: number;
  maxConcurrentWakes: number;
  toolBudget: number;
  queryExpansion: boolean;
  /** Other values for single projects, by the absolute path of the project folder. */
  projects?: Record<string, Partial<Omit<Settings, "projects">>>;
}

export const caps: EventCaps = { toolArgs: 400, resultHead: 600, assistant: 1500, prompt: 4000 };
export const defaults: Settings = {
  enabled: true,
  maxItems: 2,
  category: "quick",
  eventCaps: { ...caps },
  sidecarMaxTokens: 48000,
  maxConcurrentWakes: 2,
  toolBudget: 8,
  queryExpansion: false,
};

const cap = { type: "integer", minimum: 0, maximum: 20000 };
const properties = {
    enabled: { type: "boolean", description: "Watch the session and bring up stored notes that matter" },
    maxItems: { type: "integer", minimum: 1, maximum: 5, description: "Most notes one wake may bring up" },
    category: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: "Model category; without configured models the model of the session is used",
    },
    eventCaps: {
      type: "object",
      additionalProperties: false,
      properties: { toolArgs: cap, resultHead: cap, assistant: cap, prompt: cap },
    },
    sidecarMaxTokens: {
      type: "integer",
      minimum: 8000,
      maximum: 1000000,
      description: "Context budget; at 60% a fresh resident takes over",
    },
    maxConcurrentWakes: { type: "integer", minimum: 1, maximum: 16, description: "Wakes at once on this computer" },
    toolBudget: { type: "integer", minimum: 1, maximum: 64, description: "Read-only tool calls in one wake" },
    queryExpansion: { type: "boolean", description: "Let it add related words to its own note searches" },
};
export const schema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...properties,
    projects: {
      type: "object",
      additionalProperties: { type: "object", additionalProperties: false, properties },
      description: "Other values for single projects, by the absolute path of the folder",
    },
  },
};

export function effective(settings: Settings, cwd: string): Settings {
  const own = settings.projects?.[cwd];
  return own ? { ...settings, ...own, eventCaps: { ...settings.eventCaps, ...own.eventCaps } } : settings;
}
