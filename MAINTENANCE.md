# Maintenance: development, release and signing

Notes for the author. Nothing here is needed to use the script.

Python is used only by the maintenance tools of `tools/` and `tests/`, on the author's machine: it is never
packaged, installed or run by the script.

## 1. Repository layout

| Path | Role |
|---|---|
| `scripts/StarlinkSweeper.js` | the PixInsight script: dialog, quarantine, settings; includes the core below |
| `scripts/StarlinkSweeperCore.js` | detection core of the script: parameters, numeric analysis, file reading, parallel scan. No `#include` and only top-level `var` / `function` declarations, so that it can be concatenated into the pipeline builder |
| `tests/make_synthetic_subs.py` | generates the synthetic validation frames (a few GB, a few minutes) |
| `tests/run_scan_pi.js` | runs the analysis of the script on a list of frames inside PixInsight, without the dialog: one JSON line per frame |
| `tests/compare_scans.py` | compares two runs of `run_scan_pi.js`, field by field |
| `tests/summarize_scans.py` | summarises two runs of `run_scan_pi.js` (older and newer detection) frame by frame: lines kept, lines dropped by the profile test, frames that change between listed and clean |
| `scripts/StarlinkSweeper-PipelineBuilder.js` | WBPP pipeline builder of the masking option (no menu entry). **Generated, do not edit**: `tools/build_pipeline_builder.py` |
| `scripts/StarlinkSweeperBuilderBody.js` | source of the builder: builds the pipeline, inserts the masking step, hands the copies to WBPP. Not packaged |
| `scripts/StarlinkSweeperMaskEngine.js` | source of the builder, masking engine: detection per registered frame, masks, masked copies, coverage, threads. Not packaged |
| `scripts/StarlinkSweeperMaskCore.js` | source of the builder, copy of ClarkeMask's `ClarkeMaskCore.js` (only the factory and namespace renamed): trail width, ends, mask drawing. Not packaged |
| `tools/build_pipeline_builder.py` | concatenates the sources into the builder |
| `tests/run_mask_pi.js` | runs the masking engine on registered frames outside WBPP (dry run or masked copies, serial or threads) |
| `tests/compare_mask_runs.py` | compares two runs of `run_mask_pi.js` (reports and mask pixels) |
| `tests/probe_mask_pi.js` | development probe: scan lines and ClarkeMask detection per direction, one JSON line per frame |
| `tools/build_repo.py` | builds the PixInsight update repository into `docs/` |
| `docs/` | served by GitHub Pages: `index.html`, `updates.xri`, the script archive, `.nojekyll` |
| `README.md`, `README.fr.md` | English and French documentation, each linking to the other |
| `CHANGELOG.md` | one entry per published version |

The script runs on the V8 engine of PixInsight (`#engine v8`, PixInsight 1.9.6 and later). The
PJSR classes (sizers, NumericControl, StdIcon, ...) are native: **do not `#include
<pjsr/*.jsh>`**, those headers belong to the legacy SpiderMonkey runtime. Constants are properties
of enumeration objects (`StdIcon.Warning`, `TextAlignment.Right`, `DataType.Int32`, ...), process
constants are read without `.prototype` (`IntegerResample.Average`), and the dialog is a class
extending `Dialog`. The update repository declares PixInsight 1.9.6 and later, the only version the
WBPP pipeline builder is tested with.

Parallel scan: `scanFiles()` runs `analyseFile()` on `Thread`
objects, one frame per thread, each in a JavaScript runtime of its own where nothing of the script
exists. The source of a scan thread is built by `threadSource()` from an explicit list of constants
and functions: **any function or constant that `analyseFile()` comes to use must be added there**
(a missing one shows as a `ReferenceError` on every frame of a threaded scan, and the threaded run
of `tests/run_scan_pi.js` reveals it). Inside a thread there is no image window and no process:
frames are read with `FileFormatInstance` and binned by hand (`readBinnedImage()`, same values as
`IntegerResample`), and `checkAbort()` polls the abort flag of the thread instead of processing
events. Check every change with `tests/run_scan_pi.js` in series and with `threads=0`.

## 2. Repositories

* **Development**: the private forge repository. Work happens on `dev/<topic>` branches, merged
  into `main` through pull requests reviewed by the author.
* **Publication**: only a final, validated version goes to the public GitHub repository
  `jps-34/StarlinkSweeper`, whose GitHub Pages site serves the PixInsight update repository from
  `docs/` (*Settings > Pages*, branch `main`, folder `/docs`):
  `https://jps-34.github.io/StarlinkSweeper/`.
  `updates.xri` is served by GitHub Pages; its `serverURL` makes PixInsight download the archive from
  jsDelivr, at the release tag, because jsDelivr publishes download counts and GitHub Pages does not.
  Push `main` and the tag together: without the tag on GitHub the archive cannot be downloaded.
  Counts: `https://data.jsdelivr.com/v1/stats/packages/gh/jps-34/StarlinkSweeper/versions`.

## 3. Signing (once and for all)

References: *The PixInsight Code Signing System*, installed with PixInsight under
`doc/docs/CodeSigning/CodeSigning.html`.

1. **Keys**: **SigningKeys** script (shipped with PixInsight). It creates a key pair in a
   password-protected `.xssk` file. Use a very strong password, keep the file backed up offline,
   **never in Git** (the `.gitignore` excludes it).
2. **Certified developer status (CPD)**: **SubmitCPD** script, with a developer identifier, the
   public key and an e-mail address. The PixInsight team reviews the request and gets back in touch
   if needed. It is an identity check, not a code review. Without this status, the signature is
   only recognised on your own machines.

## 4. Release of a version

`VERSION` lives in `scripts/StarlinkSweeper.js` and in `scripts/StarlinkSweeperMaskEngine.js` (written
in the HISTORY keyword of the masked frames).

1. On a `dev/<topic>` branch of the forge: set `VERSION` in those files, add the version line in the
   header of the script, add the CHANGELOG section, then build the update repository:

   ```bash
   python3 tools/build_pipeline_builder.py
   python3 tools/build_repo.py --user jps-34
   ```

   Signed releases (CPD identity `jps-34`, since 1.5.1), order matters: generate the builder, sign `scripts/StarlinkSweeper.js`
   with **CodeSign**, run `tools/build_repo.py`, sign `docs/updates.xri` last, then commit. Only the
   main script is signed: `StarlinkSweeperCore.js` is included by it (`#include`), so its signature
   covers the core, and the pipeline builder is evaluated by WBPP, which checks no signature. Before
   committing, run the signed script in PixInsight and check that its signature is verified: a
   `.xsgn` left from an older content would make PixInsight refuse the script for every user.
2. Pull request on the forge; after the merge into `main`, tag the merge commit:

   ```bash
   git tag -a vX.Y.Z -m "StarlinkSweeper X.Y.Z"
   git push origin vX.Y.Z
   ```

3. Publication on GitHub, from a separate publication folder (a clone of the GitHub repository,
   never a working clone of the forge): replace its content with the content of the forge `main`
   (`git archive`), check the diff (no local paths, no personal data), commit with the GitHub
   no-reply identity, tag, and push `main` and the tag. Then, in PixInsight, *Check for Updates*.

Test of a development version in PixInsight: *Script > Execute Script File*, pick
`scripts/StarlinkSweeper.js` in the local clone. The script runs without being installed; the
installed version stays in place.

## 5. Masking option (WBPP pipeline builder)

Loading. WBPP reads the builder as one text file and evaluates it from a class method (strict mode,
inside a block, `engine` in scope), where `#include` is not available. `tools/build_pipeline_builder.py`
therefore concatenates the sources, with `StarlinkSweeperCore.js` **inside a function** that keeps only
the `StarlinkSweeperScan` object it ends with: the core declares many top-level names (`background`,
`normalise`, `stage`, ...). Rerun the tool after any change to these sources, and commit its output. The
dialog simply `#include`s the core.

The pipeline. The builder calls `engine.pipelineManager.buildPipelineForLight()`, inserts a
`BPPOperationBlock` after each `Registration` operation in `engine.operationQueue.operations` (then
renumbers `__index__`), and appends a cleanup block. WBPP's frames move on through
`processingSucceeded( step, path )`, which sets `current`; the drizzle path is derived from `current`,
hence the copy of the `.xdrz` next to the masked copy and `addDrizzleFile()`. Only
`buildPipelineForLight()` and `operationQueue` are shown in WBPP's example: check the rest at each
WBPP version. The builder checks them itself before queuing anything (`checkWBPP()`), and the
frames before handing them the copies (`checkFrames()`); a missing part stops the run. Fast integration
groups get no `Registration` operation, hence no masking step: `fastIntegrationGroups()` reads the
POST groups (`groupsManager.groupsForMode()`, `isActive`, `fastIntegrationData.enabled`, `automatic`,
`manuallyChanged`); a group switched by the automatic integration mode stops the run, a group set by
hand (or WBPP's fast mode) only gets a warning. WBPP applies the automatic mode when it rebuilds the
groups, before it calls the builder (`StackEngine.rebuild()`). A stop is moved to the front of the
queue (`queueFirst()`), before the calibration of bias, dark and flat frames that WBPP queues before
the builder; an interruption cancels the last step, so `stopRun()` removes the copies and writes the
log itself. Messages are written when the run starts, never while building: WBPP runs the builder
again at almost every change in its window. Add a tested
version to `TESTED_WBPP` after a full validation with it. Do not untick *Image Integration* to run an integration of your own: WBPP would also
drop the weights, drizzle and autocrop.

Threads. A detection thread is built from `StarlinkSweeperScan.coreSource()` (the constants and
functions listed in `coreSource()`, also used by the scan of the dialog), the source of
`StarlinkSweeperMaskCoreFactory`, and the helpers listed in the engine's `threadSource()`. A
function used by the detection must be listed there; the threaded run of `tests/run_mask_pi.js`
reveals a missing one.

The default scan must stay unchanged: the masking-only behaviour (no-data bins, no cap on the
lines) is reached through optional arguments of `normalise()` / `analyseBinned()`. After any change
to the core, rerun `tests/run_scan_pi.js` against the previous version (section 6, step 3).

Refreshing the mask core from ClarkeMask: copy `scripts/ClarkeMaskCore.js`, rename
`ClarkeMaskCoreFactory` and `ClarkeMaskCore` to `StarlinkSweeperMaskCoreFactory` and
`StarlinkSweeperMaskCore`, keep the header, update the commit in it. StarlinkSweeper only calls
`binMean2()`, `detect()` and `rasterize()`.

Validation of a change to the masking:

1. Registered frames: run WBPP once without the builder (registration only is enough), keep its
   `registered/` folder.
2. Dry runs, serial and threaded, then compare (identical reports and mask pixels):

   ```bash
   PixInsight.sh -n --automation-mode --no-startup-scripts \
     -r="<clone>/tests/run_mask_pi.js,<out_1>,dry,1,<frame1>,<frame2>,..." --force-exit
   PixInsight.sh -n --automation-mode --no-startup-scripts \
     -r="<clone>/tests/run_mask_pi.js,<out_auto>,dry,0,<frame1>,<frame2>,..." --force-exit
   python3 -I tests/compare_mask_runs.py <out_1> <out_auto>
   ```

   Every frame with a visible trail must be masked, clean frames not; check the masks on a preview.
3. A headless WBPP run with the builder (paths without commas; `platesolve=false`, because plate
   solving rewrites the metadata saved by ImageSolver in the settings):

   ```bash
   PixInsight.sh -n --automation-mode --no-startup-scripts \
     -r="<PixInsight>/src/scripts/BatchPreprocessing/WBPP.js,automationMode=true,dir=<lights>,\
   outputDirectory=<output>,localNormalization=true,integrate=true,platesolve=false,\
   usePipelineBuilderScript=true,pipelineBuilderScriptFile=<clone>/scripts/StarlinkSweeper-PipelineBuilder.js" --force-exit
   ```

   Read `<output>/StarlinkSweeper/StarlinkSweeper.log`, and compare the masters with those of a run
   without the builder: along each masked trail, the perpendicular profile of the master (median
   along the trail, minus the background 150-250 px away) must show no peak above its uncertainty,
   while the unmasked master shows one. The registered frames must not carry the `StarlinkSweeper`
   HISTORY line, and only `.xdrz` and `.xnml` files must remain in `copies/`.

   The automation has no drizzle option: to test drizzle, use a test builder that starts with
   `engine.groupsManager.groupsForMode( BPP.GroupingMode.POST ).forEach( g => g.enableDrizzle() );`.
   The WBPP cache must be tested interactively, with two identical runs.

Notes: PixInsight does not follow symbolic links to frames; build test folders with hard links. In
the `-r="script,arg,..."` argument, a `;` makes the automation instance hang (it waits forever):
`tests/probe_mask_pi.js` therefore takes its options as `name=value+name=value`.

### The method in detail

The READMEs give the method in short. With the figures:

**Masking (WBPP pipeline builder).** On each registered frame, the scan of the dialog runs on the mean of the
channels with the bins of the registration borders (pixels at 0) left out, so that their edges are
not taken for lines, and with every line kept. Candidate lines score 18 or more (the list of the
dialog starts at 20: masking a few pixels costs little, a trail left in costs a band in the
master). Along each direction found, the trail detector of ClarkeMask (`StarlinkSweeperMaskCore.js`,
a copy of its core) works on the 2x2 mean of the frame: it rectifies the frame along the direction,
finds each thin trail (each member of a train separately, a slight bend allowed: long low-orbit trails
are not perfectly straight), measures where it rises above the noise (down to 0.5 σ per pixel on each
side: the wings) and where it ends, and draws the mask at full
resolution, 4 px wider on each side and 16 px longer at each end. Only the trails within 120 px of
a candidate line are masked. Each trail is then followed past the ends the detector found, segment
by segment, as long as its profile across the line still shows a thin peak on the line (at least 4
errors above the background, both sides back at the background); up to two segments without it are
bridged when it shows again beyond them. A faint trail is so masked along its whole length. Last, a
line whose two ends lie inside the frame is masked only when it is at least as long as a motion of
7.5 arcsec/s (half the apparent motion of a geostationary satellite) during the exposure: a trail that
starts and ends inside the frame lasted the whole exposure. The exposure and the image scale come from
the FITS keywords of each frame (`EXPTIME` or `EXPOSURE`, `FOCALLEN`, `XPIXSZ`, `XBINNING`); without
them the length is not checked, and the log says so (see *Requirements* in the README). An end closer than 64 px to the edge of the data
reaches it. A trail kept is then masked without gaps: between two of its pieces on the same line, the
gap is masked too. Its ends are not extended, since a satellite can enter the shadow of the Earth inside
the frame. A geostationary trail whole inside the frame (both ends inside, as long as the sidereal motion
during the exposure) is never joined to another: geostationary satellites line up along the Clarke belt.
Last, every frame of the group having been searched, each line kept is compared with the other frames:
it is measured again along the same line (same angle, position and ends) on up to 24 other registered
frames of the group, at the resolution of the detector. A satellite crosses a place of the sky once, so
nothing is there on the other frames. A line found at the same place on the other frames is part of the
sky and is not masked, nor a line that does not show as a thin trail on its own frame (at least two
sections of it standing out). Each line is measured against the background right beside it, position
by position along it, so that a bright area along the way neither hides a trail nor makes one. This check
needs at least 5 frames in the group; with fewer, the log says that it was skipped. It is made for the
lines of the scan everywhere, also near the geostationary belt (option `crossBelt`, false since 2.0.1;
true brings back the former rule, where the lines found by the scan on a frame whose field may hold
the belt were all masked without comparison). Without the declination or the image scale in the
header, nothing tells where the field lies: the lines found by the scan on such a frame are masked
without comparison, as before, and the log says so. Only a whole geostationary trail (both ends inside the
frame, as long as the sidereal motion during the exposure) is never compared, anywhere, nor joined to
another one when the gaps of a trail are filled.

So the scan is the same everywhere: a line it finds at the same place on the other frames is not
masked by it. Geostationary satellites follow one another along the belt, so another one can lie where
a trail was on a few other frames; a line is taken for sky only when three quarters of the other
frames show it. Whether the field may hold the belt (from the declination in the header, `DEC` or
`OBJCTDEC`, the image scale and the latitude of the site, `SITELAT`, or every latitude without it)
decides one thing: the second search below.

On the belt, a second search follows the scan and the comparison of its lines. It does not depend on
the scan: it adds every line that the scan does not mask, also one that the scan found and left
unmasked. A geostationary trail often begins or ends inside the frame, and the scan, made for lines
that cross the frame, can miss it. So each frame whose field may hold the belt is searched again along
the direction of the belt, with the detector of ClarkeMask, at the threshold of the detector first
(`coreK` 10), then at a lower one (`geoCoreK`, 5) for the lines not found yet: the direction is known,
geostationary satellites are faint, and every line is compared with the other frames. Both thresholds
are needed: at the lower one alone, a trail found at the first can be joined to a pale stretch and
then show on a part of its length only. The
direction comes from the astrometric solution of the group when a frame has one (the registration
reference first; a mirrored solution is detected and corrected), otherwise from the trails that the
scan found along one direction on at least 3 frames of the group (as the scan found them, before its
lines are compared), otherwise from the rotation angle of
the camera written in the header (`OBJCTROT`, `ROTATANG`; that of the registration reference). The header
does not tell whether the image is mirrored, so the search is then made along both possible directions,
and the log says how many lines were kept along each, with `**` when no trail confirms the angle. The
search covers 6° on either side
of that direction, since the inclined geosynchronous satellites cross the belt at an angle (and up to 7°
for a trail of the length a satellite of the belt leaves during the exposure). It also picks up lines that
are not trails, the diffraction spikes of bright stars for instance. So each line it finds is kept only
when it shows as a thin trail on its own frame, over at least three quarters of its length, and is
absent from the other frames at the same place. A line that stands out as a whole but shows on a part
of its length only is cut into the pieces that show (`geoSplit`: runs of at least two sections at 4
errors or more); the pieces replace the line, each is compared alone with the other frames, and the
gap between two pieces of one line both kept is masked, as between the pieces of a trail of the scan.
A line of which no piece shows over two sections in a row, absent from the other frames, is not
masked, and the log marks it with `**` and names its frame: most often it lies at a slight angle
across a trail that is masked anyway. A trail kept is then followed past the ends found by the
detector (`geoExtend`), as the trails of the scan are, while it still shows as a thin trail (4 errors
above the background over a segment, up to two segments bridged); the line is compared as the
detector found it, and the longer trail replaces it only once it is kept. The mask is not carried on
to the length a geostationary satellite covers during the exposure: a satellite can enter the shadow
of the Earth inside the frame. Comparing is safe for these lines: what belongs to the sky is there on nearly every frame, another
satellite of the belt on a few frames at most, and a line is taken for sky only when it is found on
three quarters of the other frames. The test is stricter for them than for the lines of the scan: the
other frames must show almost nothing at the place of the line. A line that could not be compared is not masked, and the log says how many. When nothing tells the direction of the belt, or with fewer than 5
frames in the group, this second search is not made and the log says so. Outside the belt nothing
changes.

## 6. Validating a change to the detector

The numeric core is the section of `scripts/StarlinkSweeperCore.js` between the `numeric core` and
`end of core` markers. The maintenance tools of `tests/` and `tools/` are Python scripts (numpy,
scipy and astropy for the synthetic set); the script itself needs no Python.

1. Generate the synthetic set once: `python3 tests/make_synthetic_subs.py <folder>`.
2. Scan it, and a few real subs, with the dialog (*Script > Execute Script File* on
   `scripts/StarlinkSweeper.js`). Every frame whose name starts with `sat_`, `starlink_` or
   `aircraft` must be listed, the `clean_*` and `star_spikes` frames must not; look at the previews.
3. A change that must not alter the results (porting, refactoring, speed): run
   `tests/run_scan_pi.js` with the previous and the new script on the same frames, in series and
   with `threads=0` (automatic thread count), and compare:

   ```bash
   PixInsight.sh -n --automation-mode --no-startup-scripts \
     -r="<clone>/tests/run_scan_pi.js,<before.jsonl>[,threads=0],<frame1>,<frame2>,..." --force-exit
   python3 -I tests/compare_scans.py <before.jsonl> <after.jsonl>
   ```

## 7. Versions and history

* Numbering `MAJOR.MINOR.PATCH`: patch = bug fixed with no intended change in results, minor = new
  feature, major = incompatible settings or results.
* Each published version has its `vX.Y.Z` tag. The PixInsight repository (`docs/`) only serves
  the latest one; older versions stay available through git.
* Full history: `git log --oneline --decorate`.
* Getting a file from an older version:
  `git show v1.0.0:scripts/StarlinkSweeper.js > StarlinkSweeper-1.0.0.js`

## 8. Still to check

* Behaviour on OSC (CFA) subs and on 3-channel files: only channel 0 is analysed.
* Scan time on very large folders (hundreds of frames): the previews are kept in memory for the
  threshold slider; a lower-resolution preview may be needed if memory becomes a problem.
