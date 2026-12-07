// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { iconMask, isIconName } from './icons';

describe('the fullscreen icon', () => {
  it('is a name a toolbar button can use', () => {
    expect(isIconName('fullscreen')).toBe(true);
    expect(isIconName('fullscreen-exit')).toBe(true);
  });

  it('draws as a mask, like every other icon', () => {
    expect(iconMask('fullscreen')).toMatch(/^url\("data:image\/svg\+xml,/);
    expect(iconMask('fullscreen-exit')).toMatch(/^url\("data:image\/svg\+xml,/);
  });
});
