<script lang="ts">
	import type { CheckoutLoaderVariant } from '@sortea/domain';
	import type { Snippet } from 'svelte';
	import AddNudge from '#lib/components/AddNudge.svelte';
	import CheckoutLoader from '#lib/components/CheckoutLoader.svelte';
	import PickerReturnHelp from '#lib/components/PickerReturnHelp.svelte';
	import PurchaseContextFields from '#lib/components/PurchaseContextFields.svelte';
	import { submitOnce } from '#lib/submit-once.js';

	/**
	 * The raffle button of /enlaces and /sorteo (odd/tasks/sorteo-route.md S2), so both behave the same.
	 * With the direct payment on, a form POST to the page's `sorteo` action, never a link: a preview or a
	 * prefetch must not create an order (odd/tasks/direct-raffle-checkout.md S1, L4). A refusal shows below
	 * it with the way to the shop. A tap shows the loader and locks the button until the browser leaves for
	 * Mercado Pago (odd/tasks/checkout-loader.md S3): one order per tap. A refusal is a new page, without the
	 * loader; a page restored from the back/forward cache unlocks. Without JavaScript the form works as before.
	 * With the shop, a link to /tienda that looks the same; /enlaces through /sorteo passes `href` for a link
	 * to the chance picker instead (odd/tasks/enlaces-via-sorteo.md S1). /sorteo puts its chance picker inside the form
	 * (`fields`, posted with it) and the shop's tapping hand on the button (`nudge`; sorteo-route S4).
	 * Back on the page without having paid after a tap (restored from the back/forward cache, or visible again while
	 * the loader shows: Mercado Pago's app opened and closed), the button unlocks and the help shows below it, with the
	 * site's WhatsApp (`whatsapp`); the web counts the return (odd/tasks/picker-return-help.md S1, S2).
	 */
	let {
		direct,
		primary = true,
		refusal = null,
		loader = 'simple',
		nudge = false,
		href = '/tienda',
		whatsapp = null,
		action = 'Pagar en Mercado Pago',
		fields,
		children
	}: {
		direct: boolean;
		primary?: boolean;
		refusal?: string | null;
		loader?: CheckoutLoaderVariant;
		nudge?: boolean;
		href?: string;
		whatsapp?: string | null;
		/** The button's label, which the help after a return asks to tap again. */
		action?: string;
		fields?: Snippet;
		children: Snippet;
	} = $props();

	let paying = $state(false);
	let returned = $state(false);
	let reference = $state<string | null>(null);
	const payment = submitOnce(() => {
		paying = true;
		returned = false;
	});

	/** Back without having paid after a tap: unlock, show the help and count the return. Once per tap. */
	function back() {
		if (!paying) return;
		payment.release();
		paying = false;
		returned = true;
		// Fire and forget: the count and the reference never hold the page.
		fetch('/checkout/volvio', { method: 'POST', keepalive: true }).catch(() => {});
		fetch('/checkout/volvio', { headers: { accept: 'application/json' } })
			.then((response) => (response.ok ? (response.json() as Promise<{ reference?: unknown }>) : null))
			.then((body) => {
				if (typeof body?.reference === 'string') reference = body.reference;
			})
			.catch(() => {});
	}

	/** Back from Mercado Pago through the back/forward cache: the page is as it was left, so unlock it. */
	function restored(event: PageTransitionEvent) {
		if (!event.persisted) return;
		back();
		payment.release();
		paying = false;
	}

	/** The page shows again while its loader does: the browser never left it (Mercado Pago's app opened and closed). */
	function shown() {
		if (document.visibilityState === 'visible') back();
	}
</script>

<svelte:window onpageshow={restored} />
<svelte:document onvisibilitychange={shown} />

{#if direct}
	<form method="POST" action="?/sorteo" class="direct" onsubmit={(event) => payment.submit(event)}>
		{@render fields?.()}
		<!-- How the buyer got here (odd/tasks/checkout-insights.md S2). -->
		<PurchaseContextFields />
		{#if nudge}
			<span class="nudged">
				<button class="button {primary ? 'primary' : 'secondary'}" disabled={paying}>{@render children()}</button>
				<AddNudge />
			</span>
		{:else}
			<button class="button {primary ? 'primary' : 'secondary'}" disabled={paying}>{@render children()}</button>
		{/if}
	</form>
	{#if refusal}
		<p class="notice error" role="alert">{refusal} <a href="/tienda">Ir a la tienda</a></p>
	{/if}
	<!-- Empty until a return, so screen readers hear the help when it appears (picker-return-help S1). -->
	<div class="return-help" role="status">
		{#if returned}
			<PickerReturnHelp {whatsapp} {reference} {action} />
		{/if}
	</div>
	<CheckoutLoader variant={loader} active={paying} message="Preparando tu pago en Mercado Pago" detail="No cierres esta página: en unos segundos se abre el pago." />
{:else}
	<a {href} class="button {primary ? 'primary' : 'secondary'}">{@render children()}</a>
{/if}

<style>
	.direct {
		width: 100%;
		margin: 0;
	}

	.notice {
		margin: 0;
		width: 100%;
	}

	.return-help {
		width: 100%;
	}

	/* Out of the flow while empty (no gap in the column), but still in the accessibility tree for the announcement. */
	.return-help:empty {
		position: absolute;
	}

	/* The hand rests on the button, not on the fields above it. */
	.nudged {
		position: relative;
		display: grid;
	}
</style>
