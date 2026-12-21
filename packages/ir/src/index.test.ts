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
        'applyOp',
        'applyOps',
        'breakpointSchema',
        'collectSubtree',
        'componentDefSchema',
        'componentNamedLike',
        'componentRefSchema',
        'createEmptyDocument',
        'createId',
        'createSequentialIdGenerator',
        'documentSchema',
        'findInstances',
        'findParent',
        'interactionStateSchema',
        'isValidHandlerName',
        'isValidPropName',
        'layoutAt',
        'layoutSchema',
        'nodeMetaPatchSchema',
        'nodeMetaSchema',
        'nodeSchema',
        'opSchema',
        'packRefSchema',
        'pageSchema',
        'BUILTIN_PACK_ID',
        'isExactVersion',
        'PACK_ID_MAX',
        'parseDocument',
        'planDetachInstance',
        'planExtractComponent',
        'planRenameVariant',
        'resolveInstance',
        'responsiveBreakpointSchema',
        'sizeSchema',
        'stylePatchSchema',
        'styleSchema',
        'tokenUsages',
        'tokenValueSchema',
        'TOKEN_NAME_MAX',
        'describeTokenUsages',
        'isValidTokenName',
        'tokenNameClash',
        'tokenUsageCounts',
        'tokenVarName',
        'validateDocument',
        'valueSchema',
        'variantDefSchema',
        'variantStylesSchema',
        'isVariantValue',
        'styledAxes',
        'variantStyleOf',
        'bindRefOf',
        'isValidEventName',
        'sampleProblem',
        'SAMPLE_MAX_JSON_LENGTH',
        'SAMPLE_MAX_KEY_LENGTH',
        'SAMPLE_MAX_KEYS',
        'SAMPLE_MAX_ROWS',
        'SAMPLE_MAX_STRING_LENGTH',
        'CHANGE_SET_IDLE_MS',
        'clipEventLabel',
        'EVENT_LABEL_MAX',
        'groupChangeSets',
        'isStructuralOp',
        'opImpact',
        'opTypesLabel',
        'STRUCTURAL_OP_TYPES',
      ].sort(),
    );
  });

  it('works end to end through the public API: create, edit, undo, parse', () => {
    const doc = entry.createEmptyDocument({ idGenerator: entry.createSequentialIdGenerator() });
    const { doc: edited, inverses } = entry.applyOps(doc, [
      { t: 'setToken', name: 'color.primary', value: { type: 'color', value: '#36f' } },
      { t: 'setStyle', id: 'n_1', patch: { background: { token: 'color.primary' } } },
    ]);
    expect(entry.tokenUsages(edited, 'color.primary')).toEqual([
      { nodeId: 'n_1', path: ['style', 'background'] },
    ]);
    expect(entry.parseDocument(JSON.parse(JSON.stringify(edited)))).toEqual({
      ok: true,
      doc: edited,
    });
    expect(entry.applyOps(edited, inverses).doc).toStrictEqual(doc);
  });
});
