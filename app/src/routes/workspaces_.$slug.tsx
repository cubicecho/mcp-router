import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { CardLayout } from '@/components/card-layout';
import { ConfirmButton } from '@/components/confirm-button';
import { CapabilityTabs } from '@/components/domain/capability/capability-tabs';
import { parseCapabilityView } from '@/components/domain/capability/capability-view';
import { MembersCard } from '@/components/domain/workspace/members-card';
import { WorkspaceDialog } from '@/components/domain/workspace/workspace-dialog';
import { LoadState } from '@/components/load-state';
import { PageLayout } from '@/components/page-layout';
import { PropertyList, PropertyRow } from '@/components/property-list';
import { SettingRow } from '@/components/setting-row';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { ArrowLeft, Pencil, Trash2 } from '@/components/ui/icons';
import { Switch } from '@/components/ui/switch';
import { SCOPE_WORKSPACE, workspaceSaveOf } from '@/lib/api';
import { endpointPath, endpointUrl } from '@/lib/endpoint';
import { useDeleteWorkspace, useSaveWorkspace, useWorkspace } from '@/lib/queries';
import { useToasts } from '@/lib/toast';
import { useCanManage } from '@/lib/viewer';

/** The `/workspaces/$slug` route. */
export const Route = createFileRoute('/workspaces_/$slug')({
  validateSearch: parseCapabilityView,
  component: WorkspaceDetailPage,
});

/**
 * The page of one workspace: overview and actions, its member servers, and the capability tabs.
 *
 * @returns The page.
 */
function WorkspaceDetailPage() {
  const toasts = useToasts();
  const canManage = useCanManage();
  const { slug } = Route.useParams();
  const view = Route.useSearch();
  const navigate = useNavigate();
  const query = useWorkspace(slug);
  const { data: workspace } = query;
  const update = useSaveWorkspace();
  const remove = useDeleteWorkspace();
  const [editOpen, setEditOpen] = useState(false);

  const scope = { kind: SCOPE_WORKSPACE, slug } as const;
  const endpoint = endpointUrl(endpointPath(scope));

  const handleDelete = () => {
    remove.mutate(slug, {
      onSuccess: () => {
        toasts.success(`Deleted workspace ${workspace?.name ?? slug}`);
        navigate({ to: '/workspaces' });
      },
      onError: toasts.apiError,
    });
  };

  return (
    <PageLayout
      backSlot={
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back to workspaces"
          linkSlot={<Link to="/workspaces" />}
          iconSlot={<ArrowLeft />}
        />
      }
      title={workspace?.name ?? slug}
      description={workspace?.description}
      loading={query.isPending}
      contentSlot={
        <div className="flex flex-col gap-6 py-4 md:py-6">
          <LoadState
            query={query}
            what="workspace"
            record={workspace}
            notFoundLabel="Workspace not found"
            description="It may have been deleted, or the link is old."
            actionSlot={<Button variant="outline" content="Back to workspaces" linkSlot={<Link to="/workspaces" />} />}
            level={2}
          />
          {workspace && (
            <>
              <CardLayout
                level={2}
                title="Overview"
                actionSlot={
                  canManage && (
                    <span className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setEditOpen(true)}
                        iconSlot={<Pencil />}
                        content="Edit"
                      />
                      <ConfirmButton
                        variant="outline"
                        size="sm"
                        aria-label={`Delete ${workspace.name}`}
                        loading={remove.isPending}
                        title={`Delete workspace ${workspace.name}?`}
                        confirmLabel="Delete workspace"
                        description={`The workspace's endpoint (${workspace.path}) stops responding. The underlying servers and their global configuration are not affected.`}
                        onConfirm={handleDelete}
                        iconSlot={<Trash2 className="text-negative" />}
                        content="Delete"
                      />
                    </span>
                  )
                }
                contentSlot={
                  <>
                    <PropertyList
                      contentSlot={
                        <>
                          <PropertyRow
                            label="Endpoint"
                            value={endpoint}
                            valueClassName="break-all font-mono"
                            actionSlot={
                              <CopyButton
                                variant="ghost"
                                value={endpoint}
                                label="Copy endpoint URL"
                                onError={toasts.copyError}
                              />
                            }
                          />
                          <PropertyRow
                            label="Status"
                            value={
                              workspace.enabled ? (
                                <Badge variant="outline">Enabled</Badge>
                              ) : (
                                <Badge variant="secondary">Disabled</Badge>
                              )
                            }
                          />
                        </>
                      }
                    />
                    <SettingRow
                      title="Enabled"
                      description="A disabled workspace's endpoint stops responding; its servers are not affected."
                      actionSlot={({ titleId }) => (
                        <Switch
                          checked={workspace.enabled}
                          disabled={update.isPending || canManage === false}
                          aria-labelledby={titleId}
                          aria-label={`Enable workspace ${slug}`}
                          onCheckedChange={(enabled) =>
                            update.mutate(
                              { ...workspaceSaveOf(workspace), enabled },
                              toasts.outcome(`${enabled ? 'Enabled' : 'Disabled'} ${workspace.name}`),
                            )
                          }
                        />
                      )}
                    />
                  </>
                }
              />

              <MembersCard workspace={workspace} />

              <CapabilityTabs
                scope={scope}
                view={view}
                onViewChange={(next) => navigate({ to: '/workspaces/$slug', params: { slug }, search: next })}
              />

              {editOpen && (
                <WorkspaceDialog
                  key={slug}
                  open
                  workspace={workspace}
                  onOpenChange={setEditOpen}
                  // A rename moves the workspace to a new slug, so follow it rather than stay on a page that is gone.
                  onSaved={(saved) => {
                    if (saved.slug !== slug) {
                      navigate({ to: '/workspaces/$slug', params: { slug: saved.slug }, replace: true });
                    }
                  }}
                />
              )}
            </>
          )}
        </div>
      }
    />
  );
}
