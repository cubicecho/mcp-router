import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { PackageInstallCard } from '@/components/domain/browse/package-install-card';
import { RegistrySearch, type RegistrySearchView } from '@/components/domain/browse/registry-search';
import { PageLayout } from '@/components/page-layout';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

/** The `/browse` route. */
export const Route = createFileRoute('/browse')({
  validateSearch: (search: Record<string, unknown>): RegistrySearchView => ({
    registry: typeof search.registry === 'string' ? search.registry : undefined,
    q: typeof search.q === 'string' ? search.q : undefined,
  }),
  component: BrowsePage,
});

/**
 * The Browse page: install from a registry, from npm or from PyPI, then go to the new server's page.
 *
 * @returns The page.
 */
function BrowsePage() {
  const navigate = useNavigate();
  const view = Route.useSearch();
  const handleInstalled = (name: string) => {
    navigate({ to: '/servers/$name', params: { name } });
  };

  return (
    <PageLayout
      title="Browse"
      description="Install MCP servers from a registry, or straight from npm or PyPI."
      contentSlot={
        <Tabs defaultValue="registry" className="py-4 md:py-6">
          <TabsList>
            <TabsTrigger value="registry">From registry</TabsTrigger>
            <TabsTrigger value="npm">From npm</TabsTrigger>
            <TabsTrigger value="pypi">From PyPI</TabsTrigger>
          </TabsList>
          <TabsContent value="registry" className="pt-4">
            <RegistrySearch
              onInstalled={handleInstalled}
              view={view}
              onViewChange={(next) => navigate({ to: '/browse', search: next })}
            />
          </TabsContent>
          <TabsContent value="npm" className="pt-4">
            <PackageInstallCard ecosystem="npm" onInstalled={handleInstalled} />
          </TabsContent>
          <TabsContent value="pypi" className="pt-4">
            <PackageInstallCard ecosystem="pypi" onInstalled={handleInstalled} />
          </TabsContent>
        </Tabs>
      }
    />
  );
}
