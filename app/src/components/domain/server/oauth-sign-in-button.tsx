import { oauthResultMessageSchema } from '@mcp-router/shared';
import { type ComponentProps, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { KeyRound } from '@/components/ui/icons';
import { OAUTH_POPUP_DEFAULTS } from '@/lib/defaults';
import { useInvalidateServers, useStartServerOAuth } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/** The name the sign-in window is opened under, so a second click reuses it rather than stacking windows. */
const SIGN_IN_WINDOW = 'mcp-router-oauth';
/** The window's features: a popup of the configured size. */
const SIGN_IN_FEATURES = `popup,width=${OAUTH_POPUP_DEFAULTS.widthPx},height=${OAUTH_POPUP_DEFAULTS.heightPx}`;

/** What `OAuthSignInButton` is given. */
interface OAuthSignInButtonProps {
  /** The remote server to sign in to. */
  name: string;
  /** Called once the sign-in window reports success. */
  onSignedIn?: () => void;
  /**
   * The button's variant.
   *
   * @defaultValue `'info'`
   */
  variant?: ComponentProps<typeof Button>['variant'];
  /**
   * The button's size.
   *
   * @defaultValue `'sm'`
   */
  size?: ComponentProps<typeof Button>['size'];
}

/**
 * Signs the router in to a remote server that asks for an OAuth login, with a link to the login page when the browser
 * blocked the window.
 *
 * @remarks
 * The window is opened on the click itself, before the login URL is known: a window opened after an `await` is a
 * popup the browser blocks. It is pointed at the login once the router answers. The login sends it back to the
 * router's callback page, which posts the result here and closes it.
 */
export function OAuthSignInButton({ name, onSignedIn, variant = 'info', size = 'sm' }: OAuthSignInButtonProps) {
  const toasts = useToasts();
  const start = useStartServerOAuth();
  const invalidateServers = useInvalidateServers();
  const popup = useRef<Window | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [blockedUrl, setBlockedUrl] = useState<string>();
  // Refs, so the listener is installed once rather than on every render's fresh callbacks.
  const onSignedInRef = useRef(onSignedIn);
  onSignedInRef.current = onSignedIn;
  const invalidateRef = useRef(invalidateServers);
  invalidateRef.current = invalidateServers;

  // A window closed without finishing posts nothing: stop waiting, and re-read in case it did finish.
  useEffect(() => {
    if (!waiting) {
      return;
    }
    const timer = window.setInterval(() => {
      // A window the browser lost track of counts as closed.
      const isClosed = popup.current?.closed !== false;
      if (isClosed) {
        popup.current = null;
        setWaiting(false);
        invalidateRef.current();
      }
    }, OAUTH_POPUP_DEFAULTS.closedPollMs);
    return () => window.clearInterval(timer);
  }, [waiting]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      // Only the window this button opened, and only the router's own message from it.
      const isFromOurWindow = popup.current !== null && event.source === popup.current;
      if (isFromOurWindow === false) {
        return;
      }
      const parsed = oauthResultMessageSchema.safeParse(event.data);
      const isOurResult = parsed.success && parsed.data.server === name;
      if (isOurResult === false) {
        return;
      }
      popup.current = null;
      setWaiting(false);
      invalidateRef.current();
      if (parsed.data.ok) {
        toasts.success(`Signed in to ${name}`);
        onSignedInRef.current?.();
      } else {
        toasts.error(`Signing in to ${name} failed`, { description: parsed.data.error });
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [name, toasts]);

  const handleClick = () => {
    setBlockedUrl(undefined);
    const opened = window.open('', SIGN_IN_WINDOW, SIGN_IN_FEATURES);
    popup.current = opened;
    start.mutate(
      { name, origin: window.location.origin },
      {
        onSuccess: (result) => {
          const { signedIn, authorizationUrl } = result;
          const needsNoLogin = signedIn || !authorizationUrl;
          if (needsNoLogin) {
            opened?.close();
            popup.current = null;
            invalidateServers();
            toasts.success(`Signed in to ${name}`);
            onSignedInRef.current?.();
            return;
          }
          const isWindowOpen = opened !== null && opened.closed === false;
          if (isWindowOpen) {
            opened.location.href = authorizationUrl;
            setWaiting(true);
          } else {
            setBlockedUrl(authorizationUrl);
          }
        },
        onError: (error) => {
          opened?.close();
          popup.current = null;
          toasts.apiError(error);
        },
      },
    );
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        variant={variant}
        size={size}
        loading={start.isPending || waiting}
        onClick={handleClick}
        iconSlot={<KeyRound />}
        content={waiting ? 'Waiting for sign-in…' : 'Sign in'}
      />
      {blockedUrl && (
        <a href={blockedUrl} target="_blank" rel="noreferrer" className="text-info text-sm underline">
          Your browser blocked the sign-in window. Open the login page
        </a>
      )}
    </span>
  );
}
