// Questions that decide what may run or change. Only the person approves them; a chat or another program can only refuse.
// They are told apart by their titles: the engine asks "Allow <tool>?", numaru asks with the fixed titles below.
export const permissionTitles: ReadonlySet<string> = new Set([
  "Run shell command?",
  "Read with gh or curl?",
  "Change safety settings",
  "Execute this plan?",
  "Merge task changes?",
  "Send process input?",
  "Restore command monitor?",
  "Trust code tools for this workspace?",
  "Open file outside workspace?",
  "Open private network destination?",
  "Confirm browser action",
  "Share this capture with the model?",
  "Follow web redirect?",
  "Session history",
  "Start screen helper?",
  "Bring forward once?",
  "Confirm this action once?",
  "Check input",
  "Delete memory",
  "Remove the git lock?",
  "Start the memory over?",
  "Clear goal",
]);
const beginnings = ["Keep memory: "];
/** The label the engine offers on every question whether to trust a project. */
const distrust = "Do not trust";

export function decidesPermission({ title, options }: { title: string; options?: readonly string[] | undefined }): boolean {
  const first = title.split("\n", 1)[0]!.trim();
  return /^Allow \S.*\?$/.test(first) || permissionTitles.has(first) || beginnings.some((start) => first.startsWith(start)) || (options?.some((option) => option.startsWith(distrust)) ?? false);
}
