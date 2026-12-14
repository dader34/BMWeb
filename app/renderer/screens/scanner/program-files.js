/**
 * @file The Work files window of a program run on the x86 engine: a folder
 * of the program's disk with its sub-folders. A file can be brought in from
 * the computer, saved to it, or opened as text.
 *
 * - Runs inside the program: call it from a routine the program runs when
 *   it has nothing to do.
 */

/* exported programWorkFiles */

/** The window: client size, margin and control ids. */
const PROGRAM_FILES = { w: 480, h: 340, m: 11, list: 10, add: 20, save: 21 };
/** Files opened as text on a double click. */
const PROGRAM_FILES_TEXT = /\.(log|txt|ini|csv|dat)$/i;
/** The program's own files, left out of the list. */
const PROGRAM_FILES_HIDDEN = /\.(exe|dll)$/i;
/** List box messages: empty it, select a row. */
const PROGRAM_FILES_LB = { reset: 0x184, select: 0x186 };

/**
 * Show the Work files window. Yields.
 * @param {Win32Host} host
 * @param {object} o
 * @param {string} o.root - the folder shown, e.g. 'C:\\BMWScan140'
 * @param {object} o.main - the program's main window
 * @param {(routine: () => Generator) => void} o.later - runs a routine in the program
 * @param {(folder: string) => Promise<?{path: string}>} o.pick - brings a file from the computer into a folder
 * @param {(name: string, data: Uint8Array) => void} o.save - hands a file to the computer
 */
function* programWorkFiles(host, o) {
  const wm = host.wm;
  const F = PROGRAM_FILES;
  const style = WS.popup | WS.caption | WS.sysMenu | WS.clipSiblings;
  const frame = host.user.frame({
    style,
    ex: WS_EX.windowEdge,
    menu: 0,
    scroll: [{ shown: false }, { shown: false }],
  });
  const w = F.w + 2 * (frame.b + frame.edge);
  const h = F.h + 2 * (frame.b + frame.edge) + frame.caption;
  const r = wm.windowRect(o.main);
  const create = function* (cls, name, st, x, y, cw, ch, parent, id) {
    const c = yield* wm.create({
      ex: parent ? 0 : WS_EX.windowEdge,
      cls,
      name,
      style: st,
      x,
      y,
      w: cw,
      h: ch,
      parent: (parent || o.main).hwnd,
      menu: id,
      inst: 0,
      param: 0,
      namePtr: 0,
      clsPtr: 0,
    });
    if (parent) c.font = host.user.menuFont;
    return c;
  };
  const d = yield* create(
    '#32770',
    'Work files',
    style,
    Math.max(0, (r.l + r.r - w) >> 1),
    Math.max(0, (r.t + r.b - h) >> 1),
    w,
    h,
    null,
    0
  );
  d.dlg = {};
  const child = (cls, name, st, x, y, cw, ch, id) =>
    create(cls, name, WS.child | WS.visible | st, x, y, cw, ch, d, id);
  const where = yield* child('Static', '', 0, F.m, F.m, F.w - 2 * F.m, 16, -1);
  const list = yield* child(
    'ListBox',
    '',
    WS.tabStop | WS.border | WS.vscroll | 1,
    F.m,
    F.m + 22,
    F.w - 2 * F.m,
    F.h - 80,
    F.list
  );
  const by = F.h - F.m - 23;
  yield* child('Button', '&Add file...', WS.tabStop, F.m, by, 100, 23, F.add);
  yield* child(
    'Button',
    '&Save to computer',
    WS.tabStop,
    F.m + 106,
    by,
    130,
    23,
    F.save
  );
  const close = yield* child(
    'Button',
    'Close',
    WS.tabStop,
    F.w - F.m - 75,
    by,
    75,
    23,
    2
  );

  let folder = o.root;
  /** the rows shown: {name, dir, up} */
  let rows = [];
  const fill = function* () {
    const last = (n) => n.name.slice(n.name.lastIndexOf('\\') + 1);
    const nodes = host.files
      .list(folder)
      .filter((n) => n.dir || !PROGRAM_FILES_HIDDEN.test(n.name))
      .sort(
        (a, b) =>
          Number(!!b.dir) - Number(!!a.dir) || last(a).localeCompare(last(b))
      );
    rows = [
      ...(folder === o.root ? [] : [{ name: '..', dir: true, up: true }]),
      ...nodes.map((n) => ({
        name: last(n),
        dir: !!n.dir,
        size: n.dir ? 0 : host.files.sizeOf(n),
      })),
    ];
    where.text = `${folder}\\`;
    wm.invalidate(where, null, true);
    yield* wm.send(list, PROGRAM_FILES_LB.reset, 0, 0);
    list.lb.items = rows.map((x) => ({
      text: x.dir ? `[${x.name}]` : `${x.name}  (${x.size} bytes)`,
      data: 0,
    }));
    yield* wm.send(list, PROGRAM_FILES_LB.select, rows.length ? 0 : -1, 0);
  };
  const picked = () => rows[list.lb.sel] || null;
  const refill = () => !d.destroyed && o.later(fill);

  d.dlg.onCommand = function* (id, code) {
    const row = picked();
    if (id === F.add && code === 0) {
      // the new file shows once it is on the program's disk
      o.pick(folder).then((got) => got && refill());
    } else if (id === F.save && code === 0) {
      const data =
        row && !row.dir && host.files.readFile(`${folder}\\${row.name}`);
      if (data) o.save(row.name, data);
    } else if (id === F.list && code === 2 && row) {
      if (row.dir) {
        folder = row.up
          ? folder.slice(0, folder.lastIndexOf('\\'))
          : `${folder}\\${row.name}`;
        yield* fill();
        return;
      }
      const path = `${folder}\\${row.name}`;
      const data = host.files.readFile(path);
      if (!data) return;
      if (!PROGRAM_FILES_TEXT.test(row.name)) return o.save(row.name, data);
      // a text file opens in a window; Save there writes it back
      yield* host.textWindow({
        title: row.name,
        text: new TextDecoder('windows-1252').decode(data),
        owner: d.hwnd,
        onEdit: (text) => {
          host.files.writeFile(
            path,
            Uint8Array.from(text, (c) => charToCp1252(c.charCodeAt(0)) & 0xff)
          );
          refill();
        },
      });
    } else if (id === 2 && !d.destroyed) yield* wm.destroy(d);
  };
  d.dlg.focus = list;
  d.dlg.defButton = close;
  yield* fill();
  yield* wm.show(d, 5);
  yield* wm.activate(d, 1);
  yield* wm.setFocus(list);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { programWorkFiles };
