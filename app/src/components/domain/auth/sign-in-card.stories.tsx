import { ErrorCode, HttpStatus } from '@mcp-router/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { SsoSource } from '@/__generated__/graphql';
import { ssoProvider, ssoSetup } from '@/storybook/fixtures';
import { apiError, apiRequest, pending } from '@/storybook/mock-api';
import { SignInCard } from './sign-in-card.tsx';

const REDIRECT_URI = ssoSetup().envRedirectUri;
const NOT_PAIRED = ssoSetup({ providers: [] });

const meta = {
  component: SignInCard,
  parameters: { api: { SsoSetup: { ssoSetup: ssoSetup() } } },
  decorators: [
    (Story) => (
      <div className="max-w-2xl p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SignInCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WithAPairedProvider: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Sign-in', level: 2 })).toBeVisible();
    await expect(await canvas.findByText('Heautou')).toBeVisible();
    await expect(canvas.getByText('Paired from a setup URL, at https://id.example.test')).toBeVisible();
    await expect(canvas.getByText(REDIRECT_URI)).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Copy redirect URI' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Disconnect Heautou' })).toBeVisible();
    // Another may be connected beside it.
    await expect(canvas.getByRole('textbox', { name: 'Setup URL' })).toBeVisible();
  },
};

export const DisconnectsOnlyAfterConfirming: Story = {
  parameters: {
    api: {
      SsoSetup: { ssoSetup: ssoSetup() },
      UnpairSso: { unpairSso: NOT_PAIRED },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByRole('button', { name: 'Disconnect Heautou' }));
    const dialog = within(await body.findByRole('alertdialog', { name: 'Disconnect Heautou?' }));
    await expect(apiRequest).not.toHaveBeenCalledWith('UnpairSso', expect.anything());

    await userEvent.click(dialog.getByRole('button', { name: 'Disconnect provider' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('UnpairSso', { providerId: 'heautou' }));
    await waitFor(() => expect(body.getByText('Disconnected Heautou')).toBeVisible());
  },
};

export const FromTheEnvironment: Story = {
  parameters: {
    api: {
      SsoSetup: {
        ssoSetup: ssoSetup({ providers: [ssoProvider({ source: SsoSource.Env, issuer: null })], canPair: false }),
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/in the server's environment\. Change it there\./)).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /^Disconnect/ })).not.toBeInTheDocument();
    await expect(canvas.queryByRole('textbox', { name: 'Setup URL' })).not.toBeInTheDocument();
    await expect(canvas.getByText(REDIRECT_URI)).toBeVisible();
  },
};

export const StopsOfferingPairingAtTheLimit: Story = {
  parameters: { api: { SsoSetup: { ssoSetup: ssoSetup({ maxProviders: 1 }) } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Heautou')).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'Setup URL' })).not.toBeInTheDocument();
  },
};

export const OffersPairingWithNoProvider: Story = {
  parameters: { api: { SsoSetup: { ssoSetup: NOT_PAIRED } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('None')).toBeVisible();
    await expect(canvas.getByRole('textbox', { name: 'Setup URL' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /^Disconnect/ })).not.toBeInTheDocument();
  },
};

export const WhileLoading: Story = {
  parameters: { api: { SsoSetup: pending() } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Sign-in' })).toBeVisible();
    await expect(canvas.queryByText('Redirect URI')).not.toBeInTheDocument();
  },
};

export const WhenLoadingFails: Story = {
  parameters: {
    api: { SsoSetup: apiError(HttpStatus.InternalServerError, ErrorCode.Internal, 'database down') },
  },
  play: async ({ canvasElement }) => {
    const alert = within(await within(canvasElement).findByRole('alert'));
    await expect(alert.getByText('Could not load how sign-in is set up')).toBeVisible();
  },
};
