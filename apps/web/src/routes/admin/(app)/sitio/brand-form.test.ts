import { cmsBlockKeys } from '@sortea/domain';
import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';

// odd/tasks/link-page.md S4: the brand block edits the link page's optional subtitle.

const page = { url: new URL('https://tienda.test/admin/sitio?tab=marca') };
vi.mock('$app/state', () => ({ page }));

const SitePage = (await import('./+page.svelte')).default;

const brand = { logo: null, logoAlt: 'Taller Demo', tagline: 'Motos clásicas', linksSubtitle: 'Motos con historia' };
const blocks = cmsBlockKeys.map((key) => ({ key, version: 1, published: key === 'brand' ? brand : null, publishedAt: null, draft: null, draftUpdatedAt: null, revisions: [] }));

describe('brand block form (S4)', () => {
	it('has an optional "Subtítulo de la página de enlaces" field with the published value and its hint', () => {
		const html = render(SitePage, {
			props: { data: { session: { organization: { timezone: 'America/Argentina/Buenos_Aires' } }, blocks, media: [], faqs: [], products: null, legal: { termsVersion: '1', privacyVersion: '1' } }, form: null } as never
		}).body;
		expect(html).toContain('<label for="linksSubtitle">Subtítulo de la página de enlaces</label>');
		const input = /<input id="linksSubtitle"[^>]*>/.exec(html)?.[0] ?? '';
		expect(input).toContain('name="linksSubtitle"');
		expect(input).toContain('maxlength="160"');
		expect(input).toContain('value="Motos con historia"');
		expect(input).not.toContain('required');
		expect(html).toContain('Aparece debajo del nombre en /enlaces. Sin completar, se usa la bajada.');
	});
});
