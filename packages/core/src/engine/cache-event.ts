/**
 * The image id Cornerstone put in the detail of one of its image cache events, or `undefined` for a
 * detail that is not shaped as expected. An image that was added comes as `{ image: { imageId } }`,
 * one that was removed as `{ imageId }`. Imports no Cornerstone code, so it can be tested alone.
 */
export function imageIdOf(detail: unknown, kind: 'added' | 'removed'): string | undefined {
  if (typeof detail !== 'object' || detail === null) return undefined;
  const holder = kind === 'added' ? ('image' in detail ? detail.image : undefined) : detail;
  if (typeof holder !== 'object' || holder === null) return undefined;
  return 'imageId' in holder && typeof holder.imageId === 'string' && holder.imageId !== ''
    ? holder.imageId
    : undefined;
}

/**
 * The image ids of the volume a `VOLUME_CACHE_VOLUME_REMOVED` event is about, or none for a detail
 * that is not shaped as expected (Cornerstone also sends the event with only a `volumeId`).
 * `detail.volume` is the cache's entry for the volume, which holds the volume itself as `.volume`;
 * a volume given directly is read too.
 */
export function volumeImageIdsOf(detail: unknown): readonly string[] {
  if (typeof detail !== 'object' || detail === null || !('volume' in detail)) return [];
  let volume: unknown = detail.volume;
  if (typeof volume === 'object' && volume !== null && 'volume' in volume) volume = volume.volume;
  if (typeof volume !== 'object' || volume === null || !('imageIds' in volume)) return [];
  const { imageIds } = volume;
  return Array.isArray(imageIds)
    ? imageIds.filter((id): id is string => typeof id === 'string' && id !== '')
    : [];
}
