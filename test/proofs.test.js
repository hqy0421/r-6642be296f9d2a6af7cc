import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";

import {inspectBoard} from "../public/analysis/inspection.js";
import {summarizeProof} from "../public/analysis/proof-metrics.js";
import {blend} from "../public/materials/colour.js";
import {addRecipe, getLibrary, removeRecipe} from "../public/materials/palette-library.js";
import {shiftedMask} from "../public/materials/offset.js";
import {recipe, recipes} from "../public/materials/recipes.js";
import {chooseVariants, variationModel} from "../public/materials/variation.js";
import {emptyBoard, readBoard} from "../public/model/board.js";
import {recordRun} from "../public/model/print-run.js";
import {buildArtifact, pathsFor} from "../public/output/artifacts.js";
import {stripLayout, stripSVG, variationsCSV} from "../public/output/proof-strip.js";
import {generateSwatch, printableRun} from "../public/output/run-sheet.js";
import {RunDesk, importRun} from "../public/workspace/run-desk.js";

const demo = key => readBoard(JSON.parse(readFileSync(new URL("../public/samples/" + key + ".json", import.meta.url), "utf8")));
const time = () => new Date("2025-05-03T13:00:00Z");

function memory() {
  const data = new Map();
  return {getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value)};
}

test("proof pigment uses the native opening vectors and leaves support decisions intact", () => {
  const board = demo("loose");
  const plain = generateSwatch(board, recipes[0]);
  const layout = pathsFor(board);
  assert.ok(plain.includes(layout.opening));
  assert.doesNotMatch(plain, /data-shape="bridge"/);
  assert.match(generateSwatch(board, recipes[0], true), /data-shape="detached"/);
  assert.equal(inspectBoard(board).canCut, false);
  assert.throws(() => buildArtifact(board, "cut"), /悬空/);
  assert.equal(summarizeProof(demo("bridged"), recipes[1]).dimensions.bridgeMm2, 20);
});

test("layer order changes coating while the underlying paper and dimensions stay stable", () => {
  const reversed = recipe({...recipes[1], passes: [...recipes[1].passes].reverse()});
  const board = demo("bridged");
  const left = summarizeProof(board, recipes[1]);
  const right = summarizeProof(board, reversed);
  assert.notEqual(left.palette.final, right.palette.final);
  assert.deepEqual(left.dimensions, right.dimensions);
  assert.equal(blend("#111122", "#ffff00", 0), "#111122");
  assert.equal(blend("#111122", "#ffff00", 1), "#ffff00");
});

test("archival marks and earlier board contents survive reopen and duplicate import", () => {
  const storage = memory();
  const active = new RunDesk(storage, time, () => "demo-id");
  const record = active.add(demo("loose"), recipes[0]);
  const other = new RunDesk(storage, time, () => "second-id");
  const updated = active.update(record.id, {status: "repeat", comment: "Use fewer passes"});
  assert.throws(() => other.update(record.id, {status: "approved", comment: ""}), /重读/);
  const reread = new RunDesk(storage, time);
  assert.deepEqual(reread.get(record.id), updated);
  const incoming = importRun(JSON.stringify(updated));
  assert.equal(reread.receive(incoming).seen, true);
  assert.equal(reread.state.list.length, 1);
  assert.match(printableRun(incoming, true), /Use fewer passes/);
  assert.match(printableRun(incoming, true), /viewBox="0 0 28 20"/);
});

test("limited variation produces actual independent samples and a true sized strip", () => {
  const board = demo("bridged");
  const model = variationModel(recipes[1], [10, 7], 2);
  assert.equal(model.scenarios.length, 9);
  assert.equal(model.center.nominal, true);
  assert.ok(model.lowest.ratio <= model.center.ratio && model.highest.ratio >= model.center.ratio);
  const spec = {size: "a4", columns: "double"};
  const rows = chooseVariants(model, 3, "balanced");
  const svg = stripSVG(board, model, rows, spec);
  assert.match(svg, /width="210mm" height="297mm"/);
  assert.equal((svg.match(/data-variant=/g) || []).length, 3);
  assert.ok(stripLayout(board, spec).capacity >= 3);
  assert.match(variationsCSV(board, model), /纸色.*覆盖/);
});

test("named recipes can be recalled independently and reject normalized duplicate names", () => {
  const storage = memory();
  addRecipe(storage, "blue setup", recipes[1]);
  const saved = getLibrary(storage)[0].recipe;
  assert.equal(saved.label, recipes[1].label);
  assert.deepEqual(saved.passes.map(({label, ink, cover}) => ({label, ink, cover})), recipes[1].passes
    .map(({label, ink, cover}) => ({label, ink, cover})));
  assert.ok(saved.passes.every(pass => pass.shiftX === undefined));
  assert.throws(() => addRecipe(storage, "BLUE SETUP", recipes[0]), /存在/);
  removeRecipe(storage, "blue setup");
  assert.equal(getLibrary(storage).length, 0);
});

test("printable proof escapes names and references the captured native geometry", () => {
  const input = demo("bridged");
  const board = readBoard({...input, title: "A < B"});
  const record = recordRun("paper-a", board, recipes[0], time());
  const text = printableRun(record);
  assert.match(text, /A &lt; B/);
  assert.doesNotMatch(text, /A < B/);
  assert.ok(text.includes(pathsFor(board).opening));
});

test("pass shifts are whole cells, default to zero and are rejected outside the range", () => {
  const base = recipes[1];
  assert.deepEqual(base.passes.map(pass => [pass.shiftX, pass.shiftY]), [[0, 0], [0, 0]]);
  const moved = recipe({
    ...base,
    passes: base.passes.map((pass, i) => ({...pass, shiftX: i, shiftY: i ? -i : 0})),
  });
  assert.deepEqual(moved.passes.map(pass => [pass.shiftX, pass.shiftY]), [[0, 0], [1, -1]]);
  assert.throws(() => recipe({...base, passes: [{...base.passes[0], shiftX: 1.5}]}), /整格偏移/);
  assert.throws(() => recipe({...base, passes: [{...base.passes[0], shiftY: 97}]}), /整格偏移/);
  assert.throws(() => recipe({...base, passes: [{...base.passes[0], shiftX: "2"}]}), /整格偏移/);
});

test("a shifted mask moves whole cells and drops everything beyond the sheet edge", () => {
  const board = emptyBoard("偏移稿", 6, 5, 1);
  const opening = Uint8Array.from({length: 30}, (_, i) => (i === 7 || i === 8 ? 1 : 0));
  const indices = mask => [...mask].map((value, i) => (value ? i : -1)).filter(i => i >= 0);
  const right = shiftedMask(opening, 6, 5, 1, 0);
  assert.deepEqual(indices(right), [8, 9]);
  const offSheet = shiftedMask(opening, 6, 5, 3, 0);
  assert.deepEqual(indices(offSheet), [10, 11]);
  const down = shiftedMask(opening, 6, 5, 0, 2);
  assert.deepEqual(indices(down), [19, 20]);
  const far = shiftedMask(opening, 6, 5, 0, 10);
  assert.equal(far.some(Boolean), false);
});

test("the swatch draws each pass at its own shifted position in original order, clipped to the sheet", () => {
  const board = demo("bridged");
  const base = recipes[1];
  const setup = recipe({
    ...base,
    passes: base.passes.map((pass, i) => ({...pass, shiftX: i === 0 ? 0 : 1, shiftY: 0})),
  });
  const svg = generateSwatch(board, setup);
  const layerPaths = svg.match(/data-shape="pass"/g) || [];
  assert.equal(layerPaths.length, 2);
  assert.match(svg, /data-pass="1"/);
  assert.match(svg, /data-pass="2"/);
  assert.match(svg, /clip-path="url\(#sheet-edge\)"/);
  assert.match(svg, /移出纸边/);
  // 第一遍留在原位，仍是原稿的原生开口。
  const firstPath = svg.match(/data-pass="1"[^>]* d="([^"]+)"/)[1];
  assert.equal(firstPath, pathsFor(board).opening);
  // 第二遍整体右移一格，路径坐标必须随之改变且仍被同一纸幅裁住。
  const secondPath = svg.match(/data-pass="2"[^>]* d="([^"]+)"/)[1];
  assert.notEqual(secondPath, pathsFor(board).opening);
  // 只画到第一遍的干样不含第二遍路径。
  const partial = generateSwatch(board, setup, false, 0);
  assert.match(partial, /data-pass="1"/);
  assert.doesNotMatch(partial, /data-pass="2"/);
});

test("archived runs keep the actual shifted positions even after the live recipe changes again", () => {
  const storage = memory();
  const desk = new RunDesk(storage, time, () => "shift-id");
  const board = demo("bridged");
  const base = recipes[1];
  const shifted = recipe({
    ...base,
    passes: base.passes.map((pass, i) => ({...pass, shiftX: i === 0 ? 0 : 2, shiftY: 0})),
  });
  const saved = desk.add(board, shifted);
  assert.deepEqual(saved.recipe.passes.map(pass => pass.shiftX), [0, 2]);
  // 之后当前配方把偏移改成别的值，已存记录与交接纸样仍照保存时的位置。
  const changed = recipe({
    ...base,
    passes: base.passes.map(pass => ({...pass, shiftX: 0, shiftY: 4})),
  });
  const reopened = new RunDesk(storage, time).get(saved.id);
  assert.deepEqual(reopened.recipe.passes.map(pass => [pass.shiftX, pass.shiftY]), [[0, 0], [2, 0]]);
  const handoff = printableRun(reopened, true);
  const archivedPath = handoff.match(/data-pass="2"[^>]* d="([^"]+)"/)[1];
  const livePath = generateSwatch(board, changed).match(/data-pass="2"[^>]* d="([^"]+)"/)[1];
  assert.notEqual(archivedPath, livePath);
  const exported = JSON.parse(JSON.stringify(reopened));
  assert.deepEqual(importRun(JSON.stringify(exported)).recipe.passes, reopened.recipe.passes);
});

test("saved presets stay ordinary proofs without shifts while the desk can still offset a run", () => {
  const storage = memory();
  const base = recipes[1];
  const shifted = recipe({
    ...base,
    passes: base.passes.map((pass, i) => ({...pass, shiftX: i + 1, shiftY: 0})),
  });
  addRecipe(storage, "套刷预设", shifted);
  const preset = getLibrary(storage)[0].recipe;
  // 预设是普通试刷：偏移不随收藏保存，另开时各遍回到原位。
  assert.ok(preset.passes.every(pass => pass.shiftX === undefined && pass.shiftY === undefined));
  assert.equal(generateSwatch(demo("bridged"), recipe(preset)).match(/data-shape="pass"/g).length, 2);
  removeRecipe(storage, "套刷预设");
  assert.equal(getLibrary(storage).length, 0);
});

