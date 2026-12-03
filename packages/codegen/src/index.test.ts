import { describe, expect, it } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import * as entry from './index';

describe('@linkly/codegen entry', () => {
  it('exports PACKAGE_NAME, generatePage and CodegenError', () => {
    expect(entry.PACKAGE_NAME).toBe(pkg.name);
    expect(typeof entry.generatePage).toBe('function');
    expect(entry.CODEGEN_ERROR_CODES).toContain('STYLE_ERROR');
  });

  it('builds a CodegenError with a code, an optional node id and a cause', () => {
    const cause = new Error('inner');
    const withNode = new entry.CodegenError('STYLE_ERROR', 'bad', 'n1', cause);
    expect(withNode.message).toBe('STYLE_ERROR: bad');
    expect(withNode.nodeId).toBe('n1');
    expect(withNode.cause).toBe(cause);
    expect(() => {
      throw withNode;
    }).toThrow(entry.CodegenError);
  });

  it('leaves nodeId out when there is none', () => {
    const error = new entry.CodegenError('PAGE_NOT_FOUND', 'x');
    expect(Object.hasOwn(error, 'nodeId')).toBe(false);
    expect(error.cause).toBeUndefined();
  });
});
