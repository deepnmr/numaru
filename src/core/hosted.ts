const hostedVariable = "NUMARU_THREAD_HOSTED";
const skillsVariable = "NUMARU_THREAD_SKILLS";
const openerVariable = "NUMARU_THREAD_OPENED_BY";

export const hostedVariables = { hosted: hostedVariable, skills: skillsVariable, opener: openerVariable } as const;

export interface HostedStart {
  skills: string[];
  openedBy: string | undefined;
}

const kept = Symbol.for("numaru.thread.hosted");

/** What this process was started for. Read once and taken out of the environment: programs it starts are no such sessions. */
export function hostedStart(): HostedStart | undefined {
  const memory = globalThis as unknown as Record<symbol, HostedStart | undefined>;
  if (process.env[hostedVariable]) {
    const skills: unknown = JSON.parse(process.env[skillsVariable] ?? "[]");
    memory[kept] = { skills: Array.isArray(skills) ? skills.filter((name): name is string => typeof name === "string") : [], openedBy: process.env[openerVariable] || undefined };
    delete process.env[openerVariable];
    delete process.env[hostedVariable];
    delete process.env[skillsVariable];
  }
  return memory[kept];
}
