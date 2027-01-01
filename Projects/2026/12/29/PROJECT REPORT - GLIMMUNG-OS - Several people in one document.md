---
title: "GLIMMUNG-OS - Pointers, selections and names in the reader"
aliases: ["Several people in one document", "Glimmung OS reader with several people", "Pointers and selections in the reader", "Places in a text as line and characters"]
tags: [project, glimmung, reader, collaboration, browser, server-sent-events]
type: project
status: active
created: 2026-12-29
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2026-12-29T13:04-05:00
commit: 9855562
code: https://github.com/go-go-golems/glimmung-os/tree/9855562
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: 189c8e61-d743-48c1-877b-9b5b971052c9
---

# Pointers, selections and names in the reader

Two people read the same text on two computers and talk about it. One says: "this sentence here". The other one needs to see which.

The text belongs to Glimmung OS, a small operating system that we write together with its explanation. The explanation is read in a program of our own, the *reader*: a server in Python on one computer, and a page in the browser. The page shows the lessons and the source code, and one can write a comment beside each paragraph. An LLM that works on the project gets these comments, answers them and corrects the text.

Until today the reader did not know who somebody was. Now each person has a name and a colour, and one sees where the others point and what they have selected.

> [!summary]
> - A place in the text is sent as a line of the file and a number of characters, because the two windows differ in width.
> - A cookie tells people apart. It proves nothing, and that is enough for a home network.
> - The tests passed while the field for the name accepted no key. They had filled it without typing.
> - A comment can be for people only. We learned that we need this on the day on which the design had said the opposite.

![Bob has selected a few words in a narrow window. This is what Ann sees in a wide one.](_assets/glimmung-reader-two-people.png)

*Ann's window, 1300 pixels wide. Bob selected "owners write into the same page" in a window of 700 pixels, where these words stand in another line of the screen. The thin line with the name is Bob's pointer. The circles at the top right are Bob and, with a dotted edge, Ann. Picture from the automatic test.*

## Places in a text

The simplest message would be "Bob's pointer is at 540, 263", in pixels. In Bob's window that is the word "owners". In Ann's window, the lines break elsewhere, a comment may be open above, and a section may be folded. The same two numbers lead to another word or to none.

So a place has to be something that both windows have in common. Both show the same file. The reader turns each paragraph of the file into an element of the page, and it notes at the element with which line of the file the paragraph begins. The page needed this before, to know where a comment belongs. Headings, list items and tables have it, too, and in source code each line is its own element. A place is therefore this line, and the number of characters from the beginning of the paragraph. These are the characters that one sees, without the signs of the file's format: a word in bold has no asterisks here.

This is what the server sends to Ann, recorded from a run:

```text
event: people
data: [{"id": "bdb339768bc5", "name": "Bob", "colour": 3, "window": "0badcafe",
        "path": "handbook/02-physical-memory.md", "at": "",
        "point": [3, 212], "from": [3, 212], "to": [3, 240]}]
```

`point` is the pointer: the paragraph that begins in line 3, after 212 characters. `from` and `to` are the ends of the selection. `at` says which state of the project somebody reads: the reader can also show the files as they were at the end of an earlier lesson. It is empty here, because Bob reads the present text. `window` is a random number, since one person can have two windows open.

The way there has three steps:

1. In Bob's window, the browser is asked which character lies under the pointer (`caretPositionFromPoint`). It answers with a piece of text and a position in it. A paragraph with a link or a word in bold consists of several such pieces, so the page adds up the lengths of the pieces before it.
2. The page sends the place to the server, at most every 80 milliseconds. The server passes it on.
3. Ann's page walks through the pieces of the same paragraph and counts 212 characters down. It asks the browser where this character is on *this* screen, and puts the thin line there.

The page adds buttons of its own to the text, for example a `+` for a new comment and an arrow that folds a section. Their characters are not counted, since they are not in the file.

A place can be wrong if somebody changes the file after Bob's page has sent it and before Ann's page shows it. Then the line may belong to another paragraph for a moment, until both pages have loaded the new text. We accept this.

For the selection, the page does not touch the text at all. Browsers can paint a list of ranges in a colour that a style sheet names (the *CSS Custom Highlight API*). The usual way before was to put an element around the words. That would have cut links and paragraphs into pieces, and it could have disturbed Ann's own selection.

## The way through the server

A page in the browser can ask a server at any time, but a server cannot call a page. The reader already had a way around this. Each page keeps one request open that never ends, and the server writes a line into it when something is new (*server-sent events*). To find out, the server looked at the disk every 0.4 seconds.

For a changed file, 0.4 seconds are good. For a pointer, they are not: it would jump two or three times a second. Looking at the disk 12 times a second for each page would be wasteful.

So each of these open requests now waits for one of two things: that somebody has moved, or that 0.4 seconds are over. Only the second one leads to the disk. The places are in the memory of the server and nowhere else. After 15 seconds without a message, a window is forgotten.

We measured the time from the moment one program sends a place until another one has it, on one computer, with 40 places in each of two runs. Half of them took less than 3 milliseconds, and the slowest one 16. This excludes the network between two devices, and the 80 milliseconds for which the page collects movements.

The first measurement had said something else: one event of 1.2 seconds in each run. It came about four seconds after the start. The test starts a new server each time, and a new server first reads all of the source code to build its index of names. When we waited 12 seconds before measuring, the slow event was gone. So it happens after a restart of the server, and not while reading.

## Names without passwords

Before, everybody in the home network could change everybody's comment, and saw the private notes of the person whose computer it is. With one reader this did not matter.

At the first visit, the server gives the browser a *cookie*: a random number that the browser sends along with each request from then on. Whoever has the number is that person. The others see only a short number that is calculated from it and does not lead back. With this, the server can follow simple rules:

| What | Who |
|---|---|
| read comments, reply, mark as resolved | everybody |
| change or take back a comment, until the LLM has answered it | its author |
| see a note to oneself | its author |

This is no protection against somebody who wants to do harm. A name can be chosen freely, and the connection is not encrypted, so somebody who listens to the network can copy the cookie. It prevents mistakes among people who trust each other. Only the names "LLM" and "You" are refused, because the page uses them itself.

Comments and notes from before have no author. Everybody can still change such a comment, as long as it has no answer. An old note is shown only in a browser on the computer where the server runs, because until today its owner was the only one who wrote there.

## What went wrong

**The field for the name accepted no key.** Manuel opened the window with the name, typed, and nothing appeared. This was the code:

```js
m.onkeydown = e => e.key === 'Escape' && off();
```

It should close the window at the Escape key. For each other key, the expression gives `false`. And if a function that is assigned in this way gives back `false`, the browser takes it as "do not do what this key would do". So the letters were forbidden. With braces around the body, the function gives back nothing, and the keys work.

There was a test for this window, and it had passed. It used a command that sets the content of a field directly, without a key. It had tested that a name is saved, and not that one can write it. Now it types.

**Seven of the eight colours were invisible.** The buttons for the colours are in a small menu, and a rule for all menus removes the edge and the background of buttons. Only the chosen colour had a stronger rule. The test did not look at this, and I had looked at a picture without the open menu. The test now opens the menu and measures all eight.

**The page stopped working for a few minutes.** The browser said: "disallowed mimetype for people.js: application/json". The server reads the page's program from the disk at each request, so changes are visible at once. But the list of files that it may give out is in the server's own program, which is read only at the start. The changed page asked for a new file, and the old server refused with an error message in the format JSON. A restart was enough. Somebody was reading at that moment, though, and a test on another port did not show it.

**The cookie was too strict.** A cookie has a setting for requests that come from other sites. The design said `Strict`: never send it then. Another model, DeepSeek, read the design and objected. When somebody clicks a link to the reader in a chat, this first request comes from another site and has no cookie. For our server, a visitor without a cookie is new. It would have sent a new one, which replaces the old one, and the person would have lost their name and the right to change their own comments. The setting is now `Lax`, which sends the cookie when a link is followed. A test clicks on such a link.

`Strict` is the usual careful advice, and it is right where a missing cookie only means "please log in again". Here a missing cookie creates a new person.

## Comments among people

The design said: every comment waits for an answer from the LLM. Manuel used the new version and wrote in a comment:

> we should have an option for only human comments, where you don't need to react until mentioned.

The sentence in the design came from a time with one reader. When there is only one person, each comment is for the LLM. With two, they also talk to each other, and each of their messages would have started the LLM.

Now there is a checkbox at each message, "Ask LLM". It is ticked at first. Without it, nobody waits for an answer. A reply begins with the choice of the message before it, so a conversation among people goes on without further clicks. Writing `@llm` asks in any case.

![A comment that was not for the LLM, and a reply that asks it after all](_assets/glimmung-reader-ask-llm.png)

*Bob's window. The comment says "LLM is not asked". In the reply, `@llm` has ticked the box, and it cannot be removed while the word is there.*

One rule had to change for this. A comment used to wait if its *last* message was from a person. Now suppose Ann asks the LLM something, and Bob adds "good question" only for Ann. By the old rule with a checkbox, the last message asks nobody, and Ann's question would be forgotten. So the reader looks at all messages since the last answer of the LLM: if one of them asks, the comment waits.

The other way was a separate kind of comment for people. Then a conversation could not turn into a question to the LLM, and that is what a mention is for.

## Changing the only copy

All comments are in one file, an SQLite database. It is not in version control, since it contains private notes, and there is no other copy. Both the names and the checkbox needed a new column in it, on a day when it was in use.

The server therefore copies the file before it changes it. Two programs use it, the server and the one with which the LLM answers, and both could find the old format at the same moment. So the first one locks the file, looks again at its version, makes the copy, changes the format and releases it. The second one then finds the work done. A test opens an old file from six threads at once.

We counted before and after. For the second change, both files had 25 comments with 70 messages.

These copies are no backup. They are on the same disk, and they are made only when the format changes.

## State and next steps

It works and is switched on. The test with two people opens two separate browsers of different widths, and compares the place of the pointer and the selected words. All 212 checks in the browser pass, these included (`reader/check.sh`).

What has not been tried: two people on two real devices at the same time, a phone, and a browser other than Chromium in the test. The server sends each page the full list of people at each movement. For a handful of people that is little. The server accepts at most 64 windows. We have not tried so many, and I expect that it would then be better to send only what changed. Nobody needs this at present.

To try it, open the reader in a normal and in a private window. The private window has no cookie, so it is a second person. Give both a name with the circle at the top right, open the same lesson, and select a sentence in one of them. The other one should show it in your colour within a moment. If you then make one window narrow, the selection stays on the same words.

What we would do again: begin with the place in the text and not with the drawing, because everything else follows from it. What we would do differently: let the test use the keyboard and the mouse as a person does, and ask of each rule in the design whether it was made for one person.

The design, the diary with all errors, and DeepSeek's review are in the project's ticket `GLIM-READER-PEOPLE`.
