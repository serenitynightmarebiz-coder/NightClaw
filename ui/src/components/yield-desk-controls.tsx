import type { JSX } from "@solidjs/web";
import { Show, createSignal, onSettled } from "solid-js";
import type { GatewayBrowserClient } from "../api/gateway.ts";
import { registerDesktopEnglish } from "../i18n/locales/en-desktop.ts";
import { registerEnglishCatalog, t } from "../lib/reactive/i18n.ts";

registerEnglishCatalog(registerDesktopEnglish);

type DeskState = {
  enabled?: boolean;
  manualYield?: boolean;
  ownerPresent?: boolean;
  updatedAt?: number;
  checkpoint?: {
    intendedAction: string;
    target?: string;
    writtenAt?: number;
  };
};

export function YieldDeskControls(props: { client: GatewayBrowserClient | null }): JSX.Element {
  const [state, setState] = createSignal<DeskState | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [unavailable, setUnavailable] = createSignal(false);
  const refresh = async () => {
    const client = props.client;
    if (!client) {
      return;
    }
    try {
      setState(await client.request<DeskState>("nightclaw.yield.status", {}));
      setUnavailable(false);
    } catch {
      setUnavailable(true);
    }
  };
  const send = async (method: "nightclaw.yield" | "nightclaw.resume") => {
    const client = props.client;
    if (!client || busy()) {
      return;
    }
    setBusy(true);
    try {
      setState(await client.request<DeskState>(method, {}));
      setUnavailable(false);
    } catch {
      setUnavailable(true);
    } finally {
      setBusy(false);
    }
  };
  onSettled(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5_000);
    return () => clearInterval(timer);
  });
  const yielded = () => state()?.manualYield === true || state()?.ownerPresent === true;
  return (
    <Show when={props.client && !unavailable()}>
      <div
        class="yield-desk-controls"
        role="group"
        aria-label={t("desktop.yieldDesk")}
        title={state()?.checkpoint?.intendedAction}
      >
        <style>{`
          .yield-desk-controls { display: inline-flex; align-items: center; gap: 4px; }
          .yield-desk-controls button { font: inherit; font-size: 12px; padding: 4px 8px; border-radius: 6px; cursor: pointer; border: 1px solid var(--border, rgba(127,127,127,.35)); background: transparent; color: inherit; }
          .yield-desk-controls button:disabled { opacity: .55; cursor: default; }
          .yield-desk-controls__status { font-size: 12px; opacity: .75; }
        `}</style>
        <Show when={yielded()}>
          <span class="yield-desk-controls__status" role="status">
            {t("desktop.deskYielded")}
          </span>
        </Show>
        <Show
          when={!yielded()}
          fallback={
            <button type="button" disabled={busy()} onClick={() => void send("nightclaw.resume")}>
              {t("desktop.resumeDesk")}
            </button>
          }
        >
          <button type="button" disabled={busy()} onClick={() => void send("nightclaw.yield")}>
            {t("desktop.yieldDesk")}
          </button>
        </Show>
      </div>
    </Show>
  );
}
