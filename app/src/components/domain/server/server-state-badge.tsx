import { ServerRuntimeState } from '@/__generated__/graphql';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';

/** How each state is drawn: the badge's colour and the word it reads as. */
const BADGE_BY_STATE = {
  [ServerRuntimeState.Stopped]: { variant: 'secondary', label: 'stopped' },
  [ServerRuntimeState.Starting]: { variant: 'warning', label: 'starting' },
  [ServerRuntimeState.Running]: { variant: 'positive', label: 'running' },
  [ServerRuntimeState.Error]: { variant: 'destructive', label: 'error' },
  [ServerRuntimeState.NeedsAuth]: { variant: 'warning', label: 'needs sign-in' },
} as const satisfies Record<ServerRuntimeState, { variant: BadgeVariant; label: string }>;

/** What `ServerStateBadge` is given. */
export interface ServerStateBadgeProps {
  /** The runtime state; `starting` adds a spinner. */
  state: ServerRuntimeState;
  /** Opened from the badge, which becomes a button, in the error state only. */
  lastError?: string | null;
}

/** Badge naming a server's runtime state, coloured by it. */
export function ServerStateBadge({ state, lastError }: ServerStateBadgeProps) {
  const { variant, label } = BADGE_BY_STATE[state];
  const badge = (
    <Badge variant={variant}>
      {state === ServerRuntimeState.Starting && <Spinner label="Starting" className="size-3" />}
      {label}
    </Badge>
  );

  const canShowError = state === ServerRuntimeState.Error && Boolean(lastError);
  if (canShowError) {
    // A button rather than a hover tooltip, so the error opens by keyboard and touch as well.
    return (
      <Popover>
        <PopoverTrigger asChild>
          <Badge asChild variant={variant}>
            <button
              type="button"
              className="cursor-pointer focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-2"
            >
              {label}
              <span className="sr-only">, show the last error</span>
            </button>
          </Badge>
        </PopoverTrigger>
        <PopoverContent aria-label="Last error" className="max-w-sm break-words text-sm">
          {lastError}
        </PopoverContent>
      </Popover>
    );
  }
  return badge;
}
