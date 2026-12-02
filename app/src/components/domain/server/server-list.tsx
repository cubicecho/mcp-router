import { Link, useNavigate } from '@tanstack/react-router';
import { RotateCwIcon } from 'lucide-react';
import { useState } from 'react';
import { ServerRuntimeState } from '@/__generated__/graphql';
import { OAuthSignInButton } from '@/components/domain/server/oauth-sign-in-button';
import { ServerDialog } from '@/components/domain/server/server-dialog';
import { ServerStateBadge } from '@/components/domain/server/server-state-badge';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Ellipsis, Pencil, PlugZap, Trash2 } from '@/components/ui/icons';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { SearchInput } from '@/components/ui/search-input';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { InstalledServer } from '@/lib/api';
import { DISPLAY_DEFAULTS } from '@/lib/defaults';
import { formatAgo, formatCount } from '@/lib/format';
import { useDeleteServer, useRestartServer, useTestServerConnection, useUpdateServer } from '@/lib/queries';
import { serverLabel } from '@/lib/server-name';
import { formatSource } from '@/lib/server-source';
import { useToasts } from '@/lib/toast';
import { useCanManage } from '@/lib/viewer';

/**
 * Table row for one installed server: state, usage, the enable switch and the actions menu.
 *
 * @param props.server - The server's config and runtime status.
 * @param props.onEdit - Called with the server when Edit is picked from the menu.
 * @returns The row.
 *
 * @remarks
 * A click anywhere but on the row's own controls opens the server's page.
 */
function ServerRow({ server, onEdit }: { server: InstalledServer; onEdit: (server: InstalledServer) => void }) {
  const toasts = useToasts();
  const navigate = useNavigate();
  const update = useUpdateServer();
  const restart = useRestartServer();
  const remove = useDeleteServer();
  const test = useTestServerConnection();
  const canManage = useCanManage();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const { config } = server;

  const handleTest = () =>
    test.mutate(config.name, {
      onSuccess: (result) => {
        toasts.success(`${config.name} connected — ${formatCount(result.tools.length, 'tool')}`);
      },
      onError: toasts.apiError,
    });

  // The whole row navigates, except clicks on the row's own controls. The menu and the
  // delete prompt render in a portal, so their clicks bubble here from outside the row.
  const handleRowClick = (event: React.MouseEvent<HTMLTableRowElement>) => {
    const { target } = event;
    const isPlainRowClick =
      target instanceof Element &&
      event.currentTarget.contains(target) &&
      target.closest('button, a, [role="switch"]') === null;
    if (isPlainRowClick) {
      navigate({ to: '/servers/$name', params: { name: config.name } });
    }
  };

  return (
    <TableRow className="cursor-pointer" onClick={handleRowClick}>
      <TableCell>
        <Link to="/servers/$name" params={{ name: config.name }} className="font-medium hover:underline">
          {serverLabel(config.name, config.displayName)}
        </Link>
      </TableCell>
      <TableCell>
        <span className="inline-flex flex-wrap items-center gap-2">
          <ServerStateBadge state={server.state} lastError={server.lastError} />
          {server.state === ServerRuntimeState.NeedsAuth && (
            <OAuthSignInButton name={config.name} variant="info-outline" size="xs" />
          )}
        </span>
      </TableCell>
      <TableCell className="hidden text-foreground/60 md:table-cell">{config.transport.type}</TableCell>
      <TableCell
        className="hidden max-w-64 truncate text-foreground/60 lg:table-cell"
        title={formatSource(config.source)}
      >
        {formatSource(config.source)}
      </TableCell>
      <TableCell className="hidden tabular-nums sm:table-cell">
        {server.toolCount ?? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="text-foreground/60">—</span>
            </TooltipTrigger>
            <TooltipContent>Known after the first connection — try Test connection.</TooltipContent>
          </Tooltip>
        )}
      </TableCell>
      <TableCell className="hidden tabular-nums lg:table-cell">
        {server.callCount ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span>{server.callCount.toLocaleString()}</span>
            </TooltipTrigger>
            <TooltipContent>
              {server.lastCalledAt
                ? `Last called ${formatAgo(server.lastCalledAt, Date.now(), { style: 'narrow' })}`
                : 'Since last restart'}
            </TooltipContent>
          </Tooltip>
        ) : (
          <span className="text-foreground/60">—</span>
        )}
      </TableCell>
      <TableCell className="hidden text-foreground/60 xl:table-cell">
        {server.lastCalledAt ? formatAgo(server.lastCalledAt, Date.now(), { style: 'narrow' }) : '—'}
      </TableCell>
      <TableCell>
        <Switch
          checked={config.enabled}
          disabled={update.isPending || canManage === false}
          aria-label={`Enable ${config.name}`}
          onCheckedChange={(enabled) =>
            update.mutate(
              { name: config.name, enabled },
              toasts.outcome(`${enabled ? 'Enabled' : 'Disabled'} ${config.name}`),
            )
          }
        />
      </TableCell>
      <TableCell className="text-right">
        <Menu>
          <MenuTrigger asChild>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={`Actions for ${config.name}`}
              loading={test.isPending || restart.isPending || remove.isPending}
              iconSlot={<Ellipsis />}
            />
          </MenuTrigger>
          <MenuContent align="end">
            <MenuItem iconSlot={<PlugZap />} label="Test connection" onSelect={handleTest} />
            {canManage && (
              <>
                <MenuItem iconSlot={<Pencil />} label="Edit" onSelect={() => onEdit(server)} />
                <MenuItem
                  iconSlot={<RotateCwIcon />}
                  label="Restart"
                  onSelect={() => restart.mutate(config.name, toasts.outcome(`Restarted ${config.name}`))}
                />
                <MenuSeparator />
                <MenuItem iconSlot={<Trash2 />} label="Delete" destructive onSelect={() => setConfirmingDelete(true)} />
              </>
            )}
          </MenuContent>
        </Menu>
        <ConfirmDialog
          open={confirmingDelete}
          onOpenChange={setConfirmingDelete}
          title={`Delete ${config.name}?`}
          description="This stops the server, deletes its config file, and removes its install directory."
          confirmLabel="Delete server"
          onConfirm={() => remove.mutate(config.name, toasts.outcome(`Deleted ${config.name}`))}
        />
      </TableCell>
    </TableRow>
  );
}

/** What the server list is given. */
export interface ServerListProps {
  /** Every installed server. */
  servers: InstalledServer[];
  /** The filter text, when the caller keeps it (in the URL); left out, the list keeps its own. */
  filter?: string | undefined;
  /** Called with the new filter text as it is typed. */
  onFilterChange?: ((filter: string) => void) | undefined;
}

/**
 * Table of installed servers, with a filter box once there are enough of them, and the edit dialog.
 *
 * @param props.servers - Every installed server; the filter matches name, display name and source, ignoring case.
 * @param [props.filter] - The filter text, when the caller keeps it; left out, the list keeps its own.
 * @param [props.onFilterChange] - Called with the new filter text.
 * @returns The table.
 */
export function ServerList(props: ServerListProps) {
  const { servers } = props;
  const [editing, setEditing] = useState<InstalledServer | null>(null);
  // Held here only when the caller keeps no filter of its own.
  const [ownFilter, setOwnFilter] = useState('');
  const filter = props.filter ?? ownFilter;
  const setFilter = props.onFilterChange ?? setOwnFilter;

  const query = filter.trim().toLowerCase();
  const visible = query
    ? servers.filter((server) =>
        [server.config.name, server.config.displayName ?? '', formatSource(server.config.source)].some((value) =>
          value.toLowerCase().includes(query),
        ),
      )
    : servers;

  return (
    <div className="flex flex-col gap-3">
      {servers.length > DISPLAY_DEFAULTS.filterAboveServers && (
        <SearchInput
          value={filter}
          label="Filter servers"
          placeholder="Filter servers…"
          wrapperClassName="max-w-xs"
          onChangeText={setFilter}
        />
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>State</TableHead>
            <TableHead className="hidden md:table-cell">Transport</TableHead>
            <TableHead className="hidden lg:table-cell">Source</TableHead>
            <TableHead className="hidden sm:table-cell">Tools</TableHead>
            <TableHead className="hidden lg:table-cell">Calls</TableHead>
            <TableHead className="hidden xl:table-cell">Last called</TableHead>
            <TableHead>Enabled</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visible.map((server) => (
            <ServerRow key={server.config.name} server={server} onEdit={setEditing} />
          ))}
        </TableBody>
      </Table>

      {query && visible.length === 0 && (
        <EmptyState compact className="justify-center" title={`No servers match “${filter.trim()}”.`} />
      )}

      {editing && (
        <ServerDialog
          key={editing.config.name}
          open
          server={editing}
          onOpenChange={(next) => {
            if (!next) {
              setEditing(null);
            }
          }}
        />
      )}
    </div>
  );
}
