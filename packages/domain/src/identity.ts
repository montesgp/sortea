/**
 * Identity documents (FR-ENTRY-01). A document number is never a primary key:
 * it is normalized and stored as a lookup identifier next to an internal UUID.
 * A person is their DNI, whatever the document's label (odd/tasks/buyer-identity-dni.md S2).
 */
/** The types a buyer picks on the checkout and Consultar forms. */
export const documentTypes = ['DNI', 'CUIT', 'PASSPORT'] as const;
export type DocumentType = (typeof documentTypes)[number];

/**
 * The types read from Mercado Pago's payer on a direct-link order (odd/tasks/direct-raffle-checkout.md
 * S5): the document it gives, CUIL included, or else the Mercado Pago payer id. Never offered on the forms.
 */
export const payerIdentityTypes = ['DNI', 'CUIT', 'CUIL', 'MP_PAYER'] as const;
export type PayerIdentityType = (typeof payerIdentityTypes)[number];

/** Every type a contact identifier may have (`app.document_type`): the form types, then those only Mercado Pago gives. */
export const identityTypes = [...documentTypes, 'CUIL', 'MP_PAYER'] as const;
export type IdentityType = (typeof identityTypes)[number];

export type NormalizedDocument<T extends IdentityType = DocumentType> =
	| { ok: true; type: T; number: string }
	| { ok: false; reason: 'empty' | 'invalid_format' | 'invalid_check_digit' };

/** What a document of type T is stored as: a person's CUIT or CUIL is their DNI. */
export type StoredType<T extends IdentityType> = T extends 'CUIT' | 'CUIL' ? T | 'DNI' : T;

/** The prefixes of a person's CUIT or CUIL; a company's (30, 33, 34) are none of these. */
const personPrefixes = ['20', '23', '24', '27'];

/**
 * The identifier a document is stored and matched as (odd/tasks/buyer-identity-dni.md S2): a DNI with
 * 8 digits, 7-digit ones zero-padded; a CUIT or CUIL with a valid check digit and a person's prefix is
 * that person's DNI, its digits 3 to 10; a company's CUIT keeps its 11 digits.
 */
export function normalizeDocument<T extends IdentityType>(type: T, raw: string): NormalizedDocument<StoredType<T>> {
	const trimmed = raw.trim();
	if (!trimmed) return { ok: false, reason: 'empty' };

	const kind: IdentityType = type;
	switch (kind) {
		case 'DNI': {
			const digits = trimmed.replace(/[\s.\-]/g, '');
			if (!/^\d{7,8}$/.test(digits)) return { ok: false, reason: 'invalid_format' };
			return { ok: true, type: type as StoredType<T>, number: digits.padStart(8, '0') };
		}
		// A CUIL is built like a CUIT: prefix, DNI and the same check digit.
		case 'CUIT':
		case 'CUIL': {
			const digits = trimmed.replace(/[\s.\-]/g, '');
			if (!/^\d{11}$/.test(digits)) return { ok: false, reason: 'invalid_format' };
			if (!isValidCuit(digits)) return { ok: false, reason: 'invalid_check_digit' };
			if (personPrefixes.includes(digits.slice(0, 2))) return { ok: true, type: 'DNI' as StoredType<T>, number: digits.slice(2, 10) };
			return { ok: true, type: type as StoredType<T>, number: digits };
		}
		case 'PASSPORT': {
			const value = trimmed.replace(/\s/g, '').toUpperCase();
			if (!/^[A-Z0-9]{6,12}$/.test(value)) return { ok: false, reason: 'invalid_format' };
			return { ok: true, type: type as StoredType<T>, number: value };
		}
		// Mercado Pago's numeric payer id, the identity of a payer who gave no document.
		case 'MP_PAYER': {
			if (!/^\d{1,20}$/.test(trimmed)) return { ok: false, reason: 'invalid_format' };
			return { ok: true, type: type as StoredType<T>, number: trimmed };
		}
	}
}

/** The documents Mercado Pago's `payer.identification` may give that identify a person here. */
const payerDocumentTypes: readonly PayerIdentityType[] = ['DNI', 'CUIT', 'CUIL'];

/**
 * The identity a direct-link payer is found by (odd/tasks/direct-raffle-checkout.md S5, L4, L6): the
 * document Mercado Pago gives (DNI, CUIT or CUIL), normalized, so a person's CUIT or CUIL is their DNI
 * (odd/tasks/buyer-identity-dni.md S2), else the Mercado Pago payer id. An invalid
 * number or another document type is ignored; null when neither identifies the payer.
 */
export function payerIdentity(payer: {
	id: string | null;
	identification: { type: string; number: string } | null;
}): { type: PayerIdentityType; number: string } | null {
	const type = payer.identification?.type.trim().toUpperCase();
	const documentType = payerDocumentTypes.find((candidate) => candidate === type);
	if (documentType) {
		const document = normalizeDocument(documentType, payer.identification!.number);
		if (document.ok) return { type: document.type, number: document.number };
	}
	if (payer.id === null) return null;
	const id = normalizeDocument('MP_PAYER', payer.id);
	return id.ok ? { type: id.type, number: id.number } : null;
}

/**
 * The identifiers a back-office search term stands for when it is a document number
 * (odd/tasks/direct-raffle-checkout.md S12): 7 or 8 digits are a DNI, 11 digits with a valid check digit
 * a CUIT or a CUIL, dots, dashes and spaces ignored, normalized as stored: a person's CUIT or CUIL is
 * their DNI (odd/tasks/buyer-identity-dni.md S2). Empty for anything else.
 */
export function documentSearch(term: string): { type: 'DNI' | 'CUIT' | 'CUIL'; number: string }[] {
	if (!/^[\d\s.\-]+$/.test(term)) return [];
	const digits = term.replace(/\D/g, '');
	const types = digits.length === 11 ? (['CUIT', 'CUIL'] as const) : (['DNI'] as const);
	const found: { type: 'DNI' | 'CUIT' | 'CUIL'; number: string }[] = [];
	for (const type of types) {
		const document = normalizeDocument(type, digits);
		if (document.ok && !found.some((seen) => seen.type === document.type && seen.number === document.number)) found.push({ type: document.type, number: document.number });
	}
	return found;
}

function isValidCuit(digits: string): boolean {
	const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
	const sum = weights.reduce((acc, weight, index) => acc + weight * Number(digits[index]), 0);
	const remainder = 11 - (sum % 11);
	const expected = remainder === 11 ? 0 : remainder === 10 ? 9 : remainder;
	return expected === Number(digits[10]);
}

/** Shows only the last three digits, e.g. `*****678`, for support and receipts. */
export function maskDocument(number: string): string {
	if (number.length <= 3) return '*'.repeat(number.length);
	return `${'*'.repeat(number.length - 3)}${number.slice(-3)}`;
}

/** `ju***@gmail.com`; used to tell a buyer where a code was sent without revealing the address. */
export function maskEmail(email: string): string {
	const [local = '', domain = ''] = email.split('@');
	const visible = local.slice(0, Math.min(2, Math.max(1, local.length - 1)));
	return `${visible}${'*'.repeat(Math.max(3, local.length - visible.length))}@${domain}`;
}

export function normalizeEmail(email: string): string {
	return email.trim().toLowerCase();
}
