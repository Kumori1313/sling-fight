import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { anchors, BLOCK, buildings, LIMIT, TRAINING_SEATS, TRAINING_WALL, trainingSpawns } from './city.ts';
import { aimPivot, zipTarget } from './traversal.ts';
import { heading, type Fighter, type Frame } from './types.ts';
import { ATTACKS } from './combat.ts';
import { arrowBounds, edgeArrow, opponentProjection, spaceEdgeArrows, type EdgeArrow } from './camera.ts';

const palette = ['#ddf976', '#54e6e6', '#ff8972', '#bf9aff', '#65adff', '#f2bc66', '#f29dcb'];
const asset = (name: string) => import.meta.env.BASE_URL + 'models/' + name + '.glb';
const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const box = new T.BoxGeometry(1, 1, 1);
const lineMaterial = new T.LineBasicMaterial({ color: 0xe2ffba, transparent: true, opacity: 0.9 });

function windowTexture(style: number) {
  const canvas = document.createElement('canvas');
  canvas.width = 96; canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = ['#263d4e', '#253447', '#3c4052', '#262e3d'][style];
  ctx.fillRect(0, 0, 96, 128);
  ctx.fillStyle = '#162636';
  for (let y = 0; y < 8; y++) {
    ctx.fillRect(0, y * 16, 96, 4);
    for (let x = 0; x < 8; x++) {
      const value = (x * 47 + y * 59 + style * 23) % 97;
      ctx.fillStyle = value < 13 ? '#cba875' : value < 25 ? '#638792' : '#344f62';
      ctx.fillRect(2 + x * 12, y * 16 + 5, style === 2 ? 8 : 9, 8);
      ctx.fillStyle = '#18283a';
      ctx.fillRect(0, y * 16, 2, 16);
    }
  }
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function instances(scene: T.Scene, material: T.Material, data: number[][]) {
  const mesh = new T.InstancedMesh(box, material, data.length);
  const dummy = new T.Object3D();
  data.forEach(([x, y, z, w, h, d], i) => {
    dummy.position.set(x, y, z);
    dummy.scale.set(w, h, d);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  });
  scene.add(mesh);
}

const ring = new T.RingGeometry(0.87, 1, 24);
const webBand = new T.TorusGeometry(0.5, 0.038, 5, 18);
const webMaterial = new T.MeshBasicMaterial({ color: 0xd8f5fe, toneMapped: false });
const webBolt = new T.CapsuleGeometry(0.065, 0.92, 3, 7);
const comboPoses = [
  { left: -0.65, right: -1.85, leg: 0.16, twist: -0.48, tilt: -0.04 },
  { left: -1.95, right: -0.60, leg: 0.23, twist: 0.58, tilt: 0.21 },
  { left: -0.42, right: -0.64, leg: -1.72, twist: -0.8, tilt: -0.48 },
  { left: -1.68, right: -1.11, leg: 0.46, twist: 0.78, tilt: 0.48 },
  { left: -2.36, right: -2.15, leg: -0.56, twist: -0.19, tilt: 0.76 },
];
type Avatar = { root: T.Group; art: T.Group; spin: T.Group; wrap: T.Group; strand: T.Line; parts: Map<string, T.Object3D>; marker: T.Mesh;
  impact: T.Mesh<T.RingGeometry, T.MeshBasicMaterial> };

export class ArenaView {
  private readonly renderer: T.WebGLRenderer;
  private readonly scene = new T.Scene();
  private readonly camera = new T.PerspectiveCamera(62, 1, 0.23, 1060);
  private readonly avatarAssets = new GLTFLoader();
  private fighterModel?: T.Group;
  private readonly avatars = new Map<number, Avatar>();
  private readonly target = new T.Mesh(new T.OctahedronGeometry(0.44), new T.MeshBasicMaterial({ color: 0xdbfc79 }));
  private readonly lockMarker = new T.Mesh(new T.RingGeometry(1.15, 1.25, 4),
    new T.MeshBasicMaterial({ color: 0xe5ff86, depthWrite: false, toneMapped: false }));
  private readonly obstacles = buildings.map(b => new T.Box3(
    V(b.x - b.w / 2 - 0.22, -0.22, b.z - b.d / 2 - 0.22), V(b.x + b.w / 2 + 0.22, b.h + 0.22, b.z + b.d / 2 + 0.22),
  ));
  private readonly trainingArea = new T.Group();
  private readonly trainingWallBounds = new T.Box3().setFromCenterAndSize(
    V(TRAINING_WALL.x, TRAINING_WALL.h / 2, TRAINING_WALL.z), V(TRAINING_WALL.w + 0.44, TRAINING_WALL.h + 0.44, TRAINING_WALL.d + 0.44),
  );
  private readonly ray = new T.Ray();
  private readonly rayHit = V();
  private cameraDistance = 6.1;
  private readonly pivot = V();
  private readonly focus = V();
  private readonly opponentPoint = V();
  private readonly opponentView = V();
  private readonly lineOfSight = V();
  private readonly shots: T.Mesh<T.CapsuleGeometry, T.MeshBasicMaterial>[] = [];
  private readonly boltDirection = V();
  private readonly up = V(0, 1, 0);
  private readonly opponentArrows = new Map<number, HTMLElement>();
  private mode: 'menu' | 'game' = 'menu';

  constructor(readonly canvas: HTMLCanvasElement, private readonly indicators: HTMLElement) {
    this.renderer = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(1.6, devicePixelRatio));
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.19;
    const sky = new T.Mesh(new T.SphereGeometry(850, 32, 16), new T.ShaderMaterial({
      side: T.BackSide, depthWrite: false,
      uniforms: {},
      vertexShader: 'varying vec3 p; void main() { p = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
      fragmentShader: `
        varying vec3 p;
        void main() {
          vec3 d=normalize(p);
          vec3 light=normalize(vec3(.68,.14,-.72));
          float s=max(0.,dot(d,light));
          float h=smoothstep(-.17,.75,d.y);
          vec3 c=mix(vec3(.37,.41,.47),vec3(.045,.10,.18),h);
          c=mix(c,vec3(.82,.45,.28),pow(s,9.)*.53);
          c+=vec3(1.,.76,.45)*smoothstep(.9991,.9994,s);
          gl_FragColor=vec4(c,1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.scene.add(sky);
    this.scene.fog = new T.FogExp2(0x708092, 0.00345);
    this.scene.add(new T.HemisphereLight(0xc9defb, 0x303949, 2.0));
    const sun = new T.DirectionalLight(0xffcf9f, 2.5);
    sun.position.set(140, 84, -160);
    this.scene.add(sun);

    const ground = new T.Mesh(new T.PlaneGeometry(1800, 1800), new T.MeshStandardMaterial({ color: 0x263341, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    this.scene.add(ground);
    const streets = [];
    const marks = [];
    for (let i = -3; i < 3; i++) {
      const at = i * BLOCK + BLOCK / 2;
      streets.push([at, 0.01, 0, 17, 0.02, 570], [0, 0.015, at, 570, 0.02, 17]);
      for (let k = -252; k <= 252; k += 9) {
        marks.push([at, 0.04, k, 0.25, 0.018, 3.5], [k, 0.04, at, 3.5, 0.018, 0.25]);
      }
    }
    instances(this.scene, new T.MeshStandardMaterial({ color: 0x172331 }), streets);
    instances(this.scene, new T.MeshStandardMaterial({ color: 0x8b8c73 }), marks);
    const roofs = new T.MeshStandardMaterial({ color: 0x536474, roughness: 0.82 });
    const walls = Array.from({ length: 4 }, (_, n) => new T.MeshStandardMaterial({ map: windowTexture(n), roughness: 0.8 }));
    const parapets = [];
    const bases = [];
    for (const b of buildings) {
      const material = walls[b.style];
      const mesh = new T.Mesh(box, [material, material, roofs, roofs, material, material]);
      mesh.position.set(b.x, (b.h - 0.5) / 2, b.z);
      mesh.scale.set(b.w, b.h - 0.5, b.d);
      this.scene.add(mesh);
      bases.push([b.x, 0.045, b.z, b.w + 11, 0.08, b.d + 11]);
      // The roof cap sits within the authoritative building collider.
      parapets.push([b.x, b.h - 0.27, b.z, b.w, 0.54, b.d]);
    }
    instances(this.scene, new T.MeshStandardMaterial({ color: 0x435361 }), bases);
    instances(this.scene, new T.MeshStandardMaterial({ color: 0x8395a2, roughness: 0.8 }), parapets);

    const skyline = Array.from({ length: 72 }, (_, index) => {
      const angle = index * Math.PI / 36;
      const distance = 495 + (index * 67 % 130);
      const height = 25 + (index * 43 % 90);
      return [Math.cos(angle) * distance, height / 2, Math.sin(angle) * distance,
        28 + index * 11 % 23, height, 24 + index * 17 % 26];
    });
    instances(this.scene, new T.MeshStandardMaterial({ color: 0x425366 }), skyline);

    const plaza = new T.Mesh(new T.RingGeometry(13.8, 14.4, 64),
      new T.MeshBasicMaterial({ color: 0xd8fb80, side: T.DoubleSide }));
    plaza.rotation.x = -Math.PI / 2; plaza.position.y = 0.035;
    this.scene.add(plaza);
    this.createTrainingArea();
    const boundary = new T.Mesh(new T.RingGeometry(LIMIT, LIMIT + 0.4, 4, 1, Math.PI / 4),
      new T.MeshBasicMaterial({ color: 0x8291a2, side: T.DoubleSide }));
    boundary.rotation.x = -Math.PI / 2; boundary.position.y = 0.04;
    boundary.scale.setScalar(Math.sqrt(2));
    this.scene.add(boundary);
    this.scene.add(this.target, this.lockMarker);
    this.target.visible = false;
    void this.avatarAssets.loadAsync(asset('runner')).then(({ scene }) => {
      this.fighterModel = scene;
      for (const [seat, avatar] of this.avatars) this.replaceArt(avatar, seat);
    }).catch(error => console.warn('Runner model unavailable', error));
    void this.avatarAssets.loadAsync(asset('relay-beacon')).then(({ scene }) => {
      buildings.filter(b => b.id % 3 === 0).forEach(b => {
        const beacon = scene.clone();
        beacon.position.set(b.x + b.w * 0.26, b.h, b.z - b.d * 0.23);
        beacon.rotation.y = b.id * Math.PI / 2;
        this.scene.add(beacon);
      });
    }).catch(error => console.warn('Beacon model unavailable', error));
  }

  private createTrainingArea() {
    const { x, z, w, h, d } = TRAINING_WALL;
    const wall = new T.Mesh(box, new T.MeshStandardMaterial({ color: 0x324550, roughness: 0.85 }));
    wall.position.set(x, h / 2, z);
    wall.scale.set(w, h, d);
    this.trainingArea.add(wall);
    const stripe = new T.MeshBasicMaterial({ color: 0xffb35c });
    for (const y of [0.35, h - 0.38]) {
      const bar = new T.Mesh(box, stripe);
      bar.position.set(x, y, z);
      bar.scale.set(w + 0.01, 0.16, d + 0.01);
      this.trainingArea.add(bar);
    }
    for (const seat of [TRAINING_SEATS.dummy, TRAINING_SEATS.bot]) {
      const p = trainingSpawns[seat - 1];
      const marker = new T.Mesh(new T.RingGeometry(1.25, 1.42, 32),
        new T.MeshBasicMaterial({ color: palette[seat - 1], side: T.DoubleSide }));
      marker.position.set(p.x, 0.06, p.z);
      marker.rotation.x = -Math.PI / 2;
      this.trainingArea.add(marker);
    }
    this.trainingArea.visible = false;
    this.scene.add(this.trainingArea);
  }

  private replaceArt(avatar: Avatar, seat: number) {
    if (!this.fighterModel) return;
    for (const child of [...avatar.art.children]) avatar.art.remove(child);
    const model = this.fighterModel.clone();
    avatar.parts.clear();
    model.traverse(object => {
      avatar.parts.set(object.name, object);
      if (object instanceof T.Mesh && !Array.isArray(object.material) && object.material.name === 'Suit accent') {
        const material = object.material.clone() as T.MeshStandardMaterial;
        material.color.set(palette[seat - 1]);
        material.emissive.copy(material.color);
        material.emissiveIntensity = 0.17;
        object.material = material;
      }
    });
    avatar.art.add(model);
  }

  private avatar(seat: number) {
    const existing = this.avatars.get(seat);
    if (existing) return existing;
    const root = new T.Group();
    const art = new T.Group();
    const basic = new T.Mesh(new T.CapsuleGeometry(0.34, 1.13), new T.MeshStandardMaterial({ color: palette[seat - 1] }));
    art.add(basic);
    const spin = new T.Group();
    spin.add(art);
    const wrap = new T.Group();
    for (const [y, tilt] of [[-0.48, 0.25], [-0.19, -0.34], [0.09, 0.39], [0.35, -0.33], [0.58, 0.15]]) {
      const band = new T.Mesh(webBand, webMaterial);
      band.position.y = y;
      band.rotation.set(Math.PI / 2, tilt, 0);
      wrap.add(band);
    }
    root.add(spin, wrap);
    const strand = new T.Line(new T.BufferGeometry().setAttribute('position', new T.BufferAttribute(new Float32Array(30), 3)), lineMaterial);
    strand.frustumCulled = false;
    const marker = new T.Mesh(new T.ConeGeometry(0.16, 0.24, 4), new T.MeshBasicMaterial({ color: palette[seat - 1] }));
    marker.rotation.z = Math.PI;
    marker.position.y = 1.54;
    root.add(marker);
    const impact = new T.Mesh(ring, new T.MeshBasicMaterial({ color: 0xffb37b, transparent: true, depthWrite: false }));
    const avatar = { root, art, spin, wrap, strand, marker, impact, parts: new Map<string, T.Object3D>() };
    this.scene.add(root, strand, impact);
    this.avatars.set(seat, avatar);
    this.replaceArt(avatar, seat);
    return avatar;
  }

  private animateFighter(state: Fighter, frame: Frame, local: Fighter, time: number, dt: number, tick: number, self: boolean) {
    const avatar = this.avatar(state.seat);
    avatar.root.visible = !state.respawn;
    avatar.marker.visible = !self;
    avatar.root.position.copy(state.p);
    avatar.root.rotation.y = state.yaw;
    const speed = Math.hypot(state.v.x, state.v.z);
    const gait = Math.sin(time * (state.pose === 'wall' ? 13 : 10) + state.seat)
      * T.MathUtils.clamp(speed / 22, 0.06, 0.8);
    const blend = 1 - Math.exp(-18 * dt);
    const sliding = state.pose === 'dodge' && state.dash?.mode === 'slide';
    const airDiving = state.pose === 'dive' && state.dash?.mode === 'dive';
    const attack = state.pose === 'strike' ? state.combat : undefined;
    const windup = attack ? ATTACKS[attack.kind].windup : 1;
    const age = attack ? Math.max(0, tick - attack.start) : 0;
    const extension = attack ? T.MathUtils.clamp(1 - Math.abs(age - windup) / (age < windup ? 5 : 9), 0, 1) : 0;
    const variant = comboPoses[(attack?.count ?? 1) - 1] ?? comboPoses[0];
    const tether = state.link && !state.link.release ? state.link : undefined;
    const slam = tether?.kind === 'slam' ? tether : undefined;
    const rotation = slam ? T.MathUtils.clamp((tick - slam.start) / 28, 0, 1) * Math.PI * 2 : 0;
    avatar.spin.rotation.set(slam?.style === 'below' ? -rotation : 0, slam?.style === 'front' ? -rotation : 0, 0);
    avatar.wrap.visible = (state.web?.count ?? 0) > 0;
    avatar.wrap.children.forEach((band, index) => { band.visible = index < (state.web?.count ?? 0); });
    const crouch = state.traversal?.kind === 'perch' ? 0.18 + state.traversal.charge * 0.5 : 0;
    const lean = sliding ? -0.48 : state.pose === 'dive' ? 1.15 : state.pose === 'swing' ? -0.24
      : attack?.kind === 'launch' ? 0.37 - extension * 0.62 : attack ? variant.tilt * extension
        : state.pose === 'run' ? 0.19 : crouch;
    const bank = state.pose === 'wall' ? 0.3 : state.pose === 'dodge' && !sliding ? 0.68 : state.pose === 'hurt' ? -0.4 : 0;
    avatar.art.position.y = T.MathUtils.lerp(avatar.art.position.y, sliding ? -0.4 : 0, blend);
    avatar.art.rotation.x = T.MathUtils.lerp(avatar.art.rotation.x, lean, blend);
    avatar.art.rotation.z = T.MathUtils.lerp(avatar.art.rotation.z, bank, blend);
    avatar.art.rotation.y = T.MathUtils.lerp(avatar.art.rotation.y, attack?.kind === 'strike' ? variant.twist * extension : 0, blend);
    const left = avatar.parts.get('ArmL');
    const right = avatar.parts.get('ArmR');
    const legL = avatar.parts.get('LegL');
    const legR = avatar.parts.get('LegR');
    if (left && right && legL && legR) {
      const swinging = state.pose === 'swing';
      const latched = state.traversal?.kind === 'wall' && Math.abs(state.v.y) + speed < 3;
      const leftArm = attack ? T.MathUtils.lerp(0.35, variant.left, extension) : 0;
      const rightArm = attack?.kind === 'launch' ? 0.85 - extension * 3.5
        : attack ? T.MathUtils.lerp(0.35, variant.right, extension) : 0;
      const attackLeg = variant.leg * extension;
      left.rotation.x = T.MathUtils.lerp(left.rotation.x, tether ? -1.65 : latched ? -1.45 : attack ? leftArm : airDiving ? -1.8 : swinging ? 0.43 : -gait, blend);
      right.rotation.x = T.MathUtils.lerp(right.rotation.x, tether ? -1.9 : latched ? -1.45 : attack ? rightArm : swinging ? -2.35 : airDiving ? -1.83 : gait, blend);
      legL.rotation.x = T.MathUtils.lerp(legL.rotation.x, attack ? attackLeg : sliding ? -1 : swinging ? 0.62 : state.pose === 'air' ? 0.23 : gait - crouch * 0.55, blend);
      legR.rotation.x = T.MathUtils.lerp(legR.rotation.x, attack ? -attackLeg * 0.45 : sliding ? -1.2 : swinging ? 0.4 : state.pose === 'air' ? -0.33 : -gait - crouch * 0.55, blend);
    }
    const hitAge = state.impact ? tick - state.impact.at : Infinity;
    avatar.impact.visible = hitAge >= 0 && hitAge < 18;
    if (avatar.impact.visible) {
      avatar.impact.position.copy(state.p);
      avatar.impact.lookAt(this.camera.position);
      avatar.impact.scale.setScalar(0.6 + hitAge * 0.07);
      avatar.impact.material.opacity = 0.82 * (1 - hitAge / 18);
    }
    const zipping = state.traversal?.kind === 'zip';
    const other = tether?.target === local.seat ? local : frame.fighters.find(fighter => fighter.seat === tether?.target);
    const anchor = other && !other.respawn ? other.p : zipping ? state.traversal?.p : anchors[state.anchor];
    avatar.strand.visible = !!anchor && !state.respawn;
    if (anchor) {
      const positions = avatar.strand.geometry.getAttribute('position');
      const length = Math.hypot(anchor.x - state.p.x, anchor.y - state.p.y, anchor.z - state.p.z);
      const slack = zipping || tether ? 0 : Math.min(5, Math.max(0, state.rope - length));
      for (let index = 0; index < positions.count; index++) {
        const t = index / (positions.count - 1);
        positions.setXYZ(index, T.MathUtils.lerp(state.p.x, anchor.x, t),
          T.MathUtils.lerp(state.p.y + 0.47, anchor.y, t) - Math.sin(t * Math.PI) * slack,
          T.MathUtils.lerp(state.p.z, anchor.z, t));
      }
      positions.needsUpdate = true;
    }
  }

  private drawWebShots(frame?: Frame) {
    const shots = frame?.shots ?? [];
    for (const [index, shot] of shots.entries()) {
      let mesh = this.shots[index];
      if (!mesh) {
        mesh = new T.Mesh(webBolt, webMaterial);
        this.shots.push(mesh);
        this.scene.add(mesh);
      }
      mesh.visible = true;
      mesh.position.copy(shot.p);
      mesh.quaternion.setFromUnitVectors(this.up, this.boltDirection.copy(shot.v).normalize());
    }
    for (let index = shots.length; index < this.shots.length; index++) this.shots[index].visible = false;
  }

  private distanceToWall(origin: T.Vector3, direction: T.Vector3, length: number) {
    this.ray.set(origin, direction);
    let distance = length;
    for (const obstacle of this.obstacles) {
      if (this.ray.intersectBox(obstacle, this.rayHit)) distance = Math.min(distance, origin.distanceTo(this.rayHit));
    }
    if (this.trainingArea.visible && this.ray.intersectBox(this.trainingWallBounds, this.rayHit)) {
      distance = Math.min(distance, origin.distanceTo(this.rayHit));
    }
    if (direction.y < 0) distance = Math.min(distance, (origin.y - 0.32) / -direction.y);
    return distance;
  }

  private drawOpponentArrows(frame: Frame, local: Fighter, width: number, height: number) {
    if (this.indicators.hidden) return;
    const bounds = arrowBounds(width, height);
    const arrows: (EdgeArrow & { seat: number })[] = [];
    if (!local.respawn) {
      for (const fighter of frame.fighters) {
        if (fighter.seat === local.seat || !fighter.hp || fighter.respawn) continue;
        this.opponentPoint.copy(fighter.p);
        this.opponentPoint.y += 0.55;
        this.opponentView.copy(this.opponentPoint).applyMatrix4(this.camera.matrixWorldInverse);
        const projection = opponentProjection(this.opponentView, width, height, this.camera.fov);
        if (projection.onScreen) {
          this.lineOfSight.subVectors(this.opponentPoint, this.camera.position);
          const distance = this.lineOfSight.length() - 0.65;
          if (distance <= 0 || this.distanceToWall(this.camera.position, this.lineOfSight.normalize(), distance) >= distance) continue;
        }
        arrows.push({ ...edgeArrow(projection.dx, projection.dy, bounds), seat: fighter.seat });
      }
    }
    spaceEdgeArrows(arrows, bounds);
    for (const [seat, marker] of this.opponentArrows) marker.hidden = !arrows.some(arrow => arrow.seat === seat);
    for (const arrow of arrows) {
      let marker = this.opponentArrows.get(arrow.seat);
      if (!marker) {
        marker = document.createElement('span');
        marker.className = 'opponent-arrow';
        marker.dataset.seat = String(arrow.seat);
        marker.style.setProperty('--opponent-color', palette[arrow.seat - 1]);
        this.opponentArrows.set(arrow.seat, marker);
        this.indicators.append(marker);
      }
      marker.classList.toggle('locked', arrow.seat === local.lock);
      marker.style.transform = `translate(${arrow.x}px, ${arrow.y}px) translate(-50%, -50%) rotate(${arrow.angle}rad)`;
    }
  }

  draw(time: number, frame?: Frame, local?: Fighter, yaw = 0, pitch = 0, dt = 1 / 60, localTick = frame?.tick ?? 0) {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    if (this.camera.aspect !== w / h || this.renderer.domElement.width !== Math.floor(w * this.renderer.getPixelRatio())) {
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
    }
    this.avatars.forEach(avatar => { avatar.root.visible = false; avatar.strand.visible = false; avatar.impact.visible = false; });
    const seconds = time / 1000;
    this.target.visible = false;
    this.lockMarker.visible = false;
    this.trainingArea.visible = !!frame?.training;
    if (local && frame) {
      const aim = heading(yaw, pitch);
      this.pivot.copy(aimPivot(local.p));
      const back = V(-aim.x, -aim.y, -aim.z);
      const speed = Math.hypot(local.v.x, local.v.y, local.v.z);
      const distance = Math.min(8.4, 6.05 + speed * 0.034);
      const clear = Math.max(0.15, this.distanceToWall(this.pivot, back, distance + 0.24) - 0.24);
      // Retract immediately into clearance, then ease out after the corner.
      this.cameraDistance = this.mode === 'menu' ? clear : Math.min(clear,
        T.MathUtils.lerp(this.cameraDistance, distance, 1 - Math.exp(-9 * dt)));
      this.camera.position.copy(this.pivot).addScaledVector(back, this.cameraDistance);
      this.focus.copy(this.pivot).addScaledVector(aim, 35);
      this.camera.lookAt(this.focus);
      const fov = 62 + T.MathUtils.clamp((speed - 17) * 0.21, 0, 10);
      this.camera.fov = T.MathUtils.lerp(this.camera.fov, fov, 1 - Math.exp(-6 * dt));
      this.camera.updateProjectionMatrix();
      this.camera.updateMatrixWorld();
      this.drawOpponentArrows(frame, local, w, h);
      for (const fighter of frame.fighters) {
        const self = fighter.seat === local.seat;
        this.animateFighter(self ? local : fighter, frame, local, seconds, dt, self ? localTick : frame.tick, self);
      }
      const locked = frame.fighters.find(fighter => fighter.seat === local.lock && !fighter.respawn && fighter.hp);
      if (locked && !local.respawn) {
        this.lockMarker.position.copy(locked.p);
        this.lockMarker.position.y += 0.25;
        this.lockMarker.lookAt(this.camera.position);
        this.lockMarker.visible = true;
      }
      const target = zipTarget(this.pivot, aim, this.trainingArea.visible);
      if (target && !local.respawn) {
        this.target.position.set(target.p.x + target.normal.x * 0.12, target.p.y + target.normal.y * 0.12,
          target.p.z + target.normal.z * 0.12);
        this.target.rotation.y = seconds * 2;
        this.target.visible = true;
      }
      this.mode = 'game';
    } else {
      const p = V(24 + Math.sin(seconds * 0.17) * 16, 108 + Math.sin(seconds * 0.13) * 7, 105);
      if (this.mode === 'game') {
        this.camera.fov = 62;
        this.camera.updateProjectionMatrix();
      }
      this.camera.position.copy(p);
      this.camera.lookAt(72, 55, -45);
      this.mode = 'menu';
    }
    this.drawWebShots(frame);
    this.renderer.render(this.scene, this.camera);
  }
}
