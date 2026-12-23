import { describe, expect, it } from 'vitest';
import { buyerSchema, documentTypes, identityTypes, lookupStartSchema, normalizeDocument, ofPaidOrder, orderOriginLabels, orderOrigins, payerIdentity, payerIdentitySchema } from '../src';

// odd/tasks/direct-raffle-checkout.md S5, S7: a direct order's buyer is identified from Mercado
// Pago's payer, by CUIL next to DNI and CUIT, or by the payer id when Mercado Pago gives no
// document. The checkout and Consultar forms keep offering only the types they offer today.

const buyer = {
	documentType: 'DNI',
	documentNumber: '30123456',
	firstName: 'Juana',
	lastName: 'Pérez',
	email: 'juana@example.com',
	phone: '+54 9 11 2345-6789',
	province: 'Córdoba',
	city: 'Río Cuarto'
};

describe('identities from Mercado Pago (S5)', () => {
	// odd/tasks/buyer-identity-dni.md S2: a person's CUIL, like their CUIT, is stored as their DNI.
	it('normalizes a CUIL like a CUIT: 11 digits without separators and a valid check digit', () => {
		expect(normalizeDocument('CUIL', '20-12345678-6')).toEqual({ ok: true, type: 'DNI', number: '12345678' });
		expect(normalizeDocument('CUIL', ' 20.12345678.6 ')).toEqual({ ok: true, type: 'DNI', number: '12345678' });
		expect(normalizeDocument('CUIL', '20-12345678-5')).toEqual({ ok: false, reason: 'invalid_check_digit' });
		expect(normalizeDocument('CUIL', '2012345678')).toEqual({ ok: false, reason: 'invalid_format' });
		expect(normalizeDocument('CUIL', '')).toEqual({ ok: false, reason: 'empty' });
	});

	it('normalizes a Mercado Pago payer id: digits only, up to 20', () => {
		expect(normalizeDocument('MP_PAYER', ' 123456789 ')).toEqual({ ok: true, type: 'MP_PAYER', number: '123456789' });
		expect(normalizeDocument('MP_PAYER', '1'.repeat(20))).toEqual({ ok: true, type: 'MP_PAYER', number: '1'.repeat(20) });
		expect(normalizeDocument('MP_PAYER', '1'.repeat(21))).toEqual({ ok: false, reason: 'invalid_format' });
		expect(normalizeDocument('MP_PAYER', '12-34')).toEqual({ ok: false, reason: 'invalid_format' });
		expect(normalizeDocument('MP_PAYER', 'abc')).toEqual({ ok: false, reason: 'invalid_format' });
		expect(normalizeDocument('MP_PAYER', '   ')).toEqual({ ok: false, reason: 'empty' });
	});

	it('keeps the rules of the form types', () => {
		expect(normalizeDocument('DNI', '30.123.456')).toEqual({ ok: true, type: 'DNI', number: '30123456' });
		expect(normalizeDocument('CUIT', '20-12345678-6')).toEqual({ ok: true, type: 'DNI', number: '12345678' });
		expect(normalizeDocument('PASSPORT', 'aaa 123456')).toEqual({ ok: true, type: 'PASSPORT', number: 'AAA123456' });
	});

	it('stores every type, form and Mercado Pago ones, in that order', () => {
		expect(documentTypes).toEqual(['DNI', 'CUIT', 'PASSPORT']);
		expect(identityTypes).toEqual(['DNI', 'CUIT', 'PASSPORT', 'CUIL', 'MP_PAYER']);
	});

	it('accepts a payer identity of the Mercado Pago types only', () => {
		for (const type of ['DNI', 'CUIT', 'CUIL', 'MP_PAYER']) {
			expect(payerIdentitySchema.safeParse({ type, number: '20123456786' }).success, type).toBe(true);
		}
		expect(payerIdentitySchema.safeParse({ type: 'PASSPORT', number: 'AAA123456' }).success).toBe(false);
		expect(payerIdentitySchema.safeParse({ type: 'DNI', number: '' }).success).toBe(false);
	});

	it('the buyer form and Consultar still refuse the Mercado Pago types', () => {
		for (const documentType of ['CUIL', 'MP_PAYER']) {
			expect(buyerSchema.safeParse({ ...buyer, documentType, documentNumber: '20123456786' }).success, documentType).toBe(false);
			expect(lookupStartSchema.safeParse({ documentType, documentNumber: '20123456786' }).success, documentType).toBe(false);
		}
		expect(buyerSchema.safeParse(buyer).success).toBe(true);
	});
});

describe('order origin (S7)', () => {
	it('names the cart, the direct link and, since odd/tasks/checkout-insights.md S1, the chance selection', () => {
		expect(orderOrigins).toEqual(['cart', 'direct_link', 'raffle_picker']);
		expect(orderOriginLabels).toEqual({ cart: 'Carrito', direct_link: 'Enlace directo', raffle_picker: 'Selección de chances' });
	});
});

describe('the buyer of a paid order (S5)', () => {
	it('is always there: a missing one is a broken invariant', () => {
		const buyer = { firstName: 'Juana' };
		expect(ofPaidOrder(buyer)).toBe(buyer);
		expect(ofPaidOrder('contact-id')).toBe('contact-id');
		expect(() => ofPaidOrder(null)).toThrow('A paid order has no buyer or contact');
	});
});

describe('the identity of a direct-link payer (S5, L4, L6)', () => {
	const none = { id: null, identification: null };

	it('is its DNI, CUIT or CUIL, normalized, whatever the case of the type', () => {
		expect(payerIdentity({ id: '123', identification: { type: 'DNI', number: '30.123.456' } })).toEqual({ type: 'DNI', number: '30123456' });
		// A person's CUIL or CUIT is their DNI (odd/tasks/buyer-identity-dni.md S2).
		expect(payerIdentity({ id: '123', identification: { type: 'cuil', number: '20-12345678-6' } })).toEqual({ type: 'DNI', number: '12345678' });
		expect(payerIdentity({ ...none, identification: { type: ' CUIT ', number: '20123456786' } })).toEqual({ type: 'DNI', number: '12345678' });
	});

	it('else its Mercado Pago payer id: an invalid document or another type is ignored', () => {
		for (const identification of [null, { type: 'DNI', number: '12' }, { type: 'CUIL', number: '20-12345678-5' }, { type: 'CI', number: '30123456' }, { type: 'MP_PAYER', number: '999' }, { type: 'PASSPORT', number: 'AAA123456' }]) {
			expect(payerIdentity({ id: ' 987654321 ', identification }), JSON.stringify(identification)).toEqual({ type: 'MP_PAYER', number: '987654321' });
		}
	});

	it('is none without a usable document or payer id', () => {
		expect(payerIdentity(none)).toBeNull();
		expect(payerIdentity({ id: 'not-a-number', identification: { type: 'DNI', number: 'x' } })).toBeNull();
	});
});
