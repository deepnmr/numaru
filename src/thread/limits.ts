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

/** A chain is only bookkeeping: there is no limit on its hops, its messages or the sessions one turn reaches. */
export const chainLifeMs = 7 * day;
export const bucketSize = 8;
export const bucketRefillMs = 5 * second;
export const backlogMessages = 128;
export const backlogBytes = 1024 * 1024;
/** Room of the steering messages of a session, apart from the rest. */
export const steerMessages = 16;
export const steerBytes = 256 * 1024;
export const messageLifeMs = day;
/** How often an open session renews the messages it holds back. */
export const keepWaitingMs = messageLifeMs / 2;

/** Largest message of the tool; scripts may send up to `backlogBytes`. */
export const toolMessageBytes = 32 * 1024;
export const relayTextBytes = 32 * 1024;
export const readDefaultBytes = 128 * 1024;
export const readMaxBytes = 1024 * 1024;
/** Messages of a part that is read backward, and the most of any part. */
export const readTailItems = 60;
export const readMostItems = 200;
/** How far back one part looks once it has found something. */
export const readScanBytes = 1024 * 1024;
export const readErrorChars = 500;
/** Longest wait of a reader for the end of a turn. */
export const waitMostMs = 600 * second;
/** How long a session that shows no turn is watched before it counts as idle: a turn just asked for may not show yet. */
export const waitQuietMs = 3 * second;
export const waitLookMs = 250;

/** Events that wait for one reader that follows a session; past that the oldest go. */
export const followKept = 1024;
export const followersMost = 16;
export const followArgsChars = 200;
export const followTextChars = 4096;
/** How long `nmr thread follow` waits for a turn to end by default. */
export const followMostMs = 1_830 * second;
/** A session that went away without closing has this long to come back, in another process or the same one. */
export const followGapMs = 30 * second;
/** How often a reader looks whether another process has taken the session over. */
export const followLookMs = second;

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

/** How long a graceful close waits for the running turn by default, and at most. */
export const closeWaitMs = 30 * second;
export const closeMostMs = 600 * second;

export const hostIdleMs = 15 * 60 * second;
export const hostStartMs = 60 * second;
/** A question of a session without a screen that nobody answers is taken back after this time. */
export const hostQuestionMs = 10 * 60 * second;

/** The engine cuts a session message at 65536 characters. */
export const injectionChars = 60_000;
