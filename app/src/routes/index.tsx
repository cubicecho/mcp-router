import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { CompassIcon } from 'lucide-react';
import { useState } from 'react';
import { LanServerState } from '@/__generated__/graphql';
import { FoundServersCard } from '@/components/domain/discovery/found-servers-card';
import { ConnectCard } from '@/components/domain/endpoint/connect-card';
import { ServerDialog } from '@/components/domain/server/server-dialog';
import { ServerList } from '@/components/domain/server/server-list';
import { EmptyState } from '@/components/empty-state';
import { LoadState } from '@/components/load-state';
import { PageLayout } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { Plus, Server } from '@/components/ui/icons';
import { AGGREGATE_ENDPOINT_PATH, endpointUrl } from '@/lib/endpoint';
import { useDiscovery, useServers } from '@/lib/queries';
import { useCanManage } from '@/lib/viewer';

/** What the Servers page keeps in its address. */
interface ServersSearch {
  /** The server list's filter text. */
  q?: string | undefined;
}

/** The `/` route. */
export const Route = createFileRoute('/')({
  validateSearch: (search: Record<string, unknown>): ServersSearch => ({
    q: typeof search.q === 'string' ? search.q : undefined,
  }),
  component: ServersPage,
});

/**
 * The Servers page: servers found on the network, the installed servers, the aggregate endpoint's connect card and
 * the add-server dialog.
 *
 * @returns The page.
 */
function ServersPage() {
  const servers = useServers();
  const { q } = Route.useSearch();
  const navigate = useNavigate();
  const { data } = servers;
  const [addOpen, setAddOpen] = useState(false);
  const canManage = useCanManage();
  const discovery = useDiscovery();
  const found = (discovery.data?.servers ?? []).filter((server) => server.state === LanServerState.Available);

  return (
    <PageLayout
      title="Servers"
      description="Installed MCP servers and their runtime state."
      actionSlot={canManage && <Button onClick={() => setAddOpen(true)} iconSlot={<Plus />} content="Add server" />}
      contentSlot={
        <div className="flex flex-col gap-6 py-4 md:py-6">
          {canManage && found.length > 0 && <FoundServersCard servers={found} />}

          <LoadState
            query={servers}
            what="servers"
            count={data?.length ?? 0}
            emptySlot={
              <EmptyState
                iconSlot={<Server />}
                title="No servers installed yet"
                description={canManage ? 'Add one by hand, or install one from a registry.' : 'An admin adds them.'}
                actionSlot={
                  canManage && (
                    <div className="flex flex-wrap justify-center gap-2">
                      <Button onClick={() => setAddOpen(true)} iconSlot={<Plus />} content="Add server" />
                      <Button
                        variant="outline"
                        linkSlot={<Link to="/browse" />}
                        iconSlot={<CompassIcon />}
                        content="Browse registries"
                      />
                    </div>
                  )
                }
              />
            }
          />

          {data && data.length > 0 && (
            <>
              <ServerList
                servers={data}
                filter={q ?? ''}
                onFilterChange={(filter) => navigate({ to: '/', search: { q: filter || undefined }, replace: true })}
              />
              <ConnectCard
                endpoint={endpointUrl(AGGREGATE_ENDPOINT_PATH)}
                label="mcp-router"
                description="Point an MCP client at the aggregate endpoint to get every enabled server's tools, namespaced as <server>__<tool>."
              />
            </>
          )}

          {addOpen && <ServerDialog open onOpenChange={setAddOpen} />}
        </div>
      }
    />
  );
}
