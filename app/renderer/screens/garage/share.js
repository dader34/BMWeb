/**
 * @file Shares a stored scan as a link carrying the compressed report in the
 * URL fragment (#report/<payload>). Leave the VIN out.
 */

/* exported garageSharePayload, garageShareEncode, garageShareDecode,
   garageShareUrl, garageShareButton, showGarageSharedReport */

/** How long the Share button shows its "Copied" confirmation, ms. */
const GARAGE_COPY_FLASH_MS = 1600;

/** The payload format version. */
const GARAGE_SHARE_V = 1;

/** Module results that carry the VIN. */
const GARAGE_VIN_FIELD_RE = /^(AIF_)?FG_?NR|^FGSTNR|FAHRGESTELL|^VIN/i;

/**
 * A report without the VIN its modules answered with.
 * @param {object} report
 * @returns {object}
 */
function garageReportNoVin(report) {
  return {
    ...report,
    modules: ((report && report.modules) || []).map((m) =>
      m.ident
        ? {
            ...m,
            ident: Object.fromEntries(
              Object.entries(m.ident).filter(
                ([k]) => !GARAGE_VIN_FIELD_RE.test(k)
              )
            ),
          }
        : m
    ),
  };
}

/**
 * What a shared link carries: the report and its caption, without the VIN.
 * @param {GarageScan} scan
 * @param {GarageCar} [car]
 * @returns {{v: number, kind: string, at: string, chassis: string, label: string, report: object, summary: object}}
 */
function garageSharePayload(scan, car) {
  let label =
    typeof garageCarLabel === 'function' && car
      ? garageCarLabel(car)
      : (car && car.label) || '';
  // A car may be named by its VIN.
  if (car && car.vin)
    for (const v of [car.vin, car.vin.slice(-7)])
      label = label.split(v).join('').trim();
  return {
    v: GARAGE_SHARE_V,
    kind: scan.kind,
    at: scan.at,
    chassis: scan.chassis || (car && car.chassis) || '',
    label,
    report: garageReportNoVin(scan.report),
    summary: scan.summary,
  };
}

/**
 * Base64url of bytes, without padding.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function garageB64urlEncode(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Bytes of a base64url string.
 * @param {string} s
 * @returns {Uint8Array}
 */
function garageB64urlDecode(s) {
  const b64 = String(s).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Runs bytes through a compression or decompression stream.
 * @param {Uint8Array} bytes
 * @param {CompressionStream|DecompressionStream} stream
 * @returns {Promise<Uint8Array>}
 */
async function garagePipe(bytes, stream) {
  const res = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Encodes a scan as the link payload: JSON, deflate-raw, base64url.
 * @param {GarageScan} scan
 * @param {GarageCar} [car]
 * @returns {Promise<string>}
 */
async function garageShareEncode(scan, car) {
  const json = JSON.stringify(garageSharePayload(scan, car));
  const raw = new TextEncoder().encode(json);
  const packed = await garagePipe(raw, new CompressionStream('deflate-raw'));
  return garageB64urlEncode(packed);
}

/**
 * Decodes a link payload.
 * @param {string} payload - Base64url text from the URL.
 * @returns {Promise<object|null>} null when unreadable.
 */
async function garageShareDecode(payload) {
  try {
    const packed = garageB64urlDecode(payload);
    const raw = await garagePipe(
      packed,
      new DecompressionStream('deflate-raw')
    );
    const obj = JSON.parse(new TextDecoder().decode(raw));
    if (!obj || typeof obj !== 'object' || !obj.report) return null;
    return obj;
  } catch (e) {
    return null;
  }
}

/**
 * The shareable URL for a scan: this page's address plus the payload fragment.
 * @param {GarageScan} scan
 * @param {GarageCar} [car]
 * @param {string} [base] - Page address without a fragment; defaults to this page.
 * @returns {Promise<string>}
 */
async function garageShareUrl(scan, car, base) {
  const payload = await garageShareEncode(scan, car);
  const here =
    base != null
      ? base
      : typeof location !== 'undefined'
        ? location.href.split('#')[0]
        : '';
  return `${here}#report/${payload}`;
}

/**
 * Copies text to the clipboard, through the wiring app's helper when loaded.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function garageCopyText(text) {
  if (typeof wiring !== 'undefined') return wiring.wiringCopyText(text);
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * A Share button that copies the scan's link.
 * @param {GarageScan} scan
 * @param {GarageCar} [car]
 * @returns {HTMLButtonElement}
 */
function garageShareButton(scan, car) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn garage-share';
  btn.textContent = 'Share';
  btn.title = 'Copy a link that carries this report';
  btn.onclick = async () => {
    const url = await garageShareUrl(scan, car);
    const ok = await garageCopyText(url);
    const original = 'Share';
    btn.textContent = ok ? '✓ Copied' : 'Copy failed';
    btn.classList.toggle('copied', ok);
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => {
      btn.textContent = original;
      btn.classList.remove('copied');
    }, GARAGE_COPY_FLASH_MS);
  };
  return btn;
}

/**
 * Shows a report opened from a shared link, with Save to garage.
 * @param {string} payload - From #report/<payload>.
 * @returns {Promise<void>}
 */
async function showGarageSharedReport(payload) {
  lastScreen = () => showGarageSharedReport(payload);
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Garage', fn: showGarage },
    { label: 'Shared report' },
  ]);
  // The user may leave while this loads.
  const _mine = screenOwner();
  document.body.classList.add('apps-section');
  sbLeft.textContent = 'shared report';
  const p = await garageShareDecode(payload);
  if (!_mine()) return;
  if (!p) {
    view.innerHTML = head('Garage', 'Shared report', '');
    view.insertAdjacentHTML(
      'beforeend',
      errorBlock(
        'This link does not carry a readable report. It may have been cut short when it was pasted.'
      )
    );
    setActions([garageBackAction(showGarage)]);
    return;
  }
  const kindText = p.kind === 'ident' ? 'Identification' : 'Fault memories';
  const who = [p.label, p.chassis && dispChassis(p.chassis)]
    .filter(Boolean)
    .join(' · ');
  view.innerHTML = head(
    'Garage',
    'Shared report',
    `${who ? `${who} · ` : ''}${kindText} · ${garageDateText(p.at)}`
  );
  const scan = {
    kind: p.kind,
    at: p.at,
    chassis: p.chassis,
    report: p.report,
    summary: p.summary || garageScanSummary(p.report),
  };
  sbRight.textContent = garageScanCountsText(scan);
  const body = document.createElement('div');
  view.appendChild(body);
  if (typeof ipoProtocolRender === 'function')
    await ipoProtocolRender(body, garageViewFor(scan));
  garageDisarmStoredReport(body);
  if (typeof garageAttachEnv === 'function')
    await garageAttachEnv(body, scan.report, {
      screensFor:
        typeof garageScreensFor === 'function' ? garageScreensFor : null,
    });
  const keep = async () => {
    if (typeof garagePickCar !== 'function') return;
    const car = await garagePickCar({ vin: '', chassis: p.chassis });
    if (!car) return;
    const kept = garageAddScan(
      car.id,
      { report: p.report },
      {
        chassis: p.chassis,
        at: p.at,
      }
    );
    if (kept) showGarageScan(car.id, kept.id);
  };
  const bar = body.querySelector('.quick-bar-btns');
  if (bar) {
    const save = document.createElement('button');
    save.className = 'btn garage-save';
    save.textContent = 'Save to garage';
    save.onclick = keep;
    bar.appendChild(save);
  }
  if (!_mine()) return;
  setActions([
    { key: '1', label: 'Save to garage', fn: keep },
    {
      key: 'p',
      label: 'Print',
      kind: 'print',
      fn: () =>
        garagePrintScan(
          { label: p.label || 'Shared report', chassis: p.chassis },
          scan
        ),
    },
    garageBackAction(showGarage),
  ]);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    garageSharePayload,
    garageShareEncode,
    garageShareDecode,
    garageShareUrl,
  };
}
