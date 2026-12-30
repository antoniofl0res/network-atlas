import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  PRESETS,
  MAX_STEPS,
  SCHEMA_VERSION,
  OUTBREAK_PRNG_ID,
  OUTBREAK_PRNG_DYNAMIC_ID,
  buildNetwork,
  stepOutbreak,
  getMetrics,
} from '../src/model.js';
import {
  normalizeConfig,
  runExperiment,
  buildCertifiablePayload,
  computeSeed,
} from '../scripts/run-experiment.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'run-experiment.mjs');
const EXAMPLE_CONFIG = path.join(REPO_ROOT, 'examples', 'experiment.json');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function smallBaseConfig(overrides = {}) {
  return {
    name: 'Test experiment',
    preset: 'equal',
    baseParams: { nA: 40, nB: 20, kA: 4, kB: 4, sA: 0.9, sB: 0.8, cA: 0.1, cB: 0.1, pA: 0.15, pB: 0.15 },
    balanceMixing: 'A',
    runs: 4,
    steps: 6,
    baseSeed: 7,
    seedStride: 9973,
    checkpoints: [3, 6],
    baselineArm: 'base',
    arms: [
      { id: 'base', label: 'Baseline', params: { protectionBudget: 0 } },
      {
        id: 'prot',
        label: 'Protected',
        params: {
          protectionBudget: 12,
          protectionRule: 'highest-degree',
          protectionDirection: 'in',
          protectionEffectiveness: 0.85,
        },
      },
    ],
    ...overrides,
  };
}

test('computeSeed and runExperiment match src/experiment-worker.js seed & final metrics exactly', () => {
  const baseSeed = 42;
  const runs = 3;
  const steps = 8;
  const params = {
    ...PRESETS.equal,
    nA: 30,
    nB: 15,
    kA: 4,
    kB: 4,
    sA: 0.9,
    sB: 0.8,
    protectionBudget: 5,
    protectionRule: 'bridge',
    protectionDirection: 'in',
    protectionEffectiveness: 0.8,
    recoveryRate: 0.05,
  };
  delete params.label;

  for (let r = 0; r < runs; r += 1) {
    assert.equal(computeSeed(baseSeed, r, 9973), (baseSeed + r * 9973) % 2147483647);
  }
  assert.equal(computeSeed(-1, 0, 9973), 2147483646);

  const result = runExperiment({
    preset: 'equal',
    baseParams: {
      nA: params.nA,
      nB: params.nB,
      kA: params.kA,
      kB: params.kB,
      sA: params.sA,
      sB: params.sB,
      cA: params.cA,
      cB: params.cB,
      pA: params.pA,
      pB: params.pB,
      protectionBudget: params.protectionBudget,
      protectionRule: params.protectionRule,
      protectionDirection: params.protectionDirection,
      protectionEffectiveness: params.protectionEffectiveness,
      recoveryRate: params.recoveryRate,
    },
    runs,
    steps,
    baseSeed,
    seedStride: 9973,
    includeReplicates: true,
    arms: [{ id: 'single', label: 'Single arm' }],
  });

  const arm = result.arms[0];
  assert.equal(result.schemaVersion, SCHEMA_VERSION);
  assert.equal(arm.prng, OUTBREAK_PRNG_ID);
  assert.equal(arm.replicates.length, runs);

  for (let r = 0; r < runs; r += 1) {
    const workerSeed = (baseSeed + r * 9973) % 2147483647;
    const net = buildNetwork(params, workerSeed);
    for (let s = 0; s < steps; s += 1) stepOutbreak(net);
    const workerMetrics = getMetrics(net);

    const rep = arm.replicates[r];
    assert.equal(rep.replicate, r + 1);
    assert.equal(rep.seed, workerSeed);
    assert.equal(rep.initialRandomState, net.randomState);
    assert.equal(rep.unmatchedPairings, net.unmatched);
    assert.deepEqual(rep.finalMetrics, workerMetrics);
    assert.deepEqual(rep.infectionEvents, net.infectionEvents);
    assert.deepEqual(rep.history, net.history);
    assert.deepEqual(rep.finalInfectedIds, net.nodes.filter((n) => n.infected).map((n) => n.id));
    assert.deepEqual(rep.finalRecoveredIds, net.nodes.filter((n) => n.recovered).map((n) => n.id));
  }
});

test('strict validation rejects unknown top-level, arm, and param keys and bad ranges/enums', () => {
  assert.throws(
    () => normalizeConfig({ ...smallBaseConfig(), bogusKey: 123 }),
    /Unknown key\(s\) in config: bogusKey/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({
      arms: [{ id: 'a', extraField: true }],
    })),
    /Unknown key\(s\) in arms\[0\]: extraField/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({
      baseParams: { protectionEff: 0.5 },
    })),
    /Unknown key\(s\) in baseParams: protectionEff.*protectionEffectiveness/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({
      arms: [{ id: 'a', params: { protectionEff: 0.5 } }],
    })),
    /Unknown key\(s\) in arms\[0\]\.params: protectionEff/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({
      baseParams: { protectionRule: 'degree' },
    })),
    /protectionRule/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({
      baseParams: { protectionInRule: 'invalid' },
    })),
    /protectionInRule/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({
      baseParams: { protectionDirection: 'bidirectional' },
    })),
    /protectionDirection/,
  );
  assert.throws(
    () => normalizeConfig({
      runs: 2,
      steps: 2,
      arms: [{ id: 'a', params: { nA: 10, nB: 10 } }],
    }),
    /Missing required core parameter/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({ baseParams: { recoveryRate: 0.6 } })),
    /recoveryRate/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({ baseParams: { recoveryRate: -0.01 } })),
    /recoveryRate/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({ baseParams: { edgeChurn: 1.2 } })),
    /edgeChurn/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({ baseParams: { protectionBudget: -1 } })),
    /protectionBudget/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({ baseParams: { protectionOutBudget: -5 } })),
    /protectionOutBudget/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({ baseParams: { protectionInEffectiveness: 1.5 } })),
    /protectionInEffectiveness/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({ baseParams: { nA: 0 } })),
    /nA/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({ balanceMixing: true })),
    /balanceMixing/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({ checkpoints: [10] })),
    /checkpoints\[0\]/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({
      arms: [{ id: 'dup' }, { id: 'dup' }],
      baselineArm: 'dup',
    })),
    /unique/,
  );
  assert.throws(
    () => normalizeConfig(smallBaseConfig({ baselineArm: 'missing' })),
    /baselineArm/,
  );
});

test('mixing reciprocity warning fires when unbalanced and clears with balanceMixing A or B', () => {
  const unbalanced = smallBaseConfig({
    balanceMixing: false,
    baseParams: { nA: 40, nB: 20, kA: 4, kB: 4, sA: 0.9, sB: 0.9, cA: 0.1, cB: 0.1, pA: 0.15, pB: 0.15 },
    arms: [{ id: 'base', params: {} }],
    baselineArm: null,
  });
  const normUnbal = normalizeConfig(unbalanced);
  assert.equal(normUnbal.warnings.length, 1);
  assert.match(normUnbal.warnings[0], /balanceMixing/);

  const balA = normalizeConfig({ ...unbalanced, balanceMixing: 'A' });
  assert.equal(balA.warnings.length, 0);
  const pA = balA.arms[0].params;
  assert.ok(Math.abs(pA.nA * pA.kA * (1 - pA.sA) - pA.nB * pA.kB * (1 - pA.sB)) < 1e-9);

  const balB = normalizeConfig({ ...unbalanced, balanceMixing: 'B' });
  assert.equal(balB.warnings.length, 0);
  const pB = balB.arms[0].params;
  assert.ok(Math.abs(pB.nA * pB.kA * (1 - pB.sA) - pB.nB * pB.kB * (1 - pB.sB)) < 1e-9);

  assert.throws(
    () => normalizeConfig({
      ...unbalanced,
      balanceMixing: 'A',
      baseParams: { ...unbalanced.baseParams, kB: 0 },
    }),
    /0 total stubs/,
  );
});

test('in, out, and both protection modes bound coverages in [0, 1], count dual slots, and stratify both-mode', () => {
  const cfg = smallBaseConfig({
    runs: 3,
    steps: 5,
    checkpoints: [5],
    baseParams: { nA: 20, nB: 20, kA: 4, kB: 4, sA: 0.8, sB: 0.8, cA: 0.25, cB: 0.25, pA: 0.25, pB: 0.25 },
    arms: [
      { id: 'base', label: 'Baseline', params: { protectionBudget: 0 } },
      {
        id: 'in_full',
        label: 'In full',
        params: {
          protectionDirection: 'in',
          protectionBudget: 100,
          protectionRule: 'random',
          protectionEffectiveness: 0.9,
        },
      },
      {
        id: 'out_full',
        label: 'Out full',
        params: {
          protectionDirection: 'out',
          protectionBudget: 100,
          protectionRule: 'random',
          protectionEffectiveness: 0.9,
        },
      },
      {
        id: 'both_mode',
        label: 'Both',
        params: {
          protectionDirection: 'both',
          protectionInBudget: 25,
          protectionInRule: 'highest-degree',
          protectionInEffectiveness: 0.8,
          protectionOutBudget: 35,
          protectionOutRule: 'bridge',
          protectionOutEffectiveness: 0.7,
        },
      },
    ],
  });

  const result = runExperiment(cfg);
  assert.equal(result.warnings.length, 0);

  for (const arm of result.arms) {
    const p = arm.checkpoints['5'].pooled;
    for (const k of ['coverageInA', 'coverageInB', 'coverageOutA', 'coverageOutB', 'coverageAnyA', 'coverageAnyB']) {
      assert.ok(p[k] >= 0 && p[k] <= 1, `${arm.id}.${k}=${p[k]} must be in [0, 1]`);
    }
  }

  const outPooled = result.arms.find((a) => a.id === 'out_full').checkpoints['5'].pooled;
  assert.equal(outPooled.coverageOutA, 1);
  assert.equal(outPooled.coverageOutB, 1);
  assert.equal(outPooled.coverageAnyA, 1);
  assert.equal(outPooled.coverageAnyB, 1);
  assert.ok(outPooled.protectedOutInitialA + outPooled.protectedOutInitialB > 0);
  assert.ok(outPooled.protectedOutLatentA + outPooled.protectedOutLatentB > 0);

  const bothArm = result.arms.find((a) => a.id === 'both_mode');
  const bothPooled = bothArm.checkpoints['5'].pooled;
  const bothComp = result.comparisons.both_mode_vs_base['5'];
  const expectedSlots = bothPooled.protectedInA + bothPooled.protectedInB + bothPooled.protectedOutA + bothPooled.protectedOutB;
  assert.equal(bothComp.slotsDeliveredArm, expectedSlots);
  assert.equal(bothComp.slotsDeliveredBaseline, 0);
  assert.equal(bothComp.incrementalSlotsDelivered, expectedSlots);
  if (bothComp.pooledAvertedTotal > 0) {
    assert.ok(Math.abs(bothComp.nnt - expectedSlots / bothComp.pooledAvertedTotal) < 1e-12);
  }
  assert.ok(bothPooled.protectedBothA + bothPooled.protectedBothB > 0);

  for (const key of [
    'A_protected',
    'A_unprotected',
    'B_protected',
    'B_unprotected',
    'A_protectedInOnly',
    'A_protectedOutOnly',
    'A_protectedBoth',
    'B_protectedInOnly',
    'B_protectedOutOnly',
    'B_protectedBoth',
  ]) {
    assert.ok(Object.hasOwn(bothComp.personMatched, key), `Missing personMatched.${key}`);
  }
  // In single-direction mode, both-only strata are omitted
  const inComp = result.comparisons.in_full_vs_base['5'];
  assert.equal(inComp.personMatched.A_protectedInOnly, undefined);
  assert.equal(inComp.personMatched.B_protectedBoth, undefined);
});

test('comparisons expose symmetric A/B aversion, gap deltas, and naive effectiveness', () => {
  const result = runExperiment(smallBaseConfig({ runs: 5, steps: 8, checkpoints: [4, 8] }));
  const comp = result.comparisons.prot_vs_base['8'];

  assert.equal(comp.crnMatched, true);
  assert.equal(comp.crnMismatchReason, null);
  assert.equal(comp.pooledAvertedTotal, comp.pooledAvertedA + comp.pooledAvertedB);
  assert.ok(Object.hasOwn(comp, 'avertedAPerRun'));
  assert.ok(Object.hasOwn(comp, 'avertedBPerRun'));
  assert.ok(Object.hasOwn(comp, 'disparityGapDeltaPerRun'));
  assert.ok(Object.hasOwn(comp, 'absDisparityGapDeltaPerRun'));
  assert.ok(Object.hasOwn(comp, 'naiveWithinArmEffectivenessA'));
  assert.ok(Object.hasOwn(comp, 'naiveWithinArmEffectivenessB'));
  assert.ok(Math.abs(comp.avertedPerRun.mean - (comp.avertedAPerRun.mean + comp.avertedBPerRun.mean)) < 1e-12);
  assert.ok(comp.naiveWithinArmEffectivenessA === null || Number.isFinite(comp.naiveWithinArmEffectivenessA));
  assert.ok(comp.naiveWithinArmEffectivenessB === null || Number.isFinite(comp.naiveWithinArmEffectivenessB));
});

test('CRN mismatch guard flags mismatched nB and edgeChurn toggle with warnings and null personMatched', () => {
  const result = runExperiment({
    preset: 'equal',
    balanceMixing: false,
    runs: 2,
    steps: 4,
    baseSeed: 1,
    checkpoints: [4],
    baselineArm: 'base',
    arms: [
      { id: 'base', params: { nA: 30, nB: 30, sA: 0.8, sB: 0.8, edgeChurn: 0 } },
      { id: 'diff_nb', params: { nA: 30, nB: 20, sA: 0.8, sB: 0.7, edgeChurn: 0 } },
      { id: 'diff_churn', params: { nA: 30, nB: 30, sA: 0.8, sB: 0.8, edgeChurn: 0.1 } },
    ],
  });

  const cNb = result.comparisons.diff_nb_vs_base['4'];
  assert.equal(cNb.crnMatched, false);
  assert.match(cNb.crnMismatchReason, /nB/);
  assert.equal(cNb.personMatched, null);

  const cChurn = result.comparisons.diff_churn_vs_base['4'];
  assert.equal(cChurn.crnMatched, false);
  assert.match(cChurn.crnMismatchReason, /edgeChurn/);
  assert.equal(cChurn.personMatched, null);
  assert.equal(result.arms.find((a) => a.id === 'diff_churn').prng, OUTBREAK_PRNG_DYNAMIC_ID);

  assert.ok(result.warnings.some((w) => w.includes('diff_nb_vs_base')));
  assert.ok(result.warnings.some((w) => w.includes('diff_churn_vs_base')));
});

test('steps > MAX_STEPS executes and appends a warning', () => {
  const result = runExperiment(smallBaseConfig({
    runs: 1,
    steps: MAX_STEPS + 1,
    checkpoints: [MAX_STEPS + 1],
    baseParams: { nA: 10, nB: 10, kA: 2, kB: 2, sA: 0.9, sB: 0.9, cA: 0.1, cB: 0.1, pA: 0.05, pB: 0.05 },
    arms: [{ id: 'only', params: {} }],
    baselineArm: null,
  }));
  assert.equal(result.experiment.steps, MAX_STEPS + 1);
  assert.ok(result.warnings.some((w) => w.includes(`MAX_STEPS=${MAX_STEPS}`)));
  assert.equal(result.arms[0].checkpoints[String(MAX_STEPS + 1)].step, MAX_STEPS + 1);
});

test('non-first baselineArm preserves original config.arms order in payload.arms', () => {
  const result = runExperiment(smallBaseConfig({
    runs: 2,
    steps: 3,
    checkpoints: [3],
    baselineArm: 'base',
    arms: [
      { id: 'first_prot', label: 'First', params: { protectionBudget: 5 } },
      { id: 'base', label: 'Middle baseline', params: { protectionBudget: 0 } },
      { id: 'last_prot', label: 'Last', params: { protectionBudget: 10, protectionRule: 'bridge' } },
    ],
  }));

  assert.deepEqual(
    result.arms.map((a) => a.id),
    ['first_prot', 'base', 'last_prot'],
  );
  assert.ok(Object.hasOwn(result.comparisons, 'first_prot_vs_base'));
  assert.ok(Object.hasOwn(result.comparisons, 'last_prot_vs_base'));
});

test('CLI subprocess: --help, example config, stdin, --out, and --export-certifiable', () => {
  // --help
  const helpOut = execFileSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' });
  assert.match(helpOut, /--export-certifiable/);
  assert.match(helpOut, /schema v7/);
  assert.doesNotMatch(helpOut, /PrEP/i);

  // examples/experiment.json --summary-only
  const exRaw = execFileSync(process.execPath, [CLI_PATH, '--config', EXAMPLE_CONFIG, '--summary-only'], {
    encoding: 'utf8',
  });
  const exPayload = JSON.parse(exRaw);
  assert.equal(exPayload.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(exPayload.warnings, []);
  assert.equal(exPayload.arms.length, 3);
  assert.equal(exPayload.arms[0].replicates, undefined);
  assert.ok(Object.hasOwn(exPayload.comparisons, 'random_in_vs_baseline'));
  assert.ok(Object.hasOwn(exPayload.comparisons, 'degree_in_vs_baseline'));

  // stdin, --out, and --export-certifiable together with --summary-only
  const tmpDir = makeTempDir('network-atlas-cli-test-');
  try {
    const outFile = path.join(tmpDir, 'summary.json');
    const certDir = path.join(tmpDir, 'cert');
    const cfgJson = JSON.stringify(smallBaseConfig({
      runs: 2,
      steps: 4,
      checkpoints: [4],
      includeReplicates: true,
    }));

    const res = spawnSync(
      process.execPath,
      [CLI_PATH, '--config', '-', '--out', outFile, '--summary-only', '--export-certifiable', certDir],
      { input: cfgJson, encoding: 'utf8' },
    );
    assert.equal(res.status, 0, res.stderr);

    const summary = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.equal(summary.arms[0].replicates, undefined);

    for (const armId of ['base', 'prot']) {
      const certPath = path.join(certDir, `${armId}.json`);
      assert.ok(fs.existsSync(certPath), `Expected ${certPath}`);
      const doc = JSON.parse(fs.readFileSync(certPath, 'utf8'));

      assert.equal(doc.format, 'network-atlas-repeated-experiment');
      assert.equal(doc.version, SCHEMA_VERSION);
      assert.equal(typeof doc.exportedAt, 'string');
      assert.equal(doc.scenario.baseSeed, 7);
      assert.equal(doc.scenario.prng, OUTBREAK_PRNG_ID);
      assert.equal(typeof doc.scenario.name, 'string');
      assert.equal(typeof doc.scenario.description, 'string');
      for (const k of [
        'nA', 'nB', 'sA', 'sB', 'cA', 'cB', 'kA', 'kB', 'pA', 'pB',
        'protectionBudget', 'protectionRule', 'protectionDirection', 'protectionEffectiveness',
        'protectionInBudget', 'protectionInRule', 'protectionInEffectiveness',
        'protectionOutBudget', 'protectionOutRule', 'protectionOutEffectiveness',
        'recoveryRate', 'edgeChurn',
      ]) {
        assert.ok(Object.hasOwn(doc.scenario.parameters, k), `Missing parameter ${k}`);
      }
      assert.equal(doc.design.replicates, 2);
      assert.equal(doc.design.stepsPerReplicate, 4);
      assert.equal(doc.design.seedIncrement, 9973);
      assert.equal(typeof doc.design.note, 'string');
      for (const k of ['meanGap', 'gapQuantile05', 'gapQuantile95', 'meanFinalA', 'meanFinalB', 'elapsedMilliseconds']) {
        assert.equal(typeof doc.summary[k], 'number');
        assert.ok(Number.isFinite(doc.summary[k]));
      }
      assert.equal(doc.replicates.length, 2);
      for (let i = 0; i < doc.replicates.length; i += 1) {
        const rep = doc.replicates[i];
        assert.equal(rep.replicate, i + 1);
        assert.equal(rep.seed, (7 + i * 9973) % 2147483647);
        assert.equal(rep.initialRandomState, ((rep.seed ^ 0x9e3779b9) >>> 0));
        assert.ok(Array.isArray(rep.initialInfectedIds));
        assert.ok(Array.isArray(rep.protectedIds));
        assert.ok(Array.isArray(rep.protectedInIds));
        assert.ok(Array.isArray(rep.protectedOutIds));
        assert.ok(Array.isArray(rep.finalInfectedIds));
        assert.ok(Array.isArray(rep.finalRecoveredIds));
        assert.ok(Array.isArray(rep.infectionEvents));
        assert.equal(typeof rep.unmatchedPairings, 'number');
        assert.equal(rep.history.length, 5);
        assert.equal(rep.finalMetrics.step, 4);
      }
    }

    // Reject seedStride !== 9973
    const badStride = spawnSync(
      process.execPath,
      [CLI_PATH, '--config', '-', '--export-certifiable', certDir],
      { input: JSON.stringify(smallBaseConfig({ seedStride: 123 })), encoding: 'utf8' },
    );
    assert.equal(badStride.status, 1);
    assert.match(badStride.stderr, /seedStride === 9973/);

    // Reject baseSeed < 0
    const badSeed = spawnSync(
      process.execPath,
      [CLI_PATH, '--config', '-', '--export-certifiable', certDir],
      { input: JSON.stringify(smallBaseConfig({ baseSeed: -1 })), encoding: 'utf8' },
    );
    assert.equal(badSeed.status, 1);
    assert.match(badSeed.stderr, /baseSeed >= 0/);

    // Reject unsafe arm id with path traversal
    const badArmId = spawnSync(
      process.execPath,
      [CLI_PATH, '--config', '-', '--export-certifiable', certDir],
      {
        input: JSON.stringify(smallBaseConfig({ baselineArm: null, arms: [{ id: '../evil' }] })),
        encoding: 'utf8',
      },
    );
    assert.equal(badArmId.status, 1);
    assert.match(badArmId.stderr, /Unsafe arm id/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildCertifiablePayload works directly and enforces seedStride and baseSeed constraints', () => {
  const result = runExperiment(smallBaseConfig({
    runs: 2,
    steps: 3,
    checkpoints: [3],
    includeReplicates: true,
    arms: [{ id: 'a', label: 'Arm A', params: {} }],
    baselineArm: null,
  }));

  const cert = buildCertifiablePayload(result.arms[0], result.experiment);
  assert.equal(cert.format, 'network-atlas-repeated-experiment');
  assert.equal(cert.version, 7);
  assert.equal(cert.design.seedIncrement, 9973);

  assert.throws(
    () => buildCertifiablePayload(result.arms[0], { ...result.experiment, seedStride: 100 }),
    /9973/,
  );
  assert.throws(
    () => buildCertifiablePayload(result.arms[0], { ...result.experiment, baseSeed: -5 }),
    /baseSeed >= 0/,
  );
});
