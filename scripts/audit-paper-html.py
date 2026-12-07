#!/usr/bin/env python3
"""
Automated QA audit script for generated standalone TPaper HTML artifacts.
Runs static visual/contract checks and headless Chromium Playwright viewport checks.
Outputs strict JSON to stdout; exits 0 if passed, 1 if failed.
"""
import asyncio
import json
import os
import re
import sys
from pathlib import Path

EMOJI_RE = re.compile(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]")
# Allow 1px grid lines (even when containing rgba(...)/var(...)), block decorative gradients
GRID_LINE_GRADIENT_RE = re.compile(
    r"linear-gradient\(\s*(?:to\s+(?:right|bottom)|90deg|180deg)\s*,.*\b1px\b.*transparent\s+1px",
    re.IGNORECASE,
)


def run_static_audit(html: str) -> list[str]:
    issues: list[str] = []
    q_cards = len(re.findall(r'class=["\'][^"\']*\bq-card\b', html))
    if q_cards == 0:
        issues.append("HTML 缺少题目卡片 (class='q-card')")
    if "tabbit-logo" in html:
        issues.append("HTML 中残留旧版 tabbit-logo 引用")
    if EMOJI_RE.search(html):
        issues.append("HTML 中包含违规 Emoji 字符")
    for match in re.finditer(r"linear-gradient\([^;{}]+", html, re.IGNORECASE):
        if not GRID_LINE_GRADIENT_RE.search(match.group(0)):
            issues.append("HTML 中包含违规装饰性 linear-gradient 渐变")
            break
    if "100dvh" not in html:
        issues.append("HTML 缺少移动端 100dvh 单屏锁定样式")
    if "portal" not in html.lower():
        issues.append("HTML 缺少移动端门户大盘 (Portal) 结构")
    if "submitTest" not in html or "timerBadge" not in html:
        issues.append("HTML 缺少 submitTest 或 timerBadge 核心交互模块")
    return issues


async def run_browser_audit(html_path: Path) -> dict:
    try:
        from playwright.async_api import async_playwright
    except ImportError:
        return {"skipped": True, "reason": "playwright not installed"}

    import glob
    ms_pw_chromes = sorted(
        glob.glob(os.path.expanduser("~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome")),
        reverse=True,
    )
    exe_candidates = [
        os.environ.get("CHROMIUM_PATH", ""),
        *ms_pw_chromes,
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
    ]
    executable = next((p for p in exe_candidates if p and os.path.exists(p)), None)
    launch_kwargs = {
        "headless": True,
        "args": [
            "--no-sandbox",
            "--disable-setuid-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
        ],
    }
    if executable:
        launch_kwargs["executable_path"] = executable

    url = html_path.resolve().as_uri()
    issues: list[str] = []
    desktop_metrics = {}
    mobile_metrics = {}

    async with async_playwright() as p:
        try:
            browser = await p.chromium.launch(**launch_kwargs)
        except Exception as exc:
            return {"skipped": True, "reason": f"browser launch unavailable: {str(exc)[:180]}"}
        try:
            # 1. Desktop 1280x800
            page = await browser.new_page(viewport={"width": 1280, "height": 800})
            page_errors: list[str] = []
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            await page.goto(url, wait_until="domcontentloaded", timeout=20000)
            await page.wait_for_timeout(400)
            desktop_metrics = await page.evaluate(
                """() => {
                const imgs = [...document.querySelectorAll('img')];
                const brokenImgs = imgs.filter(i => !i.complete || i.naturalWidth === 0).map(i => i.src.slice(0, 60));
                return {
                    scrollWidth: document.documentElement.scrollWidth,
                    innerWidth: window.innerWidth,
                    overflowX: document.documentElement.scrollWidth > window.innerWidth,
                    qCardCount: document.querySelectorAll('.q-card').length,
                    imgCount: imgs.length,
                    brokenImgs,
                };
            }"""
            )
            if desktop_metrics.get("overflowX"):
                issues.append(
                    f"桌面端 1280px 横向溢出: scrollWidth={desktop_metrics['scrollWidth']} > {desktop_metrics['innerWidth']}"
                )
            if desktop_metrics.get("brokenImgs"):
                issues.append(f"桌面端存在破损图片: {desktop_metrics['brokenImgs']}")
            if page_errors:
                issues.append(f"桌面端 JS 运行时报错: {page_errors[:3]}")
            await page.close()

            # 2. Mobile 390x844 (Portal -> Single Question 100dvh)
            page = await browser.new_page(viewport={"width": 390, "height": 844})
            m_errors: list[str] = []
            page.on("pageerror", lambda err: m_errors.append(str(err)))
            await page.goto(url, wait_until="domcontentloaded", timeout=20000)
            await page.wait_for_timeout(400)

            portal_metrics = await page.evaluate(
                """() => ({
                scrollWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
                overflowX: document.documentElement.scrollWidth > window.innerWidth,
            })"""
            )
            if portal_metrics.get("overflowX"):
                issues.append(
                    f"移动端门户 390px 横向溢出: {portal_metrics['scrollWidth']} > {portal_metrics['innerWidth']}"
                )

            # Click start button if present
            clicked_start = await page.evaluate(
                """() => {
                const btns = [...document.querySelectorAll('button, a, [role="button"]')];
                const startBtn = btns.find(b => /开始刷题|开始答题|进入作答|Start/i.test(b.innerText || ''));
                if (startBtn) { startBtn.click(); return true; }
                return false;
            }"""
            )
            await page.wait_for_timeout(350)
            single_metrics = await page.evaluate(
                """() => ({
                scrollWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
                overflowX: document.documentElement.scrollWidth > window.innerWidth,
                bodyOverflow: getComputedStyle(document.body).overflow,
            })"""
            )
            if single_metrics.get("overflowX"):
                issues.append(
                    f"移动端单题视图 390px 横向溢出: {single_metrics['scrollWidth']} > {single_metrics['innerWidth']}"
                )
            if m_errors:
                issues.append(f"移动端 JS 运行时报错: {m_errors[:3]}")
            mobile_metrics = {
                "portal": portal_metrics,
                "clickedStart": clicked_start,
                "singleQuestion": single_metrics,
            }
            await page.close()
        finally:
            await browser.close()

    return {
        "skipped": False,
        "desktop": desktop_metrics,
        "mobile": mobile_metrics,
        "issues": issues,
    }


async def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"passed": False, "issues": ["Missing HTML file path argument"]}, ensure_ascii=False))
        return 1

    html_path = Path(sys.argv[1])
    if not html_path.is_file():
        print(json.dumps({"passed": False, "issues": [f"File not found: {html_path}"]}, ensure_ascii=False))
        return 1

    html = html_path.read_text(encoding="utf-8", errors="replace")
    static_issues = run_static_audit(html)
    browser_result = await run_browser_audit(html_path)
    browser_issues = browser_result.get("issues", [])
    all_issues = static_issues + browser_issues
    report = {
        "passed": len(all_issues) == 0,
        "issues": all_issues,
        "staticIssues": static_issues,
        "browser": browser_result,
    }
    print(json.dumps(report, ensure_ascii=False))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
