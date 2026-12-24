/**
 * @file Plain-text tables with padded columns; the last column is not padded.
 */

/**
 * Text without control characters, so data cannot steer the terminal.
 * @param s
 * @returns
 */
export function plainText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ');
}

/**
 * Lay rows out as aligned columns, with an optional ruled header.
 * @param rows
 * @param header
 * @param indent - prefix for every line
 * @returns
 */
export function formatTable(
  rows: (string | number | undefined)[][],
  header?: string[],
  indent = ''
): string[] {
  const all = header ? [header, ...rows] : rows;
  const text = all.map((r) =>
    r.map((c) => (c === undefined ? '' : plainText(String(c))))
  );
  const cols = Math.max(0, ...text.map((r) => r.length));
  const widths: number[] = [];
  for (let c = 0; c < cols; c++)
    widths[c] = Math.max(0, ...text.map((r) => (r[c] || '').length));
  const line = (r: string[]): string =>
    indent +
    r
      .map((cell, c) =>
        c === cols - 1 ? cell : cell.padEnd(widths[c] as number)
      )
      .join('  ')
      .trimEnd();
  const out = text.map(line);
  if (header) {
    const rule = widths.map((w) => '-'.repeat(w));
    out.splice(1, 0, line(rule));
  }
  return out;
}

/**
 * A number with thousands separators.
 * @param n
 * @returns
 */
export function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}
