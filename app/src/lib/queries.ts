import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UsersRoleEnum } from '@/__generated__/graphql';
import * as api from './api.ts';
import {
  type CapabilityScope,
  type EditServerChanges,
  type InstallInput,
  SCOPE_SERVER,
  type SettingsChanges,
  type WorkspaceSave,
} from './api.ts';
import { PAGE_DEFAULTS, POLLING_DEFAULTS } from './defaults.ts';
import { forgetSession, keepSession } from './session.ts';

/**
 * Builds the root query key of a capability scope; capability keys hang off it.
 *
 * @param scope - The server or workspace.
 * @returns `['servers', name]` or `['workspaces', slug]`, the same key as that server's or workspace's detail query.
 */
function scopeKey(scope: CapabilityScope): readonly [string, string] {
  return scope.kind === SCOPE_SERVER ? ['servers', scope.name] : ['workspaces', scope.slug];
}

/** Every query key the app uses; a key that starts with another is invalidated along with it. */
export const queryKeys = {
  status: ['status'] as const,
  servers: ['servers'] as const,
  server: (name: string) => ['servers', name] as const,
  capabilityTools: (scope: CapabilityScope) => [...scopeKey(scope), 'tools'] as const,
  capabilityResources: (scope: CapabilityScope) => [...scopeKey(scope), 'resources'] as const,
  capabilityPrompts: (scope: CapabilityScope) => [...scopeKey(scope), 'prompts'] as const,
  capabilityActivity: (scope: CapabilityScope) => [...scopeKey(scope), 'activity'] as const,
  registries: ['registries'] as const,
  registrySearch: (registry: string, search: string) => ['registries', registry, 'search', search] as const,
  workspaces: ['workspaces'] as const,
  workspace: (slug: string) => ['workspaces', slug] as const,
  discovery: ['discovery'] as const,
  auth: ['auth'] as const,
  authConfig: ['auth', 'config'] as const,
  me: ['auth', 'me'] as const,
  ssoSetup: ['auth', 'sso'] as const,
  people: ['auth', 'people'] as const,
  apiKeys: ['api-keys'] as const,
};

/**
 * Reads the router's status and keeps it polled.
 *
 * @returns The query; `data` is the router status.
 */
export function useRouterStatus() {
  return useQuery({
    queryKey: queryKeys.status,
    queryFn: api.getStatus,
    refetchInterval: POLLING_DEFAULTS.statusMs,
  });
}

/**
 * Lists every server and keeps the list polled.
 *
 * @returns The query; `data` is each server's config and live status.
 */
export function useServers() {
  return useQuery({
    queryKey: queryKeys.servers,
    queryFn: api.listServers,
    // Poll so the live call counts / last-called times stay current.
    refetchInterval: POLLING_DEFAULTS.serverListMs,
  });
}

/**
 * Reads one server and keeps it polled.
 *
 * @param name - The server's local name.
 * @returns The query; `data` is the server's config and live status, or null when there is no such server.
 */
export function useServer(name: string) {
  return useQuery({
    queryKey: queryKeys.server(name),
    queryFn: () => api.getServer(name),
    // Keep the detail page's state/pid live (crashes, idle shutdowns).
    refetchInterval: POLLING_DEFAULTS.detailMs,
  });
}

/** A capability listing may spawn the downstream server(s) — allow it to be slow, never auto-retry. */
const CAPABILITY_LISTING = { retry: false, staleTime: POLLING_DEFAULTS.capabilityStaleMs } as const;

/**
 * Lists a scope's tools.
 *
 * @param scope - The server or workspace.
 * @returns The query; `data` is the tools listing. Never retried, since a failed listing may have spawned a server.
 */
export function useCapabilityTools(scope: CapabilityScope) {
  return useQuery({
    ...CAPABILITY_LISTING,
    queryKey: queryKeys.capabilityTools(scope),
    queryFn: () => api.getTools(scope),
  });
}

/**
 * Lists a scope's resources.
 *
 * @param scope - The server or workspace.
 * @returns The query; `data` is the resources and resource templates. Never retried.
 */
export function useCapabilityResources(scope: CapabilityScope) {
  return useQuery({
    ...CAPABILITY_LISTING,
    queryKey: queryKeys.capabilityResources(scope),
    queryFn: () => api.getResources(scope),
  });
}

/**
 * Lists a scope's prompts.
 *
 * @param scope - The server or workspace.
 * @returns The query; `data` is the prompts listing. Never retried.
 */
export function useCapabilityPrompts(scope: CapabilityScope) {
  return useQuery({
    ...CAPABILITY_LISTING,
    queryKey: queryKeys.capabilityPrompts(scope),
    queryFn: () => api.getPrompts(scope),
  });
}

/**
 * Reads the proxied-call log of a server or workspace, polling while mounted.
 *
 * @param scope - The server or workspace.
 * @returns The query; `data` is the recorded calls, which the server keeps in memory only.
 */
export function useCapabilityActivity(scope: CapabilityScope) {
  return useQuery({
    queryKey: queryKeys.capabilityActivity(scope),
    queryFn: () => api.getActivity(scope),
    refetchInterval: POLLING_DEFAULTS.activityMs,
  });
}

/**
 * Reads one workspace and keeps it polled, so member and enabled changes show promptly.
 *
 * @param slug - The workspace's slug.
 * @returns The query; `data` is the workspace with its members and endpoint path, or null when there is none.
 */
export function useWorkspace(slug: string) {
  return useQuery({
    queryKey: queryKeys.workspace(slug),
    queryFn: () => api.getWorkspace(slug),
    refetchInterval: POLLING_DEFAULTS.detailMs,
  });
}

/**
 * Lists the configured registries.
 *
 * @returns The query; `data` is each registry's name and URL.
 */
export function useRegistries() {
  return useQuery({
    queryKey: queryKeys.registries,
    queryFn: api.listRegistries,
  });
}

/**
 * Searches one registry's servers, a page at a time.
 *
 * @param registry - The registry's name; the query stays idle while it is empty.
 * @param search - Search text; empty lists everything.
 * @returns The infinite query; each page is one cursor's worth of entries.
 */
export function useRegistrySearch(registry: string, search: string) {
  return useInfiniteQuery({
    queryKey: queryKeys.registrySearch(registry, search),
    queryFn: ({ pageParam }) =>
      api.searchRegistryServers(registry, {
        search: search || undefined,
        cursor: pageParam,
        limit: PAGE_DEFAULTS.registrySearchPerPage,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: registry.length > 0,
  });
}

/**
 * Lists every workspace.
 *
 * @returns The query; `data` is each workspace's config and endpoint path.
 */
export function useWorkspaces() {
  return useQuery({
    queryKey: queryKeys.workspaces,
    queryFn: api.listWorkspaces,
  });
}

/**
 * Gives a mutation a way to mark queries stale.
 *
 * @returns A function that invalidates every query under each key it is given.
 */
function useInvalidate() {
  const queryClient = useQueryClient();
  return (...keys: readonly (readonly string[])[]) => {
    for (const key of keys) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  };
}

/**
 * What a change to a server makes stale: the servers themselves, the router status, and the
 * workspaces — a workspace lists its members' tools, resources and prompts under its own key.
 */
const SERVER_CHANGE_KEYS = [queryKeys.servers, queryKeys.status, queryKeys.workspaces, queryKeys.discovery] as const;

/**
 * Installs a server.
 *
 * @returns The mutation; takes what to install, yields the new server's config, and invalidates everything a server
 * change makes stale.
 */
export function useInstallServer() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: InstallInput) => api.installServer(input),
    onSuccess: () => invalidate(...SERVER_CHANGE_KEYS),
  });
}

/**
 * Changes a server's config.
 *
 * @returns The mutation; takes the server's `name` plus the fields to change, yields its config, and invalidates
 * everything a server change makes stale.
 */
export function useUpdateServer() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ name, ...input }: EditServerChanges & { name: string }) => api.updateServer(name, input),
    onSuccess: () => invalidate(...SERVER_CHANGE_KEYS),
  });
}

/**
 * Uninstalls a server.
 *
 * @returns The mutation; takes the server's name and invalidates everything a server change makes stale.
 */
export function useDeleteServer() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (name: string) => api.deleteServer(name),
    onSuccess: () => invalidate(...SERVER_CHANGE_KEYS),
  });
}

/**
 * Asks a remote server whether it wants a sign-in.
 *
 * @returns The mutation; takes the server's name, yields its status, and invalidates everything a server change makes
 * stale.
 */
export function useCheckServerOAuth() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (name: string) => api.checkServerOAuth(name),
    onSuccess: () => invalidate(...SERVER_CHANGE_KEYS),
  });
}

/**
 * Starts a remote server's sign-in. Nothing is stale yet: the window it opens reports back when it is done.
 *
 * @returns The mutation; takes the server's name and this window's origin, and yields the login page to open.
 */
export function useStartServerOAuth() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ name, origin }: { name: string; origin: string }) => api.startServerOAuth(name, origin),
    // Only when it finished without a login: a refreshed sign-in changes the status now.
    onSuccess: (result) => {
      if (result.signedIn) {
        invalidate(...SERVER_CHANGE_KEYS);
      }
    },
  });
}

/**
 * Signs a remote server out.
 *
 * @returns The mutation; takes the server's name, yields its status, and invalidates everything a server change makes
 * stale.
 */
export function useSignOutServerOAuth() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (name: string) => api.signOutServerOAuth(name),
    onSuccess: () => invalidate(...SERVER_CHANGE_KEYS),
  });
}

/**
 * Marks everything a server change makes stale, for a change made outside a mutation — the sign-in window's report.
 *
 * @returns A function taking nothing.
 */
export function useInvalidateServers() {
  const invalidate = useInvalidate();
  return () => invalidate(...SERVER_CHANGE_KEYS);
}

/**
 * Restarts a server.
 *
 * @returns The mutation; takes the server's name, yields its status, and invalidates everything a server change makes
 * stale.
 */
export function useRestartServer() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (name: string) => api.restartServer(name),
    onSuccess: () => invalidate(...SERVER_CHANGE_KEYS),
  });
}

/**
 * Health-checks a server by connecting (spawning it if needed) and listing its tools.
 *
 * @returns The mutation; takes the server's name, yields the tools listing, and invalidates everything a server change
 * makes stale, so state and tool count refresh.
 */
export function useTestServerConnection() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (name: string) => api.getTools({ kind: SCOPE_SERVER, name }),
    onSuccess: () => invalidate(queryKeys.servers, queryKeys.status),
  });
}

/**
 * Runs one test call from the UI against a scope.
 *
 * @typeParam Body - What the call sends.
 * @typeParam Result - What the call answers.
 * @param scope - The server or workspace to call.
 * @param run - The API client function that makes the call.
 * @returns The mutation; takes the body, yields the result, and invalidates the scope's activity log (where the call
 * also lands), every server query and the router status.
 */
function useUiCall<Body, Result>(scope: CapabilityScope, run: (scope: CapabilityScope, body: Body) => Promise<Result>) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (body: Body) => run(scope, body),
    onSuccess: () => invalidate(queryKeys.capabilityActivity(scope), queryKeys.servers, queryKeys.status),
  });
}

/**
 * Calls a tool from the UI.
 *
 * @param scope - The server or workspace that serves the tool.
 * @returns The mutation; takes the tool and arguments, yields the tool's result. Invalidates as `useUiCall` does.
 */
export function useCallTool(scope: CapabilityScope) {
  return useUiCall(scope, api.callTool);
}

/**
 * Reads a resource from the UI.
 *
 * @param scope - The server or workspace that serves the resource.
 * @returns The mutation; takes which resource, yields its contents. Invalidates as `useUiCall` does.
 */
export function useReadResource(scope: CapabilityScope) {
  return useUiCall(scope, api.readResource);
}

/**
 * Renders a prompt from the UI.
 *
 * @param scope - The server or workspace that serves the prompt.
 * @returns The mutation; takes the prompt and arguments, yields its messages. Invalidates as `useUiCall` does.
 */
export function useGetPrompt(scope: CapabilityScope) {
  return useUiCall(scope, api.getPrompt);
}

/**
 * Empties a scope's proxied-call log.
 *
 * @param scope - The server or workspace.
 * @returns The mutation; takes nothing and invalidates the scope's activity log.
 */
export function useClearActivity(scope: CapabilityScope) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: () => api.clearActivity(scope),
    onSuccess: () => invalidate(queryKeys.capabilityActivity(scope)),
  });
}

/**
 * Adds a registry.
 *
 * @returns The mutation; takes the registry to add, yields it as saved, and invalidates the registry list.
 */
export function useCreateRegistry() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (registry: { name: string; url: string }) => api.createRegistry(registry),
    onSuccess: () => invalidate(queryKeys.registries),
  });
}

/**
 * Removes a registry.
 *
 * @returns The mutation; takes the registry's name and invalidates the registry list and its searches.
 */
export function useDeleteRegistry() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (name: string) => api.deleteRegistry(name),
    onSuccess: () => invalidate(queryKeys.registries),
  });
}

/**
 * Creates a workspace, or replaces one with its whole member list.
 *
 * @returns The mutation; takes the workspace (with `id` to replace one), yields it as saved, and invalidates every
 * workspace query.
 */
export function useSaveWorkspace() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: WorkspaceSave) => api.saveWorkspace(input),
    onSuccess: () => invalidate(queryKeys.workspaces),
  });
}

/**
 * Deletes a workspace.
 *
 * @returns The mutation; takes the workspace's slug and invalidates every workspace query.
 */
export function useDeleteWorkspace() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (slug: string) => api.deleteWorkspace(slug),
    onSuccess: () => invalidate(queryKeys.workspaces),
  });
}

/**
 * Changes router settings.
 *
 * @returns The mutation; takes the settings to change, yields them as saved, and invalidates the router status.
 */
export function useUpdateSettings() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (changes: SettingsChanges) => api.updateSettings(changes),
    onSuccess: () => invalidate(queryKeys.status, queryKeys.discovery),
  });
}

/**
 * Lists the servers found on the local network and keeps the list polled.
 *
 * @returns The query; `data` says whether the router is watching, and lists what it found.
 */
export function useDiscovery() {
  return useQuery({
    queryKey: queryKeys.discovery,
    queryFn: api.getDiscovery,
    refetchInterval: POLLING_DEFAULTS.discoveryMs,
  });
}

/**
 * Hides a found server, or offers it again.
 *
 * @returns The mutation; takes the key and whether it is dismissed, and refreshes the found servers.
 */
export function useSetDismissed() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (change: { key: string; dismissed: boolean }) => api.setDismissed(change),
    onSuccess: (discovery) => queryClient.setQueryData(queryKeys.discovery, discovery),
  });
}

/**
 * Makes the router re-read its stored config.
 *
 * @returns The mutation; takes nothing, yields the reload result, and invalidates every query in the cache.
 */
export function useReloadConfig() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.reloadConfig(),
    onSuccess: () => queryClient.invalidateQueries(),
  });
}

/**
 * Reads how the sign-in page may sign someone in. Answered signed out.
 *
 * @returns The query; `data` holds `authConfig` and the pairing part of `ssoSetup`.
 */
export function useAuthConfig() {
  return useQuery({ queryKey: queryKeys.authConfig, queryFn: api.getAuthConfig });
}

/**
 * Sets up a router with no account, and keeps the session.
 *
 * @returns The mutation; takes the address and the code, and keeps the session token it yields.
 */
export function useSetUp() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ email, code }: { email: string; code: string | null }) => api.setUp(email, code),
    onSuccess: (token) => {
      keepSession(token);
      invalidate(queryKeys.auth);
    },
  });
}

/**
 * Makes a link for another device.
 *
 * @returns The mutation; takes nothing, yields the link's token.
 */
export function useCreateSignInLink() {
  return useMutation({ mutationFn: () => api.createSignInLink() });
}

/**
 * Spends a link for this device, and keeps the session.
 *
 * @returns The mutation; takes the link's token, keeps the session token it yields, and invalidates who is signed in.
 */
export function useSpendSignInLink() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (token: string) => api.spendSignInLink(token),
    onSuccess: (session) => {
      keepSession(session);
      invalidate(queryKeys.auth);
    },
  });
}

/**
 * Changes the signed-in person's address.
 *
 * @returns The mutation; takes the new address, and invalidates who is signed in.
 */
export function useChangeEmail() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (newEmail: string) => api.changeEmail(newEmail),
    onSuccess: () => invalidate(queryKeys.me),
  });
}

/**
 * Spends a provider sign-in's one-time token and keeps the session.
 *
 * @returns The mutation; takes the one-time token, keeps the session token it yields, and invalidates who is signed in.
 */
export function useVerifyOidcSignIn() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (token: string) => api.verifyOidcSignIn(token),
    onSuccess: (session) => {
      keepSession(session);
      invalidate(queryKeys.auth);
    },
  });
}

/**
 * Signs the UI out.
 *
 * @returns The mutation; takes nothing, ends the session on the server, then forgets it and every cached answer
 * whatever the server said: the token is the UI's to drop.
 */
export function useSignOut() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.signOut(),
    onSettled: () => {
      forgetSession({ signedOut: true });
      queryClient.clear();
    },
  });
}

/**
 * Reads who the UI is signed in as.
 *
 * @returns The query; `data` is the signed-in user.
 */
export function useMe() {
  return useQuery({ queryKey: queryKeys.me, queryFn: api.getMe });
}

/**
 * Reads how sign-in through an OIDC provider is set up.
 *
 * @returns The query; `data` is the setup.
 */
export function useSsoSetup() {
  return useQuery({ queryKey: queryKeys.ssoSetup, queryFn: api.getSsoSetup });
}

/**
 * Pairs the router with an OIDC provider from its setup URL.
 *
 * @returns The mutation; takes the setup URL and, on a new router, the setup code, yields the new setup, and invalidates every sign-in query.
 */
export function usePairSso() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ setupUrl, setupCode = null }: { setupUrl: string; setupCode?: string | null }) =>
      api.pairSso(setupUrl, setupCode),
    onSuccess: () => invalidate(queryKeys.auth),
  });
}

/**
 * Disconnects a paired OIDC provider.
 *
 * @returns The mutation; takes the provider's id, yields the new setup, and invalidates every sign-in query.
 */
export function useUnpairSso() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (providerId: string) => api.unpairSso(providerId),
    onSuccess: () => invalidate(queryKeys.auth),
  });
}

/**
 * Lists everyone who has an account.
 *
 * @returns The query; `data` is the people.
 */
export function usePeople() {
  return useQuery({ queryKey: queryKeys.people, queryFn: api.listPeople });
}

/**
 * Gives a person a role.
 *
 * @returns The mutation; takes the person's id and their new role, and invalidates who may do what.
 */
export function useSetUserRole() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: UsersRoleEnum }) => api.setUserRole(userId, role),
    onSuccess: () => invalidate(queryKeys.auth),
  });
}

/**
 * Lists the operator's API keys.
 *
 * @returns The query; `data` is every key, without its secret.
 */
export function useApiKeys() {
  return useQuery({ queryKey: queryKeys.apiKeys, queryFn: api.listApiKeys });
}

/**
 * Makes an API key.
 *
 * @returns The mutation; takes the key's name and lifetime, yields the key with its secret, and invalidates the key
 * list.
 */
export function useCreateApiKey() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: api.CreateApiKeyInput) => api.createApiKey(input),
    onSuccess: () => invalidate(queryKeys.apiKeys),
  });
}

/**
 * Revokes an API key.
 *
 * @returns The mutation; takes the key's id and invalidates the key list.
 */
export function useRevokeApiKey() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (id: string) => api.revokeApiKey(id),
    onSuccess: () => invalidate(queryKeys.apiKeys),
  });
}
