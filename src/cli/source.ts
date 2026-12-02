// Source text with the parts that aren't code replaced by spaces. Line breaks
// are always kept, so a position in the result is the same position in the source.

const spaces = (text: string) => text.replace(/[^\n]/g, ' ');

/**
 * `code`: `source` with comments replaced by spaces.
 * `skeleton`: the same, with string contents also replaced (quotes kept).
 */
export function blank(source: string): { code: string; skeleton: string } {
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

/**
 * A .vue / .svelte file with everything outside its <script> blocks replaced by
 * spaces, so markup (`src/*.ts`, `don't`) isn't read as JS. Blocks inside
 * <!-- --> stay blank.
 */
export function scriptBlocks(source: string): string {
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
