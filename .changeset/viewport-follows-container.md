---
'@01x/dicom-viewer-core': patch
'@01x/dicom-viewer-elements': patch
---

A viewport now follows the size of its element. Before, the canvas kept the size it was drawn at, so when its box changed (a side panel collapsed, the window resized, full screen, a splitter dragged, or a tab that was `display: none` shown again) the browser stretched the old picture into the new box and a round head turned oval. Nothing redrew it, and a `resize` event on the window did nothing.

Each attached viewport element is now watched with a `ResizeObserver`, and the engine redraws the viewports whose box changed, once per animation frame however many sizes arrive. A box with no width or height is skipped, and the viewport is redrawn when it gets a size, including one that was first drawn while hidden. The slice, window, invert, zoom (as a multiple of the fit, so a picture that was fitted stays fitted), rotation, and flips stay as they were, and so does the slice of a reformatted plane. A pan is kept as the same part of the picture under the same part of the viewport, so it scales with the picture. Nothing is reported as a view change, because none is. This works for `<dv-viewer>`, the React and Vue components, and any element you give to `viewer.viewports.attach`. The watching ends on `detach`, on `viewer.destroy()`, and when the element is removed.

A host that detached and attached the viewports to redraw them at the new size can remove that. If the redraw itself fails, the viewer emits `error` with the context `attach`.
