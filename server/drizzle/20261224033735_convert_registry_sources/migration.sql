-- Servers installed from an MCP registry are recorded as what was installed: an npm or PyPI package, or a remote.
-- Only `source` is rewritten. `convertRegistrySource` does the same for server files imported from an old data directory.
UPDATE "servers" SET "source" = CASE
  WHEN "transport"->>'command' = 'node' AND "transport"->'args'->>0 ~ '/node_modules/(@[^/]+/)?[^/@.][^/@]*/' THEN
    jsonb_strip_nulls(jsonb_build_object(
      'type', 'npm',
      'package', substring("transport"->'args'->>0 from '/node_modules/((?:@[^/]+/)?[^/@.][^/@]*)/'),
      'version', "source"->>'version'))
  WHEN "transport"->>'command' = 'uvx' AND "transport"->'args'->>0 ~ '^[A-Za-z0-9][A-Za-z0-9._-]*(@[^@]+)?$' THEN
    jsonb_strip_nulls(jsonb_build_object(
      'type', 'pypi',
      'package', split_part("transport"->'args'->>0, '@', 1),
      'version', nullif(split_part("transport"->'args'->>0, '@', 2), '')))
  ELSE '{"type": "remote"}'::jsonb
END
WHERE "source"->>'type' = 'registry';
