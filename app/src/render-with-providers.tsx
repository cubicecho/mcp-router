import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { ToastProvider } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';

/** What a jsdom test may hand the providers. */
export interface RenderWithProvidersOptions {
  /** The query client, for a test that seeds or reads its cache; left out, a fresh one that never retries. */
  queryClient?: QueryClient | undefined;
}

/**
 * Makes a query client for one test: nothing cached, and no retries, so a failure shows at once.
 *
 * @returns The client.
 */
export function testQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}

/**
 * Renders a component inside what the app's entry point and root route give it: a query client, the toaster and the
 * tooltip provider.
 *
 * @param ui - The element under test.
 * @param [options] - The query client to use.
 * @returns Testing Library's result, and the query client the element was rendered with.
 */
export function renderWithProviders(
  ui: ReactElement,
  { queryClient = testQueryClient() }: RenderWithProvidersOptions = {},
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <TooltipProvider>{children}</TooltipProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
  return { ...render(ui, { wrapper }), queryClient };
}
