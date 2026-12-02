import { Play } from '@/components/ui/icons';
import type { SlotNode } from '@/lib/utils';

/** What every run/read/get form's submit button looks like; the label is the row's own. */
export const RUN_SUBMIT = { size: 'sm', variant: 'outline', className: 'self-start', iconSlot: <Play /> } as const;

/** What `RunForm` is given. */
export interface RunFormProps {
  /** Called on submit, after the browser's own submit is prevented. */
  onSubmit: () => void;
  /** The fields and the submit button. */
  contentSlot: SlotNode;
}

/** The `<form>` of a capability row: its fields in a column, submitted by Enter or the button. */
export function RunForm({ onSubmit, contentSlot }: RunFormProps) {
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {contentSlot}
    </form>
  );
}
