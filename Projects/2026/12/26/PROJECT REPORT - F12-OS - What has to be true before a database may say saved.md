---
title: "F12-OS: What has to be true before a database may say saved"
aliases:
  - "F12-OS services: storage"
  - "SQLite on numbered blocks without an operating system"
  - "What survives a crash, a new kernel, and the power button"
tags:
  - project
  - operating-systems
  - storage
  - sqlite
  - usb
  - reliability
  - f12-os
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What has to be true before a database may say saved

A test filled a database with rows of one megabyte. The database had room for less than 48 MiB, and it accepted 66 of them. The 67th was refused with "database or disk is full", which looked like the correct answer, a little late. Then the program that contains the database was started again:

```text
row 66 refused: database or disk is full
rows: [{'n': 66}]
select count(*) as n from f -> refused: the database does not open: database or disk is full
delete from f where a > 0 -> refused: the database does not open: database or disk is full
```

Every one of the 66 rows had been confirmed as saved. After the restart none of them could be read, and none could be deleted to make room. The database was SQLite, and nothing in SQLite was wrong. Section 3.4 explains what was.

F12-OS is a set of small kernels, written for one laptop, a Framework Laptop 12, and explained in a textbook. The newest one, Glimmung, has a small core and runs everything else as *services*: programs of their own, in JavaScript or C, that send messages to each other. A running kernel can start its successor without a restart of the machine; this is called a *handover*. How services are written, started and replaced is the subject of [[PROJECT REPORT - F12-OS - Where a question waits while its service is replaced]]. This report is about what lasts: how a row reaches a memory card, what each "yes" on the way promises, and what a program, a new kernel and a cold start find afterwards.

> [!summary]
> 1. SQLite needs no file system. It asks for everything through one table of functions, and 377 lines answer from numbered blocks. What those lines promise has to be true in every moment in which the power can go.
> 2. A simulated card that loses its power 20,000 times found what reading did not: a rule that is not in SQLite's documentation, without which 200 confirmed transactions were lost.
> 3. On the laptop, a row that is saved alone costs 0.73 ms, of which 0.38 are the writing. It had cost 1.38 ms until somebody asked why saving reads.
> 4. There are four different ends: of a program, of a version, of a kernel, and of the power. Each variable of a service says which of them it is meant to survive.
> 5. The laptop starts from nothing, without a second computer, with its 54 services, its settings and its browser. A power cut *during* a write has been tried only in simulators.

**Status.** Built and in daily use on the laptop. Steps G5 to G8 of ticket F12-SERVICES, written on 25 December 2026, with one change on the 26th; the storage of large programs is step 11 of ticket F12-V8. Logs and source are in a private repository. Numbers come from the laptop unless the text says otherwise.

## 1. The way of one row

The laptop has an internal drive, and the kernel refuses every write to it, because the owner's ordinary system is on it. What we may write is a microSD card in the laptop's card reader. The reader is a USB device, so a write to the card is a conversation over USB.

Four programs take part. Each one knows one thing:

```mermaid
flowchart LR
  A["any service<br/>wants a row kept"] --> B["db<br/>SQLite: tables,<br/>transactions"]
  B --> C["block<br/>numbered blocks<br/>of 4,096 bytes"]
  C --> D["card<br/>commands of a<br/>USB disk"]
  D --> E["kernel<br/>USB transfers,<br/>and a guard"]
  E --> F["card reader"]
```

- `db` contains SQLite and nothing that knows a disk. The compiled program had 729,968 bytes when it was new, and most of them are SQLite.
- `block` knows four questions: how many blocks are there, what is in block *n*, write these bytes there, and "is everything safe that I have written". Its program had 12,160 bytes.
- `card` is a driver in JavaScript. It turns blocks into the commands that a USB disk understands.
- The kernel passes the USB transfers on. It does not know what a database is. It does look at each command, because the bytes could be wrong and the disk could be somebody else's; this guard is described in [[PROJECT REPORT - F12-OS - What a disk from a stranger may claim and what our own must keep]].

A first plan had put the driver into the kernel. It moved out before any code was written. A driver in a program can be replaced while the kernel runs, and a mistake in it ends one program. The price is one more message for each transfer, about 0.1 ms in the simulator.

The first version of `block` had no card at all and kept the blocks in memory. So `db` and SQLite could be finished and measured before there was a driver. On the laptop an insert took 0.046 ms then, a row found by its key 0.025 ms, and a sum over 1,000 rows 0.061 ms, each including the messages between the programs. These numbers matter later: they are what everything costs *except* the card.

## 2. What SQLite asks of the system below it

SQLite is a library, a single C file of 276,609 lines. Usually an operating system stands below it. But everything that it wants from there goes through a table of functions that is called the *VFS*, the virtual file system: open, read, write, make safe, tell the size, delete, and a few more. Whoever provides these functions can put anything below them.

SQLite wants two files that can grow: the database and a log. We have blocks with numbers and no files. So the device gets a fixed division:

```text
 block   0        1, 2                 3 ... 4098            4099 ... end
       +--------+--------------------+---------------------+----------------------+
       | mark   | size of the        | the log             | the database         |
       |        | database, twice    | 16 MiB              |                      |
       +--------+--------------------+---------------------+----------------------+
```

The mark in block 0 says that this card is ours, and nothing is written to a card without it.

The size needs an explanation. A file system would remember how long a file is. Here somebody else has to, and the number changes while the database grows. If it stood in one block, and the power went while that block was being written, the size would be gone, and with it the database. So there are two copies, written in turn. Each has a number that grows and a checksum:

```c
static int rec_store(void) {
    static u8 b[BS];
    memset(b, 0, sizeof b);
    memcpy(rec.magic, "GLMSIZE1", 8);
    rec.seq++;
    rec.bytes = (u64)db_bytes;
    rec.crc = crc32(&rec, offsetof(struct sizerec, crc));
    memcpy(b, &rec, sizeof rec);
    return blk_write(1 + rec.seq % 2, 1, b);
}
```

`rec.seq % 2` chooses the block that holds the *older* copy. A power cut can destroy at most the one that is being written. Whoever starts afterwards reads both, ignores one whose checksum is wrong, and takes the one with the higher number. The same pattern returns in section 6 for programs of 128 MB.

### 2.1 How a transaction becomes safe

A *transaction* is a group of changes that must happen completely or not at all. SQLite has two ways to do this. We use the *write-ahead log*:

1. The changed pages are appended to the log. Each has a checksum that also covers everything before it. The last page of a transaction carries the mark "commit".
2. The log is *flushed*. A flush is a question to the device: is everything that I have written now stored in such a way that it survives without power? Disks need it because many have a memory of their own, a *write cache*, and may answer a write as soon as the bytes have arrived there.
3. Only now does the caller get the answer "saved".
4. Much later, after about 1,000 pages, the pages are copied from the log to their places in the database. This is a *checkpoint*. Then the log begins again at the front.

After a power cut SQLite reads the log from its beginning and stops at the first page whose checksum is wrong. What stands before it, up to the last "commit", counts. What stands behind it does not matter.

So the word "saved" has an exact meaning here: *the flush after the commit has been answered*. Everything in the next section is about whether this is enough.

## 3. A trial that switches the power off 20,000 times

A real power cut takes a minute and shows one case. So the storage layer was first written for a card that can lose its power: a program in C on the development computer. It keeps aside whatever has been written since the last flush. When the power goes, each of these writes has arrived or has not; one may be cut in the middle; and the block that was being written may contain nonsense. Then the database starts again on what is left, and three questions are asked. Is it whole? Is every transaction there that was confirmed? Is any there by half?

| Variant | Cuts | Database damaged | Confirmed transactions lost |
|---|---:|---:|---:|
| the design | 20,000 | 0 | 0 |
| without a checkpoint after each start | 19,159 | 0 | **200** |
| planted mistake: the log is not flushed | 2,310 | **157** | **1,906** |
| planted mistake: the database is not flushed | 2,078 | 0 | **2,000** |
| planted mistake: promises that a cut damages at most 512 bytes | 16,590 | 0 | **636** |
| planted mistake: the size is stored once | 19,899 | 0 | **16** |

(A simulated card is given up at its first damage, so rows with mistakes have fewer cuts.)

The rows with planted mistakes are there to test the test. A trial that reports "nothing lost" says something only if it *can* report a loss. Two more mistakes were planted and not found: this trial has no case in which they matter, and the ticket says so.

### 3.1 The rule that is not in the documentation

The second row is the most useful result. No mistake was planted there. The program did what SQLite's documentation asks, and lost 200 transactions that had been confirmed.

Here is what happened. When a transaction ends, SQLite fills the log up to the end of a block, so that the next one does not begin in the same block. A cut can destroy this filling and leave the transaction itself intact. At the next start SQLite reads the log, finds the last valid page in the middle of a block, and continues right behind it, in the same block. If a second cut destroys *that* block, it takes the older transaction with it, which had been confirmed long before and had already survived one cut.

It needs two power cuts in the right places. A person who pulls a plug a few times would hardly meet it. The remedy is one line that `db` runs at each start, before it answers anybody: `pragma wal_checkpoint(truncate)`. It copies the log into the database and begins a new one, so no block is ever shared between the time before a cut and the time after it.

### 3.2 A device that says yes too early

SQLite's documentation warns that USB sticks in particular report a flush as done before it is. The trial can play such a card as well. If one flush in ten is only claimed, 637 confirmed transactions were missing in 12,288 checks, and 9 databases were damaged. No software above the device can repair this, because the device is the only one that knows.

So one has to ask the device. The laptop's reader says that it has a write cache, and in a run of 100 rows it accepted 100 flushes and refused none. Each took about 0.07 ms. This is where the answer ends. Either the data are on the card already when the *write* is answered, or the reader says yes and does nothing. Both look the same as long as there is power.

The driver once hid this question completely. It caught a refusal of the flush and went on without a word, because a disk without a cache is allowed to refuse. For three generations of the kernel nobody could have said whether this reader had ever accepted one. The driver counts now: each command, how often, how long, how often refused.

### 3.3 A power cut that nobody had planned

At 07:59 on 25 December the laptop was switched off with its power button, without a goodbye of the kernel. Such a cut had stood on the list of things to try. After the start the question was asked again that had been asked after earlier kernels of that night: 6,070 rows, their sum 23,468,415, the database whole. All there.

What this shows is that the rows were on the card and not only in the memory of the reader, if the reader lost its power together with the laptop, which nobody has measured. What it does not show is anything about the flush: the rows had been saved three and a half hours before, and in that time a cache can empty itself unasked. A script for the real trial exists, in which somebody pulls the reader out while rows are being saved. It has not been run.

### 3.4 Saved, and unreadable tomorrow

Now the 66 rows from the beginning can be explained. A transaction is safe as soon as it stands in the log. It is copied to its place in the database later. On an ordinary disk both files share one free space. On our device each has a fixed area, 16 MiB for the log and the rest for the database, and SQLite knew nothing of the second limit. It accepted transactions for which there was room in the log and never would be room in the database. At the next start the checkpoint of section 3.1 tried to copy them, could not, and the database did not open.

The remedy is again one line, `pragma max_page_count`, with the number of blocks that the database can really have. Now the row that does not fit is refused, in this test the 51st, the 50 rows before it are there after a restart, and rows can be deleted to make room.

"Saved" and "refused" are the only two answers that a database may give. The third one came from a limit that one part knew and the other did not.

## 4. Why did saving read something?

On the laptop's card, a row that was saved alone took 1.38 ms. A question came back at once: is that possible if a flush goes out each time? So the commands were counted over 200 rows:

| Command to the reader | before, per row | after, per row |
|---|---|---|
| is the disk ready? | 1.00 × 0.075 ms | 1.00 × 0.082 ms |
| read | **2.02 × 0.267 ms** | 0.02 × 0.220 ms |
| write | 1.02 × 0.405 ms | 1.02 × 0.375 ms |
| flush | 1.00 × 0.070 ms | 1.00 × 0.080 ms |
| everything else: messages, SQLite | 0.280 ms | 0.181 ms |
| **one row** | **1.38 ms** | **0.73 ms** |

The flush does go out. But there are two reads for each row, and together they take longer than the write.

The reason was ordinary. The log is written in pieces that do not fill whole blocks, and a device takes whole blocks only. So the layer below SQLite read the block, changed a part of it, and wrote it back. The first idea was to remember the block instead of reading it. The better question was why the old contents are needed at all. Both blocks lay *behind the end* of the log. What stands there belongs to nobody, and such a block may begin with zeros:

```c
/* a part of a block: the rest has to stay as it is, but behind the
 * end of the file there is nothing to keep */
if ((i64)k * BS >= size)
    memset(a->b[i], 0, BS);
else if (blk_read(a->first + k, a->b[i]))
    return -1;
```

Two things had to be checked before this could stay.

Is it safe? A block that was half written when the power went used to have old log pages behind the new ones, and has zeros there now. In both cases SQLite finds something that does not belong to the present round of the log, and stops at the same place. The trial ran again: 20,000 cuts, nothing lost, and the numbers of transactions, writes and flushes are the same as before to the last digit. Only the reads have changed.

Does it last? In the trial the gain was gone after the first checkpoint: 26.7 blocks read for each transaction, and before the change 26.9. After a checkpoint SQLite begins the log at the front again but leaves the file at its old length, so nothing is ever "behind the end" any more. One more pragma, `journal_size_limit=0`, lets it shrink, and then the number is 12.8. A measurement of 200 rows would not have shown this, because no checkpoint falls into it.

The prediction for the laptop was 0.85 ms. It had taken away the time of two reads and nothing else. But each read was also three questions and three answers between programs. The measured 0.73 ms gives a price for that: about 0.05 ms for one block on its way through `db`, `block`, `card` and the kernel, apart from the time of the disk. This number is calculated from two runs and not measured by itself.

Many rows in one transaction are a different matter. A thousand of them take 8.2 ms together, 0.008 ms each, because they share one write and one flush. Nine tenths of that time are spent outside the card.

## 5. Four ends, and what survives each

"Will it still be there?" has no answer until one says after what. In this system four different things can end:

| What ends | Typical reason |
|---|---|
| a program | a mistake in it |
| a version of a service | somebody sends a newer one |
| a kernel | a handover to its successor |
| the power | the button, the battery, a crash of the kernel |

A variable that survives everything is not the best variable. A value that a mistake has left behind may be the reason for the next crash, and losing it is the cure. Yesterday's samples of the battery mean nothing this morning. So the author of a service says it, with one word beside the variables:

```js
service("desk")
  .state({ arrangements: FIRST, pinned: [] }, { until: "changed" })
  .state({ opened: 0 })
  .state({ seen: 0 }, { until: "the next kernel" })
```

| `.state(…)` | its own mistake | a new version | a new kernel | power off |
|---|---|---|---|---|
| `{ until: "the next kernel" }` | begins anew | goes on | begins anew | begins anew |
| nothing | begins anew | goes on | goes on | begins anew |
| `{ until: "changed" }` | comes back | goes on | goes on | comes back, with a card |

### 5.1 Over a new kernel, without a disk

A handover does not go through the firmware. The old kernel copies the new one into another place in memory and jumps to it. The memory keeps all its bytes, and still nothing used to survive: the new kernel makes its list of free pages from the firmware's map, and every page that the firmware does not need counts as free. The state of a service still stands in its page and will be overwritten by whoever gets that page first.

What was missing is a list. The old kernel writes one page: a name, a kind, a length, and the address of the first page, 48 bytes for each entry, with a checksum over all. (One page has room for 84 such entries, which was enough for one day; [[PROJECT REPORT - F12-OS - What waits for what in the first two seconds]] tells what happened then.) The number of this page travels in a field of the structure that each kernel gives to the next. Nothing is copied. The pages change their owner.

The new kernel has to read this list at one exact moment: after it has made its list of free pages, and before it takes the first page from it. Page tables are made with the first pages that are taken. A kernel that reads the list a few lines later could already have written a page table over what it was meant to keep.

Two details came up only when the code of the existing services was read beside the design. The first: a state can be *wrong* in another kernel. The service that shows the kernel's log remembers up to which byte it has read, and the next kernel has a new log. That is why there is a word for "until the next kernel". The second: older versions forget. After a handover the kernel's own version of a service starts first, and a newer one, which somebody had sent, a moment later. If the older one returns only the variables that it knows, the newer one's are gone after each handover. So it passes on what it does not know, unchanged.

The same list carries larger things. When there is no card, `block` keeps its blocks in memory, up to 64 MiB. This memory belongs to the *name* `block` and not to the program, so the database survives a crash of `block` and a new kernel. For SQLite, a crash of the program below it is the same as a power cut: the last unconfirmed write may be there, or not, or in part. The trial of section 3 had tested exactly this.

### 5.2 Services that somebody has sent

A service can be sent to the running laptop and works at once. The next kernel was built without it. The service `store` keeps such services in the database and starts them again. It compares two lists, the kernel's list of what runs and the table of what should run, and acts on the difference. It does this at each change, and it does not rely on having seen every event: an event can be missed, a list cannot.

The difficult part of keeping programs is to stop keeping a bad one. A service that makes the machine hang would hang it again at each start. Three rules prevent this.

- **A version is on trial** for its first 30 seconds. The database says `trial` *before* the version starts. A version that hangs the whole machine cannot report anything, but the row is on the card, and the next kernel that finds a `trial` which does not run knows what happened.
- **The kernel's own text can be the newer one.** A person works on a service, sends version after version, and commits the last one; the next kernel has it built in. If `store` started "its" newest version now, it would put an older one in place of the finished one, in every kernel from then on. So each row remembers which text the kernel itself had at the time. If the kernel has another one now, the kernel's runs.
- **Not again and again.** A version that was good yesterday can stop the machine today, because the new kernel has a mistake that only this service touches. So `store` adds 1 to a number on the card before it starts anything, and sets it to 0 after 30 seconds or at an orderly end. If it finds a 2, it starts nothing, says why, and waits for a person. The kernel's own services run in the meantime, so there is a page on which to read the reason.

The test on the laptop was twenty handovers in a row. Three services were sent once, and each new kernel had to bring back the same versions, with a counter that goes on (shortened):

```text
 1: generation 8 after 6.4 s: hello 1 alpha 1 tally 1 after 0.9 s, counts [1, 1], 4108143 pages free
 …
20: generation 27 after 5.8 s: tally 1 hello 1 alpha 1 after 0.8 s, counts [20, 20], 4108129 pages free
```

All twenty passed. The counters reached 20, and 14 pages fewer were free at the end than after the first round, with no direction in between. In the middle of the series a broken version of one service was sent. It calculated without a pause, the kernel ended it after 1.8 seconds, and in each later round the good version was there.

Two sentences in this record were untrue all the same. In round 6 the script printed "after 0.0 s" and no names, and at the end it said "after the power button: PASS", although nobody had pressed it. The first probably came from questions that were asked in the wrong order: a model of the service showed the same in 19 of 100 starts, and in none after the order was changed. The second was a check that could not tell a new kernel from a start after the power had been off. It compares the generation now: the series ends at 20 or more, and a start from the firmware begins at 0.

### 5.3 What a person has arranged

An arrangement of windows or the brightness of the screen cannot be measured again. `{ until: "changed" }` marks such a variable, and the service does nothing else. After each of its functions the library around it compares the values with the last ones and tells `store` when one has changed.

When the machine starts, the service does not wait for the card. It runs at once with its first values. If `store` has something newer, the same program is started once more with it. For each setting the newer value counts, and this one rule replaces a list of cases: a service that has just started has no time beside its values, so the card's are newer; a service that is running has its own.

Linux writes the brightness of the screen down at shutdown. We write at each change, because it costs 0.73 ms, and because a power cut asks nobody.

A setting can also be harmful. If a service ends twice in a row, the second time within half a minute after it got its settings, they are marked as bad *for this version*, and it gets its first values. Another version gets them again, because its mistake may be repaired. What this cannot catch is a value that is right for the program and wrong for the person, such as a screen too dark to read. Only the service itself can know that.

## 6. A program of 128 megabytes

The desk of the laptop is painted by a browser engine, and its program has 128 MB. It came from the development computer over the network and lay in memory: it survived a handover and not the power button. A laptop that needs a second computer in order to show its own desk is not finished.

The obvious place is a table in the database. The calculation speaks against it. Reading 125 MB block by block is 30,543 questions at 0.28 ms, 8.6 seconds, and during this time everybody else who needs the database waits behind them. Everything would be written twice, first into the log and then into the database. And a database is made for what one wants to find and change, while such a program is written once and read from the first byte to the last.

So 1 GiB of the card is an area of its own, with its own small service. Writing follows the pattern of section 2. There are two lists; each has a number and a checksum; the valid one with the higher number counts:

```text
keep(name):
    find a hole in the area that no image of the list uses     the old version counts as used
    write 1 MiB after the other, and flush
    read it back and compare it with the bytes in memory
    write the new list, with number + 1, into the OTHER of the two blocks, and flush
```

If the power goes while the program is written, the old list is valid and nobody mentions the half program. If it goes while the list is written, one list has a wrong checksum and the other one is the old one. There is always the old program or the new one.

This was tested with the unchanged code of the service and a model of a card that loses its power: 5,000 cuts, 2,594 of them before the end of the work, never a mixture. Again four mistakes were planted, and at first two of them were *not* noticed. The model tore blocks only at multiples of 512 bytes, and these lists are shorter than that, so a list was never torn. The model had been too kind. Now a block can end at any byte.

On the laptop, a program of 125,494,376 bytes was written with 53.8 MB/s, and read back and compared with 75.4 MB/s. The first attempt had been refused, and rightly. Our mark had been put on this card before there was such an area, so the service looked at all of it before its first write. It found three blocks from the time before the card was ours, one of them a part of another partition table. It does not write over what it does not know. A person has to say so.

Not every program is wanted at each start. Since 26 December a kept program can say "only when somebody asks". [[PROJECT REPORT - F12-OS - A kernel that is built on the machine it runs on]] needs four such images, 193 MB together.

### 6.1 The start from nothing

On 25 December at 19:35 the laptop was switched off by our own kernel and started again with its power button, from the card, without Ubuntu. The log says what came back, and when:

```text
block: the blocks are on the microSD card from now on
store: clock starts once more, with its zone and changes
store: desk starts once more, with its mine and last and changes
store: display starts once more, with its percent
store: wifi starts once more, with its stay and channel
images: browser: 128355400 bytes in 2408 ms
store: 1 service came back after 3.5 s: browser 1
images: page: 137758184 bytes in 2006 ms
store: 1 service came back after 5.3 s: page 2
```

54 services ran, the database had its conversations, and Wi-Fi joined by itself. Four services had started twice, as section 5.3 describes. None had failed.

Reading large programs must not hold up small questions. In the simulator a kept service came back after 6.4 seconds instead of 3.2 when a program was read at the same time. The database opens with some 230 small questions, one after the other, and each of them waited behind one megabyte. The card now lets the images wait until nobody else has asked for 20 ms, but for half a second at most. Whether 20 ms is the right number for the laptop is not known; the log above shows only that the start works.

## 7. Bytes that are not text

Services talk in JSON, which is text and has no form for arbitrary bytes. The usual way out is *base64*, which writes three bytes as four letters. For small values nobody notices what this costs. Then `store` was asked to keep a program of 1.8 MB, and the database answered "out of memory", with 16 MiB for itself. [[PROJECT REPORT - F12-OS - Five books in one file and a program that was copied too often]] tells how this was found. The first remedy was more memory. The second one is described here.

A message may carry bytes behind its text, after a zero byte, and `block` had used this from the beginning. The database learned it too. A value names a place in those bytes instead of containing them:

```js
await services.db.run(
  [["insert into picture values (?, ?)", ["left", { $at: [0, 262144] }]]],
  bytes, // a Uint8Array
);
```

| Bytes sent | How | Memory of `db` at its peak | For each byte sent |
|---:|---|---:|---:|
| 1,812,448 | base64 | 17,481,728 | 9.65 |
| 4,194,304 | behind the text | 8,908,800 | 2.12 |

(Measured on the development computer. 4.4 MB are there before the request comes, so the last column says little about small values.)

The rule had been fixed before the code: below 2.5 times the bytes that were sent. The first version reached 2.53 and failed by 143 KB. That was a reason to look at what was left. SQLite kept each page of 4,096 bytes in a piece of 8,192, because its memory gives out powers of two and a page needs a few bytes more than 4,096. Pages have places of their own size now, which saves about 1.7 MB in every request.

The place `[from, count]` comes from another program, so it has to be compared with what has really arrived. The comparison that suggests itself is wrong:

```text
wrong:   from + count <= length
right:   0 <= from  and  0 <= count  and  from <= length  and  count <= length - from
```

With two very large numbers the sum does not fit into 64 bits and comes out as -2, which is smaller than every length.

## 8. Mistakes, and what found them

**NULL instead of a megabyte.** To see how much memory SQLite needs, a text of one megabyte was sent, and its length asked for. The answer was `null`, without an error. An insert would have stored nothing and confirmed it. SQLite copies a value when it is given to a statement, the copy can fail for lack of memory, and the function returns a code that says so. Nobody had looked at the code. The correction took minutes. The test for it was wrong three times. A planted copy of the mistake was not noticed, and the explanation for that ("the next step fails anyway") was wrong; so was the second one. The truth was that the checks before it had divided the memory into pieces, so that a large text was refused earlier, for another reason. A test for the end of the memory has to say how the memory looks when it begins. And a planted mistake that is not noticed is a finding about the test. Replacing it by another one that is noticed hides the finding.

**An imitation that agreed with its author.** `db` and `block` were first tested against an imitated kernel in Python. A request that was too long made `db` hang. The imitation was changed, because its author believed that the real kernel refuses such a request. Less than twenty minutes later the real one showed that it did not: in 124 seconds `db` had asked for its next message 784 million times, got "too long" each time, and asked again. The program had been wrong and the first imitation right. A loop that asks again after an error needs an answer to one question: what will be different the next time?

**The rule that never came true.** The contract said that a card takes the place of the memory "as long as nobody has written". In the simulator a card was marked, a row stored, the kernel started again, and the row was gone. Somebody had written: opening an empty database writes two blocks, and the small panel on the laptop's screen asks for the number of tables a moment after the start. `block` cannot know whether two blocks matter. `db` can, because it knows that there is no table, and it says so in its question now.

**A driver that waited for itself.** In a line that is sent into a service, the service's *calls* have their names, and hide functions of the same name in its file. So a test that had taken its turn at the reader and then used the driver's function `read` reached the call `read` instead, which waited for its turn, behind the test. The driver looked guilty and was not. Its own functions have other names now.

**Two parts that count the same thing.** A kept line that makes its service end has to be given up. `store` counted the failures. The kernel counted as well, and began one earlier. So the service lost its place in the same moment in which the line was found guilty. One counts now, and the other one asks.

**A model that was only a reading.** The book has a USB disk that a reader can send commands to. The author's reading of the specification could be wrong in the same way in the text and in the model. So a real conversation was recorded from a simulated disk, and the model has to answer 66 of its commands in the same way.

## 9. What holds elsewhere

- **SQLite's table of functions** is the same for everybody who carries it to a new place. Whoever writes one for a device has to answer the same questions: which block can a power cut damage, who remembers the size, and is there a limit that SQLite cannot see?
- **The checkpoint after each start** matters for others who keep SQLite's log on bare blocks. Whether SQLite on an ordinary file system meets the same case was not examined.
- **Two copies with a number and a checksum** need no journal and no file system. This is a small, safe way to change one small value on a device that writes whole blocks, as long as the device keeps its promise about the flush.
- **Linux leaves the flush out** for a disk that does not say that it has a write cache. "Assuming drive cache: write through" in its log means exactly this. Our driver sends it always.
- **Linux has a list for the next kernel as well**, called Kexec HandOver. It has one difficulty more: its early code takes memory before it can read the list, so both kernels must know areas in which nothing kept ever lies.
- **systemd counts starts** in the name of a boot entry and takes the entry before when the attempts are used up. That is the third rule of section 5.2, for whole kernels.
- **Only for this laptop** hold the times and the behaviour of its reader. It is a chip that "will enter a wrong state", as Linux's list of peculiar devices says, when one kind of answer is asked for with more than 18 bytes; the kernel's guard has this limit.

## 10. Limits and open questions

- No power cut has hit this card while it was writing. The trials with 20,000 and 5,000 cuts used models. Rows that were hours old have survived one.
- A flush of 0.07 ms is unexplained: the reader may be fast, or it may not do what it says.
- Every service may ask `block` and `card` to write. There is one place in the kernel for a rule about it, and it lets everybody through. Tables whose name begins with `private_` belong to one service, and `db` checks who asks.
- In the simulator, three checks of the group that tests `store` failed on the night of 26 December, with 64 services, in the old and in the new version alike. A busy computer is suspected and not proved.
- There is no second copy of the database unless a person makes one.

## 11. Working rules

- Say what a "yes" promises before building on it. A write that is answered, a flush that is answered and a row that is still there after a power cut are three different things.
- Plant mistakes into a copy, and count what the test finds. When one is not found, first find out why.
- When an operation is slow, count its parts before improving any of them. When a part should not be there at all, do not make it faster.
- A limit that only one of two parts knows will be exceeded by the other.
- For every value that is kept, say what ends it.

## Sources

In the private repository:

| Where | What |
|---|---|
| ticket F12-SERVICES, guide 01, sections 14 and 15 | SQLite on blocks, the trial, bytes behind the text |
| the same, designs 05, 06, 07 | the card as storage; `store` and the list for the next kernel; settings |
| the same, diaries 04, 06, 07 | the work step by step, with the errors |
| ticket F12-V8, guide 01, section 15 | large programs on the card |
| `book/kern/devloop/user/db/vfs.c`, `user/block/main.c`, `js/services/card/service.js`, `kernel/usbguard.c` | the way of a row |
| `js/services/store/service.js`, `js/services/images/service.js`, `kernel/kept.c` | what survives |
| `scripts/02-powercut.c`, `host/dbtest.py`, `host/keeptest.js` | the trials |
| logs of 25 December: generations 7, 10, 11 and 25; runs 32 and 34; cycle 49, generation 23 and the cold start | the numbers |

Outside: SQLite 3.55.0, documentation of the VFS, of the write-ahead log, and "How to corrupt an SQLite database file"; Linux 6.8, `drivers/usb/storage/unusual_devs.h`, line 1286, and `Documentation/core-api/kho` of version 7.3; systemd 263, "Automatic Boot Assessment" and `systemd-backlight`.

## Related notes

- [[PROJECT REPORT - F12-OS - Where a question waits while its service is replaced]]
- [[PROJECT REPORT - F12-OS - What a disk from a stranger may claim and what our own must keep]]
- [[PROJECT REPORT - F12-OS - Five books in one file and a program that was copied too often]]
- [[PROJECT REPORT - F12-OS - A key that is used and never given away]]
- [[PROJECT REPORT - F12-OS - A browser engine on a kernel that knows no call of Linux]]
