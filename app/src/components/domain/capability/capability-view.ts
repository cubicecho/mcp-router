/** The tabs of a server's or workspace's capabilities. */
export const CapabilityTab = {
  Tools: 'tools',
  Resources: 'resources',
  Prompts: 'prompts',
  Activity: 'activity',
  Connect: 'connect',
} as const;
export type CapabilityTab = (typeof CapabilityTab)[keyof typeof CapabilityTab];

/** Which outcomes the activity list shows. */
export const OutcomeFilter = { All: 'all', Ok: 'ok', Error: 'error' } as const;
export type OutcomeFilter = (typeof OutcomeFilter)[keyof typeof OutcomeFilter];

/** How the activity list is filtered; a filter left out shows everything. */
export interface ActivityFilters {
  /** The outcome shown. */
  outcome?: OutcomeFilter | undefined;
  /** The one MCP method shown. */
  method?: string | undefined;
}

/** Which capability view is open, as the detail pages keep it in the URL; a part left out is its default. */
export interface CapabilityView extends ActivityFilters {
  /** The open tab. */
  tab?: CapabilityTab | undefined;
}

/**
 * Tells whether a value is one of the capability tabs.
 *
 * @param value - Any value, such as a search param.
 * @returns true when it names a tab.
 */
export function isCapabilityTab(value: unknown): value is CapabilityTab {
  return typeof value === 'string' && Object.values<string>(CapabilityTab).includes(value);
}

/**
 * Tells whether a value is one of the outcome filters.
 *
 * @param value - Any value, such as a search param.
 * @returns true when it names an outcome filter.
 */
export function isOutcomeFilter(value: unknown): value is OutcomeFilter {
  return typeof value === 'string' && Object.values<string>(OutcomeFilter).includes(value);
}

/**
 * Reads a detail page's capability view from its search params.
 *
 * @param search - The raw search params.
 * @returns The view; a param that is missing or names nothing known is left out.
 */
export function parseCapabilityView(search: Record<string, unknown>): CapabilityView {
  return {
    tab: isCapabilityTab(search.tab) ? search.tab : undefined,
    outcome: isOutcomeFilter(search.outcome) ? search.outcome : undefined,
    method: typeof search.method === 'string' ? search.method : undefined,
  };
}
