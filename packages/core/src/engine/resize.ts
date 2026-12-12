import type { RenderingEngine, Types } from '@cornerstonejs/core';

type Point3 = Types.Point3;

/** Smaller than this, along the viewing direction, is the same place. */
const SAME_DEPTH = 1e-6;

/** How many pixels of canvas one unit of the picture takes at a zoom of 1: how big the fit is. */
function fitScale(viewport: Types.IViewport, canvasHeight: number): number {
  const { parallelScale } = viewport.getCamera();
  if (parallelScale === undefined) return Number.NaN;
  return canvasHeight / (2 * viewport.getZoom() * parallelScale);
}

/** `value`, or 1 when it is not a size a pan can be scaled by. */
function scaleOrOne(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 1;
}

function along(from: Point3, to: Point3, direction: Point3): number {
  return (
    (from[0] - to[0]) * direction[0] +
    (from[1] - to[1]) * direction[1] +
    (from[2] - to[2]) * direction[2]
  );
}

function moved(point: Point3, direction: Point3, distance: number): Point3 {
  return [
    point[0] + direction[0] * distance,
    point[1] + direction[1] * distance,
    point[2] + direction[2] * distance,
  ];
}

interface Redraw {
  readonly viewport: Types.IViewport;
  /** The height its canvas is going to have, in device pixels: the canvas itself is changed later, when it is drawn. */
  readonly height: number;
  /** What the viewport showed, or `undefined` when it had no size to show anything in. */
  readonly before:
    | {
        readonly presentation: Types.ViewPresentation;
        readonly camera: Types.ICamera;
        readonly fit: number;
      }
    | undefined;
}

/** Puts the view back on a viewport that was fitted again for its new size. */
function restore(
  viewport: Types.IViewport,
  before: NonNullable<Redraw['before']>,
  height: number,
): void {
  const { presentation, camera } = before;
  // Fitting again took the picture's centre to the middle of the canvas. A pan is a distance on the
  // screen, and the picture is now a different size on it, so the same part of the picture stays
  // under the same part of the canvas only if the pan changes by as much as the picture did.
  const change = scaleOrOne(fitScale(viewport, height) / before.fit);
  const { pan } = presentation;
  viewport.setViewPresentation({
    ...presentation,
    ...(pan === undefined ? {} : { pan: [pan[0] * change, pan[1] * change] }),
  });
  // Fitting also put the camera at the middle of a volume, along the direction it looks in, which
  // is a different slice. A slice of a stack is not the camera's, so there nothing moves.
  const now = viewport.getCamera();
  const { focalPoint, position, viewPlaneNormal } = now;
  if (
    focalPoint === undefined ||
    position === undefined ||
    viewPlaneNormal === undefined ||
    camera.focalPoint === undefined
  ) {
    return;
  }
  const distance = along(camera.focalPoint, focalPoint, viewPlaneNormal);
  if (Math.abs(distance) > SAME_DEPTH) {
    viewport.setCamera({
      focalPoint: moved(focalPoint, viewPlaneNormal, distance),
      position: moved(position, viewPlaneNormal, distance),
    });
  }
}

/**
 * Redraws the viewports whose element is a different size from the picture drawn into them.
 *
 * Cornerstone's `resize` makes each canvas the size of its element, but then fits every camera
 * again (a view that keeps its camera keeps its old scale, so a picture that was fitted is cut off
 * when the box gets narrower, or left small when it gets wider). So the view is taken before, and
 * put back after:
 *
 * - A viewport that did not change size gets its camera back exactly.
 * - A viewport that did gets its view back as a presentation: zoom as a multiple of the fit, pan
 *   scaled with the picture, rotation, and flips, on the slice it was on. The fit is worked out
 *   again for the new box, so a picture that was fitted stays fitted. The window and inversion are
 *   not part of the camera and are never touched.
 * - A viewport that had no size when it was drawn (its tab was hidden) has no view worth keeping:
 *   the camera was fitted to nothing, so it is left at the fit for the new box.
 * - A viewport with no size now is left as it is.
 *
 * Nothing is done, not even a render, when every canvas is the size of its element. The caller
 * keeps what the viewport reports quiet: the cameras pass through views that are nobody's.
 */
export function resizeViewports(renderingEngine: RenderingEngine): void {
  const ratio = window.devicePixelRatio || 1;
  const kept: { readonly viewport: Types.IViewport; readonly camera: Types.ICamera }[] = [];
  const redrawn: Redraw[] = [];

  for (const viewport of renderingEngine.getViewports()) {
    const { canvas } = viewport;
    const width = Math.round(canvas.clientWidth * ratio);
    const height = Math.round(canvas.clientHeight * ratio);
    if (width === 0 || height === 0 || (width === canvas.width && height === canvas.height)) {
      kept.push({ viewport, camera: viewport.getCamera() });
      continue;
    }
    redrawn.push({
      viewport,
      height,
      before:
        canvas.width > 0 && canvas.height > 0
          ? {
              presentation: viewport.getViewPresentation(),
              camera: viewport.getCamera(),
              fit: fitScale(viewport, canvas.height),
            }
          : undefined,
    });
  }
  if (redrawn.length === 0) return;

  // Not immediate: the render below comes after the views are back, so nothing is drawn fitted.
  renderingEngine.resize(false, false);
  for (const { viewport, camera } of kept) viewport.setCamera(camera);
  for (const { viewport, height, before } of redrawn) {
    // Cornerstone does nothing but note the new size when a render is already waiting for the next
    // frame, and then the camera is still fitted to the old one. The fit follows the size it noted,
    // so fitting here, as it does when it does resize, is right either way.
    viewport.resetCamera({
      resetPan: true,
      resetZoom: true,
      resetToCenter: true,
      resetAspectRatio: true,
    });
    if (before !== undefined) restore(viewport, before, height);
  }
  renderingEngine.render();
}
