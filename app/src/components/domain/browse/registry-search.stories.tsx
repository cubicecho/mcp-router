import { DEFAULT_REGISTRY, ErrorCode, HttpStatus } from '@mcp-router/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, within } from 'storybook/test';
import { appRoutes, emptyRegistryPage } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { RegistrySearch } from './registry-search.tsx';

const SEARCH_ROUTE = 'RegistryServers';

const meta = {
  component: RegistrySearch,
  args: { onInstalled: fn() },
  parameters: { api: appRoutes() },
  decorators: [
    (Story) => (
      <div className="p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RegistrySearch>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ListsTheDefaultRegistrysServers: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Weather')).toBeVisible();
    // Until one is picked, the search goes to the default registry.
    await expect(apiRequest).toHaveBeenCalledWith(
      SEARCH_ROUTE,
      expect.objectContaining({ registry: DEFAULT_REGISTRY.name }),
    );
    await expect(canvas.getByRole('button', { name: 'Search' })).toBeEnabled();
  },
};

export const WithNoMatchingServers: Story = {
  parameters: { api: { ...appRoutes(), [SEARCH_ROUTE]: { registryServers: emptyRegistryPage() } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('No servers found')).toBeVisible();
    await expect(canvas.getByText('Try another search term or registry.')).toBeVisible();
  },
};

export const WhenTheRegistryListFails: Story = {
  parameters: {
    api: {
      ...appRoutes(),
      Registries: apiError(HttpStatus.InternalServerError, ErrorCode.Internal, 'the database is unreachable'),
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const alert = within(await canvas.findByRole('alert'));
    await expect(alert.getByText('Could not load registries')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Search' })).toBeDisabled();
  },
};
