import { slugify, TRANSPORT_STDIO, TRANSPORT_STREAMABLE_HTTP, type WorkspaceMember } from '@mcp-router/shared';
import { useStore } from '@tanstack/react-form';
import { type ReactElement, useMemo, useState } from 'react';
import {
  InputField,
  SelectField,
  type SelectOption,
  SwitchField,
  TextareaField,
  useAppForm,
} from '@/components/app-form';
import { DialogLayout } from '@/components/dialog-layout';
import { ConnectCard } from '@/components/domain/endpoint/connect-card';
import { EmptyState } from '@/components/empty-state';
import { FormField } from '@/components/form-field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ChevronDown, ChevronRight } from '@/components/ui/icons';
import { Switch } from '@/components/ui/switch';
import {
  type InstalledServer,
  memberInputs,
  SCOPE_WORKSPACE,
  type WorkspaceMemberView,
  type WorkspaceSave,
  type WorkspaceView,
} from '@/lib/api';
import { argsFromLines } from '@/lib/arg-lines';
import { endpointPath, endpointUrl } from '@/lib/endpoint';
import { forwardHeadersError, forwardHeadersFromLines } from '@/lib/forward-headers';
import { useSaveWorkspace, useServers } from '@/lib/queries';
import { serverLabel } from '@/lib/server-name';
import { useToasts } from '@/lib/toast';

/** A member that follows its server on who is told of a caller. */
const FORWARD_FOLLOW = 'follow' as const;
/** A member whose server is told who calls it. */
const FORWARD_ON = 'on' as const;
/** A member whose server is not. */
const FORWARD_OFF = 'off' as const;

/** What each choice saves; undefined leaves the override out. */
const FORWARD_CALLER_BY_CHOICE = {
  [FORWARD_FOLLOW]: undefined,
  [FORWARD_ON]: true,
  [FORWARD_OFF]: false,
} as const satisfies Record<string, boolean | undefined>;

/** One choice of the select. */
type ForwardChoice = keyof typeof FORWARD_CALLER_BY_CHOICE;

/**
 * Finds the choice a stored member shows.
 *
 * @param [forwardCaller] - The member's override.
 * @returns `follow` when it has none.
 */
function forwardChoiceOf(forwardCaller?: boolean): ForwardChoice {
  if (forwardCaller === undefined) {
    return FORWARD_FOLLOW;
  }
  return forwardCaller ? FORWARD_ON : FORWARD_OFF;
}

/**
 * Lists the choices for one member.
 *
 * @param server - The member's server, whose own setting the first choice names.
 * @returns The select's options.
 */
function forwardOptions(server: InstalledServer): SelectOption[] {
  return [
    { value: FORWARD_FOLLOW, label: `Same as the server (${server.config.forwardCaller ? 'on' : 'off'})` },
    { value: FORWARD_ON, label: 'On' },
    { value: FORWARD_OFF, label: 'Off' },
  ];
}

/**
 * One server's membership while editing: whether it is in the workspace, and its
 * override text, parsed into a WorkspaceMember on submit. Held as a list of these
 * rather than a record keyed by server name — a name may contain dots, which
 * TanStack Form would read as a path into the value.
 */
interface MemberDraft {
  name: string;
  included: boolean;
  /** The member's own on/off switch, carried through the edit untouched; the dialog only decides membership. */
  enabled: boolean;
  env: string;
  args: string;
  headers: string;
  url: string;
  /** Whether the server is told who calls it through this workspace. */
  forwardCaller: ForwardChoice;
  /** Whether the member names its own client headers, instead of following the server. */
  ownForwardHeaders: boolean;
  /** Those headers, one per line; blank sends none. */
  forwardHeaders: string;
}

/**
 * Writes a record as editable text.
 *
 * @param [record] - The record; undefined counts as empty.
 * @returns One `KEY=VALUE` line per entry.
 */
const recordToLines = (record?: Record<string, string>): string =>
  Object.entries(record ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

/**
 * Parses `KEY=VALUE` lines into a record.
 *
 * @param text - One pair per line, split at the first `=`; key and value are trimmed.
 * @returns The record; a line with no `=` or no key is skipped, and a repeated key keeps its last value.
 */
const linesToRecord = (text: string): Record<string, string> => {
  const record: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const eq = trimmed.indexOf('=');
    if (eq === -1) {
      continue;
    }
    const key = trimmed.slice(0, eq).trim();
    if (key) {
      record[key] = trimmed.slice(eq + 1).trim();
    }
  }
  return record;
};

const FORM_ID = 'workspace-form';

/**
 * Says what is wrong with a member's own client headers.
 *
 * @param [draft] - The member.
 * @returns The message, or undefined when they are valid or are not going to be saved.
 */
function ownHeadersError(draft: MemberDraft | undefined): string | undefined {
  const isSaved = draft?.included === true && draft.ownForwardHeaders;
  return isSaved ? forwardHeadersError(draft.forwardHeaders) : undefined;
}

/**
 * Turns a workspace's stored members into the drafts the form edits.
 *
 * @param members - The stored members, by server name.
 * @returns One included draft per member, each keeping the member's own enabled state.
 */
const toDrafts = (members: Record<string, WorkspaceMember>): MemberDraft[] =>
  Object.entries(members).map(([name, member]) => ({
    name,
    included: true,
    enabled: member.enabled ?? true,
    env: recordToLines(member.env),
    args: (member.args ?? []).join('\n'),
    headers: recordToLines(member.headers),
    url: member.url ?? '',
    forwardCaller: forwardChoiceOf(member.forwardCaller),
    ownForwardHeaders: member.forwardHeaders !== undefined,
    forwardHeaders: (member.forwardHeaders ?? []).join('\n'),
  }));

/**
 * Builds the members to save from the drafts.
 *
 * @param drafts - The edited drafts.
 * @param servers - The installed servers; a draft for any other server is dropped.
 * @returns One member per included draft, by server name, with its server's id and only the overrides its transport
 * takes.
 *
 * @remarks
 * Empty overrides and a URL equal to the server's own are left out. A member switched off on the workspace page
 * stays a member, and stays off.
 */
function buildMembers(drafts: MemberDraft[], servers: InstalledServer[]): Record<string, WorkspaceMemberView> {
  const result: Record<string, WorkspaceMemberView> = {};
  for (const server of servers) {
    const draft = drafts.find((candidate) => candidate.name === server.config.name);
    if (draft?.included !== true) {
      continue;
    }
    const member: WorkspaceMemberView = { enabled: draft.enabled, serverId: server.id };
    if (server.config.transport.type === TRANSPORT_STDIO) {
      const env = linesToRecord(draft.env);
      if (Object.keys(env).length > 0) {
        member.env = env;
      }
      const args = argsFromLines(draft.args);
      if (args.length > 0) {
        member.args = args;
      }
    } else {
      const headers = linesToRecord(draft.headers);
      if (Object.keys(headers).length > 0) {
        member.headers = headers;
      }
      // Only persist a URL override when it actually differs from the base URL.
      const url = draft.url.trim();
      const transport = server.config.transport;
      const isNewUrl = transport.type === TRANSPORT_STREAMABLE_HTTP && url !== '' && url !== transport.url;
      if (isNewUrl) {
        member.url = url;
      }
    }
    const forwardCaller = FORWARD_CALLER_BY_CHOICE[draft.forwardCaller];
    if (forwardCaller !== undefined) {
      member.forwardCaller = forwardCaller;
    }
    if (draft.ownForwardHeaders) {
      member.forwardHeaders = forwardHeadersFromLines(draft.forwardHeaders);
    }
    result[server.config.name] = member;
  }
  return result;
}

/** What `WorkspaceDialog` is given. */
interface WorkspaceDialogProps {
  /** Whether the dialog is shown. */
  open: boolean;
  /** Called with false on cancel and after a successful save. */
  onOpenChange: (open: boolean) => void;
  /** Present when editing an existing workspace; omitted when creating. */
  workspace?: WorkspaceView;
  /** Called with the saved workspace before the dialog closes. */
  onSaved?: (workspace: WorkspaceView) => void;
}

/**
 * Dialog that creates a workspace or edits one: its name, description, member servers and their overrides.
 *
 * @remarks
 * The URL slug follows the name, so renaming a workspace moves its endpoint.
 */
export function WorkspaceDialog({ open, onOpenChange, workspace, onSaved }: WorkspaceDialogProps) {
  const toasts = useToasts();
  const isEdit = workspace !== undefined;
  // Undefined until the installed servers are known. The member list is drawn from them and rebuilt from
  // them on save, so until then there is nothing to choose from and nothing safe to send.
  const { data: loadedServers } = useServers();
  const servers = loadedServers ?? [];
  const save = useSaveWorkspace();
  const [expanded, setExpanded] = useState<string | null>(null);

  const form = useAppForm({
    defaultValues: {
      name: workspace?.name ?? '',
      description: workspace?.description ?? '',
      enabled: workspace?.enabled ?? true,
      // Starts with the workspace's own members; a server joins the list the first time it is switched on.
      members: toDrafts(workspace?.members ?? {}),
    },
    onSubmit: async ({ value }) => {
      const name = value.name.trim();
      const description = value.description.trim();
      // While the servers are unknown the members can't be rebuilt, so the workspace keeps the ones it has.
      const members = loadedServers ? buildMembers(value.members, loadedServers) : (workspace?.members ?? {});
      const input: WorkspaceSave = {
        // An edit replaces the workspace; its URL only moves when the name does, and the server derives the new one.
        ...(isEdit ? { id: workspace.id, ...(name === workspace.name ? { slug: workspace.slug } : {}) } : {}),
        name,
        enabled: value.enabled,
        // Null, not left out: saving replaces the workspace, so an emptied description is cleared.
        description: description || null,
        members: memberInputs(members),
      };
      try {
        const saved = await save.mutateAsync(input);
        toasts.success(isEdit ? `Saved workspace ${saved.name}` : `Created workspace ${saved.name}`);
        onSaved?.(saved);
        onOpenChange(false);
      } catch (error) {
        toasts.apiError(error);
      }
    },
  });
  const values = useStore(form.store, (state) => state.values);

  // Auto-slug: renaming re-derives the URL. In edit mode the URL only moves once
  // the name actually changes, so show the stored slug until then.
  const slug = isEdit && values.name === workspace.name ? workspace.slug : slugify(values.name);
  const slugValid = slug.length > 0;

  const toggleMember = (server: InstalledServer, on: boolean) => {
    const serverName = server.config.name;
    // Seed the URL override for remote members with the base URL so "extending"
    // it (e.g. appending a workspace path) is just editing the tail. Unchanged
    // values are dropped on submit, so this never persists a redundant override.
    const baseUrl = server.config.transport.type === TRANSPORT_STREAMABLE_HTTP ? server.config.transport.url : '';
    const members = form.getFieldValue('members');
    const index = members.findIndex((member) => member.name === serverName);
    if (index === -1) {
      if (on) {
        form.pushFieldValue('members', {
          name: serverName,
          included: true,
          enabled: true,
          env: '',
          args: '',
          headers: '',
          url: baseUrl,
          forwardCaller: FORWARD_FOLLOW,
          ownForwardHeaders: false,
          forwardHeaders: '',
        });
      }
      return;
    }
    form.setFieldValue(`members[${index}].included`, on);
    // An error only counts while the member is in the workspace, so leaving it out clears it.
    form.validateField(`members[${index}].forwardHeaders`, 'change');
    const needsBaseUrl = on && baseUrl !== '' && !members[index]?.url;
    if (needsBaseUrl) {
      form.setFieldValue(`members[${index}].url`, baseUrl);
    }
    if (!on) {
      setExpanded((current) => (current === serverName ? null : current));
    }
  };

  const endpoint = useMemo(
    () => endpointUrl(endpointPath({ kind: SCOPE_WORKSPACE, slug: workspace?.slug ?? '' })),
    [workspace?.slug],
  );

  return (
    <DialogLayout
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={isEdit ? `Edit ${workspace.name}` : 'New workspace'}
      description="A workspace exposes a custom aggregate of the servers you choose at its own URL, with optional per-workspace parameter overrides. Each server runs isolated per workspace, independent of its global enabled state."
      hasUnsavedChanges={() => form.state.isDefaultValue === false}
      footerActionsSlot={(close) => (
        <>
          <Button type="button" variant="outline" onClick={close} content="Cancel" />
          <form.AppForm>
            <form.SubmitButton form={FORM_ID} isEdit={isEdit} createLabel="Create workspace" />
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
          className="flex flex-col gap-5"
        >
          <InputField
            form={form}
            name="name"
            label="Workspace name"
            required
            placeholder="Acme backend"
            descriptionClassName="font-mono"
            description={
              <>
                {slugValid ? `/mcp/w/${slug}` : 'Enter a name to generate the URL'}
                {isEdit && slugValid && slug !== workspace.slug && ' — renaming moves the URL'}
              </>
            }
            validators={{
              onChange: ({ value }) =>
                slugify(value).length > 0 ? undefined : 'Enter a workspace name that produces a valid URL slug',
            }}
          />

          <InputField
            form={form}
            name="description"
            label="Description (optional)"
            placeholder="What this workspace is for"
          />

          <SwitchField
            form={form}
            name="enabled"
            label="Enabled"
            description="When off, the workspace's endpoint returns 404 without deleting it."
          />

          <FormField
            asGroup
            label="Servers"
            description="Choose which servers this workspace exposes. Expand a server to override its parameters for this workspace only."
            controlSlot={
              <div className="divide-y rounded-md border">
                {loadedServers?.length === 0 && (
                  <EmptyState compact title="No servers installed yet." className="p-3" />
                )}
                {servers.map((server) => {
                  const serverName = server.config.name;
                  const index = values.members.findIndex((member) => member.name === serverName);
                  const transport = server.config.transport;
                  return (
                    <MemberRow
                      key={serverName}
                      server={server}
                      included={values.members[index]?.included ?? false}
                      enabled={values.members[index]?.enabled ?? true}
                      open={expanded === serverName || ownHeadersError(values.members[index]) !== undefined}
                      onToggle={(on) => toggleMember(server, on)}
                      onOpenChange={(open) => setExpanded(open ? serverName : null)}
                      overridesSlot={
                        <>
                          {transport.type === TRANSPORT_STDIO ? (
                            <>
                              <TextareaField
                                form={form}
                                name={`members[${index}].env`}
                                label="Env overrides (KEY=VALUE per line)"
                                labelClassName="font-sans text-xs"
                                description="Merged over the server's env; workspace values win."
                                rows={3}
                                placeholder="API_KEY=workspace-specific-value"
                                className="font-mono"
                                descriptionClassName="font-sans"
                              />
                              <TextareaField
                                form={form}
                                name={`members[${index}].args`}
                                label="Arguments (one per line)"
                                labelClassName="font-sans text-xs"
                                description="Replaces the server's args entirely when set."
                                rows={3}
                                placeholder="leave blank to use the server defaults"
                                className="font-mono"
                                descriptionClassName="font-sans"
                              />
                            </>
                          ) : (
                            <>
                              <InputField
                                form={form}
                                name={`members[${index}].url`}
                                label="URL override"
                                labelClassName="font-sans text-xs"
                                description="Replaces the server's URL for this workspace — e.g. append a path to scope a shared upstream. Leave as the base URL to inherit it."
                                placeholder={
                                  transport.type === TRANSPORT_STREAMABLE_HTTP
                                    ? transport.url
                                    : 'https://example.com/mcp'
                                }
                                className="font-mono"
                                descriptionClassName="font-sans"
                              />
                              <TextareaField
                                form={form}
                                name={`members[${index}].headers`}
                                label="Header overrides (KEY=VALUE per line)"
                                labelClassName="font-sans text-xs"
                                description="Merged over the server's request headers."
                                rows={3}
                                placeholder="Authorization=Bearer workspace-token"
                                className="font-mono"
                                descriptionClassName="font-sans"
                              />
                            </>
                          )}
                          <SelectField
                            form={form}
                            name={`members[${index}].forwardCaller`}
                            label="Tell the server who is calling"
                            labelClassName="font-sans text-xs"
                            options={forwardOptions(server)}
                          />
                          <SwitchField
                            form={form}
                            name={`members[${index}].ownForwardHeaders`}
                            label="Choose the client headers to pass on"
                            description="When off, the server's own list is used."
                            listeners={{
                              onChange: () => {
                                form.validateField(`members[${index}].forwardHeaders`, 'change');
                              },
                            }}
                          />
                          {values.members[index]?.ownForwardHeaders && (
                            <TextareaField
                              form={form}
                              name={`members[${index}].forwardHeaders`}
                              label="Client headers to pass on (one per line)"
                              labelClassName="font-sans text-xs"
                              description="Replaces the server's list. Leave blank to pass none on."
                              rows={3}
                              placeholder="none"
                              className="font-mono"
                              descriptionClassName="font-sans"
                              validators={{
                                onChange: ({ value, fieldApi }) => {
                                  const draft = fieldApi.form.getFieldValue(`members[${index}]`);
                                  return ownHeadersError({ ...draft, forwardHeaders: value });
                                },
                              }}
                            />
                          )}
                        </>
                      }
                    />
                  );
                })}
              </div>
            }
          />

          {isEdit && values.enabled && (
            <ConnectCard
              endpoint={endpoint}
              label={workspace.slug}
              level={3}
              description="Point an MCP client at this workspace's aggregate endpoint."
            />
          )}
        </form>
      }
    />
  );
}

/** What `MemberRow` is given. */
interface MemberRowProps {
  /** The installed server the row is for. */
  server: InstalledServer;
  /** Whether the server is in the workspace. */
  included: boolean;
  /** The member's own on/off switch, set on the workspace page. */
  enabled: boolean;
  /** Whether the override fields are showing. */
  open: boolean;
  /** Called with the new included state. */
  onToggle: (on: boolean) => void;
  /** Called with the new open state when Overrides is pressed. */
  onOpenChange: (open: boolean) => void;
  /** The override fields for this server, drawn while it is included and open. */
  overridesSlot: ReactElement;
}

/** One installed server in the dialog's list: an include switch and, once included, its override fields. */
function MemberRow({ server, included, enabled, open, onToggle, onOpenChange, overridesSlot }: MemberRowProps) {
  const isStdio = server.config.transport.type === TRANSPORT_STDIO;
  const name = server.config.name;

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex items-center gap-3">
        <Switch checked={included} onCheckedChange={onToggle} aria-label={`Include ${name}`} />
        <div className="min-w-0 flex-1">
          <span className="font-medium">{serverLabel(name, server.config.displayName)}</span>
          {server.config.displayName && <span className="ml-2 text-xs text-foreground/60">{name}</span>}
        </div>
        {included && enabled === false && <Badge variant="secondary">disabled</Badge>}
        <Badge variant="outline">{isStdio ? 'stdio' : 'http'}</Badge>
        {included && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onOpenChange(open === false)}
            iconSlot={open ? <ChevronDown /> : <ChevronRight />}
            content="Overrides"
          />
        )}
      </div>

      {included && open && <div className="flex flex-col gap-3 pl-11">{overridesSlot}</div>}
    </div>
  );
}
