// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { CT, STUDY } from './testing/fakes';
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
    await h.viewer.setViewportSeries('vp-0', CT, { imageIndex: 1 });
    for (const id of ids) h.port.cacheFrame(id);
    // Shown again: nothing is counted twice.
    await h.viewer.setViewportSeries('vp-0', CT, { imageIndex: 0 });
    expect(h.viewer.progress.get(CT)?.total).toBe(ids.length);
    expect(h.viewer.progress.get(CT)?.loaded).toBe(ids.length);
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
