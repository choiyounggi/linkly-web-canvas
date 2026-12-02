import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cruise, type ICruiseResult, type IViolation } from 'dependency-cruiser';
import extractDepcruiseOptions from 'dependency-cruiser/config-utl/extract-depcruise-options';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONFIG = join(ROOT, '.dependency-cruiser.cjs');
const FIXTURES = join(ROOT, 'fixtures', 'boundary');

interface CruiseOutcome {
  violations: IViolation[];
  modulesCruised: number;
}

async function cruiseAt(baseDir: string, targets: string[]): Promise<CruiseOutcome> {
  const options = await extractDepcruiseOptions(CONFIG);
  const reporterOutput = await cruise(targets, { ...options, baseDir, validate: true });
  const result = reporterOutput.output as ICruiseResult;
  return {
    violations: result.summary.violations,
    modulesCruised: result.summary.totalCruised,
  };
}

function topLevelDirs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

/** Each fail fixture and the rule that must catch it. */
const FAIL_CASES: Record<string, string> = {
  'ir-imports-renderer': 'ir-allowed-deps',
  'editor-imports-importer': 'editor-allowed-deps',
  'app-imports-app': 'no-cross-app-import',
  'package-imports-app': 'no-package-imports-app',
  circular: 'no-circular',
  'ir-imports-node-builtin': 'ir-external-only-zod',
};

describe('dependency boundaries', () => {
  it('has an expectation for every fail fixture on disk', () => {
    expect(topLevelDirs(join(FIXTURES, 'fail')).sort()).toEqual(Object.keys(FAIL_CASES).sort());
  });

  it.each(Object.entries(FAIL_CASES))(
    'fail fixture "%s" is reported by rule %s',
    async (fixture, rule) => {
      const baseDir = join(FIXTURES, 'fail', fixture);
      const { violations, modulesCruised } = await cruiseAt(baseDir, topLevelDirs(baseDir));
      expect(modulesCruised).toBeGreaterThan(0);
      expect(violations.length).toBeGreaterThanOrEqual(1);
      expect(violations.map((v) => v.rule.name)).toContain(rule);
    },
  );

  it('pass fixture (every allowed edge, incl. intra-package) has 0 violations', async () => {
    const baseDir = join(FIXTURES, 'pass');
    const { violations, modulesCruised } = await cruiseAt(baseDir, ['packages', 'apps']);
    // 11 workspace entries + packages/ir/src/node.ts: proves the cruise selected the tree.
    expect(modulesCruised).toBe(12);
    expect(violations).toEqual([]);
  });

  it('real packages/ and apps/ trees have 0 violations', async () => {
    const { violations, modulesCruised } = await cruiseAt(ROOT, ['packages', 'apps']);
    expect(modulesCruised).toBeGreaterThan(20);
    expect(violations).toEqual([]);
  });

  it('rejects a config file that does not exist', async () => {
    await expect(
      extractDepcruiseOptions(join(ROOT, 'missing.dependency-cruiser.cjs')),
    ).rejects.toThrow();
  });
});
