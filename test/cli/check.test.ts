// `workwire check`, run the way a package manager runs it: the built `bin` from
// package.json, made executable and started through its shebang.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url)); // package built by global-setup
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { bin?: Record<string, string> };

const projects: string[] = [];
afterAll(() => {
  for (const dir of projects) rmSync(dir, { recursive: true, force: true });
});

/** A temp project with the given files (path → content). */
function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'workwire-check-'));
  projects.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

function run(cwd: string, ...args: string[]) {
  const bin = pkg.bin?.workwire;
  expect(bin, 'package.json bin.workwire').toBeTypeOf('string');
  const file = join(root, bin!);
  chmodSync(file, 0o755); // what npm / pnpm do when they install a bin
  const result = spawnSync(file, args, { cwd, encoding: 'utf8' });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('workwire check', () => {
  it('reports a worker path that does not exist', () => {
    const dir = project({
      'src/main.ts': [
        "import { createWorker } from '@darco2903/workwire';",
        '',
        "export const worker = createWorker(new URL('./typo.worker.ts', import.meta.url));",
      ].join('\n'),
      'src/math.worker.ts': '',
    });
    const { code, stderr } = run(dir, 'check', 'src');
    expect(stderr.split('\n')).toEqual([
      'src/main.ts:3:44  worker file not found: ./typo.worker.ts (also tried ./typo.worker.js)',
      'workwire check: 1 of 1 worker path not found',
      '',
    ]);
    expect(code).toBe(1);
  });

  it('accepts existing files and their tsc twins in both directions', () => {
    const dir = project({
      'src/main.ts': [
        "new Worker(new URL('./a.worker.ts', import.meta.url));",
        "new Worker(new URL('./b.worker.ts', import.meta.url));",
        "new Worker(new URL('./c.worker.js', import.meta.url));",
        "new Worker(new URL('./d.worker.mjs', import.meta.url));",
        "new Worker(new URL('../lib/e.worker.ts', import.meta.url));",
      ].join('\n'),
      'src/a.worker.ts': '',
      'src/b.worker.js': '', // only the compiled file: running from tsc output
      'src/c.worker.ts': '', // only the source, URL written with .js
      'src/d.worker.mts': '',
      'lib/e.worker.ts': '',
    });
    const { code, stdout, stderr } = run(dir, 'check', 'src');
    expect(stderr).toBe('');
    expect(stdout).toBe('workwire check: 5 worker paths found\n');
    expect(code).toBe(0);
  });

  it('checks every worker call form, quote style and line layout', () => {
    const dir = project({
      'main.ts': [
        "new Worker(new URL('./missing-1.ts', import.meta.url));",
        'new SharedWorker(new URL("./missing-2.ts", import.meta.url), { type: "module" });',
        'createWorker(new URL(`./missing-3.ts`, import.meta.url));',
        'resolveWorkerUrl(',
        "  new URL('./missing-4.js', import.meta.url),",
        ');',
      ].join('\n'),
    });
    const { code, stderr } = run(dir, 'check', 'main.ts');
    expect(stderr.split('\n')).toEqual([
      'main.ts:1:20  worker file not found: ./missing-1.ts (also tried ./missing-1.js)',
      'main.ts:2:26  worker file not found: ./missing-2.ts (also tried ./missing-2.js)',
      'main.ts:3:22  worker file not found: ./missing-3.ts (also tried ./missing-3.js)',
      'main.ts:5:11  worker file not found: ./missing-4.js (also tried ./missing-4.ts, ./missing-4.tsx)',
      'workwire check: 4 of 4 worker paths not found',
      '',
    ]);
    expect(code).toBe(1);
  });

  it('skips comments, but not code after a `//` inside a string', () => {
    const dir = project({
      'main.ts': [
        "// new Worker(new URL('./line-comment.ts', import.meta.url));",
        '/*',
        "new Worker(new URL('./block-comment.ts', import.meta.url));",
        '*/',
        '/**',
        " * createWorker(new URL('./jsdoc.ts', import.meta.url))",
        ' */',
        "const site = 'https://example.com'; new Worker(new URL('./missing.ts', import.meta.url));",
      ].join('\n'),
    });
    const { code, stderr } = run(dir, 'check', 'main.ts');
    expect(stderr.split('\n')).toEqual([
      'main.ts:8:56  worker file not found: ./missing.ts (also tried ./missing.js)',
      'workwire check: 1 of 1 worker path not found',
      '',
    ]);
    expect(code).toBe(1);
  });

  it('skips worker calls that are only text inside a string', () => {
    const dir = project({
      'main.ts': [
        `const example = "new Worker(new URL('./in-a-string.ts', import.meta.url))";`,
        'const doc = `',
        "  createWorker(new URL('./in-a-template.ts', import.meta.url))",
        '`;',
        "new Worker(new URL('./missing.ts', import.meta.url));",
      ].join('\n'),
    });
    const { code, stderr } = run(dir, 'check', 'main.ts');
    expect(stderr.split('\n')).toEqual([
      'main.ts:5:20  worker file not found: ./missing.ts (also tried ./missing.js)',
      'workwire check: 1 of 1 worker path not found',
      '',
    ]);
    expect(code).toBe(1);
  });

  it('checks the <script> blocks of .vue and .svelte files, not their markup', () => {
    const dir = project({
      'src/App.vue': [
        '<template>',
        "  <p>Don't match src/*.ts here</p>",
        "  <!-- <script>new Worker(new URL('./commented.ts', import.meta.url))</script> -->",
        '</template>',
        '',
        '<script setup lang="ts" generic="T extends Record<string, number>">',
        'const workerFactory = () => new Worker(new URL("./missing.worker.ts", import.meta.url), { type: "module" });',
        '</script>',
      ].join('\n'),
      'src/Counter.svelte': [
        '<script lang="ts">',
        "  const worker = new Worker(new URL('./count.worker.ts', import.meta.url), { type: 'module' });",
        '</script>',
        '',
        "<p>new Worker(new URL('./in-markup.ts', import.meta.url))</p>",
      ].join('\n'),
      'src/count.worker.ts': '',
    });
    const { code, stderr } = run(dir, 'check');
    expect(stderr.split('\n')).toEqual([
      'src/App.vue:7:48  worker file not found: ./missing.worker.ts (also tried ./missing.worker.js)',
      'workwire check: 1 of 2 worker paths not found',
      '',
    ]);
    expect(code).toBe(1);
  });

  it('resolves aliases with the nearest tsconfig.json "paths", following its references', () => {
    const dir = project({
      'tsconfig.json': [
        '{',
        '  // solution-style, as create-vue generates it',
        '  "files": [],',
        '  "references": [{ "path": "./tsconfig.node.json" }, { "path": "./tsconfig.app.json" },],',
        '}',
      ].join('\n'),
      'tsconfig.node.json': JSON.stringify({ compilerOptions: { paths: { '@build/*': ['./build/*'] } } }),
      'tsconfig.app.json': JSON.stringify({
        compilerOptions: {
          paths: { '@/*': ['./src/*'], '@mod/*': ['./generated/mod/*', './src/mod/*'], '*': ['./types/*'] },
        },
      }),
      'src/App.vue': [
        '<script setup lang="ts">',
        'const workerFactory = () => new Worker(new URL("@mod/test.worker.ts", import.meta.url), { type: "module" });',
        "const other = new Worker(new URL('@/missing.worker.ts', import.meta.url));",
        '</script>',
      ].join('\n'),
      'src/main.ts': [
        "new Worker(new URL('#mod/test.worker.ts', import.meta.url));",
        "new Worker(new URL('some-package/x.worker.js', import.meta.url));",
        "new Worker(new URL('@mod/compiled.worker.ts', import.meta.url));",
      ].join('\n'),
      'src/mod/test.worker.ts': '',
      'generated/mod/compiled.worker.js': '',
    });
    const { code, stdout, stderr } = run(dir, 'check', 'src');
    expect(stderr.split('\n')).toEqual([
      'src/App.vue:3:34  worker file not found: @/missing.worker.ts (tried src/missing.worker.ts, src/missing.worker.js)',
      `src/main.ts:1:20  worker URL has no file path: #mod/test.worker.ts (# starts the URL's hash, package.json "imports" don't apply to URLs)`,
      'src/main.ts:2:20  not checked: some-package/x.worker.js (no tsconfig "paths" alias matches it)',
      'workwire check: 2 of 4 worker paths not found, 1 not checked',
      '',
    ]);
    expect(stdout).toBe('');
    expect(code).toBe(1);
  });

  it('follows tsconfig extends, relative or from a package, and baseUrl', () => {
    const dir = project({
      // SvelteKit-style: the aliases are in a generated config, relative to it (which extends back: a cycle).
      'tsconfig.json': '{ "extends": "./.svelte-kit/tsconfig.json" }',
      '.svelte-kit/tsconfig.json': JSON.stringify({
        extends: '../tsconfig.json',
        compilerOptions: { paths: { $lib: ['../src/lib'], '$lib/*': ['../src/lib/*'] } },
      }),
      'src/lib/count.worker.ts': '',
      'src/routes/+page.svelte': [
        '<script lang="ts">',
        "  const worker = new Worker(new URL('$lib/count.worker.ts', import.meta.url), { type: 'module' });",
        '</script>',
      ].join('\n'),
      // A shared base from a package sets `paths`; the extending config sets the `baseUrl` they're relative to.
      'node_modules/@acme/tsconfig/base.json': JSON.stringify({ compilerOptions: { paths: { '~/*': ['./*'] } } }),
      'packages/app/tsconfig.json': JSON.stringify({ extends: '@acme/tsconfig/base', compilerOptions: { baseUrl: './src' } }),
      'packages/app/src/main.ts': "new Worker(new URL('~/workers/a.worker.ts', import.meta.url));",
      'packages/app/src/workers/a.worker.ts': '',
    });
    const { code, stdout, stderr } = run(dir, 'check');
    expect(stderr).toBe('');
    expect(stdout).toBe('workwire check: 2 worker paths found\n');
    expect(code).toBe(0);
  });

  it('skips runtime paths, root-relative paths and other schemes, and ignores query and hash', () => {
    const dir = project({
      'main.ts': [
        "const url = new URL('./in-variable.ts', import.meta.url);",
        'new Worker(url);',
        'new Worker(new URL(`./${name}.worker.ts`, import.meta.url));',
        "new Worker(new URL('/assets/root-relative.js', import.meta.url));",
        "new Worker(new URL('data:text/javascript,', import.meta.url));",
        "fetch(new URL('./not-a-worker.json', import.meta.url));",
        "new Worker(new URL('./real.worker.ts?worker&inline', import.meta.url));",
        "new Worker(new URL('./real.worker.ts#hash', import.meta.url));",
      ].join('\n'),
      'real.worker.ts': '',
    });
    const { code, stdout, stderr } = run(dir, 'check', '.');
    expect(stderr).toBe('');
    expect(stdout).toBe('workwire check: 2 worker paths found\n');
    expect(code).toBe(0);
  });

  it('scans the current directory by default, skipping node_modules, dot-directories and .d.ts files', () => {
    const broken = "new Worker(new URL('./missing.ts', import.meta.url));";
    const dir = project({
      'src/main.ts': "new Worker(new URL('./math.worker.ts', import.meta.url));",
      'src/math.worker.ts': '',
      'node_modules/dep/index.js': broken,
      '.cache/build.js': broken,
      'src/types.d.ts': broken,
    });
    const { code, stdout, stderr } = run(dir, 'check');
    expect(stderr).toBe('');
    expect(stdout).toBe('workwire check: 1 worker path found\n');
    expect(code).toBe(0);
  });

  it('exits with 2 on usage errors', () => {
    const dir = project({});
    for (const args of [[], ['lint'], ['check', '--nope'], ['check', 'does-not-exist']]) {
      const { code, stderr } = run(dir, ...args);
      expect(code, `workwire ${args.join(' ')}`).toBe(2);
      expect(stderr).not.toBe('');
    }
  });

  it('prints usage with --help', () => {
    const { code, stdout } = run(project({}), 'check', '--help');
    expect(stdout).toContain('workwire check [paths...]');
    expect(code).toBe(0);
  });
});
