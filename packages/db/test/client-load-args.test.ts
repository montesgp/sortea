import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ClientPackRefusedError } from '../src/client-pack';
import { clientLoadUsage, clientPackPath, parseClientLoadArgs } from '../src/scripts/client-load-args';

const root = mkdtempSync(join(tmpdir(), 'client-load-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function refused(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(ClientPackRefusedError);
		return (error as Error).message;
	}
	throw new Error('expected a refusal');
}

describe('pnpm client:load arguments', () => {
	it('takes the client, --update and --host', () => {
		expect(parseClientLoadArgs(['acme'])).toEqual({ client: 'acme', update: false });
		expect(parseClientLoadArgs(['--update', 'acme', '--host', 'Tienda.Example.com'])).toEqual({ client: 'acme', update: true, host: 'tienda.example.com' });
	});

	it('takes --catalog only together with --update', () => {
		expect(parseClientLoadArgs(['acme', '--update', '--catalog'])).toEqual({ client: 'acme', update: true, catalog: true });
		expect(refused(() => parseClientLoadArgs(['acme', '--catalog']))).toBe(`--catalog updates the products of an existing organization; pass it with --update. ${clientLoadUsage}`);
		expect(clientLoadUsage).toBe('Usage: pnpm client:load <client> [--update [--catalog [--overwrite-admin-edits]] [--campaign] | --update [--legal-only] [--announce-rules [--with-chances]]] [--host <hostname>]');
	});

	it('takes --campaign only together with --update (launch prep 2026-11-10, S4)', () => {
		expect(parseClientLoadArgs(['acme', '--update', '--campaign'])).toEqual({ client: 'acme', update: true, campaign: true });
		expect(parseClientLoadArgs(['acme', '--update', '--catalog', '--campaign'])).toEqual({ client: 'acme', update: true, catalog: true, campaign: true });
		expect(refused(() => parseClientLoadArgs(['acme', '--campaign']))).toBe(`--campaign adds the pack's campaign to an existing organization; pass it with --update. ${clientLoadUsage}`);
	});

	// Owner feedback 2026-11-15e S2: overwriting a product edited in the admin is an explicit choice.
	it('takes --overwrite-admin-edits only together with --catalog', () => {
		expect(parseClientLoadArgs(['acme', '--update', '--catalog', '--overwrite-admin-edits'])).toEqual({ client: 'acme', update: true, catalog: true, overwriteAdminEdits: true });
		expect(() => parseClientLoadArgs(['acme', '--update', '--overwrite-admin-edits'])).toThrow(
			'--overwrite-admin-edits writes the pack over products edited in the admin; pass it with --update --catalog. Usage: pnpm client:load <client> [--update [--catalog [--overwrite-admin-edits]] [--campaign] | --update [--legal-only] [--announce-rules [--with-chances]]] [--host <hostname>]'
		);
	});

	// odd/tasks/direct-raffle-checkout.md S26: publish only the legal texts, or a new announced version of the bases.
	it('takes --legal-only and --announce-rules only with --update, alone or together, never with --catalog or --campaign', () => {
		expect(parseClientLoadArgs(['acme', '--update', '--legal-only'])).toEqual({ client: 'acme', update: true, legalOnly: true });
		expect(parseClientLoadArgs(['acme', '--update', '--announce-rules'])).toEqual({ client: 'acme', update: true, announceRules: true });
		expect(parseClientLoadArgs(['acme', '--update', '--legal-only', '--announce-rules', '--host', 'a.test'])).toEqual({ client: 'acme', update: true, legalOnly: true, announceRules: true, host: 'a.test' });
		expect(refused(() => parseClientLoadArgs(['acme', '--legal-only']))).toBe(`--legal-only publishes the legal texts of an existing organization; pass it with --update. ${clientLoadUsage}`);
		expect(refused(() => parseClientLoadArgs(['acme', '--announce-rules']))).toBe(`--announce-rules adds a version of the bases of an existing campaign; pass it with --update. ${clientLoadUsage}`);
		for (const other of ['--catalog', '--campaign']) {
			expect(refused(() => parseClientLoadArgs(['acme', '--update', '--legal-only', other]))).toBe(
				`--legal-only and --announce-rules change only the legal texts and the bases; run ${other} on its own. ${clientLoadUsage}`
			);
			expect(refused(() => parseClientLoadArgs(['acme', '--update', '--announce-rules', other]))).toBe(
				`--legal-only and --announce-rules change only the legal texts and the bases; run ${other} on its own. ${clientLoadUsage}`
			);
		}
	});

	// odd/tasks/raffle-upgrade-2026-12-23.md S2: the new bases may bring the pack's chances, only when asked.
	it('takes --with-chances only together with --announce-rules', () => {
		expect(parseClientLoadArgs(['acme', '--update', '--announce-rules', '--with-chances'])).toEqual({ client: 'acme', update: true, announceRules: true, withChances: true });
		expect(parseClientLoadArgs(['acme', '--update', '--legal-only', '--announce-rules', '--with-chances'])).toEqual({ client: 'acme', update: true, legalOnly: true, announceRules: true, withChances: true });
		// Without it, the result is the one before the flag existed: no withChances key at all.
		expect(Object.keys(parseClientLoadArgs(['acme', '--update', '--announce-rules']))).toEqual(['client', 'update', 'announceRules']);
		for (const argv of [['acme', '--with-chances'], ['acme', '--update', '--with-chances'], ['acme', '--update', '--legal-only', '--with-chances']]) {
			expect(refused(() => parseClientLoadArgs(argv))).toBe(`--with-chances publishes the pack's chances with its new bases; pass it with --update --announce-rules. ${clientLoadUsage}`);
		}
		expect(refused(() => parseClientLoadArgs(['acme', '--update', '--announce-rules', '--with-chances', '--catalog']))).toBe(
			`--legal-only and --announce-rules change only the legal texts and the bases; run --catalog on its own. ${clientLoadUsage}`
		);
	});

	it('refuses anything else with the usage', () => {
		expect(refused(() => parseClientLoadArgs([]))).toBe(clientLoadUsage);
		expect(refused(() => parseClientLoadArgs(['a', 'b']))).toBe(clientLoadUsage);
		expect(refused(() => parseClientLoadArgs(['acme', '--force']))).toBe(`Unexpected argument --force. ${clientLoadUsage}`);
		expect(refused(() => parseClientLoadArgs(['acme', '--host']))).toBe(`--host needs a hostname. ${clientLoadUsage}`);
		expect(refused(() => parseClientLoadArgs(['../acme']))).toBe('../acme is not a client name: use lowercase letters, digits and dashes.');
	});

	it('finds the pack under clients/, and says where packs live when it is missing', () => {
		mkdirSync(join(root, 'clients', 'acme'), { recursive: true });
		writeFileSync(join(root, 'clients', 'acme', 'pack.ts'), 'export const pack = {};\n');
		expect(clientPackPath(root, 'acme')).toBe(join(root, 'clients', 'acme', 'pack.ts'));
		expect(refused(() => clientPackPath(root, 'other'))).toBe('No client pack at clients/other/pack.ts. Client packs live only in the private repository, never in the public copy.');
	});
});
