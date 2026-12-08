import { cache, Enums, eventTarget } from '@cornerstonejs/core';
import type { FrameCacheChange } from '../series-progress';
import type { Unsubscribe } from '../state/events';
import { imageIdOf } from './cache-event';

/** Whether the image of a frame is in the image cache: loaded, and not given back yet. */
export function isFrameLoaded(imageId: string): boolean {
  return cache.isLoaded(imageId);
}

/**
 * Reports each frame that enters Cornerstone's image cache or leaves it. The cache is shared by
 * every viewer on the page, so a frame another viewer loaded is reported too. Listening is
 * cheap and loads nothing.
 */
export function watchFrameCache(listener: (change: FrameCacheChange) => void): Unsubscribe {
  const added = (event: Event): void => {
    const imageId = imageIdOf((event as CustomEvent<unknown>).detail, 'added');
    if (imageId !== undefined) listener({ imageId, loaded: true });
  };
  const removed = (event: Event): void => {
    const imageId = imageIdOf((event as CustomEvent<unknown>).detail, 'removed');
    if (imageId !== undefined) listener({ imageId, loaded: false });
  };
  eventTarget.addEventListener(Enums.Events.IMAGE_CACHE_IMAGE_ADDED, added);
  eventTarget.addEventListener(Enums.Events.IMAGE_CACHE_IMAGE_REMOVED, removed);
  return () => {
    eventTarget.removeEventListener(Enums.Events.IMAGE_CACHE_IMAGE_ADDED, added);
    eventTarget.removeEventListener(Enums.Events.IMAGE_CACHE_IMAGE_REMOVED, removed);
  };
}
