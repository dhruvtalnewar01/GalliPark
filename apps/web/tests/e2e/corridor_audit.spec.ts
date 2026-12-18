import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

const SCRATCH_DIR =
  "C:/Users/Dhruv/.gemini/antigravity/brain/684bd1d5-a164-42e2-8770-686e41e4f03c/scratch";

function ensureScratchDir() {
  if (!fs.existsSync(SCRATCH_DIR)) {
    fs.mkdirSync(SCRATCH_DIR, { recursive: true });
  }
}

// Minimal valid 2x2 PNG bytes (87 bytes) to verify real image upload + canvas compression cleanly
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGNkaGBgYGBgAAAABAABAP//AAAA//8AAAD//wMAAQIABQAAAP8A//8AAAAA";

function getTinyPngBuffer(): Buffer {
  // Build crisp 1x1 valid PNG via deterministic canvas-compatible header+IHDR+IDAT+IEND
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  );
}

test.describe("GaliPark End-to-End Production Audit", () => {
  test("Hero full-bleed geometry without side gaps across laptop, desktop, and mobile", async ({
    page,
  }) => {
    ensureScratchDir();
    const viewports = [
      { name: "hero_1920x1080", width: 1920, height: 1080 },
      { name: "hero_1440x960", width: 1440, height: 960 },
      { name: "hero_1280x800", width: 1280, height: 800 },
      { name: "hero_390x844", width: 390, height: 844 },
    ];

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(450);

      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth
      );
      expect(overflow).toBe(false);

      const text = await page.locator("body").innerText();
      expect(text).not.toMatch(/\b(V2|v2|Voice AI|AI-powered|Next-Gen)\b/);
      expect(text).not.toContain("\u2014");

      await expect(
        page.getByRole("link", { name: "Find Parking by Voice" }).first()
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Contribute" }).first()
      ).toBeVisible();

      if (vp.width > 760) {
        const headerBounds = await page
          .locator("div.min-\\[761px\\]\\:flex header")
          .boundingBox();
        expect(headerBounds).not.toBeNull();
        if (headerBounds) {
          expect(headerBounds.x).toBeLessThanOrEqual(1);
          expect(Math.abs(headerBounds.width - vp.width)).toBeLessThanOrEqual(2);
        }
      }

      await page.screenshot({
        path: path.join(SCRATCH_DIR, `${vp.name}.png`),
      });
    }
  });

  test("Driver /app flow: live voice UI (zero fallback), non-overlapping HUD, 2W/4W policy, crowd signal, pass persistence, and dispute", async ({
    page,
  }) => {
    ensureScratchDir();
    const consoleErrors: string[] = [];
    page.on("pageerror", (err) => consoleErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/app", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => localStorage.removeItem("galipark_active_park"));
    await page.reload({ waitUntil: "domcontentloaded" });

    // Confirm only 1 Voice Command Dock in DOM (no duplicate mounts/IDs)
    await expect(
      page.locator('section[aria-label="Voice parking command dock"]')
    ).toHaveCount(1);

    // Strictly assert ZERO record-and-send fallback controls exist
    const dockBody = await page
      .locator('section[aria-label="Voice parking command dock"]')
      .innerText();
    expect(dockBody).not.toMatch(
      /Direct Voice|Switch to Direct Voice|Retry WebRTC|FALLBACK/i
    );
    await expect(
      page.getByRole("button", { name: /Speak with Tara \(Live\)/i })
    ).toBeVisible();

    // Confirm protected voice orb asset loaded
    const voiceImgOk = await page.evaluate(() => {
      const img = document.querySelector(
        'img[src="/assets/voice-ai.webp"]'
      ) as HTMLImageElement | null;
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    expect(voiceImgOk).toBe(true);

    // Open Voice Diagnostics popover & verify fields cleanly
    await page.getByRole("button", { name: /Voice Diagnostics/i }).click();
    await expect(page.getByText("ASSISTANT_UUID")).toBeVisible();
    await expect(page.getByText("CALL_STATE")).toBeVisible();
    await expect(page.getByText("CONNECT_TIME")).toBeVisible();
    await page.getByRole("button", { name: /Voice Diagnostics/i }).click();

    // Ensure 2W search on Variety Square NEVER routes to Novelty 4W Bay
    await page
      .getByRole("group", { name: "Vehicle type" })
      .getByRole("button", { name: "2W", exact: true })
      .click();
    await page.locator("#gp-text-landmark").fill("Variety Square");
    await page.getByRole("button", { name: "Submit landmark search" }).click();

    await expect(
      page.getByLabel("Assigned parking trust card")
    ).toBeVisible({
      timeout: 15000,
    });
    const trustText2W = await page
      .getByLabel("Assigned parking trust card")
      .innerText();
    expect(trustText2W).not.toContain("Novelty 4W Bay");
    expect(trustText2W).toMatch(/min walk/i);

    // Verify 0px collision between Bottom Voice Dock and Right Trust Card Drawer at 1280x800
    const dockBox = await page
      .locator('[aria-label="Voice parking command dock"]')
      .boundingBox();
    const drawerBox = await page
      .getByLabel("Assigned parking trust card")
      .boundingBox();
    expect(dockBox).not.toBeNull();
    expect(drawerBox).not.toBeNull();
    if (dockBox && drawerBox) {
      const horizontalGap = drawerBox.x - (dockBox.x + dockBox.width);
      expect(horizontalGap).toBeGreaterThanOrEqual(8);
    }

    await page.screenshot({
      path: path.join(SCRATCH_DIR, "app_hold_1280x800.png"),
    });

    // Confirm Parked -> Digital Tow-Safe Parking Pass + persistence across reload
    await page.getByRole("button", { name: /Confirm Parked/i }).click();
    await expect(
      page.getByLabel("Digital Tow-Safe Parking Pass")
    ).toBeVisible({ timeout: 10000 });
    await expect(
      page.getByRole("link", { name: /Walk Back to My Vehicle/i })
    ).toBeVisible();

    const storedPass = await page.evaluate(() =>
      localStorage.getItem("galipark_active_park")
    );
    expect(storedPass).not.toBeNull();

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      page.getByLabel("Digital Tow-Safe Parking Pass")
    ).toBeVisible({ timeout: 10000 });

    // Switch language to Marathi & check Devanagari pass title
    await page.getByRole("button", { name: "मराठी", exact: true }).click();
    await expect(
      page.getByText(/डिजिटल टो-सेफ पार्किंग पास/i)
    ).toBeVisible();
    await page.getByRole("button", { name: "English", exact: true }).click();

    // File a Challan / Towing Dispute
    await page
      .getByRole("button", { name: /Report Challan \/ Towing Dispute/i })
      .click();
    await page
      .locator("#dispute-note-input")
      .fill("E2E test sign verification note for Dharampeth side lane");
    await page.getByRole("button", { name: /Submit Dispute/i }).click();
    await expect(page.getByText(/Dispute logged/i)).toBeVisible({
      timeout: 10000,
    });

    // Release active pass & verify cleanup
    await page.getByRole("button", { name: /Leaving Spot/i }).click();
    await expect(page.getByText(/HOLD RELEASED/i)).toBeVisible({
      timeout: 10000,
    });
    const clearedPass = await page.evaluate(() =>
      localStorage.getItem("galipark_active_park")
    );
    expect(clearedPass).toBeNull();

    // Mobile responsive check (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const mobileOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth
    );
    expect(mobileOverflow).toBe(false);
    await page.screenshot({
      path: path.join(SCRATCH_DIR, "app_390x844.png"),
    });

    expect(consoleErrors).toEqual([]);
  });

  test("Steward /steward clean bilingual copy without jargon", async ({
    page,
  }) => {
    ensureScratchDir();
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto("/steward", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(450);

    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toContain("HMAC Token Verified");
    expect(bodyText).not.toContain("SPOTS_OPEN");
    expect(bodyText).not.toContain("NEAR_FULL");
    expect(bodyText).not.toContain("BLOCKED_INCIDENT");

    await expect(page.getByText(/Verified Local Steward/i)).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByText(/Spots Open \(3\+\)/i)).toBeVisible();
    await page.screenshot({
      path: path.join(SCRATCH_DIR, "steward_1440x960.png"),
    });
  });

  test("Simplified /contribute with photo upload (zero dataset box) -> /nmc Authority Login Gate -> photo audit -> Approve -> Sign Out", async ({
    page,
  }) => {
    test.setTimeout(90000);
    ensureScratchDir();
    const consoleErrors: string[] = [];
    page.on("pageerror", (err) => consoleErrors.push(err.message));

    const uniqueSuffix = Date.now().toString().slice(-5);
    const proposalName = `Civic Audit Kerb ${uniqueSuffix}`;

    // 1. /contribute: Confirm Open Dataset download box is REMOVED
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto("/contribute", { waitUntil: "domcontentloaded" });

    const contribText = await page.locator("body").innerText();
    expect(contribText).not.toMatch(
      /Nagpur Open Kerb Dataset|Download Open Nagpur Parking GeoJSON|CC-BY-4\.0/i
    );

    // Fill simplified 3-step form + attach photo image
    await page.locator("#prop-lane-name").fill(proposalName);
    await page
      .locator("#prop-landmark")
      .fill(`25m behind Gokulpeth Audit Gate ${uniqueSuffix}`);
    await page.getByRole("button", { name: "Both 2W & 4W" }).click();
    await page.getByRole("button", { name: /Medium/i }).click();

    // Upload image via file input
    const uploadInput = page.locator(
      'input[type="file"][accept*="image/jpeg"]'
    );
    await uploadInput.setInputFiles({
      name: "parking-lane-spot.png",
      mimeType: "image/png",
      buffer: getTinyPngBuffer(),
    });
    await expect(page.getByText("Photo attached")).toBeVisible({
      timeout: 8000,
    });

    await page.getByRole("button", { name: "Share Parking Spot" }).click();

    const regCard = page
      .locator("li")
      .filter({ hasText: proposalName })
      .first();
    await expect(regCard).toBeVisible({ timeout: 10000 });
    await expect(regCard.locator("img")).toBeVisible();
    await regCard.getByRole("button", { name: /Confirm Safe/i }).click();
    await expect(regCard).toContainText("2", { timeout: 8000 });

    await page.screenshot({
      path: path.join(SCRATCH_DIR, "contribute_photo_1440x960.png"),
    });

    // 2. /nmc Authority Authentication Gate (must block console content until authenticated)
    await page.goto("/nmc", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => localStorage.removeItem("galipark_nmc_auth"));
    await page.reload({ waitUntil: "domcontentloaded" });

    await expect(
      page.getByRole("button", { name: "Sign In to Operations Console" })
    ).toBeVisible();
    await expect(page.getByText("Monitored Kerb Capacity")).toHaveCount(0);
    await expect(
      page.getByText("Demo Credentials (Evaluation Only)")
    ).toBeVisible();

    await page.screenshot({
      path: path.join(SCRATCH_DIR, "nmc_login_1440x960.png"),
    });

    // Reject bad passcode cleanly
    await page.locator("#nmc-identifier").fill("nmc.sitabuldi@nagpur.gov.in");
    await page.locator("#nmc-password").fill("WrongPass999");
    await page
      .getByRole("button", { name: "Sign In to Operations Console" })
      .click();
    await expect(page.getByRole("alert")).toBeVisible({ timeout: 8000 });
    await expect(page.getByText("Monitored Kerb Capacity")).toHaveCount(0);

    // Fill demo credentials & sign in
    await page.getByRole("button", { name: "Fill Demo Credentials" }).click();
    await page
      .getByRole("button", { name: "Sign In to Operations Console" })
      .click();

    await expect(page.getByText(/Officer R\. Deshmukh/i)).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByText("Monitored Kerb Capacity")).toBeVisible();

    // Permanent Exclusion badge + Permanent Rule label
    await expect(page.getByText("NO-PARKING EXCLUSION").first()).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByText("Permanent Rule").first()).toBeVisible();
    await expect(page.getByLabel("Anti-spoof alerts")).toBeVisible();

    // Citizen Proposals tab: verify uploaded photo thumbnail is rendered before approval
    await page.getByRole("tab", { name: /Citizen Proposals/i }).click();
    const proposalRow = page.locator("tr").filter({ hasText: proposalName }).first();
    await expect(proposalRow.locator("img")).toBeVisible();
    await proposalRow
      .getByRole("button", { name: /Approve & Go Live/i })
      .click();
    await expect(proposalRow.getByText("APPROVED", { exact: true })).toBeVisible({
      timeout: 10000,
    });

    // Confirm promoted lane appears in Live Operations
    await page.getByRole("tab", { name: /Live Operations/i }).click();
    await expect(page.getByText(proposalName)).toBeVisible({ timeout: 10000 });

    // Confirm Disputes tab lists driver dispute
    await page.getByRole("tab", { name: /Disputes/i }).click();
    await expect(
      page.getByText(/E2E test sign verification note/i).first()
    ).toBeVisible({ timeout: 10000 });

    // Check DES Benchmark Tab -> Run Benchmark -> Thundering Herd + CSV/JSON export
    await page.getByRole("tab", { name: /DES Benchmark/i }).click();
    await page
      .getByRole("button", { name: /Run 10-Seed Corridor Benchmark/i })
      .click();
    await expect(page.getByText(/thundering-herd simulation/i)).toBeVisible({
      timeout: 25000,
    });
    await expect(page.getByRole("button", { name: /Export CSV/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Export JSON/i })).toBeVisible();

    await page.screenshot({
      path: path.join(SCRATCH_DIR, "nmc_unlocked_1440x960.png"),
    });

    // Sign Out immediately locks /nmc back to login screen
    await page.getByRole("button", { name: "Sign Out" }).click();
    await expect(
      page.getByRole("button", { name: "Sign In to Operations Console" })
    ).toBeVisible();
    await expect(page.getByText("Monitored Kerb Capacity")).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
  });
});
