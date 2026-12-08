// Fast flash bootloader on a DME: detection, boot area health check and
// removal ("Restore stock bootloader"). The app never installs one.
//
// - Restore swaps in the installer variant first, then puts the boot area
//   back to stock; program, tune and MPC stay.
// - Check the battery and keep power steady before any boot area write.
/* exported fbBlRingReachable, fbBlHealthRead, fbBlHasInstallerRing, fbBlRestoreWhyNot, fbBlRestore */

/** Whether the found bootloader uses the current layout, which a session can reach. */
function fbBlRingReachable() {
  const have = fbState.dme.bootLoader;
  return !!(have && have.stampAt === bl.STAMP_AT);
}

/** Check the boot area's health into d.bootLoader.health and log it. */
async function fbBlHealthRead() {
  const d = fbState.dme;
  if (!d.bootLoader || !fbDmeIsMs451()) return;
  const proto = fbDmeReadProtocol();
  const rd = async (at, n) => {
    try {
      return await ms45ReadCarBytes(at, at + n - 1, 'ROMX', proto);
    } catch (e) {
      return null;
    }
  };
  const h = {
    stamp: d.bootLoader,
    words: null,
    parkCallAt: null,
    crcWord: null,
    driver: null,
    resetRecord: d.carResetRecord || null,
    status: d.ident.programmingStatus,
  };
  const [ho, pk] = blData.patches;
  const hw = await rd(ho.at, 4);
  const pw = await rd(pk.at, 4);
  if (hw && pw)
    h.words = { handoff: bytes.be32(hw, 0), park: bytes.be32(pw, 0) };
  for (const at of [0x3828, 0x377c]) {
    const g = await rd(at, 8);
    if (
      g &&
      bytes.be32(g, 0) === blData.guard.words[0] &&
      bytes.be32(g, 4) === blData.guard.words[1]
    ) {
      h.parkCallAt = at;
      break;
    }
  }
  const cw = await rd(0x1f800, 4);
  if (cw) h.crcWord = bytes.be32(cw, 0) >>> 0;
  for (const site of bl.DRV_SITES) {
    const sig = await rd(site + 4, 12);
    if (!sig || bl.DRV_SIG.some((w, i) => bytes.be32(sig, 4 * i) !== w))
      continue;
    const code = site + bl.DRV_CODE;
    // Read the wrappers, then each entry's first halfword.
    const wr = await rd(code + 0x148, 0x4a0 - 0x148);
    if (!wr) break;
    const buf = new Uint8Array(0x1c00);
    buf.set(wr, 0x148);
    const pre = bl.driverEntries(buf);
    if (pre.why && !/prologue/.test(pre.why)) {
      h.driver = { found: true, ok: false, why: pre.why };
      break;
    }
    for (const off of Object.values(pre.entries)) {
      const two = await rd(code + off, 2);
      if (two) buf.set(two, off);
    }
    const r = bl.driverEntries(buf);
    h.driver = { found: true, ok: r.ok, why: r.why };
    break;
  }
  if (!h.driver) h.driver = { found: false, ok: false, why: null };
  d.bootLoader.health = bl.health(h);
  fbLog(bl.healthText(d.bootLoader.health));
}

/** Lowest battery voltage, as the DME reads it, for a boot area write. */
const FB_BL_MIN_VOLTS = 11.5;

/**
 * Refuse a boot area write below FB_BL_MIN_VOLTS; an unread voltage passes.
 * @param {string} title
 * @returns {Promise<boolean>}
 */
async function fbBlBatteryOk(title) {
  let volts = null;
  try {
    const r = await ms45Job('STATUS_UBATT');
    for (const set of (r && r.res && r.res.sets) || [])
      for (const [k, v] of Object.entries(set))
        if (/UBATT/.test(k) && Number.isFinite(parseFloat(v)))
          volts = parseFloat(v);
  } catch (e) {
    volts = null;
  }
  if (volts == null) {
    flashLog.note('battery voltage not read: going on without the check');
    return true;
  }
  flashLog.note(`battery ${volts.toFixed(2)} V (DME reading)`);
  if (volts >= FB_BL_MIN_VOLTS) return true;
  await fbMessage(
    `The DME reads ${volts.toFixed(2)} V, under ${FB_BL_MIN_VOLTS.toFixed(1)} V. Put a charger on the battery before writing the boot region: a drop mid-write leaves a DME only a BDM rig can recover.`,
    title
  );
  return false;
}

/** Whether the DME has the installer bootloader. */
function fbBlHasInstallerRing() {
  const have = fbState.dme.bootLoader;
  return !!(have && have.flags & bl.INSTALLER_FLAG);
}

/** Why Restore stock bootloader cannot start, or null. */
function fbBlRestoreWhyNot() {
  const d = fbState.dme;
  if (!d.identified) return 'Identify the DME first.';
  if (!d.bootLoader) return 'The fast flash bootloader is not on this DME.';
  // Only this build's bootloader can be restored.
  if (!fbBlRingReachable() || !bl.isOurs(d.bootLoader))
    return 'This DME carries an older bootloader, which Restore cannot take off.';
  return null;
}

/** Warning shown before every bootloader write. */
const FB_BL_POWER_WARNING =
  'Keep the ignition on, a charger connected and the cable plugged in. Losing power mid-write can leave the DME unbootable.';

/** Restore the stock bootloader, after one confirmation. */
async function fbBlRestore() {
  const d = fbState.dme;
  const why = fbBlRestoreWhyNot();
  if (why) {
    await fbMessage(why, 'Restore stock bootloader');
    return;
  }
  const both = !fbBlHasInstallerRing();
  const ok = await fbConfirm(
    `Fast Flash, Fast Read and the AIF editor are removed; the program and tune stay. ${FB_BL_POWER_WARNING}\n\nRestore the stock bootloader?`,
    'Restore stock bootloader'
  );
  if (!ok) {
    flashLog.note(
      'Restore stock bootloader not confirmed: nothing was sent to the car'
    );
    return;
  }
  if (!(await fbBlBatteryOk('Restore stock bootloader'))) return;
  // Each session ends in a reset; Identify then rereads the stamp.
  const session = (title, operation, push, after) =>
    fbDmeFastFlash({
      title,
      operation,
      what: 'boot loader',
      noFasterLine: true,
      confirmed: true,
      confirm: '',
      note: `DME ${d.ident.hwRef} / ${bl.isCurrent(d.bootLoader) ? 'current' : 'old'} bootloader / ${operation}`,
      push: async (client, cb) => {
        const r = await push(client, cb);
        cb.stage('Restarting the DME');
        await client.reset();
        return r;
      },
      after,
    });

  if (both) {
    fbSetStatus('Restore stock bootloader, stage 1 of 2: the installer ring');
    await session(
      'Restore stock bootloader (1/2: installer ring)',
      'bl-to-installer',
      bl.toInstaller,
      () => fbDmeIdentify(true)
    );
    if (!fbBlHasInstallerRing()) {
      await fbMessage(
        'Stage 1 failed (see the log). The DME still boots as before.',
        'Restore stock bootloader'
      );
      return;
    }
  }

  fbSetStatus(
    both
      ? 'Restore stock bootloader, stage 2 of 2: resetting the DME into the installer ring…'
      : 'Restore stock bootloader: resetting the DME into the installer ring…'
  );
  await session(
    both
      ? 'Restore stock bootloader (2/2: stock loader)'
      : 'Restore stock bootloader',
    'bl-restore',
    bl.restore,
    async () => {
      await fbDmeIdentify(true);
      fbSetStatus(
        fbState.dme.bootLoader
          ? 'Restore stock bootloader: written. Switch the ignition off and on, then Identify.'
          : 'Restore stock bootloader: done, the DME runs the stock loader'
      );
    }
  );
}
