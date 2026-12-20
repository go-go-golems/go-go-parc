---
title: "A tiling desktop on Sculpt and the input its windows were missing"
aliases: ["GENODE-060", "Tiles for Atlas", "Atlas UI", "Native input for Blink windows on Genode"]
tags: [article, project, genode, sculpt, blink, react, window-manager, input, distcc]
type: article
status: active
created: 2026-12-20
repo: /home/manuel/code/others/sculpt-lab/atlas-tiling
tickets: [GENODE-060]
---

# A tiling desktop on Sculpt and the input its windows were missing

A window manager can be a pure function. Ours takes a list of window names and a screen size, and it returns rectangles. It has 167 lines, knows nothing about pixels or processes, and passed 4,000 random commands before it ever ran on the system it was written for. Making those rectangles true took the rest of the project. The windows could not change their size. They received no Ctrl key, no wheel, no right button and no clipboard. When they could finally do all of that, a guest showed faults that no test on the development machine could have shown.

This report explains the whole path: how a rectangle in a React document becomes a region on a Genode screen, how a key press travels in the other direction, and which component has to agree at each step. It also explains two decisions about method. The first was to run the real application manager on the development machine, and to make that environment refuse whatever the native code refuses. The second was to ship a version without any native change, and to replace its workarounds later.

> [!summary]
> - **Tiles** is a keyboard-driven tiling shell for the Atlas desktop. It shares one document with the older Atlas shell. Super+W switches between them while the applications keep running.
> - **`@atlas/ui`** is a package of widgets that seven applications share. They import React and the widgets as ordinary modules, and their packages stay below 12 KB.
> - **The windows gained real input**: sizes, modifiers, key repeat, wheel, all buttons, double clicks, a context menu and a text clipboard. This needed a full Blink build of 18,260 steps. It took 81 minutes, and the last 24 of them could not use the second machine at all.
> - **Testing needed two environments.** The host tests found layout and application faults in seconds. Focus, buttons and window sizes only showed their faults in a guest.
> - **Four application windows use 166 MiB instead of 223 MiB** with the memory work of the earlier reports in this series, which this desktop now includes.

![Atlas before this work. Seven windows, of which two can be read.](_assets/genode-060-01-atlas-before.png)

*The starting point: Atlas in a Sculpt guest. Each window has a fixed size, 800 × 768 for most applications and 1440 × 900 for Relay. Seven windows are open, and only the two in front can be read completely.*

![Tiles in a guest at the end of this work.](_assets/genode-060-02-tiles-on-genode.png)

*The result. Five windows fill the screen and all of them are readable. Monitor has the keyboard, so it alone has a dark frame and full contrast. Sketch on the left is a native Genode program without any web code.*

## 1. Who draws a window

Sculpt is a desktop operating system built with the Genode framework. A Genode system consists of components. Each component runs in its own address space and can only use services for which its parent gives it a session. This separation is the reason why a window on this desktop involves so many participants, so we start with them.

```mermaid
flowchart TD
    N["nitpicker<br/>GUI server: screen and input devices"]
    W["wm<br/>window manager server: one virtual GUI per window"]
    A["atlas.cc with Blink<br/>the desktop program"]
    S["Shell document<br/>Atlas or Tiles, React"]
    V["blink_window<br/>one process per application window"]
    D["Studio document<br/>React view and widgets"]
    M["Fleet manager<br/>starts applications, keeps settings"]
    K["Worker<br/>one V8 process per application"]

    N <--> W
    W <--> A
    W <--> V
    A --- S
    V --- D
    S <-->|"start, stop, look"| M
    M <--> K
    D <-->|"actions and state"| K
    style S fill:#f6e9f1
    style D fill:#f6e9f1
```

**nitpicker** owns the display and the input devices. It knows views, which are rectangles that show part of a client's pixel buffer, and it decides which client receives an input event. **wm** sits between nitpicker and the applications. It offers each application a GUI session with the same interface as nitpicker's, and combines the windows of all these sessions into one scene. The **desktop program** draws title bars, menus and backgrounds, and decides where windows go. It is a native program, `atlas.cc`, which hosts Blink, Chromium's rendering engine. The HTML document inside it is the **shell**.

An application has two processes. Its **worker** runs JavaScript in a plain V8 engine and owns the data. Its window is a separate `blink_window` process with a small document, called Studio, that displays a React view. If either of them crashes, every other window keeps running. The **Fleet manager** starts both and passes messages between them.

Two kinds of session carry information between these components. A **Report** session lets a client publish a text. A **ROM** session lets another component read the latest version of it. Both carry *state*: a reader sees the last content, and a content that was replaced before anyone read it is gone. This property causes one of the faults in section 6.

### The scene

The shell cannot draw the content of an application window. The pixels belong to another process. It can only say where they should appear. It does this by publishing a **scene**, an ordered list of layers. A layer with a window number refers to the pixels of that window. A layer with number 0 refers to the part of the shell's own picture at the same position.

Here is a complete scene of Tiles, captured from a desktop with two windows. The last column is the HTML element that produced the layer and is not part of the message.

```text
id    x     y     w     h
 0     0     0  1920    24   nav              the bar at the top
 0     4    28   954  1048   article          first tile, with its title
 1     5    52   952  1023   section          pixels of window 1
 0   957    28     5  1052   edge             right of the first tile
 0     4  1075   954     5   edge             below the first tile
 0   962    28   954  1048   article          second tile, with its title
 2   963    52   952  1023   section          pixels of window 2
 0  1915    28     5  1052   edge
 0   962  1075   954     5   edge
 0     4    28     2  1048   frame            four slices around
 0   956    28     2  1048   frame            the active tile
 0     4  1074   954     2   frame
 0     4    28   954     2   frame
```

Later layers cover earlier ones. The shell does not compute this list by hand. It renders an ordinary React tree, commits it synchronously, and reads the rectangles of all elements that carry a `data-layer` attribute in document order. The layout engine that places the title bars therefore also places the foreign windows.

The native side treats this list as a request. Before it changes anything, `present()` in `atlas.cc` checks all of it:

```cpp
if (scene.attribute_value("serial",0u) != serial) return false;
...
if (!w || !h || w > screen.w || h > screen.h ||
    x < -int(screen.w) || x >= int(screen.w) ||
    y < -int(screen.h) || y >= int(screen.h)) { valid = false; return; }
if (id) {
    auto win = lookup(id);
    if (!win || w != win->w || h != win->h) { valid = false; return; }
```

The **serial** numbers the window list that the shell was looking at. Between the moment a window closes and the moment the shell hears of it, a scene can refer to a window that is gone. Such a scene carries an old serial and is dropped. The second rule matters even more for a tiling shell: a layer must have *exactly* the size of its window. The native code never scales or crops a window on request of a layer. If one layer breaks a rule, the whole scene is refused and the screen keeps the previous one.

The key points of this section are:

- The shell describes positions and never touches the pixels of an application.
- A scene is accepted completely or not at all, so a mistake in one layer freezes the desktop in its last valid state.
- A shell that wants a window in another size has to ask for it and wait until the window reports the new size.

## 2. Layout as plain data

Tiles arranges windows in columns. `layout.ts` contains this policy and nothing else. Its state consists of plain objects:

```ts
export type Column={span:number,apps:string[],active:number,stacked?:boolean}
export type Space={columns:Column[],active:number,zoom:boolean}
export type Desk={spaces:Space[],current:number,
                  last:Record<string,{space:number,column:number,alone:boolean}>,fill:number}
```

A desk has nine spaces. A space is a list of columns. A column has a width, measured in twelfths of the screen, and a list of application names. The module identifies windows by application name because a window number belongs to one process. When an application restarts, its window has a new number and the same name.

Commands such as *focus left* or *move window right* change this data. The function `tiles()` turns it into rectangles. We can follow one result by hand. The screen is 1920 × 1080, the top bar takes 24 pixels, and the standard gap between tiles is 4 pixels. With three columns of four twelfths each:

1. The area for cells starts inside the outer gap, at x = 4, and is 1920 − 4 = 1916 pixels wide. Each cell includes one gap on its right.
2. The cell boundaries are at round(1916 · 0/12), round(1916 · 4/12), round(1916 · 8/12) and 1916. That gives 0, 639, 1277 and 1916.
3. Subtracting the gap from each cell leaves tiles of 635, 634 and 635 pixels.
4. The tile draws a border of one pixel at its sides, so the windows inside are 633, 632 and 633 pixels wide.

The boundaries are rounded, and the widths are differences between boundaries. Rounding each width separately would lose or gain a pixel at the right edge. We will meet the numbers 632, 633 and 1023 again in the log of the guest.

If a column holds more than two windows, it becomes a stack: only the active window is open, and the others are reduced to their title bars. This keeps the text readable when many windows are open.

### A window that comes back

Most of the rules in the module are short. The interesting one decides where a window appears. A new window opens a column until the desk has the number of columns that the user prefers, and after that it joins the column with the fewest windows. A window that *returns*, because its process crashed or was replaced by a new version, should go back to its old place. It also must not take the focus, because the user is typing somewhere else.

`remove()` therefore stores the space, the column and whether the window was alone there. `add()` uses that record:

```ts
const last=d.last[app],s=last?d.spaces[last.space]:space(d)
const before=s.columns[s.active]
if(last?.alone&&s.columns.length<grid/narrowest)insert(s,app,last.column)
else if(last&&s.columns[last.column])join(s,app,last.column)
else if(s.columns.length<d.fill)insert(s,app,last?.column)
else{ /* join the column with the fewest windows */ }
if(last&&before)s.active=s.columns.indexOf(before)
```

The field `alone` was missing in the first version. A window that had owned a column joined its neighbour's column after a restart. The tests did not notice, because they used a default of two columns, where the rule for new windows produced the correct position by coincidence. The fault appeared once the default became three.

Because the module has no dependencies, it can be tested without a browser. One test applies 4,000 pseudo-random commands, including windows that vanish and return in another order. After each command it checks that the tiles add up to the area of the screen and that no two tiles overlap. These two conditions together mean that the tiles cover the screen exactly.

## 3. The same programs on the development machine

Building an image and booting a guest takes about half a minute. That is acceptable for a test and too slow for moving a button by two pixels. Before writing the shell, I therefore built a way to run the desktop in Chrome.

A common solution is to write a mock: a program that answers the requests of the user interface with plausible data. A mock tests whether the interface agrees with the mock. The manager, its queues and its limits are absent. In this system there was a better place to cut. The manager and the workers reach Genode through exactly one function, `host(op, token, text)`. A component passes an operation name, a number that identifies a request, and at most 64 KiB of text. If we supply that function, the unmodified programs run anywhere.

```js
const host=(op,token,text)=>
  self.alive&&Object.hasOwn(operations,op)&&fits(text)?operations[op](token,text):false
self.receive=vm.runInNewContext(code,{host},{filename:name+'.js'})
```

Each component gets a V8 context of its own. The operations reproduce the rules of the native sessions. One session has one outstanding request, so a second request is refused until the first has its answer. Texts above 64 KiB are refused. The source label of a request is attached by the environment and never taken from the sender. Databases use the SQLite of Node.

| Part | On the development machine |
|---|---|
| Manager, workers, application packages | The same files as in the guest |
| Sessions, sizes, labels, request order | Reproduced in `fleet.mjs` from the native headers |
| nitpicker, `wm`, `atlas.cc` | `shell.js`, which checks and clips scenes |
| Memory and capability counts | Fixed placeholders without any meaning |
| Speed, fonts, the ported Blink | Not represented |

### Refusing what the native code refuses

An environment like this is only useful if it is at least as strict as the target. Earlier in the project a keyboard shortcut had passed its test in Chrome and could not work in the guest, because the native bridge never delivered a modifier key. The test had confirmed a feature that did not exist.

I drew two rules from that. The input module of the host dropped every kind of input that the guest could not deliver at the time, and wrote a line to the console when it did. And the function that presents scenes applies the checks from `atlas.cc` that we saw in section 1. The second rule paid off when Tiles learned to place windows at their full size. The host refused the first scene:

```text
layer bounds 0,4,1080,635,5
```

The message names window 0, x = 4, y = 1080, width 635 and height 5. A stylesheet rule was missing, and an edge had ended up one pixel below the last line of the screen. In the guest, the desktop would have stayed frozen at its last valid scene, with one short warning in the log.

![Windows that keep their size, on the development machine.](_assets/genode-060-03-windows-that-cannot-resize.png)

*The host in a mode where windows keep their native size. Web is larger than its tile, Files and Monitor are smaller. This is the condition the guest imposed on the first version of Tiles. Memory values in pictures from the host are placeholders.*

## 4. One set of widgets for every application

The applications had grown separately and looked that way. Files, Notebook, Tasks, Monitor, the developer console and two smaller ones now consist of the same parts, in three groups. *Atoms* are single controls such as a button or a checkbox. *Molecules* combine a few of them, for example a search field or a menu. *Organisms* are the parts a window is made of: the window frame with its heading, a list, a table, an editor.

### React without shipping React

An application reaches the desktop as a package inside one message, and a message has at most 64 KiB. React alone would use most of that. The build therefore treats `react`, `react-dom` and `@atlas/ui` differently from other imports. The Studio document in every window already contains them, so the bundler replaces these imports with references to values that the document passes in:

```ts
import {useState} from 'react'              // provided by the window's document
import {App,List,Button} from '@atlas/ui'   // provided by the window's document
import {Rocket} from 'lucide-react'         // becomes part of the package
```

The resulting packages are small. Of the applications in the repository, the smallest has 1,006 bytes and the largest, Notebook, has 11,713 bytes. There is a second benefit. A change to the widgets belongs to the document, so all applications change their appearance without being installed again.

To check that the mechanism does not lock applications in, I also built one that ignores it and brings its own libraries: React 19, Redux Toolkit, React Redux and an icon set. It has 33 KB and ran in a guest image from before this project.

![An application with its own copy of React in the unmodified older image.](_assets/genode-060-05-plain-react.png)

*React 19 and Redux in an image that was built before the new widgets existed. The three buttons count in React state, in a Redux store and in the worker.*

### Deriving a palette

The brief for the appearance was a minimal Swiss layout with a memory of Smalltalk, and neon colours used sparingly, mainly in type. In the result, colour says what a word is: magenta marks something that can be chosen, teal marks a measured number, violet a type, green a running state. A selected row is bold and magenta instead of inverted.

The user can change the ground, the colours, the gap, and how far inactive windows recede. With two grounds, two colour schemes, three degrees of dimming, and windows with and without the focus, there are 24 combinations. Maintaining 24 tables of colours by hand would not work. `tokens.css` defines a base palette per ground and computes everything else:

```css
:root.away{--fade:16%;--grey:45%;--sink:80%}
:root{
  --paper:color-mix(in srgb,var(--p-paper),var(--p-shade) var(--sink));
  --ink:color-mix(in srgb,var(--p-ink),var(--paper) var(--fade));
  --key:color-mix(in srgb,var(--p-key),var(--p-dim) var(--grey));
}
```

Three percentages describe how far a window recedes: its text moves towards the ground, its hues towards grey, and its ground towards a darker shade. A window dims itself. The shell cannot cover it with a translucent layer, because the layers of a scene are opaque. Each document therefore reacts to its own `focus` and `blur` events. Section 8 shows what happens when one of these events never arrives.

A test computes the contrast of every text colour on every ground in all 24 combinations. The minimum is 4.5 to 1, and 3 to 1 for windows that the user sets to *Dim*. The test was useful during design. It rejected the first tint for inactive title bars at 4.42.

![The applications on the night ground.](_assets/genode-060-04-night-ground.png)

*The same applications with other settings, on the development machine. Only the base palette and three percentages differ from the light version.*

## 5. A first version without native changes

At this point the guest still had the old native program. Changing it required a Blink build, and the output of earlier builds had been deleted. The archive that was left, `libdocument.a`, was a *thin archive*. Such a file contains the names of its members and no content. 10,376 of the 10,377 object files it named were gone.

The question was therefore what a tiling shell could do with the program as it was. Three obstacles had to be removed, and each had a solution in JavaScript or configuration.

**Windows have a fixed size.** A layer must match its window, so Tiles cannot crop an 800 × 768 window to a tile of 633 × 497. It can publish the window at its full size and cover the excess. The order of the layers makes this work. A window starts at the upper left corner of its tile, so whatever sticks out lies to its right and below. The tiles to the right and below come later in the scene and cover it. Thin *edge* layers cover the gaps between tiles. At the last column and the last row the excess lies outside of the screen. These are the `edge` entries in the scene of section 1.

**Applications do not know that they are covered.** Half of a button outside of the tile is worse than a smaller button. The shell sends the visible size of each window to the manager, the manager passes it to the window's worker, and the Studio document sets its width and height accordingly. The widgets use container queries, so they respond to this size and not to the size of the native window.

**The Super key does not reach the shell as a modifier.** nitpicker has a list of global keys. When Super is the first key of a key sequence, nitpicker sends every event up to the release of the last key to the desktop, whichever window has the focus. So the keys arrived, but the native bridge passed only characters and no modifiers. Super+H looked like the letter h. The solution was to change the key map of Sculpt's event filter. While Super is held, the keys produce private characters, for example U+E068 for h, and the shell recognizes this range.

![Tiles in a guest without any native change.](_assets/genode-060-06-tiles-without-native-changes.png)

*The first version in a guest. Every application still has an 800 × 768 window. The shell covers the parts outside of the tiles, and each application arranges itself in the part that is visible.*

This version was complete enough to use. It also had limits that no shell can remove. An application could not be larger than its window, so a wide tile had empty space. There was no wheel and no clipboard, and Ctrl+Z did not exist.

It also taught me something about the private characters that I only understood later. They are an *encoding of a modifier in a character*. That works as long as every reader of the characters knows the encoding. The native change in the next section removed them again, and with them a new map in the event filter that every future program would have had to know about.

![The palette in a guest.](_assets/genode-060-07-palette.png)

*Super+Space opens a palette with applications and commands. One table feeds the shortcuts, this list and the overview of keys, so they cannot disagree.*

### Two shells in one document

Atlas did not have to disappear. The desktop program loads one document, and that document contains both shells as functions. A small module, `switch.js`, starts one of them, records every event listener it registers, and gives it an object through which it talks to the native side. To switch, the module removes the recorded listeners, discards waiting requests, replaces the root element of React, and starts the other function with the last known window list. The application windows are not involved and keep running.

## 6. The missing input

With a full Blink build ahead, it made sense to collect every native change that the desktop needed. Four areas belonged to it: keys, the pointer, the clipboard and sizes. All of them go through a small C interface between the Genode program and Blink, declared in `document.h`.

### Keys: one press, three facts

The old interface had one function for keys, `blink_key(codepoint, pressed)`. It sent every event to the document without modifiers. A web page needs more, because a key press carries three separate facts.

| Property in the document | Meaning | Where it comes from |
|---|---|---|
| `event.code` | The physical key, independent of the keyboard layout | Genode's key code |
| `event.key` | The character or function, after the layout | The character from Sculpt's event filter |
| `ctrlKey`, `shiftKey`, `altKey`, `metaKey` | What else is held | A bit mask that the program keeps while keys are down |

The distinction has practical consequences. Ctrl+Z should follow the layout: a user with a German keyboard expects undo on the key labelled Z. The shortcuts of the shell should follow the position, because H, J, K and L are chosen for where they are. The shell therefore reads `code`, and text editing uses `key`.

The rule for text is short. If Ctrl, Alt or Super is held, the key is a command and produces no text. Otherwise the event carries its character, and Blink inserts it if no handler cancels the event.

Held keys showed an old fault. Sculpt's event filter repeats a held key by sending its *character* again. For the letter a this is correct. For the arrow keys the key map contains characters from a private range, for example U+F702 for the left arrow. The old program took these characters as text. Holding the left arrow key moved the cursor once and then inserted invisible characters into the document. The new code ignores the repeated character. It remembers the last key that was pressed and repeats that.

There is one case that no component can fully resolve. nitpicker decides who receives a key sequence when its first key goes down. If the user presses Shift and then Super, the sequence belongs to the focused window, and the shell never sees it. Windows now ignore keys while Super is held. The combination does nothing, where it used to type a letter. To use Super with Shift, Super has to come first.

### The pointer

Blink does not turn two presses into a double click. In Chromium the browser process counts them. Our program has no browser process, so `blink_button` counts: a press continues a series if it uses the same button within 500 milliseconds and 4 pixels of the last one. Without this count, selecting a word with a double click is impossible.

The same is true for the context menu. Chromium sends a separate event after a press of the right button. We send it too, and the document decides what to do. The widget `Menu` opens at the pointer, and `List` accepts a menu for its rows.

The wheel required code as well. In Chromium a compositor scrolls the page. We run Blink without one, so `blink_wheel` first offers the event to the document. If no handler takes it, the function looks for the innermost element under the pointer that can still scroll in the requested direction, and moves it.

One property of the wheel lies outside of our code. nitpicker sends wheel events to the *active* window, even when the pointer is over another one. I had assumed the opposite, and stated it before I tested it. A test with the pointer over Notebook and the focus in Files scrolled Files.

![A context menu in a guest.](_assets/genode-060-09-context-menu.png)

*A right click on a task in a window that was not active. The window becomes active and the menu opens at the pointer.*

### The clipboard

Blink expects the clipboard behind an interface called `ClipboardHost`, which the browser process normally implements. Our implementation, `AppClipboard`, handles plain text only. This is a decision and not only a simplification. The clipboard connects applications that are otherwise isolated, and markup from one document should not enter another.

On the Genode side, a copy becomes a Report named `clipboard`. A paste reads a ROM with the same name at the moment the user pastes. Sculpt has a clipboard component that connects the two. In Sculpt's configuration it compares the label of each client with the label of the window that has the keyboard. It accepts a report only from that client and delivers the content only to that client. A background window cannot read what the user copies elsewhere.

```mermaid
sequenceDiagram
    participant N as Notebook window
    participant W as wm
    participant C as Clipboard component
    participant F as Files window
    N->>N: Ctrl+C, Blink calls WriteText and CommitWrite
    N->>W: Report "clipboard"
    W->>C: forwarded with the label of the window
    C->>C: is this client focused?
    Note over N,F: the user clicks into Files
    F->>F: Ctrl+V, Blink calls ReadText
    F->>W: read ROM "clipboard"
    W->>C: forwarded with the label of the window
    C-->>F: text
```

### Sizes

Resizing involves the most components, because the size of a window is known in five places: the layout, the desktop program, `wm`, the window's process and Blink. The layout only expresses a wish. The window's process decides when it has the new size.

```mermaid
sequenceDiagram
    participant S as Shell (Tiles)
    participant A as atlas.cc
    participant W as wm
    participant B as blink_window
    S->>A: request id 4, 632 × 975
    A->>W: Report "resize_request"
    W->>B: new window size
    B->>B: lay out, paint 632 × 975
    B->>W: view has the new size
    W->>A: window list with the new size
    A->>S: window list, next serial
    S->>A: scene with a layer of 632 × 975
```

Between the first and the last step, the window still has its old size and the shell still has to show it. The scene therefore always uses the size the window *has*, at the place where the layout *wants* it. The edge layers from section 5 survive for this reason: during the transition a window can be larger than its tile.

Two details are worth explaining.

**Reports carry state.** My first version sent one `resize_request` per window. If two windows change at once, the second report replaces the first before `wm` reads it, and one window keeps its old size. The program now keeps a table of all sizes it has asked for and writes the complete table each time:

```cpp
std::erase_if(wanted, [&] (auto const &item) { return !lookup(item.first); });
wanted[id] = {w,h};
resize.generate([&] (Generator &g) {
    for (auto const &[window,size] : wanted)
        g.node("window",[&] { ... });
});
```

**Buffers only grow.** A new pixel buffer is empty until something is painted into it. If the window allocated a new buffer for each size, an empty one could become visible. The program keeps a buffer with the largest width and the largest height it has needed. A smaller window shows the upper left part. The cost is memory: a window that was once 952 × 1023 keeps 952 · 1023 · 4 bytes, about 3.7 MiB, in each of its two buffers.

The log of the guest shows the sizes from our calculation in section 2. The lines are shortened and the remarks on the right are mine:

```text
tasks_ui]    blink resized 952x1023      one other window: two columns
tasks_ui]    blink resized 632x1023      three columns
notebook_ui] blink resized 633x497       shares its column with Files
```

For the first twelve frames of each window, the program also logs how long it paints. In a run of the final image, the first frame of the four windows took between 27 and 137 ms to rasterize. Thirteen later repaints of at least 490 rows had a median of 4 ms, with a range from 1 to 21 ms. These are observations from one run on a shared laptop and no benchmark.

## 7. Eighty-one minutes, and where they went

The port of Blink compiles as a large Ninja graph: 18,260 steps in this build. Earlier work had prepared *distcc* for it. distcc preprocesses a file locally, sends the result to another machine, and receives the object file. The compiler was already installed on a second machine with 32 hardware threads. The laptop has 8.

Before the build starts, a script compiles one small file on both machines and compares the object files byte by byte. If they differ, the build does not start. With different compilers, the result would depend on which machine happened to compile which file.

No step failed. The wall time was 81 minutes. Ninja records the start and the end of each step, so we can see what limited it.

![Steps running at once during the build, by kind.](_assets/genode-060-08-build-timeline.png)

*Each bar is one minute. Blue steps ran on the second machine, the others on the laptop.*

| Kind of step | Steps | Sum of step durations | Compiled on |
|---|---:|---:|---|
| Target code | 9,229 | 18.0 h | second machine |
| Host tools | 2,318 | 17.5 h | laptop |
| Generators, archives, links | 6,713 | 1.6 h | laptop |

The sums measure how long steps were in progress, including the time they waited for a processor. The host tools therefore look expensive because up to 32 of them shared 8 hardware threads.

The picture shows that the build was not limited by the number of remote compile slots for most of its duration. The last object file for the target arrived after 57 minutes. The remaining 24 minutes compiled a second copy of V8, for the laptop. That copy becomes part of a tool named `mksnapshot`. The tool runs once, executes JavaScript initialization code, and writes the resulting heap into a file that the target then contains. It was linked in minute 79.9. The archive we wanted followed within a minute.

This changes what one would improve. A third machine would shorten the blue parts and leave the last 24 minutes as they are. Two other measures address them: sending the host compiler to the second machine as well, or keeping `mksnapshot` between builds. I have done the second by keeping the output tree, and have not tried the first.

Two smaller observations from the build are useful in general:

- **A long build should test the new code first.** Only one file of the 11,547 compiled ones contained my changes. A script tried to compile it with `-fsyntax-only` until all generated headers existed. It reported the only error, a missing include, eleven minutes before Ninja reached the file.
- **A check needs a check.** The first version of that script announced a failed build step when there was none. It tested the exit status of the wrong command in a pipeline.

## 8. Faults that only the guest could show

The host tests passed, and the native code compiled. The first boot restarted the shell in an endless loop.

### A program and its resources belong together

```text
DESK JS Blink ICU ready
DESK JS Blink resource pack has no HTML stylesheet
Error: local document: shell startup
```

Blink reads its built-in stylesheet from a resource pack. The pack stores resources under numbers, and each build assigns these numbers anew. The image contained the new program and the pack of the previous build. Both packs had 231,280 bytes, so a comparison of sizes showed no difference. The scripts now treat the program, its packs and `wm` as one set that comes from one build.

### A click that does not activate

The next fault was visible in a picture before any check reported it. After a click with another button than the left one, Files still had the title bar of the active window, but its content was dimmed as if it had lost the focus.

Two components have an idea of focus. nitpicker decides who receives keys. The shell decides which title bar is drawn as active, and tells nitpicker through `wm`. When the user presses a button over another window, nitpicker gives that window a *transient* focus for the duration of the click. The permanent focus is supposed to follow, by way of the shell.

```mermaid
sequenceDiagram
    participant U as User
    participant N as nitpicker
    participant F as Files (active)
    participant T as Tasks
    participant S as wm and shell
    U->>N: presses the right button over Tasks
    N->>F: Focus_leave
    N->>T: Focus_enter, then the press
    Note over S: before the fix, only the left button<br/>was reported as an activation
    U->>N: releases the button
    N->>T: release, then Focus_leave
    Note over F: still the permanent focus,<br/>but no Focus_enter arrives
```

`wm` informed the shell about presses of the left button only. After a right click, nothing made the change permanent. nitpicker ended the transient focus, and since the permanent focus had never changed, it saw no reason to notify Files. From then on Files received the keys and believed that it had no focus. The fix is one condition in `wm`: for this kind of desktop, all three buttons count as an activation.

The sequence has a second consequence. Even with the fix, the clicked window loses the transient focus for a moment before it receives the permanent one. A menu that closes when its window loses the focus would close at once. The menu now waits 250 milliseconds and then checks whether the window has the focus.

My first test of the menu failed for an unrelated reason. The script pressed the middle button. QEMU's help describes the argument of `mouse_button` as 1, 2 and 4 for left, middle and right. In our guest, 2 is the right button. Nothing about the transient focus was specific to one of them, so the analysis held, but it would have been easy to accept the missing menu as a symptom of the fault I was already investigating.

### A document that assumes the focus

When I added dimming, I wrote into the project diary that Blink gives every document the focus when it starts, and that a window which never had the keyboard might therefore stay bright. I added that I had not checked this. It was correct.

![Before and after: windows that start without the focus.](_assets/genode-060-10-focus-before-and-after.png)

*Files is active in both pictures. On the left, Tasks is bright although it is not active, because it never had the focus and never lost it. On the right, windows start without the focus.*

The document only changes its appearance when an event arrives. Tasks had opened while Sculpt's administrative view had the keyboard, so it never received a focus, and no event told it that it had none. The fix is to start in the state that requires no event: a window begins without the focus, and nitpicker reports reliably when that changes.

### State that outlives a shell

The last fault was in my own design. After a visit to Atlas, Tiles had forgotten its arrangement. Switching starts a shell from the beginning, and the arrangement existed only in the memory of the previous one. `switch.js` now gives each shell an object that survives the switch. Tiles keeps its desk there, and Atlas the positions of its windows.

Sizes needed more care. Atlas shows windows in the size the user gave them, and Tiles changes these sizes all the time. The module must therefore remember the size from Atlas and restore it. A simple rule would be to store the current size of every window when the user leaves Atlas. That rule fails if the user switches twice in quick succession:

| Time | Action | Size of the window | What the simple rule stores |
|---|---|---|---|
| 0 | Atlas is active | 800 × 768 | |
| 1 | Switch to Tiles | 633 × 497 | 800 × 768 |
| 2 | Switch to Atlas, which asks for 800 × 768 | still 633 × 497 | |
| 3 | Switch to Tiles before the window has reacted | 633 × 497 | 633 × 497, which is wrong |

The window cannot tell us whether its size is a choice of the user or a leftover of the other shell. The module has to know. It calls a window *settled* once the window has reached the size that Atlas asked for. Only a settled window can give Atlas a new size:

```js
const {id,w,h}=win,size=opened.get(id)
if(!size||name==='atlas'&&settled.has(id))opened.set(id,{w,h})
if(name==='atlas'&&(!size||size.w===w&&size.h===h))settled.add(id)
```

![A window made smaller in Atlas.](_assets/genode-060-11-atlas-resize.png)

*The other shell with the same applications. Files was made smaller by its corner. It keeps this size when the user visits Tiles and comes back, which a host test checks.*

## 9. What a window costs now

While this work was in progress, other experiments in the same project had reduced the memory of Blink windows. The desktop now includes their results, and this section measures them in it. It also gives a figure that a picture of the development machine cannot give: Node has no equivalent of Genode's accounting, so the host shows fixed numbers.

Genode gives every component two separate budgets. The first is **RAM**. The second counts **capabilities**. A capability is a reference to one object outside of the component, for example a block of memory or a session with a service. It identifies the object and at the same time authorizes its use. A component cannot construct a capability from a number or a name. It can only receive one. Because the kernel keeps a record for each, a component that collected them without a limit could exhaust the kernel, and the budget prevents that.

The two budgets are related by a choice of block size. A memory pool that takes RAM in few large blocks needs few capabilities, and keeps much memory that nobody uses. A pool with small blocks can leave out the unused parts, and needs one capability for each block.

I compared two images from the same source. They differ in three options from the earlier work. Blink's allocator takes its memory in units of 128 KiB. A group of large tables receives memory only when a page is first used. And the windows use a build of the C library with small size classes, which the workers had used before. Each image was booted twice, in the order new, old, old, new. Each time, the same four windows were open on the same documents, and the values were read from Genode's report twelve seconds later.

| | Without | With | Difference |
|---|---:|---:|---:|
| RAM of four windows, first pair | 222.95 MiB | 164.20 MiB | −58.75 MiB |
| RAM of four windows, second pair | 222.38 MiB | 168.27 MiB | −54.11 MiB |
| RAM per window, mean | 55.7 MiB | 41.6 MiB | −25 % |
| Capabilities per window, mean | 160 | 218 | +58 |
| RAM of five workers | 29.75 MiB | 29.75 MiB | 0 |

The workers serve as a control. They did not change, and their number did not change either. A window may hold 2,048 capabilities, so 218 are far from the limit. The mean saving is 14.1 MiB per window. An [[PROJECT REPORT - Sculpt Lab - What a 46 MiB Blink window can give back|earlier report]] measured 9.0 MiB per window for the C library alone, with other applications. My comparison does not separate the options. It shows that they work together, and that they work with windows that change their size.

## 10. What was tested, and how

No single kind of test found all the faults. It helps to list which observation answers which question.

| Question | Observation | Where |
|---|---|---|
| Do the tiles cover the screen? | Sum of areas and pairwise overlap after 4,000 commands | Plain JavaScript |
| Is all text legible? | Computed contrast in 24 combinations | Headless Chrome |
| Does an application keep what was typed? | Type with real key events, then read the record | Host |
| Does a copied text arrive? | Read the stored file through the manager, outside of the window | Guest |
| Did the click move the focus? | Compare the focus in the shell's log with the number of the window | Guest |
| Does it look right? | Look at the frames | Guest |

On the host, 26 tests of the desktop and 9 tests of the applications pass. The original test of Atlas passes as well. In the guest, one script types, copies, pastes and undoes, and compares the document that Files has stored. Its eight checks pass on the final image. A second script uses the wheel, a double click, the corner of a window in Atlas, Super alone and the way back, and produces frames for inspection. After QEMU was killed and started again, the sample documents, tasks and notes were still there.

The last line of the table deserves emphasis. Two of the four faults in section 8 showed first in a picture: the dimmed active window and the bright inactive ones. Every automated check had passed at that time. Once a fault was understood, it could be turned into a check. Finding it required looking.

### What the results do not cover

- All guest runs used QEMU with hardware virtualization (KVM), two virtual processors and Genode's own kernel for PCs. Disk, display and network were emulated. The new desktop has not run on real hardware or on seL4.
- The clipboard carries text up to 256 KiB. Images are not supported.
- `AppClipboard` is installed through a function that Blink provides for tests, because the port has no browser process.
- The arrangement of Tiles survives a switch between the shells. It does not survive a restart.
- Files can create and edit documents. Deleting and renaming them needs a native operation that does not exist yet.
- The memory comparison has two boots per image, one machine and one set of documents. It did not measure whether the options change the speed of the windows.

## 11. Rules worth keeping

Each of these comes from a specific fault or decision above.

- **Cut the system at its narrowest interface.** Supplying one function let the real manager and the real applications run on the development machine. A mock of the interface would have hidden their limits.
- **Make the substitute as strict as the original.** A development environment that accepts more than the target confirms features that do not exist.
- **Write complete state into a channel that carries state.** If a reader sees only the last message, each message has to contain everything that still matters.
- **Start in the state that needs no notification.** A component that assumes the favourable state will keep that assumption until an event contradicts it, and the event may never come.
- **Distinguish what was asked for from what is.** The scene uses the size a window has. The memory of Atlas only accepts sizes of windows that have settled.
- **Ship files that were built together as one set.** Equal sizes do not show that two files match.
- **Read the timeline before adding machines.** In this build the limit was a tool that could only be compiled locally.
- **Record predictions that were not checked.** The note about bright windows was written long before the fault was seen, and led directly to its cause.

## Where to find it

The code is in a private repository, so this list uses paths and commit numbers. All paths are below `repos/gems/experiments`, unless noted.

| Subject | Files | Commit |
|---|---|---|
| Layout, commands, shell | `desktop_shell/ui/tiles/{layout,commands,look}.ts`, `main.tsx` | `da2d42b`, `081408d` |
| Switch between the shells | `desktop_shell/ui/switch/switch.js` | `081408d`, `9927680` |
| Widgets and palette | `workspace/ui`, with its own README | `55bc41a` |
| Host environment and tests | `host`, with its own README | `82817eb` |
| Native input, sizes, clipboard | `blink/renderer/document.cc`, `blink/renderer/local_input.h`, `blink/src/app/blink_window/{main,atlas}.cc` | `0146381`, `3d52995` |
| Activation by any button | `repos/gems/src/server/wm/gui.h` | `4443852` |
| Memory options | `blink/pool`, `workspace/studio/fleet/policy.js` | `6d17c73` (merge), `3eec5f7` |

The first nine commits are in an open pull request. The seven that follow, with the native changes and the memory options, are on the branch `atlas-native-input`, which builds on it. To run the desktop on a development machine:

```sh
cd repos/gems/experiments
(cd workspace && pnpm install) && (cd desktop_shell/ui && pnpm install)
cd host && node dev.mjs --demo
google-chrome --app=http://localhost:5160     # hold Alt where the guest uses Super
```

The ticket `GENODE-060--a-tiling-desktop-and-host-development-for-atlas` contains a diary of 18 steps, all screenshots, and numbered scripts for preparing, compiling, linking, building an image and testing a guest.

### Next steps

- Store the arrangement of Tiles with the desktop's settings, so that it survives a restart.
- Add native operations to delete and rename documents, and use them in Files.
- Try the host compiler on the second machine, and measure whether the last 24 minutes shrink.
- Run the image on real hardware and on seL4.

### Related notes

- [[ARTICLE - Atlas in Sculpt - Window management with Blink and independent Genode views]] introduces the scene and its checks.
- [[ARTICLE - GENODE-030 - Running independent JavaScript applications on Sculpt with Genode init, V8 and Blink]] explains the manager, the workers and the packages.
- [[ARTICLE - GENODE-036 - Restoring the Atlas desktop across a cold boot on Sculpt]] covers how the desktop stores its session.
- [[ARTICLE - GENODE-041 - Measuring private memory and framebuffer writes in five Blink windows on Sculpt]] describes the buffers of a window.
- [[PROJECT REPORT - Sculpt Lab - What a 46 MiB Blink window can give back]] measures what a window costs.
