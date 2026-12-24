import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { PackageInstallCard } from '@/components/domain/browse/package-install-card';
import { PageLayout } from '@/components/page-layout';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

/** The `/browse` route. */
export const Route = createFileRoute('/browse')({
  component: BrowsePage,
});

/** The Browse page: install from npm or from PyPI, then go to the new server's page. */
function BrowsePage() {
  const navigate = useNavigate();
  const handleInstalled = (name: string) => {
    navigate({ to: '/servers/$name', params: { name } });
  };

  return (
    <PageLayout
      title="Browse"
      description="Install MCP servers from npm or PyPI."
      contentSlot={
        <Tabs defaultValue="npm" className="py-4 md:py-6">
          <TabsList>
            <TabsTrigger value="npm">From npm</TabsTrigger>
            <TabsTrigger value="pypi">From PyPI</TabsTrigger>
          </TabsList>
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
