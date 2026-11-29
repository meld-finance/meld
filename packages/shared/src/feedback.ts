export const FEEDBACK_FORM_URL = 'https://tally.so/r/VpJD5M';
export const GITHUB_REPO_URL = 'https://github.com/meld-finance/meld';
export const GITHUB_ISSUES_URL = 'https://github.com/meld-finance/meld/issues';
export const GITHUB_SECURITY_ADVISORY_URL = 'https://github.com/meld-finance/meld/security/advisories/new';

export type FeedbackInstallMethod = 'Mac app' | 'Windows app' | 'Docker' | 'From source (npm run dev)';
export type FeedbackSource = 'app' | 'website' | 'docs' | 'github';

export type FeedbackContext = {
  version?: string | null;
  install?: FeedbackInstallMethod | null;
  source?: FeedbackSource | null;
};

/** Trims whitespace and strips a single leading `v`/`V`, returning `null` if empty. */
export function normalizeFeedbackVersion(version?: string | null): string | null {
  if (!version) return null;
  const trimmed = version.trim().replace(/^v/i, '');
  return trimmed || null;
}

/** Builds the Tally feedback form URL with optional pre-filled hidden fields (`version`, `install`, `source`). */
export function buildFeedbackFormUrl(ctx?: FeedbackContext): string {
  const url = new URL(FEEDBACK_FORM_URL);
  const cleanVersion = normalizeFeedbackVersion(ctx?.version);
  if (cleanVersion) url.searchParams.set('version', cleanVersion);
  const install = ctx?.install?.trim();
  if (install) url.searchParams.set('install', install);
  const source = ctx?.source?.trim();
  if (source) url.searchParams.set('source', source);
  return url.toString();
}

/** Builds the pre-filled GitHub new-issue URL for `.github/ISSUE_TEMPLATE/bug.yml`. */
export function buildBugIssueUrl(ctx?: Pick<FeedbackContext, 'version' | 'install'>): string {
  const url = new URL(`${GITHUB_ISSUES_URL}/new`);
  url.searchParams.set('template', 'bug.yml');
  const cleanVersion = normalizeFeedbackVersion(ctx?.version);
  if (cleanVersion) url.searchParams.set('version', `v${cleanVersion}`);
  const install = ctx?.install?.trim();
  if (install) url.searchParams.set('install', install);
  return url.toString();
}

/** Returns the GitHub new-issue URL for `.github/ISSUE_TEMPLATE/feature.yml`. */
export function buildFeatureIssueUrl(): string {
  return `${GITHUB_ISSUES_URL}/new?template=feature.yml`;
}
