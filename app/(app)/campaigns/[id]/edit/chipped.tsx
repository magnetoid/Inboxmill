import { useT } from "@/components/i18n";
import { CHIP } from "./field-node";
import { FIELD, fieldName } from "./fields";

/** A line of text with its personal fields as labels. */
export function Chipped({ text }: { text: string }) {
  const t = useT();
  const tags = text.match(FIELD) ?? [];
  return text.split(FIELD).map((words, i) => (
    <span key={i}>
      {words}
      {tags[i] && <span className={CHIP} title={tags[i]}>{fieldName(t, tags[i])}</span>}
    </span>
  ));
}
