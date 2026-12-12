// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { viewStatePatch } from './state/viewer-state';
import { CT, CT_TWO_STACKS, STUDY } from './testing/fakes';
import { destroyViewersAfterEach, harness, type Harness } from './testing/harness';

destroyViewersAfterEach();

async function ready(h: Harness): Promise<void> {
  h.viewer.viewports.attach('vp-0', h.element);
  await h.viewer.loadStudy(STUDY);
}

const ids = (h: Harness): string[] => h.viewer.getState().viewports.map((viewport) => viewport.id);

describe('setLayout', () => {
  it.each([
    ['1x2', ['vp-0', 'vp-1']],
    ['2x2', ['vp-0', 'vp-1', 'vp-2', 'vp-3']],
    ['1+3', ['vp-0', 'vp-1', 'vp-2', 'vp-3']],
  ] as const)('%s adds the empty viewports it shows', async (layout, expected) => {
    const h = harness();
    await ready(h);
    await h.viewer.setLayout(layout);
    expect(h.viewer.getState().layout).toBe(layout);
    expect(ids(h)).toEqual(expected);
  });

  it('keeps what vp-0 shows when the layout grows', async () => {
    const h = harness();
    await ready(h);
    await h.viewer.setViewportSeries('vp-0', CT, { imageIndex: 3 });
    await h.viewer.setLayout('2x2');
    expect(h.viewer.getState().viewports[0]).toMatchObject({
      seriesInstanceUID: CT,
      imageIndex: 3,
    });
    expect(h.port.stacks).toHaveLength(1);
    expect(h.port.stacks[0]?.destroyed).toBe(false);
  });

  it('draws a series in a viewport that came with the layout, once it has an element', async () => {
    const h = harness();
    await ready(h);
    await h.viewer.setLayout('1x2');
    h.viewer.viewports.attach('vp-1', document.createElement('div'));
    await h.viewer.setViewportSeries('vp-1', CT);
    expect(h.viewer.viewports.get('vp-1')?.series?.seriesInstanceUID).toBe(CT);
  });

  it('stops drawing a viewport the new layout does not have, and drops it from the state', async () => {
    const h = harness();
    await ready(h);
    await h.viewer.setLayout('1x2');
    h.viewer.viewports.attach('vp-1', document.createElement('div'));
    await h.viewer.setViewportSeries('vp-1', CT);
    expect(h.port.stacks).toHaveLength(1);

    await h.viewer.setLayout('1x1');

    expect(ids(h)).toEqual(['vp-0']);
    expect(h.port.stacks[0]?.destroyed).toBe(true);
    expect(h.viewer.viewports.get('vp-1')?.series).toBeUndefined();
  });

  describe('with repeatSeries', () => {
    it('shows the series of the active viewport in each viewport the layout adds', async () => {
      const h = harness();
      await ready(h);
      await h.viewer.setViewportSeries('vp-0', CT_TWO_STACKS, { stackIndex: 1, imageIndex: 2 });
      await h.viewer.setLayout('2x2', { repeatSeries: true });
      const [, ...added] = h.viewer.getState().viewports;
      expect(added).toEqual(
        ['vp-1', 'vp-2', 'vp-3'].map((id) => ({
          id,
          seriesInstanceUID: CT_TWO_STACKS,
          stackIndex: 1,
        })),
      );
    });

    it('draws the repeated series once the new viewport has an element', async () => {
      const h = harness();
      await ready(h);
      await h.viewer.setViewportSeries('vp-0', CT);
      await h.viewer.setLayout('1x2', { repeatSeries: true });
      h.viewer.viewports.attach('vp-1', document.createElement('div'));
      await h.viewer.setViewportSeries('vp-0', CT); // waits for the attach in the queue
      expect(h.viewer.viewports.get('vp-1')?.series?.seriesInstanceUID).toBe(CT);
    });

    it('keeps what a viewport the layouts share already shows', async () => {
      const h = harness();
      await ready(h);
      await h.viewer.setViewportSeries('vp-0', CT);
      await h.viewer.setLayout('1x2');
      await h.viewer.setViewportSeries('vp-1', CT_TWO_STACKS);
      await h.viewer.setLayout('2x2', { repeatSeries: true });
      expect(h.viewer.getState().viewports.map((viewport) => viewport.seriesInstanceUID)).toEqual([
        CT,
        CT_TWO_STACKS,
        CT,
        CT,
      ]);
    });

    it('repeats the active viewport, not always vp-0', async () => {
      const h = harness();
      await ready(h);
      await h.viewer.setViewportSeries('vp-0', CT);
      await h.viewer.setLayout('1x2');
      const second = document.createElement('div');
      h.viewer.viewports.attach('vp-1', second);
      await h.viewer.setViewportSeries('vp-1', CT_TWO_STACKS);
      second.dispatchEvent(new Event('pointerdown'));
      await h.viewer.setLayout('2x2', { repeatSeries: true });
      expect(h.viewer.getState().viewports[2]?.seriesInstanceUID).toBe(CT_TWO_STACKS);
    });

    it('repeats the viewport named by repeatFrom, not the active one', async () => {
      const h = harness();
      await ready(h);
      await h.viewer.setViewportSeries('vp-0', CT);
      await h.viewer.setLayout('1x2');
      const second = document.createElement('div');
      h.viewer.viewports.attach('vp-1', second);
      await h.viewer.setViewportSeries('vp-1', CT_TWO_STACKS);
      h.viewer.viewports.setActive('vp-0');
      await h.viewer.setLayout('2x2', { repeatSeries: true, repeatFrom: 'vp-1' });
      expect(h.viewer.getState().viewports[2]?.seriesInstanceUID).toBe(CT_TWO_STACKS);
    });

    it('repeats the active viewport when repeatFrom is only in the new layout', async () => {
      const h = harness();
      await ready(h);
      await h.viewer.setViewportSeries('vp-0', CT);
      await h.viewer.setLayout('2x2', { repeatSeries: true, repeatFrom: 'vp-1' });
      expect(h.viewer.getState().viewports.map((viewport) => viewport.seriesInstanceUID)).toEqual([
        CT,
        CT,
        CT,
        CT,
      ]);
    });

    it('decides the source when the change runs, after a layout queued before it', async () => {
      const h = harness();
      await ready(h);
      await h.viewer.setViewportSeries('vp-0', CT);
      await h.viewer.setLayout('1x2');
      await h.viewer.setViewportSeries('vp-1', CT_TWO_STACKS);
      const shrink = h.viewer.setLayout('1x1');
      const grow = h.viewer.setLayout('2x2', { repeatSeries: true, repeatFrom: 'vp-1' });
      await Promise.all([shrink, grow]);
      expect(h.viewer.getState().viewports[3]?.seriesInstanceUID).toBe(CT);
    });

    it('rejects a repeatFrom that is no viewport of any layout, and changes nothing', async () => {
      const h = harness();
      await ready(h);
      await h.viewer.setViewportSeries('vp-0', CT);
      await expect(
        h.viewer.setLayout('1x2', { repeatSeries: true, repeatFrom: 'vp-9' }),
      ).rejects.toThrow(RangeError);
      expect(h.viewer.getState().layout).toBe('1x1');
    });

    it('leaves the new viewports empty when nothing is shown', async () => {
      const h = harness();
      await ready(h);
      await h.viewer.setLayout('1x2', { repeatSeries: true });
      expect(h.viewer.getState().viewports).toEqual([{ id: 'vp-0' }, { id: 'vp-1' }]);
    });
  });

  it('is a no-op for the layout already in force', async () => {
    const h = harness();
    await ready(h);
    const before = h.events['state:changed'].length;
    await h.viewer.setLayout('1x1');
    expect(h.events['state:changed']).toHaveLength(before);
  });

  it('tells subscribers, with the origin api', async () => {
    const h = harness();
    await ready(h);
    await h.viewer.setLayout('2x2');
    expect(h.events['state:changed'].at(-1)).toMatchObject({
      origin: 'api',
      state: { layout: '2x2' },
      previous: { layout: '1x1' },
    });
  });

  it('rejects a layout that does not exist, and changes nothing', async () => {
    const h = harness();
    await ready(h);
    await expect(h.viewer.setLayout('3x3' as '1x1')).rejects.toThrow(RangeError);
    expect(h.viewer.getState().layout).toBe('1x1');
  });

  it('waits its turn behind a call already in the queue', async () => {
    const h = harness();
    await ready(h);
    const first = h.viewer.setViewportSeries('vp-0', CT);
    const second = h.viewer.setLayout('1x2');
    await Promise.all([first, second]);
    expect(h.viewer.getState().viewports[0]?.seriesInstanceUID).toBe(CT);
    expect(ids(h)).toEqual(['vp-0', 'vp-1']);
  });

  it('works with setState too, so a restored link can carry the layout', async () => {
    const h = harness();
    await ready(h);
    await h.viewer.setState({ layout: '1+3', viewports: [{ id: 'vp-2', seriesInstanceUID: CT }] });
    expect(h.viewer.getState().layout).toBe('1+3');
    expect(h.viewer.getState().viewports[2]).toMatchObject({ seriesInstanceUID: CT });
  });

  it('starts in the layout of initialState', () => {
    const h = harness({
      initialState: {
        version: 1,
        layout: '2x2',
        viewports: [{ id: 'vp-0' }, { id: 'vp-1' }, { id: 'vp-2' }, { id: 'vp-3' }],
      },
    });
    expect(h.viewer.getState().layout).toBe('2x2');
  });

  it('rejects once the viewer is destroyed', async () => {
    const h = harness();
    await ready(h);
    h.viewer.destroy();
    await expect(h.viewer.setLayout('1x2')).rejects.toThrow('destroyed');
  });
});

describe('setState with viewStatePatch', () => {
  it('makes the viewer show exactly the state: a series, a plane, a layout, and what it leaves out is cleared', async () => {
    const h = harness();
    await ready(h);
    await h.viewer.setViewportSeries('vp-0', CT, { imageIndex: 4 });
    await h.viewer.viewports.get('vp-0')?.setZoom(2);

    await h.viewer.setState(
      viewStatePatch({
        version: 1,
        layout: '1x2',
        viewports: [
          { id: 'vp-0' },
          { id: 'vp-1', seriesInstanceUID: CT_TWO_STACKS, orientation: 'coronal' },
        ],
      }),
    );

    expect(h.viewer.getState().layout).toBe('1x2');
    expect(h.viewer.getState().viewports).toEqual([
      { id: 'vp-0' },
      { id: 'vp-1', seriesInstanceUID: CT_TWO_STACKS, orientation: 'coronal' },
    ]);
    // Nothing is drawn where the state shows nothing.
    expect(h.viewer.viewports.get('vp-0')?.series).toBeUndefined();
  });

  it('is a no-op for the state the viewer is already in', async () => {
    const h = harness();
    await ready(h);
    await h.viewer.setViewportSeries('vp-0', CT, { imageIndex: 4 });
    const before = h.events['state:changed'].length;
    await h.viewer.setState(viewStatePatch(h.viewer.getState()));
    expect(h.events['state:changed']).toHaveLength(before);
  });
});

describe('setState and the viewports of the target layout', () => {
  it('refuses a viewport the layout it is changing to does not have, even if the current one does', async () => {
    const h = harness();
    await ready(h);
    await h.viewer.setLayout('2x2');
    await expect(
      h.viewer.setState({ layout: '1x2', viewports: [{ id: 'vp-2', seriesInstanceUID: CT }] }),
    ).rejects.toThrow(/no viewport vp-2 in the layout 1x2/);
    expect(h.viewer.getState().layout).toBe('2x2');
  });
});
