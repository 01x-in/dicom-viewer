---
"@01x/dicom-viewer-core": minor
"@01x/dicom-viewer-elements": patch
---

Choosing a bigger layout from the toolbar (or the `layout.set` command) no longer leaves the new viewports empty: they show the active viewport's series. `viewer.setLayout(layout, { repeatSeries: true })` does the same from code; without the option, `setLayout` is unchanged.
