import { RadarIcon } from 'lucide-react';
import { useState } from 'react';
import { CardLayout } from '@/components/card-layout';
import { ListItem } from '@/components/list-item';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Plus } from '@/components/ui/icons';
import type { LanServer } from '@/lib/api';
import { useSetDismissed } from '@/lib/queries';
import { serverLabel } from '@/lib/server-name';
import { useToasts } from '@/lib/toast';
import { AddFoundServerDialog } from './add-found-server-dialog.tsx';

/** What the found-servers card is given. */
export interface FoundServersCardProps {
  /** The servers found on the network that are not added or dismissed yet. */
  servers: LanServer[];
}

/** Offers each MCP server another machine on the network announces, to add with one dialog or dismiss. */
export function FoundServersCard({ servers }: FoundServersCardProps) {
  const toasts = useToasts();
  const [adding, setAdding] = useState<LanServer | null>(null);
  const setDismissed = useSetDismissed();

  const dismiss = (server: LanServer) => {
    setDismissed.mutate(
      { key: server.key, dismissed: true },
      toasts.outcome(`Dismissed ${serverLabel(server.key, server.title ?? undefined)}`, {
        description: 'Offer it again from Settings, on the Network tab.',
      }),
    );
  };

  return (
    <>
      <CardLayout
        level={2}
        iconSlot={<RadarIcon />}
        title="Found on your network"
        description="MCP servers that other machines on your network announce. Add one to use it through this router."
        contentClassName="flex flex-col gap-2"
        contentSlot={servers.map((server) => {
          const title = serverLabel(server.key, server.title ?? undefined);
          const needsToken = server.requiredHeaders.length > 0;
          const about = server.needsCredentials
            ? 'Asks for credentials before it says what it is.'
            : `${server.name ?? ''} ${server.version ?? ''}`.trim();
          return (
            // Stacked on a phone, so the badge and buttons never squeeze the name to a sliver.
            <div key={server.key} className="flex flex-col gap-1 sm:flex-row sm:items-center">
              <ListItem
                className="flex-1"
                title={title}
                description={
                  <>
                    {about} <span className="font-mono text-foreground/60">{server.url}</span>
                  </>
                }
              />
              <div className="flex shrink-0 items-center gap-2 px-3 pb-2 sm:pb-0">
                {needsToken && <Badge variant="secondary">Needs a token</Badge>}
                {needsToken === false && server.needsCredentials && (
                  <Badge variant="secondary">Needs credentials</Badge>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  aria-label={`Dismiss ${title}`}
                  disabled={setDismissed.isPending}
                  onClick={() => dismiss(server)}
                  content="Dismiss"
                />
                <Button
                  size="sm"
                  aria-label={`Add ${title}`}
                  onClick={() => setAdding(server)}
                  iconSlot={<Plus />}
                  content="Add"
                />
              </div>
            </div>
          );
        })}
      />
      {adding && (
        <AddFoundServerDialog
          server={adding}
          open
          onOpenChange={(open) => {
            const isClosing = open === false;
            if (isClosing) {
              setAdding(null);
            }
          }}
        />
      )}
    </>
  );
}
