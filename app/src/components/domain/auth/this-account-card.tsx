import { useState } from 'react';
import { InputField, useAppForm } from '@/components/app-form';
import { CardLayout } from '@/components/card-layout';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { CodeBlock } from '@/components/ui/code';
import { CopyButton } from '@/components/ui/copy-button';
import type { SignInLink } from '@/lib/api';
import { failureMessage } from '@/lib/failure-message';
import { formatDateTime } from '@/lib/format';
import { useChangeEmail, useCreateSignInLink, useMe } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/**
 * Builds a link's address on this router.
 *
 * @param token - The link's token.
 * @returns The address, with the token in its fragment, which no server or proxy is sent.
 */
function linkUrl(token: string): string {
  return `${window.location.origin}/auth/link#token=${encodeURIComponent(token)}`;
}

/**
 * The Your account card of Settings: the address you are known by, and a link that signs another device in.
 *
 * @returns The card.
 */
export function ThisAccountCard() {
  const toasts = useToasts();
  const me = useMe();
  const change = useChangeEmail();
  const create = useCreateSignInLink();
  const [link, setLink] = useState<SignInLink | null>(null);
  const form = useAppForm({
    defaultValues: { email: '' },
    onSubmit: async ({ value }) => {
      try {
        await change.mutateAsync(value.email.trim());
        form.reset();
        toasts.success('Changed your address');
      } catch {
        // Said under the form, from the mutation's error.
      }
    },
  });

  return (
    <CardLayout
      level={2}
      title="Your account"
      description={me.data ? `Signed in as ${me.data.email}.` : undefined}
      contentClassName="flex flex-col gap-6"
      contentSlot={
        <>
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
              label="New address"
              type="email"
              autoComplete="email"
              required
              description="Until a provider vouches for your address you may change it. A provider finds your account by it."
              validators={{ onChange: ({ value }) => (value.trim() === '' ? 'Give the address.' : undefined) }}
            />
            {change.isError && (
              <Alert variant="destructive" title="Couldn't change it" description={failureMessage(change.error)} />
            )}
            <form.AppForm>
              <form.SubmitButton createLabel="Change address" loadingLabel="Changing…" />
            </form.AppForm>
          </form>
          <div className="flex flex-col gap-3">
            <p className="text-sm text-foreground/60">
              Sign in on another device: open the link there. It works once, for a few minutes, as you.
            </p>
            {link === null ? (
              <div>
                <Button
                  variant="outline"
                  loading={create.isPending}
                  onClick={() => create.mutate(undefined, { onSuccess: setLink, onError: toasts.apiError })}
                  content="Make a sign-in link"
                />
              </div>
            ) : (
              <CodeBlock
                wrap
                title={`Works until ${formatDateTime(link.expiresAt)}`}
                content={linkUrl(link.token)}
                actionSlot={
                  <CopyButton
                    variant="ghost"
                    value={linkUrl(link.token)}
                    label="Copy sign-in link"
                    onError={toasts.copyError}
                  />
                }
              />
            )}
          </div>
        </>
      }
    />
  );
}
