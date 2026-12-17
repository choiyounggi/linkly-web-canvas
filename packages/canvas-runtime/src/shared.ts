// The runtime's own React, handed to pack bundles: a bundle leaves out every
// SHARED_MODULES specifier and reads it from globalThis[SHARED_GLOBAL], so the
// canvas has one React (packages/registry/src/bundle.ts).
import { SHARED_GLOBAL, SHARED_MODULES } from '@linkly/registry';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import * as JsxDevRuntime from 'react/jsx-dev-runtime';
import * as JsxRuntime from 'react/jsx-runtime';

/** Typed by SHARED_MODULES, so a specifier added there and not here fails typecheck. */
export const RUNTIME_SHARED_MODULES: Readonly<Record<(typeof SHARED_MODULES)[number], unknown>> =
  Object.freeze({
    react: React,
    'react/jsx-runtime': JsxRuntime,
    'react/jsx-dev-runtime': JsxDevRuntime,
    'react-dom': ReactDOM,
    'react-dom/client': ReactDOMClient,
  });

/**
 * Puts `modules` at `target[SHARED_GLOBAL]` unless something is there already,
 * so every pack imported after this call reads the same objects.
 */
export function fillSharedModules(
  target: object = globalThis,
  modules: Readonly<Record<string, unknown>> = RUNTIME_SHARED_MODULES,
): void {
  const holder = target as Record<string, unknown>;
  if (holder[SHARED_GLOBAL] !== undefined) return;
  holder[SHARED_GLOBAL] = modules;
}
