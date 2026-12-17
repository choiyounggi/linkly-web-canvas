# @linkly/canvas-runtime

The page the editor shows inside its canvas iframe (`sandbox="allow-scripts"`, so
the page has an opaque origin, `'null'`). It draws the document with the
renderer and reports node positions. Messages: `src/protocol.ts`.

`pnpm dev` serves it on port 5174. The editor finds it through
`VITE_CANVAS_RUNTIME_URL` (default `http://localhost:5174/`).

## Packs

The editor fetches each pack the document pins (`/api/packs/…`, see
`packFilePath` in `@linkly/registry`) and sends the files in `loadPacks`. The
runtime checks `pack.js` and `pack.css` against the pinned SHA-256 before it
runs anything, imports the code from a Blob URL, and registers the pack
(`src/packLoader.ts`). `test-packs/` holds two hand-written packs in the pack
builder's output shape for tests.

## Deploying

Wherever the built `dist/` is served, send these headers. The dev and preview
servers already do (`src/headers.ts`, editor origin from env
`LINKLY_EDITOR_ORIGIN`, default `http://localhost:5173`).

1. On the HTML page:

   ```
   Content-Security-Policy: sandbox allow-scripts; frame-ancestors <editor origin>
   ```

   `frame-ancestors` keeps any other site from framing the runtime and driving
   it with its own `?editorOrigin=`. `sandbox` keeps the page sandboxed even
   when it is framed or opened without the iframe's `sandbox` attribute.

2. On the JS and CSS files (`dist/assets/*`):

   ```
   Access-Control-Allow-Origin: *
   ```

   A sandboxed page loads its module scripts with CORS from origin `null`.
   Without this header the browser refuses them and the canvas stays blank
   (the editor shows `캔버스를 불러오지 못했습니다` after 5 seconds). `*` is
   safe here: these files are public and hold no secrets.
