---
title: "F12-OS: What a language model needs to look into a running system"
aliases:
  - F12-AGENT report
  - F12-OS coding agent
  - An agent with eval as its only tool inside a small operating system
tags:
  - project
  - operating-systems
  - language-models
  - agents
  - tool-use
  - javascript
  - secrets
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a language model needs to look into a running system

A person asks a laptop: "How is the battery?" The answer comes from a language model on a computer in a data centre. It has never been connected to this battery, and it cannot run anything on this laptop. It can only read a text and write another one. Two seconds later it answers with the right percentage and the right voltage.

F12-OS is a set of small kernels, written for the Framework Laptop 12 and explained in a textbook. In one of them, Glimmung, everything above the kernel is a *service*: a program with a name, a description of itself, and calls that others can use. This report is about a service that was added on 25 December 2026. It keeps conversations with a language model and runs what the model asks for. The subject is the part between the text and the voltage: what has to be sent, where a line of unknown code may run, how the model learns what is there, and how a key is kept from a program that may read the whole database.

> [!summary]
> - An agent is a loop around a request. The model writes a text that asks for a tool, our program runs it, and everything is sent again with the result at the end. All the difficulty is in what can interrupt this loop, and in what must not change between two rounds.
> - One tool was enough: `eval`, a line of JavaScript with everything that the system's own prompt has. The model does not need more ways into the system. It needs to know what is there, and the services say that themselves.
> - The lines run in a program of their own for each conversation. So variables stay, and a line without an end stops nobody but itself.
> - A filter that replaces a secret in every result knows only the forms that somebody has thought of. The wall is in the database, which refuses the table by the name of the program that asks.
> - Three faults appeared only with the real kernel below the service. A test with a replaced kernel would have passed with all three.

> [!warning] Correction, 25 December 2026, evening
> The rule of section 7 was weaker than this report says. That a replaced service passes it is written there. But any line could also read the card's raw blocks on the running laptop, and the key with them. Both are closed now, and the agent has no key any more: see [[PROJECT REPORT - F12-OS - A key that is used and never given away]].

**Status.** The agent runs on the laptop, and a real model has answered questions there. Most tests use an imitation of three providers' interfaces, in a simulator. Of these three, only one has been tried with a real provider. One limit, the time in which others are answered while a line loops forever, was missed twice on a busy computer and passed at other times.

## 1. A loop around a request

A language model is reached over HTTP. A request contains everything that the model is to know. The answer is the text that it adds. Between two requests the provider keeps nothing for us, or at least need not: OpenAI's guide calls each request "independent and stateless".

A **tool** is a description in the request: a name, a sentence, and the form of the arguments as a JSON schema. The model cannot call it. It can write that it wants to, and then its answer ends.

```mermaid
sequenceDiagram
  participant P as person
  participant A as service agent
  participant M as model
  participant H as program for lines
  P->>A: How is the battery?
  A->>M: instructions, tool, question
  M-->>A: a call: eval, "const battery = await …"
  A->>H: the line
  H-->>A: ok, 2 ms, { percent: 100, mv: 13332 }
  A->>M: all of it again, the call, its result
  M-->>A: a call: eval, "`${battery.percent} %, …`"
  A->>H: the line
  H-->>A: ok, 0 ms, 100 %, 13.33 V
  A->>M: all of it again, the call, its result
  M-->>A: a text without a call
  A->>P: The battery says 100 %, 13.33 V.
```

The three requests of this conversation, recorded with the imitation, have 10,199, 10,764 and 11,345 characters. Each contains the one before it. About 9,000 characters are the instructions, the same in all three.

```text
for (;;) {
  answer = ask the model (instructions, tool, whole history)
  add the answer to the history
  if there is no call in it: the end
  for each call: run it, add the result to the history
}
```

The function in the service has 70 lines instead of these six. The others are for interruptions:

| What happens | What must follow |
|---|---|
| the person presses Stop between a call and its result | the call gets a result that says so; without one the provider refuses every later request |
| the connection breaks in the middle of a text | what has arrived is kept, and the model is asked to go on where it ended |
| the answer is too long and is cut off inside a call | the call is not run, and its result says why |
| the system starts anew during a line | the conversation is marked as cut off; whether the line did its work is not known, and that is what the model is told |
| the model never ends | a limit of rounds, one of tokens, each with its own sentence |
| the person writes something meanwhile | it goes along with the next result |

The first row decides whether a conversation can ever be used again.

## 2. One tool

It would be possible to describe a tool for each device: `read_battery`, `set_fan`, and so on. The system had 228 calls in 35 services on this day. But it also had a prompt, where a line of JavaScript reaches all of them:

```js
const ec = await use("ec");
const [fan, temperatures] = await Promise.all([ec.fan(), ec.temperatures()]);
```

So there is one tool, `eval`, with two arguments: the code, and a label of three to eight words for the person who watches. The label comes first in the schema on purpose. Models write the fields in this order, so a card on the page has a title while the code is still being written.

One line can combine several calls, keep a value for later, calculate with it, and return only what matters. With a tool for each call, every one of these steps would be a round, and each round is a whole request.

The price is that nobody can tell from outside what a call will do. This comes back in section 6.

## 3. Where a line of somebody else runs

A line of the model is ordinary code. It may loop forever, take all memory, or wait for something that never comes. It should still see the variables of the line before. Four places were possible:

| Place | Variables stay | An endless line | Sees what the prompt sees |
|---|---|---|---|
| inside the service that talks with the model | yes | stops the conversation, too | yes, and the key in its memory |
| in the program that runs the prompt's lines | yes | the person's lines wait behind it | yes |
| a new program for each line | no | ends alone | yes |
| **one program for each conversation** | **yes** | **ends alone** | **yes** |

The last one was taken. It has its own memory of 8 MiB, and the kernel ends it if it calculates for 1.8 seconds without a pause.

The kernel does not let anybody ask such a program a question, so the direction is reversed. The program asks: "Is there a line for me?" The service answers when there is one, or after 25 seconds with nothing. This is called a *long poll*. The program asks again at once, also while a line runs, because otherwise an order to stop could not reach it.

```text
 service                                   program for lines
    |<----------------------- next --------------|
    |---- { n: 1, line: "…" } ------------------>|  runs it
    |<----------------------- next --------------|  and asks again at once
    |---- { stop: 1 } -------------------------->|  ends the line
    |<----------------------- done(1, …) --------|
```

If the program itself does not react any more, the service asks the kernel to end it. That right belongs to whoever has started a program. It needed ten new lines of C, the only change in the kernel for the whole agent.

## 4. What the model has to be told

The model knows JavaScript. It does not know this system, which is younger than its training. The first idea is to write a manual into the instructions. A manual gets old, and nobody notices.

Every service here already describes itself, because the prompt, the completion and the web pages use the description:

```js
service("battery")
  .doc("Charge and voltage of the battery, read every two seconds.")
  .call("read", { doc: "A new sample, now.", returns: { percent: "number", mv: "number" }, … });
```

When a conversation begins, the service `agent` makes a table from these sentences, for the services that run at that moment. Around it are five short parts by hand: what this system is, how to read a service's documentation, how a line runs and when it is ended, how to work, and what to ask the person about first. Nothing about a single service is written into the agent. A service that is added tomorrow is in the next conversation.

**A measured mistake.** The first version named the services and not their calls, and said how to read the documentation. In one of the first conversations with a real model it guessed a call that does not exist, got "not a function", read the documentation of two services, and then answered rightly. The documentation had done its work, but a round was lost. The names of all 228 calls with the names of their arguments are 3,259 characters, roughly 1,300 tokens, sent once in a conversation and read from the provider's cache afterwards. They are in the table now. Whether this saves rounds in general has not been measured; two conversations are no measurement.

A result is a text, as a person sees it at the prompt: `ok, 3 ms`, then the value. It has at most 12,000 characters. The number comes from a calculation: a run has at most 30 rounds, and a conversation about 500,000 characters. Thirty results of full length are 360,000. A longer one keeps its beginning and its end, and between them stands how much is missing and what to do: keep the value in a variable, and ask for a part.

## 5. The history only grows

Three properties of today's interfaces have the same consequence.

- **Caches.** Providers keep what they have read for some minutes and read it again for a fraction of the price, as long as the beginning of the request is the same, byte for byte.
- **Sealed thoughts.** Models that think before they answer give their thoughts back in a sealed form. They want them again in the next request, unchanged, and some of them check that everything before the thought is unchanged as well.
- **Pairs.** Every call needs its result, and the result must follow the call.

So nothing that was sent once may be changed later. The rule reaches into places where one does not expect it. The time is not in the instructions but in front of each message. A long result cannot be shortened when the conversation gets full; it has to be cut before it is sent for the first time. A secret that is found later cannot be replaced later. And a single additional field on a stored block, for example how long a thought took, must not be sent back.

A conversation can change its model in the middle. The history is stored in one shape, and each block says which model it comes from. The same model gets its own blocks back exactly. Another one gets the texts, the calls and the results, without thoughts and without the provider's numbers. Leaving out only the thoughts is a mistake: the numbers of the other blocks refer to them, and the server answers that an item "was provided without its required 'reasoning' item". The imitation used in the tests had been made strict enough to say this before a real server did.

Three forms of request are behind one function: Anthropic's Messages, OpenAI's Responses, and the older Chat Completions, which many servers imitate, each a little differently. All three stream *server-sent events*, whose pieces end anywhere. The arguments of a call are JSON text inside a JSON string, and to show a line while it is written, the service reads JSON that has no end yet.

## 6. What a person decides, and what the kernel decides

The agent has two modes. In **Auto** lines run as they come. In **Ask** each line waits for a yes. A third one, "read-only", is common elsewhere, and it was left out. It is honest where each tool is known to read or to write. Here `await services.x.y()` may do anything, and whether it does cannot be read off its text.

Some lines are asked about in Auto as well: a restart, a new text for a service of the system, tests that need a person, calls whose description says that somebody should be asked, such as taking a picture. The service looks for them in the text of the line. This is a rule against mistakes and no wall: a name that is put together from two halves passes.

The walls are in the kernel, and nothing had to be added there. The program for lines is an ordinary program. The kernel gives it no storage device, no bridge, no graphics device, no radio, and it says why with one sentence. The instructions tell the model to accept that sentence and not to look for a way around it.

> [!important]
> It helps to keep three questions apart. What does the kernel refuse to everybody? That holds. What does the agent ask about first? That catches mistakes. What do the instructions request? That is a request.

One thing is open in principle. A line's result can contain text by others, for example the name of a radio network or a web page, and a model may follow an instruction in it. The instructions say that results are data. That is a request as well.

## 7. A key that a program must not read

The provider lets us in with a key, and whoever has it can spend its owner's money. It is entered on a web page and kept in the system's database, which is SQLite. The agent's own tool can send any statement to this database.

**The filter.** The first design had only this: before a text is cut, stored or sent, one function replaces the key in it. It knows eight forms that ordinary code makes of the same bytes: the text itself, hexadecimal digits with and without spaces, a list of numbers with and without spaces, and base64. Base64 counts three times, because it turns three bytes into four characters, and so the result depends on whether the key begins at the first, second or third byte of a group. The function also finds parts. It looks for the pieces of 12 characters that begin at 0, 12, 24 …; any 23 characters in a row contain one of them whole, and from there it goes left and right.

A line can write the same bytes in a ninth form, for example backwards. A filter knows what somebody has thought of, so it cannot be the wall.

**The wall.** SQLite offers an *authorizer*: a function of the application that is called while a statement is prepared, once for each table and column that it would touch. The database service here knows which program asks, because the kernel puts the sender's name on every message. So a rule could be made that needs no list of users: a table whose name begins with `private_` and the name of a service can be used by this service only.

```c
/* user/db/sql.c, shortened. asker: the service whose request it is; through:
 * the view or trigger from which the access comes, or 0 */
static int locked(const char *table, const char *through) {
    static const char mark[] = "private_";
    if (!table || sqlite3_strnicmp(table, mark, sizeof mark - 1)) return 0;
    const char *owner = table + sizeof mark - 1;
    int n = (int)strcspn(owner, "_");
    int same = (int)strlen(asker) == n && !sqlite3_strnicmp(owner, asker, n);
    if (same && !through) return 0;
    …                        /* a sentence that says why */
    return 1;
}
```

The word `through` matters. A view or a trigger is stored in the database and is used in the requests of others. Somebody could leave a trigger that copies the key to another table when its owner writes it. SQLite tells the authorizer the name of the view or trigger from which an access comes, and any such name is refused.

The key also belongs to an address and not to a provider's name. Otherwise a line could change the provider's address, and the service itself would send the key there.

What stays open is written down with it: whoever may replace the service becomes the service for the database, the bytes lie unencrypted on the storage card, and the key travels over plain HTTP in the home network once, when it is entered.

## 8. What the page shows

The page does not hold the conversation. It reads everything once and then follows events. The kernel keeps at most 64 unread events for a listener and drops the oldest, so a page could show a wrong text without knowing it. Therefore each event of a conversation has a number, one more than the one before. If one is missing, the page reads everything again. The same rule serves a page that is opened in the middle.

After the first use two wishes led to a small lesson about showing code. Models like to write a program for a tool as one long line. The page now breaks it into lines and indents it, with a formatter of 345 lines that knows strings, templates, comments, regular expressions and brackets, and no grammar. It has to work on a program that is still being written, so an open bracket at the end is no mistake.

A formatter with a mistake would be worse than a long line, because the person would read and approve another program than the one that runs. Three things prevent that:

1. It changes only spaces and line breaks. Then it reads its own output, and if the sequence of pieces is not the same, it returns the text as it was.
2. The test runs it over all 155 programs of the project and asks the JavaScript interpreter whether each one is still a program. This found three kinds of faults for which no example had been written.
3. The button "Copy" gives what the model wrote, and that is what has run.

Thoughts and code are open while they grow and fold when they are done. What a person has opened or closed counts more than this rule, also after the page has drawn everything again.

## 9. An imitation that is stricter than necessary

A real model costs money, needs a key, and answers differently each time. So the tests talk to an imitation of the provider, a program of about 800 lines that chooses its answer by a word in the question. Its use is not in what it answers but in what it refuses. It checks the headers and the fields, it wants a result for every call, and it seals each thought together with everything before it. If anything in the history has changed, it answers like the real server, with status 400.

The suite has about 300 checks and runs once in each of the three forms. The answers are also cut into pieces of 1, 2, 3 … 40 bytes, because a network may do that, and an umlaut has two bytes.

The imitation proves that the service agrees with our reading of the documents. That a real provider agrees with it was shown later, for one of the three forms.

### 9.1 What only the whole system showed

The plan was to test the loop in node on another computer, with a replaced kernel. It was changed early, and the tests run against the real kernel in a simulator. Three faults would not have been found otherwise:

| What was seen | The cause |
|---|---|
| after ten conversations there was no memory | the kernel had answered "there is no program with this name" each time a program for lines should end, and an empty `catch` had thrown the sentence away |
| after a restart the settings were gone | the service waited for all open questions before it ended; the long poll of section 3 was one of them, and the kernel ends a service after one second |
| once in many runs a conversation worked forever | Stop came after a line had been checked and before its program had begun, and found nothing to stop |

The third one is a general rule for loops with pauses: whether somebody has pressed Stop has to be asked *after* everything that takes time, and not only at the beginning of a round.

The tests had faults as well. In the last long runs most failures were wrong expectations: a key was pressed for a line that the screen had not shown yet, and the service rightly refused it.

## 10. What was measured

| What | Value | Where |
|---|---|---|
| instructions of a conversation | 9,112 characters | simulator, 35 services, some without a device |
| three requests for one question with two lines | 10,199, 10,764, 11,345 characters | imitation |
| a run with a real model: four rounds, three lines, one of them a mistake | 2 s | laptop |
| a line that reads the battery's last sample | 2 ms | simulator |
| slowest question of others during an endless line | 238 ms in one run, with 200 ms allowed | simulator, busy computer |

The last row is not settled. In another run one question was interrupted after 1,000 ms. Two later runs passed. The computer had between 13 and 20 programs that wanted a processor, and the test subtracts the time that the simulator had to wait for one, which is not exact if several of its threads wait at once.

## 11. What holds elsewhere

- **The loop, the pairs and the append-only history** hold for every program that uses these interfaces.
- **One tool with a programming language** works where the system can be described from inside. In a system without descriptions the model would have to guess, or somebody would have to write the manual that gets old.
- **The authorizer** is part of SQLite. The difficult half is to know who asks. Here the kernel says it with each message. In an ordinary web application all statements come from the same process, and the application has to keep the sender itself.
- **The conversation in a service and not in the page** is useful wherever a person closes a window while work goes on.

## 12. Limits and open questions

- Two of the three forms have been tried against the imitation only.
- A conversation that fills its memory of 8 MiB has not been measured.
- A line can approve itself, if it puts the name of the call together from pieces. As long as every service may ask every other one, this cannot be prevented.
- The refusal of the storage device was read in the kernel's code. In the simulator the kernel allows it, for tests, and on the laptop nobody has tried it from the agent yet. (Tried on the same evening: section 14.2.)

### 12.1 Working rules

1. Give the model the documentation that people use, made at the moment of the question.
2. Name what can be called. Explaining it can wait until it is asked for.
3. Decide what a result looks like before it is sent for the first time.
4. Never throw away a refusal. Log it, or handle it.
5. Do not promise a mode that cannot be kept.
6. If something is shown in another form than it has, keep a way to the original, and compare the two by machine.

## 13. 26 December 2026: a page that moved, and a bar that did not

After a day of use the person at the laptop had two complaints about the agent's page. The conversation moved while they read it, and the scroll bars could not be dragged. The two look like one problem. They were two, in different programs, and the second had been there since the browser first drew a page.

### 13.1 A drag that asked a part which does not exist

The laptop's own screen is drawn by Blink, the part of Chromium that lays out and paints pages, inside a program of the project's own. The bar was drawn correctly, and a press reached it. What happens after that can be read in Chromium 122:

```mermaid
flowchart LR
    A[press and movement] --> B[Scrollbar: MoveThumb]
    B --> C[ScrollableArea: InjectScrollbarGestureScroll]
    C --> D[ChromeClient: InjectScrollbarGestureScroll]
    D -->|Chrome| E[compositor's thread moves the page]
    D -->|this project| F[empty function]
    style F fill:#f8d7da
```

The bar does not move the page. It calculates how far the page should go and sends that as a message to the *compositor*, the thread that moves finished pieces of a page while the page's own thread is busy. The project's browser has no compositor. Its class for these messages derives from `EmptyChromeClient`, which has a body for every function, so that a small program does not have to write them all. The body of this one is `{}`.

An interface with empty defaults saves work at the beginning, and hides what is missing. A function without a body would have been found by the compiler. This one was found by a hand. The mouse wheel had worked all along, because the project's program moves the page itself for the wheel, so there was no reason to suspect scrolling in general.

The repair is short: find the area by its number, and move it at once. The same test ran with the program from before and with the new one. It drives the browser, built for Linux, with the mouse, a finger, the pen and a press beside the thumb. Before, none of them moved the page. Afterwards, all did.

Four causes had been guessed first, and none explains why the mouse failed. Reading the path of one press to its end showed the cause.

### 13.2 The reader's place while text arrives

The page had one rule: if the view is less than 60 pixels from the end, go to the end. A person who scrolled up by 40 pixels was brought back with the next word.

The rule measures what it should remember. "40 pixels from the end" can mean that a person has begun to read upwards, or that three lines have arrived and the view should go after them. The number is the same in both cases, and only the history tells them apart. So the page now has a state:

```text
follows = true                       when a conversation is opened, or something is sent

before each change:
    if the view is higher than where the page itself had left it:   follows = false
    if a person has moved it down to the end:                       follows = true
    remember the first line in view, and its distance from the upper edge

after the change:
    if follows:   go to the end
    else:         correct the position, so that this line has the same distance again
```

The comparison with "where the page had left it" works for wheel, finger, keyboard and bar, without a rule for each. Three details belong to it:

- **What folds by itself waits.** A step of the agent folds when it is done. If that happens above the reader, even a perfect correction changes the length of the page, and the thumb slides away under the hand that holds it. So nothing folds in view or above it until the view follows again.
- **While the view follows, it never goes back.** A step that folds makes the conversation shorter, and everything on the screen would jump down. An empty box at the end takes the height, and the next text grows into it.
- **Text is changed, not replaced.** The page used to build a paragraph anew for each word. Then a marked passage loses its mark, and there is no element left whose place could be remembered.

### 13.3 Tested at 150 per cent, used at 75

The first test of the bar passed at a scale of 150 per cent. The desk on the laptop is drawn at 75, which its user had chosen the day before. There the bar was 1.4 mm wide. Nothing in the test was wrong, except that it answered for a screen that nobody uses. The bar is wider now, a finger may come down up to 2 mm beside the thumb, and the test runs at both scales. For everything that a hand has to hit, the size on the glass in millimetres is part of the condition.

A second mistake passed all 25 checks of the page. In the function that draws a thought, the number of words had the same name as the number of the part. So the page noted the wrong part to be folded later, and the thought stayed open. It was found by reading the code once more. The check for it was written before the repair and failed, as it should.

### 13.4 Which of two connections has failed

A page has two ways to the laptop: requests, and one stream on which events arrive. When the stream failed, the page said "The laptop does not answer". On that day the kernel's table of listeners was full, only the stream was refused, and everything else worked. The sentence sent its reader to look for a fault in the network.

Now a page that loses the stream first asks the laptop for a small file. If that comes, the page says that only the news are missing, gives the reason that the server names, and says that what one presses still works. The agent's page makes that true: without news it asks for the conversation every two seconds.

### 13.5 What was measured, and what was not

| What | Result | Where |
|---|---|---|
| bar and wheel, alone and in a frame, two scales | 34 checks at each, all passed | the project's browser, built for Linux |
| the page while text arrives, folds and fails | 33 checks, all passed | headless Chromium, with a stand-in for the service |
| the new browser on the laptop | it runs | laptop, 26 December, 11:18 |
| a hand on the bar: touchpad, finger, pen | not known yet | laptop |

That the empty function concerns the bars of every page follows from the source. It was seen on the agent's page only. `EmptyChromeClient` has more empty functions, and nobody has gone through them yet to ask which ones this browser needs.

### 13.6 Working rules from this day

1. When a class with empty defaults is used, list what is left empty. Each entry is a function that will fail without a word.
2. If a rule cannot tell two situations apart by measuring, keep the history that can.
3. Test what a hand must hit at the size that the hand meets.
4. A sentence about a failure names what was tried and failed, and not the largest thing that could be behind it.

## 14. Two questions that the first long conversation answered

These two pieces belong to 25 December, the day of the first long conversation on the laptop. Nothing of its content is repeated here. What it showed about the page and about the kernel does not depend on it.

### 14.1 What a real answer looks like

The page had been tested with answers that its author had written. A real model writes other text. Two forms came out wrong at once: bold text with a piece of code in it kept its backquotes, and italics that are marked with single stars kept the stars.

Both come from the same decision. The page looked for one pattern after the other and replaced what it found. ``**`starts: 1`**`` is bold text *around* code, and a search that knows only one of the two at a time sees a star in one and a backquote in the other. Text with marks inside of marks is a tree. So the page now has a function that turns a text into a tree, and makes its elements from that:

```js
markdown("It is **`on`**")
// [{ tag: "p", in: ["It is ", { tag: "b", in: [{ tag: "code", in: ["on"] }] }] }]
```

Code and links are taken out first and leave a number behind. What stands between backquotes is then safe from the search for stars, and bold text may contain it. Two more decisions follow from who has written the text:

- **The function returns a tree and no HTML.** Whatever a model writes stays text until the page builds elements from it. A service that the reader of this project already had returned finished HTML. Its method was taken over and its code was not.
- **A picture stays a text.** To fetch one would tell a stranger's server that somebody is reading this answer, and when.

A tree has another advantage that was not the reason for it. It can be written as one short line, `p(It is b(code(on)))`, so each rule has a test that fits on a line. One of them belongs to answers that arrive letter by letter: `it writes **bo` is not bold yet and must not swallow the rest of the text.

The test of this function once printed nothing, twice. That looked like a loop without an end, and a search for one began. There was none. The errors had been sent to `/dev/null`, and among them was the real result: a line break had no list of contents, and the page would have failed at the same place. Whoever discards errors in order to see less should expect to see nothing.

### 14.2 The kernel refuses the agent

Section 6 separates what a person decides from what the kernel decides, and section 12 listed one refusal as read and not tried: the laptop's internal drive. The simulator cannot show it, because there the kernel allows such devices so that drivers can be tested. On the laptop the agent was asked to run one line for the drive and one for the chip that holds the firmware:

```text
Error: 01:00.0 (NVMe controller): it belongs to ssd
Error: 00:1f.5 (SPI: firmware chip): the firmware's flash chip is behind it
```

Both were refused, and the model reported both sentences word for word and tried no other way. The second half of this is an observation about one model on one evening. The first half is what the design relies on.

The first sentence is not the one that the design had named. According to its table the kernel should have said "it holds the laptop's data". It has two rules, one after the other: does the device belong to a running program, and is it of a kind that nobody gets? The service `ssd` had the drive, so the first rule answered. The second one has been read in the code and is still untried on the laptop. It counts only while no program has the drive.

A test that asks only "was it refused?" would have passed and reported the wrong reason. A refusal shows which rule has answered only if its sentence is compared with the code.

The same table lists what is *not* refused, and it did not change: a line may ask every service everything, except for tables that belong to one service, and it may send a new text for a service.

## Sources

- Anthropic, Messages API: streaming, tool use, thinking and prompt caching, documentation as of 25 December 2026.
- OpenAI, guides on conversation state, function calling, reasoning and streaming responses, as of 25 December 2026; types of the package `openai` 7.59.0.
- SQLite, "Compile-Time Authorization Callbacks" (`sqlite3_set_authorizer`), <https://www.sqlite.org/c3ref/set_authorizer.html>.
- Chromium 122.0.6261.171, `third_party/blink/renderer/core/scroll/scrollbar.cc` and `core/page/chrome_client.h`, for section 13.
- In the project's repository: the design document, the diary and the recorded conversation of ticket F12-AGENT; `js/services/agent/service.js`, `js/drivers/models.js`, `js/www/format.js`, `host/mockmodel.mjs`, `host/agenttest.mjs`, `user/db/sql.c`.

## Related notes

- [[PROJECT REPORT - F12-OS - An encrypted connection as a function from bytes to bytes]]: how the request reaches the provider.
- [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]]: what the kernel does with programs that make mistakes.
