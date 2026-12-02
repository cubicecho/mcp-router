import { SsoSource } from '@/__generated__/graphql';
import { CardLayout } from '@/components/card-layout';
import { ConfirmButton } from '@/components/confirm-button';
import { PairProviderForm } from '@/components/domain/auth/pair-provider-form';
import { LoadError } from '@/components/load-state';
import { PropertyList, PropertyRow } from '@/components/property-list';
import { Code } from '@/components/ui/code';
import { CopyButton } from '@/components/ui/copy-button';
import type { SsoSetup } from '@/lib/api';
import { useSsoSetup, useUnpairSso } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/** One provider as Settings lists it. */
type Provider = SsoSetup['providers'][number];

/**
 * Says where a provider comes from, and who it is for a caller who may change it.
 *
 * @param provider - The provider.
 * @returns The hint under the provider's row.
 */
function sourceHint({ source, issuer }: Provider) {
  if (source === SsoSource.Env) {
    return (
      <>
        Set by <Code>OIDC_ISSUER</Code> in the server's environment. Change it there.
      </>
    );
  }
  return issuer ? `Paired from a setup URL, at ${issuer}` : 'Paired from a setup URL.';
}

/**
 * Says that there is no provider, and what to do about it.
 *
 * @param setup - How sign-in is set up.
 * @returns The hint under the empty row.
 */
function noneHint({ canPair }: SsoSetup) {
  return canPair
    ? 'None yet. Connect one below with the setup URL your provider gives you.'
    : 'None yet. Only the admin can connect one.';
}

/**
 * Disconnects one paired provider, after asking.
 *
 * @param props.provider - The provider.
 * @returns The button.
 */
function DisconnectButton({ provider: { providerId, name } }: { provider: Provider }) {
  const toasts = useToasts();
  const unpair = useUnpairSso();
  return (
    <ConfirmButton
      title={`Disconnect ${name}?`}
      description={`The sign-in page stops offering ${name}, and the router's client there is deleted.`}
      confirmLabel="Disconnect provider"
      loading={unpair.isPending}
      onConfirm={() =>
        unpair.mutate(providerId, {
          onSuccess: () => toasts.success(`Disconnected ${name}`),
          onError: toasts.apiError,
        })
      }
      content={`Disconnect ${name}`}
    />
  );
}

/**
 * The Sign-in card of Settings: which OIDC providers people sign in with, where each comes from, and the redirect URI to
 * register with a provider by hand. Pairs a provider, or disconnects a paired one, where the caller may.
 *
 * @returns The card.
 */
export function SignInCard() {
  const toasts = useToasts();
  const query = useSsoSetup();
  const setup = query.data;
  const pairedCount = setup?.providers.filter(({ source }) => source === SsoSource.Paired).length ?? 0;
  const canConnect = setup?.canPair === true && pairedCount < setup.maxProviders;

  return (
    <CardLayout
      level={2}
      title="Sign-in"
      description="How you sign in to this page. MCP clients and agents use API keys instead."
      loading={query.isPending}
      contentClassName="flex flex-col gap-4"
      contentSlot={
        query.isError ? (
          <LoadError error={query.error} onRetry={() => query.refetch()} what="how sign-in is set up" />
        ) : (
          setup && (
            <>
              <PropertyList
                contentSlot={
                  <>
                    {setup.providers.length === 0 && (
                      <PropertyRow label="Provider" value="None" hint={noneHint(setup)} />
                    )}
                    {setup.providers.map((provider) => (
                      <PropertyRow
                        key={provider.providerId}
                        label="Provider"
                        value={provider.name}
                        hint={sourceHint(provider)}
                        actionSlot={
                          provider.source === SsoSource.Paired &&
                          setup.canPair && <DisconnectButton provider={provider} />
                        }
                      />
                    ))}
                    <PropertyRow
                      label="Redirect URI"
                      value={setup.envRedirectUri}
                      valueClassName="break-all font-mono"
                      hint={
                        <>
                          Register it with your provider when you set <Code>OIDC_ISSUER</Code> by hand. Pairing from a
                          setup URL registers its own.
                        </>
                      }
                      actionSlot={
                        <CopyButton value={setup.envRedirectUri} label="Copy redirect URI" onError={toasts.copyError} />
                      }
                    />
                  </>
                }
              />
              {canConnect && (
                <>
                  <p className="text-muted-foreground text-sm">
                    Every provider can sign in as any address it vouches for, so connect only ones you trust.
                  </p>
                  <PairProviderForm onPaired={() => toasts.success('Connected the provider')} />
                </>
              )}
            </>
          )
        )
      }
    />
  );
}
