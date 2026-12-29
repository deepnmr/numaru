// The rules of the programming skill for oxlint: product copy without em dashes, and no suppression without its reason.
import emDash from "./em-dash.js";
import suppression from "./suppression.js";

const rules = { "no-em-dash-copy": emDash, "require-suppression-reason": suppression };

export default { meta: { name: "programming" }, rules };
