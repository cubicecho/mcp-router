import {
  ClientAuthMethod,
  discover,
  PairingError,
  PairingFailure,
  pairedProviderRow,
  providerIdFor,
  type RegisteredClient,
  updateClientRedirect,
} from '@cubicecho/better-auth-oidc-pairing';
import { oidcRedirectUri } from '@cubicecho/server-kit/http';
import { eq } from 'drizzle-orm';
import { OIDC_PROVIDER_ID } from '../config/env.ts';
import { AUTH_DEFAULTS } from '../core/defaults.ts';
import type { DB } from '../db/client.ts';
import { accounts } from '../db/tables/accounts.ts';
import { oidcSettings } from '../db/tables/oidc-settings.ts';
import { ssoProviders } from '../db/tables/sso-providers.ts';

// Moves the pairing of a router before 4.0 from `oidc_settings` to `sso_providers`. It runs at boot, before the auth
// instance is built, which trusts the providers it finds at its first request.
//
// The provider registered the old callback, so the client is moved to the new one there first (RFC 7592). Accounts that
// signed in through the pairing are under the old id, `oidc`, which is the environment's provider's when there is one.

/** The failures trying again will not cure: the pairing has to be made anew. */
const FINAL_FAILURES: readonly PairingFailure[] = [
  PairingFailure.Expired,
  PairingFailure.NotManaged,
  PairingFailure.Refused,
  PairingFailure.NoRegistration,
];

/** What moving the pairing did. */
export const PairingMove = {
  /** There was nothing to move. */
  None: 'none',
  /** The pairing is a row of `sso_providers` now. */
  Moved: 'moved',
  /** The provider would not move the client, so the pairing is gone and has to be made again. */
  Dropped: 'dropped',
  /** The provider could not be reached. The old row stays, and the next boot tries again. */
  Deferred: 'deferred',
} as const;
/** One of the values in {@link PairingMove}. */
export type PairingMove = (typeof PairingMove)[keyof typeof PairingMove];

/** What moving a pairing needs to know. */
export interface MoveOptions {
  /** The router's address, which the new callback is under. */
  baseUrl: string;
  /** Whether the environment names a provider: the accounts under `oidc` are then its own, and stay. */
  hasEnvProvider: boolean;
}

/** What happened to a pairing. */
export interface MoveResult {
  move: PairingMove;
  /** Why it was not moved. */
  reason?: string;
}

/**
 * Moves the old pairing, if there is one.
 *
 * @param db - The database. Migrations must have run.
 * @param options - The router's address, and whether the environment names a provider.
 * @returns What it did.
 */
export async function movePairing(db: DB, { baseUrl, hasEnvProvider }: MoveOptions): Promise<MoveResult> {
  const [row] = await db.select().from(oidcSettings).limit(1);
  if (row === undefined) {
    return { move: PairingMove.None };
  }
  const settings = { providerTimeoutMs: AUTH_DEFAULTS.oidcPairingTimeoutMs };
  const taken = await db.select({ providerId: ssoProviders.providerId }).from(ssoProviders);
  const providerId = providerIdFor(
    row.name,
    taken.map((provider) => provider.providerId),
  );
  const client: RegisteredClient = {
    issuer: row.issuer,
    clientId: row.clientId,
    clientSecret: row.clientSecret,
    clientAuth: row.clientAuth === ClientAuthMethod.Post ? ClientAuthMethod.Post : ClientAuthMethod.Basic,
    registrationAccessToken: row.registrationAccessToken,
    registrationClientUri: row.registrationClientUri,
  };
  try {
    const provider = await discover(row.issuer, settings);
    const moved = await updateClientRedirect(client, oidcRedirectUri(baseUrl, providerId), settings);
    const { clientSecret } = moved;
    if (clientSecret === null) {
      throw new PairingError(PairingFailure.Refused, 'The provider holds no client secret for this pairing.');
    }
    await db.transaction(async (tx) => {
      await tx
        .insert(ssoProviders)
        .values(pairedProviderRow(providerId, row.name, { ...moved, clientSecret }, provider));
      if (hasEnvProvider === false) {
        await tx.update(accounts).set({ providerId }).where(eq(accounts.providerId, OIDC_PROVIDER_ID));
      }
      await tx.delete(oidcSettings);
    });
    return { move: PairingMove.Moved };
  } catch (error) {
    if (error instanceof PairingError === false) {
      throw error;
    }
    const isFinal = FINAL_FAILURES.includes(error.reason);
    if (isFinal) {
      await db.delete(oidcSettings);
      return { move: PairingMove.Dropped, reason: error.message };
    }
    return { move: PairingMove.Deferred, reason: error.message };
  }
}
