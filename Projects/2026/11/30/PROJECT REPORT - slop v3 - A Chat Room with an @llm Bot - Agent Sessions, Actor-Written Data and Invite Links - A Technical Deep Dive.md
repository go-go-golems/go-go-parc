---
title: "PROJECT REPORT - slop v3 - A Chat Room with an @llm Bot - Agent Sessions, Actor-Written Data and Invite Links - A Technical Deep Dive"
aliases:
  - slop chat app
  - SLOP3-030 chat
  - slop @llm chat room
status: active
type: article
created: 2026-11-30
repo: /home/manuel/code/wesen/slop-computer
branch: task/slop3-030-chat-app
pr: https://github.com/go-go-golems/slop-computer/pull/63
ticket: /home/manuel/code/wesen/slop-computer/ttmp/2026/11/30/SLOP3-030--chat-room-app-multi-participant-chat-with-an-llm-agent-bot-names-invite-links
tags:
  - article
  - project-report
  - slop
  - javascript
  - llm
  - access-control
---

# slop v3: a chat room with an @llm bot

The request was one sentence: "create a simple multi-participant chat with a llm chat bot you can address with @llm, use the 'agent' framework. allow the people joining to set their name." Access was to come from an invite link that an administrator makes and that stops admitting people after five uses. The result is `apps/chat`, about 950 lines of JavaScript, HTML and CSS with tests, running on slop's staging server with a real model.

The app is small, but it touches most of slop's app model at once: a page in a sandbox, a document database with read and write rules, live subscriptions, an actor that runs server-side, the `agent` capability with its per-person sessions and budgets, guests who have an id but no name, and invites with a use limit. Several of those pieces did not fit the obvious design, and the places where they did not are the most useful part of this report. Chapters 1 to 3 describe the parts of slop the app is built from. Chapters 4 to 6 describe the design and why it differs from the first plan. Chapters 7 to 9 cover the threat model, the tests and the deployment, and chapter 10 lists what the build exposed about the platform.

> [!summary]
> - Messages and names live in the store's database and reach every participant through live subscriptions. Every write goes through three actor actions, because slop's rule language cannot express "anyone may create a message, each person may edit only their own".
> - An `agent` session belongs to one person in one store, so a shared bot cannot be a server-side participant. The bot runs in the page of the person who wrote `@llm`, receives the room's recent transcript as context, and streams its answer into a reply document that only that person may fill. That person's model budget pays.
> - The invite use limit counts people, not visits. A guest is a cookie. Once all uses are taken, the link also refuses the people it admitted, because the redeem query checks the count before it checks for an existing grant.
> - Tested with 15 node tests, a Go host test on the fake model engine, a two-browser end-to-end run, and a run on staging with a real model (an answer in about 6 seconds).

---

## 1. The parts of slop an app is made of

A slop **app** is a directory pushed to the server: a manifest (`app.json`), a page (`index.html` and its scripts), and optionally an **actor** (server-side JavaScript in goja). An app's code lives in one store; each **store** created from it (`slop store new lobby --app chat`) is an instance with its own data. A **mount** puts a store's page at an address on the live host (`/lobby` on `apps.slop.yolo.scapegoat.dev`).

The page does not run on that address directly. It runs in an iframe on a per-store sandbox origin (`*.sbx.slop.yolo.scapegoat.dev`) and reaches the platform only through **capabilities** it declares in the manifest and asks for at runtime with `claude.use(name)`. The chat declares three:

```json
{
  "title": "Chat",
  "type": "chat",
  "page": "index.html",
  "actor": "actor.js",
  "capabilities": {
    "db": { "rules": [
      { "path": "room",     "read": "view", "write": "admin" },
      { "path": "people",   "read": "view", "write": "self" },
      { "path": "messages", "read": "view", "write": "self" }
    ] },
    "user": {},
    "agent": {}
  }
}
```

- **`db`** is the store's document database: JSON documents at paths like `messages/0mx4159ba-nnudw1`, with queries and live `onSnapshot` subscriptions. Each rule names a path prefix and the level a viewer needs to read or write it. `write: "self"` means no viewer may write there; only the store's own actor may.
- **`user`** gives `me()`: the viewer's id, audience (`guest`, `member`, `admin`), level on the store, and LLM access.
- **`agent`** gives model conversations held on the server (Chapter 3).

**Levels** are per store: `view`, `interact`, `admin`, `owner`. A viewer's level comes from **grants**. An **actor action** declares the level it requires (`requires: 'interact'`) and receives `ctx.visitor`, the caller as the server authenticated it.

## 2. Who can get in: invites and guests

The room is meant to be reachable only through a link. An administrator makes one:

```bash
slop invite new lobby --level interact --uses 5 --hours 168 --url https://apps.slop.yolo.scapegoat.dev/lobby
```

The output contains a secret, shown once, and the URL with `?k=<secret>` appended. Opening it as someone who is not signed in creates a **guest**: an id of the form `vis_…`, kept in a cookie, with a grant of `interact` on the store issued by the invite's maker. `--uses 5` bounds how many people the link admits; `--hours` bounds its life; `slop invite rm` revokes it and the grants it gave.

Two consequences follow from a guest being a cookie. A person who opens the link in another browser or a private window is a new guest and takes another use. And a guest has an id but no name: `me()` returns an empty name for guests unless the app asks for profile scopes, which guests do not have. The chat therefore keeps its own names (Chapter 4).

## 3. The agent capability and who pays

`agent` gives a page a **session**: a conversation stored on the server with its own history and tool loop. The page sends one message at a time; the server runs the model rounds and streams the answer back.

```js
const agent = await claude.use('agent');          // null if not declared or not allowed
const session = await agent.open('chat:room:default', { system: SYSTEM, title: 'Chat room' });
const r = await session.send(prompt, { context, onText: ({ text }) => show(text) });
```

Three properties of `agent` decide the chat's design:

- **A session belongs to one person in one store.** Nobody else can list, read or send to it. There is no session that belongs to the room.
- **The person whose page sends pays.** Every model round is held on the sender's monthly budget before the provider is called.
- **Two switches must both be on.** The app's policy cell `sample` must be on for the viewer's audience (`slop policy set chat sample @guest on`), and the viewer must have LLM access in the `llm` table with budget left (`slop llm set @guest on --budget 50000`). `claude.use('agent')` resolves `null` when the first is off; `agent.limits()` reports the second.

## 4. The data, and why every write goes through the actor

### 4.1 The layout

| Path | Written by | Content |
| --- | --- | --- |
| `room/meta` | an administrator (CLI) | `{title}` |
| `people/<visitor id>` | actor `setName` | `{name, key, since, at}`; `key` is the lower-cased name for uniqueness |
| `messages/<time-ordered id>` | actor `post`, `botUpdate` | `{kind: 'person' \| 'llm', author, name, text, at}`; a bot reply adds `askedBy`, `replyTo`, `status`, `updatedAt` |

Message ids are the time in base 36, padded to nine characters, a dash, and six random characters (`0mx4159ba-nnudw1`), so ordering by id is ordering by time. The page subscribes to `people`, to the newest 200 `messages`, and to `room/meta`; every change anyone makes reaches every open page through those subscriptions.

### 4.2 The plan that did not work

The first design let the page write directly under rules: anyone with `interact` may create a message, and each person may change only their own. slop's rules have a placeholder for "the viewer's own id", `{self}`, but the help page states its limit:

> `{self}` as the last segment matches the viewer's own id (`usr_…`, or `vis_…` for a guest): `votes/{self}` is `votes/<my id>`. It may only be the last segment.

`people/{self}` is expressible: one document per person, keyed by their id. "Messages a person wrote" is not, because a message's path is its own id, not its author's, and a rule cannot look inside a document to compare `author` with the viewer. With a plain `messages` rule at `interact`, any participant could edit or delete anyone's message from the browser console.

The builder therefore made both collections `write: "self"`, which no viewer may write, and moved every write into the actor. This is the pattern the database help page recommends for data whose integrity depends on who wrote it, and the one the example guestbook uses.

### 4.3 The three actions

```js
// apps/chat/actor.js (abridged)
setName:   { requires: 'interact', run(ctx, a) {
  const id = needId(ctx);                         // ctx.visitor.id: usr_… or vis_…
  const n = C.cleanName(a.name);                  // 1–32 chars, one line; llm, bot, system, admin refused
  const taken = db.collection('people').where('key', '==', n.key).limit(2).get()
                  .docs.some(d => d.id !== id);
  if (taken) ctx.fail('conflict', '"' + n.name + '" is taken: pick another name');
  db.doc('people/' + id).set({ name: n.name, key: n.key, since: old?.since || ctx.now, at: ctx.now });
}},
post:      { requires: 'interact', run(ctx, a) {
  // needs a name; text 1–2,000 chars; at most 30 messages a minute per person
  db.doc('messages/' + mid).set({ kind: 'person', author: id, name: me.name, text, at: ctx.now });
  if (wantBot) db.doc('messages/' + bot).set({ kind: 'llm', author: id, askedBy: id, replyTo: mid,
                                                text: '', status: 'pending', at: ctx.now + 1 });
  return { id: mid, bot };
}},
botUpdate: { requires: 'interact', run(ctx, a) {
  if (m.kind !== 'llm' || m.askedBy !== id) ctx.fail('permission_denied', 'only the person who asked fills in this reply');
  if (m.status === 'done' || m.status === 'failed') ctx.fail('conflict', 'this reply is finished');
  db.doc('messages/' + mid).update({ status, text, updatedAt: ctx.now });
}},
```

The author of every document is `ctx.visitor.id`, which the server sets from the authenticated caller; the page cannot name another author. `post` creates the person's message and, when the message mentions `@llm` and the page says it will ask the bot, an empty bot reply in the same commit. Creating the reply on the server matters: everyone sees "thinking…" at once, and the reply's `askedBy` is fixed before the asker's page writes a single character into it. `post` also refuses a second question from the same person while one of their replies is still in flight.

The validation that both sides need (name and text cleaning, `@llm` detection, ids, limits) is in `chat.js`, a module the page loads as a script, the actor loads with `require`, and the node tests import. The rules are stated once.

## 5. How the bot answers

```mermaid
sequenceDiagram
  participant B as Bea's page
  participant A as chat actor (server)
  participant S as Bea's agent session (server)
  participant C as Cy's page
  B->>A: post {text: "@llm hello", bot: true}
  A->>A: write message + bot reply {status: pending, askedBy: Bea}
  A-->>C: live update: Bea's message, "llm thinking…"
  A-->>B: {id, bot}
  B->>S: send("Bea: @llm hello", {context: room transcript})
  loop every 400 ms while streaming
    S-->>B: onText(text so far)
    B->>A: botUpdate {id: bot, status: streaming, text}
    A-->>C: live update: the reply's text
  end
  S-->>B: {text}
  B->>A: botUpdate {status: done, text}
  A-->>C: live update: final reply
```

The page side is a single function:

```js
// apps/chat/app.js, ask() (abridged)
const stream = C.throttle(t => update({ id: botId, status: 'streaming', text: t }), 400);
session = session || await agent.open('chat:room:default', { title: 'Chat room', system: C.SYSTEM });
const context = C.buildContext(s.messages, s.names, { skip: [msgId, botId] });
const r = await session.send(C.promptFor(s.myName, text), { context, onText: ({ text }) => stream.push(text) });
stream.cancel();
await update({ id: botId, status: 'done', text: r.text, truncated: !!r.truncated });
```

Four details make it correct rather than merely working:

- **The bot sees the room through `context`, not through its session history.** The session belongs to the asker and holds only that person's earlier questions. Each `send` carries the last 50 messages of the room (at most 32 KiB), oldest first, one line per message with the author's current name. The prompt starts with the asker's name (`"Bea: @llm hello"`), and the system prompt says the model is "llm", a participant who answers the person who addressed it.
- **Updates are serialised.** `update()` chains each `botUpdate` call onto the previous one. Without the chain, a slow streaming update could reach the server after the final `done` write and overwrite the finished text; with it, the server also refuses any update after `done` with `conflict`, which the page ignores.
- **A reply whose asker leaves does not stay "thinking…" forever.** The page renders a reply that is not finished and has not been updated for 90 seconds as "interrupted (the asker left the page)", and re-renders every 15 seconds so this happens without any write.
- **Without model access the chat still works.** If `claude.use('agent')` is `null` or `limits()` says the person may not spend, the message is posted without asking the bot, with a notice that says why, for example "your LLM budget for this month is used up" or "the bot is not available to you here (the app's LLM policy is off for your audience, or you are not admitted)".

The cost of this design is stated in Chapter 7: the server cannot tell the model's words from the asker's.

## 6. Names

A participant chooses a name on the first visit, in a dialog ("What should people call you? Everyone in this room sees this name next to your messages. You can change it later."), and can change it with the chip in the header. Names are unique in the room ignoring case and spacing, and `llm`, `bot`, `system` and `admin` are reserved so nobody can pass for the bot. Messages store the name at the time of writing, but the page shows each author's current name from `people`, so a rename is visible on old messages too: in the end-to-end run, Cy renamed herself Cyrus and her earlier message changed in Bea's view.

## 7. Threat model

What a participant cannot do, because the actor takes the author from `ctx.visitor.id` and checks `askedBy`:

- edit or delete another person's message;
- post under another person's id or change another person's name;
- write into a bot reply someone else asked for;
- take a reserved name or a name already in use.

What a participant can still do:

- **Write any text into a bot reply they asked for.** The model runs in their page; the server receives text and cannot verify it came from the model. Every bot reply shows "asked by <name>", so a forged reply is attributed to its author.
- **Leave a reply unfilled.** It shows "thinking…", then "interrupted" after 90 seconds.
- **Post 30 messages a minute and rename freely.**
- **Fill the store.** Nothing prunes old messages; a store holds at most 25,000 documents.

Model spending is bounded per person by the `llm` table. Setting `@guest` on with a budget applies to every guest on the server, but only in apps whose `sample` policy cell is on for `@guest`; on staging that is only `chat`.

## 8. Tests

| Test | What it checks |
| --- | --- |
| `apps/chat/test/chat.test.js` (15, node) | `chat.js` rules; `createRoom()` driven with fake `db`, `slop`, `agent` and clock: posting, names, the bot path with streaming, serialised updates, the unavailable-bot notice, the "interrupted" rendering |
| `pkg/host/chat_test.go` `TestChatApp` | on a real server with the fake model engine: the invite use limit, names, that pages cannot write `messages` or `people` directly, that only the asker fills a reply, and a guest's agent session |
| end-to-end (`scripts/01-local-e2e`) | `slop serve --local --llm fake`, a `--uses 2` invite, two Playwright browser contexts |

`createRoom()` contains all of the page's logic and no DOM code, which is what makes the node tests possible; the DOM layer only renders its state.

The end-to-end run passed the first time. Bea's `@llm hello` showed "thinking…" in Cy's view 21 ms after sending, and the fake engine's answer (`echo: Bea: @llm hello`) appeared in both views at 137 ms. Cy's attempt to take the name "bea" was refused (`"bea" is taken`). A third browser opening the link got "This link has expired, was used up or was revoked.", and `slop invite ls` showed it used twice. The fake engine answers in one piece, so streaming on screen was first seen on staging.

## 9. Deployment

On slop.yolo (staging), with an administrator's CLI:

```bash
slop store new chat && slop push apps/chat --store chat
slop store new lobby --app chat --type chat
slop mount set apps.slop.yolo.scapegoat.dev /lobby lobby
slop policy set chat sample @guest on
slop llm set @guest on --budget 50000
slop docs set lobby room/meta --data '{"title":"Lobby"}'
slop invite new lobby --level interact --uses 5 --hours 168 --url https://apps.slop.yolo.scapegoat.dev/lobby
```

Before the five-use link was made, a separate one-use invite tested the path with the real model: a fresh browser opened it, set the name "Claude test", and asked "@llm in one short sentence: what is 17 times 23?". The reply, "17 times 23 is 391.", arrived in about 6 seconds, marked "asked by Claude test (you)". That invite was then revoked.

## 10. What the build exposed about the platform

**The rule language cannot express ownership of documents in a shared collection.** `{self}` only matches a path's last segment. Any app with shared content that people edit (comments, messages, posts) must route writes through an actor. That is workable, and the database help page documents the error and its fix (`writing … needs self`: "Call the app's action"), but a builder meets it only after designing the data for page writes.

**Actor-only data has no administrator override.** Cleaning up the test exchange on staging failed: `slop docs rm lobby messages/0mx4159ba-nnudw1` answered `rule messages/0mx4159ba-nnudw1: write needs self`, for an administrator too. An app that uses `write: "self"` must provide its own moderation actions; the chat has none yet.

**A shared bot has to run in someone's page.** Because sessions are per person, a room-level bot that the server runs on its own, with its own history and budget (the store as payer, as alarms and reactors already are for `sample`), does not exist. It would remove the forged-reply weakness and the "interrupted" state.

**A used-up invite refuses the people it admitted.** The redeem query selects only invites with `used < max_uses`:

```sql
SELECT id, level, issuer FROM invites WHERE secret_hash = ? AND store = ? AND revoked_at IS NULL
  AND (expires_at IS NULL OR expires_at > ?) AND (max_uses IS NULL OR used < max_uses)
```

The check for "this visitor already has this grant" comes after, so reopening the link after the last use answers `invite_invalid` even for someone it let in. They still get in through their existing grant ("Try without it"). The help page says that reopening "uses nothing", which is true only while uses remain.

**App testing has no harness.** Node tests for app code are not run by `go test` or CI, there is no Playwright setup in the repository, and every ticket that logs a CLI into a local server copies the same device-flow script.

These items, the builder's friction log and an analysis of its transcript are the input to SLOP3-031, which turns them into a playbook for building slop apps and a ranked list of improvements.

## Where things are

- Repository: /home/manuel/code/wesen/slop-computer, branch `task/slop3-030-chat-app`, PR #63 (commits `4184da2` app and tests, `4e47048` help and README).
- App: `apps/chat/` (`app.json`, `actor.js` 89 lines, `chat.js` 198, `app.js` 316, `index.html`, `style.css`, `test/chat.test.js` 230); help page `pkg/doc/applications/03-chat.md` (`slop help chat`); host test `pkg/host/chat_test.go`.
- Ticket: /home/manuel/code/wesen/slop-computer/ttmp/2026/11/30/SLOP3-030--chat-room-app-multi-participant-chat-with-an-llm-agent-bot-names-invite-links (diary with friction log; `scripts/01-local-e2e` with screenshots; `scripts/02-staging`).
- Follow-up study: SLOP3-031, /home/manuel/code/wesen/slop-computer/ttmp/2026/11/30/SLOP3-031--building-slop-apps-a-playbook-and-platform-improvements-from-the-chat-app-build.
- Live: https://apps.slop.yolo.scapegoat.dev/lobby (needs an invite or a grant).

## Related notes

- [[PROJECT REPORT - slop v3 - eval in Worker Processes - Hard Limits, No Credentials and Slots for Untrusted JavaScript - A Technical Deep Dive]]
- [[PROJECT REPORT - slop v3 - One Principal - Grants, Delegates and an API Where Widening Cannot Be Written - A Technical Deep Dive]]

## Report log

- 2026-11-30: written after the app went live on staging (PR #63 open).
