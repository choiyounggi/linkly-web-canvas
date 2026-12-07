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
  /** What is shown is not from the current document yet (waiting for the debounce or an answer). */
  pending: boolean;
}

/**
 * Generates `doc` GENERATE_DEBOUNCE_MS after it last changed, while `enabled`.
 * A document already generated is not generated again when `enabled` comes
 * back, unless that generation failed.
 */
export function useCodeGeneration(
  client: CodegenClient,
  doc: CanvasDocument,
  enabled: boolean,
): CodeGenerationState {
  const [state, setState] = useState<{
    result: GenerateSuccess | null;
    error: CodegenFailure | null;
    /** The document the shown result or error was made from. */
    answeredFor: CanvasDocument | null;
    /** A request has been sent and has not answered yet. */
    running: boolean;
  }>({ result: null, error: null, answeredFor: null, running: false });
  const requested = useRef<{ client: CodegenClient; doc: CanvasDocument } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    if (requested.current?.doc === doc && requested.current.client === client) return;
    const timer = setTimeout(() => {
      const request = { client, doc };
      requested.current = request;
      setState((s) => (s.running ? s : { ...s, running: true }));
      void client.generate(doc).then((outcome) => {
        if (outcome === null) return;
        // A failure (a worker that would not load, say) is tried again on the next show or edit.
        if (!outcome.ok && requested.current === request) requested.current = null;
        setState((s) =>
          outcome.ok
            ? { result: outcome, error: null, answeredFor: doc, running: false }
            : { result: s.result, error: outcome.error, answeredFor: doc, running: false },
        );
      });
    }, GENERATE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [client, doc, enabled]);

  return {
    result: state.result,
    error: state.error,
    // Also while the debounce waits: what is shown was made from another document.
    pending: state.running || state.answeredFor !== doc,
  };
}
