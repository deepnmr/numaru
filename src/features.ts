import type { FeatureModule } from "./contract.ts";
import { waiting } from "./core/waiting.ts";
import { instructions } from "./instructions/index.ts";
import { guard } from "./guard/index.ts";
import { models } from "./models/index.ts";
import { profile } from "./models/profile.ts";
import { todo } from "./todo/index.ts";
import { memory } from "./memory/index.ts";
import { memoryJob } from "./memory/jobs.ts";
import { skills } from "./skills/index.ts";
import { initDeep } from "./initdeep/index.ts";
import { ask } from "./ask/index.ts";
import { delegate } from "./delegate/index.ts";
import { workers } from "./workers/index.ts";
import { team } from "./team/index.ts";
import { graph } from "./graph/index.ts";
import { teamMember } from "./team/member.ts";
import { flow } from "./flow/index.ts";
import { claims } from "./claims/index.ts";
import { aside } from "./aside/index.ts";
import { format } from "./edits/format.ts";
import { comments } from "./edits/comments.ts";
import { codetools } from "./codetools/index.ts";
import { web } from "./web/index.ts";
import { xsearch } from "./web/x.ts";
import { browser } from "./browser/index.ts";
import { image } from "./image/index.ts";
import { screen } from "./screen/index.ts";
import { background } from "./background/index.ts";
import { goal } from "./goal/index.ts";
import { ulw } from "./ulw/index.ts";
import { kibitzer } from "./kibitzer/index.ts";
import { herdr } from "./herdr/index.ts";
import { thread } from "./thread/index.ts";
import { panel } from "./panel/index.ts";
import { feedback } from "./feedback/index.ts";
import { evidence } from "./evidence/index.ts";
import { upper } from "./upper/index.ts";
import { admin } from "./admin/index.ts";

/** Every feature of numaru, in setup order. A feature may use services of the ones before it. Hooks run in this order too: codetools checks an edited file after format has changed it. */
export const features: readonly FeatureModule[] = [
	waiting,
	instructions,
	guard,
	models,
	profile,
	todo,
	memory,
	skills,
	initDeep,
	ask,
	delegate,
	workers,
	team,
	graph,
	flow,
	claims,
	aside,
	format,
	comments,
	codetools,
	web,
	xsearch,
	browser,
	image,
	screen,
	background,
	goal,
	ulw,
	kibitzer,
	herdr,
	thread,
	panel,
	feedback,
	evidence,
	upper,
	admin,
];

/** What a worker process runs with: the tools for the work itself and the guard, nothing that leads others. */
export const workerFeatures: readonly FeatureModule[] = [waiting, instructions, guard, memory, skills, format, comments, codetools, web, xsearch, teamMember];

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
