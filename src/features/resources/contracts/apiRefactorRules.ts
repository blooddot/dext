/** The generator and the checker's repair diagnostics use the same extraction rules. */
export const API_REFACTOR_RULES = {
  order: "Keep expressions at their original evaluation sites. Do not hoist inline arguments into temporaries, regroup bindings or introduce destructuring.",
  inputs: "Use named synchronous functions with plain parameters. Pass existing local values or literals, without defaults, rest, spread or optional calls.",
  value: "For a value, use a single return expression. A top-level validator may also use 'const x = expr; if (bad) throw error; return x;' with one or more throw guards. Call it as 'const out = validate(input);' using earlier constants in the same block or literals.",
  nested: "Prefer top-level helpers. A nested helper must return one expression, take no arguments and be used once as a direct const initializer in the same top-level function body.",
  statement: "Extract standalone checks without moving early returns out of the caller. A sequence ending in return can move to a helper called directly at the return site.",
  sensitive: "Keep mutations, this, arguments, eval and closures in place. Leave complex report objects inline if extraction would require changing their inputs.",
  async: "Keep async and await boundaries. Merge identical async wrappers only when they directly return one forwarded call with the same options."
};
