// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FakeResize, type FakeResizeObserver, installFakeResize } from './testing/fake-resize';
import { createResizeWatcher } from './viewport-resize';

let fake: FakeResize;

beforeEach(() => {
  fake = installFakeResize();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const observer = (): FakeResizeObserver => fake.only();
const runFrame = (): void => {
  fake.runFrame();
};

function setup(): {
  watcher: ReturnType<typeof createResizeWatcher>;
  calls: (readonly string[])[];
} {
  const calls: (readonly string[])[] = [];
  const watcher = createResizeWatcher((ids) => {
    calls.push(ids);
  });
  return { watcher, calls };
}

describe('createResizeWatcher', () => {
  it('reports a size change once, after the frame', () => {
    const { watcher, calls } = setup();
    const element = document.createElement('div');
    watcher.observe('vp-0', element);
    observer().fire([element, 180, 702]);
    expect(calls).toEqual([]);
    runFrame();
    expect(calls).toEqual([['vp-0']]);
  });

  it('reports a burst of sizes as one change, with the last size', () => {
    const { watcher, calls } = setup();
    const element = document.createElement('div');
    watcher.observe('vp-0', element);
    for (const width of [470, 400, 300, 200, 180]) observer().fire([element, width, 702]);
    runFrame();
    runFrame();
    expect(calls).toEqual([['vp-0']]);
    // The size it reported was the last one, not the first: that size again is nothing new, and the first is.
    observer().fire([element, 180, 702]);
    runFrame();
    expect(calls).toEqual([['vp-0']]);
    observer().fire([element, 470, 702]);
    runFrame();
    expect(calls).toEqual([['vp-0'], ['vp-0']]);
  });

  it('puts every viewport that changed in the same frame into one report', () => {
    const { watcher, calls } = setup();
    const first = document.createElement('div');
    const second = document.createElement('div');
    watcher.observe('vp-0', first);
    watcher.observe('vp-1', second);
    observer().fire([first, 100, 100], [second, 200, 100]);
    runFrame();
    expect(calls).toEqual([['vp-0', 'vp-1']]);
  });

  it('skips a box with no width or no height', () => {
    const { watcher, calls } = setup();
    const element = document.createElement('div');
    watcher.observe('vp-0', element);
    observer().fire([element, 0, 702]);
    runFrame();
    observer().fire([element, 480, 0]);
    runFrame();
    observer().fire([element, 0, 0]);
    runFrame();
    expect(calls).toEqual([]);
    expect(fake.pendingFrames()).toBe(0);
  });

  it('reports a box that was hidden once it has a size, even the size it had before', () => {
    const { watcher, calls } = setup();
    const element = document.createElement('div');
    watcher.observe('vp-0', element);
    observer().fire([element, 480, 702]);
    runFrame();
    observer().fire([element, 0, 0]);
    runFrame();
    expect(calls).toEqual([['vp-0']]);
    observer().fire([element, 480, 702]);
    runFrame();
    expect(calls).toEqual([['vp-0'], ['vp-0']]);
  });

  it('drops a change that was followed by a hidden box in the same frame', () => {
    const { watcher, calls } = setup();
    const element = document.createElement('div');
    watcher.observe('vp-0', element);
    observer().fire([element, 300, 702]);
    observer().fire([element, 0, 0]);
    runFrame();
    expect(calls).toEqual([]);
  });

  it('does not report the size it last reported again', () => {
    const { watcher, calls } = setup();
    const element = document.createElement('div');
    watcher.observe('vp-0', element);
    observer().fire([element, 480, 702]);
    runFrame();
    observer().fire([element, 300, 702]);
    observer().fire([element, 480, 702]);
    runFrame();
    expect(calls).toEqual([['vp-0']]);
  });

  it('stops watching a viewport that is removed, and forgets what it was going to report', () => {
    const { watcher, calls } = setup();
    const element = document.createElement('div');
    watcher.observe('vp-0', element);
    expect(observer().observed.has(element)).toBe(true);
    observer().fire([element, 300, 702]);
    watcher.unobserve('vp-0');
    expect(observer().observed.has(element)).toBe(false);
    runFrame();
    expect(calls).toEqual([]);
    expect(fake.pendingFrames()).toBe(0);
  });

  it('watches a new element for an id and lets go of the old one', () => {
    const { watcher, calls } = setup();
    const before = document.createElement('div');
    const after = document.createElement('div');
    watcher.observe('vp-0', before);
    watcher.observe('vp-0', after);
    expect(observer().observed.has(before)).toBe(false);
    expect(observer().observed.has(after)).toBe(true);
    observer().fire([before, 100, 100]);
    runFrame();
    expect(calls).toEqual([]);
    observer().fire([after, 100, 100]);
    runFrame();
    expect(calls).toEqual([['vp-0']]);
  });

  it('observes the same element again after it was removed', () => {
    const { watcher, calls } = setup();
    const element = document.createElement('div');
    watcher.observe('vp-0', element);
    observer().fire([element, 100, 100]);
    runFrame();
    watcher.unobserve('vp-0');
    watcher.observe('vp-0', element);
    observer().fire([element, 100, 100]);
    runFrame();
    expect(calls).toEqual([['vp-0'], ['vp-0']]);
  });

  it('disconnects, and cancels the frame it was waiting for', () => {
    const { watcher, calls } = setup();
    const element = document.createElement('div');
    watcher.observe('vp-0', element);
    observer().fire([element, 300, 702]);
    expect(fake.pendingFrames()).toBe(1);
    watcher.disconnect();
    expect(observer().disconnected).toBe(true);
    expect(fake.pendingFrames()).toBe(0);
    runFrame();
    expect(calls).toEqual([]);
  });

  it('does nothing after it is disconnected', () => {
    const { watcher } = setup();
    watcher.observe('vp-0', document.createElement('div'));
    watcher.disconnect();
    watcher.observe('vp-1', document.createElement('div'));
    expect(fake.observers).toHaveLength(1);
    expect(observer().observed.size).toBe(0);
  });

  it('makes no observer until there is something to watch', () => {
    setup();
    expect(fake.observers).toHaveLength(0);
  });

  it('does nothing where there is no ResizeObserver', () => {
    vi.unstubAllGlobals();
    const { watcher, calls } = setup();
    expect(() => {
      watcher.observe('vp-0', document.createElement('div'));
      watcher.unobserve('vp-0');
      watcher.disconnect();
    }).not.toThrow();
    expect(calls).toEqual([]);
  });

  it('falls back to a timer where there are no animation frames', () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', undefined);
    vi.stubGlobal('cancelAnimationFrame', undefined);
    try {
      const { watcher, calls } = setup();
      const element = document.createElement('div');
      watcher.observe('vp-0', element);
      observer().fire([element, 300, 702]);
      observer().fire([element, 200, 702]);
      vi.advanceTimersByTime(50);
      expect(calls).toEqual([['vp-0']]);
      observer().fire([element, 100, 702]);
      watcher.disconnect();
      vi.advanceTimersByTime(50);
      expect(calls).toEqual([['vp-0']]);
    } finally {
      vi.useRealTimers();
    }
  });
});
