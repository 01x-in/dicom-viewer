import { cache, Enums, eventTarget } from '@cornerstonejs/core';
import type { FrameCacheChange } from '../series-progress';
import type { Unsubscribe } from '../state/events';
import { imageIdOf, volumeImageIdsOf } from './cache-event';

/** Whether the image of a frame is in the image cache: loaded, and not given back yet. */
export function isFrameLoaded(imageId: string): boolean {
  return cache.isLoaded(imageId);
}

/**
 * Reports each frame that enters Cornerstone's image cache or leaves it. The cache is shared by
 * every viewer on the page, so a frame another viewer loaded is reported too. Listening is
 * cheap and loads nothing.
 *
 * Two things in the event stream are not what they say, so each is checked against the cache:
 * - `engine/volume.ts` sends `IMAGE_CACHE_IMAGE_ADDED` for every image of a volume it lets go of
 *   (to wake the listeners Cornerstone left on them), including frames that never loaded. An
 *   addition counts only for an image the cache holds as loaded.
 * - A volume leaves the cache without an event for each of its images. When one goes, its images
 *   are asked about again, just after it has gone.
 */
export function watchFrameCache(listener: (change: FrameCacheChange) => void): Unsubscribe {
  let stopped = false;
  const added = (event: Event): void => {
    const imageId = imageIdOf((event as CustomEvent<unknown>).detail, 'added');
    if (imageId !== undefined && cache.isLoaded(imageId)) listener({ imageId, loaded: true });
  };
  const removed = (event: Event): void => {
    const imageId = imageIdOf((event as CustomEvent<unknown>).detail, 'removed');
    if (imageId !== undefined) listener({ imageId, loaded: false });
  };
  const volumeRemoved = (event: Event): void => {
    const imageIds = volumeImageIdsOf((event as CustomEvent<unknown>).detail);
    if (imageIds.length === 0) return;
    // The event comes just before Cornerstone drops the volume, so the cache is asked after that.
    queueMicrotask(() => {
      if (stopped) return;
      for (const imageId of imageIds) listener({ imageId, loaded: cache.isLoaded(imageId) });
    });
  };
  eventTarget.addEventListener(Enums.Events.IMAGE_CACHE_IMAGE_ADDED, added);
  eventTarget.addEventListener(Enums.Events.IMAGE_CACHE_IMAGE_REMOVED, removed);
  eventTarget.addEventListener(Enums.Events.VOLUME_CACHE_VOLUME_REMOVED, volumeRemoved);
  return () => {
    stopped = true;
    eventTarget.removeEventListener(Enums.Events.IMAGE_CACHE_IMAGE_ADDED, added);
    eventTarget.removeEventListener(Enums.Events.IMAGE_CACHE_IMAGE_REMOVED, removed);
    eventTarget.removeEventListener(Enums.Events.VOLUME_CACHE_VOLUME_REMOVED, volumeRemoved);
  };
}
