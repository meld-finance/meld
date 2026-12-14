/**
 * Pure, zero-side-effect Autopilot planners for 24-month (730-day) multi-account API backfill,
 * cursor pagination, and strictly read-only account route discovery.
 */

const TWO_YEARS_DAYS = 730;
const CHUNK_DAYS = 185; // ~6-month chunks so strict bank APIs never reject wide date spans

const START_DATE_PARAM_RE = /^(start_?date|from_?date|begin_?date|date_?from|posted_?from|since|start|from)$/i;
const END_DATE_PARAM_RE = /^(end_?date|to_?date|date_?to|posted_?to|until|end|to)$/i;
const LIMIT_PARAM_RE = /^(limit|page_?size|per_?page|max_?results|count|rows|top)$/i;
const RANGE_DAYS_PARAM_RE = /^(days|num_?days|lookback_?days|day_?range)$/i;
const RANGE_MONTHS_PARAM_RE = /^(months|num_?months|month_?range)$/i;

const FORBIDDEN_ROUTE_RE =
  /\b(logout|log-out|signout|sign-out|logoff|transfer|zelle|wire|bill-?pay|send-?money|make-?payment|pay-?bill|trade|order|buy|sell|open-?account|apply|enroll|close-?account|delete|remove|cancel|dispute|settings|profile|security|password|alert-?preferences|beneficiar|contact|help|support|legal|privacy|chat|appointment)\b/i;

const ACCOUNT_ROUTE_POSITIVE_RE =
  /\b(accounts?|acct|details|activity|transactions?|history|positions?|holdings?|portfolios?|investments?|balances?|summary|statements?|retirement|brokerage|cards?|checking|savings|loans?|mortgages?|cost-?basis)\b/i;

function shiftIsoDays(isoDate: string, deltaDays: number): string {
  const [y = 2026, m = 1, d = 1] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function formatDateLikeSample(isoDate: string, sampleValue: string): string {
  // Match MM/DD/YYYY if the bank's API uses US slash dates in query parameters
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(sampleValue)) {
    const [y, m, d] = isoDate.split('-');
    return `${m}/${d}/${y}`;
  }
  // Match YYYYMMDD compact format
  if (/^\d{8}$/.test(sampleValue)) {
    return isoDate.replace(/-/g, '');
  }
  // Match full ISO-8601 timestamp if original had T...Z
  if (/^\d{4}-\d{2}-\d{2}T/.test(sampleValue)) {
    return `${isoDate}T00:00:00.000Z`;
  }
  return isoDate;
}

/**
 * Given an observed authenticated financial GET API URL and a list of discovered raw account IDs,
 * generates same-origin replay URLs that:
 *   1. Expand `limit` / `pageSize` up to 250
 *   2. Expand date-range query params across four 6-month windows covering 730 days (2 years)
 *   3. Fan out across all discovered `accountId`s when an account identifier appears in the URL path or query
 */
export function buildTwoYearReplayUrls(
  observedUrl: string,
  discoveredAccountIds: string[] = [],
  todayIso = new Date().toISOString().slice(0, 10),
): string[] {
  let parsed: URL;
  try {
    parsed = new URL(observedUrl);
  } catch {
    return [];
  }
  if (parsed.protocol !== 'https:' && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    return [];
  }
  if (FORBIDDEN_ROUTE_RE.test(parsed.pathname)) return [];

  // 1. Identify whether the URL embeds one of the discovered account IDs (in path or query)
  const cleanAcctIds = [...new Set(discoveredAccountIds.map((id) => id.trim()).filter((id) => id.length >= 3))];
  const baseUrls: URL[] = [new URL(parsed.toString())];

  for (const existingId of cleanAcctIds) {
    const escaped = existingId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pathRe = new RegExp(`(/)(${escaped})(/|$)`);
    let matchedInPath = false;
    if (pathRe.test(parsed.pathname)) {
      matchedInPath = true;
      for (const targetId of cleanAcctIds) {
        if (targetId === existingId) continue;
        const clone = new URL(parsed.toString());
        clone.pathname = clone.pathname.replace(pathRe, `$1${encodeURIComponent(targetId)}$3`);
        baseUrls.push(clone);
      }
    }
    if (!matchedInPath) {
      for (const [k, v] of parsed.searchParams.entries()) {
        if (v === existingId && /acct|account|card|id/i.test(k)) {
          for (const targetId of cleanAcctIds) {
            if (targetId === existingId) continue;
            const clone = new URL(parsed.toString());
            clone.searchParams.set(k, targetId);
            baseUrls.push(clone);
          }
        }
      }
    }
    if (baseUrls.length > 1) break;
  }

  // 2. For each account-targeted URL, widen page sizes and expand date windows across 730 days
  const results = new Set<string>();

  for (const u of baseUrls) {
    let startParam: string | null = null;
    let endParam: string | null = null;
    let startSample = '';
    let endSample = '';
    let expandedRange = false;

    for (const [k, v] of u.searchParams.entries()) {
      if (START_DATE_PARAM_RE.test(k)) {
        startParam = k;
        startSample = v;
      } else if (END_DATE_PARAM_RE.test(k)) {
        endParam = k;
        endSample = v;
      } else if (LIMIT_PARAM_RE.test(k)) {
        const cur = Number(v);
        if (Number.isFinite(cur) && cur > 0 && cur < 250) {
          u.searchParams.set(k, '250');
          expandedRange = true;
        }
      } else if (RANGE_DAYS_PARAM_RE.test(k)) {
        u.searchParams.set(k, String(TWO_YEARS_DAYS));
        expandedRange = true;
      } else if (RANGE_MONTHS_PARAM_RE.test(k)) {
        u.searchParams.set(k, '24');
        expandedRange = true;
      }
    }

    // Reset offset/page/cursor to first page when replaying widened queries
    for (const k of [...u.searchParams.keys()]) {
      if (/^(offset|skip)$/i.test(k)) u.searchParams.set(k, '0');
      if (/^(page|page_?number)$/i.test(k)) u.searchParams.set(k, '1');
      if (/^(cursor|page_?token|after|continuation_?token)$/i.test(k)) u.searchParams.delete(k);
    }

    if (startParam) {
      // Emit 4 contiguous ~6-month windows covering 730 days back to today
      let windowEnd = todayIso;
      const floorIso = shiftIsoDays(todayIso, -TWO_YEARS_DAYS);
      while (windowEnd > floorIso) {
        const rawStart = shiftIsoDays(windowEnd, -CHUNK_DAYS);
        const windowStart = rawStart < floorIso ? floorIso : rawStart;
        const chunkUrl = new URL(u.toString());
        chunkUrl.searchParams.set(startParam, formatDateLikeSample(windowStart, startSample));
        if (endParam) {
          chunkUrl.searchParams.set(endParam, formatDateLikeSample(windowEnd, endSample || startSample));
        }
        if (chunkUrl.toString() !== observedUrl) {
          results.add(chunkUrl.toString());
        }
        windowEnd = shiftIsoDays(windowStart, -1);
      }
    } else if (expandedRange || u.toString() !== observedUrl) {
      results.add(u.toString());
    }
  }

  return [...results];
}

/**
 * Inspects a JSON API payload for standard REST/FDX/Cursor pagination pointers and constructs the
 * next same-origin URL to fetch, or `null` when at the end of the stream.
 */
export function extractNextPaginationUrl(currentUrl: string, jsonPayload: unknown): string | null {
  if (!jsonPayload || typeof jsonPayload !== 'object' || Array.isArray(jsonPayload)) return null;
  let base: URL;
  try {
    base = new URL(currentUrl);
  } catch {
    return null;
  }

  const root = jsonPayload as Record<string, unknown>;
  const pageObj =
    (typeof root.page === 'object' && root.page ? (root.page as Record<string, unknown>) : null) ??
    (typeof root.pagination === 'object' && root.pagination ? (root.pagination as Record<string, unknown>) : null) ??
    (typeof root.pageInfo === 'object' && root.pageInfo ? (root.pageInfo as Record<string, unknown>) : null) ??
    (typeof root.meta === 'object' && root.meta ? (root.meta as Record<string, unknown>) : null);
  const linksObj = typeof root.links === 'object' && root.links ? (root.links as Record<string, unknown>) : null;

  // 1. Explicit next URL (`links.next`, `nextUrl`, `page.nextUrl`)
  const explicitNextCandidates = [
    linksObj?.next,
    typeof linksObj?.next === 'object' && linksObj?.next ? (linksObj.next as Record<string, unknown>).href : null,
    root.nextUrl,
    root.next,
    pageObj?.nextUrl,
  ];
  for (const cand of explicitNextCandidates) {
    if (typeof cand === 'string' && cand.trim()) {
      try {
        const resolved = new URL(cand.trim(), base);
        if (resolved.origin === base.origin && resolved.toString() !== currentUrl && !FORBIDDEN_ROUTE_RE.test(resolved.pathname)) {
          return resolved.toString();
        }
      } catch {
        // Ignore malformed relative links
      }
    }
  }

  // 2. Cursor / continuation token (`nextCursor`, `nextPageToken`, `pageInfo.endCursor` when `hasNextPage`)
  const hasNextFlag =
    root.hasMore === true ||
    root.hasNextPage === true ||
    pageObj?.hasMore === true ||
    pageObj?.hasNextPage === true ||
    pageObj?.more === true;

  const cursorCandidates: [string, unknown][] = [
    ['cursor', root.nextCursor ?? pageObj?.nextCursor],
    ['pageToken', root.nextPageToken ?? pageObj?.nextPageToken],
    ['continuationToken', root.continuationToken ?? pageObj?.continuationToken],
    ['nextOffset', root.nextOffset ?? pageObj?.nextOffset],
    ['cursor', hasNextFlag ? (pageObj?.endCursor ?? root.endCursor) : null],
  ];

  for (const [defaultParam, val] of cursorCandidates) {
    if ((typeof val === 'string' && val.trim()) || (typeof val === 'number' && Number.isFinite(val))) {
      const next = new URL(base.toString());
      // Reuse existing cursor param name if already present in query string
      const existingCursorKey = [...next.searchParams.keys()].find((k) =>
        /^(cursor|next_?cursor|page_?token|continuation_?token|after|offset)$/i.test(k),
      );
      next.searchParams.set(existingCursorKey ?? defaultParam, String(val));
      if (next.toString() !== currentUrl) return next.toString();
    }
  }

  // 3. Offset / page-number increment when `hasMore` is explicitly true
  if (hasNextFlag) {
    const next = new URL(base.toString());
    for (const [k, v] of next.searchParams.entries()) {
      if (/^(page|page_?number)$/i.test(k) && /^\d+$/.test(v)) {
        next.searchParams.set(k, String(Number(v) + 1));
        return next.toString();
      }
      if (/^(offset|skip)$/i.test(k) && /^\d+$/.test(v)) {
        const limitEntry = [...next.searchParams.entries()].find(([lk]) => LIMIT_PARAM_RE.test(lk));
        const step = limitEntry && /^\d+$/.test(limitEntry[1]) ? Number(limitEntry[1]) : 50;
        next.searchParams.set(k, String(Number(v) + step));
        return next.toString();
      }
    }
  }

  return null;
}

/**
 * Validates that a candidate hyperlink on an authenticated bank dashboard is a safe, same-origin,
 * strictly read-only account / positions / activity / history view (never a logout, transfer,
 * bill-pay, order, or settings action).
 */
export function isSafeReadOnlyAccountUrl(
  candidateHref: string,
  baseOrigin: string,
  anchorText = '',
  allowedDomains?: string[],
): string | null {
  if (!candidateHref || /^(javascript:|mailto:|tel:)/i.test(candidateHref.trim())) return null;
  let resolved: URL;
  let baseUrl: URL;
  try {
    baseUrl = new URL(baseOrigin);
    resolved = new URL(candidateHref, baseOrigin);
  } catch {
    return null;
  }
  const sameOrigin = resolved.origin === baseUrl.origin;
  const host = resolved.hostname.toLowerCase();
  const allowedByDomain =
    Array.isArray(allowedDomains) &&
    allowedDomains.some((raw) => {
      const d = raw.trim().toLowerCase().replace(/^www\./, '');
      return !!d && (host === d || host.endsWith(`.${d}`));
    });
  if (!sameOrigin && !allowedByDomain) return null;
  if (resolved.protocol !== 'https:' && resolved.hostname !== '127.0.0.1' && resolved.hostname !== 'localhost') {
    return null;
  }

  const combined = `${resolved.hostname} ${resolved.pathname} ${resolved.search} ${resolved.hash} ${anchorText}`;
  if (FORBIDDEN_ROUTE_RE.test(combined)) return null;

  const hasMask = /(?:[*•xX.…]{2,}|[-–—]\s*|\bending\s+in\s+)(\d{4})\b/i.test(anchorText);
  if (!hasMask && !ACCOUNT_ROUTE_POSITIVE_RE.test(combined)) return null;

  return resolved.toString();
}
