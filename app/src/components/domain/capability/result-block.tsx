import { DataBlock } from './data-block.tsx';

/** What `ResultBlock` is given. */
export interface ResultBlockProps {
  /** What the invocation returned. */
  result: unknown;
  /** Marks the result as an error the capability itself returned. */
  isError?: boolean;
  /** Caption; left out, it says "Result" or "Returned an error". */
  label?: string;
}

/** Shared JSON result panel for a run/read/get invocation, with a Text/JSON toggle. */
export function ResultBlock({ result, isError, label }: ResultBlockProps) {
  return <DataBlock value={result} isError={isError} label={label ?? (isError ? 'Returned an error' : 'Result')} />;
}
