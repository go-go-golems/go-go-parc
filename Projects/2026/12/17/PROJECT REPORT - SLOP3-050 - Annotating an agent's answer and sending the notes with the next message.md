---
title: "Annotating an agent's answer and sending the notes with the next message"
aliases:
  - "SLOP3-050 report"
  - "Relay chat comments"
  - "Comments an agent reads once"
type: project-report
created: 2026-12-17
date: 2026-12-17
project: relay
repo: /home/manuel/code/wesen/slop-worktrees/slop3-050
branch: task/slop3-050-relay-comments
tickets: [SLOP3-050]
revisions:
  base: "9cb015f5"
  code: "6c86e38a"
  docs: "1a652532"
tags: [project, slop, relay, agents, annotations, sharing]
status: active
---

# Annotating an agent's answer and sending the notes with the next message

An agent replies with eight paragraphs. The person reading it disagrees with a phrase in the second paragraph, wants a number in the fifth made precise, and has a question about a table near the end. Typing all of that into the next prompt means copying the phrases by hand, saying which paragraph each came from, and remembering what was already said. This report describes a feature of Relay, slop's agent workbench, that removes that work. The person selects a phrase, writes a comment, and keeps reading. When they send their next message, every comment written since the previous message is sent with it, and each comment is recorded as sent so that it is not sent again.

Three technical problems sit underneath that description. A comment must identify a piece of rendered text in a way that survives the message being redrawn. The page must deliver each comment to the model exactly once, and it must know whether the model actually received it. And because the user asked for collaboration, people other than the owner must be able to add comments to a conversation the owner shared with them, even though Relay stores each person's workspace privately. The sections below take these problems in that order, following one small example from the selection in the browser to the text the model receives.

> [!summary]
> - A comment is anchored by a **text quote selector**: the quoted words, up to 32 characters of context on each side, and the offset where they were found. The page finds the words again after every redraw, and the context chooses between repeated phrases.
> - Comments reach the model through the **context** of a message, which Relay builds anew for every message. A comment is marked sent when the server accepts a message whose context contained it, so "once" is a property of a single accepted message.
> - The owner's comments live in their private workspace. Comments by people invited to a share are records of Relay's actor, written through new actions that check the share's access rules, and copied into the owner's workspace before each message.
> - `run_js`, the agent's sandboxed JavaScript tool, can query every comment through `env.comments.list()` and `env.comments.get()`.

The work is ticket SLOP3-050, implemented on the branch `task/slop3-050-relay-comments` in commits `2ab43b3d`, `9b19a086` and `6c86e38a` on top of `9cb015f5`. At the time of writing the branch is local: it has been verified on a test server with a scripted model and has not been merged or deployed. Relay itself was built in SLOP3-046, its interactive exports in SLOP3-047, sharing by link in SLOP3-048, and relay-share, a separate view-only app for opening shares, in SLOP3-049. This report explains each of those only as far as the comments depend on it.

## 1. What Relay sends with a message

Relay is a slop app whose page talks to a model through the `agent` capability, `claude.use('agent')`. The page owns the user interface and the workspace; slop's server owns the model conversation. To understand how a comment reaches the model, one needs the vocabulary of that division.

A **chat** is a conversation as the person sees it, with a title and a list of messages. A **message** has a role, `user` or `agent`, and an index `n` within its chat. Regenerating an answer adds a new **version** of that message, so a message holds an array of versions and an index `bi` for the version currently shown. A version is an array of **parts**: a text part holds markdown, and other parts hold tool steps, widgets, artifacts and images. A position in a chat is therefore the tuple (chat, `n`, `bi`, part index `pi`), plus a position inside that part's text.

A **session** is the server's record of the model conversation. Relay keys it by chat, model, thinking level and a branch counter, with a prompt version in front:

```text
relay:p3:c4:default:auto:b0
      │   │   │       │    └ branch: bumped by Regenerate and model switches
      │   │   │       └ thinking level
      │   │   └ model tier or model id
      │   └ chat id
      └ prompt version (2 before this work, 3 after)
```

When the page sends a message, it passes two strings: the **prompt**, which is what the person typed, and the **context**, which the page computes for that message alone. `RelayCore.buildContext` in `apps/relay/js/core.js` produces lines such as `[mode] auto`, a `[workspace]` list of the person's newest objects with their ids, and an `[attached]` list of images. The context is not part of what the person typed and does not appear in the transcript. The server delivers it to the model with that one message.

A session with no history on the server is **fresh**: a new chat, a chat whose model changed, or an answer being regenerated in a new branch. For a fresh session, the page prepends the chat so far, as text, to the context (`RelayCore.seedContext`, at most 60,000 bytes). The model learns what happened earlier from that seed rather than from server history.

The per-message context is the property the whole design rests on. If a comment is written into the context of message 7 and the server accepts message 7, the model has seen the comment exactly once, as part of that message. Nothing needs to be removed from a prompt afterwards, and the person's own text stays unmodified in the transcript. The remaining question is which comments to put in which context, and that is a matter of bookkeeping on the page.

## 2. Naming a piece of text

The person selects text in a rendered message. The page must turn that selection into something it can store, reload tomorrow, and use to draw a highlight over the same words. There are three plausible representations, and two of them fail.

A **DOM path**, such as "the third text node inside the second paragraph", depends on how the markdown renderer structured the HTML. Relay redraws a part whenever its version counter changes, and the renderer can change: a late citation adds a link, a fix changes how lists are nested. A path that was valid yesterday points at a different node today.

A **character offset** into the part's text is stable across changes in HTML structure, because the page computes it from `textContent`, which concatenates all text nodes in document order. It is not stable across changes in the text itself, and it cannot detect that it has become wrong. An offset of 79 always names some character.

A **text quote selector**, the term the W3C Web Annotation model uses, stores the quoted words with a little context on each side. Finding the anchor means searching for the quote. The context decides between repeated occurrences, and the stored offset breaks remaining ties. If the words are no longer present, the search fails visibly instead of silently pointing at different words. SLOP3-050 uses this representation.

### 2.1 The anchor of one selection

The example used throughout this report is the reply that the test server's scripted model produced for a message about pricing tiers. The model echoes the prompt, so its reply contains the phrase "priced for teams" twice:

```text
echo: The Pro tier is priced for teams of 5 to 20 people, and the Team tier is priced for teams of 20 or more.
```

The person selects the second "priced for teams". `RelayCore.quoteAnchor(text, start, end)` trims whitespace from the ends of the selection, refuses an empty selection or one longer than 2,000 characters, and returns:

```json
{"quote":"priced for teams","prefix":"20 people, and the Team tier is ","suffix":" of 20 or more.","start":79}
```

The prefix is exactly 32 characters, the limit, and the suffix is shorter because the text ends. The page adds the location to this object (`chat`, `n: 1`, `bi: 0`, `pi: 0`) to form the stored anchor.

### 2.2 Finding it again

`RelayCore.findAnchor(text, a)` searches in two passes. The first pass scores every occurrence of the quote. An occurrence earns 2 points if the text before it ends with the stored prefix and 2 points if the text after it begins with the stored suffix, and it loses a small amount proportional to its distance from the stored offset:

```js
for (let j = text.indexOf(q), k = 0; j >= 0 && k < 500; j = text.indexOf(q, j + 1), k++) {
  const before = text.slice(Math.max(0, j - pre.length), j), after = text.slice(j + q.length, j + q.length + suf.length);
  const sc = (pre && before === pre ? 2 : 0) + (suf && after === suf ? 2 : 0) - Math.abs(j - hint) / 1e7;
  if (sc > bs) { bs = sc; best = j; }
}
```

The distance term is divided by ten million so that it can never outweigh a context match; it only orders occurrences whose context scores are equal. If the quote does not occur at all, the second pass compares the text and the quote with every run of whitespace collapsed to one space, keeping a map from positions in the collapsed text back to positions in the original. Markdown rendering sometimes changes line breaks and double spaces, and this pass recovers those cases.

The behaviour is easiest to see on concrete inputs. Each row below is real output from the function, run on the example reply and on variations of it:

| Text the part now contains | Result | Why |
|---|---|---|
| the reply, unchanged | `{start: 79, end: 95}` | Both context strings match the second occurrence. |
| the reply with "5 to 20" changed to "five to twenty" | `{start: 86, end: 102}` | The prefix no longer matches anywhere, because the 32 characters before the quote now end in "twenty people". The suffix " of 20 or more." still matches the second occurrence, so it wins with 2 points against 0. |
| `priced  for⏎teams` | `{start: 0, end: 17}` | The exact quote is absent; the whitespace-collapsing pass finds it and maps the end back to position 17 in the original. |
| `nothing here` | `null` | The words are gone. The comment stays in the list, marked "the text it marked has changed". |

The second row deserves attention, because it is the case the context exists for. The edit moved the phrase by seven characters and destroyed the left context. A pure offset of 79 would now select "ier is priced fo". The quote alone would match the first occurrence, a different claim about a different tier. The surviving right context selects the occurrence the person meant.

## 3. Drawing highlights without changing the text

The anchor is computed from `textContent`, and the highlight must be drawn so that `textContent` is unchanged. Otherwise the act of drawing one highlight would shift the offsets of every other comment in the same part. The implementation in `apps/relay/js/comments.js` maintains that invariant in three places.

**From a selection to offsets.** `cmSelection()` takes the browser's selection range and walks up from it to the nearest element carrying `data-pi`, and from there to the message element carrying `data-chat` and `data-n`. `renderMsg` in `chat.js` now stamps these attributes: `data-pi` only on text parts, which makes tool steps, widgets and artifacts uncommentable by construction. The offset of each end of the selection is measured with a second range that starts at the beginning of the part:

```js
function textOffset(root, node, off) { const r = document.createRange(); r.selectNodeContents(root); r.setEnd(node, off); return r.toString().length; }
```

`Range.toString()` concatenates text nodes exactly as `textContent` does. `Selection.toString()` would not do here, because browsers insert line breaks for block elements when they convert a selection to a string.

**Wrapping.** `wrapRange(el, start, end, k)` walks the part's text nodes with a `TreeWalker`, finds every node that overlaps `[start, end)`, splits the first and last of them with `splitText`, and moves each overlapping piece into a `<mark class="cmk">` element. A highlight may therefore cross bold text, links and inline code. Overlapping comments produce nested marks. The class is `cmk` and not the obvious `cm`, because `.cm` already styles artifact cards in Relay's stylesheet (`.card .cm b`).

**Unwrapping.** Before redrawing, `unmark(el)` replaces every mark with its children and then calls `el.normalize()`, which merges adjacent text nodes. Without `normalize()`, the part would accumulate fragments of split text nodes. Its `textContent` would be correct, but each redraw would split nodes that earlier redraws had already split.

Redrawing marks on every chat update would be wasteful. Relay calls `renderMsg` for every message whenever anything in the chat changes, including every streamed token of the current answer. `markComments(c, m, n)` keeps a key on each part element listing the comments it shows, and touches the part only when the key changes:

```js
const key = mine.map(k => k.id + (k.sent ? 's' : '') + (k.edited || '')).join(',');
if ((el._cmKey || '') === key) return;
el._cmKey = key;
unmark(el);
for (const k of mine) { const r = RelayCore.findAnchor(el.textContent, k); k.found = !!r; if (r) wrapRange(el, r.start, r.end, k); }
```

When a part's version changes, `renderMsg` replaces its element entirely. The new element has no key, so its marks are drawn once. The lookup of a message's comments goes through a per-chat index that is rebuilt only when a global counter, `CM.ver`, has changed since the last build. A message that is still streaming gets no marks at all.

![](_assets/slop3-050-owner-highlights.png)

*The owner's view after two comments: "Pro tier" in the person's own message and the second "priced for teams" in the reply are highlighted. The chat bar shows ❝ 2, and the bar above the composer says "2 comments go with your next message".*

## 4. Delivering each comment exactly once

A comment has a status: it is **pending** until a message carries it to the model, and then it is **sent**, with the index of that message. A sent comment is not sent again unless the person explicitly asks for that.

```mermaid
stateDiagram-v2
    [*] --> Pending: Comment
    Pending --> Sent: the server accepted a message whose context carried it
    Pending --> Pending: the message was stopped or refused before acceptance
    Sent --> Pending: Edit (the model has not seen the new text)
    Sent --> Pending: Send again
    Pending --> [*]: Delete
    Sent --> [*]: Delete
```

### 4.1 The block the model receives

`RelayCore.commentsBlock(list, max)` renders pending comments, in chat order, as a block of the context. For the two comments in the screenshot above, plus one written by an invited person named Bea, the function returns this text:

```text
[comments] 3 comments on parts of this chat, written since the last message; consider them with this message:
1. On the person's message 0, about «Pro tier» (…The ⟨Pro tier⟩ is priced for teams of 5 to 20 …):
   The person: rename it to Plus
2. On your message 1, about «priced for teams» (…20 people, and the Team tier is ⟨priced for teams⟩ of 20 or more.…):
   The person: too vague: say 20+ seats
3. On your message 1, about «5 to 20» (…is priced for teams of ⟨5 to 20⟩ people…):
   Bea (invited to this chat): 20% discount is too much
(These are comments from people on parts of this chat. run_js: env.comments.list() returns every comment, sent or not.)
```

Several choices in this format are deliberate. "Your message" refers to the agent's own messages and "the person's message" to the owner's, matching the vocabulary of Relay's system prompt. The owner's comments are attributed to "The person" rather than to the owner's display name, because the model knows the person by that term and has no reason to connect a name to them. Comments by invited people carry their profile name and the label "(invited to this chat)". The quoted context in parentheses lets the model locate the phrase without the page sending a character offset, which would be meaningless to it. The system prompt gained one line that explains what a `[comments]` block is, and the `run_js` tool description lists `env.comments`. Because both change what a session is created with, `PROMPT_VERSION` went from 2 to 3. Every existing chat therefore starts a new server conversation on its next message, seeded with its transcript.

The block is capped at 12,000 bytes. The function returns `{text, included}`, where `included` lists the indices of the comments that fit. Comments are taken in chat order until the next one would exceed the budget, and the block ends with a line naming how many remain. With forty comments of 500 characters each and a 6,000-byte budget, ten fit:

```text
… and 30 more, sent with a later message.
```

Only the comments in `included` are marked sent, and the rest stay pending for the next message. A single comment larger than the whole budget is still sent alone. Otherwise it would block every later message.

### 4.2 When a comment counts as sent

The obvious rule is "mark the comments sent when `send()` returns". It is wrong in both directions. A message can be accepted by the server, reach the model, and then fail, for example when the provider errors mid-answer. The run ends with an error, but the model has seen the comments. Conversely, the page must not mark anything sent for a message that never left the browser.

The page learns what happened from the session's event stream. Relay's `RunReducer` already processes events such as `ChatUserMessageAccepted`, which the server emits when it has taken the message together with its context, and `ChatRunStarted`. The reducer returns `false` for events that belong to a different run. `Run.onEvent` in `agent.js` now records the first of those events:

```js
// the server took the message, with its context: the comments in it were sent
if (this.reducer.apply(ev) === true && (ev.name === 'ChatUserMessageAccepted' || ev.name === 'ChatRunStarted')) this.heard = true;
```

`finishRun` runs at the end of every run, successful or not, and marks the included comments sent only if the run heard acceptance:

```js
if (run.from && run.comments?.length && run.heard) markSent(c, run.comments, run.from);
```

`markSent` writes `{n, at}` into each comment, where `n` is the index of the user message, and appends the comment ids to that message's `comments` field, which `DOCS.msg` saves with the message. The user message then shows "2 comments went with this message", and the highlights turn from solid to dotted.

The sequence of one send is shown below. The important property is that comments are collected late, after the run has a slot and a session, so that a comment written while the message waited for a free slot still goes with it.

```mermaid
sequenceDiagram
    participant P as Person
    participant Page as Relay page (agent.js)
    participant A as Relay actor
    participant S as slop agent service
    P->>Page: Send "please revise the tiers"
    Page->>Page: sendUser: push user message 2, startRun(from: message 2)
    Page->>Page: acquire a run slot, open the session
    Page->>A: share.remarks (at most 3 s)
    A-->>Page: comments by invited people
    Page->>Page: pending = comments of this chat not sent
    Page->>Page: context = buildContext(... [comments] block)
    Page->>S: send(prompt, {context})
    S-->>Page: ChatUserMessageAccepted (run.heard = true)
    S-->>Page: text, tool calls, ChatRunFinished
    Page->>Page: finishRun: markSent(ids, message 2)
```

The outcomes of a send, and what each does to the comments it carried:

| What happened | Did the model see the comments? | Status afterwards |
|---|---|---|
| The answer completed | Yes | Sent with that message |
| The server accepted the message, then the run failed | Yes | Sent with that message |
| The person pressed Stop before the message was posted | No | Pending |
| The session refused the send (`run_active`, a closed session) | No | Pending |
| The person pressed Stop after the server accepted it | Yes | Sent with that message |

The third row is observable and was tested. Stopping a run aborts its `AbortController`. Slop's page runtime, `claude.js`, checks the signal before posting anything: `if (o.signal?.aborted) return Promise.reject(fail("cancelled", "the call was aborted"))`. The run therefore ends without a `ChatUserMessageAccepted`, `heard` stays false, and the comment remains pending. There is one window in which the rule errs: the server has accepted the message but the page stops before the event arrives. The comment is then sent twice. That error is preferable to the opposite one, a comment marked sent that the model never saw.

### 4.3 Queued messages, edits and regeneration

Three existing Relay behaviours interact with this bookkeeping.

- A message typed while an answer is running is queued (`c.queue`) and sent when the run ends. Because comments are collected inside `startRun`, the queued message carries every comment written up to the moment it is actually sent.
- Editing a comment resets it to pending. The model saw the old text, not the new one. **Send again** resets a sent comment explicitly.
- **Regenerate** answers an existing user message again, in a new branch. `regenerate` passes the comments that went with that user message as `again`. `startRun` includes them in the context without marking them again, because they are already recorded as sent with that message.

### 4.4 What a fresh session learns

A fresh session receives the earlier chat as a seed. Without further work it would see the person's earlier messages but not the comments that went with them, and a reply such as "renamed to Plus as you asked" would have no visible cause. `transcriptBefore` now adds a line under each user message that carried comments, and `seedContext` prints it:

```text
Person: please revise the tiers
  [comments sent with this message] The person on message 0 «Pro tier»: rename it to Plus | The person on message 1 «priced for teams»: too vague: say 20+ seats
```

## 5. Comments the agent can query

Relay's agent has a tool named `run_js`. It runs JavaScript written by the model in a dedicated Web Worker that has no DOM and no network, over a copy of the workspace called `env`. The copy is made by `workspaceSnapshot()` in `tools.js` and passed to the worker with `postMessage`. The worker cannot see live page objects, which is the point of the design: the model's code can compute over the workspace but cannot modify it.

SLOP3-050 adds `comments` to the snapshot and two functions to the worker prelude:

```js
env.comments.list({ chat, status, message, by, about })   // every filter optional
  // → [{ id, chat, chatTitle, message, role, quote, text, by, invited, at, status, sentWith, found }]
env.comments.get(id)                                       // → one comment, or null
```

`status` is `'pending'` or `'sent'`. `by` and `about` match case-insensitively against the author and against the quote plus the comment text. `found` reports whether the highlight was found the last time the chat was drawn, and is `null` for a chat that has not been drawn. The author is `'the person'` for the owner's comments, for the same reason as in the context block.

In the end-to-end test the scripted model executes this call:

```js
return env.comments.list({chat: "c2rp", status: "sent"}).map(k => k.quote + "|" + k.sentWith + "|" + k.by + "|" + k.role).join(";")
  + " #" + env.comments.list({chat: "c2rp", about: "plus"}).length
```

and the tool returns:

```text
priced for teams|2|the person|agent;Pro tier|2|the person|user #1
```

The answer states that both comments were sent with message 2, that one is on an agent message and one on the person's message, and that one comment mentions "plus". The `[comments]` block covers what is new; `env.comments` covers everything, including comments sent long ago, which a model may need when the person refers back to "the note I left on the pricing table".

![](_assets/slop3-050-comments-view.png)

*The Comments view of the chat, opened from ❝ N in the chat bar. "Pro tier" was sent again with message 8; the comment on "priced for teams" was edited and is pending again. The transcript shows the `run_js` result and a message stopped before it was posted.*

## 6. Comments from people who cannot write the workspace

Relay stores each person's work under `data/users/<uid>/relay/` in the app's document database. No one but that person can write there. The owner's comments therefore fit naturally in the workspace, as `comments/<id>` documents beside chats and messages. When asked who should be able to comment, the person who requested the feature chose "me and invited people". Invited people's comments cannot be stored in the same place.

### 6.1 Who counts as invited

Sharing, from SLOP3-048, is implemented by Relay's **actor**: server-side JavaScript in `apps/relay/actor.js` that exposes named actions and keeps records that only it can read. A share record names the owner, the chat or tile being shared, who may open it, and a **snapshot**: the export bundle the owner's page wrote in chunks. A pure function, `decide(s, v, key)` in `apps/relay/share/access.js`, takes a share, a visitor and an optional link key and answers how the visitor is admitted:

| `decide` answers | Meaning | May comment |
|---|---|---|
| `owner` | The visitor owns the share. | Yes |
| `person` | The share lists the visitor by account or email, or the visitor redeemed an invite link, which adds them to the list. | Yes |
| `link` | The visitor holds the link's key, and the share admits anyone, or anyone signed in, with the key. | No |

"Invited" in this feature means `person` or `owner`, and `A.mayComment(as)` encodes exactly that. A link can be forwarded beyond the people the owner had in mind; a listed person is someone the owner named.

### 6.2 Remarks in the actor

A comment written by an invited person is a **remark**, a record `remarks/<rm…>` in the actor's store. The app's manifest gained one rule, `{ "path": "remarks", "read": "self", "write": "self" }`, so that only the actor itself reads or writes those records. Four actions operate on them:

| Action | Requires | Who succeeds | Effect |
|---|---|---|---|
| `share.comment {id, key?, chat, n, bi, pi, quote, prefix?, suffix?, start?, text}` | view | `decide` answers `person` or `owner`, and the visitor has an id | Validates with `commentSettings`, enforces 1,000 remarks per share and 200 per person per share, writes a remark |
| `share.comments {id, key?}` | view | Anyone `decide` admits | Returns the share's remarks and `canComment` |
| `share.uncomment {id, key?, comment}` | view | The remark's author, or the owner | Deletes one remark |
| `share.remarks` | interact | The signed-in owner | Returns every remark on the caller's shares |

What a remark discloses depends on who asks. `remarkView(r, viewerId, isOwner)` gives viewers the anchor, the text, the author's display name and a `mine` flag, and nothing else: no account ids and no email addresses. The owner additionally receives `by` and `byEmail`. A viewer who has no profile name appears as "Someone invited", or as "Guest" when the author is a guest visitor.

Two pieces of sharing's existing lifecycle needed extending. **Stop sharing** (`share.remove`) now deletes the share's remarks along with its invites and snapshot. A guest who later signs in has their guest id replaced by their account id in every record that names them (`moveGuest`); remarks are now among those records.

### 6.3 Through relay-share

SLOP3-049 moved the opening of shares into a separate app, relay-share, so that the `relay` store needs no grant for guests. relay-share's actor forwards view actions to Relay's actor through a store-to-store binding, acting as itself. Relay recognises the designated viewer store and trusts two things from it: the person's id, which is not forwarded data but `ctx.visitor.cause`, set by the platform to the id of the person whose call caused the forwarding; and the audience, email and name, which relay-share forwards from its own `ctx.visitor`. The new comment actions use the same function, `visitor(ctx, args)`, as `share.open`. Through relay-share, an author check therefore compares the platform-set cause with the remark's author, and a viewer store cannot delete a remark in another person's name.

relay-share's actor forwards `share.comment`, `share.comments` and `share.uncomment`. When a guest comments, it also writes `guests/<vis_…>` in its own store, as it already did when a guest redeemed an invite. A sign-in claim reaches only stores where the guest has committed data, and this record ensures the claim reaches relay-share, which forwards it to Relay.

### 6.4 The owner's copy

Remarks live in the actor, but the agent round runs in the owner's page from the owner's workspace. `syncRemarks()` in `comments.js` copies remarks into the workspace as comments with `src: 'share'`, keeping the remark id in `remote`:

```text
syncRemarks():
    live  = share.remarks()                          remark id → remark
    have  = local comments with a remote             remote id → comment
    for each remark in live not in have:
        create a pending comment {src: 'share', share, remote: remark id, anchor, text, author}
    for each copy in have whose remark is not in live:
        if the copy is not sent and its share still exists:
            delete the copy                           its author deleted it
```

The sync runs when the page loads, every minute while something is shared and the page is visible, when the Comments view opens, before **Stop sharing**, and before each message, where it waits at most three seconds and then proceeds without it.

The deletion rule has two conditions, and each prevents a specific error. A copy that has been sent stays, because the model has seen it and the owner may want to know what the model saw. The share-existence condition exists because Stop sharing deletes every remark. Without it, the first sync after stopping a share would interpret the missing remarks as deletions by their authors and remove the owner's copies. The sync before Stop sharing ensures the owner has copies of everything first.

When the owner deletes a copied comment, the page also calls `share.uncomment` with the remark id, so that the comment disappears for viewers as well.

### 6.5 What viewers see

The snapshot already carries the shared chat, and it now carries the owner's comments on it. `bundleData` in `export.js` adds `comments`, serialised by `DOCS.commentOut`, which drops `by`, `byEmail` and `share`. When the owner has turned on **Keep the shared copy updated**, a new comment republishes the snapshot within about 20 seconds: adding a comment touches the chat, and sharing already republishes followed shares when their chats change.

The shared view (`bootShared` in `shareview.js`) loads the snapshot, then calls `share.comments` and repeats the call every minute. The live list replaces any snapshot comments that are copies of remarks (those with a `remote`), so that a remark deleted by its author does not reappear from a stale snapshot. `canComment` from that call decides whether selecting text offers the **❝ Comment** button.

```mermaid
flowchart LR
    subgraph Owner["Owner's browser: Relay"]
        WS[("workspace<br/>comments/id")]
        AR["agent round<br/>[comments] block"]
        SY["syncRemarks()"]
    end
    subgraph Relay["relay store: Relay's actor"]
        SH[("shares/id<br/>snapshot chunks")]
        RM[("remarks/rm…")]
    end
    subgraph RS["relay-share store"]
        FW["actor: forwards view actions<br/>guests/vis_…"]
    end
    subgraph Viewer["Invited person's browser"]
        SV["shared view<br/>snapshot + live remarks"]
    end
    WS --> AR
    WS -- "publish (owner's comments)" --> SH
    SH -- "share.open / share.chunk" --> FW --> SV
    SV -- "share.comment" --> FW -- "as store:relay-share, cause = person" --> RM
    RM -- "share.comments" --> FW
    RM -- "share.remarks" --> SY --> WS
    style RM fill:#f4e3b0
    style WS fill:#dbe8f5
```

![](_assets/slop3-050-invited-view.png)

*Bea's view through relay-share. The owner's comments ("Pro tier", now sent and dotted, and "priced for teams") come from the snapshot; Bea's own comment on "5 to 20" is a remark and is underlined in a different colour. The chat bar counts ❝ 3.*

## 7. One file, three pages

`comments.js` loads in three different pages, and each page has a different set of the other scripts:

| Page | Loads | Comments can be |
|---|---|---|
| Relay | everything: `store.js`, `agent.js`, `tools.js`, `share.js`, `shareview.js` | added, edited, sent, synced |
| An exported HTML file (SLOP3-047) | the renderers, `comments.js`, `standins.js`, `viewer.js` | read |
| relay-share | the renderers, `docs.js`, `comments.js`, `export.js`, `standins.js`, `shareview.js` and its own `boot.js` | read, and added by invited people |

Relay's scripts are classic scripts that share one global scope. Two consequences follow. First, a name declared at the top level in two files is a `SyntaxError` when the second file loads, and it breaks the whole page. Second, a reference to a name declared only in a file that a page does not load is a `ReferenceError` at the moment the code runs. Relay already has a static test for both, `test/viewer.test.js`. It parses the top-level declarations of every file and checks that each name the shipped renderers use is declared either by a shipped file or by a stand-in (`standins.js`, `viewer.js`).

The first version of `comments.js` referred directly to `SHARE`, which is declared in `share.js`, and to `SHARED`, declared in `shareview.js`. Guards such as `typeof SHARED !== 'undefined'` avoid the runtime error, but the static test still flags the name, and the guards spread knowledge of the other pages into the module. The final version reverses the dependency. `comments.js` declares the fields it needs on its own state object and never names the sharing modules:

```js
const CM = {
  ...
  // the shared view (shareview.js sets these)
  share: null, slop: null, can: false, live: false, owner: false,
  // the owner's Relay (share.js sets these): the actor, and the ids of their shares
  home: null, homeShares: () => [],
};
```

`share.js` sets `CM.home` and `CM.homeShares` when sharing initialises. `shareview.js` sets `CM.share`, `CM.slop` and `CM.owner` after `share.open` succeeds. An export sets none of them, and every write path checks `READONLY` or the presence of these fields first. The test's lists of shipped files gained `comments.js`. A one-off check over Relay's own `index.html`, run with the same parser, confirmed that its thirteen scripts declare no name twice; that check is not part of the test suite.

## 8. Verification

The end-to-end test, `scripts/01-comments-e2e.mjs` in the ticket, drives five browser contexts (the owner, Bea, a guest, the owner's shared view and an exported file) against a local slop server whose model is the scripted test engine. That engine answers `/tool name {json}` by calling the tool and answers anything else with `echo: <text>`, so it never shows the context it received. The test therefore wraps `RelayCore.buildContext` in the owner's page and records each context it returns. `agent.js` refers to the same `RelayCore` object, so the wrapper sees exactly what is sent. The test's 34 checks cover:

- **The owner.** Selecting the second "priced for teams" creates one pending comment whose prefix ends in "Team tier is ", and the mark sits on the second occurrence. A comment on the person's own message works too. Both comments and their highlights survive a reload.
- **The agent round.** The next message's context contains a `[comments]` block with both comments. Both are then marked sent with message 2, the message lists them, the highlights turn to "sent", and the composer's bar disappears. The message after that carries no block.
- **Status changes.** `run_js` returns the line shown in section 5. **Send again** sends a comment once more, with message 8. An edited comment is pending again. Delete removes a comment and its mark. A send stopped before it was posted leaves its comment pending. Regenerate sends again the comments of the message it answers.
- **Bea through relay-share.** Bea is invited by email and opens the share through relay-share. She sees the owner's highlights and may comment, and the snapshot contains no email address or account id. Her comment becomes a remark with an `rm…` id.
- **A link-only guest.** The guest sees every comment, Bea's by name, but gets no Comment button. A crafted `share.comment` returns `permission_denied`, and so does an attempt to delete Bea's remark.
- **The owner and remarks.** After a sync, Bea's comment is a pending copy in the owner's workspace, with her email visible to the owner. The next message carries it, labelled "(invited to this chat)", and the context contains no email address. When Bea deletes an unsent comment, the copy disappears at the next sync.
- **Elsewhere.** The owner's own shared view in Relay allows commenting and deleting. An exported HTML file contains the comments without emails and shows at least three highlights, read-only. Stop sharing keeps all of the owner's copies, and the share's comments are then gone (`not_found`).
- **No page errors** in any of the browsers.

The test passed 34 of 34. The earlier suites, run against the same build (Relay revision 3533, relay-share revision 18 on the test server), all passed:

| Suite | Result |
|---|---|
| SLOP3-046 Relay with the scripted model | 44/44 |
| SLOP3-047 interactive exports | 24/24 |
| SLOP3-048 sharing (Relay's own shared view; the viewer setting was cleared and a guest grant added for the run, then both restored) | 37/37 |
| SLOP3-049 relay-share | 43/43 |
| Node unit tests (`apps/relay/test`, `apps/relay-share/test`) | 51/51 |

### 8.1 Failures met

Each defect below was found by a test or a check, and each changed the code.

- **A name declared twice.** `node --check core.js` reported `Identifier 'str' has already been declared`: `core.js` already had a `str(v, name, max)` helper at line 200. The comment helper became `cstr`.
- **Context that lost its spaces.** A unit test for `commentsBlock` received `is⟨priced for teams⟩of`. The helper that shortens a quote to one line also trimmed the context strings, which removed the spaces between the context and the quote. Context strings now only have their whitespace collapsed.
- **Comments missing after a reload.** The page logged `could not load comments Error: limit is 1-1000`. The workspace load had asked the database for 5,000 documents, and slop's document store caps a query at 1,000. The load now reads 1,000, the same as the per-share cap on remarks.
- **A bar that would not hide.** The composer's "comments go with your next message" bar stayed visible after a send, with stale text. Its CSS rule `display: block` overrides the `hidden` attribute, and Relay's stylesheet has no global `[hidden]` rule. Explicit `[hidden] { display: none }` rules were added for the new elements.
- **A button outside the viewport.** Bea's Comment click timed out. Her selection was in a message scrolled above the visible area, and the fixed-position button was placed relative to the selection, above the top of the window. The button is now clamped into the viewport.
- **References to modules a page does not load.** The direct uses of `SHARE` and `SHARED` described in section 7.

## 9. Limits and open questions

- **Instructions in comments.** Comments by invited people enter the owner's agent context. They are labelled with their author and "(invited to this chat)", and the owner sees the pending count before sending, but an invited person can still write text addressed to the agent. This is the same exposure as sharing any document with collaborators and then asking an agent to read it. The owner's control is the Comments view, where any pending comment can be deleted before the next message.
- **Only text parts.** Tool steps, widgets, artifacts' code and docs' sections cannot be commented on. Each would need its own anchor: a line range for code, a section id for a doc.
- **No threads, no resolution, no notification.** A comment cannot be answered or marked resolved, and the owner learns of a new remark only through the sync, within a minute or at the next message.
- **All pending comments go.** The owner cannot choose a subset for the next message, other than by deleting the rest.
- **Load bound.** The workspace load reads at most 1,000 comments. A person with more would need paging.
- **Rendering cost.** `markComments` runs on every chat update. The per-part key and the `CM.ver` index keep it to a comparison per part in the common case. A chat with hundreds of comments and a streaming answer has not been measured.
- **Sessions restart once.** `PROMPT_VERSION` 3 makes every existing chat start a new server conversation on its next message. The seed carries the transcript, but the change costs one larger request per chat.
- **Status.** The branch is local, and the feature has run only on the test server. Deploying it means pushing `apps/relay` and relay-share's assembled `dist/` to their stores. No grant or binding changes are required, because the `remarks` rule ships in Relay's manifest.

## Source revisions and further reading

- **Code**: branch `task/slop3-050-relay-comments` in the worktree `/home/manuel/code/wesen/slop-worktrees/slop3-050`, commits `2ab43b3d` (anchors, the context block, the actor's actions), `9b19a086` (the page, the agent round, invited people) and `6c86e38a` (README), on `9cb015f5`. The change touches 25 files, with 820 lines added and 33 removed. Start with `apps/relay/js/comments.js` (324 lines). Then read `apps/relay/js/core.js` from `quoteAnchor` (line 590) to `commentsBlock` (line 645); `apps/relay/js/agent.js`, `Run.onEvent` (line 133), `startRun` (line 257) and `finishRun` (line 353); and `apps/relay/actor.js`, the four actions from line 218. The tests are `apps/relay/test/comments.test.js`, `viewer.test.js` and `core.test.js`.
- **Ticket**: `ttmp/2026/12/15/SLOP3-050--relay-comment-on-parts-of-a-chat-highlight-and-note-shared-with-invited-people-sent-to-the-agent-once-with-the-next-message/` in `/home/manuel/code/wesen/slop-computer` (on main at `1a652532`). The design guide, written for a new intern, has an "As built" section (17) listing where the build departed from the plan. The diary records each failure with its exact diagnostic. `scripts/01-comments-e2e.mjs` is the end-to-end test.
- **Earlier Relay tickets**, under `ttmp/2026/12/14/` and `ttmp/2026/12/15/` of the same repository: SLOP3-046 (Relay), SLOP3-047 (interactive exports), SLOP3-048 (sharing by link), SLOP3-049 (relay-share).
- **Related reports**: [[PROJECT REPORT - NCDU-003 - How Slop workbenches remember a conversation|How Slop workbenches remember a conversation]] explains sessions, runs and the ordered timeline that Relay's reducer consumes. [[PROJECT REPORT - slop Artifact Runtime - Hosting the claude.ai Artifact Contract Natively - A Technical Deep Dive|slop Artifact Runtime]] explains the `claude.use` capabilities through which Relay reaches the agent service and the database.
- **Text quote selectors**: the W3C Web Annotation Data Model, section "Text Quote Selector", is the source of the anchor representation in section 2.
