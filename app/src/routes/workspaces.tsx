import { createFileRoute, Link } from '@tanstack/react-router';
import { useState } from 'react';
import { ConfirmButton } from '@/components/confirm-button';
import { WorkspaceDialog } from '@/components/domain/workspace/workspace-dialog';
import { EmptyState } from '@/components/empty-state';
import { LoadState } from '@/components/load-state';
import { PageLayout } from '@/components/page-layout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Layers, Pencil, Plus, Trash2 } from '@/components/ui/icons';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { WorkspaceView } from '@/lib/api';
import { endpointUrl } from '@/lib/endpoint';
import { useDeleteWorkspace, useWorkspaces } from '@/lib/queries';
import { useToasts } from '@/lib/toast';
import { useCanManage } from '@/lib/viewer';

/** The `/workspaces` route. */
export const Route = createFileRoute('/workspaces')({
  component: WorkspacesPage,
});

/** create → the New button; edit → a specific workspace; null → closed. */
type DialogState = { mode: 'create' } | { mode: 'edit'; workspace: WorkspaceView } | null;

/**
 * The Workspaces page: every workspace with its URL and enabled-member count, and the create/edit dialog.
 *
 * @returns The page.
 */
function WorkspacesPage() {
  const toasts = useToasts();
  const workspaces = useWorkspaces();
  const { data } = workspaces;
  const remove = useDeleteWorkspace();
  const [dialog, setDialog] = useState<DialogState>(null);
  const canManage = useCanManage();

  return (
    <PageLayout
      title="Workspaces"
      description="Custom aggregates: expose a chosen subset of servers at their own URL, with optional per-workspace parameter overrides."
      actionSlot={
        canManage && (
          <Button onClick={() => setDialog({ mode: 'create' })} iconSlot={<Plus />} content="New workspace" />
        )
      }
      contentSlot={
        <div className="flex flex-col gap-6 py-4 md:py-6">
          <LoadState
            query={workspaces}
            what="workspaces"
            count={data?.length ?? 0}
            emptySlot={
              <EmptyState
                iconSlot={<Layers />}
                title="No workspaces yet"
                description="Create a workspace to expose a tailored aggregate endpoint for a specific client or workspace."
                actionSlot={
                  canManage && (
                    <Button onClick={() => setDialog({ mode: 'create' })} iconSlot={<Plus />} content="New workspace" />
                  )
                }
              />
            }
          />

          {data && data.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>URL</TableHead>
                  <TableHead>Servers</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.map((workspace) => {
                  const memberCount = Object.values(workspace.members).filter((m) => m.enabled ?? true).length;
                  return (
                    <TableRow key={workspace.slug}>
                      <TableCell className="font-medium">
                        <Link to="/workspaces/$slug" params={{ slug: workspace.slug }} className="hover:underline">
                          {workspace.name}
                        </Link>
                        {workspace.description && (
                          <span className="block text-xs font-normal text-foreground/60">{workspace.description}</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-1 font-mono text-xs text-foreground/60">
                          {workspace.path}
                          <CopyButton
                            variant="ghost"
                            value={endpointUrl(workspace.path)}
                            label={`Copy URL for ${workspace.path}`}
                            onError={toasts.copyError}
                          />
                        </span>
                      </TableCell>
                      <TableCell className="text-foreground/60">
                        {memberCount} {memberCount === 1 ? 'server' : 'servers'}
                      </TableCell>
                      <TableCell>
                        {workspace.enabled ? (
                          <Badge variant="outline">Enabled</Badge>
                        ) : (
                          <Badge variant="secondary">Disabled</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {canManage && (
                          <>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Edit ${workspace.name}`}
                              onClick={() => setDialog({ mode: 'edit', workspace })}
                              iconSlot={<Pencil />}
                            />
                            <ConfirmButton
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Delete ${workspace.name}`}
                              title={`Delete workspace ${workspace.name}?`}
                              confirmLabel="Delete workspace"
                              description={`The workspace's endpoint (${workspace.path}) stops responding. The underlying servers and their global configuration are not affected.`}
                              onConfirm={() =>
                                remove.mutate(workspace.slug, {
                                  onSuccess: () => toasts.success(`Deleted workspace ${workspace.name}`),
                                  onError: toasts.apiError,
                                })
                              }
                              iconSlot={<Trash2 className="text-negative" />}
                            />
                          </>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}

          {dialog && (
            <WorkspaceDialog
              key={dialog.mode === 'edit' ? dialog.workspace.slug : 'new'}
              open
              onOpenChange={(open) => open === false && setDialog(null)}
              workspace={dialog.mode === 'edit' ? dialog.workspace : undefined}
            />
          )}
        </div>
      }
    />
  );
}
