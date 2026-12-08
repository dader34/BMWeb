/**
 * @file Wires up the web shim: locks the bus, publishes it on window and
 * installs the fetch shim. Loads after every other core/webshim/ file.
 */

/** Forget the car's sessions and resolved variants before the bus disconnects. */
function forgetCar() {
  forgetSessions();
  forgetResolvedVariants();
}

lockBus(webBus, forgetCar);

if (typeof window !== 'undefined') {
  window.webBus = webBus;
  window.withBusLock = withBusLock;
  window.webClaimBus = webClaimBus;
  window.webBusClaimedBy = webBusClaimedBy;
  window.webBusRawExchange = webBusRawExchange;
  window.webBusOnDisconnect = webBusOnDisconnect;
  // Inside the Workspace page: hide chrome the shell already shows.
  if (busShell && document.body) document.body.classList.add('pane');
  window.installWebShim = installWebShim;
  window.webResolveVariant = webResolveVariant;
  window.webResolveVariantLast = webResolveVariantLast;
  // Coding write; refuses without opts.confirmed.
  window.webWriteCoding = webWriteCoding;
  window.webReadCoding = webReadCoding;
  window.webCodingReadJob = webCodingReadJob;
  window.webCodingBlockProven = webCodingBlockProven;
  installWebShim();
}
