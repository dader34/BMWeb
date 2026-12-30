/**
 * @file The FAQ rail page: short answers, and what each control unit supports.
 */
/* exported fbFaqPageHtml */

/** Questions and answers, in page order. */
const FB_FAQ = [
  [
    'What do I need?',
    'A K+DCAN USB cable, and Chrome or Edge on a computer. For flashing, put a charger on the battery too.',
  ],
  [
    'How do I start?',
    'Ignition on, engine off. Pick DME or TCU at the top and press Identify. It tells you which one you have.',
  ],
  [
    'How do I flash a tune?',
    'Read yours first and keep the file as a backup. Then load the new tune and press Flash Tune.',
  ],
  [
    'What is Full Binary?',
    'The tune and the program together. Leave it off if you only want to change the tune.',
  ],
  ['Do I need to fix checksums?', 'No, they are corrected when you flash.'],
  [
    'Can it go faster?',
    'Yes, on a DME. After Identify, open the FAST tab and turn on the fast flasher.',
  ],
  [
    'It won’t identify.',
    'Check the ignition and both ends of the cable, and close any other program or tab using the cable.',
  ],
  [
    'The flash stopped halfway.',
    'Leave the ignition on, press Identify and flash again. If an MS42 or MS43 no longer answers, use Boot Mode in Settings with the DME on the bench.',
  ],
];

/** The columns of the support table. */
const FB_FAQ_UNITS = [
  'MS42',
  'MS43',
  'MS45.0',
  'MS45.1',
  'MEVD17.2.G',
  'GS20',
  'GS8.60.4',
];

/** What each unit supports, in column order: 1, 0 or a note. */
const FB_FAQ_FEATURES = [
  ['Read and flash the tune', 1, 1, 1, 1, 'read only', 1, 'flash: testers'],
  ['Flash the program', 1, 1, 1, 1, 0, 1, 'testers'],
  ['Read the full binary', 1, 1, 1, 1, 0, 'with read patch', 1],
  ['Fast flasher', 1, 1, 1, 1, 0, 0, 0],
  ['Fault codes', 1, 1, 1, 1, 0, 1, 1],
  ['Data logging', 1, 1, 1, 1, 0, 1, 1],
  ['Read ISN and EEPROM, sync EWS', 1, 1, 1, 1, 0, 0, 0],
  ['Write ISN', 1, 1, 1, 1, 0, 0, 0],
  ['EWS delete', 1, 1, 0, 1, 0, 0, 0],
  ['Boot mode', 1, 1, 0, 0, 0, 0, 0],
  ['Edit the flash history (AIF)', 1, 1, 1, 1, 0, 0, 0],
  ['Live tuning', 0, 0, 0, 1, 0, 0, 0],
  ['Map switching', 0, 0, 0, 1, 0, 0, 0],
  ['Remove auto upshift', 0, 0, 0, 0, 0, 1, 0],
];

/** @returns {string} */
function fbFaqPageHtml() {
  const cell = (v) =>
    v === 1
      ? '<td class="fb-faq-yes" aria-label="Yes">✓</td>'
      : `<td${v ? '' : ' aria-label="No"'}>${v ? esc(v) : ''}</td>`;
  return `
      <div class="fb-page" id="fb-page-faq" hidden>
        <div class="fb-section">
          <div class="fb-code">FAQ</div>
          <dl class="fb-faq">
            ${FB_FAQ.map(([q, a]) => `<dt>${esc(q)}</dt><dd>${esc(a)}</dd>`).join('')}
          </dl>
        </div>
        <div class="fb-section">
          <div class="fb-code">SUPPORTED CONTROL UNITS</div>
          <div class="fb-faq-scroll">
            <table class="fb-faq-table">
              <thead><tr><th></th>${FB_FAQ_UNITS.map((u) => `<th scope="col">${u}</th>`).join('')}</tr></thead>
              <tbody>
                ${FB_FAQ_FEATURES.map(([name, ...has]) => `<tr><th scope="row">${esc(name)}</th>${has.map(cell).join('')}</tr>`).join('')}
              </tbody>
            </table>
          </div>
          <div class="fb-dim">MS42, MS43, MS45 and MEVD17.2.G are DMEs. GS20 and GS8.60.4 are automatic transmissions. The MEVD17.2.G needs an ENET cable and the BMWeb gateway.</div>
        </div>
      </div>`;
}
