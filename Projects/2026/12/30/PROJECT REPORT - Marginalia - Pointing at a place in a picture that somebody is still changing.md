---
title: "Marginalia - Pointing at a place in a picture that somebody is still changing"
aliases: ["Comments on pictures in Marginalia", "The art direction studio in Marginalia", "Reading a SQLite database that another program writes"]
tags: [project, marginalia, go, sqlite, typescript, code-review, agents]
type: project
status: active
created: 2026-12-30
repo: /home/manuel/code/wesen/go-go-golems/marginalia
written: 2026-12-30T16:17-05:00
commit: 96256e9
branch: task/studio
worktree: /home/manuel/code/wesen/go-go-golems/marginalia
model: claude-opus-5-6
session: 2e2c3c40-c902-4e53-8897-6dd3a26c74ee
---

# Pointing at a place in a picture that somebody is still changing

A comment on source code can follow the code. One stores the path and the text of the line, and when the file changes, a program looks for this text and finds the new line. A comment on a picture has nothing of that kind. "This is too bright" needs a place, and the picture in which that place was seen may be replaced a minute later by the next version.

This report describes how [Marginalia](https://github.com/go-go-golems/marginalia) learned to take such comments. Marginalia is a program that shows a git repository in the browser. People read texts and source code there and write comments beside them. A coding agent, which is a language model that works in a terminal, reads the comments with a command and answers. The answers appear on the page.

The need came from another project, a world in 3D in which one can walk. Its pictures are made by agents, and one evening's work is hundreds of them. The first half of the report is about a single picture. The second half is about showing work that is in progress, which meant reading a database while another program writes it.

> [!summary]
> - A place in a picture is stored as four fractions of its width and height, together with a hash of the picture and a small image of what was there. The fractions find the place in later versions. The image shows what was meant when the picture has changed.
> - Reading a SQLite database without permission to write still creates files and changes their times. A program that watches these files has to leave its own traces out.
> - A browser test that failed only now and then was right. The page had always missed what changed between loading and listening.
> - The page never starts anything. It shows work and takes comments, and one agent decides what follows from them.

## What an art direction studio is

Three roles take part, and two of them are programs.

- The **owner** is a person who says what the project is for.
- The **art director** is one long session of an agent. It describes a piece of work in a text, the *brief*, starts another agent for it, and judges the results.
- An **artist** is such an agent. It changes the code of the 3D world, takes pictures from fixed positions, looks at them, and changes the code again.

A **studio** is everything that belongs to one such project: many **works**, each with one artist. A work goes on in **rounds**, one for each cycle of changing and looking. The positions of the camera stay the same from round to round. In the work `evening`, a valley at sunset, position `2290:-90` is 2,290 meters along the trail, looking to the side. It has one picture in each of 12 rounds. I call these twelve pictures a **view**. Each is a file of its own, and none is ever overwritten.

A program of that project, the *desk*, copies all pictures into a folder, writes everything else into a SQLite database, and serves a page that shows it. The page also has forms for tasks and remarks. The database has a table in which each change is noted with its author, so one can see how the forms were used. In the two studios that existed, this table had 274 entries together: 207 from the art director, 67 from the desk itself, and none from the owner. During the same days the owner wrote to the art director in the terminal and pasted addresses and screenshots.

So the owner did look at the pages, and had things to say. The forms were attached to tasks, and the remarks were about what was on the screen. That was the reason to build comments on pictures first, and pages for a studio second.

## What to store about a place

![The page of a work: one large picture with a numbered frame around a bright rock, and below it the same view in twelve rounds](_assets/marginalia-studio-round-9.jpg)

*Round 9 of the view `2290:-90`. The frame belongs to a comment that I wrote for this report: "The rock behind the ribs is as bright as the bones. Then one does not know where to look." The small pictures below are the same view in all rounds.*

The reader draws a frame with the mouse. The page sends four numbers, the **area**: where the frame begins, and how large it is. They are fractions of the width and height, here `[0.12, 0.26, 0.17, 0.26]`.

Pixels would be the obvious unit. Fractions have three advantages over them. The page shows a picture smaller than it is, and does not have to convert positions on the screen into those of the original. An SVG drawing has no pixels at all. And a frame can be laid over the next version of the picture, even if that one has another resolution.

The area alone is not enough, since a file such as `docs/images/page.png` can be made anew. The server therefore keeps two more things when a comment arrives:

- a **hash** of the picture's bytes. If the same file has another hash later, the page can say that it has changed;
- a **cutout**, a small JPEG with the area, a margin and a thin frame.

![A piece of the picture with a black and white frame around the rock](_assets/marginalia-studio-cutout.jpg)

*The cutout for the comment above. The frame has two lines, one white and one black, so that one of them is visible on any ground. Its lines are outside of the area and hide nothing of it.*

The hash says *that* something is different, and the cutout says *what it was*. It has two readers. The page shows it when the hash no longer fits. The agent opens it in every case, because it was not there when the frame was drawn. For the agent it is important that the cutout is a file: agents can open image files, and cannot look at a value in a database.

The hash is there for files that are replaced, such as a screenshot in a repository. In a studio each round has new files, so a hash never differs there. How a comment gets from round 9 to round 12 is another question, which comes below.

All of this has to come from **one** reading of the file:

```go
var seen []byte // read once: the hash and the cutout have to be of the same picture
if on.picture != nil {
    b, err := on.picture()
    …
    seen, at.Seen = b, picture.Hash(b)
}
…
id, err := s.store.NewThread(…)
if err == nil && d.Area != nil {
    s.cutOut(id, seen, *d.Area)
}
```

If the server read the file once for the hash and again for the cutout, somebody could replace it in between. The comment would then claim to be about one picture and show another. My plan did not say this. A model that reviewed the plan asked for it.

The order of the last lines is a decision, too. The comment is saved first. If the cutout fails, the comment still exists and says less. The other order could lose a person's words because of a damaged image.

### Where a cutout would be wrong

Go's standard library reads PNG, JPEG and GIF. For SVG and WebP there is no cutout, and the agent gets the area in percent. That is a gap with a clear edge.

Photographs were less obvious. A camera can store a picture sideways and add a note that it has to be turned. A browser obeys the note. Go's decoder ignores it. The reader would draw a frame on the upright picture, and the program would cut from the one that lies on its side. The result would look like a correct cutout of something else. So the program looks for this note, and such a photograph is treated like an SVG: an area in percent, no cutout. I prefer a missing answer to one that is wrong and cannot be recognized as wrong.

## What the agent reads

`marginalia comments wait` blocks until a person writes something, and then prints it. For the comment above (paths shortened):

```text
=== 2382a2  The last sun on the bones: 2290:-90, round 9
    page:     /studio/picture/evening/1798494923897-r9-2290_-90.jpg
    work:     evening
    picture:  /…/gallery/evening/1798494923897-r9-2290_-90.jpg  (1434 x 896)
    the area: from 172,233 to 416,466 in it
    cut out:  /…/.marginalia/areas/2382a2.jpg
--- READER, 2026-12-30 16:15
The rock behind the ribs is as bright as the bones. Then one does not know where to look.
```

Each line serves a next step. `picture` and `cut out` are files to open. `work` is the name that the studio's own command needs to reach the artist. Then the art director answers with `marginalia comments reply 2382a2`, and the answer appears beside the picture.

```mermaid
flowchart TD
    R["Reader draws a frame"] -->|area, text| S["Marginalia's server"]
    S -->|hash, area, text| DB[("comments.db")]
    S -->|small JPEG| C["cutout"]
    DB --> W["comments wait"]
    C --> AD
    W --> AD["Art director"]
    AD -->|"the studio's own command"| A["Artist"]
    A -->|next round| G[("studio.db and gallery")]
    G -->|read only| S
    AD -->|reply| DB
    style DB fill:#dbe7ff
    style G fill:#ffe9d0
```

The comment goes to the art director and not to the artist. The art director knows the brief and the other works, and can turn "too bright" into a direction. The arrow from the art director to the artist runs through a command of the other project. Marginalia does not know this command.

That limit was drawn on purpose, for safety. `marginalia serve --network` lets every computer in the local network open the page without a password. If the page could start artists, everybody in the network could start programs. As it is, no request to Marginalia starts a process of the studio.

## The same place, three rounds later

![The same view in round 12 with a dashed frame at the same place](_assets/marginalia-studio-round-12.jpg)

*Round 12 of the same view. The comment from round 9 is a dashed frame here. The rock in it is still bright, and in the studio's database the art director's judgement of round 12 says the same: "bright rock behind the ribs at 2290".*

The interesting question about a remark is whether it still applies. To answer it, one needs the same place in a later picture. Before I designed the page, I counted how often there is one. I left out overviews and the art director's own pictures. In the first studio 1,768 of 1,824 pictures (97 %) show a view that occurs in more than one round, in the second 313 of 315 (99 %).

The desk's page lists rounds, one below the other, so comparing means scrolling and remembering. In Marginalia the page of a work is ordered by view. One picture is large, all its rounds are in a row below it, and the arrow keys go through them. The place on the screen stays the same, and what changes is what the artist has changed.

The frame can be carried over because of the fractions, and because the camera stands where it stood. Nothing checks the second condition. If the artist moves the rock, the frame stays where the rock was.

## Reading a database that somebody else writes

Marginalia shows a studio while artists are at work. The desk is a separate program and writes into `studio.db` at any moment. Marginalia only reads.

SQLite is used here in **WAL mode**. In this mode, changes are first appended to a second file, `studio.db-wal`, and are moved into the main file later. A third file, `studio.db-shm`, is shared memory in which the programs coordinate. The mode lets a reader work while somebody writes, and it sees one consistent state within a transaction.

The server has to know when to read again. It could read everything a few times per second. For the larger studio, with 2,142 pictures in 349 rounds, a complete reading takes 10 ms, so this would even be possible. But the server also has to tell the page that something is new. For that it needs a short value that changes exactly when the data does. I call it the **stamp**, and the first idea is to make it from sizes and times of the three files.

This fails, and a small experiment shows why. A database in WAL mode is closed by its last user, and then opened by a program that may only read (`mode=ro`):

```text
written:      a.db      8192 bytes   16:16:43.290

read once:    a.db      8192 bytes   16:16:43.290
              a.db-shm 32768 bytes   16:16:43.498
              a.db-wal     0 bytes   16:16:43.497

read twice:   a.db      8192 bytes   16:16:43.290
              a.db-shm 32768 bytes   16:16:43.708     <- changed
              a.db-wal     0 bytes   16:16:43.497
```

`mode=ro` forbids changes of the *data*, and SQLite does refuse an `INSERT`. It does not mean that nothing is written to the disk. The reader creates both files, and each further reading changes the time of `-shm`. A stamp made from all three would report news because we have looked. We would look again because there is news, and so on, for as long as no other program has the file open. I did not build this version. It follows from the times above.

The rule that follows is short. The stamp consists of size and time of `studio.db` and `studio.db-wal`; an empty WAL counts like a missing one; `-shm` is left out.

```go
for _, end := range []string{"", "-wal"} {
    if i, err := os.Stat(s.file() + end); err == nil && i.Size() > 0 {
        out += fmt.Sprintf("%d.%d ", i.Size(), i.ModTime().UnixNano())
    } else {
        out += "none "
    }
}
```

There is one more trap, in the order of two steps. The stamp is taken *before* the data is read. If the desk writes during the reading, the kept stamp is already old, and the next comparison finds a difference. With the stamp taken afterwards, a change in between would carry the new stamp and the old data, and would be shown only after the next change.

One case remains open. Two changes within one tick of the file system's clock that leave the same size have the same stamp. The second of them is then missing on the page until a third one comes. For a page that people look at, I accept this.

WAL mode had a second lesson for me. To test with real data I needed copies of both databases. `cp studio.db copy.db` succeeds and gives a valid database. What is still in the WAL is missing in it. In the first studio, 16 pictures were missing. `sqlite3 -readonly studio.db ".backup copy.db"` copies the whole state.

## The test that was right

The pages keep up with the studio in this way: the server compares its stamps every 400 ms while somebody looks. If one has changed, it sends a message over a connection that stays open. The page then asks which part is new, and compares with what it knew.

A browser test let a new round appear while the page of a work was open. It passed when I ran it alone. When other tests ran beside it, it failed about once in four runs: the round had not appeared within eight seconds.

A failure of this kind invites a longer limit. But eight seconds is twenty times the interval, so a slow computer was not a good explanation. The round was not late. It never came. The code that handles a message had this in it (shortened):

```ts
const now = await askTheServer();
if (was) { /* compare, and load what is new */ }
was = now;
```

`was` is empty at the first message, so there is nothing to compare with. The code takes the first state that it hears as the known one. But the page has loaded its content some time *before* that:

```mermaid
sequenceDiagram
    participant D as Desk
    participant S as Server
    participant P as Page
    P->>S: load the page and its state (A)
    S-->>P: A
    D->>S: a new round, the state is now B
    P->>S: open the connection for messages
    S-->>P: first message
    P->>S: what is the state?
    S-->>P: B
    Note over P: nothing to compare with,<br/>so B counts as known.<br/>The page still shows A.
```

The gap between loading and listening is short, and longer when the computer is busy. A change that falls into it was lost until something else changed. This was no matter of studios. Comments and files went the same way, and the mistake was as old as this code.

The repair is one line. At the first message, the page takes the state with which it was loaded as the known one:

```ts
was ??= stateThatThePageWasLoadedWith();
```

A new test holds back the connection, writes a round, and then lets the connection go. It produces the gap every time instead of now and then. It failed before the repair and passes since.

During the same hours a second test failed about once in eight runs. In the log both looked alike. Its cause was in the test. After sending a comment, it waited for an element of the class `thread` and then went on. The field in which one writes has the same class, so the test sometimes went on before the comment was saved. I had to find each cause to know which was which. A repetition or a longer limit would have hidden both.

## What I believed, and what the data said

The design was written before the code, and it was wrong in several places. Each of them became visible with real data, in a real browser.

| In the design | What I saw | What it is now |
|---|---|---|
| All rounds of a work in full, one below the other | a work has up to 181 pictures, and up to 70 MB of them | one round in full, the others one line each |
| Smaller copies of the pictures might be needed | a view with 12 rounds is there in half a second, its 13 pictures (4.3 MB) in one second | the original files, also for the small pictures |
| *Last change* is the date of the database file | copies of studios that had been quiet for a day claimed "17 minutes ago" | the newest time in the data |
| The number of a comment stands inside of its frame, in the corner | in a screenshot of a list, it covered a number of that list | the number stands above the frame |

The times are from a browser on the same computer as the server. In a slow network the second row could look different.

The last row is worth a remark. Every frame that I had looked at before had this mistake. I noticed it only in the picture for the README. Its frame is around the entry "1  held" in a list of processors, the comment had the number 1 as well, and the page had put its own "1" over the other one. For the first time I was reading what was in a frame, and not checking whether the frame was there.

One decision has consequences outside of the code. The comments are in a file, `comments.db`, whose format had to change from version 3 to 4. The new program converts a file when it opens it. An older program then refuses to open it. If two copies of Marginalia use the same repository, they have to be replaced together. A test converts a file that the old version has written, and checks that nothing is lost.

## What is not known yet

All of this was tested with copies of the two studios, and with a small one that a test writes while the page is open. No studio has used it at work. In particular, nobody knows yet whether an art director makes good directions out of such comments, or whether the owner will write them. The 274 entries without one from the owner are a warning: forms existed before, and were not used.

Several parts were left out for that reason. The page does not say what became of a comment; today the art director has to write it in the answer. One cannot mark pictures as "more like this". An artist's session cannot be read. These parts are listed in the ticket and should wait for the first real use.

## What should still be true in some years

- **Keep what somebody saw, not only where they pointed.** A position alone becomes wrong when the thing under it changes, and nothing shows it. A hash detects the change, and a small copy still explains the remark. This is worth its space when the original can be replaced. In the studio's gallery, where files are never changed, the hash has nothing to do, and the cutout is still useful for a reader who was not there.
- **Before you watch something, find out what your own looking changes.** Measure it on a small copy: note the state, read, and note it again. "Read only" describes a permission for the data. It is no promise about files and their times.
- **Between loading and listening there is a gap.** Every page that first loads a state and then subscribes to changes has it. Either subscribe first, or compare the first message with what was loaded. A test should hold the subscription back, since waiting for the gap to occur by itself takes luck.

## Try it

The part about SQLite needs nothing from this project:

```bash
sqlite3 a.db "pragma journal_mode=wal; create table t(x); insert into t values(1);"
ls -l --time-style=full-iso a.db*
sqlite3 "file:a.db?mode=ro" "select * from t"
ls -l --time-style=full-iso a.db*
```

Expect one file before the reading and three after it. Repeat the last two commands, and only the time of `a.db-shm` changes (SQLite 3.45.1 on Linux). If another program has the database open for writing, the reader finds both files already there; in my trial it then left all times as they were. So a watcher that includes `-shm` can seem correct as long as the writer runs. I have not tried other systems or file systems.

For the pictures, build Marginalia from the branch `task/studio`, run `marginalia serve` in a repository with a PNG, open the picture in the file list and draw a frame. `marginalia comments pending` prints the same as `wait`, without waiting. It should show the area and the path of the cutout. Then replace the file: the page should say that the picture has changed, and show how it was. When this was written, the branch was only on my computer.

The guide for newcomers, the diary and the script that counts the views are in `ttmp/2026/12/30/MARG-STUDIO--follow-an-art-direction-studio-and-comment-on-its-pictures` of the repository. The code is in `pkg/picture`, `pkg/studio` and `web/src/studio`.
