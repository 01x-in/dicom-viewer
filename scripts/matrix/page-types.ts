// What the example pages expose to the matrix on `window`, as the scenarios use it. One declaration,
// because every script that touches `window.__dvViewer` must agree on its type.

export interface ViewerHandle {
  config: {
    get(): { measurements: { downloadFormats: string[]; copyText: boolean } };
  };
  getState(): {
    studyInstanceUID?: string;
    viewports: {
      id: string;
      seriesInstanceUID?: string;
      stackIndex?: number;
      orientation?: string;
      imageIndex?: number;
      window?: { center: number; width: number };
      invert?: boolean;
      zoom?: number;
    }[];
  };
  loadStudy(studyInstanceUID: string): Promise<{ series: { seriesInstanceUID: string }[] }>;
  navigateTo(target: {
    seriesInstanceUID: string;
    sopInstanceUID: string;
    frameNumber?: number;
    segmentations?: { seriesInstanceUID: string; visible: boolean; highlightSegments?: number[] }[];
  }): Promise<{
    imageIndex: number;
    stackIndex: number;
    sopInstanceUID: string;
    frameNumber: number;
    failedSegmentations?: { seriesInstanceUID: string; error: { message: string } }[];
  }>;
  viewports: {
    attach(viewportId: string, element: HTMLElement): void;
    detach(viewportId: string): void;
    get(viewportId: string):
      | {
          setImageIndex(index: number): Promise<void>;
          getImageIndex(): number | undefined;
          readonly imageCount: number;
          readonly mpr: { requested: string; mode: string; reason?: string } | undefined;
          setWindow(center: number, width: number): Promise<void>;
          setZoom(zoom: number): Promise<void>;
        }
      | undefined;
    readonly active: string;
    setActive(viewportId: string): void;
  };
  setLayout(layout: string): Promise<void>;
  thumbnails: {
    get(seriesInstanceUID: string, options?: { size?: number }): Promise<string | undefined>;
  };
  progress: {
    get(
      seriesInstanceUID: string,
    ): { seriesInstanceUID: string; loaded: number; total: number } | undefined;
  };
  tools: { setActive(tool: string): Promise<void>; getActive(): string };
  setViewportSeries(
    viewportId: string,
    seriesInstanceUID: string,
    options?: { orientation?: string; imageIndex?: number },
  ): Promise<void>;
  measurements: {
    add(measurement: object): Promise<MeasurementSummary>;
    list(): MeasurementSummary[];
    getSelected(): string | undefined;
    get(id: string): MeasurementSummary | undefined;
    clear(): Promise<number>;
    remove(id: string): Promise<boolean>;
    exportJson(): { format: string; measurements: (MeasurementSummary & { values: Values })[] };
    importJson(input: string): Promise<{ added: number; replaced: number }>;
    loadSr(seriesInstanceUID: string): Promise<{
      added: number;
      replaced: number;
      skipped: { reason: string; count: number }[];
    }>;
    /** What `exportPdf` made, as its type and its bytes read as Latin-1 (every byte one character). */
    exportPdf(): Promise<Blob>;
    exportText(): Promise<string>;
    exportSr(options?: { seriesDescription?: string; seriesNumber?: number }): Promise<Blob>;
    jumpTo(id: string): Promise<void>;
    /** The slice of each measurement in its stack, counting from 1. */
    slices(): Promise<ReadonlyMap<string, number>>;
  };
  segmentations: {
    load(seriesInstanceUID: string): Promise<SegmentationSummary>;
    unload(seriesInstanceUID: string): Promise<boolean>;
    list(): SegmentationSummary[];
    get(seriesInstanceUID: string): SegmentationSummary | undefined;
    setVisible(seriesInstanceUID: string, visible: boolean): Promise<void>;
    setSegmentVisible(seriesInstanceUID: string, segment: number, visible: boolean): Promise<void>;
    setSegmentColor(
      seriesInstanceUID: string,
      segment: number,
      color: number[] | string,
    ): Promise<void>;
    setSegmentOpacity(seriesInstanceUID: string, segment: number, opacity: number): Promise<void>;
    setOpacity(seriesInstanceUID: string, opacity: number): Promise<void>;
    highlight(
      seriesInstanceUID: string,
      segments: number[] | undefined,
      options?: { mode?: string },
    ): Promise<void>;
    jumpToSegment(
      seriesInstanceUID: string,
      segment: number,
      options?: { strategy?: string; viewportId?: string },
    ): Promise<{
      imageIndex: number;
      sopInstanceUID: string;
      frameNumber: number;
      viewportId: string;
    }>;
  };
  on(
    event: 'series:progress',
    handler: (change: { seriesInstanceUID: string; loaded: number; total: number }) => void,
  ): () => void;
  on(event: string, handler: (payload: { origin?: string }) => void): () => void;
}

export interface SegmentationSummary {
  seriesInstanceUID: string;
  referencedSeriesInstanceUID: string;
  label: string;
  visible: boolean;
  opacity: number;
  referencedStackIndex: number;
  segments: {
    number: number;
    label: string;
    color: number[];
    opacity: number;
    visible: boolean;
    voxelCount: number;
    imageCount: number;
    centroid?: number[];
  }[];
  highlight?: { mode: string; segments: number[] };
  warnings: { code: string; message: string }[];
}

export type Values = Record<string, number | undefined>;

export interface MeasurementSummary {
  id: string;
  type: string;
  label?: string;
  reference: {
    sopInstanceUID: string;
    seriesInstanceUID: string;
    frameNumber?: number;
    frameOfReferenceUID?: string;
  };
  points: number[][];
  stats?: { pixelCount: number; meanHu: number; stdDevHu: number; minHu: number; maxHu: number };
  hu?: number;
}

declare global {
  interface Window {
    __dvViewer?: ViewerHandle;
    __dvDiagnostics?: () =>
      | { annotations: number; segmentations: number; cacheBytes: number; imagesInUse: number }
      | undefined;
  }
}
