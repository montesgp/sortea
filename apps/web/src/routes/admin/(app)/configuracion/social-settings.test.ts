import { render } from 'svelte/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// odd/tasks/link-page.md S3: the organization sets its YouTube Shorts link in
// Configuración like the other networks, right after YouTube.

const adminApi = vi.fn();
vi.mock('#lib/server/admin.js', () => ({ adminApi: (...args: unknown[]) => adminApi(...args), adminLoad: vi.fn() }));
vi.mock('#lib/server/site.js', () => ({ invalidateSite: vi.fn() }));

const { actions } = await import('./+page.server');
const SettingsPage = (await import('./+page.svelte')).default;

const shorts = 'https://www.youtube.com/@TallerDemoEjemplo/shorts';

function socialEvent(fields: Record<string, string>) {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) body.set(key, value);
	return { url: new URL('https://tienda.test/admin/configuracion'), request: new Request('https://tienda.test/admin/configuracion?/social', { method: 'POST', body }) } as never;
}

const renderPage = (form: Record<string, unknown> | null = null, social: Record<string, string> = {}) =>
	render(SettingsPage, { props: { data: { settings: { contact: {}, social } }, form } as never }).body;

beforeEach(() => adminApi.mockReset());

describe('social networks in Configuración (S3)', () => {
	it('lists YouTube Shorts right after YouTube, with its placeholder and the saved link', () => {
		const html = renderPage(null, { youtubeShorts: shorts });
		const labels = [...html.matchAll(/<label for="social-([^"]+)">([^<]+)<\/label>/g)].map((match) => match[2]);
		expect(labels).toEqual(['Instagram', 'TikTok', 'YouTube', 'YouTube Shorts', 'Facebook']);
		expect(html).toMatch(/<input id="social-youtubeShorts" name="youtubeShorts" type="url"[^>]*placeholder="https:\/\/www\.youtube\.com\/@tu-canal\/shorts"/);
		expect(html).toContain(`value="${shorts}"`);
	});

	it('sends the YouTube Shorts link with the other networks', async () => {
		adminApi.mockResolvedValue({ ok: true, status: 200, data: { social: { youtubeShorts: shorts } } });
		const result = await actions.social!(socialEvent({ youtubeShorts: ` ${shorts} ` }));
		expect(adminApi).toHaveBeenCalledWith(expect.anything(), '/admin/settings/social', {
			method: 'PUT',
			body: { instagram: '', tiktok: '', youtube: '', youtubeShorts: shorts, facebook: '' }
		});
		expect(result).toMatchObject({ social: { ok: true, message: 'Redes guardadas' } });
	});

	it('marks a refused YouTube Shorts link under its field', async () => {
		const message = 'Pegá el enlace completo de tu perfil de YouTube Shorts, empezando por https://';
		adminApi.mockResolvedValue({ ok: false, status: 400, code: 'validation', message: 'Datos inválidos', details: { fieldErrors: { youtubeShorts: [message] } } });
		const result = (await actions.social!(socialEvent({ youtubeShorts: 'https://www.tiktok.com/@x' }))) as { status: number; data: Record<string, unknown> };
		expect(result.status).toBe(400);
		expect(result.data).toMatchObject({ social: { ok: false, message: 'Revisá los enlaces marcados', errors: { youtubeShorts: message } } });
		const html = renderPage(result.data);
		expect(html).toContain(`<p class="error" id="social-youtubeShorts-error">${message}</p>`);
		expect(html).toContain('value="https://www.tiktok.com/@x"');
	});
});
