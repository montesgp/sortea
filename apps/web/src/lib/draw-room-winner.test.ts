import { describe, expect, it } from 'vitest';
import { winnerCard, type DrawRoomWinner } from './draw-room';

// odd/tasks/raffle-upgrade-2026-12-23.md T4 (S5): "revisar tambien que cuando se sortee la app indique
// con que numero gano esa persona, porque una persona puede tener varios numeros asignados". The
// winner card names the exact coupon that won, never another coupon of the same person.

const juana = { name: 'Juana Pérez', chances: 3 };
const winner = (overrides: Partial<DrawRoomWinner>): DrawRoomWinner => ({
	prizeId: 'cash',
	prizeTitle: 'Efectivo',
	position: 2,
	slot: 1,
	round: 1,
	role: 'winner',
	source: 'app_draw',
	entryNumber: '0000',
	maskedName: 'Ju*** P.',
	identity: juana,
	...overrides
});

describe('the winner card', () => {
	it('shows the coupon that won for a person holding several coupons, with the name and the prize', () => {
		// Juana holds 0040, 0041 and 0042; unit 1 went to 0042 earlier, unit 2 now goes to 0041.
		const winners = [winner({ slot: 1, entryNumber: '0042' }), winner({ slot: 2, entryNumber: '0041' })];
		const card = winnerCard(winners, { prizeId: 'cash', slot: 2, entryNumber: '0041', maskedName: 'Ju*** P.' }, { role: 'Ganador 2 de 2', prize: 'Efectivo, unidad 2' });
		expect(card).toEqual({ role: 'Ganador 2 de 2', number: '0041', name: 'Juana Pérez', prize: 'Efectivo, unidad 2' });
	});

	it('keeps the masked name until the room holds the pick, and always the picked number', () => {
		const card = winnerCard([winner({ slot: 1, entryNumber: '0042' })], { prizeId: 'cash', slot: 2, entryNumber: '0040', maskedName: 'Ju*** P.' }, { role: 'Ganador', prize: 'Efectivo' });
		expect(card).toEqual({ role: 'Ganador', number: '0040', name: 'Ju*** P.', prize: 'Efectivo' });
	});
});
