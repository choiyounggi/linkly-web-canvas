// A small glob matcher for `include` patterns such as `src/components/**/*.tsx`.
// Supports `**` (any number of folders), `*` and `?` (within one path part)
// and `{a,b}` alternatives. Paths are root-relative with `/` separators.

const SPECIAL = /[.+^$()|[\]\\]/;

export function globToRegExp(pattern: string): RegExp {
  const source = pattern.replace(/^\.\//, '');
  let out = '';
  let braces = 0;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i] as string;
    if (char === '*') {
      if (source[i + 1] === '*') {
        const atStart = i === 0 || source[i - 1] === '/';
        if (atStart && source[i + 2] === '/') {
          out += '(?:[^/]+/)*';
          i += 2;
        } else if (atStart && i + 2 === source.length) {
          out += '.*';
          i += 1;
        } else {
          out += '[^/]*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (char === '?') {
      out += '[^/]';
    } else if (char === '{') {
      braces += 1;
      out += '(?:';
    } else if (char === '}' && braces > 0) {
      braces -= 1;
      out += ')';
    } else if (char === ',' && braces > 0) {
      out += '|';
    } else {
      out += SPECIAL.test(char) ? `\\${char}` : char;
    }
  }
  // An unclosed `{` would leave the expression invalid: treat the pattern as matching nothing.
  if (braces > 0) return /(?!)/;
  return new RegExp(`^${out}$`);
}

/** True when `path` matches any of `patterns`. */
export function matchesAny(path: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(path));
}
