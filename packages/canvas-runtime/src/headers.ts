// Response headers of every page that serves the canvas runtime (the Vite dev
// and preview servers here; a deployment must send the same, see README.md).
// Kept out of vite.config.ts so they are tested.

export const DEFAULT_EDITOR_ORIGIN = 'http://localhost:5173';

/**
 * `value` (env LINKLY_EDITOR_ORIGIN) as a bare origin, or the default when it
 * is unset. Throws for anything else: it goes into a CSP header, where a path,
 * a space or a `;` would change what the policy says.
 */
export function editorOriginFrom(value: string | undefined): string {
  if (value === undefined || value === '') return DEFAULT_EDITOR_ORIGIN;
  let origin: string;
  try {
    origin = new URL(value).origin;
  } catch {
    origin = 'null';
  }
  if (origin === 'null' || origin !== value) {
    throw new Error(
      `LINKLY_EDITOR_ORIGIN must be an origin like ${DEFAULT_EDITOR_ORIGIN} (got ${JSON.stringify(value)}).`,
    );
  }
  return origin;
}

/**
 * - `sandbox allow-scripts`: the runtime runs sandboxed (opaque origin, no
 *   popups, no top navigation, no forms) even when a page embeds it without a
 *   sandbox attribute, or opens it directly.
 * - `frame-ancestors`: only the editor may embed it, so no other page can
 *   frame it and drive it with its own `?editorOrigin=`.
 */
export function runtimeHeaders(editorOrigin: string): Record<string, string> {
  return {
    'Content-Security-Policy': `sandbox allow-scripts; frame-ancestors ${editorOrigin}`,
  };
}
