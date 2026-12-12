# ADR 0016: Series progress counts the frames in the image cache

Status: accepted. Builds on [ADR 0004](0004-viewer-state-and-ordering.md) (what the viewer keeps is plain data) and [ADR 0005](0005-engine-runtime-lifecycle.md) (what the engine acquires, it gives back).

## Context

A host and the shell's series browser could say that a thumbnail was being drawn, but not how much of a series was loaded: "24 of 96 frames". The numbers exist only inside Cornerstone, which loads frames for a stack (the one on screen and its neighbours, up to the prefetch radius), for the planes of a volume, and for a measurement that reads its pixels.

## Decision

- **A frame is loaded when its image is in Cornerstone's image cache.** The engine reports each frame that enters or leaves the cache (`IMAGE_CACHE_IMAGE_ADDED` and `IMAGE_CACHE_IMAGE_REMOVED`), whoever asked for it. A volume's frames come through the same cache, so a plane counts too. The port has two new methods for this: `isFrameLoaded(imageId)` and `onFrameCache(listener)`. Only `engine/frames.ts` touches Cornerstone for it, and `engine/cache-event.ts` (which imports none) reads the event details.
- **The count lives in the core, as plain data.** `series-progress.ts` keeps, for each series that was shown, the set of its frame ids and the set that is loaded. It listens to the engine once, starts a series when a stack of it is drawn (before the first frame is asked for, so the count goes up from zero), and forgets everything when the study changes. It adds up the stacks of a series, once for each frame.
- **It is not part of `ViewerStateV1`.** It is a reading, like `viewer.thumbnails`, not something a host asks for. `viewer.progress.get(uid)` reads it, and `series:progress` says when it changed, at most once per turn of the event loop for a series, and not at all when a change undoes itself. A series is counted from the moment its stack is asked for, but said only once the stack is drawn (`track(..., { hold: true })`, then `keep()` or `undo()`), so a render that fails leaves nothing in the events.
- **The numbers are what is true, not what is planned.** `loaded` goes down when frames leave the cache (a series that is no longer on screen is given back), and a series shown with a radius smaller than itself stays below `total`. A thumbnail's picture is not counted, because it is not kept. What a host shows (a bar, "loaded of total") is its own choice.
- **Two things in Cornerstone's events are checked against the cache.** `engine/volume.ts` sends `IMAGE_CACHE_IMAGE_ADDED` for every image of a volume it lets go of, to wake the listeners Cornerstone left on them, including frames that never loaded. An addition therefore counts only for an image `cache.isLoaded` says is loaded. A volume also leaves the cache without an event for each of its images, so when `VOLUME_CACHE_VOLUME_REMOVED` comes, the volume's images are asked about again just after it has gone.
- **A stack that could not be drawn is not counted.** A series is tracked before its first frame is asked for, and that is taken back if the render fails or the element went away meanwhile (only what the call added: a series already shown keeps its count). If the series had been announced, it is announced once more with a `total` of 0, and `viewer.progress.get` is `undefined` again.
- **The engine gives the listener back.** Each `onFrameCache` listener is removed when the caller unsubscribes and when the engine is destroyed.

## Evidence

Unit tests cover the counter (already loaded frames, a burst, a frame that comes and goes, two stacks of one series, taking a call back, clear, dispose), the viewer's wiring with a fake port (including a render that fails), the event details, and `frames.ts` against a stub of Cornerstone's cache and event target. The matrix scenario `frame progress` runs the real engine on the phantom: the count reaches the 64 frames the mock server was asked for, never goes down while the series loads, and goes to zero when another series takes the viewport, as slices or as a plane, also when the plane is given back before it has loaded. Breaking the engine's report makes the scenario fail.

## Consequences

- A page with two viewers shares one image cache, so a frame the other viewer loaded counts for a series both show.
- Counting frames still being fetched (not yet in the cache) or frames that failed is not done. Add it to the port if a host needs it.
