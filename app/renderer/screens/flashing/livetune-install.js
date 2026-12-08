// Flashing/Tuning: "Install live tune" writes the loaded pair as a program
// flash with the live tune program added. Needs stock 0044570 or a live tune build.
/* exported fbLtInstallHtml, fbLtInstallRefresh */

function fbLtInstallHtml() {
  return `
      <div class="fb-code">LIVE TUNE</div>
      <div class="fb-dim">Change tables and values while the engine runs, saved at key-off when asked.</div>
      <div class="fb-row">
        <button class="btn danger" id="fb-opt-lt-install" disabled>Install live tune</button>
      </div>
      <div class="fb-faint" id="fb-opt-lt-reason"></div>`;
}

/** What the loaded pair holds where live tune goes, or null. */
function fbLtInstallSurvey() {
  const d = fbState.dme;
  if (!d.flash || !d.mpc) return null;
  return liveTunePatch.survey(d.flash, d.mpc);
}

/**
 * The single values to give RAM: picked in Tuning, else the pair's own, else the default.
 * @param {Uint8Array} flash
 * @returns {{pool:number[], from:'picked'|'pair'|'default'}}
 */
function fbLtInstallPool(flash) {
  const fits = (pool) => {
    try {
      liveTunePatch.poolLayout(pool);
      return true;
    } catch (e) {
      return false;
    }
  };
  const picked = Settings.get('liveTunePool', null);
  if (Array.isArray(picked) && picked.length && fits(picked))
    return { pool: picked, from: 'picked' };
  const own = liveTunePatch.poolOf(flash);
  if (own && own.length && fits(own)) return { pool: own, from: 'pair' };
  return { pool: liveTunePatch.defaultPool(), from: 'default' };
}

/** Why Install live tune cannot start, or null. */
function fbLtInstallWhyNot() {
  const d = fbState.dme;
  if (!d.identified) return 'Identify the DME first.';
  if (!(d.fullBin && d.flash && d.mpc)) return 'Load a full binary first.';
  if (d.flash.length < 0x5d000 || fbDmeProgramHasNoTune())
    return 'The loaded file has no tune in it.';
  if (!fbLtInstallSurvey())
    return 'The loaded program is not the stock 0044570 program or a live tune build of it.';
  return null;
}

/** Updates the button and its reason line. */
function fbLtInstallRefresh() {
  const btn = fbEls['opt-lt-install'];
  if (!btn) return;
  if (!btn.dataset.wired) {
    btn.dataset.wired = '1';
    // Show the flashing view, where the progress is.
    btn.onclick = () => {
      fbShowOptions(false);
      fbDmeGuard('Install live tune', fbLtInstall);
    };
  }
  const why = fbLtInstallWhyNot();
  btn.disabled = !!why;
  fbEls['opt-lt-reason'].textContent = why || '';
}

/** Flashes the loaded pair with live tune spliced in. */
async function fbLtInstall() {
  const why = fbLtInstallWhyNot();
  if (why) {
    await fbMessage(why, 'Install live tune');
    return;
  }
  const v = liveTunePatch.VERSION;
  const fast = fbDmeUseFastFlasher();
  const pool = fbLtInstallPool(fbState.dme.flash);
  const which = {
    picked: 'the ones picked in Tuning',
    pair: 'as the loaded pair has them',
    default: 'the default choice',
  }[pool.from];
  const ok = await fbConfirm(
    `Writes the loaded pair as a ${fast ? 'Fast Flash Program' : 'Flash Program'} with the live tune program in it. ${pool.pool.length} single values get RAM of their own (${which}). Keep the ignition on, a charger on the battery and the cable plugged in until it has finished.\n\nInstall live tune?`,
    'Install live tune'
  );
  if (!ok) {
    flashLog.note(
      'Install live tune not confirmed: nothing was sent to the car'
    );
    return;
  }
  const opts = {
    title: 'Install live tune',
    confirmed: true,
    patch: (flash, mpc) => {
      const r = liveTunePatch.splice(flash, mpc, { pool: pool.pool });
      flashLog.note(
        `Live tune ${v} spliced in (the loaded pair held ${liveTunePatch.describe(r.from)}); ${r.pooled} single values with RAM of their own (${which}); golden copy from the tune at ext 0xE0000`
      );
      return r;
    },
    patchName: 'live tune program',
    after: async () => {
      await fbDmeIdentify(true);
      fbSetStatus(
        fbState.dme.carProgramKind === 'livetune'
          ? 'Install live tune: done, the DME runs the live tune program'
          : `Install live tune: written. Open Tuning and switch LIVE on to check it answers.`
      );
    },
  };
  if (fast) await fbDmeFastFlashProgram(opts);
  else await fbDmeFlashProgram(opts);
}
