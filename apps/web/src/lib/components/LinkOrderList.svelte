<script lang="ts">
	import { onMount, tick } from 'svelte';
	import type { LinkChannel } from '@sortea/domain';
	import { linkChannelLabels } from '#lib/link-channels.js';
	import { dropIndex, moveLink, orderValues, positionMessage } from '#lib/link-order.js';

	/**
	 * The link page editor's channel rows (odd/tasks/link-page.md S8, S10): each with its "Orden"
	 * number and the featured radio. With JavaScript the rows become a sortable list, dragged by
	 * their handle or moved with "Subir"/"Bajar", and every move rewrites the numbers, so the form
	 * posts what it posts without JavaScript, where only the numbers show.
	 */
	let { order, featured }: { order: readonly LinkChannel[]; featured: LinkChannel | null } = $props();

	// The rows start from the stored order and then follow the editor's moves.
	// svelte-ignore state_referenced_locally
	let channels = $state([...order]);
	const values = $derived(orderValues(channels));
	let enhanced = $state(false);
	let dragging = $state<LinkChannel | null>(null);
	let announcement = $state('');
	let list = $state<HTMLElement>();

	onMount(() => {
		enhanced = true;
	});

	function announce(channel: LinkChannel) {
		announcement = positionMessage(linkChannelLabels[channel], channels.indexOf(channel), channels.length);
	}

	/** Moves the channel; a keyboard move keeps the focus on the row's button, or its sibling at an end. */
	async function move(channel: LinkChannel, to: number, focus?: 'up' | 'down') {
		channels = moveLink(channels, channels.indexOf(channel), to);
		announce(channel);
		if (!focus) return;
		await tick();
		const row = list?.querySelector<HTMLElement>(`[data-channel="${channel}"]`);
		const button = row?.querySelector<HTMLButtonElement>(`[data-move="${focus}"]`);
		(button?.disabled ? row?.querySelector<HTMLButtonElement>(`[data-move="${focus === 'up' ? 'down' : 'up'}"]`) : button)?.focus();
	}

	/** A typed number moves the row there; the field then shows the row's place. */
	async function typed(channel: LinkChannel, input: HTMLInputElement) {
		const number = Number(input.value);
		if (input.value.trim() && Number.isInteger(number)) await move(channel, number - 1);
		await tick();
		input.value = values[channel];
	}

	function grab(event: PointerEvent, channel: LinkChannel) {
		if (event.button !== 0) return;
		event.preventDefault();
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		dragging = channel;
	}

	function drag(event: PointerEvent) {
		if (!dragging || !list) return;
		const middles = [...list.querySelectorAll<HTMLElement>('[data-channel]')].map((row) => {
			const box = row.getBoundingClientRect();
			return box.top + box.height / 2;
		});
		const from = channels.indexOf(dragging);
		const to = dropIndex(middles, from, event.clientY);
		if (to !== from) channels = moveLink(channels, from, to);
	}

	function drop() {
		if (!dragging) return;
		announce(dragging);
		dragging = null;
	}
</script>

<p class="hint">Numerá del 1 al 9; con el mismo número, quedan en el orden de esta lista.</p>
<p class="hint" hidden={!enhanced}>También podés arrastrar cada fila desde sus puntos o usar «Subir» y «Bajar»; los números se actualizan solos.</p>
<ol class="link-rows" bind:this={list}>
	{#each channels as channel, index (channel)}
		{@const label = linkChannelLabels[channel]}
		<li>
			<fieldset class="link-row" class:dragging={dragging === channel} data-channel={channel}>
				<legend>{label}</legend>
				<span class="handle" aria-hidden="true" hidden={!enhanced} onpointerdown={(event) => grab(event, channel)} onpointermove={drag} onpointerup={drop} onpointercancel={drop}>
					<svg viewBox="0 0 10 16" width="10" height="16"><circle cx="2" cy="2" r="1.5" /><circle cx="8" cy="2" r="1.5" /><circle cx="2" cy="8" r="1.5" /><circle cx="8" cy="8" r="1.5" /><circle cx="2" cy="14" r="1.5" /><circle cx="8" cy="14" r="1.5" /></svg>
				</span>
				<div class="field order">
					<label for="order-{channel}">Orden</label>
					<input id="order-{channel}" type="number" name="order.{channel}" min="1" max="9" value={values[channel]} onchange={(event) => typed(channel, event.currentTarget)} />
				</div>
				<label class="check"><input type="radio" name="featured" value={channel} checked={featured === channel} /> Destacado</label>
				<div class="move-buttons" hidden={!enhanced}>
					<button type="button" aria-label="Subir {label}" class="button small secondary" data-move="up" disabled={index === 0} onclick={() => move(channel, index - 1, 'up')}>Subir</button>
					<button type="button" aria-label="Bajar {label}" class="button small secondary" data-move="down" disabled={index === channels.length - 1} onclick={() => move(channel, index + 1, 'down')}>Bajar</button>
				</div>
			</fieldset>
		</li>
	{/each}
</ol>
<p class="visually-hidden" aria-live="polite">{announcement}</p>

<style>
	.link-rows {
		display: grid;
		gap: 0.75rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.link-row {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: 0.5rem 1.5rem;
		margin: 0;
		padding: 0.6rem 1rem 0.8rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-sm);
	}

	.link-row.dragging {
		border-color: var(--accent);
		box-shadow: 0 8px 20px -12px var(--text);
	}

	/* A 44 px target; pointer events instead of scrolling while it is held. */
	.handle:not([hidden]) {
		display: grid;
		place-items: center;
		align-self: center;
		width: 44px;
		height: 44px;
		color: var(--muted);
		cursor: grab;
		touch-action: none;
	}

	.dragging .handle {
		cursor: grabbing;
	}

	.handle svg {
		fill: currentColor;
	}

	.order {
		width: 6rem;
	}

	.move-buttons:not([hidden]) {
		display: flex;
		gap: 0.5rem;
		margin-inline-start: auto;
	}
</style>
