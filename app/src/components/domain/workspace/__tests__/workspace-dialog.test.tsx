import { serverConfigSchema } from '@mcp-router/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerRuntimeState } from '@/__generated__/graphql';
import type { WorkspaceView } from '@/lib/api';
import * as api from '@/lib/api';
import { renderWithProviders } from '@/render-with-providers';
import { remoteServer, serverId, stdioServer, workspace } from '@/storybook/fixtures';
import { WorkspaceDialog } from '../workspace-dialog.tsx';

// Dotted names on purpose: they are legal server names, and a form path would split on them.
const SERVERS = [
  stdioServer({ name: 'io.github.echo', state: ServerRuntimeState.Stopped }),
  remoteServer({
    name: 'acme.remote',
    config: serverConfigSchema.parse({
      name: 'acme.remote',
      source: { type: 'remote' },
      transport: { type: 'streamable-http', url: 'https://acme.test/mcp', headers: {} },
    }),
  }),
];
const ECHO_ID = serverId('io.github.echo');
const REMOTE_ID = serverId('acme.remote');

const WORKSPACE = workspace({
  name: 'Acme',
  slug: 'acme',
  description: null,
  members: { 'io.github.echo': { enabled: true, env: { API_KEY: 'one' }, serverId: ECHO_ID } },
});

function renderDialog(workspace?: WorkspaceView) {
  const onOpenChange = vi.fn();
  renderWithProviders(<WorkspaceDialog open onOpenChange={onOpenChange} workspace={workspace} />);
  return onOpenChange;
}

describe('WorkspaceDialog', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'listServers').mockResolvedValue(SERVERS);
  });

  it('creates a workspace from the switched-on servers and their overrides', async () => {
    const user = userEvent.setup();
    const createSpy = vi.spyOn(api, 'saveWorkspace').mockResolvedValue(workspace({ name: 'Backend' }));
    const onOpenChange = renderDialog();

    await user.type(screen.getByLabelText(/^Workspace name/), 'Backend');
    expect(screen.getByText('/mcp/w/backend')).toBeInTheDocument();

    await user.click(await screen.findByRole('switch', { name: 'Include io.github.echo' }));
    await user.click(screen.getByRole('button', { name: 'Overrides' }));
    await user.type(screen.getByLabelText('Env overrides (KEY=VALUE per line)'), 'API_KEY=two');

    // A remote member's URL override starts at the base URL, and is only saved once it differs.
    await user.click(screen.getByRole('switch', { name: 'Include acme.remote' }));
    await user.click(screen.getAllByRole('button', { name: 'Overrides' })[1] as HTMLElement);
    expect(screen.getByLabelText('URL override')).toHaveValue('https://acme.test/mcp');
    await user.type(screen.getByLabelText('URL override'), '/team');

    await user.click(screen.getByRole('button', { name: 'Create workspace' }));

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy).toHaveBeenCalledWith({
      name: 'Backend',
      enabled: true,
      description: null,
      members: [
        { serverId: ECHO_ID, enabled: true, env: { API_KEY: 'two' } },
        { serverId: REMOTE_ID, enabled: true, url: 'https://acme.test/mcp/team' },
      ],
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('prefills an existing workspace and drops a member that is switched off', async () => {
    const user = userEvent.setup();
    const updateSpy = vi.spyOn(api, 'saveWorkspace').mockResolvedValue(workspace({ name: 'Acme' }));
    renderDialog(WORKSPACE);

    const echo = await screen.findByRole('switch', { name: 'Include io.github.echo' });
    expect(echo).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Overrides' }));
    expect(screen.getByLabelText('Env overrides (KEY=VALUE per line)')).toHaveValue('API_KEY=one');

    await user.click(echo);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy).toHaveBeenCalledWith({
      id: WORKSPACE.id,
      slug: 'acme',
      name: 'Acme',
      enabled: true,
      description: null,
      members: [],
    });
  });

  it('keeps a member that is switched off on the workspace page, with its overrides', async () => {
    const user = userEvent.setup();
    const updateSpy = vi.spyOn(api, 'saveWorkspace').mockResolvedValue(workspace({ name: 'Acme' }));
    const members = { 'io.github.echo': { enabled: false, env: { API_KEY: 'one' }, serverId: ECHO_ID } };
    renderDialog({ ...WORKSPACE, members });

    expect(await screen.findByRole('switch', { name: 'Include io.github.echo' })).toBeChecked();
    expect(screen.getByText('disabled')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ members: [{ serverId: ECHO_ID, enabled: false, env: { API_KEY: 'one' } }] }),
    );
  });

  it('resends what a member is told of its callers, an empty list of client headers included', async () => {
    const user = userEvent.setup();
    const updateSpy = vi.spyOn(api, 'saveWorkspace').mockResolvedValue(workspace({ name: 'Acme' }));
    const member = { enabled: true, forwardCaller: true, forwardHeaders: [], serverId: ECHO_ID };
    renderDialog({ ...WORKSPACE, members: { 'io.github.echo': member } });

    await screen.findByRole('switch', { name: 'Include io.github.echo' });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({ members: [member] }));
  });

  it.each(['Choose the client headers to pass on', 'Include io.github.echo'])(
    'keeps a refused client header in sight, and lets "%s" drop it',
    async (toggle) => {
      const user = userEvent.setup();
      const updateSpy = vi.spyOn(api, 'saveWorkspace').mockResolvedValue(workspace({ name: 'Acme' }));
      renderDialog(WORKSPACE);
      await user.click(await screen.findByRole('button', { name: 'Overrides' }));
      await user.click(screen.getByRole('switch', { name: 'Choose the client headers to pass on' }));
      await user.type(screen.getByLabelText('Client headers to pass on (one per line)'), 'Cookie');

      await user.click(screen.getByRole('button', { name: 'Overrides' }));
      expect(screen.getByText('"cookie" carries credentials and is never forwarded')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();

      await user.click(screen.getByRole('switch', { name: toggle }));
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
      expect(JSON.stringify(updateSpy.mock.calls)).not.toContain('cookie');
    },
  );

  it('sends an emptied description as null so the server clears it, and reports the saved workspace', async () => {
    const user = userEvent.setup();
    const saved = workspace({ name: 'Acme', slug: 'acme' });
    const updateSpy = vi.spyOn(api, 'saveWorkspace').mockResolvedValue(saved);
    const onSaved = vi.fn();
    renderWithProviders(
      <WorkspaceDialog
        open
        onOpenChange={vi.fn()}
        onSaved={onSaved}
        workspace={{ ...WORKSPACE, description: 'Team servers' }}
      />,
    );

    await screen.findByRole('switch', { name: 'Include io.github.echo' });
    await user.clear(screen.getByLabelText('Description (optional)'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({ description: null }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
  });

  // The members to save are rebuilt from the installed-server list, so a save made before that list has
  // loaded (or while it is failing) must resend the ones the workspace has: an empty list would empty it.
  it('keeps the members it has when saved before the server list has loaded', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'listServers').mockReturnValue(new Promise(() => {}));
    const updateSpy = vi.spyOn(api, 'saveWorkspace').mockResolvedValue(workspace({ name: 'Acme' }));
    renderDialog(WORKSPACE);

    await user.type(screen.getByLabelText('Description (optional)'), 'Team servers');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy).toHaveBeenCalledWith({
      id: WORKSPACE.id,
      slug: 'acme',
      name: 'Acme',
      enabled: true,
      description: 'Team servers',
      members: [{ serverId: ECHO_ID, enabled: true, env: { API_KEY: 'one' } }],
    });
  });

  it('does not report an empty server list while it is still loading', () => {
    vi.spyOn(api, 'listServers').mockReturnValue(new Promise(() => {}));
    renderDialog(WORKSPACE);

    expect(screen.queryByText('No servers installed yet.')).not.toBeInTheDocument();
  });
});
