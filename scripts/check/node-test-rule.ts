/**
 * AN ESLINT RULE: `node:test` AS THE PACKAGE'S TESTS RUN IT (A11-1067). CI runs rstest, where `node:test` is `@a11ign/toolchain`'s shim, so a test that
 * passes under `node --test` can fail there on `t.mock` (#243), thirteen minutes into the suite. This refuses in seconds what the shim does not have.
 *
 * It holds no list of its own: it ASKS the shim the pinned core installs, so a `CORE_REF` bump that brings a newer shim needs no change here. It reads
 * syntax, so a feature that only behaves differently (a spy's `call.arguments`) is not seen: running the changed test files with CI's runner covers that.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

export interface Shim {
  module: Record<string, unknown>;
  testOptions: readonly string[];
  contextMembers: readonly string[];
  /** Names the shim has only to refuse them. */
  refused: ReadonlySet<string>;
}

type Callable = (...args: unknown[]) => unknown;

function throws(work: () => unknown): boolean {
  try {
    work();
    return false;
  } catch {
    return true;
  }
}

/** The shim registers on whatever `globalThis.test` is when it loads, so it gets a stand-in that registers nothing. */
async function load(shimPath: string): Promise<Record<string, unknown>> {
  const globals = globalThis as { test?: unknown };
  const had = "test" in globals;
  const saved = globals.test;
  globals.test = Object.assign(() => {}, { skip: () => {}, todo: () => {}, only: () => {} });
  try {
    return (await import(pathToFileURL(shimPath).href)) as Record<string, unknown>;
  } finally {
    if (had) globals.test = saved;
    else delete globals.test;
  }
}

/** The context a test body is handed, read by registering one test whose body runs at once. */
function contextOf(adapt: Callable): Record<string, unknown> {
  let context: Record<string, unknown> | undefined;
  const register = adapt((_name: string, body: Callable) => body({ skip: () => {} })) as Callable;
  register("probe", (handed: Record<string, unknown>) => { context = handed; });
  if (!context) throw new Error("its `adapt` handed a test no context");
  return context;
}

/** Calls each function of a context to find the ones that only refuse, with its own output (`diagnostic`) kept off the lint's. */
function refusedOf(context: Record<string, unknown>): string[] {
  const write = process.stdout.write;
  process.stdout.write = () => true;
  try {
    return Object.keys(context).filter((key) => typeof context[key] === "function" && throws(() => (context[key] as Callable)()));
  } finally {
    process.stdout.write = write;
  }
}

export async function probeShim(shimPath: string): Promise<Shim> {
  try {
    const module = await load(shimPath);
    const testOptions = module.MAPPED_TEST_OPTIONS as string[];
    const context = contextOf(module.adapt as Callable);
    const contextMembers = Object.keys(context);
    const mocks = Object.keys(module.mock as object);
    if (typeof module.default !== "function" || !testOptions?.length || !contextMembers.length || !mocks.length) {
      throw new Error("its default export, options, context or `mock` is empty");
    }
    const refused = new Set(refusedOf(context));
    if (typeof module.run === "function" && throws(() => (module.run as Callable)())) refused.add("run");
    return { module, testOptions, contextMembers, refused };
  } catch (error) {
    throw new Error(`cannot read the node:test shim at ${shimPath}, so lint cannot say what it lacks: ${(error as Error).message}`);
  }
}

/* The rule works on ESLint's syntax tree, whose types are not a dependency of this repository. */
type Node = any;

const isFunction = (node: Node): boolean => /FunctionExpression|FunctionDeclaration/.test(node?.type ?? "");

/** `a.b` or `a["b"]` as "b"; nothing where the name is computed. */
function memberName(member: Node): string | undefined {
  if (member.computed) return typeof member.property.value === "string" ? member.property.value : undefined;
  return member.property.name;
}

/** The test functions of the shim, and `describe`: a call of one takes options and a body. */
function registrarsOf(shim: Shim): { tests: Set<unknown>; suites: Set<unknown>; hooks: Set<unknown> } {
  const test = shim.module.default as Record<string, unknown>;
  const tests = new Set([test, shim.module.test, shim.module.it, test.skip, test.todo, test.only].filter(Boolean));
  const named = (...names: string[]): Set<unknown> => new Set(names.flatMap((name) => [shim.module[name], test[name]]).filter(Boolean));
  return { tests, suites: named("describe"), hooks: named("before", "after", "beforeEach", "afterEach") };
}

function check(context: Node, shim: Shim) {
  const { tests, suites, hooks } = registrarsOf(shim);
  const source = context.sourceCode;
  /** `(x ? test : test.skip)(…)` leads two ways to one call. */
  const checked = new Set<Node>();
  const report = (node: Node, what: string): void => context.report({ node, message: `${what}. CI runs rstest, where \`node:test\` is a shim: \`pnpm run check\` runs it as CI does.` });
  const missing = (node: Node, what: string): void => report(node, `node:test's \`${what}\` is not in the shim`);

  /** The variable a name in this place refers to. */
  function variableOf(identifier: Node): Node {
    for (let scope = source.getScope(identifier); scope; scope = scope.upper) {
      const variable = scope.set.get(identifier.name);
      if (variable) return variable;
    }
    return undefined;
  }

  /** What a name declared in this file was given: a function or an object literal written elsewhere in it. */
  function valueOf(node: Node): Node {
    if (node?.type !== "Identifier") return node;
    const definition = variableOf(node)?.defs[0];
    return definition?.type === "FunctionName" ? definition.node : definition?.node?.init;
  }

  function checkPattern(pattern: Node): void {
    for (const property of pattern.properties) {
      if (property.type === "RestElement") report(property, "a test's context is handed on whole, which this rule cannot follow: take only what is needed");
      else checkContextMember(property, property.key.name ?? property.key.value);
    }
  }

  function checkContextMember(node: Node, name: string | undefined): void {
    if (name === undefined || !shim.contextMembers.includes(name) || shim.refused.has(name)) missing(node, `t.${name ?? "[computed]"}`);
  }

  function checkContextUse(identifier: Node): void {
    const parent = identifier.parent;
    if (parent.type === "MemberExpression" && parent.object === identifier) return checkContextMember(parent, memberName(parent));
    if (parent.type === "VariableDeclarator" && parent.id.type === "ObjectPattern") return checkPattern(parent.id);
    report(identifier, "a test's context is handed on whole, which this rule cannot follow: hand on what is needed");
  }

  function checkBody(body: Node): void {
    const written = body.params[0];
    const param = written?.type === "AssignmentPattern" ? written.left : written;
    if (param?.type === "ObjectPattern") return checkPattern(param);
    if (param?.type !== "Identifier") return;
    const variable = source.getDeclaredVariables(body).find((candidate: Node) => candidate.name === param.name);
    for (const reference of variable.references) checkContextUse(reference.identifier);
  }

  function checkOptions(call: Node, name: string, mapped: readonly string[]): void {
    const options = call.arguments.map(valueOf).find((argument: Node) => argument?.type === "ObjectExpression");
    for (const property of options?.properties ?? []) {
      const key = property.key?.name ?? property.key?.value;
      if (property.type === "Property" && !mapped.includes(key)) report(property, `\`${name}()\` option "${key}" is not mapped by the shim`);
    }
  }

  /** A hook's and a suite's body go to rstest as they are, so whatever they are handed is not `node:test`'s context. */
  function checkNoContext(call: Node, what: string): void {
    const body = call.arguments.map(valueOf).find(isFunction);
    if (body?.params.length) report(body.params[0], `the shim hands \`${what}\` no node:test context`);
  }

  function checkCall(call: Node, callee: unknown): void {
    if (checked.has(call)) return;
    checked.add(call);
    if (hooks.has(callee)) return checkNoContext(call, "a hook");
    if (suites.has(callee)) {
      checkNoContext(call, "describe");
      return checkOptions(call, "describe", []);
    }
    if (!tests.has(callee)) return;
    checkOptions(call, "test", shim.testOptions);
    const body = call.arguments.map(valueOf).find(isFunction);
    if (body) checkBody(body);
  }

  /** Follows one use of something imported: along its members, through `a ? test : test.skip` and an alias, to a call. */
  function follow(node: Node, value: unknown): void {
    const parent = node.parent;
    if (parent.type === "MemberExpression" && parent.object === node) return followMember(parent, value);
    if (parent.type === "CallExpression" && parent.callee === node) return checkCall(parent, value);
    if (/ConditionalExpression|LogicalExpression/.test(parent.type)) return follow(parent, value);
    if (parent.type === "VariableDeclarator" && parent.init === node && parent.id.type === "Identifier") {
      for (const variable of source.getDeclaredVariables(parent)) followAll(variable, value);
    }
  }

  function followMember(member: Node, value: unknown): void {
    const name = memberName(member);
    if (name === undefined || (typeof value !== "function" && typeof value !== "object")) return;
    if (!(name in (value as object)) || shim.refused.has(name)) return missing(member, `${source.getText(member.object)}.${name}`);
    follow(member, (value as Record<string, unknown>)[name]);
  }

  function followAll(variable: Node, value: unknown): void {
    for (const reference of variable.references) if (reference.isRead()) follow(reference.identifier, value);
  }

  function checkImport(specifier: Node): void {
    if (specifier.importKind === "type") return;
    const named = specifier.type === "ImportSpecifier" ? (specifier.imported.name ?? specifier.imported.value) : undefined;
    if (named !== undefined && (!(named in shim.module) || shim.refused.has(named))) return missing(specifier, named);
    const value = specifier.type === "ImportNamespaceSpecifier" ? shim.module : shim.module[named ?? "default"];
    for (const variable of source.getDeclaredVariables(specifier)) followAll(variable, value);
  }

  return {
    ImportDeclaration(node: Node) {
      if (node.source.value === "node:test" && node.importKind !== "type") node.specifiers.forEach(checkImport);
    },
  };
}

export function nodeTestRule(shim: Shim) {
  return { meta: { type: "problem", schema: [] }, create: (context: Node) => check(context, shim) };
}

/** The core's config plus the rule over the laid package, asking the shim installed beside that config. */
export async function withNodeTestRule(config: readonly unknown[], configUrl: string): Promise<unknown[]> {
  const shim = await probeShim(createRequire(configUrl).resolve("@a11ign/toolchain/node-test-shim"));
  return [
    ...config,
    { files: ["packages/control/**/*.ts"], plugins: { control: { rules: { "node-test-shim": nodeTestRule(shim) } } }, rules: { "control/node-test-shim": "error" } },
  ];
}
