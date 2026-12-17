import type { CanvasDocument } from '@linkly/ir';
import { describe, expect, it, vi } from 'vitest';
import { createCodegenClient, inlinePort, type CodegenPort } from './codegenClient';
import type { CodegenRequest, CodegenResponse } from './protocol';

/** A stand-in document the fake generator can tell apart. */
const doc = (n: number) => ({ marker: n }) as unknown as CanvasDocument;
const markerOf = (request: CodegenRequest) => (request.doc as unknown as { marker: number }).marker;

/** A generator whose answers the test releases one by one. */
function heldGenerator() {
  const requests: CodegenRequest[] = [];
  const release: (() => void)[] = [];
  const handle = (request: CodegenRequest) =>
    new Promise<CodegenResponse>((resolve) => {
      requests.push(request);
      release.push(() =>
        resolve(
          request.kind === 'zip'
            ? { id: request.id, ok: true, zip: new Uint8Array([markerOf(request)]) }
            : {
                id: request.id,
                ok: true,
                files: [{ path: `doc-${markerOf(request)}.ts`, content: '', kind: 'generated' }],
                views: {},
              },
        ),
      );
    });
  return { handle, requests, release };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('createCodegenClient', () => {
  it('generates a document and answers with its files', async () => {
    const client = createCodegenClient(
      inlinePort(async (request) => ({
        id: request.id,
        ok: true,
        files: [{ path: `doc-${markerOf(request)}.ts`, content: 'x', kind: 'generated' }],
        views: { p: `doc-${markerOf(request)}.ts` },
      })),
    );
    const outcome = await client.generate(doc(1));
    expect(outcome).toMatchObject({
      ok: true,
      files: [{ path: 'doc-1.ts' }],
      views: { p: 'doc-1.ts' },
    });
  });

  it('runs only the newest of the requests made while one runs, and drops the out-of-date answers', async () => {
    const gen = heldGenerator();
    const client = createCodegenClient(inlinePort(gen.handle));
    const first = client.generate(doc(0));
    await tick();
    const later = [client.generate(doc(1)), client.generate(doc(2)), client.generate(doc(3))];
    await tick();
    expect(gen.requests.map(markerOf)).toEqual([0]);

    gen.release[0]?.();
    // The running one is out of date (3 was asked for since); only 3 is generated next.
    expect(await first).toBeNull();
    await tick();
    expect(gen.requests.map(markerOf)).toEqual([0, 3]);
    gen.release[1]?.();
    const outcomes = await Promise.all(later);
    expect(outcomes.slice(0, 2)).toEqual([null, null]);
    expect(outcomes[2]).toMatchObject({ ok: true, files: [{ path: 'doc-3.ts' }] });
  });

  it('sends the pack data with a request, and none when there is none', async () => {
    const held = heldGenerator();
    const client = createCodegenClient(inlinePort(held.handle));
    const pack = { id: 'alpha', version: '1.0.0', components: [], dependencies: {} };
    const generated = client.generate(doc(1), [pack]);
    await tick();
    held.release.shift()?.();
    await generated;
    const zipped = client.zip(doc(2));
    await tick();
    held.release.shift()?.();
    await zipped;
    expect(held.requests.map((request) => request.packs)).toEqual([[pack], undefined]);
    // A queued generate keeps its own packs.
    const first = client.generate(doc(3), []);
    const second = client.generate(doc(4), [pack]);
    await tick();
    held.release.shift()?.();
    expect(await first).toBeNull();
    await tick();
    held.release.shift()?.();
    await second;
    expect(held.requests.slice(2).map((request) => [markerOf(request), request.packs])).toEqual([
      [3, undefined],
      [4, [pack]],
    ]);
  });

  it('ignores an answer whose id it is not waiting for', async () => {
    let listener: ((response: CodegenResponse) => void) | null = null;
    const sent: CodegenRequest[] = [];
    const port: CodegenPort = {
      postMessage: (request) => sent.push(request),
      listen: (onResponse) => {
        listener = onResponse;
      },
      close: () => {},
    };
    const client = createCodegenClient(() => port);
    const outcome = client.generate(doc(1));
    const answer = (id: number): CodegenResponse => ({ id, ok: true, files: [], views: {} });
    listener!(answer(999));
    listener!(answer(sent[0]!.id));
    expect(await outcome).toEqual(answer(sent[0]!.id));
  });

  it('answers INTERNAL when no worker can be made, and tries again on the next request', async () => {
    const connect = vi
      .fn<() => CodegenPort>()
      .mockImplementationOnce(() => {
        throw new ReferenceError('Worker is not defined');
      })
      .mockImplementation(inlinePort(heldGenerator().handle));
    const client = createCodegenClient(connect);
    expect(await client.zip(doc(1))).toEqual({
      id: 1,
      ok: false,
      error: { code: 'INTERNAL', message: 'Worker is not defined' },
    });
    void client.zip(doc(2));
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('fails every waiting request when the worker breaks, then starts a new one', async () => {
    let fail: ((message: string) => void) | null = null;
    const close = vi.fn();
    const ports: CodegenPort[] = [];
    const client = createCodegenClient(() => {
      const port: CodegenPort = {
        postMessage: () => {},
        listen: (_onResponse, onError) => {
          fail = onError;
        },
        close,
      };
      ports.push(port);
      return port;
    });
    const generate = client.generate(doc(1));
    const zip = client.zip(doc(2));
    fail!('worker crashed');
    expect(await generate).toMatchObject({
      ok: false,
      error: { code: 'INTERNAL', message: 'worker crashed' },
    });
    expect(await zip).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
    expect(close).toHaveBeenCalledTimes(1);
    void client.generate(doc(3));
    expect(ports).toHaveLength(2);
  });

  it('answers a zip with its bytes and does not queue it behind a generate', async () => {
    const gen = heldGenerator();
    const client = createCodegenClient(inlinePort(gen.handle));
    const files = client.generate(doc(1));
    const zip = client.zip(doc(2));
    await tick();
    expect(gen.requests.map((r) => r.kind)).toEqual(['generate', 'zip']);
    gen.release[1]?.();
    expect(await zip).toMatchObject({ ok: true, zip: new Uint8Array([2]) });
    gen.release[0]?.();
    expect(await files).toMatchObject({ ok: true });
  });
});
