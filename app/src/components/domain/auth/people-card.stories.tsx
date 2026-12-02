import { ErrorCode, HttpStatus } from '@mcp-router/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { UsersRoleEnum } from '@/__generated__/graphql';
import { viewer } from '@/storybook/fixtures';
import { apiError, apiRequest, pending } from '@/storybook/mock-api';
import { PeopleCard } from './people-card.tsx';

const GRACE = viewer({
  id: '00000000-0000-4000-8000-0000000000c2',
  name: 'Grace Hopper',
  email: 'grace@example.test',
  role: UsersRoleEnum.User,
});

const meta = {
  component: PeopleCard,
  parameters: {
    api: {
      People: { people: [viewer(), GRACE] },
      SetUserRole: { setUserRole: { id: GRACE.id, role: UsersRoleEnum.Admin } },
    },
  },
  decorators: [
    (Story) => (
      <div className="max-w-2xl p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PeopleCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ListsPeopleAndTheirRoles: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('switch', { name: 'Admin: Ada Lovelace' })).toBeChecked();
    await expect(canvas.getByRole('switch', { name: 'Admin: Grace Hopper' })).not.toBeChecked();
  },
};

export const MakesSomeoneAnAdmin: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByRole('switch', { name: 'Admin: Grace Hopper' }));
    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith('SetUserRole', { userId: GRACE.id, role: UsersRoleEnum.Admin }),
    );
    await waitFor(() => expect(body.getByText('Grace Hopper is an admin now')).toBeVisible());
  },
};

export const SaysWhyTheLastAdminStays: Story = {
  parameters: {
    api: {
      People: { people: [viewer()] },
      SetUserRole: apiError(HttpStatus.Ok, ErrorCode.Conflict, 'Someone has to be the admin.'),
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByRole('switch', { name: 'Admin: Ada Lovelace' }));
    await waitFor(() => expect(body.getByText(/Someone has to be the admin/)).toBeVisible());
  },
};

export const WhileLoading: Story = {
  parameters: { api: { People: pending() } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'People' })).toBeVisible();
    await expect(canvas.queryByRole('switch')).not.toBeInTheDocument();
  },
};

export const WhenLoadingFails: Story = {
  parameters: { api: { People: apiError(HttpStatus.InternalServerError, ErrorCode.Internal, 'database down') } },
  play: async ({ canvasElement }) => {
    const alert = within(await within(canvasElement).findByRole('alert'));
    await expect(alert.getByText('Could not load people')).toBeVisible();
  },
};
