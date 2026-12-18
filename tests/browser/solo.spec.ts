import { expect, test } from '@playwright/test';
import { Action, type Frame } from '../../src/game/types.ts';

test.beforeEach(async ({ page }) => {
  // Keep these keyboard and mouse checks independent of locally connected pads.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'getGamepads', { value: () => [] });
  });
});

test('roam starts a rendered city and returns through the match menu', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  let runner = false;
  let beacon = false;
  page.on('response', response => {
    if (response.url().endsWith('/models/runner.glb') && response.ok()) runner = true;
    if (response.url().endsWith('/models/relay-beacon.glb') && response.ok()) beacon = true;
  });
  await page.goto('/sling-fight/');
  await expect(page.getByRole('heading', { name: 'SLING FIGHT' })).toBeVisible();
  await page.getByRole('button', { name: 'Free roam' }).click();
  await expect(page.locator('#speed')).toContainText('km/h');
  await expect(page.locator('#health-value')).toHaveText('100 HP');
  await expect.poll(() => runner && beacon).toBe(true);
  await page.locator('#arena').click();
  await expect.poll(() => page.evaluate(() => document.pointerLockElement?.id)).toBe('arena');
  await page.evaluate(() => document.exitPointerLock());
  await expect(page.locator('#prompt')).toContainText('Move the mouse to aim');
  await page.locator('#arena').click();
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible();
  await page.getByRole('button', { name: 'Back to title', exact: true }).last().click();
  await expect(page.getByRole('button', { name: 'Fight bots' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('solo practice supports six opponents and narrow menus remain usable', async ({ page }) => {
  await page.goto('/sling-fight/');
  await page.getByRole('button', { name: 'Fight bots' }).click();
  await page.getByLabel('Opponents').selectOption('6');
  await page.getByRole('button', { name: 'Start practice' }).click();
  await expect(page.locator('#eliminations')).toHaveText('0 / 15 KOs');
  await expect(page.locator('#match-time')).toHaveText(/^[45]:[0-5]\d$/);
  await expect(page.locator('.opponent-arrow:visible').first()).toBeVisible();
  await page.locator('#arena').click();
  await page.keyboard.down('Tab');
  await expect(page.locator('#live-scores li')).toHaveCount(7);
  await page.keyboard.up('Tab');
  await page.setViewportSize({ width: 390, height: 760 });
  await page.evaluate(() => document.exitPointerLock());
  await page.getByRole('button', { name: /menu/i }).click();
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible();
  await expect(page.locator('#opponent-indicators')).toBeHidden();
  await page.getByRole('button', { name: 'Controls', exact: true }).click();
  await expect(page.getByText('Web swing')).toBeVisible();
  await page.keyboard.press('Escape');
  const sheet = page.getByRole('button', { name: 'Combo Sheet', exact: true });
  await sheet.click();
  await expect(page.getByRole('heading', { name: 'Combo Sheet' })).toBeVisible();
  await expect(page.getByText('Hold Damage → Tap Damage', { exact: true })).toBeVisible();
  await expect(page.getByText('Tap or hold Web Pull → Tap Damage', { exact: true })).toBeVisible();
  await expect(page.getByText('Right click', { exact: true })).toBeVisible();
  await expect(page.getByText('Y / Triangle', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole('button', { name: 'Back to pause menu' }).click();
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible();
  await expect(sheet).toBeFocused();
});

test('training reports attacks, a five-web wall pin, and a slam before resetting', async ({ page }) => {
  await page.goto('/sling-fight/');
  await page.getByRole('button', { name: /^Training/ }).click();
  const stats = page.getByRole('complementary', { name: 'Training stats' });
  const target = stats.locator('#training-target');
  const hit = stats.locator('#training-last-hit');
  const damage = stats.locator('#training-damage');
  const combo = stats.locator('#training-combo');
  const web = stats.locator('#training-web');
  const arena = page.locator('#arena');
  await expect(target).toHaveText('Training dummy');
  await expect(damage).toHaveText('0');
  await arena.click();
  await expect(arena).toHaveAttribute('data-mouse', 'locked');
  await page.keyboard.press('KeyT');
  await expect(page.locator('#target-status')).toHaveText('Locked on · Training dummy');
  await page.mouse.click(640, 400);
  await expect(hit).toHaveText('7');
  await expect(combo).toHaveText('1');
  await page.keyboard.down('KeyQ');
  await expect(target).toHaveText('Training dummy · Wall pinned');
  await page.keyboard.up('KeyQ');
  await expect(web).toHaveText('5 / 5');
  await expect(damage).toHaveText('12');
  await page.mouse.dblclick(640, 400, { button: 'right', delay: 40 });
  await expect(hit).toHaveText('20');
  await expect(damage).toHaveText('32');
  await expect(web).toHaveText('0 / 5');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Reset training' }).click();
  await expect(stats).toBeVisible();
  await expect(damage).toHaveText('0');
  if (await arena.getAttribute('data-mouse') !== 'locked') await arena.click();
  await expect(arena).toHaveAttribute('data-mouse', 'locked');
  await page.keyboard.down('KeyD');
  await expect(stats.locator('#training-tip')).toHaveText('Sparring bot active');
  await page.keyboard.up('KeyD');
});

test('the camera follows a locked fighter when enabled and remembers the setting', async ({ page }) => {
  await page.addInitScript(() => {
    // Keep a locked opponent at a known bearing while using the real arena camera and HUD.
    const PhysicsWorker = window.Worker;
    window.Worker = class extends PhysicsWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        Object.defineProperty(this, 'onmessage', {
          set: (receive: (event: MessageEvent<Frame>) => void) => this.addEventListener('message', (event: MessageEvent<Frame>) => {
            const frame = event.data;
            const local = frame.fighters?.[0];
            if (!local) return receive(event);
            const p = { x: local.p.x + 16, y: local.p.y + 4, z: local.p.z - 6 };
            const rival = { ...local, seat: 2, name: 'Camera test opponent', p };
            receive(new MessageEvent('message', { data: { ...frame, fighters: [{ ...local, lock: 2 }, rival] } }));
          }),
        });
      }
    };
  });
  const startRoam = () => page.getByRole('button', { name: 'Free roam' }).click();
  const openSettings = async () => {
    await page.getByRole('button', { name: /Menu/ }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
  };
  const follow = page.getByRole('button', { name: 'Follow locked target' });
  const arrow = page.locator('.opponent-arrow[data-seat="2"]');

  await page.goto('/sling-fight/');
  await startRoam();
  await expect(arrow).toBeVisible();
  await expect(arrow).toHaveClass(/\blocked\b/);
  await openSettings();
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  await follow.click();
  await expect(follow).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Back to pause menu' }).click();
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(page.locator('#target-status')).toContainText('Camera test opponent');
  await expect(arrow).toBeHidden();

  await page.reload();
  await startRoam();
  await openSettings();
  await expect(follow).toHaveAttribute('aria-pressed', 'true');
});


test('a browser that rejects mouse capture supports aiming without mouse buttons', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.requestPointerLock = () => Promise.reject(new DOMException('Capture blocked', 'NotAllowedError'));
  });
  await page.goto('/sling-fight/');
  await page.getByRole('button', { name: 'Free roam' }).click();
  await page.locator('#arena').click();
  await expect(page.locator('#prompt')).toContainText('Move the mouse to aim');
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeHidden();
  const buildings = { x: 450, y: 140, width: 300, height: 180 };
  await page.mouse.move(640, 400);
  const before = await page.screenshot({ clip: buildings });
  await page.mouse.move(915, 365, { steps: 7 });
  await expect.poll(async () => (await page.screenshot({ clip: buildings })).equals(before)).toBe(false);
  await page.keyboard.down('KeyW');
  await expect.poll(async () => Number.parseInt(await page.locator('#speed').innerText(), 10)).toBeGreaterThan(10);
  await page.keyboard.up('KeyW');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible();
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.locator('#prompt')).toContainText('Move the mouse to aim');
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeHidden();
});

test('free roam can zip to the crosshair, climb, and kick away from a wall', async ({ page }) => {
  await page.goto('/sling-fight/');
  await page.getByRole('button', { name: 'Free roam' }).click();
  await expect(page.locator('#speed')).toHaveText('0 km/h');
  await page.locator('#arena').click();
  await page.keyboard.press('KeyR');
  await expect(page.locator('#prompt')).toContainText('Move to wall-run or jump away');
  await page.keyboard.down('KeyW');
  await expect.poll(async () => Number.parseInt(await page.locator('#speed').innerText(), 10)).toBeGreaterThan(25);
  await page.keyboard.up('KeyW');
  await page.keyboard.press('Space');
  await expect(page.locator('#prompt')).not.toContainText('Move to wall-run or jump away');
});

test('Space swings, combat taps and holds dispatch separate actions, and a key can be rebound', async ({ page }) => {
  await page.addInitScript(bits => {
    const PhysicsWorker = window.Worker;
    window.Worker = class extends PhysicsWorker {
      postMessage(message: { type: string; actions?: number }) {
        const arena = document.getElementById('arena');
        if (message.type === 'action' && message.actions && arena) {
          for (const [name, bit] of Object.entries(bits)) if (message.actions & bit) arena.setAttribute('data-test-' + name, 'yes');
        }
        super.postMessage(message);
      }
    };
  }, { strike: Action.strike, launch: Action.launch, pull: Action.pull, yank: Action.yank, slam: Action.slam, web: Action.web });

  await page.goto('/sling-fight/');
  await page.getByRole('button', { name: 'Free roam' }).click();
  await expect(page.locator('#speed')).toHaveText('0 km/h');
  const arena = page.locator('#arena');
  await arena.click();
  await expect(arena).toHaveAttribute('data-mouse', 'locked');
  await page.keyboard.down('Space');
  await expect.poll(async () => Number.parseInt(await page.locator('#speed').innerText(), 10)).toBeGreaterThan(55);
  await page.keyboard.up('Space');

  await page.mouse.down();
  await expect(arena).toHaveAttribute('data-test-launch', 'yes');
  await page.mouse.up();
  await page.mouse.click(640, 400);
  await expect(arena).toHaveAttribute('data-test-strike', 'yes');
  await page.mouse.dblclick(640, 400, { button: 'right', delay: 45 });
  await expect(arena).toHaveAttribute('data-test-pull', 'yes');
  await expect(arena).toHaveAttribute('data-test-slam', 'yes');
  await page.mouse.down({ button: 'right' });
  await expect(arena).toHaveAttribute('data-test-yank', 'yes');
  await page.mouse.up({ button: 'right' });

  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Rebind controls' }).click();
  const bind = page.getByRole('button', { name: 'Web Shooter keyboard binding' });
  await bind.click();
  await page.keyboard.press('KeyG');
  await expect(bind).toHaveText('G');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Back to pause menu' }).click();
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(arena).toHaveAttribute('data-mouse', 'locked');
  await page.keyboard.press('KeyG');
  await expect(arena).toHaveAttribute('data-test-web', 'yes');
});

test('holding Shift in the air dives, lands in a slide, and releases the slide', async ({ page }) => {
  await page.goto('/sling-fight/');
  await page.getByRole('button', { name: 'Free roam' }).click();
  const speed = page.locator('#speed');
  const prompt = page.locator('#prompt');
  await expect(speed).toHaveText('0 km/h');
  await page.locator('#arena').click();
  await page.keyboard.press('Space');
  await expect.poll(async () => Number.parseInt(await speed.innerText(), 10), { intervals: [35] }).toBeGreaterThan(22);
  await page.keyboard.down('ShiftLeft');
  await expect(prompt).toContainText('Air dive');
  await expect(prompt).toContainText('Sliding');
  await page.keyboard.up('ShiftLeft');
  await expect(prompt).not.toContainText('Sliding');
});
