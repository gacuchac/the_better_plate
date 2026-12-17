import { useAiSettings } from "./Companion.tsx";
import { imageUrl } from "../api.ts";
import { useEffect, useMemo, useState } from "react";
import { calculateRecipe, type FoodRecord } from "@betterplate/nutrition";
import { ApiRequestError, api } from "../api.ts";
import { storageInfo, type LocalRecipe } from "../localdb.ts";
import type { SyncStatus } from "../sync.ts";
import { useApp, useSyncStatus } from "../store.tsx";
import { localDate, formatDay } from "../meals.ts";
import { CommunityBlocks } from "./Community.tsx";
import { downloadJson, EmptyState, navigate, Sheet } from "./common.tsx";
import { Icon } from "./icons.tsx";
import { Today } from "./Today.tsx";
import { EnglishNamesNote, NotInCatalog, searchFoods } from "./FoodPicker.tsx";
import { LanguagePicker } from "./LanguagePicker.tsx";
import { GoalsSection, PeriodTotals } from "./Goals.tsx";
import { WaterToday } from "./Water.tsx";
import { dateLocale, formatQty, nutrientName, t as translate, useT, type MessageKey } from "../i18n.ts";
import { AuthImg } from "./AuthImg.tsx";

const STATE_LABEL: Record<LocalRecipe["state"], MessageKey> = {
  synced: "sync.synced",
  pending: "sync.savedLocal",
  conflict: "sync.attention",
  rejected: "sync.attention",
};

const SYNC_WORDS: Record<SyncStatus, MessageKey> = {
  "saved-local": "sync.savedLocal",
  syncing: "sync.syncing",
  synced: "sync.synced",
  attention: "sync.attention",
  offline: "sync.offline",
  "signed-out": "sync.signIn",
};

function greeting(d = new Date()) {
  const h = d.getHours();
  return translate(h < 12 ? "kitchen.morning" : h < 18 ? "kitchen.afternoon" : "kitchen.evening");
}

/** Home: today first (the plan, logging, the week), then what to cook. Recipes live in Kitchen. */
export function Home() {
  const { recipes, catalog, account, plans, logs, preferences, kitchenLoaded } = useApp();
  // Asked until the person answers (any answer, including "I'd rather not say").
  const askAllergies = kitchenLoaded && account && !preferences.some((p) => p.id === account.id);
  const t = useT();
  const today = localDate();
  const planned = plans.filter((p) => p.body.date === today).length;
  const eaten = logs.filter((l) => l.body.localDate === today).length;
  const count = (n: number) => t("kitchen.meals", { n });
  return (
    <div className="screen">
      <header className="home-head">
        <div>
          <p className="eyebrow">{formatDay(today, { weekday: "long", day: "numeric", month: "long" })}</p>
          <h1 className="greeting">
            {greeting()}
            {account?.displayName ? `, ${account.displayName.split(" ")[0]}` : ""}
          </h1>
        </div>
      </header>

      <Today />

      {askAllergies && (
        <a className="card ask-card" href="#/preferences" data-testid="allergy-prompt">
          <strong>{t("prefs.askTitle")}</strong>
          <span className="hint" style={{ margin: 0 }}>{t("prefs.askBody")}</span>
        </a>
      )}

      <p className="catalog-status" data-testid="catalog-status">
        {catalog.status === "ready"
          ? t(catalog.offline ? "kitchen.catalogOffline" : "kitchen.catalog", { n: catalog.bundle.foodCount })
          : catalog.status === "loading"
            ? t("kitchen.catalogLoading")
            : t("catalog.unavailable")}
      </p>
    </div>
  );
}

/** Kitchen: every recipe this person can open (their own and their groups'), plus the shopping list and the food lookup. */
export function Kitchen() {
  const { recipes, favorites } = useApp();
  const t = useT();
  const [query, setQuery] = useState("");
  const q = query.trim().toLocaleLowerCase();
  // Favorites first, then the rest in their usual order.
  const sorted = useMemo(() => [...recipes.filter((r) => favorites.has(r.id)), ...recipes.filter((r) => !favorites.has(r.id))], [recipes, favorites]);
  const shown = q ? sorted.filter((r) => r.body.title.toLocaleLowerCase().includes(q)) : sorted;
  return (
    <div className="screen">
      <header className="kitchen-head">
        <div>
          <p className="eyebrow">{t("nav.kitchen")}</p>
          <h1>{t("kitchen.yourRecipes")}</h1>
        </div>
        <button type="button" className="btn-primary" onClick={() => navigate(`/recipe/${crypto.randomUUID()}`)}>
          <Icon name="plus" /> {t("kitchen.newRecipe")}
        </button>
      </header>
      <nav className="kitchen-tools" aria-label={t("nav.kitchen")}>
        <a className="btn-soft" href="#/shopping" data-testid="shopping-link">
          <Icon name="basket" size={18} /> {t("shop.title")}
        </a>
        <a className="btn-soft" href="#/explore" data-testid="explore-link">
          <Icon name="search" size={18} /> {t("kitchen.lookUpFood")}
        </a>
      </nav>
      {recipes.length === 0 ? (
        <EmptyState title={t("kitchen.emptyTitle")}>
          <p>{t("kitchen.emptyBody")}</p>
        </EmptyState>
      ) : (
        <>
          {recipes.length > 5 && (
            <>
              <label htmlFor="recipe-search" className="sr-only">
                {t("kitchen.searchRecipes")}
              </label>
              <input id="recipe-search" type="search" className="recipe-search" placeholder={t("kitchen.searchRecipes")} value={query} onChange={(e) => setQuery(e.target.value)} />
            </>
          )}
          {shown.length === 0 ? (
            <p className="hint">{t("kitchen.noMatch", { q: query.trim() })}</p>
          ) : (
            <ul className="recipe-list" aria-label={t("kitchen.yourRecipes")}>
              {shown.map((r) => (
                <RecipeCard key={r.id} recipe={r} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function RecipeCard({ recipe }: { recipe: LocalRecipe }) {
  const { catalog, groups } = useApp();
  const t = useT();
  const energy = useMemo(() => {
    if (catalog.status !== "ready") return null;
    const n = calculateRecipe(recipe.body, catalog.foods, catalog.bundle.nutrients);
    return n.perServing.find((t) => t.key === "energy_kcal") ?? null;
  }, [recipe.body, catalog]);
  const servings = t("common.servings", { n: recipe.body.servings });
  return (
    <li>
      <a className="recipe-card" href={`#/recipe/${recipe.id}`} data-testid="recipe-card">
        {recipe.body.image ? (
          <AuthImg className="monogram recipe-thumb" src={imageUrl(recipe.body.image.id)} alt="" loading="lazy" />
        ) : (
          <span className="monogram" aria-hidden="true">
            {recipe.body.title.trim().charAt(0).toUpperCase() || "?"}
          </span>
        )}
        <span className="recipe-title">{recipe.body.title}</span>
        <span className="recipe-meta">
          {servings}
          {energy && energy.amount !== null ? ` · ${t("kitchen.kcalEach", { amount: formatQty(energy.amount, "kcal") })}` : ""}
        </span>
        <span className={`state state-${recipe.state}`}>{t(STATE_LABEL[recipe.state])}</span>
        {recipe.groupId && (
          <span className="recipe-group" data-testid="group-recipe-tag">
            <Icon name="people" size={14} /> {groups?.find((g) => g.id === recipe.groupId)?.name ?? t("groups.groupRecipe")}
          </span>
        )}
      </a>
    </li>
  );
}

export function Explore() {
  const { catalog } = useApp();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<FoodRecord | null>(null);
  const t = useT();
  if (catalog.status !== "ready") return <EmptyState title={t("catalog.notReady")}>{catalog.status === "unavailable" ? t("catalog.unavailable") : t("common.loading")}</EmptyState>;
  const results = searchFoods(catalog.foods, query, 50);
  const defs = catalog.bundle.nutrients;
  return (
    <div className="screen">
      <header className="screen-head">
        <div>
          <p className="eyebrow">{t("nav.explore")}</p>
          <h1>{t("explore.title")}</h1>
        </div>
      </header>
      <label htmlFor="explore-search" className="sr-only">
        {t("food.search")}
      </label>
      <input id="explore-search" type="search" placeholder={t("food.explorePlaceholder")} value={query} onChange={(e) => setQuery(e.target.value)} />
      <p className="hint">
        {t("explore.hint", { n: catalog.bundle.foodCount })} <EnglishNamesNote />
      </p>
      <ul className="food-results">
        {results.map((f) => (
          <li key={f.id}>
            <button type="button" onClick={() => setOpen(f)}>
              <span>{f.description}</span>
              <small>{f.category}</small>
            </button>
          </li>
        ))}
      </ul>
      {results.length === 0 && <NotInCatalog />}
      {open && (
        <Sheet title={open.description} onClose={() => setOpen(null)}>
          <p className="hint">{t("explore.per100")}</p>
          <ul className="nutrient-list">
            {defs.map((d) => (
              <li key={d.key} className="nutrient-row static">
                <span className="nutrient-name">{nutrientName(d.key, d.name)}</span>
                <span className={`nutrient-value ${open.nutrientsPer100g[d.key] === undefined ? "status-unknown" : ""}`}>
                  {formatQty(open.nutrientsPer100g[d.key] ?? null, d.unit)}
                </span>
              </li>
            ))}
          </ul>
          {open.portions.length > 0 && <p className="hint">{t("explore.portions", { list: open.portions.map((p) => `${p.label} = ${p.gramWeight} g`).join("; ") })}</p>}
          <p className="fine">
            {t("explore.source")}{" "}
            <a href={open.source.url} target="_blank" rel="noopener noreferrer">
              {open.source.publisher}, {open.source.dataset}
            </a>
            {t("explore.retrieved", { date: open.source.retrievedAt.slice(0, 10) })} <span lang="en">{open.source.license}</span>
          </p>
        </Sheet>
      )}
    </div>
  );
}

export function You() {
  const { account, acting, engine, signOut, online, groups, profiles } = useApp();
  const ai = useAiSettings(account?.id, online);
  const t = useT();
  const status = useSyncStatus(engine);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [storage, setStorage] = useState<Awaited<ReturnType<typeof storageInfo>> | null>(null);
  useEffect(() => void storageInfo().then(setStorage), []);

  async function exportUnsynced() {
    if (!engine) return;
    downloadJson(await engine.exportUnsynced(), "better-plate-unsynced");
  }

  async function exportAll() {
    setNote(null);
    try {
      downloadJson(await api.exportData(), "better-plate-export");
    } catch (err) {
      setNote(err instanceof ApiRequestError ? err.message : t("you.exportOffline"));
    }
  }

  async function deleteAccount() {
    if (!confirm(t("you.deleteConfirm"))) return;
    setBusy(true);
    try {
      await api.deleteAccount();
      await signOut();
    } catch (err) {
      setNote(err instanceof ApiRequestError ? err.message : t("you.deleteOffline"));
      setBusy(false);
    }
  }

  const who = account?.displayName?.trim() || account?.email || "";
  const initial = (who.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();
  const storageText = `${storage?.usage != null ? `${t("you.mbUsed", { mb: (storage.usage / 1_000_000).toLocaleString(dateLocale(), { maximumFractionDigits: 1, minimumFractionDigits: 1 }) })} ` : ""}${storage?.persisted ? t("you.persisted") : t("you.notPersisted")}`;
  const syncText = `${t(!online ? "sync.offline" : SYNC_WORDS[status])}${engine?.lastSyncedAt ? `, ${t("you.lastChecked", { time: new Date(engine.lastSyncedAt).toLocaleTimeString(dateLocale()) })}` : ""}`;

  useEffect(() => {
    if (location.hash === "#/goals" || location.hash === "#/targets") document.getElementById("goals")?.scrollIntoView({ behavior: "auto" });
  }, []);

  return (
    <div className="screen">
      <header className="profile-card" data-testid="profile-card">
        <span className="avatar" aria-hidden="true">{initial}</span>
        <div className="profile-text">
          <p className="eyebrow">{t("nav.you")}</p>
          <h1 data-private>{account?.displayName?.trim() || t("you.title")}</h1>
          <p className="profile-email" data-testid="account-email" data-private>
            {account?.email}
          </p>
        </div>
      </header>

      <GoalsSection />

      <WaterToday />
      <PeriodTotals />

      <section aria-labelledby="account-heading">
        <h2 className="section-h" id="account-heading">{t("you.account")}</h2>
        <ul className="row-list">
          <li className="row-item">
            <span className="row-icon"><Icon name="image" size={20} /></span>
            <span className="row-text"><span className="row-label">{t("you.onDevice")}</span><span className="row-value" data-testid="storage-info">{storageText}</span></span>
          </li>
          <li className="row-item">
            <span className="row-icon"><Icon name="undo" size={20} /></span>
            <span className="row-text"><span className="row-label">{t("you.sync")}</span><span className="row-value">{syncText}</span></span>
          </li>
          <li>
            <a className="row-item row-link" href="#/groups" data-testid="groups-summary">
              <span className="row-icon"><Icon name="people" size={20} /></span>
              <span className="row-text"><span className="row-label">{t("groups.title")}</span><span className="row-value">{groups?.length ? t("groups.count", { n: groups.length }) : t("groups.none")}{profiles.length ? ` · ${t("groups.profilesCount", { n: profiles.length })}` : ""}</span></span>
              <Icon name="forward" size={18} />
            </a>
          </li>
          <li>
            <a className="row-item row-link" href="#/preferences">
              <span className="row-icon"><Icon name="check" size={20} /></span>
              <span className="row-text"><span className="row-label">{t("prefs.title")}</span><span className="row-value">{t("prefs.manage")}</span></span>
              <Icon name="forward" size={18} />
            </a>
          </li>
          {account?.features?.linkedAccounts && (
            <li>
              <a className="row-item row-link" href="#/linked" data-testid="linked-row">
                <span className="row-icon"><Icon name="people" size={20} /></span>
                <span className="row-text"><span className="row-label">{t("linked.title")}</span><span className="row-value">{t("linked.rowHint")}</span></span>
                <Icon name="forward" size={18} />
              </a>
            </li>
          )}
          {account?.features?.cookProfile && !acting && (
            <>
              <li>
                <a className="row-item row-link" href="#/cooking" data-testid="cooking-row">
                  <span className="row-icon"><Icon name="pan" size={20} /></span>
                  <span className="row-text"><span className="row-label">{t("cooking.title")}</span><span className="row-value">{t("cooking.rowHint")}</span></span>
                  <Icon name="forward" size={18} />
                </a>
              </li>
              <li>
                <a className="row-item row-link" href="#/cooks" data-testid="my-cooks-row">
                  <span className="row-icon"><Icon name="heart" size={20} /></span>
                  <span className="row-text"><span className="row-label">{t("cooking.myCooks")}</span><span className="row-value">{t("cooking.myCooksHint")}</span></span>
                  <Icon name="forward" size={18} />
                </a>
              </li>
            </>
          )}
          {ai !== false && (
            <li>
              <a className="row-item row-link" href="#/ai" data-testid="ai-summary">
                <span className="row-icon"><Icon name="sparkle" size={20} /></span>
                <span className="row-text"><span className="row-label">{t("ai.status")}</span><span className="row-value">{ai?.activeProvider ? t("ai.statusOn", { provider: ai.activeProvider === "anthropic" ? "Anthropic" : "OpenAI" }) : ai?.house.status === "available" ? t("ai.statusIncluded") : t("ai.statusOff")}</span></span>
                <Icon name="forward" size={18} />
              </a>
            </li>
          )}
          <li className="row-item">
            <span className="row-icon"><Icon name="search" size={20} /></span>
            <span className="row-text"><span className="row-label">{t("lang.label")}</span><LanguagePicker id="you-language" hideLabel /></span>
          </li>
        </ul>
        <CommunityBlocks />
      </section>

      <h2 className="section-h">{t("you.yourData")}</h2>
      <div className="stack">
        <button type="button" className="btn-secondary" onClick={() => void engine?.syncNow()}>
          {t("sync.now")}
        </button>
        {!acting && (
          <button type="button" className="btn-secondary" disabled={!online} onClick={() => void exportAll()}>
            {t("you.downloadAll")}
          </button>
        )}
        <button type="button" className="btn-secondary" onClick={() => void exportUnsynced()}>
          {t("you.exportUnsynced")}
        </button>
        {!acting && (
          <button type="button" className="btn-link danger" disabled={busy || !online} onClick={() => void deleteAccount()}>
            {t("you.deleteAccount")}
          </button>
        )}
      </div>
      {note && <p className="error">{note}</p>}
      <p className="fine">
        {t("you.fine")} <a href="#/privacy">{t("signin.privacyLink")}</a>
      </p>
    </div>
  );
}
