import type { ReactElement } from 'react';
import { CardLayout } from '@/components/card-layout';
import { List } from '@/components/list';
import { LoadError } from '@/components/load-state';
import type { SlotNode } from '@/lib/utils';

/** The part of a query the card reads, taken structurally. */
interface ListQuery {
  isPending: boolean;
  error: Error | null;
  refetch: () => unknown;
}

interface CapabilityListProps {
  title: string;
  description: string;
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
 * @param props.title - Card heading.
 * @param props.description - Line under the heading.
 * @param props.query - The listing's query: its first load draws the skeleton, and its error the retry banner.
 * @param props.what - What failed to load, for the error banner, e.g. "resources".
 * @param props.emptySlot - What the card says when the server reports none.
 * @param props.contentSlot - One row per capability; an empty list renders `emptySlot`.
 * @returns The card.
 *
 * @remarks
 * A failed background refetch shows the error banner above the last-loaded list rather than blanking it.
 */
export function CapabilityList({ title, description, query, what, emptySlot, contentSlot }: CapabilityListProps) {
  return (
    <CardLayout
      level={2}
      title={title}
      description={description}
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
