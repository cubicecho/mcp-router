/** The type names JSON Schema gives a value. */
type JsonSchemaType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object' | 'null';

/** The part of a property's schema the template reads. */
interface PropertySchema {
  /** The property's JSON Schema type. */
  type?: unknown;
  /** The value the schema declares when none is given. */
  default?: unknown;
}

/** A schema that lists the properties of an object. */
interface ObjectSchema {
  /** Each property's schema, by its key. */
  properties: Record<string, PropertySchema | null | undefined>;
}

/** The empty value a property of each type starts as, when its schema declares no default. */
const EMPTY_VALUE_BY_TYPE = {
  string: '',
  number: 0,
  integer: 0,
  boolean: false,
  array: [],
  object: {},
  null: '',
} as const satisfies Record<JsonSchemaType, unknown>;

/** What a property with no type, or a type JSON Schema doesn't name, starts as. */
const UNTYPED_EMPTY_VALUE = '';

/**
 * Tells whether a schema lists properties.
 *
 * @param schema - Any value; a tool's input schema.
 * @returns true when it is an object with a `properties` object.
 */
function isObjectSchema(schema: unknown): schema is ObjectSchema {
  const isObject = typeof schema === 'object' && schema !== null;
  return isObject && 'properties' in schema && typeof schema.properties === 'object' && schema.properties !== null;
}

/**
 * Tells whether a value is a type JSON Schema names.
 *
 * @param type - A property's `type`.
 * @returns true when it is a key of {@link EMPTY_VALUE_BY_TYPE}.
 */
function isJsonSchemaType(type: unknown): type is JsonSchemaType {
  return typeof type === 'string' && Object.hasOwn(EMPTY_VALUE_BY_TYPE, type);
}

/**
 * Picks the value a property starts as in the template.
 *
 * @param property - The property's schema.
 * @returns Its declared default, else the empty value of its type.
 */
function startingValue(property: PropertySchema | null | undefined): unknown {
  const type = property?.type;
  const emptyValue = isJsonSchemaType(type) ? EMPTY_VALUE_BY_TYPE[type] : UNTYPED_EMPTY_VALUE;
  return property?.default ?? emptyValue;
}

/**
 * Prefills the args editor from a tool's input schema, one key per property.
 *
 * @param inputSchema - The tool's JSON Schema; anything without `properties` counts as taking no arguments.
 * @returns Pretty-printed JSON: each key holds the schema's default, else the empty value of its type. `'{}'` when
 * there are no properties.
 */
export function argsTemplate(inputSchema: unknown): string {
  const takesNoArguments = isObjectSchema(inputSchema) === false;
  if (takesNoArguments) {
    return '{}';
  }
  const template = Object.fromEntries(
    Object.entries(inputSchema.properties).map(([key, property]) => [key, startingValue(property)]),
  );
  return JSON.stringify(template, null, 2);
}
