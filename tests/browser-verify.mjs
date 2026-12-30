import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outputDir = path.resolve(appDir, '../verification');
const baseURL = process.env.TEST_URL || 'http://127.0.0.1:7100';
await mkdir(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}) });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
const page = await context.newPage();
const consoleErrors = [];
const failedRequests = [];
page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
page.on('pageerror', (error) => consoleErrors.push(error.message));
page.on('response', (response) => { if (response.status() >= 400) failedRequests.push(`${response.status()} ${response.url()}`); });

const state = () => page.evaluate(() => window.__SIM_STATE__());
const waitStep = (step) => page.waitForFunction((target) => window.__SIM_STATE__().step >= target, step, { timeout: 15000 });
const results = {};

try {
  const started = Date.now();
  await page.goto(baseURL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__APP_READY__ === true);
  await page.locator('#sceneContainer canvas').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.getElementById('renderStats').textContent.includes('nodes'));
  results.coldStartMs = Date.now() - started;
  assert.equal((await state()).step, 0);
  assert.equal((await state()).params.nA, 800);
  assert.equal(await page.locator('#modelTagLabel').textContent(), 'Synchronous SIR model');
  assert.equal(await page.locator('#stepLabel').textContent(), 'Step 0 of 500');
  assert.equal(await page.locator('.control-label').filter({ hasText: 'Per-contact acquisition risk' }).count(), 1);
  assert.equal(await page.locator('#sceneContainer canvas').count(), 1);
  await page.screenshot({ path: path.join(outputDir, 'desktop-full.jpg'), fullPage: true, type: 'jpeg', quality: 86 });
  await page.locator('.scene-card').screenshot({ path: path.join(outputDir, 'scene-desktop.jpg'), type: 'jpeg', quality: 88 });

  await page.locator('#stepBtn').click();
  await waitStep(1);
  assert.equal((await state()).step, 1);
  results.stepControl = true;

  await page.locator('#playBtn').click();
  await waitStep(3);
  results.animationFps = await page.evaluate(() => new Promise((resolve) => {
    let frames = 0;
    const start = performance.now();
    function frame() {
      frames += 1;
      if (performance.now() - start >= 1500) resolve(Math.round((frames * 1000) / (performance.now() - start)));
      else requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }));
  await page.locator('#playBtn').click();
  assert.equal((await state()).playing, false);
  results.playPause = true;

  await page.locator('#resetBtn').click();
  assert.equal((await state()).step, 0);
  await page.locator('#sceneContainer canvas').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('#personDetails').isVisible(), true);
  const infectedBefore = (await state()).metrics.A.infected;
  await page.keyboard.press('Enter');
  assert.notEqual((await state()).metrics.A.infected, infectedBefore);
  const focused = await state();
  assert.ok(focused.selectedNodeId !== null);
  assert.ok(focused.focusNeighborIds.length > 0);
  assert.equal(focused.focusNodeCount, focused.focusNeighborIds.length + 1);
  assert.equal(focused.renderedFocusEdges, focused.focusNeighborIds.length);
  assert.equal(focused.totalFocusEdges, focused.focusNeighborIds.length);
  await page.locator('.scene-card').screenshot({ path: path.join(outputDir, 'focused-subnetwork.jpg'), type: 'jpeg', quality: 90 });
  await page.keyboard.press('Escape');
  assert.equal((await state()).selectedNodeId, null);
  assert.equal((await state()).focusNodeCount, 0);
  assert.equal((await state()).renderedFocusEdges, 0);
  await page.mouse.click(focused.selectedScreenPoint.x, focused.selectedScreenPoint.y);
  const clicked = await state();
  assert.ok(clicked.selectedNodeId !== null);
  assert.equal(clicked.renderedFocusEdges, clicked.focusNeighborIds.length);
  const canvasBounds = await page.locator('#sceneContainer canvas').boundingBox();
  await page.mouse.click(canvasBounds.x + 8, canvasBounds.y + 8);
  assert.equal((await state()).selectedNodeId, null);
  await page.mouse.click(focused.selectedScreenPoint.x, focused.selectedScreenPoint.y);
  assert.equal((await state()).selectedNodeId, clicked.selectedNodeId);
  await page.locator('#clearSelectionBtn').click();
  assert.equal((await state()).selectedNodeId, null);
  results.subnetworkFocus = true;
  results.keyboardAndSeedEditing = true;
  await page.locator('#resetBtn').click();

  await page.locator('#openModelBtn').click();
  assert.equal(await page.locator('#modelDialog').evaluate((dialog) => dialog.open), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#modelDialog').evaluate((dialog) => dialog.open), false);
  results.modelDialog = true;

  await page.locator('[data-preset="equal"]').click();
  assert.equal(await page.locator('#modelTagLabel').textContent(), 'Synchronous SI model');
  await page.locator('#resetBtn').click();
  for (const id of ['sliderPA', 'sliderPB']) {
    await page.locator(`#${id}`).evaluate((input) => { input.value = '-2'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  }
  await page.locator('#speedSelect').selectOption('4');
  await page.locator('#playBtn').click();
  await page.waitForFunction(() => window.__SIM_STATE__().step >= 40, undefined, { timeout: 25000 });
  await page.locator('#playBtn').click();
  assert.ok((await state()).step >= 40);
  assert.ok((await state()).step <= 250);
  results.extendedPlayback = true;
  await page.locator('#resetBtn').click();
  await page.locator('#speedSelect').selectOption('1');

  await page.locator('#openExperimentBtn').click();
  assert.equal(await page.locator('#experimentRuns').inputValue(), '30');
  assert.equal(await page.locator('#experimentSteps').inputValue(), '8');
  await page.locator('#runExperimentBtn').click();
  await page.locator('#experimentResults').waitFor({ state: 'visible', timeout: 60000 });
  assert.ok((await page.locator('#replicateMeans').textContent()).includes('/'));
  assert.equal(await page.locator('#replicateChart').isVisible(), true);
  await page.locator('#experimentDialog .dialog-close').first().click();
  results.repeatedExperiment = true;

  await page.locator('#openExperimentBtn').click();
  await page.locator('#experimentRuns').fill('101');
  await page.locator('#experimentRuns').press('Tab');
  await page.locator('#experimentSteps').fill('501');
  await page.locator('#experimentSteps').press('Tab');
  assert.equal(await page.locator('#experimentRuns').inputValue(), '100');
  assert.equal(await page.locator('#experimentSteps').inputValue(), '500');
  await page.locator('#experimentRuns').fill('3');
  await page.locator('#experimentRuns').press('Tab');
  await page.locator('#experimentSteps').fill('5');
  await page.locator('#experimentSteps').press('Tab');
  assert.ok((await page.locator('#experimentSetup').textContent()).includes('3 replicates · 5 steps'));
  await page.locator('#runExperimentBtn').click();
  await page.locator('#experimentResults').waitFor({ state: 'visible', timeout: 60000 });
  const experimentDownloadPromise = page.waitForEvent('download');
  await page.locator('#downloadExperimentBtn').click();
  const experimentDownload = await experimentDownloadPromise;
  const experimentState = await state();
  assert.equal(experimentDownload.suggestedFilename(), `network-atlas-experiment-seed-${experimentState.seed}-3r-5s.json`);
  const experiment = JSON.parse(await readFile(await experimentDownload.path(), 'utf8'));
  assert.equal(experiment.format, 'network-atlas-repeated-experiment');
  assert.equal(experiment.version, 7);
  assert.equal(experiment.scenario.prng, 'counter-fmix32-age-v1');
  assert.ok(!Number.isNaN(Date.parse(experiment.exportedAt)));
  assert.deepEqual(experiment.scenario.parameters, experimentState.params);
  assert.equal(experiment.scenario.baseSeed, experimentState.seed);
  assert.equal(experiment.scenario.description, null);
  assert.equal(experiment.design.replicates, 3);
  assert.equal(experiment.design.stepsPerReplicate, 5);
  assert.equal(experiment.replicates.length, 3);
  assert.equal(new Set(experiment.replicates.map((replicate) => replicate.seed)).size, 3);
  for (const replicate of experiment.replicates) {
    assert.equal(replicate.finalMetrics.step, 5);
    assert.equal(replicate.history.length, 6);
    assert.equal(replicate.history[0].t, 0);
    assert.equal(replicate.history[5].t, 5);
    assert.ok(Array.isArray(replicate.initialInfectedIds));
    assert.ok(Number.isFinite(replicate.initialRandomState));
    assert.equal(replicate.finalRandomState, undefined);
    assert.ok(Number.isFinite(replicate.finalMetrics.gap));
  }
  assert.ok(Number.isFinite(experiment.summary.meanGap));
  await page.locator('#experimentDescription').fill('  Arm A: High Mixing (v2)!  ');
  assert.equal(await page.locator('#experimentResults').isVisible(), true);
  assert.ok((await page.locator('#experimentSetup').textContent()).includes('Arm A: High Mixing (v2)!'));
  const taggedDownloadPromise = page.waitForEvent('download');
  await page.locator('#downloadExperimentBtn').click();
  const taggedDownload = await taggedDownloadPromise;
  assert.equal(taggedDownload.suggestedFilename(), `network-atlas-experiment-seed-${experimentState.seed}-3r-5s-arm-a-high-mixing-v2.json`);
  const taggedExperiment = JSON.parse(await readFile(await taggedDownload.path(), 'utf8'));
  assert.equal(taggedExperiment.scenario.description, 'Arm A: High Mixing (v2)!');
  await page.locator('#experimentDescription').fill('');
  await page.locator('#experimentDialog').screenshot({ path: path.join(outputDir, 'experiment-export.jpg'), type: 'jpeg', quality: 88 });
  await page.locator('#experimentDialog .dialog-close').first().click();
  results.experimentSettingsAndExport = true;

  await page.locator('[data-preset="caregiverBridge"]').click();
  assert.ok((await page.locator('#sceneScenario').textContent()).includes('caregiver'));
  assert.equal(await page.locator('#modelTagLabel').textContent(), 'Synchronous SIR model');
  const seedBefore = (await state()).seed;
  await page.locator('#newNetworkBtn').click();
  assert.equal((await state()).seed, seedBefore + 1);
  results.presetsAndNewNetwork = true;

  await page.locator('#sliderPA').evaluate((input) => { input.value = '0'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.ok(Math.abs((await state()).params.pA - 0.01) < 1e-12);
  assert.equal(await page.locator('#valPA').textContent(), '1.00%');
  assert.equal(await page.locator('#sliderPA').getAttribute('aria-valuetext'), '1.00%');
  await page.locator('#sliderPA').evaluate((input) => { input.value = '-2'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.ok(Math.abs((await state()).params.pA - 0.0001) < 1e-12);
  assert.equal(await page.locator('#valPA').textContent(), '0.010%');
  await page.locator('#sliderPA').evaluate((input) => { input.value = '2'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.equal((await state()).params.pA, 1);
  assert.equal(await page.locator('#valPA').textContent(), '100%');
  await page.locator('#crossInfo').hover();
  await page.locator('#tipCross').waitFor({ state: 'visible' });
  await page.waitForFunction(() => getComputedStyle(document.getElementById('tipCross')).opacity === '1');
  assert.equal(await page.locator('#tipCross').isVisible(), true);
  assert.ok((await page.locator('#tipCross').textContent()).includes('Display only'));
  assert.equal(await page.locator('#displayCross').isChecked(), true);
  await page.locator('.display-bar').screenshot({ path: path.join(outputDir, 'display-help.jpg'), type: 'jpeg', quality: 88 });
  await page.locator('#frontierInfo').focus();
  await page.locator('#tipFrontier').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#tipFrontier').isVisible(), true);
  assert.ok((await page.locator('#tipFrontier').textContent()).includes('infectious–susceptible'));
  assert.equal(await page.locator('#displayFrontier').isChecked(), false);
  results.displayHelp = true;
  await page.locator('#displayCross').uncheck();
  await page.locator('#displayGlow').uncheck();
  await page.locator('#displayLabels').uncheck();
  await page.locator('#displayFrontier').check();
  assert.equal((await state()).frontierEnabled, true);
  assert.ok((await state()).metrics.discordantEdges > 0);
  assert.equal((await state()).renderedFrontierEdges, (await state()).metrics.discordantEdges);
  assert.equal(await page.locator('#frontierLegend').isVisible(), true);
  await page.locator('#stepBtn').click();
  await waitStep(1);
  assert.equal((await state()).renderedFrontierEdges, (await state()).metrics.discordantEdges);
  await page.locator('.scene-card').screenshot({ path: path.join(outputDir, 'live-frontier.jpg'), type: 'jpeg', quality: 90 });
  await page.locator('#resetBtn').click();
  assert.equal((await state()).step, 0);
  assert.equal((await state()).renderedFrontierEdges, (await state()).metrics.discordantEdges);
  await page.locator('#sceneContainer canvas').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  assert.ok((await state()).renderedFrontierEdges <= (await state()).totalFocusEdges);
  assert.equal((await state()).totalFrontierEdges, (await state()).metrics.discordantEdges);
  await page.keyboard.press('Escape');
  assert.equal((await state()).selectedNodeId, null);
  assert.equal((await state()).renderedFrontierEdges, (await state()).metrics.discordantEdges);
  await page.locator('#displayFrontier').uncheck();
  assert.equal((await state()).frontierEnabled, false);
  assert.equal(await page.locator('#frontierLegend').isVisible(), false);
  await page.locator('#displayRotate').check();
  await page.locator('#displayRotate').uncheck();
  results.liveFrontier = true;
  results.parameterAndDisplayControls = true;

  const maxStarted = Date.now();
  await page.evaluate(() => {
    for (const [id, value] of [['sliderNA', '1000'], ['sliderNB', '1000'], ['sliderKA', '16'], ['sliderKB', '16']]) {
      const input = document.getElementById(id);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await page.waitForFunction(() => {
    const current = window.__SIM_STATE__();
    return current.metrics.A.n === 1000 && current.metrics.B.n === 1000 && current.params.kA === 16 && current.params.kB === 16;
  }, undefined, { timeout: 15000 });
  results.maxNetworkBuildMs = Date.now() - maxStarted;
  await page.locator('#stepBtn').click();
  await waitStep(1);
  assert.equal((await state()).metrics.A.n + (await state()).metrics.B.n, 2000);
  assert.ok((await state()).metrics.crossEdges > 0);
  await page.locator('.scene-card').screenshot({ path: path.join(outputDir, 'max-network.jpg'), type: 'jpeg', quality: 88 });
  await page.locator('.control-panel').screenshot({ path: path.join(outputDir, 'full-range-controls.jpg'), type: 'jpeg', quality: 88 });
  results.maxPopulationAndContacts = true;
  await page.locator('[data-preset="measlesPocket"]').click();

  // Verify Prevention effectiveness slider inside Protection & recovery
  await page.locator('details.control-section summary', { hasText: 'Protection & recovery' }).click();
  await page.locator('#sliderProtectionBudget').evaluate((input) => { input.value = '80'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('#sliderProtectionEffectiveness').evaluate((input) => { input.value = '0.75'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForFunction(() => {
    const current = window.__SIM_STATE__();
    return current.params.protectionBudget === 80 && current.params.protectionEffectiveness === 0.75;
  }, undefined, { timeout: 10000 });
  assert.equal(await page.locator('#valProtectionEffectiveness').textContent(), '75%');
  assert.equal(await page.locator('#sliderProtectionEffectiveness').getAttribute('aria-valuetext'), '75%');
  assert.ok((await page.locator('#protectionNote').textContent()).includes('75% eff.'));
  await page.locator('#sliderProtectionEffectiveness').evaluate((input) => { input.value = '0'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForFunction(() => window.__SIM_STATE__().params.protectionEffectiveness === 0, undefined, { timeout: 10000 });
  assert.equal(await page.locator('#valProtectionEffectiveness').textContent(), '0%');
  assert.equal(await page.locator('#sliderProtectionEffectiveness').getAttribute('aria-valuetext'), '0%');
  assert.ok((await page.locator('#protectionNote').textContent()).includes('0% eff.'));
  results.protectionEffectivenessControl = true;

  // Verify Both mode (independent In & Out settings + active/latent/dual telemetry)
  await page.locator('#selectProtectionDirection').selectOption('both');
  await page.waitForFunction(() => window.__SIM_STATE__().params.protectionDirection === 'both', undefined, { timeout: 10000 });
  assert.equal(await page.locator('#protectionSingleControls').evaluate((el) => el.classList.contains('hidden')), true);
  assert.equal(await page.locator('#protectionBothControls').evaluate((el) => el.classList.contains('hidden')), false);
  await page.locator('#sliderProtectionInBudget').evaluate((input) => { input.value = '60'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('#selectProtectionInRule').selectOption('highest-degree');
  await page.locator('#sliderProtectionInEffectiveness').evaluate((input) => { input.value = '0.8'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('#sliderProtectionOutBudget').evaluate((input) => { input.value = '50'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('#selectProtectionOutRule').selectOption('bridge');
  await page.locator('#sliderProtectionOutEffectiveness').evaluate((input) => { input.value = '0.6'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForFunction(() => {
    const p = window.__SIM_STATE__().params;
    return p.protectionInBudget === 60 && p.protectionInRule === 'highest-degree' && p.protectionInEffectiveness === 0.8
      && p.protectionOutBudget === 50 && p.protectionOutRule === 'bridge' && p.protectionOutEffectiveness === 0.6;
  }, undefined, { timeout: 10000 });
  const bothNote = await page.locator('#protectionNote').textContent();
  assert.ok(bothNote.includes('In 60 (highest-degree, 80%)'), `unexpected both note: ${bothNote}`);
  assert.ok(bothNote.includes('Out 50 (bridge, 60%'), `unexpected both note: ${bothNote}`);
  assert.ok(bothNote.includes('latent)') && bothNote.includes('dual'), `expected latent & dual telemetry: ${bothNote}`);
  results.protectionBothControl = true;

  await page.locator('details.control-section summary', { hasText: 'Protection & recovery' }).click();
  await page.locator('#sliderEdgeChurn').evaluate((input) => { input.value = '0.25'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForFunction(() => window.__SIM_STATE__().params.edgeChurn === 0.25, undefined, { timeout: 10000 });
  assert.equal(await page.locator('#valEdgeChurn').textContent(), '25%');
  assert.equal(await page.locator('#sliderEdgeChurn').getAttribute('aria-valuetext'), '25%');
  assert.ok((await page.locator('#footerModelNote').textContent()).includes('Dynamic network (25% turnover/step)'));
  results.edgeChurnControl = true;
  await page.locator('[data-preset="measlesPocket"]').click();
  await page.waitForFunction(() => window.__SIM_STATE__().params.protectionBudget === 0 && window.__SIM_STATE__().params.protectionEffectiveness === 1 && window.__SIM_STATE__().params.edgeChurn === 0, undefined, { timeout: 10000 });

  const downloadPromise = page.waitForEvent('download');
  await page.locator('#downloadBtn').click();
  const download = await downloadPromise;
  assert.ok(download.suggestedFilename().endsWith('.csv'));
  results.csvExport = true;

  await page.locator('#stepBtn').click();
  await waitStep(1);
  await page.locator('#stepBtn').click();
  await waitStep(2);
  const current = await state();
  assert.equal(current.step, 2);
  const scenarioDownloadPromise = page.waitForEvent('download');
  await page.locator('#downloadScenarioBtn').click();
  const scenarioDownload = await scenarioDownloadPromise;
  assert.equal(scenarioDownload.suggestedFilename(), `network-atlas-scenario-seed-${current.seed}-step-2.json`);
  const scenario = JSON.parse(await readFile(await scenarioDownload.path(), 'utf8'));
  assert.equal(scenario.format, 'network-atlas-scenario');
  assert.equal(scenario.version, 7);
  assert.equal(scenario.scenario.prng, 'counter-fmix32-age-v1');
  assert.ok(Array.isArray(scenario.initialConditions.initialEdges));
  assert.ok(Array.isArray(scenario.initialConditions.protectedInIds));
  assert.ok(Array.isArray(scenario.initialConditions.protectedOutIds));
  assert.ok(!Number.isNaN(Date.parse(scenario.exportedAt)));
  assert.equal(scenario.scenario.seed, current.seed);
  assert.equal(scenario.scenario.maximumSteps, 500);
  assert.deepEqual(scenario.scenario.parameters, current.params);
  assert.equal(scenario.current.step, current.step);
  assert.equal(scenario.initialConditions.randomState, current.randomState);
  assert.equal(scenario.current.randomState, undefined);
  assert.deepEqual(scenario.current.metrics, current.metrics);
  assert.equal(scenario.history.length, current.step + 1);
  assert.equal(scenario.network.nodes.length, current.params.nA + current.params.nB);
  assert.equal(scenario.network.edges.length, current.metrics.crossEdges + current.metrics.withinEdges);
  assert.deepEqual(scenario.initialConditions.infectedIds, current.initialInfectedIds);
  assert.deepEqual(
    scenario.network.nodes.filter((node) => node.initial).map((node) => node.id),
    scenario.initialConditions.infectedIds,
  );
  assert.deepEqual(
    scenario.network.nodes.filter((node) => node.infected).map((node) => node.id),
    scenario.current.infectedIds,
  );
  for (const group of ['A', 'B']) {
    const members = scenario.network.nodes.filter((node) => node.group === group);
    const initialCount = members.filter((node) => node.initial).length;
    assert.equal(scenario.initialConditions.prevalence[group], initialCount / members.length);
    assert.equal(scenario.current.metrics[group].infected, members.filter((node) => node.infected).length);
  }
  for (const node of scenario.network.nodes) {
    assert.equal(node.degree, node.neighborIds.length);
    assert.ok(Number.isInteger(node.degreeTarget));
    assert.ok(node.degreeTarget >= 0 && node.degreeTarget <= 4 * scenario.scenario.parameters[`k${node.group}`]);
    assert.ok(node.degree <= node.degreeTarget);
  }
  assert.ok(new Set(scenario.network.nodes.map((node) => node.degreeTarget)).size > 1);
  for (const edge of scenario.network.edges) {
    assert.equal(edge.length, 2);
    assert.ok(scenario.network.nodes[edge[0]]);
    assert.ok(scenario.network.nodes[edge[1]]);
  }
  const exportedFrontier = scenario.network.edges.filter(([a, b]) => scenario.network.nodes[a].infected !== scenario.network.nodes[b].infected).length;
  assert.equal(exportedFrontier, scenario.current.metrics.discordantEdges);
  assert.equal(scenario.view.display.liveFrontier, false);
  results.scenarioJsonExport = true;

  const snapshotDownloadPromise = page.waitForEvent('download');
  await page.locator('#snapshotBtn').click();
  const snapshotDownload = await snapshotDownloadPromise;
  assert.equal(snapshotDownload.suggestedFilename(), `network-atlas-snapshot-seed-${current.seed}-step-${current.step}.png`);
  const snapshotBytes = await readFile(await snapshotDownload.path());
  assert.ok(snapshotBytes.length > 1000, `Snapshot PNG unexpectedly small: ${snapshotBytes.length} bytes`);
  assert.deepEqual([...snapshotBytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  results.snapshotPngExport = true;

  results.resources = await page.evaluate(() => {
    const entries = performance.getEntriesByType('resource');
    return { count: entries.length, transferKB: Math.round(entries.reduce((sum, entry) => sum + (entry.transferSize || 0), 0) / 1024) };
  });

  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
    await page.waitForTimeout(250);
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth, undefined, { timeout: 3000 });
    const dimensions = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
    if (dimensions.scrollWidth > dimensions.width) {
      const offenders = await page.evaluate(() => [...document.querySelectorAll('body *')].map((element) => {
        const rect = element.getBoundingClientRect();
        return { tag: element.tagName, id: element.id, className: String(element.className).slice(0, 90), left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width), scrollWidth: element.scrollWidth };
      }).filter((item) => item.right > innerWidth + 1 || item.left < -1 || item.scrollWidth > item.width + 2).slice(0, 30));
      await page.screenshot({ path: path.join(outputDir, `overflow-${width}.jpg`), fullPage: true, type: 'jpeg', quality: 85 });
      console.error('Overflow diagnostics', JSON.stringify(offenders, null, 2));
    }
    assert.ok(dimensions.scrollWidth <= dimensions.width, `Horizontal overflow at ${width}: ${dimensions.scrollWidth}`);
    results[`overflow${width}`] = false;
  }
  const mobile = await context.newPage();
  mobile.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(`Mobile: ${message.text()}`); });
  mobile.on('pageerror', (error) => consoleErrors.push(`Mobile: ${error.message}`));
  await mobile.setViewportSize({ width: 375, height: 812 });
  await mobile.goto(baseURL, { waitUntil: 'networkidle' });
  await mobile.waitForFunction(() => window.__APP_READY__ === true && document.getElementById('renderStats').textContent.includes('nodes'));
  await mobile.screenshot({ path: path.join(outputDir, 'mobile-full.jpg'), fullPage: true, type: 'jpeg', quality: 86 });
  await mobile.locator('#stepBtn').click();
  await mobile.waitForFunction(() => window.__SIM_STATE__().step === 1);
  results.mobileStepControl = true;
  await mobile.locator('#sceneContainer canvas').focus();
  await mobile.keyboard.press('ArrowRight');
  assert.ok((await mobile.evaluate(() => window.__SIM_STATE__().focusNodeCount)) > 0);
  await mobile.locator('.scene-card').screenshot({ path: path.join(outputDir, 'mobile-focused-subnetwork.jpg'), type: 'jpeg', quality: 88 });
  await mobile.locator('#clearSelectionBtn').click();
  assert.equal(await mobile.evaluate(() => window.__SIM_STATE__().selectedNodeId), null);
  results.mobileSubnetworkFocus = true;
  await mobile.locator('#crossInfo').click();
  await mobile.locator('#tipCross').waitFor({ state: 'visible' });
  assert.equal(await mobile.locator('#tipCross').isVisible(), true);
  assert.equal(await mobile.locator('#displayCross').isChecked(), true);
  await mobile.locator('.display-bar').screenshot({ path: path.join(outputDir, 'mobile-display-help.jpg'), type: 'jpeg', quality: 88 });
  results.mobileDisplayHelp = true;
  await mobile.locator('#openExperimentBtn').click();
  await mobile.locator('#experimentDialog').waitFor({ state: 'visible' });
  assert.equal(await mobile.locator('#experimentRuns').inputValue(), '30');
  assert.equal(await mobile.locator('#experimentSteps').inputValue(), '8');
  await mobile.locator('#experimentDialog').screenshot({ path: path.join(outputDir, 'mobile-experiment-controls.jpg'), type: 'jpeg', quality: 88 });
  await mobile.locator('#experimentDialog .dialog-close').first().click();
  results.mobileExperimentControls = true;
  await mobile.close();

  assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('\n')}`);
  assert.deepEqual(failedRequests, [], `Failed requests: ${failedRequests.join('\n')}`);
  results.consoleErrors = consoleErrors;
  results.failedRequests = failedRequests;
  results.status = 'PASS';
  console.log(JSON.stringify(results, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ...results, status: 'FAIL', consoleErrors, failedRequests, error: error.stack }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
