---
title: "F12-OS - When a faster sine stores the same sample"
tags: [project, glimmung, audio, performance, wasm]
type: project
status: measured
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When a faster sine stores the same sample

Select Glass for the body of an instrument in Noise, the synthesizer
on the Framework Laptop 12. Select Sleep as its movement. The processor
has to calculate six long ringing notes. Each has a slightly different
left and right channel. On one of our tests, the complete worker job
fell from 484.2 to 217.1 milliseconds. How did we change the arithmetic
and still return exactly the same samples?

> [!summary]
> The release calculated two channels together. It estimated a range
> for each fast answer and repeated uncertain calculations with the
> original sine. All four timed warm pairs matched. Their median ratio
> was 2.216. An independent test compared the first single-precision
> stores before any filtering could hide a discrepancy.

## Which clock matters?

Noise builds the score and its sounds in a Web Worker. A worker is a
separate execution context that can compute while the page responds to
input. A request names a head, body, legs, movement and seed. The head
makes the initial sound, the body rings, and the legs determine the
acoustic space. A seed fixes the sequence of random choices. Changing
it can alter both the amount of work and the samples. Comparing different
seeds across builds would give us no test of equality.

The output has 48,000 stereo frames per second. Glass first calculates
96,000 pairs per second. A filter removes energy that cannot be retained
at the lower sampling rate. This is one reason why testing the returned
file alone is insufficient. In the original experiment, two internal
single-precision values differed even though the final stereo packets
were identical.

    score and seed -> note -> two phases -> eight sine sites per lane
                                  ^                     |
                            next increment         float store
                                                         |
                                 joint <- filtered stereo note
                                   |
                           space, master, envelopes -> worker reply

The feedback in the upper part of this drawing is important. Phase
is the accumulated angle. A step needs the previous angle. The right
channel never needs the current left angle. A two-lane WebAssembly
instruction can advance the two channels together. The preparation
still draws left detuning and phase before right detuning and phase.
Changing that order changes the instrument.

## A boundary learned from a wrong answer

Consider the exactly representable single-precision values 1 and
1 + 2^-23. The midpoint is 1 + 2^-24. If an approximation falls just
below this midpoint, the true answer might still lie just above it.
Most of the digits could agree and the stored values would differ.

The worker computes a value x and an absolute uncertainty e in double
precision. It rounds x-e and x+e to single precision. Conversion is
monotone. If both endpoints give the same bits, every intermediate
answer in the interval has the same rounded value. Comparing the bits
also distinguishes positive and negative zero. If either channel is
uncertain we run the original sine expression for both channels.

The two evaluations read the same immutable inputs. The phase increments,
gain updates and random draws happen only once. A retry has no effect on
the following step. This is why the method is local to Glass. In a filter
that feeds an approximate output back into the next calculation the
error would need a different analysis.

## Why the quiet end was expensive

The fast sine subtracts an integer multiple of pi and evaluates a
degree-19 polynomial on the reduced argument. The high and low pieces
of pi avoid discarding the small residual at large angles. The uncertainty
also has to account for a modulator changing the angle of another sine.
The magnitude of the derivative of sine never exceeds one, so changes in
its input can be bounded before weighting the result.

Our first release candidate allowed uncertainty to grow with phase.
But the note also fades. Around smaller values the representable floats
are closer together. Keeping the error allowance large while reducing
the amplitude forced repeated work at the end of the note.

The revised guard multiplies the uncertainty by the same decay factors
and attack and release ramps that reduce the signal. It also uses a
two-lane test and inlines the expression. The change from 1.551 to
2.216 times the earlier throughput includes all three changes. We cannot
assign the difference to the decay calculation alone.

The argument in F12-GLASS design 02 assumes the host sine differs from
mathematical sine by at most 2^-48 in absolute value. JavaScript supplies
no universal promise of that precision. The bound on phase also matters.
At or above 32768 radians we keep the reference result. This is a tested
release for the current runtime with an explicit numerical premise.

## Measure the job that the listener requested

The control was the worker from revision 1bba3c5. We timed requests
through the browser on generation 10. A warm miss means the worker
already exists but must synthesize the new recipe. We discarded the
first pair from the warm statistic and alternated the order of the two
workers. Each pair used the same seed and controls.

| Seed | Prior worker ms | Guarded worker ms | Ratio |
|---|---:|---:|---:|
| 7921 | 557.3 | 242.9 | 2.294 |
| 7922 | 518.0 | 276.7 | 1.872 |
| 7923 | 484.2 | 217.1 | 2.230 |
| 7924 | 513.0 | 233.1 | 2.201 |

Divide each old time by its partner. The median of those four ratios
meets the target even though seed 7922 misses it. The first pair took
869.4 and 675.6 ms. It is one observation of startup. A user who
replays a cached sound may avoid this computation entirely.

## Check the two places where equality matters

Read `book/kern/devloop/host/noise/glass.h` at glassValue and glassRetry.
The audit builds a temporary worker with GLASS_AUDIT. At each high-rate
store it computes both expressions and traps if the retained bits differ.
The outer test compares final channels and animation envelopes against
the old asset. Across 58 cases, all 26 movements, the pitch dial and all
seven joints, 5,333,717 output frames passed. A separate release suite
passed all 65 cases.

Run `scripts/13-pairs.py` in the F12-GLASS ticket with
`notes/hw-runs/2026-12-28-gen10-glass-scaled.txt` as its argument.
Expect a median near 2.216. The script checks the differences in the
saved packets. To retest the arithmetic on another system run
`scripts/11-audit.sh` from the repository root with the compiler-toolkit
checkout. Neither test measures when the first sound reaches a speaker.

Generation 10 ran the two competing worker files as temporary assets.
The integrated application on generation 11 includes the same guarded
expression and a further change to deliver an optional early packet.
Its end-to-end timing is a separate experiment.
