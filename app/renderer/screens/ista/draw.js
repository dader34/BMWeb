/** @file ISTA shell: draws its pages and operations; entry point showIsta. */

/* exported istaRedraw, istaPaintStates, showIsta */

/**
 * Draw one of the shell's pages in the chosen skin.
 * @param {IstaSub|IstaSub3} s - the leaf
 * @param {HTMLElement} host - where to draw
 * @returns {Promise<void>}
 */
async function istaDrawPage(s, host) {
  const real = istaSkinOn();
  const car = istaState.car;
  const chassis = istaChassis();

  if (s.page === 'vin') {
    if (!real) return istaPageVinModern(host);
    if (istaXamlOn('vin')) {
      istaRealStatus({ items: [] });
      if (
        await istaXamlVin(host, { open: (c, vin) => istaOpenOperation(c, vin) })
      )
        return;
    }
    let valid = false;
    const bar = (ok) => {
      valid = ok;
      istaBottomBar('vin', {
        'open-operation': ok
          ? () => {
              const p = host._istaPick ? host._istaPick() : null;
              if (p) istaOpenOperation(p.car, p.vin);
            }
          : null,
      });
    };
    istaRealStatus({ items: [] });
    istaPageVin(host, {
      open: (c, vin) => istaOpenOperation(c, vin),
      onValid: bar,
    });
    bar(valid);
    return;
  }

  // ---- Operations / Finished ----
  if (s.page === 'finished') {
    if (
      real &&
      istaXamlOn('finished') &&
      (await istaXamlFinished(host, { car }))
    )
      return;
    let picked = null;
    const bar = () =>
      istaBottomBar('finished', {
        'open-operation': picked ? () => istaOpenStoredScan(picked) : null,
      });
    const scans = istaPageFinished(host, {
      car,
      onPick: (sc) => {
        picked = sc;
        bar();
      },
    });
    istaRealStatus({
      items: [{ k: 'Operations:', v: `${scans.length} / ${scans.length}` }],
    });
    bar();
    return;
  }

  // ---- Troubleshooting / Fault memory ----
  if (s.page === 'fault-memory') {
    let picked = null;
    // Load English fault texts first.
    if (typeof loadFaultDb === 'function') {
      try {
        await loadFaultDb();
      } catch (e) {
        /* optional */
      }
    }
    // ISTA's own layout if available, else the hand-built page.
    if (
      real &&
      istaXamlOn('fault-memory') &&
      (await istaXamlFaultMemory(host, { car, chassis }))
    )
      return;
    const draw = () => {
      if (!host.isConnected) return [];
      const rows = istaPageFaultMemory(host, {
        car,
        filter: istaState.faultFilter || '',
        onPick: (r) => {
          picked = r;
          bar(rows);
        },
      });
      istaRealStatus({
        items: [
          {
            k: 'Number of fault memories:',
            v: `${rows.length} / ${rows.length}`,
          },
          { k: 'No. fault patterns:', v: '0' },
          { k: 'Filter:', v: istaState.faultFilter ? 'Module' : 'Default' },
        ],
      });
      bar(rows);
      return rows;
    };
    const bar = (rows) =>
      istaBottomBar('fault-memory', {
        'show-code': picked ? () => istaFaultDialog(picked) : null,
        // Clears the picked fault's module, after a confirm.
        'delete-faults': picked ? () => istaClearPicked(picked, draw) : null,
        'filter-faults':
          picked && rows.length
            ? () => {
                istaState.faultFilter = picked.sgbd;
                draw();
              }
            : null,
        'delete-filter': istaState.faultFilter
          ? () => {
              istaState.faultFilter = '';
              draw();
            }
          : null,
        'show-all': istaState.faultFilter
          ? () => {
              istaState.faultFilter = '';
              draw();
            }
          : null,
        // Replace the test plan with the picked fault's procedures.
        'calc-plan': picked
          ? async () => {
              const rows = await istaCalcPlan(picked, car, chassis);
              if (typeof istaPlanSet === 'function') istaPlanSet(car, rows);
              if (!rows.length && typeof toast === 'function')
                toast(
                  `No procedure is linked to ${picked.code} in this build.`
                );
              return istaGo('service-plan', 'test-plan', null);
            }
          : null,
      });
    draw();
    return;
  }

  // ---- Troubleshooting / SAE fault code input ----
  if (s.page === 'sae') {
    if (
      real &&
      istaXamlOn('sae') &&
      (await istaXamlSae(host, { car, chassis }))
    )
      return;
    let rows = [];
    const bar = () =>
      istaBottomBar('sae', {
        'show-code': rows.length
          ? () =>
              istaFaultDialog({
                code: rows[0][1],
                desc: rows[0][2],
                module: '',
                sgbd: '',
                raw: {},
              })
          : null,
      });
    const saeSlots = await istaLoadSlots(chassis, car);
    if (!host.isConnected) return;
    istaPageSae(host, {
      sgbds: saeSlots.map((x) => x.sgbd).filter(Boolean),
      onRows: (r) => {
        rows = r;
        istaRealStatus({
          items: [
            { k: 'No. fault patterns:', v: '0' },
            { k: 'SAE fault code number:', v: String(r.length) },
          ],
        });
        bar();
      },
    });
    istaRealStatus({
      items: [
        { k: 'No. fault patterns:', v: '0' },
        { k: 'SAE fault code number:', v: '0' },
      ],
    });
    bar();
    return;
  }

  // ---- Text Search ----
  // Falls through to the pages below without a search index.
  const textSearch =
    s.page === 'diag-search'
      ? 'default'
      : s.id === 'text-search' && s.page === 'repair'
        ? 'default'
        : s.id === 'text-search' && s.page === 'techdata'
          ? 'workshop'
          : null;
  if (textSearch && real && istaXamlOn('text-search')) {
    istaRealStatus({ items: [{ k: 'Hits:', v: '0 / 0' }] });
    if (
      await istaXamlTextSearch(host, {
        car,
        chassis,
        types: ISTA_INFO_TYPES[textSearch],
      })
    )
      return;
    if (!host.isConnected) return;
  }

  // ---- Vehicle management / Service functions ----
  if (s.page === 'service-tree') {
    istaRealStatus({ items: [{ k: 'Hits:', v: '0 / 0' }] });
    istaBottomBar('service-functions', {});
    const cfg = await istaProbe(() => api(`/api/chassis/${chassis}`));
    const index = await istaProbe(() =>
      typeof serviceIndexLoad === 'function' ? serviceIndexLoad() : null
    );
    if (!host.isConnected) return;
    // ISTA's own service tree if shipped, else the app's index.
    const trees =
      real && istaXamlOn('browse')
        ? await istaProbe(() => istaInfoTreeLoad(chassis))
        : null;
    if (!host.isConnected) return;
    if (trees && (trees.trees.service || []).length) {
      const holds = await istaCarRuleCheck(car, chassis);
      if (!host.isConnected) return;
      istaBrowse(
        host,
        istaInfoSource(trees, 'service', holds, chassis),
        'info-service',
        {
          emptyTitle: 'Service Functions',
          shell: {
            car,
            chassis,
            plan: true,
            types: ISTA_INFO_TYPES.default,
          },
        }
      );
      return;
    }
    const src = istaServiceSource(cfg, index, chassis, (hit) =>
      istaRunService(hit, chassis)
    );
    istaBrowse(host, src, 'service', { emptyTitle: 'Service Functions' });
    return;
  }

  // ---- Troubleshooting / the diagnosis structures ----
  if (s.page === 'diag') {
    istaRealStatus({ items: [{ k: 'Hits:', v: '0 / 0' }] });
    istaBottomBar(
      s.id === 'fault-pattern' ? 'fault-pattern' : 'service-functions',
      {}
    );
    const data = await istaProbe(() => istaDiagLoad(chassis, s.id, car));
    if (!host.isConnected) return;
    if (!data)
      return istaPageGrey(
        host,
        s.label,
        `no ${s.label.toLowerCase()} data ships for ${chassis || 'this vehicle'} ` +
          `in this build: run tools/ista/diag_structure_extract.py to add it`
      );
    if (
      real &&
      s.id === 'fault-pattern' &&
      istaXamlOn('fault-pattern') &&
      (await istaXamlFaultPattern(host, { car, chassis, data }))
    )
      return;
    // ISTA's own tree if shipped, else the extract's tree.
    const which = {
      'function-structure': 'function',
      'component-structure': 'component',
    }[s.id];
    const trees =
      real && which && istaXamlOn('browse')
        ? await istaProbe(() => istaInfoTreeLoad(chassis))
        : null;
    if (!host.isConnected) return;
    const src =
      trees && (trees.trees[which] || []).length
        ? istaInfoSource(
            trees,
            which,
            await istaCarRuleCheck(car, chassis),
            chassis
          )
        : istaDiagSource(data, (d) => istaDiagBody(chassis, d));
    if (!host.isConnected) return;
    istaBrowse(host, src, `diag-${s.id}`, {
      emptyTitle: s.label,
      // Only the function structure offers Add to test plan.
      shell: {
        car,
        chassis,
        types: ISTA_INFO_TYPES.default,
        plan: s.id === 'function-structure',
      },
    });
    return;
  }

  // ---- Troubleshooting / Text Search ----
  if (s.page === 'diag-search') {
    istaRealStatus({ items: [{ k: 'Hits:', v: '0 / 0' }] });
    istaBottomBar('diag-search', {});
    const [fp, fn, cp] = await Promise.all([
      istaProbe(() => istaDiagLoad(chassis, 'fault-pattern', car)),
      istaProbe(() => istaDiagLoad(chassis, 'function-structure', car)),
      istaProbe(() => istaDiagLoad(chassis, 'component-structure', car)),
    ]);
    if (!host.isConnected) return;
    if (!fp && !fn && !cp)
      return istaPageGrey(
        host,
        s.label,
        `no diagnosis structures ship for ${chassis || 'this vehicle'} in ` +
          `this build: run tools/ista/diag_structure_extract.py to add them`
      );
    if (
      real &&
      istaXamlOn('diag-search') &&
      (await istaXamlDiagSearch(host, {
        data: {
          'fault-pattern': fp,
          'function-structure': fn,
          'component-structure': cp,
        },
        open: (hit) => istaOpenDiagDoc(chassis, hit.doc),
        loadBodies: () => istaDiagBodies(chassis),
      }))
    )
      return;
    istaDiagSearch(host, {
      data: {
        'fault-pattern': fp,
        'function-structure': fn,
        'component-structure': cp,
      },
      onCount: (n) => {
        istaRealStatus({ items: [{ k: 'Hits:', v: `${n} / ${n}` }] });
        istaBottomBar('diag-search', {
          search: () => host._istaSearch && host._istaSearch.run(),
        });
      },
      onOpen: (hit) => istaOpenDiagDoc(chassis, hit.doc),
      loadBodies: () => istaDiagBodies(chassis),
    });
    istaBottomBar('diag-search', {
      search: () => host._istaSearch && host._istaSearch.run(),
    });
    return;
  }

  // ---- Service plan ----
  if (s.page === 'plan') {
    let picked = null;
    const plan = s.id === 'test-plan';
    if (
      real &&
      plan &&
      istaXamlOn('test-plan') &&
      (await istaXamlTestPlan(host, { car, chassis }))
    )
      return;
    if (
      real &&
      s.id === 'hit-list' &&
      istaXamlOn('hit-list') &&
      (await istaXamlHitList(host, { car, chassis }))
    )
      return;
    const draw = async () => {
      const groups = await istaPlanGroups(s.id, car);
      if (!host.isConnected) return;
      const flat = istaPageServicePlan(host, {
        groups,
        state: plan,
        sortable: plan,
        desc: !!istaState.planDesc,
        onSort: plan
          ? () => {
              istaState.planDesc = !istaState.planDesc;
              draw();
            }
          : null,
        empty:
          s.id === 'hit-list'
            ? 'No fault has been read on this vehicle yet, so nothing points ' +
              'at a procedure.'
            : plan
              ? 'Nothing has been calculated into the test plan for this ' +
                'vehicle yet. Pick a fault on Fault memory and press ' +
                'Calculate test plan.'
              : 'Programming is not offered by this build.',
        onPick: (r) => {
          picked = r;
          bar();
        },
        onOpen: (r) => open(r),
      });
      istaRealStatus({
        items: [{ k: 'Hits:', v: `${flat.length} / ${flat.length}` }],
        legend: plan
          ? [
              { cls: 'none', label: 'not called' },
              { cls: 'ok', label: 'performed' },
              { cls: 'warn', label: 'minimized' },
              { cls: 'bad', label: 'canceled' },
              { cls: 'blue', label: 'suspected' },
            ]
          : null,
      });
      bar();
    };
    // A plan row opens its test module; a hit-list row only its document.
    const open = (r) =>
      plan ? istaOpenPlanRow(r, car, chassis, draw) : istaOpenPlanDoc(r);
    const bar = () =>
      istaBottomBar('hit-list', {
        back: () => showIsta('information', 'details', null),
        display: picked ? () => open(picked) : null,
      });
    await draw();
    return;
  }

  // ---- Vehicle information / Control unit tree ----
  if (s.page === 'tree') {
    // ISTA's own tree if shipped, else the app's bus map.
    if (
      real &&
      istaXamlOn('tree') &&
      (await istaXamlTree(host, { car, chassis }))
    )
      return;
    await istaOpen({
      label: s.label,
      _call: () => showEcuTreeChassis(chassis, car ? car.id : null),
    });
    if (!real) return;
    const slots = await istaLoadSlots(chassis, car);
    const faults = slots.reduce((a, x) => a + x.faults, 0);
    const read = slots.some((x) => x.state !== 'unread');
    let picked = null;
    const bar = () =>
      istaTestRun
        ? istaBottomBar('unit-list-busy', {
            cancel: () => istaTestCancel(),
          })
        : istaBottomBar('unit-list', {
            'vehicle-test': () => istaOpenVehicleTest(),
            'ecu-functions': picked
              ? () => istaOpenEcuWindow(picked.slot, picked.box, chassis)
              : null,
            'display-faults': () =>
              istaGo('management', 'troubleshooting', 'fault-memory'),
          });
    istaRealStatus({
      items: [
        { k: 'Fault memory', v: read ? String(faults) : 'Unknown' },
        ...(istaTestRun
          ? [{ k: 'Vehicle test', v: istaTestPhase() }]
          : istaTestError
            ? [{ k: 'Vehicle test', v: istaTestError }]
            : []),
      ],
      legend: [
        { cls: 'ok', label: 'ECU without fault memory' },
        { cls: 'warn', label: 'ECU with fault memory' },
        { cls: 'bad', label: 'ECU not responding' },
        { cls: 'blue', label: 'ECU with programming abort' },
      ],
    });
    bar();
    istaTreeBind(slots, chassis, (p) => {
      picked = p;
      bar();
    });
    return;
  }

  // ---- Vehicle information / Control unit list ----
  if (s.page === 'unit-list') {
    let picked = null;
    if (
      real &&
      istaXamlOn('unit-list') &&
      (await istaXamlUnitList(host, { car, chassis }))
    )
      return;
    const slots = await istaLoadSlots(chassis, car);
    if (!host.isConnected) return;
    const faults = slots.reduce((a, x) => a + x.faults, 0);
    const read = slots.some((x) => x.state !== 'unread');
    const bar = () =>
      istaTestRun
        ? istaBottomBar('unit-list-busy', {
            cancel: () => istaTestCancel(),
          })
        : istaBottomBar('unit-list', {
            'vehicle-test': () => istaOpenVehicleTest(),
            'ecu-functions': picked
              ? () => istaOpenEcuWindow(picked, null, chassis)
              : null,
            'display-faults': () =>
              istaGo('management', 'troubleshooting', 'fault-memory'),
          });
    istaPageUnitList(host, {
      slots,
      onPick: (x) => {
        picked = x;
        bar();
      },
    });
    istaRealStatus({
      items: [
        { k: 'Fault memory:', v: read ? String(faults) : 'Unknown' },
        ...(istaTestRun
          ? [{ k: 'Vehicle test:', v: istaTestPhase() }]
          : istaTestError
            ? [{ k: 'Vehicle test:', v: istaTestError }]
            : []),
      ],
      legend: [
        { cls: 'ok', label: 'ECU without fault memory' },
        { cls: 'warn', label: 'ECU with fault memory' },
        { cls: 'bad', label: 'ECU not responding' },
        { cls: 'dim', label: 'ECU not read' },
      ],
    });
    bar();
    return;
  }

  // ---- Operations / New / Basic Features ----
  if (s.page === 'basic') {
    istaRealStatus({ items: [] });
    istaBottomBar('basic', {});
    const ok = await istaProbe(() =>
      typeof istaBasicPresent === 'function' ? istaBasicPresent() : false
    );
    if (!host.isConnected) return;
    if (!ok)
      return istaPageGrey(
        host,
        s.label,
        "BMW's characteristic tree is not in this build, so a vehicle " +
          'cannot be described feature by feature here'
      );
    if (real && istaXamlOn('basic') && (await istaXamlBasic(host))) return;
    istaPageBasic(host, {
      onChange: (n, row) => {
        istaRealStatus({ items: [{ k: 'Hits:', v: `${n} / ${n}` }] });
        istaBottomBar('basic', {
          // Open only once exactly one vehicle matches.
          'open-operation': n === 1 && row ? () => istaOpenBasic(row) : null,
        });
      },
    });
    return;
  }

  if (s.page === 'readout') {
    if (real && istaXamlOn('readout') && (await istaXamlReadout(host))) return;
    istaRealStatus(real ? { items: [] } : null);
    // Both buttons read the car, so they need a cable.
    const armReadout = (cable) =>
      istaBottomBar('readout', {
        cancel: () => istaGo('operations', 'new', 'vin'),
        'ident-only': cable
          ? () => istaGo('information', 'details', null)
          : null,
        // Complete identification is the vehicle test.
        'ident-full': cable ? () => istaOpenVehicleTest() : null,
      });
    if (real) armReadout(false);
    await istaPageReadout(host, { onCable: real ? armReadout : null });
    return;
  }

  if (s.page === 'active') {
    if (
      real &&
      istaXamlOn('active') &&
      (await istaXamlActive(host, { car, chassis }))
    )
      return;
    if (real) {
      istaRealStatus({ items: [] });
      istaBottomBar('none');
    }
    return istaPageActive(host, car, chassis);
  }

  // ---- ISTA's own trees: Product structure and the Workshop tabs ----
  // Falls through to the app's pages without trees for the chassis.
  const infoTree =
    s.page === 'infotree'
      ? { tree: s.tree, types: s.types }
      : s.page === 'repair' && s.id === 'product-structure'
        ? { tree: 'product', types: 'default' }
        : null;
  if (infoTree && real && istaXamlOn('browse')) {
    const data = await istaProbe(() => istaInfoTreeLoad(chassis));
    if (!host.isConnected) return;
    if (data && (data.trees[infoTree.tree] || []).length) {
      istaRealStatus({ items: [{ k: 'Hits:', v: '0 / 0' }] });
      const holds = await istaCarRuleCheck(car, chassis);
      if (!host.isConnected) return;
      const src = istaInfoSource(data, infoTree.tree, holds, chassis);
      istaBrowse(host, src, `info-${s.id}`, {
        emptyTitle: s.label,
        shell: { car, chassis, types: ISTA_INFO_TYPES[infoTree.types] },
      });
      return;
    }
  }
  if (s.page === 'infotree') {
    if (!real) return showTechData(host, car, chassis);
    istaRealStatus({ items: [{ k: 'Filter:', v: 'Default' }] });
    await showTechData(host, car, chassis);
    if (!host.isConnected) return;
    istaBottomBar('techdata', { filters: () => istaTechDataFilter(host) });
    return;
  }

  if (s.page === 'repair') {
    if (real) {
      istaRealStatus({ items: [{ k: 'Hits:', v: '0 / 0' }] });
      istaBottomBar('product-structure', {});
    }
    if (typeof showRepair !== 'function') {
      const why = 'the repair document browser did not ship in this build';
      if (real) return istaPageGrey(host, s.label, why);
      host.innerHTML =
        `<div class="ista-page"><h2 class="ista-page-title">${esc(s.label)}` +
        `</h2><div class="ista-none-box">${esc(why)}</div></div>`;
      return;
    }
    return showRepair(host, car, chassis, s.id);
  }

  if (s.page === 'details') {
    if (!real) return istaShowDetails(host, car, chassis);
    if (
      istaXamlOn('details') &&
      (await istaXamlDetails(host, { car, chassis }))
    )
      return;
    istaRealStatus({ items: [] });
    istaBottomBar('details', {
      'vehicle-test': () => istaOpenVehicleTest(),
      'info-search': () =>
        istaGo('management', 'troubleshooting', 'text-search'),
    });
    // Nothing is read from the car here.
    istaRealDetails(host, car, istaState.etk, {});
    return;
  }

  if (s.page === 'equipment') {
    if (!real) return istaShowEquipment(host, car, chassis);
    istaRealStatus({ items: [] });
    istaBottomBar('equipment', {
      'show-test': () => istaGo('information', 'tree', null),
      'info-search': () =>
        istaGo('management', 'troubleshooting', 'text-search'),
    });
    istaRealEquipment(host, [], null);
    const got = await istaProbe(async () => {
      if (typeof readIdentityCodes !== 'function') return null;
      if (typeof loadTables === 'function') await loadTables();
      if (typeof loadSaNames === 'function') await loadSaNames();
      return readIdentityCodes(chassis);
    });
    if (!host.isConnected) return;
    const codes = (got && got.codes) || [];
    // Save the codes on the car for later rule checks.
    if (codes.length) {
      await istaSaveEquipment(car, chassis, istaOrderWords(got));
      if (!host.isConnected) return;
    }
    const date = car && car.prod ? Number(String(car.prod).padEnd(8, '0')) : 0;
    const names =
      typeof VehicleIdentity === 'object' &&
      VehicleIdentity &&
      typeof VehicleIdentity.saName === 'function'
        ? VehicleIdentity.saName
        : null;
    istaRealEquipment(host, codes, (c) => (names ? names(c, date) || '' : ''));
    if (!codes.length)
      istaReadOnCable(host.querySelector('.ireq'), () => istaDrawPage(s, host));
    return;
  }

  if (s.page === 'techdata') {
    if (!real) return showTechData(host, car, chassis);
    istaRealStatus({ items: [{ k: 'Filter:', v: 'Default' }] });
    await showTechData(host, car, chassis);
    if (!host.isConnected) return;
    // Reaches the Show all checkbox the skin hides.
    istaBottomBar('techdata', {
      filters: () => istaTechDataFilter(host),
    });
    return;
  }
}

/**
 * Run a service routine, and close its row so coming back does not run it again.
 * @param {object} hit - the routine's service index entry
 * @param {string} chassis
 * @returns {void}
 */
function istaRunService(hit, chassis) {
  const state = istaState.browse && istaState.browse.service;
  if (state) state.doc = null;
  if (typeof serviceRunHit === 'function') serviceRunHit(hit, chassis);
}

/**
 * The modern skin's VIN page.
 * @param {HTMLElement} host - where to draw
 * @returns {void}
 */
function istaPageVinModern(host) {
  host.innerHTML =
    `<div class="ista-page"><h2 class="ista-page-title">New operation</h2>` +
    `<p class="ista-page-note">Pick the vehicle to work on.</p>` +
    `<div class="ista-none-box">Use the vehicle picker in the banner ` +
    `above, or switch Settings to the Classic layout for the full start ` +
    `page.</div></div>`;
}

/**
 * Open a vehicle by Garage pick or typed VIN, then show its details.
 * @param {object|null} car - the picked GarageCar, or null
 * @param {string} vin - what was in the box
 * @returns {Promise<void>}
 */
async function istaOpenOperation(car, vin) {
  let use = car;
  const v = String(vin || '')
    .trim()
    .toUpperCase();
  if (!use && v) {
    if (typeof garageFindByVin === 'function') use = garageFindByVin(v) || null;
    if (!use) {
      const etk = await istaProbe(() =>
        typeof viEtkDecode === 'function' ? viEtkDecode(v) : null
      );
      if (!etk) {
        if (typeof toast === 'function')
          toast(
            `The parts index has no single vehicle for ${v}. ` +
              `Add the car in the Garage first.`
          );
        return;
      }
      if (typeof garageAddCar === 'function')
        use = garageAddCar({
          vin: v,
          chassis: etk.chassis,
          model: etk.model,
          body: etk.body,
          motor: etk.motor,
          prod: String(etk.prod || ''),
        });
    }
  }
  if (!use) return;
  istaSetCar(use);
  return istaGo('information', 'details', null);
}

/**
 * Redraw the current page in place.
 * @returns {Promise<void>}
 */
function istaRedraw() {
  return showIsta(istaState.tab, istaState.sub, istaState.sub3);
}

/**
 * Recolour the control units in place, without rebuilding the page.
 * @param {object[]} slots - the slots as they stand now
 * @returns {void}
 */
function istaPaintStates(slots) {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('view');
  if (!host) return;
  host.querySelectorAll('.tree-box').forEach((el) => {
    const slot = istaSlotAtBox(slots, el.getAttribute('data-key') || '');
    const state = (slot && slot.state) || 'unread';
    for (const c of ['ok', 'faults', 'silent', 'unread'])
      el.classList.toggle(`tree-${c}`, c === state);
  });
  const bar = host.querySelector('.tree-progress');
  if (bar) {
    const live = istaTestLive();
    bar.hidden = !live;
    if (live) {
      // Count answers from the running pass; identification leaves slots 'unread'.
      const r = live.phase === 'faults' ? live.faults : live.ident;
      const done =
        ((r && r.modules) || []).length + ((r && r.silent) || []).length;
      const total = (slots || []).length;
      const pct = total ? Math.min(100, Math.round((100 * done) / total)) : 0;
      if (bar.firstElementChild) bar.firstElementChild.style.width = `${pct}%`;
      bar.title =
        `${done} of about ${total} control units, ` +
        (live.phase === 'faults' ? 'fault memories' : 'identification');
    }
  }
  // Match list rows by slot, not index: the sort order changes as states do.
  const rows = host.querySelectorAll('.irunits tbody tr');
  if (rows.length) {
    const byId = new Map((slots || []).map((s) => [String(s.id || ''), s]));
    rows.forEach((tr) => {
      const dot = tr.querySelector('.irstate i');
      const slot = byId.get(String(tr.getAttribute('data-slot') || ''));
      if (dot && slot)
        dot.className =
          (typeof ISTA_STATE_CLASS !== 'undefined' &&
            ISTA_STATE_CLASS[slot.state]) ||
          'dim';
    });
  }
}

/**
 * Show the ISTA shell.
 * @param {string} [tab] - the tab to open
 * @param {string|null} [sub] - the sub-tab on it
 * @param {string|null} [sub3] - the level-3 tab on that
 * @param {string|null} [carId] - a car id from the route
 * @returns {Promise<void>}
 */
async function showIsta(tab, sub, sub3, carId) {
  if (typeof cancelSweep === 'function') cancelSweep();
  if (!istaState.car && !istaState.chassis) istaRestoreCar(carId);
  else if (carId) istaRestoreCar(carId);
  else if (istaState.car && typeof garageCar === 'function') {
    // Pick up what other screens saved on the car.
    const now = garageCar(istaState.car.id);
    if (now && now.vin !== istaState.car.vin) istaSetCar(now);
    else if (now) istaState.car = now;
  }
  istaState.tab = istaTab(tab) ? tab : ISTA_HOME_TAB;
  const firstSub = (istaFirstSub(istaState.tab) || {}).id || null;
  istaState.sub = istaSub(istaState.tab, sub) ? sub : firstSub;
  const first3 = istaState.sub
    ? (istaFirstSub3(istaState.tab, istaState.sub) || {}).id || null
    : null;
  istaState.sub3 =
    istaState.sub && istaSub3(istaState.tab, istaState.sub, sub3)
      ? sub3
      : first3;

  lastScreen = () => showIsta(istaState.tab, istaState.sub, istaState.sub3);
  // Keep the router from tearing the shell down during setCrumbs.
  istaOpeningSet(true);
  try {
    setCrumbs([
      { label: 'Vehicles', fn: showChassis },
      { label: 'Workshop', fn: () => showIsta(ISTA_HOME_TAB, null, null) },
      { label: (istaTab(istaState.tab) || {}).label || istaState.tab },
    ]);
  } finally {
    istaOpeningSet(false);
  }
  const mine = screenOwner();
  istaChromeShow(); // After setCrumbs, which clears the body classes.
  istaPaintChrome();
  istaRouteStamp();
  sbLeft.textContent = 'workshop';
  sbRight.textContent = istaChassis() || 'no vehicle';

  const real = istaSkinOn();
  const printAction = {
    key: 'p',
    label: 'Print',
    kind: 'print',
    fn: () => window.print(),
  };
  const homeAction = {
    key: 'Escape',
    keyLabel: 'Esc',
    label: 'Back',
    kind: 'back',
    fn: () => {
      istaChromeHide();
      if (typeof showApps === 'function') showApps();
      else showChassis();
    },
  };

  const s = istaLeaf(istaState.tab, istaState.sub, istaState.sub3);
  if (!s) {
    view.innerHTML = '';
    setActions([printAction, homeAction]);
    if (real) {
      istaRealStatus({ items: [] });
      istaBottomBar('none');
      istaPageGrey(
        view,
        (istaTab(istaState.tab) || {}).label || istaState.tab,
        istaState.tab === 'favourites'
          ? 'Nothing pinned yet. The star on a sub-tab pins it here.'
          : 'Nothing here yet.'
      );
    } else {
      await istaHome(view, istaState.tab);
    }
    return;
  }

  const state = await istaSubReady(s);
  // Another screen took over while the probe ran.
  if (!mine()) return;

  if (!state.ok) {
    view.innerHTML = '';
    setActions([printAction, homeAction]);
    if (real) {
      istaRealStatus({ items: [] });
      // A greyed tab shows its buttons disabled, and its layout if it has one.
      istaBottomBar(s.id);
      const shape = ISTA_GREY_SHAPES[s.id] || null;
      istaPageGrey(view, s.label, state.why, shape);
    } else {
      view.innerHTML =
        `<div class="ista-page"><h2 class="ista-page-title">${esc(
          s.label
        )}</h2>` + `<div class="ista-none-box">${esc(state.why)}</div></div>`;
    }
    return;
  }

  if (s.page) {
    view.innerHTML = '';
    setActions([printAction, homeAction]);
    const host = document.createElement('div');
    view.appendChild(host);
    await istaDrawPage(s, host);
    return;
  }

  await istaOpen(s);
}

/**
 * Layouts greyed tabs draw under their reason.
 * @type {Object<string, object>}
 */
const ISTA_GREY_SHAPES = {
  before: { cols: ['Abbreviation', 'Control unit name', 'Replaced'] },
  after: { cols: ['Abbreviation', 'Control unit name', 'Replaced'] },
  retrofit: {
    cols: ['Description', 'Selection'],
    attention:
      'For a change of control unit (installation or exchange), also ' +
      "select the relevant control unit via the 'After Replacement' button.",
  },
  conversion: { cols: ['Description', 'Selection'] },
  removal: { cols: ['Description', 'Selection'] },
  immediate: { cols: ['Description', 'Selection'] },
  comfort: {
    attention:
      'Programming is not offered by this build: flashing a module can ' +
      'brick it.',
  },
  advanced: {
    attention:
      'Programming is not offered by this build: flashing a module can ' +
      'brick it.',
  },
  additional: {
    attention:
      'Programming is not offered by this build: flashing a module can ' +
      'brick it.',
  },
  'test-plan': { cols: ['Type', 'Title', 'State', 'Priority'] },
  'programming-plan': { cols: ['Type', 'Title', 'State', 'Priority'] },
  'fault-pattern': { cols: ['Hits', 'Search terms'] },
};

// ---- modern skin home ----

/**
 * The modern skin's home: one card per tab, listing its sub-tabs.
 * @param {HTMLElement} host - where to draw
 * @param {string} [onlyTab] - draw just this tab's card
 * @returns {Promise<void>}
 */
async function istaHome(host, onlyTab) {
  const chassis = istaChassis();
  const show = onlyTab ? ISTA_TABS.filter((t) => t.id === onlyTab) : ISTA_TABS;
  host.innerHTML =
    `<div class="ista-home">` +
    (onlyTab
      ? ''
      : `<p class="ista-home-note">${
          chassis
            ? `ISTA on ${esc(
                typeof dispChassis === 'function'
                  ? dispChassis(chassis)
                  : chassis
              )}.`
            : `Pick a vehicle in the banner above to begin.`
        }</p>`) +
    `<div class="ista-home-grid"></div></div>`;
  const grid = host.querySelector('.ista-home-grid');

  for (const t of show) {
    const subs = istaSubsOf(t.id);
    const card = document.createElement('section');
    card.className = 'ista-card';
    card.innerHTML =
      `<h2 class="ista-card-title">${esc(
        String(t.label).replace(/\n/g, ' ')
      )}</h2>` +
      (t.desc ? `<p class="ista-card-desc">${esc(t.desc)}</p>` : '') +
      `<div class="ista-card-rows"></div>`;
    const rows = card.querySelector('.ista-card-rows');
    if (!subs.length) {
      rows.innerHTML = `<div class="ista-row-none">${
        t.id === 'favourites'
          ? 'Nothing pinned yet. The star beside a sub-tab pins it here.'
          : 'Nothing here yet.'
      }</div>`;
    }
    for (const s of subs) {
      const owner = s._tab || t.id;
      const leaf = s.subs3 ? istaFirstSub3(owner, s.id) || s : s;
      const state = await istaSubReady(leaf);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'ista-row' + (state.ok ? '' : ' ista-row-off');
      row.innerHTML =
        `<span class="ista-row-label">${esc(s.label)}</span>` +
        `<span class="ista-row-desc">${esc(
          state.ok ? s.desc || leaf.desc || '' : state.why
        )}</span>` +
        `<span class="ista-row-arrow">${state.ok ? '→' : ''}</span>`;
      if (state.ok) row.onclick = () => istaGo(owner, s.id, null);
      else row.disabled = true;
      rows.appendChild(row);
    }
    grid.appendChild(card);
  }
}

if (typeof window !== 'undefined') {
  window.showIsta = showIsta;
  window.istaOpenFaultMemory = istaOpenFaultMemory;
  window.istaOpenVehicleTest = istaOpenVehicleTest;
  window.istaOpenIdentScan = istaOpenIdentScan;
  window.istaOpenService = istaOpenService;
  window.istaOpenServiceResets = istaOpenServiceResets;
  window.istaOpenTree = istaOpenTree;
  window.istaOpenHistory = istaOpenHistory;
  window.istaOpenLatestReport = istaOpenLatestReport;
  window.istaOpenCoding = istaOpenCoding;
  window.istaOpenModules = istaOpenModules;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ISTA_CAR_KEY,
    ISTA_CHASSIS_KEY,
    ISTA_GREY_SHAPES,
    istaState,
    istaChassis,
    istaSetCar,
    istaRestoreCar,
    istaSubReady,
    istaRouteStamp,
    istaOpenOperation,
    istaOrderWords,
    showIsta,
  };
}
