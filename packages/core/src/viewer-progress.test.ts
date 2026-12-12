// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { CT, CT_TWO_STACKS, STUDY } from './testing/fakes';
import { destroyViewersAfterEach, harness, type Harness } from './testing/harness';

destroyViewersAfterEach();

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const idsOf = (h: Harness): readonly string[] => h.port.renderedStacks[0] ?? [];

async function shown(h: Harness): Promise<readonly string[]> {
  h.viewer.viewports.attach('vp-0', h.element);
  await h.viewer.loadStudy(STUDY);
  await h.viewer.setViewportSeries('vp-0', CT);
  await tick();
  const stack = h.viewer.getState().viewports[0];
  expect(stack?.seriesInstanceUID).toBe(CT);
  return idsOf(h);
}

describe('viewer.progress', () => {
  it('knows nothing about a series that was not shown', async () => {
    const h = harness();
    await h.viewer.loadStudy(STUDY);
    expect(h.viewer.progress.get(CT)).toBeUndefined();
  });

  it('counts the frames of a series that is shown, from none loaded', async () => {
    const h = harness();
    const ids = await shown(h);
    expect(ids.length).toBeGreaterThan(1);
    expect(h.viewer.progress.get(CT)).toEqual({
      seriesInstanceUID: CT,
      loaded: 0,
      total: ids.length,
    });
    expect(h.events['series:progress']).toEqual([
      { seriesInstanceUID: CT, loaded: 0, total: ids.length },
    ]);
  });

  it('goes up as frames load, and says so once for a burst', async () => {
    const h = harness();
    const ids = await shown(h);
    const before = h.events['series:progress'].length;
    for (const id of ids.slice(0, 2)) h.port.cacheFrame(id);
    expect(h.viewer.progress.get(CT)?.loaded).toBe(2);
    await tick();
    expect(h.events['series:progress'].slice(before)).toEqual([
      { seriesInstanceUID: CT, loaded: 2, total: ids.length },
    ]);
    for (const id of ids) h.port.cacheFrame(id);
    await tick();
    expect(h.viewer.progress.get(CT)).toEqual({
      seriesInstanceUID: CT,
      loaded: ids.length,
      total: ids.length,
    });
  });

  it('goes down when frames leave the cache', async () => {
    const h = harness();
    const ids = await shown(h);
    for (const id of ids) h.port.cacheFrame(id);
    const first = ids[0];
    if (first === undefined) throw new Error('No frames.');
    h.port.evictFrame(first);
    expect(h.viewer.progress.get(CT)?.loaded).toBe(ids.length - 1);
  });

  it('does not count a frame twice when the series is shown again', async () => {
    const h = harness();
    h.viewer.viewports.attach('vp-0', h.element);
    await h.viewer.loadStudy(STUDY);
    await h.viewer.setViewportSeries('vp-0', CT);
    const ids = idsOf(h);
    for (const id of ids) h.port.cacheFrame(id);
    // Another series takes the viewport, and then this one comes back: it is tracked again.
    await h.viewer.setViewportSeries('vp-0', CT_TWO_STACKS);
    await h.viewer.setViewportSeries('vp-0', CT);
    expect(h.port.renderedStacks.filter((stack) => stack[0] === ids[0])).toHaveLength(2);
    expect(h.viewer.progress.get(CT)).toEqual({
      seriesInstanceUID: CT,
      loaded: ids.length,
      total: ids.length,
    });
  });

  it('does not count a series whose stack could not be drawn', async () => {
    const h = harness();
    h.viewer.viewports.attach('vp-0', h.element);
    await h.viewer.loadStudy(STUDY);
    h.port.failNextRender(new Error('The engine could not draw it.'));
    await expect(h.viewer.setViewportSeries('vp-0', CT)).rejects.toThrow('could not draw');
    await tick();
    expect(h.viewer.progress.get(CT)).toBeUndefined();
    // Held back until it was drawn, so nothing was said about it, not even that it is gone.
    expect(h.events['series:progress']).toEqual([]);
  });

  it('keeps the count of a series that was shown when showing it again fails', async () => {
    const h = harness();
    const ids = await shown(h);
    for (const id of ids) h.port.cacheFrame(id);
    h.port.failNextRender(new Error('The engine could not draw it.'));
    // Another plane of the same series is drawn again, and that fails.
    await expect(
      h.viewer.setViewportSeries('vp-0', CT, { orientation: 'coronal' }),
    ).rejects.toThrow('could not draw');
    expect(h.viewer.progress.get(CT)).toEqual({
      seriesInstanceUID: CT,
      loaded: ids.length,
      total: ids.length,
    });
  });

  it('forgets every series when another study is loaded', async () => {
    const h = harness();
    await shown(h);
    await h.viewer.loadStudy('1.2.4');
    expect(h.viewer.progress.get(CT)).toBeUndefined();
  });

  it('listens to the engine once, and lets go of it when the viewer is destroyed', async () => {
    const h = harness();
    await shown(h);
    await h.viewer.setViewportSeries('vp-0', CT, { imageIndex: 2 });
    expect(h.port.frameListeners()).toBe(1);
    const count = h.events['series:progress'].length;
    h.viewer.destroy();
    expect(h.port.frameListeners()).toBe(0);
    h.port.cacheFrame(h.port.renderedStacks[0]?.[0] ?? 'x');
    await tick();
    expect(h.events['series:progress']).toHaveLength(count);
  });
});
