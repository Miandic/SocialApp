import { parse } from "acorn";

// Runs inside the sandbox. A host timeout can't interrupt a script sharing
// the host's event loop. This covers ordinary loops, not hostile code which
// catches the exception, hides the check with "with", or never enters a loop.
function makeCheck(win, message) {
  const now = win.performance.now.bind(win.performance);
  const later = win.setTimeout.bind(win);
  const Timeout = win.Error;
  let deadline = 0;
  let iterations = 0;
  return () => {
    if (!deadline) {
      deadline = now() + 200;
      later(() => { deadline = 0; }, 0);
    }
    if (++iterations % 1024 === 0 && now() >= deadline) throw new Timeout(message);
  };
}

const loops = new Set([
  "ForStatement", "ForInStatement", "ForOfStatement", "WhileStatement", "DoWhileStatement",
]);

export function guardLoops(source, message) {
  const tree = parse(source, { ecmaVersion: "latest", sourceType: "script" });
  const bodies = [];
  const names = new Set();
  const stack = [tree];
  while (stack.length) {
    const node = stack.pop();
    if (loops.has(node.type)) bodies.push(node.body);
    if (node.type === "Identifier") names.add(node.name);
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) if (item?.type) stack.push(item);
      } else if (child?.type) stack.push(child);
    }
  }
  if (!bodies.length) return source;

  let name = "__checkLoop";
  while (names.has(name)) name += "_";
  // Keep the directive prologue, labels and source line numbers intact.
  const first = tree.body.find(node => node.directive === undefined);
  const init = makeCheck.toString().replace(/[\r\n]/g, " ");
  const edits = [[first.start, `;const ${name}=(${init})(this,${JSON.stringify(message)});`]];
  for (const body of bodies) {
    if (body.type === "BlockStatement") {
      edits.push([body.start + 1, name + "();"]);
    } else {
      edits.push([body.start, "{" + name + "();"], [body.end, "}"]);
    }
  }
  edits.sort(([a], [b]) => a - b);
  let result = "";
  let offset = 0;
  for (const [position, insertion] of edits) {
    result += source.slice(offset, position) + insertion;
    offset = position;
  }
  return result + source.slice(offset);
}
