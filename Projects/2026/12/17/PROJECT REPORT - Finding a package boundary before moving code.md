---
title: Finding a package boundary before moving code
aliases:
  - Hypothetical packages and software reflexion models
  - Software remodularization and virtual refactoring
type: project-report
project: package-surface
created: 2026-12-17
date: 2026-12-17
status: active
tags:
  - project
  - software-architecture
  - static-analysis
  - modularity
  - typescript
  - architecture-recovery
---
# Finding a package boundary before moving code

A music notation editor places two notes on a staff. A staff space is the distance between adjacent horizontal lines on that staff. The first note starts at horizontal coordinate zero. The second starts at 21 pixels when one staff space measures 12 pixels. The print command produces exactly the same coordinates. Both call the same layout function.

Can we use that function in a program that has no user account, settings service or network client?

We can answer part of this question before moving a file. We can list the declarations the function uses, find the modules that supply them, and compare different ways of assigning those modules to a proposed package. We can also specify what an independent layout package must be able to do. In this example, comparing those two descriptions identifies a particular decision in the implementation that prevents every proposed grouping from working.

I use **hypothetical package** to mean a proposed set of source files or declarations whose ownership we can study independently of where they live today. The name is convenient for a user interface. The research behind the operation has several much more precise names. Each names a different question about a system.

> [!summary] Results of the worked experiment
> I enumerated all 16 permitted file groupings of a nine-file TypeScript program. Every grouping retained a dependency on application settings. Moving the decision about staff size to the caller made eight groupings eligible.
>
> I then compared two implementations with exactly the same incoming, internal and outgoing file pairs at the proposed package boundary. One print command still read settings. The other performed no settings read. Changing a single input exposed a difference of three pixels.
>
> The first experiment shows why some change to the dependency relation is necessary. The second identifies a limit of structural evidence. The report includes the data and runnable examples.

For the intellectual history, start with Sections 1–4. For an experiment you can reproduce, Sections 5–7 give the graph, the Python enumeration and all three TypeScript versions. Sections 8–11 explain the analyzer, compare published tools and derive a review procedure. The references are grouped by the question each source addresses.

## 1. What, precisely, are we proposing?

A developer can use the word *module* to mean a JavaScript file, an npm package, a unit of responsibility or an architectural subsystem. These meanings imply different tests. Creating a directory can settle the question of which source files belong together in a checkout. It cannot settle who should choose the size of a staff when printing music.

Four operations recur in discussions of package extraction. Distinguishing them avoids two common mistakes. A developer may call a rule violation a discovery about the product's intended architecture. A reviewer may assume a simulated move has established that a real move will preserve behavior.

| Operation | Input the investigator supplies | What changes in the analysis | Established literature to consult |
|---|---|---|---|
| Describe a group | A list of source entities or a rule that selects them | Membership in a view | Software views and architecture reconstruction |
| Ask how a proposed structure compares with the source | A mapping and a high-level model of expected relationships | Classification of relationships as matching, unexpected or missing | Software reflexion models and architecture conformance |
| Search for a different decomposition | A set of legal moves, constraints and an objective | Assignment of entities to modules | Software clustering, graph partitioning and remodularization |
| Estimate the consequences of a proposed change | A particular move, replacement or other change and a model of its effects | Ownership, dependencies or both | Change-impact analysis and refactoring simulation |

**Logical architecture** is context dependent. An architect might mean an organization of domain concepts independent of deployment. A static-analysis tool might mean a user-defined grouping of files. We will see why the distinction matters in the 4+1 view model.

**Software remodularization** is a research problem with explicit formulations, algorithms and evaluations. Some formulations keep every dependency fixed and move classes between packages. Others consider a broader set of transformations. We need to state the allowed operations before comparing results.

**Virtual refactoring** is useful tool terminology for evaluating proposed structural changes in a model. **What-if dependency analysis** describes an activity. I found no reason to attribute either phrase to one canonical algorithm. A precise account should identify the model, the change and the observed quantity. The [Sonargraph manual](https://eclipse.hello2morrow.com/doc/standalone/content/simulate_refactorings.html) discusses simulation directly, and the [Lattix documentation](https://docs.lattix.com/lattix/whyUseLattixArchitect/Architecture_based_Re-engineering.html) describes editing alternative architectures while leaving code in place.

A useful name for the simplest operation in a tool such as `package-surface` is **candidate analysis**. Compute dependencies once, assign selected source files to a new owner, and recalculate the relationships crossing that owner's boundary. The simplest operation has a surprisingly strong limitation. If a function requires a particular service, changing the owner assigned to the service leaves the function's requirement intact. Section 6 gives a short proof and an executable example.

### A short history of the questions

There is no need to claim that each author built directly on the previous one. The traditions below converge on a practical workflow from different starting points. A paper about engineering tasks, a paper about source comprehension and a refactoring manual have different objects of study.

| Date | Contribution | Question it lets us ask today |
|---|---|---|
| 1972 | [Parnas on decomposition](https://www.cs.lafayette.edu/~gexia/cs301/resources/parnas.html) and [Tarjan on graph algorithms](https://www.cs.cmu.edu/~cdm/resources/Tarjan1972-sccs.pdf) | Which decisions should a module own? Separately, which vertices are mutually reachable? |
| 1979 | [Parnas on extension and contraction](https://www.cs.tufts.edu/~nr/cs257/archive/david-parnas/extension.pdf) | What has to work for a selected program to meet its specification? |
| 1981 | [Steward on design structure](https://doi.org/10.1109/TEM.1981.6448589) | How can dependence among design tasks be represented and reorganized? |
| 1993 | [Arnold and Bohner on impact analysis](https://www.cs.purdue.edu/homes/xyzhang/spring07/Papers/00366933.pdf) | What is the relation between the predicted and actual effects of a change? |
| 1995 | [Kruchten on views](https://www.kiv.zcu.cz/~brada/files/aswi/cteni/kruchten1995four-plus-one-views.pdf) and [Murphy, Notkin and Sullivan on reflexion models](https://www.cs.ubc.ca/~murphy/papers/rm/reflexion_model_fse95.pdf) | Which structure is being described? How does a high-level model compare with source evidence? |
| 1999–2000 | [Bunch](https://ieeexplore.ieee.org/document/792498) and [ACDC](https://staff.cs.upt.ro/~ioana/arhitrec/acdc.pdf) | Can we propose decompositions automatically, and what qualities should the proposals exhibit? |
| 2002–2003 | [Mens, Mens and Wermelinger on software views](https://soft.vub.ac.be/Publications/2002/vub-prog-tr-02-10.pdf) and [the SEI reconstruction guidelines](https://www.sei.cmu.edu/library/architecture-reconstruction-guidelines-third-edition/) | How can a maintainer define useful groups and keep them meaningful as code changes? |
| 2005 | [Sangal and colleagues on dependency models](https://web.cs.wpi.edu/Research/trg/public/papers/Sangal_LDM_oopsla05-dsm.pdf) | Can we reorganize a software model interactively and recalculate aggregate dependencies? |
| 2014–2015 | [Zanetti and colleagues on move refactoring](https://www.sg.ethz.ch/publications/2014/zanetti2014automated-software-remodularization/2014_Modularity_1.pdf) and [Lutellier and colleagues on recovery accuracy](https://jgarcia.ics.uci.edu/wp-content/uploads/archdeps_icse_seip_2015.pdf) | What changes if we optimize assignments? How much does the quality of the input dependencies matter? |

The remainder of the report connects these questions to one example. Definitions and empirical claims from the literature have links near the relevant discussion. The score program, its measurements, the proofs about its graph and the proposed analyzer interface are developed here.

## 2. A package should own a decision

The two note positions depend on three quantities. A glyph is the visible mark for a note. Its width occupies some horizontal space. A gap follows the glyph. Both width and gap are specified as multiples of the staff space.

For this experiment the width is 1.25 staff spaces and the gap is 0.5 staff spaces. The rule for converting each length into pixels is to round it independently to the nearest integer, using JavaScript's `Math.round`. The input is a positive integer number of pixels per staff space. We only consider ordinary small sizes for which the arithmetic is representable exactly before rounding. These dimensions define a test program, not a prescription for music engraving.

```text
glyph width = round(1.25 × size)
gap         = round(0.50 × size)
second x    = glyph width + gap
```

At size 12 the width is 15 and the gap is 6. At size 10 the width is 13 and the gap is 5. At size 9 the width is 11 and the gap is 5. These examples expose two independent decisions.

1. **Layout policy.** Should positions be computed by rounding individual lengths or by rounding a cumulative position?
2. **Application policy.** Should the size come from the active editor's preferences, an explicit print setting or a fixed proofing specification?

We can change the first rule without changing the second. At size 11, rounding each quantity gives `14 + 6 = 20`. Rounding the sum gives `round(19.25) = 19`. A consumer who reimplements the spacing calculation can disagree with another by a pixel even if both accept the same input. Conversely, a designer can choose a new print size without wanting to change how any glyph is positioned.

### Parnas's criterion applied to this program

In [“On the Criteria To Be Used in Decomposing Systems into Modules”](https://www.cs.lafayette.edu/~gexia/cs301/resources/parnas.html), David Parnas compares decompositions of a keyword-in-context indexer. A keyword-in-context index makes it possible to find a line under different words in that line. The example involves representing input lines, forming circular shifts and ordering them. There are several ways to represent a shift. One implementation can store the shifted text. Another can identify a line and an offset into it. If unrelated code depends on the representation, switching representations entails changes in many modules.

Parnas describes a module as a “responsibility assignment.” Later he recommends beginning with “a list of difficult design decisions or design decisions which are likely to change.” The example matters as much as the wording. A data representation is a decision. Several phases of a program can depend on that same decision. Splitting the program into phases can therefore distribute one decision across multiple interfaces.

In the score program, a plausible decomposition by execution order would have a settings reader, a glyph calculator, a gap calculator and a final position accumulator. That explains the order of evaluation. It leaves open who controls rounding and which components are permitted to choose the input scale. A package that exports `glyphWidth`, `roundPixels` and `gap` but requires each caller to add them still permits inconsistent interpretations.

Consider the following proposed public interface. A caller supplies one size and gets both positions. It can no longer choose a different rounding order by accident while using this operation.

```ts
export function layout(size: number): readonly [number, number]
```

For larger inputs, a real layout engine would need to specify note data, font metrics, coordinate frames and possibly a richer result. None of those additions is needed to decide who chooses the size. The declaration above describes the proposed contract. The runnable fixture below uses ordinary inferred arrays, since the experiment concerns dependencies and call behavior rather than tuple enforcement.

### What it means for one program to use another

Parnas revisited decomposition in [“Designing Software for Ease of Extension and Contraction”](https://www.cs.tufts.edu/~nr/cs257/archive/david-parnas/extension.pdf). The central relation is about correctness. Roughly, A uses B if fulfilling A's specification can require B to execute correctly. The objective is to design subsets of a system that can be used without having to supply the rest.

Consider three versions of the score program.

- An editor calls a telemetry callback after calculating positions. Its specified result does not depend on successful recording, and failed recording is isolated. A call alone does not establish a correctness requirement for the position calculation.
- The layout function reads a scale from shared mutable state initialized elsewhere. It never calls the initializer. If a correct scale is required, the initializer's behavior can still be necessary.
- The layout function accepts a size and performs a pure calculation. Its callers can obtain the size independently. Testing the function no longer requires a working settings service.

Every one of these claims depends on the **specification**. If telemetry delivery is a required part of the operation, the first case changes. If a default size is explicitly correct when settings are unavailable, the second case changes. An import graph alone cannot supply that specification.

This gives a practical standard for a proposed package. Write down the smallest independent use that should work, its inputs, its result and the surrounding facilities it may assume. For this investigation, a program must be able to calculate two positions from a supplied size with no application settings or network code in the implementation it needs.

### Cohesion and coupling need a unit of change

Cohesion concerns how strongly a module's responsibilities belong together. Coupling concerns how one module depends on another. Counting references is a way of measuring one form of structural coupling. The [SEI report *Modifiability Tactics*](https://resources.sei.cmu.edu/asset_files/TechnicalReport/2007_005_001_14858.pdf) relates these ideas to the cost of modifying responsibilities. The report is useful because it gives us a reason to ask which changes our measurements are intended to predict.

Suppose three files import the same stable arithmetic function. A fourth file reads one setting that forces application initialization. An unweighted measure counts three dependencies in the first case and one in the second. For the independent-use requirement, the one setting dominates the decision. For a planned incompatible arithmetic API change, the three users deserve more attention.

A practical review states the change scenario before selecting the measure. [Chapter 3 of Richards and Ford’s *Fundamentals of Software Architecture*](https://www.oreilly.com/library/view/fundamentals-of-software/9781098175504/ch03.html) is a useful introduction to cohesion, coupling and granularity. [Chapter 8 of the fourth edition of *Software Architecture in Practice*](https://www.informit.com/store/software-architecture-in-practice-9780136886099) organizes modifiability around a scenario, tactics and review questions. Here are three scenarios for the same nine files.

| Intended change | What should stay stable | Evidence we need |
|---|---|---|
| Change the rounding policy | Editor and print orchestration | Both consumers obtain the same coordinates through the layout API and have no independent calculation. |
| Support a print-only runtime | Layout arithmetic and output for a fixed size | A build from the layout entry point has no settings or network requirement. |
| Replace the settings service | Layout implementation and print configuration | The editor adapter changes while the calculation accepts the same input. |

One package boundary can serve all three scenarios. Finding it requires both a statement about responsibility and an observation about actual dependencies.

## 3. Describing architecture at several levels

The score program contains a layout calculation, an editing operation and a printing operation. One source file can participate in all three concerns. One process can execute all three operations. It would be a mistake to infer three deployment units from the three named capabilities.

[Philippe Kruchten's 1995 paper](https://www.kiv.zcu.cz/~brada/files/aswi/cteni/kruchten1995four-plus-one-views.pdf) distinguishes a logical view, a process view, a development view and a physical view, illustrated and checked through scenarios. In its object-oriented account, the logical view concerns the abstractions of the design. The development view concerns how the software is organized for development. The process view deals with execution and concurrency. The physical view concerns mapping software onto hardware.

When I call a set of files a candidate package, the immediate subject is the development view. A type such as `StaffSpace` might be a logical abstraction. The process that renders a page may combine several packages. A browser and a print worker could run on different machines. Establishing the first relationship gives us little information about the other three.

The [sample pages of *Documenting Software Architectures*](https://www.informit.com/content/images/9780321552686/samplepages/0321552687.pdf) make a complementary distinction among module structures, component-and-connector structures and allocation structures. The [book's second chapter](https://www.informit.com/store/documenting-software-architectures-views-and-beyond-9780132488594) further separates different ways of describing modules. This is useful even in a project small enough to fit in a single repository.

| Question about the same score program | Appropriate representation | Meaning of a connection |
|---|---|---|
| What belongs to the layout package? | Module decomposition | A smaller unit belongs to a larger one. |
| What must be available for an independent calculation? | Uses structure | Correct operation can require another unit. |
| Which directions may imports take? | A layer policy over source modules | The architecture allows a dependency in the specified direction. |
| Which service is called when the user prints? | An execution or interaction view | One running element communicates with another. |
| Where is the calculation executed? | A deployment view | A unit of execution is assigned to a processing environment. |

For the proposed package, a rule such as “layout must never import editor settings” is a constraint on the implementation. A statement such as “printing must work offline” is an execution requirement. Removing the forbidden import is promising. A print adapter can still contact settings before invoking the isolated calculation. We will run exactly that case.

### Source entities, groups and views

A **source entity** is the unit the investigator has chosen to identify. It can be a file, a class, a declaration or an individual reference. A **view** selects entities relevant to a particular question and describes relationships among them. The identity of the selected entities matters. If a module contains one arithmetic function and one network adapter, treating the whole file as the indivisible unit obscures the option of moving only the arithmetic.

Two ways of specifying a group occur repeatedly. An *extensional* description lists the members. An *intensional* description gives a property that determines membership. In the literature cited here, [Mens, Mens and Wermelinger](https://soft.vub.ac.be/Publications/2002/vub-prog-tr-02-10.pdf) use the spelling “Intentional Software Views” in the title of their paper. Their approach uses descriptions of source entities and checks relationships between alternative descriptions. [Tourwé and colleagues](https://soft.vub.ac.be/Publications/2003/vub-prog-tr-03-16.pdf) also explore inferring a description from examples.

Consider two plausible descriptions of the same intended feature.

```text
By enumeration
    layout.ts, spacing.ts, glyphs.ts, units.ts

By a predicate
    every file in the notation directory except browser integration
```

The first can miss a newly created positioning helper. The second can accidentally include an unrelated resource loader added under that directory. If they select the same set today, we can save that equality as a claim and revisit the difference at the next revision. Neither description is automatically authoritative.

Suppose the next revision adds `notation/preview.ts`, which reads the settings service. A predicate selecting the directory includes it. The explicit set omits it. The difference is information for the maintainer. Perhaps preview belongs to the host. Perhaps the package now intentionally includes a browser-specific entry point. The difference cannot answer that question, but it identifies where the original assumption stopped describing the source.

### Overlap is allowed in a view

A concern such as accessibility or audit logging can cross several modules. It is appropriate for a source entity to participate in more than one concern view. A partition has a stronger condition. Its blocks cover the chosen universe and every entity belongs to exactly one block.

For a simple proposed package we can use a binary partition. Assign all selected entities to `Layout` and all other entities to `Outside`. For a more informative model, split the remainder into `Editor`, `Print`, `Inspector` and `Settings`. A file can belong to the layout candidate in proposal A and the application in proposal B. Each proposal has its own ownership map.

If an analyst instead assigns the same entity to two owners simultaneously, a single reference can contribute several aggregate edges. An algorithm for disjoint partitions will silently give misleading counts if its input is an overlapping concern model. A practical tool should make the semantics explicit. A comparison of two independent candidates is much easier to interpret than a single diagram that happens to place one file inside two boxes.

### Architecture reconstruction is an interpretation of evidence

The [SEI's *Architecture Reconstruction Guidelines*](https://www.sei.cmu.edu/library/architecture-reconstruction-guidelines-third-edition/) describe recovering progressively more abstract representations of an implemented system. The process described for the Dali workbench involves extracting information, combining it and constructing useful representations of the implemented architecture. A human interpretation is needed to determine which representation will help an engineer perform the task.

For the score program, a maintainer might discover that the print and editor paths use the same position calculation. That is an observation about the implementation. The conclusion that both should accept the same explicit dimension is a design proposal. A reconstruction can faithfully expose an accidental dependency. Treating every recovered relationship as desirable would preserve the very structures the maintainer wants to reconsider.

## 4. Software reflexion models give the proposal a precise meaning

The closest academic precedent for comparing an engineer's proposed organization with observed source dependencies is the **software reflexion model**. The distinctive spelling comes from the paper by [Gail Murphy, David Notkin and Kevin Sullivan](https://www.cs.ubc.ca/~murphy/papers/rm/reflexion_model_fse95.pdf). It is worth looking at the original setup because a group of files is only one of the inputs.

The investigator supplies three things.

1. A **source model** identifies entities and relationships observed in the implementation. In one study in the paper, these were functions and calls in NetBSD.
2. A **high-level model** names the subsystems the investigator expects and the relationships of interest between them.
3. A **mapping** associates relevant source entities with high-level entities. For instance, a rule can assign functions to a particular subsystem based on their source filenames.

The computation aggregates the source relationships according to the mapping, then compares the result with the high-level model. The original paper discusses NetBSD and Microsoft Excel. In the NetBSD example, an observed relationship from the file system to the pager went beyond the investigator's prediction. The value of that discrepancy lay in the ability to return to the functions that produced it.

```mermaid
flowchart TD
    S["Source entities and directed relationships"] --> P["Project each relationship to its two owners"]
    M["Mapping from source entities to owners"] --> P
    P --> O["Observed relationships between owners"]
    O --> C["Compare relationship sets"]
    H["Expected high-level relationships"] --> C
    C --> A["Convergence"]
    C --> B["Divergence"]
    C --> D["Absence"]
    B --> W["Inspect the original source evidence"]
    W --> M
```

The diagram shows one feedback path. Investigation can also change the expected model, the source extraction or the implementation. The method does not prescribe which one is wrong.

### Deriving the three classifications

Let `V` be the set of source entities and `E` a set of directed pairs. We will always draw a dependency from the consumer to the supplier. An arrow `a → b` means that `a` depends on `b` according to the particular evidence being analyzed.

For this derivation assume that each analyzed entity has exactly one owner given by a function `m`. We disregard same-owner edges in the high-level comparison. Write `H` for the expected set of directed relationships and `O` for the observed, projected set.

```text
O = { (m(u), m(v)) for (u, v) in E if m(u) differs from m(v) }

convergences = O ∩ H
divergences  = O − H
absences     = H − O
```

This is a simplified set formulation for one relation and a total single-owner mapping. Real investigations can use partial mappings, multiple relation types and more elaborate rules. If a third of the files have no owner, the report needs to state how it handles those files. Otherwise an apparent absence could be a missing assignment.

To make the classifications concrete, use five high-level owners for the score program. Put the layout function, spacing, glyphs and unit conversion in `Layout`. Group preferences and its client in `Settings`. The other three files each get their own owner. Suppose the architect expects both consumers to obtain a scale from settings and then call layout, and expects an inspector to reuse the package's measurement function.

| Relationship | Expected | Observed initially | Classification |
|---|---|---|---|
| Editor → Layout | Yes | Yes | Convergence |
| Editor → Settings | Yes | Yes | Convergence |
| Print → Layout | Yes | Yes | Convergence |
| Inspector → Layout | Yes | Yes | Convergence |
| Print → Settings | Yes | No | Absence |
| Layout → Settings | No | Yes | Divergence |

The initial print implementation calls layout, which in turn reads settings. At runtime it does consult settings. Yet the row for `Print → Settings` is an absence. The explanation is the definition of `E`. Here it consists of **direct imports**. If we had chosen transitive reachability, the very same code would produce a different comparison.

This difference is productive. The architect expected the print adapter to choose the value. The implementation assigned the choice to the calculation. The absent relationship and the unexpected relationship together identify a decision made at a different level from the one intended.

### The difference between expectations and permissions

An expected edge is a prediction. A permitted edge gives a developer a choice. Conflating them makes a compliant implementation appear incomplete whenever it uses fewer permissions than it has been granted.

A practical conformance policy can separate an allowed set `A` from a required set `R`, with `R` contained in `A`. For this version assume the policy covers every ordered pair in the model. The policy check is then

```text
forbidden observations = O − A
missing requirements   = R − O
allowed but unused     = A − (R ∪ O)
```

A print adapter may be allowed to obtain a setting while a particular offline print implementation supplies a constant instead. We would keep `Print → Settings` in `A` and omit it from `R`. Its absence then needs no correction. On the other hand, we might forbid any path from the layout entry point to the settings client. That rule must be checked on the underlying source graph. A direct-edge permission table by itself cannot establish it.

The distinction between open and closed policies matters as well. If the policy lists only forbidden relationships, a previously unseen relationship may be permitted or simply unreviewed. It should not automatically become a divergence under a closed expected model. The choice belongs in the recorded policy.

### Preserve the evidence for every aggregate edge

To make an observed dependency actionable, keep the observations that produced it. At the simplest level this is a map from owner pairs to lists of source locations. A richer record includes the symbol, the kind of reference, the importing declaration and the destination declaration.

```text
for observation in source_facts:
    a = owner_of(observation.consumer)
    b = owner_of(observation.supplier)
    if either owner is unknown:
        unmapped.append(observation)
    else if a == b:
        internal[a].append(observation)
    else:
        evidence[a, b].append(observation)

observed_pairs = keys(evidence)
```

For a query about `Layout → Settings` the first useful answer is the source location where `layout` calls `staffSpace`. The second useful answer is whether any other file in the group needs the same setting. If the first use is the only one, supplying a value to that function is a concrete proposal. If there are dozens of uses of several different settings, the investigator needs a broader account of what the package is responsible for.

[JITTAC](https://actool.sourceforge.net/) implements this family of ideas as an Eclipse tool. Its user creates an intended model, maps Java source entities onto its nodes and receives feedback on consistency as the code changes. That workflow includes a persisted architectural expectation. A candidate scanner reporting incoming and outgoing names supplies the observation and projection machinery. To perform the full comparison it would also need the intended relationships, the chosen semantics of each relationship and an account of unmapped entities.

## 5. The mathematics of regrouping files

A graph and a matrix can encode the same dependency relation. A graph drawing is convenient for following a particular path. A matrix makes it easy to see which pairs of groups have many relationships, to reorder the groups and to inspect empty regions. These operations have a history in engineering design as well as in software engineering.

[Donald Steward's 1981 article](https://doi.org/10.1109/TEM.1981.6448589) studied the structure of dependencies in complex design work. The [book by Eppinger and Browning](https://mitpress.mit.edu/9780262528887/design-structure-matrix-methods-and-applications/) develops design structure matrix methods across several engineering contexts. In software, [Sangal, Jordan, Sinha and Jackson](https://web.cs.wpi.edu/Research/trg/public/papers/Sangal_LDM_oopsla05-dsm.pdf) described a dependency structure matrix and the LDM tool. Their paper is a particularly close precedent for an interactive hypothetical-package viewer. The user can change the grouping of modules, and the tool recomputes the aggregate dependencies.

The engineering interpretation of the cells is essential. A design task needing information from another task, a Java class referring to a type, and a TypeScript file importing a function are different relations. The same storage layout and graph algorithms can be useful for all three.

### Direct observations in the score program

Here is the full input for the first experiment. Each named unit is a separate source file. `http` is an in-memory test implementation that counts reads and returns a number. No network request is performed.

```mermaid
flowchart LR
    E["editor"] --> L["layout"]
    P["print"] --> L
    I["inspector"] --> U["units"]
    E --> R["preferences"]
    L --> R
    R --> H["http"]
    L --> S["spacing"]
    L --> G["glyphs"]
    S --> U
    G --> U
    style L fill:#d5e9ff,color:#14365d
    style R fill:#ffe7c7,color:#663d08
```

The editor imports preferences separately because it exposes a preview of the current size. Print initially only imports layout. The inspector uses the same unit conversion as the other two tools but does not position notes. It gives us a genuine third consumer when we consider moving `units` into the package.

I use **rows for consumers and columns for suppliers**. This is the transpose of the convention used in the matrix introduction of the Sangal paper. Always check a tool's convention against a dependency you know. Reversing every edge preserves strongly connected components, so even a correct cycle count cannot reveal that you have reversed the meanings of incoming and outgoing.

```text
                 E  P  I  L  S  G  U  R  H
editor        E  .  .  .  1  .  .  .  1  .
print         P  .  .  .  1  .  .  .  .  .
inspector     I  .  .  .  .  .  .  1  .  .
layout        L  .  .  .  .  1  1  .  1  .
spacing       S  .  .  .  .  .  .  1  .  .
glyphs        G  .  .  .  .  .  .  1  .  .
units         U  .  .  .  .  .  .  .  .  .
preferences   R  .  .  .  .  .  .  .  .  1
http          H  .  .  .  .  .  .  .  .  .
```

There are ten nonzero cells. Reordering the rows and corresponding columns changes which cells appear together. Every ordered pair remains the same. Assigning several files to a common owner adds a second operation, aggregation.

Let `A` be the nine-by-nine matrix above. Let `M` be a membership matrix with one row per file and one column per owner. Its entry is one exactly when the owner contains the file. Assume one owner per file. The aggregate count matrix is

$$
B = M^{\mathsf T} A M.
$$

To see why, first consider `A M`. Each row now counts that file's outgoing edges to the members of each owner. Multiplying on the left by the transpose of `M` adds those rows for every consumer owned by the same group. The resulting cell `B[i,j]` counts ordered source pairs from group `i` to group `j`. If `A` were weighted by the number of references, the result would count references. A matrix multiplication cannot decide which unit the investigator intended.

Group the editor, print and inspector as `Clients`. Group layout, spacing, glyphs and units as `Core`. Put preferences and http in `Settings`. The computation gives the following counts.

| Consumer ↓ / supplier → | Clients | Core | Settings |
|---|---:|---:|---:|
| Clients | 0 | 3 | 1 |
| Core | 0 | 4 | 1 |
| Settings | 0 | 0 | 1 |

All nine entries sum to ten. The four on the diagonal of the core row counts internal file pairs. It does not imply four self-importing files. To create the simple directed graph of dependencies between owners, remove the diagonal and replace each positive count by one edge. This graph is called the **quotient graph** of the partition.

For a single proposed package the row and column have an immediate interpretation. The off-diagonal row contains what the package needs. The off-diagonal column contains what other groups need from the package. The diagonal contains relationships that the caller might never have to see. An implementation need not construct a dense matrix. Incrementing a map keyed by the two owners for each observed pair computes the same aggregate and can retain the underlying evidence.

### How an acyclic program acquires a package cycle

The nine-file graph is acyclic. The order `editor, print, inspector, layout, spacing, glyphs, units, preferences, http` places every consumer before every supplier it uses. In this orientation that is a topological order.

Now collapse the clients and settings into a single owner named `Host`. The only other owner is `Core`. The high-level graph has both `Host → Core` and `Core → Host`. For example, print imports layout and layout imports preferences. The source path ends at a different host file from the one where it began.

```mermaid
flowchart TB
    subgraph F["Original file path"]
        P["print"] --> L["layout"]
        L --> R["preferences"]
    end
    subgraph Q["Two proposed owners"]
        H["Host"] -->|print imports layout| C["Core"]
        C -->|layout imports preferences| H
    end
```

For a person asking whether the program contains a circular chain of imports, this is a false inference. For a build engineer asking whether these two proposed packages can have a one-way dependency, it is a real conflict. A package containing both print and preferences would depend on the package containing layout, which would depend back on it.

There is a deeper consequence. Every actual path projects to a walk between owners after repeated consecutive owners are collapsed. The reverse implication fails. An incoming edge might end at one member of a group, while the next outgoing edge begins at another member with no connecting path. Grouping permits that transition implicitly. To answer whether a *particular entry point* can reach a service, traverse the original graph and present the actual path.

[Moreira, Popp and Schulz](https://eprints.cs.univie.ac.at/6514/1/Evolutionary.pdf) study a partitioning problem in which the graph between blocks must remain acyclic. Their application concerns scheduling. The mathematical issue is precisely the one in the example. Their figure 1 is a useful independent illustration of why minimizing the count of crossing edges does not provide an acyclicity guarantee.

### Two results that help interpret cycle reports

A **strongly connected component**, or SCC, is a maximal set of nodes in which every node can reach every other. [Tarjan's depth-first search algorithm](https://www.cs.cmu.edu/~cdm/resources/Tarjan1972-sccs.pdf) finds all such components in time proportional to the sum of the vertices and edges of an adjacency-list graph. Contracting each SCC into a single vertex produces an acyclic graph. That statement concerns a particular partition, the SCCs. It does not hold for arbitrary packages.

**Result 1. An acyclic package assignment cannot split a source SCC between owners.** Choose two files in the same source SCC. There is a path in both directions. If they have different owners, the projected paths make the two owners mutually reachable. This contradicts acyclicity. The result gives a necessary condition for regrouping without changing source dependencies. Our nine-file example proves that it is insufficient. Every file is already in a singleton SCC, yet the two-owner assignment is cyclic.

**Result 2. For an acyclic source graph, an assignment has an acyclic quotient exactly when some topological order keeps every owner's files contiguous.** To prove one direction, order the owners topologically, then topologically order the files inside each owner. Concatenate those local orders. Every internal edge points forward within its block, and every crossing edge points to a later block. For the converse, take the contiguous order and replace each block by its owner. All crossing edges point forward, so the resulting owner order is topological.

These deductions explain why it is useful for a viewer to distinguish a cyclic source component from a cycle introduced by a particular assignment. The remedy for the first may require changing a dependency or keeping some implementation together. For the second we can also test a different grouping. In the example, keeping `Settings` separate makes the three-owner graph acyclic. That change alone still leaves layout dependent on settings.

## 6. An exhaustive experiment with proposed packages

We now have enough information to specify a search rather than relying on intuition about the directory structure. The root `layout` must be inside every proposal. Four other files may independently be placed inside or outside. These are `spacing`, `glyphs`, `units` and `preferences`. The remaining four files, `editor`, `print`, `inspector` and `http`, stay outside.

Why allow the settings reader to move if our goal is an independent calculation? This is an important control. A tool that considers only the immediate outgoing names can make a dependency on settings disappear by moving the reader inside the package. The original requirement concerns the work the selected implementation requires, wherever the reader resides.

We will evaluate two quantities.

- The **cut size** is the number of ordered file pairs with exactly one endpoint inside the proposed package. Both incoming and outgoing pairs contribute. This intentionally simple objective is easy to audit.
- The **independence condition** requires that no selected file or file reached from it belongs to the set of host-specific files. Here the host-specific set consists of editor, print, inspector, preferences and http. The classification of preferences as host-specific comes from its responsibility for reading user settings. It does not follow from its filename.

The test is conservative. It treats every member as a possible starting point and every recorded edge as relevant. A build that uses only one entry point and removes unused code poses a different question.

### A reason to stop searching

Let `Reach(S)` contain every file in `S` and every file reachable by following zero or more directed edges from its members. Let `F` be the fixed set of host-specific files. We require

$$
\operatorname{Reach}(S) \cap F = \varnothing.
$$

If every candidate contains root `r`, then every path beginning at `r` is also a path beginning at a member of every candidate. Therefore

$$
r \in S \quad\Longrightarrow\quad
\operatorname{Reach}(\{r\}) \subseteq \operatorname{Reach}(S).
$$

In the current program, `layout → preferences → http` is such a path. Rearranging the members of `S` cannot remove it. As long as the underlying dependencies and the definition of a host-specific responsibility are fixed, **no candidate containing layout can satisfy independence**.

This is a useful early-exit test in a real analysis. A single concrete path from a mandatory entry point to a forbidden responsibility can rule out an entire family of moves. First check that the path comes from the right evidence. A type-only reference is relevant to a declaration distribution constraint but can be irrelevant to an execution constraint. If the path is valid, an engineer can work on the dependency that needs to change.

The monotonicity result is stronger than a particular measurement. The 16-candidate enumeration below checks the implementation of the test and lets us study a second objective. A reader can run it using the Python standard library.

```python
from itertools import combinations

# Consumer first. Each ordered pair represents one resolved file dependency.
fixed = {
    ("editor", "layout"), ("print", "layout"),
    ("editor", "preferences"), ("inspector", "units"),
    ("layout", "spacing"), ("layout", "glyphs"),
    ("spacing", "units"), ("glyphs", "units"),
    ("preferences", "http"),
}
read = ("layout", "preferences")
optional = ("spacing", "glyphs", "units", "preferences")
host = {"editor", "print", "inspector", "preferences", "http"}

def closure(edges, seeds):
    reached = set(seeds)
    while True:
        added = {v for u, v in edges if u in reached} - reached
        if not added:
            return reached
        reached.update(added)

def measure(edges, chosen):
    incoming = {(u, v) for u, v in edges if u not in chosen and v in chosen}
    outgoing = {(u, v) for u, v in edges if u in chosen and v not in chosen}
    return (len(incoming) + len(outgoing),
            len(incoming), len(outgoing),
            len({u for u, v in incoming}),
            tuple(sorted(closure(edges, chosen) & host)))

for label, edges in [("before", fixed | {read}), ("after", fixed)]:
    rows = []
    for size in range(len(optional) + 1):
        for extra in combinations(optional, size):
            chosen = {"layout", *extra}
            rows.append((measure(edges, chosen), extra))
    print(label, "clean", sum(not m[-1] for m, extra in rows))
    for m, extra in sorted(rows):
        print(m, extra)
```

The printed tuple contains the cut size, incoming pair count, outgoing pair count, distinct direct consumers and the host files reached. `extra` lists the selected files beyond layout. `fixed` contains the nine pairs common to the initial program and the final version, and `read` is the tenth pair in the initial program. There are four independent yes-or-no choices, so the enumeration contains exactly 16 candidates per version. This small fixed universe makes exhaustive enumeration practical and eliminates any need for a heuristic search or a chosen random seed.

### Results and interpretation

| Candidate, always including layout | Initial incoming | Initial outgoing | Initial cut | Final cut | Final independence |
|---|---:|---:|---:|---:|---|
| Layout alone | 2 | 3 | 5 | 4 | Yes |
| Add spacing and glyphs | 2 | 3 | 5 | 4 | Yes |
| Add spacing, glyphs and units | 3 | 1 | 4 | 3 | Yes |
| Add spacing, glyphs, units and preferences | 4 | 1 | 5 | 5 | No |
| Add units alone | 5 | 3 | 8 | 7 | Yes |

In the initial program all 16 candidates fail. The unique minimum cut among these selections has four crossing pairs. Its members are layout, spacing, glyphs and units. It receives three incoming pairs, one each from editor, print and inspector. Its one outgoing pair is the settings read. That single pair prevents the intended use.

In the final program the selected size is supplied as an argument. The layout-to-preferences dependency is gone. Exactly eight candidates pass. The reason for the count is instructive. The layout calculation still requires spacing, glyphs and units, but these are permitted dependencies wherever they are assigned. Each can be in or out. Preferences must be out. Three unconstrained binary choices give eight solutions.

A stricter requirement would give a different answer. Suppose the package must also have **no outgoing repository source dependencies**. In the final program `layout` then forces us to include `spacing` and `glyphs`, and both require `units`. The resulting four-file set is the unique independent selection satisfying both requirements. Its three incoming pairs still represent public migration work. In particular, moving `units` into the package would make the inspector depend on a layout package merely to obtain one conversion. That may justify a smaller common unit library if its meaning and users warrant it.

One could instead keep the conversion in an existing shared arithmetic library. That adds an outgoing dependency to the layout package. If the library is acceptable in the target environment and the inspector is already a client, this can be a better design. The difference is a deliberate change in the requirement. The graph cannot decide whether a dependency on that particular library is appropriate.

Finally, the subset test assumes the dependency relation is fixed. A real file move can change how a relative path resolves, which package export condition applies, which initialization runs and which peers are provided. If the proposed change affects one of those facts, it needs a new source or build model. That brings us to the second experiment.

## 7. Running the change in TypeScript

The first experiment compared two dependency relations. It did not establish whether any program preserved its observable behavior. [Martin Fowler's definition of refactoring](https://refactoring.com/) makes that a condition of the term. When a design both moves responsibility and changes policy, it helps to implement the two steps separately.

I built three versions of the score program. The first reads the preference inside layout. The second moves the lookup to both callers, preserving the value passed to the calculation. The third gives the print caller an independent size. The editor still reads the application setting. In the experiment, the externally observed operations are `preview()` and `render()`. The function `layout` is internal to those applications.

The following files reproduce the example. Put all nine files directly in the same directory. The earlier interface and compiler-binding examples are independent illustrations and should be left out of this directory. Use a new directory with a `package.json` containing `{"type":"module"}`. Each comment names a separate file. The test runs used Node 26.8.1 with its TypeScript support and a separate strict TypeScript check. The source uses only erasable type annotations and explicit relative imports. No server or application dependencies are needed to execute it.

### Five files shared by all three versions

```ts
// units.ts
export const px = (spaces: number, size: number) => Math.round(spaces * size)

// spacing.ts
import { px } from './units.ts'
export const gap = (size: number) => px(0.5, size)

// glyphs.ts
import { px } from './units.ts'
export const width = (size: number) => px(1.25, size)

// inspector.ts
import { px } from './units.ts'
export const measure = px

// preferences.ts
import { readSize } from './http.ts'
export const staffSpace = () => readSize()
```

The sixth common file is a controlled stand-in for the settings client. Set the returned value to 12 for the first run and 10 for the second. The counter lets us distinguish identical coordinates obtained by different actions.

```ts
// http.ts
export let reads = 0
export function readSize() { reads++; return 12 }
```

The measurement harness imports the counter itself. It is deliberately outside the graph of nine files. Reading the counter causes the test module to be loaded but does not invoke `readSize`. The observation is the number of calls, not whether the test process has ever loaded that particular file.

### Version A. The calculation chooses the scale

```ts
// layout.ts
import { gap } from './spacing.ts'
import { width } from './glyphs.ts'
import { staffSpace } from './preferences.ts'
export function layout() {
  const size = staffSpace()
  return [0, width(size) + gap(size)]
}

// editor.ts
import { layout } from './layout.ts'
import { staffSpace } from './preferences.ts'
export const previewSize = staffSpace
export const preview = () => layout()

// print.ts
import { layout } from './layout.ts'
export const render = () => layout()
```

The call `layout()` appears convenient because it needs no arguments. Its behavior depends on a preference that the caller cannot choose. The dependency also affects the package's initialization requirements, since the static import brings the preferences module into the source dependency graph.

### Version B. The adapters preserve the previous choice

An **adapter** here is a caller that obtains application-specific input and supplies it to the computation. Replace the same three files with these definitions.

```ts
// layout.ts
import { gap } from './spacing.ts'
import { width } from './glyphs.ts'
export function layout(size: number) {
  return [0, width(size) + gap(size)]
}

// editor.ts
import { layout } from './layout.ts'
import { staffSpace } from './preferences.ts'
export const previewSize = staffSpace
export const preview = () => layout(staffSpace())

// print.ts
import { layout } from './layout.ts'
import { staffSpace } from './preferences.ts'
export const render = () => layout(staffSpace())
```

The editor already imported `staffSpace` for `previewSize`. Its new use changes the number of references to that binding without introducing a new file pair. Print acquires a new direct dependency on preferences. Layout loses its only host dependency. At the level of the whole repository one pair was removed and one added. The total number of pairs is still ten.

The program now matches the five-owner expectations in Section 4. Print obtains the setting itself and layout has no incoming application context beyond a number. The print command still requires a working preference reader. A projection limited to the layout package will not show that new dependency between two outside files.

### Version C. Printing chooses its own scale

Keep the second version of layout and editor. Replace only the print file.

```ts
// print.ts
import { layout } from './layout.ts'
export const render = () => layout(12)
```

This program implements a new printing requirement. The printed proof uses a fixed size independently of the current editing preference. This is the nine-pair final graph in the Python enumeration. The adapter version has one extra pair, `print → preferences`, whose endpoints are both outside the four-file core. This pair cannot affect its boundary counts. It does change the behavior of a client.

### Execute both consumers and record the effects separately

Run this command in each version's directory in a fresh process for each settings value. It calls print first, snapshots the counter, then calls the editor. The second count is cumulative.

```bash
node --input-type=module -e "
  import { render } from './print.ts'
  import { preview } from './editor.ts'
  import { reads } from './http.ts'
  const printed = render()
  const afterPrint = reads
  const edited = preview()
  console.log(JSON.stringify([printed, afterPrint, edited, reads]))
"
```

The complete output can be expressed compactly because the first note always starts at zero. These are the observed results of all six runs.

| Version | Preference | Print second x | Reads after print | Editor second x | Reads after both |
|---|---:|---:|---:|---:|---:|
| A. Implicit choice | 12 | 21 | 1 | 21 | 2 |
| B. Adapter choice | 12 | 21 | 1 | 21 | 2 |
| C. Fixed proof | 12 | 21 | 0 | 21 | 1 |
| A. Implicit choice | 10 | 18 | 1 | 18 | 2 |
| B. Adapter choice | 10 | 18 | 1 | 18 | 2 |
| C. Fixed proof | 10 | 21 | 0 | 18 | 1 |

I also ran the file sets through the TypeScript checker and analyzed the four-file candidate using `package-surface`. Its input selected exactly `layout.ts`, `spacing.ts`, `glyphs.ts` and `units.ts`. To reproduce the membership in that tool, use a workspace root containing those nine files and a `pnpm-workspace.yaml` with `packages: []`. The candidate definition is plain data.

```json
{
  "name": "core",
  "include": ["layout.ts", "spacing.ts", "glyphs.ts", "units.ts"]
}
```

The analyzer groups all remaining files in the same directory into one outside owner in this example. The same boundary counts can be derived by hand from the import statements. For a measurement independent of that CLI, `measure` in Section 6 returns incoming and outgoing counts. The remaining pairs with both endpoints in the core give the internal count. To obtain B from the final graph, add the pair `("print", "preferences")`.

| Observation for the four-file core | A | B | C |
|---|---:|---:|---:|
| Incoming file pairs | 3 | 3 | 3 |
| Internal file pairs | 4 | 4 | 4 |
| Outgoing file pairs | 1 | 0 | 0 |
| Outside files reachable from the core | 2 | 0 | 0 |
| Cyclic components in the two-owner graph | 1 | 0 | 0 |
| Cyclic components in the original file graph | 0 | 0 | 0 |

There are two instructive negative results here. Inspecting output only at size 12 would miss the change in print position. Comparing only the core boundary would miss the changed policy even with perfect import resolution. The B and C file pairs incident to the core are identical. Their caller expressions differ, and their outside-to-outside dependencies differ.

There is also a precise limit to the behavior claim for A and B. Both host operations produce the same measured values and read counts for both inputs. The signature of `layout` has changed. If other callers had been promised a zero-argument API, this would be a breaking interface change. A real review would have to establish who those callers are. Preserving a pair of application operations and preserving an exported library contract are different obligations.

## 8. What a static analyzer has to retain

The experiments used one edge per ordered file pair because that is sufficient to study ownership. The operation we ultimately wanted to change was a single call to `staffSpace`. If we discard the original evidence after building the file graph, a maintainer has to rediscover the call manually.

A useful implementation starts with one record per observation. A compact file relation, a declaration graph, a consumer list and a comparison between assignments can all be derived from it. The following TypeScript is an illustrative internal representation for a static analyzer. It assumes a fixed source revision and statically analyzable TypeScript files. It is not a serialization contract for a particular tool.

```ts
type Location = { file: string, line: number, column: number }
type Declaration = Location & { name: string }

type Observation = {
  at: Location
  owner?: Declaration
  specifier?: string
  directFile?: string
  requestedName?: string
  definition?: Declaration
  form: "reference" | "forward" | "load" | "sideEffect" | "unusedBinding"
  binding: "type" | "value" | "unknown"
  position: "type" | "expression" | "module"
  resolution: "source" | "library" | "asset" | "unresolved" | "computed"
  test: boolean
}
```

Why keep both `directFile` and `definition`? Suppose a library entry point exposes an implementation from a second file.

```ts
// public.ts
export { layout as positionNotes } from './layout.ts'

// client.ts
import { positionNotes as arrange } from './public.ts'
const result = arrange(12)
```

The immediate dependency is `client.ts → public.ts`. The requested export is `positionNotes`. The name used in the client is `arrange`. The implementation is `layout.ts#layout`. All four facts matter. A package migration must rewire the public entry point. A change to the calculation requires the implementing declaration. A search for the text `layout` in the client would find nothing.

The [TypeScript compiler API documentation](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API) describes how a program and its checker associate syntax nodes with symbols. The analyzer can use that identity to distinguish an imported alias from a parameter of the same spelling. Resolving a specifier to a file is a separate operation. It requires the importing project's compiler settings, including base directories, aliases and package resolution rules. Two applications in a monorepo can legally use the same alias prefix for different directories.

### From a use site to the smallest movable declaration set

Imagine `layout.ts` contains both the pure function from version B and a named `layoutForEditor` wrapper that imports preferences. The file graph still has a dependency on settings. The trace starting at `layout` should contain only its own named requirements. A trace starting at `layoutForEditor` should additionally contain the settings lookup.

A declaration trace assigns each reference to its enclosing declaration, then follows bound definitions from a selected root. Keep same-file dependencies in this graph, even though they disappear from the graph of files. The private helper one wants to move often lives beside the requested function.

```text
pending = [requested_declaration]
visited = empty set
while pending is nonempty:
    d = take one declaration
    if d is already visited:
        continue
    mark d visited
    for observation in references_owned_by(d):
        retain observation as evidence
        if observation has a bound definition:
            add that definition to pending
        otherwise:
            record where the trace stopped
```

This computes a transitive closure of observed lexical references. An implementation must also expose what the trace excludes. Top-level registration, a mutable global, a side-effect import and an inferred type in a public signature can still affect an extracted module. Code that accepts an argument and calls a method on it may depend on a substantial runtime implementation the trace never sees. The closure is a proposed starting set for extraction. An isolated compile and a consumer test provide stronger evidence.

### Different graphs for type requirements and execution requirements

A reference to a type is a genuine requirement for some consumers. A package can compile in the monorepo and emit a declaration referring to an application-only path. A JavaScript bundle might still load successfully because that particular type annotation disappeared. A separate consumer compiling the public declarations would fail.

For this reason a robust report should distinguish a type-only binding from a value binding used in a type expression. For example, `import type { Scale }` is explicitly type-only. The `Scale` in `type S = typeof Scale` can refer to a value imported by an ordinary import. The occurrence is in a type position, but the import may be retained depending on compiler settings and subsequent processing.

For source questions, inspect at least two projections. The first includes types, tests flagged separately, and module-only observations. The second excludes type-only bindings and test files before computing reachability. Filters applied only to a table after graph construction will not remove paths already used to compute an SCC. For actual shipping questions, run the intended compilation, declaration emit or bundle analysis. Label the result with the entry point and build conditions.

### Incompleteness must remain visible

For a literal dynamic import the scanner may know the module but not the names eventually accessed through a callback. A namespace access with a computed property can have the same limitation. For a computed module path the destination itself may be unknown. A tool should distinguish the last case from a reference to a known third-party library that is intentionally outside the source inventory.

The asymmetry is important. A scanner can report an unresolved import from inside a proposed package as an unknown outgoing requirement. An unresolved import in an outside file cannot generally be assigned to the proposed package's incoming set. A report with zero known consumers therefore needs supporting evidence about resolution coverage. In a project with unresolved aliases, it is particularly risky to delete an export based on an empty list.

For a saved candidate I would retain the source revision, file inventory, expanded membership, dependency kinds included, grouping function and unresolved observations. That makes it possible to explain why a later run changed. Editing a glob can produce a new graph between owners even when no code has changed.

## 9. Can the computer find a better grouping?

There are two independent choices in an automatic decomposition. The first is the evidence the algorithm receives. The second is what the algorithm rewards. An improvement in either choice cannot compensate for an entirely missing product requirement.

### Search-based clustering

In the [Bunch work by Mancoridis and colleagues](https://ieeexplore.ieee.org/document/792498), the input is a graph of module dependencies. A candidate solution partitions its nodes into subsystems. The system scores assignments using a measure called Modularization Quality, or MQ. The objective rewards relationships within groups and penalizes excessive relationships across them. The original work describes search methods including hill climbing and genetic algorithms.

A hill-climbing step can be explained without committing to one version of MQ. Start from an assignment. Enumerate a neighborhood of legal moves, such as moving one module to another subsystem. Score the alternatives, adopt an improvement and repeat until the chosen search makes no further progress. The outcome can depend on the starting assignment and the allowed moves.

The score program used a simpler objective, the number of crossing pairs. It is **not** Bunch's MQ. The distinction matters. Minimizing crossing edges without constraints has an uninteresting solution if every file may belong to one group. The cut is then zero. Our experiment avoided that result by fixing a root and leaving the two consumers, inspector and client outside. The literature on constrained partitions studies other requirements such as block sizes and acyclicity.

[Zanetti and colleagues](https://www.sg.ethz.ch/publications/2014/zanetti2014automated-software-remodularization/2014_Modularity_1.pdf) give a particularly concrete example of software remodularization. They consider moving Java classes between packages while preserving the underlying dependency network, using a probabilistic model influenced by neighboring nodes. Their study covered 39 Java projects. The fixed-dependency assumption matches the distinction we used above. It is appropriate for investigating ownership changes. The move that finally isolated our calculation required changing a dependency, which is outside that restricted search space.

### Recovery for comprehension

[ACDC, by Tzerpos and Holt](https://staff.cs.upt.ro/~ioana/arhitrec/acdc.pdf), pursues a different goal. A maintainer needs recognizable subsystems. The algorithm uses recurring subsystem patterns, including support libraries and subgraphs organized around a dominant entry. A useful decomposition for understanding a program may retain a group because it has a recognizable role even if another assignment has a marginally better structural score.

A related discovery method starts from clients rather than from the density of imports inside a proposed group. Suppose two independent operations both assemble the same set of components. Each component imports one lower-level service, and the components never import one another. A clustering method that looks chiefly for dense internal edges has little evidence for grouping those components together. The repeated pattern of incoming uses can still be strong evidence for a common composition API.

For our example, the intersection of the files reached by editor and print in version A contains the calculation, its helpers, preferences and http. The intersection identifies shared implementation. It does not distinguish intended common behavior from shared infrastructure. Version C removes preferences and http from the intersection even though those two files are still needed by the application. Repeating the intersection after an edit is one way to test whether the change separated common arithmetic from application policy.

### What empirical work says about the input graph

[Lutellier and colleagues](https://jgarcia.ics.uci.edu/wp-content/uploads/archdeps_icse_seip_2015.pdf) compared nine variants of six architecture recovery techniques. They studied the effect of using more precise symbol dependencies in place of include dependencies. They also describe the effort of developing a reference architecture for Chromium in collaboration with its developers.

Two findings deserve to be held together. Symbol dependencies generally improved recovery accuracy in that study. Overall accuracy remained low. The first finding supports investment in accurate dependency extraction. The second argues for validating a proposed grouping against known consumers and developer knowledge. The study concerned the systems and dependency representations it tested. It does not provide a numerical prediction for a TypeScript monorepo.

The reference decomposition itself is a research decision. A package layout optimized for independent deployment may differ from a decomposition intended for onboarding. A team comparing two algorithms should first agree about which entities are in scope, whether there is a hierarchy, what counts as a correct association and how ambiguous ownership is recorded. Otherwise the score can reflect disagreement about the question.

### History adds a different relation

[Zimmermann and colleagues' ROSE work](https://www.st.cs.uni-saarland.de/papers/icse2004/) mined version histories to recommend additional locations that developers might need to inspect during a change. This can surface relationships with no import between the affected files. If two callers repeatedly change their copies of an offset or rounding convention in the same commits, the common decision may belong in one implementation.

Co-change evidence needs interpretation. A repository-wide formatter changes unrelated files together. A generated file can change whenever its source changes. A sequence of small commits may divide one feature across several transactions. A maintainer should inspect the actual diffs and ask whether a common decision explains the association. Combining source relations, change history and an independent consumer example is much more informative than giving every edge the same meaning.

## 10. What can a virtual refactoring predict?

A reviewer asks, “What breaks if we move this function?” The answer depends on which transformation the tool simulates. We can make the question precise by specifying the current dependency relation `E`, the current ownership map `m`, the proposed relation `E′` and the proposed map `m′`.

| Proposed operation | Ownership | Dependency evidence | What the comparison can show |
|---|---|---|---|
| Group existing files into a hypothetical package | Change `m` to `m′` | Keep `E` fixed | Which pairs cross the new boundary and which group cycles appear |
| Move a declaration into its own module | Assign the declaration to a new owner | Preserve its lexical uses, model new import relationships | Which named dependencies would need to be expressed across files |
| Supply the staff size as a value | Application and core can keep the same owners | Replace a settings use in layout with uses in the callers | Whether the path to settings still starts inside the calculation |
| Perform the edit and recompile | Extract ownership again | Obtain new facts from the edited source | Whether the predicted relationships agree with actual resolution and typechecking |
| Exercise a print workflow | Observe running components | Record calls, values and effects for a specified workload | Whether that execution meets the stated policy |

The first operation has an exact answer under its assumptions. Every induced owner pair can be calculated from the original evidence. The second requires a model of declaration movement. Moving a function out of a file can turn a same-file helper into a new import. It can also require exporting a previously private type. Simply renaming a node in a file graph misses both effects.

The third operation is a proposal about a changed program. In version B we removed `layout → preferences` and introduced `print → preferences`. The editor already had a relationship with preferences. A model that counts only changed file pairs misses the additional use in the editor. It also cannot know whether the caller evaluates the preference once or twice, at what time it reads the value, or whether a cached value can become stale.

### Impact analysis and the direction of traversal

[Arnold and Bohner's framework](https://www.cs.purdue.edu/homes/xyzhang/spring07/Papers/00366933.pdf) distinguishes the starting set of a change, the estimated set of affected objects and the set found to be affected in practice. That distinction is useful when a dependency viewer labels a result “impact.”

Suppose the requested change is to make `layout` accept its size explicitly. Begin with the declaration of `layout`. Follow incoming references to identify callers that might require edits. In the example the two callers are editor and print. In contrast, following outgoing edges identifies the helpers and services required to implement the calculation. These traversals answer different questions. For the migration task the inspector is especially revealing. It consumes the proposed package through `units` but never calls `layout`. Changing the layout signature alone provides no reason to change the inspector's code.

We can quantify that distinction in the example. Define the review target as the outside files that need a call-site edit to supply the new argument in the A-to-B change. A package-level estimate includes editor, print and inspector. The actual two caller edits are in editor and print. On this defined task, precision is `2/3` and recall is `2/2`. Selecting direct uses of the changed declaration identifies both files and excludes the inspector. These tiny numbers explain the definitions. They are not an accuracy estimate for other projects.

Change the task to moving the physical path of the unit conversion function, and the inspector becomes a relevant consumer. Change it to reviewing visual consequences of an altered rounding rule, and the files requiring a source edit are a poor reference set for judging which product surfaces require visual testing. A prediction should always name the kind of impact and its unit.

### What the available tools actually implement

The following comparison uses documented workflows. Only the TypeScript case study and the Python enumeration were executed for this report. The other rows describe documented features. A capability named in one row is not a claim that another product lacks it.

| Implementation | Unit or mapping | Concrete operation | Question to ask with it |
|---|---|---|---|
| [LDM in the 2005 paper](https://web.cs.wpi.edu/Research/trg/public/papers/Sangal_LDM_oopsla05-dsm.pdf) and [Lattix Architect](https://docs.lattix.com/lattix/whyUseLattixArchitect/Architecture_based_Re-engineering.html) | Hierarchical subsystems and a dependency matrix | Reorder and regroup elements, recalculate aggregate dependencies and examine alternative architectures | If I put these source entities together, which outside groups depend on them? |
| [Sonargraph virtual models](https://eclipse.hello2morrow.com/doc/standalone/content/using_virtual_models.html) and [refactoring simulation](https://eclipse.hello2morrow.com/doc/standalone/content/simulate_refactorings.html) | Parsed model with proposed changes recorded separately | Evaluate proposed moves, renames and deletions without immediately editing the parsed program | Which proposed structural repair changes the measured relationships? |
| [JITTAC](https://actool.sourceforge.net/) | Intended Java architecture with mapped source entities | Compare source dependencies with expected edges and give feedback as the developer edits | Which observation is inconsistent with this design? |
| [ArchUnit](https://www.archunit.org/userguide/html/000_Index.html) | Java classes grouped by package pattern or a custom `SliceAssignment` | Assign classes to slices and test dependency or cycle rules | Can I enforce a conceptual grouping before the package tree matches it? |
| [dependency-cruiser](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md) | JavaScript or TypeScript modules matched by selectors | Check direct dependency rules or use reachability for indirect relationships | Is there still a path from the calculation to a settings module? |
| [Nx](https://nx.dev/docs/features/enforce-module-boundaries) | Projects with tags | Restrict the tags of permitted dependency targets | After extraction, which workspace projects may depend on the new library? |
| [Import Linter](https://github.com/seddonym/import-linter/blob/main/docs/contract_types/layers.md) | Python modules organized into layers | Test dependency direction and independence between siblings | Can one implementation layer reach an upper layer? |
| `package-surface` candidate analysis in this experiment | Selected TypeScript source files and bound names | Compute incoming, internal and outgoing evidence, trace declarations and compare two selections | Which references would have to be addressed to make this particular package feasible? |

Three especially useful distinctions emerge from the implementations.

**A slice can exist without a directory.** In ArchUnit's documented customization mechanism, a function maps each analyzed Java class to a slice identifier. Two classes assigned the same identifier are grouped, even when their physical packages differ. The mapping can also ignore classes. An investigator should count ignored classes when reasoning about completeness. A cycle rule over a selected subset makes a statement about that subset.

**An editable model can retain alternatives.** Sonargraph distinguishes the parsed model from models containing proposed resolutions. This is useful when a reviewer wants to compare several possible repairs of one issue. The reviewer still needs to inspect the expected source edits and test the resulting program. The virtual model answers questions about the entities and relationships it represents.

**Architecture tests can preserve a decision after discovery.** A directory filter is a reasonable implementation of a rule once the directory faithfully represents responsibility. Before the extraction, a temporary mapping can be more accurate. After the move, a project-tag rule can express a coarse policy, while a module reachability rule can prevent an indirect path to settings. Choose the simplest rule whose failure identifies the original decision and gives the developer a useful location.

## 11. A repeatable procedure for deciding what to extract

Begin with a pair of real uses that should share a decision. For the score program the editor and print command agree about note positions under a fixed size but may disagree about where the size comes from. That sentence is the initial design. It tells us which variation to permit and which convention to centralize.

**Specify the independent use.** Write a small consumer with explicit inputs, expected output and permitted dependencies. State whether the requirement concerns compiling declarations, loading an entry point, performing an operation, or all three. If it is about the running operation, identify observable effects such as a settings read.

**Extract the smallest relevant evidence.** Start with the two entry points and follow their actual requirements. Inspect shared dependencies and the dependencies unique to each. Compare at least two plausible memberships. Record the units of every count and inspect the references behind the largest discrepancies. Avoid treating a whole application directory as the default public API.

**Test necessity before optimizing.** Search for a concrete path from every mandatory root to each prohibited responsibility. If such a path is real under the intended dependency relation, regrouping alone cannot satisfy the requirement. Find the operation that could accept a smaller input, own a convention or delegate an application-specific choice to a caller.

**Compare the intended and observed design.** Write down the groups, their membership rules and the relationships you expect. Distinguish required, allowed and forbidden relationships. Inspect surprising evidence and missing relationships together. The missing print-to-settings relationship in the initial program helped explain why layout had acquired that responsibility.

**Separate migration from policy.** Make the smallest change that preserves the agreed behavior for existing callers. Test that intermediate version. A subsequent change can introduce a new policy under a separate acceptance criterion. Version B is valuable precisely because it gives the team a point at which to review the structural change without also accepting a new print specification.

**Test the proposed public surface in isolation.** Compile a consumer against the exported declarations, package only the intended entry points and run the operation without starting the host. Record the effects and outputs that establish success. An empty list of known provider imports does not establish that no global setup is required.

**Make the conclusion durable.** Record one relationship rule and one behavior test that would fail if the original problem returned. For this example, prohibit reachability from the layout implementation to host settings, and assert that printing at the fixed proof size neither reads preferences nor changes positions when the editor's size changes. An editor test should still show that its own position changes when its preference changes. Those tests protect different decisions.

### What I would add to a candidate analyzer next

The strongest next addition would be a **path explaining a failed independent-use requirement**. Given mandatory roots, a forbidden set and a selected relation, perform a multi-source breadth-first traversal. Store the predecessor observation when each file is first discovered. If a forbidden file is reached, follow those predecessors back to a root. The result is a shortest witness in number of edges under the selected model. It need not be the least costly place to intervene.

The simplest alternative is to print the intersection of reachable files with the forbidden set. That is enough for a pass/fail check. It leaves the developer to reconstruct how the file became reachable. The extra predecessor information would let a tool connect `layout` to `staffSpace` and then to `readSize`, showing exactly which declaration or module load supplied each step. The implementation should retain module-only steps and show where symbol resolution ended.

A second addition would be an explicit expected-relationship model over several named groups, using the same observations. That would permit a real reflexion comparison. It should report uncovered entities and overlapping assignments before showing a conformance result. I would postpone automatic cluster ranking until there are several reviewed examples of which suggestions were useful. The score example demonstrates that a uniquely optimal structural answer can still fail a necessary product requirement.

The important outcome of the investigation is a more precise statement of the original question. We can propose a package before creating its manifest. We can sometimes prove, from one dependency path, that no assignment of the existing files will work. We can then change the responsible operation and test it. The difference between the two print implementations shows why the final test must observe the consumer whose behavior motivated the package.

## References and reading paths

For the shortest route to the central idea, read Parnas on responsibility, Murphy and colleagues on mappings, and Sangal and colleagues on interactive regrouping. For a quantitative follow-up, read the Bunch and ACDC papers together, then the comparison by Lutellier and colleagues. The publisher pages and samples below locate particular textbook chapters. The paper links support the historical and empirical claims.

### Module design, views and textbooks

- [David L. Parnas (1972), On the Criteria To Be Used in Decomposing Systems into Modules](https://www.cs.lafayette.edu/~gexia/cs301/resources/parnas.html). Read the competing keyword-in-context designs and the conclusion on choosing what each module should hide.
- [David L. Parnas (1979), Designing Software for Ease of Extension and Contraction](https://www.cs.tufts.edu/~nr/cs257/archive/david-parnas/extension.pdf). Section D on uses distinguishes correctness requirements from call syntax and motivates independently usable subsets.
- [Felix Bachmann, Len Bass and Robert Nord (2007), Modifiability Tactics](https://resources.sei.cmu.edu/asset_files/TechnicalReport/2007_005_001_14858.pdf). The SEI report connects coupling, cohesion and the cost of a modification. Start with sections 3, 5 and 6.
- [Len Bass, Paul Clements and Rick Kazman, Software Architecture in Practice, fourth edition](https://www.informit.com/store/software-architecture-in-practice-9780136886099). Chapter 8 treats modifiability through scenarios, tactics and review questions.
- [Mark Richards and Neal Ford, Fundamentals of Software Architecture, second edition](https://www.oreilly.com/library/view/fundamentals-of-software/9781098175504/ch03.html). Chapter 3 connects granularity, cohesion, coupling and connascence.
- [Philippe Kruchten (1995), Architectural Blueprints — The 4+1 View Model of Software Architecture](https://www.kiv.zcu.cz/~brada/files/aswi/cteni/kruchten1995four-plus-one-views.pdf). Compare logical and development views before attaching either label to a package diagram.
- [Paul Clements and colleagues, Documenting Software Architectures — Views and Beyond, second edition](https://www.informit.com/store/documenting-software-architectures-views-and-beyond-9780132488594). Chapters 1 and 2 cover module views and separate the decomposition, uses and layered styles.
- [Views and Beyond, publisher’s sample pages](https://www.informit.com/content/images/9780321552686/samplepages/0321552687.pdf). The overview distinguishes module, component-and-connector and allocation structures.

### Source interpretation and architecture reconstruction

- [Gail C. Murphy, David Notkin and Kevin Sullivan (1995), Software Reflexion Models](https://www.cs.ubc.ca/~murphy/papers/rm/reflexion_model_fse95.pdf). The NetBSD and Excel cases explain how an explicit mapping supports repeated comparison of design and source relations.
- [Rick Kazman, Liam O’Brien and Chris Verhoef (2003), Architecture Reconstruction Guidelines, third edition](https://www.sei.cmu.edu/library/architecture-reconstruction-guidelines-third-edition/). The SEI account of Dali explains the reconstruction of architectural representations from an implemented system.
- [Kim Mens, Tom Mens and Michel Wermelinger (2002), Supporting Software Evolution with Intentional Software Views](https://soft.vub.ac.be/Publications/2002/vub-prog-tr-02-10.pdf). The SOUL example uses alternative descriptions of a concern to detect inconsistencies.
- [Tom Tourwé, Johan Brichau, Andy Kellens and Kris Gybels, Induced Intentional Software Views](https://soft.vub.ac.be/Publications/2003/vub-prog-tr-03-16.pdf). Examines deriving a description from examples and the difference between explicit membership and rules.
- [Robert S. Arnold and Shawn A. Bohner (1993), Impact Analysis — Towards a Framework for Comparison](https://www.cs.purdue.edu/homes/xyzhang/spring07/Papers/00366933.pdf). The framework divides the change-analysis problem into explicit sets, including estimated and actual impact.
- [Thomas Zimmermann, Peter Weißgerber, Stephan Diehl and Andreas Zeller (2004), Mining Version Histories to Guide Software Changes](https://www.st.cs.uni-saarland.de/papers/icse2004/). ROSE uses historical change transactions to recommend further locations for inspection.

### Matrices and graph algorithms

- [Donald V. Steward (1981), The Design Structure System](https://doi.org/10.1109/TEM.1981.6448589). An engineering-management treatment of the ordering and interdependence of design work. DOI 10.1109/TEM.1981.6448589.
- [Steven D. Eppinger and Tyson R. Browning, Design Structure Matrix Methods and Applications](https://mitpress.mit.edu/9780262528887/design-structure-matrix-methods-and-applications/). A book-length treatment of matrices for product, process and organizational design.
- [Neeraj Sangal, Ev Jordan, Vineet Sinha and Daniel Jackson (2005), Using Dependency Models to Manage Complex Software Architecture](https://web.cs.wpi.edu/Research/trg/public/papers/Sangal_LDM_oopsla05-dsm.pdf). Sections 2 and 3 explain the matrix convention, Java dependencies and interactive regrouping in LDM.
- [Robert Tarjan (1972), Depth-First Search and Linear Graph Algorithms](https://www.cs.cmu.edu/~cdm/resources/Tarjan1972-sccs.pdf). The original algorithmic treatment of strongly connected components and its linear bound.
- [Orlando Moreira, Merten Popp and Christian Schulz (2020), Evolutionary Multi-Level Acyclic Graph Partitioning](https://eprints.cs.univie.ac.at/6514/1/Evolutionary.pdf). Figure 1 illustrates a cyclic quotient of an acyclic input in a scheduling application.

### Automated recovery and remodularization

- [Spiros Mancoridis and colleagues (1999), Bunch — A Clustering Tool for the Recovery and Maintenance of Software System Structures](https://ieeexplore.ieee.org/document/792498). Section 2 frames clustering as search over partitions, scored with Modularization Quality.
- [Vassilios Tzerpos and R. C. Holt (2000), ACDC — An Algorithm for Comprehension-Driven Clustering](https://staff.cs.upt.ro/~ioana/arhitrec/acdc.pdf). The subsystem patterns provide a different objective for recovery, including support libraries and dominators.
- [Marcelo Serrano Zanetti and colleagues (2014), Automated Software Remodularization Based on Move Refactoring](https://www.sg.ethz.ch/publications/2014/zanetti2014automated-software-remodularization/2014_Modularity_1.pdf). A concrete study of changes in class membership using a dependency network and a probabilistic move model.
- [Thibaud Lutellier and colleagues (2015), Comparing Software Architecture Recovery Techniques Using Accurate Dependencies](https://jgarcia.ics.uci.edu/wp-content/uploads/archdeps_icse_seip_2015.pdf). Compares symbol dependencies with include dependencies and discusses the difficulty of constructing a reference decomposition.

### Tool documentation and practice

- [JITTAC project documentation](https://actool.sourceforge.net/). An Eclipse implementation with explicit design nodes, interactive mapping and immediate consistency feedback.
- [Lattix Architect, Architecture Based Re-engineering](https://docs.lattix.com/lattix/whyUseLattixArchitect/Architecture_based_Re-engineering.html). Describes evaluating alternative structures in an architectural editor and recalculating dependencies.
- [Sonargraph, Using Virtual Models for Resolutions](https://eclipse.hello2morrow.com/doc/standalone/content/using_virtual_models.html). Explains the distinction between parsed source and separately editable virtual models.
- [Sonargraph, Simulating Refactorings](https://eclipse.hello2morrow.com/doc/standalone/content/simulate_refactorings.html). The manual distinguishes a proposed refactoring from its application to source.
- [ArchUnit User Guide](https://www.archunit.org/userguide/html/000_Index.html). See the slices section for custom class assignments, ignored classes and cycle checks.
- [dependency-cruiser, Rules Reference](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md). Describes source and target selectors, forbidden rules and reachability tests for JavaScript and TypeScript.
- [Nx, Enforce Module Boundaries](https://nx.dev/docs/features/enforce-module-boundaries). Project tags and dependency constraints express a policy over a project graph.
- [Import Linter, Layers contracts](https://github.com/seddonym/import-linter/blob/main/docs/contract_types/layers.md). Shows directional constraints between Python modules and sibling independence.
- [TypeScript, Using the Compiler API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API). The program, checker and symbol examples explain why token spelling alone cannot identify a binding.
- [Martin Fowler, Refactoring](https://refactoring.com/). The definition ties refactoring to the preservation of observable behavior.
