// How many frames of a series are loaded, against the real engine and the phantom: the count
// follows what the mock server was asked for, goes up without going down while a series loads, and
// goes back to zero when the series leaves the screen.
import type { Browser } from 'playwright';
import { expectReady, type HeadlessInput, query, watch } from './harness.ts';
import './page-types.ts';

declare global {
  interface Window {
    /** The `loaded` of every `series:progress` event of one series, in order, from when a scenario started listening. */
    __dvProgress?: number[];
  }
}

const TIMEOUT_MS = 60_000;
/** Both CT series of the phantom have this many images, and the default prefetch radius covers them. */
const FRAMES = 64;

export async function scenarioProgress(browser: Browser, input: HeadlessInput): Promise<string[]> {
  const watched = await watch(browser);
  const { page, failures } = watched;
  try {
    input.mock.requestLog.length = 0;
    await page.goto(
      query(input, { wadoRoot: input.mock.url, study: input.studyUid, series: input.j2kSeriesUid }),
      { waitUntil: 'load', timeout: 180_000 },
    );
    if (!(await expectReady(watched))) return failures;

    await page.evaluate((uid) => {
      window.__dvProgress = [];
      window.__dvViewer?.on('series:progress', (change) => {
        if (change.seriesInstanceUID === uid) window.__dvProgress?.push(change.loaded);
      });
    }, input.j2kSeriesUid);

    // The series on screen is counted, with its total, as soon as it is drawn.
    const started = await page.evaluate(
      (uid) => window.__dvViewer?.progress.get(uid),
      input.j2kSeriesUid,
    );
    if (started?.total !== FRAMES) {
      failures.push(
        `the total of the series on screen is ${String(started?.total)}, not ${FRAMES.toString()}`,
      );
    }

    // Prefetching loads the rest. The count reaches the total...
    try {
      await page.waitForFunction(
        ([uid, total]) => window.__dvViewer?.progress.get(uid)?.loaded === total,
        [input.j2kSeriesUid, FRAMES] as const,
        { timeout: TIMEOUT_MS, polling: 100 },
      );
    } catch {
      const now = await page.evaluate(
        (uid) => window.__dvViewer?.progress.get(uid),
        input.j2kSeriesUid,
      );
      failures.push(`the count never reached ${FRAMES.toString()}: ${JSON.stringify(now)}`);
      return failures;
    }
    // ...which is the number of frames the server was asked for.
    const asked = new Set(
      input.mock.requestLog
        .filter(
          (entry) => entry.path.includes(input.j2kSeriesUid) && entry.path.includes('/frames/'),
        )
        .map((entry) => entry.path),
    ).size;
    if (asked !== FRAMES)
      failures.push(
        `the server was asked for ${asked.toString()} frames, not ${FRAMES.toString()}`,
      );

    // It only went up while the series was loading, and it was told about it.
    const seen = (await page.evaluate(() => window.__dvProgress)) ?? [];
    if (seen.some((value, at) => at > 0 && value < (seen[at - 1] ?? 0))) {
      failures.push(`the count went down while the series loaded: ${JSON.stringify(seen)}`);
    }
    if (seen.at(-1) !== undefined && seen.at(-1) !== FRAMES) {
      failures.push(`the last event said ${String(seen.at(-1))}, not ${FRAMES.toString()}`);
    }

    // Another series takes the viewport. The first one is given back, and its count goes to zero.
    await page.evaluate(
      (uid) => window.__dvViewer?.setViewportSeries('vp-0', uid),
      input.evrleSeriesUid,
    );
    try {
      await page.waitForFunction(
        ([gone, shown, total]) => {
          const viewer = window.__dvViewer;
          return (
            viewer?.progress.get(gone)?.loaded === 0 && viewer.progress.get(shown)?.loaded === total
          );
        },
        [input.j2kSeriesUid, input.evrleSeriesUid, FRAMES] as const,
        { timeout: TIMEOUT_MS, polling: 100 },
      );
    } catch {
      const [gone, shown] = await page.evaluate(
        ([first, second]) => [
          window.__dvViewer?.progress.get(first),
          window.__dvViewer?.progress.get(second),
        ],
        [input.j2kSeriesUid, input.evrleSeriesUid] as const,
      );
      failures.push(
        `after another series took the viewport, the first said ${JSON.stringify(gone)} and the second ${JSON.stringify(shown)}`,
      );
    }
    return failures;
  } finally {
    await page.close();
  }
}
