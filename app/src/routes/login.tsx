import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { InputField, useAppForm } from '@/components/app-form';
import { CenteredCardLayout } from '@/components/centered-card-layout';
import { PairProviderForm } from '@/components/domain/auth/pair-provider-form';
import { LoadError } from '@/components/load-state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Code } from '@/components/ui/code';
import { KeyRound } from '@/components/ui/icons';
import type { AuthConfig } from '@/lib/api';
import { failureMessage } from '@/lib/failure-message';
import { formatDateTime } from '@/lib/format';
import { safeNextPath } from '@/lib/next-path';
import { useAuthConfig, useSetUp } from '@/lib/queries';

/** What the sign-in page is opened with. */
interface LoginSearch {
  /** Set by the provider sign-in's callback when it failed, whatever its code. */
  error?: string;
  /** Where to go once signed in: a path on this origin. */
  next?: string;
}

/** The `/login` route: the sign-in page, and setting a new router up. */
export const Route = createFileRoute('/login')({
  validateSearch: (search: Record<string, unknown>): LoginSearch => ({
    error: typeof search.error === 'string' ? search.error : undefined,
    next: safeNextPath(search.next),
  }),
  component: LoginPage,
});

/** What a failed provider sign-in says, whatever code the callback sent back. */
const SIGN_IN_FAILED = "Signing in with your provider didn't finish. Try again, or ask whoever runs the provider.";

/** How a router with no account is set up. */
type Setup = NonNullable<AuthConfig['authConfig']['setup']>;

/**
 * Says where the setup code is.
 *
 * @param setup - How the router is set up.
 * @returns The line under the code's field.
 */
function codeHint({ codeIsInLog }: Setup) {
  return codeIsInLog ? (
    <>
      The router printed it at start-up: look for <Code>[setup]</Code> in its log.
    </>
  ) : (
    <>
      The <Code>SETUP_CODE</Code> the router was started with.
    </>
  );
}

/**
 * Makes a new router's first account, its admin, and signs it in.
 *
 * @param props.setup - How the router is set up.
 * @param props.onSetUp - Called once signed in.
 * @returns The form.
 */
function SetupForm({ setup, onSetUp }: { setup: Setup; onSetUp: () => void }) {
  const setUp = useSetUp();
  const form = useAppForm({
    defaultValues: { email: '', confirm: '', code: '' },
    onSubmit: async ({ value }) => {
      try {
        await setUp.mutateAsync({ email: value.email.trim(), code: setup.needsCode ? value.code.trim() : null });
        onSetUp();
      } catch {
        // Said under the form, from the mutation's error.
      }
    },
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        form.handleSubmit();
      }}
      className="flex flex-col gap-4"
    >
      <InputField
        form={form}
        name="email"
        label="Your email address"
        type="email"
        autoComplete="email"
        required
        description="Nothing is sent to it. A provider you sign in through later finds your account by it."
        validators={{ onChange: ({ value }) => (value.trim() === '' ? 'Give your address.' : undefined) }}
      />
      <InputField
        form={form}
        name="confirm"
        label="The same address again"
        type="email"
        autoComplete="email"
        required
        validators={{
          onChangeListenTo: ['email'],
          onChange: ({ value, fieldApi }) =>
            value.trim() === fieldApi.form.getFieldValue('email').trim() ? undefined : 'The two addresses differ.',
        }}
      />
      {setup.needsCode && (
        <InputField
          form={form}
          name="code"
          label="Setup code"
          autoComplete="off"
          required
          description={codeHint(setup)}
          validators={{ onChange: ({ value }) => (value.trim() === '' ? 'Give the setup code.' : undefined) }}
        />
      )}
      {setUp.isError && (
        <Alert variant="destructive" title="Couldn't set the router up" description={failureMessage(setUp.error)} />
      )}
      <form.AppForm>
        <form.SubmitButton createLabel="Set up MCP Router" loadingLabel="Setting up…" />
      </form.AppForm>
    </form>
  );
}

/**
 * The sign-in page: a button per provider, and on a new router the setup form, or pairing a provider instead.
 *
 * @returns The page, a card on its own.
 */
function LoginPage() {
  const navigate = useNavigate();
  const { error, next } = Route.useSearch();
  const config = useAuthConfig();
  const open = () => navigate({ href: next ?? '/', replace: true });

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
  const setup = config.data?.authConfig.setup ?? null;
  const hasProvider = providers.length > 0;
  const hasNoWay = config.data !== undefined && setup === null && hasProvider === false;
  const description =
    setup === null
      ? undefined
      : `This router has no account yet. Whoever sets it up is its admin.${
          setup.endsAt ? ` Anyone who can reach it may, until ${formatDateTime(setup.endsAt)}.` : ''
        }`;

  return (
    <CenteredCardLayout
      iconSlot={<KeyRound />}
      title={setup === null ? 'Sign in to MCP Router' : 'Set up MCP Router'}
      description={description}
      loading={config.isPending}
      contentClassName="flex flex-col gap-4"
      contentSlot={
        <>
          {error !== undefined && <Alert variant="destructive" description={SIGN_IN_FAILED} />}
          {setup !== null && <SetupForm setup={setup} onSetUp={open} />}
          {setup !== null && hasProvider === false && (
            <details className="text-sm">
              <summary className="cursor-pointer">Or sign in through a provider first</summary>
              <div className="pt-4">
                <PairProviderForm />
              </div>
            </details>
          )}
          {hasNoWay && (
            <Alert
              variant="warning"
              title="No way to sign in"
              description={
                <>
                  Whoever runs this router can print a sign-in link with <Code>node server/src/recover.ts</Code>, or set{' '}
                  <Code>OIDC_ISSUER</Code>.
                </>
              }
            />
          )}
        </>
      }
      footerActionsSlot={providers.map(({ name, signInUrl }) => (
        // Full-page navigations to the server, not fetches: the provider's pages follow.
        <Button
          key={signInUrl}
          variant={setup === null ? 'default' : 'outline'}
          linkSlot={<a href={signInUrl} />}
          content={`Sign in with ${name}`}
        />
      ))}
    />
  );
}
