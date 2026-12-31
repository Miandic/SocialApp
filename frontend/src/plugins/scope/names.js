const idRefs = new Set([
  "id",
  "for",
  "form",
  "headers",
  "list",
  "itemref",
  "popovertarget",
  "commandfor",
  "aria-activedescendant",
  "aria-controls",
  "aria-describedby",
  "aria-details",
  "aria-errormessage",
  "aria-flowto",
  "aria-labelledby",
  "aria-owns",
]);
const tokens = /[^\t\n\f\r ]+/g;

export const owner = "data-df";

// A name is local even if its element will only be created on a future click.
export function localNames(key, parent) {
  const instance = parent ? parent.qualify(key) : key;
  function qualify(name) {
    if (!name || name === instance || name.startsWith(instance + "-")) return name;
    // Apply nested prefixes in the same order as the HTML, including expanded {{id}} tokens.
    const local = name === key || name.startsWith(key + "-") ? name : key + "-" + name;
    return parent ? parent.qualify(local) : local;
  }

  function attribute(name, value) {
    if (name === owner) return qualify(value);
    if (name === "class" || idRefs.has(name)) return value.replace(tokens, qualify);
    if ((name === "href" || name === "xlink:href") && value.startsWith("#")) {
      return "#" + qualify(value.slice(1));
    }
    return value;
  }

  return { instance, qualify, attribute };
}

// Apply insertions before replacements at the same offset. Keep the text between edits intact.
export function editsFor(source) {
  const edits = [];
  return {
    add(from, to, render) {
      edits.push({ from, to, render });
    },
    render() {
      let result = "";
      let cursor = 0;
      for (const { from, to, render } of edits.sort((a, b) => a.from - b.from || a.to - b.to)) {
        const original = source.slice(from, to);
        result += source.slice(cursor, from) + render(original);
        cursor = to;
      }
      return result + source.slice(cursor);
    },
  };
}
