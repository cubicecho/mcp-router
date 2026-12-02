import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { ServerRuntimeState } from '@/__generated__/graphql';
import { ServerStateBadge } from './state-badge.tsx';

const meta = {
  component: ServerStateBadge,
  decorators: [
    (Story) => (
      <div className="p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ServerStateBadge>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Running: Story = {
  args: { state: ServerRuntimeState.Running },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('running')).toBeVisible();
  },
};

export const Starting: Story = {
  args: { state: ServerRuntimeState.Starting },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('starting')).toBeVisible();
    await expect(canvas.getByRole('status', { name: 'Starting' })).toBeVisible();
  },
};

export const FailedShowsWhyOnPress: Story = {
  args: { state: ServerRuntimeState.Error, lastError: 'spawn node ENOENT' },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'error, show the last error' }));
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole('dialog', { name: 'Last error' })).toHaveTextContent('spawn node ENOENT');
  },
};

export const NeedsSignIn: Story = {
  args: { state: ServerRuntimeState.NeedsAuth },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('needs sign-in')).toBeVisible();
  },
};
