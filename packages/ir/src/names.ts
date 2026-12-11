// Name rules shared by the ops, the variant checks and validateDocument.

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const RESERVED = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends ' +
    'false finally for function if import in instanceof new null return super switch this throw ' +
    'true try typeof var void while with yield let static implements interface package private ' +
    'protected public await arguments eval undefined NaN Infinity'
  ).split(' '),
);

/** A JS identifier usable as a prop name (`onCreate`), excluding reserved words. */
export function isValidHandlerName(name: string): boolean {
  return IDENTIFIER.test(name) && !RESERVED.has(name);
}

/**
 * Names a component prop cannot take on top of the handler rules: React keeps
 * `key` and `ref` for itself, generated components do not pass `children`,
 * `className` or `style` through as plain values, and generated code reads
 * `props.<name>`, which for an `Object.prototype` member gives the inherited
 * value when the prop is not passed. A literal list, so browser and server agree.
 */
const RESERVED_PROP_NAMES = new Set([
  'key',
  'ref',
  'children',
  'className',
  'style',
  '__proto__',
  'prototype',
  'constructor',
  'toString',
  'toLocaleString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

/**
 * A name a component can expose a value under (`title`). An event handler
 * name must pass it too: the handler becomes a prop of the generated view.
 */
export function isValidPropName(name: string): boolean {
  return isValidHandlerName(name) && !RESERVED_PROP_NAMES.has(name);
}

const EVENT_NAME = /^on[A-Z][A-Za-z0-9]*$/;

/** An event key of `node.events`: `on` and a capital letter, then letters and digits (`onClick`). */
export function isValidEventName(name: string): boolean {
  return EVENT_NAME.test(name);
}
