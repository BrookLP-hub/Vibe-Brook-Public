'use strict';

const fs = require('fs');
const readline = require('readline');

const SESSION_MARKER = /^---- tiramisu session ----|^tiramisu boot: pkg=/;
const REAL_EXIT = /real-exit:.*\brdx=(0x[0-9a-f]+)/i;

function newMetrics() {
  return {
    openGlReached: false,
    openGl33: null,
    exitCode: null,
    heapAbort: false,
    gc: null,
    nonzeroPresents: false,
    evidence: []
  };
}

function addEvidence(metrics, kind, file, lineNumber, line) {
  if (metrics.evidence.some(function (entry) { return entry.kind === kind; })) return;
  metrics.evidence.push({
    kind: kind,
    file: file,
    line: lineNumber,
    text: String(line).slice(0, 600)
  });
}

function processLine(metrics, line, file, lineNumber) {
  if (/Initializing OpenGL|wglCreateContext\s*->\s*created|RenderEngine\.init|GlApi\.init|GL11C\.nglGetString|opengl32-gpa/i.test(line)) {
    metrics.openGlReached = true;
    addEvidence(metrics, 'opengl', file, lineNumber, line);
  }
  if (/caps\.OpenGL33\s*[:=]\s*true/i.test(line)) {
    metrics.openGlReached = true;
    metrics.openGl33 = true;
    addEvidence(metrics, 'opengl33-true', file, lineNumber, line);
  } else if (/caps\.OpenGL33\s*[:=]\s*false|OpenGL 3\.3 is not supported/i.test(line)) {
    metrics.openGlReached = true;
    if (metrics.openGl33 !== true) metrics.openGl33 = false;
    addEvidence(metrics, 'opengl33-false', file, lineNumber, line);
  }
  const exit = REAL_EXIT.exec(line);
  if (exit) {
    metrics.exitCode = exit[1].toLowerCase();
    addEvidence(metrics, 'exit', file, lineNumber, line);
  }
  if (/jvm-diag:\s*malloc-abort|FATAL VEH: unhandled exception 0xc0000374/i.test(line)) {
    metrics.heapAbort = true;
    addEvidence(metrics, 'heap-abort', file, lineNumber, line);
  }
  if (/\[info\]\[gc\] Using Serial/i.test(line)) {
    metrics.gc = 'Serial';
    addEvidence(metrics, 'gc', file, lineNumber, line);
  } else if (/\[info\]\[gc\] Using G1/i.test(line)) {
    metrics.gc = 'G1';
    addEvidence(metrics, 'gc', file, lineNumber, line);
  }
  const presentPattern = /(?:successful_presents|presents)\s*[:=]\s*(\d+)/gi;
  let present;
  while ((present = presentPattern.exec(line)) !== null) {
    if (Number(present[1]) > 0) {
      metrics.nonzeroPresents = true;
      addEvidence(metrics, 'presents', file, lineNumber, line);
    }
  }
}

async function analyzeFile(filePath, displayName, resetOnSession) {
  let metrics = newMetrics();
  let scope = resetOnSession ? 'full-file' : 'single-file';
  let lineCount = 0;
  const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      lineCount += 1;
      if (resetOnSession && SESSION_MARKER.test(line)) {
        metrics = newMetrics();
        scope = 'latest-session';
        continue;
      }
      processLine(metrics, line, displayName, lineCount);
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  return { metrics: metrics, scope: scope, lineCount: lineCount };
}

function mergeMetrics(target, source) {
  target.openGlReached = target.openGlReached || source.openGlReached;
  if (source.openGl33 === true) target.openGl33 = true;
  else if (source.openGl33 === false && target.openGl33 !== true) target.openGl33 = false;
  if (source.exitCode) target.exitCode = source.exitCode;
  target.heapAbort = target.heapAbort || source.heapAbort;
  if (source.gc) target.gc = source.gc;
  target.nonzeroPresents = target.nonzeroPresents || source.nonzeroPresents;
  target.evidence = target.evidence.concat(source.evidence).slice(0, 32);
}

function outcomeStatus(metrics) {
  if (metrics.openGl33 === true) return 'opengl33_capable';
  if (metrics.openGl33 === false) return 'opengl33_unsupported';
  if (metrics.heapAbort && !metrics.openGlReached) return 'heap_abort_before_opengl';
  if (metrics.heapAbort && metrics.openGlReached) return 'heap_abort_after_opengl';
  if (metrics.exitCode && metrics.exitCode !== '0x0' && metrics.openGlReached) return 'exit_after_opengl';
  if (metrics.exitCode && metrics.exitCode !== '0x0') return 'exit_before_opengl';
  if (metrics.openGlReached) return 'opengl_reached';
  return 'no_opengl_evidence';
}

async function classifyRun(pulled, options) {
  const opts = options || {};
  const maxFullFileBytes = Number(opts.maxFullFileBytes || 16777216);
  const files = (pulled && pulled.files) || [];
  const combined = newMetrics();
  const analyzed = [];
  const errors = [];
  let hostScope = 'missing';

  async function analyze(entry, useTail) {
    const filePath = useTail ? entry.tailLocal : entry.local;
    const result = await analyzeFile(filePath, entry.name, true);
    mergeMetrics(combined, result.metrics);
    analyzed.push({ name: entry.name, scope: result.scope, lines: result.lineCount, tail: Boolean(useTail) });
    return result;
  }

  const host = files.find(function (entry) {
    return entry && entry.ok && entry.local && entry.name === 'tiramisu.log';
  });
  if (host) {
    const useTail = Number(host.size || 0) > maxFullFileBytes && Boolean(host.tailLocal);
    try {
      const result = await analyze(host, useTail);
      hostScope = result.scope;
    } catch (error) {
      errors.push({ file: host.name, error: String((error && error.message) || error) });
    }
  }

  if (opts.freshLogs === true) {
    for (const name of ['guest-console.log', 'jvm-gc.log']) {
      const entry = files.find(function (candidate) {
        return candidate && candidate.ok && candidate.local && candidate.name === name;
      });
      if (!entry) continue;
      try {
        await analyze(entry, false);
      } catch (error) {
        errors.push({ file: entry.name, error: String((error && error.message) || error) });
      }
    }
  }

  if (combined.exitCode === '0xc0000374') combined.heapAbort = true;
  const sessionScoped = hostScope === 'latest-session';
  return {
    status: outcomeStatus(combined),
    openGlReached: combined.openGlReached,
    openGl33: combined.openGl33,
    exitCode: combined.exitCode,
    heapAbort: combined.heapAbort,
    gc: combined.gc,
    nonzeroPresents: combined.nonzeroPresents,
    confidence: sessionScoped ? (opts.freshLogs === true ? 'session-scoped' : 'host-session-only') : 'limited',
    hostScope: hostScope,
    filesAnalyzed: analyzed,
    hsErrFiles: files.filter(function (entry) {
      return entry && entry.ok && /^hs_err_pid/i.test(String(entry.name || ''));
    }).map(function (entry) { return entry.name; }),
    evidence: combined.evidence,
    analysisErrors: errors,
    analyzedAt: new Date().toISOString()
  };
}

module.exports = { classifyRun: classifyRun, outcomeStatus: outcomeStatus };
