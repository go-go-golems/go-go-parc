---
title: "F12-OS: What a camera may be asked before anybody has pressed"
aliases:
  - F12-CAMERA report
  - F12-OS a USB camera from JavaScript
  - Isochronous transfers and UVC in a small kernel
tags:
  - project
  - operating-systems
  - hardware
  - usb
  - uvc
  - isochronous
  - camera
  - privacy
  - javascript
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a camera may be asked before anybody has pressed

At 10:44 on 25 December 2026 a person moved a small slider above the screen of a Framework Laptop 12 and pressed a button on a page. A light came on. The laptop's camera sent 25,280 packets over USB in 3.16 seconds, and none was lost. One picture of 1920 × 1080 points, 454,402 bytes long, was put together from 242 of them and shown in the browser that had asked for it. It is stored nowhere.

The driver behind this button had been on the laptop since 09:25, and until the presses of that hour it had never seen a picture from this camera. A camera watches a person, so the work had a condition from the start: no picture and no stream unless a person has pressed. This changes the order in which a driver is built. One cannot switch the device on and see what comes. Everything that can be known without a picture has to be asked first, and everything after that has to be tried with something that is not the camera.

This report follows the way from the camera's first bytes to the picture. It explains where the border lies between asking a camera and starting it, how a stream over USB works, how packets become a picture, and what two presses without the expected result had to say.

F12-OS is a set of small kernels, written for this laptop and explained in a textbook. In one of them, Glimmung, a driver is a *service*: a program of its own, written in JavaScript, with a name that others can ask. The report [[PROJECT REPORT - F12-OS - Where a question waits while its service is replaced]] describes this frame.

> [!summary]
> - A USB camera can be asked for its formats, for the data rate that each of them needs, and whether the USB controller has the time for it. None of this starts it. The border is the *commit control*, and nothing behind it is sent without a person's press.
> - The rule is kept in three places: in the page, in the service, and in the kernel, which gives the stream to one service only and stops it when nobody asks for a second.
> - Pictures travel as *isochronous* transfers: 8,000 times a second, with reserved time, and without a second try. The controller's own numbers for the reserved time agree with the formula of USB 2.0 for all seven settings.
> - A simulated camera by the author of the driver had the same misunderstandings as the driver. Two mistakes were found by reading the standard again and not by any test.
> - When the switch above the screen was closed, the camera went on sending 8,000 packets a second. Nothing in the protocol said why there was no picture.

**Status.** The camera works on the laptop: 1920 × 1080 at 30.013 pictures a second, 0 of 25,280 packets lost, in one press that was measured completely (run 34, generation 29). The rules for this were fixed before the first line of code. The logs are in a private repository, and this report names them without a link. It contains no picture from the camera.

## 1. Three uses of one device

A USB device describes itself. On request it hands out *descriptors*, short records of bytes, each with its length first and its kind second. This camera has 528 bytes of them. They name three *interfaces*. An interface is one use of a device, and each can have an owner of its own:

| Interface | What it is for | Who may have it in Glimmung |
|---|---|---|
| 0, VideoControl | switches and settings | the service `camera` |
| 1, VideoStreaming | the pictures | the service `camera`, and nobody else |
| 2, firmware update | new firmware for the camera | nobody |

What the bytes mean is laid down in a standard, the *USB Video Class* or UVC. A driver that follows it works with cameras of other makers too. This is one record of interface 1, as the laptop printed it:

```text
22 24 07 01 01 80 07 38 04 00 80 53 3b 00 00 a7 76
00 48 3f 00 0a 8b 02 00 02 0a 8b 02 00 15 16 05 00
```

The first byte, 22h, says that the record has 34 bytes. `24 07` is a picture size of the format MJPEG, in which each picture is a JPEG file of its own. `80 07` and `38 04` are 1920 and 1080, with the lowest byte first. At the end stand two times in units of 100 ns, 166,666 and 333,333. These are 60 and 30 pictures a second.

Two other numbers in the record are wrong, and a driver has to know that. `00 80 53 3b` and `00 00 a7 76` are 995,328,000 and 1,990,656,000 bits a second. High-speed USB carries 480 million. The numbers belong to a picture that is not compressed. The largest size of a picture, `00 48 3f 00` or 4,147,200 bytes, comes from the same calculation: 1920 × 1080 × 2.

The camera offers four sizes as MJPEG and two smaller ones without compression. The large sizes exist only as MJPEG, and the reason is arithmetic. 1920 × 1080 points with two bytes each, 30 times a second, are 124 MB/s. The bus carries 60 MB/s before all its overhead.

## 2. Asking what a picture would need

A driver has to reserve time on the bus, and so it must know how much the camera will send. The descriptors do not say it. The camera can say it, since it knows how well it compresses.

For this question UVC has a record of 48 bytes, the *probe control*. The driver writes what it wants, the camera corrects it and fills in the rest, and the driver reads it back. For 1920 × 1080 at 30 pictures a second:

```text
driver → camera    21 01 00 01 01 00 30 00    SET_CUR: here is a proposal of 48 bytes
                   01 00 01 01 15 16 05 00 …  MJPEG, size 1, 333,333 × 100 ns
driver → camera    a1 81 00 01 01 00 30 00    GET_CUR: what has become of it?
camera → driver    01 00 01 01 15 16 05 00 …  bytes 22 to 25: f4 0b 00 00, 3,060
```

3,060 bytes are what the camera wants to send in each *microframe*, the unit of time of this bus: 125 µs, 8,000 in a second. All ten combinations of format, size and rate were asked on the laptop. They range from 1,020 bytes for the small sizes at 30 pictures a second to 3,060 for the largest.

One answer was a warning. Asked for 15 pictures a second, a rate that none of its records offers, the camera gave the number back unchanged, as if it could do that. So a yes from the camera is no proof. The service offers only what the descriptors list.

### 2.1 Where the border lies

Which of these requests switches the camera on? The task said that the negotiation is harmless. The standard is more exact:

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Asked: descriptors
  Asked --> Asked: probe control, as often as one likes
  Asked --> Configured: commit control
  Configured --> Streaming: SET_INTERFACE 1 to 7
  Streaming --> Asked: SET_INTERFACE 0
  note right of Asked: allowed without a press
  note right of Configured: only after a press
```

The *commit control* has the same 48 bytes as the probe control. UVC says of it that it "is used to configure the hardware with the negotiated parameters" (section 4.3.1.1). After that a request chooses one of the settings of the interface, and the stream begins. Whether a camera wakes its sensor already at the commit, or only at the setting, is left to its maker. As nobody could look it up for this camera, the border was drawn before the first of the two. Without a press nothing is written but the probe control.

## 3. Reserved time on the bus

### 3.1 The fourth kind of transfer

A USB device sends nothing by itself. The controller in the laptop asks it, and the device answers with a packet. There are four kinds of transfer, and they differ in when it is asked and what happens to a damaged packet. *Control* and *bulk* transfers use the time that is left, and repeat what was damaged. *Interrupt* transfers come at least once in an agreed time, and are repeated too. *Isochronous* transfers come exactly once in each interval, in time that the bus keeps free, and nothing is ever repeated.

For pictures this is right. The camera has memory for a small part of a picture only, so it must be able to get rid of its bytes at an even pace. A packet that came 10 ms late would be of no use.

The time that is kept free is lost for others. So the camera has several *alternate settings* of its picture interface, with room for different amounts. Setting 0 has none and is the quiet state:

| Setting | Bytes in a microframe | Share of the bus | Free, calculated | Free, says the controller |
|---:|---:|---:|---:|---:|
| 0 | 0 | 0 | | 79 % |
| 1 | 128 | 2.2 % | 76.8 | 76 % |
| 2 | 512 | 7.3 % | 71.7 | 71 % |
| 3 | 1,020 | 14.1 % | 64.9 | 64 % |
| 4 | 2 × 768 | 21.5 % | 57.5 | 57 % |
| 5 | 2 × 1,020 | 28.2 % | 50.8 | 50 % |
| 6 | 3 × 896 | 37.4 % | 41.6 | 41 % |
| 7 | 3 × 1,020 | 42.3 % | 36.7 | 36 % |

The share is calculated with the formula of USB 2.0, section 5.6.3: a microframe has room for 7,500 bytes, and each packet costs 38 bytes besides its content. Setting 7 is 3 × (1,020 + 38) = 3,174 of 7,500.

The last column is a measurement, and it needed no camera. The time belongs to the *xHCI controller*, the part of the laptop that speaks USB. A driver can reserve time there, ask how much of the port is still free, and give everything back. The camera does not hear of it. On the laptop the controller accepted all seven settings, and its seven numbers are the calculated ones without the digits after the point. Before the run two predictions stood in the design: 42 points if the controller counts the whole microframe, 53 if it counts only the 80 % that may be reserved. It was the first. The table also says that a second camera of this kind would find no room beside the first one in setting 7.

### 3.2 Two that have to be told

The controller does not know what the camera was told, and the camera does not know what the controller has reserved. Both have to hear it, in this order: first the command *Configure Endpoint* to the controller, then the request SET_INTERFACE to the camera. If a program sent the second request by itself, the camera would send into time that nobody has reserved. So the kernel refuses this request and answers with "use setting: the controller has to know of it too".

## 4. A stream in the kernel

### 4.1 Three counters

The controller takes its orders from a *ring*, a list of entries in memory that begins again at its end. For an isochronous stream each entry stands for one microframe and names the place where its packet shall go. If the ring is ever empty, packets go by for which there is no place.

A JavaScript program cannot keep up with that. It gets one turn among others and may be late by many milliseconds. So the kernel's interrupt handler fills the ring, and the program fetches what has come. `kernel/usbstream.c` describes the whole state with three counters:

```text
      read            done                    queued
 ------+---------------+------------------------+-----------> packets
       | are here      | the controller has a   | not yet
       |               | buffer for them        |
```

Packet number *n* goes into page *n* modulo 1,024. That makes 4 MiB, or 128 ms of the stream, and they exist only while it runs. A page has 4,096 bytes and a packet at most 3,072, so a part of each page is wasted. In return no buffer can cross a multiple of 64 KiB, which the controller forbids. 240 entries are always ahead of it, 30 ms.

8,000 interrupts a second would be work for nothing. Each entry has its end reported, but only every eighth one with an interrupt.

A report names the entry that it belongs to. The first idea, to count reports, would be wrong. A controller that was late may skip entries and need not report each of them. So the handler looks at which entry is named, and the ones before it without a report get code −23, "missed". Counting would give every later packet the length of another one.

### 4.2 How a stream ends

The first version of the end was wrong, and no test could show it. The kernel gave the controller the command to stop the endpoint, waited for it, and then took the memory away. But while the command runs, one more packet can arrive. The interrupt handler then does what it always does. It puts a new entry into the ring and rings the *doorbell*, a register that tells the controller about new work. An endpoint that has been stopped goes on as soon as its doorbell is rung. So the handler could undo the stop, and the controller would go on writing into memory that is about to be given back.

A second reader found this in the code. The first statement is the repair:

```c
void stream_close(struct stream *s) {
    /* What is reported while the command runs must not fill the ring again: the
     * doorbell would start an endpoint that has just been stopped */
    __atomic_store_n(&s->d->iso_event, 0, __ATOMIC_RELEASE);
    if (s->queued) usb_stop_endpoint(s->d, s->d->iso_dci);
    usb_isoch_free(s->d);
    forget(s);
}
```

The order holds for every device that works from a ring: first make sure that nobody will start it again, then stop it, and only then take its memory away. One condition is hidden in it. In this kernel the interrupts of the controller and all programs run on the same processor, so the handler cannot be in the middle of its work at this moment. A kernel that uses several processors for this must also wait until the handler has left.

## 5. From packets to a picture

At 30 pictures a second a new picture begins every 33.3 ms, which is every 267 microframes. The camera sends a packet in each of them, also when it has nothing to say. Each packet begins with a header of 12 bytes. This is one from the laptop's camera, without the picture's bytes:

```text
0c 8e b3 76 d5 01 e3 02 39 06 66 02
│  │  └ PTS       └ SCR
│  └ 8Eh: single bits
└ 12 bytes of header
```

Three of the bits decide what belongs together. **FID** is the same in all packets of a picture and has the other value in the next one. **EOF** is set in the last packet of a picture, but a camera may leave it out. **ERR** says that the camera itself knows of a mistake. **PTS** is the camera's clock when the picture was taken, and it is the same in all packets of a picture. **SCR** is the clock when the picture's first bytes went onto the bus, with the number of the bus's frame.

The driver puts the contents of all packets with one FID behind each other. If a packet was lost while a picture was open, it throws the whole picture away. The next one comes in 33 ms. Linux makes another choice by default. It gives a damaged picture to the program and marks it.

A picture is accepted if it begins with FF D8 and ends with FF D9, the marks of a JPEG file. Two more things can differ between cameras, and the driver takes care of them. An MJPEG stream may leave out the *Huffman tables*, the code in which its numbers are written, because the standard for JPEG has printed ones that everybody may assume. A file needs them, so the driver adds them if they are missing. And if none of the first six pictures has the end mark, the driver adds that as well.

### 5.1 A picture that nobody had sent

What comes after the border was tried with a camera that is a program. QEMU, the simulator, has no camera, but it accepts a USB device from outside over a socket. So `host/camera.py` plays one. It has the 528 bytes of the laptop's camera, gives its recorded answers, draws its own pictures with a large number in each, and writes down the checksum of everything it sends.

![The page of the service with a picture that the simulated camera has drawn: the text about the light, the button, a colour gradient with the number 1, and below it 65 packets, 0 lost](_assets/f12-camera-page-simulated.png)

The first long run took 120 pictures from one stream. One of them had 154,310 bytes, began and ended like a JPEG file, and was not in the camera's list. It was two halves:

```text
FID       1 1 1 1 1 1 | 0 0 0 0 0 0 | 1 1 1 1 1 1
arrived   1 1 1 . . .   . . . . . .   . . . 1 1 1
          └── one picture, as it seemed ─────────┘
```

The end of one picture, all of the next, and the beginning of the third had vanished. FID has two values only, and after two changes it is where it was. The time tells the halves apart, so the driver now refuses a picture with two different PTS: "two pictures in one". It does so only after it has seen one picture with a single time, because a camera that does not keep to this rule would otherwise never get a picture through.

Why had anything vanished without a report? The simulator serves an interval only if it is at most 0.5 ms late. On a computer with other work it is later all the time. The packets pile up, and it throws them away without telling anybody. A real controller reports each interval in which nothing good came.

### 5.2 A mistake that the press would have found

At 08:33 the work was declared ready. Shortly after that, its author read the driver again for another reason and took the word back.

Between two pictures there are some two hundred packets with a header and nothing else. Which FID do these have, that of the picture before, or already that of the next one? The standard says that FID changes when a new picture begins, and both can be read into that:

```text
             picture 7        headers alone       picture 8
one camera   1 1 1 1 1 1      1 1 1 1 1 1 1       0 0 0 0 0 0
another one  1 1 1 1 1 1      0 0 0 0 0 0 0       0 0 0 0 0 0
```

The driver compared each packet with the last *header*. With the second camera FID changes at a header that has no content, and when the first bytes of picture 8 come, nothing changes any more. No picture would ever begin. A person would have pressed, seen the light for five seconds, and read an error.

The right question is whether FID differs from that of the last *picture*. The design document had said it correctly. All tests were green, because the simulated camera was of the first kind, and nobody had thought of the second. It can do both now. With the same packets given to the driver directly, without the simulator, the old version failed in 8 of 12 cases and the repaired one in none.

Another mistake had been the same on both sides. The driver and the simulated camera took PTS and SCR for the time of each packet. They are the time of the picture. The two agreed, and the tests could show only that.

## 6. Who may start the camera

The condition "only after a press" has to hold when a program is wrong, not only when all are right. So it does not depend on one place:

- **The page** says before the press what will happen: the light, one picture, for this browser only. It counts a click only if the browser says that a person has made it (`event.isTrusted`).
- **The service** has a call `press()`, which gives a number. The number is good for ten seconds and for one picture. Without it, `picture()` answers "a picture needs a person's press".
- **The kernel** gives the interface with the pictures to the service `camera` only. A test, a line at the prompt or another service cannot get it, whatever it claims.

The kernel's part is a few lines, and it knows nothing about pages or buttons:

```c
    if (class == VIDEO && sub == 2 && !is_service(who, "camera"))
        return "it is a camera's stream: only the service camera may have it, "
               "which starts it after a person's press";
    if (class == SPECIAL && sub == 1)
        return "through it the device gets new firmware: nobody may have it";
```

It also ends what nobody ends. If the service stops, is replaced, or asks for no packet for one second, the kernel stops the endpoint and gives the interface setting 0. In the simulator the stream was off 1.09 s after a program had stopped asking. So a program that hangs cannot leave the light on.

The number from `press()` is no lock. In this network everybody can send the laptop a question, and a program that wants to deceive can call `press()` itself. The number keeps apart what must not be mixed up by mistake: a question, which a test or a page that loads may ask at any time, and the wish of a person. For the language model that can operate the laptop there is one more step. The description of `press` and `picture` says that they need a yes, and the model's service asks a person first.

The picture itself leaves no trace. It exists in the service while it is put together, then in one message, then in the browser. The kernel's log has numbers only, and a check in the simulator searched it for the beginning of a JPEG file. The rule also holds for this project: no picture belongs into a log or a report.

## 7. What a press has to tell

One press should be enough to learn why there was no picture. So the driver keeps numbers of every kind, and never a byte of the content: how many packets came, how many of them had content with each FID, how many were empty, which pictures were refused and why, and a few headers from the places where something changed.

### 7.1 Forty thousand packets and no picture

It was needed. In the second of three presses at 10:43, five seconds passed, and then the log said:

```text
camera: no picture after a press: no whole picture in 5 s. 40000 packets: 227 with
content and FID 0, 1 with FID 1; 39772 empty, FID 0 in 501 and FID 1 in 39271;
0 that belong to nothing; 0 lost. 2 pictures began, 0 were refused
```

40,000 packets in 5 seconds are 8,000 a second. The connection was perfect. The camera had sent nearly nothing, in good order. Nothing in the protocol says "I have been switched off".

Two others knew it. The laptop's *embedded controller*, a small computer on the board, has a wire from the slider above the screen. It said "off". The camera has a *privacy control* that can be asked, and it said "closed". And the person beside the laptop saw that the slider showed red. They moved it, the light came on, and the third press gave the picture with which this report began.

In the hours before, the two sources had contradicted each other. At 09:25, with no stream, the embedded controller had said "off" and the camera "open". After the failed press both said that it was closed. So this camera's privacy control cannot be trusted while the camera has not been started. That is a conclusion from two readings, and the cause was not examined.

The saved headers say a little more than the project's diary drew from them. Before the first content came 39,269 empty packets, 4.9 seconds. Then came a complete picture of 47,604 bytes, with an end mark, a tenth of what the real pictures had, and the first packet of another one. Then the time was over. Both pictures and all the empty headers have the same PTS, `b3 76 d5 01`, so the camera's clock for pictures stood still. This fits what Framework writes about the camera of another laptop, the Laptop 13: its switch cuts the power of the sensor, and the camera's controller makes an empty picture in its place. That these 47,604 bytes were such a picture is a guess. Nobody saw them, because the driver uses no picture during the first second after the first whole one.

The same headers answer two questions that the design had left open. The last packet of the picture has the byte `8e`, so this camera sets EOF. The empty packets behind it have FID 0, like the picture before them. So it is a camera of the first kind in section 5.2, and the old driver would have worked with it. Nobody could have known that before.

### 7.2 The rules after the press

The limits had been fixed before the code existed. This is what the third press gave:

| Rule | Result |
|---|---|
| (a) a picture of 1920 × 1080 | yes, 454,402 bytes |
| (b) none of its packets lost | 0 of 242 |
| (c) in the whole stream at most one in a thousand lost | 0 of 25,280 |
| (d) 30 ± 1 pictures a second | 30.013 by the bus, 30.012 by the camera's own clock |
| (e) afterwards the light is off and the setting is 0 | not in the log of this press |

32 pictures began in this stream, and none was damaged. The first whole picture came after 2,160 ms. From then on the driver waited one second for the exposure to settle, and took the next.

The pictures came differently than expected. The design had assumed a picture of about 230,000 bytes, sent in 76 full packets, and then a pause of 191 empty ones. The real one had twice as many bytes. Full packets would have carried it in 149. The camera used 242 of the 267 microframes, with some 1,900 bytes in each. So this camera spreads its bytes over nearly the whole time of a picture. This follows from the log's two numbers. The distribution inside the picture was not recorded.

The first press is a loose end. It gave a picture of 484,152 bytes with 0 of 16,160 packets lost, and the person at the laptop said that it looked nice. Its size speaks for an open switch. The position of the switch at that moment was not written down, so nobody can say when it was closed.

## 8. Mistakes, and what found them

| Mistake | Its effect | What found it |
|---|---|---|
| two parts of different pictures were joined | a picture that nobody had sent | the checksum of every picture |
| FID compared with the last header | with some cameras never a picture | reading the driver again |
| the end of a stream in the wrong order | the controller could write into memory after the stop | a second reader |
| PTS and SCR taken for the time of a packet | the check for silent losses calculated with wrong times | reading the table in the standard, for the book |
| missed intervals looked for under code 18 | three older kernels had a counter that always said 0; the right code is 23 | reading the table of the xHCI manual |
| the model of the camera did not know the request CLEAR_FEATURE | a second version of the service could not start | the first replacement of the service |
| an answer was copied three times in the service `web` | pictures above some 600,000 bytes: "out of memory" | a large picture |
| the page's sentence after a failed press did not name the switch | the person had to find the red slider alone | the second press |

Four of the first five were found by reading. They have something in common: on both sides of the test stood the same belief. A model shows whether the driver agrees with its author, and it can show nothing that the author has not thought of. Before a test on real hardware it helps to go through the standard sentence by sentence, and to ask of each what another maker could have understood.

The last line of the table is only half repaired. The page warns before the press when the switch is off. The sentence after a failed press does not mention the switch, in the version that was read for this report.

## 9. What holds elsewhere

**On this laptop only.** The 528 bytes, the answers to the probe, the 79 % of free time, the red slider and its wire to the embedded controller.

**For USB cameras in general.** Probing starts nothing, by the state diagram of the standard. What the commit does is up to the maker. The numbers for bits a second in the descriptors of a compressed format can be those of uncompressed pictures. FID in empty packets, the end mark, the Huffman tables and EOF differ between cameras, and a driver should accept each habit that the standard allows.

**For isochronous streams in general.** Microphones and video grabbers on USB send in the same way. The kernel's part, `usbstream.c`, knows nothing of pictures and passes on packets. The report [[PROJECT REPORT - F12-OS - Which sample is being heard now]] has the other direction, a device that takes its data at a fixed pace.

**For devices that watch a person.** A light that hangs on the power of the sensor says more than any program, since a program that has been replaced can say anything. One of Framework's engineers wrote about the first Laptop 13 that its light is tied directly to the power supply of the sensor. For the Laptop 12 this is not confirmed. That the light came on with the third press fits it and does not prove it.

## 10. Limits and open questions

- Only one press has complete numbers. How the losses are over minutes, or while the network adapter on the same controller works hard, was not measured.
- Whether the light comes on at the commit or at the setting is still not known. Nobody has tried the commit alone.
- Whether this camera sends its own Huffman tables is not in the saved log. The driver knows it for each picture, and shows it.
- The first picture took 2.16 s to come. How much of this is the sensor's start, and how much of the following second the exposure needs, is not known.
- The comparison of the 528 bytes with what Ubuntu reads has not been done with the script that was written for it.
- A film, a picture on the laptop's own screen, and the camera's settings such as brightness are not part of this work.

## 11. Working rules

- For a device that watches a person, find the last request that starts nothing, and make it the border for everything that a program may do by itself.
- Keep such a rule outside of the program that could break it. The kernel need not know what a press is to give the stream to one service only.
- Ask the controller for time before the device is started. It can say no without anybody noticing.
- Make a failed attempt tell as much as a successful one, in numbers that are no part of the content.
- When a device says nothing, say what others know about it.
- First make sure that nobody will start a device again. Then stop it. Then take its memory away.
- Fix the limits before the measurement, and write down what was not recorded.

## Sources

All paths are in the private repository `/home/manuel/code/wesen/2026-12-24--f12-os`.

- The ticket F12-CAMERA in `ttmp/2026/12/25/`: the guide (`design-doc/01`), written before the code, with the rules of section 7.2 above in its section 9; the diary (`reference/01-diary.md`); `scripts/08-packets-without-a-simulator.py`.
- Code in `book/kern/devloop/`: `kernel/usbstream.c`, `kernel/usbdev.c`, `js/drivers/uvc.js`, `js/services/camera/`, `js/tests/camera.js`, `host/camera.py`.
- Runs in `notes/hw-runs/`, all of 25 December 2026: `camera-01-descriptors`, `camera-02-requests-that-read`, `camera-03-negotiation`, `run34-gen1-camera`, `run34-gen4-camera`, `run34-gen29-by-hand`.
- Entries of the project's diary in `notes/diary/`: 2026-12-25-21 and 46.
- *USB Device Class Definition for Video Devices*, 1.5, sections 2.4.3, 4.2.2.1.18 and 4.3.1.1, figure 4-1; its payload document for MJPEG, section 3.3. *USB 2.0*, section 5.6. *xHCI* 1.2c, sections 4.6.6, 4.6.9 and 4.10.3, table 6-90. Linux 7.3, `uvc_video.c` and `uvc_driver.c`. All as cited in the guide.
- Framework about the camera of the Laptop 13: <https://frame.work/blog/framework-laptop-13-deep-dive---a-laptop-webcam-with-smartphone-technology>, and about its light: <https://community.frame.work/t/how-do-the-camera-and-microphone-switches-work/4271>. As cited in the guide.

## Related notes

- [[PROJECT REPORT - F12-OS - What a USB controller must be told about a device behind a hub]]
- [[PROJECT REPORT - F12-OS - Which sample is being heard now]]
- [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]]
- [[PROJECT REPORT - F12-OS - What a language model needs to look into a running system]]
- [[PROJECT REPORT - F12-OS - Where a question waits while its service is replaced]]
