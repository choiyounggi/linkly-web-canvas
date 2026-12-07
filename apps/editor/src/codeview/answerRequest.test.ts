import type { CanvasDocument } from '@linkly/ir';
import { describe, expect, it, vi } from 'vitest';
import { answerRequest, type AnswerChannel } from './answerRequest';
import type { CodegenRequest, CodegenResponse } from './protocol';

const request = (kind: CodegenRequest['kind'] = 'generate'): CodegenRequest => ({
  id: 42,
  kind,
  doc: {} as CanvasDocument,
});

function channel(post: AnswerChannel['post'] = () => {}) {
  const sent: [CodegenResponse, Transferable[]][] = [];
  const crash = vi.fn();
  return {
    sent,
    crash,
    channel: {
      post: (response: CodegenResponse, transfer: Transferable[]) => {
        post(response, transfer);
        sent.push([response, transfer]);
      },
      crash,
    } satisfies AnswerChannel,
  };
}

describe('answerRequest', () => {
  it('posts the answer, transferring a zip buffer', async () => {
    const zip = new Uint8Array([1, 2]);
    const { sent, crash, channel: c } = channel();
    await answerRequest(request('zip'), c, async ({ id }) => ({ id, ok: true, zip }));
    expect(sent).toEqual([[{ id: 42, ok: true, zip }, [zip.buffer]]]);
    expect(crash).not.toHaveBeenCalled();
  });

  it('posts files with nothing to transfer', async () => {
    const { sent, channel: c } = channel();
    await answerRequest(request(), c, async ({ id }) => ({ id, ok: true, files: [], views: {} }));
    expect(sent).toEqual([[{ id: 42, ok: true, files: [], views: {} }, []]]);
  });

  it('answers INTERNAL with the same id when the answer cannot be posted', async () => {
    let calls = 0;
    const {
      sent,
      crash,
      channel: c,
    } = channel(() => {
      calls += 1;
      if (calls === 1) throw new DOMException('could not be cloned', 'DataCloneError');
    });
    await answerRequest(request(), c, async ({ id }) => ({ id, ok: true, files: [], views: {} }));
    expect(calls).toBe(2);
    expect(sent).toEqual([
      [
        {
          id: 42,
          ok: false,
          error: { code: 'INTERNAL', message: 'could not send the answer: could not be cloned' },
        },
        [],
      ],
    ]);
    expect(crash).not.toHaveBeenCalled();
  });

  it('crashes the worker when even the failure cannot be posted', async () => {
    const {
      sent,
      crash,
      channel: c,
    } = channel(() => {
      throw new Error('port closed');
    });
    await answerRequest(request(), c, async ({ id }) => ({ id, ok: true, files: [], views: {} }));
    expect(sent).toEqual([]);
    expect(crash).toHaveBeenCalledWith(new Error('port closed'));
  });

  it('answers INTERNAL when the handler rejects', async () => {
    const { sent, channel: c } = channel();
    await answerRequest(request(), c, () => Promise.reject(new Error('handler broke')));
    expect(sent).toEqual([
      [{ id: 42, ok: false, error: { code: 'INTERNAL', message: 'handler broke' } }, []],
    ]);
  });

  it('answers INTERNAL with the thrown value itself when it is not an error object', async () => {
    const { sent, channel: c } = channel();
    await answerRequest(request(), c, () => Promise.reject('plain string'));
    expect(sent).toEqual([
      [{ id: 42, ok: false, error: { code: 'INTERNAL', message: 'plain string' } }, []],
    ]);
  });
});
