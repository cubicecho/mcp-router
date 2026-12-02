import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { PointerEventsCheckLevel } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerRuntimeState } from '@/__generated__/graphql';
import type { McpTool } from '@/lib/api';
import * as api from '@/lib/api';
import { renderWithProviders } from '@/render-with-providers';
import { remoteServer } from '@/storybook/fixtures';
import { ServerList } from '../server-list.tsx';

/** A tool with only its name set. */
const tool = (name: string): McpTool => ({
  name,
  title: null,
  description: null,
  inputSchema: null,
  outputSchema: null,
  annotations: null,
});

const server = remoteServer({ name: 'my-server', state: ServerRuntimeState.Running, toolCount: 0 });

function renderList() {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => <ServerList servers={[server]} />,
  });
  const detailRoute = createRoute({ getParentRoute: () => rootRoute, path: '/servers/$name', component: () => null });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, detailRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  // biome-ignore lint/suspicious/noExplicitAny: test router typing
  return renderWithProviders(<RouterProvider router={router as any} />);
}

describe('ServerList row actions menu', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('lists the downstream tools when clicked and reports the count', async () => {
    const toolsSpy = vi.spyOn(api, 'getTools').mockResolvedValue({
      tools: [tool('echo'), tool('add')],
    });

    const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
    renderList();

    await user.click(await screen.findByRole('button', { name: 'Actions for my-server' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Test connection' }));

    await waitFor(() => expect(toolsSpy).toHaveBeenCalledWith({ kind: 'server', name: 'my-server' }));
    expect(await screen.findByText('my-server connected — 2 tools')).toBeInTheDocument();
  });

  it('asks before deleting, and deletes only once confirmed', async () => {
    const deleteSpy = vi.spyOn(api, 'deleteServer').mockResolvedValue(undefined);

    const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
    renderList();

    await user.click(await screen.findByRole('button', { name: 'Actions for my-server' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));

    const dialog = await screen.findByRole('alertdialog', { name: 'Delete my-server?' });
    expect(deleteSpy).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Delete server' }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith('my-server'));
  });
});
