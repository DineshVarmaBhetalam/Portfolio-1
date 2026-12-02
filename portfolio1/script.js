(() => {
  'use strict';

  const canvas = document.querySelector('#race-canvas');
  const motionButton = document.querySelector('#motion-toggle');
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  const compact = window.matchMedia(
    '(max-width: 539px), (max-width: 680px) and (min-height: 511px), (max-width: 900px) and (orientation: portrait)'
  );
  const stages = [...document.querySelectorAll('[data-stage]')];
  const navLinks = [...document.querySelectorAll('.site-nav a')];
  const speedDisplay = document.querySelector('#speed-display');
  const speedValue = document.querySelector('#speed-value');
  const progressValue = document.querySelector('#progress-value');
  const lapFill = document.querySelector('#lap-fill');
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const mix = (a, b, t) => a + (b - a) * t;
  const ease = (t) => t * t * (3 - 2 * t);

  let race;
  let scrollTrigger;
  let stageFrames = [];
  let activeStage = -1;
  let paused = motionPreference.matches;
  let frameId = 0;
  let lastTime = 0;
  let distance = 0;
  let lateral = 0.19;
  let speed = 0;
  let lastReadout = -1;
  let lastPercent = -1;
  let contextLost = false;

  function scrollLimit() {
    return Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  }

  function measureStages() {
    const limit = scrollLimit();
    stageFrames = stages.map((stage) => ({
      scroll: clamp(stage.offsetTop, 0, limit),
      lateral: stage.dataset.car === 'left' ? -0.19 : 0.19,
      id: stage.id
    }));
  }

  function getFraming(scroll) {
    const next = stageFrames.findIndex((stage) => stage.scroll > scroll);
    const lastIndex = stageFrames.length - 1;
    const from = next < 0 ? lastIndex : Math.max(0, next - 1);
    const to = next < 0 ? lastIndex : next;
    const a = stageFrames[from];
    const b = stageFrames[to];
    const portion = a === b ? 0 : clamp((scroll - a.scroll) / (b.scroll - a.scroll), 0, 1);
    const index = portion > 0.5 ? to : from;

    if (index !== activeStage) {
      activeStage = index;
      for (const link of navLinks) {
        if (link.hash === '#' + stageFrames[index].id) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
    }

    return mix(a.lateral, b.lateral, ease(clamp((portion - 0.17) / 0.66, 0, 1)));
  }

  function updateTelemetry(progress, velocity) {
    const percent = Math.round(progress * 100);
    const readout = Math.round(velocity);

    if (percent !== lastPercent) {
      progressValue.textContent = String(percent).padStart(2, '0') + '%';
      lastPercent = percent;
    }
    if (readout !== lastReadout) {
      speedValue.textContent = String(readout).padStart(3, '0');
      lastReadout = readout;
    }
    lapFill.style.transform = 'scaleX(' + progress + ')';
  }

  function scheduleFrame() {
    if (frameId) return;
    lastTime = performance.now();
    frameId = requestAnimationFrame(updateFrame);
  }

  function updateFrame(now) {
    frameId = 0;
    const dt = clamp((now - lastTime) / 1000, 1 / 240, 0.05);
    lastTime = now;
    const limit = scrollLimit();
    const scroll = clamp(window.scrollY, 0, limit);
    const progress = clamp(scrollTrigger?.progress ?? (scroll / limit), 0, 1);
    const frameTarget = getFraming(scroll);
    const moving = race && !paused && !contextLost;

    if (moving) {
      const targetDistance = progress * race.length;
      const previousDistance = distance;
      distance = mix(distance, targetDistance, 1 - Math.exp(-dt * 4.2));
      lateral = mix(lateral, frameTarget, 1 - Math.exp(-dt * 4.8));
      if (Math.abs(targetDistance - distance) < 0.018) distance = targetDistance;
      if (Math.abs(frameTarget - lateral) < 0.001) lateral = frameTarget;

      const delta = distance - previousDistance;
      const velocity = clamp(Math.abs(delta) / dt * 3.6, 0, 360);
      speed = mix(speed, velocity, 1 - Math.exp(-dt * 6));
      if (speed < 0.5 && distance === targetDistance) speed = 0;

      race.draw(distance, delta, lateral, speed);
      if (distance !== targetDistance || lateral !== frameTarget || speed > 0) {
        frameId = requestAnimationFrame(updateFrame);
      }
    }

    updateTelemetry(moving ? distance / race.length : progress, moving ? speed : 0);
  }

  function setPaused(next) {
    paused = next;
    speed = 0;
    document.documentElement.classList.toggle('motion-paused', paused);
    motionButton.setAttribute('aria-pressed', String(paused));
    motionButton.title = paused ? 'Resume race animation' : 'Pause race animation';
    scheduleFrame();
  }

  function createRace(T) {
    let renderer;
    try {
      renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch {
      return null;
    }

    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(43, 1, 0.1, 680);
    const route = new T.CatmullRomCurve3(
      [
        [0, 17], [2, -27], [28, -69], [91, -87], [145, -62],
        [159, -13], [133, 27], [94, 41], [94, 80], [44, 126],
        [-28, 113], [-62, 79], [-47, 47]
      ].map(([x, z]) => new T.Vector3(x, 0, z)),
      true, 'centripetal'
    );
    route.arcLengthDivisions = 1800;
    const length = route.getLength();
    const ortho = new T.Vector3();
    const point = new T.Vector3();
    const tangent = new T.Vector3();
    const ahead = new T.Vector3();
    const behind = new T.Vector3();
    const target = new T.Vector3();
    const position = new T.Vector3();
    const up = new T.Vector3(0, 1, 0);
    const cameraSize = new T.Vector2();
    const roadWidth = 7.4;
    const wrap = (value) => ((value % 1) + 1) % 1;
    let viewportWidth = 0;
    let viewportHeight = 0;
    let offsetX;

    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFSoftShadowMap;
    scene.fog = new T.FogExp2(0x4b2831, 0.016);
    scene.add(new T.HemisphereLight(0xffe5e7, 0x504960, 1.55));

    const key = new T.DirectionalLight(0xffe6d9, 2.85);
    const keyOffset = new T.Vector3(-3.5, 8, -4.5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    Object.assign(key.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 1, far: 22 });
    key.shadow.camera.updateProjectionMatrix();
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.018;
    scene.add(key, key.target);
    const rim = new T.DirectionalLight(0xb6c8ec, 1.55);
    rim.position.set(4, 5, 6);
    scene.add(rim);

    function material(color, roughness = 0.66, metalness = 0.06) {
      return new T.MeshStandardMaterial({ color, roughness, metalness });
    }

    function lightMaterial(color) {
      return new T.MeshBasicMaterial({ color, toneMapped: false });
    }

    function box(parent, surface, x, y, z, width, height, depth) {
      const mesh = new T.Mesh(new T.BoxGeometry(width, height, depth), surface);
      mesh.position.set(x, y, z);
      parent.add(mesh);
      return mesh;
    }

    function setEnvironment() {
      const studio = new T.Scene();
      studio.background = new T.Color(0x4d414b);
      box(studio, new T.MeshBasicMaterial({ color: new T.Color(0xffe5de).multiplyScalar(3) }), -7, 8, -7, 5, 1, 14);
      box(studio, new T.MeshBasicMaterial({ color: new T.Color(0xa6bfff).multiplyScalar(3) }), 9, 5, 7, 3, 8, 12);
      box(studio, new T.MeshBasicMaterial({ color: new T.Color(0xff5025).multiplyScalar(1.8) }), -7, 1, 6, 1, 5, 7);
      const prefilter = new T.PMREMGenerator(renderer);
      scene.environment = prefilter.fromScene(studio, 0.04).texture;
      prefilter.dispose();
      studio.traverse((child) => {
        child.geometry?.dispose();
        child.material?.dispose();
      });
    }

    function buildSky() {
      const sky = new T.Mesh(
        new T.SphereGeometry(330, 32, 18),
        new T.ShaderMaterial({
          side: T.BackSide,
          depthWrite: false,
          fog: false,
          uniforms: {
            zenith: { value: new T.Color('#14121f') },
            horizon: { value: new T.Color('#55323d') },
            afterglow: { value: new T.Color('#f66042') }
          },
          vertexShader: `
            varying vec3 direction;
            void main() {
              direction = normalize(position);
              gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
          `,
          fragmentShader: `
            uniform vec3 zenith;
            uniform vec3 horizon;
            uniform vec3 afterglow;
            varying vec3 direction;
            void main() {
              vec3 ray = normalize(direction);
              float altitude = max(ray.y, 0.0);
              float haze = exp(-altitude * 8.0);
              float sun = pow(max(0.0, dot(ray, normalize(vec3(-0.62, 0.05, 0.78)))), 20.0);
              vec3 color = mix(zenith, horizon, haze);
              color += afterglow * sun * (0.17 + 0.26 * haze);
              gl_FragColor = vec4(color, 1.0);
              #include <colorspace_fragment>
            }
          `
        })
      );
      sky.renderOrder = -20;
      scene.add(sky);
      return sky;
    }

    function makeRoadTexture() {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 128;
      const ctx = tile.getContext('2d');
      const image = ctx.createImageData(tile.width, tile.height);
      for (let pixel = 0; pixel < image.data.length; pixel += 4) {
        const shade = 120 + Math.floor(Math.random() * 105);
        image.data.set([shade, shade, shade, 255], pixel);
      }
      ctx.putImageData(image, 0, 0);
      const texture = new T.CanvasTexture(tile);
      texture.colorSpace = T.SRGBColorSpace;
      texture.wrapS = texture.wrapT = T.RepeatWrapping;
      texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      return texture;
    }

    function ribbon(samples, left, right, y, surface, crossTrackUV = false) {
      const vertices = [];
      const uv = [];
      const faces = [];

      for (let index = 0; index <= samples; index++) {
        const u = index / samples;
        route.getPointAt(u, point);
        route.getTangentAt(u, tangent);
        ortho.crossVectors(tangent, up);

        for (const offset of [left, right]) {
          const x = point.x + ortho.x * offset;
          const z = point.z + ortho.z * offset;
          vertices.push(x, y, z);
          if (crossTrackUV) uv.push(offset === left ? 0 : 1, u);
          else uv.push(x * 0.55, z * 0.55);
        }
        if (index < samples) {
          const a = index * 2;
          faces.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }

      const geometry = new T.BufferGeometry();
      geometry.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
      geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
      geometry.setIndex(faces);
      geometry.computeVertexNormals();
      const track = new T.Mesh(geometry, surface);
      track.receiveShadow = !surface.transparent && surface.isMeshStandardMaterial;
      scene.add(track);
    }

    function trackDetails(count, surface, instances) {
      const object = new T.Object3D();
      const batch = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), surface, count);
      for (let index = 0; index < count; index++) {
        const { u, offset, y, width, height, depth } = instances(index);
        route.getPointAt(wrap(u), point);
        route.getTangentAt(wrap(u), tangent);
        ortho.crossVectors(tangent, up);
        object.position.copy(point).addScaledVector(ortho, offset);
        object.position.y = y;
        object.rotation.y = Math.atan2(-tangent.x, -tangent.z);
        object.scale.set(width, height, depth);
        object.updateMatrix();
        batch.setMatrixAt(index, object.matrix);
      }
      batch.instanceMatrix.needsUpdate = true;
      scene.add(batch);
    }

    function buildCircuit() {
      const asphalt = material(0x454351, 0.76, 0.15);
      asphalt.map = makeRoadTexture();
      const ground = new T.Mesh(new T.PlaneGeometry(850, 850), material(0x251e29));
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = -0.08;
      scene.add(ground);

      const grid = new T.GridHelper(520, 104, 0x44313b, 0x3f2e3a);
      grid.position.set(45, -0.06, 22);
      scene.add(grid);

      ribbon(1100, -roadWidth, roadWidth, 0.004, asphalt);
      const runoff = material(0x622b3c, 0.68, 0.2);
      const hot = lightMaterial(0xff5b40);
      const soft = lightMaterial(0x8c403f);
      const edgePaint = material(0x96818a);
      const barrier = material(0x302631, 0.5, 0.2);
      const glowTile = document.createElement('canvas');
      glowTile.width = 64;
      glowTile.height = 2;
      const glowContext = glowTile.getContext('2d');
      const glowGradient = glowContext.createLinearGradient(0, 0, 64, 0);
      glowGradient.addColorStop(0, '#ffffff00');
      glowGradient.addColorStop(0.38, '#ffffff0d');
      glowGradient.addColorStop(0.5, '#ffffff91');
      glowGradient.addColorStop(0.62, '#ffffff0d');
      glowGradient.addColorStop(1, '#ffffff00');
      glowContext.fillStyle = glowGradient;
      glowContext.fillRect(0, 0, 64, 2);
      const glow = new T.MeshBasicMaterial({
        map: new T.CanvasTexture(glowTile), color: 0xee3219, blending: T.AdditiveBlending,
        depthWrite: false, transparent: true, toneMapped: false, opacity: 0.54
      });

      for (const side of [-1, 1]) {
        const strip = (a, b, y, surface, crossTrackUV = false) => {
          const edges = [a * side, b * side].sort((x, z) => x - z);
          ribbon(920, edges[0], edges[1], y, surface, crossTrackUV);
        };
        strip(7.42, 10.28, 0.006, runoff);
        strip(7.18, 7.29, 0.019, edgePaint);
        strip(8.15, 8.62, 0.016, soft);
        strip(8.36, 8.43, 0.024, hot);
        strip(10.07, 10.25, 0.035, hot);
        strip(7.27, 9.54, 0.029, glow, true);
        strip(8.95, 11.37, 0.039, glow, true);
        strip(10.07, 10.42, 0.48, barrier);
        strip(10.08, 10.13, 0.513, soft);
      }

      const curbCount = Math.round(length / 1.9);
      for (const [surface, stagger] of [[material(0x9b423b), 0], [material(0xb5a5a4), 0.5]]) {
        trackDetails(curbCount * 2, surface, (index) => ({
          u: (Math.floor(index / 2) + stagger) / curbCount,
          offset: index % 2 ? 7.67 : -7.67,
          y: 0.035,
          width: 0.56, height: 0.062, depth: length / curbCount * 0.47
        }));
      }

      const postCount = 160;
      for (const [surface, y, height, width] of [[barrier, 0.28, 0.56, 0.23], [hot, 0.54, 0.07, 0.25]]) {
        trackDetails(postCount * 2, surface, (index) => ({
          u: Math.floor(index / 2) / postCount,
          offset: index % 2 ? 10.26 : -10.26,
          y, width, height, depth: width
        }));
      }

      const gridPaint = material(0x7e6672);
      trackDetails(85, gridPaint, (index) => ({
        u: index / 85,
        offset: -4.65, y: 0.012, width: 0.06, height: 0.016, depth: 1.22
      }));
      trackDetails(24, material(0xb6a8a7), (index) => {
        const row = index % 2;
        return {
          u: -0.008 + row * 0.53 / length,
          offset: (Math.floor(index / 2) - 5.75 + row * 0.5) * 1.16,
          y: 0.018, width: 0.53, height: 0.018, depth: 0.53
        };
      });
    }

    function buildScenery() {
      const towers = [];
      let seed = 17;
      const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      const trackPoints = route.getSpacedPoints(260);

      for (let index = 0; index < 300; index++) {
        const angle = 2 * Math.PI * random();
        const radius = 71 + random() * 145;
        const x = 48 + Math.cos(angle) * radius;
        const z = 19 + Math.sin(angle) * radius;
        if (trackPoints.some((sample) => (x - sample.x) ** 2 + (z - sample.z) ** 2 < 21 ** 2)) continue;
        towers.push({
          x, z,
          y: 1.4 + 13 * random() ** 2,
          width: 1 + 4.8 * random(),
          depth: 1.6 + 5.5 * random()
        });
      }

      const block = new T.Object3D();
      const buildings = new T.InstancedMesh(new T.BoxGeometry(), material(0x483344, 0.88), towers.length);
      const caps = new T.InstancedMesh(new T.BoxGeometry(), lightMaterial(0x97505a), towers.length);

      towers.forEach(({ x, z, y, width, depth }, index) => {
        block.position.set(x, y * 0.5, z);
        block.scale.set(width, y, depth);
        block.updateMatrix();
        buildings.setMatrixAt(index, block.matrix);
        block.position.set(x, y + 0.04, z + depth * 0.42);
        block.scale.set(width * 0.88, 0.11, 0.13);
        block.updateMatrix();
        caps.setMatrixAt(index, block.matrix);
      });
      scene.add(buildings, caps);
    }

    function buildCar() {
      const car = new T.Group();
      const paint = new T.MeshPhysicalMaterial({
        color: 0xb80f21, metalness: 0.34, roughness: 0.30,
        clearcoat: 0.68, clearcoatRoughness: 0.23, envMapIntensity: 0.82
      });
      const accent = new T.MeshPhysicalMaterial({
        color: 0xd4c1ae, metalness: 0.27, roughness: 0.43,
        clearcoat: 0.35, envMapIntensity: 0.72
      });
      const carbon = material(0x242329, 0.53, 0.38);
      const cockpit = material(0x100f14, 0.83, 0.06);
      cockpit.side = T.DoubleSide;
      const rubber = material(0x202023, 0.89, 0.02);
      const sidewall = material(0x19191d, 0.79, 0.03);
      const wheelFace = material(0x232229, 0.37, 0.63);
      const alloy = material(0x928d90, 0.33, 0.72);
      const glass = new T.MeshPhysicalMaterial({
        color: 0x272234, metalness: 0.64, roughness: 0.18,
        clearcoat: 0.96, envMapIntensity: 1.05
      });
      const rainLight = new T.MeshStandardMaterial({
        color: 0x9f1425, emissive: 0xf60521, emissiveIntensity: 1.15,
        metalness: 0.15, roughness: 0.32
      });
      const accentLight = new T.MeshStandardMaterial({
        color: 0xd44730, emissive: 0xdc230d, emissiveIntensity: 0.48,
        roughness: 0.47
      });

      function texture(size, draw) {
        const tile = document.createElement('canvas');
        tile.width = tile.height = size;
        draw(tile.getContext('2d'), size);
        const map = new T.CanvasTexture(tile);
        map.colorSpace = T.SRGBColorSpace;
        map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
        return map;
      }

      const weave = texture(64, (ctx) => {
        ctx.fillStyle = '#a6a6a8';
        ctx.fillRect(0, 0, 64, 64);
        for (let x = 0; x < 8; x++) {
          for (let y = 0; y < 8; y++) {
            const diagonal = (x + y) % 4;
            ctx.fillStyle = diagonal < 2 ? '#d1cfd0' : '#74747b';
            ctx.fillRect(x * 8, y * 8, 8, 8);
            ctx.fillStyle = diagonal < 2 ? '#a3a3a9' : '#929197';
            for (let strand = 1; strand < 8; strand += 2) {
              if (diagonal < 2) ctx.fillRect(x * 8, y * 8 + strand, 8, 1);
              else ctx.fillRect(x * 8 + strand, y * 8, 1, 8);
            }
          }
        }
      });
      weave.wrapS = weave.wrapT = T.RepeatWrapping;
      weave.repeat.set(8, 20);
      carbon.map = weave;

      function mesh(geometry, surface, parent = car) {
        const part = new T.Mesh(geometry, surface);
        part.castShadow = true;
        part.receiveShadow = true;
        parent.add(part);
        return part;
      }

      function block(surface, x, y, z, width, height, depth, parent = car) {
        const part = mesh(new T.BoxGeometry(width, height, depth), surface, parent);
        part.position.set(x, y, z);
        return part;
      }

      function beam(surface, a, b, radius, flatten = 1) {
        const start = new T.Vector3(...a);
        const offset = new T.Vector3(...b).sub(start);
        const length = offset.length();
        const part = mesh(new T.CylinderGeometry(radius * 0.9, radius, length, 10), surface);
        part.position.copy(start).addScaledVector(offset, 0.5);
        part.quaternion.setFromUnitVectors(up, offset.normalize());
        part.scale.z = flatten;
        return part;
      }

      function tube(surface, knots, radius) {
        const curve = new T.CatmullRomCurve3(knots.map((knot) => new T.Vector3(...knot)));
        return mesh(new T.TubeGeometry(curve, 28, radius, 8, false), surface);
      }

      function shell(rows, surfaces, materialIndex, capFirst = true, capLast = true) {
        const stride = rows[0].length;
        const vertices = rows.flat(2);
        const uvs = rows.flatMap((row, index) => row.flatMap((_, side) => [
          side / stride, index / (rows.length - 1)
        ]));
        const groups = surfaces.map(() => []);

        for (let index = 0; index < rows.length - 1; index++) {
          const first = index * stride;
          for (let side = 0; side < stride; side++) {
            const a = first + side;
            const b = first + (side + 1) % stride;
            groups[materialIndex?.(index, side) ?? 0].push(a, b, a + stride, b, b + stride, a + stride);
          }
        }
        const last = (rows.length - 1) * stride;
        for (let side = 1; side < stride - 1; side++) {
          if (capFirst) groups[0].push(0, side + 1, side);
          if (capLast) groups[0].push(last, last + side, last + side + 1);
        }

        const shape = new T.BufferGeometry();
        shape.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
        shape.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
        shape.setIndex(groups.flat());
        let start = 0;
        groups.forEach((faces, index) => {
          if (faces.length) shape.addGroup(start, faces.length, index);
          start += faces.length;
        });
        shape.computeVertexNormals();
        return mesh(shape, surfaces.length === 1 ? surfaces[0] : surfaces);
      }

      const ring = 32;
      const shapePower = (value, power) => Math.sign(value) * Math.abs(value) ** power;

      function body(sections, surfaces, materialIndex, capFirst = true) {
        const rows = sections.map(([z, x, y, width, height, power = 0.81]) =>
          Array.from({ length: ring }, (_, index) => {
            const angle = index / ring * Math.PI * 2;
            return [
              x + width * shapePower(Math.cos(angle), power),
              y + height * shapePower(Math.sin(angle), power),
              z
            ];
          })
        );
        return shell(rows, surfaces, materialIndex, capFirst);
      }

      function airfoil(surface, sections) {
        const chordSteps = 12;
        const rows = sections.map(([x, y, leading, chord, rake, thickness]) =>
          Array.from({ length: chordSteps * 2 }, (_, index) => {
            const t = (1 - Math.cos(index / chordSteps * Math.PI)) * 0.5;
            const top = index < chordSteps ? 1 : -1;
            const profile = top * thickness * Math.sqrt(t) * (1 - t);
            return [x, y + t * rake + 0.025 * Math.sin(t * Math.PI) + profile, leading + chord * t];
          })
        );
        return shell(rows, [surface]);
      }

      function plate(surface, side, x, outline, thickness = 0.022) {
        const shape = new T.Shape();
        outline.forEach(([z, y], index) => {
          if (index === 0) shape.moveTo(-z, y);
          else shape.lineTo(-z, y);
        });
        shape.closePath();
        const part = mesh(new T.ExtrudeGeometry(shape, {
          depth: thickness, steps: 1, bevelEnabled: true, bevelSegments: 1,
          bevelSize: 0.003, bevelThickness: 0.003
        }), surface);
        part.rotation.y = Math.PI / 2;
        part.position.x = side * x - thickness * 0.5;
        return part;
      }

      // Stepped floor and monocoque, with the cockpit open between the upper sections.
      body([
        [-1.94, 0, 0.102, 0.15, 0.034], [-1.30, 0, 0.115, 0.31, 0.048],
        [-0.82, 0, 0.102, 0.685, 0.044], [0.06, 0, 0.103, 0.715, 0.045],
        [1.12, 0, 0.107, 0.675, 0.041], [1.94, 0, 0.127, 0.469, 0.057],
        [2.37, 0, 0.165, 0.375, 0.066]
      ], [carbon]);

      body([
        [-2.62, 0, 0.233, 0.075, 0.039, 0.70], [-2.48, 0, 0.259, 0.093, 0.071],
        [-2.14, 0, 0.293, 0.112, 0.081], [-1.73, 0, 0.331, 0.128, 0.102],
        [-1.30, 0, 0.365, 0.167, 0.127], [-0.97, 0, 0.389, 0.218, 0.145],
        [-0.74, 0, 0.406, 0.256, 0.153, 0.70], [-0.62, 0, 0.366, 0.246, 0.106]
      ], [paint, accent, carbon], (row, side) => {
        if (row < 5 && side >= 7 && side <= 8) return 1;
        return side >= 20 && side < 29 ? 2 : 0;
      });

      body([
        [-0.97, 0, 0.224, 0.183, 0.073], [-0.59, 0, 0.258, 0.339, 0.102],
        [0.28, 0, 0.284, 0.391, 0.136], [0.94, 0, 0.316, 0.368, 0.146],
        [1.73, 0, 0.289, 0.281, 0.117], [2.30, 0, 0.274, 0.173, 0.097]
      ], [carbon]);

      body([
        [0.19, 0, 0.497, 0.231, 0.106], [0.38, 0, 0.58, 0.228, 0.21],
        [0.56, 0, 0.651, 0.191, 0.312], [0.73, 0, 0.632, 0.178, 0.306],
        [1.03, 0, 0.552, 0.177, 0.267], [1.37, 0, 0.454, 0.190, 0.219],
        [1.80, 0, 0.391, 0.175, 0.171], [2.29, 0, 0.325, 0.119, 0.105]
      ], [paint, carbon], (_, side) => (side >= 19 && side <= 28 ? 1 : 0));

      // Recessed intake mouths and descending sidepods.
      for (const side of [-1, 1]) {
        body([
          [-0.51, side * 0.478, 0.378, 0.200, 0.086, 0.56],
          [-0.34, side * 0.456, 0.364, 0.239, 0.153, 0.61],
          [0.02, side * 0.448, 0.346, 0.253, 0.167, 0.64],
          [0.41, side * 0.421, 0.315, 0.242, 0.139, 0.74],
          [0.85, side * 0.378, 0.270, 0.216, 0.119],
          [1.27, side * 0.330, 0.218, 0.179, 0.080],
          [1.60, side * 0.276, 0.207, 0.118, 0.057]
        ], [paint, accent, carbon], (row, index) => {
          if (row > 0 && row < 5 && (side > 0 ? index === 3 : index === 12)) return 1;
          return index > 17 && index < 30 ? 2 : 0;
        }, false);
        body([
          [-0.516, side * 0.478, 0.378, 0.195, 0.081, 0.58],
          [-0.47, side * 0.475, 0.377, 0.168, 0.059, 0.63],
          [-0.44, side * 0.470, 0.377, 0.157, 0.053]
        ], [cockpit], undefined, false);
        body([
          [-0.75, side * 0.193, 0.446, 0.072, 0.085],
          [-0.55, side * 0.211, 0.483, 0.080, 0.093],
          [-0.14, side * 0.225, 0.502, 0.081, 0.099],
          [0.28, side * 0.211, 0.489, 0.087, 0.107],
          [0.52, side * 0.183, 0.458, 0.088, 0.112]
        ], [paint]);

        plate(carbon, side, 0.64, [[-0.87, 0.11], [-0.64, 0.31], [-0.55, 0.275], [-0.35, 0.14]], 0.013);
        plate(carbon, side, 0.68, [[-0.67, 0.103], [-0.42, 0.226], [-0.33, 0.189], [-0.15, 0.113]], 0.014);
        tube(carbon, [[side * 0.62, 0.145, -0.83], [side * 0.714, 0.132, -0.25],
          [side * 0.713, 0.132, 0.48], [side * 0.658, 0.136, 1.26]], 0.015);
        beam(accentLight, [side * 0.692, 0.147, 0.13], [side * 0.664, 0.147, 0.90], 0.008);

        beam(carbon, [side * 0.236, 0.523, -0.66], [side * 0.457, 0.574, -0.63], 0.012, 0.55);
        block(paint, side * 0.456, 0.576, -0.644, 0.128, 0.039, 0.053).rotation.y = side * 0.14;
        block(alloy, side * 0.455, 0.577, -0.615, 0.100, 0.024, 0.004);
      }

      // Layered front wing elements with swept endplates and two cambered rear planes.
      airfoil(carbon, [
        [-0.944, 0.104, -2.55, 0.460, 0.054, 0.044], [-0.73, 0.090, -2.64, 0.545, 0.047, 0.057],
        [-0.38, 0.088, -2.68, 0.552, 0.028, 0.061], [0, 0.102, -2.695, 0.555, 0.008, 0.055],
        [0.38, 0.088, -2.68, 0.552, 0.028, 0.061], [0.73, 0.090, -2.64, 0.545, 0.047, 0.057],
        [0.944, 0.104, -2.55, 0.460, 0.054, 0.044]
      ]);
      for (const side of [-1, 1]) {
        for (const [surface, height, setback, chord] of [
          [paint, 0.142, 0, 0.29], [carbon, 0.176, 0.12, 0.20], [paint, 0.204, 0.23, 0.13]
        ]) {
          const sections = [
            [side * 0.157, height - 0.032, -2.605 + setback, chord * 0.83, 0.033, 0.027],
            [side * 0.35, height - 0.008, -2.598 + setback, chord, 0.044, 0.034],
            [side * 0.70, height, -2.562 + setback, chord, 0.051, 0.036],
            [side * 0.941, height + 0.008, -2.505 + setback, chord * 0.88, 0.049, 0.030]
          ];
          if (side < 0) sections.reverse();
          airfoil(surface, sections);
        }
        plate(carbon, side, 0.942, [
          [-2.58, 0.099], [-2.51, 0.193], [-2.38, 0.266], [-2.13, 0.288],
          [-2.035, 0.159], [-2.11, 0.098]
        ]);
        beam(paint, [side * 0.948, 0.221, -2.46], [side * 0.948, 0.272, -2.17], 0.010, 0.5);
        beam(carbon, [side * 0.106, 0.265, -2.40], [side * 0.145, 0.13, -2.45], 0.021, 0.54);

        plate(carbon, side, 0.509, [
          [2.006, 0.548], [1.972, 0.812], [2.036, 0.988], [2.423, 1.011],
          [2.500, 0.891], [2.445, 0.701], [2.333, 0.585]
        ], 0.024);
        beam(paint, [side * 0.513, 0.973, 2.079], [side * 0.513, 0.999, 2.417], 0.011, 0.58);
        beam(carbon, [side * 0.105, 0.349, 2.20], [side * 0.146, 0.758, 2.32], 0.032, 0.61);
        for (let vane = 0; vane < 3; vane++) {
          plate(carbon, side, 0.112 + vane * 0.077, [
            [2.12, 0.114], [2.48, 0.126], [2.59, 0.279], [2.19, 0.178]
          ], 0.011);
        }
      }
      airfoil(carbon, [
        [-0.518, 0.757, 2.001, 0.401, 0.05, 0.049], [-0.38, 0.751, 1.972, 0.412, 0.064, 0.048],
        [0, 0.733, 1.949, 0.419, 0.074, 0.052], [0.38, 0.751, 1.972, 0.412, 0.064, 0.048],
        [0.518, 0.757, 2.001, 0.401, 0.05, 0.049]
      ]);
      airfoil(paint, [
        [-0.515, 0.850, 2.15, 0.287, 0.107, 0.035], [-0.382, 0.837, 2.128, 0.311, 0.117, 0.044],
        [0, 0.823, 2.108, 0.332, 0.122, 0.045], [0.382, 0.837, 2.128, 0.311, 0.117, 0.044],
        [0.515, 0.850, 2.15, 0.287, 0.107, 0.035]
      ]);
      block(carbon, 0, 0.308, 2.475, 0.147, 0.107, 0.083);
      block(rainLight, 0, 0.311, 2.522, 0.096, 0.043, 0.006);
      const exhaust = mesh(new T.TorusGeometry(0.052, 0.007, 8, 32), alloy);
      exhaust.position.set(0, 0.403, 2.353);
      const outlet = mesh(new T.CircleGeometry(0.049, 32), cockpit);
      outlet.position.copy(exhaust.position);

      const intake = mesh(new T.SphereGeometry(0.081, 28, 14), cockpit);
      intake.position.set(0, 0.836, 0.483);
      intake.scale.set(1.28, 0.68, 0.6);
      tube(carbon, [
        [-0.208, 0.613, 0.302], [-0.238, 0.749, 0.067], [-0.234, 0.775, -0.244],
        [-0.159, 0.787, -0.441], [0, 0.782, -0.507], [0.159, 0.787, -0.441],
        [0.234, 0.775, -0.244], [0.238, 0.749, 0.067], [0.208, 0.613, 0.302]
      ], 0.026);
      beam(carbon, [0, 0.529, -0.683], [0, 0.779, -0.511], 0.026, 0.65);
      const helmet = mesh(new T.SphereGeometry(0.12, 36, 24), accent);
      helmet.position.set(0, 0.665, -0.023);
      helmet.scale.set(0.96, 0.96, 1.05);
      const visor = mesh(new T.SphereGeometry(0.123, 30, 14, Math.PI * 1.17, Math.PI * 0.66, 1.05, 0.57), glass);
      visor.position.copy(helmet.position);
      visor.scale.copy(helmet.scale);
      block(cockpit, 0, 0.50, -0.38, 0.174, 0.099, 0.049).rotation.x = -0.22;

      const tireMark = new T.MeshStandardMaterial({
        map: texture(256, (ctx, size) => {
          const center = size / 2;
          ctx.strokeStyle = '#c38257';
          ctx.lineWidth = 2.2;
          for (const phase of [0.11, Math.PI + 0.11]) {
            ctx.beginPath();
            ctx.arc(center, center, 107, phase, phase + 1.6);
            ctx.stroke();
          }
          ctx.translate(center, center);
          ctx.font = '700 16px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillStyle = '#b6a69a';
          [...'SLICK'].forEach((letter, index) => {
            ctx.save();
            ctx.rotate((index - 2) * 0.145 - 0.06);
            ctx.fillText(letter, 0, -91);
            ctx.restore();
          });
        }),
        transparent: true, depthWrite: false, roughness: 0.86, metalness: 0
      });

      function wheelDisk(geometry, surface, x, parent) {
        const part = mesh(geometry, surface, parent);
        part.rotation.z = -Math.PI / 2;
        part.position.x = x;
        return part;
      }

      const wheels = [];
      for (const side of [-1, 1]) {
        for (const front of [true, false]) {
          const z = front ? -1.64 : 1.76;
          const x = side * (front ? 0.819 : 0.781);
          const radius = front ? 0.349 : 0.358;
          const width = front ? 0.256 : 0.336;
          const steering = new T.Group();
          const wheel = new T.Group();
          steering.position.set(x, radius, z);
          steering.add(wheel);
          car.add(steering);
          wheels.push({ front, steering, wheel, radius });

          const profile = [
            [0.63, -0.459], [0.73, -0.486], [0.88, -0.479], [0.94, -0.457],
            [0.973, -0.411], [0.993, -0.328], [1, -0.227], [1, 0.227],
            [0.993, 0.328], [0.973, 0.411], [0.94, 0.457], [0.88, 0.479],
            [0.73, 0.486], [0.63, 0.459]
          ].map(([r, axial]) => new T.Vector2(r * radius, axial * width));
          const casing = new T.LatheGeometry(profile, 56);
          casing.rotateZ(-Math.PI / 2);
          casing.clearGroups();
          const shellIndices = casing.index.array;
          const rubberIndices = [];
          const sidewallIndices = [];
          const segmentsPerStep = (profile.length - 1) * 6;
          for (let start = 0; start < shellIndices.length; start += 6) {
            const shoulder = ((start % segmentsPerStep) / 6);
            const indices = shoulder < 4 || shoulder > 8 ? sidewallIndices : rubberIndices;
            indices.push(...shellIndices.slice(start, start + 6));
          }
          casing.setIndex([...rubberIndices, ...sidewallIndices]);
          casing.addGroup(0, rubberIndices.length, 0);
          casing.addGroup(rubberIndices.length, sidewallIndices.length, 1);
          mesh(casing, [rubber, sidewall], wheel);

          const outside = side * width * 0.476;
          wheelDisk(new T.CylinderGeometry(radius * 0.666, radius * 0.681, width * 0.94, 44),
            wheelFace, 0, wheel);
          wheelDisk(new T.CylinderGeometry(radius * 0.641, radius * 0.641, 0.016, 44), wheelFace, outside, wheel);
          const bead = mesh(new T.TorusGeometry(radius * 0.657, 0.005, 6, 44), alloy, wheel);
          bead.rotation.y = Math.PI / 2;
          bead.position.x = outside + side * 0.005;
          wheelDisk(new T.CylinderGeometry(0.056, 0.064, 0.027, 16), carbon, outside + side * 0.012, wheel);
          wheelDisk(new T.CylinderGeometry(0.036, 0.039, 0.019, 8), alloy, outside + side * 0.027, wheel);

          for (let spoke = 0; spoke < 6; spoke++) {
            const disc = new T.Group();
            disc.rotation.x = spoke * Math.PI / 3;
            const channel = block(carbon, outside + side * 0.01, radius * 0.425, 0.018,
              0.012, radius * 0.219, 0.024, disc);
            channel.rotation.x = -0.32;
            wheel.add(disc);
          }
          const lettering = new T.Mesh(new T.PlaneGeometry(radius * 2.02, radius * 2.02), tireMark);
          lettering.rotation.y = side * Math.PI / 2;
          lettering.position.x = side * width * 0.495;
          wheel.add(lettering);

          const upright = [x - side * width * 0.44, radius, z];
          for (const [height, inset] of [[0.078, 0.001], [-0.080, 0.02]]) {
            const joint = [upright[0] + side * inset, radius + height, z];
            const mount = side * (front ? 0.151 : 0.234);
            beam(carbon, [mount, radius + height + 0.056, z - 0.32], joint, 0.022, 0.57);
            beam(carbon, [mount, radius + height + 0.037, z + 0.34], joint, 0.018, 0.57);
          }
          beam(alloy, [side * (front ? 0.146 : 0.21), radius + 0.19, z + 0.11],
            [upright[0], radius - 0.057, z - 0.01], 0.011, 0.67);
        }
      }

      const contactShadow = texture(64, (ctx, size) => {
        const center = size / 2;
        const fade = ctx.createRadialGradient(center, center, 1, center, center, center - 1);
        fade.addColorStop(0, '#070509d9');
        fade.addColorStop(0.45, '#070509a9');
        fade.addColorStop(1, '#07050900');
        ctx.fillStyle = fade;
        ctx.fillRect(0, 0, size, size);
      });
      const shadowMaterial = new T.MeshBasicMaterial({
        map: contactShadow, transparent: true, depthWrite: false, polygonOffset: true,
        polygonOffsetFactor: -1, polygonOffsetUnits: -1
      });
      const shadows = new T.Group();
      function shadow(width, depth, x, z) {
        const groundShadow = new T.Mesh(new T.PlaneGeometry(width, depth), shadowMaterial);
        groundShadow.rotation.x = -Math.PI / 2;
        groundShadow.position.set(x, 0.012, z);
        shadows.add(groundShadow);
      }
      shadow(2.3, 6.5, 0, -0.04);
      for (const { steering } of wheels) shadow(0.78, 1.04, steering.position.x, steering.position.z);

      scene.add(car, shadows);
      return { car, wheels, shadows };
    }

    setEnvironment();
    const sky = buildSky();
    buildCircuit();
    buildScenery();
    const { car, wheels, shadows } = buildCar();

    function resize() {
      viewportWidth = canvas.clientWidth;
      viewportHeight = canvas.clientHeight;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, compact.matches ? 1.5 : 1.7));
      renderer.getSize(cameraSize);
      if (cameraSize.x !== viewportWidth || cameraSize.y !== viewportHeight) {
        renderer.setSize(viewportWidth, viewportHeight, false);
      }
      offsetX = undefined;
    }

    function draw(distance, delta, framing, velocity) {
      const u = wrap(distance / length);
      route.getPointAt(u, point);
      route.getTangentAt(u, tangent);
      route.getTangentAt(wrap(u + 3.5 / length), ahead);
      route.getTangentAt(wrap(u - 3.5 / length), behind);
      ortho.crossVectors(tangent, up);

      const grip = ahead.dot(ortho) - behind.dot(ortho);
      const lean = clamp(grip * 0.20, -0.026, 0.026) * Math.min(1, velocity / 150);
      const heading = Math.atan2(-tangent.x, -tangent.z);
      car.position.copy(point);
      car.rotation.set(0, heading, lean, 'YXZ');
      shadows.position.copy(point);
      shadows.rotation.y = heading;
      key.position.copy(point).add(keyOffset);
      key.target.position.copy(point);
      for (const { wheel, radius, steering, front } of wheels) {
        wheel.rotation.x = (wheel.rotation.x - delta / radius) % (2 * Math.PI);
        if (front) steering.rotation.y = clamp(-grip * 2.9, -0.36, 0.36);
      }

      const mobile = compact.matches;
      const orbit = Math.sin(distance / length * Math.PI * 2);
      const aspect = viewportWidth / Math.max(1, viewportHeight);
      const distanceScale = mobile
        ? Math.max(1.36, 0.738 / Math.max(0.22, aspect))
        : Math.max(1.05, 1.74 / aspect);
      position.copy(point).addScaledVector(ortho, (6.45 + 0.68 * orbit) * distanceScale);
      position.addScaledVector(tangent, (4.65 - 0.90 * orbit) * distanceScale);
      position.y = (2.74 + 0.42 * orbit) * distanceScale;
      target.copy(point);
      target.y = 0.40;
      camera.position.copy(position);
      camera.lookAt(target);
      sky.position.copy(camera.position);

      const x = Math.round(viewportWidth * (mobile ? 0.028 : -framing));
      if (x !== offsetX) {
        offsetX = x;
        camera.fov = mobile ? 51 : 43;
        const y = Math.round(-viewportHeight * (mobile ? 0.19 : 0.015));
        camera.setViewOffset(viewportWidth, viewportHeight, x, y, viewportWidth, viewportHeight);
      }
      renderer.render(scene, camera);
    }

    return { length, resize, draw };
  }

  measureStages();
  if (window.THREE) race = createRace(window.THREE);

  if (race) {
    const progress = clamp(window.scrollY / scrollLimit(), 0, 1);
    distance = progress * race.length;
    lateral = getFraming(window.scrollY);
    race.resize();
    race.draw(distance, 0, lateral, 0);
    document.documentElement.classList.add('has-race');
    motionButton.hidden = false;
    speedDisplay.hidden = false;
    motionButton.addEventListener('click', () => setPaused(!paused));
    motionPreference.addEventListener('change', (event) => setPaused(event.matches));

    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      contextLost = true;
      document.documentElement.classList.remove('has-race');
      motionButton.hidden = true;
      speedDisplay.hidden = true;
      scheduleFrame();
    });
    canvas.addEventListener('webglcontextrestored', () => {
      contextLost = false;
      race.resize();
      race.draw(distance, 0, lateral, 0);
      document.documentElement.classList.add('has-race');
      motionButton.hidden = false;
      speedDisplay.hidden = false;
      scheduleFrame();
    });
  }

  if (window.gsap && window.ScrollTrigger) {
    window.gsap.registerPlugin(window.ScrollTrigger);
    scrollTrigger = window.ScrollTrigger.create({
      start: 0,
      end: scrollLimit,
      onUpdate: scheduleFrame,
      onRefresh() {
        measureStages();
        scheduleFrame();
      }
    });
  }

  window.addEventListener('scroll', scheduleFrame, { passive: true });
  window.addEventListener('resize', () => {
    measureStages();
    if (race && !contextLost) {
      race.resize();
      race.draw(distance, 0, lateral, 0);
    }
    scheduleFrame();
  }, { passive: true });
  new ResizeObserver(() => {
    measureStages();
    scrollTrigger?.refresh();
    scheduleFrame();
  }).observe(document.querySelector('main'));
  setPaused(paused);
})();
