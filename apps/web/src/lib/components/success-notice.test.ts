import { createRawSnippet, type Component } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import SuccessNotice from './SuccessNotice.svelte';

// odd/tasks/owner-feedback-2026-11-29.md S3: every success notice of the site and the admin can be closed.
// Without JavaScript the button does nothing and the notice simply stays.

const children = (html: string) => createRawSnippet(() => ({ render: () => html }));
const notice = (props: Record<string, unknown>) => render(SuccessNotice as Component, { props: props as never }).body.replace(/<!--[\s\S]*?-->/g, '');

describe('SuccessNotice', () => {
	it('renders the success notice with its message and role', () => {
		const body = notice({ children: children('<span>Pedido TD-ABC123 eliminado.</span>') });
		expect(body).toMatch(/^<div class="notice ok dismissible" role="status">/);
		expect(body).toContain('<span>Pedido TD-ABC123 eliminado.</span>');
	});

	it('has a focusable close button named «Cerrar aviso» with an × icon', () => {
		const body = notice({ children: children('<span>Nombre guardado.</span>') });
		const button = /<button[^>]*>[\s\S]*?<\/button>/.exec(body)?.[0] ?? '';
		expect(button).toMatch(/type="button"/);
		expect(button).toMatch(/class="notice-close"/);
		expect(button).toMatch(/aria-label="Cerrar aviso"/);
		expect(button).not.toMatch(/tabindex="-1"|disabled/);
		expect(button).toMatch(/<span aria-hidden="true">×<\/span>/);
	});

	it('keeps an extra class and can go without a role, like the static notices', () => {
		const body = notice({ class: 'ready', role: null, children: children('<p>Listo.</p>') });
		expect(body).toMatch(/^<div class="notice ok dismissible ready">/);
		expect(body).toContain('<p>Listo.</p>');
	});
});
