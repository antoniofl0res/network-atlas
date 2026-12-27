import { buildNetwork, stepOutbreak, getMetrics } from './model.js';

self.onmessage = (event) => {
  const { params, seed, runs = 30, steps = 8 } = event.data;
  const gaps = [];
  const finalA = [];
  const finalB = [];
  const started = performance.now();

  for (let run = 0; run < runs; run += 1) {
    const network = buildNetwork(params, (seed + run * 9973) % 2147483647);
    for (let step = 0; step < steps; step += 1) stepOutbreak(network);
    const metrics = getMetrics(network);
    gaps.push(metrics.gap);
    finalA.push(metrics.A.cumulativeRate);
    finalB.push(metrics.B.cumulativeRate);
    self.postMessage({ type: 'progress', completed: run + 1 });
  }

  self.postMessage({ type: 'result', gaps, finalA, finalB, elapsed: performance.now() - started });
};
