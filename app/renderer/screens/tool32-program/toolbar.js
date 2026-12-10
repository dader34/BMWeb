/**
 * @file Line pictures for Tool32's toolbar buttons in the modern and dark
 * looks, drawn on a canvas in place of the program's own bitmaps.
 */
/* exported TOOL32_TOOLBAR, tool32ToolbarIcon */

/** The toolbar's buttons by where they start inside it, left to right. */
const TOOL32_TOOLBAR = {
  2: 'open',
  26: 'save',
  58: 'newTest',
  82: 'openTest',
  106: 'saveTest',
  146: 'jobs',
  170: 'once',
  194: 'loop',
  234: 'jobInfo',
  258: 'tableInfo',
  282: 'resultInfo',
};

/** Side of the square the pictures are drawn in. */
const TOOL32_ICON = 16;

/** Basic shapes, on a 16 x 16 square. */
const TOOL32_SHAPES = {
  folder: (g) => {
    g.beginPath();
    g.moveTo(1.5, 4.5);
    g.lineTo(6, 4.5);
    g.lineTo(7.5, 6);
    g.lineTo(14.5, 6);
    g.lineTo(14.5, 13);
    g.lineTo(1.5, 13);
    g.closePath();
    g.stroke();
  },
  disk: (g) => {
    g.beginPath();
    g.moveTo(2.5, 2.5);
    g.lineTo(11.5, 2.5);
    g.lineTo(13.5, 4.5);
    g.lineTo(13.5, 13.5);
    g.lineTo(2.5, 13.5);
    g.closePath();
    g.stroke();
    g.strokeRect(5, 2.5, 5, 3.5);
    g.strokeRect(4.5, 9, 7, 4.5);
  },
  page: (g) => {
    g.beginPath();
    g.moveTo(3.5, 1.5);
    g.lineTo(9.5, 1.5);
    g.lineTo(12.5, 4.5);
    g.lineTo(12.5, 14.5);
    g.lineTo(3.5, 14.5);
    g.closePath();
    g.moveTo(9.5, 1.5);
    g.lineTo(9.5, 4.5);
    g.lineTo(12.5, 4.5);
    g.stroke();
  },
  panel: (g) => {
    g.strokeRect(1.5, 2.5, 13, 11);
    g.beginPath();
    g.moveTo(1.5, 5.5);
    g.lineTo(14.5, 5.5);
    g.stroke();
  },
  play: (g, x) => {
    g.beginPath();
    g.moveTo(x, 3);
    g.lineTo(x + 8, 8);
    g.lineTo(x, 13);
    g.closePath();
  },
};

/** The pictures. `c.ink` draws lines, `c.accent` marks what runs or belongs to a test. */
const TOOL32_ICONS = {
  open: (g) => TOOL32_SHAPES.folder(g),
  save: (g) => TOOL32_SHAPES.disk(g),
  newTest: (g, c) => {
    TOOL32_SHAPES.page(g);
    tool32TestMark(g, c);
  },
  openTest: (g, c) => {
    TOOL32_SHAPES.folder(g);
    tool32TestMark(g, c);
  },
  saveTest: (g, c) => {
    TOOL32_SHAPES.disk(g);
    tool32TestMark(g, c);
  },
  jobs: (g) => {
    g.beginPath();
    for (const y of [4, 8, 12]) {
      g.moveTo(5.5, y);
      g.lineTo(14, y);
    }
    g.stroke();
    for (const y of [4, 8, 12]) g.fillRect(1.5, y - 1, 2, 2);
  },
  once: (g, c) => {
    g.strokeStyle = c.accent;
    TOOL32_SHAPES.play(g, 3);
    g.stroke();
    g.beginPath();
    g.moveTo(13.5, 3);
    g.lineTo(13.5, 13);
    g.stroke();
  },
  loop: (g, c) => {
    g.fillStyle = c.accent;
    g.strokeStyle = c.accent;
    TOOL32_SHAPES.play(g, 4);
    g.fill();
    g.stroke();
  },
  jobInfo: (g) => {
    TOOL32_SHAPES.panel(g);
    g.fillRect(7.25, 7, 1.5, 1.5);
    g.fillRect(7.25, 9.25, 1.5, 3);
  },
  tableInfo: (g) => {
    TOOL32_SHAPES.panel(g);
    g.beginPath();
    g.moveTo(6, 5.5);
    g.lineTo(6, 13.5);
    g.moveTo(10.5, 5.5);
    g.lineTo(10.5, 13.5);
    g.moveTo(1.5, 9.5);
    g.lineTo(14.5, 9.5);
    g.stroke();
  },
  resultInfo: (g) => {
    TOOL32_SHAPES.panel(g);
    g.beginPath();
    for (const y of [8, 10.5]) {
      g.moveTo(4, y);
      g.lineTo(12, y);
    }
    g.stroke();
  },
};

/** A small dot in the corner: this button works on a test, not on the ECU file. */
function tool32TestMark(g, c) {
  g.fillStyle = c.accent;
  g.beginPath();
  g.arc(13, 3, 2.6, 0, 2 * Math.PI);
  g.fill();
}

/**
 * Draw a toolbar button's picture, centred in a button of the given size.
 * @param {CanvasRenderingContext2D} g - drawing in pixels of the button
 * @param {string} name - a TOOL32_ICONS key
 * @param {number} w - button width
 * @param {number} h - button height
 * @param {{ink: string, accent: string}} c - CSS colours
 * @returns {void}
 */
function tool32ToolbarIcon(g, name, w, h, c) {
  const draw = TOOL32_ICONS[name];
  if (!draw) return;
  g.save();
  g.translate((w - TOOL32_ICON) / 2, (h - TOOL32_ICON) / 2);
  g.lineWidth = 1.25;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.strokeStyle = c.ink;
  g.fillStyle = c.ink;
  draw(g, c);
  g.restore();
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { TOOL32_TOOLBAR, tool32ToolbarIcon };
