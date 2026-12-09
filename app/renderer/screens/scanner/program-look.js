/**
 * @file The dark look for the original programs that offer it: where the
 * choice is kept, and its button beside Classic and Modern.
 */
/* exported programLook, programLookClass, programLookSwitch */

/** Where the choice of the dark look is kept. */
const PROGRAM_DARK_STORE = 'bmweb.program.dark';
/** On the body while a screen with the Dark button shows. */
const PROGRAM_LOOK_PAGE = 'program-look-page';

/**
 * Whether the dark look is chosen.
 * @returns {boolean}
 */
function programDark() {
  try {
    return localStorage.getItem(PROGRAM_DARK_STORE) === '1';
  } catch {
    return false;
  }
}

/**
 * The look a program is shown in: 'dark', or the page's classic or modern.
 * @returns {string}
 */
function programLook() {
  if (programDark()) return 'dark';
  return typeof scannerProgramLook === 'function'
    ? scannerProgramLook()
    : 'classic';
}

/**
 * CSS classes for a page's own boxes round a program, in a look.
 * @param {string} look - 'classic', 'modern' or 'dark'
 * @returns {string} empty, or classes with a leading space
 */
function programLookClass(look) {
  if (look !== 'modern' && look !== 'dark') return '';
  return ` scn-program-modern${look === 'dark' ? ' scn-program-dark' : ''}`;
}

/**
 * A Dark button beside Classic and Modern while this screen shows; either
 * of those ends the dark look.
 * @param {() => void} show - shows the screen again, in the look now chosen
 * @returns {void}
 */
function programLookSwitch(show) {
  const group = document.getElementById('layout-toggle');
  if (!group) return;
  const keep = (on) => {
    try {
      localStorage.setItem(PROGRAM_DARK_STORE, on ? '1' : '');
    } catch {
      // storage blocked: the look lasts until the page closes
    }
  };
  let b = group.querySelector('.program-look');
  if (!b) {
    b = document.createElement('button');
    b.type = 'button';
    b.className = 'program-look';
    b.textContent = 'Dark';
    b.title = 'Dark look';
    group.appendChild(b);
    for (const o of group.querySelectorAll('button[data-layout]'))
      o.addEventListener(
        'click',
        () => {
          if (document.body.classList.contains(PROGRAM_LOOK_PAGE)) keep(false);
        },
        true
      );
  }
  b.onclick = () => {
    keep(true);
    show();
  };
  document.body.classList.add(PROGRAM_LOOK_PAGE);
  const dark = programDark();
  group.classList.toggle('program-dark-on', dark);
  b.classList.toggle('active', dark);
  b.setAttribute('aria-pressed', dark ? 'true' : 'false');
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { programLook, programLookClass, programLookSwitch };
