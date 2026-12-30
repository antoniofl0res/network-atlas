import '@fontsource-variable/manrope';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './styles.css';
import { Chart, registerables } from 'chart.js';
import {
  createIcons, Waypoints, FlaskConical, BookOpen, RefreshCw, ChevronDown, Sigma,
  Scan, CircleHelp, MousePointer2, Play, Pause, StepForward, RotateCcw, Download,
  UserRound, Plus, X, BarChart3, FileJson, Camera, CirclePlay, ExternalLink,
} from 'lucide';
import {
  PRESETS, MAX_STEPS, SCHEMA_VERSION, OUTBREAK_PRNG_ID, OUTBREAK_PRNG_DYNAMIC_ID,
  buildNetwork, stepOutbreak, resetOutbreak, toggleInitialInfection, getEffectiveProtectionConfig,
  getMetrics, updateRisks, meanField, balanceMixing, minimumMixing, percent, signedPP, clamp,
  formatProbability, log10ToProbability, probabilityToLog10, log10ToPrevalence, prevalenceToLog10,
} from './model.js';
import { NetworkScene } from './scene.js';

Chart.register(...registerables);
Chart.defaults.font.family = "'Manrope Variable', sans-serif";
Chart.defaults.color = '#5b716d';
const icons = { Waypoints, FlaskConical, BookOpen, RefreshCw, ChevronDown, Sigma, Scan, CircleHelp, MousePointer2, Play, Pause, StepForward, RotateCcw, Download, UserRound, Plus, X, BarChart3, FileJson, Camera, CirclePlay, ExternalLink };
const refreshIcons = () => createIcons({ icons, attrs: { 'stroke-width': 1.8, 'aria-hidden': 'true' } });
refreshIcons();

const $ = (id) => document.getElementById(id);
const paramsKeys = ['nA', 'nB', 'sA', 'sB', 'cA', 'cB', 'kA', 'kB', 'pA', 'pB'];
const allParamKeys = [
  ...paramsKeys,
  'protectionBudget', 'protectionRule', 'protectionDirection', 'protectionEffectiveness',
  'protectionInBudget', 'protectionInRule', 'protectionInEffectiveness',
  'protectionOutBudget', 'protectionOutRule', 'protectionOutEffectiveness',
  'recoveryRate', 'edgeChurn',
];
const state = {
  params: { ...PRESETS.measlesPocket },
  seed: 271828,
  network: null,
  scene: null,
  selectedId: null,
  playing: false,
  playTimer: null,
  rebuildTimer: null,
  worker: null,
  replicateChart: null,
  lastExperimentResult: null,
};
delete state.params.label;

const trajectoryChart = new Chart($('trajectoryChart'), {
  type: 'line',
  data: { labels: [], datasets: [
    { label: 'Group A', data: [], borderColor: '#ba5e48', backgroundColor: '#ba5e48', borderWidth: 2, pointRadius: 2, pointHoverRadius: 5, tension: 0.22 },
    { label: 'Group B', data: [], borderColor: '#327c96', backgroundColor: '#327c96', borderWidth: 2, pointRadius: 2, pointHoverRadius: 5, tension: 0.22 },
  ] },
  options: {
    responsive: true, maintainAspectRatio: false, animation: false,
    interaction: { intersect: false, mode: 'index' },
    plugins: {
      legend: { position: 'top', align: 'end', labels: { usePointStyle: true, pointStyle: 'circle', boxWidth: 8, font: { size: 10 } } },
      tooltip: { backgroundColor: '#17312f', padding: 10, titleFont: { size: 11 }, bodyFont: { size: 11 }, callbacks: { label: (context) => `${context.dataset.label}: ${percent(context.parsed.y)} new infections` } },
    },
    scales: {
      x: { title: { display: true, text: 'Outbreak step', font: { size: 10 } }, grid: { display: false }, ticks: { font: { size: 9 }, maxTicksLimit: 10 } },
      y: { min: 0, suggestedMax: 0.25, title: { display: true, text: 'Share of initially susceptible', font: { size: 10 } }, grid: { color: '#e5ece8' }, ticks: { font: { size: 9 }, callback: (value) => `${Math.round(value * 100)}%` } },
    },
  },
});

function initScene() {
  try {
    state.scene = new NetworkScene($('sceneContainer'), {
      onSelect: (node) => node ? selectNode(node.id) : clearSelection(),
      onHover: showNodeTooltip,
      onCycle: cycleSelected,
      onToggle: toggleSelectedInfection,
      onClear: clearSelection,
      onStats: (stats) => {
        const frontier = stats.frontierEnabled ? ` · ${stats.frontierEdges} frontier ties` : '';
        $('renderStats').textContent = `${stats.nodes} nodes · ${stats.visualEdges} rendered ties${frontier} · ${stats.calls} draw calls`;
      },
    });
  } catch (error) {
    console.error('Unable to initialize the 3D renderer:', error);
    $('sceneLoading').innerHTML = '<strong>3D rendering is unavailable in this browser.</strong><span>The simulation, charts, and individual controls remain available.</span>';
    $('sceneNavigation').classList.add('hidden');
    $('snapshotBtn').disabled = true;
  }
}

function rebuildNetwork({ notify = false } = {}) {
  stopPlayback();
  state.network = buildNetwork(state.params, state.seed);
  state.selectedId = null;
  if (state.scene) {
    state.scene.setNetwork(state.network);
    $('sceneLoading').classList.add('hidden');
  }
  syncControls();
  updateUI();
  if (notify) showToast(`New reproducible network · seed ${state.seed}`);
}

function syncControls() {
  for (const key of paramsKeys) {
    const slider = $(`slider${key.toUpperCase()}`);
    if (slider) {
      slider.value = inputIsLogProbability(key)
        ? probabilityToLog10(state.params[key]).toFixed(2)
        : inputIsLogPrevalence(key)
          ? prevalenceToLog10(state.params[key]).toFixed(2)
          : state.params[key];
    }
  }
  const p = state.params;
  $('valNA').textContent = p.nA;
  $('valNB').textContent = p.nB;
  $('valSA').textContent = p.sA.toFixed(2);
  $('valSB').textContent = p.sB.toFixed(2);
  $('valCA').textContent = formatProbability(p.cA);
  $('valCB').textContent = formatProbability(p.cB);
  $('sliderCA').setAttribute('aria-valuetext', formatProbability(p.cA));
  $('sliderCB').setAttribute('aria-valuetext', formatProbability(p.cB));
  $('valKA').textContent = p.kA;
  $('valKB').textContent = p.kB;
  $('valPA').textContent = formatProbability(p.pA);
  $('valPB').textContent = formatProbability(p.pB);
  $('sliderPA').setAttribute('aria-valuetext', formatProbability(p.pA));
  $('sliderPB').setAttribute('aria-valuetext', formatProbability(p.pB));
  $('sliderProtectionBudget').value = p.protectionBudget ?? 0;
  $('valProtectionBudget').textContent = p.protectionBudget ?? 0;
  $('selectProtectionRule').value = p.protectionRule || 'random';
  const dir = p.protectionDirection || 'in';
  $('selectProtectionDirection').value = dir;
  const eff = p.protectionEffectiveness ?? 1;
  $('sliderProtectionEffectiveness').value = eff;
  $('valProtectionEffectiveness').textContent = percent(eff, 0);
  $('sliderProtectionEffectiveness').setAttribute('aria-valuetext', percent(eff, 0));
  const isBoth = dir === 'both';
  $('protectionSingleControls').classList.toggle('hidden', isBoth);
  $('protectionBothControls').classList.toggle('hidden', !isBoth);
  $('sliderProtectionInBudget').value = p.protectionInBudget ?? 0;
  $('valProtectionInBudget').textContent = p.protectionInBudget ?? 0;
  $('selectProtectionInRule').value = p.protectionInRule || 'random';
  const inEff = p.protectionInEffectiveness ?? 1;
  $('sliderProtectionInEffectiveness').value = inEff;
  $('valProtectionInEffectiveness').textContent = percent(inEff, 0);
  $('sliderProtectionInEffectiveness').setAttribute('aria-valuetext', percent(inEff, 0));
  $('sliderProtectionOutBudget').value = p.protectionOutBudget ?? 0;
  $('valProtectionOutBudget').textContent = p.protectionOutBudget ?? 0;
  $('selectProtectionOutRule').value = p.protectionOutRule || 'random';
  const outEff = p.protectionOutEffectiveness ?? 1;
  $('sliderProtectionOutEffectiveness').value = outEff;
  $('valProtectionOutEffectiveness').textContent = percent(outEff, 0);
  $('sliderProtectionOutEffectiveness').setAttribute('aria-valuetext', percent(outEff, 0));
  $('sliderRecoveryRate').value = p.recoveryRate ?? 0;
  $('valRecoveryRate').textContent = percent(p.recoveryRate ?? 0, 0);
  const churn = p.edgeChurn ?? 0;
  $('sliderEdgeChurn').value = churn;
  $('valEdgeChurn').textContent = percent(churn, 0);
  $('sliderEdgeChurn').setAttribute('aria-valuetext', percent(churn, 0));
  const minA = minimumMixing('A', p);
  const minB = minimumMixing('B', p);
  const active = minA > 0 ? `Reciprocity sets the minimum sA to ${minA.toFixed(2)}.` : minB > 0 ? `Reciprocity sets the minimum sB to ${minB.toFixed(2)}.` : 'Cross-group ties are balanced automatically.';
  $('feasibilityNote').textContent = active;
  $('seedInput').value = state.seed;
}

function updateUI() {
  if (!state.network) return;
  const m = getMetrics(state.network);
  const theory = meanField(state.network);
  const p = state.network.params;
  const cfg = getEffectiveProtectionConfig(p);
  const hasRec = (p.recoveryRate || 0) > 0;
  const hasProt = cfg.inBudget > 0 || cfg.outBudget > 0;
  const isBoth = cfg.direction === 'both';
  const churn = p.edgeChurn || 0;
  const netLabel = churn > 0 ? `Dynamic network (${percent(churn, 0)} turnover/step)` : 'Static network';
  $('modelTagLabel').textContent = hasRec ? 'Synchronous SIR model' : 'Synchronous SI model';
  $('footerModelNote').textContent = hasRec
    ? `${netLabel} · SIR recovery · Independent transmission draws`
    : `${netLabel} · No recovery · Independent transmission draws`;
  $('metricA').textContent = percent(m.A.prevalence);
  $('metricB').textContent = percent(m.B.prevalence);
  $('metricACount').textContent = hasRec
    ? `${m.A.infected} active · ${m.A.recovered} recovered of ${m.A.n}`
    : `${m.A.infected} of ${m.A.n} people`;
  $('metricBCount').textContent = hasRec
    ? `${m.B.infected} active · ${m.B.recovered} recovered of ${m.B.n}`
    : `${m.B.infected} of ${m.B.n} people`;
  $('protectedLegend').classList.toggle('hidden', isBoth || m.protectedTotal === 0);
  $('protectedInLegend').classList.toggle('hidden', !isBoth || (m.protectedInTotal - m.protectedBothTotal) === 0);
  $('protectedOutLegend').classList.toggle('hidden', !isBoth || (m.protectedOutTotal - m.protectedBothTotal) === 0);
  $('protectedBothLegend').classList.toggle('hidden', !isBoth || m.protectedBothTotal === 0);
  $('recoveredLegend').classList.toggle('hidden', !hasRec && m.A.recovered + m.B.recovered === 0);
  let protSummary = 'No protected slots active';
  if (hasProt) {
    if (isBoth) {
      const parts = [];
      if (m.protectedInTotal > 0) parts.push(`In ${m.protectedInTotal} (${cfg.inRule}, ${percent(cfg.inEff, 0)})`);
      if (m.protectedOutTotal > 0) {
        parts.push(`Out ${m.protectedOutTotal} (${cfg.outRule}, ${percent(cfg.outEff, 0)} · ${m.protectedOutInitialTotal} initial / ${m.protectedOutLatentTotal} latent)`);
      }
      protSummary = `${parts.join(' + ')} · ${m.protectedBothTotal} dual · ${m.protectedTotal} unique (A ${m.A.protectedCount} / B ${m.B.protectedCount})`;
    } else if (cfg.direction === 'out') {
      protSummary = `${m.protectedTotal} protected (${cfg.outRule}, preemptive onward, ${percent(cfg.outEff, 0)} eff. · ${m.protectedOutInitialTotal} initial / ${m.protectedOutLatentTotal} latent · A ${m.A.protectedCount} / B ${m.B.protectedCount})`;
    } else {
      protSummary = `${m.protectedTotal} protected (${cfg.inRule}, blocks acquisition, ${percent(cfg.inEff, 0)} eff. · A ${m.A.protectedCount} / B ${m.B.protectedCount})`;
    }
  }
  const recSummary = hasRec ? `SIR recovery ${percent(p.recoveryRate, 0)}/step` : 'chronic SI (no recovery)';
  $('protectionNote').textContent = `${protSummary} · ${recSummary}.`;
  $('meanFieldTitle').textContent = (hasProt || hasRec) ? 'Unprotected SI baseline' : 'Mean-field check';
  $('meanFieldSubtitle').textContent = (hasProt || hasRec)
    ? 'At t = 0, unprotected SI reference risk:'
    : 'At t = 0, predicted infection chance:';
  $('riskA').textContent = formatProbability(m.A.nextRisk);
  $('riskB').textContent = formatProbability(m.B.nextRisk);
  $('metricGap').textContent = signedPP(m.gap);
  $('cumA').textContent = percent(m.A.cumulativeRate);
  $('cumB').textContent = percent(m.B.cumulativeRate);
  $('metricEdges').textContent = m.crossEdges.toLocaleString();
  $('edgeRatio').textContent = `${m.withinEdges.toLocaleString()} within`;
  $('actualMixing').textContent = `${m.A.mixing.toFixed(2)} / ${m.B.mixing.toFixed(2)}`;
  $('degreeNote').textContent = `Target ~ Binomial(4k, 0.25). Realized mean: A ${m.A.avgDegree.toFixed(1)} / B ${m.B.avgDegree.toFixed(1)}. Isolated: A ${m.A.isolated} / B ${m.B.isolated}.`;
  const satText = m.localSaturation === null
    ? 'Local saturation —'
    : `Local saturation ${percent(m.localSaturation, 0)} (A ${m.A.localSaturation === null ? '—' : percent(m.A.localSaturation, 0)} · B ${m.B.localSaturation === null ? '—' : percent(m.B.localSaturation, 0)})`;
  $('frontierNote').textContent = `${m.discordantEdges.toLocaleString()} live frontier ties · ${satText} (share of active infectious contacts already infected or recovered).`;
  $('theoryA').textContent = formatProbability(theory.riskA);
  $('theoryB').textContent = formatProbability(theory.riskB);
  $('stepLabel').textContent = `Step ${m.step} of ${MAX_STEPS}`;
  $('stepProgress').style.width = `${(m.step / MAX_STEPS) * 100}%`;
  $('stepBtn').disabled = m.step >= MAX_STEPS;
  updateTrajectory();
  updatePersonPanel();
}

function updateTrajectory() {
  const history = state.network.history;
  trajectoryChart.data.labels = history.map((point) => point.t);
  trajectoryChart.data.datasets[0].data = history.map((point) => point.A);
  trajectoryChart.data.datasets[1].data = history.map((point) => point.B);
  trajectoryChart.update('none');
  $('trajectoryTable').innerHTML = history.map((point) => `<tr><td>${point.t}</td><td>${percent(point.A)}</td><td>${percent(point.B)}</td></tr>`).join('');
}

function selectNode(nodeId) {
  if (!state.network?.nodes[nodeId]) return;
  state.selectedId = nodeId;
  state.scene?.setSelected(state.network.nodes[nodeId]);
  updatePersonPanel();
}

function clearSelection() {
  if (!state.network) return;
  state.selectedId = null;
  state.scene?.setSelected(null);
  updatePersonPanel();
}

function cycleSelected(direction) {
  if (!state.network) return;
  const count = state.network.nodes.length;
  const next = state.selectedId === null ? (direction > 0 ? 0 : count - 1) : (state.selectedId + direction + count) % count;
  selectNode(next);
}

function updatePersonPanel() {
  const node = state.network?.nodes[state.selectedId];
  $('personEmpty').classList.toggle('hidden', Boolean(node));
  $('personDetails').classList.toggle('hidden', !node);
  const navigation = $('sceneNavigation').querySelector('span');
  if (!node) {
    navigation.textContent = 'Drag to orbit · Scroll to zoom · Click a person to inspect';
    return;
  }
  const localIndex = state.network.nodes.filter((candidate) => candidate.group === node.group).indexOf(node) + 1;
  navigation.textContent = `Focused: ${node.group}-${localIndex} + ${node.neighbors.length} contacts · Click empty space to clear`;
  $('personShape').className = `shape ${node.group === 'A' ? 'shape-circle' : 'shape-square'}`;
  $('personName').textContent = `Person ${node.group}-${localIndex}`;
  $('personStatus').textContent = node.recovered
    ? `Recovered at step ${node.recoveredAt}`
    : !node.infected
      ? 'Susceptible'
      : node.initial
        ? 'Initially infected'
        : `Infected at step ${node.infectedAt}`;
  $('personDegree').textContent = `${node.neighbors.length} / ${node.degreeTarget}`;
  $('personInfectious').textContent = node.infectiousNeighbors;
  $('personExposure').textContent = percent(node.exposure);
  $('personRisk').textContent = (node.infected || node.recovered) ? '—' : formatProbability(node.risk);
  const cfg = getEffectiveProtectionConfig(state.network.params);
  if (node.protectedIn && node.protectedOut) {
    $('personProtection').textContent = `Protected · In (${percent(cfg.inEff, 0)}) + Out (${percent(cfg.outEff, 0)})`;
  } else if (node.protectedIn) {
    $('personProtection').textContent = `Protected · In (acquisition) · ${percent(cfg.inEff, 0)} eff.`;
  } else if (node.protectedOut) {
    $('personProtection').textContent = `Protected · Out (preemptive onward) · ${percent(cfg.outEff, 0)} eff.`;
  } else {
    $('personProtection').textContent = 'None';
  }
  $('toggleInfectionBtn').disabled = state.network.step !== 0;
  $('toggleInfectionBtn').querySelector('span').textContent = node.infected ? 'Remove initial infection' : 'Add initial infection';
  $('toggleHint').textContent = state.network.step === 0 ? 'This changes the initial conditions while keeping the same network.' : 'Reset the outbreak to edit initial infections.';
}

function toggleSelectedInfection() {
  const node = state.network?.nodes[state.selectedId];
  if (!node || state.network.step !== 0) {
    if (node) showToast('Reset to step 0 before editing initial infections.');
    return;
  }
  toggleInitialInfection(state.network, node.id);
  state.scene?.updateNodes();
  updateUI();
}

function showNodeTooltip(node, pointer) {
  const tooltip = $('nodeTooltip');
  if (!node || !pointer) {
    tooltip.classList.add('hidden');
    return;
  }
  tooltip.innerHTML = `<strong>Person ${node.group}-${node.localId + 1} · ${node.infected ? 'Infectious' : 'Susceptible'}</strong><dl><div><dt>Contacts</dt><dd>${node.neighbors.length}</dd></div><div><dt>Infectious contacts</dt><dd>${node.infectiousNeighbors}</dd></div><div><dt>Chance next step</dt><dd>${node.infected ? '—' : formatProbability(node.risk)}</dd></div></dl>`;
  tooltip.classList.remove('hidden');
  const left = clamp(pointer.x + 14, 8, window.innerWidth - 226);
  const top = clamp(pointer.y + 14, 8, window.innerHeight - 125);
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
}

function doStep() {
  if (!state.network || state.network.step >= MAX_STEPS) {
    stopPlayback();
    return;
  }
  const transmissions = stepOutbreak(state.network);
  state.scene?.updateNodes();
  state.scene?.animateTransmission(transmissions);
  updateUI();
  const p = state.network.params;
  const hasDynamicChurn = (p.edgeChurn || 0) > 0;
  const cfg = getEffectiveProtectionConfig(p);
  const fullBlockIn = cfg.inEff >= 1;
  const fullBlockOut = cfg.outEff >= 1;
  const hasActiveSpread = state.network.nodes.some((node) => (!node.infected && !node.recovered && node.risk > 0) || ((p.recoveryRate || 0) > 0 && node.infected));
  const canReconnect = hasDynamicChurn
    && state.network.nodes.some((node) => node.infected && node.neighbors.length > 0 && !(fullBlockOut && node.protectedOut))
    && state.network.nodes.some((node) => !node.infected && !node.recovered && node.neighbors.length > 0 && !(fullBlockIn && node.protectedIn));
  if (!hasActiveSpread && !canReconnect) {
    stopPlayback();
    showToast('No remaining active transmissions or recoveries.');
    return;
  }
  if (state.network.step >= MAX_STEPS) stopPlayback();
}

function schedulePlayback() {
  clearTimeout(state.playTimer);
  if (!state.playing) return;
  const speed = Number($('speedSelect').value);
  state.playTimer = setTimeout(() => {
    doStep();
    schedulePlayback();
  }, 760 / speed);
}

function startPlayback() {
  if (!state.network) return;
  if (state.network.step >= MAX_STEPS) {
    resetOutbreak(state.network);
    state.scene?.updateNodes();
    updateUI();
  }
  state.playing = true;
  updatePlayButton();
  schedulePlayback();
}

function stopPlayback() {
  state.playing = false;
  clearTimeout(state.playTimer);
  state.playTimer = null;
  updatePlayButton();
}

function updatePlayButton() {
  const button = $('playBtn');
  button.innerHTML = state.playing ? '<i data-lucide="pause"></i><span>Pause outbreak</span>' : '<i data-lucide="play"></i><span>Play outbreak</span>';
  refreshIcons();
}

function resetSimulation() {
  stopPlayback();
  resetOutbreak(state.network);
  state.scene?.updateNodes();
  updateUI();
  showToast('Outbreak reset; network and initial infections preserved.');
}

function applyPreset(name) {
  const preset = PRESETS[name];
  if (!preset) return;
  stopPlayback();
  for (const key of allParamKeys) state.params[key] = preset[key];
  document.querySelectorAll('[data-preset]').forEach((button) => button.classList.toggle('active', button.dataset.preset === name));
  $('sceneScenario').textContent = preset.label;
  rebuildNetwork();
}

function markCustom() {
  document.querySelectorAll('[data-preset]').forEach((button) => button.classList.remove('active'));
  $('sceneScenario').textContent = 'Custom investigation';
}

function inputIsLogProbability(key) {
  return key === 'pA' || key === 'pB';
}

function inputIsLogPrevalence(key) {
  return key === 'cA' || key === 'cB';
}

function handleSlider(event) {
  const input = event.currentTarget;
  const key = input.dataset.param;
  const integer = ['nA', 'nB', 'kA', 'kB'].includes(key);
  state.params[key] = integer
    ? Number.parseInt(input.value, 10)
    : inputIsLogProbability(key)
      ? log10ToProbability(Number.parseFloat(input.value))
      : inputIsLogPrevalence(key)
        ? log10ToPrevalence(Number.parseFloat(input.value))
        : Number.parseFloat(input.value);
  if (key === 'sA' || key === 'sB') {
    const balanced = balanceMixing(state.params, input.dataset.driver);
    Object.assign(state.params, balanced);
  } else if (integer) {
    const balanced = balanceMixing(state.params, 'A');
    Object.assign(state.params, balanced);
  }
  markCustom();
  syncControls();
  clearTimeout(state.rebuildTimer);
  if (key === 'pA' || key === 'pB') {
    state.network.params[key] = state.params[key];
    updateRisks(state.network);
    updateUI();
  } else {
    state.rebuildTimer = setTimeout(() => rebuildNetwork(), 130);
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadCSV() {
  const p = state.params;
  const config = Object.entries({ seed: state.seed, ...p }).map(([key, value]) => `# ${key},${value}`).join('\n');
  const rows = state.network.history.map((point) => `${point.t},${point.A.toFixed(6)},${point.B.toFixed(6)},${point.infectedA.toFixed(6)},${point.infectedB.toFixed(6)}`).join('\n');
  const blob = new Blob([`${config}\nstep,new_infection_A,new_infection_B,total_infected_A,total_infected_B\n${rows}\n`], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `network-atlas-seed-${state.seed}.csv`);
  showToast('Simulation history and settings downloaded.');
}

function downloadScenario() {
  const network = state.network;
  if (!network) return;
  const initialPrevalence = {};
  for (const group of ['A', 'B']) {
    const members = network.nodes.filter((node) => node.group === group);
    initialPrevalence[group] = members.length
      ? members.filter((node) => node.initial).length / members.length
      : 0;
  }
  const scenario = {
    format: 'network-atlas-scenario',
    version: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    scenario: {
      name: $('sceneScenario').textContent,
      seed: state.seed,
      prng: network.prng || OUTBREAK_PRNG_ID,
      parameters: { ...network.params },
      maximumSteps: MAX_STEPS,
    },
    initialConditions: {
      randomState: network.randomState,
      infectedIds: network.nodes.filter((node) => node.initial).map((node) => node.id),
      protectedIds: network.nodes.filter((node) => node.protected).map((node) => node.id),
      protectedInIds: network.nodes.filter((node) => node.protectedIn).map((node) => node.id),
      protectedOutIds: network.nodes.filter((node) => node.protectedOut).map((node) => node.id),
      initialEdges: (network.initialEdges || network.edges.map((edge) => [edge.a.id, edge.b.id])).map(([a, b]) => [a, b]),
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
    view: {
      display: {
        crossGroupTies: $('displayCross').checked,
        transmissionGlow: $('displayGlow').checked,
        groupLabels: $('displayLabels').checked,
        liveFrontier: $('displayFrontier').checked,
        autoRotate: $('displayRotate').checked,
      },
      selectedNodeId: state.selectedId,
      playbackSpeed: Number($('speedSelect').value),
      playing: state.playing,
      camera: state.scene ? {
        position: state.scene.camera.position.toArray(),
        target: state.scene.controls.target.toArray(),
      } : null,
    },
  };
  const blob = new Blob([`${JSON.stringify(scenario, null, 2)}\n`], { type: 'application/json;charset=utf-8' });
  downloadBlob(blob, `network-atlas-scenario-seed-${state.seed}-step-${network.step}.json`);
  showToast(`Complete scenario downloaded at step ${network.step}.`);
}

async function downloadSnapshot() {
  if (!state.scene || !state.network) {
    showToast('3D snapshot is unavailable without an active 3D scene.');
    return;
  }
  try {
    const blob = await state.scene.captureSnapshot();
    downloadBlob(blob, `network-atlas-snapshot-seed-${state.seed}-step-${state.network.step}.png`);
    showToast(`3D snapshot downloaded at step ${state.network.step}.`);
  } catch (error) {
    console.error('Unable to capture 3D snapshot:', error);
    showToast('Unable to capture 3D snapshot.');
  }
}

let toastTimer;
function showToast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').classList.add('visible');
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 2800);
}

function getExperimentSettings() {
  return {
    runs: clamp(Math.round(Number($('experimentRuns').value) || 30), 1, 100),
    steps: clamp(Math.round(Number($('experimentSteps').value) || 8), 1, 500),
  };
}

function getExperimentDescription() {
  const value = $('experimentDescription').value.trim();
  return value ? value : null;
}

function slugifyIdentifier(text) {
  if (!text) return '';
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
}

function updateExperimentSetup() {
  const { runs, steps } = getExperimentSettings();
  const description = getExperimentDescription();
  const tag = description ? ` · ${description}` : '';
  $('experimentSetup').textContent = `${$('sceneScenario').textContent}${tag} · seed ${state.seed} · ${runs} replicates · ${steps} steps`;
  $('runExperimentBtn').querySelector('span').textContent = `Run ${runs} replicates · ${steps} steps`;
}

function resetExperimentResults() {
  state.lastExperimentResult = null;
  $('experimentResults').classList.add('hidden');
  $('experimentEmpty').classList.remove('hidden');
  $('experimentProgress').classList.add('hidden');
}

function changeExperimentSettings() {
  const { runs, steps } = getExperimentSettings();
  $('experimentRuns').value = runs;
  $('experimentSteps').value = steps;
  resetExperimentResults();
  updateExperimentSetup();
}

function openDialog(dialog) {
  stopPlayback();
  if (dialog.id === 'experimentDialog') {
    const result = state.lastExperimentResult;
    if (result && (result.baseSeed !== state.seed || JSON.stringify(result.params) !== JSON.stringify(state.params))) resetExperimentResults();
    updateExperimentSetup();
  } else if (dialog.id === 'tutorialDialog') {
    const video = $('tutorialVideo');
    if (video && !video.getAttribute('src') && video.dataset.src) video.src = video.dataset.src;
  }
  dialog.showModal();
}

function closeDialog(dialog) {
  if (dialog.id === 'experimentDialog') cancelExperiment();
  if (dialog.id === 'tutorialDialog') $('tutorialVideo')?.pause();
  dialog.close();
}

function runExperiment() {
  cancelExperiment();
  const { runs, steps } = getExperimentSettings();
  $('experimentRuns').value = runs;
  $('experimentSteps').value = steps;
  updateExperimentSetup();
  resetExperimentResults();
  $('runExperimentBtn').disabled = true;
  $('experimentRuns').disabled = true;
  $('experimentSteps').disabled = true;
  $('experimentEmpty').classList.add('hidden');
  $('experimentProgress').classList.remove('hidden');
  $('experimentProgressBar').style.width = '0%';
  $('experimentProgressLabel').textContent = `Running 0 of ${runs}`;
  state.worker = new Worker(new URL('./experiment-worker.js', import.meta.url), { type: 'module' });
  state.worker.onmessage = (event) => {
    if (event.data.type === 'progress') {
      $('experimentProgressLabel').textContent = `Running ${event.data.completed} of ${event.data.total}`;
      $('experimentProgressBar').style.width = `${(event.data.completed / event.data.total) * 100}%`;
    } else if (event.data.type === 'result') {
      showExperimentResults(event.data);
      cancelExperiment();
    }
  };
  state.worker.onerror = (error) => {
    console.error('Repeated experiment failed:', error);
    showToast('The repeated experiment could not finish. Please try again.');
    $('experimentEmpty').classList.remove('hidden');
    $('experimentProgress').classList.add('hidden');
    cancelExperiment();
  };
  state.worker.postMessage({ params: state.params, seed: state.seed, runs, steps });
}

function cancelExperiment() {
  const wasRunning = Boolean(state.worker);
  if (state.worker) state.worker.terminate();
  state.worker = null;
  $('runExperimentBtn').disabled = false;
  $('experimentRuns').disabled = false;
  $('experimentSteps').disabled = false;
  if (wasRunning) {
    $('experimentProgress').classList.add('hidden');
    if (!state.lastExperimentResult) $('experimentEmpty').classList.remove('hidden');
  }
}

function quantile(sorted, q) {
  const position = (sorted.length - 1) * q;
  const base = Math.floor(position);
  const rest = position - base;
  return sorted[base + 1] !== undefined ? sorted[base] + rest * (sorted[base + 1] - sorted[base]) : sorted[base];
}

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function showExperimentResults(result) {
  state.lastExperimentResult = result;
  $('experimentProgress').classList.add('hidden');
  $('experimentResults').classList.remove('hidden');
  const sorted = [...result.gaps].sort((a, b) => a - b);
  const low = quantile(sorted, 0.05);
  const high = quantile(sorted, 0.95);
  $('replicateGap').textContent = signedPP(mean(result.gaps));
  $('replicateInterval').textContent = `${signedPP(low)} to ${signedPP(high)}`;
  $('replicateMeans').textContent = `${percent(mean(result.finalA))} / ${percent(mean(result.finalB))}`;
  const crossesZero = low < 0 && high > 0;
  $('replicateInterpretation').textContent = crossesZero
    ? 'The middle 90% of runs includes both positive and negative gaps. The sign of a single-run gap is therefore not a stable finding under these settings.'
    : 'The middle 90% of runs stays on one side of zero under these settings. This supports a repeatable model pattern, not a claim about inherent group vulnerability.';

  const binCount = 9;
  const min = Math.min(...result.gaps);
  const max = Math.max(...result.gaps);
  const width = Math.max(0.01, (max - min) / binCount);
  const bins = Array(binCount).fill(0);
  for (const gap of result.gaps) bins[Math.min(binCount - 1, Math.floor((gap - min) / width))] += 1;
  if (state.replicateChart) state.replicateChart.destroy();
  state.replicateChart = new Chart($('replicateChart'), {
    type: 'bar',
    data: { labels: bins.map((_, index) => signedPP(min + (index + 0.5) * width)), datasets: [{ label: 'Runs', data: bins, backgroundColor: '#5c998e', borderColor: '#0d7168', borderWidth: 1, borderRadius: 3 }] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { title: (items) => `Gap near ${items[0].label}`, label: (context) => `${context.parsed.y} replicate runs` } } },
      scales: { x: { title: { display: true, text: 'Cumulative infection gap (A − B)' }, ticks: { maxRotation: 45, font: { size: 9 } }, grid: { display: false } }, y: { title: { display: true, text: 'Number of runs' }, ticks: { precision: 0 }, grid: { color: '#e5ece8' } } },
    },
  });
}

function downloadExperimentJSON() {
  const result = state.lastExperimentResult;
  if (!result) return;
  const description = getExperimentDescription();
  const slug = slugifyIdentifier(description);
  const sorted = [...result.gaps].sort((a, b) => a - b);
  const payload = {
    format: 'network-atlas-repeated-experiment',
    version: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    scenario: {
      name: $('sceneScenario').textContent,
      description,
      baseSeed: result.baseSeed,
      prng: (result.params.edgeChurn || 0) > 0 ? OUTBREAK_PRNG_DYNAMIC_ID : OUTBREAK_PRNG_ID,
      parameters: { ...result.params },
    },
    design: {
      replicates: result.replicates.length,
      stepsPerReplicate: result.steps,
      seedIncrement: 9973,
      note: 'Variation across stochastic model runs; not a causal confidence interval.',
    },
    summary: {
      meanGap: mean(result.gaps),
      gapQuantile05: quantile(sorted, 0.05),
      gapQuantile95: quantile(sorted, 0.95),
      meanFinalA: mean(result.finalA),
      meanFinalB: mean(result.finalB),
      elapsedMilliseconds: result.elapsed,
    },
    replicates: result.replicates,
  };
  const blob = new Blob([`${JSON.stringify(payload)}\n`], { type: 'application/json;charset=utf-8' });
  const suffix = slug ? `-${slug}` : '';
  downloadBlob(blob, `network-atlas-experiment-seed-${result.baseSeed}-${result.replicates.length}r-${result.steps}s${suffix}.json`);
  showToast(`Downloaded ${result.replicates.length} replicates with ${result.steps} steps each.`);
}

// Controls
for (const key of paramsKeys) $(`slider${key.toUpperCase()}`).addEventListener('input', handleSlider);
$('sliderEdgeChurn').addEventListener('input', (event) => {
  const parsed = Number.parseFloat(event.currentTarget.value);
  state.params.edgeChurn = Number.isFinite(parsed) ? clamp(parsed, 0, 1) : 0;
  markCustom();
  syncControls();
  clearTimeout(state.rebuildTimer);
  state.rebuildTimer = setTimeout(() => rebuildNetwork(), 130);
});
$('sliderProtectionBudget').addEventListener('input', (event) => {
  state.params.protectionBudget = Number.parseInt(event.currentTarget.value, 10) || 0;
  markCustom();
  syncControls();
  clearTimeout(state.rebuildTimer);
  state.rebuildTimer = setTimeout(() => rebuildNetwork(), 130);
});
$('selectProtectionRule').addEventListener('change', (event) => {
  state.params.protectionRule = event.currentTarget.value;
  markCustom();
  rebuildNetwork();
});
$('selectProtectionDirection').addEventListener('change', (event) => {
  const prevDir = state.params.protectionDirection || 'in';
  const nextDir = event.currentTarget.value;
  if (nextDir === 'both' && (state.params.protectionInBudget || 0) === 0 && (state.params.protectionOutBudget || 0) === 0 && (state.params.protectionBudget || 0) > 0) {
    if (prevDir === 'out') {
      state.params.protectionOutBudget = state.params.protectionBudget;
      state.params.protectionOutRule = state.params.protectionRule || 'random';
      state.params.protectionOutEffectiveness = state.params.protectionEffectiveness ?? 1;
    } else {
      state.params.protectionInBudget = state.params.protectionBudget;
      state.params.protectionInRule = state.params.protectionRule || 'random';
      state.params.protectionInEffectiveness = state.params.protectionEffectiveness ?? 1;
    }
  }
  state.params.protectionDirection = nextDir;
  markCustom();
  syncControls();
  rebuildNetwork();
});
$('sliderProtectionEffectiveness').addEventListener('input', (event) => {
  const parsed = Number.parseFloat(event.currentTarget.value);
  state.params.protectionEffectiveness = Number.isFinite(parsed) ? clamp(parsed, 0, 1) : 1;
  markCustom();
  syncControls();
  clearTimeout(state.rebuildTimer);
  state.rebuildTimer = setTimeout(() => rebuildNetwork(), 130);
});
$('sliderProtectionInBudget').addEventListener('input', (event) => {
  state.params.protectionInBudget = Number.parseInt(event.currentTarget.value, 10) || 0;
  markCustom();
  syncControls();
  clearTimeout(state.rebuildTimer);
  state.rebuildTimer = setTimeout(() => rebuildNetwork(), 130);
});
$('selectProtectionInRule').addEventListener('change', (event) => {
  state.params.protectionInRule = event.currentTarget.value;
  markCustom();
  rebuildNetwork();
});
$('sliderProtectionInEffectiveness').addEventListener('input', (event) => {
  const parsed = Number.parseFloat(event.currentTarget.value);
  state.params.protectionInEffectiveness = Number.isFinite(parsed) ? clamp(parsed, 0, 1) : 1;
  markCustom();
  syncControls();
  clearTimeout(state.rebuildTimer);
  state.rebuildTimer = setTimeout(() => rebuildNetwork(), 130);
});
$('sliderProtectionOutBudget').addEventListener('input', (event) => {
  state.params.protectionOutBudget = Number.parseInt(event.currentTarget.value, 10) || 0;
  markCustom();
  syncControls();
  clearTimeout(state.rebuildTimer);
  state.rebuildTimer = setTimeout(() => rebuildNetwork(), 130);
});
$('selectProtectionOutRule').addEventListener('change', (event) => {
  state.params.protectionOutRule = event.currentTarget.value;
  markCustom();
  rebuildNetwork();
});
$('sliderProtectionOutEffectiveness').addEventListener('input', (event) => {
  const parsed = Number.parseFloat(event.currentTarget.value);
  state.params.protectionOutEffectiveness = Number.isFinite(parsed) ? clamp(parsed, 0, 1) : 1;
  markCustom();
  syncControls();
  clearTimeout(state.rebuildTimer);
  state.rebuildTimer = setTimeout(() => rebuildNetwork(), 130);
});
$('sliderRecoveryRate').addEventListener('input', (event) => {
  state.params.recoveryRate = clamp(Number.parseFloat(event.currentTarget.value) || 0, 0, 0.5);
  markCustom();
  syncControls();
  clearTimeout(state.rebuildTimer);
  state.rebuildTimer = setTimeout(() => rebuildNetwork(), 130);
});
document.querySelectorAll('[data-preset]').forEach((button) => button.addEventListener('click', () => applyPreset(button.dataset.preset)));
$('playBtn').addEventListener('click', () => state.playing ? stopPlayback() : startPlayback());
$('stepBtn').addEventListener('click', () => { stopPlayback(); doStep(); });
$('resetBtn').addEventListener('click', resetSimulation);
$('newNetworkBtn').addEventListener('click', () => { state.seed = state.seed % 999999 + 1; rebuildNetwork({ notify: true }); });
$('seedInput').addEventListener('change', () => { state.seed = clamp(Number.parseInt($('seedInput').value, 10) || 1, 1, 999999); rebuildNetwork(); });
$('resetViewBtn').addEventListener('click', () => state.scene?.resetView());
$('sceneHelpBtn').addEventListener('click', () => showToast('Drag to orbit, scroll or pinch to zoom. Click a person to focus their direct contacts; click empty space to clear. Arrow keys select, Enter edits at step 0, and Escape clears focus.'));
$('toggleInfectionBtn').addEventListener('click', toggleSelectedInfection);
$('clearSelectionBtn').addEventListener('click', clearSelection);
$('downloadBtn').addEventListener('click', downloadCSV);
$('downloadScenarioBtn').addEventListener('click', downloadScenario);
$('snapshotBtn').addEventListener('click', downloadSnapshot);
$('openTutorialBtn').addEventListener('click', () => openDialog($('tutorialDialog')));
$('openModelBtn').addEventListener('click', () => openDialog($('modelDialog')));
$('openExperimentBtn').addEventListener('click', () => openDialog($('experimentDialog')));
$('runExperimentBtn').addEventListener('click', runExperiment);
$('experimentRuns').addEventListener('change', changeExperimentSettings);
$('experimentSteps').addEventListener('change', changeExperimentSettings);
$('experimentDescription').addEventListener('input', updateExperimentSetup);
$('downloadExperimentBtn').addEventListener('click', downloadExperimentJSON);
$('speedSelect').addEventListener('change', schedulePlayback);
for (const [id, key] of [['displayCross', 'cross'], ['displayGlow', 'glow'], ['displayLabels', 'labels'], ['displayFrontier', 'frontier'], ['displayRotate', 'autoRotate']]) {
  $(id).addEventListener('change', (event) => {
    state.scene?.setDisplay(key, event.target.checked);
    if (key === 'frontier') $('frontierLegend').classList.toggle('hidden', !event.target.checked);
  });
}
document.querySelectorAll('.dialog-close').forEach((button) => button.addEventListener('click', () => closeDialog(button.closest('dialog'))));
document.querySelectorAll('dialog').forEach((dialog) => {
  dialog.addEventListener('click', (event) => {
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDialog(dialog);
  });
  dialog.addEventListener('cancel', () => {
    if (dialog.id === 'experimentDialog') cancelExperiment();
    if (dialog.id === 'tutorialDialog') $('tutorialVideo')?.pause();
  });
});
window.addEventListener('beforeunload', () => { cancelExperiment(); state.scene?.dispose(); });

initScene();
rebuildNetwork();
window.__APP_READY__ = true;
window.__SIM_STATE__ = () => ({
  params: { ...state.network.params },
  seed: state.seed,
  step: state.network.step,
  randomState: state.network.randomState,
  prng: state.network.prng,
  initialInfectedIds: state.network.nodes.filter((node) => node.initial).map((node) => node.id),
  metrics: getMetrics(state.network),
  frontierEnabled: state.scene?.display.frontier ?? false,
  renderedFrontierEdges: state.scene?.frontierVisibleCount ?? 0,
  totalFrontierEdges: state.scene?.frontierCount ?? 0,
  ...(state.scene?.getFocusStats() || { selectedNodeId: null, focusNodeCount: 0, focusNeighborIds: [], renderedFocusEdges: 0, totalFocusEdges: 0 }),
  selectedScreenPoint: state.scene?.getScreenPosition(state.selectedId) ?? null,
  playing: state.playing,
});
