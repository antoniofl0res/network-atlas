import { buildNetwork, stepOutbreak, getMetrics } from './model.js';

self.onmessage = (event) => {
  const { params, seed } = event.data;
  const runs = Math.min(100, Math.max(1, Math.round(Number(event.data.runs) || 30)));
  const steps = Math.min(500, Math.max(1, Math.round(Number(event.data.steps) || 8)));
  const gaps = [];
  const finalA = [];
  const finalB = [];
  const replicates = [];
  const started = performance.now();

  for (let run = 0; run < runs; run += 1) {
    const replicateSeed = (seed + run * 9973) % 2147483647;
    const network = buildNetwork(params, replicateSeed);
    const initialInfectedIds = network.nodes.filter((node) => node.initial).map((node) => node.id);
    const protectedIds = network.nodes.filter((node) => node.protected).map((node) => node.id);
    const protectedInIds = network.nodes.filter((node) => node.protectedIn).map((node) => node.id);
    const protectedOutIds = network.nodes.filter((node) => node.protectedOut).map((node) => node.id);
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
      protectedIds,
      protectedInIds,
      protectedOutIds,
      finalInfectedIds: network.nodes.filter((node) => node.infected).map((node) => node.id),
      finalRecoveredIds: network.nodes.filter((node) => node.recovered).map((node) => node.id),
      infectionEvents: network.infectionEvents.map((ev) => ({ ...ev })),
      finalMetrics,
      unmatchedPairings: network.unmatched,
      history: network.history.map((point) => ({ ...point })),
    });
    self.postMessage({ type: 'progress', completed: run + 1, total: runs });
  }

  self.postMessage({
    type: 'result',
    baseSeed: seed,
    params: { ...params },
    steps,
    replicates,
    gaps,
    finalA,
    finalB,
    elapsed: performance.now() - started,
  });
};
