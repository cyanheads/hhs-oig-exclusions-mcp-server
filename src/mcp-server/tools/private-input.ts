/**
 * @fileoverview Rejects unexpected tool fields without exposing caller-supplied keys.
 * @module mcp-server/tools/private-input
 */
import { z } from '@cyanheads/mcp-ts-core';

/** Advertise a closed object and reject unknown fields without echoing caller-supplied keys or aliases. */
export function privateInput<Shape extends z.ZodRawShape>(shape: Shape, message: string) {
  return z
    .looseObject(shape)
    .refine((input) => Object.keys(input).every((key) => Object.hasOwn(shape, key)), message)
    .meta({ additionalProperties: false });
}
