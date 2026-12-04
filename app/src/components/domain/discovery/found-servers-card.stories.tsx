import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { LanServerState } from '@/__generated__/graphql';
import { PAGE_DEFAULTS } from '@/lib/defaults';
import { appRoutes, discoveredServer, discovery } from '@/storybook/fixtures';
import { apiRequest } from '@/storybook/mock-api';
import { FoundServersCard } from './found-servers-card.tsx';

const DISMISS_ROUTE = 'SetLanServerDismissed';
const skills = discoveredServer();
const notes = discoveredServer({
  key: 'MCP Notes on desk',
  name: 'notes',
  title: 'Notes',
  host: 'desk.local',
  url: 'http://192.168.1.30:3100/mcp',
  requiredHeaders: [],
  suggestedName: 'notes',
});

const meta = {
  component: FoundServersCard,
  args: { servers: [skills, notes] },
  parameters: {
    a11y: { test: 'error' },
    api: {
      ...appRoutes(),
      [DISMISS_ROUTE]: {
        setLanServerDismissed: discovery({ servers: [{ ...skills, state: LanServerState.Dismissed }, notes] }),
      },
    },
  },
} satisfies Meta<typeof FoundServersCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OffersEachFoundServer: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Found on your network' })).toBeVisible();
    await expect(canvas.getByText('MCP Skills on nas')).toBeVisible();
    await expect(canvas.getByText('Notes')).toBeVisible();
    // Only the one that asks for a token says so.
    await expect(canvas.getAllByText('Needs a token')).toHaveLength(1);
    await expect(canvas.getByRole('button', { name: 'Add Notes' })).toBeVisible();
    await expect(canvasElement.ownerDocument.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const SaysWhichOnesAskForCredentialsFirst: Story = {
  args: {
    servers: [
      discoveredServer({
        key: 'Wiki on attic',
        name: null,
        version: null,
        requiredHeaders: [],
        needsCredentials: true,
      }),
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Wiki on attic')).toBeVisible();
    await expect(canvas.getByText(/Asks for credentials before it says what it is/)).toBeVisible();
    await expect(canvas.getByText('Needs credentials')).toBeVisible();
    await expect(canvas.queryByText('Needs a token')).toBeNull();
  },
};

export const OpensTheAddDialog: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Add MCP Skills on nas' }));
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole('dialog', { name: 'Add MCP Skills on nas' })).toBeVisible();
  },
};

export const DismissesAFoundServer: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Dismiss MCP Skills on nas' }));
    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(DISMISS_ROUTE, {
        key: skills.key,
        dismissed: true,
        limit: PAGE_DEFAULTS.lanServersPerPage,
      }),
    );
    const body = within(canvasElement.ownerDocument.body);
    await waitFor(() =>
      expect(
        body.getByText('Dismissed MCP Skills on nas. Offer it again from Settings, on the Network tab.'),
      ).toBeVisible(),
    );
  },
};
