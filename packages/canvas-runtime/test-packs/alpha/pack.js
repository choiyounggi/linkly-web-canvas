// Test pack "alpha" (T4.1), written by hand in the shape the pack builder
// emits: an ES module that reads React from the canvas runtime's shared
// global and exports every component, provider and theme factory in
// linklyExports. Its sha256 is computed by the tests, never written down.
const React = globalThis.__LINKLY_SHARED__['react'];
const h = React.createElement;

const AlphaTheme = React.createContext(null);

function AlphaProvider({ theme, children }) {
  return h(
    'div',
    {
      'data-alpha-provider': '',
      'data-alpha-primary': theme?.primary ?? '',
      style: { display: 'contents' },
    },
    h(AlphaTheme.Provider, { value: theme }, children),
  );
}

function AlphaCard({ title }) {
  const theme = React.useContext(AlphaTheme);
  return h(
    'div',
    {
      'data-alpha-card': '',
      style: {
        padding: 12,
        borderRadius: 8,
        border: `2px solid ${theme?.primary ?? '#555555'}`,
      },
    },
    title,
  );
}

function createAlphaTheme(options) {
  return { primary: options.palette?.primary ?? '#3355ff' };
}

export const linklyExports = {
  'alpha-lib#AlphaCard': AlphaCard,
  'alpha-lib#AlphaProvider': AlphaProvider,
  'alpha-lib#createAlphaTheme': createAlphaTheme,
};
