import { describeCloudSyncUsage, formatSyncBytes } from '../shared/cloud-sync-usage.js';

const LIMIT = 1_000_000;

describe('describeCloudSyncUsage', () => {
  it('has nothing to show before a cycle has measured the copy', () => {
    expect(describeCloudSyncUsage(null, LIMIT)).toBeNull();
    expect(describeCloudSyncUsage(undefined, LIMIT)).toBeNull();
  });

  it('is normal below the warning threshold', () => {
    expect(describeCloudSyncUsage(13_000, LIMIT)).toEqual({ percent: 1, level: 'normal' });
    expect(describeCloudSyncUsage(790_000, LIMIT)).toEqual({ percent: 79, level: 'normal' });
  });

  it('warns from the threshold on', () => {
    expect(describeCloudSyncUsage(800_000, LIMIT)).toEqual({ percent: 80, level: 'warning' });
    expect(describeCloudSyncUsage(844_000, LIMIT, { warningRatio: 0.9 })).toEqual({ percent: 84, level: 'normal' });
  });

  it('keeps 100% for a copy that is actually full', () => {
    expect(describeCloudSyncUsage(999_600, LIMIT)).toEqual({ percent: 99, level: 'warning' });
    expect(describeCloudSyncUsage(LIMIT, LIMIT)).toEqual({ percent: 100, level: 'full' });
  });

  it('is full whenever the last cycle left pages out, whatever the percentage', () => {
    expect(describeCloudSyncUsage(989_000, LIMIT, { trimmedCount: 2 })).toEqual({ percent: 99, level: 'full' });
  });
});

describe('formatSyncBytes', () => {
  it('shows kilobytes below a megabyte, never as 0 KB for a non-empty copy', () => {
    expect(formatSyncBytes(13_200, 'en')).toEqual({ value: '13', unit: 'KB' });
    expect(formatSyncBytes(120, 'en')).toEqual({ value: '1', unit: 'KB' });
    expect(formatSyncBytes(0, 'en')).toEqual({ value: '0', unit: 'KB' });
    expect(formatSyncBytes(989_000, 'en')).toEqual({ value: '989', unit: 'KB' });
  });

  it('shows the limit as 1 MB', () => {
    expect(formatSyncBytes(1_000_000, 'en')).toEqual({ value: '1', unit: 'MB' });
    expect(formatSyncBytes(999_700, 'en')).toEqual({ value: '1', unit: 'MB' });
    expect(formatSyncBytes(1_250_000, 'en')).toEqual({ value: '1.25', unit: 'MB' });
  });
});
