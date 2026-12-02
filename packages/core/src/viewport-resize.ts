/**
 * Tells the viewer when the box of a viewport changes size, so the engine can redraw at the new
 * size. A viewport that is not redrawn keeps its old bitmap, which the browser stretches into the
 * new box.
 *
 * Changes are put together: however many sizes arrive before the next animation frame, the
 * callback runs once, with the viewports that now have a size they were not drawn at. A box with no
 * width or no height (a hidden tab, `display: none`) is never reported, and the viewport is
 * reported again when it gets a size, even the one it had before, because the engine may have
 * drawn it while it was hidden.
 */
export interface ResizeWatcher {
  /** Watches `element` for the viewport `id`. A different element for the same id replaces the old one. */
  observe(id: string, element: HTMLElement): void;
  /** Stops watching the viewport, and forgets any change it had not yet reported. */
  unobserve(id: string): void;
  /** Stops watching everything and cancels the frame it was waiting for. It cannot be used again. */
  disconnect(): void;
}

const FALLBACK_FRAME_MS = 16;

/** Runs `run` at the next animation frame, or after one frame's time where there are none. Returns how to cancel. */
function nextFrame(run: () => void): () => void {
  if (typeof requestAnimationFrame === 'function') {
    const handle = requestAnimationFrame(run);
    return (): void => {
      cancelAnimationFrame(handle);
    };
  }
  const timer = setTimeout(run, FALLBACK_FRAME_MS);
  return (): void => {
    clearTimeout(timer);
  };
}

/**
 * `onResize` gets the ids of the viewports to redraw, in the order they were first seen to change.
 * Where there is no `ResizeObserver` (a server, an old browser) the watcher does nothing.
 */
export function createResizeWatcher(onResize: (ids: readonly string[]) => void): ResizeWatcher {
  let observer: ResizeObserver | undefined;
  let closed = false;
  const elements = new Map<string, HTMLElement>();
  const ids = new Map<Element, string>();
  /** The size each viewport was last reported at. A hidden viewport has none. */
  const reported = new Map<string, string>();
  /** Sizes seen since the last frame that differ from what was reported, by id. */
  const pending = new Map<string, string>();
  let cancelFrame: (() => void) | undefined;

  function stopFrame(): void {
    cancelFrame?.();
    cancelFrame = undefined;
  }

  function flush(): void {
    cancelFrame = undefined;
    if (closed || pending.size === 0) return;
    const changed = [...pending.keys()];
    for (const [id, size] of pending) reported.set(id, size);
    pending.clear();
    onResize(changed);
  }

  function see(id: string, width: number, height: number): void {
    if (!(width > 0) || !(height > 0)) {
      // Nothing to draw into. Forget the size, so the next real one is reported.
      pending.delete(id);
      reported.delete(id);
      return;
    }
    const size = `${width.toString()}x${height.toString()}`;
    if (reported.get(id) === size) pending.delete(id);
    else pending.set(id, size);
  }

  function receive(entries: readonly ResizeObserverEntry[]): void {
    if (closed) return;
    for (const entry of entries) {
      const id = ids.get(entry.target);
      if (id === undefined) continue;
      see(id, entry.contentRect.width, entry.contentRect.height);
    }
    if (pending.size > 0) cancelFrame ??= nextFrame(flush);
    else stopFrame();
  }

  function unobserve(id: string): void {
    const element = elements.get(id);
    pending.delete(id);
    reported.delete(id);
    if (pending.size === 0) stopFrame();
    if (element === undefined) return;
    elements.delete(id);
    ids.delete(element);
    observer?.unobserve(element);
  }

  return {
    observe(id, element): void {
      if (closed || typeof ResizeObserver === 'undefined') return;
      const watched = elements.get(id);
      if (watched === element) return;
      if (watched !== undefined) unobserve(id);
      observer ??= new ResizeObserver(receive);
      elements.set(id, element);
      ids.set(element, id);
      observer.observe(element);
    },
    unobserve,
    disconnect(): void {
      closed = true;
      stopFrame();
      observer?.disconnect();
      observer = undefined;
      elements.clear();
      ids.clear();
      reported.clear();
      pending.clear();
    },
  };
}
