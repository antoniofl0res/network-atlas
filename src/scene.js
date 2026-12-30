import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { isEdgeDiscordant, getEffectiveProtectionConfig } from './model.js';

const COLORS = {
  background: 0x102b30,
  grid: 0x2a4a4e,
  A: { susceptible: 0xb96c58, initial: 0xff8d70, acquired: 0xffb59f },
  B: { susceptible: 0x4e8ba0, initial: 0x70d1ed, acquired: 0xb2e9f8 },
  recovered: 0x6f8488,
  protected: 0x34d399,
  protectedIn: 0x34d399,
  protectedOut: 0x38bdf8,
  protectedBoth: 0xc084fc,
  glow: 0xffd77d,
};

export class NetworkScene {
  constructor(container, callbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.network = null;
    this.nodeMeshes = [];
    this.edgeLines = [];
    this.pulses = [];
    this.selectedId = null;
    this.needsRender = true;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.display = { cross: true, glow: true, labels: true, autoRotate: false, frontier: false };
    this.frontierLines = null;
    this.frontierCount = 0;
    this.frontierVisibleCount = 0;
    this.focusLines = { within: null, cross: null };
    this.focusCounts = { within: 0, cross: 0 };
    this.focusNodeCount = 0;
    this.clock = new THREE.Clock();
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.lastHover = 0;
    this.frames = 0;
    this.fps = 0;
    this.fpsStarted = performance.now();

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute('role', 'application');
    this.renderer.domElement.setAttribute('aria-label', 'Interactive 3D contact network. Drag to orbit, scroll to zoom, arrow keys to focus a person and their direct contacts, Enter to toggle an initial infection at time zero, and Escape to restore the full network.');
    container.prepend(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(COLORS.background);
    this.scene.fog = new THREE.Fog(COLORS.background, 13, 27);
    this.camera = new THREE.PerspectiveCamera(46, 1, 0.1, 100);
    this.camera.position.set(0, 2.4, 12.8);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.minDistance = 7;
    this.controls.maxDistance = 22;
    this.controls.maxPolarAngle = Math.PI * 0.82;
    this.controls.autoRotateSpeed = 0.55;
    this.controls.addEventListener('change', () => { this.needsRender = true; });

    this.scene.add(new THREE.HemisphereLight(0xd8f4f2, 0x17373b, 2.1));
    const key = new THREE.DirectionalLight(0xffe9d2, 2.4);
    key.position.set(-4, 8, 7);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x8ed9e8, 1.2);
    rim.position.set(6, 1, -6);
    this.scene.add(rim);

    const grid = new THREE.GridHelper(20, 20, COLORS.grid, COLORS.grid);
    grid.position.y = -2.65;
    grid.material.transparent = true;
    grid.material.opacity = 0.22;
    this.scene.add(grid);

    for (const x of [-3.15, 3.15]) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(1.75, 1.77, 80),
        new THREE.MeshBasicMaterial({ color: x < 0 ? COLORS.A.initial : COLORS.B.initial, transparent: true, opacity: 0.28, side: THREE.DoubleSide }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(x, -2.62, 0);
      this.scene.add(ring);
    }

    this.dynamic = new THREE.Group();
    this.scene.add(this.dynamic);
    this.selection = new THREE.Mesh(
      new THREE.SphereGeometry(0.14, 12, 8),
      new THREE.MeshBasicMaterial({ color: 0xf4f8f5, wireframe: true, transparent: true, opacity: 0.9 }),
    );
    this.selection.visible = false;
    this.scene.add(this.selection);

    this.labels = ['A', 'B'].map((group) => {
      const label = document.createElement('div');
      label.className = `scene-label scene-label-${group.toLowerCase()}`;
      label.setAttribute('aria-hidden', 'true');
      container.append(label);
      return label;
    });

    this.bindPointerEvents();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => this.animate());
  }

  bindPointerEvents() {
    const canvas = this.renderer.domElement;
    let down = null;
    canvas.addEventListener('pointerdown', (event) => { down = { x: event.clientX, y: event.clientY }; });
    canvas.addEventListener('pointerup', (event) => {
      if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) return;
      const node = this.pick(event);
      this.callbacks.onSelect?.(node);
      down = null;
    });
    canvas.addEventListener('pointermove', (event) => {
      if (event.buttons || performance.now() - this.lastHover < 55) return;
      this.lastHover = performance.now();
      const node = this.pick(event);
      canvas.style.cursor = node ? 'pointer' : 'grab';
      this.callbacks.onHover?.(node, { x: event.clientX, y: event.clientY });
    });
    canvas.addEventListener('pointerleave', () => this.callbacks.onHover?.(null));
    canvas.addEventListener('keydown', (event) => {
      if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Enter', ' '].includes(event.key)) event.preventDefault();
      if (['ArrowRight', 'ArrowDown'].includes(event.key)) this.callbacks.onCycle?.(1);
      if (['ArrowLeft', 'ArrowUp'].includes(event.key)) this.callbacks.onCycle?.(-1);
      if (event.key === 'Enter' || event.key === ' ') this.callbacks.onToggle?.();
      if (event.key === 'Escape') this.callbacks.onClear?.();
    });
  }

  pick(event) {
    if (!this.network) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.nodeMeshes, false);
    if (!hits.length) return null;
    const hit = hits[0];
    const group = hit.object.userData.group;
    const localId = hit.instanceId;
    return this.network.nodes.find((node) => node.group === group && node.localId === localId) || null;
  }

  clearDynamic() {
    for (const child of [...this.dynamic.children]) {
      this.dynamic.remove(child);
      child.geometry?.dispose();
      if (Array.isArray(child.material)) child.material.forEach((material) => material.dispose());
      else child.material?.dispose();
    }
    this.nodeMeshes = [];
    this.edgeLines = [];
    this.frontierLines = null;
    this.frontierCount = 0;
    this.frontierVisibleCount = 0;
    this.focusLines = { within: null, cross: null };
    this.focusCounts = { within: 0, cross: 0 };
    this.focusNodeCount = 0;
  }

  setNetwork(network) {
    this.network = network;
    this.selectedId = null;
    this.selection.visible = false;
    this.pulses = [];
    this.clearDynamic();
    const localCounts = { A: 0, B: 0 };
    network.nodes.forEach((node) => {
      node.localId = localCounts[node.group]++;
    });

    for (const group of ['A', 'B']) {
      const nodes = network.nodes.filter((node) => node.group === group);
      const geometry = group === 'A' ? new THREE.IcosahedronGeometry(0.078, 1) : new THREE.BoxGeometry(0.125, 0.125, 0.125);
      const material = new THREE.MeshStandardMaterial({ roughness: 0.48, metalness: 0.04 });
      const mesh = new THREE.InstancedMesh(geometry, material, nodes.length);
      mesh.userData.group = group;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.dynamic.add(mesh);
      this.nodeMeshes.push(mesh);
    }

    const haloGeometry = new THREE.IcosahedronGeometry(0.11, 0);
    const haloMaterial = new THREE.MeshBasicMaterial({ color: COLORS.glow, transparent: true, opacity: 0.16, depthWrite: false, blending: THREE.AdditiveBlending });
    this.halos = new THREE.InstancedMesh(haloGeometry, haloMaterial, network.nodes.length);
    this.halos.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.dynamic.add(this.halos);

    const ringGeometry = new THREE.TorusGeometry(0.115, 0.018, 6, 16);
    const ringMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false });
    this.protectedRings = new THREE.InstancedMesh(ringGeometry, ringMaterial, network.nodes.length);
    this.protectedRings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.dynamic.add(this.protectedRings);

    this.pulseMesh = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(0.045, 0),
      new THREE.MeshBasicMaterial({ color: COLORS.glow }),
      100,
    );
    this.pulseMesh.count = 0;
    this.pulseMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.dynamic.add(this.pulseMesh);

    this.buildEdges();
    this.updateNodes();
    this.updateLabels();
    this.applyDisplay();
    this.needsRender = true;
  }

  buildEdges() {
    const groups = { within: [], cross: [] };
    for (const edge of this.network.edges) groups[edge.cross ? 'cross' : 'within'].push(edge);
    for (const type of ['within', 'cross']) {
      const all = groups[type];
      const cap = type === 'cross' ? 850 : 1500;
      const stride = Math.max(1, Math.ceil(all.length / cap));
      const positions = [];
      for (let i = 0; i < all.length; i += stride) {
        const { a, b } = all[i];
        positions.push(a.position.x, a.position.y, a.position.z, b.position.x, b.position.y, b.position.z);
      }
      const geometry = new THREE.BufferGeometry();
      const attr = new THREE.Float32BufferAttribute(positions, 3);
      attr.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('position', attr);
      const material = type === 'cross'
        ? new THREE.LineDashedMaterial({ color: 0xe6c979, transparent: true, opacity: 0.42, dashSize: 0.11, gapSize: 0.075 })
        : new THREE.LineBasicMaterial({ color: 0x9bb4b5, transparent: true, opacity: 0.16 });
      const lines = new THREE.LineSegments(geometry, material);
      if (type === 'cross') lines.computeLineDistances();
      lines.userData.type = type;
      lines.userData.baseOpacity = material.opacity;
      lines.userData.stride = stride;
      this.dynamic.add(lines);
      this.edgeLines.push(lines);
    }

    // Preallocate for the complete edge set, but draw only discordant pairs.
    // Unlike the static web, this layer never subsamples away a frontier tie.
    const frontierGeometry = new THREE.BufferGeometry();
    const frontierPositions = new THREE.Float32BufferAttribute(new Float32Array(this.network.edges.length * 6), 3);
    frontierPositions.setUsage(THREE.DynamicDrawUsage);
    frontierGeometry.setAttribute('position', frontierPositions);
    frontierGeometry.setDrawRange(0, 0);
    this.frontierLines = new THREE.LineSegments(frontierGeometry, new THREE.LineBasicMaterial({
      color: COLORS.glow,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      blending: THREE.NormalBlending,
    }));
    this.frontierLines.frustumCulled = false;
    this.frontierLines.visible = false;
    this.dynamic.add(this.frontierLines);

    // Selection shows every direct tie, independently of background-edge sampling.
    for (const type of ['within', 'cross']) {
      const geometry = new THREE.BufferGeometry();
      const positions = new THREE.Float32BufferAttribute(new Float32Array(this.network.edges.length * 6), 3);
      positions.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('position', positions);
      geometry.setDrawRange(0, 0);
      const material = type === 'cross'
        ? new THREE.LineDashedMaterial({ color: 0xe6c979, transparent: true, opacity: 0.9, dashSize: 0.11, gapSize: 0.075, depthWrite: false })
        : new THREE.LineBasicMaterial({ color: 0xd7e6df, transparent: true, opacity: 0.76, depthWrite: false });
      const lines = new THREE.LineSegments(geometry, material);
      lines.userData.type = type;
      lines.frustumCulled = false;
      lines.visible = false;
      this.focusLines[type] = lines;
      this.dynamic.add(lines);
    }
  }

  updateFocus() {
    if (!this.network || !this.focusLines.within) return;
    const selected = this.network.nodes[this.selectedId];
    this.focusCounts = { within: 0, cross: 0 };
    this.focusNodeCount = selected ? selected.neighbors.length + 1 : 0;
    for (const edge of this.network.edges) {
      if (!selected || (edge.a.id !== selected.id && edge.b.id !== selected.id)) continue;
      const type = edge.cross ? 'cross' : 'within';
      const lines = this.focusLines[type];
      const positions = lines.geometry.attributes.position;
      let offset = this.focusCounts[type] * 6;
      for (const node of [edge.a, edge.b]) {
        positions.array[offset++] = node.position.x;
        positions.array[offset++] = node.position.y;
        positions.array[offset++] = node.position.z;
      }
      this.focusCounts[type] += 1;
    }
    for (const type of ['within', 'cross']) {
      const lines = this.focusLines[type];
      const count = this.focusCounts[type];
      lines.geometry.attributes.position.needsUpdate = true;
      lines.geometry.setDrawRange(0, count * 2);
      if (type === 'cross') lines.computeLineDistances();
      lines.visible = count > 0 && (type === 'within' || this.display.cross);
    }
    this.needsRender = true;
  }

  updateFrontier() {
    if (!this.frontierLines || !this.network) return;
    const positions = this.frontierLines.geometry.attributes.position;
    let offset = 0;
    this.frontierCount = 0;
    this.frontierVisibleCount = 0;
    const cfg = getEffectiveProtectionConfig(this.network.params);
    for (const edge of this.network.edges) {
      if (!isEdgeDiscordant(edge, cfg.direction, cfg.direction === 'out' ? cfg.outEff : cfg.inEff, cfg.outEff)) continue;
      this.frontierCount += 1;
      if (this.selectedId !== null && edge.a.id !== this.selectedId && edge.b.id !== this.selectedId) continue;
      for (const node of [edge.a, edge.b]) {
        positions.array[offset++] = node.position.x;
        positions.array[offset++] = node.position.y;
        positions.array[offset++] = node.position.z;
      }
      this.frontierVisibleCount += 1;
    }
    positions.needsUpdate = true;
    this.frontierLines.geometry.setDrawRange(0, this.frontierVisibleCount * 2);
    this.frontierLines.visible = this.display.frontier && this.frontierVisibleCount > 0;
  }

  updateEdges() {
    if (!this.network || !this.edgeLines.length) return;
    const groups = { within: [], cross: [] };
    for (const edge of this.network.edges) groups[edge.cross ? 'cross' : 'within'].push(edge);
    for (const lines of this.edgeLines) {
      const type = lines.userData.type;
      const all = groups[type];
      const stride = lines.userData.stride || 1;
      const positions = lines.geometry.attributes.position;
      const arr = positions.array;
      let offset = 0;
      for (let i = 0; i < all.length && offset + 5 < arr.length; i += stride) {
        const { a, b } = all[i];
        arr[offset++] = a.position.x;
        arr[offset++] = a.position.y;
        arr[offset++] = a.position.z;
        arr[offset++] = b.position.x;
        arr[offset++] = b.position.y;
        arr[offset++] = b.position.z;
      }
      positions.needsUpdate = true;
      if (type === 'cross') lines.computeLineDistances();
    }
  }

  updateNodes() {
    if (!this.network) return;
    if ((this.network.params.edgeChurn || 0) > 0) {
      this.updateEdges();
      if (this.selectedId !== null) this.updateFocus();
    }
    this.updateFrontier();
    const matrix = new THREE.Matrix4();
    const color = new THREE.Color();
    const background = new THREE.Color(COLORS.background);
    const scaleVector = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const selectedNode = this.network.nodes[this.selectedId];
    const focusIds = selectedNode ? new Set([selectedNode.id, ...selectedNode.neighbors.map((node) => node.id)]) : null;
    for (const mesh of this.nodeMeshes) {
      const group = mesh.userData.group;
      const nodes = this.network.nodes.filter((node) => node.group === group);
      nodes.forEach((node, index) => {
        const status = !node.infected ? 'susceptible' : node.initial ? 'initial' : 'acquired';
        const selected = node.id === this.selectedId;
        const inFocus = !focusIds || focusIds.has(node.id);
        const scale = selected ? 1.75 : !inFocus ? 0.62 : node.recovered ? 0.88 : node.infected ? 1.22 : 1;
        scaleVector.setScalar(scale);
        matrix.compose(node.position, quaternion, scaleVector);
        mesh.setMatrixAt(index, matrix);
        color.setHex(node.recovered ? COLORS.recovered : COLORS[group][status]);
        if (!inFocus) color.lerp(background, 0.9);
        mesh.setColorAt(index, color);
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
    }

    this.network.nodes.forEach((node, index) => {
      const inFocus = !focusIds || focusIds.has(node.id);
      const scale = inFocus && node.infected && this.display.glow ? (node.infectedAt === this.network.step && this.network.step > 0 ? 1.75 : 1.35) : 0;
      matrix.compose(node.position, quaternion, scaleVector.setScalar(scale));
      this.halos.setMatrixAt(index, matrix);
    });
    this.halos.instanceMatrix.needsUpdate = true;

    let protCount = 0;
    const isBoth = (this.network.params.protectionDirection || 'in') === 'both';
    this.network.nodes.forEach((node, index) => {
      const inFocus = !focusIds || focusIds.has(node.id);
      const show = node.protected && inFocus;
      if (show) protCount += 1;
      const scale = show ? (node.id === this.selectedId ? 1.55 : 1.0) : 0;
      matrix.compose(node.position, quaternion, scaleVector.setScalar(scale));
      this.protectedRings.setMatrixAt(index, matrix);
      if (isBoth) {
        color.setHex(
          node.protectedIn && node.protectedOut
            ? COLORS.protectedBoth
            : node.protectedOut
              ? COLORS.protectedOut
              : COLORS.protectedIn,
        );
      } else {
        color.setHex(COLORS.protected);
      }
      this.protectedRings.setColorAt(index, color);
    });
    this.protectedRings.instanceMatrix.needsUpdate = true;
    if (this.protectedRings.instanceColor) this.protectedRings.instanceColor.needsUpdate = true;
    this.protectedRings.visible = protCount > 0;

    const selected = this.network.nodes[this.selectedId];
    this.selection.visible = Boolean(selected);
    if (selected) this.selection.position.copy(selected.position);
    this.needsRender = true;
  }

  setSelected(node) {
    this.selectedId = node?.id ?? null;
    this.updateFocus();
    this.updateNodes();
    this.applyDisplay();
  }

  getFocusStats() {
    const selected = this.network?.nodes[this.selectedId];
    return {
      selectedNodeId: this.selectedId,
      focusNodeCount: this.focusNodeCount,
      focusNeighborIds: selected ? selected.neighbors.map((node) => node.id) : [],
      renderedFocusEdges: this.focusCounts.within + (this.display.cross ? this.focusCounts.cross : 0),
      totalFocusEdges: this.focusCounts.within + this.focusCounts.cross,
    };
  }

  updateLabels() {
    if (!this.network) return;
    this.labels[0].textContent = `GROUP A · ${this.network.params.nA} people`;
    this.labels[1].textContent = `GROUP B · ${this.network.params.nB} people`;
  }

  applyDisplay() {
    for (const line of this.edgeLines) {
      if (line.userData.type === 'cross') line.visible = this.display.cross;
      line.material.opacity = this.selectedId !== null
        ? (line.userData.type === 'cross' ? 0.025 : 0.012)
        : this.display.frontier
          ? (line.userData.type === 'cross' ? 0.045 : 0.025)
          : line.userData.baseOpacity;
    }
    if (this.frontierLines) this.frontierLines.visible = this.display.frontier && this.frontierVisibleCount > 0;
    for (const type of ['within', 'cross']) {
      const lines = this.focusLines[type];
      if (lines) lines.visible = this.focusCounts[type] > 0 && (type === 'within' || this.display.cross);
    }
    if (this.halos) this.halos.visible = this.display.glow;
    this.controls.autoRotate = this.display.autoRotate && !this.reducedMotion;
    this.labels.forEach((label) => { label.hidden = !this.display.labels; });
    this.callbacks.onStats?.(this.getStats());
    this.needsRender = true;
  }

  setDisplay(key, value) {
    this.display[key] = value;
    if (key === 'cross') this.updateFocus();
    if (key === 'glow') this.updateNodes();
    this.applyDisplay();
  }

  animateTransmission(transmissions) {
    if (this.reducedMotion) return;
    const relevant = this.selectedId === null ? transmissions : transmissions.filter(({ node, source }) => node.id === this.selectedId || source.id === this.selectedId);
    this.pulses = relevant.slice(0, 100).map(({ node, source }) => ({
      from: new THREE.Vector3().copy(source.position), to: new THREE.Vector3().copy(node.position), progress: 0,
    }));
    this.pulseMesh.count = this.pulses.length;
    this.needsRender = true;
  }

  resetView() {
    const distance = 12.8 * Math.max(1, 1.15 / this.camera.aspect);
    const height = 2.4 * (distance / 12.8);
    this.camera.position.set(0, height, distance);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.needsRender = true;
  }

  resize() {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this.resetView();
    this.needsRender = true;
  }

  positionLabels() {
    if (!this.network || !this.display.labels) return;
    const points = [new THREE.Vector3(-3.15, 2.85, 0), new THREE.Vector3(3.15, 2.85, 0)];
    points.forEach((point, index) => {
      point.project(this.camera);
      const x = (point.x * 0.5 + 0.5) * this.container.clientWidth;
      const y = (-point.y * 0.5 + 0.5) * this.container.clientHeight;
      this.labels[index].style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
      this.labels[index].style.opacity = point.z > 1 ? '0' : '1';
    });
  }

  animate() {
    const delta = Math.min(this.clock.getDelta(), 0.05);
    const changed = this.controls.update();
    let active = this.needsRender || changed || this.controls.autoRotate;
    if (this.pulses.length) {
      const matrix = new THREE.Matrix4();
      const position = new THREE.Vector3();
      const scale = new THREE.Vector3(1, 1, 1);
      const quaternion = new THREE.Quaternion();
      this.pulses.forEach((pulse, index) => {
        pulse.progress += delta * 1.9;
        position.lerpVectors(pulse.from, pulse.to, Math.min(1, pulse.progress));
        matrix.compose(position, quaternion, scale);
        this.pulseMesh.setMatrixAt(index, matrix);
      });
      this.pulseMesh.instanceMatrix.needsUpdate = true;
      this.pulses = this.pulses.filter((pulse) => pulse.progress < 1);
      this.pulseMesh.count = this.pulses.length;
      active = true;
    }
    if (active) {
      this.renderer.render(this.scene, this.camera);
      this.positionLabels();
      this.needsRender = false;
      this.frames += 1;
    }
    const now = performance.now();
    if (now - this.fpsStarted >= 1000) {
      this.fps = Math.round((this.frames * 1000) / (now - this.fpsStarted));
      this.frames = 0;
      this.fpsStarted = now;
      this.callbacks.onStats?.(this.getStats());
    }
  }

  getScreenPosition(nodeId) {
    const node = this.network?.nodes[nodeId];
    if (!node) return null;
    const point = new THREE.Vector3(node.position.x, node.position.y, node.position.z).project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + (point.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-point.y * 0.5 + 0.5) * rect.height,
    };
  }

  getStats() {
    return {
      fps: this.fps,
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      nodes: this.network?.nodes.length || 0,
      visualEdges: this.edgeLines.reduce((sum, line) => sum + line.geometry.attributes.position.count / 2, 0),
      frontierEnabled: this.display.frontier,
      frontierEdges: this.frontierVisibleCount,
      frontierTotalEdges: this.frontierCount,
      focusEdges: this.focusCounts.within + this.focusCounts.cross,
      focused: this.selectedId !== null,
    };
  }

  captureSnapshot() {
    this.renderer.render(this.scene, this.camera);
    this.positionLabels();

    const glCanvas = this.renderer.domElement;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = glCanvas.width;
    outCanvas.height = glCanvas.height;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) return Promise.reject(new Error('Failed to create snapshot canvas context.'));

    ctx.drawImage(glCanvas, 0, 0);

    if (this.network && this.display.labels) {
      const scaleX = outCanvas.width / Math.max(1, this.container.clientWidth);
      const scaleY = outCanvas.height / Math.max(1, this.container.clientHeight);
      const fontSize = Math.round(10 * scaleY);
      const padX = 8 * scaleX;
      const padY = 4 * scaleY;
      const radius = 6 * scaleY;
      const borderWidth = Math.max(1, Math.round(scaleY));
      const accents = ['#ff8d70', '#70d1ed'];
      const points = [new THREE.Vector3(-3.15, 2.85, 0), new THREE.Vector3(3.15, 2.85, 0)];

      ctx.save();
      ctx.font = `600 ${fontSize}px "IBM Plex Mono", ui-monospace, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      points.forEach((point, index) => {
        const text = this.labels[index]?.textContent?.trim();
        if (!text) return;
        point.project(this.camera);
        if (point.z > 1) return;

        const cx = (point.x * 0.5 + 0.5) * outCanvas.width;
        const cy = (-point.y * 0.5 + 0.5) * outCanvas.height;
        const textWidth = ctx.measureText(text).width;
        const boxW = textWidth + padX * 2;
        const boxH = fontSize + padY * 2;
        const x = cx - boxW / 2;
        const y = cy - boxH / 2;

        ctx.beginPath();
        ctx.roundRect(x, y, boxW, boxH, radius);
        ctx.fillStyle = 'rgba(16, 43, 48, 0.78)';
        ctx.fill();
        ctx.lineWidth = borderWidth;
        ctx.strokeStyle = 'rgba(220, 234, 230, 0.16)';
        ctx.stroke();

        ctx.beginPath();
        ctx.strokeStyle = accents[index];
        ctx.lineWidth = borderWidth;
        ctx.moveTo(x + radius, y + boxH - borderWidth / 2);
        ctx.lineTo(x + boxW - radius, y + boxH - borderWidth / 2);
        ctx.stroke();

        ctx.fillStyle = '#e5efec';
        ctx.fillText(text, cx, cy);
      });

      ctx.restore();
    }

    return new Promise((resolve, reject) => {
      outCanvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode snapshot PNG.'));
      }, 'image/png');
    });
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.clearDynamic();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labels.forEach((label) => label.remove());
  }
}
