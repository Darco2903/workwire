#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { relative } from 'node:path';
import { checkWorkerPaths, type Finding } from './check.ts';

const USAGE = `Usage: workwire check [paths...]

Checks that every literal worker URL, written as
  new Worker(new URL('./x.worker.ts', import.meta.url))
(or SharedWorker, createWorker, resolveWorkerUrl), points to a file that exists.
A .ts path also accepts its compiled .js file, and the other way around.
Aliases (@/x.worker.ts, $lib/x.worker.ts) are resolved with the "paths" of the
nearest tsconfig.json; those no alias matches are listed as not checked.
A URL with no file path (#x.worker.ts) is an error: it points to the calling module.

Scans .js/.ts files and the <script> blocks of .vue and .svelte files.
Paths default to the current directory. node_modules and dot-directories are skipped.
Exits with 1 if a worker file is missing, 2 on usage errors.`;

function main(args: readonly string[]): number {
  const [command, ...rest] = args;
  const isHelp = (arg: string | undefined) => arg === '--help' || arg === '-h';
  if (isHelp(command) || (command === 'check' && rest.some(isHelp))) {
    console.log(USAGE);
    return 0;
  }
  if (command !== 'check') return usageError(command === undefined ? 'missing command' : `unknown command: ${command}`);

  const option = rest.find((arg) => arg.startsWith('-'));
  if (option) return usageError(`unknown option: ${option}`);
  const paths = rest.length ? rest : ['.'];
  const absent = paths.find((path) => !existsSync(path));
  if (absent !== undefined) return usageError(`no such file or directory: ${absent}`);

  const { checked, findings } = checkWorkerPaths(paths);
  for (const finding of findings) console.error(format(finding));
  const failed = findings.filter((finding) => finding.kind !== 'unchecked').length;
  const unchecked = findings.length - failed;
  const count = `${checked} worker path${checked === 1 ? '' : 's'}`;
  const notChecked = unchecked ? `, ${unchecked} not checked` : '';
  if (!failed) {
    console.log(`workwire check: ${count} found${notChecked}`);
    return 0;
  }
  console.error(`workwire check: ${failed} of ${count} not found${notChecked}`);
  return 1;
}

function format(finding: Finding): string {
  const at = `${relative(process.cwd(), finding.file)}:${finding.line}:${finding.column}`;
  switch (finding.kind) {
    case 'missing': {
      const tried = finding.alsoTried.length ? ` (also tried ${finding.alsoTried.join(', ')})` : '';
      return `${at}  worker file not found: ${finding.path}${tried}`;
    }
    case 'missing-alias': {
      const tried = finding.tried.map((file) => relative(process.cwd(), file)).join(', ');
      return `${at}  worker file not found: ${finding.path} (tried ${tried})`;
    }
    case 'no-path': {
      const why = finding.path.startsWith('#')
        ? `# starts the URL's hash, package.json "imports" don't apply to URLs`
        : 'it points to this module';
      return `${at}  worker URL has no file path: ${finding.path} (${why})`;
    }
    case 'unchecked':
      return `${at}  not checked: ${finding.path} (no tsconfig "paths" alias matches it)`;
  }
}

function usageError(message: string): number {
  console.error(`workwire: ${message}\n\n${USAGE}`);
  return 2;
}

process.exitCode = main(process.argv.slice(2));
