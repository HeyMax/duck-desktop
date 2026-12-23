"""K Onboarding 5 步 E2E（B 路径 vite-only）。

策略：
1. clear localStorage 模拟全新装 → reload
2. 等 onboarding 顶层容器出现（step indicator）
3. 走 5 步：每步截屏 + 找"下一步"/"完成"按钮点击
4. 最后 assert 主界面出现 + localStorage onboardingDone=true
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

        errors: list[str] = []
        page.on('pageerror', lambda exc: errors.append(f'PAGE_ERROR: {exc}'))
        page.on('console', lambda msg: errors.append(f'[{msg.type}] {msg.text}') if msg.type == 'error' else None)

        # Step A: 首次 navigate 把 vite 资源 load 起来
        page.goto(BASE_URL)
        page.wait_for_load_state('networkidle')

        # Step B: 清 localStorage 模拟全新装，再 reload
        page.evaluate('() => localStorage.clear()')
        page.reload()
        page.wait_for_load_state('networkidle')

        # 等 onboarding 出现（找 step indicator 的 div 或者「先跳过」按钮 - 任一即可）
        page.wait_for_selector('text=/嗨|先跳过|同意|下一步/', timeout=10_000)
        print('→ Onboarding 出现')

        # Step C: 按 step 索引精准操作
        # step 0: 勾 checkbox → 下一步
        # step 1: 填 fake API key → 下一步
        # step 2: 下一步
        # step 3 (桌宠): 「跳过，回头再说」
        # step 4 (安全密码): 「跳过」→ onFinish 退出
        step_count = 0
        for i in range(6):
            shot = SHOT_DIR / f'k-onboarding-step-{i}.png'
            page.screenshot(path=str(shot), full_page=True)
            print(f'\n  iteration {i}: {shot.name}')

            # 检 onboarding 是否还在
            if page.locator('text=/嗨|API|桌宠|安全密码|功能/').count() == 0:
                print(f'    → onboarding 已退出（dialog 消失）')
                step_count = i
                break

            # 顺序定位 onboarding step 的特征：
            # step 0：有合规 checkbox
            # step 1：有 password input + 「免费 / 跳过」类 hint
            # step 3：有「先试一下 / 跳过，回头再说」
            # step 4：有 password input + 「设置密码 / 跳过」

            done_clicked = False

            # step 4 安全密码：「跳过」按钮（精准 - 「跳过」单独，不带"回头再说"）
            step4_skip = page.locator('button:has-text("跳过")').filter(has_not_text='回头再说').filter(has_not_text='先跳过').first
            # step 3 桌宠：「跳过，回头再说」
            step3_skip = page.locator('button:has-text("跳过，回头再说")').first
            step3_try = page.locator('button:has-text("先试一下")').first
            # step 0 同意 checkbox
            checkboxes = page.locator('input[type="checkbox"]').all()
            # step 1 API key input
            key_inputs = page.locator('input[type="password"]').all()
            # 通用「下一步」
            next_btn = page.locator('button:has-text("下一步"), button:has-text("Next")').first

            # 判定当前 step：
            if step3_skip.count() > 0 and step3_skip.is_visible():
                step3_skip.click()
                print(f'    → step 3 「跳过，回头再说」（不开桌宠）')
                page.wait_for_timeout(500)
            elif step4_skip.count() > 0 and step4_skip.is_visible():
                step4_skip.click()
                print(f'    → step 4 「跳过」（不设密码）→ 应直接 finish')
                page.wait_for_load_state('networkidle')
                done_clicked = True
            elif next_btn.count() > 0 and next_btn.is_visible():
                # step 0/1/2 通用：先 satisfy 当前 step 的 canNext
                # step 0 prep: 勾 checkbox（如有未勾）
                for cb in checkboxes:
                    try:
                        if cb.is_visible() and not cb.is_checked():
                            cb.check()
                            print(f'    → 勾 checkbox')
                    except Exception:
                        pass
                # step 1 prep: 填 fake key（如 password input 空且 visible）
                for kin in key_inputs:
                    try:
                        if kin.is_visible() and (kin.input_value() or '') == '':
                            kin.fill('sk-fake-test-key-for-e2e')
                            print(f'    → 填 fake key')
                    except Exception:
                        pass
                page.wait_for_timeout(300)
                if next_btn.is_enabled():
                    next_btn.click()
                    print(f'    → 下一步 click')
                    page.wait_for_timeout(400)
                else:
                    buttons = [b.text_content() for b in page.locator('button').all()[:20]]
                    print(f'    ⚠ 下一步仍 disabled，buttons: {buttons}')
                    break
            else:
                buttons = [b.text_content() for b in page.locator('button').all()[:20]]
                print(f'    ⚠ 没找到推进按钮，buttons: {buttons}')
                break

            if done_clicked:
                step_count = i + 1
                break

        # Step D: 验证最终状态
        page.wait_for_timeout(500)
        post_shot = SHOT_DIR / 'k-onboarding-post.png'
        page.screenshot(path=str(post_shot), full_page=True)

        # 检 localStorage onboardingDone
        settings_raw = page.evaluate('() => localStorage.getItem("duck:.duck/settings.json")')
        if settings_raw:
            try:
                settings = json.loads(settings_raw)
                done = settings.get('onboardingDone', False)
                print(f'\n  localStorage onboardingDone = {done}')
            except json.JSONDecodeError:
                print(f'\n  localStorage settings parse fail: {settings_raw[:100]}')
                done = False
        else:
            print('\n  localStorage settings 没写入')
            done = False

        if errors:
            print(f'\n⚠ {len(errors)} console/page errors:')
            for e in errors[:10]:
                print(f'    {e}')

        browser.close()

        if step_count >= 4 and done:
            print(f'\n✓ K Onboarding PASS（走完 {step_count} 步 + onboardingDone=true）')
        else:
            print(f'\n✗ K Onboarding FAIL（走完 {step_count} 步 / done={done}）')
            sys.exit(1)


if __name__ == '__main__':
    run()
