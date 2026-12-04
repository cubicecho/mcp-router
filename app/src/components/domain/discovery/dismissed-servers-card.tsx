import { CardLayout } from '@/components/card-layout';
import { EmptyState } from '@/components/empty-state';
import { ListItem } from '@/components/list-item';
import { Button } from '@/components/ui/button';
import { EyeOff } from '@/components/ui/icons';
import type { LanServer } from '@/lib/api';
import { useSetDismissed } from '@/lib/queries';
import { serverLabel } from '@/lib/server-name';
import { useToasts } from '@/lib/toast';

/** What the dismissed-servers card is given. */
export interface DismissedServersCardProps {
  /** The servers found on the network that the user dismissed. */
  servers: LanServer[];
  /** The found servers are still loading. */
  loading?: boolean | undefined;
}

/** Lists the found servers the user dismissed, each with a button that offers it on the Servers page again. */
export function DismissedServersCard({ servers, loading }: DismissedServersCardProps) {
  const toasts = useToasts();
  const setDismissed = useSetDismissed();

  const offerAgain = (server: LanServer, title: string) => {
    setDismissed.mutate({ key: server.key, dismissed: false }, toasts.outcome(`${title} is offered again`));
  };

  return (
    <CardLayout
      level={2}
      iconSlot={<EyeOff />}
      title="Dismissed servers"
      description="Servers found on your network that you dismissed. Offer one again to see it on the Servers page."
      loading={loading}
      contentClassName="flex flex-col gap-2"
      contentSlot={
        servers.length === 0 ? (
          <EmptyState compact title="No dismissed servers." />
        ) : (
          servers.map((server) => {
            const title = serverLabel(server.key, server.title ?? undefined);
            return (
              <ListItem
                key={server.key}
                title={title}
                description={<span className="font-mono">{server.url}</span>}
                actionSlot={
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Offer again: ${title}`}
                    disabled={setDismissed.isPending}
                    onClick={() => offerAgain(server, title)}
                    content="Offer again"
                  />
                }
              />
            );
          })
        )
      }
    />
  );
}
