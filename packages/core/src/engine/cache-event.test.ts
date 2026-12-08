import { describe, expect, it } from 'vitest';
import { imageIdOf } from './cache-event';

describe('imageIdOf', () => {
  it('reads the image of an added frame', () => {
    expect(imageIdOf({ image: { imageId: 'wadors:a/frames/1' } }, 'added')).toBe(
      'wadors:a/frames/1',
    );
  });

  it('reads the id of a removed frame', () => {
    expect(imageIdOf({ imageId: 'wadors:a/frames/1' }, 'removed')).toBe('wadors:a/frames/1');
  });

  it('does not read one kind as the other', () => {
    expect(imageIdOf({ imageId: 'x' }, 'added')).toBeUndefined();
    expect(imageIdOf({ image: { imageId: 'x' } }, 'removed')).toBeUndefined();
  });

  it.each([undefined, null, 'x', 3, {}, { image: null }, { image: 'x' }, { image: {} }])(
    'is undefined for a detail that is not shaped as expected: %j',
    (detail) => {
      expect(imageIdOf(detail, 'added')).toBeUndefined();
      expect(imageIdOf(detail, 'removed')).toBeUndefined();
    },
  );

  it('is undefined for an id that is not text, or is empty', () => {
    expect(imageIdOf({ imageId: 7 }, 'removed')).toBeUndefined();
    expect(imageIdOf({ imageId: '' }, 'removed')).toBeUndefined();
  });
});
