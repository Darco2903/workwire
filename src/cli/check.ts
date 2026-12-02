import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compiledPath, sourcePaths } from '../node/worker-path.ts';

export interface MissingWorker {
  /** Absolute path of the file containing the URL. */
  file: string;
  /** 1-based position of the path's opening quote. */
  line: number;
  column: number;
  /** The path as written, without query or hash. */
  path: string;
  /** Its tsc twins (`.ts` ↔ `.js`), also not found. */
  alsoTried: string[];
}

export interface CheckResult {
  /** Number of worker paths checked. */
  checked: number;
  missing: MissingWorker[];
}

const SOURCE_FILE = /\.(?:[mc]?[jt]sx?|vue|svelte)$/;
const DECLARATION_FILE = /\.d\.[mc]?ts$/;
/** Files whose code is in <script> blocks, the rest being markup. */
const COMPONENT_FILE = /\.(?:vue|svelte)$/;

/**
 * A literal worker URL in one of the forms bundlers detect. Group 1 is the
 * opening quote, group 2 the path.
 */
const WORKER_URL =
  /\b(?:new\s+(?:Shared)?Worker|createWorker|resolveWorkerUrl)\s*\(\s*new\s+URL\s*\(\s*(['"`])([^'"`\n]*)\1\s*,\s*import\.meta\.url\s*\)/dg;

/**
 * Check that every literal relative worker URL in `paths` (files or
 * directories) points to a file that exists, or to its tsc twin.
 */
export function checkWorkerPaths(paths: readonly string[]): CheckResult {
  const result: CheckResult = { checked: 0, missing: [] };
  for (const file of paths.flatMap((path) => sourceFiles(resolve(path)))) checkFile(file, result);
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

function checkFile(file: string, result: CheckResult): void {
  const source = readFileSync(file, 'utf8');
  const { code, skeleton } = blank(COMPONENT_FILE.test(file) ? scriptBlocks(source) : source);
  const base = pathToFileURL(file);
  for (const match of code.matchAll(WORKER_URL)) {
    // Starts inside a string: it's text (an example, generated code), not a call.
    if (skeleton[match.index] === ' ') continue;
    const written = match[2]!;
    const path = written.replace(/[?#].*/, '');
    // Paths built at runtime, root-relative paths (bundler-specific) and other schemes can't be checked.
    if (written.includes('${') || !/^\.\.?\//.test(path)) continue;

    result.checked++;
    const twins = [compiledPath(path), ...sourcePaths(path)].filter((twin) => twin !== undefined);
    if ([path, ...twins].some((candidate) => isFile(fileURLToPath(new URL(candidate, base))))) continue;

    const { line, column } = position(code, match.indices![1]![0]);
    result.missing.push({ file, line, column, path, alsoTried: twins });
  }
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function position(text: string, index: number): { line: number; column: number } {
  const before = text.slice(0, index);
  const lineStart = before.lastIndexOf('\n') + 1;
  return { line: before.split('\n').length, column: index - lineStart + 1 };
}

const spaces = (text: string) => text.replace(/[^\n]/g, ' ');

/**
 * A .vue / .svelte file with everything outside its <script> blocks replaced by
 * spaces, so markup (`src/*.ts`, `don't`) isn't read as JS. Blocks inside
 * <!-- --> stay blank. Line breaks are kept, so positions match `source`.
 */
function scriptBlocks(source: string): string {
  const parts: string[] = [];
  // Attribute values may contain `>`: <script setup lang="ts" generic="T extends Foo<Bar>">
  const open = /<!--|<script\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  let done = 0; // source[0, done) is in `parts`
  for (let match = open.exec(source); match; match = open.exec(source)) {
    const comment = match[0] === '<!--';
    const start = match.index + match[0].length;
    const close = comment ? /-->/g : /<\/script/gi;
    close.lastIndex = start;
    const end = close.exec(source)?.index ?? source.length;
    parts.push(spaces(source.slice(done, comment ? end : start)));
    if (!comment) parts.push(source.slice(start, end));
    done = open.lastIndex = end;
  }
  parts.push(spaces(source.slice(done)));
  return parts.join('');
}

/**
 * `code`: `source` with comments replaced by spaces.
 * `skeleton`: the same, with string contents also replaced (quotes kept).
 * Line breaks are kept, so positions match `source` in both.
 */
function blank(source: string): { code: string; skeleton: string } {
  const code: string[] = [];
  const skeleton: string[] = [];
  let i = 0;
  while (i < source.length) {
    const char = source[i]!;
    let end = i + 1;
    if (char === '/' && (source[i + 1] === '/' || source[i + 1] === '*')) {
      const block = source[i + 1] === '*';
      end = block ? source.indexOf('*/', i + 2) : source.indexOf('\n', i);
      end = end === -1 ? source.length : block ? end + 2 : end;
      const blanked = spaces(source.slice(i, end));
      code.push(blanked);
      skeleton.push(blanked);
    } else if (char === "'" || char === '"' || char === '`') {
      end = stringEnd(source, i);
      const literal = source.slice(i, end);
      code.push(literal);
      skeleton.push(char + spaces(literal.slice(1)));
    } else {
      code.push(char);
      skeleton.push(char);
    }
    i = end;
  }
  return { code: code.join(''), skeleton: skeleton.join('') };
}

/** Index just past the string literal starting at `start`. A quoted string can't span lines. */
function stringEnd(source: string, start: number): number {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i];
    if (char === '\\') i++;
    else if (char === quote) return i + 1;
    else if (char === '\n' && quote !== '`') return i;
  }
  return source.length;
}
