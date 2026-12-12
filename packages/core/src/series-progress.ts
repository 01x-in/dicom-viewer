import type { Unsubscribe } from './state/events';

/** How many frames of a series are loaded: in the viewer's image cache, ready to draw. */
export interface SeriesProgress {
  readonly seriesInstanceUID: string;
  /** Frames loaded now. It goes down when frames leave the cache, for example when a series is no longer on screen. */
  readonly loaded: number;
  /**
   * Frames the series has in the stacks that were shown. 0 means the series is not counted any
   * more: its only stack could not be drawn, after it was announced.
   */
  readonly total: number;
}

export interface ProgressApi {
  /**
   * How many frames of a series are loaded, or `undefined` for a series that was never shown in a
   * viewport since the study was loaded. Only frames the viewer asks for are loaded, so a series
   * shown with a prefetch radius smaller than itself stays below `total` until it is scrolled
   * through. A thumbnail's picture is not counted: it is not kept.
   */
  get(seriesInstanceUID: string): SeriesProgress | undefined;
}

/** One frame came into the engine's image cache (`loaded`) or left it. */
export interface FrameCacheChange {
  readonly imageId: string;
  readonly loaded: boolean;
}

/** What the tracker needs from the rendering engine. */
export interface FrameSource {
  /** Whether the frame is in the image cache now. */
  isFrameLoaded(imageId: string): boolean;
  /** Called when a frame enters the image cache or leaves it. */
  onFrameCache(listener: (change: FrameCacheChange) => void): Unsubscribe;
}

/** What `track` hands back, to say whether the stack it counted was drawn. Only the first call of either has an effect. */
export interface Tracking {
  /** The stack is on screen: the series is said, if it was held back. */
  readonly keep: () => void;
  /**
   * The stack could not be drawn: takes back what the call added. The frames (and the series, if
   * they were all of it) that were there before stay.
   */
  readonly undo: () => void;
}

export interface TrackOptions {
  /**
   * Says nothing about the series until `keep()` or `undo()` is called, so a stack that fails to
   * draw leaves no trace in the events. The counts are right whenever they are asked for.
   */
  readonly hold?: boolean;
}

export interface SeriesProgressTracker {
  readonly api: ProgressApi;
  /**
   * Starts counting the frames of a stack of a series. A series shown as more than one stack counts
   * the frames of all of them, once each. Frames already in the cache count at once.
   */
  track(
    source: FrameSource,
    seriesInstanceUID: string,
    imageIds: readonly string[],
    options?: TrackOptions,
  ): Tracking;
  /** For a different study: forgets every series. Nothing is said about it. */
  clear(): void;
  /** Stops listening to the engine and refuses what comes next. */
  dispose(): void;
}

interface Counted {
  readonly ids: Set<string>;
  readonly loaded: Set<string>;
  /** How many calls that asked to hold the series back have not been settled yet. */
  holds: number;
  /** What was last said, so that a change that undoes itself is not announced. */
  said: SeriesProgress | undefined;
}

function snapshot(seriesInstanceUID: string, counted: Counted): SeriesProgress {
  return { seriesInstanceUID, loaded: counted.loaded.size, total: counted.ids.size };
}

/**
 * Keeps the count of loaded frames for each series that was shown, from the engine's image cache.
 * Changes are announced once per turn of the event loop, however many frames arrived in it.
 */
export function createSeriesProgress(
  announce: (progress: SeriesProgress) => void,
): SeriesProgressTracker {
  const series = new Map<string, Counted>();
  /** Which series a frame belongs to. */
  const owners = new Map<string, string>();
  const changed = new Set<string>();
  let stopListening: Unsubscribe | undefined;
  let disposed = false;
  let flushing = false;

  function flush(): void {
    flushing = false;
    if (disposed) return;
    const uids = [...changed];
    changed.clear();
    for (const uid of uids) {
      const counted = series.get(uid);
      // A series held back is said when the last hold is settled.
      if (counted === undefined || counted.holds > 0) continue;
      const now = snapshot(uid, counted);
      const before = counted.said;
      if (before?.loaded === now.loaded && before.total === now.total) continue;
      counted.said = now;
      announce(now);
    }
  }

  function markChanged(uid: string): void {
    changed.add(uid);
    if (flushing) return;
    flushing = true;
    queueMicrotask(flush);
  }

  function onCache({ imageId, loaded }: FrameCacheChange): void {
    const uid = owners.get(imageId);
    if (uid === undefined) return;
    const counted = series.get(uid);
    if (counted === undefined) return;
    if (loaded) counted.loaded.add(imageId);
    else counted.loaded.delete(imageId);
    markChanged(uid);
  }

  return {
    api: {
      get(seriesInstanceUID): SeriesProgress | undefined {
        const counted = series.get(seriesInstanceUID);
        return counted === undefined ? undefined : snapshot(seriesInstanceUID, counted);
      },
    },
    track(source, seriesInstanceUID, imageIds, options = {}): Tracking {
      if (disposed) return { keep: () => undefined, undo: () => undefined };
      stopListening ??= source.onFrameCache(onCache);
      let counted = series.get(seriesInstanceUID);
      if (counted === undefined) {
        counted = { ids: new Set(), loaded: new Set(), holds: 0, said: undefined };
        series.set(seriesInstanceUID, counted);
      }
      const mine = counted;
      const held = options.hold === true;
      if (held) mine.holds += 1;
      let settled = false;
      /** True the first time, and lets go of the hold. */
      const settle = (): boolean => {
        if (settled) return false;
        settled = true;
        if (held) mine.holds -= 1;
        return true;
      };
      const added: string[] = [];
      for (const imageId of imageIds) {
        if (mine.ids.has(imageId)) continue;
        mine.ids.add(imageId);
        added.push(imageId);
        owners.set(imageId, seriesInstanceUID);
        if (source.isFrameLoaded(imageId)) mine.loaded.add(imageId);
      }
      markChanged(seriesInstanceUID);
      return {
        keep: (): void => {
          if (!settle() || disposed || series.get(seriesInstanceUID) !== mine) return;
          markChanged(seriesInstanceUID);
        },
        undo: (): void => {
          if (!settle()) return;
          // Cleared, disposed, or replaced since: there is nothing of this call's left to take back.
          if (disposed || series.get(seriesInstanceUID) !== mine) return;
          for (const imageId of added) {
            mine.ids.delete(imageId);
            mine.loaded.delete(imageId);
            if (owners.get(imageId) === seriesInstanceUID) owners.delete(imageId);
          }
          if (mine.ids.size > 0) {
            markChanged(seriesInstanceUID);
            return;
          }
          series.delete(seriesInstanceUID);
          changed.delete(seriesInstanceUID);
          // Told about, and now gone: say so, or a listener keeps a series that is not there.
          if (mine.said !== undefined) announce({ seriesInstanceUID, loaded: 0, total: 0 });
        },
      };
    },
    clear(): void {
      series.clear();
      owners.clear();
      changed.clear();
    },
    dispose(): void {
      disposed = true;
      stopListening?.();
      stopListening = undefined;
      series.clear();
      owners.clear();
      changed.clear();
    },
  };
}
