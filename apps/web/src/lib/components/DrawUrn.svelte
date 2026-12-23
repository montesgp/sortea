<script lang="ts">
	import type { AppDrawCandidate } from '#lib/app-draw.js';

	/**
	 * The urn of "Mezclar" (odd/tasks/raffle-upgrade-2026-12-23.md T4, S5): a drum with coupon
	 * stubs tumbling while lanes of coupons in play cross the screen, each with its number and the
	 * holder's abbreviated name, as the reel and the bases show them, so a viewer can find theirs.
	 * Only one batch is rendered (`lanes`, from `nextMix`); `mix` restarts the animations. Purely
	 * visual and hidden from screen readers: the page announces the mix in words. Reduced motion
	 * shows the batch still, with the drum at rest.
	 */
	let { lanes, mixing, mix, durationMs }: { lanes: readonly AppDrawCandidate[][]; mixing: boolean; mix: number; durationMs: number } = $props();

	// Stubs inside the drum, at fixed angles and depths: decoration that tumbles while it turns.
	// `radius` is a fraction of the drum's diameter.
	const stubs = Array.from({ length: 11 }, (_, index) => ({ angle: index * 137.5, radius: 0.14 + ((index * 23) % 22) / 100, tilt: ((index * 53) % 70) - 35, accent: index % 3 === 0 }));
	const laneDelay = 350;
</script>

<div class="urn" class:mixing aria-hidden="true">
	<div class="drum">
		<div class="tumble">
			{#each stubs as stub, index (index)}
				<span class="stub" class:accent={stub.accent} style:--angle="{stub.angle}deg" style:--radius={stub.radius} style:--tilt="{stub.tilt}deg" style:--flutter="{0.5 + (index % 4) * 0.15}s"></span>
			{/each}
		</div>
		<span class="hub"></span>
	</div>
	<span class="stand"></span>

	<div class="lanes">
		{#key mix}
			{#each lanes as lane, index (index)}
				<div class="lane" class:reverse={index % 2 === 1}>
					<div class="track" style:--delay="{(index * laneDelay) / 1000}s" style:--duration="{(durationMs - index * laneDelay) / 1000}s">
						{#each lane as coupon (coupon.entryNumber)}
							<div class="ticket">
								<span class="number">{coupon.entryNumber}</span>
								<span class="name">{coupon.maskedName}</span>
							</div>
						{/each}
					</div>
				</div>
			{/each}
		{/key}
	</div>
</div>

<style>
	.urn {
		--drum: clamp(8rem, min(30vh, 40vw), 18rem);
		--ticket: clamp(3rem, 8.5vh, 5.5rem);
		min-height: 0;
		display: grid;
		grid-template-rows: auto auto minmax(0, 1fr);
		justify-items: center;
		align-content: center;
		gap: clamp(0.5rem, 2vh, 1.5rem);
	}

	/* The drum: a rim, its spokes' hub and the coupons inside. */
	.drum {
		position: relative;
		width: var(--drum);
		aspect-ratio: 1;
		border-radius: 50%;
		border: calc(var(--drum) * 0.045) solid color-mix(in srgb, var(--stage-text) 70%, transparent);
		background:
			repeating-conic-gradient(from 0deg, color-mix(in srgb, var(--stage-text) 10%, transparent) 0 2deg, transparent 2deg 45deg),
			radial-gradient(circle, color-mix(in srgb, var(--accent) 16%, var(--stage-ink)), var(--stage-bg) 72%);
		box-shadow:
			inset 0 0 calc(var(--drum) * 0.12) #000,
			0 0 calc(var(--drum) * 0.2) color-mix(in srgb, var(--accent) 18%, transparent);
		overflow: hidden;
	}

	.tumble {
		position: absolute;
		inset: 0;
	}

	.mixing .tumble,
	.mixing .drum {
		animation: turn 1.4s linear infinite;
	}

	/* The rim turns slower than the coupons tumbling inside it. */
	.mixing .drum {
		animation-duration: 3.2s;
	}

	.stub {
		position: absolute;
		left: 50%;
		top: 50%;
		width: 22%;
		height: 12%;
		margin: -6% 0 0 -11%;
		border-radius: 0.2rem;
		background: var(--stage-text);
		opacity: 0.85;
		transform: rotate(var(--angle)) translate(calc(var(--drum) * var(--radius))) rotate(var(--tilt));
	}

	.stub.accent {
		background: var(--accent);
	}

	.mixing .stub {
		animation: flutter var(--flutter) ease-in-out infinite alternate;
	}

	.hub {
		position: absolute;
		left: 50%;
		top: 50%;
		width: 14%;
		aspect-ratio: 1;
		translate: -50% -50%;
		border-radius: 50%;
		background: color-mix(in srgb, var(--stage-text) 75%, transparent);
	}

	.stand {
		width: calc(var(--drum) * 0.7);
		height: calc(var(--drum) * 0.06);
		margin-top: calc(var(--drum) * -0.06);
		border-radius: 999px;
		background: color-mix(in srgb, var(--stage-text) 30%, transparent);
	}

	.lanes {
		width: 100%;
		display: grid;
		gap: clamp(0.4rem, 1.4vh, 1rem);
		align-content: center;
	}

	.lane {
		position: relative;
		height: var(--ticket);
		overflow: hidden;
		container-type: inline-size;
		mask-image: linear-gradient(to right, transparent, #000 8%, #000 92%, transparent);
	}

	.track {
		position: absolute;
		inset-block: 0;
		left: 0;
		display: flex;
		gap: clamp(0.75rem, 2vw, 2rem);
		width: max-content;
		will-change: translate;
		animation: pass var(--duration) linear var(--delay) both;
	}

	.lane.reverse .track {
		animation-direction: reverse;
	}

	/* A coupon stub: notches on both sides and a perforation before the number. */
	.ticket {
		position: relative;
		height: var(--ticket);
		display: flex;
		align-items: center;
		gap: 0.5em;
		padding: 0 calc(var(--ticket) * 0.45) 0 calc(var(--ticket) * 0.55);
		background: var(--stage-ink);
		color: var(--stage-text);
		white-space: nowrap;
		mask:
			radial-gradient(circle at 0 50%, #0000 calc(var(--ticket) * 0.14), #000 calc(var(--ticket) * 0.15)) left / 51% 100% no-repeat,
			radial-gradient(circle at 100% 50%, #0000 calc(var(--ticket) * 0.14), #000 calc(var(--ticket) * 0.15)) right / 51% 100% no-repeat;
	}

	.ticket::before {
		content: '';
		position: absolute;
		left: calc(var(--ticket) * 0.28);
		inset-block: 18%;
		border-left: 0.18rem dashed var(--accent);
	}

	.number {
		font: 800 calc(var(--ticket) * 0.5) / 1 var(--font-display);
		font-variant-numeric: tabular-nums;
		letter-spacing: 0.04em;
	}

	.name {
		font-size: calc(var(--ticket) * 0.3);
		font-weight: 600;
		color: var(--stage-muted);
	}

	@keyframes turn {
		to {
			rotate: 1turn;
		}
	}

	@keyframes flutter {
		to {
			transform: rotate(var(--angle)) translate(calc(var(--drum) * var(--radius) * 0.7)) rotate(calc(var(--tilt) + 160deg));
		}
	}

	@keyframes pass {
		from {
			translate: 100cqw 0;
		}
		to {
			translate: -100% 0;
		}
	}

	/* Reduced motion: the drum at rest and the batch still, laid out to read. */
	@media (prefers-reduced-motion: reduce) {
		.mixing .tumble,
		.mixing .drum,
		.mixing .stub {
			animation: none;
		}

		.urn {
			--drum: clamp(6rem, min(20vh, 30vw), 12rem);
			--ticket: clamp(2.6rem, 6.5vh, 4rem);
		}

		/* One centred wrap of the whole batch instead of lanes. */
		.lanes {
			display: flex;
			flex-wrap: wrap;
			justify-content: center;
			gap: 0.5rem clamp(0.75rem, 2vw, 2rem);
		}

		.lane,
		.track {
			display: contents;
		}

		.ticket {
			animation: settle 0.6s linear both;
		}

		@keyframes settle {
			from {
				opacity: 0;
			}
		}
	}
</style>
