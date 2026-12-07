// What codegen.worker.ts does with one message, apart from the worker globals so it can be tested.
import { handleRequest } from './handleRequest';
import type { CodegenRequest, CodegenResponse } from './protocol';

export interface AnswerChannel {
  post(response: CodegenResponse, transfer: Transferable[]): void;
  /**
   * The answer could not be sent at all: surface `error` so the editor's
   * Worker `error` event fails the waiting requests (the worker rethrows it
   * outside any handler).
   */
  crash(error: unknown): void;
}

// Not `instanceof Error`: a DOMException (DataCloneError) is not an Error in every runtime.
const messageOf = (error: unknown): string =>
  typeof error === 'object' &&
  error !== null &&
  'message' in error &&
  typeof error.message === 'string'
    ? error.message
    : String(error);

/**
 * Handles `request` and posts the answer (a zip is transferred). When posting
 * throws (a DataCloneError, say), posts an INTERNAL failure with the same id
 * instead, so the request does not wait forever; when that throws too, crashes.
 */
export async function answerRequest(
  request: CodegenRequest,
  channel: AnswerChannel,
  handle: (request: CodegenRequest) => Promise<CodegenResponse> = handleRequest,
): Promise<void> {
  let response: CodegenResponse;
  try {
    response = await handle(request);
  } catch (error) {
    response = {
      id: request.id,
      ok: false,
      error: { code: 'INTERNAL', message: messageOf(error) },
    };
  }
  try {
    channel.post(response, 'zip' in response ? [response.zip.buffer as ArrayBuffer] : []);
  } catch (error) {
    try {
      channel.post(
        {
          id: request.id,
          ok: false,
          error: { code: 'INTERNAL', message: `could not send the answer: ${messageOf(error)}` },
        },
        [],
      );
    } catch (secondError) {
      channel.crash(secondError);
    }
  }
}
