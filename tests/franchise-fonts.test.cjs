const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const ts = require("typescript");
const renderer = require("../components/new/franchise-art/renderer.js");

function draw(key, letter, font, custom) {
  const paths = [],
    text = [],
    images = [];
  const ctx = {
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
    transform() {},
    beginPath() {},
    roundRect() {},
    fillRect() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 78,
      actualBoundingBoxAscent: 80,
      actualBoundingBoxDescent: 0,
    }),
    fill(path) {
      if (path) paths.push(path);
    },
    fillText(value) {
      text.push([value, this.font]);
    },
    drawImage(image) {
      if (image) images.push(image);
    },
  };
  renderer.renderAsset(
    { width: 512, height: 512, getContext: () => ctx },
    key,
    { color: "#2468de", letter, font },
    null,
    custom,
  );
  return { paths, text, images };
}

test("the classic H outline survives old projects and is replaced in every branded asset", (t) => {
  global.Path2D = class {};
  t.after(() => delete global.Path2D);
  const png = { width: 200, height: 270 };
  for (const key of ["icon", "logo", "avatar", "start"]) {
    for (const letter of ["H", "Н"]) {
      assert.ok(draw(key, letter).paths.length);
      assert.ok(draw(key, letter, "").paths.length);
      for (const family of ["Rubik", "Unbounded", "Lobster"]) {
        const font = family.toLowerCase();
        const weight = font === "lobster" ? 400 : 900;
        const result = draw(key, letter, font);
        assert.deepEqual(result.paths, []);
        assert.deepEqual(result.text, [
          [letter, weight + " 116px " + family + ", system-ui, sans-serif"],
        ]);
        assert.deepEqual(draw(key, letter, font, png), {
          text: [],
          paths: [],
          images: [png],
        });
      }
    }
    assert.match(draw(key, "М").text[0][1], /^800 116px Manrope/);
  }
});

test("font choices require both Latin and Cyrillic, optional failures stay isolated", async (t) => {
  global.document = {
    fonts: {
      async load(font, letter) {
        if (font === "900 116px Unbounded" && letter === "Я") return [];
        if (font === "900 116px Rubik" && letter === "H") throw Error();
        return [{}];
      },
    },
  };
  t.after(() => delete global.document);
  assert.deepEqual(await renderer.loadMarkFonts(), ["", "lobster"]);
  for (const invalid of ["Arial", null, 0, "__proto__", ["rubik"]])
    assert.equal(renderer.isMarkFont(invalid), false);
});

const artwork = ts.transpileModule(
  fs.readFileSync(require.resolve("../app/new/franchises/artwork.tsx"), "utf8"),
  {
    fileName: "artwork.tsx",
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

function editor(config, available = ["", "rubik", "unbounded", "lobster"]) {
  const elements = [],
    frames = [],
    changes = [],
    assets = [];
  const jsx = (_, props) => {
    elements.push(props);
  };
  const api = {},
    deps = {
      react: {
        useRef: (current) => ({ current }),
        useState: (value) => [value, () => {}],
        useEffect: (run) => run(),
      },
      "react/jsx-runtime": { jsx, jsxs: jsx },
      "@/lib/state": { useText: () => (ru) => ru },
      "./model": { screenNames: {} },
      "@/components/new/franchise-art/renderer": {
        ...renderer,
        loadMarkFonts: async () => available,
        landscape: () => ({}),
        canvas: () => ({}),
        renderAsset: (_, key, state) => assets.push([key, state.font]),
        readLogo: async (src) => ({ toDataURL: () => src }),
        blobOf: async () => new Blob(),
        icoFile: async () => new Blob(),
        zip: (entries) => {
          api.project = Object.fromEntries(entries)["style.json"];
        },
        save() {},
      },
    };
  new Function(
    "exports",
    "require",
    "requestAnimationFrame",
    "document",
    artwork,
  )(
    api,
    (key) => deps[key] || { default: {} },
    (run) => frames.push(run),
    { querySelector: () => null, fonts: { load: async () => [{}] } },
  );
  api.Artwork({
    config,
    ready: true,
    draft: api.artDraft(config),
    change: (data, draft) => changes.push({ data, draft }),
    onWork() {},
  });
  return {
    api,
    changes,
    assets,
    select: (id) => elements.find((e) => e["data-mark-font"] === id).onClick(),
    async download() {
      await frames[0]();
      await elements.find((e) => e.children === "Скачать комплект").onClick();
      return JSON.parse(await api.project.text());
    },
    async restore(project) {
      const file = new Blob([JSON.stringify(project)]);
      elements
        .find((e) => e.accept === ".json")
        .onChange({ target: { files: [file] } });
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test("franchise edits, ZIP, new and legacy JSON preserve the requested artwork", async () => {
  const config = { Name: "Studio", Business: { BrandMark: "Н" }, Screens: {} };
  const original = editor(config);
  original.select("lobster");
  const { data, draft } = original.changes[0];
  assert.equal(draft.changed, true);
  assert.deepEqual(data.Business, { BrandMark: "Н", BrandFont: "lobster" });
  const selected = editor({ ...config, ...data });
  const project = await selected.download();
  assert.equal(project.font, "lobster");
  assert.ok(selected.assets.length >= 4);
  assert.ok(selected.assets.every(([, font]) => font === "lobster"));
  await original.restore(project);
  assert.equal(original.changes[1].data.Business.BrandFont, "lobster");
  await selected.restore({ ...project, font: "unknown" });
  assert.equal(selected.changes.length, 0);
  delete project.font;
  project.logo = "data:image/png;base64,fixture";
  await selected.restore(project);
  assert.equal(selected.changes[0].data.Business.BrandFont, "");
  assert.equal(selected.changes[0].draft.custom.toDataURL(), project.logo);
});

test("saving does not publish fallback glyphs when the selected font is missing", async () => {
  const config = {
    Name: "Studio",
    Business: { BrandFont: "rubik" },
    Screens: {},
  };
  const { api, assets } = editor(config, [""]);
  const draft = { ...api.artDraft(config), changed: true };
  await assert.rejects(api.materializeArt(config, draft, assert.fail), /Шрифт/);
  assert.deepEqual(assets, []);
});
