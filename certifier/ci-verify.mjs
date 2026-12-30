// certifier/ci-verify.mjs
// Cross-platform CI gate runner for Network Atlas + Lean 4 certifier.
// Generates fresh preset scenarios, a repeated experiment, and a CSV directly
// from ../src/model.js, then runs Gates 2-4, 6 (exit 2), 7 (exit 0), and 8 (exit 1).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  PRESETS, MAX_STEPS, SCHEMA_VERSION, buildNetwork, stepOutbreak, getMetrics, meanField,
} from '../src/model.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_NAME = process.platform === 'win32'
  ? 'network-atlas-certifier.exe'
  : 'network-atlas-certifier';
const BIN = path.join(__dirname, '.lake', 'build', 'bin', BIN_NAME);

if (!fs.existsSync(BIN)) {
  console.error(`ERROR: certifier binary not found at '${BIN}'. Run 'cd certifier && lake build' first.`);
  process.exit(2);
}

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'network-atlas-ci-'));
const KEEP_TMP = process.argv.includes('--keep-tmp');

function runCert(args) {
  const res = spawnSync(BIN, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return {
    status: res.status ?? -1,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
  };
}

function assertGate(name, cond, detail) {
  if (!cond) {
    console.error(`FAIL [${name}]: ${detail}`);
    return false;
  }
  console.log(`PASS [${name}]: ${detail}`);
  return true;
}

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function quantile(sorted, q) {
  const position = (sorted.length - 1) * q;
  const base = Math.floor(position);
  const rest = position - base;
  return sorted[base + 1] !== undefined
    ? sorted[base] + rest * (sorted[base + 1] - sorted[base])
    : sorted[base];
}

function buildScenarioPayload(name, params, seed, steps) {
  const network = buildNetwork(params, seed);
  for (let i = 0; i < steps; i += 1) stepOutbreak(network);
  const initialPrevalence = {};
  for (const group of ['A', 'B']) {
    const members = network.nodes.filter((node) => node.group === group);
    initialPrevalence[group] = members.length
      ? members.filter((node) => node.initial).length / members.length
      : 0;
  }
  return {
    network,
    payload: {
      format: 'network-atlas-scenario',
      version: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      scenario: { name, seed, prng: network.prng, parameters: { ...network.params }, maximumSteps: MAX_STEPS },
      initialConditions: {
        randomState: network.randomState,
        infectedIds: network.nodes.filter((node) => node.initial).map((node) => node.id),
        protectedIds: network.nodes.filter((node) => node.protected).map((node) => node.id),
        protectedInIds: network.nodes.filter((node) => node.protectedIn).map((node) => node.id),
        protectedOutIds: network.nodes.filter((node) => node.protectedOut).map((node) => node.id),
        initialEdges: network.initialEdges.map(([a, b]) => [a, b]),
        prevalence: initialPrevalence,
      },
      current: {
        step: network.step,
        metrics: getMetrics(network),
        meanField: meanField(network),
        infectedIds: network.nodes.filter((node) => node.infected).map((node) => node.id),
        recoveredIds: network.nodes.filter((node) => node.recovered).map((node) => node.id),
        infectionEvents: network.infectionEvents.map((ev) => ({ ...ev })),
        unmatchedPairings: network.unmatched,
      },
      network: {
        nodes: network.nodes.map((node) => ({
          id: node.id,
          group: node.group,
          position: { ...node.position },
          degreeTarget: node.degreeTarget,
          degree: node.neighbors.length,
          neighborIds: node.neighbors.map((neighbor) => neighbor.id),
          infected: node.infected,
          recovered: node.recovered,
          everInfected: node.everInfected,
          initial: node.initial,
          infectedAt: node.infectedAt,
          recoveredAt: node.recoveredAt,
          protected: node.protected,
          protectedIn: node.protectedIn,
          protectedOut: node.protectedOut,
          exposure: node.exposure,
          infectiousNeighbors: node.infectiousNeighbors,
          risk: node.risk,
        })),
        edges: network.edges.map((edge) => [edge.a.id, edge.b.id]),
      },
      history: network.history.map((point) => ({ ...point })),
      view: null,
    },
  };
}

function buildExperimentPayload(name, params, baseSeed, runs, steps) {
  const gaps = [];
  const finalA = [];
  const finalB = [];
  const replicates = [];
  for (let run = 0; run < runs; run += 1) {
    const replicateSeed = (baseSeed + run * 9973) % 2147483647;
    const network = buildNetwork(params, replicateSeed);
    const initialInfectedIds = network.nodes.filter((node) => node.initial).map((node) => node.id);
    for (let step = 0; step < steps; step += 1) stepOutbreak(network);
    const finalMetrics = getMetrics(network);
    gaps.push(finalMetrics.gap);
    finalA.push(finalMetrics.A.cumulativeRate);
    finalB.push(finalMetrics.B.cumulativeRate);
    replicates.push({
      replicate: run + 1,
      seed: replicateSeed,
      initialRandomState: network.randomState,
      initialInfectedIds,
      protectedIds: network.nodes.filter((node) => node.protected).map((node) => node.id),
      finalInfectedIds: network.nodes.filter((node) => node.infected).map((node) => node.id),
      finalRecoveredIds: network.nodes.filter((node) => node.recovered).map((node) => node.id),
      infectionEvents: network.infectionEvents.map((ev) => ({ ...ev })),
      finalMetrics,
      unmatchedPairings: network.unmatched,
      history: network.history.map((point) => ({ ...point })),
    });
  }
  const sorted = [...gaps].sort((a, b) => a - b);
  return {
    format: 'network-atlas-repeated-experiment',
    version: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    scenario: {
      name,
      baseSeed,
      prng: (params.edgeChurn || 0) > 0 ? 'counter-fmix32-step-v1' : 'counter-fmix32-age-v1',
      parameters: { ...params },
    },
    design: { replicates: runs, stepsPerReplicate: steps, seedIncrement: 9973 },
    summary: {
      meanGap: mean(gaps),
      gapQuantile05: quantile(sorted, 0.05),
      gapQuantile95: quantile(sorted, 0.95),
      meanFinalA: mean(finalA),
      meanFinalB: mean(finalB),
      elapsedMilliseconds: 0,
    },
    replicates,
  };
}

let allOk = true;
const clone = (x) => JSON.parse(JSON.stringify(x));

try {
  // Gate 2: pinned toolchain
  const pin = fs.readFileSync(path.join(__dirname, 'lean-toolchain'), 'utf8').trim();
  allOk &= assertGate('G2_TOOLCHAIN_PIN', /^leanprover\/lean4:v\d+\.\d+\.\d+$/.test(pin), pin);

  // Gate 3: zero external dependencies
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'lake-manifest.json'), 'utf8'));
  const pkgCount = (manifest.packages || []).length;
  allOk &= assertGate('G3_ZERO_DEPS', pkgCount === 0, `packages=${pkgCount}`);

  // Gate 4: zero escape hatches across all *.lean files
  const leanFiles = fs.readdirSync(__dirname).filter((f) => f.endsWith('.lean')).sort();
  const bannedRe = /\b(sorry|admit|axiom|native_decide|unsafe|implemented_by|partial|opaque|set_option)\b|@\[extern\]/;
  const hits = [];
  for (const lf of leanFiles) {
    fs.readFileSync(path.join(__dirname, lf), 'utf8').split(/\r?\n/).forEach((ln, idx) => {
      const m = ln.match(bannedRe);
      if (m) hits.push(`${lf}:${idx + 1}: ${m[0]}`);
    });
  }
  allOk &= assertGate('G4_ZERO_ESCAPE_HATCHES', hits.length === 0, hits.length === 0 ? `0 hits in ${leanFiles.join(', ')}` : hits.join('; '));

  // Gate 6: crash/parse error contract (exit 2)
  console.log('\n--- Gate 6: Error / Parse Exit-Code Contract (expect exit 2) ---');
  const badJson = path.join(TMP_DIR, 'bad.json');
  fs.writeFileSync(badJson, '{bad json');
  const crashCases = [
    ['CLI_NO_ARGS', []],
    ['MISSING_SCENARIO', ['certify-scenario', path.join(TMP_DIR, 'missing.json')]],
    ['MISSING_REPLAY', ['certify-replay', path.join(TMP_DIR, 'missing.json')]],
    ['MISSING_EXP_REPLAY', ['certify-experiment-replay', path.join(TMP_DIR, 'missing.json')]],
    ['MALFORMED_JSON', ['certify-scenario', badJson]],
  ];
  for (const [name, args] of crashCases) {
    const r = runCert(args);
    allOk &= assertGate(`G6_${name}`, r.status === 2, `exit=${r.status}`);
  }

  // Gate 7: fresh preset scenarios + exact replay + repeated experiment + CSV (exit 0)
  console.log('\n--- Gate 7: Fresh Preset Certifications & Exact Replay (expect exit 0) ---');
  const seed = 271828;
  let baseScenario = null;
  let baseCsv = '';
  for (const [presetKey, preset] of Object.entries(PRESETS)) {
    const { label, ...params } = preset;
    const { network, payload } = buildScenarioPayload(label, params, seed, 25);
    const sp = path.join(TMP_DIR, `preset-${presetKey}.json`);
    fs.writeFileSync(sp, JSON.stringify(payload));
    const rId = runCert(['certify-scenario', sp]);
    allOk &= assertGate(`G7_ID_${presetKey}`, rId.status === 0 && rId.stdout.startsWith('CERTIFIED: PASS'), `exit=${rId.status} ${rId.stdout.replace(/\n/g, ' | ')}`);
    const rRep = runCert(['certify-replay', sp]);
    allOk &= assertGate(`G7_REPLAY_${presetKey}`, rRep.status === 0 && rRep.stdout.startsWith('CERTIFIED: PASS'), `exit=${rRep.status} ${rRep.stdout.replace(/\n/g, ' | ')}`);
    if (presetKey === 'equal') {
      baseScenario = payload;
      const meta = Object.entries({ seed, ...params }).map(([k, v]) => `# ${k},${v}`).join('\n');
      const rows = network.history.map((pt) => `${pt.t},${pt.A.toFixed(6)},${pt.B.toFixed(6)},${pt.infectedA.toFixed(6)},${pt.infectedB.toFixed(6)}`).join('\n');
      baseCsv = `${meta}\nstep,new_infection_A,new_infection_B,total_infected_A,total_infected_B\n${rows}\n`;
      const csvPath = path.join(TMP_DIR, 'preset-equal.csv');
      fs.writeFileSync(csvPath, baseCsv);
      const rCsv = runCert(['certify-csv', csvPath]);
      allOk &= assertGate('G7_CSV_equal', rCsv.status === 0 && rCsv.stdout.startsWith('CERTIFIED: PASS'), `exit=${rCsv.status}`);
    }
  }

  const { label: expLabel, ...expParams } = PRESETS.measlesPocket;
  const baseExp = buildExperimentPayload(expLabel, expParams, seed, 20, 20);
  const expPath = path.join(TMP_DIR, 'preset-experiment.json');
  fs.writeFileSync(expPath, JSON.stringify(baseExp));
  const rExpId = runCert(['certify-experiment', expPath]);
  allOk &= assertGate('G7_EXP_ID', rExpId.status === 0 && rExpId.stdout.startsWith('CERTIFIED: PASS'), `exit=${rExpId.status} ${rExpId.stdout.replace(/\n/g, ' | ')}`);
  const rExpRep = runCert(['certify-experiment-replay', expPath]);
  allOk &= assertGate('G7_EXP_REPLAY', rExpRep.status === 0 && rExpRep.stdout.startsWith('CERTIFIED: PASS'), `exit=${rExpRep.status} ${rExpRep.stdout.replace(/\n/g, ' | ')}`);

  // Minimum population bound (n = 10, including 100:1 minority ratio 1000 vs 10)
  const minRatioParams = { nA: 1000, nB: 10, sA: 0.99, sB: 0.50, cA: 0.01, cB: 0.10, kA: 6, kB: 12, pA: 0.05, pB: 0.10 };
  const { payload: minRatioPayload } = buildScenarioPayload('Minority 100:1 boundary', minRatioParams, seed, 25);
  const minRatioPath = path.join(TMP_DIR, 'boundary-1000-vs-10.json');
  fs.writeFileSync(minRatioPath, JSON.stringify(minRatioPayload));
  const rMinId = runCert(['certify-scenario', minRatioPath]);
  allOk &= assertGate('G7_ID_1000_vs_10', rMinId.status === 0 && rMinId.stdout.startsWith('CERTIFIED: PASS'), `exit=${rMinId.status}`);
  const rMinRep = runCert(['certify-replay', minRatioPath]);
  allOk &= assertGate('G7_REPLAY_1000_vs_10', rMinRep.status === 0 && rMinRep.stdout.startsWith('CERTIFIED: PASS'), `exit=${rMinRep.status} ${rMinRep.stdout.replace(/\n/g, ' | ')}`);

  // v2/v5 Protected Slots (In/Out × random/highest-degree/bridge × leaky effectiveness) + SIR Recovery (r > 0)
  const v2Cases = [
    ['v2_in_random', { ...PRESETS.caregiverBridge, protectionBudget: 120, protectionRule: 'random', protectionDirection: 'in', recoveryRate: 0 }],
    ['v2_in_deg_sir', { ...PRESETS.caregiverBridge, protectionBudget: 120, protectionRule: 'highest-degree', protectionDirection: 'in', recoveryRate: 0.15 }],
    ['v2_out_bridge_sir', { ...PRESETS.caregiverBridge, protectionBudget: 100, protectionRule: 'bridge', protectionDirection: 'out', recoveryRate: 0.20 }],
    ['v2_clamped_budget', { ...PRESETS.equal, nA: 20, nB: 20, protectionBudget: 500, protectionRule: 'bridge', protectionDirection: 'in', recoveryRate: 0.10 }],
    ['v5_in_leaky_sir', { ...PRESETS.caregiverBridge, protectionBudget: 120, protectionRule: 'highest-degree', protectionDirection: 'in', protectionEffectiveness: 0.7, recoveryRate: 0.15 }],
    ['v5_out_leaky_sir', { ...PRESETS.caregiverBridge, protectionBudget: 100, protectionRule: 'bridge', protectionDirection: 'out', protectionEffectiveness: 0.6, recoveryRate: 0.20 }],
    ['v5_zero_eff', { ...PRESETS.caregiverBridge, protectionBudget: 100, protectionRule: 'random', protectionDirection: 'in', protectionEffectiveness: 0, recoveryRate: 0 }],
    ['v6_dynamic_si', { ...PRESETS.hivCore, edgeChurn: 0.25 }],
    ['v6_dynamic_sir', { ...PRESETS.caregiverBridge, protectionBudget: 100, protectionRule: 'bridge', protectionDirection: 'in', protectionEffectiveness: 0.75, recoveryRate: 0.10, edgeChurn: 0.30 }],
    ['v7_both_leaky_sir', { ...PRESETS.caregiverBridge, protectionDirection: 'both', protectionInBudget: 100, protectionInRule: 'highest-degree', protectionInEffectiveness: 0.75, protectionOutBudget: 80, protectionOutRule: 'bridge', protectionOutEffectiveness: 0.65, recoveryRate: 0.12 }],
    ['v7_both_random_si', { ...PRESETS.hivCore, protectionDirection: 'both', protectionInBudget: 120, protectionInRule: 'random', protectionInEffectiveness: 0.85, protectionOutBudget: 90, protectionOutRule: 'random', protectionOutEffectiveness: 0.9 }],
    ['v7_both_dynamic_si', { ...PRESETS.hivCore, protectionDirection: 'both', protectionInBudget: 80, protectionInRule: 'highest-degree', protectionInEffectiveness: 0.7, protectionOutBudget: 60, protectionOutRule: 'bridge', protectionOutEffectiveness: 0.8, edgeChurn: 0.25 }],
  ];
  let sirScenario = null;
  for (const [tag, v2p] of v2Cases) {
    const { label: _l, ...cleanP } = v2p;
    const { payload } = buildScenarioPayload(tag, cleanP, seed, 25);
    const vp = path.join(TMP_DIR, `${tag}.json`);
    fs.writeFileSync(vp, JSON.stringify(payload));
    const rId = runCert(['certify-scenario', vp]);
    allOk &= assertGate(`G7_ID_${tag}`, rId.status === 0 && rId.stdout.startsWith('CERTIFIED: PASS'), `exit=${rId.status}`);
    const rRep = runCert(['certify-replay', vp]);
    allOk &= assertGate(`G7_REPLAY_${tag}`, rRep.status === 0 && rRep.stdout.startsWith('CERTIFIED: PASS'), `exit=${rRep.status} ${rRep.stdout.replace(/\n/g, ' | ')}`);
    if (tag === 'v2_out_bridge_sir') sirScenario = payload;
  }
  const v2Exp = buildExperimentPayload('v2 SIR + Bridge Out', {
    ...expParams, protectionBudget: 80, protectionRule: 'bridge', protectionDirection: 'out', recoveryRate: 0.15,
  }, seed, 10, 20);
  const v2ExpPath = path.join(TMP_DIR, 'v2-experiment.json');
  fs.writeFileSync(v2ExpPath, JSON.stringify(v2Exp));
  const rV2ExpId = runCert(['certify-experiment', v2ExpPath]);
  allOk &= assertGate('G7_V2_EXP_ID', rV2ExpId.status === 0 && rV2ExpId.stdout.startsWith('CERTIFIED: PASS'), `exit=${rV2ExpId.status}`);
  const rV2ExpRep = runCert(['certify-experiment-replay', v2ExpPath]);
  allOk &= assertGate('G7_V2_EXP_REPLAY', rV2ExpRep.status === 0 && rV2ExpRep.stdout.startsWith('CERTIFIED: PASS'), `exit=${rV2ExpRep.status} ${rV2ExpRep.stdout.replace(/\n/g, ' | ')}`);

  // v4 Coupled-run CRN pathwise monotonicity (SI and SIR on seed 321163)
  for (const [label, rec] of [['SI', 0], ['SIR', 0.20]]) {
    const crnSeed = 321163;
    const { label: _bl, ...baseP } = PRESETS.caregiverBridge;
    const { network: netBase, payload: payBase } = buildScenarioPayload(`crn_${label}_base`, { ...baseP, recoveryRate: rec, protectionBudget: 0 }, crnSeed, 20);
    const { network: netProt, payload: payProt } = buildScenarioPayload(`crn_${label}_prot`, { ...baseP, recoveryRate: rec, protectionBudget: 80, protectionRule: 'bridge', protectionDirection: 'out' }, crnSeed, 20);
    const pBase = path.join(TMP_DIR, `crn-${label}-base.json`);
    const pProt = path.join(TMP_DIR, `crn-${label}-prot.json`);
    fs.writeFileSync(pBase, JSON.stringify(payBase));
    fs.writeFileSync(pProt, JSON.stringify(payProt));
    const rBase = runCert(['certify-replay', pBase]);
    const rProt = runCert(['certify-replay', pProt]);
    let monoOk = rBase.status === 0 && rProt.status === 0;
    for (let id = 0; id < netBase.nodes.length; id += 1) {
      if (netProt.nodes[id].everInfected) {
        if (!netBase.nodes[id].everInfected || netProt.nodes[id].infectedAt < netBase.nodes[id].infectedAt) {
          monoOk = false;
          break;
        }
      }
    }
    allOk &= assertGate(`G7_CRN_${label}_MONOTONE`, monoOk, `baseReplay=${rBase.status} protReplay=${rProt.status} pathwiseMonotone=${monoOk}`);
  }

  // v5 Coupled-run CRN pathwise monotonicity across prevention effectiveness [0, 0.5, 0.8, 1.0]
  for (const dir of ['in', 'out']) {
    const crnSeed = 321163;
    const { label: _bl, ...baseP } = PRESETS.caregiverBridge;
    const effs = [0, 0.5, 0.8, 1.0];
    const runs = effs.map((eff) => {
      const { network, payload } = buildScenarioPayload(`crn_v5_${dir}_${eff}`, {
        ...baseP,
        recoveryRate: 0.15,
        protectionBudget: 120,
        protectionRule: 'highest-degree',
        protectionDirection: dir,
        protectionEffectiveness: eff,
      }, crnSeed, 20);
      const fp = path.join(TMP_DIR, `crn-v5-${dir}-${eff}.json`);
      fs.writeFileSync(fp, JSON.stringify(payload));
      const rep = runCert(['certify-replay', fp]);
      return { eff, network, rep };
    });
    let monoOk = runs.every((r) => r.rep.status === 0);
    for (let i = 0; i < runs.length - 1 && monoOk; i += 1) {
      const lessEff = runs[i].network;
      const moreEff = runs[i + 1].network;
      for (let id = 0; id < lessEff.nodes.length; id += 1) {
        if (moreEff.nodes[id].everInfected) {
          if (!lessEff.nodes[id].everInfected || moreEff.nodes[id].infectedAt < lessEff.nodes[id].infectedAt) {
            monoOk = false;
            break;
          }
        }
      }
    }
    allOk &= assertGate(`G7_CRN_V5_EFF_${dir.toUpperCase()}_MONOTONE`, monoOk, `replays=${runs.map((r) => r.rep.status).join(',')} pathwiseMonotone=${monoOk}`);
  }

  // Gate 8: adversarial injections (exit 1 + named violation)
  console.log('\n--- Gate 8: Adversarial Bug Injections (expect exit 1 + named tag) ---');
  function adv(name, cmd, file, content, tag) {
    const fp = path.join(TMP_DIR, file);
    fs.writeFileSync(fp, content);
    const r = runCert([cmd, fp]);
    const ok = r.status === 1 && r.stdout.includes(tag);
    allOk &= assertGate(`G8_${name}`, ok, `exit=${r.status} tag=${tag} found=${r.stdout.includes(tag)}`);
  }
  const advJson = (name, cmd, obj, mutate, tag) => {
    const c = clone(obj);
    mutate(c);
    adv(name, cmd, `${name}.json`, JSON.stringify(c), tag);
  };

  advJson('empty_scenario', 'certify-scenario', baseScenario, (d) => {
    d.scenario.parameters.nA = 0; d.scenario.parameters.nB = 0;
    d.network.nodes = []; d.network.edges = [];
  }, '[EMPTY_INPUT]');
  advJson('self_loop', 'certify-scenario', baseScenario, (d) => {
    d.network.edges.push([0, 0]); d.network.nodes[0].neighborIds.push(0); d.network.nodes[0].degree += 1;
  }, '[SELF_LOOP]');
  advJson('stub_conservation', 'certify-scenario', baseScenario, (d) => {
    d.current.unmatchedPairings += 1;
  }, '[STUB_CONSERVATION_MISMATCH]');
  advJson('risk_nan', 'certify-scenario', baseScenario, (d) => {
    d.network.nodes[0].risk = 'NaN';
  }, '[NON_FINITE_VALUE]');
  adv('risk_inf_overflow', 'certify-scenario', 'risk_inf.json',
    JSON.stringify(baseScenario).replace(`"risk":${baseScenario.network.nodes[0].risk}`, '"risk":1e309'),
    '[NON_FINITE_VALUE]');
  advJson('history_non_monotone', 'certify-scenario', baseScenario, (d) => {
    const last = d.history[d.history.length - 1];
    last.A = Math.max(0, last.A - 0.05);
  }, '[HISTORY_NON_MONOTONE]');
  advJson('replay_init_key_flip', 'certify-replay', baseScenario, (d) => {
    d.initialConditions.randomState = (d.initialConditions.randomState + 1) >>> 0;
  }, '[REPLAY_INIT_RANDOM_MISMATCH]');
  advJson('replay_edge_swap', 'certify-replay', baseScenario, (d) => {
    const [a, b] = d.network.edges[0];
    d.network.edges[0] = [a, (b + 1) % d.network.nodes.length];
  }, '[REPLAY_EDGES_MISMATCH]');
  advJson('prng_mismatch', 'certify-replay', baseScenario, (d) => {
    d.scenario.prng = 'mulberry32-legacy';
  }, '[PRNG_MISMATCH]');
  advJson('version_unsupported', 'certify-scenario', baseScenario, (d) => {
    d.version = 99;
  }, '[VERSION_MISMATCH]');
  advJson('exp_summary_nan', 'certify-experiment', baseExp, (d) => {
    d.summary.gapQuantile95 = 'NaN';
  }, '[NON_FINITE_VALUE]');
  advJson('exp_replay_init_key_flip', 'certify-experiment-replay', baseExp, (d) => {
    d.replicates[0].initialRandomState = (d.replicates[0].initialRandomState + 1) >>> 0;
  }, '[REPLAY_INIT_RANDOM_MISMATCH]');
  const headerOnly = baseCsv.trim().split(/\r?\n/).filter((l) => l.startsWith('#') || l.startsWith('step,')).join('\n') + '\n';
  adv('csv_header_only', 'certify-csv', 'header_only.csv', headerOnly, '[EMPTY_INPUT]');
  advJson('v2_sir_disjoint_break', 'certify-scenario', sirScenario, (d) => {
    const recNode = d.network.nodes.find((n) => n.recovered);
    recNode.infected = true;
  }, '[NODE_SIR_INVARIANT]');
  advJson('v2_prot_budget_break', 'certify-scenario', sirScenario, (d) => {
    const unprot = d.network.nodes.find((n) => !n.protected);
    unprot.protected = true;
  }, '[PROTECTION_BUDGET_MISMATCH]');
  advJson('v2_replay_prot_mismatch', 'certify-replay', sirScenario, (d) => {
    d.network.nodes[0].protected = !d.network.nodes[0].protected;
  }, '[REPLAY_PROTECTED_MISMATCH]');
  advJson('v3_event_source_corrupt', 'certify-replay', sirScenario, (d) => {
    d.current.infectionEvents[0].sourceId = (d.current.infectionEvents[0].sourceId + 1) % d.network.nodes.length;
  }, '[REPLAY_INFECTION_EVENTS_MISMATCH]');
  advJson('v3_event_not_edge', 'certify-scenario', sirScenario, (d) => {
    const ev = d.current.infectionEvents[0];
    const nbs = new Set(d.network.nodes[ev.nodeId].neighborIds);
    const nonNb = d.network.nodes.find((n) => n.id !== ev.nodeId && !nbs.has(n.id));
    ev.sourceId = nonNb.id;
  }, '[INFECTION_EVENT_NOT_EDGE]');
  advJson('v5_eff_out_of_range', 'certify-scenario', baseScenario, (d) => {
    d.scenario.parameters.protectionEffectiveness = 1.5;
  }, '[OUT_OF_RANGE]');
  advJson('v5_eff_nan', 'certify-scenario', baseScenario, (d) => {
    d.scenario.parameters.protectionEffectiveness = 'NaN';
  }, '[NON_FINITE_VALUE]');

  console.log(`\nOVERALL: ${allOk ? 'ALL CI GATES PASSED' : 'SOME CI GATES FAILED'}`);
  process.exitCode = allOk ? 0 : 1;
} finally {
  if (!KEEP_TMP) fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
