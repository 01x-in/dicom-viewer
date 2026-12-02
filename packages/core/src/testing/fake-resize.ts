import { vi } from 'vitest';

/** A ResizeObserver the test drives by hand. */
export class FakeResizeObserver implements ResizeObserver {
  readonly observed: Set<Element> = new Set<Element>();
  disconnected: boolean;
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback, onMade: (made: FakeResizeObserver) => void) {
    this.callback = callback;
    this.disconnected = false;
    onMade(this);
  }

  observe(target: Element): void {
    this.observed.add(target);
  }

  unobserve(target: Element): void {
    this.observed.delete(target);
  }

  disconnect(): void {
    this.observed.clear();
    this.disconnected = true;
  }

  /** Delivers one size for each element, as the browser does after layout. */
  fire(...sizes: readonly [Element, number, number][]): void {
    const entries = sizes.map(([target, width, height]): ResizeObserverEntry => {
      const rect: DOMRectReadOnly = {
        x: 0,
        y: 0,
        width,
        height,
        top: 0,
        left: 0,
        right: width,
        bottom: height,
        toJSON: () => ({}),
      };
      return {
        target,
        contentRect: rect,
        borderBoxSize: [],
        contentBoxSize: [],
        devicePixelContentBoxSize: [],
      };
    });
    this.callback(entries, this);
  }
}

export interface FakeResize {
  /** Every ResizeObserver made since `installFakeResize`. */
  readonly observers: readonly FakeResizeObserver[];
  /** The one ResizeObserver, for code that makes exactly one. */
  only(): FakeResizeObserver;
  /** Animation frames asked for and not yet run or cancelled. */
  pendingFrames(): number;
  /** Runs the animation frames asked for so far. */
  runFrame(): void;
}

/** Puts a ResizeObserver and animation frames the test drives on the page. Undo with `vi.unstubAllGlobals()`. */
export function installFakeResize(): FakeResize {
  const observers: FakeResizeObserver[] = [];
  const frames = new Map<number, FrameRequestCallback>();
  let next = 1;
  vi.stubGlobal(
    'ResizeObserver',
    class extends FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        super(callback, (made) => observers.push(made));
      }
    },
  );
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback): number => {
    const id = next;
    next += 1;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number): void => {
    frames.delete(id);
  });
  return {
    observers,
    only(): FakeResizeObserver {
      const made = observers[0];
      if (made === undefined || observers.length !== 1) {
        throw new Error(`Expected one ResizeObserver, found ${observers.length.toString()}.`);
      }
      return made;
    },
    pendingFrames: () => frames.size,
    runFrame(): void {
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) callback(0);
    },
  };
}
