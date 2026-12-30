import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESETS, MAX_STEPS, SCHEMA_VERSION, OUTBREAK_PRNG_ID, OUTBREAK_PRNG_DYNAMIC_ID, DOMAIN_TX, DOMAIN_REC, DOMAIN_REW,
  buildNetwork, stepOutbreak, resetOutbreak, rewireEdges, getMetrics,
  toggleInitialInfection, balanceMixing, meanField, log10ToProbability,
  probabilityToLog10, log10ToPrevalence, prevalenceToLog10, LOG10_PREVALENCE_ZERO,
  formatProbability, mulberry32, binomialDegree, mix32, hashU32, uniformDraw,
} from '../src/model.js';

function edgeKey(edge) {
  return edge.a.id < edge.b.id ? `${edge.a.id}:${edge.b.id}` : `${edge.b.id}:${edge.a.id}`;
}

for (const [name, params] of Object.entries(PRESETS)) {
  test(`${name}: network is simple, reciprocal, and near target degree`, () => {
    const network = buildNetwork(params, 271828);
    const requestedCrossA = params.nA * params.kA * (1 - params.sA);
    const requestedCrossB = params.nB * params.kB * (1 - params.sB);
    assert.ok(Math.abs(requestedCrossA - requestedCrossB) < 1e-9, 'requested cross-group volume balance');
    const keys = new Set();
    for (const edge of network.edges) {
      assert.notEqual(edge.a, edge.b, 'self-link');
      assert.equal(edge.cross, edge.a.group !== edge.b.group, 'cross-group flag');
      assert.equal(keys.has(edgeKey(edge)), false, 'duplicate link');
      keys.add(edgeKey(edge));
    }
    for (const group of ['A', 'B']) {
      const nodes = network.nodes.filter((node) => node.group === group);
      const k = params[`k${group}`];
      const targetMean = nodes.reduce((sum, node) => sum + node.degreeTarget, 0) / nodes.length;
      const average = nodes.reduce((sum, node) => sum + node.neighbors.length, 0) / nodes.length;
      const se = Math.sqrt((0.75 * k) / nodes.length);
      assert.ok(Math.abs(targetMean - k) < Math.max(0.25, 3.5 * se), `${group} target mean ${targetMean} vs k=${k}`);
      assert.ok(Math.abs(average - targetMean) < Math.max(0.25, 0.08 * k), `${group} realized degree ${average} vs target ${targetMean}`);
    }
    const crossA = network.nodes.filter((node) => node.group === 'A').reduce((sum, node) => sum + node.neighbors.filter((neighbor) => neighbor.group === 'B').length, 0);
    const crossB = network.nodes.filter((node) => node.group === 'B').reduce((sum, node) => sum + node.neighbors.filter((neighbor) => neighbor.group === 'A').length, 0);
    assert.equal(crossA, crossB, 'cross-group edge reciprocity');
  });
}

test('same seed reproduces the network and initial infections', () => {
  const first = buildNetwork(PRESETS.measlesPocket, 12345);
  const second = buildNetwork(PRESETS.measlesPocket, 12345);
  assert.deepEqual(first.edges.map(edgeKey), second.edges.map(edgeKey));
  assert.deepEqual(first.nodes.map((node) => node.initial), second.nodes.map((node) => node.initial));
  assert.deepEqual(first.nodes.map((node) => node.position), second.nodes.map((node) => node.position));
  assert.deepEqual(first.nodes.map((node) => node.degreeTarget), second.nodes.map((node) => node.degreeTarget));
});

test('binomial degree sampler performs exactly 4k trials at p = 0.25', () => {
  const draws = [0.24, 0.25, 0.249, 0.75, 0.01, 0.99, 0.25, 0.2];
  let index = 0;
  const random = () => draws[index++];
  assert.equal(binomialDegree(2, random), 4);
  assert.equal(index, 8);
});

test('individual degree targets vary around k and remain binomial-bounded', () => {
  const network = buildNetwork(PRESETS.equal, 2468);
  const targets = network.nodes.map((node) => node.degreeTarget);
  assert.ok(new Set(targets).size > 3);
  assert.ok(targets.some((degree) => degree < PRESETS.equal.kA));
  assert.ok(targets.some((degree) => degree > PRESETS.equal.kA));
  for (const node of network.nodes) {
    assert.ok(node.degreeTarget >= 0 && node.degreeTarget <= 4 * PRESETS.equal.kA);
    assert.ok(node.neighbors.length <= node.degreeTarget);
  }
  const mean = targets.reduce((sum, degree) => sum + degree, 0) / targets.length;
  assert.ok(Math.abs(mean - PRESETS.equal.kA) < 0.5);
  const metrics = getMetrics(network);
  assert.equal(metrics.A.isolated, network.nodes.filter((node) => node.group === 'A' && node.neighbors.length === 0).length);
  assert.equal(metrics.B.isolated, network.nodes.filter((node) => node.group === 'B' && node.neighbors.length === 0).length);
});

test('new cases become infectious only in the following synchronous step', () => {
  const network = buildNetwork(PRESETS.caregiverBridge, 271828);
  const transmissions = stepOutbreak(network);
  for (const { node } of transmissions) assert.equal(node.infectedAt, 1);
  for (const node of network.nodes) assert.ok(node.infectedAt === null || node.infectedAt <= network.step);
});

test('discordant metric counts exactly the infectious–susceptible ties', () => {
  const network = buildNetwork(PRESETS.caregiverBridge, 3456);
  const expected = () => network.edges.filter((edge) => edge.a.infected !== edge.b.infected).length;
  assert.ok(expected() > 0);
  assert.equal(getMetrics(network).discordantEdges, expected());
  stepOutbreak(network);
  assert.equal(getMetrics(network).discordantEdges, expected());
  resetOutbreak(network);
  toggleInitialInfection(network, 0);
  assert.equal(getMetrics(network).discordantEdges, expected());
});

test('reset restores the exact initial state and outbreak trajectory', () => {
  const network = buildNetwork(PRESETS.caregiverBridge, 9981);
  const initial = network.nodes.map((node) => node.infected);
  const initialRandomState = network.randomState;
  for (let i = 0; i < 5; i += 1) stepOutbreak(network);
  const firstRun = network.nodes.map((node) => node.infectedAt);
  assert.equal(network.randomState, initialRandomState);
  resetOutbreak(network);
  assert.deepEqual(network.nodes.map((node) => node.infected), initial);
  assert.equal(network.step, 0);
  assert.equal(network.history.length, 1);
  assert.equal(network.randomState, initialRandomState);
  for (let i = 0; i < 5; i += 1) stepOutbreak(network);
  assert.deepEqual(network.nodes.map((node) => node.infectedAt), firstRun);
});

test('counter-based hash is deterministic, domain-separated, asymmetric, and in [0, 1)', () => {
  assert.equal(SCHEMA_VERSION, 7);
  assert.equal(OUTBREAK_PRNG_ID, 'counter-fmix32-age-v1');
  assert.equal(OUTBREAK_PRNG_DYNAMIC_ID, 'counter-fmix32-step-v1');
  const h0 = hashU32(0, 0, 0, 0, 0);
  assert.notEqual(h0, 0, 'Weyl constant avoids fmix32 zero fixed point');
  assert.equal(hashU32(42, DOMAIN_TX, 3, 7, 11), hashU32(42, DOMAIN_TX, 3, 7, 11));
  assert.notEqual(hashU32(42, DOMAIN_TX, 3, 7, 11), hashU32(42, DOMAIN_REC, 3, 7, 11));
  assert.notEqual(hashU32(42, DOMAIN_TX, 3, 7, 11), hashU32(42, DOMAIN_REW, 3, 7, 11));
  assert.notEqual(hashU32(42, DOMAIN_REC, 3, 7, 11), hashU32(42, DOMAIN_REW, 3, 7, 11));
  assert.notEqual(hashU32(42, DOMAIN_TX, 3, 7, 11), hashU32(42, DOMAIN_TX, 3, 11, 7));
  assert.equal(mix32(0), 0);
  for (let i = 0; i < 64; i += 1) {
    const u = uniformDraw(0x9e3779b9, DOMAIN_TX, i, i * 3, i * 7 + 1);
    assert.ok(u >= 0 && u < 1);
  }
});

test('PRNG state advances and can resume the exact random sequence', () => {
  const random = mulberry32(12345);
  const initialState = random.getState();
  random();
  assert.notEqual(random.getState(), initialState);
  const exportedState = random.getState();
  const expected = [random(), random(), random()];
  const resumed = mulberry32(exportedState);
  assert.deepEqual([resumed(), resumed(), resumed()], expected);
});

test('initial infections can only be edited at step zero', () => {
  const network = buildNetwork(PRESETS.equal, 42);
  const before = network.nodes[0].infected;
  assert.equal(toggleInitialInfection(network, 0), true);
  assert.equal(network.nodes[0].infected, !before);
  stepOutbreak(network);
  assert.equal(toggleInitialInfection(network, 0), false);
});

test('mixing balance preserves reciprocal requested cross volume', () => {
  const balanced = balanceMixing({ ...PRESETS.measlesPocket, sA: 0.97 }, 'A');
  const left = balanced.nA * balanced.kA * (1 - balanced.sA);
  const right = balanced.nB * balanced.kB * (1 - balanced.sB);
  assert.ok(Math.abs(left - right) < 1e-9);
});

test('mean-field equation matches independent binomial contacts', () => {
  const network = buildNetwork(PRESETS.equal, 42);
  const result = meanField(network);
  const p = network.params;
  assert.equal(result.eA, result.eB);
  assert.equal(result.riskA, result.riskB);
  assert.ok(Math.abs(result.riskA - (1 - (1 - p.pA * p.cA) ** p.kA)) < 1e-12);
});

test('log10 controls cover 0.01% to 100% with readable labels', () => {
  assert.equal(log10ToProbability(-2), 0.0001);
  assert.equal(log10ToProbability(0), 0.01);
  assert.equal(log10ToProbability(2), 1);
  assert.ok(Math.abs(probabilityToLog10(0.12) - Math.log10(12)) < 1e-12);
  assert.equal(formatProbability(0.0001), '0.010%');
  assert.equal(formatProbability(0.01), '1.00%');
  assert.equal(formatProbability(0.12), '12.0%');
  assert.equal(formatProbability(1), '100%');
});

test('log10 initial prevalence controls cover exact 0% and 0.1% to 100%', () => {
  assert.equal(log10ToPrevalence(LOG10_PREVALENCE_ZERO), 0);
  assert.equal(prevalenceToLog10(0), LOG10_PREVALENCE_ZERO);
  assert.ok(Math.abs(log10ToPrevalence(-1) - 0.001) < 1e-12);
  assert.ok(Math.abs(log10ToPrevalence(0) - 0.01) < 1e-12);
  assert.ok(Math.abs(log10ToPrevalence(1) - 0.1) < 1e-12);
  assert.equal(log10ToPrevalence(2), 1);
  for (const val of [0.05, 0.12, 0.32, 0.40]) {
    assert.ok(Math.abs(log10ToPrevalence(prevalenceToLog10(val)) - val) < 1e-12);
  }
  assert.equal(formatProbability(0), '0%');
  assert.equal(formatProbability(0.001), '0.10%');
});

test('maximum-size network supports 2,000 people and mean target degree 16', () => {
  const params = { ...PRESETS.equal, nA: 1000, nB: 1000, kA: 16, kB: 16 };
  const network = buildNetwork(params, 777);
  assert.equal(network.nodes.length, 2000);
  const metrics = getMetrics(network);
  assert.ok(Math.abs(metrics.A.avgDegree - 16) < 0.15);
  assert.ok(Math.abs(metrics.B.avgDegree - 16) < 0.15);
  assert.ok(network.edges.length > 15000);
  stepOutbreak(network);
  assert.equal(network.step, 1);
});

test('small dense networks retain near-target degree', () => {
  const network = buildNetwork({ ...PRESETS.equal, nA: 50, nB: 50, kA: 16, kB: 16, sA: 1, sB: 1 }, 88);
  const metrics = getMetrics(network);
  assert.ok(metrics.A.avgDegree > 14);
  assert.ok(metrics.B.avgDegree > 14);
});

test('cumulative metrics exclude initial infections', () => {
  const network = buildNetwork(PRESETS.caregiverBridge, 271828);
  const initial = getMetrics(network);
  assert.equal(initial.A.cumulativeRate, 0);
  assert.equal(initial.B.cumulativeRate, 0);
  stepOutbreak(network);
  const after = getMetrics(network);
  assert.ok(after.A.cumulativeRate >= 0 && after.A.cumulativeRate <= 1);
  assert.ok(after.B.cumulativeRate >= 0 && after.B.cumulativeRate <= 1);
});


test('main outbreak supports exactly 500 synchronous steps', () => {
  assert.equal(MAX_STEPS, 500);
  const network = buildNetwork({ ...PRESETS.equal, nA: 50, nB: 50, cA: 0, cB: 0 }, 5150);
  for (let step = 0; step < MAX_STEPS; step += 1) stepOutbreak(network);
  assert.equal(network.step, 500);
  assert.equal(network.history.length, 501);
});

test('minimum-size network supports 10 people per group and 100:1 group ratio', () => {
  const small = buildNetwork(balanceMixing({ ...PRESETS.equal, nA: 10, nB: 10, kA: 4, kB: 4, cA: 0.2, cB: 0.2 }, 'A'), 271828);
  assert.equal(small.nodes.length, 20);
  stepOutbreak(small);
  const mSmall = getMetrics(small);
  assert.ok(Number.isFinite(mSmall.gap));

  const ratio = buildNetwork(balanceMixing({ ...PRESETS.hivCore, nA: 1000, nB: 10, sA: 0.99, kA: 6, kB: 12 }, 'A'), 271828);
  assert.equal(ratio.nodes.length, 1010);
  stepOutbreak(ratio);
  const mRatio = getMetrics(ratio);
  assert.equal(mRatio.A.n, 1000);
  assert.equal(mRatio.B.n, 10);
  assert.ok(Number.isFinite(mRatio.B.cumulativeRate));
});

test('protected slots: In blocks acquisition among initially susceptible, Out blocks onward across all nodes', () => {
  const netIn = buildNetwork({
    ...PRESETS.equal, protectionBudget: 100, protectionRule: 'highest-degree', protectionDirection: 'in',
  }, 271828);
  const protIn = netIn.nodes.filter((n) => n.protected);
  assert.equal(protIn.length, 100);
  for (const n of protIn) {
    assert.equal(n.initial, false, 'In-protected node cannot be an initial seed');
    assert.equal(n.risk, 0, 'In-protected node has zero acquisition risk');
  }
  for (let i = 0; i < 15; i += 1) stepOutbreak(netIn);
  for (const n of protIn) assert.equal(n.everInfected, false, 'In-protected node never acquires infection');

  const netOut = buildNetwork({
    ...PRESETS.equal, nA: 20, nB: 20, protectionBudget: 500, protectionRule: 'bridge', protectionDirection: 'out',
  }, 271828);
  assert.equal(netOut.nodes.filter((n) => n.protected).length, 40, 'Budget clamps to eligible node count');
  const before = getMetrics(netOut).A.everInfected + getMetrics(netOut).B.everInfected;
  for (let i = 0; i < 10; i += 1) stepOutbreak(netOut);
  const after = getMetrics(netOut).A.everInfected + getMetrics(netOut).B.everInfected;
  assert.equal(after, before, '100% Out-protected network produces zero new transmissions');
});

test('SIR recovery conserves S + I + R = n and keeps everInfected monotone while active infected declines', () => {
  const net = buildNetwork({
    ...PRESETS.equal, recoveryRate: 0.25,
  }, 271828);
  for (let i = 0; i < 30; i += 1) stepOutbreak(net);
  const m = getMetrics(net);
  for (const g of ['A', 'B']) {
    assert.equal(m[g].everInfected, m[g].infected + m[g].recovered);
    assert.equal(m[g].everInfected, net.nodes.filter((n) => n.group === g && n.initial).length + m[g].cumulative);
  }
  assert.ok(m.A.recovered + m.B.recovered > 0, 'some infected nodes recover at r = 0.25');
  for (let i = 1; i < net.history.length; i += 1) {
    assert.ok(net.history[i].everA >= net.history[i - 1].everA - 1e-12);
    assert.ok(net.history[i].everB >= net.history[i - 1].everB - 1e-12);
  }
});

test('infectionEvents records exact transmission tree and clears on reset', () => {
  const net = buildNetwork({ ...PRESETS.caregiverBridge, recoveryRate: 0.15 }, 271828);
  assert.equal(net.infectionEvents.length, 0);
  for (let i = 0; i < 15; i += 1) stepOutbreak(net);
  const m = getMetrics(net);
  assert.equal(net.infectionEvents.length, m.A.cumulative + m.B.cumulative);
  const seen = new Set();
  for (const ev of net.infectionEvents) {
    assert.equal(seen.has(ev.nodeId), false, 'each node infected at most once');
    seen.add(ev.nodeId);
    const dst = net.nodes[ev.nodeId];
    const src = net.nodes[ev.sourceId];
    assert.equal(dst.infectedAt, ev.step);
    assert.ok(src.infectedAt < ev.step, 'source infected strictly before transmission step');
    assert.ok(dst.neighbors.includes(src), 'transmission occurs along a graph edge');
  }
  resetOutbreak(net);
  assert.equal(net.infectionEvents.length, 0);
});

test('CRN infection-age coupling: protection is strictly monotone pathwise for both SI and SIR', () => {
  const budgets = [0, 20, 60, 120];
  for (const recoveryRate of [0, 0.25]) {
    for (const protectionDirection of ['in', 'out']) {
      for (const protectionRule of ['random', 'highest-degree', 'bridge']) {
        const nets = budgets.map((protectionBudget) => buildNetwork({
          ...PRESETS.caregiverBridge,
          nA: 120,
          nB: 40,
          protectionBudget,
          protectionRule,
          protectionDirection,
          recoveryRate,
        }, 321163));
        for (let step = 0; step < 15; step += 1) {
          for (const net of nets) stepOutbreak(net);
          for (let b = 0; b < nets.length - 1; b += 1) {
            const lessProt = nets[b];
            const moreProt = nets[b + 1];
            for (let id = 0; id < lessProt.nodes.length; id += 1) {
              const nLess = lessProt.nodes[id];
              const nMore = moreProt.nodes[id];
              if (nMore.everInfected) {
                assert.equal(
                  nLess.everInfected,
                  true,
                  `r=${recoveryRate} dir=${protectionDirection} rule=${protectionRule} step=${step + 1} node=${id}`,
                );
                assert.ok(
                  nMore.infectedAt >= nLess.infectedAt,
                  'infection time must not advance under more protection',
                );
              }
            }
          }
        }
      }
    }
  }
});

test('CRN infection-age coupling: pA/pB and recoveryRate are strictly monotone pathwise', () => {
  const lowP = buildNetwork({ ...PRESETS.caregiverBridge, nA: 120, nB: 40, pA: 0.08, pB: 0.08, recoveryRate: 0.2 }, 7777);
  const highP = buildNetwork({ ...PRESETS.caregiverBridge, nA: 120, nB: 40, pA: 0.20, pB: 0.20, recoveryRate: 0.2 }, 7777);
  const lowR = buildNetwork({ ...PRESETS.caregiverBridge, nA: 120, nB: 40, pA: 0.15, pB: 0.15, recoveryRate: 0.1 }, 7777);
  const highR = buildNetwork({ ...PRESETS.caregiverBridge, nA: 120, nB: 40, pA: 0.15, pB: 0.15, recoveryRate: 0.35 }, 7777);
  for (let step = 0; step < 15; step += 1) {
    stepOutbreak(lowP);
    stepOutbreak(highP);
    stepOutbreak(lowR);
    stepOutbreak(highR);
    for (let id = 0; id < lowP.nodes.length; id += 1) {
      if (lowP.nodes[id].everInfected) {
        assert.equal(highP.nodes[id].everInfected, true);
        assert.ok(lowP.nodes[id].infectedAt >= highP.nodes[id].infectedAt);
      }
      if (highR.nodes[id].everInfected) {
        assert.equal(lowR.nodes[id].everInfected, true);
        assert.ok(highR.nodes[id].infectedAt >= lowR.nodes[id].infectedAt);
      }
    }
  }
});

test('transmissions deduplicate recipients and are invariant to neighbor list order', () => {
  const netA = buildNetwork({ ...PRESETS.caregiverBridge, nA: 80, nB: 40, pA: 0.4, pB: 0.4, recoveryRate: 0.15 }, 4242);
  const netB = buildNetwork({ ...PRESETS.caregiverBridge, nA: 80, nB: 40, pA: 0.4, pB: 0.4, recoveryRate: 0.15 }, 4242);
  for (const node of netB.nodes) node.neighbors.reverse();
  for (let step = 0; step < 8; step += 1) {
    const txA = stepOutbreak(netA);
    const txB = stepOutbreak(netB);
    assert.equal(new Set(txA.map((t) => t.node.id)).size, txA.length, 'each newly infected node appears once');
    assert.deepEqual(
      txA.map((t) => [t.node.id, t.source.id]),
      txB.map((t) => [t.node.id, t.source.id]),
      'transmission sources are independent of neighbor iteration order',
    );
  }
});

test('boundary transmission probabilities p = 0 and p = 1 behave exactly', () => {
  const zeroP = buildNetwork({ ...PRESETS.equal, nA: 40, nB: 40, pA: 0, pB: 0 }, 101);
  assert.equal(stepOutbreak(zeroP).length, 0);

  const oneP = buildNetwork({ ...PRESETS.equal, nA: 40, nB: 40, pA: 1, pB: 1 }, 101);
  const expected = oneP.nodes.filter((n) => !n.infected && n.neighbors.some((nb) => nb.infected)).length;
  const tx = stepOutbreak(oneP);
  assert.equal(tx.length, expected);
});

test('localSaturation measures directed share of active infectious contacts already infected or recovered', () => {
  const zeroInf = buildNetwork({ ...PRESETS.equal, nA: 20, nB: 20, cA: 0, cB: 0 }, 101);
  const mZero = getMetrics(zeroInf);
  assert.equal(mZero.localSaturation, null);
  assert.equal(mZero.A.localSaturation, null);
  assert.equal(mZero.B.localSaturation, null);

  const allInf = buildNetwork({ ...PRESETS.equal, nA: 20, nB: 20, cA: 1, cB: 1, kA: 4, kB: 4 }, 202);
  const mAll = getMetrics(allInf);
  assert.equal(mAll.localSaturation, 1);
  assert.equal(mAll.A.localSaturation, 1);
  assert.equal(mAll.B.localSaturation, 1);

  const sirNet = buildNetwork({ ...PRESETS.caregiverBridge, recoveryRate: 0.15 }, 303);
  for (let i = 0; i < 6; i += 1) stepOutbreak(sirNet);
  const mSir = getMetrics(sirNet);
  let stubs = 0;
  let sat = 0;
  for (const node of sirNet.nodes) {
    if (!node.infected) continue;
    stubs += node.neighbors.length;
    sat += node.neighbors.filter((nb) => nb.everInfected).length;
  }
  assert.equal(mSir.localSaturation, stubs ? sat / stubs : null);
  assert.ok(mSir.localSaturation > 0 && mSir.localSaturation <= 1);
});

test('protectionEffectiveness normalization preserves 0, defaults undefined/null/NaN to 1, and clamps to [0, 1]', () => {
  const defNet = buildNetwork({ ...PRESETS.equal, protectionBudget: 20 }, 101);
  assert.equal(defNet.params.protectionEffectiveness, 1);

  const nullNet = buildNetwork({ ...PRESETS.equal, protectionBudget: 20, protectionEffectiveness: null }, 101);
  assert.equal(nullNet.params.protectionEffectiveness, 1);

  const nanNet = buildNetwork({ ...PRESETS.equal, protectionBudget: 20, protectionEffectiveness: Number.NaN }, 101);
  assert.equal(nanNet.params.protectionEffectiveness, 1);

  const zeroNet = buildNetwork({ ...PRESETS.equal, protectionBudget: 20, protectionEffectiveness: 0 }, 101);
  assert.equal(zeroNet.params.protectionEffectiveness, 0);

  const lowNet = buildNetwork({ ...PRESETS.equal, protectionBudget: 20, protectionEffectiveness: -0.4 }, 101);
  assert.equal(lowNet.params.protectionEffectiveness, 0);

  const highNet = buildNetwork({ ...PRESETS.equal, protectionBudget: 20, protectionEffectiveness: 1.8 }, 101);
  assert.equal(highNet.params.protectionEffectiveness, 1);
});

test('protectionEffectiveness = 0 matches protectionBudget = 0 identically across steps', () => {
  for (const protectionDirection of ['in', 'out']) {
    const noProt = buildNetwork({
      ...PRESETS.caregiverBridge, nA: 100, nB: 50, protectionBudget: 0, protectionDirection, recoveryRate: 0.15,
    }, 8642);
    const zeroEff = buildNetwork({
      ...PRESETS.caregiverBridge, nA: 100, nB: 50, protectionBudget: 80, protectionRule: 'highest-degree',
      protectionDirection, protectionEffectiveness: 0, recoveryRate: 0.15,
    }, 8642);
    assert.deepEqual(zeroEff.edges.map(edgeKey), noProt.edges.map(edgeKey));
    assert.deepEqual(zeroEff.nodes.map((n) => n.initial), noProt.nodes.map((n) => n.initial));
    assert.equal(zeroEff.nodes.filter((n) => n.protected).length, 80);
    assert.equal(getMetrics(zeroEff).discordantEdges, getMetrics(noProt).discordantEdges);
    for (let id = 0; id < noProt.nodes.length; id += 1) {
      assert.ok(Math.abs(zeroEff.nodes[id].risk - noProt.nodes[id].risk) < 1e-12);
    }
    for (let step = 0; step < 10; step += 1) {
      stepOutbreak(noProt);
      stepOutbreak(zeroEff);
      assert.deepEqual(zeroEff.nodes.map((n) => n.infectedAt), noProt.nodes.map((n) => n.infectedAt));
      assert.deepEqual(zeroEff.nodes.map((n) => n.recoveredAt), noProt.nodes.map((n) => n.recoveredAt));
      assert.deepEqual(zeroEff.infectionEvents, noProt.infectionEvents);
      assert.equal(getMetrics(zeroEff).discordantEdges, getMetrics(noProt).discordantEdges);
    }
  }
});

test('leaky protection matches exact In/Out risk formulas, produces breakthroughs, and updates live frontier', () => {
  // In-direction leaky risk and breakthrough infection
  const netInLeaky = buildNetwork({
    ...PRESETS.equal, nA: 100, nB: 100, pA: 0.4, pB: 0.4, cA: 0.2, cB: 0.2,
    protectionBudget: 120, protectionRule: 'highest-degree', protectionDirection: 'in',
    protectionEffectiveness: 0.5,
  }, 5555);
  const netInFull = buildNetwork({
    ...PRESETS.equal, nA: 100, nB: 100, pA: 0.4, pB: 0.4, cA: 0.2, cB: 0.2,
    protectionBudget: 120, protectionRule: 'highest-degree', protectionDirection: 'in',
    protectionEffectiveness: 1,
  }, 5555);
  assert.ok(getMetrics(netInLeaky).discordantEdges > getMetrics(netInFull).discordantEdges,
    'leaky In frontier includes infectious->protected ties excluded under 100% blocking');
  for (const node of netInLeaky.nodes) {
    if (node.infected || node.recovered) continue;
    const m = node.neighbors.filter((nb) => nb.infected).length;
    const pEff = node.protected ? 0.4 * 0.5 : 0.4;
    const expected = 1 - (1 - pEff) ** m;
    assert.ok(Math.abs(node.risk - expected) < 1e-12);
  }
  for (let i = 0; i < 12; i += 1) stepOutbreak(netInLeaky);
  const breakthroughs = netInLeaky.nodes.filter((n) => n.protected && n.everInfected);
  assert.ok(breakthroughs.length > 0, 'leaky In protection allows breakthrough infections while keeping protected=true');

  // Out-direction leaky risk and breakthrough onward transmission
  const netOutLeaky = buildNetwork({
    ...PRESETS.equal, nA: 100, nB: 100, pA: 0.4, pB: 0.4, cA: 0.2, cB: 0.2,
    protectionBudget: 120, protectionRule: 'highest-degree', protectionDirection: 'out',
    protectionEffectiveness: 0.6,
  }, 5555);
  const netOutFull = buildNetwork({
    ...PRESETS.equal, nA: 100, nB: 100, pA: 0.4, pB: 0.4, cA: 0.2, cB: 0.2,
    protectionBudget: 120, protectionRule: 'highest-degree', protectionDirection: 'out',
    protectionEffectiveness: 1,
  }, 5555);
  assert.ok(getMetrics(netOutLeaky).discordantEdges > getMetrics(netOutFull).discordantEdges,
    'leaky Out frontier includes protected infectious->susceptible ties excluded under 100% blocking');
  for (const node of netOutLeaky.nodes) {
    if (node.infected || node.recovered) continue;
    const unprotInf = node.neighbors.filter((nb) => nb.infected && !nb.protected).length;
    const protInf = node.neighbors.filter((nb) => nb.infected && nb.protected).length;
    assert.equal(node.infectiousNeighbors, unprotInf + protInf);
    const expected = 1 - ((1 - 0.4) ** unprotInf) * ((1 - 0.4 * 0.4) ** protInf);
    assert.ok(Math.abs(node.risk - expected) < 1e-12);
  }
  for (let i = 0; i < 6; i += 1) stepOutbreak(netOutLeaky);
  const protTransmissions = netOutLeaky.infectionEvents.filter((ev) => netOutLeaky.nodes[ev.sourceId].protected);
  assert.ok(protTransmissions.length > 0, 'leaky Out protection allows onward transmission from protected sources');
});

test('CRN infection-age coupling: protectionEffectiveness is strictly monotone pathwise for SI and SIR', () => {
  const effs = [0, 0.4, 0.8, 1];
  for (const recoveryRate of [0, 0.25]) {
    for (const protectionDirection of ['in', 'out']) {
      for (const protectionRule of ['random', 'highest-degree', 'bridge']) {
        const nets = effs.map((protectionEffectiveness) => buildNetwork({
          ...PRESETS.caregiverBridge,
          nA: 120,
          nB: 40,
          pA: 0.15,
          pB: 0.15,
          protectionBudget: 80,
          protectionRule,
          protectionDirection,
          protectionEffectiveness,
          recoveryRate,
        }, 321163));
        for (let step = 0; step < 15; step += 1) {
          for (const net of nets) stepOutbreak(net);
          for (let e = 0; e < nets.length - 1; e += 1) {
            const lessEff = nets[e];
            const moreEff = nets[e + 1];
            for (let id = 0; id < lessEff.nodes.length; id += 1) {
              const nLess = lessEff.nodes[id];
              const nMore = moreEff.nodes[id];
              if (nMore.everInfected) {
                assert.equal(
                  nLess.everInfected,
                  true,
                  `r=${recoveryRate} dir=${protectionDirection} rule=${protectionRule} eff=${effs[e]}->${effs[e + 1]} step=${step + 1} node=${id}`,
                );
                assert.ok(
                  nMore.infectedAt >= nLess.infectedAt,
                  'infection time must not advance under higher prevention effectiveness',
                );
              }
            }
          }
        }
      }
    }
  }
});

test('CRN infection-age coupling: protectionBudget is strictly monotone pathwise at intermediate effectiveness', () => {
  const budgets = [0, 30, 80, 140];
  for (const protectionDirection of ['in', 'out']) {
    const nets = budgets.map((protectionBudget) => buildNetwork({
      ...PRESETS.caregiverBridge,
      nA: 120,
      nB: 40,
      protectionBudget,
      protectionRule: 'highest-degree',
      protectionDirection,
      protectionEffectiveness: 0.6,
      recoveryRate: 0.15,
    }, 9090));
    for (let step = 0; step < 15; step += 1) {
      for (const net of nets) stepOutbreak(net);
      for (let b = 0; b < nets.length - 1; b += 1) {
        const lessProt = nets[b];
        const moreProt = nets[b + 1];
        for (let id = 0; id < lessProt.nodes.length; id += 1) {
          if (moreProt.nodes[id].everInfected) {
            assert.equal(lessProt.nodes[id].everInfected, true);
            assert.ok(moreProt.nodes[id].infectedAt >= lessProt.nodes[id].infectedAt);
          }
        }
      }
    }
  }
});

test('edgeChurn normalization defaults undefined/null/NaN to 0, clamps to [0, 1], and switches PRNG ID', () => {
  const nDef = buildNetwork({ ...PRESETS.equal, edgeChurn: undefined }, 101);
  const nNull = buildNetwork({ ...PRESETS.equal, edgeChurn: null }, 101);
  const nNaN = buildNetwork({ ...PRESETS.equal, edgeChurn: Number.NaN }, 101);
  const nNeg = buildNetwork({ ...PRESETS.equal, edgeChurn: -0.5 }, 101);
  const nHigh = buildNetwork({ ...PRESETS.equal, edgeChurn: 2.5 }, 101);
  assert.equal(nDef.params.edgeChurn, 0);
  assert.equal(nNull.params.edgeChurn, 0);
  assert.equal(nNaN.params.edgeChurn, 0);
  assert.equal(nNeg.params.edgeChurn, 0);
  assert.equal(nHigh.params.edgeChurn, 1);
  assert.equal(nDef.prng, OUTBREAK_PRNG_ID);
  assert.equal(nHigh.prng, OUTBREAK_PRNG_DYNAMIC_ID);
});

test('edgeChurn > 0 strictly conserves simple-graph invariant, per-node degrees, cross degrees, and edge partition', () => {
  const net = buildNetwork({ ...PRESETS.caregiverBridge, nA: 120, nB: 60, edgeChurn: 0.4 }, 4242);
  const initDegrees = net.nodes.map((node) => node.neighbors.length);
  const initCrossDegrees = net.nodes.map((node) => node.neighbors.filter((nb) => nb.group !== node.group).length);
  const initEdgeCount = net.edges.length;
  const initCrossEdges = net.edges.filter((e) => e.cross).length;
  const initEdgeSet = new Set(net.edges.map(edgeKey));

  for (let step = 0; step < 30; step += 1) {
    stepOutbreak(net);
    assert.equal(net.edges.length, initEdgeCount);
    assert.equal(net.edges.filter((e) => e.cross).length, initCrossEdges);
    const seen = new Set();
    for (const e of net.edges) {
      assert.notEqual(e.a.id, e.b.id, 'no self-loops after rewiring');
      assert.equal(e.cross, e.a.group !== e.b.group, 'cross flag remains accurate');
      const k = edgeKey(e);
      assert.equal(seen.has(k), false, 'no duplicate edges after rewiring');
      seen.add(k);
    }
    for (const node of net.nodes) {
      assert.equal(node.neighbors.length, initDegrees[node.id], 'total degree conserved');
      const crossDeg = node.neighbors.filter((nb) => nb.group !== node.group).length;
      assert.equal(crossDeg, initCrossDegrees[node.id], 'cross-group degree conserved');
      for (const nb of node.neighbors) {
        assert.ok(seen.has(edgeKey({ a: node, b: nb })), 'adjacency list matches edge list');
      }
    }
  }
  const finalEdgeSet = new Set(net.edges.map(edgeKey));
  let diff = 0;
  for (const k of initEdgeSet) if (!finalEdgeSet.has(k)) diff += 1;
  assert.ok(diff > 0, 'rewiring must actually change edges when edgeChurn > 0');
});

test('resetOutbreak restores exact initial edges and reproduces identical dynamic-edge trajectory', () => {
  const net = buildNetwork({ ...PRESETS.hivCore, nA: 150, nB: 40, edgeChurn: 0.35 }, 7777);
  const initKeys = net.edges.map(edgeKey).sort();
  for (let s = 0; s < 15; s += 1) stepOutbreak(net);
  const run1Edges = net.edges.map(edgeKey).sort();
  const run1Events = net.infectionEvents.map((e) => ({ ...e }));

  resetOutbreak(net);
  assert.deepEqual(net.edges.map(edgeKey).sort(), initKeys);
  assert.equal(rewireEdges(net, 0) > 0, true);
  resetOutbreak(net);
  assert.deepEqual(net.edges.map(edgeKey).sort(), initKeys);

  for (let s = 0; s < 15; s += 1) stepOutbreak(net);
  assert.deepEqual(net.edges.map(edgeKey).sort(), run1Edges);
  assert.deepEqual(net.infectionEvents, run1Events);
});

test('CRN step-keyed coupling under edgeChurn > 0: protection and pA/pB are strictly monotone pathwise in SI', () => {
  const budgets = [0, 30, 80];
  for (const protectionDirection of ['in', 'out']) {
    const nets = budgets.map((protectionBudget) => buildNetwork({
      ...PRESETS.equal,
      nA: 100,
      nB: 40,
      protectionBudget,
      protectionRule: 'highest-degree',
      protectionDirection,
      protectionEffectiveness: 0.65,
      recoveryRate: 0,
      edgeChurn: 0.3,
    }, 31415));
    for (let step = 0; step < 15; step += 1) {
      for (const net of nets) stepOutbreak(net);
      // Exogenous graph sequence must be identical across paired counterfactuals
      assert.deepEqual(nets[0].edges.map(edgeKey), nets[1].edges.map(edgeKey));
      assert.deepEqual(nets[1].edges.map(edgeKey), nets[2].edges.map(edgeKey));
      for (let b = 0; b < nets.length - 1; b += 1) {
        const lessProt = nets[b];
        const moreProt = nets[b + 1];
        for (let id = 0; id < lessProt.nodes.length; id += 1) {
          if (moreProt.nodes[id].everInfected) {
            assert.equal(lessProt.nodes[id].everInfected, true);
            assert.ok(moreProt.nodes[id].infectedAt >= lessProt.nodes[id].infectedAt);
          }
        }
      }
    }
  }
});

test('contact turnover reduces artificial localSaturation on clustered chronic SI outbreaks', () => {
  const base = { ...PRESETS.equal, nA: 240, nB: 80, kA: 4, kB: 4, pA: 0.08, pB: 0.08, cA: 0.04, cB: 0.04, recoveryRate: 0 };
  const staticNet = buildNetwork({ ...base, edgeChurn: 0 }, 2026);
  const churnNet = buildNetwork({ ...base, edgeChurn: 0.5 }, 2026);
  let staticSatSum = 0;
  let churnSatSum = 0;
  const steps = 12;
  for (let s = 0; s < steps; s += 1) {
    stepOutbreak(staticNet);
    stepOutbreak(churnNet);
    staticSatSum += getMetrics(staticNet).localSaturation ?? 0;
    churnSatSum += getMetrics(churnNet).localSaturation ?? 0;
  }
  assert.ok(
    churnSatSum / steps < staticSatSum / steps,
    `expected lower mean localSaturation with churn (${(churnSatSum / steps).toFixed(3)}) than static (${(staticSatSum / steps).toFixed(3)})`,
  );
});

test('Both mode: independent In (!initial) and Out (all nodes) allocation, count-balance telemetry, and decoupled PRNG streams', () => {
  const base = {
    ...PRESETS.caregiverBridge,
    nA: 120,
    nB: 60,
    protectionDirection: 'both',
    protectionInRule: 'random',
    protectionOutRule: 'random',
    protectionInEffectiveness: 0.7,
    protectionOutEffectiveness: 0.8,
  };
  const net0 = buildNetwork({ ...base, protectionInBudget: 0, protectionOutBudget: 50 }, 5150);
  const net1 = buildNetwork({ ...base, protectionInBudget: 40, protectionOutBudget: 50 }, 5150);
  const net2 = buildNetwork({ ...base, protectionInBudget: 40, protectionOutBudget: 0 }, 5150);

  // Decoupled PRNG: changing In budget from 0 -> 40 must NOT perturb Out allocation
  const outIds0 = net0.nodes.filter((n) => n.protectedOut).map((n) => n.id);
  const outIds1 = net1.nodes.filter((n) => n.protectedOut).map((n) => n.id);
  assert.deepEqual(outIds0, outIds1, 'In budget change must not perturb Out random draw');

  // Decoupled PRNG: changing Out budget from 0 -> 50 must NOT perturb In allocation
  const inIds1 = net1.nodes.filter((n) => n.protectedIn).map((n) => n.id);
  const inIds2 = net2.nodes.filter((n) => n.protectedIn).map((n) => n.id);
  assert.deepEqual(inIds1, inIds2, 'Out budget change must not perturb In random draw');

  // Eligibility & telemetry invariants
  for (const node of net1.nodes) {
    if (node.protectedIn) assert.equal(node.initial, false, 'In-protected node cannot be initially infected');
    assert.equal(node.protected, node.protectedIn || node.protectedOut, 'protected is union of In and Out');
  }
  const m = getMetrics(net1);
  assert.equal(m.protectedInTotal, 40);
  assert.equal(m.protectedOutTotal, 50);
  assert.equal(m.protectedInTotal + m.protectedOutTotal - m.protectedBothTotal, m.protectedTotal);
  assert.equal(m.protectedOutInitialTotal + m.protectedOutLatentTotal, m.protectedOutTotal);
});

test('Both mode: combined leaky risk formula p_g(1-e_in)(1-e_out), breakthroughs, and toggleInitialInfection semantics', () => {
  const net = buildNetwork({
    ...PRESETS.equal,
    nA: 100,
    nB: 40,
    cA: 0.2,
    cB: 0.2,
    pA: 0.4,
    pB: 0.4,
    protectionDirection: 'both',
    protectionInBudget: 50,
    protectionInRule: 'highest-degree',
    protectionInEffectiveness: 0.5,
    protectionOutBudget: 60,
    protectionOutRule: 'bridge',
    protectionOutEffectiveness: 0.6,
  }, 8080);

  // Verify exact closed-form node risk for every susceptible node
  for (const node of net.nodes) {
    if (node.infected || node.recovered) {
      assert.equal(node.risk, 0);
      continue;
    }
    const pBase = node.group === 'A' ? net.params.pA : net.params.pB;
    const pIn = node.protectedIn ? pBase * (1 - 0.5) : pBase;
    const pInOut = pIn * (1 - 0.6);
    const unprotInf = node.neighbors.filter((nb) => nb.infected && !nb.protectedOut).length;
    const protInf = node.neighbors.filter((nb) => nb.infected && nb.protectedOut).length;
    const expected = 1 - ((1 - pIn) ** unprotInf) * ((1 - pInOut) ** protInf);
    assert.ok(Math.abs(node.risk - expected) < 1e-12, `node ${node.id} risk mismatch: ${node.risk} vs ${expected}`);
  }

  // Verify toggleInitialInfection clears protectedIn while preserving protectedOut
  const dualNode = net.nodes.find((n) => !n.initial && n.protectedIn && n.protectedOut);
  assert.ok(dualNode, 'expected at least one dual-protected susceptible node');
  assert.equal(toggleInitialInfection(net, dualNode.id), true);
  assert.equal(dualNode.initial, true);
  assert.equal(dualNode.protectedIn, false, 'toggling to initial clears protectedIn');
  assert.equal(dualNode.protectedOut, true, 'toggling to initial preserves protectedOut');
  assert.equal(dualNode.protected, true, 'protected remains true via protectedOut');
});

test('Both mode: strict pathwise CRN monotonicity across In/Out budgets and effectiveness (SI, SIR, and SI+edgeChurn)', () => {
  const configs = [
    { label: 'static-SI', recoveryRate: 0, edgeChurn: 0 },
    { label: 'static-SIR', recoveryRate: 0.12, edgeChurn: 0 },
    { label: 'churn-SI', recoveryRate: 0, edgeChurn: 0.25 },
  ];
  for (const { label, recoveryRate, edgeChurn } of configs) {
    const base = {
      ...PRESETS.equal,
      nA: 90,
      nB: 40,
      protectionDirection: 'both',
      protectionInRule: 'random',
      protectionOutRule: 'highest-degree',
      protectionInBudget: 30,
      protectionOutBudget: 30,
      protectionInEffectiveness: 0.5,
      protectionOutEffectiveness: 0.5,
      recoveryRate,
      edgeChurn,
    };
    const sweeps = [
      ['inBudget', [0, 30, 70].map((v) => ({ ...base, protectionInBudget: v }))],
      ['outBudget', [0, 30, 70].map((v) => ({ ...base, protectionOutBudget: v }))],
      ['inEff', [0, 0.5, 1].map((v) => ({ ...base, protectionInEffectiveness: v }))],
      ['outEff', [0, 0.5, 1].map((v) => ({ ...base, protectionOutEffectiveness: v }))],
    ];
    for (const [axis, paramList] of sweeps) {
      const nets = paramList.map((p) => buildNetwork(p, 9001));
      for (let step = 0; step < 12; step += 1) {
        for (const net of nets) stepOutbreak(net);
        for (let k = 0; k < nets.length - 1; k += 1) {
          const less = nets[k];
          const more = nets[k + 1];
          for (let id = 0; id < less.nodes.length; id += 1) {
            if (more.nodes[id].everInfected) {
              assert.equal(less.nodes[id].everInfected, true, `${label} ${axis} step=${step + 1} node=${id}`);
              assert.ok(
                more.nodes[id].infectedAt >= less.nodes[id].infectedAt,
                `${label} ${axis} step=${step + 1} node=${id} infection time must not advance`,
              );
            }
          }
        }
      }
    }
  }
});

