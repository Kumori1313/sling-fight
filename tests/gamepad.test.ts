import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GamepadControls, PadButton } from '../src/game/gamepad.ts';
import { BindingsStore } from '../src/game/bindings.ts';
import { Action } from '../src/game/types.ts';

test('standard buttons queue each action once while swing and score stay held', () => {
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
  const axes = [0.08, -0.08, 0, 0];
  const device = { index: 0, connected: true, mapping: 'standard', buttons, axes };
  const state = { hidden: false };
  Object.defineProperty(globalThis, 'document', { value: state, configurable: true });
  Object.defineProperty(navigator, 'getGamepads', { value: () => [device], configurable: true });
  try {
    const pad = new GamepadControls();
    assert.equal(pad.read()?.x, 0);
    assert.equal(pad.read()?.z, 0);
    const binds = new BindingsStore();
    for (const [index, name] of [[0, 'jump'], [1, 'dodge'], [2, 'damage'], [3, 'pull'], [4, 'zip'], [5, 'web'], [11, 'lock']] as const) {
      buttons[index].value = 0.7;
      assert.equal(pad.read()?.pressed, binds.mask(name));
      assert.equal(pad.read()?.pressed, 0);
      buttons[index].value = 0;
      pad.read();
    }
    binds.assign('damage', 'controller', 3);
    assert.equal(binds.mask('damage'), 1 << 3);
    assert.equal(binds.mask('pull'), 1 << 2);
    binds.assign('web', 'keyboard', 'KeyR');
    assert.deepEqual(binds.keys('web'), ['KeyR']);
    assert.deepEqual(binds.keys('zip'), ['KeyQ']);
    buttons[7].value = 0.7;
    buttons[8].pressed = true;
    assert.equal(pad.read()?.held, binds.mask('swing') | binds.mask('score'));
    assert.equal(pad.read()?.held, binds.mask('swing') | binds.mask('score'));
    assert.equal(pad.read()?.actions, 0);
    axes[0] = 0;
    axes[1] = -1;
    const moving = pad.read();
    assert.equal(moving?.z, 1);
    assert.equal(moving?.navigation, PadButton.up);
    assert.equal(pad.read()?.navigation, 0);
    axes[2] = -0.9;
    assert.equal(pad.read()?.actions, Action.lockLeft);
    assert.equal(pad.read()?.actions, 0);
    assert.equal(pad.read()?.holdingFlick, true);
    axes[2] = 0.9;
    assert.equal(pad.read()?.actions, 0);
    axes[2] = 0.07;
    assert.equal(pad.read()?.holdingFlick, false);
    axes[2] = 0.9;
    assert.equal(pad.read()?.actions, Action.lockRight);
    axes[2] = 0;
    pad.read();
    axes[2] = -0.68;
    axes[3] = -0.78;
    assert.equal(pad.read()?.actions, 0);
    device.connected = false;
    assert.equal(pad.read(), undefined);
  } finally {
    Reflect.deleteProperty(navigator, 'getGamepads');
    Reflect.deleteProperty(globalThis, 'document');
  }
});
