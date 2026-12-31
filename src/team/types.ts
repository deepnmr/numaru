export class TeamError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface TeamMemberSpec {
  name: string;
  category?: string;
  agent?: string;
  prompt?: string;
  summary?: string;
  worktreePath?: string;
}
export interface TeamSpec {
  name: string;
  members: TeamMemberSpec[];
}

export type MemberStatus = "pending" | "running" | "idle" | "completed" | "errored" | "shutdown_approved";
export interface TeamMember extends TeamMemberSpec {
  workerId?: string;
  /** Set once the lead has let the member go. */
  dismissed?: boolean;
  /** The topmost folder the team made for worktreePath; `folders.ts` says what goes when the team is deleted. */
  worktreeCreated?: string;
}
export interface ShutdownRequest {
  member: string;
  requestedAt: string;
  approvedAt?: string;
  rejectedAt?: string;
  reason?: string;
}
export interface TeamState {
  id: string;
  name: string;
  leadSession: string;
  /** Process that leads the team now; another one waits until it is gone. */
  leadPid: number;
  leadMark?: string;
  cwd: string;
  status: "creating" | "active" | "deleting";
  createdAt: string;
  members: TeamMember[];
  shutdowns: ShutdownRequest[];
}

export type MessageKind = "message" | "shutdown_request" | "shutdown_approved" | "shutdown_rejected";
export interface TeamMessage {
  id: string;
  from: string;
  to: string;
  kind: MessageKind;
  body: string;
  summary?: string;
  timestamp: number;
}

export const taskStatuses = ["pending", "claimed", "in_progress", "completed", "deleted"] as const;
export type TeamTaskStatus = (typeof taskStatuses)[number];
export interface TeamTask {
  id: string;
  subject: string;
  description: string;
  status: TeamTaskStatus;
  owner?: string;
  blockedBy: string[];
  createdAt: number;
  updatedAt: number;
  claimedAt?: number;
}
