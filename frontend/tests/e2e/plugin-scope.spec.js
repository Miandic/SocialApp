import { expect, test } from "@playwright/test";
import { applyTemplate, describeTemplate } from "../../src/plugins/templates.js";

const empty = { html: "", css: "", js: "" };
const start = { from: 0, to: 0 };

function insert(source) {
  return applyTemplate(empty, start, describeTemplate(source), {}, "p-one").source;
}

test("static markup, CSS and fragment links use local names without touching text, colors or external URLs", () => {
  const { html, css } = insert({
    html: `<label for="abc" aria-controls="abc future">#abc .tab</label>
      <input id=abc class="tab tab-long" aria-labelledby="future">
      <svg><linearGradient id="grad"/><path fill="url(#grad)" style="stroke: #abc"/></svg>
      <a href="#abc">abc</a><a href="other#abc">other</a>
      <style>.tab { background: url('#grad') }</style>`,
    css: `/* #abc .tab */ @media (min-width: 1px) {
      #abc.tab:is(.tab-long, .future), [for="abc"], [class~=tab] {
        color: #abc; content: "#abc .tab"; filter: url(#grad);
      }
    }`,
  });
  expect(html).toContain('for="p-one-abc" aria-controls="p-one-abc p-one-future">#abc .tab</label>');
  expect(html).toContain('id=p-one-abc class="p-one-tab p-one-tab-long"');
  expect(html).toContain('fill="url(#p-one-grad)" style="stroke: #abc"');
  expect(html).toContain('href="#p-one-abc">abc</a>');
  expect(html).toContain('href="other#abc"');
  expect(html).toContain(".p-one-tab { background: url('#p-one-grad') }");
  expect(css).toContain("/* #abc .tab */");
  expect(css).toContain("#p-one-abc.p-one-tab:is(.p-one-tab-long, .p-one-future)");
  expect(css).toContain('[for="p-one-abc"]');
  expect(css).toContain("[class~=p-one-tab]");
  expect(css).toContain('color: #abc; content: "#abc .tab"; filter: url(#p-one-grad)');
});

test("insertion preserves the author's script including native DOM calls and dynamic values", () => {
  const script = `const id = "abc";
const el = document.getElementById(id);
document.querySelector("#abc .tab");
el.classList.toggle("active");
el.innerHTML = '<div id="abc" class="tab"></div>';
const target = plugin.querySelector("#" + id + " .tab");
target.id = plugin.id("target");`;
  const { js } = insert({ html: '<div id="abc" class="tab"></div>', js: script });
  expect(js).toBe(';plugin.run("p-one", (plugin) => {\n' + script + "\n});");
  expect(insert({ html: "<b>Text</b>", js: "" }).js).toBe("");
});

test("a modifier scopes its wrapper without rewriting the selection or existing message", () => {
  const source = {
    html: '<b id="a" class="tag">$& {{text}}</b>',
    css: "#a.tag { color: red }",
    js: 'const x = document.getElementById("a");',
  };
  const template = describeTemplate({
    kind: "Modifier",
    html: '<span id="a" class="tag">{{selection}}</span>',
    css: "#a.tag { color: blue }",
    js: 'const x = plugin.querySelector("#a.tag");',
  });
  const result = applyTemplate(source, { from: 0, to: source.html.length }, template, {}, "p-two");
  expect(result.source.html).toBe(
    '<span data-df="p-two" id="p-two-a" class="p-two-tag">' + source.html + "</span>",
  );
  expect(result.source.css).toBe(source.css + "\n\n#p-two-a.p-two-tag { color: blue }");
  expect(result.source.js.startsWith(source.js)).toBe(true);
  expect(result.source.js).toContain('plugin.querySelector("#a.tag")');
  expect(result.cursor).toBe(result.source.html.length);
});

test("a re-saved document nests plugin scopes without modifying the inner JavaScript", () => {
  const original = insert({
    html: '<span id="word" class="{{id}}-item"></span>',
    css: "#word.{{id}}-item { opacity: 1 }",
    js: 'plugin.getElementById("word");',
  });
  expect(original.html).toContain('id="p-one-word" class="p-one-item"');
  const copy = describeTemplate(original);
  const a = applyTemplate(empty, start, copy, {});
  const b = applyTemplate(a.source, { from: a.cursor, to: a.cursor }, copy, {});
  const ids = [...b.source.html.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
  expect(new Set(ids).size).toBe(2);
  for (const id of ids) {
    expect(b.source.css).toContain("#" + id + "." + id.replace(/-word$/, "-item"));
  }
  expect(b.source.js.split(original.js)).toHaveLength(3);
});
