'use strict';

// Keep the saved choice separate from current Windows state. Reads that throw
// or return incomplete data are unknown, not confirmation of either state.
function matchesLoginItem(settings, name, args, requested) {
  if (!settings || !Array.isArray(settings.launchItems) || typeof settings.executableWillLaunchAtLogin !== 'boolean') return null;
  const named = settings.launchItems.filter(i => i && i.scope === 'user' && i.name === name);
  const effective = settings.executableWillLaunchAtLogin;
  return { effective, verified: requested
    ? effective && named.length === 1 && named[0].enabled === true && JSON.stringify(named[0].args) === JSON.stringify(args)
    : !effective && named.length === 0 };
}

function createAutostartRepair({ apply, read, cleanup, name, args, warn = () => {} }) {
  let queue = Promise.resolve();
  return function reconcile(requested) {
    const run = queue.then(async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await cleanup();
          await apply(requested);
        } catch (_) { /* Read back independently. */ }
        let status = null;
        try { status = matchesLoginItem(await read(), name, args, requested); } catch (_) {}
        if (status?.verified) return { requested, effective: status.effective, ok: true };
        if (attempt === 1) {
          warn('Could not verify the requested Windows startup state; will retry on next launch.');
          return { requested, effective: status?.effective ?? null, ok: false };
        }
      }
    });
    queue = run.catch(() => {});
    return run;
  };
}
module.exports = { matchesLoginItem, createAutostartRepair };
