#!/usr/bin/env node
/**
 * Lightweight Node CLI for running CRN-matched batch experiments against
 * Network Atlas (`src/model.js`) from a JSON configuration file.
 *
 * Usage:
 *   node scripts/run-experiment.mjs --config experiment.json [--out results.json] [--summary-only] [--export-certifiable <dir>]
 *   cat experiment.json | node scripts/run-experiment.mjs --config -
 *
 * Zero external dependencies; requires Node.js >= 18 (ESM).
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  PRESETS,
  MAX_STEPS,
  SCHEMA_VERSION,
  PROTECTION_RULES,
  PROTECTION_DIRECTIONS,
  OUTBREAK_PRNG_ID,
  OUTBREAK_PRNG_DYNAMIC_ID,
  balanceMixing as balanceMixingParams,
  buildNetwork,
  stepOutbreak,
  getMetrics,
} from '../src/model.js';

const DEFAULT_SEED_STRIDE = 9973;
const SEED_MODULUS = 2147483647;
const MIXING_TOLERANCE = 1e-6;

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  'name',
  'preset',
  'baseParams',
  'balanceMixing',
  'runs',
  'steps',
  'baseSeed',
  'seedStride',
  'checkpoints',
  'baselineArm',
  'includeReplicates',
  'arms',
]);

const ALLOWED_ARM_KEYS = new Set(['id', 'label', 'params']);

const CORE_PARAM_KEYS = ['nA', 'nB', 'sA', 'sB', 'cA', 'cB', 'kA', 'kB', 'pA', 'pB'];

const INTERVENTION_PARAM_KEYS = [
  'protectionBudget',
  'protectionRule',
  'protectionDirection',
  'protectionEffectiveness',
  'protectionInBudget',
  'protectionInRule',
  'protectionInEffectiveness',
  'protectionOutBudget',
  'protectionOutRule',
  'protectionOutEffectiveness',
  'recoveryRate',
  'edgeChurn',
];

const ALLOWED_PARAM_KEYS = new Set([...CORE_PARAM_KEYS, ...INTERVENTION_PARAM_KEYS]);
const UNIT_PARAM_KEYS = new Set([
  'sA',
  'sB',
  'cA',
  'cB',
  'pA',
  'pB',
  'protectionEffectiveness',
  'protectionInEffectiveness',
  'protectionOutEffectiveness',
  'edgeChurn',
]);
const BUDGET_PARAM_KEYS = new Set([
  'protectionBudget',
  'protectionInBudget',
  'protectionOutBudget',
]);
const RULE_PARAM_KEYS = new Set([
  'protectionRule',
  'protectionInRule',
  'protectionOutRule',
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(obj, allowed, context) {
  const unknown = Object.keys(obj).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown key(s) in ${context}: ${unknown.join(', ')}. Valid keys: ${[...allowed].join(', ')}`,
    );
  }
}

function assertFiniteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Parameter "${label}" must be a finite number (got ${JSON.stringify(value)}).`);
  }
  return value;
}

function assertSafeArmFilename(armId) {
  if (
    typeof armId !== 'string' ||
    armId.length === 0 ||
    armId === '.' ||
    armId === '..' ||
    armId.includes('/') ||
    armId.includes('\\') ||
    armId.includes('..') ||
    armId.includes('\0')
  ) {
    throw new Error(
      `Unsafe arm id "${armId}" for --export-certifiable filename; avoid "/", "\\", "..", or empty IDs.`,
    );
  }
}

function validateParamObject(obj, context) {
  if (!isPlainObject(obj)) {
    throw new Error(`${context} must be a plain JSON object.`);
  }
  assertAllowedKeys(obj, ALLOWED_PARAM_KEYS, context);
  for (const [key, value] of Object.entries(obj)) {
    if (key === 'nA' || key === 'nB') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        throw new Error(`Parameter "${key}" in ${context} must be a positive integer.`);
      }
    } else if (key === 'kA' || key === 'kB') {
      const num = assertFiniteNumber(value, `${context}.${key}`);
      if (num < 0) {
        throw new Error(`Parameter "${key}" in ${context} must be >= 0 (got ${num}).`);
      }
    } else if (UNIT_PARAM_KEYS.has(key)) {
      const num = assertFiniteNumber(value, `${context}.${key}`);
      if (num < 0 || num > 1) {
        throw new Error(`Parameter "${key}" in ${context} must be in [0, 1] (got ${num}).`);
      }
    } else if (BUDGET_PARAM_KEYS.has(key)) {
      const num = assertFiniteNumber(value, `${context}.${key}`);
      if (num < 0) {
        throw new Error(`Parameter "${key}" in ${context} must be >= 0 (got ${num}).`);
      }
    } else if (key === 'recoveryRate') {
      const num = assertFiniteNumber(value, `${context}.${key}`);
      if (num < 0 || num > 0.5) {
        throw new Error(`Parameter "${key}" in ${context} must be in [0, 0.5] (got ${num}).`);
      }
    } else if (RULE_PARAM_KEYS.has(key)) {
      if (typeof value !== 'string' || !PROTECTION_RULES.includes(value)) {
        throw new Error(
          `Parameter "${key}" in ${context} must be one of: ${PROTECTION_RULES.join(', ')} (got ${JSON.stringify(value)}).`,
        );
      }
    } else if (key === 'protectionDirection') {
      if (typeof value !== 'string' || !PROTECTION_DIRECTIONS.includes(value)) {
        throw new Error(
          `Parameter "protectionDirection" in ${context} must be one of: ${PROTECTION_DIRECTIONS.join(', ')} (got ${JSON.stringify(value)}).`,
        );
      }
    }
  }
}

function validateMergedCoreParams(params, context) {
  const missing = CORE_PARAM_KEYS.filter((key) => params[key] === undefined);
  if (missing.length > 0) {
    throw new Error(
      `Missing required core parameter(s) in ${context}: ${missing.join(', ')}. Provide a preset or specify all 10 core parameters (${CORE_PARAM_KEYS.join(', ')}).`,
    );
  }
  validateParamObject(params, context);
}

function printHelp() {
  const usage = `Network Atlas matched batch experiment CLI (schema v${SCHEMA_VERSION})

Usage:
  node scripts/run-experiment.mjs --config <path|-> [--out <path>] [--summary-only] [--export-certifiable <dir>]

Options:
  -c, --config <path|->          Path to JSON experiment config, or "-" to read from stdin
  -o, --out <path>               Write JSON results to file instead of stdout
      --summary-only             Omit per-replicate arrays even if includeReplicates is true
      --export-certifiable <dir> Write one Lean-4-certifiable v${SCHEMA_VERSION} JSON file per arm to <dir>/<armId>.json
                                 (requires seedStride === ${DEFAULT_SEED_STRIDE} and baseSeed >= 0)
  -h, --help                     Show this help message

Available presets: ${Object.keys(PRESETS).join(', ')}

Example config (JSON):
{
  "name": "Matched protection allocation comparison",
  "preset": "equal",
  "balanceMixing": "A",
  "runs": 20,
  "steps": 50,
  "baseSeed": 1,
  "seedStride": 9973,
  "checkpoints": [25, 50],
  "baselineArm": "baseline",
  "arms": [
    { "id": "baseline", "label": "No protection", "params": { "protectionBudget": 0 } },
    {
      "id": "random_in",
      "label": "Random incoming protection",
      "params": {
        "protectionBudget": 60,
        "protectionRule": "random",
        "protectionDirection": "in",
        "protectionEffectiveness": 0.9
      }
    },
    {
      "id": "degree_in",
      "label": "Highest-degree incoming protection",
      "params": {
        "protectionBudget": 60,
        "protectionRule": "highest-degree",
        "protectionDirection": "in",
        "protectionEffectiveness": 0.9
      }
    }
  ]
}
`;
  process.stdout.write(usage);
}

function parseArgs(argv) {
  const args = {
    config: null,
    out: null,
    summaryOnly: false,
    exportCertifiable: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      args.help = true;
    } else if (token === '--summary-only') {
      args.summaryOnly = true;
    } else if (token === '-c' || token === '--config') {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${token}`);
      args.config = argv[++i];
    } else if (token === '-o' || token === '--out') {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${token}`);
      args.out = argv[++i];
    } else if (token === '--export-certifiable') {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${token}`);
      args.exportCertifiable = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

function readConfig(configPath) {
  const raw = configPath === '-'
    ? fs.readFileSync(0, 'utf8')
    : fs.readFileSync(path.resolve(configPath), 'utf8');
  return JSON.parse(raw);
}

export function normalizeConfig(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('Config must be a plain JSON object.');
  }
  assertAllowedKeys(raw, ALLOWED_TOP_LEVEL_KEYS, 'config');

  if (!Array.isArray(raw.arms) || raw.arms.length === 0) {
    throw new Error('Config must include a non-empty "arms" array.');
  }

  let name = null;
  if (raw.name !== undefined && raw.name !== null) {
    if (typeof raw.name !== 'string') {
      throw new Error('Config field "name" must be a string or null.');
    }
    name = raw.name;
  }

  let preset = null;
  if (raw.preset !== undefined && raw.preset !== null) {
    if (typeof raw.preset !== 'string' || !Object.hasOwn(PRESETS, raw.preset)) {
      throw new Error(`Unknown preset "${raw.preset}". Available: ${Object.keys(PRESETS).join(', ')}`);
    }
    preset = raw.preset;
  }

  const baseParams = raw.baseParams === undefined ? {} : raw.baseParams;
  validateParamObject(baseParams, 'baseParams');

  let balanceMixing = false;
  if (raw.balanceMixing !== undefined && raw.balanceMixing !== false) {
    if (raw.balanceMixing === 'A' || raw.balanceMixing === 'B') {
      balanceMixing = raw.balanceMixing;
    } else {
      throw new Error(
        `Config field "balanceMixing" must be false, "A", or "B" (got ${JSON.stringify(raw.balanceMixing)}).`,
      );
    }
  }

  const runs = raw.runs === undefined ? 30 : raw.runs;
  if (typeof runs !== 'number' || !Number.isInteger(runs) || runs < 1) {
    throw new Error(`Config field "runs" must be an integer >= 1 (got ${JSON.stringify(raw.runs)}).`);
  }

  const steps = raw.steps === undefined ? 50 : raw.steps;
  if (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 1) {
    throw new Error(`Config field "steps" must be an integer >= 1 (got ${JSON.stringify(raw.steps)}).`);
  }

  const warnings = [];
  if (steps > MAX_STEPS) {
    warnings.push(
      `steps=${steps} exceeds UI MAX_STEPS=${MAX_STEPS}; continuing in headless CLI mode.`,
    );
  }

  const baseSeed = raw.baseSeed === undefined ? 1 : raw.baseSeed;
  if (typeof baseSeed !== 'number' || !Number.isInteger(baseSeed)) {
    throw new Error(
      `Config field "baseSeed" must be a finite integer (got ${JSON.stringify(raw.baseSeed)}).`,
    );
  }

  const seedStride = raw.seedStride === undefined ? DEFAULT_SEED_STRIDE : raw.seedStride;
  if (typeof seedStride !== 'number' || !Number.isInteger(seedStride)) {
    throw new Error(
      `Config field "seedStride" must be a finite integer (got ${JSON.stringify(raw.seedStride)}).`,
    );
  }

  let checkpoints;
  if (raw.checkpoints === undefined || raw.checkpoints === null) {
    checkpoints = [steps];
  } else {
    if (!Array.isArray(raw.checkpoints)) {
      throw new Error('Config field "checkpoints" must be an array of integers in [1, steps].');
    }
    if (raw.checkpoints.length === 0) {
      checkpoints = [steps];
    } else {
      for (let i = 0; i < raw.checkpoints.length; i += 1) {
        const cp = raw.checkpoints[i];
        if (typeof cp !== 'number' || !Number.isInteger(cp) || cp < 1 || cp > steps) {
          throw new Error(
            `checkpoints[${i}] must be an integer in [1, ${steps}] (got ${JSON.stringify(cp)}).`,
          );
        }
      }
      checkpoints = [...new Set(raw.checkpoints)].sort((a, b) => a - b);
      if (!checkpoints.includes(steps)) checkpoints.push(steps);
    }
  }

  let includeReplicates = false;
  if (raw.includeReplicates !== undefined) {
    if (typeof raw.includeReplicates !== 'boolean') {
      throw new Error(
        `Config field "includeReplicates" must be a boolean (got ${JSON.stringify(raw.includeReplicates)}).`,
      );
    }
    includeReplicates = raw.includeReplicates;
  }

  const presetParams = preset ? { ...PRESETS[preset] } : {};
  delete presetParams.label;

  const arms = raw.arms.map((arm, idx) => {
    const context = `arms[${idx}]`;
    if (!isPlainObject(arm)) {
      throw new Error(`${context} must be a plain JSON object.`);
    }
    assertAllowedKeys(arm, ALLOWED_ARM_KEYS, context);

    let id = `arm_${idx + 1}`;
    if (arm.id !== undefined) {
      if (typeof arm.id !== 'string' || arm.id.trim().length === 0) {
        throw new Error(`${context}.id must be a non-empty string.`);
      }
      id = arm.id;
    }

    let label = id;
    if (arm.label !== undefined) {
      if (typeof arm.label !== 'string') {
        throw new Error(`${context}.label must be a string.`);
      }
      label = arm.label;
    }

    const armParams = arm.params === undefined ? {} : arm.params;
    validateParamObject(armParams, `${context}.params`);

    let merged = {
      ...presetParams,
      ...baseParams,
      ...armParams,
    };
    validateMergedCoreParams(merged, `arm "${id}"`);

    if (balanceMixing === 'A' || balanceMixing === 'B') {
      const stubsA = merged.nA * merged.kA;
      const stubsB = merged.nB * merged.kB;
      if ((balanceMixing === 'A' && stubsB === 0) || (balanceMixing === 'B' && stubsA === 0)) {
        throw new Error(
          `Cannot apply balanceMixing="${balanceMixing}" for arm "${id}" when the opposite group has 0 total stubs (nA*kA=${stubsA}, nB*kB=${stubsB}).`,
        );
      }
      merged = balanceMixingParams(merged, balanceMixing);
    }

    const crossDemandA = merged.nA * merged.kA * (1 - merged.sA);
    const crossDemandB = merged.nB * merged.kB * (1 - merged.sB);
    if (Math.abs(crossDemandA - crossDemandB) > MIXING_TOLERANCE) {
      warnings.push(
        `Arm "${id}" has imbalanced cross-group mixing demands (A->B: ${crossDemandA.toFixed(4)} vs B->A: ${crossDemandB.toFixed(4)}); buildNetwork averages mismatched cross-stub demands. Consider setting "balanceMixing": "A" or "B".`,
      );
    }

    return { id, label, params: merged };
  });

  const ids = new Set(arms.map((a) => a.id));
  if (ids.size !== arms.length) {
    throw new Error('Arm IDs must be unique.');
  }

  let baselineArm = null;
  if (raw.baselineArm !== undefined && raw.baselineArm !== null) {
    if (typeof raw.baselineArm !== 'string') {
      throw new Error('Config field "baselineArm" must be a string or null.');
    }
    if (!ids.has(raw.baselineArm)) {
      throw new Error(`baselineArm "${raw.baselineArm}" does not match any arm id.`);
    }
    baselineArm = raw.baselineArm;
  }

  return {
    name,
    preset,
    balanceMixing,
    runs,
    steps,
    baseSeed,
    seedStride,
    checkpoints,
    baselineArm,
    arms,
    includeReplicates,
    warnings,
  };
}

function mean(values) {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stdDev(values) {
  if (values.length < 2) return 0;
  const m = mean(values);
  const variance = values.reduce((sum, v) => sum + (v - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function quantile(values, q) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function summarizeSeries(values) {
  const m = mean(values);
  const sd = stdDev(values);
  const se = values.length > 0 ? sd / Math.sqrt(values.length) : 0;
  return {
    mean: m,
    sd,
    ci95: [m - 1.96 * se, m + 1.96 * se],
    p05: quantile(values, 0.05),
    p50: quantile(values, 0.50),
    p95: quantile(values, 0.95),
  };
}

export function computeSeed(baseSeed, runIndex, seedStride = DEFAULT_SEED_STRIDE) {
  return (((baseSeed + runIndex * seedStride) % SEED_MODULUS) + SEED_MODULUS) % SEED_MODULUS;
}

function buildEventBreakdown(nodesById, events, startStep, endStep) {
  let newA = 0;
  let newB = 0;
  let chainsA = 0;
  let chainsB = 0;
  let withinA = 0;
  let withinB = 0;
  let bridgeBtoA = 0;
  let bridgeAtoB = 0;

  for (const ev of events) {
    if (ev.step < startStep || ev.step > endStep) continue;
    const target = nodesById.get(ev.nodeId);
    const source = nodesById.get(ev.sourceId);
    if (!target || !source) continue;

    const isSecondaryChain = !source.initial;
    if (target.group === 'A') {
      newA += 1;
      if (isSecondaryChain) chainsA += 1;
      if (source.group === 'A') withinA += 1;
      else bridgeBtoA += 1;
    } else {
      newB += 1;
      if (isSecondaryChain) chainsB += 1;
      if (source.group === 'B') withinB += 1;
      else bridgeAtoB += 1;
    }
  }

  return {
    newTotal: newA + newB,
    newA,
    newB,
    chainsA,
    chainsB,
    withinA,
    withinB,
    bridgeBtoA,
    bridgeAtoB,
  };
}

function runArm(arm, config, captureReplicates) {
  const checkpointSet = new Set(config.checkpoints);
  const perCheckpointRuns = new Map(config.checkpoints.map((cp) => [cp, []]));
  const replicates = [];
  let normalizedParams = null;
  let prng = null;

  for (let run = 0; run < config.runs; run += 1) {
    const seed = computeSeed(config.baseSeed, run, config.seedStride);
    const network = buildNetwork(arm.params, seed);
    if (run === 0) {
      normalizedParams = { ...network.params };
      prng = network.prng;
    }
    const nodesById = new Map(network.nodes.map((node) => [node.id, node]));

    const initialInfectedIds = network.nodes.filter((n) => n.initial).map((n) => n.id);
    const protectedIds = network.nodes.filter((n) => n.protected).map((n) => n.id);
    const protectedInIds = network.nodes.filter((n) => n.protectedIn).map((n) => n.id);
    const protectedOutIds = network.nodes.filter((n) => n.protectedOut).map((n) => n.id);

    const eligibleAIds = network.nodes.filter((n) => n.group === 'A' && !n.initial).map((n) => n.id);
    const eligibleBIds = network.nodes.filter((n) => n.group === 'B' && !n.initial).map((n) => n.id);
    const protectedSet = new Set(protectedIds);
    const protectedInSet = new Set(protectedInIds);
    const protectedOutSet = new Set(protectedOutIds);

    let prevCheckpoint = 0;
    for (let step = 1; step <= config.steps; step += 1) {
      stepOutbreak(network);
      if (checkpointSet.has(step)) {
        const metrics = getMetrics(network);
        const everInfectedSet = new Set(
          network.nodes.filter((n) => n.everInfected && !n.initial).map((n) => n.id),
        );
        const cumulativeEvents = buildEventBreakdown(nodesById, network.infectionEvents, 1, step);
        const windowEvents = buildEventBreakdown(
          nodesById,
          network.infectionEvents,
          prevCheckpoint + 1,
          step,
        );

        perCheckpointRuns.get(step).push({
          run: run + 1,
          seed,
          eligibleAIds,
          eligibleBIds,
          protectedSet,
          protectedInSet,
          protectedOutSet,
          everInfectedSet,
          metrics,
          cumulativeEvents,
          windowEvents,
          windowRange: [prevCheckpoint + 1, step],
        });
        prevCheckpoint = step;
      }
    }

    if (captureReplicates) {
      replicates.push({
        replicate: run + 1,
        seed,
        initialRandomState: network.randomState,
        initialInfectedIds,
        protectedIds,
        protectedInIds,
        protectedOutIds,
        finalInfectedIds: network.nodes.filter((n) => n.infected).map((n) => n.id),
        finalRecoveredIds: network.nodes.filter((n) => n.recovered).map((n) => n.id),
        infectionEvents: network.infectionEvents.map((ev) => ({ ...ev })),
        finalMetrics: getMetrics(network),
        unmatchedPairings: network.unmatched,
        history: network.history.map((point) => ({ ...point })),
      });
    }
  }

  const checkpointsSummary = {};
  for (const cp of config.checkpoints) {
    const records = perCheckpointRuns.get(cp);
    const pooled = {
      nA: 0,
      nB: 0,
      eligibleA: 0,
      eligibleB: 0,
      protectedA: 0,
      protectedB: 0,
      protectedInA: 0,
      protectedInB: 0,
      protectedOutA: 0,
      protectedOutB: 0,
      protectedBothA: 0,
      protectedBothB: 0,
      protectedOutInitialA: 0,
      protectedOutInitialB: 0,
      protectedOutLatentA: 0,
      protectedOutLatentB: 0,
      newTotal: 0,
      newA: 0,
      newB: 0,
      chainsA: 0,
      chainsB: 0,
      withinA: 0,
      withinB: 0,
      bridgeBtoA: 0,
      bridgeAtoB: 0,
      windowNewA: 0,
      windowNewB: 0,
      windowBridgeBtoA: 0,
      windowBridgeAtoB: 0,
    };

    for (const r of records) {
      pooled.nA += r.metrics.A.n;
      pooled.nB += r.metrics.B.n;
      pooled.eligibleA += r.eligibleAIds.length;
      pooled.eligibleB += r.eligibleBIds.length;
      pooled.protectedA += r.metrics.A.protectedCount;
      pooled.protectedB += r.metrics.B.protectedCount;
      pooled.protectedInA += r.metrics.A.protectedInCount;
      pooled.protectedInB += r.metrics.B.protectedInCount;
      pooled.protectedOutA += r.metrics.A.protectedOutCount;
      pooled.protectedOutB += r.metrics.B.protectedOutCount;
      pooled.protectedBothA += r.metrics.A.protectedBothCount;
      pooled.protectedBothB += r.metrics.B.protectedBothCount;
      pooled.protectedOutInitialA += r.metrics.A.protectedOutInitialCount;
      pooled.protectedOutInitialB += r.metrics.B.protectedOutInitialCount;
      pooled.protectedOutLatentA += r.metrics.A.protectedOutLatentCount;
      pooled.protectedOutLatentB += r.metrics.B.protectedOutLatentCount;
      pooled.newTotal += r.cumulativeEvents.newTotal;
      pooled.newA += r.cumulativeEvents.newA;
      pooled.newB += r.cumulativeEvents.newB;
      pooled.chainsA += r.cumulativeEvents.chainsA;
      pooled.chainsB += r.cumulativeEvents.chainsB;
      pooled.withinA += r.cumulativeEvents.withinA;
      pooled.withinB += r.cumulativeEvents.withinB;
      pooled.bridgeBtoA += r.cumulativeEvents.bridgeBtoA;
      pooled.bridgeAtoB += r.cumulativeEvents.bridgeAtoB;
      pooled.windowNewA += r.windowEvents.newA;
      pooled.windowNewB += r.windowEvents.newB;
      pooled.windowBridgeBtoA += r.windowEvents.bridgeBtoA;
      pooled.windowBridgeAtoB += r.windowEvents.bridgeAtoB;
    }

    checkpointsSummary[String(cp)] = {
      step: cp,
      window: records[0]?.windowRange ?? [1, cp],
      pooled: {
        ...pooled,
        cumIncA: pooled.eligibleA ? pooled.newA / pooled.eligibleA : 0,
        cumIncB: pooled.eligibleB ? pooled.newB / pooled.eligibleB : 0,
        coverageInA: pooled.eligibleA ? pooled.protectedInA / pooled.eligibleA : 0,
        coverageInB: pooled.eligibleB ? pooled.protectedInB / pooled.eligibleB : 0,
        coverageOutA: pooled.nA ? pooled.protectedOutA / pooled.nA : 0,
        coverageOutB: pooled.nB ? pooled.protectedOutB / pooled.nB : 0,
        coverageAnyA: pooled.nA ? pooled.protectedA / pooled.nA : 0,
        coverageAnyB: pooled.nB ? pooled.protectedB / pooled.nB : 0,
      },
      perRun: {
        newTotal: summarizeSeries(records.map((r) => r.cumulativeEvents.newTotal)),
        newA: summarizeSeries(records.map((r) => r.cumulativeEvents.newA)),
        newB: summarizeSeries(records.map((r) => r.cumulativeEvents.newB)),
        cumIncA: summarizeSeries(records.map((r) => r.metrics.A.cumulativeRate)),
        cumIncB: summarizeSeries(records.map((r) => r.metrics.B.cumulativeRate)),
        prevalenceA: summarizeSeries(records.map((r) => r.metrics.A.prevalence)),
        prevalenceB: summarizeSeries(records.map((r) => r.metrics.B.prevalence)),
        disparityGap: summarizeSeries(records.map((r) => r.metrics.gap)),
      },
    };
  }

  return {
    armOutput: {
      id: arm.id,
      label: arm.label,
      prng,
      params: normalizedParams,
      checkpoints: checkpointsSummary,
    },
    replicates: captureReplicates ? replicates : null,
    perCheckpointRuns,
  };
}

function sameIdList(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function checkCrnCompatibility(baseParams, armParams, baseRunsByCp, armRunsByCp, firstCp) {
  const structuralKeys = ['nA', 'nB', 'sA', 'sB', 'cA', 'cB', 'kA', 'kB'];
  const differing = structuralKeys.filter((key) => baseParams[key] !== armParams[key]);
  if (differing.length > 0) {
    return {
      crnMatched: false,
      reason: `structural parameter mismatch (${differing.join(', ')})`,
    };
  }
  const baseDynamic = (baseParams.edgeChurn || 0) > 0;
  const armDynamic = (armParams.edgeChurn || 0) > 0;
  if (baseDynamic !== armDynamic) {
    return {
      crnMatched: false,
      reason: `PRNG mode mismatch (baseline edgeChurn=${baseParams.edgeChurn || 0}, arm edgeChurn=${armParams.edgeChurn || 0})`,
    };
  }

  const baseRuns = baseRunsByCp.get(firstCp);
  const armRuns = armRunsByCp.get(firstCp);
  for (let i = 0; i < baseRuns.length; i += 1) {
    if (
      !sameIdList(baseRuns[i].eligibleAIds, armRuns[i].eligibleAIds) ||
      !sameIdList(baseRuns[i].eligibleBIds, armRuns[i].eligibleBIds)
    ) {
      return {
        crnMatched: false,
        reason: `eligible node sets differ on run ${i + 1}`,
      };
    }
  }
  return { crnMatched: true, reason: null };
}

function computeNaiveWithinArmEffectiveness(protAtRisk, protCases, unprotAtRisk, unprotCases) {
  if (protAtRisk <= 0 || unprotAtRisk <= 0) return null;
  const armRiskProtected = protCases / protAtRisk;
  const armRiskUnprotected = unprotCases / unprotAtRisk;
  if (armRiskUnprotected <= 0) return null;
  return 1 - armRiskProtected / armRiskUnprotected;
}

function buildMatchedComparison(
  baselineParams,
  baselineRunsByCp,
  armParams,
  armRunsByCp,
  config,
) {
  const crn = checkCrnCompatibility(
    baselineParams,
    armParams,
    baselineRunsByCp,
    armRunsByCp,
    config.checkpoints[0],
  );
  const isBothDirection = armParams.protectionDirection === 'both';
  const byCheckpoint = {};

  for (const cp of config.checkpoints) {
    const baseRuns = baselineRunsByCp.get(cp);
    const armRuns = armRunsByCp.get(cp);

    const avertedTotalPerRun = [];
    const avertedAPerRun = [];
    const avertedBPerRun = [];
    const disparityGapDeltaPerRun = [];
    const absDisparityGapDeltaPerRun = [];
    let armBeatsBaseCount = 0;
    let slotsDeliveredArm = 0;
    let slotsDeliveredBaseline = 0;

    const armGroupStrata = {
      A_protected: { atRisk: 0, cases: 0 },
      A_unprotected: { atRisk: 0, cases: 0 },
      B_protected: { atRisk: 0, cases: 0 },
      B_unprotected: { atRisk: 0, cases: 0 },
    };

    const strata = crn.crnMatched
      ? {
          A_protected: { atRisk: 0, baseInf: 0, armInf: 0 },
          A_unprotected: { atRisk: 0, baseInf: 0, armInf: 0 },
          B_protected: { atRisk: 0, baseInf: 0, armInf: 0 },
          B_unprotected: { atRisk: 0, baseInf: 0, armInf: 0 },
          ...(isBothDirection
            ? {
                A_protectedInOnly: { atRisk: 0, baseInf: 0, armInf: 0 },
                A_protectedOutOnly: { atRisk: 0, baseInf: 0, armInf: 0 },
                A_protectedBoth: { atRisk: 0, baseInf: 0, armInf: 0 },
                B_protectedInOnly: { atRisk: 0, baseInf: 0, armInf: 0 },
                B_protectedOutOnly: { atRisk: 0, baseInf: 0, armInf: 0 },
                B_protectedBoth: { atRisk: 0, baseInf: 0, armInf: 0 },
              }
            : {}),
        }
      : null;

    for (let i = 0; i < config.runs; i += 1) {
      const b = baseRuns[i];
      const a = armRuns[i];

      avertedTotalPerRun.push(b.cumulativeEvents.newTotal - a.cumulativeEvents.newTotal);
      avertedAPerRun.push(b.cumulativeEvents.newA - a.cumulativeEvents.newA);
      avertedBPerRun.push(b.cumulativeEvents.newB - a.cumulativeEvents.newB);
      disparityGapDeltaPerRun.push(a.metrics.gap - b.metrics.gap);
      absDisparityGapDeltaPerRun.push(Math.abs(a.metrics.gap) - Math.abs(b.metrics.gap));

      if (a.cumulativeEvents.newTotal < b.cumulativeEvents.newTotal) {
        armBeatsBaseCount += 1;
      }

      slotsDeliveredArm += a.metrics.protectedInTotal + a.metrics.protectedOutTotal;
      slotsDeliveredBaseline += b.metrics.protectedInTotal + b.metrics.protectedOutTotal;

      for (const id of a.eligibleAIds) {
        const key = a.protectedSet.has(id) ? 'A_protected' : 'A_unprotected';
        armGroupStrata[key].atRisk += 1;
        if (a.everInfectedSet.has(id)) armGroupStrata[key].cases += 1;
      }
      for (const id of a.eligibleBIds) {
        const key = a.protectedSet.has(id) ? 'B_protected' : 'B_unprotected';
        armGroupStrata[key].atRisk += 1;
        if (a.everInfectedSet.has(id)) armGroupStrata[key].cases += 1;
      }

      if (strata) {
        const recordGroup = (group, eligibleIds) => {
          for (const id of eligibleIds) {
            const hasIn = a.protectedInSet.has(id);
            const hasOut = a.protectedOutSet.has(id);
            const isProt = a.protectedSet.has(id);
            const key = `${group}_${isProt ? 'protected' : 'unprotected'}`;
            const baseHit = b.everInfectedSet.has(id);
            const armHit = a.everInfectedSet.has(id);

            strata[key].atRisk += 1;
            if (baseHit) strata[key].baseInf += 1;
            if (armHit) strata[key].armInf += 1;

            if (isBothDirection && (hasIn || hasOut)) {
              const subKey = hasIn && hasOut
                ? `${group}_protectedBoth`
                : hasIn
                  ? `${group}_protectedInOnly`
                  : `${group}_protectedOutOnly`;
              strata[subKey].atRisk += 1;
              if (baseHit) strata[subKey].baseInf += 1;
              if (armHit) strata[subKey].armInf += 1;
            }
          }
        };
        recordGroup('A', b.eligibleAIds);
        recordGroup('B', b.eligibleBIds);
      }
    }

    const pooledBaseTotal = baseRuns.reduce((s, r) => s + r.cumulativeEvents.newTotal, 0);
    const pooledArmTotal = armRuns.reduce((s, r) => s + r.cumulativeEvents.newTotal, 0);
    const pooledBaseA = baseRuns.reduce((s, r) => s + r.cumulativeEvents.newA, 0);
    const pooledArmA = armRuns.reduce((s, r) => s + r.cumulativeEvents.newA, 0);
    const pooledBaseB = baseRuns.reduce((s, r) => s + r.cumulativeEvents.newB, 0);
    const pooledArmB = armRuns.reduce((s, r) => s + r.cumulativeEvents.newB, 0);

    const pooledAvertedTotal = pooledBaseTotal - pooledArmTotal;
    const pooledAvertedA = pooledBaseA - pooledArmA;
    const pooledAvertedB = pooledBaseB - pooledArmB;
    const incrementalSlotsDelivered = slotsDeliveredArm - slotsDeliveredBaseline;

    let personMatched = null;
    if (strata) {
      personMatched = {};
      for (const [key, s] of Object.entries(strata)) {
        const baselineRisk = s.atRisk ? s.baseInf / s.atRisk : 0;
        const armRisk = s.atRisk ? s.armInf / s.atRisk : 0;
        personMatched[key] = {
          atRiskPooled: s.atRisk,
          baselineCases: s.baseInf,
          armCases: s.armInf,
          baselineRisk,
          armRisk,
          trueRiskReduction: baselineRisk > 0 ? 1 - armRisk / baselineRisk : null,
          avertedPerRun: (s.baseInf - s.armInf) / config.runs,
        };
      }
    }

    byCheckpoint[String(cp)] = {
      step: cp,
      crnMatched: crn.crnMatched,
      crnMismatchReason: crn.reason,
      pooledAvertedTotal,
      pooledAvertedA,
      pooledAvertedB,
      totalReduction: pooledBaseTotal > 0 ? pooledAvertedTotal / pooledBaseTotal : null,
      slotsDeliveredArm,
      slotsDeliveredBaseline,
      incrementalSlotsDelivered,
      nnt: pooledAvertedTotal > 0 && incrementalSlotsDelivered > 0
        ? incrementalSlotsDelivered / pooledAvertedTotal
        : null,
      armOutperformsBaselineShare: armBeatsBaseCount / config.runs,
      avertedPerRun: summarizeSeries(avertedTotalPerRun),
      avertedAPerRun: summarizeSeries(avertedAPerRun),
      avertedBPerRun: summarizeSeries(avertedBPerRun),
      disparityGapDeltaPerRun: summarizeSeries(disparityGapDeltaPerRun),
      absDisparityGapDeltaPerRun: summarizeSeries(absDisparityGapDeltaPerRun),
      naiveWithinArmEffectivenessA: computeNaiveWithinArmEffectiveness(
        armGroupStrata.A_protected.atRisk,
        armGroupStrata.A_protected.cases,
        armGroupStrata.A_unprotected.atRisk,
        armGroupStrata.A_unprotected.cases,
      ),
      naiveWithinArmEffectivenessB: computeNaiveWithinArmEffectiveness(
        armGroupStrata.B_protected.atRisk,
        armGroupStrata.B_protected.cases,
        armGroupStrata.B_unprotected.atRisk,
        armGroupStrata.B_unprotected.cases,
      ),
      personMatched,
    };
  }

  return { byCheckpoint, crn };
}

export function buildCertifiablePayload(arm, config, options = {}) {
  const seedStride = config.seedStride ?? DEFAULT_SEED_STRIDE;
  if (seedStride !== DEFAULT_SEED_STRIDE) {
    throw new Error(
      `Certifiable export requires seedStride === ${DEFAULT_SEED_STRIDE} (got ${seedStride}).`,
    );
  }
  if (typeof config.baseSeed !== 'number' || !Number.isInteger(config.baseSeed) || config.baseSeed < 0) {
    throw new Error(
      `Certifiable export requires baseSeed >= 0 integer (got ${config.baseSeed}).`,
    );
  }
  const replicates = options.replicates ?? arm.replicates;
  if (!Array.isArray(replicates) || replicates.length === 0) {
    throw new Error(
      `Certifiable export for arm "${arm.id}" requires non-empty replicates with history and unmatchedPairings.`,
    );
  }
  for (let i = 0; i < replicates.length; i += 1) {
    if (!Array.isArray(replicates[i].history) || typeof replicates[i].unmatchedPairings !== 'number') {
      throw new Error(
        `Certifiable export for arm "${arm.id}" replicate ${i + 1} is missing "history" or "unmatchedPairings".`,
      );
    }
  }

  const gaps = replicates.map((r) => r.finalMetrics.gap);
  const finalA = replicates.map((r) => r.finalMetrics.A.cumulativeRate);
  const finalB = replicates.map((r) => r.finalMetrics.B.cumulativeRate);
  const params = { ...arm.params };
  const prng = arm.prng ?? ((params.edgeChurn || 0) > 0 ? OUTBREAK_PRNG_DYNAMIC_ID : OUTBREAK_PRNG_ID);
  const scenarioName = config.name
    || (config.preset && PRESETS[config.preset] ? PRESETS[config.preset].label : arm.label);

  return {
    format: 'network-atlas-repeated-experiment',
    version: SCHEMA_VERSION,
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    scenario: {
      name: scenarioName,
      description: options.description ?? `${arm.label} (${arm.id})`,
      baseSeed: config.baseSeed,
      prng,
      parameters: params,
    },
    design: {
      replicates: replicates.length,
      stepsPerReplicate: config.steps,
      seedIncrement: DEFAULT_SEED_STRIDE,
      note: 'Variation across stochastic model runs; not a causal confidence interval.',
    },
    summary: {
      meanGap: mean(gaps),
      gapQuantile05: quantile(gaps, 0.05),
      gapQuantile95: quantile(gaps, 0.95),
      meanFinalA: mean(finalA),
      meanFinalB: mean(finalB),
      elapsedMilliseconds: options.elapsedMilliseconds ?? config.elapsedMs ?? 0,
    },
    replicates,
  };
}

export function runExperiment(rawConfig, options = {}) {
  const config = normalizeConfig(rawConfig);
  const summaryOnly = Boolean(options.summaryOnly);
  const includeReplicates = config.includeReplicates && !summaryOnly;
  const exportCertifiableDir = options.exportCertifiable ?? null;
  const captureReplicates = includeReplicates || Boolean(exportCertifiableDir);

  if (exportCertifiableDir) {
    if (config.seedStride !== DEFAULT_SEED_STRIDE) {
      throw new Error(
        `--export-certifiable requires seedStride === ${DEFAULT_SEED_STRIDE} (got ${config.seedStride}).`,
      );
    }
    if (config.baseSeed < 0) {
      throw new Error(
        `--export-certifiable requires baseSeed >= 0 (got ${config.baseSeed}).`,
      );
    }
    for (const arm of config.arms) {
      assertSafeArmFilename(arm.id);
    }
  }

  const warnings = [...config.warnings];
  const startedAt = new Date().toISOString();
  const t0 = performance.now();

  const armOutputById = new Map();
  const certifiableById = exportCertifiableDir ? new Map() : null;
  const comparisons = {};

  const baselineArmDef = config.baselineArm
    ? config.arms.find((arm) => arm.id === config.baselineArm)
    : null;

  let baselineParams = null;
  let baselineRunsByCp = null;

  if (baselineArmDef) {
    const result = runArm(baselineArmDef, config, captureReplicates);
    if (includeReplicates) result.armOutput.replicates = result.replicates;
    armOutputById.set(baselineArmDef.id, result.armOutput);
    if (certifiableById) certifiableById.set(baselineArmDef.id, result.replicates);
    baselineParams = result.armOutput.params;
    baselineRunsByCp = result.perCheckpointRuns;
  }

  for (const arm of config.arms) {
    if (baselineArmDef && arm.id === baselineArmDef.id) continue;
    const result = runArm(arm, config, captureReplicates);
    if (includeReplicates) result.armOutput.replicates = result.replicates;
    armOutputById.set(arm.id, result.armOutput);
    if (certifiableById) certifiableById.set(arm.id, result.replicates);

    if (baselineRunsByCp) {
      const compKey = `${arm.id}_vs_${baselineArmDef.id}`;
      const { byCheckpoint, crn } = buildMatchedComparison(
        baselineParams,
        baselineRunsByCp,
        result.armOutput.params,
        result.perCheckpointRuns,
        config,
      );
      comparisons[compKey] = byCheckpoint;
      if (!crn.crnMatched) {
        warnings.push(
          `CRN mismatch for "${compKey}": ${crn.reason}. Set crnMatched=false and personMatched=null.`,
        );
      }
    }
  }

  const arms = config.arms.map((arm) => armOutputById.get(arm.id));
  const elapsedMs = Math.round(performance.now() - t0);

  const payload = {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: startedAt,
    elapsedMs,
    warnings,
    experiment: {
      name: config.name,
      preset: config.preset,
      balanceMixing: config.balanceMixing,
      runs: config.runs,
      steps: config.steps,
      baseSeed: config.baseSeed,
      seedStride: config.seedStride,
      checkpoints: config.checkpoints,
      baselineArm: config.baselineArm,
    },
    arms,
    comparisons,
  };

  if (exportCertifiableDir && certifiableById) {
    const outDir = path.resolve(exportCertifiableDir);
    fs.mkdirSync(outDir, { recursive: true });
    for (const armOutput of arms) {
      const certPayload = buildCertifiablePayload(armOutput, config, {
        replicates: certifiableById.get(armOutput.id),
        exportedAt: startedAt,
        elapsedMilliseconds: elapsedMs,
      });
      const filePath = path.join(outDir, `${armOutput.id}.json`);
      fs.writeFileSync(filePath, `${JSON.stringify(certPayload, null, 2)}\n`, 'utf8');
    }
  }

  return payload;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.config) {
    printHelp();
    process.exit(args.help ? 0 : 1);
  }

  const rawConfig = readConfig(args.config);
  const payload = runExperiment(rawConfig, {
    summaryOnly: args.summaryOnly,
    exportCertifiable: args.exportCertifiable,
  });

  const json = `${JSON.stringify(payload, null, 2)}\n`;
  if (args.out) {
    const outPath = path.resolve(args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, json, 'utf8');
  } else {
    process.stdout.write(json);
  }
}

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`Error: ${error.message}\n`);
    process.exit(1);
  }
}
