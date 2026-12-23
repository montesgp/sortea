import { render } from 'svelte/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteData } from '#lib/server/types.js';

// odd/tasks/direct-raffle-checkout.md S1, S4, L4: with the direct payment on, the raffle link of
// /enlaces is a form POST (no link a preview or prefetch could follow) whose action creates the
// direct order through the API and sends the buyer to Mercado Pago, keeping the receipt in this
// browser for the return page like the cart's checkout. S2, S10: with the shop (or no setting) the
// link stays exactly as it was.

const api = vi.fn();
vi.mock('$app/env', () => ({ dev: false }));
vi.mock('#lib/server/api.js', () => ({ api: (...args: unknown[]) => api(...args) }));

const { actions } = await import('./+page.server');
const LinksPage = (await import('./+page.svelte')).default;

const text = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const site: SiteData = {
	organization: { name: 'Taller Demo', slug: 'taller-demo', locale: 'es-AR', timezone: 'America/Argentina/Buenos_Aires', currency: 'ARS' },
	theme: { css: '', defaultMode: 'dark' },
	content: { brand: { logo: null, logoAlt: 'Taller Demo', tagline: 'Motos clásicas' } },
	contact: { whatsapp: '5491123456789' },
	social: { instagram: 'https://www.instagram.com/tallerdemo.ejemplo/' },
	delivery: { pickupEnabled: true, shippingEnabled: false, shippingFeeMinor: 0 },
	legal: { termsVersion: '1', privacyVersion: '1' },
	faqs: [],
	complianceDemo: false,
	closingCampaign: { slug: 'moto', title: 'Moto 0 km', closesAt: '2026-12-01T12:00:00.000Z' },
	serverTime: '2026-11-16T12:00:00.000Z'
};
const variantId = '00000000-0000-4000-8000-000000000001';
const withLinks = (links: NonNullable<SiteData['content']['links']> | undefined): SiteData => ({ ...site, content: { ...site.content, links } });
const directSite = withLinks({ featured: 'raffle', badge: 'Sorteo en curso', order: [], raffleCheckout: { mode: 'direct', variantId } });

const page = (data: SiteData, form: unknown = null) =>
	render(LinksPage, { props: { data: { site: data, origin: 'https://taller.example', mode: 'dark', cartCount: 0, simulator: false }, form } as never }).body;
const list = (html: string) => /<ul class="links[^"]*">([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '';

describe('the raffle link with the direct payment on (S1, L4)', () => {
	it('is a POST form with a button styled, labelled and placed like the link, under its badge', () => {
		const html = list(page(directSite));
		const form = /<form ([^>]*)>([\s\S]*?)<\/form>/.exec(html);
		expect(form?.[1]).toContain('method="POST"');
		expect(form?.[1]).toContain('action="?/sorteo"');
		const button = /<button ([^>]*)>([\s\S]*?)<\/button>/.exec(form![2]!);
		expect(button?.[1]).toMatch(/class="button primary/);
		expect(text(button![2]!)).toBe('Participá del sorteo Moto 0 km');
		// First in the list, the badge above it, then the other channels.
		expect(html.indexOf('class="badge')).toBeLessThan(html.indexOf('<form'));
		expect(html.indexOf('<form')).toBeLessThan(html.indexOf('href="https://www.instagram.com'));
		// No GET address of the raffle a preview or a prefetch could follow.
		expect(html).not.toContain('href="/tienda"');
		expect([...html.matchAll(/<form/g)]).toHaveLength(1);
	});

	it('keeps its place in the owner order when another channel is featured', () => {
		const html = list(page(withLinks({ featured: 'instagram', badge: null, order: ['instagram', 'raffle'], raffleCheckout: { mode: 'direct', variantId } })));
		expect(html.indexOf('href="https://www.instagram.com')).toBeLessThan(html.indexOf('<form'));
		expect(/<button ([^>]*)>/.exec(html)?.[1]).toMatch(/class="button secondary/);
	});

	it('shows a refusal next to the button with the way to the shop', () => {
		const html = list(page(directSite, { raffle: { message: 'El sorteo no está recibiendo participaciones en este momento' } }));
		const notice = /<p class="notice error[^"]*"[^>]*role="alert"[^>]*>([\s\S]*?)<\/p>/.exec(html);
		expect(text(notice?.[1] ?? '')).toBe('El sorteo no está recibiendo participaciones en este momento Ir a la tienda');
		expect(notice?.[1]).toMatch(/<a href="\/tienda">Ir a la tienda<\/a>/);
		expect(html.indexOf('</form>')).toBeLessThan(html.indexOf('class="notice error'));
		expect(html.indexOf('class="notice error')).toBeLessThan(html.indexOf('href="https://www.instagram.com'));
	});
});

// odd/tasks/enlaces-via-sorteo.md S1: through /sorteo, the raffle link is a plain link to the chance picker,
// styled and placed like the direct button; nothing on /enlaces creates an order.
describe('the raffle link through /sorteo (enlaces-via-sorteo S1)', () => {
	const viaSorteo = withLinks({ featured: 'raffle', badge: 'Sorteo en curso', order: [], raffleCheckout: { mode: 'direct', variantId, via: 'sorteo' } });

	it('links to /sorteo with the same label, style and place, without a form or the loader', () => {
		const full = page(viaSorteo);
		const html = list(full);
		const link = /<a href="\/sorteo" class="button primary">([\s\S]*?)<\/a>/.exec(html);
		expect(text(link?.[1] ?? '')).toBe('Participá del sorteo Moto 0 km');
		expect(html.indexOf('class="badge')).toBeLessThan(html.indexOf('href="/sorteo"'));
		expect(html.indexOf('href="/sorteo"')).toBeLessThan(html.indexOf('href="https://www.instagram.com'));
		expect(full).not.toContain('<form');
		expect(full).not.toContain('class="checkout-loader');
		expect(html).not.toContain('href="/tienda"');
	});

	it('is secondary when another channel is featured', () => {
		const html = list(page(withLinks({ featured: 'instagram', badge: null, order: ['instagram', 'raffle'], raffleCheckout: { mode: 'direct', variantId, via: 'sorteo' } })));
		expect(html).toMatch(/<a href="\/sorteo" class="button secondary">/);
	});
});

// odd/tasks/checkout-loader.md S1-S3: with the direct payment, the page carries the loader shown
// while the browser goes to Mercado Pago, empty until the button is tapped, in the chosen animation.
describe('the checkout loader (checkout-loader S1-S3)', () => {
	const loader = (html: string) => /<div class="checkout-loader[^"]*"[^>]*>/.exec(html)?.[0] ?? null;

	it('is an empty live region on the direct payment page, the simple one by default', () => {
		const html = page(directSite);
		const region = loader(html);
		expect(region).toContain('role="status"');
		expect(region).toContain('aria-live="polite"');
		expect(region).toContain('data-variant="simple"');
		expect(html).not.toContain('Preparando tu pago en Mercado Pago');
		// The button can be tapped until a submission is in flight.
		expect(/<button ([^>]*)>/.exec(list(html))?.[1]).not.toContain('disabled');
	});

	it('takes the animation the link page chose', () => {
		const engine = withLinks({ featured: 'raffle', badge: null, order: [], raffleCheckout: { mode: 'direct', variantId }, checkoutLoader: 'engine' });
		expect(loader(page(engine))).toContain('data-variant="engine"');
	});

	it('is not on the page with the shop', () => {
		expect(loader(page(withLinks({ featured: 'raffle', badge: null, order: [], checkoutLoader: 'engine' })))).toBeNull();
		expect(loader(page(withLinks(undefined)))).toBeNull();
	});
});

// odd/tasks/picker-return-help.md S1: the help for a buyer back without having paid goes below the button, in a
// status region that stays empty until the browser sees the return (e2e/picker-return.e2e.ts).
describe('the help on the way back (picker-return-help S1)', () => {
	const region = (html: string) => /<div class="return-help[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(html);

	it('is an empty status region below the raffle form with the direct payment', () => {
		const html = page(directSite);
		const help = region(html);
		expect(help?.[0]).toContain('role="status"');
		expect(text(help![1]!)).toBe('');
		expect(html.indexOf('class="return-help')).toBeGreaterThan(html.indexOf('</form>'));
		expect(html).not.toContain('¿No se abrió Mercado Pago?');
	});

	it('is not on the page with the shop', () => {
		expect(region(page(withLinks(undefined)))).toBeNull();
	});
});

describe('the raffle link with the shop (S2, S10)', () => {
	it('renders exactly as before the setting existed: a link to /tienda, no form', () => {
		const before = page(withLinks({ featured: 'raffle', badge: 'Sorteo en curso', order: [] }));
		expect(page(withLinks({ featured: 'raffle', badge: 'Sorteo en curso', order: [], raffleCheckout: { mode: 'shop' } }))).toBe(before);
		expect(page(withLinks(undefined))).not.toContain('<form');
		expect(before).not.toContain('<form');
		expect(list(before)).toMatch(/<a href="\/tienda" class="button primary[^"]*">/);
		// A refusal left over from the direct payment is not shown with the shop link.
		expect(page(withLinks({ featured: 'raffle', badge: 'Sorteo en curso', order: [] }), { raffle: { message: 'x' } })).toBe(before);
	});
});

function event(tracking?: string) {
	const set = vi.fn();
	const url = new URL('https://taller.example/enlaces?/sorteo');
	return {
		set,
		event: {
			url,
			request: new Request(url, { method: 'POST' }),
			cookies: { get: (name: string) => (name === 'sortea_src' ? tracking : undefined), set },
			getClientAddress: () => '203.0.113.9',
			fetch
		} as never
	};
}

const created = { reference: 'TD-DIRECT1', accessCode: 'Y6GZQ6SUXF', totalMinor: 550_000, redirectUrl: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=1' };

beforeEach(() => api.mockReset());

describe('the direct payment action (S1, S4)', () => {
	it('creates the direct order with the links the buyer came through, keeps the receipt and goes to Mercado Pago', async () => {
		api.mockResolvedValue({ ok: true, status: 201, data: created });
		const now = Math.floor(Date.now() / 1000);
		const { event: request, set } = event(JSON.stringify({ t: [['bio23456', now - 60, now + 86_400]] }));
		await expect(actions.sorteo!(request)).rejects.toMatchObject({ status: 303, location: created.redirectUrl });
		expect(api).toHaveBeenCalledWith(request, '/checkout/direct-orders', {
			method: 'POST',
			body: {
				attribution: { touches: [{ code: 'bio23456', at: new Date((now - 60) * 1000).toISOString() }] },
				// How the buyer got here (odd/tasks/checkout-insights.md S2): without JavaScript, only the page.
				context: { page: 'enlaces', referrerHost: null, secondsOnPage: null, userAgent: null }
			}
		});
		// The same receipt cookie the cart's checkout saves: /checkout/resultado shows the purchase from it.
		// It joins the browser's other recent receipts (S14).
		expect(set).toHaveBeenCalledWith('sortea_receipt', JSON.stringify([{ reference: 'TD-DIRECT1', accessCode: 'Y6GZQ6SUXF' }]), expect.objectContaining({ path: '/', httpOnly: true, secure: true, sameSite: 'lax' }));
	});

	it('sends the purchase context: the hidden fields the page filled and the browser’s user agent (checkout-insights S2)', async () => {
		api.mockResolvedValue({ ok: true, status: 201, data: created });
		const url = new URL('https://taller.example/enlaces?/sorteo');
		const body = new FormData();
		body.set('ctxReferrer', 'l.instagram.com');
		body.set('ctxSeconds', '7');
		const request = {
			url,
			request: new Request(url, { method: 'POST', body, headers: { 'user-agent': 'Mozilla/5.0 Instagram 334.0' } }),
			cookies: { get: () => undefined, set: vi.fn() },
			getClientAddress: () => '203.0.113.9',
			fetch
		} as never;
		await expect(actions.sorteo!(request)).rejects.toMatchObject({ status: 303 });
		expect(api).toHaveBeenCalledWith(request, '/checkout/direct-orders', {
			method: 'POST',
			body: { attribution: undefined, context: { page: 'enlaces', referrerHost: 'l.instagram.com', secondsOnPage: 7, userAgent: 'Mozilla/5.0 Instagram 334.0' } }
		});
	});

	it('puts the hidden context fields inside the raffle form', () => {
		const form = /<form [^>]*>([\s\S]*?)<\/form>/.exec(list(page(directSite)))?.[1] ?? '';
		expect(form).toMatch(/<input type="hidden" name="ctxReferrer"/);
		expect(form).toMatch(/<input type="hidden" name="ctxSeconds"/);
	});

	it("answers a refusal with the API's message, keeping nothing", async () => {
		for (const [status, code, message] of [
			[409, 'direct_checkout_off', 'El pago directo del sorteo no está habilitado'],
			[409, 'pool_exhausted', 'No quedan cupones'],
			[503, 'api_unreachable', 'El servicio no está disponible en este momento. Probá de nuevo en unos minutos']
		] as const) {
			api.mockResolvedValue({ ok: false, status, code, message });
			const { event: request, set } = event();
			expect(await actions.sorteo!(request)).toMatchObject({ status, data: { raffle: { message } } });
			expect(set).not.toHaveBeenCalled();
		}
	});

	it('never follows a payment address that is not Mercado Pago', async () => {
		api.mockResolvedValue({ ok: true, status: 201, data: { ...created, redirectUrl: 'https://evil.example/pay' } });
		const { event: request } = event();
		expect(await actions.sorteo!(request)).toMatchObject({ status: 502, data: { raffle: { message: 'No pudimos iniciar el pago. Probá de nuevo en unos minutos' } } });
	});
});
