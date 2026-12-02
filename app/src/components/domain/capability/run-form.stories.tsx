import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { RUN_SUBMIT, RunForm } from './run-form.tsx';

const meta = {
  component: RunForm,
  args: {
    onSubmit: fn(),
    contentSlot: (
      <>
        <Input aria-label="Path" defaultValue="notes.txt" />
        <Button type="submit" {...RUN_SUBMIT} content="Run" />
      </>
    ),
  },
  decorators: [
    (Story) => (
      <div className="max-w-md p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RunForm>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SubmitsOnTheButton: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Run' }));
    await expect(args.onSubmit).toHaveBeenCalledTimes(1);
  },
};

export const SubmitsOnEnter: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.type(within(canvasElement).getByRole('textbox', { name: 'Path' }), '{Enter}');
    await expect(args.onSubmit).toHaveBeenCalledTimes(1);
  },
};
