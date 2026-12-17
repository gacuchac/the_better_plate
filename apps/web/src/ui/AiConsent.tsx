import { useEffect, useState } from "react";
import type { AiProvider } from "@betterplate/contracts";
import { track } from "../activity.ts";
import { onAiConsentNeeded } from "../api.ts";
import { useT } from "../i18n.ts";
import { Sheet } from "./common.tsx";

export const AI_PROVIDER_NAMES: Record<AiProvider, string> = { anthropic: "Anthropic", openai: "OpenAI" };
const PRIVACY_PAGES: Record<AiProvider, string> = {
  anthropic: "https://www.anthropic.com/legal/privacy",
  openai: "https://openai.com/policies/privacy-policy/",
};

interface Ask {
  provider: AiProvider;
  answer: (yes: boolean) => void;
}

/**
 * The question asked before anything is sent to an AI provider for the first time (App Store 5.1.2).
 * Any AI call the server refuses for want of consent waits here, then goes on if the person allows it.
 */
export function AiConsent() {
  const t = useT();
  const [ask, setAsk] = useState<Ask | null>(null);

  useEffect(() => {
    onAiConsentNeeded((provider) => new Promise<boolean>((answer) => setAsk({ provider, answer })));
    return () => onAiConsentNeeded(null);
  }, []);

  if (!ask) return null;
  const name = AI_PROVIDER_NAMES[ask.provider];
  const reply = (yes: boolean) => {
    if (yes) track("Allowed an AI provider");
    ask.answer(yes);
    setAsk(null);
  };

  return (
    <Sheet title={t("aiConsent.title", { provider: name })} onClose={() => reply(false)}>
      <div data-testid="ai-consent">
        <p>{t("aiConsent.what", { provider: name })}</p>
        <p className="hint">{t("aiConsent.how", { provider: name })}</p>
        <p className="hint">
          <a href={PRIVACY_PAGES[ask.provider]} target="_blank" rel="noreferrer">
            {t("aiConsent.policy", { provider: name })}
          </a>
        </p>
        <div className="sheet-actions">
          <button type="button" className="btn-primary" onClick={() => reply(true)}>
            {t("aiConsent.allow")}
          </button>
          <button type="button" className="btn-secondary" onClick={() => reply(false)}>
            {t("aiConsent.notNow")}
          </button>
        </div>
        <p className="fine">{t("aiConsent.change")}</p>
      </div>
    </Sheet>
  );
}
