import { createFileRoute, Link, useLocation, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { CenteredCardLayout } from '@/components/centered-card-layout';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { KeyRound } from '@/components/ui/icons';
import { Spinner } from '@/components/ui/spinner';
import { useSpendSignInLink } from '@/lib/queries';

/** The `/auth/link` route: where a link from another device or the recovery command lands. */
export const Route = createFileRoute('/auth/link')({ component: LinkPage });

/**
 * Spends the link's token for a session, then opens the app.
 *
 * @returns A spinner while it does, or what to do when the link could not be spent.
 */
function LinkPage() {
  const navigate = useNavigate();
  const spend = useSpendSignInLink();
  // In the fragment, which no server or proxy is sent.
  const hash = useLocation({ select: (location) => location.hash });
  const [token] = useState(() => new URLSearchParams(hash).get('token') ?? undefined);
  // Once: the link works a single time, and strict mode runs effects twice.
  const hasSpent = useRef(false);
  useEffect(() => {
    if (hasSpent.current === false) {
      hasSpent.current = true;
      // Out of the address bar and the history, where it would outlive this page.
      navigate({ to: '/auth/link', hash: '', replace: true });
      if (token !== undefined) {
        spend.mutate(token, { onSuccess: () => navigate({ to: '/', replace: true }) });
      }
    }
  });

  const hasFailed = spend.isError || token === undefined;
  return (
    <CenteredCardLayout
      iconSlot={<KeyRound />}
      title={hasFailed ? "That link didn't work" : 'Signing in'}
      contentSlot={
        hasFailed ? (
          <Alert
            variant="destructive"
            description="A sign-in link works once, for a few minutes. Make another on a device that is signed in, or with the recovery command."
          />
        ) : (
          <Spinner label="Signing in" />
        )
      }
      footerActionsSlot={
        hasFailed && <Button variant="outline" linkSlot={<Link to="/login" />} content="Back to sign-in" />
      }
    />
  );
}
