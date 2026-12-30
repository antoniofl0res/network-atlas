export const GROUP = { A: 0, B: 1 };
export const MAX_STEPS = 500;
export const SCHEMA_VERSION = 7;
export const OUTBREAK_PRNG_ID = 'counter-fmix32-age-v1';
export const OUTBREAK_PRNG_DYNAMIC_ID = 'counter-fmix32-step-v1';
export const DOMAIN_TX = 0x54583130;  // 'TX10'
export const DOMAIN_REC = 0x52454330; // 'REC0'
export const DOMAIN_REW = 0x52455730; // 'REW0'
export const DOMAIN_PROT_IN = 0x5052494e;  // 'PRIN'
export const DOMAIN_PROT_OUT = 0x50524f54; // 'PROT'
export const PROTECTION_RULES = ['random', 'highest-degree', 'bridge'];
export const PROTECTION_DIRECTIONS = ['in', 'out', 'both'];
export const DEFAULT_INTERVENTION = {
  protectionBudget: 0,
  protectionRule: 'random',
  protectionDirection: 'in',
  protectionEffectiveness: 1,
  protectionInBudget: 0,
  protectionInRule: 'random',
  protectionInEffectiveness: 1,
  protectionOutBudget: 0,
  protectionOutRule: 'random',
  protectionOutEffectiveness: 1,
  recoveryRate: 0,
  edgeChurn: 0,
};

export const PRESETS = {
  measlesPocket: {
    label: 'Measles under-vaccinated pocket (SIR)',
    nA: 800, nB: 200, sA: 0.95, sB: 0.80, cA: 0, cB: 0.01,
    kA: 8, kB: 8, pA: 0.003, pB: 0.14,
    ...DEFAULT_INTERVENTION, recoveryRate: 0.08,
  },
  caregiverBridge: {
    label: 'Respiratory caregiver–facility bridge (SIR)',
    nA: 500, nB: 250, sA: 0.65, sB: 0.30, cA: 0.02, cB: 0,
    kA: 6, kB: 6, pA: 0.045, pB: 0.06,
    ...DEFAULT_INTERVENTION, recoveryRate: 0.08,
  },
  mpoxTail: {
    label: '2022 mpox extreme-activity tail (SIR)',
    nA: 1000, nB: 100, sA: 0.97, sB: 0.95, cA: 0, cB: 0.03,
    kA: 2, kB: 12, pA: 0.008, pB: 0.012,
    ...DEFAULT_INTERVENTION, recoveryRate: 0.05,
  },
  hivCore: {
    label: 'Concentrated HIV / STI core (SI)',
    nA: 1000, nB: 100, sA: 0.92, sB: 0.80, cA: 0.005, cB: 0.05,
    kA: 2, kB: 8, pA: 0.0005, pB: 0.002,
    ...DEFAULT_INTERVENTION, recoveryRate: 0,
  },
  equal: {
    label: 'Equal-parameter baseline (SI)',
    nA: 420, nB: 140, sA: 0.90, sB: 0.70, cA: 0.02, cB: 0.02,
    kA: 6, kB: 6, pA: 0.12, pB: 0.12,
    ...DEFAULT_INTERVENTION, recoveryRate: 0,
  },
};

export function mulberry32(seed) {
  let value = seed >>> 0;
  const random = () => {
    value = (value + 0x6d2b79f5) | 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  random.getState = () => value >>> 0;
  return random;
}

export function mix32(h) {
  h = h >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

export function hashU32(k0, k1, k2, k3, k4) {
  let h = mix32((((k0 >>> 0) ^ (k1 >>> 0)) + 0x9e3779b9) >>> 0);
  h = mix32(((h ^ (k2 >>> 0)) + 0x9e3779b9) >>> 0);
  h = mix32(((h ^ (k3 >>> 0)) + 0x9e3779b9) >>> 0);
  return mix32(((h ^ (k4 >>> 0)) + 0x9e3779b9) >>> 0);
}

export function uniformDraw(streamKey, domain, age, id1, id2 = 0) {
  return hashU32(streamKey, domain, age, id1, id2) / 4294967296;
}

export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const percent = (value, digits = 1) => `${(value * 100).toFixed(digits)}%`;
export const signedPP = (value) => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)} pp`;
export const log10ToProbability = (value) => clamp(10 ** value / 100, 0.0001, 1);
export const probabilityToLog10 = (value) => Math.log10(clamp(value, 0.0001, 1) * 100);
export const LOG10_PREVALENCE_ZERO = -1.05;
export const log10ToPrevalence = (value) => (value <= -1.025 ? 0 : clamp(10 ** value / 100, 0.001, 1));
export const prevalenceToLog10 = (value) => (value <= 0 ? LOG10_PREVALENCE_ZERO : Math.log10(clamp(value, 0.001, 1) * 100));
export function formatProbability(value) {
  const percentage = value * 100;
  if (percentage >= 99.95) return '100%';
  if (percentage >= 10) return `${percentage.toFixed(1)}%`;
  if (percentage >= 0.1) return `${percentage.toFixed(2)}%`;
  if (percentage >= 0.001) return `${percentage.toFixed(3)}%`;
  return percentage > 0 ? `${percentage.toFixed(4)}%` : '0%';
}

export function minimumMixing(group, params) {
  const stubsA = params.nA * params.kA;
  const stubsB = params.nB * params.kB;
  if (group === 'A') return stubsA > stubsB ? 1 - stubsB / stubsA : 0;
  return stubsB > stubsA ? 1 - stubsA / stubsB : 0;
}

export function balanceMixing(params, driver = 'A') {
  const next = { ...params };
  const stubsA = next.nA * next.kA;
  const stubsB = next.nB * next.kB;
  if (driver === 'A') {
    next.sA = clamp(next.sA, minimumMixing('A', next), 1);
    next.sB = clamp(1 - (stubsA / stubsB) * (1 - next.sA), 0, 1);
  } else {
    next.sB = clamp(next.sB, minimumMixing('B', next), 1);
    next.sA = clamp(1 - (stubsB / stubsA) * (1 - next.sB), 0, 1);
  }
  return next;
}

function shuffle(items, random) {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function pairStubs(stubs, edges, edgeKeys, random) {
  shuffle(stubs, random);
  let unmatched = 0;
  while (stubs.length > 1) {
    const a = stubs.pop();
    let partnerIndex = -1;
    const attempts = Math.min(40, stubs.length);
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const index = Math.floor(random() * stubs.length);
      const b = stubs[index];
      const key = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
      if (a !== b && !edgeKeys.has(key)) {
        partnerIndex = index;
        edgeKeys.add(key);
        edges.push({ a, b, cross: a.group !== b.group });
        break;
      }
    }
    if (partnerIndex >= 0) {
      stubs[partnerIndex] = stubs[stubs.length - 1];
      stubs.pop();
    } else unmatched += 1;
  }
  return unmatched + (stubs.length % 2);
}

function createPositions(nodes, random) {
  const counts = [nodes.filter((node) => node.group === 'A').length, nodes.filter((node) => node.group === 'B').length];
  const indices = [0, 0];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (const node of nodes) {
    const groupIndex = node.group === 'A' ? 0 : 1;
    const i = indices[groupIndex]++;
    const n = counts[groupIndex];
    const y = 1 - (2 * (i + 0.5)) / n;
    const radial = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i + (random() - 0.5) * 0.22;
    const radius = clamp(1.55 * Math.cbrt(n / 260), 1.1, 2.35);
    const shell = 0.38 + 0.62 * Math.cbrt(random());
    node.position = {
      x: (groupIndex === 0 ? -3.15 : 3.15) + Math.cos(theta) * radial * radius * shell,
      y: y * radius * shell,
      z: Math.sin(theta) * radial * radius * shell,
    };
  }
}

export function binomialDegree(k, random) {
  let degree = 0;
  for (let trial = 0; trial < 4 * k; trial += 1) {
    if (random() < 0.25) degree += 1;
  }
  return degree;
}

export function getEffectiveProtectionConfig(params) {
  const dir = PROTECTION_DIRECTIONS.includes(params.protectionDirection) ? params.protectionDirection : 'in';
  if (dir === 'both') {
    return {
      direction: 'both',
      inBudget: Math.max(0, Math.round(Number(params.protectionInBudget) || 0)),
      inRule: PROTECTION_RULES.includes(params.protectionInRule) ? params.protectionInRule : 'random',
      inEff: clamp(params.protectionInEffectiveness ?? 1, 0, 1),
      outBudget: Math.max(0, Math.round(Number(params.protectionOutBudget) || 0)),
      outRule: PROTECTION_RULES.includes(params.protectionOutRule) ? params.protectionOutRule : 'random',
      outEff: clamp(params.protectionOutEffectiveness ?? 1, 0, 1),
    };
  }
  const budget = Math.max(0, Math.round(Number(params.protectionBudget) || 0));
  const rule = PROTECTION_RULES.includes(params.protectionRule) ? params.protectionRule : 'random';
  const eff = clamp(params.protectionEffectiveness ?? 1, 0, 1);
  if (dir === 'out') {
    return { direction: 'out', inBudget: 0, inRule: 'random', inEff: 0, outBudget: budget, outRule: rule, outEff: eff };
  }
  return { direction: 'in', inBudget: budget, inRule: rule, inEff: eff, outBudget: 0, outRule: 'random', outEff: 0 };
}

export function isEdgeDiscordant(edge, direction = 'in', effectiveness = 1, outEffectiveness = effectiveness) {
  const fullBlockIn = effectiveness >= 1;
  const fullBlockOut = outEffectiveness >= 1;
  const hasIn = (node) => Boolean(direction === 'in' ? (node.protectedIn ?? node.protected) : (direction === 'both' && node.protectedIn));
  const hasOut = (node) => Boolean(direction === 'out' ? (node.protectedOut ?? node.protected) : (direction === 'both' && node.protectedOut));
  const canTransmit = (node) => node.infected && !(fullBlockOut && hasOut(node));
  const canAcquire = (node) => !node.everInfected && !(fullBlockIn && hasIn(node));
  return (canTransmit(edge.a) && canAcquire(edge.b)) || (canTransmit(edge.b) && canAcquire(edge.a));
}

function selectProtectedSlots(nodes, budget, rule, eligiblePredicate, random) {
  if (budget <= 0) return [];
  const eligible = eligiblePredicate ? nodes.filter(eligiblePredicate) : [...nodes];
  const effective = Math.min(budget, eligible.length);
  if (effective <= 0) return [];
  if (rule === 'random') {
    shuffle(eligible, random);
  } else if (rule === 'highest-degree') {
    eligible.sort((a, b) => (b.neighbors.length - a.neighbors.length) || (a.id - b.id));
  } else if (rule === 'bridge') {
    const crossCount = new Map();
    for (const node of eligible) {
      let c = 0;
      for (const nb of node.neighbors) if (nb.group !== node.group) c += 1;
      crossCount.set(node.id, c);
    }
    eligible.sort((a, b) =>
      (crossCount.get(b.id) - crossCount.get(a.id)) ||
      (b.neighbors.length - a.neighbors.length) ||
      (a.id - b.id));
  }
  return eligible.slice(0, effective);
}

function allocateProtection(nodes, params, random, seed) {
  const cfg = getEffectiveProtectionConfig(params);
  if (cfg.direction === 'both') {
    const inRandom = mulberry32((seed ^ DOMAIN_PROT_IN) >>> 0);
    const outRandom = mulberry32((seed ^ DOMAIN_PROT_OUT) >>> 0);
    const inSelected = selectProtectedSlots(nodes, cfg.inBudget, cfg.inRule, (node) => !node.initial, inRandom);
    const outSelected = selectProtectedSlots(nodes, cfg.outBudget, cfg.outRule, null, outRandom);
    for (const node of inSelected) node.protectedIn = true;
    for (const node of outSelected) node.protectedOut = true;
    for (const node of nodes) node.protected = node.protectedIn || node.protectedOut;
    return nodes.filter((node) => node.protected).length;
  }
  if (cfg.direction === 'out') {
    const selected = selectProtectedSlots(nodes, cfg.outBudget, cfg.outRule, null, random);
    for (const node of selected) {
      node.protectedOut = true;
      node.protected = true;
    }
    return selected.length;
  }
  const selected = selectProtectedSlots(nodes, cfg.inBudget, cfg.inRule, (node) => !node.initial, random);
  for (const node of selected) {
    node.protectedIn = true;
    node.protected = true;
  }
  return selected.length;
}

function normalizeUnit(rawValue, fallback) {
  if (rawValue === undefined || rawValue === null) return fallback;
  const parsed = Number(rawValue);
  return Number.isFinite(parsed) ? clamp(parsed, 0, 1) : fallback;
}

export function buildNetwork(rawParams, seed = 1) {
  const protectionEffectiveness = normalizeUnit(rawParams.protectionEffectiveness, 1);
  const protectionInEffectiveness = normalizeUnit(rawParams.protectionInEffectiveness, 1);
  const protectionOutEffectiveness = normalizeUnit(rawParams.protectionOutEffectiveness, 1);
  const edgeChurn = normalizeUnit(rawParams.edgeChurn, 0);
  const protectionDirection = PROTECTION_DIRECTIONS.includes(rawParams.protectionDirection)
    ? rawParams.protectionDirection
    : 'in';
  const params = {
    ...DEFAULT_INTERVENTION,
    ...rawParams,
    protectionBudget: Math.max(0, Math.round(Number(rawParams.protectionBudget) || 0)),
    protectionRule: PROTECTION_RULES.includes(rawParams.protectionRule) ? rawParams.protectionRule : 'random',
    protectionDirection,
    protectionEffectiveness,
    protectionInBudget: Math.max(0, Math.round(Number(rawParams.protectionInBudget) || 0)),
    protectionInRule: PROTECTION_RULES.includes(rawParams.protectionInRule) ? rawParams.protectionInRule : 'random',
    protectionInEffectiveness,
    protectionOutBudget: Math.max(0, Math.round(Number(rawParams.protectionOutBudget) || 0)),
    protectionOutRule: PROTECTION_RULES.includes(rawParams.protectionOutRule) ? rawParams.protectionOutRule : 'random',
    protectionOutEffectiveness,
    recoveryRate: clamp(Number(rawParams.recoveryRate) || 0, 0, 0.5),
    edgeChurn,
  };
  const random = mulberry32(seed);
  const nodes = [];
  for (let i = 0; i < params.nA; i += 1) {
    nodes.push({ id: i, group: 'A', degreeTarget: 0, neighbors: [], infected: false, recovered: false, everInfected: false, initial: false, infectedAt: null, recoveredAt: null, protected: false, protectedIn: false, protectedOut: false, exposure: 0, infectiousNeighbors: 0, risk: 0 });
  }
  for (let i = 0; i < params.nB; i += 1) {
    nodes.push({ id: params.nA + i, group: 'B', degreeTarget: 0, neighbors: [], infected: false, recovered: false, everInfected: false, initial: false, infectedAt: null, recoveredAt: null, protected: false, protectedIn: false, protectedOut: false, exposure: 0, infectiousNeighbors: 0, risk: 0 });
  }

  // Draw each target independently: K ~ Binomial(4k, 0.25), hence E[K] = k.
  // Targets remain unchanged even when simple-graph constraints leave stubs unmatched.
  for (const node of nodes) node.degreeTarget = binomialDegree(params[`k${node.group}`], random);
  const totals = [
    nodes.filter((node) => node.group === 'A').reduce((sum, node) => sum + node.degreeTarget, 0),
    nodes.filter((node) => node.group === 'B').reduce((sum, node) => sum + node.degreeTarget, 0),
  ];
  const wantedCross = ((1 - params.sA) * totals[0] + (1 - params.sB) * totals[1]) / 2;
  let crossCount = clamp(Math.round(wantedCross), 0, Math.min(totals[0], totals[1]));
  if ((crossCount - totals[0]) % 2 !== 0) {
    const alternatives = [crossCount - 1, crossCount + 1].filter((value) => value >= 0 && value <= Math.min(totals[0], totals[1]));
    crossCount = alternatives.sort((a, b) => Math.abs(a - wantedCross) - Math.abs(b - wantedCross))[0];
  }

  const groupNodes = [nodes.filter((node) => node.group === 'A'), nodes.filter((node) => node.group === 'B')];
  const crossStubs = [[], []];
  for (let g = 0; g < 2; g += 1) {
    const candidates = shuffle([...groupNodes[g]], random);
    for (const node of candidates) node.crossDegree = 0;
    let remaining = crossCount;
    for (const node of candidates) {
      if (remaining <= 0) break;
      const assigned = Math.min(node.degreeTarget, Math.max(1, Math.round(remaining / Math.max(1, candidates.length / 3))));
      for (let j = 0; j < assigned; j += 1) crossStubs[g].push(node);
      node.crossDegree = assigned;
      remaining -= assigned;
    }
    while (remaining > 0) {
      const available = candidates.filter((node) => node.crossDegree < node.degreeTarget);
      if (!available.length) break;
      const node = available[Math.floor(random() * available.length)];
      node.crossDegree += 1;
      crossStubs[g].push(node);
      remaining -= 1;
    }
  }

  const edges = [];
  const edgeKeys = new Set();
  // Pair cross-group stubs directly so every edge joins A to B.
  const aCross = shuffle([...crossStubs[0]], random);
  const bCross = shuffle([...crossStubs[1]], random);
  let unmatched = 0;
  const bPool = [...bCross];
  for (const a of aCross) {
    let matched = false;
    const attempts = Math.min(50, bPool.length);
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const index = Math.floor(random() * bPool.length);
      const b = bPool[index];
      const key = `${a.id}:${b.id}`;
      if (!edgeKeys.has(key)) {
        edgeKeys.add(key);
        edges.push({ a, b, cross: true });
        bPool[index] = bPool[bPool.length - 1];
        bPool.pop();
        matched = true;
        break;
      }
    }
    if (!matched) unmatched += 1;
  }
  unmatched += bPool.length;

  for (let g = 0; g < 2; g += 1) {
    const sameStubs = [];
    for (const node of groupNodes[g]) {
      const sameDegree = Math.max(0, node.degreeTarget - node.crossDegree);
      for (let j = 0; j < sameDegree; j += 1) sameStubs.push(node);
    }
    unmatched += pairStubs(sameStubs, edges, edgeKeys, random);
  }

  for (const node of nodes) {
    node.neighbors.length = 0;
    delete node.crossDegree;
  }
  for (const edge of edges) {
    edge.a.neighbors.push(edge.b);
    edge.b.neighbors.push(edge.a);
  }
  createPositions(nodes, random);

  const seedCount = [Math.round(params.nA * params.cA), Math.round(params.nB * params.cB)];
  for (let g = 0; g < 2; g += 1) {
    const shuffled = shuffle([...groupNodes[g]], random);
    for (let i = 0; i < seedCount[g]; i += 1) {
      shuffled[i].infected = true;
      shuffled[i].everInfected = true;
      shuffled[i].initial = true;
      shuffled[i].infectedAt = 0;
    }
  }

  allocateProtection(nodes, params, random, seed);

  const streamKey = (seed ^ 0x9e3779b9) >>> 0;
  const initialEdges = edges.map((edge) => [edge.a.id, edge.b.id]);
  const network = {
    params: { ...params },
    seed,
    nodes,
    edges,
    initialEdges,
    edgeKeys: null,
    edgePools: null,
    step: 0,
    randomState: streamKey,
    prng: params.edgeChurn > 0 ? OUTBREAK_PRNG_DYNAMIC_ID : OUTBREAK_PRNG_ID,
    history: [],
    infectionEvents: [],
    unmatched,
  };
  initEdgeIndex(network);
  updateRisks(network);
  network.history.push(snapshot(network));
  return network;
}

function packEdgeKey(aId, bId, n) {
  return aId < bId ? aId * n + bId : bId * n + aId;
}

function initEdgeIndex(network) {
  const n = network.nodes.length;
  const keys = new Set();
  const pools = [[], [], []]; // 0: A-A, 1: B-B, 2: A-B
  for (const edge of network.edges) {
    keys.add(packEdgeKey(edge.a.id, edge.b.id, n));
    if (edge.cross) pools[2].push(edge);
    else if (edge.a.group === 'A') pools[0].push(edge);
    else pools[1].push(edge);
  }
  network.edgeKeys = keys;
  network.edgePools = pools;
}

function replaceNeighbor(node, oldNeighbor, newNeighbor) {
  const idx = node.neighbors.indexOf(oldNeighbor);
  if (idx >= 0) node.neighbors[idx] = newNeighbor;
}

export function rewireEdges(network, stepIndex = network.step) {
  const churn = clamp(network.params.edgeChurn || 0, 0, 1);
  if (churn <= 0) return 0;
  if (!network.edgeKeys || !network.edgePools) initEdgeIndex(network);
  const n = network.nodes.length;
  const streamKey = network.randomState >>> 0;
  const edgeKeys = network.edgeKeys;
  let swaps = 0;

  for (let poolId = 0; poolId < 3; poolId += 1) {
    const pool = network.edgePools[poolId];
    const m = pool.length;
    if (m < 2) continue;
    const attempts = Math.floor((m * churn) / 2);
    for (let k = 0; k < attempts; k += 1) {
      const tag = ((poolId << 24) | (k & 0xffffff)) >>> 0;
      const h1 = hashU32(streamKey, DOMAIN_REW, stepIndex, tag, 0);
      const h2 = hashU32(streamKey, DOMAIN_REW, stepIndex, tag, 1);
      const i = h1 % m;
      const j = (i + 1 + (h2 % (m - 1))) % m;
      const e1 = pool[i];
      const e2 = pool[j];
      const u1 = e1.a;
      const v1 = e1.b;
      const u2 = e2.a;
      const v2 = e2.b;

      let x1; let y1; let x2; let y2;
      let alt = false;
      if (poolId < 2) {
        const h3 = hashU32(streamKey, DOMAIN_REW, stepIndex, tag, 2);
        alt = (h3 & 1) === 1;
      }
      if (alt) {
        x1 = u1; y1 = u2;
        x2 = v1; y2 = v2;
      } else {
        x1 = u1; y1 = v2;
        x2 = u2; y2 = v1;
      }
      if (x1.id === y1.id || x2.id === y2.id) continue;
      const newKey1 = packEdgeKey(x1.id, y1.id, n);
      const newKey2 = packEdgeKey(x2.id, y2.id, n);
      if (newKey1 === newKey2 || edgeKeys.has(newKey1) || edgeKeys.has(newKey2)) continue;

      edgeKeys.delete(packEdgeKey(u1.id, v1.id, n));
      edgeKeys.delete(packEdgeKey(u2.id, v2.id, n));
      edgeKeys.add(newKey1);
      edgeKeys.add(newKey2);

      e1.a = x1; e1.b = y1;
      e2.a = x2; e2.b = y2;

      if (alt) {
        replaceNeighbor(u1, v1, u2);
        replaceNeighbor(v1, u1, v2);
        replaceNeighbor(u2, v2, u1);
        replaceNeighbor(v2, u2, v1);
      } else {
        replaceNeighbor(u1, v1, v2);
        replaceNeighbor(v1, u1, u2);
        replaceNeighbor(u2, v2, v1);
        replaceNeighbor(v2, u2, u1);
      }
      swaps += 1;
    }
  }
  return swaps;
}

export function updateRisks(network) {
  const p = { A: network.params.pA, B: network.params.pB };
  const cfg = getEffectiveProtectionConfig(network.params);
  const fullBlockIn = cfg.inEff >= 1;
  const fullBlockOut = cfg.outEff >= 1;
  for (const node of network.nodes) {
    let unprotInf = 0;
    let protInf = 0;
    for (const neighbor of node.neighbors) {
      if (!neighbor.infected) continue;
      if (neighbor.protectedOut) {
        if (!fullBlockOut) protInf += 1;
      } else {
        unprotInf += 1;
      }
    }
    const infectious = unprotInf + protInf;
    node.infectiousNeighbors = infectious;
    node.exposure = node.neighbors.length ? infectious / node.neighbors.length : 0;
    const blockedIn = fullBlockIn && node.protectedIn;
    if (node.infected || node.recovered || blockedIn) {
      node.risk = 0;
    } else {
      const pG = p[node.group];
      const pIn = node.protectedIn ? pG * (1 - cfg.inEff) : pG;
      if (protInf === 0) {
        node.risk = 1 - (1 - pIn) ** unprotInf;
      } else {
        const pInOut = pIn * (1 - cfg.outEff);
        node.risk = 1 - ((1 - pIn) ** unprotInf) * ((1 - pInOut) ** protInf);
      }
    }
  }
}

export function stepOutbreak(network) {
  const p = { A: network.params.pA, B: network.params.pB };
  const cfg = getEffectiveProtectionConfig(network.params);
  const fullBlockIn = cfg.inEff >= 1;
  const fullBlockOut = cfg.outEff >= 1;
  const recoveryRate = network.params.recoveryRate || 0;
  const dynamicEdges = (network.params.edgeChurn || 0) > 0;
  const streamKey = network.randomState >>> 0;
  const currentStep = network.step;
  const transmissions = [];

  for (const node of network.nodes) {
    if (node.infected || node.recovered || (fullBlockIn && node.protectedIn)) continue;
    const pBase = p[node.group];
    if (pBase <= 0) continue;
    const pTargetIn = node.protectedIn ? pBase * (1 - cfg.inEff) : pBase;
    if (pTargetIn <= 0) continue;
    let bestDraw = Infinity;
    let bestSource = null;
    for (const neighbor of node.neighbors) {
      if (!neighbor.infected || (fullBlockOut && neighbor.protectedOut)) continue;
      const pEdge = neighbor.protectedOut ? pTargetIn * (1 - cfg.outEff) : pTargetIn;
      if (pEdge <= 0) continue;
      const txKey = dynamicEdges ? currentStep : (currentStep - neighbor.infectedAt);
      const u = uniformDraw(streamKey, DOMAIN_TX, txKey, neighbor.id, node.id);
      if (u < pEdge && (u < bestDraw || (u === bestDraw && neighbor.id < bestSource.id))) {
        bestDraw = u;
        bestSource = neighbor;
      }
    }
    if (bestSource) transmissions.push({ node, source: bestSource });
  }

  const recoveries = [];
  if (recoveryRate > 0) {
    for (const node of network.nodes) {
      if (!node.infected) continue;
      const age = currentStep - node.infectedAt;
      const u = uniformDraw(streamKey, DOMAIN_REC, age, node.id, 0);
      if (u < recoveryRate) recoveries.push(node);
    }
  }

  network.step += 1;
  for (const { node, source } of transmissions) {
    node.infected = true;
    node.everInfected = true;
    node.infectedAt = network.step;
    network.infectionEvents.push({ step: network.step, nodeId: node.id, sourceId: source.id });
  }
  for (const node of recoveries) {
    node.infected = false;
    node.recovered = true;
    node.recoveredAt = network.step;
  }
  if (dynamicEdges) rewireEdges(network, currentStep);
  updateRisks(network);
  network.history.push(snapshot(network));
  return transmissions;
}

export function resetOutbreak(network) {
  network.step = 0;
  for (const node of network.nodes) {
    node.infected = node.initial;
    node.everInfected = node.initial;
    node.recovered = false;
    node.infectedAt = node.initial ? 0 : null;
    node.recoveredAt = null;
  }
  if (network.initialEdges) {
    for (const node of network.nodes) node.neighbors.length = 0;
    network.edges = network.initialEdges.map(([aId, bId]) => {
      const a = network.nodes[aId];
      const b = network.nodes[bId];
      a.neighbors.push(b);
      b.neighbors.push(a);
      return { a, b, cross: a.group !== b.group };
    });
    initEdgeIndex(network);
  }
  network.history = [];
  network.infectionEvents = [];
  updateRisks(network);
  network.history.push(snapshot(network));
}

export function toggleInitialInfection(network, nodeId) {
  if (network.step !== 0) return false;
  const node = network.nodes[nodeId];
  if (!node) return false;
  node.infected = !node.infected;
  node.everInfected = node.infected;
  node.recovered = false;
  node.initial = node.infected;
  node.infectedAt = node.infected ? 0 : null;
  node.recoveredAt = null;
  if (node.initial && node.protectedIn) {
    node.protectedIn = false;
    node.protected = node.protectedIn || node.protectedOut;
  }
  updateRisks(network);
  network.history[0] = snapshot(network);
  return true;
}

export function getMetrics(network) {
  const groups = ['A', 'B'];
  const result = {};
  const cfg = getEffectiveProtectionConfig(network.params);
  for (const group of groups) {
    const nodes = network.nodes.filter((node) => node.group === group);
    const susceptible = nodes.filter((node) => !node.infected && !node.recovered);
    const eligible = nodes.filter((node) => !node.initial);
    const infected = nodes.filter((node) => node.infected).length;
    const recovered = nodes.filter((node) => node.recovered).length;
    const everInfected = nodes.filter((node) => node.everInfected).length;
    const cumulative = eligible.filter((node) => node.everInfected).length;
    const protectedCount = nodes.filter((node) => node.protected).length;
    const protectedInCount = nodes.filter((node) => node.protectedIn).length;
    const protectedOutCount = nodes.filter((node) => node.protectedOut).length;
    const protectedBothCount = nodes.filter((node) => node.protectedIn && node.protectedOut).length;
    const protectedOutInitialCount = nodes.filter((node) => node.protectedOut && node.initial).length;
    const protectedOutLatentCount = nodes.filter((node) => node.protectedOut && !node.initial).length;
    const sameStubs = nodes.reduce((sum, node) => sum + node.neighbors.filter((neighbor) => neighbor.group === group).length, 0);
    const crossStubs = nodes.reduce((sum, node) => sum + node.neighbors.filter((neighbor) => neighbor.group !== group).length, 0);
    let infectedStubs = 0;
    let saturatedStubs = 0;
    for (const node of nodes) {
      if (!node.infected) continue;
      infectedStubs += node.neighbors.length;
      for (const neighbor of node.neighbors) {
        if (neighbor.everInfected) saturatedStubs += 1;
      }
    }
    result[group] = {
      n: nodes.length,
      infected,
      recovered,
      everInfected,
      prevalence: nodes.length ? infected / nodes.length : 0,
      recoveredRate: nodes.length ? recovered / nodes.length : 0,
      everRate: nodes.length ? everInfected / nodes.length : 0,
      cumulative,
      cumulativeRate: eligible.length ? cumulative / eligible.length : 0,
      protectedCount,
      protectedInCount,
      protectedOutCount,
      protectedBothCount,
      protectedOutInitialCount,
      protectedOutLatentCount,
      nextRisk: susceptible.length ? susceptible.reduce((sum, node) => sum + node.risk, 0) / susceptible.length : 0,
      exposure: susceptible.length ? susceptible.reduce((sum, node) => sum + node.exposure, 0) / susceptible.length : 0,
      avgDegree: nodes.length ? nodes.reduce((sum, node) => sum + node.neighbors.length, 0) / nodes.length : 0,
      avgTargetDegree: nodes.length ? nodes.reduce((sum, node) => sum + node.degreeTarget, 0) / nodes.length : 0,
      isolated: nodes.filter((node) => node.neighbors.length === 0).length,
      mixing: sameStubs + crossStubs ? sameStubs / (sameStubs + crossStubs) : 0,
      infectedStubs,
      saturatedStubs,
      localSaturation: infectedStubs ? saturatedStubs / infectedStubs : null,
    };
  }
  const crossEdges = network.edges.filter((edge) => edge.cross).length;
  const discordantEdges = network.edges.filter((edge) => isEdgeDiscordant(
    edge,
    cfg.direction,
    cfg.direction === 'out' ? cfg.outEff : cfg.inEff,
    cfg.outEff,
  )).length;
  const totalInfectedStubs = result.A.infectedStubs + result.B.infectedStubs;
  const totalSaturatedStubs = result.A.saturatedStubs + result.B.saturatedStubs;
  return {
    ...result,
    step: network.step,
    crossEdges,
    withinEdges: network.edges.length - crossEdges,
    discordantEdges,
    localSaturation: totalInfectedStubs ? totalSaturatedStubs / totalInfectedStubs : null,
    gap: result.A.cumulativeRate - result.B.cumulativeRate,
    eligibleA: network.nodes.filter((node) => node.group === 'A' && !node.initial).length,
    eligibleB: network.nodes.filter((node) => node.group === 'B' && !node.initial).length,
    protectedTotal: result.A.protectedCount + result.B.protectedCount,
    protectedInTotal: result.A.protectedInCount + result.B.protectedInCount,
    protectedOutTotal: result.A.protectedOutCount + result.B.protectedOutCount,
    protectedBothTotal: result.A.protectedBothCount + result.B.protectedBothCount,
    protectedOutInitialTotal: result.A.protectedOutInitialCount + result.B.protectedOutInitialCount,
    protectedOutLatentTotal: result.A.protectedOutLatentCount + result.B.protectedOutLatentCount,
  };
}

export function snapshot(network) {
  const metrics = getMetrics(network);
  return {
    t: network.step,
    A: metrics.A.cumulativeRate,
    B: metrics.B.cumulativeRate,
    infectedA: metrics.A.prevalence,
    infectedB: metrics.B.prevalence,
    everA: metrics.A.everRate,
    everB: metrics.B.everRate,
    recoveredA: metrics.A.recoveredRate,
    recoveredB: metrics.B.recoveredRate,
  };
}

export function meanField(network) {
  const { sA, sB, cA, cB, kA, kB, pA, pB } = network.params;
  const eA = sA * cA + (1 - sA) * cB;
  const eB = sB * cB + (1 - sB) * cA;
  return {
    eA, eB,
    riskA: 1 - (1 - pA * eA) ** kA,
    riskB: 1 - (1 - pB * eB) ** kB,
  };
}

export function networkComplexity(params) {
  return params.nA * params.kA + params.nB * params.kB;
}
