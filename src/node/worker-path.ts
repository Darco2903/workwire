/** Extension of a TypeScript source → extension of the file tsc emits for it. */
const COMPILED_EXTENSIONS: Record<string, string> = { '.ts': '.js', '.mts': '.mjs', '.cts': '.cjs', '.tsx': '.js' };

/**
 * `./x.ts` → `./x.js`: the file tsc emits for a TypeScript source path,
 * or `undefined` if `path` isn't one.
 */
export function compiledPath(path: string): string | undefined {
  const match = /\.(?:m|c)?tsx?$/.exec(path);
  if (!match) return undefined;
  return path.slice(0, match.index) + COMPILED_EXTENSIONS[match[0]]!;
}

/** `./x.js` → `['./x.ts', './x.tsx']`: the TypeScript sources tsc compiles to `path`. */
export function sourcePaths(path: string): string[] {
  const match = /\.(?:m|c)?js$/.exec(path);
  if (!match) return [];
  const base = path.slice(0, match.index);
  return Object.entries(COMPILED_EXTENSIONS)
    .filter(([, js]) => js === match[0])
    .map(([ts]) => base + ts);
}
