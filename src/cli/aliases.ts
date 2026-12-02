import { readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { blank } from './source.ts';

/** The files a non-relative worker path maps to, or `undefined` if no alias matches it. */
export type AliasResolver = (path: string, fromFile: string) => string[] | undefined;

/** A tsconfig's `compilerOptions.paths`, `extends` applied. Substitutions are relative to `base`. */
interface PathsTable {
  base: string;
  paths: Record<string, unknown>;
}

type Json = Record<string, unknown>;

export function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

/**
 * Resolve paths like `@/x.worker.ts` or `$lib/x.worker.ts` with the `paths` of
 * the nearest tsconfig.json, or of the projects it references (solution-style
 * configs, as create-vite and create-vue generate). Each config is read once.
 */
export function createAliasResolver(): AliasResolver {
  const configs = new Map<string, Json | undefined>();
  const nearest = new Map<string, string | undefined>();
  const tables = new Map<string, PathsTable[]>();

  function read(file: string): Json | undefined {
    if (!configs.has(file)) configs.set(file, readJsonc(file));
    return configs.get(file);
  }

  /** The tsconfig.json in `dir` or the closest parent directory. */
  function nearestConfig(dir: string): string | undefined {
    if (!nearest.has(dir)) {
      const own = join(dir, 'tsconfig.json');
      const parent = dirname(dir);
      nearest.set(dir, isFile(own) ? own : parent === dir ? undefined : nearestConfig(parent));
    }
    return nearest.get(dir);
  }

  /**
   * `paths` and `baseUrl` of `file`, its own options overriding those it extends.
   * Without `baseUrl`, `paths` is relative to the config that sets it.
   */
  function options(file: string, ancestors: ReadonlySet<string>): { paths?: PathsTable; baseUrl?: string } {
    const config = ancestors.has(file) ? undefined : read(file);
    if (!config) return {};
    const dir = dirname(file);
    const result: { paths?: PathsTable; baseUrl?: string } = {};
    const bases = Array.isArray(config.extends) ? config.extends : [config.extends];
    for (const base of bases) {
      const baseFile = typeof base === 'string' ? extendedConfig(base, dir) : undefined;
      if (baseFile) Object.assign(result, options(baseFile, new Set([...ancestors, file])));
    }
    const own = isJson(config.compilerOptions) ? config.compilerOptions : {};
    if (isJson(own.paths)) result.paths = { base: dir, paths: own.paths };
    if (typeof own.baseUrl === 'string') result.baseUrl = resolve(dir, own.baseUrl);
    return result;
  }

  function pathsTable(file: string): PathsTable | undefined {
    const { paths, baseUrl } = options(file, new Set());
    return paths && { base: baseUrl ?? paths.base, paths: paths.paths };
  }

  /** `file`'s own table first, then those of the projects it references. */
  function tablesOf(file: string): PathsTable[] {
    let found = tables.get(file);
    if (!found) {
      const references = read(file)?.references;
      const referenced = (Array.isArray(references) ? references : []).map((reference) =>
        isJson(reference) && typeof reference.path === 'string'
          ? configFile(resolve(dirname(file), reference.path), false)
          : undefined,
      );
      found = [file, ...referenced].flatMap((config) => (config && pathsTable(config)) || []);
      tables.set(file, found);
    }
    return found;
  }

  return (path, fromFile) => {
    const config = nearestConfig(dirname(fromFile));
    if (config === undefined) return undefined;
    for (const table of tablesOf(config)) {
      const files = match(path, table);
      if (files) return files;
    }
    return undefined;
  };
}

/**
 * The files `path` maps to, the way tsc picks them: a key equal to `path`,
 * otherwise the `prefix*suffix` pattern with the longest matching prefix.
 */
function match(path: string, { base, paths }: PathsTable): string[] | undefined {
  let key = Object.hasOwn(paths, path) && !path.includes('*') ? path : undefined;
  let captured = '';
  if (key === undefined) {
    let longest = -1;
    for (const pattern of Object.keys(paths)) {
      const star = pattern.indexOf('*');
      // A leading `*` matches package paths too: tsc then falls back to node_modules, and a bundler
      // has no such alias. Skip it, along with exact keys (no `*`) and invalid ones (two `*`).
      if (star <= 0 || pattern.includes('*', star + 1)) continue;
      const prefix = pattern.slice(0, star);
      const suffix = pattern.slice(star + 1);
      const fits = path.length >= prefix.length + suffix.length && path.startsWith(prefix) && path.endsWith(suffix);
      if (fits && prefix.length > longest) {
        key = pattern;
        longest = prefix.length;
        captured = path.slice(prefix.length, path.length - suffix.length);
      }
    }
  }
  const substitutions = key === undefined ? undefined : paths[key];
  if (!Array.isArray(substitutions)) return undefined;
  const files = substitutions
    .filter((substitution: unknown) => typeof substitution === 'string')
    .map((substitution: string) => resolve(base, substitution.replace('*', captured)));
  return files.length ? files : undefined;
}

/** The config file an `extends` entry names: a path, or a package path under node_modules. */
function extendedConfig(name: string, dir: string): string | undefined {
  if (/^\.\.?(?:[\\/]|$)/.test(name) || isAbsolute(name)) return configFile(resolve(dir, name), true);
  for (let current = dir; ; current = dirname(current)) {
    const found = configFile(join(current, 'node_modules', name), true);
    if (found || dirname(current) === current) return found;
  }
}

/** `path` itself if it is a file, `path/tsconfig.json` if it is a directory (and `path.json`, for `extends`). */
function configFile(path: string, withJsonExtension: boolean): string | undefined {
  const candidates = [path, ...(withJsonExtension ? [`${path}.json`] : []), join(path, 'tsconfig.json')];
  return candidates.find(isFile);
}

/** A tsconfig file, which may have comments and trailing commas. `undefined` if unreadable or invalid. */
function readJsonc(file: string): Json | undefined {
  try {
    const { code, skeleton } = blank(readFileSync(file, 'utf8').replace(/^﻿/, ''));
    // Trailing commas are found in `skeleton`, so never inside a string.
    let json = '';
    let done = 0;
    for (const { index } of skeleton.matchAll(/,(?=\s*[}\]])/g)) {
      json += code.slice(done, index);
      done = index + 1;
    }
    const config: unknown = JSON.parse(json + code.slice(done));
    return isJson(config) ? config : undefined;
  } catch {
    return undefined;
  }
}

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
