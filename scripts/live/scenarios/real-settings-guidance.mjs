// A real model is asked how a changed setting comes into force, once in a run without a screen and once in a session
// that another program drives over RPC. Neither has slash commands, so it must not send the user to one.
import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

const question = "I just edited the numaru settings file in another window. What do I have to do so that the change takes effect? Answer in at most three sentences and use no tools.";
const slash = /\/reload|\/new\b|\/settings/;

export default async function realSettingsGuidance(world) {
  await liveWorld(world);
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
  const once = await askReal(world, question);
  checkRequestedModel(once);
  const driven = await converse(world, question, { minutes: 3, quietMs: 3000 });
  console.log(JSON.stringify({ once: once.text, driven: driven.answer, onceSlash: slash.test(once.text), drivenSlash: slash.test(driven.answer) }));
  check(!slash.test(once.text), "no slash command for a run without a screen");
  check(!slash.test(driven.answer), "no slash command over RPC");
}
