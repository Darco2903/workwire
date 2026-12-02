import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compiledPath, sourcePaths } from '../node/worker-path.ts';
import { createAliasResolver, isFile, type AliasResolver } from './aliases.ts';
import { blank, scriptBlocks } from './source.ts';

export interface WorkerUrl {
  /** Absolute path of the file containing the URL. */
  file: string;
  /** 1-based position of the path's opening quote. */
  line: number;
  column: number;
  /** The path as written, without query or hash. */
  path: string;
}

/**
 * - `missing`: a relative path with no file there, nor at its tsc twins (`alsoTried`, as written).
 * - `missing-alias`: a tsconfig alias; none of the files it maps to exists (`tried`: absolute, with their twins).
 * - `no-path`: `#…` or `?…`, kept in `path`. It has no file path, so it points to the calling module itself.
 * - `unchecked`: not relative, and no tsconfig alias matches it. Not an error.
 */
export type Finding = WorkerUrl &
  (
    | { kind: 'missing'; alsoTried: string[] }
    | { kind: 'missing-alias'; tried: string[] }
    | { kind: 'no-path' }
    | { kind: 'unchecked' }
  );

export interface CheckResult {
  /** Number of worker paths checked (all but `unchecked` ones). */
  checked: number;
  /** In file order. */
  findings: Finding[];
}

const SOURCE_FILE = /\.(?:[mc]?[jt]sx?|vue|svelte)$/;
const DECLARATION_FILE = /\.d\.[mc]?ts$/;
/** Files whose code is in <script> blocks, the rest being markup. */
const COMPONENT_FILE = /\.(?:vue|svelte)$/;
const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i;

/**
 * A literal worker URL in one of the forms bundlers detect. Group 1 is the
 * opening quote, group 2 the path.
 */
const WORKER_URL =
  /\b(?:new\s+(?:Shared)?Worker|createWorker|resolveWorkerUrl)\s*\(\s*new\s+URL\s*\(\s*(['"`])([^'"`\n]*)\1\s*,\s*import\.meta\.url\s*\)/dg;

/**
 * Check that every literal worker URL in `paths` (files or directories) points
 * to a file that exists, or to its tsc twin. Relative paths are resolved from
 * their file, others through tsconfig `paths`.
 */
export function checkWorkerPaths(paths: readonly string[]): CheckResult {
  const result: CheckResult = { checked: 0, findings: [] };
  const aliases = createAliasResolver();
  for (const file of paths.flatMap((path) => sourceFiles(resolve(path)))) checkFile(file, result, aliases);
  return result;
}

/** `path` itself if it is a file, otherwise the source files under it (skipping node_modules and dot-directories). */
function sourceFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const child = join(path, entry.name);
      if (entry.isDirectory()) {
        return entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : sourceFiles(child);
      }
      return entry.isFile() && SOURCE_FILE.test(entry.name) && !DECLARATION_FILE.test(entry.name) ? [child] : [];
    });
}

function checkFile(file: string, result: CheckResult, aliases: AliasResolver): void {
  const source = readFileSync(file, 'utf8');
  const { code, skeleton } = blank(COMPONENT_FILE.test(file) ? scriptBlocks(source) : source);
  const base = pathToFileURL(file);
  for (const match of code.matchAll(WORKER_URL)) {
    // Starts inside a string: it's text (an example, generated code), not a call.
    if (skeleton[match.index] === ' ') continue;
    const written = match[2]!;
    const path = written.replace(/[?#].*/, '');
    // Paths built at runtime, root-relative paths (bundler-specific) and other schemes can't be checked.
    if (written.includes('${') || path.startsWith('/') || URL_SCHEME.test(path)) continue;

    const url = { file, ...position(code, match.indices![1]![0]), path };
    if (path === '') {
      result.checked++;
      result.findings.push({ ...url, path: written, kind: 'no-path' });
    } else if (/^\.\.?\//.test(path)) {
      result.checked++;
      const alsoTried = twins(path);
      if (![path, ...alsoTried].some((candidate) => isFile(fileURLToPath(new URL(candidate, base))))) {
        result.findings.push({ ...url, kind: 'missing', alsoTried });
      }
    } else {
      const files = aliases(path, file);
      if (files === undefined) {
        result.findings.push({ ...url, kind: 'unchecked' });
        continue;
      }
      result.checked++;
      const tried = files.flatMap((aliased) => [aliased, ...twins(aliased)]);
      if (!tried.some((candidate) => isFile(candidate))) result.findings.push({ ...url, kind: 'missing-alias', tried });
    }
  }
}

/** `./x.ts` → `['./x.js']`, `./x.js` → `['./x.ts', './x.tsx']`: the other side of tsc. */
function twins(path: string): string[] {
  return [compiledPath(path), ...sourcePaths(path)].filter((twin) => twin !== undefined);
}

function position(text: string, index: number): { line: number; column: number } {
  const before = text.slice(0, index);
  const lineStart = before.lastIndexOf('\n') + 1;
  return { line: before.split('\n').length, column: index - lineStart + 1 };
}
