import { ErrorCode, HttpStatus } from '@mcp-router/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor, within } from 'storybook/test';
import { forgetSession, sessionToken } from '@/lib/session';
import { appRoutes } from '@/storybook/fixtures';
import { apiError, apiRequest, pending } from '@/storybook/mock-api';

const OPERATOR_ID = '00000000-0000-4000-8000-0000000000c1';

const meta = {
  title: 'routes/auth-link',
  parameters: {
    route: '/auth/link#token=device-token',
    api: { ...appRoutes(), SpendSignInLink: { spendSignInLink: { token: 'device-session', userId: OPERATOR_ID } } },
  },
  beforeEach: () => {
    forgetSession();
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const SignsThisDeviceIn: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('SpendSignInLink', { token: 'device-token' }));
    await expect(await canvas.findByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(sessionToken()).toBe('device-session');
  },
};

export const WhileSigningIn: Story = {
  parameters: { api: { ...appRoutes(), SpendSignInLink: pending() } },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('status', { name: 'Signing in' })).toBeVisible();
  },
};

export const SaysWhenTheLinkIsSpent: Story = {
  parameters: {
    api: {
      ...appRoutes(),
      SpendSignInLink: apiError(HttpStatus.Ok, ErrorCode.BadUserInput, 'This link has been used.'),
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: "That link didn't work" })).toBeVisible();
    await expect(canvas.getByRole('link', { name: 'Back to sign-in' })).toBeVisible();
    await expect(sessionToken()).toBeNull();
  },
};
