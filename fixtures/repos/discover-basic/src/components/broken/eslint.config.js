// Broken.tsx has a syntax error on purpose (packages/importer tests read it),
// so ESLint, which looks up the nearest config per file, skips this folder.
export default [{ ignores: ['**'] }];
