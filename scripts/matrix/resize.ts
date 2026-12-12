// Viewports follow the size of their element, against the real engine and the phantom, whose
// picture is known exactly: a round body that fills 0.875 of the shorter side of the fitted image.
// What is checked is what is drawn: the size of each canvas, the pixels read back from it, and the
// state the viewer reports.
import type { Browser, Page } from 'playwright';
import { expectReady, type HeadlessInput, query, watch } from './harness.ts';
import './page-types.ts';

declare global {
  interface Window {
    /** What the viewer announced while a scenario changed the size of a box. */
    __dvResizeEvents?: string[];
  }
}

/** The body of the phantom, across, as a fraction of the shorter side of the box at zoom 1. */
const BODY = 112 / 128;
const POLL_MS = 100;
const TIMEOUT_MS = 10_000;

interface Look {
  /** The canvas as the engine made it, and the box it is shown in. */
  readonly width: number;
  readonly height: number;
  readonly boxWidth: number;
  readonly boxHeight: number;
  readonly ratio: number;
  /** Where the picture is: left, top, right, bottom, in canvas pixels. `undefined` when all black. */
  readonly box: readonly [number, number, number, number] | undefined;
  /** The grey in the middle of the canvas. */
  readonly middle: number;
  readonly canvases: number;
}

/** Reads the canvas of an element: its size, its box, and where the picture is. */
async function look(page: Page, selector: string): Promise<Look> {
  return page.evaluate((element) => {
    const canvases = document.querySelectorAll(`${element} canvas`);
    const canvas = canvases[0];
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error(`no canvas in ${element}`);
    const copy = document.createElement('canvas');
    copy.width = canvas.width;
    copy.height = canvas.height;
    const context = copy.getContext('2d');
    if (context === null) throw new Error('no 2D context');
    context.drawImage(canvas, 0, 0);
    const { data } = context.getImageData(0, 0, copy.width, copy.height);
    const at = (x: number, y: number): number => data[(y * copy.width + x) * 4] ?? 0;
    let left = copy.width;
    let top = copy.height;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < copy.height; y += 1) {
      for (let x = 0; x < copy.width; x += 1) {
        if (at(x, y) > 12) {
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      }
    }
    return {
      width: canvas.width,
      height: canvas.height,
      boxWidth: canvas.clientWidth,
      boxHeight: canvas.clientHeight,
      ratio: window.devicePixelRatio,
      box: right < 0 ? undefined : ([left, top, right, bottom] as [number, number, number, number]),
      middle: at(Math.floor(copy.width / 2), Math.floor(copy.height / 2)),
      canvases: canvases.length,
    };
  }, selector);
}

/** True when the canvas is the size of its box in device pixels, which is what a redraw makes it. */
function matches(shown: Look): boolean {
  return (
    shown.width === Math.round(shown.boxWidth * shown.ratio) &&
    shown.height === Math.round(shown.boxHeight * shown.ratio) &&
    shown.width > 0
  );
}

/** Waits for the viewer to redraw an element at the size of its box. Returns what it looks like then, drawn. */
async function follows(page: Page, selector: string): Promise<Look | undefined> {
  const started = Date.now();
  while (Date.now() - started < TIMEOUT_MS) {
    const shown = await look(page, selector);
    if (matches(shown)) {
      // Cornerstone draws on the next frame: let it.
      await page.evaluate(
        () =>
          new Promise<void>((done) => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                setTimeout(done, 300);
              });
            });
          }),
      );
      return look(page, selector);
    }
    await page.waitForTimeout(POLL_MS);
  }
  return undefined;
}

/** What the viewer reports for a viewport. */
async function stateOf(
  page: Page,
  id: string,
): Promise<{
  window: string;
  zoom: number | undefined;
  invert: boolean | undefined;
  imageIndex: number | undefined;
}> {
  return page.evaluate((viewportId) => {
    const found = window.__dvViewer?.getState().viewports.find((item) => item.id === viewportId);
    return {
      window: JSON.stringify(found?.window),
      zoom: found?.zoom,
      invert: found?.invert,
      imageIndex: found?.imageIndex,
    };
  }, id);
}

/** Records every view and state change the viewer announces, to see that a resize announces none. */
async function listen(page: Page): Promise<void> {
  await page.evaluate(() => {
    const events: string[] = [];
    window.__dvResizeEvents = events;
    const viewer = window.__dvViewer;
    if (viewer === undefined) throw new Error('no viewer');
    for (const name of ['viewport:camera', 'viewport:voi', 'viewport:image', 'state:changed']) {
      viewer.on(name, (payload) => {
        events.push(`${name} ${payload.origin ?? ''}`.trim());
      });
    }
  });
}

const announced = (page: Page): Promise<string[]> =>
  page.evaluate(() => [...(window.__dvResizeEvents ?? [])]);

const close = (a: number, b: number, tolerance: number): boolean => Math.abs(a - b) <= tolerance;

/** Checks that the picture in a canvas is round, and as big as `zoom` times the fit says. */
function checkPicture(
  failures: string[],
  label: string,
  shown: Look,
  zoom: number,
  clipped = false,
): void {
  if (shown.box === undefined) {
    failures.push(`${label}: the canvas is black`);
    return;
  }
  const [left, top, right, bottom] = shown.box;
  const across = right - left + 1;
  const down = bottom - top + 1;
  const expected = zoom * BODY * Math.min(shown.width, shown.height);
  if (!clipped && !close(across / down, 1, 0.06)) {
    failures.push(
      `${label}: the body is ${across.toString()} by ${down.toString()} pixels, which is not round`,
    );
  }
  // Only the side that is not cut off by the canvas says how big the picture is.
  const measured = shown.width <= shown.height ? down : across;
  const side = clipped ? Math.min(across, down) : measured;
  if (!close(side / expected, 1, 0.07)) {
    failures.push(
      `${label}: the body is ${side.toString()} pixels across, expected ${Math.round(expected).toString()} at zoom ${zoom.toString()} of a ${shown.width.toString()} by ${shown.height.toString()} canvas`,
    );
  }
}

/** Sets the width and height of the viewport's box, in CSS pixels. */
async function resizeBox(
  page: Page,
  selector: string,
  width: number,
  height: number,
): Promise<void> {
  await page.evaluate(
    ({ element, w, h }) => {
      const target = document.querySelector<HTMLElement>(element);
      if (target === null) throw new Error(`no ${element}`);
      target.style.cssText = `width:${w.toString()}px;height:${h.toString()}px;flex:none;background:#000`;
    },
    { element: selector, w: width, h: height },
  );
}

/** The viewport of the phantom, in a box that changes size: a panel closing, a window resizing, a tab shown. */
export async function scenarioResize(browser: Browser, input: HeadlessInput): Promise<string[]> {
  // A device pixel ratio of 2, as in the report: the canvas is twice its box.
  const watched = await watch(browser, false, 2);
  const { page, failures } = watched;
  try {
    // The second scenario below needs the box hidden from the first paint, so the viewer draws into nothing.
    await page.goto(
      query(input, { wadoRoot: input.mock.url, study: input.studyUid, series: input.j2kSeriesUid }),
      { waitUntil: 'load', timeout: 180_000 },
    );
    if (!(await expectReady(watched))) return failures;
    await resizeBox(page, '#viewport', 480, 702);
    const before = await follows(page, '#viewport');
    if (before === undefined) {
      failures.push('the canvas never took the size of a 480 by 702 box');
      return failures;
    }
    if (before.ratio !== 2) failures.push(`the device pixel ratio is ${before.ratio.toString()}`);
    checkPicture(failures, 'at 480 by 702', before, 1);

    // A zoom of one half: the whole body is on screen at every size, so its size can be measured.
    await page.evaluate(async () => {
      await window.__dvViewer?.viewports.get('vp-0')?.setZoom(0.5);
    });
    await page.evaluate(async () => {
      await window.__dvViewer?.viewports.get('vp-0')?.setWindow(60, 350);
    });
    await follows(page, '#viewport');
    const set = await stateOf(page, 'vp-0');
    const half = await look(page, '#viewport');
    checkPicture(failures, 'at zoom 0.5 in 480 by 702', half, 0.5);
    await listen(page);

    // The box narrows, as it does when a side panel opens beside it.
    await resizeBox(page, '#viewport', 180, 702);
    const narrow = await follows(page, '#viewport');
    if (narrow === undefined) {
      failures.push('the canvas never took the size of a 180 by 702 box');
      return failures;
    }
    const aspect = narrow.width / narrow.height;
    if (!close(aspect, 180 / 702, 0.005)) {
      failures.push(
        `the canvas is ${narrow.width.toString()} by ${narrow.height.toString()}, its box is 180 by 702`,
      );
    }
    if (narrow.canvases !== 1) failures.push(`${narrow.canvases.toString()} canvases in the box`);
    checkPicture(failures, 'at zoom 0.5 in 180 by 702', narrow, 0.5);
    const after = await stateOf(page, 'vp-0');
    if (JSON.stringify(after) !== JSON.stringify(set)) {
      failures.push(`the view changed: ${JSON.stringify(set)} then ${JSON.stringify(after)}`);
    }
    const said = await announced(page);
    if (said.length > 0) failures.push(`a resize announced ${said.join(', ')}`);

    // The box widens again, and a window resize does the same.
    await resizeBox(page, '#viewport', 700, 300);
    const wide = await follows(page, '#viewport');
    if (wide === undefined) {
      failures.push('the canvas never took the size of a 700 by 300 box');
      return failures;
    }
    checkPicture(failures, 'at zoom 0.5 in 700 by 300', wide, 0.5);
    if (JSON.stringify(await stateOf(page, 'vp-0')) !== JSON.stringify(set)) {
      failures.push('the view changed when the box widened');
    }

    // Zoom 1 is the fit, and stays the fit.
    await page.evaluate(async () => {
      await window.__dvViewer?.viewports.get('vp-0')?.setZoom(1);
    });
    await resizeBox(page, '#viewport', 250, 500);
    const fitted = await follows(page, '#viewport');
    if (fitted === undefined) {
      failures.push('the canvas never took the size of a 250 by 500 box');
      return failures;
    }
    checkPicture(failures, 'at zoom 1 in 250 by 500', fitted, 1);

    // A burst of sizes, as a splitter drag makes, ends at the last one.
    await page.evaluate(async () => {
      const target = document.querySelector<HTMLElement>('#viewport');
      if (target === null) return;
      for (let width = 480; width >= 220; width -= 20) {
        target.style.width = `${width.toString()}px`;
        await new Promise<void>((done) => {
          requestAnimationFrame(() => {
            done();
          });
        });
      }
    });
    const dragged = await follows(page, '#viewport');
    if (dragged === undefined) failures.push('the canvas never settled after a drag');
    else checkPicture(failures, 'after a drag to 220 by 500', dragged, 1);

    // A box that is hidden and shown again.
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('#viewport')?.style.setProperty('display', 'none');
    });
    await page.waitForTimeout(300);
    await resizeBox(page, '#viewport', 400, 400);
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('#viewport')?.style.setProperty('display', 'none');
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('#viewport')?.style.removeProperty('display');
    });
    const shownAgain = await follows(page, '#viewport');
    if (shownAgain === undefined) failures.push('the canvas never took the size of a shown box');
    else checkPicture(failures, 'after being hidden and shown', shownAgain, 1);

    // Pan is kept as a fraction of the picture: drag with the pan tool, then change the box.
    await page.evaluate(async () => {
      await window.__dvViewer?.tools.setActive('pan');
    });
    await resizeBox(page, '#viewport', 500, 500);
    await follows(page, '#viewport');
    const box = await page.locator('#viewport').boundingBox();
    if (box !== null) {
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 60, y + 40, { steps: 8 });
      await page.mouse.up();
    }
    await page.evaluate(async () => {
      await window.__dvViewer?.viewports.get('vp-0')?.setZoom(0.5);
    });
    await follows(page, '#viewport');
    const panned = await look(page, '#viewport');
    await resizeBox(page, '#viewport', 250, 500);
    const pannedAfter = await follows(page, '#viewport');
    if (panned.box === undefined || pannedAfter?.box === undefined) {
      failures.push('the picture was lost when a panned view changed size');
    } else {
      // The picture is half the size on a canvas half as wide, so the pan is half as far: the same
      // part of the picture stays under the same part of the canvas, and is not pushed out of it.
      const offset = (shown: Look): readonly [number, number] => {
        const [left, top, right, bottom] = shown.box ?? [0, 0, 0, 0];
        return [
          (left + right) / 2 - shown.width / 2,
          (top + bottom) / 2 - shown.height / 2,
        ] as const;
      };
      const [x, y] = offset(panned);
      const [afterX, afterY] = offset(pannedAfter);
      const scale =
        Math.min(pannedAfter.width, pannedAfter.height) / Math.min(panned.width, panned.height);
      if (Math.abs(x) < 20 || !close(afterX, x * scale, 6) || !close(afterY, y * scale, 6)) {
        failures.push(
          `a pan of ${x.toString()}, ${y.toString()} pixels became ${afterX.toString()}, ${afterY.toString()}, expected ${(x * scale).toString()}, ${(y * scale).toString()}`,
        );
      }
    }
  } catch (error) {
    failures.push(`scenario aborted: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await watched.close();
  }
  return failures;
}

/** A viewport whose box has no size when the series is first drawn, as in a tab that is not shown yet. */
export async function scenarioResizeHidden(
  browser: Browser,
  input: HeadlessInput,
): Promise<string[]> {
  const watched = await watch(browser, false, 2);
  const { page, failures } = watched;
  try {
    // The viewport is hidden from the first paint, so the series is drawn into a box with no size.
    await page.addInitScript(() => {
      const hide = new MutationObserver(() => {
        // The head does not exist until the parser reaches it.
        const head = document.querySelector('head');
        if (head === null) return;
        const style = document.createElement('style');
        style.id = 'dv-hidden';
        style.textContent = '#viewport{display:none!important}';
        head.append(style);
        hide.disconnect();
      });
      hide.observe(document, { childList: true, subtree: true });
    });
    await page.goto(
      query(input, { wadoRoot: input.mock.url, study: input.studyUid, series: input.j2kSeriesUid }),
      { waitUntil: 'load', timeout: 180_000 },
    );
    if (!(await expectReady(watched))) return failures;
    const hidden = await page.evaluate(() => document.querySelector('#viewport')?.clientWidth);
    if (hidden !== 0) failures.push(`the box was ${String(hidden)} pixels wide, not hidden`);
    const set = await stateOf(page, 'vp-0');

    await resizeBox(page, '#viewport', 400, 600);
    await page.evaluate(() => {
      document.querySelector('#dv-hidden')?.remove();
    });
    const shown = await follows(page, '#viewport');
    if (shown === undefined) {
      failures.push('the canvas never took the size of the box once it was shown');
      return failures;
    }
    checkPicture(failures, 'a viewport first drawn hidden, 400 by 600', shown, 1);
    if (JSON.stringify(await stateOf(page, 'vp-0')) !== JSON.stringify(set)) {
      failures.push('the view changed when the box was shown');
    }
  } catch (error) {
    failures.push(`scenario aborted: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await watched.close();
  }
  return failures;
}

/** Two viewports side by side: each follows its own box, and one that comes with the layout does too. */
export async function scenarioResizeLayout(
  browser: Browser,
  input: HeadlessInput,
): Promise<string[]> {
  const watched = await watch(browser);
  const { page, failures } = watched;
  try {
    await page.goto(
      query(input, { wadoRoot: input.mock.url, study: input.studyUid, series: input.j2kSeriesUid }),
      { waitUntil: 'load', timeout: 180_000 },
    );
    if (!(await expectReady(watched))) return failures;
    await resizeBox(page, '#viewport', 300, 400);
    await page.evaluate(async (series) => {
      const viewer = window.__dvViewer;
      if (viewer === undefined) throw new Error('no viewer');
      await viewer.setLayout('1x2');
      const element = document.createElement('div');
      element.id = 'plane-1';
      element.style.cssText = 'width:300px;height:400px;flex:none;background:#000';
      document.querySelector('#app')?.append(element);
      viewer.viewports.attach('vp-1', element);
      await viewer.setViewportSeries('vp-1', series);
    }, input.j2kSeriesUid);
    const first = await follows(page, '#viewport');
    const second = await follows(page, '#plane-1');
    if (first === undefined || second === undefined) {
      failures.push('the two viewports never took the size of their boxes');
      return failures;
    }
    checkPicture(failures, 'the first of two, 300 by 400', first, 1);
    checkPicture(failures, 'the second of two, 300 by 400', second, 1);

    // Only the second box changes. The first is left as it is, to the pixel.
    await resizeBox(page, '#plane-1', 150, 400);
    const narrowed = await follows(page, '#plane-1');
    const untouched = await look(page, '#viewport');
    if (narrowed === undefined) failures.push('the second canvas never took the size of its box');
    else checkPicture(failures, 'the second of two, 150 by 400', narrowed, 1);
    if (JSON.stringify(untouched) !== JSON.stringify(first)) {
      failures.push('the first viewport changed when the second one did');
    }

    // The layout goes back to one viewport, its element goes, and the other still follows its box.
    await page.evaluate(async () => {
      await window.__dvViewer?.setLayout('1x1');
      window.__dvViewer?.viewports.detach('vp-1');
      document.querySelector('#plane-1')?.remove();
    });
    await resizeBox(page, '#viewport', 200, 300);
    const alone = await follows(page, '#viewport');
    if (alone === undefined) failures.push('the first canvas never took the size of its new box');
    else checkPicture(failures, 'the only viewport, 200 by 300', alone, 1);

    // A viewport that comes with a layout later is followed from the start.
    await page.evaluate(async (series) => {
      const viewer = window.__dvViewer;
      if (viewer === undefined) throw new Error('no viewer');
      await viewer.setLayout('1x2');
      const element = document.createElement('div');
      element.id = 'plane-2';
      element.style.cssText = 'width:300px;height:300px;flex:none;background:#000';
      document.querySelector('#app')?.append(element);
      viewer.viewports.attach('vp-1', element);
      await viewer.setViewportSeries('vp-1', series);
    }, input.j2kSeriesUid);
    await follows(page, '#plane-2');
    await resizeBox(page, '#plane-2', 200, 500);
    const added = await follows(page, '#plane-2');
    if (added === undefined) failures.push('a viewport added by a layout never followed its box');
    else checkPicture(failures, 'a viewport added by a layout, 200 by 500', added, 1);
  } catch (error) {
    failures.push(`scenario aborted: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await watched.close();
  }
  return failures;
}

/** Planes of a volume: the slice each shows stays, and each plane follows its box. */
export async function scenarioResizeMpr(browser: Browser, input: HeadlessInput): Promise<string[]> {
  const watched = await watch(browser);
  const { page, failures } = watched;
  try {
    await page.goto(
      query(input, { wadoRoot: input.mock.url, study: input.studyUid, series: input.j2kSeriesUid }),
      { waitUntil: 'load', timeout: 180_000 },
    );
    if (!(await expectReady(watched))) return failures;
    await resizeBox(page, '#viewport', 300, 300);
    const planes = await page.evaluate(async (series) => {
      const viewer = window.__dvViewer;
      if (viewer === undefined) throw new Error('no viewer');
      await viewer.setLayout('2x2');
      const wanted = [
        ['vp-1', 'sagittal'],
        ['vp-2', 'coronal'],
      ] as const;
      for (const [id] of wanted) {
        const element = document.createElement('div');
        element.id = `plane-${id.slice(3)}`;
        element.style.cssText = 'width:300px;height:300px;flex:none;background:#000';
        document.querySelector('#app')?.append(element);
        viewer.viewports.attach(id, element);
      }
      await viewer.setViewportSeries('vp-0', series, { orientation: 'axial' });
      for (const [id, orientation] of wanted) {
        await viewer.setViewportSeries(id, series, { orientation });
      }
      // Off the middle, so a plane that went back to it shows.
      await viewer.viewports.get('vp-0')?.setImageIndex(20);
      await viewer.viewports.get('vp-1')?.setImageIndex(40);
      return ['vp-0', 'vp-1', 'vp-2'].map((id) => viewer.viewports.get(id)?.mpr?.mode);
    }, input.j2kSeriesUid);
    if (planes.some((mode) => mode !== 'volume')) {
      failures.push(`the planes are ${JSON.stringify(planes)}, expected three volumes`);
      return failures;
    }
    // A volume streams in: wait until the plane shows a picture.
    for (const selector of ['#viewport', '#plane-1', '#plane-2']) {
      let drawn = await follows(page, selector);
      for (let tries = 0; tries < 40 && drawn?.box === undefined; tries += 1) {
        await page.waitForTimeout(250);
        drawn = await look(page, selector);
      }
    }
    const indexes = (): Promise<(number | undefined)[]> =>
      page.evaluate(() =>
        ['vp-0', 'vp-1', 'vp-2'].map((id) => window.__dvViewer?.viewports.get(id)?.getImageIndex()),
      );
    const set = await indexes();
    if (set[0] !== 20 || set[1] !== 40) failures.push(`the slices are ${JSON.stringify(set)}`);
    const state = await stateOf(page, 'vp-0');

    await resizeBox(page, '#viewport', 150, 300);
    const narrowed = await follows(page, '#viewport');
    for (let tries = 0; tries < 40 && narrowed?.box === undefined; tries += 1) {
      await page.waitForTimeout(250);
    }
    const now = await look(page, '#viewport');
    if (!matches(now)) {
      failures.push(
        `the axial canvas is ${now.width.toString()} by ${now.height.toString()}, its box is ${now.boxWidth.toString()} by ${now.boxHeight.toString()}`,
      );
    }
    if (now.box === undefined) failures.push('the axial plane is black after it was resized');
    const after = await indexes();
    if (JSON.stringify(after) !== JSON.stringify(set)) {
      failures.push(`the slices were ${JSON.stringify(set)} and are now ${JSON.stringify(after)}`);
    }
    if (JSON.stringify(await stateOf(page, 'vp-0')) !== JSON.stringify(state)) {
      failures.push('the view of the axial plane changed');
    }
    const [sagittal, coronal] = await Promise.all([look(page, '#plane-1'), look(page, '#plane-2')]);
    if (!matches(sagittal) || !matches(coronal)) {
      failures.push('a plane whose box did not change lost the size of its box');
    }
  } catch (error) {
    failures.push(`scenario aborted: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await watched.close();
  }
  return failures;
}
