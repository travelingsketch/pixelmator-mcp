import { execFile } from "node:child_process";

export interface JxaRunOptions {
  timeoutMs?: number;
}

const JXA_PREAMBLE = String.raw`
ObjC.import("Foundation");

const PixelmatorBridge = (() => {
  let __resolvedAppId = null;

  function getApp() {
    const candidates = [];
    if (typeof __PIXELMATOR_APP__ === "string" && __PIXELMATOR_APP__.trim()) {
      candidates.push(__PIXELMATOR_APP__.trim());
    }
    candidates.push(
      "com.apple.pixelmator",
      "com.pixelmatorteam.pixelmator-x",
      "Pixelmator Pro Creator Studio",
      "Pixelmator Pro"
    );

    let installedNotRunning = null;
    for (const id of candidates) {
      try {
        const px = Application(id);
        if (px.running()) {
          __resolvedAppId = id;
          return px;
        }
        if (!installedNotRunning) installedNotRunning = id;
      } catch (e) {
        // Try next candidate bundle ID / app name
      }
    }

    if (installedNotRunning) {
      throw new Error(
        "Pixelmator Pro is not running (resolved '" +
          installedNotRunning +
          "'). Launch Pixelmator Pro and open a document first."
      );
    }
    throw new Error(
      "Could not find Pixelmator Pro. Install Pixelmator Pro or set PIXELMATOR_APP to its app name or bundle ID."
    );
  }

  function safeCall(fn, fallback = null) {
    try {
      const val = fn();
      return val === undefined ? fallback : val;
    } catch (e) {
      return fallback;
    }
  }

  function getDocFilePath(doc) {
    const fileVal = safeCall(() => doc.file(), null);
    if (!fileVal) return null;
    let raw = typeof fileVal.toString === "function" ? fileVal.toString() : String(fileVal);
    if (!raw || raw === "missing value") return null;
    if (raw.startsWith("file://")) {
      const url = $.NSURL.URLWithString(raw);
      if (url) raw = ObjC.unwrap(url.path);
    }
    return raw;
  }

  function selectDocument(px, opts = {}) {
    const docs = px.documents();
    if (!docs || docs.length === 0) {
      throw new Error("No open documents in Pixelmator Pro.");
    }

    if (opts.documentId) {
      const found = docs.find(d => safeCall(() => d.id()) === opts.documentId);
      if (!found) {
        const available = docs.map((d, i) => "[" + i + "] " + d.name() + " (" + safeCall(() => d.id(), "?") + ")").join(", ");
        throw new Error("Document ID '" + opts.documentId + "' not found. Open: " + available);
      }
      return found;
    }

    if (opts.documentName) {
      const found = docs.find(d => d.name() === opts.documentName);
      if (!found) {
        const available = docs.map((d, i) => "[" + i + "] " + d.name()).join(", ");
        throw new Error("Document '" + opts.documentName + "' not found. Open: " + available);
      }
      return found;
    }

    const idx = typeof opts.documentIndex === "number" ? opts.documentIndex : 0;
    if (idx < 0 || idx >= docs.length) {
      throw new Error("documentIndex " + idx + " out of range (0.." + (docs.length - 1) + ").");
    }
    return docs[idx];
  }

  function assertPxdDocument(doc) {
    const filePath = getDocFilePath(doc);
    const name = safeCall(() => doc.name(), "") || "";
    const target = filePath || name;
    if (!/\.pxd$/i.test(target)) {
      const label = filePath ? name + " (" + filePath + ")" : name + " (unsaved)";
      throw new Error(
        "Refusing to modify non-.pxd document '" +
          label +
          "'. Only .pxd projects allow mutating operations. Save it as a .pxd file first (e.g. via save_document_as)."
      );
    }
    return filePath;
  }

  function getChildLayers(container) {
    try {
      return container.layers();
    } catch (e) {
      return null;
    }
  }

  function normalizeClass(clsVal) {
    if (clsVal === null || clsVal === undefined) return "layer";
    const s = String(clsVal);
    return s;
  }

  function serializeLayer(layer, pathPrefix, depth, maxDepth, includeProperties) {
    const id = safeCall(() => layer.id(), null);
    const name = safeCall(() => layer.name(), "");
    const path = pathPrefix ? (pathPrefix + "/" + name) : name;
    const layerClass = normalizeClass(safeCall(() => layer.class(), "layer"));
    const children = getChildLayers(layer);

    const item = {
      id,
      name,
      path,
      index: safeCall(() => layer.index(), null),
      class: layerClass,
      visible: Boolean(safeCall(() => layer.visible(), true)),
      locked: Boolean(safeCall(() => layer.locked(), false)),
      selected: Boolean(safeCall(() => layer.selected(), false)),
      opacity: safeCall(() => layer.opacity(), 100),
      bounds: safeCall(() => layer.bounds(), null),
      position: safeCall(() => layer.position(), null),
      width: safeCall(() => layer.width(), null),
      height: safeCall(() => layer.height(), null),
      rotation: safeCall(() => layer.rotation(), 0),
      isGroup: Array.isArray(children)
    };

    if (includeProperties) {
      item.blendMode = safeCall(() => String(layer.blendMode()), null);
      item.clippingMask = Boolean(safeCall(() => layer.clippingMask(), false));
      const text = safeCall(() => layer.textContent(), null);
      if (text !== null && typeof text === "string") {
        item.textContent = text;
        item.font = safeCall(() => layer.textContent.font(), null);
        item.fontSize = safeCall(() => layer.textContent.size(), null);
      }
    }

    if (Array.isArray(children)) {
      item.childCount = children.length;
      if (maxDepth === null || depth < maxDepth) {
        item.children = children.map(child =>
          serializeLayer(child, path, depth + 1, maxDepth, includeProperties)
        );
      }
    }

    return item;
  }

  function serializeLayerInDoc(doc, layer, maxDepth, includeProperties) {
    const id = safeCall(() => layer.id(), null);
    const hit = id ? collectAllLayers(doc).find(item => item.id === id) : null;
    const pathPrefix =
      hit && hit.path.includes("/")
        ? hit.path.slice(0, hit.path.lastIndexOf("/"))
        : "";
    return serializeLayer(layer, pathPrefix, 0, maxDepth, includeProperties);
  }

  function collectAllLayers(container, pathPrefix = "", parentIds = [], out = []) {
    const children = getChildLayers(container);
    if (!Array.isArray(children)) return out;
    for (const child of children) {
      const id = safeCall(() => child.id(), null);
      const name = safeCall(() => child.name(), "");
      const path = pathPrefix ? (pathPrefix + "/" + name) : name;
      const grandchildren = getChildLayers(child);
      out.push({
        layer: child,
        id,
        name,
        path,
        parentIds,
        isGroup: Array.isArray(grandchildren)
      });
      if (Array.isArray(grandchildren)) {
        collectAllLayers(child, path, [...parentIds, id], out);
      }
    }
    return out;
  }

  function appleScriptQuote(s) {
    return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  }

  function getAppTargetExpr() {
    return __resolvedAppId && __resolvedAppId.includes(".")
      ? "application id " + appleScriptQuote(__resolvedAppId)
      : "application " + appleScriptQuote(__resolvedAppId || "com.apple.pixelmator");
  }

  function buildLayerRefExpr(entry) {
    let expr = "layer id " + appleScriptQuote(entry.id);
    const parents = entry.parentIds || [];
    for (let i = parents.length - 1; i >= 0; i--) {
      expr += " of group layer id " + appleScriptQuote(parents[i]);
    }
    return expr;
  }

  function execAppleScript(asScript) {
    const curApp = Application.currentApplication();
    curApp.includeStandardAdditions = true;
    const escaped = asScript.replace(/'/g, "'\\''");
    return curApp.doShellScript("osascript -e '" + escaped + "'");
  }

  function selectLayersInDoc(doc, entries) {
    if (!entries || entries.length === 0) return [];
    const listExpr = "{" + entries.map(buildLayerRefExpr).join(", ") + "}";
    const asScript =
      "tell " + getAppTargetExpr() + "\n" +
      "  tell document " + appleScriptQuote(doc.name()) + "\n" +
      "    set selected layers to " + listExpr + "\n" +
      "  end tell\n" +
      "end tell";
    execAppleScript(asScript);
    return safeCall(() => doc.selectedLayers(), []) || [];
  }

  function moveLayerToContainer(doc, layerEntry, targetGroupEntry) {
    const currentParents = layerEntry.parentIds || [];
    const targetParentId = targetGroupEntry ? targetGroupEntry.id : null;
    const currentParentId = currentParents.length > 0 ? currentParents[currentParents.length - 1] : null;
    if (currentParentId === targetParentId) {
      return layerEntry;
    }

    const srcExpr = buildLayerRefExpr(layerEntry);

    let destExpr = "beginning of layers";
    if (targetGroupEntry) {
      const grpParents = targetGroupEntry.parentIds || [];
      destExpr += " of group layer id " + appleScriptQuote(targetGroupEntry.id);
      for (let i = grpParents.length - 1; i >= 0; i--) {
        destExpr += " of group layer id " + appleScriptQuote(grpParents[i]);
      }
    }

    const asScript =
      "tell " + getAppTargetExpr() + "\n" +
      "  tell document " + appleScriptQuote(doc.name()) + "\n" +
      "    move " + srcExpr + " to " + destExpr + "\n" +
      "  end tell\n" +
      "end tell";

    execAppleScript(asScript);

    const updated = collectAllLayers(doc).find(item => item.id === layerEntry.id);
    if (!updated) {
      throw new Error("Layer '" + layerEntry.id + "' could not be re-located after moving.");
    }
    return updated;
  }

  function resolveLayer(doc, ref, opts = {}) {
    const allowAmbiguous = Boolean(opts.allowAmbiguous);
    const all = collectAllLayers(doc);
    if (ref.layerId) {
      const hit = all.find(item => item.id === ref.layerId);
      if (!hit) throw new Error("Layer ID '" + ref.layerId + "' not found.");
      return hit;
    }
    if (ref.layerPath) {
      const matches = all.filter(item => item.path === ref.layerPath);
      if (matches.length === 0) throw new Error("Layer path '" + ref.layerPath + "' not found.");
      if (matches.length > 1) {
        const desc = matches.map(m => m.path + " (" + m.id + ")").join(", ");
        if (!allowAmbiguous) {
          throw new Error("Ambiguous layer path '" + ref.layerPath + "' matches multiple layers: " + desc + ". Specify layerId.");
        }
        return {
          ...matches[0],
          warning: "Ambiguous layer path '" + ref.layerPath + "' matches multiple layers: " + desc + ". Returning the first match; specify layerId for precision."
        };
      }
      return matches[0];
    }
    if (ref.layerName) {
      const matches = all.filter(item => item.name === ref.layerName);
      if (matches.length === 0) throw new Error("Layer named '" + ref.layerName + "' not found.");
      if (matches.length > 1) {
        const desc = matches.map(m => m.path + " (" + m.id + ")").join(", ");
        if (!allowAmbiguous) {
          throw new Error("Ambiguous layer name '" + ref.layerName + "' matches multiple layers: " + desc + ". Specify layerId or layerPath.");
        }
        return {
          ...matches[0],
          warning: "Ambiguous layer name '" + ref.layerName + "' matches multiple layers: " + desc + ". Returning the first match; specify layerId or layerPath for precision."
        };
      }
      return matches[0];
    }
    if (typeof ref.layerIndex === "number") {
      const top = doc.layers();
      if (ref.layerIndex < 0 || ref.layerIndex >= top.length) {
        throw new Error("layerIndex " + ref.layerIndex + " out of range (0.." + (top.length - 1) + ").");
      }
      const l = top[ref.layerIndex];
      return {
        layer: l,
        id: safeCall(() => l.id(), null),
        name: safeCall(() => l.name(), ""),
        path: safeCall(() => l.name(), ""),
        parentIds: [],
        isGroup: Array.isArray(getChildLayers(l))
      };
    }
    throw new Error("Specify one of: layerId, layerPath, layerName, or layerIndex.");
  }

  function resolveMultipleLayers(doc, refs, opts = {}) {
    const allowAmbiguous = Boolean(opts.allowAmbiguous);
    const all = collectAllLayers(doc);
    const resolved = [];
    const warnings = [];
    const seenIds = new Set();

    const pushUnique = (entry) => {
      const key = entry.id || entry.path;
      if (!seenIds.has(key)) {
        seenIds.add(key);
        resolved.push(entry);
      }
    };

    for (const id of (refs.layerIds || [])) {
      const hit = all.find(item => item.id === id);
      if (!hit) throw new Error("Layer ID '" + id + "' not found.");
      pushUnique(hit);
    }
    for (const p of (refs.layerPaths || [])) {
      const hits = all.filter(item => item.path === p);
      if (hits.length === 0) throw new Error("Layer path '" + p + "' not found.");
      if (hits.length > 1) {
        const desc = hits.map(m => m.path + " (" + m.id + ")").join(", ");
        if (!allowAmbiguous) {
          throw new Error("Ambiguous layer path '" + p + "' matches multiple layers: " + desc + ". Specify layerIds.");
        }
        warnings.push("Ambiguous layer path '" + p + "' matched " + hits.length + " layers: " + desc + ".");
      }
      for (const h of hits) pushUnique(h);
    }
    for (const n of (refs.layerNames || [])) {
      const hits = all.filter(item => item.name === n);
      if (hits.length === 0) throw new Error("Layer named '" + n + "' not found.");
      if (hits.length > 1) {
        const desc = hits.map(m => m.path + " (" + m.id + ")").join(", ");
        if (!allowAmbiguous) {
          throw new Error("Ambiguous layer name '" + n + "' matches multiple layers: " + desc + ". Specify layerIds or layerPaths.");
        }
        warnings.push("Ambiguous layer name '" + n + "' matched " + hits.length + " layers: " + desc + ".");
      }
      for (const h of hits) pushUnique(h);
    }
    return { layers: resolved, warnings };
  }

  function readPosXY(pos) {
    if (Array.isArray(pos) && pos.length >= 2) {
      return { x: Number(pos[0]), y: Number(pos[1]) };
    }
    if (pos && typeof pos === "object") {
      return { x: Number(pos.x), y: Number(pos.y) };
    }
    return { x: NaN, y: NaN };
  }

  function setLayerPosition(layer, x, y) {
    const tx = Math.round(x);
    const ty = Math.round(y);
    let writeError = null;
    try {
      layer.position = { x: tx, y: ty };
    } catch (e) {
      writeError = e && e.message ? String(e.message) : String(e);
    }

    const finalPos = readPosXY(safeCall(() => layer.position(), null));
    const hasCoords = Number.isFinite(finalPos.x) && Number.isFinite(finalPos.y);
    const matched =
      !writeError &&
      hasCoords &&
      Math.abs(finalPos.x - tx) <= 2 &&
      Math.abs(finalPos.y - ty) <= 2;

    let warning = null;
    if (writeError) {
      warning =
        "Pixelmator Pro JXA failed to write position [" +
        tx +
        ", " +
        ty +
        "]: " +
        writeError +
        ". Actual position is " +
        (hasCoords ? JSON.stringify([finalPos.x, finalPos.y]) : "unknown") +
        ".";
    } else if (!matched) {
      warning =
        "Pixelmator Pro JXA reported position " +
        (hasCoords ? JSON.stringify([finalPos.x, finalPos.y]) : JSON.stringify(finalPos)) +
        " instead of requested [" +
        tx +
        ", " +
        ty +
        "]. Sliced or nested image layers may ignore or distort JXA position writes.";
    }

    return {
      requested: [tx, ty],
      actual: hasCoords ? [finalPos.x, finalPos.y] : null,
      matched,
      warning
    };
  }

  function snapshotVisibilities(doc) {
    return collectAllLayers(doc).map(item => ({
      layer: item.layer,
      visible: Boolean(safeCall(() => item.layer.visible(), true))
    }));
  }

  function restoreVisibilities(snapshot) {
    for (const entry of snapshot) {
      try {
        entry.layer.visible = entry.visible;
      } catch (e) {}
    }
  }

  function ensureAncestorsVisible(doc, targetIdsSet) {
    function walk(container) {
      const children = getChildLayers(container);
      if (!Array.isArray(children)) return false;
      let anySelectedInSubtree = false;
      for (const child of children) {
        const cid = safeCall(() => child.id(), null);
        const childMatched = targetIdsSet.has(cid);
        const descMatched = walk(child);
        if (childMatched || descMatched) {
          child.visible = true;
          anySelectedInSubtree = true;
        }
      }
      return anySelectedInSubtree;
    }
    walk(doc);
  }

  return {
    getApp,
    safeCall,
    getDocFilePath,
    selectDocument,
    assertPxdDocument,
    getChildLayers,
    serializeLayer,
    serializeLayerInDoc,
    collectAllLayers,
    selectLayersInDoc,
    moveLayerToContainer,
    resolveLayer,
    resolveMultipleLayers,
    readPosXY,
    setLayerPosition,
    snapshotVisibilities,
    restoreVisibilities,
    ensureAncestorsVisible
  };
})();
`;

let isJxaRunning = false;

export async function runJxa<T = unknown>(
  body: string,
  args: Record<string, unknown> = {},
  options: JxaRunOptions = {}
): Promise<T> {
  if (isJxaRunning) {
    throw new Error(
      "Another Pixelmator Pro tool call is already running. Wait for it to finish before calling another tool."
    );
  }
  isJxaRunning = true;
  try {
    const timeoutMs = options.timeoutMs ?? 60_000;
    const serializedArgs = JSON.stringify(args);
    const serializedApp = JSON.stringify(process.env.PIXELMATOR_APP || "");

    const fullScript = `const __PIXELMATOR_APP__ = ${serializedApp};
${JXA_PREAMBLE}
const __ARGS__ = ${serializedArgs};
(() => {
  try {
    const __result__ = (() => {
${body}
    })();
    return JSON.stringify({ ok: true, data: __result__ === undefined ? null : __result__ });
  } catch (err) {
    return JSON.stringify({
      ok: false,
      error: err && err.message ? String(err.message) : String(err)
    });
  }
})();
`;

    const formatJxaError = (detail: string) => {
      if (/(-1743|not authorized to send apple events|errAEEventNotPermitted)/i.test(detail)) {
        return `${detail} — Grant Automation permission for your terminal/MCP host to control Pixelmator Pro under System Settings -> Privacy & Security -> Automation.`;
      }
      if (/(-600|application isn't running)/i.test(detail)) {
        return `${detail} — Ensure Pixelmator Pro is running and open a document (or allow Apple Events if running inside a restricted host).`;
      }
      return detail;
    };

    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        "osascript",
        ["-l", "JavaScript", "-"],
        { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
        (error, out, errOut) => {
          if (error) {
            const detail = (errOut || out || error.message || "").trim();
            reject(new Error(`osascript failed: ${formatJxaError(detail)}`));
            return;
          }
          resolve(out);
        }
      );

      if (child.stdin) {
        child.stdin.write(fullScript, "utf8");
        child.stdin.end();
      }
    });

    const trimmed = stdout.trim();
    if (!trimmed) {
      throw new Error("Pixelmator JXA script returned empty output.");
    }

    let parsed: { ok: boolean; data?: T; error?: string };
    try {
      parsed = JSON.parse(trimmed) as { ok: boolean; data?: T; error?: string };
    } catch {
      throw new Error(`Unexpected non-JSON JXA output: ${trimmed.slice(0, 500)}`);
    }

    if (!parsed.ok) {
      throw new Error(formatJxaError(parsed.error || "Unknown Pixelmator Pro scripting error."));
    }

    return parsed.data as T;
  } finally {
    isJxaRunning = false;
  }
}
