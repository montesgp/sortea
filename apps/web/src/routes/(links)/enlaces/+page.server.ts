import { directRaffleCheckout } from '#lib/server/direct-checkout.js';
import type { Actions, PageServerLoad } from './$types';

// Link previews need absolute addresses (odd/tasks/link-page.md S9).
export const load: PageServerLoad = (event) => ({ origin: event.url.origin });

export const actions: Actions = {
	/** The raffle link with the direct payment on (odd/tasks/direct-raffle-checkout.md S1, L4); /sorteo posts to the same action. */
	sorteo: directRaffleCheckout
};
