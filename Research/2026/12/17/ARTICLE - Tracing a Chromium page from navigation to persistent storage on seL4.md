---
title: "Tracing a Chromium page from navigation to persistent storage on seL4"
aliases:
  - GENODE-010
  - Chromium and Folio on Sculpt
tags: [article, genode, sel4, chromium, blink, v8, operating-systems]
type: article
status: active
created: 2026-12-17
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-005, GENODE-006, GENODE-007, GENODE-008, GENODE-009, GENODE-010, GENODE-011, GENODE-012]
---

# Tracing a Chromium page from navigation to persistent storage on seL4

Chromium committed Amazon's home page in 598 milliseconds. It reported the first visually nonempty paint at 7.396 seconds. At 26.794 seconds the renderer could account for every image in the viewport. More than two minutes later the document fired its load event. By the next inspection the viewport contained seven additional images.

Which measurement tells us when the page worked? A person reading a product description needs the text and photograph. A person saving the page needs the browser to identify the address of the document on screen. A person returning to a saved note after a reboot depends on an entirely different sequence of events, most of which occur outside Chromium.

We built a desktop that lets us observe these sequences independently. On the left, a Genode application called Web embeds Chromium and displays public sites. On the right, Folio displays a collection, edits notes and communicates with small JavaScript services. Both windows run inside Sculpt on the seL4 microkernel. The host runs QEMU with KVM. The experiment uses one virtual CPU and 8 GiB of guest RAM. All the public browsing experiments in this article used temporary profiles without personal credentials.

![Web and Folio at startup, with independent toolbars and an empty library](_assets/genode-010-observed-f8.png)

*Web exposes navigation and a Save action. Folio owns the library and confirmation dialog. The separate windows remain visible throughout the experiment so a change in one can be compared with the state of the other.*

This article follows the work from an input event through Chromium's compositor, across the boundary between the applications and into a file recovered after a cold boot. The experiments use different pages for different questions. Amazon supplies a demanding, variable workload. A controlled site supplies reproducible input and session transitions. A page on genode.org supplies the record we verified on disk. Keeping those results separate matters when evaluating the desktop.

## 1. Which programs ran?

A Genode component receives access to services through sessions. Its parent controls which service may satisfy each request. A protection domain supplies an address space and a context for capabilities, the references through which a component uses objects it has been granted. Sculpt manages the collection of components, their quotas and their connections. seL4 supplies the underlying kernel mechanisms.

A desktop window is a visible interface to some of this state. It tells us little by itself about the number of processes. In the paired experiment both Chromium's browser code and the renderer for the public document run inside Web's protection domain. Folio has its own graphical component. Four other components each host a standalone V8 runtime. A small native component distributes reports. Those are separate lifetimes even though much of the application code is written in JavaScript.

```mermaid
flowchart TD
    subgraph guest["Sculpt on seL4 · paired desktop"]
        subgraph web["Web protection domain"]
            UI["Native toolbar and input"]
            C["Chromium Content and Blink"]
            P["Public page JavaScript in V8"]
            UI --> C
            C --> P
        end
        subgraph folio["Folio protection domain"]
            F["Blink window · local React application"]
        end
        B["js_bus · Report and ROM"]
        S["js_store · V8"]
        M["js_monitor · V8"]
        N["js_notices · V8"]
        E["js_console · V8"]
        FS["Writable collection file"]
        GUI["Genode GUI"]
        NET["Network service"]
        UI -->|offer| B
        B -->|offer and state| F
        F -->|request| B
        B -->|request| S
        S -->|state| B
        S --> FS
        M --> B
        N <--> B
        E <--> B
        C <--> NET
        UI --> GUI
        F --> GUI
    end
    style B fill:#dbeafe,color:#172134
    style S fill:#ccfbef,color:#133d38
```

The diagram describes logical messages. A Report client submits bytes to a service. A ROM client obtains the current content of a named module and can receive a signal when that content changes. For example, Web publishes an offer and Folio observes the current offer. A reader that needs the most recent value may use this directly. A program that needs every transition must also supply sequencing or acknowledgements. A new report can replace the value before a consumer has inspected the old one.

### What it means to use JavaScript throughout a desktop

JavaScript describes a language. V8 implements the language and exposes an embedding API. Blink provides a document, layout, event dispatch and the browser APIs visible to JavaScript running in a page. A standalone service linked to V8 receives the functions that its native host installs. It acquires no document by selecting the same engine as the browser.

Consider a title string. In Web the public page may set `document.title`. At the user's request C++ reads the title through `WebContents`, converts it to UTF-8 and serializes it into a record. A JavaScript function in Folio parses that record and normalizes the string. A storage service sees the title only after a separate command. No JavaScript object survives that traversal by identity. Each recipient owns its data and its heap.

One could put the collection and the public page in a single browser process and exchange references directly. The cost would be a shared failure lifetime and a more complicated authority boundary. The message path lets us restart Web during an edit and test whether the editor and store continue running. The result of that experiment appears in section 7.

For the standalone services and the editor protocol, see [[ARTICLE - Running independent JavaScript services on seL4 with Genode and V8]] and [[ARTICLE - Keeping an HTML editor alive through a storage restart on seL4]].

### Three meanings of a Qt-free build

A dependency claim needs a named artifact. The original Falkon build uses QtWebEngine, whose source distribution includes Chromium. We had already compiled those sources locally. That made it possible to try a new embedder against existing object files before repeating the complete compilation.

| Experiment | What supplied the engine | What the experiment establishes |
|---|---|---|
| Falkon on Sculpt | Source-built QtWebEngine and the Qt application stack | A working comparison browser on the guest |
| Paired Web and Folio | Locally compiled Chromium objects from the earlier build, a new embedder and a private link | Public browsing and application integration without a Qt runtime dependency in the tested deployment |
| Independent GN build | A separate target graph for the necessary Chromium libraries, generated files and resources | Rebuilding this graph was still in progress at the measurement cutoff |
| Separate renderer trial | A diagnostic executable assembled from local Chromium objects, launched in two roles | Browser and renderer communication across Genode protection domains in another image |

Some reused translation units were compiled with `TOOLKIT_QT` defined. Such a switch can change conditional declarations and compiled behavior. Removing a shared-library dependency from the final ELF does not change those decisions. To establish source independence, we must inspect the compilation of every selected translation unit, the generated inputs and the final link, then boot the resulting image. The diagnostic desktop provides the first set of runtime measurements while that work proceeds.

The earlier [[ARTICLE - Building Chromium from source for Genode and seL4]] explains the source build from which the comparison browser and the first set of reusable objects came.

## 2. How a headless Chromium embedder displays a window

Chromium's headless embedding interface gives a host control over browser startup and the lifetime of a tab. It also gives the host access to rendered output. A Genode program can supply the screen and the input source itself. This is why a headless entry point can produce the visible browser in the preceding figure.

The entry point in `web_browser/gn/browser.cc` builds a command line, sets the window size, directs Chromium's asset lookup to the read-only `/assets` mount and constructs a `HeadlessBrowserImpl`. A `HeadlessContentMainDelegate` then enters `content::ContentMain`. The host attaches to the tab's `WebContents`. This object supplies the navigation controller, the committed URL and the render widget from which the browser obtains frames.

The paired executable selects `--single-process` and `--no-sandbox`. It disables GPU compositing and uses software output. These flags simplify the initial port because the host can start one component and copy a CPU-readable image. They also define an important limitation. Chromium's normal browser-to-renderer process boundary is absent in this run. Genode's separation between Web and Folio still exists. Neither the controlled sign-in nor opening a public page constitutes a security evaluation.

### From a frame sink to the framebuffer

A frame sink identifies a producer of compositor output. The host selects the current widget's sink and starts a `content::DevToolsVideoConsumer`. Its callback receives a reference-counted `media::VideoFrame`. The capture may outlive a change of widget. A generation number associates each callback with the producer that created it.

The code makes two sets of checks. The Chromium side determines whether the frame belongs to the live view and whether it has the required representation. The Genode side determines whether a copy will fit into the destination buffer. This pseudocode condenses `Browser::Frame` and `Window::present`.

```text
on_frame(generation, frame):
    discard if generation differs from current_generation
    discard if quitting or the view is displaying an error
    require a mappable ARGB frame of the requested visible size
    require stride >= 4 × visible_width
    present(frame.visible_data, width, height, stride, toolbar_height)

present(source, width, height, stride, top):
    require a live window and a full-width source
    require top <= window_height and height <= window_height - top
    check source stride arithmetic and framebuffer capacity
    for each row i in the visible image:
        copy width × 4 bytes from source + i × stride
        to framebuffer + (top + i) × width × 4
    refresh the copied rectangle
```

Stride denotes the byte distance between successive source rows. A video frame may have padding beyond the visible width. Copying one contiguous block of `width × height × 4` bytes would put padding at the beginning of later rows. The implementation also borrows the source mapping only for the duration of the copy. Chromium can recycle the source buffer on return.

At 1,024 × 932 pixels, a complete content copy moves 3,817,472 bytes, or 3.64 MiB. This is a per-frame calculation. At ten full copies per second the destination alone would receive about 36.4 MiB per second. We did not measure a ten-frame-per-second refresh rate. A performance trace would need the callback rate, bytes copied, time in the copy and time waiting for the next frame before it could attribute page latency to this path.

The native toolbar occupies a separate rectangle above the content. A keyboard shortcut for Save therefore reaches application code that can inspect Chromium's committed state. The page does not receive a JavaScript reference to the Genode reporting session.

### Why navigation and presentation diverge

A navigation can replace the active document before the new renderer output is visible. In the product test we observed a changed address while the results page was still on screen. There are at least three relevant identities here. The navigation has a Chromium navigation ID. The capture has a generation. The display contains whichever pixels were copied most recently. A screenshot captures the last of these.

A stronger experiment would tag the first accepted frame of each committed document and record that tag with every Save action. The current generation check rejects output from a superseded capture. It cannot by itself prove that a particular photograph or paragraph was visible when the button was pressed. We checked the product image and title in the displayed frame before offering the page to Folio.

## 3. Observing a navigation at three levels

The first public-site tests left a practical ambiguity. A white area could represent a missing element, an element with no image data, a frame waiting to be presented, or the response the server actually sent. Repeating a screenshot a minute later might reveal a change. It would leave the mechanism unresolved.

We added a browser observer, a renderer query and a framebuffer capture. Each observation has its own scope and time of collection. The combination lets us eliminate some explanations even when the server varies the page between requests.

| Measurement | Producer | Evidence available | Important limit |
|---|---|---|---|
| Navigation and resource records | `LoadProbe` in the Chromium host | Commit, HTTP status, network result, milestones, console counts | Resource callbacks can include work in child frames |
| Layout records | JavaScript executed in the live main frame | Viewport, document size, image state, selector geometry, font metrics | The callback runs asynchronously and may observe a later state |
| Screenshot | QEMU display capture | The pixels composited by Sculpt at capture time | The display carries no navigation ID |
| RAM and capability records | Sculpt component management | Resources charged to each component | No attribution to individual JavaScript objects |
| File readback | Filesystem reader after shutdown | The bytes that survived closing the guest | No evidence about what the editor displayed before shutdown |

### Defining the observation window

`LoadProbe` derives from `content::WebContentsObserver`. It begins a new window on a primary main-frame navigation to a different document. An in-page change such as a fragment update should leave the previous document's counters intact. For a new document, the observer stores `NavigationStart()` and `GetNavigationId()`. It uses the identifier when accepting redirect, ready-to-commit and finish callbacks.

The distinction is necessary because callback order can overlap. If a user starts a second navigation while the first is finishing, an old result should not supply the new document's HTTP status. The initial tab presents a different problem. It may already have started navigation by the time the observer attaches. The code can recover a start time and ID at finish. The trace uses navigation ordinal zero for this case. A missing timestamp appears as −1.

Resource accounting has a wider scope. `ResourceLoadComplete` groups records by the tuple of request destination, Chromium network result and HTTP status. It increments the total on every callback, including a failed request. It increments the failure count whenever the network result is nonzero. An HTTP error response can arrive over a successful transport. Conversely, a request can fail before any response headers arrive. A reported HTTP status of zero means the observer recorded no response code.

```text
on_resource_complete(info):
    key = (info.request_destination, info.net_error, info.http_status_code)
    resources[key].complete += 1
    resources[key].cached += integer(info.was_cached)
    window.complete += 1
    window.failed += integer(info.net_error != 0)
```

The observer counts memory-cache notifications separately. It does not maintain a complete attribution graph from individual requests to documents. Work begun before a navigation can finish inside the next observation window. These semantics determine which arithmetic is valid. If `complete=106` and `failed=1`, there are 106 observations of which one has a nonzero network result. Adding the counters would count that result twice.

### Asking the renderer what it laid out

The F8 shortcut first dumps the browser counters. For a committed HTTP or HTTPS document with a live primary frame, it then calls `RenderFrameHost::ExecuteJavaScriptInIsolatedWorld`. The diagnostic script runs in its own JavaScript execution context and examines the document. It returns rows of numbers for a fixed list of selectors. The browser prints the rows under a separate sequence number.

The script uses `getBoundingClientRect()` to determine whether an image's rectangle has positive dimensions and intersects the viewport. It counts an image as loaded when `complete` is true and `naturalWidth` is positive. This test excludes an unfinished fetch and distinguishes a completed image with no intrinsic width. A rectangle can still be obscured, transparent or covered by another element. The probe does not inspect the final composed pixels.

```javascript
const inViewport = image => {
  const r = image.getBoundingClientRect()
  return r.width > 0 && r.height > 0 &&
         r.bottom > 0 && r.right > 0 &&
         r.left < innerWidth && r.top < innerHeight
}

const visible = [...document.images].filter(inViewport)
const loaded = visible.filter(image => image.complete && image.naturalWidth > 0)
```

The console observer counts messages by severity. It omits message text, stack traces, page contents and input values. This lets us publish aggregate measurements. It also limits diagnosis. Four console errors tell us that four messages with error severity reached the observer. They cannot identify the responsible code. An isolated world separates JavaScript contexts within the renderer. It supplies no additional protection domain.

### Reading the first two navigations

The first Amazon response gave HTTP 202. A second top-level navigation started shortly afterward. We pressed F8 near that transition and obtained the following abbreviated trace. Times are milliseconds relative to the start of each navigation.

```text
nav=1 event=finish ms=2228 committed=1 error=0 net=0 http=202
nav=2 event=start ms=10
nav=2 sample=2 event=snapshot ms=35 loading=1 waiting=1
layout 1 requested
layout 1 [0,1024,932,1024,1024,932,2,3,1,1,0]
layout 1 [1,0,0,0,0,0,0]
layout 1 done
nav=2 event=finish ms=598 committed=1 error=0 net=0 http=200
```

Layout 1 describes a complete document with three script elements and no images. Navigation 2 had started, but its HTTP 200 document had yet to commit. Assigning all rows between `event=start` and `event=finish` to the incoming document would produce a false observation about Amazon's home page. For the following comparison we start with layout 2, after the new document has committed.

## 4. What happened during the 177-second page load?

The second navigation carries a full set of milestones. Each time below comes from the same monotonic clock and the same navigation. This makes it possible to subtract two times and interpret the interval without aligning the guest's wall clock with the host.

| Event | Elapsed seconds | What the observer learned |
|---|---:|---|
| Ready to commit | 0.423 | The navigation reached Chromium's ready-to-commit callback |
| Navigation finished | 0.598 | The main frame committed HTTP 200 with network result zero |
| First visually nonempty paint | 7.396 | Chromium reported the first nonempty paint |
| DOM content loaded | 9.751 | The primary frame delivered `DOMContentLoaded` |
| Primary document load completed | 176.417 | The frame delivered its load completion callback |
| First loading stop | 177.380 | `DidStopLoading` supplied the first summary |
| Later manual sample | 235.892 | A further F8 request found additional work |

The largest measured interval is the 166.666 seconds from DOM content loaded to the load event. It accounts for about 94% of the elapsed time to the first stop. An optimization that made the first 598 milliseconds instantaneous would leave nearly the entire observed wait. This localizes the long interval to work after commit. It does not determine how much of that interval the CPU spent executing JavaScript, waiting for requests, performing layout or servicing other guest components.

![Early Amazon frame with two empty promotion rectangles next to Folio](_assets/genode-010-observed-home.png)

*At the first post-commit inspection, the document contained 16 images. Seven of the ten intersecting the viewport had loaded. The screenshot and the inspection are separate observations.*

![Amazon promotion area with more content and a loading indicator](_assets/genode-010-observed-later.png)

*The second inspection found all ten visible images loaded. Additional content appeared later. A rectangle in the promotional area can be empty even when every visible image element has data.*

![Later Amazon frame with the promotional area and a second row of shopping categories](_assets/genode-010-observed-settled.png)

*The later frame contains another row of categories. The right-hand Folio window continues to display its independent library.*

The table pairs each F8 browser sample with the renderer callback it initiated. The first column is the time of the browser sample. The callback may return later. We omit the exact time of the DOM read because the script does not record it.

| F8 time (s) | Browser sample / layout | Document height (CSS px) | Script elements | Style sheets | Loaded images / total | Loaded in viewport / total |
|---:|---:|---:|---:|---:|---:|---:|
| 10.114 | 3 / 2 | 932 | 114 | 16 | 8 / 16 | 7 / 10 |
| 26.794 | 4 / 3 | 932 | 114 | 16 | 16 / 16 | 10 / 10 |
| 40.933 | 5 / 4 | 932 | 116 | 22 | 16 / 16 | 10 / 10 |
| 235.892 | 6 / 5 | 2,658 | 151 | 34 | 65 / 65 | 17 / 17 |

For the first three inspections the document's scroll height equals the inner height. The measured body was only 789 pixels high. Later the document extended to 2,658 pixels. A taller document changes the available width when a scrollbar occupies part of the viewport. In this run the root client width contracted from 1,024 to 1,009 pixels. The search field's left edge stayed at 397 pixels while its width decreased from 223 to 208 pixels. The two changes are both 15 pixels. This within-run comparison explains the width change more directly than a comparison between two operating systems could.

### The first stop and the next sample

The code stores only the first `DidStopLoading` time. It continues accumulating work until the next qualifying navigation. At the first stop, the browser recorded 106 resource completions, one nonzero network result, one console warning and four console errors. At 235.892 seconds `loading` was true again. The renderer reported `document.readyState` equal to `complete`. The browser now counted 130 completions and 19 nonzero results.

We can reconcile the second count from the grouped rows.

| Destination | Network result | HTTP status | Completions |
|---|---|---:|---:|
| Main document | OK | 200 | 1 |
| Iframe | OK | 200 | 1 |
| Image | OK | 200 | 69 |
| Script | OK | 200 | 21 |
| Style | OK | 200 | 8 |
| Font | OK | 200 | 1 |
| Font | `ERR_CACHE_MISS` | 0 | 17 |
| Empty destination | OK | 200 | 10 |
| Empty destination | `ERR_SOCKET_NOT_CONNECTED` | 0 | 2 |

The nine rows sum to 130. The last two error categories account for all 19 nonzero results. Chromium's `net/base/net_error_list.h` assigns −400 to `CACHE_MISS` and −15 to `SOCKET_NOT_CONNECTED`. A request with an empty Fetch destination cannot be identified more precisely from our grouping.

The late sample contains 69 successful image requests and 65 image elements. The DOM query enumerates the images in the current main document. Resource callbacks also cover other frames and earlier activity. An element can disappear, and a request can supply a resource used outside the set of current image elements. The numbers answer different questions. The same distinction applies to 21 successful script responses and 151 script elements. Counting script elements neither measures executed instructions nor counts the number of external downloads.

The strongest conclusion concerns when to measure a page. At 26.794 seconds the visible-image fraction was already one. It remained one as the set of visible images changed. A test that waits only for that fraction to reach one would have declared the early page ready. For a search experiment a better condition is the presence of the search field, delivery of typed text, the response to submission and a visible results list. Each step can fail independently.

## 5. Comparing three browsers without confusing their inputs

A useful comparison requires the same content rectangle. The full Genode display is 1,920 × 1,080. The Web content begins at framebuffer coordinate (32, 114) and occupies 1,024 × 932 pixels. Falkon's content begins at (150, 192) and occupies 1,476 × 768. We ran Chromium 138.0.7204.168 on Linux through Playwright at each of those viewport sizes with a device scale factor of one. A host capture at the full guest display size would exercise a different responsive layout.

The controlled page supplies repeatable text and geometry. We compared the extent of the painted heading, the first card and the button. Horizontal extents are inclusive pixel counts taken from the saved images. Because a painted glyph occupies only part of its inline box, heading ink width is a raster measurement.

| Browser and content size | Card width (px) | Button width (px) | Button height (px) | Heading ink (px) |
|---|---:|---:|---:|---:|
| Linux Chromium, 1,024 × 932 | 454 | 394 | 46 | 426 |
| Web, 1,024 × 932 | 454 | 394 | 46 | 434 |
| Linux Chromium, 1,476 × 768 | 467 | 407 | 46 | 426 |
| Falkon, 1,476 × 768 | 467 | 407 | 46 | 435 |

The card and button dimensions agree in each pair. The heading covers eight or nine additional pixels in the guest. That pattern makes font selection and rasterization worth examining before changing the layout implementation. To isolate a font difference one would supply the same font bytes to both hosts and compare text measurement and glyph output at the same size. The existing comparison does not establish the exact font selected for each glyph.

![Playwright Chromium Amazon capture with a 1024 by 932 content rectangle](_assets/genode-010-chrome01-amazon-home.png)

*The Linux reference contains only the content viewport. For comparison with the guest, use the area below Web's toolbar. The two requests occurred independently.*

On the public page, the host recorded a document height of 2,670 pixels, 150 script elements, 34 style sheets and 18 loaded images in the viewport. The later guest document differed in height by 12 pixels. Its navigation bar was 60 pixels high, the same as on Linux. The host search field measured 250.27 × 38 pixels at x = 373.78. The later guest field measured 208 × 38 at x = 397. A 15-pixel client-width difference alone cannot account for the entire width difference between these responses.

Server variation is observable even within the host tests. The wider Playwright run received a Continue Shopping page. Falkon's first request timed out. A reload reached the promotional page, and the search text became visible in the toolbar area of the site. We did not observe a completed Falkon search in that trial. In the paired Web run a later search did yield results. These trials do not rank the engines under a fixed workload.

![Falkon after submitting a search with the promotional content still visible](_assets/genode-010-qt-final.png)

*The comparison used the previously source-built Falkon image. Reusing the image avoided another engine build. Startup and page loading in that guest took substantial time.*

The controlled page also tests behavior. In Web the response counter advanced from 8 to 9 to 10. A test visitor remained signed in after reload. With the QEMU network link disabled, the next network action failed and a local Folio write succeeded. Re-enabling the link allowed another request. An expired-certificate test separately recorded a committed navigation with network result −201 (`ERR_CERT_DATE_INVALID`). This demonstrates why `HasCommitted()` by itself cannot serve as a success predicate.

![Controlled site with the network disconnected and a local save in Folio](_assets/genode-010-stream-offline-saved.png)

*The browser and store have different dependencies. Removing the guest network exercises the browser's request path while the local collection remains writable.*

The controlled visitor account demonstrates continuity through a reload during one running session. It establishes neither a persistent browser profile across a reboot nor compatibility with Amazon's sign-in flow. No real account, purchase or payment was involved.

## 6. From a public page to a proposed record

The Amazon trial exercised an operation beyond page loading. In a separate run we searched for `raspberry pi pico`, saw suggestions and a results page labeled 1–16, opened a product and selected Save. The steps exercise text entry, navigation, image delivery and an interaction with a second application. This run used the earlier desktop with a larger mapping cache and a PS/2 resource adjustment. The timing trace in section 4 belongs to the instrumented image, so its 177 seconds cannot be assigned to this search.

![Amazon search results in Web alongside Folio](_assets/genode-010-heap-search-first-link.png)

*The listing supplies evidence of a submitted search. Seeing the query appear inside the input field would establish only text entry.*

![A product page after additional images have appeared](_assets/genode-010-desk-resume.png)

*The product document had a visible title and photograph. Later frames supplied thumbnails that were missing at first.*

The unit of transfer is an **offer**, a proposed URL and title that the user can inspect. Giving Web a direct storage operation would shorten the implementation. It would also allow the process responsible for rendering public documents to construct edits to the collection. We instead give the desktop browser a Report session named `offer`. The editor owns the route for storage requests. A page offer has no field for a store action.

### Selecting the document

`Browser::CanOffer` checks that the embedding host supplied an offer callback, that the first content frame has arrived and that the browser has no active error. It examines the last committed URL. The URL must be valid, use HTTP or HTTPS and contain no username or password. The navigation controller must have no pending entry. These checks address an ordinary user-interface race. While a new URL is being typed or a navigation is pending, the location field and current document may describe two different resources.

`Browser::Offer` reads the committed URL again at the time of the action. It clears the query and fragment and encodes the result and the document title as JSON. The distinction between the page's URL and the public record has consequences. A search described by `/s?k=raspberry+pi+pico` would lose the query that specifies the search. Two pages distinguished only by a query can become the same collection entry. The product test therefore opened the product's own page.

A path can also contain private information. Removing credentials, queries and fragments does not establish that every path is safe to share. Folio displays the address for review. Our tests used public material only.

### Crossing the application boundary

The C++ callback in `web_browser/src/app/web_browser/main.cc` checks that the reporter exists, the source pointer is valid and the supplied extent lies between one and 4,096 bytes. The final byte must be zero and no earlier byte may be zero. The limit comes from the size of the reporter's buffer. It leaves at most 4,095 bytes for the serialized text. The product trial logged `web_browser offered page bytes=336`. That number includes the terminator. It measures the size of the proposal, independent of how many bytes the browser downloaded to display the product.

The receiver repeats the relevant checks on the representation it consumes. `workspace/services.ts` checks the UTF-8 byte count because a JavaScript string's length is expressed in UTF-16 code units. A string containing non-ASCII characters can fit a code-unit limit and exceed a byte limit. The decoder selects its branch from the native topic supplied by the host. A JSON field named `topic` cannot choose the storage or console handler.

```text
decode_offer(topic_from_host, text):
    check the serialized size
    parse the record
    require topic_from_host == "offer"
    require precisely two fields, both strings, named url and title
    normalize the HTTP or HTTPS address to origin plus pathname
    remove unwanted control characters and normalize title whitespace
    use the hostname if the resulting title is empty
    give the editor a proposal
```

An open dialog owns the proposal it displayed. If another offer arrives during review, accepting the displayed record should not consume the replacement. The receiver checks that the current offer is still the displayed object before clearing it. This is a useful place to use object identity. Both references belong to one store inside the same application, long after the interprocess JSON boundary.

![Folio reviewing an Amazon product address and title](_assets/genode-010-folio-reviewed.png)

*Folio shows the proposed record. Repeated key events affected the subsequent note entry, and we cancelled that draft. There is no claim that this Amazon record was committed.*

## 7. What survived a browser restart?

A restart experiment should specify the unit that failed, the state expected to survive and the event that establishes recovery. We used a public page with a short, stable URL, `https://genode.org/`. We saved it to the collection, began an edit, restarted only Web through Sculpt, then completed the edit. Finally we stopped the guest, read the disk image offline and booted the preserved state again.

```mermaid
sequenceDiagram
    participant W as Web
    participant B as Report and ROM bus
    participant F as Folio
    participant S as Store
    participant D as Collection file
    W->>B: Offer URL and title
    B->>F: New proposal
    F->>B: User confirms save
    B->>S: Request
    S->>D: Write temporary file and rename
    S->>B: State at revision 1
    B->>F: Collection with one item
    Note over F: User edits the note in memory
    Note over W: Sculpt replaces the browser
    F->>B: User confirms edit
    B->>S: Request
    S->>D: Replace collection
    S->>B: State at revision 2
    B->>F: Acknowledge edit
    Note over W,D: Guest stops and disk is inspected
    D->>S: Restore after cold boot
    S->>B: Publish revision 2
    B->>F: Display restored item
```

### Revision and acknowledgement describe different events

The small collection has one editor and one outstanding operation. The protocol associates an editor generation and a sequence number with each request. For a request in the same generation with a sequence at or below the acknowledged sequence, the store can return its existing state. The collection revision changes when the item list changes. A request can be acknowledged while leaving the revision unchanged.

Consider saving a page already present in the collection. `store.js` looks up the URL. It appends a new item only when the URL is absent. It compares the resulting serialized list with the previous list to calculate the revision increment. The acknowledgement can still advance. Waiting for a larger revision to decide whether the operation finished would leave the editor waiting on a valid duplicate save.

The bounded report channel also imposes a storage limit. The store's `fits` function tests a candidate list with room for a maximum-sized protocol acknowledgement, including an error. An item list that fits alongside a short acknowledgement today might otherwise prevent the store from answering a later request with a longer acknowledgement. The conservative test reserves enough space to continue operating.

This design serves a small single-editor collection. Supporting independent concurrent writers would require defining how edits to the same item interact and what history a reconnecting client can recover. A revision number alone does not resolve such conflicts.

### The order of storage and publication

The JavaScript service computes the next state. Its C++ host validates the output channel. For a storage request whose serialized output differs from the last committed value, it writes the new record to a temporary file, checks the write and close, then renames the file over `collection.json`. It publishes the resulting state through the configured reporter after replacement.

```text
receive(request):
    channel, serialized_state, diagnostic = invoke_javascript(request)
    verify that the configured publisher owns channel
    if handling a store request and serialized_state differs from committed:
        write collection.tmp
        check the byte count and close result
        rename collection.tmp to collection.json
        committed = serialized_state
    publish serialized_state
```

The order lets a receiver associate the new state with a successful replacement operation. The weaker procedure of publishing first would allow a user to see confirmation before a write error. An orderly shutdown and readback test establishes persistence through that procedure. It cannot establish durability for every instant at which power could be removed. Such a claim would require tests covering the filesystem's persistence semantics and the storage stack beneath it.

![The editor with unsaved text before replacing Web](_assets/genode-010-paired-draft.png)

*The draft belongs to the still-running Folio process. At this point the latest text exists in the editor and has yet to reach the collection file.*

The following lines are selected from the ordered event trace for `desk02`. The numbers on the left are serial line numbers. They express order within the capture and have no time unit.

```text
1013  web_browser started 1024x932 single process, temporary profile
1501  web_browser navigation origin=https://genode.org committed=1 net=0
1699  web_browser offered page bytes=83
1854  js_store committed bytes=211
1857  blink collection revision=1 items=1
2006  duo browser bytes=0 caps=1
2081  web_browser started 1024x932 single process, temporary profile
2144  web_browser content frame 1024x932 generation=1
2203  js_store committed bytes=242
2207  blink collection revision=2 items=1
```

There are two browser startups, one first frame for the panel and one initialization of each of the four standalone services in this run. The manager saw the browser's RAM charge fall to zero between startups. The edit crossed this interval because its owner continued running. If Folio itself had been replaced in the middle of the edit, this experiment would give us no basis for predicting recovery of the unsaved text.

![The updated note after the browser has been replaced](_assets/genode-010-paired-updated.png)

*After the edit the collection still contains one item. Revision 2 records a change to that item's note.*

### Recovering the file independently

The persistent trial used a named qcow2 overlay. Ordinary disposable boots use a temporary snapshot. Conflating these two modes would make a fresh boot a poor test of the store. After stopping the guest we inspected the filesystem containing `/recall/js_store/recall/collection.json` and preserved an overlay copy before the next boot.

The reader verified a 242-byte file with SHA-256 `84b99e23551986e3c0c1cf88015b3dcd75efe60eb15a8820ce30bc3d1e8afc4e`. The following projection shows the fields compared by the test. The digest covers the original file, including the full acknowledgement.

```json
{
  "revision": 2,
  "seq": 2,
  "items": [
    {
      "url": "https://genode.org/",
      "title": "Genode - Genode Operating System Framework",
      "note": "Read about capability routing. Check the routing rules again."
    }
  ]
}
```

The cold-boot trace records `restore revision=2 items=1` in the store and `blink collection revision=2 items=1` in the panel. There were zero new commit records during the observed restore. The consistency between the file, service output and displayed record excludes a simple explanation in which the editor merely retained its previous in-memory state.

![Folio restoring the collection after a new guest boot](_assets/genode-010-paired-cold-start.png)

*The recovery test closes the path from a public document to a persistent application record. The Amazon experiment stopped earlier, at the review step.*

## 8. Accounting for Chromium's memory

A small JavaScript service uses about 33 MiB in the measurements below. The graphical applications consume hundreds of MiB each. To explain that difference we need to distinguish a protection domain's RAM charge, virtual addresses reserved by an allocator, memory backing those addresses and objects currently in use inside a particular JavaScript isolate.

The manager samples components in sequence. The first pair of columns below comes from the start-page experiment `desk04`. The second comes from `desk05` on a product page with Folio alongside it. These are separate runs. The input component's resource configuration and the browser's lifetime differ. Read each column as a snapshot of its own configuration.

| Component | Start MiB | Start caps | Product MiB | Product caps |
|---|---:|---:|---:|---:|
| Web | 681.55 | 1,242 | 957.75 | 821 |
| Folio | 627.54 | 910 | 680.02 | 1,582 |
| Store | 33.15 | 392 | 33.15 | 392 |
| Console | 33.00 | 385 | 33.00 | 385 |
| Monitor | 33.01 | 386 | 34.05 | 401 |
| Notices | 33.00 | 384 | 33.00 | 384 |
| Report and ROM bus | 0.88 | 89 | 0.89 | 91 |
| Application subtotal | 1,442.13 | 3,788 | 1,771.86 | 4,056 |
| Depot ROM | 388.01 | 276 | 390.93 | 365 |
| Selected total | 1,830.14 | 4,064 | 2,162.79 | 4,421 |

MiB means bytes divided by 1,048,576. Caps count capability resources charged to the component. Their availability can limit the creation of mappings and sessions independently of available RAM. Depot ROM accounts for a component that supplies files to the applications. Counting it once avoids attributing its full cost to each client. The selected total excludes the rest of Sculpt, the kernel and host QEMU overhead. Subtotals were calculated from byte counts before rounding.

During the product run, a separate in-process event provided the following allocator readings. These are sampled at a load event, independently of the manager's polling cycle.

| Counter | Bytes | Meaning |
|---|---:|---|
| Regular pool occupancy | 62,914,560 | Space assigned in the measured PartitionAlloc regular pool |
| BackupRefPtr pool occupancy | 0 | No occupied space reported in this pool at this sample |
| Blink committed | 26,783,744 | Committed memory in the instrumented Blink allocator |
| Blink active | 23,521,419 | Active allocation within that accounting scope |
| V8 heap size | 37,187,584 | Heap capacity reported for the sampled isolate |
| V8 heap used | 32,301,768 | About 30.81 MiB used in that isolate |
| V8 external | 13,586,508 | External allocation reported to the sampled V8 instance |

These counters overlap and cover only selected allocators. Adding committed and active bytes would double count the active part. The V8 sample describes one isolate. It gives no complete inventory of compositor buffers, image decoders, native allocation, mappings, thread stacks or other isolates. The 957.75 MiB application charge cannot be apportioned by subtracting a single heap figure.

### When a virtual reservation costs physical memory

PartitionAlloc reserves address ranges so it can assign allocations within a known layout. In the aligned control build, two adjacent pools were backed by one 512 MiB Genode RAM dataspace in each graphical component. That dataspace was already a charge to the component when only part of the range had been assigned to allocator superpages. At an early sample the regular pools occupied 8 MiB in Web and 18 MiB in Folio. The corresponding sampled V8 heaps used 1.43 and 4.12 MiB.

Two such dataspaces account for 1,024 MiB of backing across the two applications. The potential saving depends on the amount that an alternative must still back and the cost of the new mapping metadata. In particular, 1,024 MiB is not a predicted saving. Some of the space is in active use.

The native pool experiment places a managed region map at an aligned location. It reserves enough virtual space to find the desired 512 MiB alignment, then supplies a 2 MiB dataspace for each occupied superpage. Within the superpage it attaches individual 4 KiB pages. A 512 MiB range contains 131,072 such pages. One bit per page requires 16 KiB of bookkeeping.

Why map individual pages? Detaching a Genode attachment removes that attachment as a unit. A large attachment would force the implementation to remove and reconstruct neighboring mappings when revoking access to a small interior range. The smaller attachments let the experiment make a page inaccessible while preserving its neighbors. They also consume more region-map metadata and capabilities.

```mermaid
flowchart TD
    A["Aligned 512 MiB logical range"] --> R["Managed region map"]
    R --> P["Accessible 4 KiB pages"]
    R --> H["Unattached guard pages"]
    P --> D["2 MiB RAM dataspace for an occupied superpage"]
    R --> Q["Mapping metadata and capabilities"]
    style H fill:#fef3c7,color:#513b0d
    style D fill:#ccfbef,color:#133d38
```

The isolated pool test provides measurements with a smaller and more controllable input than a complete browser. The table reports RAM used by the test protection domain and the number of 2 MiB backing units. The test also transfers quota for mapping metadata. Looking only at the unchanged first two RAM readings would miss that transfer.

| Phase | PD bytes used | Capabilities | Backing units |
|---|---:|---:|---:|
| Begin | 712,704 | 21 | 0 |
| Reserve range | 712,704 | 21 | 0 |
| One superpage | 2,809,856 | 22 | 1 |
| Dense 30 MiB | 33,128,448 | 267 | 15 |
| Dense 40 MiB | 43,921,408 | 347 | 20 |
| Dense 50 MiB | 54,710,272 | 426 | 25 |
| Shrink to 30 MiB | 33,140,736 | 270 | 15 |
| Release dense allocation | 761,856 | 30 | 0 |

The first occupied superpage increases reported use by exactly 2,097,152 bytes. The reserve step alone leaves the used counter unchanged while the PD limit falls from 66,904,668 to 62,644,828 bytes. The separate calibration reached 30,321 page attachments with 4 MiB of extra RAM and 512 extra capabilities before encountering the capability limit. This is why a test of sparse memory has to count capabilities as well as bytes.

The stress test checked 12,625 data pages at peak and observed 175 intentional read faults on guard pages. It also exercised exhaustion and release. This establishes that the primitive can express the required behavior in a test component. The unmeasured question is whether the complete Chromium workload fits the metadata budget and retains acceptable performance while creating and revoking mappings. The product-page readings above came from the earlier backend.

## 9. How much of the browser has moved into a separate process?

Replacing Web while Folio remains alive establishes an application boundary. A different experiment is needed to establish a boundary between the browser and the renderer inside Web. For this purpose we ran a Chromium browser endpoint and renderer endpoint as separate Genode components. We looked for a sequence that could only be explained by communication extending beyond process startup.

In the controlled test the browser supplied a document. The renderer accepted a Chromium Content invitation with three pipes. The browser received the expected document title, `Genode split 137`. The initial frame was 274 × 274 pixels with a stride of 1,096 bytes. A test pixel was red and a control pixel was white. The browser sent a click. The test pixel became blue and the control pixel remained white.

```text
Content browser committed expected document=1
Content browser pid=1 renderer pid=2 title=Genode split 137
Content Viz ARGB frame=274x274 stride=1096 pixel=0,0,255,255
Content Viz initial red control white sending click
Content Viz repaint blue control white after click
```

The first three bytes of the pixel are blue, green and red in memory on this target. A red sample is therefore `0,0,255,255` with full alpha. The control pixel makes the result more discriminating. A whole-surface clear to blue would change both sampled pixels. The test checks the particular visible response to a routed input event. It leaves the rest of the frame unchecked.

### Public navigation in a separate diagnostic image

A second test placed the two roles under Sculpt. Its launch manifest gave the browser a GUI session, networking and a socket filesystem. The renderer received a transport session plus the resources required by the runtime. It had no direct GUI, NIC or offer-report route. The numeric endpoint identifiers in the trace belong to the port. The separate Genode child definitions and resource reports provide evidence of the two protection domains.

| Resource or operation | Browser component | Renderer component |
|---|---|---|
| GUI session | Present | Absent |
| NIC and socket filesystem | Present | Absent |
| Chromium transport | Browser side of the connection | Transport session |
| Initial application RAM quota | 1,024 MiB | 1,024 MiB |
| Sampled peak RAM usage | 115,646,464 bytes | 689,901,568 bytes |
| Sampled peak capability count | 1,056 | 1,204 |

The public trace records successful commits for genode.org and English Wikipedia, followed by 960 × 580 content frames. It also records mapping-cache pressure in the renderer. The reported grant counters are useful when assessing this observation. At one sample the cumulative number of bytes granted was 269,230,080, while live grants accounted for 16,441,344 bytes and peak live grants for 35,799,040. Cumulative traffic can exceed a limit on simultaneously live memory. Comparing the cumulative counter directly with the 134,217,728-byte live limit would give the wrong interpretation.

The split diagnostic uses a different display configuration and different executable from the Amazon and Folio experiment. The source work for this diagnostic was still experimental at publication. Its trace includes warnings in memory unmapping and certificate initialization. We make no claim of equivalence to Chromium's production sandbox. The next integration test must run the separated browser with Folio, establish the routes in that actual image, complete a public navigation and replace the renderer while observing the browser and editor separately.

## 10. Which operating-system interfaces remain?

The machine boots a Genode system on seL4. The absence of a guest Linux kernel leaves a substantial library interface between Chromium and the native services. We inspected the browser's dynamic imports and matched them against the exports of the particular Genode libc routed into the image. Of 618 distinct imports, 294 had a matching libc export. A symbol match establishes an available name. It cannot tell us how often the code executes, whether a particular operation is implemented fully or what authority the component holds.

| Function group | Examples found in the import inventory | Question for the port |
|---|---|---|
| Address space | `mmap`, `munmap`, `madvise` | Which reservations acquire physical backing immediately? |
| Threads | `pthread_create`, `pthread_mutex_lock`, `pthread_cond_wait` | Which waits delay a runnable UI task? |
| Events | `poll`, `select`, `kqueue`, `kevent` | How do readiness changes reach Chromium's event loop? |
| Files | `open`, `read`, `write`, `fstat` | Which files appear under the component's VFS configuration? |
| Networking | `socket`, `connect`, `recvmsg`, `getaddrinfo` | Which requests need the socket and network services? |
| Time | `clock_gettime`, `nanosleep` | Which clock defines a reported interval? |

Genode's FreeBSD-derived libc and the configured virtual filesystems supply much of this interface. The browser's startup log records a failed attempt to change the file-descriptor limit. The later successful navigation shows that this failure did not prevent the measured page load. A similar inference about every unsupported call would be unjustified. The appropriate test connects an observed operation to a specific call site and checks how its caller handles the result.

The sparse pool experiment illustrates one way to reduce reliance on a particular POSIX behavior. The allocator already knows the required address-space layout. A Genode implementation can express that layout directly through a managed region map. Replacing unrelated file or clock interfaces would leave that allocation decision unchanged. The engineering priority follows from the measured cost and the contract each interface must preserve.

## 11. Rebuilding the engine while preserving the experiment

A complete Chromium build includes host programs that generate source, target compilation, archives and resource packs. The order matters. For example, a target source can include a header produced by a host executable. Sending a compiler to another machine will not create the missing header. The local build graph remains responsible for generating it.

We kept Ninja, generation, preprocessing and linking on the original workstation. We ran target C and C++ compilation on a second x86-64 machine through distcc over SSH. A limit of five concurrent jobs preserved the requested local workload bound. The remote machine's system C library was too old for the Genode compiler. The working configuration starts the unmodified compiler programs with a private copy of the compatible loader and runtime. The worker runs for the SSH request. There is no persistent compiler service listening on the network.

```mermaid
flowchart LR
    G["GN and Ninja"] --> A["Local generators and headers"]
    A --> P["Local preprocessing"]
    P -->|compressed source over SSH| X["Genode GCC on worker"]
    X -->|target object| O["Local output tree"]
    O --> L["Archives, final link and image"]
    style X fill:#dbeafe,color:#172134
```

A global change to the compiler command would have changed Ninja's command signature for thousands of existing files. For this ongoing build we kept an alternate graph. A frozen list records 9,426 target object paths already present. The graph generator preserves the original command for those paths and adds the dispatcher to the target compile rules for the remaining work. The original GN output remains available. The two graphs share the output tree and must never run concurrently.

The document phase had completed 130 of 2,227 actions. The alternate graph scheduled 2,097 remaining actions, exactly the difference. This count includes stamp and archive operations. It cannot estimate remaining time reliably because a stamp and a large Blink compilation each contribute one action.

### Checking object identity before relying on the worker

We selected a previously compiled V8 translation unit, `v8_base_without_compiler_jumbo_5.cc`. A jumbo source combines multiple translation units for compilation. We extracted the exact Ninja command, redirected the dependency and object outputs to private files, ran the remote compile with local fallback disabled and compared both objects byte for byte.

| Measurement | Result |
|---|---:|
| Earlier local Ninja duration | 109.172 s |
| Remote compilation including local preprocessing and transfer | 24.780 s |
| Complete probe including command extraction | 45.316 s |
| Preprocessed input | 14,097,433 bytes |
| Compressed input | 3,019,241 bytes |

Both objects had SHA-256 `739db1a85ffc3c8540a85a347cf29f06d12ef29e75b3692132b67f72305066f3`. The ratio of the first two durations is about 4.4. The executions occurred at different times under different loads. The comparison establishes the value of trying remote compilation for that file and the identity of the resulting artifact. It does not predict a 4.4-fold improvement for the complete build. Host generators, small files and the linker have different costs.

The running job builds the Blink document target and associated resource packs first. A successful return starts the browser archive and its headless resource packs. Subsequent work includes inspecting linked inputs, installing the resulting components into a fresh image and repeating the tests. The guest screenshots in this article predate that independent build.

## 12. Reproducing the measurements

The project repository is `/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4`. Its docmgr tickets contain the scripts, measurement tables, image hashes and implementation diaries. The Genode build tree used for the experiments is `/home/manuel/code/others/sculpt-lab/source`. The links below pin the evidence and the Genode implementation separately because the research repository tracks the latter as a submodule.

The simplest reproduction begins with the archived observations. It requires no Amazon request and avoids variation in the returned page. Run the following from the research repository with Python 3. The script verifies the resource arithmetic from the individual rows and prints the host measurement that corresponds to the 1,024-pixel guest.

```python
from pathlib import Path
import json
import re

ticket = next(Path("ttmp/2026/12/17").glob("GENODE-010--*"))
sources = ticket / "sources"
late = (sources / "observed-late.txt").read_text()
rows = re.findall(r"sample=6 type=\w+ net=(-?\d+) http=\d+ n=(\d+)", late)
total = sum(int(n) for net, n in rows)
failed = sum(int(n) for net, n in rows if int(net) != 0)
assert (total, failed) == (130, 19)
host = json.loads((sources / "chrome01-observations.json").read_text())
home = next(s for s in host["shots"] if s["id"] == "chrome01-amazon-home")
print(home["doc"], home["onscreen"], home["boxes"]["#twotabsearchtextbox"])
```

To repeat the guest measurement, use the image whose SHA-256 is `0fb0858127026b4d2ae219571bf28764b896320f5138619d898626a4ad9b87da`. The generated disk is a local build artifact. The repository contains the experiment scripts and evidence. If rebuilding, record a fresh manifest and digest. A new build should be treated as a new experimental configuration.

1. Start the guest with the ticket's `03-boot.sh` from the Genode source tree. Use a distinct monitor name. For a persistence trial supply a named overlay and preserve its identity across boots.
2. Keep the serial output from the start of the session. The navigation observer can attach during the first document. Identify the main-frame navigation by its ordinal, commit result and timing.
3. Dismiss the Sculpt graph, focus Web and use F8 on the local page. Verify that the document and script produce completion records. The local page does not satisfy the HTTP(S) condition for the layout query.
4. Navigate to the public page. Record a screenshot, F8 summary and the corresponding asynchronous layout rows. Keep the next navigation out of the interval when possible. Repeat after the first stop event.
5. Record viewport geometry, response type and interaction stage before comparing to the host. If the server returns a different page, preserve that outcome separately.
6. For persistence, record the offer, user confirmation, storage write and observed collection revision. Stop the guest before reading its disk. Compare the recovered item with a cold boot from the preserved overlay.

A fast local control can narrow the next performance investigation. Serve a document with stable image and script bytes from the controlled origin, then record request start, first response, completion, main-thread execution and the arrival of the first frame containing the result. Run the same controls with the mapping configuration held fixed. If late delivery persists with all responses available early, inspect main-thread scheduling and presentation. If response completion itself accounts for the interval, investigate the network and event-processing path first. The current aggregate trace lacks the per-request durations needed to choose between these explanations.

## 13. What the demonstration establishes

The experiments establish three distinct forms of progress. First, Chromium can render a changing public site into a Genode window without a Qt runtime in the tested desktop. Second, the public browser can propose data to a separate application whose JavaScript services own persistence. Third, a browser replacement can leave an edit intact, and the resulting saved record can be verified after a fresh boot.

The main unresolved integration problem is to reproduce all three results with the independently compiled Chromium graph, a separate renderer and the sparse allocator in the same image. Each change alters a different part of the system. A new build changes provenance. A separate renderer changes authority and process lifetime. The sparse allocator changes the relationship between virtual address space and physical resources. Testing each in isolation makes it possible to identify a regression when the configurations are combined.

For a user, the most important remaining measurement is time from input to a useful visible response. The first stop event, the count of loaded images and the collection revision all have precise meanings. None can substitute for observing the action that the user intended to complete.

## Sources and implementation guide

The following revision-pinned links lead to the implementation and original measurements. The project repositories require access to the corresponding GitHub projects. All screenshots used above are stored alongside this article in the vault.

### Application code

- [Chromium host and navigation callbacks](https://github.com/wesen/genode-sculpt/blob/70c179b5e3b3d60d13ce22ddbb82d6ff870fb3f7/repos/gems/experiments/web_browser/gn/browser.cc) defines `Browser::Start`, `CanOffer`, `Offer`, `Frame` and `browser_main`.
- [Native Web window](https://github.com/wesen/genode-sculpt/blob/70c179b5e3b3d60d13ce22ddbb82d6ff870fb3f7/repos/gems/experiments/web_browser/src/app/web_browser/main.cc) implements the framebuffer copy and bounded Report publication.
- [Folio service interface](https://github.com/wesen/genode-sculpt/blob/70c179b5e3b3d60d13ce22ddbb82d6ff870fb3f7/repos/gems/experiments/workspace/services.ts) validates addresses and decodes messages according to their native topic. [Library editor](https://github.com/wesen/genode-sculpt/blob/70c179b5e3b3d60d13ce22ddbb82d6ff870fb3f7/repos/gems/experiments/workspace/library.tsx) owns the review dialog and edit state.
- [Collection state machine](https://github.com/wesen/genode-sculpt/blob/70c179b5e3b3d60d13ce22ddbb82d6ff870fb3f7/repos/gems/experiments/js_services/raw/store.js) handles replay, revision changes and bounded state. [Standalone V8 host](https://github.com/wesen/genode-sculpt/blob/70c179b5e3b3d60d13ce22ddbb82d6ff870fb3f7/repos/gems/experiments/js_services/src/app/js_service/main.cc) orders file replacement and publication.
- [Native pool implementation](https://github.com/wesen/genode-sculpt/blob/70c179b5e3b3d60d13ce22ddbb82d6ff870fb3f7/repos/gems/experiments/blink/pool/pool.cc) contains the Genode operations used in the separate sparse-memory trial.

### Browser measurements

- [GENODE-010 implementation diary](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/reference/01-implementation-diary.md) identifies the individual guests and reproduces the successful and failed runs.
- [Navigation observer](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/scripts/06-browser-probe/probe.inc), [source transformation](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/scripts/06-browser-probe/prepare.py) and [layout query](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/scripts/07-layout/layout.inc) define the counters and numeric rows. In the generated Chromium source tree, `content/public/browser/web_contents_observer.h` declares the callbacks and `net/base/net_error_list.h` defines their network error names.
- [Early observations](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/sources/observed-samples.txt) and [post-load observations](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/sources/observed-late.txt) supply the timings, layout rows and resource counts.
- [Playwright capture](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/scripts/04-host.mjs), [narrow host run](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/sources/chrome01-observations.json), [wide host run](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/sources/wide01-observations.json) and [fixture pixel measurements](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/sources/fixture-pixels.txt) document the comparison. [Comparison generator](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/scripts/05-compare.py) places the native frames at measured offsets.

### Persistence, memory and execution boundaries

- [Ordered guest events](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/sources/desktop-events.txt), [expected collection](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/sources/disk-expected.json) and [offline readback](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/sources/disk-pair.txt) provide the restart and restore evidence. [Boot script](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/scripts/03-boot.sh) distinguishes named overlays from disposable runs.
- [Start-page sample](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/sources/ram-heap-start.txt) and [product sample](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/sources/ram-product.txt) give the original byte and capability counts. [Allocator diary](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-012--sparse-backing-for-chromium-memory-pools-on-genode/reference/01-implementation-diary.md), [libc inventory](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-012--sparse-backing-for-chromium-memory-pools-on-genode/sources/libc-imports.txt) and [region-map test](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-012--sparse-backing-for-chromium-memory-pools-on-genode/scripts/02-region-map/trace.txt) distinguish application charges from allocation behavior.
- [Two-process pixel test](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-011--a-chromium-renderer-in-a-separate-genode-process/sources/split-pixels.txt) and [public split-browser trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-011--a-chromium-renderer-in-a-separate-genode-process/sources/split-public.txt) describe the separate diagnostic configurations.
- [Remote build procedure](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/scripts/09-distcc/README.md), [Ninja graph generator](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/scripts/09-distcc/graph.py) and [V8 comparison](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/c5ef896135fa8384a8ee288afba76e156f832a60/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/sources/uu-sample.txt) record the compiler experiment and its limits.
