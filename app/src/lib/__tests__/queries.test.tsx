import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FILESYSTEM_ID,
  oauthStart,
  RESEARCH_ID,
  reloadResult,
  serverRecord,
  serverRuntime,
  stdioServer,
} from '@/storybook/fixtures';
import * as api from '../api.ts';
import * as queries from '../queries.ts';

const { queryKeys } = queries;

const WORKSPACE_SCOPE: api.CapabilityScope = { kind: api.SCOPE_WORKSPACE, id: RESEARCH_ID, slug: 'research' };

/** The queries that list or count servers, which a change to any server makes stale. */
const SHOWS_SERVERS = {
  'the server list': queryKeys.servers,
  'the router status': queryKeys.status,
  "a workspace's tools": queryKeys.capabilityTools(WORKSPACE_SCOPE),
  'the discovery list': queryKeys.discovery,
};

/** A hook that yields a function to run, such as a mutation already given its variables. */
type UseRun = () => () => Promise<unknown>;

/** One server mutation of the table. */
interface ServerMutation {
  /** Stubs the API call the mutation makes. */
  stubApi: () => void;
  /** Yields the mutation, ready to run. */
  useRun: UseRun;
}

/**
 * Binds a mutation hook to the variables it is run with.
 *
 * @typeParam Variables - What the mutation takes.
 * @param useBoundMutation - The mutation hook.
 * @param variables - What to run it with.
 * @returns A hook yielding a function that runs the mutation.
 */
function runWith<Variables>(
  useBoundMutation: () => { mutateAsync: (variables: Variables) => Promise<unknown> },
  variables: Variables,
): UseRun {
  return () => {
    const { mutateAsync } = useBoundMutation();
    return () => mutateAsync(variables);
  };
}

/** Every mutation that changes a server's config, whether it runs, or its sign-in, by hook name. */
const SERVER_MUTATIONS: Record<string, ServerMutation> = {
  useInstallServer: {
    stubApi: () => vi.spyOn(api, 'installServer').mockResolvedValue(serverRecord(stdioServer())),
    useRun: runWith(queries.useInstallServer, { source: stdioServer().config.source }),
  },
  useUpdateServer: {
    stubApi: () => vi.spyOn(api, 'updateServer').mockResolvedValue(serverRecord(stdioServer())),
    useRun: runWith(queries.useUpdateServer, { id: FILESYSTEM_ID, enabled: false }),
  },
  useDeleteServer: {
    stubApi: () => vi.spyOn(api, 'deleteServer').mockResolvedValue(undefined),
    useRun: runWith(queries.useDeleteServer, FILESYSTEM_ID),
  },
  useRestartServer: {
    stubApi: () => vi.spyOn(api, 'restartServer').mockResolvedValue(serverRuntime(stdioServer())),
    useRun: runWith(queries.useRestartServer, FILESYSTEM_ID),
  },
  useCheckServerOAuth: {
    stubApi: () => vi.spyOn(api, 'checkServerOAuth').mockResolvedValue(serverRuntime(stdioServer())),
    useRun: runWith(queries.useCheckServerOAuth, FILESYSTEM_ID),
  },
  useStartServerOAuth: {
    // Only a sign-in that finishes without a login changes the server; otherwise the sign-in window reports back.
    stubApi: () => vi.spyOn(api, 'startServerOAuth').mockResolvedValue(oauthStart({ signedIn: true })),
    useRun: runWith(queries.useStartServerOAuth, { id: FILESYSTEM_ID, origin: 'http://localhost' }),
  },
  useSignOutServerOAuth: {
    stubApi: () => vi.spyOn(api, 'signOutServerOAuth').mockResolvedValue(serverRuntime(stdioServer())),
    useRun: runWith(queries.useSignOutServerOAuth, FILESYSTEM_ID),
  },
  useReloadConfig: {
    stubApi: () => vi.spyOn(api, 'reloadConfig').mockResolvedValue(reloadResult()),
    useRun: runWith(queries.useReloadConfig, undefined),
  },
};

/**
 * The mutations that leave every server's config, running state and sign-in as they were. One that changes any of
 * these belongs in `SERVER_MUTATIONS`.
 */
const OTHER_MUTATIONS = [
  'useTestServerConnection',
  'useCallTool',
  'useReadResource',
  'useGetPrompt',
  'useClearActivity',
  'useSaveWorkspace',
  'useDeleteWorkspace',
  'useUpdateSettings',
  'useSetDismissed',
  'useSetUp',
  'useCreateSignInLink',
  'useSpendSignInLink',
  'useChangeEmail',
  'useVerifyOidcSignIn',
  'useSignOut',
  'usePairSso',
  'useUnpairSso',
  'useSetUserRole',
  'useDeleteUser',
  'useCreateApiKey',
  'useRevokeApiKey',
];

/**
 * Renders a hook with a query client of the test's own.
 *
 * @typeParam Result - What the hook returns.
 * @param useHook - The hook.
 * @param queryClient - The client it reads and invalidates.
 * @returns What the hook returned.
 */
function renderWith<Result>(useHook: () => Result, queryClient: QueryClient): Result {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(useHook, { wrapper }).result.current;
}

/**
 * Runs what a hook yields over a cache holding everything that shows servers.
 *
 * @param useRun - The hook.
 * @returns The names in `SHOWS_SERVERS` of what it marked stale.
 */
async function staleAfter(useRun: UseRun): Promise<string[]> {
  const queryClient = new QueryClient();
  for (const key of Object.values(SHOWS_SERVERS)) {
    queryClient.setQueryData(key, {});
  }

  const run = renderWith(useRun, queryClient);
  await act(run);

  return Object.entries(SHOWS_SERVERS)
    .filter(([, key]) => queryClient.getQueryState(key)?.isInvalidated)
    .map(([name]) => name);
}

/**
 * Finds the mutation hooks `queries.ts` exports by rendering each hook, with its queries turned off so none sends a
 * request.
 *
 * @returns Their names.
 */
function exportedMutationHooks(): string[] {
  const queryClient = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const exported: [string, unknown][] = Object.entries(queries);
  return exported
    .filter(([name, value]) => {
      const isHook = name.startsWith('use') && typeof value === 'function';
      return isHook && typeof renderWith(() => value(WORKSPACE_SCOPE), queryClient).mutate === 'function';
    })
    .map(([name]) => name);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a server mutation', () => {
  it.each(Object.entries(SERVER_MUTATIONS))(
    'marks everything that shows servers stale: %s',
    async (_name, mutation) => {
      mutation.stubApi();

      const stale = await staleAfter(mutation.useRun);

      expect(stale).toEqual(Object.keys(SHOWS_SERVERS));
    },
  );

  it('is told apart from the other mutations, for every mutation hook there is', () => {
    const toldApart = [...Object.keys(SERVER_MUTATIONS), ...OTHER_MUTATIONS];

    expect(exportedMutationHooks().sort()).toEqual(toldApart.sort());
  });
});

describe('useInvalidateServers', () => {
  it('marks everything that shows servers stale', async () => {
    const stale = await staleAfter(() => {
      const invalidateServers = queries.useInvalidateServers();
      return async () => invalidateServers();
    });

    expect(stale).toEqual(Object.keys(SHOWS_SERVERS));
  });
});

describe('useDeleteUser', () => {
  it('marks the people and the API keys stale', async () => {
    vi.spyOn(api, 'deleteUser').mockResolvedValue();
    const queryClient = new QueryClient();
    const showsPeople = [queryKeys.people, queryKeys.apiKeys];
    for (const key of showsPeople) {
      queryClient.setQueryData(key, []);
    }

    const { mutateAsync } = renderWith(queries.useDeleteUser, queryClient);
    await act(() => mutateAsync('a-person'));

    expect(showsPeople.map((key) => queryClient.getQueryState(key)?.isInvalidated)).toEqual([true, true]);
  });
});
