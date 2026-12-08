// How many frames of a series are loaded, against the real engine and the phantom: the count
// follows what the mock server was asked for, goes up without going down while a series loads, and
// goes back to zero when the series leaves the screen, whether it was drawn as slices or as a plane.
import type { Browser } from 'playwright';
import { expectReady, type HeadlessInput, query, watch } from './harness.ts';
import './page-types.ts';

interface ProgressEvent {
  readonly seriesInstanceUID: string;
  readonly loaded: number;
  readonly total: number;
}

declare global {
  interface Window {
    /** Every `series:progress` event from the moment the page made its viewer, in order. */
    __dvProgress?: ProgressEvent[];
  }
}

const TIMEOUT_MS = 60_000;
/** Both CT series of the phantom have this many images, and the default prefetch radius covers them. */
const FRAMES = 64;

export async function scenarioProgress(browser: Browser, input: HeadlessInput): Promise<string[]> {
  const watched = await watch(browser);
  const { page, failures } = watched;
  const j2k = input.j2kSeriesUid;
  const evrle = input.evrleSeriesUid;
  const progressOf = (uid: string): Promise<ProgressEvent | undefined> =>
    page.evaluate((id) => window.__dvViewer?.progress.get(id), uid);
  try {
    // Listening starts when the page makes its viewer, before the first frame is asked for.
    await page.addInitScript(() => {
      let made: Window['__dvViewer'];
      Object.defineProperty(window, '__dvViewer', {
        configurable: true,
        get: () => made,
        set: (viewer: Window['__dvViewer']) => {
          made = viewer;
          const events: ProgressEvent[] = [];
          window.__dvProgress = events;
          viewer?.on('series:progress', (change) => {
            events.push(change);
          });
        },
      });
    });
    input.mock.requestLog.length = 0;
    await page.goto(
      query(input, { wadoRoot: input.mock.url, study: input.studyUid, series: j2k }),
      {
        waitUntil: 'load',
        timeout: 180_000,
      },
    );
    if (!(await expectReady(watched))) return failures;

    // The series on screen is counted, with its total, as soon as it is drawn.
    const started = await progressOf(j2k);
    if (started?.total !== FRAMES) {
      failures.push(
        `the total of the series on screen is ${String(started?.total)}, not ${FRAMES.toString()}`,
      );
    }

    // Prefetching loads the rest. The count reaches the total...
    try {
      await page.waitForFunction(
        ([uid, total]) => window.__dvViewer?.progress.get(uid)?.loaded === total,
        [j2k, FRAMES] as const,
        { timeout: TIMEOUT_MS, polling: 100 },
      );
    } catch {
      failures.push(
        `the count never reached ${FRAMES.toString()}: ${JSON.stringify(await progressOf(j2k))}`,
      );
      return failures;
    }
    // ...which is the number of frames the server was asked for.
    const asked = new Set(
      input.mock.requestLog
        .filter((entry) => entry.path.includes(j2k) && entry.path.includes('/frames/'))
        .map((entry) => entry.path),
    ).size;
    if (asked !== FRAMES) {
      failures.push(
        `the server was asked for ${asked.toString()} frames, not ${FRAMES.toString()}`,
      );
    }

    // It was told about every step, and it only went up while the series was loading.
    const seen = ((await page.evaluate(() => window.__dvProgress)) ?? [])
      .filter((change) => change.seriesInstanceUID === j2k)
      .map((change) => change.loaded);
    if (seen.length < 2) {
      failures.push(`expected several series:progress events, got ${JSON.stringify(seen)}`);
    }
    if (seen.some((value, at) => at > 0 && value < (seen[at - 1] ?? 0))) {
      failures.push(`the count went down while the series loaded: ${JSON.stringify(seen)}`);
    }
    if (seen.at(-1) !== FRAMES) {
      failures.push(`the last event said ${String(seen.at(-1))}, not ${FRAMES.toString()}`);
    }

    // Another series takes the viewport. The first one is given back, and its count goes to zero.
    await page.evaluate((uid) => window.__dvViewer?.setViewportSeries('vp-0', uid), evrle);
    try {
      await page.waitForFunction(
        ([gone, shown, total]) => {
          const viewer = window.__dvViewer;
          return (
            viewer?.progress.get(gone)?.loaded === 0 && viewer.progress.get(shown)?.loaded === total
          );
        },
        [j2k, evrle, FRAMES] as const,
        { timeout: TIMEOUT_MS, polling: 100 },
      );
    } catch {
      failures.push(
        `after another series took the viewport, the first said ${JSON.stringify(await progressOf(j2k))} and the second ${JSON.stringify(await progressOf(evrle))}`,
      );
    }

    // The first series again, drawn as a plane: its frames come through the volume, and are given
    // back with it.
    await page.evaluate(
      (uid) => window.__dvViewer?.setViewportSeries('vp-0', uid, { orientation: 'coronal' }),
      j2k,
    );
    const mode = await page.evaluate(() => window.__dvViewer?.viewports.get('vp-0')?.mpr?.mode);
    if (mode !== 'volume') failures.push(`the plane was drawn as ${String(mode)}, not as a volume`);
    try {
      await page.waitForFunction(
        ([uid, total]) => window.__dvViewer?.progress.get(uid)?.loaded === total,
        [j2k, FRAMES] as const,
        { timeout: TIMEOUT_MS, polling: 100 },
      );
    } catch {
      failures.push(
        `the plane's frames were not all counted: ${JSON.stringify(await progressOf(j2k))}`,
      );
    }
    await page.evaluate((uid) => window.__dvViewer?.setViewportSeries('vp-0', uid), evrle);
    try {
      await page.waitForFunction((uid) => window.__dvViewer?.progress.get(uid)?.loaded === 0, j2k, {
        timeout: TIMEOUT_MS,
        polling: 100,
      });
    } catch {
      failures.push(
        `after the plane was given back, the count was ${JSON.stringify(await progressOf(j2k))}, not 0`,
      );
    }

    // A plane given back before its frames have come: Cornerstone is told that every frame of the
    // volume "arrived" so its listeners can go, and none of them is a frame that is loaded.
    await page.evaluate(
      (uid) => window.__dvViewer?.setViewportSeries('vp-0', uid, { orientation: 'coronal' }),
      j2k,
    );
    // The count and the place the later events start are read in the same turn that gives the
    // plane back, so no event can fall between them and the release.
    const { before, loaded: atRelease } = await page.evaluate(
      async ([uid, other]) => {
        const viewer = window.__dvViewer;
        const seen = {
          before: window.__dvProgress?.length ?? 0,
          loaded: viewer?.progress.get(uid)?.loaded ?? 0,
        };
        await viewer?.setViewportSeries('vp-0', other);
        return seen;
      },
      [j2k, evrle] as const,
    );
    await page.waitForTimeout(1500);
    const left = await progressOf(j2k);
    if (left?.loaded !== 0) {
      failures.push(
        `a plane given back before it loaded left ${String(left?.loaded)} frames counted as loaded`,
      );
    }
    // From what was loaded when the plane was given back, the count only goes down, to zero: no
    // event, the first included, reports more frames than were there.
    const after = ((await page.evaluate(() => window.__dvProgress)) ?? [])
      .slice(before)
      .filter((change) => change.seriesInstanceUID === j2k)
      .map((change) => change.loaded);
    const sequence = [atRelease, ...after];
    if (sequence.some((value, at) => at > 0 && value > (sequence[at - 1] ?? 0))) {
      failures.push(
        `the count went up after the plane was given back: ${JSON.stringify(sequence)}`,
      );
    }
    if (after.length > 0 && after.at(-1) !== 0) {
      failures.push(`the last event after the plane was given back said ${String(after.at(-1))}`);
    }
  } catch (error) {
    failures.push(`scenario aborted: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await watched.close();
  }
  return failures;
}
