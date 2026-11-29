// Finding the text a Flicker wants to replace, when it didn't copy it quite exactly.
//
// Local models often get the find text of an edit almost right: a tab where the file has spaces,
// a trailing space dropped, the "12: " line numbers from read_file copied in. An exact search then
// fails, and the Flicker tries the same edit again and again. So when the exact text isn't there,
// the file is searched line by line with a looser comparison (sameLine). If that finds exactly one
// place, the file's own text for that place is used, so the change lands on what's really there.
// Used by propose_edit (features/umbra/server/code.ts) and host_edit (features/umbra/server/host-tools.ts).

/** Text with only "\n" line breaks. */
const lf = (text: string) => text.replace(/\r\n/g, '\n');

/**
 * Whether a line of the file and a line of the find text count as the same line.
 */
export function sameLine(fileLine: string, findLine: string): boolean {
  // TODO(human): decide how forgiving the comparison is.
  return fileLine === findLine;
}

/** read_file's "12: " line numbers, if every non-empty line of the find text starts with one. */
function stripLineNumbers(lines: string[]): string[] {
  const numbered = /^\s*\d+: ?/;
  const filled = lines.filter((l) => l.trim());
  if (filled.length === 0 || !filled.every((l) => numbered.test(l))) return lines;
  return lines.map((l) => l.replace(numbered, ''));
}

/**
 * Where `find` is in `text` (both with "\n" line breaks). Returns the file's own text for that
 * place (`match`, to replace) and how many places matched; `loose` says the match wasn't exact.
 */
export function locate(text: string, find: string): { match: string; count: number; loose: boolean } {
  const exact = text.split(find).length - 1;
  if (exact > 0) return { match: find, count: exact, loose: false };

  // Line by line: empty lines at the start and end of the find text don't count.
  const wanted = stripLineNumbers(lf(find).split('\n'));
  while (wanted.length && !wanted[0].trim()) wanted.shift();
  while (wanted.length && !wanted[wanted.length - 1].trim()) wanted.pop();
  if (wanted.length === 0) return { match: find, count: 0, loose: false };

  const lines = text.split('\n');
  const starts: number[] = [];
  for (let i = 0; i + wanted.length <= lines.length; i++) {
    if (wanted.every((w, k) => sameLine(lines[i + k], w))) starts.push(i);
  }
  if (starts.length !== 1) return { match: find, count: starts.length, loose: starts.length > 0 };
  const match = lines.slice(starts[0], starts[0] + wanted.length).join('\n');
  return { match, count: 1, loose: true };
}
