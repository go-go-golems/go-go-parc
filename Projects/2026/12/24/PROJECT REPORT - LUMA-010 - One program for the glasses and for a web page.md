---
title: "LUMA-010: One program for the glasses and for a web page"
aliases:
  - The Long Waking as a web page
  - LUMA-010
tags:
  - project
  - webgl
  - web
  - vr
  - architecture
status: active
type: project
created: 2026-12-24
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
---

# One program for the glasses and for a web page

The Long Waking is a walk through a drawn world, made for VITURE Luma Ultra glasses. It needs the glasses, a program that reads their sensors, and a launcher that knows the display. Few people have all of this. The same world can now be built as a single HTML file that opens in an ordinary browser, with a mouse and a keyboard. This report explains how one program serves both, which parts had to differ, and which faults appeared at the points where they differ.

[[PROJECT REPORT - LUMA-007 - A continuous world of 3.7 kilometers on an integrated GPU]] describes the world itself. The schedule and the drawing are explained in [[PROJECT REPORT - LUMA-009 - Taking the right eye's picture from the left one]] and the reports before it.

> [!summary]
> - Both builds contain the same script. One attribute in the HTML decides whether it runs for the glasses or for a window.
> - The world, the story, the drawing, the sound and the journal's pages are shared. What differs is where the head comes from, how many pictures are drawn, where files are kept, and how the page begins.
> - The web page is one file of 3.2 MB, or 0.97 MB when a server compresses it. It makes no request to the network and opens from the disk.
> - On the integrated GPU of the development laptop it shows 60 pictures a second at 1440 × 900, with 50 to 60% sharpness, in Chrome. It also runs in Firefox.
> - It has not been tried on other GPUs, on Windows or macOS, or in Safari. Phones are not supported.

**Status.** Built, tested and committed on the branch `luma-010-web-page`. An automatic test plays the file from the disk. The tests for the glasses were run again after the change, and they pass. It is online at https://wesen.github.io/2026-12-17--luma-linux/, and the same test passes there.

![](_assets/luma-010-two-ends.jpg)
*The same place, drawn by the same program. The window shows a wider angle, since the player cannot turn the head to look around.*

## 1. Two pages, one script

There were two ways to share the world. A copy of the program could have been simplified for the browser. Every later change to the world would then have to be made twice, and the two would drift apart. The alternative is one program that asks, at a few places, what it runs on. That is only better if these places are few and easy to find.

```mermaid
flowchart LR
    subgraph In[Where the head comes from]
        A[Tracker of the glasses,<br/>120 poses a second]
        B[Mouse and arrow keys]
    end
    subgraph Shared[Shared program]
        P[Pilot: body and head] --> W[World, story, sound]
        W --> D[Drawing one eye]
        D --> C[Correct the finished picture<br/>for the newest pose]
    end
    subgraph Out[What is shown]
        E[Two pictures, 52° each]
        F[One picture, 85°]
    end
    A --> P
    B --> P
    C --> E
    C --> F
```

The HTML of the web page starts with `<html data-world="long" data-for="window">`. The script reads the second attribute once, into the constant `WINDOW`. Searching for this name in `worlds/luma/world.ts` lists every difference.

| Part | Glasses | Window |
|---|---|---|
| Head | poses from the tracker over a WebSocket | poses made from the mouse |
| Pictures for each moment | two, 63 mm apart | one |
| Angle from corner to corner | 52° | 85° |
| Turning the body | steps of 30° | evenly, with mouse or arrow keys |
| Cards and messages | stand upright in the world | lie flat on the screen |
| Photos and notes | files, written by the tracking program | the browser's own database |
| Beginning | the land opens by itself | a title with a button |
| Measuring time | GPU timer | GPU timer, or late refreshes |

## 2. The mouse as a head

The program never knew about glasses. It knew *poses*: a time, a position and a rotation. A class called `Pilot` combines the newest pose with the place where the body stands. This made the mouse simple. It keeps two angles and produces the same kind of message as the tracker:

```ts
pose(seconds) {
  const [x, y, z, w] = times(turnY(this.yaw), [Math.sin(this.pitch / 2), 0, 0, Math.cos(this.pitch / 2)])
  return {t: seconds, p: [0, 0, 0], q: [w, x, y, z], s: 0}
}
```

Everything built on poses works without a change. Walking follows the direction of view. The name of a plant appears when the middle of the picture rests on it. The correction of finished pictures also applies, and it has a welcome effect here: the world is computed 30 times a second, but the view reacts to the mouse 60 times a second.

A click is the key E. A wheel is ↑ and ↓, which zoom the camera and move through the menu.

### 2.1 Getting the mouse, and giving it back

A browser gives a page the mouse only after a click, and Esc always takes it away again. Two details follow.

- **The page does not see the Esc key** that ends the capture. It has to listen for the event `pointerlockchange`. When the mouse is lost, the title comes back as a pause, and walking stops.
- **The browser refuses to give the mouse again for about a second.** A refused request must not leave the player with a dead page. In that case, and in browsers that never give the mouse, one drags the view with a pressed button. A click without movement still means E.

## 3. One picture in place of two

The renderer draws a pair of pictures for one moment and shows it until the next pair is ready. For a window, a pair is complete after its first picture. The schedule becomes "move, draw, move, draw", so the world changes 30 times a second. For the glasses the regular value is 20.

### 3.1 The angle of view

The glasses show 52° from corner to corner, which is 45° × 29°. The same angle on a monitor would hide most of what stands to the left and right of the path. The window shows 85° from corner to corner:

```text
tall = tan(diagonal / 2) / sqrt(aspect² + 1)
1440 × 900:  tall = 0.486   →  76° × 52°
```

Fixing the diagonal, and not the width, keeps the picture reasonable in narrow and in very wide windows.

A wider angle makes everything smaller. Text that was readable in the glasses became too small, so menus and pages stand at 70% of their usual distance in the window.

### 3.2 A loop that never ended

The first complete test stopped at the six small lands. The page did not answer any more. The cause was one line that draws the first pictures of a land:

```ts
do work(now); while (!land.stage.ready)
```

`ready` becomes true when a pair is complete. A flag called `single` tells the stage that one picture is enough, and this flag was set in the function that *shows* a pair. The long world shows its title before the first pair is drawn, so there the flag was set in time. A small land draws first and shows later. It waited for a second eye that was never drawn.

The flag is now set in the function that fixes the direction of the head, which always runs before anything is drawn. The general rule is that a condition for finishing has to be set before the work that is meant to finish.

### 3.3 Cards that leaned

In the glasses, a card has to stand in the world. If it were fixed to the display, it would move with every movement of the head, which is unpleasant and destroys the impression of a real place. A card therefore stands upright beside the thing that it describes.

In a window the same card leaned to one side as soon as the player looked steeply down. The geometry was correct: a vertical board seen from above looks like that. In a window, however, no head moves in front of the display, and the reader expects text to be level. Cards and messages are now held flat in front of the camera there. The rule "nothing sticks to the display" belongs to the glasses and not to the world.

![](_assets/luma-010-the-page.jpg)

## 4. A journal without a server

With the glasses, photos and notes are ordinary files. The program that reads the tracker also writes them. A web page has no such helper, so the journal now talks to a *shelf*, which has two operations:

```ts
interface Shelf {
  open(): Promise<{text: string | null, pictures?: Map<string, Blob>} | null>
  put(name: string, body: Blob | string): Promise<void>
}
```

`Files` sends requests to the tracking program. `Browser` stores the same names and contents in IndexedDB, the database that a browser offers to pages. `open` returns `null` if nothing can be kept, for example in a private window. The journal then works until the page closes and says that it is not saved.

One rule was kept from the first version: if a journal exists but cannot be read, nothing is written over it.

The place where one stopped is also remembered. The title then offers "Go on where you were" and "Start from the beginning".

## 5. Sharpness when the GPU does not tell its time

The page chooses its own sharpness. It asks the GPU how long a picture took and draws larger or smaller ones. Chrome answers this question through the extension `EXT_disjoint_timer_query_webgl2`. In Firefox, the page received no times. The time on the CPU does not help, because the CPU only hands over the commands: Firefox reported 3 ms for a picture, whatever the GPU did.

What remains visible is whether refreshes come in time. A small class turns this into a value that the existing rule understands:

```text
once a second:
    if more than 12% of the refreshes were late:
        remember this size as too large, for 20 s, then 40 s, then 80 s …
        report a very long time        → the rule draws smaller pictures
    else if the next size is remembered as too large:
        report a medium time           → the rule keeps the size
    else:
        report a short time            → after four calm seconds, the rule draws larger ones
```

The growing wait prevents the picture from becoming sharper and softer again every few seconds. In a unit test with a limit of 75%, fewer than 12 of 600 seconds were spent above it.

In Firefox 161 on the same laptop, the sharpness rose from 60 to 65, 70 and 80% within 24 seconds, at 59 to 60 pictures a second.

## 6. Building one file

`node build.mjs --page` bundles the script, the style sheet, a picture for the title and the licenses into one HTML file. Four points needed care.

- **No shortening of names.** The library reads the text of its own functions: it translates small JavaScript functions into shaders. A tool that renames variables would change that text. So the script stays readable, and compression by the server does the rest.
- **Letters that end a script.** A browser looks for `</script` without understanding JavaScript. If these letters appear in a string, the page ends there. The build writes them as `<\/script`. The letters `<!--` are treated in the same way.
- **No address for the next world.** With the glasses, the other world is opened by another address with a query. A single file may be shown at places where this does not work, such as inside another page. The next world and place are therefore kept in `sessionStorage`, and the page loads itself again.
- **A message if nothing can be drawn.** A small script before the large one listens for errors and explains that the page needs WebGL 2.

| Part of the file | Size |
|---|---:|
| Script, with library, Three.js and compiler | 2.9 MB |
| Picture for the title | 0.24 MB |
| Whole file | 3.2 MB |
| Whole file, compressed | 0.97 MB |

There are no models, textures or sound files. All of them are computed when the page runs.

## 7. What was tested

`test/window.mjs` opens the file from the disk, in a browser with an empty profile, and plays it: it looks around, walks, pauses, reads about a nest, takes a photo, writes a note, opens the page again, visits the six lands, and returns to the note through the journal. It fails on any error message, and on any request to a network.

| Check | Result |
|---|---|
| Chrome, first valley, 1440 × 900 | 60 pictures and 30 moments a second, sharpness 50 to 60% |
| Chrome, forest at 900 m, sharpness fixed at 100% | 49 pictures and 25 moments a second |
| Firefox 161, first valley | 60 pictures and 30 moments a second |
| Second visit | same place, photo and note still there |
| Page for the glasses, after the change | six lands, notes, both eyes and memory pass |

Other programs were running during all of these measurements.

## 8. Working rules

- **Share the program, and separate its ends.** A pose, a shelf and a number of pictures were enough to describe both.
- **Make every difference searchable.** One constant with one name is easier to review than several small conditions about the size of the window.
- **Rules from one medium need a reason before they move to another.** Cards that stand in the world are right for the glasses and wrong for a monitor.
- **Test from the disk.** A page that is only tested on a development server can depend on it without anyone noticing.
- **Mute every browser that a test opens.** Playwright mutes Chrome by itself. Firefox, started through geckodriver, played the sound of the world to the user.

## 9. Open questions

- The page online does not follow the code by itself. After a change, `worlds/pages.sh` has to be run. Should this happen automatically?
- How does it run on other GPUs, on Windows and macOS, and in Safari?
- Should there be controls for touch? A phone would also need a cheaper way of drawing.
- Should a photo be downloadable? In the browser's database it is safe, but hard to share.

## Sources

- Code: `worlds/luma/window.ts`, `worlds/luma/world.ts` (search for `WINDOW`), `worlds/luma/journal.ts`, `worlds/luma/turns.ts` (`Guess`), `worlds/build.mjs`
- Tests: `worlds/test/window.mjs`, `worlds/test/input.test.ts`
- Diary: `ttmp/2026/12/24/LUMA-010--share-the-worlds-as-one-web-page/`
