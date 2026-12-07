// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { type IconName, iconMask, isIconName } from './icons';

/** The SVG text inside a mask's `url("data:image/svg+xml,...")`. */
function markupOf(name: IconName): string {
  const mask = iconMask(name);
  const prefix = 'url("data:image/svg+xml,';
  expect(mask.startsWith(prefix)).toBe(true);
  return decodeURIComponent(mask.slice(prefix.length, -2));
}

describe('the fullscreen icons', () => {
  it('are names a toolbar button can use', () => {
    expect(isIconName('fullscreen')).toBe(true);
    expect(isIconName('fullscreen-exit')).toBe(true);
  });

  it('draw something: each mask holds a path with data', () => {
    for (const name of ['fullscreen', 'fullscreen-exit'] as const) {
      expect(markupOf(name)).toMatch(/<path d='[^']*[0-9][^']*'\/>/);
    }
  });

  it('are not the same picture', () => {
    expect(markupOf('fullscreen')).not.toBe(markupOf('fullscreen-exit'));
  });
});
