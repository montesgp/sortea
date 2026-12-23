import { expect, test, type Page } from '@playwright/test';
import { campaignOpen } from './campaign-state';
import { DIRECT_PRODUCT, password, publishRaffleDestination, signIn } from './raffle-destination';

// odd/tasks/hotfix-2026-12-20.md S1: on small Android phones, and on any phone with a larger system font, the
// three chance cards of /sorteo ran over each other. Where three do not fit side by side they go one per row,
// the options and "Pagar en Mercado Pago" show without scrolling, and the button's text stays on one line
// clear of the hand.

test.skip(!password, 'Set E2E_ADMIN_PASSWORD to the password printed by the seed');
test.skip(!campaignOpen, 'The picker shows only while the campaign takes participations; set E2E_CAMPAIGN_OPEN=1');

interface Box {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

/** Where the picker's cards, their tickets, the button, its text lines and the hand are, as the buyer sees them. */
async function pickerLayout(page: Page) {
	return page.evaluate(() => {
		const box = (element: Element): Box => {
			const { left, right, top, bottom } = element.getBoundingClientRect();
			return { left, right, top, bottom };
		};
		const button = document.querySelector('form.direct button')!;
		const range = document.createRange();
		range.selectNodeContents(button);
		const lines = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)));
		const text = range.getBoundingClientRect();
		return {
			viewport: { width: innerWidth, height: innerHeight },
			scrollWidth: document.documentElement.scrollWidth,
			cards: [...document.querySelectorAll('.picker label')].map((card) => ({ card: box(card), ticket: box(card.querySelector('.chances-badge')!) })),
			button: box(button),
			textLines: lines.size,
			text: { left: text.left, right: text.right, top: text.top, bottom: text.bottom },
			hand: box(button.parentElement!.querySelector('.add-nudge')!),
			// The seed's demonstration bar (ADR 0013) heads the page; a campaign with its approvals never shows it.
			demoBar: document.querySelector('[aria-label="Modo demostración"]')?.getBoundingClientRect().height ?? 0
		};
	});
}

const overlaps = (a: Box, b: Box) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;

// 273 x 824: the owner's reproduction, also with the text at 130 %. 393 x 851 with the text at 130 %: a common
// Android phone with a larger font.
for (const { width, height, text } of [
	{ width: 273, height: 824, text: 1 },
	{ width: 273, height: 824, text: 1.3 },
	{ width: 393, height: 851, text: 1.3 }
]) {
	test(`/sorteo at ${width}x${height}, text at ${text * 100} %: whole cards apart, the button on the first screen`, async ({ browser, page }) => {
		await signIn(page);
		await publishRaffleDestination(page, { mode: 'direct', product: DIRECT_PRODUCT });
		try {
			const phone = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true });
			await phone.goto('/sorteo', { waitUntil: 'networkidle' });
			// A larger system font: every rem grows, as Android's font size does. CSSOM, which the CSP allows.
			await phone.evaluate((scale) => (document.documentElement.style.fontSize = `${scale * 100}%`), text);
			await expect(phone.getByRole('radio')).not.toHaveCount(0);
			// The cards are dealt on arrival: measure them where they rest.
			await phone.waitForTimeout(900);
			const layout = await pickerLayout(phone);

			expect(layout.scrollWidth, 'the page does not scroll sideways').toBeLessThanOrEqual(layout.viewport.width);
			for (const [index, { card, ticket }] of layout.cards.entries()) {
				expect(ticket.left, `ticket ${index + 1} inside its card (left)`).toBeGreaterThanOrEqual(card.left);
				expect(ticket.right, `ticket ${index + 1} inside its card (right)`).toBeLessThanOrEqual(card.right);
				for (const other of layout.cards.slice(index + 1)) expect(overlaps(card, other.card), `card ${index + 1} clear of the next ones`).toBe(false);
			}
			expect(layout.button.bottom - layout.demoBar, 'the payment button on the first screen').toBeLessThanOrEqual(layout.viewport.height);
			expect(layout.textLines, 'the button text on one line').toBe(1);
			expect(overlaps(layout.hand, layout.text), 'the hand clear of the button text').toBe(false);
			await phone.close();
		} finally {
			await publishRaffleDestination(page, { mode: 'shop' });
		}
	});
}
