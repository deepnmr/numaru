# Proof of states and flows

Points H12 to H19 of the list. No picture of a finished page shows them.

## 1. Which cases

Those the change can break, not all everywhere.

| Changed | Cases |
|---|---|
| something that reads: list, detail, count, status | held, failed; switch, if one can choose another item |
| something that writes: save, send, delete, sign in | held, failed, twice, come back |
| stored or restored: draft, choice, session, layout | come back |
| several steps | come back at each step, failed at the step that calls out, the first walk |
| only words, colors, distances | none; say so |

What is right comes from the table of states (`frontend`), the request or a rule of the product. What the build does today is no proof. Without a rule the point is UNVERIFIED, and you name the decision that is missing.

## 2. Hold, refuse, drop, press twice

`capture.mjs` does these at every width, in the first theme:

```bash
node DIR/scripts/capture.mjs --out <folder> --page orders=http://localhost:3000/orders \
  --flow 'list=held:/api/orders' --flow 'list-refused=failed:/api/orders' --flow 'list-lost=dropped:/api/orders' \
  --flow 'send=twice:/remind on table button' --flow 'send-refused=failed:/remind on table button'
```

- `<case>:<part of the address>`, and ` on <selector>` for a control that is pressed first. Without it the request of the page itself is meant.
- `held` gives a picture `pending` and one `settled`; `failed` answers with status 500; `dropped` cuts the connection; `twice` presses again at the same place while the first request is held.
- `requests` in the answer lists what left. More than one from `twice` stands under `problems` as "sent twice". "flow failed" means that no such request was seen: the case was **not** tried. Correct the address or the selector.
- The tool waits a fixed moment after each step. If a picture shows something half finished, take that case in the `browser` tool or a test of the project.

For a program that is no web page, let a small server of your own hold the answer.

## 3. Switch, and coming back

These depend on the page, so go through them with the project's browser tests or the `browser` tool.

**Switch.** Ask for A and hold the answer. Go to B and let it load. Now let A go. B's rows, B's choice, no message about A. That the last answer is on the screen proves nothing: A **is** the last answer.

**Come back.** When the action is over: reload (or quit and start), close and open, back and forward, the address in a new window. The same state, data and controls; nothing saved is missing, nothing discarded returns.

## 4. Look at three things

One does not replace another.

1. **Words and state:** title, count, chosen row, name of the button and whether it is off, what was typed, where the focus is. The turning sign, error, success and form of the step before are gone.
2. **What an eye sees:** in the window and not covered. "Visible" in a tool is also true for what is covered or transparent.
3. **What happened:** the requests, and the stored result. "Saved" on the screen is not saved. Read it again.

Read the choice, the input, the focus, the scroll position and the place of what one works on before, during and after. Two equal ends can hide a jump between them.

## 5. The way of a user

Use the controls people have. An address typed in, an event sent by a script, a click by force or a call to the interface of the server proves another way, and the fault often lies in the entrance you skipped.

**The first walk (H19).** At each step of the changed flow, as somebody who has never seen it: What do I do now? Where? What will this button do, judging by its name? Did it work? Write down what you would press **before** you press it. A control that does nothing, a result one has to unfold and a name that tells the machinery instead of the effect are faults. You report what the screen shows; do not invent what users felt.

## 6. Words of the report

- **EXECUTED**: you ran it and saw it. **TRACED**: you read it in the code. Only the first can be PASS.
- **UNVERIFIED**: could not be brought about or seen here. Say why and who can. It is neither PASS nor N/A.
- Say what it ran on: the built program, a development server or a sample page; prepared, imitated or real data. A held or refused answer is the condition of the case, so the case is EXECUTED. A success that a stand-in answered proves the stand-in: try it once against the real server, or write UNVERIFIED.
- Passed at the second try? The first failure stays in the report until its cause is known. Never lengthen a wait or loosen an expectation to make it pass.
- One cause seen on three screens is one fault with three places.
- Use data you made yourself. Do not send, pay, publish or delete anything real to reach a state; stop one step before and write UNVERIFIED. Clear away what you created.
