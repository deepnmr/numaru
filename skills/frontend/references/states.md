# States that tell the truth

For every screen that loads, saves, signs in, leads through steps or comes back after a reload. Pictures of a finished screen do not show these faults: the list that failed to load and says "nothing here", the error that stays after the second try worked, the answer for A painted over B.

## 1. The table, before the code

One line for each state the change can reach, in section 5 of `DESIGN.md` under the screen, or in your description of the change if there is no such file.

| State | Decided by | One sees | One can do | Requests | Never |
|---|---|---|---|---|---|
| not known yet | first answer is missing | the shape of the list | wait, leave | the read | "nothing here", 0 |
| not known, failed | read refused or lost | "The orders could not be loaded" where the list would be | **Try again** | none until then | the empty state, old rows as if they were new |
| empty | answer with zero rows | what will stand here | make the first one | none | an error |
| there | answer with rows | the rows | the main action | none | the last error, a turning sign |
| being saved | write sent | the form with what was typed, locked | cancel, if that is harmless | one write | a second write, "Saved" |
| not saved | write refused or lost | what was typed, and the cause beside it | try again, change it | none until then | an emptied form |

Often forgotten: a condition that is not met, waiting for another person, something that exists already, and success for some of several things.

The starting values of variables (`[]`, `0`, `null`, `false`) are not answers. Give "not known yet" a value of its own, for example `status: "loading" | "failed" | "ready"`, and draw by that one.

## 2. What is shown

- **Failed is not empty.** Nor is it zero, signed out or "not set up". Each of these is untrue and sends people the wrong way. A failed read always has a control beside it that reads again; "reload the page" in a sentence is not one.
- **The words fit the cause.** Something is missing: say what, and where to get it, without "try again", which cannot help. Someone else has to act: say who. It broke: say so and offer what may work.
- **All places change together.** Row, count, badge, button, title and message come from one stored fact. Once an action is over, its turning sign, its old error, its old success and its form are gone.
- **Hidden is hidden.** A class with `display: flex` or `grid` beats the attribute `hidden`: the message "could not be loaded" then stands above a list that did load. Put `[hidden] { display: none !important }` into the base styles; `<visual-qa>/scripts/measure.mjs` finds the rest.
- **Only the action is blocked,** not the page around it. Who may not add may still read.
- **What was typed stays** after every refusal, and the field to change is pointed out.
- **"Exists already" leads there,** to the thing itself.
- **Waiting ends:** in success, in failure, or after a time you set, with words and a way out.

## 3. What is sent

- **An answer belongs to its question.** Before you use one, compare: is this still the chosen item, and is this the latest request for it? If not, drop it silently. Store answers under the item they belong to.
- **One press, one request.** The handler itself refuses while one is on its way; a grey button alone is too late for a quick second press. After a refusal the way is free again.
- **Cancelled is not undone.** The server may have acted. After a cancel, a time limit or a lost answer, read again before you claim either.
- **Shown before it is confirmed?** Then a refusal takes back this one change and nothing that was changed since.
- **Leaving in between** either finishes the write or tells it on return.

## 4. Coming back

Reload; close and open; back and forward; the address opened directly; a second window; the connection lost and found. For each piece of state write down where it lives: server, address, storage of the browser, memory. What lives in memory only is gone after the first of these. Controls that need a connection say "connecting" instead of vanishing.

Data, progress, what the user chose or typed, and what is unfolded are separate values. When data is read again, choice, input, focus and scroll position stay, and what one is working on does not jump: keep the old rows with a small sign of progress, and keep room for the message that may come. For another item the old rows go at once.

## 5. Reading code for these faults

Follow one press through the handler, the stored state, the request, the answer and what is drawn.

| Look at | Fault |
|---|---|
| what start, success, refusal and cancel each set | a refusal that looks like an empty success; an old error beside a success |
| two requests whose answers change places | the old answer wins |
| clean-up of effects, timers, listeners | state outlives its screen |
| Enter, double press, paste, letters still being composed (Korean, Japanese, Chinese) | sent twice, or input lost |
| focus when a part disappears | focus nowhere; a window that cannot be closed |
| storage that is full or missing, another tab | different after a reload |
| dates, time zones, units on their way to the server and back | a value that changes; "none" becomes 0 |

Reading finds the cause. Only a run shows what stands on the screen: say which of the two you did.

## 6. Tests

Hold the answer, look, let it go, look again. For the old answer: ask for A, ask for B, answer B, answer A; the screen must show B. A stand-in that answers in order can never fail here. Wait for events, not for milliseconds. Put the fault back once and see the test fail for that reason. For pictures, `/visual-qa` holds, refuses and drops requests with `--flow`.
