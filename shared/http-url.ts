import { z } from "zod";

export function httpUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const url = value.trim();
  if (!/^https?:\/\//i.test(url)) return;
  try {
    const parsed = new URL(url);
    if (parsed.hostname && (parsed.protocol === "http:" || parsed.protocol === "https:")) return parsed.href;
  } catch {
    return;
  }
}

const optionalHttpUrl = z.string().trim().max(2048).refine(value => !value || !!httpUrl(value), {
  message: "Solo se permiten enlaces HTTP o HTTPS",
});

export const agencyLinkFields = {
  agencyWebsite: optionalHttpUrl.nullable().optional(),
  agencySocialMedia: z.record(z.string(), optionalHttpUrl).nullable().optional(),
};

export function normalizeLegacyAgencyLinks(draft: Record<string, unknown>) {
  const bareDomain = new RegExp(String.raw`^(?:[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}-]*[\p{L}\p{N}\p{M}])?[.。．｡])+[\p{L}][\p{L}\p{N}\p{M}-]+(?::\d+)?(?:[/?#]|$)`, "u");
  function normalize(value: unknown) {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed.length > 2048) return;
    if (!trimmed || httpUrl(trimmed)) return trimmed;
    if (!bareDomain.test(trimmed)) return;
    const prefixed = `https://${trimmed}`;
    if (httpUrl(prefixed)) return prefixed;
  }
  const website = draft.agencyWebsite === null ? null : normalize(draft.agencyWebsite);
  const social = draft.agencySocialMedia;
  const socialMedia = social === null ? null : typeof social === "object" && !Array.isArray(social)
    ? Object.fromEntries(Object.entries(social).flatMap(([name, value]) => {
      const url = normalize(value);
      return url === undefined ? [] : [[name, url]];
    })) : undefined;
  return {
    ...(website === undefined ? {} : { agencyWebsite: website }),
    ...(socialMedia === undefined ? {} : { agencySocialMedia: socialMedia }),
  };
}
