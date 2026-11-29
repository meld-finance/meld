import { describe, expect, it } from 'vitest';
import {
  FEEDBACK_FORM_URL,
  buildBugIssueUrl,
  buildFeatureIssueUrl,
  buildFeedbackFormUrl,
  normalizeFeedbackVersion,
} from '@meld/shared';

describe('feedback URL builders', () => {
  it('normalizes version strings by trimming and stripping a leading v', () => {
    expect(normalizeFeedbackVersion(undefined)).toBeNull();
    expect(normalizeFeedbackVersion(null)).toBeNull();
    expect(normalizeFeedbackVersion('   ')).toBeNull();
    expect(normalizeFeedbackVersion('v')).toBeNull();
    expect(normalizeFeedbackVersion(' 0.0.6 ')).toBe('0.0.6');
    expect(normalizeFeedbackVersion('v0.0.6')).toBe('0.0.6');
    expect(normalizeFeedbackVersion('V0.0.6')).toBe('0.0.6');
  });

  it('builds the bare Tally form URL when no context is provided', () => {
    expect(buildFeedbackFormUrl()).toBe(FEEDBACK_FORM_URL);
  });

  it('pre-fills version (without v), install, and source on the Tally form URL', () => {
    const url = new URL(buildFeedbackFormUrl({ version: 'v0.0.6', install: 'Mac app', source: 'app' }));
    expect(url.origin + url.pathname).toBe(FEEDBACK_FORM_URL);
    expect(url.searchParams.get('version')).toBe('0.0.6');
    expect(url.searchParams.get('install')).toBe('Mac app');
    expect(url.searchParams.get('source')).toBe('app');
  });

  it('omits empty, whitespace, and null values from the Tally form URL', () => {
    const url = new URL(buildFeedbackFormUrl({ version: '  ', install: null, source: 'website' }));
    expect([...url.searchParams.entries()]).toEqual([['source', 'website']]);
  });

  it('builds the GitHub bug URL with only template=bug.yml when no context is given', () => {
    const url = new URL(buildBugIssueUrl());
    expect(url.origin + url.pathname).toBe('https://github.com/meld-finance/meld/issues/new');
    expect([...url.searchParams.entries()]).toEqual([['template', 'bug.yml']]);
  });

  it('pre-fills GitHub bug URL with v-prefixed version without double-prefixing', () => {
    const plain = new URL(buildBugIssueUrl({ version: '0.0.6', install: 'Windows app' }));
    expect(plain.searchParams.get('template')).toBe('bug.yml');
    expect(plain.searchParams.get('version')).toBe('v0.0.6');
    expect(plain.searchParams.get('install')).toBe('Windows app');

    const prefixed = new URL(buildBugIssueUrl({ version: 'v0.0.6' }));
    expect(prefixed.searchParams.get('version')).toBe('v0.0.6');
    expect(prefixed.searchParams.has('install')).toBe(false);
  });

  it('returns the GitHub feature issue URL', () => {
    expect(buildFeatureIssueUrl()).toBe('https://github.com/meld-finance/meld/issues/new?template=feature.yml');
  });
});
