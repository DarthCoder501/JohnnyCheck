import { ENABLED_DEFAULT, STORAGE_KEYS } from "../../shared/src/contract";
import { extensionApi } from "./browser-api";

export interface SyncArea {
  get(key: string): Promise<{ [key: string]: unknown }>;
  set(items: { [key: string]: unknown }): Promise<void>;
}

export async function readEnabled(area: SyncArea): Promise<boolean> {
  const stored = await area.get(STORAGE_KEYS.enabled);
  const value = stored[STORAGE_KEYS.enabled];
  return typeof value === "boolean" ? value : ENABLED_DEFAULT;
}

export function bindPopup(doc: Document, area: SyncArea): Promise<void> {
  const box = doc.querySelector<HTMLInputElement>("input[type='checkbox']");
  if (box === null) return Promise.resolve();
  let touched = false;
  box.addEventListener("change", () => {
    touched = true;
    void area.set({ [STORAGE_KEYS.enabled]: box.checked });
  });
  return readEnabled(area).then((on) => {
    if (!touched) box.checked = on;
  });
}

const page = globalThis.document;
const api = extensionApi();
if (page !== undefined && api?.storage?.sync !== undefined) {
  void bindPopup(page, api.storage.sync);
}
