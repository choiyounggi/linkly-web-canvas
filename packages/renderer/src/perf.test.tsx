// @vitest-environment jsdom
import type { CanvasNode } from '@linkly/ir';
import { cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createCssCache } from './css';
import { renderProbe } from './node-view';
import { documentOf, node, renderCanvas } from './test-helpers';

afterEach(() => {
  renderProbe.onNodeRender = null;
  cleanup();
});

const NODE_COUNT = 2000;
const GROUP_SIZE = 50;

/** A root, groups of up to 50 text leaves under it, NODE_COUNT nodes in all. */
function bigDocument() {
  const nodes: CanvasNode[] = [];
  const groups: string[] = [];
  let count = 1;
  while (count < NODE_COUNT) {
    const groupId = `g${groups.length}`;
    groups.push(groupId);
    count++;
    const leaves: string[] = [];
    while (leaves.length < GROUP_SIZE && count < NODE_COUNT) {
      const leafId = `${groupId}-t${leaves.length}`;
      leaves.push(leafId);
      nodes.push(node(leafId, { kind: 'text', text: leafId, style: { paddingTop: 4 } }));
      count++;
    }
    nodes.push(node(groupId, { children: leaves, style: { paddingTop: 8 } }));
  }
  return documentOf([node('root', { children: groups }), ...nodes]);
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] as number;
};

describe('2000-node document', () => {
  it('has exactly 2000 nodes', () => {
    expect(Object.keys(bigDocument().nodes)).toHaveLength(NODE_COUNT);
  });

  it('re-renders one NodeView and refreshes <style> within 50ms after one setStyle', () => {
    const doc = bigDocument();
    let start = performance.now();
    const canvas = renderCanvas(doc);
    const mountMs = performance.now() - start;
    expect(canvas.view.container.querySelectorAll('[data-lc-id]')).toHaveLength(NODE_COUNT);

    let renders = 0;
    renderProbe.onNodeRender = () => renders++;
    const updateMs: number[] = [];
    const rendersPerUpdate: number[] = [];
    for (let i = 0; i < 5; i++) {
      renders = 0;
      start = performance.now();
      canvas.apply([{ t: 'setStyle', id: 'g20-t10', patch: { background: `#00000${i}` } }]);
      updateMs.push(performance.now() - start);
      rendersPerUpdate.push(renders);
      expect(canvas.styleText()).toContain(`background: #00000${i}`);
    }

    const cache = createCssCache();
    cache.build(doc, 'root', '');
    const changed = {
      ...doc,
      nodes: {
        ...doc.nodes,
        'g20-t10': { ...(doc.nodes['g20-t10'] as CanvasNode), style: { opacity: 0.5 } },
      },
    };
    start = performance.now();
    cache.build(changed, 'root', '');
    const buildMs = performance.now() - start;

    console.info(
      `[perf] nodes=${NODE_COUNT} mount=${mountMs.toFixed(1)}ms ` +
        `NodeView renders per setStyle=${rendersPerUpdate.join(',')} ` +
        `update(setDocument → <style> committed) ms=${updateMs.map((ms) => ms.toFixed(2)).join(',')} ` +
        `median=${median(updateMs).toFixed(2)}ms cssBuildOnly=${buildMs.toFixed(2)}ms`,
    );
    expect(rendersPerUpdate).toEqual([1, 1, 1, 1, 1]);
    expect(median(updateMs)).toBeLessThanOrEqual(50);
  });

  it('builds CSS for an empty document without node rules', () => {
    const cache = createCssCache();
    const { css, errors } = cache.build(documentOf([]), 'root', '');
    expect(errors).toEqual([]);
    expect(css).not.toContain('.lc-');
  });
});
