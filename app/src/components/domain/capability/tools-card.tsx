import { TextareaField, useAppForm } from '@/components/app-form';
import { EmptyState } from '@/components/empty-state';
import { type CapabilityScope, type McpTool, SCOPE_WORKSPACE } from '@/lib/api';
import { argsTemplate } from '@/lib/args-template';
import { DISPLAY_DEFAULTS } from '@/lib/defaults';
import { useCallTool, useCapabilityTools } from '@/lib/queries';
import { CapabilityList } from './capability-list.tsx';
import { CapabilityRow } from './capability-row.tsx';
import { ResultBlock } from './result-block.tsx';
import { RUN_SUBMIT, RunForm } from './run-form.tsx';
import { useCapabilityRun } from './use-capability-run.ts';

type ToolArguments = Record<string, unknown>;

/**
 * Tells whether parsed JSON is an object, and not an array or null.
 *
 * @param value - The parsed value.
 * @returns true when it can be a tool's arguments.
 */
function isToolArguments(value: unknown): value is ToolArguments {
  return value !== null && typeof value === 'object' && Array.isArray(value) === false;
}

/**
 * Parses typed text as a tool's arguments object.
 *
 * @param text - JSON text; blank counts as `{}`.
 * @returns `args` when the text is a JSON object, else `error` saying why it is not one.
 */
function parseArguments(text: string): { args: ToolArguments } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim() || '{}');
  } catch (error) {
    return { error: `Not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (isToolArguments(parsed)) {
    return { args: parsed };
  }
  return { error: 'Arguments must be a JSON object' };
}

/** What `ToolArgsForm` is given. */
interface ToolArgsFormProps {
  /** The tool; its input schema seeds the editor. */
  tool: McpTool;
  /** Called with the parsed arguments; never called when the text is not a JSON object. */
  onRun: (args: ToolArguments) => Promise<void>;
}

/** JSON arguments editor and Run button for one tool. */
function ToolArgsForm({ tool, onRun }: ToolArgsFormProps) {
  const form = useAppForm({
    defaultValues: { argsText: argsTemplate(tool.inputSchema) },
    onSubmit: async ({ value }) => {
      const parsed = parseArguments(value.argsText);
      if ('args' in parsed) {
        await onRun(parsed.args);
      }
    },
  });

  return (
    <RunForm
      onSubmit={form.handleSubmit}
      contentSlot={
        <>
          <form.Subscribe selector={(state) => state.values.argsText.split('\n').length}>
            {(lines) => (
              <TextareaField
                form={form}
                name="argsText"
                label="Arguments"
                description="A JSON object."
                rows={Math.min(DISPLAY_DEFAULTS.argsMaxRows, Math.max(DISPLAY_DEFAULTS.argsMinRows, lines))}
                className="[&_textarea]:font-mono [&_textarea]:text-xs"
                validators={{
                  onSubmit: ({ value }) => {
                    const parsed = parseArguments(value);
                    return 'error' in parsed ? parsed.error : undefined;
                  },
                }}
              />
            )}
          </form.Subscribe>
          <form.AppForm>
            <form.SubmitButton {...RUN_SUBMIT} createLabel="Run" loadingLabel="Running…" />
          </form.AppForm>
        </>
      }
    />
  );
}

/** What `ToolRow` is given. */
interface ToolRowProps {
  /** The server or workspace the tool is called through. */
  scope: CapabilityScope;
  /** The tool to show and call. */
  tool: McpTool;
}

/** Collapsible row for one tool, with its arguments form and the last call's result. */
function ToolRow({ scope, tool }: ToolRowProps) {
  const call = useCallTool(scope);
  const { result, run } = useCapabilityRun(call);

  return (
    <CapabilityRow
      title={tool.name}
      description={tool.description}
      contentSlot={
        <>
          {/* Keyed by the schema: a refetch that changes it remounts only the form, which
              re-seeds the arguments while the last result stays visible. */}
          <ToolArgsForm
            key={JSON.stringify(tool.inputSchema)}
            tool={tool}
            onRun={(args) => run({ name: tool.name, arguments: args })}
          />
          {result && (
            <ResultBlock
              result={result}
              isError={result.isError}
              label={result.isError ? 'Tool returned an error' : 'Result'}
            />
          )}
        </>
      }
    />
  );
}

/** What `ToolsCard` is given. */
export interface ToolsCardProps {
  /** The server or workspace whose tools are listed. */
  scope: CapabilityScope;
}

/** Card listing the tools of a server or workspace. */
export function ToolsCard({ scope }: ToolsCardProps) {
  const query = useCapabilityTools(scope);
  const { data } = query;
  const tools = data?.tools ?? [];
  const description =
    scope.kind === SCOPE_WORKSPACE
      ? 'Tools exposed by the workspace aggregate, `<server>__`-namespaced, with per-workspace overrides applied. Expand one to run it with JSON arguments — runs show up in the Activity tab.'
      : 'Tools reported by the downstream server. Expand one to run it with JSON arguments — runs show up in the Activity tab.';

  return (
    <CapabilityList
      title="Tools"
      description={description}
      query={query}
      what="tools"
      emptySlot={<EmptyState compact title="No tools reported." />}
      contentSlot={tools.map((tool) => <ToolRow key={tool.name} scope={scope} tool={tool} />)}
    />
  );
}
