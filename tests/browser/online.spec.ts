import { expect, test, type Page } from '@playwright/test';

const online = process.env.SLING_ONLINE_TESTS === 'true';
test.skip(!online, 'Requires the local Game Hub Supabase migration and enabled catalog fixture.');

async function waitForHost(page: Page, transport: string) {
  await expect(page.locator('#connection')).toContainText(transport, { timeout: 25000 });
  await expect(page.locator('#speed')).toContainText('km/h');
}

test('seven players use direct, mixed, and relay matches through Game Hub', async ({ browser, baseURL }) => {
  test.setTimeout(360000);
  const contexts = await Promise.all(Array.from({ length: 8 }, () => browser.newContext({
    baseURL, viewport: { width: 640, height: 400 },
  })));
  try {
    for (const [index, context] of contexts.entries()) {
      // Force relay per room while leaving Auth, matchmaking, and the relay itself live.
      await context.addInitScript(index => {
        const selected = Number(sessionStorage.getItem('test-relay'));
        if (selected === 2 || selected === 1 && index >= 3) {
          Object.defineProperty(window, 'RTCPeerConnection', { value: undefined });
        } else {
          // The local peer test uses browser-generated host candidates. External
          // STUN reachability should not decide whether this test can run.
          const NativePeerConnection = window.RTCPeerConnection;
          window.RTCPeerConnection = class extends NativePeerConnection {
            constructor(configuration?: RTCConfiguration) {
              super({ ...configuration, iceServers: [] });
            }
          };
          // Apply 50 ms one-way latency and deterministic 2% loss to direct state packets.
          const send = RTCDataChannel.prototype.send;
          const counts = new WeakMap<RTCDataChannel, number>();
          RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: string) {
            if (this.label !== 'state') return send.call(this, data);
            const count = (counts.get(this) ?? 0) + 1;
            counts.set(this, count);
            if (count % 50 !== 0) setTimeout(() => {
              if (this.readyState === 'open') send.call(this, data);
            }, 50);
          } as typeof RTCDataChannel.prototype.send;
        }
      }, index);
    }
    const pages = await Promise.all(contexts.map(context => context.newPage()));
    const host = pages[0];
    await host.goto('/game-hub/');
    await host.getByRole('textbox', { name: /display name/i }).fill('Sling Host');
    await host.getByRole('button', { name: /continue|enter|save/i }).click();
    await host.getByRole('link', { name: /open sling fight/i }).click();
    await host.getByRole('button', { name: /online free-for-all/i }).click();
    await expect(host.getByRole('button', { name: 'Create lobby' })).toBeVisible();
    await Promise.all(pages.slice(1).map(async (page, index) => {
      await page.goto('/sling-fight/');
      await page.getByRole('button', { name: /online free-for-all/i }).click();
      await page.getByRole('textbox', { name: 'Display name' }).fill('Sling guest ' + (index + 1));
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('button', { name: 'Create lobby' })).toBeVisible();
    }));
    for (const scenario of [0, 1, 2]) {
      if (scenario > 0) {
        await Promise.all(pages.map(async page => {
          await page.evaluate(value => sessionStorage.setItem('test-relay', String(value)), scenario);
          await page.goto('/sling-fight/');
          await page.getByRole('button', { name: /online free-for-all/i }).click();
        }));
      }
      if (scenario === 1) await host.getByLabel('Visibility').selectOption('private');
      await host.getByRole('button', { name: 'Create lobby' }).click();
      await expect(host.getByText('1 / 7 players')).toBeVisible();
      if (scenario === 1) {
        const code = (await host.locator('.room-code strong').textContent())!;
        for (const page of pages.slice(1, 7)) {
          await page.getByRole('textbox', { name: 'Invite code' }).fill(code);
          await page.getByRole('button', { name: 'Join by code' }).click();
        }
        await pages[7].getByRole('textbox', { name: 'Invite code' }).fill(code);
        await pages[7].getByRole('button', { name: 'Join by code' }).click();
        await expect(pages[7].getByRole('status', { name: '' }).first()).toContainText('unavailable');
      } else {
        for (const page of pages.slice(1, 7)) {
          await page.getByRole('listitem').filter({ hasText: "Sling Host's lobby" }).getByRole('button', { name: 'Join', exact: true }).click();
        }
        // The discovery view refreshes on a separate polling interval from the waiting room.
        await expect(host.getByText('7 / 7 players')).toBeVisible();
        await expect(pages[7].getByRole('listitem').filter({ hasText: "Sling Host's lobby" })
          .getByRole('button', { name: 'Join', exact: true })).toBeDisabled({ timeout: 15000 });
      }
      await expect(host.getByText('7 / 7 players')).toBeVisible();
      await host.getByRole('button', { name: 'Start match' }).click();
      await Promise.all(pages.slice(1, 7).map((page, i) => waitForHost(page,
        scenario === 2 || scenario === 1 && i >= 2 ? 'Supabase relay' : 'Direct connection')));
      await expect(host.locator('#connection')).toContainText(scenario === 0 ? '6 direct' : scenario === 1 ? '2 direct · 4 relay' : '0 direct · 6 relay');
      if (scenario === 0) {
        await pages[1].reload();
        await waitForHost(pages[1], 'Direct connection');
        await pages[1].locator('#arena').click();
        await pages[1].keyboard.down('KeyW');
        await expect(pages[1].locator('#speed')).not.toHaveText('0 km/h');
        await pages[1].keyboard.up('KeyW');
      }
      await host.getByRole('button', { name: /menu/i }).click();
      await host.getByRole('button', { name: 'Leave match' }).click();
      await expect(host.getByRole('button', { name: /online free-for-all/i })).toBeVisible();
      await expect(pages[1].getByRole('button', { name: 'Create lobby' })).toBeVisible({ timeout: 10000 });
    }
  } finally { await Promise.all(contexts.map(context => context.close())); }
});
