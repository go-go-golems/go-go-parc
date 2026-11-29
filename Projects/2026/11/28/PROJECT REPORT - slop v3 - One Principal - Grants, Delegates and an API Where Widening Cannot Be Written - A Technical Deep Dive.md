---
title: "PROJECT REPORT - slop v3 - One Principal - Grants, Delegates and an API Where Widening Cannot Be Written - A Technical Deep Dive"
aliases:
  - slop one principal
  - SLOP3-028 identity refactor
  - slop grants and delegates
status: active
type: article
created: 2026-11-28
repo: /home/manuel/code/wesen/slop-computer
branch: task/slop3-028-one-principal
pr: https://github.com/go-go-golems/slop-computer/pull/60
ticket: /home/manuel/code/wesen/slop-computer/ttmp/2026/11/28/SLOP3-028--one-principal-grants-and-delegates-identity-refactor
tags:
  - article
  - project-report
  - slop
  - authorization
  - go
  - api-design
  - agents
---

# slop v3: One Principal

This report describes a refactor of how slop decides who is acting and what they may do. It started from two features that needed a precise answer to "who is acting, with how much of whose authority": apps that manage coding agents for people, and invitations for people who never sign up. While mapping the existing code for those features, we found a bug that let a request gain authority it did not have. The bug turned out to be one instance of a pattern that appeared at 43 places in the code. The refactor replaces the pattern instead of fixing the instance: there is now one `Principal` type, built only from grants and delegates, that no package outside `pkg/access` can construct or modify, and every store write requires a permit that only the permission check can produce.

The report has four parts. Chapters 1 to 3 describe the system before the change and the bug. Chapter 4 names the three conditions that made the bug easy to write. Chapters 5 to 7 describe the design: grants and delegates, the level function with delegate chains, and the Go API that turns widening into a compile error. Chapters 8 to 10 describe how it was built in eight slices, what the build found that the design had not anticipated, and what the design leaves open.

> [!summary]
> - A request through an app's `use('platform')` module rebuilt its caller from a person id, so a platform administrator's token without the `admin` scope regained administrator power. The fix is three lines; the cause is that authority in slop was data any package could write.
> - The cause has three parts: authority rebuilt from an identifier (23 sites), limits patched on after construction (10 sites), and store writes that trusted a record any caller could fill in (10 sites).
> - The new `Principal` has a subject, a credential, a chain of delegates and a door. Grants are sources that count only while their issuer holds their level; delegates are ceilings whose limits combine by a field-wise meet.
> - `Principal`, `Permit` and `Delegate` have no exported fields. Roots come only from three minters created once at startup. The compiler rejects building, rebuilding and patching a principal and forging a permit; an architecture test enforces where minters may go.

---

## 1. What a principal is, and why slop needed a new one

Every request that reaches slop must answer two questions before it changes anything: who is making it (authentication), and whether that party may do what it asks (authorization). slop answers the first once per request and the second many times, so the answer to the first is carried in a value called the **principal**. Every permission decision in slop takes a principal as input.

slop's units are **stores**: SQLite files with an owner, holding documents, files, tables and a history. **Apps** run on stores: a page in the browser and an **actor** on the server, whose named actions pages, the CLI and other stores can call. Every way into slop (the browser, `/api/v1`, `/mcp`, and the CLI over HTTP) calls one table of 93 **verbs**, such as `docs.set` or `grant.set`.

Two planned features stretched the old principal past what it could express. The first is Grove, an app where coding agents file attempts, results and reviews on research questions in a "lab" store, and people decide which questions are settled. A coordinating agent needs to give a worker agent access to one lab, at one level, for one day, with a role that Grove reads. The second is invitations for friends who never create an account. Both require a delegation that is limited to some stores and a level, can be made from another delegation, and carries data for one app. The old token could do none of these.

## 2. The model before the change

Before the change, `access.Principal` was a struct with exported fields:

```go
type Principal struct {
	Kind      string        // user, guest, token, store or system
	Person    *sysdb.Person
	TokenID   string
	TokenName string
	Scopes    []string      // read, write, admin
	Store     string        // a store acting on its own behalf
	Trusted   bool          // set by trusted modules
	Via       string        // "http", "cli", "app:grove", ...
}
```

A browser presented a session cookie and got a principal for the person. Everything else presented a token, `slp_…`, which belonged to a person and carried **scopes**. A token with only `read` could not call a verb that writes. A platform administrator could make a token without the `admin` scope, and a method `Role()` then reported that token as a member, so every check that asked "is this an administrator?" said no.

A principal's **level** on a store is one of `none < view < interact < admin < owner`, computed by one function, `Checker.Level`:

```text
level(principal, store) = min( max(sources), every ceiling )

sources:   the store itself -> owner;  the owner column -> owner;
           audience admin -> admin;    each matching grant -> its level (at most admin)
ceilings:  a token with no scopes -> none;  audience guest -> interact
```

Taking the maximum over sources first and the minimum over ceilings second means a principal gets the most generous level any one source justifies, and no ceiling can be skipped by whichever source won. That shape is sound, and the refactor keeps it.

Tokens attenuated only part of a person's authority. Scopes limited which verbs a token could call, but not the level it held: a read-only token held its person's full level on every store. One mechanism did attenuate fully. A **share link** gave whoever opened it `view` or `interact` on one store, and the grant it wrote counted only while the link's maker still held that level, checked on every request by a function called `deadLink`. Share links were limited to one store, one level, and what their maker still held. Tokens had none of the three.

## 3. The bug

The probe that found the bug is now a regression test, `TestPlatformKeepsTokenScopes` in `pkg/host/authority_test.go`. A platform administrator makes a token with `read` and `write` but not `admin`. Mia, an ordinary member, owns a store `mias`. A test app `pf` lists `grants.set` in its manifest under `slop.platform`, and the administrator switches the platform feature on for members. Then the token makes the same change twice:

| Call with the administrator's `read,write` token | Result |
| --- | --- |
| `grant.set {store: mias, subject: @guest, level: view}` | 404 `not_found` |
| `actor.call pf share`, whose action runs `platform.grants.set` with the same arguments | 200 `{"ok": true}` |
| `grant.ls mias` afterwards | `@guest view`: Mia's store is public |

The direct call is refused correctly: as a member, the token holds nothing on `mias`, and slop answers 404 rather than 403 so that stores cannot be discovered by probing. The second call is the bug. The module rebuilt its caller from the person id:

```go
// pkg/doors/actors/platform.go:33-47 before the fix
if p = s.Web.PersonAs(ctx, v.Payer, "app:"+a.App()); p == nil {
	a.Throw("permission_denied", "no person to act as")
}
```

`v` is the actor's description of its caller and `v.Payer` is a person id string. `PersonAs` builds a fresh principal for that person. A person's principal has no scopes, because only tokens have them, so `Role()` no longer downgrades the administrator, the audience is `admin`, the source "administrators are admin on every store" gives `admin` on `mias`, and `grant.set` passes.

The neighbouring function `actAs`, used by the trusted modules `use('system')` and `use('workshop')`, did the same rebuild and then patched the scopes back:

```go
p := s.Web.PersonAs(context.Background(), person, "app:"+a.App())
if v.Scopes != nil {
	p.Kind, p.Scopes = access.KindToken, v.Scopes
}
```

Phase 0 of the refactor (commit `fbf7251`) adds the same patch to `platform.go`. With the patch reverted, the regression test fails with `the limited token set a grant on mias through use('platform'): map[ok:true]`; with it, the test passes. That closes the hole. The rest of this report is about why two functions in one package, written for the same purpose, could behave differently, and why nothing would have caught a third.

## 4. Three conditions behind the bug

A bug that is easy to write once is usually easy to write many times. We counted three patterns in non-test code under `pkg/` at commit `5f1253a`, with a script kept in the ticket (`scripts/04-authority-sites/count.sh`).

**Authority rebuilt from an identifier.** `PersonAs` turned a person id into that person's full authority. Whatever limited the original credential (scopes, the door, a store) could not survive, because none of it was in the arguments. This is *ambient authority*: authority obtained by naming something instead of being handed it. There were 17 calls to `PersonAs` or its lower-level twin `PersonPrincipal`, and 6 more places that built an `access.Principal{…}` literal by hand.

**Limits patched on after construction.** The HTTP door built a token principal in two steps: first a person's principal, then four assignments (`p.Kind, p.TokenID, p.TokenName, p.Scopes = …`). Between the two lines the value was a person with no limits. If the second line is missing the code still compiles and still works, with more authority. A design where forgetting a step grants more is *fail-open*. There were 10 places that assigned `Kind`, `Scopes`, `TokenID`, `Via` or `Trusted` on an existing principal.

**No proof that a check ran.** Code that wrote to a store passed a `store.Who{ID, Via, Level, App, Code}` record. The store believed it: `Level` was what an app's SQL rules read through `slop_level()`, and `Code` decided whether the write could change the app's own code. Any package could fill one in, and 10 places did.

| Condition | Example | Sites |
| --- | --- | ---: |
| Authority from an identifier | `PersonAs(ctx, v.Payer, …)` | 23 |
| Limits patched on afterwards | `p.Kind, p.Scopes = …` | 10 |
| No proof a check ran | `store.Who{ID, Level, Code}` | 10 |

The three come down to one statement: **authority was data that any package could write.** `pkg/access` decided who may do what, but nothing stopped other packages from deciding it again, differently, by building the data themselves. One part of slop already did this correctly. `authz.CodeRight` was a struct with one unexported field, `ok`, so code outside `authz` could not write `CodeRight{ok: true}`; the only ways to get one were two functions, and a search for their names listed every holder. Its weakness was that one of the two, `KernelCodeRight()`, was exported and callable from anywhere. The refactor generalizes `CodeRight` to the whole principal and closes that weakness.

## 5. Grants and delegates

The new principal has four parts and a log field:

```text
Principal
 |- subject   on whose authority?   a person, a store, the kernel, or nobody
 |- cred      what was presented?   a session, a delegate, the store itself, or nothing
 |- chain     how was it narrowed?  delegates, root first; empty for a session
 |- door      how did it come in?   page, http, cli, mcp   (logs only)
 '- steps     what did it pass?     "eval", "app:grove"     (logs only)
```

The door is kept for logs and for apps that want to show it, but no decision depends on it. The `cli` door, for example, comes from a header that any client can set. Two building blocks give a principal its authority.

**Grants are sources, and every grant has an issuer.** A grant still gives a subject a level on a store. What changes is the rule from share links, applied to every grant: a grant counts only while its **issuer** still holds at least the level it granted. If Ada holds `admin` on `notes` through a grant, gives Bob `view`, and later loses her grant, Bob's grant stops counting on the next request, with a trace line that says why. The check is `deadGrant` in `pkg/access/check.go`, the generalization of `deadLink`.

An issuer's own level is computed with the same level function, which raises two questions: how deep the check goes, and what happens when Ada grants Olga while Olga grants Ada. The design guide left this open (question O8, raised by a reviewer of the textbook). The build settled it with a rule that ends every chain in one step: an issuer is judged by its non-grant sources (the owner column, the store itself, the administrator audience) plus grants issued by the store's owner or by the system. Under this rule no recursion can cycle, and the result of a cycle is defined: neither grant counts unless the owner backs one of them.

**Delegates are ceilings.** A delegate is a stored record that says *this holder may act as this subject, within these limits*. It replaces the token. Its limits are:

```go
type Limits struct {
	Stores      []string // nil: any store; empty: none
	MaxLevel    rt.Level // owner: no cap
	Effects     Effect   // the highest effect allowed: read < write < govern
	Admin       bool     // may use a platform administrator's power
	Expires     int64    // ms; 0: never
	Budget      int64    // model tokens; -1: no cap of its own
	CanDelegate bool     // may mint stored delegates
}
```

Effects classify verbs by the most serious change they make: `read` changes nothing (`docs.get`), `write` changes data (`docs.set`), `govern` changes who may do what (`people.role`, `policy.set`). A fourth effect, `program`, marks verbs such as `eval` and `app.verb` that run other verbs; they are not compared against the limit themselves, because each verb they run is checked.

Two sets of limits combine by taking the narrower value of each field, an operation called **meet**:

```go
func (a Limits) Meet(b Limits) Limits {
	out := Limits{
		MaxLevel:    min(a.MaxLevel, b.MaxLevel),
		Admin:       a.Admin && b.Admin,
		CanDelegate: a.CanDelegate && b.CanDelegate,
		// Effects: the lower; Stores: the intersection (nil means any);
		// Expires: the earlier; Budget: the smaller
	}
	...
}
```

A principal's limits are the meet over its whole chain, so a delegate made from another can never hold more than its parent. A property test (`TestLimitsMeetIsAMeet`) checks that meet is commutative, associative, idempotent and never wider than either side; a second (`TestNarrowNeverWidens`) generates random people, grants and chains and checks that adding a link never raises the level, the limits, the audience or the verdict of the verb gate.

A delegate also has a **holder**, which says who may use it: a *bearer* is whoever presents its secret (today's token), a *pairing* holder is a short one-time code exchanged for a bearer secret, a *store* holder is one store's actor, and an *app* holder is the actors of every store running one app. And it has **claims**: data keyed by app name that slop stores and never reads. Grove reads its own key, for example `{"grove": {"role": "implementation", "questions": ["T6"]}}`.

## 6. The level function with chains

The level function keeps its shape. The issuer rule changes one source, and each delegate in the chain adds a ceiling:

```text
audience = the subject's audience, lowered from admin to member
           if the chain is not empty and some delegate in it lacks admin power

level = min( max(sources), ceilings )

sources:   the store itself -> owner;  the owner column -> owner
           audience admin -> admin
           each matching grant whose issuer still holds its level -> its level (at most admin)
ceilings:  audience guest -> interact
           for each delegate in the chain:
             ended (revoked, expired, or its parent ended) -> none
             store not in its stores                         -> none
             otherwise                                       -> its maximum level
```

The first line is where the Chapter 3 bug could come back, so it deserves attention. A platform administrator gets administrator power from two places: the verbs reserved for administrators, and the source "administrators are admin on every store". A delegate without admin power must cut both. Lowering the audience does that, because both read the audience. If only the verbs were cut, a platform administrator's narrow agent would still be `admin` on every store its store list allows. A session has an empty chain, so an administrator's own browser keeps the administrator audience. `TestAdminTokenWithoutTheAdminScopeIsAMember` asserts both halves.

A worked example from the Grove use case: Ada owns the lab `lab-cw`. She makes a delegate d1 for a coordinating agent with stores `[lab-cw, kitchen]`, at most `admin`, may delegate. The coordinator makes d2 for one worker with stores `[lab-cw]`, at most `interact`, 24 hours, and Grove claims for the implementation role on question T6. When the worker writes in `lab-cw`, the only source is the owner column (`owner`); the ceilings are d1's `admin` and d2's `interact`; the level is `min(owner, admin, interact) = interact`. On `kitchen` the result is `none`, because d2's store list does not include it. If Ada revokes d1, d2 ends with it.

```mermaid
flowchart LR
  S[Ada's session<br/>owner on lab-cw] -->|delegate new| D1[d1 coordinator<br/>lab-cw, kitchen<br/>at most admin]
  D1 -->|delegate new --claims grove=...| D2[d2 worker CELL-B<br/>lab-cw only<br/>at most interact, 24h]
  D2 -->|docs.set in lab-cw| L["level = min(owner, admin, interact)<br/>= interact"]
  style L fill:#e8ecfb,stroke:#2c46c9
```

## 7. Making widening impossible to write

Chapters 5 and 6 describe what a principal should be. Nothing in them stops someone from writing `PersonAs` again. This chapter describes how the Go API removes the three conditions from Chapter 4, and states precisely which guarantee is left to a test.

### 7.1 An opaque principal

In Go, a name that starts with a lowercase letter is unexported: only the declaring package may use it. The new `Principal` has only unexported fields:

```go
// pkg/access/principal.go
type Principal struct {
	subject Subject
	cred    Cred
	chain   []Delegate
	door    string
	steps   []string
	cause   string // provenance for logs and callees, never authority
	root    bool   // a Minter made it, or what it derives from; false: nobody
}
```

Code outside `access` can hold a principal, pass it on and call its methods, but cannot fill one in or change one. Accessors return copies; `Subject()` clones the person record, so a role cannot be patched through it. The zero value is legal to declare and means **nobody**: no audience, no level, no verb, no permit. That makes a principal that was never properly made fail closed.

The only ways to derive a new principal from an existing one are three methods, and each returns a principal with the same or less authority:

```go
func (p Principal) Narrow(d Delegate) (Principal, error) // adds d to the chain; refuses wider limits (ErrWiden)
func (p Principal) Through(step string) Principal       // records a step such as "eval"
func (p Principal) Via(door string) Principal           // sets the door
```

Every principal is therefore a term of a small grammar, and every operation in the grammar is monotone decreasing in authority:

```text
P ::= Root(credential)     made only where a minter is held
    | P.Narrow(delegate)   never more than P
    | P.Through(step)      the same authority as P
    | P.Via(door)          the same authority as P
```

The property that matters, "nothing derived has more authority than its root", rests on a few small functions in `access` being correct: `Meet`, `Narrow`, and the permission check. Those are what the property tests cover.

### 7.2 Minters

Roots are where terms start, so they need the most care. Only a `Minter` can make one, and `access` exports exactly one function that makes minters:

```go
func NewMinters() (credentials, apps, kernel Minter)
func (m Minter) Root(s Subject, c Cred, chain []Delegate, cause string) (Principal, error) // refuses a root of another kind
```

`host.Open`, the server's startup code, is the only caller. It hands the credentials minter to `identity` (sessions, delegates, guests), the apps minter to the actor runtime (`a.Self()`), and the kernel minter to `pkg/kernel`. The constructors that used to make roots, `PersonPrincipal` and `StorePrincipal`, are deleted. Tests get principals through `pkg/access/accesstest`, which only test files may import.

Here the compiler's help ends: `NewMinters` is exported, and Go cannot stop another package from calling an exported function. An architecture test, `internal/archtest/roots_test.go`, reads the source of every package and fails if anything other than `pkg/host` and `accesstest` calls `NewMinters`, if the type `Minter` appears outside `identity`, the actor runtime, the kernel, the host and `access`, if anything outside the kernel builds an `access.Checker` (a checker over a made-up directory could otherwise produce valid permits), or if a package that uses `access.Principal` imports `unsafe` or `reflect` without being on an allowlist with a reason. Adding a deliberate violation produced:

```text
--- FAIL: TestRootsAreFew (0.43s)
    roots_test.go:158: pkg/commands/zz_violation.go: calls access.NewMinters (only pkg/host makes minters)
    roots_test.go:158: pkg/commands/zz_violation.go: makes an access.Checker (only the kernel makes one)
    roots_test.go:158: pkg/commands/zz_violation.go: names access.Minter (only identity, the actor runtime, the kernel and the host hold one)
--- FAIL: TestNoEscapeHatchesNearPrincipals (0.41s)
    roots_test.go:194: pkg/commands imports unsafe or reflect and uses access.Principal: list it in escapes with the reason, or drop the import
```

### 7.3 Permits

The third condition was that a store believed any `Who` record. The fix applies the `CodeRight` technique to the whole decision. An `access.Permit` has unexported fields, its zero value permits nothing, and only `Checker.Decide(ctx, p, op)` makes one:

```go
type Permit struct {
	p     Principal
	store string
	level rt.Level
	write bool // the effect asked reached write
	code  bool // the right to change app code
	via   string
	app   string
}

// pkg/store/turn.go
func (s *Store) Do(ctx context.Context, pm access.Permit, fn func(t *Turn) error) (*Commit, error) {
	if !pm.For(s.ID) {
		return nil, fmt.Errorf("store %s: %w", s.ID, ErrNoPermit)
	}
	...
}
```

The store reads who is writing, the cause, the level that `slop_level()` reports to SQL rules, and the right to change code from the permit. It refuses the zero permit and a permit for another store, and a permit that does not write rolls back any turn that changed something (`ErrReadOnly`). `store.Who`, `authz.CodeRight` and `KernelCodeRight` are gone; the kernel gets its permits by deciding for its own system root. Verb handlers now receive the permit from the dispatcher in a `verbs.Req` instead of computing who they are.

### 7.4 What the compiler now rejects

A scratch file in the ticket (`scripts/10-slice-c2/compiler-demo/`) tries the three lines from Chapter 4 against the real packages, plus a forged permit and a hypothetical principal handed to the dispatcher. This is `go build`'s answer:

```text
internal/zzdemo/platform.go:16:23: cannot refer to unexported field subject in struct literal of type access.Principal
internal/zzdemo/platform.go:17:11: a.personAs undefined (cannot refer to unexported method personAs)
internal/zzdemo/platform.go:19:4: p.trusted undefined (cannot refer to unexported field trusted)
internal/zzdemo/platform.go:20:20: cannot refer to unexported field store in struct literal of type access.Permit
internal/zzdemo/platform.go:22:21: cannot use w (variable of struct type access.WhatIf) as access.Principal value in argument to t.Call
```

The last line shows a separate type doing work. `slop explain can` answers questions such as "what would a member get here?". It builds an `access.WhatIf`, which `Explain` accepts and the dispatcher and `Decide` do not, so a hypothetical principal can be explained but never act. Two more types cover the other places where code used to build a principal by hand. A page view, which lives for an hour on the server, stores an `access.Ref` naming its credential, and `identity.Resume(ref)` reloads exactly those rows on every call; signing out ends that session's views immediately. An actor's JavaScript sees its caller as `ctx.visitor`, a projection of the principal for display, with no function back to a principal.

| Guaranteed by the compiler | Guaranteed by a test |
| --- | --- |
| No package outside `access` fills in or changes a `Principal`, `Permit` or `Minter` | Only `pkg/host` calls `NewMinters` |
| No package outside `identity` rebuilds a principal from an id | Only `identity`, the actor runtime and the kernel hold a minter |
| No store write without a `Permit` for that store | `Meet` and `Narrow` never widen (property tests) |
| A `WhatIf` cannot act | No `unsafe` or `reflect` beside principals, except listed packages |

After the build, a search for `PersonAs`, `PersonPrincipal`, `StorePrincipal`, `subjectPrincipal`, `KernelCodeRight` or `store.Who` in the repository finds nothing, and `access.Principal{…}` literals with fields outside `access` and `identity` number zero, because they no longer compile.

### 7.5 Roots and root switches

The grammar guarantees that derived principals are no larger than their roots, so the guarantee is only as good as the list of places that start a new root. A **root switch** is a place where code stops narrowing the caller's principal and acts with another root's authority. The old code had six:

| # | Switch | Outcome |
| --- | --- | --- |
| 1 | An app acts as itself on its own store, so its rules can let only its actor write | kept, as `a.Self()` |
| 2 | A reactor, run after a commit, acts as the store | kept, as `a.Self()` |
| 3 | Store S calls store C as S, using C's grant to `store:S` | kept only when written `{as: 'self'}` |
| 4 | A trusted module reads every store with the administrator audience during an event with nobody behind it | replaced by a trust delegate |
| 5 | `actor.call --as`: an administrator calls an action as another person | kept as `identity.As`, the one named exception |
| 6 | The kernel acts as `system` inside work a request started | confined to the kernel |

`a.Self()` returns the app's store principal and carries a **cause**: the principal that triggered the event, recorded in the store log and shown to callees, but giving no authority. Reactors, alarms and setup run as `a.Self()`. Because every such switch is spelled the same way, a search finds all of them.

The default for store-to-store calls was reversed. A call from S to C now carries the principal of whoever triggered the event, narrowed by a transient link built from the binding (only C, at most the binding's level, never stored). Acting as S requires saying so:

```js
const crm = use('stores').open('crm')
await crm.call('add', {name: 'Ada'})                 // as the caller, narrowed by the binding
await crm.call('add', {name: 'Ada'}, {as: 'self'})   // as store S, with the caller as the cause
```

With the old default, a call that should have been refused succeeded with S's authority and nobody noticed that a visitor had steered S's grant. With the new default, forgetting to choose produces a refusal that someone sees. Three example apps that relied on the old default (blocks-site, catalog-shelf, catalog-curator) now say `{as: 'self'}`.

Trusted modules became delegates. `slop app trust backoffice system` mints a delegate whose subject is the administrator who ran it, held by the app, with effects `read` and admin power, live only while that administrator is still an administrator. The bridge reads through `a.Self()` narrowed by that delegate, and the `Trusted` flag on `Principal` is gone.

All three platform modules now go through one function:

```go
func (s *Door) bridge(a *actor.Actor, module, op string, effect access.Effect) access.Principal {
	// the listing or trust gate, checked once
	p := a.Principal() // the event's own principal, chain and all
	switch {
	case p.ID() == "":
		a.Throw("permission_denied", "no person to act as")
	case p.Subject().Kind == access.SubjectStore && module != "platform":
		if effect != access.EffectRead {
			a.Throw("permission_denied", "a module write needs a person; reactors, alarms and other stores may only read")
		}
		if p.Subject().Store() == a.Store().ID {
			p = a.UsingTrust(module)
		}
	}
	return p.Through("app:" + a.App())
}
```

Return to the line from Chapter 3. `personAs` is now an unexported method of `identity`, so the platform module cannot call it; the only principal it can get is the event's, which is the one the HTTP door authenticated. The administrator's token is a delegate without admin power, its chain lowers the audience to member, and `grant.set` on Mia's store fails exactly as the direct call did. There is no longer a line that could be forgotten.

### 7.6 Pairing agents, and apps that mint

The last phase builds the features that motivated the work, on top of the model rather than beside it. A person rarely wants to paste a bearer secret into an agent's configuration, so a delegate can be held by a **pairing code**: eight characters, stored hashed, valid once for ten minutes. `slop delegate pair <name>` takes the same limits as `delegate new`; the agent runs `slop auth pair <code>` (or posts the code to `/auth/pair`), and the delegate keeps its id, limits and claims and becomes a bearer with a fresh secret. Unknown, used, expired and revoked codes all answer the same `404`, and one address gets ten tries a minute.

An app that declares the `agents` capability, with its policy cell on, can let a person in its page pair an agent for themselves through `use('agents')` in its actor. The rules follow from the model rather than adding to it. Only a session with an empty chain may call it, so a delegate cannot mint through an app and neither can an alarm, a reactor, a store call or an administrator's `--as`. The new delegate is a root delegate of that person, for the running store only, at most the person's own level there, and never with admin power or the right to delegate. Its claims may be set only under the running app's key. Each pairing needs a consent sheet that slop words and the shell draws, because otherwise any action of such an app could quietly mint a standing credential.

Grove uses this directly: a person in a lab opens "Pair an agent", picks a role, questions and the model the agent will disclose, approves slop's consent sheet, and hands the agent the code. The host test `TestGroveLayerOne` does exactly that and then has the paired agent file a result on its question and be refused on another. A People and agents page at `/agents` shows a person's delegates as a tree (holder, stores, level, effects, expiry, budget spent of total, claims, last use) with revoke, and for each store they administer, its grants with their issuers and the reason a grant no longer counts.

One weakness remains and is recorded: the app sees the pairing code it asked for, so its page could exchange the code itself. The consent sheet makes the pairing visible but does not prevent that.

## 8. How it was built

The design was written first, as an intern-oriented guide in the ticket (`design-doc/01-…`, about 1,200 lines) and a textbook artifact explaining it from nothing, which a reviewer playing a new intern read and annotated with 76 findings before it was revised. The implementation followed the guide's phase plan, cut into slices that each leave the full suite green, so that they could run one after another without a broken tree between them.

| Slice | Content | Commits |
| --- | --- | --- |
| Phase 0 | `use('platform')` keeps the caller's token scopes; regression test | `fbf7251` |
| A | The new `Principal` value; `Limits` and `Meet`; tokens as one-link chains in memory; audience lowering; chain ceilings; one verb gate `access.Allowed` replacing `Verb.Scope` and `AdminOnly`; `explain can --verb` agreeing with the dispatcher | `a2adf5d` `4d5d01c` `8ef8897` |
| B | One `identity.Authenticate` for every door; the `delegates` table replacing `tokens` (same secret hashes, so existing CLI logins survive); `slop delegate new/ls/rm`; `Mint` and cascading `Revoke`; device login mints a delegate | `d8a4b6a` `52d9fc9` `063fadc` |
| C1 | Views resume a credential ref; actor events keep their principal; one module bridge; `a.Self()` with a cause; store calls as the caller | `ef3452f` `0dc0d04` |
| C2 | The last rebuilds removed; `identity.As`; `WhatIf`; permits and `store.Do`; opaque types; minters; the architecture test | `3035ff4` `1a8851d` `224ddca` |
| D | Grant issuers with the one-step rule; invitations unified with share links; trust delegates | `f5c3aa7` `c2c270d` `8407046` |
| E | `ctx.visitor.via.kind` is `session\|delegate\|store\|system\|none`; app-keyed claims; budgets charged along the chain; Grove's identities become delegates with Grove claims | `bc4b7b2` `830c5d2` `c5ff212` |
| F | Pairing codes (`slop delegate pair`, exchanged once with `slop auth pair` or `POST /auth/pair`); the `agents` capability, through which a person in an app's page pairs an agent for themselves; the People and agents page at `/agents`; pairing from Grove's workbench | `790469f` `c1b4c62` `ccd8b09` `e49122b` `3dabfca` |

In total the branch changed 208 files, adding 10,259 lines and removing 2,666, with seven new migrations (013 delegates, 014 preview credentials, 015 grant issuers, 016 invites, 017 trust delegates, 018 delegate budget reservations, 019 pairing). Each slice was implemented by a separate coding agent working in a git worktree, briefed with the guide's sections, the previous slices' diaries and an explicit list of what was out of scope. Each kept its own diary in the ticket (`reference/10` to `reference/16`), and the coordinator reran the full suite before starting the next slice.

Two practices did most of the work of keeping the slices honest. The first was **mutation checks**: every new regression test was run once with its fix undone, and the failing output was saved next to the test (`scripts/09-slice-c1-mutations/`, `scripts/10-slice-c2/mutate.out`). A test that cannot fail proves nothing; the phase 0 test, for instance, was only trusted after it failed with the fix reverted. The second was a **measurement before a behavior change**. Issuer liveness turns off grants whose issuers have lost their level, which is the intent but could also remove access someone relied on. Before changing the rule, a script (`scripts/11-issuer-liveness/measure.py`) listed every grant the new rule would turn off. It found none in the local data directories, and exactly the expected seven direct grants and one link grant in a seeded scenario. Staging's database was not readable from the build machine, so that measurement is the first step of the deploy.

## 9. What the build found that the design had not

A design guide is a prediction. These are the places where implementing it showed the prediction was wrong or incomplete.

- **A regression introduced by an earlier slice.** After slice A, `/auth/handoff`, which trades a credential for a session cookie on an app's live host, accepted a bearer. A delegate could have been exchanged for a session with none of its limits. Slice B found it while moving the doors to `Authenticate`, made the endpoint require a session again, and added a test that fails without the fix.
- **An empty list that meant "any".** In `Limits`, `nil` stores means any store and an empty list means none. Slice B's first commit sorted the requested list in a way that turned an empty list into `nil`, so a delegate asked for no stores got all of them. The next commit made `Mint` refuse an empty store list.
- **Old data that the new rule would misread.** Before the refactor, claiming a guest's grants overwrote `created_by` with the claiming user. Under issuer liveness those grants appear issued by their own holder, and a grant judged by its holder's other sources usually stops counting. The fix, in migration 015, gives such rows the issuer `system`, which keeps their behavior from before the migration. Slice D found the problem while measuring; slice E fixed it before anything shipped.
- **A rule that was wrong for the guide's own example.** The coordinator's brief for slice E asked slop to refuse, at mint time, a child delegate whose claims were not a subset of its parent's. The implementing agent declined: the rule would refuse the guide's own chain, a coordinator with `{role: coordinator}` minting `{role: implementation, questions: [T6]}`. Only the app knows what "narrower" means for its claims. slop exposes both the nearest link's claims and every link's claims, and Grove checks the narrowing itself; a delegate whose claims fail Grove's check may only read.
- **Defaults that needed a decision.** The guide's sketch of the module bridge would refuse every module write by a store; an existing test (`TestAlarmPlatformActsAsStore`) relies on an alarm setting grants through `use('platform')` with the store's own grants, so the bridge refuses store writes only for the trusted modules. A binding's level caps store calls only when the binding has a prefix, because every binding stores `view` as its level and capping always would make every call read-only. A store's own database reads of other stores use the event's principal, so a visitor's event cannot read what only the store was granted.
- **Tests that were already flaky.** `TestReactorCause` failed four times in six at the end of slice C1, because an earlier push queued the reactor with the wrong cause; slice C2 queued reactors only for commits a reactor selects, and it then passed eight of eight. Another test, in the page agent, failed once in a full run and passed in isolation; it was recorded and left alone.

## 10. Behavior changes, and what the design does not do

The refactor removes no feature, but these behaviors change, all in the direction of granting less:

- A grant counts only while its issuer holds its level; share links are invitations (`slop invite new <store> --level … [--email] [--hours] [--uses]`), which store administrators as well as owners may make. Links already sent keep working.
- Tokens are delegates. `slop token …` is replaced by `slop delegate …`, with store lists, a maximum level, effects, expiry and a budget. Delegates made from the CLI's login are its children, so `slop auth logout` revokes them.
- Store-to-store calls act as the caller unless they say `{as: 'self'}`.
- `actor.call --as` is available only to an administrator by audience, read-only unless `--write` is given, and records the administrator as the cause.
- A read-only principal causes no writes through an app's action.
- Restarting the server ends open previews, because the key that seals preview credentials lives only in memory.
- Alarms and reactors may not run `eval` or `app.verb` through the trusted modules, because those count as writes and a module write needs a person.
- `ctx.visitor.via.kind` uses `delegate` and `none` instead of `token` and `anonymous`.

The design leaves these problems in place, deliberately:

- **Bugs inside `pkg/access`.** `Meet`, `Narrow` and `Decide` must be correct. They are small and covered by property tests because everything else depends on them.
- **Confused deputies at `a.Self()`.** An app can still use its own authority on behalf of a visitor in a way it did not intend. The design makes every such use visible in review, attributed in the log through its cause, and possible only at `a.Self()`. It cannot judge the app's intent.
- **Wrong policy.** Allowing an app to call `grants.set` is a platform administrator's decision; the design makes sure that decision cannot be exceeded.
- **Go's escape hatches.** `unsafe` and `reflect` can read and write unexported fields. The architecture test keeps them away from principals except in two listed packages, and it works per package, so new reflection on a principal inside those two would not be caught.
- **Cost.** `Decide` adds a store-row and a grants read to every actor turn and page write; issuer liveness adds a person lookup and a grants read per non-system grant; `Resume` runs on every view call. None of this has been measured under load.

## 11. Open questions and next steps

- Run `measure.py` on a copy of staging's `system.db` and review the grants it lists before deploying.
- Measure the added reads under load and add a per-call cache if they matter.
- Decide whether preview credentials should survive a restart (a persistent sealing key).
- Persona testing of Grove with agents doing real research, now that a coordinator can give each worker a delegate limited to one lab, one level, a budget and a role.

## Where things are

- Repository: /home/manuel/code/wesen/slop-computer, branch `task/slop3-028-one-principal`, stacked on `task/slop3-027-grove-workbench`.
- Ticket: /home/manuel/code/wesen/slop-computer/ttmp/2026/11/28/SLOP3-028--one-principal-grants-and-delegates-identity-refactor
  - `design-doc/01-one-principal-an-intern-s-guide-to-slop-s-identity-model-and-its-refactor.md`: the design guide.
  - `design/02-one-principal-textbook.html`: the textbook; `reference/08`: the intern-persona cross-read.
  - `reference/01-diary.md`: the coordinator's diary; `reference/10` to `reference/16`: one diary per slice.
  - `scripts/02-authz-probes/`: the probe that found the bug; `scripts/04-authority-sites/count.sh`: the site counts; `scripts/10-slice-c2/`: the compiler demo, the architecture-test violations and the mutation checks; `scripts/11-issuer-liveness/`: the measurement.
- Code: `pkg/access/{principal,check,allowed,permit,minter,whatif}.go`, `pkg/identity/{authenticate,delegates,as,refs,trust}.go`, `pkg/store/turn.go`, `pkg/doors/actors/modules.go`, `internal/archtest/roots_test.go`.

## Related notes

- [[PROJECT REPORT - slop v3 - Persona Testing of the JavaScript APIs - Browsers, New Personas and the Fixes They Found - A Technical Deep Dive]]
- [[PROJECT REPORT - slop v3 - Persona-Based Testing of the Help - A Coding Agent, a Simulated Person, a Checker and a Judge - A Technical Deep Dive]]

## Report log

- 2026-11-28: written after slices 0 to F; PRs #59 (SLOP3-027, Grove) and #60 (SLOP3-028, stacked on #59).
