```text
  .-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.

            .
       _.-"d8b"-._           .o8888888bo,        .od888888boo    ood88888
    .'    d888b    `.       d88888888888b      .d888888888888b   88888888
   /     d8888b      \     d8888""""""Y8b     .88888P""""""88b   8"""8888
  /     d888888b      \    8888b             .88888`        '`       8888
 |     d88888888b      |   88888o            d8888`                  8888
 |    d8888888888b     |   '88888888boo      88888                   8888
 |    888888888888     |    'Y8888888888b    88888     8888888       8888
 |   d888888888888b    |       """8888888b   88888     8888888       8888
  \ d8888888P"""888   /             '88888   d8888,      d8888       8888
   \d8888"       '8b /     o,        d8888   '88888,     d8888       8888
   d888"`-.    .-' Yb      888boooood8888b    '88888booood8888   .ooo8888oooo
   d8"     """"     Y      8888888888888P      'Y8888888888888   888888888888
  dP'                '      ""Y8888888"`         '"Y888888""`    888888888888
  '

            S t a r l i n k S w e e p e r   +   C l a r k e M a s k
  .-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.
```

# StarlinkSweeper

[![DOI](https://img.shields.io/badge/DOI-10.5281%2Fzenodo.25494581-blue)](https://doi.org/10.5281/zenodo.25494581) [![First published](https://img.shields.io/badge/first%20published-2026--10--18-blue)](https://doi.org/10.5281/zenodo.25494582)

**A PixInsight script that finds the light frames crossed by satellite trails, so you can leave
them out of the integration.** Point it at the folder of your subs, scan, check each suspect frame
on a preview with the trail drawn in red, then quarantine it or erase it. **With WBPP, you can also
keep those frames**: a pipeline builder masks only the pixels of their trails (see *Masking in WBPP*).

*Sweeps away the trails a certain billionaire's constellation leaves on your subs.*

*Version française : [README.fr.md](README.fr.md)*

## Version 2: project SG1

**I am very happy to announce this version 2: it merges StarlinkSweeper and
[ClarkeMask](https://github.com/jps-34/ClarkeMask) (geostationary trails).** In WBPP, one pipeline
builder now masks the trails of any field, on the geostationary belt or away from it, with nothing to
choose.

It was validated on heterogeneous sets of frames: fields on the geostationary belt, long focal lengths,
long exposures, Newtonian telescopes and their diffraction spikes. The first results are very
promising. ClarkeMask stays available as a tool of its own, for a list of registered frames outside
WBPP.

![A geosynchronous satellite on a whole frame, and its mask](docs/example_geosynchronous_masked.png)

*A geosynchronous satellite on a 300 s frame. Top, the whole frame: the trail is the short dash in the
red frame, lower right. It begins and ends inside the frame, as long as the motion of the satellite
during the exposure. Bottom, the same trail close up (*Zoom*), and its mask in red (*Mask*).*

![The low rejection map of a master integrated with this version](docs/example_rejection_low_map.png)

*The low rejection map of a hydrogen-alpha master integrated with this version (PixInsight view at 1:8).
The masked pixels are set to zero and the integration rejects them as low values, so this map shows
exactly what was masked. In a single campaign: the short, parallel trails of geostationary satellites, a
Starlink train and other low-orbit satellites.*

## SNR-preserving masking

> **Your trailed frames no longer have to be thrown away.** With WBPP, a pipeline builder keeps the
> frames crossed by a satellite trail and masks only the pixels of the trail, wings included. The
> rest of the frame still goes into the integration, so the signal-to-noise ratio of the master is
> almost untouched, where the quarantine loses the whole frame. This is a big improvement over the
> quarantine, available for now only through a WBPP integration: see
> [Masking in WBPP](#masking-in-wbpp-keep-the-frames).

![Starlink train detected on a narrowband sub](docs/example_starlink_train.png)

*A Starlink train on a real narrowband sub. Binned, background-subtracted, stretched; the detected
trails are drawn in red.*

## Why

Sigma-clipping rejection (Astro Pixel Processor, PixInsight ImageIntegration, Siril...) removes the
**core** of a satellite trail, but not its **wings**: a few pixels away from the centre, the trail
is only slightly above the noise of the sub, under any reasonable kappa. When there are not enough
subs to average them out, those wings survive as a faint straight band in the master, invisible on
the linear data, obvious once you stretch hard. The quality score of the pre-processing software
does not see it either: a trail changes neither star count, FWHM nor roundness, so the sub is kept.

When you do not have enough subs, the best fix is to leave the contaminated sub out of the
integration. StarlinkSweeper finds it; with WBPP it masks the trail instead, and the sub is kept.

## What it does

1. **Scan.** Every FITS / XISF light frame of the chosen folder (sub-folders included) is binned,
   background-subtracted and searched for straight lines in every direction. Flats, darks and bias
   found in the tree are recognised from their header and skipped, so a whole night's folder can be
   scanned as it is. Expect a few seconds per 60 Mpx frame and per processor; the frames are analysed in
   parallel (see *Parallel scan*).
2. **List.** Frames whose best trail scores 20 or more are listed, strongest first, with the angle
   of the trail and the fraction of the frame it covers; from the adjustable *Red above* level they
   are shown in red. A Starlink train shows as several parallel lines at the same angle.
3. **Check.** Click a frame to see it on the preview, the detected trails drawn in red over their
   detected extent; double-click to open the sub at full resolution in PixInsight.
4. **Act.** **Quarantine** moves the frame out of the scanned folder, into a `<folder>_trails`
   folder created next to it with the same sub-folders inside (scanning `.../Target/S1` puts them
   under `.../Target/S1_trails/...`), so that a stacking program importing the scanned folder
   recursively never sees them again; reversible by hand. **Erase** deletes the frame permanently,
   after a confirmation every time. **Quarantine red** moves every frame shown in red (score at or
   above the *Red above* level), **Quarantine all listed** the whole list. **Export CSV** writes the
   score of every scanned frame.

The *Red above* slider re-colours the list without re-scanning. Nothing is ever modified in the
frames themselves; quarantine folders (names ending with `_trails`) are never scanned.

## Requirements

| File | PixInsight |
|---|---|
| `scripts/StarlinkSweeper.js` + `scripts/StarlinkSweeperCore.js` (dialog: scan, quarantine) | 1.9.6 and later |
| `scripts/StarlinkSweeper-PipelineBuilder.js`, one self-contained file (masking in WBPP) | 1.9.6 and later; tested with WBPP 3.2.0 and 3.2.2 |

Input: FITS or XISF light frames, mono or CFA (read raw), calibrated or not.

**Recommended for the masking: complete headers.** Each frame should carry in its FITS header the
exposure (`EXPTIME` or `EXPOSURE`), the focal length (`FOCALLEN`) and the pixel size (`XPIXSZ`, with
`XBINNING` when binned), and also the declination of the field (`DEC` or `OBJCTDEC`) and the latitude of
the site (`SITELAT`). Capture programs such as N.I.N.A. write them. The masking uses them to compute
how long a satellite trail must be on the frame, and so to reject false detections, and to know whether
the field may hold the geostationary belt. The rotation angle of the camera (`OBJCTROT`, or `ROTATANG`)
helps too: on the belt it can give the direction of the belt when nothing else does. Without the
first ones these checks are skipped (the log says so) and a false detection can be masked. If your frames lack them, add them first, for example with the FITSHeader process.

## Installation

### From the PixInsight update repository (recommended)

1. *Resources > Updates > Manage Repositories*, add
   `https://jps-34.github.io/StarlinkSweeper/`
2. *Resources > Updates > Check for Updates*, then restart PixInsight.
3. The script appears under *Script > JPS > StarlinkSweeper*.

The repository and the script are signed with my Certified PixInsight Developer identity, `jps-34`.
If PixInsight reports an **unknown code signing identity** when you add the repository, install the
PixInsight update first (*Resources > Updates > Check for Updates*, then restart PixInsight): it
brings the database of certified developers that includes `jps-34`. Then check for updates again.

### Manual

Download `StarlinkSweeper.js` with its signature `StarlinkSweeper.xsgn`, `StarlinkSweeperCore.js` (included by the dialog) and
`StarlinkSweeper-PipelineBuilder.js` (selected in WBPP, needs nothing else) from `scripts/` into the
same folder, then either run `StarlinkSweeper.js` with *Script > Execute Script File*, or add its
folder with *Script > Feature Scripts > Add* so it shows up in the *Script > JPS* menu.

## Quick start

**With WBPP (recommended): the frames are kept, the trails are masked.**

1. In WBPP, *Pipeline* tab, tick **Pipeline builder** and select `StarlinkSweeper-PipelineBuilder.js`.
2. Run WBPP as usual, on all your lights. Details in *Masking in WBPP*.

**With any other stacking software: the trailed frames are set aside.**

1. **Lights folder**: choose the root folder of the subs (one filter, one target, or the whole
   night: it does not matter). *Include sub-folders* is on by default. The quarantine will be
   created next to this folder.
2. **Scan**. Progress is shown in the dialog and in the console; **Stop** interrupts cleanly.
3. Go through the list: click a frame, look at the preview, then **Quarantine** or **Erase**.
4. Re-run the integration without the quarantined frames.

Run it before integration, on the raw or calibrated lights. If a master already shows a faint
straight band after stretching, scan the subs that went into it: the contaminated one stands out
far above the others.

## Language

The interface is in English or French: **Langue / Language** list, next to the *Scan* button. The
choice is remembered; by default the language of the system. The window reopens in the chosen
language and keeps the results of the scan. The console and the CSV report stay in English.

## Parallel scan

The frames are analysed in parallel inside PixInsight, one per
thread, and the results stream into the list as they come; the scores are the same as one frame at
a time. **Threads**, in the *Scanner* box: **Auto** (default) uses as many threads as the
processors allowed in the PixInsight preferences, fewer when the available memory is short (each
thread holds one frame); **1** analyses one frame at a time. Nothing to install.

## Masking in WBPP (keep the frames)

Instead of setting a frame aside, WBPP can keep it and leave out only the pixels of its trails.
**This is the recommended way when you stack with WBPP**: a quarantined frame is lost entirely and the
signal-to-noise ratio of the master drops accordingly, while a masked frame keeps everything but its
trails (usually a small part of the frame), so the signal-to-noise ratio is almost untouched. For now
it needs a WBPP integration; the quarantine remains for any other stacking software.

1. In WBPP, *Pipeline* tab, tick **Pipeline builder** and select
   `StarlinkSweeper-PipelineBuilder.js` in the StarlinkSweeper folder (the *Masking in WBPP* box of
   the dialog shows its path). The Pipeline panel then shows a *StarlinkSweeper masking* step after
   each registration.
2. Run WBPP as usual, on all your lights: do **not** quarantine the frames you stack this way.

The builder queues WBPP's standard light pipeline and adds this step to it. Right after registration,
every registered light frame is scanned in every direction. Each trail found is masked, wings
included, each member of a Starlink train separately. A masked copy of the frame, with the masked
pixels at 0, is written to `<WBPP output>/StarlinkSweeper/copies/`, and the next steps of WBPP's
pipeline (local normalization, integration, drizzle) use this copy. WBPP's integration rejects those
pixels (range rejection at 0, the default for lights): each pixel is integrated from the frames that
are clean there, and the frame keeps everything else. The drizzle data of the copy records the masked
pixels as rejected. **Neither your source frames nor WBPP's files are modified.** A last step removes
the image copies.

In `<WBPP output>/StarlinkSweeper/`: the log `StarlinkSweeper.log`, and per group of frames one
compressed `<frame>_mask.xisf` per masked frame, `coverage.xisf` (fraction of the frames kept at
each pixel), `coverage.csv`, `frames.csv` (score, trails and masked fraction of every frame) and
`trails.csv` (angle, length and width of every masked trail). `copies/` keeps the `.xdrz` and `.xnml`
files of the masked frames.

**Disk space.** During the run, one full copy per masked frame, removed at the end. After the run,
a few tens of MB at most: compressed masks, coverage maps, reports and the `.xdrz` and `.xnml` files.

**Safety checks.** Besides the documented interface of WBPP's pipeline builder, the builder relies on
parts of WBPP that may change in a future version: it checks them before queuing anything, and
checks the frames before handing them the copies. If something is not as expected, or if a frame
cannot be processed, it stops the run with a message in the console, rather than letting WBPP
integrate unmasked frames. Its log names the version of WBPP; a version other than the tested one
is reported.

**Fast integration.** Fast integration has no registration step, so the frames of a group integrated
that way cannot be masked. WBPP's *Automatic integration mode*, on by default, switches every light
group of 200 frames or more to fast integration: the builder then stops the run before anything is
calibrated and names the groups. Uncheck the option, or set the integration mode of the group yourself
in the post-calibration panel. Fast integration set by hand is accepted: a warning says that the
frames of that group are not masked, and the other groups are.

**One pipeline builder per WBPP run.** On a second run with the same frames, registration comes from
WBPP's cache, while local normalization is computed again.

## Settings

| Setting | Meaning |
|---|---|
| **Lights folder** | Root folder to scan. FITS (`.fit`, `.fits`, `.fts`) and XISF files, any case. |
| **Include sub-folders** | Recursive scan (on by default). Quarantine folders (names ending with `_trails`) are skipped. |
| **Lights only** | On by default: frames whose `IMAGETYP` (or `FRAME`, `FRAMETYP`) header says flat, dark or bias are skipped and listed as such in the CSV report. Frames without the keyword are scanned. Untick to scan every frame. |
| **Red above** | Frames whose best trail scores at or above this value are shown in red: a trail that strong is never a false alarm, so **Quarantine red** moves them all in one go. Frames between the listing level and this value deserve a look at the preview. Changing it re-colours the list without re-scanning. |
| **Threads** | Frames analysed at the same time; see *Parallel scan*. |
| **Also search along the geostationary belt** | For the masking in WBPP only, on by default: on a field that may hold the geostationary belt, each frame is searched a second time along the direction of the belt (see *Satellites in a row*). Untick to mask only what the scan in every direction finds. Outside the belt the search is not made either way. |

Frames and lines are listed from a fixed score of 20 up. The score is a significance in units of
the frame's own noise (see *How it works*), so this level does not depend on exposure, gain or
camera: clean frames stay far below it, a visible trail lands several times above it. Red level,
options, threads, the search along the belt and the last folder are remembered from one session to the next; the
**Reset** button (bottom left, PixInsight style) forgets them all and restores the defaults.

Whatever the level, look at the preview before erasing.

## How it works, in short

1. The frame is binned 8×8 (mean). A large-scale background (median on a coarser grid, two passes)
   is subtracted; the result is expressed in robust σ and clipped to ±3 σ so stars and hot pixels
   weigh little.
2. A Radon-type line projection is computed every 0.25° at bin 16. Along each direction the broad
   structures (nebulae, gradients, clouds) are removed with a running low percentile, so only thin
   lines survive. The map is normalised by its own robust σ.
3. Each candidate line is refined at bin 8 with 0.05° steps.
4. Continuity test: the line is cut into 24 segments, each compared with its own local baseline
   (parallel bands on both sides). A trail must be present in at least 6 consecutive segments; the
   score is √run × median(segment significance), so a few bright crossings (nebula chord, star)
   cannot carry a line alone. A short line through a saturated star is a diffraction spike and is
   rejected.
5. Profile test: across the line, along its run, the median of the unclipped pixels is taken at
   each distance up to 9 binned pixels. A trail is a thin ridge: its peak must stand clearly above
   **each** side taken separately, which rejects the edges of nebulae, clouds and glows (a step is
   above one side only), and its shoulders, 2 and 3 binned pixels away, must not stay close to the
   peak, which rejects wide structures (filaments, bands of light). A second thin trail next to the
   line (satellite train, aircraft lights) raises one shoulder only and is accepted. The idea comes
   from the trail measurement of PixInsight's ImageAnalysis process.
6. Up to 5 lines are reported per frame. The frame score is the best line's score.

Validated on a synthetic full-frame set (clean sky, cloud, strong gradient, bright filaments,
diffraction spikes, trails from very faint to saturated, a satellite train, an aircraft, a trail
covering only part of the frame; `tests/make_synthetic_subs.py`) and on real subs: every trail is
detected and clean frames stay well below the listing level; only the bright-filament stress case
comes near it.

**Masking (WBPP pipeline builder).** On each registered frame:

1. The scan above looks for lines in every direction, a little more sensitive than the list of the
   dialog: masking a few pixels costs little, a trail left in costs a band in the master.
2. Along each direction found, the trail detector of ClarkeMask finds each thin trail (each member of
   a train separately), measures how wide it is, wings included, and where it ends, and draws the
   mask at full resolution with a small margin.
3. A faint trail is followed past the ends first found, as long as it still shows, and is masked
   without gaps.
4. A line that begins and ends inside the frame is masked only when it is long enough to be a
   satellite trail of that exposure (exposure and image scale from the header).
5. Each line kept is compared with the other frames of the group: a satellite crosses a place of the
   sky once, so a line found at the same place on the other frames is part of the sky and is not
   masked. This needs at least 5 frames in the group.
6. On the geostationary belt, a second search is added: see below.

The figures (thresholds, margins, numbers of frames) are in [MAINTENANCE.md](MAINTENANCE.md).

### Satellites in a row: Starlink trains and geostationary satellites

Satellites often come in a row, in two ways that call for two different strategies.

* **Low-orbit trains (Starlink).** Satellites launched together cross the frame side by side, within a
  few minutes: on one frame, a bundle of parallel trails. Each trail of the bundle is masked
  separately (a second trail next to a line does not hide it). These satellites move fast and never
  come back to the same place of the sky on the next frames: the comparison with the other frames
  applies, and a line found there too is sky.
* **Geostationary satellites.** They all lie along one line of the sky, the geostationary (Clarke) belt,
  and they drift along it at the same speed, the sidereal rate: on each frame, a trail as long as that
  motion during the exposure, and on the next frame the next stretch of the same line. Some share one
  orbital slot, a fraction of a degree apart, and follow one another along the belt: on the next frame,
  the second one lies exactly where the first one was. A comparison with the other frames then finds
  "something at the same place" on a few frames: it must not take a real trail for sky.

So the strategy depends on where the field lies, which the declination of the frame and the latitude
of the site tell:

* **Away from the belt**, the lines kept are compared with the other frames.
* **On the belt**, the scan works as everywhere else: a line it finds at the same place on the other
  frames is not masked by it. Then each frame is searched a second time along the direction of the
  belt, and a few degrees on either side for the inclined geosynchronous satellites, with the detector
  of ClarkeMask. This second search does not depend on the scan, and it is more sensitive: the
  direction is known, and geostationary satellites are faint. It finds the trails that begin or end
  inside the frame, which the scan can miss, and the faint ones. It also picks up lines that are not
  trails, the diffraction spikes of bright stars for instance, so a line it finds is kept only when
  it shows as a thin trail on its own frame and is absent from the other frames. What belongs to the
  sky is there on nearly every frame, another satellite of the belt on a few frames at most: a line is
  taken for sky only when most of the other frames show it.
* **Time.** On the belt, this second search makes the masking several times longer than away from
  it: that is expected, it is what finds the faint geostationary trails. Away from the belt it is not
  made, and the masking stays fast.
* **A whole trail.** A line of the second search that shows on a part of its length only is cut into
  the pieces that show; each piece is compared alone with the other frames, and the gap between two
  pieces kept is masked. A trail kept is then followed past the ends found first, while it still
  shows.
* **The direction of the belt** comes from the astrometric solution of the group when a frame has
  one, otherwise from the trails found by the scan, otherwise from the rotation angle of the camera
  in the header. The header does not tell whether the image is mirrored: both possible directions are
  then searched.
* **When the header does not tell where the field lies** (no declination or no image scale), the
  lines found by the scan are masked without comparison, and the log asks for the missing keywords.
* **When the tool is not sure** (a line of which no piece shows clearly enough, a direction that no
  trail confirms, a line that could not be compared), it does not mask, and the log marks it with
  `**`.

The second search can be switched off in the dialog (see *Settings*). Outside the belt it is never
made.

### Limits

* Very faint trails are not detected: below about 1 σ per pixel in the sub for a thin trail, and more
  in a field crowded with bright structures. The second search along the geostationary belt goes
  about twice as deep. In a master of N frames such a trail is N times fainter
  still.
* Long, bright and very straight nebula filaments can come near the listing level. That is what the
  preview is for.
* The scan of the dialog ignores, by design, the trails shorter than a quarter of the frame.
* Masking: a trail must span about a quarter of the line it lies on to be found (as for the scan), so a
  short trail is found in a corner, from about a tenth of the smaller image side, and not in the middle of
  the frame, except on the geostationary belt, where the second search finds the trails that begin and
  end inside the frame. Past the last piece found, a trail that fades out is masked only
  as far as it still shows. The local normalization reference built by WBPP from the masked frames has not been checked on
  its own (the masters were).
* Masking: with fewer than 5 frames in a group, the lines are not compared with the other frames, and
  only the length check rejects false detections.
* Masking: a line with both ends inside the frame, shorter than the length check asks, is not masked.
  A meteor or a flare that crosses the frame up to its edge is masked; one that lights up and goes out
  inside the frame is not.
* ImageAnalysis (PixInsight 1.9.6): with the masking, do not reject frames on its `Trails` property
  (for example `Trails < 1`): those frames would be lost instead of masked. WBPP does not use this
  property; the other measurements of ImageAnalysis are not affected.
* Masking with 6 frames or fewer: WBPP then integrates with percentile clipping, whose default
  thresholds are tighter on the high side (0.10) than on the low side (0.20). Where a trail was
  masked, the pixel keeps one frame less, and on such a small stack the clipping drops the higher of
  the remaining values more often: the masked trails come out as faint dark lines in the master. It
  is a side effect of WBPP's rejection for small stacks, not of the masks (the masked pixels are
  rejected). With 15 frames or more (ESD rejection) there is no such effect; between 7 and 14 frames
  (Winsorized sigma clipping) it has not been tested. For 6 frames or fewer, run WBPP without the
  pipeline builder.

## License

Copyright (c) 2026 Jacques Pouyaud. Released under the
[GNU General Public License, version 3 or later](LICENSE) (GPL-3.0-or-later): you may use, study,
share and modify it; any distributed work that includes this code must be released under the same
licence, with its source code. Versions up to 1.2.0 were released under the MIT License, which
still applies to copies of those versions.

**Credit request.** If you reuse the method or the code of StarlinkSweeper, in a script, an
application or a tutorial, please credit it by name with a link to this repository. This is a
request, not a licence condition; when the code itself is reused, the GPL already requires keeping
the copyright notice.

## Feedback and test frames

Bug reports and suggestions are welcome as GitHub issues. And if a result looks wrong on your frames (a
trail left in the master, something masked that should not be), do not hesitate to share the set of
frames: it is on varied sets that the tool gets better.

## Credits

*Code written by Claude (Anthropic), under the direction of Jacques Pouyaud, who defined the need,
tested it on his own data and validated the results.*

*The masking improvements of this version come from tests on varied sets of frames (fields on the
geostationary belt, long focal lengths, long exposures, Newtonian telescopes); some of these frames
were shared by AIP with its members.*
