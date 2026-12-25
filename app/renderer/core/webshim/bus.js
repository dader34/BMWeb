/**
 * @file The one bus instance this host drives, and the lock that serialises
 * everything that touches it.
 */
/* exported webBus, withBusLock, webBusRawExchange, lockBus, webClaimBus, webBusClaimedBy, webBusOnDisconnect, busShell */

/**
 * The same-origin window that holds the cable when this document is a pane;
 * its bus and lock are shared.
 * @type {Window|null}
 */
const busShell = (() => {
  if (typeof window === 'undefined') return null;
  for (const w of [window.parent, window.opener]) {
    try {
      if (w && w !== window && w.webBus && typeof w.withBusLock === 'function')
        return w;
    } catch {
      /* cross-origin */
    }
  }
  return null;
})();
/**
 * The bus: the shell's when this document is a pane, else its own.
 * @type {WebSerialBus}
 */
const webBus = busShell ? busShell.webBus : new WebSerialBus();

/**
 * The tail of the bus queue.
 * @type {Promise<void>}
 */
let busChain = Promise.resolve();

/**
 * Run one wire operation at a time; every entry point to the wire queues here.
 * @template T
 * @param {() => Promise<T>|T} fn
 * @returns {Promise<T>}
 */
function withBusLock(fn) {
  if (busShell) return busShell.withBusLock(fn);
  if (busClaim) return Promise.reject(busClaimedError());
  // The cable may have been claimed while this waited in the queue.
  const start = () => {
    if (busClaim) throw busClaimedError();
    return fn();
  };
  const run = busChain.then(start, start);
  busChain = run.then(
    () => {},
    () => {}
  );
  return run;
}

/**
 * Who holds the whole cable (a flash), if anyone.
 * @type {{owner: string}|null}
 */
let busClaim = null;

/** @returns {Error} The refusal while the cable is claimed. */
function busClaimedError() {
  const e = new Error(
    `the cable is busy: ${busClaim.owner} is programming a module; wait for it to finish`
  );
  e.busClaimed = true;
  return e;
}

/** @returns {string|null} Who holds the cable. */
function webBusClaimedBy() {
  if (busShell) return busShell.webBusClaimedBy();
  return busClaim ? busClaim.owner : null;
}

/**
 * Take the whole cable for one long job (a flash); all other wire use is
 * refused until release, except the control-line poll.
 * @param {string} owner - Named in the refusal others get.
 * @returns {Promise<{exchange: (out: ArrayLike<number>, comm: CommParams) =>
 *   Promise<number[]>, release: () => void}>}
 * @throws {Error} When the cable is already claimed.
 */
async function webClaimBus(owner) {
  if (busShell) return busShell.webClaimBus(owner);
  await withBusLock(() => {
    if (busClaim) throw busClaimedError();
    busClaim = { owner };
  });
  const claim = busClaim;
  return {
    exchange: (out, comm) => {
      if (busClaim !== claim) throw new Error('the cable claim was released');
      return webBusRawExchange(out, comm);
    },
    release: () => {
      if (busClaim === claim) busClaim = null;
    },
  };
}

/**
 * The bus's exchange before the lock wrapped it.
 * @type {((out: ArrayLike<number>, comm: CommParams) => Promise<number[]>)|null}
 */
let busRawExchange = null;

/**
 * The unlocked exchange, for a caller that already holds the bus lock.
 * @param {ArrayLike<number>} out - The request without its checksum.
 * @param {CommParams} comm
 * @returns {Promise<number[]>} The answer frame.
 * @throws {Error} When lockBus has not run yet.
 */
function webBusRawExchange(out, comm) {
  if (busShell) return busShell.webBusRawExchange(out, comm);
  const pa = busPasoftOnly();
  if (pa) return Promise.reject(pa);
  if (!busRawExchange) throw new Error('bus not initialised');
  return busRawExchange(out, comm);
}

/**
 * The refusal while the PA Soft cable, which cannot carry job telegrams, is the only cable.
 * @returns {Error|null}
 */
function busPasoftOnly() {
  if (webBus.connected || typeof pasoftBusRefusal !== 'function') return null;
  return pasoftBusRefusal();
}

/**
 * The panes' hooks to run when the cable drops.
 * @type {(() => void)[]}
 */
const busDisconnectHooks = [];
/**
 * Run `fn` before this document's cable disconnects.
 * @param {() => void} fn
 */
function webBusOnDisconnect(fn) {
  busDisconnectHooks.push(fn);
}
/**
 * Wrap the bus's wire entry points in the lock, and forget the car's
 * sessions before the wire drops.
 * @param {WebSerialBus} bus - wrapped in place
 * @param {() => void} onDisconnect - Forgets everything known about the car.
 */
function lockBus(bus, onDisconnect) {
  if (busShell) {
    busShell.webBusOnDisconnect(onDisconnect);
    return;
  }
  const raw = {
    disconnect: bus.disconnect.bind(bus),
    exchange: bus.exchange.bind(bus),
    connect: bus.connect.bind(bus),
    readState: bus.readState ? bus.readState.bind(bus) : null,
  };
  bus.disconnect = async (...a) => {
    // Never disconnect under a running flash.
    if (busClaim) throw busClaimedError();
    onDisconnect();
    for (const fn of busDisconnectHooks) {
      try {
        fn();
      } catch {
        /* a pane that has gone */
      }
    }
    return withBusLock(() => raw.disconnect(...a));
  };
  bus.exchange = (...a) => {
    const pa = busPasoftOnly();
    if (pa) return Promise.reject(pa);
    return withBusLock(() => raw.exchange(...a));
  };
  busRawExchange = (...a) => raw.exchange(...a);
  bus.connect = (...a) => withBusLock(() => raw.connect(...a));
  if (raw.readState) {
    // Modem lines only, so it runs beside a claim.
    bus.readState = (...a) =>
      busClaim ? raw.readState(...a) : withBusLock(() => raw.readState(...a));
  }
}
