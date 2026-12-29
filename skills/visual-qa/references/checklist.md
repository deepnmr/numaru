# What to look at

Drawn from common platform guidelines, Apple's Human Interface Guidelines above all, and WCAG. `(phone)` is judged at 390, `(desktop)` for programs with a window of their own. Everything else applies everywhere. A design system of the project goes before this list where the two disagree, except for contrast, keyboard and target sizes.

For A9, B8, C4, E2, H5 and I3 `measure.mjs` has the numbers; its `defects` are a FAIL.

PASS needs a picture or a run that shows it. UNVERIFIED: could not be brought about or seen here, with the reason. N/A: the surface has nothing of the kind. Sizes and distances are read as computed values.

A13, B8, E7, F8, F9 and the lengths in A3 follow the craft floor of Impeccable (Copyright 2025 Paul Bakaus, Apache License 2.0), in other words and changed; see NOTICE.

## A. Layout
- A1 Content has a visible anchor: a grid or the middle. Nothing hangs lost in the upper left corner.
- A2 Backgrounds and scrolling areas reach the edges.
- A3 Margins are equal on both sides. Running text has 65 to 75 characters per line on the desktop and 45 or more on the phone.
- A4 (phone) Bars and content keep clear of notch, status bar and home indicator.
- A5 (phone) No column is reserved for a scroll bar.
- A6 One area scrolls at a time in one direction. What stays in place remains readable over what moves below it.
- A7 Edges line up; distances come from one scale.
- A8 What belongs together stands together, and controls have room.
- A9 At 390 one column without sideways scrolling. Nothing is cut off or overlaps at 1440 and 1920, with no content, long names and words without spaces, nor in the narrowest place the part can stand in with its longest Korean text.
- A10 One can see that something continues: a cut-off item, a fade, an arrow.
- A11 (desktop) Nothing important only at the lower edge of the window. The smallest size stays usable; the side column folds away.
- A12 (screens) Each changed region has its `Layout:` line. The pictures show that structure, `scrolling` names the element the line names, any other scrolling element lies inside it for content of its own, and nothing the line wants to avoid is there. No line at all for a changed layout is a FAIL.
- A13 The room above a heading is 1.5 times the room below it; the room between groups is twice the room within one. An exception written in `DESIGN.md` counts.

## B. Order
- B1 One main action per view, marked by its background. Others differ in style, not in size.
- B2 Actions that destroy look like it and are never what Enter triggers. Neither is Cancel.
- B3 Every view has a title that says what it is, not the name of the program.
- B4 The most important thing comes first in reading order.
- B5 One or two accent colors, and none for decoration. Bars stay quiet.
- B6 Weight, size and color make the levels of text, in both themes, with at most two typefaces.
- B7 (screens) It is what was decided: the main action is the one that stands out, first, second and third are seen in this order, all that must be there is there with a control of its own, and what was left out on purpose is absent. Nothing was decided for a screen that this work built: FAIL. Only looked at, not changed: N/A.
- B8 From heading to heading and down to body text each step is 1.25 times; smaller texts that lie closer differ in weight, color or case. No heading above 6rem, no letters closer than -0.04em, unless `DESIGN.md` names the exception.

## C. Text
- C1 Body text at least 17 points on the phone (secondary 15) and 14 pixels on the desktop. No thin weights when small.
- C2 No raw machine text: time stamps, internal numbers, names of constants. Times are relative and local.
- C3 Buttons say what happens; tabs are nouns; one way of capitalizing. A question is not answered with "OK".
- C4 Long text wraps or ends in an ellipsis, never through a letter. It holds at 200% zoom. No heading has four lines.
- C5 Korean, Japanese and Chinese break where one would pause (see the prompt of reviewer B).
- C6 Empty views and errors say what happened and what to do next, at the place, without blame.
- C7 Every field has a label that stays when one types; the example in it shows the format.
- C8 Numbers, errors, addresses and paths can be selected.

## D. Targets
- D1 For fingers at least 44 by 44 points (CSS pixels on the web) with 8 to 12 between them; for a mouse about 10 pixels more than the symbol.
- D2 (phone) The tab bar is about 49 points plus the safe area: symbol, one word, all tabs visible, the right one active.
- D3 Tool bars have at most three groups, the usual symbols for back and close, one main action at the end.
- D4 No dead strip between neighbouring buttons.

## E. Contrast and themes
- E1 Light and dark are both right. No bright picture glows in the dark one.
- E2 4.5 to 1 for text; 3 to 1 for large text, symbols and edges of controls. Also for examples in fields.
- E3 Color never carries the meaning alone.
- E4 One color means one thing everywhere.
- E5 Text over see-through areas is readable whatever lies below.
- E6 The theme follows the system; a switch also offers "system".
- E7 Second text on a colored ground is a shade of that color, not grey. Shadows fall downwards and are soft; no glow around cards that nobody asked for.

## F. Sameness
- F1 One set of symbols with one line weight. No emoji as a symbol.
- F2 Distances and corners from the scale. A corner within a corner is rounder by the distance.
- F3 A shared part looks the same everywhere; a repair is seen at every place that uses it.
- F4 The owner's logo and signs are there and unchanged, and nothing else advertises.
- F5 Chosen is a tint with a sign; focus is a ring. No colored bar on any side of a box and no accent outline on a card, for whatever reason; fields with a wrong value, tables and neutral lines are exempt.
- F6 Usual symbols for usual actions, in the usual places.
- F7 One sheet or bubble at a time. A bubble points at what it belongs to.
- F8 Chosen text, text cursor, visible scroll bars, focus ring, underlines and numbers in columns are designed, in both themes. Choose some text and enter a field for the picture.
- F9 Nothing from the drawer of generated pages: small labels above headings, symbols in tiles on rows of equal cards, a giant number nobody acts on, cards in cards, typewriter letters as decoration, badges without a state, advertising. What the request asked for by name passes.

## G. Motion
- G1 Every motion has a cause. Nothing moves for ever; nothing that does nothing reacts to the mouse.
- G2 Something that grows or moves goes from its old place to the new one, and back the same way. Nothing slides away under the pointer.
- G3 Input counts during a motion. Interrupting it does not make it jump.
- G4 With reduced motion, moving and zooming become a fade. Progress stays visible.
- G5 A press shows at once. A turning sign only after about a second. Progress is honest.
- G6 Nothing shifts after loading. The first thing one sees is the real view.
- G7 No flashing, no slow swaying of large areas.

## H. States
- H1 Empty, loading, failed and offline exist for every view. Empty offers the next step.
- H2 Loading shows the coming shape at once, and does not freeze.
- H3 Failures stand where they happened, with the reason. Success shows in the thing itself. No box for everyday matters.
- H4 A warning box names the situation in its title, has at most two short sentences, buttons that say what they do, and Cancel beside anything that destroys.
- H5 Every control has hover, pressed, focus and disabled. On and off differ by more than color. The box keeps its size in all of them, and neighbours do not move.
- H6 Everything that opens has a visible way out. Unsaved work is asked about.
- H7 Long work can be stopped; if that costs something, one is told before.
- H8 Permissions are asked for when they are needed, with the reason.
- H9 Signing in comes when it is needed and says what for and with what. Passwords are hidden and never filled in.
- H10 Search has one place, shows where it searches, and offers something before one types.
- H11 A setting says what "on" does. (desktop) The window is titled after the open section.

H12 to H19 are shown by flows, see `behaviour.md`.
- H12 What failed or is not there yet is never drawn as empty, zero or signed out. It has words of its own, and after a failure a control that tries again.
- H13 When an action is over, all places agree, and its turning sign, error, message and form are gone.
- H14 Every wait ends: success, failure, or a time limit with words and a way out.
- H15 A late answer changes only the item it was asked for.
- H16 It is the same after reload, reopening, back and forward, and by its address.
- H17 A second press while waiting sends nothing; after a refusal it sends again; who leaves in between loses nothing unannounced.
- H18 Choice, input, focus and scroll position survive when data is read again, and what one works on does not move.
- H19 Somebody new can tell at each step what to do, where, what the button will do, and whether it worked.

## I. Keyboard and access
- I1 Focus is visible on everything, follows the reading order, and never jumps by itself or onto something that destroys.
- I2 Escape closes the uppermost thing. Enter does the harmless main action. Known shortcuts keep their meaning.
- I3 Fields, buttons with only a symbol, and pictures with a meaning have names. The regions of the page are marked, and headings leave out no level.
- I4 Whatever a gesture does, a control does too.
- I5 What plays by itself can be stopped, and is silent.

## J. Platform
- J1 (desktop) The system's window frame; every action of the tool bar is also in a menu; tables sort by their heads.
- J2 (phone) Sheets instead of bubbles. The keyboard fits the field: digits, mail address, web address.

## Terminal programs
A9, B, C2 to C6, E1 to E4, G, H and I apply, and in addition:
- T1 At 80 columns and at the real width no line is wrapped by the terminal and no frame is broken.
- T2 Columns line up with Korean, Japanese and Chinese text and with emoji.
- T3 It is readable on a light and on a dark background and with colors turned off (`NO_COLOR`).
- T4 It redraws properly when the size changes, and leaves the terminal as it was.
