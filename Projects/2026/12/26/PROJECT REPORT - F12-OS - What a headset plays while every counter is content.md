---
title: "F12-OS: What a headset plays while every counter is content"
aliases:
  - "F12-OS: headsets on USB"
  - "Isochronous sound in a small kernel, and a film that was silent after 0.3 seconds"
tags:
  - project
  - operating-systems
  - usb
  - audio
  - real-time
  - testing
  - f12-os
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a headset plays while every counter is content

A film played in a simulated laptop, and a USB headset was plugged in. The driver found it after 0.12 seconds, and the sound moved over. For six seconds the kernel reported what a good driver wants to report: no packet missed, no frame late, the film's place moving on by 48,000 frames a second. The simulator writes everything that its headset plays into a file. The film was in it for 0.30 seconds. After that the file had silence.

The kernel is Glimmung, part of F12-OS: small kernels for one laptop, a Framework Laptop 12, and a textbook that explains them. On 26 December 2026 it got a driver for headsets on USB. This report has three subjects. The first is how sound gets to a device that takes a packet every millisecond and never asks twice. The second is how two clocks that disagree are kept together. The third is the silence, its cause in a part that had worked for a day, and the question that no counter had been asked.

> [!summary]
> 1. USB carries sound in *isochronous* transfers: the bus keeps room for them in every interval, and nothing that is lost is sent again. So the samples have to be in memory before their millisecond begins. The kernel guarantees that, and a script only fills a ring in time.
> 2. The laptop counts milliseconds by its crystal and the headset plays by its own. With a difference of 100 parts in a million, 288 samples are missing after a minute. The device therefore reports how many it wants, and the packets change their length.
> 3. The film was silent because two lengths had been one variable: how far the programs have written, and how far the ring has been filled. The ring of the built-in sound chip was so long that they had always been equal.
> 4. All counters asked "did what was written arrive?". Nobody asked "was all of it written?". A test at the other end of the way, where each sample has its number as its value, answers both.

**Status.** Built. The kernel's part and the reading of descriptions are tested on the desk computer, and the whole has run in the simulator, twice plugged and pulled during a film and once plugged during one. **No real headset has been plugged into the laptop yet.** Where the text says how real devices behave, it names its source. The code is in a private repository.

## 1. Four kinds of transfers

A USB device has *endpoints*, numbered places to which or from which bytes go. Each is of one of four kinds (USB 2.0, section 5.4):

| Kind | Used by | What the bus promises | A lost packet |
|---|---|---|---|
| control | everybody, for settings | some time is always kept free | is sent again |
| bulk | a disk | nothing about time | is sent again |
| interrupt | a keyboard | the device is asked at a fixed interval | is sent again |
| isochronous | a headset, a camera | room for so many bytes in every interval | is lost |

For sound, sending again would be of no use. A sample that comes 5 ms late is as wrong as one that never comes, and repeating it would take the room of the next one. So the reliability has to come from somewhere else: whatever is to be played in a millisecond must lie in memory before that millisecond begins, for every millisecond, for as long as something plays.

One *frame* is one sample for each ear, 4 bytes at 16 bits. With 48,000 frames a second, each interval of 1 ms takes 48 frames, 192 bytes.

## 2. Who guarantees the millisecond

Drivers in Glimmung are programs in JavaScript, each in a process of its own. Such a program can lose the processor for some milliseconds at any time, or stop to collect garbage. It cannot promise anything for the next millisecond. So the work is divided by time:

```mermaid
flowchart LR
  P["programs: a film, a tone<br/>0.2 to 2 s ahead"] --> M["mixer, JavaScript<br/>a turn every 50 ms"]
  M -->|"put(first, samples)"| R["ring in the kernel<br/>320 ms"]
  R --> Q["packets at the controller<br/>16 ms"]
  Q -->|"one each ms"| H["headset"]
```

The kernel always has 16 ms of packets at the controller, and an interrupt every 2 ms to add new ones. Its ring holds 61,440 bytes, which are 320 ms. The driver in JavaScript fills it, and has to come in time only within these 320 ms.

```text
      done             queued                       done + ring
   ----+----------------+----------------------------+----------->
       | the controller | written, or silence        | no place yet
       | has them       |                            |
```

One rule makes the ring harmless: **what has been played becomes silence at once.** If the program that writes stops, one hears nothing. Without this rule one would hear the last 320 ms again and again, until somebody pulls the plug.

A write names the number of its first frame, counted since the beginning. The kernel can then tell three cases apart: the frames have a place, they come too late and are counted, or their place is not free yet and the write is refused.

## 3. Two crystals

Forty-eight frames in each millisecond would be right if both sides had the same millisecond. The laptop counts it with its crystal, and the headset plays with its own. Differences of 100 parts in a million are usual. Such a headset plays 4.8 frames a second more than it gets, and after a minute it lacks 288, which are 6 ms. Devices keep only a few milliseconds in store, so the store runs empty, and one hears a click. A headset that is too slow runs over instead.

There are three answers to this, and a device says in its description which one it has:

- **Synchronous:** the device follows the millisecond of the bus.
- **Adaptive:** the device follows the speed at which samples come.
- **Asynchronous:** the device keeps its own clock and says how many frames it wants. The computer follows.

For the third there is a second endpoint in the other direction, the *feedback* endpoint. It carries one number again and again: frames for each interval, with a fraction. At full speed these are three bytes with 14 bits behind the binary point. `0c0000h` is 48, and `0c0014h` is 48.00122.

The kernel adds the number up and sends what is whole:

```c
u32 all = p->phase + (p->speed << p->each);   /* 16 bits behind the point */
p->phase = all & 0xffff;                      /* the rest belongs to the next one */
return all >> 16;                             /* 48, 48, 48, ... and then a 49 */
```

At 48.00122 one packet in about 820 has 49 frames. No error is left over, because the rest of each division stays in `phase`.

**The standard and the devices disagree.** Many devices write the number with the point at another place. Linux takes the first number that arrives, shifts it until it is near the expected one, and shifts all later ones by as much. We do the same. A number that is more than an eighth away from the right one counts for nothing, and the next one is examined anew.

### 3.1 Testing a clock that one does not have

The simulator's headset has no clock of its own. It takes what comes. So the kernel's file is compiled on the desk computer together with a model of the controller and of a headset, and the model plays a minute of sound in less than a second. Each frame has a number as its value. Two questions are asked at the headset's end: is every frame there, once, in its order? And how does the store of the headset move?

With a clock that is 300 parts in a million off, and a number from the device in each millisecond, the store stays within 0.6 frames of where it began. A model that loses one interval in 100 gets silence in these places, and the order of the other frames stays. Eight kinds of headset are tested, with 2.7 million comparisons.

## 4. What a headset says about itself

Before the first sample a driver has to choose a setting. A sound device describes itself as *boxes joined by cables*:

```text
 [from USB]    ──▶ [mute, volume] ──▶ [headphones]
 [microphone]  ──▶ [mute, volume] ──▶ [to USB]
```

Beside the boxes there is an interface for each direction, with several settings. Setting 0 has no endpoint and is silent. Every other one says what goes through it: channels, bits, frames a second. The driver follows the cables from a stream to a box that a person knows, such as "headphones", and takes 48,000 frames a second, two channels, and 16 bits, because there is nothing more to play.

Descriptions from the real world were needed here even more than for keyboards. There is a public collection of what Linux users have reported about their devices. Seventeen were chosen from it: headsets, sound cards, and some that are odd. The test has the expected setting for each, written down by hand from its description.

One device was refused at the first start: the simulator's own. It gives the version of the class as 4, and only 1, 2 and 3 exist. Linux takes every number that it does not know for version 1. A strict reading of a standard is a good rule for what one sends, and a poor one for what one accepts, if the only consequence is that nothing is heard.

## 5. The silence

The first film on the simulated headset could be heard for 0.30 seconds. Three attempts were heard for 14,350, 14,446 and 14,089 frames. The film writes blocks of 4,800, and none of these numbers is a multiple of it. All are a little less than the ring's 15,360 frames.

### 5.1 The wrong place

A length just below that of the ring points at the ring: at the moment when the writing returns to its beginning. This was the first suspicion, and it was wrong. The test of section 3.1 had gone round that ring about 190 times in each of its runs and compared every frame. The time that was spent there was not spent because the evidence was weak. It was spent because "a round of the ring" sounded like an explanation.

### 5.2 Asking after each block

What helped was to let the film ask for all counters after each block:

| After | Blocks written | The film goes to | The ring has room to | Missed | Late |
|---|---|---|---|---|---|
| 4 ms | 1 | 6,096 | 15,456 | 0 | 0 |
| 5 ms | 2 | 10,896 | 15,552 | 0 | 0 |
| 7 ms | 3 | 15,696 | 15,600 | 0 | 0 |
| 8 ms | 4 | 20,496 | 15,696 | 0 | 0 |
| 129 ms | 5 | 25,296 | 21,504 | 0 | 0 |

Four blocks arrive within 8 ms. A film writes half a second ahead, so that the processor can rest meanwhile. From the third block on, the film was ahead of the ring's room. The third lost its last 96 frames, and the fourth had no room at all. The film had begun at place 1,296, and the room ended at 15,600 when the third block came. That makes 14,304 audible frames. The recording of this run has 14,302.

### 5.3 The cause

The mixer adds up what several programs play, and puts the sum into the ring. It had these two lines, some way apart:

```js
stop = Math.min(Math.max(to, filled), end);   // no further than the ring's room
// ... mix and put everything before stop ...
filled = to;                                  // and all of it is there now
```

The first line knows that the ring can be too short. The last line does not. After it the mixer believed that the fourth block was in the ring, and nothing ever put it there. The built-in sound chip has a ring of 2.4 seconds, and a program may write at most 2 seconds ahead. So `to` had never been greater than `end`, and the two lines had never disagreed.

With the headset they disagreed at the first film. From then on every new block was put at its own place, far ahead, where the ring had no room either. The kernel sent a packet in every millisecond, in time, and each was full of silence, because a place that nobody has written is silent.

### 5.4 The repair

One variable had two meanings, so it became two:

- `filled`: so far the programs have written.
- `reach`: so far the ring has it.

Every 50 ms the mixer looks whether `reach` is behind `filled`, and goes on from there with the room that has become free. A change of the past, such as a new volume or a pause, is calculated from the earlier of the two places.

After the repair, in the simulator: a film on the headset is heard for 2.95 seconds until the plug is pulled, without a break, and then for 2.97 seconds on the speakers. Between them lies a pause of 0.15 seconds. In the other direction the headset plays about 0.4 seconds after it was plugged in.

## 6. What the counters had been asked

Each of the counters was right. That is worth a closer look, because it is the usual state of a system in which something is wrong and nobody notices.

| Counter | Its question | Its answer |
|---|---|---|
| missed | Did a packet fail to go out in its millisecond? | no |
| late | Did frames come after their moment? | no |
| the film's place | How many frames has the clock gone on? | 48,000 a second |

All three begin at the ring and look towards the headset. The fault lay before the ring. No counter began at the program that plays and ended at the ear.

The recording was at the ear, and that is why it knew. So the new test was put there as well. The model of a ring is given to the real mixer. Every frame that a program writes has its own number as its value. At the other end all numbers have to come out, in their order, none twice. The test does this for rings of 0.16 to 1 second and for programs that write 0.2 to 1.9 seconds ahead. With the old mixer four of its 21 checks fail.

**A check that could not fail.** The script that looked at the recording had a test for clicks as well: a jump from one sample to the next of more than 400. The tone in the recording was 239 high. No click could have reached the limit. The limit is now derived from the tone itself: a sine of a known pitch follows from its last two samples, and whatever does not follow is a break. This sharper check found one break that is still there, on the speakers, at the moment when the simulator was told to add the headset. The kernel learns of the new device only later, so the simulator's own mixing is the likely cause. That is a guess.

## 7. What holds elsewhere

- **Other systems divide the same way.** Linux has the ring and the packets in the kernel (`sound/usb/endpoint.c`), and a server in user space mixes. The lengths differ, and so does the name for running dry: *underrun*.
- **Any two buffers of different length have this fault in them.** A program that writes into a longer buffer than the next one has must remember two places. If it remembers one, it works until somebody shortens the second buffer.
- **The point of the feedback number is not where the standard puts it.** Every driver for USB sound needs a rule for that.
- **Only for this kernel:** the numbers 16 ms, 2 ms and 320 ms. Whether 16 ms are enough on the laptop is open. Another device on its bus, the camera, has shown that its controller can be late.

## 8. What is open

- No real headset has been tried. Its feedback, its volume and its microphone are known from descriptions only.
- With 32 bits in a sample the ring has 160 ms, and a mixer that does not run for more than about 100 ms leaves a gap. It is counted.
- The laptop's rules, written before the run: an output at most 1 second after the plug; at most 0.5 seconds of silence when it is pulled; a tone of 60 seconds without a click, and without a missed packet; and the microphone listens only after a person has pressed for it.

### 8.1 Working rules

- Give each length a name of its own, also if two of them are equal today.
- When a function limits what it does, let it return how far it came, and use that number.
- Put at least one test at the end where a person would be.
- Before a check is trusted, let it fail once.
- When a number resembles a known one, look for a second piece of evidence before you follow it.

## Related notes

- [[PROJECT REPORT - F12-OS - Which sample is being heard now]]: the built-in sound chip, the ring of 2.4 seconds, and how a film finds its tone.
- [[PROJECT REPORT - F12-OS - What has to come back when a cable does]]: how the kernel learns that something was plugged in.
- [[PROJECT REPORT - F12-OS - Who holds a key when several keyboards are there]]: the other new devices of the same day.

## Sources

- *Universal Serial Bus Specification*, Revision 2.0: sections 5.4, 5.6, 5.12.4 and 5.12.4.2.
- *Device Class Definition for Audio Devices*, 1.0 and 2.0; *Audio Data Formats* 1.0; *Terminal Types* 1.0.
- Linux 7.3: `sound/usb/endpoint.c`, lines 1889 to 1909 (the first number of the feedback); `sound/usb/card.c`, line 343 (an unknown version).
- The collection of `lsusb` outputs at <https://github.com/linuxhw/LsUSB>, fetched on 26 December 2026.
- In the private repository: ticket F12-HOTPLUG, its third guide and step 14 of its diary; `kernel/usbplay.c`, `js/drivers/usbaudio.js`, `js/drivers/mixer.js`; the tests `host/playtest.c`, `usbaudiotest.mjs` and `movetest.mjs`.
