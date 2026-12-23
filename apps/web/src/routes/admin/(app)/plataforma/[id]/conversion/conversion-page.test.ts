import { render } from 'svelte/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// odd/tasks/checkout-insights.md S3: the platform console's «Conversión» page of an organization. The load
// forwards the range to the API (server side only) and refuses anyone but platform staff; the page shows
// the totals, the time to pay and one accessible table per breakdown, with the notes the report needs.

const adminListLoad = vi.fn();
const page = { url: new URL('https://consola.test/admin/plataforma/org') };
vi.mock('#lib/server/admin.js', () => ({ adminListLoad: (...args: unknown[]) => adminListLoad(...args), adminApi: vi.fn(), adminLoad: vi.fn() }));
vi.mock('#lib/server/site.js', () => ({ invalidateSite: vi.fn() }));
vi.mock('$app/state', () => ({ page }));

const { load } = await import('./+page.server');
const ConversionPage = (await import('./+page.svelte')).default;
const OrganizationPage = (await import('../+page.svelte')).default;

const ORG = '6f1d2c3b-4a5e-4f60-8a71-92b3c4d5e6f7';
const text = (html: string) =>
	html
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

const row = (key: string, label: string, created: number, returned: number, paid: number, abandoned: number, conversion: number | null) => ({ key, label, created, returned, paid, abandoned, conversion });
const hours = Array.from({ length: 24 }, (_, hour) => row(String(hour), `${String(hour).padStart(2, '0')} h`, 0, 0, 0, 0, null));
hours[10] = row('10', '10 h', 3, 1, 1, 1, 33.3);
const MOTO = '0b8f6c1e-2d3a-4b5c-9d6e-7f8091a2b3c4';
const VERANO = '1c9a7d2f-3e4b-4c6d-8e7f-90a1b2c3d4e5';
const BORRADOR = '2dab8e3a-4f5c-4d7e-9f80-a1b2c3d4e5f6';
const campaigns = [
	{ id: VERANO, title: 'Verano', status: 'published', opensAt: '2026-11-26T03:00:00.000Z', closesAt: '2026-12-31T03:00:00.000Z' },
	{ id: MOTO, title: 'Moto 0 km', status: 'open', opensAt: '2026-10-20T00:00:00.000Z', closesAt: '2026-11-28T23:00:00.000Z' },
	{ id: BORRADOR, title: 'Borrador', status: 'draft', opensAt: null, closesAt: null }
];
const report = {
	campaign: null as unknown,
	campaigns,
	defaultCampaignId: null as string | null,
	today: '2026-11-28',
	organization: { id: ORG, name: 'Taller Demo', timezone: 'America/Argentina/Buenos_Aires' },
	range: { from: '2026-10-30', to: '2026-11-28' },
	totals: { created: 5, returned: 2, paid: 2, abandoned: 1, failed: 1, pending: 1, withoutContext: 1, conversion: 40 },
	timeToPay: { orders: 2, medianSeconds: 360, p90Seconds: 552 },
	breakdowns: {
		origin: [row('cart', 'Carrito', 2, 1, 1, 0, 50), row('direct_link', 'Enlace directo', 2, 1, 0, 1, 0)],
		client: [row('app:instagram', 'Instagram (navegador de la app)', 2, 2, 1, 0, 50), row('none', 'Sin datos', 1, 0, 0, 0, 0)],
		device: [row('mobile', 'Celular', 3, 2, 2, 0, 66.7)],
		province: [row('AR|Córdoba', 'Córdoba', 2, 1, 2, 0, 100)],
		hour: hours,
		page: [row('enlaces', '/enlaces', 2, 1, 0, 1, 0)]
	}
};

const event = (search = '', role = 'platform_superadmin', platformAdmin = role === 'platform_superadmin') =>
	({
		params: { id: ORG },
		url: new URL(`https://consola.test/admin/plataforma/${ORG}/conversion${search}`),
		parent: async () => ({ session: { role, platformAdmin } })
	}) as never;
const PATH = `/platform/organizations/${ORG}/conversion`;
const redirected = async (search: string) => {
	try {
		await load(event(search));
	} catch (thrown) {
		return thrown as { status: number; location: string };
	}
	throw new Error('no redirect');
};

const renderPage = (data: Record<string, unknown>) => render(ConversionPage, { props: { data: { organizationId: ORG, campaign: 'todas', ...data } } as never }).body;
const href = (html: string, label: string) => new RegExp(`<a[^>]*href="([^"]*)"[^>]*>${label}</a>`).exec(html)?.[1]?.replaceAll('&amp;', '&');

beforeEach(() => adminListLoad.mockReset());

describe('the conversion load (S3)', () => {
	it('forwards «Desde» and «Hasta» to the organization’s report in the API', async () => {
		adminListLoad.mockResolvedValue({ result: report, error: null, filters: { from: '01/11/2026', to: '28/11/2026' } });
		expect(await load(event('?campaign=todas&from=01/11/2026&to=28/11/2026'))).toEqual({
			organizationId: ORG,
			campaign: 'todas',
			result: report,
			error: null,
			filters: { from: '01/11/2026', to: '28/11/2026' }
		});
		expect(adminListLoad).toHaveBeenCalledWith(expect.anything(), PATH, ['from', 'to'], { from: 'Desde', to: 'Hasta' });
	});

	it('is refused to anyone but platform staff, without calling the API', async () => {
		await expect(load(event('', 'org_owner'))).rejects.toMatchObject({ status: 403, body: { message: 'Solo el equipo de plataforma accede a esta sección' } });
		expect(adminListLoad).not.toHaveBeenCalled();
	});

	// S6: the campaign is chosen on the page and carried by the address, so a view can be shared.
	it('lets in platform staff who also hold a role in the organization', async () => {
		adminListLoad.mockResolvedValue({ result: report, error: null, filters: { from: '', to: '' } });
		expect(await load(event('?campaign=todas', 'org_owner', true))).toMatchObject({ campaign: 'todas', result: report });
	});

	it('without a campaign in the address, goes to the one the API suggests, keeping the dates', async () => {
		adminListLoad.mockResolvedValue({ result: { ...report, defaultCampaignId: MOTO }, error: null, filters: { from: '', to: '' } });
		expect(await redirected('')).toMatchObject({ status: 303, location: `/admin/plataforma/${ORG}/conversion?campaign=${MOTO}` });
		expect(adminListLoad).toHaveBeenCalledWith(expect.anything(), PATH, ['from', 'to'], { from: 'Desde', to: 'Hasta' });
		adminListLoad.mockResolvedValue({ result: { ...report, defaultCampaignId: MOTO }, error: null, filters: { from: '01/11/2026', to: '' } });
		expect(await redirected('?from=01/11/2026')).toMatchObject({ status: 303, location: `/admin/plataforma/${ORG}/conversion?campaign=${MOTO}&from=01%2F11%2F2026` });
	});

	it('without campaigns, shows every order', async () => {
		adminListLoad.mockResolvedValue({ result: { ...report, campaigns: [] }, error: null, filters: { from: '', to: '' } });
		expect(await load(event())).toMatchObject({ campaign: 'todas', result: { campaigns: [] } });
	});

	it('asks the API for the chosen campaign only', async () => {
		adminListLoad.mockResolvedValue({ result: { ...report, campaign: campaigns[1], defaultCampaignId: MOTO }, error: null, filters: { from: '', to: '' } });
		expect(await load(event(`?campaign=${MOTO}`))).toMatchObject({ organizationId: ORG, campaign: MOTO });
		expect(adminListLoad).toHaveBeenCalledWith(expect.anything(), `${PATH}?campaignId=${MOTO}`, ['from', 'to'], { from: 'Desde', to: 'Hasta' });
	});

	it('«Todas las campañas» asks for every order, never the suggested campaign', async () => {
		adminListLoad.mockResolvedValue({ result: { ...report, defaultCampaignId: MOTO }, error: null, filters: { from: '', to: '' } });
		expect(await load(event('?campaign=todas'))).toMatchObject({ campaign: 'todas' });
		expect(adminListLoad).toHaveBeenCalledWith(expect.anything(), PATH, ['from', 'to'], { from: 'Desde', to: 'Hasta' });
	});

	it('choosing another campaign in the form drops the dates of the one before, so the new one fills its own', async () => {
		expect(await redirected(`?previous=${MOTO}&campaign=${VERANO}&from=19/10/2026&to=28/11/2026`)).toMatchObject({ status: 303, location: `/admin/plataforma/${ORG}/conversion?campaign=${VERANO}` });
		expect(await redirected(`?previous=${MOTO}&campaign=${MOTO}&from=01/11/2026&to=28/11/2026`)).toMatchObject({
			status: 303,
			location: `/admin/plataforma/${ORG}/conversion?campaign=${MOTO}&from=01%2F11%2F2026&to=28%2F11%2F2026`
		});
		expect(adminListLoad).not.toHaveBeenCalled();
	});
});

describe('the conversion page (S3)', () => {
	it('shows the range in the form, the totals and the time to pay', () => {
		const html = renderPage({ result: report, error: null, filters: { from: '', to: '' } });
		expect(html).toMatch(/<h1[^>]*>Conversión<\/h1>/);
		expect(html).toMatch(/<input[^>]*id="from"[^>]*name="from"[^>]*value="30\/10\/2026"/);
		expect(html).toMatch(/<input[^>]*id="to"[^>]*name="to"[^>]*value="28\/11\/2026"/);
		const body = text(html);
		for (const card of ['Pedidos 5', 'Volvieron de Mercado Pago 2', 'Pagados 2', 'Abandonados 1', 'Conversión 40 %', 'Tiempo hasta pagar 6 min mediana · 9 min 12 s p90']) expect(body).toContain(card);
		expect(body).toContain('1 sin pagar tras intentarlo, 1 esperando el pago');
		expect(html).toContain(`href="/admin/plataforma/${ORG}"`);
	});

	it('has one accessible table per breakdown, with a bar for the conversion', () => {
		const html = renderPage({ result: report, error: null, filters: { from: '', to: '' } });
		const captions = [...html.matchAll(/<caption[^>]*>([^<]+)<\/caption>/g)].map((match) => match[1]);
		expect(captions).toEqual(['Por origen', 'Por app o navegador', 'Por dispositivo', 'Por provincia', 'Por hora del día', 'Por página']);
		const headers = [...html.matchAll(/<th scope="col"[^>]*>([^<]+)<\/th>/g)].map((match) => match[1]);
		expect(headers.slice(0, 6)).toEqual(['Origen', 'Pedidos', 'Volvieron de Mercado Pago', 'Pagados', 'Abandonados', 'Conversión']);
		expect(html).toMatch(/<th scope="row"[^>]*>Instagram \(navegador de la app\)<\/th>/);
		expect(html).toMatch(/<span class="bar[^"]*" style="width: 66.7%;?"><\/span>/);
		expect(text(html)).toContain('Celular 3 2 2 0 66,7 %');
		// The hours without orders show a dash, not a 0 %.
		expect(text(html)).toContain('13 h 0 0 0 0 —');
		expect(html).toContain('IP Geolocation by DB-IP');
		expect(text(html)).toContain('Las visitas no se cuentan');
		expect(text(html)).toContain('«Sin datos»');
	});

	it('says there are no orders in the range instead of empty tables', () => {
		const empty = {
			...report,
			totals: { created: 0, returned: 0, paid: 0, abandoned: 0, failed: 0, pending: 0, withoutContext: 0, conversion: null },
			timeToPay: { orders: 0, medianSeconds: null, p90Seconds: null },
			breakdowns: { origin: [], client: [], device: [], province: [], hour: hours.map((hour) => ({ ...hour, created: 0, returned: 0, paid: 0, abandoned: 0, conversion: null })), page: [] }
		};
		const html = renderPage({ result: empty, error: null, filters: { from: '', to: '' } });
		expect(text(html)).toContain('No hay pedidos creados entre el 30/10/2026 y el 28/11/2026.');
		expect(html).not.toContain('<caption');
	});

	it('shows a refused range over the form, without a report', () => {
		const html = renderPage({ result: null, error: 'El período puede tener hasta 366 días', filters: { from: '01/01/2025', to: '28/11/2026' } });
		expect(html).toMatch(/<p class="notice error[^"]*" role="alert">El período puede tener hasta 366 días<\/p>/);
		expect(html).toMatch(/<input[^>]*id="from"[^>]*value="01\/01\/2025"/);
		expect(html).not.toContain('<caption');
	});
});

describe('the conversion page by campaign (S6)', () => {
	const motoReport = { ...report, campaign: campaigns[1], defaultCampaignId: MOTO, range: { from: '2026-10-19', to: '2026-11-28' } };

	// Owner, 2026-11-29 (odd/tasks/showcase-video.md L5): the options were too long to fit; the name alone, the dates and status below.
	it('chooses the campaign by its name in a labelled selector, with «Todas las campañas», and shows the dates and status of the chosen one below', () => {
		const html = renderPage({ campaign: MOTO, result: motoReport, error: null, filters: { from: '', to: '' } });
		expect(html).toMatch(/<label for="campaign"[^>]*>Campaña<\/label>/);
		expect(html).toMatch(/<select[^>]*id="campaign"[^>]*name="campaign"/);
		const options = [...html.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map((match) => ({
			value: /value="([^"]*)"/.exec(match[1]!)?.[1],
			selected: /\bselected\b/.test(match[1]!),
			label: match[2]
		}));
		expect(options).toEqual([
			{ value: 'todas', selected: false, label: 'Todas las campañas' },
			{ value: VERANO, selected: false, label: 'Verano' },
			{ value: MOTO, selected: true, label: 'Moto 0 km' },
			{ value: BORRADOR, selected: false, label: 'Borrador' }
		]);
		expect(text(/<p class="hint[^"]*" id="campaign-hint"[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? '')).toBe(
			'Del 19/10/2026 al 28/11/2026 · Participaciones abiertas. Sin fechas, cuenta desde la apertura hasta el cierre (o hasta hoy).'
		);
		// The form remembers which campaign it showed, so a new choice drops the old campaign's dates.
		expect(html).toMatch(new RegExp(`<input type="hidden" name="previous" value="${MOTO}"`));
		// The dates stay editable and show the campaign's range.
		expect(html).toMatch(/<input[^>]*id="from"[^>]*name="from"[^>]*value="19\/10\/2026"/);
		expect(html).toMatch(/<input[^>]*id="to"[^>]*name="to"[^>]*value="28\/11\/2026"/);
		expect(text(html)).toContain('Taller Demo, campaña «Moto 0 km»: los pedidos de la campaña creados en el período');
	});

	it('has quick ranges as links that work without JavaScript and keep the campaign', () => {
		const html = renderPage({ campaign: MOTO, result: motoReport, error: null, filters: { from: '', to: '' } });
		expect(html).toMatch(/<nav[^>]*aria-label="Rangos rápidos"/);
		const base = `/admin/plataforma/${ORG}/conversion?campaign=${MOTO}`;
		expect(href(html, 'Toda la campaña')).toBe(base);
		expect(href(html, 'Hoy')).toBe(`${base}&from=28%2F11%2F2026&to=28%2F11%2F2026`);
		expect(href(html, 'Últimos 7 días')).toBe(`${base}&from=22%2F11%2F2026&to=28%2F11%2F2026`);
		expect(href(html, 'Últimos 30 días')).toBe(`${base}&from=30%2F10%2F2026&to=28%2F11%2F2026`);
		// Without dates in the address the whole campaign is what is shown.
		expect(html).toMatch(/<a[^>]*aria-current="true"[^>]*>Toda la campaña<\/a>/);
		expect(html.match(/aria-current="true"/g)).toHaveLength(1);
	});

	it('marks the quick range the dates match', () => {
		const html = renderPage({ campaign: MOTO, result: { ...motoReport, range: { from: '2026-11-22', to: '2026-11-28' } }, error: null, filters: { from: '22/11/2026', to: '28/11/2026' } });
		expect(html).toMatch(/<a[^>]*aria-current="true"[^>]*>Últimos 7 días<\/a>/);
		expect(html.match(/aria-current="true"/g)).toHaveLength(1);
	});

	// odd/tasks/owner-feedback-2026-11-29.md S1: the campaign, the dates and «Ver» share one row aligned at the
	// bottom of their fields; the campaign's hint goes under the whole row, then the quick ranges.
	it('lays the campaign, the dates and «Ver» on one row, with the hint under it and the quick ranges after', () => {
		const html = renderPage({ campaign: MOTO, result: motoReport, error: null, filters: { from: '', to: '' } });
		const form = /<form class="filters[^"]*" method="GET">[\s\S]*?<\/form>/.exec(html)?.[0] ?? '';
		const row = /<div class="filter-row[^"]*">([\s\S]*)<\/div>\s*(?:<!---->)?\s*<p class="hint[^"]*" id="campaign-hint">/.exec(form)?.[1] ?? '';
		for (const field of [/<select[^>]*id="campaign"/, /<input[^>]*id="from"/, /<input[^>]*id="to"/, /<button class="button secondary[^"]*">Ver<\/button>/]) expect(row).toMatch(field);
		expect(row).not.toContain('campaign-hint">');
		expect(form).toMatch(/<\/div>\s*(?:<!---->)?\s*<p class="hint[^"]*" id="campaign-hint">[\s\S]*?<\/p>\s*<\/form>/);
		expect(html.indexOf('aria-label="Rangos rápidos"')).toBeGreaterThan(html.indexOf('</form>'));
	});

	it('with «Todas las campañas» there is no «Toda la campaña», and the ranges keep «todas»', () => {
		const html = renderPage({ campaign: 'todas', result: report, error: null, filters: { from: '', to: '' } });
		expect(html).not.toContain('Toda la campaña');
		expect(html).toMatch(/<option[^>]*value="todas"[^>]*selected[^>]*>Todas las campañas<\/option>/);
		expect(href(html, 'Hoy')).toBe(`/admin/plataforma/${ORG}/conversion?campaign=todas&from=28%2F11%2F2026&to=28%2F11%2F2026`);
		expect(text(html)).toContain('Taller Demo: los pedidos creados en el período');
	});
});

describe('the organization’s platform page', () => {
	it('links to its conversion page', () => {
		const organization = {
			id: ORG,
			name: 'Taller Demo',
			slug: 'taller-demo',
			status: 'active',
			orderPrefix: 'TD',
			timezone: 'America/Argentina/Buenos_Aires',
			contact: {},
			social: {},
			domains: [],
			members: [],
			integrations: [],
			webhookUrl: `https://api.test/webhooks/mercadopago/${ORG}`,
			lastWebhook: null,
			theme: {}
		};
		const html = render(OrganizationPage, { props: { data: { organization }, form: null } as never }).body;
		expect(html).toMatch(new RegExp(`<a[^>]*href="/admin/plataforma/${ORG}/conversion"[^>]*>Conversión</a>`));
	});
});
