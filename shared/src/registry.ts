import { z } from 'zod';

/**
 * Types for the official MCP registry API
 * (https://registry.modelcontextprotocol.io, OpenAPI at /openapi.yaml,
 * server.json schema 2025-12-11). Parsed leniently: we only model the
 * fields the router consumes.
 */

/** How a registry package's command-line argument is passed. Parsed leniently: an unknown kind still parses. */
export const RegistryArgumentType = { Positional: 'positional', Named: 'named' } as const;
/** One of the {@link RegistryArgumentType} values. */
export type RegistryArgumentType = (typeof RegistryArgumentType)[keyof typeof RegistryArgumentType];

/** The transports a registry entry may name. Parsed leniently: an unknown one still parses. */
export const RegistryTransportType = { Stdio: 'stdio', StreamableHttp: 'streamable-http', Sse: 'sse' } as const;
/** One of the {@link RegistryTransportType} values. */
export type RegistryTransportType = (typeof RegistryTransportType)[keyof typeof RegistryTransportType];

/** The package indexes a registry package may come from. The router installs npm and PyPI ones. */
export const RegistryPackageType = { Npm: 'npm', Pypi: 'pypi', Oci: 'oci', Nuget: 'nuget', Mcpb: 'mcpb' } as const;
/** One of the {@link RegistryPackageType} values. */
export type RegistryPackageType = (typeof RegistryPackageType)[keyof typeof RegistryPackageType];

/** What a registry says about an env var or a header, for a form to show. The router keeps the same for each env var. */
export const keyValueHintShape = {
  description: z.string().optional(),
  isRequired: z.boolean().optional(),
  isSecret: z.boolean().optional(),
  default: z.string().optional(),
  placeholder: z.string().optional(),
};

/** A named input a registry entry declares: an env var or a header. */
export const registryKeyValueInputSchema = z
  .object({
    name: z.string(),
    ...keyValueHintShape,
    choices: z.array(z.string()).nullish(),
    value: z.string().optional(),
    format: z.string().optional(),
  })
  .loose();

/** A command-line argument a registry package declares, positional or named. */
export const registryArgumentSchema = registryKeyValueInputSchema
  .extend({
    // Positional arguments carry no `name` (they use `value`/`valueHint`);
    // only named arguments do — so relax the inherited required `name`.
    name: z.string().optional(),
    /** A {@link RegistryArgumentType}. */
    type: z.string().optional(),
    valueHint: z.string().optional(),
    isRepeated: z.boolean().optional(),
  })
  .loose();

/** The transport a registry package says it speaks. */
export const registryTransportSchema = z
  .object({
    /** A {@link RegistryTransportType}. */
    type: z.string(),
    url: z.string().optional(),
    headers: z.array(registryKeyValueInputSchema).optional(),
  })
  .loose();

/** One installable package of a registry entry. */
export const registryPackageSchema = z
  .object({
    /** A {@link RegistryPackageType}. */
    registryType: z.string(),
    registryBaseUrl: z.string().optional(),
    identifier: z.string(),
    version: z.string().optional(),
    runtimeHint: z.string().optional(), // e.g. 'npx'
    transport: registryTransportSchema.optional(),
    runtimeArguments: z.array(registryArgumentSchema).optional(),
    packageArguments: z.array(registryArgumentSchema).optional(),
    environmentVariables: z.array(registryKeyValueInputSchema).optional(),
  })
  .loose();

/** One hosted endpoint of a registry entry, proxied to rather than installed. */
export const registryRemoteSchema = z
  .object({
    /** A {@link RegistryTransportType} other than stdio. */
    type: z.string(),
    url: z.string(),
    headers: z.array(registryKeyValueInputSchema).optional(),
  })
  .loose();

/** The `server` object inside a registry list/detail response. */
export const registryServerSchema = z
  .object({
    name: z.string(),
    title: z.string().optional(),
    description: z.string().optional(),
    version: z.string().optional(),
    websiteUrl: z.string().optional(),
    repository: z.object({ url: z.string().optional(), source: z.string().optional() }).loose().optional(),
    packages: z.array(registryPackageSchema).optional(),
    remotes: z.array(registryRemoteSchema).optional(),
  })
  .loose();

/** One entry of GET /v0/servers — { server, _meta }. */
export const registryServerEntrySchema = z
  .object({
    server: registryServerSchema,
    _meta: z.record(z.string(), z.unknown()).optional(),
  })
  .loose();

/** A page of `GET /v0/servers`; `metadata.nextCursor` asks for the page after it. */
export const registryListResponseSchema = z
  .object({
    servers: z.array(registryServerEntrySchema),
    metadata: z
      .object({
        nextCursor: z.string().optional(),
        count: z.number().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

/** An env var or header a registry entry declares. */
export type RegistryKeyValueInput = z.infer<typeof registryKeyValueInputSchema>;
/** A command-line argument a registry package declares. */
export type RegistryArgument = z.infer<typeof registryArgumentSchema>;
/** One installable package of a registry entry. */
export type RegistryPackage = z.infer<typeof registryPackageSchema>;
/** One hosted endpoint of a registry entry. */
export type RegistryRemote = z.infer<typeof registryRemoteSchema>;
/** A registry entry's `server` object. */
export type RegistryServer = z.infer<typeof registryServerSchema>;
/** One entry of a registry's server list. */
export type RegistryServerEntry = z.infer<typeof registryServerEntrySchema>;
/** A page of a registry's server list. */
export type RegistryListResponse = z.infer<typeof registryListResponseSchema>;
