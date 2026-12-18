import { expect, test } from "@playwright/test";

const ROUTES = ["/", "/app", "/steward", "/contribute", "/nmc", "/nmc/login"] as const;

test.describe("GaliPark End-to-End Smoke Suite", () => {
  for (const route of ROUTES) {
    test(`renders ${route} cleanly without overflow, runtime errors, or forbidden copy`, async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      page.on("pageerror", (err) => {
        pageErrors.push(err.message);
      });

      await page.goto(route, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(450);

      expect(pageErrors).toEqual([]);

      const textContent = await page.locator("body").innerText();
      expect(textContent).not.toContain("\u2014");
      expect(textContent).not.toMatch(/\b(V2|v2|AI-powered|Voice AI|Next-Gen)\b/);

      const overflow = await page.evaluate(() => {
        return (
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth
        );
      });
      expect(overflow).toBe(false);

      const hasRoundedFullButtons = await page.evaluate(() => {
        const els = Array.from(document.querySelectorAll("button, a"));
        return els.some((el) => el.className.includes("rounded-full"));
      });
      expect(hasRoundedFullButtons).toBe(false);

      const logoLoaded = await page.evaluate(() => {
        const imgs = Array.from(document.querySelectorAll("img"));
        const visibleLogos = imgs.filter((i) => {
          if (i.getAttribute("src") !== "/assets/logo.webp") return false;
          const style = window.getComputedStyle(i);
          return style.display !== "none" && i.offsetParent !== null;
        });
        return (
          visibleLogos.length > 0 &&
          visibleLogos.every((img) => img.complete && img.naturalWidth > 0)
        );
      });
      expect(logoLoaded).toBe(true);
    });
  }

  test("landing hero specs and CTA navigation to /app", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("heading", { level: 1, name: /in Nagpur's lanes/i })
    ).toBeVisible();
    await expect(page.locator("text=3 Zones >> visible=true")).toBeVisible();
    await expect(page.locator("text=0 Sensors >> visible=true")).toBeVisible();
    await expect(page.locator("text=10 min >> visible=true")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Find Parking by Voice" })
    ).toBeVisible();

    await page.getByRole("link", { name: "Open GaliPark App" }).click();
    await expect(page).toHaveURL(/\/app$/);
  });

  test("live voice dock uses neural WebRTC engine only and zero fallback copy", async ({
    page,
  }) => {
    await page.goto("/app", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("button", { name: /Speak with Tara \(Live\)/i })
    ).toBeVisible();

    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toMatch(/Direct Voice|Switch to Direct Voice|Retry WebRTC/i);

    for (const route of ["/app", "/steward"] as const) {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      const voiceImgLoaded = await page.evaluate(() => {
        const imgs = Array.from(document.querySelectorAll("img"));
        const voice = imgs.find(
          (i) => i.getAttribute("src") === "/assets/voice-ai.webp"
        );
        return Boolean(voice && voice.complete && voice.naturalWidth > 0);
      });
      expect(voiceImgLoaded).toBe(true);
    }
  });

  test("contribute page removes dataset export and renders 3-step spot form", async ({
    page,
  }) => {
    await page.goto("/contribute", { waitUntil: "domcontentloaded" });
    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toMatch(/GeoJSON|CC-BY-4\.0/i);
    await expect(
      page.getByRole("button", { name: "Use My Location" })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Take Photo" })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Share Parking Spot" })
    ).toBeVisible();
  });

  test("nmc route enforces authority login gate before mounting operations console", async ({
    page,
  }) => {
    await page.goto("/nmc", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("button", { name: "Sign In to Operations Console" })
    ).toBeVisible();
    await expect(page.getByText("Monitored Kerb Capacity")).toHaveCount(0);

    await page.getByRole("button", { name: "Fill Demo Credentials" }).click();
    await expect(page.locator("#nmc-identifier")).toHaveValue(
      "nmc.sitabuldi@nagpur.gov.in"
    );
  });
});
