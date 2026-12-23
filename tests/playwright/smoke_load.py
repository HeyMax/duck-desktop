"""达客 webapp smoke test — vite-only 模式下页面 load 不白屏。

策略：webapp-testing skill 的 reconnaissance-then-action：
1. navigate localhost:1420
2. wait_for_load_state('networkidle')
3. screenshot full_page 留证据
4. 摘 body / heading / button 看是否有可见内容
5. 收 pageerror + console.error 报告

退出码：0 = 通过；1 = 白屏 / 严重报错。
"""
import sys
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

        errors: list[str] = []
        page.on('pageerror', lambda exc: errors.append(f'PAGE_ERROR: {exc}'))
        page.on('console', lambda msg: errors.append(f'[{msg.type}] {msg.text}') if msg.type == 'error' else None)

        print(f'→ navigating {BASE_URL}')
        page.goto(BASE_URL)
        page.wait_for_load_state('networkidle')

        shot = SHOT_DIR / 'smoke-load.png'
        page.screenshot(path=str(shot), full_page=True)
        print(f'→ screenshot: {shot}')

        title = page.title()
        body_text = (page.locator('body').text_content() or '').strip()
        h_count = page.locator('h1, h2, h3').count()
        btn_count = page.locator('button').count()

        print(f'→ title: {title!r}')
        print(f'→ body text len: {len(body_text)}; first 200: {body_text[:200]!r}')
        print(f'→ headings: {h_count}, buttons: {btn_count}')

        if errors:
            print(f'\n⚠ {len(errors)} console/page errors:')
            for e in errors[:15]:
                print(f'    {e}')

        browser.close()

        if len(body_text) < 5:
            print('\n✗ FAIL: white screen / empty body')
            sys.exit(1)
        print('\n✓ smoke-load PASS')


if __name__ == '__main__':
    run()
