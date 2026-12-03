const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Deep-copies arrays and plain objects and freezes every copy, so later
 * changes to the input cannot reach the result. Anything else (functions,
 * class instances) is kept by reference and left as it is. Throws a
 * TypeError naming the path when the data refers to itself.
 */
export function freezeData<T>(value: T, path = '(root)', ancestors = new Set<object>()): T {
  if (!Array.isArray(value) && !isPlainObject(value)) return value;
  if (ancestors.has(value)) throw new TypeError(`${path}: refers to itself`);
  ancestors.add(value);
  const copy = Array.isArray(value)
    ? value.map((item, index) => freezeData(item, `${path}.${index}`, ancestors))
    : Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          freezeData(item, `${path}.${key}`, ancestors),
        ]),
      );
  ancestors.delete(value);
  return Object.freeze(copy) as T;
}
