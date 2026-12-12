import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrameCacheChange } from '../series-progress';

// Cornerstone's image cache and its global event target, as far as `frames.ts` uses them.
const cornerstone = vi.hoisted(() => {
  const loaded = new Set<string>();
  const target = new EventTarget();
  return {
    loaded,
    target,
    cache: { isLoaded: (imageId: string): boolean => loaded.has(imageId) },
    Enums: {
      Events: {
        IMAGE_CACHE_IMAGE_ADDED: 'image-added',
        IMAGE_CACHE_IMAGE_REMOVED: 'image-removed',
        VOLUME_CACHE_VOLUME_REMOVED: 'volume-removed',
      },
    },
  };
});

vi.mock('@cornerstonejs/core', () => ({
  cache: cornerstone.cache,
  Enums: cornerstone.Enums,
  eventTarget: cornerstone.target,
}));

const { isFrameLoaded, watchFrameCache } = await import('./frames');

const { Events } = cornerstone.Enums;
const send = (name: string, detail: unknown): void => {
  cornerstone.target.dispatchEvent(new CustomEvent(name, { detail }));
};
const microtasks = (): Promise<void> => Promise.resolve().then(() => undefined);

let changes: FrameCacheChange[];
let stop: () => void;

beforeEach(() => {
  cornerstone.loaded.clear();
  changes = [];
  stop = watchFrameCache((change) => {
    changes.push(change);
  });
});

afterEach(() => {
  stop();
});

describe('isFrameLoaded', () => {
  it('asks the image cache', () => {
    cornerstone.loaded.add('a');
    expect(isFrameLoaded('a')).toBe(true);
    expect(isFrameLoaded('b')).toBe(false);
  });
});

describe('watchFrameCache', () => {
  it('reports a frame that was added to the cache', () => {
    cornerstone.loaded.add('a');
    send(Events.IMAGE_CACHE_IMAGE_ADDED, { image: { imageId: 'a' } });
    expect(changes).toEqual([{ imageId: 'a', loaded: true }]);
  });

  it('ignores an addition for an image the cache does not hold as loaded (the one a volume sends as it is given back)', () => {
    send(Events.IMAGE_CACHE_IMAGE_ADDED, { image: { imageId: 'never-loaded' } });
    expect(changes).toEqual([]);
  });

  it('reports a frame that was removed', () => {
    send(Events.IMAGE_CACHE_IMAGE_REMOVED, { imageId: 'a' });
    expect(changes).toEqual([{ imageId: 'a', loaded: false }]);
  });

  it('ignores details that are not shaped as expected', () => {
    send(Events.IMAGE_CACHE_IMAGE_ADDED, undefined);
    send(Events.IMAGE_CACHE_IMAGE_ADDED, { image: {} });
    send(Events.IMAGE_CACHE_IMAGE_REMOVED, { imageId: 7 });
    send(Events.VOLUME_CACHE_VOLUME_REMOVED, { volumeId: 'v' });
    return microtasks().then(() => {
      expect(changes).toEqual([]);
    });
  });

  it('asks about every image of a volume once it has gone, and says what the cache holds', async () => {
    cornerstone.loaded.add('a');
    send(Events.VOLUME_CACHE_VOLUME_REMOVED, {
      volume: { volume: { imageIds: ['a', 'b'] }, volumeId: 'v' },
      volumeId: 'v',
    });
    // Cornerstone drops the volume (and what it held) just after the event.
    expect(changes).toEqual([]);
    cornerstone.loaded.delete('a');
    await microtasks();
    expect(changes).toEqual([
      { imageId: 'a', loaded: false },
      { imageId: 'b', loaded: false },
    ]);
  });

  it('says a frame of a gone volume is still loaded when the cache still holds it', async () => {
    cornerstone.loaded.add('a');
    send(Events.VOLUME_CACHE_VOLUME_REMOVED, {
      volume: { volume: { imageIds: ['a'] }, volumeId: 'v' },
      volumeId: 'v',
    });
    await microtasks();
    expect(changes).toEqual([{ imageId: 'a', loaded: true }]);
  });

  it('stops listening, and says nothing about a volume that went before it stopped', async () => {
    send(Events.VOLUME_CACHE_VOLUME_REMOVED, {
      volume: { volume: { imageIds: ['a'] }, volumeId: 'v' },
      volumeId: 'v',
    });
    stop();
    await microtasks();
    cornerstone.loaded.add('b');
    send(Events.IMAGE_CACHE_IMAGE_ADDED, { image: { imageId: 'b' } });
    send(Events.IMAGE_CACHE_IMAGE_REMOVED, { imageId: 'b' });
    send(Events.VOLUME_CACHE_VOLUME_REMOVED, {
      volume: { volume: { imageIds: ['b'] }, volumeId: 'w' },
      volumeId: 'w',
    });
    await microtasks();
    expect(changes).toEqual([]);
  });
});
