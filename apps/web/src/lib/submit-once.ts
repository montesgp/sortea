/**
 * One submission per tap (odd/tasks/checkout-loader.md S3, L2): a form that creates an order lets the
 * first submit through, as a plain browser POST, and prevents any other while it is in flight, so a
 * double tap never creates two orders. `release` makes it usable again, for a page restored from the
 * back/forward cache after the browser left for the payment.
 */
export function submitOnce(onStart: () => void) {
	let inFlight = false;
	return {
		get inFlight() {
			return inFlight;
		},
		/** Call from the form's submit event; returns whether this submission goes through. */
		submit(event: Pick<Event, 'preventDefault'>): boolean {
			if (inFlight) {
				event.preventDefault();
				return false;
			}
			inFlight = true;
			onStart();
			return true;
		},
		release() {
			inFlight = false;
		}
	};
}
