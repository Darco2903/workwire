#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { relative } from 'node:path';
import { checkWorkerPaths } from './check.ts';

const USAGE = `Usage: workwire check [paths...]

Checks that every literal worker URL, written as
  new Worker(new URL('./x.worker.ts', import.meta.url))
(or SharedWorker, createWorker, resolveWorkerUrl), points to a file that exists.
A .ts path also accepts its compiled .js file, and the other way around.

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

  const { checked, missing } = checkWorkerPaths(paths);
  const count = `${checked} worker path${checked === 1 ? '' : 's'}`;
  if (!missing.length) {
    console.log(`workwire check: ${count} found`);
    return 0;
  }
  for (const { file, line, column, path, alsoTried } of missing) {
    const tried = alsoTried.length ? ` (also tried ${alsoTried.join(', ')})` : '';
    console.error(`${relative(process.cwd(), file)}:${line}:${column}  worker file not found: ${path}${tried}`);
  }
  console.error(`workwire check: ${missing.length} of ${count} not found`);
  return 1;
}

function usageError(message: string): number {
  console.error(`workwire: ${message}\n\n${USAGE}`);
  return 2;
}

process.exitCode = main(process.argv.slice(2));
