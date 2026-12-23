import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CampaignDetail, Product, SiteData } from '#lib/server/types.js';

// odd/tasks/sorteo-route.md S2, S4, S5: /sorteo, the short address said in videos and stories, shows the
// campaign taking participations and, with the direct payment on, a game-like chance picker: one large
// card per option the API offers (its chances in the shop's yellow, the product name small, the price),
// one selected by default, and one big "Pagar en Mercado Pago" button with the shop's hand that posts
// the chosen option to the raffle action of /enlaces, with its loader. No descriptions ("Solo chance").
// Opening it never creates an order (ADR 0027 L4). Without options it keeps the way to the shop, and
// without a campaign taking participations it says so.

const api = vi.fn();
vi.mock('$app/env', () => ({ dev: false }));
vi.mock('#lib/server/api.js', () => ({ api: (...args: unknown[]) => api(...args) }));

const { actions, load } = await import('./+page.server');
const links = await import('../enlaces/+page.server');
const RafflePage = (await import('./+page.svelte')).default;

const text = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const variantId = '00000000-0000-4000-8000-000000000001';
const site: SiteData = {
	organization: { name: 'Taller Demo', slug: 'taller-demo', locale: 'es-AR', timezone: 'America/Argentina/Buenos_Aires', currency: 'ARS' },
	theme: { css: '', defaultMode: 'dark' },
	content: { brand: { logo: '/tenants/taller-demo/logo.png', logoAlt: 'Taller Demo', tagline: 'Motos clásicas' }, seo: { title: 'Taller Demo', description: 'Motos', image: '/tenants/taller-demo/og.png' } },
	contact: {},
	social: {},
	delivery: { pickupEnabled: true, shippingEnabled: false, shippingFeeMinor: 0 },
	legal: { termsVersion: '1', privacyVersion: '1' },
	faqs: [],
	complianceDemo: false,
	closingCampaign: null,
	serverTime: '2026-11-27T12:00:00.000Z'
};
const withLinks = (value: NonNullable<SiteData['content']['links']> | undefined): SiteData => ({ ...site, content: { ...site.content, links: value } });
const directSite = withLinks({ featured: 'raffle', badge: null, order: [], raffleCheckout: { mode: 'direct', variantId } });
const shopSite = withLinks({ featured: 'raffle', badge: null, order: [] });

const products: Product[] = [
	{
		id: 'p1',
		slug: 'manual',
		name: 'Manual digital',
		description: '',
		kind: 'digital',
		imageUrl: null,
		variants: [{ id: variantId, name: 'PDF', priceMinor: 550_000, currency: 'ARS', inStock: true, maxPerOrder: 10 }],
		upsells: []
	}
];
const chances = { campaign: { slug: 'moto', title: 'Moto 0 km' }, perUnit: { [variantId]: 1 }, maxPerIdentity: null };
const campaign = {
	slug: 'moto',
	title: 'Moto 0 km',
	subtitle: null,
	summary: 'Sorteamos una moto 0 km entre quienes compren el manual.',
	timezone: 'America/Argentina/Buenos_Aires',
	closesAt: '2026-12-01T15:00:00.000Z',
	acceptingParticipations: true,
	seo: {},
	prizes: [{ imageUrl: '/media/org/moto.jpg', gallery: [] }],
	media: []
} as unknown as CampaignDetail;

const optionIds = ['00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000013', '00000000-0000-4000-8000-000000000014'] as const;
/** What GET /checkout/direct-options answers: fewest chances first, priced from the catalog. */
const threeOptions = [
	{ variantId: optionIds[0], name: 'Fondo de pantalla', chances: 1, unitPriceMinor: 300_000, currency: 'ARS', imageUrl: null },
	{ variantId: optionIds[1], name: 'Checklist de service', chances: 3, unitPriceMinor: 550_000, currency: 'ARS', imageUrl: null },
	{ variantId: optionIds[2], name: 'Manual digital', chances: 15, unitPriceMinor: 2_000_000, currency: 'ARS', imageUrl: null }
];

/** The API as the page reads it: the catalog with the chances of the campaign taking participations, that campaign, and the direct payment's options. */
function answer(options: { chances?: typeof chances | null; campaign?: CampaignDetail; options?: unknown[]; reason?: string | null } = {}) {
	api.mockImplementation(async (_event: unknown, path: string) => {
		if (path === '/public/products') return { ok: true, status: 200, data: { products, chances: options.chances === undefined ? chances : options.chances } };
		if (path === '/public/campaigns/moto') return { ok: true, status: 200, data: options.campaign ?? campaign };
		if (path === '/checkout/direct-options') return { ok: true, status: 200, data: { options: options.options ?? threeOptions, reason: options.reason ?? null } };
		return { ok: false, status: 404, code: 'not_found', message: 'No encontrado' };
	});
}

const loadEvent = (data: SiteData) => ({ url: new URL('https://taller.example/sorteo'), locals: { site: data }, fetch, getClientAddress: () => '203.0.113.9' }) as never;

async function page(data: SiteData, form: unknown = null) {
	const loaded = (await load(loadEvent(data))) as Record<string, unknown>;
	return render(RafflePage, { props: { data: { site: data, mode: 'dark', cartCount: 0, simulator: false, ...loaded }, form } as never });
}

/** The option cards: each radio's name, type and value, whether it is checked, and the card's text. */
function cards(body: string) {
	return [...body.matchAll(/<label class="option[^"]*"[^>]*>([\s\S]*?)<\/label>/g)].map((match) => {
		const input = /<input ([^>]*)>/.exec(match[1]!)![1]!;
		return {
			name: /name="([^"]*)"/.exec(input)?.[1],
			type: /type="([^"]*)"/.exec(input)?.[1],
			value: /value="([^"]*)"/.exec(input)?.[1],
			checked: /(^|\s)checked(=|\s|\/|$)/.test(input),
			text: text(match[1]!)
		};
	});
}

beforeEach(() => api.mockReset());

describe('/sorteo picks the chances with the direct payment (S4, S5)', () => {
	it('shows the campaign as the only title and one radio card per option, inside the POST form', async () => {
		answer();
		const { body } = await page(directSite);
		expect([...body.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map((match) => text(match[1]!))).toEqual(['Moto 0 km']);
		const form = /<form ([^>]*)>([\s\S]*?)<\/form>/.exec(body);
		expect(form?.[1]).toContain('method="POST"');
		expect(form?.[1]).toContain('action="?/sorteo"');
		expect([...body.matchAll(/<form/g)]).toHaveLength(1);
		// The options, in the API's order, each a radio named variantId inside the form.
		expect(cards(form![2]!)).toEqual([
			{ name: 'variantId', type: 'radio', value: optionIds[0], checked: false, text: '+1 chance Fondo de pantalla $ 3.000' },
			{ name: 'variantId', type: 'radio', value: optionIds[1], checked: true, text: '+3 chances Checklist de service $ 5.500' },
			{ name: 'variantId', type: 'radio', value: optionIds[2], checked: false, text: '+15 chances Manual digital $ 20.000' }
		]);
		// Each card's chances on the shop's ticket, short: the campaign is the title (owner feedback 2026-11-27 S2).
		const tickets = [...form![2]!.matchAll(/<span class="chances-badge ticket[^"]*"[^>]*>([\s\S]*?)<span class="name/g)].map((match) => match[1]!);
		expect(tickets.map(text)).toEqual(['+1 chance', '+3 chances', '+15 chances']);
		for (const ticket of tickets) expect(ticket).toContain('<svg');
		expect(text(form![2]!)).not.toContain('para Moto');
		// The title is the shop's too.
		expect(/<h1 [^>]*>/.exec(body)?.[0]).toMatch(/class="campaign-title[ "]/);
		// One group with a visible prompt, so a screen reader names it.
		expect(text(/<legend[^>]*>([\s\S]*?)<\/legend>/.exec(form![2]!)![1]!)).toBe('Elegí tus chances');
		// One big button with the shop's hand.
		expect(text(/<button[^>]*>([\s\S]*?)<\/button>/.exec(form![2]!)![1]!)).toBe('Pagar en Mercado Pago');
		expect(form![2]).toMatch(/class="add-nudge[ "]/);
		// The loader of /enlaces, empty until the tap; no GET address of the payment a preview could follow.
		expect(/<div class="checkout-loader[^"]*"[^>]*>/.exec(body)?.[0]).toContain('data-variant="simple"');
		expect(body).not.toMatch(/<a [^>]*class="button/);
	});

	it('selects the middle option of three, else the first', async () => {
		const checked = async (list: unknown[]) => {
			answer({ options: list });
			return cards((await page(directSite)).body).map((card) => card.checked);
		};
		expect(await checked(threeOptions)).toEqual([false, true, false]);
		expect(await checked(threeOptions.slice(0, 1))).toEqual([true]);
		expect(await checked(threeOptions.slice(0, 2))).toEqual([true, false]);
		const four = [...threeOptions, { variantId: optionIds[3], name: 'Curso', chances: 30, unitPriceMinor: 3_500_000, currency: 'ARS', imageUrl: null }];
		expect(await checked(four)).toEqual([true, false, false, false]);
	});

	it("selects the link page's direct payment product when it is one of the options, else the usual one", async () => {
		const four = [...threeOptions, { variantId: optionIds[3], name: 'Curso', chances: 30, unitPriceMinor: 3_500_000, currency: 'ARS', imageUrl: null }];
		const checked = async (raffleVariant: string) => {
			answer({ options: four });
			const site = withLinks({ featured: 'raffle', badge: null, order: [], raffleCheckout: { mode: 'direct', variantId: raffleVariant, via: 'sorteo' } });
			return cards((await page(site)).body).map((card) => card.checked);
		};
		expect(await checked(optionIds[3])).toEqual([false, false, false, true]);
		expect(await checked(optionIds[1])).toEqual([false, true, false, false]);
		// A product that is no longer an option (inactive, out of stock, without chances) falls back to the first.
		expect(await checked(variantId)).toEqual([true, false, false, false]);
	});

	it('shows only the chances: no summary, the closing date and the links small below the button', async () => {
		answer();
		const { body } = await page(directSite);
		expect(text(body)).not.toContain('Sorteamos una moto 0 km entre quienes compren el manual.');
		expect(text(body)).not.toContain('chance por');
		// 15:00 UTC is noon in Buenos Aires.
		expect(text(body)).toContain('Cierra el 01/12/2026 12:00');
		expect(body.indexOf('</form>')).toBeLessThan(body.indexOf('Cierra el'));
		expect(body).toMatch(/<a href="\/sorteos\/moto"[^>]*>Ver premios y bases<\/a>/);
	});

	it('takes the loader the link page chose and shows a refusal with the way to the shop', async () => {
		answer();
		const engine = withLinks({ featured: 'raffle', badge: null, order: [], raffleCheckout: { mode: 'direct', variantId }, checkoutLoader: 'engine' });
		const { body } = await page(engine, { raffle: { message: 'El producto del sorteo no está disponible en este momento' } });
		expect(/<div class="checkout-loader[^"]*"[^>]*>/.exec(body)?.[0]).toContain('data-variant="engine"');
		const notice = /<p class="notice error[^"]*"[^>]*role="alert"[^>]*>([\s\S]*?)<\/p>/.exec(body);
		expect(text(notice?.[1] ?? '')).toBe('El producto del sorteo no está disponible en este momento Ir a la tienda');
		expect(body.indexOf('</form>')).toBeLessThan(body.indexOf('class="notice error'));
	});

	it('titles the page with the campaign and shares it with its image', async () => {
		answer();
		const { head } = await page(directSite);
		expect(head).toContain('<title>Moto 0 km | Taller Demo</title>');
		expect(head).toContain('<meta name="description" content="Sorteamos una moto 0 km entre quienes compren el manual."');
		expect(head).toContain('<meta property="og:title" content="Moto 0 km | Taller Demo"');
		expect(head).toContain('<meta property="og:url" content="https://taller.example/sorteo"');
		expect(head).toContain('<meta property="og:image" content="https://taller.example/media/org/moto.jpg"');
	});

	it('shares the shop’s photo when the site sets one, as /tienda does', async () => {
		answer();
		const withShopImage: SiteData = { ...directSite, content: { ...directSite.content, seo: { ...directSite.content.seo!, shopImage: '/tenants/taller-demo/tienda.jpg' } } };
		const { head } = await page(withShopImage);
		expect([...head.matchAll(/<meta property="og:image" content="([^"]*)"/g)].map((match) => match[1])).toEqual(['https://taller.example/tenants/taller-demo/tienda.jpg']);
	});

	it('stays outside the site header and footer, keeping the withdrawal button', async () => {
		answer();
		const { body } = await page(directSite);
		expect(body).not.toContain('<header');
		expect(body).not.toContain('<footer');
		expect(body).toContain('id="contenido"');
		expect(body).toMatch(/<a href="\/arrepentimiento"[^>]*>Botón de arrepentimiento<\/a>/);
	});

	it('shows the chosen and the focused card without :has(), through the radio’s siblings', () => {
		const css = /<style>([\s\S]*?)<\/style>/.exec(readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8'))![1]!.replace(/\s+/g, ' ');
		for (const selector of ['.radio:checked ~ .ticket', '.radio:checked ~ .check', '.radio:checked ~ .name', '.radio:focus-visible ~ .ticket']) {
			expect(css, selector).toContain(selector);
		}
	});

	it('keeps a refusal visible when the page comes back without options', async () => {
		answer({ options: [], reason: 'raffle_unavailable' });
		const { body } = await page(directSite, { raffle: { message: 'El sorteo no está recibiendo participaciones en este momento' } });
		const notice = /<p class="notice error[^"]*"[^>]*role="alert"[^>]*>([\s\S]*?)<\/p>/.exec(body);
		expect(text(notice?.[1] ?? '')).toBe('El sorteo no está recibiendo participaciones en este momento');
		expect(body).not.toContain('<form');
	});

	it('without options to offer keeps the way to the shop, without form or loader', async () => {
		answer({ options: [], reason: 'raffle_unavailable' });
		const { body } = await page(directSite);
		expect(text(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(body)![1]!)).toBe('Moto 0 km');
		expect(body).toMatch(/<a href="\/tienda" class="button primary[^"]*">[\s\S]*?Ir a la tienda[\s\S]*?<\/a>/);
		expect(body).not.toContain('<form');
		expect(body).not.toContain('checkout-loader');
	});
});

// odd/tasks/raffle-upgrade-2026-12-23.md S2: many more options, each with its contents in miniature and badges the
// API computed (always true); more than three go one per row on phones and in a grid on wider screens.
describe('/sorteo with many options, badges and contents (raffle-upgrade S2)', () => {
	const none = { savingsPercent: null, multiplier: null, bestPrice: false, mostChosen: false };
	const id = (index: number) => `00000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`;
	/** The S2 table with fictional names, as the API lists it: fewest chances first. */
	const eight = [
		{ name: 'Calco digital', chances: 1, unitPriceMinor: 550_000, contents: [], badges: none },
		{ name: 'Checklist', chances: 3, unitPriceMinor: 1_500_000, contents: [], badges: { ...none, savingsPercent: 9 } },
		{ name: 'Pack Viaje', chances: 5, unitPriceMinor: 2_000_000, contents: ['Calco digital', 'Checklist'], badges: { ...none, savingsPercent: 27 } },
		{ name: 'Manual digital', chances: 15, unitPriceMinor: 5_000_000, contents: [], badges: { ...none, savingsPercent: 39 } },
		{ name: 'Pack Taller', chances: 30, unitPriceMinor: 6_500_000, contents: ['Manual digital', 'Checklist'], badges: { ...none, savingsPercent: 60, multiplier: 2 } },
		{ name: 'Pack Todo', chances: 60, unitPriceMinor: 11_000_000, contents: ['Manual digital', 'Checklist', 'Calco digital'], badges: { ...none, savingsPercent: 66, multiplier: 3, mostChosen: true } },
		{ name: 'Pack Fan', chances: 100, unitPriceMinor: 17_000_000, contents: ['Manual digital', 'Checklist', 'Calco digital', 'Voucher 10% en mano de obra'], badges: { ...none, savingsPercent: 69, multiplier: 3 } },
		{
			name: 'Pack Mayor',
			chances: 150,
			unitPriceMinor: 22_500_000,
			contents: ['Manual digital', 'Checklist', 'Calco digital', 'Voucher 20% en mano de obra'],
			badges: { savingsPercent: 72, multiplier: 3, bestPrice: true, mostChosen: false }
		}
	].map((option, index) => ({ variantId: id(index), currency: 'ARS', imageUrl: null, ...option }));

	it('lists one radio per option with its chances, name, contents in miniature, badges and price, the first one chosen', async () => {
		answer({ options: eight });
		const { body } = await page(directSite);
		const form = /<form ([^>]*)>([\s\S]*?)<\/form>/.exec(body)![2]!;
		expect(/<div class="options ([a-z]+)[ "]/.exec(form)?.[1]).toBe('many');
		expect(cards(form)).toEqual([
			{ name: 'variantId', type: 'radio', value: id(0), checked: true, text: '+1 chance Calco digital $ 5.500' },
			{ name: 'variantId', type: 'radio', value: id(1), checked: false, text: '+3 chances Checklist Ahorrás 9% $ 15.000' },
			{ name: 'variantId', type: 'radio', value: id(2), checked: false, text: '+5 chances Pack Viaje Incluye: Calco digital + Checklist Ahorrás 27% $ 20.000' },
			{ name: 'variantId', type: 'radio', value: id(3), checked: false, text: '+15 chances Manual digital Ahorrás 39% $ 50.000' },
			{ name: 'variantId', type: 'radio', value: id(4), checked: false, text: '+30 chances Pack Taller Incluye: Manual digital + Checklist x2 chances $ 65.000' },
			{
				name: 'variantId',
				type: 'radio',
				value: id(5),
				checked: false,
				text: '+60 chances Pack Todo Incluye: Manual digital + Checklist + Calco digital x3 chances La más elegida $ 110.000'
			},
			{
				name: 'variantId',
				type: 'radio',
				value: id(6),
				checked: false,
				text: '+100 chances Pack Fan Incluye: Manual digital + Checklist + Calco digital + Voucher 10% en mano de obra x3 chances $ 170.000'
			},
			{
				name: 'variantId',
				type: 'radio',
				value: id(7),
				checked: false,
				text: '+150 chances Pack Mayor Incluye: Manual digital + Checklist + Calco digital + Voucher 20% en mano de obra x3 chances Mejor precio por chance $ 225.000'
			}
		]);
		// The badges by kind, so each one gets its own look; the contents' prefix is for screen readers only.
		expect([...form.matchAll(/<span class="badge ([a-z]+)[^"]*">([^<]*)<\/span>/g)].map((match) => [match[1], match[2]])).toEqual([
			['savings', 'Ahorrás 9%'],
			['savings', 'Ahorrás 27%'],
			['savings', 'Ahorrás 39%'],
			['multiplier', 'x2 chances'],
			['multiplier', 'x3 chances'],
			['popular', 'La más elegida'],
			['multiplier', 'x3 chances'],
			['multiplier', 'x3 chances'],
			['best', 'Mejor precio por chance']
		]);
		expect(form.replace(/<!--[\s\S]*?-->/g, '')).toMatch(/<span class="contents[^"]*"[^>]*><span class="visually-hidden[^"]*">Incluye: <\/span>Calco digital \+ Checklist<\/span>/);
		// Still one form and one button, the same as with three options.
		expect([...body.matchAll(/<form/g)]).toHaveLength(1);
		expect(text(/<button[^>]*>([\s\S]*?)<\/button>/.exec(form)![1]!)).toBe('Pagar en Mercado Pago');
		expect(body).toMatch(/<main [^>]*class="page[^"]*\bmany\b/);
	});

	it('shows the badges on three cards too, keeping their columns and the middle one chosen', async () => {
		answer({ options: threeOptions.map((option, index) => ({ ...option, contents: [], badges: index === 2 ? { ...none, savingsPercent: 39, bestPrice: true } : none })) });
		const { body } = await page(directSite);
		expect(/<div class="options ([a-z]+)[ "]/.exec(body)?.[1]).toBe('three');
		expect(cards(body).map((card) => [card.checked, card.text])).toEqual([
			[false, '+1 chance Fondo de pantalla $ 3.000'],
			[true, '+3 chances Checklist de service $ 5.500'],
			[false, '+15 chances Manual digital Ahorrás 39% Mejor precio por chance $ 20.000']
		]);
		expect(body).not.toMatch(/<main [^>]*class="page[^"]*\bmany\b/);
	});

	it('keeps a list on phones and a grid on wider screens, and its motion only without reduced motion', () => {
		const css = /<style>([\s\S]*?)<\/style>/.exec(readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8'))![1]!.replace(/\s+/g, ' ');
		expect(css).toContain('.options.many { grid-template-columns: minmax(0, 1fr);');
		expect(css).toMatch(/@container picker \(width >= 40rem\) \{ \.options\.many \{ grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);/);
		const motion = css.slice(css.indexOf('@media (prefers-reduced-motion: no-preference)'));
		for (const name of ['deal', 'pop', 'breathe', 'shine']) expect(motion, name).toContain(`animation: ${name}`);
		for (const name of ['deal', 'pop', 'breathe', 'shine']) expect(css.slice(0, css.indexOf('@media (prefers-reduced-motion: no-preference)')), name).not.toContain(`animation: ${name}`);
	});
});

// odd/tasks/picker-return-help.md S1: the help for a buyer back without having paid goes below the button, in a
// status region that stays empty until the browser sees the return (e2e/picker-return.e2e.ts).
describe('/sorteo helps on the way back (picker-return-help S1)', () => {
	it('renders an empty status region below the pay button, without the help', async () => {
		answer();
		const { body } = await page(directSite);
		const help = /<div class="return-help[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(body);
		expect(help?.[0]).toContain('role="status"');
		expect(text(help![1]!)).toBe('');
		expect(body.indexOf('class="return-help')).toBeGreaterThan(body.indexOf('</form>'));
		expect(body).not.toContain('¿No se abrió Mercado Pago?');
	});
});

describe('/sorteo with the shop (S2)', () => {
	it('shows the campaign and a link to the shop, without form, options or loader', async () => {
		answer();
		const { body } = await page(shopSite);
		expect(text(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(body)![1]!)).toBe('Moto 0 km');
		expect(text(body)).toContain('Sorteamos una moto 0 km entre quienes compren el manual.');
		expect(text(body)).toContain('Cierra el 01/12/2026 12:00');
		expect(body).toMatch(/<a href="\/tienda" class="button primary[^"]*">[\s\S]*?Ir a la tienda[\s\S]*?<\/a>/);
		expect(body).not.toContain('<form');
		expect(body).not.toContain('checkout-loader');
		expect(body).not.toContain('name="variantId"');
		expect(api.mock.calls.map((call) => call[1])).not.toContain('/checkout/direct-options');
		// A link page saved before the setting existed goes to the shop as well.
		expect((await page(withLinks(undefined))).body).not.toContain('<form');
	});
});

describe('/sorteo without a campaign taking participations (S2)', () => {
	it('says so and links to the shop, with no button to pay', async () => {
		for (const setup of [{ chances: null }, { campaign: { ...campaign, acceptingParticipations: false } as CampaignDetail }]) {
			answer(setup);
			const { body, head } = await page(directSite);
			expect(text(body)).toContain('No hay un sorteo recibiendo participaciones ahora');
			expect(body).toMatch(/<a href="\/tienda"[^>]*>Ir a la tienda<\/a>/);
			expect(body).not.toContain('<form');
			expect(body).not.toContain('checkout-loader');
			expect(head).toContain('<title>Sorteo | Taller Demo</title>');
		}
	});
});

describe('opening /sorteo (ADR 0027 L4)', () => {
	it('only reads the catalog, the campaign and the options: it never creates an order', async () => {
		answer();
		const loaded = (await load(loadEvent(directSite))) as { options: unknown[] };
		expect(api.mock.calls.map((call) => [call[1], (call[2] as { method?: string } | undefined)?.method ?? 'GET'])).toEqual([
			['/public/products', 'GET'],
			['/public/campaigns/moto', 'GET'],
			['/checkout/direct-options', 'GET']
		]);
		expect(loaded.options).toEqual(threeOptions);
	});
});

describe('the direct payment action (S2, S6)', () => {
	it('is the one of /enlaces', () => {
		expect(actions.sorteo).toBe(links.actions.sorteo);
	});

	it('creates the direct order with the links the buyer came through and goes to Mercado Pago', async () => {
		const created = { reference: 'TD-DIRECT2', accessCode: 'Y6GZQ6SUXF', redirectUrl: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=2' };
		api.mockResolvedValue({ ok: true, status: 201, data: created });
		const now = Math.floor(Date.now() / 1000);
		const set = vi.fn();
		const url = new URL('https://taller.example/sorteo?/sorteo');
		const request = {
			url,
			request: new Request(url, { method: 'POST' }),
			cookies: { get: (name: string) => (name === 'sortea_src' ? JSON.stringify({ t: [['vid23456', now - 30, now + 86_400]] }) : undefined), set },
			getClientAddress: () => '203.0.113.9',
			fetch
		} as never;
		await expect(actions.sorteo!(request)).rejects.toMatchObject({ status: 303, location: created.redirectUrl });
		expect(api).toHaveBeenCalledTimes(1);
		expect(api).toHaveBeenCalledWith(request, '/checkout/direct-orders', {
			method: 'POST',
			body: {
				attribution: { touches: [{ code: 'vid23456', at: new Date((now - 30) * 1000).toISOString() }] },
				context: { page: 'sorteo', referrerHost: null, secondsOnPage: null, userAgent: null }
			}
		});
		expect(set).toHaveBeenCalledWith('sortea_receipt', JSON.stringify([{ reference: 'TD-DIRECT2', accessCode: 'Y6GZQ6SUXF' }]), expect.objectContaining({ path: '/', httpOnly: true }));
	});

	it('forwards only the chosen option’s id; the API decides its price and chances', async () => {
		const created = { reference: 'TD-DIRECT3', accessCode: 'Y6GZQ6SUXG', redirectUrl: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=3' };
		api.mockResolvedValue({ ok: true, status: 201, data: created });
		const url = new URL('https://taller.example/sorteo?/sorteo');
		const form = new FormData();
		form.set('variantId', optionIds[2]);
		form.set('unitPriceMinor', '1');
		form.set('chances', '99');
		const request = { url, request: new Request(url, { method: 'POST', body: form }), cookies: { get: () => undefined, set: vi.fn() }, getClientAddress: () => '203.0.113.9', fetch } as never;
		await expect(actions.sorteo!(request)).rejects.toMatchObject({ status: 303, location: created.redirectUrl });
		expect(api).toHaveBeenCalledWith(request, '/checkout/direct-orders', {
			method: 'POST',
			body: { attribution: undefined, variantId: optionIds[2], context: { page: 'sorteo', referrerHost: null, secondsOnPage: null, userAgent: null } }
		});
	});
});
