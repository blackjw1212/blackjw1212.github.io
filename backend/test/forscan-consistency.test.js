import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const page = (path) => readFile(new URL(`../../forscan/${path}`, import.meta.url), "utf8");

test("the service page and the tracker give the same oil and cabin-filter intervals", async () => {
  const [service, tracker] = await Promise.all([page("service/index.html"), page("tracker/index.html")]);
  for (const [planName, card] of [["機油＋機油濾芯", "引擎機油 + 洩油螺絲"], ["冷氣濾網", "冷氣濾網（花粉）"]]) {
    const plan = tracker.split("\n").find((line) => line.includes(`name: "${planName}"`));
    const [, km, months] = plan.match(/intervalKm: (\d+), intervalMonths: (\d+)/);
    const line = service.split("\n").find((row) => row.includes(`<h3>${card}</h3>`));
    assert.ok(line.includes(`${Number(km).toLocaleString("en-US")} km / ${months} 月`), `${planName} 兩頁週期不一致`);
  }
});

test("the car is described as the five-door everywhere", async () => {
  assert.doesNotMatch(await page("index.html"), /四門/);
});
