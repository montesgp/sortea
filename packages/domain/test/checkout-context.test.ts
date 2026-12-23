import { describe, expect, it } from 'vitest';
import {
	checkoutContextInputSchema,
	checkoutPageLabels,
	deviceTypeLabels,
	directOrderRequestSchema,
	checkoutRequestSchema,
	inAppLabels,
	isDirectOrigin,
	orderOriginLabels,
	orderOrigins,
	returnRecordSchema
} from '../src';

/**
 * The origin of /sorteo purchases and the purchase context (odd/tasks/checkout-insights.md S1, S2):
 * "Selección de chances" behaves like "Enlace directo", and a context the web sends is bounded and
 * never fails a checkout.
 */
describe('order origins (S1)', () => {
	it('adds «Selección de chances» and keeps the two others', () => {
		expect(orderOrigins).toEqual(['cart', 'direct_link', 'raffle_picker']);
		expect(orderOriginLabels).toEqual({ cart: 'Carrito', direct_link: 'Enlace directo', raffle_picker: 'Selección de chances' });
	});

	it('treats the chance selection like the direct link: buyerless, buyer from Mercado Pago', () => {
		expect(isDirectOrigin('direct_link')).toBe(true);
		expect(isDirectOrigin('raffle_picker')).toBe(true);
		expect(isDirectOrigin('cart')).toBe(false);
	});
});

describe('purchase context input (S2)', () => {
	it('keeps a well formed context', () => {
		expect(checkoutContextInputSchema.parse({ page: 'sorteo', referrerHost: 'L.Instagram.com', secondsOnPage: 42, userAgent: 'Mozilla/5.0' })).toEqual({
			page: 'sorteo',
			referrerHost: 'l.instagram.com',
			secondsOnPage: 42,
			userAgent: 'Mozilla/5.0'
		});
	});

	it('drops what is malformed or out of bounds field by field, never the whole context', () => {
		expect(checkoutContextInputSchema.parse({ page: 'checkout', referrerHost: 'https://evil.test/path', secondsOnPage: 86_401, userAgent: 7 })).toEqual({
			page: 'checkout',
			referrerHost: null,
			secondsOnPage: null,
			userAgent: null
		});
		expect(checkoutContextInputSchema.parse({ page: 'enlaces', secondsOnPage: -1 })).toMatchObject({ secondsOnPage: null });
		expect(checkoutContextInputSchema.parse({ page: 'enlaces', secondsOnPage: 0 })).toMatchObject({ secondsOnPage: 0 });
		expect(checkoutContextInputSchema.parse({ page: 'enlaces', secondsOnPage: 86_400 })).toMatchObject({ secondsOnPage: 86_400 });
		expect(checkoutContextInputSchema.parse({ page: 'enlaces', secondsOnPage: 1.5 })).toMatchObject({ secondsOnPage: null });
	});

	it('truncates the user agent to 512 characters', () => {
		const parsed = checkoutContextInputSchema.parse({ page: 'enlaces', userAgent: 'a'.repeat(600) });
		expect(parsed.userAgent).toHaveLength(512);
	});

	it('a malformed context is dropped from the order requests, which still parse', () => {
		expect(directOrderRequestSchema.parse({ context: { page: 'otra' } })).toMatchObject({ context: undefined });
		expect(directOrderRequestSchema.parse({ context: 'x' })).toMatchObject({ context: undefined });
		expect(directOrderRequestSchema.parse({ context: { page: 'sorteo', secondsOnPage: 3 } }).context).toEqual({
			page: 'sorteo',
			referrerHost: null,
			secondsOnPage: 3,
			userAgent: null
		});
		const cart = checkoutRequestSchema.safeParse({
			lines: [{ variantId: '00000000-0000-4000-8000-000000000001', quantity: 1 }],
			buyer: { documentType: 'DNI', documentNumber: '30123456', firstName: 'Juana', lastName: 'Pérez', email: 'juana@example.com', phone: '+54 9 11 2345-6789', province: 'Córdoba', city: 'Río Cuarto' },
			delivery: { method: 'digital' },
			consents: { terms: true, privacy: true, marketingEmail: false },
			context: { page: 1 }
		});
		expect(cart.success).toBe(true);
		expect(cart.data?.context).toBeUndefined();
	});
});

describe('return from Mercado Pago (S2)', () => {
	const receipt = { reference: 'TD-ABC123', accessCode: 'ABCDEFGHJK' };
	it('needs the receipt and keeps a plain status', () => {
		expect(returnRecordSchema.parse({ ...receipt, status: 'approved' })).toEqual({ ...receipt, status: 'approved' });
		expect(returnRecordSchema.parse({ ...receipt })).toEqual({ ...receipt, status: null });
		expect(returnRecordSchema.parse({ ...receipt, status: '<script>' })).toEqual({ ...receipt, status: null });
		expect(returnRecordSchema.safeParse({ reference: receipt.reference }).success).toBe(false);
	});
});

describe('labels (es-AR)', () => {
	it('names every page, app and device', () => {
		expect(checkoutPageLabels).toEqual({ enlaces: '/enlaces', sorteo: '/sorteo', checkout: 'Checkout del carrito' });
		expect(inAppLabels).toEqual({ instagram: 'Instagram', facebook: 'Facebook', messenger: 'Messenger', tiktok: 'TikTok', whatsapp: 'WhatsApp', other: 'Otra app' });
		expect(deviceTypeLabels).toEqual({ mobile: 'Celular', tablet: 'Tablet', desktop: 'Computadora' });
	});
});
