import { describe, expect, it, vi } from 'vitest';
import { canvasRuntimeUrl, DEFAULT_CANVAS_RUNTIME_URL, newNonce } from './runtimeUrl';

describe('newNonce', () => {
  it('is a UUID, different every time', () => {
    const a = newNonce();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(newNonce()).not.toBe(a);
  });

  it('falls back to 32 random hex digits where randomUUID is missing (plain http)', () => {
    const getRandomValues = <T extends ArrayBufferView | null>(array: T): T => {
      if (array instanceof Uint8Array) array.fill(0xab, 0, 15).fill(0x01, 15);
      return array;
    };
    expect(newNonce({ getRandomValues })).toBe(`${'ab'.repeat(15)}01`);
  });

  it('throws when the browser has no random source at all', () => {
    expect(() => newNonce({} as Crypto)).toThrow(TypeError);
  });
});

describe('canvasRuntimeUrl', () => {
  it('adds the editor origin to the configured URL, keeping its own query', () => {
    expect(
      canvasRuntimeUrl('https://canvas.example.com/app/?x=1', 'https://editor.example.com', 'n1'),
    ).toBe(
      'https://canvas.example.com/app/?x=1&editorOrigin=https%3A%2F%2Feditor.example.com&nonce=n1',
    );
  });

  it('uses the default when nothing is configured', () => {
    for (const configured of [undefined, '']) {
      expect(canvasRuntimeUrl(configured, 'http://localhost:5173', 'abc')).toBe(
        `${DEFAULT_CANVAS_RUNTIME_URL}?editorOrigin=http%3A%2F%2Flocalhost%3A5173&nonce=abc`,
      );
    }
  });

  it('replaces a nonce already in the configured URL', () => {
    const url = new URL(canvasRuntimeUrl('http://c.test/?nonce=old', 'http://e.test', 'new'));
    expect(url.searchParams.getAll('nonce')).toEqual(['new']);
  });

  it('falls back to the default with an error for a value that is not an absolute URL', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(canvasRuntimeUrl('/relative', 'http://localhost:5173', 'abc')).toMatch(
      /^http:\/\/localhost:5174\/\?/,
    );
    expect(error).toHaveBeenCalledOnce();
  });
});
