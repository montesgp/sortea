<script lang="ts">
	/**
	 * "Mezclar los cupones" (odd/tasks/raffle-upgrade-2026-12-23.md T4, S5): a real button whose
	 * small drum turns slowly while it is available, and fast while the urn mixes. Still under
	 * reduced motion and while disabled.
	 */
	let { disabled = false, mixing = false, describedby, onclick }: { disabled?: boolean; mixing?: boolean; describedby?: string; onclick: () => void } = $props();
</script>

<button type="button" class="mix" class:mixing {disabled} aria-describedby={describedby} {onclick}>
	<span class="drum" aria-hidden="true"><i></i><i></i><i></i></span>
	{mixing ? 'Mezclando…' : 'Mezclar los cupones'}
</button>

<style>
	.mix {
		display: inline-flex;
		align-items: center;
		gap: 0.65rem;
		min-height: 3rem;
		padding: 0.55rem 1.4rem 0.55rem 0.85rem;
		border: 2px solid var(--accent);
		border-radius: 999px;
		background: color-mix(in srgb, var(--accent) 14%, transparent);
		color: inherit;
		font: 800 var(--step-0) / 1 var(--font-display);
		cursor: pointer;
	}

	.mix:hover:not([disabled]) {
		background: color-mix(in srgb, var(--accent) 26%, transparent);
	}

	.mix[disabled] {
		opacity: 0.55;
		cursor: default;
	}

	.drum {
		position: relative;
		width: 1.7rem;
		height: 1.7rem;
		flex: none;
		border: 2px solid currentColor;
		border-radius: 50%;
		animation: turn 7s linear infinite;
	}

	.mixing .drum {
		animation-duration: 0.9s;
	}

	.mix[disabled]:not(.mixing) .drum {
		animation: none;
	}

	.drum i {
		position: absolute;
		left: 50%;
		top: 50%;
		width: 0.55rem;
		height: 0.32rem;
		margin: -0.16rem 0 0 -0.275rem;
		border-radius: 1px;
		background: var(--accent);
	}

	.drum i:nth-child(1) {
		transform: rotate(20deg) translate(0.3rem);
	}

	.drum i:nth-child(2) {
		transform: rotate(150deg) translate(0.32rem) rotate(40deg);
		background: currentColor;
	}

	.drum i:nth-child(3) {
		transform: rotate(260deg) translate(0.28rem) rotate(-30deg);
	}

	@keyframes turn {
		to {
			rotate: 1turn;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.drum,
		.mixing .drum {
			animation: none;
		}
	}
</style>
