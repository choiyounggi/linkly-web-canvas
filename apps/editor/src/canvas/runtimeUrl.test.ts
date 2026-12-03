import { describe, expect, it, vi } from 'vitest';
import { canvasRuntimeUrl, DEFAULT_CANVAS_RUNTIME_URL } from './runtimeUrl';

describe('canvasRuntimeUrl', () => {
  it('adds the editor origin to the configured URL, keeping its own query', () => {
    expect(
      canvasRuntimeUrl('https://canvas.example.com/app/?x=1', 'https://editor.example.com'),
    ).toBe('https://canvas.example.com/app/?x=1&editorOrigin=https%3A%2F%2Feditor.example.com');
  });

  it('uses the default when nothing is configured', () => {
    for (const configured of [undefined, '']) {
      expect(canvasRuntimeUrl(configured, 'http://localhost:5173')).toBe(
        `${DEFAULT_CANVAS_RUNTIME_URL}?editorOrigin=http%3A%2F%2Flocalhost%3A5173`,
      );
    }
  });

  it('falls back to the default with an error for a value that is not an absolute URL', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(canvasRuntimeUrl('/relative', 'http://localhost:5173')).toMatch(
      /^http:\/\/localhost:5174\/\?/,
    );
    expect(error).toHaveBeenCalledOnce();
  });
});
