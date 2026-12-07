import { InputField, useAppForm } from '@/components/app-form';
import { DialogLayout } from '@/components/dialog-layout';
import { PasswordField } from '@/components/password-field';
import { Button } from '@/components/ui/button';
import { Code } from '@/components/ui/code';
import type { LanServer } from '@/lib/api';
import { useInstallServer } from '@/lib/queries';
import { serverLabel, serverNameError } from '@/lib/server-name';
import { useToasts } from '@/lib/toast';

const FORM_ID = 'add-found-server-form';

/** The header a bearer token is sent in. */
const AUTHORIZATION_HEADER = 'authorization';

/** What a bearer token is sent after. */
const BEARER_PREFIX = 'Bearer ';

/**
 * The value to send in a header the user filled in.
 *
 * @param header - The header's name.
 * @param typed - What the user typed.
 * @returns The typed value, with `Bearer ` put in front of a bare token for `Authorization`.
 */
function headerValue(header: string, typed: string): string {
  const value = typed.trim();
  const isAuthorization = header.toLowerCase() === AUTHORIZATION_HEADER;
  const hasScheme = /^\S+\s+\S/.test(value);
  return isAuthorization && hasScheme === false ? `${BEARER_PREFIX}${value}` : value;
}

/**
 * The label of a header's field.
 *
 * @param header - The header's name.
 * @returns `Token` for `Authorization`, the header's own name for anything else.
 */
function headerLabel(header: string): string {
  return header.toLowerCase() === AUTHORIZATION_HEADER ? 'Token' : header;
}

/** What the add-found-server dialog is given. */
export interface AddFoundServerDialogProps {
  /** The server to add. */
  server: LanServer;
  /** Whether the dialog is shown. */
  open: boolean;
  /** Called with false on cancel and after the server is added. */
  onOpenChange: (open: boolean) => void;
}

/** Adds a server found on the local network as a remote server, asking for its name and any token it needs. */
export function AddFoundServerDialog({ server, open, onOpenChange }: AddFoundServerDialogProps) {
  const toasts = useToasts();
  const install = useInstallServer();
  const form = useAppForm({
    defaultValues: {
      name: server.suggestedName,
      // A list, not a record keyed by header name: TanStack Form reads a dot in a key as a path.
      headers: server.requiredHeaders.map(() => ''),
    },
    onSubmit: async ({ value }) => {
      const headers = Object.fromEntries(
        server.requiredHeaders.map((header, index) => [header, headerValue(header, value.headers[index] ?? '')]),
      );
      try {
        const added = await install.mutateAsync({
          name: value.name,
          source: { type: 'remote' },
          transport: { type: 'streamable-http', url: server.url, headers },
          env: {},
          enabled: true,
          discovered: { key: server.key, ...(server.name ? { name: server.name } : {}) },
        });
        toasts.success(`Added ${added.config.name}`);
        onOpenChange(false);
      } catch (error) {
        toasts.apiError(error);
      }
    },
  });
  const title = serverLabel(server.key, server.title ?? undefined);
  const asksUnnamedCredentials = server.needsCredentials && server.requiredHeaders.length === 0;

  return (
    <DialogLayout
      open={open}
      onOpenChange={onOpenChange}
      title={`Add ${title}`}
      description={
        <>
          Found on your network at <Code>{server.url}</Code>. The router proxies it like any other remote server.
        </>
      }
      hasUnsavedChanges={() => form.state.isDefaultValue === false}
      footerActionsSlot={(close) => (
        <>
          <Button type="button" variant="outline" onClick={close} content="Cancel" />
          <form.AppForm>
            <form.SubmitButton form={FORM_ID} createLabel="Add server" loadingLabel="Adding…" />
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
          <InputField
            form={form}
            name="name"
            label="Local name"
            required
            description="Its route on this router: /mcp/<name>."
            validators={{ onChange: ({ value }) => serverNameError(value) }}
          />
          {asksUnnamedCredentials && (
            <p className="text-sm text-muted-foreground">
              It asks for credentials before it says what it is, and its announcement names no header for them. If it
              signs in with OAuth, sign in from its page once it is added; otherwise add its headers there.
            </p>
          )}
          {server.requiredHeaders.map((header, index) => (
            <PasswordField
              key={header}
              form={form}
              name={`headers[${index}]`}
              label={headerLabel(header)}
              required
              autoComplete="off"
              description={
                header.toLowerCase() === AUTHORIZATION_HEADER
                  ? 'The token the server asks for. It is sent as Authorization: Bearer <token>.'
                  : `Sent as the ${header} header.`
              }
              validators={{ onChange: ({ value }: { value: string }) => (value.trim() ? undefined : 'Required') }}
            />
          ))}
        </form>
      }
    />
  );
}
