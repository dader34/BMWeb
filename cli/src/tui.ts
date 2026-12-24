/**
 * @file `tui`: a module's INPA screens in the terminal (IpoUi over plain ANSI).
 *
 * - Every write asks for confirmation first; "no" aborts the key.
 * - Release a held actuator on exit (the menu's Back job, then inpaexit).
 *
 * Keys: 1..0 are F1..F10, their shifted symbols the shifted bank, Esc Back, q quits.
 */
import { writeFileSync } from 'node:fs';
import { createInterface, emitKeypressEvents } from 'node:readline';
import { CliError } from './args.ts';
import {
  connectBus,
  disconnectBus,
  openModule,
  prepareModule,
} from './live.ts';
import {
  loadRuntime,
  runtimeGlobals,
  setApiImpl,
  type ApiFn,
  type EcuRecord,
  type HomeHost,
  type HomeOption,
  type HomePickStep,
  type IpoCell,
  type IpoExec,
  type IpoMenuItem,
  type IpoProgramLike,
  type IpoStep,
  type IpoUi,
  type Runtime,
} from './runtime.ts';
import { VEHICLE_SCRIPTS } from './scan.ts';
import type { LiveOptions } from './live.ts';
import { plainText } from './table.ts';

/**
 * The home script's host for the terminal.
 * @param api - the engine client
 * @param status - the status line
 * @returns the host
 */
export function terminalHomeHost(api: ApiFn, status: () => string): HomeHost {
  return {
    chassis: async () => {
      const ids = (await api('/api/chassis')) as string[];
      return (ids || []).map((id) => ({ value: id, label: id }));
    },
    modules: async (chassis) => {
      const ch = (await api(`/api/chassis/${encodeURIComponent(chassis)}`)) as {
        sections?: {
          name?: string;
          ecus?: { sgbd?: string; label?: string; code?: string }[];
        }[];
      };
      const out: HomeOption[] = [];
      for (const sec of (ch && ch.sections) || [])
        for (const ecu of sec.ecus || [])
          if (ecu && ecu.sgbd)
            out.push({
              value: String(ecu.sgbd).toLowerCase(),
              label: ecu.label || ecu.code || ecu.sgbd,
              meta: `${sec.name || ''}  ${ecu.sgbd}`,
            });
      return out;
    },
    vehicle: async (chassis) =>
      VEHICLE_SCRIPTS[String(chassis).toUpperCase()] || '',
    status,
  };
}

/** One key press as the terminal reports it. */
export interface Key {
  name: string;
  ch: string;
  shift: boolean;
  ctrl: boolean;
}

/** What the UI needs from a terminal; a test supplies a scripted one. */
export interface Terminal {
  write(s: string): void;
  readonly columns: number;
  readonly rows: number;
  /** subscribe to key presses; returns the unsubscribe */
  onKey(fn: (k: Key) => void): () => void;
  /** subscribe to size changes; returns the unsubscribe */
  onResize?(fn: () => void): () => void;
  /** a line of input, null when cancelled (Esc, EOF) */
  readLine(prompt: string): Promise<string | null>;
  close(): void;
}

/** The shifted bank on a US layout: the symbol over each digit key. */
const SHIFTED_DIGITS = '!@#$%^&*()';

/** F1..F10 as the number row; 0 is F10. */
const DIGITS = '1234567890';

/** The width a gauge takes on the grid, in characters. */
const GAUGE_WIDTH = 12;

/** How long a quit waits for the script's exit job before leaving anyway. */
const QUIT_MS = 4000;

/**
 * What a key press means to the program.
 * @param k - the key
 * @returns an F-key number (11..20 shifted), 'back', 'quit', or null
 */
export function keyToPress(k: Key): number | 'back' | 'quit' | null {
  if (k.ctrl && k.name === 'c') return 'quit';
  if (k.name === 'escape') return 'back';
  if (k.ch === 'q' || k.ch === 'Q') return 'quit';
  const f = /^f(\d{1,2})$/.exec(k.name);
  if (f) {
    const n = Number(f[1]);
    if (n >= 1 && n <= 10) return k.shift ? n + 10 : n;
    return null;
  }
  const d = DIGITS.indexOf(k.ch);
  if (k.ch && d >= 0) return d + 1;
  const s = SHIFTED_DIGITS.indexOf(k.ch);
  if (k.ch && s >= 0) return s + 11;
  return null;
}

/**
 * The process's own terminal: raw-mode key presses, readline for prompts.
 * @returns the terminal
 */
export function nodeTerminal(): Terminal {
  const input = process.stdin;
  const output = process.stdout;
  emitKeypressEvents(input);
  const raw = (on: boolean): void => {
    if (input.isTTY) input.setRawMode(on);
  };
  raw(true);
  input.resume();
  // the alternate screen: our own buffer, the shell's scrollback untouched
  output.write('\x1b[?1049h\x1b[H');
  const subs = new Set<(k: Key) => void>();
  let paused = false;
  input.on(
    'keypress',
    (str: string | undefined, key: Partial<Key> | undefined) => {
      if (paused) return;
      const k: Key = {
        name: (key && key.name) || '',
        ch: str || '',
        shift: !!(key && key.shift),
        ctrl: !!(key && key.ctrl),
      };
      for (const f of subs) f(k);
    }
  );
  return {
    write: (s) => {
      output.write(s);
    },
    get columns() {
      return output.columns || 80;
    },
    get rows() {
      return output.rows || 24;
    },
    onKey(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    onResize(fn) {
      output.on('resize', fn);
      return () => {
        output.off('resize', fn);
      };
    },
    async readLine(prompt) {
      paused = true;
      raw(false);
      const rl = createInterface({ input, output, terminal: true });
      try {
        return await new Promise<string | null>((res) => {
          rl.question(prompt, (a) => res(a));
          rl.on('close', () => res(null));
        });
      } finally {
        // close() pauses stdin: resume it or no key press arrives again
        rl.close();
        input.resume();
        raw(true);
        paused = false;
      }
    },
    close() {
      output.write('\x1b[?1049l');
      raw(false);
      input.pause();
    },
  };
}

/**
 * The IpoUi contract over a Terminal, on its alternate screen; repaints only changed lines.
 */
export class TuiUi implements IpoUi {
  readonly term: Terminal;
  readonly sent: string[] = [];
  private statusText = '';
  private progressText = '';
  private stopRequested = false;
  private writeKeys = new Set<number>();
  private program: IpoProgramLike | null = null;
  /** the lines of the frame on screen, when the cursor sits right below it */
  private frame: string[] = [];
  /** a picker owns the keyboard: the program's key handler must stand back */
  modal = false;
  /** the first viewer line shown */
  private viewTop = 0;
  /** the view the scroll position belongs to; a new view starts at the top */
  private viewShown: unknown = null;
  /** how many viewer lines the last frame had room for */
  private viewRoom = 0;
  /** the terminal size the frame was drawn for; a change draws fresh */
  private frameSize = '';
  private leftResolve: (() => void) | null = null;
  /** resolves once the program reports it left the module */
  readonly leftPromise: Promise<void>;
  private readonly R: Runtime;
  /** the home script's host: what its picks list */
  readonly home: HomeHost | null;

  /**
   * @param term - the terminal
   * @param R - the runtime (for the write verdict on key captions)
   * @param home - the home script's host, when the home may run
   */
  constructor(term: Terminal, R: Runtime, home: HomeHost | null = null) {
    this.term = term;
    this.R = R;
    this.home = home;
    this.leftPromise = new Promise((res) => {
      this.leftResolve = res;
    });
    if (term.onResize) term.onResize(() => this.resized());
  }

  /** Redraw from scratch after a resize. */
  resized(): void {
    this.frame = [];
    if (this.program) this.paint(this.program);
  }

  /**
   * The home script's picker (bmweb_pick); a vehicle pick asks nothing.
   * @param _p - the program
   * @param step - the pick suspension
   * @returns the chosen value, or null for cancel
   */
  async pickHome(
    _p: IpoProgramLike,
    step: HomePickStep
  ): Promise<string | null> {
    if (!this.home) return null;
    if (step.what === 'vehicle') return this.home.vehicle(step.arg);
    let options: HomeOption[];
    try {
      options =
        step.what === 'module'
          ? await this.home.modules(step.arg)
          : await this.home.chassis();
    } catch (e) {
      await this.message('No list', String((e as Error).message || e));
      return null;
    }
    const title =
      step.what === 'module' ? `Modules of ${step.arg}` : 'Vehicles';
    const picked = await this.pickList(title, options);
    return picked ? (picked[0] as string) : null;
  }

  /**
   * A list picker: arrows move, typing filters, Space marks, Enter picks, Esc cancels.
   * @param title - what is being picked
   * @param options - the rows
   * @param multiple - whether several rows may be picked
   * @returns the picked values, or null for cancel
   */
  async pickList(
    title: string,
    options: HomeOption[],
    multiple = false
  ): Promise<string[] | null> {
    let filter = '';
    let cursor = 0;
    let top = 0;
    const marked = new Set<string>();
    const shown = (): HomeOption[] => {
      const q = filter.toLowerCase();
      return q
        ? options.filter((o) =>
            `${o.label} ${o.meta || ''} ${o.value}`.toLowerCase().includes(q)
          )
        : options;
    };
    const draw = (): void => {
      const rows = shown();
      const w = this.term.columns;
      const window = Math.max(3, this.term.rows - 7);
      cursor = Math.max(0, Math.min(cursor, rows.length - 1));
      if (cursor < top) top = cursor;
      if (cursor >= top + window) top = cursor - window + 1;
      const count =
        rows.length === options.length
          ? `${options.length}`
          : `${rows.length} of ${options.length}`;
      const lines: string[] = [
        `${title}  \x1b[2m(${count})\x1b[0m`,
        `\x1b[2mFilter:\x1b[0m ${filter}\x1b[7m \x1b[0m`,
        '',
      ];
      for (const o of rows.slice(top, top + window)) {
        const i = rows.indexOf(o);
        const mark = multiple ? (marked.has(o.value) ? '[x] ' : '[ ] ') : '';
        const meta = o.meta ? `  ${o.meta}` : '';
        const text = plainText(`${mark}${o.label}${meta}`).slice(0, w - 4);
        // where the dimmed part starts
        const dim = plainText(`${mark}${o.label}`).length;
        lines.push(
          i === cursor
            ? `\x1b[7m > ${text.padEnd(w - 4)} \x1b[0m`
            : `   ${o.meta ? `${text.slice(0, dim)}\x1b[2m${text.slice(dim)}\x1b[0m` : text}`
        );
      }
      if (!rows.length) lines.push('   \x1b[2m(nothing matches)\x1b[0m');
      if (rows.length > top + window)
        lines.push(`   \x1b[2m... ${rows.length - top - window} more\x1b[0m`);
      lines.push('');
      lines.push(
        `\x1b[2m\u2191\u2193 move   type to filter   Enter picks${
          multiple ? '   Space marks' : ''
        }   Esc cancels\x1b[0m`
      );
      this.flush(lines);
    };
    this.modal = true;
    try {
      return await new Promise<string[] | null>((resolve) => {
        const off = this.term.onKey((k) => {
          const rows = shown();
          const finish = (v: string[] | null): void => {
            off();
            resolve(v);
          };
          if (k.name === 'escape' || (k.ctrl && k.name === 'c')) {
            finish(null);
            return;
          }
          if (k.name === 'return' || k.name === 'enter') {
            if (multiple && marked.size) {
              finish(
                options.filter((o) => marked.has(o.value)).map((o) => o.value)
              );
              return;
            }
            const o = rows[cursor];
            finish(o ? [o.value] : null);
            return;
          }
          if (k.name === 'up' || (k.ctrl && k.name === 'p'))
            cursor = Math.max(0, cursor - 1);
          else if (k.name === 'down' || (k.ctrl && k.name === 'n'))
            cursor = Math.min(rows.length - 1, cursor + 1);
          else if (k.name === 'pageup')
            cursor = Math.max(0, cursor - (this.term.rows - 7));
          else if (k.name === 'pagedown')
            cursor = Math.min(rows.length - 1, cursor + (this.term.rows - 7));
          else if (k.name === 'home') cursor = 0;
          else if (k.name === 'end') cursor = Math.max(0, rows.length - 1);
          else if (k.name === 'backspace') filter = filter.slice(0, -1);
          else if (multiple && k.name === 'space') {
            const o = rows[cursor];
            if (o) {
              if (marked.has(o.value)) marked.delete(o.value);
              else marked.add(o.value);
            }
          } else if (k.ch && !k.ctrl && k.ch >= ' ' && k.ch !== '\x7f') {
            filter += k.ch;
            cursor = 0;
          } else return;
          draw();
        });
        draw();
      });
    } finally {
      this.modal = false;
      this.frame = [];
      if (this.program) this.paint(this.program);
    }
  }

  /** Note the program once it exists, for the key handler. */
  attach(p: IpoProgramLike): void {
    this.program = p;
  }

  /**
   * A typed prompt under the frame; the next paint redraws fully.
   * @param prompt - the prompt text
   * @returns the answer, or null when cancelled
   */
  private async ask(prompt: string): Promise<string | null> {
    this.frame = [];
    return this.term.readLine(prompt);
  }

  /** Esc during a parked state machine: stop it at the next tick. */
  requestStop(): void {
    this.stopRequested = true;
  }

  /** Drop a stop nobody took. */
  clearStop(): void {
    this.stopRequested = false;
  }

  sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  loadExec(sgbd: string): Promise<IpoExec | null> {
    return this.R.irLiveExec(sgbd);
  }

  route(): void {}

  status(_p: IpoProgramLike, text: string): void {
    this.statusText = text;
    this.drawFooter();
  }

  error(_p: IpoProgramLike, text: string): void {
    this.statusText = `error: ${text}`;
    this.drawFooter();
  }

  async message(title: string, body: string | null): Promise<void> {
    await this.ask(
      `\n${title}${body ? `\n${body}` : ''}\n[Enter to continue] `
    );
  }

  /**
   * INPA's input prompts, answered as irAskInput answers them.
   * @param step - the input suspension
   * @param label - fallback title
   * @returns what resume() stores, or null for cancel
   */
  async askInput(
    step: IpoStep,
    label: string | undefined
  ): Promise<number | string | (number | string)[] | null> {
    const prompts = step.prompts || [];
    const refs = Math.max(1, Number(step.refs || 1));
    const name = String(step.name || '');
    const p0 = prompts[0] || label || '';
    const p1 = prompts[1] || '';
    if (name === 'inputdigital') {
      const f = prompts[prompts.length - 2] || 'OFF';
      const t = prompts[prompts.length - 1] || 'ON';
      const a = await this.ask(
        `\n${p0}\n${p1}\n[${t} = y, ${f} = n, cancel = Enter] `
      );
      if (a == null || !a.trim()) return null;
      return /^y/i.test(a.trim()) ? 1 : 0;
    }
    if (name === 'builtin_3f' && prompts.length <= 2 && refs === 1) {
      const a = await this.ask(`\n${p0}\n${p1}\n[OK = y, cancel = n] `);
      return a != null && /^y/i.test(a.trim()) ? 0 : null;
    }
    const hex = /hex/i.test(name);
    const text = /text/i.test(name);
    const real = name === 'inputnum';
    const vals: (number | string)[] = [];
    for (let k = 0; k < refs; k++) {
      const cap = refs > 1 ? prompts[2 + k] || `${p0} (${k + 1}/${refs})` : p1;
      const range =
        step.lo != null && step.hi != null && !hex
          ? ` [${step.lo}..${step.hi}]`
          : '';
      const a = await this.ask(`\n${p0}\n${cap}${range}: `);
      if (a == null) return null;
      if (text) {
        vals.push(String(a));
        continue;
      }
      if (!a.trim()) return null;
      if (hex) {
        vals.push(a.trim());
        continue;
      }
      const n = real ? Number(a) : Math.trunc(Number(a));
      if (!Number.isFinite(n)) return null;
      if (
        refs === 1 &&
        step.lo != null &&
        step.hi != null &&
        (n < step.lo || n > step.hi)
      )
        return null;
      vals.push(n);
    }
    return refs > 1 ? vals : (vals[0] as number | string);
  }

  async confirmKey(
    _p: IpoProgramLike,
    it: IpoMenuItem,
    jobs: string[],
    writes: string[]
  ): Promise<boolean> {
    const a = await this.ask(
      `\nRun "${it.label || it.legendLabel || `F${it.nr}`}"? It can send ${jobs.join(', ')}` +
        ` and ${writes.join(', ')} write${writes.length === 1 ? 's' : ''} to the module. [y/N] `
    );
    return !!a && /^y(es)?$/i.test(a.trim());
  }

  async confirmWrite(
    _p: IpoProgramLike,
    job: string,
    arg: string | null,
    ctx: { label: string; scope: string }
  ): Promise<boolean> {
    const every = String(ctx.scope || '').startsWith('screen:')
      ? ' This screen sends it on every refresh; yes allows it while the screen is open.'
      : '';
    const a = await this.ask(
      `\nSend ${job}${arg ? ` ${arg}` : ''} to the module (${ctx.label})?${every} [y/N] `
    );
    return !!a && /^y(es)?$/i.test(a.trim());
  }

  /**
   * INPA's togglelist: pick a component on the screen and switch it.
   */
  async pickComponent(
    p: IpoProgramLike,
    step: IpoStep
  ): Promise<{ ort: string; ein: number } | null> {
    const rows = this.R.ipoScreenComponents(p.exec, p.screen).map((l, i) => ({
      key: step.argnum ? String(i + 1) : String(l.keys).split(';')[0] || '',
      caption: l.label || String(l.keys).split(';')[0] || '',
    }));
    if (!rows.length) {
      await this.message(
        'No components to pick',
        'This screen lists no components.'
      );
      return null;
    }
    const options = rows.map((r) => ({
      value: r.key,
      label: r.caption,
      meta: r.key !== r.caption ? r.key : '',
    }));
    if (step.multiple) {
      const picked = await this.pickList('Components', options, true);
      if (!picked || !picked.length) return null;
      return { ort: picked.join(';'), ein: 0 };
    }
    const picked = await this.pickList('Component', options);
    if (!picked) return null;
    const onOff = await this.pickList(
      `${options.find((o) => o.value === picked[0])?.label || picked[0]}`,
      [
        { value: 'on', label: 'On' },
        { value: 'off', label: 'Off' },
      ]
    );
    if (!onOff) return null;
    return { ort: picked[0] as string, ein: onOff[0] === 'on' ? 0 : 1 };
  }

  /** INPA's Select: which named logical lines to keep on screen. */
  async pickLines(
    _p: IpoProgramLike,
    names: string[],
    multiple: boolean,
    _current: Set<string> | null,
    hints?: { key: string; label: string; lines: number }[]
  ): Promise<string[] | null> {
    if (!names.length) {
      const where = (hints || [])
        .map((h) => `${h.key} ${h.label} (${h.lines} lines)`)
        .join(', ');
      await this.message(
        'Nothing to select here',
        where
          ? `Select works after one of: ${where}`
          : 'This screen has no named lines.'
      );
      return null;
    }
    const options = [
      { value: '\u0000all', label: '(all lines)' },
      ...names.map((n) => ({ value: n, label: n })),
    ];
    const picked = await this.pickList('Lines to show', options, multiple);
    if (!picked || !picked.length) return null;
    if (picked.includes('\u0000all')) return [];
    return picked;
  }

  /** INPA's save-as dialog: a file name, written when the body ends. */
  async saveFile(): Promise<{ name: string } | null> {
    const a = await this.ask(`\nSave as [fault-memory.txt]: `);
    if (a == null) return null;
    return { name: a.trim() || 'fault-memory.txt' };
  }

  async writeFile(
    _p: IpoProgramLike,
    picked: { name: string },
    lines: string[]
  ): Promise<void> {
    writeFileSync(picked.name, lines.join('\r\n') + '\r\n', 'latin1');
    this.status(_p, `wrote ${picked.name}`);
  }

  printScreen(p: IpoProgramLike): void {
    const name = `bmweb-screen-${Date.now()}.txt`;
    writeFileSync(name, this.gridLines(p).join('\n') + '\n', 'utf8');
    this.status(p, `printed the screen to ${name}`);
  }

  /**
   * The module a scriptchange names.
   */
  async resolveScriptEcu(
    from: EcuRecord,
    script: string,
    exec: IpoExec
  ): Promise<EcuRecord | null> {
    if (from && from.sgbd === this.R.IPO_HOME_SGBD) {
      const row = await this.R.ipoHomeEcuFor(from, script);
      if (!row) return null;
      try {
        const api = runtimeGlobals().api as ApiFn;
        return (await prepareModule(row, api)).ecu;
      } catch {
        // fall back to the config row
        return row;
      }
    }
    return this.R.ipoResolveScriptEcu(from, script, exec);
  }

  /** A %STATE park: tick after IPO_TICK_MS, or stop when Esc was pressed. */
  async machineTick(
    _p: IpoProgramLike,
    step: IpoStep
  ): Promise<'tick' | 'press' | 'stop'> {
    this.progressText = `state ${String(step.name || '').replace(/^%/, '')} (Esc stops)`;
    this.drawFooter();
    await this.sleep(this.R.IPO_TICK_MS);
    if (this.stopRequested) {
      this.stopRequested = false;
      this.progressText = '';
      return 'stop';
    }
    return 'tick';
  }

  userbox(
    _p: IpoProgramLike,
    box: { title?: string; lines?: string[] } | null
  ): void {
    if (!box) {
      this.progressText = '';
    } else {
      const lines = box.lines || [];
      const text = lines.length ? String(lines[lines.length - 1]) : '';
      this.progressText = `${box.title ? `${box.title}: ` : ''}${text}`.trim();
    }
    this.drawFooter();
  }

  /** Mark the keys that send writes, then paint. */
  renderKeys(p: IpoProgramLike): void {
    this.writeKeys = new Set();
    const jobsOf = runtimeGlobals().irItemBodyJobs as
      | ((exec: IpoExec, toks: unknown, a: number, b: number) => string[])
      | undefined;
    for (const it of p.items) {
      const jobs = jobsOf
        ? jobsOf(p.exec, p.exec.procs[p.menu || ''], it.start, it.end)
        : [];
      if (jobs.some((j) => this.R.ipoNeedsConfirm(j)))
        this.writeKeys.add(it.nr);
    }
    this.paint(p);
  }

  /** Redraw the frame in place. */
  paint(p: IpoProgramLike): void {
    this.flush(this.frameLines(p));
  }

  /**
   * Scroll the viewer a line, a page, or to an end.
   * @param how - 'up' | 'down' | 'pageup' | 'pagedown' | 'home' | 'end'
   * @returns whether the key was for the viewer
   */
  scrollView(how: string): boolean {
    const p = this.program;
    if (!p || !p.view) return false;
    const page = Math.max(1, this.viewRoom - 1);
    const n = (p.view.lines || []).length;
    const max = Math.max(0, n - this.viewRoom);
    const jump: Record<string, number> = {
      up: -1,
      down: 1,
      pageup: -page,
      pagedown: page,
      home: -n,
      end: n,
    };
    const by = jump[how];
    if (by === undefined) return false;
    this.viewTop = Math.max(0, Math.min(max, this.viewTop + by));
    this.paint(p);
    return true;
  }

  /**
   * The frame as lines, cut to the terminal's size.
   * @param p - the program
   * @returns the lines
   */
  frameLines(p: IpoProgramLike): string[] {
    const w = this.term.columns;
    const title =
      `${p.ecu.label || p.ecu.sgbd}  ${p.ecu.sgbd}.prg  ${p.title || ''}`.trim();
    const head = [title, '-'.repeat(Math.min(w, 78))];
    const tail = ['', ...this.keyLines(p), this.statusText, this.progressText];
    const room = Math.max(1, this.term.rows - 1 - head.length - tail.length);
    let body: string[];
    if (p.view) {
      // scrolling viewer, with a position line when it overflows
      const lines = (p.view.lines || []).map((l) => plainText(String(l)));
      if (p.view !== this.viewShown) {
        this.viewShown = p.view;
        this.viewTop = 0;
      }
      const fits = lines.length <= room;
      const window = fits ? room : room - 1;
      this.viewRoom = window;
      this.viewTop = Math.max(0, Math.min(this.viewTop, lines.length - window));
      body = lines.slice(this.viewTop, this.viewTop + window);
      if (!fits)
        body.push(
          `\x1b[2mrows ${this.viewTop + 1}-${this.viewTop + body.length} of ${lines.length}` +
            `   \u2191\u2193 PgUp PgDn Home End scroll\x1b[0m`
        );
    } else {
      body = this.gridLines(p);
      // too tall: close blank runs, then cut
      if (body.length > room) body = body.filter((l, i) => l || body[i - 1]);
      if (body.length > room) {
        const hidden = body.length - (room - 1);
        body = [
          ...body.slice(0, room - 1),
          `(${hidden} more rows: enlarge the terminal)`,
        ];
      }
    }
    return [...head, ...body, ...tail].map((l) =>
      String(l)
        .replace(/[\r\n]/g, ' ')
        .slice(0, w)
    );
  }

  /**
   * Draw a frame over the last one, rewriting only changed lines.
   * @param lines - the new frame
   */
  private flush(lines: string[]): void {
    const size = `${this.term.columns}x${this.term.rows}`;
    if (size !== this.frameSize) this.frame = [];
    this.frameSize = size;
    const prev = this.frame;
    if (prev.length === lines.length && prev.every((l, i) => l === lines[i]))
      return;
    let s = prev.length ? '\x1b[H' : '\x1b[2J\x1b[H';
    lines.forEach((line, i) => {
      if (i < prev.length && prev[i] === line) s += '\x1b[B';
      else s += `\r${line}\x1b[K\r\n`;
    });
    if (lines.length < prev.length) s += '\r\x1b[J';
    this.term.write(s);
    this.frame = lines;
  }

  /**
   * The grid as text rows.
   */
  gridLines(p: IpoProgramLike): string[] {
    const w = this.term.columns;
    const rows = new Map<number, IpoCell[]>();
    for (const c of p.cells.values()) {
      if (!rows.has(c.row)) rows.set(c.row, []);
      (rows.get(c.row) as IpoCell[]).push(c);
    }
    const maxRow = rows.size ? Math.max(...rows.keys()) : -1;
    const out: string[] = [];
    for (let r = 0; r <= maxRow; r++) {
      const line: string[] = [];
      for (const c of (rows.get(r) || []).sort((a, b) => a.col - b.col)) {
        const text = plainText(cellText(c));
        while (line.length < c.col) line.push(' ');
        for (const ch of text) line.push(ch);
      }
      out.push(line.join('').replace(/\s+$/, '').slice(0, w));
    }
    return out;
  }

  /** The key bar: the plain bank on one line, the shifted on the next. */
  keyLines(p: IpoProgramLike): string[] {
    const shown = p.items.filter((it) => !it.hidden || !!it.legendLabel);
    const label = (it: IpoMenuItem): string =>
      `${it.shift ? 'S' : ''}F${it.shift ? it.nr - 10 : it.nr} ${it.label || it.legendLabel || ''}${
        this.writeKeys.has(it.nr) ? '*' : ''
      }`;
    const plain = shown.filter((it) => !it.shift).map(label);
    const shifted = shown.filter((it) => it.shift).map(label);
    const out: string[] = [];
    if (plain.length) out.push(plain.join('   '));
    if (shifted.length) out.push(shifted.join('   '));
    out.push(
      '(1..9,0 = F1..F10, shifted symbols = Shift+F, Esc = back, q = quit, * asks first)'
    );
    return out;
  }

  /** Draw the status and progress lines. */
  private drawFooter(): void {
    if (this.program) {
      this.paint(this.program);
      return;
    }
    this.frame = [];
    this.term.write(`${this.statusText}\r\n${this.progressText}\r\n`);
  }

  left(): void {
    if (this.leftResolve) this.leftResolve();
  }
}

/**
 * A cell as grid text.
 * @param c - the cell
 * @returns the text
 */
export function cellText(c: IpoCell): string {
  const text = String(c.text || '');
  if (c.kind === 'lamp') {
    const word = text.trim();
    const on =
      (c.meta && c.meta.on != null && word === String(c.meta.on)) ||
      /^(1|ein|on|an|ja|yes|aktiv|true)$/i.test(word);
    return `${on ? '(*)' : '( )'} ${word}`;
  }
  if (
    c.kind === 'gauge' &&
    c.meta &&
    c.meta.min != null &&
    c.meta.max != null
  ) {
    const n = parseFloat(text);
    if (Number.isFinite(n)) {
      const span = c.meta.max - c.meta.min || 1;
      const fill = Math.round(
        Math.max(0, Math.min(1, (n - c.meta.min) / span)) * GAUGE_WIDTH
      );
      return `[${'#'.repeat(fill)}${'.'.repeat(GAUGE_WIDTH - fill)}] ${text.trim()}`;
    }
  }
  return text;
}

/** How `tui` is steered. */
export interface TuiOptions extends LiveOptions {
  /** a menu to open once the script is up */
  menu?: string;
  /** the terminal (the process's own unless a test supplies one) */
  term?: Terminal;
  /** the engine client; the runtime's own unless a test fakes the car */
  apiFn?: ApiFn;
  /** the script, when a test supplies one instead of the site's */
  exec?: IpoExec;
  /** the module record, when a test supplies one */
  ecu?: EcuRecord;
  /** skip the cable (a test's fake car answers the api instead) */
  noBus?: boolean;
  /** the CLI's version, for the home's status line */
  version?: string;
}

/**
 * Run a module's script, or the home script when neither is given, until the user quits.
 * @param chassis - the chassis id, or undefined for the home
 * @param sgbd - the module (SGBD or INPA code), or undefined
 * @param opts
 * @returns the program's job log
 */
export async function tuiCommand(
  chassis: string | undefined,
  sgbd: string | undefined,
  opts: TuiOptions = {}
): Promise<{
  log: IpoProgramLike['log'];
  messages: IpoProgramLike['messages'];
}> {
  const R = loadRuntime();
  const home = !chassis && !sgbd;
  // a client handed in (a test's fake car) stands in for the shim
  if (opts.apiFn) setApiImpl(opts.apiFn);
  let cable = false;
  if (!opts.noBus) {
    if (home) {
      // the home runs without a cable too
      try {
        await connectBus(opts);
        cable = true;
      } catch (e) {
        if (!(e instanceof CliError)) throw e;
      }
    } else {
      await connectBus(opts);
      cable = true;
    }
  }
  const api = opts.apiFn || (runtimeGlobals().api as ApiFn);
  const host = terminalHomeHost(api, () =>
    `bmweb-cli ${opts.version || ''}  ${
      cable || (opts.noBus && !home) ? 'cable connected' : 'no cable'
    }`.trim()
  );
  // the status builtin reads this shared host object
  Object.assign(R.IPO_HOME_HOST, host);
  const term = opts.term || nodeTerminal();
  const ui = new TuiUi(term, R, host);
  let p: IpoProgramLike | null = null;
  try {
    let ecu: EcuRecord;
    let exec: IpoExec;
    if (opts.exec) {
      ecu = opts.ecu || {
        sgbd: String(sgbd || '').toLowerCase(),
        label: String(sgbd || '').toUpperCase(),
        chassis: String(chassis || '').toUpperCase(),
      };
      exec = opts.exec;
    } else if (home) {
      exec = R.ipoHomeExec();
      ecu = {
        sgbd: R.IPO_HOME_SGBD,
        code: 'BMWEB',
        label: 'BMWeb',
        _variant: R.IPO_HOME_SGBD.toUpperCase(),
      };
    } else {
      ({ ecu, exec } = await openModule(
        chassis as string,
        sgbd as string,
        opts.apiFn
      ));
    }
    const program = new R.IpoProgram(ecu, exec, ui);
    p = program;
    ui.attach(program);
    let starting = true;
    let leaving = false;
    /** Run the entry, then the menu asked for. */
    const enter = async (): Promise<void> => {
      const r = await program.start();
      if (leaving) return;
      if (program.noCable) throw new CliError('no cable connected');
      if (!r.ok) {
        const last = program.messages[program.messages.length - 1];
        throw new CliError(
          `${ecu.sgbd}: the script did not start (${r.reason || 'stopped'})` +
            (last ? `: ${last.title}${last.body ? ` ${last.body}` : ''}` : '')
        );
      }
      if (opts.menu) {
        if (!exec.procs[opts.menu])
          throw new CliError(`${ecu.sgbd}: no menu ${opts.menu}`);
        if (opts.menu !== program.menu) await program.openMenu(opts.menu);
      }
    };
    const entered = enter().finally(() => {
      starting = false;
    });
    /** Release and run inpaexit, but leave within QUIT_MS. */
    const quit = (): void => {
      if (leaving) return;
      leaving = true;
      const done = (async () => {
        if (starting) {
          ui.requestStop();
          program.cancelRequested = true;
          await entered.catch(() => {});
          // not to stop the exit job
          program.cancelRequested = false;
          ui.clearStop();
        }
        await program.leaveModule();
      })().catch(() => {});
      const late = new Promise<void>((r) => setTimeout(r, QUIT_MS));
      Promise.race([done, late]).then(() => ui.left());
    };
    // a closed terminal window or a kill still releases what the script drives
    const signals: NodeJS.Signals[] = opts.term ? [] : ['SIGTERM', 'SIGHUP'];
    for (const s of signals) process.on(s, quit);
    const unsubscribe = term.onKey((k) => {
      if (ui.modal) return;
      if (ui.scrollView(k.name)) return;
      const what = keyToPress(k);
      if (what === null) return;
      if (what === 'quit') {
        // a second Ctrl+C leaves at once
        if (leaving && k.ctrl && !opts.term) {
          term.close();
          process.exit(130);
        }
        quit();
        return;
      }
      if (leaving) return;
      if (what === 'back') {
        // only a run that is going can be stopped
        if (starting || program.running || program.busy) ui.requestStop();
        if (!starting) program.back().catch(() => {});
        return;
      }
      if (!starting) program.press(what).catch(() => {});
    });
    try {
      await Promise.race([ui.leftPromise, entered]);
      await ui.leftPromise;
    } finally {
      unsubscribe();
      for (const s of signals) process.off(s, quit);
    }
    return { log: program.log, messages: program.messages };
  } finally {
    if (p && !p.closed) p.close();
    term.close();
    if (opts.apiFn) setApiImpl(null);
    if (!opts.noBus) await disconnectBus(R);
  }
}
