// The code generator Web Worker: one handleRequest per message, the zip transferred.
import { handleRequest } from './handleRequest';
import type { CodegenRequest, CodegenResponse } from './protocol';

interface WorkerScope {
  onmessage: ((event: MessageEvent<CodegenRequest>) => void) | null;
  postMessage(message: CodegenResponse, options?: { transfer?: Transferable[] }): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  void handleRequest(event.data).then((response) => {
    const transfer = 'zip' in response ? [response.zip.buffer as ArrayBuffer] : [];
    scope.postMessage(response, { transfer });
  });
};
