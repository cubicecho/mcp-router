import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { CapabilityRow } from './capability-row.tsx';

const meta = {
  component: CapabilityRow,
  args: {
    title: 'read_file',
    meta: 'text/plain',
    description: 'Reads a file from the shared folder.',
    contentSlot: <p>Everything about read_file.</p>,
  },
  decorators: [
    (Story) => (
      <div className="max-w-3xl p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CapabilityRow>;
export default meta;
type Story = StoryObj<typeof meta>;

export const StartsFolded: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: /read_file/ })).toHaveAttribute('aria-expanded', 'false');
    await expect(canvas.getByText('Reads a file from the shared folder.')).toBeVisible();
    await expect(canvas.queryByText('Everything about read_file.')).not.toBeInTheDocument();
  },
};

export const OpensOnItsHeading: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const heading = canvas.getByRole('button', { name: /read_file/ });
    await userEvent.click(heading);
    await expect(heading).toHaveAttribute('aria-expanded', 'true');
    await expect(canvas.getByText('Everything about read_file.')).toBeVisible();
  },
};
