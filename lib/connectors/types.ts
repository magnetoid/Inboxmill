export type ConnectorField = { name: string; label: string; secret?: boolean; placeholder?: string; help?: string; max?: number };

export type VerifyResult = { ok: true; config?: Record<string, unknown>; state?: Record<string, unknown> } | { ok: false; error: string };

/** An outside service Inboxmill can be connected to. */
export type ConnectorDef = {
  id: string;
  /** What it is used for. One connection is active for each kind. */
  kind: string;
  label: string;
  /** The heading it stands under in Settings. */
  group: string;
  detail: string;
  /** Set when the service has its own panel in Settings; the id of that panel. Otherwise the fields below make the dialog. */
  panel?: string;
  /** Exactly one field is the secret. */
  fields?: ConnectorField[];
  /** Asks the service whether these values work, before they are saved. */
  verify?(config: Record<string, string>, secret: string): Promise<VerifyResult>;
};
