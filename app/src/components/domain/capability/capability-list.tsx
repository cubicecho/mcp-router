import type { ReactElement } from 'react';
import { CardLayout } from '@/components/card-layout';
import { List } from '@/components/list';
import { LoadError } from '@/components/load-state';
import type { SlotNode } from '@/lib/utils';
import { useCanManage } from '@/lib/viewer';

/** The part of a query the card reads, taken structurally. */
interface ListQuery {
  isPending: boolean;
  error: Error | null;
  refetch: () => unknown;
}

/** What `CapabilityList` is given. */
interface CapabilityListProps {
  /** Card heading. */
  title: string;
  /** Line under the heading. */
  description: string;
  /** Where calls made from the rows are recorded, added to the description for whoever may read the activity log. */
  activityNote: string;
  /** The listing's query: its first load draws the skeleton, and its error the retry banner. */
  query: ListQuery;
  /** What failed to load, for the error card, e.g. "resources". */
  what: string;
  /** What the card says when the server reports none. */
  emptySlot: SlotNode;
  /** One `CapabilityRow` per capability; an empty list renders `emptySlot`. */
  contentSlot: ReactElement[];
}

/**
 * Shared card shell for a downstream capability listing (tools, resources, prompts).
 *
 * @remarks
 * A failed background refetch shows the error banner above the last-loaded list rather than blanking it.
 */
export function CapabilityList(props: CapabilityListProps) {
  const { title, description, activityNote, query, what, emptySlot, contentSlot } = props;
  const canManage = useCanManage();

  return (
    <CardLayout
      level={2}
      title={title}
      description={canManage ? `${description} ${activityNote}` : description}
      loading={query.isPending}
      emptySlot={emptySlot}
      contentClassName="gap-2"
      contentSlot={
        query.error ? (
          [
            <LoadError key="error" error={query.error} onRetry={query.refetch} what={what} />,
            <List key="rows" contentSlot={contentSlot} />,
          ]
        ) : (
          <List contentSlot={contentSlot} />
        )
      }
    />
  );
}
