import pytest
from playwright.sync_api import sync_playwright


@pytest.mark.browser
def test_chromium_smoke() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            page = browser.new_page()
            page.set_content("<h1>Provider CI fixture</h1>")
            assert page.locator("h1").inner_text() == "Provider CI fixture"
        finally:
            browser.close()
