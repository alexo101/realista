import { apiRequest } from "./queryClient";

const pageSize = 100;

export async function fetchPropertyPage<T>(url: string, offset = 0): Promise<T[]> {
  return apiRequest("GET", `${url}${url.includes("?") ? "&" : "?"}limit=${pageSize}&offset=${offset}`);
}

export async function fetchPropertyList<T>(url: string): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await fetchPropertyPage<T>(url, offset);
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

export const nextPropertyOffset = <T>(page: T[], pages: T[][]) =>
  page.length === pageSize ? pages.length * pageSize : undefined;
