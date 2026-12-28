import '@fontsource-variable/manrope';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './styles.css';
import { Chart, registerables } from 'chart.js';
import {
  createIcons, Waypoints, FlaskConical, BookOpen, RefreshCw, ChevronDown, Sigma,
  Scan, CircleHelp, MousePointer2, Play, Pause, StepForward, RotateCcw, Download,
  Lightbulb, ScanEye, UserRound, Plus, X, BarChart3, FileJson,
} from 'lucide';
import {
  PRESETS, MAX_STEPS, buildNetwork, stepOutbreak, resetOutbreak, toggleInitialInfection,
  getMetrics, updateRisks, meanField, balanceMixing, minimumMixing, percent, signedPP, clamp,
  formatProbability, log10ToProbability, probabilityToLog10, log10ToPrevalence, prevalenceToLog10,
} from './model.js';
import { NetworkScene } from './scene.js';

Chart.register(...registerables);
Chart.defaults.font.family = "'Manrope Variable', sans-serif";
Chart.defaults.color = '#5b716d';
const icons = { Waypoints, FlaskConical, BookOpen, RefreshCw, ChevronDown, Sigma, Scan, CircleHelp, MousePointer2, Play, Pause, StepForward, RotateCcw, Download, Lightbulb, ScanEye, UserRound, Plus, X, BarChart3, FileJson };
const refreshIcons = () => createIcons({ icons, attrs: { 'stroke-width': 1.8, 'aria-hidden': 'true' } });
refreshIcons();

const $ = (id) => document.getElementById(id);
const paramsKeys = ['nA', 'nB', 'sA', 'sB', 'cA', 'cB', 'kA', 'kB', 'pA', 'pB'];
const allParamKeys = [...paramsKeys, 'protectionBudget', 'protectionRule', 'protectionDirection', 'recoveryRate'];
const state = {
  params: { ...PRESETS.mixing },
  seed: 271828,
  network: null,
  scene: null,
  selectedId: null,
  playing: false,
  playTimer: null,
  targetStep: null,
  rebuildTimer: null,
  prediction: null,
  lesson: 0,
  worker: null,
  replicateChart: null,
  lastExperimentResult: null,
};
delete state.params.label;

const lessons = [
  {
    preset: 'mixing',
    title: 'Does where an outbreak starts matter?',
    description: 'Both groups have the same mean contact target and per-contact transmission chance. Individual target degrees vary; starting prevalence and mixing patterns also differ.',
    question: 'After 8 steps, which group will have more new infections?',
    prompt: '<strong>Try next:</strong> move Group A’s same-group ties toward random mixing. What changes, and what stays fixed?',
  },
  {
    preset: 'unequal',
    title: 'Contacts or transmission: which matters more?',
    description: 'Group B has a higher mean contact target and per-contact transmission chance. Individual target degrees vary in both groups; separate these mechanisms before explaining any outcome gap.',
    question: 'With different k and p, which group will have more new infections?',
    prompt: '<strong>Try next:</strong> make p equal while leaving k unequal. Then reverse the experiment. Isolate one mechanism at a time.',
  },
  {
    preset: 'equal',
    title: 'Should equal parameters produce equal curves?',
    description: 'The initial prevalence, contact targets, and transmission chances are equal. The finite network and every transmission draw are still random.',
    question: 'With equal infection parameters, what do you expect after 8 steps?',
    prompt: '<strong>Try next:</strong> use Repeat experiment. Look at the distribution of gaps rather than treating one run as the whole story.',
  },
];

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
  }
}

function rebuildNetwork({ notify = false } = {}) {
  stopPlayback();
  clearPredictionResult();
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
  $('selectProtectionDirection').value = p.protectionDirection || 'in';
  $('sliderRecoveryRate').value = p.recoveryRate ?? 0;
  $('valRecoveryRate').textContent = percent(p.recoveryRate ?? 0, 0);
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
  const hasRec = (p.recoveryRate || 0) > 0;
  const hasProt = (p.protectionBudget || 0) > 0;
  $('metricA').textContent = percent(m.A.prevalence);
  $('metricB').textContent = percent(m.B.prevalence);
  $('metricACount').textContent = hasRec
    ? `${m.A.infected} active · ${m.A.recovered} recovered of ${m.A.n}`
    : `${m.A.infected} of ${m.A.n} people`;
  $('metricBCount').textContent = hasRec
    ? `${m.B.infected} active · ${m.B.recovered} recovered of ${m.B.n}`
    : `${m.B.infected} of ${m.B.n} people`;
  $('protectedLegend').classList.toggle('hidden', m.protectedTotal === 0);
  $('recoveredLegend').classList.toggle('hidden', !hasRec && m.A.recovered + m.B.recovered === 0);
  const protSummary = hasProt
    ? `${m.protectedTotal} protected (${p.protectionRule}, blocks ${p.protectionDirection === 'out' ? 'onward' : 'acquisition'} · A ${m.A.protectedCount} / B ${m.B.protectedCount})`
    : 'No protected slots active';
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
  $('frontierNote').textContent = `${m.discordantEdges.toLocaleString()} live frontier ties: gold links join infectious and susceptible people.`;
  $('exposureA').textContent = percent(m.A.exposure);
  $('exposureB').textContent = percent(m.B.exposure);
  $('exposureBarA').style.width = `${Math.min(100, m.A.exposure * 100)}%`;
  $('exposureBarB').style.width = `${Math.min(100, m.B.exposure * 100)}%`;
  $('theoryA').textContent = formatProbability(theory.riskA);
  $('theoryB').textContent = formatProbability(theory.riskB);
  $('stepLabel').textContent = `Step ${m.step} of ${MAX_STEPS}`;
  $('stepProgress').style.width = `${(m.step / MAX_STEPS) * 100}%`;
  $('stepBtn').disabled = m.step >= MAX_STEPS;
  updateInsight(m);
  updateTrajectory();
  updatePersonPanel();
}

function updateInsight(m) {
  let text;
  if (m.step === 0) {
    text = `At the outset, ${percent(m.A.exposure)} of Group A’s contacts and ${percent(m.B.exposure)} of Group B’s contacts are infectious. Exposure is a network position, not an inherent trait.`;
  } else if (Math.abs(m.gap) < 0.03) {
    text = `The cumulative curves are close so far. A single run can still differ under equal parameters; repeated runs show how stable that similarity is.`;
  } else {
    const higher = m.gap > 0 ? 'A' : 'B';
    const exposureA = m.A.exposure;
    const exposureB = m.B.exposure;
    text = `Group ${higher} currently has more new infections. Compare the exposure pattern (${percent(exposureA)} versus ${percent(exposureB)}) and per-contact p before offering an explanation.`;
  }
  $('dynamicInsight').textContent = text;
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
  const dirLabel = (state.network.params.protectionDirection || 'in') === 'out' ? 'Out (onward)' : 'In (acquisition)';
  $('personProtection').textContent = node.protected ? `Protected · ${dirLabel}` : 'None';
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
  clearPredictionResult();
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
  if (state.targetStep !== null && state.network.step >= state.targetStep) {
    stopPlayback();
    showPredictionResult();
    return;
  }
  if (!state.network.nodes.some((node) => (!node.infected && !node.recovered && node.risk > 0) || ((state.network.params.recoveryRate || 0) > 0 && node.infected))) {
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

function startPlayback(targetStep = null) {
  if (!state.network) return;
  if (state.network.step >= MAX_STEPS) {
    resetOutbreak(state.network);
    state.scene?.updateNodes();
    updateUI();
  }
  state.targetStep = targetStep;
  state.playing = true;
  updatePlayButton();
  schedulePlayback();
}

function stopPlayback() {
  state.playing = false;
  state.targetStep = null;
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
  clearPredictionResult();
  updateUI();
  showToast('Outbreak reset; network and initial infections preserved.');
}

function clearPredictionResult() {
  state.prediction = null;
  document.querySelectorAll('[data-prediction]').forEach((button) => button.classList.remove('selected'));
  $('testPredictionBtn').disabled = true;
  $('lessonFeedback').classList.add('hidden');
  $('predictionBox').classList.remove('hidden');
}

function testPrediction() {
  if (!state.prediction) return;
  stopPlayback();
  resetOutbreak(state.network);
  state.scene?.updateNodes();
  updateUI();
  $('lessonFeedback').classList.add('hidden');
  startPlayback(8);
}

function showPredictionResult() {
  const m = getMetrics(state.network);
  const actual = Math.abs(m.gap) < 0.03 ? 'similar' : m.gap > 0 ? 'A' : 'B';
  const matched = actual === state.prediction;
  const label = actual === 'similar' ? 'the groups are about equal in this run' : `Group ${actual} has more new infections in this run`;
  const explanation = state.lesson === 0
    ? 'Starting prevalence and contact patterns changed exposure even though k and p began equal.'
    : state.lesson === 1
      ? 'Contact count changes the number of opportunities; p changes the chance per opportunity. Both influence the result.'
      : 'Equal parameters define equal conditions, not identical random outcomes. Replication is needed to judge the typical pattern.';
  $('lessonFeedback').innerHTML = `<strong>${matched ? 'Your prediction matched this run.' : 'This run challenged your prediction.'}</strong> After 8 steps, ${label}. ${explanation}`;
  $('lessonFeedback').classList.remove('hidden');
  $('lessonFeedback').focus({ preventScroll: true });
}

function applyPreset(name, { preserveLesson = false } = {}) {
  const preset = PRESETS[name];
  if (!preset) return;
  stopPlayback();
  for (const key of allParamKeys) state.params[key] = preset[key];
  document.querySelectorAll('[data-preset]').forEach((button) => button.classList.toggle('active', button.dataset.preset === name));
  $('sceneScenario').textContent = preset.label;
  if (!preserveLesson) {
    const lessonIndex = lessons.findIndex((lesson) => lesson.preset === name);
    if (lessonIndex >= 0) setLesson(lessonIndex, false);
  }
  rebuildNetwork();
}

function setLesson(index, applyScenario = true) {
  state.lesson = index;
  const lesson = lessons[index];
  document.querySelectorAll('[data-lesson]').forEach((button) => button.classList.toggle('active', Number(button.dataset.lesson) === index));
  $('lessonTitle').textContent = lesson.title;
  $('lessonDescription').textContent = lesson.description;
  $('predictionQuestion').textContent = lesson.question;
  $('lessonPrompt').innerHTML = lesson.prompt;
  clearPredictionResult();
  if (applyScenario) applyPreset(lesson.preset, { preserveLesson: true });
}

function markCustom() {
  document.querySelectorAll('[data-preset]').forEach((button) => button.classList.remove('active'));
  $('sceneScenario').textContent = 'Custom investigation';
  clearPredictionResult();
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
    version: 3,
    exportedAt: new Date().toISOString(),
    scenario: {
      name: $('sceneScenario').textContent,
      seed: state.seed,
      parameters: { ...network.params },
      maximumSteps: MAX_STEPS,
    },
    initialConditions: {
      randomState: network.randomState,
      infectedIds: network.nodes.filter((node) => node.initial).map((node) => node.id),
      protectedIds: network.nodes.filter((node) => node.protected).map((node) => node.id),
      prevalence: initialPrevalence,
    },
    current: {
      step: network.step,
      randomState: network.random.getState(),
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
  }
  dialog.showModal();
}

function closeDialog(dialog) {
  if (dialog.id === 'experimentDialog') cancelExperiment();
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
    version: 3,
    exportedAt: new Date().toISOString(),
    scenario: {
      name: $('sceneScenario').textContent,
      description,
      baseSeed: result.baseSeed,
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
  state.params.protectionDirection = event.currentTarget.value;
  markCustom();
  rebuildNetwork();
});
$('sliderRecoveryRate').addEventListener('input', (event) => {
  state.params.recoveryRate = clamp(Number.parseFloat(event.currentTarget.value) || 0, 0, 0.5);
  markCustom();
  syncControls();
  clearTimeout(state.rebuildTimer);
  state.rebuildTimer = setTimeout(() => rebuildNetwork(), 130);
});
document.querySelectorAll('[data-preset]').forEach((button) => button.addEventListener('click', () => applyPreset(button.dataset.preset)));
document.querySelectorAll('[data-lesson]').forEach((button) => button.addEventListener('click', () => setLesson(Number(button.dataset.lesson))));
document.querySelectorAll('[data-prediction]').forEach((button) => button.addEventListener('click', () => {
  state.prediction = button.dataset.prediction;
  document.querySelectorAll('[data-prediction]').forEach((option) => option.classList.toggle('selected', option === button));
  $('testPredictionBtn').disabled = false;
  $('lessonFeedback').classList.add('hidden');
}));
$('testPredictionBtn').addEventListener('click', testPrediction);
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
  dialog.addEventListener('cancel', () => { if (dialog.id === 'experimentDialog') cancelExperiment(); });
});
window.addEventListener('beforeunload', () => { cancelExperiment(); state.scene?.dispose(); });

initScene();
rebuildNetwork();
window.__APP_READY__ = true;
window.__SIM_STATE__ = () => ({
  params: state.params,
  seed: state.seed,
  step: state.network.step,
  randomState: state.network.random.getState(),
  initialInfectedIds: state.network.nodes.filter((node) => node.initial).map((node) => node.id),
  metrics: getMetrics(state.network),
  frontierEnabled: state.scene?.display.frontier ?? false,
  renderedFrontierEdges: state.scene?.frontierVisibleCount ?? 0,
  totalFrontierEdges: state.scene?.frontierCount ?? 0,
  ...(state.scene?.getFocusStats() || { selectedNodeId: null, focusNodeCount: 0, focusNeighborIds: [], renderedFocusEdges: 0, totalFocusEdges: 0 }),
  selectedScreenPoint: state.scene?.getScreenPosition(state.selectedId) ?? null,
  playing: state.playing,
});
