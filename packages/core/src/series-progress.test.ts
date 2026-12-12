import { describe, expect, it } from 'vitest';
import {
  createSeriesProgress,
  type FrameCacheChange,
  type FrameSource,
  type SeriesProgress,
} from './series-progress';

interface FakeFrames extends FrameSource {
  readonly cached: Set<string>;
  /** How many listeners are subscribed now. */
  listeners(): number;
  add(imageId: string): void;
  remove(imageId: string): void;
}

function frames(initial: readonly string[] = []): FakeFrames {
  const cached = new Set(initial);
  const subscribed = new Set<(change: FrameCacheChange) => void>();
  return {
    cached,
    isFrameLoaded: (imageId) => cached.has(imageId),
    onFrameCache(listener) {
      subscribed.add(listener);
      return () => {
        subscribed.delete(listener);
      };
    },
    listeners: () => subscribed.size,
    add(imageId) {
      cached.add(imageId);
      for (const listener of subscribed) listener({ imageId, loaded: true });
    },
    remove(imageId) {
      cached.delete(imageId);
      for (const listener of subscribed) listener({ imageId, loaded: false });
    },
  };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function setup(): {
  tracker: ReturnType<typeof createSeriesProgress>;
  emitted: SeriesProgress[];
} {
  const emitted: SeriesProgress[] = [];
  const tracker = createSeriesProgress((progress) => {
    emitted.push(progress);
  });
  return { tracker, emitted };
}

const IDS = ['a', 'b', 'c', 'd'] as const;

describe('createSeriesProgress', () => {
  it('knows nothing about a series that was never tracked', () => {
    const { tracker } = setup();
    expect(tracker.api.get('1.2.3')).toBeUndefined();
  });

  it('counts the frames that are already loaded when a series starts being tracked', async () => {
    const { tracker, emitted } = setup();
    tracker.track(frames(['a', 'c']), '1.2.3', IDS);
    expect(tracker.api.get('1.2.3')).toEqual({ seriesInstanceUID: '1.2.3', loaded: 2, total: 4 });
    await tick();
    expect(emitted).toEqual([{ seriesInstanceUID: '1.2.3', loaded: 2, total: 4 }]);
  });

  it('counts a frame when it reaches the cache, and says so once for a burst', async () => {
    const { tracker, emitted } = setup();
    const source = frames();
    tracker.track(source, '1.2.3', IDS);
    await tick();
    emitted.length = 0;
    source.add('a');
    source.add('b');
    source.add('c');
    expect(tracker.api.get('1.2.3')?.loaded).toBe(3);
    await tick();
    expect(emitted).toEqual([{ seriesInstanceUID: '1.2.3', loaded: 3, total: 4 }]);
  });

  it('counts a frame down when it leaves the cache', async () => {
    const { tracker, emitted } = setup();
    const source = frames(['a', 'b']);
    tracker.track(source, '1.2.3', IDS);
    await tick();
    emitted.length = 0;
    source.remove('a');
    expect(tracker.api.get('1.2.3')?.loaded).toBe(1);
    await tick();
    expect(emitted).toEqual([{ seriesInstanceUID: '1.2.3', loaded: 1, total: 4 }]);
  });

  it('counts a frame once, however many times the cache reports it', () => {
    const { tracker } = setup();
    const source = frames();
    tracker.track(source, '1.2.3', IDS);
    source.add('a');
    source.add('a');
    expect(tracker.api.get('1.2.3')?.loaded).toBe(1);
    source.remove('a');
    source.remove('a');
    expect(tracker.api.get('1.2.3')?.loaded).toBe(0);
  });

  it('ignores a frame of a series it does not track', async () => {
    const { tracker, emitted } = setup();
    const source = frames();
    tracker.track(source, '1.2.3', IDS);
    await tick();
    emitted.length = 0;
    source.add('elsewhere');
    await tick();
    expect(emitted).toEqual([]);
    expect(tracker.api.get('1.2.3')?.loaded).toBe(0);
  });

  it('says nothing when a frame comes and goes in the same turn', async () => {
    const { tracker, emitted } = setup();
    const source = frames();
    tracker.track(source, '1.2.3', IDS);
    await tick();
    emitted.length = 0;
    source.add('a');
    source.remove('a');
    await tick();
    expect(emitted).toEqual([]);
  });

  it('keeps the series apart', async () => {
    const { tracker, emitted } = setup();
    const source = frames();
    tracker.track(source, '1.2.3', ['a', 'b']);
    tracker.track(source, '1.2.4', ['c', 'd']);
    await tick();
    emitted.length = 0;
    source.add('c');
    await tick();
    expect(tracker.api.get('1.2.3')).toEqual({ seriesInstanceUID: '1.2.3', loaded: 0, total: 2 });
    expect(tracker.api.get('1.2.4')).toEqual({ seriesInstanceUID: '1.2.4', loaded: 1, total: 2 });
    expect(emitted).toEqual([{ seriesInstanceUID: '1.2.4', loaded: 1, total: 2 }]);
  });

  it('adds up the stacks of one series without counting a shared frame twice', () => {
    const { tracker } = setup();
    const source = frames(['a']);
    tracker.track(source, '1.2.3', ['a', 'b']);
    tracker.track(source, '1.2.3', ['b', 'c']);
    expect(tracker.api.get('1.2.3')).toEqual({ seriesInstanceUID: '1.2.3', loaded: 1, total: 3 });
  });

  it('says nothing when a series is tracked again with the frames it already has', async () => {
    const { tracker, emitted } = setup();
    const source = frames();
    tracker.track(source, '1.2.3', IDS);
    await tick();
    emitted.length = 0;
    tracker.track(source, '1.2.3', IDS);
    await tick();
    expect(emitted).toEqual([]);
  });

  it('listens to the cache once, however many series there are', () => {
    const { tracker } = setup();
    const source = frames();
    tracker.track(source, '1.2.3', ['a']);
    tracker.track(source, '1.2.4', ['b']);
    expect(source.listeners()).toBe(1);
  });

  it('forgets everything on clear, and stops counting the old frames', async () => {
    const { tracker, emitted } = setup();
    const source = frames(['a']);
    tracker.track(source, '1.2.3', IDS);
    await tick();
    tracker.clear();
    emitted.length = 0;
    expect(tracker.api.get('1.2.3')).toBeUndefined();
    source.add('b');
    await tick();
    expect(emitted).toEqual([]);
    expect(tracker.api.get('1.2.3')).toBeUndefined();
  });

  it('does not say what was pending when it is cleared', async () => {
    const { tracker, emitted } = setup();
    const source = frames();
    tracker.track(source, '1.2.3', IDS);
    tracker.clear();
    await tick();
    expect(emitted).toEqual([]);
  });

  it('tracks again after clear, and the cache is still listened to', async () => {
    const { tracker, emitted } = setup();
    const source = frames();
    tracker.track(source, '1.2.3', IDS);
    tracker.clear();
    tracker.track(source, '1.2.9', ['x', 'y']);
    await tick();
    emitted.length = 0;
    source.add('x');
    await tick();
    expect(emitted).toEqual([{ seriesInstanceUID: '1.2.9', loaded: 1, total: 2 }]);
  });

  describe('taking back what a call added', () => {
    it('forgets a series that was never said, and says nothing', async () => {
      const { tracker, emitted } = setup();
      const { undo } = tracker.track(frames(['a']), '1.2.3', IDS);
      undo();
      await tick();
      expect(tracker.api.get('1.2.3')).toBeUndefined();
      expect(emitted).toEqual([]);
    });

    it('says a series that was said is gone, with a total of 0', async () => {
      const { tracker, emitted } = setup();
      const source = frames();
      const { undo } = tracker.track(source, '1.2.3', IDS);
      await tick();
      emitted.length = 0;
      undo();
      expect(tracker.api.get('1.2.3')).toBeUndefined();
      expect(emitted).toEqual([{ seriesInstanceUID: '1.2.3', loaded: 0, total: 0 }]);
      // Its frames are not counted any more.
      source.add('a');
      await tick();
      expect(emitted).toHaveLength(1);
    });

    it('leaves what was there before: a series shown again that fails keeps its count', async () => {
      const { tracker, emitted } = setup();
      const source = frames(['a']);
      tracker.track(source, '1.2.3', IDS);
      await tick();
      emitted.length = 0;
      const { undo } = tracker.track(source, '1.2.3', IDS);
      undo();
      await tick();
      expect(tracker.api.get('1.2.3')).toEqual({ seriesInstanceUID: '1.2.3', loaded: 1, total: 4 });
      expect(emitted).toEqual([]);
    });

    it('takes back only the frames of the stack that failed', async () => {
      const { tracker, emitted } = setup();
      const source = frames(['a', 'c']);
      tracker.track(source, '1.2.3', ['a', 'b']);
      const { undo } = tracker.track(source, '1.2.3', ['b', 'c']);
      expect(tracker.api.get('1.2.3')).toEqual({ seriesInstanceUID: '1.2.3', loaded: 2, total: 3 });
      await tick();
      emitted.length = 0;
      undo();
      expect(tracker.api.get('1.2.3')).toEqual({ seriesInstanceUID: '1.2.3', loaded: 1, total: 2 });
      await tick();
      expect(emitted).toEqual([{ seriesInstanceUID: '1.2.3', loaded: 1, total: 2 }]);
    });

    it('does nothing after clear, dispose, or when the series was tracked anew', async () => {
      const { tracker, emitted } = setup();
      const source = frames();
      const { undo: first } = tracker.track(source, '1.2.3', IDS);
      tracker.clear();
      const { undo: second } = tracker.track(source, '1.2.3', ['a']);
      await tick();
      emitted.length = 0;
      first();
      expect(tracker.api.get('1.2.3')).toEqual({ seriesInstanceUID: '1.2.3', loaded: 0, total: 1 });
      tracker.dispose();
      second();
      await tick();
      expect(emitted).toEqual([]);
    });
  });

  describe('holding a series back until its stack is drawn', () => {
    it('says nothing while held, however many frames arrive, and then says what is true', async () => {
      const { tracker, emitted } = setup();
      const source = frames();
      const tracking = tracker.track(source, '1.2.3', IDS, { hold: true });
      source.add('a');
      source.add('b');
      await tick();
      expect(emitted).toEqual([]);
      expect(tracker.api.get('1.2.3')).toEqual({ seriesInstanceUID: '1.2.3', loaded: 2, total: 4 });
      tracking.keep();
      await tick();
      expect(emitted).toEqual([{ seriesInstanceUID: '1.2.3', loaded: 2, total: 4 }]);
    });

    it('leaves no trace of a stack that is taken back: not even a burst of events', async () => {
      const { tracker, emitted } = setup();
      const source = frames();
      const tracking = tracker.track(source, '1.2.3', IDS, { hold: true });
      source.add('a');
      tracking.undo();
      await tick();
      expect(emitted).toEqual([]);
      expect(tracker.api.get('1.2.3')).toBeUndefined();
    });

    it('is settled once: a stack kept is not taken back afterwards', async () => {
      const { tracker, emitted } = setup();
      const tracking = tracker.track(frames(), '1.2.3', IDS, { hold: true });
      tracking.keep();
      tracking.undo();
      await tick();
      expect(tracker.api.get('1.2.3')?.total).toBe(4);
      expect(emitted).toEqual([{ seriesInstanceUID: '1.2.3', loaded: 0, total: 4 }]);
    });

    it('waits for every stack of the series being drawn', async () => {
      const { tracker, emitted } = setup();
      const source = frames();
      const one = tracker.track(source, '1.2.3', ['a', 'b'], { hold: true });
      const two = tracker.track(source, '1.2.3', ['c'], { hold: true });
      one.keep();
      source.add('a');
      await tick();
      expect(emitted).toEqual([]);
      two.keep();
      await tick();
      expect(emitted).toEqual([{ seriesInstanceUID: '1.2.3', loaded: 1, total: 3 }]);
    });

    it('does not hold a series that is not asked to be', async () => {
      const { tracker, emitted } = setup();
      tracker.track(frames(), '1.2.3', IDS);
      await tick();
      expect(emitted).toEqual([{ seriesInstanceUID: '1.2.3', loaded: 0, total: 4 }]);
    });
  });

  it('lets go of the cache and says nothing more once disposed', async () => {
    const { tracker, emitted } = setup();
    const source = frames();
    tracker.track(source, '1.2.3', IDS);
    await tick();
    emitted.length = 0;
    source.add('a');
    tracker.dispose();
    expect(source.listeners()).toBe(0);
    await tick();
    expect(emitted).toEqual([]);
    tracker.track(source, '1.2.3', IDS);
    expect(source.listeners()).toBe(0);
    expect(tracker.api.get('1.2.3')).toBeUndefined();
  });
});
