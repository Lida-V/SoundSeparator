// ローカルサーバー起動後、Playwright と Chromium のある環境で
// node tests/i18n_browser.cjs [ポート番号] を実行する。音声は合成し、モデルは使用しない。
"use strict";
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function checkEditor(page) {
  const responses = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/denoise") responses.push(response.status());
  });
  await page.evaluate(async () => {
    const samples = Float32Array.from({ length: 88200 }, (_, i) =>
      0.02 * Math.sin(i * i * 0.31) + (i < 30000 ? 0 : 0.3 * Math.sin(i * 0.13)));
    const meta = { tracks: [
      { name: "residual", label: "Undetected / other", color: "#888888" },
      { name: "drums", label: "編集済み", color: "#00ff00", volumeDb: -3 },
    ] };
    const files = [{ name: "project.json", data: new TextEncoder().encode(JSON.stringify(meta)) }];
    for (let i = 0; i < 2; ++i) {
      files.push({ name: "track_" + i + ".wav", data: encodeWav([samples, samples], 44100) });
    }
    window.missingWav = new File([makeZip(files.slice(0, 2))], "broken.ssproj");
    await loadProject(new File([makeZip(files)], "test.ssproj"));
    setActiveTrack(0);
    $("md-sens").value = "0.3";
    $("md-sens").dispatchEvent(new Event("input"));
    window.originalSamples = tracks.map(track => track.chans[0].slice());
  });
  await page.click("#tool-denoise");
  for (const lang of ["en", "zh-CN", "ja"]) {
    const ready = page.waitForResponse(r => r.url().endsWith("/api/models?lang=" + lang));
    await page.selectOption("#lang-select", lang);
    assert.equal((await ready).status(), 200);
    assert.equal(await page.evaluate(() =>
      tracks[0].btnM.title === t("track.mute") &&
      $("md-sens-val").textContent === t("midi.sens_high") &&
      $("zip-btn").textContent === t("editor.zip_btn_count", { n: 2 }) &&
      tracks[1].label === "編集済み" && tracks[1].volumeDb === -3), true);
    for (const scope of ["active", "all"]) {
      responses.length = 0;
      await page.evaluate(() => {
        selection = { start: 0, end: 0.5 };
        renderSelection();
        updateToolbar();
      });
      await page.selectOption("#dn-scope", scope);
      await page.click("#dn-run");
      await page.waitForFunction(() => !editorBusy);
      assert.deepEqual(responses, scope === "active" ? [200] : [200, 200]);
      const changed = () => page.evaluate(() => tracks.map((track, i) =>
        track.chans[0].some((v, j) => v !== window.originalSamples[i][j])));
      assert.deepEqual(await changed(), [true, scope === "all"]);
      await page.click("#tool-undo");
      assert.deepEqual(await changed(), [false, false]);
    }
    console.log(lang, "ノイズ除去・取り消し・表示の更新 OK");
  }
  await page.evaluate(() => { tracks[1].label = "Undetected _ other"; });
  const download = page.waitForEvent("download");
  await page.click("#zip-btn");
  const bytes = require("node:fs").readFileSync(await (await download).path());
  const names = await page.evaluate(data =>
    [...parseZip(Uint8Array.from(atob(data), c => c.charCodeAt(0))).keys()], bytes.toString("base64"));
  assert.deepEqual(names, ["test_Undetected _ other.wav", "test_Undetected _ other_2.wav", "separation.json"]);
  await page.evaluate(() => loadProject(window.missingWav));
  assert.match(await page.textContent("#error-message"), /track_1\.wav/);
}

async function main() {
  const url = "http://127.0.0.1:" + Number(process.argv[2] || 8765);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
    const page = await browser.newPage({ locale: "en-US" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(url + "/?lang=ja");
    assert.equal(await page.getAttribute("html", "lang"), "ja");
    await page.selectOption("#lang-select", "zh-CN");
    await page.reload();
    assert.equal(await page.getAttribute("html", "lang"), "zh-CN");
    await page.goto(url + "/?lang=ja");
    await page.evaluate(() => modelCatalogReady);
    await checkEditor(page);
    assert.deepEqual(errors, []);
    console.log("言語指定・ZIP・欠損ファイルの案内 OK");
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
