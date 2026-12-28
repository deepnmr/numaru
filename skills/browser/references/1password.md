# Reading one item from an unlocked 1Password vault

Scope: the user has unlocked 1Password in a browser tab and asks for one value from it. Unlocking and signing in stay
with the user.

## Why only the existing tab works

The web app keeps the unlocked state in the tab's `sessionStorage`, not in cookies. Consequences:

| Action | Result |
|---|---|
| opening the vault in another tab | the sign-in page, although the unlocked tab is right there |
| navigating the unlocked tab elsewhere, reloading or closing it | locked until the user signs in again |

So: use the user's tab as it is, read, leave it in the same state. No new tab, no navigation, no reload "to fix" things.

```js
// ego-browser nodejs, only after the user asked for a value from their vault
const spaces = await listTaskSpaces();
console.log(spaces.filter((space) => space.ownership === "user"));
// following round, with the space the user confirmed:
const task = await claimTaskSpace("<name>");
const tabs = await task.tabs();
const vault = tabs.find((tab) => /my\.1password\.(com|eu|ca)\/(vaults|app)/.test(tab.url));
```

Claiming a user's space needs their request. Their page is never closed, and a refused claim is not repeated.

## Is it unlocked?

Judge by the address, not the title: the app changes the address and leaves the title, so an unlocked vault can carry a
sign-in title. Unlocked means the app path is in the address and the sign-in path is not. Take the address from
`task.tabs()` or `page.url()`.

## Other hands in the same window

Another person or program may use the window too:

- Clear the search field before typing (`page.fill(target, "")`). Typing alone extends whatever query is there and
  returns convincing results for the wrong term.
- Take the answer from the suggestion list under the field, not from the result grid, which may still show someone
  else's committed search. Reading the whole page mixes both.
- When done, leave the tab on the item list for whoever comes next.

## Locked

`await task.handOff()`, then tell the user: "Please unlock 1Password in this tab and tell me when it is open." Take the
space back and read again.

## Out of bounds

- Typing a master password or filling the sign-in form: never; only the account owner signs in.
- Reading more than the one requested value: never. Show it masked (`abcd…9fb0 (len 37)`) unless the exact text was asked
  for. No `evaluate` that gathers other secrets.
- Copying, injecting or reusing the session's cookies: never; the session is bound to device and tab and reuse sets off
  the account's protection.
- If you put anything on the clipboard, clear it afterwards.
