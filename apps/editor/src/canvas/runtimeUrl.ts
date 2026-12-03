export const DEFAULT_CANVAS_RUNTIME_URL = 'http://localhost:5174/';

/**
 * A new one-time value for one runtime iframe. crypto.randomUUID exists only
 * in secure contexts (https, localhost); an editor opened over plain http from
 * another address gets 128 bits from getRandomValues instead.
 */
export function newNonce(
  random: Pick<Crypto, 'getRandomValues'> & Partial<Crypto> = crypto,
): string {
  if (typeof random.randomUUID === 'function') return random.randomUUID();
  const bytes = random.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Where the canvas runtime page lives (env VITE_CANVAS_RUNTIME_URL), with the
 * editor's origin attached (the runtime reads messages from that origin only)
 * and this iframe's one-time `nonce` (the runtime sends it back in every
 * message). A value that is not an absolute URL falls back to the default.
 */
export function canvasRuntimeUrl(
  configured: string | undefined,
  editorOrigin: string,
  nonce: string,
): string {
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
  url.searchParams.set('nonce', nonce);
  return url.toString();
}
