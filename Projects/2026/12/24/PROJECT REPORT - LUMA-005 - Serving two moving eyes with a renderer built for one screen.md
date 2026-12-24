---
title: "Serving two moving eyes with a renderer built for one screen"
aliases:
  - LUMA-005 report
  - Reverie on the Luma Ultra
  - Living worlds on the Luma Ultra
tags: [project, project-report, viture, stereo, webgl, threejs, rendering, head-tracking, late-rotation]
status: active
type: project
created: 2026-12-24
project: luma-linux
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
branch: main
tickets: [LUMA-005]
---

# Serving two moving eyes with a renderer built for one screen

A pale tree with orange caps stands in a marsh at night, with the moon behind it. In the browser program *Reverie* this is one picture on a laptop, drawn about 30 times a second. A pair of VITURE Luma Ultra glasses needs two pictures of the same tree, from two points 63 millimeters apart. Both have to move correctly whenever the wearer's head turns, on a display that is refreshed every 16.7 milliseconds. On the laptop of this project, drawing the two pictures at full size took 23 to 29 milliseconds.

This report explains what had to change in the program, and why each solution was chosen. The work was done on 2026-12-20 as ticket LUMA-005. The report was written four days later from the diary, the code and the recorded output of the tests. Unless it says otherwise, it describes commit `f9ed778`, the last one of that day. [[PROJECT REPORT - LUMA-006 - Drawing a world twice on an integrated GPU]] describes the successor, which uses a newer library and several modules of this port.

> [!summary]
> - Drawing the world is too slow for every refresh, while turning a finished picture takes about one millisecond. The port draws one eye per refresh, and at every refresh it turns the last finished pair to the newest direction of the head.
> - Both eyes of a pair have to show the same moment. Every mark in a picture has to belong to the thing that carries it, and neither to the screen nor to a place in the world.
> - Depth and turning were checked on the laptop against calculated values. The ticket contains no observation by a person wearing the glasses.
> - Rereading the code for this report revealed two faults that the tests had not found. The direction of the head is predicted too far ahead, and messages beside the open menu are cut off.

![The Blue Hour as the glasses receive it, reproduced at half size. The left half is for the left eye.](_assets/luma-005-blue-hour.jpg)

## 1. The program before the port

Reverie has two parts. The *engine* creates a world and draws it. The *page* around it, `app.js`, contains the buttons, the map, the journal and a camera that is turned with the mouse. The engine does not depend on the page. The port therefore keeps the engine and replaces the page, whose 880 lines assume one picture on one screen.

The engine does not store a landscape. It calculates the height and the kind of ground at any place from a number called the *seed*. The land is divided into square *tiles* of 16 meters. While the viewer walks, missing tiles up to 108 meters away are built in JavaScript.

For every picture, a function named `tick` moves the animals. One of its arguments is the position of the viewer, so that an animal can react to someone who comes close. The original passes the position of the camera, and the port that of the wearer's head. Leaning toward an animal thus counts as coming closer, without any new code.

The engine makes one picture in six steps:

```text
1 ensure    build missing tiles near the viewer
2 castSun   draw the map of shadows, only after 11 meters of walking
3 movers    move animals and plants to the present time
4 lake      draw the reflection, if water is visible
5 main      draw the world into a texture: a color, a distance and an object number per pixel
6 print     for every pixel of the screen, read that texture and add the lines
```

The dark outlines are not part of the models. Step 6 compares each pixel with its four neighbors and draws a line where a neighbor is much farther away or belongs to another object. The program calls these lines *ink*. The same step adds paper grain, a pattern of fine dots, and darker corners.

![The original on a laptop, in the world called The Silent Choir. One camera draws 1920 × 1080 pixels.](_assets/luma-005-original.jpg)

## 2. What a single screen allows

To Linux, the glasses are a monitor with 3840 × 1200 pixels. The left half goes to the left eye and the right half to the right eye. The display adds light to what the wearer sees and cannot darken it, so black is transparent. A Python process, the *bridge*, sends the page about 120 *poses* a second. A pose is the measured position and direction of the head. [[PROJECT REPORT - LUMA-001 - From USB head pose to stereo pixels on Linux]] and [[ARTICLE - Programming the VITURE Luma Ultra on Linux - Display, six-degree tracking and camera]] describe both connections.

Several assumptions of the original do not hold on this display:

| The original assumes | On the glasses | Section |
|---|---|---|
| One camera with a view 43 to 65 degrees tall, and a zoom | Two cameras, and a view of 29 degrees that the display dictates | 4 |
| The mouse turns the view, which never tilts sideways | The head also tilts sideways, and the reflection in the water has to follow | 4 |
| 30 pictures a second are enough | A late picture moves along with the head instead of staying in place | 5, 6 |
| Building a tile may take 15 ms | No new picture appears during that time | 5 |
| Grain, dots and dark corners have fixed places on the screen | The eyes receive different dots, or dots at a wrong distance | 7 |
| Stripes on animals are calculated from places in the world | The stripes slide over the body of a moving animal | 7 |
| The viewer moves at 3.1 m/s with a bobbing camera | Motion that the body does not feel can cause discomfort | 8 |
| Buttons surround the picture | A button that is drawn once is visible to one eye | 9 |

## 3. The measurement that decided the design

Before anything was designed, a temporary patch drew both eyes in the most direct way. It ran on an i7-1165G7 with integrated Iris Xe graphics, in Chrome without a window, while nothing else was running. Each number is the median of 30 pictures.

| Picture | The Silent Choir | The Blue Hour | The Inland Reef |
|---|---:|---:|---:|
| Original, one eye, 1920 × 1080 | 15.8 ms | 13.2 ms | 14.4 ms |
| Both eyes, 1920 × 1200 each | 28.6 ms | 23.0 ms | 23.5 ms |
| Both eyes, 1440 × 900 each | 20.6 ms | 17.0 ms | 15.9 ms |
| Both eyes, 960 × 600 each | 13.6 ms | 16.1 ms | 13.8 ms |

The times of the processor and the graphics processor are added here. In the running program both work at the same time, so the sum is an upper limit. The tracking software was not running. It needs one and a half to two processor cores, which the finished program has to do without.

Three conclusions followed:

- **Both eyes do not fit into one refresh** of 16.7 ms at full size.
- **Smaller pictures are not enough.** A quarter of the pixels still took 48 to 70% of the time, because part of the work, such as moving the animals, does not depend on the number of pixels.
- **Processing a finished picture is cheap.** Adding the ink to both eyes took 2.6 to 5.3 ms at full size.

The design follows from the third point. *Drawing* the world may take several refreshes. *Showing* the last finished pair is fast, happens at every refresh, and corrects the pair for the newest direction of the head. The glasses can also refresh 90 times a second, but at a useful picture size, one eye and showing need more than the 11.1 ms that would then be available.

```mermaid
flowchart LR
    G["Glasses"] -->|USB| B["viture_bridge.py"]
    B -->|"120 poses a second"| W["world.ts: the page in the glasses"]
    K["remote.ts: the page on the laptop"] <-->|"commands and status"| W
    T["tune.ts: one list of settings"] --> W
    T --> K
    W --> P["pilot.ts: body and head"]
    W --> S["schedule.ts: next job, picture size"]
    W --> E["eyes.js in the engine: draw one eye, show a pair"]
    E -->|"3840 x 1200"| D["Display of the glasses"]
```

## 4. Two cameras for one head

The glass determines the projection. The programs of this repository assume a view of 52 degrees along the diagonal. For 1920 × 1200 pixels this gives a view 45 degrees wide and 29 degrees tall, and a focal length `f` of 2321 pixels: a thing one meter beside the viewing axis, at a distance of `z` meters, appears 2321/z pixels from the center. When the head turns by one degree, the real surroundings move by 40.5 pixels on the glass. The drawn world has to do the same, which excludes a wider view and a zoom.

The left camera is `h` = 0.0315 meters to the left of the head's center, and the right camera the same distance to the right. Both look in the same direction. Without another measure, the moon would appear at the same pixel in both pictures, and everything else would be shifted toward the nose. Earlier work in this repository chose four meters as the distance with zero shift. Each picture is therefore moved sideways as a whole, and the shift of one eye becomes

```text
shift(z) = f · h · (1/z − 1/4) = 73.1 · (1/z − 1/4) pixels       positive: toward the nose
```

### An example to check with the picture

The picture of the marsh is reproduced at half size. The two images of one thing are two shifts apart at full size, and therefore one shift apart here, if each is measured from the left edge of its half.

For the moon, `1/z` is zero, and the formula gives −73.1/4 = −18.3 pixels. The moon should be 18.3 pixels farther right in the right half. The difference, measured at its edge for this report, is 18.3 pixels. For the trunk of the tree it is 13.1 pixels, and the formula can be solved for the distance:

```text
1/z = 1/4 − 13.1/73.1 = 0.2500 − 0.1792 = 0.0708        z = 14.1 meters
```

| Distance | Shift of each eye |
|---:|---:|
| 1 m | 54.8 pixels toward the nose |
| 2 m | 18.3 pixels toward the nose |
| 4 m | 0 |
| 14.1 m, the trunk | 13.1 pixels outward |
| infinite, the moon | 18.3 pixels outward |

### The projection in the code

The element `e[8]` of the projection matrix moves the picture sideways. `side` is −1 for the left eye and +1 for the right, `plane` is 4, and `view.x` and `view.y` are the alignment that the wearer has saved:

```js
e[8]=-side*view.ipd/2/plane/wide+side*2*(view.x??0)/view.width;e[9]=side*2*(view.y??0)/view.height;
for(const k of [0,5,8,9])e[k]/=wider;
```

`wider` is 1 for the display and 1.12 for the drawn picture, for a reason that section 6 explains.

The first design had the opposite sign in the first term. The shift would have been 73.1 · (1/z + 1/4): never zero, and for the moon +18.3 pixels, the value that belongs to a distance of two meters. The error was found when the formula was derived again for the code.

Two more things changed. The nearest visible distance rose from 0.044 to 0.3 meters, because a leaf at ten centimeters would need a shift of 713 pixels. The reflection in the water had to follow a tilted head. The original draws it with a camera below the surface whose vertical angle is reversed, which is correct only for a camera that never tilts sideways. The port calculates `S · camera · S`, where `S` negates the vertical axis. This is correct for every direction of the head. Each eye gets its own reflection, because a shared one would appear on the surface of the water instead of below it.

## 5. One moment, two eyes, several refreshes

A *render target* is a texture that receives a picture instead of the screen. The port has two pairs of them, one to show and one to draw. A small class decides what each refresh draws:

```ts
next(tileWaiting:boolean):Job {
  if (this.half) { this.half = this.built = false; return 'right' }
  if (tileWaiting && !this.built) { this.built = true; return 'tile' }
  this.half = true
  return 'left'
}
```

`half` means that only the left eye is finished, and `built` that the last job was a tile. If a tile is waiting after the second pair, the result is:

```text
refresh      1         2         3         4         5         6         7
job          left a    right a   left b    right b   tile      left c    right c
shown        earlier   pair a    pair a    pair b    pair b    pair b    pair c
turned to    the newest direction of the head, at every refresh
```

The world changes at every second refresh, or at every third while tiles are missing.

### Why both eyes need the same moment

Suppose that an animal beside the trunk swims sideways at one meter per second, and that the right eye shows it one refresh later than the left. In 16.7 ms it moves by 17 millimeters, or 2.7 pixels. This changes the difference between the two pictures by 1.4 pixels per eye. By the formula of section 4, the animal would appear at 11 or 19 meters instead of 14, depending on its direction.

Everything that both eyes need is therefore copied before the left eye is drawn:

```ts
moment = {
  settings, time: clock, body: {x: pilot.body.x, z: pilot.body.z}, view: view(), scale: budget.scale,
  head: {position: new T.Vector3(...ahead.position), quaternion: new T.Quaternion(...ahead.quaternion).normalize()},
}
```

`scale` is the size of the drawn picture, and `ahead` is the predicted head, which section 6 explains. The animals move once, before the left eye. The right eye uses the same `moment` one refresh later, and the pair is shown when both are finished.

Two things are missing from the copy. The function `plan` runs at every refresh, also between the eyes. It sets the colors of the land for the present position of the body, and it can show or hide distant tiles. A walking body moves by 2.3 centimeters in that time, so the differences should be small, but no test examines them.

### Tiles and the size of the picture

The original builds all tiles closer than a certain limit at once. In the port, each tile is a job that takes the place of one eye. The world then changes one refresh later, while the picture still follows the head. A single tile that takes longer than a refresh still delays the display. After a change of the world, the display stays black, and therefore transparent, until the nearest tiles are finished.

A web page cannot interrupt a drawing job, so every job should end within one refresh. A controller reads the measured times once a second. If one eye and showing together take more than 80% of a refresh, the world is drawn at the next smaller size, down to 50% of the width and height. After four seconds with enough room the size increases again, or both eyes are drawn in every refresh. The successor uses the same controller, and section 5 of its report explains it.

## 6. Turning a finished picture

The guide of the ticket calls 100 degrees a second an ordinary glance. At this speed the head turns by 1.67 degrees in one refresh, and the correct picture moves by 68 pixels. If the old picture were shown again, the tree and the moon would be 68 pixels away from their places and then jump back.

For a change of direction alone, the correct picture can be calculated from the old one without any knowledge of the world. Each pixel of the display corresponds to a direction, and the light from this direction is already in the finished picture, at another pixel:

```mermaid
flowchart LR
    X["place on the display"] -->|"A: projection of the glass"| N["direction, relative to the head now"]
    N -->|"D: rotation from now to then"| O["direction, relative to the head when drawn"]
    O -->|"B: projection of the drawn picture"| Y["place in the finished picture"]
```

All three are combined into one 3 × 3 matrix per eye:

```js
A.set(2/p[0],0,(p[8]-1)/p[0], 0,2/p[5],(p[9]-1)/p[5], 0,0,-1);
B.set(o[0]/2,0,(o[8]-1)/2, 0,o[5]/2,(o[9]-1)/2, 0,0,-1);
return out.set(d[0],d[4],d[8],d[1],d[5],d[9],d[2],d[6],d[10]).premultiply(B).multiply(A)
```

`p` is the projection of the display, `o` the projection with which the picture was drawn, and `d` the rotation. The function `show` calculates the matrix at every refresh and reads one color for each pixel. This took about one millisecond for both eyes at full size. The technique is commonly called *late rotation* or *timewarp*.

A test draws a picture for one direction and shows it for another, 2.3 degrees away and tilted. On a scale from 0 to 255, the result differs from a freshly drawn picture by 3.8 on average. Without the turn it differs by 39.6.

![Above: drawn for the direction in which it is shown. Below: drawn for another direction and turned. Each row contains both eyes.](_assets/luma-005-late-rotation.jpg)

### The margin

A turned picture has to extend beyond the display. The world is therefore drawn 12% wider and taller, which costs 25% more pixels. The edge of the display is 22.47 degrees from the center, because tan 22.47° = 0.4136. The edge of the drawn picture is at 24.85 degrees, because 1.12 · 0.4136 = 0.4632 = tan 24.85°. The margin is 2.4 degrees on the left and right. Where it is exceeded, `show` repeats the outermost pixels. Black would be transparent and let the bright room through.

A margin of 20% would cost 44% more pixels. Instead, each pair is drawn for a predicted direction. The program takes the turning speed of the last 40 milliseconds and assumes that it continues for three refreshes, but never for more than ten degrees.

### A worked example, and a fault

Suppose that the head turns at a constant 100 degrees a second, and that the left eye of a pair starts when the head is at 0 degrees. Three refreshes later the head will be at 5.00 degrees, and the pair is drawn for this direction.

| Refreshes after the start | Newest measured direction | Direction of the pair | Difference |
|---|---:|---:|---:|
| 1, shown for the first time | 1.67° | 5.00° | 3.33° |
| 2, shown again | 3.33° | 5.00° | 1.67° |
| 3, only if a tile was built | 5.00° | 5.00° | 0.00° |

At the first showing, one edge of the display needs the direction 22.47 + 3.33 = 25.80 degrees from the center of the drawn picture, which ends at 24.85. About 45 of the 1920 columns are missing there and are filled with repeated pixels.

The guide states instead: "The remaining error at a constant rate is then at most 1.7 degrees." It assumes that a pair is shown from two to four refreshes after its start, and three is the middle. The code is one refresh faster than the guide's figure of the schedule: it shows a pair in the same refresh in which the right eye is drawn. The values are therefore one to three, and their middle is two. The light leaves the display still later, but this does not matter here, because the turn uses the direction measured when `show` runs.

A prediction of two refreshes would give differences of 1.67, 0 and −1.67 degrees, the limit that the guide states. With three, a pair that is shown twice has the same two differences as without any prediction, in the opposite order and direction. As built, the margin is sufficient for sideways turns up to about 72 degrees a second.

This fault was found by reading the code for this report. It has not been measured in a picture, and this program has not been changed. The successor had the same factor of three. There it was corrected on 2026-12-24, together with a unit test that simulates a head turning at 100 degrees a second.

### What the turn cannot correct

The matrix describes a change of direction. A step to the side moves each thing by an amount that depends on its distance. While the wearer walks sideways at 1.4 m/s, the body moves by 4.7 centimeters between two pairs. A mushroom at two meters should then move by 54 pixels, the trunk by 7.7 and the moon not at all. One matrix for the whole picture cannot do this. Walking and the animals therefore advance only when the world is drawn, 24 to 30 times a second in the tests. The diary names a possible remedy, which was not built: the distances stored with the drawn picture could be used to correct the position of each pixel.

### Why the ink comes before the turn

The first design calculated the ink while turning. The final one adds it to each finished eye and then turns the result. The ink needs ten texture reads for each pixel, and turning needs one. The ink also needs exact pixels, while a turned place usually lies between them. An average of two object numbers could be the number of a third object. An average of two finished colors only makes the lines a little smoother.

## 7. What a mark belongs to

### Dots that belong to the screen

The original multiplies every color by a pattern of fine dots:

```glsl
float tone=sin((px.x+px.y)*1.63)*cos((px.x-px.y)*1.63);
```

`px` is the position of the pixel on the screen. This would fail for two eyes. The right eye's picture begins at column 1920, where the pattern has a different phase, so the eyes receive unrelated dots for the same direction. Equal phases would not help either. A mark at the same place in both pictures has zero shift, and zero shift means a distance of four meters. The dots on the trunk would appear ten meters in front of it.

The port leaves out the dots, the grain and the dark corners. The ink stays, because it follows from the things themselves. The successor overlooked one such texture in a brush, and its first wearer reported it within minutes.

### Stripes that belong to the world

The stripes and flecks on surfaces were calculated from the place of each point in the world. For a stone this is correct. An animal that swims forward passes through the pattern, and the stripes slide over its body. The owner had noticed this and asked to "either remove them entirely or if it's easy to fix, make them mesh local".

It was easy, because each animal already keeps a copy of its resting shape. Every corner point of an animal now carries four additional numbers: its position in the resting shape, and a one. The shader chooses with a single expression:

```glsl
vMark=mix(p.xyz,pattern.xyz,pattern.w);
```

`p` is the place in the world. `mix` returns the first value where the fourth number is zero and the second where it is one. For things without these numbers, Three.js inserts the default `[0,0,0,0]`, so stones and plants need no additional data. Each body segment begins at its own origin, and all of them would show the same piece of the pattern. An offset calculated from the segment's number prevents this.

A test draws one animal alone at two places about half a meter apart, while the camera moves along. The two pictures should be equal. Before the correction, 27.8, 16.3, 13.8 and 20.3% of the pixels of four animals changed. Afterwards it was at most 0.1%. Gliders, floating bells and tendrils received the same correction. The gliders still change by 9% without wind. The probable reason is that the phase of their wing beat depends on their x position. The test that would confirm it was not made.

![Two animals before the correction, above, and after it, below. Each is shown at two places.](_assets/luma-005-markings.jpg)

## 8. Walking, and standing in front of an animal

The page adds two movements. The *body* moves with the keys. The *head* moves with the wearer, relative to a reference that the key R stores:

```text
around     = rotation about the vertical axis by (direction of the body − stored direction)
position   = position of the body + around · (measured position − stored position)
direction  = around · measured direction
```

R stores the position and only the horizontal part of the direction. If it stored the complete direction, a wearer who looks down a little while pressing the key would tilt the whole land.

For the case that the tracker's vertical direction is not exact, the guide planned "a second command that stores the full orientation". This became Shift+R, and it contained the fault that R avoids. The land was level in the direction in which the key was pressed and tilted in the others. The unit test examined only that one direction, so it passed. A wearer found the fault three days later in the successor, which uses the same file. Commit `59d4e14` corrected it for both programs. Section 7 of the successor's report derives the error.

The guide made four decisions about walking. No judgment by a wearer is recorded.

- W walks in the direction of the gaze, at 1.4 meters per second, or 3 with Shift.
- The arrow keys turn the body by 30 degrees at once, because a smooth artificial turn is a common cause of discomfort.
- The camera does not bob. The height of the eyes follows the ground smoothly.
- Stones and trunks stop the body and not the head. If the wearer leans forward, the view must not be pushed back.

The key L places the wearer in front of the nearest animals. The first version stood 4.6 meters away, on the straight line to the group. Screenshots of the test showed a boulder in between, and after the next change a flower stem. The final version tries ten places around the group, five meters from its center, and checks the line of sight from the height of the eyes to the middle of the group. It takes the first place with a free view, or else the one with the longest.

## 9. One list of settings, two places

After the first version was ready, the owner asked for "a menu overlay where I can then tweak settings (like rendering ink/soft, etc...)". The file `tune.ts` describes each of the 15 settings once:

```ts
{key: 'growth', name: 'Plants', group: 'World', regrow: true, low: 0, high: 1, step: .1, show: percent},
```

The menu in the glasses and the controls on the laptop are both made from this list, so they cannot disagree. The two pages exchange messages through `BroadcastChannel`, which connects pages of the same address in one browser profile.

The rule of the single moment applies here as well. If the wearer switched the ink off after the left eye was drawn, the right eye of the same pair would lose its lines. A change therefore creates a new settings object, and the pair in progress keeps the old one. Plants, hills and water need new land. The page waits for 0.7 seconds without another change and then builds the land again around the same place.

The menu is drawn once for each eye, shifted so that it appears at 2.5 meters: 73.1 · (1/2.5 − 1/4) = 11 pixels toward the nose. In the picture below, its left edge is at column 121 in the left half and at column 110 in the right half. It is drawn over everything, so a plant at one meter would be covered by a menu that appears behind it. In the successor, the menu is a board that stands in the world.

![The menu in both eyes, at half size. The name of the world, to the right of the menu, is cut off.](_assets/luma-005-menu.jpg)

The picture also shows the second fault that was found for this report. Messages first appeared across the open menu. According to the diary, they "now move to the right of it". They move too far:

```css
#menu.on ~ #note section { padding-left: 46%; }
```

Each `section` belongs to one eye. A percentage in `padding` refers to the width of the surrounding element, and this element covers both eyes. The distance is 46% of 3840 pixels instead of 46% of 1920. The left eye's text begins at column 1766 of 1920 and continues in the right eye's half. The right eye's text is cut off by the edge of the display. The rule is still in the code.

One setting uses the transparency of black. *Your room* makes the sky black. Things beyond 7 meters become darker, and beyond 18 meters they are black as well. What is near remains visible in front of the wearer's own room.

![The setting "Your room". An animal floats above a boulder. The sky and the distant land are black, which is transparent on the glasses.](_assets/luma-005-room.jpg)

## 10. Testing without the glasses

All recorded tests ran without the glasses. Those that read pixels used the real graphics processor, through a Chrome without a window. The bridge replaced the glasses with a simulated head that swings from side to side.

| Test | Compared with | Result |
|---|---|---|
| Depth: a ball at 1, 2, 4 and 60 m, at half size | The formula: 27.4, 9.1, 0 and −8.5 pixels | 27.4, 9.2, 0.0 and −8.5 |
| Turning a finished picture | A freshly drawn picture | 3.8 of 255; without turning 39.6 |
| Both pages, 3840 × 1200, simulated head | 60 refreshes a second | 52 to 60 refreshes and 24 to 30 pairs a second, at 60 to 90% size |
| Menu, with real key presses in both pages | The expected settings | Equal on both sides |
| Laptop version, before and after the port, without moving creatures | Each other, in four worlds | No value differs by more than 2 of 255 |
| 16 unit tests | Head, walking, order of jobs, size, settings | Pass |

In the runs with both pages, one eye took 6.2 to 11.8 ms, and showing a pair 0.9 to 1.3 ms. In eleven of twelve recorded measurements, at least one refresh in a hundred was missed.

In the first two tests, the expected value does not come from the program that is tested. The test of Shift+R lacked this property. It compared the program with the assumption of its author.

The tests also have limits that explain what they did not find. The simulated head turns by at most 31 degrees a second. Two refreshes at this speed are 1.0 degree, well within the margin, so no run could reveal the fault in the prediction. The guide planned a test which would show that each right eye uses the moment of its left eye, but only the order of the jobs is tested.

## 11. What went wrong

| Fault | Found by | Cause and correction |
|---|---|---|
| The left half of the first stereo picture was black. | Looking at the picture | Clearing ignores the viewport, so drawing the right eye erased the left one. A scissor rectangle limits it. |
| A test ball was at −191.6 instead of 27.4 pixels. | The test | The scenery was only hidden, and the engine makes its sky visible again while drawing shadows. The test now removes the scenery. |
| The test of both pages ended after 25 seconds without a picture. | The test | The laptop page had opened as a tab in front of the world, and Chrome does not draw covered tabs. It now gets its own window, as in real use. |
| L led to a place behind a boulder, then behind a stem. | Screenshots | A check of the line of sight from ten places. |
| Closing the terminal did not release the glasses. | Testing the launcher | The bridge now treats this signal like Ctrl+C. |

The other faults have been described: the wrong sign in the design (section 4), the prediction (6), Shift+R (8) and the messages beside the menu (9). A derivation, a wearer and a second reading found them. No test did.

## 12. What is established and what is open

| Statement | Evidence |
|---|---|
| Depth and turning are correct for each eye. | Pixels compared with calculated values, on the laptop |
| The page reaches 52 to 60 refreshes a second. | Simulated head, no window, no tracking software |
| Tracking and stereo work on the glasses. | Not recorded for this port. The successor worked when it was first worn on 2026-12-23. It uses the same bridge, head model, alignment and size controller. |
| The world is comfortable to look at and to walk in. | Nobody has reported on this port. |

Questions by the owner about the keys suggest that the port was used on the same day, but what was seen is not recorded. The last phase of the ticket, measuring and adjusting on the glasses with the wearer, is still marked as open. These questions depend on it:

- How large can the picture be while the tracking software uses the same processor?
- Is the depth comfortable? Most things are farther away than four meters.
- Do the bright daylight worlds work on a display that only adds light? The port starts in The Blue Hour because it is a night scene.
- Does walking look uneven?
- Is the text of the menu large enough, and close enough to the center?

### Next steps

1. Predict two refreshes instead of three, as the successor does since 2026-12-24. To confirm it in a picture, let a simulated head turn faster than 72 degrees a second and count the repeated columns.
2. Calculate the padding of the messages from the width of one eye.
3. Take the colors of the land and the visibility of the tiles into the copied moment, or show that the difference does not matter.
4. If a wearer finds walking uneven, correct the position with the distances of the drawn picture.

### Working rules

- State for every direction of the head at which refresh it was measured. Mixing the times of drawing, showing and light gives a wrong margin.
- Copy everything that two pictures have to share, and replace shared data instead of changing it.
- Attach every mark to a surface. A mark that belongs to the screen appears at a wrong distance, and a mark that belongs to a place slides over everything that moves.
- Compare with a value that does not come from the program itself.
- Look at the pictures that serve as evidence. The diary's own picture of the menu shows the cut-off message.

## Sources

All paths are relative to `/home/manuel/code/wesen/2026-12-17--luma-linux`.

| Source | Content |
|---|---|
| `reverie/src/eyes.js`, `reverie/src/scene.js` | Drawing one eye, turning and showing a pair; the engine and its ink |
| `reverie/luma/schedule.ts`, `pilot.ts` | Order of jobs and picture size; body and head |
| `reverie/luma/world.ts`, `remote.ts`, `tune.ts`, `menu.ts` | The two pages, the settings and the menu |
| `reverie/luma/test/`, `reverie/luma.sh` | The tests; the launcher, with `--sim` for a simulated head |
| `ttmp/2026/12/20/LUMA-005--reverie-living-worlds-on-the-luma-ultra/` | Guide, diary, measurement scripts and pictures |

The commits of 2026-12-20 are `3b1849f` (original source), `2412506` (stripes), `12e818e` (guide and first measurements), `49e74cb` and `ae4bcf0` (two eyes, both pages, tests), `ae10f27` (guide as built) and `f9ed778` (menu and settings).

The times per eye, the missed refreshes and the owner's questions about the keys come from the record of the working session, which is not part of the repository. Distances in the pictures were measured for this report.

Related notes: [[ARTICLE - Why the cross looks closer at infinity - Stereo alignment and depth on the Luma Ultra]], [[PROJECT REPORT - LUMA-003 - From two retinal images to one virtual target]].
