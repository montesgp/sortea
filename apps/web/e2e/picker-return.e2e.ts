import { expect, test, type Page } from '@playwright/test';
import { campaignOpen } from './campaign-state';
import { DIRECT_PRODUCT, password, publishRaffleDestination, signIn } from './raffle-destination';

// odd/tasks/picker-return-help.md S1, S2: a buyer who tapped the direct payment and is back on the page without having
// paid gets the button back and, below it, the help; the page tells the web, which counts the return. Mercado Pago's
// app opening and closing is simulated: the tap creates the order (its receipt is kept) but the browser stays on the
// page, as when Android hands the payment to the app, and the page then shows again (`visibilitychange`) or comes back
// from the back/forward cache (`pageshow` persisted). The seeded Taller Demo only.

test.skip(!password, 'Set E2E_ADMIN_PASSWORD to the password printed by the seed');

const HEADING = '¿No se abrió Mercado Pago?';
// The help names the button of its page: «Participá del sorteo» on /enlaces, «Pagar en Mercado Pago» on /sorteo.
const UPDATE = 'Si tenés la app de Mercado Pago, actualizala desde la tienda de tu teléfono y volvé a tocar «Participá del sorteo».';

/**
 * Keeps the browser on the page after the tap, with its loader, as a phone does when the Mercado Pago app takes the
 * link and closes (odd/tasks/picker-return-help.md L2): the button reacts first, then a listener on the window cancels
 * the form's navigation. No order is created; the API tests cover counting the return on the order.
 */
async function stayOnTap(buyer: Page) {
	await buyer.addInitScript(() => window.addEventListener('submit', (event) => event.preventDefault()));
}

test('back on /enlaces without paying, the button works again, the help shows and the return is told', async ({ page }) => {
	test.skip(!campaignOpen, 'The direct payment creates an order only while the campaign is open; set E2E_CAMPAIGN_OPEN=1');
	await signIn(page);
	await publishRaffleDestination(page, { mode: 'direct', product: DIRECT_PRODUCT });
	try {
		const buyer = await page.context().browser()!.newPage();
		await stayOnTap(buyer);
		await buyer.goto('/enlaces', { waitUntil: 'networkidle' });
		const raffle = buyer.getByRole('button', { name: /Participá del sorteo/ });
		await expect(buyer.getByText(HEADING)).toHaveCount(0);

		await raffle.click();
		// While the loader shows, the page behind it is out of the accessibility tree: the form's own button.
		await expect(buyer.locator('form.direct button')).toBeDisabled();

		// Mercado Pago's app opened and closed: the page shows again while its loader does.
		const told = buyer.waitForRequest((request) => new URL(request.url()).pathname === '/checkout/volvio' && request.method() === 'POST');
		await buyer.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
		await told;
		const help = buyer.locator('.return-help[role="status"]');
		await expect(help).toContainText(HEADING);
		await expect(help).toContainText(UPDATE);
		await expect(raffle).toBeEnabled();
		await expect(buyer.getByText('Preparando tu pago en Mercado Pago')).toHaveCount(0);

		// With the site's WhatsApp, the chat says what happened (it names the order when the browser holds one).
		const chat = help.getByRole('link', { name: 'Escribinos por WhatsApp' });
		if ((await chat.count()) > 0) {
			await expect(help).toContainText('Si sigue sin abrir, escribinos por WhatsApp y te ayudamos a completar la compra.');
			await expect(chat).toHaveAttribute('href', /no%20pude%20pagar%20mi%20compra/);
		}
		await buyer.close();
	} finally {
		await publishRaffleDestination(page, { mode: 'shop' });
	}
});

test('back on /sorteo from the back/forward cache without paying, the loader goes and the help shows', async ({ page }) => {
	test.skip(!campaignOpen, 'The direct payment creates an order only while the campaign is open; set E2E_CAMPAIGN_OPEN=1');
	await signIn(page);
	await publishRaffleDestination(page, { mode: 'direct', product: DIRECT_PRODUCT });
	try {
		const buyer = await page.context().browser()!.newPage();
		await stayOnTap(buyer);
		await buyer.goto('/sorteo', { waitUntil: 'networkidle' });
		const pay = buyer.getByRole('button', { name: 'Pagar en Mercado Pago' });
		await pay.click();
		// While the loader shows, the page behind it is out of the accessibility tree: the form's own button.
		await expect(buyer.locator('form.direct button')).toBeDisabled();

		const told = buyer.waitForRequest((request) => new URL(request.url()).pathname === '/checkout/volvio' && request.method() === 'POST');
		await buyer.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
		await told;
		await expect(buyer.locator('.return-help[role="status"]')).toContainText(HEADING);
		await expect(pay).toBeEnabled();
		await expect(buyer.getByText('Preparando tu pago en Mercado Pago')).toHaveCount(0);

		// A new tap hides the help until the next return.
		await pay.click();
		await expect(buyer.getByText(HEADING)).toHaveCount(0);
		await buyer.close();
	} finally {
		await publishRaffleDestination(page, { mode: 'shop' });
	}
});

// Both ways back can fire after one tap (the cache restores the page and it becomes visible): one return is told.
test('both return events after one tap tell the web once', async ({ page }) => {
	test.skip(!campaignOpen, 'The direct payment creates an order only while the campaign is open; set E2E_CAMPAIGN_OPEN=1');
	await signIn(page);
	await publishRaffleDestination(page, { mode: 'direct', product: DIRECT_PRODUCT });
	try {
		const buyer = await page.context().browser()!.newPage();
		await stayOnTap(buyer);
		const told: string[] = [];
		buyer.on('request', (request) => {
			if (new URL(request.url()).pathname === '/checkout/volvio' && request.method() === 'POST') told.push('POST');
		});
		await buyer.goto('/sorteo', { waitUntil: 'networkidle' });
		await buyer.getByRole('button', { name: 'Pagar en Mercado Pago' }).click();
		await buyer.evaluate(() => {
			window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await expect(buyer.locator('.return-help[role="status"]')).toContainText(HEADING);
		await expect(buyer.locator('.return-help[role="status"]')).toContainText('volvé a tocar «Pagar en Mercado Pago».');
		await buyer.waitForLoadState('networkidle');
		expect(told).toEqual(['POST']);
		await buyer.close();
	} finally {
		await publishRaffleDestination(page, { mode: 'shop' });
	}
});

// The page coming back into view or from the cache without a tap is not a return: nothing shows and nothing is told.
test('without a tap, showing the page again changes nothing', async ({ page }) => {
	await signIn(page);
	await publishRaffleDestination(page, { mode: 'direct', product: DIRECT_PRODUCT });
	try {
		const buyer = await page.context().browser()!.newPage();
		const told: string[] = [];
		buyer.on('request', (request) => {
			if (new URL(request.url()).pathname === '/checkout/volvio') told.push(request.method());
		});
		await buyer.goto('/enlaces', { waitUntil: 'networkidle' });
		await buyer.evaluate(() => {
			document.dispatchEvent(new Event('visibilitychange'));
			window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
		});
		await expect(buyer.getByRole('button', { name: /Participá del sorteo/ })).toBeEnabled();
		await expect(buyer.getByText(HEADING)).toHaveCount(0);
		expect(told).toEqual([]);
		await buyer.close();
	} finally {
		await publishRaffleDestination(page, { mode: 'shop' });
	}
});
