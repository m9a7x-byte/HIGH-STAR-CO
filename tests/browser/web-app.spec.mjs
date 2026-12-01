import { devices, test, expect } from '@playwright/test';

for (const pageName of ['StaffLoginPage', 'AgentLoginPage']) {
    test(`${pageName} exposes a browser install prompt and iPhone install steps`, async ({ page }) => {
        await page.goto(`/tests/browser/index.html?view=public&page=${pageName}`);
        const install = page.getByRole('button', { name: 'تثبيت التطبيق', exact: true });
        await expect(install).toBeVisible();
        await page.evaluate(() => {
            Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' });
        });
        await install.click();
        await expect(page.getByRole('status').filter({ hasText: 'إضافة إلى الشاشة الرئيسية' })).toBeVisible();

        await page.evaluate(() => {
            const event = new Event('beforeinstallprompt', { cancelable: true });
            event.prompt = async () => ({ outcome: 'accepted' });
            window.dispatchEvent(event);
        });
        await install.click();
        await expect(install).toHaveCount(0);
    });
}

for (const viewport of ['Desktop Chrome', 'Pixel 7']) {
    test(`the portal has an installable manifest and a background push worker on ${viewport}`, async ({ browser, baseURL }) => {
        const { defaultBrowserType, ...device } = devices[viewport];
        const context = await browser.newContext(device);
        await context.route('**/*', route =>
            new URL(route.request().url()).origin === new URL(baseURL).origin ? route.continue() : route.abort());
        const page = await context.newPage();
        try {
            await page.goto(baseURL);
            const worker = await page.evaluate(async () => {
                const registration = await navigator.serviceWorker.ready;
                return { scope: registration.scope, script: new URL(registration.active.scriptURL).pathname };
            });
            expect(worker).toEqual({ scope: new URL('/', baseURL).href, script: '/push-sw.js' });

            const cdp = await context.newCDPSession(page);
            const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
            expect(installabilityErrors).toEqual([]);

            const backgroundWorker = context.serviceWorkers()[0];
            expect(backgroundWorker.url()).toBe(new URL('/push-sw.js', baseURL).href);
            await page.close();
            const shown = await backgroundWorker.evaluate(async () => {
                const original = self.registration.showNotification;
                let notification;
                self.registration.showNotification = async (title, options) => { notification = { title, ...options }; };
                try {
                    const payload = JSON.stringify({ title: 'VOGA Push Test', body: 'Background test', tag: 'voga-test', url: '/?tab=orders' });
                    const push = new PushEvent('push', { data: payload });
                    const result = new Promise(resolve => { push.waitUntil = resolve; });
                    self.dispatchEvent(push);
                    await result;
                    return notification;
                } finally {
                    self.registration.showNotification = original;
                }
            });
            expect(shown).toMatchObject({
                title: 'VOGA Push Test', body: 'Background test', tag: 'voga-test',
                data: { url: '/?tab=orders' }, icon: '/push-icon-192x192.png'
            });
        } finally {
            await context.close();
        }
    });
}
