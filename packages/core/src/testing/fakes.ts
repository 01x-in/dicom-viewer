import { DataSourceError } from '../data/errors';
import type {
  DataSource,
  LoadedSeriesData,
  SeriesInstance,
  SeriesStack,
  StudyData,
} from '../data/types';
import type {
  EngineMeasurement,
  MeasurementChange,
  PixelSlice,
  RenderingPort,
  RenderStackOptions,
  RenderVolumeOptions,
  SegmentationHandle,
  StackPort,
  ViewSnapshot,
} from '../rendering-port';
import { VolumeUnsupportedError } from '../rendering-port';
import type { MprOrientation } from '../mpr';
import type { SrRead, SrShape } from '../measurements/sr';
import type { SrWriteInput } from '../measurements/sr-write';
import type { SegmentationDisplay } from '../segmentations/display';
import type { SegmentationHeader } from '../segmentations/header';
import type { SegmentIndexEntry, SegmentIndexResult } from '../segmentations/segment-index';
import type { PrimaryTool } from '../tools';
import type { FrameCacheChange } from '../series-progress';

export const STUDY = '1.2.3';
export const CT = '1.2.3.1';
export const CT_TWO_STACKS = '1.2.3.2';
/** A SEG of the CT with two segments, `Body` (1) and `Lesion` (2). */
export const SEG = '1.2.3.9';
/** A second SEG of the CT, with three segments. */
export const SEG_SECOND = '1.2.3.10';
/** A SEG of the CT whose segments 1 and 2 share pixels, so it has two layers. */
export const SEG_OVERLAP = '1.2.3.11';
/** A SEG of the CT that is in another frame of reference. */
export const SEG_OFF = '1.2.3.12';
/** A SEG of the second stack of `CT_TWO_STACKS`, which has three images. */
export const SEG_ON_SECOND_STACK = '1.2.3.13';
/** A TID 1500 measurement report on the CT, with a length on its first image and a probe on its fourth. */
export const SR = '1.2.3.20';
/** An SR the engine refuses, as it does one that is not a TID 1500 measurement report. */
export const SR_NOT_A_REPORT = '1.2.3.21';
/** A binary SEG of frames 2 to 4 of `MULTIFRAME`: its frames name one instance, and a frame of it each. */
export const SEG_ON_MULTIFRAME = '1.2.3.15';
/** A fractional SEG of the same frames, which the viewer does not read itself. */
export const SEG_FRACTIONAL_ON_MULTIFRAME = '1.2.3.16';
/** A SEG whose bytes cannot be read. */
export const SEG_UNREADABLE = '1.2.3.14';
/** A study whose only series is the SEG: nothing in it can be shown. */
export const ONLY_SEG_STUDY = '1.2.5';
/** A series that is not a SEG or an SR but has no image with rows and columns, so nothing can be shown. */
export const NO_PIXELS = '1.2.3.8';
/** A CT that is one instance of 5 frames, as an Enhanced CT is. Its frames are 2.5 mm apart. */
export const MULTIFRAME = '1.2.3.30';
export const MULTIFRAME_FRAMES = 5;
/** The one instance of `MULTIFRAME`. */
export const MULTIFRAME_SOP = '1.2.3.30.0.0';
/** A loop of 8 frames with no position, that says it plays at 25 frames a second (a frame time of 40 ms). */
export const LOOP = '1.2.3.31';
export const LOOP_FRAMES = 8;
/** The frame of reference every fake instance is in. */
export const FRAME_OF_REFERENCE = '1.2.3.77';

/** The window every fake stack starts with, as if the images had asked for it. */
export const FAKE_DEFAULT_WINDOW = { center: 40, width: 400 } as const;

function instances(series: string, stack: number, count: number): SeriesInstance[] {
  return Array.from({ length: count }, (_, index): SeriesInstance => {
    const metadata = {
      '00280010': { vr: 'US', Value: [256] },
      '00280011': { vr: 'US', Value: [512] },
      '00100010': { vr: 'PN', Value: [{ Alphabetic: 'DOE^JANE^^^' }] },
      '00100020': { vr: 'LO', Value: ['ID-7'] },
      // Axial slices 2.5 mm apart, 1 mm pixels, and the first pixel's centre at x = y = 0.
      '00200032': { vr: 'DS', Value: [0, 0, index * 2.5] },
      '00200037': { vr: 'DS', Value: [1, 0, 0, 0, 1, 0] },
      '00280030': { vr: 'DS', Value: [1, 1] },
      '00200052': { vr: 'UI', Value: [FRAME_OF_REFERENCE] },
    };
    return {
      sopInstanceUID: `${series}.${stack.toString()}.${index.toString()}`,
      frameNumber: 1,
      frameCount: 1,
      instanceNumber: index + 1,
      imageId: `fake:${series}/${stack.toString()}/${index.toString()}`,
      metadata,
      instanceMetadata: metadata,
    };
  });
}

/** The frames of one instance: the same SOP instance, a frame number and an image id each. */
function frames(
  series: string,
  count: number,
  loop = false,
): { whole: SeriesInstance; slices: SeriesInstance[] } {
  const instanceMetadata = {
    '00280010': { vr: 'US', Value: [256] },
    '00280011': { vr: 'US', Value: [512] },
    '00280008': { vr: 'IS', Value: [count] },
    // A loop has no frame of reference or position, and says how long each frame lasts.
    ...(loop
      ? { '00181063': { vr: 'DS', Value: [40] } }
      : { '00200052': { vr: 'UI', Value: [FRAME_OF_REFERENCE] } }),
  };
  const slices = Array.from(
    { length: count },
    (_, index): SeriesInstance => ({
      sopInstanceUID: `${series}.0.0`,
      frameNumber: index + 1,
      frameCount: count,
      instanceNumber: 1,
      imageId: `fake:${series}/0/${(index + 1).toString()}`,
      metadata: loop
        ? instanceMetadata
        : {
            ...instanceMetadata,
            '00200032': { vr: 'DS', Value: [0, 0, index * 2.5] },
            '00200037': { vr: 'DS', Value: [1, 0, 0, 0, 1, 0] },
            '00280030': { vr: 'DS', Value: [1, 1] },
          },
      instanceMetadata,
    }),
  );
  const [first] = slices;
  if (first === undefined) throw new Error('A series needs a frame.');
  return { whole: { ...first, metadata: instanceMetadata }, slices };
}

function stackFrom(members: SeriesInstance[], index: number): SeriesStack {
  return {
    index,
    instances: members,
    imageIds: members.map((member) => member.imageId),
    reconstructable: { ok: true, spacingMm: 2.5 },
  };
}

function loopStack(members: SeriesInstance[]): SeriesStack {
  return {
    index: 0,
    instances: members,
    imageIds: members.map((member) => member.imageId),
    reconstructable: { ok: false, reason: 'missing-geometry' },
  };
}

function stackOf(series: string, index: number, count: number): SeriesStack {
  const members = instances(series, index, count);
  return {
    index,
    instances: members,
    imageIds: members.map((member) => member.imageId),
    reconstructable: { ok: true, spacingMm: 1 },
  };
}

interface FakeSegmentSpec {
  readonly number: number;
  readonly label: string;
  readonly layer?: number;
}

function sopsOf(series: string, stack: number, count: number): string[] {
  return instances(series, stack, count).map((instance) => instance.sopInstanceUID);
}

/** The header the fake port reads for each fake SEG: what a real SEG of these images would say. */
function fakeHeader(
  uid: string,
  target: { series: string; stack: number; count: number },
  segments: readonly FakeSegmentSpec[],
  frameOfReference = FRAME_OF_REFERENCE,
): SegmentationHeader {
  const referenced = sopsOf(target.series, target.stack, target.count);
  return {
    sopInstanceUID: `${uid}.1`,
    seriesInstanceUID: uid,
    studyInstanceUID: STUDY,
    seriesDescription: uid === SEG ? 'SEG' : `SEG ${uid}`,
    frameOfReferenceUID: frameOfReference,
    rows: 256,
    columns: 512,
    segments: segments.map(({ number, label }) => ({ number, label })),
    referencedSeriesInstanceUID: target.series,
    referencedSopInstanceUIDs: referenced,
    frames: referenced.flatMap((sop, imageIndex) =>
      segments.map(({ number }) => ({
        segmentNumber: number,
        referencedSopInstanceUID: sop,
        position: [0, 0, imageIndex * 2.5] as const,
      })),
    ),
    orientation: [1, 0, 0, 0, 1, 0],
    pixelSpacing: [1, 1],
  };
}

/** A SEG of frames 2 to 4 of the one instance of `MULTIFRAME`. */
function multiFrameHeader(
  uid: string,
  segmentationType: 'BINARY' | 'FRACTIONAL',
  bitsAllocated: number,
): SegmentationHeader {
  return {
    ...fakeHeader(uid, ON_CT, [{ number: 1, label: 'Mass' }]),
    segmentationType,
    pixelData: { offset: 0, length: 1_000_000, bitsAllocated },
    referencedSeriesInstanceUID: MULTIFRAME,
    referencedSopInstanceUIDs: [MULTIFRAME_SOP],
    frames: [2, 3, 4].map((referencedFrameNumber) => ({
      segmentNumber: 1,
      referencedSopInstanceUID: MULTIFRAME_SOP,
      referencedFrameNumber,
    })),
  };
}

const ON_CT = { series: CT, stack: 0, count: 10 } as const;
const BODY_AND_LESION: readonly FakeSegmentSpec[] = [
  { number: 1, label: 'Body' },
  { number: 2, label: 'Lesion' },
];

export const FAKE_SEGMENTATION_HEADERS: ReadonlyMap<string, SegmentationHeader> = new Map([
  [SEG, fakeHeader(SEG, ON_CT, BODY_AND_LESION)],
  [
    SEG_SECOND,
    fakeHeader(SEG_SECOND, ON_CT, [
      { number: 1, label: 'Air' },
      { number: 2, label: 'Water' },
      { number: 3, label: 'Fat' },
    ]),
  ],
  [
    SEG_OVERLAP,
    fakeHeader(SEG_OVERLAP, ON_CT, [
      { number: 1, label: 'Slab', layer: 0 },
      { number: 2, label: 'Disc', layer: 1 },
    ]),
  ],
  [SEG_OFF, fakeHeader(SEG_OFF, ON_CT, BODY_AND_LESION, '1.2.3.78')],
  [SEG_ON_MULTIFRAME, multiFrameHeader(SEG_ON_MULTIFRAME, 'BINARY', 1)],
  [SEG_FRACTIONAL_ON_MULTIFRAME, multiFrameHeader(SEG_FRACTIONAL_ON_MULTIFRAME, 'FRACTIONAL', 8)],
  [
    SEG_ON_SECOND_STACK,
    fakeHeader(SEG_ON_SECOND_STACK, { series: CT_TWO_STACKS, stack: 1, count: 3 }, [
      { number: 1, label: 'Small' },
    ]),
  ],
]);

/**
 * Where the fake handle says each segment is: segment n has 10n, 30n, and 20n pixels on three
 * images in a row, so the second of them is the largest and the middle of the three is its centre.
 * The images are 3 to 5 of the CT, or 0 to 2 of a stack that has three.
 */
export function fakeIndexOf(header: SegmentationHeader): SegmentIndexResult {
  const named = header.frames.flatMap((frame) =>
    frame.referencedFrameNumber === undefined ? [] : [frame.referencedFrameNumber - 1],
  );
  // The frames of one instance are the images, so the first of them is the first the SEG names.
  const first =
    named.length > 0 ? Math.min(...named) : header.referencedSopInstanceUIDs.length === 3 ? 0 : 3;
  const segments: SegmentIndexEntry[] = header.segments.map((segment) => {
    const counts = [10 * segment.number, 30 * segment.number, 20 * segment.number];
    const voxelCount = counts.reduce((sum, count) => sum + count, 0);
    return {
      number: segment.number,
      layer: header.seriesInstanceUID === SEG_OVERLAP ? segment.number - 1 : 0,
      voxelCount,
      imageIndices: [first, first + 1, first + 2],
      imageVoxelCounts: counts,
      sumRow: voxelCount * 100,
      sumColumn: voxelCount * 200,
      sumImageIndex: counts.reduce((sum, count, at) => sum + count * (first + at), 0),
    };
  });
  return {
    segments,
    overlaps: header.seriesInstanceUID === SEG_OVERLAP ? [{ a: 1, b: 2, voxelCount: 5 }] : [],
  };
}

export interface FakeSegmentationHandle extends SegmentationHandle {
  readonly id: string;
  readonly header: SegmentationHeader;
  disposed: boolean;
}

export interface FakeSource extends DataSource {
  /** Serves a report as a series of the study, as a server that was given it would. */
  addReport(seriesInstanceUID: string, bytes: ArrayBuffer): void;
  readonly calls: string[];
  /** Makes the next getSeries or getStudy fail with this status. */
  failNext(status: number): void;
}

/** A study with a 10-slice CT, a CT that splits into stacks of 6 and 3, and a one-instance SEG. */
export function fakeSource(): FakeSource {
  const calls: string[] = [];
  let failure: number | undefined;
  function maybeFail(): void {
    if (failure === undefined) return;
    const status = failure;
    failure = undefined;
    throw new DataSourceError(`HTTP ${status.toString()}`, status);
  }
  const reports = new Map<string, ArrayBuffer>();
  const multiFrame = frames(MULTIFRAME, MULTIFRAME_FRAMES);
  const loop = frames(LOOP, LOOP_FRAMES, true);
  const series: Record<string, LoadedSeriesData> = {
    [NO_PIXELS]: {
      studyInstanceUID: STUDY,
      seriesInstanceUID: NO_PIXELS,
      modality: 'OT',
      description: 'Other',
      instances: instances(NO_PIXELS, 0, 2),
      stacks: [],
    },
    [CT]: {
      studyInstanceUID: STUDY,
      seriesInstanceUID: CT,
      modality: 'CT',
      description: 'CT',
      instances: instances(CT, 0, 10),
      stacks: [stackOf(CT, 0, 10)],
    },
    [CT_TWO_STACKS]: {
      studyInstanceUID: STUDY,
      seriesInstanceUID: CT_TWO_STACKS,
      modality: 'CT',
      description: 'CT in two stacks',
      instances: [...instances(CT_TWO_STACKS, 0, 6), ...instances(CT_TWO_STACKS, 1, 3)],
      stacks: [stackOf(CT_TWO_STACKS, 0, 6), stackOf(CT_TWO_STACKS, 1, 3)],
    },
    ...Object.fromEntries(
      [SR, SR_NOT_A_REPORT].map((uid) => [
        uid,
        {
          studyInstanceUID: STUDY,
          seriesInstanceUID: uid,
          modality: 'SR',
          description: `SR ${uid}`,
          instances: instances(uid, 0, 1),
          stacks: [],
        } satisfies LoadedSeriesData,
      ]),
    ),
    ...Object.fromEntries(
      [
        SEG,
        SEG_SECOND,
        SEG_OVERLAP,
        SEG_OFF,
        SEG_ON_SECOND_STACK,
        SEG_ON_MULTIFRAME,
        SEG_FRACTIONAL_ON_MULTIFRAME,
        SEG_UNREADABLE,
      ].map((uid) => [
        uid,
        {
          studyInstanceUID: STUDY,
          seriesInstanceUID: uid,
          modality: 'SEG',
          description: uid === SEG ? 'SEG' : `SEG ${uid}`,
          instances: instances(uid, 0, 1),
          stacks: [],
        } satisfies LoadedSeriesData,
      ]),
    ),
    // Last, so the studies the other tests look at keep their order.
    [MULTIFRAME]: {
      studyInstanceUID: STUDY,
      seriesInstanceUID: MULTIFRAME,
      modality: 'CT',
      description: 'CT of one instance of frames',
      instances: [multiFrame.whole],
      stacks: [stackFrom(multiFrame.slices, 0)],
    },
    [LOOP]: {
      studyInstanceUID: STUDY,
      seriesInstanceUID: LOOP,
      modality: 'US',
      description: 'A loop with no position',
      instances: [loop.whole],
      stacks: [loopStack(loop.slices)],
    },
  };
  return {
    calls,
    addReport(seriesInstanceUID, bytes): void {
      reports.set(seriesInstanceUID, bytes);
      series[seriesInstanceUID] = {
        studyInstanceUID: STUDY,
        seriesInstanceUID,
        modality: 'SR',
        description: `SR ${seriesInstanceUID}`,
        instances: instances(seriesInstanceUID, 0, 1),
        stacks: [],
      };
    },
    failNext(status): void {
      failure = status;
    },
    capabilities: { instanceRetrieve: 'seg-sr-only' },
    frameRequests: undefined,
    getStudy(studyInstanceUID): Promise<StudyData> {
      calls.push(`getStudy ${studyInstanceUID}`);
      return Promise.resolve().then(() => {
        maybeFail();
        if (
          studyInstanceUID !== STUDY &&
          studyInstanceUID !== '1.2.4' &&
          studyInstanceUID !== ONLY_SEG_STUDY
        ) {
          throw new DataSourceError('no such study', 404);
        }
        return {
          studyInstanceUID,
          series: Object.values(series)
            // The multi-frame series can be asked for by UID, but are not in the list, so the series
            // browser and the hanging protocols of other tests see the study they always saw.
            .filter(
              (item) => item.seriesInstanceUID !== MULTIFRAME && item.seriesInstanceUID !== LOOP,
            )
            .filter((item) => studyInstanceUID !== ONLY_SEG_STUDY || item.modality === 'SEG')
            .map((item) => ({
              seriesInstanceUID: item.seriesInstanceUID,
              modality: item.modality,
              description: item.description,
              seriesNumber: undefined,
              instanceCount: item.instances.length,
            })),
        };
      });
    },
    getSeries(studyInstanceUID, seriesInstanceUID): Promise<LoadedSeriesData> {
      calls.push(`getSeries ${studyInstanceUID} ${seriesInstanceUID}`);
      return Promise.resolve().then(() => {
        maybeFail();
        const found = series[seriesInstanceUID];
        if (found === undefined) throw new DataSourceError('no such series', 404);
        return found;
      });
    },
    getInstanceBytes(_study, seriesInstanceUID, _sop, modality): Promise<ArrayBuffer> {
      calls.push(`getInstanceBytes ${seriesInstanceUID} ${modality}`);
      const stored = reports.get(seriesInstanceUID);
      if (stored !== undefined) return Promise.resolve(stored);
      // The fake port reads the series back out of these bytes to know which SEG it is.
      return Promise.resolve(new TextEncoder().encode(seriesInstanceUID).buffer);
    },
  };
}

/** How many slices a plane has: along the stack for axial, along the columns or rows for the others. */
function planeCount(stack: SeriesStack, orientation: MprOrientation | undefined): number {
  const first = stack.instances[0]?.metadata;
  const rows = first?.['00280010']?.Value?.[0];
  const columns = first?.['00280011']?.Value?.[0];
  if (orientation === 'sagittal') return typeof columns === 'number' ? columns : 512;
  if (orientation === 'coronal') return typeof rows === 'number' ? rows : 256;
  return stack.imageIds.length;
}

export interface FakeStackPort extends StackPort {
  readonly element: HTMLElement;
  /** The plane of a volume view, or `undefined` for a stack of slices. */
  readonly orientation: MprOrientation | undefined;
  readonly stack: SeriesStack;
  destroyed: boolean;
  /** Every pixel sample this stack served, so a test can tell which stack answered. */
  readonly samples: { imageIndex: number; row: number; column: number }[];
  /** Simulates the image changing without the host asking, as the mouse wheel does. */
  emitImage(index: number): void;
  /** Simulates the view changing without the host asking, as dragging with the mouse does. */
  emitView(change: Partial<ViewSnapshot>): void;
  /** Every change the host asked for, in order, such as `window 40/400` or `zoom 2`. */
  readonly viewCalls: string[];
  /** What the viewer asked the engine for when it drew this stack. */
  readonly renderOptions: RenderStackOptions;
  /** The tool the left mouse button drives, as the host last set it. */
  primaryTool: PrimaryTool | undefined;
  /** The shapes the engine draws now, by id. */
  readonly measurements: Map<string, EngineMeasurement>;
  /** Every shape call the viewer made, such as `add m-1`, `update m-1`, `remove m-1`, or `select m-1`. */
  readonly measurementCalls: string[];
  /** Simulates the person drawing, moving, picking, or removing a shape. Drawing and moving change what is drawn. */
  emitMeasurement(change: MeasurementChange): void;
  /** The slices the viewer decoded for their pixels, by index. */
  readonly slicesRead: number[];
  /** The SEGs this stack draws now, with what is asked of each. */
  readonly segmentations: Map<FakeSegmentationHandle, SegmentationDisplay>;
  /** Every SEG call the viewer made, such as `draw seg-1` or `hide seg-1`. */
  readonly segmentationCalls: string[];
}

export interface FakePort extends RenderingPort {
  readonly stacks: FakeStackPort[];
  readonly log: string[];
  destroyed: boolean;
  /** Every `renderVolume` call, as `coronal <first image id>`. */
  readonly volumeCalls: string[];
  /** How many times the viewer asked the engine to redraw at the size of the viewports' elements. */
  resizeCalls: number;
  /** The image ids of every stack `renderStack` or `renderVolume` was asked to draw, in order. */
  readonly renderedStacks: (readonly string[])[];
  /** Puts a frame in the fake image cache, as the engine does when a frame has loaded, and says so to the listeners. */
  cacheFrame(imageId: string): void;
  /** Takes a frame out of the fake image cache, and says so to the listeners. */
  evictFrame(imageId: string): void;
  /** How many listeners the viewer has on the fake image cache now. */
  frameListeners(): number;
  /** Makes `renderVolume` throw `VolumeUnsupportedError`, as an engine without WebGL would. */
  volumeUnsupported: boolean;
  /** Holds every `renderStack` until `release()`, to test what happens while one is in flight. */
  hold(): { release(): void };
  /** Every SEG the viewer asked the engine to parse, and what it gave. */
  readonly segmentationLoads: { imageIds: readonly string[]; header: SegmentationHeader }[];
  /** The handles the engine gave out, in order. */
  readonly segmentationHandles: FakeSegmentationHandle[];
  /** What the engine says is in a SEG. By default `fakeIndexOf`. */
  segmentationIndexOf: (header: SegmentationHeader) => SegmentIndexResult;
  /** Makes every stack refuse to draw a SEG, as an engine rendering without WebGL does. */
  refuseSegmentations: boolean;
  /** Makes every stack throw when asked to draw a SEG. */
  throwOnSegmentationDraw: boolean;
  /** What a stack does when asked to draw the SEG with this handle id (`seg-1`, ...): `refuse` or `throw`. */
  segmentationDrawFaults: Map<string, 'refuse' | 'throw'>;
  /** Every report the viewer asked the engine to read: the report, and the instances it was read against. */
  readonly reportReads: { report: string; sopInstanceUIDs: readonly string[] }[];
  /** The series the engine says a report is on. By default the CT. */
  reportReferences: readonly string[];
  /** What the engine reads from a report. By default a length and a probe on the CT. */
  reportResult: SrRead;
  /** Makes the next `readReport` fail. */
  failNextReportRead(): void;
  /** Every report the viewer asked the engine to write, as it was asked. */
  readonly reportWrites: SrWriteInput[];
  /** Makes the next `writeReport` fail. */
  failNextReportWrite(): void;
  /** Makes the next `loadSegmentation` fail. */
  failNextSegmentationLoad(): void;
  /** Holds every `loadSegmentation` until `release()`. */
  holdSegmentationLoads(): { release(): void };
  /** Every thumbnail asked for, as `imageId@size`. */
  readonly thumbnailCalls: string[];
  /** Makes the next `renderStack` or `renderVolume` reject with this error. */
  failNextRender(error: Error): void;
  /** Makes the next `renderThumbnail` fail. */
  failNextThumbnail(): void;
  /** Holds every `renderThumbnail` until `release()`. Reports how many are in flight at most at once. */
  holdThumbnails(): { release(): void; readonly peak: () => number };
  /** What `readSlice` returns, by image id. By default every pixel is `imageIndex * 1000 + row * 10 + column`. */
  sliceOf: (imageId: string, imageIndex: number) => PixelSlice;
}

/** The text the fake port writes for a report, and reads back. */
interface FakeReport {
  readonly fakeReport: true;
  readonly shapes: readonly SrShape[];
}

function writtenBy(bytes: ArrayBuffer): FakeReport | undefined {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof parsed === 'object' && parsed !== null && 'fakeReport' in parsed) {
      return parsed as FakeReport;
    }
  } catch {
    // Not one the fake wrote: the text of a series id.
  }
  return undefined;
}

export function fakePort(): FakePort {
  const stacks: FakeStackPort[] = [];
  const log: string[] = [];
  const segmentationLoads: FakePort['segmentationLoads'] = [];
  const segmentationHandles: FakeSegmentationHandle[] = [];
  let segmentationFailure = false;
  let reportFailure = false;
  let reportWriteFailure = false;
  const reportWrites: SrWriteInput[] = [];
  const reportReads: FakePort['reportReads'] = [];
  let segmentationGate: Promise<void> | undefined;
  const volumeCalls: string[] = [];
  const thumbnailCalls: string[] = [];
  let renderFailure: Error | undefined;
  let thumbnailFailure = false;
  let thumbnailGate: Promise<void> | undefined;
  let thumbnailsInFlight = 0;
  let thumbnailPeak = 0;
  let gate: Promise<void> | undefined;
  const cachedFrames = new Set<string>();
  const renderedStacks: (readonly string[])[] = [];
  const frameListeners = new Set<(change: FrameCacheChange) => void>();

  const fakeFault = (handle: SegmentationHandle): 'refuse' | 'throw' | undefined => {
    const found = segmentationHandles.find((candidate) => candidate === handle);
    return found === undefined ? undefined : port.segmentationDrawFaults.get(found.id);
  };

  /** Throws the failure `failNextRender` set up, once. */
  function takeRenderFailure(): void {
    if (renderFailure === undefined) return;
    const failure = renderFailure;
    renderFailure = undefined;
    throw failure;
  }

  const renderFailurePending = (): boolean => renderFailure !== undefined;

  async function renderFake(
    element: HTMLElement,
    stack: SeriesStack,
    options: RenderStackOptions,
    orientation: MprOrientation | undefined,
  ): Promise<FakeStackPort> {
    renderedStacks.push(stack.imageIds);
    takeRenderFailure();
    log.push(`${orientation ?? 'render'} ${stack.imageIds[0] ?? '?'}`);
    await gate;
    const listeners = new Set<(index: number) => void>();
    const viewListeners = new Set<(view: ViewSnapshot) => void>();
    let view: ViewSnapshot = {
      window: FAKE_DEFAULT_WINDOW,
      defaultWindow: FAKE_DEFAULT_WINDOW,
      invert: false,
      zoom: 1,
    };
    const changeView = (change: Partial<ViewSnapshot>): void => {
      view = { ...view, ...change };
      for (const listener of [...viewListeners]) listener(view);
    };
    const count = planeCount(stack, orientation);
    const last = count - 1;
    let index =
      options.imageIndex === undefined
        ? Math.floor(count / 2)
        : Math.min(Math.max(0, options.imageIndex), last);
    const measurementListeners = new Set<(change: MeasurementChange) => void>();
    const fake: FakeStackPort = {
      element,
      stack,
      destroyed: false,
      measurements: new Map(),
      measurementCalls: [],
      slicesRead: [],
      segmentations: new Map(),
      segmentationCalls: [],
      emitMeasurement(change): void {
        if (change.kind === 'completed' || change.kind === 'modified') {
          fake.measurements.set(change.measurement.id, change.measurement);
        } else if (change.kind === 'removed') {
          fake.measurements.delete(change.id);
        }
        for (const listener of [...measurementListeners]) listener(change);
      },
      samples: [],
      viewCalls: [],
      renderOptions: options,
      primaryTool: undefined,
      imageCount: count,
      orientation,
      getImageIndex: () => index,
      setImageIndex(next): Promise<void> {
        index = next;
        for (const listener of [...listeners]) listener(next);
        return Promise.resolve();
      },
      emitImage(next): void {
        index = next;
        for (const listener of [...listeners]) listener(next);
      },
      onImageChange(listener): () => void {
        listeners.add(listener);
        return (): void => {
          listeners.delete(listener);
        };
      },
      getView: () => view,
      setWindow(window): void {
        fake.viewCalls.push(`window ${window.center.toString()}/${window.width.toString()}`);
        changeView({ window });
      },
      setInvert(invert): void {
        fake.viewCalls.push(`invert ${String(invert)}`);
        changeView({ invert });
      },
      setZoom(zoom): void {
        fake.viewCalls.push(`zoom ${zoom.toString()}`);
        changeView({ zoom });
      },
      resetView(): void {
        fake.viewCalls.push('reset');
        changeView({ window: view.defaultWindow, invert: false, zoom: 1 });
      },
      setPrimaryTool(tool): void {
        fake.primaryTool = tool;
      },
      emitView: changeView,
      onViewChange(listener): () => void {
        viewListeners.add(listener);
        return (): void => {
          viewListeners.delete(listener);
        };
      },
      sampleHu(imageIndex, row, column): Promise<number> {
        fake.samples.push({ imageIndex, row, column });
        return Promise.resolve(imageIndex * 1000 + row * 10 + column);
      },
      readSlice(imageIndex): Promise<PixelSlice> {
        fake.slicesRead.push(imageIndex);
        const imageId = stack.imageIds[imageIndex];
        if (imageId === undefined) {
          return Promise.reject(new RangeError(`No image at index ${imageIndex.toString()}.`));
        }
        return Promise.resolve(port.sliceOf(imageId, imageIndex));
      },
      addMeasurement(measurement): void {
        fake.measurementCalls.push(`add ${measurement.id}`);
        if (fake.measurements.has(measurement.id)) return;
        if (measurement.imageIndex < 0 || measurement.imageIndex >= stack.imageIds.length) return;
        fake.measurements.set(measurement.id, measurement);
      },
      updateMeasurement(measurement): void {
        fake.measurementCalls.push(`update ${measurement.id}`);
        if (fake.measurements.has(measurement.id)) {
          fake.measurements.set(measurement.id, measurement);
        }
      },
      removeMeasurement(id): void {
        fake.measurementCalls.push(`remove ${id}`);
        fake.measurements.delete(id);
      },
      selectMeasurement(id): void {
        fake.measurementCalls.push(`select ${id ?? 'none'}`);
      },
      onMeasurementChange(listener): () => void {
        measurementListeners.add(listener);
        return (): void => {
          measurementListeners.delete(listener);
        };
      },
      drawSegmentation(handle, display): boolean {
        const fault = fakeFault(handle);
        if (fault === 'throw') throw new Error('the engine failed to draw');
        if (fault === 'refuse') return false;
        if (port.throwOnSegmentationDraw) throw new Error('the engine failed to draw');
        if (port.refuseSegmentations) return false;
        const fakeHandle = segmentationHandles.find((candidate) => candidate === handle);
        if (
          fakeHandle === undefined ||
          fakeHandle.disposed ||
          fakeHandle.referencedImageIds.length !== stack.imageIds.length ||
          fakeHandle.referencedImageIds.some((imageId, at) => imageId !== stack.imageIds[at])
        ) {
          return false;
        }
        fake.segmentationCalls.push(`draw ${fakeHandle.id}`);
        fake.segmentations.set(fakeHandle, display);
        return true;
      },
      hideSegmentation(handle): void {
        const fakeHandle = segmentationHandles.find((candidate) => candidate === handle);
        if (fakeHandle === undefined) return;
        fake.segmentationCalls.push(`hide ${fakeHandle.id}`);
        fake.segmentations.delete(fakeHandle);
      },
      destroy(): void {
        fake.destroyed = true;
        fake.segmentations.clear();
        fake.measurements.clear();
        measurementListeners.clear();
        log.push(`destroy ${stack.imageIds[0] ?? '?'}`);
      },
    };
    stacks.push(fake);
    return fake;
  }

  const port: FakePort = {
    sliceOf: (_imageId, imageIndex) => ({
      rows: 256,
      columns: 512,
      at: (row, column) => imageIndex * 1000 + row * 10 + column,
    }),
    stacks,
    log,
    volumeCalls,
    volumeUnsupported: false,
    destroyed: false,
    reportReads,
    reportWrites,
    reportReferences: [CT],
    reportResult: {
      shapes: [
        {
          type: 'length',
          points: [
            [0, 0, 0],
            [3, 4, 0],
          ],
          label: 'Aorta',
          sopInstanceUID: `${CT}.0.0`,
          position: 0,
        },
        { type: 'probe', points: [[7, 2, 7.5]], sopInstanceUID: `${CT}.0.3`, position: 1 },
      ],
      unreadable: 0,
      unsupported: [],
    },
    failNextReportRead(): void {
      reportFailure = true;
    },
    failNextReportWrite(): void {
      reportWriteFailure = true;
    },
    segmentationLoads,
    segmentationHandles,
    segmentationIndexOf: fakeIndexOf,
    refuseSegmentations: false,
    throwOnSegmentationDraw: false,
    segmentationDrawFaults: new Map(),
    failNextSegmentationLoad(): void {
      segmentationFailure = true;
    },
    holdSegmentationLoads(): { release(): void } {
      let release: () => void = () => undefined;
      segmentationGate = new Promise((resolve) => {
        release = resolve;
      });
      return {
        release: (): void => {
          segmentationGate = undefined;
          release();
        },
      };
    },
    thumbnailCalls,
    failNextRender(error): void {
      renderFailure = error;
    },
    failNextThumbnail(): void {
      thumbnailFailure = true;
    },
    holdThumbnails(): { release(): void; readonly peak: () => number } {
      let release: () => void = () => undefined;
      thumbnailGate = new Promise((resolve) => {
        release = resolve;
      });
      return {
        release: (): void => {
          thumbnailGate = undefined;
          release();
        },
        peak: () => thumbnailPeak,
      };
    },
    hold(): { release(): void } {
      let release: () => void = () => undefined;
      gate = new Promise((resolve) => {
        release = resolve;
      });
      return {
        release: (): void => {
          gate = undefined;
          release();
        },
      };
    },
    renderStack(element, stack, options: RenderStackOptions = {}): Promise<StackPort> {
      return renderFake(element, stack, options, undefined);
    },
    async renderVolume(element, stack, options: RenderVolumeOptions): Promise<StackPort> {
      volumeCalls.push(`${options.orientation} ${stack.imageIds[0] ?? '?'}`);
      // An injected failure comes first: `renderFake` throws it, after it has logged the attempt.
      if (port.volumeUnsupported && !renderFailurePending()) {
        throw new VolumeUnsupportedError('The fake engine cannot draw a volume.');
      }
      return renderFake(element, stack, options, options.orientation);
    },
    async renderThumbnail(stack, imageIndex, size): Promise<string> {
      const imageId = stack.imageIds[imageIndex] ?? '?';
      thumbnailCalls.push(`${imageId}@${size.toString()}`);
      thumbnailsInFlight += 1;
      thumbnailPeak = Math.max(thumbnailPeak, thumbnailsInFlight);
      try {
        await thumbnailGate;
        if (thumbnailFailure) {
          thumbnailFailure = false;
          throw new Error('The picture could not be drawn.');
        }
        return `data:image/fake,${imageId}@${size.toString()}`;
      } finally {
        thumbnailsInFlight -= 1;
      }
    },
    readSegmentationHeader(bytes): SegmentationHeader {
      const uid = new TextDecoder().decode(bytes);
      if (uid === SEG_UNREADABLE) {
        throw new Error('The SEG is not a readable DICOM file: the fake says so.');
      }
      const header = FAKE_SEGMENTATION_HEADERS.get(uid);
      if (header === undefined) throw new Error(`The fake knows no SEG ${uid}.`);
      return header;
    },
    writeReport(input): Promise<ArrayBuffer> {
      if (reportWriteFailure) {
        reportWriteFailure = false;
        return Promise.reject(new Error('The report could not be written.'));
      }
      reportWrites.push(input);
      // The fake's own report: the shapes it was given, as text. `readReport` reads it back, so a
      // report that was written can be loaded again, and what comes out is what went in.
      const fake: FakeReport = {
        fakeReport: true,
        shapes: input.measurements.map((measurement, position) => ({
          type: measurement.type,
          points: measurement.points,
          label: measurement.label,
          sopInstanceUID: measurement.sopInstanceUID,
          ...(measurement.frameNumber > 1 ? { frameNumber: measurement.frameNumber } : {}),
          position,
        })),
      };
      return Promise.resolve(new TextEncoder().encode(JSON.stringify(fake)).buffer);
    },
    readReportReferences(bytes): readonly string[] {
      const uid = new TextDecoder().decode(bytes);
      if (uid === SR_NOT_A_REPORT) {
        throw new Error(
          'This is not a TID 1500 measurement report, the only kind the viewer reads.',
        );
      }
      return port.reportReferences;
    },
    readReport(bytes, referenced): Promise<SrRead> {
      reportReads.push({
        report: new TextDecoder().decode(bytes),
        sopInstanceUIDs: referenced.map((instance) => instance.sopInstanceUID),
      });
      if (reportFailure) {
        reportFailure = false;
        return Promise.reject(new Error('The report could not be read.'));
      }
      const written = writtenBy(bytes);
      if (written !== undefined) {
        return Promise.resolve({ shapes: written.shapes, unreadable: 0, unsupported: [] });
      }
      return Promise.resolve(port.reportResult);
    },
    async loadSegmentation(stack, _bytes, header): Promise<SegmentationHandle> {
      const { imageIds } = stack;
      segmentationLoads.push({ imageIds, header });
      await segmentationGate;
      if (segmentationFailure) {
        segmentationFailure = false;
        throw new Error('The SEG could not be parsed.');
      }
      const index = port.segmentationIndexOf(header);
      const handle: FakeSegmentationHandle = {
        id: `seg-${(segmentationHandles.length + 1).toString()}`,
        header,
        disposed: false,
        referencedImageIds: [...imageIds],
        layerCount: header.seriesInstanceUID === SEG_OVERLAP ? 2 : 1,
        labelmapFrameCount: imageIds.length,
        index,
        sample: () => 1,
        sampleAll: () => [1],
        dispose(): void {
          handle.disposed = true;
        },
      };
      segmentationHandles.push(handle);
      return handle;
    },
    resizeCalls: 0,
    resize(): void {
      port.resizeCalls += 1;
      log.push('resize');
    },
    renderedStacks,
    isFrameLoaded: (imageId) => cachedFrames.has(imageId),
    onFrameCache(listener) {
      frameListeners.add(listener);
      return () => {
        frameListeners.delete(listener);
      };
    },
    cacheFrame(imageId): void {
      cachedFrames.add(imageId);
      for (const listener of [...frameListeners]) listener({ imageId, loaded: true });
    },
    evictFrame(imageId): void {
      cachedFrames.delete(imageId);
      for (const listener of [...frameListeners]) listener({ imageId, loaded: false });
    },
    frameListeners: () => frameListeners.size,
    destroy(): void {
      port.destroyed = true;
      frameListeners.clear();
    },
  };
  return port;
}
