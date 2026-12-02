import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { viewer } from '@/storybook/fixtures';
import { apiRequest } from '@/storybook/mock-api';
import { ThisAccountCard } from './this-account-card.tsx';

const meta = {
  component: ThisAccountCard,
  parameters: {
    api: {
      Me: { me: viewer() },
      ChangeEmail: { changeEmail: { status: true } },
      CreateSignInLink: { createSignInLink: { token: 'device-token', expiresAt: '2026-12-01T12:15:00.000Z' } },
    },
  },
  decorators: [
    (Story) => (
      <div className="max-w-2xl p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ThisAccountCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const MakesALinkForAnotherDevice: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Signed in as ada@example.test.')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Make a sign-in link' }));
    await expect(await canvas.findByText(/\/auth\/link#token=device-token$/)).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Copy sign-in link' })).toBeVisible();
  },
};

export const ChangesTheAddress: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByRole('textbox', { name: 'New address' }), 'ada@lovelace.test');
    await userEvent.click(canvas.getByRole('button', { name: 'Change address' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('ChangeEmail', { newEmail: 'ada@lovelace.test' }));
  },
};
