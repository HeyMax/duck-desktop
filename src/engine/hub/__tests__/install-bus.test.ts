import { describe, it, expect, beforeEach } from 'vitest';
import { emitInstallRequest, onInstallRequest } from '../install-bus';
import { handleDeeplink, parseDuckDeeplink, __internal } from '../deeplink';

describe('install-bus', () => {
  beforeEach(() => {
    // 每个测试前排空状态：反复 subscribe/unsubscribe 会 drain pending。
    const off = onInstallRequest(() => {});
    off();
  });

  it('after subscribe delivers new emits', () => {
    const got: string[] = [];
    const off = onInstallRequest((r) => got.push(r.roleUrl));
    emitInstallRequest({ roleUrl: 'a' });
    emitInstallRequest({ roleUrl: 'b' });
    off();
    expect(got).toEqual(['a', 'b']);
  });

  it('drains one pending emit when subscriber arrives late', () => {
    emitInstallRequest({ roleUrl: 'cold-boot-url' });
    const got: string[] = [];
    const off = onInstallRequest((r) => got.push(r.roleUrl));
    off();
    expect(got).toEqual(['cold-boot-url']);
  });
});

describe('deeplink parse + dispatch', () => {
  beforeEach(() => {
    const off = onInstallRequest(() => {});
    off();
  });

  it('accepts valid deeplink to dairadar.cn/dabazaar role url', () => {
    const parsed = parseDuckDeeplink(
      'duck://install-role?url=https%3A%2F%2Fdairadar.cn%2Fdabazaar%2Fapi%2Fv1%2Froles%2Fxhs-sidekick&slug=xhs-sidekick',
    );
    expect(parsed?.kind).toBe('install-role');
    expect(parsed?.roleUrl).toBe('https://dairadar.cn/dabazaar/api/v1/roles/xhs-sidekick');
    expect(parsed?.slug).toBe('xhs-sidekick');
  });

  it('rejects non-whitelist domain', () => {
    const parsed = parseDuckDeeplink(
      'duck://install-role?url=https%3A%2F%2Fevil.example.com%2Fmalicious.json',
    );
    expect(parsed).toBeNull();
  });

  it('rejects non-duck scheme', () => {
    expect(parseDuckDeeplink('https://dairadar.cn/anything')).toBeNull();
  });

  it('rejects missing url param', () => {
    expect(parseDuckDeeplink('duck://install-role')).toBeNull();
  });

  it('handleDeeplink emits install request on success', () => {
    const got: string[] = [];
    const off = onInstallRequest((r) => got.push(r.roleUrl));
    const ok = handleDeeplink(
      'duck://install-role?url=https%3A%2F%2Fdairadar.cn%2Fdabazaar%2Fapi%2Fv1%2Froles%2Fsre-helper&slug=sre-helper',
    );
    off();
    expect(ok).toBe(true);
    expect(got).toEqual(['https://dairadar.cn/dabazaar/api/v1/roles/sre-helper']);
  });

  it('handleDeeplink returns false on rejected URL', () => {
    const ok = handleDeeplink('duck://install-role?url=https%3A%2F%2Fevil.example.com');
    expect(ok).toBe(false);
  });

  it('allowlist rejects path traversal on expected domain', () => {
    expect(__internal.isAllowedHubUrl('https://dairadar.cn/dabazaar/api/v1/roles/../../secrets')).toBe(false);
    expect(__internal.isAllowedHubUrl('https://dairadar.cn/other/path')).toBe(false);
  });
});
