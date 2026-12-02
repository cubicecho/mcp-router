import { DEFAULT_REGISTRY } from '@mcp-router/shared';
import { useState } from 'react';
import { Combobox } from '@/components/combobox';
import { RegistryServerCard } from '@/components/domain/browse/registry-server-card';
import { EmptyState } from '@/components/empty-state';
import { GridLayout } from '@/components/grid-layout';
import { LoadError, LoadState } from '@/components/load-state';
import { Button } from '@/components/ui/button';
import { Search } from '@/components/ui/icons';
import { LoadMoreButton } from '@/components/ui/load-more-button';
import { SearchInput } from '@/components/ui/search-input';
import { useRegistries, useRegistrySearch } from '@/lib/queries';

/** Which registry is searched, and for what, as the Browse page keeps it in the URL. */
export interface RegistrySearchView {
  /** The registry picked; left out, the default registry, else the first. */
  registry?: string | undefined;
  /** The submitted search; left out, everything. */
  q?: string | undefined;
}

/** What the registry search is given. */
export interface RegistrySearchProps {
  /** Called with the local name of a server installed from a result. */
  onInstalled: (name: string) => void;
  /** The registry and search, when the caller keeps them (in the URL); left out, the panel keeps its own. */
  view?: RegistrySearchView | undefined;
  /** Called with the new view when a registry is picked or a search submitted. */
  onViewChange?: ((view: RegistrySearchView) => void) | undefined;
}

/**
 * Registry picker, search box and paged result cards.
 *
 * @param props.onInstalled - Called with the local name of a server installed from a result.
 * @param [props.view] - The registry and search, when the caller keeps them; left out, the panel keeps its own.
 * @param [props.onViewChange] - Called with the new view.
 * @returns The search panel.
 *
 * @remarks
 * A search runs on submit rather than per keystroke. Until one is picked, the registry is "official", else the first
 * configured.
 */
export function RegistrySearch(props: RegistrySearchProps) {
  const { onInstalled } = props;
  const registriesQuery = useRegistries();
  const { data: registries, isPending: registriesPending, error: registriesError } = registriesQuery;
  // Held here only when the caller keeps no view of its own.
  const [ownView, setOwnView] = useState<RegistrySearchView>({});
  const view = props.view ?? ownView;
  const onViewChange = props.onViewChange ?? setOwnView;
  const selectedRegistry = view.registry;
  // Only committed on submit (Enter or the Search button) to avoid a registry hit on every keystroke.
  const search = view.q ?? '';
  const [searchInput, setSearchInput] = useState(search);

  const registry =
    selectedRegistry ?? registries?.find((r) => r.name === DEFAULT_REGISTRY.name)?.name ?? registries?.[0]?.name ?? '';

  const results = useRegistrySearch(registry, search);
  const servers = results.data?.pages.flatMap((page) => page.servers) ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        <Combobox
          className="w-48"
          aria-label="Registry"
          options={(registries ?? []).map((r) => ({ value: r.name, label: r.name }))}
          value={registry}
          onValueChange={(registry) => onViewChange({ ...view, registry })}
          disabled={registriesPending}
          placeholder={registriesPending ? 'Loading…' : 'Registry'}
        />
        <form
          className="flex min-w-64 flex-1 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onViewChange({ ...view, q: searchInput.trim() || undefined });
          }}
        >
          <SearchInput
            value={searchInput}
            label="Search servers"
            placeholder="Search servers…"
            wrapperClassName="flex-1"
            onChangeText={setSearchInput}
          />
          <Button type="submit" disabled={!registry} content="Search" />
        </form>
      </div>

      {registriesError && (
        <LoadError error={registriesError} onRetry={() => registriesQuery.refetch()} what="registries" />
      )}

      {registry && (
        <LoadState
          query={results}
          what="search results"
          count={servers.length}
          rows={3}
          emptySlot={
            <EmptyState
              iconSlot={<Search />}
              title="No servers found"
              description="Try another search term or registry."
            />
          }
        />
      )}

      {servers.length > 0 && (
        <>
          <GridLayout
            contentSlot={servers.map((entry) => (
              <RegistryServerCard
                key={entry.server.name}
                registry={registry}
                server={entry.server}
                onInstalled={onInstalled}
              />
            ))}
          />
          <LoadMoreButton
            hasMore={results.hasNextPage}
            onLoadMore={results.fetchNextPage}
            loading={results.isFetchingNextPage}
          />
        </>
      )}
    </div>
  );
}
