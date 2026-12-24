---
title: "Starfall: deciding a hit once and drawing it twice"
aliases:
  - LUMA-002 report
  - Starfall
  - A head-steered arcade game for the Luma Ultra
tags: [project, project-report, viture, stereo, webgl, threejs, game, head-tracking, testing]
status: active
type: project
created: 2026-12-24
project: luma-linux
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
branch: main
tickets: [LUMA-002]
---

# Starfall: deciding a hit once and drawing it twice

One second into the first wave of *Starfall*, a violet spacecraft 35 centimeters wide is 5.6 meters away from the wearer of a pair of VITURE Luma Ultra glasses. The wearer turns the head six degrees to the right, and the spacecraft breaks into sparks. For this, the program has to decide once whether the head points at the ship. It then has to draw the result twice, from two points 63 millimeters apart, because each eye sees its own half of the display.

Starfall is a small arcade game that runs as a web page in Chrome. The wearer aims by looking, the weapon fires by itself, and moving the head sideways avoids an incoming shot. A mouse can replace the head, so the game also runs without the glasses.

This report explains how the game is built and why, in enough detail to extend it or to build a similar one. The work dates from 2026-12-17 and was committed between 10:26 and 11:26 on that day, under ticket LUMA-002. The report was written a week afterwards from the diary, the source code and the history of the repository. The game was not run again for it. Distances, angles and times of the game follow from its code. Section 12 lists what was measured on the device and what a wearer reported.

> [!summary]
> - The rules run once per frame and do not know that there are two eyes. The finished state is then drawn twice, and no display setting can change the score.
> - The head aims with its direction and avoids shots with its sideways position. A change of direction alone never counts as avoiding.
> - Positions are formulas of the elapsed game time. Above 20 frames per second, the frame rate only changes how late an event is noticed.
> - Lining up the two pictures for the wearer took four revisions in 36 minutes. The decisive one replaced a distance, which ends at infinity, by an offset in pixels.
> - No source records a complete round played in the glasses, and no automatic test covers the sideways movement.

![The first hit, captured by the automatic test on 2026-12-17 with the mouse as input. One ship of the middle row is gone, and the score is 200.](_assets/luma-002-first-hit.png)

## 1. What the game does

The wearer faces 21 ships in three rows of seven. The formation swings from side to side, comes closer and fires. There are five waves, each faster than the one before, and the fifth adds a flagship that takes eight hits. A round is lost at the third hit on the wearer, or as soon as a ship comes within 1.7 meters of the starting point. It is won when the fifth wave is destroyed.

The task was a game in the manner of *Space Invaders* that makes use of the glasses. The glasses measure the direction in which the head points and its position in the room. The design gives each of the two one purpose: the direction aims, and the position avoids.

```mermaid
flowchart LR
    G["Glasses: cameras and motion sensors"] -->|USB| B["viture_bridge.py"]
    B -->|"poses, 120 per second"| P["pose(): head to camera"]
    K["Keyboard, mouse"] --> P
    P --> A["advance(): the rules, once per frame"]
    A -->|"ships, shots, sparks"| S["One scene"]
    A -->|"score, hull, warnings"| H["One store"]
    S --> R["render(): left half, right half"]
    H --> T["hud.tsx: the same text in both halves"]
```

A Python process, the *bridge*, is the only program that talks to the glasses. It sends the page about 120 *poses* per second. A pose is the measured position of the head in meters together with its orientation. To Linux, the display of the glasses is a monitor with 3840 × 1200 pixels. Its left half is visible to the left eye and its right half to the right eye. [[PROJECT REPORT - LUMA-001 - From USB head pose to stereo pixels on Linux]] explains how the poses are obtained and derives the geometry of the two pictures.

| File in `viture-web3d/` | Lines | Content |
|---|---:|---|
| `game/main.tsx` | 242 | Input, poses, rules and the loop |
| `game/art.ts` | 97 | All shapes, built in code |
| `game/hud.tsx` | 44 | The store, and the text drawn from it |
| `web/xr.js` | 273 | Two cameras, their alignment, the connection to the bridge |

Starfall was the second page for these glasses, after a demonstration scene. The work began by moving everything that both pages need into `web/xr.js`, so the game's own files contain no stereo geometry. Three later programs import parts of the same file.

## 2. One step of the game, two pictures

Before the browser shows a new picture, it calls a function that the page has registered. One such call together with its picture is a *frame*. In Starfall, every step of the game happens in this function:

```ts
renderer.setAnimationLoop((now:number)=>{
  const dt=T.MathUtils.clamp((now-previous)/1000,0,.05)
  previous=now
  const ready=pose(now,dt)
  if(ready && !optics.calibrating && read().phase==='active')advance(dt)
  if(read().phase!=='active')lock.visible=false
  render()
})
```

`pose` places the camera where the head is. `advance` applies the rules for a time step of `dt` seconds. `render` draws. During a round, `advance` and the functions it calls are the only code that moves a ship or changes the score. `render` comes last and changes neither, so both pictures show the same instant. A ship destroyed in this frame is missing from both.

If the rules ran once for each eye, the formation would move twice per frame, and the weapon would get twice as many opportunities to fire. A ship at the edge of the aim could be hit for one eye and missed for the other. None of this can happen if the decision is made before either eye is drawn.

The state of the game is kept in two places, according to how often it changes:

- Ships, shots and sparks change in every frame. They are objects in the Three.js *scene*, the tree of objects that the renderer draws, and the rules read and write their positions directly there.
- Score, hull, wave, phase and warnings change only at certain events. They are in a small Redux store, which `hud.tsx` turns into text over the scene, once for one picture and twice for two. In a frame without an event, React has nothing to do.

This separation of rules and drawing is an order of calls and not a boundary between modules. `advance` is defined in the same file that creates the renderer and starts the loop, so a test cannot import it alone. The rules can be tested only from outside, through a browser.

## 3. Where the ship is

`advance` begins by adding `dt` to two clocks. `time` counts from the start of the round and `waveTime` from the start of the wave. The position of every ship is computed from the clocks:

```ts
    pos.set(f.x+.34*Math.sin(time*(.55+w*.13)),f.y+.08*Math.sin(time*2+f.x),
      -5.7+waveTime*(.08+w*.026)-f.y*.8)
```

The coordinate x points to the right, y up, and z towards the wearer, so everything in front of the wearer has a negative z. All lengths are in meters. `f.x` and `f.y` are the ship's place in the formation, and `w` is the number of the wave. The three arguments describe a common swing of 34 centimeters to either side, a vertical movement of 8 centimeters, and an approach at constant speed.

The violet ship from the beginning belongs to the middle row, one column to the right of the center. Its place is `f.x = 0.49` and `f.y = 0`. After one second in the first wave it is here:

```text
x =  0.49 + 0.34 · sin(0.68)        =  0.704 m
y =  0    + 0.08 · sin(2 + 0.49)    =  0.049 m
z = -5.7  + 1 · (0.08 + 0.026)      = -5.594 m
```

The formula does not contain the previous position. Any sequence of frames that adds up to one second therefore puts the ship at the same place, whether there were 60 of them or 90. *Events* are different, because the program can notice them only when a frame is computed.

| Quantity | How it is computed | Influence of the frame rate |
|---|---|---|
| Position of a ship | Formula of `time` and `waveTime` | None |
| Position of a flying shot | Straight line between two fixed points | None |
| Arrival of a shot | First frame after 1.6 seconds of flight | Noticed up to one frame late |
| Next shot of the weapon | First frame in which `cooldown` is at most 0 | Interval rounded up to whole frames |

The last row can be calculated. After a shot, `cooldown` is set to 0.15 seconds, and every frame subtracts `dt`. At 90 frames per second this would take 13.5 frames, so the next shot comes in the 14th, after 156 milliseconds. The weapon then fires at most 6.4 times per second, and not 6.7 times as the constant suggests.

The limit of 0.05 seconds in the loop handles interruptions. If the browser does not call the function for two seconds, the next step is still only 0.05 seconds long. A shot therefore needs at least 32 frames to arrive and cannot arrive unseen. In return, game time runs slower than real time below 20 frames per second. Section 10 describes a test that failed for this reason.

The wave number changes only the constants (values calculated from the code):

| Wave | 1 | 2 | 3 | 4 | 5 |
|---|---:|---:|---:|---:|---:|
| Speed of approach | 0.106 m/s | 0.132 m/s | 0.158 m/s | 0.184 m/s | 0.210 m/s |
| First ship reaches 1.7 m after | 34.9 s | 28.0 s | 23.4 s | 20.1 s | 17.6 s |
| A ship fires every | 2.35 s | 2.10 s | 1.85 s | 1.60 s | 1.35 s |

The lowest row starts nearest, at 5.396 meters, because of the term `-f.y*.8`. In the first wave it takes (5.396 − 1.7) / 0.106 = 34.9 seconds.

## 4. Where the head is

A pose contains a position `p` with three numbers and an orientation `q` with four, a *quaternion*. Both are given in the coordinate system of the tracking software, whose origin and compass direction are arbitrary for the wearer. In the game, the wearer has to start at the origin and look along negative z, towards the formation.

```ts
    const {p,q}=bridge.last
    camera.quaternion.set(q[1],q[2],q[3],q[0]).normalize()
    camera.position.fromArray(p)
    if(center){
      home.copy(camera.position)
      facing.copy(camera.quaternion).invert()
      center=false
    }
    camera.position.sub(home).applyQuaternion(facing)
    camera.quaternion.premultiply(facing)
```

When `center` is set, the current pose becomes the reference. `home` keeps the position, and `facing` keeps the inverse of the orientation. Subtracting `home` gives a displacement along the axes of the tracking software. The rotation by `facing` then turns a movement to the wearer's right into a positive x. The second line reorders the four numbers, because the bridge sends w first and Three.js expects it last.

The start of a round, the key R and every interruption of the tracking set `center`. No command goes to the glasses, because other pages can use the same bridge and keep their own reference.

### When the head is not known

```ts
  if(hardware && (!bridge.open || !bridge.last || bridge.last.s!==0 || now-bridge.lastAt>500)){
```

The game does not trust a pose in four cases: the connection is closed, no pose has arrived yet, the tracking software reports a status other than 0, or the last pose is more than half a second old. The fourth case needs its own test, because an interrupted stream delivers no bad values. The last good one remains in memory.

In all four cases, `pose` shows the warning TRACKING LOST and returns `false`. The loop then omits `advance` but still draws. Ships, shots and clocks stand still, and no hull can be lost while the program does not know where the head is. The next valid pose becomes the new origin. This hold is independent of the phases of a round:

```mermaid
stateDiagram-v2
    [*] --> ready
    ready --> active: Space or click
    active --> paused: P, or the window loses the focus
    paused --> active: P
    active --> lost: third hit, or a ship at 1.7 m
    active --> clear: fifth wave destroyed
    lost --> active: Space or click
    clear --> active: Space or click
```

The same function handles the other inputs. The pointer of the mouse becomes a direction, up to 24.6 degrees to the side. The keys A and D move the camera by up to 22 centimeters, which is the only way to avoid shots with the mouse or with a tracking mode that measures only orientation. The rules see one camera and cannot tell which device moved it. The tests in section 9 depend on this.

## 5. Is the ship hit?

The aim is a *ray*: a starting point and a direction. It starts at the camera, in the middle between the two eyes, and points where the head points. A ship is hit if its center is closer to the ray than 0.16 meters. For the flagship, which is drawn twice as large, the radius is also doubled.

```ts
    const distance=ray.origin.distanceToSquared(pos)
    if(distance<nearest && ray.distanceToPoint(pos)<radius*f.mesh.scale.x){
      target=f;nearest=distance
    }
```

If several ships satisfy the condition, the one nearest to the head is chosen. Now the hit from the beginning can be calculated by hand. After one second, the ship is where section 3 put it, and the head has turned 6 degrees to the right. Suppose that it has also moved 5 centimeters to the right.

```text
head            p = (0.050, 0, 0)
direction       d = (sin 6°, 0, -cos 6°)        = (0.1045, 0, -0.9945)
ship            C = (0.704, 0.049, -5.594)

head to ship    C - p                           = (0.654, 0.049, -5.594)
along the ray   (C - p) · d = 0.068 + 5.563     = 5.632 m
nearest point   p + 5.632 · d                   = (0.639, 0, -5.601)
remainder       C - nearest point               = (0.065, 0.049, 0.007)
miss            √(0.065² + 0.049² + 0.007²)     = 0.08 m, less than 0.16 m: hit
```

With a turn of 5 degrees instead of 6, the same calculation gives 0.17 meters, and nothing happens. The radius is a length in the world, so the permitted error of the direction grows as a ship approaches, from 1.6 degrees at 5.7 meters to 5.4 degrees at 1.7 meters. The ray starts at the head, so a sideways movement shifts the aim as well. To stay on the same ship while avoiding a shot, the wearer has to correct the direction.

### Why one ray is enough for two eyes

The wearer aims with a small ring, the *reticle*, that is attached to the camera four meters ahead. At this distance, both pictures agree exactly. A ship at another distance is displaced relative to the ring by a few pixels, to opposite sides in the two eyes. Compared with the hit radius, this displacement is

```text
displacement / hit radius = 31.5 mm · |1 - z / 4 m| / 160 mm
```

where 31.5 millimeters is half the distance between the eyes and z is the distance of the ship. For 5.7 meters the result is 31.5 · 0.425 / 160 = 8 percent, and for 1.7 meters it is 11 percent. In either eye, the ring shows the true aim to within about a tenth of the hit radius. If one eye had supplied the ray, the aim would be exact for that eye and twice as wrong for the other.

## 6. The incoming shot

At the intervals listed in section 3, a ship chosen at random fires:

```ts
function attack(){
  const mesh=bullet.clone()
  const start=foes[Math.floor(Math.random()*foes.length)].mesh.position.clone()
  mesh.position.copy(start)
  scene.add(mesh)
  shots.push({mesh,start,target:camera.position.clone(),progress:0})
  incoming=2.6-read().wave*.25
}
```

The last `clone` contains the rule. It copies the position that the head has at this moment. If the shot aimed at the moving camera instead, no movement could avoid it.

The flight takes 1.6 seconds from any distance, during which `progress` grows from 0 to 1. The outcome is decided in the first frame in which it has reached 1:

```ts
    if(Math.abs(camera.position.x-shot.target.x)<.1){
      flash=.26
      update({hit:true,hull:read().hull-1,combo:0})
      sound(160,36,.3)
      if(!read().hull){end('lost');return}
    }else update({score:read().score+50})
```

```text
0 s                 0.448 s                                        1.6 s
|-------------------|----------------------------------------------|
launch:             DODGE appears if the head                      decision:
target.x is stored  is still within 10 cm of target.x              |x - target.x| < 0.10 m is a hit
```

After the warning, the wearer has 1.15 seconds to move 10 centimeters. Three properties of this rule matter to anyone who changes it:

- **Only x counts.** A change of direction alone is not an evasion, and neither is ducking. A real turn of the head also moves the glasses a little to the side, because they are worn in front of the neck. How far is not recorded.
- **Time decides, not contact.** A test for contact can overlook a fast object that jumps over the player between two frames. Here every shot reaches `progress` 1 in some frame.
- **Chance affects only the picture.** The starting point of a shot is used only for drawing. The poses and the time steps therefore determine the outcome of a round, and a test could replay a recorded path of the head and demand an exact score. No such test exists.

### A gap when the origin changes

`shot.target` is a position in the coordinates of the game. R and every recovery of the tracking replace these coordinates, but the shots in flight are not converted. Suppose that the head is 15 centimeters to the right of the origin when a shot is launched, and that the wearer presses R before it arrives. The head is now at x = 0 and the target still at 0.15, so the shot counts as avoided although nobody moved. Conversely, a wearer who has moved from 0 to 0.12 and then presses R is hit.

This gap was found by reading the code and has not been tried in the running game. Removing the shots in flight whenever `center` is set would close it.

## 7. Two pictures of one state

After the rules have finished, `render` in `web/xr.js` draws the scene once for each eye:

```js
      stereo.eyeSep = optics.separation;
      stereo.update(camera);
      renderer.setScissorTest(true);
      renderer.setScissor(0, 0, w / 2, h);
      renderer.setViewport(optics.x, optics.y, w / 2, h);
      renderer.render(scene, stereo.cameraL);       // left half -> left eye
      renderer.setScissor(w / 2, 0, w / 2, h);
      renderer.setViewport(w / 2 - optics.x, -optics.y, w / 2, h);
      renderer.render(scene, stereo.cameraR);       // right half -> right eye
      renderer.setScissorTest(false);
```

`StereoCamera` derives two cameras from the one that the rules used, 31.5 millimeters to its left and to its right. The *viewport* is the rectangle into which a picture is projected, and the *scissor* rectangle limits which pixels may change. The alignment of the next section moves the viewports, while each picture has to stay in its own half.

For the game, one equation from the first report is sufficient:

```text
shift of an object = 73.1 px·m · (1/z - 1/4 m)
```

The factor is the focal length of the picture times half the distance between the eyes, 0.0315 meters. For a diagonal field of view of 52 degrees and 1920 × 1200 pixels per eye, the focal length is √(960² + 600²) / tan 26° = 2321 pixels. With a positive shift, an object moves to the right in the left picture and to the left in the right picture, and appears closer than four meters. A negative shift does the opposite.

![The same round a moment later, in two halves of 640 pixels. Score and reticle are at the same place in both halves. The planet is not.](_assets/luma-002-two-eyes.png)

This capture from the first test permits a check by hand. Each half has only 640 × 800 pixels here, so the focal length is 1050 pixels. The left edge of the planet is 31 meters away, and its places in the two halves should differ by twice the shift:

```text
2 · 1050 px · 0.0315 m · (1/4 - 1/31) = 14.4 px
```

In the file, the edge is at x = 347 in the left half and at about 361 in the right half. The ships differ by 4 to 5 pixels, where the equation gives between 4 and 5.4. The reticle does not differ at all.

The size of the window decides whether the game draws two pictures. At 3840 × 1200 pixels it does, at 1920 × 1200 it does not, and at any other size the key V decides. The glasses also report their display mode, but the game ignores it, because on the real device the reply to a successful change still contained the old mode.

## 8. Alignment and depth

The equation says at which pixel an object is drawn. It does not say whether the wearer's eyes can merge the two pictures into one. With the first version, the wearer reported that they did not overlap properly. The setting for this went through four revisions in 36 minutes:

| Committed | What the keys `,` and `.` changed | What the wearer reported next |
|---|---|---|
| 10:50 | The distance at which both pictures agree, from 2.67 to 8 m (at most 9.1 px per eye). | "the further the value the easier it is", but 8 m was not enough. |
| 10:53 | The same distance, up to infinity (at most 18.3 px). | At infinity, the reference cross seemed to be 3 to 4 m away. |
| 11:13 | The position of the two pictures, up to 40 px. Depth became a separate setting, and Enter saves. | 40 px was not enough. |
| 11:25 | The same position, up to 96 px, ten at a time with Shift. | 72 px was comfortable, and the cross seemed to be about one meter away. |

The third revision is the decisive one. In the equation, the distance of agreement is the 4 in 1/4. It contributes a constant that is equal for all objects, so changing it moves the whole picture. A distance is an unsuitable control for this, because it ends at infinity, only 18.3 pixels from the starting value. The value that the wearer later found comfortable is almost four times as large. The revised control sets the constant directly, in pixels, and leaves the part that depends on z to a percentage:

```text
shift of an object = X + 73.1 px·m · Depth · (1/z - 1/4 m)
```

[[ARTICLE - Why the cross looks closer at infinity - Stereo alignment and depth on the Luma Ultra]] develops this step by step. It was written before the last revision and still states the limit of 40 pixels. [[PROJECT REPORT - LUMA-003 - From two retinal images to one virtual target]] explains how far the geometry accounts for what the wearer saw. All reports in the table concern the still cross of the alignment view, not the moving game.

### What the settings do to the game

X moves everything equally. Depth changes the differences between near and far, as these calculated shifts for X = 0 show:

| Object | Distance | Depth 100 % | Depth 50 % |
|---|---:|---:|---:|
| Edge of the planet | 31 m | −15.9 px | −8.0 px |
| Middle row at the start | 5.7 m | −5.5 px | −2.7 px |
| Reticle | 4 m | 0 | 0 |
| Ship that ends the round | 1.7 m | +24.7 px | +12.4 px |
| Shot after nine tenths of its flight | 0.57 m | +110 px | +55 px |

An approaching shot is displaced much more than any ship. A wearer who cannot merge its two pictures can reduce Depth without losing the alignment. At 0 percent both eyes receive the same picture, and a shot is seen to approach only because it grows.

The rules read none of these settings, so the same movements give the same score with every alignment. The text over the scene is HTML, which the viewports do not move. The page therefore writes the same offsets into two CSS variables, with the opposite sign for y, because CSS counts downwards and WebGL upwards. While the alignment view is open, the loop omits `advance`.

Enter stores the values in the browser under the name `luma.optics`. When the page is loaded, it checks them:

```js
    for (const [key, [min,max]] of Object.entries(bounds)) {
      if (Number.isInteger(saved?.[key])) settings[key] = clamp(saved[key], min, max)
    }
```

A value is used only if it is an integer, and it is limited to the permitted range. A `try` around this code catches a damaged or blocked store, so that the page can always draw. The limit of 96 pixels allows a strip of 5 percent to be cut off at the edge. The values belong to the browser profile and the address, so later programs at the same address use them too.

## 9. Testing without the glasses

`game-smoke.mjs` opens the real page in an invisible Chrome window, presses keys and reads the text. It has three parts:

| Simulated | Required result |
|---|---|
| The mouse, which never moves | The first hit scores. P pauses, and V doubles the text. A player who never moves ends with HULL LOST. Space starts again. |
| A window of 3840 × 1200 pixels and the alignment keys | With X = 42, the crosses are at 960 + 42 = 1002 and 2880 − 42 = 2838, and the text has moved by 42 pixels. Values survive a reload. X stops at 96. |
| A false bridge that sends poses | Status 1 holds the score at 0. Valid poses let it rise. Without poses, TRACKING LOST appears. M switches to the mouse. |

The false bridge replaces the connection inside the browser. Its first message contains a contradiction on purpose: it announces `2d60`, a mode with one picture, to a window with the width of two. The page must show two pictures, because the real device had behaved in this way. Then the test sends poses:

```js
  const sample=(s,x=0)=>socket.send(JSON.stringify({type:'pose',p:[x,0,0],q:[1,0,0,0],s}))
  sample(1)
  await page.keyboard.press('Space')
  await page.waitForSelector('aside')
  assert.equal(await page.locator('strong').first().innerText(),'000000')
  const timer=setInterval(()=>sample(0),100)
```

The function `sample` accepts a sideways position `x`, but no call uses it, and no test presses A or D. The suite therefore proves that a motionless player is hit. It does not prove that a moving player is missed, which is the main rule of section 6. Waves 2 to 5, the flagship, the loss by approach and the key R have no test either.

A second script, `smoke.mjs`, checks the drawing on the demonstration page. It draws one small square four meters ahead and computes the center of the bright pixels in each half. After two steps in X and one in Y, the centers must have moved by (+2, −1) and (−2, +1) pixels. An offset with the wrong sign cannot pass.

## 10. What went wrong, and how it was found

**The keys went to another window.** The game filled the display of the glasses, but key presses did not reach it. The active window had the identifier 37748739, and the game had 73400323. The launcher had moved the game to the display and made it full-screen, and neither of these gives a window the keyboard. `show.sh` now also sends the window manager the command `focus`.

**A test waited for text that disappears.** The first test of the alignment keys expected a readout that vanishes after two seconds, and failed with `page.waitForFunction: Timeout 30000ms exceeded.` The test now opens the alignment view with C, in which the readout stays.

**A motionless player survived for too long.** During the work on the third revision, the test for HULL LOST exceeded its limit of 45 seconds. The page had 1280 × 800 pixels, a size at which the test had passed before. The diary records the remedy, a page with a quarter of the pixels, but no explanation. The time step provides one, calculated for this report. The first three shots start at 1.50, 3.85 and 6.20 seconds and arrive 1.6 seconds later, so a motionless player loses at 7.8 seconds of game time. With steps of at most 0.05 seconds, this takes at least 7.8 / 0.05 = 156 frames. The page must have drawn fewer than 156 / 45 = 3.5 frames per second. Why it was so slow is not recorded.

**One key deleted the alignment.** In the third revision, `0` reset all settings. A wearer who only wanted flat depth lost the offsets and had to press a key 40 times to restore them. No test failed, because the test expected the reset. Now `0` changes only Depth.

## 11. What later work showed

*The hold is necessary.* According to [[ARTICLE - Programming the VITURE Luma Ultra on Linux - Display, six-degree tracking and camera]], the tracking needs 1.5 to 5 seconds after its start to become stable. During this time it reports status 1, and the position jumps by up to 18 centimeters. An evasion needs 10. Without the test of the status, such a jump could decide a shot.

*The origin contains the tilt of the head.* `facing` is the inverse of the complete orientation, including a downward tilt at the start of the round. If the head points 10 degrees down at that moment, the floor appears rolled by 7 degrees after a turn of 45 degrees (calculated). [[PROJECT REPORT - LUMA-006 - Drawing a world twice on an integrated GPU]] describes the same construction in another program, where the wearer noticed the tilt within minutes. The later worlds keep only the horizontal direction. The design document of the first of them considered the complete orientation acceptable for Starfall, because the game has no horizon. It does have a floor of lines, and both pictures above show its straight far edge. Nobody has reported a tilt in the game.

## 12. What is established and what is open

| Statement | Evidence |
|---|---|
| The bridge delivered 120 to 122 poses per second. At first they were unstable. After a restart of the tracking, 42 of the next 120 were stable, and later the status was 0. | Measured on the device |
| The display of the glasses ran with 3840 × 1200 pixels at 90 Hz. | Measured on the device |
| Hits, pause, defeat, new start, loss of the tracking, alignment and saving work. | Automatic tests with simulated input |
| The offsets are correct to the pixel in both halves. | Automatic test of drawn pixels |
| X = 72 px is comfortable. | Report of one wearer, about the still cross |

The sources contain no record of a round played in the glasses. They do not say whether the eyes can merge a shot at 57 centimeters, whether the later waves are playable, how many frames per second the page reached at full size, or how long a movement of the head takes to reach the picture.

### Next steps

1. Add the missing test. Let the false bridge change `x` between 0 and 0.15 at each DODGE, and require a full hull at the time when a motionless player would have lost.
2. Remove the shots in flight when the origin changes, and test this with the key R.
3. Keep only the horizontal direction in `facing`.
4. Move the rules into a module without a renderer, as LUMA-006 did. A round can then be computed without a browser and replayed from recorded poses.
5. Play all five waves in the glasses. Record the tracking mode, the status and the outcome together, and measure the frame rate.

The ticket's guide suggests a smaller first exercise: a fourth shape of enemy, without changing the rule for scoring.

### Working rules

- Decide once and draw as often as necessary. An eye or a setting must not be able to change the outcome.
- Compute positions from the elapsed time, and state for every event how late it can be noticed.
- When the input is unknown, stop the rules and keep drawing.
- Offer a correction in the unit in which the error occurs. Here this was pixels and not meters.
- Limit a test of game time by counting frames, because its real duration depends on the speed of the computer.

## Sources

All paths are relative to `/home/manuel/code/wesen/2026-12-17--luma-linux`. The game's files have not changed since 2026-12-17. `web/xr.js` has two small additions from 2026-12-20.

| Source | Content |
|---|---|
| `viture-web3d/game-smoke.mjs`, `smoke.mjs` | The two browser tests |
| `viture-web3d/show.sh`, `README.md` | Start with `./show.sh game`, and the list of keys |
| `ttmp/2026/12/17/LUMA-002--starfall-stereo-arcade-and-intern-guide/` | Guide for newcomers (written before the alignment existed) and diary |
| Commits `ef10e82`, `aaea8ce`, `f27debb`, `deb850d`, `1f24014`, `18c2758` | The game, the focus, and the four revisions of the alignment |

Related notes: [[PROJECT REPORT - LUMA-001 - From USB head pose to stereo pixels on Linux]], [[ARTICLE - Why the cross looks closer at infinity - Stereo alignment and depth on the Luma Ultra]].
