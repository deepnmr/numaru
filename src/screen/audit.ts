import type { ToolContext } from "../contract.ts";
export function audit(
  context: ToolContext,
  action: string,
  route: string,
  stage: "attempt" | "end",
  result: string,
  approved: string[],
  effect: string,
  released: boolean,
) {
  context.session.entries.append("numaru:screen", {
    time: new Date().toISOString(),
    call: context.toolCallId,
    action,
    route,
    stage,
    result,
    approved: [...approved],
    effect,
    released,
  });
}
