# Canvas performance: big canvases that follow your hand

Owner: sasensi. Decided 2026-12-03; the steps are in [../plans/canvas-performance.md](../plans/canvas-performance.md).

## The problem

On a big canvas the editor stops keeping up with the person using it. Measured on `main` in November (synthetic
canvases, Chrome on Windows, frames out of process as users get them):

- **Zooming and panning stutter.** A pinch zoom runs at 15 to 20 fps with 150 frames and 11 to 12 fps with 400,
  and the camera keeps moving one to two seconds after the hand has stopped.
- **Frames go blank.** After zoom to fit, 15 to 23 frames stay white for up to 2.5 s; with 400 frames some stay
  blank even while nothing happens.
- **Dragging one frame** runs at 8 to 9 fps with 150 frames and 5 fps with 400.
- **Opening** a canvas: the screen is complete after 3.1 s with 150 frames and 12 s with 400.
- **Memory:** Chrome holds 3.3 GB after zooming around 150 frames, 5 GB with 400.

The diagnosis then found three kinds of cause:

1. **Work Doop does for nothing.** Every camera step restyles the chrome of every frame (titles, outlines, badges
   that read `--zoom`) and forces a synchronous layout by reading the stage's size; a drag updates the store in a
   way that re-renders everything that reads the canvas.
2. **The camera.** Each zoom step changes the scale of every live iframe, and 250 ms after a zoom the world's CSS
   zoom changes, which lays out every frame document again.
3. **Off-screen frames cost as much as visible ones.** They lay out, run their animations and timers, and hold
   memory, wherever the camera is.

A branch fixed much of this in November (#689) and was shelved: 60 commits were too much to review or bisect, it
still flickered on Kevin's canvas, and a selection outline no longer sat pixel-exact on its shape, which no number
caught. These numbers are from `main` at that time; the new benchmark measures them again before anything changes.

## The goal

The canvas follows the hand on the canvases people really have. The reference is Kevin's doop.design canvas
(`/c/pAEZOg2hMg`): 95 frames over 6 pages, up to 28 frames on a page, 3.4 MB of HTML, components, tokens and
running animations, bigger than about nine canvases in ten. In production half the canvases with frames have 5 or
fewer, 90% have up to 66, 99% up to 421, and the largest about 1,500.

There is no target number. The work is a series of improvements: each change is better on the benchmark, makes
nothing worse, and is worth the code it adds.

## Principles

1. **Measure first.** A baseline on `main` before the first change, and the same benchmark on every change after.
2. **One cause per change.** Each pull request fixes one thing, small enough to read, understand and explain.
3. **The simplest fix that works.** Removing wasted work beats adding a mechanism; a new mechanism has to say what
   simpler option it beat. Over-engineering is the main risk this plan guards against.
4. **Nothing worse, in numbers or on screen.** The benchmark covers the numbers. What is on screen is covered by
   naming, for each change, the parts of the editor it could affect and checking them in the running app.
5. **The product rules hold.** An off-screen frame is never shown as an image of itself, nobody sees frames pop in,
   and animations keep running. Pausing animations off screen is a product decision, taken outside this plan.

## Scope

- **In:** the work Doop does for nothing on camera steps and drags (including frames re-rendering together, audit
  item Q52), the camera, the cost of off-screen frames, how fast a canvas opens in the browser, and the browser's
  memory.
- **Browsers:** measured and optimised on Chromium: Chrome and Edge on the web, the Windows app (WebView2) and the
  macOS app (CEF). Safari, Firefox and the Linux app (WebKitGTK) must keep working and are checked now and then;
  no time goes into making them faster.
- **Out:** anything on the server (what it sends when a canvas opens belongs to
  the server-state work), refactoring for its own sake (splitting FrameView or the store, audit items
  Q50 and Q53: a perf change takes out only the piece it needs), and the iOS and Android apps.

## Decisions

- **Done means better, not a target.** A change is taken when its benchmark rows are better, none is worse, and the
  code it adds is in proportion to what it buys.
- **"Worse" is measured against noise.** The benchmark runs `main` and the branch alternately and prints the median
  with its range; a row is worse only when the branch's runs all fall outside the range `main` shows against
  itself, by more than a small floor. No machine lock: the benchmark warns when the machine was busy.
- **The benchmark lives in the repo** for as long as this work runs: `bun run bench:canvas`, with a quick mode for
  working on a change and a full mode for when the change is mature. Its canvases are a copy of Kevin's canvas and
  two synthetic ones (60 and 400 frames on one page). Details in the plan, step 1.
- **Every pull request** opens with plain words: the problem, the fix and the trade-offs, told through a concrete
  scenario. Then the benchmark table (`main` and the branch), and the parts of the editor the change could affect,
  with what was checked in the running app and what still needs a look by hand.
- **#689 and the November notes** (kept outside the repo) are a map of causes and measurements. No code is copied
  from them; each fix is written again, small, on today's `main`.
