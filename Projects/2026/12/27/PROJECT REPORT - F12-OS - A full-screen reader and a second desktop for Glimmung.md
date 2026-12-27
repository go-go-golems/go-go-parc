---
title: "F12-OS: A full-screen reader and a second desktop for Glimmung"
aliases:
  - F12-PAPER report
  - Glimmung Apps and Blocks
tags:
  - project
  - operating-systems
  - user-interfaces
  - keyboards
  - javascript
status: active
type: project
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# A full-screen reader and a second desktop for Glimmung

On the Framework Laptop 12, pressing Meta and Escape can change a chapter of a book into a text console. The chapter belongs to a program running in a browser. The console belongs to the kernel. If the browser stops processing input, the same keys must still reach the console. Where should the computer keep the record of which screen comes next?

This question came up while implementing Paper, a second graphical interface for Glimmung. Glimmung runs directly on this laptop. Its kernel handles devices and assigns input to programs. Much of the operating system consists of JavaScript services. A service can answer a request, announce an event and supply a web page. The laptop's own browser displays those pages, and a browser on another computer can use the same services.

![Chapter 12 on the Framework panel](../../../../Attachments/f12-paper-panel-apps.png)

*The laptop's screen capture from run 53, generation 3. The drive drawing came from the supplied design. The chapter came from the Library service on the laptop. The capture endpoint returned 960 × 600 pixels.*

## What should occupy the screen?

The first implementation followed the Mine layout in the supplied Glimmung project. It put two progress boards on the left, the current processor load in the middle, and the chapter list on the right. Eight processor indicators ran across the lower left. That arrangement answers several useful questions at once. It also gives a reader the chapter title and a list of sections without a single paragraph of the chapter.

![The first working Paper layout](../../../../Attachments/f12-paper-panel.png)

*Generation 2, captured on the laptop. The board counts, task percentages and processor states are observations from this particular run.*

After trying the keyboard cycle, Manuel asked to reduce the amount of tooling and use the Apps and Blocks designs. The new starting point is one full-screen program. The bottom row changes programs. Escape opens Blocks, where the user can select a program by its picture or current reading. Windows retains the earlier layout. Classic returns to the original desktop.

The difference is measurable in the document structure. In the first version the desktop creates five pane headers, five pane bodies and two navigation bars for Mine. The revised view creates one application body and one row of choices. The chapter now has room for a column of prose alongside an illustration. Maximizing the original Library pane would have enlarged the index. It would still have required a separate action to read the text.

## One key sequence, two decisions

A key press arrives at the kernel before a browser receives a keyboard event. In `kernel/keys.c`, the function `key_turn` distinguishes a press from a release and records the modifier keys. The keyboard can interchange Caps Lock and Escape. The code determines whether the incoming key belongs to that pair before applying the interchange. The screen shortcut therefore remains available with either key.

The kernel already knows whether the graphical desk or the text console is in front. Paper adds one bit of information about the last request sent by the keyboard. Starting with Classic in front, three distinct presses produce the following sequence.

| Press | Work done in the kernel | Expected display |
| --- | --- | --- |
| First | Set the Paper flag and publish `{"show":true}` | Paper in the current browser |
| Second | Switch the canvas to text, clear the flag and publish `{"show":false}` | Text console |
| Third | Switch the canvas to graphics and publish `{"show":false}` | Classic |

Here is the first branch of `switch_view` from commit `1feb7e7`.

```c
if (!plain && canvas_desk() && !paper) {
    paper = 1;
    msg_event("keys.paper", "{\"show\":true}", 13);
    return 1;
}
```

The last argument counts the bytes of the JSON object. The C string includes a terminating zero, which the event omits. The false form takes fourteen bytes. The desk service receives `keys.paper` and emits its own event, `desk.paper`. The shared page module subscribes to named events through the existing HTTP event stream. Only the embedded browser installs this particular listener. A remote browser can open Paper independently with its own button.

The ordering matters. The kernel sets the flag before sending the request. Even if a slow page never displays Paper, the next press proceeds to `canvas_switch` in `kernel/canvas.c`. Control Shift Escape takes that path immediately. A page-only shortcut would depend on the page continuing to execute.

A keyboard can send repeated press events while a key remains down. The `dropped` flag consumes those repeats through the release. The code also sends releases for held modifiers to the previous input recipient. Without that step the previous recipient could remember Meta as pressed after input had moved elsewhere.

The flag records the last keyboard request. Clicking a browser button does not update it. This distinction explains why the first press after opening Paper with the mouse can request the view that is already visible. The three-press test started in Classic.

## What happens to the other windows?

Classic embeds applications in frames. Replacing the whole document on every switch would discard local state in those frames. Instead, `showPaper` in `js/services/desk/ui/desk.js` loads the new module on first use. It records the requested visibility before waiting for the import. A request to hide Paper can arrive during that wait. When the import finishes, the function checks whether the view is still wanted.

There are three separate kinds of visibility to account for.

1. **Browser painting.** A body class hides the Classic window area and its controls. The frame documents remain mounted.
2. **Keyboard focus.** The inactive regions become inert. Opening Paper moves focus into it. Closing it returns focus to the Paper button.
3. **Native composition.** Some programs supply their own pixels. The desk normally reports their rectangles to the compositor. In Paper, `look()` in `programs.js` returns an empty layer list and zero focus. The recorder's `tilesNow()` likewise reports no visible Classic tiles.

The third step follows from the implementation of Glimmung's display. Browser styling alone cannot remove a layer that the kernel draws separately. A desktop that draws every pixel in a single browser document would have only the first two issues.

## Reading a chapter while another request is outstanding

The book service separates a table of contents from chapter text. The first request below supplies the list of chapter identifiers. The second produced 123,787 characters on the test machine.

```json
["book","f12"]
```

```json
["read","f12","ch12"]
```

The page passes each encoded array to `run(line, "library", "call")` in `js/www/ui.js`. The underlying request is an HTTP POST to `/services/library/call/eval`. The response contains an indication of success and the result or an explanation of the failure.

The simplified reader treats the first two groups of text as the source identification and chapter heading. It uses the title from the contents, separates the remaining passages at blank lines and converts heading markers to headings. It inserts text nodes. The colored marks in the opening paragraph identify the first appearance of a small set of technical terms. The drawing of the drive belongs to Chapter 12. Other chapters use the book illustration. The complete reader remains available for interactive material.

Consider pressing Next and then Previous before either request has completed. The selection now says Chapter 12. The network may still return Chapter 13 last. A single shared target for both responses would allow the older request to overwrite the current text.

```text
pick(chapter)
    make an article with its own empty text container
    replace the current article with this article
    request the chapter
    fill the container created by this invocation
```

The function `pick` in `paper-apps.js` retains a reference to the container it created. After another selection that container belongs to a detached article. Filling it has no effect on the visible document. This arrangement avoids a request counter. It still spends time receiving and processing an obsolete response.

The browser check goes forward, then back, and looks for the PCI address 01:00.0 in the opening paragraph. A check of the title alone would pass before any chapter text arrived. The test exercised quick consecutive selections. It did not force every possible order of network completion.

## What a block measures

![Blocks with current values from the F12](../../../../Attachments/f12-paper-blocks.png)

*Headless Chromium at 1440 × 900 using the services of generation 3. This capture documents the browser layout. The laptop capture above documents the panel.*

The hardware block counts records with a positive numeric identifier and state `proved`. On this run there were 45. The other six partial results and one unproved result account for the rest of the 52 pieces. The software block uses the state `works`. These are different classifications maintained by the corresponding services.

The Tasks number needs a unit. A sample from `tasks.shares()` includes `busy`, `out` and the interval `over`. Once an interval exists, the display computes

```text
percent of one processor = round(100 × (busy + out))
```

The program rows use their individual shares. The Blocks view sorts the rows by share and displays the first five. Dividing the headline by eight would express a different quantity, the fraction of the combined capacity of the eight logical processors. The caption states which quantity is shown. The processor count itself comes from `processors.read()`. In an early capture that call returned an empty array before the first sample. The screenshot check now waits for a numerical reading.

Ink and Notebooks have a different state lifetime. The desktop creates one canvas and one text area. Moving either node to a different parent preserves its current contents. Notebooks also attempts to save the draft using browser storage and labels the session when storage is unavailable. Ink has no persistent backing. Reloading the document discards the drawing.

## What the tests established

The host keyboard test reported 112 checks and zero failures. It substitutes the display calls, which makes a held key and an unanswered event easy to exercise. The physical test supplied evidence the host test could not provide. On generation 2, Manuel saw Paper, text and Classic in order. The keyboard code remained the same for generation 3.

The generation 2 log also recorded four occurrences of `split: the screen has no such lines`. The text tile service requested a region for its panels. The console reserves at least four rows after the top and bottom regions have been assigned. The log does not contain the requested dimensions or the framebuffer state at the call. A useful follow-up is to record those inputs together in `con_split` before drawing a conclusion about the cause.

Generation 3 loaded a 7,812,184-byte image over HTTP. The new kernel answered after 6.0 seconds. This measures a kernel handover. Opening an app within Paper needs no such handover. The saved boot image was left unchanged.

Three browser checks passed against the actual server. They covered the windowed workspace, calculator and drawing controls, a failed board request followed by Retry, preservation of a Classic frame and a draft, the route back to the complete reader, and navigation through Apps and Blocks. The first version of the Escape handler failed after a detail button replaced itself. Focus had fallen back to the document body. Registering the handler on the document for the duration of Paper fixed that case.

## Source and reproduction notes

The source paths below are relative to `book/kern/devloop` in the [F12 repository](https://github.com/wesen/2026-12-24--f12-os). The repository requires access. The figures in this report are embedded in the vault.

| Question | Starting point |
| --- | --- |
| Who receives the next key? | `kernel/keys.c`, `kernel/canvas.c`, `host/keystest.c` |
| How does the browser receive a request? | `js/services/desk/service.js`, `js/www/ui.js` |
| Which programs can draw over the browser? | `js/services/desk/ui/programs.js` |
| How do the two Paper layouts share state? | `js/services/desk/ui/paper.js`, `paper-apps.js`, `paper-tools.js` |
| Which measurements came from the laptop? | Run 53, generations 2 and 3 in `notes/hw-runs` at the repository root |

Ticket F12-PAPER contains the intern guide and the scripts that rendered the supplied designs and exercised the implementation. The keyboard change is in `1feb7e7`, the first working desktop in `834be76`, the full-screen revision in `2a77759` and the checked archive and panel captures in `f145233`.
