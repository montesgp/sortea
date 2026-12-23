import { describe, expect, it } from 'vitest';
import { deliveredLabel, fulfillmentOptions, holderLine, parseEntryNumbers, roleLabel, winnerIdentityLabel } from './awards';

describe('award form helpers', () => {
	it('reads entry numbers, skipping blank alternates', () => {
		expect(parseEntryNumbers(['17', ' #42 ', ''])).toEqual([17, 42]);
		expect(parseEntryNumbers(['17', 'abc'])).toBeNull();
		// Coupons start at 0000 and are typed as shown (ADR 0014 §1); the API bounds them by the pool.
		expect(parseEntryNumbers(['0', '0042', 'N.º 0007'])).toEqual([0, 42, 7]);
		expect(parseEntryNumbers(['-1'])).toBeNull();
	});

	it('offers only the delivery steps the API accepts', () => {
		expect(fulfillmentOptions('pending')).toEqual(['scheduled', 'delivered', 'failed']);
		expect(fulfillmentOptions('failed')).toEqual(['scheduled', 'pending']);
		expect(fulfillmentOptions('delivered')).toEqual([]);
	});

	it('names each place in the alternate order', () => {
		expect(roleLabel('winner', 1)).toBe('Ganador');
		expect(roleLabel('alternate', 2)).toBe('Suplente 2');
	});
});

describe('public winners table (S5)', () => {
	it('names every winner with name and chances, never the city (S3, direct-raffle-checkout S25)', () => {
		expect(winnerIdentityLabel({ name: 'Ana Ganadora', chances: 3 })).toBe('Ana Ganadora, con 3 chances');
		expect(winnerIdentityLabel({ name: 'Ana Ganadora', chances: 1 })).toBe('Ana Ganadora, con 1 chance');
		// A city sent by an older API is never worded.
		const stale = { name: 'Ana Ganadora', city: 'Zapala', chances: 3 } as Parameters<typeof winnerIdentityLabel>[0];
		expect(winnerIdentityLabel(stale)).toBe('Ana Ganadora, con 3 chances');
	});

	it('counts the delivered units of a prize', () => {
		expect(deliveredLabel(0, 1)).toBe('0 de 1 entregado');
		expect(deliveredLabel(2, 5)).toBe('2 de 5 entregados');
	});
});

// odd/tasks/direct-raffle-checkout.md S6: a direct-link payer Mercado Pago gave no email for has
// none; the holder line joins only what there is, without a dangling separator.
describe('award holder line', () => {
	it('joins the name, email, phone and location that are present', () => {
		expect(holderLine({ name: 'Juana P.', email: 'ju***@example.com', phone: null, location: 'Córdoba' })).toBe('Juana P. · ju***@example.com · Córdoba');
		expect(holderLine({ name: 'Juana Pérez', email: 'juana@example.com', phone: '+5491123456789', location: 'Río Cuarto, Córdoba' })).toBe('Juana Pérez · juana@example.com · +5491123456789 · Río Cuarto, Córdoba');
		expect(holderLine({ name: 'Pedro S.', email: null, phone: null, location: null })).toBe('Pedro S.');
		expect(holderLine({ name: 'Pedro Sosa', email: null, phone: '+5491100000000', location: null })).toBe('Pedro Sosa · +5491100000000');
	});
});
