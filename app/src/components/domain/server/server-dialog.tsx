import {
  CALLER_FORWARDING_DEFAULTS,
  ISOLATION_HANDLE,
  ISOLATION_SHARED,
  type ServerTransport,
  SourceType,
  serverNameSchema,
  TRANSPORT_STDIO,
  TRANSPORT_STREAMABLE_HTTP,
} from '@mcp-router/shared';
import { useStore } from '@tanstack/react-form';
import { useState } from 'react';
import { type OAuthClientInput, ServerRuntimeState } from '@/__generated__/graphql';
import { InputField, SwitchField, TextareaField, useAppForm } from '@/components/app-form';
import { Collapsible } from '@/components/collapsible';
import { DialogLayout } from '@/components/dialog-layout';
import { KeyValueField } from '@/components/domain/key-value/key-value-field';
import { OAuthSignInButton } from '@/components/domain/server/oauth-sign-in-button';
import { FormField } from '@/components/form-field';
import { PasswordField } from '@/components/password-field';
import { Button } from '@/components/ui/button';
import { Code } from '@/components/ui/code';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import type { InstalledServer, InstallInput } from '@/lib/api';
import { argsFromLines } from '@/lib/arg-lines';
import { formatCount } from '@/lib/format';
import { forwardHeadersError, forwardHeadersFromLines } from '@/lib/forward-headers';
import { importPastedServer } from '@/lib/json-config';
import { type KeyValueRow, recordToRows, rowsToRecord } from '@/lib/key-value';
import { useCheckServerOAuth, useInstallServer, useUpdateServer } from '@/lib/queries';
import { serverNameError } from '@/lib/server-name';
import { useToasts } from '@/lib/toast';

const FORM_ID = 'add-server-form';

/** The tab for a server the router runs as a child process. */
const MODE_STDIO = 'stdio' as const;
/** The tab for a streamable-HTTP server the router proxies. */
const MODE_HTTP = 'http' as const;
/** Which tab of the dialog is filled in. */
type Mode = typeof MODE_STDIO | typeof MODE_HTTP;

/** Which tab a stored transport opens on. */
const MODE_BY_TRANSPORT = {
  [TRANSPORT_STDIO]: MODE_STDIO,
  [TRANSPORT_STREAMABLE_HTTP]: MODE_HTTP,
} as const satisfies Record<ServerTransport['type'], Mode>;

/** What the dialog's form holds; each tab reads its own fields and ignores the other's. */
interface ServerFormValues {
  /** The tab the transport is taken from. */
  mode: Mode;
  /** The local name, the server's route segment. */
  name: string;
  /** The stdio command. */
  command: string;
  /** The stdio arguments, one per line. */
  argsText: string;
  /** The stdio working directory; blank for none. */
  cwd: string;
  /** The stdio child's environment. */
  envRows: KeyValueRow[];
  /** The HTTP server's URL. */
  url: string;
  /** The headers sent to the HTTP server. */
  headerRows: KeyValueRow[];
  /** The HTTP server's OAuth client id; blank for none. */
  oauthClientId: string;
  /** The HTTP server's OAuth client secret; blank keeps a stored one. */
  oauthClientSecret: string;
  /** Whether each caller opens sessions of its own (`isolation: 'handle'`) instead of sharing the server. */
  isolatedSessions: boolean;
  /** Whether the server is told who makes each request. */
  forwardCaller: boolean;
  /** The client request headers sent with the caller, one per line. */
  forwardHeadersText: string;
}

/** What differs between the two tabs when the form is read. */
interface ModeRules {
  /** Builds the transport from this tab's fields. */
  transport: (values: ServerFormValues) => ServerTransport;
  /** Builds the child's env; undefined where the transport has none, so an edit leaves the stored env alone. */
  env: (values: ServerFormValues) => Record<string, string> | undefined;
  /** Whether this tab's required fields are filled in. */
  isComplete: (values: ServerFormValues) => boolean;
  /** Whether the tab has OAuth client fields, and a new server is asked whether it wants a login. */
  hasLogin: boolean;
}

/** How each tab turns the form into a server. */
const RULES_BY_MODE = {
  [MODE_STDIO]: {
    transport: (values) => ({
      type: TRANSPORT_STDIO,
      command: values.command.trim(),
      args: argsFromLines(values.argsText),
      cwd: values.cwd.trim() || undefined,
    }),
    env: (values) => rowsToRecord(values.envRows),
    isComplete: (values) => values.command.trim().length > 0,
    hasLogin: false,
  },
  [MODE_HTTP]: {
    transport: (values) => ({
      type: TRANSPORT_STREAMABLE_HTTP,
      url: values.url.trim(),
      headers: rowsToRecord(values.headerRows),
    }),
    // A streamable-http server has no child env.
    env: () => undefined,
    isComplete: (values) => {
      const hasUrl = values.url.trim().length > 0;
      return hasUrl && urlError(values.url) === undefined;
    },
    hasLogin: true,
  },
} satisfies Record<Mode, ModeRules>;

/**
 * Tells whether a tab's value is one of the dialog's modes.
 *
 * @param value - The value the tabs report.
 * @returns true when it names a mode.
 */
function isMode(value: string): value is Mode {
  return Object.hasOwn(RULES_BY_MODE, value);
}

/**
 * Checks that typed text parses as a URL.
 *
 * @param value - The typed text; surrounding whitespace is ignored.
 * @returns The message to show, or undefined when it parses or is blank.
 */
function urlError(value: string): string | undefined {
  if (!value.trim()) {
    return undefined;
  }
  try {
    new URL(value.trim());
    return undefined;
  } catch {
    return 'Enter a valid URL';
  }
}

/**
 * What the OAuth client fields ask the router to change.
 *
 * @param clientId - The typed client id; blank means none.
 * @param clientSecret - The typed secret; blank keeps a stored one.
 * @param [current] - The stored client id, when editing.
 * @returns The request field: a client, `null` to remove the stored one, or undefined to leave it alone.
 */
function oauthClientChange(
  clientId: string,
  clientSecret: string,
  current?: string | null,
): OAuthClientInput | null | undefined {
  const id = clientId.trim();
  const secret = clientSecret.trim();
  if (!id) {
    return current ? null : undefined;
  }
  const isUnchanged = id === current && !secret;
  if (isUnchanged) {
    return undefined;
  }
  return { clientId: id, ...(secret ? { clientSecret: secret } : {}) };
}

/** What `SignInStep` is given. */
interface SignInStepProps {
  /** The server just added. */
  server: { id: string; name: string };
  /** Called with false once signed in, or on "Later". */
  onOpenChange: (open: boolean) => void;
}

/** The step after adding a remote server that asked for a login: sign in now, or later from its page. */
function SignInStep({ server, onOpenChange }: SignInStepProps) {
  const { name } = server;
  return (
    <DialogLayout
      open
      onOpenChange={onOpenChange}
      size="md"
      title={`Sign in to ${name}`}
      description="This server asks for a login before it answers. Sign in now and MCP Router keeps the session, refreshing it as needed."
      footerActionsSlot={(close) => <Button type="button" variant="outline" onClick={close} content="Later" />}
      contentSlot={
        <div className="flex flex-col items-start gap-3">
          <p className="text-foreground/70 text-sm">
            The login opens in a new window. When it is done, the window closes and the server connects.
          </p>
          <OAuthSignInButton id={server.id} name={name} size="default" onSignedIn={() => onOpenChange(false)} />
        </div>
      }
    />
  );
}

/** What `ServerDialog` is given. */
export interface ServerDialogProps {
  /** Whether the dialog is shown. */
  open: boolean;
  /** Called with false on cancel and after a successful save. */
  onOpenChange: (open: boolean) => void;
  /** When provided, the dialog edits this server (prefilled) instead of creating one. */
  server?: InstalledServer;
}

/**
 * Dialog that adds a server by hand, as a stdio command or a streamable-HTTP URL, or edits an existing one.
 *
 * @remarks
 * Editing never renames, and saving on the HTTP tab leaves the stored env untouched. A pasted config fills the fields
 * from the first server in it, switching to the tab its transport belongs on. A new HTTP server is asked whether it wants a login; when it does, the
 * dialog stays open on a sign-in step.
 */
export function ServerDialog({ open, onOpenChange, server }: ServerDialogProps) {
  const toasts = useToasts();
  const install = useInstallServer();
  const update = useUpdateServer();
  const checkOAuth = useCheckServerOAuth();
  const [signInFor, setSignInFor] = useState<{ id: string; name: string }>();
  const isEdit = server !== undefined;
  const transport = server?.config.transport;
  const [jsonText, setJsonText] = useState('');

  const defaultValues: ServerFormValues = {
    mode: transport ? MODE_BY_TRANSPORT[transport.type] : MODE_STDIO,
    name: server?.config.name ?? '',
    // stdio fields
    command: transport?.type === TRANSPORT_STDIO ? transport.command : '',
    argsText: transport?.type === TRANSPORT_STDIO ? transport.args.join('\n') : '',
    cwd: transport?.type === TRANSPORT_STDIO ? (transport.cwd ?? '') : '',
    envRows: recordToRows(server?.config.env ?? {}),
    // http fields
    url: transport?.type === TRANSPORT_STREAMABLE_HTTP ? transport.url : '',
    headerRows: recordToRows(transport?.type === TRANSPORT_STREAMABLE_HTTP ? transport.headers : {}),
    oauthClientId: server?.oauth?.clientId ?? '',
    oauthClientSecret: '',
    isolatedSessions: server?.config.isolation === ISOLATION_HANDLE,
    forwardCaller: server?.config.forwardCaller ?? CALLER_FORWARDING_DEFAULTS.forwardCaller,
    forwardHeadersText: (server?.config.forwardHeaders ?? CALLER_FORWARDING_DEFAULTS.forwardHeaders).join('\n'),
  };

  const form = useAppForm({
    defaultValues,
    onSubmit: async ({ value }) => {
      const rules = RULES_BY_MODE[value.mode];
      const built = rules.transport(value);
      const env = rules.env(value);
      const oauthClient = rules.hasLogin
        ? oauthClientChange(value.oauthClientId, value.oauthClientSecret, server?.oauth?.clientId)
        : undefined;

      try {
        if (isEdit) {
          // Name is the immutable route/dir key, so it is not part of the update.
          await update.mutateAsync({
            id: server.id,
            transport: built,
            isolation: value.isolatedSessions ? ISOLATION_HANDLE : ISOLATION_SHARED,
            forwardCaller: value.forwardCaller,
            forwardHeaders: forwardHeadersFromLines(value.forwardHeadersText),
            ...(env !== undefined ? { env } : {}),
            ...(oauthClient !== undefined ? { oauthClient } : {}),
          });
          toasts.success(`Updated ${server.config.name}`);
          onOpenChange(false);
          return;
        }
        const body: InstallInput = {
          name: serverNameSchema.parse(value.name),
          source: { type: SourceType.Remote },
          transport: built,
          env: env ?? {},
          enabled: true,
          ...(oauthClient ? { oauthClient } : {}),
        };
        const status = await install.mutateAsync(body);
        toasts.success(`Added ${status.config.name}`);
        if (rules.hasLogin) {
          // A failed check is no reason to keep the dialog: the server's own page says what is wrong.
          const checked = await checkOAuth.mutateAsync(status.id).catch(() => undefined);
          if (checked?.state === ServerRuntimeState.NeedsAuth) {
            setSignInFor({ id: status.id, name: status.config.name });
            return;
          }
        }
        onOpenChange(false);
      } catch (error) {
        toasts.apiError(error);
      }
    },
  });

  const values = useStore(form.store, (state) => state.values);
  const routeName = serverNameSchema.safeParse(values.name).success ? values.name : '…';
  const ready = serverNameSchema.safeParse(values.name).success && RULES_BY_MODE[values.mode].isComplete(values);

  const setMode = (mode: Mode) => {
    form.setFieldValue('mode', mode);
    // The URL's error only counts on the HTTP tab; re-run it so leaving that tab clears it.
    form.validateField('url', 'change');
  };

  const applyJson = () => {
    try {
      const config = importPastedServer(jsonText);
      if (config.transport.type === TRANSPORT_STDIO) {
        setMode(MODE_STDIO);
        form.setFieldValue('command', config.transport.command);
        form.setFieldValue('argsText', config.transport.args.join('\n'));
        form.setFieldValue('cwd', config.transport.cwd ?? '');
        form.setFieldValue('envRows', recordToRows(config.env));
      } else {
        form.setFieldValue('url', config.transport.url);
        form.setFieldValue('headerRows', recordToRows(config.transport.headers));
        setMode(MODE_HTTP);
      }
      const canSuggestName = config.name && !form.getFieldValue('name');
      if (canSuggestName) {
        const suggested = serverNameSchema.safeParse(config.name);
        if (suggested.success) {
          form.setFieldValue('name', suggested.data);
        }
      }
      if (config.extraCount > 0) {
        toasts.success(
          `Applied "${config.name}". Ignored ${formatCount(config.extraCount, 'other server')} in the paste — add ${
            config.extraCount === 1 ? 'it' : 'them'
          } one at a time.`,
        );
      } else {
        toasts.success('Config applied — fields filled in below');
      }
    } catch (error) {
      toasts.error(`Could not parse config: ${error instanceof Error ? error.message : 'invalid JSON'}`);
    }
  };

  if (signInFor) {
    return <SignInStep server={signInFor} onOpenChange={onOpenChange} />;
  }

  return (
    <DialogLayout
      open={open}
      onOpenChange={onOpenChange}
      hasUnsavedChanges={() => form.state.isDefaultValue === false}
      size="md"
      title={isEdit ? `Edit ${server.config.name}` : 'Add a server'}
      description={
        isEdit
          ? 'Change how this server is run or proxied. Saving restarts it if the transport or environment changed.'
          : 'Configure an MCP server manually — a local command to run, or an existing HTTP server to route through. Nothing is installed.'
      }
      footerActionsSlot={(close) => (
        <>
          <Button type="button" variant="outline" onClick={close} content="Cancel" />
          <form.AppForm>
            <form.SubmitButton
              form={FORM_ID}
              disabled={ready === false}
              loadingLabel={isEdit ? 'Saving…' : 'Adding…'}
              isEdit={isEdit}
              createLabel="Add server"
            />
          </form.AppForm>
        </>
      )}
      contentSlot={
        <form
          id={FORM_ID}
          onSubmit={(event) => {
            event.preventDefault();
            form.handleSubmit();
          }}
          className="flex flex-col gap-4"
        >
          {isEdit === false && (
            <FormField
              className="rounded-lg border border-dashed bg-foreground/10 p-3"
              label="Paste a config"
              actionSlot={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!jsonText.trim()}
                  onClick={applyJson}
                  content="Apply config"
                />
              }
              description={
                <>
                  Paste a full <Code>claude_desktop_config.json</Code> block (<Code>mcpServers</Code> wrapper), a single
                  named <Code>{'{ "name": { command, args } }'}</Code> entry, or a bare{' '}
                  <Code>{'{ command, args, env }'}</Code> or <Code>{'{ url, headers }'}</Code> object. Fills in the
                  fields below; the first server is used if several are present.
                </>
              }
              controlSlot={
                <Textarea
                  value={jsonText}
                  rows={10}
                  className="resize-y font-mono text-xs"
                  placeholder={
                    '{\n  "mcpServers": {\n    "sequentialthinking": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-sequential-thinking"]\n    }\n  }\n}'
                  }
                  onChange={(event) => setJsonText(event.target.value)}
                />
              }
            />
          )}

          <InputField
            form={form}
            name="name"
            label="Local name"
            placeholder="my-server"
            disabled={isEdit}
            description={`${isEdit ? 'The name is fixed once a server exists. ' : ''}Route segment for this server: /mcp/${routeName}`}
            validators={{ onChange: ({ value }) => serverNameError(value, { allowEmpty: true }) }}
          />

          <Tabs
            value={values.mode}
            onValueChange={(value) => {
              if (isMode(value)) {
                setMode(value);
              }
            }}
          >
            <TabsList className="w-full">
              <TabsTrigger value={MODE_STDIO} className="flex-1">
                Command (stdio)
              </TabsTrigger>
              <TabsTrigger value={MODE_HTTP} className="flex-1">
                HTTP (streamable)
              </TabsTrigger>
            </TabsList>

            <TabsContent value={MODE_STDIO} className="flex flex-col gap-4 pt-2">
              <InputField form={form} name="command" label="Command" placeholder="npx" />
              <TextareaField
                form={form}
                name="argsText"
                label="Arguments (one per line)"
                rows={3}
                placeholder={'-y\nsome-mcp-server'}
              />
              <InputField form={form} name="cwd" label="Working directory (optional)" placeholder="/absolute/path" />
              <KeyValueField
                form={form}
                name="envRows"
                label="Environment variables"
                keyLabel="Variable"
                valueLabel="Value"
                addLabel="Add variable"
              />
            </TabsContent>

            <TabsContent value={MODE_HTTP} className="flex flex-col gap-4 pt-2">
              <InputField
                form={form}
                name="url"
                label="Server URL"
                placeholder="http://localhost:8080/mcp"
                description={`Requests to /mcp/${routeName} are proxied to this streamable-HTTP server.`}
                validators={{
                  onChange: ({ value, fieldApi }) =>
                    fieldApi.form.getFieldValue('mode') === MODE_HTTP ? urlError(value) : undefined,
                }}
              />
              <KeyValueField
                form={form}
                name="headerRows"
                label="Headers"
                keyLabel="Header"
                valueLabel="Value"
                addLabel="Add header"
              />
              <Collapsible
                title="OAuth client (optional)"
                description="Most servers that ask for a login register MCP Router on their own. Fill these in only for one that needs a client set up in advance."
                defaultOpen={Boolean(server?.oauth?.clientId)}
                contentClassName="flex flex-col gap-4 pt-2"
                contentSlot={
                  <>
                    <InputField
                      form={form}
                      name="oauthClientId"
                      label="Client ID"
                      placeholder="mcp-router"
                      autoComplete="off"
                    />
                    <PasswordField
                      form={form}
                      name="oauthClientSecret"
                      label="Client secret"
                      autoComplete="new-password"
                      placeholder={server?.oauth?.hasClientSecret ? 'Stored — leave blank to keep it' : 'None'}
                    />
                  </>
                }
              />
            </TabsContent>
          </Tabs>

          {isEdit && (
            <>
              <SwitchField
                form={form}
                name="isolatedSessions"
                label="A session per agent"
                description="For a server that keeps state between calls, such as a browser. Agents call open_session and pass the handle on every call, so two agents never drive the same instance. Turning this off closes the open sessions."
              />
              <SwitchField
                form={form}
                name="forwardCaller"
                label="Tell the server who is calling"
                description="Sends the API key's name, its user, the workspace and a trace id with every request, but never the key itself. A call you try here sends your user id. Turn this off for a server you don't want to have them."
              />
              <TextareaField
                form={form}
                name="forwardHeadersText"
                label="Client headers to pass on (one per line)"
                labelClassName="font-sans"
                rows={3}
                className="font-mono"
                descriptionClassName="font-sans"
                placeholder="none"
                description="Headers from the client's own request, sent along with who is calling. The client sets their values, so the server can't rely on them as proof. Headers that carry credentials are never passed on."
                validators={{ onChange: ({ value }) => forwardHeadersError(value) }}
              />
            </>
          )}
        </form>
      }
    />
  );
}
