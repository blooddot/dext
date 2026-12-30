import { operationResults } from "../../../shared/contracts/operationResults.js";
import { f, type AxSignature } from "@ax-llm/ax";
import { z, type ZodType } from "zod";
import { formatDiagnostics } from "../../../shared/protocol/resultBoundary.js";
import { isRef } from "../../../shared/lib/fileReference.js";
import { uiShowSchema } from "../../../shared/ui/contracts/uiComposition.js";
import { uiRenderArgumentsSchema, uiViewResultSchema } from "../../../shared/ui/contracts/uiView.js";
import {
  askResultSchema,
  agentResultSchema,
  templateResultSchema,
  dextResultSchema,
  applyResultSchema,
  planResultSchema,
  skillResultSchema,
  terminalResultSchema,
  uiResultSchema,
  mcpRawResultSchema
} from "../../../shared/contracts/schemas.js";
import type {
  CallableDefinition,
  ContextReference,
  DextResult,
  DirectoryReference,
  DirRef,
  FieldDefinition,
  InvocationValue
} from "../../../shared/contracts/types.js";

export interface AxMethodContract {
  methodId: string;
  signature: AxSignature;
  inputSchema: ZodType;
  outputSchema: ZodType;
  inputJsonSchema: object;
  outputJsonSchema: object;
}

const contextReferenceSchema: ZodType<ContextReference> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("selection") }).strict(),
  z.object({ kind: z.literal("activeFile") }).strict(),
  z.object({ kind: z.literal("file"), path: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("symbol"), name: z.string().min(1) }).strict()
]);

const codeRefSchema = z.object({
  kind: z.literal("codeRef"),
  uri: z.string(),
  documentVersion: z.number(),
  contentHash: z.string(),
  content: z.string()
}).passthrough();

const directoryReferenceSchema: ZodType<DirectoryReference | DirRef> = z.union([
  z.object({ kind: z.literal("dir"), path: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("dirRef"), uri: z.string(), path: z.string().min(1) }).strict()
]);

function scalarSchemaForType(field: FieldDefinition, type: FieldDefinition["type"]): ZodType {
  switch (type) {
    case "string":
      return z.string();
    case "number":
      return z.number();
    case "boolean":
      return z.boolean();
    case "object":
      if (field.properties?.length) {
        const shape: Record<string, ZodType> = {};
        for (const property of field.properties) {
          let schema = scalarSchema(property);
          if (!property.required) schema = schema.optional();
          shape[property.name] = schema;
        }
        return z.object(shape).passthrough();
      }
      return z.record(z.string(), z.unknown());
    case "list":
      return field.items ? z.array(scalarSchema(field.items)) : z.array(z.unknown());
    case "enum":
      if (!field.values?.length) {
        throw new Error(`Enum field '${field.name}' requires at least one value.`);
      }
      return z.enum(field.values as [string, ...string[]]);
    case "context":
      return z.union([contextReferenceSchema, codeRefSchema]);
    case "dir":
      return directoryReferenceSchema;
    case "result":
      return field.resultType
        ? dextResultSchema.refine((value) => matchesResultAnnotation(value, field.resultType!), `Expected ${field.resultType}.`)
        : dextResultSchema;
  }
}

function scalarSchema(field: FieldDefinition): ZodType {
  if (field.acceptsRefs) {
    const reference = z.record(z.string(), z.unknown()).refine(isRef, "Invalid reference.");
    return z.union([z.string(), reference, z.array(reference)]);
  }
  const types = [field.type, ...(field.accepts ?? [])];
  const schemas = types.map((type) => scalarSchemaForType(field, type));
  const schema = schemas.length === 1 ? schemas[0]! : z.union(schemas as [ZodType, ZodType, ...ZodType[]]);
  return field.nullable ? schema.nullable() : schema;
}

function inputSchema(definition: CallableDefinition): ZodType {
  if (definition.id === "ui.show") return uiShowSchema;
  if (definition.id === "ui.render") return uiRenderArgumentsSchema;
  const shape: Record<string, ZodType> = {};
  for (const field of definition.input) {
    const scalar = scalarSchema(field);
    let schema = field.multiple ? z.union([scalar, z.array(scalar)]) : scalar;
    if (field.default !== undefined) {
      schema = schema.default(field.default);
    } else if (!field.required) {
      schema = schema.optional();
    }
    shape[field.name] = schema;
  }
  return z.object(shape).strict();
}

function outputSchema(output: CallableDefinition["output"]): ZodType {
  if (Object.hasOwn(operationResults, output.kind)) return operationResults[output.kind as keyof typeof operationResults];
  if (output.kind === "view") return uiViewResultSchema;
  // UI field metadata describes editor hints, including a dynamic answer map.
  // The executable contract must always use the strict result union instead.
  if (output.kind === "ui") return output.resultType
    ? uiResultSchema.refine((value) => matchesResultAnnotation(value, output.resultType!), `Expected ${output.resultType}.`)
    : uiResultSchema;
  if (output.fields) {
    const shape: Record<string, ZodType> = { kind: z.literal(output.kind) };
    for (const field of output.fields) {
      const scalar = scalarSchema(field);
      let schema = field.multiple ? z.array(scalar) : scalar;
      if (!field.required) schema = schema.optional();
      shape[field.name] = schema;
    }
    return z.object(shape).strict();
  }
  switch (output.kind) {
    case "ask":
      return askResultSchema;
    case "plan":
      return planResultSchema;
    case "agent":
      return agentResultSchema;
    case "template":
      return templateResultSchema;
    case "apply":
      return applyResultSchema;
    case "terminal":
      return terminalResultSchema;
    case "skill":
      return skillResultSchema;
    case "mcpRaw":
      return mcpRawResultSchema;
  }
  // A typed `mcp.<server>.<tool>` result always declares its fields, so the
  // branch above handles it; reaching here means a method declares an MCP kind
  // without the fields that give it meaning.
  throw new Error(`Output kind '${output.kind}' declares no result fields.`);
}

/** `resultType` narrows a contract to a named result. Only MCP typed results and
 * `ui.*` still carry one: a custom API is an ordinary TypeScript module whose
 * return value is a plain value, not a declared result annotation. */
function matchesResultAnnotation(value: { kind: string }, name: string): boolean {
  return value.kind === "ui" && "type" in value && typeof value.type === "string" && `Ui${value.type}Result`.toLowerCase() === name.toLowerCase();
}

/** The single output field every ax-backed repair signature uses. */
export const REPAIR_OUTPUT_FIELD = "structuredOutput";

/** Signature for the bounded, single-retry result repair predictor. It carries
 * the raw agent text plus zod diagnostics and produces the typed result object
 * the contract expects.
 *
 * The output field is deliberately opaque. Attaching the contract makes ax walk it and JSON.parse
 * the elements of every string-array leaf, so a contract that declares `list[str]` (or
 * `UiResult.selected`) rejects an answer that already satisfies it, and the repair can never
 * succeed. `ResultRepair` validates the answer with `contract.outputSchema` instead and hands that
 * diagnostic back to ax's own fixing loop. */
export function repairSignature(): AxSignature {
  return f()
    .input("agentOutput", z.string())
    .input("diagnostics", z.string())
    .output(REPAIR_OUTPUT_FIELD, z.unknown())
    .description("Convert a raw agent result and its validation diagnostics into the required Dext result.")
    .useStructured()
    .build();
}

export class AxAdapter {
  compile(definition: CallableDefinition): AxMethodContract {
    return this.compileOutput(definition, outputSchema(definition.output));
  }

  /**
   * Compiles a call whose output contract is supplied by the caller instead of
   * the definition. `template` uses this: the template file decides which fields
   * the model must return, so the CLI's native structured-output schema is the
   * template's field schema rather than a fixed built-in result.
   */
  compileOutput(definition: CallableDefinition, output: ZodType): AxMethodContract {
    const input = inputSchema(definition);
    const inputJsonSchema = z.toJSONSchema(input);
    const outputJsonSchema = z.toJSONSchema(output);
    // Ax hashes its own field metadata, which cannot contain recursive Zod
    // objects. Dext validates these values directly and keeps the JSON Schema
    // references in the executable contract.
    const signature = f()
      .input("invocationArguments", "$defs" in inputJsonSchema ? z.unknown() : input)
      .output("structuredOutput", "$defs" in outputJsonSchema ? z.unknown() : output)
      .description(definition.description)
      .useStructured()
      .build();
    return {
      methodId: definition.id,
      signature,
      inputSchema: input,
      outputSchema: output,
      inputJsonSchema,
      outputJsonSchema
    };
  }

  validateInput(contract: AxMethodContract, value: Record<string, InvocationValue>): void {
    if (contract.methodId === "ui.render" || contract.methodId === "ui.show") {
      const parsed = contract.inputSchema.safeParse(value);
      if (!parsed.success) {
        throw new Error(formatDiagnostics(parsed.error, {
          formatPath: (path) => path.reduce<string>((prefix, key) =>
            typeof key === "number" ? `${prefix}[${key}]` : prefix ? `${prefix}.${String(key)}` : String(key), ""),
          // A bounded UI path can exceed the general diagnostic cap by itself.
          maxChars: 1024
        }));
      }
      return;
    }
    contract.inputSchema.parse(value);
  }

  /** Non-throwing validation for callers that report diagnostics instead of
   * raising (the old interpreter). The returned result copies the existing
   * validateOutput semantics, including the builtin-result narrowing. */
  inspectOutput(contract: AxMethodContract, result: unknown):
    | { success: true; data: DextResult }
    | { success: false; diagnostics: string } {
    const parsed = contract.outputSchema.safeParse(result);
    if (!parsed.success) return { success: false, diagnostics: formatDiagnostics(parsed.error) };
    const builtin = dextResultSchema.safeParse(parsed.data);
    return { success: true, data: (builtin.success ? builtin.data : parsed.data) as DextResult };
  }

  validateOutput(contract: AxMethodContract, result: DextResult): DextResult {
    const inspected = this.inspectOutput(contract, result);
    if (!inspected.success) throw new Error(inspected.diagnostics);
    return inspected.data;
  }
}
