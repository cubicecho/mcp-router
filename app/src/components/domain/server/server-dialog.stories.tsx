import { ErrorCode, HttpStatus } from '@mcp-router/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import {
  DOCS_ID,
  FILESYSTEM_ID,
  needsSignInServer,
  remoteServer,
  serverRow,
  serverRuntime,
  stdioServer,
} from '@/storybook/fixtures';
import { apiError, apiRequest, pending } from '@/storybook/mock-api';
import { ServerDialog } from './server-dialog.tsx';

const ADD_ROUTE = 'InstallServer';
const UPDATE_ROUTE = 'UpdateServer';
const CHECK_ROUTE = 'CheckServerOAuth';
const PASTED_CONFIG = JSON.stringify({
  mcpServers: {
    thinking: { command: 'npx', args: ['-y', 'thinking-mcp'], env: { DEPTH: '3' } },
    other: { command: 'node', args: [] },
  },
});

const meta = {
  component: ServerDialog,
  args: { open: true, onOpenChange: fn() },
  parameters: { api: { [ADD_ROUTE]: { installServer: serverRow(stdioServer({ name: 'echo' })) } } },
} satisfies Meta<typeof ServerDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AddIsOffUntilANameAndACommandAreGiven: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await expect(dialog.getByRole('tab', { name: 'Command (stdio)' })).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByRole('button', { name: 'Add server' })).toBeDisabled();
    await userEvent.type(dialog.getByRole('textbox', { name: 'Local name' }), 'echo');
    await expect(dialog.getByRole('button', { name: 'Add server' })).toBeDisabled();
    await userEvent.type(dialog.getByRole('textbox', { name: 'Command' }), 'npx');
    await expect(dialog.getByRole('button', { name: 'Add server' })).toBeEnabled();
    await expect(dialog.getByText('Route segment for this server: /mcp/echo')).toBeVisible();
  },
};

export const AddsACommandServer: Story = {
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await userEvent.type(dialog.getByRole('textbox', { name: 'Local name' }), 'echo');
    await userEvent.type(dialog.getByRole('textbox', { name: 'Command' }), 'npx');
    await userEvent.type(dialog.getByRole('textbox', { name: 'Arguments (one per line)' }), '-y{Enter}echo-mcp');
    await userEvent.type(dialog.getByRole('textbox', { name: 'Working directory (optional)' }), '/srv/echo');
    await userEvent.click(dialog.getByRole('button', { name: 'Add variable' }));
    await userEvent.type(dialog.getByRole('textbox', { name: 'Variable 1' }), 'API_KEY');
    await userEvent.type(dialog.getByRole('textbox', { name: 'Value 1' }), 'abc123');
    await userEvent.click(dialog.getByRole('button', { name: 'Add server' }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(ADD_ROUTE, {
        input: {
          name: 'echo',
          source: { type: 'remote' },
          transport: { type: 'stdio', command: 'npx', args: ['-y', 'echo-mcp'], cwd: '/srv/echo' },
          env: { API_KEY: 'abc123' },
          enabled: true,
        },
      }),
    );
    await waitFor(() => expect(body.getByText('Added echo')).toBeVisible());
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
  },
};

export const AddsAnHttpServer: Story = {
  parameters: {
    api: {
      [ADD_ROUTE]: { installServer: serverRow(remoteServer({ name: 'notes' })) },
      [CHECK_ROUTE]: { checkServerOAuth: serverRuntime(remoteServer({ name: 'notes' })) },
    },
  },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await userEvent.type(dialog.getByRole('textbox', { name: 'Local name' }), 'notes');
    await userEvent.click(dialog.getByRole('tab', { name: 'HTTP (streamable)' }));
    await userEvent.type(await dialog.findByRole('textbox', { name: 'Server URL' }), 'https://notes.example.test/mcp');
    await userEvent.click(dialog.getByRole('button', { name: 'Add header' }));
    await userEvent.type(dialog.getByRole('textbox', { name: 'Header 1' }), 'Authorization');
    await userEvent.type(dialog.getByRole('textbox', { name: 'Value 1' }), 'Bearer abc');
    await userEvent.click(dialog.getByRole('button', { name: 'Add server' }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(ADD_ROUTE, {
        input: {
          name: 'notes',
          source: { type: 'remote' },
          transport: {
            type: 'streamable-http',
            url: 'https://notes.example.test/mcp',
            headers: { Authorization: 'Bearer abc' },
          },
          env: {},
          enabled: true,
        },
      }),
    );
    await waitFor(() => expect(args.onOpenChange).toHaveBeenCalledWith(false));
  },
};

export const RejectsAUrlThatIsNotOne: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await userEvent.type(dialog.getByRole('textbox', { name: 'Local name' }), 'notes');
    await userEvent.click(dialog.getByRole('tab', { name: 'HTTP (streamable)' }));
    const url = await dialog.findByRole('textbox', { name: 'Server URL' });
    await userEvent.type(url, 'not a url');
    await expect(await dialog.findByText('Enter a valid URL')).toBeVisible();
    await expect(url).toBeInvalid();
    await expect(dialog.getByRole('button', { name: 'Add server' })).toBeDisabled();
  },
};

export const RejectsANameThatCannotBeARoute: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await userEvent.type(dialog.getByRole('textbox', { name: 'Local name' }), 'Bad Name');
    await userEvent.type(dialog.getByRole('textbox', { name: 'Command' }), 'npx');
    await expect(await dialog.findByText(/lowercase alphanumerics/)).toBeVisible();
    await expect(dialog.getByText('Route segment for this server: /mcp/…')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Add server' })).toBeDisabled();
  },
};

export const FillsTheFieldsFromAPastedConfig: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await expect(dialog.getByRole('button', { name: 'Apply config' })).toBeDisabled();
    await userEvent.click(dialog.getByRole('textbox', { name: 'Paste a config' }));
    await userEvent.paste(PASTED_CONFIG);
    await userEvent.click(dialog.getByRole('button', { name: 'Apply config' }));

    await expect(dialog.getByRole('textbox', { name: 'Local name' })).toHaveValue('thinking');
    await expect(dialog.getByRole('textbox', { name: 'Command' })).toHaveValue('npx');
    await expect(dialog.getByRole('textbox', { name: 'Arguments (one per line)' })).toHaveValue('-y\nthinking-mcp');
    await expect(dialog.getByRole('textbox', { name: 'Variable 1' })).toHaveValue('DEPTH');
    await expect(dialog.getByRole('textbox', { name: 'Value 1' })).toHaveValue('3');
    // Only the first server of the paste is used, and the toast says so.
    await waitFor(() => expect(body.getByText(/Ignored 1 other server in the paste/)).toBeVisible());
    await expect(dialog.getByRole('button', { name: 'Add server' })).toBeEnabled();
  },
};

export const SaysWhyAPastedConfigCannotBeRead: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await userEvent.type(dialog.getByRole('textbox', { name: 'Paste a config' }), 'not json');
    await userEvent.click(dialog.getByRole('button', { name: 'Apply config' }));
    await waitFor(() => expect(body.getByText(/^Could not parse config:/)).toBeVisible());
    await expect(dialog.getByRole('textbox', { name: 'Command' })).toHaveValue('');
  },
};

export const FillsTheHttpTabFromAPastedUrl: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await userEvent.click(dialog.getByRole('textbox', { name: 'Paste a config' }));
    await userEvent.paste(
      JSON.stringify({
        mcpServers: { notes: { url: 'https://notes.example.test/mcp', headers: { Authorization: 'Bearer abc' } } },
      }),
    );
    await userEvent.click(dialog.getByRole('button', { name: 'Apply config' }));

    await expect(dialog.getByRole('tab', { name: 'HTTP (streamable)' })).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByRole('textbox', { name: 'Local name' })).toHaveValue('notes');
    await expect(dialog.getByRole('textbox', { name: 'Server URL' })).toHaveValue('https://notes.example.test/mcp');
    await expect(dialog.getByRole('textbox', { name: 'Header 1' })).toHaveValue('Authorization');
    await expect(dialog.getByRole('textbox', { name: 'Value 1' })).toHaveValue('Bearer abc');
    await waitFor(() => expect(body.getByText('Config applied — fields filled in below')).toBeVisible());
    await expect(dialog.getByRole('button', { name: 'Add server' })).toBeEnabled();
  },
};

export const SaysWhatAPastedServerIsMissing: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await userEvent.click(dialog.getByRole('textbox', { name: 'Paste a config' }));
    // Trailing commas are read past, so what is refused is the missing command.
    await userEvent.paste('{ "mcpServers": { "thinking": { "args": ["-y", "thinking-mcp"], }, }, }');
    await userEvent.click(dialog.getByRole('button', { name: 'Apply config' }));
    await waitFor(() =>
      expect(body.getByText('Could not parse config: server "thinking": needs a command')).toBeVisible(),
    );
    await expect(dialog.getByRole('textbox', { name: 'Local name' })).toHaveValue('');
  },
};

export const ShowsWhyTheServerRefused: Story = {
  parameters: {
    api: { [ADD_ROUTE]: apiError(HttpStatus.Conflict, ErrorCode.Conflict, 'Server "echo" already exists') },
  },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await userEvent.type(dialog.getByRole('textbox', { name: 'Local name' }), 'echo');
    await userEvent.type(dialog.getByRole('textbox', { name: 'Command' }), 'npx');
    await userEvent.click(dialog.getByRole('button', { name: 'Add server' }));
    await waitFor(() => expect(body.getByText('Server "echo" already exists')).toBeVisible());
    // The dialog stays open with what was typed.
    await expect(args.onOpenChange).not.toHaveBeenCalled();
    await expect(dialog.getByRole('textbox', { name: 'Local name' })).toHaveValue('echo');
  },
};

export const WhileAdding: Story = {
  parameters: { api: { [ADD_ROUTE]: pending() } },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await userEvent.type(dialog.getByRole('textbox', { name: 'Local name' }), 'echo');
    await userEvent.type(dialog.getByRole('textbox', { name: 'Command' }), 'npx');
    await userEvent.click(dialog.getByRole('button', { name: 'Add server' }));
    await expect(await dialog.findByRole('button', { name: /Adding…/ })).toBeDisabled();
    await expect(args.onOpenChange).not.toHaveBeenCalled();
  },
};

export const EditsACommandServer: Story = {
  args: { server: stdioServer() },
  parameters: { api: { [UPDATE_ROUTE]: { updateServer: serverRow(stdioServer()) } } },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Edit filesystem' }));
    // The name is the route, so it cannot change; there is nothing to paste into an existing server.
    await expect(dialog.getByRole('textbox', { name: 'Local name' })).toBeDisabled();
    await expect(dialog.getByRole('textbox', { name: 'Local name' })).toHaveValue('filesystem');
    await expect(dialog.queryByRole('textbox', { name: 'Paste a config' })).not.toBeInTheDocument();
    await expect(dialog.getByRole('textbox', { name: 'Arguments (one per line)' })).toHaveValue('index.js\n/tmp');
    await expect(dialog.getByRole('textbox', { name: 'Variable 1' })).toHaveValue('ROOT_DIR');
    await expect(dialog.getByRole('textbox', { name: 'Value 1' })).toHaveValue('/tmp');

    const command = dialog.getByRole('textbox', { name: 'Command' });
    await expect(command).toHaveValue('node');
    await userEvent.clear(command);
    await userEvent.type(command, 'bun');
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(UPDATE_ROUTE, {
        id: FILESYSTEM_ID,
        input: {
          transport: { type: 'stdio', command: 'bun', args: ['index.js', '/tmp'] },
          isolation: 'shared',
          forwardCaller: true,
          forwardHeaders: ['x-agent-id', 'x-run-id'],
          env: { ROOT_DIR: '/tmp' },
        },
      }),
    );
    await waitFor(() => expect(body.getByText('Updated filesystem')).toBeVisible());
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
  },
};

export const EditsAnHttpServer: Story = {
  args: { server: remoteServer() },
  parameters: { api: { [UPDATE_ROUTE]: { updateServer: serverRow(remoteServer()) } } },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Edit docs' }));
    await expect(dialog.getByRole('tab', { name: 'HTTP (streamable)' })).toHaveAttribute('aria-selected', 'true');
    const url = dialog.getByRole('textbox', { name: 'Server URL' });
    await expect(url).toHaveValue('https://docs.example.test/mcp');
    await userEvent.type(url, '/v2');
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));

    // A proxied server has no child process, so no env is sent.
    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(UPDATE_ROUTE, {
        id: DOCS_ID,
        input: {
          transport: { type: 'streamable-http', url: 'https://docs.example.test/mcp/v2', headers: {} },
          isolation: 'shared',
          forwardCaller: true,
          forwardHeaders: ['x-agent-id', 'x-run-id'],
        },
      }),
    );
    await waitFor(() => expect(args.onOpenChange).toHaveBeenCalledWith(false));
  },
};

export const GivesEachAgentASessionOfItsOwn: Story = {
  args: { server: remoteServer() },
  parameters: { api: { [UPDATE_ROUTE]: { updateServer: serverRow(remoteServer()) } } },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Edit docs' }));
    const perAgent = dialog.getByRole('switch', { name: 'A session per agent' });
    await expect(perAgent).not.toBeChecked();

    await userEvent.click(perAgent);
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(UPDATE_ROUTE, {
        id: DOCS_ID,
        input: {
          transport: { type: 'streamable-http', url: 'https://docs.example.test/mcp', headers: {} },
          isolation: 'handle',
          forwardCaller: true,
          forwardHeaders: ['x-agent-id', 'x-run-id'],
        },
      }),
    );
  },
};

export const ChoosesWhatTheServerIsToldOfItsCallers: Story = {
  args: { server: remoteServer() },
  parameters: { api: { [UPDATE_ROUTE]: { updateServer: serverRow(remoteServer()) } } },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Edit docs' }));
    const tell = dialog.getByRole('switch', { name: 'Tell the server who is calling' });
    await expect(tell).toBeChecked();
    const headers = dialog.getByRole('textbox', { name: 'Client headers to pass on (one per line)' });
    await expect(headers).toHaveValue('x-agent-id\nx-run-id');

    // A header that carries credentials is refused before anything is sent.
    await userEvent.clear(headers);
    await userEvent.type(headers, 'Authorization');
    await expect(await dialog.findByText('"authorization" carries credentials and is never forwarded')).toBeVisible();
    await expect(headers).toBeInvalid();

    await userEvent.clear(headers);
    await userEvent.type(headers, 'X-Tenant');
    await userEvent.click(tell);
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(UPDATE_ROUTE, {
        id: DOCS_ID,
        input: expect.objectContaining({ forwardCaller: false, forwardHeaders: ['x-tenant'] }),
      }),
    );
  },
};

export const ShowsWhyTheEditWasRefused: Story = {
  args: { server: stdioServer() },
  parameters: {
    api: {
      [UPDATE_ROUTE]: apiError(
        HttpStatus.BadRequest,
        ErrorCode.BadUserInput,
        'Invalid transport',
        'cwd must be absolute',
      ),
    },
  },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Edit filesystem' }));
    await userEvent.type(dialog.getByRole('textbox', { name: 'Working directory (optional)' }), 'relative');
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(body.getByText('Invalid transport: cwd must be absolute')).toBeVisible());
    await expect(args.onOpenChange).not.toHaveBeenCalled();
  },
};

/** Fills in a new HTTP server called `ha` at Home Assistant's MCP URL. */
async function fillHomeAssistant(dialog: ReturnType<typeof within>) {
  await userEvent.type(dialog.getByRole('textbox', { name: 'Local name' }), 'ha');
  await userEvent.click(dialog.getByRole('tab', { name: 'HTTP (streamable)' }));
  await userEvent.type(
    await dialog.findByRole('textbox', { name: 'Server URL' }),
    'http://homeassistant.local:8123/api/mcp',
  );
}

export const AsksToSignInWhenTheNewServerWantsALogin: Story = {
  parameters: {
    api: {
      [ADD_ROUTE]: { installServer: serverRow(remoteServer({ name: 'ha' })) },
      [CHECK_ROUTE]: { checkServerOAuth: serverRuntime(needsSignInServer({ name: 'ha' })) },
    },
  },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await fillHomeAssistant(dialog);
    await userEvent.click(dialog.getByRole('button', { name: 'Add server' }));

    const signIn = within(await body.findByRole('dialog', { name: 'Sign in to ha' }));
    await expect(signIn.getByRole('button', { name: 'Sign in' })).toBeEnabled();
    await expect(args.onOpenChange).not.toHaveBeenCalled();

    await userEvent.click(signIn.getByRole('button', { name: 'Later' }));
    await waitFor(() => expect(args.onOpenChange).toHaveBeenCalledWith(false));
  },
};

export const SendsAPreRegisteredOAuthClient: Story = {
  parameters: {
    api: {
      [ADD_ROUTE]: { installServer: serverRow(remoteServer({ name: 'ha' })) },
      [CHECK_ROUTE]: { checkServerOAuth: serverRuntime(remoteServer({ name: 'ha' })) },
    },
  },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = within(await body.findByRole('dialog', { name: 'Add a server' }));
    await fillHomeAssistant(dialog);
    await userEvent.click(dialog.getByRole('button', { name: /OAuth client/ }));
    await userEvent.type(await dialog.findByRole('textbox', { name: 'Client ID' }), 'router');
    await userEvent.type(dialog.getByLabelText('Client secret'), 's3cret');
    await userEvent.click(dialog.getByRole('button', { name: 'Add server' }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(ADD_ROUTE, {
        input: {
          name: 'ha',
          source: { type: 'remote' },
          transport: { type: 'streamable-http', url: 'http://homeassistant.local:8123/api/mcp', headers: {} },
          env: {},
          enabled: true,
          oauthClient: { clientId: 'router', clientSecret: 's3cret' },
        },
      }),
    );
  },
};
