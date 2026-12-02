import { DataBlock } from './data-block.tsx';

/**
 * Shared JSON result panel for a run/read/get invocation, with a Text/JSON toggle.
 *
 * @param props.result - What the invocation returned.
 * @param [props.isError] - Marks the result as an error the capability itself returned.
 * @param [props.label] - Caption; left out, it says "Result" or "Returned an error".
 * @returns The panel.
 */
export function ResultBlock({ result, isError, label }: { result: unknown; isError?: boolean; label?: string }) {
  return <DataBlock value={result} isError={isError} label={label ?? (isError ? 'Returned an error' : 'Result')} />;
}
