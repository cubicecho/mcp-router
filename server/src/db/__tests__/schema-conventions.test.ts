import { checkSchemaConventions } from '@cubicecho/server-kit/testing';
import * as dbSchema from '../schema.ts';

checkSchemaConventions(dbSchema, {
  legacyIds: {
    settings: 'One row, kept to one by its integer id since before UUIDv7.',
    oidc_settings: 'One row, kept to one by its text id since before UUIDv7. Dropped after 4.0.',
  },
});
