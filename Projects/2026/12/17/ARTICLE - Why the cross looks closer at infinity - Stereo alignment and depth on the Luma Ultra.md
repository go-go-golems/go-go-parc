---
title: Why the cross looks closer at infinity
aliases: [Luma Ultra stereo calibration, Crossed disparity and zero parallax]
type: article
created: 2026-12-17
tags: [article, viture, stereoscopy, vision, threejs]
status: active
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
tickets: [LUMA-002, LUMA-001]
---

# Why the cross looks closer at infinity

A white cross appears in each eye of a VITURE Luma Ultra. The calibration display reads **4 m**. Press the period key ten times and the number becomes **8 m**. Press it ten more times and it becomes **∞**. The cross appears to come closer. At infinity, one observer estimates its distance at three or four metres.

The observation raises two questions. Did we reverse the images, and can the number on the screen tell us how the observer's eyes are aligned? We can answer the first question by calculating the pixel coordinates and checking the renderer. The second requires measurements the renderer never makes.

This article reconstructs the experiment in the original Web 3D and Starfall applications. It then develops the independent alignment and depth controls that replaced the distance setting. If the current interface says X, Y and Depth, you are using the revised design. The old settings below describe project revision deb850d.

> [!summary]
> The old number selected which virtual distance produced identical coordinates in both eye images. The cross represented a point at a fixed four metres. Increasing the number shifted the cross toward greater crossed disparity. At the old infinity setting the left copy was 18.28 pixels right of center and the right copy was 18.28 pixels left of center. That displacement is a property of the software. The apparent distance remains a perceptual observation.

## Start with a point you can measure

Imagine an experiment with a real point on the midline between the eyes. Let the separation between the eyes be b and the distance straight ahead be Z. Each eye has to turn inward relative to the straight-ahead direction by the same angle. The distance from either eye to the midline is b/2, which gives a right triangle. Its acute angle at the eye is arctan(b/(2Z)). The total angle between the two lines of sight is twice that value.

$$
\theta(Z) = 2\arctan\left(\frac{b}{2Z}\right).
$$

For b = 63 mm the resulting angles are small at ordinary room distances. Degrees in this table describe the total between the eyes. For a symmetric fixation the rotation of either eye relative to straight ahead is half of that.

| Distance straight ahead | Total angle |
|---:|---:|
| 30 cm | 11.99° |
| 50 cm | 7.21° |
| 1 m | 3.61° |
| 2 m | 1.80° |
| 4 m | 0.90° |
| 8 m | 0.45° |
| Infinitely far away | 0° |

The table gives the geometric demand for fixation under the assumptions of the experiment. An individual can have a different interpupillary distance, or IPD. The experiment also assumes that the eyes fixate the point. A computed angle tells us where the point lies relative to the eyes. It cannot tell us where the eyes actually turned.

Three terms help keep the observations separate. **Vergence** describes coordinated rotations of the eyes in opposite directions. Turning them toward each other is convergence. Reducing that inward turn involves divergence. **Accommodation** describes the change in optical focusing power used to bring an image into focus. **Fusion** is the perceptual combination of corresponding information from the two eyes into a single view. A sharply focused image in each eye can still be seen as two images when viewed binocularly.

## What changes when a display supplies the point

A real point at two metres sends light to each eye from a different direction. A stereo renderer calculates the two projections separately. An eye display then supplies the light. The virtual coordinates determine where the application places a feature within each image. The optical hardware determines how light from those pixels reaches the wearer.

A conventional fixed-focus stereo display can change the relative position of the two images while leaving the optical focus of the display unchanged. This allows the depth indicated by binocular disparity to differ from the distance at which the eye must focus for a sharp image. The literature calls this a **vergence–accommodation conflict**. [Shibata and colleagues](https://pubmed.ncbi.nlm.nih.gov/21826254/) studied how the direction of that conflict and viewing distance affect visual discomfort. That work motivates separating the quantities in software. It does not assign an ideal setting to this headset or its wearer.

There are several distances in this particular experiment. Each enters a different computation.

| Quantity | Where it comes from | What a change affects |
|---|---|---|
| Virtual object distance Z | A scene position or a synthetic calibration target | The projection of that particular object |
| Zero-parallax distance C | Three.js camera.focus | The horizontal registration of the two projected scenes |
| Optical focal distance | The display optics and optical adjustment | The focusing demand of light reaching the eyes |
| Vergence distance | Intersection of the two lines of sight under a fixation model | An inference from actual eye orientations |
| Perceived distance | The observer's judgment | The reported experience of depth |

The Linux bridge carries head position and orientation. It supplies no measurement of either eye's line of sight. A head quaternion describes the rotation of the glasses. Both eyes can turn relative to the glasses while that quaternion stays constant. There is no calculation on this pose stream that recovers the observer's vergence angle.

## Two coordinate systems for one stereo frame

The full video signal in the experiment was 3840×1200 at 90 Hz. The left and right halves each measured 1920×1200. The center of the left half had canvas coordinate 960. The center of the right half had canvas coordinate 2880. A pair of points at these positions is centered in both views even though the canvas coordinates differ by 1920.

To compare the images, subtract the start of each viewport first. Define horizontal disparity in this article as left local X minus right local X. Some software uses the reverse subtraction, so the sign convention must accompany any number.

```text
Canvas X          0             1920              3840
                  |---------------|----------------|
Local X           0      960      0       960      |
                         +                 +
                  left viewport    right viewport

Centered pair     xL = 960         xR = 960
Disparity         960 - 960 = 0 pixels
```

Suppose the left image moves ten pixels right and the right image moves ten pixels left. The two local coordinates become 970 and 950. The disparity becomes +20 pixels. This is **crossed disparity** relative to the centered pair. With conventional left and right presentation, it supplies a nearer depth cue. The reverse motion supplies an uncrossed disparity relative to the same reference.

The observed direction is the one predicted by the original left and right projections. There is no need to assume an eye swap to explain it. A software check cannot independently establish which panel the hardware routed to each eye. “Farther” referred to the zero-parallax plane. A point whose own position stayed fixed could acquire a nearer depth cue at the same time.

## Derive the pixel displacement

The application assumes a diagonal field of view of 52 degrees per eye and a rectilinear projection. These are parameters of the model. We did not measure the angular mapping of individual headset pixels. For a viewport of width W and height H the projected focal length in pixels follows from the half-diagonal.

$$
f = \frac{\sqrt{W^2+H^2}}{2\tan(52^\circ/2)}.
$$

With W = 1920 and H = 1200, f is approximately 2321.10 pixels. The calculation uses a single eye's width. Using the width of the entire stereo frame would give an incorrect angular scale.

Consider a point on the head's forward axis at positive distance Z. The left camera sits b/2 to the left of the head center, so the point appears b/2 to the right relative to that camera. In a symmetric projection the horizontal displacement from center would be f b/(2Z). To make a point at distance C land at the center, subtract f b/(2C). Apply the opposite correction to the right camera.

$$
a(Z,C) = \frac{fb}{2}\left(\frac{1}{Z}-\frac{1}{C}\right)
$$

$$
x_L=960+a,\qquad x_R=960-a,\qquad d=x_L-x_R=2a.
$$

The cameras retain parallel viewing directions. The projection windows shift in opposite directions. The value C sets the distance at which the two terms cancel. Three.js implements this off-axis projection in StereoCamera.update by shifting the near-plane bounds and translating the two eye cameras. The property name camera.focus can be misleading here. The code changes projection matrices. It has no connection to a physical focusing mechanism in the glasses.

### Reconstruct the period key

The old cross was an HTML overlay. The software calculated where the projection of a centered point at Z = 4 m would land and translated the overlay by that amount. It never moved the point to a new Z. With b = 0.063 m, the coefficient f b/2 is about 73.115 pixel-metres.

| Old readout C | Left offset a | Right offset | Total disparity |
|---:|---:|---:|---:|
| 2.67 m, rounded | −9.14 px | +9.14 px | −18.28 px |
| 4 m | 0 | 0 | 0 |
| 8 m | +9.14 px | −9.14 px | +18.28 px |
| 16 m | +13.71 px | −13.71 px | +27.42 px |
| 40 m | +16.45 px | −16.45 px | +32.90 px |
| 80 m | +17.36 px | −17.36 px | +34.73 px |
| ∞ | +18.28 px | −18.28 px | +36.56 px |

An apparent jump from 80 m to infinity shifted the image just as much as the first step from 4 m to about 4.21 m. The implementation stored an integer adjustment in steps of 0.0125 inverse metres. Period decreased 1/C by one step. Comma increased it. Each period press therefore increased a by approximately 73.115 × 0.0125 = 0.914 pixel per eye. The display rounded C for presentation.

The important limit is

$$
\lim_{C\to\infty}a(4,C) = \frac{fb}{8} = 18.28\text{ pixels approximately}.
$$

At infinity the subtraction term disappears. A point at infinity would have zero disparity in that projection. The four-metre point retains its own term. This is why the cross can appear closer while the number increases.

### Why the reported three or four metres cannot calibrate the optics

One can derive an angular scale from the model. A per-eye displacement of 18.28 pixels at f = 2321.10 implies a change of about 0.45 degrees from the center direction per eye. The total is about 0.90 degrees. The same number appears in the real-point table for a target at four metres. Both results follow from substituting the same IPD and four-metre distance into the geometry.

There is a missing quantity if we try to identify an absolute vergence distance. What directions do the two local center pixels produce through the actual optics, for the current wearer and fit? If their rays were parallel and the assumed angular mapping were exact, adding this disparity would give the modeled four-metre demand. A different baseline changes that result. The observed three-to-four-metre judgment is consistent with the direction of the change. It does not establish the baseline, prove the eyes fixated at that distance or measure an eye alignment error.

The only directly measured quantities here are the program's output coordinates and the desktop geometry. The perceived distance is a report by an observer. Treating that report as an independent confirmation of the assumed optical model would overstate the evidence.

## Why fine print and stereograms test different abilities

A person can read small, high-contrast letters at a computer and still see two copies of a distant sign. Resolving the strokes in the letters depends on how sharply the eyes form the image and how much detail the visual system can resolve under those conditions. Seeing one sign with two eyes also requires consistent binocular alignment and fusion in that direction and at that distance. The first observation provides little information about the second.

A printed stereogram makes the distinction particularly clear. The ink lies on one physical surface. To keep the ink sharp, the eyes must remain optically focused near the paper. To combine the chosen pair of features into one percept, the eyes may have to converge more or less than they would for an ordinary mark on the paper. The two viewing techniques impose different demands. Here the word crossed describes which printed marks each eye views. In the projection equations, crossed disparity describes the direction of a relative image displacement. The distinction matters when a display already routes a separate image to each eye.

### Crossed and uncrossed viewing

Consider two corresponding marks printed a horizontal distance s apart on a page at distance D. Assume both marks have the same height and that their midpoint lies directly in front of the observer. In uncrossed viewing the left eye takes the left mark and the right eye takes the right mark. In crossed viewing each eye takes the opposite mark. The [Oxford note on viewing stereograms](https://academic.oup.com/book/12056/chapter-abstract/161373943) describes these fusion methods.

One can compute where the two chosen sight lines intersect by similar triangles. For a screen separation smaller than the eye separation, the uncrossed configuration has a positive intersection distance beyond the page. The crossed configuration produces a nearer intersection.

$$
Z_{\rm uncrossed}=\frac{bD}{b-s},\qquad
Z_{\rm crossed}=\frac{bD}{b+s}.
$$

The derivation is short. At the eyes, the horizontal separation of the two rays is b. At their intersection the separation is zero. At the page it is b(1 − D/Z) with the sign retaining which ray is on the left. Set that expression equal to +s for uncrossed viewing and −s for crossed viewing, then solve for Z.

For example, take an eye separation of 63 mm, a page distance of 50 cm and two marks 21 mm apart. The uncrossed intersection is 75 cm from the eyes. The crossed intersection is 37.5 cm away. The ink stays at 50 cm in both cases.

| Pairing | Left eye uses | Right eye uses | Calculated intersection |
|---|---|---|---:|
| Ordinary fixation | Same mark | Same mark | 50 cm |
| Uncrossed | Left mark | Right mark | 75 cm |
| Crossed | Right mark | Left mark | 37.5 cm |

The phrase “parallel viewing” can obscure a detail. In this example the eyes still converge in the uncrossed condition. They simply converge less than they would for the page. Exactly parallel sight lines occur in this idealized construction when s equals b. A repeating pattern permits multiple feature pairings, which is one reason a stereogram can yield more than one apparent depth.

If the images of a conventional stereo pair are exchanged while the same pairing method is used, the sign of the relative disparity reverses. A region intended to appear raised can appear recessed. Changing the viewing method and swapping the pictures together can instead preserve the intended relief. This distinction explains why a preference for a crossed viewing technique and a report of “inverted” depth are related but separate observations.

The fact that a person finds crossed pairs easier to combine is useful descriptive information. It is insufficient to identify a particular binocular vision condition. The printed pair's separation, viewing distance, image order, correspondence cues and prior practice also affect the task. The numbers in this example describe geometry only. They are not a suggested vision exercise.

### When distant objects appear double away from the display

A clinician would first want to know whether the double image occurs in ordinary vision, how suddenly it started, which distances and directions bring it out, and whether covering either eye removes it. Double vision that resolves whenever either eye is covered is described as binocular. A second image that persists with one particular eye viewing alone suggests a different class of causes. The [NHS guidance on double vision](https://www.nhs.uk/symptoms/double-vision/) explains the distinction and when to seek care.

One pattern discussed in the clinical literature is **divergence insufficiency-type esotropia**. Esotropia refers to an inward eye deviation. In this pattern the deviation is greater at distance than at near, and the person may experience binocular double vision particularly for distant targets. [Holmes's clinical review](https://pmc.ncbi.nlm.nih.gov/articles/PMC9608332/) describes how it is evaluated. Other conditions can cause similar symptoms. A headset adjustment, a preference for crossed stereograms and the ability to read small text cannot distinguish them.

An eye examination can measure alignment at both near and distance, check eye movements and assess the optical correction of each eye. A useful history describes the direction of separation, whether symptoms are intermittent, how long they have been present and whether they occur with the headset removed. A software value such as X = 18 belongs with the device description. It cannot be converted directly into a clinical prism prescription.

**Double vision outside the headset deserves an eye examination even if it comes and goes.** The [NHS advises urgent assessment](https://www.nhs.uk/symptoms/double-vision/) for sudden onset or double vision with eye pain. Severe headache, a dilated pupil with double or blurred vision, or double vision following a head injury warrants emergency evaluation. Stop using the display if a single image cannot be maintained comfortably.

## Separate alignment from scene depth

The earlier control worked by changing the constant term of the disparity equation. It therefore had the useful property of moving every point by the same horizontal amount. Its interface concealed that property behind an inverse-distance calculation. Its upper endpoint also prevented a larger shift in the same direction without introducing a mathematically negative focus parameter. The renderer has a more direct way to position an image.

Let X be a constant horizontal offset per eye, Y a constant vertical offset per eye, and k a dimensionless depth scale from zero to one. Keep the reference plane at four metres. For a centered point, the new left-eye horizontal displacement is

$$
a_{\rm new}(Z) = X + k\,\frac{fb}{2}\left(\frac{1}{Z}-\frac{1}{4}\right).
$$

The right-eye displacement has the opposite sign. The vertical offset is +Y upward in the left eye and −Y upward in the right. The scene model itself produces no vertical disparity for an ideal centered point. The vertical control translates the two entire images without introducing a depth-dependent vertical effect.

Two consequences follow directly.

1. At Z = 4, the expression in parentheses vanishes. The calibration cross moves only with X and Y. A change in IPD or depth strength must leave the cross in place.
2. For any two distances, subtracting their horizontal displacements cancels X. The difference depends on k, b and the difference of the reciprocal distances. Adjusting X moves the two objects together within an eye. It cannot change their disparity relative to one another.

This gives a simple way to tell which adjustment a rendering problem calls for. A constant disagreement at all distances is different from a problem whose magnitude grows with scene depth. A fixed cross provides one reference. A second target at a different distance provides the extra observation needed to see how the relationship changes.

### Worked example with three targets

Choose X = +18 pixels per eye, Y = 0 and the same 63 mm virtual baseline. These values reproduce the earlier endpoint approximately on the measured display. They are an example for checking a renderer, not a recommended personal calibration. At a depth of two metres the model adds 18.28 pixels to the left eye. At eight metres it subtracts 9.14. The four-metre cross retains its constant offset.

| Depth strength | Left offset at 2 m | Left offset at 4 m | Left offset at 8 m |
|---|---:|---:|---:|
| 100% | +36.28 px | +18.00 px | +8.86 px |
| 50% | +27.14 px | +18.00 px | +13.43 px |
| 0% | +18.00 px | +18.00 px | +18.00 px |

At 0% the virtual cameras occupy the same position. The constant registration offset remains. Each physical eye still receives a complete view through the side-by-side signal. Switching from stereo to a single wide desktop image would break that arrangement. The zero-depth case is particularly useful for testing a fixed image independently of the depth effect.

The product k b determines the camera separation. For the geometry of this renderer, a 63 mm baseline at half strength produces the same depth-dependent disparity as a 31.5 mm baseline at full strength. The interface separates these variables so the entered IPD can remain a physical reference while the user reduces the depth effect. A single pair of projected images cannot uniquely recover both inputs. This is another reason the application cannot measure a person's IPD by asking when the cross overlaps.

### Implementation in the running application

Revision 1f24014 in /home/manuel/code/wesen/2026-12-17--luma-linux implements these controls in viture-web3d/web/xr.js. The existing Three.js StereoCamera computes the off-axis projections with focus fixed at four metres. Its eyeSep is the selected IPD converted to metres and multiplied by the depth fraction. The two viewport origins then receive opposite offsets. Each scissor rectangle remains fixed to its own half of the framebuffer.

```text
                head pose
                    |
           single center camera
                    |
        IPD × depth sets eye separation
               /             \
        left camera        right camera
             |                  |
       viewport +X,+Y     viewport −X,−Y
             |                  |
       clip to left        clip to right
             |                  |
        left panel         right panel
```

The viewport transforms projected coordinates into pixel positions. A scissor rectangle limits which pixels a drawing operation may change. Moving the viewport and keeping the scissor fixed prevents the left image from writing into the right half. The tradeoff is clipping at the outer edges. Large offsets reduce the usable common area. A constant translation cannot repair a relative rotation, magnification difference or spatially varying distortion.

The graphics API measures positive Y upward. HTML measures positive Y downward. The CSS translation therefore negates the vertical value for the left view. A missed sign here produces an especially confusing result. The target and in-game text move together while a rendered object moves the other way. The browser tests now measure both the WebGL image and the overlay.

```text
stereo.eyeSep = ipdMillimetres / 1000 × depthFraction
stereo.update(centerCamera)

left scissor  = (0, 0, width/2, height)
left viewport = (X, Y, width/2, height)
draw left camera

right scissor  = (width/2, 0, width/2, height)
right viewport = (width/2 − X, −Y, width/2, height)
draw right camera

left HTML translation  = ( X, −Y)
right HTML translation = (−X,  Y)
```

The controls use CSS pixels. On a browser with a different device pixel ratio the drawing buffer can contain more physical pixels than the CSS viewport. The original 18.28-pixel comparison assumes the same 1920×1200 CSS geometry per eye used in the experiment. A browser zoom change or a different output mode changes the relation between a CSS pixel and a visual angle. The saved settings are local to the browser origin and profile. They are not a physical calibration stored in the glasses.

## Read the calibration display

Press C on either application to replace the animated view with a stationary cross on a black background. Starfall suspends the game simulation while this panel is open. Head tracking can continue in the background without changing the cross. The labels describe the left eye's offset. The right eye always receives the opposite translation.

| Input | Result in stereo |
|---|---|
| Comma and period | Decrease or increase X by one CSS pixel per eye. Positive X moves the left copy right and the right copy left. |
| Up and Down in the panel | Increase or decrease Y by one pixel per eye. Positive Y moves the left copy up and the right copy down. |
| T in the panel | Show or hide the two- and eight-metre marker pairs. Their horizontal placement follows the disparity equation. |
| Minus and plus, or equals | Reduce or increase the depth fraction in five percentage point increments. |
| Left and right bracket | Change the IPD input by one millimetre. |
| Enter in the panel | Save X, Y, depth and IPD to this browser's local storage. Both pages read them on load. |
| 0 | Restore zero offsets, full depth and the page's initial IPD parameter or 63 mm. Enter saves the reset. |
| C | Close or reopen the target. |

Horizontal movement is bounded to ±40 pixels per eye. Vertical movement is bounded to ±10. Depth is confined to 0–100%, and the existing IPD slider covers 54–74 mm. These are software limits chosen for this desktop. They have no clinical interpretation. In particular, the availability of a larger offset is not a reason to continue trying to fuse an uncomfortable image.

The two preview markers are HTML elements positioned by the same projection calculation. A useful software test is to set the depth fraction to zero. Both markers should become horizontally aligned with the central cross within each eye. Changing X should move the entire column. Restoring depth should separate the markers horizontally while the cross stays fixed. This can be inspected on an ordinary monitor with the two halves visible side by side, without attempting to combine them visually.

## Test the calculation against pixels

The numerical experiment on the old distance control used the installed Three.js package to project a point through both cameras. With the old focus set to infinity and the point fixed at four metres, it returned offsets of +18.2787 and −18.2787 pixels. Both projection matrices had finite entries. Resetting the focus to four metres brought the offsets back to zero within floating-point error.

The new test in viture-web3d/smoke.mjs measures the result after rasterization. It hides unrelated objects and attaches a small white plane at four metres to the head camera. It then copies the rendered canvas, separates the two halves and computes the centroid of illuminated pixels within each half. The comparison uses positions before and after a keyboard adjustment. This removes the need to guess whether a particular pixel center should be counted from zero or one half.

```text
Requested offset per eye       X = +2, Y = +1
Measured in canvas coordinates
    Left centroid change        (+2, −1)
    Right centroid change       (−2, +1)
```

Moving the plane from four metres to two increased crossed disparity. Reducing depth to zero returned the two-metre plane to the registered four-metre positions. A separate Starfall test at 3840×1200 applied X = +21 and Y = +1. The target centers appeared at canvas X coordinates 981 and 2859. The calculation is 960 + 21 for the left eye and 2880 − 21 for the right. The HUD translations were (+21, −1) and (−21, +1) in CSS coordinates. Saving, reloading and resetting the values also passed.

These checks distinguish three questions that originally appeared to be one. What did the control change? The relative coordinates of the images. Did the headset wearer experience an object moving closer? That was the reported percept. Can the renderer infer a condition affecting distance vision? It has no measurement of eye position or clinical alignment. Keeping those questions separate made the software easier to test and the calibration display easier to interpret.

## Sources and implementation references

The [[PROJECT REPORT - LUMA-001 - From USB head pose to stereo pixels on Linux|original Luma project report]] covers USB enumeration, SDK polling, display timing and the initial four-metre projection. The repository's LUMA-002 ticket records the later controls and measurements. The relevant files are web/xr.js, web/optics.css, smoke.mjs and game-smoke.mjs under viture-web3d. In the installed Three.js 0.187.0 source, inspect src/cameras/StereoCamera.js for the projection terms and src/renderers/WebGLRenderer.js for viewport and scissor handling.

The visual science background comes from [Hoffman et al., *Vergence–accommodation conflicts hinder visual performance and cause visual fatigue*](https://pubmed.ncbi.nlm.nih.gov/18484839/) and [Shibata et al., *Visual discomfort with stereo displays*](https://pubmed.ncbi.nlm.nih.gov/21826254/). The [Oxford stereogram note](https://academic.oup.com/book/12056/chapter-abstract/161373943) describes free fusion. [Holmes, *Evaluation and Management of Divergence Insufficiency-Type Esotropia*](https://pmc.ncbi.nlm.nih.gov/articles/PMC9608332/) provides clinical context for distance symptoms. The [NHS double vision guide](https://www.nhs.uk/symptoms/double-vision/) covers assessment and urgency.
