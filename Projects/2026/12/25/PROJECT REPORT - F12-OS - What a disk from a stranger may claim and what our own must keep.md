---
title: "F12-OS: What a disk from a stranger may claim and what our own must keep"
aliases:
  - F12-OS files
  - Glimmung reads FAT32 and exFAT
tags:
  - project
  - operating-systems
  - file-systems
  - fat32
  - exfat
  - usb
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a disk from a stranger may claim and what our own must keep

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The newest of them, Glimmung, runs its services as isolated programs. Until 25 December 2026 it could store its own database on a microSD card, in a layout that no other computer understood, and it could do nothing with a USB stick. Now it reads FAT and exFAT from sticks and cards, and keeps files of its own on the card, where any other computer can read them.

The two halves of this work look alike and have opposite difficulties. **Reading** a stick means to believe numbers that somebody else has written, by accident or on purpose wrongly. **Writing** to our own card means to leave it, at every single moment, in a state from which nothing is lost, because the power may go at that moment. This report explains the formats as far as both need them, then the reader, the writer, the guard in the kernel, and the tests that made us believe in them.

> [!summary]
> - FAT and exFAT describe a file by a first cluster and a table that says which cluster follows. Every such number can lead outside the disk or in a circle, so a reader compares each one with something.
> - A partition table uses only the last 66 bytes of the first sector. Our card had its own mark in the first 36. So the card got a table that describes it as it was, and no data had to move.
> - To rename a file into another folder takes two writes. Between them two names lead to the same clusters, and a person who deletes one of the names damages the other file. A note, written before, tells the next start what to finish.
> - A driver outside the kernel can make mistakes. A list of eight commands inside the kernel decides what reaches a disk, and for a disk of somebody else there are six, which only read.
> - On the laptop, 100 MB went to the card with 48.5 MB/s and came back with 66.8 MB/s. The longest pause between two pieces was 16 ms.

**Status.** The card has been divided, formatted, written and read on the laptop. A real USB stick has been read only in the simulator, and the card has not been tried in another computer yet. One question is open: files that arrive over the network are written five times slower than files made on the machine (section 7). The code is in a private repository; short excerpts are shown here.

## 1. How a file lies on a disk

A disk gives and takes *sectors*, mostly of 512 bytes, by their number. It knows nothing of files. FAT, whose origins are in the late 1970s, divides the space for files into *clusters* of equal size and keeps three things:

- a **boot sector** with the sizes of everything else;
- a **table** with one number for each cluster, which says which cluster comes next in the same file;
- **folders**, which are files themselves and consist of entries of 32 bytes: a name, a size, the number of the first cluster.

Here is one file of 1,492 bytes on an image that `mkfs.fat` made, with clusters of 512 bytes. Its entry says "first cluster 4". The table says:

```text
cluster      2         3         4         5         6         7
number   0ffffff8  0fffffff      5         6     0fffffff      0
             end       end     next: 5   next: 6     end       free
```

So the file is in clusters 4, 5 and 6: 1,536 bytes, of which 1,492 count.

exFAT is Microsoft's successor for large disks. Sizes have 64 bits, a map of bits says which clusters are free, and sums protect the boot sectors and each entry. Two of its differences are traps for a reader:

| exFAT says | A reader that does not know it |
|---|---|
| The flag *NoFatChain* in an entry: the clusters follow each other, and the table holds nothing valid about them | follows old numbers in the table and gives out another file's bytes |
| *ValidDataLength*: the file is longer than what was ever written into it, and the rest reads as zeros | gives out what was on the disk before, which may be a file that was deleted long ago |

Both look right in a quick test, because a freshly formatted disk with a few files shows neither.

## 2. Comparing each number with something

A stick can be damaged by a pull at the wrong moment, or prepared by somebody. For the reader it makes no difference: each number has to be compared with something that it cannot influence.

| Number | Compared with |
|---|---|
| bytes in a sector, sectors in a cluster | the few values that are allowed |
| the size of the volume | the size of its partition, and that of the disk, which the disk itself has said |
| the size of the table | the entries that so many clusters need |
| a cluster in a chain | 2 up to the last one; not free, not marked as bad |
| the length of a file's chain | what the file's size needs |
| the length of a folder | the limits in the specifications |
| a set of entries in exFAT | its sum |

What happens on a mismatch is always the same: an error whose first word is for a program and whose rest is for a person, such as `damaged: the chain of clusters goes in a circle at cluster 17`.

**A circle needs more than a comparison.** In the chain 4 → 5 → 6 → 4 every number is valid by itself. A folder in FAT has no size, so a reader that waits for the end of its chain waits for ever. To remember all visited clusters would cost memory that the disk decides about. Brent's method needs two numbers:

```text
kept = first;  steps = 0;  limit = 1
for each next cluster c:
    if c == kept:        a circle
    steps += 1
    if steps == limit:   kept = c;  steps = 0;  limit *= 2
```

Once `kept` lies in the circle and `limit` is at least its length, the comparison must succeed.

**Memory and time have limits of their own.** A file of 4 GiB in clusters of 512 bytes has 8 million clusters, too many for a list in a service with 64 MiB. So the reader keeps at most 4,096 marks for a file, evenly spaced, and walks on from the nearest one. Long loops look at the clock and let other questions be answered.

### Our own reader, although a good library exists

FatFs by ChaN has been in use since 2006, knows both formats, and is freely licensed. We read its source with a stranger's disk in mind. Release R0.16 never reads *ValidDataLength*, which its source says openly; it does not verify the sum over exFAT's boot sectors, which the specification demands; and nearly all kinds of damage come back as one of two error numbers. For a device that formats its own cards, none of this matters.

So reading is our own: 1,438 lines of JavaScript, in which a wrong number cannot reach outside an array. FatFs has another role there. It writes the exFAT images for the tests and reads the same images as a judge. For writing the balance is reversed. There the hard half begins, and the volume is one that FatFs has formatted itself. So FatFs writes.

This division has a second use. **What one program has written is read by another that shares no line with it.** If one of them had misunderstood the format, they would disagree.

### How the reader was tested

The images come from `mkfs.fat`, `mtools` and FatFs, not from us, with names of 255 characters, folders 40 deep, fragmented files and sectors of up to 4 KiB. For each row of the table above there is an image with exactly that damage. And 3,000 images for each of the four formats got 1 to 20 random bytes in their boot sectors, tables and folders. Allowed was a correct answer or an error with a reason; a hang, a crash or a read outside the partition was not. All of them ended properly, after at most 0.6 s.

## 3. A table for a card that already has something on it

Our card began with a *mark*: 36 bytes in block 0 that say it is ours, with a random number, the size, and a checksum. Behind it lay the database, and in the last GiB the images of large programs. Another computer saw a card with nothing it knew.

The usual way to a new layout is to copy everything away, write the layout, and copy everything back. For some minutes the only complete copy is then somewhere else.

A look at the old kind of partition table, the MBR, showed another way. It lies in the first sector, but at its end:

```text
sector 0:   0           36                 440    446       462        478       494       510
            our mark    zeros              id     files     database   images    empty     55 AA
```

The first 446 bytes were meant for a program that starts a PC. A disk that starts nothing does not use them, and our mark needs 36. Nor must the table describe a *new* layout. It can describe the present one: the database gets the first GiB, the images keep the last, and the space between them, promised to the database and never used, becomes the partition for files.

So the whole step consists of two writes. The first one clears the last sector, where the copy of an older table of the other kind, a GPT, was still lying; a program that prefers GPT could have believed it. The second one is block 0.

**A test cut the power 512 times**, after each write and in the middle of it, with each choice of the eight sectors of a block that might have arrived. The card was the old one 384 times, the divided one 128 times, and never anything else. One danger remains that no such test can exclude: a card could destroy the sector that it is writing. For that case the step can be repeated with the old number, and the data behind block 0 have not been touched.

On the laptop, a copy of the database was made first. After the step the mark, the versions of all 14 stored services and the browser's image of 128 MB were the same as before, and the new partition holds 29.2 GB.

## 4. Renaming takes two writes

A new file is first called `film.mp4.part` and gets its name when it is complete. So an older file of that name is never half old and half new. This moves the difficulty into the renaming.

An entry of a folder contains the name and the first cluster. To move a file into another folder, a program writes a new entry there and removes the old one. These are two places on the card, so these are two writes. A script stopped the card after each write and asked `fsck.fat`:

```text
write 7:   /film.txt.part and /films/film.txt share clusters.
write 8:   fine
```

If the power goes after write 7, both names work. The harm comes later. Somebody removes the superfluous `.part`; its clusters become free; the next file gets them; and `film.txt` now contains a part of something else.

The next start cannot see this without reading all folders. So the service leaves a note before it begins:

```text
move(from, to):
    write the file /glimmung.moving: from, to, checksum;  flush
    finish(from, to)
    remove the note;  flush

finish(from, to):                       also at the start, if there is a note
    a = place and first cluster of from
    b = place and first cluster of to
    if a is missing and b is there:     nothing is left to do
    if b is there and another entry:
        same cluster as a?              remove the entry b, leave the clusters
        otherwise                       remove the file b
    rename(from, to)
```

The middle case needs an operation that no ordinary program needs: to remove an entry and to leave its clusters alone. FatFs does not offer it. A small file includes the library's source unchanged and adds this one function from the library's own inner ones.

**The order of the writes is the second condition.** A card has a memory of its own and may write later, in an order that nobody knows. So everything that changes a name or frees clusters sends *SYNCHRONIZE CACHE* after each write and waits for the answer. The contents of files do not need this. They are collected into pieces of up to 1 MiB and flushed every 32 MiB and at the end.

### Taking the power away after every write

The service runs as an ordinary process on the development machine, with a card in memory that writes down each write and each flush. A script of 50 operations gives 925 writes and 513 flushes. Then:

1. For each of these 1,438 steps a card is made on which only the steps before it have happened. For 2,000 more, a random part of the writes since the last flush has arrived.
2. Our reader checks each file that had been complete: its bytes must be the same.
3. The service starts on this card, finishes what it finds, and writes a new file.
4. `fsck.fat` judges the result.

Every complete file was whole each time, and no two files shared a cluster. What did remain in some cases were clusters that belong to nobody. They cost room and no data, and `fsck.fat -a` gives them back.

Does such a test see a mistake? With the ordinary removal in the place of our special one it reported shared clusters at once. Without this counter-check, 3,438 passes would only show that the test ran.

## 5. What the kernel lets through

The programs that speak with a disk are services outside the kernel, and one of them now handles strangers' data. If it makes a mistake, it could send a write to a stick. So the kernel looks at each command before it goes out.

A USB stick takes SCSI commands, each in a packet of 31 bytes, and the first byte of the command says what it is. The guard is a list of what is allowed:

| Disk | Commands that pass, out of 256 |
|---|---|
| our card, with its mark read a moment ago | 8: six that read, WRITE(10), SYNCHRONIZE CACHE(10) |
| a card in our reader without the mark | the six that read; and WRITE(10) for block 0, if the data are a valid mark |
| any other disk | the six that read, also if it carries a copy of our mark |

Whatever the list does not name is refused: WRITE(6), WRITE(16), UNMAP, FORMAT UNIT, and the commands of a maker, which no manual describes. A list of what is *forbidden* would have to be complete, and nobody has a complete one. There is a detail in the SCSI manual that supports this: one first byte can stand for several commands. 9Eh is READ CAPACITY(16) and also STREAM CONTROL, depending on the second byte. Whoever adds the harmless one has to check both.

A test tries all 256 first bytes, 2,000 times each, with other bytes, lengths and directions by chance, against the three disks. Five changes for the worse in a copy of the guard are all noticed.

One gap is known. The guard sees the interface of a device that calls itself a disk. A device could have a second interface, of its maker's own class, that reaches the same memory.

## 6. The words

A script describes what it wants, and only the last word asks:

```js
await folder("HOLIDAY").folder("DCIM").deep().files("*.jpg").newest(5).list()

await folder("HOLIDAY").deep().files("*.jpg").newest(20)
  .copy(folder("GLIMMUNG").folder("photographs"))

for await (const piece of folder("GLIMMUNG").file("films/film.mp4")
  .pieces({ size: "256 KB", ahead: 4 })) feed(piece);
```

The service gets a plain description, so the page, a script and a program in another language can ask the same thing. A misspelled word is answered with the nearest one: `has no "newst". Did you mean "newest"?`

When a stick is pulled out, every open question about it ends with `gone: HOLIDAY was pulled out`; in the simulator this took 0.01 s. When it comes back it has another `id`. A read may name the `id` with which it began. So the end of a file never comes from another stick than its beginning.

## 7. The numbers, and one that is too small

On the laptop, 25 December 2026, with a microSD card of 30 GB in a USB reader:

| What | MB/s |
|---|---|
| 100 MB written by a script | 48.5 |
| the same read, in pieces of 256 KiB | 66.8 |
| 60 MB to the card over HTTP | 9.5 |
| the same back over HTTP | 34.4 |

The rule for a film had been fixed before: at least 5 MB/s, and no pause above 200 ms. The longest pause was 16 ms. The rule also says "while the desk draws". The desk was on the screen, but nobody moved anything in it, so this part is open.

The third row is five times below the first, although both go through the same service. This excludes some explanations at once. The bytes are not turned into text on the way; both ways use pieces of 1 MiB; and both flush equally often. What the slow way has in addition is the network, and the development machine was on Wi-Fi, with a new connection for every 4 MiB. The other candidate is the card itself. Cards may become slow after much writing, and 120 MB had just been written. Neither has been measured. A script now sends the same bytes along each part of the way, and what each result would mean was written down before its first run on the laptop.

One loss could be seen without a measurement. The web service received 4 MiB, and only then wrote them, while the network waited; then the card waited for the network. Two times that could overlap were added. The service now receives the next MiB while the last one is being written, and one request may be as long as the file. If the card is slower than the network, the window of the TCP connection fills and makes the sender wait, without any code for it. This has been tested in the simulator, whose network is too slow to show a gain.

A long request brings a new problem. If the service answers with an error in the middle and closes, the sender is still sending, and the reset that follows can destroy the answer before it is read. So the service goes on reading for a while after an error and throws the bytes away.

## 8. What went wrong

- **Two parts that had each passed their tests did not fit.** A stick was not listed, because one driver gave the size of the disk only as an answer and the next one looked for it as a field. A listing showed only folders, because the description of a thing has a field `kind`, and other code read the same field as the wish "only this kind". The first start of everything together showed both within a minute.
- **A test was too strict and then too slow.** The first rules for a loss of power demanded an unfinished `.part` to be whole, which nothing had promised. And each trial copied 40 MiB several times. Writing only the blocks that differ made 3,438 trials possible in 110 s.
- **A foreign tool failed.** `mtools` 4.0.43 stops with "stack smashing detected" for names of 200 letters that are not Latin. Long names have `fsck.fat` and our reader as judges, and shorter ones `mtools` as well.
- **A backup holds everything that the original holds.** The copy of the database that was made before the step contains the keys in it as well. A script that makes a copy should say so.

## 9. What to take along

1. For each number from a disk, write down what it is compared with. If the answer is "nothing", that is the next bug.
2. A circle is made of valid numbers. Look for loops, not only for limits.
3. Before moving data into a new layout, check whether the new layout can describe the old one.
4. List the states between two writes, and ask of each what an ordinary person would do next. The damage often comes with that step.
5. To take the power away after every write is cheap when the card is an array in memory. Then break the code on purpose and see whether the test notices.
6. Allow what is known; do not forbid what is dangerous.
7. When a transfer is slow, first find another way that shares most of the path. What both have in common is innocent.

## 10. What is open

- A real stick on the laptop: its sums, and a pull by hand.
- The card in another computer.
- Where the time goes over HTTP.
- Sticks of others are not written, by decision. Nothing repairs a volume.

## 11. Added on 26 December: a new folder that could not get a name

The page that shows the files has a button "New folder". On another computer it worked. On the laptop's own screen it did nothing.

The button called `prompt()`, a function with which a page asks the browser to open a small window and to wait for a line of text. The laptop draws its pages with an engine that has no browser around it ([[PROJECT REPORT - F12-OS - A desktop drawn by a browser engine without a network]]), so there is nobody who could open that window. The question now has a field in the page itself. That took three changes, because the first was not enough and the second repaired something else.

**The first try on the laptop, 07:54.** The test filled in a name, pressed Enter, and waited 15 seconds for the folder. It did not come, and the test could say no more than that. Reading the code gave a possible cause. The page reads a folder anew after a change, and while it does so, the variable for the current folder is empty. A name that is sent in this moment has no folder to belong to. So the page now remembers the folder at the moment when the field opens. The test learned something as well: when it fails, it prints what the page says.

**The second try, 08:12.** The same failure, and the page said nothing: `FAIL no new folder; the page says: `. An empty message was a finding. If the service had refused, there would be a reason on the page. So the question had never been sent.

This is the line that was responsible:

```js
$("called").onkeydown = (e) => e.key === "Escape" && naming(false);
```

It is meant to close the field on Escape. For any other key the comparison gives `false`, and a function written with an arrow and without braces returns its value. A handler that is set in this way and returns `false` tells the browser to cancel the event. For a key this means that the letter is not written. So each letter was cancelled, the field stayed empty, and an empty name closes the field without a word, as intended.

```js
$("called").onkeydown = (e) => {
  if (e.key === "Escape") naming(false);
};
```

The same form stood in one more page, in the field for the reason of a refusal, and was corrected with it. At 08:20 the test passed against the laptop's service and card, with the corrected page taken from the desk computer in place of the laptop's.

Two points are worth keeping. The first cause was plausible, and it is a real fault, and it was not *this* one: a repair that has a good reason has not yet been shown to repair what was seen. And the fault does not depend on the laptop at all. It happens in every browser that follows the standard. The page had been changed for the laptop's sake, and the change was committed with the note "not run on the laptop yet". One letter typed into the field anywhere would have shown it.

## Sources

In the repository, `/home/manuel/code/wesen/2026-12-24--f12-os`:

| File | Contents |
|---|---|
| `book/kern/devloop/js/drivers/volume.js`, `fat.js`, `exfat.js`, `disk.js`, `folder.js` | the reader, the disk on USB, the words |
| `book/kern/devloop/user/fatfs/` | the writer: FatFs, the order of writes, the note |
| `book/kern/devloop/js/services/card/service.js` | `divide()` |
| `book/kern/devloop/kernel/usbguard.c`, `host/guardtest.c` | the guard and its test |
| `book/kern/devloop/host/filestest.mjs`, `fatfstest.py`, `dividetest.mjs`, `filesrig.py` | the other tests |
| `ttmp/2026/12/25/F12-FILES…/` | two guides with the rules, the diary, the scripts, the logs |
| `notes/hw-runs/2026-12-25-cycle49-gen35-card-divided.txt`, `…-files.txt`, `…-files-http.txt` | the run on the laptop |
| `notes/diary/2026-12-25-91-one-sector-two-owners.md` | the same subject for a reader |

Documents: Microsoft, *FAT32 File System Specification*, version 1.03, and *exFAT file system specification*, sections 3.4, 6.3 and 7.6; *Universal Serial Bus Mass Storage Class, Bulk-Only Transport*, revision 1.0, section 5; Seagate, *SCSI Commands Reference Manual*, 100293068 Rev. J, sections 3.23, 3.50, 3.60; [FatFs](http://elm-chan.org/fsw/ff/) R0.16.

Related: [[PROJECT REPORT - F12-OS - What has to come back when a cable does]], [[PROJECT REPORT - F12-OS - What a received byte costs a small kernel]].
