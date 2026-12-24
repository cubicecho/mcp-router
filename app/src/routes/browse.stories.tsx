import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { appRoutes, serverRow, stdioServer } from '@/storybook/fixtures';
import { apiRequest } from '@/storybook/mock-api';

const meta = {
  title: 'routes/browse',
  parameters: { route: '/browse', api: appRoutes() },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const OffersNpmAndPyPi: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Browse' })).toBeVisible();
    await expect(canvas.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['From npm', 'From PyPI']);
    await expect(canvas.getByRole('tab', { name: 'From npm', selected: true })).toBeVisible();
    await expect(canvas.getByRole('heading', { name: 'Install from npm' })).toBeVisible();
    await expect(canvas.getByRole('link', { name: 'Browse', current: 'page' })).toBeVisible();
    await expect(canvasElement.ownerDocument.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const InstallsAPackageFromNpm: Story = {
  parameters: {
    api: {
      ...appRoutes(),
      InstallServer: { installServer: serverRow(stdioServer()) },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const install = await canvas.findByRole('button', { name: 'Install' });
    await expect(install).toBeDisabled();

    await userEvent.type(canvas.getByRole('textbox', { name: 'Package' }), '@modelcontextprotocol/server-filesystem');
    await userEvent.clear(canvas.getByRole('textbox', { name: 'Local name' }));
    await userEvent.type(canvas.getByRole('textbox', { name: 'Local name' }), 'filesystem');
    await userEvent.click(install);

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith('InstallServer', {
        input: {
          name: 'filesystem',
          source: { type: 'npm', package: '@modelcontextprotocol/server-filesystem' },
          env: {},
          enabled: true,
        },
      }),
    );
    // A finished install lands on the new server's page.
    await expect(await canvas.findByRole('heading', { name: 'Filesystem' })).toBeVisible();
    await expect(canvas.getByRole('link', { name: 'Servers', current: 'page' })).toBeVisible();
  },
};

export const InstallsAPackageFromPyPi: Story = {
  parameters: {
    api: {
      ...appRoutes(),
      InstallServer: { installServer: serverRow(stdioServer()) },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('tab', { name: 'From PyPI' }));
    await userEvent.type(await canvas.findByRole('textbox', { name: 'Package' }), 'mcp-server-fetch');
    await userEvent.click(canvas.getByRole('button', { name: 'Install' }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith('InstallServer', {
        input: {
          name: 'mcp-server-fetch',
          source: { type: 'pypi', package: 'mcp-server-fetch' },
          env: {},
          enabled: true,
        },
      }),
    );
    await expect(await canvas.findByRole('heading', { name: 'Filesystem' })).toBeVisible();
  },
};
