import { describe, expect, it } from 'vitest';
import { DEFAULT_EDITOR_ORIGIN, editorOriginFrom, runtimeHeaders } from './headers';

describe('editorOriginFrom', () => {
  it('uses the default when the variable is unset or empty', () => {
    expect(editorOriginFrom(undefined)).toBe(DEFAULT_EDITOR_ORIGIN);
    expect(editorOriginFrom('')).toBe('http://localhost:5173');
  });

  it('keeps a bare origin', () => {
    expect(editorOriginFrom('https://editor.example.com')).toBe('https://editor.example.com');
    expect(editorOriginFrom('http://127.0.0.1:4000')).toBe('http://127.0.0.1:4000');
  });

  it.each([
    ['a trailing slash', 'https://editor.example.com/'],
    ['a path', 'https://editor.example.com/app'],
    ['a second directive', 'https://a.test; script-src *'],
    ['two origins', 'https://a.test https://b.test'],
    ['no scheme', 'editor.example.com'],
    ['an opaque origin', 'file:///editor'],
  ])('throws for %s', (_label, value) => {
    expect(() => editorOriginFrom(value)).toThrow(/LINKLY_EDITOR_ORIGIN/);
  });
});

describe('runtimeHeaders', () => {
  it('sandboxes the page and lets only the editor frame it', () => {
    expect(runtimeHeaders('http://localhost:5173')).toEqual({
      'Content-Security-Policy': 'sandbox allow-scripts; frame-ancestors http://localhost:5173',
    });
  });
});
