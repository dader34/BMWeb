// Draws a screen ISTA built, from the JSON the page's .NET side writes:
// {t: class, a: attributes, x: text, c: children, "Owner.Property": [nodes]}.

import { gatewayDownloadLink } from '../core/gateway-download.mjs';

const num = (v) =>
  v === undefined || v === 'Auto' || v === 'NaN' ? null : parseFloat(v);

/** How long the moving highlight of a progress bar takes to cross it. */
const SWEEP_MS = 1600;
document.head.append(
  Object.assign(document.createElement('style'), {
    // the bar sweep, and a document's scroll bar with nothing to scroll
    textContent:
      '@keyframes ista-sweep { from { left: -35% } to { left: 100% } }' +
      ' [data-unneeded] { display: none !important }',
  })
);

/**
 * A progress bar: filled as far as its value says, with a highlight moving
 * across it while it is shown. The highlight keeps its place across redraws.
 */
function progressBar(el, a) {
  const s = el.style;
  s.position = 'relative';
  s.overflow = 'hidden';
  s.boxSizing = 'border-box';
  s.background = colour(a.Background) || '#fff';
  s.border = `1px solid ${colour(a.BorderBrush) || '#a9a9a9'}`;
  if (!s.height) s.height = '19px';
  const tint = colour(a.Foreground) || '#699';
  const low = num(a.Minimum) ?? 0,
    high = num(a.Maximum) ?? 100,
    value = num(a.Value) ?? 0;
  const unknown = /^true$/i.test(a.IsIndeterminate || '');
  const part = unknown
    ? 0
    : Math.max(0, Math.min(1, (value - low) / (high - low || 1)));
  const fill = document.createElement('div');
  fill.style.cssText = `position:absolute;left:0;top:0;bottom:0;width:${part * 100}%;background:${tint}`;
  const moving = document.createElement('div');
  moving.style.cssText = `position:absolute;top:0;bottom:0;width:35%;opacity:.45;background:linear-gradient(90deg, transparent, ${tint} 40%, #fff 50%, ${tint} 60%, transparent);animation:ista-sweep ${SWEEP_MS}ms linear infinite;animation-delay:-${Math.round(performance.now() % SWEEP_MS)}ms`;
  el.dataset.bar_value = unknown ? 'unknown' : String(value);
  el.dataset.bar_part = String(part);
  el.append(fill, moving);
  shareOn(el);
  return el;
}

/** How far ISTA's running work has got (0 to 1) as the program last said, and when; null when it cannot tell. */
let workShare = null,
  workShareAt = 0;
/** How long a share stays shown without a new one. */
const SHARE_KEPT_MS = 60000;

/**
 * Shows the share of the running work on one of ISTA's progress bars: the
 * filled part and a percentage; without one the bar is as ISTA drew it.
 * @param {HTMLElement} bar
 */
function shareOn(bar) {
  const [fill, moving] = bar.children;
  const known =
    workShare !== null && performance.now() - workShareAt < SHARE_KEPT_MS;
  let label = bar.querySelector('[data-share]');
  if (!known) {
    label?.remove();
    fill.style.width = `${Number(bar.dataset.bar_part) * 100}%`;
    moving.style.display = '';
    return;
  }
  if (!label) {
    label = document.createElement('div');
    label.dataset.share = '1';
    label.style.cssText =
      'position:absolute;inset:0;display:grid;place-items:center;font-size:11px;color:#000';
    bar.append(label);
  }
  fill.style.width = `${workShare * 100}%`;
  moving.style.display = 'none';
  label.textContent = `${Math.floor(workShare * 100)}%`;
}

/**
 * Takes a line the program wrote about how far its work has got.
 * @param {string} line
 * @returns {boolean} whether the line was one
 */
function shareSaid(line) {
  const said = /^SHARE (\S+)$/.exec(line);
  if (!said) return false;
  workShare = said[1] === 'none' ? null : Number(said[1]);
  workShareAt = performance.now();
  document.querySelectorAll('[data-bar_value]').forEach(shareOn);
  return true;
}

/** A WPF colour (#AARRGGBB or a name) as CSS. */
function colour(v) {
  if (!v) return null;
  const m = /^#([0-9a-f]{2})([0-9a-f]{6})$/i.exec(v);
  return m ? `#${m[2]}${m[1]}` : v;
}

/** "l,t,r,b", "h,v" or "all" as CSS lengths. */
function sides(v) {
  const p = String(v)
    .split(/[ ,]+/)
    .filter(Boolean)
    .map((x) => parseFloat(x) || 0);
  if (p.length === 1) return `${p[0]}px`;
  if (p.length === 2) return `${p[1]}px ${p[0]}px`;
  return `${p[1]}px ${p[2]}px ${p[3]}px ${p[0]}px`;
}

/** A grid track: Auto, a star weight or pixels. */
/**
 * A grid's rows or columns as CSS tracks. A star size with a largest size
 * grows up to it; star shares adding up to less than one still share all
 * the room, as in WPF.
 */
function tracks(defs, size) {
  const max = defs.map((d) => num(d.a[`Max${size}`]));
  const stars = defs.map((d, i) => {
    const v = d.a[size];
    if (max[i] !== null) return 0;
    return !v || v === '*' ? 1 : v.endsWith('*') ? parseFloat(v) : 0;
  });
  // the shares of the rows that stay star-sized
  const total = stars.reduce((x, y) => x + y, 0);
  return defs
    .map((d, i) => {
      const v = d.a[size];
      const star = !v || v === '*' || v.endsWith('*');
      if (star && max[i] !== null) return `minmax(0, ${max[i]}px)`;
      if (stars[i])
        return `minmax(0, ${total < 1 ? stars[i] / total : stars[i]}fr)`;
      // an Auto row is as tall as its content wants, as WPF measures it: never squeezed
      if (size === 'Height' && /^auto$/i.test(v || '')) return 'max-content';
      return track(v);
    })
    .join(' ');
}

function track(v) {
  if (!v || v === '*') return 'minmax(0, 1fr)';
  // markup writes it either way
  if (/^auto$/i.test(v)) return 'auto';
  return v.endsWith('*')
    ? `minmax(0, ${parseFloat(v)}fr)`
    : `${parseFloat(v)}px`;
}

/** Product names, shown as BMWeb's. */
const NAMES = {
  'ISTA+': 'BMWeb Workshop',
  ISTA: 'BMWeb Workshop',
  'BMW Service': 'BMWeb Service',
  Werkstattsystem: 'Workshop System',
};
const named = (text) => NAMES[text] ?? text;

const TEXT = new Set([
  'TextBlock',
  'Label',
  'Run',
  'Button',
  'IstaButton',
  'ToggleButton',
  'RadioButton',
  'CheckBox',
  'TextBox',
  'Paragraph',
]);
/** How wide ISTA's calendar is drawn, as a date field. */
const CALENDAR_WIDTH = '200px';
/** A document's blocks of text, which stack at their own height. */
const FLOW = new Set(['Section', 'List', 'ListItem', 'Paragraph']);
/** Pieces of running text: they flow in a line instead of stacking. */
const INLINE = new Set([
  'Run',
  'Span',
  'Bold',
  'Italic',
  'Underline',
  'Hyperlink',
  'LineBreak',
]);

/**
 * Vehicle interface settings BMWeb does not support, left out: every
 * interface but EDIABAS (VCI_EDIABAS), which runs on BMWeb's own cable, a
 * K+DCAN cable or the Ethernet cable through the gateway program, and the
 * dealer network settings beside them.
 */
const LEFT_OUT_SETTINGS = new Set([
  'VCI_DIRECTHOST',
  'VCI_OMITEC',
  'VCI_NVM',
  'VCI_IVM',
  'VCI_SIMULATION_MODE',
  'VCI_PTT',
  'VCI_RPLUS',
  'ExtendedConfigStack',
]);

/** The port the gateway program serves on unless set otherwise, and where another choice is kept. */
const GATEWAY_PORT = 6802;
const GATEWAY_PORT_KEY = 'bmweb-workshop-gateway-port';

/** The gateway program's port: the one set in the interface settings, else its default. */
function gatewayPort() {
  const set = Number(localStorage.getItem(GATEWAY_PORT_KEY));
  return validPort(set) ? set : GATEWAY_PORT;
}

/** Whether a number is a port the gateway program can serve on. */
function validPort(n) {
  return Number.isInteger(n) && n >= 1024 && n <= 65535;
}

/** The gateway program's address on this computer, as a BMWeb cable. */
function gatewayCable() {
  return `enet://127.0.0.1:${gatewayPort()}`;
}
/** Where the cable used before the gateway was chosen is kept. */
const CABLE_BEFORE = 'bmweb-workshop-cable-before';

/** Whether BMWeb's cable is the Ethernet cable through the gateway program. */
function onGateway() {
  const url = car && car.Settings ? car.Settings.get('gatewayUrl', '') : '';
  return /^enet:\/\//i.test(url || '');
}

/**
 * Switch BMWeb's cable to the gateway program, or back to the cable used before.
 * @param {boolean} gateway
 * @param {boolean} [again] - connect anew though the choice is the same (the port changed)
 */
async function chooseCable(gateway, again = false) {
  if (!car || (onGateway() === gateway && !again)) return;
  if (gateway) {
    // the cable to go back to is the one used before the gateway, not the gateway itself
    if (!onGateway())
      localStorage.setItem(
        CABLE_BEFORE,
        car.Settings.get('gatewayUrl', '') || ''
      );
    car.Settings.set('gatewayUrl', gatewayCable());
  } else {
    car.Settings.set('gatewayUrl', localStorage.getItem(CABLE_BEFORE) || '');
  }
  try {
    if (car.webBus.connected) await car.webBus.disconnect();
    await car.webBus.reconnect();
  } catch (e) {
    cable.note = String((e && e.message) || e);
  }
  cableRead();
}

/** ISTA's tabs that are not shown, by tab name. */
const TABS_NOT_SHOWN = new Set([
  'VehicleInformation_RepairHistory',
  'VehicleInformation_InformationByServiceCase',
]);

/** ISTA's sections that run in the gateway's programming engine, by tab name. */
const NEEDS_GATEWAY =
  /^(VehicleManagement_(SoftwareUpdate|EcuExchange|VehicleModification)|ServicePlan_ProgrammingPlan)/;

/** Whether the programming engine can be reached: the cable is the gateway program's, and open. */
function engineReachable() {
  const bus = car && car.webBus;
  return !!(
    bus &&
    bus.connected &&
    bus.port &&
    typeof bus.port.psdz === 'function'
  );
}

/** Greys the sections that need the gateway while it is not connected. */
function gatedRefresh() {
  const open = engineReachable();
  for (const tab of document.querySelectorAll('[data-tab]')) {
    if (!NEEDS_GATEWAY.test(tab.dataset.tab)) continue;
    tab.style.opacity = open ? '' : '0.45';
    tab.title = open ? '' : 'Needs the BMWeb gateway program';
  }
}

/** Says that a section needs the gateway program, and offers to connect to it. */
function gatewayNotice() {
  document.querySelector('[data-gateway-notice]')?.remove();
  const box = document.createElement('div');
  box.dataset.gatewayNotice = '1';
  box.style.cssText =
    'position:fixed;left:50%;top:42%;transform:translate(-50%,-50%);width:460px;background:#fff;border:1px solid #999;box-shadow:0 6px 24px rgba(0,0,0,.35);font:14px Arial,sans-serif;color:#000;z-index:70';
  box.innerHTML =
    '<div style="padding:6px 12px;background:#d9d9d9;border-bottom:1px solid #bbb">BMWeb gateway needed</div>' +
    '<div style="padding:16px 14px 6px;line-height:1.45">' +
    '<p style="margin:0 0 10px">Programming and coding run in the <b>BMWeb gateway</b> program on this computer, over the car\u2019s Ethernet (ENET) cable.</p>' +
    '<p style="margin:0 0 10px">Start the gateway program, keep its window open, then connect to it here.</p>' +
    '<p style="margin:0 0 10px"><a data-gateway-download>Download the BMWeb gateway</a></p>' +
    '<p data-gateway-said style="margin:0;min-height:18px;color:#a00"></p></div>' +
    '<div style="display:flex;justify-content:flex-end;gap:1px;padding:8px">' +
    '<button data-gateway-use style="min-width:141px;height:45px;border:0;background:#ccc;font:inherit;cursor:pointer">Connect to the gateway</button>' +
    '<button data-gateway-close style="min-width:141px;height:45px;border:0;background:#ccc;font:inherit;cursor:pointer">Close</button></div>';
  gatewayDownloadLink(box.querySelector('[data-gateway-download]'));
  box.querySelector('[data-gateway-close]').onclick = () => box.remove();
  box.querySelector('[data-gateway-use]').onclick = async () => {
    const said = box.querySelector('[data-gateway-said]');
    said.style.color = '#555';
    said.textContent = 'Connecting\u2026';
    await chooseCable(true);
    if (engineReachable()) {
      box.remove();
      gatedRefresh();
      return;
    }
    said.style.color = '#a00';
    said.textContent = `No gateway answered on port ${gatewayPort()}. Is it running, and on that port?`;
  };
  document.body.append(box);
}

/**
 * ISTA's EDIABAS choice with BMWeb's gateway beside it: both run on BMWeb's
 * engine, so to ISTA both are EDIABAS; they differ in the cable BMWeb uses.
 * @param {HTMLElement} ediabas - ISTA's radio button, drawn
 * @returns {HTMLElement}
 */
function gatewayChoice(ediabas) {
  const box = document.createElement('div');
  box.style.cssText = 'display:grid';
  const gateway = ediabas.cloneNode(true);
  delete gateway.dataset.id;
  gateway.dataset.name = 'BMWEB_GATEWAY';
  const label = gateway.querySelector('[data-t="ContentPresenter"]');
  if (label) label.textContent = 'BMWeb gateway (Ethernet cable)';
  // each shows its dot when its cable is the one in use
  const dot = (el) => {
    let d = el.querySelector('[data-name="CheckMark"]');
    const ring = el.querySelector('[data-name="Border"]');
    if (!d && ring) {
      d = ring.cloneNode(false);
      d.dataset.name = 'CheckMark';
      d.style.cssText +=
        ';min-width:5px;min-height:5px;max-width:5px;max-height:5px;margin:4px;border:0;background:#000';
      ring.after(d);
    }
    return d;
  };
  const show = () => {
    const on = onGateway();
    const a = dot(ediabas);
    const b = dot(gateway);
    if (a) a.style.visibility = on ? 'hidden' : '';
    if (b) b.style.visibility = on ? '' : 'hidden';
  };
  ediabas.addEventListener('click', () => chooseCable(false).then(show));
  gateway.addEventListener('click', () => chooseCable(true).then(show));
  show();
  const download = document.createElement('a');
  download.textContent = 'Download the BMWeb gateway';
  download.style.cssText = 'margin:0 0 6px 24px;font:13px Arial,sans-serif';
  gatewayDownloadLink(download);
  box.append(ediabas, gateway, gatewayPortField(), download);
  return box;
}

/**
 * The gateway program's port, for when it does not serve on its default:
 * a new port is used at once when the gateway is the cable in use.
 * @returns {HTMLElement}
 */
function gatewayPortField() {
  const row = document.createElement('label');
  row.style.cssText =
    'display:flex;align-items:center;gap:8px;margin:2px 0 6px 24px;font:13px Arial,sans-serif;color:#000';
  const input = document.createElement('input');
  input.type = 'number';
  input.min = '1024';
  input.max = '65535';
  input.value = String(gatewayPort());
  input.style.cssText = 'width:80px;font:inherit;padding:2px 4px';
  const said = document.createElement('span');
  said.style.color = '#a00';
  input.addEventListener('change', () => {
    const port = Number(input.value);
    if (!validPort(port)) {
      said.textContent = 'A port from 1024 to 65535';
      return;
    }
    said.textContent = '';
    localStorage.setItem(GATEWAY_PORT_KEY, String(port));
    if (onGateway()) chooseCable(true, true);
  });
  row.append('Gateway port', input, said);
  return row;
}

/** A padding on the left side only, as ISTA writes a tab header's, and the room kept right of its label. */
const LEFT_ONLY = /^\s*[1-9][\d.]*(?:[ ,]+0(?:\.0+)?){3}\s*$/;
const TAB_LABEL_INSET = '6px';
/** The space between tab headers that bring none of their own. */
const TAB_GAP = '2px';
/** Black, as an element's style gives it back. */
const BLACK = 'rgb(0, 0, 0)';

/**
 * Whether a drawing node has any text in it, its own or its children's.
 * @param {object} n
 * @returns {boolean}
 */
function hasText(n) {
  return /"x":"[^"]*\S|"(Text|Content)":"[^"]*\S/.test(JSON.stringify(n));
}

function node(n, parent) {
  if (typeof n === 'string') return document.createTextNode(n);
  let a = n.a || {};
  if (a.Visibility === 'Collapsed' || a.Visibility === 'Hidden') return null;
  if (LEFT_OUT_SETTINGS.has(a.Name)) return null;
  // ISTA's programming note with nothing to say (no programming session) is left out, not drawn as an empty box
  if (n.t === 'ProgrammingNoteView' && !hasText(n)) return null;
  if (a.Name === 'VCI_EDIABAS' && !n.drawn) {
    const ediabas = node({ ...n, drawn: true }, parent);
    return ediabas ? gatewayChoice(ediabas) : null;
  }
  // BMWeb leaves out ISTA's history, feedback and remote help buttons; the settings button takes the freed place next to close
  if (n.t === 'Button' && parent === 'Grid' && n.tpl) {
    const icon = (JSON.stringify(n.tpl).match(/img:[^"]*/) || [''])[0];
    if (
      a.Name === 'btnHistory' ||
      /\/(history|mail|help|teleservice-help)_\w+\.\w+$/.test(icon)
    )
      return null;
    // print and settings move up one place, into the gap the help button leaves
    if (/\/(print|settings)_\w+\.\w+$/.test(icon))
      a = { ...a, 'Grid.Column': +a['Grid.Column'] + 1 };
    // in place of ISTA's operation settings: the car cable, chosen and shown here
    if (/\/operationsettings_\w+\.\w+$/.test(icon)) return cableButton();
  }
  // shown only on hover or when opened, which is not drawn yet
  if (n.t === 'Popup' || n.t === 'ToolTip') return null;
  // a scroll bar outside a document view: the area it scrolls has the page's own
  if (
    n.t === 'ScrollBar' &&
    !/^ScrollBar(Vertical|Horizontal)$/.test(a.Name || '')
  )
    return null;
  if (n.t === 'LineBreak') return document.createElement('br');
  if (a.TreeItem && parent !== 'TreeRow') return treeItem(n, 0);
  const el = document.createElement(INLINE.has(n.t) ? 'span' : 'div');
  el.dataset.t = n.t;
  if (n.t === 'Bold') el.style.fontWeight = 'bold';
  if (n.t === 'Paragraph') el.style.margin = '0 0 6px';
  if (a.Name) el.dataset.name = a.Name;
  if (a.TabName) el.dataset.tab = a.TabName;
  // a document view's scroll bars show once the document has said it needs them
  if (n.t === 'ScrollBar') el.dataset.unneeded = '1';
  if (n.t === 'ScrollViewer') el.style.overflow = 'auto';
  if (n.k) {
    el.dataset.id = n.i;
    el.style.cursor = 'pointer';
  }
  const s = el.style;
  s.boxSizing = 'border-box';
  s.minWidth = '0';
  s.minHeight = '0';
  if (num(a.Width) !== null) s.width = `${num(a.Width)}px`;
  if (num(a.Height) !== null) s.height = `${num(a.Height)}px`;
  if (num(a.MinWidth) !== null) s.minWidth = `${num(a.MinWidth)}px`;
  if (num(a.MinHeight) !== null) s.minHeight = `${num(a.MinHeight)}px`;
  if (num(a.MaxWidth) !== null) s.maxWidth = `${num(a.MaxWidth)}px`;
  if (num(a.MaxHeight) !== null) s.maxHeight = `${num(a.MaxHeight)}px`;
  if (a.Margin) s.margin = sides(a.Margin);
  if (a.Padding) s.padding = sides(a.Padding);
  // a tab header padded on its left only: its label would run up to the right edge
  if (n.t === 'CommandBorder' && LEFT_ONLY.test(a.Padding || ''))
    s.paddingRight = TAB_LABEL_INSET;
  if (a.Background) s.background = colour(a.Background);
  if (a.Foreground) s.color = colour(a.Foreground);
  if (parseFloat(a.FontSize) > 0) s.fontSize = `${parseFloat(a.FontSize)}px`;
  if (a.FontWeight) s.fontWeight = a.FontWeight.toLowerCase();
  if (a.FontFamily) s.fontFamily = `${a.FontFamily}, Arial, sans-serif`;
  if (a.Opacity) s.opacity = a.Opacity;
  if (a['Panel.ZIndex']) {
    s.zIndex = a['Panel.ZIndex'];
    s.position = 'relative';
  }
  if (a.BorderThickness) {
    s.borderStyle = 'solid';
    s.borderWidth = sides(a.BorderThickness);
    s.borderColor = colour(a.BorderBrush) || 'transparent';
  }
  if (a.CornerRadius) s.borderRadius = sides(a.CornerRadius);
  if (a.TextAlignment || a.HorizontalContentAlignment)
    s.textAlign = (
      a.TextAlignment || a.HorizontalContentAlignment
    ).toLowerCase();
  if (a.TextWrapping === 'Wrap') s.whiteSpace = 'normal';
  const h = {
    Left: 'start',
    Right: 'end',
    Center: 'center',
    Stretch: 'stretch',
  }[a.HorizontalAlignment];
  const v = {
    Top: 'start',
    Bottom: 'end',
    Center: 'center',
    Stretch: 'stretch',
  }[a.VerticalAlignment];
  if (h) s.justifySelf = h;
  if (v) s.alignSelf = v;
  // in a stack, only the alignment across the stack's direction places a child
  if (parent === 'StackPanel') s.alignSelf = h || 'stretch';
  if (parent === 'StackPanelH') s.alignSelf = v || 'stretch';

  // where this sits in its parent
  if (parent === 'Grid') {
    // a grid inside a grid writes its own place without the "Grid." prefix
    const at = (name) =>
      +(a[`Grid.${name}`] ?? (n.t === 'Grid' ? a[name] : undefined)) || 0;
    s.gridRow = `${at('Row') + 1} / span ${at('RowSpan') || 1}`;
    s.gridColumn = `${at('Column') + 1} / span ${at('ColumnSpan') || 1}`;
  }

  hover(el, n);
  if (n.e) {
    // a text box: what is typed goes to ISTA
    const box = document.createElement('input');
    box.value = a.Text || '';
    box.dataset.id = n.i;
    box.dataset.edit = '1';
    if (a.MaxLength) box.maxLength = +a.MaxLength;
    if (a.CharacterCasing === 'Upper') box.style.textTransform = 'uppercase';
    box.style.cssText +=
      ';width:100%;box-sizing:border-box;font:inherit;padding:4px 6px;border:1px solid #888';
    // ISTA's calendar: a date field, its picked date sent as year-month-day
    if (n.t === 'Calendar') {
      box.type = 'date';
      box.value = /^\d{4}-\d\d-\d\d/.test(a.SelectedDate || '')
        ? a.SelectedDate.slice(0, 10)
        : '';
      s.width = CALENDAR_WIDTH;
      s.height = '';
    }
    el.append(box);
    return el;
  }
  if (n.t === 'ProgressBar') return progressBar(el, a);
  if (n.tpl) {
    // a control with a template: the template is what is seen; this box only places it
    s.background = '';
    s.borderStyle = '';
    s.borderWidth = '';
    s.padding = '';
    // the close button always works inside BMWeb: it leaves for BMWeb's home screen
    const leaves =
      BMWEB_HOME &&
      LEAVES.test(
        '/' +
          (JSON.stringify(n.tpl).match(/img:[^"]*/) || [''])[0].split('/').pop()
      );
    if (a.IsEnabled === 'False' && !leaves) {
      el.style.cursor = 'default';
      el.style.opacity = '.6';
      delete el.dataset.id;
    }
    s.display = 'grid';
    const inner = node(n.tpl, n.t);
    if (inner) {
      inner.style.margin = inner.style.margin || '0';
      el.append(inner);
    }
    return el;
  }
  // a border holds one child and places it by the child's own alignment
  if (/Border$/.test(n.t)) s.display = 'grid';
  if (n.t === 'Polyline' || n.t === 'Polygon') {
    // a drawn outline, such as the cut corner of a tab
    const pts = String(a.Points || '')
      .trim()
      .split(/\s+/)
      .map((p) => p.split(',').map(Number))
      .filter((p) => p.length === 2);
    if (!pts.length) return null;
    const w = Math.max(...pts.map((p) => p[0])),
      h = Math.max(...pts.map((p) => p[1]));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);
    svg.style.cssText = 'display:block;flex:0 0 auto;overflow:visible';
    const shape = document.createElementNS(
      'http://www.w3.org/2000/svg',
      n.t === 'Polygon' ? 'polygon' : 'polyline'
    );
    shape.setAttribute('points', pts.map((p) => p.join(',')).join(' '));
    shape.setAttribute('fill', colour(a.Fill) || 'none');
    shape.setAttribute('stroke', colour(a.Stroke) || 'none');
    shape.setAttribute('stroke-width', a.StrokeThickness || 1);
    svg.append(shape);
    if (v)
      svg.style.alignSelf = {
        start: 'flex-start',
        end: 'flex-end',
        center: 'center',
        stretch: 'stretch',
      }[v];
    return svg;
  }
  if (n.pdf !== undefined) {
    // one of ISTA's PDF documents: the file it wrote, in the browser's own PDF viewer
    const page = document.createElement('iframe');
    page.dataset.pdf = n.pdf;
    page.style.cssText = 'width:100%;height:100%;border:0;background:#fff';
    // as ISTA's own page shows it: no toolbar, no side panel; the page as wide as the frame
    unzoomed(page);
    pdfAddress(n.pdf).then((url) => {
      if (url) page.src = `${url}#toolbar=0&navpanes=0&scrollbar=0&view=FitH`;
    });
    el.style.display = 'grid';
    el.append(page);
    return el;
  }
  if (n.html !== undefined) {
    // a document ISTA wrote as a web page, shown apart from this page
    const page = document.createElement('iframe');
    // its scripts run apart from this page; what they call on ISTA's script object is passed on
    page.sandbox = 'allow-scripts';
    page.dataset.browser = n.i;
    page.srcdoc = SCRIPT_OBJECT + n.html + SCRIPT_AFTER;
    page.istaHtml = n.html;
    page.style.cssText = 'width:100%;height:100%;border:0;background:#fff';
    el.style.display = 'grid';
    el.append(page);
    return el;
  }
  if (n.grid) return table(el, n);
  if (n.t === 'ListView') return listView(el, n);
  if (n.t === 'Path') {
    // a drawn shape, scaled to the size its markup gives
    const data = String(a.Data || '').replace(/^\s*F[01]\s*/, '');
    const nums = (data.match(/-?\d*\.?\d+(?:e-?\d+)?/gi) || []).map(Number);
    if (nums.length < 4) return null;
    const xs = nums.filter((_, i) => i % 2 === 0),
      ys = nums.filter((_, i) => i % 2 === 1);
    const x0 = Math.min(...xs),
      y0 = Math.min(...ys),
      bw = Math.max(...xs) - x0 || 1,
      bh = Math.max(...ys) - y0 || 1;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `${x0} ${y0} ${bw} ${bh}`);
    svg.setAttribute('width', num(a.Width) ?? bw);
    svg.setAttribute('height', num(a.Height) ?? bh);
    if (a.Stretch === 'Fill') svg.setAttribute('preserveAspectRatio', 'none');
    svg.style.cssText = 'display:block;flex:0 0 auto;overflow:visible';
    if (a.Margin) svg.style.margin = sides(a.Margin);
    const flipped = JSON.stringify(
      n['UIElement.RenderTransform'] || ''
    ).includes('"ScaleX":"-1"');
    if (flipped) svg.style.transform = 'scaleX(-1)';
    const shape = document.createElementNS(
      'http://www.w3.org/2000/svg',
      'path'
    );
    shape.setAttribute('d', data);
    shape.setAttribute('fill', colour(a.Fill) || (a.Stroke ? 'none' : '#666'));
    if (a.Stroke) {
      shape.setAttribute('stroke', colour(a.Stroke));
      shape.setAttribute('stroke-width', a.StrokeThickness || 1);
    }
    svg.append(shape);
    // a shape smaller than its place sits in the middle of it, unless its markup places it
    svg.style.justifySelf = h && h !== 'stretch' ? h : 'center';
    svg.style.alignSelf = v && v !== 'stretch' ? v : 'center';
    return svg;
  }
  if (n.t === 'Line') {
    const x1 = +a.X1 || 0,
      x2 = +a.X2 || 0,
      y1 = +a.Y1 || 0,
      y2 = +a.Y2 || 0;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', Math.max(x1, x2) + 1);
    svg.setAttribute('height', Math.max(y1, y2) + 1);
    svg.style.cssText = 'display:block;overflow:visible';
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    for (const [k, v] of [
      ['x1', x1],
      ['x2', x2],
      ['y1', y1],
      ['y2', y2],
    ])
      line.setAttribute(k, v);
    line.setAttribute('stroke', colour(a.Stroke) || '#000');
    line.setAttribute('stroke-width', a.StrokeThickness || 1);
    svg.append(line);
    return placed(svg, s);
  }
  if (n.t === 'Rectangle') {
    if (a.Fill) s.background = colour(a.Fill);
    if (a.Stroke)
      s.border = `${parseFloat(a.StrokeThickness) || 1}px solid ${colour(a.Stroke)}`;
    return el;
  }
  if (n.t === 'Ellipse') {
    if (!a.Fill && !a.Stroke) return null;
    s.borderRadius = '50%';
    if (a.Fill) s.background = colour(a.Fill);
    if (a.Stroke)
      s.border = `${parseFloat(a.StrokeThickness) || 1}px solid ${colour(a.Stroke)}`;
    return el;
  }
  // a wiring diagram: fitted to the width; a click shows it three times as large, scrolled
  if (n.t === 'SvgViewer') {
    if (!a.Source || !a.Source.startsWith('data:')) return el;
    s.overflow = 'auto';
    s.background = '#fff';
    const img = document.createElement('img');
    img.src = a.Source;
    img.style.cssText = 'display:block;width:100%;cursor:zoom-in';
    img.onclick = () => {
      const fitted = img.style.width === '100%';
      img.style.width = fitted ? `${el.clientWidth * DIAGRAM_ZOOM}px` : '100%';
      img.style.cursor = fitted ? 'zoom-out' : 'zoom-in';
    };
    el.append(img);
    return el;
  }
  if (n.t === 'Image') {
    if (
      !a.Source ||
      !(a.Source.startsWith('img:') || a.Source.startsWith('data:'))
    )
      return null;
    const img = document.createElement('img');
    img.src = a.Source.startsWith('data:')
      ? a.Source
      : 'img/' + a.Source.slice(4);
    img.style.cssText = 'max-width:100%;max-height:100%;display:block';
    if (a.Stretch === 'None') img.style.maxWidth = img.style.maxHeight = 'none';
    // a picture with a largest width and height grows to the biggest size that fits both
    const mw = num(a.MaxWidth),
      mh = num(a.MaxHeight);
    if (mw !== null && mh !== null && a.Stretch !== 'None') {
      img.style.maxWidth = img.style.maxHeight = 'none';
      s.maxWidth = s.maxHeight = '';
      const size = () => {
        const k = Math.min(mw / img.naturalWidth, mh / img.naturalHeight);
        if (k > 0 && isFinite(k)) {
          img.style.width = `${img.naturalWidth * k}px`;
          img.style.height = `${img.naturalHeight * k}px`;
        }
      };
      img.addEventListener('load', size);
      if (img.complete) size();
    }
    el.append(img);
    return el;
  }
  const kids = n.c || [];
  if (
    n.t === 'Grid' ||
    n['Grid.RowDefinitions'] ||
    n['Grid.ColumnDefinitions']
  ) {
    s.display = 'grid';
    const rows = n['Grid.RowDefinitions'] || [],
      cols = n['Grid.ColumnDefinitions'] || [];
    s.gridTemplateRows = rows.length
      ? tracks(rows, 'Height')
      : 'minmax(0, 1fr)';
    s.gridTemplateColumns = cols.length
      ? tracks(cols, 'Width')
      : 'minmax(0, 1fr)';
    for (const k of kids) {
      const c = node(k, 'Grid');
      if (!c) continue;
      // a place past the last row or column is the last one, as in WPF
      if (+c.style.gridRowStart > rows.length && rows.length)
        c.style.gridRow = `${rows.length} / span 1`;
      if (+c.style.gridColumnStart > cols.length && cols.length)
        c.style.gridColumn = `${cols.length} / span 1`;
      el.append(c);
    }
  } else if (/TabControl$/.test(n.t)) {
    tabs(el, n, kids);
  } else if (n.t === 'TreeView') {
    s.overflow = 'auto';
    s.background = s.background || '#fff';
    for (const k of kids) {
      const c = node(k, n.t);
      if (c) el.append(c);
    }
  } else if (n.t === 'BulletDecorator') {
    // a mark, then what it marks
    s.display = 'flex';
    s.alignItems = 'center';
    for (const k of kids) {
      const c = node(k, n.t);
      if (c) {
        c.style.flex = '0 0 auto';
        el.append(c);
      }
    }
  } else if (n.t === 'DockPanel') {
    dock(el, kids, a.LastChildFill !== 'False');
  } else {
    // a list lays its items out with the panel its markup names
    const panel = ((Object.entries(n).find(([k]) =>
      k.endsWith('.ItemsPanel')
    ) || [])[1] || [])[0];
    // items on a canvas lie over each other, each with the whole canvas
    const layered = panel && panel.a && panel.a.Panel === 'Canvas';
    const gridded = panel && panel.a && panel.a.Panel === 'Grid';
    if (layered) {
      s.display = 'block';
      s.position = 'relative';
    } else if (gridded) {
      // a grid whose tracks the list's data gives; each item sits in the cell its style names
      s.display = 'grid';
      s.justifyContent = 'start';
      s.alignContent = 'start';
      if (panel.a.Cols)
        s.gridTemplateColumns = panel.a.Cols.split(' ').map(track).join(' ');
      if (panel.a.Rows)
        s.gridTemplateRows = panel.a.Rows.split(' ').map(track).join(' ');
      if (panel.a.Margin) s.padding = sides(panel.a.Margin);
    } else if (panel && panel.a && panel.a.Panel) {
      s.display = 'flex';
      const wrap = panel.a.Panel === 'WrapPanel';
      s.flexDirection =
        (panel.a.Orientation || (wrap ? 'Horizontal' : 'Vertical')) ===
        'Horizontal'
          ? 'row'
          : 'column';
      if (wrap) s.flexWrap = 'wrap';
    }
    if (n.t === 'StackPanel' || n.t === 'WrapPanel') {
      s.display = 'flex';
      s.flexDirection = a.Orientation === 'Horizontal' ? 'row' : 'column';
      if (n.t === 'WrapPanel') {
        s.flexWrap = 'wrap';
        s.flexDirection = a.Orientation === 'Vertical' ? 'column' : 'row';
      }
    }
    // a holder of one thing gives it all its room, placed by the thing's own alignment
    else if (!TEXT.has(n.t) && !INLINE.has(n.t) && kids.length && !panel) {
      s.display = 'grid';
      if (n.t === 'Viewbox') s.placeItems = 'center';
    }
    const text = a.Text ?? a.Content ?? a.Header ?? n.x;
    if ((text !== undefined && TEXT.has(n.t)) || n.x)
      el.append(named(String(text).replace(/^[?#]/, '')));
    if (n.t === 'Button' || n.t === 'ToggleButton') {
      s.cursor = 'default';
      if (!a.Background) s.background = '#e6e6e6';
      if (!a.Padding) s.padding = '4px 10px';
    }
    // ISTA's own button class, drawn as its content buttons are
    if (n.t === 'IstaButton') {
      s.cursor = 'pointer';
      s.background = '#ccc';
      s.minWidth = '141px';
      s.height = '45px';
      s.display = 'grid';
      s.placeItems = 'center';
      s.textAlign = 'center';
      s.margin = s.margin || '0 0 0 1px';
    }
    for (const k of kids) {
      const c = node(
        k,
        gridded
          ? 'Grid'
          : n.t === 'StackPanel'
            ? a.Orientation === 'Horizontal'
              ? 'StackPanelH'
              : 'StackPanel'
            : n.t
      );
      if (!c) continue;
      el.append(c);
      // a canvas places each child at its own left and top
      // the row of buttons under a document: each in the column its markup gives, from the right
      if (n.t === 'FooterButtonBar')
        c.style.order = (k.a || {})['Grid.Column'] || 0;
      if (layered) {
        c.style.position = 'absolute';
        c.style.inset = '0';
        c.style.width = '100%';
        c.style.height = '100%';
      }
      if (n.t === 'Canvas') {
        c.style.position = 'absolute';
        c.style.left = `${num((k.a || {})['Canvas.Left']) ?? 0}px`;
        c.style.top = `${num((k.a || {})['Canvas.Top']) ?? 0}px`;
      }
    }
    if (n.t === 'Canvas') {
      s.display = 'block';
      s.position = 'relative';
    }
    if (n.t === 'FooterButtonBar') {
      s.display = 'flex';
      s.justifyContent = 'flex-end';
    }
  }
  // a document's blocks follow one another at their full height
  if (FLOW.has(n.t)) {
    s.display = 'block';
    s.minHeight = '';
  }
  if (REPORT_VIEWS[n.t]) reportDownload(el, REPORT_VIEWS[n.t]);
  return el;
}

/** The report views that get BMWeb's download button, and the ISTA button it is copied from. */
const REPORT_VIEWS = {
  OperationReportView: 'btnSearchInfo2',
  InteractionOperationReportView: 'btnHistoryCommit',
};

/**
 * Adds BMWeb's own button to an operations report: saves the report as a web page.
 * @param {HTMLElement} view
 * @param {string} copied the ISTA button it is copied from
 */
function reportDownload(view, copied) {
  const beside = view.querySelector(`[data-name=${copied}]`);
  if (!beside) return;
  const button = beside.cloneNode(true);
  delete button.dataset.id;
  button.dataset.name = 'bmwebReportDownload';
  // the first column of the buttons' row that no button is in
  const row = beside.parentElement;
  const taken = new Set(
    [...row.children]
      .filter((c) => c.style.gridRow === beside.style.gridRow)
      .map((c) => parseInt(c.style.gridColumn, 10))
  );
  let free = 1;
  while (taken.has(free)) free++;
  button.style.gridColumn = String(free);
  const widths = row.style.gridTemplateColumns.split(/\s+(?![^(]*\))/);
  if (/fr\b/.test(widths[free - 1] || '')) {
    // a column that takes the spare width: stay a button's width, next to the copied one
    button.style.width = widths[parseInt(beside.style.gridColumn, 10) - 1];
    button.style.justifySelf =
      free > parseInt(beside.style.gridColumn, 10) ? 'start' : 'end';
  }
  const label = button.querySelector('[data-name=buttonText]');
  if (label) label.textContent = 'Download report';
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    const shown = view.querySelector('iframe[data-browser]');
    if (!shown || !shown.istaHtml) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(
      new Blob([shown.istaHtml], { type: 'text/html' })
    );
    link.download = `operations-report-${new Date().toISOString().slice(0, 10)}.html`;
    link.click();
    URL.revokeObjectURL(link.href);
  });
  beside.after(button);
}

/**
 * Put around a document so that what it asks of ISTA reaches this page:
 * its links are "javascript:" calls to two functions, which a frame kept
 * apart from this page does not run by itself. A click on such a link is
 * caught and the call made here; the two functions send it on.
 */
const SCRIPT_OBJECT =
  `<script>window.istaCall = (name, args) => parent.postMessage({ ista: String(name), args: args.map(String) }, '*');</` +
  `script>`;
const SCRIPT_AFTER =
  `<script>
  window.rg_showLink = (id, isNews) => window.istaCall('RG_Show', [id, isNews]);
  window.rg_showPicture = (id) => window.istaCall('RG_ShowPicture', [id]);
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    const m = a && /^javascript:\\s*(rg_showLink|rg_showPicture)\\((.*)\\)/.exec(a.getAttribute('href'));
    if (!m) return;
    e.preventDefault();
    const args = m[2].split(',').map((x) => x.trim().replace(/^['"]|['"]$/g, ''));
    window[m[1]](...args);
  }, true);
  // ISTA scrolls a document with its own scroll bars: this page's are hidden, and its size and place are told to them
  const hide = document.createElement('style');
  hide.textContent = 'html, body { scrollbar-width: none } ::-webkit-scrollbar { display: none }';
  document.documentElement.append(hide);
  const tell = () => parent.postMessage({ istaScroll: { top: scrollY, left: scrollX, height: document.documentElement.scrollHeight, width: document.documentElement.scrollWidth, viewH: innerHeight, viewW: innerWidth } }, '*');
  addEventListener('scroll', tell);
  addEventListener('resize', tell);
  addEventListener('load', tell);
  new ResizeObserver(tell).observe(document.documentElement);
  addEventListener('message', (e) => { if (e.data && e.data.istaScrollTo) scrollTo(e.data.istaScrollTo.x, e.data.istaScrollTo.y); });
</` + `script>`;

// a document's script called ISTA's script object: ISTA gets the call
addEventListener('message', (e) => {
  if (!e.data || typeof e.data.ista !== 'string') return;
  const from = [...document.querySelectorAll('iframe[data-browser]')].find(
    (f) => f.contentWindow === e.source
  );
  if (from)
    send({
      k: 'script',
      id: Number(from.dataset.browser),
      text: JSON.stringify({ name: e.data.ista, args: e.data.args || [] }),
    });
});

// a document told its size and place: ISTA's scroll bars beside it follow
addEventListener('message', (e) => {
  const at = e.data && e.data.istaScroll;
  if (!at) return;
  const frame = [...document.querySelectorAll('iframe[data-browser]')].find(
    (f) => f.contentWindow === e.source
  );
  if (frame) scrollBars(frame, at);
});

/** How far ISTA's arrow buttons and the bar beside the thumb move a document, as shares of what shows. */
const SCROLL_LINE = 0.25,
  SCROLL_PAGE = 0.5;

/**
 * ISTA's two scroll bars beside a document, as its document view keeps
 * them: shown only when the document is larger than what shows, the thumb
 * as long as the share that shows, and moving the document when used.
 */
function scrollBars(frame, at) {
  const host = frame.closest('[data-t=WpfWebBrowser]');
  if (!host) return;
  frame.istaScroll = at;
  const go = (x, y) =>
    frame.contentWindow.postMessage({ istaScrollTo: { x, y } }, '*');
  for (const [name, total, view, pos, vertical] of [
    ['ScrollBarVertical', at.height, at.viewH, at.top, true],
    ['ScrollBarHorizontal', at.width, at.viewW, at.left, false],
  ]) {
    const bar = host.querySelector(`[data-name=${name}]`);
    if (!bar) continue;
    const over = total > view + 1;
    if (over) delete bar.dataset.unneeded;
    else bar.dataset.unneeded = '1';
    const track = bar.querySelector('[data-t=Track]');
    if (!over || !track || track.children.length < 3) continue;
    const [before, thumb, after] = track.children;
    track.style.display = 'flex';
    track.style.flexDirection = vertical ? 'column' : 'row';
    track.style.height = track.style.width = '100%';
    before.style.flex = `${pos} 1 0`;
    thumb.style.flex = `0 0 ${(view / total) * 100}%`;
    after.style.flex = `${Math.max(0, total - view - pos)} 1 0`;
    if (bar.dataset.wired) continue;
    bar.dataset.wired = '1';
    // moves by a share of what shows, from where the document is now
    const by = (share) => {
      const now = frame.istaScroll;
      const step = share * (vertical ? now.viewH : now.viewW);
      if (vertical) go(now.left, now.top + step);
      else go(now.left + step, now.top);
    };
    const buttons = [...bar.querySelectorAll('[data-t=RepeatButton]')].filter(
      (b) => !track.contains(b)
    );
    const press = (el, fn) =>
      el &&
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
    press(buttons[0], () => by(-SCROLL_LINE));
    press(buttons[buttons.length - 1], () => by(SCROLL_LINE));
    press(before, () => by(-SCROLL_PAGE));
    press(after, () => by(SCROLL_PAGE));
    // the thumb dragged: the document follows in proportion
    thumb.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const start = vertical ? e.clientY : e.clientX;
      const from = frame.istaScroll;
      const length = vertical ? track.clientHeight : track.clientWidth;
      const move = (m) => {
        const now = frame.istaScroll;
        const whole = vertical ? now.height : now.width;
        const delta =
          (((vertical ? m.clientY : m.clientX) - start) /
            (length * screenScale)) *
          whole;
        if (vertical) go(now.left, from.top + delta);
        else go(from.left + delta, now.top);
      };
      const up = () => {
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', up);
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
    });
    thumb.addEventListener('click', (e) => e.stopPropagation());
  }
}

// for tests: sends ISTA an event as the page itself would
document.addEventListener('ista-send', (e) => send(e.detail));

/** A table: a header row, then a row per item; the selected row in the brand colour. */
function table(el, n) {
  const brand = colour(n.grid.brand) || BRAND.colour;
  BRAND.colour = brand;
  el.style.overflow = 'auto';
  el.style.background = '#fff';
  const t = document.createElement('table');
  t.style.cssText =
    'border-collapse:collapse;width:100%;font:14px Arial,sans-serif';
  // a list whose columns have no titles has no header row
  const head = n.grid.cols.some((c) => String(c.h).trim())
    ? t.insertRow()
    : document.createElement('tr');
  for (const c of n.grid.cols) {
    const th = document.createElement('th');
    th.textContent = named(String(c.h).replace(/^[?#]/, ''));
    th.style.cssText = `text-align:left;padding:0 10px;height:36px;background:#666;color:#fff;font-weight:normal;white-space:nowrap${c.w === '*' ? ';width:100%' : parseFloat(c.w) ? `;min-width:${parseFloat(c.w)}px` : ''}`;
    head.append(th);
  }
  // the version list names BMWeb first
  const listed =
    (n.a || {}).Name === 'lvContentVersion'
      ? [{ c: ['BMWeb', 'Workshop', bmwebVersion, '', ''] }, ...n.grid.rows]
      : n.grid.rows;
  listed.forEach((r, at) => {
    const tr = t.insertRow();
    if (r.i !== undefined) tr.dataset.id = r.i;
    tr.style.cssText = `cursor:pointer;height:35px;border-top:1px solid #ccc;background:${r.s ? brand : at % 2 ? '#f4f4f4' : '#fff'};color:${r.s ? '#fff' : '#000'}`;
    r.c.forEach((text, col) => {
      const td = tr.insertCell();
      td.style.padding = '0 10px';
      // a checkbox column: ISTA's checkbox, clicked on its own
      if ((n.grid.cols[col] || {}).k === 'check') {
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = text === 'True';
        box.dataset.toggle = col;
        box.style.cssText = 'width:18px;height:18px;cursor:pointer';
        td.append(box);
      } else if ((n.grid.cols[col] || {}).k === 'dot') {
        // a status dot in its colour, framed as ISTA draws it
        const frame = document.createElement('span');
        frame.style.cssText =
          'display:inline-grid;place-items:center;width:16px;height:16px;box-sizing:border-box;border:1px solid #000;background:#fff';
        const dot = document.createElement('span');
        dot.style.cssText = `width:10px;height:10px;box-sizing:border-box;border-radius:50%;border:1px solid #666;background:${colour(text) || 'transparent'}`;
        frame.append(dot);
        td.append(frame);
      } else td.textContent = text;
    });
  });
  el.append(t);
  return el;
}

/** A plain list: its column headers, then a row per item; the selected one in the brand colour. */
function listView(el, n) {
  el.style.background = '#fff';
  el.style.overflow = 'auto';
  const view = (n['ListView.View'] || [])[0];
  const heads = [];
  const find = (x) => {
    if (!x || typeof x === 'string') return;
    if (x.t === 'GridViewColumnHeader') heads.push((x.a || {}).Content || '');
    for (const k of Object.keys(x)) if (Array.isArray(x[k])) x[k].forEach(find);
  };
  find(view);
  if (heads.length) {
    const head = document.createElement('div');
    head.style.cssText =
      'display:flex;height:36px;align-items:center;background:#666;color:#fff;padding:0 10px';
    for (const text of heads) {
      const h = document.createElement('div');
      h.style.flex = '1 1 0';
      h.textContent = named(String(text).replace(/^[?#]/, ''));
      head.append(h);
    }
    el.append(head);
  }
  for (const k of n.c || []) {
    if (typeof k === 'string') continue;
    const a = k.a || {};
    if (a.Visibility === 'Collapsed' || a.Visibility === 'Hidden') continue;
    const row = document.createElement('div');
    const on = a.IsSelected === 'True';
    row.style.cssText = `min-height:35px;display:flex;align-items:center;padding:0 10px;border-top:1px solid #ccc;cursor:pointer;background:${on ? BRAND.colour : '#fff'};color:${on ? '#fff' : '#000'}`;
    if (k.k) row.dataset.id = k.i;
    row.textContent = named(String(a.Content ?? '').replace(/^[?#]/, ''));
    el.append(row);
  }
  return el;
}

/** The colour ISTA's current skin marks selected things with, as last seen in a drawing. */
const BRAND = { colour: '#669999' };

/** A tree item: a row with its open/closed mark, then its children indented under it. */
function treeItem(n, depth) {
  const a = n.a || {};
  const box = document.createElement('div');
  const row = document.createElement('div');
  row.dataset.id = n.i;
  row.dataset.tree = a.TreeItem;
  row.style.cssText = `display:flex;align-items:center;min-height:35px;border-top:1px solid #ccc;cursor:pointer;padding-left:${depth * 22}px;background:${a.TreeSelected ? colour(a.TreeSelected) : depth % 2 ? '#f4f4f4' : '#fff'}`;
  const open = a.TreeItem === 'open',
    kids = n.kids || [];
  const mark = document.createElement('div');
  mark.style.cssText = `flex:0 0 35px;text-align:center;color:${a.TreeSelected ? '#fff' : '#000'}`;
  mark.textContent =
    a.TreeItem === 'leaf'
      ? ''
      : open
        ? kids.length
          ? '\u25BE'
          : ''
        : '\u25B8';
  const label = node(n, 'TreeRow');
  if (label) {
    label.style.flex = '1 1 auto';
    label.style.padding = '0 10px 0 0';
    label.style.margin = '0';
    row.append(mark, label);
  }
  box.append(row);
  for (const k of kids) box.append(treeItem(k, depth + 1));
  return box;
}

/** The car cable this page holds. */
const cable = {
  connected: false,
  label: '',
  note: 'Starting…',
  picking: false,
};

/** What the cable button says: the connected cable, or why there is none. */
const cableText = () =>
  cable.connected ? cable.label || 'Cable connected' : cable.note || 'No cable';

/** The cable lamp's colours: connected, and not. */
const LAMP_ON = '#2e9e4f';
const LAMP_OFF = '#c0392b';

/** Shows the cable's state on a drawn cable button: the lamp, and the words on hover. */
function cableShow(el) {
  el.title = cable.connected
    ? `Cable: ${cable.label}. Click to choose another.`
    : `${cableText()}. Click to choose a cable.`;
  el.querySelector('[data-cable-lamp]').setAttribute(
    'fill',
    cable.connected ? LAMP_ON : LAMP_OFF
  );
}

/** The button that picks the car cable and shows whether one is connected, beside ISTA's close button. */
function cableButton() {
  const el = document.createElement('div');
  el.dataset.cable = '1';
  el.style.cssText =
    'grid-row:1;grid-column:10 / span 6;justify-self:end;align-self:center;display:flex;align-items:center;gap:8px;cursor:pointer;margin-right:8px;font:12px Arial,sans-serif;color:#666';
  // drawn like ISTA's own icon buttons: same size, frame and two greys
  el.innerHTML =
    '<svg viewBox="0 0 33 32" width="33" height="32" shape-rendering="crispEdges" style="flex:none;display:block">' +
    '<rect x=".5" y=".5" width="32" height="31" fill="#ccc" stroke="#666"/>' +
    '<path fill="#666" d="M11 5h3v6h-3zM19 5h3v6h-3zM8 11h17v3h-17zM15 22h3v5h-3z"/>' +
    '<path fill="#666" shape-rendering="geometricPrecision" d="M8 14h17a8.5 8.5 0 0 1-17 0z"/>' +
    '<circle data-cable-lamp shape-rendering="geometricPrecision" cx="25.5" cy="24.5" r="4" stroke="#ccc" stroke-width="1.5"/></svg>';
  cableShow(el);
  // the same drawn size as the close button next to it
  requestAnimationFrame(() => {
    const twin = document.querySelector('#screen img[src*="close_small_"]'),
      svg = el.querySelector('svg');
    if (twin && twin.clientWidth) {
      svg.setAttribute('width', twin.clientWidth);
      svg.setAttribute('height', twin.clientHeight);
    }
  });
  return el;
}

/**
 * Opens the car cable: the gateway set in BMWeb, else a serial port the user
 * picks. Needs a click.
 */
async function cablePick() {
  if (!car || cable.picking) return;
  const bus = car.webBus;
  cable.picking = true;
  try {
    if (!car.gatewaySetting()) {
      if (!('serial' in navigator))
        throw new Error('This browser has no Web Serial');
      try {
        await navigator.serial.requestPort();
      } catch {
        cable.picking = false;
        return;
      }
    }
    if (bus.connected) await bus.disconnect();
    cable.note = 'Connecting…';
    cableRead();
    await bus.reconnect();
    cable.note = bus.connected ? '' : 'The cable could not be opened';
  } catch (e) {
    cable.note = String((e && e.message) || e);
  }
  cable.picking = false;
  cableRead();
}

const cableRefresh = () =>
  document.querySelectorAll('[data-cable]').forEach(cableShow);

/** A drawn shape takes the place worked out for its element: its grid cell, alignment and layer. */
function placed(svg, s) {
  for (const k of [
    'gridRow',
    'gridColumn',
    'justifySelf',
    'alignSelf',
    'zIndex',
    'margin',
  ])
    if (s[k]) svg.style[k] = s[k];
  if (s.zIndex) svg.style.position = 'relative';
  return svg;
}

/** Keeps an element's hover text, drawn when the pointer is over it. */
function hover(el, n) {
  const key = Object.keys(n).find((k) => k.endsWith('.ToolTip'));
  const plain = (n.a || {}).ToolTip;
  if (!key && !plain) return;
  el.dataset.tip = '1';
  el.tip = () => {
    const box = document.createElement('div');
    if (plain) box.append(named(String(plain).replace(/^[?#]/, '')));
    for (const k of key ? n[key] : []) {
      const a = k.a || {};
      if (
        a.Visibility === 'Collapsed' ||
        a.Visibility === 'Hidden' ||
        a['ToolTipService.IsEnabled'] === 'False'
      )
        continue;
      if (k.t !== 'ToolTip') {
        const c = node(k, null);
        if (c) box.append(c);
        continue;
      }
      if (a.Content) box.append(String(a.Content));
      for (const inner of k.c || []) {
        const c = node(inner, null);
        if (c) box.append(c);
      }
    }
    return box.textContent.trim() || box.querySelector('img') ? box : null;
  };
}

const tipBox = document.createElement('div');
tipBox.style.cssText =
  'position:fixed;display:none;z-index:20;max-width:420px;padding:6px 9px;background:#ffffe1;border:1px solid #666;color:#000;font:13px Arial,sans-serif;pointer-events:none;box-shadow:2px 2px 4px rgba(0,0,0,.3)';
document.body.append(tipBox);
document.addEventListener('mouseover', (e) => {
  const at = e.target.closest ? e.target.closest('[data-tip]') : null;
  const box = at && at.tip();
  if (!box) {
    tipBox.style.display = 'none';
    return;
  }
  tipBox.replaceChildren(box);
  tipBox.style.display = 'block';
  const r = at.getBoundingClientRect();
  tipBox.style.left = `${Math.max(4, Math.min(r.left, innerWidth - tipBox.offsetWidth - 4))}px`;
  tipBox.style.top = `${r.bottom + 6 + tipBox.offsetHeight > innerHeight ? r.top - tipBox.offsetHeight - 6 : r.bottom + 6}px`;
});

/** A tab control: a row of headers, then the selected tab's content. */
const LEFT_OUT_TABS = ['admDealer', 'admProblem'];
function tabs(el, n, kids) {
  const items = kids.filter((k) => typeof k !== 'string');
  // fed from data: its one child is the selected item's content
  if (items.length && !items.some((k) => /TabItem$/.test(k.t))) {
    el.style.display = 'grid';
    for (const k of items) {
      const c = node(k, 'Tab');
      if (c) el.append(c);
    }
    return;
  }
  // BMWeb leaves out the Administration tabs for dealer data and initial operation settings
  const shown = items.filter(
    (k) =>
      (k.a || {}).Visibility !== 'Collapsed' &&
      (k.a || {}).Visibility !== 'Hidden' &&
      !LEFT_OUT_TABS.includes((k.a || {}).Name) &&
      !TABS_NOT_SHOWN.has((k.a || {}).TabName)
  );
  const picked = items[n.sel] || shown[0];
  el.style.display = 'flex';
  el.style.flexDirection = 'column';
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;flex:0 0 auto';
  row.dataset.tabRow = '1';
  for (const k of shown) {
    const a = k.a || {};
    const label = a.Header ?? a.HeaderPar;
    if (!label || a.Width === '0') continue;
    if (k.h) {
      // the tab's own template draws its header
      const own = node(k.h, 'TabHeader');
      if (own) {
        own.dataset.tab = a.TabName || '';
        own.dataset.id = k.i;
        own.style.cursor = 'pointer';
        if (a.Width && !own.style.width)
          own.style.minWidth = `${parseFloat(a.Width)}px`;
        if (a.Margin) own.style.margin = sides(a.Margin);
        row.append(own);
        continue;
      }
    }
    const h = document.createElement('div');
    h.dataset.tab = a.TabName || '';
    h.dataset.id = k.i;
    h.style.cursor = 'pointer';
    h.textContent = String(label).replace(/^[?#]/, '');
    h.style.cssText = `padding:6px 14px;white-space:nowrap;${k === picked ? 'background:#fff;font-weight:bold' : 'background:#ccc'}${a.IsEnabled === 'False' ? ';color:#888' : ''}`;
    if (a.Width) h.style.minWidth = `${parseFloat(a.Width)}px`;
    row.append(h);
  }
  // the bar behind the headers: what their cut corners show, else light grey;
  // black headers stand on a black bar, with the gaps between them left light
  const corner = row.querySelector('svg :not([fill="none"])');
  row.style.background = corner ? corner.getAttribute('fill') : '#e6e6e6';
  const headers = [...row.children];
  const black = headers.some((h) => h.style.backgroundColor === BLACK);
  // headers stand on one grid: those with their own spacing get none added,
  // and one that ISTA draws wider (the picked one) is drawn as the others are
  const px = (v) => parseFloat(v) || 0;
  if (headers.length && !headers.some((h) => px(h.style.marginRight) > 0)) {
    row.style.gap = TAB_GAP;
    const usual = headers.reduce((a, b) =>
      px(b.style.width) < px(a.style.width) ? b : a
    );
    for (const h of headers)
      if (px(h.style.width) > px(usual.style.width))
        for (const side of ['marginLeft', 'paddingLeft', 'width'])
          h.style[side] = usual.style[side];
  }
  if (black) {
    const rest = document.createElement('div');
    rest.style.cssText = `flex:1 1 auto;background:${BLACK}`;
    row.append(rest);
  }
  if (row.children.length) el.append(row);
  if (!picked) return;
  const body = document.createElement('div');
  body.style.cssText = 'flex:1 1 auto;min-height:0;display:grid';
  for (const k of picked.c || []) {
    const c = node(k, 'Tab');
    if (c) body.append(c);
  }
  el.append(body);
  // the top bar starts where the row of tabs under it does
  const under = body.querySelector('[data-tab-row]');
  if (black && under)
    row.style.paddingLeft = under.parentElement.style.marginLeft;
}

/** A dock panel: each child takes a side of what is left, the last one the rest. */
function dock(el, kids, fill) {
  let box = el;
  const drawn = kids.map((k) => [
    k,
    typeof k === 'string'
      ? null
      : (k.a || {})['DockPanel.Dock'] || (k.a || {}).Dock || 'Left',
  ]);
  drawn.forEach(([k, side], i) => {
    const c = node(k, 'DockPanel');
    if (!c) return;
    const last = fill && i === drawn.length - 1;
    box.style.display = 'flex';
    // the last child has the rest, placed in it by its own alignment
    if (last) {
      box.style.display = 'grid';
      // what does not fit the rest is cut off, as a tab's corner piece is at the tab's edge
      if (box !== el) box.style.overflow = 'hidden';
      box.append(c);
      return;
    }
    const column = side === 'Top' || side === 'Bottom';
    box.style.flexDirection = column ? 'column' : 'row';
    const rest = document.createElement('div');
    rest.style.cssText = 'flex:1 1 auto;min-width:0;min-height:0;display:flex';
    // wrapping text beside others takes the width left, as WPF measures it
    c.style.flex =
      !column && (k.a || {}).TextWrapping === 'Wrap' ? '0 1 auto' : '0 0 auto';
    if (side === 'Top' || side === 'Left') box.append(c, rest);
    else box.append(rest, c);
    box = rest;
  });
}

/** Draws every window ISTA shows, replacing what was drawn. */
// ISTA runs in a worker; what the user does goes to it through shared memory
// before the page is under the service worker there is no shared memory;
// it then loads once more (sharedMemory) and this buffer is never used
const queue = new (globalThis.SharedArrayBuffer || ArrayBuffer)(1 << 20);
const q32 = new Int32Array(queue),
  q8 = new Uint8Array(queue);
const pending = [];
let seq = 0;
const waitingFor = new Set();

/** Hands waiting events over once the worker has taken the last lot. */
function flush() {
  if (!pending.length || Atomics.load(q32, 1)) return;
  const bytes = new TextEncoder().encode(JSON.stringify(pending.splice(0)));
  q8.set(bytes, 8);
  Atomics.store(q32, 1, bytes.length);
  Atomics.add(q32, 0, 1);
  Atomics.notify(q32, 0);
}
setInterval(flush, 20);

/** Sends something the user did to ISTA; the "Working…" note shows until ISTA has dealt with it. */
function send(event) {
  event.seq = ++seq;
  waitingFor.add(event.seq);
  pending.push(event);
  flush();
  working();
}

/** How long ISTA must be busy before the wait window shows, and how often it is brought up to date. */
const BUSY_AFTER_MS = 250,
  BUSY_EVERY_MS = 250;
/** The loading bar's estimate: parts at which it is about two thirds full, and the most it shows before the screen is drawn. */
const BUSY_PARTS = 25,
  BUSY_FULL = 0.95;
/** What ISTA is busy with: since when, the car job running, and the database parts fetched meanwhile. */
const busy = {
  since: 0,
  job: '',
  // how far the job has got, 0 to 1, when it can tell
  share: null,
  parts: 0,
  box: null,
  shown: 0,
  ticker: 0,
  // ISTA's own progress window, as the program drew it at start
  tree: null,
};

/** Shows or hides the wait window as ISTA starts or stops working on what the user did. */
function working() {
  // during start-up the loading screen says what is happening
  if (waitingFor.size && !busy.since && started) {
    busy.since = performance.now();
    busy.parts = 0;
    busy.shown = setTimeout(busyShow, BUSY_AFTER_MS);
  } else if (!waitingFor.size && busy.since) busyHide();
}

/** A window drawn like ISTA's own: grey title bar, white body, the brand colour on the bar. */
function busyShow() {
  if (busy.box || !busy.since) return;
  if (busy.tree) {
    // ISTA's own window, over everything, not in the way of the mouse
    busy.box = document.createElement('div');
    busy.box.dataset.busy = '1';
    busy.box.style.cssText =
      'position:fixed;inset:0;z-index:60;pointer-events:none';
    document.body.append(busy.box);
    busyUpdate();
    busy.ticker = setInterval(busyUpdate, BUSY_EVERY_MS);
    return;
  }
  const box = document.createElement('div');
  box.dataset.busy = '1';
  box.style.cssText =
    'position:fixed;left:50%;top:45%;transform:translate(-50%,-50%);width:380px;background:#fff;border:1px solid #999;box-shadow:0 6px 24px rgba(0,0,0,.35);font:14px Arial,sans-serif;color:#000;z-index:60;pointer-events:none';
  box.innerHTML =
    '<div style="padding:6px 12px;background:#d9d9d9;border-bottom:1px solid #bbb">Please wait</div>' +
    '<div style="padding:16px 14px 18px"><div data-busy-what style="margin-bottom:4px"></div>' +
    '<div data-busy-detail style="font-size:12px;color:#555;min-height:15px;margin-bottom:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></div>' +
    '<div data-busy-bar></div>' +
    '<div data-busy-warm style="display:none;margin-top:12px;font-size:12px;color:#555"><div data-busy-warm-text style="margin-bottom:4px"></div><div data-busy-warm-bar></div></div></div>';
  document.body.append(box);
  busy.box = box;
  busyUpdate();
  busy.ticker = setInterval(busyUpdate, BUSY_EVERY_MS);
}

/** A bar in ISTA's colours: filled to a share, or moving when the end is not known. */
function busyBar(host, share) {
  const known = share !== null;
  if (host.dataset.known === String(known)) {
    if (known) host.firstChild.style.width = `${Math.round(share * 100)}%`;
    return;
  }
  host.dataset.known = String(known);
  host.replaceChildren();
  host.style.cssText =
    'position:relative;height:14px;border:1px solid #999;background:#e6e6e6;overflow:hidden';
  const fill = document.createElement('div');
  fill.style.cssText = known
    ? `height:100%;width:${Math.round(share * 100)}%;background:#669999;transition:width .2s`
    : `position:absolute;top:0;bottom:0;width:35%;background:linear-gradient(90deg,transparent,#669999 30%,#669999 70%,transparent);animation:ista-sweep ${SWEEP_MS}ms linear infinite`;
  host.append(fill);
}

/** How much larger a wiring diagram shows when clicked than when fitted to its pane. */
const DIAGRAM_ZOOM = 3;

/** How often the download window checks the gateway's progress. */
const DOWNLOAD_EVERY_MS = 500;

/** Shows how far the gateway is with downloading programming data, while it downloads. */
function downloadShow() {
  const bus = car && car.webBus;
  const d = bus && bus.connected && bus.port && bus.port.download;
  let box = document.querySelector('[data-download]');
  if (!d || !d.total) {
    box?.remove();
    return;
  }
  if (!box) {
    box = document.createElement('div');
    box.dataset.download = '1';
    box.style.cssText =
      'position:fixed;left:50%;bottom:72px;transform:translateX(-50%);width:420px;background:#fff;border:1px solid #999;box-shadow:0 6px 24px rgba(0,0,0,.35);font:14px Arial,sans-serif;color:#000;z-index:65;pointer-events:none';
    box.innerHTML =
      '<div style="padding:6px 12px;background:#d9d9d9;border-bottom:1px solid #bbb">Downloading programming data</div>' +
      '<div style="padding:14px 14px 16px"><div data-download-said style="margin-bottom:8px"></div><div data-download-bar></div></div>';
    document.body.append(box);
  }
  const mb = (n) => Math.round(n / 1048576);
  const share = Math.min(1, d.done / d.total);
  box.querySelector('[data-download-said]').textContent =
    `${mb(Math.min(d.done, d.total))} of ${mb(d.total)} MB (${Math.round(share * 100)}%)`;
  busyBar(box.querySelector('[data-download-bar]'), share);
}

/** Says what ISTA is waiting for: the car, the server, or its own work. */
function busyUpdate() {
  const box = busy.box;
  if (!box) return;
  if (busy.tree) {
    busyIsta(box);
    return;
  }
  // how many parts a screen needs is known only once it is drawn: the bar fills fast, then slower, and stops short of the end
  const share = busy.parts
    ? BUSY_FULL * (1 - Math.exp(-busy.parts / BUSY_PARTS))
    : null;
  const [what, detail] = busy.job
    ? ['Communicating with the vehicle', busy.job]
    : share !== null
      ? ['Loading data from the server', `${Math.floor(share * 100)}%`]
      : ['Processing', ''];
  box.querySelector('[data-busy-what]').textContent = what;
  box.querySelector('[data-busy-detail]').textContent = detail;
  busyBar(box.querySelector('[data-busy-bar]'), busy.job ? busy.share : share);
  // the data for the common screens, still coming in: its share is known
  const warm = box.querySelector('[data-busy-warm]');
  const coming =
    warmProgress.total > 0 && warmProgress.loaded < warmProgress.total;
  warm.style.display = coming ? '' : 'none';
  if (coming) {
    const share = warmProgress.loaded / warmProgress.total;
    box.querySelector('[data-busy-warm-text]').textContent =
      `Preparing data for faster screens: ${Math.floor(share * 100)}%`;
    busyBar(box.querySelector('[data-busy-warm-bar]'), share);
  }
}

/**
 * Draws ISTA's progress window with what ISTA's own code would change in it:
 * the task line, and the bar's value (0 to 100), or the bar moving when the
 * end is not known.
 */
function busyIsta(box) {
  const share = busy.job
    ? busy.share
    : busy.parts
      ? BUSY_FULL * (1 - Math.exp(-busy.parts / BUSY_PARTS))
      : null;
  const tree = structuredClone(busy.tree);
  const set = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.a && n.a.Name === 'tasksDescription' && (busy.job || share !== null))
      n.a.Content = busy.job
        ? `Communicating with the vehicle: ${busy.job}`
        : `Loading data from the server: ${Math.floor(share * 100)}%`;
    if (n.a && n.a.Name === 'progressBar') {
      n.a.IsIndeterminate = share === null ? 'True' : 'False';
      n.a.Minimum = '0';
      n.a.Maximum = '100';
      n.a.Value = share === null ? '0' : String(share * 100);
    }
    for (const v of Object.values(n)) if (Array.isArray(v)) v.forEach(set);
  };
  set(tree);
  box.replaceChildren(windowFrame(tree, 50));
}

function busyHide() {
  clearTimeout(busy.shown);
  clearInterval(busy.ticker);
  if (busy.box) busy.box.remove();
  busy.box = null;
  busy.since = 0;
  busy.job = '';
}

/**
 * The loading screen, drawn like the note BMWeb's other programs show while
 * they load: a small window with the program's name, a bar and a percentage.
 * "?look=" on the page's address picks its look (classic, modern or dark).
 * It goes when ISTA shows its first window.
 */
const loading = (() => {
  const look = new URLSearchParams(location.search).get('look') || 'modern';
  const LOOKS = {
    classic: {
      note: 'width:286px;padding:1px;background:#d4d0c8;border:1px solid;border-color:#d4d0c8 #404040 #404040 #d4d0c8;box-shadow:inset 1px 1px 0 #fff,inset -1px -1px 0 #808080;font:11px Tahoma,Verdana,sans-serif;color:#000',
      title:
        'margin:2px;padding:2px 3px 3px;background:linear-gradient(to right,#0a246a,#a6caf0);color:#fff;font-weight:bold',
      track:
        'height:16px;background:#fff;border:1px solid;border-color:#808080 #fff #fff #808080;padding:1px',
      bar: 'height:100%;width:0;background:repeating-linear-gradient(to right,#0a246a 0 8px,transparent 8px 10px)',
    },
    modern: {
      note: 'width:286px;background:#f3f3f3;border:1px solid #bcbcbc;border-radius:8px;box-shadow:0 8px 28px rgba(0,0,0,.45);font:12px "Segoe UI",system-ui,sans-serif;color:#1a1a1a',
      title: 'padding:7px 10px;color:#1a1a1a',
      track: 'height:6px;background:#d9d9d9;border-radius:3px;overflow:hidden',
      bar: 'height:100%;width:0;background:#0067c0;border-radius:3px',
    },
    dark: {
      note: 'width:286px;background:#202020;border:1px solid #454545;border-radius:8px;box-shadow:0 8px 28px rgba(0,0,0,.45);font:12px "Segoe UI",system-ui,sans-serif;color:#f0f0f0',
      title: 'padding:7px 10px;color:#f0f0f0',
      track: 'height:6px;background:#3d3d3d;border-radius:3px;overflow:hidden',
      bar: 'height:100%;width:0;background:#0067c0;border-radius:3px',
    },
  };
  const L = LOOKS[look] || LOOKS.modern;
  const box = document.createElement('div');
  box.style.cssText =
    'position:fixed;inset:0;z-index:50;display:grid;place-items:center;background:radial-gradient(circle at 50% 40%,#1a212b,#090c10 70%)';
  box.innerHTML =
    `<div role="status" style='${L.note}'><div style='${L.title}'>BMWeb Workshop</div>` +
    `<div style="padding:20px 14px 18px"><div style='${L.track}'><div data-bar style='${L.bar}'></div></div>` +
    '<div data-note style="margin-top:10px;text-align:center;font-size:12px">0%</div></div></div>';
  document.body.append(box);
  const bar = box.querySelector('[data-bar]'),
    note = box.querySelector('[data-note]');
  // each stage fills the bar up to its share; within a stage it creeps towards the next one
  let shown = 0,
    floor = 0,
    ceiling = 35,
    gone = false;
  const timer = setInterval(() => {
    shown = Math.max(shown, floor) + (ceiling - Math.max(shown, floor)) * 0.02;
    bar.style.width = `${shown.toFixed(1)}%`;
    note.textContent = `${Math.floor(shown)}%`;
  }, 100);
  const stage = (from, to) => {
    if (from < floor) return;
    floor = from;
    ceiling = to;
  };
  return {
    /** Part of the program has arrived. */
    arrived(loaded, total) {
      if (total > 0 && floor < 35)
        floor = Math.max(floor, (35 * loaded) / total);
    },
    /** Part of the start-up data has arrived. */
    data(loaded, total) {
      if (total > 0 && floor < 50) {
        floor = Math.max(floor, 35 + (15 * loaded) / total);
        ceiling = Math.max(ceiling, 50);
      }
    },
    /** A line ISTA's start-up printed: some mark the start of a stage. */
    said(line) {
      if (/APP {2}starting/.test(line)) stage(50, 55);
      else if (/DB {3}provider/.test(line)) stage(55, 60);
      else if (/OK {3}APP {2}new App\(\)/.test(line)) stage(60, 97);
      else if (/OK {3}APP {2}App\.OnStartup/.test(line)) stage(97, 100);
    },
    /** Start-up cannot go on: the bar stops and the note says why. */
    fail(why) {
      clearInterval(timer);
      gone = true;
      note.textContent = why;
    },
    /** ISTA shows a window: the loading screen goes. */
    done() {
      if (gone) return;
      gone = true;
      clearInterval(timer);
      box.remove();
    },
  };
})();

/** The log box under the screen shows only under ?log. */
const showLog = new URLSearchParams(location.search).has('log');
globalThis.istaOut = [];
/** Where BMWeb says the databases are: left in the site's storage, so the address bar stays short. */
const DATA_KEY = 'bmweb-workshop-data';
/** The console as the page had it: the threaded program takes console.log for its own log. */
const pageLog = console.log.bind(console);
/** ISTA's warnings about a fault-count result these job files never give: kept out of the console. */
const LOG_NOISE =
  /F_ANZ could not be converted|\(resultName=F_ANZ\) - no matching result|,F_ANZ\) - no valid format/;
const options = new URLSearchParams(location.search);
if (!options.has('data') && localStorage.getItem(DATA_KEY))
  options.set('data', localStorage.getItem(DATA_KEY));
// opened inside BMWeb's site without the data folders (a new browser, a bookmark): BMWeb's own opener sets them and comes back
if (!options.has('data') && /\/workshop\/[^/]*$/.test(location.pathname)) {
  const app = await fetch('../app.html', { method: 'HEAD' })
    .then((r) => r.ok)
    .catch(() => false);
  location.replace(`../${app ? 'app' : 'index'}.html#apps/workshop`);
  await new Promise(() => {});
}

/** Marks one reload made to get the page under BMWeb's service worker. */
const RELOADED = 'bmweb-workshop-reloaded';
/**
 * The page shares memory with its worker, which needs headers BMWeb's
 * service worker adds. Without them the page loads once more under it.
 */
async function sharedMemory() {
  if (crossOriginIsolated) {
    sessionStorage.removeItem(RELOADED);
    return true;
  }
  if (!('serviceWorker' in navigator) || sessionStorage.getItem(RELOADED))
    return false;
  sessionStorage.setItem(RELOADED, '1');
  try {
    const site = await navigator.serviceWorker.register('../sw.js');
    await navigator.serviceWorker.ready;
    // a newer service worker takes over first
    const next = site.installing || site.waiting;
    if (next)
      await new Promise((taken) => {
        next.addEventListener('statechange', () => {
          if (next.state === 'activated') taken();
        });
        setTimeout(taken, 5000);
      });
  } catch {
    return false;
  }
  location.reload();
  return new Promise(() => {});
}

/** The program's pack in a data folder, the browser storage its files are kept in, and the entry naming the pack kept. */
const PROGRAM_PACK = 'program-9.zip',
  PROGRAM_STORE = 'bmweb-workshop-program-v1',
  PROGRAM_MARK = 'program-kept';
const PROGRAM_TYPES = {
  js: 'text/javascript',
  mjs: 'text/javascript',
  json: 'application/json',
  wasm: 'application/wasm',
  png: 'image/png',
  gif: 'image/gif',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  bmp: 'image/bmp',
};

/**
 * Makes sure the program is here: part of this build, kept from an earlier
 * visit, or fetched now as one pack from the first data folder that has it.
 * BMWeb's service worker serves the kept files.
 */
async function programHere(folders) {
  if (!('caches' in globalThis)) return;
  const store = await caches.open(PROGRAM_STORE);
  const mark = await store.match(PROGRAM_MARK);
  if (mark && (await mark.text()) === PROGRAM_PACK) return;
  // another pack's files go
  for (const old of await store.keys()) await store.delete(old);
  const here = await fetch('_framework/dotnet.js', { method: 'HEAD' }).catch(
    () => null
  );
  if (here && here.ok) return;
  let pack = null;
  for (const folder of folders) {
    try {
      const r = await fetch(folder + PROGRAM_PACK);
      if (!r.ok) continue;
      const total = Number(r.headers.get('Content-Length')) || 0,
        parts = [];
      let loaded = 0;
      for (const reader = r.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        loaded += value.length;
        loading.arrived(loaded, total);
      }
      pack = new Uint8Array(await new Blob(parts).arrayBuffer());
      break;
    } catch {
      /* the next folder */
    }
  }
  if (!pack) throw new Error('The Workshop program could not be downloaded.');
  await new Promise((loaded, failed) => {
    const tag = document.createElement('script');
    tag.src = '../vendor/fflate.min.js';
    tag.onload = loaded;
    tag.onerror = () =>
      failed(new Error('The Workshop program could not be unpacked.'));
    document.head.append(tag);
  });
  for (const [name, bytes] of Object.entries(
    globalThis.fflate.unzipSync(pack)
  )) {
    if (name.endsWith('/')) continue;
    const type =
      PROGRAM_TYPES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ||
      'application/octet-stream';
    await store.put(
      new URL(name, location.href).href,
      new Response(bytes, { headers: { 'Content-Type': type } })
    );
  }
  await store.put(PROGRAM_MARK, new Response(PROGRAM_PACK));
}

if (!(await sharedMemory())) {
  loading.fail(
    'This browser does not give the Workshop the shared memory it needs.'
  );
  await new Promise(() => {});
}
try {
  await programHere((options.get('data') || '').split(',').filter(Boolean));
} catch (e) {
  loading.fail(String((e && e.message) || e));
  await new Promise(() => {});
}
/** Whether the program is the threaded one: its runtime brings a script for its threads. */
async function threadedProgram() {
  try {
    return (
      await fetch('_framework/dotnet.native.worker.mjs', { method: 'HEAD' })
    ).ok;
  } catch {
    return false;
  }
}
/** The threaded program runs on this page (on threads of its own), the one-thread program in a worker. */
async function startProgram() {
  if (!(await threadedProgram()))
    return new Worker('main.mjs?' + options, { type: 'module' });
  import('./main.mjs?' + options).catch((e) =>
    loading.fail(String((e && e.message) || e))
  );
  while (!globalThis.istaPageWorker)
    await new Promise((r) => setTimeout(r, 10));
  return globalThis.istaPageWorker();
}
const worker = await startProgram();
worker.onmessage = (e) => {
  const m = e.data;
  if (m.progress) loading.arrived(m.progress.loaded, m.progress.total);
  if (m.seed) loading.data(m.seed.loaded, m.seed.total);
  if (m.pieces) globalThis.istaPieces = m.pieces;
  if (m.profile) globalThis.istaProfile = m.profile;
  if (m.stats) globalThis.istaStats = m.stats;
  if (m.job) carJob(m.job);
  if (m.psdz) psdzCall(m.psdz);
  if (m.fetched) busy.parts++;
  if (m.prefetch) fetchAhead(m.prefetch);
  if (m.traces) globalThis.istaTraces = m.traces;
  if (m.file && filesAsked.has(m.file.path)) {
    filesAsked.get(m.file.path)(m.file.bytes);
    filesAsked.delete(m.file.path);
  }
  if (m.keep) keep(m.keep);
  if (m.log !== undefined && !shareSaid(m.log)) {
    loading.said(m.log);
    globalThis.istaOut.push(m.log);
    // the page's own log box is filled only when it shows (?log)
    if (showLog) document.getElementById('out').textContent += m.log + '\n';
    if (!LOG_NOISE.test(m.log)) pageLog(m.log);
  }
  if (m.show) globalThis.istaShow(m.show);
  if (m.done) {
    waitingFor.delete(m.done);
    working();
  }
  if (m.busyWindow) busy.tree = JSON.parse(m.busyWindow);
  if (m.ready) {
    globalThis.istaReady = true;
    warmDownload();
  }
  // ISTA is waiting for the user: nothing is "working"
  if (m.waiting) {
    waitingFor.clear();
    working();
  }
};
worker.onerror = (e) => console.log('[worker failed] ' + (e.message || e));
/**
 * The warm file: the database pieces the common screens read, in one file.
 * It is brought in whole once ISTA runs, into memory the worker reads, and
 * kept in the browser for the next visit. At most WARM_MAX bytes.
 */
const WARM_BUNDLE = 'warm-1.bin',
  WARM_MAX = 96 << 20,
  WARM_STORE = 'bmweb-program-packs-v1';
const warmShared = globalThis.SharedArrayBuffer
  ? new SharedArrayBuffer(8 + WARM_MAX)
  : null;
let warmStarted = false;
/** How much of the warm file has arrived, for the wait window. */
const warmProgress = { loaded: 0, total: 0 };

/** Brings the warm file into shared memory: the browser's copy, else the first data folder that has it. */
async function warmDownload() {
  if (!warmShared || warmStarted) return;
  warmStarted = true;
  const progress = new Int32Array(warmShared, 0, 1),
    bytes = new Uint8Array(warmShared, 8);
  let store;
  try {
    store = await caches.open(WARM_STORE);
  } catch {
    store = null;
  }
  for (const folder of (options.get('data') || '').split(',').filter(Boolean)) {
    const url = new URL(WARM_BUNDLE, new URL(folder, location.href)).href;
    try {
      const kept = store && (await store.match(url));
      const r = kept || (await fetch(url));
      if (!r.ok) continue;
      if (Number(r.headers.get('Content-Length')) > WARM_MAX) return;
      warmProgress.total = Number(r.headers.get('Content-Length')) || 0;
      const parts = [];
      let at = 0;
      for (const reader = r.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (at + value.length > WARM_MAX) return;
        bytes.set(value, at);
        at += value.length;
        Atomics.store(progress, 0, at);
        warmProgress.loaded = at;
        if (!kept) parts.push(value);
      }
      if (store && !kept) {
        // another version's file goes
        for (const old of await store.keys())
          if (/\/warm-\d+\.bin$/.test(old.url) && old.url !== url)
            await store.delete(old);
        await store.put(url, new Response(new Blob(parts)));
      }
      return;
    } catch {
      /* the next folder */
    }
  }
}

/** The answer to the car job ISTA waits for: a counter, a length, then the JSON text. */
const answer = new SharedArrayBuffer(1 << 23);

/**
 * Database pieces the worker asked for ahead of reading them (main.mjs,
 * prefetch): fetched all at once and written into shared memory, which holds
 * PREFETCH_SLOTS slots of [state, generation, offset, length], then the bytes
 * in a ring of PREFETCH_BYTES.
 */
const PREFETCH_SLOTS = 2048,
  PREFETCH_DATA = PREFETCH_SLOTS * 16,
  PREFETCH_BYTES = 64 << 20,
  PREFETCH_AT_ONCE = 48;
const SLOT_EMPTY = 0,
  SLOT_READY = 2,
  SLOT_FAILED = 3;
const prefetchShared = globalThis.SharedArrayBuffer
  ? new SharedArrayBuffer(PREFETCH_DATA + PREFETCH_BYTES)
  : null;
const prefetchSlots =
  prefetchShared && new Int32Array(prefetchShared, 0, PREFETCH_SLOTS * 4);
let prefetchAt = 0;
/** Slots whose bytes lie in the ring, oldest first: [slot, generation, offset, length]. */
const prefetchLive = [];
const prefetchWaiting = [];
let prefetchRunning = 0;

/** Fetches what the worker asked for, PREFETCH_AT_ONCE at a time. */
function fetchAhead(asks) {
  if (!prefetchShared) return;
  prefetchWaiting.push(...asks);
  while (prefetchRunning < PREFETCH_AT_ONCE && prefetchWaiting.length) {
    prefetchRunning++;
    fetchOne(prefetchWaiting.shift()).finally(() => {
      prefetchRunning--;
      fetchAhead([]);
    });
  }
}

/** One asked-for piece into its slot; a failure tells the worker to fetch it itself. */
async function fetchOne({ slot, gen, url, from, to }) {
  const at = slot * 4;
  const mine = () => Atomics.load(prefetchSlots, at + 1) === gen;
  let bytes = null;
  try {
    const r = await fetch(url, {
      headers: { Range: `bytes=${from}-${to - 1}` },
    });
    if (r.status === 206 || r.status === 200)
      bytes = new Uint8Array(await r.arrayBuffer());
    if (bytes && bytes.length !== to - from) bytes = null;
  } catch {
    bytes = null;
  }
  if (!mine()) return;
  if (!bytes || bytes.length > PREFETCH_BYTES) {
    Atomics.store(prefetchSlots, at, SLOT_FAILED);
    Atomics.notify(prefetchSlots, at);
    return;
  }
  // the ring wraps: slots whose bytes are written over are emptied first
  if (prefetchAt + bytes.length > PREFETCH_BYTES) prefetchAt = 0;
  const end = prefetchAt + bytes.length;
  for (let k = prefetchLive.length - 1; k >= 0; k--) {
    const [s, g, off, len] = prefetchLive[k];
    if (off < end && off + len > prefetchAt) {
      if (Atomics.load(prefetchSlots, s * 4 + 1) === g)
        Atomics.store(prefetchSlots, s * 4, SLOT_EMPTY);
      prefetchLive.splice(k, 1);
    }
  }
  new Uint8Array(prefetchShared, PREFETCH_DATA + prefetchAt, bytes.length).set(
    bytes
  );
  Atomics.store(prefetchSlots, at + 2, prefetchAt);
  Atomics.store(prefetchSlots, at + 3, bytes.length);
  prefetchLive.push([slot, gen, prefetchAt, bytes.length]);
  prefetchAt = end;
  Atomics.store(prefetchSlots, at, SLOT_READY);
  Atomics.notify(prefetchSlots, at);
  busy.parts++;
}
const a32 = new Int32Array(answer),
  a8 = new Uint8Array(answer);
/**
 * Writes the answer to a request: its length, the request's number (0 for
 * one that waits on the counter) and the counter, last, so a reader sees it whole.
 * @param {string} json
 * @param {number} [id]
 */
const answerJob = (json, id) => {
  busy.job = '';
  busy.share = null;
  const bytes = new TextEncoder().encode(json).subarray(0, a8.length - 12);
  a8.set(bytes, 12);
  Atomics.store(a32, 1, bytes.length);
  Atomics.store(a32, 2, id || 0);
  Atomics.add(a32, 0, 1);
  Atomics.notify(a32, 0);
  // the threaded program reads it from its own memory
  if (id && globalThis.istaAnswered) globalThis.istaAnswered(bytes, id);
};

/** PDF files ISTA wrote, as addresses this page can show, by their path in ISTA's file system. */
const pdfs = new Map();
/** Answers from the worker to a file asked for, by path. */
const filesAsked = new Map();

/** A PDF ISTA wrote, as an address for the browser's PDF viewer; null when it cannot be read. */
function pdfAddress(path) {
  if (!pdfs.has(path))
    pdfs.set(
      path,
      new Promise((answer) => {
        filesAsked.set(path, (bytes) =>
          answer(
            bytes
              ? URL.createObjectURL(
                  new Blob([bytes], { type: 'application/pdf' })
                )
              : null
          )
        );
        worker.postMessage({ readFile: path });
      })
    );
  return pdfs.get(path);
}

/** BMWeb's home screen, when this page is part of a BMWeb build: ISTA's close button goes there. */
const BMWEB_HOME = /\/workshop\/[^/]*$/.test(location.pathname)
  ? new URL('../index.html#apps', location.href).href
  : null;

/**
 * BMWeb's car engine, in a hidden page of its own (car.html): the Workshop
 * holds the cable itself. Answers with that page's window.
 */
const engine = new Promise((loaded, failed) => {
  if (!BMWEB_HOME) {
    failed(
      new Error('no car connection: this page is not part of a BMWeb build')
    );
    return;
  }
  const frame = document.createElement('iframe');
  frame.style.display = 'none';
  frame.onload = () =>
    frame.contentWindow.webBus
      ? loaded(frame.contentWindow)
      : failed(new Error('the car engine did not load'));
  frame.src = 'car.html';
  document.body.append(frame);
});
let car = null;
// the download window checks once the car is known
setInterval(downloadShow, DOWNLOAD_EVERY_MS);
// a cable used before (or the gateway set in BMWeb) is opened again without asking
engine
  .then((w) => {
    car = w;
    return w.webBus.reconnect();
  })
  .then(
    () => {
      cable.note = 'No cable connected';
    },
    (e) => {
      cable.note = String((e && e.message) || e);
    }
  )
  .finally(() => {
    cableRead();
    setInterval(cableRead, 1000);
  });

/** Reads the cable's state off the engine and shows it. */
function cableRead() {
  const bus = car && car.webBus;
  cable.connected = !!(bus && bus.connected);
  cable.label = cable.connected ? bus.portLabel() : '';
  cableRefresh();
  gatedRefresh();
}

/** The port a car's diagnostic connection is on. */
const CAR_PORT = 6801;

/**
 * A connect request's body with the car named: the one the cable is on, or
 * this machine, where ISTA gave no address.
 * @param {string} body
 * @param {?{car?: string}} port
 * @returns {string}
 */
function withCarUrl(body, port) {
  const b = JSON.parse(body || '{}');
  if (b.url) return body;
  b.url = `tcp://${(port && port.car) || '127.0.0.1'}:${CAR_PORT}`;
  console.log(`PSDZ   car at ${b.url}`);
  return JSON.stringify(b);
}

/** The engine call that reads every module's details. */
const MODULE_DETAILS = '/ecu/requestcontextinfofromvehicle/';

/**
 * Reads the modules' details one module at a time, so the wait can say how
 * far it is; one call for all of them where a part fails.
 * @param {(body: string) => Promise<{status: number, body?: string}>} call
 * @param {string} body
 * @returns {Promise<{status: number, body?: string}>}
 */
async function moduleDetails(call, body) {
  const asked = JSON.parse(body || '{}');
  const modules = asked.installedEcus;
  if (!Array.isArray(modules) || modules.length < 2) return call(body);
  const found = [];
  for (let i = 0; i < modules.length; i++) {
    busy.share = i / modules.length;
    busy.job = `reading module ${i + 1} of ${modules.length} (${Math.round(busy.share * 100)}%)`;
    const part = await call(
      JSON.stringify({ ...asked, installedEcus: [modules[i]] })
    );
    let data = null;
    try {
      const got = JSON.parse(part.body);
      data = Array.isArray(got) ? got : got && got.data;
    } catch {
      /* not a list: the whole call is made below */
    }
    if (part.status !== 200 || !Array.isArray(data)) {
      busy.share = null;
      busy.job = 'reading the modules';
      return call(body);
    }
    found.push(...data);
  }
  return { status: 200, body: JSON.stringify({ data: found }) };
}

/**
 * Passes one of ISTA's requests to the programming engine and answers with its
 * status and body.
 * @param {{method: string, path: string, body?: string, id?: number}} req
 */
async function psdzCall(req) {
  busy.job = `programming: ${req.path}`;
  let answer;
  try {
    // through the gateway program when the cable is its Ethernet cable, else beside this page (development)
    const port = car && car.webBus && car.webBus.port;
    if (req.path.startsWith('/connection/connectover'))
      req.body = withCarUrl(req.body, port);
    const call = async (body) => {
      if (port && typeof port.psdz === 'function')
        return port.psdz(req.method, req.path, body);
      const r = await fetch(`${location.origin}/psdz${req.path}`, {
        method: req.method,
        body: body || undefined,
        headers: { 'Content-Type': 'application/json' },
      });
      return { status: r.status, body: await r.text() };
    };
    answer = req.path.startsWith(MODULE_DETAILS)
      ? await moduleDetails(call, req.body)
      : await call(req.body);
  } catch (e) {
    answer = { status: 0, error: String((e && e.message) || e) };
  }
  answerJob(JSON.stringify(answer), req.id);
}

/** Runs one of ISTA's car jobs on this page's cable, write jobs included. */
async function carJob(job) {
  // a job from ISTA's own work counts as busy too, though nothing was clicked
  busy.job = `${job.sgbd}: ${job.job}`;
  const bytes = (_, v) => (v instanceof Uint8Array ? Array.from(v) : v);
  let answer;
  try {
    const w = await engine;
    const arg = job.arg ? `?arg=${encodeURIComponent(job.arg)}` : '';
    // ISTA asks for every module the model can have: absent ones get one try
    w.setQuickProbe(true);
    const d = await w.api(
      `/api/ecu/${encodeURIComponent(job.sgbd)}/run/${encodeURIComponent(job.job)}${arg}`,
      { method: 'POST' }
    );
    answer = {
      sets: (d && d.sets) || [],
      types: (d && d.types) || [],
      system: (d && d.system) || {},
    };
  } catch (e) {
    answer = { error: String((e && e.message) || e) };
  } finally {
    if (car) car.setQuickProbe(false);
  }
  answerJob(JSON.stringify(answer, bytes), job.id);
}

/**
 * The files ISTA writes (operations, settings) are kept in the site's own
 * database and given back to it at the next start.
 */
const keptFiles = new Promise((ready) => {
  let asked;
  try {
    asked = indexedDB.open('bmweb-workshop', 1);
  } catch {
    ready(null);
    return;
  }
  asked.onupgradeneeded = () =>
    asked.result.createObjectStore('files', { keyPath: 'path' });
  asked.onsuccess = () => ready(asked.result);
  asked.onerror = () => ready(null);
});
async function keptRead() {
  const db = await keptFiles;
  if (!db) return [];
  return new Promise((done) => {
    const all = db.transaction('files').objectStore('files').getAll();
    all.onsuccess = () => done(all.result || []);
    all.onerror = () => done([]);
  });
}
async function keep(file) {
  const db = await keptFiles;
  if (!db) return;
  const files = db.transaction('files', 'readwrite').objectStore('files');
  if (file.gone) files.delete(file.path);
  else files.put({ path: file.path, bytes: file.bytes });
}
// ?fresh on the address starts without what earlier visits kept
keptRead().then((stored) =>
  worker.postMessage({
    queue,
    answer,
    warm: warmShared,
    prefetch: prefetchShared,
    stored: new URLSearchParams(location.search).has('fresh') ? [] : stored,
  })
);
/** Asks the worker which pieces each document read; the answer lands in globalThis.istaTraces. */
globalThis.istaAskTraces = () => worker.postMessage({ traces: true });
/** Asks the worker which database pieces were read; the answer lands in globalThis.istaPieces. */
globalThis.istaAskPieces = () => worker.postMessage({ pieces: true });
/** Asks the worker for CPU samples over the given seconds; the .nettrace lands in globalThis.istaProfile. */
globalThis.istaAskProfile = (seconds) =>
  worker.postMessage({ profile: seconds });

// the screen keeps ISTA's smallest size and is scaled down to a smaller window
const MIN_W = 1024,
  MIN_H = 768;
function fit() {
  const host = document.getElementById('screen');
  const scale = Math.min(1, innerWidth / MIN_W, innerHeight / MIN_H);
  screenScale = scale;
  host.style.cssText = `position:fixed;left:0;top:0;width:${innerWidth / scale}px;height:${innerHeight / scale}px;zoom:${scale};overflow:hidden;background:#fff`;
  document.querySelectorAll('iframe[data-pdf]').forEach(unzoomed);
}
/** How far the screen is scaled down to fit the window. */
let screenScale = 1;
/** The browser's PDF viewer sizes itself without the screen's scaling: the frame cancels it. */
function unzoomed(frame) {
  frame.style.zoom = String(1 / screenScale);
}
addEventListener('resize', fit);
fit();
// printing: the whole screen at ISTA's own size, scaled to the width of a landscape page
const PRINT_W = 1280,
  PRINT_H = 800,
  PAGE_W = 1000;
addEventListener('beforeprint', () => {
  document.getElementById('screen').style.cssText =
    `position:static;width:${PRINT_W}px;height:${PRINT_H}px;zoom:${PAGE_W / PRINT_W};overflow:hidden;background:#fff`;
});
addEventListener('afterprint', fit);
// the log shows under ?log only
if (!showLog) document.getElementById('out').style.display = 'none';

let shown = '';
/**
 * One of ISTA's windows, drawn: the main one fills the screen; one opened
 * over it (at > 0) is centred at its own size, with the rest dimmed.
 */
function windowFrame(tree, at) {
  const frame = document.createElement('div');
  frame.dataset.window = tree.t;
  frame.style.cssText =
    'width:100%;height:100%;overflow:hidden;position:relative;background:#fff;font:14px Arial,sans-serif;display:grid';
  const root = node(tree, null);
  if (root) {
    root.style.width = '100%';
    root.style.height = '100%';
    frame.append(root);
  }
  if (!at) return frame;
  const a = tree.a || {};
  const over = document.createElement('div');
  over.style.cssText = `position:fixed;inset:0;z-index:${10 + at};background:rgba(0,0,0,.35);display:grid;place-items:center`;
  // its own size when it names one, else as big as its content needs; never past the screen, scrolling instead
  frame.style.width =
    num(a.Width) !== null ? `${num(a.Width)}px` : 'max-content';
  frame.style.minWidth = `${num(a.MinWidth) ?? 320}px`;
  frame.style.height =
    num(a.Height) !== null ? `${num(a.Height)}px` : 'max-content';
  frame.style.minHeight = `${num(a.MinHeight) ?? 160}px`;
  frame.style.maxWidth = 'calc(100% - 40px)';
  frame.style.maxHeight = 'calc(100% - 40px)';
  frame.style.overflow = 'auto';
  frame.style.boxShadow = '0 6px 30px rgba(0,0,0,.5)';
  over.append(frame);
  return over;
}

globalThis.istaShow = (json) => {
  if (json === shown) return;
  shown = json;
  const editing =
    document.activeElement &&
    document.activeElement.dataset &&
    document.activeElement.dataset.edit
      ? {
          id: document.activeElement.dataset.id,
          at: document.activeElement.selectionStart,
          value: document.activeElement.value,
        }
      : null;
  queueMicrotask(() => {
    if (!editing) return;
    const again = document.querySelector(
      `[data-edit][data-id="${editing.id}"]`
    );
    // what is being typed stays as typed: ISTA may be a keystroke behind
    if (again) {
      again.value = editing.value;
      if (document.activeElement !== again) {
        again.focus();
        again.setSelectionRange(editing.at, editing.at);
      }
    }
  });
  const windows = JSON.parse(json);
  globalThis.istaDrawings = windows;
  const host = document.getElementById('screen');
  const scrolled = scrollPlaces(host);
  host.replaceChildren();
  tipBox.style.display = 'none';
  windows.forEach((tree, at) => host.append(windowFrame(tree, at)));
  scrollBack(host, scrolled);
  // start on the page a vehicle is entered on: the loading screen stays until that page shows
  if (!started) {
    const tab = host.querySelector('[data-tab=Operations]');
    if (tab && !opening) {
      opening = true;
      send({ k: 'click', id: Number(tab.dataset.id) });
    } else if (opening && (host.querySelector('[data-edit]') || ++waited > 3))
      started = true;
  }
  if (started) loading.done();
};
let opening = false,
  started = false,
  waited = 0;

/**
 * Where each scrolled area of the screen is scrolled to, by its place in the
 * screen (child positions from the top) and its kind.
 * @param {Element} host
 * @returns {Map<string, {top: number, left: number}>}
 */
function scrollPlaces(host) {
  const places = new Map();
  const walk = (el, path) => {
    if (el.scrollTop || el.scrollLeft)
      places.set(path + '|' + (el.dataset.t || el.tagName), {
        top: el.scrollTop,
        left: el.scrollLeft,
      });
    [...el.children].forEach((c, i) => walk(c, path + '/' + i));
  };
  walk(host, '');
  return places;
}

/**
 * Scrolls the redrawn screen's areas back to where they were, where the same
 * kind of area is in the same place.
 * @param {Element} host
 * @param {Map<string, {top: number, left: number}>} places
 */
function scrollBack(host, places) {
  for (const [key, at] of places) {
    const [path, kind] = key.split('|');
    let el = host;
    for (const i of path.split('/').slice(1)) el = el && el.children[+i];
    if (el && (el.dataset.t || el.tagName) === kind) {
      el.scrollTop = at.top;
      el.scrollLeft = at.left;
    }
  }
}

// typing goes to ISTA
document.getElementById('screen').addEventListener('input', (e) => {
  const box = e.target.closest('[data-edit]');
  if (!box) return;
  const text =
    box.style.textTransform === 'uppercase'
      ? box.value.toUpperCase()
      : box.value;
  send({ k: 'type', id: Number(box.dataset.id), text });
});

// Enter in a text box presses the screen's default button
document.getElementById('screen').addEventListener('keydown', (e) => {
  const box = e.target.closest('[data-edit]');
  if (!box || e.key !== 'Enter') return;
  e.preventDefault();
  send({ k: 'enter', id: Number(box.dataset.id) });
});

// a picture larger than its scroll area is moved by dragging it
const PAN_FROM = 4,
  PAN_CLICK_MS = 300;
let pan = null,
  panClickUntil = 0;
addEventListener(
  'click',
  (e) => {
    if (performance.now() < panClickUntil) e.stopPropagation();
  },
  { capture: true }
);
document.getElementById('screen').addEventListener('pointerdown', (e) => {
  const area = e.button === 0 && e.target.closest('[data-t=ScrollViewer]');
  if (!area || !area.querySelector('img')) return;
  if (
    area.scrollWidth <= area.clientWidth &&
    area.scrollHeight <= area.clientHeight
  )
    return;
  pan = {
    area,
    x: e.clientX,
    y: e.clientY,
    left: area.scrollLeft,
    top: area.scrollTop,
    moved: false,
  };
  try {
    area.setPointerCapture(e.pointerId);
  } catch {
    /* the pointer is already gone */
  }
  e.preventDefault();
});
document.getElementById('screen').addEventListener('pointermove', (e) => {
  if (!pan) return;
  const dx = e.clientX - pan.x,
    dy = e.clientY - pan.y;
  if (!pan.moved && Math.abs(dx) + Math.abs(dy) < PAN_FROM) return;
  pan.moved = true;
  pan.area.style.cursor = 'grabbing';
  pan.area.scrollLeft = pan.left - dx;
  pan.area.scrollTop = pan.top - dy;
});
const panEnd = () => {
  if (!pan) return;
  pan.area.style.cursor = '';
  // a drag is not a click
  if (pan.moved) panClickUntil = performance.now() + PAN_CLICK_MS;
  pan = null;
};
document.getElementById('screen').addEventListener('pointerup', panEnd);
document.getElementById('screen').addEventListener('pointercancel', panEnd);
// a picture that can be dragged shows the hand
document.getElementById('screen').addEventListener('pointerover', (e) => {
  const area = e.target.closest('[data-t=ScrollViewer]');
  if (!area || pan || !area.querySelector('img')) return;
  area.style.cursor =
    area.scrollWidth > area.clientWidth || area.scrollHeight > area.clientHeight
      ? 'grab'
      : '';
});

// a click goes to ISTA, which answers with the new drawing
document.getElementById('screen').addEventListener('click', (e) => {
  if (e.target.closest('[data-cable]')) {
    cablePick();
    return;
  }
  // two of ISTA's top buttons are the page's own business: printing, and leaving
  const button = e.target.closest('[data-t=Button]');
  const icon = ((button && button.querySelector('img')) || {}).src || '';
  if (/\/print_\w+\.\w+$/.test(icon)) {
    printNow();
    return;
  }
  // back to BMWeb's home
  if (LEAVES.test(icon) && BMWEB_HOME) {
    location.assign(BMWEB_HOME);
    return;
  }
  const hit = e.target.closest('[data-id]');
  if (!hit || hit.dataset.edit) return;
  // a section that needs the gateway opens only while it is connected
  if (NEEDS_GATEWAY.test(hit.dataset.tab || '') && !engineReachable()) {
    gatewayNotice();
    return;
  }
  // a table's checkbox: ISTA decides whether it changes, and redraws it
  const toggle = e.target.closest('[data-toggle]');
  if (toggle) {
    e.preventDefault();
    send({
      k: 'toggle',
      id: Number(hit.dataset.id),
      text: toggle.dataset.toggle,
    });
    return;
  }
  send({ k: 'click', id: Number(hit.dataset.id) });
});

/** The icon of ISTA's close button for the whole program. */
const LEAVES = /\/close_(active|inactive)\.\w+$/;
/** BMWeb's own version, read from the build this page is part of. */
let bmwebVersion = '';
if (BMWEB_HOME)
  fetch('../version.js')
    .then((r) => (r.ok ? r.text() : ''))
    .then((t) => {
      bmwebVersion = (t.match(/"([^"]+)"/) || [])[1] || '';
    })
    .catch(() => {});

/**
 * Prints through the browser: the open document when there is one, else the
 * screen as it shows.
 */
function printNow() {
  const shown = document.querySelector('iframe[data-browser]');
  if (!shown || !shown.istaHtml) {
    window.print();
    return;
  }
  // a copy of the document this page may print: no scripts, and taken away afterwards
  const copy = document.createElement('iframe');
  copy.sandbox = 'allow-same-origin allow-modals';
  copy.style.cssText =
    'position:fixed;width:0;height:0;border:0;visibility:hidden';
  copy.srcdoc = shown.istaHtml;
  copy.addEventListener('load', () => {
    copy.contentWindow.addEventListener('afterprint', () => copy.remove());
    copy.contentWindow.print();
  });
  document.body.append(copy);
}
