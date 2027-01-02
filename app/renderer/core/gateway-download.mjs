/**
 * @file Where the BMWeb gateway program is downloaded: the file for this
 * computer from the gateway's release list, else the page of all downloads.
 */

/** The gateway's release list, and the page of all downloads. */
const RELEASES = 'https://bmweb.danner.ink/gateway/latest.json';
const ALL_DOWNLOADS = 'https://github.com/dader34/BMWeb/releases';
/** How long the release list is waited for, ms. */
const WAIT_MS = 4000;

/** This computer's name in the release list, or null when the gateway has no build for it. */
function platform() {
  const said = navigator.userAgentData?.platform || navigator.platform || '';
  if (/mac/i.test(said)) return 'macos-aarch64';
  if (/win/i.test(said)) return 'windows-x86_64';
  return null;
}

/**
 * The gateway download for this computer.
 * @returns {Promise<string>} its address
 */
export async function gatewayDownload() {
  try {
    const r = await fetch(RELEASES, { signal: AbortSignal.timeout(WAIT_MS) });
    const file = JSON.parse((await r.json()).manifest).files[platform()];
    if (/^https:\/\/github\.com\/dader34\/BMWeb\//.test(file?.url))
      return file.url;
  } catch {
    // the page of all downloads
  }
  return ALL_DOWNLOADS;
}

/**
 * Points a link at the gateway download: the page of all downloads at once,
 * this computer's file once the release list has answered.
 * @param {HTMLAnchorElement} link
 */
export function gatewayDownloadLink(link) {
  link.href = ALL_DOWNLOADS;
  link.target = '_blank';
  link.rel = 'noopener';
  gatewayDownload().then((url) => {
    link.href = url;
  });
}
