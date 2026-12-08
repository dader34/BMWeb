/**
 * @file A small command-line argument parser.
 */

/** What a flag accepts; `list` may repeat. */
export type FlagKind = 'bool' | 'string' | 'number' | 'list';

export interface FlagSpec {
  kind: FlagKind;
  /** one-letter alias */
  alias?: string;
  /** --help text */
  help?: string;
}

/** Flags by long name. */
export type FlagSpecs = Record<string, FlagSpec>;

/** Parsed values by long name; lists come back as arrays. */
export type FlagValues = Record<
  string,
  string | number | boolean | string[] | undefined
>;

export interface ParsedArgs {
  positional: string[];
  flags: FlagValues;
}

/** A user-facing error: printed as one line, exit code 1. */
export class CliError extends Error {}

/**
 * Parse argv against a spec; an unknown flag is an error.
 * @param argv - the arguments after the command name
 * @param spec
 * @returns
 */
export function parseArgs(argv: string[], spec: FlagSpecs): ParsedArgs {
  const positional: string[] = [];
  const flags: FlagValues = {};
  const byAlias = new Map<string, string>();
  for (const [name, s] of Object.entries(spec))
    if (s.alias) byAlias.set(s.alias, name);

  /**
   * Store one value under a flag, converted to its kind.
   * @param name - the long name
   * @param raw - null for a bare bool
   */
  const set = (name: string, raw: string | null): void => {
    const s = spec[name];
    if (!s) throw new CliError(`unknown option --${name}`);
    if (s.kind === 'bool') {
      if (raw !== null) throw new CliError(`--${name} takes no value`);
      flags[name] = true;
      return;
    }
    if (raw === null) throw new CliError(`--${name} needs a value`);
    if (s.kind === 'number') {
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new CliError(`--${name} needs a number`);
      flags[name] = n;
      return;
    }
    if (s.kind === 'list') {
      const list = (flags[name] as string[] | undefined) || [];
      list.push(raw);
      flags[name] = list;
      return;
    }
    flags[name] = raw;
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      const s = spec[name];
      if (!s) throw new CliError(`unknown option --${name}`);
      if (eq >= 0) set(name, a.slice(eq + 1));
      else if (s.kind === 'bool') set(name, null);
      else {
        const v = argv[i + 1];
        if (v === undefined) throw new CliError(`--${name} needs a value`);
        set(name, v);
        i++;
      }
      continue;
    }
    if (a.length >= 2 && a[0] === '-' && a !== '-') {
      const name = byAlias.get(a[1] as string);
      if (!name) throw new CliError(`unknown option ${a.slice(0, 2)}`);
      const s = spec[name] as FlagSpec;
      if (a.length > 2) set(name, a.slice(2));
      else if (s.kind === 'bool') set(name, null);
      else {
        const v = argv[i + 1];
        if (v === undefined) throw new CliError(`${a} needs a value`);
        set(name, v);
        i++;
      }
      continue;
    }
    positional.push(a);
  }
  return { positional, flags };
}

/**
 * The aligned option lines of a command's help.
 * @param spec
 * @returns
 */
export function helpLines(spec: FlagSpecs): string[] {
  const rows = Object.entries(spec).map(([name, s]) => {
    const value =
      s.kind === 'bool' ? '' : s.kind === 'number' ? ' N' : ' <value>';
    const left = `${s.alias ? `-${s.alias}, ` : '    '}--${name}${value}`;
    return [left, s.help || ''] as const;
  });
  const w = Math.max(0, ...rows.map((r) => r[0].length));
  return rows.map(([l, h]) => `  ${l.padEnd(w)}  ${h}`.trimEnd());
}
