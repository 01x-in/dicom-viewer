// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CT, STUDY } from './testing/fakes';
import { type FakeResize, installFakeResize } from './testing/fake-resize';
import { destroyViewersAfterEach, harness, type Harness } from './testing/harness';

destroyViewersAfterEach();

let fake: FakeResize;

beforeEach(() => {
  fake = installFakeResize();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Lets the queue run what the frame handed to it. */
const settle = async (h: Harness): Promise<void> => {
  await h.viewer.ready;
  for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

async function shown(h: Harness): Promise<void> {
  h.viewer.viewports.attach('vp-0', h.element);
  await h.viewer.loadStudy(STUDY);
  await h.viewer.setViewportSeries('vp-0', CT);
}

describe('a viewport follows the size of its element', () => {
  it('watches the element it is attached to', async () => {
    const h = harness();
    await shown(h);
    expect(fake.only().observed.has(h.element)).toBe(true);
  });

  it('redraws once for a change of size', async () => {
    const h = harness();
    await shown(h);
    fake.only().fire([h.element, 180, 702]);
    expect(h.port.resizeCalls).toBe(0);
    fake.runFrame();
    await settle(h);
    expect(h.port.resizeCalls).toBe(1);
  });

  it('redraws once for a burst of sizes', async () => {
    const h = harness();
    await shown(h);
    for (const width of [470, 400, 300, 200, 180]) fake.only().fire([h.element, width, 702]);
    fake.runFrame();
    fake.runFrame();
    await settle(h);
    expect(h.port.resizeCalls).toBe(1);
  });

  it('does not redraw for a box with no size, and redraws when it gets one', async () => {
    const h = harness();
    await shown(h);
    fake.only().fire([h.element, 0, 0]);
    fake.runFrame();
    await settle(h);
    expect(h.port.resizeCalls).toBe(0);
    fake.only().fire([h.element, 480, 702]);
    fake.runFrame();
    await settle(h);
    expect(h.port.resizeCalls).toBe(1);
  });

  it('redraws a viewport that was first drawn while its box was hidden', async () => {
    const h = harness();
    h.viewer.viewports.attach('vp-0', h.element);
    // The box is hidden when the observer first reports, and when the series is drawn.
    fake.only().fire([h.element, 0, 0]);
    await h.viewer.loadStudy(STUDY);
    await h.viewer.setViewportSeries('vp-0', CT);
    fake.runFrame();
    await settle(h);
    expect(h.port.stacks).toHaveLength(1);
    expect(h.port.resizeCalls).toBe(0);
    fake.only().fire([h.element, 480, 702]);
    fake.runFrame();
    await settle(h);
    expect(h.port.resizeCalls).toBe(1);
  });

  it('runs after a render that is still in flight, not before it', async () => {
    const h = harness();
    h.viewer.viewports.attach('vp-0', h.element);
    await h.viewer.loadStudy(STUDY);
    const held = h.port.hold();
    const loading = h.viewer.setViewportSeries('vp-0', CT);
    await settle(h);
    expect(h.port.stacks).toHaveLength(0);
    fake.only().fire([h.element, 300, 702]);
    fake.runFrame();
    await settle(h);
    expect(h.port.resizeCalls).toBe(0);
    held.release();
    await loading;
    await settle(h);
    expect(h.port.log.at(-1)).toBe('resize');
    expect(h.port.resizeCalls).toBe(1);
  });

  it('redraws every viewport of a layout in one call', async () => {
    const h = harness();
    await shown(h);
    await h.viewer.setLayout('1x2');
    const second = document.createElement('div');
    h.viewer.viewports.attach('vp-1', second);
    await h.viewer.setViewportSeries('vp-1', CT);
    fake.only().fire([h.element, 240, 702], [second, 240, 702]);
    fake.runFrame();
    await settle(h);
    expect(h.port.resizeCalls).toBe(1);
  });

  it('stops watching a viewport that is detached, and a change it had pending is not redrawn', async () => {
    const h = harness();
    await shown(h);
    await h.viewer.setLayout('1x2');
    const second = document.createElement('div');
    h.viewer.viewports.attach('vp-1', second);
    expect(fake.only().observed.has(second)).toBe(true);

    fake.only().fire([second, 240, 702]);
    await h.viewer.setLayout('1x1');
    h.viewer.viewports.detach('vp-1');
    expect(fake.only().observed.has(second)).toBe(false);
    expect(fake.only().observed.has(h.element)).toBe(true);
    fake.runFrame();
    await settle(h);
    expect(h.port.resizeCalls).toBe(0);
  });

  it('watches the new element when a viewport is attached to another one', async () => {
    const h = harness();
    await shown(h);
    const other = document.createElement('div');
    h.viewer.viewports.attach('vp-0', other);
    expect(fake.only().observed.has(h.element)).toBe(false);
    expect(fake.only().observed.has(other)).toBe(true);
  });

  it('is not made to watch the same element twice by attaching it again', async () => {
    const h = harness();
    await shown(h);
    h.viewer.viewports.attach('vp-0', h.element);
    expect(fake.observers).toHaveLength(1);
    expect(fake.only().observed.size).toBe(1);
  });

  it('disconnects when the viewer is destroyed, and cancels the frame it was waiting for', async () => {
    const h = harness();
    await shown(h);
    fake.only().fire([h.element, 300, 702]);
    expect(fake.pendingFrames()).toBe(1);
    h.viewer.destroy();
    expect(fake.only().disconnected).toBe(true);
    expect(fake.pendingFrames()).toBe(0);
    fake.runFrame();
    await settle(h);
    expect(h.port.resizeCalls).toBe(0);
  });

  it('does not carry anything over to a viewer made after it', async () => {
    const first = harness();
    await shown(first);
    first.viewer.destroy();
    const second = harness();
    await shown(second);
    expect(fake.observers).toHaveLength(2);
    expect(fake.observers[0]?.disconnected).toBe(true);
    expect(fake.observers[1]?.disconnected).toBe(false);
    expect(fake.observers[1]?.observed.has(second.element)).toBe(true);
    fake.observers[0]?.fire([first.element, 100, 100]);
    fake.runFrame();
    await settle(second);
    expect(first.port.resizeCalls).toBe(0);
    expect(second.port.resizeCalls).toBe(0);
  });

  it('keeps what the viewport shows: no state changes for a resize', async () => {
    const h = harness();
    await shown(h);
    await h.viewer.setViewportSeries('vp-0', CT, { imageIndex: 3 });
    const before = h.viewer.getState();
    const changes = h.events['state:changed'].length;
    fake.only().fire([h.element, 180, 702]);
    fake.runFrame();
    await settle(h);
    expect(h.port.resizeCalls).toBe(1);
    expect(h.viewer.getState()).toBe(before);
    expect(h.events['state:changed']).toHaveLength(changes);
  });

  it('says so when the engine cannot redraw, and keeps going', async () => {
    const h = harness();
    await shown(h);
    const failure = new Error('The engine could not resize.');
    vi.spyOn(h.port, 'resize').mockImplementationOnce(() => {
      throw failure;
    });
    fake.only().fire([h.element, 300, 702]);
    fake.runFrame();
    await settle(h);
    expect(h.events.error).toEqual([{ error: failure, context: 'attach' }]);

    fake.only().fire([h.element, 200, 702]);
    fake.runFrame();
    await settle(h);
    expect(h.port.resizeCalls).toBe(1);
  });
});
