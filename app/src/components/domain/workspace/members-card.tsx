import { TRANSPORT_STDIO, type WorkspaceMember } from '@mcp-router/shared';
import { CardLayout } from '@/components/card-layout';
import { ServerStateBadge } from '@/components/domain/server/server-state-badge';
import { EmptyState } from '@/components/empty-state';
import { ListItem } from '@/components/list-item';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { type WorkspaceMemberView, type WorkspaceView, workspaceSaveOf } from '@/lib/api';
import { useSaveWorkspace, useServers } from '@/lib/queries';
import { serverLabel } from '@/lib/server-name';
import { useToasts } from '@/lib/toast';
import { useCanManage } from '@/lib/viewer';

/**
 * Names the overrides a member carries, for the hint badges.
 *
 * @param member - The workspace member.
 * @returns Any of "env", "args", "headers", "url", "caller" and "client headers", in that order.
 *
 * @remarks
 * An empty override does not count, except for the client headers, where it means none are passed on.
 */
function overrideLabels(member: WorkspaceMember): string[] {
  const labels: string[] = [];
  const hasEnv = Object.keys(member.env ?? {}).length > 0;
  const hasArgs = (member.args ?? []).length > 0;
  const hasHeaders = Object.keys(member.headers ?? {}).length > 0;
  if (hasEnv) {
    labels.push('env');
  }
  if (hasArgs) {
    labels.push('args');
  }
  if (hasHeaders) {
    labels.push('headers');
  }
  if (member.url) {
    labels.push('url');
  }
  if (member.forwardCaller !== undefined) {
    labels.push('caller');
  }
  if (member.forwardHeaders !== undefined) {
    labels.push('client headers');
  }
  return labels;
}

/** What `MembersCard` is given. */
export interface MembersCardProps {
  /** The workspace; a member whose server is no longer installed is flagged. */
  workspace: WorkspaceView;
}

/** Card listing a workspace's member servers, each with a switch that enables it in the workspace. */
export function MembersCard({ workspace }: MembersCardProps) {
  const toasts = useToasts();
  const canManage = useCanManage();
  const { data: servers } = useServers();
  const update = useSaveWorkspace();

  const memberEntries = Object.entries(workspace.members);

  const toggle = (name: string, member: WorkspaceMemberView, on: boolean) => {
    // Saving replaces the whole member list, so resend every member with this one's enabled flag flipped,
    // preserving every override.
    const members: Record<string, WorkspaceMemberView> = {
      ...workspace.members,
      [name]: { ...member, enabled: on },
    };
    update.mutate(
      workspaceSaveOf({ ...workspace, members }),
      toasts.outcome(`${on ? 'Enabled' : 'Disabled'} ${name} in ${workspace.name}`),
    );
  };

  return (
    <CardLayout
      level={2}
      title="Servers"
      description="The servers this workspace exposes. Disable one to drop it from the aggregate without removing its overrides. Edit the workspace to change membership or per-workspace parameters."
      emptySlot={<EmptyState compact title="This workspace has no servers yet. Edit it to add some." />}
      contentSlot={memberEntries.map(([name, member]) => {
        const server = servers?.find((candidate) => candidate.config.name === name);
        const enabled = member.enabled ?? true;
        const overrides = overrideLabels(member);
        const isStdio = server?.config.transport.type === TRANSPORT_STDIO;
        return (
          <ListItem
            key={name}
            className="px-0"
            leadingSlot={
              <Switch
                checked={enabled}
                disabled={update.isPending || canManage === false}
                aria-label={`Enable ${name} in workspace`}
                onCheckedChange={(on) => toggle(name, member, on)}
              />
            }
            title={serverLabel(name, server?.config.displayName)}
            description={
              (server?.config.displayName || !server || overrides.length > 0) && (
                <span className="flex flex-wrap items-center gap-1">
                  {server?.config.displayName && <span className="font-mono">{name}</span>}
                  {!server && <span className="text-negative">not installed</span>}
                  {overrides.map((label) => (
                    <Badge key={label} variant="secondary" className="text-[10px]">
                      {label}
                    </Badge>
                  ))}
                </span>
              )
            }
            meta={
              server && (
                <>
                  <Badge variant="outline">{isStdio ? 'stdio' : 'http'}</Badge>
                  <ServerStateBadge state={server.state} lastError={server.lastError} />
                </>
              )
            }
          />
        );
      })}
    />
  );
}
