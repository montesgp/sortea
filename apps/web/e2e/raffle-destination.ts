import { expect, type Page } from '@playwright/test';

// The link page setting the direct payment depends on (ADR 0027), published as the seeded Taller Demo's owner.

export const password = process.env.E2E_ADMIN_PASSWORD;

/** A digital product of the seed that gives chances in the demo campaign. */
export const DIRECT_PRODUCT = 'Checklist de viaje';

export async function signIn(page: Page) {
	await page.goto('/admin/login');
	await page.getByLabel('Email').fill('owner@tallerdemo.local');
	await page.getByLabel('Contraseña').fill(password!);
	await page.getByRole('button', { name: 'Ingresar' }).click();
	await expect(page.getByRole('heading', { name: 'Resumen' })).toBeVisible();
}

/** Publishes "Destino del link del sorteo" in the link page editor. */
export async function publishRaffleDestination(page: Page, destination: { mode: 'shop' } | { mode: 'direct'; product: string }) {
	await page.goto('/admin/sitio?tab=enlaces', { waitUntil: 'networkidle' });
	const panel = page.getByRole('region', { name: 'Página de enlaces' });
	if (destination.mode === 'direct') {
		await panel.getByLabel('Pago directo en Mercado Pago').check();
		const select = panel.getByLabel('Producto del pago directo');
		const value = await select.locator('option', { hasText: destination.product }).first().getAttribute('value');
		await select.selectOption(value!);
	} else {
		await panel.getByLabel('Tienda', { exact: true }).check();
	}
	await panel.getByRole('button', { name: 'Guardar y publicar' }).click();
	await expect(page.getByRole('status')).toContainText('Publicado: versión');
}
