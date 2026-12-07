// The code generator Web Worker: one answerRequest per message.
import { answerRequest } from './answerRequest';
import type { CodegenRequest, CodegenResponse } from './protocol';

interface WorkerScope {
  onmessage: ((event: MessageEvent<CodegenRequest>) => void) | null;
  postMessage(message: CodegenResponse, options?: { transfer?: Transferable[] }): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  void answerRequest(event.data, {
    post: (response, transfer) => scope.postMessage(response, { transfer }),
    crash: (error) => {
      // Thrown outside any handler, it reaches the editor as the Worker's `error` event.
      setTimeout(() => {
        throw error;
      }, 0);
    },
  });
};
