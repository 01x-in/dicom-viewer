# @01x/dicom-viewer-react

## 1.5.0

### Patch Changes

- Updated dependencies [b5d600c]
- Updated dependencies [2599680]
- Updated dependencies [8e3ef57]
  - @01x/dicom-viewer-core@1.5.0
  - @01x/dicom-viewer-elements@1.5.0

## 1.4.0

### Patch Changes

- Updated dependencies [7b99d42]
  - @01x/dicom-viewer-elements@1.4.0
  - @01x/dicom-viewer-core@1.4.0

## 1.3.1

### Patch Changes

- Updated dependencies [0cc3915]
  - @01x/dicom-viewer-core@1.3.1
  - @01x/dicom-viewer-elements@1.3.1

## 1.3.0

### Patch Changes

- Updated dependencies [883bf6a]
- Updated dependencies [b1da859]
- Updated dependencies [86a2b59]
  - @01x/dicom-viewer-core@1.3.0
  - @01x/dicom-viewer-elements@1.3.0

## 1.2.0

### Patch Changes

- e38b2cf: Document the `messages` property in the API reference: the full key list, placeholders, an example, and what is not translated.
- Updated dependencies [e38b2cf]
- Updated dependencies [15cca81]
  - @01x/dicom-viewer-core@1.2.0
  - @01x/dicom-viewer-elements@1.2.0

## 1.1.0

### Minor Changes

- 9dd70c7: Add typed host messages for the styled viewer. React and Vue accept `messages`, and the web components accept the same property. Omitted messages keep their English defaults. Changing the messages updates the toolbar, panels, status text, and accessible labels without replacing the viewer or clearing measurements.
  
  Expose `ViewerMessages`, `DEFAULT_VIEWER_MESSAGES`, `resolveViewerMessages`, and `formatViewerMessage` from the core. Segmentation warnings include named parameters so translated warnings retain dimensions, distances, counts, and segment labels. The shell shows a generic translated load error and leaves the original error in its event for the host to handle safely.

### Patch Changes

- Updated dependencies [9dd70c7]
  - @01x/dicom-viewer-core@1.1.0
  - @01x/dicom-viewer-elements@1.1.0

## 1.0.2

### Patch Changes

- Updated dependencies [ebdf4b6]
  - @01x/dicom-viewer-core@1.0.2
  - @01x/dicom-viewer-elements@1.0.2

## 1.0.1

### Patch Changes

- e8d8406: The packages are published under the `@01x` npm organization: `@01x/dicom-viewer-core`, `-elements`, `-react`, and `-vue`. The code is the same as the `@tushar-im/dicom-viewer-*` 1.0.0 packages, which are no longer published.
- Updated dependencies [e8d8406]
  - @01x/dicom-viewer-core@1.0.1
  - @01x/dicom-viewer-elements@1.0.1

## 1.0.0

### Major Changes

- d21c400: First stable release. Layouts, series drag and drop, hanging protocols, reformatted planes with crosshairs, DICOM SEG overlays, measurements, the config layer, and the styled shell, for React, Next.js, Vue, Nuxt, and plain HTML. From here the public API follows semver: anything under `viewer.unsafe` is outside it.

### Patch Changes

- Updated dependencies [d21c400]
  - @01x/dicom-viewer-core@1.0.0
  - @01x/dicom-viewer-elements@1.0.0
