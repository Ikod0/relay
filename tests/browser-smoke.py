import os
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"),headless=True,args=["--no-sandbox","--disable-dev-shm-usage","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream"])
    page=browser.new_page(viewport={"width":390,"height":844},device_scale_factor=1,is_mobile=True,has_touch=True)
    errors=[]
    page.on("pageerror",lambda e: errors.append(str(e)))
    page.goto(os.environ.get("RELAY_TEST_URL","http://127.0.0.1:4173/"),wait_until="networkidle")
    assert page.title() == 'Relay'
    assert page.get_by_role("heading",name="Relay").count()==1
    assert page.locator("#source-fr").get_attribute("aria-selected")=="true"
    page.get_by_role("button",name="Swap languages").click()
    assert page.locator("#source-en").get_attribute("aria-selected")=="true"
    assert page.locator("#target-fr").get_attribute("aria-selected")=="true"
    page.locator("#target-it").click()
    assert page.locator("#target-it").get_attribute("aria-selected")=="true"
    assert page.locator("#settings-dialog").is_hidden()
    assert page.locator('input[type="checkbox"]').count()==0
    page.locator("#settings-open").click()
    assert page.locator("#settings-dialog").is_visible()
    page.locator("#mt-model").select_option("marian")
    assert "Direct" in page.locator("#mt-note").inner_text()
    page.keyboard.press("Escape")
    page.locator("#source-fr").click()
    page.locator("#settings-open").click()
    assert "Via English" in page.locator("#mt-note").inner_text()
    page.locator("#voice-mode").select_option("none")
    assert not page.locator("#expression-row").is_visible()
    page.locator("#settings-close").click()
    assert page.locator("#source-picker").bounding_box()["height"] < 3*page.locator("#source-fr").bounding_box()["height"]
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    assert not errors,errors
    print("Mobile UI smoke test passed")
    print("Device",page.locator("#gpu-note").inner_text())
    browser.close()
