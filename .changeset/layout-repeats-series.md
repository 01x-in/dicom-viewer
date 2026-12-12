---
"@01x/dicom-viewer-core": minor
"@01x/dicom-viewer-elements": patch
---

Choosing a bigger layout from the toolbar (or the `layout.set` command) no longer leaves the new viewports empty: they show the active viewport's series. `viewer.setLayout(layout, { repeatSeries: true })` does the same from code (`repeatFrom` names the viewport to copy instead of the active one, as a toolbar bound to one viewport does, and the active one is used if it is not in the layout when the change runs); without the option, `setLayout` is unchanged.
