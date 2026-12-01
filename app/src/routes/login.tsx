import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { CenteredCardLayout } from '@/components/centered-card-layout';
import { PairProviderForm } from '@/components/domain/auth/pair-provider-form';
import { LoadError } from '@/components/load-state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Code } from '@/components/ui/code';
import { KeyRound } from '@/components/ui/icons';
import { Spinner } from '@/components/ui/spinner';
import { failureMessage } from '@/lib/failure-message';
import { safeNextPath } from '@/lib/next-path';
import { useAuthConfig, useSignInOnTrustedNetwork } from '@/lib/queries';
import { hasSignedOut } from '@/lib/session';

/** What the sign-in page is opened with. */
interface LoginSearch {
  /** Set by the provider sign-in's callback when it failed, whatever its code. */
  error?: string;
  /** Where to go once signed in: a path on this origin. */
  next?: string;
}

/** The `/login` route: the sign-in page. */
export const Route = createFileRoute('/login')({
  validateSearch: (search: Record<string, unknown>): LoginSearch => ({
    error: typeof search.error === 'string' ? search.error : undefined,
    next: safeNextPath(search.next),
  }),
  component: LoginPage,
});

/** What a failed provider sign-in says, whatever code the callback sent back. */
const SIGN_IN_FAILED = "Signing in with your provider didn't finish. Try again, or ask whoever runs the provider.";

/**
 * The sign-in page: the provider's button, an automatic sign-in on a trusted network, or pairing a provider.
 *
 * @returns The page, a card on its own.
 */
function LoginPage() {
  const navigate = useNavigate();
  const { error, next } = Route.useSearch();
  const config = useAuthConfig();
  const trusted = useSignInOnTrustedNetwork();
  const isTrusted = config.data?.authConfig.trustedNetwork === true;
  const open = () => navigate({ href: next ?? '/', replace: true });
  const signInOnTrustedNetwork = () => trusted.mutate(undefined, { onSuccess: open });
  // Read once: a sign-out in this tab means the user left on purpose, so the page waits for them.
  const [isWaiting] = useState(hasSignedOut);
  const isAutomatic = isTrusted && isWaiting === false;

  // Once: on a trusted network, opening the UI is signing in. Strict mode runs effects twice.
  const hasStarted = useRef(false);
  useEffect(() => {
    if (isAutomatic && hasStarted.current === false) {
      hasStarted.current = true;
      signInOnTrustedNetwork();
    }
  });

  if (config.isError) {
    return (
      <CenteredCardLayout
        iconSlot={<KeyRound />}
        title="Sign in"
        contentSlot={<LoadError error={config.error} onRetry={() => config.refetch()} what="how to sign in" />}
      />
    );
  }
  const providers = config.data?.authConfig.ssoProviders ?? [];
  const hasProvider = providers.length > 0;
  const canPair = config.data?.ssoSetup.canPair === true;
  const hasNoWay = config.data !== undefined && isTrusted === false && hasProvider === false && canPair === false;

  return (
    <CenteredCardLayout
      iconSlot={<KeyRound />}
      title="Sign in to MCP Router"
      description={
        isAutomatic
          ? 'This router is on a trusted network, so opening it signs you in.'
          : isTrusted
            ? 'You signed out. This router is on a trusted network, so signing in needs no password.'
            : hasProvider === false && canPair
              ? 'No sign-in provider is set up yet. Connect one to sign in with it.'
              : undefined
      }
      loading={config.isPending}
      contentClassName="flex flex-col gap-4"
      contentSlot={
        <>
          {error !== undefined && <Alert variant="destructive" description={SIGN_IN_FAILED} />}
          {isAutomatic && trusted.isError === false && <Spinner label="Signing in" />}
          {trusted.isError && (
            <Alert
              variant="destructive"
              title="Couldn't sign in"
              description={failureMessage(trusted.error)}
              actionSlot={<Button variant="outline" size="sm" onClick={signInOnTrustedNetwork} content="Try again" />}
            />
          )}
          {isTrusted === false && hasProvider === false && canPair && <PairProviderForm />}
          {hasNoWay && (
            <Alert
              variant="warning"
              title="No way to sign in yet"
              description={
                <>
                  Whoever runs this router needs to set <Code>OIDC_ISSUER</Code>, or <Code>SECURE_LOCAL_NET</Code> on a
                  private network.
                </>
              }
            />
          )}
        </>
      }
      footerActionsSlot={
        isTrusted && isWaiting
          ? // After a failure the alert's Try again takes over.
            trusted.isError === false && (
              <Button onClick={signInOnTrustedNetwork} loading={trusted.isPending} content="Sign in" />
            )
          : isTrusted === false &&
            // Full-page navigations to the server, not fetches: the provider's pages follow.
            providers.map(({ name, signInUrl }) => (
              <Button key={signInUrl} linkSlot={<a href={signInUrl} />} content={`Sign in with ${name}`} />
            ))
      }
    />
  );
}
