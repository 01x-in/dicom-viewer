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
