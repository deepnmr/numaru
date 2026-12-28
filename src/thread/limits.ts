// Fixed limits of the talk between sessions. None is a setting: a sender must not be able to raise its own budget.
const second = 1000;
const hour = 3600 * second;
const day = 24 * hour;

/** Total time one change waits for the write lock of another process. */
export const lockWaitMs = 25 * second;
/** A send gives up sooner, because somebody is waiting for its answer. */
export const sendLockWaitMs = 5 * second;
/** Pause before a change that ran into the lock limit is tried again in the background. */
export const lockRetryMs = 5 * second;

export const maxHops = 4;
export const maxChainMessages = 64;
export const chainLifeMs = 7 * day;
export const maxTargetsPerTurn = 16;
export const bucketSize = 8;
export const bucketRefillMs = 5 * second;
export const backlogMessages = 128;
export const backlogBytes = 1024 * 1024;
export const messageLifeMs = day;

/** Largest message of the tool; scripts may send up to `backlogBytes`. */
export const toolMessageBytes = 32 * 1024;
export const relayTextBytes = 32 * 1024;
export const readDefaultBytes = 128 * 1024;
export const readMaxBytes = 1024 * 1024;
export const readTailItems = 60;

export const keepMs = 30 * day;
export const sweepRows = 256;
export const sweepEveryMs = hour;

export const bindingTtlSeconds = 7 * 24 * 3600;
export const bindingMaxTtlSeconds = 366 * 24 * 3600;
export const bindingsPage = { usual: 50, most: 200 };
export const outboxPage = { usual: 100, most: 500 };
/** An answer that is still being handed over after this time belongs to a process that died. */
export const answerHandoverMs = 120 * second;

export const probeMs = 1500;
export const requestMs = 10 * second;
/** How often a session looks whether another process changed the store, in case a wake got lost. */
export const lookMs = second;
export const settleWaitMs = 250;
/** How often a held message looks whether the user has stopped writing. It has to be so twice in a row. */
export const draftLookMs = 300;
/** Time between sending a text and the turn it begins. */
export const submitMs = 1500;

export const hostIdleMs = 15 * 60 * second;
export const hostStartMs = 60 * second;
/** A question of a session without a screen that nobody answers is taken back after this time. */
export const hostQuestionMs = 10 * 60 * second;

/** The engine cuts a session message at 65536 characters. */
export const injectionChars = 60_000;
