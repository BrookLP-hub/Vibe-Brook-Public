'use strict';

module.exports = function createXboxLock(logFn) {
  const log = typeof logFn === 'function' ? logFn : function () {};
  const queue = [];
  let owner = null;

  function releaseFunction(expectedOwner) {
    let released = false;
    return function release() {
      if (released) return;
      released = true;
      if (owner !== expectedOwner) return;
      const next = queue.shift();
      if (next) {
        owner = next.owner;
        log('[xbox-lock] ' + expectedOwner + ' freigegeben; ' + owner + ' erhält Zugriff');
        next.resolve(releaseFunction(next.owner));
      } else {
        owner = null;
        log('[xbox-lock] ' + expectedOwner + ' freigegeben');
      }
    };
  }

  function acquire(nextOwner) {
    const name = String(nextOwner || 'unknown');
    if (!owner && queue.length === 0) {
      owner = name;
      log('[xbox-lock] Zugriff erteilt: ' + owner);
      return Promise.resolve(releaseFunction(owner));
    }

    log('[xbox-lock] ' + name + ' wartet; Besitzer: ' + owner + ', Warteschlange: ' + queue.length);
    return new Promise(function (resolve) {
      queue.push({ owner: name, resolve: resolve });
    });
  }

  return {
    acquire: acquire,
    status: function () {
      return { owner: owner, queued: queue.map(function (entry) { return entry.owner; }) };
    }
  };
};
