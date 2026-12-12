---
title: "Granting one Slop actor a directory without granting file reads"
aliases: ["SLOP3-044 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: ncdu-agent
repo: /home/manuel/code/wesen/slop-worktrees/ncdu-hostfs
branch: task/ncdu-hostfs
tickets: [SLOP3-044]
tags: [project, slop, ncdu, filesystem, security]
status: active
---

# Granting one Slop actor a directory without granting file reads

What information does a disk usage application actually need? To count the bytes allocated to a file, a program needs the accounting fields in the file's metadata. It does not need the contents. The distinction becomes important when the program is an application written in JavaScript, running inside a server that also runs other people's applications.

SLOP3-044 implements a deliberately small interface in Slop commit `a77620a7`. One method returns a page of names and metadata. The implementation makes two decisions at different times. Slop determines whether a particular actor may request the page. Linux determines which filesystem objects the request may reach. Both decisions must still mean what the owner intended when JavaScript receives the result.

## 1. Which program has permission?

An app in Slop is versioned code. An instance is a store that executes a version of that code against its own persistent data. Suppose an owner develops a disk viewer named ncdu, runs it privately as ncdu1 and creates a second demonstration instance for visitors. The two instances may have identical source files. Their audiences are different.

Slop already records administrative trust in `pkg/identity/trust.go`. Its key is the app and the module. That is a useful place to record who made a decision, to audit replacement and to withdraw it when an administrator loses authority. It does not by itself identify ncdu1.

The new configuration selects the intended running store, the reviewed version and a root label. The server operator supplies the real path separately. For a server configured with a label lab, the following grant is meaningful when snapshot 1 is the reviewed version.

```json
{"store":"ncdu1","version":1,"root":"lab"}
```

The loader compares these fields with the server's label and the actor's `kernel.Running` record. A page cannot choose an instance by passing a store name to the function. The resulting object contains only `walk`. An unapproved instance receives null. This is also why adding a check solely to a button in the UI would have been ineffective.

```mermaid
flowchart TD
    A[Desktop server] --> B[Pin approved directory]
    C[Current app grant] --> D[Match store and snapshot]
    B --> D
    D --> E[Actor requests one page]
    E --> F[Linux resolves below root]
    F --> G[Check original delegate again]
    G --> H[Return metadata to Goja]
```

The server enforces desktop authentication and a loopback listener. It checks the actual bound listener as well as the configured address. A developer who runs a demonstration with passwordless local sign-in cannot activate the module by adding a directory alone.

## 2. Resolve a path while enforcing its policy

Take the name `projects/archive/report`. A program could resolve it to a string, check the prefix, and open the string. A concurrent rename can change what archive refers to between the check and the open. Restricting just the final component leaves the same problem at projects or archive.

In `pkg/hostfs/root_linux.go`, Open pins the approved root as a directory descriptor. Each subsequent lookup starts from that descriptor. Linux enforces the resolution constraints during lookup through [openat2](https://man7.org/linux/man-pages/man2/openat2.2.html). The three flags answer separate questions.

| Restriction | Consequence |
|---|---|
| RESOLVE_BENEATH | The lookup must stay below its starting directory. |
| RESOLVE_NO_SYMLINKS | An intermediate component cannot redirect traversal through a link. |
| RESOLVE_NO_XDEV | A mount, including a bind mount, cannot introduce another tree. |

Directory enumeration opens a directory handle. A child is opened with O_PATH and O_NOFOLLOW and inspected with fstat. A final symlink can then be classified as a link without reading through it. A named pipe can be classified without waiting for a writer. The code does not expose the ability to read bytes from that descriptor.

Notice the starting point for child metadata. The program reopens the relative child path from the approved root. A directory that moved after enumeration cannot become an independent basis for unrestricted lookup. A concurrently removed entry may produce an inaccessible row. The results describe observations over time, with no claim that they form a simultaneous filesystem snapshot.

## 3. What one page costs

The call `walk(".", "")` opens the root for enumeration, reads one OS page of directory records with getdents and obtains the directory position. The next request reopens the directory and seeks to that position. Names have variable length, so counting records would give the wrong offset. The position is opaque and passes through JavaScript as text to avoid rounding an integer.

The cursor also includes a digest derived from the original delegate identifier and relative directory. This identifies accidental reuse in a different context. It is not the security boundary. Even a caller that chooses a position still faces the descriptor restrictions and current grant check. The actor has at most one outstanding request. Its worker closes temporary descriptors before the page returns.

In TestWalk the fixture contained 176 names. On this machine two data reads and one EOF read produced each name once. The extra empty read matters. A nonempty final buffer alone does not prove that the directory has ended. The consumer persists the continuation until it receives an empty next value.

## 4. What changes while an actor waits?

Goja runs the JavaScript part of an actor turn. Slop's `Actor.io` arranges for blocking work to happen outside that turn. Its settlement callback converts Go values back to native JavaScript objects in a later turn. The owner can change a grant between those two events.

Consider a first authorization D1 that is replaced by D2. Both authorize the same app. A Boolean check for current trust returns true after replacement. Yet the data was requested under D1. The door now carries the delegate identifier through the catalog's Setup and the hostfs closure captures it. The caller must still hold D1 when the page is settled.

```text
t0  load object with delegate D1
t1  authorize D1 and dispatch directory read
t2  owner replaces grant with D2
t3  work finishes, current delegate is D2
t4  reject the result before converting it to JS
```

The failure path deserves attention. Actor.io skips the normal settlement callback on a worker error. The implementation passes traversal failures as values internally so settlement can clear the outstanding flag and then report the error. Without that detail, a single unreadable directory could leave a healthy actor permanently busy.

## 5. Evidence, limits and review

Run `go test -tags sqlite_fts5 ./pkg/hostfs ./pkg/host -run 'TestWalk|TestRootReplacement|TestMountBoundary|TestHostFS' -v`. The Linux tests exercised a replaced child, a replaced root, a FIFO, hardlinks and the mount between /dev and /dev/shm. The host test installed an actual app, granted the wrong and right versions, called a sibling instance and withdrew trust. It simulated replacement at settlement by changing the delegate returned by the grant lookup. That deterministic test covers the ordering without claiming a timed race was observed.

The Darwin arm64 package build verifies that the unavailable implementation compiles. It offers no portable traversal guarantee. The operational root label belongs to the operator. Retire the old grant before changing paths and use a fresh label. Pinning protects the lifetime of the open server. It cannot establish that a path denotes the same object across separate launches.

Finally, withdrawal cannot erase a previously returned filename. Once the actor inserts a record in SQLite, the confidentiality of that record follows the store's access policy and the code subsequently installed there. The next question is how to build a useful index without relying on a complete tree in memory. That is the work of [[NCDU-002 report]].
