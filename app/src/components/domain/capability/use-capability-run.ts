import type { UseMutationResult } from '@tanstack/react-query';
import { useState } from 'react';
import { useToasts } from '@/lib/toast';

/**
 * Shared run/read/get state for a capability row.
 *
 * @typeParam TData - What the mutation resolves with.
 * @typeParam TVariables - What the mutation is called with.
 * @param mutation - The call, read or get mutation to run.
 * @returns `result`, the last result or null before one and during a run; and `run`, which never rejects.
 *
 * @remarks
 * `run` clears the result, toasts a failure, and settles when the call does, so a form awaiting it shows progress on
 * its submit.
 */
export function useCapabilityRun<TData, TVariables>(mutation: UseMutationResult<TData, Error, TVariables>) {
  const toasts = useToasts();
  const [result, setResult] = useState<TData | null>(null);
  const run = async (variables: TVariables): Promise<void> => {
    setResult(null);
    try {
      setResult(await mutation.mutateAsync(variables));
    } catch (error) {
      toasts.apiError(error);
    }
  };
  return { result, run };
}
