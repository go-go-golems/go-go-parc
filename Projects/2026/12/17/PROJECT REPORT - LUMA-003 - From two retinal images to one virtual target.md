---
title: From two retinal images to one virtual target
aliases: [LUMA-003 report, Ocular optics and binocular calibration on the Luma Ultra]
type: project-report
created: 2026-12-17
date: 2026-12-17
project: luma-linux
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
branch: main
tickets: [LUMA-003, LUMA-002, LUMA-001]
tags: [project, viture, vision, optics, stereoscopy, augmented-reality, virtual-reality, threejs]
status: active
---

# From two retinal images to one virtual target

A cross appeared about a metre away in a pair of VITURE Luma Ultra glasses. Its position was comfortable enough to allow quick changes of attention between the cross and a laptop. The application reported **X +72 px**, the renderer still used **4 m** for its stereo projection, and an earlier version had offered a setting called **infinity**. All three values describe different parts of the experiment.

We can reconstruct the pixel coordinates exactly. We can calculate the angle between the two viewing directions if we supply a model of the glasses. We can also measure that relationship by looking through each lens at a real object. Determining where the eye must focus requires a different optical experiment. Determining where a person actually focuses requires observing the eye.

This report follows the light from a real object to the retina, then repeats the analysis for an image produced by a stereo renderer. The final experiment asks how much information we could extract from the glasses with a printed marker, a tape measure and two independently adjustable crosses. A numerical trial reveals a problem with that experiment even when the observer makes no mistakes.

> [!summary] Principal result
> The software moves the left image right by 72 pixels and the right image left by 72 pixels. If the two center rays are parallel, the assumed pixel scale is correct and the eyes are 63 mm apart, the corresponding viewing directions intersect at **1.015 m**. If the center rays already intersect at 4 m, the same setting gives about **0.81 m**. Both calculations use the same application, the same image and the same nominal eye separation. The direction associated with the center of each display is the missing measurement.

## 1. How a point becomes a retinal image

### A direction and a range leave different optical evidence

Consider a small luminous point on a laptop screen. Many rays from this one point enter a single pupil. Their mean direction helps determine where the point appears on the retina. Their spread in direction across the pupil depends on the distance to the point. As the point moves away, the portion of its spherical wavefront intercepted by the pupil becomes flatter. A very distant point supplies an approximately parallel bundle.

There are two distinct uses of the word *parallel* in display engineering. The rays **within one pupil** can be parallel, giving an optical stimulus at infinity. Separately, the **central directions at the two pupils** can be parallel, giving a binocular stimulus at infinity. A display can send a collimated bundle to each eye and still tilt the two bundles inward. Each eye then receives an infinity focus cue while the two directions specify a finite distance.

This distinction remains valid when the bundles have appreciable curvature. Translating a cross across a display primarily changes the direction from which its light reaches the pupil. Moving an optical element can change the curvature across that pupil. A drawing that shows one line per eye has discarded the information required to calculate optical focus.

### Cornea, iris, lens and retina

Light first passes through the tear film and cornea. The curved air–cornea interface supplies much of the eye's refracting power. The iris controls the diameter of the pupil, the opening through which light passes. The crystalline lens adds adjustable power. Light continues through the vitreous to the retina. The retina occupies a fixed position for the purposes of a short focusing task. Changing the optical power brings rays from different object distances to a focus there. The [National Eye Institute’s account of the light path](https://www.nei.nih.gov/eye-health-information/healthy-vision/how-eyes-work) and [Purves and colleagues on retinal image formation](https://www.ncbi.nlm.nih.gov/books/NBK11079/) describe the anatomy behind this simplified model.

![A near point forms a patch on the retina when optical power is insufficient. With accommodation the rays meet on the retina.](_assets/luma-003-focus.svg)

*Figure 1. The blue optical element combines corneal and lenticular power into a single ideal element. The dotted segments extend the rays mathematically beyond the retinal surface. The separation of the solid rays at the retina describes geometric blur.*

Suppose the eye is adjusted for a distant scene. When the near point replaces the distant one, the incident rays diverge more strongly. With unchanged power the bundle is still converging as it reaches the retina. The energy from a point covers a patch. The patches from adjacent strokes of a small letter overlap, reducing their contrast. The reader may first lose the ability to distinguish a narrow gap inside a letter even though the outline of the word remains visible.

**Accommodation** changes the optical power of the eye. During near accommodation the ciliary muscle contracts, zonular tension falls and the elastic lens assumes a more rounded shape. Its power increases. During relaxation the zonules pull the lens flatter. The iris often constricts during near viewing. A narrower pupil removes some peripheral rays, reducing the geometric blur produced by a given focusing error. A very small aperture also increases diffraction. Pupil size changes the tolerance for defocus and the amount of light admitted. It supplies no independent measurement of distance. See [Physiology, Accommodation](https://www.ncbi.nlm.nih.gov/books/NBK542189/).

Optical power is measured in **dioptres** (D), inverse metres. For a distance-corrected eye in air, the approximate additional accommodative stimulus relative to a very distant target is the reciprocal of the target distance in metres. This is a change in the required power of the system. The total refracting power of an eye viewing a distant target is substantial even when its additional accommodative demand is zero.

| Target distance | Additional accommodative stimulus | Change on moving one row nearer |
|---|---:|---:|
| Very distant | 0 D | — |
| 4 m | 0.25 D | 0.25 D |
| 2 m | 0.50 D | 0.25 D |
| 1 m | 1.00 D | 0.50 D |
| 0.50 m | 2.00 D | 1.00 D |
| 0.33 m | 3.03 D | 1.03 D |

Moving from 4 m to 2 m changes the stimulus by a quarter dioptre. Moving from 1 m to 0.5 m changes it by a full dioptre. A control that steps through equal intervals in metres therefore produces very unequal changes in demand. This is one reason the analysis below uses inverse distance.

The table assumes an isolated target and a simple reference plane at the eye. Refractive error, corrective lenses and their position can change the demand. The measured accommodative response can also differ from the stimulus. An autorefractor observing the eye during a task can supply evidence about that response. Reading the renderer’s depth buffer cannot.

### Why fine print is only part of the experiment

Photoreceptors convert incident light into changes in electrical activity. Retinal circuits transform those signals before ganglion cell axons carry the output along the optic nerve. Cones are densely concentrated near the center of the fovea. Fixating a letter brings its image onto a region specialized for high spatial resolution. The distribution changes greatly toward the periphery, as illustrated in [Purves et al. on the distribution of rods and cones](https://www.ncbi.nlm.nih.gov/books/NBK10848/).

A fine-print task therefore samples several functions at once. The optics must preserve contrast, the letter must subtend a sufficient angle, fixation must place it appropriately, and the visual system must identify the pattern. A 1 mm stroke at 0.5 m subtends about 0.002 radians. At 4 m the same stroke subtends only 0.00025 radians. Any test that compares the two distances using identical physical letters has changed the angular size eightfold.

An observer can resolve fine details in each eye and still see two sharp copies of an object under binocular viewing. Image sharpness within each eye and agreement between the eyes require separate observations. That distinction becomes especially important when evaluating luminous text on a dark background.

## 2. How two eyes select a common target

### Rotation, fixation and disparity

When both eyes turn to the left, their directions change together. This conjugate component of eye movement is called **version**. When the eyes rotate in opposite horizontal directions, their separation in angle changes. This component is **vergence**. Turning inward increases convergence. Turning outward from a near fixation to a farther fixation reduces convergence. The latter movement is called divergence even if the final lines of sight still intersect ahead of the observer.

Take a target on the midline. Let $b_p$ be the separation of the two idealized eye viewpoints and $D$ the distance straight ahead from the plane through them. Each eye is displaced sideways from the target by $b_p/2$. Dividing that displacement by the forward distance gives the tangent of the inward angle. The full angle is

$$
\theta(D)=2\arctan\!\left(\frac{b_p}{2D}\right).
$$

For $b_p=0.063$ m, a target at 0.5 m requires about 7.21° between the directions. At 1 m the angle is 3.61°, at 4 m it is 0.90°, and in the distant limit it approaches zero. These are geometric demands. An eye tracker calibrated for both eyes would be needed to estimate the rotations an observer actually makes.

Once the eyes fixate one point, other points generally occupy different positions relative to the two foveae. The positional difference for a matched feature is its **retinal disparity**. For a midline point nearer than fixation the disparity is called crossed. A farther point has uncrossed disparity. These labels refer to a reference fixation. The very same object can change category when fixation moves through it.

An important consequence follows. A cross can be rendered with a large difference between its two display coordinates. If the eyes rotate to fixate it accurately, the residual retinal disparity of that cross can be close to zero. A statement such as “the eyes tolerate 144 pixels of retinal disparity” would misinterpret the screenshot. The screenshot contains no record of where the two foveae were directed.

### Correspondence, sensory fusion and stereopsis

Before a positional difference can be useful, the visual system has to associate a feature in one image with a feature in the other. A single isolated cross gives few plausible matches. A line of identical stars presents multiple candidates. With a repeated pattern, an observer can obtain a stable match between the wrong elements. The result can appear at a different depth from the intended one.

Several related operations matter here.

- **Motor fusion** adjusts eye alignment in response to binocular error.
- **Sensory fusion** supports a single percept from compatible inputs even with some residual positional difference.
- **Stereopsis** is the perception of depth arising from binocular disparity. Relative relief can be visible without an accurate estimate of distance in metres.
- **Suppression** can reduce the contribution of one eye. Reporting a single cross alone does not establish that both images contributed equally.

The **horopter** describes locations with corresponding retinal projections for a given fixation. Around correspondence there is a region of disparities that can support single vision, commonly discussed as Panum’s fusional area. Treating this region as a universal number of screen pixels would ignore the angular scale of the display, the stimulus, its surroundings and the history of fixation. [Burt and Julesz](https://pubmed.ncbi.nlm.nih.gov/7367885/) showed how neighboring objects change the disparity limit for fusion. [Erkelens](https://pubmed.ncbi.nlm.nih.gov/3414022/) studied the limits for large random-dot patterns and the influence of viewing history. Neither experiment determines a safe slider range for this device.

The distinction between detecting disparity and perceiving depth has direct experimental support. In an ordinary random-dot stereogram, a patch of dots can be displaced between eyes so that it appears at a different depth despite lacking an obvious monocular outline. Reversing the contrast of corresponding dots produces an anticorrelated stimulus. In [Cumming and Parker’s 1997 macaque study](https://pubmed.ncbi.nlm.nih.gov/9305841/), neurons in primary visual cortex still responded selectively to disparity under conditions that failed to yield the usual depth percept. A signal at this stage is insufficient to establish that the correspondence problem has been solved.

**Absolute disparity** describes one feature relative to the current eye alignment. **Relative disparity** subtracts the disparities of two features. If a change of vergence adds approximately the same angular term to both, their difference remains approximately constant. [Cumming and Parker’s subsequent recordings](https://pubmed.ncbi.nlm.nih.gov/10377367/) found that the tested macaque V1 neurons predominantly followed absolute disparity. This constrains theories of where relative disparity is computed. It also helps explain why it is useful for an engineer to distinguish the placement of the whole image pair from the depth differences within it. The mathematical cancellation in the renderer can be demonstrated independently of any neural interpretation.

### The near response couples alignment and focus

A real target moving toward the observer changes several signals together. The directions from the two pupils to the target become more convergent. The wavefront entering each pupil becomes more curved. If the target's physical size stays constant, its angular size increases. In ordinary near viewing the eyes often converge, the lens increases its power and the pupil constricts. These coordinated changes are called the **near triad**.

![Defocus influences accommodation and disparity influences vergence. Cross-links allow each response to influence the other.](_assets/luma-003-coupling.svg)

*Figure 2. The arrows summarize functional influences. The diagram omits timing, saturation, neural pathways and the sign estimation required to decide which way to change focus. Blur magnitude alone can be similar on either side of best focus.*

The two systems interact. Accommodation can drive **accommodative convergence**, and convergence can drive **convergence accommodation**. The terms AC/A and CA/C describe the change in one response per unit of the other under specified measurement conditions. They refer to different experimental manipulations. One cannot estimate either ratio by taking the reciprocal of the other or by recording a preferred pixel offset.

In [Horwood and Riddell’s experiment](https://pubmed.ncbi.nlm.nih.gov/18538815/), 32 symptom-free young adults viewed targets from 33 cm to 2 m while the researchers varied blur, binocular disparity and looming cues. They measured both alignment and focusing responses. Removing disparity reduced how strongly both responses followed changes in distance. The reduction was smaller when the investigators removed blur or proximity information. The results also varied among participants. A general statement that blur controls focus and disparity controls alignment independently would miss the central finding.

Perceived proximity can contribute when the other signals are weak. [Fogt, Toole and Rogers](https://pubmed.ncbi.nlm.nih.gov/26875850/) describe stronger agreement across studies when blur and disparity feedback are absent than when both remain available. That distinction matters for a sparse calibration panel. A cross against black, a HUD in a textured scene and a real laptop visible through the glasses offer different evidence about range even at the same binocular coordinates.

## 3. Why the two ways of viewing a stereogram feel different

A printed stereo pair provides a particularly simple demonstration because the physical distance to the paper is known. Suppose the page is perpendicular to the viewing direction at distance $D_p$. Two dots are separated horizontally by $s$, centered on the midline. Assume $0<s<b_p$. For an uncrossed match the left eye selects the left dot and the right eye the right dot. The lateral separation of the two sight lines decreases from $b_p$ at the eyes to $s$ at the page. Extending them until their separation reaches zero gives

$$
Z_{\mathrm{uncrossed}}=\frac{b_pD_p}{b_p-s}.
$$

For the crossed match each eye selects the opposite dot. The signed separation at the page is now $-s$. The lines have already crossed by the time they reach the paper.

$$
Z_{\mathrm{crossed}}=\frac{b_pD_p}{b_p+s}.
$$

![A same-side match intersects beyond the printed page, while an opposite-side match intersects before the page.](_assets/luma-003-page.svg)

*Figure 3. The red dots lie on the page. The green points show the intersections of selected viewing directions. Both optical images still originate on the page. The drawing exaggerates lateral separation for readability.*

With a 40 cm viewing distance, 63 mm eye separation and a 30 mm dot separation, the uncrossed intersection lies at **76.4 cm** and the crossed one at **27.1 cm**. The printed detail requires about 2.50 D of accommodation in both cases. The equivalent vergence demands are 1.31 and 3.69 inverse metres. The two departures from the page have equal magnitude in reciprocal distance and opposite signs. Their departures in centimetres are very different.

As the dot separation approaches the eye separation, the uncrossed intersection recedes toward infinity. This is why enlarging a stereo pair on a monitor can make it much harder to view. A browser zoom changes the physical separation of corresponding points. With a repeating autostereogram, the repeat interval also determines which alternative matches are available. Exchanging which images are assigned to the eyes can reverse the sign of the relief, producing **pseudoscopic** depth. A pair prepared expressly for crossed viewing can preserve the intended depth order by exchanging the printed views first. See the [Oxford treatment of stereoscopic viewing](https://academic.oup.com/book/12056/chapter-abstract/161373943).

A preference for crossed viewing is consistent with finding one direction of decoupling easier in that task. It cannot identify the cause. The matching pattern, its size, the viewing distance and the starting fixation all affect the task. The same caution applies to a positive X preference in the glasses.

## 4. What changes when the target comes from a display

### Three paths from the scene to the eye

In **opaque virtual reality**, light from a physical scene is excluded from the intended image path. A renderer calculates a view for each eye. A panel and eyepiece turn each view into a distribution of light at the pupil. The eyepiece allows a very close physical panel to form a virtual image at a much greater optical distance. Measuring the gap between the panel and the cornea therefore tells us little about the accommodative stimulus.

In **video see-through augmented reality**, cameras capture the environment. Their images may be corrected for lens distortion, reprojected toward the estimated eye viewpoints, composited with virtual objects and displayed through the eyepieces. An image of a real keyboard travels through the same final display optics as a virtual label. The camera’s focus, capture latency and viewpoint introduce additional constraints. The eye receives the displayed reproduction of the keyboard.

In **optical see-through augmented reality**, light from the room reaches the eye through a transmissive optical path. A combiner also directs light from the display into the pupil. A real keyboard and a virtual label can be aligned in direction while providing different focus cues. The real path may introduce attenuation or distortion. In the Luma application a black background minimizes emitted display light, allowing the room to remain visible when the glasses transmit enough ambient light. Painting a black rectangle in WebGL cannot by itself remove photons arriving through the real path.

| Property | Opaque VR | Video see-through AR | Optical see-through AR |
|---|---|---|---|
| Physical marker seen by wearer | Absent from intended view | Captured and redisplayed | Visible through the optics |
| Main source of focus cues for room detail | No direct room detail | Final display optics and recorded blur | Transmitted light from the room |
| What a marker alignment tests | Requires an external reference | Camera and reprojection pipeline plus display | Relationship between transmitted and displayed directions |
| Can a screenshot contain the wearer’s entire view? | It captures the rendered scene before the eyepiece | It can include the camera composite | It omits the direct view of the room |

The proposed experiment uses that last distinction. A marker seen through the transmissive path supplies an independent direction in space. A marker drawn by the same uncalibrated renderer as the cross would simply repeat the assumptions of the renderer. [Itoh and colleagues’ survey of optical see-through displays](https://doi.org/10.1145/3453157) describes the optical and registration problems in this class of systems.

### Vergence–accommodation conflict in reciprocal distance

Let $F$ denote the optical distance of the virtual display image. Let $Z_v$ denote the distance at which the viewing directions for a displayed feature intersect. For a distance-corrected observer and ordinary positive distances, define the signed stimulus difference

$$
\Delta = \frac{1}{Z_v} - \frac{1}{F}.
$$

The first term expresses vergence demand in metre angles, the reciprocal of distance for the symmetric geometry. The second expresses accommodative demand in dioptres. They are numerically comparable on a reciprocal-metre scale. A metre angle maps to a physical rotation through the eye separation. A dioptre describes optical power. The subtraction summarizes a mismatch in equivalent target distance, without asserting that the two effector systems perform the same physical operation.

![Real targets trace a diagonal of matched demands. A simulated fixed-focus display changes vergence along a vertical line.](_assets/luma-003-conflict.svg)

*Figure 4. A hypothetical 2 m focal plane is used to make the units explicit. The vertical line is a set of possible stimuli. It gives neither a measurement of the Luma optics nor a comfort boundary.*

For this example, a 4 m virtual target produces $\Delta=-0.25$ inverse metres. A 1 m target gives $+0.50$. At 2 m it vanishes. An observer who changes fixation between the 1 m and 4 m targets must change vergence while the optical focus stimulus remains at 0.50 D. The cross-links described in Figure 2 can elicit an associated change in accommodation. Defocus feedback may then have to oppose that change.

Now include a laptop at 0.5 m. A direct view of its screen gives about 2 D of accommodative demand. Turning to a virtual cross with a 1 m vergence distance and a hypothetical 2 m optical distance changes the vergence demand by about 1 inverse metre and the accommodative demand by 1.5 D. Moving the virtual intersection to 0.5 m would remove the geometric vergence step while leaving that accommodative step intact. In this example the conflict *during fixation of the cross* would actually increase. Quick transitions and sustained comfort are different experimental outcomes.

### What experiments on discomfort establish

Three controlled studies answer distinct questions about this conflict.

[Hoffman, Girshick, Akeley and Banks](https://pubmed.ncbi.nlm.nih.gov/18484839/) used a display capable of changing the focus cues provided to the eye. More appropriate focus cues shortened the time needed to identify a stereoscopic stimulus, improved stereoacuity in a limited-time task, reduced perceived depth distortions and reduced reported fatigue and discomfort. The ability to manipulate focus cues separately is central to the inference. Comparing a real object with an unrelated game on a consumer headset would change many other variables at once.

[Shibata, Kim, Hoffman and Banks](https://pubmed.ncbi.nlm.nih.gov/21778252/) varied the viewing distance and sign of the conflict. At farther distances, stimuli behind the display plane were less comfortable under their conditions. At nearer distances, stimuli in front were less comfortable. Clinical measures helped predict individual susceptibility. A chart of their aggregate responses cannot determine an individual X value, especially when the optical focal distance of the device remains unknown.

[Kim, Kane and Banks](https://pubmed.ncbi.nlm.nih.gov/25448713/) then examined temporal variation. They compared changes at 0.01, 0.05 and 0.25 Hz under conditions in which the focus stimulus either tracked vergence demand or remained fixed. Faster variations produced somewhat greater discomfort, particularly with the fixed stimulus. These rates describe changes in simulated target distance. They have no direct correspondence to display refresh rate.

For an arcade scene this suggests a concrete evaluation. Hold text style, exposure duration, task and alignment constant. Compare a HUD at a stable disparity with one that repeatedly changes disparity as targets approach. Record reading errors and time to acquire an item separately from subjective comfort. The project has verified pixel placement. It has not conducted this human-subject comparison.

### What different display designs can change

A fixed-focus system can move the rendered copies, limit disparity excursions and avoid unnecessary rapid depth transitions. A software depth-of-field filter can also reduce high-frequency contrast in selected content. If a viewer then accommodates differently, detail discarded by the filter does not reappear. For a physically correct focus cue the light reaching different portions of the pupil must support the appropriate change in retinal image as the eye refocuses.

A **varifocal** system changes the optical distance of a display plane. A gaze-contingent design estimates the point of regard, obtains the depth of the selected surface and drives a tunable lens or moves the display. [Padmanaban and colleagues](https://pubmed.ncbi.nlm.nih.gov/28193871/) demonstrated prototypes using optical actuation and gaze tracking. The design must handle gaze errors near depth boundaries, actuator delay and any change of image magnification with focus. A head pose alone cannot tell whether the wearer is reading a nearby label or looking through it.

A **multifocal** system presents content at several optical distances. Intensity can be distributed between neighboring planes to approximate intermediate depths. [MacKenzie, Hoffman and Watt](https://pubmed.ncbi.nlm.nih.gov/20884597/) measured accurate accommodation with plane separations up to roughly one dioptre under their experimental conditions. Larger separations degraded the approximation. That result concerns the tested optical arrangement and stimuli. It supplies no universal spacing rule for all panels.

A **light-field display** samples ray direction as well as position. Different parts of the pupil can receive different views of a feature, allowing the retinal image to change with accommodation. In a microlens system the available panel samples must be distributed between spatial and angular resolution. [Lanman and Luebke’s prototype and rendering methods](https://research.nvidia.com/publication/2013-11_near-eye-light-field-displays) illustrate the hardware required. Producing two side-by-side images is a much more limited operation. It supplies different views to the two eyes without independently addressing directions across each pupil.

## 5. Reconstructing the Luma renderer

### The system boundary

The Linux project combines a VITURE Luma Ultra, the native tracking SDK, a Python WebSocket bridge and two browser clients. The tested side-by-side desktop mode was 3840 × 1200 at 90 Hz. Each eye occupied 1920 × 1200 in the fullscreen browser layout. The project recorded a tracking rate of about 120 samples per second. These are separate clocks. Several pose samples can arrive between frames, and a frame can be drawn with no new sample.

A pose contains translation and orientation. The bridge also conveys tracking status. This is sufficient to transform a virtual camera as the glasses move. It supplies neither the eye rotations inside the frame nor a measurement of lens accommodation. The code paths used in this experiment expose no measured pair of center-ray directions. A manufacturer specification for field of view constrains the angular span of a view. It cannot establish which direction in the room corresponds to the middle pixel.

The following references are relative to the `luma-linux` checkout at `18c2758`. The historical control uses `deb850d`. The current separation of controls first appeared in `1f24014`.

| File or API | What to inspect |
|---|---|
| `viture-web3d/bridge/viture_bridge.py` | The boundary between native tracking samples and browser messages. Trace which quantities are actually transmitted. |
| `viture-web3d/web/xr.js`, `ultraStereo()` | Recognition of the two verified fullscreen layouts. Check the browser’s CSS dimensions before interpreting a pixel. |
| `createView()` and `vfovForAspect()` | Projection, camera matrices, left and right viewports and the two fixed clipping rectangles. |
| `THREE.StereoCamera.update(camera)` | Converts eye separation and camera focus into eye transforms and asymmetric projections. |
| `stereoControls()` in `xr.js` | Keyboard handling, effective camera separation, CSS variables, preview markers and saved browser settings. |
| `web/optics.css` and `web/starfall.css` under `viture-web3d` | Cross construction, text effects, per-eye placement and plain mode. |
| `viture-web3d/smoke.mjs` and `viture-web3d/game-smoke.mjs` | Browser checks of rendered geometry and overlay placement. They run without observing an eye. |

The calibration cross is a browser overlay. Its fixed location in the viewport makes it head-relative. A simulated object at the same instant can have identical stereo coordinates and still behave differently under translation. A world-fixed point must move across the displays as the wearer moves sideways. A head-relative cross stays at the same coordinates. The resulting difference in motion parallax is another reason to avoid assigning an exact physical distance to the cross by appearance.

### Converting a display coordinate to a direction

The renderer uses a symmetric rectilinear camera with a 52° diagonal field of view, consistent with the [Luma Ultra product specification](https://www.viture.com/en-US/product/viture-luma-ultra-xr-glasses). Draw a line from the viewpoint to a corner of one eye image. Its transverse distance from the image center is the half-diagonal in pixels. Dividing by the tangent of half the diagonal angle gives the projection focal length expressed in CSS pixels.

$$
f=\frac{\sqrt{960^2+600^2}}{\tan(26^\circ)}=2321.1033\ \mathrm{px}.
$$

This $f$ converts a slope to a pixel displacement. It has no units of metres and gives no direct value for the optical distance $F$. With a displacement $x$ from the center, the direction relative to the center ray is $\arctan(x/f)$. Around the center, one pixel represents approximately $1/f$ radians, or **0.0247° per eye**. Opposing one-pixel shifts change the total angle by approximately **0.0494°**.

An actual eyepiece can distort the mapping. Its effective scale may vary with field position or pupil position. Browser zoom, compositor scaling, cropping and an incorrect fullscreen layout can also change how CSS coordinates reach the panel. Consequently this is an exact reconstruction of the chosen projection model and an estimate of the optical mapping. Dividing 52° by 1920 would use a diagonal angle with a horizontal length and would assume constant degrees per pixel.

### Why the old infinity setting moved the cross closer

For a point on the central axis at virtual depth $Z$, the left camera sits half a virtual eye separation to its left. In a parallel camera projection its horizontal displacement is $fb_v/(2Z)$. A constant projection shift subtracts the displacement that would occur at a chosen reference depth $C$. This ensures that objects at $C$ have equal local coordinates in the two views. The displacement in the left image becomes

$$
a_{\mathrm{old}}(Z,C)=\frac{fb_v}{2}\left(\frac{1}{Z}-\frac{1}{C}\right).
$$

The right image receives the opposite displacement. At $b_v=0.063$ m the coefficient is 73.1148 px·m. The historical cross always represented $Z=4$ m. The keys changed $C$. Increasing $C$ made the subtracted term smaller, so the left copy moved right and the right copy moved left.

| Historical setting $C$ | $1/C$ in m⁻¹ | Left shift for the 4 m cross | Left minus right |
|---|---:|---:|---:|
| 4 m | 0.250 | 0.00 px | 0.00 px |
| 8 m | 0.125 | +9.14 px | +18.28 px |
| Infinity | 0 | +18.28 px | +36.56 px |

The apparent contradiction disappears once one specifies which quantity went to infinity. It was the distance whose projected copies would coincide. The cross stayed at finite virtual depth. Under parallel optical centers and matching physical and virtual eye separations, the final angle corresponds to 4 m. An impression of three to four metres is compatible with that calculation. It is too imprecise to validate the assumptions.

### Independent placement and depth

The revised renderer fixes $C$ at 4 m, introduces a per-eye shift $X$, and scales virtual camera separation by $k$, the displayed Depth percentage divided by 100. For a point on the midline, positive forward $Z$ and the verified layout,

$$
a(Z)=X+k\frac{fb_v}{2}\left(\frac{1}{Z}-\frac{1}{4\ \mathrm{m}}\right).
$$

The expression concerns the center of the projected point and assumes it remains visible in both clipped viewports. The left local coordinate is $960+a$ and the right local coordinate is $960-a$. The full canvas adds 1920 to the right coordinate. The overlay uses the same constant alignment. Its central cross has no depth-dependent term. The two preview markers add the calculated displacements for 2 and 8 m.

![The two viewport centers are both at local coordinate 960. Left 1032 and right 888 produce a local difference of 144.](_assets/luma-003-pixels.svg)

*Figure 5. The right cross is at canvas coordinate 2808. Subtracting 2808 from 1032 directly would include the distance between the two viewport origins.*

| Depth scale | 2 m marker, left shift | Cross, left shift | 8 m marker, left shift | 2 m minus 8 m, per eye |
|---|---:|---:|---:|---:|
| 100% | 90.28 px | 72.00 px | 62.86 px | 27.42 px |
| 50% | 81.14 px | 72.00 px | 67.43 px | 13.71 px |
| 0% | 72.00 px | 72.00 px | 72.00 px | 0.00 px |

Subtracting the expressions for two depths eliminates both $X$ and the reference term. Their relative **pixel** disparity is $kfb_v(1/Z_1-1/Z_2)$. The exact angular difference can vary slightly with X because the arctangent is nonlinear. At zero depth the scene still contains occlusion, texture gradients, perspective and any motion cues the client renders. The depth-dependent binocular component has disappeared. The alignment term remains present.

The renderer applies the offsets by translating two WebGL viewports while keeping the scissor rectangles fixed. That prevents the contents of one view from being drawn into the other half. Near the edges a shift can clip content and expose an unused strip. At 72 px the translation is 3.75% of one eye’s width. A setting that improves the center can therefore cost useful field at the edge. Positive Y moves the left image up and the right image down. CSS coordinates grow downward, so the left CSS translation has the opposite sign to the WebGL translation.

### Reproducing the settings

Use the focused browser window in the full side-by-side layout. The panel should report stereo values. A key received by another window or intercepted by a desktop shortcut never reaches the page’s `keydown` handler.

| Keys | Effect in the current revision |
|---|---|
| `C` | Open or close the calibration display. |
| `.` and `,` | Increase or decrease X by one CSS pixel per eye. Hold for fine repetition. Shift changes the step to ten. The range is −96 to +96. |
| Up and Down in calibration | Adjust Y by one pixel per eye within ±10. |
| `T` in calibration | Toggle the 2 m and 8 m preview markers. |
| `[` and `]` | Change virtual IPD in millimetres, from 54 to 74. |
| `−` and `+` | Change Depth by five percentage points between 0 and 100. |
| `0` and `Shift+0` | Zero alone flattens depth and preserves alignment. Shift with zero restores the default optical controls. |
| `G` | Toggle dimmer plain text and remove supported shadows and filters. |
| Enter in calibration | Save settings in browser local storage under `luma.optics`. Check the save message. |

These are software limits. They do not specify clinically appropriate values. A saved profile belongs to the browser origin and can survive a reload. It carries no information about whether the glasses were reseated, whether corrective lenses changed or whether the desktop is still using the same scale.

The project’s earlier browser checks recorded cross centers of 1002 and 2838 at X = 42, including after selecting zero depth. At X = 96 the centers were 1056 and 2784. The isolated scene test also checked motion of rendered pixels under opposing X and Y offsets. The distinction between checking the overlay and checking the scene is essential. A CSS-only fix could pass a cross-position test and leave all scene objects misaligned. Neither test samples light after the eyepiece.

## 6. What the observation at +72 px can tell us

### Four meanings of baseline

In stereo graphics the **camera baseline** is the separation of the virtual viewpoints. In the current code its effective value is $kb_v$. The physical separation of the wearer's viewpoints, approximated by a measured distance IPD $b_p$, belongs to the observer. A third length, the separation of the optical assemblies or exit pupils, describes the placement of the hardware. None of these lengths specifies the directions of the two optical axes.

The question raised by the cross concerns a fourth quantity. When each display shows its own center pixel, where do the two apparent directions meet? Call this the **center-ray intersection distance** $B$. The term applies directly to symmetric coplanar rays. More generally, horizontal and vertical angular offsets can prevent the lines from meeting at all. We will first estimate the horizontal component near the center, for one wearer and one fit of the frame.

Let $\alpha_0$ be the inward angle of each center ray relative to straight ahead. A positive value describes converging centers. For a symmetric pair,

$$
q_0 = \frac{2\tan\alpha_0}{b_p}.
$$

If $q_0>0$, then $B=1/q_0$. If $q_0=0$, the centers are parallel. A negative value describes rays that separate as they extend forward. Reporting the signed $q_0$ avoids assigning a fictitious forward distance to divergent rays.

In the central rectilinear model the left image shift $X$ adds $\arctan(X/f)$ to the inward angle. The right image changes symmetrically. The intersection for an aligned cross is then

$$
Z_v(X)=\frac{b_p}{2\tan\!\left(\alpha_0+\arctan(X/f)\right)}
$$

when the resulting angle gives a forward intersection. This formula resolves the direction of the control. Increasing X increases inward demand and brings the intersection nearer within this domain.

### Reconstructing the one-metre observation

Under the parallel-center hypothesis, $\alpha_0=0$. The tangent and arctangent cancel exactly. With $X=72$ px and $b_p=0.063$ m,

$$
\theta=2\arctan(72/2321.1033)=3.55346^\circ,
\qquad
Z_v=\frac{2321.1033\times0.063}{144}=1.01548\ \mathrm{m}.
$$

The precision here makes the computation reproducible. The input assumptions do not justify millimetre accuracy in a physical interpretation. A 60 mm separation would yield 0.967 m and a 66 mm separation would yield 1.064 m under the same optical model. Changing the virtual IPD slider while the cross remains centered leaves its X displacement unchanged. Measuring the wearer’s IPD addresses a separate input to this calculation.

Suppose instead that the center rays already intersect at 4 m. Each center ray begins with an inward angle of about 0.451°. Adding the same pixel displacement now gives a total angle of about 4.46° and an intersection near 0.81 m. This second example uses 4 m because it is the renderer's reference distance and is easy to confuse with the optical alignment. There is no measurement establishing that the optical assembly has this property.

The impression of a target at roughly one metre is useful evidence about interface usability. It combines perceived size, the surrounding scene, eye movements, expectations and the available focus cues. An estimate of comfort cannot serve as a calibrated range measurement. In particular, interpreting an apparent one metre as exactly 1.000 m leads to a highly unstable inference about the center rays.

### What happens to the whole scene

For small central angles the reciprocal intersection distance is approximately $q_0+2a/(fb_p)$. Substitute the renderer equation and collect terms.

$$
q_v(Z)\simeq q_0+\frac{2X}{fb_p}
+k\frac{b_v}{b_p}\left(\frac{1}{Z}-\frac{1}{4\ \mathrm{m}}\right).
$$

This expression links the optical and software models. The first term comes from the fitted glasses. The second translates the entire scene in reciprocal distance. The last controls the slope of displayed demand against virtual inverse depth. With matched separations and full depth, the slope is one. The condition for metric agreement in this central approximation is then $q_0+2X/(fb_p)=1/(4\ \mathrm{m})$.

For parallel centers and a 63 mm eye separation that condition would require **+18.28 px**. A preferred setting of +72 px serves a different objective. It places the entire set of viewing directions nearer. The preview labels still describe the virtual scene.

| Virtual depth | Predicted reciprocal demand at +72, full depth | Predicted intersection with parallel centers |
|---|---:|---:|
| 2 m | 1.2348 m⁻¹ | 0.81 m |
| 4 m | 0.9848 m⁻¹ | 1.02 m |
| 8 m | 0.8598 m⁻¹ | 1.16 m |
| Infinite virtual depth | 0.7348 m⁻¹ | 1.36 m |

The last row is the mathematical limit of the projection. The actual camera has a finite far clipping plane. The calculation explains how an entire distant scene can occupy a relatively narrow range of near vergence demands. It also predicts a potential discrepancy during head motion. A scene point rendered eight metres away changes direction very little under a small lateral translation, even though its binocular intersection in this example is much closer. Adjusting X alone preserves the original perspective and motion parallax.

## 7. Separating an image defect from a binocular observation

The most useful first observation is whether the feature exists in the digital image. A screenshot records browser output before the display and eye optics. In Starfall the title uses a blue drop shadow and a gradient. The HUD and some labels use dark text shadows. The calibration cross is built from a border and two narrow CSS gradients. There is no programmed luminous halo around that cross. Antialiasing can still produce intermediate colors at edges.

The `G` control removes filters and shadows on the relevant elements and reduces their brightness. It also changes some backgrounds. If the appearance improves, several variables changed together. A more selective software experiment would hold foreground luminance and background constant while toggling only the shadow. The existing control is useful for finding a readable state, with limited value for assigning cause.

| Observation | What it helps establish | What remains open |
|---|---|---|
| A colored offset is present in a captured eye image | That component exists in the rendered pixels | Additional spread introduced downstream |
| The screenshot is clean but a bright edge spreads through one eyepiece | The captured pixels alone do not explain the appearance | Panel, optical reflections, eye position, correction and ocular optics |
| A second complete image disappears whenever either eye is covered | The doubling depends on binocular viewing in that observation | Whether the source is the stereo pair, the fitted optics or ocular alignment |
| An extra contour persists with only one eye viewing | A purely left–right mismatch cannot explain that contour | Which element in the single-eye optical path is responsible |
| The cross aligns centrally but text separates at one edge | A constant horizontal translation may be insufficient | Distortion, relative rotation, scale differences and pupil position |

A displaced second sharp image, a diffuse halo and a faint repeated contour are different reports. Record which eye sees the effect, the position in the field, the exact text style and whether it occurs away from the device. A screenshot from each half and a description of the through-lens view answer complementary questions. A handheld phone photograph adds a camera lens, pupil position, exposure processing and focus setting to the system. It is useful for documenting a repeatable artifact when those factors are controlled.

### Clinical boundary

Clear near vision does not rule out distance double vision. An eye examination can assess refraction and acuity separately in each eye, examine eye movements and compare alignment at near and distance. A **phoria** is a tendency toward misalignment revealed when binocular fusion is disrupted. A **tropia** is a manifest misalignment. Clinical testing distinguishes these under defined viewing conditions. A preferred image offset inside a headset cannot make that distinction. [Holmes’s review of one form of distance diplopia](https://pubmed.ncbi.nlm.nih.gov/36279481/) concerns a defined clinical population. A similar description of symptoms alone cannot establish that diagnosis.

> [!warning] Double vision outside the experiment
> Stop the display task if it causes double vision or discomfort. Avoid trying to force fusion. Arrange an eye examination for double vision in ordinary life, even if intermittent. Sudden onset or double vision with eye pain calls for urgent medical assessment. Seek emergency care for double vision after a head injury, or blurred or double vision accompanied by a severe headache or a dilated pupil. See the [NHS guidance on double vision](https://www.nhs.uk/symptoms/double-vision/).

The calibration procedure below concerns the optical mapping of a device. It can be performed with a camera in a fixture. It should never be used to derive a prism prescription or to decide whether an everyday symptom needs assessment.

## 8. Measuring the center directions through the glasses

### Choose the quantity before choosing the instrument

| Research question | Observable | Suitable method |
|---|---|---|
| Where did the renderer put the two copies? | Two local pixel coordinates | Inspect the canvas or DOM and verify each viewport |
| What real direction coincides with a particular pixel? | A physical and virtual marker superimposed in one optical path | Per-eye registration at known positions |
| At what distance is the virtual image optically sharp? | Focus setting that maximizes a calibrated contrast measure | Through-lens focus sweep at a controlled entrance pupil |
| How did the wearer align the eyes? | Two gaze directions during fixation | Calibrated binocular eye tracking with uncertainty estimates |
| How did the wearer accommodate? | Change in ocular refractive state | Dynamic objective refraction under suitable viewing conditions |
| Was the task usable? | Reported comfort, reading accuracy, acquisition time | Repeated task observations with controlled conditions |

The simplest way to choose a personal setting is a comfortable single cross followed by a short check of actual content. This directly answers a usability question. Estimating optical alignment requires an independent physical reference. For this project a real marker visible through the glasses provides that reference without requiring a calibrated eye tracker.

The method derives from a broader family of optical see-through registration procedures. In [Tuceryan and colleagues’ single-point active alignment method, SPAAM](https://web.ics.purdue.edu/~mtucerya/research/AR/Tuceryan2002.pdf), a user aligns a displayed target with a physical reference across observations so the system can estimate a projection. [Gilson, Fitzgibbon and Glennerster](https://pubmed.ncbi.nlm.nih.gov/18599125/) instead photographed tracked physical features and displayed content from within a headset to recover display parameters. The proposed experiment uses only near-axis horizontal observations. It has too few independent directions to recover a general projection matrix.

### A measurement that does not require binocular fusion

Use a thin, high-contrast physical ring whose center can be located even when its edge is a little blurred. Show a small virtual cross in only one eye’s view. With the other viewing path occluded, adjust the cross until it lies at the center of the ring. Repeat independently for the second path without moving the glasses relative to the head or moving the marker. An observer or camera can make these two registrations without ever fusing a stereo pair.

![A virtual cross is centered in a physical ring in each of two separate observations. The measured offsets are plus 55 and minus 49.](_assets/luma-003-match.svg)

*Figure 6. The dashed line is the local display center. The black ring is physical. The two example readings are synthetic. The common displacement would be lost by recording only the separation.*

Let $\ell$ and $r$ be signed horizontal offsets from each eye’s own display center, positive toward the viewer’s right in both images. Save these raw values before combining them.

$$
X_{\mathrm{match}}=\frac{\ell-r}{2},
\qquad M=\frac{\ell+r}{2}.
$$

The first quantity is the per-eye value the existing symmetric X control would supply. The second is the common translation needed to keep the pair centered on the marker. In Figure 6, $\ell=55$ and $r=-49$, giving $X_{\mathrm{match}}=52$ and $M=3$. Applying just +52 to the two eyes would reproduce the difference but miss the target center by three pixels in each image. A fixed symmetric slider cannot recover both unknowns in a single adjustment.

Record vertical offsets as well. A persistent relative Y error deserves separate investigation. A vertical offset that varies with horizontal position may indicate relative roll or distortion. A large common movement between repetitions suggests checking head motion, marker placement and the reference pose before interpreting the horizontal difference.

### Acquisition protocol

The supported model assumes a stationary frame, a visible real marker near the midline, an unchanged optical configuration, positive known axial distances and a locally symmetric pixel-to-angle mapping. Use the same browser scale and viewport dimensions throughout. The method estimates the registration of the **combined** display and transmitted paths for that fit. A shift introduced by a prescription insert or the see-through optics can appear in the result.

1. **Establish a reference plane.** Measure each distance from the plane of the eye viewpoints or a documented camera entrance-pupil plane. Record the correction if the tape starts at the front of the frame. An unrecorded offset matters most at the near end.
2. **Fix the geometry.** Support the frame or use a stable head position. Keep the physical ring on the central line at approximately eye height. Move the marker between distances along this line. Preserve the frame position, insert, optical settings and display mode.
3. **Sample reciprocal distance.** Begin with 1, 2 and 4 m if the space permits. They span 0.25 to 1 inverse metre, the range tested below. Intermediate positions such as 1.5 and 3 m can be reserved for prediction checks. A 6 or 10 m point extends the leverage toward the intercept if the marker can still be localized reliably. Scale the ring diameter with distance to keep its angular size comparable.
4. **Match each eye independently.** Start the cross on alternating sides of the ring. Alternate the eye measured first. Record both axes, eye order, time and pose at each acceptance. Avoid moving the frame when changing which eye is visible.
5. **Repeat without reseating.** Estimate the scatter of each eye’s readings and whether the two starting directions produce different means. Vary distance order so a slow drift does not consistently track distance.
6. **Refit after reseating.** Treat this as a new session. A change between sessions measures a source of variability that repeated clicks in the same fit cannot reveal.
7. **Check an unused distance.** Predict its raw half-difference, collect the two alignments and compare. Retain discrepancies in pixels even if a single distance estimate is also reported.

For a measurement affected by everyday double vision or difficulty seeing the marker clearly, use the instrument-based procedure or defer the task. A hard-to-localize ring is a source of measurement uncertainty. Increasing effort cannot supply missing optical information.

### Why the head must remain stable

Near the center a small yaw $\delta\psi$ in radians shifts the marker by approximately $f\delta\psi$ pixels. At the nominal scale, 0.025° corresponds to about one pixel. A sideways translation $\delta x$ shifts a target by approximately $f\delta x/D$. A 1 mm shift at 1 m moves the target by 2.32 pixels. If this happens between the left and right samples and affects only the second reading, it biases the half-difference by about 1.16 pixels.

A simultaneous common shift would mostly cancel in the subtraction. Sequential registration converts time variation into a differential error. If the allowed contribution to X from between-eye movement is $e$ pixels, a one-axis first-order budget is $|\delta\psi|\leq 2e/f$ for yaw alone or $|\delta x|\leq 2eD/f$ for translation alone. Combined motion must share the budget. The allowed error should come from the desired precision of the final estimate and the measured pose noise.

The current tracking stream can help flag a moving headset. It cannot see the frame slipping relative to the pupil. [Cutolo and colleagues](https://pubmed.ncbi.nlm.nih.gov/33501331/) studied the dependence of optical see-through registration on viewpoint displacement and depth in a specific short-focus system. Their measured working volume belongs to that apparatus. The general experimental lesson is to record where the observation was made relative to the optics.

### From readings to a fitted center

The required inward angle for a physical point at distance $D$ is $\arctan(b_p/(2D))$. Subtract the angle already supplied by the center direction and convert back to pixels. With $u=1/D$ and $a=fb_p/2$ the exact symmetric model becomes

$$
X(D)=f\tan\!\left(\arctan\frac{b_p}{2D}-\alpha_0\right)
=\frac{a(u-q_0)}{1+(b_p/2)^2u q_0}.
$$

In the 1 to 4 m example with a 4 m center intersection, the extra denominator term is at most 0.000249. The largest correction to a shift of about 55 pixels is below 0.014 px. This is small compared with integer adjustment steps. That error estimate justifies using the straight-line approximation for the trial.

$$
X(D)\simeq m u+c,\qquad m\simeq fb_p/2,\qquad c\simeq-mq_0.
$$

The intercept $c$ is the inferred shift required for a very distant marker. The horizontal crossing of the fitted line gives $q_0=-c/m$. If the intercept is negative and the slope positive, the center directions already converge. To align a distant marker, the display needs an outward shift. The sign follows directly from the choice of left minus right.

![Two lines of equal slope cross the zero-shift axis at inverse distances of zero and one quarter. Nearer markers need larger inward shifts.](_assets/luma-003-fit.svg)

*Figure 7. The straight lines use the small-angle approximation. The blue and red data describe two hypothetical optical alignments of the same nominal scale. No dots in this figure are measurements from the glasses.*

| Physical marker | Expected X with parallel centers | Expected X with centers meeting at 4 m |
|---|---:|---:|
| 1 m | +73.11 px | +54.84 px |
| 1.5 m | +48.74 px | +30.46 px |
| 2 m | +36.56 px | +18.28 px |
| 3 m | +24.37 px | +6.09 px |
| 4 m | +18.28 px | 0.00 px |
| 6 m | +12.19 px | −6.09 px |
| 10 m | +7.31 px | −10.97 px |
| Distant limit | 0.00 px | −18.28 px |

A single known-distance match can estimate $c$ if the slope is independently known. Fitting both terms requires at least two distinct distances. Two points define a line exactly, leaving no independent test of curvature. A third distinct distance supplies a check, and repetitions estimate random variability. A free slope determines the product of pixel scale and effective eye separation. Estimating both factors independently requires another observation, such as a measured IPD or a known angular separation presented to one eye.

## 9. A numerical trial before building the calibration tool

### One point near infinity

Suppose a future registration experiment really does yield +72 px for a marker exactly one metre from the eye plane. This would be a stronger observation than the original subjective impression. Even under these favorable assumptions and a fixed nominal slope of 73.11475 px·m, the inferred value is

$$
q_0 = 1 - \frac{72}{73.11475} \simeq 0.01525\ \mathrm{m}^{-1}.
$$

Taking the reciprocal gives approximately 65.6 m. That number invites a precision the measurement cannot support. Change the reading by a pixel and repeat the calculation.

| Matched X at exactly 1 m | Inferred $q_0$ in m⁻¹ | Interpretation of the central rays |
|---|---:|---|
| +71 px | +0.02892 | Intersection near 34.6 m |
| +72 px | +0.01525 | Intersection near 65.6 m |
| +73 px | +0.00157 | Intersection near 637 m |
| +74 px | −0.01211 | No forward intersection |

The instability occurs because the estimate subtracts two nearly equal quantities and then takes the reciprocal of the small difference. An error of 1 cm at 1 m changes inverse distance by about 0.01 m⁻¹. That alone is comparable to the inferred value. A measured IPD of 62 mm in place of 63 mm would also move the nominal slope to about 71.95 px·m. The sign of the estimate would change.

A useful report therefore gives the signed intercept in pixels, the fitted slope and the uncertainty in $q_0$. If a plausible interval spans zero, the data are compatible with parallel centers. Distances then have no finite upper bound on the converging side. A very large positive range returned by a calculator is a poor summary of that result.

### Comparing two measurement layouts

The script `scripts/01-fit.py` in LUMA-003 generates exact symmetric angular matches for two hypothetical systems. The first has a known 4 m intersection and the second has parallel centers. For each system it compares two sets of distances at equal cost. Each design has three distances with four observations per distance. Four repetitions give twelve rows in each calculation and make the effect of averaging easy to inspect. The result is a comparison at a fixed sample count, without any claim that four trials suffice for a person.

The near set uses 1, 1.25 and 1.5 m. It represents a small desk area. The wide set uses 1, 2 and 4 m. Both start at the same near point. The wide set approaches the intercept more closely and covers more of the inverse-distance axis. The script fits a straight line to each of three versions of the data.

- **Exact** uses the tangent model without added error. It tests the linear approximation.
- **Rounded** moves each symmetric observation to the nearest integer pixel. It tests the available adjustment granularity.
- **Biased** adds two pixels to every exact half-difference. The perturbation represents a repeatable differential error, such as a consistent difference between sequential alignments. Its size is twice the fine adjustment step and can be rescaled linearly.

For a true $q_0=0.25$ m⁻¹ the calculated results are as follows.

| Layout and input | Fitted slope, px·m | Intercept, px | Fitted $q_0$, m⁻¹ | Largest absolute residual, px |
|---|---:|---:|---:|---:|
| Near, exact | 73.089 | −18.266 | 0.24992 | 0.00032 |
| Wide, exact | 73.096 | −18.273 | 0.24999 | 0.00146 |
| Near, rounded | 75.000 | −20.000 | 0.26667 | 0.00000 |
| Wide, rounded | 73.429 | −18.500 | 0.25195 | 0.21429 |
| Near, biased | 73.089 | −16.266 | 0.22255 | 0.00032 |
| Wide, biased | 73.096 | −16.273 | 0.22263 | 0.00146 |

The near, rounded data produce the most instructive result. The three rounded X values are 55, 40 and 30 pixels. They fall exactly on $X=75u-20$. Every residual vanishes, yet the predicted intersection is **3.75 m**. The wide rounded set has a larger residual and predicts **3.97 m**, much closer to the true 4 m. Repeating the same rounded observation four times leaves this deterministic error unchanged.

The bias experiment exposes another limitation. Adding a constant to every X reading changes the intercept by exactly that constant. A least-squares fit with a free intercept has no residual evidence of the error. The wide design estimates an intersection near 4.49 m despite a maximum residual below 0.002 pixels. With truly parallel centers the same bias produces $q_0=-0.02735$ m⁻¹. The method would report divergent directions. Alternating eye order, changing the starting direction and checking against a camera are ways to investigate such a bias.

### How much precision comes from wider spacing?

A separate analytical calculation assumes independent, zero-mean errors with a standard deviation of one pixel in **each eye**. This is a unit-noise example chosen so the reader can multiply the answer by a measured per-eye standard deviation. The half-difference has variance $(1^2+1^2)/4=0.5$ px². Let $\sigma_X$ denote its standard deviation, $\bar u$ the mean inverse distance and $S_{uu}=\sum_i(u_i-\bar u)^2$. For ordinary least squares with known distances and equal variance,

$$
\operatorname{SE}(c)=\sigma_X
\sqrt{\frac{1}{n}+\frac{\bar u^2}{S_{uu}}}.
$$

The first term falls with the number of independent observations. The second measures the cost of extrapolating from the mean observed inverse distance to zero. Increasing the spread of inverse distances makes that extrapolation more precise. With twelve observations the near design gives **1.242 px** intercept standard error and the wide design gives **0.433 px**. The wider placement improves this component by a factor of **2.87** at the same observation count.

This calculation does not include the deterministic rounding and bias in the preceding table. A repeated measurement at the same rounded location is not an independent sample of quantization error. Uncertainty in the tape distance affects the horizontal coordinate of the regression. Reseating the frame can shift a whole group of readings together. Analyze individual sessions before combining results.

To propagate uncertainty through $q_0=-c/m$, retain the covariance of the fitted slope and intercept. In the parameter order $(m,c)$ the gradient is $(c/m^2,-1/m)$. Multiplying the covariance on the left and right by this gradient and its transpose gives the first-order variance of $q_0$. For repeated fittings it is also useful to compare the distribution of session estimates. The small within-session residuals cannot stand in for that distribution.

### A minimal implementation for a future measurement mode

The current `C` panel can test comfort and compare depth settings. It has a single symmetric X value and a single symmetric Y value. The experiment needs separate coordinates for each eye and a record of the physical marker distance. Reusing the existing per-eye overlay containers would let the experiment draw one cross at a time. Keep the saved comfort profile unchanged while measuring.

A proposed `K` mode would use `1` and `2` for the two individual views and `3` for a binocular inspection. Arrows would move the selected cross, with Shift for coarse movement. Enter would record the displayed eye, Space would advance the physical marker and Backspace would undo the last observation. These are proposed controls. They are absent from revision `18c2758`.

Each record should include a session identifier, marker identifier, distance and reference plane, eye, signed local coordinates, viewport dimensions, browser scale, timestamp, pose and starting direction. Include the optical configuration and any measured IPD with the session. A CSV or JSON export should retain individual trials, including rejected pairs and the reason for exclusion. Otherwise a later reviewer cannot distinguish drift from a stable bias.

~~~text
for each marker and paired trial in a single fitting:
    L = accepted left observation
    R = accepted right observation
    compare poses against the movement error budget
    u = 1 / marker.distance_metres
    X = (L.x_from_center - R.x_from_center) / 2
    M = (L.x_from_center + R.x_from_center) / 2
    Y = (L.y_up - R.y_up) / 2
    retain u, X, M, Y, eye order and original observations

fit X = m * u + c over the calibration distances
plot residuals against distance, time, M and eye order
predict X at a marker excluded from the fit
estimate q0 = -c / m and its uncertainty
report a forward distance only when the estimate supports it
~~~

A full two-dimensional calibration would also need off-axis targets, rotation, distortion and an eye-position model. That work becomes necessary for accurate registration across the field. A two-parameter horizontal fit is adequate for investigating the central cross because it makes the unknown angular scale and constant bias explicit. It cannot promise world-locked alignment away from the sampled region.

## 10. Measuring the optical focal distance independently

The preceding experiment finds the direction associated with a displayed pixel. Every observation can be made with a single sight line through the center of a pupil. To recover the optical distance of the virtual image, a measurement must also be sensitive to the distribution of light across the pupil.

One laboratory approach is a calibrated focus sweep. [Xu and colleagues](https://pubmed.ncbi.nlm.nih.gov/36607038/) describe an autofocus apparatus for measuring virtual image distance in near-eye displays using a tunable lens and image sharpness analysis. The following procedure describes the measurement principle. It does not reproduce the authors’ instrument or its accuracy.

1. **Calibrate the camera.** Photograph high-contrast targets at measured distances using the same focus mechanism, aperture and image processing planned for the test. Relate the focus setting at peak contrast to known optical demand. Include a distant reference or a calibrated collimator when the expected power is close to zero.
2. **Place the camera entrance pupil at the intended eye position.** Support the glasses and camera independently. Center the visible field and record lateral position, height and eye relief. A camera mounted in front of the glasses observes a different optical path.
3. **Present a monocular test pattern.** Use a stable target containing detail the camera can resolve. Suppress room reflections and automatic changes in exposure, sharpening and gain. Avoid clipping bright features, which can flatten the apparent contrast maximum.
4. **Sweep focus in both directions.** At each setting compute an edge or spatial-frequency contrast measure over the same region. Plot it against the calibrated inverse distance. Opposite sweep directions expose mechanical hysteresis. A broad maximum calls for an interval of plausible powers.
5. **Repeat for each eye and field position.** A difference across the field may reflect field curvature, aberration or camera placement. Record any adjustable optics and corrective inserts. Keep the pupil location fixed when comparing software settings.
6. **Change X while leaving the optical configuration unchanged.** Compare equivalent target regions and account for the change in field position. With a fixed focal surface the main expected change is direction. A reproducible shift of the sharpness peak would justify investigating field dependence or an optical adjustment.

A phone autofocus distance displayed in metadata can be useful during setup. Without calibration there is no established mapping from its reported value to the optical demand at the intended eye position. A camera that renders both distant references sharply may simply lack the depth resolution to distinguish them. Report the width of the focus peak in dioptres before converting it to metres.

A camera sweep measures the optical stimulus. To estimate the wearer’s response, an investigator would need to measure the eye while the wearer views the stimulus, preferably recording fixation and refractive state together. The glasses’ pose messages do not contain either signal. A person can perceive a sharp image over a range of focus settings, so a report of sharpness alone cannot supply the missing response data.

## 11. What the project establishes

The strongest result is a chain of testable predictions. The source and browser checks establish how X moves the two copies. The camera model converts those displacements to directions relative to the display centers. A physical registration experiment could determine the missing center directions for a particular fit. A calibrated focus sweep could then supply the independent focal distance. Together these would support an estimate of the vergence–accommodation stimulus difference. Measuring the wearer’s response would still remain a separate experiment.

The immediate engineering decision is to keep alignment and depth independent. A reader who has found a comfortable cross can reduce scene disparity without losing the chosen placement. The physical calibration should be stored separately from that preference. A measured value describes the optical setup during an experiment. A preferred value describes a person’s experience in a task. Overwriting one with the other would discard useful information.

For the next measurement, the most informative data are the separate left and right alignments at several known distances, with at least one marker well beyond the desk. The simulation shows why. A two-pixel systematic shift can move the inferred distance appreciably while leaving the fit visually excellent. The raw observations, eye order and repeated fittings are what make that error investigable.

### Reproducing this report

The project ticket is `ttmp/2026/12/17/LUMA-003--ocular-optics-and-binocular-calibration-for-see-through-displays/`. Run the following commands from that ticket directory. The first script uses Python and NumPy. The second uses only the Python standard library. Its output consists of seven self-contained SVG files in `design-doc/_assets/`. The ticket also includes `scripts/03-sources.py` for the evidence index, `scripts/04-proof.sh` for a rendered contact sheet and `scripts/05-vault.py` for publication checks.

~~~sh
python3 scripts/01-fit.py
python3 scripts/02-figures.py
~~~

The numerical output is archived in `sources/fit.txt`. The research index in `sources/evidence.md` links the published sources to the sections where they are used. The project evidence comes from the renderer revisions, the prior browser checks and the qualitative observations described above. The fitted datasets, the assumed 2 m optical plane and the example per-eye marker readings are synthetic. No optical bench measurement or clinical examination was performed for this report.

## Related project notes

- [[PROJECT REPORT - LUMA-001 - From USB head pose to stereo pixels on Linux]]
- [[ARTICLE - Why the cross looks closer at infinity - Stereo alignment and depth on the Luma Ultra]]
