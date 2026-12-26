---
title: "F12-OS: Which sample is being heard now"
aliases:
  - F12-OS sound
  - An HD Audio driver in JavaScript
  - A sound buffer that is long and can still be changed
tags:
  - project
  - operating-systems
  - hardware
  - audio
  - real-time
  - measurement
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Which sample is being heard now

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The laptop is a Framework Laptop 12 with a 13th-generation Intel processor and a Realtek ALC285 sound chip. In Glimmung, the largest of these kernels, drivers are programs in JavaScript that run outside the kernel. This report describes the one for sound: how it asks the chip what it is, how samples get from memory to the loudspeaker, why nothing announces that they came too late, and how a program that shows a film learns which sample a person hears at this moment.

> [!summary]
> - A sound controller plays whatever its memory holds. If a program is late, the samples of the last lap are heard again, and no register says so. A ring that is cleared behind the reader turns every delay into silence that can be counted.
> - A long buffer needs few wake-ups and usually makes a pause late. It does not have to: everything that the controller has not fetched yet is ordinary memory and may be written again. Here 2 s can be written in advance, and a pause is silent after 20 ms.
> - Pictures follow the sound. The driver answers with a pair, a sample's number and the time at which it is heard. For ten minutes on the laptop this clock met its limit of 1 ms, and in the one-minute run it was never more than 0.021 ms off.
> - Much of a sound driver can be proved without a sound, because the samples travel under a number that no converter needs to take.
> - The worst mistake, every tone at full strength, was found in a simulator's sound file. Two clicks in such a file were not ours but the simulator's, and the phase of the wave proved it.

**Status.** 25 December 2026. A person has heard tones from the speakers and through headphones, and one stream with a pause and a second program beside it. The microphones have heard the speakers. A stream ran for ten minutes without a gap, unheard. Whether the stream that was heard had a click was not said. All measurements come from one laptop on one day.

## 1. Three parts between a number and a loudspeaker

A loudspeaker needs a voltage that follows the sound. Memory holds numbers: 48,000 for each second and each channel, 16 bits each. A pair for the left and the right channel is a **frame**, four bytes. Three parts lie between memory and the loudspeaker.

```mermaid
flowchart LR
    S[service in JavaScript] -->|writes| M[ring in memory]
    M -->|DMA| C[controller, a PCI device]
    C -->|serial link, 48,000 link frames a second| K[codec ALC285]
    K --> D[converter 02]
    D --> P1[pin 14, speakers]
    D --> P2[pin 21, headphones]
    C -->|interrupt after each period| S
```

The **codec** turns numbers into voltages. It holds the converters, the amplifiers and the switches. The **link** is a serial bus whose time is cut into frames of 20.83 µs. Each carries one command to the codec, one answer, and the samples of all streams for that moment. The **controller** reads commands and samples from memory by itself (DMA) and writes answers there.

The interface of all three is Intel's High Definition Audio specification. Controllers of this kind have the same registers, and codecs understand the same questions. Therefore the same driver works in the simulator QEMU, which models another codec. What differs from laptop to laptop is which pin of the codec leads to what, and that the codec says itself.

## 2. One question and its answer

Inside the codec are numbered **nodes**. A command names a node and a **verb**, and all of it fits into 32 bits. The first question to any codec is parameter 0 of node 0, its maker and model:

```text
codec 0   node 00   verb F00 "get parameter"   number 00      =  000F0000h
```

The program writes this number into a ring of 256 commands in memory and then the ring's new end into a register. The controller fetches the command, sends it in the next link frame, and gets the answer in the frame after that. It writes the answer into a second ring and sends an interrupt. In the laptop's memory the bytes were:

```text
command, place 1     00 00 0f 00
answer,  place 1     85 02 ec 10   00 00 00 00
```

The lowest byte comes first, so the answer is 10EC0285h: 10EC is Realtek, 0285 the ALC285. The second half says which codec answered, and that it had been asked. Of forty questions, asked one by one, half were in memory's ring after 21 µs, answered after 72 µs, and back in JavaScript after 198 µs. The 51 µs in the middle are two to three frames of the link, and no program can shorten them.

An answer has no number of its command. It belongs to the oldest open question, since a codec answers everything in order. So if one answer is missing, all waiting questions must fail together, because each later answer would be given to the wrong one.

The other nodes tell the rest in the same way. Each lists the nodes from which it can take a signal, so they form a graph. A pin also carries 32 bits that the laptop's firmware has written: speaker or socket, on which side, whether a plug can be detected. The way to the speakers is found by going from their pin backwards until a converter is reached.

## 3. A ring that is read without asking

Samples do not go through commands. The controller has engines for them, nine for output here. An engine reads a **ring** in memory from the beginning to the end, and then again from the beginning. The ring is divided into **periods**, and a list in memory says where each one lies and that the engine shall send an interrupt when it has fetched its last byte.

Two registers say where the engine is. `LPIB` counts the bytes that have gone over the link. `FIFOS` gives the size of the engine's own buffer, 192 bytes, which it fills in advance. From them follow two bounds:

- What lies before `LPIB` has certainly been read.
- What lies before `LPIB` + `FIFOS` may have been read.

A driver needs both. It may free only what has certainly been read, and it may still change only what has certainly not been read. With one number for both purposes it would be wrong in one of them.

The difference is small and has consequences. The interrupt comes when the last byte of a period is in the engine's buffer. At that moment `LPIB` stood exactly 192 bytes before the end of the period. A driver that divides `LPIB` by the size of a period therefore gets the number of the *old* period: in 14 of 20 looks on the laptop. A lab in our own textbook had calculated it like this. It passed in QEMU, where the position is always past the end by then, and on the laptop it would have written over its whole ring at the first interrupt.

## 4. What happens when samples are late

The engine does not wait and does not know what is new. If a period was not written again in time, it reads the samples that were there a lap ago, and a listener hears them a second time. This is an **underrun**. The controller has error bits for an empty FIFO and for a broken list, and neither is set, because nothing went wrong from its point of view.

The first version of this driver had a ring of 80 ms, eight periods of 10 ms. At each interrupt it calculated the next period. That is enough for a tone whose description is complete. It is not enough for a film: a program decodes some tenths of a second, hands them over, and goes on for hours. It can be late, and then the driver has nothing to write.

The new ring follows another rule: **it is zero wherever nobody has written**. At each interrupt the driver clears what has surely been read. If a program is late, the engine reads zeros, without anybody having to notice the delay in time. Linux's sound core has a mode that does the same.

One case remains. If the driver itself is stopped for almost a whole lap, nobody clears. The ring is therefore long: twelve periods of 200 ms, 2.4 s, of which 2.2 s are the reserve.

What shall happen with the samples when they arrive at last? There are two answers, and both are right somewhere:

| | The late samples are dropped | They are played after the gap |
|---|---|---|
| Afterwards | the sound is in step with the clock on the wall | everything is later by the gap |
| Fits | a tone that is calculated from the time | a film, whose pictures wait for the sound |

The streams of the driver do the second. The frames of silence get no number in the program's count, and each answer says how many there have been so far.

## 5. A long buffer that can still be changed

A buffer that has been filled for 2 s in advance lets the processor sleep. Every wake-up ends a deep state of rest, and with blocks of half a second there are two a second for sound, besides the five interrupts. But if somebody presses "pause", must the two seconds be played first?

Most of the ring is ordinary memory. Only what lies before `LPIB` + `FIFOS` may already be inside the engine. The rest can be written again. PulseAudio, a sound server for Linux, does this under the name "rewinding", with a buffer of 2 s and a distance of 1.33 ms from the hardware's position. The mixer here keeps 10 ms, because it is one program among others and may lose the processor between looking and writing.

```text
change(stream):                              # a pause, a jump, another volume, a new neighbour
    may   = first frame that the engine cannot have fetched yet
    from  = may + 480                        # 10 ms for our own work
    let what this stream plays fade away in [from, from + 480)
    for each block of the ring from "from" on:
        sum = 0
        for each stream that has samples there:
            sum += samples * volume of the stream
        ring = round(sum * volume of the laptop)
    look at the position again; count what the engine has reached meanwhile
```

For this the driver has to keep each stream's samples until they have been heard. That is the price: at most 2 s of each stream a second time in memory.

The fade avoids a click. If a wave is cut in the middle, the voltage jumps. A pause is therefore silent 20 ms after it was asked for, 10 ms of distance and 10 ms of fading, no matter how much had been written.

The same calculation adds several programs. The codec's converter takes one stream from the link, so sounds are added in memory, in floating point, and rounded once at the end. The volume of the laptop ends at −12 dB, a quarter of the full scale. That leaves room for a few loud sounds at once.

## 6. The clock

A film's program has to show each picture when its sound is heard. The display shows a picture for some 16 ms, and a shift by one picture is hardly seen. A gap of a millisecond in the sound is heard as a click. So the pictures follow the sound, and their program asks again and again: *which sample is being heard now?*

A number alone would be old when it arrives. The answer is a pair, taken in one look:

```js
{ heard: 86400, ns: 5123456789, runs: true, missed: 0, room: 4800 }   // an example
```

Frame `heard` leaves the codec at the time `ns`. For any other frame *n* the program calculates

$$t(n) = \mathtt{ns} + \frac{n - \mathtt{heard}}{48{,}000\ \text{s}^{-1}}$$

without asking again. `LPIB` starts anew at each lap, so the driver counts the laps. It subtracts 15 frames, the delay that the codec states for itself. Then it has to translate the engine's count into the program's. Each stream has a list of pieces, "from the engine's frame `at` on, `n` frames of the stream, beginning with its frame `from`". A block that continues without a gap extends the last piece. A gap, a pause or a jump begins a new one.

An example: a stream's frames 0 to 9,599 got the engine's frames 4,800 to 14,399. The next block came 20 ms late, and its first frame got the engine's frame 15,360. When the engine's frame 17,280 is heard, the stream's frame is 9,600 + (17,280 − 15,360) = 11,520. The 960 frames between the pieces are the silence.

During a pause the clock stands still. In the stream that a person heard on the laptop, the answer to the pause was frame 89,048. A second later it was still 89,048, and at the end both programs had heard exactly their 288,000 and 96,000 frames, with 0 missed.

### One crystal

Two clocks are involved: the link's, at 24 MHz, and the processor's counter, by which programs measure time. If they came from two crystals, they would drift apart by some millionths, and a line through one pair would become wrong. On this laptop both come from one crystal. The processor's counter runs at 2,496 MHz, exactly 104 times the link's clock, measured to 0.006 millionths. One frame is 52,000 ticks.

This holds for this laptop. A USB headset has a crystal of its own, and there a program has to take a new pair now and then. The interface is the same.

### How good it is

| Test on the laptop, unheard | Result |
|---|---|
| one minute, 236 looks | at most 0.021 ms from a straight line, about one frame; −0.10 millionths; nothing missed |
| ten minutes | passes the same checks: at most 1 ms from the line, nothing missed, no error, no place cleared too late; the ring was 1,998 ms ahead at its worst |
| 6 s after the last stream | no engine runs; no interrupt in the following 3 s |

The limit, 1 ms, was written down before the first measurement. During the ten minutes other programs worked, but the log does not say whether the screen was painted all the time.

## 7. Music with 44,100 frames a second

A CD has 44,100 frames a second. The converter runs at 48,000 for all programs, so 147 old frames have to become 160 new ones. Most of the new ones fall between two old ones. A straight line between the neighbours would do for low tones. At 10 kHz a wave has fewer than five samples, and the line cuts off its tops.

The sampling theorem gives the wave between the samples: a sum of all of them, each weighted with sin(π*x*)/(π*x*) of its distance *x*. The weights never end, so they are faded out after 24 samples on each side with a Kaiser window. There are only 160 different places between two samples, so 160 rows of 48 weights are enough, calculated once. The strength of a tone comes out right to 0.001 dB, and what remains beside it is 89 dB below. This was calculated, not measured at the socket.

The loops over samples are in C, four short functions. An interpreter would spend some percent of the processor on 96,000 samples a second. While a film of ten minutes ran, the whole sound service took about 3 % of one processor.

## 8. Proving a sound driver without a sound

The driver was written at night, with a person possibly asleep beside the laptop. That forced a question that is useful in the daytime as well: how much can be shown in silence?

Every stream travels over the link with a number, its **tag**. A converter takes the samples only if it was given the same tag. If no converter has it, the engine still reads the ring, the position moves, the interrupts come, and the samples go over the link and are dropped. Position, rate, reserve, interrupts, delays and the behaviour at rest can all be measured like this. What remains for a person is short: is the tone there, is it clean, is it on the right output?

The outputs were handled with the same care. At its start the driver found the speakers switched on and not mute. The board's list in coreboot does the same, with a comment that names a self-test before the system starts. So the driver reads the outputs' settings first and mutes them before it resets anything. When it switches an output on, zeros already run, the pin stays mute for 100 ms while the amplifier settles, and only then does the sound begin, from zero.

For the microphones a person presses a button, the speakers play a tone, and the driver keeps no samples, only their strength. The microphones heard 440 Hz at −50.7 dB before the tone and −33.2 dB with it. That proves both directions at once, and nobody has to trust their ears.

## 9. Two faults, and how they were found

**Every tone at full strength.** The first sound file from the simulator should have held two soft sines. It held only the numbers 32,767 and −32,768. The older code had expressed the laptop's volume as a factor for whole numbers, up to 32,767. The new mixer calculated with 1 as the largest value and was given the old factor. Everything was 32,767 times too strong and was cut off at the limit. On the laptop that would have been the loudest sound its speakers can make, in place of one at −30 dB. The mixer now refuses every factor above 1. The more general remedy was the order of work: nothing audible goes to the hardware before a file has been examined.

**Clicks that belonged to the simulator.** Later such a file had two clicks, and another program's film had lost 85 ms, though the driver had counted nothing missed. QEMU 8.2.2 keeps 2,048 frames between its codec and the file. When this buffer is full, on a busy computer, it throws all of it away. `LPIB` has moved on by then, so the kernel inside cannot notice.

It would have been easy to blame every click on this. The wave itself decides. A tone of 440 Hz makes 18.773 periods in 2,048 frames, so if they are missing, its phase must jump by 0.773 of a period. At both clicks it jumped by 0.773. Tones of 384,000 frames came out 6,215, 4,167 and 6,215 frames short: three, two and three buffers, and 71 frames that are so quiet at the faded ends that they round to zero. The simulator now writes a line for every buffer that it loses.

## 10. What holds elsewhere

- **For any device that reads a ring by itself:** make the ring harmless where nobody has written. Then a delay has a defined effect, and it can be counted.
- **For any buffer that hardware empties:** its length decides how often software must wake. How soon a change takes effect depends on what the hardware has already fetched, if the driver keeps the source and can calculate again.
- **For any position register:** find out whether it says "certainly read" or "possibly read". Freeing memory and changing memory need different bounds.
- **For any two clocks that must agree:** hand out a pair of both, taken together, and not one value.
- **For a simulator:** a fault in its output may be its own. Look for a quantity that has a different value for each of the possible causes.
- **For this laptop, and possibly only for it:** the FIFO of 192 bytes, the delay of 15 frames, the ratio of 104, the speakers that the firmware leaves switched on, and microphones that hang on the codec and need no firmware for the signal processor.

## 11. What is open

- Whether the stream that a person heard was free of clicks. They heard the tones; the question about clicks was not answered. A click on the laptop would be a real fault, since its controller has no buffer like QEMU's.
- Headphones pulled out while a stream plays. The driver changes over to the speakers, and nobody has tried it.
- A film with its sound, heard by a person. Films have run with a stream that nobody hears.
- The loudness. The volume ends at −12 dB, which was chosen for tests at night and may be too quiet for a film.
- Whether 44.1 kHz sounds right. So far it is a calculation.
- Speakers and headphones that are not attached to this codec: HDMI, USB and Bluetooth.

## 12. Where to look

In the repository: `book/kern/devloop/js/drivers/hda.js` (link, codec, ring), `js/drivers/mixer.js` (streams and clock), `js/mix.c` (the arithmetic), `js/services/sound/service.js`, `js/sounds.js` (how a sound is described) and `js/tests/sound.js`; the ticket F12-SOUND with the rules that were fixed before the first measurement; chapter 16 of the book. The records are `notes/hw-runs/2026-12-25-sound-01-…` to `-11-…`, `2026-12-25-cycle49-gen31-sound-long.txt` and `2026-12-25-cycle49-gen34-first-stream-heard.txt`.

Outside:

- Intel, High Definition Audio Specification, revision 1.0a: sections 3.3.37 (`LPIB`), 3.3.40 (`FIFOS`), 4.4.1 (commands), 7.3.4.5 (the codec's delay).
- Linux 6.8, [`sound/core/pcm_lib.c`](https://github.com/torvalds/linux/blob/v6.8/sound/core/pcm_lib.c#L55-L134), `snd_pcm_playback_silence`: silence in the place of what was just played.
- PulseAudio 17.0, [`src/modules/alsa/alsa-sink.c`](https://gitlab.freedesktop.org/pulseaudio/pulseaudio/-/blob/v17.0/src/modules/alsa/alsa-sink.c), lines 71, 98 and 99, and `process_rewind` from line 1881.
- QEMU 8.2.2, [`hw/audio/hda-codec.c`](https://github.com/qemu/qemu/blob/v8.2.2/hw/audio/hda-codec.c#L345-L352): the buffer that is thrown away.
- coreboot, [the directory of this board](https://github.com/coreboot/coreboot/tree/main/src/mainboard/framework/sunflower): `hda_verb.c`.

Related notes: [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]], [[PROJECT REPORT - F12-OS - When a display engine reads the picture]], [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]].
