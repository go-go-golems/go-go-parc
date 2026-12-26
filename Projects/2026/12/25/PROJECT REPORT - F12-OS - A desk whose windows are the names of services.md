---
title: "F12-OS: A desk whose windows are the names of services"
aliases:
  - F12-DESK report
  - Start menu, arrangements and full screen in Glimmung
  - What a press near an edge means
tags:
  - project
  - operating-systems
  - window-system
  - input
  - pointer-events
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# A desk whose windows are the names of services

A window system has to answer three questions. What can be opened? Where does each window stand, and where was it yesterday? Whom does a press on the screen belong to? Desktop systems keep a separate mechanism for each: a database of installed applications, a session file with numbers of windows, and a dispatcher of input. This report describes a small desk that answers the first two from one fact, the name of a service, and it shows why the third became harder when a finger and a pen took the place of the mouse.

The desk belongs to *Glimmung*, a kernel for the Framework Laptop 12. Everything above the kernel is a **service**: a program with a name, with calls that other programs can use, and usually with a page of its own in HTML. One of these services is `desk`. Its page shows the pages of the others in frames, side by side, one above the other, or behind each other as tabs. A browser on another computer can show it, and so can the laptop itself, because an engine for HTML runs there as one more service.

> [!summary]
> - If a window is identified by a name that a person can write, then a layout is a small piece of text. It can be saved, sent, compared, and typed at a prompt, without a format of its own.
> - "Save" has a meaning only when the saved state and the present state are two values. If every movement is saved at once, there is no way back.
> - A wide invisible strip makes a narrow edge easy to catch, and takes every tap that was meant for the windows beside it. To look at the first 0.8 mm of the movement solves both.
> - A pen that is above the glass behaves like a mouse, and a pen that touches behaves like a finger. Its 260 reports a second become 60 events that contain all 260 places.
> - Each stage of testing found faults that the stage before could not show. The most serious one was found by a person, with the tenth touch.

**Status, 25 December 2026.** The start menu and the tiles are in use on the laptop. That a saved arrangement survives switching off has been shown in the simulator, with a card. What sections 5 to 8 describe, resizing and moving with a finger or the pen and the full screen, has passed its tests with pointers made by a program: in Chromium, in our own engine, and through a simulated kernel. **No hand has tried it on the glass yet.** The distances and times in those sections are therefore choices and not findings. The last section has a place for the result.

How the engine came to draw the desk on the laptop is told in [[PROJECT REPORT - F12-OS - A desktop drawn by a browser engine without a network]]. How other programs paint windows of their own is the subject of [[PROJECT REPORT - F12-OS - Who owns a picture that several programs paint]]. Both are assumed here only where a link says so.

## 1. A program that says where it belongs

Until this morning the desk had a row of buttons at its lower edge, one for each service. At 1400 points of width nine of the 22 did not fit. They could be reached by scrolling sideways, and nothing said so.

A start menu needs three facts about each program: its name, a sentence that says what it is for, and a group under which a person would look for it. The usual place for these facts is a separate file for each application, or a table inside the menu. Both have to be changed by somebody who thinks of it when a program is added.

In Glimmung a service already describes itself with a few words of JavaScript, and `doc` is one of them. It accepts an object, and other programs may read its fields:

```js
service("battery").doc({
  text: "Charge and voltage of the battery, read every two seconds.",
  group: "The machine",
});
```

So the menu needed no new word and no new file. Its rules stand in one function without any reference to a screen. It takes the kernel's list of services and gives groups:

```text
startMenu(services, typed):
    for each service:
        group = what it says, or
                "The system"   if its text came with the kernel, or
                "Sent by you"  if somebody has sent it
    if something was typed:
        one list, sorted by how well the service fits
            its name begins so > its name contains it > a word of its sentence does
    otherwise:
        the five known groups in a fixed order, then unknown ones, then "Sent by you"
```

The same function runs in the web page and in the kernel's own scripts, because the laptop has a second screen mode that shows only text. The two menus look different, and they have the same groups, the same order, and the same answer to a search.

![The start menu at the size that was chosen on the laptop. The groups come from the services themselves.](_assets/f12-desk-start-menu.png)

A group that nobody knows becomes a heading of its own. The alternative was a fixed list that refuses other words. A misspelled group would then have stopped a program from running for the sake of its place in a menu. With an open list the misspelling is visible at once, as a heading with one entry.

The first design also showed a green dot for each service that runs. All of them ran, so 28 dots carried no information. Now only the exception is marked: a service that waits or has failed says why, in words, before its description.

**What is wrong with it.** The rule fixed before the code said that the menu shows all services without scrolling in a window of 1400 × 900. That held for 25 services. With 36 it failed, and each sentence was cut to one line. Now there are about 60, the list is 1,152 points high in a space of 728, and it scrolls. The rule is broken, and the menu needs another answer for that number.

## 2. A window is a name

On most systems a window has a number that the system invents when the window opens. The number means nothing afterwards, so a program that wants to restore yesterday's windows has to describe each of them in some other way.

Here the window's identity is what it shows:

| Written | It is |
|---|---|
| `battery` | the page of the service `battery` |
| `inside battery` | the page that shows the service's own calls, its state and a prompt |
| `docs#ssd.health` | the page `docs`, at a certain place inside |
| `log 2` | one more window with the log |

A layout is then a tree with these names as its leaves:

```js
{
  row: ["battery", { column: ["shell", "log"], sizes: [2, 3] }],
  sizes: [1, 2],
}
```

`row` puts things beside each other, `column` one above the other, and `tabs` behind one another. `sizes` are shares and not points, so the same text fits a telephone and a monitor. Nothing else describes the desk. The service keeps this value, the page draws it, and a person can type it at the prompt:

```js
await services.desk.keep("Night", { row: ["battery", "log"] })
```

**One property of the drawing matters to everything that follows.** The tree is nested, and the page's elements are not. Every frame lies directly in one element, and is placed by coordinates that are computed from the tree. The reason is a rule of HTML: when an `<iframe>` is moved to another parent, its document is loaded again. A person who drags a window to another place would lose what they had typed in it. With a flat page the tree can change in any way, and a frame only gets other coordinates.

### Two windows with the same page

The name as identity has a price: `log` could exist only once. A person asked for two, one that shows lines about the network and one about USB. The answer is a number behind the name.

The number has two requirements that contradict each other. It must never change, because other screens may show the same layout and must mean the same window. And it should be small, because a person reads it. If "log" is closed and "log 3" stays, a title "log 3" for the only log is strange.

So there are two numbers. The one in the tree is fixed when the window opens. The one in the title is the window's place among those that are open now, and it is left out when there is only one. `log 3` is called "log 2" beside another one, and "log" when it is alone.

![Two windows with the same page. Each has its own filter, which stands behind the # of its address and is saved with the layout.](_assets/f12-desk-two-logs.png)

Two windows also showed what the pages had assumed. The log's page keeps old lines in the browser's own database, and asks at its start: "is there an entry for this kernel?" Two windows that open together both asked, both heard no, and could both have made one. The question and the entry are in one transaction now.

## 3. Saving needs two values

A **saved layout** is called an arrangement. The service kept arrangements already, and a memory card holds them while the laptop is off. Yet a person who used the desk asked to be able to save.

The storage was there. What was missing is visible in how it was used. Each movement of a window was written into the arrangement at once. Whoever opened a window for a minute had changed "Work" for good. When everything is saved all the time, the word "save" describes nothing that a person could do.

The correction is a second value:

| Value | It changes when | It is for |
|---|---|---|
| `saved` | somebody presses Save | the way back |
| `windows` | somebody moves, opens or closes a window | what every screen shows now |

If the two are the same, only the first is stored. If they differ, a dot stands behind the name, and there are two buttons: "Save again" and "As it was saved". Changing to another arrangement loses nothing, because `windows` is stored as well.

![An arrangement that has been changed since it was saved. This is a desk without a kernel behind it, as it is used for tests, so the pages have nothing to show.](_assets/f12-desk-arrangement.png)

Two values can be compared, and the comparison was harder than the storing. A person writes `sizes: [2, 3]`, and the page gives back `[0.4, 0.6]`. Which of several tabs is in front should not count as a change. Neither should the place inside a page, or reading a manual would mark the layout as changed. And the page must be able to tell its own drawing from a person's movement, since both end in the same function. For that, it remembers what came out of the tree directly after drawing it, and compares with that.

The three arrangements that come with the system cannot be replaced or renamed. Their windows can be moved, and "As it was saved" brings them back. So a newer kernel can bring newer ones, and nobody has to choose between two versions of "Work".

## 4. Four things a pointer can be

So far a press on the screen came from a mouse or a touchpad. In the evening came the wish to resize and move windows with a finger and with the pen.

HTML has one kind of event for all pointing devices, the **pointer event**. It says where something is, what it was (`pointerType` is `mouse`, `touch` or `pen`), how strongly it presses, and which buttons are held. A page that handles it need not know the device. The browser in between has to decide much, because the devices differ in what they can say:

| | has a place without touching | can hold a button | a movement usually means |
|---|---|---|---|
| mouse | yes | yes | nothing, or with a button: drag |
| finger | no | no | scroll |
| pen, above the glass | yes | yes | nothing |
| pen, on the glass | – | yes | scroll, or write |

A pen therefore becomes two things. Above the glass the program treats it as a mouse without a button: what lies below lights up. As soon as it touches, it is treated as a finger with pressure and tilt: it can press a button, and it can scroll a list. The button on its side is the right button of a mouse, and the eraser has a number of its own, 32. These two follow the standard, Pointer Events Level 3 (section 4.1.1).

The chain has four links, and each changes the form of the message:

```mermaid
flowchart LR
    A["touch controller:<br/>a report of 66 bytes"] --> B["driver:<br/>x 120.0 mm, y 79.2 mm"]
    B --> C["program with the engine:<br/>877.0 of 1920 points"]
    C --> D["page:<br/>pointermove,<br/>clientX 1169.4"]
```

The numbers are those of a real report. The glass is 262.7 mm wide, so 120.0 mm are 877.0 of 1920 points. The desk is shown at 75 %, and one point is 1/0.75 CSS pixels, which gives 1169.4. How the driver tells a pen and a finger from the resting hand is the subject of [[PROJECT REPORT - F12-OS - When a hand lies on the glass and a pen writes]].

## 5. 260 reports and sixty pictures

The pen reports its place up to 260 times a second. For each report the engine searches for the element below, applies styles and calls JavaScript. The panel shows 60 pictures a second. Three or four of these calls would work for the same picture.

Keeping only the newest place would be right for moving a window. For drawing it would be wrong, since four points of a curve would become one. The standard has an answer (section 10.1): an event can contain others. A page that moves something reads the event itself, which has the newest place. A page that draws calls `getCoalescedEvents()` and gets every place, each with its pressure.

The program keeps the movements that arrive between two pictures and delivers them together:

```cpp
void Strokes() {
  if (strokes.empty()) {
    return;
  }
  blink_pen(strokes.data(), strokes.size());
  strokes.clear();
  strokes_due = win_now() + 16'666'667;
}
```

Everything else that a hand can do calls this function first. Without that, a line would end before its last movements, because the lift would overtake them.

The rule before the measurement was: 260 reports in one second give at most 61 events, and no place is missing. The first version gave 63 to 66 events. Its pause was 16 ms, a common approximation of a sixtieth of a second, and 1000 / 16 is 62.5. With 16.67 ms there were 60 events in 1,002 ms, containing 260 places in their order.

A program that draws in a window of its own gets every report without joining. It has no engine that would work for each of them.

**Whose stroke is it?** Another program can take the whole screen, for example a sheet of paper for drawing, and give it back while the pen is still on the glass. The rest of that stroke would arrive in the desk as a press in the middle of nowhere. The rule is that a stroke belongs to whoever had the screen when it began, until the pen has lifted. If the desk itself loses the screen during a stroke, its page gets the event `pointercancel`, which means: treat this as if it had not been completed.

## 6. What a press near an edge means

The gap between two tiles is 8 CSS pixels wide. At 75 % on this panel that is 0.8 mm. A finger touches an area about ten times as wide.

The usual solution is an invisible element over the gap, some 9 mm wide, that takes the press. It would work here, and it would have a price. The outer 4 mm of every window contain scrollbars, buttons and the beginnings of lines. The invisible element would take all taps on them.

The question can be asked differently. At the moment of the press nobody can know what the finger wants. A fraction of a second later it is known, because the four things that it can want differ in their movement:

```mermaid
stateDiagram-v2
    [*] --> near: press within 4.5 mm of an edge
    near --> window: lifts, it was a tap
    near --> window: moves along the edge, it scrolls
    near --> edge: moves across, more than 0.8 mm
    edge --> done: lifts
    edge --> before: cancelled, the old size returns
```

So the desk does not take the press. It watches it, and shows with a grey line that an edge is near. The window gets the press as always. Only a movement *across* the edge decides otherwise, and then the edge turns black and follows.

![An edge that has been caught. The visible gap is 0.8 mm on the panel, and the finger that holds it began 3 mm beside its middle.](_assets/f12-desk-edge-held.png)

Three details decide whether this works.

**The desk must see presses in other documents.** Each window is a frame with a document of its own, and events inside a frame do not reach the page around it. All pages come from the same origin, so the desk may add listeners to each of them, in the phase before the page's own. For a page from elsewhere this would not be possible.

**Scrolling has to be refused in time.** The finger lies on a list when it takes the edge, and the engine would scroll that list. A page can refuse a movement by calling `preventDefault()` on the event `touchmove`. Our engine's surroundings had scrolled without looking at this answer. No page had refused before, so the fault had been there without consequence.

**A page may want the movement for itself.** A slider or a sheet for drawing says so with the style `touch-action`. The desk looks at the style of what was touched, and leaves such places alone.

Another complication lies in the coordinates. A touch belongs to the document in which it began, and its position is counted from the corner of that frame. While the edge moves, the frame moves too, and with it the zero point. So each event gets the position of the frame at this moment added, and the sizes change at most once for each picture. Without that, the edge would answer to its own movement.

**Moving a window** has the same conflict. The row of titles can be scrolled sideways with a finger. Here time decides instead of direction: after 0.35 s without movement, the finger holds the window, and the window's sign appears above the fingertip, where the finger does not cover it. The pen has no such conflict in the title row and moves the window at once.

In the check, ten of ten edges are caught at the first try by a finger that begins between 0 and 4 mm beside the middle, on both sides. A tap 3 mm beside an edge arrives in the window, and a movement along it scrolls. The numbers 4.5 mm, 0.8 mm and 0.35 s are assumptions about hands, and no hand has confirmed them.

## 7. The whole screen, and the way out

One window can have the whole panel, without bars and titles. A sign on the window, a key, or the page itself can ask for it. A page with a film asks with `requestFullscreen()`, a function that every browser has. Inside our engine nobody had answered this call until now.

The laptop's screen can be folded round, and then there is no keyboard. So the rule was that every way in has a way out that a finger can use: a swipe from the upper or lower edge of the screen, and a button that is visible for three seconds and again after a tap on the edge.

The first version laid two transparent strips over the page, 3 mm high, that waited for the swipe. The check covered both kinds of full screen. For a window that the desk had enlarged, it passed. For a page that had asked the browser itself, no swipe arrived. The strips were in the document, they were open and on top, and yet the browser named the page below when asked what lies at that place. Chromium 139 treated everything outside of the element with the full screen as **inert**: painted, but without events.

This is sensible from the browser's side, since nothing should come between a person and a film. For the desk it means that no element can wait there. The solution was already there from section 6. The desk listens in every document anyway, so it looks at *where* a press is and not at *what* it hits.

The two ways in would be easy to confuse, so one more distinction belongs here. A program with a picture of its own over the whole panel, such as the sheet for drawing, does not go through the desk at all:

| | A window with the whole screen | A picture of its own |
|---|---|---|
| Drawn by | a page, or a program in a window | one program alone |
| Menus of the desk above it | possible | none |
| From the program to the glass | with the next picture of the desk | at once |
| Good for | films, reading, a prompt | drawing by hand, a screensaver |

The start menu treats them alike. A service of the second kind names the call that opens it, again as a field of its `doc`. The menu makes this call only on the laptop's own screen. In a browser on another computer the same entry opens the service's page, or a click there would cover the panel in front of somebody else.

## 8. What each stage of testing could show

The same behaviour was tested in several places, from fast and artificial to slow and real. The table lists faults by the place that first showed them.

| Stage | What it showed first | Why not earlier |
|---|---|---|
| the desk's page in Chromium, without a kernel | the transparent strips that got no swipe | the logic was right; the browser's rule was unknown |
| the real kernel in a simulator serves the page | the keyboard was lost after opening a window | the page comes later than its frame; from a local disk both seem to come together |
| the same | the filter of the log replaced what had just been typed | the field was there after 40 ms, the script that belongs to it after 360 to 806 ms |
| the program with the engine in the simulator | it ended with "no answer to system call 143" | a library asks for a thread's priority only when it has to wait for a lock |
| a person at the laptop | after nine touches the desk felt no finger | every test had used small numbers for its fingers |

**The second and third** are one kind of fault. A page's parts arrive one after the other, and a person can act in between. The first idea for a repair was a longer wait in the test. That would have hidden a fault that a person can meet too.

**The fourth** has nothing to do with the desk. The engine is a program for Linux, and a thin layer answers the calls of Linux that it needs. A call that the layer does not know ends the program, which is a good way to find what is missing. This one is asked only when two threads meet at a lock, and it happened once in all runs.

**The last** is worth a closer look. The engine's surroundings had ten places for fingers, and used the finger's number as an index. The driver, however, gives every *touch* a new number, counting from the start of the system. Touches 0 to 9 fitted. From the tenth on, the desk ignored the finger without a word. Our tests gave their fingers the numbers 0 to 4, again and again. Each of them passed, and none could have failed. It came out on the evening of the first drawing, when the desk no longer reacted to five taps and the log showed them with the numbers 101 to 106.

A synthetic test repeats the assumptions of whoever writes it. This one contained an assumption that nobody had noticed: that the number of a touch is small. The question that would have found it is not "does a tap work?" but "what values can this number take in a day of use?"

A sixth fault did not come from the new parts, and an old check found it. For programs without the special call, the list of services got the field `opens: undefined`. The usual function that writes JSON leaves such a field out, and nobody notices. One address used a function of its own to print JSON in a readable form, and it failed at that word, for every service. The check of the start menu, written in the morning, also opens the page "look inside" of a service, and that page reads this address.

## 9. A new window asks for its place

*Added on 26 December 2026.*

A tree of tiles has many places for a new window: each of the four sides of each tile, and the tile itself, as a tab. Until the evening of 25 December the desk chose one. The new window went beside the one used last, on the longer side, and became a tab where there was no room. The rule is reasonable, and its result was often not what the person at the laptop wanted. Correcting it cost two movements: find the title, and drag it.

A better rule would guess right more often. Asking removes the guess, but a question usually costs more than it saves. It does not here, because the answer is a movement that the hand is able to make at once: the pointer has just pressed an entry of the menu, and one more press at the right place says everything.

The desk already had all the parts of this question in the function that drags a window: a mark over the place where the window would go, a word such as "left" or "as a tab", and the arithmetic from a position to a place in the tree. That function began with a pressed button. The work consisted mainly of separating the parts from this beginning:

```text
choose(window):
    if window is open:             show it, done
    if the desk is empty:          put it there, done
    if the screen is narrow:       the old rule, done
    goal = the place that the old rule would take
    repeat:
        draw the mark at goal
        pointer moved   -> goal = the place under the pointer
        arrow key       -> goal = the next side, or the next tile
        press or Enter  -> look the place up again in the tree of now
                           put the window there, done
        Esc, or a press outside, or a key with Ctrl or Alt -> nothing, done
```

Three lines in it are less obvious than the rest.

- **The old rule is still there, as the first goal.** Enter accepts it. A default that is shown before it acts can be corrected for the price of one movement. The same default, carried out at once, has to be undone first.
- **The place is looked up again at the end.** The layout belongs to a service, and several screens can show it. While one screen asks, another may close the tile that the mark is on. The answer would then name a tile that does not exist.
- **Each way out is written down.** While the desk asks, it takes every key and press of the page. A mode of this kind that lacks one exit is a desk that has stopped.

A window that a *program* opens is placed by the rule as before. The question is meant for a person who has just asked for something, and nobody else can answer it.

The same mark now also ends on the names of the saved arrangements and on a **+**, which makes an empty one. A window that is dropped on a name leaves its present arrangement and joins the other. Its page is loaded anew there, because a frame that is moved within a document begins again. The desk hands over the place inside the page, such as an open chapter. A sentence that was half typed into a field is lost.

The check of this part, 22 statements in a browser without the kernel, found a fault only after somebody had looked at its picture. The name of an arrangement should turn red while a window is above it, and the class for this was set, as the check confirmed. The background stayed white, since another rule of the style sheet was stronger, and the letters turned white too. The check now reads the colour that the browser computed. *A hand has not tried this part on the laptop's own screen yet.*

## 10. Ways not taken

- **A number for each window with the service beside it**, as in `{ id: 7, page: "log" }`. This is what a program would choose. A person has to write and read these layouts at a prompt, and `"log 2"` is shorter.
- **Every movement changes nothing until somebody saves.** A restart, or a second screen, would then lose the windows. The dot is a smaller disturbance.
- **Arrangements in the browser's own storage.** Every browser would have others, and the laptop's own screen none.
- **A wide invisible element over each edge.** It takes the taps.
- **A mode for touching, with wider gaps.** The laptop knows when it is folded round, so this would be possible. It would change the look of everything for the sake of the edges, and a person can use a finger also when the keyboard is there.

## 11. What holds elsewhere

- Let a program carry the facts about itself that a menu needs, and let the menu accept words that it does not know. An unknown word should cost a wrong place, never the program.
- If an identity can be written down by a person, storage, comparison and scripting follow without further formats.
- When users ask for "save" in a system that saves everything, look for the missing second value.
- When two meanings share a place, look for a difference in time or direction before giving the place to one of them.
- A pointer that hovers and a pointer that touches need different treatment, also when it is the same pen.
- Joining events must keep the order towards all other events and must not lose places that a page can want.
- Ask of each number that crosses a border between two programs how large it can become.
- Where a program has to guess what a person wants, show the guess and wait, if the answer costs one movement.
- Test a visible state by what is visible, such as the computed colour, and not by the name of the class that should cause it.

## 12. What is open

- **A hand on the glass.** Ten edges with a finger and with the pen, ten taps beside them, a moved window, a film in full screen and back without the keyboard. *The result is to be added here.*
- A real film in full screen has been tried in no stage; the check used a button that fills the screen.
- The program that shows pages from the Internet has been built with these changes and has not been run with them.
- The start menu for sixty services and more.

## 13. Added on 26 December: sixty-three names, a covered screen, and a new start

Section 12 ends with "the start menu for sixty services and more". It had already failed there. The check of the menu had said so since the evening of the 25th, and the failure was known and left for later.

### 13.1 A menu that measures itself

The menu shows every service with a sentence that says what it is for. With 45 services this fitted on a screen. With 63 it was 1,152 points high in a window with room for 728, and one had to scroll. Two wishes were in conflict: to see everything at once, and to read what each thing is.

The first repair that suggests itself is a smaller letter. It moves the limit to seventy services. The menu now decides after it has opened. If all of it fits, nothing changes; on the laptop's own screen, whose page is 2,560 by 1,600 points, it does. If it does not fit, only the names stay in the list, and the sentence of the chosen service stands in one place beside the search field. A service that does not run still says why, in its own line, since this is the one sentence that somebody needs without asking for it. As soon as a person types, fewer services are left and the sentences are there again.

This was not enough. With names only the menu had 878 points. The groups of the menu were not allowed to break, so the largest one, "The machine", made one long column while the others were short. A group may now continue in the next column. The result is 480 points in a window of 1,400 by 900, and 567 in one of 1,200 by 750.

A fault of the check appeared on the way. One statement, "an entry can be dragged onto the desk", failed together with the height. The check looked up where the entry was right after the click, and the menu changed its layout a moment later. The check was wrong here and the menu was right. It waits now until the layout has settled. All 24 statements hold, for the first time since there are more than 45 services.

### 13.2 Work for a picture that nobody sees

The laptop has a text screen with small panels, one for each service, and the desk covers it. The panels asked their services for new values once a second all the same. Each panel is a question to another program, and some of them lead to five questions to the embedded controller, which answers slowly.

One line ends this. The clock of the text screen draws nothing while the desk is in front. Whoever goes back to the text sees the old numbers for up to a second.

What did the questions cost? Comparing the time before the change with the time after it would have compared two kernels. Instead, the new kernel was measured three times for 40 seconds: with the panels at rest, then with a small extra service that asks every panel once a second as before, then at rest again.

| | at rest | every panel asked | at rest again |
|---|---:|---:|---:|
| the processor's package, W | 5.34, 5.33 | 5.57, 5.57 | 5.31, 5.29 |
| the whole laptop, W | 15.52, 15.45 | 15.66, 15.62 | 15.33, 15.30 |
| the first processor is awake, % of the time | about 7.8 | about 10.3 | about 7.8 |
| slow questions to the controller in 20 s | 20, 19 | 59, 60 | 20, 20 |

The questions cost about a quarter of a watt. The third column is what makes the statement possible. In the package's numbers the two phases at rest differ by 0.04 W, and the difference in the middle is six times as large. In the numbers of the whole laptop, the drift from the first to the third phase is as large as the effect, so they fit and prove nothing.

A quarter of a watt is little beside a lit screen. It is the kind of cost that grows with each service that somebody adds, and that no list shows, because each single question is cheap. [[PROJECT REPORT - F12-OS - Which program takes the watts when no meter sees a program]] is about finding such work.

### 13.3 The same kernel, once more

The menu has an entry "Reboot". It does not restart the laptop. The running kernel still has its own file in memory, and starts it in the same way as a new kernel that arrives over the network: the services stop, what has to survive is left for the successor, and the same file takes over. The desk is back after a few seconds. The machine's firmware and Ubuntu are not involved.

The menu asks before it does this, because programs end with it. This was tried twice on the laptop, on 25 December at 23:51.

### 13.4 What is still open

The entries of section 12 about a hand on the glass are as they were. The way in which a new window asks for its place (section 9) has been checked in a browser and not yet by hand on the laptop's own screen.

Evidence: guide of ticket F12-DESK, sections 13 and 14; diary, steps 16 and 17; checks `01-check-menu.js` and `14-check-places.js`; log `2026-12-26-cycle50-tiles-rest-behind-the-desk.txt`; `js/services/tiles/service.js`, `js/services/desk/ui/menu.js`.

## Where to look

- Repository `/home/manuel/code/wesen/2026-12-24--f12-os`, ticket F12-DESK: the guide has the rules of each part, written before its code, and the diary has the failures. The checks are its scripts 01 to 12.
- `book/kern/devloop/js/services/desk/`: `service.js` keeps the arrangements. In `ui/`, `groups.js` has the rules of the menu, `tiles.js` the tree and the windows, `hands.js` everything of sections 6 and 7.
- `book/kern/devloop/user/browser/`: `glimmung.cc` receives the pen, `main.cc` joins its reports, `blink/input.cc` makes pointer events.
- The standard: W3C, *Pointer Events Level 3*, Recommendation of 30 June 2026.
- [[PROJECT REPORT - F12-OS - A desktop drawn by a browser engine without a network]]
- [[PROJECT REPORT - F12-OS - Who owns a picture that several programs paint]]
- [[PROJECT REPORT - F12-OS - When a hand lies on the glass and a pen writes]]
