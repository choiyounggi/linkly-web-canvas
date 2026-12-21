// A made-up "project" pack for component-register.spec.ts, written by hand in
// the shape the pack builder emits (as packages/canvas-runtime/test-packs/alpha):
// an ES module that reads React from the canvas runtime's shared global and
// exports StatusBadge in linklyExports. Its sha256 is computed by the test.
const React = globalThis.__LINKLY_SHARED__['react'];
const h = React.createElement;

function StatusBadge({ text }) {
  return h(
    'span',
    {
      'data-status-badge': '',
      style: {
        display: 'inline-block',
        padding: '2px 8px',
        borderRadius: 999,
        background: '#e7f6ec',
        color: '#0b6b2e',
      },
    },
    text,
  );
}

export const linklyExports = {
  '@/vendor/acme/src/components/StatusBadge#StatusBadge': StatusBadge,
};
