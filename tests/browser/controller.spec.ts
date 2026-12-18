import { expect, test } from '@playwright/test';

type TestPad = { axes: number[]; buttons: number[]; connected: boolean };

test('a standard controller can start, steer, and pause the game without mouse capture', async ({ page }) => {
  await page.addInitScript(() => {
    const instrumented = window as Window & { testPad?: TestPad };
    const pad = { axes: [0, 0, 0, 0], buttons: Array(17).fill(0), connected: true };
    instrumented.testPad = pad;
    Object.defineProperty(navigator, 'getGamepads', {
      value: () => [{
        index: 0, connected: pad.connected, mapping: 'standard', axes: pad.axes,
        buttons: pad.buttons.map(value => ({ pressed: value > 0.5, value })),
      }],
    });
  });
  const press = async (index: number, active: boolean) => page.evaluate(async ([button, value]) => {
    (window as Window & { testPad: TestPad }).testPad.buttons[button] = value;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, [index, active ? 1 : 0]);
  const stick = async (axes: number[]) => page.evaluate(async values => {
    (window as Window & { testPad: TestPad }).testPad.axes = values;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, axes);
  await page.goto('/sling-fight/');
  await expect(page.getByText('Controller connected')).toBeVisible();
  await page.mouse.click(1050, 300);
  const online = page.getByRole('button', { name: /online free-for-all/i });
  const practice = page.getByRole('button', { name: /fight bots/i });
  await press(13, true);
  await expect(online).toBeFocused();
  await expect(online).toHaveCSS('outline-width', '3px');
  await press(13, false);
  await stick([0, 1, 0, 0]);
  await expect(practice).toBeFocused();
  await expect(practice).toHaveCSS('outline-width', '3px');
  await expect(online).toHaveCSS('outline-style', 'none');
  await stick([0, 0, 0, 0]);
  await press(13, true);
  await expect(page.getByRole('button', { name: /free roam/i })).toBeFocused();
  await press(13, false);
  await press(0, true);
  await expect(page.locator('#match-mode')).toHaveText('Free roam');
  await press(0, false);
  await expect(page.locator('#speed')).toHaveText('0 km/h');
  await expect(page.locator('#arena')).not.toHaveAttribute('data-mouse', 'locked');
  await press(0, true);
  await press(0, false);
  await press(1, true);
  const prompt = page.locator('#prompt');
  await expect(prompt).toContainText('Air dive');
  await expect(prompt).toContainText('Sliding');
  await press(1, false);
  await expect(prompt).not.toContainText('Sliding');
  await expect(page.locator('#speed')).toHaveText('0 km/h');
  const buildings = { x: 450, y: 140, width: 300, height: 180 };
  const before = await page.screenshot({ clip: buildings });
  await stick([0, 0, 0.8, 0]);
  await expect.poll(async () => (await page.screenshot({ clip: buildings })).equals(before)).toBe(false);
  await stick([0, -0.85, 0, 0]);
  await expect.poll(async () => Number.parseInt(await page.locator('#speed').innerText(), 10)).toBeGreaterThan(10);
  await stick([0, 0, 0, 0]);
  await press(9, true);
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible();
  const resume = page.getByRole('button', { name: 'Resume' });
  await expect(resume).toBeFocused();
  await expect(resume).toHaveCSS('outline-width', '3px');
  await press(9, false);
  await press(13, true);
  const exit = page.getByRole('button', { name: 'Back to title', exact: true }).last();
  await expect(exit).toBeFocused();
  await expect(exit).toHaveCSS('outline-width', '3px');
  await expect(resume).toHaveCSS('outline-style', 'none');
  await press(13, false);
  await press(13, true);
  await press(13, false);
  await press(13, true);
  await press(13, false);
  const sheet = page.getByRole('button', { name: 'Combo Sheet', exact: true });
  await expect(sheet).toBeFocused();
  await press(0, true);
  await expect(page.getByRole('heading', { name: 'Combo Sheet' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back to pause menu' })).toBeFocused();
  await press(0, false);
  await press(1, true);
  await expect(sheet).toBeFocused();
  await press(1, false);
  await press(13, true);
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  await expect(settings).toBeFocused();
  await press(13, false);
  await press(0, true);
  const follow = page.getByRole('button', { name: 'Follow locked target' });
  await expect(follow).toBeFocused();
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  await press(0, false);
  await press(0, true);
  await expect(follow).toHaveAttribute('aria-pressed', 'true');
  await press(0, false);
  await press(9, true);
  await expect(settings).toBeFocused();
  await press(9, false);
  await press(1, true);
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeHidden();
});
