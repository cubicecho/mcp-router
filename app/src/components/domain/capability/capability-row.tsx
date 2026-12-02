import { type ReactNode, useState } from 'react';
import { CollapsibleRow } from '@/components/collapsible-row';
import type { SlotNode } from '@/lib/utils';

/** What `CapabilityRow` is given. */
interface CapabilityRowProps {
  /** The capability's name, drawn in monospace. */
  title: string;
  /** Short facts beside the name, e.g. a resource's MIME type. */
  meta?: ReactNode;
  /** The capability's own description, under the name. */
  description?: ReactNode;
  /** Revealed when expanded: inputs, a `RunForm`, and a `ResultBlock`. */
  contentSlot: SlotNode;
}

/** Shared collapsible row for one capability (tool, resource, prompt), collapsed at first. */
export function CapabilityRow({ title, meta, description, contentSlot }: CapabilityRowProps) {
  const [open, setOpen] = useState(false);
  return (
    <CollapsibleRow
      open={open}
      onOpenChange={setOpen}
      title={<span className="font-mono">{title}</span>}
      meta={meta}
      description={description}
      contentSlot={contentSlot}
      contentClassName="gap-3"
    />
  );
}
