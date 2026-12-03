import { describe, expect, it } from 'vitest';
import { camelCase, classNameFromMeta, createClassNamer, pageComponentName } from './names';

describe('names', () => {
  it('turns words into PascalCase page names and camelCase class names', () => {
    expect(pageComponentName('user management', 1)).toBe('UserManagement');
    expect(camelCase('Login Button')).toBe('loginButton');
    expect(classNameFromMeta('primary-CTA 2')).toBe('primaryCTA2');
  });

  it('falls back when nothing usable is left', () => {
    expect(pageComponentName('대시보드', 3)).toBe('Page3');
    expect(pageComponentName('', 1)).toBe('Page1');
    expect(classNameFromMeta('카드')).toBeUndefined();
    expect(classNameFromMeta('')).toBeUndefined();
    expect(classNameFromMeta(undefined)).toBeUndefined();
  });

  it('puts Page before a name or ignores a class name that starts with a digit', () => {
    expect(pageComponentName('2024 report', 1)).toBe('Page2024Report');
    expect(classNameFromMeta('3 columns')).toBeUndefined();
  });

  it('numbers per base and suffixes taken names', () => {
    const namer = createClassNamer();
    expect(namer.exact('frame1')).toBe('frame1');
    expect(namer.numbered('frame')).toBe('frame1_2');
    expect(namer.numbered('frame')).toBe('frame2');
    expect(namer.numbered('text')).toBe('text1');
    expect(namer.exact('frame1')).toBe('frame1_3');
  });

  it('numbers an empty base or one that starts with a digit as component', () => {
    const namer = createClassNamer();
    expect(namer.numbered('3DCard')).toBe('component1');
    expect(namer.numbered('')).toBe('component2');
    expect(namer.numbered('card3D')).toBe('card3D1');
  });
});
