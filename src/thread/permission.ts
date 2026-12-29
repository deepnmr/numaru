// Questions that decide what may run or change. Only the person approves them; a chat or another program can only refuse.
// Every yes-or-no question is one: numaru and the engine ask confirm only before something happens. A choice is one when the
// engine asks "Allow <tool>?" or whether to trust a project, when numaru asks with a title below, or when the ask tool marks
// it as a question of approval by its header or by an option that approves.
export const permissionTitles: ReadonlySet<string> = new Set([
  "Run shell command?",
  "Read with gh or curl?",
  "Change safety settings",
  "Change numaru settings?",
  "Take back the settings change?",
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
  "Restore which backup?",
  "Clear goal",
]);
const beginnings = ["Keep memory: "];
/** The label the engine offers on every question whether to trust a project. */
const distrust = "Do not trust";
/** The ask tool puts the header before the question, as in "Approval: may I push?". */
const approval = /^(?:approval|authori[sz]e|승인|권한)\s*:/i;
const approving = /^(?:approve|authori[sz]e)(?![a-z])/i;

export function decidesPermission({ title, kind, options }: { title: string; kind?: string | undefined; options?: readonly string[] | undefined }): boolean {
  const first = title.split("\n", 1)[0]!.trim();
  return (
    kind === "confirm" ||
    /^Allow \S.*\?$/.test(first) ||
    permissionTitles.has(first) ||
    beginnings.some((start) => first.startsWith(start)) ||
    approval.test(first) ||
    (options?.some((option) => option.startsWith(distrust) || approving.test(option.trim())) ?? false)
  );
}
