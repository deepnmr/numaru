import type { FeatureModule } from "./contract.ts";
import { waiting } from "./core/waiting.ts";
import { instructions } from "./instructions/index.ts";
import { guard } from "./guard/index.ts";
import { models } from "./models/index.ts";
import { todo } from "./todo/index.ts";
import { memory } from "./memory/index.ts";
import { skills } from "./skills/index.ts";
import { ask } from "./ask/index.ts";
import { delegate } from "./delegate/index.ts";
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
	upper,
	admin,
];

/** Services published to the layers above numaru through `api.use("numaru")`. */
export const publishedServices: readonly string[] = [
	"models",
	"todo",
	"memory",
	"skills",
	"delegate",
	"goal",
	"sessions",
	"sessionModel",
];
