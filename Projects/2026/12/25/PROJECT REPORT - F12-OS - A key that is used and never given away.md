---
title: "F12-OS: A key that is used and never given away"
aliases:
  - F12-VAULT report
  - F12-OS vault
  - A service that sends requests with a secret for others
tags:
  - project
  - operating-systems
  - security
  - secrets
  - sqlite
  - javascript
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# A key that is used and never given away

A program that asks a provider over the network usually needs a key: a text that says who pays. The simplest way is to give the program the key. From then on each of its log lines, error messages and stored results may contain it, and every one of these places needs the same care.

F12-OS is a set of small kernels for the Framework Laptop 12, explained in a textbook. In one of them, Glimmung, everything above the kernel is a *service*: a program with a name and with calls that others can use. One of them, `agent`, lets a language model run lines of JavaScript on the laptop, and it had the key of the model's provider. This report follows the question of how safe that was, what was wrong with it, and the service `vault` that has replaced it.

> [!summary]
> - A table was closed to everybody but its owner, and an invented key could still be had in four ways. Two ways read the bytes below the database. Two used the owner's name.
> - A name says who somebody claims to be. The kernel knows which program text it has loaded, and only this can be the ground for a right.
> - A program does not need a key. It needs the answer to a request that contains the key. A service that sends this request can keep the key to itself.
> - In the simulator this costs about 1 ms for each piece of a streamed answer.
> - Deleting a key from a database leaves it in freed pages, in the log and in the flash memory. The first two can be filled with zeros. For the third there is only a new key.

**Status.** The vault runs on the laptop since the evening of 25 December 2026. The old key has moved into it by itself, and the agent has answered a question through it. The attacks and the delay were tried in a simulator, with invented keys. The values are readable text on the card, unless one sets a passphrase; this second step has been tried in the simulator only.

## 1. Against whom

The laptop is one person's, at home. Whoever is in the same network may send it a new kernel, and a kernel may do everything. No service can protect a key against that, so this is outside the design.

Two other cases remain, and they happen in ordinary use:

- **A mistake.** Somebody prints a table to find a fault, and the key stands in the log.
- **A line that a model has written.** The model reads documents, log lines and web pages. One of them may contain a sentence that asks for the key. The model's only tool is a line that can call every service.

## 2. Four ways past a closed table

The key was in SQLite, in a table named `private_agent_key`. SQLite offers an *authorizer*: a function of the application that is called for each table and column that a statement would touch. The database service refused tables whose name begins with `private_` and a service's name to everybody but the service of that name. This held for direct questions, for views and for triggers.

Before anything was changed, a script stored an invented key and tried each way that anybody could think of:

| Way | Result | Why |
|---|---|---|
| a question in SQL, a view | refused | the authorizer |
| raw blocks through the service of the card reader | **the key** | a table is text in blocks of 4,096 bytes |
| raw blocks through the service below the database | **the key** | the same |
| a program sent under the name `agent`, which asks the database | **the key** | the rule compares names |
| a program sent under the name of the service below the database | **the key** | the reader gives blocks to it |

The first pair shows that the rule belonged to one of several programs that could reach the bytes. The remedy is to walk down the path of the data, from the table to the device, and to let each program answer only the one directly above it:

```mermaid
flowchart LR
  V[vault] -->|its own table| D[db]
  D -->|blocks| B[block]
  B -->|the database's area| C[card reader]
  C --> M[(microSD card)]
  X[any script] -. refused .-> D
  X -. refused .-> B
  X -. refused .-> C
```

The second pair shows what a name is worth. In Glimmung a person can send a new text for a running service, and it takes over the name. This is how services are developed, so it has to stay possible. The kernel keeps, for each program, whether its text came with the kernel or was sent. When it delivers a question, it now writes that fact beside the asker's name:

```c
const char *who = who_asks(next->number);
m.ok = *service_from_kernel(msg_asker(next->number)) != 0;
```

The asker cannot influence either. The private table opens only if the name fits *and* the text is the kernel's own.

One consequence has to be accepted: a changed version of a service that is sent for a trial loses its right to the private table. It has to come with a new kernel to get it back.

## 3. The shape: send the request, keep the key

Three shapes were weighed.

- **A: the vault gives the value to services that are entered for it.** Each of them then has the key, with all its mistakes.
- **B: the vault sends the request.** A service hands over the address, the headers and the body. The vault adds the key, sends the request, and streams the answer back.
- **C: as B, and the values are sealed on the card with a passphrase.**

B costs an additional message between programs for each piece of an answer. A language model's answer comes in hundreds of small pieces, so this had to be measured. The limits were fixed first: at most 2 ms more for a piece and 20 ms for the first one, or else A.

```mermaid
sequenceDiagram
  participant A as agent
  participant V as vault
  participant P as provider
  A->>V: open(url, headers, body)
  Note over V: who asks, with whose text?<br/>which key has this address?<br/>is this service entered for it?
  V->>P: the request, with the key
  P-->>V: status and headers
  V-->>A: a number, status, headers
  loop until the end
    A->>V: read(number)
    P-->>V: a piece
    Note over V: is a key in it,<br/>or could one begin at its end?
    V-->>A: the piece
  end
```

For the asking program almost nothing changes. The library for requests has an option, and the object that it returns is the same as without the vault:

```js
const r = await http.open("https://gateway.example/v1/responses", {
  vault: true,
  method: "POST",
  body,
});
for await (const bytes of r.chunks()) show(bytes);
```

In the simulator a piece arrives 0.98 ms later than without the vault (median of 1,500 pieces, five answers each way), and the first one 6.9 ms later. So B stayed. On the laptop the difference has not been measured.

### Which address

A key is entered together with an address, such as `https://gateway.example/v1`, and goes only to this address and to what lies below it. To compare the beginning of two texts is not enough:

- `https://gateway.example/v1x` begins with the same letters and is another place. The address has to be followed by a slash or by the end.
- `https://gateway.example/v1/../admin` is below the address as a text, and a server may read it as `/admin`. The same holds for `%2e%2e`, a backslash, or two slashes.
- `https://gateway.example@evil.example/v1` leads to `evil.example`.

The vault does not try to understand such addresses. It accepts a plain form and refuses the rest. Changing a key's address needs the key itself again, because otherwise a line could enter an address of its own.

If two keys have addresses of which one is the beginning of the other, the longer one counts, or the one that the caller names. The second rule was added after a test in which two imitated providers had the same host.

## 4. An answer that contains the key

A provider may repeat the key, for instance in an error message. The vault replaces every piece of a key that has at least 23 characters, in the eight forms in which ordinary code writes bytes: as text, hexadecimal with and without spaces, as decimal numbers with two kinds of commas, and base64 with three alignments.

A stream makes it harder, because a piece may end in the middle of a key. The filter therefore holds back the end of a piece as long as it could go on as part of a key:

```text
take(piece):
    all  = held + piece
    n    = length of the longest end of all that occurs in some form of a key
    held = the last n bytes of all
    return all without its last n bytes, with keys replaced
```

The search is cheap because of a simple property: if an end of nine characters occurs in the key, so does the end of eight. So `n` grows from 0 until it does not fit any more.

This has no visible effect on a model's answer. It comes as server-sent events, each of which ends with an empty line. No form of a key contains a line break, so `n` is 0 at the end of each event.

The first version of this filter decoded bytes as UTF-8. A test that cut an answer at every possible place found the mistake: a letter of two bytes was cut in half, and when the same piece contained a key, the half letter was replaced as well. The filter now treats each byte as one character. The forms of a key are all ASCII, so nothing is lost.

## 5. What "genuine" does not say

The test script expected that a line at the prompt has no name. It arrived as `session`, the name of the service that runs the prompt, and with the mark that its text came with the kernel. Both were true.

In Glimmung a line can be sent to any service. If the service has declared a *sandbox*, the line runs in a program of its own that sees only selected calls. Otherwise it runs inside the service, with its variables, and asks in its name. So a key for `session` would have been a key for everybody.

The mark says that a program's text is genuine. It does not say that the program runs only this text. The vault now refuses every service whose description has no sandbox, both when somebody enters it and at each request.

## 6. Moving a key and removing the old copy

The agent's new version moves the old table at its first start:

```text
for each row of private_agent_key:
    unless the vault has a key for this address:
        vault.put(name, value, address, header, [agent])
            -- writes it, reads it back from the database, compares, then answers
drop table private_agent_key
db.scrub()
```

If something fails in between, the old table is still there and the next start tries again. After the end, three places may still have the bytes:

1. **Freed pages of the database.** SQLite only marks them as free. With `pragma secure_delete=on` it overwrites deleted content with zeros, and whole pages when a table is dropped.
2. **The log.** Glimmung's database writes each change into a log of 16 MiB before it goes into the database. To empty the log, SQLite writes only its beginning; the rest stays readable. The new call `db.scrub()` empties it and then writes zeros over all of it. The order matters: after a loss of power in between, the log is already empty and nothing is lost.
3. **The flash memory.** A card writes new data into other cells and keeps the old ones for a while. No command that is used here reaches them.

In the simulator the card is a file. After the move, a search of its first 256 MiB found the key exactly once, in the vault's table. For the third place, the remedy is outside the machine: a new key, and the old one revoked at the provider.

## 7. A seal that no longer fits

The vault changes answers, and that had an effect nobody had planned. Some providers send a model's thoughts together with a seal and want both back unchanged. In one test the imitated provider put the key into a thought. The vault replaced it. The agent, which used to notice such a change because it made it itself, sent the changed thought back with the old seal, and the provider refused the whole conversation.

The agent now leaves out each thought in which a key was replaced. The general lesson: when a filter moves to another program, what depended on *knowing that it had filtered* has to move as well.

## 8. A passphrase for the card

A card can be read in every computer. So the vault can close its values with a passphrase that only a person knows. It is off by default, because it has to be typed after each start.

PBKDF2 with HMAC-SHA-256 makes 32 bytes from the passphrase and a random salt. It is slow on purpose, since whoever has the card has to do the same work for each guess. The number of rounds is measured when the passphrase is set, for about half a second, and is never below 600,000, which OWASP recommends for this function. OWASP names Argon2id first, because it needs much memory as well; there was no code for it here.

Each value then lies on the card as AES-256-GCM: 12 random bytes, the encrypted value, and 16 bytes that prove it. The name, the address and the header go into the proof as additional data. If somebody changes the address in a row on the card, the value does not open any more.

Two details were easy to get wrong.

**A handover.** A new kernel can take over while the laptop runs, and it should not ask for the passphrase again. In Glimmung a program that ends hands its state to the next one of its name, and that may be a sent one. So the vault puts the key into its state only when the whole kernel is going, because the next kernel starts its own programs first. That was not enough. The library that hands the state on adds everything that the program was *given* and no longer has, so that a variable of a newer version survives an older one. A key that the vault deletes after reading would have been added again, and the next sent program would have got it. The vault sets it to an empty text instead. A test sends a program under the vault's name, before and after a handover, and lets it say what it was given.

**A change while somebody else writes.** Setting a passphrase reads all values, closes them, and writes them in one transaction. A value that is put in between the reading and the writing would stay open and would then no longer be readable, since the vault expects closed ones. Everything that writes a value now runs one after the other.

## 9. What remains

- **Without a passphrase, the values are readable text on the card.** The page of the vault says so.
- **The value and the passphrase cross the home network readable,** when they are typed into the page, because the laptop's own pages come over plain http.
- **A line can still make the agent ask something,** and that costs money. A limit at the provider is the remedy.
- **Only requests.** The password of a wireless network goes into a calculation and not into a header, so it cannot be kept in this way.

## 10. Working rules

- Try the ways around a protection before improving it, with a script that can be run again afterwards. Here four of the first ones were open, although the protection itself did what it said.
- Follow the bytes, not the interface. Each layer that can read them needs the rule.
- Base a right on what the kernel has seen, and not on what the asker says.
- Prefer the design in which a program does not have a secret over the one in which it is careful with it.
- Fix the limit for a cost before measuring it.
- Test a filter for streams with every place at which a piece can end.

## Where to look

In `/home/manuel/code/wesen/2026-12-24--f12-os/book/kern/devloop`:

- `js/services/vault/service.js`: the vault; `js/drivers/mask.js`: the filter; `js/http.js`: the option `vault`
- `js/drivers/sealing.js`, `user/tls/box.c`: the passphrase and the closed values
- `kernel/ucall.c`: the mark beside the asker's name; `user/db/sql.c`: the private tables; `user/db/vfs.c`: `vfs_scrub`
- `host/vaulttest.mjs`: the tests, of which the first part runs without a simulator

The guide, the diary and the script with the attacks are in ticket F12-VAULT in the same repository. [[PROJECT REPORT - F12-OS - What a language model needs to look into a running system]] describes the agent.
