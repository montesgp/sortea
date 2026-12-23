import { describe, expect, it } from 'vitest';
import { documentSearch, normalizeDocument, payerIdentity } from '../src';

// odd/tasks/buyer-identity-dni.md S1, S2: a person is found by the 8 digits of their DNI, whether the
// document comes as DNI, CUIL or CUIT. An 11-digit CUIT or CUIL with a valid check digit and prefix 20,
// 23, 24 or 27 is that person's DNI (digits 3 to 10); a company's CUIT (30, 33, 34) stays a CUIT.

/** Built here, never written down: a valid CUIT literal would be someone's (scripts/publish-public.mjs). */
function cuit(body: string): string {
	const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
	const remainder = 11 - (weights.reduce((sum, weight, index) => sum + weight * Number(body[index]), 0) % 11);
	return body + (remainder === 11 ? 0 : remainder === 10 ? 9 : remainder);
}
/** The same number with a wrong check digit. */
const wrongDigit = (valid: string) => valid.slice(0, 10) + ((Number(valid[10]) + 1) % 10);
const dashed = (digits: string) => `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`;

describe('a person is their DNI (S2)', () => {
	it('a DNI is stored with 8 digits, a 7-digit one zero-padded', () => {
		expect(normalizeDocument('DNI', '30.123.456')).toEqual({ ok: true, type: 'DNI', number: '30123456' });
		expect(normalizeDocument('DNI', '1.234.567')).toEqual({ ok: true, type: 'DNI', number: '01234567' });
	});

	it('a CUIT or a CUIL with prefix 20, 23, 24 or 27 is the DNI in its digits 3 to 10', () => {
		for (const type of ['CUIT', 'CUIL'] as const) {
			for (const prefix of ['20', '23', '24', '27']) {
				const number = cuit(`${prefix}31444555`);
				expect(normalizeDocument(type, number), `${type} ${prefix}`).toEqual({ ok: true, type: 'DNI', number: '31444555' });
				expect(normalizeDocument(type, ` ${dashed(number)} `), `${type} ${prefix} dashed`).toEqual({ ok: true, type: 'DNI', number: '31444555' });
			}
			// The DNI inside keeps its leading zero: the same 8 digits a 7-digit DNI is stored with.
			expect(normalizeDocument(type, cuit('2001234567'))).toEqual({ ok: true, type: 'DNI', number: '01234567' });
		}
		// The made-up number of the identity tests.
		expect(normalizeDocument('CUIT', '20-12345678-6')).toEqual({ ok: true, type: 'DNI', number: '12345678' });
	});

	it("a company's CUIT, prefix 30, 33 or 34, stays a CUIT with its 11 digits", () => {
		for (const prefix of ['30', '33', '34']) {
			const number = cuit(`${prefix}71234567`);
			expect(normalizeDocument('CUIT', dashed(number)), prefix).toEqual({ ok: true, type: 'CUIT', number });
		}
	});

	it('a CUIT outside the person prefixes and a company CUIL keep their type and 11 digits', () => {
		const other = cuit('2112345678');
		const firm = cuit('3012345678');
		expect(normalizeDocument('CUIT', other)).toEqual({ ok: true, type: 'CUIT', number: other });
		expect(normalizeDocument('CUIL', firm)).toEqual({ ok: true, type: 'CUIL', number: firm });
		expect(normalizeDocument('PASSPORT', cuit('2012345678'))).toEqual({ ok: true, type: 'PASSPORT', number: cuit('2012345678') });
	});

	it('refuses an invalid check digit or format as before, person or company', () => {
		for (const type of ['CUIT', 'CUIL'] as const) {
			for (const body of ['2031444555', '2731444555', '3071234567']) {
				expect(normalizeDocument(type, wrongDigit(cuit(body))), `${type} ${body}`).toEqual({ ok: false, reason: 'invalid_check_digit' });
			}
			expect(normalizeDocument(type, '2031444555')).toEqual({ ok: false, reason: 'invalid_format' });
			expect(normalizeDocument(type, ' ')).toEqual({ ok: false, reason: 'empty' });
		}
	});

	it('leaves a passport and the Mercado Pago payer id as they were', () => {
		expect(normalizeDocument('PASSPORT', 'aaa 123456')).toEqual({ ok: true, type: 'PASSPORT', number: 'AAA123456' });
		expect(normalizeDocument('MP_PAYER', ' 20123456786 ')).toEqual({ ok: true, type: 'MP_PAYER', number: '20123456786' });
	});
});

describe("Mercado Pago's payer is the same person (S2)", () => {
	it('a payer identified by DNI, CUIT or CUIL of a person is their DNI', () => {
		const id = '987654321';
		expect(payerIdentity({ id, identification: { type: 'DNI', number: '31.444.555' } })).toEqual({ type: 'DNI', number: '31444555' });
		expect(payerIdentity({ id, identification: { type: 'CUIL', number: dashed(cuit('2731444555')) } })).toEqual({ type: 'DNI', number: '31444555' });
		expect(payerIdentity({ id, identification: { type: 'cuit', number: cuit('2031444555') } })).toEqual({ type: 'DNI', number: '31444555' });
	});

	it("a company's CUIT stays a CUIT; an invalid one still falls back to the payer id", () => {
		const company = cuit('3071234567');
		expect(payerIdentity({ id: '1', identification: { type: 'CUIT', number: company } })).toEqual({ type: 'CUIT', number: company });
		expect(payerIdentity({ id: '1', identification: { type: 'CUIL', number: wrongDigit(cuit('2031444555')) } })).toEqual({ type: 'MP_PAYER', number: '1' });
	});
});

describe('the back-office search by document (S2)', () => {
	it("a person's CUIT or CUIL finds their DNI", () => {
		for (const prefix of ['20', '23', '24', '27']) {
			const number = cuit(`${prefix}31444555`);
			expect(documentSearch(number), prefix).toEqual([{ type: 'DNI', number: '31444555' }]);
			expect(documentSearch(dashed(number)), `${prefix} dashed`).toEqual([{ type: 'DNI', number: '31444555' }]);
		}
	});

	it("a company's CUIT finds only that CUIT, as it is stored", () => {
		const company = cuit('3071234567');
		expect(documentSearch(dashed(company))).toEqual([
			{ type: 'CUIT', number: company },
			{ type: 'CUIL', number: company }
		]);
	});

	it('a DNI and anything else read as before', () => {
		expect(documentSearch('3.100.001')).toEqual([{ type: 'DNI', number: '03100001' }]);
		expect(documentSearch(wrongDigit(cuit('2031444555')))).toEqual([]);
		expect(documentSearch('Ana')).toEqual([]);
	});
});
