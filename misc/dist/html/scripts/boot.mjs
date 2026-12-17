import { startEditor } from './editor.mjs';

function bootEditor() {
  if (window.crossOriginIsolated) {
    // Isolated: clear the loop guard so a later non-isolated load in this tab (e.g. a hard
    // refresh, which bypasses the service worker) can reload into isolation again.
    try {
      sessionStorage.removeItem('coiReload');
    } catch (e) { /* ignore */ }
    startEditor();
    return;
  }
  if (!('serviceWorker' in navigator)) {
    startEditor();
    return;
  }

  // Not isolated yet: the service worker supplies COOP/COEP once it controls the page.
  // Reload when it takes control, and don't start the (threaded) engine before then.
  // The sessionStorage flag guards against reload loops.
  let alreadyReloaded = false;
  try {
    alreadyReloaded = !!sessionStorage.getItem('coiReload');
    sessionStorage.setItem('coiReload', '1');
  } catch (e) {
    alreadyReloaded = true; // Can't guard against loops, so don't reload.
  }
  if (alreadyReloaded) {
    startEditor();
    return;
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  navigator.serviceWorker.ready.then((reg) => {
    if (navigator.serviceWorker.controller) {
      location.reload();
    } else {
      reg.active?.postMessage('claim');
    }
  });
  // If the worker never activates (install failure, blocked in private mode), don't hang:
  // start anyway. A threaded build will then report its own isolation error.
  setTimeout(() => {
    if (!window.crossOriginIsolated) {
      startEditor();
    }
  }, 10000);
}

function notifyUpdate(sw) {
  // A new build was deployed. The waiting worker only takes over once every tab is closed, so switch now.
  sw.postMessage('update');
}

window.addEventListener('DOMContentLoaded', () => {
  if (!('serviceWorker' in navigator)) {
    return;
  }
  navigator.serviceWorker.register('service.worker.js').then((reg) => {
    if (reg.waiting) {
      notifyUpdate(reg.waiting);
    }
    reg.addEventListener('updatefound', () => {
      const update = reg.installing;
      update.addEventListener('statechange', () => {
        if (update.state === 'installed') {
          // It's a new install, claim and perform aggressive caching.
          if (!reg.active) {
            update.postMessage('claim');
          } else {
            notifyUpdate(update);
          }
        }
      });
    });
  }).catch((e) => console.error('Error while registering service worker:', e));
});

// Module scripts are deferred, so the DOM is already parsed here: start immediately
// instead of waiting for the `load` event (which waits on fonts and other subresources).
bootEditor();
