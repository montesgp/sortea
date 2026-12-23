import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ClientPackRefusedError } from '../client-pack';

export const clientLoadUsage = 'Usage: pnpm client:load <client> [--update [--catalog [--overwrite-admin-edits]] [--campaign] | --update [--legal-only] [--announce-rules [--with-chances]]] [--host <hostname>]';

export interface ClientLoadArgs {
	client: string;
	update: boolean;
	/** With `update`: also create missing products and update existing ones, files included. */
	catalog?: boolean;
	/** With `update`: also add the pack's campaign, as a draft, when the organization has none with its slug. */
	campaign?: boolean;
	/** With `catalog`: write the pack over products edited in the admin since the pack last wrote them (2026-11-15e S2). */
	overwriteAdminEdits?: boolean;
	/** With `update`: publish only the legal texts and their versions, nothing else of the organization (direct-raffle-checkout S26). */
	legalOnly?: boolean;
	/** With `update`: add the pack's bases as a new announced version of its open campaign (direct-raffle-checkout S26). */
	announceRules?: boolean;
	/** With `announceRules`: the new version takes the pack's chances per unit too (raffle-upgrade-2026-12-23 S2). */
	withChances?: boolean;
	/** Binds only this host instead of the pack's list, for a deployed environment's domain. */
	host?: string;
}

export function parseClientLoadArgs(argv: string[]): ClientLoadArgs {
	const positional: string[] = [];
	let update = false;
	let catalog = false;
	let campaign = false;
	let overwriteAdminEdits = false;
	let legalOnly = false;
	let announceRules = false;
	let withChances = false;
	let host: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		if (arg === '--update') update = true;
		else if (arg === '--catalog') catalog = true;
		else if (arg === '--campaign') campaign = true;
		else if (arg === '--overwrite-admin-edits') overwriteAdminEdits = true;
		else if (arg === '--legal-only') legalOnly = true;
		else if (arg === '--announce-rules') announceRules = true;
		else if (arg === '--with-chances') withChances = true;
		else if (arg === '--host') {
			host = argv[++i];
			if (!host || host.startsWith('-')) throw new ClientPackRefusedError(`--host needs a hostname. ${clientLoadUsage}`);
		} else if (arg.startsWith('-')) throw new ClientPackRefusedError(`Unexpected argument ${arg}. ${clientLoadUsage}`);
		else positional.push(arg);
	}
	const [client] = positional;
	if (!client || positional.length > 1) throw new ClientPackRefusedError(clientLoadUsage);
	if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(client)) throw new ClientPackRefusedError(`${client} is not a client name: use lowercase letters, digits and dashes.`);
	if (catalog && !update) throw new ClientPackRefusedError(`--catalog updates the products of an existing organization; pass it with --update. ${clientLoadUsage}`);
	if (campaign && !update) throw new ClientPackRefusedError(`--campaign adds the pack's campaign to an existing organization; pass it with --update. ${clientLoadUsage}`);
	if (legalOnly && !update) throw new ClientPackRefusedError(`--legal-only publishes the legal texts of an existing organization; pass it with --update. ${clientLoadUsage}`);
	if (announceRules && !update) throw new ClientPackRefusedError(`--announce-rules adds a version of the bases of an existing campaign; pass it with --update. ${clientLoadUsage}`);
	if (withChances && !(update && announceRules)) {
		throw new ClientPackRefusedError(`--with-chances publishes the pack's chances with its new bases; pass it with --update --announce-rules. ${clientLoadUsage}`);
	}
	if ((legalOnly || announceRules) && (catalog || campaign)) {
		throw new ClientPackRefusedError(`--legal-only and --announce-rules change only the legal texts and the bases; run ${catalog ? '--catalog' : '--campaign'} on its own. ${clientLoadUsage}`);
	}
	if (overwriteAdminEdits && !catalog) {
		throw new ClientPackRefusedError(`--overwrite-admin-edits writes the pack over products edited in the admin; pass it with --update --catalog. ${clientLoadUsage}`);
	}
	return {
		client,
		update,
		...(catalog ? { catalog } : {}),
		...(overwriteAdminEdits ? { overwriteAdminEdits } : {}),
		...(campaign ? { campaign } : {}),
		...(legalOnly ? { legalOnly } : {}),
		...(announceRules ? { announceRules } : {}),
		...(withChances ? { withChances } : {}),
		...(host ? { host: host.toLowerCase() } : {})
	};
}

/** `clients/<client>/files`: the pack's real product files, kept outside git (packages/db/src/client-files.ts). */
export function clientFilesDir(repositoryRoot: string, client: string): string {
	return resolve(repositoryRoot, 'clients', client, 'files');
}

/** `clients/<client>/pack.ts` under the repository root; the directory exists only in the private repository. */
export function clientPackPath(repositoryRoot: string, client: string): string {
	const path = resolve(repositoryRoot, 'clients', client, 'pack.ts');
	if (!existsSync(path)) {
		throw new ClientPackRefusedError(`No client pack at clients/${client}/pack.ts. Client packs live only in the private repository, never in the public copy.`);
	}
	return path;
}
