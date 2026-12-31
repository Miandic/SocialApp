import { expect, openChat, openEditorLibrary, showChats, test } from "./fixtures.js";

const button = (root, name) => root.getByRole("button", { name, exact: true });

// Hit the painted control in page CSS pixels. A locator click inside the
// sandbox would bypass the browser's touch routing between processes.
async function center(frame, selector) {
  const outer = await frame.boundingBox();
  const rect = await frame.contentFrame().locator(selector).evaluate((el) => el.getBoundingClientRect().toJSON());
  return { x: outer.x + rect.x + rect.width / 2, y: outer.y + rect.y + rect.height / 2 };
}

async function tapCounter(frame, expected, selector = "button") {
  const value = frame.contentFrame().locator("b");
  await expect(value).toHaveText(String(expected - 1));
  await expect(frame.locator("..")).toBeInViewport({ ratio: 0.99 });
  const { x, y } = await center(frame, selector);
  await frame.page().touchscreen.tap(x, y);
  await expect(value).toHaveText(String(expected));
}

async function applyCounter(page) {
  await openEditorLibrary(page, { touch: true });
  await button(page, "Added").tap();
  await button(page.locator(".plugin-grid"), "Локальный счётчик").tap();
  await tapCounter(page.locator('iframe[title="Sample"]'), 1);
  await button(page, "Apply").tap();
  await button(page, "Preview").tap();
  await tapCounter(page.locator('iframe[title="Preview"]'), 1);
}

for (const deviceScaleFactor of [1, 2, 3]) {
  const mobile = { isMobile: true, hasTouch: true, deviceScaleFactor };
  test(`sent counter handles tapping, holding and scrolling at DPR ${deviceScaleFactor}`, async ({ app }) => {
    const page = await app.newPage(await app.createAccount("tap"), {
      ...mobile, viewport: { width: 443, height: 992 },
    });
    await showChats(page);
    await openChat(page, "Saved Messages");
    await applyCounter(page);
    await button(page, "Send").tap();
    const frame = page.locator(".message iframe");
    await tapCounter(frame, 1);
    await tapCounter(frame, 2, "b");

    const session = await page.context().newCDPSession(page);
    const touch = (type, ...touchPoints) => session.send("Input.dispatchTouchEvent", { type, touchPoints });
    await touch("touchStart", await center(frame, "button"));
    const menu = page.locator("#msg-ctx-menu");
    await expect(menu).toBeInViewport();
    await touch("touchEnd");
    await expect(frame.contentFrame().locator("b")).toHaveText("2");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    // Give the chat room to scroll while keeping this message in view.
    await page.addStyleTag({ content: `
      #chat-messages::before { content: ''; flex: 0 0 120px; }
      #chat-messages::after { content: ''; flex: 0 0 100%; }
    ` });
    const list = page.locator("#chat-messages");
    await list.evaluate((element) => {
      element.addEventListener("scrollend", () => element.dataset.scrolled = "true", { once: true });
    });
    const { x, y } = await center(frame, "button");
    await touch("touchStart", { x, y });
    for (const delta of [15, 25, 35, 40]) {
      await touch("touchMove", { x, y: y - delta });
    }
    await touch("touchEnd");
    await expect(list).toHaveAttribute("data-scrolled", "true");
    await expect.poll(async () => (await center(frame, "button")).y).toBeLessThan(y - 5);
    await expect(menu).toBeHidden();
    await tapCounter(frame, 3);
  });

  test(`published post counter receives repeated taps at DPR ${deviceScaleFactor}`, async ({ app }) => {
    const page = await app.newPage(await app.createAccount("tap_post"), {
      ...mobile, viewport: { width: 390, height: 844 },
    });
    await applyCounter(page);
    await button(page, "Post").tap();
    const frame = page.locator(".post-card iframe");
    await tapCounter(frame, 1);
    const control = frame.contentFrame().locator("button");
    await control.evaluate((element) => {
      for (const type of ["pointerdown", "pointerup"]) {
        element.addEventListener(type, (event) => {
          element.dataset[type] = event.pointerType;
        });
      }
    });
    await tapCounter(frame, 2, "b");
    await expect(control).toHaveAttribute("data-pointerdown", "touch");
    await expect(control).toHaveAttribute("data-pointerup", "touch");

    // Tap the child of a disabled button, then an empty area of the same
    // frame. The second click confirms that the first tap has been processed.
    await control.evaluate((element) => {
      element.disabled = true;
      document.addEventListener("click", (event) => {
        if (!element.contains(event.target)) element.dataset.outside = "true";
      });
    });
    const digit = await center(frame, "b");
    await page.touchscreen.tap(digit.x, digit.y);
    const area = await frame.locator("..").boundingBox();
    await page.touchscreen.tap(area.x + area.width - 20, digit.y);
    await expect(control).toHaveAttribute("data-outside", "true");
    await expect(control.locator("b")).toHaveText("2");
    await expect(page.locator("#post-view")).toHaveCount(0);
  });
}
