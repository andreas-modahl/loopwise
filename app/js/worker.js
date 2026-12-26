/*
 * Loopwise worker: text in, garment out, off the main thread. The protocol lives in KNIT._createHost (layout.js),
 * which the page uses directly when it is not allowed to start a worker.
 */
'use strict';
(function () {
  // A worker started from a blob has no folder of its own, so the page passes one along.
  const base = self.KNIT_BASE || '';
  importScripts(base + 'language.js', base + 'machine.js', base + 'layout.js');
  const handle = self.KNIT._createHost((message, transfer) => self.postMessage(message, transfer || []), 30);
  self.onmessage = e => handle(e.data);
  self.postMessage({ type: 'ready' });
})();
