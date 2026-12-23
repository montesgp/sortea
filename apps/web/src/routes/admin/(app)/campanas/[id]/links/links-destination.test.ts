import { render } from 'svelte/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// odd/tasks/sorteo-route.md S3: each tracking link chooses where it lands, "Inicio" by default,
// "Enlaces" or "Sorteo"; the list says it and the copied address follows it.
const adminApi = vi.fn();
const adminLoad = vi.fn();
vi.mock('#lib/server/admin.js', () => ({
	adminApi: (...args: unknown[]) => adminApi(...args),
	adminLoad: (...args: unknown[]) => adminLoad(...args)
}));

const { actions } = await import('./+page.server');
const LinksPage = (await import('./+page.svelte')).default;

const text = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const campaignId = '11111111-1111-4111-8111-111111111111';
const link = (id: string, destination: string, path: string) => ({
	id,
	name: `Reel ${destination}`,
	channel: 'instagram',
	note: null,
	code: `${destination.slice(0, 4).padEnd(4, 'x')}2345`,
	destination,
	url: `https://taller.example${path}?src=${destination.slice(0, 4).padEnd(4, 'x')}2345`,
	createdAt: '2026-11-20T12:00:00.000Z',
	archivedAt: null
});
const board = {
	campaign: { id: campaignId, title: 'Moto 0 km', status: 'open', closesAt: '2026-12-01T15:00:00.000Z', timezone: 'America/Argentina/Buenos_Aires', takesTouches: true },
	links: [link('a', 'raffle', '/sorteo'), link('b', 'home', '/')]
};

const page = (form: unknown = null) => render(LinksPage, { props: { data: { session: { permissions: [] }, board }, form } as never }).body;
const options = (select: string) => [...select.matchAll(/<option ([^>]*)>([\s\S]*?)<\/option>/g)].map((match) => ({ value: /value="([^"]*)"/.exec(match[1]!)?.[1], label: text(match[2]!), selected: /\bselected\b/.test(match[1]!) }));

function event(fields: Record<string, string>) {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) body.set(key, value);
	return { params: { id: campaignId }, request: new Request('https://taller.example/admin', { method: 'POST', body }) } as never;
}

beforeEach(() => adminApi.mockReset());

describe('where a link lands in the back office (S3)', () => {
	it('offers "Dónde llega" on the new link form, "Inicio" by default', () => {
		const html = page();
		const create = /<form method="POST" action="\?\/create"[^>]*>([\s\S]*?)<\/form>/.exec(html)![1]!;
		expect(create).toMatch(/<label for="link-destination">Dónde llega<\/label>/);
		const select = /<select id="link-destination" name="destination"[^>]*>([\s\S]*?)<\/select>/.exec(create)![1]!;
		expect(options(select)).toEqual([
			{ value: 'home', label: 'Inicio', selected: true },
			{ value: 'links', label: 'Enlaces', selected: false },
			{ value: 'raffle', label: 'Sorteo', selected: false }
		]);
	});

	it('keeps the chosen destination when the API refuses the new link', () => {
		const html = page({ target: 'create', ok: false, message: 'x', values: { name: 'Reel', channel: 'tiktok', note: '', destination: 'raffle' } });
		const select = /<select id="link-destination"[^>]*>([\s\S]*?)<\/select>/.exec(html)![1]!;
		expect(options(select).find((option) => option.selected)?.value).toBe('raffle');
	});

	it('shows where each link lands, copies its address and lets it change', () => {
		const html = page();
		const items = [...html.matchAll(/<li aria-label="([^"]*)"[^>]*>([\s\S]*?)<\/li>/g)].map((match) => ({ name: match[1], body: match[2]! }));
		const raffle = items.find((item) => item.name === 'Reel raffle')!.body;
		expect(text(raffle)).toContain('Llega a Sorteo');
		expect(raffle).toContain('value="https://taller.example/sorteo?src=raff2345"');
		const change = /<form method="POST" action="\?\/destination"[^>]*>([\s\S]*?)<\/form>/.exec(raffle)![1]!;
		expect(change).toContain('<input type="hidden" name="linkId" value="a"');
		expect(options(/<select[^>]*name="destination"[^>]*>([\s\S]*?)<\/select>/.exec(change)![1]!).find((option) => option.selected)?.value).toBe('raffle');
		expect(text(change)).toContain('Cambiar destino');
		expect(text(items.find((item) => item.name === 'Reel home')!.body)).toContain('Llega a Inicio');
	});

	it('sends the destination when creating a link', async () => {
		adminApi.mockResolvedValue({ ok: true, status: 201, data: { link: link('c', 'links', '/enlaces') } });
		const result = await actions.create!(event({ name: 'Reel', channel: 'instagram', note: '', destination: 'links' }));
		expect(adminApi).toHaveBeenCalledWith(expect.anything(), `/admin/campaigns/${campaignId}/tracking-links`, {
			method: 'POST',
			body: { name: 'Reel', channel: 'instagram', note: undefined, destination: 'links' }
		});
		expect(result).toMatchObject({ target: 'create', ok: true, message: 'Link creado: https://taller.example/enlaces?src=link2345' });
	});

	it('changes where a link lands and reports a refusal', async () => {
		adminApi.mockResolvedValue({ ok: true, status: 200, data: { link: link('a', 'links', '/enlaces') } });
		const result = await actions.destination!(event({ linkId: 'a', destination: 'links' }));
		expect(adminApi).toHaveBeenCalledWith(expect.anything(), `/admin/campaigns/${campaignId}/tracking-links/a`, { method: 'PATCH', body: { destination: 'links' } });
		expect(result).toMatchObject({ target: 'destination', ok: true, message: 'Ahora llega a Enlaces: https://taller.example/enlaces?src=link2345' });

		adminApi.mockResolvedValue({ ok: false, status: 409, code: 'link_archived', message: 'El link está archivado: ya no suma visitas nuevas' });
		expect(await actions.destination!(event({ linkId: 'a', destination: 'links' }))).toMatchObject({
			status: 409,
			data: { target: 'destination', ok: false, message: 'El link está archivado: ya no suma visitas nuevas' }
		});
	});
});
