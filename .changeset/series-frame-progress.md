---
'@01x/dicom-viewer-core': minor
---

`viewer.progress.get(seriesInstanceUID)` says how many frames of a series that was shown are loaded (`{ seriesInstanceUID, loaded, total }`), and the new event `series:progress` says when that changes, at most once per turn. It counts the frames in the image cache, so a series shown with a prefetch radius smaller than itself stays below `total` until it is scrolled through. `RenderingPort` has two new methods, `isFrameLoaded` and `onFrameCache`, for an engine other than the built-in one.
