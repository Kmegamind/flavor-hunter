import "server-only";

import Ajv, { type JSONSchemaType, type ValidateFunction } from "ajv";

/**
 * JSON Schema validation of generated output (AC-08-05). Output that fails is a failure as a whole: the caller
 * gets its fallback, never partial text. Compiled validators are cached per schema object.
 */
const ajv = new Ajv({ allErrors: false, strict: true });
const compiled = new WeakMap<object, ValidateFunction>();

export type OutputSchema<T> = JSONSchemaType<T>;

export function matchesSchema<T>(schema: OutputSchema<T>, value: unknown): value is T {
  let validate = compiled.get(schema);
  if (!validate) {
    validate = ajv.compile(schema);
    compiled.set(schema, validate);
  }
  return validate(value);
}
