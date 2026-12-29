const fs = require('fs');
const path = require('path');

function isLegacyProbeAutostop(state) {
  return state && state.enabled === false && state.lastFailedTag === undefined &&
    Number(state.retries || 0) >= Number(state.maxRetries || 3);
}

function isScuwppProbeExclusive(persistDir) {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(persistDir, 'scuwpp-probe-autoloop.json'), 'utf8'));
    return state.exclusive === true || isLegacyProbeAutostop(state);
  } catch (error) {
    return false;
  }
}

module.exports = { isLegacyProbeAutostop, isScuwppProbeExclusive };
