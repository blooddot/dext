import { describe, expect, it } from "vitest";
import { fileReferenceChipDescriptor, FileReferenceChip } from "../src/shared/ui/components/content/fileReferenceChip.js";
import { htmlUiAdapter } from "../src/shared/ui/rendering/htmlUiAdapter.js";

describe("Shared file reference chip", () => {
  it("uses the same visible and accessible labels for Chat and Code", () => {
    expect(fileReferenceChipDescriptor("review.ts 3-4", "src/review.ts#L3,1-L4,2"))
      .toEqual({
        label: "review.ts 3-4",
        title: "src/review.ts#L3,1-L4,2",
        openLabel: "Open review.ts 3-4",
        removeLabel: "Remove review.ts 3-4"
      });
  });

  it("escapes the history reference and only offers removal for editable input", () => {
    const descriptor = fileReferenceChipDescriptor("<file>.ts", 'src/a&b/"file".ts');
    const history = FileReferenceChip(htmlUiAdapter, descriptor, { reference: descriptor.title });
    const input = FileReferenceChip(htmlUiAdapter, descriptor, { removable: true });

    expect(history.chip.html).toContain('data-open-file-reference="src/a&amp;b/&quot;file&quot;.ts"');
    expect(history.chip.html).toContain('aria-label="Open &lt;file&gt;.ts"');
    expect(history.chip.html).not.toContain("attachment-remove");
    expect(input.chip.html).not.toContain("data-open-file-reference");
    expect(input.chip.html).toContain('aria-label="Remove &lt;file&gt;.ts"');
  });
});
