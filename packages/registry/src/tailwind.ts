/** `3`, `v3.4`, `^3.4.0`, `~3.4`, `3.x`, `=4.0.0-beta.1`: one version or one-major range. */
const ONE_MAJOR = /^(?:\^|~|=)?\s*v?(\d+)(?:\.(?:\d+|x|\*)){0,2}(?:-[0-9A-Za-z.-]+)?$/;

/** The majors `range` names, one per `||` part, or undefined when a part cannot be read. */
function majorsOf(range: string): number[] | undefined {
  const majors: number[] = [];
  for (const part of range.split('||')) {
    const match = ONE_MAJOR.exec(part.trim());
    if (match === null) return undefined;
    majors.push(Number(match[1]));
  }
  return majors;
}

/** Whether `range` names its majors, so tailwindMajorWarning can compare it (`latest` and `>=3` do not). */
export const hasTailwindMajor = (range: string): boolean => majorsOf(range) !== undefined;

/**
 * What to tell the user when a source's `tailwindcss` range is on another
 * major than the shadcn pack's Tailwind (`packVersion`, exact), or undefined
 * when they match or the range names no single major (`latest`, `workspace:*`, `>=3`).
 */
export function tailwindMajorWarning(range: string, packVersion: string): string | undefined {
  const source = majorsOf(range);
  const pack = majorsOf(packVersion)?.[0];
  if (source === undefined || pack === undefined || source.includes(pack)) return undefined;
  return `이 소스는 Tailwind ${source[0]}을 씁니다. shadcn 팩은 Tailwind ${pack}로 따로 컴파일합니다`;
}
