<script lang="ts">
	import type { CheckoutLoaderVariant } from '@sortea/domain';

	/**
	 * The wait between a payment tap and Mercado Pago (odd/tasks/checkout-loader.md S1-S3): a full-screen
	 * overlay in the organization's theme that keeps the buyer on the page while the browser leaves.
	 * "engine" draws one cylinder working (the crank turns, the piston strokes, the chamber fills with fuel
	 * and the spark fires); "simple" a quiet spinner. Both sit over a fuel gauge that eases towards 90 % and
	 * never fills: nobody knows when Mercado Pago answers. The region is always on the page and empty until
	 * `active`, so screen readers hear the message when it appears; the drawings are decoration.
	 * Pure SVG and CSS, still with reduced motion.
	 */
	let { variant = 'simple', active = false, message, detail }: { variant?: CheckoutLoaderVariant; active?: boolean; message: string; detail?: string } = $props();
</script>

<div class="checkout-loader" role="status" aria-live="polite" data-variant={variant}>
	{#if active}
		<div class="overlay">
			<div class="panel">
				{#if variant === 'engine'}
					<svg class="engine" viewBox="0 0 120 160" width="120" height="160" aria-hidden="true" focusable="false">
						<path class="case" d="M30 108 Q22 132 36 154 H84 Q98 132 90 108 Z" />
						<!-- The chamber above the piston: it grows with the down stroke and glows when the spark fires. -->
						<rect class="fuel" x="32" y="32" width="56" height="44" />
						<path class="wall" d="M30 30V110M90 30V110" />
						<g class="crank">
							<circle cx="60" cy="132" r="18" />
							<circle class="pin" cx="60" cy="116" r="3.5" />
						</g>
						<g class="rod"><path d="M60 60V116" /></g>
						<g class="piston">
							<rect x="33" y="44" width="54" height="26" rx="3" />
							<path d="M33 49.5H87M33 54H87" />
							<circle class="pin" cx="60" cy="60" r="3" />
						</g>
						<rect class="head" x="24" y="22" width="72" height="10" rx="2" />
						<rect class="plug" x="55" y="7" width="10" height="15" rx="2" />
						<g class="spark">
							<circle cx="60" cy="38" r="7" />
							<path d="M60 26V31M48 38H53M67 38H72M51.5 29.5L55 33M68.5 29.5L65 33" />
						</g>
					</svg>
				{:else}
					<span class="spinner" aria-hidden="true"></span>
				{/if}
				<p class="message">{message}</p>
				{#if detail}<p class="detail">{detail}</p>{/if}
				<div class="gauge" aria-hidden="true"><span class="fill"></span></div>
			</div>
		</div>
	{/if}
</div>

<style>
	.overlay {
		position: fixed;
		inset: 0;
		z-index: 100;
		display: grid;
		place-items: center;
		padding: 2rem 1.5rem;
		background: color-mix(in srgb, var(--bg) 94%, transparent);
		animation: appear 0.2s var(--ease-out) both;
	}

	.panel {
		display: grid;
		justify-items: center;
		gap: 0.75rem;
		width: 100%;
		max-width: 22rem;
		text-align: center;
	}

	.message {
		margin: 0.5rem 0 0;
		color: var(--text);
		font: 800 var(--step-2) / 1.08 var(--font-display);
		text-wrap: balance;
	}

	.detail {
		margin: 0;
		color: var(--muted);
		text-wrap: balance;
	}

	/* The fuel gauge: quarter marks over the tank, the accent filling it. */
	.gauge {
		position: relative;
		width: 100%;
		height: 0.75rem;
		margin-top: 0.75rem;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--surface);
	}

	.gauge::after {
		content: '';
		position: absolute;
		inset: 0;
		background: repeating-linear-gradient(to right, transparent 0 calc(25% - 1px), var(--border) calc(25% - 1px) 25%);
	}

	.fill {
		display: block;
		height: 100%;
		background: var(--accent);
		transform: scaleX(0.04);
		transform-origin: left;
		animation: fill 8s cubic-bezier(0.2, 0.6, 0.35, 1) forwards;
	}

	.spinner {
		width: 2.5rem;
		height: 2.5rem;
		border: 3px solid var(--border);
		border-top-color: var(--accent);
		border-radius: 50%;
		animation: spin 0.9s linear infinite;
	}

	.engine {
		width: 7.5rem;
		height: auto;
		overflow: visible;
	}

	.engine :is(.case, .wall, .crank circle, .rod path, .piston rect, .piston path, .head, .plug) {
		stroke: var(--text);
		stroke-width: 2.5;
		stroke-linejoin: round;
	}

	.case,
	.crank circle,
	.piston rect,
	.head,
	.plug {
		fill: var(--surface);
	}

	.wall {
		stroke-width: 4;
		fill: none;
	}

	.rod path {
		stroke-width: 6;
		stroke-linecap: round;
	}

	.engine .pin {
		fill: var(--text);
		stroke: none;
	}

	.fuel {
		fill: var(--accent);
	}

	.spark {
		fill: var(--accent);
		stroke: var(--accent);
		stroke-width: 2.5;
		stroke-linecap: round;
		opacity: 0;
	}

	/* One turn of the crank per cycle; the piston, the rod and the chamber follow its geometry (r 16, rod 56). */
	.crank,
	.rod,
	.piston,
	.fuel,
	.spark {
		transform-box: view-box;
		animation: 1.2s linear infinite;
	}

	.crank {
		transform-origin: 60px 132px;
		animation-name: crank;
	}

	.rod {
		transform-origin: 60px 60px;
		animation-name: rod;
	}

	.piston {
		animation-name: piston;
	}

	.fuel {
		transform-origin: 60px 32px;
		animation-name: fuel;
	}

	.spark {
		transform-origin: 60px 38px;
		animation-name: spark;
	}

	@keyframes crank {
		to {
			transform: rotate(360deg);
		}
	}

	@keyframes piston {
		0%,
		100% {
			transform: translateY(0);
		}
		12.5%,
		87.5% {
			transform: translateY(5.9px);
		}
		25%,
		75% {
			transform: translateY(18.3px);
		}
		37.5%,
		62.5% {
			transform: translateY(28.5px);
		}
		50% {
			transform: translateY(32px);
		}
	}

	@keyframes rod {
		0%,
		100% {
			transform: translateY(0) rotate(0);
		}
		12.5% {
			transform: translateY(5.9px) rotate(-11.7deg);
		}
		25% {
			transform: translateY(18.3px) rotate(-16.6deg);
		}
		37.5% {
			transform: translateY(28.5px) rotate(-11.7deg);
		}
		50% {
			transform: translateY(32px) rotate(0);
		}
		62.5% {
			transform: translateY(28.5px) rotate(11.7deg);
		}
		75% {
			transform: translateY(18.3px) rotate(16.6deg);
		}
		87.5% {
			transform: translateY(5.9px) rotate(11.7deg);
		}
	}

	/* The burst at the top, then the burnt charge fades out and a new one fills in on the way up. */
	@keyframes fuel {
		0%,
		100% {
			transform: scaleY(0.27);
			opacity: 0.95;
		}
		12.5% {
			transform: scaleY(0.41);
			opacity: 0.6;
		}
		25% {
			transform: scaleY(0.69);
			opacity: 0.35;
		}
		37.5% {
			transform: scaleY(0.92);
			opacity: 0.2;
		}
		50% {
			transform: scaleY(1);
			opacity: 0.15;
		}
		62.5% {
			transform: scaleY(0.92);
			opacity: 0.3;
		}
		75% {
			transform: scaleY(0.69);
			opacity: 0.45;
		}
		87.5% {
			transform: scaleY(0.41);
			opacity: 0.6;
		}
	}

	@keyframes spark {
		0% {
			transform: scale(0.3);
			opacity: 1;
		}
		10% {
			transform: scale(1.2);
			opacity: 0.9;
		}
		22%,
		100% {
			transform: scale(1.6);
			opacity: 0;
		}
	}

	@keyframes fill {
		to {
			transform: scaleX(0.9);
		}
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	@keyframes appear {
		from {
			opacity: 0;
		}
	}

	/* Reduced motion: the drawing stands still and the gauge shows a still partial fill. */
	@media (prefers-reduced-motion: reduce) {
		.overlay,
		.fill,
		.spinner,
		.crank,
		.rod,
		.piston,
		.fuel,
		.spark {
			animation: none;
		}

		.fill {
			transform: scaleX(0.6);
		}

		.fuel {
			transform: scaleY(0.69);
			opacity: 0.45;
		}
	}
</style>
