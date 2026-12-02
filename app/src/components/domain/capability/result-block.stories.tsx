import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { toolCallResult } from '@/storybook/fixtures';
import { ResultBlock } from './result-block.tsx';

const meta = {
  component: ResultBlock,
  args: { result: toolCallResult() },
  decorators: [
    (Story) => (
      <div className="max-w-2xl p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ResultBlock>;
export default meta;
type Story = StoryObj<typeof meta>;

export const CaptionedResult: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('Result')).toBeVisible();
  },
};

export const CaptionedAsAnError: Story = {
  args: { isError: true },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('Returned an error')).toBeVisible();
  },
};

export const WithItsOwnCaption: Story = {
  args: { label: 'Contents' },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('Contents')).toBeVisible();
  },
};
