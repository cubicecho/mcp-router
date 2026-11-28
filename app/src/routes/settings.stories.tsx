import { ErrorCode, HttpStatus, MS_PER_MINUTE } from '@mcp-router/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { LanServerState } from '@/__generated__/graphql';
import { PAGE_DEFAULTS } from '@/lib/defaults';
import {
  appRoutes,
  discoveredServer,
  discovery,
  lanServersAnswer,
  reloadResult,
  settingsResult,
} from '@/storybook/fixtures';
import { apiError, apiRequest, pending } from '@/storybook/mock-api';

const TIMEOUT_LABEL = 'Idle timeout in minutes';
const NEW_TIMEOUT_MINUTES = 10;
const NEW_TIMEOUT_MS = NEW_TIMEOUT_MINUTES * MS_PER_MINUTE;

/**
 * Opens one of the page's tabs.
 *
 * @param canvasElement - The story's root.
 * @param name - The tab's name.
 */
async function openTab(canvasElement: HTMLElement, name: string) {
  await userEvent.click(await within(canvasElement).findByRole('tab', { name }));
}

const meta = {
  title: 'routes/settings',
  parameters: { route: '/settings', api: appRoutes() },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const ShowsHowTheOperatorSignsIn: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openTab(canvasElement, 'Sign-in');
    await expect(await canvas.findByRole('heading', { name: 'Sign-in', level: 2 })).toBeVisible();
    await expect(await canvas.findByText('Heautou')).toBeVisible();
    await expect(canvasElement.ownerDocument.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const ShowsTheApiKeys: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openTab(canvasElement, 'API keys');
    await expect(await canvas.findByRole('heading', { name: 'API keys', level: 2 })).toBeVisible();
    await expect(await canvas.findByText('Claude Code')).toBeVisible();
    await expect(canvasElement.ownerDocument.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const ShowsTheRouterStatus: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Settings' })).toBeVisible();
    await expect(await canvas.findByText('2.7.1')).toBeVisible();
    await expect(canvas.getByText('1/2 running')).toBeVisible();
    await expect(canvas.getByText('API key required')).toBeVisible();
    await expect(canvas.getByRole('textbox', { name: TIMEOUT_LABEL })).toHaveValue('5');
    // Nothing to save until the timeout changes.
    await expect(canvas.getByRole('button', { name: 'Save' })).toBeDisabled();
    await expect(canvas.getByRole('link', { name: 'Settings', current: 'page' })).toBeVisible();
    // Opens on General; the other settings wait behind their tabs.
    await expect(canvas.getByRole('tab', { name: 'General', selected: true })).toBeVisible();
    await expect(canvas.queryByRole('heading', { name: 'Network discovery' })).not.toBeInTheDocument();
    await expect(canvasElement.ownerDocument.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const SaysMcpClientsNeedAKey: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('API key required')).toBeVisible();
    await expect(canvas.getByText(/Your sign-in does not open it\./)).toBeVisible();
  },
};

export const WhileLoading: Story = {
  parameters: { api: { ...appRoutes(), RouterStatus: pending() } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Router' })).toBeVisible();
    await expect(canvas.queryByText('Version')).not.toBeInTheDocument();
    await expect(canvas.queryByRole('textbox', { name: TIMEOUT_LABEL })).not.toBeInTheDocument();
    // The part that needs no status is there already.
    await openTab(canvasElement, 'Configuration');
    await expect(canvas.getByRole('button', { name: 'Reload config' })).toBeVisible();
  },
};

export const WhenTheStatusFails: Story = {
  parameters: {
    api: {
      ...appRoutes(),
      RouterStatus: apiError(HttpStatus.InternalServerError, ErrorCode.Internal, 'the database is unreachable'),
    },
  },
  play: async ({ canvasElement }) => {
    const alert = within(await within(canvasElement).findByRole('alert'));
    await expect(alert.getByText('Could not load status')).toBeVisible();
    await expect(alert.getByText('the database is unreachable')).toBeVisible();
    await expect(alert.getByRole('button', { name: 'Try again' })).toBeVisible();
  },
};

export const SavesTheIdleTimeout: Story = {
  parameters: {
    api: { ...appRoutes(), UpdateSetting: { updateSetting: settingsResult({ idleTimeoutMs: NEW_TIMEOUT_MS }) } },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = await canvas.findByRole('textbox', { name: TIMEOUT_LABEL });
    await userEvent.clear(input);
    await userEvent.type(input, String(NEW_TIMEOUT_MINUTES));
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith('UpdateSetting', { set: { idleTimeoutMs: NEW_TIMEOUT_MS } }),
    );
    await waitFor(() =>
      expect(
        within(canvasElement.ownerDocument.body).getByText('Idle timeout saved. Applies from each server’s next use.'),
      ).toBeVisible(),
    );
  },
};

export const RefusesATimeoutThatIsNotPositive: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = await canvas.findByRole('textbox', { name: TIMEOUT_LABEL });
    await userEvent.clear(input);
    await userEvent.type(input, '0');

    await expect(input).toBeInvalid();
    await expect(canvas.getByRole('button', { name: 'Save' })).toBeDisabled();
    await expect(apiRequest).not.toHaveBeenCalledWith('UpdateSetting', expect.anything());
  },
};

export const WhenSavingFails: Story = {
  parameters: {
    api: {
      ...appRoutes(),
      UpdateSetting: apiError(HttpStatus.InternalServerError, ErrorCode.Internal, 'the settings row is locked'),
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = await canvas.findByRole('textbox', { name: TIMEOUT_LABEL });
    await userEvent.clear(input);
    await userEvent.type(input, String(NEW_TIMEOUT_MINUTES));
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(within(canvasElement.ownerDocument.body).getByText('the settings row is locked')).toBeVisible(),
    );
    // What was typed is kept, to be tried again.
    await expect(input).toHaveValue(String(NEW_TIMEOUT_MINUTES));
  },
};

export const ReloadsTheConfig: Story = {
  parameters: { api: { ...appRoutes(), ReloadConfig: { reloadConfig: reloadResult() } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openTab(canvasElement, 'Configuration');
    await userEvent.click(await canvas.findByRole('button', { name: 'Reload config' }));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('ReloadConfig', {}));
    await waitFor(() =>
      expect(
        within(canvasElement.ownerDocument.body).getByText('Configuration reloaded. Running servers were reconciled.'),
      ).toBeVisible(),
    );
  },
};

export const SavesThePublicUrl: Story = {
  parameters: {
    api: {
      ...appRoutes(),
      UpdateSetting: { updateSetting: settingsResult({ publicUrl: 'https://router.example.com' }) },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = await canvas.findByRole('textbox', { name: 'Public URL' });
    await userEvent.type(input, 'https://router.example.com/');
    await userEvent.click(canvas.getByRole('button', { name: 'Save public URL' }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith('UpdateSetting', { set: { publicUrl: 'https://router.example.com' } }),
    );
    await waitFor(() => expect(within(canvasElement.ownerDocument.body).getByText('Public URL saved')).toBeVisible());
  },
};

export const RefusesAPublicUrlThatIsNotAUrl: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = await canvas.findByRole('textbox', { name: 'Public URL' });
    await userEvent.type(input, 'router.local');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(canvas.getByRole('button', { name: 'Save public URL' })).toBeDisabled();
  },
};

export const TurnsOnTheNetworkAnnouncement: Story = {
  parameters: { api: { ...appRoutes(), UpdateSetting: { updateSetting: settingsResult({ lanAdvertise: true }) } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openTab(canvasElement, 'Network');
    const announce = await canvas.findByRole('switch', { name: 'Announce this router' });
    await expect(announce).not.toBeChecked();
    await expect(canvas.getByRole('switch', { name: 'Look for servers on the network' })).toBeChecked();
    await expect(canvas.getByText(/MCP Router on nas/)).toBeVisible();
    await userEvent.click(announce);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('UpdateSetting', { set: { lanAdvertise: true } }));
    const body = within(canvasElement.ownerDocument.body);
    await waitFor(() => expect(body.getByText('Announcing the router')).toBeVisible());
  },
};

export const OffersADismissedServerAgain: Story = {
  parameters: {
    api: {
      ...appRoutes(),
      LanServers: lanServersAnswer({ servers: [discoveredServer({ state: LanServerState.Dismissed })] }),
      SetLanServerDismissed: { setLanServerDismissed: discovery() },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openTab(canvasElement, 'Network');
    await expect(await canvas.findByRole('heading', { name: 'Dismissed servers' })).toBeVisible();
    await userEvent.click(await canvas.findByRole('button', { name: 'Offer again: MCP Skills on nas' }));
    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith('SetLanServerDismissed', {
        key: discoveredServer().key,
        dismissed: false,
        limit: PAGE_DEFAULTS.lanServers,
      }),
    );
    await waitFor(() => expect(canvas.queryByRole('button', { name: 'Offer again: MCP Skills on nas' })).toBeNull());
  },
};

export const SaysWhenNoServerIsDismissed: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await openTab(canvasElement, 'Network');
    await expect(await canvas.findByText('No dismissed servers.')).toBeVisible();
    await expect(canvasElement.ownerDocument.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};
