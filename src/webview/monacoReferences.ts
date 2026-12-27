import type * as Monaco from "monaco-editor";
import { atReferenceOccurrences, contextReferenceOccurrences, contextReferenceLabel, type ContextReferenceOccurrence } from "../features/workspace/domain/fileReference.js";

export interface ProjectedReference {
  viewFrom: number;
  viewTo: number;
  comma?: number;
  sourceFrom: number;
  sourceTo: number;
  reference: ContextReferenceOccurrence;
}

/** One BMP character per reference makes native selections, multi-cursor edits
 * and undo atomic. The dictionary lives as long as the model's undo history.
 * Only serialized text leaves the editor. No private markers are persisted. */
export class ReferenceProjection {
  /** Real TypeScript calls stay in the model, so all language-service offsets remain valid. */
  structured: ProjectedReference[] = [];
  private readonly values = new Map<string, string>();
  private readonly tokens = new Map<string, string>();
  private next = 0xe100;

  reset(): void { this.structured = []; this.values.clear(); this.tokens.clear(); this.next = 0xe100; }

  private literal(text: string, source: string): string {
    return Array.from(text, character => {
      if (!this.values.has(character)) return character;
      const key = `literal:${character}`;
      let token = this.tokens.get(key);
      if (!token) {
        while (this.next <= 0xf8ff && source.includes(String.fromCharCode(this.next))) this.next++;
        if (this.next > 0xf8ff) throw new Error("Too many distinct reference tokens in this draft.");
        token = String.fromCharCode(this.next++); this.values.set(token, character); this.tokens.set(key, token);
      }
      return token;
    }).join("");
  }

  encode(source: string): string {
    const refs = contextReferenceOccurrences(source);
    let result = "", from = 0;
    for (const ref of refs) {
      result += this.literal(source.slice(from, ref.start), source);
      let token = this.tokens.get(ref.expression);
      if (!token) {
        while (this.next <= 0xf8ff && source.includes(String.fromCharCode(this.next))) this.next++;
        if (this.next <= 0xf8ff) {
          token = String.fromCharCode(this.next++);
          this.values.set(token, ref.expression);
          this.tokens.set(ref.expression, token);
        }
      }
      result += token ?? ref.expression;
      from = ref.end;
    }
    return result + this.literal(source.slice(from), source);
  }

  decode(view: string): string {
    if (!this.values.size) return view;
    return view.replace(/[\ue100-\uf8ff]/g, token => this.values.get(token) ?? token);
  }

  /** Native edits can remove either separator around an atomic chip. Restore
   * only boundaries the plain-text parser would lose, outside edit offsets. */
  serialize(view: string): string {
    if (!this.values.size) return view;
    return view.replace(/[\ue100-\uf8ff]/g, (token: string, offset: number) => {
      const expression = this.values.get(token) ?? token;
      const before = view[offset - 1];
      const after = view[offset + 1];
      if (expression.startsWith("```")) {
        // Keep a fenced chip on its own lines even when typed into prose.
        const prefix = before && before !== "\n" && !this.values.get(before)?.endsWith("\n") ? "\n" : "";
        const suffix = after && after !== "\n" && !expression.endsWith("\n") ? "\n" : "";
        return prefix + expression + suffix;
      }
      if (!expression.startsWith("@")) return expression;
      const prefix = before && /\S/.test(before) && !atReferenceOccurrences(before + expression).length;
      const suffix = after && /\S/.test(after) && (this.values.get(after)?.startsWith("@")
        || atReferenceOccurrences(expression + after)[0]?.expression !== expression);
      return (prefix ? " " : "") + expression + (suffix ? " " : "");
    });
  }

  toSource(view: string, offset: number): number {
    return this.decode(view.slice(0, offset)).length;
  }

  toView(view: string, offset: number, affinity: "left" | "right" = "left"): number {
    let source = 0;
    for (let i = 0; i < view.length; i++) {
      const length = (this.values.get(view[i]!) ?? view[i]!).length;
      if (offset === source) return i;
      if (offset < source + length) return affinity === "right" ? i + 1 : i;
      source += length;
    }
    return view.length;
  }

  references(view: string): ProjectedReference[] {
    const result: ProjectedReference[] = [...this.structured];
    if (!this.values.size) return result;
    let source = 0;
    for (let i = 0; i < view.length; i++) {
      const expression = this.values.get(view[i]!);
      if (expression) {
        const reference = contextReferenceOccurrences(expression)[0];
        if (reference) result.push({ viewFrom: i, viewTo: i + 1, sourceFrom: source, sourceTo: source + expression.length,
          reference: { ...reference, start: source, end: source + expression.length } });
      }
      source += expression?.length ?? 1;
    }
    return result.sort((a, b) => a.viewFrom - b.viewFrom);
  }
}

export function referenceDecorations(projection: ReferenceProjection, model: Monaco.editor.ITextModel, columns = 20): Monaco.editor.IModelDeltaDecoration[] {
  return projection.references(model.getValue()).map((ref, index) => {
    const from = model.getPositionAt(ref.viewFrom), to = model.getPositionAt(ref.viewTo);
    const full = contextReferenceLabel(ref.reference);
    // The hover exposes the full path or snapshot behind the bounded label.
    const characters = Array.from(full), width = (character: string) => character.codePointAt(0)! > 255 ? 2 : 1;
    const take = (values: string[], maximum: number) => { let total = 0; return values.filter(character => (total += width(character)) <= maximum); };
    // Keep the range and diff side together when abbreviating a long file name.
    const suffix = ref.reference.label && / \d+(?:-\d+)? \((?:before|after)\)$/.exec(full)?.[0];
    const output = ref.reference.kind === "output";
    const limit = Math.min(columns, suffix || output ? 30 : 20);
    const half = Math.max(1, Math.floor((limit - 2) / 2));
    const tail = output ? 0 : Math.min(limit - 3, Math.max(half, suffix?.length ?? 0));
    const label = characters.reduce((sum, character) => sum + width(character), 0) > limit
      ? take(characters, limit - 2 - tail).join("") + "…" + take([...characters].reverse(), tail).reverse().join("") : full;
    return { range: { startLineNumber: from.lineNumber, startColumn: from.column, endLineNumber: to.lineNumber, endColumn: to.column },
      options: { description: "dext-reference", inlineClassName: "dext-ref-source", inlineClassNameAffectsLetterSpacing: true,
        stickiness: 1, hoverMessage: { value: ref.reference.snapshot?.content ?? (ref.reference.label ? ref.reference.expression : ref.reference.payload) },
        before: { content: ` ${label} × `.replaceAll(" ", "\u00a0"), inlineClassName: `dext-ref-chip ref-open-${index}`, cursorStops: 3 },
        // Monaco can omit the caret when an inline decoration ends at EOL and
        // only has injected content before its (hidden) source character.
        // Keep a zero-width trailing anchor so the caret remains paintable
        // without adding a separator to the persisted source.
        after: { content: "\u200b", inlineClassName: "dext-ref-cursor-anchor", cursorStops: 3 } } };
  });
}
