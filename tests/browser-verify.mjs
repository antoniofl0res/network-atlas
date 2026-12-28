import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outputDir = path.resolve(appDir, '../verification');
const baseURL = process.env.TEST_URL || 'http://127.0.0.1:7100';
await mkdir(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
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
  assert.equal((await state()).params.nA, 420);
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
  results.keyboardAndSeedEditing = true;
  await page.locator('#resetBtn').click();

  await page.locator('#openModelBtn').click();
  assert.equal(await page.locator('#modelDialog').evaluate((dialog) => dialog.open), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#modelDialog').evaluate((dialog) => dialog.open), false);
  results.modelDialog = true;

  await page.locator('[data-preset="mixing"]').click();
  await page.locator('[data-prediction="B"]').click();
  await page.locator('#testPredictionBtn').click();
  await page.locator('#lessonFeedback').waitFor({ state: 'visible', timeout: 15000 });
  assert.equal((await state()).step, 8);
  assert.ok((await page.locator('#lessonFeedback').textContent()).includes('After 8 steps'));
  results.guidedPrediction = true;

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
  await page.locator('#runExperimentBtn').click();
  await page.locator('#experimentResults').waitFor({ state: 'visible', timeout: 60000 });
  assert.ok((await page.locator('#replicateMeans').textContent()).includes('/'));
  assert.equal(await page.locator('#replicateChart').isVisible(), true);
  await page.locator('#experimentDialog .dialog-close').first().click();
  results.repeatedExperiment = true;

  await page.locator('[data-preset="random"]').click();
  assert.ok((await page.locator('#sceneScenario').textContent()).includes('Population-proportional'));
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
  await page.locator('.control-section summary').filter({ hasText: '3D display' }).click();
  await page.locator('#crossInfo').hover();
  await page.locator('#tipCross').waitFor({ state: 'visible' });
  await page.waitForFunction(() => getComputedStyle(document.getElementById('tipCross')).opacity === '1');
  assert.equal(await page.locator('#tipCross').isVisible(), true);
  assert.ok((await page.locator('#tipCross').textContent()).includes('Display only'));
  assert.equal(await page.locator('#displayCross').isChecked(), true);
  await page.locator('.control-panel').screenshot({ path: path.join(outputDir, 'display-help.jpg'), type: 'jpeg', quality: 88 });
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
  assert.equal((await state()).renderedFrontierEdges, (await state()).metrics.discordantEdges);
  await page.locator('#displayFrontier').uncheck();
  assert.equal((await state()).frontierEnabled, false);
  assert.equal(await page.locator('#frontierLegend').isVisible(), false);
  await page.locator('#displayRotate').check();
  await page.locator('#displayRotate').uncheck();
  results.liveFrontier = true;
  results.parameterAndDisplayControls = true;

  const maxStarted = Date.now();
  for (const [id, value] of [['sliderNA', '1000'], ['sliderNB', '1000'], ['sliderKA', '16'], ['sliderKB', '16']]) {
    await page.locator(`#${id}`).evaluate((input, nextValue) => { input.value = nextValue; input.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  }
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
  await page.locator('[data-preset="mixing"]').click();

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
  assert.equal(scenario.version, 1);
  assert.ok(!Number.isNaN(Date.parse(scenario.exportedAt)));
  assert.equal(scenario.scenario.seed, current.seed);
  assert.deepEqual(scenario.scenario.parameters, current.params);
  assert.equal(scenario.current.step, current.step);
  assert.equal(scenario.current.randomState, current.randomState);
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
  await mobile.locator('.control-section summary').filter({ hasText: '3D display' }).click();
  await mobile.locator('#crossInfo').click();
  await mobile.locator('#tipCross').waitFor({ state: 'visible' });
  assert.equal(await mobile.locator('#tipCross').isVisible(), true);
  assert.equal(await mobile.locator('#displayCross').isChecked(), true);
  await mobile.locator('.control-panel').screenshot({ path: path.join(outputDir, 'mobile-display-help.jpg'), type: 'jpeg', quality: 88 });
  results.mobileDisplayHelp = true;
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
