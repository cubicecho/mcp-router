import { ServerRuntimeState } from '@/__generated__/graphql';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';

const STATE_VARIANTS = {
  [ServerRuntimeState.Stopped]: 'secondary',
  [ServerRuntimeState.Starting]: 'warning',
  [ServerRuntimeState.Running]: 'positive',
  [ServerRuntimeState.Error]: 'destructive',
  [ServerRuntimeState.NeedsAuth]: 'warning',
} as const satisfies Record<ServerRuntimeState, BadgeVariant>;

/** What each state reads as. */
const STATE_LABELS = {
  [ServerRuntimeState.Stopped]: 'stopped',
  [ServerRuntimeState.Starting]: 'starting',
  [ServerRuntimeState.Running]: 'running',
  [ServerRuntimeState.Error]: 'error',
  [ServerRuntimeState.NeedsAuth]: 'needs sign-in',
} as const satisfies Record<ServerRuntimeState, string>;

/**
 * Badge naming a server's runtime state, coloured by it.
 *
 * @param props.state - The runtime state; `starting` adds a spinner.
 * @param [props.lastError] - Opened from the badge, which becomes a button, in the error state only.
 * @returns The badge.
 */
export function ServerStateBadge({ state, lastError }: { state: ServerRuntimeState; lastError?: string | null }) {
  const badge = (
    <Badge variant={STATE_VARIANTS[state]}>
      {state === ServerRuntimeState.Starting && <Spinner label="Starting" className="size-3" />}
      {STATE_LABELS[state]}
    </Badge>
  );

  if (state === ServerRuntimeState.Error && lastError) {
    // A button rather than a hover tooltip, so the error opens by keyboard and touch as well.
    return (
      <Popover>
        <PopoverTrigger asChild>
          <Badge asChild variant={STATE_VARIANTS[state]}>
            <button
              type="button"
              className="cursor-pointer focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-2"
            >
              {STATE_LABELS[state]}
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
