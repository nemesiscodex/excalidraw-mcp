/**
 * Tools for named Excalidraw projects kept by a self-hosted Excalidraw
 * (the projects HTTP API in excalidraw's selfhost/server.ts).
 *
 *   EXCALIDRAW_API_URL  projects API (default http://127.0.0.1:8810)
 *   EXCALIDRAW_APP_URL  app that opens project links as <app>/?project=<id>
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import crypto from "node:crypto";
import { z } from "zod/v4";

type ProjectMeta = {
  id: string;
  name: string;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  revision: number;
};

type SceneElement = {
  id: string;
  type: string;
  isDeleted?: boolean;
  containerId?: string | null;
  boundElements?: { id: string; type: string }[] | null;
  [key: string]: any;
};

type SceneResponse = { project: ProjectMeta; scene: { elements: SceneElement[] } };

/** Pseudo-elements create_view understands that mean nothing on a saved canvas. */
const VIEW_ONLY_TYPES = new Set(["cameraUpdate", "restoreCheckpoint"]);

/** Excalifont, the hand-drawn font create_view renders text with. */
const EXCALIFONT = 5;
const DEFAULT_FONT_SIZE = 20;
const LINE_HEIGHT = 1.25;

const apiBase = () => (process.env.EXCALIDRAW_API_URL || "http://127.0.0.1:8810").replace(/\/+$/, "");
const appBase = () => (process.env.EXCALIDRAW_APP_URL || "https://excalidraw.com").replace(/\/+$/, "");
const projectLink = (id: string) => `${appBase()}/?project=${id}`;
const linkNote = () => process.env.EXCALIDRAW_APP_URL
  ? ""
  : "\nNote: EXCALIDRAW_APP_URL is not set, so links point at excalidraw.com, which cannot open projects. Project links need a self-hosted Excalidraw app.";

class ProjectsApiError extends Error {}

async function callApi<T>(method: string, apiPath: string, body?: unknown): Promise<T> {
  const url = `${apiBase()}${apiPath}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const cause = (err as any)?.cause?.code ?? (err as Error).message;
    throw new ProjectsApiError(`Could not reach the Excalidraw projects API at ${url} (${cause}). Is the self-hosted Excalidraw server running? Set EXCALIDRAW_API_URL to its address.`);
  }
  const text = await res.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ProjectsApiError(`${method} ${url} answered ${res.status} without JSON. Is EXCALIDRAW_API_URL pointing at the self-hosted Excalidraw projects server?`);
  }
  if (!res.ok) {
    const hint = res.status === 404 && data?.error === "project not found" ? " Call list_projects to see project ids." : "";
    throw new ProjectsApiError(`Projects API error ${res.status} on ${method} ${apiPath}: ${data?.error ?? res.statusText}.${hint}`);
  }
  return data as T;
}

const errorResult = (text: string): CallToolResult => ({ content: [{ type: "text", text }], isError: true });
const textResult = (text: string): CallToolResult => ({ content: [{ type: "text", text }] });

async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    return errorResult(err instanceof ProjectsApiError ? err.message : `Unexpected error: ${(err as Error).message}`);
  }
}

const projectPath = (id: string) => `/api/projects/${encodeURIComponent(id)}`;
const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);
const iso = (ms: number) => new Date(ms).toISOString();

/** Rough text box, the same estimate the cheat sheet teaches (no font metrics on the server). */
function textSize(text: string, fontSize: number) {
  const lines = text.split("\n");
  return {
    width: Math.max(...lines.map((l) => l.length)) * fontSize * 0.55,
    height: lines.length * fontSize * LINE_HEIGHT,
  };
}

/** Where Excalidraw puts an arrow label: the middle point, or the middle of the middle segment. */
function arrowMidpoint(arrow: SceneElement): [number, number] {
  const pts: [number, number][] = Array.isArray(arrow.points) && arrow.points.length ? arrow.points : [[0, 0], [arrow.width ?? 0, arrow.height ?? 0]];
  const n = pts.length;
  const [px, py] = n % 2 === 1
    ? pts[(n - 1) / 2]
    : [(pts[n / 2 - 1][0] + pts[n / 2][0]) / 2, (pts[n / 2 - 1][1] + pts[n / 2][1]) / 2];
  return [(arrow.x ?? 0) + px, (arrow.y ?? 0) + py];
}

function withTextDefaults(el: SceneElement): SceneElement {
  const text = typeof el.text === "string" ? el.text : "";
  const fontSize = typeof el.fontSize === "number" ? el.fontSize : DEFAULT_FONT_SIZE;
  const size = textSize(text, fontSize);
  return {
    ...el,
    text,
    fontSize,
    fontFamily: el.fontFamily ?? EXCALIFONT,
    lineHeight: el.lineHeight ?? LINE_HEIGHT,
    originalText: el.originalText ?? text,
    width: typeof el.width === "number" && el.width > 0 ? el.width : size.width,
    height: typeof el.height === "number" && el.height > 0 ? el.height : size.height,
  };
}

/** Turns create_view's `label` shorthand into a real bound text element. */
function labelToText(container: SceneElement): SceneElement {
  const label = container.label;
  const fontSize = typeof label.fontSize === "number" ? label.fontSize : DEFAULT_FONT_SIZE;
  const { width, height } = textSize(label.text, fontSize);
  let x: number;
  let y: number;
  if (container.type === "arrow" || container.type === "line") {
    const [mx, my] = arrowMidpoint(container);
    x = mx - width / 2;
    y = my - height / 2;
  } else {
    x = (container.x ?? 0) + ((container.width ?? 0) - width) / 2;
    y = (container.y ?? 0) + ((container.height ?? 0) - height) / 2;
  }
  return withTextDefaults({
    strokeColor: "#1e1e1e",
    textAlign: "center",
    verticalAlign: "middle",
    ...label,
    type: "text",
    id: `${container.id}-label`,
    x,
    y,
    width,
    height,
    fontSize,
    containerId: container.id,
    autoResize: true,
  });
}

const addBinding = (el: SceneElement, binding: { id: string; type: string }) => {
  const list = el.boundElements ?? [];
  if (!list.some((b) => b.id === binding.id)) el.boundElements = [...list, binding];
};

type Prepared = {
  elements: SceneElement[];
  /** scene element ids to delete before writing */
  deleteIds: string[];
  dropped: Record<string, number>;
  generatedIds: number;
  labels: number;
};

/**
 * Turns create_view-style input into elements the projects API stores and
 * Excalidraw's restoreElements loads:
 * - cameraUpdate / restoreCheckpoint are dropped (they only steer the inline view)
 * - `delete` removes ids drawn earlier in the same array, and existing scene
 *   elements (plus their bound text), like create_view's final render does
 * - every element gets an id; `label` becomes a bound text element
 * - shapes list the arrows bound to them, so arrows follow when the user drags
 * - re-sent elements keep their existing bindings and bound text in front
 */
function prepareElements(input: unknown, scene: SceneElement[], mode: "append" | "replace"): Prepared | string {
  if (!Array.isArray(input)) return "elements must be a JSON array.";
  const live = new Map<string, SceneElement>();
  if (mode === "append") {
    for (const el of scene) if (!el.isDeleted) live.set(el.id, el);
  }

  const batch = new Map<string, SceneElement>();
  const deleteIds = new Set<string>();
  const dropped: Record<string, number> = {};
  let generatedIds = 0;

  for (const raw of input) {
    if (!raw || typeof raw !== "object" || typeof raw.type !== "string") {
      return `Every element needs a string "type". Got: ${JSON.stringify(raw)?.slice(0, 120)}`;
    }
    if (VIEW_ONLY_TYPES.has(raw.type)) {
      dropped[raw.type] = (dropped[raw.type] ?? 0) + 1;
    } else if (raw.type === "delete") {
      for (const id of String(raw.ids ?? raw.id ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
        deleteIds.add(id);
        batch.delete(id);
        for (const [otherId, other] of batch) if (other.containerId === id) batch.delete(otherId);
      }
    } else {
      const el = { ...raw } as SceneElement;
      if (typeof el.id !== "string" || !el.id) {
        el.id = newId();
        generatedIds++;
      }
      batch.delete(el.id); // a re-drawn id moves to the front, as it would in the view
      batch.set(el.id, el);
      deleteIds.delete(el.id);
    }
  }

  const out: SceneElement[] = [];
  const outIds = new Set<string>();
  const push = (el: SceneElement) => {
    out.push(el);
    outIds.add(el.id);
  };
  let labels = 0;

  for (const el of batch.values()) {
    const existing = live.get(el.id);
    if (el.boundElements === undefined && existing?.boundElements) {
      el.boundElements = existing.boundElements;
    }
    if (el.boundElements) {
      el.boundElements = el.boundElements.filter((b) => !deleteIds.has(b.id));
    }
    if (el.type === "text") {
      push(withTextDefaults(el));
      continue;
    }
    const hasLabel = el.label && typeof el.label === "object" && typeof el.label.text === "string" && el.label.text;
    let labelText: SceneElement | undefined;
    if (hasLabel) {
      labelText = labelToText(el);
      // a new label replaces whatever text was bound to this shape before
      for (const b of el.boundElements ?? []) {
        if (b.type === "text" && b.id !== labelText.id && live.has(b.id) && !batch.has(b.id)) deleteIds.add(b.id);
      }
      el.boundElements = (el.boundElements ?? []).filter((b) => b.type !== "text");
      addBinding(el, { type: "text", id: labelText.id });
      labels++;
    }
    delete el.label;
    push(el);
    if (labelText) {
      push(labelText);
    } else {
      // keep existing bound text drawn on top of its re-sent container
      for (const b of el.boundElements ?? []) {
        const text = live.get(b.id);
        if (b.type === "text" && text && !batch.has(b.id) && !deleteIds.has(b.id)) push({ ...text });
      }
    }
  }

  // Shapes must list arrows bound to them, or the arrows stay put when the shape moves.
  for (const el of [...out]) {
    if (el.type !== "arrow") continue;
    for (const binding of [el.startBinding, el.endBinding]) {
      const targetId = binding?.elementId;
      if (typeof targetId !== "string" || deleteIds.has(targetId)) continue;
      let target = out.find((o) => o.id === targetId);
      if (!target && live.has(targetId)) {
        target = { ...live.get(targetId)! };
        push(target);
        for (const b of target.boundElements ?? []) {
          const text = live.get(b.id);
          if (b.type === "text" && text && !outIds.has(b.id)) push({ ...text });
        }
      }
      if (target) addBinding(target, { type: "arrow", id: el.id });
    }
  }

  // Deleting a shape deletes its bound text too.
  for (const el of live.values()) {
    if (el.containerId && deleteIds.has(el.containerId) && !outIds.has(el.id)) deleteIds.add(el.id);
  }

  return {
    elements: out,
    deleteIds: [...deleteIds].filter((id) => live.has(id) && !outIds.has(id)),
    dropped,
    generatedIds,
    labels,
  };
}

function parseElements(elements: string, maxInputBytes: number): unknown[] | string {
  if (elements.length > maxInputBytes) {
    return `Elements input exceeds ${maxInputBytes} byte limit. Draw in several calls with mode "append".`;
  }
  try {
    return JSON.parse(elements);
  } catch (e) {
    return `Invalid JSON in elements: ${(e as Error).message}. Ensure no comments, no trailing commas, and proper quoting.`;
  }
}

function describeChanges(p: Prepared): string {
  const parts = [`${p.elements.length} element(s) written`];
  if (p.labels) parts.push(`${p.labels} label(s) turned into bound text`);
  if (p.generatedIds) parts.push(`${p.generatedIds} id(s) generated`);
  if (p.deleteIds.length) parts.push(`${p.deleteIds.length} element(s) deleted`);
  const dropped = Object.entries(p.dropped).map(([type, n]) => `${n} ${type}`);
  if (dropped.length) parts.push(`ignored ${dropped.join(", ")} (they only apply to create_view)`);
  return parts.join("; ");
}

/** Elements as an agent needs them to edit by id: live ones, without sync bookkeeping. */
function compactElements(elements: SceneElement[]) {
  return elements
    .filter((el) => !el.isDeleted)
    .map(({ version, versionNonce, updated, isDeleted, index, ...rest }) => rest);
}

const projectIdSchema = z.string().describe("Project id (a UUID) from list_projects or create_project.");
const elementsSchema = (what: string) => z.string().describe(
  `JSON array string of Excalidraw elements ${what}, in the same format as create_view (call read_me for the format). Must be valid JSON. \`label\` and {"type":"delete","ids":"a,b"} work; cameraUpdate and restoreCheckpoint are ignored.`,
);

export function registerProjectTools(server: McpServer, opts: { maxInputBytes: number }): void {
  server.registerTool(
    "list_projects",
    {
      description: "Lists the Excalidraw projects (saved, named canvases) on the user's self-hosted Excalidraw, newest first.",
      inputSchema: {
        includeArchived: z.boolean().optional().describe("Also list archived projects. Default false."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ includeArchived }) => run(async () => {
      const { projects } = await callApi<{ projects: ProjectMeta[] }>("GET", "/api/projects");
      const shown = includeArchived ? projects : projects.filter((p) => !p.archived);
      if (!shown.length) {
        const hidden = projects.length - shown.length;
        return textResult(`No projects${hidden ? ` (${hidden} archived; pass includeArchived: true)` : ""}. Use create_project to start one.`);
      }
      const lines = shown.map((p) =>
        `- ${JSON.stringify(p.name)}${p.archived ? " (archived)" : ""} | id: ${p.id} | updated: ${iso(p.updatedAt)} | ${projectLink(p.id)}`,
      );
      return textResult(`${shown.length} project(s):\n${lines.join("\n")}${linkNote()}`);
    }),
  );

  server.registerTool(
    "create_project",
    {
      description: "Creates a new Excalidraw project (a saved, named canvas the user can open in their self-hosted Excalidraw), optionally with a first drawing. Returns its id and link.",
      inputSchema: {
        name: z.string().describe("Project name."),
        elements: elementsSchema("to start the canvas with").optional(),
      },
    },
    ({ name, elements }) => run(async () => {
      let prepared: Prepared | undefined;
      if (elements !== undefined) {
        const parsed = parseElements(elements, opts.maxInputBytes);
        if (typeof parsed === "string") return errorResult(parsed);
        const result = prepareElements(parsed, [], "replace");
        if (typeof result === "string") return errorResult(result);
        prepared = result;
      }
      const meta = await callApi<ProjectMeta>("POST", "/api/projects", { name, elements: prepared?.elements ?? [] });
      return textResult(`Created project ${JSON.stringify(meta.name)}.
id: ${meta.id}
link: ${projectLink(meta.id)}${prepared ? `\n${describeChanges(prepared)}.` : ""}
Draw into it with draw_in_project.${linkNote()}`);
    }),
  );

  server.registerTool(
    "get_project",
    {
      description: "Reads an Excalidraw project: name, revision and its elements as JSON, so you can change elements by id with draw_in_project or delete_project_elements.",
      inputSchema: { projectId: projectIdSchema },
      annotations: { readOnlyHint: true },
    },
    ({ projectId }) => run(async () => {
      const { project, scene } = await callApi<SceneResponse>("GET", `${projectPath(projectId)}/scene`);
      const elements = compactElements(scene.elements ?? []);
      return textResult(`Project ${JSON.stringify(project.name)}${project.archived ? " (archived)" : ""}
id: ${project.id}
revision: ${project.revision}
updated: ${iso(project.updatedAt)}
link: ${projectLink(project.id)}
${elements.length} element(s):
${JSON.stringify(elements)}`);
    }),
  );

  server.registerTool(
    "draw_in_project",
    {
      description: `Draws into a saved Excalidraw project using the same element JSON as create_view.
mode "append" (default) adds elements; an element with an existing id replaces that element. mode "replace" clears the canvas first.
Call read_me first for the element format, and get_project to see existing element ids.`,
      inputSchema: {
        projectId: projectIdSchema,
        elements: elementsSchema("to draw"),
        mode: z.enum(["append", "replace"]).optional().describe('"append" (default) keeps the current drawing; "replace" deletes everything else.'),
      },
    },
    ({ projectId, elements, mode = "append" }) => run(async () => {
      const parsed = parseElements(elements, opts.maxInputBytes);
      if (typeof parsed === "string") return errorResult(parsed);
      const { project, scene } = await callApi<SceneResponse>("GET", `${projectPath(projectId)}/scene`);
      const prepared = prepareElements(parsed, scene.elements ?? [], mode);
      if (typeof prepared === "string") return errorResult(prepared);

      let meta = project;
      if (prepared.deleteIds.length) {
        meta = await callApi<ProjectMeta>("POST", `${projectPath(projectId)}/elements/delete`, { ids: prepared.deleteIds });
      }
      if (prepared.elements.length || mode === "replace") {
        meta = await callApi<ProjectMeta>("POST", `${projectPath(projectId)}/elements`, { elements: prepared.elements, mode });
      }
      const ids = prepared.elements.map((el) => el.id);
      return textResult(`Updated project ${JSON.stringify(meta.name)} (${mode}): ${describeChanges(prepared)}.
revision: ${meta.revision}
element ids: ${ids.length > 60 ? `${ids.slice(0, 60).join(", ")}, ...` : ids.join(", ") || "none"}
link: ${projectLink(meta.id)}${linkNote()}`);
    }),
  );

  server.registerTool(
    "delete_project_elements",
    {
      description: "Deletes elements from an Excalidraw project by id. Text bound to a deleted shape is deleted too.",
      inputSchema: {
        projectId: projectIdSchema,
        elementIds: z.array(z.string()).min(1).describe("Ids of the elements to delete (see get_project)."),
      },
    },
    ({ projectId, elementIds }) => run(async () => {
      const { scene } = await callApi<SceneResponse>("GET", `${projectPath(projectId)}/scene`);
      const live = (scene.elements ?? []).filter((el) => !el.isDeleted);
      const wanted = new Set(elementIds);
      const ids = live.filter((el) => wanted.has(el.id) || (el.containerId && wanted.has(el.containerId))).map((el) => el.id);
      const missing = elementIds.filter((id) => !live.some((el) => el.id === id));
      if (!ids.length) return errorResult(`None of these ids are in the project: ${missing.join(", ")}. Call get_project to see element ids.`);
      const meta = await callApi<ProjectMeta>("POST", `${projectPath(projectId)}/elements/delete`, { ids });
      return textResult(`Deleted ${ids.length} element(s) from ${JSON.stringify(meta.name)}: ${ids.join(", ")}.${missing.length ? `\nNot found: ${missing.join(", ")}.` : ""}
revision: ${meta.revision}
link: ${projectLink(meta.id)}${linkNote()}`);
    }),
  );

  server.registerTool(
    "update_project",
    {
      description: "Renames, archives or unarchives an Excalidraw project. Archived projects are hidden from list_projects by default.",
      inputSchema: {
        projectId: projectIdSchema,
        name: z.string().optional().describe("New project name."),
        archived: z.boolean().optional().describe("true archives the project, false unarchives it."),
      },
    },
    ({ projectId, name, archived }) => run(async () => {
      if (name === undefined && archived === undefined) return errorResult("Pass name, archived, or both.");
      const meta = await callApi<ProjectMeta>("PATCH", projectPath(projectId), { name, archived });
      return textResult(`Project ${JSON.stringify(meta.name)}${meta.archived ? " (archived)" : ""}
id: ${meta.id}
link: ${projectLink(meta.id)}${linkNote()}`);
    }),
  );
}
