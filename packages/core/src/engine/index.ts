// The only module family that may import Cornerstone (see eslint.config.js and docs/plan.md).
import {
  cache,
  Enums,
  getRenderingEngines,
  imageLoadPoolManager,
  imageRetrievalPoolManager,
  getWebWorkerManager,
  imageLoader,
  RenderingEngine,
  setVolumesForViewports,
  StackViewport,
  utilities as coreUtilities,
  VolumeViewport,
} from '@cornerstonejs/core';
import {
  Enums as MetadataEnums,
  metaData,
  utilities as metadataUtilities,
} from '@cornerstonejs/metadata';
import { sliceKey } from '../data/series';
import type { FrameRequestPolicy, SeriesInstance, SeriesStack } from '../data/types';
import type { SrRead } from '../measurements/sr';
import { provideEngineDiagnostics } from '../diagnostics';
import {
  VolumeUnsupportedError,
  type PixelSlice,
  type RenderingPort,
  type RenderStackOptions,
  type RenderVolumeOptions,
  type SegmentationHandle,
  type StackPort,
  type ViewSnapshot,
  type WindowLevel,
} from '../rendering-port';
import { instanceKey } from '../data/instance-key';
import { isLocalFileImageId, registerLocalFile } from './local-files';
import { annotation as annotationApi, utilities as toolsUtilities } from '@cornerstonejs/tools';
import { acquireRuntime, activeViewers, frameRequests, releaseRuntime } from './runtime';
import type { RuntimeOptions } from './runtime';
import {
  parseSegmentation,
  segmentationsHeld,
  trackSegmentations,
  type StackSegmentations,
} from './segmentation';
import { isFrameLoaded, watchFrameCache } from './frames';
import { resizeViewports } from './resize';
import { readSegmentationHeader } from './segmentation-header';
import { readReportReferences, readStructuredReport } from './sr';
import { writeStructuredReport } from './sr-write';
import { trackMeasurements, type StackMeasurements } from './measurements';
import { attachStackTools, attachVolumeTools, type StackTools } from './tools';
import {
  acquireVolume,
  releaseVolume,
  volumesHeld,
  windowOfLoadedRange,
  windowOfStack,
} from './volume';

export interface EngineOptions extends RuntimeOptions {
  /** Applies the host's headers and token refresh to the frames the loader fetches. */
  readonly frameRequests?: FrameRequestPolicy | undefined;
  /** How much the image and volume cache may hold. Cornerstone drops the images least used when it is full. */
  readonly maxCacheBytes?: number | undefined;
}

let engineCount = 0;

/**
 * Tells Cornerstone what the instance's headers say, so its image can be loaded and drawn. The
 * whole instance is registered, once for all its frames: Cornerstone keeps one record for each
 * instance and reads the functional groups of a multi-frame one for the frame it is asked about.
 */
function registerInstance(instance: SeriesInstance): Promise<void> {
  const key = instanceKey(instance.imageId);
  const pending = registering.get(key);
  if (pending !== undefined) return pending;
  // `addDicomWebInstance` does not always give a promise back.
  const run = Promise.resolve(
    isLocalFileImageId(instance.imageId)
      ? registerLocalFile(instance.imageId)
      : metadataUtilities.addDicomWebInstance(instance.imageId, instance.instanceMetadata),
  );
  registering.set(key, run);
  const done = (): void => {
    if (registering.get(key) === run) registering.delete(key);
  };
  run.then(done, done);
  return run;
}

/**
 * Registrations that have not finished, by instance. A stack claims its images before it has
 * registered them, so an image that has users may still have no metadata: whoever needs it waits
 * for the one in flight.
 */
const registering = new Map<string, Promise<void>>();

/** Tells Cornerstone about the instances that nobody holds, and waits for those that are still being told. */
function ensureRegistered(instances: readonly SeriesInstance[]): Promise<unknown> {
  return Promise.all(
    instances
      .filter((instance) => {
        const key = instanceKey(instance.imageId);
        return !metadataUsers.has(key) || registering.has(key);
      })
      .map(registerInstance),
  );
}

/** The picture on a black square, with the image fitted inside it. */
function fitOnSquare(source: HTMLCanvasElement, size: number): string {
  const square = document.createElement('canvas');
  square.width = size;
  square.height = size;
  const context = square.getContext('2d');
  if (context === null) throw new Error('A 2D canvas is not available.');
  context.fillStyle = '#000';
  context.fillRect(0, 0, size, size);
  const scale = Math.min(size / source.width, size / source.height);
  const width = source.width * scale;
  const height = source.height * scale;
  context.drawImage(source, (size - width) / 2, (size - height) / 2, width, height);
  return square.toDataURL('image/jpeg', 0.8);
}

/**
 * How many live stacks use each image id. Stacks of different viewers may show the same series,
 * so an image is dropped from the cache, and its metadata forgotten, only with the last of them.
 */
const imageUsers = new Map<string, number>();

/** How many images with users each instance has. An instance's metadata is forgotten when this reaches 0. */
const metadataUsers = new Map<string, number>();

function claimImages(imageIds: readonly string[]): void {
  for (const imageId of imageIds) {
    const users = imageUsers.get(imageId) ?? 0;
    imageUsers.set(imageId, users + 1);
    if (users === 0) {
      const key = instanceKey(imageId);
      metadataUsers.set(key, (metadataUsers.get(key) ?? 0) + 1);
    }
  }
}

function releaseImages(imageIds: readonly string[]): void {
  const dropped = new Set<string>();
  for (const imageId of imageIds) {
    const users = (imageUsers.get(imageId) ?? 1) - 1;
    if (users > 0) {
      imageUsers.set(imageId, users);
      continue;
    }
    imageUsers.delete(imageId);
    dropped.add(imageId);
    // Only slices that were actually loaded are in the cache; removing any other throws.
    // The images of a volume share its buffer, and go with it.
    if (
      cache.getImageLoadObject(imageId) !== undefined &&
      cache.getVolumeContainingImageId(imageId) === undefined
    ) {
      cache.removeImageLoadObject(imageId);
    }
    const key = instanceKey(imageId);
    const instanceUsers = (metadataUsers.get(key) ?? 1) - 1;
    if (instanceUsers > 0) {
      metadataUsers.set(key, instanceUsers);
      continue;
    }
    // The last image of the instance is gone, and with it the one record Cornerstone keeps.
    metadataUsers.delete(key);
    metaData.clearQuery(MetadataEnums.MetadataModules.NATURALIZED, imageId);
  }
  if (dropped.size === 0) return;
  // Slices of this stack still waiting to be fetched or decoded are of no use to anyone now. Those
  // already being fetched cannot be called back, and finish into a cache that no longer has them.
  const stillWanted = ({ additionalDetails }: { additionalDetails: unknown }): boolean => {
    const id =
      typeof additionalDetails === 'object' &&
      additionalDetails !== null &&
      'imageId' in additionalDetails
        ? additionalDetails.imageId
        : undefined;
    return typeof id !== 'string' || !dropped.has(id);
  };
  imageLoadPoolManager.filterRequests(stillWanted);
  imageRetrievalPoolManager.filterRequests(stillWanted);
}

provideEngineDiagnostics(() => {
  const engines = getRenderingEngines() ?? [];
  const registry = getWebWorkerManager().workerRegistry;
  return {
    renderingEngines: engines.length,
    viewports: engines.reduce((sum, engine) => sum + engine.getViewports().length, 0),
    cacheBytes: cache.getCacheSize(),
    workers: Object.values(registry).reduce(
      (sum, worker) =>
        sum + worker.instances.filter((instance: unknown) => instance !== null).length,
      0,
    ),
    activeEngines: activeViewers(),
    imagesInUse: imageUsers.size,
    volumes: volumesHeld(),
    annotations: annotationApi.state.getAllAnnotations().length,
    segmentations: segmentationsHeld(),
  };
});

export async function createEngine(options: EngineOptions): Promise<RenderingPort> {
  await acquireRuntime(options);
  if (options.maxCacheBytes !== undefined) cache.setMaxCacheSize(options.maxCacheBytes);
  // From here the runtime counts this engine, so everything below must end in a release.
  let renderingEngine: RenderingEngine;
  let unregisterFrameRequests: (() => void) | undefined;
  try {
    unregisterFrameRequests =
      options.frameRequests === undefined
        ? undefined
        : frameRequests.register(options.frameRequests);
    engineCount += 1;
    renderingEngine = new RenderingEngine(`dv-engine-${engineCount.toString()}`);
  } catch (error) {
    unregisterFrameRequests?.();
    releaseRuntime();
    throw error;
  }
  const renderingEngineId = renderingEngine.id;
  let viewportCount = 0;
  let destroyed = false;
  // True while resize() puts the cameras back: nothing is reported then, because what the person sees
  // does not change, and the cameras pass through views that are not it.
  let resizing = false;
  // Who listens to the image cache, which is Cornerstone's and outlives this engine: given up on destroy().
  const frameWatchers = new Set<() => void>();
  // Settles on destroy(), for the waits that would otherwise outlive the engine.
  let signalDestroyed: () => void = () => undefined;
  const destroyedSignal = new Promise<void>((resolve) => {
    signalDestroyed = resolve;
  });
  // Renders still being set up. destroy() waits for them, so a viewport is never half-built on a disposed engine.
  const pending = new Set<Promise<unknown>>();

  function assertNotDestroyed(): void {
    if (destroyed) throw new Error('The engine was destroyed.');
  }

  async function setUpStack(
    element: HTMLElement,
    stack: SeriesStack,
    renderOptions: RenderStackOptions,
  ): Promise<StackPort> {
    assertNotDestroyed();
    claimImages(stack.imageIds);
    let viewportId: string | undefined;
    let tools: StackTools | undefined;
    let measurements: StackMeasurements | undefined;
    let segmentations: StackSegmentations | undefined;
    let stopContextMenu: (() => void) | undefined;
    let stopPrefetch: (() => void) | undefined;
    try {
      await Promise.all(stack.instances.map(registerInstance));

      assertNotDestroyed();
      viewportCount += 1;
      viewportId = `${renderingEngineId}-vp-${viewportCount.toString()}`;
      renderingEngine.enableElement({
        viewportId,
        type: Enums.ViewportType.STACK,
        element: element as HTMLDivElement,
      });
      const viewport = renderingEngine.getViewport(viewportId);
      if (!(viewport instanceof StackViewport)) {
        throw new Error(`Expected a stack viewport for ${viewportId}.`);
      }
      const last = stack.imageIds.length - 1;
      const first =
        renderOptions.imageIndex === undefined
          ? Math.floor(stack.imageIds.length / 2)
          : Math.min(Math.max(0, Math.trunc(renderOptions.imageIndex)), last);
      await viewport.setStack([...stack.imageIds], first);
      assertNotDestroyed();
      viewport.render();
      tools = attachStackTools(renderingEngineId, viewportId);
      measurements = trackMeasurements({ viewportId, imageIds: stack.imageIds });
      segmentations = trackSegmentations({ viewportId, imageIds: stack.imageIds });
      // The right button zooms, so the browser's menu must not open over the drag.
      const blockMenu = (event: Event): void => {
        event.preventDefault();
      };
      element.addEventListener('contextmenu', blockMenu);
      stopContextMenu = (): void => {
        element.removeEventListener('contextmenu', blockMenu);
      };

      const radius = renderOptions.prefetchRadius ?? 0;
      if (radius > 0) {
        // The first slice is already loading as part of setStack, at interaction priority. Prefetch
        // runs below that and follows the slice on screen. Cornerstone keeps this setting once per page.
        const { stackPrefetch } = toolsUtilities;
        stackPrefetch.setConfiguration({
          ...stackPrefetch.getConfiguration(),
          maxImagesToPrefetch: radius,
        });
        stackPrefetch.enable(element);
        stopPrefetch = (): void => {
          stackPrefetch.disable(element);
        };
      }

      const readWindow = (): WindowLevel => {
        const range = viewport.getProperties().voiRange;
        if (range !== undefined) {
          return {
            center: (range.upper + range.lower) / 2,
            width: Math.max(range.upper - range.lower, 1),
          };
        }
        // No window yet: show the whole range of the image.
        const image = viewport.getCornerstoneImage();
        const lower = image.minPixelValue * image.slope + image.intercept;
        const upper = image.maxPixelValue * image.slope + image.intercept;
        return { center: (upper + lower) / 2, width: Math.max(upper - lower, 1) };
      };
      const defaultWindow = readWindow();
      const getView = (): ViewSnapshot => ({
        window: readWindow(),
        defaultWindow,
        invert: viewport.getProperties().invert ?? false,
        zoom: viewport.getZoom(),
      });
      const setWindow = (window: WindowLevel): void => {
        viewport.setProperties({
          voiRange: {
            lower: window.center - window.width / 2,
            upper: window.center + window.width / 2,
          },
        });
        viewport.render();
      };

      const readSlice = async (imageIndex: number): Promise<PixelSlice> => {
        const imageId = stack.imageIds[imageIndex];
        if (imageId === undefined) {
          throw new RangeError(`No image at index ${imageIndex.toString()}.`);
        }
        const image = await imageLoader.loadAndCacheImage(imageId);
        const scalars = image.voxelManager?.getScalarData();
        if (scalars === undefined) throw new Error('The image has no scalar data.');
        // With pre-scaling on (the default) the loader has already applied slope and intercept.
        const scaled = image.preScale?.scaled === true;
        const { rows, columns, slope, intercept } = image;
        return {
          rows,
          columns,
          at(row, column): number {
            const stored = scalars[row * columns + column];
            if (stored === undefined) throw new RangeError('The pixel is outside the image.');
            return scaled ? stored : stored * slope + intercept;
          },
        };
      };

      const enabledViewportId = viewportId;
      let stackDestroyed = false;
      // Told of every change of view. Cornerstone reports a change of window or camera, but not a change
      // of invert alone, so that one is passed on by hand.
      const viewListeners = new Set<(view: ViewSnapshot) => void>();
      return {
        imageCount: stack.imageIds.length,
        getImageIndex: () => viewport.getCurrentImageIdIndex(),
        async setImageIndex(index): Promise<void> {
          await viewport.setImageIdIndex(index);
        },
        onImageChange(listener): () => void {
          // The event carries the new index. Ask the viewport instead and you get the old one: it
          // updates its own index after the event fires.
          const handler = (event: Event): void => {
            const index = (event as CustomEvent<{ imageIdIndex: number }>).detail.imageIdIndex;
            listener(index);
          };
          element.addEventListener(Enums.Events.STACK_NEW_IMAGE, handler);
          return (): void => {
            element.removeEventListener(Enums.Events.STACK_NEW_IMAGE, handler);
          };
        },
        getView,
        setWindow,
        setPrimaryTool(tool): void {
          tools?.setPrimary(tool);
        },
        setInvert(invert): void {
          viewport.setProperties({ invert });
          viewport.render();
          for (const listener of viewListeners) listener(getView());
        },
        setZoom(zoom): void {
          viewport.setZoom(zoom);
          viewport.render();
        },
        resetView(): void {
          // The window goes back to the one the first image asked for, not to the current image's
          // own, so a reset after scrolling looks the same as one before.
          viewport.setProperties({
            voiRange: {
              lower: defaultWindow.center - defaultWindow.width / 2,
              upper: defaultWindow.center + defaultWindow.width / 2,
            },
            invert: false,
          });
          viewport.resetCamera({ resetPan: true, resetZoom: true });
          viewport.render();
        },
        onViewChange(listener): () => void {
          const handler = (): void => {
            // Making the camera fit a new size passes through views that are not the person's to see.
            if (resizing) return;
            listener(getView());
          };
          element.addEventListener(Enums.Events.VOI_MODIFIED, handler);
          element.addEventListener(Enums.Events.CAMERA_MODIFIED, handler);
          viewListeners.add(listener);
          return (): void => {
            element.removeEventListener(Enums.Events.VOI_MODIFIED, handler);
            element.removeEventListener(Enums.Events.CAMERA_MODIFIED, handler);
            viewListeners.delete(listener);
          };
        },
        async sampleHu(imageIndex, row, column): Promise<number> {
          const slice = await readSlice(imageIndex);
          // Check each axis, not the flattened offset: column -1 or `columns` would otherwise land on a
          // neighbouring row and return a wrong pixel instead of failing.
          if (
            !Number.isInteger(row) ||
            !Number.isInteger(column) ||
            row < 0 ||
            row >= slice.rows ||
            column < 0 ||
            column >= slice.columns
          ) {
            throw new RangeError(
              `Pixel (${row.toString()}, ${column.toString()}) is outside the ${slice.rows.toString()}x${slice.columns.toString()} image.`,
            );
          }
          return slice.at(row, column);
        },
        readSlice,
        addMeasurement: (measurement) => {
          measurements?.add(measurement);
        },
        updateMeasurement: (measurement) => {
          measurements?.update(measurement);
        },
        removeMeasurement: (id) => {
          measurements?.remove(id);
        },
        selectMeasurement: (id) => {
          measurements?.select(id);
        },
        onMeasurementChange: (listener) =>
          measurements?.onChange(listener) ?? ((): void => undefined),
        drawSegmentation: (handle, display) => segmentations?.draw(handle, display) ?? false,
        hideSegmentation: (handle) => {
          segmentations?.hide(handle);
        },
        destroy(): void {
          if (stackDestroyed) return;
          stackDestroyed = true;
          stopContextMenu?.();
          // While the element is still enabled: Cornerstone looks the viewport up from it.
          stopPrefetch?.();
          segmentations?.destroy();
          measurements?.destroy();
          tools?.detach();
          renderingEngine.disableElement(enabledViewportId);
          releaseImages(stack.imageIds);
        },
      };
    } catch (error) {
      // A stack that failed to come up must not keep what it claimed.
      stopContextMenu?.();
      stopPrefetch?.();
      segmentations?.destroy();
      measurements?.destroy();
      tools?.detach();
      if (viewportId !== undefined) renderingEngine.disableElement(viewportId);
      releaseImages(stack.imageIds);
      throw error;
    }
  }

  /** The orientation Cornerstone calls each plane. */
  const ORIENTATIONS = {
    axial: Enums.OrientationAxis.AXIAL,
    sagittal: Enums.OrientationAxis.SAGITTAL,
    coronal: Enums.OrientationAxis.CORONAL,
  } as const;

  async function setUpVolume(
    element: HTMLElement,
    stack: SeriesStack,
    renderOptions: RenderVolumeOptions,
  ): Promise<StackPort> {
    assertNotDestroyed();
    // A volume is drawn with WebGL, and the CPU renderer has none.
    if (options.cpuRendering === true) {
      throw new VolumeUnsupportedError('Reformatted planes need WebGL, and CPU rendering is on.');
    }
    claimImages(stack.imageIds);
    let viewportId: string | undefined;
    let volumeId: string | undefined;
    let tools: StackTools | undefined;
    let segmentations: StackSegmentations | undefined;
    let stopContextMenu: (() => void) | undefined;
    const stopAll = (): void => {
      stopContextMenu?.();
      segmentations?.destroy();
      tools?.detach();
      if (viewportId !== undefined) renderingEngine.disableElement(viewportId);
      if (volumeId !== undefined) releaseVolume(volumeId);
      releaseImages(stack.imageIds);
    };
    try {
      await Promise.all(stack.instances.map(registerInstance));
      assertNotDestroyed();
      viewportCount += 1;
      viewportId = `${renderingEngineId}-vp-${viewportCount.toString()}`;
      renderingEngine.enableElement({
        viewportId,
        type: Enums.ViewportType.ORTHOGRAPHIC,
        element: element as HTMLDivElement,
        defaultOptions: {
          orientation: ORIENTATIONS[renderOptions.orientation],
          background: [0, 0, 0],
        },
      });
      const viewport = renderingEngine.getViewport(viewportId);
      if (!(viewport instanceof VolumeViewport)) {
        throw new Error(`Expected a volume viewport for ${viewportId}.`);
      }
      const acquired = acquireVolume(stack);
      volumeId = acquired.id;
      const volume = await acquired.volume;
      assertNotDestroyed();
      await setVolumesForViewports(renderingEngine, [{ volumeId: acquired.id }], [viewportId]);
      assertNotDestroyed();

      // The images ask for a window; without one, the range of the pixels, once they are in.
      let defaultWindow = windowOfStack(stack);
      defaultWindow ??= await windowOfLoadedRange(volume, acquired.id, destroyedSignal);
      const startWindow = defaultWindow;
      const applyWindow = (window: WindowLevel): void => {
        viewport.setProperties({
          voiRange: {
            lower: window.center - window.width / 2,
            upper: window.center + window.width / 2,
          },
        });
      };
      applyWindow(startWindow);
      if (renderOptions.imageIndex !== undefined) {
        const last = viewport.getNumberOfSlices() - 1;
        const wanted = Math.min(Math.max(0, Math.trunc(renderOptions.imageIndex)), last);
        await coreUtilities.jumpToSlice(element as HTMLDivElement, { imageIndex: wanted });
      }
      viewport.render();
      tools = attachVolumeTools(
        renderingEngineId,
        viewportId,
        acquired.id,
        renderOptions.orientation,
      );
      segmentations = trackSegmentations({
        viewportId,
        imageIds: stack.imageIds,
        volumeId: acquired.id,
      });
      const blockMenu = (event: Event): void => {
        event.preventDefault();
      };
      element.addEventListener('contextmenu', blockMenu);
      stopContextMenu = (): void => {
        element.removeEventListener('contextmenu', blockMenu);
      };

      const readWindow = (): WindowLevel => {
        const range = viewport.getProperties()?.voiRange;
        return range === undefined
          ? startWindow
          : {
              center: (range.upper + range.lower) / 2,
              width: Math.max(range.upper - range.lower, 1),
            };
      };
      const getView = (): ViewSnapshot => ({
        window: readWindow(),
        defaultWindow: startWindow,
        invert: viewport.getProperties()?.invert ?? false,
        zoom: viewport.getZoom(),
      });
      const enabledViewportId = viewportId;
      const heldVolumeId = acquired.id;
      let planeDestroyed = false;
      const viewListeners = new Set<(view: ViewSnapshot) => void>();
      const notPixels = (): Promise<never> =>
        Promise.reject(
          new Error('Pixels are read from the stack of slices, not from a reformatted plane.'),
        );
      return {
        imageCount: viewport.getNumberOfSlices(),
        getImageIndex: () => viewport.getSliceIndex(),
        async setImageIndex(index): Promise<void> {
          await coreUtilities.jumpToSlice(element as HTMLDivElement, { imageIndex: index });
        },
        onImageChange(listener): () => void {
          const handler = (event: Event): void => {
            listener((event as CustomEvent<{ imageIndex: number }>).detail.imageIndex);
          };
          element.addEventListener(Enums.Events.VOLUME_NEW_IMAGE, handler);
          return (): void => {
            element.removeEventListener(Enums.Events.VOLUME_NEW_IMAGE, handler);
          };
        },
        getView,
        setWindow(window): void {
          applyWindow(window);
          viewport.render();
        },
        setPrimaryTool(tool): void {
          tools?.setPrimary(tool);
        },
        setInvert(invert): void {
          viewport.setProperties({ invert });
          viewport.render();
          for (const listener of viewListeners) listener(getView());
        },
        setZoom(zoom): void {
          viewport.setZoom(zoom);
          viewport.render();
        },
        resetView(): void {
          applyWindow(startWindow);
          viewport.setProperties({ invert: false });
          viewport.resetCamera({ resetPan: true, resetZoom: true });
          viewport.render();
        },
        onViewChange(listener): () => void {
          const handler = (): void => {
            // Making the camera fit a new size passes through views that are not the person's to see.
            if (resizing) return;
            listener(getView());
          };
          element.addEventListener(Enums.Events.VOI_MODIFIED, handler);
          element.addEventListener(Enums.Events.CAMERA_MODIFIED, handler);
          viewListeners.add(listener);
          return (): void => {
            element.removeEventListener(Enums.Events.VOI_MODIFIED, handler);
            element.removeEventListener(Enums.Events.CAMERA_MODIFIED, handler);
            viewListeners.delete(listener);
          };
        },
        sampleHu: notPixels,
        readSlice: notPixels,
        // Shapes are drawn on stacks of slices; a plane ignores them. A SEG is drawn on both.
        addMeasurement: () => undefined,
        updateMeasurement: () => undefined,
        removeMeasurement: () => undefined,
        selectMeasurement: () => undefined,
        onMeasurementChange: () => (): void => undefined,
        drawSegmentation: (handle, display) => segmentations?.draw(handle, display) ?? false,
        hideSegmentation: (handle) => {
          segmentations?.hide(handle);
        },
        destroy(): void {
          if (planeDestroyed) return;
          planeDestroyed = true;
          stopContextMenu?.();
          segmentations?.destroy();
          tools?.detach();
          renderingEngine.disableElement(enabledViewportId);
          releaseVolume(heldVolumeId);
          releaseImages(stack.imageIds);
        },
      };
    } catch (error) {
      // A plane that failed to come up must not keep what it claimed.
      stopAll();
      throw error;
    }
  }

  async function drawThumbnail(
    stack: SeriesStack,
    imageIndex: number,
    size: number,
  ): Promise<string> {
    assertNotDestroyed();
    const instance = stack.instances[imageIndex];
    if (instance === undefined) {
      throw new RangeError(`No image at index ${imageIndex.toString()}.`);
    }
    // Claimed like a stack's images: the same slice may be on screen, and then it stays cached.
    claimImages([instance.imageId]);
    try {
      await registerInstance(instance);
      assertNotDestroyed();
      const canvas = document.createElement('canvas');
      canvas.height = size;
      await coreUtilities.loadImageToCanvas({
        canvas,
        imageId: instance.imageId,
        useCPURendering: true,
        imageAspect: true,
      });
      assertNotDestroyed();
      return fitOnSquare(canvas, size);
    } finally {
      releaseImages([instance.imageId]);
    }
  }

  return {
    renderThumbnail(stack, imageIndex, size): Promise<string> {
      const drawn = drawThumbnail(stack, imageIndex, size);
      pending.add(drawn);
      const done = (): void => {
        pending.delete(drawn);
      };
      drawn.then(done, done);
      return drawn;
    },
    resize(): void {
      if (destroyed) return;
      resizing = true;
      try {
        resizeViewports(renderingEngine);
      } finally {
        resizing = false;
      }
    },
    isFrameLoaded,
    onFrameCache(listener): () => void {
      if (destroyed) return () => undefined;
      const stop = watchFrameCache(listener);
      frameWatchers.add(stop);
      return () => {
        frameWatchers.delete(stop);
        stop();
      };
    },
    renderStack(element, stack, renderOptions = {}): Promise<StackPort> {
      const render = setUpStack(element, stack, renderOptions);
      pending.add(render);
      const done = (): void => {
        pending.delete(render);
      };
      render.then(done, done);
      return render;
    },
    renderVolume(element, stack, renderOptions): Promise<StackPort> {
      const render = setUpVolume(element, stack, renderOptions);
      pending.add(render);
      const done = (): void => {
        pending.delete(render);
      };
      render.then(done, done);
      return render;
    },
    readSegmentationHeader,
    async loadSegmentation(stack, bytes, header): Promise<SegmentationHandle> {
      // A SEG can be loaded before its series was ever shown, and the labelmap images are made from
      // what Cornerstone knows about the images they sit on. Tell it, for the images no stack has,
      // and hold the images until the SEG is gone.
      await ensureRegistered(stack.instances);
      claimImages(stack.imageIds);
      try {
        return await parseSegmentation(stack.imageIds, stack.instances, bytes, header, () => {
          releaseImages(stack.imageIds);
        });
      } catch (error) {
        releaseImages(stack.imageIds);
        throw error;
      }
    },
    readReportReferences,
    async readReport(bytes, instances): Promise<SrRead> {
      // The reader turns pixel positions into millimetres with what Cornerstone knows about each
      // image, and a report can name series no stack shows. Tell it, for the images nobody has,
      // and hold the images only while the report is read.
      await ensureRegistered(instances);
      const imageIds = instances.map((instance) => instance.imageId);
      claimImages(imageIds);
      try {
        return readStructuredReport(
          bytes,
          new Map(
            instances.map((instance) => [
              sliceKey(instance.sopInstanceUID, instance.frameNumber),
              instance.imageId,
            ]),
          ),
        );
      } finally {
        releaseImages(imageIds);
      }
    },
    async writeReport(input): Promise<ArrayBuffer> {
      // The writer turns patient millimetres into pixels with what Cornerstone knows about each
      // image, and the measurements may be on series no stack shows. Tell it, for the images
      // nobody has, and hold the images only while the report is written.
      await ensureRegistered(input.instances);
      const imageIds = input.instances.map((instance) => instance.imageId);
      claimImages(imageIds);
      try {
        return writeStructuredReport(input);
      } finally {
        releaseImages(imageIds);
      }
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      for (const stop of frameWatchers) stop();
      frameWatchers.clear();
      signalDestroyed();
      Promise.allSettled([...pending]).then(
        () => {
          unregisterFrameRequests?.();
          renderingEngine.destroy();
          releaseRuntime();
        },
        () => undefined,
      );
    },
  };
}
