import { describe, expect, it } from 'vitest';
import { documentSearch } from '../src';

// odd/tasks/direct-raffle-checkout.md S12: the back-office orders search reads a DNI, CUIT or CUIL
// as typed (dots, dashes and spaces ignored) and looks it up as it is stored.

describe('a search term read as a document (S12)', () => {
	it('reads 7 or 8 digits as a DNI, stored with 8 digits', () => {
		for (const term of ['31.000.001', '31000001', '31-000-001', ' 31 000 001 ']) expect(documentSearch(term)).toEqual([{ type: 'DNI', number: '31000001' }]);
		expect(documentSearch('3.100.001')).toEqual([{ type: 'DNI', number: '03100001' }]);
	});

	// A person's CUIT or CUIL is stored as their DNI (odd/tasks/buyer-identity-dni.md S2).
	it("reads 11 digits with a valid check digit as a CUIT or a CUIL, a person's being their DNI", () => {
		expect(documentSearch('20-12345678-6')).toEqual([{ type: 'DNI', number: '12345678' }]);
		expect(documentSearch('20123456786')).toEqual([{ type: 'DNI', number: '12345678' }]);
		expect(documentSearch('20123456787')).toEqual([]);
	});

	it('is no document when it has letters or another length', () => {
		for (const term of ['', 'TD-31000001', 'Ana', 'ana@correo', '123456', '123456789', '1234567890', '...']) expect(documentSearch(term)).toEqual([]);
	});
});
