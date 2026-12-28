import type { FeatureModule } from "./contract.ts";
import { waiting } from "./core/waiting.ts";
import { instructions } from "./instructions/index.ts";
import { guard } from "./guard/index.ts";
import { models } from "./models/index.ts";
import { todo } from "./todo/index.ts";
import { memory } from "./memory/index.ts";
import { memoryJob } from "./memory/jobs.ts";
import { skills } from "./skills/index.ts";
import { ask } from "./ask/index.ts";
import { delegate } from "./delegate/index.ts";
import { workers } from "./workers/index.ts";
import { team } from "./team/index.ts";
import { graph } from "./graph/index.ts";
import { teamMember } from "./team/member.ts";
import { flow } from "./flow/index.ts";
import { aside } from "./aside/index.ts";
import { codetools } from "./codetools/index.ts";
import { web } from "./web/index.ts";
import { browser } from "./browser/index.ts";
import { image } from "./image/index.ts";
import { screen } from "./screen/index.ts";
import { background } from "./background/index.ts";
import { goal } from "./goal/index.ts";
import { ulw } from "./ulw/index.ts";
import { kibitzer } from "./kibitzer/index.ts";
import { herdr } from "./herdr/index.ts";
import { thread } from "./thread/index.ts";
import { upper } from "./upper/index.ts";
import { admin } from "./admin/index.ts";

/** Every feature of numaru, in setup order. A feature may use services of the ones before it. */
export const features: readonly FeatureModule[] = [
	waiting,
	instructions,
	guard,
	models,
	todo,
	memory,
	skills,
	ask,
	delegate,
	workers,
	team,
	graph,
	flow,
	aside,
	codetools,
	web,
	browser,
	image,
	screen,
	background,
	goal,
	ulw,
	kibitzer,
	herdr,
	thread,
	upper,
	admin,
];

/** What a worker process runs with: the tools for the work itself and the guard, nothing that leads others. */
export const workerFeatures: readonly FeatureModule[] = [waiting, instructions, guard, memory, skills, codetools, web, teamMember];

/** What a background job over the memory runs with: the guard and its one task. */
export const memoryJobFeatures: readonly FeatureModule[] = [waiting, guard, memoryJob];

/** Services published to the layers above numaru through `api.use("numaru")`. */
export const publishedServices: readonly string[] = [
	"models",
	"todo",
	"memory",
	"skills",
	"delegate",
	"workers",
	"team",
	"goal",
	"threads",
	"sessions",
	"sessionModel",
];
