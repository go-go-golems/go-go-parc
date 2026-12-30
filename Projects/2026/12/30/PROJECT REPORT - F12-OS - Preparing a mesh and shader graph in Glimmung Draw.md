---
title: Preparing a mesh and shader graph in Glimmung Draw
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: a97cf342172c8654365587619876a16a4072f3ce
ticket: F12-COMPOSITION
---

# Preparing a mesh and shader graph in Glimmung Draw

A program running on Glimmung can draw an indexed mesh and then apply a fragment shader to the resulting image. An indexed mesh supplies vertex positions and a list of indices that select the three vertices of each triangle. A fragment shader computes the colour of each output pixel. Combining these operations requires temporary pixel storage, an ordering between GPU operations and a way to identify the inputs that change each frame.

This report describes the second implementation milestone of F12-COMPOSITION. The public graph builder still runs in a client. The Draw service now prepares the ordered operations and owns the intermediate images. A test on the Framework Laptop 12 measured the resulting pixels before and after Draw released its graphics context. An independent host test measured how many requests a client sent.

## Two operations and one dependency

The laptop test in `scripts/11-graph.py` uses the following construction. The JavaScript function executes locally to build a description. The service receives only data.

```js
const { graph, prepare } = bench.composition()
const plan = graph("probe", g =>
  g.glsl("ink", { light: "$light" }, [
    g.mesh("ordered", "$packet")
  ])
)
```

Read the inner call first. The indexed program named `ordered` accepts a binary packet supplied on every frame. Its result is a temporary image. The outer call declares that the shader named `ink` reads this image and binds the frame parameter `light` to the uniform of the same name. A uniform is constant across one drawing. The dollar sign denotes a binding to resolve when executing a frame.

The program table supplies the shader text and the sampler list. A sampler gives the shader a named view of an input image. In this case the only sampler is `body`. The shader normalizes the pixel coordinate by the output size and scales the sampled colour.

```glsl
#version 460
uniform float light;
uniform vec2 size;
uniform sampler2D body;
out vec4 colour;
void main(){
    vec3 s = texture(body, gl_FragCoord.xy/size).rgb;
    colour = vec4(s*light,1.);
}
```

The destination is a window surface lent by its owner. Lending allows the renderer to map its storage. Window surfaces can also be used off screen, as they are in this test. The client calls `await prepare(plan, {ink}, w)` once. Each subsequent call to `await job.draw({params:{light,packet}})` sends updated values. The client closes the prepared job before closing the window.

## Service boundary and validation

Previously `js/bench.js` opened a window for each intermediate, lent the window and waited for each operation through the service interface. With three operations the client made three drawing requests. This made the client responsible for allocating storage that no other program needed to see.

The new client performs three kinds of operation over the lifetime of a graph.

| Method on Draw | Frequency | Work |
|---|---|---|
| `prepare` | Once per plan and destination | Validate the graph, compile shaders and allocate private surfaces |
| `frame` | Once per submitted frame | Check the target, bind parameters and execute the ordered passes |
| `release` | Once on explicit close | Drop the prepared record and close its temporary surfaces |

In `js/services/draw/service.js` the receiver reconstructs the declared operations with the same grammar used by the client. Its own local function calls `g.image`, `g.mesh` and `g.glsl` on the received fields. The grammar checks unique names, earlier definitions, extents and the final output. The executable subset here consists of frame-lifetime GLSL passes and the existing ordered mesh program. The grammar also expresses longer-lived transition passes. Those have a separate existing executor.

Draw verifies a local caller, ownership of the target and its lending mode. An ordinary lent XRGB target can receive client GLSL through the existing compiler. XRGB is a packed pixel format with red, green and blue channels and an unused byte. A restricted target requires the authorized producer and its installed program. The restricted path looks up the file in the built-in package registry. A string supplied by the caller cannot select a local file.

The shader painter in `js/drivers/glsl.js` already compiles programs and packs uniform values. Its preparation method uses the compiler's list of uniforms to check the sampler names and calculate the number of components for each declared binding. The frame handler validates those components before starting the mesh. The mesh bytes travel as the final binary argument of the message. Encoding the packet as JSON would require a separate representation of every byte.

## Memory and execution order

Draw allocates one single-picture surface per intermediate and never lends it. A private surface can appear in the diagnostic list of surfaces. A second application that copies the number still cannot use the ordinary Draw request path to read or write it. The mapping check applies even when an earlier operation left the surface in the engine's mapping cache.

Each prepared record belongs to one destination and accepts one active frame. That bound permits an intermediate to be reused by the next frame after the preceding operation finishes. It also limits concurrency for a single destination. A single client request can still issue several command lists. The shader painter divides large pictures into pieces, and the executor awaits the mesh batch’s run promise in `paintRoom` until it completes before the shader samples its result. This implementation does not fuse programs into one GPU command list.

```text
Client                     Draw                            GPU
 prepare  ───────────────► check bindings and allocate
 frame    ───────────────► decode ordered geometry
                            write private picture ────────► render mesh
                            await completion ◄───────────── done
                            sample private picture ───────► shade output
 result   ◄─────────────── return slot and work time ◄──── done
 release  ───────────────► close private picture
```

The allocation identity described in [[PROJECT REPORT - F12-OS - Image ownership and GPU completion in Glimmung]] matters here. A resize can preserve the public window number while replacing its storage. An old prepared graph must be discarded in that case. A different event, the ordinary release of an idle GPU context, removes device mappings while the program and surface allocations can remain valid.

## Host request counts and hardware checks

The host harness `host/mixedtest.mjs` executes the real client and Draw handlers with the rendering work replaced by recorded calls. A pass is one image operation. A request crosses the service boundary. For the host graph, the mesh feeds a mask and a final shader. That shader also reads the mask and an imported image. For N frames, the former client sent 3N drawing requests. The new client sends N frame requests plus one preparation and one release, excluding window setup. At N = 1 these counts coincide. At N = 2 the counts are six and four. The test counts one frame request for three operations, checks the intermediate sizes, and fails immediately if an intermediate is lent. It exercises a missing grant, an owner change, a replaced allocation and partial allocation failure. Failure of the second allocation must close the first one.

On the F12 the output has 64 × 40 pixels. The triangle has perpendicular sides of 32 and 24 pixels. Its expected area is 32 × 24 / 2 = 384 pixels. The rest of the image contains 2,560 − 384 = 2,176 background pixels. The packet clears the target to `0x202020`, decimal 32 in each colour channel, and assigns white to each vertex. The script calls `w.fresh()`, then reads the first byte of each four-byte pixel with `w.bytes()`, advancing each row by the supplied stride. The figures are channel codes. Half of 255 is 127.5, observed as 128.

| Light | Triangle intensity | Triangle pixels | Background intensity | Background pixels |
|---:|---:|---:|---:|---:|
| 1 | 255 | 384 | 32 | 2,176 |
| 0.5 | 128 | 384 | 16 | 2,176 |

Between samples, the script waited past Draw's reported idle interval. The engine was open after the first drawing and closed before the second. The cumulative open counter was 2, then 2, then 3. Find the new entry in the script’s during list by comparison with before. The number changes across runs. In this run surface 1283 belonged to Draw, carried no lending flag and disappeared after release. The same handle worked across this change of graphics context. The test did not restart the Draw service or inject a hardware fault.

The motion regression in `host/graphtest.mjs` exercised the existing lowering used by `js/drivers/player.js`. It compared 512,000 pixels across 200 frames from 20 scores and 38 programs. It ran 282 passes and skipped 98 cached passes. This checks the motion arithmetic independently of the hardware experiment.

## Complete device example

The following is the JavaScript evaluated by the test in the local kernels service. Its output is JSON. The vertex coordinates inside the packet are in eighths of a pixel. The final two words pack the indices 0, 1 and 2 into 16-bit fields with one unused field. The idle wait includes a scheduling margin. The test checks the engine state directly afterward.

```js
await (async()=>{
const {graph,prepare}=bench.composition()
const plan=graph("probe",g=>g.glsl("ink",{light:"$light"},
    [g.mesh("ordered","$packet")]))
const ink={samplers:["body"],text:`#version 460
uniform float light;
uniform vec2 size;
uniform sampler2D body;
out vec4 colour;
void main(){
    vec3 s = texture(body, gl_FragCoord.xy/size).rgb;
    colour = vec4(s*light,1.);
}`}
const work=()=>windows.list().filter(s=>s.owner==="draw")
    .map(s=>[s.surface,!!s.lent,s.lastJob])
const w=windows.open(64,40), before=work(), frames=[]
let job, during, rested
try {
    w.lend()
    job=await prepare(plan,{ink},w)
    for (const light of [1,0.5]) {
        if (frames.length) {
            const first=await services.draw.status()
            // The Draw watchdog releases a quiet engine after at most 2 s.
            await sleep(first.rest+100)
            const second=await services.draw.status()
            rested=[first.open,second.open,first.wakes,second.wakes]
        }
        const x=8*32,y=8*24<<16,c=0xffffff
        const packet=new Uint8Array(new Uint32Array([
            0x202020,1,0,frames.length+1,
            3,3,0,0,0,0,0,x,y,c,c,c,65536,2
        ]).buffer)
        const r=await job.draw({params:{light,packet}})
        w.fresh()
        const bytes=w.bytes(), bins={}
        for (let y=0;y<40;y++) for (let x=0;x<64;x++) {
            const i=y*w.stride+x*4, v=bytes[i]
            bins[v]=(bins[v]||0)+1
        }
        frames.push({r,bins})
    }
    during=work()
    rested.push((await services.draw.status()).wakes)
} finally {
    try {await job?.close()} finally {w.close()}
}
return JSON.stringify({before,during,rested,after:work(),frames})
})()
```

## Reproduction and limits

Run `node host/mixedtest.mjs` and `node host/graphtest.mjs` from `book/kern/devloop` on the build host. See `sources/b-mixed.txt` in the F12-COMPOSITION ticket. With the F12 running the indicated revision, run the ticket's `scripts/11-graph.py` from the repository root with its IP address. Keep other GPU clients idle so the graphics context can close. The raw result is `notes/hw-runs/2026-12-30-composition-hw-b3.txt`.

The histogram verifies intensities and area counts. Moving the triangle without changing its area would produce the same counts. The request count establishes a transport reduction for the tested graph. Estimating latency or energy savings would require a timed comparison under matched load. The next application of the prepared interface is a mounted stream that repeatedly changes parameters while retaining the same output allocation.
