import { describe, expect, it } from 'vitest';
import { CodegenError } from './errors';
import { formatTsx, printNode } from './print';
import { eventType, nativeEventType } from './signature';

/** The rebuilt type as it appears in a generated file (formatted), without `type T = ` and `;`. */
const printed = async (signature: string): Promise<string> =>
  (await formatTsx(`type T = ${printNode(eventType(signature, 'n1'))};`, 'sig.ts')).slice(9, -2);

function failure(signature: string): CodegenError {
  let error: unknown;
  try {
    eventType(signature, 'n1');
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(CodegenError);
  return error as CodegenError;
}

describe('eventType', () => {
  it('rebuilds a manifest signature as the same function type', async () => {
    expect(await printed('(value: string) => void')).toBe('(value: string) => void');
    expect(await printed('() => void')).toBe('() => void');
    expect(await printed('(checked: boolean) => void')).toBe('(checked: boolean) => void');
  });

  it('covers object, literal, tuple, array, union and nested function types', async () => {
    expect(
      await printed(
        "(row: { readonly id: number; 'full name'?: string }, mode?: 'a' | -1 | null, ...rest: [at: Date, ...string[]]) => void",
      ),
    ).toBe(
      "(\n  row: { readonly id: number; 'full name'?: string },\n  mode?: 'a' | -1 | null,\n  ...rest: [at: Date, ...string[]]\n) => void",
    );
    expect(
      await printed('(done: (ok: boolean) => void, items: readonly (string & {})[]) => unknown'),
    ).toBe('(done: (ok: boolean) => void, items: readonly (string & {})[]) => unknown');
    expect(await printed('((value: Partial<{ a: string }>) => Promise<void>)')).toBe(
      '(value: Partial<{ a: string }>) => Promise<void>',
    );
  });

  it('keeps references to global types a generated file needs no import for', async () => {
    expect(await printed('(items: Array<string>) => void')).toBe('(items: Array<string>) => void');
    expect(await printed('(counts: Record<string, number>) => void')).toBe(
      '(counts: Record<string, number>) => void',
    );
    expect(await printed('(a: ReadonlyArray<Readonly<{ at: Date }>>) => Promise<void>')).toBe(
      '(a: ReadonlyArray<Readonly<{ at: Date }>>) => Promise<void>',
    );
  });

  it('drops comments in the signature: only the parsed type is printed', async () => {
    expect(await printed('(value: string /* */) => void // x')).toBe('(value: string) => void');
  });

  it.each([
    'void; import x',
    'string',
    '() => void; export {}',
    '() => void }',
    '(x) => void',
    '<T>(x: T) => void',
    "(x: typeof import('fs')) => void",
    '(x: { f(): void }) => void',
    '({ a }: { a: string }) => void',
    '(x: string = "a") => void',
    '(x: `a${string}`) => void',
    '(() => void) | (() => void)',
    'new () => void',
    // A name the generated file has no import for: tsc would fail with TS2304.
    '(row: TableRow) => void',
    '(event: React.MouseEvent) => void',
    '(x: Array<TableRow>) => void',
    '(x: globalThis.Date) => void',
    // A global type with the wrong number of type arguments: tsc would fail with TS2314.
    '(x: Array<string, number>) => void',
    '(x: Array) => void',
    '(x: Record<string>) => void',
    '(x: Date<string>) => void',
    // TypeScript recovers this into one function type, but reports a diagnostic.
    '(x: Array<string) => void',
  ])('rejects %j as INVALID_EVENT_SIGNATURE on the node', (signature) => {
    const error = failure(signature);
    expect(error.code).toBe('INVALID_EVENT_SIGNATURE');
    expect(error.nodeId).toBe('n1');
    expect(error.message).toContain(JSON.stringify(signature));
  });

  it.each(['', ' ', ';'])('rejects the blank signature %j', (signature) => {
    expect(failure(signature).code).toBe('INVALID_EVENT_SIGNATURE');
  });
});

describe('nativeEventType', () => {
  it('is a SyntheticEvent<HTMLElement> handler', () => {
    expect(printNode(nativeEventType())).toBe('(event: SyntheticEvent<HTMLElement>) => void');
  });
});
