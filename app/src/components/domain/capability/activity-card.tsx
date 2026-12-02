import { RotateCwIcon } from 'lucide-react';
import { useState } from 'react';
import { CallVia } from '@/__generated__/graphql';
import { CardLayout } from '@/components/card-layout';
import { CollapsibleRow } from '@/components/collapsible-row';
import { Combobox } from '@/components/combobox';
import { ConfirmButton } from '@/components/confirm-button';
import { EmptyState } from '@/components/empty-state';
import { List } from '@/components/list';
import { LoadError } from '@/components/load-state';
import { Alert } from '@/components/ui/alert';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Trash2 } from '@/components/ui/icons';
import { type ActivityEntry, type CapabilityScope, SCOPE_SERVER } from '@/lib/api';
import { endpointPath } from '@/lib/endpoint';
import { formatAgo, formatDateTime } from '@/lib/format';
import { useCapabilityActivity, useClearActivity } from '@/lib/queries';
import { useToasts } from '@/lib/toast';
import { useCanManage } from '@/lib/viewer';
import { type ActivityFilters, isOutcomeFilter, OutcomeFilter } from './capability-view.ts';
import { DataBlock } from './data-block.tsx';

/** How a call's outcome is drawn. */
interface OutcomeBadge {
  /** The badge's colour. */
  variant: BadgeVariant;
  /** The word it reads as. */
  label: string;
}

/** What each door a call came in by reads as. */
const VIA_LABELS = {
  [CallVia.Direct]: 'direct',
  [CallVia.Aggregate]: 'aggregate',
  [CallVia.Ui]: 'ui',
} as const satisfies Record<CallVia, string>;

/** How a call that succeeded is drawn: the badge's colour and the word it reads as. */
const CALL_SUCCEEDED = { variant: 'secondary', label: 'ok' } as const satisfies OutcomeBadge;
/** How a call that failed is drawn. */
const CALL_FAILED = { variant: 'destructive', label: 'error' } as const satisfies OutcomeBadge;

/** Whether a call with each outcome passes each filter, by whether the call succeeded. */
const OUTCOME_FILTER_MATCHES = {
  [OutcomeFilter.All]: () => true,
  [OutcomeFilter.Ok]: (ok) => ok,
  [OutcomeFilter.Error]: (ok) => ok === false,
} as const satisfies Record<OutcomeFilter, (ok: boolean) => boolean>;

/** The outcome filter's choices. */
const OUTCOME_FILTER_OPTIONS = [
  { value: OutcomeFilter.All, label: 'All' },
  { value: OutcomeFilter.Ok, label: 'OK' },
  { value: OutcomeFilter.Error, label: 'Errors' },
];

/** The method filter's value that shows every method. */
const ALL_METHODS = 'all';

/**
 * Collapsible row for one recorded MCP call.
 *
 * @param props.entry - The call; its params, result and error are what the row expands to.
 * @returns The row.
 */
function ActivityRow({ entry }: { entry: ActivityEntry }) {
  const [open, setOpen] = useState(false);
  const outcome = entry.ok ? CALL_SUCCEEDED : CALL_FAILED;
  const hasDetail = entry.params !== null || entry.result !== null || entry.error !== null;

  return (
    <CollapsibleRow
      open={open}
      onOpenChange={setOpen}
      title={<span className="font-mono">{entry.method}</span>}
      description={entry.target ? <span className="break-all font-mono text-xs">{entry.target}</span> : undefined}
      actionSlot={
        <>
          <Badge variant={outcome.variant}>{outcome.label}</Badge>
          {entry.via !== CallVia.Direct && <Badge variant="outline">{VIA_LABELS[entry.via]}</Badge>}
          <span className="text-foreground/60 text-xs tabular-nums">{entry.durationMs}ms</span>
          <span className="text-foreground/60 text-xs tabular-nums" title={formatDateTime(entry.at)}>
            {formatAgo(entry.at, Date.now(), { style: 'narrow' })}
          </span>
        </>
      }
      contentSlot={
        hasDetail ? (
          <>
            {entry.error && <Alert variant="destructive" title="Error" description={entry.error} />}
            {entry.params !== null && <DataBlock value={entry.params} label="Request" />}
            {entry.result !== null && <DataBlock value={entry.result} label="Response" />}
          </>
        ) : undefined
      }
    />
  );
}

/** What the activity card is given. */
export interface ActivityCardProps {
  /** The server or workspace whose activity log is shown and cleared. */
  scope: CapabilityScope;
  /** The filters, when the caller keeps them (in the URL); left out, the card keeps its own. */
  filters?: ActivityFilters | undefined;
  /** Called with the new filters, a filter showing everything left out. */
  onFiltersChange?: ((filters: ActivityFilters) => void) | undefined;
}

/**
 * Card listing the recent MCP calls of a server or workspace, filterable by outcome and method.
 *
 * @param props.scope - The server or workspace whose activity log is shown and cleared.
 * @param [props.filters] - The filters, when the caller keeps them; left out, the card keeps its own.
 * @param [props.onFiltersChange] - Called with the new filters.
 * @returns The card.
 */
export function ActivityCard(props: ActivityCardProps) {
  const { scope } = props;
  const toasts = useToasts();
  const canManage = useCanManage();
  const { data, isPending, error, refetch, isRefetching } = useCapabilityActivity(scope);
  const clear = useClearActivity(scope);
  // Held here only when the caller keeps no filters of its own.
  const [ownFilters, setOwnFilters] = useState<ActivityFilters>({});
  const filters = props.filters ?? ownFilters;
  const onFiltersChange = props.onFiltersChange ?? setOwnFilters;
  const outcome = filters.outcome ?? OutcomeFilter.All;
  const method = filters.method ?? ALL_METHODS;
  const setOutcome = (next: OutcomeFilter) =>
    onFiltersChange({ ...filters, outcome: next === OutcomeFilter.All ? undefined : next });
  const setMethod = (next: string) => onFiltersChange({ ...filters, method: next === ALL_METHODS ? undefined : next });

  const entries = data?.entries ?? [];
  const methods = [...new Set(entries.map((entry) => entry.method))].sort();
  const filtered = entries.filter((entry) => {
    const hasOutcome = OUTCOME_FILTER_MATCHES[outcome](entry.ok);
    const hasMethod = method === ALL_METHODS || entry.method === method;
    return hasOutcome && hasMethod;
  });
  const endpoint = endpointPath(scope);

  const handleClear = () => {
    clear.mutate(undefined, toasts.outcome('Activity cleared'));
  };

  return (
    <CardLayout
      level={2}
      title="Activity"
      actionSlot={
        <span className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={isRefetching}
            onClick={() => refetch()}
            iconSlot={<RotateCwIcon />}
            content="Refresh"
          />
          {canManage && (
            <ConfirmButton
              variant="outline"
              size="sm"
              loading={clear.isPending}
              disabled={entries.length === 0}
              aria-label="Clear activity"
              title="Clear the activity log?"
              description={
                scope.kind === SCOPE_SERVER
                  ? 'Every recorded call to this server is removed, including the failed ones you have not looked at.'
                  : "Every recorded call through this workspace's members is removed, including the failed ones you have not looked at."
              }
              confirmLabel="Clear"
              onConfirm={handleClear}
              iconSlot={<Trash2 />}
              content="Clear"
            />
          )}
        </span>
      }
      description={
        scope.kind === SCOPE_SERVER
          ? 'Recent MCP calls proxied to this server (kept in memory; only the newest are retained).'
          : "Recent MCP calls proxied through this workspace's members (kept in memory; only the newest per member are retained)."
      }
      loading={isPending}
      contentSlot={
        <>
          {error && <LoadError error={error} onRetry={() => refetch()} what="activity" />}
          {data && entries.length === 0 && (
            <EmptyState
              compact
              title={`No activity yet. Calls made through ${endpoint}${
                scope.kind === SCOPE_SERVER ? ' or the aggregate /mcp endpoint' : ''
              } will appear here.`}
            />
          )}
          {entries.length > 0 && (
            <>
              <div className="mb-3 flex flex-wrap gap-2">
                <Combobox
                  data-size="sm"
                  className="w-28"
                  aria-label="Filter by outcome"
                  options={OUTCOME_FILTER_OPTIONS}
                  value={outcome}
                  onValueChange={(value) => {
                    if (isOutcomeFilter(value)) {
                      setOutcome(value);
                    }
                  }}
                />
                <Combobox
                  data-size="sm"
                  className="w-52"
                  aria-label="Filter by method"
                  options={[
                    { value: ALL_METHODS, label: 'All methods' },
                    ...methods.map((value) => ({ value, label: value })),
                  ]}
                  value={method}
                  onValueChange={setMethod}
                />
              </div>
              {filtered.length === 0 ? (
                <EmptyState compact title="No entries match the current filters." />
              ) : (
                <List
                  label="Activity"
                  contentSlot={filtered.map((entry) => <ActivityRow key={entry.id} entry={entry} />)}
                />
              )}
            </>
          )}
        </>
      }
    />
  );
}
