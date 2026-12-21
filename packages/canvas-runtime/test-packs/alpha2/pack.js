// Test pack "alpha" 1.1.0 (T4.8), the next version of test-packs/alpha: AlphaCard
// no longer takes `title` and shows `heading` instead. Same shape as alpha (an
// ES module reading React from the canvas runtime's shared global). Its sha256
// is computed by the tests, never written down.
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

function AlphaCard({ heading }) {
  const theme = React.useContext(AlphaTheme);
  return h(
    'div',
    {
      'data-alpha-card': '',
      'data-alpha-version': '1.1.0',
      style: {
        padding: 12,
        borderRadius: 8,
        border: `2px solid ${theme?.primary ?? '#555555'}`,
      },
    },
    heading,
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
