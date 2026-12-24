// Help, version, command resolution, exit codes and the table printer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  commandHelp,
  helpText,
  main,
  resolveCommand,
  VERSION,
} from '../src/bmweb.ts';
import { formatCount, formatTable } from '../src/table.ts';

/** Run main() capturing both streams. */
async function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    argv,
    (l) => out.push(l),
    (l) => err.push(l)
  );
  return { code, out, err };
}

test('--version prints the baked-in version; --help lists every command', async () => {
  const v = await run(['--version']);
  assert.equal(v.code, 0);
  assert.deepEqual(v.out, [VERSION]);
  assert.match(VERSION, /^\d+\.\d+\.\d+/);
  const h = await run(['--help']);
  assert.equal(h.code, 0);
  for (const c of [
    'ipo info',
    'ipo keys',
    'ipo compile',
    'search',
    'report show',
    'report diff',
    'sgbd jobs',
    'sgbd tables',
    'sgbd table',
  ])
    assert.ok(
      h.out.some((l) => l.includes(c)),
      `help lists ${c}`
    );
  assert.ok(h.out.some((l) => /K\+DCAN cable/.test(l)));
  assert.deepEqual((await run([])).out, helpText());
});

test('two-word and one-word commands resolve; the rest is theirs', () => {
  assert.deepEqual(resolveCommand(['ipo', 'info', 'x.IPO']), {
    name: 'ipo info',
    rest: ['x.IPO'],
  });
  assert.deepEqual(resolveCommand(['search', 'fault', 'memory']), {
    name: 'search',
    rest: ['fault', 'memory'],
  });
  assert.equal(resolveCommand(['ipo']), null);
  assert.equal(resolveCommand(['bogus']), null);
});

test('errors are one line on stderr and exit 1', async () => {
  const unknown = await run(['bogus']);
  assert.equal(unknown.code, 1);
  assert.deepEqual(unknown.out, []);
  assert.equal(unknown.err.length, 1);
  assert.match(unknown.err[0] as string, /^bmweb: unknown command "bogus"/);
  const missing = await run(['ipo', 'info']);
  assert.equal(missing.code, 1);
  assert.match(missing.err[0] as string, /^bmweb: usage: bmweb ipo info/);
  const typo = await run(['search', 'fault', '--chasis', 'E46']);
  assert.equal(typo.code, 1);
  assert.match(typo.err[0] as string, /--chasis/);
  const unreadable = await run(['ipo', 'info', '/nowhere/x.IPO']);
  assert.equal(unreadable.code, 1);
  assert.match(unreadable.err[0] as string, /cannot read/);
});

test('a group alone lists its commands, and --help on a command shows its options', async () => {
  const group = await run(['ipo']);
  assert.equal(group.code, 1);
  assert.equal(group.out.length, 3);
  assert.ok(group.out.every((l) => l.startsWith('usage: bmweb ipo ')));
  const help = await run(['report', 'diff', '--help']);
  assert.equal(help.code, 0);
  assert.deepEqual(help.out, commandHelp('report diff'));
  assert.ok(help.out.some((l) => /--json/.test(l)));
});

test('the sgbd group and the flags job gained resolve without a cable', async () => {
  // `bmweb sgbd` alone lists its three commands, as `bmweb ipo` does
  const group = await run(['sgbd']);
  assert.equal(group.code, 1);
  assert.equal(group.out.length, 3);
  assert.ok(group.out.every((l) => l.startsWith('usage: bmweb sgbd ')));
  assert.deepEqual(resolveCommand(['sgbd', 'table', 'probe', 'BITS']), {
    name: 'sgbd table',
    rest: ['probe', 'BITS'],
  });
  const help = await run(['job', '--help']);
  assert.equal(help.code, 0);
  const text = help.out.join('\n');
  assert.match(text, /--results <value>/);
  assert.match(text, /--info\b/);
  // --info with a job argument is refused before any port opens
  const withArg = await run(['job', 'probe', 'PROBE_LESEN', '7', '--info']);
  assert.equal(withArg.code, 1);
  assert.match(withArg.err[0] as string, /--info takes no job argument/);
  // offline commands take no --port
  const port = await run(['sgbd', 'jobs', 'probe', '--port', '/dev/null']);
  assert.equal(port.code, 1);
  assert.match(port.err[0] as string, /unknown option --port/);
});

test('formatTable pads every column but the last, rules under a header', () => {
  const lines = formatTable(
    [
      ['a', 'bb', 'c'],
      ['dddd', 'e', 'ffffff'],
    ],
    ['X', 'Y', 'Z'],
    '> '
  );
  assert.deepEqual(lines, [
    '> X     Y   Z',
    '> ----  --  ------',
    '> a     bb  c',
    '> dddd  e   ffffff',
  ]);
  // an undefined cell is empty and a ragged short row is fine
  assert.deepEqual(formatTable([['a', undefined, 'c'], ['b']]), [
    'a    c',
    'b',
  ]);
  assert.deepEqual(formatTable([]), []);
  assert.equal(formatCount(1234567), '1,234,567');
});

test('names every object has are neither commands nor options', async () => {
  for (const argv of [['constructor'], ['search', '--constructor', 'x']]) {
    const r = await run(argv);
    assert.equal(r.code, 1);
    assert.equal(r.err.length, 1);
    assert.match(r.err[0] as string, /unknown (command|option)/);
  }
});

test('--help after -- is an argument', async () => {
  const r = await run(['report', 'show', '--', '--help']);
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out.join('\n'), /options:/);
});

test('table cells carry no control characters to the terminal', () => {
  assert.deepEqual(formatTable([['a\x1b[2Jb\r\nc', '\x9b31mz']]), [
    'a [2Jb c   31mz',
  ]);
});
