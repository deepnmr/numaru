/** Switches of the shell that make git read every path as another kind of pattern, or refuse `--literal-pathspecs`. */
const pathspecSwitches = ["GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS", "GIT_LITERAL_PATHSPECS"];

/** The environment for a git that only looks: no questions, no locks of its own, and paths read as numaru writes them. */
export function gitEnvironment(more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...more };
  for (const name of pathspecSwitches) delete env[name];
  return env;
}
