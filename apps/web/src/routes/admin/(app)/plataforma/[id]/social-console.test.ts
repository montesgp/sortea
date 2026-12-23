import { render } from 'svelte/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// odd/tasks/link-page.md S3: platform staff set an organization's YouTube Shorts
// link from the console, like the other networks.

const adminApi = vi.fn();
const page = { url: new URL('https://consola.test/admin/plataforma/org?tab=contacto') };
vi.mock('#lib/server/admin.js', () => ({ adminApi: (...args: unknown[]) => adminApi(...args), adminLoad: vi.fn() }));
vi.mock('#lib/server/site.js', () => ({ invalidateSite: vi.fn() }));
vi.mock('$app/state', () => ({ page }));

const { actions } = await import('./+page.server');
const OrganizationPage = (await import('./+page.svelte')).default;

const ORG = '6f1d2c3b-4a5e-4f60-8a71-92b3c4d5e6f7';
const shorts = 'https://www.youtube.com/@TallerDemoEjemplo/shorts';
const organization = {
	id: ORG,
	name: 'Taller Demo',
	slug: 'taller-demo',
	status: 'active',
	orderPrefix: 'TD',
	timezone: 'America/Argentina/Buenos_Aires',
	contact: {},
	social: { youtubeShorts: shorts },
	domains: [],
	members: [],
	integrations: [],
	webhookUrl: `https://api.test/webhooks/mercadopago/${ORG}`,
	lastWebhook: null,
	theme: {}
};

function socialEvent(fields: Record<string, string>) {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) body.set(key, value);
	return {
		params: { id: ORG },
		url: new URL(`https://consola.test/admin/plataforma/${ORG}?tab=contacto`),
		request: new Request(`https://consola.test/admin/plataforma/${ORG}?tab=contacto&/social`, { method: 'POST', body })
	} as never;
}

beforeEach(() => adminApi.mockReset());

describe('social networks in the platform console (S3)', () => {
	it('lists YouTube Shorts right after YouTube with the saved link', () => {
		const html = render(OrganizationPage, { props: { data: { organization }, form: null } as never }).body;
		const labels = [...html.matchAll(/<label for="social-([^"]+)">([^<]+)<\/label>/g)].map((match) => match[2]);
		expect(labels).toEqual(['Instagram', 'TikTok', 'YouTube', 'YouTube Shorts', 'Facebook']);
		expect(html).toMatch(new RegExp(`<input id="social-youtubeShorts" name="youtubeShorts"[^>]*value="${shorts}"`));
	});

	it('sends the YouTube Shorts link with the other networks and shows a refusal', async () => {
		adminApi.mockResolvedValue({ ok: true, status: 200, data: organization });
		expect(await actions.social!(socialEvent({ youtubeShorts: shorts }))).toEqual({ action: 'social', ok: true, message: 'Redes guardadas' });
		expect(adminApi).toHaveBeenCalledWith(expect.anything(), `/platform/organizations/${ORG}/social`, {
			method: 'PUT',
			body: { instagram: '', tiktok: '', youtube: '', youtubeShorts: shorts, facebook: '' }
		});

		const message = 'Pegá el enlace completo de tu perfil de YouTube Shorts, empezando por https://';
		adminApi.mockResolvedValue({ ok: false, status: 400, code: 'validation', message: 'Datos inválidos', details: { fieldErrors: { youtubeShorts: [message] } } });
		const refused = (await actions.social!(socialEvent({ youtubeShorts: 'https://www.tiktok.com/@x' }))) as { status: number; data: unknown };
		expect([refused.status, refused.data]).toEqual([400, { action: 'social', ok: false, message }]);
	});
});
