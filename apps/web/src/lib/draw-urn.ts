import { padEntryNumber } from '@sortea/domain';
import { displayOrder, type AppDrawCandidate } from './app-draw';
import type { DrawRoomView } from './draw-room';

/**
 * "Mezclar" in the draw room (odd/tasks/raffle-upgrade-2026-12-23.md T4, S5; ADR 0026 §7): an urn
 * of coupons tumbling while the coupons in play pass on screen, so whoever watches the broadcast
 * can find their number. PRESENTATION ONLY: it reads the coupons in play and decides nothing. The
 * result of a tirada comes from the drand round committed at its click; nothing here is sent
 * back, stored, or used by a tirada. The only randomness is the display order.
 */

/** `GET /admin/campaigns/:id/app-draw/coupons`: each distinct masked name once, each coupon as `[entryNumber, name index]`. */
export interface UrnCouponsPayload {
	campaign: { id: string; round: number; entryDigits: number };
	candidateCount: number;
	names: string[];
	coupons: [number, number][];
}

/** The coupons as the reel and the bases show them: the number in full and the abbreviated name. */
export function urnCoupons(payload: UrnCouponsPayload): AppDrawCandidate[] {
	const digits = payload.campaign.entryDigits;
	return payload.coupons.map(([entryNumber, name]) => ({ entryNumber: padEntryNumber(entryNumber, digits), maskedName: payload.names[name] ?? '***' }));
}

/** Lanes of tickets crossing the screen in one mix, and tickets per lane. */
export const MIX_LANES = 3;
export const MIX_PER_LANE = 7;
/** One mix lasts a few seconds (S5: "se puede mezclar tantas veces el usuario desee"). */
export const MIX_MS = 8_000;

/** A display-only shuffle of the coupons, the same seeded one the reel uses. */
export const mixDeck = (count: number, seed: string) => displayOrder(count, seed);

/**
 * The tickets of the next mix: the next batch of the shuffled deck from `cursor`, wrapping
 * around, so repeated mixes pass every coupon in turn; split round-robin into the lanes. A list
 * shorter than a batch shows each coupon once. Only a batch is rendered, never the whole list.
 */
export function nextMix(coupons: readonly AppDrawCandidate[], deck: readonly number[], cursor: number): { lanes: AppDrawCandidate[][]; cursor: number } {
	if (coupons.length === 0 || deck.length === 0) return { lanes: [], cursor: 0 };
	const size = Math.min(MIX_LANES * MIX_PER_LANE, deck.length);
	const lanes: AppDrawCandidate[][] = Array.from({ length: Math.min(MIX_LANES, size) }, () => []);
	for (let index = 0; index < size; index++) lanes[index % lanes.length]!.push(coupons[deck[(cursor + index) % deck.length]!]!);
	return { lanes, cursor: (cursor + size) % deck.length };
}

const count = new Intl.NumberFormat('es-AR');

/** For the live region while the urn turns. */
export const mixAnnouncement = (total: number) => (total === 1 ? 'Mezclando el único cupón en juego.' : `Mezclando los ${count.format(total)} cupones en juego.`);

/** The operator's note next to the button; never on air. */
export const MIX_NOTE = 'Mezclar es solo para mostrar: no cambia el resultado, los cupones en juego ni el número de drand comprometido, y no guarda nada.';

/**
 * Whether the room can mix now: the campaign awarding with its round manifest published (the
 * coupons in play are fixed), some coupon left in play, and no tirada on screen. Before and
 * between tiradas, as many times as wanted.
 */
export function mixAvailability(view: { campaign: Pick<DrawRoomView['campaign'], 'status'>; manifest: Pick<NonNullable<DrawRoomView['manifest']>, 'publishedAt'> | null; appPrizes?: { candidateCount: number | null } }, busy: boolean): { enabled: boolean; reason: string | null } {
	if (view.campaign.status !== 'awarding' || !view.manifest?.publishedAt) return { enabled: false, reason: 'Se mezcla con la campaña en adjudicación, con el manifiesto publicado.' };
	if (view.appPrizes?.candidateCount === 0) return { enabled: false, reason: 'No quedan cupones en juego para mezclar.' };
	if (busy) return { enabled: false, reason: 'Se mezcla antes o después de cada tirada, no durante.' };
	return { enabled: true, reason: null };
}
