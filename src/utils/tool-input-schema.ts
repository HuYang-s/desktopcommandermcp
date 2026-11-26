import { z } from 'zod';
import { WritePdfArgsSchema, WritePdfInputSchema } from '../tools/schemas.js';

/** Publish the accepted wire input, not the post-parse/defaulted output. */
export function toolInputJsonSchema(schema: z.ZodType) {
  const wire = schema === WritePdfArgsSchema ? WritePdfInputSchema : schema;
  const json = z.toJSONSchema(wire, { target: 'draft-7', io: 'input' });
  // Keep the historical MCP tool contract: extra top-level fields are not part
  // of the advertised schema, although the dispatcher warns on them at runtime.
  return { ...json, type: 'object' as const, additionalProperties: false };
}
