// Test pack "beta" (T4.1), written by hand in the shape the pack builder
// emits. Its look comes from pack.css, which the runtime adds as a
// <style data-lc-pack="beta">. Its sha256 is computed by the tests.
const React = globalThis.__LINKLY_SHARED__['react'];
const h = React.createElement;

function BetaBadge({ label }) {
  return h('span', { className: 'beta-badge', 'data-beta-badge': '' }, label);
}

function BetaNote({ text }) {
  return h('p', { className: 'beta-note', 'data-beta-note': '' }, text);
}

export const linklyExports = {
  'beta-lib#BetaBadge': BetaBadge,
  'beta-lib#BetaNote': BetaNote,
};
