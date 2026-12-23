import { readFileSync } from 'node:fs';
import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import PickerReturnHelp from './PickerReturnHelp.svelte';
import RaffleButton from './RaffleButton.svelte';

// odd/tasks/picker-return-help.md S1: back on /sorteo or /enlaces without having paid, the buyer gets help below the
// button: update the Mercado Pago app and tap again, and, when the site has a WhatsApp, the chat with the order's
// reference. Screen readers hear it (status region). The page renders without it: it appears only after a return,
// which only the browser can see (e2e/picker-return.e2e.ts), so without JavaScript nothing changes.

const text = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const children = createRawSnippet(() => ({ render: () => '<span>Pagar en Mercado Pago</span>' }));
const button = (props: Record<string, unknown>) => render(RaffleButton, { props: { direct: true, children, ...props } as never }).body;
const help = (props: Record<string, unknown>) => render(PickerReturnHelp, { props: props as never }).body;

const heading = '¿No se abrió Mercado Pago?';
const update = 'Si tenés la app de Mercado Pago, actualizala desde la tienda de tu teléfono y volvé a tocar «Pagar en Mercado Pago».';
const human = 'Si sigue sin abrir, escribinos por WhatsApp y te ayudamos a completar la compra.';

describe('the help on the way back (S1)', () => {
	it('names the update and the retry and, with a WhatsApp, the chat with the reference in the message', () => {
		const html = help({ whatsapp: '5493584000000', reference: 'TD-ABC12345' });
		expect(text(html)).toBe(`${heading} ${update} ${human} Escribinos por WhatsApp`);
		const link = /<a [^>]*>Escribinos por WhatsApp<\/a>/.exec(html)?.[0] ?? '';
		expect(link).toContain(`href="https://wa.me/5493584000000?text=${encodeURIComponent('Hola, no pude pagar mi compra TD-ABC12345 en Mercado Pago').replace(/&/g, '&amp;')}"`);
		expect(link).toContain('target="_blank"');
		expect(link).toContain('rel="noopener"');
	});

	it('writes the message without a reference while it is not known', () => {
		const html = help({ whatsapp: '5493584000000', reference: null });
		expect(html).toContain(`href="https://wa.me/5493584000000?text=${encodeURIComponent('Hola, no pude pagar mi compra en Mercado Pago')}"`);
	});

	it('without a WhatsApp leaves out the chat line and the link', () => {
		for (const whatsapp of [undefined, null, '']) {
			const html = help({ whatsapp, reference: 'TD-ABC12345' });
			expect(text(html)).toBe(`${heading} ${update}`);
			expect(html).not.toContain('wa.me');
		}
	});

	it('names the button of the page it is on: /enlaces taps «Participá del sorteo»', () => {
		const html = help({ whatsapp: null, reference: null, action: 'Participá del sorteo' });
		expect(text(html)).toBe(`${heading} Si tenés la app de Mercado Pago, actualizala desde la tienda de tu teléfono y volvé a tocar «Participá del sorteo».`);
	});

	it('uses the theme tokens', () => {
		const source = readFileSync(new URL('./PickerReturnHelp.svelte', import.meta.url), 'utf8');
		for (const token of ['var(--surface)', 'var(--accent)', 'var(--text)']) expect(source, token).toContain(token);
	});
});

describe('the raffle button before a return (S1)', () => {
	it('renders an empty status region below the button, so the help is announced when it appears', () => {
		const html = button({ whatsapp: '5493584000000' });
		const region = /<div class="return-help[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(html);
		expect(region, 'status region').not.toBeNull();
		expect(region![0]).toContain('role="status"');
		expect(text(region![1]!)).toBe('');
		expect(html.indexOf('return-help')).toBeGreaterThan(html.indexOf('</form>'));
		expect(text(html)).not.toContain(heading);
	});

	it('with the shop it is a plain link, without the help', () => {
		const html = button({ direct: false, whatsapp: '5493584000000' });
		expect(html).not.toContain('return-help');
		expect(html).toMatch(/<a href="\/tienda"/);
	});
});
