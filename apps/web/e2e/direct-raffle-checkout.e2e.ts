import { expect, test } from '@playwright/test';
import { campaignOpen } from './campaign-state';
import { DIRECT_PRODUCT, password, publishRaffleDestination, signIn } from './raffle-destination';

// odd/tasks/direct-raffle-checkout.md S1, S4, S10 (ADR 0027): with the link page set to the direct
// payment, the raffle button of /enlaces goes straight to the payment and back to the same return page;
// with the shop setting (the default) it still links the shop (S2). The seeded Taller Demo only.

test.skip(!password, 'Set E2E_ADMIN_PASSWORD to the password printed by the seed');

test('with the direct payment, the raffle button of /enlaces pays and returns to the purchase with its chances', async ({ page }) => {
	// The API refuses a direct order while the campaign takes no participations (raffle_unavailable).
	test.skip(!campaignOpen, 'The direct payment sells chances only while the campaign is open; set E2E_CAMPAIGN_OPEN=1');
	await signIn(page);
	await publishRaffleDestination(page, { mode: 'direct', product: DIRECT_PRODUCT });
	try {
		const buyer = await page.context().browser()!.newPage();
		await buyer.goto('/enlaces');
		// A form button, not a link a preview could follow (L4).
		await expect(buyer.getByRole('main').getByRole('link', { name: /Participá del sorteo/ })).toHaveCount(0);
		await buyer.getByRole('button', { name: /Participá del sorteo/ }).click();

		// No cart and no form: the payment page comes next.
		await expect(buyer.getByRole('heading', { name: 'Simulador de pagos' })).toBeVisible();
		await buyer.getByRole('button', { name: 'Aprobar pago' }).click();

		await expect(buyer).toHaveURL(/\/checkout\/resultado/);
		await expect(buyer.getByRole('heading', { name: /compra está confirmada/ })).toBeVisible({ timeout: 20_000 });
		await expect(buyer.locator('.code').first()).toHaveText(/\S/);
		await expect(buyer.getByText(new RegExp(`${DIRECT_PRODUCT} × 1`))).toBeVisible();
		await expect(buyer.getByText(/Tus chances \(\d+\):/)).toBeVisible();
		await buyer.close();
	} finally {
		await publishRaffleDestination(page, { mode: 'shop' });
	}
});

// odd/tasks/checkout-loader.md S1, S3: the tap shows the loader and locks the button until the browser
// leaves for the payment, so a second tap cannot create a second order.
test('the raffle button of /enlaces shows the loader and locks itself while the payment opens', async ({ page }) => {
	await signIn(page);
	await publishRaffleDestination(page, { mode: 'direct', product: DIRECT_PRODUCT });
	try {
		const buyer = await page.context().browser()!.newPage();
		// Hold the POST a moment, as a slow answer would, to see the page before it leaves.
		await buyer.route(/\/enlaces\?\/sorteo$/, async (route) => {
			await new Promise((resolve) => setTimeout(resolve, 1_500));
			await route.continue();
		});
		await buyer.goto('/enlaces', { waitUntil: 'networkidle' });
		const raffle = buyer.getByRole('button', { name: /Participá del sorteo/ });
		await raffle.click();
		await expect(buyer.getByRole('status')).toContainText('Preparando tu pago en Mercado Pago');
		await expect(buyer.getByRole('status')).toContainText('No cierres esta página: en unos segundos se abre el pago.');
		await expect(raffle).toBeDisabled();
		// Then the payment opens, or a refusal (campaign closed) comes back without the loader.
		await expect(buyer.getByRole('heading', { name: 'Simulador de pagos' }).or(buyer.getByRole('alert'))).toBeVisible({ timeout: 20_000 });
		if (await buyer.getByRole('alert').isVisible()) {
			await expect(buyer.getByText('Preparando tu pago en Mercado Pago')).toHaveCount(0);
			await expect(raffle).toBeEnabled();
		}
		await buyer.close();
	} finally {
		await publishRaffleDestination(page, { mode: 'shop' });
	}
});

test('with the shop setting, the raffle link of /enlaces still goes to the shop', async ({ page }) => {
	await signIn(page);
	await publishRaffleDestination(page, { mode: 'shop' });

	await page.goto('/enlaces');
	await expect(page.getByRole('main').getByRole('button', { name: /Participá del sorteo/ })).toHaveCount(0);
	const raffle = page.getByRole('main').getByRole('link', { name: /Participá del sorteo/ });
	await expect(raffle).toHaveAttribute('href', '/tienda');
	await raffle.click();
	await expect(page).toHaveURL(/\/tienda$/);
});
