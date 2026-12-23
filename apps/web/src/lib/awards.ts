/** Spanish copy for award operations (AC-06). */

export const slotStateLabel: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }> = {
	empty: { label: 'Sin resultado', tone: 'neutral' },
	verifying: { label: 'Verificando', tone: 'warn' },
	accepted: { label: 'Aceptado, falta entregar', tone: 'warn' },
	delivered: { label: 'Entregado', tone: 'ok' },
	exhausted: { label: 'Sin suplentes disponibles', tone: 'bad' },
	/** A quiniela unit the recorded draw did not match (ADR 0014 §5). */
	vacant: { label: 'Vacante', tone: 'bad' },
	/** Declared void with a reason: nobody can win it any more (T13). */
	void: { label: 'Desierto', tone: 'neutral' }
};

export const awardStatusLabel: Record<string, string> = {
	pending_verification: 'Pendiente',
	accepted: 'Aceptó',
	declined: 'Rechazó o no reclamó',
	void: 'Anulado',
	substituted: 'Reemplazado'
};

export const fulfillmentLabel: Record<string, string> = {
	pending: 'Entrega pendiente',
	scheduled: 'Entrega coordinada',
	delivered: 'Entregado',
	failed: 'Entrega fallida'
};

export function roleLabel(role: 'winner' | 'alternate', rank: number): string {
	return role === 'winner' ? 'Ganador' : `Suplente ${rank}`;
}

/** Next delivery states an operator can pick, mirroring the API's rules. */
export function fulfillmentOptions(current: string | null): string[] {
	const next: Record<string, string[]> = {
		pending: ['scheduled', 'delivered', 'failed'],
		scheduled: ['delivered', 'failed', 'pending'],
		failed: ['scheduled', 'pending'],
		delivered: []
	};
	return current === null ? ['pending', 'scheduled', 'delivered'] : (next[current] ?? []);
}

/** Coupon numbers typed in a form; blank fields are skipped, anything else must be a whole number. */
export function parseEntryNumbers(values: readonly string[]): number[] | null {
	const numbers: number[] = [];
	for (const value of values) {
		// "#42", "0042" and "N.º 0042" all name coupon 42; coupons start at 0000 (ADR 0014 §1).
		const text = value.trim().replace(/^(#|N\.º\s*)/i, '');
		if (!text) continue;
		if (!/^\d{1,9}$/.test(text)) return null;
		numbers.push(Number(text));
	}
	return numbers;
}

/** A winner on the public table: name and chances, the only fields the API sends (S5, owner-feedback-2026-11-14 S3; never the city, direct-raffle-checkout S25). */
export function winnerIdentityLabel(identity: { name: string; chances: number }): string {
	const chances = identity.chances === 1 ? '1 chance' : `${identity.chances} chances`;
	return `${identity.name}, con ${chances}`;
}

/**
 * Who holds an award in the panel, joining only what there is: a direct-link payer Mercado Pago gave
 * no email for has none (odd/tasks/direct-raffle-checkout.md S6).
 */
export function holderLine(holder: { name: string; email: string | null; phone: string | null; location: string | null }): string {
	return [holder.name, holder.email, holder.phone, holder.location].filter(Boolean).join(' · ');
}

export function deliveredLabel(delivered: number, quantity: number): string {
	return `${delivered} de ${quantity} ${quantity === 1 ? 'entregado' : 'entregados'}`;
}
