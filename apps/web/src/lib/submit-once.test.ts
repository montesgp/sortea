import { describe, expect, it, vi } from 'vitest';
import { submitOnce } from './submit-once';

// odd/tasks/checkout-loader.md S3, L2: one order per tap. The first submission goes through and starts
// the loader; any other while it is in flight is prevented; coming back from Mercado Pago through the
// back/forward cache releases the guard so the button works again.

const submitEvent = () => ({ preventDefault: vi.fn() });

describe('submitOnce (S3)', () => {
	it('lets the first submission through and prevents the next ones while it is in flight', () => {
		const start = vi.fn();
		const guard = submitOnce(start);
		const first = submitEvent();
		expect(guard.submit(first)).toBe(true);
		expect(first.preventDefault).not.toHaveBeenCalled();
		expect(start).toHaveBeenCalledTimes(1);
		expect(guard.inFlight).toBe(true);
		for (const again of [submitEvent(), submitEvent()]) {
			expect(guard.submit(again)).toBe(false);
			expect(again.preventDefault).toHaveBeenCalledTimes(1);
		}
		expect(start).toHaveBeenCalledTimes(1);
	});

	it('lets a new submission through after a release', () => {
		const start = vi.fn();
		const guard = submitOnce(start);
		guard.submit(submitEvent());
		guard.release();
		expect(guard.inFlight).toBe(false);
		const next = submitEvent();
		expect(guard.submit(next)).toBe(true);
		expect(next.preventDefault).not.toHaveBeenCalled();
		expect(start).toHaveBeenCalledTimes(2);
	});
});
