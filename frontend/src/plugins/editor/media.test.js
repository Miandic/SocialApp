import assert from "node:assert/strict";
import test from "node:test";
import { createDocument, emptySource } from "../document.js";
import { localMedia, MAX_FILES, MAX_FILE_SIZE, mediaToken } from "../media/resources.js";
import { applyTemplate, describeTemplate, renderTemplate } from "../templates.js";
import { compatibleFields, createUniform, readFields, schemaError, validValue } from "../uniforms.js";

const picture = { ...createUniform("Image"), name: "photo", label: "Фото" };
const gallery = { ...picture, multiple: true, accept: "image/png, .jpeg", maxSize: 4, maxCount: 2 };
const start = { from: 0, to: 0 };
const file = (name = "picture.png", type = "image/png") => new File(["test"], name, { type });

test("file schemas keep constraints but reject embedded defaults and invalid bounds", () => {
  for (const type of ["Image", "Video", "Audio", "File"]) {
    const uniforms = [{ ...gallery, type }];
    assert.equal(schemaError(uniforms), null);
    assert.deepEqual(readFields({ uniforms }), uniforms);
  }
  for (const patch of [
    { initial: [] }, { initial: localMedia(file()) }, { required: "false" }, { multiple: 1 },
    { maxCount: 0 }, { maxCount: MAX_FILES + 1 }, { maxCount: 1.5 },
    { maxSize: -1 }, { maxSize: MAX_FILE_SIZE + 1 }, { maxSize: null },
    { accept: "image/png," }, { accept: "image/*\n" }, { accept: "image" },
  ]) assert.ok(schemaError([{ ...gallery, ...patch }]));
});

test("paste suggestions and Apply enforce MIME family, extension, size and count", () => {
  const files = [file(), file("B.JPEG", "image/jpeg")];
  const entries = files.map(localMedia);
  const fields = [gallery, { ...picture, name: "other" }, { ...gallery, type: "Audio", name: "music" }];
  assert.deepEqual(compatibleFields(fields, files), [gallery]);
  assert.deepEqual(compatibleFields(fields, []), []);
  assert.ok(validValue(gallery, entries));
  assert.ok(validValue({ ...gallery, required: false }, null));
  for (const invalid of [null, [], files, [...entries, entries[0]], [localMedia(file("B.jpeg", "audio/mp3"))],
    [localMedia(file("B.gif", "image/gif"))], [{ ...entries[0], size: 5 }], [{ ...entries[0], ref: 'a" b' }]])
    assert.equal(validValue(gallery, invalid), false);
  assert.equal(validValue(picture, entries), false);
});

test("gallery substitution uses references only, preserving order and independent insertions", () => {
  const template = describeTemplate({
    html: '<div data-media-gallery="{{photo}}"></div>',
    css: '.frame { --gallery: {{photo}}; }',
    js: "const photos = {{photo}};",
    uniforms: [gallery],
  });
  const photo = [localMedia(file('"><script>.png')), localMedia(file())];
  assert.throws(() => applyTemplate(emptySource, start, template, {}), /Фото/);
  const first = applyTemplate(emptySource, start, template, { photo });
  for (const tab of ["html", "css", "js"]) {
    assert.ok(first.source[tab].includes(photo.map(mediaToken).join(" ")));
    assert.ok(!first.source[tab].includes("<script>"));
  }
  const next = localMedia(file());
  const range = { from: first.cursor, to: first.cursor };
  const second = applyTemplate(first.source, range, template, { photo: [next] });
  assert.deepEqual(first.source.media, photo);
  assert.deepEqual(createDocument(second.source).media, [...photo, next]);
  assert.deepEqual(createDocument({ ...second.source, html: mediaToken(next), css: "", js: "" }).media, [next]);
});

test("an image works in src and in quoted or unquoted CSS URLs", () => {
  const image = localMedia(file());
  const token = mediaToken(image);
  const source = renderTemplate(describeTemplate({
    html: `<img style="background:url('{{photo}}')" src="{{photo}}">`,
    css: `b {background:url({{photo}})} a {background:url("{{photo}}")}`,
    js: "",
    uniforms: [picture],
  }), { photo: [image] }, { id: "p-a" });
  assert.ok(source.html.includes(`src="${token}"`));
  assert.ok(source.html.includes(`url('${token}')`));
  assert.equal(source.css.split(`url("${token}")`).length, 3);
});

test("reusing a public asset keeps one binding, independent of optional sender files", () => {
  const { file: unused, ...metadata } = localMedia(file());
  const asset = { ...metadata, id: crypto.randomUUID() };
  const template = describeTemplate({
    html: '<img src="' + mediaToken(asset) + '"><img src="{{photo}}">',
    css: "", js: "", resources: ["https://example.test", "media:" + JSON.stringify(asset)],
    uniforms: [{ ...picture, required: false }],
  });
  const first = renderTemplate(template, { photo: null }, { id: "p-a" });
  assert.deepEqual(first.media, [asset]);
  assert.ok(first.html.includes('src=""'));
  const second = applyTemplate(first, start, template, { photo: [] });
  assert.deepEqual(second.source.media, [asset]);
});
