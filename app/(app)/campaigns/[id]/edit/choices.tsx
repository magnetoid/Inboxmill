"use client";

import { useDraggable } from "@dnd-kit/core";
import { Bookmark } from "lucide-react";
import { useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";
import { SECTIONS, type Section } from "@/lib/email/designs";
import { GROUPS, useBuilder, type Kind } from "./builder";
import { blockMeta, localBlocks } from "./blank";
import { Mini } from "./look";

const tile = "flex min-h-9 w-full items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-left text-[13px] font-medium leading-tight hover:border-blue hover:text-blue";
const heading = "mb-1.5 text-xs font-medium text-muted";

/** Everything that can be put in the email. In the side panel it can be dragged too. */
export function Choices({ onPick, drag = false }: { onPick: (kind: Kind) => void; drag?: boolean }) {
  const t = useT();
  const { kinds, page, onSaved } = useBuilder();
  const grouped = GROUPS.flatMap(([, list]) => list);
  const rest: (typeof GROUPS)[number] = [m("More"), kinds.filter((k) => !grouped.includes(k))];
  const groups = [GROUPS[0], rest, GROUPS[1]].map(([name, list]): (typeof GROUPS)[number] => [name, list.filter((k) => kinds.includes(k))]);
  return (
    <div className="space-y-4">
      {groups.map(([name, list]) =>
        list.length ? (
          <div key={name}>
            <p className={heading}>{t(name)}</p>
            <div className="grid grid-cols-2 gap-1.5">
              {list.map((k) => {
                const [label, Icon] = blockMeta[k];
                const inner = <><Icon size={15} className="shrink-0" /> <span className="min-w-0 hyphens-auto break-words">{t(label)}</span></>;
                return drag ? <Draggable key={k} kind={k} onPick={onPick} className={tile}>{inner}</Draggable> : <button key={k} type="button" onClick={() => onPick(k)} className={tile}>{inner}</button>;
              })}
            </div>
          </div>
        ) : null,
      )}
      <div>
        <p className={heading}>{t("Ready sections")}</p>
        <div className="grid grid-cols-2 gap-1.5">
          {SECTIONS.map((s) => {
            const kind: Kind = `section:${s.id}`;
            return drag ? (
              <Draggable key={s.id} kind={kind} onPick={onPick} className="overflow-hidden rounded-lg border border-line bg-surface text-left text-xs font-medium hover:border-blue hover:text-blue">
                <Picture s={s} />
                <span className="block border-t border-line px-2 py-1.5">{t(s.name)}</span>
              </Draggable>
            ) : (
              <button key={s.id} type="button" onClick={() => onPick(kind)} className={tile}>{t(s.name)}</button>
            );
          })}
        </div>
      </div>
      {drag && !page && onSaved && (
        <button type="button" onClick={onSaved} className={`${tile} border-dashed`}>
          <Bookmark size={15} /> {t("Saved blocks")}
        </button>
      )}
    </div>
  );
}

function Picture({ s }: { s: Section }) {
  const t = useT();
  const { theme } = useBuilder();
  return <Mini blocks={localBlocks(t, s.blocks)} theme={theme} width={130} height={80} base={s.id === "news" ? 600 : 460} />;
}

function Draggable({ kind, onPick, className, children }: { kind: Kind; onPick: (kind: Kind) => void; className: string; children: React.ReactNode }) {
  const { setNodeRef, listeners } = useDraggable({ id: `new:${kind}` });
  return (
    <button ref={setNodeRef} {...listeners} type="button" onClick={() => onPick(kind)} className={`touch-manipulation ${className}`}>
      {children}
    </button>
  );
}
