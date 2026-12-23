<script lang="ts">
	/**
	 * The winner card of the draw room (odd/tasks/raffle-upgrade-2026-12-23.md T4, S4, S5): the
	 * coupon that won, large, the name and the prize. On a stream the screen must not freeze
	 * after the landing, so the card keeps moving until the operator's next action: a light laps
	 * its border, a soft halo breathes around it and sparks rise beside it. The text itself never
	 * moves, so the number and the name read on a paused frame. Every moving layer is a child of
	 * the card (the card's own animation is the one-shot arrival) and is hidden from screen
	 * readers. Reduced motion keeps only a slow, soft glow: no lap, no sparks, never a flash.
	 */
	let { role, number, name, prize }: { role: string; number: string; name: string; prize: string } = $props();

	// Sparks rise in the gutters left and right of the card, never across the text.
	const sparks = Array.from({ length: 14 }, (_, index) => ({
		side: index % 2 === 0 ? 'left' : 'right',
		x: ((index * 37) % 9) + 1,
		delay: -((index * 0.83) % 5.5),
		duration: 4.2 + ((index * 1.3) % 2.6),
		size: 0.22 + ((index * 7) % 4) * 0.06
	}));
</script>

<div class="winner">
	<span class="halo" aria-hidden="true"></span>
	<span class="lap" aria-hidden="true"><span class="lap-light"></span></span>
	<span class="sparks" aria-hidden="true">
		{#each sparks as spark, index (index)}
			<i class={spark.side} style:--x="{spark.x}%" style:--delay="{spark.delay}s" style:--duration="{spark.duration}s" style:--size="{spark.size}rem"></i>
		{/each}
	</span>
	<p class="winner-role">{role}</p>
	<p class="winner-number">{number}</p>
	<p class="winner-name">{name}</p>
	<p class="winner-prize">{prize}</p>
</div>

<style>
	.winner {
		--ring: 0.4rem;
		position: relative;
		z-index: 1;
		isolation: isolate;
		place-self: center;
		max-width: 100%;
		display: grid;
		justify-items: center;
		gap: 0.3rem;
		padding: clamp(0.75rem, 2.5vh, 2.5rem) clamp(1.25rem, 5vw, 4.5rem);
		background: var(--stage-bg);
		border: var(--ring) solid var(--accent);
		box-shadow: 0 0 0 100vmax color-mix(in srgb, var(--stage-bg) 55%, transparent);
		animation: arrive 0.7s var(--ease-out) both;
	}

	.winner-role {
		font-weight: 800;
		font-size: clamp(1.1rem, 3.4vh, 2.2rem);
		color: var(--accent);
	}

	.winner-number {
		font: 800 clamp(3.5rem, min(17vh, 24vw), 14rem) / 0.9 var(--font-display);
		font-variant-numeric: tabular-nums;
		letter-spacing: 0.03em;
	}

	.winner-name {
		font: 800 clamp(1.6rem, min(6vh, 9vw), 4.5rem) / 1 var(--font-display);
	}

	.winner-prize {
		font-size: clamp(1rem, 3.2vh, 2rem);
		font-weight: 600;
		color: var(--stage-muted);
	}

	.winner > p {
		position: relative;
	}

	/* A soft light around the card, breathing: outside the card only. */
	.halo {
		position: absolute;
		inset: calc(var(--ring) * -1);
		z-index: -1;
		pointer-events: none;
		box-shadow:
			0 0 2.5rem 0.4rem color-mix(in srgb, var(--accent) 55%, transparent),
			0 0 6rem 1rem color-mix(in srgb, var(--accent) 22%, transparent);
		animation: breathe 3.2s ease-in-out infinite alternate;
	}

	/* A light that laps the border, as on a track: the ring is masked, the light turns under it. */
	.lap {
		position: absolute;
		inset: calc(var(--ring) * -1);
		z-index: -1;
		overflow: hidden;
		pointer-events: none;
		padding: var(--ring);
		mask:
			linear-gradient(#000 0 0) content-box exclude,
			linear-gradient(#000 0 0);
	}

	.lap-light {
		position: absolute;
		left: 50%;
		top: 50%;
		width: 160%;
		aspect-ratio: 1;
		translate: -50% -50%;
		background: conic-gradient(from 0deg, transparent 0 62%, color-mix(in srgb, var(--stage-text) 30%, transparent) 78%, var(--stage-text) 86%, transparent 92%);
		animation: lap 4.5s linear infinite;
	}

	.sparks {
		position: absolute;
		inset: -12% -14%;
		z-index: -2;
		pointer-events: none;
		/* Its height is what a spark climbs (cqh). */
		container-type: size;
	}

	.sparks i {
		position: absolute;
		bottom: 0;
		width: var(--size);
		height: var(--size);
		border-radius: 50%;
		background: var(--accent);
		box-shadow: 0 0 0.6rem var(--accent);
		opacity: 0;
		animation: rise var(--duration) linear var(--delay) infinite;
	}

	/* The gutters: the outer 10% of the sparks box on each side lies outside the card. */
	.sparks .left {
		left: var(--x);
	}

	.sparks .right {
		right: var(--x);
	}

	@keyframes arrive {
		from {
			opacity: 0;
			scale: 0.55;
		}
	}

	@keyframes breathe {
		from {
			opacity: 0.35;
		}
		to {
			opacity: 0.9;
		}
	}

	@keyframes lap {
		to {
			rotate: 1turn;
		}
	}

	@keyframes rise {
		0% {
			opacity: 0;
			translate: 0 0;
		}
		15% {
			opacity: 0.85;
		}
		100% {
			opacity: 0;
			translate: 0.6rem -100cqh;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.winner {
			animation: fade 0.4s linear both;
		}

		.lap,
		.sparks {
			display: none;
		}

		/*
		 * The calm version: a slow, soft glow, never a flash. app.css cuts every animation short under
		 * reduced motion (!important); this one glow is the deliberate exception S4 asks for.
		 */
		.halo {
			animation: calm 6s ease-in-out infinite alternate;
			animation-duration: 6s !important;
			animation-iteration-count: infinite !important;
		}

		@keyframes fade {
			from {
				opacity: 0;
			}
		}

		@keyframes calm {
			from {
				opacity: 0.45;
			}
			to {
				opacity: 0.75;
			}
		}
	}
</style>
