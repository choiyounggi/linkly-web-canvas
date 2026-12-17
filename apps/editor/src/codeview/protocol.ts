// Messages between the editor and the code generator Web Worker
// (codegen.worker.ts). The document goes over as a structured clone.
import type { CanvasDocument } from '@linkly/ir';
import type { ComponentPack } from '@linkly/registry';

export type CodegenRequestKind = 'generate' | 'zip';

export interface CodegenRequest {
  id: number;
  kind: CodegenRequestKind;
  doc: CanvasDocument;
  /** pack.json of each pack the canvas loaded, registered after ui-kit. Absent: none. */
  packs?: readonly ComponentPack<null>[];
}

/** One generated project file, as `generateProject` gives it. */
export interface CodeFile {
  path: string;
  content: string;
  kind: 'generated' | 'developer' | 'merged' | 'replaced';
}

export interface CodegenFailure {
  /** A CodegenError code, or `INTERNAL` for anything the generator did not expect. */
  code: string;
  message: string;
  /** The node at fault, when there is one. */
  nodeId?: string;
}

export interface GenerateSuccess {
  id: number;
  ok: true;
  /** Sorted by path. */
  files: CodeFile[];
  /** Page id → the path of its `*.view.tsx` in `files`. */
  views: Record<string, string>;
}

export interface ZipSuccess {
  id: number;
  ok: true;
  /** `linkly-app.zip`; transferred, not copied. */
  zip: Uint8Array;
}

export interface CodegenFailureResponse {
  id: number;
  ok: false;
  error: CodegenFailure;
}

export type CodegenResponse = GenerateSuccess | ZipSuccess | CodegenFailureResponse;
