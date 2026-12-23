"""L 升级 banner 显隐 + dismiss E2E。

策略：
1. 注入 onboarded settings（没有 petUpgradeBannerDismissed）模拟"v0.1 老用户升上来"
2. reload → 验 banner 出现
3. 点 dismiss → 验 banner 消失 + localStorage petUpgradeBannerDismissed=true
"""
import sys
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE_URL = 'http://localhost:1420'
SHOT_DIR = Path(__file__).parent / 'screenshots'
SHOT_DIR.mkdir(exist_ok=True)


def run():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context()
        page = context.new_page()

        page.goto(BASE_URL)
        page.wait_for_load_state('networkidle')

        # 注入"老用户"的 settings: onboardingDone=true，没设 petUpgradeBannerDismissed
        page.evaluate('''() => {
            localStorage.clear();
            localStorage.setItem('duck:.duck/settings.json', JSON.stringify({
                onboardingDone: true,
                legalAcceptedVersion: '2026-04-15',
                llm: { provider: 'deepseek', model: 'deepseek-v4-pro', apiKey: 'sk-test', baseUrl: 'https://api.deepseek.com/v1' },
                permissionMode: 'suggest',
                petEnabled: false,
            }));
        }''')
        page.reload()
        page.wait_for_load_state('networkidle')

        # 等主界面（顶栏）
        page.wait_for_selector('text=/达巴扎|反馈|设置/', timeout=10_000)

        # 截屏看 banner 状态
        shot_with = SHOT_DIR / 'l-banner-shown.png'
        page.screenshot(path=str(shot_with), full_page=True)
        print(f'→ 老用户首启截屏: {shot_with}')

        # banner 文案应该提到 v0.2 / 桌宠 / 模型刷新 等
        banner_locator = page.locator('text=/v0\\.2|桌宠|模型/').first
        body_text_before = page.locator('body').text_content() or ''
        has_v02_marker = 'v0.2' in body_text_before or '桌宠' in body_text_before
        print(f'→ banner 文案命中 v0.2/桌宠 = {has_v02_marker}')

        # banner 容器有 data-upgrade-banner，第二个 button 是 X close
        banner = page.locator('[data-upgrade-banner]')
        banner_visible = banner.count() > 0 and banner.first.is_visible()
        print(f'→ banner 容器 [data-upgrade-banner] visible = {banner_visible}')

        dismissed = False
        if banner_visible:
            banner_buttons = banner.locator('button').all()
            print(f'→ banner 内 {len(banner_buttons)} 个 button')
            # 第二个按钮是 X close（第一个是 CTA "去看看"）
            if len(banner_buttons) >= 2:
                banner_buttons[1].click()
                print(f'→ 点 banner 内第 2 个 button (X close)')
                dismissed = True
                page.wait_for_timeout(500)

        # 验 localStorage
        settings_raw = page.evaluate('() => localStorage.getItem("duck:.duck/settings.json")')
        settings = json.loads(settings_raw) if settings_raw else {}
        dismissed_flag = settings.get('petUpgradeBannerDismissed', False)
        print(f'→ localStorage petUpgradeBannerDismissed = {dismissed_flag}')

        shot_after = SHOT_DIR / 'l-banner-dismissed.png'
        page.screenshot(path=str(shot_after), full_page=True)
        print(f'→ dismiss 后截屏: {shot_after}')

        browser.close()

        if has_v02_marker and dismissed and dismissed_flag:
            print('\n✓ L UpgradeBanner PASS（banner 出现 + dismiss + flag 写入）')
        elif has_v02_marker:
            print('\n⚠ L UpgradeBanner PARTIAL（banner 出现，但 dismiss/flag 未通）')
            sys.exit(1)
        else:
            print('\n✗ L UpgradeBanner FAIL（banner 没出现）')
            sys.exit(1)


if __name__ == '__main__':
    run()
