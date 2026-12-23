<script lang="ts">
	import { onMount } from 'svelte';

	/**
	 * Two hidden fields of a purchase form (odd/tasks/checkout-insights.md S2): the host of the page's
	 * `document.referrer` (where the visit came from, which client-side navigation keeps) and, written at
	 * submit, the seconds since this page was shown. Written straight to the inputs, so the value is in the
	 * form the browser sends. Without JavaScript both stay empty and the order goes on without them.
	 */
	let referrer = $state<HTMLInputElement>();
	let seconds = $state<HTMLInputElement>();

	onMount(() => {
		const shownAt = performance.now();
		try {
			if (referrer && document.referrer) referrer.value = new URL(document.referrer).host;
		} catch {
			// A referrer that is not an address says nothing.
		}
		const form = seconds?.form;
		const stamp = () => {
			if (seconds) seconds.value = String(Math.min(86_400, Math.max(0, Math.round((performance.now() - shownAt) / 1000))));
		};
		form?.addEventListener('submit', stamp, true);
		return () => form?.removeEventListener('submit', stamp, true);
	});
</script>

<input type="hidden" name="ctxReferrer" value="" bind:this={referrer} />
<input type="hidden" name="ctxSeconds" value="" bind:this={seconds} />
