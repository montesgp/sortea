<script lang="ts">
	import { whatsappLink } from '@sortea/domain';

	/**
	 * Help for a buyer back on /sorteo or /enlaces without having paid (odd/tasks/picker-return-help.md S1, L3): the two
	 * things they can do alone (update the Mercado Pago app, tap again) and, when the site has a WhatsApp, the chat with
	 * the order's reference already written. `RaffleButton` shows it inside its status region after a return.
	 */
	/** `action` is the label of the button the buyer taps again on this page. */
	let { whatsapp, reference, action = 'Pagar en Mercado Pago' }: { whatsapp: string | null | undefined; reference: string | null; action?: string } = $props();

	const chat = $derived(whatsappLink(whatsapp, reference ? `Hola, no pude pagar mi compra ${reference} en Mercado Pago` : 'Hola, no pude pagar mi compra en Mercado Pago'));
</script>

<div class="picker-help">
	<h2 class="title">¿No se abrió Mercado Pago?</h2>
	<p>Si tenés la app de Mercado Pago, actualizala desde la tienda de tu teléfono y volvé a tocar «{action}».</p>
	{#if chat}
		<p>Si sigue sin abrir, escribinos por WhatsApp y te ayudamos a completar la compra.</p>
		<a class="chat" href={chat} target="_blank" rel="noopener">Escribinos por WhatsApp</a>
	{/if}
</div>

<style>
	.picker-help {
		display: grid;
		gap: 0.5rem;
		padding: 1rem 1.2rem;
		border: 1px solid var(--border);
		border-left: 4px solid var(--accent);
		border-radius: var(--radius-sm);
		background: var(--surface);
		color: var(--text);
		text-align: left;
	}

	.title {
		margin: 0;
		font-size: 1.05rem;
	}

	p {
		margin: 0;
	}

	.chat {
		justify-self: start;
		color: var(--accent);
		font-weight: 700;
	}
</style>
