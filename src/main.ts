import type { User } from '@supabase/supabase-js';
import { ArenaView } from './game/renderer.ts';
import { Controls } from './game/controls.ts';
import { BindingsStore, bindingKeys, bindingNames, type BindingDevice, type BindingName } from './game/bindings.ts';
import { CombatAudio } from './game/combat-audio.ts';
import { GamepadControls, PadButton, type PadInput } from './game/gamepad.ts';
import { Session } from './game/session.ts';
import { delta, type Mode, type Vec } from './game/types.ts';
import { catalogEnabled, isId, listRooms, restoreGuest, roomAction, signIn, supabase,
  type Result, type Room, type Summary } from './online/hub.ts';

function byId<T extends HTMLElement = HTMLElement>(id: string) { return document.getElementById(id) as T; }
const canvas = byId<HTMLCanvasElement>('arena');
const menu = byId('menu');
const hud = byId('hud');
const dialog = byId('dialog');
const dialogTitle = byId('dialog-title');
const dialogClose = byId<HTMLButtonElement>('dialog-close');
const content = byId('dialog-content');
const notice = byId('notice');
const connection = byId('connection');
const pause = byId<HTMLButtonElement>('pause');
const opponentIndicators = byId('opponent-indicators');
const prompt = byId('prompt');
const combatStatus = byId('combat-status');
const targetStatus = byId('target-status');
const comboStatus = byId('combo-status');
const trainingHud = byId('training-hud');
const trainingTarget = byId('training-target');
const trainingHit = byId('training-last-hit');
const trainingDamage = byId('training-damage');
const trainingCombo = byId('training-combo');
const trainingWeb = byId('training-web');
const trainingTip = byId('training-tip');
const combatAudio = new CombatAudio();
const deviceNote = byId('device-note');
const gamepad = new GamepadControls();
const keybinds = new BindingsStore();
const pauseHint = pause.querySelector('span');
if (pauseHint) pauseHint.textContent = keybinds.text('pause', 'keyboard');
const health = byId<HTMLProgressElement>('health');
const pointLaunch = byId('point-launch');
const launchCharge = byId<HTMLProgressElement>('launch-charge');
const pointer = matchMedia('(any-pointer: fine)');
const cameraSettingKey = 'sling-fight.follow-locked-target';
type Binding = readonly [action: string, keyboard: string, controller: string];
const combatBindings = ['damage', 'pull', 'dodge', 'web'] as const;
const combos = [
  { name: 'Five-hit combo', chain: 'Tap Damage up to five times', tip: 'Queue the next strike during recovery. Hits are spaced half a second apart.' },
  { name: 'Aerial combo', chain: 'Hold Damage → Tap Damage', tip: 'The launch counts as one hit. Follow the opponent upward with up to four more strikes.' },
  { name: 'Web grapple', chain: 'Tap or hold Web Pull → Tap Damage', tip: 'Tap to zip to the opponent, or hold to pull them to you. Dodge just before contact to counter a grapple.' },
  { name: 'Wrap and slam', chain: 'Land five Web Shooter hits → Lock on → Double-tap Web Pull', tip: 'The throw changes with the target’s height. Walls can pin wrapped opponents.' },
];

function bindingRow(name: BindingName): Binding {
  return [bindingNames[name], keybinds.text(name, 'keyboard'), keybinds.text(name, 'controller')];
}

function instructions(): Binding[] {
  const keys = (names: BindingName[]) => names.map(name => keybinds.text(name, 'keyboard')).join(' · ');
  return [
    ['Move', keys(['forward', 'left', 'backward', 'right']), 'Left stick'],
    ['Aim', 'Mouse or ' + keys(['lookLeft', 'lookRight', 'lookUp', 'lookDown']), 'Right stick'],
    bindingRow('jump'), bindingRow('swing'), bindingRow('zip'), ...combatBindings.map(bindingRow),
    ['Air dive and slide', 'Hold ' + keybinds.text('dodge', 'keyboard'), 'Hold ' + keybinds.text('dodge', 'controller')],
    bindingRow('lock'), bindingRow('lockLeft'), bindingRow('lockRight'),
    ['Switch locked target', 'Left / right bindings above', 'Flick right stick'],
    bindingRow('score'), bindingRow('pause'), bindingRow('capture'),
    ['Navigate menus', 'Tab / Enter', 'D-pad / A / Cross'],
  ];
}

let view: ArenaView | undefined;
let session: Session | undefined;
let controls: Controls | undefined;
let room: Room | null = null;
let user: User | null = null;
let busy = false;
let ticking = false;
let screen = 'home';
let allowHost = false;
let boardStamp = '';
let feedStamp = '';
let finishLine = '';
let lastImpact = 0;
let lastHeartbeat = 0;
let lastRoom = '';
let lastConnection = '';
let nextDiscovery = 0;
let followLockCamera = false;
let cameraTarget: { offset: Vec; wrapped: boolean } | undefined;
let rebind: { name: BindingName; device: BindingDevice } | undefined;
let mouseBindingAt = -Infinity;
try { followLockCamera = localStorage.getItem(cameraSettingKey) === 'true'; } catch { /* Use the session default. */ }

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(label: string, action: (event: MouseEvent) => void, primary = false) {
  const item = node('button', label, primary ? 'primary' : undefined);
  item.type = 'button';
  item.addEventListener('click', action);
  return item;
}

function formButton(label: string, primary = true) {
  const item = node('button', label, primary ? 'primary' : undefined);
  item.type = 'submit';
  return item;
}

function label(title: string, field: HTMLInputElement | HTMLSelectElement) {
  const item = node('label', title);
  item.append(field);
  return item;
}

function message(value = '') {
  notice.textContent = value;
  notice.hidden = !value;
}

function errorText(error: unknown) {
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return 'Unable to complete that action. Try again.';
}

function modal(id: string, title: string, body: HTMLElement) {
  rebind = undefined;
  screen = id;
  menu.hidden = true;
  dialog.hidden = false;
  dialogTitle.textContent = title;
  const closeLabel = id === 'combo-sheet' ? 'Close combo sheet' : id === 'settings' ? 'Close settings' : id === 'bindings' ? 'Close keybinds' : 'Back to title';
  dialogClose.setAttribute('aria-label', closeLabel);
  content.replaceChildren(body);
  message();
  controls?.suspend();
  dialogTitle.tabIndex = -1;
  const selected = document.body.classList.contains('controller-navigation') ? firstMenuAction(menuItems(dialog)) : undefined;
  (selected ?? dialogTitle).focus();
}

function home() {
  screen = 'home';
  dialog.hidden = true;
  hud.hidden = true;
  menu.hidden = false;
  byId('online').focus();
}

function route(value: Room | null) {
  const url = new URL(location.href);
  url.searchParams.delete('room');
  url.searchParams.delete('lobby');
  if (value?.status === 'waiting') url.searchParams.set('room', value.id);
  if (value?.status === 'playing' || value?.status === 'finished') url.searchParams.set('lobby', value.id);
  history.replaceState(null, '', url);
}

function closeGame() {
  controls?.dispose();
  controls = undefined;
  session?.close();
  session = undefined;
  hud.hidden = true;
  opponentIndicators.hidden = true;
  cameraTarget = undefined;
  pointLaunch.hidden = true;
  combatStatus.hidden = true;
  trainingHud.hidden = true;
  lastImpact = 0;
  boardStamp = '';
  feedStamp = '';
  finishLine = '';
  byId('feed').replaceChildren();
  byId('live-scores').hidden = true;
}

function bindingList(bindings: readonly Binding[]) {
  const list = node('ul', undefined, 'bindings');
  for (const [description, key, pad] of bindings) {
    const row = node('li');
    row.append(node('span', description), node('kbd', key), node('kbd', pad));
    list.append(row);
  }
  return list;
}

function showControls() {
  const panel = node('div');
  const actions = node('div', undefined, 'room-buttons');
  actions.append(button('Rebind controls', () => showBindings(), true));
  panel.append(bindingList(instructions()), actions);
  modal('controls', 'Controls', panel);
}

function showBindings(focus?: { name: BindingName; device: BindingDevice }) {
  const panel = node('div');
  const help = node('p', 'Choose a binding, then press a key, mouse button, or controller button.');
  const list = node('ul', undefined, 'bindings rebind-list');
  let selected: HTMLButtonElement | undefined;
  for (const name of bindingKeys) {
    const row = node('li');
    row.append(node('span', bindingNames[name]));
    for (const device of ['keyboard', 'controller'] as const) {
      const value = keybinds.text(name, device);
      const control = button(value, () => {
        rebind = { name, device };
        control.textContent = device === 'keyboard' ? 'Press an input' : 'Press a button';
        help.textContent = device === 'keyboard' ? 'Press a key or click the empty space in this panel.'
          : 'Press the controller button you want to use.';
      });
      control.setAttribute('aria-label', bindingNames[name] + ' ' + device + ' binding');
      row.append(control);
      if (focus?.name === name && focus.device === device) selected = control;
    }
    list.append(row);
  }
  const actions = node('div', undefined, 'room-buttons');
  actions.append(button('Cancel binding', () => showBindings(rebind)), button('Restore defaults', () => {
    keybinds.reset();
    if (pauseHint) pauseHint.textContent = keybinds.text('pause', 'keyboard');
    showBindings();
  }), button('Back', back));
  panel.append(help, list, actions);
  modal('bindings', 'Rebind controls', panel);
  selected?.focus();
}

function finishBinding(input: string | number) {
  if (!rebind) return;
  const { name, device } = rebind;
  keybinds.assign(name, device, input);
  if (pauseHint) pauseHint.textContent = keybinds.text('pause', 'keyboard');
  showBindings({ name, device });
}

function showComboSheet() {
  const guide = node('div', undefined, 'combo-guide');
  const recipes = node('ul', undefined, 'combo-recipes');
  for (const { name, chain, tip } of combos) {
    const row = node('li');
    row.append(node('h3', name), node('p', chain, 'combo-chain'), node('p', tip));
    recipes.append(row);
  }
  guide.append(recipes, node('h3', 'Combat inputs'), bindingList(combatBindings.map(bindingRow)));
  if (room) guide.append(node('p', 'The online match keeps running while this sheet is open.'));
  const actions = node('div', undefined, 'room-buttons');
  actions.append(button(room ? 'Back to match menu' : 'Back to pause menu', back, true));
  guide.append(actions);
  modal('combo-sheet', 'Combo Sheet', guide);
}

function showSettings() {
  const panel = node('div');
  const status = node('span');
  status.setAttribute('aria-hidden', 'true');
  const toggle = button('Follow locked target', () => {
    followLockCamera = !followLockCamera;
    try { localStorage.setItem(cameraSettingKey, String(followLockCamera)); } catch { /* Keep the session setting. */ }
    updateToggle();
  }, true);
  toggle.classList.add('setting-toggle');
  toggle.append(status);
  function updateToggle() {
    status.textContent = followLockCamera ? 'On' : 'Off';
    toggle.setAttribute('aria-pressed', String(followLockCamera));
  }
  updateToggle();
  const actions = node('div', undefined, 'room-buttons');
  actions.append(button('Rebind controls', () => showBindings()), button(room ? 'Back to match menu' : 'Back to pause menu', back));
  panel.append(toggle, node('p', 'Turn the camera toward the opponent you’re locked on to.'), actions);
  modal('settings', 'Settings', panel);
}

function requireView() {
  if (!view) view = new ArenaView(canvas, opponentIndicators);
}

function showPractice() {
  const form = node('form');
  const bots = node('select');
  for (let count = 1; count <= 6; count++) bots.append(new Option(String(count), String(count), count === 4, count === 4));
  form.append(node('p', 'Play a five-minute free-for-all or take the round with 15 eliminations.'),
    label('Opponents', bots), formButton('Start practice'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    startGame('bots', undefined, Number(bots.value));
  });
  modal('practice', 'Fight bots', form);
}

function resumeGame() {
  if (!session || !controls) return;
  screen = 'game';
  dialog.hidden = true;
  session.pause(false);
}

function showPause() {
  if (!session || session.finished) return;
  session.pause(true);
  const actions = node('div', undefined, 'actions');
  const comboSheet = button('Combo Sheet', showComboSheet);
  const settings = button('Settings', showSettings);
  actions.append(button('Resume', event => {
    resumeGame();
    if (event.isTrusted) controls?.capture();
  }, true),
    button(room ? 'Leave match' : 'Back to title', () => void leave()), button('Controls', showControls), comboSheet, settings);
  if (session.mode === 'training') actions.append(button('Reset training', event => {
    startGame('training');
    if (event.isTrusted) controls?.capture();
  }));
  modal('pause', room ? 'Match menu' : 'Paused', actions);
  return { comboSheet, settings };
}

function showResult(result: Result) {
  if (screen === 'result') return;
  const names = result.winners.map(seat => result.scores.find(score => score.seat === seat)?.name ?? 'Guest');
  const panel = node('div');
  panel.append(node('p', names.length > 1 ? 'Shared win · ' + names.join(', ') : (names[0] ?? 'Round ended') + (names[0] ? ' wins' : '')));
  const list = node('ol', undefined, 'score-list');
  for (const score of result.scores) {
    const row = node('li');
    row.append(node('span', score.name), node('strong', score.kills + ' K / ' + score.deaths + ' D'));
    list.append(row);
  }
  const actions = node('div', undefined, 'room-buttons');
  actions.append(button(room ? 'Return to lobbies' : 'Back to title', () => void leave(room ? 'lobbies' : 'home'), true));
  if (session?.mode === 'bots') actions.append(button('New practice match', () => { closeGame(); showPractice(); }));
  panel.append(list, actions);
  modal('result', 'Round complete', panel);
}

function startGame(mode: Mode, online?: Room, bots?: number) {
  try { requireView(); }
  catch {
    const body = node('p', 'Sling Fight needs a browser and graphics driver with WebGL 2 support.');
    modal('error', '3D graphics unavailable', body);
    return;
  }
  closeGame();
  screen = 'game';
  dialog.hidden = true;
  menu.hidden = true;
  hud.hidden = false;
  byId('match-mode').textContent = mode === 'training' ? 'Training' : mode === 'roam' ? 'Free roam' : 'Free-for-all';
  connection.textContent = mode === 'online' ? 'Connecting…' : 'Solo';
  lastConnection = connection.textContent;
  byId('match-time').textContent = mode === 'training' ? '' : mode === 'roam' ? '∞' : '5:00';
  health.value = 100;
  byId('health-value').textContent = '100 HP';
  controls = new Controls(canvas, keybinds);
  const localMember = online?.members.find(member => member.user_id === user?.id);
  const local = localMember ? { seat: localMember.seat, name: localMember.display_name } : { seat: 1, name: 'You' };
  session = new Session(mode, local, {
    status: text => {
      if (lastConnection !== text) {
        lastConnection = text;
        connection.textContent = text;
      }
    },
    result: showResult,
    error: text => {
      closeGame();
      const body = node('p', text);
      modal('error', 'Could not start the match', body);
    },
  }, online, user?.id, bots);
  prompt.textContent = online ? 'Waiting for the match…' : 'Loading city…';
}

async function transition(next: Room | null) {
  const previous = room;
  room = next;
  route(room);
  if (next?.status === 'closed' || (!next && previous)) {
    closeGame();
    allowHost = false;
    room = null;
    route(null);
    await showLobbies(next?.reason ?? 'Your room seat ended.');
    return;
  }
  if (next?.status === 'waiting') {
    const stamp = JSON.stringify(next);
    if (stamp !== lastRoom || screen !== 'room') {
      lastRoom = stamp;
      showRoom(next);
    }
  } else if (next?.status === 'playing') {
    if (session) {
      session.updateRoom(next);
      return;
    }
    if (next.host_id === user?.id && !allowHost) {
      if (sessionStorage.getItem('sling-fight-hosted') === next.id + ':' + next.round) {
        await roomAction('leave', next.id);
        room = null;
        route(null);
        await showLobbies('The previous host tab ended. Create a new match to play again.');
      } else {
        const body = node('p', 'This round runs in the original host tab. Return there to keep playing.');
        modal('host-tab', 'Match already started', body);
      }
      return;
    }
    if (next.host_id === user?.id) sessionStorage.setItem('sling-fight-hosted', next.id + ':' + next.round);
    startGame('online', next);
  } else if (next?.status === 'finished' && next.sling_result) {
    session?.updateRoom(next);
    showResult(next.sling_result);
  }
}

function action(task: () => Promise<void>) {
  if (busy) return;
  busy = true;
  const id = screen;
  dialog.setAttribute('aria-busy', 'true');
  const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
  for (const item of buttons) item.disabled = true;
  message();
  void task().catch(error => {
    const text = errorText(error);
    if (screen === 'game') prompt.textContent = text;
    else message(text);
  }).finally(() => {
    busy = false;
    dialog.removeAttribute('aria-busy');
    if (id === screen) for (const item of buttons) item.disabled = false;
  });
}

async function leave(destination = 'home') {
  action(async () => {
    if (room) await roomAction('leave', room.id);
    closeGame();
    room = null;
    allowHost = false;
    route(null);
    if (destination === 'lobbies') await showLobbies();
    else home();
  });
}

function showRoom(value: Room) {
  const body = node('div');
  if (value.join_code) {
    const code = node('div', undefined, 'room-code');
    const display = node('div');
    display.append(node('small', 'Invite code'), node('br'), node('strong', value.join_code));
    code.append(display, button('Copy code', () => {
      void navigator.clipboard.writeText(value.join_code!).then(() => message('Invite code copied.'))
        .catch(() => message('Select the invite code to copy it.'));
    }));
    body.append(code);
  }
  body.append(node('p', `${value.members.length} / ${value.capacity} players`));
  const members = node('ul', undefined, 'members');
  for (const member of value.members) {
    const row = node('li');
    row.append(node('span', member.display_name), node('small', member.user_id === value.host_id ? 'Host' : member.connected ? 'Ready' : 'Reconnecting'));
    members.append(row);
  }
  body.append(members);
  const actions = node('div', undefined, 'room-buttons');
  if (user?.id === value.host_id) {
    const start = button('Start match', () => action(async () => {
      allowHost = true;
      try { await transition(await roomAction('start', value.id)); }
      catch (error) { allowHost = false; throw error; }
    }), true);
    start.disabled = value.members.filter(member => member.connected).length < 2;
    actions.append(start);
  } else {
    body.append(node('p', 'Waiting for the room creator to start.'));
  }
  actions.append(button('Leave lobby', () => void leave('lobbies')));
  body.append(actions);
  modal('room', value.title, body);
}

function fillRooms(list: HTMLElement, entries: Summary[]) {
  const selected = document.activeElement;
  const roomId = selected instanceof HTMLButtonElement && list.contains(selected)
    && document.body.classList.contains('controller-navigation') ? selected.dataset.roomId : undefined;
  if (!entries.length) list.replaceChildren(node('li', 'No public lobbies are waiting.', 'muted'));
  else list.replaceChildren(...entries.map(entry => {
    const row = node('li');
    row.append(node('span', `${entry.title} · ${entry.player_count}/${entry.capacity}`));
    const join = button('Join', () => action(async () => {
      await transition(await roomAction('join', entry.id));
    }));
    join.disabled = entry.player_count >= entry.capacity;
    join.dataset.roomId = entry.id;
    row.append(join);
    return row;
  }));
  if (roomId) {
    const match = menuItems(list).find(item => item.dataset.roomId === roomId);
    (match ?? firstMenuAction(menuItems(dialog)))?.focus();
  }
}

async function showLobbies(status?: string) {
  const body = node('div');
  const available = await catalogEnabled();
  if (!available) {
    body.append(node('p', 'Online play is currently closed. Fight bots or explore the city from the title screen.'));
    modal('offline', 'Online free-for-all', body);
    return;
  }
  const listing = node('ul', undefined, 'room-list');
  listing.id = 'public-rooms';
  body.append(node('h3', 'Public lobbies'), listing);
  const create = node('form');
  const visibility = node('select');
  visibility.append(new Option('Public lobby', 'public'), new Option('Private by code', 'private'));
  const seats = node('select');
  for (let count = 2; count <= 7; count++) seats.append(new Option(String(count), String(count), count === 7, count === 7));
  const createRow = node('div', undefined, 'form-row');
  createRow.append(label('Visibility', visibility), label('Players', seats), formButton('Create lobby'));
  create.append(createRow);
  create.addEventListener('submit', event => {
    event.preventDefault();
    action(async () => {
      await transition(await roomAction('create', null, { p_capacity: Number(seats.value), p_visibility: visibility.value }));
    });
  });
  const join = node('form');
  const code = node('input');
  code.placeholder = 'Invite code';
  code.autocomplete = 'off';
  code.maxLength = 32;
  code.required = true;
  const joinRow = node('div', undefined, 'form-row');
  joinRow.append(label('Invite code', code), formButton('Join by code', false));
  join.append(joinRow);
  join.addEventListener('submit', event => {
    event.preventDefault();
    action(async () => {
      const next = await roomAction('join_code', null, { p_code: code.value });
      await transition(next);
    });
  });
  body.append(node('h3', 'Create a lobby'), create, node('h3', 'Private invite'), join);
  fillRooms(listing, await listRooms());
  nextDiscovery = Date.now() + 3000;
  modal('lobbies', 'Online free-for-all', body);
  if (status) message(status);
}

function showSignIn() {
  const form = node('form');
  const name = node('input');
  name.placeholder = 'Display name';
  name.required = true;
  name.maxLength = 48;
  name.setAttribute('autocomplete', 'nickname');
  form.append(node('p', 'Use a Game Hub guest name to create or join a lobby.'), label('Display name', name), formButton('Continue'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    action(async () => { user = await signIn(name.value); await afterSignIn(); });
  });
  modal('sign-in', 'Continue as a guest', form);
}

async function afterSignIn() {
  if (!await catalogEnabled()) {
    await showLobbies();
    return;
  }
  const url = new URL(location.href);
  const requested = url.searchParams.get('lobby') ?? url.searchParams.get('room');
  const current = await roomAction('current');
  if (current) {
    lastHeartbeat = Date.now();
    await transition(current);
  } else {
    route(null);
    await showLobbies(requested ? 'That room is unavailable. Join a public lobby or enter an invite code.' : undefined);
  }
}

function openOnline() {
  const loading = node('p', 'Checking your Game Hub session…');
  modal('online', 'Online free-for-all', loading);
  if (!supabase) {
    loading.textContent = 'This build has no Game Hub backend connection. Solo play is available.';
    return;
  }
  action(async () => {
    user = await restoreGuest();
    if (user) await afterSignIn();
    else showSignIn();
  });
}

async function poll() {
  if (ticking || busy || !user) return;
  ticking = true;
  try {
    if (room && room.status !== 'closed' && room.status !== 'finished') {
      const now = Date.now();
      const heartbeat = now - lastHeartbeat >= 12000;
      const id = room.id;
      const next = await roomAction(heartbeat ? 'heartbeat' : 'snapshot', id);
      if (room?.id === id && !busy) await transition(next);
      if (heartbeat) lastHeartbeat = now;
    } else if (screen === 'lobbies' && Date.now() >= nextDiscovery) {
      nextDiscovery = Date.now() + 4500;
      const rooms = await listRooms();
      if (!busy && screen === 'lobbies') fillRooms(byId('public-rooms'), rooms);
    }
  } catch (error) {
    if (room && !busy && ['42501', 'PT401'].includes((error as { code?: string }).code ?? '')) {
      const text = errorText(error);
      closeGame();
      room = null;
      route(null);
      if ((error as { code?: string }).code === 'PT401') { user = null; showSignIn(); }
      else home();
      if (!dialog.hidden) message(text);
    }
  } finally { ticking = false; }
}

function back() {
  if (busy) return;
  if (screen === 'bindings') {
    if (rebind) showBindings(rebind);
    else if (session && !session.finished) showSettings();
    else showControls();
  } else if (screen === 'combo-sheet' && session && !session.finished) showPause()?.comboSheet.focus();
  else if (screen === 'settings' && session && !session.finished) showPause()?.settings.focus();
  else if (screen === 'controls' && session && !session.finished) showPause();
  else if (screen === 'pause' && session) resumeGame();
  else if (room && screen !== 'host-tab') void leave('lobbies');
  else home();
}

byId('online').addEventListener('click', openOnline);
byId('practice').addEventListener('click', showPractice);
byId('roam').addEventListener('click', () => startGame('roam'));
byId('training').addEventListener('click', () => startGame('training'));
byId('how-to').addEventListener('click', showControls);
dialogClose.addEventListener('click', back);
pause.addEventListener('click', showPause);
window.addEventListener('pointerdown', event => {
  document.body.classList.remove('controller-navigation');
  if (rebind?.device === 'keyboard' && !(event.target instanceof Element && event.target.closest('button, a'))) {
    mouseBindingAt = performance.now();
    finishBinding('Mouse' + event.button);
    event.preventDefault();
    return;
  }
  if (event.isTrusted && screen === 'game') {
    combatAudio.enable();
    if (keybinds.keyboard('pause', 'Mouse' + event.button)) showPause();
  }
});
window.addEventListener('contextmenu', event => {
  if (performance.now() - mouseBindingAt < 300) event.preventDefault();
});
window.addEventListener('keydown', event => {
  document.body.classList.remove('controller-navigation');
  if (rebind?.device === 'keyboard' && !event.repeat) {
    finishBinding(event.code);
    event.preventDefault();
    return;
  }
  if (event.isTrusted && screen === 'game') combatAudio.enable();
  if (event.repeat) return;
  if (screen === 'game' && keybinds.keyboard('pause', event.code)) {
    event.preventDefault();
    showPause();
  } else if ((event.code === 'Escape' || keybinds.keyboard('pause', event.code)) && !dialog.hidden) back();
});
for (const link of document.querySelectorAll<HTMLAnchorElement>('.hub-link')) {
  link.addEventListener('click', event => {
    if (!room) return;
    event.preventDefault();
    action(async () => { if (room) await roomAction('leave', room.id); location.assign(link.href); });
  });
}
const availableInputs = pointer.matches ? 'Keyboard, mouse or controller' : 'Connect a mouse and keyboard or a controller';
deviceNote.textContent = availableInputs;

function menuItems(panel: HTMLElement) {
  return [...panel.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]')]
    .filter(item => item.getClientRects().length > 0);
}

function firstMenuAction(items: HTMLElement[]) {
  return items.find(item => item.matches('button.primary')) ?? items[0];
}

function navigateWithGamepad(pad: PadInput) {
  if (rebind) {
    if (rebind.device === 'controller' && pad.pressed) finishBinding(31 - Math.clz32(pad.pressed & -pad.pressed));
    else if (rebind.device === 'keyboard' && pad.pressed & PadButton.back) back();
    return;
  }
  const pauseButton = keybinds.mask('pause');
  const menuButtons = pauseButton | PadButton.accept | PadButton.back;
  if (!pad.navigation && !(pad.pressed & menuButtons)) return;
  if (screen !== 'game' || pad.pressed & pauseButton) document.body.classList.add('controller-navigation');
  if (pad.pressed & pauseButton && (screen === 'game' || !(pauseButton & PadButton.accept))) {
    if (screen === 'game') showPause();
    else if (screen === 'pause') resumeGame();
    else if (screen === 'combo-sheet' || screen === 'settings' || screen === 'bindings') back();
    return;
  }
  if (screen === 'game' || busy) return;
  if (pad.pressed & PadButton.back) {
    if (!dialog.hidden) back();
    return;
  }
  const panel = dialog.hidden ? menu : dialog;
  const items = menuItems(panel);
  const current = items.indexOf(document.activeElement as HTMLElement);
  const horizontal = pad.navigation & (PadButton.left | PadButton.right);
  const direction = pad.navigation & (PadButton.up | PadButton.left) ? -1 : 1;
  const selected = items[current];
  if (horizontal && selected instanceof HTMLSelectElement) {
    selected.selectedIndex = Math.max(0, Math.min(selected.options.length - 1, selected.selectedIndex + direction));
    return;
  }
  if (pad.navigation && items.length) {
    (current < 0 ? firstMenuAction(items) : items[(current + direction + items.length) % items.length]).focus();
  } else if (pad.pressed & PadButton.accept) {
    if (selected instanceof HTMLSelectElement || selected instanceof HTMLInputElement) selected.focus();
    else if (selected) selected.click();
    else firstMenuAction(items)?.focus();
  }
}
try { requireView(); } catch { /* Menus and lobby entry remain usable without WebGL. */ }
const url = new URL(location.href);
if (isId(url.searchParams.get('lobby')) || isId(url.searchParams.get('room'))) openOnline();

let previousTime = performance.now();
let lastHud = 0;
let lastMenuFrame = 0;
requestAnimationFrame(function draw(now) {
  requestAnimationFrame(draw);
  const dt = Math.max(0, Math.min(0.09, (now - previousTime) / 1000));
  previousTime = now;
  const pad = gamepad.read();
  const deviceLabel = pad ? 'Controller connected' : availableInputs;
  if (deviceNote.textContent !== deviceLabel) {
    deviceNote.textContent = deviceLabel;
    if (!pad) document.body.classList.remove('controller-navigation');
  }
  const playing = screen === 'game';
  if (pad) navigateWithGamepad(pad);
  const active = session;
  if (!active || !controls) {
    if (now - lastMenuFrame >= 32) {
      lastMenuFrame = now;
      view?.draw(now);
    }
    return;
  }
  const playingPad = playing && screen === 'game' ? pad : undefined;
  const command = controls.sample(dt, playingPad, screen === 'game' ? cameraTarget : undefined, followLockCamera);
  active.update(now, dt, command);
  const { frame, local, localTick } = active.scene(now, dt);
  const locked = frame?.fighters.find(fighter => local?.lock === fighter.seat && fighter.hp > 0 && !fighter.respawn);
  cameraTarget = locked && local && !local.respawn ? { offset: delta(locked.p, local.p), wrapped: locked.web?.count === 5 } : undefined;
  opponentIndicators.hidden = screen !== 'game' || !frame || !local;
  view?.draw(now, frame, local, controls.yaw, controls.pitch, dt, localTick);
  if (frame && local && playing) {
    for (const fighter of frame.fighters) {
      const hit = fighter.impact;
      if (hit && hit.at > lastImpact && frame.tick - hit.at < 25 && (fighter.seat === local.seat || hit.from === local.seat)) {
        lastImpact = hit.at;
        combatAudio.hit(hit.kind, fighter.seat === local.seat);
      }
    }
  }
  if (!frame || !local || now - lastHud < 90) return;
  lastHud = now;
  const scoredMatch = active.mode === 'online' || active.mode === 'bots';
  const seconds = Math.ceil(frame.left / 60);
  if (scoredMatch) byId('match-time').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  health.value = local.hp;
  byId('health-value').textContent = local.hp + ' HP';
  byId('speed').textContent = Math.round(Math.hypot(local.v.x, local.v.y, local.v.z) * 3.6) + ' km/h';
  byId('eliminations').textContent = scoredMatch ? local.kills + ' / 15 KOs' : '';
  const combat = local.combat;
  const confirmedHits = combat ? combat.count - (combat.confirmed ? 0 : 1) : 0;
  const stats = frame.training;
  trainingHud.hidden = !playing || !stats;
  if (stats && playing) {
    const target = locked ?? frame.fighters.find(fighter => fighter.seat === stats.lastTarget);
    const status = target?.web?.pinned ? ' · Wall pinned' : target?.web?.count === 5 ? ' · Wrapped' : '';
    trainingTarget.textContent = (target?.name ?? 'Target') + status;
    trainingHit.textContent = String(stats.lastDamage);
    trainingDamage.textContent = String(stats.damage);
    trainingCombo.textContent = String(combat?.confirmed === false ? 0 : confirmedHits);
    trainingWeb.textContent = (target?.web?.count ?? 0) + ' / 5';
    trainingTip.textContent = stats.sparring ? 'Sparring bot active' : 'Walk up to the sparring bot to engage.';
  }
  const combo = locked?.web?.count === 5 ? 'Wrapped · Double-tap Web Pull'
    : combat?.confirmed === false ? 'Miss' : confirmedHits > 1 ? `${confirmedHits}-hit combo`
      : locked?.web ? `Webs ${locked.web.count} / 5` : '';
  combatStatus.hidden = !playing || local.respawn > 0 || !(locked || combo);
  if (!combatStatus.hidden) {
    const label = locked ? `Locked on · ${locked.name}` : '';
    if (targetStatus.textContent !== label) targetStatus.textContent = label;
    if (comboStatus.textContent !== combo) comboStatus.textContent = combo;
  }
  const perched = screen === 'game' && local.traversal?.kind === 'perch';
  pointLaunch.hidden = !perched;
  if (perched) launchCharge.value = local.traversal?.charge ?? 0;
  const line = local.respawn ? 'Respawning…' : local.web?.count === 5 ? 'Wrapped in webs' : perched ? 'Hold and release Jump to launch'
    : local.dash?.mode === 'dive' ? 'Air dive · Release Dash to exit'
    : local.dash?.mode === 'slide' ? 'Sliding · Release Dash to recover'
    : local.traversal?.kind === 'wall' && local.traversal.until === 0 ? 'Move to wall-run or jump away' : controls.hint;
  if (finishLine !== line || prompt.textContent !== line) {
    finishLine = line;
    prompt.textContent = line;
  }
  const board = byId('live-scores');
  board.hidden = screen !== 'game' || !scoredMatch || !(controls.showScore || (playingPad && playingPad.held & keybinds.mask('score')));
  if (!board.hidden) {
    const standings = matchScores(frame);
    const stamp = JSON.stringify(standings);
    if (stamp !== boardStamp) {
      boardStamp = stamp;
      const list = node('ol', undefined, 'score-list');
      for (const fighter of standings) {
        const row = node('li');
        row.append(node('span', fighter.name), node('strong', fighter.kills + ' K / ' + fighter.deaths + ' D'));
        list.append(row);
      }
      board.replaceChildren(list);
    }
  }
  const feed = frame.feed.filter(entry => frame.tick - entry.tick < 275).slice(-4);
  const stamp = JSON.stringify(feed);
  if (stamp !== feedStamp) {
    feedStamp = stamp;
    byId('feed').replaceChildren(...feed.map(entry => {
      const victim = frame.fighters.find(fighter => fighter.seat === entry.target)?.name ?? 'Fighter';
      const attacker = frame.fighters.find(fighter => fighter.seat === entry.attacker)?.name;
      return node('div', attacker ? attacker + ' eliminated ' + victim : victim + ' fell');
    }));
  }
});

function matchScores(frame: import('./game/types.ts').Frame) {
  return [...frame.fighters].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths)
    .map(({ name, kills, deaths }) => ({ name, kills, deaths }));
}

setInterval(() => { void poll(); }, 1500);
