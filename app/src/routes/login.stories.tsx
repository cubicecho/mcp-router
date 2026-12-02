import { ErrorCode, HttpStatus } from '@mcp-router/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { forgetSession, sessionToken } from '@/lib/session';
import { appRoutes, authConfig, ssoSetup } from '@/storybook/fixtures';
import { apiError, apiRequest, pending } from '@/storybook/mock-api';

const HEADING = 'Sign in to MCP Router';
const SETUP_URL = 'https://id.example.test#setup=abc&name=Heautou';
const OPERATOR_ID = '00000000-0000-4000-8000-0000000000c1';

const meta = {
  title: 'routes/login',
  parameters: { route: '/login', api: appRoutes() },
  beforeEach: () => {
    forgetSession();
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const OffersTheProvider: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: HEADING, level: 1 })).toBeVisible();
    const link = await canvas.findByRole('link', { name: 'Sign in with Heautou' });
    // A full-page navigation to the server, which hands the browser to the provider.
    await expect(link).toHaveAttribute('href', 'about:blank#sign-in');
    await expect(canvas.queryByRole('textbox', { name: 'Setup URL' })).not.toBeInTheDocument();
    await expect(canvasElement.ownerDocument.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

/** A new router whose setup needs a code. */
const NEEDS_CODE = { needsCode: true, codeIsInLog: true, endsAt: null };
const SET_UP = { setUp: { token: 'owner-session', userId: OPERATOR_ID } };

export const SetsUpANewRouter: Story = {
  parameters: { api: { ...appRoutes(), AuthConfig: authConfig({ setup: NEEDS_CODE, provider: null }), SetUp: SET_UP } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Set up MCP Router', level: 1 })).toBeVisible();
    await expect(canvas.getByText(/look for/)).toBeVisible();
    await userEvent.type(canvas.getByRole('textbox', { name: 'Your email address' }), 'ada@example.test');
    await userEvent.type(canvas.getByRole('textbox', { name: 'The same address again' }), 'ada@example.test');
    await userEvent.type(canvas.getByRole('textbox', { name: 'Setup code' }), ' 0123abcd ');
    await userEvent.click(canvas.getByRole('button', { name: 'Set up MCP Router' }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith('SetUp', { email: 'ada@example.test', code: '0123abcd' }),
    );
    await expect(await canvas.findByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(sessionToken()).toBe('owner-session');
  },
};

export const AsksForTheSameAddressTwice: Story = {
  parameters: { api: { ...appRoutes(), AuthConfig: authConfig({ setup: NEEDS_CODE, provider: null }), SetUp: SET_UP } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByRole('textbox', { name: 'Your email address' }), 'ada@example.test');
    await userEvent.type(canvas.getByRole('textbox', { name: 'The same address again' }), 'ada@example.tset');
    await expect(await canvas.findByText('The two addresses differ.')).toBeVisible();
  },
};

export const SetsUpAnOpenRouterWithNoCode: Story = {
  parameters: {
    api: {
      ...appRoutes(),
      AuthConfig: authConfig({
        setup: { needsCode: false, codeIsInLog: false, endsAt: '2026-12-01T12:15:00.000Z' },
        provider: null,
      }),
      SetUp: SET_UP,
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/Anyone who can reach it may, until/)).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'Setup code' })).not.toBeInTheDocument();
  },
};

export const SaysWhySetupWasRefused: Story = {
  parameters: {
    api: {
      ...appRoutes(),
      AuthConfig: authConfig({ setup: NEEDS_CODE, provider: null }),
      SetUp: apiError(HttpStatus.Ok, ErrorCode.Forbidden, 'That is not the setup code.'),
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByRole('textbox', { name: 'Your email address' }), 'ada@example.test');
    await userEvent.type(canvas.getByRole('textbox', { name: 'The same address again' }), 'ada@example.test');
    await userEvent.type(canvas.getByRole('textbox', { name: 'Setup code' }), 'guess');
    await userEvent.click(canvas.getByRole('button', { name: 'Set up MCP Router' }));
    const alert = within(await canvas.findByRole('alert'));
    await expect(alert.getByText('That is not the setup code.')).toBeVisible();
    await expect(sessionToken()).toBeNull();
  },
};

/** A new router: no provider, and pairing allowed. Once paired, the page reads the provider back. */
function newRouterRoutes() {
  let isPaired = false;
  return {
    ...appRoutes(),
    AuthConfig: () =>
      authConfig({
        setup: isPaired ? null : { needsCode: false, codeIsInLog: false, endsAt: null },
        provider: isPaired ? 'Heautou' : null,
        canPair: isPaired === false,
      }),
    PairSso: () => {
      isPaired = true;
      return { pairSso: ssoSetup({ canPair: true }) };
    },
  };
}

export const PairsAProviderOnANewRouter: Story = {
  parameters: { api: newRouterRoutes() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText('Or sign in through a provider first'));
    await userEvent.type(canvas.getByRole('textbox', { name: 'Setup URL' }), `  ${SETUP_URL} `);
    await userEvent.click(canvas.getByRole('button', { name: 'Connect provider' }));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('PairSso', { setupUrl: SETUP_URL, setupCode: null }));
    // The provider's button takes the form's place.
    await expect(await canvas.findByRole('link', { name: 'Sign in with Heautou' })).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'Setup URL' })).not.toBeInTheDocument();
  },
};

export const WhenThePairingIsRefused: Story = {
  parameters: {
    api: {
      ...appRoutes(),
      AuthConfig: authConfig({
        setup: { needsCode: false, codeIsInLog: false, endsAt: null },
        provider: null,
        canPair: true,
      }),
      PairSso: apiError(HttpStatus.Ok, ErrorCode.BadUserInput, 'The setup token has expired.'),
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText('Or sign in through a provider first'));
    await userEvent.type(await canvas.findByRole('textbox', { name: 'Setup URL' }), SETUP_URL);
    await userEvent.click(canvas.getByRole('button', { name: 'Connect provider' }));

    const alert = within(await canvas.findByRole('alert'));
    await expect(alert.getByText("Couldn't connect the provider")).toBeVisible();
    await expect(alert.getByText(/The setup token has expired\./)).toBeVisible();
    // What was pasted is kept, to be corrected.
    await expect(canvas.getByRole('textbox', { name: 'Setup URL' })).toHaveValue(SETUP_URL);
  },
};

export const SaysWhenThereIsNoWayToSignIn: Story = {
  parameters: { api: { ...appRoutes(), AuthConfig: authConfig({ provider: null, canPair: false }) } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('No way to sign in')).toBeVisible();
    await expect(canvas.getByText('node server/src/recover.ts')).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'Setup URL' })).not.toBeInTheDocument();
    await expect(canvas.queryByRole('link', { name: /Sign in with/ })).not.toBeInTheDocument();
  },
};

export const SaysWhenTheProviderSignInFailed: Story = {
  parameters: { route: '/login?error=access_denied' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const alert = within(await canvas.findByRole('alert'));
    await expect(alert.getByText(/Signing in with your provider didn't finish/)).toBeVisible();
    // The way back in is still offered.
    await expect(await canvas.findByRole('link', { name: 'Sign in with Heautou' })).toBeVisible();
  },
};

export const WhileLoading: Story = {
  parameters: { api: { ...appRoutes(), AuthConfig: pending() } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: HEADING })).toBeVisible();
    await expect(canvas.getByRole('status')).toBeVisible();
    await expect(canvas.queryByRole('link', { name: /Sign in with/ })).not.toBeInTheDocument();
  },
};

export const WhenLoadingFails: Story = {
  parameters: {
    api: { ...appRoutes(), AuthConfig: apiError(HttpStatus.InternalServerError, ErrorCode.Internal, 'database down') },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const alert = within(await canvas.findByRole('alert'));
    await expect(alert.getByText('Could not load how to sign in')).toBeVisible();
    await expect(alert.getByRole('button', { name: /Retry|Try again/ })).toBeVisible();
  },
};
