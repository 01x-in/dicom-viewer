// @vitest-environment jsdom
import { createFakeViewer, FAKE_IDS, type FakeViewer } from '@01x/dicom-viewer-core/testing';
import type { ViewerOptions } from '@01x/dicom-viewer-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DvViewerElement } from './viewer-element';

const made: FakeViewer[] = [];

vi.mock('@01x/dicom-viewer-core', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { createFakeViewer: make } = await import('@01x/dicom-viewer-core/testing');
  return {
    ...actual,
    createViewer: (): unknown => {
      const fake = make();
      made.push(fake);
      return fake.viewer;
    },
    createDicomWebDataSource: (): object => ({}),
  };
});

await import('./define');

/** A ResizeObserver the test drives by hand, and the animation frames that follow it. */
class Observer implements ResizeObserver {
  static readonly made: Observer[] = [];
  readonly observed = new Set<Element>();
  disconnected: boolean;
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    this.disconnected = false;
    Observer.made.push(this);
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

  fire(target: Element, width: number, height: number): void {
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
    this.callback(
      [
        {
          target,
          contentRect: rect,
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ],
      this,
    );
  }
}

const frames: FrameRequestCallback[] = [];
const runFrame = (): void => {
  for (const callback of frames.splice(0)) callback(0);
};

beforeEach(() => {
  Observer.made.length = 0;
  frames.length = 0;
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback): number => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', (): void => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  made.length = 0;
});

const options = (): ViewerOptions => ({ dataSource: createFakeViewer().source });

const settle = async (element: DvViewerElement): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) {
    await element.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

async function ready(): Promise<DvViewerElement> {
  const element = document.createElement('dv-viewer') as DvViewerElement;
  document.body.append(element);
  element.options = options();
  element.studyInstanceUid = FAKE_IDS.study;
  await settle(element);
  return element;
}

const viewportElement = (host: DvViewerElement, id: string): Element => {
  const found = host.querySelector(`.dv-viewport[data-viewport-id="${id}"]`);
  if (found === null) throw new Error(`No viewport element for ${id}`);
  return found;
};

describe('<dv-viewer> follows the size of its viewports', () => {
  it('redraws once when the box of a viewport changes size', async () => {
    const host = await ready();
    const box = viewportElement(host, 'vp-0');
    const [observer] = Observer.made;
    expect(observer?.observed.has(box)).toBe(true);
    for (const width of [400, 300, 180]) observer?.fire(box, width, 702);
    runFrame();
    await settle(host);
    expect(made[0]?.port.resizeCalls).toBe(1);
  });

  it('does not redraw a box that is hidden, and does when it is shown', async () => {
    const host = await ready();
    const box = viewportElement(host, 'vp-0');
    const [observer] = Observer.made;
    observer?.fire(box, 0, 0);
    runFrame();
    await settle(host);
    expect(made[0]?.port.resizeCalls).toBe(0);
    observer?.fire(box, 480, 702);
    runFrame();
    await settle(host);
    expect(made[0]?.port.resizeCalls).toBe(1);
  });

  it('watches the viewports a layout adds, and stops watching the ones it takes away', async () => {
    const host = await ready();
    const viewer = made[0]?.viewer;
    await viewer?.setLayout('1x2');
    await settle(host);
    const second = viewportElement(host, 'vp-1');
    const [observer] = Observer.made;
    expect(observer?.observed.has(second)).toBe(true);

    await viewer?.setLayout('1x1');
    await settle(host);
    expect(observer?.observed.has(second)).toBe(false);
    expect(host.querySelector('.dv-viewport[data-viewport-id="vp-1"]')).toBeNull();
    expect(observer?.observed.size).toBe(1);
  });

  it('disconnects when the element is removed, and watches again when it is put back', async () => {
    const host = await ready();
    const [first] = Observer.made;
    host.remove();
    await settle(host);
    expect(first?.disconnected).toBe(true);
    expect(first?.observed.size).toBe(0);

    document.body.append(host);
    await settle(host);
    expect(Observer.made).toHaveLength(2);
    expect(Observer.made[1]?.disconnected).toBe(false);
    expect(Observer.made[1]?.observed.size).toBe(1);
  });
});
