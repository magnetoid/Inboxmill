import { Badge } from "./ui";

/** Marks example numbers on parts of the app that are not built yet. */
export function PreviewMark() {
  return (
    <span title="Example numbers. This part is not built yet." className="cursor-help">
      <Badge tone="wheat">Preview</Badge>
    </span>
  );
}
