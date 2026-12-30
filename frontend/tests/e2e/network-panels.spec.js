import { build } from "esbuild";
import { test, expect } from "@playwright/test";

// Mount the host controls without a session, real DNS traffic or a running plugin.
async function mount(page, language) {
  const { outputFiles } = await build({
    bundle: true, write: false, outdir: "out", jsx: "automatic",
    stdin: {
      resolveDir: process.cwd(), loader: "jsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { NetworkPrompt, NetworkActivity } from "./src/plugins/runtime/NetworkPanels.jsx";
        import { setLanguage } from "./src/shared/i18n.js";
        import "./src/style.css";
        setLanguage("${language}");
        const root = createRoot(document.querySelector("main"));
        const origins = ["https://service.test", "http://[::1]:8080", "http://192.168.1.3"];
        const stats = { requests: 4, sent: 28, received: 392, active: 1, origins };
        function decide(allowed, remember) {
          window.decision = [allowed, remember];
          root.render(<NetworkActivity stats={stats} allowed={[origins[0]]} denied={[origins[1]]}
            onClose={() => root.unmount()} onStop={() => window.action = "stop"}
            onRevoke={() => window.action = "revoke"} />);
        }
        root.render(<NetworkPrompt origins={origins} onDecision={decide} canRemember />);
      `,
    },
  });
  await page.setContent('<main style="width:min(100%,520px)"></main>');
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith(".js")).text });
}

for (const width of [320, 1280]) {
  test(`Manual DNS and network controls at ${width}px`, async ({ page }) => {
    const ru = width === 320;
    await page.setViewportSize({ width, height: 680 });
    const queries = [];
    await page.route("https://dns.google/**", route => {
      const { searchParams } = new URL(route.request().url());
      const ipv4 = searchParams.get("type") === "A";
      queries.push(searchParams.get("name"));
      return route.fulfill({
        headers: { "Access-Control-Allow-Origin": "*" },
        json: { Status: 0, Answer: [ipv4 ? { type: 1, data: "8.8.8.8" } : { type: 28, data: "fd00::1" }] },
      });
    });
    await mount(page, ru ? "ru" : "en");
    const prompt = page.locator(".network-prompt");
    await expect(prompt).toContainText("Google Public DNS");
    await expect(prompt).toContainText("https://service.test:443");
    await expect(prompt).toContainText("http://[::1]:8080");
    await expect(prompt.locator('[data-space="loopback"]')).toHaveCount(1);
    await expect(prompt.locator('[data-space="local"]')).toHaveCount(1);
    await expect(prompt.locator('[data-space="unknown"]')).toHaveCount(1);
    expect(await prompt.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(queries).toEqual([]);
    await page.getByRole("button", { name: "Resolve" }).click();
    await expect(prompt).toContainText("fd00::1");
    await expect(prompt).toContainText("8.8.8.8");
    await expect(prompt.locator('[data-space="local"]')).toHaveCount(2);
    expect(queries).toEqual(["service.test", "service.test"]);
    await page.route("https://dns.google/**", route => route.abort());
    await page.getByRole("button", { name: "Resolve" }).click();
    await expect(prompt).toContainText(ru ? "Не удалось определить адрес" : "Could not determine the address");
    await expect(prompt.locator('[data-space="public"]')).toHaveCount(0);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: ru ? "Запретить" : "Allow" }).click();
    expect(await page.evaluate(() => window.decision)).toEqual([!ru, true]);
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator("dd")).toHaveText(["4", "1", "28", "392"]);
    await expect(dialog.locator("li strong")).toHaveText(ru
      ? ["Разрешено", "Запрещено", "Нет разрешения"] : ["Allowed", "Denied", "No permission"]);
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await dialog.getByRole("button", { name: ru ? "Остановить передачу" : "Stop transfers" }).click();
    expect(await page.evaluate(() => window.action)).toBe("stop");
    await dialog.getByRole("button", { name: ru ? "Отозвать доступ" : "Revoke access" }).click();
    expect(await page.evaluate(() => window.action)).toBe("revoke");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });
}
