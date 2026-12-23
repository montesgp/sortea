import { expect, test } from '@playwright/test';

// odd/tasks/link-page.md S1, S2, S6: /enlaces gathers the organization's channels on one page,
// outside the site header and footer, and a tracking code on it is dropped from the address.
// S8: without a `links` block the default order applies, the raffle first and the site last.
// S9: a shared link shows the page's own title at its clean absolute address.

test('the link page shows the brand and its links, the raffle first', async ({ page }) => {
	await page.goto('/enlaces');
	await expect(page).toHaveTitle(/^Enlaces \| /);
	await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', /^Enlaces \| /);
	await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', /^https?:\/\/[^/]+\/enlaces$/);
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	await expect(page.getByRole('banner')).toHaveCount(0);
	await expect(page.getByRole('contentinfo')).toHaveCount(0);

	const links = page.getByRole('main').getByRole('listitem').getByRole('link');
	await expect(links.first()).toHaveAttribute('href', '/tienda');
	await expect(links.first()).toContainText('Participá del sorteo');
	await expect(links.last()).toHaveAttribute('href', '/');
	await expect(links.last()).not.toHaveAttribute('target', '_blank');
	// The seeded Taller Demo links its YouTube channel, opened in a new tab.
	const youtube = links.filter({ hasText: /^YouTube$/ });
	await expect(youtube).toHaveAttribute('target', '_blank');
	await expect(youtube).toHaveAttribute('rel', 'noopener noreferrer');

	await page.getByRole('link', { name: 'Participá del sorteo' }).click();
	await expect(page).toHaveURL(/\/tienda$/);
});

test('a tracking code on /enlaces leaves the address through a redirect', async ({ page }) => {
	const response = await page.goto('/enlaces?src=zzzz9999');
	expect((await response!.request().redirectedFrom()!.response())!.status()).toBe(303);
	expect(new URL(page.url()).pathname).toBe('/enlaces');
	expect(new URL(page.url()).search).toBe('');
});
