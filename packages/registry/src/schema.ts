import {
  isExactVersion,
  isValidEventName,
  isValidHandlerName,
  isValidTokenName,
  sizeSchema,
} from '@linkly/ir';
import { z } from 'zod';
import type {
  ComponentManifest,
  ComponentPack,
  DataFieldType,
  PackSource,
  PropSpec,
  ProviderSpec,
  SlotSpec,
  StyleTarget,
  ThemeSpec,
  ThemeValueType,
} from './types';

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const FORBIDDEN_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const COMPONENT_NAME = /^[A-Z][A-Za-z0-9]*$/;
// JSX attribute names such as `data-testid` and `aria-label`.
const PROVIDER_PROP_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/;
/** A library's CSS variable that a design token may fill (`--primary`). */
const CSS_VAR_NAME = /^--[a-z][a-z0-9-]*$/;

const text = z.string().min(1);
const notBlank = z.string().regex(/\S/, 'must not be blank');

/** A JS identifier usable as an object key: not `__proto__`, `constructor` or `prototype`. */
export const propNameSchema = z
  .string()
  .regex(IDENTIFIER, 'must be a JS identifier')
  .refine((name) => !FORBIDDEN_NAMES.has(name), 'is a reserved name');

/** A provider prop key: a JSX attribute name (hyphens allowed), not a reserved name. */
const providerPropKeySchema = z
  .string()
  .regex(PROVIDER_PROP_KEY, 'must match ^[A-Za-z_][A-Za-z0-9_-]*$')
  .refine((name) => !FORBIDDEN_NAMES.has(name), 'is a reserved name');

export const componentNameSchema = z
  .string()
  .regex(COMPONENT_NAME, 'must be PascalCase (^[A-Z][A-Za-z0-9]*$)');

/**
 * z.record whose keys must pass `key`. zod's record skips an own `__proto__`
 * key without checking it (the prop would silently vanish), so report it here.
 */
const keyedRecord = <V extends z.ZodType>(key: z.ZodType<string>, value: V) =>
  z.preprocess(
    (input, ctx) => {
      if (typeof input === 'object' && input !== null && Object.hasOwn(input, '__proto__')) {
        ctx.addIssue({ code: 'custom', message: 'is a reserved name', path: ['__proto__'], input });
      }
      return input;
    },
    z.record(key, value),
  );

const base = {
  label: z.string().exactOptional(),
  description: z.string().exactOptional(),
};

const allowList = z.array(componentNameSchema).exactOptional();

const textSpec = z.strictObject({
  type: z.literal('text'),
  ...base,
  default: z.string().exactOptional(),
  multiline: z.boolean().exactOptional(),
});

const enumSpec = z
  .strictObject({
    type: z.literal('enum'),
    ...base,
    options: z
      .array(z.string())
      .min(1)
      .refine((options) => new Set(options).size === options.length, 'has duplicate options'),
    default: z.string().exactOptional(),
  })
  .superRefine((spec, ctx) => {
    if (spec.default !== undefined && !spec.options.includes(spec.default)) {
      ctx.addIssue({
        code: 'custom',
        path: ['default'],
        message: `${JSON.stringify(spec.default)} is not one of the options`,
      });
    }
  });

const booleanSpec = z.strictObject({
  type: z.literal('boolean'),
  ...base,
  default: z.boolean().exactOptional(),
});

const numberSpec = z
  .strictObject({
    type: z.literal('number'),
    ...base,
    default: z.number().exactOptional(),
    min: z.number().exactOptional(),
    max: z.number().exactOptional(),
    step: z.number().positive().exactOptional(),
  })
  .superRefine((spec, ctx) => {
    const { min, max } = spec;
    if (min !== undefined && max !== undefined && min > max) {
      ctx.addIssue({ code: 'custom', path: ['min'], message: `min ${min} is above max ${max}` });
    }
    if (spec.default === undefined) return;
    if (min !== undefined && spec.default < min) {
      ctx.addIssue({ code: 'custom', path: ['default'], message: `is below min ${min}` });
    }
    if (max !== undefined && spec.default > max) {
      ctx.addIssue({ code: 'custom', path: ['default'], message: `is above max ${max}` });
    }
  });

const slotSpec = z.strictObject({ type: z.literal('slot'), ...base, allow: allowList });

const eventSpec = z.strictObject({ type: z.literal('event'), ...base, signature: notBlank });

const dataFieldType = z.enum(['string', 'number', 'boolean']) satisfies z.ZodType<DataFieldType>;

const dataSpec = z.strictObject({
  type: z.literal('data'),
  ...base,
  shape: z.enum(['array', 'object']),
  fields: keyedRecord(propNameSchema, dataFieldType).exactOptional(),
  fieldsFrom: propNameSchema.exactOptional(),
});

export const propSpecSchema: z.ZodType<PropSpec> = z.discriminatedUnion('type', [
  textSpec,
  enumSpec,
  booleanSpec,
  numberSpec,
  slotSpec,
  eventSpec,
  dataSpec,
]);

const slotSchema: z.ZodType<SlotSpec> = z.strictObject({ allow: allowList });

const styleTarget = z.enum([
  'className',
  'sx',
  'style',
  'wrapper',
]) satisfies z.ZodType<StyleTarget>;

export const componentManifestSchema: z.ZodType<ComponentManifest> = z
  .strictObject({
    name: componentNameSchema,
    label: notBlank.exactOptional(),
    category: notBlank,
    importPath: notBlank,
    exportName: z.string().regex(IDENTIFIER, 'must be a JS identifier').exactOptional(),
    props: keyedRecord(propNameSchema, propSpecSchema),
    slots: keyedRecord(propNameSchema, slotSchema).exactOptional(),
    style: z.strictObject({ target: styleTarget }),
    defaultSize: z.strictObject({ width: sizeSchema, height: sizeSchema }),
    canHaveChildren: z.boolean(),
    description: z.string().exactOptional(),
  })
  .superRefine((manifest, ctx) => {
    // Generated code passes props and slots as one set of JSX attributes.
    for (const name of Object.keys(manifest.slots ?? {})) {
      if (Object.hasOwn(manifest.props, name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['slots', name],
          message: `${JSON.stringify(name)} is also a prop`,
        });
      }
    }
    for (const [name, spec] of Object.entries(manifest.props)) {
      // node.events keys follow the IR's rule (setEvent refuses any other), so an event
      // prop named otherwise could never be wired.
      if (spec.type === 'event' && !isValidEventName(name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['props', name],
          message: 'an event prop is named on + a capital letter (onClick)',
        });
      }
      if (spec.type !== 'data' || spec.fieldsFrom === undefined) continue;
      const from = spec.fieldsFrom;
      const target = Object.hasOwn(manifest.props, from) ? manifest.props[from] : undefined;
      const problem =
        from === name
          ? 'names the prop itself'
          : target?.type !== 'data' || target.shape !== 'array'
            ? `${JSON.stringify(from)} is not an array data prop of this component`
            : target.fields?.['key'] !== 'string'
              ? `${JSON.stringify(from)} has no key: 'string' field`
              : undefined;
      if (problem !== undefined) {
        ctx.addIssue({ code: 'custom', path: ['props', name, 'fieldsFrom'], message: problem });
      }
    }
  });

/** A name generated code imports or writes as-is: a JS identifier that is not a reserved word (`default`, `class`). */
const bindingNameSchema = z
  .string()
  .refine(isValidHandlerName, 'must be a JS identifier that is not a reserved word');

const providerSchema: z.ZodType<ProviderSpec> = z
  .strictObject({
    importPath: notBlank,
    exportName: bindingNameSchema,
    props: keyedRecord(providerPropKeySchema, z.unknown()).exactOptional(),
    themeProp: propNameSchema
      .refine(isValidHandlerName, 'must not be a reserved word')
      .refine((name) => name !== 'children', 'children is where the app goes')
      .exactOptional(),
  })
  .superRefine((provider, ctx) => {
    if (
      provider.themeProp !== undefined &&
      Object.hasOwn(provider.props ?? {}, provider.themeProp)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['themeProp'],
        message: `${JSON.stringify(provider.themeProp)} is also a key of props`,
      });
    }
  });

const THEME_PATH_MAX = 6;

/** `toString`, `valueOf`, `__proto__`, …: a theme step named so would reach the inherited member. */
const OBJECT_MEMBERS = new Set(Object.getOwnPropertyNames(Object.prototype));

/** A dot path into a theme object: 1 to 6 JS identifiers, none a reserved name or an Object.prototype member. */
const themePathSchema = z.string().refine((path) => {
  const parts = path.split('.');
  return (
    parts.length <= THEME_PATH_MAX &&
    parts.every(
      (part) => IDENTIFIER.test(part) && !FORBIDDEN_NAMES.has(part) && !OBJECT_MEMBERS.has(part),
    )
  );
}, `must be 1 to ${THEME_PATH_MAX} JS identifiers joined by dots, none an Object.prototype member`);

/** The design token that fills a theme field or CSS variable, and the kind it takes. */
const tokenTargetSchema = z.strictObject({
  token: z.string().refine(isValidTokenName, 'must be a design token name'),
  type: z.enum(['color', 'number', 'string']) satisfies z.ZodType<ThemeValueType>,
});

export const themeSpecSchema: z.ZodType<ThemeSpec> = z
  .strictObject({
    factory: z
      .strictObject({
        importPath: notBlank,
        exportName: bindingNameSchema,
      })
      .exactOptional(),
    map: keyedRecord(themePathSchema, tokenTargetSchema),
  })
  .superRefine((spec, ctx) => {
    // `a.b` and `a.b.c` cannot both be set: one is a value, the other needs an object there.
    const paths = Object.keys(spec.map);
    for (const path of paths) {
      const inner = paths.find((other) => other.startsWith(`${path}.`));
      if (inner !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['map', path],
          message: `${JSON.stringify(path)} is the start of ${JSON.stringify(inner)}`,
        });
      }
    }
  });

/** Files a pack may put at the generated project's root. */
const ROOT_SOURCE_FILES = new Set(['components.json', 'postcss.config.mjs']);
// A path under the generated project's src/: no `.` or `..` segment.
const SOURCE_PATH = /^src\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_.-]+)*\.(tsx|ts|css)$/;

/** Whether `path` may be a key of `PackSource.files`. */
export const isSourcePath = (path: string): boolean =>
  ROOT_SOURCE_FILES.has(path) ||
  (SOURCE_PATH.test(path) && path.split('/').every((part) => part !== '.' && part !== '..'));

const packSourceSchema: z.ZodType<PackSource> = z
  .strictObject({
    files: keyedRecord(z.string(), text),
    always: z.array(z.string()).exactOptional(),
    globalCss: z.array(z.string()).exactOptional(),
  })
  .superRefine((source, ctx) => {
    for (const path of Object.keys(source.files)) {
      if (!isSourcePath(path)) {
        ctx.addIssue({
          code: 'custom',
          path: ['files', path],
          message: `${JSON.stringify(path)} is not a src/ .tsx, .ts or .css path, components.json or postcss.config.mjs`,
        });
      }
    }
    for (const [index, path] of (source.always ?? []).entries()) {
      if (!Object.hasOwn(source.files, path)) {
        ctx.addIssue({
          code: 'custom',
          path: ['always', index],
          message: `${JSON.stringify(path)} is not in files`,
        });
      }
    }
    // Case-insensitive file systems (macOS, Windows) and zips: one file each, and no file named like a folder.
    const byFolded = new Map<string, string>();
    for (const path of Object.keys(source.files)) {
      const folded = path.toLowerCase();
      const same = byFolded.get(folded);
      if (same !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['files', path],
          message: `${JSON.stringify(path)} and ${JSON.stringify(same)} differ only in case`,
        });
      }
      byFolded.set(folded, path);
    }
    for (const [folded, path] of byFolded) {
      const inside = [...byFolded].find(([other]) => other.startsWith(`${folded}/`));
      if (inside !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['files', path],
          message: `${JSON.stringify(path)} is a file and the folder of ${JSON.stringify(inside[1])}`,
        });
      }
    }
    for (const [index, path] of (source.globalCss ?? []).entries()) {
      if (!path.endsWith('.css') || !Object.hasOwn(source.files, path)) {
        ctx.addIssue({
          code: 'custom',
          path: ['globalCss', index],
          message: `${JSON.stringify(path)} is not a .css file in files`,
        });
      }
    }
  });

const EXACT_VERSION_TEXT = 'is not an exact version such as 1.2.3 (no range or tag)';

export const componentPackSchema: z.ZodType<ComponentPack> = z
  .strictObject({
    id: z.string().regex(/^\S+$/, 'must be non-empty without spaces'),
    version: z.string().refine(isExactVersion, EXACT_VERSION_TEXT),
    components: z.array(
      z.strictObject({ component: z.unknown(), manifest: componentManifestSchema }),
    ),
    providers: z.array(providerSchema).exactOptional(),
    dependencies: keyedRecord(text, text),
    theme: themeSpecSchema.exactOptional(),
    cssVars: keyedRecord(
      z.string().regex(CSS_VAR_NAME, `must match ${CSS_VAR_NAME.source}`),
      tokenTargetSchema,
    ).exactOptional(),
    source: packSourceSchema.exactOptional(),
  })
  .superRefine((pack, ctx) => {
    for (const [name, version] of Object.entries(pack.dependencies)) {
      if (!isExactVersion(version)) {
        ctx.addIssue({
          code: 'custom',
          path: ['dependencies', name],
          message: `${name} ${JSON.stringify(version)} ${EXACT_VERSION_TEXT}`,
        });
      }
    }
    if (pack.theme !== undefined) return;
    for (const [index, provider] of (pack.providers ?? []).entries()) {
      if (provider.themeProp !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['providers', index, 'themeProp'],
          message: 'the pack has no theme to pass',
        });
      }
    }
  });

/** `props.size.default: "xl" is not one of the options` — every issue, `; `-separated. */
export function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
}
