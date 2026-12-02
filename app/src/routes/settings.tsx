import { MS_PER_MINUTE } from '@mcp-router/shared';
import { createFileRoute } from '@tanstack/react-router';
import { RotateCwIcon } from 'lucide-react';
import { LanServerState } from '@/__generated__/graphql';
import { useAppForm } from '@/components/app-form';
import { CardLayout } from '@/components/card-layout';
import { ApiKeysCard } from '@/components/domain/auth/api-keys-card';
import { PeopleCard } from '@/components/domain/auth/people-card';
import { SignInCard } from '@/components/domain/auth/sign-in-card';
import { ThisAccountCard } from '@/components/domain/auth/this-account-card';
import { DismissedServersCard } from '@/components/domain/discovery/dismissed-servers-card';
import { LoadError } from '@/components/load-state';
import { PageLayout } from '@/components/page-layout';
import { PropertyList, PropertyRow } from '@/components/property-list';
import { SettingRow } from '@/components/setting-row';
import { Button } from '@/components/ui/button';
import { Code } from '@/components/ui/code';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { RouterStatus } from '@/lib/api';
import { formatDuration } from '@/lib/format';
import { useDiscovery, useReloadConfig, useRouterStatus, useUpdateSettings } from '@/lib/queries';
import { useToasts } from '@/lib/toast';
import { useCanManage } from '@/lib/viewer';

/** The `/settings` route. */
export const Route = createFileRoute('/settings')({
  component: SettingsPage,
});

/**
 * Inline editor for the default idle timeout, entered in minutes.
 *
 * @param props.currentMs - The stored timeout, in ms.
 * @returns The form; Save is enabled only for a positive number that differs from the stored timeout.
 */
function IdleTimeoutEditor({ currentMs }: { currentMs: number }) {
  const toasts = useToasts();
  const update = useUpdateSettings();
  const form = useAppForm({
    defaultValues: { minutes: String(currentMs / MS_PER_MINUTE) },
    onSubmit: async ({ value }) => {
      try {
        await update.mutateAsync({ idleTimeoutMs: Math.round(Number(value.minutes) * MS_PER_MINUTE) });
        toasts.success('Idle timeout saved', { description: 'Applies from each server’s next use.' });
      } catch (error) {
        toasts.apiError(error);
      }
    },
  });
  /** The typed minutes are a positive number. */
  const isValid = (text: string) => Number.isFinite(Number(text)) && Number(text) > 0;
  /** The typed minutes are valid and differ from the stored timeout. */
  const isChanged = (text: string) => isValid(text) && Math.round(Number(text) * MS_PER_MINUTE) !== currentMs;

  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        form.handleSubmit();
      }}
    >
      <form.Field name="minutes">
        {(field) => (
          <Input
            value={field.state.value}
            inputMode="decimal"
            aria-label="Idle timeout in minutes"
            aria-invalid={isValid(field.state.value) === false}
            className="h-8 w-20 tabular-nums"
            onBlur={field.handleBlur}
            onChange={(event) => field.handleChange(event.target.value)}
          />
        )}
      </form.Field>
      <span className="text-foreground/60">minutes</span>
      <form.Subscribe selector={(state) => isChanged(state.values.minutes)}>
        {(changed) => (
          <form.AppForm>
            <form.SubmitButton size="sm" variant="outline" disabled={changed === false} createLabel="Save" />
          </form.AppForm>
        )}
      </form.Subscribe>
    </form>
  );
}

/**
 * Checks that typed text is blank or an http(s) URL.
 *
 * @param text - The typed address.
 * @returns Whether it can be saved.
 */
function isPublicUrl(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) {
    return true;
  }
  try {
    return ['http:', 'https:'].includes(new URL(trimmed).protocol);
  } catch {
    return false;
  }
}

/**
 * Inline editor for the router's public address, the one a remote server's login sends the browser back to.
 *
 * @param props.current - The stored address; null when unset.
 * @returns The form; Save is enabled only for a blank or valid URL that differs from the stored one. Blank clears it.
 */
function PublicUrlEditor({ current }: { current: string | null }) {
  const toasts = useToasts();
  const update = useUpdateSettings();
  const form = useAppForm({
    defaultValues: { url: current ?? '' },
    onSubmit: async ({ value }) => {
      const url = value.url.trim().replace(/\/+$/, '');
      try {
        await update.mutateAsync({ publicUrl: url || null });
        toasts.success(url ? 'Public URL saved' : 'Public URL cleared');
      } catch (error) {
        toasts.apiError(error);
      }
    },
  });
  /** The typed address is valid and differs from the stored one. */
  const isChanged = (text: string) => isPublicUrl(text) && text.trim().replace(/\/+$/, '') !== (current ?? '');

  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        form.handleSubmit();
      }}
    >
      <form.Field name="url">
        {(field) => (
          <Input
            value={field.state.value}
            inputMode="url"
            placeholder={window.location.origin}
            aria-label="Public URL"
            aria-invalid={isPublicUrl(field.state.value) === false}
            className="h-8 w-64"
            onBlur={field.handleBlur}
            onChange={(event) => field.handleChange(event.target.value)}
          />
        )}
      </form.Field>
      <form.Subscribe selector={(state) => isChanged(state.values.url)}>
        {(changed) => (
          <form.AppForm>
            <form.SubmitButton
              size="sm"
              variant="outline"
              disabled={changed === false}
              aria-label="Save public URL"
              createLabel="Save"
            />
          </form.AppForm>
        )}
      </form.Subscribe>
    </form>
  );
}

/**
 * The switch that lets MCP clients in without a key.
 *
 * @param props.status - The router status, which carries the setting.
 * @returns The row.
 */
function OpenMcpRow({ status }: { status: RouterStatus }) {
  const toasts = useToasts();
  const update = useUpdateSettings();
  return (
    <SettingRow
      title="Open /mcp without a key"
      description="Anyone who can reach this router uses every server, with no key. Only for a network you trust: it stays shut while the router's public URL is a public address."
      actionSlot={({ titleId, descriptionId }) => (
        <Switch
          checked={status.openMcp}
          disabled={update.isPending}
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
          onCheckedChange={(openMcp) =>
            update.mutate(
              { openMcp },
              {
                onSuccess: () => toasts.success(openMcp ? 'Opened /mcp without a key' : '/mcp takes keys only again'),
                onError: toasts.apiError,
              },
            )
          }
        />
      )}
    />
  );
}

/**
 * The switches for announcing the router on the local network and looking for servers there.
 *
 * @param props.status - The router status, which carries the two settings and the router's network name.
 * @returns The card.
 */
function NetworkDiscoveryCard({ status }: { status: RouterStatus }) {
  const toasts = useToasts();
  const update = useUpdateSettings();

  const toggle = (patch: { lanAdvertise: boolean } | { lanDiscovery: boolean }, message: string) => {
    update.mutate(patch, { onSuccess: () => toasts.success(message), onError: toasts.apiError });
  };

  return (
    <CardLayout
      level={2}
      title="Network discovery"
      description={
        <>
          This router describes its endpoints at <Code>/.well-known/ai-catalog.json</Code> either way. These switches
          control the mDNS announcement (<Code>_mcp._tcp</Code>) and the search for servers on your network.
        </>
      }
      contentClassName="flex flex-col gap-4"
      contentSlot={
        <>
          <SettingRow
            title="Announce this router"
            description={`Lets other tools on your network find it as “MCP Router on ${status.instanceId}”. Connecting still needs an API key.`}
            actionSlot={({ titleId, descriptionId }) => (
              <Switch
                checked={status.lanAdvertise}
                disabled={update.isPending}
                aria-labelledby={titleId}
                aria-describedby={descriptionId}
                onCheckedChange={(lanAdvertise) =>
                  toggle({ lanAdvertise }, lanAdvertise ? 'Announcing the router' : 'Stopped announcing the router')
                }
              />
            )}
          />
          <SettingRow
            title="Look for servers on the network"
            description="Offers each MCP server another machine announces on the Servers page, for you to add."
            actionSlot={({ titleId, descriptionId }) => (
              <Switch
                checked={status.lanDiscovery}
                disabled={update.isPending}
                aria-labelledby={titleId}
                aria-describedby={descriptionId}
                onCheckedChange={(lanDiscovery) =>
                  toggle({ lanDiscovery }, lanDiscovery ? 'Looking for servers' : 'Stopped looking for servers')
                }
              />
            )}
          />
        </>
      }
    />
  );
}

/**
 * The Settings page, in five tabs: the router's status and settings, how the operator signs in, the API keys
 * clients use, network discovery with the dismissed servers, and where the config is stored, with a reload button.
 *
 * @returns The page, opened on General.
 */
function SettingsPage() {
  const toasts = useToasts();
  const status = useRouterStatus();
  const { data } = status;
  const discovery = useDiscovery();
  const dismissed = (discovery.data?.servers ?? []).filter((server) => server.state === LanServerState.Dismissed);
  const reload = useReloadConfig();
  const canManage = useCanManage();
  const port = window.location.port || (window.location.protocol === 'https:' ? '443' : '80');

  const handleReload = () => {
    reload.mutate(undefined, {
      onSuccess: () => toasts.success('Configuration reloaded', { description: 'Running servers were reconciled.' }),
      onError: toasts.apiError,
    });
  };

  return (
    <PageLayout
      title="Settings"
      description="Router status and configuration."
      width="prose"
      contentSlot={
        <Tabs defaultValue="general" className="py-4 md:py-6">
          <TabsList>
            <TabsTrigger value="general">General</TabsTrigger>
            <TabsTrigger value="sign-in">Sign-in</TabsTrigger>
            <TabsTrigger value="api-keys">API keys</TabsTrigger>
            {canManage && (
              <>
                <TabsTrigger value="people">People</TabsTrigger>
                <TabsTrigger value="network">Network</TabsTrigger>
                <TabsTrigger value="config">Configuration</TabsTrigger>
              </>
            )}
          </TabsList>
          <TabsContent value="general" className="pt-4">
            <CardLayout
              level={2}
              title="Router"
              loading={status.isPending}
              contentSlot={
                status.error ? (
                  <LoadError error={status.error} onRetry={() => status.refetch()} what="status" />
                ) : (
                  data && (
                    <>
                      <PropertyList
                        contentSlot={
                          <>
                            <PropertyRow label="Version" value={data.version} />
                            <PropertyRow label="Uptime" value={formatDuration(data.uptimeSeconds)} />
                            <PropertyRow label="Port" value={port} />
                            <PropertyRow label="Servers" value={`${data.runningCount}/${data.serverCount} running`} />
                            <PropertyRow
                              label="MCP clients"
                              value={data.mcpOpen ? 'Open without a key' : 'API key required'}
                              hint={
                                data.mcpOpen ? (
                                  <>
                                    <Code>/mcp*</Code> takes clients without a key. A key from the API keys tab still
                                    works.
                                  </>
                                ) : (
                                  <>
                                    Each client sends a key from the API keys tab to <Code>/mcp*</Code>. Your sign-in
                                    does not open it.
                                  </>
                                )
                              }
                            />
                          </>
                        }
                      />
                      {canManage && (
                        <>
                          <OpenMcpRow status={data} />
                          <SettingRow
                            title="Idle timeout"
                            description="How long an unused server keeps running before it is stopped."
                            actionSlot={<IdleTimeoutEditor key={data.idleTimeoutMs} currentMs={data.idleTimeoutMs} />}
                          />
                          <SettingRow
                            title="Public URL"
                            description="The address a remote server's login sends you back to after you sign in, and that it fetches MCP Router's client details from. Leave it blank to use the address this page is open at; set it when the router sits behind a proxy or is reached by another name."
                            actionSlot={<PublicUrlEditor key={data.publicUrl ?? ''} current={data.publicUrl} />}
                          />
                        </>
                      )}
                    </>
                  )
                )
              }
            />
          </TabsContent>
          <TabsContent value="sign-in" className="pt-4">
            <div className="flex flex-col gap-6">
              <ThisAccountCard />
              {canManage && <SignInCard />}
            </div>
          </TabsContent>
          <TabsContent value="api-keys" className="pt-4">
            <ApiKeysCard />
          </TabsContent>
          <TabsContent value="people" className="pt-4">
            <PeopleCard />
          </TabsContent>
          <TabsContent value="network" className="flex flex-col gap-6 pt-4">
            {data && <NetworkDiscoveryCard status={data} />}
            <DismissedServersCard servers={dismissed} loading={discovery.isPending} />
          </TabsContent>
          <TabsContent value="config" className="pt-4">
            <CardLayout
              level={2}
              title="Configuration storage"
              description={
                <>
                  All configuration lives in the Postgres that <Code>DATABASE_URL</Code> names.
                </>
              }
              contentClassName="flex flex-col gap-4"
              contentSlot={
                <>
                  <p className="text-sm text-foreground/60">
                    Change it from these pages, <Code>/graphql</Code> or the MCP tools at <Code>/admin/mcp</Code>. If
                    something else writes to the database directly, reload — it re-reads everything from the database
                    and reconciles running servers.
                  </p>
                  <div>
                    <Button
                      loading={reload.isPending}
                      loadingLabel="Reloading…"
                      onClick={handleReload}
                      iconSlot={<RotateCwIcon />}
                      content="Reload config"
                    />
                  </div>
                </>
              }
            />
          </TabsContent>
        </Tabs>
      }
    />
  );
}
