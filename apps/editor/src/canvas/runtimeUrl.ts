export const DEFAULT_CANVAS_RUNTIME_URL = 'http://localhost:5174/';

/**
 * Where the canvas runtime page lives (env VITE_CANVAS_RUNTIME_URL), with the
 * editor's origin attached: the runtime reads messages from that origin only.
 * A value that is not an absolute URL falls back to the default.
 */
export function canvasRuntimeUrl(configured: string | undefined, editorOrigin: string): string {
  let url: URL;
  try {
    url = new URL(
      configured === undefined || configured === '' ? DEFAULT_CANVAS_RUNTIME_URL : configured,
    );
  } catch {
    console.error(
      `[canvas] VITE_CANVAS_RUNTIME_URL is not an absolute URL (${configured}); using ${DEFAULT_CANVAS_RUNTIME_URL}.`,
    );
    url = new URL(DEFAULT_CANVAS_RUNTIME_URL);
  }
  url.searchParams.set('editorOrigin', editorOrigin);
  return url.toString();
}
