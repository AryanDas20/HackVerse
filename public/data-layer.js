import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { supabaseConfig } from "./supabase-config.js";

export const supabaseClient = createClient(
  supabaseConfig.url,
  supabaseConfig.anonKey,
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: "pkce"
    },
    global: {
      headers: {
        "x-client-info": "hackverse-web"
      }
    }
  }
);

const uuid = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
const pathJoin = parts => parts.map(String).filter(Boolean).join("/");
const splitPath = path => String(path || "").split("/").filter(Boolean);
const collectionPathOf = path => splitPath(path).length % 2 === 0 ? splitPath(path).slice(0, -1).join("/") : splitPath(path).join("/");
const docIdOf = path => splitPath(path).at(-1) || "";
const collectionNameOf = path => splitPath(path).at(-1) || "";

export function collection(parent, ...parts) {
  // Support both root collections (collection(db, "conversations", id, "messages"))
  // and nested collections (collection(conversationRef, "messages")).
  const basePath = parent?.__kind === "doc" || parent?.__kind === "collection"
    ? parent.path
    : "";
  const path = pathJoin([basePath, ...parts]);
  if (!path) throw new Error("A collection path is required.");
  return { __kind: "collection", path };
}
export function doc(parent, ...parts) {
  if (parent?.__kind === "collection" && parts.length === 0) {
    const id = uuid();
    return { __kind: "doc", path: `${parent.path}/${id}`, id };
  }
  if (parent?.__kind === "collection") {
    const id = String(parts[0] || uuid());
    return { __kind: "doc", path: `${parent.path}/${id}`, id };
  }
  // Firestore-style nested references must retain the parent document path.
  const basePath = parent?.__kind === "doc" ? parent.path : "";
  const path = pathJoin([basePath, ...parts]);
  if (!path) throw new Error("A document path is required.");
  return { __kind: "doc", path, id: docIdOf(path) };
}

export function where(field, op, value) { return { type: "where", field, op, value }; }
export function orderBy(field, direction = "asc") { return { type: "orderBy", field, direction }; }
export function limit(value) { return { type: "limit", value: Math.max(1, Number(value) || 1) }; }
export function startAt(value) { return { type: "startAt", value }; }
export function endAt(value) { return { type: "endAt", value }; }
export function startAfter(value) { return { type: "startAfter", value }; }
export function serverTimestamp() { return new Date().toISOString(); }

function getField(data, field) {
  return String(field).split(".").reduce((value, key) => value == null ? undefined : value[key], data);
}
function setField(target, field, value) {
  const keys = String(field).split("."); let cursor = target;
  keys.slice(0, -1).forEach(key => { if (!cursor[key] || typeof cursor[key] !== "object") cursor[key] = {}; cursor = cursor[key]; });
  cursor[keys.at(-1)] = value;
}
function mergeDeep(target, source) {
  for (const [key, value] of Object.entries(source || {})) {
    if (value && typeof value === "object" && !Array.isArray(value) && target[key] && typeof target[key] === "object" && !Array.isArray(target[key])) mergeDeep(target[key], value);
    else target[key] = clone(value);
  }
  return target;
}
function comparable(value) {
  if (value == null) return "";
  if (value?.toMillis) return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") {
    const date = Date.parse(value); if (!Number.isNaN(date) && /\d{4}-\d{2}-\d{2}/.test(value)) return date;
  }
  return value;
}
function matches(row, constraint) {
  const value = getField(row.data, constraint.field);
  const expected = constraint.value;
  switch (constraint.op) {
    case "==": return JSON.stringify(value) === JSON.stringify(expected);
    case "!=": return JSON.stringify(value) !== JSON.stringify(expected);
    case "array-contains": return Array.isArray(value) && value.includes(expected);
    case "in": return Array.isArray(expected) && expected.some(item => JSON.stringify(value) === JSON.stringify(item));
    case "<": return comparable(value) < comparable(expected);
    case "<=": return comparable(value) <= comparable(expected);
    case ">": return comparable(value) > comparable(expected);
    case ">=": return comparable(value) >= comparable(expected);
    default: return false;
  }
}

async function requireSession() {
  const { data, error } = await supabaseClient.auth.getSession();
  if (error) throw error;

  let session = data?.session || null;

  if (!session?.access_token) {
    await new Promise(resolve => setTimeout(resolve, 500));
    const retry = await supabaseClient.auth.getSession();
    session = retry?.data?.session || null;
  }

  if (!session?.access_token) {
    throw new Error("You must be signed in to access HackTheta data.");
  }

  return session;
}

function applyArrayContainsFilter(request, field, value) {
  // `participants` has a dedicated indexed SQL column; profile skills and
  // interests live inside the JSONB document payload.
  return field === "participants"
    ? request.contains("participants", [value])
    : request.contains("data", { [field]: [value] });
}

function isPublicHackathonCollection(collectionRef) {
  // The public catalogue is the only collection intentionally readable before sign-in.
  // Supabase RLS limits both anonymous and signed-in SELECTs to public hackathon documents.
  return collectionRef?.path === "hackathons";
}

async function fetchRows(collectionRef, constraints = []) {
  if (!isPublicHackathonCollection(collectionRef)) await requireSession();

  let request = supabaseClient
    .from("documents")
    .select("path,collection_path,doc_id,data,owner_uid,participants,created_at,updated_at")
    .eq("collection_path", collectionRef.path);

  // Push the common, bounded feed/profile filters into Postgres. The previous
  // implementation fetched up to 50,000 rows for every query and only then
  // applied limit/orderBy in JavaScript, which made the social feed expensive.
  // Keep startAfter paging semantics client-side, but still push its filters
  // and ordering down to Postgres.
  const safeField = field => /^[A-Za-z][A-Za-z0-9_]*$/.test(String(field)) ? String(field) : null;
  for (const constraint of constraints.filter(item => item.type === "where")) {
    const field = safeField(constraint.field);
    if (!field) continue;
    const scalarColumn = `data->>${field}`;
    const jsonColumn = `data->${field}`;
    switch (constraint.op) {
      case "==": request = request.eq(scalarColumn, String(constraint.value)); break;
      case "!=": request = request.neq(scalarColumn, String(constraint.value)); break;
      case ">": request = request.gt(scalarColumn, String(constraint.value)); break;
      case ">=": request = request.gte(scalarColumn, String(constraint.value)); break;
      case "<": request = request.lt(scalarColumn, String(constraint.value)); break;
      case "<=": request = request.lte(scalarColumn, String(constraint.value)); break;
      case "array-contains": request = applyArrayContainsFilter(request, field, constraint.value); break;
      case "in":
        if (Array.isArray(constraint.value) && constraint.value.length) request = request.in(scalarColumn, constraint.value.map(String));
        break;
    }
  }
  const orderConstraints = constraints.filter(item => item.type === "orderBy");
  for (const constraint of orderConstraints) {
    const field = constraint.field === "__createdAt" ? "__createdAt" : safeField(constraint.field);
    if (field === "__createdAt") request = request.order("created_at", { ascending: constraint.direction !== "desc", nullsFirst: false });
    else if (field) request = request.order(`data->>${field}`, { ascending: constraint.direction !== "desc", nullsFirst: false });
  }
  // Match the adapter's stable document-ID fallback order so a server-side
  // limit does not pick an arbitrary subset when a query has no orderBy.
  request = request.order("doc_id", { ascending: true });
  for (const constraint of constraints.filter(item => item.type === "startAt" || item.type === "endAt")) {
    const field = safeField(constraints.find(item => item.type === "orderBy")?.field);
    if (!field) continue;
    const value = typeof constraint.value === "object" && constraint.value !== null
      ? constraint.value.data?.()?.[field] ?? constraint.value[field]
      : constraint.value;
    if (value == null) continue;
    request = constraint.type === "startAt"
      ? request.gte(`data->>${field}`, String(value))
      : request.lte(`data->>${field}`, String(value));
  }
  const serverLimit = constraints.find(item => item.type === "limit");
  const after = constraints.find(item => item.type === "startAfter");
  if (after) {
    const cursor = after.value;
    const cursorId = String(cursor?.id || cursor?.doc_id || "");
    const sort = orderConstraints[0];
    const sortField = sort && (sort.field === "__createdAt" ? "__createdAt" : safeField(sort.field));
    const cursorData = typeof cursor?.data === "function" ? cursor.data() : (cursor?.data || cursor || {});
    const cursorValue = sortField === "__createdAt" ? cursor?.__cursorCreatedAt : (sortField ? getField(cursorData, sortField) : null);
    if (sortField && cursorValue != null && cursorId) {
      const operator = sort.direction === "desc" ? "lt" : "gt";
      const quoted = JSON.stringify(String(cursorValue));
      const cursorColumn = sortField === "__createdAt" ? "created_at" : `data->>${sortField}`;
      // Same ordering as applyQuery: selected field first, stable doc ID second.
      request = request.or(`${cursorColumn}.${operator}.${quoted},and(${cursorColumn}.eq.${quoted},doc_id.gt.${cursorId})`);
    } else if (cursorId) {
      request = request.gt("doc_id", cursorId);
    }
  }
  request = serverLimit ? request.limit(serverLimit.value) : request.limit(500);

  const { data, error } = await request;
  if (error) throw error;

  return (data || []).map(row => ({
    ...row,
    data: row.data || {}
  }));
}

export function query(collectionRef, ...constraints) { return { __kind: "query", collectionRef, constraints }; }

function applyQuery(rows, constraints) {
  let result = [...rows];
  const wheres = constraints.filter(x => x.type === "where");
  result = result.filter(row => wheres.every(c => matches(row, c)));
  const sorts = constraints.filter(x => x.type === "orderBy");
  if (sorts.length) {
    result.sort((a,b) => {
      for (const s of sorts) {
        const av = comparable(s.field === "__createdAt" ? a.created_at : getField(a.data, s.field));
        const bv = comparable(s.field === "__createdAt" ? b.created_at : getField(b.data, s.field));
        if (av < bv) return s.direction === "desc" ? 1 : -1;
        if (av > bv) return s.direction === "desc" ? -1 : 1;
      }
      return a.doc_id.localeCompare(b.doc_id);
    });
  } else result.sort((a,b) => a.doc_id.localeCompare(b.doc_id));
  const starts = constraints.filter(x => x.type === "startAt" || x.type === "startAfter");
  const ends = constraints.filter(x => x.type === "endAt");
  if (starts.length) {
    const start = starts[starts.length - 1];
    const value = start.value?.id || start.value?.doc_id || start.value;
    const index = result.findIndex(row => row.doc_id === value);
    if (index >= 0) result = result.slice(start.type === "startAfter" ? index + 1 : index);
  }
  if (ends.length && sorts.length) {
    const field = sorts[0].field; const end = ends.at(-1).value;
    result = result.filter(row => comparable(getField(row.data, field)) <= comparable(end));
  }
  const lim = constraints.find(x => x.type === "limit");
  if (lim) result = result.slice(0, lim.value);
  return result;
}

function makeSnapshot(rows) {
  const docs = rows.map(row => ({
    id: row.doc_id,
    ref: { __kind: "doc", path: row.path, id: row.doc_id },
    exists: () => true,
    data: () => clone(row.data),
    // Internal cursor metadata; it is deliberately not included in data().
    __cursorCreatedAt: row.created_at || null
  }));
  return { docs, empty: docs.length === 0, size: docs.length, forEach: fn => docs.forEach(fn) };
}

export async function getDocs(target) {
  const collectionRef = target?.__kind === "query" ? target.collectionRef : target;
  const constraints = target?.__kind === "query" ? target.constraints : [];
  return makeSnapshot(applyQuery(await fetchRows(collectionRef, constraints), constraints));
}

/**
 * Read a complete, filtered collection in deterministic range batches.
 * Use for client-side catalogues that must support instant local search/filtering;
 * keep normal feeds on getDocs() so their network and memory use stay bounded.
 */
export async function getAllDocs(target, {
  pageSize = 1000,
  concurrency = 5,
  onProgress,
  timeoutMs = 48000,
  retries = 1,
  signal: externalSignal
} = {}) {
  const collectionRef = target?.__kind === "query" ? target.collectionRef : target;
  const constraints = target?.__kind === "query" ? target.constraints : [];
  if (!collectionRef?.path) throw new Error("A collection is required to load the full index.");
  if (!isPublicHackathonCollection(collectionRef)) await requireSession();

  const safePageSize = Math.max(100, Math.min(1000, Math.trunc(Number(pageSize) || 1000)));
  const safeConcurrency = Math.max(1, Math.min(5, Math.trunc(Number(concurrency) || 5)));
  const safeRetries = Math.max(0, Math.min(3, Math.trunc(Number(retries) || 0)));
  const startedAt = Date.now();
  // Public opportunity rows need only their JSON payload and stable ordering fields.
  // Omitting ownership/participants/update metadata materially reduces transfer size.
  const columns = isPublicHackathonCollection(collectionRef)
    ? "path,collection_path,doc_id,data,created_at"
    : "path,collection_path,doc_id,data,owner_uid,participants,created_at,updated_at";
  const safeField = field => /^[A-Za-z][A-Za-z0-9_]*$/.test(String(field)) ? String(field) : null;
  const controller = new AbortController();
  let timedOut = false;
  const deadline = Math.max(5000, Math.min(55000, Number(timeoutMs) || 48000));
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("Opportunity index request timed out."));
  }, deadline);
  const forwardAbort = () => controller.abort(externalSignal?.reason || new Error("Opportunity index request cancelled."));
  if (externalSignal?.aborted) forwardAbort();
  else externalSignal?.addEventListener?.("abort", forwardAbort, { once: true });
  const throwIfAborted = () => {
    if (!controller.signal.aborted) return;
    if (timedOut) throw new Error("The complete opportunity index took too long to respond. Please retry; your last saved catalogue remains available when present.");
    throw controller.signal.reason || new Error("Opportunity index request cancelled.");
  };

  const buildPage = async offset => {
    for (let attempt = 0; ; attempt += 1) {
      throwIfAborted();
      let request = supabaseClient.from("documents").select(columns)
        .eq("collection_path", collectionRef.path);
      for (const constraint of constraints.filter(item => item.type === "where")) {
        const field = safeField(constraint.field);
        if (!field) continue;
        const scalarColumn = `data->>${field}`;
        switch (constraint.op) {
          case "==": request = request.eq(scalarColumn, String(constraint.value)); break;
          case "!=": request = request.neq(scalarColumn, String(constraint.value)); break;
          case ">": request = request.gt(scalarColumn, String(constraint.value)); break;
          case ">=": request = request.gte(scalarColumn, String(constraint.value)); break;
          case "<": request = request.lt(scalarColumn, String(constraint.value)); break;
          case "<=": request = request.lte(scalarColumn, String(constraint.value)); break;
          case "array-contains": request = applyArrayContainsFilter(request, field, constraint.value); break;
          case "in":
            if (Array.isArray(constraint.value) && constraint.value.length) request = request.in(scalarColumn, constraint.value.map(String));
            break;
        }
      }
      for (const constraint of constraints.filter(item => item.type === "orderBy")) {
        const field = constraint.field === "__createdAt" ? "__createdAt" : safeField(constraint.field);
        if (field === "__createdAt") request = request.order("created_at", { ascending: constraint.direction !== "desc", nullsFirst: false });
        else if (field) request = request.order(`data->>${field}`, { ascending: constraint.direction !== "desc", nullsFirst: false });
      }
      request = request.order("doc_id", { ascending: true }).range(offset, offset + safePageSize - 1);
      try {
        const { data, error } = await request.abortSignal(controller.signal);
        if (error) throw error;
        return { rows: (data || []).map(row => ({ ...row, data: row.data || {} })) };
      } catch (error) {
        throwIfAborted();
        const status = Number(error?.status || error?.statusCode || 0);
        const code = String(error?.code || "");
        const clearlyPermanent = [400, 401, 403, 404, 409].includes(status) || ["42501", "PGRST301", "PGRST302"].includes(code);
        if (attempt >= safeRetries || clearlyPermanent) throw error;
        await new Promise(resolve => setTimeout(resolve, Math.min(900, 250 * (2 ** attempt))));
      }
    }
  };

  const rows = [];
  let estimatedTotal = null;
  let pagesLoaded = 0;
  let finished = false;
  let morePagesLikely = false;
  const reportProgress = (done = false, hasMore = morePagesLikely) => {
    if (!done && hasMore && estimatedTotal != null && rows.length >= estimatedTotal) {
      estimatedTotal = rows.length + safePageSize * safeConcurrency;
    }
    try {
      onProgress?.(rows.length, done ? rows.length : estimatedTotal, {
        done,
        estimatedTotal,
        pagesLoaded,
        pageSize: safePageSize,
        concurrency: safeConcurrency,
        elapsedMs: Date.now() - startedAt,
        estimateSource: estimatedTotal == null ? "unknown" : "postgres-planner"
      });
    } catch {}
  };

  // Planner count is only a visual estimate and never blocks completion.
  const estimatePromise = supabaseClient.from("documents")
    .select("doc_id", { count: "planned", head: true })
    .eq("collection_path", collectionRef.path)
    .abortSignal(controller.signal)
    .then(({ count, error }) => {
      if (error || !Number.isFinite(count)) return null;
      estimatedTotal = Math.max(rows.length, Number(count));
      if (!finished) reportProgress(false, morePagesLikely);
      return estimatedTotal;
    })
    .catch(() => null);

  try {
    const first = await buildPage(0);
    rows.push(...first.rows);
    pagesLoaded = 1;
    morePagesLikely = first.rows.length === safePageSize;
    reportProgress(false, morePagesLikely);

    let offset = safePageSize;
    let reachedEnd = first.rows.length < safePageSize;
    while (!reachedEnd) {
      throwIfAborted();
      const estimatedRemainingPages = estimatedTotal == null
        ? safeConcurrency
        : Math.ceil(Math.max(0, estimatedTotal - offset) / safePageSize);
      const pageCount = estimatedRemainingPages > 0
        ? Math.min(safeConcurrency, estimatedRemainingPages)
        : safeConcurrency;
      const offsets = Array.from({ length: pageCount }, (_, index) => offset + index * safePageSize);
      const pages = await Promise.all(offsets.map(buildPage));
      let pagesRead = 0;
      for (const page of pages) {
        pagesRead += 1;
        if (!page.rows.length) { reachedEnd = true; break; }
        rows.push(...page.rows);
        if (page.rows.length < safePageSize) { reachedEnd = true; break; }
      }
      offset += pagesRead * safePageSize;
      pagesLoaded += pagesRead;
      morePagesLikely = !reachedEnd;
      reportProgress(false, morePagesLikely);
    }

    finished = true;
    reportProgress(true, false);
    // No need to keep the optional count request alive after all pages are ready.
    controller.abort();
    void estimatePromise;
    return makeSnapshot(rows);
  } catch (error) {
    controller.abort();
    if (timedOut) throw new Error("The complete opportunity index took too long to respond. Please retry; your last saved catalogue remains available when present.");
    throw error;
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener?.("abort", forwardAbort);
  }
}
export async function getDoc(ref) {
  await requireSession();

  const { data, error } = await supabaseClient
    .from("documents")
    .select("path,collection_path,doc_id,data,owner_uid,participants,created_at,updated_at")
    .eq("path", ref.path)
    .maybeSingle();

  if (error) throw error;

  if (!data) {
    return {
      id: ref.id,
      exists: () => false,
      data: () => undefined,
      ref
    };
  }

  return {
    id: data.doc_id,
    exists: () => true,
    data: () => clone(data.data || {}),
    ref: { ...ref, id: data.doc_id }
  };
}

function rowFor(ref, data) {
  const collectionPath = collectionPathOf(ref.path);
  const ownerUid = data?.ownerUid || data?.createdBy || data?.uid ||
    (collectionPath === "users" ? ref.id : null) ||
    (collectionPath.startsWith("users/") ? splitPath(collectionPath)[1] : null) || null;
  const participants = Array.isArray(data?.participants) ? data.participants : null;
  return { path: ref.path, collection_path: collectionPath, doc_id: ref.id, data: clone(data || {}), owner_uid: ownerUid, participants, updated_at: new Date().toISOString() };
}

export async function setDoc(ref, value, options = {}) {
  // A normal set is a single upsert. Only merge-style writes need the extra read.
  let next = clone(value || {});
  if (options.merge) {
    const existing = await getDoc(ref);
    if (existing.exists()) next = mergeDeep(existing.data() || {}, value);
  }
  const row = rowFor(ref, next);
  const { error } = await supabaseClient.from("documents").upsert(row, { onConflict: "path" });
  if (error) throw error;
}
export async function updateDoc(ref, value) {
  const existing = await getDoc(ref); if (!existing.exists()) throw new Error("Document does not exist.");
  const next = clone(existing.data() || {});
  for (const [key, val] of Object.entries(value || {})) setField(next, key, clone(val));
  await setDoc(ref, next);
}
export async function addDoc(collectionRef, value) { const ref = doc(collectionRef, uuid()); await setDoc(ref, value); return ref; }
export async function deleteDoc(ref) { await requireSession(); const { error } = await supabaseClient.from("documents").delete().eq("path", ref.path); if (error) throw error; }

export function writeBatch(_db) {
  const ops = [];
  return { set(ref, value, options = {}) { ops.push(() => setDoc(ref, value, options)); }, update(ref, value) { ops.push(() => updateDoc(ref, value)); }, delete(ref) { ops.push(() => deleteDoc(ref)); }, async commit() { for (const op of ops) await op(); } };
}
export async function runTransaction(_db, callback) {
  // Firestore transactions expose synchronous set/update/delete queue methods.
  // Match that contract and await the Supabase REST writes after the callback,
  // so callers cannot report success before persistence finishes.
  const writes = [];
  const tx = {
    async get(ref) { return getDoc(ref); },
    set(ref, value, options = {}) { writes.push(() => setDoc(ref, value, options)); return tx; },
    update(ref, value) { writes.push(() => updateDoc(ref, value)); return tx; },
    delete(ref) { writes.push(() => deleteDoc(ref)); return tx; }
  };
  const result = await callback(tx);
  await Promise.all(writes.map(write => write()));
  return result;
}

export function onSnapshot(target, callback, errorCallback) {
  let stopped = false;
  let previous = "";
  let refreshing = false;
  let realtimeReady = false;
  let debounceTimer = null;
  const path = target?.__kind === "query" ? target.collectionRef?.path : target?.path;
  const collectionPath = String(path || "");
  const tick = async () => {
    if (stopped || refreshing) return;
    refreshing = true;
    try {
      const snapshot = await getDocs(target);
      const signature = JSON.stringify(snapshot.docs.map(d => [d.id, d.data()]));
      if (signature !== previous) { previous = signature; callback(snapshot); }
    } catch (error) { errorCallback?.(error); }
    finally { refreshing = false; }
  };
  const scheduleRefresh = () => {
    if (stopped) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => { void tick(); }, 90);
  };
  void tick();

  // Prefer Postgres Changes for immediate message, conversation and typing updates.
  // The numbered migration adds the legacy documents table to the Supabase Realtime publication.
  let channel = null;
  if (collectionPath && typeof supabaseClient.channel === "function") {
    try {
      channel = supabaseClient.channel(`hv-documents-${uuid()}`)
        .on("postgres_changes", {
          event: "*", schema: "public", table: "documents",
          filter: `collection_path=eq.${collectionPath}`
        }, scheduleRefresh)
        .subscribe(status => {
          realtimeReady = status === "SUBSCRIBED";
          if (realtimeReady) void tick(); // reconcile once the live channel is actually active
          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") realtimeReady = false;
        });
    } catch (error) {
      realtimeReady = false;
      console.warn("Supabase Realtime subscription unavailable; using polling fallback.", error?.message || error);
    }
  }

  // Keep a low-frequency safety net for projects where Realtime is not enabled or
  // the browser has temporarily lost its channel. Typing falls back more quickly.
  const fallbackMs = collectionPath.endsWith("/typing") ? 4000
    : collectionPath.endsWith("/messages") ? 15000
    : collectionPath === "conversations" ? 30000 : 45000;
  const timer = setInterval(() => { if (!document.hidden && !realtimeReady) void tick(); }, fallbackMs);
  const onVisible = () => { if (!document.hidden) void tick(); };
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    stopped = true;
    clearInterval(timer);
    clearTimeout(debounceTimer);
    document.removeEventListener("visibilitychange", onVisible);
    if (channel) supabaseClient.removeChannel(channel).catch(() => {});
  };
}

export class Timestamp {
  constructor(date) { this.date = date instanceof Date ? date : new Date(date); }
  toDate() { return new Date(this.date); }
  toMillis() { return this.date.getTime(); }
  static now() { return new Timestamp(new Date()); }
  static fromDate(date) { return new Timestamp(date); }
}

export function initializeApp() { return {}; }

export const auth = {
  currentUser: null,
  async signInWithEmailAndPassword(email, password) {
    const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password }); if (error) throw error; return { user: adaptUser(data.user) };
  },
  async createUserWithEmailAndPassword(email, password) {
    const { data, error } = await supabaseClient.auth.signUp({ email, password, options: { emailRedirectTo: `${location.origin}/` } }); if (error) throw error; return { user: adaptUser(data.user) };
  },
  async signOut() { const { error } = await supabaseClient.auth.signOut(); if (error) throw error; },
  async sendPasswordResetEmail(email) { const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/` }); if (error) throw error; },
  async sendEmailVerification(user) { const { error } = await supabaseClient.auth.resend({ type: "signup", email: user.email }); if (error) throw error; },
  async reload(user) { const { data, error } = await supabaseClient.auth.getUser(); if (error) throw error; Object.assign(user, adaptUser(data.user)); },
  async updateProfile(user, profile) { const { data, error } = await supabaseClient.auth.updateUser({ data: { full_name: profile.displayName ?? user.displayName, avatar_url: profile.photoURL ?? user.photoURL } }); if (error) throw error; Object.assign(user, adaptUser(data.user)); }
};

function adaptUser(user) {
  if (!user) return null;
  return {
    uid: user.id,
    id: user.id,
    email: user.email || "",
    emailVerified: Boolean(user.email_confirmed_at),
    displayName: user.user_metadata?.full_name || user.user_metadata?.name || "",
    photoURL: user.user_metadata?.avatar_url || "",
    providerData: (user.identities || []).map(i => ({ providerId: i.provider })),
    user_metadata: user.user_metadata || {},
    app_metadata: user.app_metadata || {},
    getIdToken: async () => {
      const { data, error } = await supabaseClient.auth.getSession();
      if (error) throw error;
      const token = data?.session?.access_token;
      if (!token) throw new Error("Your sign-in session is missing or expired. Sign in again.");
      return token;
    },
    getIdTokenResult: async () => ({ claims: user.app_metadata || {} })
  };
}

export const GoogleAuthProvider = class { constructor() { this.provider = "google"; } };

export async function signInWithPopup(_auth, provider) {
  // OAuth is a full-page redirect with PKCE. Explicitly ask Google to show its
  // account chooser; redirecting to a hash route can otherwise restore a stale UI.
  const returnTo = `${location.origin}${location.pathname}${location.search}`;
  const { data, error } = await supabaseClient.auth.signInWithOAuth({
    provider: provider.provider || "google",
    options: {
      redirectTo: returnTo,
      queryParams: { prompt: "select_account" },
      scopes: "openid email profile"
    }
  });
  if (error) throw error;
  return data;
}

export async function createUserWithEmailAndPassword(_auth, email, password) { return auth.createUserWithEmailAndPassword(email, password); }
export async function signInWithEmailAndPassword(_auth, email, password) { return auth.signInWithEmailAndPassword(email, password); }
export async function sendPasswordResetEmail(_auth, email) { return auth.sendPasswordResetEmail(email); }
export async function signOut(_auth) { return auth.signOut(); }

export function onAuthStateChanged(_auth, callback) {
  // Subscribe before reading the initial session. The old getSession-first
  // sequence could miss an OAuth/password event that happened during startup.
  let disposed = false;
  let authEventVersion = 0;
  let lastDeliveredUid = undefined;
  const deliver = user => {
    if (disposed) return;
    const nextUid = user?.uid || null;
    if (nextUid === lastDeliveredUid) return;
    lastDeliveredUid = nextUid;
    auth.currentUser = user;
    callback(user);
  };
  const subscription = supabaseClient.auth.onAuthStateChange((_event, session) => {
    authEventVersion += 1;
    const user = adaptUser(session?.user || null);
    queueMicrotask(() => deliver(user));
  });
  const initialVersion = authEventVersion;
  supabaseClient.auth.getSession().then(({ data, error }) => {
    if (error) throw error;
    if (authEventVersion === initialVersion) deliver(adaptUser(data?.session?.user || null));
  }).catch(error => console.error("Could not restore the HackTheta sign-in session", error));
  return () => {
    disposed = true;
    subscription.data.subscription.unsubscribe();
  };
}

export async function getCurrentUser() {
  const { data, error } = await supabaseClient.auth.getUser();
  if (error) throw error;
  auth.currentUser = adaptUser(data?.user || null);
  return auth.currentUser;
}

export async function sendEmailVerification(user) { return auth.sendEmailVerification(user); }
export async function reload(user) { return auth.reload(user); }
export async function updateProfile(user, profile) { return auth.updateProfile(user, profile); }

export const db = {};
export const functions = {};

export async function httpsCallable(_functions, name) {
  return async payload => {
    const token = (await supabaseClient.auth.getSession()).data.session?.access_token || "";
    const response = await fetch(`/api/${name}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(payload || {})
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `${name} failed`);
    return { data };
  };
}
