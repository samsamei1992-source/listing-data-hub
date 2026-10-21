import { EDUCATIONAL_TITLE, LESSON_TITLE, LISTING_TITLE, RULES, STRONG_TITLE, type AnnouncementCategory } from "./rules";

export type Classification = {
  category: AnnouncementCategory;
  subcategory: string | null;
};

export function foldAnnouncementText(value: string): string {
  return value.replace(/\u200c/g, "").toLowerCase();
}

function contains(text: string, phrase: string): boolean {
  return text.includes(foldAnnouncementText(phrase));
}

export function outOfScopeTitle(title: string): boolean {
  if (LESSON_TITLE.test(title)) return true;
  return (EDUCATIONAL_TITLE.test(title) || LISTING_TITLE.test(title)) && !STRONG_TITLE.test(title);
}

export function classifyAnnouncement(title: string, excerpt = ""): Classification {
  if (outOfScopeTitle(title)) {
    return { category: "other", subcategory: null };
  }
  const text = foldAnnouncementText(`${title}\n${excerpt}`);
  for (const rule of RULES) {
    const required = (rule.all ?? []).every((phrase) => contains(text, phrase));
    const optional = rule.any.some((phrase) => contains(text, phrase));
    if (required && optional) {
      return { category: rule.category, subcategory: rule.subcategory };
    }
  }
  return { category: "other", subcategory: null };
}

export function languageOf(text: string): "fa" | "en" {
  return /[\u0600-\u06FF]/.test(text) ? "fa" : "en";
}
