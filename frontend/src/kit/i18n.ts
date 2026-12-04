// The panel's texts in the user's language (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
//
//   const TEXTS = {
//     en: { title: "Counter", clicks_one: "{count} click", clicks_other: "{count} clicks" },
//     sl: { title: "Števec", clicks_one: "{count} klik", clicks_two: "{count} klika", ... },
//   };
//   const t = translator(TEXTS, language(hass));
//   t("title"); t("clicks", { count: 3 });
//
// English is the reference: every key is there, other languages may leave keys out (English is
// used). A text with {name} gets the value of name. Texts with a count have a form per plural
// category of the language (Intl.PluralRules: zero, one, two, few, many, other): key_one,
// key_other, ...; t("key", { count }) picks the form, falling back to key_other.

type Category = "zero" | "one" | "two" | "few" | "many" | "other";

type Plural<K extends string> = K extends `${infer Base}_${Category}` ? Base : never;

/** The keys t() takes: every English key, and the base of the plural ones (clicks for clicks_one). */
export type TextKey<K extends string> = K | Plural<K>;

/** Keys another language may have: English's, and every plural form of English's plural texts
 * (Slovenian has clicks_two and clicks_few where English has only clicks_one and clicks_other). */
type LangKey<K extends string> = K | `${Plural<K>}_${Category}`;

/** English (the reference: every key) and other languages (any of its keys, or fewer). */
export type Texts<E extends Record<string, string>> = { en: E } & {
  [lang: string]: Partial<Record<LangKey<Extract<keyof E, string>>, string>>;
};

export type Translate<K extends string> = (
  key: TextKey<K>,
  vars?: Record<string, string | number>,
) => string;

export function translator<E extends Record<string, string>>(
  texts: { en: E } & NoInfer<Texts<E>>,
  lang: string,
): Translate<Extract<keyof E, string>> {
  const all = texts as Record<string, Partial<Record<string, string>> | undefined>;
  const base = lang.toLowerCase().split(/[-_]/)[0];
  const own = all[lang] ?? all[base] ?? {};
  const english: Partial<Record<string, string>> = texts.en;
  const plural = new Intl.PluralRules(all[lang] || all[base] ? lang : "en");
  const text = (key: string): string | undefined => own[key] ?? english[key];
  return (key, vars = {}) => {
    const form =
      "count" in vars
        ? (text(`${key}_${plural.select(Number(vars.count))}`) ?? text(`${key}_other`))
        : undefined;
    const found = form ?? text(key) ?? key;
    return found.replace(/\{(\w+)\}/g, (whole, name: string) =>
      name in vars ? String(vars[name]) : whole,
    );
  };
}
