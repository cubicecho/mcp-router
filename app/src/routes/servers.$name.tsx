import { TRANSPORT_STDIO } from '@mcp-router/shared';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { RotateCwIcon } from 'lucide-react';
import { useState } from 'react';
import { ServerRuntimeState } from '@/__generated__/graphql';
import { CardLayout } from '@/components/card-layout';
import { ConfirmButton } from '@/components/confirm-button';
import { CapabilityTabs } from '@/components/domain/capability/capability-tabs';
import { parseCapabilityView } from '@/components/domain/capability/capability-view';
import { EnvEditor } from '@/components/domain/server/env-editor';
import { OAuthSignInButton } from '@/components/domain/server/oauth-sign-in-button';
import { ServerDialog } from '@/components/domain/server/server-dialog';
import { ServerStateBadge } from '@/components/domain/server/server-state-badge';
import { LoadState } from '@/components/load-state';
import { PageLayout } from '@/components/page-layout';
import { PropertyList, PropertyRow } from '@/components/property-list';
import { SettingRow } from '@/components/setting-row';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { ArrowLeft, Pencil, Trash2 } from '@/components/ui/icons';
import { Switch } from '@/components/ui/switch';
import { SCOPE_SERVER } from '@/lib/api';
import { endpointPath, endpointUrl } from '@/lib/endpoint';
import { formatAgo } from '@/lib/format';
import { useDeleteServer, useRestartServer, useServer, useSignOutServerOAuth, useUpdateServer } from '@/lib/queries';
import { serverLabel } from '@/lib/server-name';
import { formatSource } from '@/lib/server-source';
import { useToasts } from '@/lib/toast';
import { useCanManage } from '@/lib/viewer';

/** The `/servers/$name` route. */
export const Route = createFileRoute('/servers/$name')({
  validateSearch: parseCapabilityView,
  component: ServerDetailPage,
});

/**
 * The page of one server: overview and actions, env editor for a stdio server, and the capability tabs.
 *
 * @returns The page.
 */
function ServerDetailPage() {
  const toasts = useToasts();
  const canManage = useCanManage();
  const { name } = Route.useParams();
  const view = Route.useSearch();
  const navigate = useNavigate();
  const query = useServer(name);
  const { data: server } = query;
  const update = useUpdateServer();
  const restart = useRestartServer();
  const remove = useDeleteServer();
  const signOut = useSignOutServerOAuth();
  const [editOpen, setEditOpen] = useState(false);

  const scope = { kind: SCOPE_SERVER, name } as const;
  const endpoint = endpointUrl(endpointPath(scope));

  const handleDelete = () => {
    remove.mutate(name, {
      onSuccess: () => {
        toasts.success(`Deleted ${name}`);
        navigate({ to: '/' });
      },
      onError: toasts.apiError,
    });
  };

  const handleRestart = () => {
    restart.mutate(name, toasts.outcome(`Restarted ${name}`));
  };

  const handleSignOut = () => {
    signOut.mutate(name, toasts.outcome(`Signed out of ${name}`));
  };

  const handleSaveEnv = async (env: Record<string, string>) => {
    try {
      await update.mutateAsync({ name, env });
      toasts.success('Environment saved', {
        description: 'Restart the server for changes to take effect.',
        actionSlot: (dismiss) => (
          <Button
            variant="link"
            size="sm"
            className="h-auto px-0"
            content="Restart"
            onClick={() => {
              dismiss();
              handleRestart();
            }}
          />
        ),
      });
    } catch (error) {
      toasts.apiError(error);
    }
  };

  return (
    <PageLayout
      backSlot={
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back to servers"
          linkSlot={<Link to="/" />}
          iconSlot={<ArrowLeft />}
        />
      }
      title={serverLabel(name, server?.config.displayName)}
      description={server?.config.description}
      loading={query.isPending}
      contentSlot={
        <div className="flex flex-col gap-6 py-4 md:py-6">
          <LoadState
            query={query}
            what="server"
            record={server}
            notFoundLabel="Server not found"
            description="It may have been removed, or the link is old."
            actionSlot={<Button variant="outline" content="Back to servers" linkSlot={<Link to="/" />} />}
            level={2}
          />
          {server && (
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
                      <Button
                        variant="outline"
                        size="sm"
                        loading={restart.isPending}
                        onClick={handleRestart}
                        iconSlot={<RotateCwIcon />}
                        content="Restart"
                      />
                      <ConfirmButton
                        variant="outline"
                        size="sm"
                        aria-label={`Delete ${name}`}
                        loading={remove.isPending}
                        title={`Delete ${name}?`}
                        confirmLabel="Delete server"
                        description="This stops the server, deletes its config file, and removes its install directory."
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
                            label="State"
                            value={<ServerStateBadge state={server.state} lastError={server.lastError} />}
                          />
                          <PropertyRow
                            label="Source"
                            value={formatSource(server.config.source)}
                            valueClassName="break-all"
                          />
                          <PropertyRow
                            label="Transport"
                            value={
                              canManage === false
                                ? server.config.transport.type
                                : server.config.transport.type === TRANSPORT_STDIO
                                  ? `stdio — ${server.config.transport.command} ${server.config.transport.args.join(' ')}`.trim()
                                  : `streamable-http — ${server.config.transport.url}`
                            }
                            valueClassName="break-all"
                          />
                          {server.oauth && (server.oauth.signedIn || server.state === ServerRuntimeState.NeedsAuth) && (
                            <PropertyRow
                              label="Sign-in"
                              value={
                                server.oauth.signedIn
                                  ? server.oauth.refreshable || !server.oauth.expiresAt
                                    ? 'Signed in'
                                    : `Signed in until ${new Date(server.oauth.expiresAt).toLocaleString()}`
                                  : 'Not signed in'
                              }
                              actionSlot={
                                canManage && server.oauth.signedIn ? (
                                  <ConfirmButton
                                    variant="outline"
                                    size="sm"
                                    aria-label={`Sign out of ${name}`}
                                    loading={signOut.isPending}
                                    title={`Sign out of ${name}?`}
                                    description="MCP Router forgets its tokens for this server. It stops answering until you sign in again."
                                    onConfirm={handleSignOut}
                                    confirmLabel="Sign out"
                                    content="Sign out"
                                  />
                                ) : undefined
                              }
                            />
                          )}
                          {server.pid !== null && (
                            <PropertyRow label="PID" value={server.pid} valueClassName="tabular-nums" />
                          )}
                          {server.startedAt && (
                            <PropertyRow
                              label="Started"
                              value={formatAgo(server.startedAt, Date.now(), { style: 'narrow' })}
                              hint={new Date(server.startedAt).toLocaleString()}
                            />
                          )}
                        </>
                      }
                    />
                    <SettingRow
                      title="Enabled"
                      description="A disabled server is not started and its endpoint stops responding."
                      actionSlot={({ titleId }) => (
                        <Switch
                          checked={server.config.enabled}
                          disabled={update.isPending || canManage === false}
                          aria-labelledby={titleId}
                          aria-label={`Enable ${name}`}
                          onCheckedChange={(enabled) =>
                            update.mutate(
                              { name, enabled },
                              toasts.outcome(`${enabled ? 'Enabled' : 'Disabled'} ${name}`),
                            )
                          }
                        />
                      )}
                    />
                    {server.state === ServerRuntimeState.NeedsAuth && (
                      <Alert
                        variant="warning"
                        title="Sign in required"
                        description="This server asks for a login before it answers. Sign in so MCP Router can reach it."
                        actionSlot={canManage && <OAuthSignInButton name={name} />}
                      />
                    )}
                    {server.state === ServerRuntimeState.Error && server.lastError && (
                      <Alert variant="destructive" title="Last error" description={server.lastError} />
                    )}
                  </>
                }
              />

              {canManage && server.config.transport.type === TRANSPORT_STDIO && (
                <CardLayout
                  level={2}
                  title="Environment variables"
                  description="Passed to the server process. Secret values are masked; changes take effect after a restart."
                  contentSlot={
                    <EnvEditor
                      key={name}
                      env={server.config.env}
                      envMeta={server.config.envMeta}
                      onSave={handleSaveEnv}
                      loading={update.isPending}
                    />
                  }
                />
              )}

              <CapabilityTabs
                scope={scope}
                view={view}
                onViewChange={(next) => navigate({ to: '/servers/$name', params: { name }, search: next })}
              />

              {editOpen && <ServerDialog key={name} open server={server} onOpenChange={setEditOpen} />}
            </>
          )}
        </div>
      }
    />
  );
}
