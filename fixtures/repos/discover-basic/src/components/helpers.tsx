// Exports that are not components: a lowercase function, constants, and a
// capitalised function with two parameters.
export function formatLabel(text: string) {
  return text.trim();
}

export const SIZES = ['sm', 'md', 'lg'];

export const MaxCount = 10;

export function Compare(a: string, b: string) {
  return a.localeCompare(b);
}
