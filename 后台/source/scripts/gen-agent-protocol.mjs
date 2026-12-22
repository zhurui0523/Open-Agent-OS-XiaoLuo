#!/usr/bin/env node
/**
 * 协议 schema 生成器（P0-4 验收项）：
 *   app/xiaoluo-brain/lib/brain/agent-wire.ts（唯一协议事实源）
 *     → shared/agent-protocol.schema.json（机器可读 JSON Schema）
 *     → shared/agent-protocol.generated.ts（由 schema 反向生成的 TypeScript 类型）
 *
 * 用法：
 *   node scripts/gen-agent-protocol.mjs          # 重新生成两份产物
 *   node scripts/gen-agent-protocol.mjs --check  # 校验产物是否与源码同步（CI/测试用）
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_FILE = path.join(ROOT, "app", "xiaoluo-brain", "lib", "brain", "agent-wire.ts");
const SCHEMA_FILE = path.join(ROOT, "shared", "agent-protocol.schema.json");
const TYPES_FILE = path.join(ROOT, "shared", "agent-protocol.generated.ts");

function lit(value) {
  return JSON.stringify(value);
}

function convertTypeNode(node, sf) {
  if (!node) return {};
  switch (node.kind) {
    case ts.SyntaxKind.StringKeyword:
      return { type: "string" };
    case ts.SyntaxKind.NumberKeyword:
      return { type: "number" };
    case ts.SyntaxKind.BooleanKeyword:
      return { type: "boolean" };
    case ts.SyntaxKind.NullKeyword:
      return { type: "null" };
    case ts.SyntaxKind.UnknownKeyword:
    case ts.SyntaxKind.AnyKeyword:
      return {};
    case ts.SyntaxKind.UndefinedKeyword:
      return {};
    case ts.SyntaxKind.LiteralType: {
      const literal = node.literal;
      if (ts.isStringLiteral(literal)) return { const: literal.text };
      if (ts.isNumericLiteral(literal)) return { const: Number(literal.text) };
      if (literal.kind === ts.SyntaxKind.TrueKeyword) return { const: true };
      if (literal.kind === ts.SyntaxKind.FalseKeyword) return { const: false };
      if (literal.kind === ts.SyntaxKind.NullKeyword) return { type: "null" };
      return {};
    }
    case ts.SyntaxKind.TypeReference: {
      const name = node.typeName.getText(sf);
      const args = node.typeArguments ?? [];
      if (name === "Array" || name === "ReadonlyArray") {
        return { type: "array", items: convertTypeNode(args[0], sf) };
      }
      if (name === "Record" && args.length === 2) {
        return { type: "object", additionalProperties: convertTypeNode(args[1], sf) };
      }
      if (name === "Partial" || name === "Readonly" || name === "Required" || name === "Promise") {
        return args[0] ? convertTypeNode(args[0], sf) : {};
      }
      if (name === "Date") return { type: "string", format: "date-time" };
      if (name === "Uint8Array" || name === "Buffer") return { type: "string" };
      return { $ref: "#/definitions/" + name };
    }
    case ts.SyntaxKind.ArrayType:
      return { type: "array", items: convertTypeNode(node.elementType, sf) };
    case ts.SyntaxKind.TupleType:
      return { type: "array", prefixItems: node.elements.map((el) => convertTypeNode(el, sf)) };
    case ts.SyntaxKind.TypeLiteral:
      return objectSchemaFromMembers(node.members, sf);
    case ts.SyntaxKind.UnionType: {
      const converted = node.types
        .map((t) => convertTypeNode(t, sf))
        .filter((s) => s.type !== undefined || s.$ref || s.enum || s.anyOf || s.allOf || s.const !== undefined);
      if (converted.length === 0) return {};
      if (converted.every((s) => s.const !== undefined)) return { enum: converted.map((s) => s.const) };
      if (converted.every((s) => s.enum)) return { enum: [...new Set(converted.flatMap((s) => s.enum))] };
      if (converted.length === 1) return converted[0];
      return { anyOf: converted };
    }
    case ts.SyntaxKind.IntersectionType:
      return { allOf: node.types.map((t) => convertTypeNode(t, sf)) };
    case ts.SyntaxKind.ParenthesizedType:
      return convertTypeNode(node.type, sf);
    case ts.SyntaxKind.TypeOperator:
      return convertTypeNode(node.type, sf);
    case ts.SyntaxKind.TemplateLiteralType:
      return { type: "string" };
    default:
      return {};
  }
}

function objectSchemaFromMembers(members, sf) {
  const properties = {};
  const required = [];
  for (const member of members) {
    if (!ts.isPropertySignature(member) && !ts.isPropertyDeclaration(member)) continue;
    if (!member.name) continue;
    const key = ts.isStringLiteral(member.name) ? member.name.text : member.name.getText(sf);
    if (!key || key.startsWith("[")) continue;
    const optional = Boolean(member.questionToken);
    const schema = convertTypeNode(member.type, sf);
    properties[key] = schema;
    if (!optional) required.push(key);
  }
  return {
    type: "object",
    ...(Object.keys(properties).length ? { properties } : {}),
    ...(required.length ? { required } : {}),
  };
}

function extractRpcErrors(sf) {
  let out = {};
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.name.text !== "RPC" || !decl.initializer) continue;
      let obj = decl.initializer;
      while (obj && (ts.isAsExpression(obj) || ts.isSatisfiesExpression(obj) || ts.isParenthesizedExpression(obj))) {
        obj = obj.expression;
      }
      if (!obj || !ts.isObjectLiteralExpression(obj)) continue;
      for (const prop of obj.properties) {
        if (!ts.isPropertyAssignment(prop) || !prop.name) continue;
        const key = ts.isStringLiteral(prop.name) ? prop.name.text : prop.name.getText(sf);
        if (ts.isNumericLiteral(prop.initializer)) out[key] = Number(prop.initializer.text);
        else if (
          ts.isPrefixUnaryExpression(prop.initializer) &&
          prop.initializer.operator === ts.SyntaxKind.MinusToken &&
          ts.isNumericLiteral(prop.initializer.operand)
        ) {
          out[key] = -Number(prop.initializer.operand.text);
        }
      }
    }
  }
  return out;
}

function resolveEnumValues(schema, definitions, seen = new Set()) {
  if (!schema || typeof schema !== "object") return null;
  if (schema.enum) return schema.enum;
  if (schema.const !== undefined) return [schema.const];
  if (schema.$ref) {
    const name = refName(schema.$ref);
    if (seen.has(name)) return null;
    seen.add(name);
    return resolveEnumValues(definitions[name], definitions, seen);
  }
  if (schema.anyOf) {
    const out = [];
    for (const item of schema.anyOf) {
      const vals = resolveEnumValues(item, definitions, new Set(seen));
      if (!vals) return null;
      out.push(...vals);
    }
    return [...new Set(out)];
  }
  return null;
}

export function buildProtocolArtifacts(sourceFile = SOURCE_FILE) {
  const text = fs.readFileSync(sourceFile, "utf8");
  const sf = ts.createSourceFile(sourceFile, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  // 收集源码里的相对 import 类型，生成文件沿用同一批类型（保证 generated.ts 可独立通过 tsc）
  const importGroups = new Map();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause) continue;
    const clause = stmt.importClause;
    if (!clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
    const spec = stmt.moduleSpecifier;
    if (!ts.isStringLiteral(spec) || !spec.text.startsWith(".")) continue;
    const absTarget = path.resolve(path.dirname(sourceFile), spec.text);
    let rel = path.relative(path.dirname(TYPES_FILE), absTarget).replace(/\\/g, "/");
    if (!rel.startsWith(".")) rel = "./" + rel;
    const names = clause.namedBindings.elements.map((el) => el.name.text);
    if (!names.length) continue;
    if (!importGroups.has(rel)) importGroups.set(rel, new Set());
    for (const name of names) importGroups.get(rel).add(name);
  }
  const imports = [...importGroups.entries()].map(([from, names]) => ({ from, names: [...names].sort() }));
  const definitions = {};
  for (const stmt of sf.statements) {
    const exported = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    if (ts.isInterfaceDeclaration(stmt)) {
      const parents = (stmt.heritageClauses ?? []).flatMap((h) =>
        h.types.map((t) => t.expression.getText(sf)),
      );
      const own = objectSchemaFromMembers(stmt.members, sf);
      if (parents.length) {
        definitions[stmt.name.text] = {
          allOf: parents.map((name) => ({ $ref: "#/definitions/" + name })),
          type: "object",
          ...(own.properties ? { properties: own.properties } : {}),
          ...(own.required ? { required: own.required } : {}),
        };
      } else {
        definitions[stmt.name.text] = own;
      }
    } else if (ts.isTypeAliasDeclaration(stmt)) {
      definitions[stmt.name.text] = convertTypeNode(stmt.type, sf);
    }
  }
  const rpcMethods = resolveEnumValues(definitions.AgentRpcMethod, definitions) ?? [];
  const eventMethods = resolveEnumValues(definitions.AgentEventMethod, definitions) ?? [];
  const hostToolPorts = resolveEnumValues(definitions.HostToolPort, definitions) ?? [];
  const rpcErrors = extractRpcErrors(sf);
  const schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://xiaoluo.local/protocol/agent-v1.schema.json",
    title: "XiaoLuo Agent App Server Protocol",
    description: "由 app/xiaoluo-brain/lib/brain/agent-wire.ts 自动生成；手工修改会被 --check 拦下。",
    "x-agent-protocol": {
      jsonrpcVersion: "2.0",
      protocolVersion: 1,
      rpcMethods,
      eventMethods,
      hostToolPorts,
      rpcErrors,
    },
    definitions,
  };
  const types = renderTypes(schema, imports);
  return {
    schema,
    schemaText: JSON.stringify(schema, null, 2) + "\n",
    typesText: types,
  };
}

function refName(ref) {
  return String(ref).split("/").pop();
}

function renderType(schema) {
  if (!schema || typeof schema !== "object") return "unknown";
  if (schema.$ref) return refName(schema.$ref);
  if (schema.enum) return schema.enum.map((v) => lit(v)).join(" | ");
  if (schema.const !== undefined) return lit(schema.const);
  if (schema.anyOf) return schema.anyOf.map(renderType).join(" | ");
  if (schema.allOf) return schema.allOf.map(renderType).join(" & ");
  if (schema.type === "string") return "string";
  if (schema.type === "number") return "number";
  if (schema.type === "boolean") return "boolean";
  if (schema.type === "null") return "null";
  if (schema.type === "array") {
    const item = schema.items ? renderType(schema.items) : schema.prefixItems ? `[${schema.prefixItems.map(renderType).join(", ")}]` : "unknown";
    return `Array<${item}>`;
  }
  if (schema.type === "object") {
    if (schema.properties) {
      const required = new Set(schema.required ?? []);
      const lines = Object.entries(schema.properties).map(([key, prop]) => {
        const safeKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : lit(key);
        return `${safeKey}${required.has(key) ? "" : "?"}: ${renderType(prop)};`;
      });
      return `{ ${lines.join(" ")} }`;
    }
    if (schema.additionalProperties) return `Record<string, ${renderType(schema.additionalProperties)}>`;
    return "Record<string, unknown>";
  }
  return "unknown";
}

function renderTypes(schema, imports = []) {
  const lines = [
    "/* eslint-disable */",
    "// 自动生成文件：请勿手工修改。",
    "// 生成命令：node scripts/gen-agent-protocol.mjs",
    "// 唯一事实源：app/xiaoluo-brain/lib/brain/agent-wire.ts",
    "",
  ];
  for (const group of imports) {
    lines.push(`import type { ${group.names.join(", ")} } from ${lit(group.from)};`);
  }
  if (imports.length) lines.push("");
  const meta = schema["x-agent-protocol"];
  lines.push(`export const AGENT_RPC_METHODS = ${JSON.stringify(meta.rpcMethods, null, 2)} as const;`);
  lines.push(`export type AgentRpcMethodGenerated = (typeof AGENT_RPC_METHODS)[number];`, "");
  lines.push(`export const AGENT_EVENT_METHODS = ${JSON.stringify(meta.eventMethods, null, 2)} as const;`);
  lines.push(`export type AgentEventMethodGenerated = (typeof AGENT_EVENT_METHODS)[number];`, "");
  lines.push(`export const HOST_TOOL_PORT_VALUES = ${JSON.stringify(meta.hostToolPorts, null, 2)} as const;`);
  lines.push(`export const AGENT_RPC_ERROR_CODES = ${JSON.stringify(meta.rpcErrors, null, 2)} as const;`, "");
  for (const [name, def] of Object.entries(schema.definitions)) {
    const isInterface =
      def.type === "object" &&
      def.properties &&
      (name.endsWith("Params") ||
        name.endsWith("Result") ||
        name.endsWith("Event") ||
        name.endsWith("Entry") ||
        name.endsWith("Info") ||
        name.endsWith("Snapshot") ||
        name.endsWith("Change") ||
        name.endsWith("Item") ||
        name.endsWith("State") ||
        name.endsWith("Outcome") ||
        name.endsWith("Envelope") ||
        name.endsWith("Request") ||
        name.endsWith("Response") ||
        name.endsWith("Success") ||
        name.endsWith("Failure") ||
        name.endsWith("Notification") ||
        name.endsWith("Error"));
    if (isInterface) {
      const parents = (def.allOf ?? []).filter((x) => x.$ref).map((x) => refName(x.$ref));
      const required = new Set(def.required ?? []);
      lines.push(`export interface ${name}${parents.length ? " extends " + parents.join(", ") : ""} {`);
      for (const [key, prop] of Object.entries(def.properties ?? {})) {
        const safeKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : lit(key);
        lines.push(`  ${safeKey}${required.has(key) ? "" : "?"}: ${renderType(prop)};`);
      }
      lines.push("}", "");
    } else {
      lines.push(`export type ${name} = ${renderType(def)};`, "");
    }
  }
  return lines.join("\n");
}

function main() {
  const check = process.argv.includes("--check");
  const artifacts = buildProtocolArtifacts();
  if (check) {
    const stale = [];
    if (!fs.existsSync(SCHEMA_FILE) || fs.readFileSync(SCHEMA_FILE, "utf8") !== artifacts.schemaText) stale.push(path.relative(ROOT, SCHEMA_FILE));
    if (!fs.existsSync(TYPES_FILE) || fs.readFileSync(TYPES_FILE, "utf8") !== artifacts.typesText) stale.push(path.relative(ROOT, TYPES_FILE));
    if (stale.length) {
      process.stderr.write("协议 schema/类型产物已过期：" + stale.join("、") + "；请运行 node scripts/gen-agent-protocol.mjs\n");
      process.exit(1);
    }
    process.stdout.write("协议 schema/generated types 已同步\n");
    return;
  }
  fs.writeFileSync(SCHEMA_FILE, artifacts.schemaText, "utf8");
  fs.writeFileSync(TYPES_FILE, artifacts.typesText, "utf8");
  process.stdout.write("已生成：shared/agent-protocol.schema.json、shared/agent-protocol.generated.ts\n");
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) main();