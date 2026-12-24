import { useState } from 'react';
import { ActivityCard } from '@/components/domain/capability/activity-card';
import { PromptsCard } from '@/components/domain/capability/prompts-card';
import { ResourcesCard } from '@/components/domain/capability/resources-card';
import { ToolsCard } from '@/components/domain/capability/tools-card';
import { ConnectCard } from '@/components/domain/endpoint/connect-card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { type CapabilityScope, SCOPE_SERVER } from '@/lib/api';
import { endpointPath, endpointUrl } from '@/lib/endpoint';
import { useCanManage } from '@/lib/viewer';
import { CapabilityTab, type CapabilityView, isCapabilityTab } from './capability-view.ts';

/** What the Connect tab says about the endpoint, per kind of scope. */
const CONNECT_DESCRIPTION: Record<CapabilityScope['kind'], (label: string) => string> = {
  server: (label) => `Point an MCP client directly at ${label} (tools keep their original names).`,
  workspace: () => `Point an MCP client at this workspace's aggregate endpoint (tools are <server>__-namespaced).`,
};

/** What the capability tabs are given. */
export interface CapabilityTabsProps {
  /** The server or workspace every tab reads from. */
  scope: CapabilityScope;
  /** The open tab and the activity filters, when the caller keeps them (in the URL); left out, the tabs keep their own. */
  view?: CapabilityView | undefined;
  /** Called with the new view, each part at its default left out. */
  onViewChange?: ((view: CapabilityView) => void) | undefined;
}

/**
 * The tools, resources, prompts, activity and connect tabs of one server or workspace, opened on Tools by default.
 *
 * @remarks
 * Activity is only there for whoever may manage servers; a view naming it opens Tools for anyone else.
 */
export function CapabilityTabs(props: CapabilityTabsProps) {
  const { scope } = props;
  const canManage = useCanManage();
  // Held here only when the caller keeps no view of its own.
  const [ownView, setOwnView] = useState<CapabilityView>({});
  const view = props.view ?? ownView;
  const onViewChange = props.onViewChange ?? setOwnView;
  const requestedTab = view.tab ?? CapabilityTab.Tools;
  const isHiddenTab = requestedTab === CapabilityTab.Activity && !canManage;
  const openTab = isHiddenTab ? CapabilityTab.Tools : requestedTab;
  const label = scope.kind === SCOPE_SERVER ? scope.name : scope.slug;
  const handleTabChange = (tab: string) => {
    if (isCapabilityTab(tab)) {
      onViewChange({ ...view, tab: tab === CapabilityTab.Tools ? undefined : tab });
    }
  };

  return (
    <Tabs value={openTab} onValueChange={handleTabChange}>
      <TabsList>
        <TabsTrigger value={CapabilityTab.Tools}>Tools</TabsTrigger>
        <TabsTrigger value={CapabilityTab.Resources}>Resources</TabsTrigger>
        <TabsTrigger value={CapabilityTab.Prompts}>Prompts</TabsTrigger>
        {canManage && <TabsTrigger value={CapabilityTab.Activity}>Activity</TabsTrigger>}
        <TabsTrigger value={CapabilityTab.Connect}>Connect</TabsTrigger>
      </TabsList>
      <TabsContent value={CapabilityTab.Tools}>
        <ToolsCard scope={scope} />
      </TabsContent>
      <TabsContent value={CapabilityTab.Resources}>
        <ResourcesCard scope={scope} />
      </TabsContent>
      <TabsContent value={CapabilityTab.Prompts}>
        <PromptsCard scope={scope} />
      </TabsContent>
      {canManage && (
        <TabsContent value={CapabilityTab.Activity}>
          <ActivityCard
            scope={scope}
            filters={{ outcome: view.outcome, method: view.method }}
            onFiltersChange={(filters) => onViewChange({ ...view, ...filters })}
          />
        </TabsContent>
      )}
      <TabsContent value={CapabilityTab.Connect}>
        <ConnectCard
          endpoint={endpointUrl(endpointPath(scope))}
          label={label}
          description={CONNECT_DESCRIPTION[scope.kind](label)}
        />
      </TabsContent>
    </Tabs>
  );
}
