import type { CanvasDocument } from '@linkly/ir';
import { useEffect, useRef, useState } from 'react';
import type { CodegenClient } from './codegenClient';
import type { CodegenFailure, GenerateSuccess } from './protocol';

/** How long the document must stay unchanged before it is generated. */
export const GENERATE_DEBOUNCE_MS = 300;

export interface CodeGenerationState {
  /** The last successful generation; kept while a newer one runs or after one fails. */
  result: GenerateSuccess | null;
  /** The last generation's failure; null once a later one succeeds. */
  error: CodegenFailure | null;
  /** A generation has been asked for and has not answered yet. */
  pending: boolean;
}

/**
 * Generates `doc` GENERATE_DEBOUNCE_MS after it last changed, while `enabled`.
 * A document already generated is not generated again when `enabled` comes back.
 */
export function useCodeGeneration(
  client: CodegenClient,
  doc: CanvasDocument,
  enabled: boolean,
): CodeGenerationState {
  const [state, setState] = useState<CodeGenerationState>({
    result: null,
    error: null,
    pending: false,
  });
  const requested = useRef<{ client: CodegenClient; doc: CanvasDocument } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    if (requested.current?.doc === doc && requested.current.client === client) return;
    const timer = setTimeout(() => {
      requested.current = { client, doc };
      setState((s) => (s.pending ? s : { ...s, pending: true }));
      void client.generate(doc).then((outcome) => {
        if (outcome === null) return;
        setState((s) =>
          outcome.ok
            ? { result: outcome, error: null, pending: false }
            : { result: s.result, error: outcome.error, pending: false },
        );
      });
    }, GENERATE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [client, doc, enabled]);

  return state;
}
