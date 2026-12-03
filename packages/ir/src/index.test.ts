import { describe, expect, it } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import * as entry from './index';

describe('@linkly/ir entry', () => {
  it('exports PACKAGE_NAME equal to the package.json name', () => {
    expect(entry.PACKAGE_NAME).toBe('@linkly/ir');
    expect(entry.PACKAGE_NAME).toBe(pkg.name);
  });

  it('returns undefined for an export that does not exist', () => {
    expect((entry as Record<string, unknown>)['doesNotExist']).toBeUndefined();
  });

  it('keeps the skeleton contract: PACKAGE_NAME export, scoped name, source entry', () => {
    expect(entry).toHaveProperty('PACKAGE_NAME', pkg.name);
    expect(pkg.name).toMatch(/^@linkly\/[a-z]+(-[a-z]+)*$/);
    expect(pkg.exports['.']).toBe('./src/index.ts');
  });

  it('exposes exactly the public runtime API (internal helpers stay private)', () => {
    expect(Object.keys(entry).sort()).toEqual(
      [
        'OP_ERROR_CODES',
        'OpError',
        'PACKAGE_NAME',
        'breakpointSchema',
        'collectSubtree',
        'componentDefSchema',
        'componentRefSchema',
        'createEmptyDocument',
        'createId',
        'createSequentialIdGenerator',
        'documentSchema',
        'findParent',
        'interactionStateSchema',
        'isValidHandlerName',
        'layoutSchema',
        'nodeMetaPatchSchema',
        'nodeMetaSchema',
        'nodeSchema',
        'opSchema',
        'pageSchema',
        'parseDocument',
        'responsiveBreakpointSchema',
        'sizeSchema',
        'stylePatchSchema',
        'styleSchema',
        'tokenUsages',
        'tokenValueSchema',
        'validateDocument',
        'valueSchema',
      ].sort(),
    );
  });

  it('works end to end through the public API: create, query, parse', () => {
    const doc = entry.createEmptyDocument({ idGenerator: entry.createSequentialIdGenerator() });
    expect(entry.findParent(doc, 'n_1')).toBeUndefined();
    expect(entry.collectSubtree(doc, 'n_1').map((n) => n.id)).toEqual(['n_1']);
    expect(entry.parseDocument(JSON.parse(JSON.stringify(doc)))).toEqual({ ok: true, doc });
  });
});
