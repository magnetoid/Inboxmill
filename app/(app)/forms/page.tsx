import { FlaskConical, Plus } from "lucide-react";
import { Badge, Button, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { forms, int } from "@/lib/data";

const statusTone: Record<string, Tone> = { Live: "leaf", Paused: "wheat", Draft: "grey" };

function FormPreview({ type }: { type: string }) {
  // tiny wireframe of where the form sits on the shop page
  const page = "h-14 w-20 rounded-md border border-line bg-mist relative overflow-hidden shrink-0";
  if (type === "Popup" || type === "Multi-step quiz")
    return (
      <div className={page} aria-hidden="true">
        <div className="absolute inset-0 bg-ink/15" />
        <div className="absolute left-1/2 top-1/2 h-8 w-11 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-surface">
          <div className="mx-auto mt-5 h-1.5 w-7 rounded-full bg-blue" />
        </div>
      </div>
    );
  if (type === "Wheel of fortune")
    return (
      <div className={page} aria-hidden="true">
        <div
          className="absolute left-2 top-1/2 h-9 w-9 -translate-y-1/2 rounded-full"
          style={{ background: "conic-gradient(#2347e6 0 25%, #e9a93a 0 50%, #1f8a5b 0 75%, #d8452f 0)" }}
        />
      </div>
    );
  if (type === "SMS signup bar")
    return (
      <div className={page} aria-hidden="true">
        <div className="h-2.5 w-full bg-blue" />
      </div>
    );
  return (
    <div className={page} aria-hidden="true">
      <div className="absolute inset-x-2 bottom-2 flex gap-1">
        <div className="h-2 flex-1 rounded-sm bg-surface" />
        <div className="h-2 w-4 rounded-sm bg-blue" />
      </div>
    </div>
  );
}

export default function Forms() {
  return (
    <>
      <PageHeader
        preview
        title="Forms"
        lead="Popups, wheels, quizzes and signup boxes that turn shop visitors into contacts."
        actions={
          <Button>
            <Plus size={15} /> New form
          </Button>
        }
      />
      <Panel flush>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px]">
            <thead>
              <tr className="border-b border-line">
                <th className={th}>Form</th>
                <th className={th}>Status</th>
                <th className={th}>Shown</th>
                <th className={`${th} text-right`}>Views</th>
                <th className={`${th} text-right`}>Signups</th>
                <th className={`${th} text-right`}>Signup rate</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {forms.map((f) => (
                <tr key={f.name} className="hover:bg-mist/50">
                  <td className={td}>
                    <div className="flex items-center gap-3">
                      <FormPreview type={f.type} />
                      <div>
                        <p className="font-medium">{f.name}</p>
                        <p className="text-xs text-muted">{f.type}</p>
                        {f.note && (
                          <p className="mt-0.5 flex items-center gap-1 text-xs text-blue">
                            <FlaskConical size={12} /> {f.note}
                          </p>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className={td}>
                    <Badge tone={statusTone[f.status]}>{f.status}</Badge>
                  </td>
                  <td className={`${td} text-[13px] text-muted`}>{f.where}</td>
                  <td className={`${td} num text-right`}>{f.views ? int(f.views) : "–"}</td>
                  <td className={`${td} num text-right`}>{f.signups ? int(f.signups) : "–"}</td>
                  <td className={`${td} num text-right font-medium`}>{f.views ? `${((f.signups / f.views) * 100).toFixed(1)}%` : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}
